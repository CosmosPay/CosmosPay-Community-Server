import type { CctpFeeTerms } from '@/cctp/cctp-burn';
import {
  CCTP_FAST_FINALITY_THRESHOLD,
  CCTP_STANDARD_FINALITY_THRESHOLD,
} from '@/cctp/cctp.constants';

/**
 * What the bridge's attestation API answers, read into plain values. Pure, so
 * a spec pins every shape: a field it does not recognise is a 502 at the
 * client, never a guess.
 */

/** One row of `GET /v2/burn/USDC/fees/{source}/{destination}?forward=true`. */
interface IrisFeeRow {
  finalityThreshold?: unknown;
  minimumFee?: unknown;
  forwardFee?: { low?: unknown; med?: unknown; high?: unknown } | null;
}

/**
 * The fee terms a burn is priced with: the fast row (1000) when there is one,
 * else the standard (2000). Its forwarding fee is the `med` estimate, the one
 * the bridge's own guidance uses; `max_fee` then caps what can be charged.
 *
 * Throws when the table has no row it can use or a row in another shape, and
 * names which, for the client to turn into a 502.
 */
export function feeTermsFrom(payload: unknown): CctpFeeTerms {
  if (!Array.isArray(payload)) {
    throw new Error('the fee table is not a list');
  }
  const rows = payload as IrisFeeRow[];
  const row =
    rows.find((r) => r?.finalityThreshold === CCTP_FAST_FINALITY_THRESHOLD) ??
    rows.find((r) => r?.finalityThreshold === CCTP_STANDARD_FINALITY_THRESHOLD);
  if (!row) {
    throw new Error('the fee table has no row for finality 1000 or 2000');
  }
  const med = row.forwardFee?.med;
  if (typeof med !== 'number' || !Number.isSafeInteger(med) || med < 0) {
    throw new Error('the fee table has no forwarding fee for this route');
  }
  const minimumFee = row.minimumFee;
  if (
    typeof minimumFee !== 'number' ||
    !Number.isFinite(minimumFee) ||
    minimumFee < 0 ||
    minimumFee > 10_000
  ) {
    throw new Error('the fee table has no minimum fee in basis points');
  }
  return {
    forwardFee: BigInt(med),
    minimumFeeBps: minimumFee,
    finalityThreshold: row.finalityThreshold as number,
  };
}

/** Where a transfer stands, burn to mint. */
export type CctpTransferStage =
  /** Not on the Stellar ledger (yet, or ever). */
  | 'pending'
  /** Burned on Stellar; the bridge has not attested it yet. */
  | 'attesting'
  /** Attested; the bridge's relayer is minting on the destination. */
  | 'forwarding'
  /** Minted on the destination. */
  | 'complete'
  /** The burn failed on Stellar, or the relayer could not mint. */
  | 'failed';

/** Every stage, in the order a transfer moves through them. */
export const CCTP_TRANSFER_STAGES: readonly CctpTransferStage[] = [
  'pending',
  'attesting',
  'forwarding',
  'complete',
  'failed',
];

/** A message as the attestation API reports it, in 6-decimal units. */
export interface CctpMessageView {
  stage: Exclude<CctpTransferStage, 'pending'>;
  destinationDomain: number | null;
  /** The burned amount, or null when the API did not decode it. */
  amount: bigint | null;
  maxFee: bigint | null;
  /** What the bridge charged; null until it minted. */
  feeExecuted: bigint | null;
  /** The relayer's transaction on the destination, once it sent one. */
  forwardTxHash: string | null;
  /** The destination transaction that minted, once there is one. */
  destinationTxHash: string | null;
  /** Why the attestation is delayed, as the API says it; null when it is not. */
  delayReason: string | null;
}

interface IrisMessage {
  status?: unknown;
  forwardState?: unknown;
  forwardTxHash?: unknown;
  destinationMintTxHash?: unknown;
  delayReason?: unknown;
  decodedMessage?: {
    destinationDomain?: unknown;
    decodedMessageBody?: {
      amount?: unknown;
      maxFee?: unknown;
      feeExecuted?: unknown;
    } | null;
  } | null;
}

/**
 * The first message of `GET /v2/messages/27?transactionHash=…` as a stage, or
 * null when the API lists none (it answers 404 until it has seen the burn).
 *
 * `status` is the attestation's (`pending_confirmations`, then `complete`);
 * `forwardState` is the relayer's (`PENDING`, `COMPLETE`, `FAILED`). A burn
 * attested with no forwarding state yet is still minting.
 */
export function messageViewFrom(payload: unknown): CctpMessageView | null {
  const messages = (payload as { messages?: unknown } | null)?.messages;
  if (!Array.isArray(messages) || messages.length === 0) return null;
  const message = messages[0] as IrisMessage | null;
  if (!message || typeof message !== 'object') return null;

  const forward =
    typeof message.forwardState === 'string'
      ? message.forwardState.toUpperCase()
      : null;
  const attested = message.status === 'complete';
  const stage: CctpMessageView['stage'] =
    forward === 'COMPLETE'
      ? 'complete'
      : forward === 'FAILED'
        ? 'failed'
        : attested
          ? 'forwarding'
          : 'attesting';

  const body = message.decodedMessage?.decodedMessageBody ?? null;
  const delay = message.delayReason;
  return {
    stage,
    destinationDomain: integer(message.decodedMessage?.destinationDomain),
    amount: units(body?.amount),
    maxFee: units(body?.maxFee),
    feeExecuted: stage === 'complete' ? units(body?.feeExecuted) : null,
    forwardTxHash: hash(message.forwardTxHash),
    destinationTxHash:
      stage === 'complete'
        ? (hash(message.destinationMintTxHash) ?? hash(message.forwardTxHash))
        : null,
    delayReason: typeof delay === 'string' && delay ? delay.slice(0, 64) : null,
  };
}

/** A non-negative integer the API spells as a decimal string, else null. */
function units(value: unknown): bigint | null {
  return typeof value === 'string' && /^\d{1,30}$/.test(value)
    ? BigInt(value)
    : null;
}

function integer(value: unknown): number | null {
  const n =
    typeof value === 'string' && /^\d{1,10}$/.test(value)
      ? Number(value)
      : typeof value === 'number'
        ? value
        : NaN;
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/** A destination transaction id: 0x + hex on EVM, base58 on Solana. */
function hash(value: unknown): string | null {
  return typeof value === 'string' &&
    /^(0x[0-9a-fA-F]{64}|[1-9A-HJ-NP-Za-km-z]{43,88})$/.test(value)
    ? value
    : null;
}
