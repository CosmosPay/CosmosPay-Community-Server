import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import { page, type Page } from '@/common/pagination';
import { isUniqueViolation } from '@/common/prisma-errors';
import { PublicRecordTokens } from '@/common/public-record-token';
import { ConsumerResolverService } from '@/common/services/consumer-resolver.service';
import { resolveNetwork } from '@/common/stellar-network';
import { UpstreamStatusError } from '@/common/upstream-http';
import type { AppConfig, StellarNetwork } from '@/config/configuration';
import {
  accountMoveAllowed,
  accountRefusal,
  accountStatusOf,
  counterpartyHintOf,
  existsElsewhere,
  fullyReturned,
  ownAddressOf,
  readAccount,
  readReversal,
  readTransfer,
  toAccountView,
  toTransferView,
  type AccountRow,
  type AccountSnapshot,
  type AccountView,
  type TransferView,
} from '@/native-plugins/manteca/local-account';
import { minDecimal } from '@/native-plugins/manteca/local-decimal';
import { LocalVerificationService } from '@/native-plugins/manteca/local-verification.service';
import { mantecaPrefixOf } from '@/native-plugins/manteca/manteca-config';
import { MantecaClient } from '@/native-plugins/manteca/manteca.client';
import {
  MANTECA_PROVIDER,
  RAMP_REFRESH_MS,
  type AccountCurrency,
} from '@/native-plugins/manteca/manteca.constants';
import { PrismaService } from '@/prisma/prisma.service';

