import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  WalletAuthHandshakeStatus,
  WalletAuthMethod,
  WalletAuthProvider,
  WalletLoginCodeStatus,
} from '@generated/prisma/client';
import { Keypair } from '@stellar/stellar-sdk';
import { AppConfig, type StellarNetwork } from '@/config/configuration';
import { DEFAULT_CHAIN } from '@/chains/chains.constants';
import {
  normalizeWalletAddress,
  type WalletChain,
} from '@/chains/wallet-chains';
import { verifyWalletMessage } from '@/chains/wallet-message-signature';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import { OidcService } from '@/common/oidc/oidc.service';
import { isReturnUrlAllowed, returnRedirectUrl } from '@/common/return-url';
import { openJson, sealJson } from '@/common/sealed-box';
import { WalletKeysService } from '@/gateway-keys/wallet-keys.service';
import { BackupCipher } from '@/wallet-auth/backup-cipher';
import { MailerService } from '@/mailer/mailer.service';
import { minutesUntil, renderLoginCodeEmail } from '@/mailer/wallet-emails';
import { PrismaService } from '@/prisma/prisma.service';
import {
  WalletAppsService,
  type AppRequest,
  type SignInApp,
} from '@/wallet-apps/wallet-apps.service';
import {
  appIdOfRealm,
  isOauthMethod,
  realmOf,
} from '@/wallet-apps/wallet-app-rules';
import {
  COSMOS_REALM,
  WALLET_APP_OAUTH_METHOD_LABELS as OAUTH_METHOD_LABEL,
} from '@/wallet-apps/wallet-apps.constants';
import {
  fetchAccountSigners,
  parseAccountSigners,
  signedByCurrentSigner,
} from '@/stellar/account-signers';
import {
  buildSponsoredRecoverySetup,
  sponsorableDeviceKey,
} from '@/wallet-auth/recovery-setup';
import {
  HANDSHAKE_TTL_MS,
  LOGIN_CODE_DAILY_CAP,
  LOGIN_CODE_MAX_ATTEMPTS,
  LOGIN_CODE_RESEND_MS,
  LOGIN_CODE_TTL_MS,
  OIDC_MAX_AGE_S,
  SESSION_TTL_MS,
  AUTHENTIK_MFA_SETTINGS_PATH,
  WALLET_MAX_BACKUPS,
} from '@/wallet-auth/wallet-auth.constants';
import {
  PROVIDER_ENDPOINTS,
  PROVIDER_WIRE,
  addressesMessage,
  addressesRefusal,
  walletChainRefusal,
  appSessionMessage,
  authorizationUrl,
  sourceFlowUrl,
  authentikProvedInbox,
  bindingMatches,
  backupMessage,
  callbackUrl,
  fallbackName,
  finishMessage,
  githubIdentity,
  googleIdentity,
  isBackupBox,
  isOidcProvider,
  isStellarAddress,
  issueSessionToken,
  methodOfProvider,
  newPkcePair,
  normalizeEmail,
  pkceMatches,
  providerFromWire,
  randomToken,
  readSessionToken,
  recoverySetupMessage,
  mfaSettingsUrl,
  sha256Hex,
  signedAtFresh,
  sixDigitCode,
  verifyWalletSignature,
  type IdentityFailure,
  type IdentityResult,
  type ProviderIdentity,
  type WalletAuthIdentity,
} from '@/wallet-auth/wallet-auth-core';
import {
  ClaimWalletOauthDto,
  FinishWalletSignInDto,
  RenewWalletAppTokenDto,
  ReplaceWalletAddressesDto,
  ReplaceWalletBackupDto,
  SponsorRecoverySetupDto,
  StartWalletEmailDto,
  StartWalletOauthDto,
  VerifyWalletEmailDto,
} from '@/wallet-auth/dto/wallet-auth.dto';

/**
 * What a provider callback learned: who, whether the provider confirmed the
 * email, and — from an OIDC provider — its ID token.
 */
type ReadIdentity =
  | {
      ok: true;
      identity: ProviderIdentity;
      emailVerified: boolean;
      idToken: string | null;
    }
  | { ok: false; error: IdentityFailure };

/** What the callback route needs to render a page for the person. */
export interface CallbackOutcome {
  ok: boolean;
  /** A token the page maps to a sentence. Never prose. */
  reason:
    | 'ok'
    | 'expired'
    | 'denied'
    | 'email_unverified'
    | 'profile_invalid'
    | 'failed';
  /**
   * The wallet's own URL to send the browser to, with the `state` and reason,
   * instead of rendering a page. Only when the handshake asked for one and it is
   * still allowlisted; null renders the page.
   */
  redirectTo: string | null;
}

/**
 * The wallet's own sign-in: Google, GitHub or an emailed code — and the key
 * stays on the device.
 *
 * ## What this is, and what it is not
 *
 * A sign-in here proves WHO someone is. It never touches a key: a new wallet
 * generates its seed on the device and seals it under the person's password, and
 * this service is handed the sealed box. A sign-in on the next device gets the
 * box back; only the password opens it, and the password never arrives here. So
 * two different questions are answered by two different parties — "who is this"
 * by a provider or a mailbox, "may they have the wallet" by the password.
 *
 * ## How an email is trusted
 *
 *  - A provider's VERIFIED email is enough to create a NEW account. The
 *    authorization URL works in anyone's browser, so a stranger can start a
 *    sign-in and send someone the link; for an email with no account that buys
 *    them an empty account they could squat, never a wallet with money in it.
 *  - An email that ALREADY has an account gets nothing on the provider's word. A
 *    code goes to that inbox and only the code finishes the sign-in. Whoever
 *    consented reads the inbox; a stranger who sent them the link does not. That
 *    is also the only door to an existing backup, which is the thing worth
 *    stealing.
 *  - Except when Authentik's own login WAS the inbox: its emailed sign-in link
 *    (the `wallet-source-email` flow), opened in the browser that asked for it.
 *    Its ID token then carries `AUTHENTIK_INBOX_PROVEN_CLAIM`, and the account is
 *    signed in with no second email. What that link cannot tell apart, and the
 *    code could: a stranger who sent someone the email flow's URL, and got them to
 *    type their own address and open the link in that same browser, collects the
 *    sign-in. The code would have had to be read out to them.
 *  - An email Authentik signed for but has NOT confirmed is treated the same
 *    way, new account or not: the code to that inbox is the confirmation the
 *    provider did not give, so the person is sent one instead of a dead end.
 *  - An email sign-in is the inbox proof itself, so it needs nothing else.
 *
 * ## The three steps, and what each hands out
 *
 *  1. Prove the email — `startOauth` / `handleCallback` / `claimOauth`, or
 *     `startEmail` / `verifyEmail`. Ends in `ready`: the identity, whether an
 *     account exists, the backup if there is one, and a short-lived session
 *     token. No credential yet.
 *  2. `finish` — the session token plus a signature by the Stellar key the
 *     device now holds. Creates or links the account and stores the backup.
 *  3. Later, `replaceBackupBox` — the device re-seals the box under a new
 *     password. No sign-in: the signature by the backup's own key is the
 *     credential.
 *
 * The signature in step 2 is what binds the account to a KEY rather than to
 * whoever holds a session token. The token proves an email; the signature proves
 * the device holds the address the account is being attached to.
 *
 * ## Authentik, and the two flows it has to live beside
 *
 * The preferred door is the operator's OpenID Connect provider — Authentik. It
 * owns passwords, MFA and the Google/GitHub sources, and what it hands back is an
 * ID token signed with ITS key, verified here against its published key set with
 * this service's own PKCE and nonce on the leg to it. The direct Google and
 * GitHub doors remain for a self-hosted deployment with no Authentik: they are
 * the same protocol from the wallet's side, and `providers()` says which exist.
 *
 * Every route here is reached THROUGH APISIX with the shared public key (the
 * provider callback excepted, which a browser navigates to). Authentik proves
 * the person; APISIX proves the caller is a wallet talking through the gateway.
 * The two are independent checks and neither replaces the other.
 *
 * The ID token has one more job: it is what the SEP-30 recovery servers accept as
 * the person's identity (`src/recovery/`), because they can verify it without
 * trusting this service. So it is released to the device only alongside an inbox
 * proof — see `claimOauth` — and never stored past redemption.
 *
 * Moved here from the developer platform, which no longer serves any of it.
 */
@Injectable()
export class WalletAuthService {
  private readonly logger = new Logger(WalletAuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly oidc: OidcService,
    private readonly mailer: MailerService,
    private readonly walletKeys: WalletKeysService,
    private readonly backupCipher: BackupCipher,
    private readonly walletApps: WalletAppsService,
  ) {}

