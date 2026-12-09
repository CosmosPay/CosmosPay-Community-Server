import { checkoutPoints } from '@/platform-metrics/sources/checkout.source';

describe('checkout session figures', () => {
  it('counts sessions by network and status, with no amount (the payment intent carries it)', () => {
    const points = checkoutPoints([
      { day: '2026-06-01', network: 'public', status: 'completed', count: 2n },
      { day: '2026-06-01', network: 'public', status: 'expired', count: 1n },
    ]);
    expect(points).toEqual([
      { day: '2026-06-01', metric: 'created', dimension: 'public', value: 2 },
      {
        day: '2026-06-01',
        metric: 'by_status',
        dimension: 'public:completed',
        value: 2,
      },
      { day: '2026-06-01', metric: 'completed', dimension: 'public', value: 2 },
      { day: '2026-06-01', metric: 'created', dimension: 'public', value: 1 },
      {
        day: '2026-06-01',
        metric: 'by_status',
        dimension: 'public:expired',
        value: 1,
      },
    ]);
    expect(points.some((p) => p.metric.endsWith('_usd'))).toBe(false);
  });
});
