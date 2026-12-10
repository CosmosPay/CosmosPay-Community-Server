import { ApiError } from '@/common/errors/api-error';
import {
  PlatformMetricSources,
  type PlatformMetricSource,
} from '@/platform-metrics/platform-metric-sources';
import type { PlatformMetricsRepository } from '@/platform-metrics/platform-metrics.repository';
import { PlatformMetricsSummaryService } from '@/platform-metrics/platform-metrics-summary.service';

function source(key: string, disabled = false): PlatformMetricSource {
  return {
    key,
    refreshDays: 0,
    disabledReason: () => (disabled ? 'not configured' : null),
    firstDay: () => '2026-01-01',
    collect: jest.fn(),
  };
}

function setup(throughs: Record<string, string | null>) {
  const repository = {
    snapshot: jest.fn().mockResolvedValue(null),
    snapshotPeriods: jest.fn().mockResolvedValue(new Set<string>()),
    saveSnapshot: jest.fn().mockResolvedValue(undefined),
    periodRows: jest.fn().mockResolvedValue([]),
    allSourcesThrough: jest.fn().mockResolvedValue(throughs),
    series: jest.fn().mockResolvedValue([]),
  };
  const sources = new PlatformMetricSources();
  sources.register(source('payments'));
  sources.register(source('web', true));
  const service = new PlatformMetricsSummaryService(
    repository as unknown as PlatformMetricsRepository,
    sources,
  );
  return { service, repository };
}

describe('PlatformMetricsSummaryService', () => {
  it('serves a frozen period from its snapshot unless asked to compute it live', async () => {
    const { service, repository } = setup({});
    repository.snapshot.mockResolvedValue({
      summary: { period: '2026-11', frozen: true },
      createdAt: new Date(),
    });
    await expect(service.summary('2026-11')).resolves.toEqual({
      period: '2026-11',
      frozen: true,
    });
    const live = await service.summary('2026-11', true);
    expect(live.frozen).toBe(false);
    expect(repository.periodRows).toHaveBeenCalledWith(
      '2026-11-01',
      '2026-11-30',
    );
    expect(repository.periodRows).toHaveBeenCalledWith(
      '2026-10-01',
      '2026-10-31',
    );
  });

  it('reports each source as complete, partial or disabled for the period', async () => {
    const { service } = setup({
      payments: '2026-11-30',
      stellar_wallets: '2026-11-20',
    });
    const summary = await service.summary('2026-11');
    expect(summary.coverage).toEqual({
      payments: { through: '2026-11-30', status: 'complete' },
      stellar_wallets: { through: '2026-11-20', status: 'partial' },
      web: { through: null, status: 'disabled' },
    });
  });

  it('freezes a closed month once every enabled source has completed it', async () => {
    const { service, repository } = setup({
      payments: '2026-12-01',
      stellar_wallets: '2026-12-01',
    });
    repository.snapshotPeriods.mockResolvedValue(
      new Set(
        Array.from(
          { length: 10 },
          (_, i) => `2026-${String(i + 1).padStart(2, '0')}`,
        ),
      ),
    );
    const frozen = await service.freezeClosed('2026-12-02');
    expect(frozen).toEqual(['2026-11']);
    const [period, summary] = repository.saveSnapshot.mock.calls[0] as [
      string,
      { frozen: boolean; frozenAt: string },
    ];
    expect(period).toBe('2026-11');
    expect(summary.frozen).toBe(true);
    expect(summary.frozenAt).toEqual(expect.any(String));
  });

  it('waits for a source behind, then freezes anyway once the grace is over', async () => {
    const { service, repository } = setup({
      payments: '2026-12-01',
      stellar_wallets: '2026-11-15',
    });
    repository.snapshotPeriods.mockResolvedValue(
      new Set(
        Array.from(
          { length: 10 },
          (_, i) => `2026-${String(i + 1).padStart(2, '0')}`,
        ),
      ),
    );
    await expect(service.freezeClosed('2026-12-02')).resolves.toEqual([]);
    await expect(service.freezeClosed('2026-12-05')).resolves.toEqual([
      '2026-11',
    ]);
  });

  it('refuses a series that is not a real range, or too long', async () => {
    const { service } = setup({});
    await expect(
      service.series('payments', undefined, '2026-02-30', '2026-03-01'),
    ).rejects.toBeInstanceOf(ApiError);
    await expect(
      service.series('payments', undefined, '2026-03-02', '2026-03-01'),
    ).rejects.toBeInstanceOf(ApiError);
    await expect(
      service.series('payments', undefined, '2020-01-01', '2026-03-01'),
    ).rejects.toBeInstanceOf(ApiError);
    await expect(
      service.series('payments', 'created', '2026-03-01', '2026-03-31'),
    ).resolves.toEqual({ source: 'payments', metric: 'created', rows: [] });
  });
});
