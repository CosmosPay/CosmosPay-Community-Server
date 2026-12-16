import { FALLBACK_CODE_MINUTES } from '@/mailer/mailer.constants';
import {
  codeBox,
  emailLayout,
  type EmailFooter,
  eyebrow,
  heading,
  markEyebrow,
  notice,
  paragraph,
  steps,
  tokenBox,
} from '@/mailer/cosmos-email';

/**
 * The wallet emails this service sends: the sign-in code, a recovery server's
 * code and an alias recovery token. Pure functions, so a spec can render them
 * without a container. They use the shared Cosmos email design
 * (`@/mailer/cosmos-email`), the same kit as the developer platform and the
 * explorer.
 *
 * The code never goes in the subject or the preheader: those are what a locked
 * phone shows on its notification.
 */

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

/** Minutes left until `expiresAt`, for the copy only; never below one. */
export function minutesUntil(expiresAt: Date, now = Date.now()): number {
  const at = expiresAt.getTime();
  return Number.isFinite(at)
    ? Math.max(1, Math.round((at - now) / 60_000))
    : FALLBACK_CODE_MINUTES;
}

const PRIVACY = {
  label: 'Privacy and terms',
  href: 'https://cosmospay.lat/tos',
};

function footer(reason: string): EmailFooter {
  return { reason, links: [PRIVACY] };
}

/** `**` is the copy's only markup; a name someone typed must not toggle bold. */
function plain(s: string): string {
  return s.replace(/\*\*/g, '*\u200b*');
}

/** The wallet sign-in code (`POST /v1/wallet/auth/email/start`). */
export function renderLoginCodeEmail(v: {
  name: string;
  code: string;
  minutes: number;
  /**
   * The wallet app the person is signing in to, when it is one. The email then
   * names the app and says the sign-in is run by Cosmos, so a person who never
   * heard of Cosmos knows why the code came from it.
   */
  appName?: string | null;
  /**
   * The app's logo, shown beside its name. Only what `mailableLogoUrl` let through:
   * https, on one of the app's origins.
   */
  appLogoUrl?: string | null;
}): RenderedEmail {
  if (v.appName) return renderAppLoginCodeEmail({ ...v, appName: v.appName });
  const subject = 'Your Cosmos Pay Wallet sign-in code';
  const html = emailLayout(
    {
      lang: 'en',
      title: subject,
      preheader: `It expires in ${v.minutes} minutes. Never share it.`,
      label: 'Wallet',
      footer: footer(
        'You received this email because someone asked for a code to sign in to Cosmos Pay Wallet with this address.',
      ),
    },
    eyebrow('Sign-in') +
      heading('Your sign-in code') +
      paragraph(
        `Hi ${plain(v.name)}, use this code to sign in to **Cosmos Pay Wallet**.`,
      ) +
      codeBox(
        v.code,
        `It expires in ${v.minutes} minutes and can be used once.`,
      ) +
      notice(
        "Didn't try to sign in?",
        'Ignore this email: nobody gets in without the code. Never share it, not even with someone who says they are from Cosmos Pay.',
      ),
  );
  const text = [
    `Hi ${v.name},`,
    '',
    'Use this code to sign in to Cosmos Pay Wallet:',
    '',
    `    ${v.code}`,
    '',
    `This code expires in ${v.minutes} minutes and can be used once. If you didn't try to sign in,`,
    'ignore this email: nobody gets in without the code. Never share it.',
    '',
    'Cosmos Pay',
  ].join('\n');
  return { subject, html, text };
}

/**
 * The sign-in code for a wallet app's user: the app's name up front, Cosmos Pay
 * as who runs the sign-in. The app's name is whatever its developer typed, so it
 * goes through `plain` like a person's name.
 */
function renderAppLoginCodeEmail(v: {
  name: string;
  code: string;
  minutes: number;
  appName: string;
  appLogoUrl?: string | null;
}): RenderedEmail {
  const app = plain(v.appName);
  const subject = `Your ${v.appName} sign-in code`;
  const html = emailLayout(
    {
      lang: 'en',
      title: subject,
      preheader: `It expires in ${v.minutes} minutes. Never share it.`,
      label: 'Sign-in',
      footer: footer(
        `You received this email because someone asked for a code to sign in to ${app} with this address. Sign-in for ${app} is provided by Cosmos Pay.`,
      ),
    },
    (v.appLogoUrl ? markEyebrow(v.appName, v.appLogoUrl) : eyebrow(v.appName)) +
      heading('Your sign-in code') +
      paragraph(
        `Hi ${plain(v.name)}, use this code to sign in to **${app}**.`,
      ) +
      codeBox(
        v.code,
        `It expires in ${v.minutes} minutes and can be used once.`,
      ) +
      notice(
        "Didn't try to sign in?",
        `Ignore this email: nobody gets in without the code. Never share it, not even with someone who says they are from ${app} or Cosmos Pay.`,
      ),
  );
  const text = [
    `Hi ${v.name},`,
    '',
    `Use this code to sign in to ${v.appName}:`,
    '',
    `    ${v.code}`,
    '',
    `This code expires in ${v.minutes} minutes and can be used once. If you didn't try to sign in,`,
    `ignore this email: nobody gets in without the code. Never share it, not even with ${v.appName}.`,
    '',
    `Sign-in for ${v.appName} is provided by Cosmos Pay.`,
  ].join('\n');
  return { subject, html, text };
}

