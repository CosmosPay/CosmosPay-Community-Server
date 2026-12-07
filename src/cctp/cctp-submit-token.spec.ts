import {
  submitToken,
  submitTokenKey,
  submitTokenMatches,
} from '@/cctp/cctp-submit-token';

const HASH = '117f0dc0595c61fad32e8c0325f9f39269ab79e23e62b64421f706c854990f4d';
const OTHER_HASH = 'ab'.repeat(32);

describe('submit tokens', () => {
  const key = submitTokenKey('spec-gateway-secret-spec-gateway-secret');

  it('derives a 32-byte key, refusing an empty secret', () => {
    expect(key).toHaveLength(32);
    expect(submitTokenKey('another-secret')).not.toEqual(key);
    expect(() => submitTokenKey('')).toThrow();
  });

  it('is a 43-character base64url MAC, the same for the same input', () => {
    const token = submitToken(key, 'cosmos_public', HASH);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(submitToken(key, 'cosmos_public', HASH)).toBe(token);
  });

  it('matches only its own consumer, transaction and key', () => {
    const token = submitToken(key, 'cosmos_public', HASH);
    expect(submitTokenMatches(key, 'cosmos_public', HASH, token)).toBe(true);
    expect(submitTokenMatches(key, 'merchant_a', HASH, token)).toBe(false);
    expect(submitTokenMatches(key, 'cosmos_public', OTHER_HASH, token)).toBe(
      false,
    );
    expect(
      submitTokenMatches(
        submitTokenKey('another-secret'),
        'cosmos_public',
        HASH,
        token,
      ),
    ).toBe(false);
  });

  it('refuses a missing, empty, short or altered token', () => {
    const token = submitToken(key, 'cosmos_public', HASH);
    const flip = (token[0] === 'A' ? 'B' : 'A') + token.slice(1);
    for (const presented of [undefined, '', token.slice(1), flip]) {
      expect(submitTokenMatches(key, 'cosmos_public', HASH, presented)).toBe(
        false,
      );
    }
  });
});
