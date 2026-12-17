import { createHash } from 'node:crypto';
import { Keypair } from '@stellar/stellar-sdk';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { encodeBase58, toChecksumAddress } from '@/chains/chain-address';
import type { Chain } from '@/chains/chains.constants';
import { eip191Digest } from '@/chains/message-signature';
import {
  utxoAddressesOf,
  utxoMessageDigest,
} from '@/chains/utxo-message-signature';
import { ConfigService } from '@nestjs/config';
import {
  WalletAuthHandshakeStatus,
  WalletAuthMethod,
  WalletAuthProvider,
  WalletLoginCodeStatus,
} from '@generated/prisma/client';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import { AppConfig } from '@/config/configuration';
import { PrismaService } from '@/prisma/prisma.service';
import { OidcService } from '@/common/oidc/oidc.service';
import { WalletKeysService } from '@/gateway-keys/wallet-keys.service';
import { MailerService } from '@/mailer/mailer.service';
import { BackupCipher } from '@/wallet-auth/backup-cipher';
import { WalletAuthService } from '@/wallet-auth/wallet-auth.service';
import { WalletAppsService } from '@/wallet-apps/wallet-apps.service';
import {
  LOGIN_CODE_MAX_ATTEMPTS,
  WALLET_MAX_BACKUPS,
} from '@/wallet-auth/wallet-auth.constants';
import {
  addressesMessage,
  appSessionMessage,
  backupMessage,
  finishMessage,
  issueSessionToken,
  readSessionToken,
  sha256Hex,
} from '@/wallet-auth/wallet-auth-core';

/* The same fixed vectors the core spec uses — signed once with the SDK. */
const ADDRESS = 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57';
const OTHER_ADDRESS =
  'GD6ROJBYLKQMOW3E7N4M2YBPUHMZD7PL65VRHRMO24BOVSBV5H3BQRSL';
const SIGNED_AT = '2026-01-02T03:04:05Z';
const NOW = Date.parse(SIGNED_AT);
const FINISH_SIGNATURE =
  'msWcPRf8GVEgAnlPd44NIhax6lhkH4Yi3GkGQdNLIh87brdw3uA0Ar8CRj/TYO9sJ6pWsNhxhQ3+1Qd+kCKNDA==';
const BACKUP_SIGNATURE =
  'nvwZGuTCgDCT8Aj7iShTY4Ppfj3YupP3pB0Bg7wP8+x5jyc4Wv5yxteN/mhxdbZMnGNE9FtpWTt5sA5NbdMvDA==';
const EMAIL = 'ada@example.com';
const SESSION_SECRET = 'a-server-secret-long-enough-to-be-real';

const BOX = JSON.stringify({
  v: 2,
  salt: Buffer.alloc(16, 1).toString('base64'),
  iv: Buffer.alloc(12, 2).toString('base64'),
  data: Buffer.alloc(64, 3).toString('base64'),
  iter: 600_000,
});

const SETTINGS = {
  publicBaseUrl: 'https://api.example.com',
  sessionSecret: SESSION_SECRET,
  google: { clientId: 'gid', clientSecret: 'gsecret' },
  github: { clientId: '', clientSecret: '' },
  oidc: {
    issuer: '',
    clientId: '',
    clientSecret: '',
    sources: [] as { slug: string; name: string }[],
  },
  returnUrls: [] as string[],
  signersHorizonUrls: {
    testnet: 'https://horizon.example.com',
    public: 'https://horizon-public.example.com',
  },
  signersNetwork: 'testnet' as const,
  sponsor: {
    secret: '',
    networkPassphrase: 'Test SDF Network ; September 2015',
    horizonUrl: 'https://horizon.example.com',
  },
  timeoutMs: 1000,
  sweep: { enabled: true, intervalMs: 60_000 },
};

type Mocked = Record<string, jest.Mock>;

function makePrisma() {
  const prisma = {
    // An array of queries, as the service passes them: run in order.
    $transaction: jest.fn((queries: Promise<unknown>[]) =>
      Promise.all(queries),
    ),
    walletAuthHandshake: {
      create: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    } as Mocked,
    walletLoginCode: {
      create: jest.fn(),
      // Nothing sent today unless a test says otherwise.
      count: jest.fn().mockResolvedValue(0),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    } as Mocked,
    walletAccount: {
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
      upsert: jest.fn(),
    } as Mocked,
    walletBackup: {
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn(),
      upsert: jest.fn(),
    } as Mocked,
    walletAccountAddress: {
      upsert: jest.fn((args: unknown) => Promise.resolve(args)),
    } as Mocked,
  };
  return prisma;
}

function makeService(
  settings: Partial<typeof SETTINGS> = {},
  { mailConfigured = true } = {},
) {
  const prisma = makePrisma();
  const config = {
    get: jest.fn().mockReturnValue({ ...SETTINGS, ...settings }),
  } as unknown as ConfigService<AppConfig, true>;
  const oidc = { verify: jest.fn(), discover: jest.fn() };
  const mailer = {
    configured: mailConfigured,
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
    brandOf: jest.fn().mockResolvedValue(null),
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
  return {
    service,
    prisma,
    oidc,
    mailer,
    walletKeys,
    backupCipher,
    walletApps,
  };
}

/** Outbound HTTP always answers, unless a test says otherwise. */
function stubFetch(body: unknown = {}) {
  const fetchMock = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: () => Promise.resolve(body),
  });
  global.fetch = fetchMock;
  return fetchMock;
}

