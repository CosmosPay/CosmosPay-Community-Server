import { Injectable } from '@nestjs/common';
import { RETENTION_HOLD_MAX_DAYS } from '@/common/retention.constants';

/** The pruned logs a holder can ask to keep. */
export type HeldLog = 'request_log' | 'activity_event';

/** A module that still needs a log's rows from some instant on. */
export interface RetentionHold {
  /** Names the holder in a duplicate-registration error. */
  readonly key: string;
  /** The oldest instant of `log` the holder still needs, or null for none. */
  keepFrom(log: HeldLog): Promise<Date | null>;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The extension point that lets a module hold a prune back, so the retention
 * job in this module never imports the modules that read its tables. A holder
 * registers from its own `onModuleInit`; the prune asks for its cutoff here.
 */
@Injectable()
export class RetentionHolds {
  private readonly holds = new Map<string, RetentionHold>();

  register(hold: RetentionHold): void {
    if (this.holds.has(hold.key)) {
      throw new Error(`Retention hold "${hold.key}" is already registered`);
    }
    this.holds.set(hold.key, hold);
  }

  /**
   * The instant before which `log` may be deleted: `retentionDays` ago, moved
   * back to the oldest instant a holder still needs, but never more than
   * {@link RETENTION_HOLD_MAX_DAYS} further.
   */
  async cutoff(log: HeldLog, retentionDays: number, now: Date): Promise<Date> {
    const cutoff = now.getTime() - retentionDays * DAY_MS;
    const floor = cutoff - RETENTION_HOLD_MAX_DAYS * DAY_MS;
    let held = cutoff;
    for (const hold of this.holds.values()) {
      const keep = await hold.keepFrom(log);
      if (keep !== null && keep.getTime() < held) held = keep.getTime();
    }
    return new Date(Math.max(held, floor));
  }
}
