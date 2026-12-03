import type { AppConfig } from '@/config/configuration';

type MercadoPagoConfig = AppConfig['mercadoPago'];

/** Whether the plugin can serve anything: an application, a way back to it, and a key to keep tokens with. */
export function isMercadoPagoConfigured(config: MercadoPagoConfig): boolean {
  return Boolean(
    config.clientId &&
    config.clientSecret &&
    config.publicBaseUrl &&
    config.tokenEncryptionKey,
  );
}

/**
 * Checked when the plugin boots, so a deployment that does not enable it is
 * not held to variables it never reads. Throws on what cannot be made safe:
 * the token key reused as another boundary secret (one leak would open both),
 * or a public URL that is not https (the partner sends the authorization code
 * to it). Answers what merely leaves the plugin off, for the boot log.
 */
export function assertMercadoPagoConfig(
  config: MercadoPagoConfig,
  otherSecrets: readonly string[],
): string[] {
  if (
    config.tokenEncryptionKey &&
    otherSecrets.some((secret) => secret === config.tokenEncryptionKey)
  ) {
    throw new Error(
      'MERCADOPAGO_TOKEN_ENCRYPTION_KEY is the value of another secret of this deployment: ' +
        'it seals the merchants’ tokens, so give it a value of its own.',
    );
  }
  if (
    config.publicBaseUrl &&
    !config.publicBaseUrl.toLowerCase().startsWith('https://')
  ) {
    throw new Error(
      'MERCADOPAGO_PUBLIC_BASE_URL must be https: the partner sends the authorization code to it.',
    );
  }
  if (isMercadoPagoConfigured(config)) {
    return config.webhookSecret
      ? []
      : [
          'MERCADOPAGO_WEBHOOK_SECRET is unset: notifications are taken as hints only ' +
            '(each is checked against the partner’s own record anyway).',
        ];
  }
  return [
    'mercadopago is enabled but MERCADOPAGO_CLIENT_ID, MERCADOPAGO_CLIENT_SECRET, ' +
      'MERCADOPAGO_PUBLIC_BASE_URL and MERCADOPAGO_TOKEN_ENCRYPTION_KEY are not all set: ' +
      'the local wallet routes answer 503 and no session offers the method.',
  ];
}
