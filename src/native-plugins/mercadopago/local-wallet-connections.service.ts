import { randomBytes } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import { ConsumerResolverService } from '@/common/services/consumer-resolver.service';
import { resolveNetwork } from '@/common/stellar-network';
import type { AppConfig } from '@/config/configuration';
import {
  authorizationUrl,
  currencyOfSite,
  pkceChallenge,
  redirectUriOf,
  returnUrlWith,
} from '@/native-plugins/mercadopago/local-wallet';
import { LocalWalletCheckoutsService } from '@/native-plugins/mercadopago/local-wallet-checkouts.service';
import { LocalWalletTokens } from '@/native-plugins/mercadopago/local-wallet-tokens.service';
import { isMercadoPagoConfigured } from '@/native-plugins/mercadopago/mercadopago-config';
import { MercadoPagoClient } from '@/native-plugins/mercadopago/mercadopago.client';
import {
  LOCAL_WALLET_OAUTH_STATE_BYTES,
  LOCAL_WALLET_OAUTH_STATE_TTL_MS,
  LOCAL_WALLET_PKCE_VERIFIER_BYTES,
} from '@/native-plugins/mercadopago/mercadopago.constants';
import { PrismaService } from '@/prisma/prisma.service';

/** A merchant's connection, as the merchant reads it: never a token. */
export interface LocalWalletConnectionView {
  connected: boolean;
  /** The partner's id of the account. */
  accountId: string | null;
  /** The currency its sessions must be priced in. */
  currency: string | null;
  liveMode: boolean | null;
  connectedAt: string | null;
  /** When the access token expires unless refreshed (it is, well before). */
  expiresAt: string | null;
}

const DISCONNECTED: LocalWalletConnectionView = {
  connected: false,
  accountId: null,
  currency: null,
  liveMode: null,
  connectedAt: null,
  expiresAt: null,
};

/** Why a connection attempt came back without an account, as the merchant's return page is told. */
type ConnectFailure =
  | 'denied'
  | 'exchange_failed'
  | 'unsupported_country'
  | 'test_account'
  | 'live_account';

/**
 * A merchant's own account at the local wallet partner, connected by OAuth
 * with this deployment's application: one per consumer and network (the
 * test network connects the partner's test accounts).
 *
 * `connect` answers the partner's authorization page for a one-time `state`
 * (a row bound to the consumer, the network and the merchant's return page,
 * with the PKCE verifier sealed); the partner sends the merchant back to the
 * keyless callback, which claims the state once, trades the code for tokens,
 * keeps them sealed and sends the merchant to their return page. A state is
 * the only thing that ties a callback to a merchant, so it is random, short
 * lived, used once and never logged.
 */
