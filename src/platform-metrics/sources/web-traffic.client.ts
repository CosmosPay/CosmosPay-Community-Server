import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '@/config/configuration';
import { requestUpstreamJson } from '@/common/upstream-http';
import {
  METRICS_HTTP_TIMEOUT_MS,
  WEB_TRAFFIC_API_URL,
  WEB_TRAFFIC_PAGE_SIZE,
} from '@/platform-metrics/platform-metrics.constants';

/** One zone's traffic on one UTC day. */
export interface ZoneDay {
  day: string;
  requests: number;
  pageViews: number;
  uniqueVisitors: number;
  bytes: number;
  threats: number;
}

interface GraphQlAnswer<T> {
  data?: T | null;
  errors?: { message?: unknown }[] | null;
}

interface DailyGroups {
  viewer?: {
    zones?: {
      httpRequests1dGroups?: {
        dimensions?: { date?: unknown };
        sum?: {
          requests?: unknown;
          pageViews?: unknown;
          bytes?: unknown;
          threats?: unknown;
        };
        uniq?: { uniques?: unknown };
      }[];
    }[];
  };
}

interface ZoneSettings {
  viewer?: {
    zones?: {
      settings?: {
        httpRequests1dGroups?: { notOlderThan?: unknown };
      };
    }[];
  };
}

interface VisitGroups {
  viewer?: {
    zones?: { httpRequestsAdaptiveGroups?: { sum?: { visits?: unknown } }[] }[];
  };
}

const DAILY_QUERY = `
  query ($zone: string, $from: Date, $to: Date) {
    viewer {
      zones(filter: { zoneTag: $zone }) {
        httpRequests1dGroups(
          limit: ${WEB_TRAFFIC_PAGE_SIZE}
          filter: { date_geq: $from, date_leq: $to }
          orderBy: [date_ASC]
        ) {
          dimensions { date }
          sum { requests pageViews bytes threats }
          uniq { uniques }
        }
      }
    }
  }`;

const SETTINGS_QUERY = `
  query ($zone: string) {
    viewer {
      zones(filter: { zoneTag: $zone }) {
        settings { httpRequests1dGroups { notOlderThan } }
      }
    }
  }`;

const VISITS_QUERY = `
  query ($zone: string, $day: Date) {
    viewer {
      zones(filter: { zoneTag: $zone }) {
        httpRequestsAdaptiveGroups(
          limit: 1
          filter: { date: $day, requestSource: "eyeball" }
        ) {
          sum { visits }
        }
      }
    }
  }`;

/**
 * Cloudflare's API, read only: a zone's id by its name (REST) and its daily
 * traffic (GraphQL Analytics). The token needs Zone > Analytics > Read, and
 * Zone > Zone > Read for a zone whose id is not configured. Only the platform
 * metrics call it; a client of this service never reads its name.
 */
@Injectable()
export class WebTrafficClient {
  private readonly logger = new Logger(WebTrafficClient.name);

  constructor(private readonly config: ConfigService<AppConfig, true>) {}

  /** The zone's id, or null when the token sees no zone of that name. */
  async zoneId(name: string): Promise<string | null> {
    const answer = await this.request<{ result?: { id?: unknown }[] }>(
      'GET',
      `/zones?name=${encodeURIComponent(name)}`,
    );
    const id = answer.result?.[0]?.id;
    return typeof id === 'string' ? id : null;
  }

  /**
   * How far back the zone's daily analytics reach, in seconds, or null when
   * the API does not say (the caller then assumes the free plan's window).
   */
  async dailyRetentionSeconds(zone: string): Promise<number | null> {
    try {
      const data = await this.graphql<ZoneSettings>(SETTINGS_QUERY, { zone });
      const value = Number(
        data.viewer?.zones?.[0]?.settings?.httpRequests1dGroups?.notOlderThan,
      );
      return Number.isFinite(value) && value > 0 ? value : null;
    } catch {
      return null;
    }
  }

  /** The zone's traffic per day from `from` to `to`. */
  async daily(zone: string, from: string, to: string): Promise<ZoneDay[]> {
    const data = await this.graphql<DailyGroups>(DAILY_QUERY, {
      zone,
      from,
      to,
    });
    return (data.viewer?.zones?.[0]?.httpRequests1dGroups ?? []).flatMap(
      (group) => {
        const day = group.dimensions?.date;
        if (typeof day !== 'string') return [];
        return [
          {
            day,
            requests: count(group.sum?.requests),
            pageViews: count(group.sum?.pageViews),
            uniqueVisitors: count(group.uniq?.uniques),
            bytes: count(group.sum?.bytes),
            threats: count(group.sum?.threats),
          },
        ];
      },
    );
  }

  /**
   * The zone's visits on `day`. Throws when the plan does not expose them for
   * that day (the adaptive dataset keeps less history than the daily one).
   */
  async visits(zone: string, day: string): Promise<number> {
    const data = await this.graphql<VisitGroups>(VISITS_QUERY, { zone, day });
    return count(
      data.viewer?.zones?.[0]?.httpRequestsAdaptiveGroups?.[0]?.sum?.visits,
    );
  }

  private async graphql<T>(
    query: string,
    variables: Record<string, unknown>,
  ): Promise<T> {
    const answer = await this.request<GraphQlAnswer<T>>('POST', '/graphql', {
      query,
      variables,
    });
    if (answer.errors?.length || !answer.data) {
      // The API's own message, logged for the operator: it names a field or a
      // limit, never a visitor.
      const message = answer.errors
        ?.map((e) => (typeof e.message === 'string' ? e.message : ''))
        .filter(Boolean)
        .join('; ');
      throw new Error(`web traffic query refused: ${message || 'no data'}`);
    }
    return answer.data;
  }

  private request<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<T> {
    const { apiToken } = this.config.get('platformMetrics', {
      infer: true,
    }).web;
    return requestUpstreamJson<T>(
      {
        provider: 'Cloudflare',
        service: 'the web traffic analytics',
        keyEnv: 'PLATFORM_METRICS_CLOUDFLARE_API_TOKEN',
        method,
        url: `${WEB_TRAFFIC_API_URL}${path}`,
        headers: { authorization: `Bearer ${apiToken}` },
        body,
        timeoutMs: METRICS_HTTP_TIMEOUT_MS,
      },
      this.logger,
    );
  }
}

function count(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
}
