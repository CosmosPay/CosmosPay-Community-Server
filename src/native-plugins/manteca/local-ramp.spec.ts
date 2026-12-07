import {
  amountProblem,
  errorCode,
  estimate,
  isRampAddress,
  networkProblem,
  normalizeRampAddress,
  payoutNetworkOf,
  rampStatusOf,
  rampTicker,
  readSynthetic,
  sidePrice,
  toRampView,
  type RampRow,
} from '@/native-plugins/manteca/local-ramp';

const STELLAR = 'GCKFBEIYV2U22IO2BJ4KVJOIP7XPWQGQFKKWXR6DOSJBV7STMAQSMTGG';
const SOLANA = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const EVM = '0x52908400098527886e0f7030069857d2e4169ee7';

const synthetic = (over: Record<string, unknown> = {}) => ({
  id: 'syn_1',
  numberId: '5001',
  externalId: 'ramp_1',
  type: 'RAMP_OPERATION',
  status: 'ACTIVE',
  currentStage: 1,
  details: {
    side: 'BUY',
    asset: 'USDC',
    against: 'ARS',
    assetAmount: '12.3406',
    againstAmount: '15000.00',
    price: '1215.5',
    depositAddress: '0000003100099999999999',
    depositAlias: 'cosmos.ana.ars',
  },
  stages: {
    '1': {
      stageType: 'DEPOSIT',
      address: '0000003100099999999999',
      expireAt: '2026-12-03T16:00:00.000Z',
    },
    '2': { stageType: 'ORDER', side: 'BUY' },
    '3': { stageType: 'WITHDRAW', destination: { network: 'SOLANA' } },
  },
  updatedAt: '2026-12-03T15:00:00.000Z',
  ...over,
});