/**
 * An alias recovery token (`POST /v1/aliases/:name/recovery`).
 *
 * The token is half of what moves a payment handle, and every payment sent to
 * it, to a new key, so the copy tells someone who did not ask to share nothing.
 */
export function renderAliasRecoveryEmail(v: {
  name: string;
  token: string;
  minutes: number;
}): RenderedEmail {
  const subject = 'Recover your Cosmos Pay payment alias';
  const name = plain(v.name);
  const html = emailLayout(
    {
      lang: 'en',
      title: subject,
      preheader: `Paste the token into your wallet. It expires in ${v.minutes} minutes.`,
      label: 'Wallet',
      footer: footer(
        `You received this email because the alias ${name} is registered with this address.`,
      ),
    },
    eyebrow('Payment alias') +
      heading('Recover your alias') +
      paragraph(
        `Someone asked to recover the alias **${name}**, registered to this email. Paste this token into your wallet, together with the new address that should receive the payments sent to this alias.`,
      ) +
      tokenBox(
        v.token,
        `It expires in ${v.minutes} minutes and can be used once.`,
      ) +
      notice(
        "Didn't ask for this?",
        'Ignore this email and **do not share the token**. Whoever uses it takes the payments sent to this alias.',
      ),
  );
  const text = [
    'Hi,',
    '',
    `Someone asked to recover the alias "${v.name}", which is registered to this email.`,
    'Paste this token into your wallet, with the new address that should receive payments:',
    '',
    `    ${v.token}`,
    '',
    `It expires in ${v.minutes} minutes and can be used once. If you did not ask to recover`,
    'this alias, ignore this email and do not share the token with anyone. Whoever uses it',
    'takes the payments sent to this name.',
    '',
    'Cosmos Pay',
  ].join('\n');
  return { subject, html, text };
}

/**
 * A recovery server's code (SEP-30, roles `a` and `b`).
 *
 * The copy names WHICH server sent it and shows that the other one sends its
 * own: the person receives two of these with different codes, and a second one
 * must read as expected rather than as a glitch, or as a phisher's "use this
 * one instead". It also tells someone who did not ask to share nothing: a
 * recovery code is half of what re-keys a wallet.
 */
export function renderRecoveryCodeEmail(v: {
  role: 'a' | 'b';
  code: string;
  minutes: number;
}): RenderedEmail {
  const server = v.role === 'a' ? 'A' : 'B';
  const other = server === 'A' ? 'B' : 'A';
  const subject = `Your Cosmos Pay Wallet recovery code (server ${server})`;
  const step = (mark: 'A' | 'B') => ({
    mark,
    title: `Server ${mark}`,
    caption: mark === server ? 'This email' : 'Another email',
    active: mark === server,
  });
  const html = emailLayout(
    {
      lang: 'en',
      title: subject,
      preheader: `The wallet needs this code and the one from server ${other}.`,
      label: 'Wallet',
      footer: footer(
        'You received this email because this address is registered to recover a Cosmos wallet.',
      ),
    },
    eyebrow(`Wallet recovery · Server ${server}`) +
      heading('Your recovery code') +
      paragraph(
        'Someone asked to **recover a Cosmos wallet** registered to this email. Recovery uses two independent servers and each one sends its own code, so you will get a second email with a different code. The wallet needs both.',
      ) +
      steps([step('A'), step('B')]) +
      codeBox(
        v.code,
        `It expires in ${v.minutes} minutes and can be used once.`,
      ) +
      notice(
        "Didn't ask to recover a wallet?",
        'Ignore this email and **do not share the code** with anyone, not even someone who says they are from Cosmos Pay.',
      ),
  );
  const text = [
    'Hi,',
    '',
    'Someone asked to recover a Cosmos wallet registered to this email address.',
    `This code is from recovery server ${server}:`,
    '',
    `    ${v.code}`,
    '',
    'Recovery uses two independent servers and each one sends its own code, so you will',
    'receive a second email with a different code. The wallet needs both.',
    '',
    `This code expires in ${v.minutes} minutes and can be used once.`,
    'If you did not ask to recover a wallet, ignore this email and do not share the code',
    'with anyone, including anyone claiming to be Cosmos Pay.',
    '',
    'Cosmos Pay',
  ].join('\n');
  return { subject, html, text };
}
