import { MAX_REPORTED_DIMENSIONS } from '@/platform-metrics/platform-metrics.constants';
import { addDays, dayOf } from '@/platform-metrics/metric-day';
import { PlatformMetricSources } from '@/platform-metrics/platform-metric-sources';
import {
  boundedDimensionPoints,
  firstCompleteAfterPrune,
  firstRetainedDay,
  type DayCountRow,
} from '@/platform-metrics/sources/log-source';
import { EventsMetricSource } from '@/platform-metrics/sources/events.source';
import type { ConfigService } from '@nestjs/config';
import type { AppConfig } from '@/config/configuration';
import type { PrismaService } from '@/prisma/prisma.service';

describe('pruned log sources', () => {
  it('starts at the oldest day the prune has not cut into', () => {
    // 30 days kept on the 8th: the cutoff falls on Nov 8, which is partial.
    expect(firstRetainedDay('2026-12-08', 30)).toBe('2026-11-09');
    // Nothing pruned: the whole year.
    expect(firstRetainedDay('2026-12-08', 0)).toBe('2026-01-01');
    // Never before the platform's start.
    expect(firstRetainedDay('2026-01-05', 30)).toBe('2026-01-01');
  });

  it('keeps the largest reported values by name and sums the rest as other', () => {
    const rows: DayCountRow[] = Array.from(
      { length: MAX_REPORTED_DIMENSIONS + 5 },
      (_, i) => ({
        day: '2026-12-07',
        dimension: `type_${String(i).padStart(3, '0')}`,
        count: BigInt(1000 - i),
      }),
    );
    rows.push({ day: '2026-12-07', dimension: 'drop table; --', count: 9n });
    rows.push({ day: '2026-12-07', dimension: null, count: 5000n });
    const points = boundedDimensionPoints('events', rows);
    const named = points.filter((p) => p.dimension !== 'other');
    expect(named.length).toBeLessThanOrEqual(MAX_REPORTED_DIMENSIONS);
    const total = points.reduce((s, p) => s + Number(p.value), 0);
    const expected = rows.reduce((s, r) => s + Number(r.count), 0);
    expect(total).toBe(expected);
    expect(points.some((p) => p.dimension.includes(' '))).toBe(false);
    expect(points.some((p) => p.dimension === 'unknown')).toBe(true);
  });

  it('proves a day complete by a row that survived from before it', () => {
    // The oldest row is from Nov 3: Nov 4 on is whole.
    expect(
      firstCompleteAfterPrune('2026-11-09', new Date('2026-11-03T23:59:00Z')),
    ).toBe('2026-11-04');
    // Every row past the cutoff survives anyway.
    expect(
      firstCompleteAfterPrune('2026-11-09', new Date('2026-11-20T00:00:00Z')),
    ).toBe('2026-11-09');
    expect(firstCompleteAfterPrune('2026-11-09', null)).toBe('2026-11-09');
  });

  it('skips a day the prune cut into and computes the rest', async () => {
    const today = dayOf(new Date());
    const queries: string[] = [];
    const prisma = {
      $queryRaw: jest.fn((sql: { sql: string; values: unknown[] }) => {
        queries.push(sql.sql);
        if (sql.sql.includes('MIN("createdAt")')) {
          // The prune reached into the day 33 days ago.
          return Promise.resolve([
            { oldest: new Date(`${addDays(today, -33)}T08:00:00Z`) },
          ]);
        }
        return Promise.resolve([]);
      }),
    };
    const config = {
      get: () => ({ activityEventDays: 30 }),
    } as unknown as ConfigService<AppConfig, true>;
    const source = new EventsMetricSource(
      prisma as unknown as PrismaService,
      config,
      new PlatformMetricSources(),
    );
    // The window reaches as far back as a hold may have kept the log.
    expect(source.firstDay(today)).toBe(addDays(today, -36));
    const run = await source.collect(addDays(today, -36), addDays(today, -1));
    expect(run.completedThrough).toBe(addDays(today, -1));
    // The first day after the oldest row's: day -32 on.
    expect(prisma.$queryRaw.mock.calls[1][0].values[0]).toBe(
      addDays(today, -32),
    );
  });
});
