import { RETENTION_HOLD_MAX_DAYS } from '@/common/retention.constants';
import { RetentionHolds } from '@/common/services/retention-holds';

const DAY = 24 * 60 * 60 * 1000;
const now = new Date('2026-12-09T01:00:00Z');

describe('RetentionHolds', () => {
  it('prunes at the retention with no holder, or one that needs nothing older', async () => {
    const holds = new RetentionHolds();
    await expect(holds.cutoff('request_log', 30, now)).resolves.toEqual(
      new Date(now.getTime() - 30 * DAY),
    );
    holds.register({
      key: 'a',
      keepFrom: () => Promise.resolve(new Date(now.getTime() - DAY)),
    });
    await expect(holds.cutoff('request_log', 30, now)).resolves.toEqual(
      new Date(now.getTime() - 30 * DAY),
    );
  });

  it('moves the cutoff back to the oldest instant any holder needs, never past the bound', async () => {
    const holds = new RetentionHolds();
    const keep = new Date(now.getTime() - 32 * DAY);
    holds.register({ key: 'a', keepFrom: () => Promise.resolve(keep) });
    holds.register({ key: 'b', keepFrom: () => Promise.resolve(null) });
    await expect(holds.cutoff('activity_event', 30, now)).resolves.toEqual(
      keep,
    );

    holds.register({
      key: 'stalled',
      keepFrom: () => Promise.resolve(new Date(0)),
    });
    await expect(holds.cutoff('activity_event', 30, now)).resolves.toEqual(
      new Date(now.getTime() - (30 + RETENTION_HOLD_MAX_DAYS) * DAY),
    );
  });

  it('refuses a holder registered twice', () => {
    const holds = new RetentionHolds();
    const hold = { key: 'a', keepFrom: () => Promise.resolve(null) };
    holds.register(hold);
    expect(() => holds.register(hold)).toThrow(/already registered/);
  });
});
