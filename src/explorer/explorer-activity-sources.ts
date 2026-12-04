import { Injectable } from '@nestjs/common';
import type { ExplorerActivity } from '@/explorer/explorer-account';

/**
 * One table's contribution to the explorer's activity feed.
 *
 * The core registers its own tables (`ExplorerCoreActivity`); a native plugin
 * that keeps rows of its own registers one of these from `onModuleInit`,
 * because the core does not know a plugin's tables exist (the same one-way
 * dependency as `AdminExtensions`).
 */
export interface ExplorerActivitySource {
  /** Unique per source, e.g. `swaps` or `p2p-ramps`. */
  readonly key: string;
  /**
   * The newest `limit` events written under this consumer, newest first: rows
   * its own credential created, on any network tier. Never another consumer's
   * row, never a row a keyless caller opened on its behalf, and never a field
   * beyond `ExplorerActivity`.
   */
  recent(consumerId: string, limit: number): Promise<ExplorerActivity[]>;
}

/**
 * The sources of the deployment's enabled modules. Registered during module
 * init; read only while serving a request, by which point every module has
 * initialized.
 */
@Injectable()
export class ExplorerActivitySources {
  private readonly sources = new Map<string, ExplorerActivitySource>();

  register(source: ExplorerActivitySource): void {
    if (this.sources.has(source.key)) {
      throw new Error(
        `Explorer activity source "${source.key}" is registered twice: two ` +
          'modules cannot publish the same table.',
      );
    }
    this.sources.set(source.key, source);
  }

  list(): ExplorerActivitySource[] {
    return [...this.sources.values()];
  }
}
