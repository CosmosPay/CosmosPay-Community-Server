import { Injectable, Logger } from '@nestjs/common';
import { requestUpstreamJson, UpstreamNotFound } from '@/common/upstream-http';
import {
  METRICS_HTTP_TIMEOUT_MS,
  PACKAGE_DOWNLOADS_API_URL,
} from '@/platform-metrics/platform-metrics.constants';

/** One day of a package's downloads. */
export interface DailyDownloads {
  day: string;
  downloads: number;
}

interface RangeAnswer {
  downloads?: { day?: unknown; downloads?: unknown }[];
}

/**
 * The npm registry's public downloads API (`/downloads/range/{from}:{to}/{package}`,
 * no key). Only the platform metrics call it.
 */
@Injectable()
export class PackageDownloadsClient {
  private readonly logger = new Logger(PackageDownloadsClient.name);

  /**
   * The package's downloads per day from `from` to `to`, or null when the
   * registry does not know the package (not published yet): no data, not an error.
   */
  async range(
    pkg: string,
    from: string,
    to: string,
  ): Promise<DailyDownloads[] | null> {
    try {
      const answer = await requestUpstreamJson<RangeAnswer>(
        {
          provider: 'npm registry',
          service: 'the package registry',
          keyEnv: 'none',
          method: 'GET',
          url: `${PACKAGE_DOWNLOADS_API_URL}/downloads/range/${from}:${to}/${pkg}`,
          timeoutMs: METRICS_HTTP_TIMEOUT_MS,
        },
        this.logger,
      );
      return (answer.downloads ?? []).flatMap((row) =>
        typeof row.day === 'string' &&
        typeof row.downloads === 'number' &&
        Number.isFinite(row.downloads)
          ? [{ day: row.day, downloads: row.downloads }]
          : [],
      );
    } catch (err) {
      if (err instanceof UpstreamNotFound) return null;
      throw err;
    }
  }
}