describe('WalletAuthService', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
    stubFetch();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('providers', () => {
    it('reports only the providers this deployment has credentials for', async () => {
      const { service } = makeService();
      expect(await service.providers()).toEqual({
        providers: ['google'],
        sources: [],
        email: true,
        mfaSettingsUrl: null,
      });
    });

    it('reports no email door when nothing can deliver the code', async () => {
      const { service } = makeService({}, { mailConfigured: false });
      expect((await service.providers()).email).toBe(false);
    });
  });

  describe('startOauth', () => {
    it('refuses a provider this deployment has no credentials for', async () => {
      const { service } = makeService();
      await expect(
        service.startOauth({
          provider: 'github',
          codeChallenge: 'x'.repeat(43),
          codeChallengeMethod: 'S256',
        }),
      ).rejects.toMatchObject({ code: ApiErrorCode.WalletProviderUnavailable });
    });

    it('refuses an unknown provider outright', async () => {
      const { service } = makeService();
      await expect(
        service.startOauth({
          provider: 'myspace',
          codeChallenge: 'x'.repeat(43),
          codeChallengeMethod: 'S256',
        }),
      ).rejects.toBeInstanceOf(ApiError);
    });

    it('stores the challenge and builds a URL carrying the state', async () => {
      const { service, prisma } = makeService();
      prisma.walletAuthHandshake.create.mockResolvedValue({});

      const started = await service.startOauth({
        provider: 'google',
        codeChallenge: 'c'.repeat(43),
        codeChallengeMethod: 'S256',
      });

      const stored = prisma.walletAuthHandshake.create.mock.calls[0][0].data;
      expect(stored.codeChallenge).toBe('c'.repeat(43));
      expect(stored.provider).toBe(WalletAuthProvider.GOOGLE);
      const url = new URL(started.authorizationUrl);
      expect(url.searchParams.get('state')).toBe(started.state);
      expect(url.searchParams.get('redirect_uri')).toBe(
        'https://api.example.com/v1/wallet/auth/oauth/callback/google',
      );
    });

    it('stores an allowlisted returnTo on the handshake', async () => {
      const { service, prisma } = makeService({
        returnUrls: ['cosmoswallet://auth/done', 'http://127.0.0.1/auth/done'],
      });
      prisma.walletAuthHandshake.create.mockResolvedValue({});

      await service.startOauth({
        provider: 'google',
        codeChallenge: 'c'.repeat(43),
        codeChallengeMethod: 'S256',
        returnTo: 'http://127.0.0.1:53682/auth/done',
      });

      expect(
        prisma.walletAuthHandshake.create.mock.calls[0][0].data.returnTo,
      ).toBe('http://127.0.0.1:53682/auth/done');
    });

    /* The callback redirects to it, so anything unlisted is an open redirect. */
    it('refuses a returnTo the deployment does not list, before writing anything', async () => {
      const { service, prisma } = makeService({
        returnUrls: ['cosmoswallet://auth/done'],
      });

      await expect(
        service.startOauth({
          provider: 'google',
          codeChallenge: 'c'.repeat(43),
          codeChallengeMethod: 'S256',
          returnTo: 'https://evil.example.com/auth/done',
        }),
      ).rejects.toMatchObject({ code: ApiErrorCode.WalletReturnUrlNotAllowed });
      expect(prisma.walletAuthHandshake.create).not.toHaveBeenCalled();
    });

    it('stores no returnTo when none was asked for', async () => {
      const { service, prisma } = makeService();
      prisma.walletAuthHandshake.create.mockResolvedValue({});

      await service.startOauth({
        provider: 'google',
        codeChallenge: 'c'.repeat(43),
        codeChallengeMethod: 'S256',
      });

      expect(
        prisma.walletAuthHandshake.create.mock.calls[0][0].data.returnTo,
      ).toBeNull();
    });
  });

  describe('handleCallback with a returnTo', () => {
    const pending = (returnTo: string | null) => ({
      state: 'st',
      realm: 'cosmos',
      provider: WalletAuthProvider.GOOGLE,
      status: WalletAuthHandshakeStatus.PENDING,
      expiresAt: new Date(NOW + 60_000),
      returnTo,
    });

    it('sends a refusal back to the wallet with the state and reason', async () => {
      const { service, prisma } = makeService({
        returnUrls: ['cosmoswallet://auth/done'],
      });
      prisma.walletAuthHandshake.findUnique.mockResolvedValue(
        pending('cosmoswallet://auth/done'),
      );
      prisma.walletAuthHandshake.updateMany.mockResolvedValue({ count: 1 });

      expect(
        await service.handleCallback('google', {
          state: 'st',
          error: 'access_denied',
        }),
      ).toEqual({
        ok: false,
        reason: 'denied',
        redirectTo: 'cosmoswallet://auth/done?state=st&error=denied',
      });
    });

    it('sends an already-answered handshake back as expired', async () => {
      const { service, prisma } = makeService({
        returnUrls: ['cosmoswallet://auth/done'],
      });
      prisma.walletAuthHandshake.findUnique.mockResolvedValue({
        ...pending('cosmoswallet://auth/done'),
        status: WalletAuthHandshakeStatus.AUTHORIZED,
      });

      expect(
        (await service.handleCallback('google', { state: 'st', code: 'c' }))
          .redirectTo,
      ).toBe('cosmoswallet://auth/done?state=st&error=expired');
    });

    /* Removing an entry must stop redirects now, not when handshakes expire. */
    it('renders the page when the return URL was delisted since the handshake opened', async () => {
      const { service, prisma } = makeService({ returnUrls: [] });
      prisma.walletAuthHandshake.findUnique.mockResolvedValue(
        pending('cosmoswallet://auth/done'),
      );
      prisma.walletAuthHandshake.updateMany.mockResolvedValue({ count: 1 });

      expect(
        await service.handleCallback('google', {
          state: 'st',
          error: 'access_denied',
        }),
      ).toEqual({ ok: false, reason: 'denied', redirectTo: null });
    });

    it('never redirects for a handshake of another provider', async () => {
      const { service, prisma } = makeService({
        returnUrls: ['cosmoswallet://auth/done'],
      });
      prisma.walletAuthHandshake.findUnique.mockResolvedValue(
        pending('cosmoswallet://auth/done'),
      );

      expect(
        await service.handleCallback('github', { state: 'st', code: 'c' }),
      ).toEqual({ ok: false, reason: 'expired', redirectTo: null });
    });
  });

  describe('pollStatus', () => {
    it('never returns the identity, even once it is known', async () => {
      const { service, prisma } = makeService();
      prisma.walletAuthHandshake.findUnique.mockResolvedValue({
        status: WalletAuthHandshakeStatus.AUTHORIZED,
        failure: null,
        expiresAt: new Date(NOW + 60_000),
      });
      const status = await service.pollStatus('st');
      expect(status).toEqual({ status: 'authorized' });
    });

    it('says a binding waits for the wallet, never what it is', async () => {
      const { service, prisma } = makeService();
      prisma.walletAuthHandshake.findUnique.mockResolvedValue({
        status: WalletAuthHandshakeStatus.AUTHORIZED,
        failure: null,
        expiresAt: new Date(NOW + 60_000),
        bindingHash: 'f'.repeat(64),
      });
      expect(await service.pollStatus('st')).toEqual({
        status: 'authorized',
        bound: true,
      });
    });

    it('reports a handshake past its deadline as expired', async () => {
      const { service, prisma } = makeService();
      prisma.walletAuthHandshake.findUnique.mockResolvedValue({
        status: WalletAuthHandshakeStatus.PENDING,
        failure: null,
        expiresAt: new Date(NOW - 1),
      });
      expect(await service.pollStatus('st')).toEqual({ status: 'expired' });
    });

    it('reports an unknown state as expired, not as missing', async () => {
      const { service, prisma } = makeService();
      prisma.walletAuthHandshake.findUnique.mockResolvedValue(null);
      expect(await service.pollStatus('st')).toEqual({ status: 'expired' });
    });
  });

  describe('signInApp', () => {
    const BRAND = {
      name: 'Acme',
      logoUrl: 'https://acme.example/logo.png',
    };

    it('names the app of a pending handshake, by its realm', async () => {
      const { service, prisma, walletApps } = makeService();
      prisma.walletAuthHandshake.findUnique.mockResolvedValue({
        realm: 'app_0123456789abcdef01234567',
        status: WalletAuthHandshakeStatus.PENDING,
        expiresAt: new Date(NOW + 60_000),
      });
      walletApps.brandOf.mockResolvedValue(BRAND);
      expect(await service.signInApp('st')).toEqual({ app: BRAND });
      expect(walletApps.brandOf).toHaveBeenCalledWith(
        'app_0123456789abcdef01234567',
      );
      expect(prisma.walletAuthHandshake.findUnique).toHaveBeenCalledWith({
        where: { state: 'st' },
        select: { realm: true, status: true, expiresAt: true },
      });
    });

    it('names no app for the Cosmos Pay Wallet’s own sign-in', async () => {
      const { service, prisma } = makeService();
      prisma.walletAuthHandshake.findUnique.mockResolvedValue({
        realm: 'cosmos',
        status: WalletAuthHandshakeStatus.PENDING,
        expiresAt: new Date(NOW + 60_000),
      });
      expect(await service.signInApp('st')).toEqual({ app: null });
    });

    it('names no app for an unknown, expired or finished handshake', async () => {
      const { service, prisma, walletApps } = makeService();
      walletApps.brandOf.mockResolvedValue(BRAND);
      prisma.walletAuthHandshake.findUnique.mockResolvedValue(null);
      expect(await service.signInApp('st')).toEqual({ app: null });
      prisma.walletAuthHandshake.findUnique.mockResolvedValue({
        realm: 'app_0123456789abcdef01234567',
        status: WalletAuthHandshakeStatus.PENDING,
        expiresAt: new Date(NOW - 1),
      });
      expect(await service.signInApp('st')).toEqual({ app: null });
      prisma.walletAuthHandshake.findUnique.mockResolvedValue({
        realm: 'app_0123456789abcdef01234567',
        status: WalletAuthHandshakeStatus.AUTHORIZED,
        expiresAt: new Date(NOW + 60_000),
      });
      expect(await service.signInApp('st')).toEqual({ app: null });
      expect(walletApps.brandOf).not.toHaveBeenCalled();
    });
  });

  describe('claimOauth', () => {
    const verifier = 'a-verifier-the-device-kept-to-itself-0000000';
    const challenge = createHash('sha256')
      .update(verifier, 'ascii')
      .digest('base64url');

    function authorizedHandshake() {
      return {
        state: 'st',
        realm: 'cosmos',
        provider: WalletAuthProvider.GOOGLE,
        codeChallenge: challenge,
        status: WalletAuthHandshakeStatus.AUTHORIZED,
        email: EMAIL,
        name: 'Ada',
        avatar: null,
        subject: '123',
        emailVerified: true,
        expiresAt: new Date(NOW + 60_000),
      };
    }

    it('refuses a verifier that does not match the challenge', async () => {
      const { service, prisma } = makeService();
      prisma.walletAuthHandshake.findUnique.mockResolvedValue(
        authorizedHandshake(),
      );
      await expect(
        service.claimOauth({
          state: 'st',
          codeVerifier: 'wrong-verifier-entirely',
        }),
      ).rejects.toMatchObject({ code: ApiErrorCode.WalletVerifierInvalid });
      expect(prisma.walletAuthHandshake.updateMany).not.toHaveBeenCalled();
    });

    it('burns the handshake before handing anything back', async () => {
      const { service, prisma } = makeService();
      prisma.walletAuthHandshake.findUnique.mockResolvedValue(
        authorizedHandshake(),
      );
      prisma.walletAuthHandshake.updateMany.mockResolvedValue({ count: 1 });
      prisma.walletAccount.findUnique.mockResolvedValue(null);

      await service.claimOauth({ state: 'st', codeVerifier: verifier });

      expect(prisma.walletAuthHandshake.updateMany).toHaveBeenCalledWith({
        where: { state: 'st', status: WalletAuthHandshakeStatus.AUTHORIZED },
        // The ID token and the binding leave the row in the same write that burns it.
        data: {
          status: WalletAuthHandshakeStatus.REDEEMED,
          idToken: null,
          bindingHash: null,
        },
      });
    });

    it('loses a race rather than issuing two tokens for one handshake', async () => {
      const { service, prisma } = makeService();
      prisma.walletAuthHandshake.findUnique.mockResolvedValue(
        authorizedHandshake(),
      );
      // The other request got there first.
      prisma.walletAuthHandshake.updateMany.mockResolvedValue({ count: 0 });

      expect(
        await service.claimOauth({ state: 'st', codeVerifier: verifier }),
      ).toEqual({
        status: 'expired',
      });
    });

    it('gives a NEW email a session token', async () => {
      const { service, prisma } = makeService();
      prisma.walletAuthHandshake.findUnique.mockResolvedValue(
        authorizedHandshake(),
      );
      prisma.walletAuthHandshake.updateMany.mockResolvedValue({ count: 1 });
      prisma.walletAccount.findUnique.mockResolvedValue(null);

      const result = await service.claimOauth({
        state: 'st',
        codeVerifier: verifier,
      });

      expect(result.status).toBe('ready');
      // A marker the wallet branches its onboarding on, never an id.
      expect(result).toMatchObject({ account: 'new' });
      expect(prisma.walletLoginCode.create).not.toHaveBeenCalled();
    });

    /* The rule the whole design turns on: a provider proves who consented, not
       who opened the sign-in, and an existing account is where the backup worth
       stealing is. */
    it('sends an EXISTING account to its inbox instead of handing over a token', async () => {
      const { service, prisma } = makeService();
      prisma.walletAuthHandshake.findUnique.mockResolvedValue(
        authorizedHandshake(),
      );
      prisma.walletAuthHandshake.updateMany.mockResolvedValue({ count: 1 });
      prisma.walletAccount.findUnique.mockResolvedValue({
        id: 'acc_1',
        chain: 'stellar',
        address: ADDRESS,
        backups: [
          {
            chain: 'stellar',
            address: ADDRESS,
            box: BOX,
            updatedAt: new Date(NOW),
          },
        ],
      });
      prisma.walletLoginCode.create.mockResolvedValue({});

      const result = await service.claimOauth({
        state: 'st',
        codeVerifier: verifier,
      });

      expect(result.status).toBe('verify_email');
      expect(result).not.toHaveProperty('sessionToken');
      expect(result).not.toHaveProperty('backup');
      expect(prisma.walletLoginCode.create).toHaveBeenCalled();
    });

    it('reports a pending handshake as pending, not as an error', async () => {
      const { service, prisma } = makeService();
      prisma.walletAuthHandshake.findUnique.mockResolvedValue({
        ...authorizedHandshake(),
        status: WalletAuthHandshakeStatus.PENDING,
      });
      expect(
        await service.claimOauth({ state: 'st', codeVerifier: verifier }),
      ).toEqual({
        status: 'pending',
      });
    });

    it('collapses redeemed into expired, so a state cannot be probed', async () => {
      const { service, prisma } = makeService();
      prisma.walletAuthHandshake.findUnique.mockResolvedValue({
        ...authorizedHandshake(),
        status: WalletAuthHandshakeStatus.REDEEMED,
      });
      expect(
        await service.claimOauth({ state: 'st', codeVerifier: verifier }),
      ).toEqual({
        status: 'expired',
      });
    });
  });

  describe('startEmail', () => {
    it('enforces the cooldown on the ROW, so rotating an address buys nothing', async () => {
      const { service, prisma } = makeService();
      prisma.walletLoginCode.findFirst.mockResolvedValue({
        sentAt: new Date(NOW - 1_000),
      });
      await expect(service.startEmail({ email: EMAIL })).rejects.toMatchObject({
        code: ApiErrorCode.WalletLoginCodeCooldown,
      });
      expect(prisma.walletLoginCode.create).not.toHaveBeenCalled();
    });

    it('stores only hashes, never the code or the claim token', async () => {
      const { service, prisma } = makeService();
      prisma.walletLoginCode.findFirst.mockResolvedValue(null);
      prisma.walletAccount.findUnique.mockResolvedValue(null);
      prisma.walletLoginCode.create.mockResolvedValue({});

      const sent = await service.startEmail({ email: '  Ada@Example.com ' });

      const stored = prisma.walletLoginCode.create.mock.calls[0][0].data;
      expect(stored.email).toBe(EMAIL);
      expect(stored.claimHash).toBe(sha256Hex(sent.claimToken));
      expect(stored.codeHash).toHaveLength(64);
      expect(JSON.stringify(stored)).not.toContain(sent.claimToken);
    });

    it('emails the code itself, with no other service in the path', async () => {
      const fetchMock = stubFetch();
      const { service, prisma, mailer } = makeService();
      prisma.walletLoginCode.findFirst.mockResolvedValue(null);
      prisma.walletAccount.findUnique.mockResolvedValue(null);
      prisma.walletLoginCode.create.mockResolvedValue({});

      await service.startEmail({ email: EMAIL });

      const sent = mailer.send.mock.calls[0][0];
      expect(sent.to).toBe(EMAIL);
      expect(sent.text).toMatch(/\b\d{6}\b/);
      // Never in the subject: that is what a locked phone shows.
      expect(sent.subject).not.toMatch(/\d{6}/);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('refuses when the send fails rather than leaving a code nobody received', async () => {
      const { service, prisma, mailer } = makeService();
      prisma.walletLoginCode.findFirst.mockResolvedValue(null);
      prisma.walletAccount.findUnique.mockResolvedValue(null);
      prisma.walletLoginCode.create.mockResolvedValue({});
      mailer.send.mockRejectedValue(new Error('provider down'));

      await expect(service.startEmail({ email: EMAIL })).rejects.toMatchObject({
        code: ApiErrorCode.Misconfigured,
      });
    });

    it('refuses when no sender is configured rather than minting a code nobody sends', async () => {
      const { service, prisma } = makeService({}, { mailConfigured: false });
      prisma.walletLoginCode.findFirst.mockResolvedValue(null);
      prisma.walletAccount.findUnique.mockResolvedValue(null);
      prisma.walletLoginCode.create.mockResolvedValue({});

      await expect(service.startEmail({ email: EMAIL })).rejects.toMatchObject({
        code: ApiErrorCode.Misconfigured,
      });
    });
  });

  describe('startEmail daily cap', () => {
    /* A per-minute cooldown alone is thousands of blind guesses a day at one inbox. */
    it('refuses past the daily total, even with the cooldown clear', async () => {
      const { service, prisma } = makeService();
      prisma.walletLoginCode.findFirst.mockResolvedValue(null);
      prisma.walletLoginCode.count.mockResolvedValue(10);
      await expect(service.startEmail({ email: EMAIL })).rejects.toMatchObject({
        code: ApiErrorCode.WalletLoginCodeCooldown,
      });
      expect(prisma.walletLoginCode.create).not.toHaveBeenCalled();
    });
  });

  describe('verifyEmail', () => {
    function pendingCode(attempts = 0) {
      return {
        id: 'code_1',
        realm: 'cosmos',
        email: EMAIL,
        name: 'Ada',
        avatar: null,
        via: WalletAuthMethod.EMAIL,
        codeHash: sha256Hex('048213'),
        attempts,
        status: WalletLoginCodeStatus.PENDING,
        expiresAt: new Date(NOW + 60_000),
      };
    }

    it('counts a wrong code and reports what is left', async () => {
      const { service, prisma } = makeService();
      prisma.walletLoginCode.findUnique.mockResolvedValue(pendingCode(0));
      prisma.walletLoginCode.update.mockResolvedValue({});

      const result = await service.verifyEmail({
        claimToken: 'tok',
        code: '000000',
      });

      expect(result).toEqual({
        status: 'invalid',
        attemptsLeft: LOGIN_CODE_MAX_ATTEMPTS - 1,
      });
      expect(prisma.walletLoginCode.update.mock.calls[0][0].data.attempts).toBe(
        1,
      );
    });

    it('burns the row at the attempt cap', async () => {
      const { service, prisma } = makeService();
      prisma.walletLoginCode.findUnique.mockResolvedValue(
        pendingCode(LOGIN_CODE_MAX_ATTEMPTS - 1),
      );
      prisma.walletLoginCode.update.mockResolvedValue({});

      expect(
        await service.verifyEmail({ claimToken: 'tok', code: '000000' }),
      ).toEqual({ status: 'locked' });
      expect(prisma.walletLoginCode.update.mock.calls[0][0].data.status).toBe(
        WalletLoginCodeStatus.LOCKED,
      );
    });

    it('hands back the backup once the right code arrives', async () => {
      const { service, prisma } = makeService();
      prisma.walletLoginCode.findUnique.mockResolvedValue(pendingCode(0));
      prisma.walletLoginCode.updateMany.mockResolvedValue({ count: 1 });
      prisma.walletAccount.findUnique.mockResolvedValue({
        id: 'acc_1',
        chain: 'stellar',
        address: ADDRESS,
        backups: [
          {
            chain: 'stellar',
            address: ADDRESS,
            box: BOX,
            updatedAt: new Date(NOW),
          },
        ],
      });

      const result = await service.verifyEmail({
        claimToken: 'tok',
        code: '048213',
      });

      expect(result.status).toBe('ready');
      expect(result).toMatchObject({
        backups: [{ chain: 'stellar', address: ADDRESS, box: BOX }],
        backup: { stellarAddress: ADDRESS, box: BOX },
      });
    });

    it('reports an unknown claim token as expired', async () => {
      const { service, prisma } = makeService();
      prisma.walletLoginCode.findUnique.mockResolvedValue(null);
      expect(
        await service.verifyEmail({ claimToken: 'tok', code: '048213' }),
      ).toEqual({ status: 'expired' });
    });
  });

  describe('finish', () => {
    const token = () =>
      issueSessionToken(
        {
          email: EMAIL,
          name: 'Ada',
          avatar: null,
          method: WalletAuthMethod.GOOGLE,
        },
        SESSION_SECRET,
        NOW,
      );

    const body = () => ({
      stellarAddress: ADDRESS,
      signedAt: SIGNED_AT,
      signature: FINISH_SIGNATURE,
    });

    it('refuses a token this service did not seal', async () => {
      const { service } = makeService();
      const forged = issueSessionToken(
        {
          email: EMAIL,
          name: null,
          avatar: null,
          method: WalletAuthMethod.GOOGLE,
        },
        'some-other-servers-secret',
        NOW,
      );
      await expect(service.finish(forged, body())).rejects.toMatchObject({
        code: ApiErrorCode.WalletSessionInvalid,
      });
    });

    it('refuses a signature made by another key', async () => {
      const { service } = makeService();
      await expect(
        service.finish(token(), { ...body(), stellarAddress: OTHER_ADDRESS }),
      ).rejects.toMatchObject({ code: ApiErrorCode.WalletSignatureInvalid });
    });

    it('refuses a timestamp outside the window', async () => {
      // Twenty minutes: past the ten-minute clock skew, but still inside the
      // token's own thirty-minute life — so this fails on the signature rather
      // than on the session, which is the check under test.
      jest.setSystemTime(NOW + 20 * 60 * 1000);
      const { service } = makeService();
      await expect(service.finish(token(), body())).rejects.toMatchObject({
        code: ApiErrorCode.WalletSignatureInvalid,
      });
    });

    it('refuses a box sealed below the PBKDF2 floor', async () => {
      const { service } = makeService();
      const weak = JSON.stringify({ ...JSON.parse(BOX), iter: 1000 });
      await expect(
        service.finish(token(), { ...body(), backup: weak }),
      ).rejects.toMatchObject({ code: ApiErrorCode.WalletBackupInvalid });
    });

    /* The box that used to be discarded here could be the only copy of a funded wallet. */
    it('adds a backup for another wallet beside the ones the account keeps', async () => {
      const { service, prisma } = makeService();
      prisma.walletAccount.findUnique.mockResolvedValue({
        id: 'acc_1',
        chain: 'stellar',
        address: OTHER_ADDRESS,
        backups: [
          {
            chain: 'stellar',
            address: OTHER_ADDRESS,
            box: BOX,
            updatedAt: new Date(NOW),
          },
        ],
      });
      prisma.walletAccount.upsert.mockResolvedValue({ id: 'acc_1' });
      prisma.walletBackup.upsert.mockResolvedValue({});

      const result = await service.finish(token(), { ...body(), backup: BOX });

      expect(result).toMatchObject({ status: 'ready', account: 'linked' });
      expect(prisma.walletBackup.upsert.mock.calls[0][0].where).toEqual({
        walletAccountId_chain_address: {
          walletAccountId: 'acc_1',
          chain: 'stellar',
          address: ADDRESS,
        },
      });
    });

    /* What reaches the table is the at-rest seal, never the device's box as sent. */
    it('stores the box sealed at rest, bound to its chain and address', async () => {
      const { service, prisma, backupCipher } = makeService();
      backupCipher.seal.mockImplementation(
        (box: string, chain: string, address: string) =>
          `enc1:${chain}:${address}:${box.length}`,
      );
      prisma.walletAccount.findUnique.mockResolvedValue(null);
      prisma.walletAccount.upsert.mockResolvedValue({ id: 'acc_1' });
      prisma.walletBackup.upsert.mockResolvedValue({});

      await service.finish(token(), { ...body(), backup: BOX });

      const stored = prisma.walletBackup.upsert.mock.calls[0][0];
      expect(backupCipher.seal).toHaveBeenCalledWith(BOX, 'stellar', ADDRESS);
      expect(stored.create.box).toBe(`enc1:stellar:${ADDRESS}:${BOX.length}`);
      expect(stored.update.box).toBe(stored.create.box);
      expect(JSON.stringify(stored)).not.toContain(BOX);
    });

    it('refuses a new wallet past the per-account cap, but still re-seals a kept one', async () => {
      const kept = Array.from({ length: WALLET_MAX_BACKUPS }, (_, i) => ({
        chain: 'stellar',
        address: i === 0 ? ADDRESS : `G${String(i).padStart(55, 'A')}`,
        box: BOX,
        updatedAt: new Date(NOW),
      }));
      const full = makeService();
      full.prisma.walletAccount.findUnique.mockResolvedValue({
        id: 'acc_1',
        chain: 'stellar',
        address: ADDRESS,
        backups: kept
          .slice(1)
          .concat({ ...kept[1], address: `G${'B'.repeat(55)}` }),
      });
      await expect(
        full.service.finish(token(), { ...body(), backup: BOX }),
      ).rejects.toMatchObject({ code: ApiErrorCode.WalletBackupLimit });

      const reseal = makeService();
      reseal.prisma.walletAccount.findUnique.mockResolvedValue({
        id: 'acc_1',
        chain: 'stellar',
        address: ADDRESS,
        backups: kept,
      });
      reseal.prisma.walletAccount.upsert.mockResolvedValue({ id: 'acc_1' });
      reseal.prisma.walletBackup.upsert.mockResolvedValue({});
      await expect(
        reseal.service.finish(token(), { ...body(), backup: BOX }),
      ).resolves.toMatchObject({ status: 'ready' });
    });

    /* A second wallet of the same person connects for keys; nothing is discarded. */
    it('connects another wallet without a backup, leaving the account where it was', async () => {
      const { service, prisma, walletKeys } = makeService();
      prisma.walletAccount.findUnique.mockResolvedValue({
        id: 'acc_1',
        chain: 'stellar',
        address: OTHER_ADDRESS,
        backups: [
          {
            chain: 'stellar',
            address: OTHER_ADDRESS,
            box: BOX,
            updatedAt: new Date(NOW),
          },
        ],
      });
      prisma.walletAccount.upsert.mockResolvedValue({ id: 'acc_1' });

      const result = await service.finish(token(), body());

      expect(result).toMatchObject({ status: 'ready', account: 'linked' });
      const update = prisma.walletAccount.upsert.mock.calls[0][0].update;
      expect(update.address).toBeUndefined();
      expect(update.chain).toBeUndefined();
      expect(prisma.walletBackup.upsert).not.toHaveBeenCalled();
      expect(walletKeys.provision).toHaveBeenCalledWith({
        accountId: 'acc_1',
        email: EMAIL,
      });
    });

    it('accepts `replaceBackup` from older wallets, which changes nothing', async () => {
      const { service, prisma } = makeService();
      prisma.walletAccount.findUnique.mockResolvedValue({
        id: 'acc_1',
        chain: 'stellar',
        address: OTHER_ADDRESS,
        backups: [
          {
            chain: 'stellar',
            address: OTHER_ADDRESS,
            box: BOX,
            updatedAt: new Date(NOW),
          },
        ],
      });
      prisma.walletAccount.upsert.mockResolvedValue({ id: 'acc_1' });
      prisma.walletBackup.upsert.mockResolvedValue({});

      const result = await service.finish(token(), {
        ...body(),
        backup: BOX,
        replaceBackup: true,
      });

      expect(result.status).toBe('ready');
      expect(result).toMatchObject({ account: 'linked' });
      expect(prisma.walletBackup.upsert).toHaveBeenCalled();
    });

    it('creates the account and mints its keys directly', async () => {
      const fetchMock = stubFetch();
      const { service, prisma, walletKeys } = makeService();
      walletKeys.provision.mockResolvedValue({
        organizationId: 'org_1',
        dev: 'k_dev',
        prod: 'k_prod',
      });
      prisma.walletAccount.findUnique.mockResolvedValue(null);
      prisma.walletAccount.upsert.mockResolvedValue({ id: 'acc_1' });

      const result = await service.finish(token(), body());

      expect(result).toEqual({
        status: 'ready',
        // `finish` speaks its own two-word vocabulary, and the wallet types it.
        account: 'created',
        organizationId: 'org_1',
        keys: { dev: 'k_dev', prod: 'k_prod' },
      });
      expect(walletKeys.provision).toHaveBeenCalledWith({
        accountId: 'acc_1',
        email: EMAIL,
      });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    describe('on Solana and Monad', () => {
      it('attaches a Solana account that signed the chain-bound challenge', async () => {
        const kp = Keypair.random();
        const address = encodeBase58(kp.rawPublicKey());
        const message = finishMessage(EMAIL, address, SIGNED_AT, 'solana');
        expect(message).toContain('\nchain: solana\n');
        const { service, prisma, walletKeys } = makeService();
        prisma.walletAccount.findUnique.mockResolvedValue(null);
        prisma.walletAccount.upsert.mockResolvedValue({ id: 'acc_1' });

        const result = await service.finish(token(), {
          chain: 'solana',
          address,
          signedAt: SIGNED_AT,
          signature: encodeBase58(kp.sign(Buffer.from(message))),
        });

        expect(result.status).toBe('ready');
        expect(
          prisma.walletAccount.upsert.mock.calls[0][0].create,
        ).toMatchObject({ chain: 'solana', address });
        expect(walletKeys.provision).toHaveBeenCalledWith({
          accountId: 'acc_1',
          email: EMAIL,
        });
      });

      it('refuses a Stellar-format signature replayed as a Solana sign-in', async () => {
        // Same ed25519 key, but signed over the Stellar challenge, which has
        // no chain line: it must not open the Solana account.
        const kp = Keypair.random();
        const stellarSig = Buffer.from(
          kp.sign(
            Buffer.from(
              finishMessage(EMAIL, encodeBase58(kp.rawPublicKey()), SIGNED_AT),
            ),
          ),
        ).toString('base64');
        const { service } = makeService();
        await expect(
          service.finish(token(), {
            chain: 'solana',
            address: encodeBase58(kp.rawPublicKey()),
            signedAt: SIGNED_AT,
            signature: stellarSig,
          }),
        ).rejects.toMatchObject({ code: ApiErrorCode.WalletSignatureInvalid });
      });

      it('attaches a Monad account that signed with personal_sign, stored EIP-55', async () => {
        stubFetch();
        const secret = secp256k1.utils.randomSecretKey();
        const pub = secp256k1.getPublicKey(secret, false);
        const lower = `0x${Buffer.from(keccak_256(pub.subarray(1)).subarray(12)).toString('hex')}`;
        const checksummed = toChecksumAddress(lower);
        const message = finishMessage(EMAIL, checksummed, SIGNED_AT, 'monad');
        const sig = secp256k1.sign(eip191Digest(Buffer.from(message)), secret, {
          prehash: false,
          format: 'recovered',
        });
        const personalSig = `0x${Buffer.from(sig.subarray(1)).toString('hex')}${(27 + sig[0]).toString(16)}`;
        const { service, prisma } = makeService();
        prisma.walletAccount.findUnique.mockResolvedValue(null);
        prisma.walletAccount.upsert.mockResolvedValue({ id: 'acc_1' });

        const result = await service.finish(token(), {
          chain: 'monad',
          address: lower,
          signedAt: SIGNED_AT,
          signature: personalSig,
        });

        expect(result.status).toBe('ready');
        expect(
          prisma.walletAccount.upsert.mock.calls[0][0].create,
        ).toMatchObject({ chain: 'monad', address: checksummed });
      });

      it('refuses `stellarAddress` sent with another chain', async () => {
        const { service } = makeService();
        await expect(
          service.finish(token(), { ...body(), chain: 'solana' }),
        ).rejects.toMatchObject({ code: ApiErrorCode.ValidationFailed });
      });
    });
  });

  describe('replaceBackupBox', () => {
    const body = () => ({
      stellarAddress: ADDRESS,
      box: BOX,
      signedAt: SIGNED_AT,
      signature: BACKUP_SIGNATURE,
    });

    it('accepts a signature by the address that owns the box', async () => {
      const { service, prisma } = makeService();
      prisma.walletBackup.findFirst.mockResolvedValue({ id: 'b_1' });
      prisma.walletBackup.update.mockResolvedValue({
        chain: 'stellar',
        address: ADDRESS,
        updatedAt: new Date(NOW),
      });

      expect(await service.replaceBackupBox(body())).toMatchObject({
        status: 'ok',
        stellarAddress: ADDRESS,
      });
    });

    it('refuses a signature made for another address', async () => {
      const { service } = makeService();
      await expect(
        service.replaceBackupBox({ ...body(), stellarAddress: OTHER_ADDRESS }),
      ).rejects.toMatchObject({ code: ApiErrorCode.WalletSignatureInvalid });
    });

    it('answers provider_unavailable when Horizon cannot be read, like every Horizon caller', async () => {
      const { service } = makeService();
      // Not the master key, so the signer set has to come from Horizon.
      global.fetch = jest.fn().mockRejectedValue(new Error('horizon down'));
      await expect(
        service.replaceBackupBox({ ...body(), stellarAddress: OTHER_ADDRESS }),
      ).rejects.toMatchObject({
        code: ApiErrorCode.ProviderUnavailable,
        status: 503,
      });
    });

    it('refuses a box that is not one the wallet could have written', async () => {
      const { service } = makeService();
      await expect(
        service.replaceBackupBox({ ...body(), box: 'not a box' }),
      ).rejects.toMatchObject({ code: ApiErrorCode.WalletBackupInvalid });
    });

    it('looks the backup up by the address that SIGNED, never by one sent alongside', async () => {
      const { service, prisma } = makeService();
      prisma.walletBackup.findFirst.mockResolvedValue({ id: 'b_1' });
      prisma.walletBackup.update.mockResolvedValue({
        chain: 'stellar',
        address: ADDRESS,
        updatedAt: new Date(NOW),
      });

      await service.replaceBackupBox(body());

      expect(prisma.walletBackup.findFirst).toHaveBeenCalledWith({
        where: {
          chain: 'stellar',
          address: ADDRESS,
          walletAccount: { realm: 'cosmos' },
        },
        select: { id: true },
      });
    });

    it('covers the box hash, so a signature cannot be replayed for another box', () => {
      const other = JSON.stringify({ ...JSON.parse(BOX), iter: 700_000 });
      expect(backupMessage(ADDRESS, BOX, SIGNED_AT)).not.toBe(
        backupMessage(ADDRESS, other, SIGNED_AT),
      );
    });

    it('is a different challenge from the sign-in one', () => {
      expect(backupMessage(ADDRESS, BOX, SIGNED_AT)).not.toBe(
        finishMessage(EMAIL, ADDRESS, SIGNED_AT),
      );
    });
  });

  /* The wallet's address on every chain, each proven by its own key. */
  describe('replaceAddresses', () => {
    type Signer = (message: string) => string;
    const stellarSigner =
      (kp: Keypair): Signer =>
      (m) =>
        Buffer.from(kp.sign(Buffer.from(m, 'utf8'))).toString('base64');
    const solanaSigner =
      (kp: Keypair): Signer =>
      (m) =>
        encodeBase58(kp.sign(Buffer.from(m, 'utf8')));
    const evmSigner =
      (secret: Uint8Array): Signer =>
      (m) => {
        const sig = secp256k1.sign(eip191Digest(Buffer.from(m)), secret, {
          prehash: false,
          format: 'recovered',
        });
        return `0x${Buffer.from(sig.subarray(1)).toString('hex')}${(27 + sig[0]).toString(16)}`;
      };
    const evmAddressOf = (secret: Uint8Array) =>
      `0x${Buffer.from(
        keccak_256(secp256k1.getPublicKey(secret, false).subarray(1)).subarray(
          12,
        ),
      ).toString('hex')}`;

    // One seed's wallets, as the device derives them.
    const account = Keypair.random();
    const solana = Keypair.random();
    const evmSecret = secp256k1.utils.randomSecretKey();
    const evmLower = evmAddressOf(evmSecret);
    const arcSecret = secp256k1.utils.randomSecretKey();

    interface Entry {
      chain: Chain;
      address: string;
      sign: Signer;
    }
    const own: Entry = {
      chain: 'stellar',
      address: account.publicKey(),
      sign: stellarSigner(account),
    };
    const onSolana: Entry = {
      chain: 'solana',
      address: encodeBase58(solana.rawPublicKey()),
      sign: solanaSigner(solana),
    };
    // Sent in lowercase: the list, the challenge and the row use EIP-55.
    const onMonad: Entry = {
      chain: 'monad',
      address: evmLower,
      sign: evmSigner(evmSecret),
    };
    const onArc: Entry = {
      chain: 'arc',
      address: evmAddressOf(arcSecret),
      sign: evmSigner(arcSecret),
    };

    /** A request whose every signature is over `signedFor` (the sent list by default). */
    function addressesBody(
      entries: Entry[],
      {
        signAccount = stellarSigner(account),
        signedFor = entries,
        signedAt = SIGNED_AT,
      }: {
        signAccount?: Signer;
        signedFor?: Entry[];
        signedAt?: string;
      } = {},
    ) {
      const message = addressesMessage(
        account.publicKey(),
        signedFor,
        signedAt,
      );
      return {
        account: account.publicKey(),
        signedAt,
        signature: signAccount(message),
        addresses: entries.map(({ chain, address, sign }) => ({
          chain,
          address,
          signature: sign(message),
        })),
      };
    }

    function withAccounts(...ids: string[]) {
      const ctx = makeService();
      ctx.prisma.walletAccount.findMany.mockResolvedValue(
        ids.map((id) => ({ id })),
      );
      return ctx;
    }

    it('stores every address, each signed by its own key, on the account of the realm', async () => {
      const { service, prisma } = withAccounts('acc_1');

      await expect(
        service.replaceAddresses(
          addressesBody([own, onSolana, onMonad, onArc]),
        ),
      ).resolves.toEqual({ stored: 4 });

      expect(prisma.walletAccount.findMany).toHaveBeenCalledWith({
        where: {
          realm: 'cosmos',
          chain: 'stellar',
          address: account.publicKey(),
        },
        select: { id: true },
      });
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      const upserts = prisma.walletAccountAddress.upsert.mock.calls.map(
        ([args]) => args,
      );
      expect(upserts).toHaveLength(4);
      expect(upserts).toContainEqual({
        where: {
          walletAccountId_chain: { walletAccountId: 'acc_1', chain: 'monad' },
        },
        create: {
          walletAccountId: 'acc_1',
          chain: 'monad',
          address: toChecksumAddress(evmLower),
        },
        // A re-imported seed overwrites the chain's address.
        update: { address: toChecksumAddress(evmLower) },
      });
    });

    it('never deletes a chain the list leaves out: it only upserts', async () => {
      const { service, prisma } = withAccounts('acc_1');
      await service.replaceAddresses(addressesBody([onSolana]));
      expect(prisma.walletAccountAddress.upsert).toHaveBeenCalledTimes(1);
      expect(prisma.walletAccountAddress.upsert.mock.calls[0][0].where).toEqual(
        {
          walletAccountId_chain: { walletAccountId: 'acc_1', chain: 'solana' },
        },
      );
    });

    it('stores the list on every account of the realm that signs in with the wallet', async () => {
      const { service, prisma } = withAccounts('acc_1', 'acc_2');
      await expect(
        service.replaceAddresses(addressesBody([onSolana, onMonad])),
      ).resolves.toEqual({ stored: 2 });
      expect(prisma.walletAccountAddress.upsert).toHaveBeenCalledTimes(4);
    });

    it('refuses the whole list when one address did not sign it', async () => {
      const { service, prisma } = withAccounts('acc_1');
      const impostor = {
        ...onSolana,
        sign: solanaSigner(Keypair.random()),
      };
      await expect(
        service.replaceAddresses(addressesBody([onMonad, impostor])),
      ).rejects.toMatchObject({ code: ApiErrorCode.WalletSignatureInvalid });
      expect(prisma.walletAccount.findMany).not.toHaveBeenCalled();
      expect(prisma.walletAccountAddress.upsert).not.toHaveBeenCalled();
    });

    it('refuses a list the account did not sign, before looking anything up', async () => {
      const { service, prisma } = withAccounts('acc_1');
      stubFetch({ signers: [] });
      await expect(
        service.replaceAddresses(
          addressesBody([onSolana], {
            signAccount: stellarSigner(Keypair.random()),
          }),
        ),
      ).rejects.toMatchObject({ code: ApiErrorCode.WalletSignatureInvalid });
      expect(prisma.walletAccount.findMany).not.toHaveBeenCalled();
    });

    it('covers the list, so signatures made for one list cannot store another', async () => {
      const { service, prisma } = withAccounts('acc_1');
      // Every key signed the list with Solana alone; Monad is slipped in.
      await expect(
        service.replaceAddresses(
          addressesBody([onSolana, onMonad], { signedFor: [onSolana] }),
        ),
      ).rejects.toMatchObject({ code: ApiErrorCode.WalletSignatureInvalid });
      expect(prisma.walletAccountAddress.upsert).not.toHaveBeenCalled();
    });

    it('refuses a signature made for another challenge', async () => {
      const { service } = withAccounts('acc_1');
      const body = addressesBody([onSolana]);
      const signIn = finishMessage(EMAIL, account.publicKey(), SIGNED_AT);
      await expect(
        service.replaceAddresses({
          ...body,
          signature: stellarSigner(account)(signIn),
        }),
      ).rejects.toMatchObject({ code: ApiErrorCode.WalletSignatureInvalid });
    });

    it('refuses a timestamp outside the window', async () => {
      const { service } = withAccounts('acc_1');
      await expect(
        service.replaceAddresses(
          addressesBody([onSolana], { signedAt: '2025-01-02T03:04:05Z' }),
        ),
      ).rejects.toMatchObject({ code: ApiErrorCode.WalletSignatureInvalid });
    });

    it('refuses a second wallet on the account’s own chain', async () => {
      const { service } = withAccounts('acc_1');
      const other = Keypair.random();
      await expect(
        service.replaceAddresses(
          addressesBody([
            {
              chain: 'stellar',
              address: other.publicKey(),
              sign: stellarSigner(other),
            },
          ]),
        ),
      ).rejects.toMatchObject({ code: ApiErrorCode.ValidationFailed });
    });

    it('refuses a chain listed twice', async () => {
      const { service } = withAccounts('acc_1');
      const second = Keypair.random();
      await expect(
        service.replaceAddresses(
          addressesBody([
            onSolana,
            {
              chain: 'solana',
              address: encodeBase58(second.rawPublicKey()),
              sign: solanaSigner(second),
            },
          ]),
        ),
      ).rejects.toMatchObject({ code: ApiErrorCode.ValidationFailed });
    });

    it('answers 404 when no account of the realm signs in with that wallet', async () => {
      const { service, prisma } = withAccounts();
      await expect(
        service.replaceAddresses(addressesBody([onSolana])),
      ).rejects.toMatchObject({ code: ApiErrorCode.WalletAccountMismatch });
      expect(prisma.walletAccountAddress.upsert).not.toHaveBeenCalled();
    });

    it('takes a recovered account’s current signer for the account and its own entry', async () => {
      const device = Keypair.random();
      stubFetch({
        signers: [
          { key: account.publicKey(), weight: 0 },
          { key: device.publicKey(), weight: 1 },
        ],
      });
      const { service } = withAccounts('acc_1');
      await expect(
        service.replaceAddresses(
          addressesBody([{ ...own, sign: stellarSigner(device) }, onSolana], {
            signAccount: stellarSigner(device),
          }),
        ),
      ).resolves.toEqual({ stored: 2 });
    });

    it('signs for a Monad account with its EIP-55 spelling and a chain line', async () => {
      const { service, prisma } = withAccounts('acc_1');
      const checksummed = toChecksumAddress(evmLower);
      const message = addressesMessage(
        checksummed,
        [onMonad, onSolana],
        SIGNED_AT,
        'monad',
      );
      expect(message).toContain('\nchain: monad\n');

      await expect(
        service.replaceAddresses({
          chain: 'monad',
          account: evmLower,
          signedAt: SIGNED_AT,
          signature: onMonad.sign(message),
          addresses: [onMonad, onSolana].map(({ chain, address, sign }) => ({
            chain,
            address,
            signature: sign(message),
          })),
        }),
      ).resolves.toEqual({ stored: 2 });
      expect(prisma.walletAccount.findMany.mock.calls[0][0].where).toEqual({
        realm: 'cosmos',
        chain: 'monad',
        address: checksummed,
      });
    });
  });
  /* A developer's app signing its own users in: the same doors, in the app's
     realm, from the app's origin, ending in an identity token. */
  describe('wallet apps', () => {
    const APP_ID = 'app_0123456789abcdef01234567';
    const APP_GOOGLE = 'wa-0123456789abcdef01234567-google';
    const APP = {
      id: APP_ID,
      name: 'Acme',
      emailLogoUrl: null as string | null,
      methods: ['google', 'email', 'x'],
      // Its users hold Stellar wallets only.
      chains: ['stellar'],
      returnUrls: ['https://acme.example/auth/done'],
      // The app's own Google client; no GitHub one.
      oauthSources: { google: APP_GOOGLE },
    };
    // Apps sign in through Authentik only: its sources, never a direct provider.
    const OIDC = {
      issuer: 'https://auth.example.com/application/o/wallet/',
      clientId: 'wallet-client',
      clientSecret: 'wallet-client-secret',
      sources: [
        { slug: 'google', name: 'Google' },
        { slug: 'x', name: 'X' },
      ],
    };
    const DISCOVERY = {
      issuer: OIDC.issuer,
      authorizationEndpoint:
        'https://auth.example.com/application/o/authorize/',
      tokenEndpoint: 'https://auth.example.com/application/o/token/',
      jwksUri: 'https://auth.example.com/application/o/wallet/jwks/',
    };
    const FROM_APP = { appId: APP_ID, origin: 'https://acme.example' };
    const kp = Keypair.random();
    const sign = (message: string) =>
      Buffer.from(kp.sign(Buffer.from(message, 'utf8'))).toString('base64');
    const VERIFIER = 'v'.repeat(43);
    const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');
    const START = {
      provider: 'authentik',
      source: 'google',
      codeChallenge: 'c'.repeat(43),
      codeChallengeMethod: 'S256',
    };

    function inApp(settings: Partial<typeof SETTINGS> = {}) {
      const ctx = makeService({ oidc: OIDC, ...settings });
      ctx.walletApps.resolveForSignIn.mockResolvedValue(APP);
      ctx.oidc.discover.mockResolvedValue(DISCOVERY);
      return ctx;
    }

    const appSession = () =>
      issueSessionToken(
        {
          email: EMAIL,
          name: 'Ada',
          avatar: null,
          method: WalletAuthMethod.GOOGLE,
          app: APP_ID,
        },
        SESSION_SECRET,
      );

    const cosmosSession = () =>
      issueSessionToken(
        {
          email: EMAIL,
          name: 'Ada',
          avatar: null,
          method: WalletAuthMethod.GOOGLE,
        },
        SESSION_SECRET,
      );

    it('passes the app headers to the registry to resolve', async () => {
      const { service, walletApps } = inApp();
      await service.providers(FROM_APP);
      expect(walletApps.resolveForSignIn).toHaveBeenCalledWith(
        APP_ID,
        'https://acme.example',
      );
    });

    it('offers an app its own Google, Cosmos’s sources for the rest, and no direct provider', async () => {
      const { service } = inApp({
        github: { clientId: 'h', clientSecret: 's' },
      });
      expect(await service.providers(FROM_APP)).toEqual({
        // Cosmos's own Google and GitHub credentials sign in no app's users.
        providers: [],
        // Google under the method's name (the app's own source behind it), X
        // from the deployment; GitHub neither enabled nor with a client.
        sources: [
          { id: 'google', name: 'Google' },
          { id: 'x', name: 'X' },
        ],
        email: true,
        mfaSettingsUrl: null,
        // The wallets to make: the app's chains.
        chains: ['stellar'],
      });
    });

    it('offers Cosmos’s Google to an app with no client of its own', async () => {
      const { service, walletApps } = inApp();
      walletApps.resolveForSignIn.mockResolvedValue({
        ...APP,
        oauthSources: {},
      });
      expect((await service.providers(FROM_APP)).sources).toEqual([
        { id: 'google', name: 'Google' },
        { id: 'x', name: 'X' },
      ]);
    });

    it('offers no Google when neither the app nor the deployment has one', async () => {
      const { service, walletApps } = inApp({
        oidc: { ...OIDC, sources: [{ slug: 'x', name: 'X' }] },
      });
      walletApps.resolveForSignIn.mockResolvedValue({
        ...APP,
        oauthSources: {},
      });
      expect((await service.providers(FROM_APP)).sources).toEqual([
        { id: 'x', name: 'X' },
      ]);
      await expect(service.startOauth(START, FROM_APP)).rejects.toMatchObject({
        code: ApiErrorCode.WalletProviderUnavailable,
      });
    });

    it('offers an app no source without Authentik', async () => {
      const { service } = inApp({ oidc: SETTINGS.oidc });
      expect(await service.providers(FROM_APP)).toEqual({
        providers: [],
        sources: [],
        email: true,
        mfaSettingsUrl: null,
        chains: ['stellar'],
      });
    });

    it('opens the handshake in the app’s realm, at the app’s own source', async () => {
      const { service, prisma } = inApp();
      prisma.walletAuthHandshake.create.mockResolvedValue({});
      const { authorizationUrl } = await service.startOauth(
        { ...START, returnTo: 'https://acme.example/auth/done' },
        FROM_APP,
      );
      expect(
        prisma.walletAuthHandshake.create.mock.calls[0][0].data,
      ).toMatchObject({
        realm: APP_ID,
        returnTo: 'https://acme.example/auth/done',
      });
      expect(new URL(authorizationUrl).pathname).toBe(
        `/if/flow/wallet-source-${APP_GOOGLE}/`,
      );
    });

    it('starts a method without a client of its own at the deployment’s source', async () => {
      const { service, prisma } = inApp();
      prisma.walletAuthHandshake.create.mockResolvedValue({});
      const { authorizationUrl } = await service.startOauth(
        { ...START, source: 'x' },
        FROM_APP,
      );
      expect(new URL(authorizationUrl).pathname).toBe(
        '/if/flow/wallet-source-x/',
      );
    });

    it('starts an app with no client of its own at Cosmos’s Google source, never at a direct provider', async () => {
      const { service, walletApps, prisma } = inApp();
      walletApps.resolveForSignIn.mockResolvedValue({
        ...APP,
        oauthSources: {},
      });
      prisma.walletAuthHandshake.create.mockResolvedValue({});
      // The deployment's `google` source, in the app's realm.
      const { authorizationUrl } = await service.startOauth(START, FROM_APP);
      expect(new URL(authorizationUrl).pathname).toBe(
        '/if/flow/wallet-source-google/',
      );
      expect(
        prisma.walletAuthHandshake.create.mock.calls[0][0].data,
      ).toMatchObject({ realm: APP_ID });
      prisma.walletAuthHandshake.create.mockClear();
      // A direct provider is outside Authentik and its realm checks: refused.
      await expect(
        service.startOauth(
          { ...START, provider: 'google', source: undefined },
          FROM_APP,
        ),
      ).rejects.toMatchObject({ code: ApiErrorCode.WalletProviderUnavailable });
      expect(prisma.walletAuthHandshake.create).not.toHaveBeenCalled();
    });

    it('refuses a method the app did not enable', async () => {
      const { service } = inApp();
      await expect(
        service.startOauth({ ...START, source: 'github' }, FROM_APP),
      ).rejects.toMatchObject({ code: ApiErrorCode.WalletProviderUnavailable });
    });

    it('checks returnTo against the app’s list, never the deployment’s', async () => {
      const { service } = inApp({ returnUrls: ['cosmoswallet://auth/done'] });
      await expect(
        service.startOauth(
          { ...START, returnTo: 'cosmoswallet://auth/done' },
          FROM_APP,
        ),
      ).rejects.toMatchObject({ code: ApiErrorCode.WalletReturnUrlNotAllowed });
    });

    it('redirects an app’s handshake only to the app’s own return URLs', async () => {
      const { service, prisma, walletApps } = inApp();
      const row = {
        state: 'st',
        realm: APP_ID,
        provider: WalletAuthProvider.GOOGLE,
        status: WalletAuthHandshakeStatus.PENDING,
        expiresAt: new Date(NOW + 60_000),
        returnTo: 'https://acme.example/auth/done',
      };
      prisma.walletAuthHandshake.findUnique.mockResolvedValue(row);
      prisma.walletAuthHandshake.updateMany.mockResolvedValue({ count: 1 });
      walletApps.returnUrlsOf.mockResolvedValue([
        'https://acme.example/auth/done',
      ]);

      const sent = await service.handleCallback('google', {
        state: 'st',
        error: 'access_denied',
      });
      expect(walletApps.returnUrlsOf).toHaveBeenCalledWith(APP_ID);
      expect(sent.redirectTo).toBe(
        'https://acme.example/auth/done?state=st&error=denied',
      );

      // Disabled since: the page, not the app's URL.
      walletApps.returnUrlsOf.mockResolvedValue([]);
      const page = await service.handleCallback('google', {
        state: 'st',
        error: 'access_denied',
      });
      expect(page.redirectTo).toBeNull();
    });

    it('never redeems a handshake opened in another realm', async () => {
      const { service, prisma } = inApp();
      prisma.walletAuthHandshake.findUnique.mockResolvedValue({
        state: 'st',
        realm: 'cosmos',
        provider: WalletAuthProvider.GOOGLE,
        codeChallenge: CHALLENGE,
        status: WalletAuthHandshakeStatus.AUTHORIZED,
        email: EMAIL,
        emailVerified: true,
        expiresAt: new Date(NOW + 60_000),
      });
      await expect(
        service.claimOauth({ state: 'st', codeVerifier: VERIFIER }, FROM_APP),
      ).resolves.toEqual({ status: 'expired' });
      expect(prisma.walletAuthHandshake.updateMany).not.toHaveBeenCalled();
    });

    it('looks the account up in the app’s realm and seals the app into the session', async () => {
      const { service, prisma } = inApp();
      prisma.walletAuthHandshake.findUnique.mockResolvedValue({
        state: 'st',
        realm: APP_ID,
        provider: WalletAuthProvider.GOOGLE,
        codeChallenge: CHALLENGE,
        status: WalletAuthHandshakeStatus.AUTHORIZED,
        email: EMAIL,
        name: 'Ada',
        avatar: null,
        emailVerified: true,
        idToken: null,
        bindingHash: null,
        expiresAt: new Date(NOW + 60_000),
      });
      prisma.walletAuthHandshake.updateMany.mockResolvedValue({ count: 1 });
      prisma.walletAccount.findUnique.mockResolvedValue(null);

      const ready = await service.claimOauth(
        { state: 'st', codeVerifier: VERIFIER },
        FROM_APP,
      );

      expect(prisma.walletAccount.findUnique.mock.calls[0][0].where).toEqual({
        realm_email: { realm: APP_ID, email: EMAIL },
      });
      expect(ready.status).toBe('ready');
      const token = (ready as { sessionToken: string }).sessionToken;
      expect(readSessionToken(token, SESSION_SECRET)?.app).toBe(APP_ID);
    });

    it('never answers a code sent in another realm, and counts no guess', async () => {
      const { service, prisma } = inApp();
      prisma.walletLoginCode.findUnique.mockResolvedValue({
        id: 'code_1',
        realm: 'cosmos',
        email: EMAIL,
        codeHash: sha256Hex('048213'),
        attempts: 0,
        status: WalletLoginCodeStatus.PENDING,
        expiresAt: new Date(NOW + 60_000),
      });
      await expect(
        service.verifyEmail({ claimToken: 't', code: '000000' }, FROM_APP),
      ).resolves.toEqual({ status: 'expired' });
      expect(prisma.walletLoginCode.update).not.toHaveBeenCalled();
    });

    it('sends the app’s code in its realm, under its name', async () => {
      const { service, prisma, mailer } = inApp();
      prisma.walletLoginCode.findFirst.mockResolvedValue(null);
      prisma.walletAccount.findUnique.mockResolvedValue(null);

      await service.startEmail({ email: EMAIL }, FROM_APP);

      expect(prisma.walletLoginCode.create.mock.calls[0][0].data.realm).toBe(
        APP_ID,
      );
      expect(prisma.walletAccount.findUnique.mock.calls[0][0].where).toEqual({
        realm_email: { realm: APP_ID, email: EMAIL },
      });
      expect(mailer.send.mock.calls[0][0].subject).toBe(
        'Your Acme sign-in code',
      );
      expect(mailer.send.mock.calls[0][0].html).not.toContain(
        'https://acme.example/logo.png',
      );
    });

    it('puts the app’s logo beside its name when the app has one to mail', async () => {
      const { service, prisma, mailer, walletApps } = inApp();
      walletApps.resolveForSignIn.mockResolvedValue({
        ...APP,
        emailLogoUrl: 'https://acme.example/logo.png',
      });
      prisma.walletLoginCode.findFirst.mockResolvedValue(null);
      prisma.walletAccount.findUnique.mockResolvedValue(null);

      await service.startEmail({ email: EMAIL }, FROM_APP);

      expect(mailer.send.mock.calls[0][0].html).toContain(
        '<img src="https://acme.example/logo.png"',
      );
    });

    it('refuses the email door to an app that did not enable it', async () => {
      const { service, walletApps } = inApp();
      walletApps.resolveForSignIn.mockResolvedValue({
        ...APP,
        methods: ['google'],
      });
      await expect(
        service.startEmail({ email: EMAIL }, FROM_APP),
      ).rejects.toMatchObject({ code: ApiErrorCode.WalletProviderUnavailable });
    });

    describe('finish', () => {
      const appBody = () => ({
        address: kp.publicKey(),
        signedAt: SIGNED_AT,
        signature: sign(
          finishMessage(EMAIL, kp.publicKey(), SIGNED_AT, 'stellar', APP_ID),
        ),
      });

      it('refuses a Cosmos Pay Wallet session inside an app', async () => {
        const { service, prisma } = inApp();
        await expect(
          service.finish(cosmosSession(), appBody(), FROM_APP),
        ).rejects.toMatchObject({ code: ApiErrorCode.WalletSessionInvalid });
        expect(prisma.walletAccount.upsert).not.toHaveBeenCalled();
      });

      it('refuses an app’s session in the Cosmos Pay Wallet', async () => {
        const { service, prisma } = makeService();
        await expect(
          service.finish(appSession(), appBody()),
        ).rejects.toMatchObject({ code: ApiErrorCode.WalletSessionInvalid });
        expect(prisma.walletAccount.upsert).not.toHaveBeenCalled();
      });

      it('refuses a signature made without the app line', async () => {
        const { service, prisma } = inApp();
        stubFetch({ signers: [] });
        await expect(
          service.finish(
            appSession(),
            {
              ...appBody(),
              signature: sign(finishMessage(EMAIL, kp.publicKey(), SIGNED_AT)),
            },
            FROM_APP,
          ),
        ).rejects.toMatchObject({ code: ApiErrorCode.WalletSignatureInvalid });
        expect(prisma.walletAccount.upsert).not.toHaveBeenCalled();
      });

      it('creates the account in the app’s realm and answers a token, never gateway keys', async () => {
        const { service, prisma, walletKeys, walletApps } = inApp();
        prisma.walletAccount.findUnique.mockResolvedValue(null);
        prisma.walletAccount.upsert.mockResolvedValue({
          id: 'acc_1',
          email: EMAIL,
          name: 'Ada',
          avatar: null,
          method: WalletAuthMethod.GOOGLE,
          chain: 'stellar',
          address: kp.publicKey(),
        });

        const done = await service.finish(appSession(), appBody(), FROM_APP);

        expect(prisma.walletAccount.upsert.mock.calls[0][0]).toMatchObject({
          where: { realm_email: { realm: APP_ID, email: EMAIL } },
          create: { realm: APP_ID },
        });
        expect(walletKeys.provision).not.toHaveBeenCalled();
        expect(walletApps.recordUser).toHaveBeenCalledWith(APP_ID, 'acc_1');
        expect(done).toEqual({
          status: 'ready',
          account: 'created',
          userId: 'appuser_1',
          identityToken: 'jwt',
          expiresInSeconds: 3600,
        });
        // The token is issued for the app, with its chains.
        expect(walletApps.issueIdentityToken.mock.calls[0][0]).toMatchObject({
          id: APP_ID,
          chains: ['stellar'],
        });
      });

      const solanaBody = () => {
        const address = encodeBase58(kp.rawPublicKey());
        return {
          chain: 'solana' as const,
          address,
          signedAt: SIGNED_AT,
          signature: encodeBase58(
            kp.sign(
              Buffer.from(
                finishMessage(EMAIL, address, SIGNED_AT, 'solana', APP_ID),
              ),
            ),
          ),
        };
      };

      it('refuses a new wallet on a chain the app does not offer', async () => {
        const { service, prisma } = inApp();
        prisma.walletAccount.findUnique.mockResolvedValue(null);
        await expect(
          service.finish(appSession(), solanaBody(), FROM_APP),
        ).rejects.toMatchObject({
          code: ApiErrorCode.WalletAppChainNotAllowed,
        });
        expect(prisma.walletAccount.upsert).not.toHaveBeenCalled();
      });

      it('still attaches a wallet the account already has, whatever its chain', async () => {
        const { service, prisma } = inApp();
        const address = encodeBase58(kp.rawPublicKey());
        // The app offered Solana once; its user's Solana wallet is kept.
        prisma.walletAccount.findUnique.mockResolvedValue({
          id: 'acc_1',
          chain: 'stellar',
          address: kp.publicKey(),
          backups: [{ chain: 'solana', address }],
        });
        prisma.walletAccount.upsert.mockResolvedValue({
          id: 'acc_1',
          email: EMAIL,
          name: 'Ada',
          avatar: null,
          method: WalletAuthMethod.GOOGLE,
          chain: 'stellar',
          address: kp.publicKey(),
        });
        await expect(
          service.finish(appSession(), solanaBody(), FROM_APP),
        ).resolves.toMatchObject({ status: 'ready', account: 'linked' });
      });

      // A Bitcoin wallet, signing as Bitcoin wallets sign a message (BIP-137).
      const btcKey = secp256k1.utils.randomSecretKey();
      const btcAddress = utxoAddressesOf(
        'btc',
        secp256k1.getPublicKey(btcKey, true),
      )[0];
      const btcBody = (app: string | null) => {
        const message = finishMessage(EMAIL, btcAddress, SIGNED_AT, 'btc', app);
        const sig = secp256k1.sign(
          utxoMessageDigest('btc', Buffer.from(message)),
          btcKey,
          { prehash: false, format: 'recovered' },
        );
        return {
          chain: 'btc' as const,
          address: btcAddress,
          signedAt: SIGNED_AT,
          // Header 31 + recovery id: a compressed key's P2PKH address.
          signature: Buffer.concat([
            Buffer.from([31 + sig[0]]),
            Buffer.from(sig.subarray(1)),
          ]).toString('base64'),
        };
      };

      it('attaches a wallet on any network the app offers, here Bitcoin', async () => {
        const { service, prisma, walletApps } = inApp();
        walletApps.resolveForSignIn.mockResolvedValue({
          ...APP,
          chains: ['stellar', 'btc'],
        });
        prisma.walletAccount.findUnique.mockResolvedValue(null);
        prisma.walletAccount.upsert.mockResolvedValue({
          id: 'acc_1',
          email: EMAIL,
          name: 'Ada',
          avatar: null,
          method: WalletAuthMethod.GOOGLE,
          chain: 'btc',
          address: btcAddress,
        });
        await expect(
          service.finish(appSession(), btcBody(APP_ID), FROM_APP),
        ).resolves.toMatchObject({ status: 'ready', account: 'created' });
        expect(
          prisma.walletAccount.upsert.mock.calls[0][0].create,
        ).toMatchObject({ realm: APP_ID, chain: 'btc', address: btcAddress });
      });

      it('refuses a Bitcoin signature made for another app', async () => {
        const { service, prisma, walletApps } = inApp();
        walletApps.resolveForSignIn.mockResolvedValue({
          ...APP,
          chains: ['btc'],
        });
        prisma.walletAccount.findUnique.mockResolvedValue(null);
        await expect(
          service.finish(
            appSession(),
            btcBody('app_ffffffffffffffffffffffff'),
            FROM_APP,
          ),
        ).rejects.toMatchObject({ code: ApiErrorCode.WalletSignatureInvalid });
        expect(prisma.walletAccount.upsert).not.toHaveBeenCalled();
      });

      it('refuses a wallet past the four chains in the Cosmos Pay Wallet', async () => {
        const { service, prisma } = makeService();
        await expect(
          service.finish(cosmosSession(), btcBody(null)),
        ).rejects.toMatchObject({ code: ApiErrorCode.ValidationFailed });
        expect(prisma.walletAccount.findUnique).not.toHaveBeenCalled();
        expect(prisma.walletAccount.upsert).not.toHaveBeenCalled();
      });
    });

    it('replaces only the app’s own box for the address', async () => {
      const { service, prisma } = inApp();
      prisma.walletBackup.findFirst.mockResolvedValue({ id: 'b_1' });
      prisma.walletBackup.update.mockResolvedValue({
        chain: 'stellar',
        address: kp.publicKey(),
        updatedAt: new Date(NOW),
      });
      await service.replaceBackupBox(
        {
          address: kp.publicKey(),
          box: BOX,
          signedAt: SIGNED_AT,
          signature: sign(
            backupMessage(kp.publicKey(), BOX, SIGNED_AT, 'stellar', APP_ID),
          ),
        },
        FROM_APP,
      );
      expect(prisma.walletBackup.findFirst).toHaveBeenCalledWith({
        where: {
          chain: 'stellar',
          address: kp.publicKey(),
          walletAccount: { realm: APP_ID },
        },
        select: { id: true },
      });
    });

    describe('replaceAddresses', () => {
      const solana = Keypair.random();
      const solanaAddress = encodeBase58(solana.rawPublicKey());
      const addressesBody = (app: string | null) => {
        const message = addressesMessage(
          kp.publicKey(),
          [{ chain: 'solana', address: solanaAddress }],
          SIGNED_AT,
          'stellar',
          app,
        );
        return {
          account: kp.publicKey(),
          signedAt: SIGNED_AT,
          signature: sign(message),
          addresses: [
            {
              chain: 'solana' as const,
              address: solanaAddress,
              signature: encodeBase58(solana.sign(Buffer.from(message))),
            },
          ],
        };
      };

      it('stores the addresses on the app’s own accounts only', async () => {
        const { service, prisma } = inApp();
        prisma.walletAccount.findMany.mockResolvedValue([{ id: 'acc_app' }]);
        await expect(
          service.replaceAddresses(addressesBody(APP_ID), FROM_APP),
        ).resolves.toEqual({ stored: 1 });
        expect(prisma.walletAccount.findMany.mock.calls[0][0].where).toEqual({
          realm: APP_ID,
          chain: 'stellar',
          address: kp.publicKey(),
        });
      });

      it('refuses signatures made outside the app', async () => {
        const { service, prisma } = inApp();
        stubFetch({ signers: [] });
        await expect(
          service.replaceAddresses(addressesBody(null), FROM_APP),
        ).rejects.toMatchObject({ code: ApiErrorCode.WalletSignatureInvalid });
        expect(prisma.walletAccount.findMany).not.toHaveBeenCalled();
      });
    });

    describe('renewAppToken', () => {
      const renewBody = (message?: string) => ({
        address: kp.publicKey(),
        signedAt: SIGNED_AT,
        signature: sign(
          message ?? appSessionMessage(APP_ID, kp.publicKey(), SIGNED_AT),
        ),
      });

      it('is for wallet apps only', async () => {
        const { service } = makeService();
        await expect(service.renewAppToken(renewBody())).rejects.toMatchObject({
          code: ApiErrorCode.WalletAppUnavailable,
        });
      });

      it('renews with a signature by a wallet the account holds in the app', async () => {
        const { service, prisma, walletApps } = inApp();
        prisma.walletAccount.findFirst.mockResolvedValue({
          id: 'acc_1',
          email: EMAIL,
          name: 'Ada',
          avatar: null,
          method: WalletAuthMethod.EMAIL,
          chain: 'stellar',
          address: kp.publicKey(),
          backups: [],
        });

        await expect(
          service.renewAppToken(renewBody(), FROM_APP),
        ).resolves.toEqual({
          status: 'ok',
          userId: 'appuser_1',
          identityToken: 'jwt',
          expiresInSeconds: 3600,
        });
        expect(prisma.walletAccount.findFirst.mock.calls[0][0].where).toEqual({
          realm: APP_ID,
          OR: [
            { chain: 'stellar', address: kp.publicKey() },
            {
              backups: { some: { chain: 'stellar', address: kp.publicKey() } },
            },
          ],
        });
        expect(walletApps.recordUser).toHaveBeenCalledWith(APP_ID, 'acc_1');
      });

      it('checks the signature before it looks anything up', async () => {
        const { service, prisma } = inApp();
        stubFetch({ signers: [] });
        await expect(
          service.renewAppToken(
            renewBody(finishMessage(EMAIL, kp.publicKey(), SIGNED_AT)),
            FROM_APP,
          ),
        ).rejects.toMatchObject({ code: ApiErrorCode.WalletSignatureInvalid });
        expect(prisma.walletAccount.findFirst).not.toHaveBeenCalled();
      });

      it('answers 404 for a wallet with no account in the app', async () => {
        const { service, prisma } = inApp();
        prisma.walletAccount.findFirst.mockResolvedValue(null);
        await expect(
          service.renewAppToken(renewBody(), FROM_APP),
        ).rejects.toMatchObject({ code: ApiErrorCode.WalletAccountMismatch });
      });
    });

    it('never sponsors a recovery setup for an app’s session', async () => {
      const { service } = makeService({
        sponsor: { ...SETTINGS.sponsor, secret: Keypair.random().secret() },
      });
      await expect(
        service.sponsorRecoverySetup(appSession(), {
          stellarAddress: ADDRESS,
          signers: [OTHER_ADDRESS, Keypair.random().publicKey()],
          signedAt: SIGNED_AT,
          signature: 'x',
        }),
      ).rejects.toMatchObject({
        code: ApiErrorCode.WalletRecoverySetupRefused,
      });
    });
  });
});