  /** The app a request comes from, checked; null for the Cosmos Pay Wallet. */
  private resolveApp(client: AppRequest = {}): Promise<SignInApp | null> {
    return this.walletApps.resolveForSignIn(client.appId, client.origin);
  }

  private get settings() {
    return this.config.get('walletAuth', { infer: true });
  }

  /* ------------------------------- providers ------------------------------ */

  /** Credentials for one provider, or null when this deployment has none. */
  private credentials(
    provider: WalletAuthProvider,
  ): { clientId: string; clientSecret: string } | null {
    const pair =
      provider === WalletAuthProvider.AUTHENTIK
        ? this.settings.oidc.issuer
          ? this.settings.oidc
          : { clientId: '', clientSecret: '' }
        : provider === WalletAuthProvider.GOOGLE
          ? this.settings.google
          : this.settings.github;
    return pair.clientId && pair.clientSecret
      ? { clientId: pair.clientId, clientSecret: pair.clientSecret }
      : null;
  }

  /**
   * Which doors this deployment actually has.
   *
   * Reported rather than assumed, so a wallet renders the buttons that work. A
   * compiled-in list is how a self-hosted deployment with no Google credentials
   * shows a Google button that dies at the consent screen.
   */
  async providers(client: AppRequest = {}): Promise<{
    providers: string[];
    sources: { id: string; name: string }[];
    email: boolean;
    mfaSettingsUrl: string | null;
    chains?: string[];
  }> {
    const app = await this.resolveApp(client);
    const doors = this.deploymentDoors();
    if (!app) return doors;
    return {
      // Never a direct provider: those hold Cosmos's own Google and GitHub
      // credentials. Nor Authentik's own login page, which lists every door the
      // operator has, not the app's: an app starts Authentik only at a source.
      providers: [],
      sources: this.appSources(app, doors.sources),
      email: doors.email && app.methods.includes('email'),
      mfaSettingsUrl: null,
      // The wallets to make: the app's chains, and no other (`finish`).
      chains: app.chains,
    };
  }

  /**
   * The sources an app's users see, each under the method's name: Cosmos Pay's
   * own sign-in by default, the deployment's source of that name, so an app works
   * with nothing to set up (product owner, 2026-12-06: "simplemente usa la de
   * cosmos"); Google or GitHub through the app's own source instead once its
   * developer saved a client of their own. Only what the app enabled, and only
   * through Authentik.
   */
  private appSources(
    app: SignInApp,
    deployment: { id: string; name: string }[],
  ): { id: string; name: string }[] {
    if (!this.credentials(WalletAuthProvider.AUTHENTIK)) return [];
    const out: { id: string; name: string }[] = [];
    for (const method of app.methods) {
      if (isOauthMethod(method) && app.oauthSources[method]) {
        out.push({ id: method, name: OAUTH_METHOD_LABEL[method] });
      } else if (method !== 'email') {
        const source = deployment.find((s) => s.id === method);
        if (source) out.push(source);
      }
    }
    return out;
  }

  /**
   * The Authentik source a sign-in starts at, from the source the wallet named.
   * In an app, a method it enabled: Google or GitHub become the app's own source
   * when it has one, anything else the deployment's source of that name. Outside an app,
   * one of the deployment's sources as `providers()` listed them. Never a slug
   * taken on trust, which would open whatever flow its name points at.
   */
  private sourceFor(app: SignInApp | null, source: string): string {
    const refuse = (message: string) =>
      ApiError.badRequest(ApiErrorCode.WalletProviderUnavailable, message);
    const deployment = (this.settings.oidc.sources ?? []).some(
      (s) => s.slug === source,
    );
    if (!app) {
      if (!deployment) throw refuse(`Unknown sign-in source: ${source}`);
      return source;
    }
    if (!(app.methods as string[]).includes(source)) {
      throw refuse('That sign-in method is not enabled for this app.');
    }
    if (isOauthMethod(source) && app.oauthSources[source]) {
      return app.oauthSources[source];
    }
    if (source === 'email' || !deployment) {
      throw refuse(`Unknown sign-in source: ${source}`);
    }
    return source;
  }

  /** Every door this deployment has, before any app narrows it. */
  private deploymentDoors(): {
    providers: string[];
    sources: { id: string; name: string }[];
    email: boolean;
    mfaSettingsUrl: string | null;
  } {
    // Authentik first: where it is configured it is the door to prefer.
    const available = (
      [
        WalletAuthProvider.AUTHENTIK,
        WalletAuthProvider.GOOGLE,
        WalletAuthProvider.GITHUB,
      ] as const
    )
      .filter((p) => this.credentials(p) !== null)
      .map((p) => PROVIDER_WIRE[p]);
    const authentik = this.credentials(WalletAuthProvider.AUTHENTIK) !== null;
    return {
      providers: available,
      // Authentik's own sources, each a button of its own that starts there
      // (`source` on /oauth/authorize). Only through Authentik, so only with it.
      sources: authentik
        ? (this.settings.oidc.sources ?? []).map(({ slug, name }) => ({
            id: slug,
            name,
          }))
        : [],
      email: this.emailAvailable(),
      // Only with Authentik: the direct Google and GitHub doors have no second
      // factor of this service's choosing to manage.
      mfaSettingsUrl: this.credentials(WalletAuthProvider.AUTHENTIK)
        ? mfaSettingsUrl(this.settings.oidc.issuer, AUTHENTIK_MFA_SETTINGS_PATH)
        : null,
    };
  }

  /** The email door needs a sender for the code and a way to mint the keys. */
  private emailAvailable(): boolean {
    return this.mailer.configured && this.walletKeys.configured;
  }

  /* --------------------------------- OAuth -------------------------------- */

  /**
   * Open a handshake and hand back the URL to put in a browser.
   *
   * Nothing is reserved by this: a handshake is a row and a URL. The `state` is
   * random and unique, and it is the only thing that travels through the
   * browser — the verifier behind `codeChallenge` stays on the device and is
   * what redemption actually requires.
   */
  async startOauth(dto: StartWalletOauthDto, client: AppRequest = {}) {
    const app = await this.resolveApp(client);
    const provider = providerFromWire(dto.provider);
    if (!provider) {
      throw ApiError.badRequest(
        ApiErrorCode.WalletProviderUnavailable,
        `Unknown provider: ${dto.provider}`,
      );
    }

    const creds = this.credentials(provider);
    if (!creds) {
      throw ApiError.unavailable(
        ApiErrorCode.WalletProviderUnavailable,
        `${PROVIDER_WIRE[provider]} sign-in is not configured on this deployment.`,
      );
    }
    const named = dto.source?.trim() || null;
    if (named && provider !== WalletAuthProvider.AUTHENTIK) {
      throw ApiError.badRequest(
        ApiErrorCode.WalletProviderUnavailable,
        `Unknown sign-in source: ${named}`,
      );
    }
    // In an app, only through one of the sources `providers()` listed for it:
    // never a direct provider (Cosmos's own credentials), never Authentik's own
    // login page (every door the operator has).
    if (app && !named) {
      throw ApiError.badRequest(
        ApiErrorCode.WalletProviderUnavailable,
        'That sign-in method is not enabled for this app.',
      );
    }
    const source = named ? this.sourceFor(app, named) : null;
    const baseUrl = this.requireBaseUrl();
    const returnTo = dto.returnTo?.trim() || null;
    if (
      returnTo &&
      !isReturnUrlAllowed(
        returnTo,
        app ? app.returnUrls : this.settings.returnUrls,
      )
    ) {
      throw ApiError.badRequest(
        ApiErrorCode.WalletReturnUrlNotAllowed,
        app
          ? 'returnTo is not one of this app’s return URLs.'
          : 'returnTo is not one of this deployment’s wallet return URLs (WALLET_AUTH_RETURN_URLS).',
      );
    }

    const state = randomToken();
    const expiresAt = new Date(Date.now() + HANDSHAKE_TTL_MS);

    // An OIDC provider gets its own PKCE pair and a nonce, both held here: the
    // pair binds the provider's code to this handshake, the nonce binds the ID
    // token to it. Neither ever reaches the device or the browser in the clear.
    let oidc: {
      verifier: string;
      nonce: string;
      endpoint: string;
      challenge: string;
    } | null = null;
    if (isOidcProvider(provider)) {
      const discovery = await this.discoverOidc();
      const pkce = newPkcePair();
      oidc = {
        verifier: pkce.verifier,
        challenge: pkce.challenge,
        nonce: randomToken(),
        endpoint: discovery.authorizationEndpoint,
      };
    }

    await this.prisma.walletAuthHandshake.create({
      data: {
        state,
        realm: realmOf(app),
        provider,
        codeChallenge: dto.codeChallenge,
        status: WalletAuthHandshakeStatus.PENDING,
        expiresAt,
        providerVerifier: oidc?.verifier ?? null,
        nonce: oidc?.nonce ?? null,
        returnTo,
      },
    });

    const request = authorizationUrl(provider, {
      clientId: creds.clientId,
      redirectUri: callbackUrl(baseUrl, provider),
      state,
      oidc: oidc
        ? {
            authorizationEndpoint: oidc.endpoint,
            codeChallenge: oidc.challenge,
            nonce: oidc.nonce,
          }
        : undefined,
    });
    const url = source
      ? sourceFlowUrl(this.settings.oidc.issuer, source, request)
      : request;
    if (!url) {
      throw ApiError.unavailable(
        ApiErrorCode.WalletProviderUnavailable,
        'The Authentik issuer and its authorization endpoint are not on one origin, so a source cannot return to the request.',
      );
    }

    return { state, authorizationUrl: url, expiresAt };
  }

