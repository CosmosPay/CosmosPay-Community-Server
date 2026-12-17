import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  WalletAppKeyStatus,
  WalletAppMode,
  WalletAppReview,
  WalletAppStatus,
  type Prisma,
} from '@generated/prisma/client';
import type { AppConfig } from '@/config/configuration';
import { DEFAULT_CHAIN } from '@/chains/chains.constants';
import type { WalletChain } from '@/chains/wallet-chains';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import { isUniqueViolation } from '@/common/prisma-errors';
import { PrismaService } from '@/prisma/prisma.service';
import { openAtRest, sealAtRest } from '@/wallet-auth/backup-cipher';
import type {
  CreateWalletAppDto,
  QueryWalletAppUsersDto,
  RequestWalletAppReviewDto,
  RotateWalletAppKeyDto,
  SaveWalletAppOAuthClientDto,
  UpdateWalletAppDto,
} from '@/wallet-apps/dto/wallet-app.dto';
import {
  newAppSigningKey,
  publicJwk,
  signIdentityToken,
  type AppSigningKey,
  type IdentityWallet,
} from '@/wallet-apps/wallet-app-identity';
import { WalletAppLogoProof } from '@/wallet-apps/wallet-app-logo-proof';
import {
  appSourceSlug,
  sourceRedirectUri,
  WalletAppSourcesService,
} from '@/wallet-apps/wallet-app-sources.service';
import {
  appIdOfRealm,
  appKeySealAddress,
  distinct,
  isOauthMethod,
  isWalletAppId,
  chainListProblems,
  knownChains,
  knownMethods,
  mailableLogoUrl,
  newWalletAppId,
  originAllowed,
  originListProblems,
  returnUrlListProblems,
} from '@/wallet-apps/wallet-app-rules';
import {
  COSMOS_REALM,
  WALLET_APP_ACTIVE_WINDOW_MS,
  WALLET_APP_JWKS_PATH_PREFIX,
  WALLET_APP_KEY_RETIRED_GRACE_S,
  WALLET_APP_KEY_SEAL_CONTEXT,
  WALLET_APP_MAX_PER_ORG,
  WALLET_APP_OAUTH_METHODS,
  type WalletAppMethod,
  type WalletAppOAuthMethod,
} from '@/wallet-apps/wallet-apps.constants';

/**
 * The two headers that say which app a sign-in request comes from: `X-Cosmos-App`,
 * and the `Origin` the browser set. Both absent is the Cosmos Pay Wallet.
 */
export interface AppRequest {
  appId?: string;
  origin?: string;
}

/** What the wallet sign-in needs to know about the app a request came from. */
export interface SignInApp {
  id: string;
  name: string;
  /**
   * The logo the sign-in code email shows beside the name: the app's logo when its
   * domain proved it belongs to the app, else null (`mailableLogoUrl`).
   */
  emailLogoUrl: string | null;
  methods: WalletAppMethod[];
  /** The chains its users hold wallets on: a new wallet only on these. */
  chains: WalletChain[];
  returnUrls: string[];
  /**
   * The app's own Authentik source per OAuth method it saved a client for. An
   * app's Google and GitHub go through these and nothing else.
   */
  oauthSources: Partial<Record<WalletAppOAuthMethod, string>>;
}

