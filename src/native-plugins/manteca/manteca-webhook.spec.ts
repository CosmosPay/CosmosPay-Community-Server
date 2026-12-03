import { createHmac } from 'node:crypto';
import {
  deliveryId,
  eventUser,
  keyNames,
  readEnvelope,
  signatureMatches,
  stableStringify,
  verifyingNetwork,
} from '@/native-plugins/manteca/manteca-webhook';

const SECRET = 'sandbox-webhook-secret-sandbox-webhook-secret';
const OTHER = 'production-webhook-secret-production-secret';

const hmac = (content: string, secret = SECRET) =>
  createHmac('sha256', secret).update(content).digest('hex');

describe('manteca webhook', () => {
  describe('stableStringify', () => {
    it('sorts every object’s keys at every depth and keeps array order', () => {
      expect(
        stableStringify({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: null } }),
      ).toBe('{"a":{"c":null,"d":[3,{"y":2,"z":1}]},"b":1}');
    });

    it('writes strings and numbers as JSON does', () => {
      expect(stableStringify({ s: 'a"bé', n: 1.5, t: true })).toBe(
        '{"n":1.5,"s":"a\\"bé","t":true}',
      );
    });
  });

  describe('signatureMatches', () => {
    const raw =
      '{"event":"USER_ONBOARDING_UPDATE","data":{"user":{"numberId":"7"}}}';
    const sorted = stableStringify(JSON.parse(raw));

    it('accepts the HMAC of the raw body', () => {
      expect(signatureMatches(Buffer.from(raw), hmac(raw), SECRET)).toBe(true);
    });

    it('accepts the HMAC of the key-sorted body, as the provider’s sample signs it', () => {
      expect(sorted).not.toBe(raw);
      expect(signatureMatches(Buffer.from(raw), hmac(sorted), SECRET)).toBe(
        true,
      );
    });

    it('accepts upper-case hex and surrounding whitespace', () => {
      expect(
        signatureMatches(
          Buffer.from(raw),
          ` ${hmac(raw).toUpperCase()} `,
          SECRET,
        ),
      ).toBe(true);
    });

    it('refuses another secret, an altered body, a missing or malformed signature, and an empty secret', () => {
      const body = Buffer.from(raw);
      expect(signatureMatches(body, hmac(raw, OTHER), SECRET)).toBe(false);
      expect(
        signatureMatches(Buffer.from(raw.replace('7', '8')), hmac(raw), SECRET),
      ).toBe(false);
      expect(signatureMatches(body, undefined, SECRET)).toBe(false);
      expect(signatureMatches(body, 'not-hex', SECRET)).toBe(false);
      expect(signatureMatches(body, hmac(raw).slice(2), SECRET)).toBe(false);
      expect(signatureMatches(body, hmac(raw, ''), '')).toBe(false);
    });

    it('checks a body that is not JSON against its raw bytes only', () => {
      const text = 'not json';
      expect(signatureMatches(Buffer.from(text), hmac(text), SECRET)).toBe(
        true,
      );
    });
  });

  describe('verifyingNetwork', () => {
    const raw = '{"event":"SYSTEM_NOTICE","data":{}}';
    const secrets = { public: OTHER, testnet: SECRET };

    it('answers the network whose secret signed the delivery', () => {
      expect(verifyingNetwork(Buffer.from(raw), hmac(raw), secrets)).toBe(
        'testnet',
      );
      expect(
        verifyingNetwork(Buffer.from(raw), hmac(raw, OTHER), secrets),
      ).toBe('public');
    });

    it('answers null when no configured secret verifies it, and never matches an unset one', () => {
      expect(
        verifyingNetwork(Buffer.from(raw), hmac(raw, 'x'.repeat(40)), secrets),
      ).toBeNull();
      expect(
        verifyingNetwork(Buffer.from(raw), hmac(raw, ''), {
          public: '',
          testnet: '',
        }),
      ).toBeNull();
    });
  });

  it('identifies a delivery by the SHA-256 of its body', () => {
    const a = deliveryId(Buffer.from('{"event":"A"}'));
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(deliveryId(Buffer.from('{"event":"A"}'))).toBe(a);
    expect(deliveryId(Buffer.from('{"event":"B"}'))).not.toBe(a);
  });

  describe('readEnvelope', () => {
    it('reads the event and its data', () => {
      expect(
        readEnvelope({ event: 'USER_ONBOARDING_UPDATE', data: { a: 1 } }),
      ).toEqual({ event: 'USER_ONBOARDING_UPDATE', data: { a: 1 } });
    });

    it('answers an empty data for a missing or non-object one', () => {
      expect(readEnvelope({ event: 'SYSTEM_NOTICE' })).toEqual({
        event: 'SYSTEM_NOTICE',
        data: {},
      });
      expect(readEnvelope({ event: 'SYSTEM_NOTICE', data: [1] })?.data).toEqual(
        {},
      );
    });

    it('refuses a body with no usable event name', () => {
      expect(readEnvelope(null)).toBeNull();
      expect(readEnvelope([])).toBeNull();
      expect(readEnvelope({ data: {} })).toBeNull();
      expect(readEnvelope({ event: 'lower_case' })).toBeNull();
      expect(readEnvelope({ event: `A${'B'.repeat(64)}` })).toBeNull();
    });
  });

  it('reads the user a user event reports, nested or not', () => {
    expect(eventUser({ user: { numberId: '1' }, updatedTasks: [] })).toEqual({
      numberId: '1',
    });
    expect(eventUser({ numberId: '2' })).toEqual({ numberId: '2' });
  });

  it('describes a payload by its key names only', () => {
    expect(keyNames({ user: { email: 'x@y.z', legalId: '1' }, n: 1 })).toBe(
      'user{email,legalId}, n',
    );
    expect(keyNames({})).toBe('(none)');
  });
});
