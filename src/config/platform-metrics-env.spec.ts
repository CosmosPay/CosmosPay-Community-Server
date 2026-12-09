import { Keypair } from '@stellar/stellar-sdk';
import {
  assertPlatformMetricsConfigConsistent,
  parseWebZone,
} from '@/config/platform-metrics-env';

describe('platform metrics env', () => {
  it('accepts valid wallets and zones, and nothing set', () => {
    expect(() =>
      assertPlatformMetricsConfigConsistent({
        PLATFORM_METRICS_STELLAR_WALLETS: `${Keypair.random().publicKey()}, ${Keypair.random().publicKey()}`,
        PLATFORM_METRICS_CLOUDFLARE_ZONES: `cosmospay.lat,cosmosapp.lat:${'a'.repeat(32)}`,
      }),
    ).not.toThrow();
    expect(() => assertPlatformMetricsConfigConsistent({})).not.toThrow();
  });

  it('refuses a wallet that is not an account key, naming only its position', () => {
    const key = Keypair.random().publicKey();
    // Another last character breaks the checksum.
    const typo = key.slice(0, -1) + (key.endsWith('A') ? 'B' : 'A');
    expect(() =>
      assertPlatformMetricsConfigConsistent({
        PLATFORM_METRICS_STELLAR_WALLETS: `${Keypair.random().publicKey()},${typo}`,
      }),
    ).toThrow(/entry 2 is not a Stellar account address/);
    try {
      assertPlatformMetricsConfigConsistent({
        PLATFORM_METRICS_STELLAR_WALLETS: typo,
      });
    } catch (err) {
      expect((err as Error).message).not.toContain(typo);
    }
  });

  it('refuses a malformed zone', () => {
    expect(() =>
      assertPlatformMetricsConfigConsistent({
        PLATFORM_METRICS_CLOUDFLARE_ZONES: 'cosmospay.lat:not-an-id',
      }),
    ).toThrow(/PLATFORM_METRICS_CLOUDFLARE_ZONES entry 1/);
    expect(parseWebZone('CosmosPay.lat')).toEqual({
      name: 'cosmospay.lat',
      id: null,
    });
    expect(parseWebZone('https://cosmospay.lat')).toBeNull();
  });
});
