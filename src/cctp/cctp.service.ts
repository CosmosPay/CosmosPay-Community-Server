import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Contract,
  FeeBumpTransaction,
  rpc,
  type Transaction,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import {
  authMatches,
  type CctpBurnCall,
  type CctpFeeTerms,
  type CctpPrice,
  evmMintRecipient,
  forwardHook,
  isCctpCall,
  parseCctpEnvelope,
  priceCctp,
  routerExecArgs,
  solanaBytes,
  solanaSetupHook,
  solanaUsdcAccount,
} from '@/cctp/cctp-burn';
import { assertCanPayNetworkFee, assertHoldsUsdc } from '@/cctp/cctp-funds';
import {
  submitTokenKey,
  submitTokenMatches,
  submitToken,
} from '@/cctp/cctp-submit-token';
import {
  CCTP_APPROVE_LEDGER_WINDOW,
  CCTP_CHAIN_IDS,
  CCTP_FAST_FINALITY_THRESHOLD,
  CCTP_MAX_BURN_STROOPS,
  CCTP_MIN_AMOUNT_STROOPS,
  CCTP_ROUTER,
  CCTP_ROUTES,
  CCTP_SOURCE_DOMAIN,
  CCTP_SUBMIT_POLL_MS,
  CCTP_SUBMIT_WAIT_MS,
  CCTP_TIME_ESTIMATE_SECONDS,
  CCTP_TOKEN_MESSENGER_MINTER,
  CCTP_USDC_SAC,
  type CctpChainId,
  type CctpRoute,
  USDC_ASSET_CODE,
  USDC_ISSUER,
} from '@/cctp/cctp.constants';
import { CreateCctpTransferDto } from '@/cctp/dto/create-cctp-transfer.dto';
import { QuoteCctpDto } from '@/cctp/dto/quote-cctp.dto';
import { SubmitCctpTransferDto } from '@/cctp/dto/submit-cctp-transfer.dto';
import type {
  CctpQuoteEntity,
  CctpRoutesEntity,
  CctpSubmitResultEntity,
  CctpTransferEntity,
  CctpTransferStatusEntity,
} from '@/cctp/entities/cctp.entity';
import { IrisClient } from '@/cctp/iris.client';
import {
  isEvmAddress,
  isSolanaAddress,
  toChecksumAddress,
} from '@/chains/chain-address';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import {
  commissionForSource,
  commissionWithRecipient,
  resolvePlanCommissionBps,
} from '@/common/plan-commission';
import { resolveNetwork } from '@/common/stellar-network';
import type { AppConfig } from '@/config/configuration';
import { SolanaRpcClient } from '@/solana/solana-rpc.client';
import { SPL_TOKEN_PROGRAM_IDS } from '@/solana/solana.constants';
import { StellarAccountLoader } from '@/stellar/account-loader.service';
import { resolveAsset } from '@/stellar/asset';
import { SorobanRpcClient } from '@/stellar/soroban-rpc.client';
import { RouteLegsService } from '@/route-legs/route-legs.service';
import { fromStroops, toStroops } from '@/swaps/swap-math';
import { resultCodes } from '@/usdt0/usdt0-ledger';

/** Where the USDC is minted, as the burn names it. */
interface CctpRecipient {
  /** As the response shows it: EIP-55 on EVM, the wallet address on Solana. */
  display: string;
  mintRecipient: Buffer;
  hookData: Buffer;
  /** Solana only: the relayer also opens the recipient's USDC token account. */
  setup: boolean;
}

/**
 * USDC out of Stellar through the USDC bridge (Circle's CCTP V2 and its
 * Forwarding Service): the holder's USDC is burned on Stellar, and the
 * bridge's relayer mints native USDC on the destination, taking its fee out
 * of what it mints, so nothing is signed or paid there.
 *
 * The holder signs ONE Soroban transaction, built here: Creit Tech's router
 * `exec` making, under one authorization, the plan commission's
 * `USDC.transfer`, an `approve` of exactly the burn to the TokenMessengerMinter,
 * and `deposit_for_burn_with_hook`. The authorization the simulation records
 * is compared node by node with that tree before the transaction is handed
 * out ({@link authMatches}).
 *
 * Stateless: no table. The status is read from the ledger and the bridge's
 * attestation API by the transaction's hash, and the relay rule (only a
 * transaction this service built, for the same consumer) is held by a
 * `submitToken` the create route hands out with the transaction.
 *
 * Mainnet only: the routes are mainnet contracts, so a dev key reads the
 * routes (`available: false`) and is refused everything else.
 */
