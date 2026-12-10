import type { ConfigService } from '@nestjs/config';
import type { AdvisoryLockService } from '@/common/services/advisory-lock.service';
import type { AppConfig } from '@/config/configuration';
import { addDays, dayOf } from '@/platform-metrics/metric-day';
import {
  PlatformMetricSources,
  type PlatformMetricSource,
} from '@/platform-metrics/platform-metric-sources';
import type { PlatformMetricsSummaryService } from '@/platform-metrics/platform-metrics-summary.service';
import {
  dueWindow,
  PlatformMetricsJob,
} from '@/platform-metrics/platform-metrics.job';
import type { PlatformMetricsRepository } from '@/platform-metrics/platform-metrics.repository';
import type { StellarWalletFlowsService } from '@/platform-metrics/stellar-flows/stellar-wallet-flows.service';

const daily = (refreshDays: number, first = '2026-01-01') => ({
  refreshDays,
  firstDay: () => first,
});

describe('dueWindow', () => {
  it('backfills from the first day on the first run', () => {
    expect(dueWindow(daily(7), null, '2026-12-08')).toEqual({
      from: '2026-01-01',
      to: '2026-12-07',
    });
  });

  it('computes the refresh window again once a new day is over', () => {
    expect(dueWindow(daily(7), '2026-12-06', '2026-12-08')).toEqual({
      from: '2026-11-30',
      to: '2026-12-07',
    });
    expect(dueWindow(daily(0), '2026-12-06', '2026-12-08')).toEqual({
      from: '2026-12-07',
      to: '2026-12-07',
    });
  });

  it('is not due when yesterday is done, and never reaches before the first day', () => {
    expect(dueWindow(daily(7), '2026-12-07', '2026-12-08')).toBeNull();
    expect(
      dueWindow(daily(3, '2026-12-01'), '2026-11-25', '2026-12-08'),
    ).toEqual({
      from: '2026-12-01',
      to: '2026-12-07',
    });
    // A log kept for one day has no complete day to offer.
    expect(dueWindow(daily(0, '2026-12-08'), null, '2026-12-08')).toBeNull();
  });
});

describe('PlatformMetricsJob', () => {
  const today = dayOf(new Date());
  const yesterday = addDays(today, -1);

  function source(
    key: string,
    collect: PlatformMetricSource['collect'],
  ): PlatformMetricSource {
    return {
      key,
      refreshDays: 0,
      disabledReason: () => null,
      firstDay: () => yesterday,
      collect: jest.fn(collect),
    };
  }

  function setup(leaseClaimed = true) {
    const order: string[] = [];
    const sources = new PlatformMetricSources();
    sources.register(
      source('payments', () => {
        order.push('payments');
        return Promise.resolve({ points: [], completedThrough: yesterday });
      }),
    );
    sources.register(
      source('broken', () => {
        order.push('broken');
        return Promise.reject(new Error('upstream down'));
      }),
    );
    sources.register(
      source('prices', () => {
        order.push('prices');
        return Promise.resolve({
          points: [
            { day: yesterday, metric: 'usd', dimension: 'XLM', value: '0.3' },
          ],
          completedThrough: yesterday,
        });
      }),
    );
    const repository = {
      claimLease: jest.fn().mockResolvedValue(leaseClaimed),
      releaseLease: jest.fn().mockResolvedValue(undefined),
      sourceThrough: jest.fn().mockResolvedValue(null),
      upsert: jest.fn().mockResolvedValue(undefined),
      setSourceThrough: jest.fn().mockResolvedValue(undefined),
    };
    const flows = {
      key: 'stellar_wallets',
      advance: jest.fn().mockResolvedValue({
        wallets: 0,
        scanned: 0,
        pages: 0,
        complete: true,
      }),
    };
    const summaries = { freezeClosed: jest.fn().mockResolvedValue([]) };
    const locks = {
      runExclusive: <T>(_key: number, work: () => Promise<T>) => work(),
    };
    const config = {
      get: () => ({ enabled: true, intervalMs: 60_000 }),
    } as unknown as ConfigService<AppConfig, true>;
    const job = new PlatformMetricsJob(
      config,
      sources,
      repository as unknown as PlatformMetricsRepository,
      flows as unknown as StellarWalletFlowsService,
      summaries as unknown as PlatformMetricsSummaryService,
      locks as unknown as AdvisoryLockService,
    );
    return { job, order, repository, flows, summaries };
  }

  it('runs prices first, keeps going past a failing source, then scans and freezes', async () => {
    const { job, order, repository, summaries } = setup();
    await job.tick();
    expect(order).toEqual(['prices', 'broken', 'payments']);
    expect(repository.setSourceThrough).toHaveBeenCalledWith(
      'prices',
      yesterday,
    );
    expect(repository.setSourceThrough).toHaveBeenCalledWith(
      'payments',
      yesterday,
    );
    expect(repository.setSourceThrough).not.toHaveBeenCalledWith(
      'broken',
      expect.anything(),
    );
    expect(summaries.freezeClosed).toHaveBeenCalledWith(today);
    expect(repository.releaseLease).toHaveBeenCalled();
  });

  it('does nothing while another replica holds the lease', async () => {
    const { job, order, repository } = setup(false);
    await job.tick();
    expect(order).toEqual([]);
    expect(repository.releaseLease).not.toHaveBeenCalled();
  });

  it('scans the wallets only through a day that has its XLM price', async () => {
    const { job, repository, flows } = setup();
    repository.sourceThrough.mockImplementation((key: string) =>
      Promise.resolve(key === 'prices' ? '2026-03-01' : null),
    );
    await job.tick();
    expect(flows.advance).toHaveBeenCalledWith(
      '2026-03-01',
      expect.any(Number),
    );
  });
});
