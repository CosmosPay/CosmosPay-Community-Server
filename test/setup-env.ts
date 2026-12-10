import 'reflect-metadata';

// Runs before any module (and thus before ConfigModule's env validation) loads.
process.env.APISIX_GATEWAY_SECRET = 'topsecret-topsecret-topsecret-topsecret';
// The shared public key's consumer, so the suites can identify it by name as
// well as by the forwarded role — PublicKeyGuard must match on either alone.
process.env.APISIX_PUBLIC_CONSUMER = 'cosmos_public';
process.env.DATABASE_URL = 'postgresql://x:x@localhost:5432/x';
process.env.NODE_ENV = 'test';
// The network a key with no environment header targets. CI has no .env and gets this default;
// pinned so a developer's .env cannot change which rows a suite's lists expect.
process.env.STELLAR_NETWORK = 'testnet';
process.env.STELLAR_SWAP_FEE_WALLET =
  'GARMB7W3FCR3GKIM3FLWVJASC2PUZ4VHUJZTNJVWWKNTCJNKO6TBCT76';
// Keep the on-chain observer off during tests (no Horizon polling).
process.env.OBSERVER_ENABLED = 'false';
// Same for the webhook delivery sweeper (no background redelivery attempts).
process.env.WEBHOOK_SWEEP_ENABLED = 'false';
// Keep request-log prune off during tests (no background deleteMany).
process.env.REQUEST_LOG_RETENTION_DAYS = '0';
// Keep the platform metrics job off during tests (no Horizon, registry or web traffic call).
process.env.PLATFORM_METRICS_ENABLED = 'false';
// And no web traffic token from a developer .env (dotenv never overwrites a set value).
process.env.PLATFORM_METRICS_CLOUDFLARE_API_TOKEN = '';
// No 1Click call at boot: a suite that mocks fetch would see the prefetch take its answer.
process.env.NEAR_INTENTS_TOKENS_PREFETCH = 'false';
// No analytics cache: the suites call the same figure several times with different rows.
process.env.ANALYTICS_CACHE_TTL_MS = '0';
// A fixture sandbox (public throwaway values, never funded): the networks route
// then answers the same on every machine, whatever the developer .env holds. No
// test-network RPC is reached: the observer is off (OBSERVER_ENABLED above).
process.env.SANDBOX_DEPOSIT_SEED = '5e'.repeat(32);
process.env.SANDBOX_TREASURY_PRIVATE_KEY = `0x${'5f'.repeat(32)}`;
process.env.SANDBOX_RPC_URLS = '';
process.env.SANDBOX_CUSD_ADDRESSES = '';
// ConfigModule still runs dotenv against the repo's .env, and dotenv does not
// overwrite values already in process.env — so a developer whose .env carries a
// real BLINDPAY_API_KEY would otherwise trip env validation ("BLINDPAY_
// INSTANCE_ID/WEBHOOK_SECRET required when BLINDPAY_API_KEY is set") and fail
// every suite locally while CI, which has no .env, stayed green. Pin all three
// so the suite is hermetic.
process.env.BLINDPAY_API_KEY = 'test-blindpay-key';
process.env.BLINDPAY_INSTANCE_ID = 'in_test';
// Real length: env validation refuses a Svix secret whose key decodes to fewer
// than SVIX_MIN_SECRET_BYTES, which the old `whsec_test` (3 bytes) did.
process.env.BLINDPAY_WEBHOOK_SECRET = `whsec_${Buffer.from(
  'e2e-blindpay-webhook-key',
).toString('base64')}`;
// The wallet return URL the callback suite redirects to. Pinned for the same
// reason as the BlindPay trio: a developer's .env may list others.
process.env.WALLET_AUTH_RETURN_URLS = 'cosmoswallet://auth/done';
// No Authentik: a developer's .env usually points at a local one, which would
// change what GET /v1/wallet/auth/providers reports here and nowhere in CI.
// Empty rather than deleted, because dotenv does not overwrite a set variable;
// all three, because identity-env refuses the trio half-configured.
process.env.WALLET_AUTH_OIDC_ISSUER = '';
process.env.WALLET_AUTH_OIDC_CLIENT_ID = '';
process.env.WALLET_AUTH_OIDC_CLIENT_SECRET = '';
// The Cosmos Explorer's own sign-in client, a fixture one: the explorer suite
// answers its discovery and key set itself, and a developer's .env may point at
// a real provider. Both, because identity-env refuses one without the other.
process.env.EXPLORER_OIDC_ISSUER =
  'https://auth.example.test/application/o/explorer/';