/** The columns every use of an account loads. */
const ACCOUNT_SELECT = {
  id: true,
  consumerId: true,
  network: true,
  currency: true,
  status: true,
  providerAccountId: true,
  rail: true,
  address: true,
  alias: true,
  qrCode: true,
  checkedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

/** The columns a transfer is shown with. */
const TRANSFER_SELECT = {
  id: true,
  direction: true,
  status: true,
  currency: true,
  amount: true,
  filledAmount: true,
  counterpartyHint: true,
  providerCreatedAt: true,
  providerUpdatedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

const UNAVAILABLE = 'Local payments are not available on this deployment.';

/**
 * Local accounts: a bank account of the verified person's own in local
 * money (a CVU in Argentina, a PIX key in Brazil, a CLABE in Mexico, a Bre-B
 * key in Colombia), opened at the regional payments partner for the person
 * Phase 0 verified. Anyone can pay into it from a bank or a payment app; the
 * deposits are reported by the partner's webhook and listed here.
 *
 * One account per consumer, network and currency, as the partner allows one
 * per person and currency. Its row id is the partner's `externalId`, so an
 * opening whose answer was lost is found again by it. Another consumer's or
 * network's account is the 404 of a missing one; the shared public key holds
 * none (`403 account_required`). Of a transfer, only the amounts, the status
 * and the last characters of the other side's account are kept.
 */
@Injectable()
export class LocalAccountsService {
  private readonly logger = new Logger(LocalAccountsService.name);

  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly prisma: PrismaService,
    private readonly consumers: ConsumerResolverService,
    private readonly recordTokens: PublicRecordTokens,
    private readonly verifications: LocalVerificationService,
    private readonly client: MantecaClient,
  ) {}

  /**
   * Opens the caller's account in `currency`, or answers the one they hold.
   * A `failed` account, or one the partner never acknowledged, is opened
   * again under the same id.
   */
  async open(
    consumer: GatewayConsumer,
    currency: AccountCurrency,
  ): Promise<AccountView> {
    this.refuseSharedKey(consumer);
    const network = resolveNetwork(this.config, consumer);
    this.assertConfigured(network);
    const consumerId = await this.consumers.resolveId(consumer);

    let existing = await this.prisma.localPaymentsAccount.findFirst({
      where: { consumerId, network, currency },
      select: ACCOUNT_SELECT,
    });
    if (existing) {
      existing = await this.refreshed(network, existing, true);
      const acknowledged = existing.providerAccountId ?? existing.address;
      if (existing.status !== 'failed' && acknowledged) {
        return toAccountView(existing);
      }
    }
    const userNumber = await this.verifications.operatingUser(
      consumerId,
      network,
    );

    let row: AccountRow;
    if (existing) {
      row = existing;
    } else {
      try {
        row = await this.prisma.localPaymentsAccount.create({
          data: { consumerId, network, currency },
          select: ACCOUNT_SELECT,
        });
      } catch (error) {
        // A concurrent open of the same currency won: answer its account.
        if (!isUniqueViolation(error)) throw error;
        const winner = await this.prisma.localPaymentsAccount.findFirst({
          where: { consumerId, network, currency },
          select: ACCOUNT_SELECT,
        });
        if (!winner) throw error;
        return toAccountView(winner);
      }
    }

    let snapshot: AccountSnapshot;
    try {
      snapshot = readAccount(
        await this.client.assignAccount(network, {
          userAnyId: userNumber,
          asset: currency,
          externalId: row.id,
        }),
      );
    } catch (error) {
      // No answer is not a refusal: the row stays and the next read or
      // open finds the account by its id at the partner.
      if (!(error instanceof UpstreamStatusError)) throw error;
      if (error.status === 409 && error.mentions('BANK_ACCOUNT_EXISTS')) {
        // Ours, opened by a call whose answer was lost? Then it carries our id.
        const found = await this.client.account(network, row.id);
        if (found)
          return toAccountView(await this.apply(row, readAccount(found)));
        await this.release(row, !existing);
        throw existsElsewhere();
      }
      await this.release(row, !existing);
      throw accountRefusal(error);
    }
    if (snapshot.externalId && snapshot.externalId !== row.id) {
      this.logger.error(
        `${MANTECA_PROVIDER} (${network}) opened account ${snapshot.providerId} for ${snapshot.externalId}, asked for ${row.id}; left as it was`,
      );
      return toAccountView(row);
    }
    return toAccountView(
      await this.apply(row, {
        ...snapshot,
        status: snapshot.status ?? 'pending',
      }),
    );
  }

  /** The caller's accounts on the key's network, oldest first. */
  async list(
    consumer: GatewayConsumer,
    bounds: { take: number; skip: number },
  ): Promise<Page<AccountView>> {
    this.refuseSharedKey(consumer);
    const network = resolveNetwork(this.config, consumer);
    const consumerId = await this.consumers.resolveId(consumer);
    const where = { consumerId, network };
    const [rows, total] = await Promise.all([
      this.prisma.localPaymentsAccount.findMany({
        where,
        select: ACCOUNT_SELECT,
        orderBy: { createdAt: 'asc' },
        take: bounds.take,
        skip: bounds.skip,
      }),
      this.prisma.localPaymentsAccount.count({ where }),
    ]);
    return page(rows.map(toAccountView), total, bounds);
  }

  /** One of the caller's accounts, refreshed from the partner while it is `pending`. */
  async view(consumer: GatewayConsumer, id: string): Promise<AccountView> {
    this.refuseSharedKey(consumer);
    const network = resolveNetwork(this.config, consumer);
    const consumerId = await this.consumers.resolveId(consumer);
    const row = await this.owned(consumerId, network, id);
    return toAccountView(await this.refreshed(network, row, false));
  }

  /** The money into and out of one of the caller's accounts, newest first. */
  async transfers(
    consumer: GatewayConsumer,
    id: string,
    bounds: { take: number; skip: number },
  ): Promise<Page<TransferView>> {
    this.refuseSharedKey(consumer);
    const network = resolveNetwork(this.config, consumer);
    const consumerId = await this.consumers.resolveId(consumer);
    const account = await this.owned(consumerId, network, id);
    const where = { accountId: account.id };
    const [rows, total] = await Promise.all([
      this.prisma.localPaymentsAccountTransfer.findMany({
        where,
        select: TRANSFER_SELECT,
        orderBy: { createdAt: 'desc' },
        take: bounds.take,
        skip: bounds.skip,
      }),
      this.prisma.localPaymentsAccountTransfer.count({ where }),
    ]);
    return page(rows.map(toTransferView), total, bounds);
  }

  /**
   * Applies an account the partner reported (`VIRTUAL_ACCOUNT_STATUS_UPDATE`),
   * when it is one of this network's, found by our id or its address. Only
   * the status moves of `ACCOUNT_TRANSITIONS` are applied: the event carries
   * no time to order it by.
   */
  async applyReported(
    network: StellarNetwork,
    data: unknown,
  ): Promise<boolean> {
    const snapshot = readAccount(data);
    const or = [
      ...(snapshot.externalId ? [{ id: snapshot.externalId }] : []),
      ...(snapshot.address ? [{ address: snapshot.address }] : []),
    ];
    if (or.length === 0) return false;
    const row = await this.prisma.localPaymentsAccount.findFirst({
      where: { network, OR: or },
      select: ACCOUNT_SELECT,
    });
    if (!row) return false;
    await this.apply(row, snapshot);
    return true;
  }

  /**
   * Records a transfer the partner reported (`VIRTUAL_ACCOUNT_TRANSFER_STATUS`)
   * against the account it moved money into or out of. An older report than
   * the one stored changes nothing.
   */
  async applyTransfer(
    network: StellarNetwork,
    data: unknown,
  ): Promise<boolean> {
    const transfer = readTransfer(data);
    const address = ownAddressOf(transfer);
    if (
      !transfer.id ||
      !transfer.direction ||
      !transfer.status ||
      !transfer.amount ||
      !address
    ) {
      return false;
    }
    const account = await this.prisma.localPaymentsAccount.findFirst({
      where: { network, address },
      select: { id: true, currency: true },
    });
    if (!account) return false;

    const fields = {
      status: transfer.status,
      amount: transfer.amount,
      filledAmount: transfer.filledAmount ?? transfer.amount,
      providerUpdatedAt: transfer.updatedAt,
    };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const stored = await this.prisma.localPaymentsAccountTransfer.findFirst({
        where: { network, providerTransferId: transfer.id },
        select: { id: true, filledAmount: true, providerUpdatedAt: true },
      });
      if (stored) {
        if (
          stored.providerUpdatedAt &&
          transfer.updatedAt &&
          transfer.updatedAt < stored.providerUpdatedAt
        ) {
          return true;
        }
        await this.prisma.localPaymentsAccountTransfer.update({
          where: { id: stored.id },
          data: {
            ...fields,
            // A return only ever lowers what is delivered.
            filledAmount:
              minDecimal(stored.filledAmount, fields.filledAmount) ??
              fields.filledAmount,
          },
        });
        return true;
      }
      try {
        await this.prisma.localPaymentsAccountTransfer.create({
          data: {
            accountId: account.id,
            network,
            providerTransferId: transfer.id,
            direction: transfer.direction,
            currency: transfer.currency ?? account.currency,
            counterpartyHint: counterpartyHintOf(transfer),
            providerCreatedAt: transfer.createdAt,
            ...fields,
          },
        });
        return true;
      } catch (error) {
        // The same transfer recorded concurrently: update it instead.
        if (!isUniqueViolation(error)) throw error;
      }
    }
    return true;
  }

  /**
   * A return of a transfer (`VIRTUAL_ACCOUNT_TRANSFER_REVERTED`), in part or
   * in full: what is still delivered only goes down, and nothing left makes
   * the transfer `cancelled`.
   */
  async applyReversal(
    network: StellarNetwork,
    data: unknown,
  ): Promise<boolean> {
    const reversal = readReversal(data);
    if (!reversal.transferId || !reversal.filledAmount) return false;
    const stored = await this.prisma.localPaymentsAccountTransfer.findFirst({
      where: { network, providerTransferId: reversal.transferId },
      select: { id: true, status: true, filledAmount: true },
    });
    if (!stored) return false;
    const filledAmount =
      minDecimal(stored.filledAmount, reversal.filledAmount) ??
      stored.filledAmount;
    await this.prisma.localPaymentsAccountTransfer.update({
      where: { id: stored.id },
      data: {
        filledAmount,
        status: fullyReturned(filledAmount) ? 'cancelled' : stored.status,
      },
    });
    return true;
  }

  private async owned(
    consumerId: string,
    network: StellarNetwork,
    id: string,
  ): Promise<AccountRow> {
    const row = await this.prisma.localPaymentsAccount.findFirst({
      where: { id, consumerId, network },
      select: ACCOUNT_SELECT,
    });
    if (!row) throw ApiError.notFound('Local account not found');
    return row;
  }

  /** Writes what the partner said of the account, as far as its status may move. */
  private async apply(
    row: AccountRow,
    snapshot: AccountSnapshot,
  ): Promise<AccountRow> {
    const from = accountStatusOf(row.status);
    const to =
      snapshot.status && accountMoveAllowed(from, snapshot.status)
        ? snapshot.status
        : from;
    if (snapshot.status && to !== snapshot.status) {
      this.logger.log(
        `${MANTECA_PROVIDER} (${row.network}) reported account ${row.id} ${snapshot.status}; it stays ${from}`,
      );
    }
    try {
      return await this.prisma.localPaymentsAccount.update({
        where: { id: row.id },
        data: {
          status: to,
          providerAccountId: snapshot.providerId ?? row.providerAccountId,
          rail: snapshot.rail ?? row.rail,
          address: snapshot.address ?? row.address,
          alias: snapshot.alias ?? row.alias,
          qrCode: snapshot.qrCode ?? row.qrCode,
          checkedAt: new Date(),
        },
        select: ACCOUNT_SELECT,
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        this.logger.error(
          `${MANTECA_PROVIDER} (${row.network}) reported for account ${row.id} an address another account holds; left as it was`,
        );
        return row;
      }
      throw error;
    }
  }

  /**
   * The row, asked about again while `pending` (an opening whose answer was
   * lost stays `pending` too) and last asked over 15 seconds ago (`force`:
   * now). Never fails a read.
   */
  private async refreshed(
    network: StellarNetwork,
    row: AccountRow,
    force: boolean,
  ): Promise<AccountRow> {
    if (row.status !== 'pending') return row;
    const last = (row.checkedAt ?? row.createdAt).getTime();
    if (!force && Date.now() - last < RAMP_REFRESH_MS) return row;
    if (!this.client.isConfigured(network)) return row;
    try {
      const found = await this.client.account(network, row.address ?? row.id);
      const snapshot = found ? readAccount(found) : null;
      if (
        !snapshot ||
        (snapshot.externalId && snapshot.externalId !== row.id)
      ) {
        return await this.prisma.localPaymentsAccount.update({
          where: { id: row.id },
          data: { checkedAt: new Date() },
          select: ACCOUNT_SELECT,
        });
      }
      return await this.apply(row, snapshot);
    } catch (error) {
      this.logger.warn(
        `Local account ${row.id} (${network}) could not be refreshed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return row;
    }
  }

  /** After a refusal: a row this call made goes; one that was there stays as it was. */
  private async release(row: AccountRow, created: boolean): Promise<void> {
    if (!created) return;
    await this.prisma.localPaymentsAccount.deleteMany({
      where: { id: row.id, providerAccountId: null },
    });
  }

  private assertConfigured(network: StellarNetwork): void {
    if (!this.client.isConfigured(network)) {
      throw ApiError.misconfigured(
        UNAVAILABLE,
        `${mantecaPrefixOf(network)}API_KEY and ${mantecaPrefixOf(network)}WEBHOOK_SECRET must both be set`,
      );
    }
  }

  private refuseSharedKey(consumer: GatewayConsumer): void {
    if (this.recordTokens.isSharedPublicKey(consumer)) {
      throw ApiError.forbidden(
        ApiErrorCode.AccountRequired,
        'Local payments need a Cosmos Pay account: sign in to use your own API key.',
      );
    }
  }
}
