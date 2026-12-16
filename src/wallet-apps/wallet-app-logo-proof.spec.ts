import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';

jest.mock('node:https', () => ({
  __esModule: true,
  request: jest.fn(),
}));

import { request as httpsRequest } from 'node:https';
import {
  logoProofUrl,
  proofNamesApp,
  WalletAppLogoProof,
} from '@/wallet-apps/wallet-app-logo-proof';
import { WALLET_APP_LOGO_PROOF_MAX_BYTES } from '@/wallet-apps/wallet-apps.constants';

const APP_ID = 'app_0123456789abcdef01234567';
const LOGO = 'https://acme.example/brand/logo.png?v=2';
const PUBLIC_IP = '93.184.216.34';

type Answer = { statusCode: number; chunks?: Buffer[] } | Error;

/**
 * Stands in for `https.request`: records the options the reader chose and plays
 * a canned answer, so what is fetched, and from which address, is asserted
 * without opening a socket.
 */
function stubHttps(answer: Answer) {
  const calls: { options: any }[] = [];
  (httpsRequest as unknown as jest.Mock).mockImplementation(
    (options: any, callback: (res: any) => void) => {
      const req = new EventEmitter() as EventEmitter & { end: () => void };
      req.end = () => {
        calls.push({ options });
        setImmediate(() => {
          if (answer instanceof Error) {
            req.emit('error', answer);
            return;
          }
          const res = Readable.from(answer.chunks ?? []) as Readable & {
            statusCode?: number;
          };
          res.statusCode = answer.statusCode;
          callback(res);
        });
      };
      return req;
    },
  );
  return calls;
}

const json = (value: unknown) => [Buffer.from(JSON.stringify(value))];

function makeProof(addresses: string[] = [PUBLIC_IP]) {
  const proof = new WalletAppLogoProof();
  const lookup = jest.fn().mockResolvedValue(addresses);
  proof.replaceDnsLookup(lookup);
  return { proof, lookup };
}

describe('WalletAppLogoProof', () => {
  beforeEach(() => (httpsRequest as unknown as jest.Mock).mockReset());

  describe('logoProofUrl', () => {
    it('is the well-known file on the logo’s own origin, port included', () => {
      expect(logoProofUrl(LOGO)).toBe(
        'https://acme.example/.well-known/cosmos-pay.json',
      );
      expect(logoProofUrl('https://acme.example:8443/l.png')).toBe(
        'https://acme.example:8443/.well-known/cosmos-pay.json',
      );
    });

    it.each([
      ['plain http', 'http://acme.example/logo.png'],
      ['credentials', 'https://user:pass@acme.example/logo.png'],
      ['a data URL', 'data:image/png;base64,AAAA'],
      ['not a URL', 'logo.png'],
    ])('has none for a logo with %s', (_, logo) => {
      expect(logoProofUrl(logo)).toBeNull();
    });
  });

  describe('proofNamesApp', () => {
    it('accepts a file naming the app among others', () => {
      expect(
        proofNamesApp(
          JSON.stringify({ walletApps: ['app_x', APP_ID] }),
          APP_ID,
        ),
      ).toBe(true);
    });

    it.each([
      ['another app only', JSON.stringify({ walletApps: ['app_other'] })],
      ['the id as a prefix', JSON.stringify({ walletApps: [`${APP_ID}0`] })],
      ['the id outside the list', JSON.stringify({ app: APP_ID })],
      ['a string, not a list', JSON.stringify({ walletApps: APP_ID })],
      ['a bare list', JSON.stringify([APP_ID])],
      ['not JSON', `walletApps: ${APP_ID}`],
      ['null', 'null'],
    ])('refuses %s', (_, body) => {
      expect(proofNamesApp(body, APP_ID)).toBe(false);
    });
  });

  describe('verify', () => {
    it('proves the logo’s origin when its file names the app, reading it from the checked address', async () => {
      const calls = stubHttps({
        statusCode: 200,
        chunks: json({ walletApps: [APP_ID] }),
      });
      const { proof, lookup } = makeProof();

      await expect(proof.verify(LOGO, APP_ID)).resolves.toBe(
        'https://acme.example',
      );

      expect(lookup).toHaveBeenCalledWith('acme.example');
      const { options } = calls[0];
      expect(options.method).toBe('GET');
      expect(options.host).toBe('acme.example');
      expect(options.servername).toBe('acme.example');
      expect(options.path).toBe('/.well-known/cosmos-pay.json');
      expect(options.headers['user-agent']).toBe('CosmosPay/1.0');
      // Certificate checks untouched, no pooled socket.
      expect(options.rejectUnauthorized).toBeUndefined();
      expect(options.agent).toBe(false);
      // The socket goes to the address that was checked, never a new lookup.
      const pinned = await new Promise<string>((resolve) =>
        options.lookup('acme.example', {}, (_e: unknown, address: string) =>
          resolve(address),
        ),
      );
      expect(pinned).toBe(PUBLIC_IP);
    });

    it.each([
      ['loopback', '127.0.0.1'],
      ['a private network', '10.0.4.7'],
      ['cloud metadata', '169.254.169.254'],
      ['IPv6 loopback', '::1'],
    ])(
      'never fetches from a domain that resolves to %s',
      async (_, address) => {
        stubHttps({ statusCode: 200, chunks: json({ walletApps: [APP_ID] }) });
        const { proof } = makeProof([address]);
        await expect(proof.verify(LOGO, APP_ID)).resolves.toBeNull();
        expect(httpsRequest).not.toHaveBeenCalled();
      },
    );

    it('asks nothing of a logo that cannot have a proof', async () => {
      const { proof, lookup } = makeProof();
      await expect(
        proof.verify('http://acme.example/logo.png', APP_ID),
      ).resolves.toBeNull();
      expect(lookup).not.toHaveBeenCalled();
      expect(httpsRequest).not.toHaveBeenCalled();
    });

    it.each<[string, Answer]>([
      [
        'a redirect, which is never followed',
        { statusCode: 302, chunks: json({ walletApps: [APP_ID] }) },
      ],
      ['a missing file', { statusCode: 404 }],
      [
        'a file naming another app',
        { statusCode: 200, chunks: json({ walletApps: ['app_other'] }) },
      ],
      [
        'a file past the size limit',
        {
          statusCode: 200,
          chunks: [
            Buffer.from(
              `{"walletApps":["${APP_ID}"],"pad":"${'a'.repeat(WALLET_APP_LOGO_PROOF_MAX_BYTES)}"}`,
            ),
          ],
        },
      ],
      ['a connection that fails', new Error('ECONNRESET')],
    ])('proves nothing on %s, and never throws', async (_, answer) => {
      stubHttps(answer);
      const { proof } = makeProof();
      await expect(proof.verify(LOGO, APP_ID)).resolves.toBeNull();
    });

    it('proves nothing when the name does not resolve', async () => {
      const proof = new WalletAppLogoProof();
      proof.replaceDnsLookup(
        jest.fn().mockRejectedValue(new Error('ENOTFOUND')),
      );
      await expect(proof.verify(LOGO, APP_ID)).resolves.toBeNull();
      expect(httpsRequest).not.toHaveBeenCalled();
    });
  });
});
