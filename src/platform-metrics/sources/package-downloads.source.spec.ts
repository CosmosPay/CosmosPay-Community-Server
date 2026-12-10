import { PlatformMetricSources } from '@/platform-metrics/platform-metric-sources';
import { PACKAGE_DOWNLOADS_PACKAGES } from '@/platform-metrics/platform-metrics.constants';
import type { PackageDownloadsClient } from '@/platform-metrics/sources/package-downloads.client';
import {
  PackageDownloadsMetricSource,
  rangesOf,
} from '@/platform-metrics/sources/package-downloads.source';

describe('package downloads', () => {
  it('cuts a backfill into spans the registry answers in one call', () => {
    expect(rangesOf('2026-01-01', '2026-01-05')).toEqual([
      ['2026-01-01', '2026-01-05'],
    ]);
    const spans = rangesOf('2025-01-01', '2026-12-31');
    expect(spans).toHaveLength(2);
    expect(spans[0]).toEqual(['2025-01-01', '2025-12-31']);
    expect(spans[1]).toEqual(['2026-01-01', '2026-12-31']);
  });

  it('stores each package per day and treats an unknown package as no data', async () => {
    const client = {
      range: jest.fn((pkg: string) =>
        Promise.resolve(
          pkg === '@cosmosapp/pay_mcp'
            ? null
            : [
                { day: '2026-12-06', downloads: 12 },
                { day: '2026-12-07', downloads: 0 },
              ],
        ),
      ),
    };
    const source = new PackageDownloadsMetricSource(
      client as unknown as PackageDownloadsClient,
      new PlatformMetricSources(),
    );
    const run = await source.collect('2026-12-06', '2026-12-07');
    expect(client.range).toHaveBeenCalledTimes(
      PACKAGE_DOWNLOADS_PACKAGES.length,
    );
    expect(run.completedThrough).toBe('2026-12-07');
    expect(run.points).toContainEqual({
      day: '2026-12-06',
      metric: 'downloads',
      dimension: '@cosmosapp/pay_sdk',
      value: 12,
    });
    expect(run.points.some((p) => p.dimension === '@cosmosapp/pay_mcp')).toBe(
      false,
    );
  });
});