  /**
   * Where the provider returns the browser.
   *
   * Everything this learns is written to the handshake row; nothing is handed to
   * the browser but a page, or a redirect to the wallet carrying the `state` it
   * already had. The device collects the identity by presenting the verifier,
   * which the browser never had.
   */
  async handleCallback(
    providerWire: string,
    params: { code?: string; state?: string; error?: string },
  ): Promise<CallbackOutcome> {
    const provider = providerFromWire(providerWire);
    const state = params.state?.trim();
    if (!provider || !state)
      return { ok: false, reason: 'expired', redirectTo: null };

    const handshake = await this.prisma.walletAuthHandshake.findUnique({
      where: { state },
    });
    const target = await this.returnTarget(
      handshake?.provider === provider ? handshake : null,
    );
    const outcome = this.callbackOutcome(target, state);
    // A handshake that is not PENDING has already been answered, and answering
    // it twice is how a second callback overwrites the first one's identity.
    if (
      !handshake ||
      handshake.provider !== provider ||
      handshake.status !== WalletAuthHandshakeStatus.PENDING ||
      handshake.expiresAt.getTime() < Date.now()
    ) {
      return outcome('expired');
    }

    if (params.error || !params.code) {
      await this.failHandshake(state, 'denied');
      return outcome('denied');
    }

    let identity: ReadIdentity;
    try {
      identity = await this.readIdentity(provider, params.code, handshake);
    } catch (error) {
      this.logger.warn(
        `wallet sign-in: ${PROVIDER_WIRE[provider]} exchange failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      await this.failHandshake(state, 'failed');
      return outcome('failed');
    }

    if (!identity.ok) {
      await this.failHandshake(state, identity.error);
      return outcome(identity.error);
    }

    // Authentik's emailed link proves the inbox, not that the wallet holding this
    // handshake is in this browser: anyone can open a handshake and send someone its
    // URL. So that proof counts only with a value sent to THIS browser, through the
    // wallet's own return URL, which the stranger's wallet never sees (`claimOauth`).
    // No return URL, no value — and the emailed code, as before.
    const binding =
      target &&
      provider === WalletAuthProvider.AUTHENTIK &&
      identity.emailVerified &&
      authentikProvedInbox(identity.idToken)
        ? randomToken()
        : null;

    // Conditional on PENDING, so two callbacks racing on one `state` cannot both
    // write an identity — the second one finds nothing to update.
    const written = await this.prisma.walletAuthHandshake.updateMany({
      where: { state, status: WalletAuthHandshakeStatus.PENDING },
      data: {
        status: WalletAuthHandshakeStatus.AUTHORIZED,
        email: identity.identity.email,
        name: identity.identity.name,
        avatar: identity.identity.avatar,
        subject: identity.identity.subject,
        emailVerified: identity.emailVerified,
        idToken: identity.idToken ? this.sealIdToken(identity.idToken) : null,
        bindingHash: binding ? sha256Hex(binding) : null,
        providerVerifier: null,
        nonce: null,
      },
    });
    if (written.count !== 1) return outcome('expired');
    return outcome('ok', binding ?? undefined);
  }

  /**
   * Where the callback may send the browser for this handshake, or null for the page.
   * Checked against the allowlist again here, not only when the handshake was opened:
   * an operator who removes an entry expects it to stop being redirected to now, not
   * ten minutes from now.
   */
  private async returnTarget(
    handshake: { returnTo: string | null; realm: string } | null,
  ): Promise<string | null> {
    const returnTo = handshake?.returnTo;
    if (!returnTo) return null;
    // The app's own list for an app's handshake (none once the app is disabled),
    // the deployment's for the Cosmos Pay Wallet's.
    const allowlist =
      (await this.walletApps.returnUrlsOf(handshake.realm)) ??
      this.settings.returnUrls;
    return isReturnUrlAllowed(returnTo, allowlist) ? returnTo : null;
  }

  /** Builds the callback's outcomes for one handshake (`returnTarget`). */
  private callbackOutcome(
    target: string | null,
    state: string,
  ): (reason: CallbackOutcome['reason'], binding?: string) => CallbackOutcome {
    return (reason, binding) => ({
      ok: reason === 'ok',
      reason,
      redirectTo: target
        ? returnRedirectUrl(target, state, reason, binding)
        : null,
    });
  }

  private async failHandshake(state: string, failure: string): Promise<void> {
    await this.prisma.walletAuthHandshake.updateMany({
      where: { state, status: WalletAuthHandshakeStatus.PENDING },
      data: {
        status: WalletAuthHandshakeStatus.FAILED,
        failure,
        providerVerifier: null,
        nonce: null,
      },
    });
  }

  /**
   * Where a handshake is.
   *
   * Answers on the `state` alone, which is deliberate: polling is all a `state`
   * buys. The identity is not in this response at any status.
   */
  async pollStatus(state: string) {
    const handshake = await this.prisma.walletAuthHandshake.findUnique({
      where: { state },
      select: {
        status: true,
        failure: true,
        expiresAt: true,
        bindingHash: true,
      },
    });
    if (!handshake) return { status: 'expired' as const };

    if (
      handshake.status === WalletAuthHandshakeStatus.PENDING &&
      handshake.expiresAt.getTime() < Date.now()
    ) {
      return { status: 'expired' as const };
    }

    switch (handshake.status) {
      case WalletAuthHandshakeStatus.PENDING:
        return { status: 'pending' as const };
      case WalletAuthHandshakeStatus.AUTHORIZED:
        // `bound`: the callback sent this browser's wallet a binding to claim with
        // (`returnRedirectUrl`), so a wallet that has not read it yet waits for it.
        // A fact about the handshake, never the value.
        return handshake.bindingHash
          ? { status: 'authorized' as const, bound: true }
          : { status: 'authorized' as const };
      case WalletAuthHandshakeStatus.REDEEMED:
        return { status: 'redeemed' as const };
      case WalletAuthHandshakeStatus.FAILED:
        return {
          status: 'failed' as const,
          error: handshake.failure ?? 'failed',
        };
      default:
        return { status: 'expired' as const };
    }
  }

  /**
   * The app a sign-in is for, as the provider's pages show it: the Authentik flow
   * the browser opens reads it by the `state` in its URL and puts the app's name
   * and logo beside Cosmos's. Answers on the `state` alone, like the poll, and only
   * with what is public anyway (`WalletAppsService.brandOf`), never anything about
   * the person. `null` for the Cosmos Pay Wallet's own sign-ins, for a state that is
   * unknown, past its deadline or no longer pending (the provider's pages all come
   * before the callback), and for an app disabled since.
   */
  async signInApp(
    state: string,
  ): Promise<{ app: { name: string; logoUrl: string | null } | null }> {
    const handshake = await this.prisma.walletAuthHandshake.findUnique({
      where: { state },
      select: { realm: true, status: true, expiresAt: true },
    });
    if (
      !handshake ||
      handshake.status !== WalletAuthHandshakeStatus.PENDING ||
      handshake.expiresAt.getTime() < Date.now()
    ) {
      return { app: null };
    }
    return { app: await this.walletApps.brandOf(handshake.realm) };
  }

  /**
   * Redeem a handshake with the verifier the device kept.
   *
   * The fork that matters is at the end: a NEW email gets a session token here,
   * and an email that already has an account gets a code in its inbox instead —
   * unless Authentik's emailed sign-in link already proved that inbox, in the
   * browser of the wallet redeeming it.
   */
  async claimOauth(dto: ClaimWalletOauthDto, client: AppRequest = {}) {
    const app = await this.resolveApp(client);
    const handshake = await this.prisma.walletAuthHandshake.findUnique({
      where: { state: dto.state },
    });
    if (!handshake) return { status: 'expired' as const };
    // Redeemed only in the realm it was opened for. The same answer as a missing
    // handshake: a `state` from another app tells this caller nothing.
    if (handshake.realm !== realmOf(app)) return { status: 'expired' as const };

    if (handshake.status === WalletAuthHandshakeStatus.PENDING) {
      return handshake.expiresAt.getTime() < Date.now()
        ? { status: 'expired' as const }
        : { status: 'pending' as const };
    }
    if (handshake.status === WalletAuthHandshakeStatus.FAILED) {
      return {
        status: 'failed' as const,
        error: handshake.failure ?? 'failed',
      };
    }
    if (handshake.status !== WalletAuthHandshakeStatus.AUTHORIZED) {
      // REDEEMED or EXPIRED. Both are "start again", and saying which would let
      // a caller learn that a `state` it does not own was used.
      return { status: 'expired' as const };
    }

    if (!pkceMatches(dto.codeVerifier, handshake.codeChallenge)) {
      throw ApiError.badRequest(
        ApiErrorCode.WalletVerifierInvalid,
        'The verifier does not match this handshake.',
      );
    }

    // An unconfirmed email is an address the person merely TYPED into the
    // provider, so it gets the email door's inbox budget — checked before the
    // burn, so a refusal leaves the handshake to retry once the cooldown passes.
    if (!handshake.emailVerified && handshake.email) {
      await this.assertCanSendCode(normalizeEmail(handshake.email));
    }

    // Single-shot: burn it before anything is handed back, so two concurrent
    // redemptions cannot both succeed. The ID token leaves the row with it.
    const burned = await this.prisma.walletAuthHandshake.updateMany({
      where: { state: dto.state, status: WalletAuthHandshakeStatus.AUTHORIZED },
      data: {
        status: WalletAuthHandshakeStatus.REDEEMED,
        idToken: null,
        bindingHash: null,
      },
    });
    if (burned.count !== 1) return { status: 'expired' as const };

    const email = normalizeEmail(handshake.email ?? '');
    if (!email) return { status: 'failed' as const, error: 'profile_invalid' };

    const identity: WalletAuthIdentity = {
      email,
      name: handshake.name,
      avatar: handshake.avatar,
      method: methodOfProvider(handshake.provider),
      app: appIdOfRealm(handshake.realm),
    };

    const account = await this.prisma.walletAccount.findUnique({
      where: { realm_email: { realm: handshake.realm, email } },
      include: { backups: { orderBy: { updatedAt: 'desc' } } },
    });

    // Authentik's emailed sign-in link already proved this inbox, opened in the
    // browser that asked for it (AUTHENTIK_INBOX_PROVEN_CLAIM): our own code would
    // prove the same thing again. So the existing account gets its session, its
    // backups and the ID token now — one email, not two. The row holds a token only
    // when it verified with a confirmed email, so nothing unverified reaches this.
    // And only with the binding the callback sent to that browser (`handleCallback`):
    // the link says whose inbox, the binding says this wallet is where it was opened.
    // A wallet that started the sign-in elsewhere and had someone else finish it
    // never has it, and gets the code — to an inbox it does not read.
    const idToken = this.openIdToken(handshake.idToken);
    if (
      account &&
      handshake.emailVerified &&
      authentikProvedInbox(idToken) &&
      bindingMatches(dto.binding, handshake.bindingHash)
    ) {
      return this.readyPayload(identity, account, idToken);
    }

    // An existing account is where the backup worth stealing is, so the
    // provider's word is not enough for it. Neither is it for a RECOVERY: the
    // identity that comes out of this is presented to the recovery servers, and a
    // stranger who sent someone this authorization link must not be the one who
    // collects it. Only the inbox answers "who opened the sign-in". And an email
    // the provider never confirmed is not proven at all until the inbox answers.
    if (account || dto.purpose === 'recovery' || !handshake.emailVerified) {
      const sent = await this.mintLoginCode(identity, handshake.idToken, app);
      return {
        status: 'verify_email' as const,
        claimToken: sent.claimToken,
        expiresInSeconds: sent.expiresInSeconds,
        email,
      };
    }

    // A new email on the provider's word: an account, but no ID token — that is
    // released only with an inbox proof.
    return this.readyPayload(identity, null, null);
  }

  /* --------------------------------- email -------------------------------- */

  /** Start an email sign-in: a code to the mailbox, a claim token to the device. */
  async startEmail(dto: StartWalletEmailDto, client: AppRequest = {}) {
    const app = await this.resolveApp(client);
    if (app && !app.methods.includes('email')) {
      throw ApiError.badRequest(
        ApiErrorCode.WalletProviderUnavailable,
        'That sign-in method is not enabled for this app.',
      );
    }
    const email = normalizeEmail(dto.email);
    await this.assertCanSendCode(email);

    const existing = await this.prisma.walletAccount.findUnique({
      where: { realm_email: { realm: realmOf(app), email } },
      select: { name: true, avatar: true },
    });

    const sent = await this.mintLoginCode(
      {
        email,
        name: existing?.name ?? null,
        avatar: existing?.avatar ?? null,
        method: WalletAuthMethod.EMAIL,
        app: app?.id ?? null,
      },
      null,
      app,
    );
    return {
      claimToken: sent.claimToken,
      expiresInSeconds: sent.expiresInSeconds,
    };
  }

  /**
   * Refuse a code to an inbox that was just sent one, or too many today.
   *
   * Used where the caller chose the address: the email door, and an Authentik
   * sign-in whose email the provider never confirmed.
   */
  private async assertCanSendCode(email: string): Promise<void> {
    // The cooldown is on the ROW, not only on the route budget: the route is
    // keyed by consumer plus client address, and the thing being protected is
    // somebody else's inbox. Rotating an address must not buy another email.
    const recent = await this.prisma.walletLoginCode.findFirst({
      where: {
        email,
        status: WalletLoginCodeStatus.PENDING,
        sentAt: { gt: new Date(Date.now() - LOGIN_CODE_RESEND_MS) },
      },
      orderBy: { sentAt: 'desc' },
      select: { sentAt: true },
    });
    if (recent) {
      throw ApiError.badRequest(
        ApiErrorCode.WalletLoginCodeCooldown,
        'A code was just sent to that address. Wait a moment before asking for another.',
      );
    }
    // The total as well as the rate: see LOGIN_CODE_DAILY_CAP for the arithmetic.
    const today = await this.prisma.walletLoginCode.count({
      where: {
        email,
        sentAt: { gt: new Date(Date.now() - 24 * 60 * 60 * 1000) },
      },
    });
    if (today >= LOGIN_CODE_DAILY_CAP) {
      throw ApiError.badRequest(
        ApiErrorCode.WalletLoginCodeCooldown,
        'Too many codes were sent to that address today. Try again tomorrow.',
      );
    }
  }

  /**
   * Mint a code, store only its hash, and hand it to whatever delivers mail.
   *
   * The raw code never lands in the database, and the raw claim token never does
   * either — the row holds SHA-256 of each. A dump of this table lets nobody
   * finish a sign-in.
   */
  private async mintLoginCode(
    identity: WalletAuthIdentity,
    idToken: string | null = null,
    app: SignInApp | null = null,
  ) {
    const claimToken = randomToken();
    const code = sixDigitCode();
    const expiresAt = new Date(Date.now() + LOGIN_CODE_TTL_MS);

    await this.prisma.walletLoginCode.create({
      data: {
        realm: identity.app ?? COSMOS_REALM,
        email: identity.email,
        name: identity.name,
        avatar: identity.avatar,
        via: identity.method,
        claimHash: sha256Hex(claimToken),
        codeHash: sha256Hex(code),
        status: WalletLoginCodeStatus.PENDING,
        expiresAt,
        idToken,
      },
    });

    await this.deliverCode(identity.email, identity.name, code, expiresAt, app);

    return {
      claimToken,
      expiresInSeconds: Math.floor(LOGIN_CODE_TTL_MS / 1000),
    };
  }

  /**
   * Answer a code.
   *
   * The attempt is counted BEFORE the comparison and as part of the same
   * conditional update, so concurrent guesses cannot both read a clean counter.
   */
  async verifyEmail(dto: VerifyWalletEmailDto, client: AppRequest = {}) {
    const app = await this.resolveApp(client);
    const row = await this.prisma.walletLoginCode.findUnique({
      where: { claimHash: sha256Hex(dto.claimToken) },
    });
    // Answered only in the realm it was sent for, before a guess is counted.
    if (!row || row.realm !== realmOf(app))
      return { status: 'expired' as const };
    if (row.status === WalletLoginCodeStatus.LOCKED) {
      return { status: 'locked' as const };
    }
    if (
      row.status !== WalletLoginCodeStatus.PENDING ||
      row.expiresAt.getTime() < Date.now()
    ) {
      return { status: 'expired' as const };
    }

    const attempts = row.attempts + 1;
    const correct = sha256Hex(dto.code) === row.codeHash;

    if (!correct) {
      const locked = attempts >= LOGIN_CODE_MAX_ATTEMPTS;
      await this.prisma.walletLoginCode.update({
        where: { id: row.id },
        data: {
          attempts,
          status: locked
            ? WalletLoginCodeStatus.LOCKED
            : WalletLoginCodeStatus.PENDING,
        },
      });
      return locked
        ? { status: 'locked' as const }
        : {
            status: 'invalid' as const,
            attemptsLeft: LOGIN_CODE_MAX_ATTEMPTS - attempts,
          };
    }

    // Single-shot, for the same reason the handshake is.
    const claimed = await this.prisma.walletLoginCode.updateMany({
      where: { id: row.id, status: WalletLoginCodeStatus.PENDING },
      data: {
        attempts,
        status: WalletLoginCodeStatus.CLAIMED,
        codeHash: '',
        idToken: null,
      },
    });
    if (claimed.count !== 1) return { status: 'expired' as const };

    const identity: WalletAuthIdentity = {
      email: row.email,
      name: row.name,
      avatar: row.avatar,
      method: row.via,
      app: appIdOfRealm(row.realm),
    };
    const account = await this.prisma.walletAccount.findUnique({
      where: { realm_email: { realm: row.realm, email: row.email } },
      include: { backups: { orderBy: { updatedAt: 'desc' } } },
    });
    // The inbox is proven now, so a provider ID token carried here may go out.
    return this.readyPayload(identity, account, this.openIdToken(row.idToken));
  }

  /* --------------------------------- ready -------------------------------- */

  /** What a proven email is worth: an identity, its backups if any, and a token. */
  private readyPayload(
    identity: WalletAuthIdentity,
    account: {
      id: string;
      backups: {
        chain: string;
        address: string;
        box: string;
        updatedAt: Date;
      }[];
    } | null,
    idToken: string | null,
  ) {
    // Opened from the at-rest seal; a row no configured key opens is left out (and
    // logged by the cipher) rather than failing the sign-in for every other wallet.
    const boxes = (account?.backups ?? []).flatMap((b) => {
      const box = this.backupCipher.open(b.box, b.chain, b.address);
      return box === null
        ? []
        : [
            {
              chain: b.chain,
              address: b.address,
              // The field's original name, kept for the wallets that read it.
              stellarAddress: b.address,
              box,
              updatedAt: b.updatedAt.toISOString(),
            },
          ];
    });
    return {
      status: 'ready' as const,
      identity: {
        email: identity.email,
        name: identity.name,
        avatar: identity.avatar,
        method: identity.method.toLowerCase(),
      },
      // A marker, not an id. The wallet types this field `'existing' | 'new'`
      // and branches its onboarding on it — a cuid here would read as truthy
      // prose and take the wrong branch in silence.
      account: account ? ('existing' as const) : ('new' as const),
      // Every wallet this account backed up, newest first — what a new device
      // brings back. `backup` is the newest of them, for wallets that read one.
      backups: boxes,
      backup: boxes[0] ?? null,
      sessionToken: issueSessionToken(identity, this.requireSessionSecret()),
      expiresInSeconds: Math.floor(SESSION_TTL_MS / 1000),
      ...(idToken ? { idToken } : {}),
    };
  }

  /* --------------------------------- finish ------------------------------- */

  /**
   * Attach the identity to the address whose key this device holds.
   *
   * The session token proves an email. The signature proves the device holds the
   * address. Neither alone creates anything: a token without a signature is a
   * claim about a mailbox with no key behind it, and a signature without a token
   * is a key with no proven owner.
   */
  async finish(
    sessionToken: string,
    dto: FinishWalletSignInDto,
    client: AppRequest = {},
  ) {
    const app = await this.resolveApp(client);
    const identity = readSessionToken(
      sessionToken,
      this.requireSessionSecret(),
    );
    if (!identity) {
      throw ApiError.unauthorized(
        ApiErrorCode.WalletSessionInvalid,
        'This sign-in has expired. Start again.',
      );
    }
    // A session proves an inbox to ONE realm. Finishing it in another would open
    // an account there on a proof made somewhere else.
    if ((identity.app ?? null) !== (app?.id ?? null)) {
      throw ApiError.unauthorized(
        ApiErrorCode.WalletSessionInvalid,
        'This sign-in was started for another app. Start again.',
      );
    }
    const realm = realmOf(app);

    if (!signedAtFresh(dto.signedAt)) {
      throw ApiError.badRequest(
        ApiErrorCode.WalletSignatureInvalid,
        'The signed timestamp is outside the accepted window.',
      );
    }
    const { chain, address } = accountOf(dto, app);
    const message = finishMessage(
      identity.email,
      address,
      dto.signedAt,
      chain,
      app?.id ?? null,
    );
    if (
      !(await this.signedForAccount(
        chain,
        address,
        message,
        dto.signature,
        dto.network,
      ))
    ) {
      throw ApiError.badRequest(
        ApiErrorCode.WalletSignatureInvalid,
        'The signature does not verify against that account.',
      );
    }

    if (dto.backup !== undefined && !isBackupBox(dto.backup)) {
      throw ApiError.badRequest(
        ApiErrorCode.WalletBackupInvalid,
        'That is not a backup box this service will keep.',
      );
    }

    const existing = await this.prisma.walletAccount.findUnique({
      where: { realm_email: { realm, email: identity.email } },
      include: { backups: { orderBy: { updatedAt: 'desc' } } },
    });

    // An app's users hold wallets on the app's chains (product owner,
    // 2026-12-06): a NEW wallet anywhere else is refused. One the account
    // already has is not, whatever its chain, so removing a chain from the app
    // locks nobody out; the token just stops listing it.
    if (
      app &&
      !app.chains.includes(chain) &&
      !(
        existing &&
        ((existing.chain === chain && existing.address === address) ||
          existing.backups.some(
            (b) => b.chain === chain && b.address === address,
          ))
      )
    ) {
      throw ApiError.badRequest(
        ApiErrorCode.WalletAppChainNotAllowed,
        `This app’s users hold wallets on ${app.chains.join(', ')} only. Make the wallet on one of those chains.`,
      );
    }

    // One box per wallet: a backup for another address is ADDED beside the ones
    // the account keeps, never written over them — the box that used to be
    // discarded here could be the only copy of a funded wallet. A box for the same
    // wallet replaces its own (a re-seal). `replaceBackup` is accepted and has
    // nothing left to decide.
    const writesBackup = dto.backup !== undefined;
    if (
      writesBackup &&
      existing &&
      !existing.backups.some(
        (b) => b.chain === chain && b.address === address,
      ) &&
      existing.backups.length >= WALLET_MAX_BACKUPS
    ) {
      throw ApiError.badRequest(
        ApiErrorCode.WalletBackupLimit,
        `This account already keeps ${WALLET_MAX_BACKUPS} wallet backups.`,
      );
    }

    const name = fallbackName(identity.email, identity.name);
    const account = await this.prisma.walletAccount.upsert({
      where: { realm_email: { realm, email: identity.email } },
      create: {
        realm,
        email: identity.email,
        name,
        avatar: identity.avatar,
        method: identity.method,
        chain,
        address,
      },
      // The account's own wallet moves only with its backup: a wallet connecting
      // without one gets the account's keys and leaves `address` where it was.
      update: {
        name,
        avatar: identity.avatar,
        method: identity.method,
        ...(writesBackup || !existing ? { chain, address } : {}),
      },
    });

    if (dto.backup !== undefined) {
      // Sealed again at rest, under this deployment's key — see `BackupCipher`.
      const sealed = this.backupCipher.seal(dto.backup, chain, address);
      await this.prisma.walletBackup.upsert({
        where: {
          walletAccountId_chain_address: {
            walletAccountId: account.id,
            chain,
            address,
          },
        },
        create: {
          walletAccountId: account.id,
          chain,
          address,
          box: sealed,
        },
        update: { chain, address, box: sealed },
      });
    }

    // An app's user gets no gateway credential: the app's backend has its own
    // keys, and what it needs from this sign-in is who the user is, as a token it
    // can verify.
    if (app) {
      const user = await this.walletApps.recordUser(app.id, account.id);
      const backups = await this.prisma.walletBackup.findMany({
        where: { walletAccountId: account.id },
        orderBy: { updatedAt: 'desc' },
        select: { chain: true, address: true },
      });
      return {
        status: 'ready' as const,
        account: existing ? ('linked' as const) : ('created' as const),
        userId: user.id,
        ...(await this.walletApps.issueIdentityToken(app, user.id, {
          ...account,
          backups,
        })),
      };
    }

    // Minted (or found) in APISIX directly — no other service is in this path.
    const keys = await this.walletKeys.provision({
      accountId: account.id,
      email: identity.email,
    });

    return {
      status: 'ready' as const,
      // Again a marker, and a different vocabulary from the one `ready` uses:
      // the wallet types this one `'created' | 'linked'`.
      account: existing ? ('linked' as const) : ('created' as const),
      organizationId: keys.organizationId,
      keys: { dev: keys.dev, prod: keys.prod },
    };
  }

  /* --------------------------------- backup ------------------------------- */

  /**
   * Store a re-sealed box. No sign-in: the signature by the box's own address is
   * the credential, and the challenge covers the box's hash so one signature
   * stores exactly one box.
   */
  async replaceBackupBox(dto: ReplaceWalletBackupDto, client: AppRequest = {}) {
    const app = await this.resolveApp(client);
    if (!signedAtFresh(dto.signedAt)) {
      throw ApiError.badRequest(
        ApiErrorCode.WalletSignatureInvalid,
        'The signed timestamp is outside the accepted window.',
      );
    }
    if (!isBackupBox(dto.box)) {
      throw ApiError.badRequest(
        ApiErrorCode.WalletBackupInvalid,
        'That is not a backup box this service will keep.',
      );
    }
    const { chain, address } = accountOf(dto, app);
    const message = backupMessage(
      address,
      dto.box,
      dto.signedAt,
      chain,
      app?.id ?? null,
    );
    if (
      !(await this.signedForAccount(
        chain,
        address,
        message,
        dto.signature,
        dto.network,
      ))
    ) {
      throw ApiError.badRequest(
        ApiErrorCode.WalletSignatureInvalid,
        'The signature does not verify against that account.',
      );
    }

    // Scoped to the address that signed, which is what makes the signature the
    // credential: a valid signature by A can only ever move A's own box — and
    // only on A's chain, since one ed25519 key is an address on two.
    // And only in the realm the request is for: one key can back up a wallet in
    // two apps, and each box is opened by that app's own password.
    const backup = await this.prisma.walletBackup.findFirst({
      where: { chain, address, walletAccount: { realm: realmOf(app) } },
      select: { id: true },
    });
    if (!backup) {
      throw ApiError.notFound(
        'No backup is stored for that account.',
        ApiErrorCode.WalletAccountMismatch,
      );
    }

    const updated = await this.prisma.walletBackup.update({
      where: { id: backup.id },
      data: { box: this.backupCipher.seal(dto.box, chain, address) },
      select: { chain: true, address: true, updatedAt: true },
    });
    return {
      status: 'ok' as const,
      ...updated,
      // The field's original name, kept for the wallets that read it.
      stellarAddress: updated.address,
    };
  }

  /* -------------------------------- addresses ------------------------------ */

  /**
   * Record the wallet's address on every chain it derives one on, so the public
   * on-chain history of each wallet can be counted later: the wallet pays
   * straight from the device, and this service otherwise knows only the sign-in
   * address.
   *
   * No sign-in, as for a backup: the account's signature is the credential, and
   * every listed address signs the SAME challenge with its own key, so nobody
   * attaches an address they do not hold. The challenge covers the list's hash,
   * so the signatures store exactly the list they were made for. One signature
   * that does not verify refuses the whole request: half a list is never stored.
   */
  async replaceAddresses(
    dto: ReplaceWalletAddressesDto,
    client: AppRequest = {},
  ) {
    const app = await this.resolveApp(client);
    if (!signedAtFresh(dto.signedAt)) {
      throw ApiError.badRequest(
        ApiErrorCode.WalletSignatureInvalid,
        'The signed timestamp is outside the accepted window.',
      );
    }
    const chain = dto.chain ?? DEFAULT_CHAIN;
    const account = normalizeWalletAddress(chain, dto.account);
    const entries = dto.addresses.map((entry) => ({
      chain: entry.chain,
      address: normalizeWalletAddress(entry.chain, entry.address),
      signature: entry.signature,
    }));
    const refusal =
      [chain, ...entries.map((e) => e.chain)]
        .map((c) => walletChainRefusal(c, app?.id ?? null))
        .find((r) => r !== null) ??
      addressesRefusal({ chain, address: account }, entries);
    if (refusal) {
      throw ApiError.badRequest(ApiErrorCode.ValidationFailed, refusal);
    }

    const message = addressesMessage(
      account,
      entries,
      dto.signedAt,
      chain,
      app?.id ?? null,
    );
    if (
      !(await this.signedForAccount(
        chain,
        account,
        message,
        dto.signature,
        dto.network,
      ))
    ) {
      throw ApiError.badRequest(
        ApiErrorCode.WalletSignatureInvalid,
        'The signature does not verify against that account.',
      );
    }
    for (const entry of entries) {
      // The account's own address is the account: on a recovered Stellar
      // account its current signer signs for it, exactly as above (and the same
      // signature over the same bytes needs no second check).
      const own = entry.chain === chain && entry.address === account;
      const verified = own
        ? entry.signature === dto.signature ||
          (await this.signedForAccount(
            chain,
            account,
            message,
            entry.signature,
            dto.network,
          ))
        : verifyWalletMessage(
            entry.chain,
            entry.address,
            message,
            entry.signature,
          );
      if (!verified) {
        throw ApiError.badRequest(
          ApiErrorCode.WalletSignatureInvalid,
          `The signature of the ${entry.chain} address does not verify against it.`,
        );
      }
    }

    // The signatures first, the lookup after: without the keys, nobody learns
    // whether a wallet has an account here. Every account of the realm whose
    // sign-in address is this one gets the list: one email per account, and one
    // wallet may be signed in to several.
    const accounts = await this.prisma.walletAccount.findMany({
      where: { realm: realmOf(app), chain, address: account },
      select: { id: true },
    });
    if (!accounts.length) {
      throw ApiError.notFound(
        'No account is attached to that wallet.',
        ApiErrorCode.WalletAccountMismatch,
      );
    }

    // Upserted per chain: a re-imported seed overwrites that chain's address,
    // and a chain the list leaves out keeps what it had.
    await this.prisma.$transaction(
      accounts.flatMap(({ id }) =>
        entries.map(({ chain: entryChain, address }) =>
          this.prisma.walletAccountAddress.upsert({
            where: {
              walletAccountId_chain: { walletAccountId: id, chain: entryChain },
            },
            create: { walletAccountId: id, chain: entryChain, address },
            update: { address },
          }),
        ),
      ),
    );
    return { stored: entries.length };
  }

  /* ------------------------------ app tokens ------------------------------- */

  /**
   * A new identity token for a wallet app's user, with no email.
   *
   * The credential is the key `finish` attached to the account: a signature over
   * `appSessionMessage`, checked like any other (a recovered Stellar account's
   * current signer included). So the device that holds the wallet stays signed
   * in to the app for as long as it holds the key, and nothing is stored to make
   * that so: no refresh token sits in a table or in the browser.
   */
  async renewAppToken(dto: RenewWalletAppTokenDto, client: AppRequest = {}) {
    const app = await this.resolveApp(client);
    if (!app) {
      throw ApiError.badRequest(
        ApiErrorCode.WalletAppUnavailable,
        'Send X-Cosmos-App: identity tokens are issued for wallet apps only.',
      );
    }
    if (!signedAtFresh(dto.signedAt)) {
      throw ApiError.badRequest(
        ApiErrorCode.WalletSignatureInvalid,
        'The signed timestamp is outside the accepted window.',
      );
    }
    const { chain, address } = accountOf(dto, app);
    const message = appSessionMessage(app.id, address, dto.signedAt, chain);
    if (
      !(await this.signedForAccount(
        chain,
        address,
        message,
        dto.signature,
        dto.network,
      ))
    ) {
      throw ApiError.badRequest(
        ApiErrorCode.WalletSignatureInvalid,
        'The signature does not verify against that account.',
      );
    }
    // The signature first, the lookup after: without the key, nobody learns
    // whether an address has an account in this app.
    const account = await this.prisma.walletAccount.findFirst({
      where: {
        realm: app.id,
        OR: [{ chain, address }, { backups: { some: { chain, address } } }],
      },
      orderBy: { updatedAt: 'desc' },
      include: {
        backups: {
          orderBy: { updatedAt: 'desc' },
          select: { chain: true, address: true },
        },
      },
    });
    if (!account) {
      throw ApiError.notFound(
        'No account in this app is attached to that wallet.',
        ApiErrorCode.WalletAccountMismatch,
      );
    }
    const user = await this.walletApps.recordUser(app.id, account.id);
    return {
      status: 'ok' as const,
      userId: user.id,
      ...(await this.walletApps.issueIdentityToken(app, user.id, account)),
    };
  }

  /* ------------------------------ provider I/O ---------------------------- */

  /** Exchange the code and read who the person is. Throws on any transport failure. */
  private async readIdentity(
    provider: WalletAuthProvider,
    code: string,
    handshake: { providerVerifier: string | null; nonce: string | null },
  ): Promise<ReadIdentity> {
    const creds = this.credentials(provider);
    if (!creds) return { ok: false, error: 'profile_invalid' };

    if (provider === WalletAuthProvider.AUTHENTIK) {
      return this.readOidcIdentity(code, creds, handshake);
    }

    const ep = PROVIDER_ENDPOINTS[provider];
    const token = await this.exchangeCode(provider, ep.token, code, creds);
    const profile = await this.getJson(ep.profile, token.accessToken);

    if (provider === WalletAuthProvider.GOOGLE) {
      return withoutIdToken(googleIdentity(profile));
    }
    const emails = await this.getJson(ep.emails as string, token.accessToken);
    return withoutIdToken(githubIdentity(profile, emails));
  }

  /**
   * The Authentik leg: code + this service's PKCE verifier for tokens, and the
   * ID token verified against the provider's keys with the nonce this handshake
   * sent. The identity comes from the ID token alone — never from userinfo,
   * which is an unsigned answer to a bearer token.
   */
  private async readOidcIdentity(
    code: string,
    creds: { clientId: string; clientSecret: string },
    handshake: { providerVerifier: string | null; nonce: string | null },
  ): Promise<ReadIdentity> {
    if (!handshake.providerVerifier || !handshake.nonce) {
      return { ok: false, error: 'profile_invalid' };
    }
    const discovery = await this.discoverOidc();
    const token = await this.exchangeCode(
      WalletAuthProvider.AUTHENTIK,
      discovery.tokenEndpoint,
      code,
      creds,
      handshake.providerVerifier,
    );
    if (!token.idToken) return { ok: false, error: 'profile_invalid' };

    const result = await this.oidc.verify(
      token.idToken,
      {
        issuer: this.settings.oidc.issuer,
        audiences: [creds.clientId],
        nonce: handshake.nonce,
        // Not a refusal: `claimOauth` sends an unconfirmed email a code.
        allowUnverifiedEmail: true,
        // The `max_age` the authorization request asked for, enforced here.
        maxAgeSeconds: OIDC_MAX_AGE_S,
      },
      this.settings.timeoutMs,
    );
    if (!result.ok) {
      this.logger.warn(
        `wallet sign-in: authentik ID token refused: ${result.error}`,
      );
      return { ok: false, error: 'profile_invalid' };
    }
    return {
      ok: true,
      identity: {
        email: result.claims.email,
        name: result.claims.name,
        avatar: result.claims.picture,
        subject: result.claims.sub,
      },
      emailVerified: result.claims.emailVerified,
      // The recovery servers refuse a token whose email is unconfirmed, so one
      // is never carried — the inbox code proves the email to US, not to them.
      idToken: result.claims.emailVerified ? token.idToken : null,
    };
  }

  private async discoverOidc() {
    const issuer = this.settings.oidc.issuer;
    if (!issuer) {
      throw ApiError.unavailable(
        ApiErrorCode.WalletProviderUnavailable,
        'authentik sign-in is not configured on this deployment.',
      );
    }
    return this.oidc.discover(issuer, this.settings.timeoutMs);
  }

  private async exchangeCode(
    provider: WalletAuthProvider,
    tokenEndpoint: string,
    code: string,
    creds: { clientId: string; clientSecret: string },
    codeVerifier?: string,
  ): Promise<{ accessToken: string; idToken: string | null }> {
    const body = new URLSearchParams({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: callbackUrl(this.requireBaseUrl(), provider),
      ...(codeVerifier ? { code_verifier: codeVerifier } : {}),
    });

    const res = await fetch(tokenEndpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        // GitHub answers form-encoded unless asked otherwise, and a silently
        // form-encoded body parsed as JSON reads as "no access token".
        accept: 'application/json',
      },
      body,
      signal: AbortSignal.timeout(this.settings.timeoutMs),
    });
    if (!res.ok) {
      throw new Error(`token exchange answered ${res.status}`);
    }
    const json = (await res.json()) as {
      access_token?: unknown;
      id_token?: unknown;
    };
    const token =
      typeof json.access_token === 'string' ? json.access_token : null;
    if (!token) throw new Error('token exchange returned no access token');
    return {
      accessToken: token,
      idToken: typeof json.id_token === 'string' ? json.id_token : null,
    };
  }

  private async getJson(url: string, accessToken: string): Promise<unknown> {
    const res = await fetch(url, {
      headers: {
        authorization: `Bearer ${accessToken}`,
        accept: 'application/json',
        // GitHub rejects a request with no user agent.
        'user-agent': 'cosmos-pay-community-server',
      },
      signal: AbortSignal.timeout(this.settings.timeoutMs),
    });
    if (!res.ok) throw new Error(`${url} answered ${res.status}`);
    return res.json();
  }

  /* ------------------------------ ID token at rest -------------------------- */

  /**
   * Seal a provider ID token for the minutes it waits in a row.
   *
   * It is a bearer credential the recovery servers accept, so a read of the
   * handshake or login-code table must not hand anyone a usable one. Sealed under
   * the session secret with its own purpose, so it opens as nothing else and
   * nothing else opens as it.
   */
  private sealIdToken(idToken: string): string {
    return sealJson({ idToken }, this.requireSessionSecret(), ID_TOKEN_PURPOSE);
  }

  /** The ID token a row carries, or null — sealed, tampered or absent alike. */
  private openIdToken(sealed: string | null): string | null {
    if (!sealed) return null;
    const box = openJson<{ idToken?: unknown }>(
      sealed,
      this.requireSessionSecret(),
      ID_TOKEN_PURPOSE,
    );
    return typeof box?.idToken === 'string' ? box.idToken : null;
  }

  /* --------------------------- account signatures -------------------------- */

  /**
   * Did someone who may act for `address` sign `message`?
   *
   * The master key first, with no network call — that is every wallet that was
   * never recovered, and a Horizon outage must not stop them. Only when that
   * fails is the account's CURRENT signer set read: a recovered account's address
   * is its old master key, now at weight 0, and the key that signs for it is
   * whichever replaced it.
   *
   * Read from ONE ledger — `network`, or the operator's default — through the
   * operator's own Horizon for it. A re-key lands on one ledger, so a wallet
   * recovered on testnet names testnet here; what no request can do is make a
   * key count on a ledger whose account does not list it.
   */
  private async signedForAccount(
    chain: WalletChain,
    address: string,
    message: string,
    signature: string,
    network?: StellarNetwork,
  ): Promise<boolean> {
    // Every other chain's account is its key, or a hash of it the signature
    // carries: no signer set to consult, and no network call. Each chain's
    // wallets sign the way `wallet-message-signature` describes.
    if (chain !== 'stellar') {
      return verifyWalletMessage(chain, address, message, signature);
    }
    if (verifyWalletSignature(address, message, signature)) return true;
    if (!isStellarAddress(address)) return false;
    let account;
    try {
      account = await fetchAccountSigners(
        this.settings.signersHorizonUrls[
          network ?? this.settings.signersNetwork
        ],
        address,
        this.settings.timeoutMs,
      );
    } catch (error) {
      this.logger.warn(
        `wallet sign-in: signer lookup failed: ${String(error)}`,
      );
      throw ApiError.unavailable(
        ApiErrorCode.ProviderUnavailable,
        'Could not read the account to check the signature. Try again shortly.',
      );
    }
    if (!account) return false;
    return signedByCurrentSigner(account, (key) =>
      verifyWalletSignature(key, message, signature),
    );
  }

  /* ------------------------- sponsored recovery setup ----------------------- */

  /**
   * Build — and pay for — the transaction that puts an account's two recovery
   * signers on it.
   *
   * Three things gate it, because every call spends the operator's reserve: a
   * live sign-in session (someone just proved an inbox here), a signature by the
   * account over the canonical setup challenge naming BOTH signers (so one
   * signature buys one arrangement), and an account signed for by exactly one
   * key — a sponsorship is for turning recovery on, once, not a repeatable way to
   * make the operator fund signer entries.
   *
   * That one key is usually the master. On a RECOVERED account it is the key that
   * replaced it (`sponsorableDeviceKey`): the challenge is verified against it,
   * and the envelope leaves the retired master at 0 instead of raising it.
   */
  async sponsorRecoverySetup(
    sessionToken: string,
    dto: SponsorRecoverySetupDto,
  ) {
    const sponsor = this.settings.sponsor;
    if (!sponsor.secret) {
      throw ApiError.unavailable(
        ApiErrorCode.Misconfigured,
        'Sponsored recovery setup is not available on this deployment.',
      );
    }
    // The ledger the setup is for: the one the request names, if this key
    // sponsors there, or the default. Never a fallback from a named ledger to
    // the default — that would build a mainnet transaction for a testnet wallet.
    const ledger = dto.network
      ? sponsor.networks[dto.network]
      : {
          networkPassphrase: sponsor.networkPassphrase,
          horizonUrl: sponsor.horizonUrl,
        };
    if (!ledger) {
      throw ApiError.unavailable(
        ApiErrorCode.Misconfigured,
        'Sponsored recovery setup is not available on that network.',
      );
    }
    const identity = readSessionToken(
      sessionToken,
      this.requireSessionSecret(),
    );
    if (!identity) {
      throw ApiError.unauthorized(
        ApiErrorCode.WalletSessionInvalid,
        'This sign-in has expired. Start again.',
      );
    }
    // The sponsor pays from the operator's own reserve, for the operator's own
    // wallet. A wallet app's user signs in on someone else's product.
    if (identity.app) {
      throw ApiError.conflict(
        ApiErrorCode.WalletRecoverySetupRefused,
        'Sponsored recovery setup is only for Cosmos Pay Wallet accounts.',
      );
    }

    const [a, b] = dto.signers;
    if (
      a === b ||
      a === dto.stellarAddress ||
      b === dto.stellarAddress ||
      !isStellarAddress(a) ||
      !isStellarAddress(b)
    ) {
      throw ApiError.badRequest(
        ApiErrorCode.WalletSignatureInvalid,
        'The two recovery signers must be two distinct keys other than the account.',
      );
    }
    if (!signedAtFresh(dto.signedAt)) {
      throw ApiError.badRequest(
        ApiErrorCode.WalletSignatureInvalid,
        'The signed timestamp is outside the accepted window.',
      );
    }
    // The ledger first: WHICH key may sign the challenge depends on it. A
    // recovered account's address is its retired master, and the signature comes
    // from the key that replaced it.
    let body: { sequence?: unknown; signers?: unknown[] };
    try {
      const res = await fetch(
        `${ledger.horizonUrl}/accounts/${encodeURIComponent(dto.stellarAddress)}`,
        {
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(this.settings.timeoutMs),
        },
      );
      if (res.status === 404) {
        throw ApiError.conflict(
          ApiErrorCode.WalletRecoverySetupRefused,
          'This account does not exist on the network yet.',
        );
      }
      if (!res.ok) throw new Error(`horizon answered ${res.status}`);
      body = (await res.json()) as typeof body;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      this.logger.warn(
        `recovery setup: horizon lookup failed: ${String(error)}`,
      );
      throw ApiError.unavailable(
        ApiErrorCode.ProviderUnavailable,
        'Could not read the account.',
      );
    }
    if (typeof body.sequence !== 'string' || !/^\d+$/.test(body.sequence)) {
      throw ApiError.unavailable(
        ApiErrorCode.Misconfigured,
        'Could not read the account.',
      );
    }

    const deviceKey = sponsorableDeviceKey(
      dto.stellarAddress,
      parseAccountSigners(body).signers,
    );
    if (!deviceKey) {
      throw ApiError.conflict(
        ApiErrorCode.WalletRecoverySetupRefused,
        'This account already has signers besides its own key; sponsorship is for a first setup only.',
      );
    }
    // A recovery signer that IS the device key would be one party holding both
    // the device's weight and a server's share.
    if (a === deviceKey || b === deviceKey) {
      throw ApiError.badRequest(
        ApiErrorCode.WalletSignatureInvalid,
        'The two recovery signers must be two distinct keys other than the account.',
      );
    }

    const message = recoverySetupMessage(
      dto.stellarAddress,
      dto.signers,
      dto.signedAt,
    );
    if (!verifyWalletSignature(deviceKey, message, dto.signature)) {
      throw ApiError.badRequest(
        ApiErrorCode.WalletSignatureInvalid,
        'The signature does not verify against that account.',
      );
    }

    const sponsorKey = Keypair.fromSecret(sponsor.secret);
    const transaction = buildSponsoredRecoverySetup({
      account: dto.stellarAddress,
      deviceKey,
      signers: [a, b],
      networkPassphrase: ledger.networkPassphrase,
      sequence: body.sequence,
      sponsor: sponsorKey,
    });
    this.logger.log(
      `recovery setup: sponsored for ${dto.stellarAddress} (${identity.email})`,
    );
    return {
      transaction,
      sponsor: sponsorKey.publicKey(),
      network_passphrase: ledger.networkPassphrase,
    };
  }

  /* --------------------------------- mail --------------------------------- */

  /**
   * Email the code.
   *
   * A failure here is a failure of the whole call, not a warning: a code minted
   * and never delivered is a person staring at an empty inbox with a live row
   * holding down their resend cooldown.
   */
  private async deliverCode(
    email: string,
    name: string | null,
    code: string,
    expiresAt: Date,
    app: SignInApp | null = null,
  ): Promise<void> {
    if (!this.mailer.configured) {
      throw ApiError.unavailable(
        ApiErrorCode.Misconfigured,
        'This deployment has no mail sender configured to deliver a sign-in code.',
      );
    }
    const msg = renderLoginCodeEmail({
      name: fallbackName(email, name),
      code,
      minutes: minutesUntil(expiresAt),
      appName: app?.name ?? null,
      appLogoUrl: app?.emailLogoUrl ?? null,
    });
    try {
      await this.mailer.send({ to: email, ...msg });
    } catch {
      throw ApiError.unavailable(
        ApiErrorCode.Misconfigured,
        'The sign-in code could not be sent. Try again shortly.',
      );
    }
  }

  /* -------------------------------- config -------------------------------- */

  private requireBaseUrl(): string {
    const base = this.settings.publicBaseUrl;
    if (!base) {
      throw ApiError.unavailable(
        ApiErrorCode.Misconfigured,
        'WALLET_AUTH_PUBLIC_BASE_URL is not set, so no redirect URI can be built.',
      );
    }
    return base;
  }

  private requireSessionSecret(): string {
    const secret = this.settings.sessionSecret;
    if (!secret) {
      throw ApiError.unavailable(
        ApiErrorCode.Misconfigured,
        'No session secret is configured, so no sign-in token can be sealed.',
      );
    }
    return secret;
  }
}

/** Part of the sealing key's derivation for an ID token waiting in a row. */
const ID_TOKEN_PURPOSE = 'wallet-auth-id-token';

/** A Google or GitHub answer, which carries no ID token worth keeping. */
function withoutIdToken(result: IdentityResult): ReadIdentity {
  return result.ok
    ? {
        ok: true,
        identity: result.identity,
        emailVerified: true,
        idToken: null,
      }
    : { ok: false, error: result.error };
}

/** Re-exported for the controller's page rendering. */
export type { ProviderIdentity };

/**
 * The account a sign-in or backup request names, on its chain and in the
 * chain's stored spelling (EIP-55 on the EVM networks). `stellarAddress` is the
 * field's original name and means Stellar; a request that sends it with another
 * chain, or sends both fields with two different accounts, is refused rather
 * than guessed at, and so is a chain the realm holds no wallets on
 * (`walletChainRefusal`: past the four `CHAINS`, apps only).
 */
function accountOf(
  dto: {
    chain?: WalletChain;
    address?: string;
    stellarAddress?: string;
  },
  app: { id: string } | null,
): { chain: WalletChain; address: string } {
  const chain = dto.chain ?? DEFAULT_CHAIN;
  const refusal = walletChainRefusal(chain, app?.id ?? null);
  if (refusal) {
    throw ApiError.badRequest(ApiErrorCode.ValidationFailed, refusal);
  }
  if (dto.stellarAddress !== undefined) {
    if (
      chain !== 'stellar' ||
      (dto.address !== undefined && dto.address !== dto.stellarAddress)
    ) {
      throw ApiError.badRequest(
        ApiErrorCode.ValidationFailed,
        'Send the account as `address` (with `chain`); `stellarAddress` is ' +
          'only for a Stellar account, and not together with a different address.',
      );
    }
    return { chain, address: dto.stellarAddress };
  }
  if (dto.address === undefined) {
    throw ApiError.badRequest(
      ApiErrorCode.ValidationFailed,
      'address is required',
    );
  }
  return { chain, address: normalizeWalletAddress(chain, dto.address) };
}
