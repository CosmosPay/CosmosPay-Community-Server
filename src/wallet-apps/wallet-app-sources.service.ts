import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '@/config/configuration';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import { AUTHENTIK_SOURCE_FLOW_PREFIX } from '@/wallet-auth/wallet-auth.constants';
import {
  AUTHENTIK_API_PATH,
  AUTHENTIK_API_TIMEOUT_MS,
  AUTHENTIK_SOURCE_AUTHENTICATION_FLOW,
  AUTHENTIK_SOURCE_CALLBACK_PATH,
  AUTHENTIK_SOURCE_ENROLLMENT_FLOW,
  AUTHENTIK_SOURCE_IDENTIFICATION_ORDER,
  AUTHENTIK_SOURCE_LOGOUT_ORDER,
  AUTHENTIK_SOURCE_LOGOUT_STAGE,
  WALLET_APP_ID_PREFIX,
  WALLET_APP_OAUTH_METHOD_LABELS,
  WALLET_APP_SOURCE_SLUG_PREFIX,
  type WalletAppOAuthMethod,
} from '@/wallet-apps/wallet-apps.constants';

/** The Authentik source of one app's method: `wa-<app id hex>-<method>`. */
export function appSourceSlug(
  appId: string,
  method: WalletAppOAuthMethod,
): string {
  return `${WALLET_APP_SOURCE_SLUG_PREFIX}${appId.slice(WALLET_APP_ID_PREFIX.length)}-${method}`;
}

/** The origin Authentik answers on, from the wallet's issuer URL; null when unset. */
export function authentikOrigin(issuer: string): string | null {
  try {
    const { origin } = new URL(issuer);
    return origin === 'null' ? null : origin;
  } catch {
    return null;
  }
}

/**
 * The redirect URI the developer registers in their Google or GitHub OAuth app:
 * the app source's callback on Authentik. Known before the source exists, so it
 * can be registered first.
 */
export function sourceRedirectUri(origin: string, slug: string): string {
  return `${origin}${AUTHENTIK_SOURCE_CALLBACK_PATH}${slug}/`;
}

/** The identification stage that sends the browser straight to one app source. */
export function sourceStageName(slug: string): string {
  return `cosmos-wallet-source-${slug}`;
}

/** Authentik's list answer. */
interface Page<T> {
  results: T[];
}

/**
 * An app's own Google and GitHub sign-in, as Authentik objects: optional, for a
 * developer who wants their app's name on the provider's screen (without one, the
 * app uses the deployment's sources).
 *
 * Each client the developer saves becomes these objects, the same the
 * deployment's own Google and GitHub buttons use
 * (`deploy/authentik/wallet-sign-in.yaml`, section 5):
 *
 *  1. an OAuth source holding the developer's client id and secret, with
 *     Authentik's default source flows and identifier matching, so it finds only
 *     the users it enrolled itself and never links to an existing account by
 *     email;
 *  2. an identification stage with no user fields and that one source, which
 *     Authentik answers by redirecting straight to it;
 *  3. the flow `wallet-source-<slug>` the wallet sign-in opens with its
 *     authorization request as `next`;
 *  4. the shared logout stage bound first in that flow, so the sign-in starts
 *     signed out of Authentik: signed in, Authentik would LINK the account the
 *     person picks to whoever the browser was signed in as, whatever the
 *     matching mode, and the app would get that user's identity (or a 500 when
 *     that user already has an account of the same source);
 *  5. the identification stage bound after it.
 *
 * The client secret goes to Authentik and nowhere else: this service stores the
 * client id only. Every write is idempotent and repairs what an earlier call left
 * half done, so saving again is always the fix.
 *
 * Needs `WALLET_AUTH_AUTHENTIK_API_TOKEN`, an Authentik API token allowed to
 * manage sources, flows and stages, and the wallet's issuer, whose origin is the
 * API's.
 */
@Injectable()
export class WalletAppSourcesService {
  private readonly logger = new Logger(WalletAppSourcesService.name);

  constructor(private readonly config: ConfigService<AppConfig, true>) {}

