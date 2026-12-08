import { CheckoutSessionSweeperService } from '@/checkout-sessions/checkout-session-sweeper.service';
import { AdvisoryLockKey } from '@/common/services/advisory-lock.service';

describe('CheckoutSessionSweeperService', () => {
  it('sweeps on the payment intent observer’s schedule, under its own lock', async () => {
    const sessions = { sweep: jest.fn(() => Promise.resolve()) };
    const config = {
      get: jest.fn(() => ({ enabled: false, intervalMs: 15000 })),
    };
    const locks = {
      runExclusive: jest.fn(
        (_key: AdvisoryLockKey, work: () => Promise<void>) => work(),
      ),
    };
    const sweeper = new CheckoutSessionSweeperService(
      sessions as never,
      config as never,
      locks as never,
    );

    expect(sweeper['schedule']()).toEqual({
      enabled: false,
      intervalMs: 15000,
      description: 'Checkout session sweeper',
    });
    expect(config.get).toHaveBeenCalledWith('observer', { infer: true });
    await sweeper['cycle']();
    expect(locks.runExclusive).toHaveBeenCalledWith(
      AdvisoryLockKey.CheckoutSessionSweeper,
      expect.any(Function),
    );
    expect(sessions.sweep).toHaveBeenCalledTimes(1);
  });
});
