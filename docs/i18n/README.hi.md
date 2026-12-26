# Cosmos Pay — पेमेंट्स माइक्रोसर्विस

[English](../../README.md) · [Español](./README.es.md) · [Português](./README.pt.md) · [Deutsch](./README.de.md) · [Français](./README.fr.md) · **हिन्दी** · [简体中文](./README.zh.md)

**NestJS 12** + **Prisma 7 (PostgreSQL)** से बनी पेमेंट्स माइक्रोसर्विस।

यह Cosmos developer platform (`paydev`) से एक *अलग* एप्लिकेशन है। dev platform
एक dashboard है: यह developers के लिए API keys **जारी** करता है और उनका data
**दिखाता** है। यह किसी client की किसी भी request के रास्ते में नहीं है — हर कॉल
client → APISIX → यह सर्विस जाती है, इसलिए platform down हो सकता है और किसी wallet
या integration को पता भी नहीं चलता (देखें
[कोई भी request developer platform पर निर्भर नहीं है](#कोई-भी-request-developer-platform-पर-निर्भर-नहीं-है))।
यह सर्विस **APISIX के पीछे** रहती है, जो हर request को यहाँ भेजने से पहले
load-balance और authenticate करता है। यह कभी raw API keys नहीं देखती — यह केवल
उसी पर भरोसा करती है जो gateway आगे भेजता है।

## "केवल APISIX" कैसे लागू किया जाता है

कोई request तभी स्वीकार की जाती है जब **दोनों** शर्तें पूरी हों (देखें
`src/common/guards/apisix.guard.ts`):

1. **Gateway का shared secret।** request में `X-Gateway-Secret` होता है, जिसकी तुलना
   constant time में `APISIX_GATEWAY_SECRET` से की जाती है। APISIX हर proxied request पर
   यह header *inject* करता है और client की भेजी हुई किसी भी कॉपी को *हटा* देता है, इसलिए
   सही मान केवल gateway से ही आ सकता है। (Defense in depth — इसे
   network isolation के साथ इस्तेमाल करें ताकि सर्विस तक सीधे न पहुँचा जा सके।)
2. **Authenticated consumer।** APISIX का `key-auth` plugin, caller की API key
   validate करने के बाद, `X-Consumer-Username` (और
   `X-Credential-Identifier`) आगे भेजता है। guard के लिए consumer header का
   मौजूद होना ज़रूरी है, जो साबित करता है कि key upstream में authenticate हो चुकी है।

रूट `@Public()` लगाकर इस जाँच से बाहर रह सकते हैं (orchestrator जिन health probes को
सीधे कॉल करता है, वे यही करते हैं)। यह जाँच हमेशा चालू रहती है — इसे बंद करने का कोई flag नहीं है। local
development के लिए, APISIX के पीछे चलाएँ या `X-Gateway-Secret` + `X-Consumer-*`
headers खुद भेजें।

`/v1/admin` cross-tenant है, इसलिए `AdminGuard` यह भी माँगता है कि `X-Cosmos-Internal`
में gateway secret से बना एक ताज़ा MAC हो (`src/admin/console-marker.ts`)। API-key callers
के पास यह secret कभी नहीं होता, इसलिए इसे केवल वही backend बना सकता है जो सर्विस को सीधे
कॉल करता है — यानी developer platform, जो तय करता है कि signed-in account owner है या
admin। कोई अलग admin credential नहीं है। APISIX अपने proxy किए हर request से यह header
हटाता भी है, लेकिन वह defence in depth है: जो रूट इसे हटाना भूल जाए, वह ऐसा मान आगे
भेजता है जिसे कोई client जाली नहीं बना सकता।

पाइपलाइन:

```
request → ApisixContextMiddleware  (reads consumer headers → req.gatewayConsumer)
        → ApisixGuard (APP_GUARD)  (verifies secret + consumer, or @Public bypass)
        → ValidationPipe           (DTO validation)
        → Controller / Service     (@CurrentConsumer() gives the consumer)
```

## प्रोजेक्ट संरचना

```
src/
  main.ts                         bootstrap: helmet, URI versioning (/v1), swagger
  app.module.ts                   wires config, prisma, guard (global) and middleware
  config/
    configuration.ts              typed config
    env.validation.ts             fail-fast env validation (secret required when enforcing)
    *-whitelist.ts                KYC redirect allow-list
  prisma/                         PrismaModule + PrismaService (global)
  common/
    guards/apisix.guard.ts        THE gateway gate
    guards/public-key.guard.ts    confines the SHARED public key to @AllowPublicKey routes
    middleware/apisix-context...  extracts consumer identity from gateway headers
    decorators/                   @Public(), @CurrentConsumer(), @AllowPublicKey()
    filters/                      consistent error responses
    interceptors/                 structured access logging
    interfaces/                   GatewayConsumer + Express Request augmentation
    validators/                   IsStellarAddress (StrKey-based)
    errors/api-error.ts           ApiError + machine-readable ApiErrorCode
    services/advisory-lock...     cluster-wide lock for the background timers
  stellar/                        per-network Horizon servers (bounded timeout), account loader,
                                  SEP-7 links, signed-envelope relay, settlement repository,
                                  mainnet Soroban RPC client (passphrase-checked)
  payment-intents/                payment intents on Stellar, Solana and Monad: controller, service, DTOs,
                                  per-chain link builders and verifiers, the observer — emits events
                                  + GET /v1/payment-links/{id}: the payer's view, read with no API key
  checkout-sessions/              checkout sessions: एक purchase, हर उस तरीके से जिससे merchant को भुगतान हो सकता है,
                                  एक webhook; GET /v1/payment-links/checkout-sessions/{id}: buyer का view, बिना key
  chains/                         chain list, per-chain address rules, units, message signatures, JSON-RPC
  solana/                         Solana RPC client (cluster-checked), Solana Pay links
  evm/                            EVM RPC client for Monad (chain-id-checked), EIP-681 links
  swaps/                          Stellar native swaps (path payments): quote, build XDR, submit
                                  + Solana (Jupiter) and Monad (Kuru Flow): venues/, chain swaps, observer
  jupiter/                        Jupiter Swap API client (Solana aggregator)
  kuru/                           Kuru Flow API client (Monad aggregator)
  cross-chain-swaps/              swaps across 35 networks via NEAR Intents (Stellar, Solana, Monad, EVM,
                                  UTXO, ...): network registry, quote, deposit address + wallet link, observer
  near-intents/                   NEAR Intents 1Click client: tokens, quote, status, deposit submit
  sandbox-settlement/             payment links on the test networks: one ledger per kind of network (EVM, XRP
                                  Ledger, NEAR, Sui, Aptos), deposit target per payment, payouts and refunds from
                                  a treasury, cUSD and treasury-setup script support
  usdt0/                          USDT0 from Stellar to EVM networks through LayerZero's OFT: routes, quote,
                                  build + relay the Soroban `send`, status from the ledger and LayerZero Scan
  cctp/                           USDC from Stellar through Circle CCTP V2 + Forwarding Service: routes, quote,
                                  build + relay the router `exec` (commission, approve, burn), status from Iris
  route-legs/                     chained routes charge the plan commission once: a later leg names the leg that
                                  paid (`routeAfter`), checked against it and claimed once (`route_leg`)
  zk-payments/                    private payments: confidential transfers on Cosmos Pay's token, verified on-chain;
                                  the confidential token SDK is loaded only by confidential-sdk.ts
  liquidity-pools/                AMM deposit/withdraw, pool + position reads, cost basis + commission on gain
  observer/                       background reconciler: swaps + LP ops against Horizon, one adapter per table
  webhooks/                       webhook endpoints CRUD + dispatcher (HMAC-signed, retried)
  products/                       merchant catalogue
  customers/                      payer records derived from intents
  aliases/                        claimable payment handles: signed claims, resolution, email recovery
  assets/                         curated asset registry: the (code, issuer) pairs vouched for, per network
  public-key/                     GET /v1/public-key: the shared public key, keyless
  easy-recovery/                  moving a wallet between two devices: a five-minute mailbox for the wallet sealed
                                  to the new device's key, released once to the code on the old device's screen
  explorer/                       GET /v1/explorer/account: the Cosmos Wallet wallets and latest activity of the
                                  person signed in to the Cosmos Explorer, behind the explorer's own access token
  wallet-apps/                    wallet apps: किसी organization के अपने apps, जो अपने users को wallet sign-in से
                                  sign in कराते हैं (registry, origins, हर app के users, identity tokens और उनका key set)
  mailer/                         this service's own sender (SMTP): sign-in, recovery and receipt mail
  gateway-keys/                   mints wallet accounts' keys in APISIX (admin client, consumer forwarder)
  analytics/                      summary, balances, API logs, webhook logs
  activity/                       client telemetry ingest + feed (wallet, dashboard)
  admin/                          cross-tenant platform admin (console-only), audited
  platform-metrics/               the platform's own daily figures for the console's monthly and yearly summaries
                                  (aggregates only): sources, the daily job, the Stellar wallets' on-chain moves
  audit/                          audit-trail writer, called inside other modules' transactions
  payment-request-rails/          extension point: payment requests का मालिक plugin (उसका ledger) और उन्हें
                                  दूसरे तरीके से चुकाने वाले plugins (एक rail, जैसे `transfer`) के बीच
  plugins/                        plugin runtime + SDK (sdk.ts): folder loader, signatures, V8-isolate sandbox
  native-plugins/                 first-party plugins, imported only when PLUGINS_ENABLED names them:
    blindpay/                     BlindPay: client, Svix verify, sync + webhook, kyc/, onramp/, offramp/, admin/
    defindex/                     DeFindex vaults (Stellar)
    eldorado/                     P2P on-ramp और off-ramp: El Dorado पर स्थानीय मुद्रा और stablecoins (Arbitrum)
    koywe/                        QR charges के लिए ARS में bank transfers: sellers के accounts (hosted KYB), deposit
                                  instructions, partner का signed webhook, token में conversion, sweep
    manteca/                      Latin America में local payments: regional payments partner के यहाँ account holder
                                  की identity verification, partner का signed webhook
    trustless-work/               protected payments on Trustless Work (Stellar): client, envelope checks,
                                  sync / expiry / deadline jobs, the keyless buyer routes, admin/
  health/                         liveness/readiness probes (@Public)
prisma/schema.prisma              Consumer, PaymentIntent, Swap, ChainSwap, CrossChainSwap, LiquidityPoolOperation,
                                  WebhookEndpoint/Delivery/EmittedEvent, BlindpayReceiver,
                                  Blockchain/BankAccount/VirtualAccount, BlindpayQuote,
                                  BlindpayWebhookEvent, Payin, Payout, RequestLog,
                                  ActivityEvent,
                                  AdminAuditLog, Alias, AliasAddress,
                                  AliasChallenge, AliasRecovery, ZkPayment, Usdt0Transfer,
                                  EasyRecoverySession
                                  WalletApp, WalletAppUser
                                  PluginInstallation, PluginRecord
                                  ProtectedPayment, ProtectedPaymentTransaction
                                  OnrampP2pSession
                                  PlatformMetricDaily, PlatformMetricCursor, PlatformMetricSnapshot
test/                             e2e suites: gateway gate, admin + alias console gates,
                                  payment intents, swaps, liquidity pools, KYC, webhooks
plugins/                          THE plugins folder: one <slug>/ per plugin (plugin.json, index.ts, signature.json)
scripts/                          OpenAPI generator, README check, operator scripts,
                                  zk/: deploy and check the private payments token on testnet
contracts/                        PaymentForwarder.sol — Monad deposit addresses (npm run contracts:compile)
deploy/authentik/                 Authentik blueprint: the wallet sign-in and sign-up
docs/i18n/                        this README in es, pt, de, fr, hi, zh
```

## API

सभी रूट `/v1` के अंतर्गत versioned हैं (URI versioning)।

हर रूट नीचे [रूट सूची](#रूट-सूची) में उसके scope के साथ दिया गया है।
**Request और response schemas जनरेट किए गए OpenAPI contract में रहते हैं**, जो
हर CI run पर controllers और DTOs से दोबारा जनरेट होता है
(अगर वह कोड से अलग हो जाए तो `npm run openapi:check` build को fail कर देता है):

- `openapi/openapi.json` / `openapi/openapi.yaml` — commit किए हुए, diff में review किए जा सकते हैं
- `/docs` — Swagger UI, जब `SWAGGER_ENABLED=true` हो
- `/docs/json`, `/docs/yaml` — वही spec, live serve की गई

| क्षेत्र           | Base path                | यह क्या करता है                                          |
| ----------------- | ------------------------ | -------------------------------------------------------- |
| Payment intents   | `/v1/payment-intents`    | Stellar (SEP-7), Solana (Solana Pay) और Monad (EIP-681) पर `pay` intents, SEP-7 `tx`, validation, on-chain observer |
| Payment links     | `/v1/payment-links`      | एक payment intent, जैसा payer उसे देखता है, hosted checkout pages के लिए, और स्थानीय मुद्रा में एक P2P charge (`/fiat/{id}`) — बिना API key (`@Public`) |
| Checkout sessions | `/v1/checkout/sessions` | एक purchase, हर उस तरीके से जिससे आपको भुगतान हो सकता है, एक webhook; buyer का page `/v1/payment-links/checkout-sessions/{id}` पढ़ता है (`@Public`) |
| Swaps             | `/v1/swaps`              | Path-payment quote, unsigned XDR बनाना, signed XDR submit करना · Solana: Jupiter, Monad: Kuru Flow |
| क्रॉस-चेन swaps | `/v1/cross-chain-swaps` | NEAR Intents के ज़रिए 35 networks के बीच (Stellar, Solana, Monad, EVM chains, Bitcoin और UTXO coins, ...): quote, deposit address, status |
| USDT0             | `/v1/usdt0`              | LayerZero के ज़रिए Stellar से 21 EVM networks तक USDT0 (Ethereum पर native USDT), सिर्फ़ mainnet: quote, build, submit, status |
| USDC bridge       | `/v1/cctp`               | Circle CCTP V2 के ज़रिए Stellar से 8 networks (EVM और Solana) पर native USDC, सिर्फ़ mainnet: quote, build, submit, status |
| निजी भुगतान       | `/v1/zk-payments`        | Cosmos Pay के confidential token पर confidential payments (राशि on-chain छिपी रहती है, 0.18% commission), फ़िलहाल सिर्फ़ testnet |
| निजी checkout     | `/v1/zk-checkout`        | निजी भुगतान में payer का हिस्सा: उसे पढ़ना, confirm करना, network setup (`@Public`) |
| Liquidity pools   | `/v1/liquidity-pools`    | AMM deposit / withdraw, positions, लाभ पर कमीशन        |
| Webhooks          | `/v1/webhooks`           | Endpoint CRUD, secret rotation, deliveries, redelivery    |
| KYC               | `/v1/kyc`                | Receivers (KYC/KYB), वॉलेट, बैंक खाते, दस्तावेज़ अपलोड |
| Onramp            | `/v1/onramp`             | Payin quotes, payins, virtual accounts                    |
| P2P on-ramp | `/v1/onramp/p2p` | P2P sellers के ज़रिए स्थानीय मुद्रा से marketplace की सूची वाली chains पर कोई भी token: market, tokens, firm quote, खरीद sessions, QR से charges (payment requests) |
| Offramp           | `/v1/offramp`            | Payout quotes, authorize, payouts (client द्वारा signed) |
| P2P off-ramp | `/v1/offramp/p2p` | P2P buyers के ज़रिए किसी भी सूचीबद्ध token से स्थानीय मुद्रा: market, tokens, firm quote, बिक्री sessions |
| प्रोडक्ट्स        | `/v1/products`           | मर्चेंट कैटलॉग                                           |
| कस्टमर्स          | `/v1/customers`          | intents से बने payer रिकॉर्ड                            |
| Aliases           | `/v1/aliases`            | क्लेम किए जा सकने वाले पेमेंट हैंडल: claim, resolve, recover |
| Wallet sign-in    | `/v1/wallet`             | Google / GitHub / ईमेल कोड, और एन्क्रिप्टेड seed बैकअप |
| Easy recovery     | `/v1/wallet/easy-recovery` | पाँच मिनट के ऐसे mailbox के ज़रिए wallet को दो devices के बीच ले जाना जिसे यह service खोल नहीं सकती |
| Explorer | `/v1/explorer` | Cosmos Explorer में sign in किए व्यक्ति के Cosmos Wallet wallets और हाल की activity, explorer के अपने access token के पीछे (`@Public`) |
| Wallet apps       | `/v1/wallet-apps`        | आपका अपना app अपने users को wallet sign-in (non-custodial) से sign in कराता है: registry, users, identity token keys |
| एसेट्स            | `/v1/assets`             | प्रति नेटवर्क चुनी हुई एसेट रजिस्ट्री                   |
| पब्लिक key         | `/v1/public-key`         | साझा public API key, बिना key के दी जाती है (`@Public`) |
| सुरक्षित भुगतान   | `/v1/protected-payments` | Delivery तक Trustless Work contract में रोके गए payments (Stellar पर USDC, 1.95%): create, ship, approve, release, dispute |
| सुरक्षित भुगतान links | `/v1/protected-payment-links` | सुरक्षित भुगतान में buyer का हिस्सा: उसे पढ़ना, fund करना, confirm करना, release करना, dispute करना (`@Public`) |
| Analytics         | `/v1/summary`, `/v1/balances`, `/v1/logs` | डैशबोर्ड के aggregates (payments, swaps, liquidity, webhooks) और लॉग |
| एक्टिविटी         | `/v1/activity`           | client द्वारा रिपोर्ट किए गए events: ingest, feed, rollup |
| Plugins           | `/v1/plugins`            | एक slug के तहत compile किए गए extensions, हर tenant के लिए install |
| Admin             | `/v1/admin`              | Cross-tenant reads/writes — केवल प्लेटफ़ॉर्म कंसोल, audited |
| Health            | `/v1/health`             | Liveness / readiness (`@Public`)                          |

### रूट सूची

यह सर्विस जितने भी रूट serve करती है, सब यहाँ हैं। **Scope** वह है जो API key के पास होना चाहिए — *इनमें से
कोई एक* का अर्थ है कि सूचीबद्ध scopes में से कोई भी एक काफ़ी है, और `—` का अर्थ है कोई भी authenticated key।
**Public key** उन रूट्स को चिह्नित करता है जिन्हें साझा public key कॉल कर सकती है (देखें
[साझा सार्वजनिक API key](#साझा-सार्वजनिक-api-key))। *प्लेटफ़ॉर्म कंसोल* चिह्नित रूट
कोई API key नहीं लेता; वहाँ केवल कंसोल का backend पहुँचता है।
Paths OpenAPI के `{param}` रूप में लिखे गए हैं।

| मेथड | पाथ | Scope | Public key |
| ------ | ---- | ----- | ---------- |
| GET | `/v1/activity/events` | `activity:read` |  |
| POST | `/v1/activity/events` | `activity:write` | ✓ |
| GET | `/v1/activity/summary` | `activity:read` |  |
| GET | `/v1/admin/audit-logs` | प्लेटफ़ॉर्म कंसोल |  |
| GET | `/v1/admin/chain-swaps` | प्लेटफ़ॉर्म कंसोल |  |
| GET | `/v1/admin/consumers` | प्लेटफ़ॉर्म कंसोल |  |
| GET | `/v1/admin/cross-chain-swaps` | प्लेटफ़ॉर्म कंसोल |  |
| GET | `/v1/admin/customers` | प्लेटफ़ॉर्म कंसोल |  |
| GET | `/v1/admin/metrics/daily` | प्लेटफ़ॉर्म कंसोल |  |
| GET | `/v1/admin/metrics/summary` | प्लेटफ़ॉर्म कंसोल |  |
| GET | `/v1/admin/payins` | प्लेटफ़ॉर्म कंसोल |  |
| GET | `/v1/admin/payment-intents` | प्लेटफ़ॉर्म कंसोल |  |
| GET | `/v1/admin/payouts` | प्लेटफ़ॉर्म कंसोल |  |
| GET | `/v1/admin/products` | प्लेटफ़ॉर्म कंसोल |  |
| GET | `/v1/admin/protected-payments` | प्लेटफ़ॉर्म कंसोल |  |
| POST | `/v1/admin/protected-payments/{id}/resolve` | प्लेटफ़ॉर्म कंसोल |  |
| POST | `/v1/admin/protected-payments/{id}/submit` | प्लेटफ़ॉर्म कंसोल |  |
| GET | `/v1/admin/receivers` | प्लेटफ़ॉर्म कंसोल |  |
| PATCH | `/v1/admin/receivers/{id}/access` | प्लेटफ़ॉर्म कंसोल |  |
| POST | `/v1/admin/receivers/{id}/approve` | प्लेटफ़ॉर्म कंसोल |  |
| POST | `/v1/admin/receivers/{id}/enable` | प्लेटफ़ॉर्म कंसोल |  |
| POST | `/v1/admin/receivers/{id}/tos` | प्लेटफ़ॉर्म कंसोल |  |
| GET | `/v1/admin/summary` | प्लेटफ़ॉर्म कंसोल |  |
| GET | `/v1/admin/swaps` | प्लेटफ़ॉर्म कंसोल |  |
| GET | `/v1/admin/wallet-apps` | प्लेटफ़ॉर्म कंसोल |  |
| POST | `/v1/admin/wallet-apps/{id}/approve` | प्लेटफ़ॉर्म कंसोल |  |
| POST | `/v1/admin/wallet-apps/{id}/reject` | प्लेटफ़ॉर्म कंसोल |  |
| GET | `/v1/aliases` | `payments:read` |  |
| POST | `/v1/aliases` | `payments:write` |  |
| GET | `/v1/aliases/availability/{name}` | `payments:read` | ✓ |
| GET | `/v1/aliases/by-address/{address}` | `payments:read` | ✓ |
| POST | `/v1/aliases/challenges` | `payments:write` |  |
| GET | `/v1/aliases/resolve/{name}` | `payments:read` | ✓ |
| DELETE | `/v1/aliases/{name}` | `payments:write` |  |
| POST | `/v1/aliases/{name}/addresses` | `payments:write` |  |
| DELETE | `/v1/aliases/{name}/addresses/{addressId}` | `payments:write` |  |
| POST | `/v1/aliases/{name}/recovery` | `payments:write` | ✓ |
| POST | `/v1/aliases/{name}/recovery/complete` | `payments:write` |  |
| GET | `/v1/assets` | — | ✓ |
| GET | `/v1/balances` | `payments:read` |  |
| POST | `/v1/blindpay/webhooks` | कोई नहीं — `@Public()`, Svix signature |  |
| GET | `/v1/checkout/sessions` | `payments:read` |  |
| POST | `/v1/checkout/sessions` | `payments:write` |  |
| GET | `/v1/checkout/sessions/{id}` | `payments:read` |  |
| POST | `/v1/checkout/sessions/{id}/expire` | `payments:write` |  |
| GET | `/v1/cross-chain-swaps` | `swaps:read` |  |
| POST | `/v1/cross-chain-swaps` | `swaps:write` | ✓ |
| GET | `/v1/cross-chain-swaps/assets` | `swaps:read` | ✓ |
| POST | `/v1/cross-chain-swaps/quote` | `swaps:read` | ✓ |
| GET | `/v1/cross-chain-swaps/{id}` | `swaps:read` | ✓ |
| POST | `/v1/cross-chain-swaps/{id}/deposit` | `swaps:write` | ✓ |
| GET | `/v1/customers` | `customers:read` |  |
| POST | `/v1/customers` | `customers:write` |  |
| GET | `/v1/customers/{id}` | `customers:read` |  |
| PATCH | `/v1/customers/{id}` | `customers:write` |  |
| DELETE | `/v1/customers/{id}` | `customers:write` |  |
| POST | `/v1/customers/{id}/wallets` | `customers:write` |  |
| DELETE | `/v1/customers/{id}/wallets/{walletId}` | `customers:write` |  |
| GET | `/v1/explorer/account` | कोई नहीं, `@Public()`: explorer का अपना bearer token, हर client address का अपना budget |  |
| GET | `/v1/health/liveness` | कोई नहीं — `@Public()` |  |
| GET | `/v1/health/readiness` | कोई नहीं — `@Public()` |  |
| GET | `/v1/kyc/bank-details` | `kyc:read` |  |
| GET | `/v1/kyc/rails` | `kyc:read` |  |
| GET | `/v1/kyc/receivers` | `kyc:read` |  |
| POST | `/v1/kyc/receivers` | `kyc:write` |  |
| GET | `/v1/kyc/receivers/{id}` | `kyc:read` |  |
| PATCH | `/v1/kyc/receivers/{id}` | `kyc:write` |  |
| DELETE | `/v1/kyc/receivers/{id}` | `kyc:write` |  |
| PATCH | `/v1/kyc/receivers/{id}/access` | `kyc:write` |  |
| POST | `/v1/kyc/receivers/{id}/approve` | `kyc:write` |  |
| POST | `/v1/kyc/receivers/{id}/enable` | `kyc:write` |  |
| POST | `/v1/kyc/receivers/{id}/tos` | `kyc:write` |  |
| GET | `/v1/kyc/receivers/{receiverId}/bank-accounts` | `kyc:read` |  |
| POST | `/v1/kyc/receivers/{receiverId}/bank-accounts` | `kyc:write` |  |
| DELETE | `/v1/kyc/receivers/{receiverId}/bank-accounts/{id}` | `kyc:write` |  |
| GET | `/v1/kyc/receivers/{receiverId}/wallets` | `kyc:read` |  |
| POST | `/v1/kyc/receivers/{receiverId}/wallets` | `kyc:write` |  |
| GET | `/v1/kyc/receivers/{receiverId}/wallets/sign-message` | `kyc:read` |  |
| DELETE | `/v1/kyc/receivers/{receiverId}/wallets/{id}` | `kyc:write` |  |
| POST | `/v1/kyc/terms-of-service` | `kyc:write` |  |
| POST | `/v1/kyc/upload` | `kyc:write` |  |
| GET | `/v1/liquidity-pools` | इनमें से कोई एक `liquidity:read`, `swaps:read` | ✓ |
| POST | `/v1/liquidity-pools/deposit` | इनमें से कोई एक `liquidity:write`, `swaps:write` | ✓ |
| GET | `/v1/liquidity-pools/operations` | इनमें से कोई एक `liquidity:read`, `swaps:read` |  |
| GET | `/v1/liquidity-pools/operations/{id}` | इनमें से कोई एक `liquidity:read`, `swaps:read` |  |
| POST | `/v1/liquidity-pools/operations/{id}/submit` | इनमें से कोई एक `liquidity:write`, `swaps:write` | ✓ |
| GET | `/v1/liquidity-pools/positions` | इनमें से कोई एक `liquidity:read`, `swaps:read` | ✓ |
| POST | `/v1/liquidity-pools/withdraw` | इनमें से कोई एक `liquidity:write`, `swaps:write` | ✓ |
| GET | `/v1/liquidity-pools/{poolId}` | इनमें से कोई एक `liquidity:read`, `swaps:read` | ✓ |
| GET | `/v1/defindex/vaults` | इनमें से कोई एक `liquidity:read`, `swaps:read` |  |
| GET | `/v1/defindex/vaults/{vault}` | इनमें से कोई एक `liquidity:read`, `swaps:read` |  |
| GET | `/v1/defindex/vaults/{vault}/balance` | इनमें से कोई एक `liquidity:read`, `swaps:read` |  |
| POST | `/v1/defindex/vaults/{vault}/deposit` | इनमें से कोई एक `liquidity:write`, `swaps:write` |  |
| POST | `/v1/defindex/vaults/{vault}/withdraw` | इनमें से कोई एक `liquidity:write`, `swaps:write` |  |
| POST | `/v1/defindex/submit` | इनमें से कोई एक `liquidity:write`, `swaps:write` |  |
| GET | `/v1/local-payments/accounts` | `onramp:read` | ✓ |
| POST | `/v1/local-payments/accounts` | `onramp:write` | ✓ |
| GET | `/v1/local-payments/accounts/{id}` | `onramp:read` | ✓ |
| GET | `/v1/local-payments/accounts/{id}/transfers` | `onramp:read` | ✓ |
| GET | `/v1/local-payments/qr-payments` | `offramp:read` | ✓ |
| POST | `/v1/local-payments/qr-payments/preview` | `offramp:write` | ✓ |
| GET | `/v1/local-payments/qr-payments/{id}` | `offramp:read` | ✓ |
| POST | `/v1/local-payments/qr-payments/{id}/pay` | `offramp:write` | ✓ |
| GET | `/v1/local-payments/ramps` | `onramp:read` | ✓ |
| POST | `/v1/local-payments/ramps` | `onramp:write` | ✓ |
| GET | `/v1/local-payments/ramps/quote` | `onramp:read` | ✓ |
| GET | `/v1/local-payments/ramps/{id}` | `onramp:read` | ✓ |
| GET | `/v1/local-payments/verification` | `onramp:read` | ✓ |
| POST | `/v1/local-payments/verification` | `onramp:write` | ✓ |
| POST | `/v1/local-payments/verification/documents` | `onramp:write` | ✓ |
| POST | `/v1/local-payments/webhooks` | कोई नहीं: `@Public()`, regional payments partner द्वारा signed; OpenAPI contract में नहीं |  |
| GET | `/v1/logs` | `payments:read` |  |
| GET | `/v1/logs/webhooks` | `webhooks:read` |  |
| GET | `/v1/offramp/p2p/market` | `offramp:read` | ✓ |
| POST | `/v1/offramp/p2p/quotes` | `offramp:write` | ✓ |
| GET | `/v1/offramp/p2p/sessions` | `offramp:read` |  |
| POST | `/v1/offramp/p2p/sessions` | `offramp:write` | ✓ |
| GET | `/v1/offramp/p2p/sessions/{id}` | `offramp:read` | ✓ |
| GET | `/v1/offramp/p2p/tokens` | `offramp:read` | ✓ |
| GET | `/v1/offramp/payouts` | `offramp:read` |  |
| POST | `/v1/offramp/payouts` | `offramp:write` |  |
| POST | `/v1/offramp/payouts/authorize` | `offramp:write` |  |
| GET | `/v1/offramp/payouts/{id}` | `offramp:read` |  |
| POST | `/v1/offramp/payouts/{id}/documents` | `offramp:write` |  |
| POST | `/v1/offramp/quotes` | `offramp:write` |  |
| GET | `/v1/onramp/p2p/market` | `onramp:read` | ✓ |
| GET | `/v1/onramp/p2p/payment-requests` | `onramp:read` |  |
| POST | `/v1/onramp/p2p/payment-requests` | `onramp:write` | ✓ |
| GET | `/v1/onramp/p2p/payment-requests/{id}` | `onramp:read` | ✓ |
| POST | `/v1/onramp/p2p/payment-requests/{id}/cancel` | `onramp:write` | ✓ |
| POST | `/v1/onramp/p2p/quotes` | `onramp:write` | ✓ |
| GET | `/v1/onramp/p2p/sessions` | `onramp:read` |  |
| POST | `/v1/onramp/p2p/sessions` | `onramp:write` | ✓ |
| GET | `/v1/onramp/p2p/sessions/{id}` | `onramp:read` | ✓ |
| GET | `/v1/onramp/p2p/tokens` | `onramp:read` | ✓ |
| POST | `/v1/onramp/p2p/webhooks` | कोई नहीं: `@Public()`, P2P marketplace द्वारा signed; OpenAPI contract में नहीं |  |
| GET | `/v1/onramp/transfer/account` | `onramp:read` | ✓ |
| POST | `/v1/onramp/transfer/account` | `onramp:write` | ✓ |
| POST | `/v1/onramp/transfer/webhooks` | कोई नहीं: `@Public()`, bank transfer partner द्वारा signed; OpenAPI contract में नहीं |  |
| GET | `/v1/onramp/payins` | `onramp:read` |  |
| POST | `/v1/onramp/payins` | `onramp:write` |  |
| GET | `/v1/onramp/payins/{id}` | `onramp:read` |  |
| POST | `/v1/onramp/quotes` | `onramp:write` |  |
| GET | `/v1/onramp/receivers/{receiverId}/virtual-accounts` | `onramp:read` |  |
| POST | `/v1/onramp/receivers/{receiverId}/virtual-accounts` | `onramp:write` |  |
| POST | `/v1/onramp/trustline` | `onramp:write` |  |
| GET | `/v1/payment-intents` | `payments:read` |  |
| GET | `/v1/payment-intents/networks` | `payments:read` | ✓ |
| POST | `/v1/payment-intents/pay` | `payments:write` | ✓ |
| POST | `/v1/payment-intents/tx` | `payments:write` | ✓ |
| GET | `/v1/payment-intents/{id}` | `payments:read` |  |
| PATCH | `/v1/payment-intents/{id}` | `payments:write` |  |
| DELETE | `/v1/payment-intents/{id}` | `payments:write` |  |
| GET | `/v1/payment-intents/{id}/deposits` | `payments:read` |  |
| GET | `/v1/payment-intents/{id}/payer-emails` | `payments:read` |  |
| GET | `/v1/payment-intents/{id}/route-check` | `payments:read` |  |
| GET | `/v1/payment-intents/{id}/transitions` | `payments:read` |  |
| POST | `/v1/payment-intents/{id}/validate` | `payments:write` |  |
| GET | `/v1/payment-links/{id}` | कोई नहीं — `@Public()`, हर client address का अपना budget |  |
| POST | `/v1/payment-links/{id}/transaction` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| POST | `/v1/payment-links/{id}/events` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| GET | `/v1/payment-links/{id}/solana-pay` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| POST | `/v1/payment-links/{id}/solana-pay` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| GET | `/v1/payment-links/{id}/deposit-assets` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| POST | `/v1/payment-links/{id}/quote` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| POST | `/v1/payment-links/{id}/deposits` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| GET | `/v1/payment-links/{id}/deposits/{depositId}` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| POST | `/v1/payment-links/{id}/payer` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| GET | `/v1/payment-links/checkout-sessions/{id}` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| GET | `/v1/payment-links/fiat/{id}` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| POST | `/v1/payment-links/fiat/{id}/sessions` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| POST | `/v1/payment-links/fiat/{id}/direct/login` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| POST | `/v1/payment-links/fiat/{id}/direct/login/verify` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| GET | `/v1/payment-links/fiat/{id}/direct/kyc` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| POST | `/v1/payment-links/fiat/{id}/direct/kyc/details` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| POST | `/v1/payment-links/fiat/{id}/direct/kyc/phone` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| GET | `/v1/payment-links/fiat/{id}/direct/accounts` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| POST | `/v1/payment-links/fiat/{id}/direct/orders` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| GET | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| POST | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}/paid` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| POST | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}/cancel` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| POST | `/v1/payment-links/fiat/{id}/transfers` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| GET | `/v1/plugins` | `plugins:read` |  |
| GET | `/v1/plugins/{slug}` | `plugins:read` |  |
| PUT | `/v1/plugins/{slug}/installation` | `plugins:write` |  |
| DELETE | `/v1/plugins/{slug}/installation` | `plugins:write` |  |
| POST | `/v1/plugins/{slug}/queries/{action}` | `plugins:read` |  |
| POST | `/v1/plugins/{slug}/commands/{action}` | `plugins:write` |  |
| GET | `/v1/products` | `products:read` |  |
| POST | `/v1/products` | `products:write` |  |
| GET | `/v1/products/{id}` | `products:read` |  |
| PATCH | `/v1/products/{id}` | `products:write` |  |
| DELETE | `/v1/products/{id}` | `products:write` |  |
| GET | `/v1/protected-payments` | `payments:read` |  |
| POST | `/v1/protected-payments` | `payments:write` |  |
| POST | `/v1/protected-payments/submit` | `payments:write` |  |
| GET | `/v1/protected-payments/{id}` | `payments:read` |  |
| POST | `/v1/protected-payments/{id}/approve` | `payments:write` |  |
| POST | `/v1/protected-payments/{id}/cancel` | `payments:write` |  |
| POST | `/v1/protected-payments/{id}/dispute` | `payments:write` |  |
| POST | `/v1/protected-payments/{id}/release` | `payments:write` |  |
| POST | `/v1/protected-payments/{id}/ship` | `payments:write` |  |
| GET | `/v1/protected-payment-links/{id}` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| POST | `/v1/protected-payment-links/{id}/approve` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| POST | `/v1/protected-payment-links/{id}/dispute` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| POST | `/v1/protected-payment-links/{id}/fund` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| POST | `/v1/protected-payment-links/{id}/release` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| POST | `/v1/protected-payment-links/{id}/submit` | कोई नहीं: `@Public()`, हर client address का अपना budget |  |
| GET | `/v1/public-key` | none — `@Public()` |  |
| GET | `/.well-known/stellar.toml` | none — `@Public()`, SEP-1 discovery (recovery servers only) |  |
| GET | `/v1/sep10/auth` | none — `@Public()`; SEP-10/SEP-30, recovery servers only |  |
| POST | `/v1/sep10/auth` | none — `@Public()`; SEP-10/SEP-30, recovery servers only |  |
| POST | `/v1/sep30/identity` | none — `@Public()`; SEP-10/SEP-30, recovery servers only |  |
| POST | `/v1/sep30/identity/email/start` | none — `@Public()`; SEP-10/SEP-30, recovery servers only |  |
| POST | `/v1/sep30/identity/email/verify` | none — `@Public()`; SEP-10/SEP-30, recovery servers only |  |
| GET | `/v1/sep30/accounts` | none — `@Public()`; SEP-10/SEP-30, recovery servers only |  |
| POST | `/v1/sep30/accounts/{address}` | none — `@Public()`; SEP-10/SEP-30, recovery servers only |  |
| PUT | `/v1/sep30/accounts/{address}` | none — `@Public()`; SEP-10/SEP-30, recovery servers only |  |
| GET | `/v1/sep30/accounts/{address}` | none — `@Public()`; SEP-10/SEP-30, recovery servers only |  |
| DELETE | `/v1/sep30/accounts/{address}` | none — `@Public()`; SEP-10/SEP-30, recovery servers only |  |
| POST | `/v1/sep30/accounts/{address}/sign/{signer}` | none — `@Public()`; SEP-10/SEP-30, recovery servers only |  |
| GET | `/v1/sep30/shares` | none — `@Public()`; SEP-10/SEP-30, recovery servers only |  |
| PUT | `/v1/sep30/shares/{address}` | none — `@Public()`; SEP-10/SEP-30, recovery servers only |  |
| GET | `/v1/sep30/shares/{address}` | none — `@Public()`; SEP-10/SEP-30, recovery servers only |  |
| DELETE | `/v1/sep30/shares/{address}` | none — `@Public()`; SEP-10/SEP-30, recovery servers only |  |
| GET | `/v1/summary` | `payments:read` |  |
| GET | `/v1/summary/series` | `payments:read` |  |
| GET | `/v1/swaps` | `swaps:read` |  |
| POST | `/v1/swaps` | `swaps:write` | ✓ |
| POST | `/v1/swaps/quote` | `swaps:read` | ✓ |
| GET | `/v1/swaps/{id}` | `swaps:read` | ✓ |
| POST | `/v1/swaps/{id}/submit` | `swaps:write` | ✓ |
| GET | `/v1/usdt0/routes` | `swaps:read` | ✓ |
| POST | `/v1/usdt0/quote` | `swaps:read` | ✓ |
| GET | `/v1/usdt0/transfers` | `swaps:read` |  |
| POST | `/v1/usdt0/transfers` | `swaps:write` | ✓ |
| GET | `/v1/usdt0/transfers/{id}` | `swaps:read` | ✓ |
| POST | `/v1/usdt0/transfers/{id}/submit` | `swaps:write` | ✓ |
| GET | `/v1/cctp/routes` | `swaps:read` | ✓ |
| POST | `/v1/cctp/quote` | `swaps:read` | ✓ |
| POST | `/v1/cctp/transfers` | `swaps:write` | ✓ |
| POST | `/v1/cctp/transfers/submit` | `swaps:write` | ✓ |
| GET | `/v1/cctp/transfers/{hash}` | `swaps:read` | ✓ |
| GET | `/v1/wallet-apps` | `wallet-apps:read` |  |
| POST | `/v1/wallet-apps` | `wallet-apps:write` |  |
| GET | `/v1/wallet-apps/jwks/{id}` | कोई नहीं, `@Public()`, हर client address का अपना budget |  |
| GET | `/v1/wallet-apps/{id}` | `wallet-apps:read` |  |
| PATCH | `/v1/wallet-apps/{id}` | `wallet-apps:write` |  |
| DELETE | `/v1/wallet-apps/{id}` | `wallet-apps:write` |  |
| GET | `/v1/wallet-apps/{id}/users` | `wallet-apps:read` |  |
| POST | `/v1/wallet-apps/{id}/review` | `wallet-apps:write` |  |
| GET | `/v1/wallet-apps/{id}/keys` | `wallet-apps:read` |  |
| POST | `/v1/wallet-apps/{id}/keys/rotate` | `wallet-apps:write` |  |
| PUT | `/v1/wallet-apps/{id}/oauth/{method}` | `wallet-apps:write` |  |
| DELETE | `/v1/wallet-apps/{id}/oauth/{method}` | `wallet-apps:write` |  |
| GET | `/v1/wallet/auth/providers` | `payments:read` | ✓ |
| POST | `/v1/wallet/auth/oauth/authorize` | `payments:write` | ✓ |
| GET | `/v1/wallet/auth/oauth/callback/{provider}` | none — `@Public()`, a browser redirect |  |
| GET | `/v1/wallet/auth/oauth/session/{state}` | `payments:read` | ✓ |
| GET | `/v1/wallet/auth/oauth/session/{state}/app` | `payments:read` | ✓ |
| POST | `/v1/wallet/auth/oauth/claim` | `payments:write` | ✓ |
| POST | `/v1/wallet/auth/email/start` | `payments:write` | ✓ |
| POST | `/v1/wallet/auth/email/verify` | `payments:write` | ✓ |
| POST | `/v1/wallet/auth/finish` | `payments:write` | ✓ |
| POST | `/v1/wallet/auth/token` | `payments:write` | ✓ |
| PUT | `/v1/wallet/backup` | `payments:write` | ✓ |
| PUT | `/v1/wallet/addresses` | `payments:write` | ✓ |
| POST | `/v1/wallet/easy-recovery/sessions` | `payments:write` | ✓ |
| GET | `/v1/wallet/easy-recovery/sessions/{id}` | `payments:read` | ✓ |
| POST | `/v1/wallet/easy-recovery/sessions/{id}/claim` | `payments:write` | ✓ |
| POST | `/v1/wallet/easy-recovery/sessions/{id}/offer` | `payments:write` | ✓ |
| POST | `/v1/wallet/recovery/setup` | `payments:write` | ✓ |
| GET | `/v1/webhooks` | `webhooks:read` |  |
| POST | `/v1/webhooks` | `webhooks:write` |  |
| GET | `/v1/webhooks/{id}` | `webhooks:read` |  |
| PATCH | `/v1/webhooks/{id}` | `webhooks:write` |  |
| DELETE | `/v1/webhooks/{id}` | `webhooks:write` |  |
| GET | `/v1/webhooks/{id}/deliveries` | `webhooks:read` |  |
| POST | `/v1/webhooks/{id}/deliveries/{deliveryId}/redeliver` | `webhooks:write` |  |
| POST | `/v1/webhooks/{id}/ping` | `webhooks:write` |  |
| POST | `/v1/webhooks/{id}/rotate-secret` | `webhooks:write` |  |
| GET | `/v1/zk-checkout/config` | कोई नहीं, `@Public()`, हर client address का अपना budget |  |
| GET | `/v1/zk-checkout/{id}` | कोई नहीं, `@Public()`, हर client address का अपना budget |  |
| POST | `/v1/zk-checkout/{id}/confirm` | कोई नहीं, `@Public()`, हर client address का अपना budget |  |
| GET | `/v1/zk-payments` | `payments:read` |  |
| POST | `/v1/zk-payments` | `payments:write` |  |
| GET | `/v1/zk-payments/config` | `payments:read` |  |
| GET | `/v1/zk-payments/{id}` | `payments:read` |  |

### एरर रिस्पॉन्स

हर विफलता एक ही envelope लौटाती है, और `code` उसका स्थिर,
machine-readable हिस्सा है — branching उसी पर करें, `message` पर नहीं, क्योंकि वह सामान्य गद्य है और
उसके शब्द बदले जा सकते हैं:

```jsonc
{
  "statusCode": 409,
  "code": "idempotency_conflict",
  "error": "Conflict",
  "message": "A swap already exists for this Idempotency-Key",
  "path": "/v1/swaps",
  "timestamp": "2026-09-01T12:00:00.000Z"
}
```

envelope और पूरा `code` enum OpenAPI spec में `ApiErrorBodyEntity` के रूप में प्रकाशित
है (स्रोत: `src/common/errors/api-error.ts` में `ApiErrorCode`)। हर operation केवल वही
statuses दर्ज करता है जो वह सच में लौटा सकता है, और हर status में हर संभव `code` का एक
उदाहरण होता है — असली message, मेल खाते `statusCode` और `error` के साथ — ताकि Swagger UI
और Postman import वही body दिखाएँ जो आपको सच में मिलेगी। **एक बार प्रकाशित होने के बाद
codes का नाम कभी नहीं बदला जाता**; नए codes जोड़े जा सकते हैं, इसलिए किसी अनजान code को
उसके HTTP status के रूप में ही समझें।

कुछ codes `details` भी लाते हैं: उस failure के बारे में machine-readable तथ्यों
का एक object, `message` और `path` के बीच; spec में उस code का उदाहरण इसे दिखाता है।
आज केवल `easy_recovery_code_invalid` इसे लाता है
(`"details": { "attemptsLeft": 4 }`)। किसी और envelope में `details` key नहीं
होती।

कुछ codes जिनमें आसानी से भ्रम हो जाता है:

| Code | Status | अर्थ |
| ---- | ------ | ----- |
| `insufficient_scope` | 403 | API key के पास वह scope नहीं है। key को दोबारा provision करें |
| `account_disabled` | 403 | किसी operator ने यह fiat खाता बंद कर दिया है। यह key की समस्या नहीं है |
| `gateway_required` | 403 | request APISIX से होकर नहीं आई |
| `admin_console_only` | 403 | यह रूट प्लेटफ़ॉर्म कंसोल का है (`/v1/admin`)। कोई भी API key इसे कॉल नहीं कर सकती |
| `idempotency_conflict` | 409 | यह `Idempotency-Key` (या payment-intent memo) किसी *दूसरी* request के लिए पहले ही एक resource बना चुकी है। मूल request दोहराएँ, या नई key का उपयोग करें |
| `kyc_state_invalid` | 409 | KYC state का अवैध transition — यह duplicate request नहीं है |
| `operation_in_flight` | 409 | एक टकराने वाला operation अभी भी settle हो रहा है |
| `payload_expired` | 409 | delivery body retention अवधि पार कर चुकी है और दोबारा नहीं भेजी जा सकती |
| `provider_unavailable` | 502/503/504 | BlindPay या Horizon तक पहुँचा नहीं जा सकता। दोबारा कोशिश करें |
| `misconfigured` | 503 | सर्वर-साइड कॉन्फ़िगरेशन की गलती। दोबारा कोशिश करने से कोई फ़ायदा नहीं होगा |

### एक से अधिक replica चलाना

APISIX कई instances के बीच load-balance करता है, इसलिए हर background timer हर
replica पर चलता है। status के बदलाव पहले से सुरक्षित हैं — हर एक guarded `updateMany`
compare-and-swap है — लेकिन duplicate ticks rate-limit करने वाली API पर Horizon कॉल
कई गुना कर देते। इसलिए हर timer एक PostgreSQL **transaction-level advisory
lock** (`AdvisoryLockService`) लेता है और जब कोई दूसरा replica उसे पकड़े हो तो अपना tick छोड़ देता है:

| Timer                          | Lock key                 |
| ------------------------------ | ------------------------ |
| `SettlementObserverService`    | `SettlementObserver`     |
| `PaymentIntentObserverService`       | `PaymentIntentObserver`  |
| `RequestLogRetentionService`   | `RequestLogRetention`    |
| Webhook delivery sweeper       | `WebhookDeliverySweeper` |
| `RateLimitPruneService`        | `RateLimitPrune`         |
| `AliasChallengeSweeperService` | `AliasChallengeSweeper`  |

`pg_try_advisory_xact_lock` कभी block नहीं करता, और transaction खत्म होते ही release
हो जाता है, crash या टूटे हुए connection पर भी। session-level lock के उलट, यह
transaction-pooling mode में PgBouncer के पीछे भी काम करता है।

Lock ids `AdvisoryLockKey` enum में रहते हैं। किसी मौजूदा id का नंबर न बदलें —
rolling deploy के दौरान पुराने और नए replicas अलग-अलग locks लेंगे — और रिटायर किया
गया id दोबारा इस्तेमाल न करें।

**एक ही checkout से कई instances, local में।** `npm run dev:local` एक ही `.env` से api और
एक दूसरी replica चलाता है; `npm run dev:local -- recovery` api और दोनों रिकवरी सर्वर (A
`:3002` पर, B `:3003` पर, testnet) चलाता है, और `-- all` चारों। हर instance में जो अलग है,
केवल वही `dev-instances.json` में रहता है (git इसे ignore करता है; पहली बार चलाने पर यह
`dev-instances.example.json` से बनती है और हर रिकवरी सर्वर की keys एक ही बार बनाई जाती
हैं — इसे संभालकर रखें, ये keys ledger पर मौजूद signers derive करती हैं): वहाँ की कोई key
`.env` वाली को बदल देती है, `""` उसे हटा देती है, और nested object एक prefix है
(`{ "RECOVERY": { "ROLE": "a" } }` यानी `RECOVERY_ROLE=a`)। एक ही watch build `dist-local/`
में compile करता है, इसलिए यह `dist/` पर `npm run dev` से कभी नहीं टकराता — पर यह api भी
चलाता है, इसलिए दोनों में से एक ही चलाएँ। replicas `DATABASE_URL` और secrets साझा करती हैं:
कुछ भी per-process state नहीं है। दोनों को APISIX के upstream में जोड़ें (developer platform
का `COSMOS_API_URL`, comma से अलग, फिर वहाँ `npm run sync:route`)।

### पेमेंट वैलिडेशन और on-chain observer

किसी पेमेंट की पुष्टि Stellar नेटवर्क के सामने एक ही जगह होती है
(`StellarVerifierService`): ट्रांज़ैक्शन **सफल** होना चाहिए, उसमें intent के `destination`
को **ठीक उतनी ही राशि** का **native (XLM) पेमेंट** होना चाहिए,
— जब intent में memo हो — तो उसमें **मेल खाता memo** (`memo_type: id`) होना चाहिए, और वह
**intent बनने से एक मिनट पहले से पहले नहीं** close हुआ होना चाहिए
(`TX_CREATED_AT_SKEW_MS`)। यही न्यूनतम आयु-सीमा समान शर्तों वाले किसी पुराने on-chain पेमेंट
को नए intent को settle करने से रोकती है।

दो रास्ते इसी एक नियम का उपयोग करते हैं:

- **मैनुअल:** `POST /v1/payment-intents/:id/validate` के साथ `{ "txHash": "<64-hex>" }`।
  मेल खाने पर intent `SUCCEEDED` पर सेट हो जाता है (और `txHash` सहेजा जाता है) और एक
  `PAYMENT_INTENT_SUCCEEDED` webhook भेजा जाता है। on-chain विफल हुआ tx intent को
  `FAILED` **केवल तभी** करता है **जब वह इसी intent का अपना पेमेंट हो** — वही memo,
  destination और asset। कोई भी दूसरा ट्रांज़ैक्शन, विफल हो या नहीं, एक mismatch है जो
  status को नहीं बदलता, ताकि सही tx अब भी submit किया जा सके। `PATCH
  /v1/payment-intents/:id` के साथ रिपोर्ट किया गया `txHash` अकेले किसी intent को settle नहीं
  करता: यह 64-अक्षर का hex hash होना चाहिए, lowercase में सहेजा जाता है, और यह सिर्फ़ कॉल
  करने वाले consumer के intents में unique होता है (उनमें से किसी दूसरे से टकराने पर `409
  idempotency_conflict`)।
  Monad और Arc पर failed transaction हमेशा mismatch होता है: उसमें कोई memo या reference नहीं होता जो उसे intent से जोड़े, इसलिए वह intent को कभी `FAILED` नहीं करता।
- **स्वचालित (स्थायी observer):** `PaymentIntentObserverService` हर
  `OBSERVER_INTERVAL_MS` पर `PENDING` intents के लिए Horizon को poll करता है — रिपोर्ट किए गए `txHash` से, या
  destination पर आए पेमेंट scan करके — और मेल खाने वालों को उसी तरह finalize करता है, इसलिए
  status बदलते हैं और events **बिना किसी के API कॉल किए** भेजे जाते हैं। एक tick
  प्रति consumer अधिकतम `OBSERVER_MAX_INTENTS_PER_CONSUMER` (10) intents लेता है और
  expired intent को कभी scan नहीं करता, इसलिए कोई एक consumer बाकी सबके settlement में
  देरी नहीं कर सकता। local dev के लिए `OBSERVER_ENABLED=false` से बंद करें।

**Expiry पहले चेन जाँचता है।** अपनी lifetime पार कर चुके intent को `EXPIRED` चिह्नित करने
से पहले एक बार और verify किया जाता है: अगर उसका पेमेंट on-chain मिल जाता है तो वह इसके बजाय
`SUCCEEDED` पर settle होता है, और अगर Horizon तक नहीं पहुँचा जा सकता तो उसे अगले tick के लिए
छोड़ दिया जाता है। जब उस पेमेंट का hash उसी consumer के किसी दूसरे intent पर पहले से मौजूद
हो, तो intent को हमेशा के लिए दोबारा कोशिश करने के बजाय expire कर दिया जाता है। expiry के
बाद verify हुआ पेमेंट — चाहे observer से हो या `validate` से — फिर भी `EXPIRED` intent को
`SUCCEEDED` पर ले जाता है और `PAYMENT_INTENT_SUCCEEDED` भेजता है, इसलिए `EXPIRED` को final न
मानें। scan destination के पेमेंट्स को intent बनने तक वापस पढ़ता है, अधिकतम 1,000 (200 के 5
pages); अगर किसी destination को किसी intent की lifetime में इससे ज़्यादा पेमेंट मिलते हैं, तो
hash के साथ `validate` कॉल करें।

### API request logs का retention

`/v1/health` और `/docs` को छोड़कर हर आने वाली request `LoggingInterceptor` द्वारा
`request_log` में जोड़ी जाती है, और यही डैशबोर्ड के **API logs**
view (`GET /v1/logs`) को चलाती है। rows में path, status, duration, और — जब मौजूद हों —
payer का `ip` / `userAgent` शामिल होते हैं।

डैशबोर्ड का traffic (सत्यापित `X-Cosmos-Internal` marker) छोड़ा नहीं जाता, बल्कि **रिकॉर्ड और चिह्नित** किया जाता है
(`request_log.internal`), और API-log view उसी
कॉलम पर filter करता है, इसलिए कोई भी request header traffic को log से बाहर नहीं रख सकता।

rows **हमेशा के लिए नहीं रखी जातीं**। `RequestLogRetentionService` एक timer पर
`REQUEST_LOG_RETENTION_DAYS` (डिफ़ॉल्ट **30**) से पुरानी rows delete करता है
(`REQUEST_LOG_PRUNE_INTERVAL_MS`, डिफ़ॉल्ट **1h**)। हर cycle छोटे
`REQUEST_LOG_PRUNE_BATCH_SIZE` हिस्सों (डिफ़ॉल्ट **1000**) में delete करता है और तब तक loop करता रहता है जब तक
backlog खत्म न हो जाए या `REQUEST_LOG_PRUNE_MAX_PER_CYCLE` (डिफ़ॉल्ट **50000**) तक न
पहुँच जाए, ताकि बड़ा इतिहास भी एक लंबा table lock पकड़े बिना बराबरी पर आ सके। prune को पूरी तरह
बंद करने के लिए `REQUEST_LOG_RETENTION_DAYS=0` सेट करें (सर्विस boot पर इसे
log करती है)। `(consumer, createdAt)` पर composite index डेटा बढ़ने पर भी
डैशबोर्ड query को तेज़ रखता है।

### क्लाइंट एक्टिविटी (वॉलेट और डैशबोर्ड क्या रिपोर्ट करते हैं)

`request_log` केवल वे requests रिकॉर्ड करता है जो इस सर्विस तक पहुँचीं। वह send स्क्रीन पर
crash हुआ वॉलेट, user द्वारा रद्द किया गया signature, या कुछ भी भेजने से पहले विफल हुआ
डैशबोर्ड पेज नहीं देख सकता, इसलिए clients ऐसे events खुद `POST /v1/activity/events` पर
रिपोर्ट करते हैं।

- **Batch में।** Clients events को queue करके flush करते हैं, इसलिए offline वॉलेट उन्हें
  अगली बार खुलने पर भेज देता है। प्रति request अधिकतम `ACTIVITY_MAX_BATCH` (100)।
- **Retry सुरक्षित है।** किसी event में client का अपना `eventId` हो सकता है;
  `(consumerId, eventId)` unique है और duplicates छोड़ दिए जाते हैं। response
  `accepted` और `duplicates` रिपोर्ट करता है।
- **Attribution gateway से।** rows उसी consumer के नाम पर लिखी जाती हैं जिसे APISIX ने
  authenticate किया; body में इसके लिए कोई field नहीं है।
- **खराब payloads पर भी चलता है।** बहुत लंबा `message` काट दिया जाता है और बहुत बड़ा
  `props` पूरे batch को अस्वीकार करने की बजाय `{"_dropped": "props_too_large"}` से बदल
  दिया जाता है।
- **Timestamps clamp किए जाते हैं।** जब `occurredAt` पाँच मिनट से ज़्यादा आगे या सात दिन
  से ज़्यादा पीछे हो, तो उसे प्राप्ति के समय से बदल दिया जाता है। दोनों समय रखे जाते हैं:
  `at` (client का) और `receivedAt`।

इसे वापस पढ़ना:

| रूट                     | Scope             | क्या लौटाता है                                                       |
| ----------------------- | ----------------- | -------------------------------------------------------------------- |
| `GET /v1/activity/events` | `activity:read` | feed, सबसे नया पहले। Filters: `source`, `level`, `category`, `type` (prefix), `network`, `since`/`until` |
| `GET /v1/activity/summary` | `activity:read` | level/source/category के अनुसार गिनती, शीर्ष event types, शीर्ष errors, sessions, devices, एक दैनिक series |

feed पर `level` एक **न्यूनतम सीमा** है, सटीक मिलान नहीं: `level=warn`
warnings *और* errors दोनों लौटाता है।

`activity_event` में एक IP, एक user agent और client ने जो कुछ भी जोड़ा हो, वह रहता है, इसलिए
उसे `request_log` वाले ही job द्वारा और उन्हीं सीमित batches में prune किया जाता है —
`ACTIVITY_RETENTION_DAYS`, डिफ़ॉल्ट **30**, events को हमेशा रखने के लिए `0`।

### प्लेटफ़ॉर्म metrics (कंसोल के मासिक और वार्षिक आँकड़े)

Web analytics 30 दिन रखते हैं और ऊपर के दोनों logs prune होते हैं, इसलिए मासिक
और वार्षिक summaries के लिए प्लेटफ़ॉर्म के अपने आँकड़े अलग रखे जाते हैं:
`PlatformMetricsJob` (default रूप से चालू, `PLATFORM_METRICS_ENABLED`)
`platform_metric_daily` में हर UTC दिन, source, आँकड़े और dimension की एक row
रखता है। सिर्फ़ aggregates: कोई address, hash, consumer id या IP किसी row, log
line या जवाब में नहीं जाता, और हर transfer की कोई row नहीं होती। हर run
(`PLATFORM_METRICS_INTERVAL_MS`, 15 मिनट) अभी खत्म हुए दिन को पूरा करता है;
दोबारा चलाने पर वही values लिखी जाती हैं, और एक समय में एक ही replica इसे
चलाती है (advisory lock `881_027` के तहत लिया गया lease)। जो source fail हो या
configure न हो, वह बाकी को कभी नहीं रोकता।

| Source | आँकड़े | पहला run कहाँ से शुरू होता है |
| ------ | ------ | ---------------------------- |
| `prices` | XLM की दैनिक कीमत (Circle के USDC के मुकाबले Horizon trades); SOL, ETH और BTC पहले run से | 2026-01-01 (XLM) |
| `payments`, `swaps`, `liquidity` | बनाए गए records, status के अनुसार और पूरे हुए; attempted और completed USD। `swaps` में Stellar DEX, Solana और Monad, cross-chain swaps और USDT0 शामिल हैं | 2026-01-01; आखिरी 7 दिन हर दिन दोबारा गिने जाते हैं |
| `checkout` | status के अनुसार checkout sessions, सिर्फ़ गिने जाते हैं (रकम उनके payment links में होती है) | 2026-01-01 |
| `fiat_ramps`, `p2p_ramps`, `protected_payments` | `payments` जैसा ही, उनके native plugin द्वारा register किया गया जब वह enabled हो (BlindPay की रकम cents में होती है) | 2026-01-01 |
| `wallets` | realm, method और chain के अनुसार accounts, backups, दर्ज addresses, aliases, wallet apps और उनके users, running totals | 2026-01-01 |
| `api`, `events` | status class और resource के अनुसार requests, अलग-अलग consumers, USDC bridge submits; type, platform और client के अनुसार events, अलग-अलग devices और sessions | सबसे पुराना दिन जो log में अभी भी पूरा है |
| `packages` | हर published package के downloads | 2026-01-01 |
| `web` | हर zone के requests, page views, visits, unique visitors, bytes और threats | जितना plan रखता है (free plan पर 30 दिन) |
| `stellar_wallets` | Stellar पर Cosmos wallets द्वारा moved USD, transfers, operations, active wallets | 2026-01-01 |

- **Volume हर attempt है।** Mainnet पर एक payment link, swap, ramp या protected
  payment `attemptedUsd` में गिना जाता है, नतीजा चाहे जो हो, और उसके बगल में
  `completedUsd` पूरा हुआ हिस्सा है। Test networks गिने जाते हैं, उनकी कीमत कभी
  नहीं लगाई जाती। एक dollar token की कीमत 1 है और वह सिर्फ़ अपने contract से
  पहचाना जाता है (Stellar पर, code AND issuer से); एक coin की कीमत उस दिन की
  stored कीमत है; बाकी सब `unpriced` गिना जाता है। एक record source किसी दिन को
  गिनने से पहले उस दिन की XLM कीमत का इंतज़ार करता है।
- **On-chain movements Horizon से wallet-दर-wallet पढ़े जाते हैं**: Stellar पर हर
  wallet account और दर्ज address, `STELLAR_SWAP_FEE_WALLET` और
  `PLATFORM_METRICS_STELLAR_WALLETS`। Payments, path payments (भेजा गया पक्ष),
  account creations, claimable balances, pool deposits और withdrawals और contract
  calls के asset movements गिने जाते हैं; सिर्फ़ Circle का USDC, USDT0 और XLM की
  कीमत लगाई जाती है। दो Cosmos wallets के बीच का transfer एक बार गिना जाता है,
  0 की रकम कभी नहीं, और बाहर से आया 0.01 USDC या USDT0 (0.1 XLM) से कम का
  transfer dust है। हर wallet का एक cursor है (उसके address के SHA-256 से keyed)
  जो दिन-ब-दिन आगे बढ़ता है; एक run अधिकतम 1500 pages (200 operations प्रति page)
  पढ़ता है, हर page के बीच 250 ms, इसलिए बड़ा backfill कई runs लेता है।
- **Logs prune होने से पहले गिने जाते हैं।** Access log और activity के prunes उस
  दिन का इंतज़ार करते हैं जिसे job ने अभी नहीं गिना, अधिकतम 7 दिन
  (`RETENTION_HOLD_MAX_DAYS`)। जिस दिन में prune पहले ही काट चुका है उसे छोड़
  दिया जाता है, कभी पूरा मानकर store नहीं किया जाता।

आँकड़े पढ़ना (सिर्फ़ प्लेटफ़ॉर्म कंसोल, audited, OpenAPI contract से बाहर):

| Route | लौटाता है |
| ----- | --------- |
| `GET /v1/admin/metrics/summary?period=2026-11` | एक महीना (`YYYY-MM`) या एक साल (`YYYY`) पिछले वाले के बगल में, और हर source कहाँ तक पहुँचा (`coverage`)। एक बंद period उसके खत्म होने के बाद के पहले run द्वारा `platform_metric_snapshot` में freeze होता है, जैसे ही हर enabled source ने उसे पूरा कर लिया हो (ज़्यादा से ज़्यादा 3 दिन बाद), और उसके बाद frozen ही serve होता है; `live=true` उसे दोबारा गिनता है |
| `GET /v1/admin/metrics/daily?source=payments&metric=attempted_usd&from=2026-11-01&to=2026-11-30` | एक source की दैनिक rows, `metric` वैकल्पिक, अधिकतम 1100 दिन |

### Webhooks (integrators को सूचित करना)

हर integrator (APISIX consumer) एक या अधिक webhook endpoints रजिस्टर करता है। जब कोई
payment intent बदलता है, तो प्लेटफ़ॉर्म एक domain event भेजता है; **dispatcher**
उसे उस consumer के हर सक्रिय endpoint तक पहुँचाता है जिसने उस event
type को subscribe किया है (खाली subscription = सभी), traceability के लिए हर प्रयास रिकॉर्ड करता है, और
linear backoff के साथ दोबारा कोशिश करता है (`WEBHOOK_*` env)।

Event types: `PAYMENT_INTENT_CREATED`, `PAYMENT_INTENT_UPDATED`,
`PAYMENT_INTENT_SUCCEEDED`, `PAYMENT_INTENT_FAILED`, `PAYMENT_INTENT_CANCELLED`,
`PAYMENT_INTENT_DELETED`, `SWAP_CREATED`, `SWAP_SUBMITTED`, `SWAP_SUCCEEDED`,
`SWAP_FAILED`, `LIQUIDITY_CREATED`, `LIQUIDITY_SUBMITTED`, `LIQUIDITY_SUCCEEDED`,
`LIQUIDITY_FAILED`, `CROSS_CHAIN_SWAP_CREATED`, `CROSS_CHAIN_SWAP_UPDATED`, `CROSS_CHAIN_SWAP_SUCCEEDED`, `CROSS_CHAIN_SWAP_REFUNDED`, `CROSS_CHAIN_SWAP_FAILED`, `CROSS_CHAIN_SWAP_EXPIRED`, और साथ में BlindPay से आने वाले `RECEIVER_UPDATED`, `PAYIN_CREATED`,
`PAYIN_UPDATED`, `PAYIN_COMPLETED`, `PAYOUT_CREATED`, `PAYOUT_UPDATED` और
`PAYOUT_COMPLETED`, साथ ही `ZK_PAYMENT_SUCCEEDED`, और सुरक्षित भुगतानों के `PROTECTED_PAYMENT_CREATED`, `PROTECTED_PAYMENT_FUNDED`, `PROTECTED_PAYMENT_SHIPPED`, `PROTECTED_PAYMENT_APPROVED`, `PROTECTED_PAYMENT_RELEASED`, `PROTECTED_PAYMENT_DISPUTED`, `PROTECTED_PAYMENT_RESOLVED`, `PROTECTED_PAYMENT_DEADLINE_PASSED`, `PROTECTED_PAYMENT_EXPIRED`, `PROTECTED_PAYMENT_CANCELLED`, और checkout sessions के `CHECKOUT_SESSION_COMPLETED` और `CHECKOUT_SESSION_EXPIRED`। आधिकारिक सूची `prisma/schema.prisma` में मौजूद
`WebhookEventType` enum है।

**BlindPay से आई bodies।** `RECEIVER_UPDATED` / `PAYIN_*` / `PAYOUT_*` में केवल पहचान
और state होती है — ids, status, राशियाँ, rails — कभी भी व्यक्तिगत डेटा नहीं। provider का
object आगे नहीं भेजा जाता, क्योंकि receiver का payload एक पूरा KYC dossier होता है और
subscribe करने के लिए केवल `webhooks:write` चाहिए। विवरण API से ऐसी key के साथ लें जिसके
पास `kyc:read` / `onramp:read` / `offramp:read` हो। field allowlist
`src/native-plugins/blindpay/blindpay-event-redaction.ts` में है।

Delivery NestJS `EventEmitter2` (`webhook.event`) के ज़रिए अलग की गई है, इसलिए
notification भेजना उस API request को कभी block नहीं करता जिसने उसे trigger किया।

**Outbound destination policy (SSRF):** endpoints को `https` का उपयोग करना होगा और वे
केवल public addresses पर resolve होने चाहिए। रजिस्ट्रेशन loopback, RFC1918 private ranges,
link-local (`169.254.0.0/16`, जिसमें cloud metadata `169.254.169.254` शामिल है), और
ज्ञात metadata hostnames को अस्वीकार करता है। **host पर निर्भर हर अस्वीकृति एक ही जवाब देती
है** — «यह host अनुमत destination नहीं है» — और कारण log में जाता है: «यहाँ resolve नहीं
होता», «`10.0.4.7` पर resolve होता है» और «metadata service पर resolve होता है» में फ़र्क
बताना किसी को भी, जो endpoint रजिस्टर कर सकता है, एक-एक URL करके उस network का नक्शा बनाने
देता जिसमें यह सेवा चलती है। malformed URL, गलत scheme, credentials या host का न होना अब भी
ठीक-ठीक बताते हैं कि क्या गलत है: वे भेजी गई string का वर्णन करते हैं, network का नहीं। यही जाँच हर
delivery से ठीक पहले फिर से चलती है (रजिस्ट्रेशन के बाद DNS बदल सकता है)। HTTP client `redirect: manual`
(कभी `3xx` follow नहीं करता), env से connect/read timeouts, और response body के
अधिकतम आकार का उपयोग करता है।

| Variable | डिफ़ॉल्ट | अर्थ |
| -------- | ------- | ------- |
| `WEBHOOK_CONNECT_TIMEOUT_MS` | `3000` | Connect budget (AbortSignal timeout का हिस्सा) |
| `WEBHOOK_READ_TIMEOUT_MS` | `5000` | Read budget (AbortSignal timeout का हिस्सा) |
| `WEBHOOK_MAX_RESPONSE_BYTES` | `65536` | पढ़ी जाने वाली response body की सीमा |
| `WEBHOOK_TIMEOUT_MS` | `5000` | अलग-अलग timeouts सेट न होने पर पुराना fallback |
| `WEBHOOK_MAX_ATTEMPTS` / `WEBHOOK_BACKOFF_MS` | `3` / `2000` | In-process retry loop, प्रति delivery प्रयास |
| `WEBHOOK_SWEEP_ENABLED` | `true` | crash के कारण अटकी deliveries को recover करता है। incident switch — बुरी तरह विफल हो रहे integrator को redelivery रोकने के लिए `false` सेट करें |
| `WEBHOOK_SWEEP_INTERVAL_MS` | `60000` | कोई replica कितनी बार sweep की कोशिश करता है (प्रति tick केवल एक जीतता है) |
| `WEBHOOK_PAYLOAD_RETENTION_DAYS` | `30` | इसके बाद settle हुई delivery की सहेजी गई body को redaction marker से बदल दिया जाता है। `0` bodies को हमेशा रखता है |

**किसी delivery के लिए 3 नहीं, 9 प्रयास तक हो सकते हैं।** `WEBHOOK_MAX_ATTEMPTS` एक
in-process retry loop को सीमित करता है। इसके बाद sweeper उन deliveries को उठाता है जिनके
कुल प्रयास अभी `WEBHOOK_MAX_ATTEMPTS × 3` से कम हैं, और ये प्रयास घंटों में फैले होते हैं,
इसलिए pod restart से बीच में रुकी delivery खोती नहीं।

**Redelivery केवल retention window के भीतर काम करती है।**
`WEBHOOK_PAYLOAD_RETENTION_DAYS` के बाद सहेजी गई body साफ़ कर दी जाती है (delivery log
रखा जाता है)। sweeper उन rows को छोड़ देता है, और
`POST /v1/webhooks/:id/deliveries/:id/redeliver` `409 payload_expired` लौटाता है।

**Webhooks प्राप्त करना।** कोई भी `2xx` acknowledgement माना जाता है।
`WEBHOOK_READ_TIMEOUT_MS` (डिफ़ॉल्ट 5s) के भीतर जवाब दें। क्रम की गारंटी नहीं है, इसलिए
API से मिलान करें। event `id` पर deduplicate करें; redelivery मूल `id` ही दोबारा इस्तेमाल
करती है (at-least-once delivery)।

**मौजूदा endpoints को migrate करना:** deploy के बाद, चलाएँ

```bash
npm run webhooks:audit-destinations
```

असुरक्षित rows को `destinationBlocked=true` और `enabled=false` मिलता है। Integrators
`PATCH /v1/webhooks/:id` `{ "url": "https://…" }` से URL ठीक करते हैं (वैलिडेशन
फिर से चलता है और flag हटा देता है), या DNS public होने के बाद फिर से enable करते हैं।

**Payload** (integrator के URL पर भेजी जाने वाली POST body):

```jsonc
{
  "id": "evt_...",                 // stable event id (use for idempotency)
  "type": "PAYMENT_INTENT_SUCCEEDED",
  "createdAt": "2026-...",
  "data": { /* the payment intent */ }
}
```

**Headers**:

- `X-Cosmos-Signature: t=<unixSeconds>,v1=<hexHmacSha256>` — endpoint के `whsec_...` secret का
  उपयोग करके `${t}.${rawBody}` का HMAC-SHA256।
- `X-Cosmos-Event`, `X-Cosmos-Event-Id`, `X-Cosmos-Delivery`।

**Signature verify करना (integrator की ओर से):**

```ts
import { createHmac, timingSafeEqual } from 'node:crypto';

function verify(rawBody: string, header: string, secret: string): boolean {
  const [t, v1] = header.split(',').map((p) => p.split('=')[1]);
  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
}
```

signing secret `POST /webhooks` पर (और
`rotate-secret` पर) केवल **एक बार** लौटाया जाता है; list/get responses में यह कभी शामिल नहीं होता। हर प्रयास
status, attempts, response code और error के साथ (`webhook_delivery` में) सहेजा जाता है — इसे
`GET /webhooks/:id/deliveries` से query करें और `redeliver` रूट से दोबारा भेजें।

List, get और update ठीक वही दस्तावेज़ीकृत endpoint fields लौटाते हैं, और create और
`rotate-secret` इनमें `secret` जोड़ते हैं। row पर बाकी कुछ भी सर्विस से बाहर नहीं जाता — न
`consumerId`, और न वे `previousSecret` / `previousSecretExpiresAt` columns जिन्हें पहले के
किसी grace-window rotation ने लिखा था।

**`ping` और `redeliver` rate limited हैं**, प्रति consumer और client address:
`POST /v1/webhooks/:id/ping` 20 और
`POST /v1/webhooks/:id/deliveries/:deliveryId/redeliver` प्रति 10 मिनट 30
(`429 rate_limited`)। दोनों इस सर्विस से आपके चुने गए URL पर signed requests भेजने के लिए
कहते हैं, और `redeliver` पूरा retry loop उसी request के अंदर चलाता है। बड़े backlog के लिए,
एक-एक करके redeliver करने के बजाय sweeper को retry करने दें।

### OpenAPI / Swagger

**सुरक्षा नोट:** `GET /docs`, `/docs/json`, और `/docs/yaml` Nest controllers के रूप में
नहीं, बल्कि **Express middleware** के रूप में mount होते हैं, इसलिए ये `ApisixGuard` या
`PermissionsGuard` से होकर **नहीं** गुज़रते — जो भी सर्विस के port तक पहुँच सकता है, वह
spec ले सकता है। production में docs **डिफ़ॉल्ट रूप से बंद** हैं (`NODE_ENV=production` और
कोई `SWAGGER_ENABLED` नहीं)। `SWAGGER_ENABLED=true` केवल भरोसेमंद नेटवर्क पर सेट करें।

spec को फ़ाइलों में export करें — कोई database या असली gateway secret ज़रूरी नहीं है:

```bash
npm run openapi:generate
# writes openapi/openapi.json and openapi/openapi.yaml
```

CI commit की गई दोनों फ़ाइलों को दोबारा जनरेट करता है और कोई भी अंतर अस्वीकार करता है। किसी
controller या DTO बदलाव को commit करने से पहले यही जाँच चलाएँ:

```bash
npm run openapi:check
```

spec के paths में version पहले से शामिल है (`/v1/...`)। spec के `servers` में gateway
host सेट करने के लिए, generate करने से पहले `OPENAPI_SERVER_URL` सेट करें:

```bash
OPENAPI_SERVER_URL=https://gateway.example.com npm run openapi:generate
```

**Postman से इस्तेमाल।** `openapi/openapi.json` import करें, या चल रही सर्विस से
`http://localhost:3000/docs/json`। spec में दो servers और दो security requirements हैं;
जो tools एक ही चुनते हैं वे हर सूची का पहला लेते हैं:

| कॉल | Server | Auth |
| --- | ------ | ---- |
| सीधे इस सर्विस को (local development) | `http://localhost:{port}` (`port` का default `3000`) | `X-Gateway-Secret` **और** `X-Consumer-Username`, दोनों साथ |
| APISIX gateway के ज़रिए | `OPENAPI_SERVER_URL`, सेट होने पर सूची में पहला | `Authorization: Bearer <api key>` |

commit किया गया spec `OPENAPI_SERVER_URL` के बिना बनता है, इसलिए default सीधी header
जोड़ी है; variable सेट करके generate करने पर ऐसी collection मिलती है जो default रूप से
gateway इस्तेमाल करती है। Postman हर request पर एक ही API key रखता है: अगर import केवल
`X-Gateway-Secret` सेट करे, तो `X-Consumer-Username` को collection header के रूप में जोड़ें।
health probes `security: []` के साथ प्रकाशित होते हैं।

हर operation में vendor extensions होते हैं जो बताते हैं कि वह क्या है:
`x-cosmos-rate-limit` (उसके budgets: वह `429` लौटा सकता है), `x-cosmos-upstream` (वह
जिस तरह की service को कॉल करता है, उसका नाम कभी नहीं: वह `502`/`503`/`504` लौटा सकता है), `x-cosmos-public`,
`x-cosmos-public-key`, और `x-cosmos-scopes` / `x-cosmos-scopes-any` (वे scopes जो उसकी API
key के पास होने चाहिए, सभी / उनमें से एक, जिन्हें `@RequirePermissions` /
`@RequireAnyPermission` प्रकाशित करते हैं)। API key लेने वाले हर route पर, उसके `@ApiOperation`
में लिखा description एक ऐसे वाक्य पर खत्म होता है जो इन्हीं scopes और `x-cosmos-public-key` से बनता है, ताकि contract
कभी ऐसा scope न बताए जिसे guard जाँचता ही नहीं।

`npm run openapi:generate` ऐसा spec लिखने से मना कर देता है जिसमें किसी operation का summary
या description न हो, किसी operation के इस्तेमाल किए tag का description न हो, किसी text में
em dash हो (developer platform इस contract को अपने docs में दोहराता है, जो एक भी स्वीकार नहीं
करते), किसी failure का body या उदाहरण न हो, किसी उदाहरण का `statusCode` उसके status से मेल न
खाए, या बिना budget वाले route पर `429` हो। जब भी कोई route जोड़ें या बदलें, उसका दोबारा बना
operation पढ़ें (देखें `CLAUDE.md`)।

### Intent बनाना — दो SEP-7 operations, दो endpoints

[SEP-7](https://stellar.org/protocol/sep-7) के अनुसार, `tx` और `pay` operations
**अलग-अलग parameters** लेते हैं और **अलग-अलग responses** देते हैं, इसलिए हर एक का
अपना endpoint, DTO और response schema है। सर्विस कोई keys नहीं रखती — वह केवल
client के वॉलेट के लिए request तैयार करती है (`uri` + `qr` लौटाती है, और `tx` के लिए
`xdr` भी)। जब `assetCode` न दिया जाए (या
`XLM`/`native` हो) तो asset डिफ़ॉल्ट रूप से **native XLM** होता है; किसी भी दूसरे asset के लिए `assetIssuer` ज़रूरी है।

**नेटवर्क API key के प्रकार से तय होता है** जिसे gateway आगे भेजता है: `prod` key →
public (mainnet), `dev` key → testnet। `STELLAR_NETWORK` केवल gateway के बिना
local dev के लिए fallback है। हर intent अपना नेटवर्क सहेजता है और सभी Horizon
कॉल (build, वैलिडेशन, observer) उसी को target करती हैं। हर intent सहेजा जाता है
(`payment_intent` टेबल) और कॉल करने वाले consumer तक सीमित रहता है:
`PENDING → SUBMITTED → SUCCEEDED/FAILED/CANCELLED/EXPIRED`। किसी final status से
बाहर निकलने का एकमात्र रास्ता `EXPIRED → SUCCEEDED` है, और वह भी केवल on-chain
सत्यापित payment पर।

**memo एक अनिवार्य `MEMO_ID` है** — यह on-chain पेमेंट की पहचान करता है और
intent बनाने को **idempotent** बनाता है: `(consumer, memo)` unique है, इसलिए उसी memo
**और उन्हीं शर्तों** के साथ दोबारा बनाने पर मूल intent लौटता है। वही
memo किसी भी अलग शर्त के साथ — kind, network, destination, amount, asset, `msg`,
`callback`, या `tx` के लिए `source` — `409 idempotency_conflict` है, और error
सहेजे गए intent के बारे में कुछ नहीं बताता। साझा public key के तहत यह अहम है, जहाँ हर
anonymous वॉलेट एक ही consumer है। दोनों builders प्रति consumer और client address **प्रति
मिनट 30 कॉल** का साझा budget रखते हैं (`429 rate_limited`): हर एक Horizon से payer का
account पढ़ता है और एक row लिखता है, और साझा public key के तहत address ही एकमात्र चीज़ है जो
एक anonymous वॉलेट को दूसरे से अलग करती है। अगर आप `memo` नहीं देते, तो एक random uint64
जनरेट किया जाता है।

**Checkout design.** दोनों builders एक वैकल्पिक `checkoutTheme` लेते हैं — वह design
जिसमें hosted checkout page (`https://payments.cosmospay.lat/<id>`) intent को दिखाता
है: `classic` (default), `split`, `ticket` या `card` (`CHECKOUT_THEMES`,
`src/payment-intents/payment-intents.constants.ts` में)। कोई और value
`400 validation_failed` है। `PATCH /v1/payment-intents/{id}` इसे किसी भी status में
बदल देता है, final status में भी, क्योंकि यह भुगतान के बारे में कुछ नहीं बदलता। हर जवाब
design बताता है: बिना design के सहेजा गया intent — इस field से पहले बना हर intent —
`classic` जवाब देता है। यह उन शर्तों में नहीं है जिनसे retry की तुलना होती है, इसलिए
दूसरे `checkoutTheme` के साथ retry सहेजा गया intent उसके सहेजे गए design के साथ लौटाता
है; इसे बदलने के लिए `PATCH` का उपयोग करें।

**`POST /v1/payment-intents/tx`** — payer (`source`) ज्ञात है, इसलिए हम
unsigned `TransactionEnvelope` और एक `web+stellar:tx?xdr=...` URI बनाते हैं।
issued asset के लिए `destination` का उस पर पहले से trust होना चाहिए: इस envelope पर
payer sign करता है और destination कुछ sign नहीं करता, इसलिए trustline इसमें नहीं
जा सकती, और build payer को ऐसा payment देने के बजाय जो on-chain fail होगा,
`400 trustline_missing` लौटाता है।

```jsonc
// request (source, destination, amount required)
{
  "source": "G...", "destination": "G...", "amount": "120.1234567",
  "assetCode": "USDC", "assetIssuer": "G...",     // optional (native if omitted)
  "memo": "123456789",                             // optional MEMO_ID (auto-generated if omitted)
  "msg": "Order #24", "callback": "url:https://…"  // optional SEP-7 extras
}
// response → { id, kind: "TX", memo, xdr, uri: "web+stellar:tx?xdr=…", qr, network, … }
```

**`POST /v1/payment-intents/pay`** — कोई source नहीं, इसलिए हम केवल एक
`web+stellar:pay?destination=...` URI लौटाते हैं (source asset/path वॉलेट चुनता है)।

```jsonc
// request (only destination required; amount optional → donations)
{
  "destination": "G...", "amount": "120.1234567",  // amount optional
  "assetCode": "USD", "assetIssuer": "G...",        // optional (native if omitted)
  "memo": "123456789",                              // optional MEMO_ID (auto-generated if omitted)
  "msg": "pay me with lumens", "callback": "url:https://…"
}
// response → { id, kind: "PAY", memo, xdr: null, uri: "web+stellar:pay?destination=…&memo=…&memo_type=MEMO_ID", qr, network, … }
```

`tx` response का उदाहरण:

```jsonc
{
  "id": "clx...",                          // persisted intent id
  "status": "PENDING",
  "network": "testnet",
  "source": "G...",
  "destination": "G...",
  "amount": "25.5",
  "memo": "123456789",
  "xdr": "AAAA...",                       // unsigned transaction envelope
  "uri": "web+stellar:tx?xdr=...",        // SEP-7 deep link
  "qr": "data:image/png;base64,...",       // QR of the SEP-7 URI (derived from uri)
  "createdAt": "2026-...",
  "updatedAt": "2026-..."
}
```

Network/Horizon/fee/timeout `STELLAR_*` env vars से कॉन्फ़िगर किए जाते हैं
(`.env.example` देखें)। सुरक्षा के लिए डिफ़ॉल्ट **testnet** है — mainnet (असली पैसे) के लिए
`STELLAR_NETWORK=public` सेट करें।

### Solana और Monad पर payment intents

`POST /v1/payment-intents/pay` एक वैकल्पिक `chain` लेता है: `stellar` (डिफ़ॉल्ट),
`solana` या `monad`। इसके बिना अनुरोध ठीक ऊपर वाला Stellar अनुरोध है। नेटवर्क स्तर
अब भी API कुंजी का होता है — `prod` कुंजी Solana mainnet-beta और Monad mainnet
(chain id 143) तक, `dev` कुंजी Solana devnet और Monad testnet (10143) तक पहुँचती है —
और हर chain पर `network` को `public` / `testnet` के रूप में सहेजा जाता है।
`POST /v1/payment-intents/tx` केवल Stellar रहता है: SEP-7 `tx` एक Stellar envelope है।

| | Stellar | Solana | Monad |
| --- | --- | --- | --- |
| लिंक (`uri`) | SEP-7 `web+stellar:pay` | Solana Pay `solana:<recipient>?…` | EIP-681 `ethereum:<payee>@143?…` |
| सिक्का (`assetCode` के बिना) | XLM | SOL | MON |
| टोकन (`assetCode` + `assetIssuer`) | issuer खाता | SPL mint | ERC-20 contract |
| भुगतान कैसे खोजा जाता है | `MEMO_ID` | हर intent के लिए नई `reference` कुंजी (`chainReference`) | intent का अपना deposit address (relayer के साथ); अन्यथा destination + सटीक राशि |
| Observer | destination को भुगतान | reference कुंजी के signatures | deposit address का balance, native MON सहित (relayer के साथ); अन्यथा टोकन के `Transfer` logs |
| `amount` | वैकल्पिक | वैकल्पिक | relayer के साथ वैकल्पिक, बिना relayer अनिवार्य |
| `msg` / `callback` | दोनों | `msg` (Solana Pay `message`) | कोई नहीं |
| `validate` / `PATCH` के लिए `txHash` | 64 hex | base58 signature | `0x` + 64 hex |

- **Memo अब भी idempotency कुंजी है**, और `chain` उन शर्तों में से एक है जिनसे
  दोहराया गया अनुरोध मेल खाना चाहिए: Stellar पर memo `42` और Solana पर memo `42` अलग
  भुगतान हैं (`409 idempotency_conflict`)। Solana पर SPL Memo program memo को on-chain
  भी लिखता है।
- **Intent सहेजने से पहले टोकन को chain से resolve किया जाता है** — SPL mint के
  decimals (Token या Token-2022 program), ERC-20 का `decimals()`। जो पता टोकन नहीं है
  वह `400 validation_failed` देता है; टोकन से अधिक decimals वाली राशि
  `400 invalid_amount` देती है।
- **Monad भुगतान में memo नहीं होता।** EIP-681 में कोई ऐसा field नहीं है जिसे wallet
  intent id से भरे, इसलिए Monad intent को उसके भुगतान से पहचाना जाता है: destination,
  टोकन और सटीक राशि, बनने वाले block में या उसके बाद। एक ही destination के समवर्ती
  intents को **अलग-अलग राशियाँ** दें। **Native MON** भुगतान कोई log नहीं छोड़ता,
  इसलिए observer उसे नहीं खोज सकता: उसे `POST /v1/payment-intents/{id}/validate` और
  transaction hash से settle करें। ERC-20 भुगतान observer खोजता है — हर कॉल में
  `MONAD_LOG_BLOCK_RANGE` blocks और हर tick में हर intent के लिए पाँच कॉल, और जहाँ रुका
  था वहीं से आगे बढ़ता है (`chainCursor`)।
- **Deposit addresses (`MONAD_RELAYER_PRIVATE_KEY` के साथ)।** हर Monad intent को अपना
  पता मिलता है, और link merchant के बजाय उसी को भुगतान करता है: deterministic
  deployment proxy (`0x4e59…956c`, Monad mainnet और testnet पर मौजूद) के ज़रिए
  `contracts/PaymentForwarder.sol` का एक `CREATE2` पता, जिसका init code merchant,
  asset, relayer और relayer की fee को तय कर देता है। पता ही प्रतिबद्धता है — कोई भी,
  यह सेवा भी, वहाँ ऐसा code deploy नहीं कर सकता जो किसी और को भुगतान करे — इसलिए सेवा
  के पास पैसे की कोई कुंजी नहीं होती। Deposit forwarder पते के balance पर नज़र रखता है
  (native MON सहित, logs की ज़रूरत नहीं); जब यह intent को पूरा कर देता है (open intent
  के लिए fee से ऊपर कोई भी राशि), relayer forwarder को deploy करता है, जिसका
  constructor relayer को उसकी fee और बाकी merchant को देता है, और intent उसी
  transaction पर settle होता है। Fee intent बनते समय तय होती है और `networkFee` के रूप
  में दिखती है: MON के लिए, मौजूदा कीमत पर forward का gas budget और 25%; टोकन के लिए,
  operator की `MONAD_DEPOSIT_TOKEN_FEES` प्रविष्टि, या कुछ नहीं (gas relayer उठाता है)।
  जिस राशि को fee निगल जाए वह `400 invalid_amount` है। Intent के expire या cancel होने के
  बाद जो आता है वह भी merchant को forward होता है, और payer `validate` और अपने hash से
  पहले settle कर सकता है। Forwarder deploy होने के बाद, बाद में आया balance तभी flush होता है जब वह relayer के gas के लायक हो: deposit की अपनी fee से ज़्यादा, या बिना fee वाले token के लिए intent की पूरी amount (open amount के लिए कभी नहीं); dust forwarder में रहती है, जहाँ `flush` / `flushToken` कोई भी call कर सकता है और वे केवल merchant को pay करते हैं। Relayer कुंजी में केवल gas का पैसा होता है: उसे सीमित रूप से
  fund करें और balance पर alert रखें। Bytecode commit किया गया है
  (`src/evm/payment-forwarder.artifact.ts`) और एक spec source को फिर से compile करके
  उससे मिलाता है; हर deposit address उस पर निर्भर है, इसलिए जब तक पुराने पतों पर पैसा आ
  सकता है, उसे कभी न बदलें।
- **RPC node पर भरोसा करने से पहले उसकी जाँच होती है**: किसी स्तर को पहली बार पढ़ने से
  पहले सेवा node के genesis hash (Solana) या `eth_chainId` (Monad) की तुलना chain से
  करती है, और mainnet URL के test network की ओर इशारा करने पर `503 misconfigured`
  लौटाती है। सार्वजनिक RPC डिफ़ॉल्ट हैं और कड़ाई से rate-limited हैं — production में
  `SOLANA_RPC_URL_MAINNET` और `MONAD_RPC_URL_MAINNET` को किसी प्रदाता के endpoints पर
  सेट करें।
- **Swaps, liquidity pools और DeFindex केवल Stellar पर रहते हैं।**

```jsonc
// POST /v1/payment-intents/pay — Solana पर USDC
{ "chain": "solana", "destination": "<base58>", "amount": "25.5",
  "assetCode": "USDC", "assetIssuer": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" }
// response → { chain: "solana", uri: "solana:<base58>?amount=25.5&spl-token=…&reference=…&memo=…", chainReference, qr, … }
```

### Arc पर payment links

`chain: "arc"` Arc है, Circle की EVM chain जिसका gas USDC में दिया जाता है, और इसे Monad की तरह native रूप से settle किया जाता है। `prod` key Arc mainnet (chain id 5042) तक पहुँचती है, `dev` key Arc Testnet (5042002) तक, और `network` को `public` / `testnet` के रूप में store किया जाता है। Cross-chain route Arc तक नहीं पहुँचता (वह Arc का कोई token list नहीं करता), इसलिए Arc link का भुगतान केवल Arc पर होता है (`crossChainPayment` हमेशा false है), और Arc पर कोई swap route नहीं है: `/v1/swaps` और `/v1/cross-chain-swaps` `arc` को refuse करते हैं (`400 validation_failed`)। बाकी सब Monad की तरह काम करता है: EIP-681 links, observer, `0x` + 64 hex hash के साथ `validate` / `PATCH`, relayer के साथ deposit addresses, उनके ज़रिए merchant fees, customer wallets, aliases और wallet sign-in (EIP-191), `GET /v1/payment-intents/networks`, और explorer links (`https://explorer.arc.io`, `https://explorer.testnet.arc.io`)।

- **USDC उसके ERC-20 interface से charge होता है।** Arc का native coin USDC है: coin के रूप में 18 decimals, `0x3600000000000000000000000000000000000000` पर ERC-20 के ज़रिए 6, और दोनों के पीछे एक ही balance। Arc link कभी सीधा coin charge नहीं करता: asset न देना, `native` और `USDC`, तीनों उसी contract को `assetIssuer` के रूप में store करते हैं, `asset: "USDC"` और `assetDecimals: 6` के साथ, इसलिए amount में अधिकतम 6 decimals होते हैं और link `ethereum:0x3600000000000000000000000000000000000000@5042/transfer?address=<payee>&uint256=<amount in 6 decimals>` होता है। `EURC` भी एक preset है, हर tier पर उसका अपना contract। कोई और ERC-20 `assetIssuer` से नाम दिया जाता है, और उसका `decimals()` Arc पर पढ़ा जाता है, Monad की तरह।
- **भुगतान का कोई भी तरीका settle करता है, और कोई भुगतान दो बार नहीं गिना जाता।** Payer का wallet USDC को ERC-20 के रूप में या साधारण value transfer के रूप में भेज सकता है: दोनों एक ही balance को हिलाते हैं। Arc हर USDC movement को अपने system emitter (`0xffff…fffe`, EIP-7708) से एक बार 18 decimals में log करता है, और ERC-20 transfer को token भी log करता है, 6 में। Verifier और observer केवल emitter का log पढ़ते हैं, 6 decimals तक काटकर (एक micro-USDC से कम की dust छोड़ दी जाती है, जैसे `balanceOf` छोड़ता है), इसलिए observer value transfer को भी ढूँढ लेता है और एक transfer के दोनों logs कभी साथ नहीं गिने जाते। EURC और बाकी tokens अपने `Transfer` log से पढ़े जाते हैं।
- **Arc links को deposit addresses चाहिए।** `ARC_RELAYER_PRIVATE_KEY` के बिना Arc पर link अस्वीकार होता है (`400 network_unsupported`, किसी node से पूछने से पहले) और `GET /v1/payment-intents/networks` दोनों tiers पर Arc को कारण के साथ `available: false` बताता है। जो link सीधे merchant को pay करता है वह केवल destination, asset और exact amount से पहचाना जाता है, इसलिए एक customer का भुगतान उसी amount के किसी दूसरे, पुराने intent को settle कर सकता था, और कोई दूसरा account किसी merchant के address और कीमत पर intents बनाकर पहले-आओ के आधार पर उसके भुगतान ले सकता था: Monad यह mode रखता है, Arc में यह कभी नहीं होता। Key के साथ हर Arc link को अपना deposit address मिलता है (open amounts और merchant fees सहित), जिसे वही `contracts/PaymentForwarder.sol` और `PaymentSplitForwarder.sol` forward करते हैं जो Monad पर करते हैं। Deterministic deployment proxy Arc mainnet और testnet पर deployed है, इसलिए हर deposit address अपना `CREATE2` deployment है, पहले कुछ deploy करने की ज़रूरत नहीं।
- **Relayer की fee USDC में है।** Arc पर gas USDC में दिया जाता है, इसलिए USDC deposit का `networkFee` native MON की तरह तय होता है: forward का gas budget (520k) मौजूदा gas price पर, 25% अतिरिक्त के साथ, 6 decimals में लिखा हुआ (25 gwei पर 0.01625 USDC), जब तक `ARC_DEPOSIT_TOKEN_FEES` उसके लिए कोई fee न दे। EURC और बाकी tokens केवल configured fee देते हैं। Relayer कभी Arc के 20 gwei के न्यूनतम से नीचे bid नहीं करता (Arc ऐसे transaction को बिना किसी error के छोड़ देता है), और fee भी कभी उससे नीचे quote नहीं होती, node का `eth_gasPrice` चाहे जो कहे।
- **शामिल होते ही final।** Transaction अपने block में final होता है, इसलिए एक confirmation काफ़ी है; block timestamps एक सेकंड की granularity पर दोहराए जाते हैं, और observer block number से क्रम तय करता है।
- **संचालन।** कुछ भी deploy नहीं करना है। Deposit addresses चालू करने के लिए एक नई key बनाएँ (कभी Monad relayer या sandbox treasury की नहीं: boot दोनों को अस्वीकार करता है), `ARC_RELAYER_PRIVATE_KEY` set करें, और जिस हर tier को यह serve करती है वहाँ इसके address पर USDC भेजें: एक forward को लगभग 0.03 USDC उपलब्ध चाहिए (45 gwei पर उसकी gas limit) और वह लगभग 0.012 खर्च करता है, इसलिए 5 USDC कुछ सौ forwards के लिए काफ़ी हैं। Test USDC `https://faucet.circle.com` से मिलता है। ज़्यादा fund करने के बजाय balance पर alert लगाएँ। Key के बिना Arc links अस्वीकार होते हैं और networks catalog Arc को उपलब्ध नहीं बताता। Public RPCs defaults हैं (`ARC_RPC_URL_MAINNET`, `ARC_RPC_URL_TESTNET`), और हर एक पर भरोसा करने से पहले उसे Arc के chain id से जाँचा जाता है।

### Payment links: hosted checkout के पीछे का public read

`GET /v1/payment-links/{id}` बिना API key और बिना gateway secret वाले caller को
(`@Public()`) id से एक payment intent लौटाता है। `https://payments.cosmospay.lat/<id>`
पर checkout page यही पढ़ता है — राशि, asset और network, किस address पर भुगतान करना है,
link और उसका QR दिखाने के लिए, और भुगतान settle होने तक status poll करने के लिए।
जवाब (contract में `PublicPaymentLinkEntity`) का अपना shape है, यह owner का
`GET /v1/payment-intents/{id}` कुछ fields हटाकर नहीं है: इसे field-दर-field बनाया जाता
है (`toPublicPaymentLink`), इसलिए `payment_intent` में बाद में जोड़ा गया column यहाँ तब
तक publish नहीं होता जब तक कोई उसे जानबूझकर न जोड़े।

- **id ही capability है।** जिसके पास link है वह इसे यहाँ पढ़ सकता है, चाहे वह किसी भी
  tenant का हो — payment link का मतलब यही है। जो id कभी मौजूद नहीं था और जो intent
  delete हो चुका है, दोनों को वही `404 not_found` मिलता है जो owner का read देता है।
- **कभी नहीं लौटाया जाता:** मालिक consumer, payer का `source`, envelope (`xdr`),
  merchant का `reference` और `callback`, status history, और जब payer deposit address
  पर भुगतान करता है तब merchant का अपना address। हाँ, `uri` link को ज्यों का त्यों देता
  है, इसलिए SEP-7 link में merchant का set किया `callback` रहता है, और `tx` link में
  unsigned envelope — ठीक वही जो payer का wallet QR से पढ़ता है। `callback` URL में कभी
  कोई secret न रखें।
- **`payTo` वही address है जो `uri` के अंदर है** (`src/payment-intents/pay-to.ts` में
  `PAY_TO`, वही नियम जिससे Monad verifier भुगतान जाँचता है): Stellar और Solana पर
  merchant का account — Solana Pay की reference key कभी नहीं — और relayer वाले Monad पर
  intent का deposit address, जो पैसा `networkFee` घटाकर merchant को आगे भेजता है।
- **`checkoutTheme` वह design है जिसे draw करना है** — `classic`, `split`, `ticket`
  या `card`, जैसा merchant ने create के समय या `PATCH` से रखा — और यह कभी `null` नहीं
  होता: जो intent कोई design नहीं बताता वह `classic` जवाब देता है। जिस page को ऐसी value
  मिले जिसे वह अभी नहीं जानता, उसे भी `classic` draw करना चाहिए; नए designs इसी सूची में
  जोड़े जाते हैं।
- **Status live है, और `EXPIRED` अंतिम नहीं है।** हर जवाब में `Cache-Control: no-store`
  होता है। `expiresAt` के बाद भी unpaid intent तब तक `PENDING` दिखता है जब तक observer
  उसे expire न करे, और बाद में verify हुआ भुगतान `EXPIRED` को भी `SUCCEEDED` कर देता
  है, इसलिए page को expired link पर रुकने के बजाय धीमी गति से poll करते रहना चाहिए।
- **हर client address के लिए 60 reads प्रति मिनट** (`PAYMENT_LINK_READ_RATE_LIMIT`;
  IPv6 caller प्रति /64), उसके बाद `Retry-After` के साथ `429 rate_limited`। हर 5 s पर
  poll करने वाला page 12 खर्च करता है। Address ही पूरी key है, इसलिए page को payer के
  browser से call करना होगा: जो server इन reads को proxy या server-render करता है, वह
  हर payer को अपने एक ही bucket में डाल देता है।
- **id का अंदाज़ा लगाना कठिन है, पर वह secret नहीं है।** ids Prisma `cuid()` (v1) हैं:
  millisecond timestamp, एक counter, host fingerprint और `Math.random()` से लगभग 41
  bits, जो cryptographic generator नहीं है। इस budget पर बिना जानकारी के किसी id का
  अंदाज़ा लगाना पहुँच से बाहर है; फिर भी link को credential नहीं, बल्कि payer और
  merchant तक निजी मानें।
- **Deploy:** `/v1/payment-links/*` को APISIX के keyless route से serve करें (बिना
  `key-auth`), जैसे `/v1/public-key`, वरना page को `401` मिलेगा। यह service इस path पर
  कोई CORS header नहीं भेजती, इसलिए उस route के CORS plugin को checkout के origin से
  `GET` की अनुमति देनी होगी और `Retry-After` व `ratelimit-*` expose करने होंगे; इसके
  बिना browser हर जवाब छोड़ देता है।

### हर नेटवर्क पर payment links, किसी भी नेटवर्क से भुगतान

`POST /v1/payment-intents/pay` का `chain` उन नेटवर्क की सूची से आता है जहाँ क्रॉस-चेन swaps पहुँचते हैं (`PAYMENT_NETWORKS`, यानी `CROSS_CHAIN_NETWORK_IDS`: 35 नेटवर्क)। Stellar, Solana और Monad अपने wallet links और अपना observer रखते हैं। बाकी हर नेटवर्क पर link hosted checkout होता है और भुगतानकर्ता कभी सीधे मर्चेंट को भुगतान नहीं करता: checkout पूछता है कि वह किस नेटवर्क और asset से भुगतान करेगा और उस नेटवर्क पर refund का पता, और `POST /v1/payment-links/{id}/deposits` एक deposit address लौटाता है जिसे क्रॉस-चेन route सिर्फ़ उसी भुगतान के लिए बनाता है (table `payment_deposit`)। Route मर्चेंट को link की ठीक राशि उसके asset में देता है (exact-output quote), और `PaymentDepositObserverService` route की रिपोर्ट पर intent को settle करता है, payout transaction को `txHash` बनाकर और `paidFrom` में भेजी गई चीज़ लिखकर। कोई नया chain indexer नहीं: deposit को क्रॉस-चेन swap की तरह ही follow किया जाता है।

- **Test networks पर sandbox।** Route का कोई test network नहीं है, इसलिए `dev` key का link जहाँ sandbox पहुँचता है वहाँ sandbox (अगला section) में settle होता है, और बाकी जगह `400 network_unsupported` मिलता है। Asset ऐसा होना चाहिए जिसे route उस नेटवर्क पर trade करता हो (`GET /v1/cross-chain-swaps/assets`): उसे symbol से, या `assetIssuer` में उसके `contract` से बताएँ।
- **खुली राशि।** बिना `amount` वाला link हर नेटवर्क पर मान्य है: भुगतानकर्ता checkout में राशि लिखता है, quote और deposit उसे साथ ले जाते हैं (`amount`), और deposit ठीक उतना ही चुकाता है।
- **इन नेटवर्क पर मर्चेंट फ़ीस route की अपनी app fee के रूप में जाती है** (उसका कई प्राप्तकर्ताओं वाला समर्थन): `merchantFee.wallet` route के अंदर का एक खाता है (एक NEAR account id, या एक EVM address, छोटे अक्षरों में सहेजा), जिसमें भुगतानकर्ता के भेजे asset में, deposit के पूरे basis points में राशि जमा होती है। मर्चेंट को link की राशि मिलती है, या `paidBy: recipient` के साथ राशि में से फ़ीस घटाकर। Route एक ही on-chain प्राप्तकर्ता को भुगतान करता है, इसलिए फ़ीस link के नेटवर्क के किसी पते पर नहीं भेजी जाती; फ़ीस वाला खाता उसे route से निकालता है।
- **Stellar, Solana और Monad के links भी दूसरे नेटवर्क से चुकाए जा सकते हैं** जब वे mainnet पर हों और कोई मर्चेंट फ़ीस न हो (वहाँ फ़ीस chain पर ही बँटती है), राशि के साथ या बिना (public read में `crossChainPayment`)। Deposit addresses के बिना Monad link नहीं: उसका observer मर्चेंट के पते पर राशि से भुगतान पहचानता है, जहाँ route का payout भी पहुँचेगा।
- **Commission.** दूसरे नेटवर्क से भुगतान plan का swap commission (`X-Plan-Swap-Fee-Bps`) `NEAR_INTENTS_FEE_RECIPIENT` को देता है, link की राशि के ऊपर: मर्चेंट को राशि मिलती है और भुगतानकर्ता का deposit फ़ीस उठाता है। दर link बनते समय पढ़ी जाती है (`crossChainFeeBps`), क्योंकि deposit routes कोई key नहीं लेते। बिना प्राप्तकर्ता वाली दर नए नेटवर्क पर link को मना करती है (`503 misconfigured`); Stellar, Solana और Monad पर link दूसरे नेटवर्क से भुगतान के बिना बनता है।
- **बिना key और सीमित।** Deposit routes `/v1/payment-links/{id}` के नीचे `@Public()` हैं, gateway का पहले से मौजूद keyless route: link id ही capability है। Deposit सिर्फ़ link के destination को उसकी राशि देता है और सिर्फ़ `refundTo` को refund करता है; वही client दोबारा वही asset और refund address माँगे तो उसे उसका खुला deposit ही मिलता है। हर client (एक IPv4 address या एक IPv6 /48, सिर्फ़ HMAC के रूप में सहेजा जाता है) के हर link पर `PAYMENT_DEPOSIT_MAX_OPEN_PER_CLIENT` (2) खुले रह सकते हैं (`409`), इसलिए link रखने वाला कोई भी दूसरे भुगतानकर्ता की जगह नहीं ले सकता; एक link सभी clients से हर `PAYMENT_DEPOSIT_LINK_WINDOW_MS` (5 मिनट) में `PAYMENT_DEPOSIT_LINK_BUDGET` (20) नए deposits लेता है, एक दोबारा भरने वाला budget जिसका जवाब `429` और `Retry-After` है, कभी खुले deposits की गिनती नहीं जो भुगतानकर्ताओं को रोक सके। अपनी समय-सीमा बीत चुका बिना भुगतान वाला deposit किसी गिनती में नहीं आता। Live quote से पहले link के advisory lock के तहत जगह reserve होती है (`payment_deposit_reservation`), इसलिए एक साथ आए requests गिनती को साथ में पार नहीं कर सकते। हर client address का budget: `payment-links:deposit-assets` (30 प्रति मिनट), `payment-links:quote` (30), `payment-links:deposits` (10), `payment-links:deposit-read` (60)। मर्चेंट किसी link के लिए दोनों बढ़ा सकता है (create पर या `PATCH` से `depositLimits`), प्रति भुगतानकर्ता `PAYMENT_DEPOSIT_MAX_OPEN_PER_CLIENT_CEILING` (10) और प्रति window `PAYMENT_DEPOSIT_LINK_BUDGET_CEILING` (200) तक, जिनकी जाँच यहीं होती है।
- **न्यूनतम राशियाँ।** Routes की अपनी न्यूनतम राशियाँ होती हैं जो समय के साथ बदलती हैं। `GET /v1/payment-intents/{id}/route-check` link की राशि के लिए मुख्य origins (`PAYMENT_ROUTE_PROBE_ORIGINS`) का dry quote लेता है, ताकि dashboard उनके बारे में चेतावनी दे जो इसे नहीं चुका सकते (link को कभी रोकता नहीं); `deposit-assets` यही जाँच `routes` के रूप में लौटाता है, ताकि checkout उन origins को कारण के साथ बंद करे। ठुकराया गया quote `400 provider_error` है, उसके कारण के साथ, जो किसी deposit address के बनने से पहले दिखता है।
- **भुगतानकर्ता का ईमेल और रसीद।** Hosted checkout भुगतान का कोई भी तरीका दिखाने से पहले ईमेल माँगता है और उसे `POST /v1/payment-links/{id}/payer` से एक checkout session के रूप में दर्ज करता है: पहली call एक random `payerToken` लौटाती है (सिर्फ़ उसका SHA-256 सहेजा जाता है, और वह कभी log नहीं होता), जिसे पेज रखता है और अपनी अगली calls में भेजता है (बदला हुआ ईमेल, `events`, `deposits`)। हर session अपना ईमेल रखता है और कोई दूसरे का नहीं बदल सकता, इसलिए दूसरा visitor कभी भुगतानकर्ता को नहीं रोकता। अपने token के साथ session `events` पर यह भी दर्ज करता है कि वह किससे भुगतान करता है (`address`, वह खाता जिससे उसका wallet भुगतान करता है; `txHash`, वह transaction जो wallet ने लौटाया)। भुगतान सफल होने पर `PaymentReceiptsService` इस service के mailer (`MAIL_*`) से उस session की भाषा में रसीद भेजता है, जिसे सभी replicas में एक बार claim किया जाता है और `PaymentReceiptSweeperService` तीन दिन तक दोबारा कोशिश करता है: दूसरे नेटवर्क से भुगतान में deposit के session को (सिर्फ़ उसे वह deposit address मिला); वरना उस session को जिसका दर्ज transaction settlement से मेल खाता है (सिर्फ़ खाता कुछ साबित नहीं करता, क्योंकि addresses सार्वजनिक हैं; प्रमाण तभी गिना जाता है जब वह transaction के on-chain समय से `PAYMENT_PAYER_PROOF_MARGIN_MS` (30 s) पहले दर्ज हुआ हो, वह समय अज्ञात हो तो कभी नहीं, और दो sessions से मेल खाए तो कभी नहीं); वरना, जब ठीक एक session ने ईमेल दिया हो, उसे; वरना किसी को नहीं (`receiptSkippedAt`), और मर्चेंट दिए गए ईमेल `GET /v1/payment-intents/{id}/payer-emails` से पढ़ता है। `sent` की सूचना कुछ साबित नहीं करती और कुछ तय नहीं करती। भुगतानकर्ता मर्चेंट के customers से (`emailProvidedByPayer: true`: सत्यापित नहीं) सिर्फ़ प्रमाण (deposit या मेल) पर जुड़ता है, मर्चेंट के बनाए customer में कभी नहीं मिलाया जाता। Checkout के बाहर scan किए गए wallet link में ईमेल नहीं होता, इसलिए उसकी रसीद नहीं जा सकती।
- **ऐसा पता जिसे किसी ने सत्यापित नहीं किया, इसलिए रसीद सीमित है।** रसीद में सिर्फ़ वही होता है जो यह service बनाती है (राशि, asset, नेटवर्क, तारीख, भुगतान id और transaction, और checkout पर भुगतान के पेज व explorer पर transaction के links), link का संदेश या मर्चेंट का कोई और टेक्स्ट कभी नहीं। एक पते को सभी मर्चेंट से मिलाकर दिन में अधिकतम `PAYMENT_RECEIPT_MAX_PER_RECIPIENT` (10) रसीदें मिलती हैं, और एक मर्चेंट अधिकतम `PAYMENT_RECEIPT_MAX_PER_MERCHANT` (1000) भेजता है: किसी भी सीमा से ऊपर की रसीद window का इंतज़ार करती है। बचा हुआ जोखिम: जिस भुगतानकर्ता का wallet अपना transaction नहीं बताता (जैसे दूसरे डिवाइस पर scan किया गया wallet link), उसे ऐसे link पर जहाँ कई sessions ने ईमेल दिया, अपने-आप रसीद नहीं मिलती; मर्चेंट दिए गए ईमेल देखता है।

Arc भी एक payment network है, जिसे native रूप से settle किया जाता है (ऊपर Arc वाला section देखें): `PAYMENT_NETWORKS` सभी chains हैं, फिर वे बाकी networks जिन तक route पहुँचता है, कुल 36। Route Arc तक नहीं पहुँचता, इसलिए Arc link का भुगतान कभी किसी दूसरे network से नहीं होता।

### Sandbox: test networks पर payment links

Cross-chain route का कोई test network नहीं है, इसलिए deposit addresses से भुगतान होने वाले network पर `dev` key का link इस service के अपने sandbox (`src/sandbox-settlement/`) में settle होता है, उन्हीं routes, deposit statuses और `PAYMENT_INTENT_*` webhooks के पीछे। `GET /v1/payment-intents/networks` हर network के लिए, caller की key के हिसाब से, बताता है कि वहाँ link बन सकता है या नहीं, किस asset में, और नहीं तो क्यों।

- **एक भुगतान कैसे चलता है।** हर deposit address उसी एक भुगतान के लिए `SANDBOX_DEPOSIT_SEED` से derive होता है, और उसका path deposit के `correlationId` के रूप में रखा जाता है (key कभी store नहीं होती): EVM networks पर hardened path `m/44'/60'/7007'/a'/b'` पर BIP-32, और NEAR (coin 397, एक implicit account), Sui (784) और Aptos (637) पर `m/44'/<coin>'/7007'/a'/b'` पर SLIP-0010 ed25519। XRP Ledger पर payer सीधे treasury को ही भुगतान करता है, उस भुगतान के लिए बने destination tag के साथ, जो deposit का `depositMemo` है और जिसे payer को जोड़ना ज़रूरी है: हर भुगतान के लिए अलग account हो तो किसी के भी उसे भुगतान कर पाने से पहले उसे एक reserve और एक trustline चाहिए होती। `SandboxDepositObserverService` origin test network पर जो पहुँचा उसे पढ़ता है (उस address का test stablecoin balance; XRP Ledger पर, वह tag रखने वाले validated payments, delivered amount के हिसाब से); राशि पहुँचते ही treasury link के test network पर मर्चेंट को link की राशि भेजती है, और deposit `SUCCEEDED` हो जाता है, वही payout intent का `txHash` बनता है। Deadline के बाद आया deposit treasury से origin network पर `refundTo` को refund होता है। हर payout और refund broadcast से पहले sign होकर `sandbox_payout` में लिखा जाता है (हर deposit और kind के लिए एक), फिर final होने तक उन्हीं bytes के साथ दोबारा broadcast होता है और कभी दूसरी बार sign नहीं होता, इसलिए crash या दूसरी replica कभी दो बार भुगतान नहीं करती। जो transfer अब execute नहीं हो सकता (अपने XRP Ledger `LastLedgerSequence`, अपने NEAR block hash या अपनी Aptos expiration के बाद, या जिसके Sui inputs खर्च हो चुके हों) वह deposit को `FAILED` पर खत्म करता है।
- **एक के बदले एक, कोई commission नहीं।** सिर्फ़ network का test stablecoin लिया और दिया जाता है: जहाँ official test USDC है वहाँ वह, और जहाँ नहीं है वहाँ `cUSD` (`contracts/SandboxUsd.sol`, 6 decimals, इसी repo से deploy)। Quote एक के बदले एक होता है, बिना commission और slippage के; mainnet price कभी इस्तेमाल नहीं होता। Sandbox link `crossChainFeeBps` 0 record करता है। Open amounts mainnet की तरह काम करते हैं; मर्चेंट फ़ीस वाला link अभी sandbox में settle नहीं होता (`400 merchant_fee_unsupported`)।
- **कहाँ settle होता है।** Test USDC: Sepolia, Base Sepolia, Arbitrum Sepolia, OP Sepolia, Polygon Amoy, Avalanche Fuji, Plasma Testnet, X Layer Testnet, XRP Ledger Testnet, NEAR Testnet, Sui Testnet और Aptos Testnet, और Monad Testnet पर भुगतान करने वाले network के रूप में (Monad link native तरीके से भुगतान होता है)। cUSD: BNB Smart Chain Testnet, Gnosis Chiado, Berachain Bepolia और Robinhood Chain Testnet, जब `SANDBOX_CUSD_ADDRESSES` उसका deployment बताए। हर test USDC ने on-chain अपना symbol और 6 decimals लौटाए। हर node पर भरोसा करने से पहले उसे जाँचा जाता है, इसलिए कोई भी sandbox client किसी mainnet तक नहीं पहुँच सकता: EVM chain id (chainlist से भी जाँचा गया), XRP Ledger का `network_id` 1, NEAR का `chain_id` `testnet`, Sui का testnet chain identifier, Aptos का `chain_id` 2। Scroll का test network बंद कर दिया गया, इसलिए Scroll link settle नहीं होता। Abstract (EraVM), HyperCore, Starknet (उसका test USDC मौजूद है, लेकिन treasury से भुगतान के लिए एक deployed Starknet account और Stark-curve signing चाहिए) और बाकी networks अभी settle नहीं होते; networks route कारण बताता है।
- **चलाना।** Treasury हर payout और refund देती है, इसलिए उसे हर network का gas coin और test stablecoin चाहिए; बिना funds की treasury से deposits बस इंतज़ार करते हैं (जो transfer वह अभी नहीं दे सकती, वह sign नहीं होता)। EVM networks पर यह `SANDBOX_TREASURY_PRIVATE_KEY` का address है; XRP Ledger, NEAR, Sui और Aptos पर यह हर network की अपनी key है, उसी से derive की गई (network के label के साथ HKDF-SHA256), इसलिए कोई और variable नहीं चाहिए। `npm run sandbox:keys -- --out <file>` repo के बाहर एक file में seed, treasury और cUSD deployer key बनाता है, `npm run sandbox:status -- --secrets-file <file>` हर network पर treasury का address और balances print करता है, और `npm run sandbox:deploy-cusd -- --network bsc --secrets-file <file>` cUSD deploy करके `SANDBOX_CUSD_ADDRESSES` की entry print करता है। Set न हो तो sandbox बंद रहता है और deposit addresses वाला हर network `dev` key को `available: false` देता है।
- **हर network के लिए।** XRP Ledger और NEAR को, treasury के पास उनका gas coin आते ही, एक बार का setup चाहिए: `npm run sandbox:prepare -- --secrets-file <file>` XRP Ledger पर test USDC की trustline जोड़ता है (तब तक treasury को किया गया payer का भुगतान उसके अपने wallet में ही fail होता है, और funds उसी के पास रहते हैं) और NEAR पर treasury को test USDC के साथ register करता है। XRP Ledger पर payout तब तक इंतज़ार करता है जब तक मर्चेंट के account पर test USDC की trustline न हो (उसे सिर्फ़ वही account जोड़ सकता है) और वह deposit authorization के बिना payments स्वीकार न करे। NEAR पर किसी account को token रखने से पहले उसके साथ register होना ज़रूरी है: treasury payer का इंतज़ार करते हुए हर deposit account को register करती है, और हर payout और refund अपने recipient को उसी transaction में register करता है। Sui पर treasury सिर्फ़ coin objects खर्च करती है: उसके address balance में credit हुआ test SUI या USDC खर्च नहीं होता, और `sandbox:status` उसे अलग दिखाता है। Sui को उसकी GraphQL service से पढ़ा जाता है, क्योंकि उसके public nodes अब JSON-RPC का जवाब नहीं देते। Payers के deposits अपने deposit addresses पर रहते हैं, और XRP Ledger पर treasury में (अभी sweep नहीं)।

### Checkout sessions: एक purchase, उसे चुकाने का हर तरीका

`POST /v1/checkout/sessions` एक hosted checkout है: merchant बताता है कि उसे क्या मिलेगा (`chain` पर किसी asset की `amount`, उसके अपने `destination` पर), buyer बाद में कहाँ जाए (`successUrl`, `cancelUrl`) और उसका अपना `reference`, फिर buyer को `url` पर भेजता है। Buyer जैसे भी भुगतान करे, session `completed` (`CHECKOUT_SESSION_COMPLETED`) या `expired` (`CHECKOUT_SESSION_EXPIRED`) पर खत्म होता है, हर एक का एक durable webhook।

- **Methods.** यह release `crypto` देती है: session का payment intent, उसके network पर किसी भी wallet से या किसी दूसरे network से deposit address के ज़रिए भुगतान किया गया। Fiat methods बाद की releases में आते हैं और merchant की तरफ़ बिना बदलाव के `methods` में दिखते हैं।
- **हर session का एक intent.** Intent merchant की key से, session की id से निकले memo के तहत बनता है, जो intent की idempotency key है, इसलिए retry कभी दूसरा intent नहीं बनाता। Session कभी उससे ज़्यादा नहीं चलता: `expiresAt` intent की deadline है, जब तक `expiresInMinutes` कम न माँगे।
- **Completion.** Intent के `PAYMENT_INTENT_SUCCEEDED` पर, हर read पर, और observer के schedule (`OBSERVER_ENABLED`) पर चलने वाले sweep पर, जो `expiresAt` पार कर चुके sessions को expire भी करता है। उसके बाद आया भुगतान एक `expired` session को complete करता है: पैसा merchant तक पहुँच गया। `POST /v1/checkout/sessions/{id}/expire` पहले intent cancel करता है, ताकि cancel हुए order का भुगतान न हो सके।
- **Page.** `GET /v1/payment-links/checkout-sessions/{id}` buyer का view है, keyless `/v1/payment-links/` route के तहत बिना key पढ़ा जाता है: session का uuid ही capability है, और इसमें न `reference`, न wallet, न account होता है।
- वही `Idempotency-Key` वही terms के साथ वही session लौटाती है; दूसरे terms के साथ `409 idempotency_conflict`। Shared public key refuse होती है।

### Solana और Monad पर wallet sign-in

`POST /v1/wallet/auth/finish` और `PUT /v1/wallet/backup` एक वैकल्पिक `chain` और खाता
`address` के रूप में लेते हैं; Stellar के लिए `stellarAddress` अब भी स्वीकार होता है,
और `chain` व `address` के साथ अब भी लौटाया जाता है। Solana या Monad खाता जिस challenge
पर हस्ताक्षर करता है उसमें पहली पंक्ति के बाद एक `chain: <chain>` पंक्ति होती है — एक
ही ed25519 कुंजी Stellar और Solana दोनों का पता है, और यह पंक्ति एक के लिए बने
हस्ताक्षर को दूसरे को खोलने से रोकती है — जबकि Stellar challenges byte-दर-byte नहीं
बदलते। Solana UTF-8 bytes पर ed25519 से हस्ताक्षर करता है (`signMessage`; base64 या
base58); Monad EIP-191 `personal_sign` से (0x-hex; high-s हस्ताक्षर अस्वीकार होते हैं)।
Monad पता अपनी EIP-55 वर्तनी में सहेजा जाता है। Recovery setup
(`POST /v1/wallet/recovery/setup`) केवल Stellar रहता है। खाते की
keys हर chain पर एक ही तरह जारी होती हैं (देखें
[कोई भी request developer platform पर निर्भर नहीं है](#कोई-भी-request-developer-platform-पर-निर्भर-नहीं-है))।

Arc accounts Monad accounts की तरह sign in करते हैं: एक `chain: arc` line, EIP-191 `personal_sign`, और EIP-55 spelling।

किसी `isolated` wallet app में account, उसके backups और उसके addresses उन सभी networks पर हो सकते हैं जिन पर payment links settle होते हैं, Aleo को छोड़कर, जिसके signatures के लिए ऐसा कोई verifier नहीं है जिसे यह service ship कर सके (`WALLET_CHAINS`, 35 networks)। हर network challenge पर वैसे ही sign करता है जैसे उसके अपने wallets किसी message पर करते हैं (`src/chains/wallet-message-signature.ts`): बाकी EVM networks Monad की तरह; Fogo Solana की तरह; Bitcoin, Litecoin, Dogecoin, Bitcoin Cash, Dash और Zcash एक BIP-137 signed message से (base64, हर coin की अपनी magic line; legacy, P2SH-SegWit और native SegWit addresses, Taproot कभी नहीं); Tron TIP-191 से (`signMessageV2`, 0x-hex); Sui एक personal message से (उसका serialized signature, base64); NEAR implicit accounts bytes पर ed25519 से। XRP Ledger, Aptos, Movement, Cardano, TON और Starknet पर address key का hash होता है, इसलिए signature key को `<public key hex>:<signature hex>` के रूप में साथ लाता है, और address वही होना चाहिए जो वह key बनाती है: TON पर default id वाला उसका wallet v5r1 या v4r2, Starknet पर दो आम account classes में से किसी में उसका account, deployed हो या नहीं। Cosmos Pay Wallet, और वे `shared` apps जिनके users उसके ज़रिए sign in करते हैं, Stellar, Solana, Monad और Arc पर ही रहते हैं: `X-Cosmos-App` के बिना कोई दूसरी chain `400 validation_failed` पाती है।

### हर chain पर एक wallet के addresses

Wallet एक ही seed से Stellar, Solana, Monad और Arc पर एक-एक address derive करता है,
लेकिन sign in उनमें से एक से करता है और payment सीधे device से करता है, इसलिए यह
service सिर्फ़ उसी sign-in address को जानती। `PUT /v1/wallet/addresses` बाकी addresses
को account के साथ store करता है (`wallet_account_address`, हर account और chain के लिए
एक row), ताकि हर wallet की public on-chain activity (volume, active wallets) बाद में
गिनी जा सके।

- **हर address खुद को साबित करता है।** Account challenge पर हस्ताक्षर करता है, जैसे
  backup के लिए (recovered Stellar account का मौजूदा signer भी), और हर listed address
  वही bytes अपनी key से sign करता है: `Cosmos Pay Wallet addresses`, फिर wallet app
  में `app:`, Stellar पर न होने वाले account के लिए `chain:`, `account:`, `addresses:`
  (`{chain}:{address}` lines का SHA-256 hex, sorted और `\n` से जुड़ी हुई) और
  `at:`। एक भी हस्ताक्षर verify न हो तो पूरी list अस्वीकार होती है
  (`400 wallet_signature_invalid`), और `signedAt` पर sign-in वाली दस मिनट की window
  लागू होती है।
- **हर chain पर एक address।** ज़्यादा से ज़्यादा 8 entries और हर chain की एक; account
  की अपनी chain पर entry खुद account ही होनी चाहिए (`400 validation_failed`)। हर
  listed chain upsert होती है, इसलिए दोबारा import किया गया seed उसे overwrite करता
  है, और list में छोड़ी गई chain अपना address रखती है। Monad और Arc addresses अपनी
  EIP-55 spelling में store होते हैं।
- **सिर्फ़ मौजूद account के लिए।** List realm के (Cosmos Pay Wallet का, या
  `X-Cosmos-App` से named wallet app का) हर उस account को जाती है जिसका sign-in
  address `account` है; कोई न हो तो `404 wallet_account_mismatch`, जो हर हस्ताक्षर
  verify होने के बाद ही दिया जाता है। इसका budget `wallet-addresses` है (हर client
  address के लिए हर दस मिनट में 20), और wallet app delete करने पर उसके accounts की
  rows भी delete होती हैं।

### Easy recovery: दो devices के बीच wallet ले जाना

`/v1/wallet/easy-recovery` एक wallet को उस device से जिस पर वह है (पुराना) दूसरे
device (नया) पर ले जाता है, एक ऐसे mailbox के ज़रिए जो पाँच मिनट जीता है और जिसे
यह service खोल नहीं सकती:

1. नया device एक X25519 key pair बनाता है, `POST /v1/wallet/easy-recovery/sessions`
   (`receiverKey`: public key, base64url) से session खोलता है और session के `id`
   और उस key वाला QR दिखाता है, और कुछ नहीं।
2. पुराना device उसे scan करता है, व्यक्ति पुष्टि करके unlock करता है, और wallet
   अपना secret उस key के लिए seal करता है (ECIES, device पर), पाँच अंकों का एक
   random code चुनता है, दोनों को `POST …/sessions/{id}/offer` से भेजता है और code
   दिखाता है।
3. व्यक्ति नए device पर code टाइप करता है, जो `POST …/sessions/{id}/claim` बुलाता
   है, sealed secret पाता है और उसे वहीं खोलता है। दोनों devices
   `GET …/sessions/{id}` poll करते हैं (`open` → `offered` → `claimed`)।

| जवाब | कब |
| ------ | ---- |
| `201` `{ id, expiresAt }` | Session खुल गया, पाँच मिनट के लिए |
| `200` `{ status, expiresAt }` | एक poll। कभी key, sealed secret या code नहीं |
| `200` `{ status: "offered" }` | पहला offer |
| `200` `{ ciphertext }` | सही code, केवल एक बार |
| `404 easy_recovery_not_found` | अनजान, expired, burned, या (claim पर) पहले ही claimed |
| `409 easy_recovery_already_offered` | दूसरा offer: पहला जीतता है |
| `409 easy_recovery_not_offered` | Offer से पहले claim: पहले `offered` तक poll करें |
| `422 easy_recovery_code_invalid` | गलत code; `details.attemptsLeft` बताता है कितनी कोशिशें बाकी हैं |
| `410 easy_recovery_burned` | पाँचवाँ गलत code: session और sealed secret मिटा दिए जाते हैं |

साझा public API key इसे क्यों बुला सकती है:

- **यह service जो रखती है उसे खोल नहीं सकती।** इसके पास receiving private key
  कभी नहीं होती, और यह ऐसी `receiverKey` अस्वीकार करती है जो low-order X25519
  point हो, जिसका shared secret कोई भी निकाल सकता है। पुराने device को भी उसे
  अस्वीकार करना चाहिए।
- **Phishing page को code ही रोकता है।** जो page अपना QR दिखाता है उसके पास
  receiving key होती है, इसलिए वह sealed secret पढ़ सकता है; फिर भी उसे पीड़ित की
  screen पर दिखा code चाहिए। पाँच गलत codes session मिटा देते हैं। हर गलत code
  Postgres में एक conditional update से गिना जाता है और सही code केवल limit से नीचे
  स्वीकार होता है, इसलिए parallel भेजे गए अनुमानों को पाँच से ज़्यादा मौके नहीं
  मिलते। केवल `{id}:{code}` का SHA-256 रखा जाता है, और claim उसे secret के साथ
  मिटा देता है।
- **एक offer, पाँच मिनट।** पहला offer जीतता है, और `expiresAt` के बाद हर route 404
  देता है। एक sweeper expired rows को `WALLET_AUTH_SWEEP_*` के schedule पर मिटाता
  है; claimed session तब तक केवल इसलिए रखा जाता है कि पुराने device का poll
  `claimed` पढ़ सके।
- **Session id एक handle है, record token नहीं।** यह 128 random bits है, कभी list
  नहीं होता, और उसका read केवल status लौटाता है। यह request logs के paths में
  दिखता है; इसे रखने से code के पाँच अनुमान मिलते हैं, secret कभी नहीं। सब कुछ
  Postgres में है, इसलिए हर replica उसी row पर गिनती करता है।

हर route के budgets (हर client address के लिए)
`src/easy-recovery/easy-recovery.constants.ts` में हैं।

### Wallet apps: आपके अपने users के लिए sign-in

Wallet app किसी organization का अपना product है जो अपने users को wallet sign-in से
sign in कराता है: Cosmos Pay के अपने Authentik sources के ज़रिए Google,
GitHub, X या Discord (Google और GitHub app के अपने OAuth client के साथ,
जब app अपना client लाता है), या एक ईमेल कोड, और अंत में एक non-custodial
wallet मिलता है जो केवल user के device के पास होता है, उसी seed, backups और
challenges के साथ जो Cosmos Pay Wallet के हैं। Organization app को `/v1/wallet-apps`
के तहत register करता है (`wallet-apps:read` / `wallet-apps:write`, key के
`X-Consumer-Org` तक सीमित; बिना organization वाली key को
`403 wallet_app_organization_required` मिलता है, और एक organization के अधिकतम 20
apps हो सकते हैं)। App के pages वही `/v1/wallet/auth/*` routes साझा public key और
`X-Cosmos-App: {appId}` के साथ call करते हैं।

- **दो modes, बनाते समय तय।** `isolated`: app अपना अलग realm है, इसलिए एक व्यक्ति का
  हर app में एक account, एक wallet और backups का एक set होता है, और दो apps में एक
  ही ईमेल दो अजनबी हैं। `shared`: व्यक्ति अपने Cosmos Pay Wallet से sign in करता है।
  अभी केवल `isolated` apps sign in करते हैं: जब तक wallet की तरफ़ का हिस्सा ship
  नहीं होता, approve हो चुके `shared` app को sign-in routes पर
  `400 wallet_app_unavailable` मिलता है।
- **`shared` app को पहले Cosmos Pay की approval चाहिए।** यह लोगों के अपने wallets
  तक पहुँचता है, इसलिए हर organization को यह नहीं मिलता: create में `reviewRequest`
  होता है (app क्या है और उसे व्यक्ति का अपना wallet क्यों चाहिए, 20 से 1000 अक्षर)
  और app `review.status: pending` से शुरू होता है। कोई operator प्लेटफ़ॉर्म कंसोल से
  इसे approve करता है, या ऐसे note के साथ reject करता है जिसे developer पढ़ता है
  (`POST /v1/admin/wallet-apps/{id}/approve` और `/reject`, audited, और अगर reviewer
  के पढ़ने के बाद app बदल गया हो तो refuse होते हैं)। तब तक sign-in routes
  `403 wallet_app_not_approved` देते हैं। Reject हुआ app
  `POST /v1/wallet-apps/{id}/review` से फिर से माँगता है, और जिस approved app का
  नाम, logo या origins बदलते हैं वह वापस pending में चला जाता है: जो approve हुआ,
  वही लोग देखते हैं। `isolated` app का कोई review नहीं होता।
- **केवल app के pages से।** `X-Cosmos-App` लेने वाला हर route browser के `Origin` की
  app के `allowedOrigins` से हूबहू तुलना करता है (https, या localhost पर http), और
  किसी भी दूसरे page को `403 wallet_app_origin_not_allowed` देता है। App के OAuth
  callbacks के लिए उसके `returnUrls`, `WALLET_AUTH_RETURN_URLS` की जगह लेते हैं।
  `status: disabled` हर sign-in और token renewal रोक देता है और users को रखता है।
  `DELETE` app को हमेशा के लिए हटा देता है, उसके realm के साथ एक ही transaction
  में: `isolated` app के accounts, उनके backups और कोई भी खुला sign-in (wallets
  users के devices पर रहते हैं); `shared` app के users अपना Cosmos Pay Wallet रखते
  हैं।
- **Methods app के और deployment के होते हैं।** `X-Cosmos-App` के साथ,
  `GET /v1/wallet/auth/providers` वह list करता है जो app ने enable किया (`methods`)
  और जो वह offer कर सकता है, और `oauth/authorize` और `email/start` बाकी सब refuse
  करते हैं। Authentik का अपना login page किसी app को कभी offer नहीं होता, क्योंकि वह
  operator के हर दरवाज़े को list करता है, और कोई app कभी किसी direct OAuth provider
  पर नहीं भेजा जाता: हर OAuth method एक Authentik source से होकर जाता है। `x` और
  `discord` deployment के sources हैं (`WALLET_AUTH_OIDC_SOURCES`)। Code वाला ईमेल
  app का नाम लेता है और बताता है कि sign-in Cosmos Pay देता है। नाम के साथ app का
  logo वह तभी दिखाता है जब logo का domain साबित करे कि वह app का है: वह
  `/.well-known/cosmos-pay.json` को `{ "walletApps": ["app_…"] }` के रूप में app की
  id के साथ serve करता है, जिसे हर बार पढ़ा जाता है जब app logo के साथ save होता है
  (`logoInEmail` बताता है कि वह पास हुआ या नहीं)। isolated app को कोई review नहीं
  करता, और `allowedOrigins` में domain लिखना कुछ साबित नहीं करता, इसलिए कोई भी दूसरा
  logo सिर्फ़ developer platform पर रहता है। Provider के pages app को उसी तरह दिखाते
  हैं: operator की Authentik theme उसे flow के URL के `state` से पढ़ती है
  (`GET /v1/wallet/auth/oauth/session/{state}/app`: नाम, और logo केवल उन्हीं शर्तों
  पर) और उसे Cosmos के साथ रखती है।
- **Google और GitHub Cosmos Pay का sign-in हैं, जब तक app अपना client न लाए।**
  जिस app में कुछ भी set up नहीं है, वह अपने users को deployment के Google और
  GitHub sources से sign in कराता है, जैसे X और Discord के साथ, इसलिए वह बनते ही
  काम करता है (फिर भी अपने realm में: उसके accounts, wallets और identity tokens
  उसके अपने हैं)। `PUT /v1/wallet-apps/{id}/oauth/{method}` (`google` या `github`)
  developer का `clientId` और `clientSecret` लेता है और Authentik के API के ज़रिए
  केवल उसी app के लिए एक source बनाता है, जिसका flow
  `wallet-source-wa-<app>-<method>` है; वह केवल उन्हीं users को ढूँढता है जिन्हें
  उसने खुद enroll किया, कभी ऐसे account को नहीं जिसके पास संयोग से वही ईमेल हो।
  Secret Authentik को जाता है और यहाँ न कभी store होता है, न किसी जवाब में लौटता
  है। Flow पहले browser को Authentik से sign out करता है (stage `cosmos-wallet-source-logout`, जिसे wallet के सभी source flows साझा करते हैं): Authentik किसी source से लौटे account को उसी user से link कर देता है जो browser में signed in है, इसलिए इसके बिना किसी दूसरी Cosmos Pay सेवा में signed in व्यक्ति app को अपनी वही identity दे देता। `GET /v1/wallet-apps/{id}` हर method का `clientId` और provider के console में
  register करने के लिए `redirectUri` देता है (जो client save होने से पहले ही पता
  होता है), और `DELETE /v1/wallet-apps/{id}/oauth/{method}` source हटा देता
  है। जब तक कोई client save रहता है, method उसी का उपयोग करता है; उसके बिना
  वह deployment के उसी नाम वाले source का उपयोग करता है, जो केवल वहीं offer
  होता है जहाँ `WALLET_AUTH_OIDC_SOURCES` उसे list करता है। Save करने के लिए
  `WALLET_AUTH_AUTHENTIK_API_TOKEN` चाहिए; उसके बिना route `503 misconfigured` देता
  है, और Authentik की error `502 provider_unavailable` है (फिर से save करने पर
  आधा-अधूरा save ठीक हो जाता है)। App delete करने पर पहले उसके sources हटते हैं, और
  अगर Authentik तक नहीं पहुँचा जा सकता तो app बना रहता है।
- **हर app वे chains चुनता है जिन पर उसके users के wallets होते हैं।** `chains`
  (`stellar`, `solana`, `monad`, `arc`, कम से कम एक; create में कोई chain न हो तो
  Stellar; `isolated` app में कोई भी wallet chain, `shared` app में केवल ये चार, जिसके users के wallets Cosmos Pay Wallet में होते हैं) बनाते समय तय होता है और बाद में बदल सकता है। `X-Cosmos-App` के साथ
  `GET /v1/wallet/auth/providers` यही list देता है, इसलिए app का page वे wallets
  बनाता है और हर एक को `finish` से जोड़ता है। किसी भी दूसरी chain पर नए wallet को
  `400 wallet_app_chain_not_allowed` मिलता है; account के पास पहले से मौजूद wallet
  कभी refuse नहीं होता, इसलिए कोई chain हटाने से किसी की पहुँच नहीं छिनती। Identity
  token और users list केवल app की chains वाले wallets का नाम लेते हैं: बाकी wallets
  अपने backups के साथ account में रहते हैं, और chain वापस आने पर वापस आ जाते हैं।
- **App line।** App में, device जिस भी challenge पर हस्ताक्षर करता है (`finish`,
  `PUT /v1/wallet/backup`, `PUT /v1/wallet/addresses`), उसमें पहली line के ठीक बाद और `chain:` से पहले
  `app: {appId}` होता है, इसलिए एक app के लिए बना हस्ताक्षर न दूसरा app खोलता है न
  Cosmos Pay Wallet, जिसके challenges byte-दर-byte नहीं बदलते। Session token अपना
  realm साथ रखता है, और `finish` कहीं और शुरू हुए token को refuse करता है
  (`401 wallet_session_invalid`)।
- **App के backend को क्या मिलता है।** App में `finish` कोई gateway keys mint नहीं
  करता: यह `userId` और `identityToken` देता है, एक EdDSA (Ed25519) JWT जिसमें
  `iss` = `WALLET_AUTH_PUBLIC_BASE_URL`, `aud` = app id, `sub` = उस app में user की
  id (हर app में अलग), `email`, `email_verified`, `name`, `picture`, `auth_method`
  और `wallets` होते हैं, एक घंटे के लिए valid। Backend इसे किसी भी JOSE library से
  app के अपने key set, `GET /v1/wallet-apps/jwks/{appId}` (keyless, दस मिनट तक cache
  करने योग्य, app के `jwksUrl` के रूप में दिया जाता है), के against verify करता है।
  Device इसे `POST /v1/wallet/auth/token` से renew करता है, wallet key से
  `Cosmos Pay Wallet session` / `app:` / `account:` / `at:` पर हस्ताक्षर करके; जिस
  address का app में कोई account नहीं, उसे `404 wallet_account_mismatch` मिलता है,
  और यह जवाब केवल हस्ताक्षर verify होने के बाद दिया जाता है।
- **हर app अपनी खुद की keys से sign करता है।** हर app को बनते समय एक random Ed25519
  key मिलती है, जो कभी किसी deployment secret से derive नहीं होती और कभी किसी दूसरे
  app के साथ साझा नहीं होती, इसलिए leak हुई key केवल एक app के लिए sign करती है और
  उसे rotate करने से कोई दूसरा app प्रभावित नहीं होता। उसका seed at rest
  `WALLET_BACKUP_ENCRYPTION_KEY` के तहत seal करके रखा जाता है (app और key id से
  बंधा); `kid` key का RFC 7638 thumbprint है। `GET /v1/wallet-apps/{id}/keys` app की
  keys list करता है, और `POST /v1/wallet-apps/{id}/keys/rotate` एक नई key बनाता है:
  पिछली key token की lifetime और cache का समय मिलाकर (70 मिनट) key set में रहती है,
  ताकि कोई sign out न हो, जब तक `revokePrevious: true` उसे तुरंत न हटा दे, जिससे
  उसके sign किए हर token का verify होना बंद हो जाता है।
  `WALLET_BACKUP_ENCRYPTION_KEY` के बिना, किसी app का `finish`, token renewal और key
  set `503 misconfigured` देते हैं।
- **Users।** `GET /v1/wallet-apps/{id}/users` app के users को pages में देता है,
  सबसे हाल में देखे गए पहले, उनके ईमेल, नाम, sign-in method और wallet addresses के
  साथ, और `GET /v1/wallet-apps/{id}` उन्हें गिनता है (सभी, और पिछले 30 दिनों के)।
- **Apps में नहीं:** sponsored recovery setup (`POST /v1/wallet/recovery/setup` किसी
  app के session को `409 wallet_recovery_setup_refused` देता है)।
- **Gateway।** App के pages अपने खुद के origins से call करते हैं, जिनका keyed route
  की CORS list में नाम नहीं है: `/v1/wallet/*` को ऐसी CORS policy के साथ serve करें
  जो बिना credentials के किसी भी origin को admit करे और `X-Cosmos-App` और
  `X-Wallet-Session` headers की अनुमति दे (यह service origin को app की list से
  जाँचती है), और `GET /v1/wallet-apps/jwks/*` के लिए एक keyless prefix route जोड़ें।

## साझा सार्वजनिक API key

open-source वॉलेट एक ऐसी API key के साथ आता है जो सब साझा करते हैं, ताकि कोई भी
रजिस्टर किए बिना swap कर सके, liquidity जोड़ सके या pay link बना सके। इन कॉल पर
`community` plan का कमीशन लगता है (65 bps, सबसे ऊँची दर, Starter जितनी); paid plan पर कम दर
मिलती है। gateway यह दर ठीक उसी तरह inject करता है जैसे private key के लिए करता है
(देखें `resolvePlanCommissionBps`)।

फ़र्क tenancy का है। हर anonymous caller एक ही APISIX consumer के रूप में आता है,
और read endpoints consumer के आधार पर rows filter करते हैं:

```ts
// swaps.service.ts
where: { id, consumer: { apisixUsername: consumer.username } }
```

इसलिए public key के तहत `GET /v1/swaps` सभी anonymous users का swap इतिहास लौटा
देता। Scopes इसे रोक नहीं सकते, क्योंकि सबके पास एक ही key है — और
`POST /v1/swaps/quote` को `swaps:read` चाहिए, वही scope जो इतिहास की सूची देता है।

**`PublicKeyGuard` एक allowlist है।** public consumer को हर उस रूट पर मना कर दिया
जाता है जिस पर `@AllowPublicKey()` नहीं लगा है, इसलिए नए रूट डिफ़ॉल्ट रूप से उसके लिए
बंद रहते हैं।

आज public key से इन तक पहुँचा जा सकता है:

| रूट | यह सुरक्षित क्यों है |
| --- | --- |
| `POST /v1/swaps/quote` | Horizon से path की कीमत निकालता है; यह request का शुद्ध function है |
| `POST /v1/swaps` | एक unsigned envelope बनाता है जिसे caller sign करता है |
| `POST /v1/swaps/:id/submit` | caller द्वारा signed envelope broadcast करता है: swap के बारे में कुछ भी, यहाँ तक कि उसकी status भी, तब तक नहीं बताया जाता जब तक body उसी swap का envelope न हो जिस पर signature हो (Monad `txHash` के लिए: जब तक उसका बताया transaction, chain से पढ़कर, उसी swap की call न हो जो उसके source ने भेजी); गलत `X-Record-Token` अस्वीकार होता है, और token न हो तो अभी के लिए अब भी स्वीकार होता है (नीचे देखें); rate limited |
| `GET /v1/cross-chain-swaps/assets` \| `POST /v1/cross-chain-swaps/quote` | NEAR Intents की token list और एक dry quote; request के शुद्ध functions |
| `POST /v1/cross-chain-swaps` | Caller के अपने funds के लिए एक deposit address; दोहराया गया `Idempotency-Key` तभी जवाब पाता है जब request मेल खाए |
| `POST /v1/cross-chain-swaps/:id/deposit` | NEAR Intents को एक transaction दिखाता है जिसे वह खुद on-chain verify करता है; गलत `X-Record-Token` अस्वीकार होता है, और token न हो तो अभी के लिए अब भी स्वीकार होता है (नीचे देखें); rate limited |
| `GET /v1/swaps/:id` \| `GET /v1/cross-chain-swaps/:id` | एक swap, उसकी id **और** उसके record token (`X-Record-Token`, नीचे देखें) दोनों से, ताकि बिना account के बना swap अपनी status पर नज़र रख सके; अब भी consumer तक सीमित |
| `GET /v1/usdt0/routes` \| `POST /v1/usdt0/quote` | Route catalogue और एक simulated quote; request के शुद्ध functions |
| `POST /v1/usdt0/transfers` | एक unsigned transaction बनाता है जिसे caller sign करता है; दोहराया गया `Idempotency-Key` तभी जवाब पाता है जब request मेल खाए |
| `POST /v1/usdt0/transfers/:id/submit` | caller द्वारा signed transaction broadcast करता है, यह जाँचने के बाद कि वह उसी transfer का है और उस पर signature है; transfer का `X-Record-Token` चाहिए; rate limited |
| `GET /v1/usdt0/transfers/:id` | एक transfer, उसकी id और उसके record token से, जैसे swap के लिए |
| `GET /v1/cctp/routes` \| `POST /v1/cctp/quote` | Route catalogue और Circle की fee table से एक quote; request के शुद्ध functions |
| `POST /v1/cctp/transfers` \| `POST /v1/cctp/transfers/submit` | एक unsigned transaction बनाता है जिसे caller sign करता है; submit सिर्फ़ उसी consumer के लिए बना transaction relay करता है (उसका `submitToken`); rate limited |
| `GET /v1/cctp/transfers/{hash}` | Public ledger और attestation data, transaction hash से पढ़ा गया |
| `POST /v1/liquidity-pools/deposit` \| `withdraw` | unsigned envelopes बनाते हैं |
| `POST /v1/liquidity-pools/operations/:id/submit` | caller द्वारा signed envelope broadcast करता है, swap submit जैसी ही जाँच के तहत; rate limited |
| `GET /v1/liquidity-pools` \| `/:poolId` \| `/positions` | Horizon से पढ़ा गया सार्वजनिक on-chain डेटा |
| `POST /v1/payment-intents/tx` \| `pay` | request से एक SEP-7 intent बनाते हैं |
| `POST /v1/activity/events` | Telemetry ingest — नीचे देखें |
| `GET /v1/assets` | सार्वजनिक asset catalog |
| `GET /v1/aliases/resolve/:name` \| `availability/:name` \| `by-address/:address` | हैंडल resolve करने वाला payer ठीक वही anonymous caller है जिसके लिए यह key बनी है; जवाब request का शुद्ध function है और उसमें मालिक का mailbox कभी शामिल नहीं होता |

मना किए गए: `GET /v1/swaps`, `GET /v1/cross-chain-swaps`, `GET /v1/usdt0/transfers`,
`GET /v1/liquidity-pools/operations{,/:id}`, `GET /v1/activity/events`,
`GET /v1/activity/summary`, हर payment-intent read, alias मालिक का हर रूट
(claim, list, पता जोड़ना या हटाना, release, recovery), और
`/v1/kyc`, `/v1/onramp`, `/v1/offramp`, `/v1/defindex` और `/v1/webhooks` के अंतर्गत सब कुछ। बिना
account वाला वॉलेट अपना इतिहास इसके बजाय Horizon से पढ़ता है, और जो id और record
token उसे दिए गए थे उनसे एक swap या transfer का पीछा करता है।

**Record tokens।** यह key हर anonymous visitor के लिए एक ही consumer है और कोई भी इसे
fetch कर सकता है, इसलिए किसी record की id secret नहीं है, और consumer के आधार पर सीमित
करना एक visitor को दूसरे के swap से बाहर नहीं रखता। इसलिए इस key पर create
(`POST /v1/swaps`, `POST /v1/cross-chain-swaps`, `POST /v1/usdt0/transfers`)
`publicToken` लौटाता है: `base64url(HMAC-SHA256(key, "<kind>:<id>"))`, हर table के लिए
एक kind, एक ऐसी key के तहत जो `APISIX_GATEWAY_SECRET` से HKDF द्वारा derive की जाती है
(label `public-record-token v1`)। उस record के routes यह token `X-Record-Token` header
में लेते हैं, जिसकी तुलना constant time में की जाती है, और गलत token पर table पढ़े जाने
से पहले वही `404` मिलता है जो ऐसे record पर मिलता है जो मौजूद नहीं है:

| रूट, public key के साथ | Token न हो तो |
| --- | --- |
| `GET /v1/swaps/{id}`, `GET /v1/cross-chain-swaps/{id}`, `GET /v1/usdt0/transfers/{id}`, `POST /v1/usdt0/transfers/{id}/submit` | अस्वीकार (`404`): ये routes नए हैं, किसी ने इन्हें बिना token के call नहीं किया |
| `POST /v1/swaps/{id}/submit`, `POST /v1/cross-chain-swaps/{id}/deposit` | अभी के लिए अब भी स्वीकार, और route तथा record id के नाम के साथ deprecation के रूप में log किया जाता है, क्योंकि वॉलेट इन्हें पहले से public key के साथ call करता है। Swap submit अब भी तब तक कुछ नहीं बताता जब तक body उस swap का signed envelope न हो। `PUBLIC_RECORD_TOKEN_REQUIRED_ON_LEGACY=true` यहाँ भी token को ज़रूरी बना देता है |

Token derive किया जाता है, store नहीं: दोहराया गया create वही token लौटाता है, और
`APISIX_GATEWAY_SECRET` rotate करने से अब तक दिया गया हर token अमान्य हो जाता है। Private
keys को न कभी token मिलता है, न कभी उसकी ज़रूरत होती है। Public page यह header भेजता है,
इसलिए gateway के CORS `allow_headers` में `X-Record-Token` होना चाहिए।

**Telemetry की अनुमति है** ताकि बिना account वाले वॉलेट की crash reports भी पहुँचें।
इस key पर आने वाले events anonymous होते हैं (एक साझा consumer), इसलिए वॉलेट भेजने से
पहले address, destination, amount और txHash हटा देता है।

guard public consumer की पहचान forwarded role
(`X-Consumer-Role: public`) **या** `APISIX_PUBLIC_CONSUMER` username — **इनमें से
किसी से भी** करता है। दोनों सेट करें: अगर gateway roles forward करना बंद कर दे, तो
username फिर भी मेल खाता है, और username के बिना guard केवल एक header पर निर्भर रहता है।

**Wallet इसे कहाँ से पाता है।** `GET /v1/public-key?env=dev|prod` बिना key और
बिना gateway secret के (`@Public()`) `{ env, apiKey }` लौटाता है, जो
`PUBLIC_API_KEY_DEV` / `PUBLIC_API_KEY_PROD` से आता है; जिस environment की key नहीं
है वह `503 misconfigured` लौटाता है। Key rotate करना इन variables को बदलना है — हर
wallet 5 मिनट के cache के भीतर नई key ले लेता है। इस path का APISIX route `key-auth`
नहीं चलाना चाहिए (कॉल करने वाले के पास अभी key नहीं है): इसे keyless route से serve
करें, जैसे `/v1/wallet/auth/oauth/callback/*`।

## कोई भी request developer platform पर निर्भर नहीं है

Developer platform developers के लिए API keys बनाता है और data दिखाता है। Client
जो कुछ भी करता है वह इससे होकर नहीं जाता: wallet और हर integration APISIX से बात
करते हैं, और APISIX इस सर्विस से। पहले ऐसा नहीं था, और platform — जो हिस्सा सबसे
ज़्यादा down होता है — हर sign-in को अपने साथ गिरा देता था:

| पहले platform से होकर जाता था | अब |
| --- | --- |
| Wallet का sign-in code भेजना | यह सर्विस भेजती है (`MAIL_FROM` + `MAIL_SMTP_*`) |
| Sign-in के अंत में wallet खाते की API keys जारी करना | यह सर्विस उन्हें APISIX में जारी करती है (`APISIX_ADMIN_URL`, `APISIX_ADMIN_KEY`) |
| किसी recovery server का email से भेजा code | हर recovery server अपना code खुद भेजता है (`RECOVERY_EMAIL_CODES=true` + अपना `MAIL_*`) |
| साझा public key (`/api/public-key`) | `GET /v1/public-key` |
| Asset catalog और anonymous telemetry (`/api/assets`, `/api/telemetry`) | Wallet public key के साथ `GET /v1/assets` और `POST /v1/activity/events` को कॉल करता है |

Platform जो अब भी करता है वह उसका अपना काम है: developers की keys, dashboard, और
`/v1/admin`, जिसे वह कॉल करता है — कभी उल्टा नहीं। अगर वह down है तो कोई developer
key नहीं बना सकता और dashboard नहीं खुलता; wallets हमेशा की तरह sign in, भुगतान और
swap करते हैं।

**Wallet keys.** पूरा हुआ sign-in consumer `cosmos_wallet_<accountId>` के तहत एक
`dev` और एक `prod` key पाता है, उन्हीं scopes, labels और consumer forwarder के साथ
जो पहले platform बनाता था (plan `community`, swap commission
`WALLET_KEY_SWAP_FEE_BPS`, डिफ़ॉल्ट 65 bps)। हर boot उन wallet consumers को फिर से बनाता है जिनमें अभी भी
कोई और दर है, इसलिए `WALLET_KEY_SWAP_FEE_BPS` का बदलाव अगले sign-in का इंतज़ार किए
बिना हर खाते तक तुरंत पहुँचता है। दूसरा sign-in नई जोड़ी जारी करने के
बजाय खाते के पास पहले से मौजूद keys लौटाता है। Response में `organizationId` खाते का
id है।

**Admin key सुरक्षा की कीमत है।** APISIX के पास अपनी admin key से छोटी कोई अनुमति
नहीं है, और वह हर route को दोबारा लिख सकती है। यहाँ का client केवल `cosmos_wallet_`
के तहत consumers लिखता है और request बनाने से पहले कोई भी दूसरा नाम अस्वीकार कर देता
है, लेकिन यह इस code का वादा है, APISIX का नहीं: `APISIX_ADMIN_KEY` को
`APISIX_GATEWAY_SECRET` की तरह रखें, इस सर्विस के pods को admin API तक network पहुँच
दें और उसके अलावा कुछ नहीं, और इसे कभी recovery server पर सेट न करें (boot मना कर
देता है)।

**इस बदलाव से पहले platform द्वारा provision किए गए खाते** अपनी मौजूदा keys के साथ
काम करते रहते हैं। अगले sign-in पर उन्हें `cosmos_wallet_<accountId>` के तहत नई keys
मिलती हैं, यानी नया consumer, इसलिए पुराने consumer (`cosmos_<platformUserId>`) के
तहत दर्ज history नई key से नहीं दिखती।

## Stellar नेटिव swaps (path payments)

Stellar में "swap" का कोई अलग operation नहीं है। asset का आदान-प्रदान एक
**`PathPaymentStrictSend`** से होता है, जिसे Horizon अपने आप **Stellar DEX order books** और **AMM liquidity
pools** के सबसे अच्छे उपलब्ध संयोजन से होकर route करता है। Cosmos Pay इसे एक swap flow में लपेटता है जो, payment intents की तरह,
**पूरी तरह non-custodial** है — पैसा कभी सर्विस से होकर नहीं गुज़रता। यह केवल:

1. Horizon की strict-send path search को query करके **quote देता है**।
2. unsigned ट्रांज़ैक्शन **बनाता है** (एक वैकल्पिक platform-fee पेमेंट + 
   path payment) और उसका `xdr` + SEP-7 `tx` URI + QR लौटाता है।
3. ग्राहक द्वारा अपने वॉलेट में sign किया गया ट्रांज़ैक्शन **relay करता है**।

```
quote → build XDR → customer signs in wallet → POST /submit → Stellar executes
```

नेटवर्क API key के प्रकार से तय होता है (prod → public, dev → testnet),
payment intents की तरह ही, और हर swap **persist** किया जाता है (`swap` टेबल) और
कॉल करने वाले consumer तक सीमित रहता है (`PENDING → SUBMITTED → SUCCEEDED/FAILED`)।

**Fee (प्रति संगठन, सर्वर-साइड पर लागू)।** कमीशन **कॉल करने वाले संगठन के
plan की दर** है, जिसे gateway एक भरोसेमंद header
(`X-Plan-Swap-Fee-Bps`) के रूप में inject करता है, जो dev platform संगठन के plan से निकालता है। यह
**कभी भी request parameter नहीं होता**, और APISIX client की भेजी हर कॉपी को overwrite कर देता है, इसलिए
दर को न तो टाला जा सकता है न घटाया जा सकता है। fee **source asset** से ली जाती है
और पहले payment
operation के रूप में platform वॉलेट (`STELLAR_SWAP_FEE_WALLET`) को दी जाती है; **बाकी** राशि swap से होकर route होती है। जब source ख़ुद वही वॉलेट हो (operator अपने ही funds swap कर रहा हो), तो कोई commission नहीं ली जाती: Solana और Monad के swaps और liquidity withdrawals भी इसे इसी तरह छोड़ते हैं, और quote, जिसमें source नहीं होता, plan की दर दिखाता रहता है। अगर plan fee लागू हो लेकिन
कोई platform वॉलेट कॉन्फ़िगर न हो, तो swap बनाना `503` के साथ विफल होता है (operator की
misconfiguration)। `STELLAR_SWAP_FEE_BPS` केवल gateway के बिना local dev के लिए
fallback है (और वॉलेट सेट न होने पर वह खुद भी बंद रहता है)।

**Slippage।** quote का अनुमान, `slippageBps` से घटाकर (डिफ़ॉल्ट
`STELLAR_SWAP_SLIPPAGE_BPS`, जिसकी ऊपरी सीमा `STELLAR_SWAP_MAX_SLIPPAGE_BPS` है),
path payment का on-chain `destMin` बन जाता है — इसलिए caller ने जितना स्वीकार करना माना था उससे
कम देने की बजाय swap **revert** हो जाता है।

**Trustline।** non-native destination asset के लिए उसे पाने वाले account पर
trustline चाहिए, और उसे जोड़ने वाले `changeTrust` पर सिर्फ़ वही account sign कर
सकता है। जब पाने वाला `source` हो (self-swap, default) और वह अभी asset पर trust न
करता हो, तो build वह `changeTrust` सबसे पहले रखता है, fee payment और path payment
से पहले, ताकि एक ही signature trustline भी जोड़े और swap भी करे; response का
`trustline` asset का नाम बताता है (कुछ न जुड़े तो `null`), ताकि wallet user के sign
करने से पहले उसे बता सके। एक trustline 0.5 XLM का एक और base reserve lock करती है:
अगर swap के भेजे XLM और network fee के बाद `source` अपना नया minimum balance न रख
पाए (sponsorships और open offers को वैसे ही गिनकर जैसे network गिनता है), तो build
ऐसा envelope लौटाने के बजाय जिसे network reject कर दे, `400 insufficient_balance`
लौटाता है। कोई दूसरा `destination` यहाँ कुछ sign नहीं करता, इसलिए अगर वह asset पर
trust नहीं करता तो `400 trustline_missing` से मना किया जाता है, जो बताता है कि उसे
सिर्फ़ वही account जोड़ सकता है। (XLM को trustline की ज़रूरत नहीं है।)

**`POST /v1/swaps/quote`** — केवल कीमत, कुछ भी persist नहीं होता (`swaps:read`)।

```jsonc
// request — sell 100 XLM for USDC
{
  "amount": "100",                 // gross source amount (fee comes out of this)
  "destAssetCode": "USDC",
  "destAssetIssuer": "GA5ZSEJYB37JRC5AVCIA5MOP4RHTR6F3DSZL5A3W4G4M4N4A5U4QY3T6",
  "slippageBps": 50                // optional; defaults to the service setting
  // sourceAssetCode / sourceAssetIssuer omitted → native XLM
}
// response
{
  "network": "public",
  "source":      { "asset": "native", "issuer": null, "amount": "100" },
  "fee":         { "asset": "native", "issuer": null, "amount": "0.5", "bps": 50, "wallet": "G..." },
  "swap":        { "asset": "native", "issuer": null, "amount": "99.5" },
  "destination": { "asset": "USDC", "issuer": "G...", "estimated": "24.81", "minimum": "24.68595", "slippageBps": 50 },
  "path": []                       // intermediate hops chosen by the router (may be empty)
}
```

**`POST /v1/swaps`** — sign किया जा सकने वाला ट्रांज़ैक्शन बनाता है (`swaps:write`)। यह
वही fields और साथ में `source` (भुगतान/sign करने वाला account) लेता है; `destination` डिफ़ॉल्ट रूप से
`source` होता है (self-swap) और एक वैकल्पिक `memo` (MEMO_ID) on-chain दोहराया जाता है।

वैकल्पिक **idempotency**: `Idempotency-Key` header (बेहतर)
या body में `idempotencyKey` भेजें। उसी key **और उसी request** के साथ retry
— network, source, destination, दोनों assets, amount, slippage और memo — एक और
ट्रांज़ैक्शन बनाने की बजाय **मौजूदा** swap (`id` + `txHash`) लौटाता है। वही key अलग
request के साथ `409 idempotency_conflict` है, और error सहेजे गए swap के बारे में कुछ
नहीं बताता। Liquidity deposits और withdrawals भी यही नियम मानते हैं, और operation का
kind भी मिलाते हैं। key के बिना भी, unique `(network, txHash)` constraint
byte-identical rebuild को **409** (sequence / XDR collision) के साथ अस्वीकार करता है। जब
`STELLAR_SWAP_SINGLE_INFLIGHT=true` हो, तो उसी `(consumer, source, network)` के लिए
दूसरा non-expired `PENDING` swap भी मौजूदा id बताते हुए **409** लौटाता है
(डिफ़ॉल्ट **बंद** — एक ही account से एक साथ अलग-अलग swaps की अनुमति बनी रहती है)। वह
guard केवल ऐसा swap रोकता है जो **पहले से on-chain हो सकता है**: जिस row का sequence
number account ने अभी तक इस्तेमाल नहीं किया, वह settle हो ही नहीं सकती, और अभी बन रहा swap
वही number लेता है — यानी दोनों में से ज़्यादा से ज़्यादा एक ही कभी settle होगा। कोई भी
कोई भी `source` बता सकता है, इसलिए इस जाँच के बिना एक अकेला dust swap किसी और के account
के swaps को पूरी timeout window तक जमा देता था — और साझा public key के तहत तब तक, जब तक
हमलावर उसे दोहराता रहे।

```jsonc
// response → { id, status: "PENDING", network, sendAmount, feeAmount, swapAmount,
//              destEstimated, destMin, path, trustline, xdr, uri: "web+stellar:tx?xdr=…", qr, txHash, … }
```

**quote और build पर भी सीमा है**, प्रति consumer और client address: **प्रति मिनट 60
quotes** और **प्रति मिनट 20 builds**, submit से अलग buckets में। quote कुछ भी persist नहीं
करता, फिर भी उसकी लागत एक strict-send path search है — Horizon से यह सेवा जो सबसे महँगी कॉल
करती है — और वह प्रति-IP budget swaps, liquidity pools और payment intents सब साझा करते हैं,
इसलिए loop में पूछा गया price हर anonymous caller के लिए तीनों को एक साथ धीमा कर देता था।

**`POST /v1/swaps/:id/submit`** — signed envelope को relay करता है (`swaps:write`)।

```jsonc
// request
{ "signedXdr": "AAAAAgAAA…(signed base64 XDR)…" }
// response
{ "submitted": true, "status": "SUCCEEDED", "txHash": "…", "swap": { … } }
// on a network rejection → { "submitted": false, "status": "FAILED", "reason": "…", "resultCodes": ["op_under_dest_min"], "swap": { … } }
// rejected, outcome not on the ledger yet → { "submitted": false, "status": "SUBMITTED", "reason": "…", "resultCodes": ["tx_bad_seq"], "swap": { … } }
```

broadcast करने से पहले सर्विस जाँचती है कि signed ट्रांज़ैक्शन का hash उसके बनाए hash से
मेल खाता है, इसलिए वह कभी कोई मनमाना ट्रांज़ैक्शन relay नहीं करती। swap उसी dispatcher से `SWAP_CREATED` / `SWAP_SUBMITTED` / `SWAP_SUCCEEDED` /
`SWAP_FAILED` webhook events भेजता है।

**Submit इस बारे में सख्त है कि वह क्या relay करता है।** swap के बारे में कुछ भी — यहाँ तक कि
उसकी status भी — तब तक नहीं बताया जाता जब तक `signedXdr` parse न हो जाए, swap के `txHash`
से hash न मिल जाए और उस पर कम से कम एक signature न हो, इसलिए create response से मिला
unsigned `xdr` `400 validation_failed` है। जिस swap के envelope की time bounds
(`STELLAR_TX_TIMEOUT`, डिफ़ॉल्ट 300 s) निकल चुकी हों वह `400 invalid_state_transition` है
और broadcast नहीं होता; अगर वह समय रहते network तक पहुँच गया था, तो observer उसे अब भी
settle कर देता है। network रिजेक्शन के बाद वही envelope ज़्यादा से ज़्यादा **3** बार दोबारा
submit किया जा सकता है, फिर नया swap बनाएँ — `503 provider_unavailable` के बाद की retry
इसमें नहीं गिनती। यह रूट प्रति consumer और client address **प्रति मिनट 20 कॉल** की अनुमति
देता है (`429 rate_limited`); साझा public key के तहत हर anonymous वॉलेट एक consumer है,
इसलिए एक ही NAT के पीछे के वॉलेट यह budget साझा करते हैं।
`POST /v1/liquidity-pools/operations/:id/submit` भी यही नियम मानता है, अपने ही अलग bucket
के साथ, और `POST /v1/liquidity-pools/deposit` · `/withdraw` **प्रति मिनट 20 builds** का एक
साझा budget रखते हैं — एक ही flow की दो दिशाएँ, इसलिए अलग buckets से कोई loop बस दोनों के
बीच बदल-बदलकर दोनों budgets ले लेता।

### Solana और Monad पर swaps (Jupiter, Kuru Flow)

`/v1/swaps` एक वैकल्पिक `chain` लेता है। इसके बिना — या `stellar` के साथ — हर
request का जवाब ठीक पहले जैसा ही मिलता है। `solana` [Jupiter](https://jup.ag) से
और `monad` [Kuru Flow](https://kuru.io) से होकर जाता है: ऐसे aggregators जो अपनी
chain के हर liquidity source को खोजते हैं, ताकि swap को किसी एक pool की कीमत के
बजाय उस chain की सबसे अच्छी दर मिले। Flow Stellar वाला ही है, शुरू से अंत तक
non-custodial:

```
POST /v1/swaps/quote {chain} → POST /v1/swaps {chain, source} → wallet signs `transaction`
  → POST /v1/swaps/{id}/submit {signedTransaction | txHash} → observer → SUCCEEDED / FAILED
```

- **Assets** native ticker (`SOL`, `MON`), `native`, या SPL mint / ERC-20 address
  होते हैं। Issuers, `memo` और अलग `destination` सिर्फ़ Stellar के लिए हैं और बाकी
  chains पर मना किए जाते हैं: output `source` को जाता है।
- **`transaction`** वह है जिस पर wallet sign करता है। Solana: एक unsigned
  VersionedTransaction (base64), लगभग एक मिनट तक valid, जब तक उसका blockhash
  expire न हो। Monad: `{ to, data, value, chainId }`, EIP-1559 transaction के रूप
  में signed, दो मिनट तक valid। Monad पर कम allowance के साथ ERC-20 बेचने पर
  `approval` भी मिलता है: वह सटीक `approve` call जिसे पहले भेजकर confirm करना है।
- **Submit** जाँचता है कि signed transaction वही है जो बनाई गई थी — Solana पर वही
  message bytes, Monad पर वही call — और `source` ने sign की है, फिर उसे इस service
  के अपने RPC से broadcast करता है। Node के मना करने पर `400 transaction_rejected`
  मिलता है और swap `PENDING` रहता है; सिर्फ़ chain का अपना फ़ैसला, जिसे observer
  पढ़ता है, उसे `SUCCEEDED` या `FAILED` बनाता है। बिना submit हुए या न दिखे swaps
  `EXPIRED` हो जाते हैं। Webhooks वही `SWAP_*` events हैं।
- **`txHash` (सिर्फ़ Monad)** उस wallet के लिए है जो transaction ख़ुद भेजता है
  और सिर्फ़ उसका hash लौटाता है (browser EVM wallet का `eth_sendTransaction`):
  submit `signedTransaction` की जगह hash लेता है, उस transaction को इस service
  के अपने Monad RPC से पढ़ता है, जाँचता है कि वह वही call है (`to`, `input`,
  `value`, chain 143) जो `source` से भेजी गई, और कुछ भी broadcast किए बिना उसे
  `SUBMITTED` के रूप में दर्ज करता है। Node के पास अभी न हो तो
  `400 transaction_not_found`: कुछ दर्ज नहीं होता, कुछ सेकंड में फिर कोशिश करें।
  वही hash दोबारा भेजने पर swap जैसा है वैसा लौटता है; किसी दूसरे swap पर दर्ज hash
  अस्वीकार होता है। दो मिनट की window लागू नहीं होती: transaction पहले से network
  पर है। `approval` wallet पहले भेजता है और वह यहाँ कभी submit नहीं होता। Solana
  `signedTransaction` ही लेता है, क्योंकि उसके wallets बिना भेजे sign करते हैं।
- **Commission:** plan की दर, Stellar की तरह, लेकिन aggregator इसे **output** से
  लेता है। Jupiter अपना `platformFeeBps` output mint के लिए `SOLANA_SWAP_FEE_WALLET`
  के token account में जमा करता है, जिसका होना ज़रूरी है — न होने पर
  `503 misconfigured` मिलता है, जिसमें बनाने वाले account का नाम होता है। Kuru Flow
  अपना `referrerFeeBps` `MONAD_SWAP_FEE_WALLET` को देता है।
- **सिर्फ़ mainnet**; `dev` key पर `400 network_unsupported`।
  `GET /v1/swaps?chain=solana` उस chain की list देता है; ids सभी chains में unique
  हैं, इसलिए `GET /v1/swaps/{id}` और submit किसी भी swap को ढूँढ लेते हैं।
- **Keys.** `KURU_API_KEY` के बिना Kuru Flow हर address के लिए एक token देता है जो
  प्रति सेकंड एक request तक सीमित है — आज़माने के लिए काफ़ी, production के लिए नहीं।
  Jupiter का बिना key वाला tier default है; `JUPITER_API_KEY` के साथ
  `JUPITER_BASE_URL` को `https://api.jup.ag/swap/v1` पर सेट करें।

Arc पर कोई swap route नहीं है: validation `chain: arc` को refuse करता है (`400 validation_failed`), और cross-chain route भी Arc तक नहीं पहुँचता।

## क्रॉस-चेन swaps (NEAR Intents)

**Chains के पार** swaps को [NEAR Intents](https://intents.near.org/) अपनी 1Click API
के ज़रिए settle करता है, उन किन्हीं भी दो networks के बीच जिन्हें वह list करता है और
जिन्हें यह service validate कर सकती है, आज 35: Stellar, Solana और Monad; EVM chains
(Ethereum, Base, Arbitrum, Optimism, BNB Chain, Polygon, Avalanche, Gnosis,
Berachain, Scroll, X Layer, Abstract, Plasma, Robinhood Chain, Hyperliquid); UTXO
coins (Bitcoin, Litecoin, Dogecoin, Bitcoin Cash, Dash, Zcash); और XRP Ledger, Tron,
TON, NEAR, Sui, Aptos, Movement, Starknet, Cardano, Aleo और Fogo। ऊपर के Stellar
swaps की तरह ये भी **non-custodial** हैं: payer इनपुट को एक deposit address पर भेजता
है जिसे 1Click सिर्फ़ उसी एक quote के लिए derive करता है, और NEAR Intents के solvers
destination chain पर recipient को आउटपुट चुकाते हैं, या payer को refund करते हैं।
दोनों में से कोई भी हिस्सा Cosmos Pay से होकर नहीं गुज़रता।

हर network का नाम उसकी id है: `stellar`, `solana` और `monad`, जैसे इस service में
हर जगह, और बाकी के लिए 1Click का अपना code (`eth`, `base`, `btc`, `near`, ...;
registry `src/cross-chain-swaps/cross-chain-networks.ts` है)।
`GET /v1/cross-chain-swaps/assets` हर token को उसकी `chain`, दिखाने के लिए एक
`chainName` और `priceUsd` के साथ list करता है, जो NEAR Intents की reference price
है: सिर्फ़ indicative, quote से पहले एक अनुमान दिखाने के लिए, क्योंकि हर amount अब भी
quote से ही आता है। 1Click `qtc` और `adi` भी list करता है; वे offer नहीं किए जाते,
क्योंकि उनके address formats की पुष्टि नहीं हो सकी, और जिस refund address को यह
service validate नहीं कर सकती, वह ऐसा refund है जिसका वादा वह नहीं कर सकती।

```
quote → create (deposit address + wallet link + QR) → payer sends the deposit
      → POST /deposit (optional) → observer polls 1Click → SUCCEEDED / REFUNDED / FAILED + webhook
```

**कौन-सा swap कहाँ जाता है।**

| जोड़ी | Settle करता है | क्यों |
| --- | --- | --- |
| Stellar → Stellar | `/v1/swaps` (Stellar DEX) | प्रोटोकॉल खुद native swap करता है; `/v1/cross-chain-swaps` `400` लौटाता है और वहीं भेजता है |
| कोई भी दो अलग networks | NEAR Intents | एक bridge चाहिए, और NEAR Intents वही bridge है |
| Solana → Solana, Monad → Monad | `chain` के साथ `/v1/swaps` (Jupiter, Kuru Flow) | हर aggregator सबसे अच्छी दर के लिए अपनी chain के हर liquidity source से route करता है; `/v1/cross-chain-swaps` `400` लौटाता है और वहीं भेजता है |
| किसी भी दूसरे network के भीतर (`eth` → `eth`, ...) | NEAR Intents | वहाँ इस service का अपना कोई venue नहीं है |

यह service हर network पर खुद क्या करती है: 1Click की token list
(`GET /v1/cross-chain-swaps/assets`) के सामने assets resolve करती है, हर address को
उसके अपने network के सामने validate करती है (`recipient` destination पर, `refundTo`
origin पर), जहाँ chain का कोई standard है वहाँ deposit request को wallet link के रूप
में बनाती है (SEP-7 `pay`, Solana Pay, verified chain id पर EIP-681, BIP-21 जैसे
`bitcoin:`, `litecoin:`, `dogecoin:`, `bitcoincash:`, `dash:` और `zcash:` links,
`ton://transfer` और CIP-13 `web+cardano:`), Horizon पर जाँचती है कि Stellar
recipient उस asset पर trust रखता है जो उसे मिलने वाला है, और status को अपनी table
में mirror करती है।

**कुछ deposits का कोई link नहीं होता।** XRP Ledger, Tron, NEAR, Sui, Aptos,
Movement, Starknet, Aleo, Fogo, Robinhood Chain और Hyperliquid के पास कोई ऐसा
wallet-link standard नहीं है जिसे यह service बनाती हो, और TON व Cardano links सिर्फ़
native coin ले जाते हैं। वहाँ `depositUri` `null` होता है: payer उस chain के किसी भी
wallet से `amountIn` को `depositAddress` पर भेजता है, और `qr` address को encode करता
है। Stellar के बाहर यह service 1Click से swap का अपना address माँगती है
(`depositMode: SIMPLE`), बिना memo के; अगर 1Click फिर भी कभी कोई memo जारी करे, तो वह
store होकर `depositMemo` में लौटाया जाता है, उसे साथ लगाना ज़रूरी है, और ऐसा कोई link
नहीं बनाया जाता जो उसे खो दे।

**Commission.** Organization के plan की दर — Stellar swaps वाला वही भरोसेमंद
`X-Plan-Swap-Fee-Bps`, कभी request parameter नहीं — 1Click को एक `appFees` entry के
रूप में भेजी जाती है, जो `NEAR_INTENTS_FEE_RECIPIENT` (एक NEAR account) को चुकाई जाती
है। NEAR Intents इसे इनपुट से काटता है, quote किया गया आउटपुट पहले से इसके बाद का होता
है, और यह NEAR Intents के अंदर उसी account में जमा होती है, जहाँ से operator इसे
निकालता है। दर वाला plan जिसमें recipient configure न हो, मुफ़्त swap करने के बजाय
`503 misconfigured` लौटाता है।

**`NEAR_INTENTS_API_KEY` सेट करें।** 1Click बिना partner key के भी चलता है, लेकिन उसी
कीमत पर नहीं: इसके बिना (2026-09-30 को जाँचा गया) हर quote पर 1Click की अपनी 0.2% fee
लगती है, और `appFees` में माँगे गए commission का आधा हिस्सा
`NEAR_INTENTS_FEE_RECIPIENT` के बजाय 1Click को जाता है।

**सिर्फ़ mainnet.** NEAR Intents का कोई test network नहीं है। `dev` key assets list
कर सकती है और quote ले सकती है — कीमत वैसे भी mainnet की ही है — लेकिन
`POST /v1/cross-chain-swaps` `400 network_unsupported` लौटाता है: एक deposit address
असली पैसा ले लेता।

**Stellar deposits के साथ memo होता है।** 1Click हर Stellar deposit एक ही account पर
लेता है और उन्हें memo से अलग पहचानता है, इसलिए वहाँ `depositMemo` अनिवार्य है और
SEP-7 link इसे **`MEMO_TEXT`** के रूप में जोड़ता है — वही type जो उस account पर आने
वाले deposits में होता है। इसके बिना, या `MEMO_ID` के साथ भेजा गया deposit swap में
credit नहीं होता।

**Statuses.** `AWAITING_DEPOSIT` → `DEPOSIT_DETECTED` / `INCOMPLETE_DEPOSIT` →
`PROCESSING` → `SUCCEEDED`, `REFUNDED` या `FAILED`, जो अंतिम हैं। 1Click का अपना शब्द
`providerStatus` में रखा जाता है। जो swap अपनी deadline
(`CROSS_CHAIN_SWAP_DEADLINE_SECONDS`, default 30 मिनट) निकलने पर भी इंतज़ार कर रहा हो,
वह `EXPIRED` हो जाता है; बाद में आने वाला deposit NEAR Intents refund करता है, इसलिए
`EXPIRED` swap को एक दिन तक और poll किया जाता है और वह `REFUNDED` तक उसका पीछा करता
है। Observer settlement observer के साथ चलता है (`OBSERVER_ENABLED`,
`OBSERVER_INTERVAL_MS`); swap settle होने के लिए किसी wallet को वापस आने की ज़रूरत नहीं।
हर बदलाव `CROSS_CHAIN_SWAP_UPDATED`, `_EXPIRED`, `_SUCCEEDED`, `_REFUNDED` या `_FAILED`
emit करता है; आख़िरी तीन payment intents वालों की तरह durable और deduplicated हैं।

**`quoteSignature` संभालकर रखें।** यह quote और उसके deposit address पर 1Click का
signature है — NEAR Intents के साथ विवाद इसी से सुलझता है। पूरा signed quote server की
तरफ़ भी store किया जाता है।

**Limits.** Quote: प्रति मिनट 60 calls; create और deposit: 20-20, प्रति consumer और
client address (`429 rate_limited`)।

### क्रॉस-चेन swap routes

| Route | Scope | उद्देश्य |
| --- | --- | --- |
| `GET /v1/cross-chain-swaps/assets` | `swaps:read` | वे tokens जिन्हें NEAR Intents हर उस network पर swap कर सकता है जहाँ यह service पहुँचती है, एक indicative USD price के साथ। केवल tradable tokens: जिसे वह deprecated बताता है, या बिना price के list करता है (ऐसे किसी का quote नहीं देता), वह शामिल नहीं होता, और deprecated token `asset_unsupported` से अस्वीकार होता है |
| `POST /v1/cross-chain-swaps/quote` | `swaps:read` | एक dry quote: आउटपुट, minimum, commission; कुछ भी persist नहीं करता |
| `POST /v1/cross-chain-swaps` | `swaps:write` | एक live quote: deposit address, memo, wallet link और QR; `Idempotency-Key` समर्थित |
| `GET /v1/cross-chain-swaps` | `swaps:read` | Consumer के क्रॉस-चेन swaps |
| `GET /v1/cross-chain-swaps/{id}` | `swaps:read` | एक swap, जैसा observer ने उसे आख़िरी बार देखा (साझा public key भी, swap के `X-Record-Token` के साथ) |
| `POST /v1/cross-chain-swaps/{id}/deposit` | `swaps:write` | Deposit transaction की सूचना दें ताकि NEAR Intents अपने indexer का इंतज़ार किए बिना शुरू करे |
## मर्चेंट फ़ीस (हर ऑपरेशन पर आपकी अपनी फ़ीस)

जो संगठन इस API के ज़रिए ये रेल्स दूसरे व्यवसायों को बेचता है, वह हर ऑपरेशन पर अपने
ग्राहकों से एक फ़ीस ले सकता है, जो on-chain उसकी बताई wallet में जाती है। यह Cosmos Pay
के plan कमीशन से अलग है, जो नहीं बदलता।

```json
"merchantFee": { "bps": 150, "fixed": "0.25", "wallet": "G...", "paidBy": "recipient" }
```

- **`bps` और `fixed`:** फ़ीस `amount × bps / 10,000` है, नीचे की ओर गोल, और उसमें
  `fixed` जुड़ता है (ऑपरेशन के asset में, उसके दशमलव तक)। `bps` अधिकतम 1,000 (10%) है;
  दोनों में से कम से कम एक शून्य से ऊपर होना चाहिए। जो फ़ीस राशि पर गोल होकर शून्य रह जाए,
  वह अस्वीकार होती है (`400 invalid_amount`)।
- **`paidBy`:** `recipient` (डिफ़ॉल्ट) फ़ीस `amount` से काटता है; `payer` उसे ऊपर से
  जोड़ता है, यानी भुगतानकर्ता `amount` और फ़ीस दोनों भेजता है।
- **`wallet`:** फ़ीस कहाँ जाती है, उस chain पर जिससे वह जाती है।
- **पंक्ति क्या रखती है:** `merchantFee` (`bps`, `fixed`, लिया गया `amount`, `asset`,
  `wallet`, `paidBy`) हर रीड और webhook में, फ़ीस न हो तो null। उसी `Idempotency-Key`
  वाला दोबारा भेजा गया अनुरोध वही फ़ीस बताए, वरना `409 idempotency_conflict` है, जैसे
  अलग destination पर।

| ऑपरेशन | फ़ीस कैसे दी जाती है |
| --- | --- |
| Stellar swaps (`POST /v1/swaps`) | स्वैप के transaction में source asset का अपना `payment`, plan कमीशन के बाद। `wallet` एक Stellar खाता है जिसके पास source asset की trustline है (वरना कुछ बनाने से पहले ही अस्वीकार) |
| Stellar payment links (`POST /v1/payment-intents/tx` और `/pay`) | उसी envelope में `wallet` को दूसरा `payment`, मर्चेंट वाले के बाद। `tx` intent का envelope दोनों रखता है। `pay` link ऐसा नहीं कर सकता (SEP-7 `pay` एक ही खाते को भुगतान करता है) और उसे `amount` चाहिए: उसका `uri` hosted checkout है (`PAYMENT_LINK_CHECKOUT_URL/<id>`), सार्वजनिक link `payerAccountRequired: true` बताता है, और `POST /v1/payment-links/{id}/transaction` भुगतानकर्ता के खाते से उसका envelope बनाता है। Intent तभी settle होता है जब transaction अपने memo के साथ दोनों हिस्से चुकाए |
| Cross-chain swaps (`POST /v1/cross-chain-swaps`) | NEAR Intents की दूसरी app fee। `wallet` एक NEAR account id है, जिसे NEAR Intents के भीतर क्रेडिट मिलता है। App fees डिपॉज़िट के पूरे basis points होती हैं, इसलिए फ़ीस उतने basis points बनती है, नीचे की ओर गोल; एक basis point से कम फ़ीस अस्वीकार है। `payer` के साथ plan कमीशन भी बड़े डिपॉज़िट का हिस्सा होता है |
| Solana payment links (`POST /v1/payment-intents/pay`, `chain: solana`) | Solana Pay transfer request एक ही प्राप्तकर्ता बताता है, इसलिए ऐसा link (`amount` के साथ) Solana Pay **transaction request** है: `uri` `solana:<PAYMENT_LINK_API_URL>/v1/payment-links/{id}/solana-pay` है, और wallet वहाँ भुगतानकर्ता का खाता POST करके transaction लेता है: memo, link के reference वाला मर्चेंट का transfer और फ़ीस का transfer (token खाते न हों तो बनते हैं, खर्च भुगतानकर्ता का)। SOL फ़ीस पहले से मौजूद खाते में जाती है। Observer उसे reference से ढूँढता है और दोनों हिस्सों पर ही settle करता है |
| Monad payment links (`POST /v1/payment-intents/pay`, `chain: monad`) | केवल deposit addresses (`MONAD_RELAYER_PRIVATE_KEY`; इनके बिना `merchant_fee_unsupported`) और `amount` के साथ: address एक `contracts/PaymentSplitForwarder.sol` है (फ़ीस का wallet और राशि constructor के दो और arguments हैं, इसलिए address उनसे बँधा है), जिसका constructor relayer को उसकी फ़ीस, फिर मर्चेंट फ़ीस, फिर मर्चेंट को भुगतान करता है। Link deposit माँगता है: राशि, और भुगतानकर्ता फ़ीस चुकाए तो फ़ीस भी |
| Arc payment links (`POST /v1/payment-intents/pay`, `chain: arc`) | Monad की तरह: केवल deposit addresses (`ARC_RELAYER_PRIVATE_KEY`; उनके बिना कोई Arc link नहीं: `network_unsupported`) और एक `amount` के साथ, `contracts/PaymentSplitForwarder.sol` के ज़रिए, link के asset में (USDC उसके ERC-20 interface से, EURC या कोई और ERC-20) |
| Solana पर swaps (`POST /v1/swaps`, `chain: solana`) | Jupiter हर swap पर एक ही integrator फ़ीस देता है और plan कमीशन उसे लेता है, इसलिए फ़ीस का transfer (source से, source asset में: SOL के लिए System Program transfer, वरना wallet का token खाता बनाकर TransferChecked) Jupiter के अपने v0 transaction में जोड़ा जाता है: उसकी lookup tables जो खाते लोड करती हैं वे दोबारा इस्तेमाल होते हैं, सारे indexes फिर से लिखे जाते हैं, compute limit बढ़ती है और route अधिकतम 40 खातों के साथ माँगा जाता है ताकि वह एक packet में आए। SOL फ़ीस पहले से मौजूद खाते में जाती है |
| निजी भुगतान (`POST /v1/zk-payments`) | payer से `wallet` को XLM में एक तीसरा confidential transfer, ताकि फ़ीस भी भुगतान जितनी ही निजी रहे। `wallet` के पास Cosmos Pay के token पर auditor 0 के तहत confidential account होना चाहिए (वरना `400 recipient_not_registered`), और वह न recipient हो न fee account। 0.18% कमीशन `amount` का हिस्सा ही रहता है, और row का `amount` वह कुल राशि है जो payer चुकाता है। Confirm तीसरा hash `merchantFeeTxHash` के रूप में लेता है और उस transfer को बाकी दो की तरह जाँचता है |
| Liquidity (`POST /v1/liquidity-pools/deposit` और `/withdraw`) | Deposit या withdrawal दो assets ले जाता है, इसलिए फ़ीस हर एक का `bps` है (नीचे की ओर गोल), जो उसी transaction में हर asset के लिए एक payment से `wallet` को दी जाती है, deposit के बाद, या withdrawal और उसके plan कमीशन के बाद; `fixed` अस्वीकार होता है (`400 validation_failed`)। Deposit पर `recipient` उसे राशियों से काटता है (pool में कम जाता है) और `payer` उसे ऊपर से जोड़ता है। Withdrawal पर वह withdrawal की दी गई राशि से, उसकी गारंटीड न्यूनतम राशियों के हिस्से के रूप में निकलती है, `paidBy` चाहे जो हो। `wallet` मौजूद होनी चाहिए और दोनों assets पर trustline होनी चाहिए। Record का `amount` / `asset` asset A का हिस्सा है, और `amountB` / `assetB` asset B का |
| Monad पर swaps (`POST /v1/swaps`, `chain: monad`) | Kuru Flow हर swap पर एक ही referrer फ़ीस देता है और plan कमीशन उसे लेता है, इसलिए मर्चेंट फ़ीस वाला swap `contracts/MerchantFeeSwapRouter.sol` से होकर जाता है, जिसे operator Kuru के router के लिए एक बार deploy करता है और `KURU_MERCHANT_FEE_ROUTER` में नाम देता है: Kuru router के लिए quote करता है, wallet उसे input और फ़ीस भेजती (MON) या approve करती (ERC-20) है, और उसी एक transaction में router फ़ीस चुकाता है, Kuru का calldata चलाता है, output आगे भेजता है और Kuru का बचा हुआ लौटाता है; Kuru के minimum से कम पर revert होता है। Wallet को address देने से पहले deployed code की artifact से तुलना होती है। Variable के बिना `400 merchant_fee_unsupported` |
| USDT0 transfers (`POST /v1/usdt0/transfers`) | एक Soroban transaction में एक ही operation होता है, इसलिए ऐसे transfer का operation OFT की जगह `contracts/soroban/usdt0-fee-wrapper` (`USDT0_FEE_WRAPPER`) होता है: holder के एक ही authorization के तहत वह फ़ीस USDT0 में `wallet` को transfer करता है (जिसकी USDT0 पर trustline होनी चाहिए), फिर उन्हीं arguments के साथ OFT का `send` call करता है और उसकी receipt लौटाता है। `recipient` फ़ीस `amount` से काटता है (कम भेजा जाता है), `payer` उसे ऊपर से जोड़ता है। Holder को transaction देने से पहले deployed wasm और वह OFT व token जाँचे जाते हैं जिनसे वह बँधा है। Variable के बिना `400 merchant_fee_unsupported` |

ऊपर का हर operation यह फ़ील्ड लेता है। जहाँ इस deployment ने किसी operation के लिए ज़रूरी
contract configure नहीं किया (`KURU_MERCHANT_FEE_ROUTER`, `USDT0_FEE_WRAPPER`), वहाँ वह
`400 merchant_fee_unsupported` लौटाता है।

## Stellar से USDT0 (LayerZero)

[USDT0](https://docs.usdt0.to) Tether का omnichain USDT है। Stellar पर यह classic asset
`USDT0:GATISXX6BZ6NC7IKQBY37CJD4SOZL3CYZJWXEDG6JVIY4WBS6KXJHN6Q` है, जिसके पीछे
LayerZero का OFT contract (`CBOWOLFSDM5PZXNFIVDMP5NZ7U2GSIHED6H6R446QOHF266XINKUMMF6`) है,
और OFT इसे दूसरे networks पर भेजने के लिए ही है: `send` Stellar पर USDT0 को burn करता है
और LayerZero उसे deliver करता है। Ethereum पर यह **native USDT** के रूप में पहुँचता है
(वहाँ peer Tether का OFT adapter है, जो असली USDT unlock करता है); बाकी 20 routes पर यह
USDT0 के रूप में पहुँचता है। हर route एक EVM recipient लेता है। `/v1/usdt0` इसे
**Stellar से** भेजता है: holder एक Soroban transaction sign करता है (Freighter से, या
SEP-7 link के ज़रिए), और swaps की तरह यह service non-custodial है। यह simulation से OFT
का quote लेती है, transaction बनाती है, जाँचती है कि signed copy वही transaction है, उसे
relay करती है, और LayerZero Scan पर message का पीछा करती है।

```
routes → quote → create (unsigned XDR + SEP-7 link) → the holder signs
       → POST /submit (or the wallet broadcasts it) → GET /{id} → SUBMITTED → DELIVERED / FAILED
```

**सिर्फ़ mainnet.** Stellar testnet पर USDT0 मौजूद नहीं है। `dev` key को
`GET /v1/usdt0/routes` बिना किसी route के `available: false` के रूप में मिलता है, और quote,
build और submit पर `400 network_unsupported` मिलता है।

**दो fees, दोनों XLM में, दोनों holder चुकाता है।** LayerZero की messaging fee
(`nativeFee`: 2026-10-25 को Ethereum तक लगभग 3.5 XLM और बाकी networks तक 0.13 से 0.5 XLM;
यह LayerZero के price feeds के साथ बदलती है) और Stellar network fee (`networkFee`: Soroban
resources के लगभग 1.45 XLM, जिनका एक हिस्सा network लौटा देता है)। Transaction LayerZero
को `nativeFeeLimit` offer करता है, यानी quote से 20% ज़्यादा: वह बनने के कुछ मिनट बाद
ledger पर पहुँचता है, और उस समय की fee से कम offer on-chain fail होता है और फिर भी उस पर
network fee लगती है। Endpoint असली fee लेता है और बाकी उसी transaction में holder को लौटा
देता है (mainnet पर simulation से जाँचा गया), इसलिए buffer की कोई लागत नहीं है, लेकिन
account में वह होना चाहिए।

**Dust.** Asset के 7 decimals हैं और OFT 6 ले जाता है, इसलिए `amount` का 7वाँ decimal
आगे नहीं जा सकता। वह `dust` है, और account में ही रहता है: `amountSent` वह है जो OFT
लेता है। 0.000001 USDT0 से कम राशि पूरी की पूरी dust है और `400 invalid_amount` से मना
की जाती है। `amountReceived` on-chain floor भी है: कम deliver करने के बजाय transaction
fail हो जाता है।

**कुछ भी बनने से पहले मना किया जाता है** (`400`): ऐसा source account जो मौजूद नहीं है
(`validation_failed`), USDT0 पर trust नहीं करता (`trustline_missing`), transfer जितना
लेता है उससे कम USDT0 रखता है, या इतना कम XLM रखता है कि उसका minimum balance, उसके open
offers, fee limit और network fee मिलाकर पूरे न हों (`insufficient_balance`, जो बताता है
कि कितना XLM जोड़ना है); ऐसा recipient जो EVM address नहीं है या जिसका EIP-55 checksum
गलत है (`validation_failed`); OFT की सीमाओं से बाहर की राशि (`invalid_amount`)। OFT खुद
जो मना करता है वह `400 provider_error` है, जिसमें उसका contract error होता है।

**Statuses.** `PENDING` (बना हुआ) → `SUBMITTED` (Stellar ledger पर; LayerZero उसे deliver
कर रहा है, और `guid` उसके message की id है) → `DELIVERED` (`destinationTxHash` के साथ) या
`FAILED` (`failureReason` के साथ)। `EXPIRED` का मतलब है कि transaction `expiresAt`
(`STELLAR_TX_TIMEOUT`) से पहले कभी ledger तक नहीं पहुँचा। कोई background observer नहीं
है: `GET /v1/usdt0/transfers/{id}` किसी `PENDING` या `SUBMITTED` transfer को Stellar
ledger से (wallet SEP-7 link को खुद broadcast कर सकता है और submit को कभी call न करे) और
LayerZero Scan की public API से (`scan.layerzero-api.com`, पहले guid से) refresh करता है,
हर transfer के लिए हर 15 seconds में ज़्यादा से ज़्यादा एक बार, और इनमें से किसी के down
होने पर row से जवाब देता है। `scanStatus` Scan का अपना शब्द है: `PAYLOAD_STORED` और
`BLOCKED` `SUBMITTED` ही रहते हैं, क्योंकि destination network पर उन्हें कोई भी clear कर
सकता है। हर route पर delivery में लगभग 27 मिनट लगते हैं (2026-10-25 को Scan ने Stellar
से जो 45 transfers list किए, उनमें 1,612 से 1,661 seconds लगे), क्योंकि LayerZero के
verifiers Stellar confirmations का इंतज़ार करते हैं।

**आमतौर पर कोई QR नहीं।** Soroban transaction का ledger footprint उसके XDR को लगभग 7,000
characters का बना देता है, जो एक QR code में समाने से ज़्यादा है, इसलिए `qr` आमतौर पर
`null` होता है: किसी connected wallet से या `uri` link के ज़रिए sign करें।

**Commission: plan की दर, fee wrapper के ज़रिए।** एक Soroban transaction में एक ही operation
होता है, इसलिए commission उसी contract से होकर जाता है जिससे मर्चेंट फ़ीस (`USDT0_FEE_WRAPPER`,
नीचे): `amount` का `feeBps`, नीचे की ओर गोल, USDT0 में `STELLAR_SWAP_FEE_WALLET` को (जिस पर
USDT0 trustline होनी चाहिए, वरना `503 misconfigured`), और बाकी भेजा जाता है। Wrapper configure न
होने पर transfer पर कोई commission नहीं लगता (`feeBps: 0`), product owner के फ़ैसले से (2026-10-26)।

**मर्चेंट फ़ीस एक contract से होकर जाती है।** `merchantFee` के साथ (देखें **मर्चेंट फ़ीस**) operation
wrapper का `send` होता है (`USDT0_FEE_WRAPPER`): वह फ़ीस USDT0 में फ़ीस की wallet को
transfer करता है और उन्हीं arguments के साथ OFT का `send` call करता है, holder के एक ही
authorization के तहत, और OFT की receipt लौटाता है, ताकि transfer उसी guid से track हो। इसे एक
बार deploy करें, बिना owner के:
`USDT0_OFT=CBOWOLFSDM5PZXNFIVDMP5NZ7U2GSIHED6H6R446QOHF266XINKUMMF6 USDT0_SAC=CBSJZEIO5C7KC2SF3MKSNXXJSW5G3VTNBX4ATMKUI3B2MR4JKM4R26YF; stellar contract deploy --wasm contracts/soroban/usdt0-fee-wrapper/usdt0_fee_wrapper.wasm --network mainnet -- --oft "$USDT0_OFT" --token "$USDT0_SAC"`।

**RPC.** सब कुछ Stellar mainnet के Soroban RPC, `STELLAR_RPC_URL_MAINNET`, से होकर जाता
है (default रूप से Gateway.fm का public endpoint, जो rate limited है: production में किसी
प्रदाता का endpoint सेट करें)। उपयोग से पहले उसका passphrase जाँचा जाता है, और किसी दूसरे
network का node `503 misconfigured` लौटाता है।

**Limits.** Quote: प्रति मिनट 60 calls; create और submit: 20-20, प्रति consumer और client
address (`429 rate_limited`)। साझा public key list को छोड़कर हर route call कर सकती है;
किसी एक transfer को पढ़ने या submit करने के लिए वह `publicToken` चाहिए जो उसके create ने
लौटाया था, `X-Record-Token` के रूप में भेजा गया।

### USDT0 रूट्स

| Route | Scope | उद्देश्य |
| --- | --- | --- |
| `GET /v1/usdt0/routes` | `swaps:read` | वे networks जिन तक USDT0 Stellar से पहुँचता है, हर एक पर क्या पहुँचता है, token और OFT |
| `POST /v1/usdt0/quote` | `swaps:read` | Simulation से: क्या पहुँचता है, dust, LayerZero की fee और offer की गई limit; कुछ भी persist नहीं करता |
| `POST /v1/usdt0/transfers` | `swaps:write` | Unsigned `send` transaction (XDR और SEP-7 link); `Idempotency-Key` समर्थित |
| `GET /v1/usdt0/transfers` | `swaps:read` | Consumer के transfers (साझा public key पर नहीं) |
| `GET /v1/usdt0/transfers/{id}` | `swaps:read` | एक transfer, ledger और LayerZero Scan से refresh किया गया |
| `POST /v1/usdt0/transfers/{id}/submit` | `swaps:write` | Signed transaction relay करें और ledger का इंतज़ार करें: `SUBMITTED`, guid के साथ |

## Stellar से USDC (USDC bridge, Circle CCTP)

`/v1/cctp` Stellar से USDC को Ethereum, Arbitrum, Avalanche, Base, Monad, Optimism,
Polygon और Solana पर **native USDC** के रूप में भेजता है, Circle के Cross-Chain Transfer
Protocol (CCTP V2) और उसकी Forwarding Service के ज़रिए: USDC Stellar पर burn होता है,
Circle burn को attest करता है, और Circle का relayer destination पर mint करता है और अपनी
fee mint हुई रकम में से लेता है, इसलिए वहाँ कुछ sign या pay नहीं करना पड़ता। Holder एक ही
Soroban transaction sign करता है: Creit Tech का immutable router
(`CBZV3HBP672BV7FF3ZILVT4CNPW3N5V2WTJ2LAGOAYW5R7L2D5SLUDFZ`) `exec` चलाता है, जिसमें
plan commission का `USDC.transfer`, TokenMessengerMinter
(`CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL`) को ठीक burn जितना `approve`
और `deposit_for_burn_with_hook` होते हैं। Simulation जो authorization record करता है वह
ठीक यही tree होना चाहिए, वरना कुछ नहीं दिया जाता। Circle में register करने को कुछ नहीं और
कोई key नहीं: attestation API (Iris, `CCTP_IRIS_API_URL`) public है।

```
routes → quote → create (unsigned XDR + submitToken) → the holder signs
       → POST /transfers/submit → GET /transfers/{hash}: attesting → forwarding → complete
```

**सिर्फ़ mainnet**, USDT0 की तरह: `dev` key routes को `available: false` के साथ पढ़ती है
और बाकी सब जगह `400 network_unsupported` पाती है। **Fees:** USDC में plan commission
(swaps की तरह, `STELLAR_SWAP_FEE_WALLET` को, जिसे USDC पर trust होना चाहिए), burn में से
Circle का `maxFee` (उसकी forwarding fee और protocol fee; Circle पूरा charge कर सकता है,
इसलिए `amountReceived` सबसे खराब स्थिति है), और XLM में Stellar network fee। Stellar के
USDC में 7 decimals हैं और CCTP 6 ले जाता है, इसलिए 7वाँ decimal account में `dust` के रूप
में रहता है। Solana recipient एक wallet address है: USDC उसके USDC token account में mint
होता है, और जब वह account अभी मौजूद नहीं होता तो hook relayer से उसे खोलने को कहता है
(`recipientSetup`, जिसकी लागत ज़्यादा है)।

**Stateless.** कोई table नहीं: transfer को उसके Stellar transaction hash से, Iris और
ledger से follow किया जाता है। Submit सिर्फ़ वही transaction relay करता है जो इस service ने
उसी consumer के लिए बनाया: create `submitToken` लौटाता है, consumer और hash का HMAC,
`APISIX_GATEWAY_SECRET` से derived key के साथ, और submit बाकी सब मना करता है। वह secret
rotate करने से अभी तक submit न हुए transactions के tokens invalid हो जाते हैं। Iris 35
requests प्रति second से ऊपर किसी address को block करता है, इसलिए उसके जवाब कुछ seconds
तक दोबारा इस्तेमाल होते हैं।

### USDC bridge routes

| Route | Scope | मकसद |
| --- | --- | --- |
| `GET /v1/cctp/routes` | `swaps:read` | Stellar से USDC जिन networks तक पहुँचता है, उनके domains और tokens के साथ |
| `POST /v1/cctp/quote` | `swaps:read` | Commission, burn, Circle की fee ceiling और सबसे खराब स्थिति में क्या पहुँचता है; कुछ persist नहीं करता |
| `POST /v1/cctp/transfers` | `swaps:write` | Unsigned router transaction और उसका `submitToken`; `maxFee` बढ़ी हुई fee को मना करता है (`quote_expired`) |
| `POST /v1/cctp/transfers/submit` | `swaps:write` | Signed transaction को उसके `submitToken` के साथ relay करना और ledger के लिए 30 seconds तक इंतज़ार |
| `GET /v1/cctp/transfers/{hash}` | `swaps:read` | Transfer कहाँ है, Circle की attestation API और ledger के हिसाब से |

### जुड़े हुए routes: एक ही commission

जो route कई legs को जोड़ता है, वह plan commission सिर्फ़ एक बार लेता है, उस leg पर जो सबसे पहले चलता है: Stellar पर USDC में swap, फिर USDC bridge; Stellar पर USDT0 में swap, फिर USDT0 bridge और वह cross-chain swap जिसे यह bridge भुगतान करता है; या, Stellar पर पहले से मौजूद USDT0 से, cross-chain swap, फिर वह USDT0 bridge जो उसके deposit address को भुगतान करता है। बाद वाले leg का quote `routeLeg: true` के साथ लिया जाता है (कोई commission नहीं और कुछ जाँचा नहीं जाता: quote कुछ नहीं हिलाता) और उसे `routeAfter` के साथ बनाया जाता है, जो उस leg का नाम देता है जिसने भुगतान किया। तब वह बिना commission के बनता है, जब `src/route-legs/` जाँच लेता है कि वह उसी leg को आगे बढ़ाता है:

- leg caller का अपना है, mainnet पर, और shared public key के साथ उसका नाम उसके record token के साथ दिया जाता है (`routeAfter.recordToken`);
- swap ledger तक पहुँचा, उसने commission लिया, वह asset खरीदा जो अगला leg भेजता है, उस account को credit किया जो उसे sign करता है, और कम से कम उतना दिया जितना वह भेजता है; cross-chain swap अभी भी अपने deposit का इंतज़ार कर रहा है, उसने commission लिया, और USDT0 bridge ठीक उसके deposit address को भुगतान करता है, और उतने से ज़्यादा नहीं देता जितना वह swap लेता है;
- भुगतान करने वाला leg ज़्यादा से ज़्यादा 30 मिनट पुराना है (`ROUTE_LEG_WINDOW_MS`);
- भुगतान करने वाला हर leg हर तरह के leg के लिए एक बार आगे बढ़ाया जाता है (`route_leg`): उसी account से उसी sequence number पर दोबारा बना bridge अपना claim बदल देता है, क्योंकि दोनों transactions में से सिर्फ़ एक ही ledger तक पहुँच सकता है।
- USDT0 में एक swap के बाद, USDT0 bridge और cross-chain swap सिर्फ़ एक ही route के रूप में साथ में commission से छूटते हैं: cross-chain swap खुलने के बाद bridge को उसका deposit address ही pay करना होगा, और bridge के बाद खोला गया cross-chain swap अपना commission ख़ुद देता है।

बाकी सब `route_leg_refused` है (400, या 409 जब कोई दूसरा leg उसे पहले ही आगे बढ़ा चुका हो), उसकी जगह कभी charge नहीं: caller ने एक ही commission दिखाया। USDT0 bridge के deposit भुगतान के बाद refund हुआ cross-chain swap उस route को बिना commission के छोड़ देता है।

## निजी भुगतान (Stellar पर गोपनीय राशियाँ)

**निजी भुगतान** ऐसा payment है जिसकी राशि on-chain छिपी रहती है। यह OpenZeppelin के
Confidential Token (`stellar-confidential` 0.8.0) के Cosmos Pay के अपने instance पर होता
है: balances Pedersen commitments हैं, हर transfer के साथ एक UltraHonk proof होता है जिसे
token on-chain verify करता है, और राशि encrypt होकर recipient और auditor तक जाती है। उस
token की auditor registry Cosmos Pay deploy करता है, इसलिए उस पर हर account की auditor key
(id 0) उसी के पास होती है और वह वहाँ होने वाले हर transfer की राशि पढ़ता है। Ledger को
देखने वाला कोई और ऐसा नहीं कर सकता।

**कोड में ZK क्यों लिखा है.** लोग जो कुछ भी पढ़ते हैं, उसमें इन्हें निजी भुगतान (private payments) कहा जाता है। Routes, variables, table और error codes इन्हें ZK payments कहते हैं (`/v1/zk-payments`, `/v1/zk-checkout`, `ZK_PAYMENTS_*`, `zk_payment`, `ZK_PAYMENT_SUCCEEDED`), उन zero-knowledge proofs के कारण जो राशि को निजी रखते हैं।

**फ़िलहाल सिर्फ़ testnet।** Token native XLM को wrap करता है। Mainnet तब तक बंद रहता है जब
तक कोई operator वहाँ deploy करके `ZK_PAYMENTS_MAINNET_*` सेट न करे: तब तक `prod` key का
`GET /v1/zk-payments/config` `enabled: false` लौटाता है, और create
`400 network_unsupported` लौटाता है।

**Commission: हर payment पर 0.18% (18 bps)**, यानी
`src/zk-payments/zk-payments.constants.ts` में `ZK_PAYMENT_FEE_BPS`, हर deployment पर एक
जैसा। `amount` वाले payment पर `feeAmount = ceil(amount_in_stroops * 1 / 10000)` stroops
होता है, कम से कम एक, और `netAmount = amount - feeAmount`: merchant को net मिलता है,
Cosmos Pay को fee, और payer कुल मिलाकर `amount` चुकाता है। जिस राशि का net शून्य बने, वह
अस्वीकार होती है (`400 invalid_amount`)।

```
merchant: POST /v1/zk-payments (recipient registered on the token)
payer:    GET  /v1/zk-checkout/{id}
          -> confidential transfer of netAmount to the recipient
          -> confidential transfer of feeAmount to the fee account
          POST /v1/zk-checkout/{id}/confirm { paymentTxHash, feeTxHash }
          -> both read back from the chain and decrypted with the auditor key
          -> SUCCEEDED + ZK_PAYMENT_SUCCEEDED webhook
```

**दो prefixes।** Merchant के routes `/v1/zk-payments` के तहत हैं और API key लेते हैं;
payer के routes `/v1/zk-checkout` के तहत हैं और कोई key नहीं लेते (`@Public()`, हर client
address का अपना budget)। यह बँटवारा gateway के लिए है: APISIX बिना key वाले read को prefix
route के रूप में serve करता है, जो तभी काम करता है जब उस prefix के तहत किसी भी चीज़ को key
की ज़रूरत न हो। Merchant के confidential-account page (register, balance, withdraw) के पास
भी कोई session नहीं होता, इसलिए वह जिन contracts के सामने proof बनाता है, उन्हें
`GET /v1/zk-checkout/config?network=testnet` (या `public`) से पढ़ता है: वही builder, और वही
जवाब, जो authenticated `GET /v1/zk-payments/config` का है। इसमें सब कुछ सार्वजनिक on-chain
data है; auditor secret कभी server से बाहर नहीं जाता।

**Recipient का पहले register होना ज़रूरी है।** `POST /v1/zk-payments` Soroban RPC से
recipient का confidential account पढ़ता है और ऐसे recipient को अस्वीकार करता है जिसका token
पर कोई account नहीं है, या जो किसी दूसरे auditor के तहत register है
(`400 recipient_not_registered`): उसे भेजा गया transfer payer के proof खर्च कर देने के बाद
on-chain fail हो जाता।

**Confirm क्या verify करता है, इसी क्रम में।** `POST /v1/zk-checkout/{id}/confirm` दोनों
transactions को Soroban RPC से वापस पढ़ता है और payment को तभी settle करता है जब:

1. किसी भी hash ने कोई दूसरा निजी भुगतान settle न किया हो, चाहे वह किसी भी merchant का हो
   (chain से कुछ भी पूछने से पहले database में जाँचा जाता है;
   `409 transaction_already_settled`);
2. दोनों transactions मौजूद हों (`transaction_not_found`) और सफल रहे हों
   (`transaction_rejected`);
3. हर एक payment के token पर एक अकेली `confidential_transfer` call हो, जिसमें एक
   `transfer` event हो;
4. दोनों तब close हुए हों जब payment खुला था: उसके बनने से पहले नहीं (एक मिनट के clock
   skew की छूट के साथ), और `expiresAt` के बाद नहीं (`expired`);
5. दोनों एक ही account से आए हों (`payer_mismatch`);
6. payment transfer recipient को जाए, और fee transfer fee account को;
7. हर एक auditor key से decrypt होकर ठीक `netAmount` या `feeAmount` बने, दोनों auditor
   channels पर, और decrypt हुआ opening उस transfer commitment (`C_transfer`) से मेल खाए जो
   invocation में था।

Steps 3, 6 और 7 संबंधित हिस्से के लिए `payment_transfer_mismatch` या
`fee_transfer_mismatch` लौटाते हैं। अस्वीकार होने पर payment `PENDING` ही रहता है; जिन
hashes से कोई payment पहले ही settle हो चुका है, उन्हीं के साथ confirm करने पर वही जवाब फिर
से मिलता है।

**मर्चेंट फ़ीस के साथ** (create पर `merchantFee`; देखें **मर्चेंट फ़ीस**) payer एक तीसरा
transfer करता है, `merchantFee.wallet` को `merchantFee.amount`, और confirm उसका hash
`merchantFeeTxHash` के रूप में लेता है: ऐसे payment के लिए ज़रूरी, किसी और के लिए अस्वीकार।
यह बाकी दो के साथ हर step से उसी क्रम में गुज़रता है; mismatch पर
`merchant_fee_transfer_mismatch` मिलता है।

**Confirm कोई amount oracle नहीं है।** यह public है और जो कुछ दिया जाए उसे decrypt करता है,
इसलिए यह कभी नहीं बताता कि कोई राशि decrypt होकर क्या बनी, और राशियों की तुलना सबसे आख़िर
में करता है: किसी transfer के close होने के बाद बना payment उस transfer को time window पर
ही अस्वीकार कर देता है, और अपने ही account से किया गया fee transfer किसी और के payment
transfer की ज़मानत नहीं दे सकता। इसे बदलते समय यही क्रम बनाए रखें।

**Statuses।** Confirm होने तक `PENDING`, फिर `SUCCEEDED`। `EXPIRED` कहीं store नहीं होता:
`expiresAt` पार कर चुका `PENDING` payment हर response में और list filter में `EXPIRED`
पढ़ा जाता है, और फिर भी confirm हो सकता है, क्योंकि `expiresAt` से पहले close हुए transfers
ने उसका भुगतान किया था। `expiresInMinutes` का default 60 है और अधिकतम सात दिन।

**जल्दी confirm करें।** Soroban RPC transactions को सीमित अवधि तक ही रखता है (SDF के testnet
RPC पर लगभग सात दिन); उसके बाद confirm `transaction_not_found` लौटाता है। Checkout transfers
के तुरंत बाद confirm करता है।

**Limits।** Create: प्रति consumer और client address, प्रति मिनट 30। बिना key वाले reads
(`/config` और `/{id}` एक ही budget साझा करते हैं): प्रति client address, प्रति मिनट 60।
Confirm: प्रति client address, प्रति मिनट 20। हर एक `Retry-After` के साथ
`429 rate_limited` लौटाता है।

**Deploy:** `/v1/zk-checkout/*` को APISIX के keyless route से serve करें (बिना `key-auth`),
`/v1/payment-links/*` की तरह। यह service वहाँ कोई CORS headers नहीं भेजती; route का CORS
plugin उन्हें जोड़ता है।

### Testnet token deploy करना

```bash
npm run zk:deploy-testnet -- --env-file .env --secrets-file .zk-secrets/testnet.json
npm run zk:e2e-testnet
```

`scripts/zk/deploy-testnet.ts` को न Rust build चाहिए, न असली funds: Friendbot से fund किए
गए एक throwaway deployer के साथ, यह confidential token demo की auditor registry और vanilla
token के wasm hashes testnet पर उनके instances से पढ़ता है, एक नई auditor registry deploy
करता है (admin और manager: deployer) जिसमें id 0 के तहत Cosmos Pay की key `K_aud = k·H`
होती है, native XLM पर एक नया vanilla token demo के verifier के साथ deploy करता है (उसकी
v0.8.0 verification keys registered हैं, और verify करना public है), `addr_f` parity जाँचता
है, और Node में बने register proof से fee account को token पर register करता है।
`--env-file` के साथ यह `ZK_PAYMENTS_TESTNET_*` set उस फ़ाइल में लिखता है, और
`--secrets-file` के साथ operator की keys (registry admin, और fee account का secret और
confidential spending scalar, जिनसे जमा हुई fees withdraw होती हैं) उस फ़ाइल में; इनके
बिना यह दोनों को print करता है। Server को operator की किसी भी key की ज़रूरत नहीं होती।
दोबारा चलाने पर यह redeploy करने के बजाय configured set को on-chain verify करता है;
`--redeploy` एक नया set deploy करता है, जिससे पुराने token पर हुआ हर payment फँस जाता है।

`scripts/zk/e2e-testnet.ts` असली chain वाली जाँच है। Friendbot accounts के साथ यह एक
merchant और एक payer register करता है, module की अपनी service से payments बनाता है, deposit
और merge करता है, दोनों transfers करता है, और module के अपने confirm से confirm करता है:
ग़लत राशि अस्वीकार होती है, सही राशि settle होती है, और hashes दोबारा इस्तेमाल नहीं हो सकते। फिर यह मर्चेंट फ़ीस वाला एक payment चुकाता है:
तीसरा transfer एक तीसरे registered account को जाता है, और confirm उसे तीनों hashes के साथ ही
settle करता है।

**Testnet reset होता है** हर कुछ महीनों में, और उसके साथ उसके contracts भी: reset के बाद
deploy फिर से चलाएँ। यह जिस verifier को दोबारा इस्तेमाल करता है, वह demo का है; अगर वह न
रहे, तो deploy तब तक fail होता है जब तक v0.8.0 keys वाला कोई verifier मौजूद न हो और script
उसका नाम न ले।

### निजी भुगतान रूट्स

| Route | Scope | उद्देश्य |
| --- | --- | --- |
| `GET /v1/zk-payments/config` | `payments:read` | Key का network: token, registries, auditor id, commission, fee account |
| `POST /v1/zk-payments` | `payments:write` | किसी registered merchant के लिए payment बनाएँ; `Idempotency-Key` समर्थित |
| `GET /v1/zk-payments` | `payments:read` | Consumer के निजी भुगतान, status के अनुसार filter, जैसा वह अभी पढ़ा जाता है |
| `GET /v1/zk-payments/{id}` | `payments:read` | एक payment, जैसा उसका owner उसे देखता है |
| `GET /v1/zk-checkout/config` | कोई नहीं, `@Public()` | वही setup, `?network=testnet` या `public` के लिए, बिना key वाले page के लिए |
| `GET /v1/zk-checkout/{id}` | कोई नहीं, `@Public()` | एक payment, जैसा payer उसे देखता है: क्या transfer करना है, किसे, किन contracts पर |
| `POST /v1/zk-checkout/{id}/confirm` | कोई नहीं, `@Public()` | दोनों transfers (मर्चेंट फ़ीस के साथ तीन) से उसे settle करें, on-chain verify करके |

## Aliases — क्लेम किए जा सकने वाले पेमेंट हैंडल

alias की मदद से payer `GA5ZSE…` की जगह `emanuel250` टाइप कर सकता है। पैसा भेजने से
ठीक पहले payer इसी नाम पर भरोसा करता है, इसलिए नीचे के नियम सख्त हैं: गलती का मतलब है
गलत account को पेमेंट।

### माँगकर नहीं, key पर नियंत्रण साबित करके क्लेम किया जाता है

```
wallet ──1. POST /v1/aliases/challenges {name, address, network} ──▶ nonce + the EXACT message to sign
wallet ──2. signs SHA-256(domain ‖ 0x00 ‖ uint32be(length) ‖ message) with that address's key
wallet ──3. POST /v1/aliases {name, email, nonce, signature} ────────▶ alias bound to the calling consumer
```

- **सर्विस जो message लौटाती है, ठीक वही sign करें।** उसे client पर दोबारा न बनाएँ।
- **signature एक domain-tagged digest को cover करता है, कभी किसी ट्रांज़ैक्शन को नहीं।** इस
  flow में sign की गई कोई भी चीज़ नेटवर्क पर submit नहीं की जा सकती, और domain
  (`Cosmos Pay alias claim v1`) केवल इसी feature का है, इसलिए किसी दूसरे dapp से लिया गया
  signature claim के रूप में इस्तेमाल नहीं किया जा सकता।
- **उद्देश्य signed bytes के अंदर होता है** (`CLAIM`, `ADD_ADDRESS`, `RECOVER`),
  इसलिए पता जोड़ने के लिए लिया गया signature recovery पूरी करने के लिए replay
  नहीं किया जा सकता।
- **पता challenge से आता है, claim body से नहीं।** claim में
  कोई address field नहीं है, इसलिए कोई भी एक पते के लिए sign करके दूसरा रजिस्टर नहीं कर सकता।
- **Challenges एक बार इस्तेमाल होते हैं और पाँच मिनट तक चलते हैं।** challenge खर्च होने से
  *पहले* signature verify किया जाता है, इसलिए अवैध signature किसी और का nonce खर्च नहीं
  कर सकता, और उसे खर्च करना एक compare-and-swap है।
- **होड़ का फ़ैसला `alias.name` पर unique index से होता है**, पहले की किसी जाँच से नहीं;
  हारने वाले को `409 alias_taken` मिलता है।

### हैंडल क्या हो सकता है

छोटे अक्षर `a-z`, `0-9` और `_` (कभी भी शुरुआत या अंत में नहीं), 3–32 अक्षर, uniqueness तय होने से पहले
lowercase में बदले जाते हैं। कोई Unicode नहीं: homoglyphs का समूह असीमित है,
और कोई भी normalization किसी Cyrillic `а` को राशि के बगल में दिखाने लायक सुरक्षित नहीं बनाता। यह भी
अस्वीकार हैं: आरक्षित शब्द (`admin`, `support`, `cosmospay`, `stellar`, …) और कुछ भी जो
Stellar account जैसा दिखे (`g` या `m` के बाद 20 या अधिक base32 अक्षर)। नियम
`src/aliases/alias-name.ts` में है।

### कई पते, एक नाम

एक alias नेटवर्कों में अधिकतम 20 पतों की ओर इशारा कर सकता है — फ़ोन, डेस्कटॉप, cold
वॉलेट, testnet — प्रति नेटवर्क ठीक एक primary के साथ, जिसे एक partial
unique index लागू करता है। पता जोड़ने के लिए **दो** प्रमाण चाहिए: caller alias का मालिक हो,
और नया पता अपना `ADD_ADDRESS` challenge खुद sign करे। आखिरी बचा हुआ
पता हटाया नहीं जा सकता (इसके बजाय alias release करें), और एक consumer
अधिकतम 25 aliases रख सकता है।

`SUSPENDED` alias (operator का hold) किसी भी चीज़ पर resolve नहीं होता।

### Recovery ईमेल से होकर जाती है, जिसे यही सर्विस भेजती है

Claim एक recovery ईमेल दर्ज करता है ताकि key खोने का मतलब नाम खोना न हो। Recovery
इस तरह काम करती है:

1. Wallet (`payments:write` वाली कोई भी key, साझा public key भी) `POST /v1/aliases/:name/recovery {email}`
   कॉल करता है। जवाब हमेशा `{ accepted: true }` होता है, चाहे handle और mailbox मेल खाएँ
   या नहीं; मेल खाने पर यह सर्विस दर्ज mailbox पर एक single-use token (30 मिनट, केवल
   SHA-256 के रूप में सहेजा गया) **ईमेल करती है**। Token कभी किसी जवाब में नहीं आता।
2. उपयोगकर्ता नई key के लिए एक `RECOVER` challenge लेता है और अपनी API key से
   `POST /v1/aliases/:name/recovery/complete {token, address, network, nonce, signature}`
   कॉल करता है। दोनों प्रमाण ज़रूरी हैं: token mailbox साबित करता है, signature key।
3. स्वामित्व कॉल करने वाले consumer के पास चला जाता है और **पिछले सभी पते हटा दिए
   जाते हैं**, ताकि पुरानी keys रखने वाले को भुगतान मिलना बंद हो जाए।

Recovery शुरू करना हर किसी के लिए खुला है क्योंकि token केवल mailbox तक पहुँचता है:
कोई अजनबी बस इतना कर सकता है कि मालिक को एक ईमेल मिले। इसकी दो सीमाएँ हैं — प्रति पता
हर 10 मिनट में 5 शुरुआत (`429 rate_limited`), और प्रति alias प्रति मिनट अधिकतम एक ईमेल,
चाहे कोई भी माँगे (उस मिनट के भीतर दोहराने पर जवाब वही रहता है और कुछ नहीं भेजा जाता)।
बिना mail sender वाला deployment `503 misconfigured` लौटाता है। निलंबित alias को recover
नहीं किया जा सकता।

एक recovery token **पाँच** बार प्रस्तुत किया जा सकता है। जिस प्रस्तुति में challenge या
signature विफल हो, वह भी एक प्रयास गिनी जाती है, और छठी बार मना कर दिया जाता है; मालिक
दूसरी recovery शुरू कर सकता है। जो token उस alias की किसी चालू recovery से मेल न खाए, उसे
वही `400 alias_recovery_invalid` मिलता है और कुछ नहीं बदलता, ताकि कोई भी junk भेजकर मालिक
की recovery न जला सके। `POST /v1/aliases/:name/recovery/complete` प्रति 10 मिनट 10 कॉल
और `POST /v1/aliases/challenges` 30 कॉल की अनुमति देता है, प्रति consumer और client
address (`429 rate_limited`)।

Expired challenges और recoveries को expire होने के एक दिन बाद
`AliasChallengeSweeperService` delete करता है (हर घंटे, प्रति tick एक replica)।

### Solana और Monad पर पते

एक alias Stellar खातों के साथ Solana और Monad खातों की ओर भी इशारा कर सकता है।
`POST /v1/aliases/challenges`, `POST /v1/aliases/{name}/addresses` और
`POST /v1/aliases/{name}/recovery/complete` एक वैकल्पिक `chain` लेते हैं; तब challenge
संदेश में एक `chain:` पंक्ति होती है, जो हस्ताक्षर को उस chain से बाँधती है। Stellar
अब भी framed digest पर हस्ताक्षर करता है; Solana challenge text पर ed25519 से, Monad
EIP-191 `personal_sign` से। डिफ़ॉल्ट पता हर chain और network के लिए अलग है, इसलिए
Solana पता जोड़ने से Stellar पता कभी नीचे नहीं होता। `GET /v1/aliases/resolve/{name}`
Stellar पर resolve करता है जब तक `?chain=` कोई दूसरी chain न बताए — जो wallet कोई chain
नहीं माँगता उसे कभी ऐसा पता नहीं मिलता जिस पर वह भुगतान न कर सके — और
`GET /v1/aliases/by-address/{address}` chain को पते के अपने रूप से पढ़ता है। Monad पता
अपनी EIP-55 वर्तनी में सहेजा और मिलाया जाता है।

Arc addresses Monad addresses की तरह काम करते हैं (`chain: arc`, EIP-191, EIP-55)। अकेला address Arc और Monad में फ़र्क नहीं कर सकता, इसलिए `?chain=` के बिना `by-address` किसी `0x` address को Monad के रूप में पढ़ता है: Arc पर ढूँढने के लिए `?chain=arc` दें।

### रूट्स

| मेथड | पाथ | Scope | विवरण |
| ------ | ---- | ----- | ----------- |
| GET | `/v1/aliases/resolve/:name` | `payments:read` · public key | वे पते जिन पर alias resolve होता है (`?network=` से filter) |
| GET | `/v1/aliases/availability/:name` | `payments:read` · public key | क्या कोई हैंडल क्लेम किया जा सकता है, और अगर नहीं तो क्यों |
| GET | `/v1/aliases/by-address/:address` | `payments:read` · public key | किसी पते की ओर इशारा करने वाले aliases |
| POST | `/v1/aliases/challenges` | `payments:write` | एक nonce और sign करने के लिए सटीक message |
| POST | `/v1/aliases` | `payments:write` | signature के साथ alias क्लेम करना |
| GET | `/v1/aliases` | `payments:read` | caller के aliases |
| POST | `/v1/aliases/:name/addresses` | `payments:write` | पता जोड़ना, उसी पते से signed |
| DELETE | `/v1/aliases/:name/addresses/:addressId` | `payments:write` | पता हटाना |
| DELETE | `/v1/aliases/:name` | `payments:write` | alias release करना |
| POST | `/v1/aliases/:name/recovery` | `payments:write` | recovery शुरू करना → token मालिक को ईमेल किया जाता है |
| POST | `/v1/aliases/:name/recovery/complete` | `payments:write` | token और नई key के signature के साथ recovery पूरी करना |

## BlindPay — onramp / offramp / KYC (fiat ⇄ stablecoin)

> **एक native plugin.** इस अनुभाग की हर चीज़ `blindpay` plugin
> (`src/native-plugins/blindpay/`) है, जो केवल तब दिया जाता है जब `PLUGINS_ENABLED`
> में `blindpay` हो — देखें *Native plugins: BlindPay और DeFindex*। BlindPay Stellar,
> Solana, EVM chains (Ethereum, Base, Arbitrum, Polygon) और Tron पर settle करता है;
> **Monad BlindPay का network नहीं है**, इसलिए उस पर कोई fiat on/off-ramp नहीं है।

on-chain payment intents के अलावा, सर्विस
[BlindPay](https://www.blindpay.com/docs) को integrate करती है ताकि पैसा **fiat और
stablecoins** के बीच ले जाया जा सके: पैसा अंदर लाना (**onramp / payin**), पैसा बाहर निकालना (**offramp / payout**), और
दोनों के पीछे अनिवार्य **KYC** (BlindPay *receivers*)। हम **हर API-key environment के लिए
एक प्लेटफ़ॉर्म BlindPay instance** चलाते हैं — `prod` keys के लिए production
(`BLINDPAY_API_KEY` + `BLINDPAY_INSTANCE_ID`), `dev` keys के लिए development (`_DEV` variables);
हर receiver/wallet/bank-account/payin/payout हमारे Postgres में mirror किया जाता है और
**कॉल करने वाले APISIX consumer तक सीमित** रहता है, इसलिए हर integrator केवल अपने
रिकॉर्ड ही देखता है। सर्विस **कभी भी blockchain keys नहीं रखती** — offramp sign करने के लिए
artifact लौटाता है (EVM `approve` contract / Stellar XDR) और signed tx
वापस स्वीकार करता है, ठीक payment intents की तरह।

State के बदलाव BlindPay के **Svix webhooks** से sync होते हैं (raw
body पर verify किए जाते हैं) और मौजूदा dispatcher के ज़रिए integrator के अपने webhook endpoints पर नए event
types (`RECEIVER_UPDATED`, `PAYIN_*`, `PAYOUT_*`) के रूप में **फिर से भेजे जाते हैं**।

**BlindPay से payin या payout बनवाने से पहले ही उसकी row दर्ज कर ली जाती है।**
`POST /v1/onramp/payins` और `POST /v1/offramp/payouts` पहले `pending_provider` में
एक row लिखते हैं जिसमें quote और उसकी execution key होती है, फिर उसी key को
`Idempotency-Key` बनाकर BlindPay को call करते हैं, और उसके बाद provider id भरते हैं।
इसलिए timeout, या call के बाद write का fail होना, एक row छोड़ता है — ऐसा भुगतान
नहीं जिसके बारे में यहाँ किसी को पता न हो: उसी quote के साथ वही create दोबारा करने
पर वही row इस्तेमाल होती है और key दोहराई जाती है, और BlindPay का webhook
`quote_id` से row भर देता है। Tenant reads ऐसी rows को तब तक नहीं दिखाते जब तक उनके
पास provider id न हो। एक घंटे बाद भी बिना id वाली row `provider_unconfirmed` बन
जाती है और operator के लिए log होती है — create दोबारा कुछ नहीं भेजता, क्योंकि
caller ने इस बीच किसी दूसरे quote से भुगतान कर दिया हो सकता है। BlindPay का इनकार
(408 और 409 को छोड़कर कोई भी 4xx) row को हटा देता है।

**जिस webhook से कोई row मेल नहीं खाती, उसे छोड़ा नहीं जाता।** Payin या payout
event को उस quote के ज़रिए attribute किया जाता है जिसे उसने execute किया — उस
consumer को जिसने वह quote बनाया था — और mirror वहीं बनाया या ठीक किया जाता है।
जो event फिर भी attribute नहीं हो पाता उसे acknowledge किया जाता है पर खुला रखा
जाता है, और BlindPay reconciler (`OBSERVER_ENABLED` के साथ चालू, हर मिनट, एक समय
में एक ही replica पर) उसे सात दिनों तक BlindPay से दोबारा पढ़ता है, और हर असफल
प्रयास पर उसका `svix-id` log करता है ताकि delivery को Svix dashboard से फिर से
भेजा जा सके। यही reconciler उन खुले payins और payouts को भी दोबारा पढ़ता है जिनके
webhooks आने बंद हो गए, और उनका status ठीक करता है। `PAYIN_COMPLETED` और
`PAYOUT_COMPLETED` हर payin या payout के लिए एक ही बार भेजे जाते हैं, चाहे completion
पहले कोई भी रास्ता देखे — webhook, नए `svix-id` के साथ दोबारा भेजा गया event, या
reconciler।

| मेथड   | पाथ                                                   | Scope          | विवरण |
| ------ | ----------------------------------------------------- | -------------- | ----------- |
| POST   | `/v1/kyc/receivers`                                   | `kyc:write`    | receiver बनाना (KYC/KYB शुरू करना) |
| GET    | `/v1/kyc/receivers` · `/:id`                          | `kyc:read`     | सूची / एक लेना (get KYC status refresh करता है) |
| PATCH  | `/v1/kyc/receivers/:id`                               | `kyc:write`    | receiver अपडेट करना (BlindPay पर होने के बाद identity fields के लिए elevated key चाहिए) |
| DELETE | `/v1/kyc/receivers/:id`                               | `kyc:write`    | receiver delete करना |
| POST   | `/v1/kyc/upload`                                      | `kyc:write`    | KYC दस्तावेज़ अपलोड करना → `file_url` |
| GET    | `/v1/kyc/rails` · `/v1/kyc/bank-details?rail=`        | `kyc:read`     | Rail catalog / ज़रूरी fields |
| POST   | `/v1/kyc/receivers/:id/wallets`                       | `kyc:write`    | blockchain वॉलेट रजिस्टर करना |
| GET    | `/v1/kyc/receivers/:id/wallets/sign-message`          | `kyc:read`     | sign करने के लिए message (सुरक्षित EOA flow) |
| POST   | `/v1/kyc/receivers/:id/bank-accounts`                 | `kyc:write`    | fiat बैंक खाता जोड़ना (कोई भी rail) |
| POST   | `/v1/onramp/quotes`                                   | `onramp:write` | payin की कीमत (~5 मिनट में expire) |
| POST   | `/v1/onramp/payins`                                   | `onramp:write` | payin बनाना → funding निर्देश |
| GET    | `/v1/onramp/payins` · `/:id`                          | `onramp:read`  | सूची / एक लेना (get status refresh करता है) |
| POST   | `/v1/onramp/trustline`                                | `onramp:write` | unsigned Stellar trustline XDR बनाना |
| POST   | `/v1/onramp/receivers/:id/virtual-accounts`           | `onramp:write` | virtual account बनाना |
| POST   | `/v1/offramp/quotes`                                  | `offramp:write`| payout की कीमत (EVM → `approve` contract) |
| POST   | `/v1/offramp/payouts/authorize`                       | `offramp:write`| unsigned Stellar/Solana payout tx बनाना |
| POST   | `/v1/offramp/payouts`                                 | `offramp:write`| quote से payout बनाना |
| GET    | `/v1/offramp/payouts` · `/:id`                        | `offramp:read` | सूची / एक लेना (get status refresh करता है) |
| POST   | `/v1/offramp/payouts/:id/documents`                   | `offramp:write`| compliance दस्तावेज़ जोड़ना |
| POST   | `/v1/blindpay/webhooks`                               | _public_       | आने वाला BlindPay (Svix) webhook |

राशियाँ **minor units में integers** होती हैं (जैसे `$123.45` → `12345`)। BlindPay डैशबोर्ड का webhook
`<gateway>/v1/blindpay/webhooks` पर कॉन्फ़िगर करें और
`BLINDPAY_WEBHOOK_SECRET` को उस endpoint के signing secret पर सेट करें — पूरा `whsec_…`
value। जब इसकी key 24 bytes से कम में decode होती है तो boot विफल हो जाता है, और verifier
भी ऐसी key को वैसे भी अस्वीकार करता है: अमान्य base64 एक खाली key में decode होता है, और
उससे कोई भी sign कर सकता है। feature बंद करने के लिए
`BLINDPAY_*` vars खाली छोड़ दें: तब वे रूट `503` `misconfigured` लौटाते हैं, और जब तक
`BLINDPAY_WEBHOOK_SECRET` सेट नहीं है, आने वाला webhook भी यही लौटाता है।
`.env.example` देखें।

**एक `dev` key कभी production instance तक नहीं पहुँचती।** key का environment BlindPay
instance उसी तरह चुनता है जैसे Stellar network चुनता है, और हर mirror की गई row दर्ज करती है कि
वह किस instance से आई, इसलिए किसी tenant की `dev` और `prod` keys — एक ही consumer — अलग-अलग
receivers, wallets, bank accounts, quotes, payins और payouts देखती हैं। development instance
कॉन्फ़िगर न होने पर BlindPay routes `dev` keys को `503` `misconfigured` लौटाते हैं। दोनों
instances के dashboard webhooks एक ही `<gateway>/v1/blindpay/webhooks` पर लगाएँ और development
वाले के लिए `BLINDPAY_WEBHOOK_SECRET_DEV` सेट करें: delivery जिस secret से verify होती है,
वही बताता है कि उसे किस instance ने भेजा।

**पहचान BlindPay तक पहुँचने से पहले review होती है, edits में भी।** जब तक receiver enable
नहीं होता, KYC data को छूने वाला `PATCH` उसे वापस `pending_review` में भेज देता है। BlindPay पर
मौजूद होने के बाद tenant key केवल `external_id` और `image_url` बदल सकती है; कोई भी दूसरा field
`403` `kyc_review_required` है, जब तक key elevated (`X-Consumer-Role: admin`) न हो, क्योंकि वह
`PUT` provider पर पहचान को सीधे फिर से लिख देता है।

**approval उसी dossier से बँधी होती है जिसकी review हुई थी।** receiver पढ़ने पर
`dossierVersion` आता है, जो भेजे गए KYC data के हर edit को गिनता है। approve करते समय उसे
`expected_version` के रूप में वापस भेजें, और पढ़ने के बाद बदला हुआ dossier
`409 kyc_state_invalid` देता है — उस data की approval की बजाय जिसे किसी ने देखा ही नहीं।
edit होने पर status `pending_review` ही रहता है, इसलिए approval अकेले यह भाँप नहीं सकती थी।
जिस version को मंज़ूरी मिली वह `reviewedVersion` में रहता है, और जब तक दोनों अलग हैं,
`POST /v1/kyc/receivers/:id/enable` receiver को BlindPay पर बनाने से मना कर देता है।

**fiat रूट्स के budgets हैं।** provider जिस भी write को रखता है वह प्रति consumer और client
address सीमित है, और BlindPay पर टिका हर रूट **प्रति मिनट 60 provider requests** की
प्रति-consumer सीमा में भी गिना जाता है: एक ही instance उस key के सभी tenants को सेवा देता
है, इसलिए quotes पर loop करने वाला एक tenant बाकियों के payins विफल कर देता है। budget से
ऊपर जाने पर `Retry-After` के साथ `429 rate_limited` मिलता है।

| रूट | Budget (प्रति consumer + client address) |
| --- | --------------------------------------- |
| `POST /v1/kyc/upload` | 10 मिनट में 20 |
| `POST /v1/kyc/terms-of-service` | 10 मिनट में 10 |
| `POST /v1/onramp/quotes` · `POST /v1/offramp/quotes` | प्रति मिनट 30, अलग-अलग buckets |
| `POST /v1/onramp/payins` | प्रति मिनट 10 |
| `POST /v1/offramp/payouts/authorize` · `POST /v1/offramp/payouts` | प्रति मिनट 10, साझा |
| `POST /v1/offramp/payouts/:id/documents` | 10 मिनट में 20 |
| `POST /v1/onramp/trustline` | प्रति मिनट 20 |

### KYC redirect URL प्रति consumer allow-list किए जाते हैं

terms-of-service flow user को BlindPay पर भेजता है और फिर integrator के दिए
`redirect_url` पर वापस लाता है। open redirect से बचने के लिए, हर `redirect_url` दो जाँचों से
गुज़रता है:

| परत | नियम | कहाँ |
| ----- | ---- | ----- |
| आकार | embedded credentials (`user:pass@`) के बिना एक absolute `https` URL, बिना fragment (`#…`), और बिना backslash, whitespace या control character | इसे रखने वाले हर DTO पर `@IsRedirectUrl()`, और फिर service layer में दोबारा |
| Host | **कॉल करने वाले consumer की** allow-list में — सटीक host, या label की सीमा पर एक subdomain (`app.acme.com` `acme.com` से मेल खाता है; `evilacme.com` नहीं) | `KYC_REDIRECT_URL_WHITELIST`, service layer में लागू |

```
KYC_REDIRECT_URL_WHITELIST={"cosmos_acme":["acme.com","app.acme.com"]}
```

host की जाँच का मूल्य इन्हीं आकार-नियमों से बनता है। WHATWG parser authority के भीतर
backslash को `/` पढ़ता है, जबकि कुछ दूसरे उसे userinfo का हिस्सा मानते हैं — यानी
`https://app.acme.com\@evil.test` के दो ईमानदार पाठ हैं, और इसे पढ़ने वाला अंतिम पक्ष यह
सेवा नहीं है: मान BlindPay तक जाता है, एक hosted page पर लौटता है और अंत में browser में
पहुँचता है। whitespace और control characters भी इसी श्रेणी के हैं, fragment provider द्वारा
जोड़े गए `?tos_id=` को निगल जाता है, और credentials host को `@` के दूसरी ओर ले जाते हैं।

यह **fail closed** होता है: जिस consumer की कोई entry नहीं है, वह redirect बिल्कुल इस्तेमाल नहीं कर सकता, और
अंत में बिंदु वाला या IDN रूप वाला host normalize करने की बजाय अस्वीकार किया जाता है।
`redirect_url` लेने वाला हर रूट इसकी जाँच करता है, admin approval सहित, जो receiver के
अपने consumer की सूची इस्तेमाल करता है। अस्वीकार किया गया scheme या host `400` है।

## सुरक्षित भुगतान (Trustless Work)

> **एक native plugin.** इस अनुभाग की हर चीज़ `trustless-work` plugin
> (`src/native-plugins/trustless-work/`) है, जो केवल तब दिया जाता है जब `PLUGINS_ENABLED`
> में `trustless-work` हो। सिर्फ़ Stellar, सिर्फ़ USDC (वह issuer जिसकी key के network पर
> asset registry पुष्टि करती है)। Trustless Work अपने contract को escrow कहता है; यह
> service, इसके routes और इसके webhooks उसे सुरक्षित भुगतान कहते हैं।

सुरक्षित भुगतान buyer का पैसा तब तक रोककर रखता है जब तक order deliver न हो जाए। Merchant
उसे बनाता है (`POST /v1/protected-payments`) और buyer को उसका `checkoutUrl` भेजता है, यानी
`<payments origin>/protected/<id>` पर hosted checkout। जब buyer पहली बार उसे fund करता है,
तो यह service Stellar पर एक [Trustless Work](https://www.trustlesswork.com) V1
single-release contract deploy करती है, जिसे Cosmos Pay की platform key sign करती है और
जिसका खर्च भी वही उठाती है, और buyer को sign करने के लिए USDC deposit सौंपती है। उसके बाद
पैसा केवल on-chain चलता है: merchant tracking evidence के साथ order को shipped चिह्नित करता
है, approver delivery की पुष्टि करता है, release signer funds merchant को release करता है,
और इसकी जगह कोई भी पक्ष dispute खोल सकता है। यह service पैसा कभी अपने पास नहीं रखती और
किसी पक्ष की ओर से कभी sign नहीं करती: यह हर transaction Trustless Work के API से बनाती
है, जाँचती है कि envelope ठीक माँगी गई call है, उसे दर्ज करती है, और केवल किसी दर्ज
transaction की signed copy ही relay करती है।

### यह कैसे काम करता है

```
CREATED --fund (the deploy)--> AWAITING_FUNDING --deposit--> FUNDED --ship--> SHIPPED
        --approve--> APPROVED --release--> RELEASED
FUNDED | SHIPPED | APPROVED --dispute--> DISPUTED --resolve--> RESOLVED
CREATED | AWAITING_FUNDING --funding window passes--> EXPIRED
CREATED | AWAITING_FUNDING --merchant cancels--> CANCELLED
```

- **Buyer deploy के समय बँध जाता है।** Merchant create पर `buyerAddress` दे सकता है (B2B
  में आम); वरना fund करने वाला पहला account बँध जाता है। Deploy हर payment के लिए एक ही
  बार होता है, और तभी जब Horizon दिखाए कि buyer के पास वह राशि USDC में है और merchant
  USDC को trust करता है। उसके बाद किसी दूसरे buyer को
  `409 protected_payment_buyer_mismatch` मिलता है।
- **हर envelope दर्ज या sign होने से पहले जाँचा जाता है**
  (`trustless-work-envelope.ts`): कोई memo नहीं, time bounds 15 मिनट के भीतर, fee
  `TRUSTLESS_WORK_MAX_FEE_STROOPS` के भीतर, payment के अपने contract पर ठीक माँगे गए
  arguments के साथ एक ही call, और एक ही authorization entry, signer की, जिसके नीचे कुछ
  नहीं (deposit के नीचे केवल buyer से contract में USDC का transfer)। Deploy को contract
  ठीक अपेक्षित roles, राशि, fee, USDC contract और एक unapproved milestone के साथ
  initialize करना होगा, और जिस contract id में buyer भुगतान करता है वह deployer और
  platform द्वारा sign किए गए salt से निकाला जाता है, Trustless Work के जवाब से कभी नहीं
  लिया जाता। अस्वीकृति log होती है और उसका जवाब `502 provider_error` होता है।
- **Submit केवल वही relay करता है जो यहाँ बना था**, उसी payment, उसके network और caller
  के अपने address के लिए, उसके expire होने से पहले, और केवल एक बार: जवाब सहेजा जाता है
  और हर replay वही लौटाता है, जैसा DeFindex के साथ होता है।
- **Chain ही अंतिम प्रमाण है।** Trustless Work के webhooks नहीं हैं, इसलिए एक sync job
  (`OBSERVER_ENABLED` के साथ चालू, हर 30 सेकंड) खुले contracts को Trustless Work के ज़रिए
  वापस पढ़ता है, on-chain जाँचकर, और हर payment को उस state पर ले जाता है जो उसका contract
  दिखाता है; जब Trustless Work `SUCCESS` जवाब देता है, तो submit routes उसे optimistically
  आगे बढ़ा देते हैं। हर step अपना webhook एक ही बार emit करता है, चाहे उसे पहले कोई भी
  देखे, और `PROTECTED_PAYMENT_RELEASED`, `_RESOLVED`, `_EXPIRED` और `_CANCELLED` durable
  terminal events हैं।
- **Buyer के routes कोई API key नहीं लेते।** `/v1/protected-payment-links/{id}`
  `@Public()` है, `/v1/payment-links/{id}` की तरह: id (एक uuid) ही capability है, हर
  route का हर client address के लिए अपना budget है, और जवाब buyer का projection है, कभी
  merchant का account या `reference` नहीं। केवल id से खुलने वाली कोई भी चीज़ पैसा नहीं
  हिलाती: उससे बना हर envelope बँधे हुए buyer के sign करने के लिए है, deploy एक ही बार
  होता है, और जिस buyer की कोई role नहीं, उसके लिए platform जो dispute खोलता है उसके लिए
  `disputeChallenge` पर buyer का signature ज़रूरी है।

### Release मॉडल

| `releaseModel` | Delivery approve करता है | Funds release करता है | नोट्स |
| --- | --- | --- | --- |
| `BUYER_RELEASES` | buyer | buyer | Cash on delivery: buyer माल मिलने की पुष्टि करता है और release करता है (V1 में दो signatures) |
| `MERCHANT_RELEASES` | merchant | merchant | Merchant ship करते समय approve और release करता है। Contract में buyer की कोई role नहीं होती, इसलिए buyer के `disputeChallenge` sign करने पर platform key उसका dispute खोलती है |
| `BUYER_APPROVES_MERCHANT_RELEASES` | buyer | merchant | Buyer माल मिलने की पुष्टि करता है, merchant राशि प्राप्त करता है |

हर मॉडल में merchant ही service provider और receiver है, platform role Cosmos Pay का
platform account है, और dispute resolver deadline policy के अनुसार तय होता है।

### Deadline नीतियाँ

Merchant `deliveryWindowHours` (1 से 2160) सेट करता है; delivery deadline funding का समय
और उसमें जोड़ी गई यह window है। जब यह deadline किसी ऐसे payment पर बीत जाती है जो अभी भी
funded है और जिसे release, dispute या resolve नहीं किया गया:

| `deadlinePolicy` | Dispute resolver | Deadline पर |
| --- | --- | --- |
| `MANUAL_REVIEW` | ops address (`TRUSTLESS_WORK_OPS_RESOLVER_*`), जिसकी key कभी इस server पर नहीं होती | `deadlinePassedAt` सेट होता है और `PROTECTED_PAYMENT_DEADLINE_PASSED` emit होता है; पक्ष अब भी approve, release या dispute कर सकते हैं, और ops किसी dispute को `POST /v1/admin/protected-payments/{id}/resolve` से resolve करता है, उसे wallet में sign करके |
| `REFUND_BUYER` | automatic resolver key (`TRUSTLESS_WORK_RESOLVER_SECRET_*`) | deadline job platform key से dispute खोलता है, फिर resolver key से पूरा balance buyer के पक्ष में resolve करता है |
| `RELEASE_MERCHANT` | automatic resolver key | वही, पूरा balance merchant के पक्ष में resolve करते हुए |

Deadline job कभी ऐसा dispute resolve नहीं करता जिसे किसी पक्ष ने खोला हो: उसका फ़ैसला ops
admin route से करता है (auto-policy वाले payment पर server फिर resolver key से sign करता
है)। Resolution हमेशा केवल payment के अपने buyer और merchant को भुगतान करता है, और उन
हिस्सों का जोड़ contract के balance के बराबर होता है। Create पर auto policy अस्वीकार होती
है (`503 misconfigured`) जब network के पास कोई resolver key न हो, और `MANUAL_REVIEW` तब जब
उसके पास कोई ops address न हो। जिस payment को किसी ने fund नहीं किया वह
`fundingWindowHours` (default 72) के बाद expire हो जाता है, और merchant उससे पहले उसे cancel
कर सकता है।

### Keys और उनका जोखिम

| Variable (प्रति network, `_TESTNET` / `_MAINNET`) | यह क्या है | Leak होने पर |
| --- | --- | --- |
| `TRUSTLESS_WORK_API_KEY_*` | Trustless Work की API key (`x-api-key`); खाली होने पर उस network पर हर सुरक्षित भुगतान route `503 misconfigured` लौटाता है | कोई deployment का Trustless Work quota (प्रति मिनट 50 requests) खर्च कर देता है |
| `TRUSTLESS_WORK_PLATFORM_SECRET_*` | Cosmos Pay का platform account: हर deploy को (उसका XLM चुकाते हुए) और platform द्वारा खोले गए disputes को sign करता है, और platform fee प्राप्त करता है | उसका XLM और उस पर जमा fees; resolver key के साथ मिलकर, नीचे देखें |
| `TRUSTLESS_WORK_RESOLVER_SECRET_*` | `REFUND_BUYER` और `RELEASE_MERCHANT` policies का automatic resolver | Platform key के साथ मिलकर, हर funded auto-policy payment |
| `TRUSTLESS_WORK_OPS_RESOLVER_*` | केवल एक address: ops `MANUAL_REVIEW` resolutions को wallet में sign करता है | इस server पर कुछ नहीं |

- **Leak हुई platform और resolver keys की जोड़ी हर funded auto-policy payment को खाली कर
  सकती है:** platform एक dispute खोलता है, और contract resolver को किसी भी address को
  भुगतान करने देता है। Code हमेशा केवल payment के अपने buyer और merchant के पक्ष में
  resolve करता है, लेकिन यह code की सुरक्षा है, key की नहीं। `MANUAL_REVIEW` payments
  जोखिम में नहीं हैं: उनके resolver की key server पर नहीं है। दोनों keys को secret store
  में रखें, और पहला testnet deploy जैसे ही `TRUSTLESS_WORK_DEPLOYER_CONTRACT_*` और
  `TRUSTLESS_WORK_CONTRACT_WASM_HASH_*` को log करे, उन्हें pin कर दें। Mainnet पर दोनों pins ज़रूरी हैं: उनके बिना
  plugin boot नहीं होता।
- **Platform fee एक hot key पर जमा होती जाती है।** Contract हर release और resolution पर
  Cosmos Pay का हिस्सा platform account को चुकाता है: उसे नियमित रूप से cold storage में
  sweep करें। उस account का USDC को trust करना ज़रूरी है, वरना हर release और resolution
  fail हो जाता है।
- Boot अस्वीकार करता है: ऐसा network जिसकी API key और platform key एक साथ सेट न हों, ऐसा
  secret जो parse न हो, और तीन roles में से दो में एक ही account (contract कभी dispute
  resolver को dispute खोलने नहीं देता)।

### फ़ीस

सुरक्षित भुगतान की लागत **1.95%** है: Trustless Work की तय 0.30%, जो उसके contract में
hard-coded है, और Cosmos Pay का `TRUSTLESS_WORK_PLATFORM_FEE_BPS` (default 165, यानी
1.65%), जिसे contract हर payment के लिए store करता है। Contract दोनों को on-chain काटता है,
हर एक को नीचे की ओर round करके, उस राशि से जो वह चुकाता है: merchant के release से और
dispute resolution के हर हिस्से से, इसलिए **refund भी buyer तक 1.95% कटकर ही पहुँचता
है**। उदाहरण, 100 USDC का एक payment:

| चरण | USDC |
| --- | --- |
| Buyer जमा करता है | 100 |
| Trustless Work की fee (0.30%) | 0.30 |
| Cosmos Pay की fee (1.65%) | 1.65 |
| Release पर merchant को मिलता है | 98.05 |
| पूरा refund buyer तक पहुँचता है | 98.05 |
| 60 / 40 का resolution buyer / merchant को चुकाता है | 58.83 / 39.22 |

Deploy का XLM platform देता है; हर पक्ष उन transactions की network fee चुकाता है जिन्हें
वह sign करता है। हर जवाब `fees` में बँटवारा दिखाता है (`trustlessWorkBps`, `platformBps`,
`totalBps`, `merchantReceives`)।

### सुरक्षित भुगतान रूट्स

| Method | Path | उद्देश्य |
| ------ | ---- | -------- |
| POST | `/v1/protected-payments` | बनाएँ (अभी कोई chain action नहीं), `Idempotency-Key` के साथ |
| GET | `/v1/protected-payments` | Key के network पर उसके payments |
| GET | `/v1/protected-payments/{id}` | एक payment, `checkoutUrl` और `fees` के साथ |
| POST | `/v1/protected-payments/{id}/ship` | Tracking `evidence` के साथ shipped mark build करें |
| POST | `/v1/protected-payments/{id}/approve` | Merchant की approval build करें (`MERCHANT_RELEASES`) |
| POST | `/v1/protected-payments/{id}/release` | Merchant का release build करें |
| POST | `/v1/protected-payments/{id}/dispute` | Merchant का dispute build करें |
| POST | `/v1/protected-payments/{id}/cancel` | ऐसा payment cancel करें जिसे किसी ने fund नहीं किया |
| POST | `/v1/protected-payments/submit` | यहाँ बना, merchant द्वारा signed transaction relay करें |
| GET | `/v1/protected-payment-links/{id}` | Buyer का view, बिना API key |
| POST | `/v1/protected-payment-links/{id}/fund` | Deploy (पहली call) और buyer का deposit build करें |
| POST | `/v1/protected-payment-links/{id}/approve` | Delivery की buyer की पुष्टि build करें |
| POST | `/v1/protected-payment-links/{id}/release` | Buyer का release build करें (`BUYER_RELEASES`) |
| POST | `/v1/protected-payment-links/{id}/dispute` | Buyer का dispute: sign करने के लिए, या platform द्वारा खोला गया |
| POST | `/v1/protected-payment-links/{id}/submit` | यहाँ बना, buyer द्वारा signed transaction relay करें |
| GET | `/v1/admin/protected-payments` | प्लेटफ़ॉर्म कंसोल: हर tenant के सुरक्षित भुगतान |
| POST | `/v1/admin/protected-payments/{id}/resolve` | प्लेटफ़ॉर्म कंसोल: एक dispute resolve करें |
| POST | `/v1/admin/protected-payments/{id}/submit` | प्लेटफ़ॉर्म कंसोल: ops wallet का resolution relay करें |

## P2P on-ramp और off-ramp (El Dorado)

> **एक native plugin.** इस सेक्शन में सब कुछ `eldorado` plugin है
> (`src/native-plugins/eldorado/`), जो तभी serve होता है जब `PLUGINS_ENABLED` में `eldorado` हो।
> इसके routes, इसकी errors और published contract El Dorado को "the P2P marketplace" कहते हैं:
> ग्राहकों को पता नहीं चलता कि Cosmos Pay किस पर बना है।

खरीदार स्थानीय मुद्रा (अर्जेंटीना में bank transfer, PIX, Nequi, Yape, Zelle और अन्य) में [El Dorado](https://eldorado.io) के P2P marketplace पर किसी seller को भुगतान करता है और marketplace की सूची वाली किसी भी chain पर एक token पाता है (mainnet पर 2026-11-05 को ग्यारह: Arbitrum, Ethereum, Base, Optimism, Polygon, BNB Chain, Avalanche, Celo, World Chain, Unichain और Blast, इन सब पर मिलाकर हज़ारों tokens)। P2P हिस्सा एक USD stablecoin में settle होता है, और widget उसे swap और bridge करके माँगे गए token तक पहुँचाता है। यह service कभी पैसा नहीं रखती और कुछ sign नहीं करती: यह market पढ़ती है, order का quote बनाती है और एक session खोलती है, यानी marketplace का hosted widget जिसमें order भरा होता है और recipient तय होता है। खरीदार वहीं sign in करता है, अपनी पहचान verify करता है और भुगतान करता है।

| Method | Path | Scope | उद्देश्य |
| --- | --- | --- | --- |
| GET | `/v1/onramp/p2p/market` | `onramp:read` | मुद्राएँ, भुगतान के तरीके, खरीद का price और minimum, chains (हर एक के tokens की गिनती के साथ) और वह token जिससे form शुरू होता है (shared public key इसे पढ़ सकती है) |
| GET | `/v1/onramp/p2p/tokens` | `onramp:read` | एक chain के tokens, page दर page, सबसे ज़्यादा trade होने वाले पहले, symbol या address से खोजे गए (shared public key इसे पढ़ सकती है) |
| POST | `/v1/onramp/p2p/quotes` | `onramp:write` | fees और swap सहित firm quote; integrator ids चाहिए |
| GET | `/v1/onramp/p2p/sessions` | `onramp:read` | key के network पर consumer के sessions |
| POST | `/v1/onramp/p2p/sessions` | `onramp:write` | order दर्ज करें और उसका `widgetUrl` लौटाएँ |
| GET | `/v1/onramp/p2p/sessions/{id}` | `onramp:read` | उनमें से एक |
| POST | `/v1/onramp/p2p/payment-requests` | `onramp:write` | QR के रूप में दिखाया गया स्थानीय मुद्रा में एक charge, जिसका भुगतान आपके अपने address पर होता है (shared public key इसे बना सकती है) |
| GET | `/v1/onramp/p2p/payment-requests` | `onramp:read` | key के network पर consumer के charges |
| GET | `/v1/onramp/p2p/payment-requests/{id}` | `onramp:read` | उनमें से एक, और क्या उसका भुगतान हुआ |
| POST | `/v1/onramp/p2p/payment-requests/{id}/cancel` | `onramp:write` | किसी खुले charge का भुगतान रोकें |
| GET | `/v1/payment-links/fiat/{id}` | कोई नहीं (`@Public()`) | payer को दिखने वाला charge: राशि, live अनुमान, भुगतान के तरीके |
| POST | `/v1/payment-links/fiat/{id}/sessions` | कोई नहीं (`@Public()`) | payer भुगतान शुरू करता है: ठीक उसी राशि की खरीद, जो seller को delivered होती है |
| POST | `/v1/payment-links/fiat/{id}/direct/login` | कोई नहीं (`@Public()`) | payer page से ARS charge चुकाने के लिए email से verification शुरू करता है |
| POST | `/v1/payment-links/fiat/{id}/direct/login/verify` | कोई नहीं (`@Public()`) | email वाला code, payer के session के बदले |
| GET | `/v1/payment-links/fiat/{id}/direct/kyc` | कोई नहीं (`@Public()`) | payer के verification में आगे क्या चाहिए |
| POST | `/v1/payment-links/fiat/{id}/direct/kyc/details` | कोई नहीं (`@Public()`) | payer का शहर और phone |
| POST | `/v1/payment-links/fiat/{id}/direct/kyc/phone` | कोई नहीं (`@Public()`) | payer के phone पर भेजा गया code |
| GET | `/v1/payment-links/fiat/{id}/direct/accounts` | कोई नहीं (`@Public()`) | payer के saved bank accounts, सिर्फ़ एक hint |
| POST | `/v1/payment-links/fiat/{id}/direct/orders` | कोई नहीं (`@Public()`) | एक verified seller के ज़रिए ठीक उसी राशि का भुगतान |
| GET | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}` | कोई नहीं (`@Public()`) | उनमें से एक भुगतान: किसे transfer करना है, और कब तक |
| POST | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}/paid` | कोई नहीं (`@Public()`) | payer ने transfer कर दिया: charge `processing` में |
| POST | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}/cancel` | कोई नहीं (`@Public()`) | ऐसा भुगतान cancel करना जो payer ने अभी नहीं किया |
| POST | `/v1/onramp/p2p/webhooks` | कोई नहीं (`@Public()`, signed) | marketplace के order updates |
| GET | `/v1/offramp/p2p/market` | `offramp:read` | मुद्राएँ, भुगतान के तरीके, बिक्री का price और minimum (USD में), chains और वह token जिससे form शुरू होता है (shared public key इसे पढ़ सकती है) |
| GET | `/v1/offramp/p2p/tokens` | `offramp:read` | वही token सूचियाँ, बिक्री के लिए (shared public key इसे पढ़ सकती है) |
| POST | `/v1/offramp/p2p/quotes` | `offramp:write` | बिक्री का firm quote, fees और swap सहित; integrator ids चाहिए |
| GET | `/v1/offramp/p2p/sessions` | `offramp:read` | key के network पर consumer की बिक्रियाँ |
| POST | `/v1/offramp/p2p/sessions` | `offramp:write` | बिक्री दर्ज करें और उसका `widgetUrl` लौटाएँ |
| GET | `/v1/offramp/p2p/sessions/{id}` | `offramp:read` | उनमें से एक |

- **order एक chain और token को उसके address से बताता है।** `chainId` market के `networks` में से एक है और `token` `GET .../tokens?chainId=` से मिला contract address (zero address chain का अपना coin है; एक chain पर symbol दोहराया जा सकता है, address नहीं)। खरीद का `amount` स्थानीय मुद्रा है, अधिकतम दो decimals; बिक्री का token है, उसके decimals तक।
- **prices USD stablecoins में हैं।** किसी मुद्रा का `price` प्रति USD stablecoin स्थानीय मुद्रा है, और हर token के साथ `priceUsd` आता है: marketplace वाला, या ऐसे USD stablecoin के लिए 1 जिसका price नहीं है। `estimatedAmountOut` दोनों से होकर बनता है, और बिना USD price वाले token के लिए null है। बिक्री का minimum USD में है और यहाँ सिर्फ़ तब जाँचा जाता है जब token का price हो; बाकी widget किसी भी हलचल से पहले जाँचता है।
- **बेचना वही flow उल्टी दिशा में है।** `/v1/offramp/p2p` पर व्यक्ति एक token बेचता है और बदले में स्थानीय मुद्रा पाता है, जिसे P2P buyer चुने गए तरीके से देता है। तब `address` वह account है जहाँ से token भेजा जाता है, और `estimatedAmountOut` market price पर स्थानीय मुद्रा। बिक्री के widget में `address` नहीं होता: उसके साथ widget wallet को connected मान लेता और transfer sign करने के लिए कुछ नहीं होता, इसलिए seller वहीं token वाला wallet connect करता है। हर prefix सिर्फ़ अपनी side की list और read करता है (हर session पर `side`); दूसरी side का session एक मौजूद न होने वाले session का 404 है।
- **key का network marketplace चुनता है।** `prod` key mainnet पर trade करती है; `dev` key sandbox में, जिसकी अकेली chain Arbitrum Sepolia है और अकेला token उसका test USDT, और जहाँ order सिर्फ़ El Dorado की development app पर किसी market maker ad के सामने पूरा होता है।
- **recipient तय है।** widget URL में `address` होता है, जिसे widget connected wallet मानता है और buyer बदल नहीं सकता; इसके बिना buyer कोई भी wallet connect कर देता और token वहीं पहुँचता। यह parameter El Dorado के documentation में नहीं है (2026-11-05 को widget के code से पढ़ा गया): अगर यह काम करना बंद कर दे, तो sessions खोलना बंद करें।
- **widget को tab या window में खोलें, iframe में नहीं।** इसका अपना sign-in, camera वाला identity check और भुगतान का ऐसा step है जो popup से ज़्यादा चल सकता है।
- **integrator ids वैकल्पिक हैं, firm quote को छोड़कर।** `ELDORADO_CLIENT_ID` और `ELDORADO_REFERRAL_ID` वे हैं जो El Dorado किसी integrator को देता है (api@eldorado.io)। इनके बिना market और sessions काम करते हैं और widget भुगतान से पहले quote करता है; इनके साथ `POST /v1/onramp/p2p/quotes` और `POST /v1/offramp/p2p/quotes` जवाब देते हैं, और हर session के widget में ids होते हैं, जो order को Cosmos Pay से जोड़ते हैं।
- **बिना खाते वाले wallets भी खरीदते और बेचते हैं।** साझा public key quote ले सकती है, session खोल सकती है और उसी एक session को उसके `publicToken` के साथ `X-Record-Token` में भेजकर फिर पढ़ सकती है; वह कभी sessions की सूची नहीं देखती, क्योंकि हर anonymous wallet वही एक consumer है। सेट होने पर उसके quotes और sessions `ELDORADO_REFERRAL_ID` की जगह `ELDORADO_PUBLIC_REFERRAL_ID` लेकर जाते हैं: El Dorado integrator का commission हर referral id के हिसाब से तय करता है, इसलिए सबसे ऊँची दर वाली id माँगें, ताकि anonymous उपयोग सबसे ज़्यादा चुकाए, जैसे swaps में।
- **क्या cache होता है।** market (मुद्राएँ, prices और chain सूची) हर network पर एक मिनट (`ELDORADO_MARKET_TTL_MS`); हर chain की token सूची एक घंटा (`ELDORADO_TOKENS_TTL_MS`; Ethereum की लगभग 1.2 MB है)। बिना price, minimum या भुगतान तरीके वाली मुद्रा बाहर रहती है, और वह chain भी जिसकी token सूची fail हो या खाली आए: यह log होता है और अगली बार फिर माँगा जाता है, और market सिर्फ़ तब 502 है जब chain सूची या हर token सूची fail हो।

### QR से charge करना (payment requests)

Seller स्थानीय मुद्रा की एक राशि QR से charge करता है, और payer उसे उसी marketplace के ज़रिए किसी स्थानीय तरीके से चुकाता है: token marketplace से सीधे seller के अपने address पर जाता है, और Cosmos Pay उसे कभी नहीं रखता। `POST /v1/onramp/p2p/payment-requests` शर्तों को live market के सामने ठीक वैसे ही जाँचता है जैसे किसी खरीद को (मुद्रा, राशि और उसका minimum, chain और token; भुगतान का तरीका payer बाद में चुनता है) और `url` लौटाता है, यानी payer का page (`PAYMENT_LINK_CHECKOUT_URL/fiat/<id>`), और `qr`, उसका एक PNG। Page charge को `GET /v1/payment-links/fiat/{id}` से पढ़ता है और, जब payer कोई तरीका चुन ले, तो `POST /v1/payment-links/fiat/{id}/sessions` ठीक उसी राशि की एक खरीद खोलता है, जो seller को delivered होती है, और उसका `widgetUrl` लौटाता है।

- **payer के routes कोई API key नहीं लेते।** वे `/v1/payment-links/fiat/` के तहत हैं, इसलिए gateway का वही keyless route उन्हें serve करता है जो पहले से `/v1/payment-links/*` serve करता है, और `fiat/` segment उन्हें payment links के अपने `{id}` routes से अलग रखता है। id (एक `cuid()`) ही capability है: जवाब में राशि, description, token, इसी समय के market price पर एक अनुमान और भुगतान के तरीके होते हैं, कभी seller का account या address, record token, sessions या transactions नहीं। Reads का budget हर client address के लिए 60 प्रति मिनट है (`payment-links-fiat:read`) और भुगतान शुरू करने का 10 (`payment-links-fiat:session`); दोनों `Cache-Control: no-store` के साथ जवाब देते हैं।
- **खरीद seller की है।** यह request के consumer का एक BUY session है, जो उसके `GET /v1/onramp/p2p/sessions` में `paymentRequestId` के साथ दिखता है, और उसके widget में उसी consumer की referral id होती है: साझा public key से बनी request `ELDORADO_PUBLIC_REFERRAL_ID` (सेट होने पर) लेकर जाती है, जैसे उस key के अपने sessions। एक payer एक से ज़्यादा खरीद शुरू कर सकता है; हर एक session है, और जो पहले पूरी होती है वही request का भुगतान करती है।
- **paid का मतलब है कि marketplace ने ऐसा कहा।** On-chain कुछ नहीं पढ़ा जाता: request `paid` तभी होती है जब marketplace का signed webhook उसके किसी session को `BUY` के रूप में `COMPLETED` बताए, जो request के address, chain और token पर delivered हो (बड़े-छोटे अक्षरों का फ़र्क किए बिना), उसकी मुद्रा में चुकाया गया हो, और कम से कम उसकी राशि के लिए हो (widget buyer को मुद्रा और राशि बदलने देता है, और किसी दूसरी मुद्रा में या उससे छोटा भुगतान यह charge नहीं है)। `paidAt`, `paidAmount` (delivered token) और `paidTxHash` ऐसी पहली completion दर्ज करते हैं; बाद वाली कुछ नहीं बदलतीं। `expiresAt` के बाद की खुली request `expired` पढ़ी जाती है (कभी store नहीं होती), और expired या cancelled request भी `paid` हो जाती है जब पहले से चल रही कोई खरीद पूरी हो: पैसा पहुँच गया। जब तक webhook register नहीं होता, कोई भी चीज़ request को paid mark नहीं करती, इसलिए wallet को अपना balance भी देखते रहना चाहिए।
- **Webhook।** `POST /v1/onramp/p2p/webhooks` `@Public()` है और fiat partner वाले की तरह OpenAPI contract से बाहर रखा गया है। एक delivery तभी स्वीकार होती है जब `x-webhook-hash` raw body का `sha256` हो (lowercase hex) और `x-webhook-signature` उस hex पर किसी एक network के JWKS की key से बना base64 RSA-SHA256 signature हो (`ELDORADO_WEBHOOK_JWKS_URL_MAINNET` / `ELDORADO_WEBHOOK_JWKS_URL_TESTNET`, default रूप से marketplace के अपने); जो key उसे verify करती है वही तय करती है कि वह किस network के sessions बदल सकती है। बाकी सब `401 webhook_signature_invalid` है, और जो key set पढ़ा न जा सके वह `503` है, ताकि marketplace delivery फिर से भेजे। Keys memory में रखी जाती हैं और जब कोई delivery verify नहीं होती तो हर network पर अधिकतम एक मिनट में एक बार फिर पढ़ी जाती हैं। जो verified delivery किसी session का नाम नहीं लेती, वह log होती है और उसे `200` जवाब मिलता है। हर write conditional है: session को `COMPLETED` एक बार मिल जाए तो वह उसे बनाए रखता है, और request एक ही बार paid होती है। Sessions marketplace का आख़िरी order status `status` के रूप में लौटाते हैं।
- **Operator के steps।** Marketplace webhook को हर Client ID के लिए register करता है, उसी address पर email से जो integrator ids देता है: उसे Client ID और URL `https://api.cosmospay.lat/cosmos-api/v1/onramp/p2p/webhooks` भेजें (gateway का public prefix, फिर `/v1/onramp/p2p/webhooks`)। Gateway को ठीक `POST /v1/onramp/p2p/webhooks` के लिए एक keyless route चाहिए जो body को बिना बदले आगे भेजे; payer के routes को कुछ नया नहीं चाहिए।
- **इस version में नहीं:** request के paid होने पर बाहर जाने वाला webhook event, requests का dashboard view, और दोबारा इस्तेमाल होने वाले QR जिनमें payer राशि खुद टाइप करता है।

### payer के page से charge चुकाना (direct)

ARS charge के लिए payer उसी marketplace से उसकी window के बिना भुगतान कर सकता है: वह एक बार verify होता है और charge के अपने page पर उसे बताया जाता है कि ठीक राशि किसे transfer करनी है, जबकि यह service उसके लिए marketplace का API चलाती है (`/v1/payment-links/fiat/{id}/direct/*`)। marketplace ही counterparty रहता है (payer उसका client है और वही उसकी identity check करता है), और token अब भी सीधे seller के address पर जाता है। seller और payer के views में `p2pDirect` बताता है कि कोई charge यह देता है या नहीं: charge ARS में है, `p2p` उसके `methods` में है, और deployment `ELDORADO_CLIENT_ID`, `ELDORADO_API_REFERRAL_ID` (source type API वाली referral id) और `P2P_DIRECT_SESSION_SECRET` सेट करता है। `methods` नहीं बदलता: `p2p` का मतलब अब भी marketplace है, और page इस flag से direct flow या window चुनता है।

- **कदम।** `login` payer को email पर एक code भेजता है (Spanish, English और Portuguese में से उस भाषा में जिसे `Accept-Language` पसंद करता है) और `login/verify` उसे एक `session` से बदलता है। फिर `kyc` बताता है कि आगे क्या पूछना है: `details` (शहर और phone), `phone` (SMS से भेजा गया code), `document` (`documentUrl` पर ID document की जाँच), `review`, `rejected` या `ready`। `accounts` payer के अपने नाम वाले saved accounts दिखाता है (एक hint, number कभी नहीं), `orders` उनमें से किसी एक से या नए `account` से ठीक राशि का भुगतान खोलता है (उसके CVU/CBU और CUIT/CUIL के check digits जाँचे जाते हैं), और page order को poll करता है: `matching`, फिर `payTo` और `dueAt` के साथ `pay`। payer transfer करने के बाद उसे `paid` mark करता है, या पहले ही cancel कर देता है।
- **session।** marketplace का sign-in token कभी इस service से साफ़ रूप में बाहर नहीं जाता और कभी store नहीं होता: `session` वही token है, जो `P2P_DIRECT_SESSION_SECRET` से derive की गई key के तहत AES-256-GCM से seal है, charge और उसके network से बँधा है, और token के साथ या दो घंटे बाद, जो पहले हो, expire हो जाता है। sign-in के बाद हर route इसे `X-Payer-Session` में लेता है; गायब, बदला हुआ, expired या किसी और का session `401 session_expired` है। secret बदलने से सभी payers sign out हो जाते हैं।
- **id जो खोलता है वह सीमित रहता है।** एक order हमेशा charge का token charge के address पर उसकी राशि के लिए deliver करता है, और `externalReferenceId` में charge का नाम लेता है; किसी charge के ज़रिए पढ़ा, paid mark किया या cancel किया गया order वहाँ उसी charge का नाम ले, वरना वह न मौजूद order का 404 है। कुछ शुरू करने के लिए (sign-in, verification, accounts, एक order) `p2pDirect` वाला खुला charge चाहिए; पहले से चल रहा order charge के expire या paid होने के बाद भी देखा, paid mark और cancel किया जा सकता है, ताकि payer जो शुरू किया वह पूरा कर सके।
- **charge का status।** किसी order को paid mark करने से खुला charge उसी order की वजह से `processing` में चला जाता है। फिर marketplace का webhook तय करता है: `COMPLETED` उसे paid करता है (window वाली खरीद जैसी ही जाँचें), `CANCELLED` उसे फिर खोल देता है (सिर्फ़ तब जब वही order उसे `processing` में लाया हो; इस बीच आया bank transfer उसे ले लेता है), और `DISPUTED` उसे `processing` में छोड़ता है। पहला पूरा हुआ भुगतान जीतता है, bank transfer का भी। Payer के page से order का read जो उसे `COMPLETED` या `CANCELLED` पाता है, उसी तरह, उन्हीं checks के साथ लागू होता है, इसलिए खोई हुई delivery charge को इंतज़ार में नहीं छोड़ती। अगर order के due time के एक दिन बाद तक (`P2P_DIRECT_PROCESSING_GRACE_MS`) इनमें से कुछ नहीं होता, तो charge फिर से open हो जाता है (`P2pDirectProcessingSweepService`, `OBSERVER_ENABLED` के साथ हर पाँच मिनट): बिना transfer किए paid mark करने वाला payer अब उसे freeze नहीं करता, और बाद में आया completion फिर भी उसे चुका देता है।
- **क्या रखा जाता है।** payer के बारे में कुछ नहीं: न email, न नाम, न account, न document, न token, किसी row या log में (marketplace का इनकार उसके key names और error code से log होता है)। order seller के BUY session के रूप में दर्ज होता है, उस order id के साथ जिससे webhook उसे ढूँढता है और charge के page को उसका `widgetUrl` बनाकर।
- **errors और budgets।** charge इस तरह न चुकाया जा सके तो `400 method_unavailable`, खुला न हो तो `409 request_closed`, `400 invalid_email`, `400 invalid_code`, `400 invalid_phone`, `400 invalid_cbu`, `400 invalid_document`, `400 invalid_bank`, `400 invalid_account`, `409 kyc_required`, `409 too_many_orders` (marketplace एक payer को दो चालू भुगतान देता है), `409 order_not_payable`, `409 order_not_cancellable`, अभी कोई न ले सके तो `503 no_sellers` और marketplace तक न पहुँचा जा सके तो `503 p2p_unavailable`; कोई भी और इनकार एक neutral `400 rejected` है। हर client address पर: प्रति मिनट 5 sign-ins (`payment-links-fiat:direct-login`), 10 code checks (`payment-links-fiat:direct-verify`), 30 reads (`payment-links-fiat:direct-read`) और 30 changes (`payment-links-fiat:direct-write`)। इसके ऊपर, sign-in codes का budget हर email address पर (प्रति घंटा 5, `payment-links-fiat:direct-login-email`, address के HMAC के तहत गिना जाता है, case और `+tag` को अनदेखा करके) और हर charge पर (हर दस मिनट में 20, `payment-links-fiat:direct-login-request`) है, सभी clients मिलाकर: किसी को भी पार करने पर `Retry-After` के साथ `429 rate_limited`। हर जवाब `Cache-Control: no-store` है।
- **operator के कदम।** marketplace से source type API वाली referral id माँगें (widget वाली WIDGET type की है) और उसे `ELDORADO_API_REFERRAL_ID` में सेट करें, और `P2P_DIRECT_SESSION_SECRET` सेट करें (`openssl rand -base64 32`)। routes `/v1/payment-links/*` के gateway के बिना-key वाले route के नीचे हैं, जिसके CORS plugin को `X-Payer-Session` header allow करना होगा।

## Bank transfer से चुकाए गए charges

> **एक native plugin.** इस section में सब कुछ `koywe` plugin है
> (`src/native-plugins/koywe/`), जो केवल तब serve होता है जब `PLUGINS_ENABLED` में `koywe` और
> `eldorado` दोनों हों (`eldorado` के बिना, जो payment requests का मालिक है, यह boot नहीं
> होता). इसके routes, errors और published contract provider को "bank transfer partner"
> कहते हैं; केवल इसके variables और slug में उसका नाम है.

Argentina में payer एक QR charge को pesos में bank transfer से, अपने ही नाम के account से, चुकाता है, और seller को charge का token अपने ही address पर मिलता है. हर seller पहले एक bank transfer account खोलता है: partner पर Cosmos Pay के organization के तहत उसका अपना merchant, जिसे partner का KYB partner द्वारा hosted form पर verify करता है, seller के नाम पर ARS CVU और alias के साथ. उसके बाद charge `methods` में `p2p` से पहले `transfer` offer करता है, जब वह ARS में हो, `KOYWE_MIN_ARS` और `KOYWE_MAX_ARS` के बीच हो, ऐसे token पर हो जिसे partner deliver करता है (Ethereum, Polygon और Base पर USDC और USDT, BNB Chain पर USDT; testnet पर P2P sandbox की हर pair, sandbox पर converted) और उसके owner का account approved हो.

| Method | Path | Scope | काम |
| ------ | ---- | ----- | --- |
| GET | `/v1/onramp/transfer/account` | `onramp:read` | Seller का account: status, verification link, alias और CVU |
| POST | `/v1/onramp/transfer/account` | `onramp:write` | इसे खोलना (person या company, CUIT/CUIL के साथ) और KYB शुरू करना |
| POST | `/v1/payment-links/fiat/{id}/transfers` | कोई नहीं (`@Public()`) | Payer CUIT/CUIL या DNI देता है और amount, alias और CVU पाता है |
| POST | `/v1/onramp/transfer/webhooks` | कोई नहीं (`@Public()`, signed) | Partner के deposits, conversion orders और KYB results |

- **पैसा seller का है, seller के नाम पर.** Deposit seller के अपने merchant balance में आता है; Cosmos Pay पूरा deposit partner के ज़रिए charge के token में convert करता है (एक quote और एक ONRAMP order जिसका `externalId` transfer id है) और partner उसे charge के `address` पर भेजता है. Deposit से order complete होने तक charge `processing` पढ़ता है, फिर `paidMethod: "transfer"` के साथ `paid`; `processing` charge कभी expired नहीं पढ़ता और cancel नहीं हो सकता. `KOYWE_POOLED_ENABLED=true` के साथ Cosmos Pay का अपना merchant (`KOYWE_MERCHANT_ID` / `KOYWE_SANDBOX_MERCHANT_ID`) बिना approved account वाले sellers के charges लेता है, shared public key वाले भी, और उन minutes के लिए पैसा Cosmos Pay के account से गुज़रता है. Default रूप से बंद.
- **Payer का document deposit की पहचान करता है और कभी रखा नहीं जाता.** Transfer route CUIT/CUIL (check digit verified) या DNI लेता है और केवल उसके DNI हिस्से का `KOYWE_DOCUMENT_PEPPER` के तहत HMAC-SHA256 और तीन अंक रखता है; pepper के बिना कोई transfer offer नहीं होता. वही document वही transfer वापस पाता है, नया हो या नहीं, जवाब `200` ही होता है, इसलिए route कभी नहीं बताता कि किसी document ने उस charge को चुकाने के लिए पहले पूछा था या नहीं. एक merchant पर एक payer का हर open transfer अलग amount माँगता है: उसी amount का दूसरा charge कुछ centavos ज़्यादा माँगता है, और जवाब का `amount` ही transfer करना है.
- **Matching.** Deposit उसी merchant पर उसी document के उस open transfer को चुकाता है जो ठीक उसका amount माँगता है; बड़ा deposit तभी चुकाता है जब उस payer का वहाँ एक ही open transfer हो (और पूरा convert होता है). जो deposit किसी से match नहीं होता (दूसरा document, कम amount, कई candidates के साथ बड़ा) `bank_income_event` में `unmatched` रखा जाता है और error के रूप में log होता है: ops उसे हाथ से refund करता है. Transfer अपने घंटे के बाद 24 घंटे तक match होता रहता है.
- **Webhook.** `POST /v1/onramp/transfer/webhooks` `@Public()` है और OpenAPI contract से बाहर है. Delivery तभी स्वीकार होती है जब `Koywe-Signature` raw body का `KOYWE_WEBHOOK_SECRET` या `KOYWE_SANDBOX_WEBHOOK_SECRET` के तहत lowercase hex HMAC-SHA256 हो, constant time में compare किया गया; जो secret verify करता है वही network तय करता है. बाकी सब `401 webhook_signature_invalid` है. कुछ भी apply करने से पहले हर envelope id रखा जाता है (redelivery कुछ नहीं बदलती), जवाब तुरंत जाता है और partner calls उसके बाद चलते हैं; केवल उसे store न कर पाने पर `5xx` जवाब जाता है, ताकि partner फिर भेजे.
- **अटके conversions.** Partner की approval policy को API user के लिए हर merchant पर merchants बनाना, KYB trigger करना, virtual accounts, CRYPTO accounts और ONRAMP orders बनाना allow करना चाहिए. Policy द्वारा रोका गया order या account transfer को reason के साथ `converting` में रखता है, error के रूप में logged. एक sweep (हर minute, `OBSERVER_ENABLED` के साथ) बिना order वाले conversions फिर से try करता है (एक minute से, दोगुना होते हुए, अधिकतम एक घंटा), दस minute बाद अधूरे orders और हर दस minute pending KYB फिर से पढ़ता है. Failed order charge को merchant balance में pesos के साथ `processing` में छोड़ता है: ops.
- **Operator steps.** हर environment के लिए एक बार webhook register करें `npm run bank-transfer:webhook -- register --network testnet` (और `public`) से; यह उस environment के webhook secret से sign करता है, और `list` और `ping --id <id>` उसे check करते हैं. Gateway को ठीक `POST /v1/onramp/transfer/webhooks` के लिए keyless route चाहिए जो body को बिना बदले आगे भेजे; `/v1/payment-links/*` पहले से keyless है. Sandbox पर `npm run bank-transfer:simulate -- --merchant <id> --amount 6000 --document 20123456786` शुरू से अंत तक एक deposit चलाता है. Scripts कोई secret print नहीं करते.
## Latin America में local payments

> **एक native plugin.** इस section की हर चीज़ `manteca` plugin है
> (`src/native-plugins/manteca/`), जो तभी serve होता है जब `PLUGINS_ENABLED` में `manteca` हो।
> इसके routes, इसके errors और published contract provider को "regional payments partner" कहते हैं;
> सिर्फ़ इसके variables और इसके slug में उसका नाम है।

Regional payments partner पूरे Latin America में local money चलाता है: local money और stablecoins के बीच ramps, local QR payments (QR 3.0, PIX, Yape, Bre-B और दूसरे) और virtual accounts। इनमें से हर एक को पहले verified account holder चाहिए, इसलिए यह release वही step serve करती है: व्यक्ति partner के यहाँ register होता है, partner KYC चलाता है (उसका end-user model), और partner का webhook हर task के आगे बढ़ने पर बताता है। उसी verification पर यह ramps serve करती है: purchases (local money अंदर, USDC या USDT व्यक्ति के अपने address पर बाहर) और sales (stablecoin अंदर, local money व्यक्ति के अपने account में बाहर)। यह व्यक्ति के stablecoin से merchants के local QR codes और payment keys का भुगतान भी करती है। और यह local money में व्यक्ति के अपने bank accounts खोलती है, जिनमें कोई भी भुगतान कर सकता है।

| Method | Path | Scope | उद्देश्य |
| ------ | ---- | ----- | -------- |
| GET | `/v1/local-payments/verification` | `onramp:read` | Verification कहाँ है: status, tasks, क्या बाकी है |
| POST | `/v1/local-payments/verification` | `onramp:write` | इसे शुरू करें: country, tax id, email और, चाहें तो, personal data |
| POST | `/v1/local-payments/verification/documents` | `onramp:write` | Identity document की एक side upload करने का one-time link |
| GET | `/v1/local-payments/ramps/quote` | `onramp:read` | किसी order की मौजूदा price और उसकी दूसरी side (indicative) |
| POST | `/v1/local-payments/ramps` | `onramp:write` | Purchase या sale खोलें (`Idempotency-Key` माना जाता है); `active` verification चाहिए |
| GET | `/v1/local-payments/ramps` | `onramp:read` | Key के network पर caller के ramps, सबसे नया पहले |
| GET | `/v1/local-payments/ramps/{id}` | `onramp:read` | एक ramp, खुला रहने तक partner से refresh होता है |
| POST | `/v1/local-payments/qr-payments/preview` | `offramp:write` | किसी merchant का QR या payment key decode और price करें (partner का lock) |
| POST | `/v1/local-payments/qr-payments/{id}/pay` | `offramp:write` | एक preview का भुगतान करें, एक बार |
| GET | `/v1/local-payments/qr-payments` | `offramp:read` | Key के network पर caller के QR payments, सबसे नया पहले |
| GET | `/v1/local-payments/qr-payments/{id}` | `offramp:read` | एक QR payment, चलते रहने तक partner से refresh होता है |
| POST | `/v1/local-payments/accounts` | `onramp:write` | किसी currency में व्यक्ति का अपना bank account खोलें, या मौजूदा लौटाएँ |
| GET | `/v1/local-payments/accounts` | `onramp:read` | Key के network पर caller के local accounts |
| GET | `/v1/local-payments/accounts/{id}` | `onramp:read` | एक local account, `pending` रहने तक partner से refresh होता है |
| GET | `/v1/local-payments/accounts/{id}/transfers` | `onramp:read` | उसमें आने और जाने वाला पैसा, सबसे नया पहले |
| POST | `/v1/local-payments/webhooks` | कोई नहीं (`@Public()`, signed) | Partner के users के status और onboarding बदलाव |

- **हर account और network पर एक व्यक्ति।** Production key partner के production में verify करती है, sandbox key उसके sandbox में। Shared public key `403 account_required` से refuse होती है: हर anonymous wallet वही एक consumer है। किसी दूसरे account में पहले से verified tax id या email `409 identity_in_use` है; जिस व्यक्ति को partner verify नहीं कर सकता वह `400 identity_refused` है, कारण बताए बिना।
- **क्या रखा जाता है।** Partner का user number, status, हर published task, country और tax id के आखिरी तीन अंक (`local_payments_verification`)। Tax id, email, personal data और document partner के पास जाते हैं और कहीं नहीं: document सीधे partner के one-time link (90 seconds) पर upload होता है, कभी इस service से होकर नहीं, और partner का error text कभी log या relay नहीं होता।
- **Ramps.** हर ramp एक operation है जिसे partner शुरू से अंत तक चलाता है: वह `deposit` पर पैसे का इंतज़ार करता है (purchase में local money किसी bank account, alias या payment code पर; sale में stablecoin व्यक्ति के अपने deposit address पर `network` पर), order करता है और payout करता है। Purchase USDC या USDT को Stellar, Solana, Ethereum, Polygon, Base, Arbitrum, BNB Chain या Tron पर (हर network पर सिर्फ़ वही stablecoins जो partner उसके लिए list करता है) माँगे गए `address` पर देता है; sale ARS, BRL, MXN, CLP, PEN या COP व्यक्ति के अपने account में देता है, जिसके सिर्फ़ आखिरी चार characters रखे जाते हैं। Sale अभी Stellar पर fund नहीं हो सकता, जब तक partner यह confirm न करे कि वहाँ deposit को कैसे पहचाना जाता है। Statuses: `creating`, `awaiting_deposit`, `processing`, `completed`, `cancelled`, जो partner के `SYNTHETIC_STATUS_UPDATE` और reads से बदलते हैं (खुला रहने तक ज़्यादा से ज़्यादा हर 15 seconds)। Ramp का id partner के यहाँ operation का `externalId` है, इसलिए बिना जवाब वाली creation उसी से फिर मिलती है; वही `Idempotency-Key` उन्हीं terms के साथ वही ramp देती है, और दूसरे terms के साथ `409 idempotency_conflict`। Quotes indicative हैं: order चलते समय फिर से price होता है।
- **QR payments.** किसी merchant का QR या payment key (QR 3.0, PIX, Bre-B, Yape और Plin, Paraguay और Bolivia के QR) पहले preview होता है: partner उसे decode करता है और उसकी price lock करता है, और payer `expiresAt` तक merchant का नाम, merchant को क्या मिलता है और USDC या USDT में उसकी कीमत देखता है। जिस QR की अपनी कोई amount नहीं है वह `amount` भेजे जाने तक `422 amount_required` है; जिसका partner भुगतान नहीं कर सकता वह `400 payment_destination_invalid` है। Preview का भुगतान partner का एक operation चलाता है, एक बार (दूसरी call उसे जैसा है वैसा लौटाती है; lock के बाद `409 payment_lock_expired`)। Partner व्यक्ति के balance से stablecoin debit करता है; जहाँ उसकी company setting payment को deposit का इंतज़ार कराती है, payment `awaiting_deposit` में रहता है जिसमें चुने गए network पर व्यक्ति का अपना deposit address होता है, और wallet stablecoin वहाँ भेजता है, इसलिए पैसा उस पल तक wallet में रहता है। Destination का सिर्फ़ SHA-256 रखा जाता है (key कोई phone, email या tax id हो सकती है), और merchant के tax id के तीन अंक। `PAYMENT_REFUND` `refundedAmount` में जुड़ता है; पूरा refund `cancelled` है।
- **Local accounts.** एक verified व्यक्ति local money में अपना bank account खोलता है: एक CVU (ARS, Argentina), एक PIX key (BRL, Brazil), एक CLABE (MXN, Mexico) या एक Bre-B key (COP, Colombia)। कोई भी किसी bank या payment app से उसमें भुगतान कर सकता है। Partner इसे पहले से verified व्यक्ति के लिए खोलता है (हर व्यक्ति और currency के लिए एक; दोबारा माँगने पर मौजूदा account लौटता है, और `failed` वाला उसी id से फिर खोला जाता है)। Bank के register करने तक यह `pending` रहता है, और `active` होने पर इसके `details` (number, alias, और Brazil में एक static PIX code) दिखते हैं। जो account व्यक्ति ने इस Cosmos Pay account के बाहर खोला है वह `409 local_account_exists` है। Partner का `VIRTUAL_ACCOUNT_STATUS_UPDATE` account को सिर्फ़ आगे ले जाता है (event में समय नहीं होता), `VIRTUAL_ACCOUNT_TRANSFER_STATUS` हर transfer को उस account पर दर्ज करता है जिसे उसने move किया, और `VIRTUAL_ACCOUNT_TRANSFER_REVERTED` सिर्फ़ `filledAmount` घटाता है (कुछ न बचे तो `cancelled`)। Transfer की सिर्फ़ amounts, status और दूसरी तरफ़ के account के आख़िरी चार अक्षर रखे जाते हैं: न नाम, न tax id। Local money को stablecoin में बदलना अभी उपलब्ध नहीं है: यह partner के जवाब पर निर्भर है कि account का balance किसी purchase में कैसे इस्तेमाल होता है।
- **बीच में रुकी creation खोती नहीं।** Row का id partner के यहाँ व्यक्ति का `externalId` है। जब partner किसी creation का जवाब नहीं देता, row रखी जाती है और अगली कोशिश उस व्यक्ति को अपना लेती है जिसे partner ने शायद बना दिया हो; refusal row हटा देता है ताकि caller फिर कोशिश कर सके।
- **Webhook.** `POST /v1/local-payments/webhooks` `@Public()` है और OpenAPI contract से बाहर है। Delivery तभी accept होती है जब `md-webhook-signature`, `MANTECA_WEBHOOK_SECRET` या `MANTECA_SANDBOX_WEBHOOK_SECRET` के तहत, body या उसके key-sorted serialization का hex HMAC-SHA256 हो (partner दोनों document करता है); जो secret verify करे वही network तय करता है। बाकी सब `401 webhook_signature_invalid` है, जिसे partner retry नहीं करता। Envelope में id नहीं होता, इसलिए हर delivery apply होने से पहले अपनी body के SHA-256 से store होती है, और retry एक बार ही apply होता है। पुरानी report कभी नई state को overwrite नहीं करती (partner का `updatedAt`), और user का सिर्फ़ हिस्सा लाने वाला event बाकी कभी नहीं मिटाता। Reads partner से ज़्यादा से ज़्यादा हर 30 seconds में refresh होते हैं और partner न मिलने पर आखिरी ज्ञात state serve करते हैं।
- **Operator steps.** `MANTECA_SANDBOX_API_KEY` और `MANTECA_SANDBOX_WEBHOOK_SECRET` (और production जोड़ी) set करें, `manteca` को `PLUGINS_ENABLED` में जोड़ें, और `<gateway>/v1/local-payments/webhooks` को उस environment के secret के साथ partner के यहाँ register करें (उसका `PATCH /crypto/v2/company`, `notificationInfo`)। Gateway को ठीक `POST /v1/local-payments/webhooks` के लिए एक keyless route चाहिए जो body बिना बदले आगे भेजे; वह सिर्फ़ partner के चार webhook addresses (`18.229.68.94`, `15.229.180.233`, `177.71.146.43`, `18.230.111.80`) को आने दे सकता है।

## Plugins — एक slug के तहत extensions

दूसरी टीमें अपनी technology को इस service में एक **plugin** के रूप में जोड़ती हैं:
`plugins/` में एक folder, जो `/v1/plugins/<slug>/…` पर serve होता है और किसी tenant के
customers, products और payment intents के साथ काम करता है — core को कभी सीधे छुए बिना।
लक्ष्य यह है कि plugin गलत हो सकता है — bugs वाला, धीमा, लालची — बिना core के उसके साथ
गलत हुए।

### Plugin एक folder है

सभी plugins **एक ही folder** में रहते हैं, repository की root में `plugins/` — वे जो
Cosmos Pay support देता है और वे जो कोई operator install करता है। एक plugin तीन पढ़ने
योग्य files है, और कोई भी तब तक नहीं चलता जब तक उसका slug `PLUGINS_ENABLED` में न हो:

```
plugins/
  README.md
  example/
    plugin.json       what the plugin is, and what it may touch
    index.ts          what it does — plain TypeScript, no build step
    signature.json    who vouches for the two files above
  sub-rosa/           (the same three files)
```

`plugin.json` बताता है कि plugin क्या है और क्या छू सकता है — reviewer और tenant सबसे पहले यही पढ़ते हैं:

```json
{
  "slug": "example",
  "name": "Example: payment notes",
  "version": "1.0.0",
  "description": "Keeps a timeline of notes per payment intent.",
  "author": "Cosmos Pay support",
  "capabilities": ["payment_intents:read"],
  "egress": [],
  "config": { "label": { "type": "string", "description": "Prefix for every note." } }
}
```

`index.ts` code है: सामान्य TypeScript, service शुरू होने पर transpile होता है। इसका एकमात्र import SDK है (`@/plugins/sdk`):

```ts
import { defineHandlers, PluginError, requireString } from '@/plugins/sdk';

export default defineHandlers({
  queries: {
    'get-notes': async (ctx, input) => {
      const id = requireString(input, 'paymentIntentId');
      return { notes: (await ctx.storage.get('notes', id)) ?? [] };
    },
  },
  commands: {
    'add-note': async (ctx, input) => { /* … */ },
  },
  events: {
    PAYMENT_INTENT_SUCCEEDED: async (ctx, event) => { /* … */ },
  },
});
```

दो plugins preinstalled हैं, दोनों तब तक disabled जब तक `PLUGINS_ENABLED` उन्हें list न करे:

| Slug | यह क्या करता है | Capabilities | Egress |
| ---- | --------------- | ------------ | ------ |
| `example` | Reference plugin: हर payment intent के लिए notes की एक timeline। यह एक query, एक command, एक event और एक tenant setting इस्तेमाल करता है। वहीं से शुरू करें | `payment_intents:read` | कोई नहीं |
| `sub-rosa` | Quotes के लिए private requests (Sub Rosa, उसके contributors का, support द्वारा reviewed): एक RFQ को Stellar पर Sub Rosa के `ReceiptOnly` sealed-proposal round से बाँधता है, वह result दर्ज करता है जिसे merchant के client ने verify किया, और उस payment intent को link करता है जो चुने गए provider को भुगतान करता है | `payment_intents:read` | कोई नहीं |

`sub-rosa` ledger नहीं पढ़ सकता, इसलिए जो खुद जाँच सकता है वह जाँचता है: `itemRef` को
RFQ के canonical JSON के SHA-256 के रूप में फिर से निकाला जाता है, round उसके network के
reviewed Sub Rosa contract पर होना चाहिए (code में pinned), result केवल commit deadline के
बाद स्वीकार होता है, और linked payment intent Stellar पर, round के network पर, payable या
paid होना चाहिए और चुने गए provider को भुगतान करना चाहिए। इसके writes compare-and-set हैं,
इसलिए दो concurrent calls दोनों result दर्ज नहीं कर सकतीं। `plugins/sub-rosa/index.ts` में
इसका header comment बताता है कि यह किन बातों पर बिना जाँचे भरोसा करता है।

### एक लिखना

```sh
npm run plugins -- new my-plugin          # plugins/my-plugin/ from a template
npm run plugins -- check my-plugin        # compile, load and validate it
PLUGINS_ENABLED=my-plugin PLUGINS_ALLOW_UNSIGNED=true npm run start:dev
npm run plugins -- sign my-plugin --key support.pem --key-id cosmos-support
```

`check` plugin को compile करता है, हर वह validation चलाता है जो server boot पर चलाता है,
और capabilities, `egress` और settings को वैसे print करता है जैसे loader ने उन्हें parse
किया: review उसी list के सामने करें। `PLUGINS_ALLOW_UNSIGNED=true` local काम के दौरान इसे
बिना signature चलने देता है, और केवल तभी accept होता है जब `NODE_ENV` `development` या
`test` पर set हो और `STELLAR_NETWORK` `public` न हो: unset गिना नहीं जाता, क्योंकि कोई
deployment `NODE_ENV` set किए बिना भी mainnet serve कर सकता है। Folder के साथ pull request
खोलें; review के बाद support उसे sign करता है और वह preinstalled भेजा जाता है।

Reviewer जो पढ़ता है वही चलना चाहिए, इसलिए boot पर, और `check`, `sign` और `install` में,
दो चीज़ें refuse होती हैं: ऐसा `plugin.json` जो एक ही object में कोई key दो बार list करे
(`JSON.parse` आखिरी वाली रखता है, पढ़ने वाला पहली देखता है), और दोनों में से किसी भी file
में कहीं भी कोई bidirectional control या invisible character (Trojan Source); byte-order mark
केवल file के पहले character के रूप में स्वीकार है।

Sign करना कभी plugin का code नहीं चलाता — केवल `check` चलाता है, और CI उसे हर pull
request पर चलाता है — इसलिए कोई pull request अपना code उस machine पर नहीं चलवा सकता
जिस पर support key है। वही sign करें जो review और CI पहले ही पास कर चुके हैं।

### Plugin क्या पहुँच सकता है और क्या नहीं

Plugin के handlers को एक `PluginContext` मिलता है और कुछ नहीं — न Prisma, न Nest provider,
न `process.env`, न socket:

| `ctx.` | पहुँचता है | सीमा |
| ------ | ---------- | ---- |
| `storage` | plugin के अपने records (`plugin_record`), केवल इसी installation के: `get`, `put`, `delete`, `list`, और `compareAndSet`, जो तभी लिखता है जब stored value अब भी वही हो जो plugin ने पढ़ी थी (`null`: केवल तब जब मौजूद न हो), एक ही statement में | प्रति value 16 KiB, प्रति installation 10 000 records |
| `core.customers`, `core.products` | list / get / create / update, core की अपनी services और DTOs के ज़रिए | दी गई capability (`customers:read`, `customers:write`, …); delete है ही नहीं |
| `core.paymentIntents` | list / get, केवल पढ़ना | `payment_intents:read`; sign करने या पैसा हिलाने वाला कुछ नहीं |
| `http` | port 443 पर HTTPS, `egress` के hosts तक | केवल public addresses (webhook के SSRF नियम), socket जाँचे गए address पर pinned, कोई redirect नहीं, 1 MiB responses |
| `installation.config` | tenant की settings; secret वाली केवल इसी call के लिए decrypt | — |

हर invocation के आसपास runtime क्या guarantee करता है:

- **Tenant isolation.** Context को call करने वाले consumer और उसकी installation से बनाया
  जाता है; कोई method consumer या installation id नहीं लेता।
- **Projections, rows नहीं.** Core reads एक fixed projection के रूप में आते हैं — न
  `consumerId`, न `xdr`/`uri`, न provider payloads — copy और frozen।
- **Core का validation लागू रहता है.** Writes उन्हीं DTOs से गुज़रते हैं जिनसे HTTP routes
  validate करते हैं; अज्ञात fields refuse होते हैं।
- **Queries write नहीं कर सकतीं.** एक query `plugins:read` से call हो सकती है, इसलिए उसके
  अंदर हर storage और core write refuse होता है।
- **Budgets.** प्रति invocation 10 s, 200 context calls, 64 KiB input, 256 KiB output।
  समय खत्म होने पर caller को `504 plugin_failed` मिलता है और context revoke हो जाता है,
  ताकि चलता छोड़ा गया काम बाद में write न कर सके।
- **Concurrency.** एक invocation के अधिकतम 4 context calls एक साथ चल सकते हैं; बाकी अपनी
  बारी का इंतज़ार करते हैं, ताकि storage पर `Promise.all` database pool पर कब्ज़ा न कर सके।
  एक process एक साथ अधिकतम 16 invocations चलाता है, और एक consumer अधिकतम 4 actions: किसी
  भी सीमा के पार action `Retry-After: 1` के साथ `429 rate_limited` होता है। Event इसके
  बजाय slot का इंतज़ार करता है, क्योंकि उसे retry करने वाला कोई नहीं होता, लेकिन
  अपने consumer के हिस्से के भीतर: अधिकतम 2 चलते हुए और 200 pending; उसके बाद वह छोड़ दिया
  जाता है और log होता है, ताकि एक tenant की बौछार अपने ही पीछे कतार में रहे। Calls आते ही,
  कुछ भी parse होने से पहले, गिने जाते हैं और उनका size check होता है (प्रति call 512 KiB,
  प्रति invocation 1 MiB इंतज़ार में), और किसी budget के पार जाने वाला पहला call invocation
  को तुरंत खत्म कर देता है। सभी plugins के storage और core calls मिलकर अधिकतम 5 database
  connections इस्तेमाल करते हैं, यानी pool का एक चौथाई।
- **Failures सीमित रहते हैं.** `PluginError` उसके message के साथ `400 plugin_rejected`
  बनता है; बाकी सब `502 plugin_failed`, log होता है और कभी लौटाया नहीं जाता। किसी event
  पर fail होने वाला plugin न उस event के webhook को बिगाड़ता है, न दूसरे plugins को।
- **Isolation.** Plugin का code कभी इस process में नहीं चलता। हर invocation को एक नया
  V8 isolate (`isolated-vm`) मिलता है जिसमें Node का कुछ नहीं — न `process`, न `require`,
  न network, न file system, न timers — 32 MB heap और अपना thread। बाहर निकलने का इसका
  एकमात्र रास्ता एक bridge है जो ऊपर के context method names स्वीकार करता है, आने-जाने
  में JSON copies के साथ; इस process का कोई object कभी उस तक नहीं पहुँचता, इसलिए बचने के
  लिए लिखे गए code को चढ़ने के लिए कुछ नहीं मिलता। Bridge के transfer options बिना
  prototype वाले frozen objects हैं, इसलिए `Object.prototype` में लिखने वाला plugin यह नहीं
  बदल सकता कि कोई जवाब किस तरह पार पहुँचता है। हर invocation plugin को, top level समेत,
  isolate के thread पर compile, load और run करता है: plugin code कभी इस event loop को नहीं
  रोकता। Budget खत्म होने पर isolate dispose हो जाता है, जो plugin को जहाँ भी हो रोक देता
  है — synchronous loop समेत — और memory में रखा कुछ भी अगली call तक नहीं बचता, किसी दूसरे
  tenant की call तक भी नहीं। इसके अलावा ESLint `plugins/**/*.ts` को केवल SDK import करने
  देता है।

### Plugin की ज़िम्मेदारी कौन लेता है

Plugin तभी चलता है जब किसी भरोसेमंद key ने ठीक उसका `plugin.json` और `index.ts`, उसके
slug और version के साथ sign किया हो (`signature.json`)। Code का एक अक्षर या एक capability
बदलें और signature fail होता है — boot रुक जाता है। `plugin.json` की formatting और line
endings बदलाव नहीं गिने जाते।

- **Support द्वारा preinstalled.** Support की public keys code में हैं
  (`PLUGIN_SUPPORT_KEYS`), इसलिए support द्वारा sign किया और `plugins/` में commit किया
  गया plugin किसी भी deployment पर बिना configuration load होता है। `plugins/`
  `.github/CODEOWNERS` में है, और CI जाँचता है कि उसका हर folder signed और valid है।
- **हाथ से install किया गया.** बाकी सब एक registry — कोई भी static HTTPS host — से install
  होता है और support या `PLUGINS_TRUSTED_KEYS` की किसी key से signed होना चाहिए:

```sh
npm run plugins -- install acme@1.0.0 --registry https://plugins.example.com
# then add "acme" to PLUGINS_ENABLED and restart
```

Registry पर भरोसा नहीं किया जाता: `install` कुछ भी लिखने से पहले signature जाँचता है,
और server हर boot पर फिर जाँचता है। यह हर file को stream होते समय size cap के साथ पढ़ता
है, और किसी installed plugin को उससे पुराने version से (कोई registry किसी fix को वापस ले
रही हो) तब तक नहीं बदलता जब तक `--allow-downgrade` न दिया जाए।

### Install करना सहमति है

कोई plugin किसी tenant के लिए तभी चलता है जब वह tenant उसे
`PUT /v1/plugins/{slug}/installation` से install करे, और `grantCapabilities` ठीक
`plugin.json` की list के बराबर भेजे — न subset, न superset (`400 plugin_consent_mismatch`)।
अगर बाद का version ज़्यादा declare करता है, तो installation अपनी पुरानी सहमति रखती है और हर
action `409 plugin_not_installed` लौटाता है जब तक tenant फिर से install न करे
(`installation.pendingCapabilities` अंतर दिखाता है)। Uninstall करने पर उस tenant के लिए
plugin के सभी records delete हो जाते हैं। `secret` चिह्नित settings `PLUGINS_SECRET` से
seal होती हैं और कभी लौटाई नहीं जातीं।

### Plugin routes

| Method | Path | उद्देश्य |
| ------ | ---- | -------- |
| GET | `/v1/plugins` | यह deployment जो plugins serve करता है, caller की installations के साथ |
| GET | `/v1/plugins/{slug}` | एक plugin: capabilities, egress, settings, actions, installation |
| PUT | `/v1/plugins/{slug}/installation` | Install, फिर से सहमति या reconfigure |
| DELETE | `/v1/plugins/{slug}/installation` | Uninstall, plugin के records delete करते हुए |
| POST | `/v1/plugins/{slug}/queries/{action}` | केवल पढ़ने वाला action चलाएँ (`plugins:read`) |
| POST | `/v1/plugins/{slug}/commands/{action}` | Write करने वाला action चलाएँ (`plugins:write`) |

कोई plugin route साझा public API key स्वीकार नहीं करता: plugin एक ही tenant के data पर
काम करता है। दोनों action routes प्रति consumer प्रति मिनट 120 requests का budget साझा
करते हैं, और किसी consumer के अधिकतम 4 actions (process में 16) एक साथ चलते हैं।

### Native plugins: BlindPay और DeFindex

कुछ integrations स्वयं chain नहीं हैं — एक fiat प्रदाता, एक DeFi protocol — और उन्हें
वह चाहिए जो sandbox जानबूझकर नहीं देता: अपनी tables, आने वाले webhooks, पूरे deployment
के credentials। ये **native plugins** हैं: `src/native-plugins/<slug>/` के अंतर्गत सेवा
में compile किए गए Nest modules, जिन्हें sandboxed plugins वाली उसी `PLUGINS_ENABLED`
सूची से चालू किया जाता है।

| Slug | क्या देता है |
| ---- | ------------ |
| `blindpay` | KYC, onramp, offramp, BlindPay webhook, उसके `/v1/admin` routes (`receivers`, `payins`, `payouts`) और admin summary का `fiat` अनुभाग |
| `defindex` | `/v1/defindex` — Stellar पर DeFindex vaults |
| `eldorado` | `/v1/onramp/p2p` और `/v1/offramp/p2p`: El Dorado के P2P marketplace की सूची वाली हर chain पर tokens, स्थानीय मुद्रा से खरीदे और उसके बदले बेचे गए; QR से charges, जिनका भुगतान बिना key वाले `/v1/payment-links/fiat/{id}` से होता है; marketplace का order webhook |
| `koywe` | `/v1/onramp/transfer/account` और keyless `/v1/payment-links/fiat/{id}/transfers`: bank transfer partner पर seller के अपने account में ARS bank transfer से चुकाए गए payment requests, request के token में converted; partner का webhook. `eldorado` चाहिए |
| `manteca` | `/v1/local-payments/verification` और `/v1/local-payments/ramps`: regional payments partner के यहाँ account holder की identity verification, Latin America में local money के बदले USDC और USDT की purchases और sales, और `/v1/local-payments/qr-payments`, stablecoin से भुगतान किए गए merchants के QR, और `/v1/local-payments/accounts`, local money में व्यक्ति के अपने bank accounts; partner का webhook |
| `trustless-work` | `/v1/protected-payments`, बिना key वाले `/v1/protected-payment-links` और `/v1/admin/protected-payments`: Trustless Work (Stellar) पर सुरक्षित भुगतान |

- **सूची में नहीं, तो मौजूद नहीं।** जिस native plugin का नाम `PLUGINS_ENABLED` में नहीं
  है वह कभी instantiate नहीं होता: उसके routes 404 लौटाते हैं, उसके jobs कभी शुरू नहीं
  होते और उसके variables validate नहीं होते। जब उसकी कुंजियाँ सेट हों पर slug नहीं, तो
  boot चेतावनी देता है।
- **Core कभी plugin import नहीं करता।** Lint `src/` में कहीं भी `@/native-plugins/*`
  अस्वीकार करता है, सिवाय `src/native-plugins/native-plugins.module.ts` के, और एक plugin
  को दूसरे को import करने से रोकता है। जहाँ core को plugin का डेटा चाहिए — admin overview
  — वहाँ वह एक extension point (`AdminExtensions`) देता है जिसमें plugin register होता है।
- **न sandboxed, न प्रति tenant।** Native plugin core के अधिकारों वाला reviewed code है;
  वह प्रति tenant install नहीं होता, और उसके routes अपने scopes रखते हैं (`kyc:*`,
  `onramp:*`, `offramp:*`, `liquidity:*`)। कोई sandboxed plugin native slug नहीं ले सकता।
- **OpenAPI contract हर native plugin के routes का दस्तावेज़ रखता है**, चालू हो या नहीं:
  `openapi:generate` सभी को चालू करता है।
- **DeFindex का submit केवल वही relay करता है जो उसके अपने builds ने दिया।**
  Deposit या withdrawal का build जाँचता है कि DeFindex जो envelope लौटाता है वह ठीक
  माँगी गई call है (source `caller`, vault पर एक call, माँगी गई राशियों या shares के
  साथ), और उसे key के consumer और network के लिए `defindex_transaction` में दर्ज करता
  है, जब तक उसकी time bounds बंद न हों (अधिकतम 15 मिनट)। `POST /v1/defindex/submit`
  signed envelope का hash निकालता है और उसे केवल तभी relay करता है जब वह इन rows में
  से एक हो; पहले यह कोई भी signed transaction relay कर देता था। हर transaction एक
  ही बार relay होता है: DeFindex का जवाब सहेजा जाता है और उसके हर बाद के submit को
  वही लौटाया जाता है। कोई भी DeFindex route साझा public key को स्वीकार नहीं करता:
  वॉलेट की Earn स्क्रीन उन्हें signed-in account की अपनी key से call करती है।
- **सुरक्षित भुगतान भी DeFindex के नियम से बँधे हैं**: Trustless Work जो भी envelope
  बनाता है वह दर्ज या sign होने से पहले जाँचा जाता है, और उनके submits केवल उन्हीं rows
  को relay करते हैं (देखें *सुरक्षित भुगतान (Trustless Work)*)। उनके buyer routes native
  plugins का अकेला route group हैं जो कोई API key नहीं लेता।

## अपग्रेड — breaking changes और deploy नोट्स

### ऐसी राशियाँ जिन्हें Stellar ले नहीं जा सकता: `500` या `201` की जगह `400`

- **Stellar पर `POST /v1/payment-intents/tx` और `/pay` अब `amount: "0"` और `922337203685.4775807` से ऊपर की हर राशि को `400 invalid_amount` से अस्वीकार करते हैं**, और राशि के ऊपर जोड़ी गई merchant fee (`paidBy: payer`) को भी, अगर उससे कुल राशि इस सीमा से ऊपर चली जाए। पहले `/tx` `500` लौटाता था, और `/pay` उस intent को (`201`) ऐसे link के रूप में store कर लेता था जिसे कोई चुका नहीं सकता था। खुली राशि के लिए `amount` छोड़ दें।
- **Swaps, liquidity pools और private payments** इस सीमा से ऊपर वही `400` लौटाते हैं, जहाँ पहले `500` लौटाते थे। कोई migration नहीं, कोई नया variable नहीं और कोई नया error code नहीं।

### Wallet के source flows पहले sign out करते हैं: Authentik में एक कदम

- **User Logout stage `cosmos-wallet-source-logout` को `wallet-source-google` और `wallet-source-github` में सबसे पहले (order 0) bind करें**: `deploy/authentik/wallet-sign-in.yaml` का section 5 फिर से import करें, जो stage और दोनों bindings बनाता है और कुछ और नहीं बदलता। इसके बिना, Authentik में पहले से signed in browser अगर ऐसा Google या GitHub account चुनता है जिसे किसी ने link नहीं किया, तो वह account signed in user से link हो जाता है: app को उस user की identity मिलती है, या जब उस user के पास उस source का account पहले से हो तो source का callback 500 देता है।
- **अपने client वाले apps** (`wallet-source-wa-<app>-<method>`) को यह stage उनके अगले `PUT /v1/wallet-apps/{id}/oauth/{method}` पर मिलता है। कोई route, response, migration या variable नहीं बदलता।

### Provider के pages पर wallet apps: एक नया read route

- **नया route `GET /v1/wallet/auth/oauth/session/{state}/app`** (`payments:read`, shared public key इसे call कर सकती है): वह wallet app जिसका कोई pending OAuth sign-in है, उसका नाम और code email की शर्तों पर उसका logo (वरना `app` null है)। कोई migration नहीं, कोई नया variable नहीं, और कोई मौजूदा response नहीं बदलता।
- **Gateway को कुछ नया नहीं चाहिए**: यह wallet route (`/v1/wallet/*`, किसी भी origin के लिए CORS) से चलता है। Operator की Authentik theme app को Cosmos के साथ दिखाने के लिए इसे flow page से call करती है; जो theme ऐसा नहीं करती, उसमें pages पहले जैसे रहते हैं।

### Sign-in email में wallet app logos: एक migration और एक domain proof

- **Migration `20261216150000_wallet_app_logo_proof`** `wallet_app` में दो nullable columns जोड़ता है (`logoVerifiedOrigin`, `logoVerifiedAt`); कुछ भी मौजूदा दोबारा नहीं लिखा जाता। नया build serve करने से पहले `migrate deploy` चलाएँ।
- **Sign-in code वाला email किसी app का logo उसके नाम के साथ दिखा सकता है**, केवल तब जब logo का domain `walletApps` में app की id के साथ `/.well-known/cosmos-pay.json` serve करे और app उसी logo के साथ save हो (`logoUrl` के साथ `PATCH /v1/wallet-apps/{id}`)। Save उस file को वैसे पढ़ता है जैसे किसी webhook तक पहुँचा जाता है: केवल public addresses, कोई redirect नहीं, अधिकतम 5 s और 16 KiB, और न पढ़ी जा सकने वाली file बस logo को email से बाहर रखती है। इससे पहले save हुए apps का logo email में तब तक नहीं दिखता जब तक वे फिर से save न हों।
- **नया response field `logoInEmail`** (boolean) हर wallet app पर। कोई नया route, scope या error code नहीं।

### हर network पर wallet apps: कोई migration नहीं

- किसी `isolated` wallet app के `chains`, और उसके `X-Cosmos-App` के साथ भेजे गए `POST /v1/wallet/auth/finish`, `PUT /v1/wallet/backup`, `PUT /v1/wallet/addresses` और `POST /v1/wallet/auth/token` पर `chain`, Aleo को छोड़कर वे सभी networks लेते हैं जिन पर payment links settle होते हैं। Chain columns text हैं: कुछ भी migrate नहीं होता। `X-Cosmos-App` के बिना, और किसी `shared` app के `chains` में, पहले की तरह केवल `stellar`, `solana`, `monad` और `arc` स्वीकार होते हैं (`400 validation_failed`)।
- एक wallet signature अब 256 characters तक हो सकता है (पहले 200), `<public key hex>:<signature hex>` रूप के लिए।
- नई dependencies: `@scure/base` और `@scure/starknet` (MIT), पहले से installed `@noble/curves` और `@noble/hashes` पर।

### प्लेटफ़ॉर्म metrics: एक नया module, तीन tables और default रूप से चालू एक job

- **Migration `20261209000000_platform_metrics`** `platform_metric_daily`, `platform_metric_cursor` और `platform_metric_snapshot` बनाता है, तीन नई खाली tables; कुछ भी मौजूदा rewrite नहीं होता। नया build serve करने से पहले `migrate deploy` चलाएँ।
- **Job default रूप से चालू है** (`PLATFORM_METRICS_ENABLED=false` उसे रोकता है)। उसका पहला run database, XLM की कीमत और package registry से 2026 भरता है; Stellar wallets का scan प्रति run अधिकतम 1500 Horizon pages पढ़ता है (लगभग प्रति wallet प्रति दिन एक request, और हर 200 operations पर एक), इसलिए वह कई runs में बराबर होता है। Summary का `coverage` बताता है कि हर source कहाँ है। देखें *प्लेटफ़ॉर्म metrics*।
- **Web traffic के लिए `PLATFORM_METRICS_CLOUDFLARE_API_TOKEN` चाहिए**, `PLATFORM_METRICS_CLOUDFLARE_ZONES` पर Zone > Analytics > Read वाला एक Cloudflare API token (और सिर्फ़ नाम से दी गई zone के लिए Zone > Zone > Read)। इसके बिना `web` आँकड़े बंद रहते हैं और बाकी कुछ नहीं बदलता।
- **Access log और activity के prunes 7 दिन तक ज़्यादा रख सकते हैं** जब तक job ने कोई दिन नहीं गिना।
- **कंसोल के नए routes** `GET /v1/admin/metrics/summary` और `GET /v1/admin/metrics/daily`, बाकी `/v1/admin` जैसे ही guard और read audit के पीछे। कोई नया scope नहीं और कोई नया error code नहीं।

### Wallet addresses: एक नया route और एक नई table

- **Migration `20261208230643_wallet_account_addresses`** `wallet_account_address` बनाता है, एक नई खाली table; कुछ भी मौजूदा rewrite नहीं होता। नया build serve करने से पहले `migrate deploy` चलाएँ।
- **नया route `PUT /v1/wallet/addresses`** (`payments:write`, साझा public key की अनुमति, optional `X-Cosmos-App`, budget `wallet-addresses`: हर client address के लिए हर दस मिनट में 20): देखें *हर chain पर एक wallet के addresses*। कोई नया variable नहीं और कोई नया error code नहीं; gateway का keyed route इसे पहले से serve करता है।

### Cosmos Explorer: sign in किए व्यक्ति के wallets और activity

- **नया route `GET /v1/explorer/account`** (`@Public()`, budget `explorer:account`: हर client address के लिए एक मिनट में 300) Cosmos Explorer के server के लिए। यह कोई API key नहीं लेता: इसकी authority `Authorization: Bearer` में explorer का अपना OIDC access token है, जिसे यहीं जाँचा जाता है (केवल RS256, ऐसी key जो issuer का JWKS प्रकाशित करता है, सटीक `iss`, `aud` बराबर `EXPLORER_OIDC_CLIENT_ID`, `exp` और `nbf` 30 s की छूट के साथ)। यह `Cache-Control: no-store` के साथ `wallets` (Cosmos Wallet account के wallets, हर network और address पर एक) और `activity` (उसके आख़िरी 50 events) लौटाता है। नए error codes: `invalid_token` (401, token की हर समस्या के लिए, बिना detail के) और `explorer_link_disabled` (503)।
- **account token के email से ढूँढा जाता है, और केवल तब जब token `email_verified: true` कहता है।** कोई भी दूसरा token, चाहे कितना भी असली हो, खाली lists पाता है; कोई fallback नहीं है। activity केवल वही है जो account के अपने consumer (`cosmos_wallet_<id>`) ने लिखा: हर chain पर swaps, cross-chain swaps, USDT0 transfers, payment intents, liquidity operations, उसके खोले P2P sessions और उसके protected payments। दूसरे consumers की वे rows जो बस उसके किसी address का नाम लेती हैं, बाहर रहती हैं, क्योंकि address कोई भी टाइप कर सकता है।
- **configure होने तक बंद:** `EXPLORER_OIDC_ISSUER` और `EXPLORER_OIDC_CLIENT_ID` साथ में सेट करें। explorer का server service को सीधे call करता है, इसलिए कोई gateway route नहीं जुड़ता; उसे visitor का address `X-Forwarded-For` में भेजना चाहिए, वरना सभी visitors explorer host का budget साझा करते हैं। कोई migration नहीं।

### जुड़े हुए routes: एक ही commission, एक नई table

- **Migration `20261208000000_route_leg`** `route_leg` बनाता है। नया build serve करने से पहले `migrate deploy` चलाएँ।
- **नए optional fields, उनके बिना कुछ नहीं बदलता:** `POST /v1/cctp/quote`, `POST /v1/usdt0/quote` और `POST /v1/cross-chain-swaps/quote` पर `routeLeg`; `POST /v1/cctp/transfers`, `POST /v1/usdt0/transfers` और `POST /v1/cross-chain-swaps` पर `routeAfter`, जो तब कोई commission नहीं लेते (देखें *जुड़े हुए routes: एक ही commission*)। नया error code `route_leg_refused` (400, 409)।

### USDC bridge: नया module, कोई table नहीं

- **नए routes** (`swaps:read` / `swaps:write`, shared public key admitted): `GET /v1/cctp/routes`, `POST /v1/cctp/quote`, `POST /v1/cctp/transfers`, `POST /v1/cctp/transfers/submit` और `GET /v1/cctp/transfers/{hash}`। नए budgets: `cctp:quote` (60 प्रति मिनट), `cctp:create` और `cctp:submit` (20 प्रति मिनट), `cctp:status` (120 प्रति मिनट)।
- **कोई migration नहीं, configure करने को कुछ नहीं:** `CCTP_IRIS_API_URL` और `CCTP_IRIS_TIMEOUT_MS` optional हैं, और gateway का मौजूदा route पहले से `/v1/cctp/*` serve करता है। Plan commission `STELLAR_SWAP_FEE_WALLET` को जाती है, जिसे USDC पर trust होना चाहिए; वरना commission वाला transfer `503 misconfigured` लौटाता है।

### Wallet apps: एक नया module, चार tables, हर realm के अपने accounts और दो नए scopes

- **Migration `20261206200000_wallet_apps`** `wallet_app` और `wallet_app_user` बनाता है, `wallet_account`, `wallet_auth_handshake` और `wallet_login_code` में `realm` (default `cosmos`) जोड़ता है, और `wallet_account` के unique email की जगह एक unique `(realm, email)` रखता है। हर मौजूदा row Cosmos Pay Wallet के realm में जाती है; और कुछ भी दोबारा नहीं लिखा जाता। **Migration `20261206230000_wallet_app_review_keys_oauth`** `wallet_app` में review के columns जोड़ता है, `wallet_app_key` (हर app की अधिकतम एक active key, एक partial unique index) और `wallet_app_oauth_client` बनाता है, और हर मौजूदा `shared` app को `pending` में रखता है। **Migration `20261207000000_wallet_app_chains`** `wallet_app` में `chains` जोड़ता है (default `{stellar}`, इसलिए हर मौजूदा app के पास वे Stellar wallets बने रहते हैं जो उसके पास थे)। नई build serve करने से पहले `migrate deploy` चलाएँ।
- **Cosmos Pay Wallet के लिए कुछ नहीं बदलता:** `X-Cosmos-App` के बिना हर route, challenge और response वही रहता है।
- **नए routes:** `POST` और `GET /v1/wallet-apps`, `GET`, `PATCH` और `DELETE /v1/wallet-apps/{id}`, `GET /v1/wallet-apps/{id}/users`, `POST /v1/wallet-apps/{id}/review`, `GET /v1/wallet-apps/{id}/keys`, `POST /v1/wallet-apps/{id}/keys/rotate` और `PUT` और `DELETE /v1/wallet-apps/{id}/oauth/{method}` (`wallet-apps:*`), keyless `GET /v1/wallet-apps/jwks/{id}` (budget `wallet-app-jwks`, हर client address के लिए 120 प्रति मिनट) और `POST /v1/wallet/auth/token` (`payments:write`, साझा public key, budget `wallet-app-token`, हर दस मिनट में 30)। Sign-in routes एक वैकल्पिक `X-Cosmos-App` header लेते हैं, और app में `finish` keys की जगह `userId` और `identityToken` देता है। नए error codes: `wallet_app_unavailable` और `wallet_app_chain_not_allowed` (400), `wallet_app_origin_not_allowed`, `wallet_app_organization_required` और `wallet_app_not_approved` (403), `wallet_app_limit` (409)।
- **Shared apps किसी operator का इंतज़ार करते हैं।** प्लेटफ़ॉर्म कंसोल उन्हें `GET /v1/admin/wallet-apps`, `POST /v1/admin/wallet-apps/{id}/approve` और `POST /v1/admin/wallet-apps/{id}/reject` के तहत review करता है (`walletApps.approve` / `walletApps.reject` के रूप में audited); approve होने तक sign-in routes `403 wallet_app_not_approved` देते हैं।
- **Scopes `wallet-apps:read` और `wallet-apps:write` नए हैं।** मौजूदा keys को ये नहीं मिलते और उन्हें `insufficient_scope` मिलता है; इन्हें developer platform से दें। Registry को `X-Consumer-Org` भी चाहिए, जिसे gateway किसी organization key के metadata से set करता है।
- **हर app की अपनी keys, `WALLET_BACKUP_ENCRYPTION_KEY` से seal की हुई:** हर app की signing key random होती है और उसी के तहत seal करके store होती है, और `iss` `WALLET_AUTH_PUBLIC_BASE_URL` है; इनमें से किसी के भी बिना, key set और किसी app का `finish` और token renewal `503 misconfigured` देते हैं। `WALLET_BACKUP_ENCRYPTION_KEY` rotate करने के बाद, `npm run backups:reencrypt` backups के साथ app keys को भी दोबारा seal करता है; पुरानी key को `WALLET_BACKUP_ENCRYPTION_PREVIOUS_KEYS` से तभी हटाएँ जब वह कोई failure report न करे, वरना कोई भी app identity token sign नहीं कर पाएगा।
- **नया variable `WALLET_AUTH_AUTHENTIK_API_TOKEN`:** एक Authentik API token जिसे sources, flows और stages manage करने की अनुमति हो, जो किसी app के अपने Google और GitHub sign-in के लिए ज़रूरी है (इसे `WALLET_AUTH_OIDC_ISSUER` चाहिए, और recovery server इसे refuse करता है)। इसके बिना, किसी app का OAuth client save करने पर `503 misconfigured` मिलता है और apps deployment के Google और GitHub sources से sign in कराते हैं; बाकी सब काम करता है।
- **Gateway:** `GET /v1/wallet-apps/jwks/*` के लिए एक keyless prefix route जोड़ें, और `/v1/wallet/*` को ऐसी CORS policy के साथ serve करें जो apps के origins को admit करे (कोई भी origin, बिना credentials) और `X-Cosmos-App` और `X-Wallet-Session` headers की अनुमति दे (देखें *Wallet apps: आपके अपने users के लिए sign-in*)।

### Mail: अब सिर्फ SMTP, Resend API हटा दी गई

- **`MAIL_RESEND_API_KEY` अब पढ़ी नहीं जाती।** यह सर्विस जो भी email भेजती है (wallet sign-in codes, recovery codes, alias recovery, payment receipts) वह SMTP से जाता है (`MAIL_SMTP_HOST`, `MAIL_SMTP_PORT`, `MAIL_SMTP_SECURE`, `MAIL_SMTP_USER`, `MAIL_SMTP_PASS`)। Production में यह उसी host पर Cosmos का अपना send-only mail server (DKIM के साथ Postfix) है, इसलिए किसी third party का sending quota नहीं है; हर door की अपनी limits बनी रहती हैं।
- **Deploy से पहले environment बदलें।** आज चल रही release `MAIL_RESEND_API_KEY` सेट न होने पर पहले से SMTP से भेजती है: `MAIL_SMTP_*` और नया `MAIL_FROM` सेट करें, main deployment और दोनों recovery servers से `MAIL_RESEND_API_KEY` हटाएँ, उन्हें restart करें, और उसके बाद ही यह release deploy करें। जिस deployment में अभी भी `MAIL_FROM` के साथ सिर्फ `MAIL_RESEND_API_KEY` है, वह boot होने से मना करता है और variable का नाम बताता है।
- **Failed sends सिर्फ `smtp failed: <code> <reply code>` के रूप में log होते हैं**: SMTP server के text में recipient का address हो सकता है।

### Checkout sessions: एक नया module, एक table और दो webhook events

- **Migration `20261203230000_checkout_sessions`** `checkout_session` बनाता है और `WebhookEventType` में `CHECKOUT_SESSION_COMPLETED` और `CHECKOUT_SESSION_EXPIRED` जोड़ता है।
- **नए routes:** `POST /v1/checkout/sessions`, `GET /v1/checkout/sessions`, `GET /v1/checkout/sessions/{id}` और `POST /v1/checkout/sessions/{id}/expire` (`payments:*`), और keyless `GET /v1/payment-links/checkout-sessions/{id}` (budget `payment-links-checkout:read`, 60 प्रति मिनट), जिसे पहले से मौजूद keyless `/v1/payment-links/*` route serve करता है।
- **Configure करने को कुछ नहीं**: sweep observer के schedule पर चलता है (`OBSERVER_ENABLED`, `OBSERVER_INTERVAL_MS`)।

### Local payments: local accounts, और दो tables

- **Migration `20261203210000_local_payments_accounts`** `local_payments_account` और `local_payments_account_transfer` बनाता है। सिर्फ़ नई tables।
- **नए routes** (plugin `manteca`): `POST /v1/local-payments/accounts`, `GET /v1/local-payments/accounts`, `GET /v1/local-payments/accounts/{id}` और `GET /v1/local-payments/accounts/{id}/transfers`, `onramp:*` scopes के तहत। नया error code: `local_account_exists` (409)। नया budget: `local-payments:accounts` (5 प्रति मिनट)।
- **Partner से accounts के events भेजने को कहें** (`VIRTUAL_ACCOUNT_STATUS_UPDATE`, `VIRTUAL_ACCOUNT_TRANSFER_STATUS`, `VIRTUAL_ACCOUNT_TRANSFER_REVERTED`), पहले से registered webhook पर, उसी secret के साथ। इनके बिना भी account पढ़ने पर active हो जाता है, पर कोई transfer list नहीं होता।

### Local payments: QR payments, और एक table

- **Migration `20261203180000_local_payments_qr_payments`** `local_payments_qr_payment` बनाता है। सिर्फ़ एक नई table।
- **नए routes** (plugin `manteca`): `POST /v1/local-payments/qr-payments/preview`, `POST /v1/local-payments/qr-payments/{id}/pay`, `GET /v1/local-payments/qr-payments` और `GET /v1/local-payments/qr-payments/{id}`, `offramp:*` scopes के तहत। नए error codes: `payment_destination_invalid` (400), `payment_lock_expired` (409), `amount_required` (422)। नए budgets: `local-payments:qr-preview` (20 प्रति मिनट) और `local-payments:qr-pay` (10)।
- **Configure करने को कुछ नहीं**; partner का `PAYMENT_REFUND` पहले से registered webhook पर आता है। Payment deposit का इंतज़ार करे या नहीं, यह company के लिए partner की setting है: self-custody wallets के लिए deposit stage चालू करने को कहें।

### Local payments: purchases और sales, और एक table

- **Migration `20261203150000_local_payments_ramps`** `local_payments_ramp` बनाता है। सिर्फ़ एक नई table।
- **नए routes** (plugin `manteca`): `GET /v1/local-payments/ramps/quote`, `POST` और `GET /v1/local-payments/ramps`, `GET /v1/local-payments/ramps/{id}`। कोई नया error code नहीं: verification `active` होने से पहले ramp `409 verification_required` है। नए budgets: `local-payments:ramps` (10 प्रति मिनट) और `local-payments:ramp-quotes` (60)।
- **Configure करने को कुछ नहीं** plugin के मौजूदा variables के अलावा; partner का `SYNTHETIC_STATUS_UPDATE` पहले से registered webhook पर आता है।

### Local payments: एक नया native plugin और दो tables

- **Migration `20261203120000_local_payments_verification`** `local_payments_verification` और `local_payments_webhook_event` बनाता है। सिर्फ़ नई tables।
- **नए routes** (plugin `manteca`): `GET` और `POST /v1/local-payments/verification`, `POST /v1/local-payments/verification/documents` और `POST /v1/local-payments/webhooks`। नए error codes: `identity_refused` (400), `verification_exists`, `verification_required` और `identity_in_use` (409), `local_payments_unavailable` (503)। नए budgets: `local-payments:verification` (5 प्रति मिनट) और `local-payments:documents` (10)।
- **Configure होने तक बंद:** `manteca` को `PLUGINS_ENABLED` में जोड़ें, हर environment के `MANTECA_*` variables set करें, gateway route जोड़ें और webhook register करें (देखें *Latin America में local payments*)।

### payer के page से P2P marketplace के ज़रिए चुकाए गए charges (direct)

- **Migrations `20261113120000_p2p_direct_orders` और `20261124120000_p2p_direct_processing_deadline`** `p2p_payment_request` में nullable `processingSessionId` और `processingUntil` जोड़ते हैं (`status, processingUntil` पर एक index के साथ); कुछ भी दोबारा नहीं लिखा जाता। नया build serve होने से पहले `migrate deploy` चलाएँ।
- **Payment requests (additive):** seller और payer के views में `p2pDirect`। `processing` का मतलब अब यह भी हो सकता है कि direct order के payer ने कहा कि उसने transfer कर दिया: order पूरा होने पर यह `paid` हो जाता है, या cancel होने पर फिर `open`।
- **नए बिना-key routes** `/v1/payment-links/fiat/{id}/direct/` के नीचे: `login`, `login/verify`, `kyc`, `kyc/details`, `kyc/phone`, `accounts`, `orders`, `orders/{orderId}`, `orders/{orderId}/paid` और `orders/{orderId}/cancel`। नए error codes: `session_expired` (401), `invalid_email`, `invalid_code`, `invalid_phone`, `invalid_account`, `invalid_cbu`, `invalid_bank` और `rejected` (400), `kyc_required`, `too_many_orders`, `order_not_payable` और `order_not_cancellable` (409), `p2p_unavailable` और `no_sellers` (503)। नए budgets: `payment-links-fiat:direct-login` (हर client address पर प्रति मिनट 5), `payment-links-fiat:direct-verify` (10), `payment-links-fiat:direct-read` (30) और `payment-links-fiat:direct-write` (30), साथ ही `payment-links-fiat:direct-login-email` (हर email address पर प्रति घंटा 5) और `payment-links-fiat:direct-login-request` (हर charge पर हर दस मिनट में 20)।
- **एक direct order seller का session है** (`GET /v1/onramp/p2p/sessions`) जिसका `widgetUrl` charge का अपना page है, क्योंकि कोई window नहीं है।
- **configure होने तक बंद:** `ELDORADO_API_REFERRAL_ID` और `P2P_DIRECT_SESSION_SECRET` सेट करें (`ELDORADO_CLIENT_ID` के साथ)। **Gateway:** बिना-key वाले `/v1/payment-links/*` route के CORS `allow_headers` में `X-Payer-Session` जोड़ें; कोई नया route नहीं।

### Bank transfer से चुकाए गए charges: एक नया native plugin, पाँच tables और `processing`

- **Migration `20261112180000_bank_transfer_charges`** `bank_transfer_account`, `bank_transfer`, `bank_transfer_webhook_event`, `bank_income_event` और `bank_transfer_crypto_account` बनाता है, और `p2p_payment_request` में `methods` और `paidMethod` जोड़ता है (मौजूदा rows के लिए भरे: `["p2p"]`, और paid वालों के लिए `p2p`). नया build serve करने से पहले `migrate deploy` चलाएँ.
- **Payment requests (additive):** seller और payer views में `methods`, seller view में `paidMethod`, और status `processing`. जो client `status` पर branch करता है उसे `processing` (पैसा मिला, token रास्ते में) handle करना होगा: यह कभी expired नहीं पढ़ता और cancel नहीं हो सकता (`409 request_closed`).
- **नए routes** (plugin `koywe`): `GET` और `POST /v1/onramp/transfer/account`, keyless `POST /v1/payment-links/fiat/{id}/transfers` और `POST /v1/onramp/transfer/webhooks`. नए error codes: `invalid_document`, `method_unavailable` और `invalid_tax_id` (400), `account_required` (403), `account_exists` (409), `transfer_unavailable` (503). नए budgets: `payment-links-fiat:transfer` (हर client address पर प्रति minute 10) और `onramp-transfer:account` (5).
- **Configure होने तक बंद:** `PLUGINS_ENABLED` में `koywe` जोड़ें (`eldorado` के साथ), हर environment के `KOYWE_*` variables और `KOYWE_DOCUMENT_PEPPER` set करें, gateway route जोड़ें, webhook और partner के policy rules register करें (देखें *Bank transfer से चुकाए गए charges*).

### Arc: native रूप से settle होने वाली चौथी chain

- **`arc` `chain` का एक नया मान है** payment intents और links, customer wallets, aliases और wallet sign-in पर, और हर उस OpenAPI enum में जो chains list करता है (`PAYMENT_NETWORKS` में अब 36 entries हैं, और `GET /v1/payment-intents/networks` में एक row ज़्यादा)। जो client `chain` पर switch करता है उसे इसे संभालना चाहिए। मौजूदा कुछ नहीं बदलता: Monad अपना व्यवहार और अपने variables रखता है, और बिना chain वाला `0x` address अब भी Monad के रूप में पढ़ा जाता है।
- **कोई migration नहीं:** chains text के रूप में store होती हैं, और Arc के deposit addresses Monad के साथ `evm_deposit_address` में जाते हैं (`chain = 'arc'`)।
- **नए variables, सभी वैकल्पिक:** `ARC_RPC_URL_MAINNET`, `ARC_RPC_URL_TESTNET`, `ARC_RPC_TIMEOUT_MS`, `ARC_LOG_BLOCK_RANGE`, `ARC_RELAYER_PRIVATE_KEY`, `ARC_DEPOSIT_TOKEN_FEES`। Relayer key के बिना Arc links अस्वीकार होते हैं (`400 network_unsupported`) और `GET /v1/payment-intents/networks` Arc को उपलब्ध नहीं बताता; key के साथ, हर tier पर उसके address को USDC से fund करें (Arc वाला section देखें)। Boot `MONAD_RELAYER_PRIVATE_KEY` के बराबर `ARC_RELAYER_PRIVATE_KEY` को अस्वीकार करता है।
- **Monad और Arc: deployed forwarder पर dust अब flush नहीं होती।** Deploy होने के बाद forwarder पर आया balance relayer तभी flush करता है जब वह gas के लायक हो: deposit की अपनी fee से ज़्यादा, या बिना fee वाले token के लिए intent की पूरी amount (open amount के लिए कभी नहीं)। छोटा balance forwarder में रहता है, जहाँ कोई भी `flush` / `flushToken` call कर सकता है, जो केवल merchant को pay करते हैं। Deposit की fee भी कभी chain के gas न्यूनतम से नीचे quote नहीं होती (Arc पर 20 gwei)।
- **Arc पर नहीं:** एक ही chain के और cross-chain swaps, दूसरे networks से भुगतान, USDT0, protected payments, private payments और sandbox। Swap routes validation में `arc` को refuse करते हैं।
- **Monad: reverted transaction अब intent को fail नहीं करता।** `POST /v1/payment-intents/{id}/validate` पहले किसी Monad intent को `FAILED` कर देता था, जब कोई reverted transaction token पर `transfer(payee, amount)` call करता था या amount payee को भेजता था। ऐसे transaction में intent का कुछ भी नहीं होता, इसलिए कोई भी सिर्फ़ gas की क़ीमत पर intent को `FAILED` (जो final है) कर सकता था। Monad और Arc पर अब यह साधारण mismatch है (`valid: false`, status नहीं बदलता); Stellar और Solana, जहाँ memo या reference उसे बाँधते हैं, नहीं बदलते।

### Payment links: test networks के लिए sandbox

- **Migration `20261117130000_sandbox_payouts`** `sandbox_payout` table बनाता है; कुछ भी दोबारा नहीं लिखा जाता।
- **`dev` key अब deposit addresses वाले network पर link बना सकती है**, जहाँ sandbox settle करता है (पहले हर जगह `400 network_unsupported` मिलता था)। ऐसा link network के test stablecoin में होता है और `crossChainFeeBps` 0 record करता है।
- **नया route:** `GET /v1/payment-intents/networks` (`payments:read`, shared public key इसे call कर सकती है)।
- **नए variables, सभी optional:** `SANDBOX_DEPOSIT_SEED`, `SANDBOX_TREASURY_PRIVATE_KEY`, `SANDBOX_RPC_URLS`, `SANDBOX_CUSD_ADDRESSES`, `SANDBOX_RPC_TIMEOUT_MS`। पहले दो सिर्फ़ वहीं set करें जहाँ test payments settle होने चाहिए, sandbox के लिए बनी keys के साथ: boot उस treasury key को refuse करता है जो `MONAD_RELAYER_PRIVATE_KEY` के बराबर हो।
- **XRP Ledger, NEAR, Sui और Aptos के test networks भी settle होते हैं**, बिना किसी नए variable के: उनकी treasuries `SANDBOX_TREASURY_PRIVATE_KEY` से derive होती हैं। उनके addresses के लिए `npm run sandbox:status -- --secrets-file <file>` चलाएँ, हर एक को उसके gas coin और test USDC से fund करें, फिर एक बार `npm run sandbox:prepare -- --secrets-file <file>` चलाएँ (XRP Ledger की trustline, NEAR पर token registration)। Scroll अब settle नहीं होता: उसका test network बंद कर दिया गया, और `SANDBOX_CUSD_ADDRESSES` में `scroll` entry ignore की जाती है।

### Payment links: हर नेटवर्क पर खुली राशि, मर्चेंट फ़ीस और रसीदें

- **Migration `20261117120000_payment_link_payer_and_limits`** `payment_intent` में nullable columns (`payerEmail`, `payerLang`, `receiptClaimedAt`, `receiptSentAt`, `depositMaxPerPayer`, `depositBudgetPerWindow`) और `payment_deposit` में (`payerEmail`, `payerLang`, `merchantFee`) जोड़ता है, साथ ही `customer.emailProvidedByPayer` (default `false`)। हर database पर `migrate deploy` चलाएँ।
- **Migrations `20261117121000_payment_receipt_safety`, `20261117122000_payment_payer_sessions`, `20261117123000_payment_payer_session_proof` और `20261117124000_payment_intent_paid_on_chain_at`** `payment_intent.receiptTo`, `receiptToAt` और `receiptSkippedAt`, table `payment_payer_session` और `payment_deposit.payerSessionId` जोड़ते हैं, और इस release के पहले migration के जोड़े भुगतानकर्ता columns (`payment_intent.payerEmail`, `payerLang`; `payment_deposit.payerEmail`, `payerLang`) हटाते हैं, जिनमें कभी डेटा नहीं रहा। रसीदों में अब link का संदेश नहीं होता।
- **नए routes:** keyless `POST /v1/payment-links/{id}/payer` (`payerToken` लौटाता है), `GET /v1/payment-intents/{id}/route-check` और `GET /v1/payment-intents/{id}/payer-emails` (`payments:read`)। `POST /v1/payment-links/{id}/deposits` को अब `payerToken` चाहिए, और `events` उसे `address` और `txHash` के साथ लेता है; बिना राशि वाले link पर quote और deposit `amount` लेते हैं; `deposit-assets` `data` के साथ `routes` भी लौटाता है।
- **रसीदों के लिए mailer चाहिए:** `MAIL_FROM` और `MAIL_RESEND_API_KEY` या `MAIL_SMTP_*` सेट करें। इनके बिना रसीदें रुकी रहती हैं (log होता है) और sender सेट होते ही, तीन दिन तक, भेजी जाती हैं।
- **नए response fields:** payment intents (और उनके webhooks) पर `depositLimits`, `receiptTo`, `receiptSentAt` और `receiptSkippedAt`, deposits पर `merchantFee`, customers पर `emailProvidedByPayer`।

### Payment links: हर नेटवर्क, किसी भी नेटवर्क से भुगतान

- **Migration `20261116120000_payment_deposits`** `payment_deposit` और `payment_deposit_reservation` tables बनाता है और `payment_intent` में दो nullable columns जोड़ता है (`crossChainFeeBps`, `paidFrom`); कुछ भी दोबारा नहीं लिखा जाता। नया build सेवा दे उससे पहले हर database पर `migrate deploy` चलाएँ।
- **Payment intents का `chain` अब 32 और नेटवर्क लेता है** (`POST /v1/payment-intents/pay`, सूची का filter, responses और webhook payloads)। जो integration `stellar`, `solana` और `monad` पर branch करता है उसे बाकी भी संभालने होंगे। Public read में `payTo` अब nullable है (उन नेटवर्क पर null) और `crossChainPayment` नया है; मालिक के reads और webhooks में `paidFrom` नया है।
- **नए routes:** keyless `GET /v1/payment-links/{id}/deposit-assets`, `POST /v1/payment-links/{id}/quote`, `POST /v1/payment-links/{id}/deposits` और `GET /v1/payment-links/{id}/deposits/{depositId}`, और `GET /v1/payment-intents/{id}/deposits` (`payments:read`)। Gateway का keyless `/v1/payment-links/*` route पहले से GET और POST देता है।
- **कोई नया variable नहीं**, लेकिन जहाँ भी plan swap commission लेता है वहाँ `NEAR_INTENTS_FEE_RECIPIENT` सेट होना चाहिए: उसके बिना नए नेटवर्क पर link मना होता है (`503`) और Stellar, Solana या Monad पर link दूसरे नेटवर्क से भुगतान के बिना बनता है। Deposit observer बाकी observers के साथ चलता है (`OBSERVER_ENABLED`)।

### P2P on-ramp: स्थानीय मुद्रा में QR से charges, और marketplace का order webhook

- **Migration `20261112120000_p2p_payment_requests`** `p2p_payment_request` table बनाता है और `p2p_ramp_session` में nullable columns जोड़ता है (`paymentRequestId`, `providerOrderId`, `providerStatus`, `deliveredAmount`, `txHash`, `completedAt`); कुछ भी rewrite नहीं होता। नया build serve करने से पहले `migrate deploy` चलाएँ।
- **नए routes** (`eldorado` plugin): `POST` और `GET /v1/onramp/p2p/payment-requests`, `GET /v1/onramp/p2p/payment-requests/{id}`, `POST /v1/onramp/p2p/payment-requests/{id}/cancel`, बिना key वाले `GET /v1/payment-links/fiat/{id}` और `POST /v1/payment-links/fiat/{id}/sessions`, और `POST /v1/onramp/p2p/webhooks`। नए error codes: `request_closed` (409) और `webhook_signature_invalid` (401)।
- **Sessions में दो nullable fields जुड़ते हैं** (additive): `status`, order के लिए marketplace का आख़िरी status, और `paymentRequestId`।
- **Gateway:** ठीक `POST /v1/onramp/p2p/webhooks` के लिए एक keyless route जोड़ें। `/v1/payment-links/*` पहले से keyless है; उसके CORS plugin को `POST` की अनुमति देनी होगी, जैसे वह payment links के अपने routes के लिए देता है।
- **Webhook register करें:** marketplace के साथ email से, Client ID के साथ: `https://api.cosmospay.lat/cosmos-api/v1/onramp/p2p/webhooks`। तब तक कोई request paid mark नहीं होती।
- **वैकल्पिक variables** `ELDORADO_WEBHOOK_JWKS_URL_MAINNET` और `ELDORADO_WEBHOOK_JWKS_URL_TESTNET` (default: marketplace का अपना JWKS)।
- **नए budgets:** `onramp-p2p:payment-request` (प्रति consumer और client address, 20 प्रति मिनट), `payment-links-fiat:read` (60) और `payment-links-fiat:session` (10) प्रति client address।

### Swaps, liquidity, निजी भुगतान, cross-chain swaps और USDT0: id से पढ़ा गया एक record key के network का पालन करता है

- **`GET /v1/swaps/{id}`, `POST /v1/swaps/{id}/submit`, `GET /v1/liquidity-pools/operations/{id}`, `POST /v1/liquidity-pools/operations/{id}/submit`, `GET /v1/zk-payments/{id}`, `GET /v1/cross-chain-swaps/{id}`, `POST /v1/cross-chain-swaps/{id}/deposit` और `GET /v1/usdt0/transfers/{id}` दूसरे network के record को वैसे ही जवाब देते हैं जैसे किसी मौजूद न होने वाले record को (`404`)** (API व्यवहार का एक सुधार): sandbox key केवल account के test-network records तक पहुँचती है और production key केवल उसके mainnet records तक, जैसा हर list पहले से करती थी। Solana और Monad swaps, cross-chain swaps और USDT0 transfers केवल mainnet पर होते हैं, इसलिए sandbox key अब id से इनमें से कोई नहीं पाती। पहले, sandbox key उसी account के mainnet swaps और liquidity operations को पढ़ और submit कर सकती थी, उसके cross-chain swaps पढ़ सकती थी और उनके deposits की सूचना दे सकती थी, और उसके USDT0 transfers पढ़ सकती थी, और production key account के test-network निजी भुगतान पढ़ सकती थी। कोई migration नहीं, कोई नया variable नहीं।

### Payment intents: id से पढ़ा गया एक intent key के network का पालन करता है

- **`GET`, `PATCH` और `DELETE /v1/payment-intents/{id}`, `POST /v1/payment-intents/{id}/validate` और `GET /v1/payment-intents/{id}/transitions` दूसरे network के intent पर `404` लौटाते हैं** (API व्यवहार का एक सुधार): sandbox key केवल account के test-network intents तक पहुँचती है और production key केवल उसके mainnet intents तक, जैसा list पहले से करती थी। पहले, sandbox key उसी account के mainnet intents को पढ़, बदल, validate और delete कर सकती थी। कोई migration नहीं, कोई नया variable नहीं।

### P2P on-ramp और off-ramp: साझा public key के लिए खुले

- **कोई migration नहीं।** साझा public key अब `/v1/onramp/p2p` और `/v1/offramp/p2p` पर `POST .../quotes`, `POST .../sessions` और `GET .../sessions/{id}` कॉल कर सकती है; सूचियाँ उसके लिए बंद रहती हैं। उसका खोला session `publicToken` लौटाता है, जिसे फिर पढ़ने के लिए `X-Record-Token` में भेजना ज़रूरी है।
- **public key को scopes चाहिए।** public consumer को `onramp:read`, `onramp:write`, `offramp:read` और `offramp:write` दें (developer platform उसे बनाता है); इनके बिना ये routes पहले की तरह `403 insufficient_scope` लौटाते हैं।
- **वैकल्पिक `ELDORADO_PUBLIC_REFERRAL_ID`** anonymous उपयोग की कीमत खातों से अलग तय करता है (**एनवायरनमेंट वेरिएबल** देखें)।

### Responses कभी किसी provider का नाम नहीं लेते

- **कोई migration नहीं, कोई नया variable नहीं, कोई code नहीं बदला:** सिर्फ़ prose बदली है। `code` से मिलान करें, कभी message या label से नहीं।
- **Messages और contract बताते हैं कि service क्या करती है, कभी यह नहीं कि उसे कौन चलाता है:** cross-chain route, fiat partner, P2P marketplace, Solana और Monad के swap routes, bridge, vault protocol, protected-payments service। `provider_error` message में आगे भेजा गया किसी provider का अपना कारण उसके नामों और links से साफ़ किया जाता है।
- **`503 misconfigured` अब सेट करने वाले variable का नाम नहीं लेता:** server log उसे route के साथ लिखता है (`AllExceptionsFilter`)।
- **`x-cosmos-upstream` के labels** अब `Fiat partner`, `Cross-chain route`, `Solana swap route`, `Monad swap route`, `Vault protocol`, `Protected-payments service` हैं (पहले `BlindPay`, `NEAR Intents`, `Jupiter`, `Kuru Flow`, `DeFindex`, `Trustless Work` थे)। `/v1/defindex` के operations पर tag `Yield vaults` है, उनके operation ids `VaultsController_*` हैं और schemas `VaultDepositDto`, `VaultWithdrawDto`, `VaultSubmitDto`, `VaultBuildEntity`, `VaultSubmitResultEntity`।
- **पुराने fields के साथ नए fields, पुराने बने रहते हैं और deprecated हैं:** `GET /v1/usdt0/routes` पर `bridgeContract` (`oft`), protected payments पर `fees.serviceFeeBps` (`fees.trustlessWorkBps`), और platform console की organization counts में `fiatReceivers` (`blindpayReceivers`)।
- **नए नाम वाले budgets:** `fiat:quota` (पहले `blindpay:quota`), `vaults:build` और `vaults:submit` (पहले `defindex:build`, `defindex:submit`)। उनके counters deploy पर फिर से शुरू होते हैं।
- **अब भी provider के नाम वाले, क्योंकि वे contract हैं:** `/v1/defindex` paths, `blindpayId`, `provider` के `jupiter` / `kuru` values, `spei_bitso`, `transfers_bitso` और `ach_cop_bitso` rails, और fiat partner के अपने answers से वैसे ही आने वाले fields (`blindpay_bank_details`, `blindpayContractAddress`)।

### P2P on-ramp और off-ramp: एक नया native plugin और एक table

- **Migration `20261105120000_p2p_ramp_sessions`** `p2p_ramp_session` table बनाता है; कुछ
  भी rewrite नहीं होता। नया build serve करने से पहले `migrate deploy` चलाएँ।
- **enable होने तक बंद।** `PLUGINS_ENABLED` में `eldorado` जोड़ें। कोई variable ज़रूरी नहीं;
  `ELDORADO_CLIENT_ID` और `ELDORADO_REFERRAL_ID` firm quote चालू करते हैं।
- **नए budgets:** `onramp-p2p:quote` और `offramp-p2p:quote` (हर एक 30 प्रति मिनट), `onramp-p2p:session` और `offramp-p2p:session` (हर एक 20 प्रति मिनट),
  प्रति consumer और client address।

### Plugins: Sub Rosa preinstalled, atomic storage writes और concurrency की सीमाएँ

- **कोई migration नहीं, कोई नया variable नहीं।** `sub-rosa` `plugins/` में आता है, support
  द्वारा signed और तब तक बंद जब तक `PLUGINS_ENABLED` उसे list न करे; फिर हर tenant उसे
  `payment_intents:read` देकर install करता है।
- **`ctx.storage.compareAndSet`** नया है: जो plugin कोई record पढ़कर वापस लिखता है, वह अब
  अपना update खोने के बजाय किसी concurrent writer को overwrite करने से मना कर सकता है।
  `put` नहीं बदला।
- **Plugin actions `429 rate_limited` लौटा सकते हैं**, `Retry-After: 1` के साथ, जब किसी
  consumer के पहले से 4 चल रहे हों, या process के 16। 429 दोनों routes पर पहले से
  documented था (उनका प्रति-मिनट budget)।
- **`PLUGINS_ALLOW_UNSIGNED=true` के लिए अब `NODE_ENV` का `development` या `test` पर set
  होना, और `STELLAR_NETWORK` का `public` न होना ज़रूरी है।** Unset `NODE_ENV` अब इसके लिए
  development नहीं गिना जाता।
- **Boot ऐसे plugin को refuse करता है जिसका `plugin.json` कोई key दो बार list करे, या
  जिसकी files में कोई invisible या bidirectional control character हो।** Deploy करने से
  पहले हाथ से install किए हर plugin पर `npm run plugins -- check <slug>` चलाएँ; इस
  repository वाले पास होते हैं।
- **Support की signing key बदल दी गई है।** `PLUGIN_SUPPORT_KEYS` में एक नई
  `cosmos-support` key है, और `example` व `sub-rosa` उसी से signed हैं। पुरानी key से
  signed plugin boot रोक देता है, जब तक support उसे फिर से sign न करे।
- **`npm run plugins -- install` downgrade refuse करता है** जब तक `--allow-downgrade` न
  दिया जाए।

### सुरक्षित भुगतान: एक नया native plugin, दो tables और दस webhook events

- **Migration `20261102120000_protected_payments`** `protected_payment` और
  `protected_payment_transaction` tables और पाँच enums बनाता है, और `WebhookEventType` में
  दस values जोड़ता है; कुछ भी दोबारा नहीं लिखा जाता। नया build traffic serve करे, उससे
  पहले `migrate deploy` चलाएँ।
- **चालू करने तक बंद।** `PLUGINS_ENABLED` में `trustless-work` जोड़ें और किसी network के
  लिए कम से कम `TRUSTLESS_WORK_API_KEY_*` और `TRUSTLESS_WORK_PLATFORM_SECRET_*` सेट करें;
  इनके बिना उस network पर इसके routes `503 misconfigured` लौटाते हैं। Platform account को
  XLM चाहिए (वह हर deploy का खर्च उठाता है) और एक USDC trustline (वह हर release पर fee
  प्राप्त करता है)।
- **APISIX को buyer वाले हिस्से के लिए एक keyless route चाहिए।** `/v1/protected-payment-links/*`
  `@Public()` है, `/v1/payment-links/*` की तरह: इसे key-auth के बिना prefix route के रूप में
  serve करें, key वाले `/v1/protected-payments` routes के साथ। Developer Platform वह route
  और checkout page (`<payments origin>/protected/<id>`, origin `PAYMENT_LINK_CHECKOUT_URL`
  से) बाद की किसी release में जोड़ता है।
- **नए webhook events:** `PROTECTED_PAYMENT_CREATED`, `PROTECTED_PAYMENT_FUNDED`, `PROTECTED_PAYMENT_SHIPPED`, `PROTECTED_PAYMENT_APPROVED`, `PROTECTED_PAYMENT_RELEASED`, `PROTECTED_PAYMENT_DISPUTED`, `PROTECTED_PAYMENT_RESOLVED`, `PROTECTED_PAYMENT_DEADLINE_PASSED`, `PROTECTED_PAYMENT_EXPIRED`, `PROTECTED_PAYMENT_CANCELLED`। हर event को
  subscribe करने वाले endpoints को ये मिलते हैं; explicit list वाले endpoint को तब तक नहीं,
  जब तक वह इन्हें न जोड़े।
- **नए error codes** `protected_payment_buyer_mismatch` (409) और
  `protected_payment_signature_invalid` (400)।
- **नए budgets:** `protected-payments:create` (प्रति मिनट 30),
  `protected-payments:build` और `protected-payments:submit` (हर एक प्रति मिनट 20), प्रति
  consumer और client address; बिना key वाले routes पर, प्रति client address,
  `protected-payment-links:read` (60), `protected-payment-links:build` (10) और
  `protected-payment-links:submit` (20)।
- **DeFindex में कोई बदलाव नहीं:** उसकी envelope जाँचें
  `src/stellar/soroban-envelope.ts` में चली गईं, जो इस plugin के साथ साझा है, उन्हीं
  नियमों और messages के साथ।

### DeFindex: submit इस service के builds से बँधा, और public key के लिए बंद

- **Migration `20261101120000_defindex_transactions`** `defindex_transaction` table
  और `DefindexTransactionStatus` तथा `DefindexOperationKind` enums बनाता है; कुछ भी
  दोबारा नहीं लिखा जाता। नया build traffic लेने से पहले `migrate deploy` चलाएँ।
- **`POST /v1/defindex/submit` केवल उस transaction की signed copy relay करता है
  जिसे `POST /v1/defindex/vaults/{vault}/deposit` या `/withdraw` ने उसी API key के
  consumer के लिए, उसके network पर बनाया हो, और उसके expire होने से पहले** (उसकी
  time bounds, अधिकतम 15 मिनट)। बाकी सब कुछ: `404 not_found` (build के बाद बदला गया,
  किसी दूसरी key या network के लिए बना, या यहाँ कभी नहीं बना),
  `400 invalid_state_transition` (expired), `400 validation_failed` (कोई signature
  नहीं, एक fee bump), `409 operation_in_flight` (वही transaction अभी submit हो रहा
  है)। वही transaction दोबारा submit करने पर DeFindex को call किए बिना पहला जवाब
  मिलता है। जो client बने हुए XDR को बिना बदले sign करके उसी key से submit करता है,
  जैसा वॉलेट करता है, उसे कुछ नहीं बदलना।
- **Build अस्वीकार होता है (`502 provider_error`, कारण के साथ log किया जाता है) जब तक
  DeFindex का envelope ठीक माँगी गई call न हो और उससे ज़्यादा कुछ नहीं:** कोई memo
  नहीं और time bounds के अलावा कोई precondition नहीं (15 मिनट के भीतर बंद होते हुए),
  fee (Soroban resource fee सहित) `DEFINDEX_MAX_FEE_STROOPS` के भीतर, एक ही
  operation, deposit के minimums माँगे गए `slippageBps` के भीतर, और एक ही
  authorization entry, `caller` की, ठीक उसी call के लिए (deposit के नीचे केवल vault
  का `caller` से अधिकतम माँगी गई राशियाँ लेना)।
- **साझा public key हर `/v1/defindex` route पर अस्वीकार होती है**
  (`403 insufficient_scope`), और उन पर अब `x-cosmos-public-key` नहीं है।
- **बहुत बड़ी राशि अब `400 validation_failed` है, `502 provider_error` नहीं:**
  `amounts` और `shares` integer strings हैं जो 9007199254740991 से बड़ी नहीं, वह
  सबसे बड़ा मान जिसे `@defindex/sdk` बिल्कुल सही ढोता है।
- **नए budgets:** दोनों builds `vaults:build` साझा करते हैं और submit का
  `vaults:submit` है, हर एक 20 प्रति मिनट प्रति consumer और client address
  (`429 rate_limited`)। उनकी DeFindex विफलताएँ अब contract में हैं
  (`x-cosmos-upstream`: 502, 503)।
- **नया variable `DEFINDEX_MAX_FEE_STROOPS`** (default `10000000`, 1 XLM, वही सीमा जो
  वॉलेट पहले से लागू करता है): एक DeFindex transaction अपने signer से अधिकतम कितना
  fee ले सकता है।

### Easy recovery: नया module, नई table, और error envelope में `details`

- **नए routes** `/v1/wallet/easy-recovery` के नीचे (`payments:read` /
  `payments:write`, साझा public key की अनुमति): दो devices के बीच wallet ले जाना,
  [Easy recovery](#easy-recovery-दो-devices-के-बीच-wallet-ले-जाना) में वर्णित। कोई
  मौजूदा route नहीं बदला, और gateway का मौजूदा route इन्हें पहले से serve करता है।
- **Migration `20261028200000_easy_recovery_sessions`** `easy_recovery_session`
  table और `EasyRecoveryStatus` enum बनाता है; कुछ भी दोबारा नहीं लिखा जाता। नई
  build serve करने से पहले `migrate deploy` चलाएँ।
- **Error envelope में `details` हो सकता है**, केवल उन codes पर जो इसे document
  करते हैं (आज `easy_recovery_code_invalid`, `attemptsLeft` के साथ)। एक नया
  optional field: बाकी सभी errors वैसे ही हैं।
- **कोई नया variable नहीं।** एक नया sweeper expired sessions को
  `WALLET_AUTH_SWEEP_ENABLED` / `WALLET_AUTH_SWEEP_INTERVAL_MS` के schedule पर,
  अपने advisory lock (`881_015`) के तहत मिटाता है।

### Payments: checkout ने link कब देखा; swaps का settled volume USD में

- **Migration `20261027180000_payment_checkout_seen`:** `payment_intent` पर एक वैकल्पिक
  `checkoutSeenAt` column; कुछ भी दोबारा नहीं लिखा जाता। नई build serve करने से पहले `migrate deploy` चलाएँ।
- **Payment intents `checkoutSeenAt` लौटाते हैं:** hosted checkout ने intent को खुला रहते हुए
  (pending या submitted) आख़िरी बार कब पढ़ा। जब तक payer page खुला रखता है, page
  `GET /v1/payment-links/{id}` poll करता है, इसलिए पिछले 30 seconds का value मतलब कोई अभी payment
  page पर है। ज़्यादा से ज़्यादा हर 10 seconds में लिखा जाता है, `updatedAt` को छुए बिना।
- **`GET /v1/summary/series` swaps का मूल्य बताता है:** `swaps.buckets[].volumeUsd`,
  `swaps.totals.volumeUsd` (`unpriced` के साथ) और `swaps.previous.volumeUsd`, यानी पूरे हुए swaps ने
  NEAR Intents के मौजूदा prices पर USD में क्या बेचा।
- **Hosted checkout payer के wallet की जानकारी देता है:** `POST /v1/payment-links/{id}/events`
  (`@Public()`, हर client address का budget) `walletOpened`, `walletClosed` या `sent` लेता है, और
  intents इन्हें `checkoutWalletAt`, `checkoutWalletClosedAt` और `checkoutSentAt` के रूप में लौटाते हैं।
  सिर्फ़ जानकारी के लिए: status अब भी chain के अनुसार बदलता है। Migration
  `20261027190000_payment_checkout_events` तीन वैकल्पिक columns जोड़ता है।

### Customers: एक account की जगह कई chains पर wallets

- **एक customer के पास wallets होते हैं** (`wallets`: `chain`, `address`, `label`), ज़रूरत के
  हिसाब से 20 तक, Stellar, Solana या Monad पर। `POST /v1/customers` `wallets` लेता है; नए routes
  `POST /v1/customers/{id}/wallets` और `DELETE /v1/customers/{id}/wallets/{walletId}` एक wallet
  जोड़ते और हटाते हैं। एक wallet किसी merchant के एक ही customer का होता है: जो wallet किसी दूसरे
  customer के पास पहले से है, उस पर `409 customer_wallet_taken` (नया error code) मिलता है।
- **`account` deprecated है, हटाया नहीं गया।** Responses में यह पहले wallet का address रहता है
  (wallets न हों तो null)। Create पर यह एक wallet जोड़ता है; `PATCH` पर एक address पहले wallet को
  बदल देता है (या एक जोड़ता है) और null उसे हटा देता है, जैसे पहले यह अकेले account को edit करता था।
  `PATCH` `wallets` नहीं लेता।
- **`payments`, `succeeded` और `total` एक customer के सभी wallets को जोड़ते हैं**, हर wallet अपनी
  chain पर और key के network पर।
- **Migration `20261027120000_customer_wallets`:** एक `customer_wallet` table; हर stored
  `account` अपने customer का पहला wallet बन जाता है, उस chain पर जिसे उसका shape बताता है, फिर
  `account` column हटा दिया जाता है। अगर किसी merchant के दो customers के पास एक ही account था,
  तो पुराना customer उसे रखता है; जो account move नहीं हो सका, वह customer के `note` में
  `Previous account: ...` के रूप में जोड़ दिया जाता है।
- **Settled payment का payer wallet और chain से match होता है:** जो payer पहले से किसी customer के
  wallets में है, उसे दोबारा नहीं जोड़ा जाता; नया payer उस wallet के साथ एक automatic customer बन
  जाता है।

### मर्चेंट फ़ीस: swaps पर `merchantFee` और सात टेबलों में एक वैकल्पिक कॉलम

- **नया, additive:** `POST /v1/swaps` (Stellar), `/v1/swaps/quote`,
  `POST /v1/cross-chain-swaps` और उसके quote पर `merchantFee`; देखें **मर्चेंट फ़ीस**।
  जवाबों में एक `merchantFee` जुड़ता है जो null हो सकता है (quotes में `fee` के पास)। बिना
  फ़ीस का अनुरोध ठीक वही बनाता है जो पहले बनाता था।
- **Migration `20261026150000_merchant_fee`:** `payment_intent`, `swap`, `chain_swap`,
  `cross_chain_swap`, `liquidity_pool_operation`, `zk_payment` और `usdt0_transfer` में
  एक वैकल्पिक JSONB कॉलम `merchantFee`। कोई backfill नहीं: मौजूदा पंक्तियाँ बिना फ़ीस पढ़ी
  जाती हैं।
- **नया error code `merchant_fee_unsupported`** (400): Solana या Monad swap पर मर्चेंट
  फ़ीस।
- **Stellar payment links भी `merchantFee` लेते हैं** (`POST /v1/payment-intents/tx` और
  `/pay`; `pay` link को `amount` चाहिए)। Solana और Monad links
  `merchant_fee_unsupported` लौटाते हैं। जवाबों और सार्वजनिक link में `merchantFee`
  जुड़ता है; सार्वजनिक link में `payerAccountRequired` भी।
- **नया रूट `POST /v1/payment-links/{id}/transaction`** (`@Public()`): फ़ीस वाले Stellar
  link का भुगतानकर्ता जिस envelope पर हस्ताक्षर करता है। **Deploy step:**
  `/v1/payment-links/*` के लिए APISIX का keyless रूट `POST` की अनुमति दे (और उसका CORS
  plugin `Content-Type` के साथ `POST`), वरना checkout इसे नहीं बना सकता।
- **नया variable `PAYMENT_LINK_CHECKOUT_URL`** (डिफ़ॉल्ट
  `https://payments.cosmospay.lat`): ऐसे links का `uri` कहाँ जाता है।
- **Solana payment links भी `merchantFee` लेते हैं** (`amount` के साथ): link नए keyless रूट
  `GET` / `POST /v1/payment-links/{id}/solana-pay` (`@Public()`, हर address का budget) पर
  Solana Pay transaction request है, जिसे gateway का keyless payment-links रूट परोसता है।
  **नया variable `PAYMENT_LINK_API_URL`** (डिफ़ॉल्ट `WALLET_AUTH_PUBLIC_BASE_URL`)।
- **Monad payment links भी `merchantFee` लेते हैं** deposit addresses के साथ: नया contract
  `contracts/PaymentSplitForwarder.sol` (artifact `src/evm/payment-split-forwarder.artifact.ts`,
  `npm run contracts:compile` से, बिना बदले PaymentForwarder के साथ)। Migration
  `20261026190000_evm_deposit_merchant_fee` `evm_deposit_address` में `feeWallet` और
  `merchantFee` जोड़ता है (हर मौजूदा address पर null, जो PaymentForwarder ही रहता है)।
- **Solana swaps भी `merchantFee` लेते हैं**: फ़ीस का transfer Jupiter के transaction में जोड़ा
  जाता है (`src/solana/solana-message.ts` v0 transaction पढ़ता और फिर से लिखता है; lookup
  tables Solana RPC से पढ़ी जाती हैं)। Monad swaps अब भी `merchant_fee_unsupported` लौटाते हैं।
- **निजी भुगतान भी `merchantFee` लेते हैं**: फ़ीस की wallet को एक तीसरा confidential transfer।
  `POST /v1/zk-checkout/{id}/confirm` `merchantFeeTxHash` लेता है (ठीक तब ज़रूरी जब payment पर
  मर्चेंट फ़ीस हो); नया error code `merchant_fee_transfer_mismatch`; responses में `merchantFee`
  जुड़ता है, और owner के view में `merchantFeeTxHash` भी। Migration
  `20261026210000_zk_payment_merchant_fee_tx` `zk_payment` में nullable, unique
  `merchantFeeTxHash` जोड़ता है।
- **शून्य तक गोल होने वाली मर्चेंट फ़ीस अस्वीकार होती है**, हर operation पर
  (`400 invalid_amount`); Stellar पर पहले वह शून्य का payment बनाती थी।
- **Liquidity operations भी `merchantFee` लेते हैं** (`POST /v1/liquidity-pools/deposit` और
  `/withdraw`): हर asset का `bps`, उसी transaction में हर asset के लिए एक payment; `fixed`
  अस्वीकार होता है। Responses और webhooks में `merchantFee` जुड़ता है, जिसके `amountB` /
  `assetB` asset B का हिस्सा हैं।
- **Monad swaps भी `merchantFee` लेते हैं**, जब `KURU_MERCHANT_FEE_ROUTER` किसी deployed
  `contracts/MerchantFeeSwapRouter.sol` का नाम देता है (artifact
  `src/evm/merchant-fee-swap-router.artifact.ts`)। **Deploy step:** artifact का bytecode और
  उसके बाद Kuru Flow के router का address 32-byte word के रूप में, किसी भी account से deploy
  करें (contract का कोई owner नहीं है), और variable set करें। ऐसे swap की wallet router को
  approve करती है, Kuru को नहीं। इसके बिना Monad swaps अब भी `merchant_fee_unsupported` लौटाते हैं।
- **USDT0 transfers भी `merchantFee` लेते हैं**, जब `USDT0_FEE_WRAPPER` किसी deployed
  `contracts/soroban/usdt0-fee-wrapper` का नाम देता है (wasm crate के बगल में committed, जिसे
  `USDT0_FEE_WRAPPER_WASM_SHA256` pin करता है)। **Deploy step:** USDT0 section का
  `stellar contract deploy` command, फिर variable set करें। Responses में `merchantFee` जुड़ता है।
  इसके बिना `merchant_fee_unsupported`।
- **USDT0 transfers पर plan commission लगता है**, fee wrapper के ज़रिए (`USDT0_FEE_WRAPPER`,
  जिसका `send` fees की list लेता है): `amount` का `feeBps`, `STELLAR_SWAP_FEE_WALLET` को, जिस पर
  USDT0 trustline होनी चाहिए। Migration `20261026230000_usdt0_commission` `usdt0_transfer` में
  `feeBps`, `feeAmount` और `feeWallet` जोड़ता है; transfers और quotes इन्हें लौटाते हैं। Wrapper के
  बिना, पहले की तरह कोई commission नहीं।

### Lists key के network का पालन करती हैं; dashboard reads cache होते हैं

- **हर list उसी network तक सीमित है जिसे key target करती है** (API व्यवहार का सुधार):
  `GET /v1/payment-intents`, `/v1/swaps` (`?chain=` के साथ भी), `/v1/cross-chain-swaps`,
  `/v1/usdt0/transfers`, `/v1/liquidity-pools/operations` और `/v1/zk-payments` केवल key के
  network की rows लौटाते हैं, page में भी और `total` में भी, जैसा `/v1/summary` हमेशा करता
  था। Production key अब test network के payment intents नहीं देखती (Production पर dashboard
  उन्हें list करता था), और sandbox key mainnet वाले नहीं। Solana और Monad swaps,
  cross-chain swaps और USDT0 transfers केवल mainnet पर होते हैं, इसलिए sandbox key कोई
  list नहीं करती। किसी row को उसकी id से पढ़ना नहीं बदला।
- **`/v1/summary`, `/v1/summary/series` और `/v1/balances` हर consumer और network के लिए
  `ANALYTICS_CACHE_TTL_MS` तक दोबारा इस्तेमाल होते हैं** (default 10 s; `0` इसे बंद करता है),
  और एक साथ आने वाली एक जैसी calls एक ही गणना साझा करती हैं। कोई आंकड़ा नए payment को इतने
  समय तक देर से दिखा सकता है, और हर replica का अपना cache होता है। Logs cache नहीं होते।
- **NEAR Intents की token list boot पर fetch होती है और background में refresh होती है**:
  पाँच मिनट के TTL के बाद मौजूदा list (एक घंटे तक) दी जाती है जबकि एक fetch उसे बदलता है,
  इसलिए USD आंकड़े और cross-chain asset list अब हर पाँच मिनट में लगभग 0.8 s 1Click का
  इंतज़ार नहीं करते। `NEAR_INTENTS_TOKENS_PREFETCH=false` boot fetch छोड़ देता है। कोई
  migration नहीं।
- **`GET /v1/summary/series` अब एक `zkPayments` हिस्सा लौटाता है**: हर अंतराल में निजी भुगतान
  (`count`, `succeeded`, `expired`, `volume`, `volumeUsd`) और दोनों विंडो में (साथ में
  `fees` और `feesUsd`), बाकी हर हिस्से की तरह key के नेटवर्क पर। राशियाँ XLM में हैं और XLM के
  मूल्य पर आँकी जाती हैं; `expired` समय-सीमा पार कर चुके लंबित भुगतान को गिनता है, जैसे उनका हर
  पठन करता है। केवल जोड़: कोई फ़ील्ड बदला या हटाया नहीं गया। कोई माइग्रेशन नहीं।

### डैशबोर्ड: USD में settled volume

- **`GET /v1/summary` और `GET /v1/summary/series` settled volume को USD में आंकते हैं।**
  `volume` पहले की तरह हर asset की राशि जोड़ता है; उसके साथ `/v1/summary` हर `volume`
  पंक्ति पर `amountUsd` और साथ में `volumeUsd` व `unpriced` लौटाता है, और series हर
  payments bucket पर `volumeUsd` तथा `totals` और `previous` पर `volumeUsd` व
  `unpriced` लौटाती है। यह केवल जोड़ है: कोई field बदला या हटाया नहीं गया।
- **हर asset को NEAR Intents के मौजूदा reference price पर आंका जाता है** (उसकी token
  list, वही जो `GET /v1/cross-chain-swaps/assets` पढ़ता है, कुछ मिनट cache में): आज के
  भाव पर एक अनुमानित आंकड़ा, हर भुगतान के दिन का भाव नहीं। mainnet token का भाव केवल उसके
  contract से तय होता है (Stellar पर उसका code और issuer), इसलिए जो token NEAR Intents
  list नहीं करता वह `unpriced` में गिना जाता है; sandbox भुगतान को उसके mainnet हमनाम
  की तरह आंका जाता है (testnet XLM, XLM के भाव पर)।
- **कीमतें डैशबोर्ड को कभी विफल नहीं करतीं।** अगर NEAR Intents की list 2.5 s
  (`USD_PRICES_WAIT_MS`) में नहीं पढ़ी जा सके, तो USD fields null होते हैं (बिना गतिविधि
  वाला bucket `"0.00"` ही रहता है) और बाकी सब पहले की तरह जवाब देता है। कोई migration
  नहीं, कोई नया variable नहीं; जो deployment `NEAR_INTENTS_BASE_URL` पर बाहर जाने वाली
  calls रोकता है, उसे USD fields null मिलते हैं।

### USDT0 transfers, और एक swap का public read

- **`/v1/usdt0` के तहत नए routes** (`swaps:read` / `swaps:write`): LayerZero के OFT के
  ज़रिए Stellar से 21 EVM networks तक भेजा गया USDT0, सिर्फ़ mainnet। ये क्या करते हैं,
  यह [Stellar से USDT0](#stellar-से-usdt0-layerzero) में है। कोई मौजूदा response नहीं
  बदला।
- **`GET /v1/swaps/{id}` और `GET /v1/cross-chain-swaps/{id}` अब साझा public key को,
  record token के साथ, स्वीकार करते हैं**, ताकि बिना account के बना swap अपनी status पर
  नज़र रख सके। उस key पर create अब `publicToken` लौटाता है; ये दोनों reads,
  `GET /v1/usdt0/transfers/{id}` और `POST /v1/usdt0/transfers/{id}/submit` को यह
  `X-Record-Token` में चाहिए (वरना वे `404` लौटाते हैं)। **Breaking नहीं:**
  `POST /v1/swaps/{id}/submit` और `POST /v1/cross-chain-swaps/{id}/deposit`, जिन्हें
  wallet पहले से public key के साथ call करता है, गलत token अस्वीकार करते हैं लेकिन token न
  हो तो अब भी स्वीकार करते हैं, और उसे deprecation के रूप में log करते हैं। Wallets को
  create response से `X-Record-Token` भेजना शुरू करना चाहिए; जब वे ऐसा करने लगें, तो
  `PUBLIC_RECORD_TOKEN_REQUIRED_ON_LEGACY=true` सेट करें, और तब इन दोनों routes को भी यह
  चाहिए होगा। Private keys पर कोई असर नहीं है, और `GET /v1/swaps` और
  `GET /v1/cross-chain-swaps` public key के लिए बंद रहते हैं। Deploy step: gateway के
  CORS `allow_headers` में `X-Record-Token` जोड़ें।
- **Migration `20261025210000_usdt0_transfers`** `usdt0_transfer` table और
  `Usdt0TransferStatus` enum बनाता है; कुछ भी दोबारा नहीं लिखा जाता। नए build के traffic
  serve करने से पहले `migrate deploy` चलाएँ।
- **नया variable `STELLAR_RPC_URL_MAINNET`**, वैकल्पिक: Stellar mainnet का Soroban RPC।
  Unset होने पर service Gateway.fm का public endpoint इस्तेमाल करती है, जो rate limited
  है; production में किसी प्रदाता का endpoint सेट करें।
- **`GET /v1/summary/series` USDT0 transfers को swaps की तरह गिनता है**, एक नए kind
  `usdt0` के रूप में (`swaps.totals.byKind` में और हर swap आँकड़े में), और अब liquidity
  operations और webhook deliveries के लिए भी `buckets` देता है; नीचे series वाला नोट
  देखें। USDT0 transfers अभी कोई webhook event emit नहीं करते।

### Swaps: transaction वह trustline जोड़ता है जो उसके source के पास नहीं है

- **Stellar पर `POST /v1/swaps` अब उस `source` को मना नहीं करता जो खरीदे जा रहे
  asset पर trust नहीं करता।** जब destination ही `source` हो (default), तो envelope
  उस asset के `changeTrust` से शुरू होता है, fee payment और path payment से पहले,
  और एक ही signature दोनों को cover करता है। पहले जवाब `400 trustline_missing`
  था। बिना trustline वाला कोई दूसरा `destination` अब भी `400 trustline_missing` से
  मना किया जाता है, और message अब बताता है कि उसे सिर्फ़ वही account जोड़ सकता है
  (cross-chain swap के Stellar `recipient` के लिए भी यही)।
- **नया response field `trustline`** (`{ code, issuer }` या `null`), उस swap पर जो
  create, single read और submit लौटाते हैं: वह asset जिसके लिए transaction
  trustline जोड़ता है। यह stored envelope से पढ़ा जाता है, इसलिए इस release से पहले
  बने swaps `null` लौटाते हैं और idempotent replay ठीक पहली call जैसा जवाब देता है।
  `GET /v1/swaps` इसे नहीं देता, `qr` की तरह।
- **नया refusal `400 insufficient_balance`** जब वह trustline जोड़ने से swap के भेजे
  XLM और network fee के बाद `source` अपने नए minimum balance (0.5 XLM का एक और base
  reserve) से नीचे चला जाए। liquidity deposit की balance जाँच अब sponsorships और
  open offers में रुके XLM को भी गिनती है, जैसे network गिनता है।
- **`POST /v1/payment-intents/tx` उस issued asset को मना करता है जिस पर उसका
  `destination` trust नहीं करता**, `400 trustline_missing` के साथ (पहले documented,
  कभी लागू नहीं), और यह जानने के लिए Horizon से destination का account पढ़ता है। कोई
  migration या नया variable नहीं।

### निजी भुगतान: एक नया module, एक नई table और एक webhook event

- **नए routes** `/v1/zk-payments` (`payments:read` / `payments:write`) और बिना key वाले
  `/v1/zk-checkout` (`@Public()`) के तहत: Cosmos Pay के confidential token पर
  confidential payments, फ़िलहाल सिर्फ़ testnet। ये क्या करते हैं, यह
  [निजी भुगतान](#निजी-भुगतान-stellar-पर-गोपनीय-राशियाँ) में है। कोई मौजूदा response नहीं
  बदला।
- **Migration `20261025180000_zk_payments`** `zk_payment` table और `ZkPaymentStatus`
  enum बनाता है, और `WebhookEventType` में `ZK_PAYMENT_SUCCEEDED` जोड़ता है; कुछ भी
  दोबारा नहीं लिखा जाता। नए build के traffic serve करने से पहले `migrate deploy` चलाएँ।
- **नया webhook event `ZK_PAYMENT_SUCCEEDED`**, बाकी settlement events की तरह durable।
  हर event को subscribe करने वाले endpoint को यह मिलता है; explicit list वाले endpoint को
  तब तक नहीं, जब तक यह event उस list में न जोड़ा जाए।
- **नए variables**, सभी वैकल्पिक: `ZK_PAYMENTS_TESTNET_*` set `dev` keys के लिए यह feature
  चालू करता है (`npm run zk:deploy-testnet` इसे लिखता है), और boot आधे configure किए गए
  set को अस्वीकार करता है। `ZK_PAYMENTS_MAINNET_*` मौजूद है और unset रहता है।
- **नई dependency** `stellar-confidential-token-sdk`, उसकी GitHub repository के एक
  commit पर pinned (यह npm पर नहीं है); `npm ci` उसकी `prepare` script से उसका `dist/`
  build करता है। Server इसे lazily load करता है, निजी भुगतान की पहली request पर।
- **Deploy step:** `/v1/zk-checkout/*` को APISIX के keyless route में जोड़ें, `GET` और
  `POST` के लिए CORS के साथ, `Retry-After` और `ratelimit-*` expose करते हुए, जैसा
  `/v1/payment-links/*` के लिए किया गया था।

### Customers: किसी भी chain पर account, और key के network पर stats

- **`POST /v1/customers` और `PATCH /v1/customers/{id}` पर `account` अब Solana या Monad
  address भी लेता है**, Stellar account के साथ-साथ, और उन्हें उनके shape से पहचाना जाता है।
  Monad address EIP-55 checksum के साथ store होता है, जैसे payment intents Monad payer को
  दर्ज करते हैं। Stellar account को अब अपना StrKey checksum पास करना होगा: ऐसा `G...`
  string जो सिर्फ़ उसके जैसा दिखता था, और जिसे पुराना pattern जाने देता था, `400` के साथ
  अस्वीकार होता है। कोई migration नहीं: stored accounts नहीं बदलते।
- **`GET /v1/customers` पर `payments`, `succeeded` और `total` सिर्फ़ उस network को गिनते
  हैं जिसे key target करती है** (`prod` → `public`, `dev` → `testnet`), और payer को किसी
  भी chain पर ढूँढते हैं। पहले वे दोनों networks जोड़ते थे, इसलिए sandbox key की list में
  mainnet payments दिखते थे; जिस consumer को दोनों पर भुगतान मिलता है, उसके आँकड़े घट
  सकते हैं।

### Dashboard series: payments के साथ swaps, liquidity और webhooks

- **नया route `GET /v1/summary/series`** (`payments:read`; `period` `day`, `week`,
  `month` या `year` है): वे आँकड़े जिन्हें dashboard का overview chart करता है, UTC
  buckets के 30 दिन, 12 हफ़्ते, 12 महीने या 5 साल (हफ़्ते सोमवार से शुरू होते हैं, बिना
  गतिविधि वाला bucket शून्य होता है), window के totals और ठीक पहले वाली window के
  totals के साथ, growth के लिए। Payments अपना settled volume और अलग-अलग payers साथ
  लाते हैं; हर तरह के swaps प्रति bucket गिने जाते हैं और kind के अनुसार बाँटे जाते हैं
  (Stellar DEX के लिए `dex`, Jupiter और Kuru Flow के लिए `chain`, NEAR Intents के
  लिए `crossChain`, LayerZero के ज़रिए Stellar से भेजे गए USDT0 के लिए `usdt0`);
  liquidity operations (`liquidity.buckets`: `count`, `succeeded`, `failed`) और
  webhook deliveries (`webhooks.buckets`: `deliveries`, `failed`) भी प्रति bucket गिने
  जाते हैं, उन्हीं buckets पर, अपनी window के totals के अलावा। यह सिर्फ़ Postgres में
  aggregate करता है: कोई migration नहीं, कोई नया variable नहीं, और कोई मौजूदा
  response नहीं बदला।
- **हर आँकड़े का scope key के अपने data जैसा है।** Payments, swaps और liquidity
  operations उस consumer के हैं, उस network पर जिसे उसकी key target करती है
  (`prod` → `public`, `dev` → `testnet`), इसलिए sandbox key कोई Solana, Monad या
  cross-chain swap और कोई USDT0 transfer नहीं गिनती: वे सिर्फ़ mainnet पर चलते हैं। Webhook deliveries
  consumer के हर endpoint की होती हैं, क्योंकि कोई endpoint किसी network का नहीं होता।
  `GET /v1/swaps`, `GET /v1/cross-chain-swaps` और `GET /v1/liquidity-pools/operations`
  network के अनुसार filter नहीं करते, इसलिए उनके totals series से बड़े हो सकते हैं।
- **Succeeded, failed और in progress हर model के लिए एक table हैं**
  `src/analytics/analytics.constants.ts` में: failed या expired swap या operation
  failed गिना जाता है, और refunded cross-chain swap भी; delivered USDT0 transfer
  succeeded गिना जाता है; जो कुछ final नहीं है वह in progress है। `SwapStatus`,
  `CrossChainSwapStatus` या `Usdt0TransferStatus` का नया value तब तक compile नहीं होता
  जब तक उसे वहाँ map न किया जाए।

### क्रॉस-चेन swaps: NEAR Intents का हर network, और nullable `depositUri`

- **`originChain` और `destinationChain` 35 network ids लेते हैं**: `stellar`,
  `solana` और `monad` पहले की तरह, और बाकी के लिए 1Click के codes (`eth`, `base`,
  `arb`, `op`, `bsc`, `pol`, `avax`, `gnosis`, `bera`, `scroll`, `xlayer`, `abs`,
  `plasma`, `hood`, `hypercore`, `btc`, `ltc`, `doge`, `bch`, `dash`, `zec`, `xrp`,
  `tron`, `ton`, `near`, `sui`, `aptos`, `movement`, `starknet`, `cardano`, `aleo`,
  `fogo`)। मौजूदा requests और stored rows नहीं बदलतीं; `recipient` और `refundTo` को
  नामित network के सामने validate किया जाता है, और हर cross-chain response में chain
  enum बढ़ता है।
- **`depositUri` `null` हो सकता है** cross-chain swap responses और
  `CROSS_CHAIN_SWAP_*` webhooks में, किसी ऐसे network पर जिसका कोई wallet-link
  standard नहीं है; तब `qr` `depositAddress` को encode करता है। जो client
  `depositUri` को बिना जाँचे खोलता है, उसे `null` संभालना होगा।
- **एक ही network के भीतर की जोड़ी अब हर दूसरे network पर quote होती है** (`eth` →
  `eth`)। Stellar, Solana और Monad अब भी `400` लौटाते हैं और `/v1/swaps` की ओर भेजते
  हैं।
- **`GET /v1/cross-chain-swaps/assets` हर network के tokens list करता है**, हर एक
  दो नए fields के साथ: `chainName` और `priceUsd` (सिर्फ़ indicative, ज़्यादा से
  ज़्यादा कुछ मिनट पुराना, pricing के लिए कभी इस्तेमाल नहीं होता)। जो client अज्ञात
  response fields को अस्वीकार करता है, उसे contract से फिर से generate करना होगा।
- **Migration `20261025120000_cross_chain_deposit_uri_nullable`**
  `cross_chain_swap.depositUri` से `NOT NULL` हटाता है; कुछ भी दोबारा नहीं लिखा जाता।
  नए build के traffic serve करने से पहले `migrate deploy` चलाएँ: वह वहाँ `null` लिखता
  है।

### Payment intents: हर intent के लिए एक checkout design

- **नया वैकल्पिक field `checkoutTheme`** (`classic`, `split`, `ticket` या `card`)
  `POST /v1/payment-intents/tx`, `POST /v1/payment-intents/pay` और
  `PATCH /v1/payment-intents/{id}` पर, और हर payment-intent response तथा
  `GET /v1/payment-links/{id}` में। यह additive है: इसके बिना request पहले जैसा ही
  व्यवहार करता है, और हर मौजूदा intent `classic` जवाब देता है। जो client अज्ञात
  response fields को अस्वीकार करता है, उसे contract से फिर से generate करना होगा।
- **Migration `20261024120000_payment_intent_checkout_theme`** एक nullable column
  जोड़ता है, `payment_intent.checkoutTheme`; कुछ भी दोबारा नहीं लिखा जाता। नए build के
  traffic serve करने से पहले `migrate deploy` चलाएँ: हर payment-intent read इस column
  को select करता है।

### Payment links: hosted checkout pages के लिए एक public read

- **नया route `GET /v1/payment-links/{id}`** (`@Public()`): एक payment intent, जैसा payer
  उसे देख सकता है, `https://payments.cosmospay.lat/<id>` के checkout के लिए। यह क्या
  लौटाता है और क्यों, यह API section में है। कोई migration नहीं, कोई नया variable नहीं,
  और कोई मौजूदा response नहीं बदला।
- **Deploy step:** `/v1/payment-links/*` को APISIX के keyless route में जोड़ें (बिना
  `key-auth`) और उस route के CORS plugin में `GET` के लिए
  `https://payments.cosmospay.lat` को अनुमति दें, `Retry-After` और `ratelimit-*` expose
  करते हुए। Route के बिना page को `401` मिलेगा; CORS के बिना browser हर जवाब छोड़ देता
  है।

### `X-Cosmos-Internal` में gateway secret का MAC होना ज़रूरी है

- **केवल `X-Cosmos-Internal: 1` अस्वीकार किया जाता है।** `/v1/admin` इसका जवाब `403 admin_console_only` से देता है, और caller को अब कहीं भी internal नहीं माना जाता: उस पर per-consumer rate limits लागू होते हैं, और request log में उसकी rows चिह्नित नहीं होतीं। header में अब `v1.<unix seconds>.<hex>` होता है — `APISIX_GATEWAY_SECRET` से keyed एक HMAC-SHA256, जो सर्वर की घड़ी से पाँच मिनट के भीतर स्वीकार होता है (`src/admin/console-marker.ts`)।
- **जो ops scripts `/v1/admin` को सीधे कॉल करती हैं, उन्हें हर कॉल पर marker बनाना होगा।** नीचे `ADMIN_API_CREDENTIALS` वाली entry के अंत में दिया `openssl` + `curl` snippet यही करता है।
- **सर्विस और developer platform को एक साथ deploy करें।** marker अब कंसोल बनाता है। इस सर्विस के सामने पुराना कंसोल हर admin कॉल पर `403` पाता है; पुरानी सर्विस के सामने नया कंसोल काम करता रहता है, क्योंकि पुरानी सर्विस `0`, `false`, `no` और `off` के अलावा कोई भी मान स्वीकार करती है। अगर दोनों एक साथ नहीं जा सकते, तो पहले developer platform deploy करें।
- **कोई नया environment variable नहीं।** MAC `APISIX_GATEWAY_SECRET` से keyed है, जिसे सर्विस और कंसोल पहले से साझा करते हैं।

### Receiver फ़ील्ड और admin सूची queries अब अधिक सख़्त

- **`POST /v1/kyc/receivers` और `PUT /v1/kyc/receivers/{id}` ग़लत रूप वाले पहचान फ़ील्ड को `400` से अस्वीकार करते हैं।** `country` और `id_doc_country` (शीर्ष स्तर पर और `owners[]` में) बड़े अक्षरों में ISO 3166-1 alpha-2 कोड होने चाहिए (`US`, `us` या `USA` नहीं); `date_of_birth` (शीर्ष स्तर पर और `owners[]` में) और `formation_date` offset वाले ISO 8601 date-time होने चाहिए (`1985-04-12T00:00:00.000Z`, `1985-04-12` नहीं); `owners[].ownership_percentage` 0 से 100 के बीच की संख्या होनी चाहिए; `website` credentials के बिना एक absolute `http`/`https` URL होना चाहिए। पहले इनमें से हर एक जैसा लिखा गया वैसा ही सहेजा जाता था और समीक्षा के बाद, receiver को enable करते समय ही BlindPay पर विफल होता था।
- **`/v1/admin` सूची queries अब validate होती हैं।** उस सूची के लिए अज्ञात `status`, 1–200 से बाहर `take`, ऋणात्मक `skip` या ऐसा parameter जिसे route स्वीकार नहीं करता, अब `400` है; पहले अमान्य `status` database तक पहुँचकर `500` के रूप में लौटता था। Defaults नहीं बदले (`take=50`, `skip=0`)।
- **Receivers, payins और payouts के admin reads अब फ़ील्ड की एक स्पष्ट सूची लौटाते हैं।** फ़ील्ड वही हैं जो पहले लौटते थे; इन tables में बाद में जोड़ा गया column तब तक नहीं लौटेगा जब तक उसे सूची में न जोड़ा जाए।

### BlindPay: provider call से पहले rows, और हर भुगतान के लिए एक ही completion

- **Migration `20261006120000_blindpay_pending_rows`** `payin.blindpayId` और
  `payout.blindpayId` को nullable बनाता है, दोनों में `executionKey` (unique) और
  `lastCheckedAt` जोड़ता है, और `blindpay_webhook_event` में `environment`,
  `blindpayId`, `appliedAt` और `lastAttemptAt` जोड़ता है। मौजूदा delivery rows को
  applied चिह्नित किया जाता है।
- **किसी response का आकार नहीं बदलता।** जो rows अभी provider id का इंतज़ार कर रही
  हैं (`pending_provider`, `provider_unconfirmed`) उन्हें tenant routes नहीं लौटाते;
  admin lists `/v1/admin/payins` और `/v1/admin/payouts` उन्हें `blindpayId: null` के
  साथ दिखाती हैं।
- **`PAYIN_COMPLETED` और `PAYOUT_COMPLETED` deduplicate होते हैं**, बाकी terminal
  events की तरह: नए `svix-id` के साथ दूसरी completion अब नए `evt_` वाला दूसरा event
  नहीं बनाती। BlindPay के बाकी events तभी दोबारा भेजे जाते हैं जब row सच में बदली हो।
- **BlindPay reconciler settlement observer के साथ चलता है** (`OBSERVER_ENABLED`);
  observer बंद करने से यह भी बंद हो जाता है।

### Payment intents: एक transaction सभी tenants में केवल एक intent को settle करता है

- **Migration `20261006130000_payment_settlement`** `payment_settlement` जोड़ता है और हर SUCCEEDED intent से उसे backfill करता है। जहाँ एक hash पहले ही कई intents को settle कर चुका है, वहाँ सबसे पुराना intent claim रखता है; migration फ़ाइल में वह query है जो बाकी intents को समीक्षा के लिए सूचीबद्ध करती है।
- **जो transaction पहले ही किसी payment intent को — किसी भी consumer के — settle कर चुका है, वह अब दूसरे को settle नहीं करता।** `POST /v1/payment-intents/{id}/validate` और `status: SUCCEEDED` के साथ `PATCH /v1/payment-intents/{id}` `409 transaction_already_settled` लौटाते हैं और intent को जैसा था वैसा छोड़ देते हैं। Destination किसी consumer से बंधा नहीं है और memo caller चुनता है, इसलिए कोई दूसरा tenant — या shared public key के तहत कोई भी caller — किसी intent की हूबहू नकल कर सकता था और उसके payer के transaction से settle हो सकता था। Observer ऐसे match को भुगतान नहीं मानता: intent PENDING रहता है और बिना भुगतान के expire होता है।
- **भुगतान उस सबसे पुराने intent को जाता है जिसे वह pay करता है।** जब transaction किसी दूसरे consumer के पुराने intent को भी pay करता है, तो intent को वही `409 transaction_already_settled` मिलता है, इसलिए original के बाद बनी copy हार जाती है, भले ही उसका settlement पहले चले, और original अपने अगले pass पर settle होता है। Original से *पहले* बनी copy जीतती है, लेकिन केवल तब तक जब तक वह खुली है: EXPIRED intent किसी से ऊपर नहीं होता, इसलिए copy के expire होते ही original settle हो जाता है। ऐसी copy बनाने के लिए original का memo पहले से पता होना चाहिए, इसलिए order numbers जैसे अनुमान लगाने योग्य memo भेजने के बजाय memo इस सेवा को बनाने दें (`memo` छोड़ दें)। इस नियम का दूसरा पहलू: original के expire होने के बाद आया भुगतान किसी नई copy को जा सकता है जो expire नहीं हुई है। Monad पर यह उस copy को भी कवर करता है जिसका भुगतान किसी दूसरे intent के deposit address पर हुआ, जिसे relayer के forward ने अलग hash से settle किया। Settlement को केवल वही rival मना करता है जिसके भुगतान की पुष्टि chain करती है, rivals की गिनती कभी नहीं, और rival को वही भुगतान बताना चाहिए (Stellar पर memo, destination, asset और amount)। **Relayer के बिना Monad अपवाद है:** direct भुगतान में intent का अपना कुछ नहीं होता — destination, token और amount सार्वजनिक हैं — इसलिए एक ही address और amount वाले दो direct-mode intents में भेद नहीं किया जा सकता और उन्हें उम्र से क्रम नहीं दिया जाता; जो पहले settle होता है वही भुगतान लेता है। Monad पर relayer के deposit addresses और Stellar पर सेवा द्वारा बनाए गए memos का उपयोग करें।
- **`DELETE /v1/payment-intents/{id}` `409 operation_in_flight` लौटाता है** जब intent का status उसे पढ़ने और delete करने के बीच बदल जाता है, आमतौर पर इसलिए कि उसका अभी भुगतान हुआ है। पहले वह फिर भी delete हो जाता था।

### Wallet साइन-इन: रिकवर किए गए wallet के signers अब `STELLAR_NETWORK` का पालन करते हैं

- **`WALLET_AUTH_SIGNERS_HORIZON_URL` अब डिफ़ॉल्ट रूप से `STELLAR_NETWORK` के Horizon का उपयोग करता है** (`STELLAR_HORIZON_URL_PUBLIC` / `STELLAR_HORIZON_URL_TESTNET`, वरना SDF का), हमेशा पब्लिक नेटवर्क का नहीं। इसे तब पढ़ा जाता है जब SEP-30 से रिकवर किया गया wallet `POST /v1/wallet/auth/finish` को उस key से साइन करता है जिसने उसकी master key की जगह ली। testnet deployment पर यह lookup mainnet पर जाता था, खाता नहीं मिलता था, और हर रिकवर किए गए wallet का साइन-इन `400 wallet_signature_invalid` लौटाता था।
- **`WALLET_RECOVERY_SPONSOR_NETWORK_PASSPHRASE` और `WALLET_RECOVERY_SPONSOR_HORIZON_URL` भी इसका पालन करते हैं**, ताकि sponsor उसी ledger पर खाता पढ़े।
- **Deploy चरण:** `STELLAR_NETWORK` का डिफ़ॉल्ट `testnet` है। जो deployment mainnet wallets को सर्व करता है और इसे सेट नहीं करता (API keys हर request पर नेटवर्क चुनती हैं), उसे अब `STELLAR_NETWORK=public`, या ये तीनों वेरिएबल, स्पष्ट रूप से सेट करने होंगे। वरना रिकवर किए गए mainnet wallets साइन-इन नहीं कर पाएँगे, और कॉन्फ़िगर किया गया sponsor testnet transactions बनाएगा।
- **हमेशा सिर्फ़ एक ledger पढ़ा जाता है।** दोनों को जाँचने से दूसरे नेटवर्क पर उसी address में जोड़ी गई key इस नेटवर्क के लिए साइन कर सकती।

### वॉलेट बैकअप: ईमेल से रिकवरी का दरवाज़ा, दोनों रिकवरी सर्वरों के पास

- **माइग्रेशन `20261004120000_recovery_backup_shares`** `recovery_backup_share` जोड़ता है। इसे केवल
  रिकवरी सर्वर (`RECOVERY_ROLE`) लिखता है; माइग्रेशन दोनों पर चलाएँ।
- **रिकवरी सर्वरों पर नए रूट:** `PUT`, `GET` और `DELETE /v1/sep30/shares/{address}`, बाकी SEP-30 की
  तरह `@Public()`, और उसी बिना-key वाले रूट से परोसे जाते हैं। वॉलेट एक रैंडम key को दो हिस्सों में
  बाँटता है, खाते के SEP-10 टोकन से हर सर्वर को एक हिस्सा देता है, और बैकअप की डेटा key को पूरी key
  के नीचे `recovery` दरवाज़े के रूप में सील करता है। दोनों सर्वरों के सामने ईमेल साबित करने पर
  (Authentik का ID टोकन, या हर सर्वर का अपना ईमेल कोड) दोनों हिस्से वापस मिलते हैं: बैकअप खुल जाता है
  और व्यक्ति नया पासवर्ड रखता है। सीड — और हर चेन का पता — बचा रहता है, SEP-30 के विपरीत, जो केवल
  Stellar खाता वापस लाता है।
- **इससे जुड़ने वाला भरोसा:** अकेले एक सर्वर के पास केवल रैंडम शोर है। दोनों सर्वर मिलकर, या जो
  इनबॉक्स पर नियंत्रण रखता है और दोनों सर्वरों से उसे स्वीकार करवा लेता है, इस दरवाज़े वाला बैकअप खोल
  सकते हैं। दोनों को अलग इंफ्रास्ट्रक्चर पर और अलग `MAIL_*` प्रेषकों के साथ चलाएँ, जैसा SEP-30 पहले से
  माँगता है।
- **`GET /v1/sep30/shares` (बिना पते के) सिद्ध इनबॉक्स के अंतर्गत दर्ज हर आधा हिस्सा सूचीबद्ध करता है**,
  `GET /v1/sep30/accounts` की तरह `after` से पेज किया हुआ। जिसने एक ही ईमेल से कई वॉलेट का बैकअप लिया है,
  वह सबका पासवर्ड एक साथ भूलता है; अब हर सर्वर पर एक प्रमाण सिर्फ़ सबसे नए नहीं, बल्कि हर बैकअप को वापस लाता है।
  केवल पहचान टोकन से: किसी खाते का SEP-10 टोकन `403` पाता है, क्योंकि वह अपना एक हिस्सा पहले से पते से पा लेता है।
- **`isBackupBox` एक `v: 4` बॉक्स में एक `recovery` स्लॉट स्वीकार करता है**, कम से कम एक पासवर्ड या
  passkey स्लॉट के साथ। ऐसा बॉक्स अस्वीकार होता है जिसका एकमात्र दरवाज़ा `recovery` हो।
- **रिकवरी सर्वर का ईमेल कोड** अब उस इनबॉक्स को भी जाता है जिसके पास वहाँ केवल एक बैकअप हिस्सा है।

### Solana और Monad पर swaps: `/v1/swaps` पर `chain`, और एक नई table

- **Migration `20261003120000_chain_swaps`** `chain_swap` table जोड़ता है। मौजूदा कुछ
  नहीं बदलता: `chain` के बिना `/v1/swaps` byte-दर-byte पहले जैसा ही जवाब देता है।
- **`/v1/swaps` `chain` लेता है** (`stellar` | `solana` | `monad`) quote और create
  bodies में, और list में query parameter के रूप में। Solana और Monad के लिए create,
  एकल read और submit एक `ChainSwapEntity` लौटाते हैं (contract में `oneOf`)।
- **`POST /v1/swaps/{id}/submit`:** `signedTransaction` भेजने पर `signedXdr` अब
  अनिवार्य नहीं है। Stellar swap को इसकी अब भी ज़रूरत है, उसी message के साथ।
- **`/v1/cross-chain-swaps` अब एक ही chain वाली हर जोड़ी मना करता है** — पहले यह
  Solana → Solana और Monad → Monad को NEAR Intents से quote करता था — और `/v1/swaps`
  की ओर भेजता है।
- **Solana या Monad node का broadcast मना करना अब `400 transaction_rejected` है**,
  `502 provider_error` नहीं। इसमें Monad deposit forwarder का relayer भी शामिल है,
  जो पहले की तरह log करके दोबारा कोशिश करता है।
- **चालू करने से पहले:** `SOLANA_SWAP_FEE_WALLET` सेट करें और हर अपेक्षित output mint
  के लिए उसका token account बनाएँ, `MONAD_SWAP_FEE_WALLET` सेट करें, और production
  volume के लिए `KURU_API_KEY` लें।

### क्रॉस-चेन swaps: एक नया module, एक नई table और छह webhook events

- **Migration `20261002120000_cross_chain_swaps`** `cross_chain_swap` table जोड़ता है
  और `WebhookEventType` में छह values जोड़ता है: `CROSS_CHAIN_SWAP_CREATED`,
  `_UPDATED`, `_SUCCEEDED`, `_REFUNDED`, `_FAILED`, `_EXPIRED`। मौजूदा कुछ भी दोबारा
  नहीं लिखा जाता।
- **`/v1/cross-chain-swaps` के तहत नए routes**, जो `swaps:read` / `swaps:write`
  scopes दोबारा इस्तेमाल करते हैं; साझा public key assets, quote, create और deposit तक
  पहुँचती है, दोनों reads तक कभी नहीं।
- **चालू करने से पहले:** `NEAR_INTENTS_FEE_RECIPIENT` (एक NEAR account) सेट करें,
  वरना commission वाला हर plan `503 misconfigured` लौटाएगा, और `NEAR_INTENTS_API_KEY`
  सेट करें, वरना 1Click अपनी fee जोड़ता है और commission का आधा रख लेता है।
- **`provider_error` अब `400` भी है**: NEAR Intents का quote ठुकराना ("amount is too
  low for bridge") ऐसी चीज़ है जिसे caller बदल सकता है, इसलिए यह 1Click के कारण के साथ
  `400 provider_error` के रूप में आता है, जैसा BlindPay के 4xx के साथ पहले से होता था।
### Wallet backups: Argon2id और at-rest encryption

- **Deploy से पहले `WALLET_BACKUP_ENCRYPTION_KEY` सेट करें** (`openssl rand -base64 32`);
  इसके बिना sign-in door होने पर boot मना कर देता है। हर सहेजा गया box इससे दोबारा
  एन्क्रिप्ट होता है (AES-256-GCM, अपने `chain:address` से बंधा), इसलिए database का dump,
  replica या backup किसी के backup की कॉपी नहीं है। फिर एक बार **`npm run backups:reencrypt`**
  चलाएँ: यह पहले लिखी गई rows को एन्क्रिप्ट करता है। Rotation: पुरानी key को
  `WALLET_BACKUP_ENCRYPTION_PREVIOUS_KEYS` में ले जाएँ, नई सेट करें, script चलाएँ, पुरानी हटाएँ।
- **`v: 4` boxes स्वीकार होते हैं**: v3 का slot आकार, Argon2id password door के साथ
  (`kdf: "argon2id"`, `m` ≥ 19 MiB, `t` ≥ 2)। Wallet हर नया backup v4 (64 MiB, 2 passes) में
  सील करता है और restore करते समय केवल-password v2/v3 box को v4 में दोबारा सील करता है।
  v2 और v3 अब भी स्वीकार और दिए जाते हैं।
- **Wallet 12 अक्षरों का password माँगता है** जो आम न हो; मौजूदा passwords बदले जाने तक
  काम करते रहते हैं।
- **Database को खुद** storage स्तर पर encryption (disk / volume), एन्क्रिप्टेड backups और
  केवल इस सर्विस तक सीमित पहुँच चाहिए: at-rest key backup column की रक्षा करती है, बाकी
  rows की नहीं।

### Wallet backups: हर wallet का एक, login पर सभी restore

- **Migration `20261001120000_wallet_backups_per_wallet`** प्रति खाता एक backup के नियम को
  खाते के भीतर प्रति `(chain, address)` एक backup में बदलता है। मौजूदा rows जैसी हैं वैसी
  रहती हैं।
- **`POST /v1/wallet/auth/oauth/claim` और `email/verify` अब `backups` लौटाते हैं**, खाते के
  सभी boxes, सबसे नया पहले। `backup` उनमें से सबसे नया बना रहता है और deprecated है।
- **किसी दूसरे wallet के `backup` के साथ `POST /v1/wallet/auth/finish` उसे जोड़ देता है**; अब
  `backup_conflict` नहीं लौटाता। उसी wallet का box अपना box बदल देता है। `replaceBackup`
  स्वीकार किया जाता है और अनदेखा होता है। प्रति खाता अधिकतम 20 wallets; 21वाँ
  `400 wallet_backup_limit` है।

### Developer platform request path से बाहर

- **हटाए गए variables:** `WALLET_AUTH_CONSOLE_URL`, `WALLET_AUTH_CONSOLE_SECRET`,
  `RECOVERY_EMAIL_DELIVERY_URL`, `RECOVERY_EMAIL_DELIVERY_SECRET`। इन्हें अनदेखा किया
  जाता है।
- **Email door को अब चाहिए** `MAIL_FROM` + `MAIL_RESEND_API_KEY` / `MAIL_SMTP_*` (Resend पर verified
  sender) **और** `APISIX_ADMIN_URL` + `APISIX_ADMIN_KEY`। दोनों के बिना
  `GET /v1/wallet/auth/providers` `email: false` बताता है; provider से sign-in फिर भी
  callback पूरा करता है, लेकिन admin जोड़ी सेट होने तक `POST /v1/wallet/auth/finish`
  `503 misconfigured` लौटाता है। हर जोड़ी साथ में सेट होती है, वरना boot मना कर देता
  है।
- **जो recovery server email से codes भेजता था** वह `RECOVERY_EMAIL_CODES=true` और
  अपना `MAIL_*` सेट करता है। Recovery server पर `APISIX_ADMIN_KEY` boot रोक देता है।
- **नया route `GET /v1/public-key`** (`@Public()`), `PUBLIC_API_KEY_DEV` /
  `PUBLIC_API_KEY_PROD` से: public key के लिए platform ने जो values जारी कीं उन्हें
  कॉपी करें। Path को APISIX के keyless route में जोड़ें (बिना `key-auth`), वरना wallets
  को `401` मिलेगा।
- **Wallet keys अब `cosmos_wallet_<accountId>` के तहत रहती हैं**; platform द्वारा
  provision किए गए खातों के लिए ऊपर का section देखें। Response shapes नहीं बदले।
- **`backup` के बिना `POST /v1/wallet/auth/finish`** sign करने वाले wallet को खाते से जोड़ता है और उसकी keys लौटाता है: खाता किसी दूसरे wallet का backup रखता हो तब भी अब `backup_conflict` नहीं लौटाता, और खाते का `address` नहीं बदलता। `backup` के साथ कुछ नहीं बदला। Seed से import किया गया wallet अब इसी तरह Cosmos Pay से जुड़ता है।
- **`POST /v1/aliases/{name}/recovery` अब `payments:write` keys के लिए खुला है, साझा public key भी**, और केवल `{ accepted: true }` लौटाता है: यह सर्विस token खुद ईमेल करती है, इसलिए जवाब से `token`, `email` और `expiresAt` हट गए हैं और प्लेटफ़ॉर्म कंसोल अब इसमें शामिल नहीं है (यह रूट अब `403 admin_console_only` नहीं लौटाता)। `MAIL_*` चाहिए; उसके बिना रूट `503 misconfigured` लौटाता है।
- **कोई migration नहीं।**

### Solana और Monad; BlindPay और DeFindex native plugins बने

- **Migration `20260930120000_multichain`** `payment_intent`, `alias_address`,
  `alias_challenge`, `wallet_account` और `wallet_backup` में `chain` (डिफ़ॉल्ट
  `stellar`) जोड़ता है, साथ ही `payment_intent` में `assetDecimals`, `chainReference` और
  `chainCursor`, और alias address के unique index को
  `(aliasId, chain, network, address)` तक चौड़ा करता है। हर मौजूदा row Stellar रहती है;
  कुछ भी दोबारा नहीं लिखा जाता।
- **BlindPay (KYC, onramp, offramp) और DeFindex केवल तब दिए जाते हैं जब
  `PLUGINS_ENABLED` में `blindpay` / `defindex` हो।** जिस deployment में उनकी कुंजियाँ
  सेट थीं और वह slugs नहीं जोड़ता, वह `/v1/kyc`, `/v1/onramp`, `/v1/offramp`,
  `/v1/blindpay/webhooks`, `/v1/defindex` और `/v1/admin` के BlindPay routes खो देता है
  (404), और boot slug का नाम लेकर चेतावनी log करता है। deploy से पहले उदाहरण के लिए
  `PLUGINS_ENABLED=blindpay,defindex` सेट करें। इसके अलावा routes, scopes, tables और
  responses नहीं बदलते।
- **BlindPay के variables plugin के boot पर जाँचे जाते हैं**, env validation में नहीं:
  आधा-सेट instance अब भी boot रोकता है, पर केवल वहाँ जहाँ `blindpay` चालू है।
- **`GET /v1/admin/summary` में `fiat` केवल `blindpay` चालू होने पर होता है**, और
  `GET /v1/admin/consumers` तभी `blindpayReceivers`, `payins` और `payouts` गिनता है।
  Summary का `volume` Solana या Monad row को `<chain>:<asset>` लेबल देता है।
- **नए response fields** (जोड़े गए): payment intents पर `chain` और `chainReference`;
  alias addresses, resolutions और by-address rows पर `chain`; wallet backups पर
  `stellarAddress` के साथ `chain` और `address`; dashboard की `volume`, `recent` और
  balance rows पर `chain`, जो अब chain के अनुसार समूहित हैं — SOL और MON अब XLM में नहीं
  मिलते।
- **`txHash` हर chain का रूप स्वीकार करता है** `validate` और `PATCH` पर, और intent की
  chain से जाँचा जाता है (अन्यथा `400 validation_failed`)। केवल hex lowercase होता है;
  Solana signature जैसा आता है वैसा ही सहेजा जाता है।
- **`?chain=` के बिना alias resolution केवल Stellar पते लौटाता है।**
- **नए variables**, सभी वैकल्पिक (डिफ़ॉल्ट रूप से सार्वजनिक RPC):
  `SOLANA_RPC_URL_MAINNET`, `SOLANA_RPC_URL_DEVNET`, `SOLANA_RPC_TIMEOUT_MS`,
  `MONAD_RPC_URL_MAINNET`, `MONAD_RPC_URL_TESTNET`, `MONAD_RPC_TIMEOUT_MS`,
  `MONAD_LOG_BLOCK_RANGE`। Observer अब उन chains पर लंबित intents के लिए Solana और Monad
  से भी पूछता है।
- **Developer platform का `/wallet/console/provision`** अब `chain` और `address` पाता
  है, और Solana या Monad sign-in पर `stellarAddress: null`; wallets के इन chains को
  देने से पहले उसे यह स्वीकार करना होगा।
- **Monad deposit addresses** केवल `MONAD_RELAYER_PRIVATE_KEY` के साथ चालू होते हैं;
  migration `evm_deposit_address` भी बनाता है, और intents को `networkFee` मिलता है।
  कुंजी के बिना Monad intents पहले जैसे चलते हैं (merchant को सीधे भुगतान)।
- **APISIX में कोई बदलाव नहीं।**

### Plugins: एक नया module, दो नई tables और दो नए scopes

`/v1/plugins` नया है; कोई मौजूदा route या response नहीं बदला। Deploy के समय:

- **Migration `20260929120000_plugins`** `plugin_installation` और `plugin_record` बनाता
  है। कोई core table नहीं बदलती।
- **Scopes `plugins:read` और `plugins:write` नए हैं।** मौजूदा keys को ये नहीं मिलते और
  उन्हें `insufficient_scope` मिलता है; इन्हें developer platform से दें।
- **जब तक `PLUGINS_ENABLED` में कोई plugin न हो, कुछ नहीं चलता**, और तब भी केवल उन tenants
  के लिए जिन्होंने उसे install किया। `plugins/example` preinstalled और disabled है।
- **`typescript` अब runtime dependency है**: plugins का `index.ts` boot पर transpile होता
  है। इसे production installs से न हटाएँ।
- **Secret settings वाला plugin enable करने से पहले `PLUGINS_SECRET` set करें** — वरना
  boot मना कर देता है। `PLUGINS_TRUSTED_KEYS` support के अलावा signers जोड़ता है।
- **Build के साथ `plugins/` folder भी deploy करें।** Boot पर इसे working directory
  से पढ़ा जाता है, `dist/` के बगल में; जो deployment केवल `dist/` और `node_modules/`
  copy करता है वह कोई plugin serve नहीं करता, और enabled plugin boot रोक देता है।
- **Plugin enabled होने पर Node को `--no-node-snapshot` के साथ चलना चाहिए** — sandbox
  (`isolated-vm`, एक native module) को इसकी ज़रूरत है, वरना boot मना कर देता है। सभी npm
  scripts इसे देते हैं (`start`, `start:prod`, `test`, …); किसी और तरह शुरू किए गए
  process को इसे command में या `NODE_OPTIONS` में देना होगा।
- **APISIX में कोई बदलाव नहीं:** catch-all route पहले से `/v1/plugins` forward करता है।
- **नए error codes:** `plugin_not_installed`, `plugin_consent_mismatch`,
  `plugin_rejected`, `plugin_quota_exceeded`, `plugin_failed`।

### Pollar हटा दिया गया

`/v1/pollar` के नीचे सब कुछ हटा दिया गया है — OAuth bridge (`/v1/pollar/oauth/*`), wallet और
trustline provisioning (`/v1/pollar/wallets/*`) और `/v1/pollar/users` — साथ ही error codes
`pollar_identity_required`, `pollar_identity_mismatch` और `elevated_key_required`, और सभी
`POLLAR_*` variables। ये routes अब `404` लौटाते हैं।

- **Migration `20260927120000_remove_pollar`** `pollar_oauth_session` और
  `pollar_user_wallet` को हटाता है। इसे पलटा नहीं जा सकता: अगर आपको उनका इतिहास चाहिए, तो
  पहले दोनों tables का backup लें।
- **`/v1/pollar/*` के लिए APISIX routes हटाएँ**, खास तौर पर key-auth के बिना वाला callback
  route, और `POLLAR_*` variables हटा दें — उन्हें अनदेखा किया जाता है।
- **Keys पर अब भी `pollar:*` scopes हो सकते हैं।** अब कुछ भी उनकी जाँच नहीं करता।
- **Advisory lock ids `881_005` और `881_007` retire कर दिए गए हैं** और कभी दोबारा इस्तेमाल
  नहीं होते।
- **Wallets:** Cosmos Wallet अगली बार शुरू होने पर डिवाइस से कोई भी Pollar wallet हटा देता है।
  फंड Pollar के पास, उसी पते पर रहते हैं।

### सुरक्षा समीक्षा के सुधार

इनमें से अधिकांश किसी सही ढंग से व्यवहार करने वाले caller के लिए कुछ नहीं बदलते; deploy करने
से पहले "किसे पता चलेगा" कॉलम देखें।

| बदलाव | किसे पता चलेगा | क्यों |
| ------ | ----------- | --- |
| `POST /v1/aliases/:name/recovery` **केवल प्लेटफ़ॉर्म कंसोल** के लिए है: API key को `403 admin_console_only` मिलता है, और यह रूट प्रकाशित contract से हटा दिया गया | जिसने भी API key से recoveries शुरू की थीं | response में recovery token होता है, जो मालिक के mailbox पर नियंत्रण साबित करता है |
| `SUSPENDED` alias पर recovery पूरी करना `404` है | कोई वैध caller नहीं | suspension से पहले जारी हुआ token operator के hold को bypass कर सकता था |
| `@Public()` रूट (BlindPay webhook, health) `X-Consumer-Username` को अनदेखा करते हैं | डैशबोर्ड: वे requests अब anonymous के रूप में log होती हैं | उन रूट्स पर key-auth नहीं है, इसलिए header client से ही आता था |
| `AdminGuard` और `ConsoleOnlyGuard` द्वारा मना करना `warn` स्तर पर log होता है | Operators | Guards access log से पहले चलते हैं, इसलिए मना की गई requests का कोई निशान नहीं रहता था |
| दोनों `POST …/trustlines` रूट प्रति 10 मिनट 20 कॉल का एक `429` budget साझा करते हैं | थोक में trustlines जोड़ने वाली scripts | हर trustline operator के funding वॉलेट के 0.5 XLM lock करता है |
| `GET /v1/offramp/payouts/:id` अब `raw`, `consumerId`, `receiverId`, `quoteId`, `bankAccountId` या `updatedAt` नहीं लौटाता; virtual-account बनाने का response अब `raw`, `receiverId`, `consumerId` या `updatedAt` नहीं लौटाता | उन fields को पढ़ने वाले callers | `raw` BlindPay का सहेजा हुआ object है, जिसमें बैंक और लाभार्थी का डेटा है |
| `POST /v1/kyc/upload` 4 से अधिक text fields, 1 KiB से बड़े field, दूसरी फ़ाइल, या घोषित type से मेल न खाने वाले file bytes पर `400` लौटाता है | सही ढंग से upload भेजने वाला कोई नहीं | fields असीमित थे और type जाँच client के `Content-Type` पर भरोसा करती थी |
| `POST /v1/payment-intents/tx` और `/pay`: वही memo किसी भी अलग शर्त के साथ `409 idempotency_conflict` है। हूबहू retry अब भी सहेजा गया intent लौटाता है (`2` और `2.0` एक ही राशि हैं) | एक ही memo को अलग-अलग पेमेंट के लिए दोबारा इस्तेमाल करने वाले callers | साझा public key के तहत, किसी और के पहले बनाए memo से उसका intent लौटता था |
| `POST /v1/payment-intents/:id/validate` केवल उसी विफल tx के लिए `FAILED` करता है जो इस intent का अपना पेमेंट हो; कोई भी दूसरा विफल tx `valid: false` है और status नहीं बदलता। intent बनने से 60 s से अधिक पहले close हुआ tx अस्वीकार किया जाता है ("Transaction predates this payment intent") — validate पर, `PATCH {status: SUCCEEDED}` पर, और observer में | कोई वैध caller नहीं | कोई भी विफल ट्रांज़ैक्शन किसी intent को fail कर सकता था, और समान शर्तों वाला पुराना पेमेंट नए intent को settle कर सकता था |
| terminal intent पर `txHash` बदलने वाला `PATCH /v1/payment-intents/:id` `400 invalid_state_transition` है; write के साथ होड़ करने वाला status बदलाव `409 operation_in_flight` है | कोई वैध caller नहीं | यह `SUCCEEDED` intent के settlement के प्रमाण को दोबारा लिख सकता था |
| payment-intent observer प्रति tick प्रति consumer अधिकतम 10 intents का मिलान करता है और expired rows को कभी scan नहीं करता | observer throughput पर नज़र रखने वाले operators | एक consumer बाकी हर tenant के settlement में देरी कर सकता था |
| `POST /v1/swaps`, `/v1/liquidity-pools/deposit` और `/withdraw`: अलग request के साथ दोबारा इस्तेमाल की गई `Idempotency-Key` — अलग memo या slippage, दूसरा नेटवर्क, या withdrawal के लिए दोबारा इस्तेमाल की गई deposit key — `409 idempotency_conflict` है। अवैध asset, slippage या memo वाला replay अब सामान्य `400` पाता है | एक ही key को अलग-अलग operations के लिए दोबारा इस्तेमाल करने वाले clients | साझा public key के तहत, कोई अनुमान लगाई जा सकने वाली key से पहले ही envelope बना सकता था, और वह किसी दूसरे user के retry पर लौट आता |
| `POST /v1/liquidity-pools/withdraw` अब ऐसे in-flight withdrawal के लिए `409 operation_in_flight` जवाब नहीं देता जिसका sequence number account ने अभी तक इस्तेमाल नहीं किया (unsigned या छोड़ा गया envelope) | जो वॉलेट users रोक दिए गए थे | किसी और के account के लिए बना envelope उस position से withdrawals को अनिश्चित समय तक रोक सकता था |
| settlement observer प्रति tick प्रति टेबल प्रति consumer अधिकतम 10 rows लेता है, और `GET /v1/liquidity-pools/positions` हर pool के लिए एक request की बजाय एक paged listing से Horizon पढ़ता है | Operators | एक consumer बाकी सबके settlement में देरी कर सकता था, और कई pool shares का मतलब असीमित Horizon कॉल था |
| `GET /v1/onramp/payins/:id` अब `receiverId` या `updatedAt` नहीं लौटाता — वही shape जो `GET /v1/onramp/payins` लौटाता है | एक payin की read से ये दो fields पढ़ने वाले callers | एक ही payin दो shapes में लौट सकता था |
| 10 MiB से बड़ी फ़ाइल वाला `POST /v1/kyc/upload` अब `code: "payload_too_large"` के साथ `413` है; पहले यह `internal_error` था | `code` पर branch करने वाले integrators | यह client की ओर की सीमा है, server error नहीं |
| `POST /v1/liquidity-pools/deposit`, `/withdraw`, `GET /v1/liquidity-pools/operations`, `/operations/:id`, `POST /v1/liquidity-pools/operations/:id/submit` और `LIQUIDITY_*` webhooks में अब `memo` आता है (caller का MEMO_ID, या `null`)। Migration `20260915120000_liquidity_pool_operation_memo` से पहले बने operations `null` लौटाते हैं, भले ही उनके envelope में memo हो | कोई नहीं, जब तक कोई client अनजान fields को reject न करे | memo केवल XDR के अंदर सहेजा जाता था |
| `GET /v1/swaps` और `GET /v1/liquidity-pools/operations` का प्रकाशित contract अब list items पर `qr` या `commissionMemo` नहीं दिखाता। Responses नहीं बदले — ये दो fields वहाँ कभी भेजे ही नहीं गए; इनके लिए अकेला item पढ़ें | OpenAPI spec से generate किए गए clients | contract list items को single-item shape के साथ बताता था |
| सर्विस boot होने से मना कर देती है जब `APISIX_GATEWAY_SECRET` कोई placeholder हो — वह value जो पहले `.env.example` में आता था, या `replace-with`, `change-me`, `your-secret` या `placeholder` वाला कोई भी value — और `.env.example` अब इसे खाली छोड़ता है | वे deployments जो अब भी `.env.example` से copy किया गया value इस्तेमाल कर रहे हैं | वह value सार्वजनिक है और 32-अक्षर की न्यूनतम सीमा पार करने लायक लंबा है, इसलिए जो भी सर्विस तक पहुँच सकता था वह किसी भी consumer का नाम लेकर `/v1/admin` तक पहुँच सकता था |
| सर्विस boot होने से मना कर देती है जब `BLINDPAY_WEBHOOK_SECRET` सेट हो लेकिन उसकी key (`whsec_` के बाद का base64) malformed हो या 24 bytes से कम में decode हो, और जब तक configured key इस्तेमाल के लायक नहीं है तब तक `POST /v1/blindpay/webhooks` हर delivery को reject करता है | कटे-फटे या ग़लत टाइप किए secret वाले deployments, जिनके BlindPay webhooks पहले से ही विफल हो रहे थे | Node अमान्य base64 को बिना किसी error के एक छोटी या खाली HMAC key में decode कर देता है, और खाली key से sign की गई delivery को कोई भी forge कर सकता है |
| `GET /v1/health/readiness` अब विफल check का जवाब standard error envelope से देता है (`error: "Service Unavailable"`); पहले यह health report, database error message सहित, `error` में रखता था | जो probes status code की बजाय body से report पढ़ते हैं | यह रूट `@Public()` है, और Prisma का message database host और user का नाम बताता है |
| `POST /v1/onramp/receivers/:id/virtual-accounts` अब `403 account_disabled` है जब receiver, या वह receiver जिसके पास `blockchain_wallet_id` है, disabled हो | कोई वैध caller नहीं | यह वह एक fiat operation थी जिसे kill switch cover नहीं करता था: एक disabled account अब भी नया deposit rail खोल सकता था |
| `POST /v1/swaps/:id/submit` और `POST /v1/liquidity-pools/operations/:id/submit` सबसे पहले envelope जाँचते हैं: ऐसा body जो parse न हो, row का envelope न हो, या जिस पर कोई signature न हो, row की status चाहे जो हो, `400 validation_failed` है। कोई मनमाना `signedXdr` अब `SUCCEEDED` row नहीं लौटाता, और एक `EXPIRED` row मेल न खाने वाले body को `invalid_state_transition` की बजाय `validation_failed` से जवाब देता है | जिन clients ने unsigned `xdr` submit किया और `tx_bad_auth` रिजेक्शन पर भरोसा किया | signatures किसी ट्रांज़ैक्शन का hash नहीं बदलतीं, इसलिए unsigned envelope को loop में relay और reject किया जा सकता था, और साझा public key के तहत सिर्फ row id से settled row पढ़ी जा सकती थी |
| दोनों submit रूट time bounds पार कर चुके envelope को मना करते हैं (`400 invalid_state_transition`, broadcast नहीं होता; अगर वह network तक पहुँच चुका था तो observer उसे अब भी settle कर देता है) और उस `FAILED` row को भी जो पहले ही 3 बार दोबारा submit हो चुकी हो (`400 invalid_state_transition`: नई बनाएँ)। `503 provider_unavailable` के बाद की retry नहीं गिनती | जो clients submit को loop में retry करते हैं: `invalid_state_transition` पर रुक जाएँ | हर rejected resubmit एक Horizon submission और एक नया terminal webhook event था, बिना किसी सीमा के |
| अस्वीकृत submit को दर्ज करने से पहले ledger से मिलाया जाता है। जो transaction पहले से on-chain और सफल है (wallet ने उसे खुद broadcast किया और दोबारा submit `tx_bad_seq` के साथ लौटा) वह `SUCCEEDED` लौटाता है और `*_SUCCEEDED` भेजता है; जिसके बारे में ledger अभी जवाब नहीं दे सकता वह `submitted: false` और `status: "SUBMITTED"` लौटाता है और observer के लिए in flight रहता है। observer पिछले 24 घंटों में बनी `FAILED` rows को भी दोबारा जाँचता है और जिसका transaction settle हो चुका हो उसे promote करता है, पहले के `*_FAILED` के बाद `*_SUCCEEDED` भेजते हुए | जो clients `submitted: false` को अंतिम मानते हैं: `status` जाँचें, और उसी resource के लिए `*_FAILED` के बाद आए `*_SUCCEEDED` को एक correction मानें | settle हो चुका swap या deposit हमेशा के लिए `FAILED` दर्ज हो सकता था, बिना success webhook के और deposit के मामले में बिना cost basis के |
| दोनों submit रूट प्रति consumer और client address प्रति मिनट 20 कॉल की अनुमति देते हैं, अलग-अलग buckets में (`429 rate_limited`) | एक ही NAT के पीछे public key साझा करने वाले वॉलेट | ये रूट साझा public key लेते हैं, और हर कॉल Horizon पर broadcast कर सकती है |
| `GET /v1/webhooks`, `GET /v1/webhooks/:id` और `PATCH /v1/webhooks/:id` अब केवल दस्तावेज़ीकृत endpoint fields लौटाते हैं; `POST /v1/webhooks` और `POST /v1/webhooks/:id/rotate-secret` इनके साथ `secret` भी लौटाते हैं। `consumerId`, `previousSecret` और `previousSecretExpiresAt` इन सभी पाँचों से हटा दिए गए | उन fields को पढ़ने वाले callers | `previousSecret` एक signing secret है जिसे integrator अब भी स्वीकार कर सकता है, और सिर्फ़ `webhooks:read` वाली key भी उसे पढ़ सकती थी |
| जो recovery token alias की किसी चालू recovery से मेल न खाए, वह अब उसके खिलाफ़ नहीं गिना जाता। एक चालू token हर प्रस्तुति पर एक प्रयास इस्तेमाल करता है, यहाँ तक कि वह भी जिसका challenge या signature बाद में विफल हो जाए; पाँच के बाद यह `400 alias_recovery_invalid` है | कोई वैध caller नहीं | alias के नाम सार्वजनिक हैं, इसलिए किसी भी key से भेजे गए पाँच junk tokens कंसोल द्वारा शुरू की गई हर recovery जला देते थे |
| `POST /v1/aliases/:name/recovery/complete` (प्रति 10 मिनट 10), `POST /v1/aliases/challenges` (30), `POST /v1/webhooks/:id/ping` (20) और `POST /v1/webhooks/:id/deliveries/:deliveryId/redeliver` (30) budget से ऊपर जाने पर `429 rate_limited` हैं, प्रति consumer और client address | इन रूट्स को loop में चलाने वाली scripts | हर कॉल एक row सहेजती है, एक recovery token आज़माती है, या caller के चुने गए URL पर requests भेजती है |
| `PATCH /v1/payment-intents/:id` को अब `txHash` का 64-अक्षर का hex Stellar transaction hash होना ज़रूरी है (कुछ भी और `400` है) और इसे lowercase में सहेजता है; `POST /v1/payment-intents/:id/validate` अपना hash खुद lowercase करता है। hash अब सभी tenants में नहीं बल्कि एक consumer के intents में unique है, और जो hash आपके किसी दूसरे intent पर पहले से हो वह `409 idempotency_conflict` है (पहले यह `500` था) | placeholder या कटे हुए hashes भेजने वाले callers | कोई भी tenant किसी दूसरे tenant का transaction hash अपने ही किसी intent पर रख सकता था; फिर उस दूसरे tenant का settlement global index से टकराता, `500` का जवाब देता, और paid intent बिना `PAYMENT_INTENT_SUCCEEDED` के expire हो जाता |
| `EXPIRED` intent `SUCCEEDED` पर चला जाता है जब उसका पेमेंट on-chain verify हो जाए: observer से, जो अब expire करने से पहले चेन जाँचता है, या `POST /v1/payment-intents/:id/validate` और `PATCH {status: SUCCEEDED}` से, जो अब `400 invalid_state_transition` की बजाय `200` का जवाब देते हैं। `EXPIRED` भेजे गए update के बाद `PAYMENT_INTENT_SUCCEEDED` आ सकता है | `EXPIRED` को final मानने वाले webhook consumers | expiry कभी चेन नहीं देखती थी, और verifier destination के केवल 50 सबसे नए पेमेंट्स पढ़ता था, इसलिए देर से आया या दबा हुआ पेमेंट किसी paid intent को हमेशा के लिए `EXPIRED` छोड़ देता था |
| swaps, liquidity-pool operations, payment intents और customers के responses अब केवल अपने documented fields लौटाते हैं, साथ में swaps और payment intents पर `expiresAt`, जो अब documented है। `consumerId` और settlement की bookkeeping (`settlementEpoch`, `lastCheckedAt`, `notFoundStreak`, `sharesReceived`, `settledAmountA`/`B`, `horizonCursor`) अब नहीं भेजे जाते | वे callers जो ये fields पढ़ते थे | ये internal हैं, और इनमें से कई routes साझा public key से पहुँचे जा सकते हैं |
| BlindPay पर पहले से मौजूद receiver पर `PATCH /v1/kyc/receivers/:id` `external_id` और `image_url` को छोड़कर किसी भी field के लिए `403 kyc_review_required` है, जब तक key elevated (`X-Consumer-Role: admin`) न हो | tenant key से किसी live receiver की पहचान सुधारने वाले integrators: इसे reviewer से होकर भेजें | `PUT` कभी review न हुआ identity data सीधे एक regulated provider को भेज देता था, जबकि enable होने से पहले वही edit फिर से review में जाता है |
| BlindPay routes caller की key के environment वाला instance इस्तेमाल करते हैं: `prod` keys बिना suffix वाले `BLINDPAY_*` का, `dev` keys `BLINDPAY_*_DEV` का, और development instance कॉन्फ़िगर न होने पर `dev` key को `503 misconfigured` मिलता है। receivers, wallets, bank accounts, virtual accounts, quotes, payins और payouts केवल उसी instance पर पढ़े और execute किए जाते हैं | `dev` keys के साथ BlindPay इस्तेमाल करने वाले सभी | एक `dev` key production instance चलाती थी: वह असली KYC identities list और delete कर सकती थी और असली payouts बना सकती थी |
| testnet लॉगिन अब अपने user के लिए mainnet वॉलेट provision नहीं करता: testnet redemption के `network_wallets` में केवल testnet वॉलेट होता है। mainnet लॉगिन अब भी testnet provision करता है | testnet लॉगिन से mainnet entry पढ़ने वाले | जिस `dev` key को कोई भी बना सकता है, वह हर लॉगिन पर mainnet reserve के लिए operator का असली XLM खर्च करती थी |
| `POST /v1/kyc/receivers/:id/approve` अब `expected_version` लेता है (वही `dossierVersion` जो आपने पढ़ा) और KYC data उसके बाद बदल जाने पर `409 kyc_state_invalid` देता है। `POST /v1/kyc/receivers/:id/enable` ऐसे dossier को मना कर देता है जो approve किया हुआ नहीं है, और receiver पढ़ने पर `dossierVersion` तथा `reviewedVersion` आते हैं | reviewers, जब वे `expected_version` भेजना शुरू करें; और कोई नहीं — field वैकल्पिक है | review का मतलब है कोई व्यक्ति data पढ़े और फिर approve करे, और बीच में हुआ edit status को `pending_review` पर ही छोड़ता है — यानी approval ऐसे dossier पर लगती थी जिसे किसी ने देखा नहीं था, और `enable` उसे एक regulated provider को भेज देता था |
| `POST /v1/kyc/upload`, `/v1/kyc/terms-of-service`, onramp तथा offramp की writes, `POST /v1/payment-intents/tx` और `/pay`, `POST /v1/swaps/quote` और `/v1/swaps`, तथा `POST /v1/liquidity-pools/deposit` और `/withdraw` अब budget से ऊपर `429 rate_limited` देते हैं, प्रति consumer और client address। BlindPay पर टिका हर रूट प्रति मिनट 60 provider requests की प्रति-consumer सीमा में भी गिना जाता है | इन रूट्स पर loop चलाने वाले scripts; सीमा से ऊपर चलने वाले bulk importer की अपनी key होनी चाहिए | इन पर कोई सीमा थी ही नहीं: हर एक या तो provider के पास कुछ छोड़ जाती है जिसे कोई error वापस नहीं करता, या वह प्रति-IP Horizon budget खर्च करती है जिसे यहाँ के सभी रूट साझा करते हैं। सीमित केवल submits थे |
| `POST /v1/swaps` अब ऐसे `PENDING` swap के लिए `409 operation_in_flight` नहीं देता जिसका sequence number account ने अभी इस्तेमाल नहीं किया (unsigned या छोड़ा हुआ envelope)। यह केवल `STELLAR_SWAP_SINGLE_INFLIGHT=true` पर लागू है | वे वॉलेट users जो ब्लॉक हो जाते थे | कोई भी कोई भी `source` बता सकता है, इसलिए एक dust swap किसी और के account को एक के बाद एक timeout window तक जमा देता था — ऊपर वाले liquidity-pool सुधार का जुड़वाँ |
| host की वजह से अस्वीकृत webhook destination — resolve न होना, private, link-local, metadata — अब एक ही संदेश वाला एक `400` है; कारण सेवा के log में रहता है। malformed URL, https से अलग scheme, credentials या host का न होना अब भी बताते हैं कि क्या गलत है | वे integrators जो कारण response से पढ़ते थे | endpoint रजिस्टर करना ऐसा नाम resolve करता है जहाँ यह सेवा पहुँच सकती है, इसलिए कारण-दर-कारण जवाब से internal network का नक्शा एक-एक URL करके बनाया जा सकता था |
| `redirect_url` तब अस्वीकार होती है जब उसमें fragment, backslash, whitespace या control character हो; embedded credentials के बिना https पहले से अनिवार्य था | सामान्य URL भेजने वाला कोई नहीं | `https://app.acme.com\@evil.test` इस बात पर अलग-अलग host बताता है कि उसे कौन parse कर रहा है, और वह मान BlindPay तथा एक browser दोबारा पढ़ते हैं |
| `POST /v1/wallet/auth/oauth/claim`: ऐसा Authentik साइन-इन जिसका ईमेल प्रदाता ने पुष्टि नहीं किया है (`email_verified` `true` नहीं है) अब `email_unverified` के साथ विफल होने के बजाय callback पूरा करता है और `verify_email` लौटाता है, उस इनबॉक्स में एक कोड भेजकर — खाता हो या न हो। इसके लिए कोई ID token जारी नहीं होता, इसलिए इससे SEP-30 रिकवरी शुरू नहीं हो सकती, और यह `POST /v1/wallet/auth/email/start` का प्रति-पता cooldown साझा करता है (`400 wallet_login_code_cooldown`)। पहले माइग्रेशन `20260926120000_wallet_auth_unverified_email` चलाएँ | Wallets: नए खाते पर भी `verify_email` संभालें | व्यक्ति एक बंद पेज पर अटक जाता था; कोड वह पता साबित करता है जिसकी पुष्टि प्रदाता ने नहीं की |
| `POST /v1/wallet/auth/finish` और `POST /v1/wallet/recovery/setup` सेशन टोकन `X-Wallet-Session: {sessionToken}` से पढ़ते हैं। `Authorization: Bearer` अब भी पढ़ा जाता है, पर सेवा तक केवल सीधी कॉल में पहुँचता है | Wallets: API key के साथ `X-Wallet-Session` भेजें | गेटवे प्रॉक्सी करने से पहले `Authorization` (और `apikey`) हटा देता है, इसलिए APISIX से होकर टोकन कभी नहीं पहुँचता था और दोनों रूट `401 wallet_session_invalid` लौटाते थे |
| Authentik से wallet साइन-इन अब `prompt=login` की जगह `max_age=300` माँगता है, और ID token का `auth_time` इन 5 मिनटों के भीतर होना चाहिए (वरना callback `profile_invalid` के साथ विफल होता है)। Google / GitHub को Authentik sources के रूप में रखने पर `default-source-authentication` को *Authentication: No requirement* पर सेट करें | Social sources के साथ Authentik चलाने वाले ऑपरेटर | `prompt=login` में Authentik बिना सेशन वाले ब्राउज़र से दो बार लॉगिन करवाता था, और source से दूसरा लॉगिन "Flow does not apply to current user" के साथ अस्वीकार होता था |
| `POST /v1/wallet/auth/finish` और `PUT /v1/wallet/backup` अब `v: 3` बैकअप बॉक्स भी स्वीकार करते हैं: seed एक यादृच्छिक डेटा key के नीचे, और वह key `slots` में हर दरवाज़े के लिए एक बार सील (`kind: "password"` या `kind: "passkey"`, अधिकतम 8)। हर password दरवाज़े पर वही PBKDF2 न्यूनतम लागू है जो `v: 2` बॉक्स पर; passkey दरवाज़े की कोई लागत नहीं, क्योंकि उसकी key authenticator का WebAuthn PRF आउटपुट है। `v: 2` बॉक्स नहीं बदलते | Wallets: केवल-passkey बैकअप मान्य है, और जिस wallet ने ऐसा लिखा उसे यह सर्वर चाहिए | मूल password टाइप करने के बजाय passkey से पुनर्स्थापना संभव करता है, बिना इस सेवा के कभी बॉक्स खोलने वाली key रखे |
| `POST /v1/wallet/auth/oauth/authorize` अब एक वैकल्पिक `returnTo` स्वीकार करता है। अगर वह `WALLET_AUTH_RETURN_URLS` में है, तो `GET /v1/wallet/auth/oauth/callback/{provider}` पेज दिखाने के बजाय उस पर `?state=…` (विफलता पर `&error=<reason>` भी) के साथ `302` देता है; सूची से बाहर वाला `400 wallet_return_url_not_allowed` है। केवल `state` जाता है — handshake अब भी PKCE verifier से ही redeem होता है। पहले migration `20260927180000_wallet_auth_return_to` चलाएँ | Native wallets (desktop और mobile): `returnTo` भेजें और वह URL OS में register करें | प्लेटफ़ॉर्म का auth session (`ASWebAuthenticationSession`, Custom Tab, desktop deep link या loopback listener) तभी बंद होता है जब browser ऐप के अपने URL पर पहुँचे, इसलिए व्यक्ति पेज पर अटका रहता था और उसे हाथ से बंद करना पड़ता था |
| `GET /v1/wallet/auth/providers` अब `mfaSettingsUrl` भी लौटाता है: Authentik खाते का वह पेज जहाँ व्यक्ति दूसरा factor (security key या passkey, authenticator app, recovery codes) जोड़ता या हटाता है, session न हो तो Authentik login से होकर; Authentik न होने पर `null`। Wallet साइन-इन पर दूसरा factor वैकल्पिक है — `deploy/authentik/wallet-sign-in.yaml` MFA stage को फिर से *skip* पर रखता है, जिसके पास factor है उससे पासवर्ड के बाद वह माँगता है, passkey को username स्क्रीन से ही साइन-इन करने देता है, और जिसके पास कोई नहीं है उसे पासवर्ड के बाद विकल्प देता है (अभी नहीं, security key, authenticator app)। यह sign-up पेज पर फ़ॉर्म के ऊपर Google / GitHub भी जोड़ता है। पासवर्ड से साइन-इन और sign-up नहीं बदलते | Authentik चलाने वाले operators: blueprint import करें। Wallets: URL को एक setting के रूप में दिखाएँ | दूसरा factor या तो सबके लिए अनिवार्य था या पहुँच से बाहर: wallet users कभी Authentik की settings नहीं खोलते, setup flows बिना Authentik session वाले browser को अस्वीकार करते हैं, और identification stage का passwordless बटन उसी flow की ओर था, इसलिए वह सिर्फ़ पेज reload करता था |
| `/v1/admin` माँगता है कि `X-Cosmos-Internal` में `APISIX_GATEWAY_SECRET` से keyed ताज़ा MAC हो (`v1.<unix seconds>.<hex>`, पाँच मिनट के भीतर); केवल `1` पर `403 admin_console_only` मिलता है, और केवल verified marker ही caller को per-consumer rate limits से छूट देता है या उसकी request-log rows चिह्नित करता है | `/v1/admin` को सीधे कॉल करने वाली ops scripts, और इस बदलाव के बिना deploy किया गया developer platform | `0`, `false`, `no` या `off` के अलावा कोई भी मान चल जाता था, इसलिए header हटाना भूला एक अकेला APISIX रूट हर API key को cross-tenant admin surface, rate-limit छूट और tenant के request log से अपनी कॉल छिपाने का तरीका दे देता था |

इसके साथ आने वाले deploy नोट:

- **Migration `20260910120000_aliases`** `alias`, `alias_address`,
  `alias_challenge` और `alias_recovery` बनाता है। नया
  build traffic serve करे, उससे पहले `migrate deploy` चलाएँ।
- **एक नया advisory lock id, `881_008` (`AliasChallengeSweeper`)।** कुछ भी
  कॉन्फ़िगर नहीं करना है।
- **production में `NODE_ENV=production` सेट करें।** `.env.example`
  `development` के साथ आता है, और दो सुरक्षाएँ इसी पर निर्भर हैं:
  `X-Plan-Swap-Fee-Bps` के बिना आई request केवल production में `503` है (बाकी हर जगह swaps
  चुपचाप `STELLAR_SWAP_FEE_BPS` पर लौट जाते हैं), और `/docs` — जो हर guard से बाहर है
  — केवल production में डिफ़ॉल्ट रूप से बंद है।
- **settlement observer की log lines बदल गई हैं:**
  `Settlement observer started (every Nms)`,
  `Settlement observer (OBSERVER_ENABLED=false) disabled`, और `error` level पर
  `SettlementObserverService cycle failed`। पुराने शब्दों पर match करने वाले alerts
  अपडेट करें। `OBSERVER_ENABLED`, `OBSERVER_INTERVAL_MS` और advisory lock नहीं बदले।
- **Migration `20260915120000_liquidity_pool_operation_memo`** nullable column
  `liquidity_pool_operation.memo` जोड़ता है: table rewrite नहीं होता, केवल थोड़ी देर
  का exclusive lock। कोई backfill नहीं है — पुरानी rows का memo base64 XDR में है,
  जिसे SQL decode नहीं कर सकता, और उनके लिए service envelope पर लौट जाती है।
- **अब boot पर दो variables जाँचे जाते हैं।** कोई placeholder `APISIX_GATEWAY_SECRET`,
  या ऐसा `BLINDPAY_WEBHOOK_SECRET` जिसकी key कम से कम 24 bytes में decode न हो, सर्विस
  को शुरू होने से रोक देता है और error उस variable का नाम बताती है। placeholder gateway
  secret को APISIX route पर और यहाँ, दोनों जगह एक ही बदलाव में बदलें
  (`openssl rand -hex 32`); mismatch होने पर हर request gateway से न आने के कारण विफल
  हो जाती है।
- **Migration `20260915150000_payment_intent_tx_hash_per_consumer`**
  `payment_intent."txHash"` पर मौजूद unique index को `("consumerId", "txHash")` वाले
  index से बदलता है। यह `CONCURRENTLY` नहीं है: index बनने के दौरान `payment_intent`
  write-locked रहता है। कोई backfill नहीं है।
- **सहेजे गए `webhook_endpoint.previousSecret` values अब नहीं लौटाए जाते, पर कुछ भी
  उन्हें साफ़ नहीं करता।** अगर किसी पुराने release पर हुई rotation ने एक पीछे छोड़ दिया है
  और आप उसे database से हटाना चाहते हैं, तो दोनों columns खुद null करें।
- **Migration `20260915160000_blindpay_environment`** सात BlindPay mirror tables में
  `environment` (डिफ़ॉल्ट `'prod'`) जोड़ता है — केवल catalog बदलाव, कोई table rewrite
  नहीं — इसलिए मौजूदा rows production के रूप में चिह्नित होती हैं। **अगर आपके बिना suffix
  वाले `BLINDPAY_*` variables किसी BlindPay development instance की ओर इशारा करते थे**, तो
  उन्हें `_DEV` variables में ले जाएँ और rows को फिर से label करें
  (`blindpay_receiver`, `blindpay_blockchain_wallet`, `blindpay_bank_account`,
  `blindpay_virtual_account`, `payin`, `payout` और `blindpay_quote` पर
  `UPDATE … SET environment = 'dev'`), वरना `prod` keys उन्हें पढ़ती रहेंगी।
- **BlindPay development instance कॉन्फ़िगर करें** (`BLINDPAY_API_KEY_DEV`,
  `BLINDPAY_INSTANCE_ID_DEV`, `BLINDPAY_WEBHOOK_SECRET_DEV`) अगर `dev` keys BlindPay
  इस्तेमाल करती हैं, और उसका dashboard webhook उसी `/v1/blindpay/webhooks` URL पर लगाएँ।
- **Migration `20260915200000_receiver_dossier_version`** `blindpay_receiver` में
  `dossierVersion` (डिफ़ॉल्ट `1`) और `reviewedVersion` जोड़ता है — केवल catalog, कोई table
  rewrite नहीं — और हर उस receiver के लिए `reviewedVersion` भर देता है जो review gate पार
  कर चुका है, ताकि उसका `enable` चलता रहे। जो receivers अब भी `inactive` या
  `pending_review` में हैं, उनके लिए `NULL` रहता है, जो उनके बारे में सच है।
- **उन रूट्स पर नए `429` जिन पर पहले कभी नहीं आते थे।** ऊपर की तालिका वाले budgets इसी
  रिलीज़ से लागू हैं; KYC uploads, quotes, payins, payouts, intent builds, swap quotes या
  pool builds पर loop चलाने वाले client को `Retry-After` मानना होगा। किसी incident के
  दौरान `RATE_LIMIT_ENABLED=false` limiter बंद कर देता है।

### OpenAPI contract अब केवल वही दिखाता है जो हर route लौटाता है

wire पर कुछ नहीं बदला; प्रकाशित contract बदला है। `openapi/openapi.json` से बना कोई भी client
दोबारा generate करें:

- हर operation केवल वे failures दिखाता है जो वह लौटा सकता है। `409` केवल वहीं है जहाँ route
  अपना conflict खुद दर्ज करता है, `429` केवल rate-limited routes पर, `502`/`503`/`504` केवल
  वहीं जहाँ route किसी provider को कॉल करता है, और health probes में `401`/`403` नहीं है। साझा
  failures `components.responses` के `$ref` हैं।
- हर failure उदाहरण अपने status के लिए असली है। पहले spec हर route के हर status के नीचे एक ही
  `409 idempotency_conflict` दिखाता था।
- `X-Gateway-Secret` और `X-Consumer-Username` एक ही security requirement हैं (दोनों headers),
  और gateway से होने वाली calls के लिए `Authorization: Bearer` विकल्प के रूप में प्रकाशित है।
  पहले ये दो विकल्प थे, जिससे tools को लगता था कि कोई एक header काफ़ी है।
- `GET /v1/health/readiness` का `503` error envelope के रूप में दर्ज है। पहले यह Terminus
  report के रूप में दर्ज था, जिसे exception filter कभी लौटाता ही नहीं।

### NestJS 12, TypeScript 6 और न्यूनतम Node 24.9

सर्विस अब NestJS 12 और TypeScript 6 पर चलती है और **इसे Node 24.9 या उससे नया
version चाहिए** (`engines`; CI `node-version: 24` pin करता है)। deploy targets को भी इसी
हिसाब से अपडेट करें।

NestJS 12 ESM के रूप में प्रकाशित होता है, और Jest इसे केवल Node >= 24.9 पर
`--experimental-vm-modules` के साथ load कर सकता है, इसलिए test scripts Jest को सीधे
Node के ज़रिए चलाती हैं:

```
"test": "node --experimental-vm-modules node_modules/jest/bin/jest.js"
```

प्रकाशित OpenAPI contract में `@nestjs/terminus@12` से ज़्यादा समृद्ध health schemas
जुड़े (status enums और `responseTime`)। कोई business रूट या schema नहीं बदला।

### एक साझा सार्वजनिक API key, और उसे सीमित करने वाला guard

`PublicKeyGuard` (global, `PermissionsGuard` के बाद) और `@AllowPublicKey()`
decorator नए हैं। मौजूदा keys पर कोई असर नहीं पड़ता। deploy के समय:

- **`APISIX_PUBLIC_CONSUMER` सेट करें**, उस username पर जिसे dev platform
  public key के लिए provision करता है, हर उस deployment पर जो ऐसी key प्रकाशित करता है। इसके बिना guard
  केवल forwarded `X-Consumer-Role` पर निर्भर रहता है।
- **public key `role: public` के साथ बनाएँ** और केवल उन्हीं scopes के साथ जिनकी
  allowlist वाले रूट्स को ज़रूरत है। `kyc:*` जैसे अतिरिक्त scopes वे रूट नहीं खोलेंगे,
  लेकिन जो key सबके पास है, उसमें वे नहीं होने चाहिए।

ऊपर "साझा सार्वजनिक API key" देखें।

### एसेट रजिस्ट्री: `GET /v1/assets`

(code, issuer) जोड़ों की एक चुनी हुई सूची जिन्हें यह प्लेटफ़ॉर्म प्रति नेटवर्क support करता
है, जारी करने वाले संगठन के साथ। इसके लिए किसी scope की ज़रूरत नहीं, क्योंकि इसमें कोई
tenant डेटा नहीं है, लेकिन authenticated consumer ज़रूरी है (साझा public key भी चलती है)।

`npm run assets:verify` हर row को live Horizon के सामने जाँचता है: कि जोड़ा अपने नेटवर्क पर
मौजूद है, कि `contract` Horizon के `contract_id` से मेल खाता है, और कि issuer flags chain से
मेल खाते हैं। रजिस्ट्री संपादित करते समय इसे चलाएँ; इसे internet access चाहिए, इसलिए यह unit
tests का हिस्सा नहीं है।

### क्लाइंट एक्टिविटी: एक नया मॉड्यूल, एक नई टेबल और दो नए scopes

`POST /v1/activity/events` वॉलेट और developer
डैशबोर्ड से telemetry स्वीकार करता है; `GET /v1/activity/events` और `GET /v1/activity/summary` उसे वापस पढ़ते हैं।
कोई मौजूदा response नहीं बदला। deploy के समय:

- **Migration `20260906140000_activity_event`** `activity_event` बनाता है
  (append-only, `consumerId` तक सीमित, `(consumerId, eventId)` पर unique)।
- **scopes `activity:write` और `activity:read` नए हैं।** मौजूदा keys को ये अपने आप नहीं
  मिलते और उन्हें `insufficient_scope` मिलता है। developer platform वॉलेट के लिए provision
  की गई keys को दोनों देता है और rotation पर इन्हें फिर से लागू करता है; हाथ से बनाई गई
  keys में इन्हें जोड़ें।
- **`ACTIVITY_RETENTION_DAYS`** (डिफ़ॉल्ट 30) retention job में शामिल होता है। access log
  की तरह, इन rows में व्यक्तिगत डेटा होता है।

### `429` अब `rate_limited` रिपोर्ट करता है

`429` पहले `code: "provider_unavailable"` रिपोर्ट करता था। अब यह
`code: "rate_limited"` रिपोर्ट करता है (`ApiErrorCode.RateLimited`, प्रकाशित enum का
हिस्सा)। अगर आप throttling पर retry करते हैं तो इसी पर branch करें।

### बिना कॉन्फ़िगर किया BlindPay अब `misconfigured` रिपोर्ट करता है

BlindPay कॉन्फ़िगर न होने पर दो responses बदले हैं:

| Request | पहले | अब |
| ------- | ---- | -- |
| BlindPay को call करने वाला कोई रूट — `/v1/kyc`, `/v1/onramp` या `/v1/offramp` के अंतर्गत — जब `BLINDPAY_API_KEY` या `BLINDPAY_INSTANCE_ID` सेट नहीं है | `503` `provider_unavailable` | `503` `misconfigured` |
| `POST /v1/blindpay/webhooks` जब `BLINDPAY_WEBHOOK_SECRET` सेट नहीं है | `400` `validation_failed` | `503` `misconfigured` |

दोनों deployment के कॉन्फ़िगरेशन की गलतियाँ हैं, जिन्हें retry ठीक नहीं कर सकता। Svix
किसी भी non-2xx पर retry करता है, इसलिए webhook delivery नहीं बदलती।

### बदले हुए response shapes

`/v1` के अंतर्गत तीन प्रकाशित response shapes बदले (कोई `/v2` नहीं है), इसलिए deploy
करने से पहले integrators को बताएँ।

| Endpoint | पहले | अब | क्यों |
| -------- | --- | --- | --- |
| `GET /v1/webhooks` | साधारण array, चुपचाप 100 पर सीमित | `{ data, total, take, skip }` | नतीजे 100 पर सीमित थे और pagination के लिए कोई `total` नहीं था |
| `GET /v1/products` | साधारण array, पूरी टेबल | `{ data, total, take, skip }` | असीमित read |
| `GET /v1/webhooks/:id/deliveries` और redelivery response | `payload` शामिल था | `payload` हटाया गया | `RECEIVER_UPDATED` body एक पूरा KYC dossier है और ये रूट `kyc:read` पर नहीं, `webhooks:read` पर gated हैं |

response पर iterate करने वाले या `delivery.payload` पढ़ने वाले callers टूट जाएँगे: इसकी
बजाय `res.data` पढ़ें, और KYC विवरण `kyc:read` रखने वाली key के साथ KYC endpoints से लें।

`RECEIVER_UPDATED` / `PAYIN_*` / `PAYOUT_*` **webhook bodies** भी सिकुड़कर
पहचान और state तक सीमित हो गईं — Webhooks सेक्शन देखें।

### audit-hardening migration

यह दो फ़ाइलों के रूप में आता है जिन्हें क्रम से लागू करना होगा:

- `20260901120000_audit_hardening` — correctness का काम: एक नया कॉलम,
  `liquidity_pool_operation` पर duplicates हटाने वाला `DELETE`, दो `UNIQUE` indexes,
  दो नई टेबलें। DELETE और unique index एक ही transaction में `SHARE ROW EXCLUSIVE`
  lock के तहत चलते हैं, इसलिए उस टेबल पर लिखने वाले कुछ milliseconds तक block रहते हैं।
- `20260901120100_audit_hardening_indexes` — नौ additive indexes, जो
  `CONCURRENTLY` बनाए जाते हैं ताकि deploy `payment_intent`,
  `swap`, `webhook_delivery` या `request_log` पर writes को block **न** करे। किसी maintenance window की ज़रूरत नहीं।

ये अलग फ़ाइलें इसलिए हैं क्योंकि PostgreSQL transaction के अंदर
`CREATE INDEX CONCURRENTLY` की अनुमति नहीं देता, और पहली फ़ाइल को transaction चाहिए।

अगर दूसरी फ़ाइल बीच में विफल हो जाए, तो वह एक **invalid** index छोड़ सकती है जिसे
`IF NOT EXISTS` मौजूद मान लेता है। उसे खोजें, drop करें, और दोबारा चलाएँ:

```sql
SELECT c.relname FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid
WHERE NOT i.indisvalid;
```

### `ADMIN_API_CREDENTIALS` हटा दिया गया — `/v1/admin` अब प्लेटफ़ॉर्म कंसोल का है

**variable delete करें।** इसे अब पढ़ा नहीं जाता, और developer
platform में इससे मेल खाने वाले `COSMOS_ADMIN_API_SECRET` / `COSMOS_ADMIN_API_SECRET_READ`
भी इसके साथ जाते हैं।

यह developer platform की अपनी role जाँच के ऊपर एक दूसरी admin जाँच थी, और जिन
deployments ने इसे छोड़ दिया, उन्हें कंसोल से cross-tenant reads पर
`401 admin_credentials_required` मिलता था। अब `/v1/admin` किसी request को तभी स्वीकार
करता है जब वह प्लेटफ़ॉर्म कंसोल से आई हो, जो request पर मौजूद दो चीज़ों से तय होता है:

1. `X-Gateway-Secret` `APISIX_GATEWAY_SECRET` से मेल खाता है — जिसे `ApisixGuard`
   बाकी हर रूट की तरह जाँचता है। यह केवल gateway और कंसोल backend के पास है।
2. `X-Cosmos-Internal` एक कंसोल marker है: `v1.<unix seconds>.<hex>`, जहाँ hex
   `HMAC-SHA256(APISIX_GATEWAY_SECRET, "cosmos-admin-console:v1:" +
   seconds)` है और timestamp सर्वर की घड़ी से पाँच मिनट के भीतर है। API-key caller के
   पास gateway secret नहीं होता, इसलिए वह इसे नहीं बना सकता — उस रूट से भी नहीं जो
   header हटाना भूल गया हो (`proxy-rewrite.headers.remove`)। यही verified flag कंसोल
   को per-consumer rate limits से छूट देता है और request log में उसकी rows को चिह्नित
   करता है।

केवल `X-Cosmos-Internal: 1` — जो कंसोल पहले भेजता था — किसी भी दूसरी जालसाज़ी की तरह
अस्वीकार किया जाता है, इसलिए सर्विस और developer platform एक साथ deploy होते हैं। दोनों
repositories marker के लिए एक ही test vector pin करती हैं। कंसोल ही वह अकेली जगह है जो
तय करती है कि platform admin कौन है, और audit rows काम करने वाले कंसोल account
(`cosmos_<userId>`) और उसकी platform role का नाम देती हैं, हर mutation **और** हर read पर।

caller के लिए इससे क्या बदलता है:

| पहले | अब |
| --- | --- |
| Bearer secret के बिना `401` `admin_credentials_required` | जो भी कंसोल कॉल नहीं है, उसके लिए `403` `admin_console_only` |
| mutation पर `read` credential के लिए `403` `admin_role_required` | हटा दिया गया — कंसोल पहले ही तय कर चुका है कि account कार्रवाई कर सकता है |
| audit row पर `actorId` / `actorRole` credential का नाम देते थे | वे कंसोल account और उसकी platform role का नाम देते हैं |

`/v1/admin` को सीधे कॉल करने के लिए (जैसे किसी ops script से), `X-Gateway-Secret`,
`X-Consumer-Username` और ताज़ा बनाया गया `X-Cosmos-Internal` भेजें; audit row पर label
लगाने के लिए `X-Cosmos-Admin-Role: owner` जोड़ें। सर्विस को सार्वजनिक internet से दूर रखें।

```sh
TS=$(date +%s)
MAC=$(printf 'cosmos-admin-console:v1:%s' "$TS" | openssl dgst -sha256 -hmac "$APISIX_GATEWAY_SECRET" -r | cut -d' ' -f1)
curl -H "X-Gateway-Secret: $APISIX_GATEWAY_SECRET" -H "X-Consumer-Username: ops" -H "X-Cosmos-Internal: v1.$TS.$MAC" http://localhost:3000/v1/admin/summary
```

### `APISIX_GATEWAY_SECRET` के लिए अब 32 अक्षर ज़रूरी हैं

इससे छोटे secret के साथ सर्विस boot होने से मना कर देती है। अब यह `/v1/admin` की भी
रक्षा करता है (ऊपर देखें)। `openssl rand -hex 32` से एक बनाएँ और उसी समय APISIX में
अपडेट करें।

### `v0.1.0`–`v0.1.5` की वे सुविधाएँ जिन्हें यह release बदल देती है

`v0.1.5` से upgrade करने वाला deployment नीचे दिया गया व्यवहार खो देता है। हर item
integrators को दिखता है, इसलिए upgrade की योजना इन्हें ध्यान में रखकर बनाएँ।

| `v0.1.5` में क्या था | अब |
| --------------- | --- |
| `POST /v1/webhooks/:id/rotate-secret` `graceSeconds` स्वीकार करता था और पुराने secret को `WEBHOOK_SECRET_GRACE_SECONDS` तक verify करता रहता था | secret सीधे बदल दिया जाता है; पिछला secret तुरंत verify होना बंद कर देता है। receiver का सहेजा गया secret rotate कॉल वाली उसी अवधि में अपडेट करें। |
| एक leased retry worker webhooks पहुँचाता था (`maxAttempts` / `nextAttemptAt` / `leaseUntil`, status `RETRYING`) | यह काम delivery sweeper करता है, `WEBHOOK_MAX_ATTEMPTS` फिर से प्रति in-process loop `3` पर (sweeps में असली सीमा 9)। `WEBHOOK_MAX_BACKOFF_MS`, `WEBHOOK_WORKER_*`, `WEBHOOK_LEASE_MS`, `WEBHOOK_FANOUT_CONCURRENCY` और `WEBHOOK_PAUSE_AFTER_FAILURES` हटा दिए गए हैं, और कोई delivery कभी `RETRYING` के रूप में नहीं लिखी जाती। |
| `SWAP_EXPIRED` और `LIQUIDITY_EXPIRED` भेजे जाते थे | दोनों में से कोई नहीं भेजा जाता। expiry अब भी row पर दर्ज होती है; उसे poll करें, या `*_FAILED` events को subscribe करें। |
| `GET /v1/products` `kind`, `active` और `reference` पर filter करता था, और `DELETE` `hard=true` लेता था | दोनों में से कुछ भी मौजूद नहीं। Deletes soft हैं (`active=false`)। |
| `GET /v1/products` और `GET /v1/customers` का डिफ़ॉल्ट `take=20` था | दोनों का डिफ़ॉल्ट `take=100` है (जो अब भी अधिकतम है), इसलिए बिना parameters वाली कॉल पहले से ज़्यादा rows लौटाती है। |
| `analytics.apiLogs` / `analytics.webhookLogs` `{ data, total }` लौटाते थे और केवल `take` मानते थे | दोनों बाकी हर सूची की तरह paginated हैं: अंदर `take` + `skip`, बाहर `{ data, total, take, skip, hasMore }`। overview के date-range filters हटा दिए गए हैं। |
| `/v1/health` database के साथ Stellar readiness indicator भी रिपोर्ट करता था | यह केवल database रिपोर्ट करता है। |
| `STELLAR_HTTP_TIMEOUT_MS`, `STELLAR_MAX_ATTEMPTS`, `STELLAR_RETRY_BASE_MS` Horizon कॉल को सीमित करते थे | Horizon की सीमाएँ `stellar/stellar.constants.ts` में रहती हैं और environment से कॉन्फ़िगर नहीं की जा सकतीं। वे तीनों variables अब न पढ़े जाते हैं न validate किए जाते हैं। |

**database से कुछ भी drop नहीं किया गया।** उन सुविधाओं द्वारा जोड़े गए कॉलम, indexes और enum values
(`webhook_delivery.maxAttempts` / `nextAttemptAt` /
`leaseUntil`, `webhook_endpoint.previousSecret*`, `swap` और
`liquidity_pool_operation` के `lastCheckedAt` / `notFoundStreak`,
`horizon_account_cursor` टेबल, `RETRYING`, `SWAP_EXPIRED`, `LIQUIDITY_EXPIRED`)
अब भी `schema.prisma` में declared हैं और `migrate deploy` के बाद भी मौजूद हैं; बस उनमें
अब लिखा नहीं जाता। उन्हें हटाने के लिए एक विनाशकारी migration चाहिए होगा (PostgreSQL
type दोबारा बनाए बिना enum value drop नहीं कर सकता)।

## एनवायरनमेंट वेरिएबल

`src/` में `process.env` से पढ़ा जाने वाला हर variable boot पर
`src/config/env.validation.ts` द्वारा validate किया जाता है (fail-fast)। `.env.example` कॉपी करें और
कम से कम `DATABASE_URL` और `APISIX_GATEWAY_SECRET` बदलें।

| Variable | ज़रूरी | डिफ़ॉल्ट | प्रभाव |
| -------- | -------- | ------- | ------ |
| `NODE_ENV` | नहीं | `development` | `development`, `test`, या `production` होना चाहिए। **production में `production` सेट करें** — fail-closed plan-fee जाँच और डिफ़ॉल्ट रूप से बंद docs, दोनों इसी पर निर्भर हैं |
| `PORT` | नहीं | `3000` | HTTP listen port |
| `ENV_FILE` | नहीं | `.env` | यह process जो dotenv फ़ाइल पढ़ता है (Nest और Prisma)। local instances इसे साझा करते हैं — हर instance में जो अलग है वह `dev-instances.json` में है (`npm run dev:local`); environment में पहले से मौजूद values ही मान्य रहती हैं |
| `DATABASE_URL` | **हाँ** | — | Prisma के लिए PostgreSQL connection |
| `APISIX_GATEWAY_SECRET` | **हाँ** | — | साझा secret जो साबित करता है कि request APISIX से होकर आई। **न्यूनतम 32 अक्षर**; कोई placeholder boot पर अस्वीकार कर दिया जाता है |
| `APISIX_GATEWAY_SECRET_HEADER` | नहीं | `x-gateway-secret` | gateway secret वाले header का नाम |
| `APISIX_CONSUMER_HEADER` | नहीं | `x-consumer-username` | authenticated consumer का username |
| `APISIX_CREDENTIAL_HEADER` | नहीं | `x-credential-identifier` | key-auth से मिला credential id |
| `APISIX_ENVIRONMENT_HEADER` | नहीं | `x-consumer-env` | key का environment (`dev` / `prod`) |
| `APISIX_ROLE_HEADER` | नहीं | `x-consumer-role` | gateway द्वारा forward की गई consumer role |
| `APISIX_PERMISSIONS_HEADER` | नहीं | `x-consumer-permissions` | gateway द्वारा forward की गई permissions की सूची |
| `APISIX_ORGANIZATION_HEADER` | नहीं | `x-consumer-org` | संगठन id |
| `APISIX_PLAN_HEADER` | नहीं | `x-consumer-plan` | संगठन का plan |
| `APISIX_SWAP_FEE_BPS_HEADER` | नहीं | `x-plan-swap-fee-bps` | plan की swap fee (bps) |
| `APISIX_EMAIL_HEADER` | नहीं | `x-consumer-email` | key के account का verified email, जिसे gateway आगे भेजता है। अभी इस सेवा में कुछ भी इस पर निर्भर नहीं है |
| `APISIX_PUBLIC_CONSUMER` | नहीं | — | साझा public consumer का username (ऊपर देखें)। जहाँ भी public key प्रकाशित हो, इसे सेट करें |
| `PUBLIC_API_KEY_DEV` | नहीं | — | Testnet की साझा public key, `GET /v1/public-key?env=dev` द्वारा दी जाती है। सेट न हो तो `503 misconfigured` |
| `PUBLIC_API_KEY_PROD` | नहीं | — | Mainnet के लिए वही (`env=prod`) |
| `PUBLIC_RECORD_TOKEN_REQUIRED_ON_LEGACY` | नहीं | `false` | साझा public key के साथ, `POST /v1/swaps/{id}/submit` और `POST /v1/cross-chain-swaps/{id}/deposit` पर भी `X-Record-Token` ज़रूरी करता है (गलत token हर हाल में अस्वीकार होता है)। जब वॉलेट create response से token भेजने लगे, तब इसे चालू करें |
| `APISIX_ADMIN_URL` | admin key के साथ | — | APISIX Admin API का base, जैसे `http://apisix:9180/apisix/admin`। केवल wallet खातों की keys जारी करने के लिए |
| `APISIX_ADMIN_KEY` | wallet sign-in के लिए | — | APISIX admin key। पूरे gateway पर लागू — देखें [कोई भी request developer platform पर निर्भर नहीं है](#कोई-भी-request-developer-platform-पर-निर्भर-नहीं-है)। Recovery server पर अस्वीकार |
| `APISIX_ADMIN_TIMEOUT_MS` | नहीं | `10000` | एक Admin API कॉल का बजट (ms) |
| `WALLET_KEY_SWAP_FEE_BPS` | नहीं | `65` | Wallet खातों की keys में शामिल swap commission (`community` plan की दर) |
| `MAIL_FROM` | `MAIL_SMTP_HOST` के साथ | — | उस domain पर sender जिसे mail server sign करता है (DKIM), जैसे `Cosmos Pay <no-reply@mailing.example.com>` |
| `MAIL_SMTP_HOST` | email door के लिए | — | SMTP server जिससे यह सर्विस sign-in, recovery और receipt mail भेजती है (production में `127.0.0.1` पर self-hosted Postfix) |
| `MAIL_SMTP_PORT` | नहीं | `587` | SMTP port |
| `MAIL_SMTP_SECURE` | नहीं | `false` | implicit TLS (465) के लिए `true`, STARTTLS (587) के लिए `false` |
| `MAIL_SMTP_USER` | नहीं | — | SMTP user |
| `MAIL_SMTP_PASS` | नहीं | — | SMTP password |
| `MAIL_TIMEOUT_MS` | नहीं | `15000` | एक भेजने का बजट (ms) |
| `RECOVERY_EMAIL_CODES` | नहीं | `false` | Recovery server पर: अपने `MAIL_*` से अपने codes भेजता है |
| `WALLET_BACKUP_ENCRYPTION_KEY` | किसी भी sign-in door के साथ | — | हर सहेजे गए wallet backup को at rest एन्क्रिप्ट करती है (AES-256-GCM, 32 bytes base64/hex), और हर wallet app की signing key को भी। केवल environment में रहती है: database की कॉपी में device के ciphertext का ciphertext होता है। इसे खोने पर सहेजे गए backups फिर से नहीं दिए जा सकते और कोई भी app identity token sign नहीं कर सकता |
| `WALLET_BACKUP_ENCRYPTION_PREVIOUS_KEYS` | नहीं | — | rotation के लिए comma से अलग पुरानी keys, केवल पढ़ने के लिए; `npm run backups:reencrypt` के बाद हटाएँ |
| `STELLAR_NETWORK` | नहीं | `testnet` | fallback Stellar नेटवर्क (`public` / `testnet`) |
| `STELLAR_HORIZON_URL_PUBLIC` | नहीं | `https://horizon.stellar.org` | Mainnet Horizon का base URL |
| `STELLAR_HORIZON_URL_TESTNET` | नहीं | `https://horizon-testnet.stellar.org` | Testnet Horizon का base URL |
| `STELLAR_RPC_URL_MAINNET` | नहीं | `https://soroban-rpc.mainnet.stellar.gateway.fm` | USDT0 transfers के लिए Stellar mainnet का Soroban RPC (उपयोग से पहले passphrase जाँचा जाता है)। सार्वजनिक endpoint rate limited है: production में किसी प्रदाता का उपयोग करें |
| `USDT0_FEE_WRAPPER` | USDT0 पर मर्चेंट फ़ीस के लिए | — | USDT0 के OFT और token से बँधा deployed `contracts/soroban/usdt0-fee-wrapper`। इसके बिना मर्चेंट फ़ीस वाला USDT0 transfer `merchant_fee_unsupported` लौटाता है; जो contract pinned wasm नहीं चलाता या किसी और से बँधा है, वह `503 misconfigured` लौटाता है। यह plan commission भी ले जाता है; इसके बिना USDT0 transfers पर कोई commission नहीं लगता। |
| `CCTP_IRIS_API_URL` | नहीं | `https://iris-api.circle.com` | Circle की attestation API (Iris), USDC bridge की fees और transfer status के लिए। Public, कोई key नहीं |
| `CCTP_IRIS_TIMEOUT_MS` | नहीं | `10000` | हर Iris request का timeout, milliseconds में |
| `SOLANA_RPC_URL_MAINNET` | नहीं | `https://api.mainnet-beta.solana.com` | `prod` कुंजियों के लिए Solana RPC (mainnet-beta; उपयोग से पहले genesis hash जाँचा जाता है)। सार्वजनिक endpoint rate-limited है: production में किसी प्रदाता का उपयोग करें |
| `SOLANA_RPC_URL_DEVNET` | नहीं | `https://api.devnet.solana.com` | `dev` कुंजियों के लिए Solana RPC (devnet) |
| `SOLANA_RPC_TIMEOUT_MS` | नहीं | `10000` | एक Solana RPC कॉल का बजट (ms) |
| `MONAD_RPC_URL_MAINNET` | नहीं | `https://rpc.monad.xyz` | `prod` कुंजियों के लिए Monad RPC (chain id 143, उपयोग से पहले जाँचा जाता है) |
| `MONAD_RPC_URL_TESTNET` | नहीं | `https://testnet-rpc.monad.xyz` | `dev` कुंजियों के लिए Monad RPC (chain id 10143) |
| `MONAD_RPC_TIMEOUT_MS` | नहीं | `10000` | एक Monad RPC कॉल का बजट (ms) |
| `MONAD_LOG_BLOCK_RANGE` | नहीं | `100` | एक `eth_getLogs` कितने blocks तक फैल सकता है — RPC प्रदाता की सीमा (सार्वजनिक RPC 100 की अनुमति देता है) |
| `MONAD_RELAYER_PRIVATE_KEY` | नहीं | — | Relayer कुंजी (32-byte hex)। सेट होने पर हर Monad intent को अपना deposit address मिलता है और relayer deposits को fee घटाकर merchant तक forward करता है। इसमें केवल gas का पैसा होता है: इसके deploy किए forwarders किसी और को भुगतान नहीं कर सकते |
| `MONAD_DEPOSIT_TOKEN_FEES` | नहीं | — | हर ERC-20 deposit पर relayer fee, JSON `{"0xToken": "0.05"}` टोकन इकाइयों में। जिस टोकन की प्रविष्टि नहीं वह मुफ़्त forward होता है (gas relayer देता है) |
| `ARC_RPC_URL_MAINNET` | नहीं | `https://rpc.mainnet.arc.io` | `prod` कुंजियों के लिए Arc RPC (chain id 5042, उपयोग से पहले जाँचा जाता है) |
| `ARC_RPC_URL_TESTNET` | नहीं | `https://rpc.testnet.arc.io` | `dev` कुंजियों के लिए Arc RPC (Arc Testnet, chain id 5042002) |
| `ARC_RPC_TIMEOUT_MS` | नहीं | `10000` | एक Arc RPC call का budget (ms) |
| `ARC_LOG_BLOCK_RANGE` | नहीं | `5000` | Arc पर एक `eth_getLogs` कितने blocks तक फैल सकता है: प्रदाता की सीमा (सार्वजनिक RPC 10,000 की अनुमति देता है) |
| `ARC_RELAYER_PRIVATE_KEY` | नहीं | कोई नहीं | Arc relayer key (32-byte hex), Monad पर `MONAD_RELAYER_PRIVATE_KEY` की तरह: set होने पर हर Arc link को अपना deposit address मिलता है; set न होने पर Arc links अस्वीकार होते हैं। केवल gas का पैसा (USDC) रखती है; कभी sandbox treasury या Monad relayer की key नहीं (boot दोनों को अस्वीकार करता है) |
| `ARC_DEPOSIT_TOKEN_FEES` | नहीं | कोई नहीं | Arc पर हर ERC-20 deposit पर relayer fee, JSON `{"0xToken": "0.05"}` टोकन इकाइयों में। USDC को प्रविष्टि की ज़रूरत नहीं (उसकी fee gas से तय होती है); जिस दूसरे टोकन की प्रविष्टि नहीं वह मुफ़्त forward होता है |
| `SANDBOX_DEPOSIT_SEED` | नहीं | कोई नहीं | Sandbox का HD seed (16 से 64 bytes, hex)। `SANDBOX_TREASURY_PRIVATE_KEY` के साथ sandbox चालू करता है: deposit addresses वाले networks पर `dev` key के links test networks पर settle होते हैं। सिर्फ़ test funds |
| `SANDBOX_TREASURY_PRIVATE_KEY` | नहीं | कोई नहीं | Sandbox treasury key (32-byte hex): EVM test networks पर sandbox के payouts और refunds देती है, और बाकी हर network पर treasury की अपनी key का root है (हर network के लिए HKDF)। कभी mainnet key नहीं; boot `MONAD_RELAYER_PRIVATE_KEY` / `ARC_RELAYER_PRIVATE_KEY` को refuse करता है |
| `SANDBOX_RPC_URLS` | नहीं | public test-network RPCs | Comma से अलग `net=url` pairs, जो किसी test network का node बदलते हैं (एक JSON-RPC URL; सिवाय `sui` के, जो GraphQL URL है, और `aptos` के, जो उसकी REST API का `/v1` base है)। हर एक पर भरोसा करने से पहले उसके test network की chain identity जाँची जाती है |
| `SANDBOX_CUSD_ADDRESSES` | नहीं | कोई नहीं | `net=0x...` pairs: cUSD कहाँ deploy हुआ (`npm run sandbox:deploy-cusd`)। बिना entry वाला cUSD network unavailable रहता है |
| `SANDBOX_RPC_TIMEOUT_MS` | नहीं | `15000` | Sandbox की एक test-network call का budget (ms) |
| `STELLAR_BASE_FEE` | नहीं | `100` | tx builds के लिए Stellar base fee (stroops) |
| `STELLAR_TX_TIMEOUT` | नहीं | `300` | ट्रांज़ैक्शन timeout (सेकंड) |
| `STELLAR_SWAP_FEE_WALLET` | जब fee > 0 हो | — | swap fees के लिए प्लेटफ़ॉर्म का G... account |
| `STELLAR_SWAP_FEE_BPS` | नहीं | `65` | basis points में swap fee |
| `STELLAR_SWAP_SLIPPAGE_BPS` | नहीं | `50` | swap slippage की डिफ़ॉल्ट सहनशीलता (bps) |
| `STELLAR_SWAP_MAX_SLIPPAGE_BPS` | नहीं | `500` | caller के slippage की सख्त ऊपरी सीमा (bps) |
| `STELLAR_SWAP_SINGLE_INFLIGHT` | नहीं | `false` | `true` होने पर, उसी source के लिए non-expired PENDING swap पहले से हो तो 409 |
| `NEAR_INTENTS_BASE_URL` | नहीं | `https://1click.chaindefuser.com` | NEAR Intents की 1Click API, क्रॉस-चेन swaps के लिए |
| `NEAR_INTENTS_API_KEY` | अनुशंसित | — | 1Click partner key (`X-API-Key`)। इसके बिना 1Click अपनी 0.2% fee जोड़ता है और commission का आधा रख लेता है |
| `NEAR_INTENTS_FEE_RECIPIENT` | plan commission होने पर | — | वह NEAR account जिसे क्रॉस-चेन commission मिलता है (`appFees`)। Plan दर के साथ unset: `503 misconfigured` |
| `SWAP_COMMISSION_DEV_WAIVER` | नहीं | `false` | production के बाहर, जिस plan commission का recipient (`NEAR_INTENTS_FEE_RECIPIENT`, `SOLANA_SWAP_FEE_WALLET`, `MONAD_SWAP_FEE_WALLET`) set नहीं है, उसे `503 misconfigured` लौटाने के बजाय माफ़ करें (और log करें)। केवल local service के लिए: `NODE_ENV=production` होने पर boot इसे अस्वीकार करता है |
| `NEAR_INTENTS_TIMEOUT_MS` | नहीं | `20000` | एक 1Click call का budget (ms) |
| `NEAR_INTENTS_TOKENS_PREFETCH` | नहीं | `true` | Boot पर 1Click की token list fetch करें; बाद में वह background में refresh होती है जबकि मौजूदा list दी जाती है। `false` पहला fetch पहले caller पर छोड़ता है |
| `CROSS_CHAIN_SWAP_SLIPPAGE_BPS` | नहीं | `100` | क्रॉस-चेन default slippage (bps); minimum से नीचे NEAR Intents refund करता है |
| `CROSS_CHAIN_SWAP_MAX_SLIPPAGE_BPS` | नहीं | `500` | Caller जितनी अधिकतम slippage माँग सकता है |
| `CROSS_CHAIN_SWAP_DEADLINE_SECONDS` | नहीं | `1800` | Deposit address कितनी देर deposit स्वीकार करता है; बाद वाले refund होते हैं |
| `SOLANA_SWAP_FEE_WALLET` | plan commission होने पर | — | उन token accounts का owner जिनमें Solana swap commission जमा होता है (Jupiter `feeAccount`, हर output mint के लिए एक — पहले बनाएँ)। Plan दर के साथ unset: `503 misconfigured` |
| `MONAD_SWAP_FEE_WALLET` | plan commission होने पर | — | वह address जिसे Monad swap commission मिलता है (Kuru Flow `referrerAddress`) |
| `JUPITER_BASE_URL` | नहीं | `https://lite-api.jup.ag/swap/v1` | Jupiter Swap API; key के साथ `https://api.jup.ag/swap/v1` |
| `JUPITER_API_KEY` | नहीं | — | Jupiter API key (`x-api-key`), ऊँची limits के लिए |
| `JUPITER_TIMEOUT_MS` | नहीं | `15000` | एक Jupiter call का budget (ms) |
| `KURU_BASE_URL` | नहीं | `https://ws.kuru.io` | Kuru Flow API (Monad) |
| `KURU_API_KEY` | production के लिए | — | Kuru Flow API key (`X-API-Key`)। इसके बिना हर address को प्रति सेकंड एक request तक सीमित token मिलता है |
| `KURU_TIMEOUT_MS` | नहीं | `15000` | एक Kuru Flow call का budget (ms) |
| `KURU_MERCHANT_FEE_ROUTER` | Monad पर मर्चेंट फ़ीस के लिए | — | Kuru Flow के router के लिए deployed `contracts/MerchantFeeSwapRouter.sol`। इसके बिना मर्चेंट फ़ीस वाला Monad swap `merchant_fee_unsupported` लौटाता है; जिस address का code artifact वाला नहीं है, वह `503 misconfigured` लौटाता है |
| `ANALYTICS_CACHE_TTL_MS` | नहीं | `10000` | `/v1/summary`, `/v1/summary/series` और `/v1/balances` हर consumer और network के लिए एक जवाब कितने समय तक दोबारा इस्तेमाल करते हैं (ms), हर replica में। `0` इसे बंद करता है |
| `OBSERVER_ENABLED` | नहीं | `true` | `true` / `false` — on-chain reconciler |
| `OBSERVER_INTERVAL_MS` | नहीं | `15000` | Observer poll interval (ms, न्यूनतम 1000) |
| `OBSERVER_BATCH_SIZE` | नहीं | `50` | प्रति observer tick अधिकतम intents/swaps |
| `PAYMENT_INTENT_TTL_SECONDS` | नहीं | `3600` | `EXPIRED` होने से पहले बिना भुगतान वाले intent की आयु |
| `PAYMENT_LINK_CHECKOUT_URL` | नहीं | `https://payments.cosmospay.lat` | मर्चेंट फ़ीस वाला Stellar payment link जो hosted checkout खोलता है (`<url>/<id>`) |
| `PAYMENT_LINK_API_URL` | नहीं | `WALLET_AUTH_PUBLIC_BASE_URL` | इस API का gateway पर सार्वजनिक URL, जिसे मर्चेंट फ़ीस वाला Solana payment link अपने Solana Pay transaction request के रूप में बताता है; इसके बिना ऐसा link `503 misconfigured` लौटाता है |
| `WEBHOOK_TIMEOUT_MS` | नहीं | `5000` | पुराना webhook timeout fallback (ms) |
| `WEBHOOK_CONNECT_TIMEOUT_MS` | नहीं | `3000` | outbound webhook का connect budget (ms) |
| `WEBHOOK_READ_TIMEOUT_MS` | नहीं | `5000` | outbound webhook का read budget (ms) |
| `WEBHOOK_MAX_RESPONSE_BYTES` | नहीं | `65536` | पढ़ी जाने वाली webhook response body का अधिकतम आकार |
| `WEBHOOK_MAX_ATTEMPTS` | नहीं | `3` | delivery retry की संख्या |
| `WEBHOOK_BACKOFF_MS` | नहीं | `2000` | retries के बीच linear backoff (ms) |
| `WEBHOOK_SIGNATURE_HEADER` | नहीं | `x-cosmos-signature` | integrators को भेजा जाने वाला HMAC header |
| `WEBHOOK_SWEEP_ENABLED` | नहीं | `true` | crash से अटकी deliveries को recover करना। incident switch |
| `WEBHOOK_SWEEP_INTERVAL_MS` | नहीं | `60000` | Sweeper interval (ms, न्यूनतम 1000) |
| `WEBHOOK_PAYLOAD_RETENTION_DAYS` | नहीं | `30` | settle हुई delivery body को redact करने से पहले रखने के दिन। `0` उसे हमेशा रखता है |
| `REQUEST_LOG_RETENTION_DAYS` | नहीं | `30` | `request_log` rows (payer IP / user-agent) रखने के दिन। `0` prune बंद करता है |
| `ACTIVITY_RETENTION_DAYS` | नहीं | `30` | `activity_event` rows (client IP / user-agent / `props`) रखने के दिन। उसी job द्वारा prune। `0` events को हमेशा रखता है |
| `REQUEST_LOG_PRUNE_INTERVAL_MS` | नहीं | `3600000` | Retention timer interval (ms) |
| `REQUEST_LOG_PRUNE_BATCH_SIZE` | नहीं | `1000` | प्रति delete batch rows (हर lock को छोटा रखता है) |
| `REQUEST_LOG_PRUNE_MAX_PER_CYCLE` | नहीं | `50000` | प्रति tick जाँची जाने वाली rows की सख्त सीमा |
| `PLATFORM_METRICS_ENABLED` | नहीं | `true` | प्लेटफ़ॉर्म metrics job (देखें *प्लेटफ़ॉर्म metrics*)। `false` उसे रोकता है; कंसोल routes stored आँकड़े serve करते रहते हैं |
| `PLATFORM_METRICS_INTERVAL_MS` | नहीं | `900000` | कितनी बार चलता है (ms, न्यूनतम 60000)। हर run खत्म हुए दिन को पूरा करता है और Stellar wallets को अधिकतम 1500 pages तक scan करता है |
| `PLATFORM_METRICS_STELLAR_WALLETS` | नहीं | — | और Stellar accounts (`G...`, comma से अलग) जो on-chain Cosmos wallets के रूप में गिने जाते हैं, हर wallet account, दर्ज address और `STELLAR_SWAP_FEE_WALLET` के अलावा। एक अमान्य account boot रोक देता है |
| `PLATFORM_METRICS_CLOUDFLARE_API_TOKEN` | नहीं | — | Web traffic आँकड़े चालू करता है: Zone > Analytics > Read वाला एक Cloudflare API token (और सिर्फ़ नाम से दी गई zone के लिए Zone > Zone > Read) |
| `PLATFORM_METRICS_CLOUDFLARE_ZONES` | नहीं | `cosmospay.lat,cosmosapp.lat` | Zones, comma से अलग: `name` या `name:<32-hex id>` |
| `SWAGGER_ENABLED` | नहीं | `production` में बंद | `/docs` प्रकाशित करना (Express middleware, कोई guards नहीं) |
| `OPENAPI_SERVER_URL` | नहीं | — | export किए गए OpenAPI में डाला जाने वाला gateway host |
| `BLINDPAY_API_KEY` | नहीं | — | BlindPay production instance की API key, `prod` keys के लिए |
| `BLINDPAY_INSTANCE_ID` | जब API key सेट हो | — | BlindPay instance id (`in_...`) |
| `BLINDPAY_BASE_URL` | नहीं | `https://api.blindpay.com/v1` | BlindPay API का base URL |
| `BLINDPAY_WEBHOOK_SECRET` | जब API key सेट हो | — | आने वाले BlindPay webhooks के लिए Svix secret: पूरा `whsec_…` value, जिसकी key कम से कम 24 bytes में decode होनी चाहिए (boot पर जाँचा जाता है) |
| `BLINDPAY_API_KEY_DEV` | नहीं | — | BlindPay development instance की API key, `dev` keys के लिए। सेट न होने पर BlindPay routes `dev` keys को `503 misconfigured` लौटाते हैं |
| `BLINDPAY_INSTANCE_ID_DEV` | जब dev API key सेट हो | — | development instance id (`in_...`) |
| `BLINDPAY_WEBHOOK_SECRET_DEV` | जब dev API key सेट हो | — | development instance के webhook endpoint का Svix secret; `BLINDPAY_WEBHOOK_SECRET` जैसे ही नियम |
| `BLINDPAY_TIMEOUT_MS` | नहीं | `15000` | BlindPay HTTP client timeout (ms) |
| `DEFINDEX_API_KEY` | नहीं | — | DeFindex की सर्वर API कुंजी। routes केवल `PLUGINS_ENABLED` में `defindex` होने पर मौजूद हैं; कुंजी के बिना वे `503 misconfigured` लौटाते हैं |
| `DEFINDEX_BASE_URL` | नहीं | `https://api.defindex.io` | DeFindex API base URL |
| `DEFINDEX_TIMEOUT_MS` | नहीं | `30000` | DeFindex HTTP timeout (ms) |
| `DEFINDEX_MAX_FEE_STROOPS` | नहीं | `10000000` | बना हुआ DeFindex transaction अपने signer से अधिकतम कितना ले सकता है, inclusion और Soroban resource fee मिलाकर (stroops); इससे ऊपर का build `502 provider_error` के साथ अस्वीकार होता है |
| `ELDORADO_CLIENT_ID` | नहीं | कोई नहीं | वह ClientID जो El Dorado किसी integrator को देता है। `ELDORADO_REFERRAL_ID` के साथ यह `POST /v1/onramp/p2p/quotes` और `POST /v1/offramp/p2p/quotes` चालू करता है और हर session का order जोड़ता है; दोनों के बिना वे routes `503 misconfigured` लौटाते हैं |
| `ELDORADO_REFERRAL_ID` | नहीं | कोई नहीं | वह ReferralID जो `ELDORADO_CLIENT_ID` के साथ आता है |
| `ELDORADO_PUBLIC_REFERRAL_ID` | नहीं | कोई नहीं | वह ReferralID जो साझा public key के quotes और sessions `ELDORADO_REFERRAL_ID` की जगह लेकर जाते हैं; El Dorado से सबसे ऊँचे commission वाली id माँगें। खाली: public key `ELDORADO_REFERRAL_ID` इस्तेमाल करती है |
| `ELDORADO_API_REFERRAL_ID` | नहीं | कोई नहीं | ऐसी ReferralID जिसका source type API है (widget वाली नहीं): direct flow के sign-ins, quotes और orders इसे लेकर जाते हैं। `ELDORADO_CLIENT_ID` और `P2P_DIRECT_SESSION_SECRET` के साथ यह payer के page से ARS charge चुकाना चालू करती है (`p2pDirect`)। खाली: flow बंद है |
| `P2P_DIRECT_SESSION_SECRET` | नहीं | कोई नहीं | base64 या hex में 32 या ज़्यादा random bytes (`openssl rand -base64 32`): payer के marketplace sign-in को उस `X-Payer-Session` में seal करता है जो page रखता है (AES-256-GCM)। हर दूसरे secret से अलग होना चाहिए; इसे बदलने से सभी payers sign out हो जाते हैं। खाली: direct flow बंद है |
| `ELDORADO_TIMEOUT_MS` | नहीं | `10000` | P2P marketplace को एक call का budget (ms) |
| `ELDORADO_WEBHOOK_JWKS_URL_MAINNET` | नहीं | `https://api.eldorado.io/api/.well-known/jwks.json` | वह जगह जहाँ P2P marketplace उन keys को publish करता है जिनसे उसके mainnet order webhooks signed होते हैं (`POST /v1/onramp/p2p/webhooks`) |
| `ELDORADO_WEBHOOK_JWKS_URL_TESTNET` | नहीं | `https://api-testnet.eldorado.io/api/.well-known/jwks.json` | sandbox के लिए वही |
| `EXPLORER_OIDC_ISSUER` | नहीं | — | Cosmos Explorer का अपना OIDC issuer, ठीक वैसा जैसा उसका discovery document बताता है, https पर (Authentik का issuer slash पर खत्म होता है)। `EXPLORER_OIDC_CLIENT_ID` के साथ यह `GET /v1/explorer/account` चालू करता है, जो explorer के RS256 access tokens को issuer के JWKS से जाँचता है। दोनों या कोई नहीं (वरना boot मना कर देता है); सेट न हो तो route `503 explorer_link_disabled` देता है |
| `EXPLORER_OIDC_CLIENT_ID` | issuer के साथ | — | explorer का OIDC client id: access token का `aud` ठीक यही होना चाहिए |
| `KOYWE_API_URL` | नहीं | `https://api.koywe.com` | Bank transfer partner की production API (`public` network के charges) |
| `KOYWE_API_KEY` | mainnet पर bank transfers के लिए | — | Partner की API key; `KOYWE_SECRET`, `KOYWE_ORGANIZATION_ID` और `KOYWE_WEBHOOK_SECRET` के साथ mainnet पर bank transfers चालू करती है |
| `KOYWE_SECRET` | API key के साथ | — | उस API key का secret |
| `KOYWE_ORGANIZATION_ID` | API key के साथ | — | Partner पर Cosmos Pay का organization: sellers के accounts इसके तहत merchants हैं |
| `KOYWE_MERCHANT_ID` | pooled mode के लिए | — | Cosmos Pay का अपना merchant, केवल `KOYWE_POOLED_ENABLED` के साथ |
| `KOYWE_WEBHOOK_SECRET` | API key के साथ | — | वह secret जिससे webhook endpoint register है (32 या ज़्यादा characters); deliveries इससे verify होती हैं. Sandbox वाले से अलग होना चाहिए |
| `KOYWE_SANDBOX_API_URL` | नहीं | `https://api-sandbox.koywe.com` | Partner का sandbox (`testnet` network के charges) |
| `KOYWE_SANDBOX_API_KEY`, `KOYWE_SANDBOX_SECRET`, `KOYWE_SANDBOX_ORGANIZATION_ID`, `KOYWE_SANDBOX_MERCHANT_ID`, `KOYWE_SANDBOX_WEBHOOK_SECRET` | testnet पर bank transfers के लिए | — | Sandbox के लिए वही set |
| `KOYWE_SANDBOX_NETWORK` | नहीं | `POLYGON` | Sandbox हर test charge कहाँ convert करता है: `ETHEREUM`, `POLYGON`, `BASE` या `BSC` |
| `KOYWE_SANDBOX_TOKEN` | नहीं | `USDT` | वह token जिसमें convert होता है: `USDC` या `USDT` (`BSC` पर केवल `USDT`) |
| `KOYWE_POOLED_ENABLED` | नहीं | `false` | बिना approved account वाले sellers के charges Cosmos Pay का merchant ले (पैसा Cosmos Pay के account से गुज़रता है) |
| `KOYWE_DOCUMENT_PEPPER` | bank transfers के लिए | — | वह key (32 या ज़्यादा characters) जिसके तहत payers के documents hash होते हैं. इसके बिना कोई bank transfer offer नहीं होता. Open transfers रहते इसे कभी न बदलें |
| `KOYWE_ACCOUNT_HOLDER` | नहीं | — | Pooled account के लिए दिखाया गया holder |
| `KOYWE_ALIAS`, `KOYWE_CVU` | नहीं | — | Pooled account का alias और CVU (22 अंक) बदलते हैं |
| `KOYWE_MIN_ARS`, `KOYWE_MAX_ARS` | नहीं | `1000`, `5000000` | वे amounts जो एक charge bank transfer से माँग सकता है |
| `MANTECA_API_URL` | नहीं | `https://api.manteca.dev` | Regional payments partner का production API (`public` network) |
| `MANTECA_API_KEY` | mainnet पर local payments के लिए | — | Partner की API key, पूरे account के लिए: सिर्फ़ server पर रखें। `MANTECA_WEBHOOK_SECRET` के साथ यह mainnet पर local payments चालू करती है। Sandbox वाली से अलग होनी चाहिए |
| `MANTECA_WEBHOOK_SECRET` | API key के साथ | — | Partner के webhooks के लिए उसके यहाँ registered secret (32 characters या ज़्यादा)। Sandbox वाले से अलग होना चाहिए |
| `MANTECA_SANDBOX_API_URL` | नहीं | `https://sandbox.manteca.dev` | Partner का sandbox (`testnet` network; कोई असली पैसा नहीं चलता) |
| `MANTECA_SANDBOX_API_KEY`, `MANTECA_SANDBOX_WEBHOOK_SECRET` | testnet पर local payments के लिए | — | Sandbox के लिए वही जोड़ी |
| `TRUSTLESS_WORK_API_KEY_TESTNET` | testnet पर सुरक्षित भुगतान के लिए | — | testnet के लिए Trustless Work की API key (`dev` keys)। Routes केवल `PLUGINS_ENABLED` में `trustless-work` होने पर मौजूद हैं; key के बिना वे testnet पर `503 misconfigured` लौटाते हैं। `TRUSTLESS_WORK_PLATFORM_SECRET_TESTNET` भी ज़रूरी है |
| `TRUSTLESS_WORK_BASE_URL_TESTNET` | नहीं | `https://dev.api.trustlesswork.com` | testnet के लिए Trustless Work की V1 API |
| `TRUSTLESS_WORK_PLATFORM_SECRET_TESTNET` | API key के साथ | — | Cosmos Pay का platform account (S...): deploys और platform के disputes sign करता है, उनका XLM चुकाता है और platform fee प्राप्त करता है। USDC को trust करना ज़रूरी है। एक hot key: इसकी fees sweep करें |
| `TRUSTLESS_WORK_RESOLVER_SECRET_TESTNET` | `REFUND_BUYER` / `RELEASE_MERCHANT` के लिए | — | Automatic dispute resolver (S...)। Unset होने पर ये policies create पर `503 misconfigured` लौटाती हैं। Platform key से अलग होनी चाहिए |
| `TRUSTLESS_WORK_OPS_RESOLVER_TESTNET` | `MANUAL_REVIEW` के लिए | — | Ops resolver का address (G...), जिसके लिए wallet में sign किया जाता है। Unset होने पर `MANUAL_REVIEW` create पर `503 misconfigured` लौटाता है। दोनों keys से अलग होना चाहिए |
| `TRUSTLESS_WORK_DEPLOYER_CONTRACT_TESTNET` | नहीं | — | Pin: deploy को यही Trustless Work deployer contract (C...) call करना होगा। Unset होने पर यह हर deploy पर log होता है |
| `TRUSTLESS_WORK_CONTRACT_WASM_HASH_TESTNET` | नहीं | — | Pin: deploy को यही contract wasm (64 hex) install करना होगा। Unset होने पर यह हर deploy पर log होता है |
| `TRUSTLESS_WORK_*_MAINNET` | नहीं | — | `prod` keys के लिए वही set (`_API_KEY`, `_BASE_URL` जिसका default `https://api.trustlesswork.com` है, `_PLATFORM_SECRET`, `_RESOLVER_SECRET`, `_OPS_RESOLVER`, `_DEPLOYER_CONTRACT`, `_CONTRACT_WASM_HASH`) |
| `TRUSTLESS_WORK_PLATFORM_FEE_BPS` | नहीं | `165` | सुरक्षित भुगतान पर Cosmos Pay की fee, basis points में; Trustless Work अपनी तय 30 जोड़ता है (कुल 1.95%)। बदलाव के बाद बने payments पर लागू होती है |
| `TRUSTLESS_WORK_TIMEOUT_MS` | नहीं | `30000` | एक Trustless Work call का budget (ms) |
| `TRUSTLESS_WORK_MAX_FEE_STROOPS` | नहीं | `20000000` | सुरक्षित भुगतान का कोई transaction अपने signer से अधिकतम कितना ले सकता है, inclusion और Soroban resource fee मिलाकर (stroops); इससे ऊपर का build `502 provider_error` के साथ अस्वीकार होता है। 2 XLM, deploy के लिए |
| `PLUGINS_ENABLED` | नहीं | — | इस deployment द्वारा दिए जाने वाले plugins के slugs, अल्पविराम से अलग: `plugins/` के sandboxed plugins, और native `blindpay`, `defindex`, `eldorado` व `trustless-work`। खाली होने पर कोई नहीं; जो plugin सूचीबद्ध नहीं है वह कभी load नहीं होता |
| `PLUGINS_SECRET` | जब किसी enabled plugin में secret settings हों | — | Plugin installations की secret settings को seal करता है (कम से कम 32 अक्षर)। इसे बदलने पर सभी stored plugin secrets पढ़े नहीं जा सकते |
| `PLUGINS_TRUSTED_KEYS` | नहीं | — | Cosmos Pay support के अलावा वे signers जिनके plugins यहाँ चलते हैं: comma से अलग `<keyId>:<base64url Ed25519 public key>`। किसी और का sign किया, या sign के बाद बदला गया plugin boot रोक देता है |
| `PLUGINS_ALLOW_UNSIGNED` | नहीं | `false` | बिना `signature.json` के plugins चलाएँ, local में एक लिखने के लिए। केवल तभी accept होता है जब `NODE_ENV` `development` या `test` पर set हो और `STELLAR_NETWORK` `public` न हो |
| `KYC_REDIRECT_URL_WHITELIST` | नहीं | — | प्रति consumer KYC redirect hosts की allow-list |
| `WALLET_AUTH_AUTHENTIK_API_TOKEN` | किसी app के अपने Google / GitHub के लिए | — | एक Authentik API token जिसे sources, flows और stages manage करने की अनुमति हो। इसके साथ, किसी wallet app का save किया गया OAuth client केवल उसी app का एक Authentik source बन जाता है (`PUT /v1/wallet-apps/{id}/oauth/{method}`)। इसे `WALLET_AUTH_OIDC_ISSUER` चाहिए (Authentik का API उसी के origin पर है) और recovery server पर यह अस्वीकार होता है। सेट न होने पर client save करने पर `503 misconfigured` मिलता है, और apps केवल deployment के Google और GitHub sources का उपयोग करते हैं |
| `WALLET_AUTH_RETURN_URLS` | नहीं | — | ऐप के URL, कॉमा से अलग, जिन पर wallet साइन-इन का callback redirect कर सकता है (`POST /v1/wallet/auth/oauth/authorize` पर `returnTo`): एक custom scheme, एक universal/app link, या `http://127.0.0.1/…` (कोई भी port)। सटीक मिलान; loopback के बाहर plain http, query वाली, या `javascript:`/`data:`/`file:` वाली entry boot पर अस्वीकार होती है। सेट न होने पर हर callback पेज दिखाता है और `returnTo` पर `400 wallet_return_url_not_allowed` मिलता है |
| `WALLET_AUTH_SIGNERS_HORIZON_URL` | नहीं | `STELLAR_NETWORK` का Horizon | बताता है कि किसी खाते के लिए कौन साइन कर सकता है; तब पढ़ा जाता है जब रिकवर किया गया wallet उस key से साइन करता है जिसने उसकी master की जगह ली। यह वही ledger होना चाहिए जिस पर wallets हैं: दूसरा 404 देता है और साइन-इन `400 wallet_signature_invalid` होता है |
| `WALLET_RECOVERY_SPONSOR_NETWORK_PASSPHRASE` | नहीं | `STELLAR_NETWORK` की passphrase | वह नेटवर्क जिसके लिए sponsored recovery setup (`POST /v1/wallet/recovery/setup`) बनाया जाता है |
| `WALLET_RECOVERY_SPONSOR_HORIZON_URL` | नहीं | `STELLAR_NETWORK` का Horizon | वह Horizon जिससे sponsored recovery setup खाता पढ़ता है |
| `RATE_LIMIT_ENABLED` | नहीं | `true` | XLM खर्च करने वाले रूट्स पर प्रति पता सीमाएँ। incident switch |
| `RATE_LIMIT_PRUNE_INTERVAL_MS` | नहीं | `600000` | counter-window prune interval (ms, न्यूनतम 1000) |
| `ZK_PAYMENTS_TESTNET_TOKEN` | testnet पर निजी भुगतान के लिए | कोई नहीं | Testnet पर Cosmos Pay का confidential token (C...)। इसकी मौजूदगी `dev` keys के लिए निजी भुगतान चालू करती है; इसके साथ, set में `_RPC_URL` को छोड़कर हर दूसरा variable boot पर ज़रूरी है |
| `ZK_PAYMENTS_TESTNET_AUDITOR_REGISTRY` | token के साथ | कोई नहीं | वह auditor registry जिसमें id 0 के तहत Cosmos Pay की key है (C...) |
| `ZK_PAYMENTS_TESTNET_VERIFIER` | token के साथ | कोई नहीं | वह UltraHonk verifier registry जिससे token proofs जाँचता है (C...) |
| `ZK_PAYMENTS_TESTNET_AUDITOR_SECRET` | token के साथ | कोई नहीं | Auditor scalar `k` (64 hex): token पर हर confidential राशि इसी से decrypt होती है। Gateway secret जितना ही संवेदनशील secret; repository में कभी नहीं |
| `ZK_PAYMENTS_TESTNET_FEE_ACCOUNT` | token के साथ | कोई नहीं | वह account जिसमें 0.18% commission transfer होता है (G...), token पर registered |
| `ZK_PAYMENTS_TESTNET_DEPLOYED_LEDGER` | token के साथ | कोई नहीं | वह ledger जिस पर token deploy हुआ, जहाँ से wallet अपना balance replay करता है |
| `ZK_PAYMENTS_TESTNET_RPC_URL` | नहीं | `https://soroban-testnet.stellar.org` | वह Soroban RPC जिससे निजी भुगतान chain पढ़ते हैं; उपयोग से पहले उसका network passphrase जाँचा जाता है |
| `ZK_PAYMENTS_MAINNET_*` | नहीं | कोई नहीं | `prod` keys के लिए वही set (`_TOKEN`, `_AUDITOR_REGISTRY`, `_VERIFIER`, `_AUDITOR_SECRET`, `_FEE_ACCOUNT`, `_DEPLOYED_LEDGER`, `_RPC_URL`)। Unset होने पर mainnet पर निजी भुगतान बंद रहते हैं। वहाँ `_RPC_URL` का कोई default नहीं है और set के साथ ज़रूरी है |

पुराना `STELLAR_HORIZON_URL` boot पर अस्वीकार कर दिया जाता है — इसके बजाय
`STELLAR_HORIZON_URL_PUBLIC` / `STELLAR_HORIZON_URL_TESTNET` का उपयोग करें।

## शुरुआत करें

```bash
cp .env.example .env          # set DATABASE_URL and a strong APISIX_GATEWAY_SECRET
npm install
npm run db:generate           # prisma generate
npm run db:migrate            # create the schema (needs a running Postgres)
npm run start:dev
```

एक secret बनाएँ:

```bash
openssl rand -hex 32
```

वही जाँचें चलाएँ जो CI चलाता है (database की ज़रूरत नहीं — Prisma mock किया गया है):

```bash
npm run lint
npm test                 # unit suites (src/**/*.spec.ts)
npm run test:e2e         # e2e suites (test/*.e2e-spec.ts)
npm run openapi:check    # the committed contract matches the controllers
npm run readme:check     # the seven READMEs match in structure and list every route
```

## APISIX रूट कॉन्फ़िगरेशन

dev platform का route helper (`paydev/src/utils/apisix.ts`) पहले से ही
`Authorization: Bearer <token>` को `apikey` header में बदलता है, `key-auth` validate करता है,
और proxy करने से पहले credentials हटा देता है। किसी रूट को इस सर्विस की ओर मोड़ने के लिए,
`proxy-rewrite` plugin में **gateway secret injection** जोड़ें ताकि header
यहाँ पहुँचे — और client की भेजी हर कॉपी हटा दें:

```jsonc
"proxy-rewrite": {
  "regex_uri": ["^/payments-api/(.*)", "/v1/$1"],
  "headers": {
    "set": {
      // must equal APISIX_GATEWAY_SECRET in this service's environment
      "X-Gateway-Secret": "<the-shared-secret>"
    },
    "remove": [
      // credentials
      "Authorization", "apikey", "X-API-KEY",

      // ── Authorization inputs: this service trusts them as-is. ──
      // key-auth does not overwrite them, so whatever the client sends arrives
      // here unless it is removed below (the route then sets them from the
      // consumer's metadata). Leaving any of them out is a privilege escalation:
      //
      //   X-Consumer-Role: admin      → bypasses every scope check
      //   X-Consumer-Permissions      → grants arbitrary scopes
      //   X-Consumer-Env: prod        → moves the caller onto Stellar MAINNET
      //   X-Plan-Swap-Fee-Bps: 0      → zero platform commission on swaps
      //                                 and liquidity-pool withdrawals
      //   X-Consumer-Org              → attribution / plan resolution
      //   X-Consumer-Plan             → plan tier
      //   X-Cosmos-Internal           → admits the call to /v1/admin (every
      //                                 tenant's data, read and write)
      //   X-Cosmos-Admin-Role         → labels the admin audit trail
      //   X-Cosmos-Tos-Cooldown-Ms    → relaxes the KYC email resend limit
      "X-Consumer-Role",
      "X-Consumer-Permissions",
      "X-Consumer-Env",
      "X-Plan-Swap-Fee-Bps",
      "X-Consumer-Org",
      "X-Consumer-Plan",
      "X-Cosmos-Internal",
      "X-Cosmos-Admin-Role",
      "X-Cosmos-Tos-Cooldown-Ms"
    ]
  }
}
```

सफल auth के बाद `key-auth` `X-Consumer-Username` / `X-Credential-Identifier` को
upstream तक forward करता है, client की भेजी हर कॉपी को overwrite करते हुए, और
guard इसी पर निर्भर है।

> **remove सूची एक security control है, और इसे इस repository से verify नहीं किया जा
> सकता।** यह सर्विस इसमें दिए हर header को जैसा है वैसा ही मान लेती है;
> `X-Gateway-Secret` केवल यह साबित करता है कि request किसी gateway से होकर आई, यह नहीं
> कि वे मान ईमानदार हैं। जब भी कोई रूट जोड़ा या कॉपी किया जाए, इस सूची का review करें।
> `X-Cosmos-Internal` अब इस पर निर्भर नहीं है — सर्विस gateway secret से बना MAC verify
> करती है — लेकिन हर `X-Consumer-*` header अब भी निर्भर है, और जो रूट client की भेजी
> copy आगे भेज देता है, वह उसे किसी भी consumer का नाम लेने देता है। सर्विस को private
> network पर रखें ताकि अंदर आने का एकमात्र रास्ता APISIX हो; साझा secret दूसरी परत है,
> अकेली परत नहीं।
>
> production में `X-Plan-Swap-Fee-Bps` न होने पर environment default पर लौटने की बजाय
> `503` लौटता है।