@Injectable()
export class CctpService {
  private readonly logger = new Logger(CctpService.name);
  private tokenKey?: Buffer;

  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly accounts: StellarAccountLoader,
    private readonly rpc: SorobanRpcClient,
    private readonly solana: SolanaRpcClient,
    private readonly iris: IrisClient,
    private readonly routeLegs: RouteLegsService,
  ) {}

  // ── Routes ────────────────────────────────────────────────────────────────
  /** The networks USDC can be sent to; none for a dev (testnet) key. */
  routes(consumer: GatewayConsumer): CctpRoutesEntity {
    const available = this.isMainnet(consumer);
    return {
      network: 'public',
      available,
      token: {
        code: USDC_ASSET_CODE,
        issuer: USDC_ISSUER,
        contract: CCTP_USDC_SAC,
      },
      domain: CCTP_SOURCE_DOMAIN,
      router: CCTP_ROUTER,
      tokenMessengerMinter: CCTP_TOKEN_MESSENGER_MINTER,
      routes: available
        ? CCTP_CHAIN_IDS.map((chain) => {
            const route: CctpRoute = CCTP_ROUTES[chain];
            return { chain, ...route };
          })
        : [],
    };
  }

  // ── Quote ─────────────────────────────────────────────────────────────────
  /**
   * What sending `amount` to `to` costs and delivers at worst, from the
   * bridge's fee table. Persists nothing. A Solana recipient decides whether
   * the relayer must open its USDC token account, which costs more.
   */
  async quote(
    consumer: GatewayConsumer,
    dto: QuoteCctpDto,
  ): Promise<CctpQuoteEntity> {
    this.assertMainnet(consumer);
    const route: CctpRoute = CCTP_ROUTES[dto.to];
    const amount = this.amountStroops(dto.amount);
    const setup = dto.recipient
      ? (await this.recipient(route, dto.recipient)).setup
      : false;
    // A later leg of a chained route is priced as it will be built: the leg
    // before it pays the route's commission.
    const { feeBps } = dto.routeLeg
      ? { feeBps: 0 }
      : this.commission(consumer, dto.source ?? null);
    const terms = await this.iris.feeTerms(route.domain, setup);
    const price = this.price(route, amount, feeBps, terms);
    return this.quoteView(dto.to, route, price, terms, setup);
  }

  // ── Create ────────────────────────────────────────────────────────────────
  /**
   * Builds the unsigned transaction, after refusing what would fail on-chain
   * or deliver less than the caller accepted: an account that does not exist,
   * does not trust USDC or holds too little of it, or cannot pay the network
   * fee; a recipient that is not an address of the destination's kind; a fee
   * above `maxFee` (`quote_expired`). Persists nothing.
   */
  async create(
    consumer: GatewayConsumer,
    dto: CreateCctpTransferDto,
  ): Promise<CctpTransferEntity> {
    this.assertMainnet(consumer);
    const route: CctpRoute = CCTP_ROUTES[dto.to];
    const amount = this.amountStroops(dto.amount);
    const ceiling =
      dto.maxFee === undefined ? null : this.stroops(dto.maxFee, 'maxFee');
    const recipient = await this.recipient(route, dto.recipient);
    const plan = this.commission(consumer, dto.source);
    // The leg after a Stellar swap into USDC: that swap paid the route's
    // commission, so this one charges none once it is checked to continue it.
    const waiver =
      plan.feeBps > 0 && dto.routeAfter
        ? await this.routeLegs.verify(consumer, dto.routeAfter, {
            kind: 'cctp',
            source: dto.source,
            asset: { code: USDC_ASSET_CODE, issuer: USDC_ISSUER },
            amount: fromStroops(amount),
          })
        : null;
    const { feeBps, feeWallet } = waiver
      ? { feeBps: 0, feeWallet: null }
      : plan;

    // Horizon and the fee table first: they answer the cheap refusals before
    // the RPC is asked.
    const [account, terms] = await Promise.all([
      this.accounts.load('public', dto.source),
      this.iris.feeTerms(route.domain, recipient.setup),
    ]);
    const price = this.price(route, amount, feeBps, terms);
    if (ceiling !== null && price.maxFee > ceiling) {
      throw ApiError.badRequest(
        ApiErrorCode.QuoteExpired,
        `The bridge fee to ${route.name} rose to ${fromStroops(price.maxFee)} ` +
          `USDC, above the ${fromStroops(ceiling)} USDC accepted (maxFee). ` +
          'Quote again.',
      );
    }
    assertHoldsUsdc(
      account.balances,
      dto.source,
      price.burned + price.commission,
    );
    const paysCommission = price.commission > 0n && feeWallet !== null;
    if (paysCommission) await this.assertCommissionWallet(feeWallet);

    const call: CctpBurnCall = {
      source: dto.source,
      commission: paysCommission ? price.commission : 0n,
      feeWallet: paysCommission ? feeWallet : null,
      burned: price.burned,
      domain: route.domain,
      mintRecipient: recipient.mintRecipient,
      maxFee: price.maxFee,
      minFinalityThreshold: terms.finalityThreshold,
      hookData: recipient.hookData,
      expirationLedger:
        (await this.rpc.latestLedger()) + CCTP_APPROVE_LEDGER_WINDOW,
    };
    const tx = await this.build(account, call);
    const networkFee = BigInt(tx.fee);
    assertCanPayNetworkFee(account, account.balances, {
      address: dto.source,
      networkFee,
    });

    const txHash = Buffer.from(tx.hash()).toString('hex');
    if (waiver) {
      await this.routeLegs.claim(waiver, {
        sequence: tx.sequence,
        legRef: txHash,
      });
    }
    const maxTime = Number(tx.timeBounds?.maxTime ?? 0);
    const stellar = this.config.get('stellar', { infer: true });
    this.logger.log(
      `Built USDC bridge transfer ${txHash}: ${fromStroops(price.burned)} USDC ` +
        `${dto.source} -> ${dto.to} ${recipient.display} (max fee ` +
        `${fromStroops(price.maxFee)}, commission ${fromStroops(call.commission)}, ` +
        `consumer=${consumer.username})`,
    );
    return {
      ...this.quoteView(dto.to, route, price, terms, recipient.setup),
      // What is charged: none when the commission rounds to nothing.
      feeAmount: fromStroops(call.commission),
      source: dto.source,
      recipient: recipient.display,
      mintRecipient: recipient.mintRecipient.toString('hex'),
      hookData: recipient.hookData.toString('hex'),
      feeWallet: call.feeWallet,
      networkFee: fromStroops(networkFee),
      xdr: tx.toXDR(),
      txHash,
      submitToken: submitToken(this.submitKey(), consumer.username, txHash),
      expirationLedger: call.expirationLedger,
      expiresAt: new Date(
        maxTime > 0
          ? maxTime * 1000
          : Date.now() + stellar.timeoutSeconds * 1000,
      ).toISOString(),
    };
  }

  // ── Submit ────────────────────────────────────────────────────────────────
  /**
   * Relays a signed transaction this service built for this consumer (its
   * `submitToken` says so; a transaction of any other shape is refused before
   * that), then waits up to {@link CCTP_SUBMIT_WAIT_MS} for the ledger.
   *
   * A refusal by the network is answered as `ERROR` with its result codes,
   * unless the ledger shows the same transaction already applied (a wallet
   * that broadcast it itself). A congested or unreachable RPC is a 503.
   */
  async submit(
    consumer: GatewayConsumer,
    dto: SubmitCctpTransferDto,
  ): Promise<CctpSubmitResultEntity> {
    this.assertMainnet(consumer);
    const tx = parseCctpEnvelope(dto.xdr, this.rpc.passphrase);
    const hash = Buffer.from(tx.hash()).toString('hex');
    if (
      !submitTokenMatches(
        this.submitKey(),
        consumer.username,
        hash,
        dto.submitToken,
      )
    ) {
      this.logger.warn(
        `Refused a USDC bridge submit with a wrong submitToken (tx=${hash}, consumer=${consumer.username})`,
      );
      throw ApiError.badRequest(
        ApiErrorCode.ValidationFailed,
        'submitToken does not match this transaction: submit the transaction ' +
          'POST /v1/cctp/transfers built, with the submitToken it answered.',
      );
    }
    const maxTime = Number(tx.timeBounds?.maxTime ?? 0);
    if (maxTime > 0 && Date.now() > maxTime * 1000) {
      throw ApiError.badRequest(
        ApiErrorCode.Expired,
        "This transfer's transaction expired and can no longer be submitted. " +
          'Build a new transfer.',
      );
    }

    const sent = await this.rpc.send(tx);
    if (sent.status === 'TRY_AGAIN_LATER') {
      throw ApiError.unavailable(
        ApiErrorCode.ProviderUnavailable,
        'The Stellar network did not accept the transaction now (try again ' +
          'later). Submit it again shortly.',
      );
    }
    if (sent.status === 'ERROR') {
      // A refusal of THIS broadcast says nothing about a copy the wallet
      // broadcast itself, so the ledger is asked before answering.
      const landed = await this.ledgerResult(hash);
      if (landed.status !== 'PENDING') return landed;
      const codes = resultCodes(sent.errorResult);
      this.logger.warn(
        `USDC bridge transfer ${hash} refused on submit (${codes.join(', ') || 'no result'})`,
      );
      return {
        hash,
        status: 'ERROR',
        ledger: null,
        error:
          'The Stellar network refused the transaction' +
          (codes.length ? ` (${codes.join(', ')})` : '') +
          '. Nothing was charged.',
      };
    }
    // PENDING (queued) or DUPLICATE (already queued): wait for the ledger.
    return this.awaitLedger(hash);
  }

  // ── Status ────────────────────────────────────────────────────────────────
  /**
   * Where the transfer whose Stellar transaction is `hash` stands: the
   * bridge's attestation API once it has seen the burn, the ledger before
   * that. A transaction that is not a transfer of this kind is a 404.
   */
  async status(
    consumer: GatewayConsumer,
    hash: string,
  ): Promise<CctpTransferStatusEntity> {
    this.assertMainnet(consumer);
    const txHash = hash.toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(txHash)) {
      throw ApiError.badRequest(
        ApiErrorCode.ValidationFailed,
        'hash must be a Stellar transaction hash (64 hex characters)',
      );
    }
    const empty = {
      hash: txHash,
      to: null,
      domain: null,
      amountBurned: null,
      fee: null,
      amountReceived: null,
      forwardTxHash: null,
      destinationTxHash: null,
      delayReason: null,
      error: null,
    };

    const message = await this.iris.message(txHash);
    if (message) {
      const amount = message.amount;
      const fee = message.feeExecuted;
      return {
        ...empty,
        status: message.stage,
        to: chainOfDomain(message.destinationDomain),
        domain: message.destinationDomain,
        amountBurned: amount === null ? null : usdc6(amount),
        fee: fee === null ? null : usdc6(fee),
        amountReceived:
          amount !== null && fee !== null && amount >= fee
            ? usdc6(amount - fee)
            : null,
        forwardTxHash: message.forwardTxHash,
        destinationTxHash: message.destinationTxHash,
        delayReason: message.delayReason,
        error:
          message.stage === 'failed'
            ? 'The bridge could not mint on the destination.'
            : null,
      };
    }

    // The bridge has not seen a burn: ask the ledger.
    const found = await this.rpc.getTransaction(txHash);
    if (found.status === rpc.Api.GetTransactionStatus.NOT_FOUND) {
      return { ...empty, status: 'pending' };
    }
    if (!this.isTransfer(found.envelopeXdr)) {
      throw ApiError.notFound(
        'No USDC bridge transfer has this transaction hash.',
      );
    }
    if (found.status === rpc.Api.GetTransactionStatus.FAILED) {
      const codes = resultCodes(found.resultXdr);
      return {
        ...empty,
        status: 'failed',
        error:
          'The transaction failed on Stellar' +
          (codes.length ? ` (${codes.join(', ')})` : '') +
          '; no USDC was burned.',
      };
    }
    return { ...empty, status: 'attesting' };
  }

  // ── Helpers ───────────────────────────────────────────────────────────────
  private isMainnet(consumer: GatewayConsumer): boolean {
    return resolveNetwork(this.config, consumer) === 'public';
  }

  private assertMainnet(consumer: GatewayConsumer): void {
    if (this.isMainnet(consumer)) return;
    throw ApiError.badRequest(
      ApiErrorCode.NetworkUnsupported,
      'The USDC bridge leaves from Stellar mainnet only. Use a prod API key.',
    );
  }

  /** `amount` in stroops, refused below {@link CCTP_MIN_AMOUNT_STROOPS}. */
  private amountStroops(amount: string): bigint {
    const stroops = this.stroops(amount, 'amount');
    if (stroops < CCTP_MIN_AMOUNT_STROOPS) {
      throw ApiError.badRequest(
        ApiErrorCode.InvalidAmount,
        `amount must be at least ${fromStroops(CCTP_MIN_AMOUNT_STROOPS)} USDC`,
      );
    }
    return stroops;
  }

  private stroops(value: string, field: string): bigint {
    try {
      return toStroops(value);
    } catch {
      throw ApiError.badRequest(
        ApiErrorCode.InvalidAmount,
        `${field} is not a Stellar amount (at most 7 decimal places, within int64)`,
      );
    }
  }

  /**
   * The plan commission and its wallet, as on every swap: a plan rate and no
   * `STELLAR_SWAP_FEE_WALLET` is a misconfiguration (`commissionWithRecipient`),
   * and the fee wallet sending its own USDC pays itself nothing.
   */
  private commission(
    consumer: GatewayConsumer,
    source: string | null,
  ): { feeBps: number; feeWallet: string | null } {
    const wallet = this.config.get('stellar', { infer: true }).swap.feeWallet;
    const feeBps = commissionForSource(
      commissionWithRecipient(
        this.config,
        resolvePlanCommissionBps(this.config, consumer),
        wallet,
        'STELLAR_SWAP_FEE_WALLET',
      ),
      source,
      wallet,
    );
    return { feeBps, feeWallet: feeBps > 0 && wallet ? wallet : null };
  }

  /** The price, refused when the bridge could not carry it or would leave nothing. */
  private price(
    route: CctpRoute,
    amount: bigint,
    feeBps: number,
    terms: CctpFeeTerms,
  ): CctpPrice {
    const price = priceCctp(amount, feeBps, terms);
    if (price.burned > CCTP_MAX_BURN_STROOPS) {
      throw ApiError.badRequest(
        ApiErrorCode.InvalidAmount,
        `The USDC bridge burns at most ${fromStroops(CCTP_MAX_BURN_STROOPS)} ` +
          'USDC per transfer. Send less, or in several transfers.',
      );
    }
    if (price.received <= 0n) {
      throw ApiError.badRequest(
        ApiErrorCode.InvalidAmount,
        `amount does not cover the bridge fee to ${route.name} ` +
          `(${fromStroops(price.maxFee)} USDC). Send more.`,
      );
    }
    return price;
  }

  private quoteView(
    to: CctpChainId,
    route: CctpRoute,
    price: CctpPrice,
    terms: CctpFeeTerms,
    setup: boolean,
  ): CctpQuoteEntity {
    return {
      to,
      domain: route.domain,
      amount: fromStroops(price.amount),
      feeBps: price.feeBps,
      feeAmount: fromStroops(price.commission),
      amountBurned: fromStroops(price.burned),
      dust: fromStroops(price.dust),
      maxFee: fromStroops(price.maxFee),
      amountReceived: fromStroops(price.received),
      finality:
        terms.finalityThreshold === CCTP_FAST_FINALITY_THRESHOLD
          ? 'fast'
          : 'standard',
      minFinalityThreshold: terms.finalityThreshold,
      recipientSetup: setup,
      timeEstimateSeconds: CCTP_TIME_ESTIMATE_SECONDS,
      minAmount: fromStroops(CCTP_MIN_AMOUNT_STROOPS),
      maxAmount: fromStroops(CCTP_MAX_BURN_STROOPS),
    };
  }

  /** The recipient as the burn names it, refused when it is not one the destination takes. */
  private async recipient(
    route: CctpRoute,
    raw: string,
  ): Promise<CctpRecipient> {
    if (route.recipient === 'evm') {
      const display = evmRecipient(raw);
      return {
        display,
        mintRecipient: evmMintRecipient(display),
        hookData: forwardHook(),
        setup: false,
      };
    }
    return this.solanaRecipient(raw, route.token);
  }

  /**
   * A Solana wallet address, and its USDC token account as `mint_recipient`.
   * When that account does not exist yet, the hook asks the relayer to open
   * it. A token account given as the recipient is refused: its own token
   * account would be one nobody can spend from.
   */
  private async solanaRecipient(
    owner: string,
    usdcMint: string,
  ): Promise<CctpRecipient> {
    if (!isSolanaAddress(owner)) {
      throw ApiError.badRequest(
        ApiErrorCode.ValidationFailed,
        'recipient must be a Solana address (base58, 32 bytes)',
      );
    }
    const account = solanaUsdcAccount(owner, usdcMint);
    const [ownerProgram, accountProgram] = await Promise.all([
      this.solana.getAccountOwner('public', owner),
      this.solana.getAccountOwner('public', account),
    ]);
    if (ownerProgram && SPL_TOKEN_PROGRAM_IDS.includes(ownerProgram)) {
      throw ApiError.badRequest(
        ApiErrorCode.ValidationFailed,
        'recipient is a token account, not a wallet: give the wallet address ' +
          'that owns it.',
      );
    }
    const setup = accountProgram === null;
    return {
      display: owner,
      mintRecipient: solanaBytes(account),
      hookData: setup ? solanaSetupHook(owner) : forwardHook(),
      setup,
    };
  }

  /** The commission's wallet takes USDC, or the deployment is misconfigured. */
  private async assertCommissionWallet(wallet: string): Promise<void> {
    try {
      const account = await this.accounts.load('public', wallet);
      this.accounts.assertCanReceive(
        account.balances,
        resolveAsset(USDC_ASSET_CODE, USDC_ISSUER),
        wallet,
        'the commission',
      );
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.code === ApiErrorCode.ProviderUnavailable
      ) {
        throw err;
      }
      this.logger.error(
        `STELLAR_SWAP_FEE_WALLET ${wallet} cannot receive USDC: ${String(err)}`,
      );
      throw ApiError.unavailable(
        ApiErrorCode.Misconfigured,
        'The USDC commission is paid to STELLAR_SWAP_FEE_WALLET, which does ' +
          'not exist or does not trust USDC yet.',
      );
    }
  }

  /**
   * The router call, simulated and assembled. The authorization the
   * simulation recorded must be exactly the tree the holder means to give,
   * or nothing is handed out.
   */
  private async build(
    account: ConstructorParameters<typeof TransactionBuilder>[0],
    call: CctpBurnCall,
  ): Promise<Transaction> {
    const stellar = this.config.get('stellar', { infer: true });
    const tx = new TransactionBuilder(account, {
      fee: stellar.baseFee,
      networkPassphrase: this.rpc.passphrase,
    })
      .addOperation(
        new Contract(CCTP_ROUTER).call('exec', ...routerExecArgs(call)),
      )
      .setTimeout(stellar.timeoutSeconds)
      .build();

    const sim = await this.rpc.simulate(tx);
    if (rpc.Api.isSimulationError(sim)) {
      const line = sim.error.split('\n')[0]?.trim() || 'no reason given';
      const reason = line.length > 200 ? `${line.slice(0, 200)}...` : line;
      this.logger.warn(`USDC bridge transfer refused in simulation: ${reason}`);
      throw ApiError.badRequest(
        ApiErrorCode.ProviderError,
        `The USDC bridge refused the transfer: ${reason}`,
      );
    }
    if (rpc.Api.isSimulationRestore(sim)) {
      this.logger.warn(
        'USDC bridge simulation asks for a ledger entry restore',
      );
      throw ApiError.badGateway(
        ApiErrorCode.ProviderError,
        'Part of the USDC bridge state is archived on the ledger and must be ' +
          'restored before a transfer can be built. Retry later.',
      );
    }
    if (!authMatches(sim.result?.auth ?? [], call)) {
      this.logger.error(
        'USDC bridge simulation recorded an authorization other than the transfer’s',
      );
      throw ApiError.badGateway(
        ApiErrorCode.ProviderError,
        'The USDC bridge asks for an authorization this transfer does not give.',
      );
    }
    return rpc.assembleTransaction(tx, sim).build();
  }

  /** The ledger's answer for `hash`, waiting up to {@link CCTP_SUBMIT_WAIT_MS}. */
  private async awaitLedger(hash: string): Promise<CctpSubmitResultEntity> {
    // Counted in pauses rather than read off the clock: every lookup is
    // followed by a full pause, so the wait is at least the budget.
    const lookups = Math.ceil(CCTP_SUBMIT_WAIT_MS / CCTP_SUBMIT_POLL_MS);
    for (let lookup = 1; ; lookup += 1) {
      let result: CctpSubmitResultEntity = {
        hash,
        status: 'PENDING',
        ledger: null,
        error: null,
      };
      try {
        result = await this.ledgerResult(hash);
      } catch (err) {
        // The RPC accepted it; a failed lookup is no news about the ledger.
        this.logger.warn(
          `USDC bridge transfer ${hash}: ledger lookup failed while waiting (${String(err)})`,
        );
      }
      if (result.status !== 'PENDING' || lookup >= lookups) return result;
      await this.pause(CCTP_SUBMIT_POLL_MS);
    }
  }

  /** What the ledger says about `hash` now: applied, failed, or not there. */
  private async ledgerResult(hash: string): Promise<CctpSubmitResultEntity> {
    const found = await this.rpc.getTransaction(hash);
    switch (found.status) {
      case rpc.Api.GetTransactionStatus.SUCCESS:
        return { hash, status: 'SUCCESS', ledger: found.ledger, error: null };
      case rpc.Api.GetTransactionStatus.FAILED: {
        const codes = resultCodes(found.resultXdr);
        return {
          hash,
          status: 'FAILED',
          ledger: found.ledger,
          error:
            'The transaction failed on Stellar' +
            (codes.length ? ` (${codes.join(', ')})` : '') +
            '; the network fee was charged and no USDC was burned.',
        };
      }
      default:
        return { hash, status: 'PENDING', ledger: null, error: null };
    }
  }

  /** Whether a ledger envelope is a transfer of this kind (a router `exec` that burns). */
  private isTransfer(
    envelope: Parameters<typeof TransactionBuilder.fromXDR>[0],
  ): boolean {
    try {
      const tx = TransactionBuilder.fromXDR(envelope, this.rpc.passphrase);
      const inner = tx instanceof FeeBumpTransaction ? tx.innerTransaction : tx;
      return isCctpCall(inner);
    } catch {
      return false;
    }
  }

  private submitKey(): Buffer {
    this.tokenKey ??= submitTokenKey(
      this.config.get('apisix', { infer: true }).gatewaySecret,
    );
    return this.tokenKey;
  }

  /** Waits between ledger lookups; a spec replaces it. */
  protected pause(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

/**
 * An EVM recipient in EIP-55. A mixed-case address whose checksum is wrong is
 * refused: it is a typo, and the USDC would go to whoever holds the mistyped
 * address. So is the zero address, where it would burn.
 */
function evmRecipient(raw: string): string {
  if (!isEvmAddress(raw)) {
    throw ApiError.badRequest(
      ApiErrorCode.ValidationFailed,
      'recipient must be an EVM address (0x + 40 hex)',
    );
  }
  const checksummed = toChecksumAddress(raw);
  const hex = raw.slice(2);
  const mixedCase = hex !== hex.toLowerCase() && hex !== hex.toUpperCase();
  if (mixedCase && checksummed !== raw) {
    throw ApiError.badRequest(
      ApiErrorCode.ValidationFailed,
      'recipient has an invalid EIP-55 checksum: check the address, or send it in lowercase',
    );
  }
  if (/^0x0{40}$/.test(raw)) {
    throw ApiError.badRequest(
      ApiErrorCode.ValidationFailed,
      'recipient must not be the zero address',
    );
  }
  return checksummed;
}

/** The route id of a destination domain, or null for one this service does not send to. */
function chainOfDomain(domain: number | null): CctpChainId | null {
  if (domain === null) return null;
  return CCTP_CHAIN_IDS.find((id) => CCTP_ROUTES[id].domain === domain) ?? null;
}

/** A 6-decimal USDC amount as a decimal string. */
function usdc6(units: bigint): string {
  return fromStroops(units * 10n);
}
