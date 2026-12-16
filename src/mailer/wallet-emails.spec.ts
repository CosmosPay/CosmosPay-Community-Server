import { EMAIL_ASSETS } from '@/mailer/cosmos-email';
import {
  minutesUntil,
  renderAliasRecoveryEmail,
  renderLoginCodeEmail,
  renderRecoveryCodeEmail,
} from '@/mailer/wallet-emails';

describe('wallet emails', () => {
  it('puts the code in the body and never in the subject', () => {
    const msg = renderLoginCodeEmail({
      name: 'Ada',
      code: '123456',
      minutes: 10,
    });
    expect(msg.subject).not.toContain('123456');
    expect(msg.html).toContain('123456');
    expect(msg.text).toContain('123456');
    expect(msg.text).toContain('10 minutes');
  });

  it('escapes the display name, which the person chose', () => {
    const msg = renderLoginCodeEmail({
      name: '<script>alert(1)</script>',
      code: '123456',
      minutes: 10,
    });
    expect(msg.html).not.toContain('<script>');
    expect(msg.html).toContain('&lt;script&gt;');
  });

  it('names a wallet app and Cosmos Pay as who runs its sign-in', () => {
    const msg = renderLoginCodeEmail({
      name: 'Ada',
      code: '123456',
      minutes: 10,
      appName: 'Acme Rewards',
    });
    expect(msg.subject).toBe('Your Acme Rewards sign-in code');
    expect(msg.subject).not.toContain('123456');
    expect(msg.html).toContain('123456');
    expect(msg.html).toContain('Acme Rewards');
    expect(msg.html).toContain('provided by Cosmos Pay');
    expect(msg.html).not.toContain('Cosmos Pay Wallet');
    expect(msg.text).toContain('Use this code to sign in to Acme Rewards:');
    expect(msg.text).toContain(
      'Sign-in for Acme Rewards is provided by Cosmos Pay.',
    );
  });

  it('shows a wallet app’s logo beside its name, and only when given one', () => {
    const base = {
      name: 'Ada',
      code: '123456',
      minutes: 10,
      appName: 'Acme Rewards',
    };
    const plain = renderLoginCodeEmail(base);
    const branded = renderLoginCodeEmail({
      ...base,
      appLogoUrl: 'https://acme.example/logo.png',
    });
    expect(plain.html).not.toContain('acme.example/logo.png');
    expect(branded.html).toContain(
      '<img src="https://acme.example/logo.png" width="28" height="28" alt=""',
    );
    expect(branded.html).toContain('Acme Rewards');
    // The text part has no picture to show; it stays the same.
    expect(branded.text).toBe(plain.text);
    expect(branded.subject).toBe(plain.subject);
  });

  it('escapes the logo URL into its attribute', () => {
    const msg = renderLoginCodeEmail({
      name: 'Ada',
      code: '123456',
      minutes: 10,
      appName: 'Acme',
      appLogoUrl: 'https://acme.example/l.png?a="><script>x</script>',
    });
    expect(msg.html).not.toContain('"><script>');
    expect(msg.html).toContain('&quot;&gt;&lt;script&gt;');
  });

  it("escapes a wallet app's name and never lets it toggle bold", () => {
    const msg = renderLoginCodeEmail({
      name: 'Ada',
      code: '123456',
      minutes: 10,
      appName: '<img src=x onerror=alert(1)>**Free**',
    });
    expect(msg.html).not.toContain('<img src=x');
    expect(msg.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(msg.html).not.toMatch(/<strong[^>]*>Free<\/strong>/);
  });

  it('names which recovery server a code came from', () => {
    const a = renderRecoveryCodeEmail({
      role: 'a',
      code: '111111',
      minutes: 5,
    });
    const b = renderRecoveryCodeEmail({
      role: 'b',
      code: '222222',
      minutes: 5,
    });
    expect(a.subject).toContain('server A');
    expect(b.subject).toContain('server B');
    expect(a.subject).not.toContain('111111');
    expect(b.html).toContain('222222');
  });

  it('keeps codes and tokens out of the preheader a lock screen shows', () => {
    const login = renderLoginCodeEmail({
      name: 'Ada',
      code: '123456',
      minutes: 10,
    });
    const alias = renderAliasRecoveryEmail({
      name: 'ada.shop',
      token: 'rcv_secret_token_value',
      minutes: 30,
    });
    const preheader = (html: string) =>
      /<div style="display:none;[^>]*>([^<]*)/.exec(html)?.[1] ?? '';
    expect(preheader(login.html)).toContain('10 minutes');
    expect(preheader(login.html)).not.toContain('123456');
    expect(preheader(alias.html)).not.toContain('rcv_secret_token_value');
    expect(alias.html).toContain('rcv_secret_token_value');
  });

  it('does not let a display name switch bold on or off', () => {
    const msg = renderLoginCodeEmail({
      name: 'Ada** and **more',
      code: '123456',
      minutes: 10,
    });
    expect(msg.html.match(/<strong /g)).toHaveLength(1);
  });

  it('marks which of the two recovery servers sent the code', () => {
    const a = renderRecoveryCodeEmail({
      role: 'a',
      code: '111111',
      minutes: 5,
    });
    expect(a.html).toContain('Server A');
    expect(a.html).toContain('This email');
    expect(a.html).toContain('Another email');
    expect(a.html).toContain('server B');
  });

  it('loads the logo from the public brand folder', () => {
    const msg = renderLoginCodeEmail({ name: 'Ada', code: '1', minutes: 1 });
    expect(msg.html).toContain(`${EMAIL_ASSETS}logo-ink.png`);
    expect(msg.html).not.toContain('—');
  });

  it('quotes at least one minute, rounded', () => {
    const now = Date.parse('2026-01-01T00:00:00Z');
    expect(minutesUntil(new Date(now + 10 * 60_000), now)).toBe(10);
    expect(minutesUntil(new Date(now - 60_000), now)).toBe(1);
    expect(minutesUntil(new Date(Number.NaN), now)).toBe(15);
  });
});
