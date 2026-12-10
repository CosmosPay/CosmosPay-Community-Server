import { metricPricer } from '@/platform-metrics/metric-valuation';
import {
  recordPoints,
  statusGroupPoints,
  type RecordGroupRow,
} from '@/platform-metrics/sources/record-points';

const pricers = { pricerFor: () => metricPricer([], { XLM: 0.25 }) };

const swap = (over: Partial<RecordGroupRow>): RecordGroupRow => ({
  day: '2026-05-01',
  kind: 'dex',
  network: 'public',
  status: 'SUCCEEDED',
  chain: 'stellar',
  asset: 'native',
  issuer: null,
  count: 2n,
  amount: '40',
  ...over,
});

const outcomeOf = (_kind: string, status: string) =>
  status === 'SUCCEEDED' ? ('succeeded' as const) : ('failed' as const);

describe('record figures', () => {
  it('counts every record as an attempt and values only the succeeded ones as completed', () => {
    const points = recordPoints(
      [swap({}), swap({ status: 'FAILED', count: 1n, amount: '400' })],
      outcomeOf,
      pricers,
    );
    const sum = (metric: string) =>
      points
        .filter((p) => p.metric === metric)
        .reduce((s, p) => s + Number(p.value), 0);
    expect(sum('created')).toBe(3);
    expect(sum('completed')).toBe(2);
    expect(sum('attempted_usd')).toBe(110); // (40 + 400) XLM at 0.25
    expect(sum('completed_usd')).toBe(10);
  });

  it('values a second reserve without counting its records twice', () => {
    const points = recordPoints(
      [
        swap({ kind: 'deposit' }),
        swap({ kind: 'deposit', counted: false, amount: '8' }),
      ],
      outcomeOf,
      pricers,
    );
    expect(
      points
        .filter((p) => p.metric === 'created')
        .reduce((s, p) => s + Number(p.value), 0),
    ).toBe(2);
    expect(
      points
        .filter((p) => p.metric === 'attempted_usd')
        .reduce((s, p) => s + Number(p.value), 0),
    ).toBe(12);
  });

  it('reports a status that is not a plain word as other', () => {
    const points = recordPoints(
      [swap({ status: 'weird status!', network: 'testnet' })],
      outcomeOf,
      pricers,
    );
    expect(points.map((p) => p.dimension)).toContain('testnet:dex:other');
    expect(points.some((p) => p.metric.endsWith('_usd'))).toBe(false);
  });

  it("reads a plugin's dollar groups the same way, mainnet only", () => {
    const points = statusGroupPoints([
      {
        day: '2026-05-01',
        network: 'public',
        kind: 'payout',
        status: 'completed',
        count: 1,
        completed: true,
        usd: '123.45',
      },
      {
        day: '2026-05-01',
        network: 'testnet',
        kind: 'payout',
        status: 'failed',
        count: 4,
        completed: false,
        usd: '99',
      },
    ]);
    expect(points).toEqual([
      {
        day: '2026-05-01',
        metric: 'created',
        dimension: 'public:payout',
        value: 1,
      },
      {
        day: '2026-05-01',
        metric: 'by_status',
        dimension: 'public:payout:completed',
        value: 1,
      },
      {
        day: '2026-05-01',
        metric: 'completed',
        dimension: 'public:payout',
        value: 1,
      },
      {
        day: '2026-05-01',
        metric: 'attempted_usd',
        dimension: 'payout',
        value: '123.45',
      },
      {
        day: '2026-05-01',
        metric: 'completed_usd',
        dimension: 'payout',
        value: '123.45',
      },
      {
        day: '2026-05-01',
        metric: 'created',
        dimension: 'testnet:payout',
        value: 4,
      },
      {
        day: '2026-05-01',
        metric: 'by_status',
        dimension: 'testnet:payout:failed',
        value: 4,
      },
    ]);
  });
});
