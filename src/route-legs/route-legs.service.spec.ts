import { USDC_ASSET_CODE, USDC_ISSUER } from '@/cctp/cctp.constants';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import type { GatewayConsumer } from '@/common/interfaces/gateway-consumer.interface';
import {
  PublicRecordTokens,
  recordToken,
  recordTokenKey,
} from '@/common/public-record-token';
import type { ConsumerResolverService } from '@/common/services/consumer-resolver.service';
import type { PrismaService } from '@/prisma/prisma.service';
import { STELLAR_USDT0, type RouteLegRequest } from '@/route-legs/route-legs';
import { RouteLegsService } from '@/route-legs/route-legs.service';

const SECRET = 'spec-gateway-secret-spec-gateway-secret';
const NOW = new Date('2026-12-07T12:00:00.000Z');
const ACCOUNT = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
const DEPOSIT = '0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed';

const prod: GatewayConsumer = {
  username: 'cosmos_u1',
  credentialId: 'cred_1',
  environment: 'prod',
  role: 'user',
  permissions: ['swaps:write'],
  organizationId: 'org_1',
  plan: 'pro',
  planSwapFeeBps: 50,
};
const shared: GatewayConsumer = {
  ...prod,
  username: 'cosmos_public',
  role: 'public',
};

const CCTP_LEG: RouteLegRequest = {
  kind: 'cctp',
  source: ACCOUNT,
  asset: { code: USDC_ASSET_CODE, issuer: USDC_ISSUER },
  amount: '25',
};
const USDT0_LEG: RouteLegRequest = {
  kind: 'usdt0',
  source: ACCOUNT,
  asset: STELLAR_USDT0,
  amount: '10.1234567',
  delivery: { chain: 'arb', recipient: DEPOSIT },
};

/** In-memory tables: the swaps the anchors are read from, and `route_leg` with its unique key. */
function fakePrisma() {
  const swaps: any[] = [
    {
      id: 'swap_1',
      consumerId: 'consumer_1',
      network: 'public',
      status: 'SUCCEEDED',
      destination: ACCOUNT,
      destAsset: USDC_ASSET_CODE,
      destAssetIssuer: USDC_ISSUER,
      destEstimated: '25.5',
      feeAmount: '0.13',
      createdAt: new Date(NOW.getTime() - 60_000),
    },
    {
      id: 'swap_testnet',
      consumerId: 'consumer_1',
      network: 'testnet',
      status: 'SUCCEEDED',
      destination: ACCOUNT,
      destAsset: USDC_ASSET_CODE,
      destAssetIssuer: USDC_ISSUER,
      destEstimated: '25.5',
      feeAmount: '0.13',
      createdAt: new Date(NOW.getTime() - 60_000),
    },
  ];
  const crossChainSwaps: any[] = [
    {
      id: 'xswap_1',
      consumerId: 'consumer_1',
      network: 'public',
      status: 'AWAITING_DEPOSIT',
      originChain: 'arb',
      depositAddress: DEPOSIT,
      depositMemo: null,
      amountIn: '10.123456',
      feeAmount: '0.05',
      expiresAt: new Date(NOW.getTime() + 20 * 60_000),
      createdAt: new Date(NOW.getTime() - 60_000),
    },
  ];
  const legs: any[] = [];
  const matches = (row: any, where: any) =>
    Object.entries(where).every(([k, v]) =>
      v !== null && typeof v === 'object' && 'not' in v
        ? row[k] !== v.not
        : row[k] === v,
    );
  const reads = { swap: 0, crossChainSwap: 0 };
  const prisma = {
    swap: {
      findFirst: jest.fn(async ({ where }: any) => {
        reads.swap += 1;
        return swaps.find((r) => matches(r, where)) ?? null;
      }),
    },
    crossChainSwap: {
      findFirst: jest.fn(async ({ where }: any) => {
        reads.crossChainSwap += 1;
        return crossChainSwaps.find((r) => matches(r, where)) ?? null;
      }),
    },
    routeLeg: {
      create: jest.fn(async ({ data }: any) => {
        if (
          legs.some(
            (r) =>
              r.anchorKind === data.anchorKind &&
              r.anchorId === data.anchorId &&
              r.legKind === data.legKind,
          )
        ) {
          throw Object.assign(new Error('unique'), {
            code: 'P2002',
            meta: { target: ['anchorKind', 'anchorId', 'legKind'] },
          });
        }
        legs.push({ ...data });
        return data;
      }),
      findUnique: jest.fn(
        async ({ where }: any) =>
          legs.find((r) => matches(r, where.anchorKind_anchorId_legKind)) ??
          null,
      ),
      findMany: jest.fn(async ({ where }: any) =>
        legs.filter((r) => matches(r, where)),
      ),
      deleteMany: jest.fn(async ({ where }: any) => {
        const keep = legs.filter((r) => !matches(r, where));
        const count = legs.length - keep.length;
        legs.splice(0, legs.length, ...keep);
        return { count };
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hit = legs.filter((r) => matches(r, where));
        hit.forEach((r) => Object.assign(r, data));
        return { count: hit.length };
      }),
    },
  };
  return {
    prisma: prisma as unknown as PrismaService,
    raw: prisma,
    legs,
    reads,
    swaps,
  };
}

