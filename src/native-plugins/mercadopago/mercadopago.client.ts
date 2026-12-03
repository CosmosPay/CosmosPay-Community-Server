import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { requestUpstreamJson } from '@/common/upstream-http';
import type { AppConfig } from '@/config/configuration';
import {
  LOCAL_WALLET_PAYMENT_SEARCH_LIMIT,
  LOCAL_WALLET_TIMEOUT_MS,
} from '@/native-plugins/mercadopago/mercadopago.constants';

/** The partner's answer to an authorization code or a refresh token. */
export interface PartnerTokens {
  access_token: string;
  refresh_token: string;
  /** Seconds. */
  expires_in: number;
  user_id: number | string;
  live_mode?: boolean;
}

/** The partner's checkout (a preference), as far as this plugin reads it. */
export interface PartnerPreference {
  id: string;
  init_point?: string;
  sandbox_init_point?: string;
}

/** The connected account, as far as this plugin reads it. */
export interface PartnerAccount {
  id: number | string;
  site_id: string;
}

const PROVIDER = 'Mercado Pago';
const SERVICE = 'the local wallet partner';

/**
 * The local wallet partner's API: OAuth with the deployment's application,
 * then each call on behalf of a merchant with that merchant's own token.
 * Every call carries a bearer token of a merchant's or the application's
 * secret, so a failure is logged by key names only (`personalData`) and
 * mapped by the caller; nothing the partner says is relayed.
 */
@Injectable()
export class MercadoPagoClient {
  private readonly logger = new Logger(MercadoPagoClient.name);

  constructor(private readonly config: ConfigService<AppConfig, true>) {}

  /** Trades an authorization code (and its PKCE verifier) for the merchant's tokens. */
  exchangeCode(input: {
    code: string;
    redirectUri: string;
    codeVerifier: string;
    test: boolean;
  }): Promise<PartnerTokens> {
    const app = this.app();
    return this.call<PartnerTokens>('POST', '/oauth/token', null, {
      client_id: app.clientId,
      client_secret: app.clientSecret,
      grant_type: 'authorization_code',
      code: input.code,
      redirect_uri: input.redirectUri,
      code_verifier: input.codeVerifier,
      ...(input.test ? { test_token: 'true' } : {}),
    });
  }

  /** A new access token from a refresh token. */
  refresh(input: {
    refreshToken: string;
    test: boolean;
  }): Promise<PartnerTokens> {
    const app = this.app();
    return this.call<PartnerTokens>('POST', '/oauth/token', null, {
      client_id: app.clientId,
      client_secret: app.clientSecret,
      grant_type: 'refresh_token',
      refresh_token: input.refreshToken,
      ...(input.test ? { test_token: 'true' } : {}),
    });
  }

  /** The account a token belongs to: its id and its site. */
  account(accessToken: string): Promise<PartnerAccount> {
    return this.call<PartnerAccount>('GET', '/users/me', accessToken);
  }

  /** Creates a checkout, once per session (`X-Idempotency-Key`). */
  createPreference(
    accessToken: string,
    body: Record<string, unknown>,
    idempotencyKey: string,
  ): Promise<PartnerPreference> {
    return this.call<PartnerPreference>(
      'POST',
      '/checkout/preferences',
      accessToken,
      body,
      { 'x-idempotency-key': idempotencyKey },
    );
  }

  /** Changes a checkout (to end it now). */
  updatePreference(
    accessToken: string,
    preferenceId: string,
    body: Record<string, unknown>,
  ): Promise<PartnerPreference> {
    return this.call<PartnerPreference>(
      'PUT',
      `/checkout/preferences/${encodeURIComponent(preferenceId)}`,
      accessToken,
      body,
    );
  }

  /** The payments made for one session (`external_reference`), newest first, as the partner records them. */
  async paymentsFor(
    accessToken: string,
    sessionId: string,
  ): Promise<unknown[]> {
    const query = new URLSearchParams({
      external_reference: sessionId,
      sort: 'date_created',
      criteria: 'desc',
      limit: String(LOCAL_WALLET_PAYMENT_SEARCH_LIMIT),
    });
    const answer = await this.call<{ results?: unknown }>(
      'GET',
      `/v1/payments/search?${query.toString()}`,
      accessToken,
    );
    return Array.isArray(answer.results) ? (answer.results as unknown[]) : [];
  }

  private call<T>(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    accessToken: string | null,
    body?: Record<string, unknown>,
    headers: Record<string, string> = {},
  ): Promise<T> {
    return requestUpstreamJson<T>(
      {
        provider: PROVIDER,
        service: SERVICE,
        keyEnv: 'MERCADOPAGO_CLIENT_SECRET',
        method,
        url: `${this.app().apiUrl}${path}`,
        headers: {
          ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
          ...headers,
        },
        ...(body !== undefined ? { body } : {}),
        timeoutMs: LOCAL_WALLET_TIMEOUT_MS,
        personalData: true,
      },
      this.logger,
    );
  }

  private app() {
    return this.config.get('mercadoPago', { infer: true });
  }
}
