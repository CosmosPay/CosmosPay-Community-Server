import type {
  AppConfig,
  MantecaEnvironmentConfig,
  StellarNetwork,
} from '@/config/configuration';

type MantecaConfig = AppConfig['manteca'];

const NETWORKS: readonly StellarNetwork[] = ['public', 'testnet'];

/**
 * Whether one provider environment can serve anything: it can call the API
 * (its key) and tell the provider's webhooks from forgeries (its secret). A
 * verification whose status changes were never heard would read `onboarding`
 * forever, so neither half serves alone.
 */
export function isMantecaEnvironmentComplete(
  environment: MantecaEnvironmentConfig,
): boolean {
  return Boolean(environment.apiKey && environment.webhookSecret);
}

/** The networks local payments are served on. */
export function mantecaNetworks(config: MantecaConfig): StellarNetwork[] {
  return NETWORKS.filter((network) =>
    isMantecaEnvironmentComplete(config.environments[network]),
  );
}

/** The env var prefix of a network's environment. */
export function mantecaPrefixOf(network: StellarNetwork): string {
  return network === 'public' ? 'MANTECA_' : 'MANTECA_SANDBOX_';
}

/**
 * Checked when the plugin boots, so a deployment that does not enable it is
 * not held to variables it never reads. Throws on a configuration that cannot
 * be made safe (one secret would verify both networks' webhooks, so a sandbox
 * delivery could change a production record); answers what merely leaves a
 * network off, for the boot log.
 */
export function assertMantecaConfigConsistent(config: MantecaConfig): string[] {
  const { public: production, testnet: sandbox } = config.environments;
  if (
    production.webhookSecret &&
    production.webhookSecret === sandbox.webhookSecret
  ) {
    throw new Error(
      'MANTECA_WEBHOOK_SECRET and MANTECA_SANDBOX_WEBHOOK_SECRET are the same: the secret ' +
        'that verifies a delivery decides which network it may change. Register each ' +
        'environment with its own.',
    );
  }
  if (production.apiKey && production.apiKey === sandbox.apiKey) {
    throw new Error(
      'MANTECA_API_KEY and MANTECA_SANDBOX_API_KEY are the same: a production key would ' +
        'serve test-network requests. Use the sandbox key for the sandbox.',
    );
  }
  const notes: string[] = [];
  for (const network of NETWORKS) {
    const environment = config.environments[network];
    const started = Boolean(environment.apiKey || environment.webhookSecret);
    if (started && !isMantecaEnvironmentComplete(environment)) {
      notes.push(
        `${mantecaPrefixOf(network)}API_KEY and WEBHOOK_SECRET are not both set: ` +
          `no local payments on ${network}.`,
      );
    }
  }
  if (mantecaNetworks(config).length === 0) {
    notes.push(
      'manteca is enabled but no network has its API key and webhook secret: ' +
        'every local payments route answers 503.',
    );
  }
  return notes;
}
