import { ValidationPipe, VersioningType } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { rpc } from '@stellar/stellar-sdk';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { CCTP_SUBMIT_RATE_LIMIT } from '@/cctp/cctp.constants';
import { IrisClient } from '@/cctp/iris.client';
import { AllExceptionsFilter } from '@/common/filters/all-exceptions.filter';
import { PrismaService } from '@/prisma/prisma.service';
import { SorobanRpcClient } from '@/stellar/soroban-rpc.client';

/**
 * The guards in front of /v1/cctp, with the Soroban RPC, the bridge's
 * attestation API and the database mocked away. A `400` means a request got
 * past every guard and was refused by validation, so no case needs the
 * network.
 *
 * Every route admits the shared public key: the module keeps no rows, a
 * transfer is read by its public transaction hash, and a submit relays only
 * an envelope whose `submitToken` this service issued for that consumer. A
 * dev key is refused on what would touch mainnet, before anything is asked.
 */
describe('USDC bridge guards (e2e)', () => {
  let app: NestExpressApplication;

  const SECRET = 'topsecret-topsecret-topsecret-topsecret';
  const HASH = 'ab'.repeat(32);
  const SOURCE = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';

  const counters = new Map<string, number>();

  const prismaMock = {
    onModuleInit: jest.fn(),
    onModuleDestroy: jest.fn(),
    $connect: jest.fn(),
    $disconnect: jest.fn(),
    requestLog: { create: jest.fn().mockResolvedValue({ id: 'rl_1' }) },
    $queryRaw: jest.fn((_sql: unknown, key: string) => {
      const next = (counters.get(key) ?? 0) + 1;
      counters.set(key, next);
      return Promise.resolve([{ count: next }]);
    }),
  };

  const rpcMock = {
    passphrase: 'Public Global Stellar Network ; September 2015',
    latestLedger: jest.fn(),
    simulate: jest.fn(),
    send: jest.fn(),
    getTransaction: jest.fn(),
  };
  const irisMock = { feeTerms: jest.fn(), message: jest.fn() };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prismaMock)
      .overrideProvider(SorobanRpcClient)
      .useValue(rpcMock)
      .overrideProvider(IrisClient)
      .useValue(irisMock)
      .compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    app.set('trust proxy', 1);
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    irisMock.message.mockResolvedValue(null);
    rpcMock.getTransaction.mockResolvedValue({
      status: rpc.Api.GetTransactionStatus.NOT_FOUND,
    });
    counters.clear();
  });

  type Route = readonly [method: 'get' | 'post', path: string];
  const ROUTES: Route = ['get', '/v1/cctp/routes'];
  const QUOTE: Route = ['post', '/v1/cctp/quote'];
  const CREATE: Route = ['post', '/v1/cctp/transfers'];
  const SUBMIT: Route = ['post', '/v1/cctp/transfers/submit'];
  const STATUS: Route = ['get', `/v1/cctp/transfers/${HASH}`];
  const ALL = [ROUTES, QUOTE, CREATE, SUBMIT, STATUS];

  const label = ([method, path]: Route) => `${method.toUpperCase()} ${path}`;

  const call = ([method, path]: Route) =>
    method === 'post'
      ? request(app.getHttpServer()).post(path).send({})
      : request(app.getHttpServer()).get(path);

  const tenant = (route: Route, scopes: string, env = 'prod') =>
    call(route)
      .set('x-gateway-secret', SECRET)
      .set('x-consumer-username', 'cosmos_u1')
      .set('x-consumer-env', env)
      .set('x-consumer-permissions', scopes);

  const PUBLIC_KEY = {
    'x-consumer-username': 'cosmos_wallet',
    'x-consumer-role': 'public',
    'x-consumer-env': 'prod',
  };
  const publicKey = (route: Route) =>
    call(route)
      .set('x-gateway-secret', SECRET)
      .set(PUBLIC_KEY)
      .set('x-consumer-permissions', 'swaps:read,swaps:write');

  describe('the gateway gate', () => {
    for (const route of ALL) {
      it(`${label(route)} refuses a request that skipped the gateway (403)`, async () => {
        const res = await call(route).expect(403);
        expect(res.body.code).toBe('gateway_required');
      });
    }
  });

  describe('scopes', () => {
    const wrongScope: [Route, string][] = [
      [ROUTES, 'swaps:write'],
      [QUOTE, 'swaps:write'],
      [CREATE, 'swaps:read'],
      [SUBMIT, 'swaps:read'],
      [STATUS, 'swaps:write'],
    ];
    for (const [route, scope] of wrongScope) {
      it(`${label(route)} refuses a key holding only ${scope} (403)`, async () => {
        const res = await tenant(route, scope).expect(403);
        expect(res.body.code).toBe('insufficient_scope');
      });
    }
  });

  describe('an ordinary key with the scope', () => {
    for (const [route, scope] of [
      [QUOTE, 'swaps:read'],
      [CREATE, 'swaps:write'],
      [SUBMIT, 'swaps:write'],
    ] as [Route, string][]) {
      it(`reaches ${label(route)} (400 from validation)`, async () => {
        const res = await tenant(route, scope).expect(400);
        expect(res.body.code).toBe('validation_failed');
      });
    }

    it('lists the routes on mainnet', async () => {
      const res = await tenant(ROUTES, 'swaps:read').expect(200);
      expect(res.body).toMatchObject({
        network: 'public',
        available: true,
        domain: 27,
        router: 'CBZV3HBP672BV7FF3ZILVT4CNPW3N5V2WTJ2LAGOAYW5R7L2D5SLUDFZ',
      });
      expect(res.body.routes[0]).toMatchObject({ chain: 'eth', domain: 0 });
    });

    it('refuses a route that does not exist before anything is asked', async () => {
      const res = await tenant(CREATE, 'swaps:write')
        .send({
          source: SOURCE,
          to: 'tron',
          recipient: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
          amount: '10',
        })
        .expect(400);
      expect(JSON.stringify(res.body.message)).toMatch(/to must be one of/);
      expect(irisMock.feeTerms).not.toHaveBeenCalled();
      expect(rpcMock.simulate).not.toHaveBeenCalled();
    });

    it('validates routeAfter, the leg that paid a chained route, before anything is asked', async () => {
      const res = await tenant(CREATE, 'swaps:write')
        .send({
          source: SOURCE,
          to: 'base',
          recipient: '0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed',
          amount: '10',
          routeAfter: { kind: 'payment', id: '' },
        })
        .expect(400);
      expect(res.body.code).toBe('validation_failed');
      expect(JSON.stringify(res.body.message)).toMatch(
        /routeAfter\.kind must be one of/,
      );
      expect(JSON.stringify(res.body.message)).toMatch(/routeAfter\.id/);
      expect(irisMock.feeTerms).not.toHaveBeenCalled();
      expect(rpcMock.simulate).not.toHaveBeenCalled();
    });

    it('takes routeLeg on a quote only as a boolean', async () => {
      const res = await tenant(QUOTE, 'swaps:read')
        .send({ to: 'base', amount: '10', routeLeg: 'yes' })
        .expect(400);
      expect(JSON.stringify(res.body.message)).toMatch(
        /routeLeg must be a boolean/,
      );
    });

    it('reads a transfer the ledger has not seen as pending', async () => {
      const res = await tenant(STATUS, 'swaps:read').expect(200);
      expect(res.body).toMatchObject({ hash: HASH, status: 'pending' });
      expect(irisMock.message).toHaveBeenCalledWith(HASH);
    });

    it('refuses a hash that is not a Stellar transaction hash', async () => {
      const res = await tenant(
        ['get', '/v1/cctp/transfers/not-a-hash'],
        'swaps:read',
      ).expect(400);
      expect(res.body.code).toBe('validation_failed');
    });
  });

  describe('a dev (testnet) key', () => {
    it('reads the routes as unavailable, with none listed', async () => {
      const res = await tenant(ROUTES, 'swaps:read', 'dev').expect(200);
      expect(res.body).toMatchObject({ available: false, routes: [] });
    });

    it('is refused a quote, a transfer and a status before anything is asked', async () => {
      const quote = await tenant(QUOTE, 'swaps:read', 'dev')
        .send({ to: 'eth', amount: '10' })
        .expect(400);
      expect(quote.body.code).toBe('network_unsupported');
      expect(quote.body.message).toContain('Stellar mainnet only');

      const create = await tenant(CREATE, 'swaps:write', 'dev')
        .send({
          source: SOURCE,
          to: 'eth',
          recipient: '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed',
          amount: '10',
        })
        .expect(400);
      expect(create.body.code).toBe('network_unsupported');

      const status = await tenant(STATUS, 'swaps:read', 'dev').expect(400);
      expect(status.body.code).toBe('network_unsupported');

      expect(irisMock.feeTerms).not.toHaveBeenCalled();
      expect(irisMock.message).not.toHaveBeenCalled();
      expect(rpcMock.getTransaction).not.toHaveBeenCalled();
    });
  });

  describe('the shared public key', () => {
    for (const route of [QUOTE, CREATE, SUBMIT]) {
      it(`reaches ${label(route)} (400 from validation, not 403)`, async () => {
        const res = await publicKey(route).expect(400);
        expect(res.body.code).toBe('validation_failed');
      });
    }

    for (const route of [ROUTES, STATUS]) {
      it(`reaches ${label(route)}`, async () => {
        await publicKey(route).expect(200);
      });
    }

    it(`is refused ${label(SUBMIT)} without a submitToken, before anything is relayed`, async () => {
      const res = await publicKey(SUBMIT).send({ xdr: 'AAAA' }).expect(400);
      expect(res.body.code).toBe('validation_failed');
      expect(JSON.stringify(res.body.message)).toContain('submitToken');
      expect(rpcMock.send).not.toHaveBeenCalled();
    });
  });

  describe(`the rate limit on ${label(SUBMIT)}`, () => {
    const { limit } = CCTP_SUBMIT_RATE_LIMIT;

    const anonymousSubmit = (address: string) =>
      request(app.getHttpServer())
        .post(SUBMIT[1])
        .set('x-gateway-secret', SECRET)
        .set(PUBLIC_KEY)
        .set('x-consumer-permissions', 'swaps:write')
        .set('x-forwarded-for', address)
        .send({ xdr: 'AAAA', submitToken: 'A'.repeat(43) });

    it('refuses an address past its budget before the envelope is read (429)', async () => {
      for (let i = 0; i < limit; i++) {
        await anonymousSubmit('203.0.113.9').expect(400);
      }
      const refused = await anonymousSubmit('203.0.113.9').expect(429);
      expect(refused.body.code).toBe('rate_limited');
      await anonymousSubmit('198.51.100.9').expect(400);
      expect(rpcMock.send).not.toHaveBeenCalled();
    });
  });
});
