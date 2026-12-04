import { ExplorerActivitySources } from '@/explorer/explorer-activity-sources';

describe('ExplorerActivitySources', () => {
  const source = (key: string) => ({
    key,
    recent: () => Promise.resolve([]),
  });

  it('lists what was registered, in order', () => {
    const registry = new ExplorerActivitySources();
    registry.register(source('swaps'));
    registry.register(source('p2p-ramps'));
    expect(registry.list().map((s) => s.key)).toEqual(['swaps', 'p2p-ramps']);
  });

  /* Two modules publishing one table would count every row twice. */
  it('refuses a key registered twice', () => {
    const registry = new ExplorerActivitySources();
    registry.register(source('swaps'));
    expect(() => registry.register(source('swaps'))).toThrow(
      /registered twice/,
    );
  });
});
