import { createHash } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { Keypair, Transaction, TransactionBuilder } from '@stellar/stellar-sdk';
import {
  WalletAuthHandshakeStatus,
  WalletAuthMethod,
  WalletAuthProvider,
  WalletLoginCodeStatus,
} from '@generated/prisma/client';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import { OidcService } from '@/common/oidc/oidc.service';
import { AppConfig } from '@/config/configuration';
import { WalletKeysService } from '@/gateway-keys/wallet-keys.service';
import { MailerService } from '@/mailer/mailer.service';
import { BackupCipher } from '@/wallet-auth/backup-cipher';
import { PrismaService } from '@/prisma/prisma.service';
import { WalletAuthService } from '@/wallet-auth/wallet-auth.service';
import { WalletAppsService } from '@/wallet-apps/wallet-apps.service';
import {
  finishMessage,
  issueSessionToken,
  recoverySetupMessage,
  sha256Hex,
} from '@/wallet-auth/wallet-auth-core';
import { openJson, sealJson } from '@/common/sealed-box';

/** How the service seals an ID token for the minutes it waits in a row. */
const ID_TOKEN_PURPOSE = 'wallet-auth-id-token';

/*
 * Authentik as the sign-in's identity provider, the ID token it hands the
 * recovery servers, and the two things a RECOVERED account needs from this
 * service: a finish and a backup signed by the key that replaced its master.
 */

const ADDRESS = 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57';
const SIGNED_AT = '2026-01-02T03:04:05Z';
const NOW = Date.parse(SIGNED_AT);
const EMAIL = 'ada@example.com';
const SESSION_SECRET = 'a-server-secret-long-enough-to-be-real';
const TESTNET = 'Test SDF Network ; September 2015';

const OIDC = {
  issuer: 'https://auth.example.com/application/o/wallet/',
  clientId: 'wallet-client',
  clientSecret: 'wallet-client-secret',
  sources: [
    { slug: 'google', name: 'Google' },
    { slug: 'github', name: 'GitHub' },
  ],
};
const DISCOVERY = {
  issuer: OIDC.issuer,
  authorizationEndpoint: 'https://auth.example.com/application/o/authorize/',
  tokenEndpoint: 'https://auth.example.com/application/o/token/',
  jwksUri: 'https://auth.example.com/application/o/wallet/jwks/',
};

const SETTINGS = {
  publicBaseUrl: 'https://api.example.com',
  sessionSecret: SESSION_SECRET,
  google: { clientId: '', clientSecret: '' },
  github: { clientId: '', clientSecret: '' },
  oidc: OIDC,
  returnUrls: [] as string[],
  signersHorizonUrls: {
    testnet: 'https://horizon.example.com',
    public: 'https://horizon-public.example.com',
  },
  signersNetwork: 'testnet' as const,
  sponsor: {
    secret: '',
    networkPassphrase: TESTNET,
    horizonUrl: 'https://horizon.example.com',
  },
  timeoutMs: 1000,
  sweep: { enabled: true, intervalMs: 60_000 },
};

type Mocked = Record<string, jest.Mock>;

function makeService(settings: Partial<typeof SETTINGS> = {}) {
  const prisma = {
    walletAuthHandshake: {
      create: jest.fn(),
      findUnique: jest.fn(),
      updateMany: jest.fn(),
    } as Mocked,
    walletLoginCode: {
      create: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    } as Mocked,
    walletAccount: { findUnique: jest.fn(), upsert: jest.fn() } as Mocked,
    walletBackup: {
      findFirst: jest.fn(),
      update: jest.fn(),
      upsert: jest.fn(),
    } as Mocked,
  };
  const config = {
    get: jest.fn().mockReturnValue({ ...SETTINGS, ...settings }),
  } as unknown as ConfigService<AppConfig, true>;
  const oidc = { verify: jest.fn(), discover: jest.fn() };
  const mailer = {
    configured: true,
    send: jest.fn().mockResolvedValue(undefined),
  };
  const walletKeys = {
    configured: true,
    provision: jest
      .fn()
      .mockResolvedValue({ organizationId: 'org_1', dev: null, prod: null }),
  };
  // Transparent at rest: these tests are about what the service decides, not the seal
  // (backup-cipher.spec.ts). `seal` marks what it stores so a test can tell.
  const backupCipher = {
    seal: jest.fn((box: string, _chain: string, _address: string) => box),
    open: jest.fn(
      (box: string, _chain: string, _address: string): string | null => box,
    ),
  };
  // The Cosmos Pay Wallet's own realm unless a test names an app.
  const walletApps = {
    resolveForSignIn: jest.fn().mockResolvedValue(null),
    returnUrlsOf: jest.fn().mockResolvedValue(null),
    recordUser: jest.fn().mockResolvedValue({ id: 'appuser_1' }),
    issueIdentityToken: jest
      .fn()
      .mockResolvedValue({ identityToken: 'jwt', expiresInSeconds: 3600 }),
  };
  const service = new WalletAuthService(
    prisma as unknown as PrismaService,
    config,
    oidc as unknown as OidcService,
    mailer as unknown as MailerService,
    walletKeys as unknown as WalletKeysService,
    backupCipher as unknown as BackupCipher,
    walletApps as unknown as WalletAppsService,
  );
  return { service, prisma, oidc, walletApps };
}

