import type { ConfigService } from '@nestjs/config';
import { RetentionHolds } from '@/common/services/retention-holds';
import type { AppConfig } from '@/config/configuration';
import { PlatformMetricsRetentionHold } from '@/platform-metrics/platform-metrics-retention-hold';
import type { PlatformMetricsRepository } from '@/platform-metrics/platform-metrics.repository';

function setup(enabled: boolean, through: Record<string, string | null>) {
  const holds = new RetentionHolds();
  const repository = {
    sourceThrough: jest.fn((source: string) =>
      Promise.resolve(through[source] ?? null),
    ),
  };
  const hold = new PlatformMetricsRetentionHold(
    { get: () => ({ enabled }) } as unknown as ConfigService<AppConfig, true>,
    repository as unknown as PlatformMetricsRepository,
    holds,
  );
  hold.onModuleInit();
  return { holds };
}

describe('PlatformMetricsRetentionHold', () => {
  const now = new Date('2026-12-09T01:00:00Z');

  it('keeps each log from the last day its source counted', async () => {
    const { holds } = setup(true, { api: '2026-11-05', events: null });
    // 30 days kept would cut at Nov 9: the access log waits for Nov 6 on, Nov 5 kept as proof.
    await expect(holds.cutoff('request_log', 30, now)).resolves.toEqual(
      new Date('2026-11-05T00:00:00Z'),
    );
    // Nothing counted yet: nothing to wait for.
    await expect(holds.cutoff('activity_event', 30, now)).resolves.toEqual(
      new Date('2026-11-09T01:00:00Z'),
    );
  });

  it('holds nothing while the job is off', async () => {
    const { holds } = setup(false, { api: '2026-10-01' });
    await expect(holds.cutoff('request_log', 30, now)).resolves.toEqual(
      new Date('2026-11-09T01:00:00Z'),
    );
  });
});