function setup() {
  const { prisma, raw, legs, reads, swaps } = fakePrisma();
  const consumers = { resolveId: jest.fn().mockResolvedValue('consumer_1') };
  const tokens = new PublicRecordTokens({
    get: () => ({ publicConsumer: 'cosmos_public', gatewaySecret: SECRET }),
  } as never);
  const service = new RouteLegsService(
    prisma,
    consumers as unknown as ConsumerResolverService,
    tokens,
  );
  return { service, raw, legs, reads, swaps, consumers };
}

async function rejection(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (err) {
    return err as ApiError;
  }
  throw new Error('expected a rejection');
}

describe('RouteLegsService', () => {
  const after = { kind: 'swap' as const, id: 'swap_1' };

  it('clears a leg that continues the swap, and claims it once', async () => {
    const { service, legs } = setup();
    const waiver = await service.verify(prod, after, CCTP_LEG, NOW);
    expect(waiver).toMatchObject({
      consumerId: 'consumer_1',
      anchorKind: 'swap',
      anchorId: 'swap_1',
      legKind: 'cctp',
      source: ACCOUNT,
    });
    await service.claim(waiver, { sequence: '4101', legRef: 'hash_1' });
    expect(legs).toEqual([
      expect.objectContaining({ sequence: '4101', legRef: 'hash_1' }),
    ]);

    // Another bridge after the same swap: the route already had its free leg.
    const again = await service.verify(prod, after, CCTP_LEG, NOW);
    const err = await rejection(
      service.claim(again, { sequence: '4102', legRef: 'hash_2' }),
    );
    expect(err.code).toBe(ApiErrorCode.RouteLegRefused);
    expect(err.getStatus()).toBe(409);
    expect(legs[0].legRef).toBe('hash_1');
  });

  it('lets a bridge be rebuilt on the same account and sequence: only one can land', async () => {
    const { service, legs } = setup();
    await service.claim(await service.verify(prod, after, CCTP_LEG, NOW), {
      sequence: '4101',
      legRef: 'hash_1',
    });
    await service.claim(await service.verify(prod, after, CCTP_LEG, NOW), {
      sequence: '4101',
      legRef: 'hash_1b',
    });
    expect(legs).toHaveLength(1);
    expect(legs[0].legRef).toBe('hash_1b');
  });

  it('refuses before pricing when another account already continued the swap', async () => {
    const { service } = setup();
    await service.claim(await service.verify(prod, after, CCTP_LEG, NOW), {
      sequence: '4101',
      legRef: 'hash_1',
    });
    const err = await rejection(
      service.verify(prod, after, { ...CCTP_LEG, source: 'GOTHER' }, NOW),
    );
    // The swap credited ACCOUNT, so another source is refused by the rule first.
    expect(err.code).toBe(ApiErrorCode.RouteLegRefused);
  });

  it('answers a swap of another consumer or network as a missing one', async () => {
    const { service, consumers } = setup();
    consumers.resolveId.mockResolvedValueOnce('consumer_2');
    for (const promise of [
      service.verify(prod, after, CCTP_LEG, NOW),
      service.verify(prod, { kind: 'swap', id: 'swap_testnet' }, CCTP_LEG, NOW),
      service.verify(prod, { kind: 'swap', id: 'nope' }, CCTP_LEG, NOW),
    ]) {
      const err = await rejection(promise);
      expect(err.code).toBe(ApiErrorCode.RouteLegRefused);
      expect(err.message).toBe('routeAfter names no swap of this account.');
    }
  });

  it('refuses a kind of anchor the leg does not continue, before reading anything', async () => {
    const { service, reads } = setup();
    const err = await rejection(
      service.verify(
        prod,
        { kind: 'cross-chain-swap', id: 'xswap_1' },
        CCTP_LEG,
        NOW,
      ),
    );
    expect(err.code).toBe(ApiErrorCode.RouteLegRefused);
    expect(reads).toEqual({ swap: 0, crossChainSwap: 0 });
  });

  it('on the shared public key, reads the anchor only with its record token', async () => {
    const { service, reads } = setup();
    for (const recordToken of [undefined, 'wrong']) {
      const err = await rejection(
        service.verify(shared, { ...after, recordToken }, CCTP_LEG, NOW),
      );
      expect(err.message).toBe('routeAfter names no swap of this account.');
    }
    expect(reads.swap).toBe(0);
    const token = recordToken(recordTokenKey(SECRET), 'swap', 'swap_1');
    await expect(
      service.verify(shared, { ...after, recordToken: token }, CCTP_LEG, NOW),
    ).resolves.toMatchObject({ anchorId: 'swap_1' });
  });

  it('passes the rule’s refusal through, as a 400', async () => {
    const { service, swaps } = setup();
    swaps[0].status = 'FAILED';
    const err = await rejection(service.verify(prod, after, CCTP_LEG, NOW));
    expect(err.code).toBe(ApiErrorCode.RouteLegRefused);
    expect(err.getStatus()).toBe(400);
    expect(err.message).toMatch(/not succeeded/);
  });

  describe('a cross-chain swap as the anchor', () => {
    const xafter = { kind: 'cross-chain-swap' as const, id: 'xswap_1' };

    it('clears the bridge paying its deposit, and holds what it delivers to what the swap takes', async () => {
      const { service, legs } = setup();
      const waiver = await service.verify(prod, xafter, USDT0_LEG, NOW);
      expect(waiver.deliversAtMost).toEqual({ amountIn: '10.123456' });

      const err = await rejection(
        service.claim(waiver, {
          sequence: '4101',
          legRef: 'hash_1',
          received: '10.1234561',
        }),
      );
      expect(err.code).toBe(ApiErrorCode.RouteLegRefused);
      expect(err.getStatus()).toBe(400);
      expect(legs).toHaveLength(0);

      await service.claim(waiver, {
        sequence: '4101',
        legRef: 'hash_1',
        received: '10.123456',
      });
      expect(legs).toHaveLength(1);
    });
  });

  it('never rebuilds a cross-chain leg: a second one after the same swap is a 409 before pricing', async () => {
    const { service, swaps } = setup();
    swaps[0].destAsset = STELLAR_USDT0.code;
    swaps[0].destAssetIssuer = STELLAR_USDT0.issuer;
    const leg: RouteLegRequest = {
      kind: 'cross-chain-swap',
      source: null,
      asset: STELLAR_USDT0,
      amount: '10',
    };
    await service.claim(await service.verify(prod, after, leg, NOW), {
      sequence: null,
      legRef: DEPOSIT,
    });
    const err = await rejection(service.verify(prod, after, leg, NOW));
    expect(err.code).toBe(ApiErrorCode.RouteLegRefused);
    expect(err.getStatus()).toBe(409);
  });

  describe('the relay after one swap: the bridge and the last leg are one route', () => {
    const LAST_LEG: RouteLegRequest = {
      kind: 'cross-chain-swap',
      source: null,
      asset: STELLAR_USDT0,
      amount: '10',
    };
    const ELSEWHERE = '0x0000000000000000000000000000000000000001';

    function usdt0Swap() {
      const ctx = setup();
      ctx.swaps[0].destAsset = STELLAR_USDT0.code;
      ctx.swaps[0].destAssetIssuer = STELLAR_USDT0.issuer;
      return ctx;
    }

    it('waives the bridge after the cross-chain leg only when it pays that deposit', async () => {
      const { service, legs } = usdt0Swap();
      await service.claim(await service.verify(prod, after, LAST_LEG, NOW), {
        sequence: null,
        legRef: DEPOSIT,
      });
      const err = await rejection(
        service.verify(
          prod,
          after,
          { ...USDT0_LEG, delivery: { chain: 'arb', recipient: ELSEWHERE } },
          NOW,
        ),
      );
      expect(err.code).toBe(ApiErrorCode.RouteLegRefused);
      expect(err.getStatus()).toBe(409);

      const paysIt = {
        ...USDT0_LEG,
        delivery: {
          chain: 'arb',
          recipient: DEPOSIT.toUpperCase().replace('0X', '0x'),
        },
      };
      await service.claim(await service.verify(prod, after, paysIt, NOW), {
        sequence: '4101',
        legRef: 'hash_1',
      });
      expect(legs.map((r) => r.legKind)).toEqual(['cross-chain-swap', 'usdt0']);
    });

    it('refuses a cross-chain leg after the bridge, also when both were verified first', async () => {
      const { service, legs } = usdt0Swap();
      const lastLeg = await service.verify(prod, after, LAST_LEG, NOW);
      const bridge = await service.verify(
        prod,
        after,
        { ...USDT0_LEG, delivery: { chain: 'arb', recipient: ELSEWHERE } },
        NOW,
      );
      await service.claim(bridge, { sequence: '4101', legRef: 'hash_1' });
      const err = await rejection(
        service.claim(lastLeg, { sequence: null, legRef: DEPOSIT }),
      );
      expect(err.getStatus()).toBe(409);
      expect(legs.map((r) => r.legKind)).toEqual(['usdt0']);
    });

    it('when two legs land at the same moment, the one that checks last steps back', async () => {
      const { service, raw, legs } = usdt0Swap();
      const lastLeg = await service.verify(prod, after, LAST_LEG, NOW);
      // A bridge to elsewhere is claimed between the last leg's check and its
      // insert: the check before the insert saw nothing.
      legs.push({
        anchorKind: 'swap',
        anchorId: 'swap_1',
        legKind: 'usdt0',
        source: ACCOUNT,
        sequence: '4101',
        legRef: 'hash_1',
      });
      raw.routeLeg.findMany.mockResolvedValueOnce([]);
      const err = await rejection(
        service.claim(lastLeg, { sequence: null, legRef: DEPOSIT }),
      );
      expect(err.getStatus()).toBe(409);
      expect(legs.map((r) => r.legKind)).toEqual(['usdt0']);
    });
  });
});
