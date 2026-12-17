import { ConfigService } from '@nestjs/config';
import { ApiErrorCode } from '@/common/errors/api-error';
import type { AppConfig } from '@/config/configuration';
import {
  appSourceSlug,
  authentikOrigin,
  sourceRedirectUri,
  WalletAppSourcesService,
} from '@/wallet-apps/wallet-app-sources.service';

const APP_ID = 'app_0123456789abcdef01234567';
const SLUG = 'wa-0123456789abcdef01234567-google';
const API = 'https://auth.example.com/api/v3';
const TOKEN = 'ak-api-token';

type Call = { method: string; path: string; body?: Record<string, unknown> };

/**
 * Authentik's API in memory: what exists, by path, and every call made. A path
 * answers 404 until something creates it.
 */
function fakeAuthentik(existing: Record<string, unknown> = {}) {
  const objects: Record<string, unknown> = {
    '/flows/instances/default-source-authentication/': { pk: 'flow-auth' },
    '/flows/instances/default-source-enrollment/': { pk: 'flow-enroll' },
    ...existing,
  };
  const calls: Call[] = [];
  let next = 0;
  const fetchMock = jest.fn((url: string, init: RequestInit) => {
    const path = url.slice(API.length);
    const method = init.method ?? 'GET';
    const body =
      typeof init.body === 'string'
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : undefined;
    calls.push({ method, path, body });
    const reply = (status: number, json?: unknown) =>
      Promise.resolve({
        ok: status < 400,
        status,
        json: () => Promise.resolve(json),
        text: () => Promise.resolve(JSON.stringify(json ?? {})),
      });
    if (method === 'POST') {
      const pk = `pk-${++next}`;
      if (path === '/sources/oauth/') {
        objects[`/sources/oauth/${String(body?.slug)}/`] = { pk };
      }
      if (path === '/flows/instances/') {
        objects[`/flows/instances/${String(body?.slug)}/`] = { pk };
      }
      return reply(201, { pk });
    }
    if (method === 'DELETE') {
      const had = path in objects;
      delete objects[path];
      return reply(had ? 204 : 404);
    }
    if (path.includes('?')) {
      const found = objects[path];
      return reply(200, { results: found ? [found] : [] });
    }
    return path in objects ? reply(200, objects[path]) : reply(404);
  });
  return { fetchMock, calls, objects };
}

function makeService(
  settings: { authentikApiToken?: string; issuer?: string } = {},
) {
  const config = {
    get: jest.fn().mockReturnValue({
      authentikApiToken: settings.authentikApiToken ?? TOKEN,
      oidc: {
        issuer:
          settings.issuer ?? 'https://auth.example.com/application/o/wallet/',
      },
    }),
  } as unknown as ConfigService<AppConfig, true>;
  return new WalletAppSourcesService(config);
}

