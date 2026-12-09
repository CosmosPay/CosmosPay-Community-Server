import {
  INestApplication,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { signConsoleMarker } from '@/admin/console-marker';
import { PlatformMetricsSummaryService } from '@/platform-metrics/platform-metrics-summary.service';
import { PrismaService } from '@/prisma/prisma.service';

/**
 * The platform metrics routes are the console's alone: under `/v1/admin`, behind
 * the same guard as the rest of it. An ordinary gateway caller (any API key) is
 * refused before the service is reached; the console reads the summary and the
 * daily series, and each read leaves an audit row.
 */
describe('Platform metrics (e2e)', () => {
  let app: INestApplication;
  const auditRows: Array<Record<string, unknown>> = [];

  const summaryMock = {
    summary: jest.fn().mockResolvedValue({ period: '2026-11', frozen: true }),
    series: jest
      .fn()
      .mockResolvedValue({ source: 'payments', metric: null, rows: [] }),
  };

  const prismaMock: any = {
    onModuleInit: jest.fn(),
    onModuleDestroy: jest.fn(),
    $connect: jest.fn(),
    $disconnect: jest.fn(),
    $transaction: async (arg: any) => {
      if (typeof arg === 'function') return arg(prismaMock);
      return Promise.all(arg);
    },
    requestLog: { create: jest.fn().mockResolvedValue({ id: 'rl_1' }) },
    webhookEndpoint: { findMany: jest.fn().mockResolvedValue([]) },
    adminAuditLog: {
      create: jest.fn(({ data }: any) => {
        auditRows.push(data);
        return Promise.resolve({ id: `audit_${auditRows.length}`, ...data });
      }),
    },
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prismaMock)
      .overrideProvider(PlatformMetricsSummaryService)
      .useValue(summaryMock)
      .compile();

    app = moduleRef.createNestApplication();
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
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
    summaryMock.summary.mockClear();
    summaryMock.series.mockClear();
  });

  const http = () => app.getHttpServer();
  const secret = 'topsecret-topsecret-topsecret-topsecret';

  /** A gateway-authenticated caller: an ordinary API key, not the console. */
  const gateway = (r: request.Test) =>
    r.set('x-gateway-secret', secret).set('x-consumer-username', 'cosmos_u1');

  /** The platform console, acting for a signed-in owner. */
  const asConsole = (r: request.Test) =>
    gateway(r)
      .set('x-cosmos-internal', signConsoleMarker(secret, Date.now()))
      .set('x-cosmos-admin-role', 'owner');

  const summaryPath = '/v1/admin/metrics/summary?period=2026-11';
  const dailyPath =
    '/v1/admin/metrics/daily?source=payments&from=2026-11-01&to=2026-11-30';

  it.each([summaryPath, dailyPath])(
    'refuses an ordinary gateway caller on %s',
    async (path) => {
      await gateway(request(http()).get(path)).expect(403);
      expect(summaryMock.summary).not.toHaveBeenCalled();
      expect(summaryMock.series).not.toHaveBeenCalled();
    },
  );

  it('refuses a caller without the gateway secret', async () => {
    await request(http()).get(summaryPath).expect(403);
    expect(summaryMock.summary).not.toHaveBeenCalled();
  });

  it('serves the console a period summary, and audits the read', async () => {
    const before = auditRows.length;
    const res = await asConsole(request(http()).get(summaryPath)).expect(200);
    expect(res.body).toEqual({ period: '2026-11', frozen: true });
    expect(summaryMock.summary).toHaveBeenCalledWith('2026-11', false);
    expect(auditRows.length).toBe(before + 1);
  });

  it('computes a frozen period live only when asked', async () => {
    await asConsole(request(http()).get(`${summaryPath}&live=true`)).expect(
      200,
    );
    expect(summaryMock.summary).toHaveBeenCalledWith('2026-11', true);
  });

  it('serves the console a daily series', async () => {
    await asConsole(request(http()).get(dailyPath)).expect(200);
    expect(summaryMock.series).toHaveBeenCalledWith(
      'payments',
      undefined,
      '2026-11-01',
      '2026-11-30',
    );
  });

  it('refuses a period that is not a month or a year', async () => {
    await asConsole(
      request(http()).get('/v1/admin/metrics/summary?period=2026-13'),
    ).expect(400);
    expect(summaryMock.summary).not.toHaveBeenCalled();
  });
});