  private get settings() {
    return this.config.get('walletAuth', { infer: true });
  }

  /** Authentik's origin, when this deployment can manage app sources at all. */
  get origin(): string | null {
    return this.settings.authentikApiToken
      ? authentikOrigin(this.settings.oidc.issuer)
      : null;
  }

  /** Refuses when app sources cannot be managed here, naming what is missing. */
  private requireOrigin(): string {
    const origin = this.origin;
    if (!origin) {
      throw ApiError.misconfigured(
        'Google and GitHub sign-in for apps is not available on this deployment.',
        'WALLET_AUTH_AUTHENTIK_API_TOKEN and WALLET_AUTH_OIDC_ISSUER must both be set: app sources are created through Authentik’s API.',
      );
    }
    return origin;
  }

  /** One call to Authentik's API; null for a 404 the caller accepts as absent. */
  private async call<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body?: Record<string, unknown>,
  ): Promise<T | null> {
    const origin = this.requireOrigin();
    let res: Response;
    try {
      res = await fetch(`${origin}${AUTHENTIK_API_PATH}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.settings.authentikApiToken}`,
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(AUTHENTIK_API_TIMEOUT_MS),
      });
    } catch (error) {
      this.logger.error(`Authentik ${method} ${path} failed: ${String(error)}`);
      throw this.unreachable();
    }
    if (res.status === 404 && method !== 'POST') return null;
    if (!res.ok) {
      // The answer names fields, never their values: the secret is not echoed.
      const detail = (await res.text().catch(() => '')).slice(0, 500);
      this.logger.error(
        `Authentik ${method} ${path} answered ${res.status}: ${detail}`,
      );
      throw this.unreachable();
    }
    if (res.status === 204) return null;
    return (await res.json()) as T;
  }

  private unreachable(): ApiError {
    return ApiError.badGateway(
      ApiErrorCode.ProviderUnavailable,
      'The sign-in provider could not save the app’s OAuth client. Try again in a moment.',
    );
  }

  /** A flow's primary key by slug, or a refusal naming the missing flow. */
  private async flowPk(slug: string): Promise<string> {
    const flow = await this.call<{ pk: string }>(
      'GET',
      `/flows/instances/${slug}/`,
    );
    if (!flow) {
      throw ApiError.misconfigured(
        'Google and GitHub sign-in for apps is not available on this deployment.',
        `Authentik has no flow "${slug}", which app sources sign people in and enroll them with.`,
      );
    }
    return flow.pk;
  }

  /**
   * Create or update one app's source for one method, with everything that
   * opens it. Answers the source's slug.
   */
  async save(
    appId: string,
    method: WalletAppOAuthMethod,
    client: { clientId: string; clientSecret: string },
  ): Promise<string> {
    const slug = appSourceSlug(appId, method);
    const label = WALLET_APP_OAUTH_METHOD_LABELS[method];

    // 1. The source, holding the developer's credentials.
    const existing = await this.call<{ pk: string }>(
      'GET',
      `/sources/oauth/${slug}/`,
    );
    const credentials = {
      consumer_key: client.clientId,
      consumer_secret: client.clientSecret,
    };
    let sourcePk: string;
    if (existing) {
      await this.call('PATCH', `/sources/oauth/${slug}/`, credentials);
      sourcePk = existing.pk;
    } else {
      const [authentication, enrollment] = await Promise.all([
        this.flowPk(AUTHENTIK_SOURCE_AUTHENTICATION_FLOW),
        this.flowPk(AUTHENTIK_SOURCE_ENROLLMENT_FLOW),
      ]);
      const created = await this.call<{ pk: string }>(
        'POST',
        '/sources/oauth/',
        {
          name: `Wallet app ${appId} (${label})`,
          slug,
          provider_type: method,
          ...credentials,
          enabled: true,
          authentication_flow: authentication,
          enrollment_flow: enrollment,
          // Only the users this source enrolled: never someone else's account
          // that happens to hold the same email.
          user_matching_mode: 'identifier',
          policy_engine_mode: 'any',
        },
      );
      sourcePk = created!.pk;
    }

    // 2. The stage that redirects straight to it.
    const stageName = sourceStageName(slug);
    const stages = await this.call<Page<{ pk: string }>>(
      'GET',
      `/stages/identification/?name=${encodeURIComponent(stageName)}`,
    );
    const stageBody = {
      user_fields: [],
      passwordless_flow: null,
      sources: [sourcePk],
      show_source_labels: true,
    };
    let stagePk = stages?.results[0]?.pk;
    if (stagePk) {
      await this.call('PATCH', `/stages/identification/${stagePk}/`, stageBody);
    } else {
      const created = await this.call<{ pk: string }>(
        'POST',
        '/stages/identification/',
        { name: stageName, ...stageBody },
      );
      stagePk = created!.pk;
    }

    // 3. The flow the wallet sign-in opens.
    const flowSlug = `${AUTHENTIK_SOURCE_FLOW_PREFIX}${slug}`;
    let flow = await this.call<{ pk: string }>(
      'GET',
      `/flows/instances/${flowSlug}/`,
    );
    if (!flow) {
      flow = await this.call<{ pk: string }>('POST', '/flows/instances/', {
        slug: flowSlug,
        name: `Wallet app ${appId}: sign in with ${label}`,
        title: `Sign in with ${label}`,
        designation: 'authentication',
        authentication: 'none',
      });
    }

    // 4. Signed out first. Bound before the identification stage, so a save
    //    that stops half way leaves a flow that signs out and goes nowhere,
    //    never one that sends a signed-in browser to the source.
    await this.bindOnce(
      flow!.pk,
      await this.logoutStagePk(),
      AUTHENTIK_SOURCE_LOGOUT_ORDER,
    );

    // 5. The stage that redirects to the source, after it.
    await this.bindOnce(
      flow!.pk,
      stagePk,
      AUTHENTIK_SOURCE_IDENTIFICATION_ORDER,
    );
    return slug;
  }

  /** The shared logout stage's primary key, creating the stage when missing. */
  private async logoutStagePk(): Promise<string> {
    const found = await this.call<Page<{ pk: string }>>(
      'GET',
      `/stages/user_logout/?name=${encodeURIComponent(AUTHENTIK_SOURCE_LOGOUT_STAGE)}`,
    );
    const existing = found?.results[0]?.pk;
    if (existing) return existing;
    const created = await this.call<{ pk: string }>(
      'POST',
      '/stages/user_logout/',
      { name: AUTHENTIK_SOURCE_LOGOUT_STAGE },
    );
    return created!.pk;
  }

  /** Binds a stage to a flow at an order, unless it is bound there already. */
  private async bindOnce(
    flowPk: string,
    stagePk: string,
    order: number,
  ): Promise<void> {
    const bindings = await this.call<Page<{ pk: string }>>(
      'GET',
      `/flows/bindings/?target=${flowPk}&stage=${stagePk}`,
    );
    if (bindings?.results.length) return;
    await this.call('POST', '/flows/bindings/', {
      target: flowPk,
      stage: stagePk,
      order,
    });
  }

  /**
   * Delete an app source and everything that opened it. What is already gone is
   * fine; a failure throws, so the caller keeps its row and can try again rather
   * than leave the developer's secret in Authentik with nothing pointing at it.
   */
  async remove(slug: string): Promise<void> {
    // The flow first: deleting it deletes its bindings, and nothing opens the
    // source any more even if a later step fails. The logout stage stays: every
    // wallet source flow shares it.
    await this.call(
      'DELETE',
      `/flows/instances/${AUTHENTIK_SOURCE_FLOW_PREFIX}${slug}/`,
    );
    const stages = await this.call<Page<{ pk: string }>>(
      'GET',
      `/stages/identification/?name=${encodeURIComponent(sourceStageName(slug))}`,
    );
    for (const stage of stages?.results ?? []) {
      await this.call('DELETE', `/stages/identification/${stage.pk}/`);
    }
    await this.call('DELETE', `/sources/oauth/${slug}/`);
  }
}