process.env.EXPLORER_OIDC_CLIENT_ID = 'explorer-e2e';
// No Authentik API token either: env validation refuses one without the issuer,
// and a developer's .env carries one to manage the wallet apps' own sources.
process.env.WALLET_AUTH_AUTHENTIK_API_TOKEN = '';
// Nor its sources: env validation refuses sources without the issuer.
process.env.WALLET_AUTH_OIDC_SOURCES = '';
// The key that seals a sign-in session token. Without it every route that seals or
// opens one answers 503 `misconfigured`, so a suite asserting how a bad token is
// refused would only ever see the missing configuration.
process.env.WALLET_AUTH_SESSION_SECRET =
  'e2e-wallet-session-secret-e2e-wallet-session-secret';
// Serve the example plugin preinstalled in plugins/, so the plugins suite goes
// through the real loader, signature check and registry. Pinned for the same
// reason as the rest: a developer's .env may enable others, or none.
process.env.PLUGINS_ENABLED =
  'example,blindpay,defindex,eldorado,koywe,manteca,trustless-work';
// No DeFindex key: the guards suite asserts `503 misconfigured`, and a developer's
// .env usually carries a real key, which would send the suites to DeFindex. The
// binding suite replaces DefindexClient instead. Empty rather than deleted, for
// the same dotenv reason as above.
process.env.DEFINDEX_API_KEY = '';
// No Trustless Work keys either, for the same reasons: the guards suite asserts
// `503 misconfigured`, and no suite may reach Trustless Work or sign with a key a
// developer's .env holds. Every variable of both sets, empty rather than deleted.
for (const network of ['TESTNET', 'MAINNET']) {
  for (const name of [
    'API_KEY',
    'PLATFORM_SECRET',
    'RESOLVER_SECRET',
    'OPS_RESOLVER',
    'DEPLOYER_CONTRACT',
    'CONTRACT_WASM_HASH',
  ]) {
    process.env[`TRUSTLESS_WORK_${name}_${network}`] = '';
  }
}
// No P2P direct flow unless a suite turns it on: a developer's .env may carry the
// API referral id and the session secret. Empty rather than deleted, for the same
// dotenv reason as above.
process.env.ELDORADO_API_REFERRAL_ID = '';
process.env.P2P_DIRECT_SESSION_SECRET = '';
process.env.PLUGINS_TRUSTED_KEYS = '';
process.env.PLUGINS_ALLOW_UNSIGNED = 'false';
// The shared public key GET /v1/public-key serves. Dev only, so the suite can see
// both answers: the key, and the 503 for an environment that publishes none.
process.env.PUBLIC_API_KEY_DEV = `dv_${'e'.repeat(64)}`;
process.env.PUBLIC_API_KEY_PROD = '';
// No sender and no APISIX admin: a developer's .env may point at real ones, and a
// suite must never send mail or write the gateway. Empty rather than deleted, for
// the same dotenv reason as above; in pairs, because identity-env refuses half.
process.env.MAIL_SMTP_HOST = '';
process.env.MAIL_FROM = '';
process.env.APISIX_ADMIN_URL = '';
process.env.APISIX_ADMIN_KEY = '';
// The at-rest key for stored wallet backups: required wherever a sign-in door is, and
// pinned so a developer's .env cannot change what the suites seal with.
process.env.WALLET_BACKUP_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString(
  'base64',
);
process.env.WALLET_BACKUP_ENCRYPTION_PREVIOUS_KEYS = '';
// Private payments (ZK payments): a fixed testnet set and no mainnet, so the suites see the same
// configuration everywhere. A developer's .env carries the real testnet
// deployment (scripts/zk/deploy-testnet.ts writes it there), and dotenv never
// overwrites a value already set, so these win. Mainnet is empty rather than
// deleted for the same reason.
process.env.ZK_PAYMENTS_TESTNET_RPC_URL = 'https://soroban-testnet.stellar.org';
process.env.ZK_PAYMENTS_TESTNET_TOKEN =
  'CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526';
