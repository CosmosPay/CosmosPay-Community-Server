import {
  appIdOfRealm,
  chainListProblems,
  distinct,
  isWalletAppId,
  knownChains,
  knownMethods,
  mailableLogoUrl,
  newWalletAppId,
  originAllowed,
  originListProblems,
  originProblem,
  realmOf,
  returnUrlListProblems,
} from '@/wallet-apps/wallet-app-rules';
import { COSMOS_REALM } from '@/wallet-apps/wallet-apps.constants';

describe('wallet-app-rules', () => {
  describe('app ids', () => {
    it('mints ids of the shape the lookups accept', () => {
      const id = newWalletAppId();
      expect(id).toMatch(/^app_[0-9a-f]{24}$/);
      expect(isWalletAppId(id)).toBe(true);
      expect(newWalletAppId()).not.toBe(id);
    });

    it.each([
      ['cosmos'],
      ['app_'],
      ['app_XYZ'],
      ['app_0123456789abcdef0123456'],
      ["app_0123456789abcdef01234567' OR 1=1"],
      [''],
    ])('refuses %j before any lookup', (value) => {
      expect(isWalletAppId(value)).toBe(false);
    });

    it('refuses what is not a string', () => {
      expect(isWalletAppId(undefined)).toBe(false);
      expect(isWalletAppId(42)).toBe(false);
    });
  });

  describe('realms', () => {
    it('names the Cosmos Pay Wallet realm when there is no app', () => {
      expect(realmOf(null)).toBe(COSMOS_REALM);
      expect(appIdOfRealm(COSMOS_REALM)).toBeNull();
    });

    it('uses the app id as the realm', () => {
      const id = 'app_0123456789abcdef01234567';
      expect(realmOf({ id })).toBe(id);
      expect(appIdOfRealm(id)).toBe(id);
    });

    it('can never collide: no app id is the Cosmos realm', () => {
      expect(isWalletAppId(COSMOS_REALM)).toBe(false);
    });
  });

  describe('origins', () => {
    it.each([
      ['https://acme.example'],
      ['https://app.acme.example:8443'],
      ['http://localhost:5173'],
      ['http://127.0.0.1:3000'],
      ['http://[::1]:8080'],
    ])('accepts %s', (value) => {
      expect(originProblem(value)).toBeNull();
    });

    it.each([
      ['https://acme.example/', 'not an origin'],
      ['https://acme.example/login', 'not an origin'],
      ['https://acme.example?x=1', 'not an origin'],
      ['http://acme.example', 'plain http'],
      ['ftp://acme.example', 'not http or https'],
      ['acme.example', 'not an absolute URL'],
      ['https://ACME.example', 'not an origin'],
      [`https://${'a'.repeat(200)}.example`, 'too long'],
    ])('refuses %s', (value, problem) => {
      expect(originProblem(value)).toContain(problem);
    });

    it('matches the Origin header exactly, never by suffix or prefix', () => {
      const allowed = ['https://acme.example'];
      expect(originAllowed('https://acme.example', allowed)).toBe(true);
      expect(originAllowed('https://evil.acme.example', allowed)).toBe(false);
      expect(originAllowed('https://acme.example.evil', allowed)).toBe(false);
      expect(originAllowed('http://acme.example', allowed)).toBe(false);
      expect(originAllowed('https://acme.example:443', allowed)).toBe(false);
    });

    describe('the logo the sign-in email may show', () => {
      const proven = 'https://acme.example';

      it('shows an https logo on the domain that proved it is the app’s', () => {
        expect(
          mailableLogoUrl('https://acme.example/brand/logo.png?v=2', proven),
        ).toBe('https://acme.example/brand/logo.png?v=2');
      });

      it('shows nothing from a domain that never proved it, whatever the origins say', () => {
        // The developer types `allowedOrigins`: listing a bank's site there
        // proves nothing, so an unproven logo is never mailed.
        expect(
          mailableLogoUrl('https://acme.example/logo.png', null),
        ).toBeNull();
        expect(
          mailableLogoUrl('https://acme.example/logo.png', undefined),
        ).toBeNull();
      });

      it.each([
        ['another site', 'https://bank.example/logo.png'],
        ['a subdomain of the proven one', 'https://cdn.acme.example/logo.png'],
        ['a lookalike host', 'https://acme.example.evil/logo.png'],
        ['another port', 'https://acme.example:8443/logo.png'],
        ['plain http', 'http://acme.example/logo.png'],
        ['credentials in the URL', 'https://user:pass@acme.example/logo.png'],
        ['a data URL', 'data:image/png;base64,AAAA'],
        ['something that is not a URL', 'logo.png'],
      ])('keeps out a logo on %s', (_, logo) => {
        expect(mailableLogoUrl(logo, proven)).toBeNull();
      });

      it('keeps out an app with no logo, and an overlong one', () => {
        expect(mailableLogoUrl(null, proven)).toBeNull();
        expect(mailableLogoUrl(undefined, proven)).toBeNull();
        expect(mailableLogoUrl('', proven)).toBeNull();
        expect(
          mailableLogoUrl(
            `https://acme.example/${'a'.repeat(600)}.png`,
            proven,
          ),
        ).toBeNull();
      });
    });

    it('refuses a request with no Origin, or the opaque `null` one', () => {
      expect(originAllowed(undefined, ['https://acme.example'])).toBe(false);
      expect(originAllowed('null', ['null'])).toBe(false);
    });

    it('names every bad entry of a list', () => {
      expect(
        originListProblems(['https://ok.example', 'http://bad.example', 'x']),
      ).toEqual([
        'allowedOrigins entry "http://bad.example" is plain http off localhost (use https)',
        'allowedOrigins entry "x" is not an absolute URL',
      ]);
    });
  });

  describe('return URLs', () => {
    it('applies the deployment rules to an app’s list', () => {
      expect(
        returnUrlListProblems([
          'https://acme.example/auth/done',
          'javascript:alert(1)',
          'https://acme.example/done#x',
        ]),
      ).toHaveLength(2);
    });
  });

  describe('methods and lists', () => {
    it('keeps known methods in canonical order and drops the rest', () => {
      expect(knownMethods(['email', 'myspace', 'google', 'x'])).toEqual([
        'google',
        'email',
        'x',
      ]);
    });

    it('drops repeats and blanks', () => {
      expect(distinct(['a', ' a ', '', 'b', 'a'])).toEqual(['a', 'b']);
    });

    it('keeps known wallet chains in the service’s order and drops the rest', () => {
      expect(knownChains(['tron', 'aleo', 'eth', 'stellar', 'nope'])).toEqual([
        'stellar',
        'eth',
        'tron',
      ]);
    });

    it('holds a shared app to the Cosmos Pay Wallet’s four chains', () => {
      expect(chainListProblems(['stellar', 'btc', 'tron'], false)).toEqual([]);
      expect(chainListProblems(['stellar', 'arc'], true)).toEqual([]);
      expect(chainListProblems(['stellar', 'btc', 'tron'], true)).toEqual([
        expect.stringContaining('remove btc, tron'),
      ]);
    });
  });
});
