import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { openJson, sealJson } from '@/common/sealed-box';
import type { AppConfig } from '@/config/configuration';
import type { PartnerTokens } from '@/native-plugins/mercadopago/mercadopago.client';
import { MercadoPagoClient } from '@/native-plugins/mercadopago/mercadopago.client';
import {
  LOCAL_WALLET_REFRESH_BATCH,
  LOCAL_WALLET_REFRESH_BEFORE_MS,
  LOCAL_WALLET_TOKEN_PURPOSE,
  LOCAL_WALLET_VERIFIER_PURPOSE,
} from '@/native-plugins/mercadopago/mercadopago.constants';
import { PrismaService } from '@/prisma/prisma.service';

/** A connection as the token holder reads it. */
export interface ConnectionTokens {
  id: string;
  network: string;
  accessTokenSealed: string;
  refreshTokenSealed: string;
  expiresAt: Date;
}

/**
 * The merchants' tokens at the local wallet partner: sealed at rest
 * (AES-256-GCM under `MERCADOPAGO_TOKEN_ENCRYPTION_KEY`, one HKDF purpose for
 * tokens and another for PKCE verifiers), opened only to make a call, and
 * refreshed before they expire. A token never reaches a log or a response.
 */
@Injectable()
export class LocalWalletTokens {
  private readonly logger = new Logger(LocalWalletTokens.name);

  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly prisma: PrismaService,
    private readonly client: MercadoPagoClient,
  ) {}

  sealToken(token: string): string {
    return sealJson(token, this.key(), LOCAL_WALLET_TOKEN_PURPOSE);
  }

  sealVerifier(verifier: string): string {
    return sealJson(verifier, this.key(), LOCAL_WALLET_VERIFIER_PURPOSE);
  }

  openVerifier(sealed: string): string | null {
    return openJson<string>(sealed, this.key(), LOCAL_WALLET_VERIFIER_PURPOSE);
  }

  /** The columns a fresh pair of tokens is stored as. */
  stored(tokens: PartnerTokens, now = new Date()) {
    return {
      accessTokenSealed: this.sealToken(tokens.access_token),
      refreshTokenSealed: this.sealToken(tokens.refresh_token),
      expiresAt: new Date(now.getTime() + tokens.expires_in * 1000),
    };
  }

  /**
   * The connection's access token, refreshed first when it has expired.
   * Throws when it cannot be opened or refreshed: the merchant must connect
   * again.
   */
  async accessTokenOf(connection: ConnectionTokens): Promise<string> {
    if (connection.expiresAt.getTime() <= Date.now()) {
      return this.refresh(connection);
    }
    const token = openJson<string>(
      connection.accessTokenSealed,
      this.key(),
      LOCAL_WALLET_TOKEN_PURPOSE,
    );
    if (!token) {
      throw new Error(
        `connection ${connection.id}: its token does not open under the current key`,
      );
    }
    return token;
  }

  /** Refreshes the tokens of connections that expire soon. */
  async refreshDue(now = new Date()): Promise<void> {
    const due = await this.prisma.mercadoPagoConnection.findMany({
      where: {
        expiresAt: {
          lt: new Date(now.getTime() + LOCAL_WALLET_REFRESH_BEFORE_MS),
        },
      },
      select: {
        id: true,
        network: true,
        accessTokenSealed: true,
        refreshTokenSealed: true,
        expiresAt: true,
      },
      orderBy: { expiresAt: 'asc' },
      take: LOCAL_WALLET_REFRESH_BATCH,
    });
    for (const connection of due) {
      try {
        await this.refresh(connection);
      } catch (error) {
        this.logger.warn(
          `Local wallet connection ${connection.id} not refreshed (the merchant connects again if it persists): ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }

  /** New tokens for a connection, stored; answers the new access token. */
  private async refresh(connection: ConnectionTokens): Promise<string> {
    const refreshToken = openJson<string>(
      connection.refreshTokenSealed,
      this.key(),
      LOCAL_WALLET_TOKEN_PURPOSE,
    );
    if (!refreshToken) {
      throw new Error(
        `connection ${connection.id}: its refresh token does not open under the current key`,
      );
    }
    const tokens = await this.client.refresh({
      refreshToken,
      test: connection.network === 'testnet',
    });
    await this.prisma.mercadoPagoConnection.updateMany({
      where: { id: connection.id },
      data: { ...this.stored(tokens), refreshedAt: new Date() },
    });
    this.logger.log(`Local wallet connection ${connection.id} refreshed`);
    return tokens.access_token;
  }

  private key(): string {
    return this.config.get('mercadoPago', { infer: true }).tokenEncryptionKey;
  }
}
