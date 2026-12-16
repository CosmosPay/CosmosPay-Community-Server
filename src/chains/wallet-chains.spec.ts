import { CHAINS } from '@/chains/chains.constants';
import {
  isWalletChain,
  isWalletChainAddress,
  normalizeWalletAddress,
  WALLET_CHAINS,
  walletChainName,
} from '@/chains/wallet-chains';
import { PAYMENT_NETWORKS } from '@/payment-intents/payment-networks';

describe('WALLET_CHAINS', () => {
  it('is every payment network but Aleo, the four chains first', () => {
    expect(WALLET_CHAINS.slice(0, CHAINS.length)).toEqual(CHAINS);
    expect(WALLET_CHAINS).toEqual(PAYMENT_NETWORKS.filter((n) => n !== 'aleo'));
    expect(WALLET_CHAINS).toHaveLength(35);
    expect(isWalletChain('aleo')).toBe(false);
    expect(isWalletChain('btc')).toBe(true);
    expect(isWalletChain('nope')).toBe(false);
  });

  it('validates and stores addresses as payment links do, the four chains as before', () => {
    const monad = '0x52908400098527886E0F7030069857D2E4169EE7';
    expect(normalizeWalletAddress('monad', monad.toLowerCase())).toBe(monad);
    expect(normalizeWalletAddress('eth', monad.toLowerCase())).toBe(monad);
    expect(
      normalizeWalletAddress(
        'btc',
        'BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4',
      ),
    ).toBe('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4');
    expect(
      isWalletChainAddress('tron', 'TK31Bs4p7BZionueRbSrG5ZTfxPyHCLy3a'),
    ).toBe(true);
    expect(isWalletChainAddress('tron', monad)).toBe(false);
    expect(walletChainName('xrp')).toBe('XRP Ledger');
  });
});