describe('WalletAppSourcesService', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  describe('naming', () => {
    it('derives a source slug Authentik and the wallet sign-in both accept', () => {
      expect(appSourceSlug(APP_ID, 'google')).toBe(SLUG);
      expect(appSourceSlug(APP_ID, 'github')).toMatch(
        /^[a-z0-9][a-z0-9-]{0,49}$/,
      );
    });

    it('builds the redirect URI from the issuer’s origin', () => {
      const origin = authentikOrigin(
        'https://auth.example.com/application/o/wallet/',
      );
      expect(sourceRedirectUri(origin!, SLUG)).toBe(
        `https://auth.example.com/source/oauth/callback/${SLUG}/`,
      );
      expect(authentikOrigin('')).toBeNull();
    });

    it('has no origin without the API token or the issuer', () => {
      expect(makeService().origin).toBe('https://auth.example.com');
      expect(makeService({ authentikApiToken: '' }).origin).toBeNull();
      expect(makeService({ issuer: '' }).origin).toBeNull();
    });
  });

  describe('save', () => {
    it('creates the source, its stage, its flow and the bindings, signing out first', async () => {
      const { fetchMock, calls } = fakeAuthentik();
      global.fetch = fetchMock as unknown as typeof fetch;

      await expect(
        makeService().save(APP_ID, 'google', {
          clientId: 'gid',
          clientSecret: 'gsecret',
        }),
      ).resolves.toBe(SLUG);

      const posts = calls.filter((c) => c.method === 'POST');
      expect(posts.map((c) => c.path)).toEqual([
        '/sources/oauth/',
        '/stages/identification/',
        '/flows/instances/',
        '/stages/user_logout/',
        '/flows/bindings/',
        '/flows/bindings/',
      ]);
      expect(posts[0].body).toMatchObject({
        slug: SLUG,
        provider_type: 'google',
        consumer_key: 'gid',
        consumer_secret: 'gsecret',
        authentication_flow: 'flow-auth',
        enrollment_flow: 'flow-enroll',
        // Never links to an existing account by email.
        user_matching_mode: 'identifier',
      });
      // A stage with no user fields and the one source: a straight redirect.
      expect(posts[1].body).toMatchObject({
        name: `cosmos-wallet-source-${SLUG}`,
        user_fields: [],
        passwordless_flow: null,
        sources: ['pk-1'],
      });
      expect(posts[2].body).toMatchObject({
        slug: `wallet-source-${SLUG}`,
        designation: 'authentication',
        authentication: 'none',
      });
      // The shared logout stage, bound first: a browser still signed in to
      // Authentik would get the account the person picks linked to its user.
      expect(posts[3].body).toEqual({ name: 'cosmos-wallet-source-logout' });
      expect(posts[4].body).toEqual({
        target: 'pk-3',
        stage: 'pk-4',
        order: 0,
      });
      expect(posts[5].body).toEqual({
        target: 'pk-3',
        stage: 'pk-2',
        order: 10,
      });
      // Every call carries the API token.
      for (const [, init] of fetchMock.mock.calls) {
        expect((init.headers as Record<string, string>).Authorization).toBe(
          `Bearer ${TOKEN}`,
        );
      }
    });

    it('updates the credentials of a source that exists, and repairs the rest', async () => {
      const { fetchMock, calls } = fakeAuthentik({
        [`/sources/oauth/${SLUG}/`]: { pk: 'src-1' },
        [`/stages/identification/?name=cosmos-wallet-source-${SLUG}`]: {
          pk: 'stage-1',
        },
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      await makeService().save(APP_ID, 'google', {
        clientId: 'gid2',
        clientSecret: 'gsecret2',
      });

      expect(calls).toContainEqual({
        method: 'PATCH',
        path: `/sources/oauth/${SLUG}/`,
        body: { consumer_key: 'gid2', consumer_secret: 'gsecret2' },
      });
      expect(
        calls.find((c) => c.path === '/sources/oauth/' && c.method === 'POST'),
      ).toBeUndefined();
      // The flow that was missing is made, and bound to the stage that existed.
      expect(
        calls.find(
          (c) =>
            c.path === '/flows/bindings/' &&
            c.method === 'POST' &&
            c.body?.stage === 'stage-1',
        )?.body,
      ).toMatchObject({ order: 10 });
    });

    it('binds the logout stage to a flow made before it, reusing the shared stage', async () => {
      const { fetchMock, calls } = fakeAuthentik({
        [`/sources/oauth/${SLUG}/`]: { pk: 'src-1' },
        [`/stages/identification/?name=cosmos-wallet-source-${SLUG}`]: {
          pk: 'stage-1',
        },
        [`/flows/instances/wallet-source-${SLUG}/`]: { pk: 'flow-1' },
        '/flows/bindings/?target=flow-1&stage=stage-1': { pk: 'binding-1' },
        '/stages/user_logout/?name=cosmos-wallet-source-logout': {
          pk: 'logout-1',
        },
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      await makeService().save(APP_ID, 'google', {
        clientId: 'gid',
        clientSecret: 'gsecret',
      });

      expect(calls.filter((c) => c.method === 'POST')).toEqual([
        {
          method: 'POST',
          path: '/flows/bindings/',
          body: { target: 'flow-1', stage: 'logout-1', order: 0 },
        },
      ]);
    });

    it('creates nothing when every object and binding exists', async () => {
      const { fetchMock, calls } = fakeAuthentik({
        [`/sources/oauth/${SLUG}/`]: { pk: 'src-1' },
        [`/stages/identification/?name=cosmos-wallet-source-${SLUG}`]: {
          pk: 'stage-1',
        },
        [`/flows/instances/wallet-source-${SLUG}/`]: { pk: 'flow-1' },
        '/flows/bindings/?target=flow-1&stage=stage-1': { pk: 'binding-1' },
        '/stages/user_logout/?name=cosmos-wallet-source-logout': {
          pk: 'logout-1',
        },
        '/flows/bindings/?target=flow-1&stage=logout-1': { pk: 'binding-2' },
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      await makeService().save(APP_ID, 'google', {
        clientId: 'gid',
        clientSecret: 'gsecret',
      });

      expect(calls.filter((c) => c.method === 'POST')).toEqual([]);
    });

    it('answers a gateway error, never the secret, when Authentik refuses', async () => {
      const fetchMock = jest.fn().mockResolvedValue({
        ok: false,
        status: 403,
        text: () => Promise.resolve('{"detail":"forbidden"}'),
      });
      global.fetch = fetchMock;
      const error = await makeService()
        .save(APP_ID, 'google', { clientId: 'gid', clientSecret: 'gsecret' })
        .catch((e: unknown) => e);
      expect(error).toMatchObject({ code: ApiErrorCode.ProviderUnavailable });
      expect(JSON.stringify(error)).not.toContain('gsecret');
    });

    it('is misconfigured without its token, and calls nothing', async () => {
      const fetchMock = jest.fn();
      global.fetch = fetchMock;
      await expect(
        makeService({ authentikApiToken: '' }).save(APP_ID, 'google', {
          clientId: 'gid',
          clientSecret: 'gsecret',
        }),
      ).rejects.toMatchObject({ code: ApiErrorCode.Misconfigured });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('is misconfigured when Authentik lacks the default source flows', async () => {
      const { fetchMock, objects } = fakeAuthentik();
      delete objects['/flows/instances/default-source-enrollment/'];
      global.fetch = fetchMock as unknown as typeof fetch;
      await expect(
        makeService().save(APP_ID, 'google', {
          clientId: 'gid',
          clientSecret: 'gsecret',
        }),
      ).rejects.toMatchObject({ code: ApiErrorCode.Misconfigured });
    });
  });

  describe('remove', () => {
    it('deletes the flow first, then the stage and the source, never the shared logout stage', async () => {
      const { fetchMock, calls } = fakeAuthentik({
        [`/flows/instances/wallet-source-${SLUG}/`]: { pk: 'flow-1' },
        [`/stages/identification/?name=cosmos-wallet-source-${SLUG}`]: {
          pk: 'stage-1',
        },
        '/stages/identification/stage-1/': { pk: 'stage-1' },
        [`/sources/oauth/${SLUG}/`]: { pk: 'src-1' },
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      await makeService().remove(SLUG);

      expect(
        calls.filter((c) => c.method === 'DELETE').map((c) => c.path),
      ).toEqual([
        `/flows/instances/wallet-source-${SLUG}/`,
        '/stages/identification/stage-1/',
        `/sources/oauth/${SLUG}/`,
      ]);
    });

    it('takes what is already gone as done', async () => {
      const { fetchMock } = fakeAuthentik();
      global.fetch = fetchMock as unknown as typeof fetch;
      await expect(makeService().remove(SLUG)).resolves.toBeUndefined();
    });
  });
});
