import {
  Address,
  FeeBumpTransaction,
  nativeToScVal,
  scValToNative,
  type Transaction,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { decodeBase58, isEvmAddress } from '@/chains/chain-address';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import {
  CCTP_DECIMAL_CONVERSION_RATE,
  CCTP_FORWARD_HOOK_HEX,
  CCTP_FORWARD_MAGIC,
  CCTP_ROUTER,
  CCTP_TOKEN_MESSENGER_MINTER,
  CCTP_USDC_SAC,
} from '@/cctp/cctp.constants';
import { associatedTokenAddress } from '@/solana/associated-token-account';
import { SPL_TOKEN_PROGRAM_ID } from '@/solana/solana.constants';
import { computeFee } from '@/swaps/swap-math';

/**
 * The pure half of a USDC transfer out of Stellar: the amounts, the hook data,
 * the recipient bytes, the router call and the checks on what a simulation
 * recorded and what a caller submits. No I/O, so a spec pins each rule.
 */

// ── Amounts ─────────────────────────────────────────────────────────────────

/** The bridge's fee for one destination, as its fee table answers it (6 decimals). */
export interface CctpFeeTerms {
  /** The relayer's forwarding fee (the table's `forwardFee.med`), in 6-decimal units. */
  forwardFee: bigint;
  /** The protocol fee, in basis points, possibly fractional (`minimumFee`). */
  minimumFeeBps: number;
  /** The finality the entry prices: 1000 fast, 2000 standard. */
  finalityThreshold: number;
}

/** A priced transfer, every amount in stroops (7 decimals). */
export interface CctpPrice {
  /** What the holder pays, as requested. */
  amount: bigint;
  feeBps: number;
  /** The plan commission, taken out of `amount`. */
  commission: bigint;
  /** What is burned: `amount` less the commission, without its 7th decimal. */
  burned: bigint;
  /** The 7th decimal the bridge cannot carry; it stays in the account. */
  dust: bigint;
  /** `max_fee`: the forwarding fee plus the protocol fee, in stroops. */
  maxFee: bigint;
  /** What is minted on the destination at worst: `burned - maxFee`. */
  received: bigint;
}

/**
 * Prices `amount` (stroops) for a plan rate and the bridge's fee terms.
 *
 * The fee is NOT buffered: a mainnet transfer (117f0dc0…, 2026-12-07) was
 * charged its whole `max_fee` (`feeExecuted == maxFee`), so `max_fee` is the
 * price the holder pays, and asking more is charging more.
 */
export function priceCctp(
  amount: bigint,
  feeBps: number,
  fee: CctpFeeTerms,
): CctpPrice {
  const commission = feeBps > 0 ? computeFee(amount, feeBps) : 0n;
  const routed = amount - commission;
  const burned = withoutDust(routed);
  const burned6 = burned / CCTP_DECIMAL_CONVERSION_RATE;
  const maxFee6 = fee.forwardFee + protocolFee(burned6, fee.minimumFeeBps);
  const maxFee = maxFee6 * CCTP_DECIMAL_CONVERSION_RATE;
  return {
    amount,
    feeBps,
    commission,
    burned,
    dust: routed - burned,
    maxFee,
    received: burned > maxFee ? burned - maxFee : 0n,
  };
}

/** `stroops` without the 7th decimal the bridge cannot carry. */
export function withoutDust(stroops: bigint): bigint {
  return stroops > 0n ? stroops - (stroops % CCTP_DECIMAL_CONVERSION_RATE) : 0n;
}

/**
 * The protocol fee on `burned6` (6-decimal units) at `bps`, rounded UP so the
 * burn never offers less than the bridge takes. `bps` may be fractional; it is
 * read to a hundredth of a basis point.
 */
export function protocolFee(burned6: bigint, bps: number): bigint {
  if (!Number.isFinite(bps) || bps < 0 || bps > 10_000) {
    throw new RangeError(`minimumFee must be in [0, 10000] bps, got ${bps}`);
  }
  const centiBps = BigInt(Math.round(bps * 100));
  if (centiBps === 0n || burned6 === 0n) return 0n;
  const scale = 1_000_000n; // 10,000 bps x 100
  return (burned6 * centiBps + scale - 1n) / scale;
}

// ── Recipient and hook ──────────────────────────────────────────────────────

/** `mint_recipient` for an EVM address: 12 zero bytes and its 20 bytes. */
export function evmMintRecipient(address: string): Buffer {
  if (!isEvmAddress(address)) {
    throw new RangeError(`"${address}" is not an EVM address`);
  }
  return Buffer.concat([
    Buffer.alloc(12),
    Buffer.from(address.slice(2), 'hex'),
  ]);
}

/**
 * The USDC token account of a Solana `owner` (its associated token account
 * under the SPL Token program): what the bridge mints to on Solana. The
 * wallet address itself would leave the USDC unmintable.
 */
export function solanaUsdcAccount(owner: string, usdcMint: string): string {
  return associatedTokenAddress(owner, usdcMint, SPL_TOKEN_PROGRAM_ID);
}

/** 32 bytes of a base58 Solana address. */
export function solanaBytes(address: string): Buffer {
  const bytes = decodeBase58(address);
  if (!bytes || bytes.length !== 32) {
    throw new RangeError(`"${address}" is not a Solana address`);
  }
  return Buffer.from(bytes);
}

/** The forwarding hook, version 0, with no payload (32 bytes). */
export function forwardHook(): Buffer {
  return Buffer.from(CCTP_FORWARD_HOOK_HEX, 'hex');
}

/**
 * The forwarding hook that also creates the recipient's USDC token account on
 * Solana (65 bytes): the magic padded to 24 bytes, version 0, length 33, then
 * `0x01` and the owner's 32-byte key. The relayer derives the token account
 * from that owner and checks it is `mint_recipient`.
 */
export function solanaSetupHook(owner: string): Buffer {
  const head = Buffer.alloc(32);
  head.write(CCTP_FORWARD_MAGIC, 0, 'ascii');
  head.writeUInt32BE(0, 24);
  head.writeUInt32BE(33, 28);
  return Buffer.concat([head, Buffer.from([1]), solanaBytes(owner)]);
}

// ── The router call ─────────────────────────────────────────────────────────

/** Everything the one operation carries. Amounts in stroops. */
export interface CctpBurnCall {
  source: string;
  /** The plan commission and where it goes; none when 0 or no wallet. */
  commission: bigint;
  feeWallet: string | null;
  burned: bigint;
  domain: number;
  mintRecipient: Buffer;
  maxFee: bigint;
  minFinalityThreshold: number;
  hookData: Buffer;
  /** The ledger the `approve` lapses at. */
  expirationLedger: number;
}

/** One `(contract, function, args)` the router makes, as native values. */
export interface CctpRouterInvocation {
  contract: string;
  fn: string;
  args: xdr.ScVal[];
}

const i128 = (n: bigint) => nativeToScVal(n, { type: 'i128' });
const u32 = (n: number) => nativeToScVal(n, { type: 'u32' });

/**
 * The calls `exec` makes, in order: the commission's `USDC.transfer` (when
 * there is one), `USDC.approve` of exactly the burn to the TokenMessengerMinter,
 * then `deposit_for_burn_with_hook`. The approval is spent by the burn in the
 * same transaction, so none is left behind.
 */
export function routerInvocations(call: CctpBurnCall): CctpRouterInvocation[] {
  const source = new Address(call.source).toScVal();
  const out: CctpRouterInvocation[] = [];
  if (call.commission > 0n && call.feeWallet) {
    out.push({
      contract: CCTP_USDC_SAC,
      fn: 'transfer',
      args: [
        source,
        new Address(call.feeWallet).toScVal(),
        i128(call.commission),
      ],
    });
  }
  out.push({
    contract: CCTP_USDC_SAC,
    fn: 'approve',
    args: [
      source,
      new Address(CCTP_TOKEN_MESSENGER_MINTER).toScVal(),
      i128(call.burned),
      u32(call.expirationLedger),
    ],
  });
  out.push({
    contract: CCTP_TOKEN_MESSENGER_MINTER,
    fn: 'deposit_for_burn_with_hook',
    args: [
      source,
      i128(call.burned),
      u32(call.domain),
      xdr.ScVal.scvBytes(call.mintRecipient),
      new Address(CCTP_USDC_SAC).toScVal(),
      xdr.ScVal.scvBytes(Buffer.alloc(32)),
      i128(call.maxFee),
      u32(call.minFinalityThreshold),
      xdr.ScVal.scvBytes(call.hookData),
    ],
  });
  return out;
}

/** `exec(source, [(contract, fn, args), ...])`'s two arguments. */
export function routerExecArgs(call: CctpBurnCall): xdr.ScVal[] {
  return [
    new Address(call.source).toScVal(),
    xdr.ScVal.scvVec(
      routerInvocations(call).map((inv) =>
        xdr.ScVal.scvVec([
          new Address(inv.contract).toScVal(),
          xdr.ScVal.scvSymbol(inv.fn),
          xdr.ScVal.scvVec(inv.args),
        ]),
      ),
    ),
  ];
}

// ── What a simulation recorded ──────────────────────────────────────────────

/** One node of an authorization tree, as plain values. */
interface AuthNode {
  contract: string;
  fn: string;
  args: string[];
  children: AuthNode[];
}

const scvKey = (v: xdr.ScVal) => v.toXDR('base64');

function authNode(inv: xdr.SorobanAuthorizedInvocation): AuthNode | null {
  const fn = inv.function as unknown as {
    type?: unknown;
    contractFn?: {
      contractAddress: xdr.ScAddress;
      functionName: unknown;
      args: xdr.ScVal[];
    };
  };
  if (!fn.contractFn) return null;
  const children: AuthNode[] = [];
  for (const sub of inv.subInvocations) {
    const node = authNode(sub);
    if (!node) return null;
    children.push(node);
  }
  return {
    contract: Address.fromScAddress(fn.contractFn.contractAddress).toString(),
    fn: String(fn.contractFn.functionName),
    args: fn.contractFn.args.map(scvKey),
    children,
  };
}

/**
 * Whether the authorization a simulation recorded is exactly the one a holder
 * means to give: ONE source-account entry, rooted at the router's `exec` with
 * these arguments, and under it exactly the router's calls, in order, each
 * with its own arguments and nothing beneath it. Anything else (another
 * contract, a call more, a credential that needs a separate signature) is not
 * handed to a wallet.
 */
export function authMatches(
  auth: readonly xdr.SorobanAuthorizationEntry[],
  call: CctpBurnCall,
): boolean {
  if (auth.length !== 1) return false;
  const entry = auth[0];
  if (
    (entry.credentials as unknown as { type?: unknown }).type !==
    'sorobanCredentialsSourceAccount'
  ) {
    return false;
  }
  const root = authNode(entry.rootInvocation);
  if (!root) return false;
  const expected: AuthNode = {
    contract: CCTP_ROUTER,
    fn: 'exec',
    args: routerExecArgs(call).map(scvKey),
    children: routerInvocations(call).map((inv) => ({
      contract: inv.contract,
      fn: inv.fn,
      args: inv.args.map(scvKey),
      children: [],
    })),
  };
  return sameNode(root, expected);
}

function sameNode(a: AuthNode, b: AuthNode): boolean {
  return (
    a.contract === b.contract &&
    a.fn === b.fn &&
    a.args.length === b.args.length &&
    a.args.every((arg, i) => arg === b.args[i]) &&
    a.children.length === b.children.length &&
    a.children.every((child, i) => sameNode(child, b.children[i]))
  );
}

// ── What a caller submits ───────────────────────────────────────────────────

/**
 * The caller's signed envelope, once it is shown to be a transfer of this
 * kind: a plain transaction (no fee bump, which hashes differently), with a
 * signature, whose ONE operation calls the router's `exec` with a
 * `deposit_for_burn_with_hook` on the TokenMessengerMinter among its calls.
 * Whether this service built it is the submit token's job; this is the
 * second line, and it refuses everything else before the RPC is asked.
 */
export function parseCctpEnvelope(
  signedXdr: string,
  passphrase: string,
): Transaction {
  let parsed: ReturnType<typeof TransactionBuilder.fromXDR>;
  try {
    parsed = TransactionBuilder.fromXDR(signedXdr, passphrase);
  } catch {
    throw ApiError.badRequest(
      ApiErrorCode.ValidationFailed,
      'xdr is not a valid transaction envelope',
    );
  }
  if (parsed instanceof FeeBumpTransaction || !isCctpCall(parsed)) {
    throw ApiError.badRequest(
      ApiErrorCode.ValidationFailed,
      'xdr is not a USDC bridge transfer built by POST /v1/cctp/transfers',
    );
  }
  if (parsed.signatures.length === 0) {
    throw ApiError.badRequest(
      ApiErrorCode.ValidationFailed,
      'xdr carries no signatures; sign the transaction before submitting it',
    );
  }
  return parsed;
}

/** Whether `tx` is one router `exec` that burns on the TokenMessengerMinter. */
export function isCctpCall(tx: Transaction): boolean {
  if (tx.operations.length !== 1) return false;
  const op = tx.operations[0] as unknown as {
    type: string;
    func?: {
      invokeContract?: {
        contractAddress: xdr.ScAddress;
        functionName: unknown;
        args: xdr.ScVal[];
      };
    };
  };
  const invoke = op.type === 'invokeHostFunction' && op.func?.invokeContract;
  if (!invoke) return false;
  try {
    if (
      Address.fromScAddress(invoke.contractAddress).toString() !==
        CCTP_ROUTER ||
      String(invoke.functionName) !== 'exec' ||
      invoke.args.length !== 2
    ) {
      return false;
    }
    const calls = scValToNative(invoke.args[1]) as unknown;
    return (
      Array.isArray(calls) &&
      calls.some(
        (c) =>
          Array.isArray(c) &&
          String(c[0]) === CCTP_TOKEN_MESSENGER_MINTER &&
          String(c[1]) === 'deposit_for_burn_with_hook',
      )
    );
  } catch {
    return false;
  }
}
