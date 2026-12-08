import { Injectable } from '@nestjs/common';
import {
  emptyAccount,
  latestActivity,
  walletsOf,
  type ExplorerAccount,
  type ExplorerActivity,
} from '@/explorer/explorer-account';
import { ExplorerActivitySources } from '@/explorer/explorer-activity-sources';
import { ExplorerTokenService } from '@/explorer/explorer-token.service';
import { EXPLORER_ACTIVITY_LIMIT } from '@/explorer/explorer.constants';
import { WalletKeysService } from '@/gateway-keys/wallet-keys.service';
import { PrismaService } from '@/prisma/prisma.service';
import { normalizeEmail } from '@/wallet-auth/wallet-auth-core';
import { COSMOS_REALM } from '@/wallet-apps/wallet-apps.constants';

/**
 * `GET /v1/explorer/account`: the Cosmos Wallet account behind an explorer
 * sign-in, its wallets and what it recently did through Cosmos products.
 *
 * **The account is found by a PROVEN email only.** Cosmos Wallet accounts are
 * keyed by email (`wallet_account.email`), so an address the provider never
 * verified would be a way to read somebody else's: such a token, however
 * genuine, gets an empty answer, with no fallback of any kind.
 *
 * **Activity is what the account's own credential wrote.** A wallet account's
 * gateway keys live under one consumer (`WalletKeysService.consumerFor`), and
 * every source is asked for that consumer's rows alone. Rows other consumers
 * hold that merely name one of the account's addresses (a merchant's intent it
 * paid, a swap anyone built on the shared public key) are left out: they belong
 * to someone else, and anyone may type an address.
 */
@Injectable()
export class ExplorerAccountService {
  constructor(
    private readonly tokens: ExplorerTokenService,
    private readonly prisma: PrismaService,
    private readonly sources: ExplorerActivitySources,
  ) {}

  async read(authorization: string | undefined): Promise<ExplorerAccount> {
    const claims = await this.tokens.verify(authorization);
    // Literally `true` in the token, as the verifier reports it.
    if (claims.emailVerified !== true) return emptyAccount();

    const account = await this.prisma.walletAccount.findUnique({
      // The Cosmos Pay Wallet's own account: a wallet app's realm is that app's
      // users, never the person signed in to the explorer.
      where: {
        realm_email: {
          realm: COSMOS_REALM,
          email: normalizeEmail(claims.email),
        },
      },
      // Chain and address only: never the sealed box, the name or the method.
      select: {
        id: true,
        chain: true,
        address: true,
        backups: {
          select: { chain: true, address: true },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    if (!account) return emptyAccount();

    return {
      wallets: walletsOf(account, account.backups),
      activity: await this.activityOf(account.id),
    };
  }

  private async activityOf(accountId: string): Promise<ExplorerActivity[]> {
    const consumer = await this.prisma.consumer.findUnique({
      where: { apisixUsername: WalletKeysService.consumerFor(accountId) },
      select: { id: true },
    });
    // No consumer yet: the account's keys were never used, so it did nothing.
    if (!consumer) return [];
    const lists = await Promise.all(
      this.sources
        .list()
        .map((source) => source.recent(consumer.id, EXPLORER_ACTIVITY_LIMIT)),
    );
    return latestActivity(lists, EXPLORER_ACTIVITY_LIMIT);
  }
}