@Injectable()
export class LocalWalletConnectionsService {
  private readonly logger = new Logger(LocalWalletConnectionsService.name);

  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly prisma: PrismaService,
    private readonly consumers: ConsumerResolverService,
    private readonly client: MercadoPagoClient,
    private readonly tokens: LocalWalletTokens,
    private readonly checkouts: LocalWalletCheckoutsService,
  ) {}

  /** The partner's authorization page for the merchant, valid ten minutes. */
  async connect(
    consumer: GatewayConsumer,
    returnUrl: string,
  ): Promise<{ authorizationUrl: string; expiresAt: string }> {
    const app = this.app();
    const network = resolveNetwork(this.config, consumer);
    const consumerId = await this.consumers.resolveId(consumer);
    const state = randomBytes(LOCAL_WALLET_OAUTH_STATE_BYTES).toString(
      'base64url',
    );
    const verifier = randomBytes(LOCAL_WALLET_PKCE_VERIFIER_BYTES).toString(
      'base64url',
    );
    const expiresAt = new Date(Date.now() + LOCAL_WALLET_OAUTH_STATE_TTL_MS);
    await this.prisma.mercadoPagoOAuthState.create({
      data: {
        id: state,
        consumerId,
        network,
        returnUrl,
        codeVerifierSealed: this.tokens.sealVerifier(verifier),
        expiresAt,
      },
    });
    return {
      authorizationUrl: authorizationUrl({
        authUrl: app.authUrl,
        clientId: app.clientId,
        redirectUri: redirectUriOf(app.publicBaseUrl),
        state,
        codeChallenge: pkceChallenge(verifier),
      }),
      expiresAt: expiresAt.toISOString(),
    };
  }

  /**
   * The partner sent the merchant back: claims the state once and connects
   * the account, then answers where to send the merchant (their return page,
   * told `connected` or `error` with a reason). A state unknown, used or
   * expired is a 400: there is no return page to send anyone to.
   */
  async callback(input: {
    state: string | undefined;
    code: string | undefined;
    error: string | undefined;
  }): Promise<string> {
    this.app();
    const now = new Date();
    const state = input.state ?? '';
    const claimed = state
      ? await this.prisma.mercadoPagoOAuthState.updateMany({
          where: { id: state, usedAt: null, expiresAt: { gt: now } },
          data: { usedAt: now },
        })
      : { count: 0 };
    if (claimed.count !== 1) {
      throw ApiError.badRequest(
        ApiErrorCode.ValidationFailed,
        'This authorization is unknown, already used or expired: start the connection again.',
      );
    }
    const attempt = await this.prisma.mercadoPagoOAuthState.findUnique({
      where: { id: state },
    });
    if (!attempt) {
      throw ApiError.badRequest(
        ApiErrorCode.ValidationFailed,
        'This authorization is unknown, already used or expired: start the connection again.',
      );
    }
    const fail = (reason: ConnectFailure) => {
      this.logger.warn(
        `Local wallet connection of consumer ${attempt.consumerId} on ${attempt.network} failed: ${reason}`,
      );
      return returnUrlWith(attempt.returnUrl, 'error', reason);
    };
    if (input.error || !input.code) return fail('denied');
    const verifier = this.tokens.openVerifier(attempt.codeVerifierSealed);
    if (!verifier) return fail('exchange_failed');

    const test = attempt.network === 'testnet';
    let tokens;
    let account;
    try {
      tokens = await this.client.exchangeCode({
        code: input.code,
        redirectUri: redirectUriOf(this.app().publicBaseUrl),
        codeVerifier: verifier,
        test,
      });
      account = await this.client.account(tokens.access_token);
    } catch (error) {
      this.logger.warn(
        `Local wallet code exchange failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return fail('exchange_failed');
    }
    const currency = currencyOfSite(account.site_id);
    if (!currency) return fail('unsupported_country');
    const live = tokens.live_mode ?? !test;
    if (live === test) return fail(test ? 'live_account' : 'test_account');

    const accountId = String(tokens.user_id ?? account.id);
    const stored = this.tokens.stored(tokens, now);
    await this.prisma.mercadoPagoConnection.upsert({
      where: {
        consumerId_network: {
          consumerId: attempt.consumerId,
          network: attempt.network,
        },
      },
      create: {
        consumerId: attempt.consumerId,
        network: attempt.network,
        accountId,
        siteId: account.site_id,
        currency,
        liveMode: live,
        ...stored,
      },
      update: {
        accountId,
        siteId: account.site_id,
        currency,
        liveMode: live,
        ...stored,
        refreshedAt: null,
      },
    });
    this.logger.log(
      `Local wallet account ${accountId} (${account.site_id}) connected for consumer ${attempt.consumerId} on ${attempt.network}`,
    );
    return returnUrlWith(attempt.returnUrl, 'connected');
  }

  /** The merchant's connection on the key's network. */
  async status(consumer: GatewayConsumer): Promise<LocalWalletConnectionView> {
    this.app();
    const connection = await this.find(consumer);
    if (!connection) return DISCONNECTED;
    return {
      connected: true,
      accountId: connection.accountId,
      currency: connection.currency,
      liveMode: connection.liveMode,
      connectedAt: connection.createdAt.toISOString(),
      expiresAt: connection.expiresAt.toISOString(),
    };
  }

  /**
   * Forgets the merchant's account on the key's network: its open checkouts
   * are ended at the partner first, then its tokens are deleted. A payment
   * that still lands on one cannot be read any more; the account at the
   * partner keeps the money, and the session stays as it was.
   */
  async disconnect(
    consumer: GatewayConsumer,
  ): Promise<LocalWalletConnectionView> {
    this.app();
    const connection = await this.find(consumer);
    if (!connection) return DISCONNECTED;
    await this.checkouts.withdrawConnection(connection.id);
    await this.prisma.mercadoPagoConnection.deleteMany({
      where: { id: connection.id },
    });
    this.logger.log(
      `Local wallet account ${connection.accountId} disconnected from consumer ${connection.consumerId} on ${connection.network}`,
    );
    return DISCONNECTED;
  }

  private async find(consumer: GatewayConsumer) {
    const network = resolveNetwork(this.config, consumer);
    const consumerId = await this.consumers.resolveId(consumer);
    return this.prisma.mercadoPagoConnection.findUnique({
      where: { consumerId_network: { consumerId, network } },
    });
  }

  /** The application's settings; `misconfigured` (503) when the plugin is enabled without them. */
  private app() {
    const app = this.config.get('mercadoPago', { infer: true });
    if (!isMercadoPagoConfigured(app)) {
      throw ApiError.misconfigured(
        'This deployment does not serve local wallet accounts.',
        'Set MERCADOPAGO_CLIENT_ID, MERCADOPAGO_CLIENT_SECRET, MERCADOPAGO_PUBLIC_BASE_URL and MERCADOPAGO_TOKEN_ENCRYPTION_KEY',
      );
    }
    return app;
  }
}