describe('local ramp rules', () => {
  describe('readSynthetic', () => {
    it('reads the ids, the amounts, the deposit and the stage in progress', () => {
      expect(readSynthetic(synthetic())).toEqual({
        id: 'syn_1',
        numberId: '5001',
        externalId: 'ramp_1',
        type: 'RAMP_OPERATION',
        status: 'ACTIVE',
        currentStageType: 'DEPOSIT',
        depositAddress: '0000003100099999999999',
        depositAlias: 'cosmos.ana.ars',
        depositExpiresAt: new Date('2026-12-03T16:00:00.000Z'),
        assetAmount: '12.3406',
        againstAmount: '15000',
        price: '1215.5',
        errorCodes: [],
        updatedAt: new Date('2026-12-03T15:00:00.000Z'),
      });
    });

    it('reads stages keyed by name, in their order, by position', () => {
      const snapshot = readSynthetic(
        synthetic({
          currentStage: 1,
          details: {},
          stages: {
            deposit: { stageType: 'DEPOSIT', address: '7xDeposit' },
            order: { stageType: 'ORDER' },
          },
        }),
      );
      expect(snapshot.currentStageType).toBe('ORDER');
      expect(snapshot.depositAddress).toBe('7xDeposit');
    });

    it('keeps only the stage error codes, never their text', () => {
      const snapshot = readSynthetic(
        synthetic({
          status: 'CANCELLED',
          stages: {
            '1': { stageType: 'DEPOSIT' },
            '2': {
              stageType: 'WITHDRAW',
              errors: [
                'C3: Account number does not exist',
                { code: 'P2', message: 'x' },
                'not a code at all',
                'C3: again',
              ],
            },
          },
        }),
      );
      expect(snapshot.errorCodes).toEqual(['C3', 'P2']);
    });

    it('reads anything that is not an object as empty', () => {
      const snapshot = readSynthetic('nope');
      expect(snapshot.id).toBeNull();
      expect(snapshot.status).toBeNull();
      expect(snapshot.errorCodes).toEqual([]);
    });
  });

  it('reads a stage error as its code', () => {
    expect(errorCode('C3: Account number does not exist')).toBe('C3');
    expect(errorCode('NO_FUNDS')).toBe('NO_FUNDS');
    expect(errorCode('lower: case')).toBeNull();
    expect(errorCode(null)).toBeNull();
  });

  it('says what a synthetic means for a ramp', () => {
    const at = (over: Record<string, unknown>) =>
      rampStatusOf(readSynthetic(synthetic(over)));
    expect(at({ status: 'COMPLETED' })).toBe('completed');
    expect(at({ status: 'CANCELLED' })).toBe('cancelled');
    expect(at({ status: 'ACTIVE', currentStage: 1 })).toBe('awaiting_deposit');
    expect(at({ status: 'ACTIVE', currentStage: 2 })).toBe('processing');
    expect(at({ status: 'WAITING', currentStage: 3 })).toBe('processing');
    expect(at({ status: 'STARTING', currentStage: undefined })).toBe(
      'awaiting_deposit',
    );
  });

  it('names the partner’s pair', () => {
    expect(rampTicker('USDC', 'ARS')).toBe('USDC_ARS');
  });

  it('says why a network cannot carry a ramp', () => {
    expect(networkProblem('buy', 'USDC', 'SOLANA')).toBeNull();
    expect(networkProblem('buy', 'USDT', 'BASE')).toMatch(
      /USDT is not carried on BASE/,
    );
    expect(networkProblem('buy', 'USDC', 'STELLAR')).toBeNull();
    expect(networkProblem('sell', 'USDC', 'STELLAR')).toMatch(
      /cannot be funded on STELLAR/,
    );
  });

  it('checks and normalizes an address by the network’s own rule', () => {
    expect(isRampAddress('STELLAR', STELLAR)).toBe(true);
    expect(isRampAddress('SOLANA', SOLANA)).toBe(true);
    expect(isRampAddress('POLYGON', EVM)).toBe(true);
    expect(isRampAddress('SOLANA', EVM)).toBe(false);
    expect(isRampAddress('STELLAR', SOLANA)).toBe(false);
    expect(normalizeRampAddress('POLYGON', EVM)).toBe(
      '0x52908400098527886E0F7030069857D2E4169EE7',
    );
  });

  it('picks the payout rail', () => {
    expect(payoutNetworkOf('ARS', undefined)).toBe('BANK_TRANSFER');
    expect(payoutNetworkOf('BRL', undefined)).toBe('PIX');
    expect(payoutNetworkOf('COP', 'BANK_TRANSFER')).toBe('BANK_TRANSFER');
    expect(payoutNetworkOf('ARS', 'PIX')).toBeNull();
  });

  it('refuses a non-positive amount, and local money past two decimals', () => {
    expect(amountProblem('10', 'fiat')).toBeNull();
    expect(amountProblem('10.123456', 'token')).toBeNull();
    expect(amountProblem('0', 'fiat')).toMatch(/greater than zero/);
    expect(amountProblem('10.123', 'fiat')).toMatch(/2 decimals/);
  });

  it('estimates the other side, rounding against the person', () => {
    expect(estimate('buy', 'fiat', '15000', '1215.5')).toEqual({
      fiatAmount: '15000',
      tokenAmount: '12.3406',
    });
    expect(estimate('buy', 'token', '10', '1215.555')).toEqual({
      fiatAmount: '12155.55',
      tokenAmount: '10',
    });
    expect(estimate('sell', 'token', '10', '1180.555')).toEqual({
      fiatAmount: '11805.55',
      tokenAmount: '10',
    });
    expect(estimate('sell', 'fiat', '1000', '3')).toEqual({
      fiatAmount: '1000',
      tokenAmount: '333.333334',
    });
  });

  it('reads the side’s price, the person’s effective one first', () => {
    const record = {
      buy: '1200',
      sell: '1150',
      price: { buy: '1205', sell: '1155' },
      effectivePrice: { buy: '1215.5', sell: '1140' },
    };
    expect(sidePrice(record, 'buy')).toBe('1215.5');
    expect(sidePrice(record, 'sell')).toBe('1140');
    expect(sidePrice({ buy: '1200', sell: '0' }, 'sell')).toBeNull();
    expect(sidePrice({ buy: '1200' }, 'buy')).toBe('1200');
    expect(sidePrice(null, 'buy')).toBeNull();
  });

  describe('toRampView', () => {
    const row: RampRow = {
      id: 'ramp_1',
      consumerId: 'c_1',
      network: 'testnet',
      side: 'sell',
      asset: 'USDC',
      currency: 'ARS',
      cryptoNetwork: 'SOLANA',
      address: null,
      payoutNetwork: 'BANK_TRANSFER',
      payoutHint: '0001',
      amountUnit: 'token',
      amount: '10',
      requestHash: 'h',
      syntheticId: 'syn_1',
      status: 'awaiting_deposit',
      depositAddress: '7xDeposit',
      depositAlias: null,
      depositExpiresAt: null,
      fiatAmount: '11400',
      tokenAmount: '10',
      price: '1140',
      errorCodes: [],
      providerUpdatedAt: null,
      checkedAt: null,
      createdAt: new Date('2026-12-03T15:00:00.000Z'),
      updatedAt: new Date('2026-12-03T15:00:00.000Z'),
    };

    it('shows a sale’s crypto deposit and its payout, never the consumer', () => {
      const view = toRampView(row);
      expect(view.deposit).toEqual({
        kind: 'crypto',
        asset: 'USDC',
        amount: '10',
        address: '7xDeposit',
        alias: null,
        network: 'SOLANA',
        expiresAt: null,
      });
      expect(view.payout).toEqual({
        network: 'BANK_TRANSFER',
        accountHint: '0001',
      });
      expect(JSON.stringify(view)).not.toContain('c_1');
      expect(JSON.stringify(view)).not.toContain('requestHash');
    });

    it('shows a purchase’s local-money deposit, and no deposit once it arrived', () => {
      const buy = {
        ...row,
        side: 'buy',
        address: SOLANA,
        payoutNetwork: null,
        payoutHint: null,
        depositAddress: '0000003100099999999999',
        depositAlias: 'cosmos.ana.ars',
      };
      expect(toRampView(buy).deposit).toMatchObject({
        kind: 'fiat',
        asset: 'ARS',
        amount: '11400',
        network: null,
        alias: 'cosmos.ana.ars',
      });
      expect(toRampView(buy).payout).toBeNull();
      expect(toRampView({ ...buy, status: 'processing' }).deposit).toBeNull();
    });

    it('reads a stored status it does not know as processing', () => {
      expect(toRampView({ ...row, status: 'weird' }).status).toBe('processing');
    });
  });
});
