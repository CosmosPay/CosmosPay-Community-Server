import { Injectable } from '@nestjs/common';

/**
 * One figure of one UTC day, before it is written under its source's key. A
 * figure is an aggregate: no address, hash, consumer id or IP is ever a
 * `dimension` or part of one.
 */
export interface MetricPoint {
  /** `YYYY-MM-DD`, UTC. */
  day: string;
  metric: string;
  /** '' when the figure has none; else segments joined by `:` (`public:stellar`). */
  dimension: string;
  /** A count, or an exact decimal amount as a string. */
  value: number | string;
}

/** What one run of a source produced. */
export interface SourceCollection {
  points: MetricPoint[];
  /**
   * The last day the points cover completely. Usually the `to` it was asked
   * for; earlier when a dependency stops before it (a price not stored yet), in
   * which case the next run asks again from there.
   */
  completedThrough: string;
}

/**
 * A daily source of figures that can be computed again for any day still
 * within its reach: this database's own tables, or a third party that keeps a
 * history. Each run asks it for the days since it last completed, plus the last
 * `refreshDays` of those again for data that lands late; the figures replace
 * what was stored for those days (upsert), so a rerun changes nothing.
 *
 * The core registers its own sources (`PlatformMetricsModule`); a native plugin
 * that keeps rows of its own registers one from `onModuleInit`, because the core
 * does not know a plugin's tables exist (the same one-way dependency as
 * `AdminExtensions`).
 */
export interface PlatformMetricSource {
  /** Unique, the `source` column: `payments`, `p2p_ramps`, ... */
  readonly key: string;
  /** Completed days computed again on every run (0: only new days). */
  readonly refreshDays: number;
  /** Why this deployment cannot run it (a missing setting), or null when it can. */
  disabledReason(): string | null;
  /**
   * The first day it can still compute in full, given today: the platform's
   * start day, or later when its history is shorter (a pruned log, an upstream
   * that keeps 30 days). A day before it is never computed, so a partial day
   * never overwrites a complete one.
   */
  firstDay(today: string): string;
  /** Figures for every day from `from` to `to`, both included. */
  collect(from: string, to: string): Promise<SourceCollection>;
}

/**
 * The sources of the deployment's enabled modules. Registered during module
 * init; read only by the metrics job, which first runs once every module has
 * initialized.
 */
@Injectable()
export class PlatformMetricSources {
  private readonly sources = new Map<string, PlatformMetricSource>();

  register(source: PlatformMetricSource): void {
    if (this.sources.has(source.key)) {
      throw new Error(
        `Platform metric source "${source.key}" is registered twice: two ` +
          'modules cannot write the same figures.',
      );
    }
    this.sources.set(source.key, source);
  }

  list(): PlatformMetricSource[] {
    return [...this.sources.values()];
  }
}