/** An app as the registry answers it: every column but the owner. */
const WALLET_APP_PUBLIC_SELECT = {
  id: true,
  name: true,
  logoUrl: true,
  logoVerifiedOrigin: true,
  mode: true,
  allowedOrigins: true,
  returnUrls: true,
  methods: true,
  chains: true,
  status: true,
  review: true,
  reviewRequest: true,
  reviewNote: true,
  reviewedAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.WalletAppSelect;

type WalletAppRow = Prisma.WalletAppGetPayload<{
  select: typeof WALLET_APP_PUBLIC_SELECT;
}>;

/** A shared app's review as the API spells it; null for an isolated app. */
export function reviewOf(row: {
  review: WalletAppReview | null;
  reviewRequest: string | null;
  reviewNote: string | null;
  reviewedAt: Date | null;
}) {
  return row.review
    ? {
        status: row.review.toLowerCase(),
        request: row.reviewRequest,
        note: row.reviewNote,
        reviewedAt: row.reviewedAt,
      }
    : null;
}

/** The wire shape of an app: enums lowercased, as the API spells them. */
export function toWire(row: WalletAppRow, jwksUrl: string | null) {
  const {
    review,
    reviewRequest,
    reviewNote,
    reviewedAt,
    logoVerifiedOrigin,
    ...rest
  } = row;
  return {
    ...rest,
    // Whether the sign-in code email shows the logo: its domain proved it is the
    // app's (`WALLET_APP_LOGO_PROOF_PATH`) when the logo was last saved.
    logoInEmail: mailableLogoUrl(row.logoUrl, logoVerifiedOrigin) !== null,
    mode: row.mode.toLowerCase(),
    status: row.status.toLowerCase(),
    methods: knownMethods(row.methods),
    chains: knownChains(row.chains),
    review: reviewOf({ review, reviewRequest, reviewNote, reviewedAt }),
    jwksUrl,
  };
}

/** A key's row as the API answers it. */
function keyToWire(row: {
  kid: string;
  status: WalletAppKeyStatus;
  createdAt: Date;
  retiredAt: Date | null;
}) {
  return {
    kid: row.kid,
    status: row.status.toLowerCase(),
    createdAt: row.createdAt,
    retiredAt: row.retiredAt,
  };
}

/** Whether two origin lists hold the same origins, in any order. */
function sameOrigins(a: string[], b: string[]): boolean {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((o) => right.has(o));
}

/**
 * A user's wallets on the app's chains: the account's own address, then every
 * wallet it backed up. A wallet on a chain the app no longer offers stays in the
 * account and out of the token.
 */
export function walletsOf(
  account: {
    chain: string;
    address: string;
    backups: { chain: string; address: string }[];
  },
  chains: readonly string[],
): IdentityWallet[] {
  const seen = new Set<string>();
  const out: IdentityWallet[] = [];
  for (const w of [
    { chain: account.chain, address: account.address },
    ...account.backups,
  ]) {
    const key = `${w.chain}:${w.address}`;
    if (seen.has(key) || !chains.includes(w.chain)) continue;
    seen.add(key);
    out.push({ chain: w.chain, address: w.address });
  }
  return out;
}

/**
 * Wallet apps: the registry an organization manages from the developer platform,
 * and what the wallet sign-in asks of it.
 *
 * ## Who reads what
 *
 *  - **The registry** (`/v1/wallet-apps`) is an organization's, through
 *    `X-Consumer-Org`, which only the gateway (or the developer platform, holding
 *    the gateway secret) can set. Every read and write filters by it, and another
 *    organization's app is the 404 of a missing one.
 *  - **The sign-in** (`/v1/wallet/*` with `X-Cosmos-App`) is the app's users,
 *    calling with the shared public key from the app's own pages. `resolveForSignIn`
 *    is the one gate: an active isolated app, called from one of its origins.
 *  - **The identity token** is what the developer's backend reads, verified
 *    against the key set this service publishes (`jwks`).
 *
 * ## Disabling and deleting
 *
 * An isolated app's accounts, and the sealed backups that are its users' only
 * cloud copy of their wallets, live under the app's id. Disabling an app keeps
 * all of it and brings it back when the app is enabled again. Deleting one
 * takes its realm along (`remove`): nothing is left orphaned under an id no
 * sign-in can reach any more, Authentik's sources included.
 *
 * ## Shared apps wait for Cosmos
 *
 * A shared app signs people in with their own Cosmos Pay Wallet, so not anyone
 * may have one (product owner, 2026-12-06): it is created with a request and
 * stays `pending` until Cosmos approves it from the platform admin
 * (`WalletAppsAdminService`). Changing an approved app's name, logo or origins,
 * the things its users see and trust, sends it back to review.
 *
 * ## Keys of its own
 *
 * Each app signs its identity tokens with its own Ed25519 key, published in its
 * own key set and rotated on its own. The seed is random, sealed at rest under
 * the wallet keyring, and never derived from a deployment secret, so no app's
 * tokens depend on Cosmos's keys and no app's key signs for another. An app's
 * Google and GitHub sign-in are the deployment's sources until it saves OAuth
 * clients of its own, held by Authentik sources of its own (`WalletAppSourcesService`).
 */
@Injectable()
export class WalletAppsService {
  private readonly logger = new Logger(WalletAppsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly sources: WalletAppSourcesService,
    private readonly logoProof: WalletAppLogoProof,
  ) {}

  private get walletAuth() {
    return this.config.get('walletAuth', { infer: true });
  }

  /** An app's key set address, or null where no identity token is issued. */
  jwksUrlOf(appId: string): string | null {
    const base = this.walletAuth.publicBaseUrl;
    return base ? `${base}${WALLET_APP_JWKS_PATH_PREFIX}${appId}` : null;
  }

  private wire(row: WalletAppRow) {
    return toWire(row, this.jwksUrlOf(row.id));
  }

  /* -------------------------------- registry ------------------------------- */

  /** The caller's organization, or a refusal: an app always has an owner. */
  private organizationOf(consumer: GatewayConsumer): string {
    if (!consumer.organizationId) {
      throw ApiError.forbidden(
        ApiErrorCode.WalletAppOrganizationRequired,
        'Wallet apps belong to an organization, and this key belongs to none. Use a key created in an organization.',
      );
    }
    return consumer.organizationId;
  }

  /** One of the organization's apps, or the 404 of a missing one. */
  private async owned(organizationId: string, id: string) {
    // A value that is not an app id is a missing app, before the table is read.
    const app = isWalletAppId(id)
      ? await this.prisma.walletApp.findFirst({
          where: { id, organizationId },
          select: WALLET_APP_PUBLIC_SELECT,
        })
      : null;
    if (!app) throw ApiError.notFound('Wallet app not found');
    return app;
  }

  /** Refuse origins and return URLs that could never match, naming each one. */
  private assertLists(
    dto: {
      allowedOrigins?: string[];
      returnUrls?: string[];
      chains?: string[];
    },
    shared: boolean,
  ): void {
    const problems = [
      ...originListProblems(dto.allowedOrigins ?? []),
      ...returnUrlListProblems(dto.returnUrls ?? []),
      ...chainListProblems(dto.chains ?? [], shared),
    ];
    if (problems.length > 0) {
      throw ApiError.badRequest(ApiErrorCode.ValidationFailed, problems);
    }
  }

  async create(consumer: GatewayConsumer, dto: CreateWalletAppDto) {
    const organizationId = this.organizationOf(consumer);
    const shared = dto.mode === 'shared';
    this.assertLists(dto, shared);
    if (!shared && dto.reviewRequest !== undefined) {
      throw ApiError.badRequest(
        ApiErrorCode.ValidationFailed,
        'reviewRequest is for shared apps only: an isolated app needs no review.',
      );
    }
    // A soft ceiling: two creates racing past it leave one app too many, which
    // costs nothing. The ceiling is about how many brands one tenant mails under.
    const count = await this.prisma.walletApp.count({
      where: { organizationId },
    });
    if (count >= WALLET_APP_MAX_PER_ORG) {
      throw ApiError.conflict(
        ApiErrorCode.WalletAppLimit,
        `This organization already has ${WALLET_APP_MAX_PER_ORG} wallet apps.`,
      );
    }
    const id = newWalletAppId();
    // Its first key with it, where keys can be sealed; otherwise the first token
    // or key set read makes one (`activeKey`).
    const key = this.walletAuth.backupKeyring.current
      ? this.sealedKey(id, newAppSigningKey())
      : null;
    const row = await this.prisma.walletApp.create({
      data: {
        id,
        organizationId,
        name: dto.name.trim(),
        logoUrl: dto.logoUrl ?? null,
        mode: shared ? WalletAppMode.SHARED : WalletAppMode.ISOLATED,
        allowedOrigins: distinct(dto.allowedOrigins),
        returnUrls: distinct(dto.returnUrls ?? []),
        methods: knownMethods(dto.methods),
        chains: knownChains(dto.chains ?? [DEFAULT_CHAIN]),
        ...(shared
          ? {
              review: WalletAppReview.PENDING,
              reviewRequest: dto.reviewRequest!.trim(),
            }
          : {}),
        ...(key ? { keys: { create: [key] } } : {}),
      },
      select: WALLET_APP_PUBLIC_SELECT,
    });
    return this.wire(row);
  }

  async findAll(consumer: GatewayConsumer) {
    const organizationId = this.organizationOf(consumer);
    const rows = await this.prisma.walletApp.findMany({
      where: { organizationId },
      orderBy: { createdAt: 'desc' },
      select: WALLET_APP_PUBLIC_SELECT,
    });
    return { data: rows.map((r) => this.wire(r)), total: rows.length };
  }

  async findOne(consumer: GatewayConsumer, id: string) {
    const app = await this.owned(this.organizationOf(consumer), id);
    const since = new Date(Date.now() - WALLET_APP_ACTIVE_WINDOW_MS);
    const [total, active30d, keys, clients] = await Promise.all([
      this.prisma.walletAppUser.count({ where: { appId: app.id } }),
      this.prisma.walletAppUser.count({
        where: { appId: app.id, lastSeenAt: { gte: since } },
      }),
      this.keysOf(app.id),
      this.prisma.walletAppOAuthClient.findMany({
        where: { appId: app.id },
        select: { method: true, clientId: true, updatedAt: true },
      }),
    ]);
    return {
      ...this.wire(app),
      users: { total, active30d },
      keys,
      oauthClients: WALLET_APP_OAUTH_METHODS.map((method) =>
        this.oauthClientWire(app.id, method, clients),
      ),
    };
  }

  async update(consumer: GatewayConsumer, id: string, dto: UpdateWalletAppDto) {
    const app = await this.owned(this.organizationOf(consumer), id);
    // Fixed at creation: an isolated app's users hold wallets that exist only in
    // it, and a shared app's hold none here at all. Neither turns into the other.
    if (dto.mode !== undefined && dto.mode !== app.mode.toLowerCase()) {
      throw ApiError.badRequest(
        ApiErrorCode.ValidationFailed,
        'mode is fixed when the app is created. Create another app for the other mode.',
      );
    }
    this.assertLists(dto, app.mode === WalletAppMode.SHARED);
    // What an approved shared app's users see and trust changed: Cosmos looks
    // at it again before it signs anyone else in.
    const rebranded =
      (dto.name !== undefined && dto.name.trim() !== app.name) ||
      (dto.logoUrl !== undefined && dto.logoUrl !== app.logoUrl) ||
      (dto.allowedOrigins !== undefined &&
        !sameOrigins(distinct(dto.allowedOrigins), app.allowedOrigins));
    const backToReview =
      app.mode === WalletAppMode.SHARED &&
      app.review === WalletAppReview.APPROVED &&
      rebranded;
    // Every save that sends a logo reads its domain's proof again: a new logo is
    // proven before it is mailed, and a developer who just published the proof
    // file saves again to have it read. Never at create: the file names the app's
    // id, which does not exist before the app does.
    const logoProven =
      dto.logoUrl !== undefined
        ? await this.logoProof.verify(dto.logoUrl, app.id)
        : undefined;
    const row = await this.prisma.walletApp.update({
      where: { id: app.id },
      data: {
        ...(backToReview
          ? {
              review: WalletAppReview.PENDING,
              reviewNote: null,
              reviewedAt: null,
              reviewedBy: null,
            }
          : {}),
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.logoUrl !== undefined
          ? {
              logoUrl: dto.logoUrl,
              logoVerifiedOrigin: logoProven ?? null,
              logoVerifiedAt: logoProven ? new Date() : null,
            }
          : {}),
        ...(dto.allowedOrigins !== undefined
          ? { allowedOrigins: distinct(dto.allowedOrigins) }
          : {}),
        ...(dto.returnUrls !== undefined
          ? { returnUrls: distinct(dto.returnUrls) }
          : {}),
        ...(dto.methods !== undefined
          ? { methods: knownMethods(dto.methods) }
          : {}),
        ...(dto.chains !== undefined
          ? { chains: knownChains(dto.chains) }
          : {}),
        ...(dto.status !== undefined
          ? {
              status:
                dto.status === 'disabled'
                  ? WalletAppStatus.DISABLED
                  : WalletAppStatus.ACTIVE,
            }
          : {}),
      },
      select: WALLET_APP_PUBLIC_SELECT,
    });
    return this.wire(row);
  }

  /**
   * Ask Cosmos to review a shared app again: after a rejection, or with a better
   * reason while it waits. An approved app has nothing to ask for.
   */
  async requestReview(
    consumer: GatewayConsumer,
    id: string,
    dto: RequestWalletAppReviewDto,
  ) {
    const app = await this.owned(this.organizationOf(consumer), id);
    if (app.mode !== WalletAppMode.SHARED) {
      throw ApiError.badRequest(
        ApiErrorCode.ValidationFailed,
        'Only shared apps are reviewed: an isolated app needs no approval.',
      );
    }
    if (app.review === WalletAppReview.APPROVED) {
      throw ApiError.badRequest(
        ApiErrorCode.ValidationFailed,
        'This app is approved already.',
      );
    }
    const row = await this.prisma.walletApp.update({
      where: { id: app.id },
      data: {
        review: WalletAppReview.PENDING,
        reviewRequest: dto.request.trim(),
        reviewNote: null,
        reviewedAt: null,
        reviewedBy: null,
      },
      select: WALLET_APP_PUBLIC_SELECT,
    });
    return this.wire(row);
  }

  /**
   * Delete an app for good, in one transaction. An isolated app's realm goes with
   * it: its accounts, their sealed backups (the users' cloud copy of their
   * wallets; the wallets themselves stay on the users' devices) and any sign-in
   * still open in it. A shared app's users keep their Cosmos Pay Wallet; only
   * their link to the app goes. The id is never issued again (24 random hex
   * characters), so a token naming it verifies for nobody.
   */
  async remove(consumer: GatewayConsumer, id: string) {
    const app = await this.owned(this.organizationOf(consumer), id);
    // Authentik first: the developer's secrets live there, and a failure keeps
    // the app so deleting it again finishes the job.
    const clients = await this.prisma.walletAppOAuthClient.findMany({
      where: { appId: app.id },
      select: { sourceSlug: true },
    });
    if (clients.length && !this.sources.origin) {
      this.logger.warn(
        `wallet app ${app.id} deleted without Authentik access: delete its sources by hand (${clients.map((c) => c.sourceSlug).join(', ')})`,
      );
    } else {
      for (const client of clients)
        await this.sources.remove(client.sourceSlug);
    }
    await this.prisma.$transaction([
      this.prisma.walletLoginCode.deleteMany({ where: { realm: app.id } }),
      this.prisma.walletAuthHandshake.deleteMany({ where: { realm: app.id } }),
      // Cascades to each account's backups, its addresses on every chain and
      // its row in wallet_app_user.
      this.prisma.walletAccount.deleteMany({ where: { realm: app.id } }),
      // Cascades to the users left (a shared app's links to Cosmos accounts),
      // the app's signing keys and its OAuth client rows.
      this.prisma.walletApp.delete({ where: { id: app.id } }),
    ]);
    return { id: app.id, deleted: true };
  }

  async listUsers(
    consumer: GatewayConsumer,
    id: string,
    query: QueryWalletAppUsersDto,
  ) {
    const app = await this.owned(this.organizationOf(consumer), id);
    const [rows, total] = await Promise.all([
      this.prisma.walletAppUser.findMany({
        where: { appId: app.id },
        orderBy: { lastSeenAt: 'desc' },
        take: query.take,
        skip: query.skip,
        select: {
          id: true,
          createdAt: true,
          lastSeenAt: true,
          walletAccount: {
            select: {
              email: true,
              name: true,
              avatar: true,
              method: true,
              chain: true,
              address: true,
              backups: {
                select: { chain: true, address: true },
                orderBy: { updatedAt: 'desc' },
              },
            },
          },
        },
      }),
      this.prisma.walletAppUser.count({ where: { appId: app.id } }),
    ]);
    return {
      data: rows.map((r) => ({
        id: r.id,
        email: r.walletAccount.email,
        name: r.walletAccount.name,
        avatar: r.walletAccount.avatar,
        method: r.walletAccount.method.toLowerCase(),
        // What the app's tokens list: its users' wallets on its chains.
        wallets: walletsOf(r.walletAccount, app.chains),
        createdAt: r.createdAt,
        lastSeenAt: r.lastSeenAt,
      })),
      total,
      take: query.take,
      skip: query.skip,
    };
  }

  /* --------------------------------- sign-in ------------------------------- */

  /**
   * The app a sign-in request is for, or null for the Cosmos Pay Wallet's own.
   *
   * The one gate every app-aware route goes through: an app id of the right
   * shape, an ACTIVE ISOLATED app, and a browser `Origin` that is one of its
   * origins. A shared app's users sign in inside the Cosmos Pay Wallet, never from
   * the app's page, so a shared app is refused here like a missing one; one Cosmos
   * has not approved is refused saying so, since that is what its developer must
   * act on.
   */
  async resolveForSignIn(
    appId: string | undefined,
    origin: string | undefined,
  ): Promise<SignInApp | null> {
    const id = appId?.trim();
    if (!id) return null;
    const app = isWalletAppId(id)
      ? await this.prisma.walletApp.findUnique({
          where: { id },
          select: {
            id: true,
            name: true,
            logoUrl: true,
            logoVerifiedOrigin: true,
            mode: true,
            status: true,
            review: true,
            allowedOrigins: true,
            returnUrls: true,
            methods: true,
            chains: true,
            oauthClients: { select: { method: true, sourceSlug: true } },
          },
        })
      : null;
    if (
      app?.status === WalletAppStatus.ACTIVE &&
      app.mode === WalletAppMode.SHARED &&
      app.review !== WalletAppReview.APPROVED
    ) {
      throw ApiError.forbidden(
        ApiErrorCode.WalletAppNotApproved,
        'This shared app is waiting for Cosmos to approve it, or was not approved. Its status is on the developer platform.',
      );
    }
    if (
      !app ||
      app.status !== WalletAppStatus.ACTIVE ||
      app.mode !== WalletAppMode.ISOLATED
    ) {
      throw ApiError.badRequest(
        ApiErrorCode.WalletAppUnavailable,
        'No active isolated wallet app by that id. Check X-Cosmos-App, and that the app is not disabled or in shared mode.',
      );
    }
    if (!originAllowed(origin, app.allowedOrigins)) {
      throw ApiError.forbidden(
        ApiErrorCode.WalletAppOriginNotAllowed,
        'This page’s origin is not one of the app’s allowed origins. Add it to the app on the developer platform.',
      );
    }
    const oauthSources: Partial<Record<WalletAppOAuthMethod, string>> = {};
    for (const client of app.oauthClients) {
      if (isOauthMethod(client.method)) {
        oauthSources[client.method] = client.sourceSlug;
      }
    }
    return {
      id: app.id,
      name: app.name,
      emailLogoUrl: mailableLogoUrl(app.logoUrl, app.logoVerifiedOrigin),
      methods: knownMethods(app.methods),
      chains: knownChains(app.chains),
      returnUrls: app.returnUrls,
      oauthSources,
    };
  }

  /**
   * The return URLs a realm's callback may redirect to: null for the Cosmos Pay
   * Wallet (the deployment's own `WALLET_AUTH_RETURN_URLS` apply), the app's list
   * for an active app, and none for an app that was disabled while the handshake
   * was open, which then ends on the callback page.
   */
  async returnUrlsOf(realm: string): Promise<string[] | null> {
    if (realm === COSMOS_REALM) return null;
    const app = isWalletAppId(realm)
      ? await this.prisma.walletApp.findUnique({
          where: { id: realm },
          select: { status: true, returnUrls: true },
        })
      : null;
    return app?.status === WalletAppStatus.ACTIVE ? app.returnUrls : [];
  }

  /**
   * What the provider's pages may show of the app a sign-in is for: its name, and
   * its logo only on the code email's terms (`mailableLogoUrl`: https, on the
   * origin whose `/.well-known/cosmos-pay.json` lists the app). Null for the Cosmos
   * Pay Wallet's own realm and for an app that is no longer active.
   */
  async brandOf(
    realm: string,
  ): Promise<{ name: string; logoUrl: string | null } | null> {
    const id = appIdOfRealm(realm);
    const app =
      id && isWalletAppId(id)
        ? await this.prisma.walletApp.findUnique({
            where: { id },
            select: {
              name: true,
              logoUrl: true,
              logoVerifiedOrigin: true,
              status: true,
            },
          })
        : null;
    if (app?.status !== WalletAppStatus.ACTIVE) return null;
    return {
      name: app.name,
      logoUrl: mailableLogoUrl(app.logoUrl, app.logoVerifiedOrigin),
    };
  }

  /**
   * Record that an account signed in to an app, and answer the user's id in it.
   * One row per app and account; a later sign-in only moves `lastSeenAt`.
   */
  async recordUser(appId: string, walletAccountId: string) {
    const now = new Date();
    return this.prisma.walletAppUser.upsert({
      where: { appId_walletAccountId: { appId, walletAccountId } },
      create: { appId, walletAccountId, lastSeenAt: now },
      update: { lastSeenAt: now },
      select: { id: true },
    });
  }

  /**
   * The identity token for one user of one app, signed with the app's active key.
   * It lists the user's wallets on the app's chains only.
   */
  async issueIdentityToken(
    app: { id: string; chains: readonly string[] },
    userId: string,
    account: {
      email: string;
      name: string | null;
      avatar: string | null;
      method: string;
      chain: string;
      address: string;
      backups: { chain: string; address: string }[];
    },
  ) {
    const issuer = this.walletAuth.publicBaseUrl;
    if (!issuer) {
      throw ApiError.misconfigured(
        'Identity tokens are not available on this deployment.',
        'WALLET_AUTH_PUBLIC_BASE_URL is not set: it is the issuer of wallet app identity tokens.',
      );
    }
    const key = await this.activeKey(app.id);
    const { token, expiresInSeconds } = signIdentityToken(
      {
        issuer: issuer.replace(/\/+$/, ''),
        appId: app.id,
        userId,
        email: account.email,
        name: account.name,
        avatar: account.avatar,
        method: account.method.toLowerCase(),
        wallets: walletsOf(account, app.chains),
      },
      key,
    );
    return { identityToken: token, expiresInSeconds };
  }

  /* ---------------------------------- keys --------------------------------- */

  /**
   * One app's public key set: its active key, and the keys it retired less than
   * `WALLET_APP_KEY_RETIRED_GRACE_S` ago. Public, read by the app's backend; a
   * missing or deleted app is the 404 of a missing one. A disabled app keeps its
   * key set, so the tokens it already issued still verify until they expire.
   */
  async jwks(id: string) {
    const app = isWalletAppId(id)
      ? await this.prisma.walletApp.findUnique({
          where: { id },
          select: { id: true },
        })
      : null;
    if (!app) throw ApiError.notFound('Wallet app not found');
    // An app made before keys existed, or where none could be sealed yet.
    await this.activeKey(app.id);
    const rows = await this.prisma.walletAppKey.findMany({
      where: { appId: app.id, ...this.publishedWhere() },
      orderBy: { createdAt: 'desc' },
      select: { kid: true, publicKey: true },
    });
    return { keys: rows.map(publicJwk) };
  }

  /** The app's signing keys, the active one first. */
  async listKeys(consumer: GatewayConsumer, id: string) {
    const app = await this.owned(this.organizationOf(consumer), id);
    await this.activeKey(app.id);
    return { data: await this.keysOf(app.id) };
  }

  /**
   * Replace the app's active key with a new one. The old key retires, and stays
   * published until the tokens it signed expire, unless `revokePrevious` drops it
   * (and every other key the app had) at once. Retired keys past their grace go.
   */
  async rotateKey(
    consumer: GatewayConsumer,
    id: string,
    dto: RotateWalletAppKeyDto,
  ) {
    const app = await this.owned(this.organizationOf(consumer), id);
    const key = this.sealedKey(app.id, newAppSigningKey());
    const now = new Date();
    const expired = new Date(
      now.getTime() - WALLET_APP_KEY_RETIRED_GRACE_S * 1000,
    );
    await this.prisma.$transaction([
      dto.revokePrevious
        ? this.prisma.walletAppKey.deleteMany({ where: { appId: app.id } })
        : this.prisma.walletAppKey.updateMany({
            where: { appId: app.id, status: WalletAppKeyStatus.ACTIVE },
            data: { status: WalletAppKeyStatus.RETIRED, retiredAt: now },
          }),
      this.prisma.walletAppKey.deleteMany({
        where: {
          appId: app.id,
          status: WalletAppKeyStatus.RETIRED,
          retiredAt: { lt: expired },
        },
      }),
      this.prisma.walletAppKey.create({ data: { appId: app.id, ...key } }),
    ]);
    return { data: await this.keysOf(app.id) };
  }

  /** Keys still in the key set: the active one and the recently retired. */
  private publishedWhere(): Prisma.WalletAppKeyWhereInput {
    const since = new Date(Date.now() - WALLET_APP_KEY_RETIRED_GRACE_S * 1000);
    return {
      OR: [
        { status: WalletAppKeyStatus.ACTIVE },
        { status: WalletAppKeyStatus.RETIRED, retiredAt: { gte: since } },
      ],
    };
  }

  private async keysOf(appId: string) {
    const rows = await this.prisma.walletAppKey.findMany({
      where: { appId, ...this.publishedWhere() },
      orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
      select: { kid: true, status: true, createdAt: true, retiredAt: true },
    });
    return rows.map(keyToWire);
  }

  /** A new key as its row stores it, the seed sealed for this app and kid. */
  private sealedKey(appId: string, key: AppSigningKey) {
    const current = this.walletAuth.backupKeyring.current;
    if (!current) {
      throw ApiError.misconfigured(
        'Identity tokens are not available on this deployment.',
        'WALLET_BACKUP_ENCRYPTION_KEY is not set: app signing keys are sealed at rest with it.',
      );
    }
    return {
      kid: key.kid,
      publicKey: key.publicKey,
      sealedSeed: sealAtRest(
        key.seed,
        WALLET_APP_KEY_SEAL_CONTEXT,
        appKeySealAddress(appId, key.kid),
        current,
      ),
    };
  }

  /**
   * The app's active key, opened, made on first use. Two requests making the
   * first key at once meet the partial unique index (one active key per app),
   * and the loser reads the winner's.
   */
  private async activeKey(appId: string): Promise<AppSigningKey> {
    const read = () =>
      this.prisma.walletAppKey.findFirst({
        where: { appId, status: WalletAppKeyStatus.ACTIVE },
        select: { kid: true, publicKey: true, sealedSeed: true },
      });
    let row = await read();
    if (!row) {
      const key = this.sealedKey(appId, newAppSigningKey());
      try {
        row = await this.prisma.walletAppKey.create({
          data: { appId, ...key },
          select: { kid: true, publicKey: true, sealedSeed: true },
        });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        row = await read();
        if (!row) throw error;
      }
    }
    try {
      const seed = openAtRest(
        row.sealedSeed,
        WALLET_APP_KEY_SEAL_CONTEXT,
        appKeySealAddress(appId, row.kid),
        this.walletAuth.backupKeyring,
      );
      return { kid: row.kid, publicKey: row.publicKey, seed };
    } catch (error) {
      this.logger.error(
        `signing key ${row.kid} of wallet app ${appId} could not be opened: ${String(error)}`,
      );
      throw ApiError.misconfigured(
        'Identity tokens are not available for this app right now.',
        'An app signing key no longer opens with the configured wallet keyring (WALLET_BACKUP_ENCRYPTION_KEY and its previous keys).',
      );
    }
  }

  /* ------------------------------ OAuth clients ---------------------------- */

  /** One method's client as the API answers it, saved or not. */
  private oauthClientWire(
    appId: string,
    method: WalletAppOAuthMethod,
    rows: { method: string; clientId: string; updatedAt: Date }[],
  ) {
    const row = rows.find((r) => r.method === method);
    const origin = this.sources.origin;
    return {
      method,
      clientId: row?.clientId ?? null,
      redirectUri: origin
        ? sourceRedirectUri(origin, appSourceSlug(appId, method))
        : null,
      updatedAt: row?.updatedAt ?? null,
    };
  }

  /** A method that takes the app's own client, or a refusal. */
  private oauthMethod(method: string): WalletAppOAuthMethod {
    if (!isOauthMethod(method)) {
      throw ApiError.badRequest(
        ApiErrorCode.ValidationFailed,
        `method must be one of: ${WALLET_APP_OAUTH_METHODS.join(', ')}`,
      );
    }
    return method;
  }

  /**
   * Save the app's own OAuth client for a method: its Authentik source is made
   * or updated with the credentials, and only the client id is kept here.
   */
  async saveOAuthClient(
    consumer: GatewayConsumer,
    id: string,
    methodParam: string,
    dto: SaveWalletAppOAuthClientDto,
  ) {
    const method = this.oauthMethod(methodParam);
    const app = await this.owned(this.organizationOf(consumer), id);
    const clientId = dto.clientId.trim();
    const sourceSlug = await this.sources.save(app.id, method, {
      clientId,
      clientSecret: dto.clientSecret.trim(),
    });
    const row = await this.prisma.walletAppOAuthClient.upsert({
      where: { appId_method: { appId: app.id, method } },
      create: { appId: app.id, method, sourceSlug, clientId },
      update: { clientId, sourceSlug },
      select: { method: true, clientId: true, updatedAt: true },
    });
    return this.oauthClientWire(app.id, method, [row]);
  }

  /**
   * Remove the app's client for a method: its Authentik source goes, and the
   * method stops being offered until a client is saved again.
   */
  async removeOAuthClient(
    consumer: GatewayConsumer,
    id: string,
    methodParam: string,
  ) {
    const method = this.oauthMethod(methodParam);
    const app = await this.owned(this.organizationOf(consumer), id);
    const row = await this.prisma.walletAppOAuthClient.findUnique({
      where: { appId_method: { appId: app.id, method } },
      select: { id: true, sourceSlug: true },
    });
    if (row) {
      await this.sources.remove(row.sourceSlug);
      await this.prisma.walletAppOAuthClient.delete({ where: { id: row.id } });
    }
    return this.oauthClientWire(app.id, method, []);
  }
}
