import type { ConfigService } from '@nestjs/config';
import type { AppConfig } from '@/config/configuration';
import { addDays, dayOf } from '@/platform-metrics/metric-day';
import { PlatformMetricSources } from '@/platform-metrics/platform-metric-sources';
import type { WebTrafficClient } from '@/platform-metrics/sources/web-traffic.client';
import {
  oldestFullDay,
  WebTrafficMetricSource,
  zoneDayPoints,
} from '@/platform-metrics/sources/web-traffic.source';

function configWith(apiToken: string, zones: string[]) {
  return {
    get: () => ({ web: { apiToken, zones } }),
  } as unknown as ConfigService<AppConfig, true>;
}

describe('web traffic', () => {
  it('starts at the oldest day the upstream still holds in full', () => {
    expect(oldestFullDay('2026-12-08', null)).toBe('2026-11-09');
    expect(oldestFullDay('2026-12-08', 86_400 * 365)).toBe('2025-12-09');
  });

  it('keeps five figures per zone and day, within the window', () => {
    const points = zoneDayPoints(
      'cosmospay.lat',
      [
        {
          day: '2026-12-07',
          requests: 10,
          pageViews: 4,
          uniqueVisitors: 3,
          bytes: 1000,
          threats: 1,
        },
        {
          day: '2026-12-09',
          requests: 1,
          pageViews: 1,
          uniqueVisitors: 1,
          bytes: 1,
          threats: 0,
        },
      ],
      '2026-12-01',
      '2026-12-08',
    );
    expect(points.map((p) => p.metric)).toEqual([
      'requests',
      'page_views',
      'unique_visitors',
      'bytes',
      'threats',
    ]);
    expect(points.every((p) => p.dimension === 'cosmospay.lat')).toBe(true);
  });

  it('is off without a token', () => {
    const source = new WebTrafficMetricSource(
      {} as WebTrafficClient,
      configWith('', ['cosmospay.lat']),
      new PlatformMetricSources(),
    );
    expect(source.disabledReason()).toContain('not set');
  });

  it('looks a zone up once, asks only the retained days, and stops visits at the first day not exposed', async () => {
    const yesterday = addDays(dayOf(new Date()), -1);
    const client = {
      zoneId: jest.fn().mockResolvedValue('a'.repeat(32)),
      dailyRetentionSeconds: jest.fn().mockResolvedValue(null),
      daily: jest.fn().mockResolvedValue([
        {
          day: yesterday,
          requests: 5,
          pageViews: 2,
          uniqueVisitors: 2,
          bytes: 10,
          threats: 0,
        },
      ]),
      visits: jest
        .fn()
        .mockResolvedValueOnce(7)
        .mockRejectedValueOnce(new Error('out of range')),
    };
    const source = new WebTrafficMetricSource(
      client as unknown as WebTrafficClient,
      configWith('token', ['cosmospay.lat']),
      new PlatformMetricSources(),
    );
    const run = await source.collect('2026-01-01', yesterday);
    const [, from] = client.daily.mock.calls[0] as [string, string, string];
    // The free plan's window, not the start of the year.
    expect(from > '2026-01-01').toBe(true);
    expect(client.visits).toHaveBeenCalledTimes(2);
    expect(run.points).toContainEqual({
      day: yesterday,
      metric: 'visits',
      dimension: 'cosmospay.lat',
      value: 7,
    });
    await source.collect(yesterday, yesterday);
    expect(client.zoneId).toHaveBeenCalledTimes(1);
  });
});