function answer(body: unknown) {
  return { ok: true, status: 200, json: () => Promise.resolve(body) };
}

const sign = (key: Keypair, message: string) =>
  Buffer.from(key.sign(Buffer.from(message, 'utf8'))).toString('base64');

const session = (method: WalletAuthMethod = WalletAuthMethod.AUTHENTIK) =>
  issueSessionToken(
    { email: EMAIL, name: 'Ada', avatar: null, method },
    SESSION_SECRET,
    NOW,
  );

describe('WalletAuthService — Authentik and the recovery identity', () => {
  const verifier = 'a-verifier-the-device-kept-to-itself-0000000';
  const challenge = createHash('sha256')
    .update(verifier, 'ascii')
    .digest('base64url');

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
    global.fetch = jest
      .fn()
      .mockResolvedValue(answer({ organizationId: 'org_1', keys: {} }));
  });
  afterEach(() => jest.useRealTimers());

  function authorized(
    idToken: string | null,
    emailVerified = true,
    bindingHash: string | null = null,
  ) {
    return {
      state: 'st',
      realm: 'cosmos',
      provider: WalletAuthProvider.AUTHENTIK,
      codeChallenge: challenge,
      status: WalletAuthHandshakeStatus.AUTHORIZED,
      email: EMAIL,
      name: 'Ada',
      avatar: null,
      subject: 'ak-1',
      emailVerified,
      idToken,
      bindingHash,
      expiresAt: new Date(NOW + 60_000),
    };
  }

  it('offers Authentik first when it is configured', async () => {
    const { service } = makeService();
    expect((await service.providers()).providers[0]).toBe('authentik');
  });

  /* A second factor is optional: offered from the wallet's settings, never forced. */
  it('points at the MFA settings page on the issuer origin', async () => {
    const { service } = makeService();
    expect((await service.providers()).mfaSettingsUrl).toBe(
      `${new URL(OIDC.issuer).origin}/if/user/#/settings;{"page":"page-credentials"}`,
    );
  });

  it('does not offer Authentik without an issuer', async () => {
    const { service } = makeService({
      oidc: {
        issuer: '',
        clientId: 'x',
        clientSecret: 'y',
        sources: OIDC.sources,
      },
    });
    expect((await service.providers()).providers).not.toContain('authentik');
    expect((await service.providers()).mfaSettingsUrl).toBeNull();
    // Its sources are reached through it: none without it.
    expect((await service.providers()).sources).toEqual([]);
  });

  it('lists the Authentik sources as buttons of their own', async () => {
    const { service } = makeService();
    expect((await service.providers()).sources).toEqual([
      { id: 'google', name: 'Google' },
      { id: 'github', name: 'GitHub' },
    ]);
  });

  it('starts at a source through its own flow, returning to the authorization request', async () => {
    const { service, prisma, oidc } = makeService();
    oidc.discover.mockResolvedValue(DISCOVERY);
    prisma.walletAuthHandshake.create.mockResolvedValue({});

    const started = await service.startOauth({
      provider: 'authentik',
      source: 'google',
      codeChallenge: 'c'.repeat(43),
      codeChallengeMethod: 'S256',
    });

    const url = new URL(started.authorizationUrl);
    expect(url.origin).toBe('https://auth.example.com');
    expect(url.pathname).toBe('/if/flow/wallet-source-google/');
    // `next` is the same authorization request a plain Authentik sign-in opens,
    // on the issuer's origin, as a path Authentik will follow.
    const next = new URL(url.searchParams.get('next') ?? '', url.origin);
    expect(next.origin + next.pathname).toBe(DISCOVERY.authorizationEndpoint);
    const stored = prisma.walletAuthHandshake.create.mock.calls[0][0].data;
    expect(next.searchParams.get('nonce')).toBe(stored.nonce);
    expect(next.searchParams.get('state')).toBe(started.state);
  });

  it('refuses a source Authentik was not configured with', async () => {
    const { service, oidc } = makeService();
    oidc.discover.mockResolvedValue(DISCOVERY);
    await expect(
      service.startOauth({
        provider: 'authentik',
        source: 'facebook',
        codeChallenge: 'c'.repeat(43),
        codeChallengeMethod: 'S256',
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('opens a sign-in with its own PKCE pair and a nonce, held server-side', async () => {
    const { service, prisma, oidc } = makeService();
    oidc.discover.mockResolvedValue(DISCOVERY);
    prisma.walletAuthHandshake.create.mockResolvedValue({});

    const started = await service.startOauth({
      provider: 'authentik',
      codeChallenge: 'c'.repeat(43),
      codeChallengeMethod: 'S256',
    });

    const stored = prisma.walletAuthHandshake.create.mock.calls[0][0].data;
    const url = new URL(started.authorizationUrl);
    expect(url.origin + url.pathname).toBe(DISCOVERY.authorizationEndpoint);
    expect(url.searchParams.get('nonce')).toBe(stored.nonce);
    expect(url.searchParams.get('scope')).toBe('openid email profile');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    // The provider sees the S256 of the verifier this service keeps — never the
    // verifier itself, and never the DEVICE's challenge.
    expect(url.searchParams.get('code_challenge')).toBe(
      createHash('sha256')
        .update(stored.providerVerifier, 'ascii')
        .digest('base64url'),
    );
    expect(url.searchParams.get('code_challenge')).not.toBe('c'.repeat(43));
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://api.example.com/v1/wallet/auth/oauth/callback/authentik',
    );
  });

  it('reads the identity from the VERIFIED ID token, bound to the handshake nonce', async () => {
    const { service, prisma, oidc } = makeService();
    oidc.discover.mockResolvedValue(DISCOVERY);
    prisma.walletAuthHandshake.findUnique.mockResolvedValue({
      state: 'st',
      realm: 'cosmos',
      provider: WalletAuthProvider.AUTHENTIK,
      status: WalletAuthHandshakeStatus.PENDING,
      providerVerifier: 'pv',
      nonce: 'the-nonce',
      expiresAt: new Date(NOW + 60_000),
    });
    prisma.walletAuthHandshake.updateMany.mockResolvedValue({ count: 1 });
    global.fetch = jest
      .fn()
      .mockResolvedValue(
        answer({ access_token: 'at', id_token: 'the.id.token' }),
      );
    oidc.verify.mockResolvedValue({
      ok: true,
      claims: {
        email: EMAIL,
        name: 'Ada',
        picture: null,
        sub: 'ak-1',
        exp: 0,
        iat: 0,
        iss: OIDC.issuer,
        authTime: 0,
        emailVerified: true,
      },
    });

    expect(
      await service.handleCallback('authentik', { code: 'c', state: 'st' }),
    ).toEqual({ ok: true, reason: 'ok', redirectTo: null });

    const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(url).toBe(DISCOVERY.tokenEndpoint);
    expect(String(init.body)).toContain('code_verifier=pv');
    expect(oidc.verify.mock.calls[0][1]).toMatchObject({
      nonce: 'the-nonce',
      audiences: ['wallet-client'],
      // The max_age the authorization request sent is enforced on auth_time.
      maxAgeSeconds: 300,
    });
    expect(
      prisma.walletAuthHandshake.updateMany.mock.calls[0][0],
    ).toMatchObject({
      where: { state: 'st', status: WalletAuthHandshakeStatus.PENDING },
      data: {
        status: WalletAuthHandshakeStatus.AUTHORIZED,
        email: EMAIL,
        emailVerified: true,
        providerVerifier: null,
        nonce: null,
      },
    });
    // Sealed at rest: a read of the table is not a usable recovery credential.
    const stored = prisma.walletAuthHandshake.updateMany.mock.calls[0][0].data
      .idToken as string;
    expect(stored).not.toContain('the.id.token');
    expect(openJson(stored, SESSION_SECRET, ID_TOKEN_PURPOSE)).toEqual({
      idToken: 'the.id.token',
    });
  });

  /* A native wallet's auth session closes only on the wallet's own URL. */
  it('redirects a finished sign-in to the wallet with the state and nothing else', async () => {
    const { service, prisma, oidc } = makeService({
      returnUrls: ['cosmoswallet://auth/done'],
    });
    oidc.discover.mockResolvedValue(DISCOVERY);
    prisma.walletAuthHandshake.findUnique.mockResolvedValue({
      state: 'st',
      realm: 'cosmos',
      provider: WalletAuthProvider.AUTHENTIK,
      status: WalletAuthHandshakeStatus.PENDING,
      providerVerifier: 'pv',
      nonce: 'the-nonce',
      expiresAt: new Date(NOW + 60_000),
      returnTo: 'cosmoswallet://auth/done',
    });
    prisma.walletAuthHandshake.updateMany.mockResolvedValue({ count: 1 });
    global.fetch = jest
      .fn()
      .mockResolvedValue(
        answer({ access_token: 'at', id_token: 'the.id.token' }),
      );
    oidc.verify.mockResolvedValue({
      ok: true,
      claims: {
        email: EMAIL,
        name: 'Ada',
        picture: null,
        sub: 'ak-1',
        exp: 0,
        iat: 0,
        iss: OIDC.issuer,
        authTime: 0,
        emailVerified: true,
      },
    });

    const outcome = await service.handleCallback('authentik', {
      code: 'c',
      state: 'st',
    });

    expect(outcome).toEqual({
      ok: true,
      reason: 'ok',
      redirectTo: 'cosmoswallet://auth/done?state=st',
    });
    // The identity and the ID token stay on the row, for the verifier to claim.
    expect(outcome.redirectTo).not.toContain(EMAIL);
    expect(outcome.redirectTo).not.toContain('the.id.token');
  });

  /* The emailed link proves whose inbox; the binding proves the wallet claiming is in
     the browser that opened it. It travels only in that browser's redirect. */
  describe('the device binding', () => {
    const RETURN = 'https://wallet.example/signed-in/';
    const linkToken = [
      Buffer.from('{"alg":"RS256"}').toString('base64url'),
      Buffer.from(
        JSON.stringify({ email: EMAIL, cosmos_inbox_proven: true }),
      ).toString('base64url'),
      'signature',
    ].join('.');

    function callback(returnTo: string | null, idToken: string) {
      const { service, prisma, oidc } = makeService({ returnUrls: [RETURN] });
      oidc.discover.mockResolvedValue(DISCOVERY);
      prisma.walletAuthHandshake.findUnique.mockResolvedValue({
        state: 'st',
        realm: 'cosmos',
        provider: WalletAuthProvider.AUTHENTIK,
        status: WalletAuthHandshakeStatus.PENDING,
        providerVerifier: 'pv',
        nonce: 'the-nonce',
        expiresAt: new Date(NOW + 60_000),
        returnTo,
      });
      prisma.walletAuthHandshake.updateMany.mockResolvedValue({ count: 1 });
      global.fetch = jest
        .fn()
        .mockResolvedValue(answer({ access_token: 'at', id_token: idToken }));
      oidc.verify.mockResolvedValue({
        ok: true,
        claims: {
          email: EMAIL,
          name: 'Ada',
          picture: null,
          sub: 'ak-1',
          exp: 0,
          iat: 0,
          iss: OIDC.issuer,
          authTime: 0,
          emailVerified: true,
        },
      });
      return {
        prisma,
        outcome: service.handleCallback('authentik', {
          code: 'c',
          state: 'st',
        }),
      };
    }

    it('sends the browser that finished an emailed sign-in a binding, keeping only its hash', async () => {
      const { prisma, outcome } = callback(RETURN, linkToken);

      const url = new URL((await outcome).redirectTo as string);
      expect(url.search).toBe('?state=st');
      const binding = new URLSearchParams(url.hash.slice(1)).get('binding');
      expect(binding).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const data = prisma.walletAuthHandshake.updateMany.mock.calls[0][0].data;
      expect(data.bindingHash).toBe(sha256Hex(binding as string));
      expect(JSON.stringify(data)).not.toContain(binding);
    });

    it('issues none with no return URL to carry it', async () => {
      const { prisma, outcome } = callback(null, linkToken);

      expect((await outcome).redirectTo).toBeNull();
      expect(
        prisma.walletAuthHandshake.updateMany.mock.calls[0][0].data.bindingHash,
      ).toBeNull();
    });

    it('issues none for a sign-in that is not the emailed link', async () => {
      const { prisma, outcome } = callback(RETURN, 'the.id.token');

      expect((await outcome).redirectTo).toBe(`${RETURN}?state=st`);
      expect(
        prisma.walletAuthHandshake.updateMany.mock.calls[0][0].data.bindingHash,
      ).toBeNull();
    });
  });

  /* Authentik signed for the address but never confirmed it. That is not a
     dead end: the handshake completes, flagged, and the claim sends a code. */
  it('completes the callback for an UNCONFIRMED email, flagged and with no ID token kept', async () => {
    const { service, prisma, oidc } = makeService();
    oidc.discover.mockResolvedValue(DISCOVERY);
    prisma.walletAuthHandshake.findUnique.mockResolvedValue({
      state: 'st',
      realm: 'cosmos',
      provider: WalletAuthProvider.AUTHENTIK,
      status: WalletAuthHandshakeStatus.PENDING,
      providerVerifier: 'pv',
      nonce: 'the-nonce',
      expiresAt: new Date(NOW + 60_000),
    });
    prisma.walletAuthHandshake.updateMany.mockResolvedValue({ count: 1 });
    global.fetch = jest
      .fn()
      .mockResolvedValue(
        answer({ access_token: 'at', id_token: 'the.id.token' }),
      );
    oidc.verify.mockResolvedValue({
      ok: true,
      claims: {
        email: EMAIL,
        name: 'Ada',
        picture: null,
        sub: 'ak-1',
        exp: 0,
        iat: 0,
        iss: OIDC.issuer,
        authTime: 0,
        emailVerified: false,
      },
    });

    expect(
      await service.handleCallback('authentik', { code: 'c', state: 'st' }),
    ).toEqual({ ok: true, reason: 'ok', redirectTo: null });
    expect(oidc.verify.mock.calls[0][1]).toMatchObject({
      allowUnverifiedEmail: true,
    });
    expect(
      prisma.walletAuthHandshake.updateMany.mock.calls[0][0].data,
    ).toMatchObject({
      status: WalletAuthHandshakeStatus.AUTHORIZED,
      emailVerified: false,
      idToken: null,
    });
  });

  it('sends a code for an UNCONFIRMED email even when it has no account', async () => {
    const { service, prisma } = makeService();
    prisma.walletAuthHandshake.findUnique.mockResolvedValue(
      authorized(null, false),
    );
    prisma.walletAuthHandshake.updateMany.mockResolvedValue({ count: 1 });
    prisma.walletAccount.findUnique.mockResolvedValue(null);
    prisma.walletLoginCode.create.mockResolvedValue({});

    const result = await service.claimOauth({
      state: 'st',
      codeVerifier: verifier,
    });

    expect(result).toMatchObject({ status: 'verify_email', email: EMAIL });
    expect(result).not.toHaveProperty('sessionToken');
    expect(prisma.walletLoginCode.create.mock.calls[0][0].data).toMatchObject({
      email: EMAIL,
      via: WalletAuthMethod.AUTHENTIK,
      idToken: null,
    });
  });

  it('holds an UNCONFIRMED email to the inbox cooldown, without burning the handshake', async () => {
    const { service, prisma } = makeService();
    prisma.walletAuthHandshake.findUnique.mockResolvedValue(
      authorized(null, false),
    );
    prisma.walletLoginCode.findFirst.mockResolvedValue({
      sentAt: new Date(NOW - 1000),
    });

    await expect(
      service.claimOauth({ state: 'st', codeVerifier: verifier }),
    ).rejects.toMatchObject({ code: ApiErrorCode.WalletLoginCodeCooldown });
    expect(prisma.walletAuthHandshake.updateMany).not.toHaveBeenCalled();
    expect(prisma.walletLoginCode.create).not.toHaveBeenCalled();
  });

  it('fails the handshake when the ID token does not verify', async () => {
    const { service, prisma, oidc } = makeService();
    oidc.discover.mockResolvedValue(DISCOVERY);
    prisma.walletAuthHandshake.findUnique.mockResolvedValue({
      state: 'st',
      realm: 'cosmos',
      provider: WalletAuthProvider.AUTHENTIK,
      status: WalletAuthHandshakeStatus.PENDING,
      providerVerifier: 'pv',
      nonce: 'the-nonce',
      expiresAt: new Date(NOW + 60_000),
    });
    prisma.walletAuthHandshake.updateMany.mockResolvedValue({ count: 1 });
    global.fetch = jest
      .fn()
      .mockResolvedValue(answer({ access_token: 'at', id_token: 'forged' }));
    oidc.verify.mockResolvedValue({ ok: false, error: 'wrong_nonce' });

    const outcome = await service.handleCallback('authentik', {
      code: 'c',
      state: 'st',
    });

    expect(outcome.ok).toBe(false);
    expect(
      prisma.walletAuthHandshake.updateMany.mock.calls[0][0].data.status,
    ).toBe(WalletAuthHandshakeStatus.FAILED);
  });

  it("never releases the ID token on the provider's word alone", async () => {
    const { service, prisma } = makeService();
    prisma.walletAuthHandshake.findUnique.mockResolvedValue(
      authorized('the.id.token'),
    );
    prisma.walletAuthHandshake.updateMany.mockResolvedValue({ count: 1 });
    prisma.walletAccount.findUnique.mockResolvedValue(null);

    const result = await service.claimOauth({
      state: 'st',
      codeVerifier: verifier,
    });

    expect(result.status).toBe('ready');
    expect(result).not.toHaveProperty('idToken');
  });

  /* A stranger can send someone an authorization link and collect what it
     proves; for a recovery that is a wallet. The inbox is what decides. */
  it('routes a RECOVERY claim through the inbox even for an email with no account', async () => {
    const { service, prisma } = makeService();
    prisma.walletAuthHandshake.findUnique.mockResolvedValue(
      authorized('the.id.token'),
    );
    prisma.walletAuthHandshake.updateMany.mockResolvedValue({ count: 1 });
    prisma.walletAccount.findUnique.mockResolvedValue(null);
    prisma.walletLoginCode.create.mockResolvedValue({});

    const result = await service.claimOauth({
      state: 'st',
      codeVerifier: verifier,
      purpose: 'recovery',
    });

    expect(result.status).toBe('verify_email');
    expect(result).not.toHaveProperty('sessionToken');
    expect(prisma.walletLoginCode.create.mock.calls[0][0].data.idToken).toBe(
      'the.id.token',
    );
  });

  /* Authentik's emailed sign-in link, opened in the browser that asked for it,
     already proved the inbox; the blueprint's mapping says so in the ID token. */
  describe("Authentik's emailed sign-in link", () => {
    const token = (claims: Record<string, unknown>) =>
      [
        Buffer.from('{"alg":"RS256"}').toString('base64url'),
        Buffer.from(JSON.stringify({ email: EMAIL, ...claims })).toString(
          'base64url',
        ),
        'signature',
      ].join('.');
    // As the callback stores it: sealed at rest.
    const sealed = (idToken: string) =>
      sealJson({ idToken }, SESSION_SECRET, ID_TOKEN_PURPOSE);
    const existing = {
      id: 'acc_1',
      backups: [
        {
          chain: 'stellar',
          address: ADDRESS,
          box: 'the-box',
          updatedAt: new Date(NOW),
        },
      ],
    };

    const BINDING = 'the-binding-sent-to-the-browser-that-opened-the-link';

    function claimWith(
      idToken: string,
      account: typeof existing | null,
      purpose?: 'sign-in' | 'recovery',
      emailVerified = true,
      // What the callback issued, and what this claim presents.
      binding: { issued: string | null; presented?: string } = {
        issued: BINDING,
        presented: BINDING,
      },
    ) {
      const { service, prisma } = makeService();
      prisma.walletAuthHandshake.findUnique.mockResolvedValue(
        authorized(
          sealed(idToken),
          emailVerified,
          binding.issued ? sha256Hex(binding.issued) : null,
        ),
      );
      prisma.walletAuthHandshake.updateMany.mockResolvedValue({ count: 1 });
      prisma.walletAccount.findUnique.mockResolvedValue(account);
      prisma.walletLoginCode.create.mockResolvedValue({});
      return {
        prisma,
        result: service.claimOauth({
          state: 'st',
          codeVerifier: verifier,
          purpose,
          binding: binding.presented,
        }),
      };
    }

    it('signs an EXISTING account in with no code, handing over its backups and the ID token', async () => {
      const idToken = token({ cosmos_inbox_proven: true });
      const { prisma, result } = claimWith(idToken, existing);

      expect(await result).toMatchObject({
        status: 'ready',
        account: 'existing',
        backup: { address: ADDRESS, box: 'the-box' },
        idToken,
      });
      expect(prisma.walletLoginCode.create).not.toHaveBeenCalled();
      // Still single-shot: the handshake was burned before anything went out.
      expect(
        prisma.walletAuthHandshake.updateMany.mock.calls[0][0].data,
      ).toMatchObject({
        status: WalletAuthHandshakeStatus.REDEEMED,
        idToken: null,
        bindingHash: null,
      });
    });

    /* The relay this closes: a stranger opens a sign-in, sends someone its URL, and
       they finish it in their own browser. The stranger's wallet holds the handshake
       and its verifier, never the binding — so it gets the code, to an inbox it does
       not read. */
    it.each([
      ['presents none', { issued: BINDING }],
      ['presents another value', { issued: BINDING, presented: 'a-guess' }],
      ['was never sent one', { issued: null, presented: BINDING }],
    ])(
      'sends an existing account the code when the claim %s',
      async (
        _label,
        binding: { issued: string | null; presented?: string },
      ) => {
        const { prisma, result } = claimWith(
          token({ cosmos_inbox_proven: true }),
          existing,
          'sign-in',
          true,
          binding,
        );

        const answered = await result;
        expect(answered.status).toBe('verify_email');
        expect(answered).not.toHaveProperty('sessionToken');
        expect(answered).not.toHaveProperty('idToken');
        expect(prisma.walletLoginCode.create).toHaveBeenCalledTimes(1);
      },
    );

    it('does the same for a recovery, which is what opens the backup with no password', async () => {
      const idToken = token({ cosmos_inbox_proven: true });
      const { prisma, result } = claimWith(idToken, existing, 'recovery');

      expect(await result).toMatchObject({ status: 'ready', idToken });
      expect(prisma.walletLoginCode.create).not.toHaveBeenCalled();
    });

    it.each([
      ['no marker', {}],
      ['false', { cosmos_inbox_proven: false }],
      ['the string "true"', { cosmos_inbox_proven: 'true' }],
      ['1', { cosmos_inbox_proven: 1 }],
    ])(
      'still sends an existing account the code with %s',
      async (_label, claims) => {
        const { prisma, result } = claimWith(token(claims), existing);

        const answered = await result;
        expect(answered.status).toBe('verify_email');
        expect(answered).not.toHaveProperty('sessionToken');
        expect(answered).not.toHaveProperty('idToken');
        expect(prisma.walletLoginCode.create).toHaveBeenCalledTimes(1);
      },
    );

    it('never takes the marker on an email the provider did not confirm', async () => {
      const { prisma, result } = claimWith(
        token({ cosmos_inbox_proven: true }),
        existing,
        'sign-in',
        false,
      );

      expect((await result).status).toBe('verify_email');
      expect(prisma.walletLoginCode.create).toHaveBeenCalledTimes(1);
    });

    it('leaves a NEW account as it was: ready, and no ID token', async () => {
      const { prisma, result } = claimWith(
        token({ cosmos_inbox_proven: true }),
        null,
      );

      const answered = await result;
      expect(answered).toMatchObject({ status: 'ready', account: 'new' });
      expect(answered).not.toHaveProperty('idToken');
      expect(prisma.walletLoginCode.create).not.toHaveBeenCalled();
    });
  });

  it('releases the carried ID token once the code is answered, and clears it from the row', async () => {
    const { service, prisma } = makeService();
    prisma.walletLoginCode.findUnique.mockResolvedValue({
      id: 'code_1',
      realm: 'cosmos',
      email: EMAIL,
      name: 'Ada',
      avatar: null,
      via: WalletAuthMethod.AUTHENTIK,
      codeHash: sha256Hex('048213'),
      attempts: 0,
      status: WalletLoginCodeStatus.PENDING,
      idToken: sealJson(
        { idToken: 'the.id.token' },
        SESSION_SECRET,
        ID_TOKEN_PURPOSE,
      ),
      expiresAt: new Date(NOW + 60_000),
    });
    prisma.walletLoginCode.updateMany.mockResolvedValue({ count: 1 });
    prisma.walletAccount.findUnique.mockResolvedValue(null);

    const result = await service.verifyEmail({
      claimToken: 'tok',
      code: '048213',
    });

    expect(result).toMatchObject({ status: 'ready', idToken: 'the.id.token' });
    expect(
      prisma.walletLoginCode.updateMany.mock.calls[0][0].data.idToken,
    ).toBeNull();
  });

  /* A recovered account's address is its old master key, now at weight 0. */
  it('accepts a finish signed by the key that REPLACED the master', async () => {
    const newKey = Keypair.random();
    const { service, prisma } = makeService();
    prisma.walletAccount.findUnique.mockResolvedValue(null);
    prisma.walletAccount.upsert.mockResolvedValue({ id: 'acc_1' });
    global.fetch = jest.fn().mockImplementation((url: string) =>
      Promise.resolve(
        answer(
          url.includes('/accounts/')
            ? {
                signers: [
                  { key: ADDRESS, weight: 0, type: 'ed25519_public_key' },
                  {
                    key: newKey.publicKey(),
                    weight: 10,
                    type: 'ed25519_public_key',
                  },
                ],
                thresholds: { med_threshold: 10, high_threshold: 10 },
              }
            : { organizationId: 'org_1', keys: {} },
        ),
      ),
    );

    const result = await service.finish(session(), {
      stellarAddress: ADDRESS,
      signedAt: SIGNED_AT,
      signature: sign(newKey, finishMessage(EMAIL, ADDRESS, SIGNED_AT)),
    });

    expect(result.status).toBe('ready');
    expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe(
      `https://horizon.example.com/accounts/${ADDRESS}`,
    );
  });

  /* A re-key lands on ONE ledger: the wallet names it, and only that ledger's
     signer list — read from the operator's Horizon for it — decides. */
  it('reads the signers of the ledger the finish names', async () => {
    const newKey = Keypair.random();
    const { service, prisma } = makeService();
    prisma.walletAccount.findUnique.mockResolvedValue(null);
    prisma.walletAccount.upsert.mockResolvedValue({ id: 'acc_1' });
    global.fetch = jest.fn().mockImplementation((url: string) =>
      Promise.resolve(
        answer(
          url.startsWith('https://horizon-public.example.com/accounts/')
            ? {
                signers: [
                  { key: ADDRESS, weight: 0, type: 'ed25519_public_key' },
                  {
                    key: newKey.publicKey(),
                    weight: 10,
                    type: 'ed25519_public_key',
                  },
                ],
                thresholds: { med_threshold: 10, high_threshold: 10 },
              }
            : url.includes('/accounts/')
              ? { signers: [{ key: ADDRESS, weight: 10 }] }
              : { organizationId: 'org_1', keys: {} },
        ),
      ),
    );
    const body = {
      stellarAddress: ADDRESS,
      signedAt: SIGNED_AT,
      signature: sign(newKey, finishMessage(EMAIL, ADDRESS, SIGNED_AT)),
    };

    // On the default ledger (testnet here) the new key is nobody.
    await expect(service.finish(session(), body)).rejects.toMatchObject({
      code: ApiErrorCode.WalletSignatureInvalid,
    });
    // On the ledger it was re-keyed on, it signs for the account.
    const result = await service.finish(session(), {
      ...body,
      network: 'public',
    });
    expect(result.status).toBe('ready');
  });

  it('refuses a finish signed by a half-weight recovery signer', async () => {
    const server = Keypair.random();
    const { service } = makeService();
    global.fetch = jest.fn().mockResolvedValue(
      answer({
        signers: [
          { key: server.publicKey(), weight: 5, type: 'ed25519_public_key' },
        ],
        thresholds: { med_threshold: 10 },
      }),
    );
    await expect(
      service.finish(session(), {
        stellarAddress: ADDRESS,
        signedAt: SIGNED_AT,
        signature: sign(server, finishMessage(EMAIL, ADDRESS, SIGNED_AT)),
      }),
    ).rejects.toMatchObject({ code: ApiErrorCode.WalletSignatureInvalid });
  });

  describe('sponsorRecoverySetup', () => {
    const owner = Keypair.random();
    const sponsor = Keypair.random();
    const a = Keypair.random().publicKey();
    const b = Keypair.random().publicKey();
    const settings = {
      sponsor: {
        secret: sponsor.secret(),
        networkPassphrase: TESTNET,
        horizonUrl: 'https://horizon.example.com',
      },
    };
    const body = (signers: string[] = [a, b], signer: Keypair = owner) => ({
      stellarAddress: owner.publicKey(),
      signers,
      signedAt: SIGNED_AT,
      signature: sign(
        signer,
        recoverySetupMessage(owner.publicKey(), [a, b], SIGNED_AT),
      ),
    });
    /** Horizon's answer: the master at weight 1, plus `others` co-signers. */
    const horizon = (others = 0) => {
      ledger([
        { key: owner.publicKey(), weight: 1 },
        ...Array.from({ length: others }, () => ({
          key: Keypair.random().publicKey(),
          weight: 1,
        })),
      ]);
    };
    const ledger = (signers: { key: string; weight: number }[]) => {
      global.fetch = jest
        .fn()
        .mockResolvedValue(answer({ sequence: '100', signers }));
    };
    const lastOp = (xdr: string) => {
      const tx = TransactionBuilder.fromXDR(xdr, TESTNET) as Transaction;
      return tx.operations[tx.operations.length - 1] as {
        masterWeight?: number;
        highThreshold?: number;
      };
    };

    it('builds the sponsored envelope, signed by the sponsor and not by the account', async () => {
      horizon();
      const { service } = makeService(settings);
      const built = await service.sponsorRecoverySetup(session(), body());
      const tx = TransactionBuilder.fromXDR(
        built.transaction,
        TESTNET,
      ) as Transaction;
      expect(built.sponsor).toBe(sponsor.publicKey());
      expect(tx.signatures).toHaveLength(1);
      expect(sponsor.verify(tx.hash(), tx.signatures[0].signature)).toBe(true);
      expect(tx.operations.map((o) => o.type)).toEqual([
        'beginSponsoringFutureReserves',
        'setOptions',
        'setOptions',
        'endSponsoringFutureReserves',
        'setOptions',
      ]);
    });

    it('sponsors a first setup only', async () => {
      horizon(2);
      const { service } = makeService(settings);
      await expect(
        service.sponsorRecoverySetup(session(), body()),
      ).rejects.toMatchObject({
        code: ApiErrorCode.WalletRecoverySetupRefused,
      });
    });

    it('refuses a signature over a different pair of signers', async () => {
      horizon();
      const { service } = makeService(settings);
      await expect(
        service.sponsorRecoverySetup(session(), body([b, a])),
      ).rejects.toMatchObject({
        code: ApiErrorCode.WalletSignatureInvalid,
      });
    });

    it('refuses a pair that names the account itself', async () => {
      horizon();
      const { service } = makeService(settings);
      await expect(
        service.sponsorRecoverySetup(session(), body([owner.publicKey(), b])),
      ).rejects.toMatchObject({ code: ApiErrorCode.WalletSignatureInvalid });
    });

    it('raises the master on a never-recovered account', async () => {
      horizon();
      const { service } = makeService(settings);
      const built = await service.sponsorRecoverySetup(session(), body());
      expect(lastOp(built.transaction).masterWeight).toBe(10);
    });

    describe('a recovered account', () => {
      // SEP-30 recovery leaves the master — the key on the lost device — at 0,
      // and a replacement key at the device weight signing for the account.
      const device = Keypair.random();
      const recovered = () =>
        ledger([
          { key: owner.publicKey(), weight: 0 },
          { key: device.publicKey(), weight: 10 },
        ]);

      it('is sponsored on the replacement key’s signature, and the retired master stays at 0', async () => {
        recovered();
        const { service } = makeService(settings);
        const built = await service.sponsorRecoverySetup(
          session(),
          body([a, b], device),
        );
        const last = lastOp(built.transaction);
        // Raising it would hand the account back to the lost device.
        expect(last.masterWeight).toBeUndefined();
        expect(last.highThreshold).toBe(10);
      });

      it('refuses a signature by the retired master', async () => {
        recovered();
        const { service } = makeService(settings);
        await expect(
          service.sponsorRecoverySetup(session(), body()),
        ).rejects.toMatchObject({ code: ApiErrorCode.WalletSignatureInvalid });
      });

      it('refuses a replacement key below the device weight', async () => {
        ledger([
          { key: owner.publicKey(), weight: 0 },
          { key: device.publicKey(), weight: 5 },
        ]);
        const { service } = makeService(settings);
        await expect(
          service.sponsorRecoverySetup(session(), body([a, b], device)),
        ).rejects.toMatchObject({
          code: ApiErrorCode.WalletRecoverySetupRefused,
        });
      });

      it('refuses when recovery is already on', async () => {
        ledger([
          { key: owner.publicKey(), weight: 0 },
          { key: device.publicKey(), weight: 10 },
          { key: a, weight: 5 },
          { key: b, weight: 5 },
        ]);
        const { service } = makeService(settings);
        await expect(
          service.sponsorRecoverySetup(session(), body([a, b], device)),
        ).rejects.toMatchObject({
          code: ApiErrorCode.WalletRecoverySetupRefused,
        });
      });

      it('refuses a recovery signer that is the device key itself', async () => {
        recovered();
        const { service } = makeService(settings);
        await expect(
          service.sponsorRecoverySetup(
            session(),
            body([device.publicKey(), b], device),
          ),
        ).rejects.toMatchObject({ code: ApiErrorCode.WalletSignatureInvalid });
      });
    });

    it('is off without a sponsor key', async () => {
      const { service } = makeService();
      await expect(
        service.sponsorRecoverySetup(session(), body()),
      ).rejects.toBeInstanceOf(ApiError);
    });
  });
});