process.env.ZK_PAYMENTS_TESTNET_AUDITOR_REGISTRY =
  'CABAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAFNSZ';
process.env.ZK_PAYMENTS_TESTNET_VERIFIER =
  'CABQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGAYDAMBQGCK3';
process.env.ZK_PAYMENTS_TESTNET_AUDITOR_SECRET = '0f'.repeat(32);
process.env.ZK_PAYMENTS_TESTNET_FEE_ACCOUNT =
  'GACQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKG7N';
process.env.ZK_PAYMENTS_TESTNET_DEPLOYED_LEDGER = '5387137';
for (const suffix of [
  'TOKEN',
  'AUDITOR_REGISTRY',
  'VERIFIER',
  'AUDITOR_SECRET',
  'FEE_ACCOUNT',
  'DEPLOYED_LEDGER',
  'RPC_URL',
]) {
  process.env[`ZK_PAYMENTS_MAINNET_${suffix}`] = '';
}
// Bank transfers (native plugin `koywe`): a fixture sandbox environment and no
// production one, so the suites reach only the sandbox host they answer
// themselves. Every variable pinned, empty rather than deleted, for the same
// dotenv reason as above.
process.env.KOYWE_API_URL = 'https://api.koywe.example';
process.env.KOYWE_API_KEY = '';
process.env.KOYWE_SECRET = '';
process.env.KOYWE_ORGANIZATION_ID = '';
process.env.KOYWE_MERCHANT_ID = '';
process.env.KOYWE_WEBHOOK_SECRET = '';
process.env.KOYWE_SANDBOX_API_URL = 'https://api-sandbox.koywe.example';
process.env.KOYWE_SANDBOX_API_KEY = 'e2e-sandbox-key';
process.env.KOYWE_SANDBOX_SECRET = 'e2e-sandbox-secret';
process.env.KOYWE_SANDBOX_ORGANIZATION_ID = 'org_e2e';
process.env.KOYWE_SANDBOX_MERCHANT_ID = '';
process.env.KOYWE_SANDBOX_WEBHOOK_SECRET =
  'e2e-sandbox-webhook-secret-e2e-sandbox-webhook-secret';
process.env.KOYWE_SANDBOX_NETWORK = 'POLYGON';
process.env.KOYWE_SANDBOX_TOKEN = 'USDT';
process.env.KOYWE_POOLED_ENABLED = 'false';
process.env.KOYWE_DOCUMENT_PEPPER =
  'e2e-document-pepper-e2e-document-pepper-e2e';
process.env.KOYWE_ACCOUNT_HOLDER = '';
process.env.KOYWE_ALIAS = '';
process.env.KOYWE_CVU = '';
process.env.KOYWE_MIN_ARS = '1000';
process.env.KOYWE_MAX_ARS = '5000000';

// Local payments (native plugin `manteca`): a fixture sandbox environment and
// no production one, so a production key is answered `503 misconfigured` and
// a developer's real keys never reach a suite.
process.env.MANTECA_API_URL = 'https://api.manteca.example';
process.env.MANTECA_API_KEY = '';
process.env.MANTECA_WEBHOOK_SECRET = '';
process.env.MANTECA_SANDBOX_API_URL = 'https://sandbox.manteca.example';
process.env.MANTECA_SANDBOX_API_KEY = 'e2e-manteca-sandbox-key';
process.env.MANTECA_SANDBOX_WEBHOOK_SECRET =
  'e2e-manteca-webhook-secret-e2e-manteca-webhook-secret';
