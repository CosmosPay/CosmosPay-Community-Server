# Cosmos Pay — Microservicio de pagos

[English](../../README.md) · **Español** · [Português](./README.pt.md) · [Deutsch](./README.de.md) · [Français](./README.fr.md) · [हिन्दी](./README.hi.md) · [简体中文](./README.zh.md)

Microservicio de pagos construido con **NestJS 12** + **Prisma 7 (PostgreSQL)**.

Es una aplicación *independiente* de la plataforma para desarrolladores de Cosmos
(`paydev`). La plataforma para desarrolladores es un panel: **emite** API keys para
desarrolladores y **muestra** sus datos. No está en el camino de ninguna solicitud que
haga un cliente — cada llamada va cliente → APISIX → este servicio, así que la
plataforma puede caerse sin que un wallet o una integración lo note (ver
[Ninguna solicitud depende de la plataforma para desarrolladores](#ninguna-solicitud-depende-de-la-plataforma-para-desarrolladores)).
Este servicio se ubica **detrás de APISIX**, que balancea la carga y autentica cada
solicitud antes de reenviarla aquí. Nunca ve las API keys en crudo — solo confía en
lo que el gateway reenvía.

## Cómo se garantiza "solo APISIX"

Una solicitud se acepta únicamente cuando se cumplen **ambas** condiciones (ver
`src/common/guards/apisix.guard.ts`):

1. **Secreto compartido del gateway.** La solicitud incluye `X-Gateway-Secret`, que
   se compara en tiempo constante con `APISIX_GATEWAY_SECRET`. APISIX *inyecta* este
   header en cada solicitud que reenvía y *elimina* cualquier copia enviada por el
   cliente, por lo que un valor correcto solo puede provenir del gateway. (Defensa en
   profundidad: combinarlo con aislamiento de red para que el servicio no sea
   accesible directamente.)
2. **Consumidor autenticado.** El plugin `key-auth` de APISIX, después de validar la
   API key de quien llama, reenvía `X-Consumer-Username` (y
   `X-Credential-Identifier`). El guard exige que el header del consumidor esté
   presente, lo que demuestra que la key se autenticó upstream.

Las rutas pueden excluirse con `@Public()` (lo usan las sondas de salud que el
orquestador consulta directamente). La verificación está siempre activa: no existe
un flag para desactivarla. Para desarrollo local, ejecutar detrás de APISIX o enviar
manualmente `X-Gateway-Secret` + los headers `X-Consumer-*`.

`/v1/admin` abarca a todos los tenants, así que `AdminGuard` además exige que
`X-Cosmos-Internal` lleve un MAC reciente firmado con el secreto del gateway
(`src/admin/console-marker.ts`). Quien llama con una API key nunca tiene ese secreto,
por lo que solo un backend que llame directamente al servicio puede generarlo: la
plataforma para desarrolladores, que decide si la cuenta con sesión iniciada es owner o
admin. No hay una credencial de administración separada. APISIX además elimina el
header de todo lo que reenvía, pero eso es defensa en profundidad: una ruta que olvide
eliminarlo reenvía un valor que ningún cliente podría falsificar.

El pipeline:

```
request → ApisixContextMiddleware  (reads consumer headers → req.gatewayConsumer)
        → ApisixGuard (APP_GUARD)  (verifies secret + consumer, or @Public bypass)
        → ValidationPipe           (DTO validation)
        → Controller / Service     (@CurrentConsumer() gives the consumer)
```

## Estructura del proyecto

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
  checkout-sessions/              checkout sessions: una compra ofrecida en todas las formas en que cobra el comercio,
                                  un webhook; GET /v1/payment-links/checkout-sessions/{id}: la vista del comprador, sin clave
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
  wallet-apps/                    apps de wallet: las apps propias de una organización, que inician la sesión
                                  de sus usuarios con el inicio de sesión del wallet (registro, orígenes, usuarios
                                  por app, tokens de identidad y su conjunto de claves)
  mailer/                         this service's own sender (SMTP): sign-in, recovery and receipt mail
  gateway-keys/                   mints wallet accounts' keys in APISIX (admin client, consumer forwarder)
  analytics/                      summary, balances, API logs, webhook logs
  activity/                       client telemetry ingest + feed (wallet, dashboard)
  admin/                          cross-tenant platform admin (console-only), audited
  platform-metrics/               the platform's own daily figures for the console's monthly and yearly summaries
                                  (aggregates only): sources, the daily job, the Stellar wallets' on-chain moves
  audit/                          audit-trail writer, called inside other modules' transactions
  payment-request-rails/          punto de extensión entre el plugin dueño de las solicitudes de pago (su libro)
                                  y los plugins que las cobran de otra forma (un riel, p. ej. `transfer`)
  plugins/                        plugin runtime + SDK (sdk.ts): folder loader, signatures, V8-isolate sandbox
  native-plugins/                 first-party plugins, imported only when PLUGINS_ENABLED names them:
    blindpay/                     BlindPay: client, Svix verify, sync + webhook, kyc/, onramp/, offramp/, admin/
    defindex/                     DeFindex vaults (Stellar)
    eldorado/                     on-ramp y off-ramp P2P: moneda local y stablecoins en El Dorado (Arbitrum)
    koywe/                        transferencias bancarias en ARS para cobros con QR: cuentas de vendedores (KYB alojado),
                                  instrucciones de depósito, webhook firmado del socio, conversión al token, barrido
    manteca/                      pagos locales en América Latina: la verificación de identidad del titular
                                  en el socio de pagos regionales, el webhook firmado del socio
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

Todas las rutas están versionadas bajo `/v1` (versionado por URI).

Cada ruta figura en el [índice de rutas](#índice-de-rutas) más abajo, con su scope.
**Los esquemas de solicitud y respuesta están en el contrato OpenAPI generado**, que
se regenera a partir de los controllers y DTOs en cada ejecución de CI
(`npm run openapi:check` hace fallar el build si hay divergencias):

- `openapi/openapi.json` / `openapi/openapi.yaml` — versionados en el repositorio, revisables en un diff
- `/docs` — Swagger UI, cuando `SWAGGER_ENABLED=true`
- `/docs/json`, `/docs/yaml` — la misma especificación servida en vivo

| Área                  | Ruta base                | Qué hace                                                  |
| --------------------- | ------------------------ | --------------------------------------------------------- |
| Intenciones de pago   | `/v1/payment-intents`    | Intenciones `pay` en Stellar (SEP-7), Solana (Solana Pay) y Monad (EIP-681), `tx` SEP-7, validación, observador on-chain |
| Enlaces de pago       | `/v1/payment-links`      | Una intención de pago tal como la ve quien paga, para páginas de checkout alojadas, y un cobro P2P en moneda local (`/fiat/{id}`) — sin API key (`@Public`) |
| Checkout sessions | `/v1/checkout/sessions` | Una compra ofrecida en todas las formas en que cobrás, un webhook; la página del comprador lee `/v1/payment-links/checkout-sessions/{id}` (`@Public`) |
| Swaps                 | `/v1/swaps`              | Cotización de path payment, construcción del XDR sin firmar, envío del firmado · Solana vía Jupiter, Monad vía Kuru Flow |
| Swaps entre redes | `/v1/cross-chain-swaps` | Entre 35 redes a través de NEAR Intents (Stellar, Solana, Monad, redes EVM, Bitcoin y las monedas UTXO, ...): cotización, dirección de depósito, estado |
| USDT0                 | `/v1/usdt0`              | USDT0 desde Stellar a 21 redes EVM a través de LayerZero (USDT nativo en Ethereum), solo mainnet: cotización, construcción, envío, estado |
| Puente de USDC        | `/v1/cctp`               | USDC desde Stellar a USDC nativo en 8 redes (EVM y Solana) a través de Circle CCTP V2, solo mainnet: cotización, construcción, envío, estado |
| Pagos privados        | `/v1/zk-payments`        | Pagos confidenciales sobre el token confidencial de Cosmos Pay (monto oculto on-chain, comisión del 0,18 %), por ahora solo en testnet |
| Checkout privado      | `/v1/zk-checkout`        | La mitad de un pago privado que le toca a quien paga: leerlo, confirmarlo, la configuración de la red (`@Public`) |
| Pools de liquidez     | `/v1/liquidity-pools`    | Depósito / retiro en AMM, posiciones, comisión sobre la ganancia |
| Webhooks              | `/v1/webhooks`           | CRUD de endpoints, rotación de secretos, entregas, reenvío |
| KYC                   | `/v1/kyc`                | Receivers (KYC/KYB), wallets, cuentas bancarias, carga de documentos |
| Onramp                | `/v1/onramp`             | Cotizaciones de payin, payins, cuentas virtuales          |
| On-ramp P2P | `/v1/onramp/p2p` | Moneda local a cualquier token en las cadenas que lista el mercado, con vendedores P2P: mercado, tokens, cotización firme, sesiones de compra, cobros con QR (solicitudes de pago) |
| Offramp               | `/v1/offramp`            | Cotizaciones de payout, autorización, payouts (firmados por el cliente) |
| Off-ramp P2P | `/v1/offramp/p2p` | Cualquier token listado a moneda local con compradores P2P: mercado, tokens, cotización firme, sesiones de venta |
| Productos             | `/v1/products`           | Catálogo del comercio                                     |
| Clientes              | `/v1/customers`          | Registros de pagadores derivados de las intenciones       |
| Alias                 | `/v1/aliases`            | Identificadores de pago reclamables: reclamar, resolver, recuperar |
| Inicio de sesión del wallet | `/v1/wallet` | Google / GitHub / código por email, y el respaldo cifrado de la semilla |
| Recuperación fácil | `/v1/wallet/easy-recovery` | Mover un wallet entre dos dispositivos con un buzón de cinco minutos que este servicio no puede abrir |
| Explorer | `/v1/explorer` | Los wallets de Cosmos Wallet y la actividad reciente de quien inició sesión en Cosmos Explorer, con el access token propio del explorer (`@Public`) |
| Apps de wallet | `/v1/wallet-apps` | Tu propia app inicia la sesión de sus usuarios con el inicio de sesión del wallet (no custodial): registro, usuarios, claves de los tokens de identidad |
| Activos               | `/v1/assets`             | Registro curado de activos por red                        |
| Key pública           | `/v1/public-key`         | La API key pública compartida, servida sin key (`@Public`) |
| Pagos protegidos      | `/v1/protected-payments` | Pagos retenidos en un contrato de Trustless Work hasta la entrega (USDC en Stellar, 1,95 %): crear, despachar, aprobar, liberar, disputar |
| Enlaces de pagos protegidos | `/v1/protected-payment-links` | La parte de un pago protegido que le toca al comprador: leer, fondear, confirmar, liberar, disputar (`@Public`) |
| Analítica             | `/v1/summary`, `/v1/balances`, `/v1/logs` | Agregados (pagos, swaps, liquidez, webhooks) y logs del dashboard |
| Actividad             | `/v1/activity`           | Eventos reportados por los clientes: ingesta, feed, resumen |
| Plugins               | `/v1/plugins`            | Extensiones compiladas bajo un slug, instaladas por tenant |
| Administración        | `/v1/admin`              | Lecturas/escrituras entre tenants — solo consola de la plataforma, auditadas |
| Salud                 | `/v1/health`             | Liveness / readiness (`@Public`)                          |

### Índice de rutas

Todas las rutas que sirve este servicio. **Scope** es lo que debe tener la API key —
*uno de* significa que basta con cualquiera de los scopes listados, y `—` significa
cualquier key autenticada. **API key pública** marca las rutas que puede llamar la API
key pública compartida (ver
[La API key pública compartida](#la-api-key-pública-compartida)). Una ruta marcada
como *consola de la plataforma* no acepta ninguna API key; solo el backend de la
consola llega a ella. Las rutas usan la forma `{param}` de OpenAPI.

| Método | Ruta | Scope | API key pública |
| ------ | ---- | ----- | --------------- |
| GET | `/v1/activity/events` | `activity:read` |  |
| POST | `/v1/activity/events` | `activity:write` | ✓ |
| GET | `/v1/activity/summary` | `activity:read` |  |
| GET | `/v1/admin/audit-logs` | consola de la plataforma |  |
| GET | `/v1/admin/chain-swaps` | consola de la plataforma |  |
| GET | `/v1/admin/consumers` | consola de la plataforma |  |
| GET | `/v1/admin/cross-chain-swaps` | consola de la plataforma |  |
| GET | `/v1/admin/customers` | consola de la plataforma |  |
| GET | `/v1/admin/metrics/daily` | consola de la plataforma |  |
| GET | `/v1/admin/metrics/summary` | consola de la plataforma |  |
| GET | `/v1/admin/payins` | consola de la plataforma |  |
| GET | `/v1/admin/payment-intents` | consola de la plataforma |  |
| GET | `/v1/admin/payouts` | consola de la plataforma |  |
| GET | `/v1/admin/products` | consola de la plataforma |  |
| GET | `/v1/admin/protected-payments` | consola de la plataforma |  |
| POST | `/v1/admin/protected-payments/{id}/resolve` | consola de la plataforma |  |
| POST | `/v1/admin/protected-payments/{id}/submit` | consola de la plataforma |  |
| GET | `/v1/admin/receivers` | consola de la plataforma |  |
| PATCH | `/v1/admin/receivers/{id}/access` | consola de la plataforma |  |
| POST | `/v1/admin/receivers/{id}/approve` | consola de la plataforma |  |
| POST | `/v1/admin/receivers/{id}/enable` | consola de la plataforma |  |
| POST | `/v1/admin/receivers/{id}/tos` | consola de la plataforma |  |
| GET | `/v1/admin/summary` | consola de la plataforma |  |
| GET | `/v1/admin/swaps` | consola de la plataforma |  |
| GET | `/v1/admin/wallet-apps` | consola de la plataforma |  |
| POST | `/v1/admin/wallet-apps/{id}/approve` | consola de la plataforma |  |
| POST | `/v1/admin/wallet-apps/{id}/reject` | consola de la plataforma |  |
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
| POST | `/v1/blindpay/webhooks` | ninguno — `@Public()`, firma Svix |  |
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
| GET | `/v1/explorer/account` | ninguno, `@Public()`: el bearer token propio del explorer, presupuesto por dirección de cliente |  |
| GET | `/v1/health/liveness` | ninguno — `@Public()` |  |
| GET | `/v1/health/readiness` | ninguno — `@Public()` |  |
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
| GET | `/v1/liquidity-pools` | uno de `liquidity:read`, `swaps:read` | ✓ |
| POST | `/v1/liquidity-pools/deposit` | uno de `liquidity:write`, `swaps:write` | ✓ |
| GET | `/v1/liquidity-pools/operations` | uno de `liquidity:read`, `swaps:read` |  |
| GET | `/v1/liquidity-pools/operations/{id}` | uno de `liquidity:read`, `swaps:read` |  |
| POST | `/v1/liquidity-pools/operations/{id}/submit` | uno de `liquidity:write`, `swaps:write` | ✓ |
| GET | `/v1/liquidity-pools/positions` | uno de `liquidity:read`, `swaps:read` | ✓ |
| POST | `/v1/liquidity-pools/withdraw` | uno de `liquidity:write`, `swaps:write` | ✓ |
| GET | `/v1/liquidity-pools/{poolId}` | uno de `liquidity:read`, `swaps:read` | ✓ |
| GET | `/v1/defindex/vaults` | uno de `liquidity:read`, `swaps:read` |  |
| GET | `/v1/defindex/vaults/{vault}` | uno de `liquidity:read`, `swaps:read` |  |
| GET | `/v1/defindex/vaults/{vault}/balance` | uno de `liquidity:read`, `swaps:read` |  |
| POST | `/v1/defindex/vaults/{vault}/deposit` | uno de `liquidity:write`, `swaps:write` |  |
| POST | `/v1/defindex/vaults/{vault}/withdraw` | uno de `liquidity:write`, `swaps:write` |  |
| POST | `/v1/defindex/submit` | uno de `liquidity:write`, `swaps:write` |  |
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
| POST | `/v1/local-payments/webhooks` | ninguno: `@Public()`, firmado por el socio de pagos regionales; fuera del contrato OpenAPI |  |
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
| POST | `/v1/onramp/p2p/webhooks` | ninguno: `@Public()`, firmado por el mercado P2P; fuera del contrato OpenAPI |  |
| GET | `/v1/onramp/transfer/account` | `onramp:read` | ✓ |
| POST | `/v1/onramp/transfer/account` | `onramp:write` | ✓ |
| POST | `/v1/onramp/transfer/webhooks` | ninguno: `@Public()`, firmado por el socio de transferencias bancarias; fuera del contrato OpenAPI |  |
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
| GET | `/v1/payment-links/{id}` | ninguno — `@Public()`, presupuesto por dirección de cliente |  |
| POST | `/v1/payment-links/{id}/transaction` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| POST | `/v1/payment-links/{id}/events` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| GET | `/v1/payment-links/{id}/solana-pay` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| POST | `/v1/payment-links/{id}/solana-pay` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| GET | `/v1/payment-links/{id}/deposit-assets` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| POST | `/v1/payment-links/{id}/quote` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| POST | `/v1/payment-links/{id}/deposits` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| GET | `/v1/payment-links/{id}/deposits/{depositId}` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| POST | `/v1/payment-links/{id}/payer` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| GET | `/v1/payment-links/checkout-sessions/{id}` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| GET | `/v1/payment-links/fiat/{id}` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| POST | `/v1/payment-links/fiat/{id}/sessions` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| POST | `/v1/payment-links/fiat/{id}/direct/login` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| POST | `/v1/payment-links/fiat/{id}/direct/login/verify` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| GET | `/v1/payment-links/fiat/{id}/direct/kyc` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| POST | `/v1/payment-links/fiat/{id}/direct/kyc/details` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| POST | `/v1/payment-links/fiat/{id}/direct/kyc/phone` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| GET | `/v1/payment-links/fiat/{id}/direct/accounts` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| POST | `/v1/payment-links/fiat/{id}/direct/orders` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| GET | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| POST | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}/paid` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| POST | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}/cancel` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| POST | `/v1/payment-links/fiat/{id}/transfers` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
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
| GET | `/v1/protected-payment-links/{id}` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| POST | `/v1/protected-payment-links/{id}/approve` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| POST | `/v1/protected-payment-links/{id}/dispute` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| POST | `/v1/protected-payment-links/{id}/fund` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| POST | `/v1/protected-payment-links/{id}/release` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
| POST | `/v1/protected-payment-links/{id}/submit` | ninguno: `@Public()`, presupuesto por dirección de cliente |  |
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
| GET | `/v1/wallet-apps/jwks/{id}` | ninguno, `@Public()`, presupuesto por dirección de cliente |  |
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
| GET | `/v1/zk-checkout/config` | ninguno, `@Public()`, presupuesto por dirección de cliente |  |
| GET | `/v1/zk-checkout/{id}` | ninguno, `@Public()`, presupuesto por dirección de cliente |  |
| POST | `/v1/zk-checkout/{id}/confirm` | ninguno, `@Public()`, presupuesto por dirección de cliente |  |
| GET | `/v1/zk-payments` | `payments:read` |  |
| POST | `/v1/zk-payments` | `payments:write` |  |
| GET | `/v1/zk-payments/config` | `payments:read` |  |
| GET | `/v1/zk-payments/{id}` | `payments:read` |  |

### Respuestas de error

Toda falla devuelve la misma estructura, y `code` es la parte estable y legible por
máquina — conviene ramificar según ese campo y no según `message`, que es texto en
prosa y puede reformularse:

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

La estructura y el enum completo de `code` se publican en la especificación OpenAPI
como `ApiErrorBodyEntity` (fuente: `ApiErrorCode` en
`src/common/errors/api-error.ts`). Cada operación documenta solo los status que
realmente puede devolver, y cada status lleva un ejemplo por cada `code` que puede
traer —el mensaje real, con el `statusCode` y el `error` que le corresponden—, de
modo que Swagger UI y una importación en Postman muestran el cuerpo que de verdad se
recibe. **Los códigos nunca se renombran una vez publicados**; pueden agregarse
nuevos, así que un código no reconocido debe tratarse según su status HTTP.

Algunos códigos traen además `details`, un objeto con datos legibles por máquina
sobre ese fallo, entre `message` y `path`; el ejemplo del código en la
especificación lo muestra. Hoy solo lo trae `easy_recovery_code_invalid`
(`"details": { "attemptsLeft": 4 }`). Ninguna otra respuesta de error tiene la
clave `details`.

Algunos que es fácil confundir:

| Código | Estado | Significado |
| ------ | ------ | ----------- |
| `insufficient_scope` | 403 | La API key no tiene el scope. Volver a aprovisionar la key |
| `account_disabled` | 403 | Un operador deshabilitó esta cuenta fiat. No es un problema de la key |
| `gateway_required` | 403 | La solicitud no llegó a través de APISIX |
| `admin_console_only` | 403 | La ruta pertenece a la consola de la plataforma (`/v1/admin`). Ninguna API key puede llamarla |
| `idempotency_conflict` | 409 | Este `Idempotency-Key` (o el memo de una intención de pago) ya produjo un recurso para una solicitud *diferente*. Repetir la solicitud original o usar una key nueva |
| `kyc_state_invalid` | 409 | Una transición de estado de KYC no permitida — no una solicitud duplicada |
| `operation_in_flight` | 409 | Una operación en conflicto todavía se está liquidando |
| `payload_expired` | 409 | El cuerpo de la entrega superó el período de retención y no puede reenviarse |
| `provider_unavailable` | 502/503/504 | BlindPay u Horizon no están accesibles. Reintentar |
| `misconfigured` | 503 | Un error de configuración del lado del servidor. Reintentar no ayudará |

### Ejecución con más de una réplica

APISIX balancea la carga entre instancias, por lo que cada temporizador en segundo
plano se ejecuta en todas las réplicas. Los cambios de estado ya son seguros — cada uno
es un compare-and-swap con `updateMany` protegido — pero los ciclos duplicados
multiplicarían las llamadas a Horizon contra una API que aplica rate limits. Por eso
cada temporizador toma un **advisory lock a nivel de transacción** de PostgreSQL
(`AdvisoryLockService`) y omite su ciclo cuando otra réplica lo tiene:

| Temporizador                   | Clave del lock           |
| ------------------------------ | ------------------------ |
| `SettlementObserverService`    | `SettlementObserver`     |
| `PaymentIntentObserverService`       | `PaymentIntentObserver`  |
| `RequestLogRetentionService`   | `RequestLogRetention`    |
| Sweeper de entregas de webhooks | `WebhookDeliverySweeper` |
| `RateLimitPruneService`        | `RateLimitPrune`         |
| `AliasChallengeSweeperService` | `AliasChallengeSweeper`  |

`pg_try_advisory_xact_lock` nunca bloquea y se libera cuando termina la transacción,
incluso ante una caída o una conexión perdida. A diferencia de un lock a nivel de
sesión, también funciona detrás de PgBouncer en modo transaction pooling.

Los ids de lock están en el enum `AdvisoryLockKey`. No cambiar el número de un id
existente — durante un despliegue gradual, las réplicas antiguas y las nuevas tomarían
locks distintos — ni reutilizar uno retirado.

**Varias instancias desde un mismo checkout, en local.** `npm run dev:local` arranca la api
y una segunda réplica desde un solo `.env`; `npm run dev:local -- recovery` arranca la api y
los dos servidores de recuperación (A en `:3002`, B en `:3003`, testnet), y `-- all` las
cuatro. Solo lo que cambia por instancia vive en `dev-instances.json` (ignorado por git; la
primera ejecución lo crea desde `dev-instances.example.json` y genera una sola vez las
llaves de cada servidor de recuperación — consérvalo, esas llaves derivan firmantes que
están en el ledger): una clave ahí reemplaza la de `.env`, `""` la quita, y un objeto
anidado es un prefijo (`{ "RECOVERY": { "ROLE": "a" } }` es `RECOVERY_ROLE=a`). Un único
build en modo watch compila en `dist-local/`, así nunca choca con `npm run dev` por `dist/`
— pero también arranca la api, así que usa uno u otro. Las réplicas comparten
`DATABASE_URL` y secretos: nada es estado por proceso. Lista ambas en el upstream de APISIX
(`COSMOS_API_URL` del developer platform, separadas por comas, y luego `npm run sync:route`
allí).

### Validación de pagos y el observador on-chain

Un pago se confirma contra la red Stellar en un solo lugar
(`StellarVerifierService`): la transacción debe ser **exitosa**, contener un **pago
nativo (XLM)** al `destination` de la intención por el **monto exacto**, — cuando la
intención tiene memo — llevar un **memo coincidente** (`memo_type: id`), y haberse
cerrado **no antes de un minuto previo a la creación de la intención**
(`TX_CREATED_AT_SKEW_MS`). Ese límite de antigüedad es lo que impide que un pago
on-chain antiguo con los mismos términos liquide una intención nueva.

Dos caminos usan esa única regla:

- **Manual:** `POST /v1/payment-intents/:id/validate` con `{ "txHash": "<64-hex>" }`.
  Si coincide, la intención pasa a `SUCCEEDED` (y se guarda `txHash`) y se dispara un
  webhook `PAYMENT_INTENT_SUCCEEDED`. Una tx que falló on-chain marca la intención
  como `FAILED` **solo cuando era el pago propio de esta intención** — mismo memo,
  destino y activo. Cualquier otra transacción, fallida o no, es una discrepancia que
  deja el estado sin cambios, de modo que todavía pueda enviarse la tx correcta. Un
  `txHash` reportado con `PATCH /v1/payment-intents/:id` nunca liquida una intención
  por sí solo: debe ser un hash hex de 64 caracteres, se guarda en minúsculas, y es
  único solo entre las intenciones del consumidor que llama (`409
  idempotency_conflict` ante un choque con otra de las suyas).
  En Monad y Arc una transacción fallida es siempre una discrepancia: no lleva memo ni referencia que la ate a la intención, así que nunca la marca `FAILED`.
- **Automático (observador permanente):** `PaymentIntentObserverService` consulta Horizon
  cada `OBSERVER_INTERVAL_MS` en busca de intenciones `PENDING` — por el `txHash`
  reportado, o recorriendo los pagos al destino — y finaliza las coincidencias de la
  misma forma, de modo que los estados cambian y los eventos se disparan **sin que
  nadie llame a la API**. Un ciclo toma como máximo
  `OBSERVER_MAX_INTENTS_PER_CONSUMER` (10) intenciones por consumidor y nunca recorre
  una expirada, por lo que un solo consumidor no puede retrasar la liquidación de
  todos los demás. Para desactivarlo en desarrollo local, usar
  `OBSERVER_ENABLED=false`.

**La expiración primero verifica la cadena.** Una intención que superó su tiempo de
vida se verifica una vez más antes de marcarse `EXPIRED`: si su pago está on-chain,
se liquida como `SUCCEEDED` en su lugar, y si Horizon no puede alcanzarse, se deja
para el siguiente ciclo. Cuando el hash de ese pago ya está en otra de las
intenciones del mismo consumidor, la intención se expira en lugar de reintentarse
para siempre. Un pago verificado después de la expiración, por el observador o por
`validate`, igualmente mueve una intención `EXPIRED` a `SUCCEEDED` y dispara
`PAYMENT_INTENT_SUCCEEDED`, así que no hay que tratar `EXPIRED` como estado final.
El recorrido lee los pagos al destino hasta la creación de la intención, como
máximo 1000 (5 páginas de 200); si un destino recibe más que eso durante la vida de
una intención, hay que llamar a `validate` con el hash.

### Retención de los logs de solicitudes de la API

Toda solicitud entrante, excepto `/v1/health` y `/docs`, se agrega a `request_log`
mediante `LoggingInterceptor` y alimenta la vista **API logs** del dashboard
(`GET /v1/logs`). Las filas incluyen ruta, status, duración y — cuando están
presentes — `ip` / `userAgent` del pagador.

El tráfico del dashboard (marcador `X-Cosmos-Internal` verificado) se **registra y se marca**
(`request_log.internal`), no se omite, y la vista de logs de la API filtra por esa
columna, así que ningún header de solicitud puede dejar tráfico fuera del log.

Las filas **no se conservan para siempre**. `RequestLogRetentionService` elimina las
filas con una antigüedad mayor a `REQUEST_LOG_RETENTION_DAYS` (por defecto **30**)
mediante un temporizador (`REQUEST_LOG_PRUNE_INTERVAL_MS`, por defecto **1h**). Cada
ciclo elimina en bloques cortos de `REQUEST_LOG_PRUNE_BATCH_SIZE` (por defecto
**1000**) y sigue iterando hasta que no queda nada acumulado o se alcanza
`REQUEST_LOG_PRUNE_MAX_PER_CYCLE` (por defecto **50000**), de modo que un historial
grande puede ponerse al día sin mantener un lock largo sobre la tabla. Establecer
`REQUEST_LOG_RETENTION_DAYS=0` desactiva la depuración por completo (el servicio lo
registra en el arranque). El índice compuesto sobre `(consumer, createdAt)` mantiene
rápida la consulta del dashboard a medida que crece el volumen.

### Actividad del cliente (lo que reportan la wallet y el dashboard)

`request_log` solo registra las solicitudes que llegaron a este servicio. No puede ver
una wallet que se cerró inesperadamente en su pantalla de envío, una firma que el
usuario canceló ni una página del dashboard que falló antes de enviar nada, así que
los propios clientes reportan esos eventos a `POST /v1/activity/events`.

- **Por lotes.** Los clientes encolan los eventos y los envían juntos, por lo que una
  wallet sin conexión los envía en el siguiente inicio. Hasta `ACTIVITY_MAX_BATCH`
  (100) por solicitud.
- **Reintentar es seguro.** Un evento puede incluir el `eventId` propio del cliente;
  `(consumerId, eventId)` es único y los duplicados se omiten. La respuesta informa
  `accepted` y `duplicates`.
- **La atribución la da el gateway.** Las filas se escriben bajo el consumidor que
  APISIX autenticó; no hay ningún campo del cuerpo para eso.
- **Tolera payloads incorrectos.** Un `message` demasiado largo se trunca y un `props`
  demasiado grande se reemplaza por `{"_dropped": "props_too_large"}` en lugar de
  rechazar el lote completo.
- **Marcas de tiempo acotadas.** `occurredAt` se reemplaza por la hora de recepción
  cuando está más de cinco minutos adelantado o más de siete días atrasado. Se
  conservan ambas horas: `at` (la del cliente) y `receivedAt`.

Consulta de los datos:

| Ruta                    | Scope             | Devuelve                                                             |
| ----------------------- | ----------------- | -------------------------------------------------------------------- |
| `GET /v1/activity/events` | `activity:read` | El feed, del más reciente al más antiguo. Filtros: `source`, `level`, `category`, `type` (prefijo), `network`, `since`/`until` |
| `GET /v1/activity/summary` | `activity:read` | Conteos por level/source/category, tipos de evento más frecuentes, errores más frecuentes, sesiones, dispositivos, una serie diaria |

`level` en el feed es un **mínimo**, no una coincidencia exacta: `level=warn` devuelve
advertencias *y* errores.

`activity_event` contiene una IP, un user agent y lo que el cliente haya adjuntado, por
lo que se depura con el mismo job y en los mismos lotes acotados que `request_log` —
`ACTIVITY_RETENTION_DAYS`, por defecto **30**, `0` para conservar los eventos para
siempre.

### Métricas de la plataforma (las cifras mensuales y anuales de la consola)

La analítica web guarda 30 días y los dos logs de arriba se podan, así que las
cifras propias de la plataforma se guardan aparte para los resúmenes mensuales y
anuales: `PlatformMetricsJob` (activo por defecto, `PLATFORM_METRICS_ENABLED`)
guarda una fila por día UTC, fuente, cifra y dimensión en `platform_metric_daily`.
Solo agregados: ninguna dirección, hash, id de consumidor o IP entra en una fila,
una línea de log o una respuesta, y no hay una fila por transferencia. Cada
ejecución (`PLATFORM_METRICS_INTERVAL_MS`, 15 minutos) completa el día que acaba
de terminar; ejecutarlo de nuevo escribe los mismos valores, y una sola réplica lo
ejecuta a la vez (un lease tomado bajo el advisory lock `881_027`). Una fuente que
falla o no está configurada nunca frena a las demás.

| Fuente | Cifras | La primera ejecución empieza en |
| ------ | ------ | ------------------------------- |
| `prices` | el precio diario de XLM (operaciones de Horizon contra el USDC de Circle); SOL, ETH y BTC desde la primera ejecución | 2026-01-01 (XLM) |
| `payments`, `swaps`, `liquidity` | registros creados, por estado y completados; USD intentado y completado. `swaps` es el DEX de Stellar, Solana y Monad, los swaps cross-chain y USDT0 | 2026-01-01; los últimos 7 días se vuelven a calcular cada día |
| `checkout` | sesiones de checkout por estado, solo contadas (el monto lo llevan sus payment links) | 2026-01-01 |
| `fiat_ramps`, `p2p_ramps`, `protected_payments` | lo mismo que `payments`, registradas por su plugin nativo cuando está habilitado (los montos de BlindPay son centavos) | 2026-01-01 |
| `wallets` | cuentas por realm, método y chain, backups, direcciones registradas, aliases, wallet apps y sus usuarios, totales acumulados | 2026-01-01 |
| `api`, `events` | solicitudes por clase de estado y recurso, consumidores distintos, envíos al puente de USDC; eventos por tipo, plataforma y cliente, dispositivos y sesiones distintos | el día más antiguo que el log todavía conserva completo |
| `packages` | descargas de cada paquete publicado | 2026-01-01 |
| `web` | solicitudes, páginas vistas, visitas, visitantes únicos, bytes y amenazas por zona | hasta donde lo guarda el plan (30 días en el plan gratuito) |
| `stellar_wallets` | USD movidos por wallets de Cosmos en Stellar, transferencias, operaciones, wallets activas | 2026-01-01 |

- **El volumen es cada intento.** En mainnet, un payment link, swap, rampa o pago
  protegido cuenta en `attemptedUsd` sea cual sea su resultado, y `completedUsd` al
  lado es la parte que se completó. Las redes de prueba se cuentan, nunca se
  valúan. Un token dólar vale 1 y se reconoce solo por su contrato (en Stellar, por
  código Y emisor); una moneda vale el precio guardado de ese día; cualquier otra
  cosa se cuenta como `unpriced`. Una fuente de registros espera el precio de XLM
  del día antes de calcularlo.
- **Los movimientos on-chain se leen wallet por wallet desde Horizon**: cada cuenta
  de wallet y dirección registrada en Stellar, `STELLAR_SWAP_FEE_WALLET` y
  `PLATFORM_METRICS_STELLAR_WALLETS`. Cuentan los pagos, los path payments (el lado
  enviado), las creaciones de cuenta, los claimable balances, los depósitos y
  retiros de pools y los movimientos de activos de las llamadas a contratos; solo
  se valúan el USDC de Circle, USDT0 y XLM. Una transferencia entre dos wallets de
  Cosmos cuenta una vez, los montos de 0 nunca, y una transferencia entrante desde
  afuera por debajo de 0.01 USDC o USDT0 (0.1 XLM) es polvo. Cada wallet tiene un
  cursor (con clave en el SHA-256 de su dirección) que avanza día por día; una
  ejecución lee como máximo 1500 páginas de 200 operaciones, con 250 ms entre una y
  otra, así que un backfill grande lleva varias ejecuciones.
- **Los logs se cuentan antes de podarse.** Las podas del log de accesos y de la
  actividad esperan a un día que el job todavía no contó, 7 días como máximo
  (`RETENTION_HOLD_MAX_DAYS`). Un día en el que la poda ya cortó se salta, nunca se
  guarda como si estuviera completo.

Lectura de las cifras (solo la consola de la plataforma, auditada, fuera del contrato OpenAPI):

| Ruta | Devuelve |
| ---- | -------- |
| `GET /v1/admin/metrics/summary?period=2026-11` | Un mes (`YYYY-MM`) o un año (`YYYY`) junto al anterior, y hasta dónde llegó cada fuente (`coverage`). Un período cerrado se congela en `platform_metric_snapshot` en la primera ejecución después de que termina, una vez que cada fuente habilitada lo completó (3 días después como mucho), y desde entonces se sirve congelado; `live=true` lo vuelve a calcular |
| `GET /v1/admin/metrics/daily?source=payments&metric=attempted_usd&from=2026-11-01&to=2026-11-30` | Las filas diarias de una fuente, `metric` opcional, como máximo 1100 días |

### Webhooks (notificaciones a integradores)

Cada integrador (consumidor de APISIX) registra uno o más endpoints de webhook. Cuando
una intención de pago cambia, la plataforma dispara un evento de dominio; el
**dispatcher** lo distribuye a cada endpoint habilitado de ese consumidor que esté
suscrito al tipo de evento (suscripción vacía = todos), registra cada intento para
trazabilidad y reintenta con backoff lineal (variables de entorno `WEBHOOK_*`).

Tipos de evento: `PAYMENT_INTENT_CREATED`, `PAYMENT_INTENT_UPDATED`,
`PAYMENT_INTENT_SUCCEEDED`, `PAYMENT_INTENT_FAILED`, `PAYMENT_INTENT_CANCELLED`,
`PAYMENT_INTENT_DELETED`, `SWAP_CREATED`, `SWAP_SUBMITTED`, `SWAP_SUCCEEDED`,
`SWAP_FAILED`, `LIQUIDITY_CREATED`, `LIQUIDITY_SUBMITTED`, `LIQUIDITY_SUCCEEDED`,
`LIQUIDITY_FAILED`, `CROSS_CHAIN_SWAP_CREATED`, `CROSS_CHAIN_SWAP_UPDATED`, `CROSS_CHAIN_SWAP_SUCCEEDED`, `CROSS_CHAIN_SWAP_REFUNDED`, `CROSS_CHAIN_SWAP_FAILED`, `CROSS_CHAIN_SWAP_EXPIRED`, además de los provenientes de BlindPay `RECEIVER_UPDATED`,
`PAYIN_CREATED`, `PAYIN_UPDATED`, `PAYIN_COMPLETED`, `PAYOUT_CREATED`,
`PAYOUT_UPDATED` y `PAYOUT_COMPLETED`, `ZK_PAYMENT_SUCCEEDED`, y los de los pagos protegidos (`PROTECTED_PAYMENT_CREATED`, `PROTECTED_PAYMENT_FUNDED`, `PROTECTED_PAYMENT_SHIPPED`, `PROTECTED_PAYMENT_APPROVED`, `PROTECTED_PAYMENT_RELEASED`, `PROTECTED_PAYMENT_DISPUTED`, `PROTECTED_PAYMENT_RESOLVED`, `PROTECTED_PAYMENT_DEADLINE_PASSED`, `PROTECTED_PAYMENT_EXPIRED`, `PROTECTED_PAYMENT_CANCELLED`, y los de checkout sessions `CHECKOUT_SESSION_COMPLETED` y `CHECKOUT_SESSION_EXPIRED`). La lista autoritativa es el enum
`WebhookEventType` en `prisma/schema.prisma`.

**Cuerpos provenientes de BlindPay.** `RECEIVER_UPDATED` / `PAYIN_*` / `PAYOUT_*`
incluyen solo identidad y estado — ids, status, montos, rails — nunca datos personales.
El objeto del proveedor no se reenvía, porque el payload de un receiver es un
expediente KYC completo y suscribirse solo requiere `webhooks:write`. Los detalles
deben obtenerse de la API con una key que tenga `kyc:read` / `onramp:read` /
`offramp:read`. La lista de campos permitidos está en
`src/native-plugins/blindpay/blindpay-event-redaction.ts`.

La entrega está desacoplada mediante `EventEmitter2` de NestJS (`webhook.event`), por
lo que emitir una notificación nunca bloquea la solicitud a la API que la originó.

**Política de destinos salientes (SSRF):** los endpoints deben usar `https` y
resolver solo a direcciones públicas. El registro rechaza loopback, rangos privados
RFC1918, link-local (`169.254.0.0/16`, incluido el endpoint de metadatos de la nube
`169.254.169.254`) y hostnames de metadatos conocidos. **Todo rechazo que dependa del
host da la misma respuesta** — «el host no es un destino permitido» — y el motivo va
al log: distinguir «aquí no resuelve» de «resuelve a `10.0.4.7`» y de «resuelve al
servicio de metadatos» le permitiría a cualquiera que pueda registrar un endpoint
mapear la red en la que corre este servicio, una URL a la vez. Una URL malformada, un
esquema incorrecto, credenciales o la falta de host siguen diciendo exactamente qué
está mal: describen la cadena enviada, no la red. La misma verificación se
ejecuta de nuevo inmediatamente antes de cada entrega (el DNS puede cambiar después
del registro). El cliente HTTP usa `redirect: manual` (nunca sigue `3xx`), timeouts de
conexión/lectura definidos por variables de entorno y un tamaño máximo para el cuerpo
de la respuesta.

| Variable | Valor por defecto | Significado |
| -------- | ----------------- | ----------- |
| `WEBHOOK_CONNECT_TIMEOUT_MS` | `3000` | Presupuesto de conexión (parte del timeout de AbortSignal) |
| `WEBHOOK_READ_TIMEOUT_MS` | `5000` | Presupuesto de lectura (parte del timeout de AbortSignal) |
| `WEBHOOK_MAX_RESPONSE_BYTES` | `65536` | Límite del cuerpo de respuesta que se consume |
| `WEBHOOK_TIMEOUT_MS` | `5000` | Fallback heredado si no se definen los timeouts separados |
| `WEBHOOK_MAX_ATTEMPTS` / `WEBHOOK_BACKOFF_MS` | `3` / `2000` | Bucle de reintentos en proceso, por intento de entrega |
| `WEBHOOK_SWEEP_ENABLED` | `true` | Recupera entregas varadas por una caída. Es el interruptor de incidentes — establecer `false` para detener el reenvío a un integrador que está colapsando |
| `WEBHOOK_SWEEP_INTERVAL_MS` | `60000` | Con qué frecuencia una réplica intenta el barrido (solo una gana por ciclo) |
| `WEBHOOK_PAYLOAD_RETENTION_DAYS` | `30` | Pasado este plazo, el cuerpo almacenado de una entrega finalizada se reemplaza por un marcador de redacción. `0` conserva los cuerpos para siempre |

**Una entrega puede intentarse hasta 9 veces, no 3.** `WEBHOOK_MAX_ATTEMPTS` limita un
bucle de reintentos en proceso. Luego el sweeper toma las entregas que todavía no
superan `WEBHOOK_MAX_ATTEMPTS × 3` intentos totales, distribuidos a lo largo de horas,
por lo que una entrega interrumpida por el reinicio de un pod no se pierde.

**El reenvío solo funciona dentro de la ventana de retención.** Después de
`WEBHOOK_PAYLOAD_RETENTION_DAYS` el cuerpo almacenado se borra (el log de entregas se
conserva). El sweeper omite esas filas, y
`POST /v1/webhooks/:id/deliveries/:id/redeliver` devuelve `409 payload_expired`.

**Recepción de webhooks.** Cualquier `2xx` confirma la recepción. Responder dentro de
`WEBHOOK_READ_TIMEOUT_MS` (5s por defecto). El orden no está garantizado, así que hay
que conciliar con la API. Deduplicar por el `id` del evento; un reenvío reutiliza el
`id` original (entrega at-least-once).

**Migración de endpoints existentes:** después del despliegue, ejecutar

```bash
npm run webhooks:audit-destinations
```

Las filas inseguras quedan con `destinationBlocked=true` y `enabled=false`. Los
integradores corrigen la URL con `PATCH /v1/webhooks/:id` `{ "url": "https://…" }`
(la validación se ejecuta de nuevo y limpia el flag), o las vuelven a habilitar cuando
el DNS sea público.

**Payload** (cuerpo del POST a la URL del integrador):

```jsonc
{
  "id": "evt_...",                 // stable event id (use for idempotency)
  "type": "PAYMENT_INTENT_SUCCEEDED",
  "createdAt": "2026-...",
  "data": { /* the payment intent */ }
}
```

**Headers**:

- `X-Cosmos-Signature: t=<unixSeconds>,v1=<hexHmacSha256>` — HMAC-SHA256 de
  `${t}.${rawBody}` usando el secreto `whsec_...` del endpoint.
- `X-Cosmos-Event`, `X-Cosmos-Event-Id`, `X-Cosmos-Delivery`.

**Verificación de la firma (del lado del integrador):**

```ts
import { createHmac, timingSafeEqual } from 'node:crypto';

function verify(rawBody: string, header: string, secret: string): boolean {
  const [t, v1] = header.split(',').map((p) => p.split('=')[1]);
  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
}
```

El secreto de firma se devuelve **una sola vez** en `POST /webhooks` (y en
`rotate-secret`); las respuestas de listado/obtención nunca lo incluyen. Cada intento
se almacena (`webhook_delivery`) con status, intentos, código de respuesta y error —
se puede consultar mediante `GET /webhooks/:id/deliveries` y reenviar con la ruta
`redeliver`.

List, get y update devuelven exactamente los campos documentados del endpoint, y
create y `rotate-secret` agregan `secret`. Nada más de la fila sale del servicio —
ni `consumerId`, ni las columnas `previousSecret` / `previousSecretExpiresAt` que
escribió una rotación anterior con ventana de gracia.

**`ping` y `redeliver` tienen límite de tasa**, por consumidor y dirección del
cliente: `POST /v1/webhooks/:id/ping` 20 y
`POST /v1/webhooks/:id/deliveries/:deliveryId/redeliver` 30 cada 10 minutos
(`429 rate_limited`). Ambas hacen que este servicio envíe solicitudes firmadas a
una URL que uno eligió, y `redeliver` ejecuta todo el bucle de reintentos dentro de
la solicitud. Ante un backlog grande, conviene dejar que el sweeper reintente en
lugar de reenviar una por una.

### OpenAPI / Swagger

**Nota de seguridad:** `GET /docs`, `/docs/json` y `/docs/yaml` se montan como
**middleware de Express**, no como controllers de Nest, por lo que **no** pasan por
`ApisixGuard` ni por `PermissionsGuard` — cualquiera que pueda alcanzar el puerto del
servicio puede obtener la especificación. En producción, la documentación está
**desactivada por defecto** (`NODE_ENV=production` y sin `SWAGGER_ENABLED`).
Establecer `SWAGGER_ENABLED=true` solo en una red de confianza.

Exportar la especificación a archivos — no se necesita base de datos ni un secreto de
gateway real:

```bash
npm run openapi:generate
# writes openapi/openapi.json and openapi/openapi.yaml
```

CI regenera ambos archivos versionados y rechaza divergencias. Ejecutar la misma
verificación antes de hacer commit de un cambio en un controller o DTO:

```bash
npm run openapi:check
```

Las rutas de la especificación ya incluyen la versión (`/v1/...`). Para definir un host
del gateway en los `servers` de la especificación, establecer `OPENAPI_SERVER_URL`
antes de generarla:

```bash
OPENAPI_SERVER_URL=https://gateway.example.com npm run openapi:generate
```

**Uso desde Postman.** Importar `openapi/openapi.json`, o
`http://localhost:3000/docs/json` desde un servicio en ejecución. La especificación
ofrece dos servidores y dos requisitos de seguridad; las herramientas que eligen uno
toman el primero de cada lista:

| Llamada | Servidor | Autenticación |
| ------- | -------- | ------------- |
| Directo a este servicio (desarrollo local) | `http://localhost:{port}` (`port` por defecto `3000`) | `X-Gateway-Secret` **y** `X-Consumer-Username`, juntos |
| A través del gateway APISIX | `OPENAPI_SERVER_URL`, primero en la lista cuando está definido | `Authorization: Bearer <api key>` |

La especificación versionada se genera sin `OPENAPI_SERVER_URL`, así que por defecto
usa el par directo; generarla con la variable definida produce una colección que usa
el gateway por defecto. Postman guarda una sola API key por request: si la
importación configura solo `X-Gateway-Secret`, agregar `X-Consumer-Username` como
header de la colección. Los probes de salud se publican con `security: []`.

Cada operación lleva extensiones de proveedor que dicen qué es:
`x-cosmos-rate-limit` (sus presupuestos; puede responder `429`),
`x-cosmos-upstream` (el tipo de servicio al que llama, nunca su nombre; puede
responder `502`/`503`/`504`), `x-cosmos-public`, `x-cosmos-public-key`, y
`x-cosmos-scopes` / `x-cosmos-scopes-any` (los scopes que debe tener su API key,
todos / uno de ellos, publicados por `@RequirePermissions` /
`@RequireAnyPermission`). En cada ruta que recibe una API key, la descripción escrita
en su `@ApiOperation` termina con una oración generada a partir de esos scopes y de
`x-cosmos-public-key`, así el contrato nunca nombra un scope que el guard no verifica.

`npm run openapi:generate` se niega a escribir una especificación en la que una
operación no tiene summary o no tiene descripción, un tag que usa una operación no
tiene descripción, algún texto contiene una raya (em dash; la plataforma de
desarrolladores replica este contrato en su documentación, que no admite ninguna),
un fallo no tiene cuerpo ni ejemplo, el `statusCode` de un ejemplo no coincide con el
status que documenta, o aparece un `429` en una ruta sin presupuesto. Cada vez que se agrega o cambia una ruta, revisar su operación
regenerada; ver `CLAUDE.md`.

### Creación de intenciones — dos operaciones SEP-7, dos endpoints

Según [SEP-7](https://stellar.org/protocol/sep-7), las operaciones `tx` y `pay`
reciben **parámetros diferentes** y producen **respuestas diferentes**, por lo que
cada una tiene su propio endpoint, DTO y esquema de respuesta. El servicio no guarda
claves — solo arma la solicitud para la wallet del cliente (devuelve `uri` + `qr`,
además de `xdr` para `tx`). El activo por defecto es **XLM nativo** cuando se omite
`assetCode` (o cuando es `XLM`/`native`); cualquier otro activo requiere
`assetIssuer`.

**La red la determina el tipo de API key** que reenvía el gateway: una key `prod` →
public (mainnet), una key `dev` → testnet. `STELLAR_NETWORK` es solo un fallback para
desarrollo local sin el gateway. Cada intención almacena su propia red, y todas las
llamadas a Horizon (construcción, validación, observador) apuntan a ella. Cada
intención se almacena (tabla `payment_intent`) y queda limitada al consumidor que
llama: `PENDING → SUBMITTED → SUCCEEDED/FAILED/CANCELLED/EXPIRED`. La única salida
de un estado final es `EXPIRED → SUCCEEDED`, ante un pago verificado on-chain.

**El memo es un `MEMO_ID` obligatorio** — identifica el pago on-chain y hace que la
creación sea **idempotente**: `(consumer, memo)` es único, por lo que volver a crear
una intención con el mismo memo **y los mismos términos** devuelve la original. El
mismo memo con cualquier término diferente — tipo, red, destino, monto, activo, `msg`,
`callback`, o `source` para `tx` — es `409 idempotency_conflict`, y el error no dice
nada sobre la intención almacenada. Esto importa con la API key pública compartida,
donde todas las wallets anónimas son el mismo consumidor. Ambos constructores
comparten un presupuesto de **30 llamadas por minuto** por consumidor y dirección del
cliente (`429 rate_limited`): cada uno lee la cuenta del pagador desde Horizon y
escribe una fila, y con la key pública compartida la dirección es lo único que separa
a una wallet anónima de la siguiente. Si no se envía `memo`, se genera un uint64
aleatorio.

**El diseño del checkout.** Ambos constructores aceptan un `checkoutTheme`
opcional, el diseño con que la página de checkout alojada
(`https://payments.cosmospay.lat/<id>`) muestra la intención: `classic` (el
predeterminado), `split`, `ticket` o `card` (`CHECKOUT_THEMES` en
`src/payment-intents/payment-intents.constants.ts`). Cualquier otro valor es
`400 validation_failed`. `PATCH /v1/payment-intents/{id}` lo cambia en cualquier
estado, incluidos los finales, porque no cambia nada del pago. Cada respuesta
nombra el diseño: una intención guardada sin uno — toda intención creada antes de
que existiera el campo — responde `classic`. No es uno de los términos con que se
compara un reintento, así que un reintento con otro `checkoutTheme` devuelve la
intención almacenada con su diseño almacenado; para cambiarlo, usa `PATCH`.

**`POST /v1/payment-intents/tx`** — el pagador (`source`) es conocido, así que se
construye el `TransactionEnvelope` sin firmar y una URI `web+stellar:tx?xdr=...`.
Para un activo emitido, `destination` ya debe confiar en él: el pagador firma este
sobre y el destino no firma nada, así que la trustline no puede ir dentro, y la
construcción responde `400 trustline_missing` en lugar de entregarle al pagador un
pago que fallaría on-chain.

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

**`POST /v1/payment-intents/pay`** — no hay source, así que solo se devuelve una URI
`web+stellar:pay?destination=...` (la wallet elige el activo y el camino de origen).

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

Ejemplo de respuesta de `tx`:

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

Red/Horizon/fee/timeout se configuran mediante las variables de entorno `STELLAR_*`
(ver `.env.example`). Por seguridad, el valor por defecto es **testnet** — establecer
`STELLAR_NETWORK=public` para mainnet (fondos reales).

### Intenciones de pago en Solana y Monad

`POST /v1/payment-intents/pay` acepta un `chain` opcional: `stellar` (por defecto),
`solana` o `monad`. Una petición sin él es exactamente la petición Stellar de arriba.
El nivel de red sigue siendo el de la clave API —una clave `prod` llega a Solana
mainnet-beta y a Monad mainnet (chain id 143), una `dev` a Solana devnet y a Monad
testnet (10143)— y `network` se guarda como `public` / `testnet` en todas las
cadenas. `POST /v1/payment-intents/tx` sigue siendo solo Stellar: un `tx` SEP-7 es un
sobre de Stellar.

| | Stellar | Solana | Monad |
| --- | --- | --- | --- |
| Enlace (`uri`) | SEP-7 `web+stellar:pay` | Solana Pay `solana:<recipient>?…` | EIP-681 `ethereum:<payee>@143?…` |
| Moneda (sin `assetCode`) | XLM | SOL | MON |
| Token (`assetCode` + `assetIssuer`) | cuenta emisora | mint SPL | contrato ERC-20 |
| Cómo se encuentra el pago | `MEMO_ID` | una clave `reference` nueva por intención (`chainReference`) | la dirección de depósito propia de la intención (con relayer); si no, destino + importe exacto |
| Observador | pagos al destino | las firmas de la clave de referencia | el saldo de la dirección de depósito, MON nativo incluido (con relayer); si no, los logs `Transfer` del token |
| `amount` | opcional | opcional | opcional con relayer, obligatorio sin él |
| `msg` / `callback` | ambos | `msg` (`message` de Solana Pay) | ninguno |
| `txHash` para `validate` / `PATCH` | 64 hex | firma base58 | `0x` + 64 hex |

- **El memo sigue siendo la clave de idempotencia**, y `chain` es uno de los
  términos que una repetición debe igualar: el memo `42` en Stellar y el memo `42`
  en Solana son pagos distintos (`409 idempotency_conflict`). En Solana el memo
  además queda escrito on-chain por el programa SPL Memo.
- **Un token se resuelve contra la cadena antes de guardar la intención**: los
  decimales de un mint SPL (programa Token o Token-2022), el `decimals()` de un
  ERC-20. Una dirección que no lo es da `400 validation_failed`; un importe con más
  decimales de los que tiene el token, `400 invalid_amount`.
- **Un pago en Monad no lleva memo.** EIP-681 no tiene ningún campo que una wallet
  rellene con el id de la intención, así que una intención en Monad se reconoce por
  lo que paga: destino, token e importe exacto, en o después del bloque en que se
  creó. Dé **importes distintos** a las intenciones simultáneas hacia un mismo
  destino. Un pago en **MON nativo** no emite ningún log, así que el observador no
  puede encontrarlo: liquídelo con `POST /v1/payment-intents/{id}/validate` y el
  hash de la transacción. Los pagos ERC-20 los encuentra el observador,
  `MONAD_LOG_BLOCK_RANGE` bloques por llamada y cinco llamadas por intención y por
  ciclo, retomando donde se detuvo (`chainCursor`).
- **Direcciones de depósito (con `MONAD_RELAYER_PRIVATE_KEY`).** Cada intención
  en Monad recibe su propia dirección, y el enlace paga a ella en vez de al
  comercio: una dirección `CREATE2` de `contracts/PaymentForwarder.sol` a través del
  proxy de despliegue determinista (`0x4e59…956c`, presente en Monad mainnet y
  testnet), cuyo código de inicialización fija el comercio, el activo, el relayer y
  su comisión. La dirección es el compromiso —nadie, este servicio incluido, puede
  desplegar ahí código que pague a otro—, así que el servicio no tiene ninguna
  clave del dinero. El reenviador de depósitos vigila el saldo de la dirección (MON
  nativo incluido, sin necesidad de logs); cuando cubre la intención (cualquier
  importe por encima de la comisión, si es abierta), el relayer despliega el
  reenviador, cuyo constructor paga al relayer su comisión y el resto al comercio,
  y la intención se liquida con esa transacción. La comisión se fija al crear la
  intención y se muestra como `networkFee`: para MON, el presupuesto de gas del
  reenvío al precio actual más un 25 %; para un token, la entrada de
  `MONAD_DEPOSIT_TOKEN_FEES` del operador, o nada (el relayer absorbe el gas). Un
  importe que la comisión se comería es `400 invalid_amount`. Lo que llega después
  de que una intención expire o se cancele se reenvía igualmente al comercio, y el
  pagador puede liquidar antes con `validate` y su propio hash. Una vez desplegado el forwarder, un saldo posterior se vacía solo cuando vale el gas del relayer: por encima de la comisión del propio depósito o, para un token sin comisión, un pago completo del importe de la intención (nunca para un importe abierto); el polvo queda en el forwarder, donde `flush` / `flushToken` están abiertos a cualquiera y solo pagan al comercio. La clave del relayer
  solo guarda dinero para gas: fondéela con moderación y ponga alertas de saldo. El
  bytecode está commiteado (`src/evm/payment-forwarder.artifact.ts`) y un spec
  recompila la fuente para compararlo; toda dirección de depósito depende de él, así
  que nunca lo cambie mientras direcciones antiguas puedan seguir recibiendo dinero.
- **Un nodo RPC se comprueba antes de confiar en él**: antes de su primera lectura
  de un nivel, el servicio compara el genesis hash del nodo (Solana) o su
  `eth_chainId` (Monad) con el de la cadena, y responde `503 misconfigured` cuando
  una URL de mainnet apunta a una red de pruebas. Los RPC públicos son los valores
  por defecto y tienen límites de tasa estrictos: en producción configure
  `SOLANA_RPC_URL_MAINNET` y `MONAD_RPC_URL_MAINNET` con los endpoints de un
  proveedor.
- **Los swaps, los pools de liquidez y DeFindex siguen siendo solo Stellar.**

```jsonc
// POST /v1/payment-intents/pay — USDC en Solana
{ "chain": "solana", "destination": "<base58>", "amount": "25.5",
  "assetCode": "USDC", "assetIssuer": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" }
// response → { chain: "solana", uri: "solana:<base58>?amount=25.5&spl-token=…&reference=…&memo=…", chainReference, qr, … }
```

### Enlaces de pago en Arc

`chain: "arc"` es Arc, la cadena EVM de Circle cuyo gas se paga en USDC, liquidada de forma nativa como Monad. Una clave `prod` llega a Arc mainnet (chain id 5042), una clave `dev` a Arc Testnet (5042002), y `network` se guarda como `public` / `testnet`. La ruta entre redes no llega a Arc (no lista ningún token de Arc), así que un enlace en Arc se paga solo en Arc (`crossChainPayment` es siempre false), y Arc no tiene ruta de swaps: `/v1/swaps` y `/v1/cross-chain-swaps` rechazan `arc` (`400 validation_failed`). Todo lo demás funciona como en Monad: enlaces EIP-681, el observador, `validate` / `PATCH` con un hash `0x` + 64 hex, direcciones de depósito con un relayer, comisiones del comercio a través de ellas, wallets de clientes, alias e inicio de sesión de la wallet (EIP-191), `GET /v1/payment-intents/networks` y los enlaces al explorador (`https://explorer.arc.io`, `https://explorer.testnet.arc.io`).

- **USDC se cobra a través de su interfaz ERC-20.** La moneda nativa de Arc es USDC: 18 decimales como moneda, 6 a través del ERC-20 en `0x3600000000000000000000000000000000000000`, con un solo saldo detrás de ambos. Un enlace en Arc nunca cobra la moneda sola: un activo omitido, `native` y `USDC` guardan ese contrato como `assetIssuer`, con `asset: "USDC"` y `assetDecimals: 6`, así que un monto tiene como mucho 6 decimales y el enlace es `ethereum:0x3600000000000000000000000000000000000000@5042/transfer?address=<payee>&uint256=<amount in 6 decimals>`. `EURC` también es un preset, con su propio contrato en cada nivel. Cualquier otro ERC-20 se nombra con `assetIssuer`, y su `decimals()` se lee en Arc, como en Monad.
- **Cualquiera de las dos formas de pagar liquida, y ningún pago cuenta dos veces.** La wallet del pagador puede enviar USDC como el ERC-20 o como una transferencia de valor simple: las dos mueven el mismo saldo. Arc registra cada movimiento de USDC una vez desde su emisor de sistema (`0xffff…fffe`, EIP-7708) en 18 decimales, y una transferencia ERC-20 también la registra el token, en 6. El verificador y el observador leen solo el log del emisor, recortado a 6 decimales (el polvo por debajo de un micro-USDC se descarta, como lo descarta `balanceOf`), así que el observador también encuentra una transferencia de valor y los dos logs de una transferencia nunca se cuentan a la vez. EURC y los demás tokens se leen de su propio log `Transfer`.
- **Los enlaces en Arc necesitan direcciones de depósito.** Sin `ARC_RELAYER_PRIVATE_KEY` un enlace en Arc se rechaza (`400 network_unsupported`, antes de consultar ningún nodo) y `GET /v1/payment-intents/networks` informa Arc con `available: false` y el motivo, en ambos niveles. Un enlace que paga directamente al comercio solo se reconoce por destino, activo y monto exacto, así que el pago de un cliente podría liquidar otra intención más antigua por el mismo monto, y otra cuenta podría crear intenciones con la dirección y el precio de un comercio para quedarse con sus pagos por orden de llegada: Monad conserva ese modo, Arc nunca lo tiene. Con la clave, cada enlace en Arc recibe su propia dirección de depósito (montos abiertos y comisiones del comercio incluidos), reenviada por los mismos `contracts/PaymentForwarder.sol` y `PaymentSplitForwarder.sol` que en Monad. El proxy de despliegue determinista está desplegado en Arc mainnet y testnet, así que cada dirección de depósito es su propio despliegue `CREATE2`, sin nada que desplegar antes.
- **La comisión del relayer es en USDC.** El gas en Arc se paga en USDC, así que el `networkFee` de un depósito en USDC se calcula como el de MON nativo: el presupuesto de gas del reenvío (520k) al precio de gas actual más un 25%, escrito en 6 decimales (0.01625 USDC a 25 gwei), salvo que `ARC_DEPOSIT_TOKEN_FEES` nombre una comisión para él. EURC y los demás tokens pagan solo una comisión configurada. El relayer nunca ofrece menos que el mínimo de 20 gwei de Arc (Arc descarta una transacción así sin ningún error), y tampoco se cotiza nunca una comisión por debajo de él, diga lo que diga el `eth_gasPrice` del nodo.
- **Final al incluirse.** Una transacción es final en su bloque, así que una confirmación liquida; las marcas de tiempo de los bloques se repiten con una granularidad de un segundo, y el observador ordena por número de bloque.
- **Cómo operarlo.** No hay nada que desplegar. Para activar las direcciones de depósito, genera una clave nueva (nunca la del relayer de Monad ni la de la tesorería del sandbox: el arranque rechaza ambas), configura `ARC_RELAYER_PRIVATE_KEY` y envía USDC a su dirección en cada nivel que sirva: un reenvío necesita unos 0.03 USDC disponibles (su límite de gas a 45 gwei) y gasta unos 0.012, así que 5 USDC cubren unos cientos de reenvíos. Los USDC de prueba se obtienen en `https://faucet.circle.com`. Pon una alerta sobre el saldo en lugar de sobrefinanciarlo. Sin la clave, los enlaces en Arc se rechazan y el catálogo de redes informa Arc como no disponible. Los RPC públicos son los valores por defecto (`ARC_RPC_URL_MAINNET`, `ARC_RPC_URL_TESTNET`), y cada uno se comprueba contra el chain id de Arc antes de confiar en él.

### Enlaces de pago: la lectura pública detrás de un checkout alojado

`GET /v1/payment-links/{id}` responde una intención de pago, por id, a quien llama
sin API key y sin secreto del gateway (`@Public()`). Es lo que lee la página de
checkout en `https://payments.cosmospay.lat/<id>` para mostrar el monto, el activo
y la red, la dirección a la que pagar, el enlace y su QR, y para consultar el estado
hasta que el pago se liquide. La respuesta (`PublicPaymentLinkEntity` en el
contrato) tiene su propia forma: no es el `GET /v1/payment-intents/{id}` del dueño
con campos quitados, sino que se arma campo por campo (`toPublicPaymentLink`), así
que una columna que se agregue después a `payment_intent` no se publica aquí hasta
que alguien la agregue a propósito.

- **El id es la capacidad.** Cualquiera que tenga un enlace lo lee aquí, sea del
  tenant que sea — eso es un enlace de pago. Un id que nunca existió y una intención
  borrada reciben el mismo `404 not_found` que da la lectura del dueño.
- **Nunca se devuelve:** el consumer dueño, el `source` del pagador, el envelope
  (`xdr`), el `reference` y el `callback` del comercio, el historial de estados, ni
  la dirección propia del comercio cuando el pagador paga a una dirección de
  depósito. Eso sí, `uri` es el enlace tal cual, así que un enlace SEP-7 sigue
  llevando un `callback` que haya puesto el comercio, y un enlace `tx` el envelope
  sin firmar — exactamente lo que la wallet del pagador lee del QR. Nunca pongas un
  secreto en una URL de `callback`.
- **`payTo` es la dirección que está dentro de `uri`** (`PAY_TO` en
  `src/payment-intents/pay-to.ts`, la misma regla con la que el verificador de Monad
  comprueba los pagos): la cuenta del comercio en Stellar y Solana — nunca la
  reference key de Solana Pay — y, en Monad con relayer, la dirección de depósito de
  la intención, que reenvía el dinero al comercio menos `networkFee`.
- **`checkoutTheme` es el diseño que hay que dibujar** — `classic`, `split`,
  `ticket` o `card`, tal como lo fijó el comercio al crear o con `PATCH` — y nunca
  es `null`: una intención que no nombra ninguno responde `classic`. Una página que
  encuentre un valor que todavía no conoce también debería dibujar `classic`; los
  diseños nuevos se agregan a esta lista.
- **El estado es en vivo, y `EXPIRED` no es definitivo.** Cada respuesta lleva
  `Cache-Control: no-store`. Una intención impaga pasado `expiresAt` se lee como
  `PENDING` hasta que el observador la expira, y un pago verificado después todavía
  pasa `EXPIRED` a `SUCCEEDED`, así que una página debería seguir consultando un
  enlace expirado, más despacio, en lugar de detenerse.
- **60 lecturas por minuto por dirección de cliente** (`PAYMENT_LINK_READ_RATE_LIMIT`;
  un cliente IPv6 por /64), y luego `429 rate_limited` con `Retry-After`. Una página
  que consulta cada 5 s gasta 12. La dirección es toda la clave, así que la página
  debe llamar desde el navegador del pagador: un servidor que hace de proxy de estas
  lecturas, o las renderiza del lado del servidor, mete a todos los pagadores en su
  único bucket.
- **Un id es difícil de adivinar, no secreto.** Los ids son `cuid()`s de Prisma
  (v1): un timestamp en milisegundos, un contador, una huella del host y unos 41 bits
  de `Math.random()`, que no es un generador criptográfico. Adivinar uno a ciegas
  está fuera de alcance con este presupuesto; aun así, trata un enlace como privado
  de su pagador y su comercio, no como una credencial.
- **Despliegue:** sirve `/v1/payment-links/*` desde la ruta sin key de APISIX (sin
  `key-auth`), como `/v1/public-key`, o la página recibe `401`. Este servicio no
  envía cabeceras CORS en este path, así que el plugin CORS de esa ruta debe permitir
  `GET` desde el origen del checkout y exponer `Retry-After` y `ratelimit-*`; sin eso
  el navegador descarta cada respuesta.

### Enlaces de pago en todas las redes, pagados desde cualquier red

`POST /v1/payment-intents/pay` acepta en `chain` la lista de redes que alcanzan los swaps entre redes (`PAYMENT_NETWORKS`, que es `CROSS_CHAIN_NETWORK_IDS`: 35 redes). Stellar, Solana y Monad conservan sus enlaces de wallet y su observer. En cualquier otra red el enlace es el checkout alojado y el pagador nunca paga directamente al comercio: el checkout le pregunta con qué red y activo paga y una dirección de reembolso en esa red, y `POST /v1/payment-links/{id}/deposits` responde con una dirección de depósito que la ruta entre redes crea para ese único pago (tabla `payment_deposit`). La ruta le paga al comercio exactamente el monto del enlace en su activo (una cotización de salida exacta), y `PaymentDepositObserverService` liquida el intent con el informe de la ruta, con la transacción del pago como `txHash` y `paidFrom` indicando lo que se envió. Ningún indexador de cadena nuevo: un depósito se sigue como un swap entre redes.

- **En las redes de prueba, el sandbox.** La ruta no tiene red de pruebas, así que el enlace de una clave `dev` se liquida en el sandbox (sección siguiente) donde este llega, y recibe `400 network_unsupported` en las demás. El activo debe ser uno que la ruta opere en esa red (`GET /v1/cross-chain-swaps/assets`): nómbralo por su símbolo, o por su `contract` como `assetIssuer`.
- **Montos abiertos.** Un enlace sin `amount` se acepta en todas las redes: el pagador escribe el monto en el checkout, la cotización y el depósito lo llevan (`amount`), y el depósito paga exactamente eso.
- **La comisión del comercio en estas redes viaja como la comisión de aplicación propia de la ruta** (su soporte de varios destinatarios): `merchantFee.wallet` es una cuenta dentro de la ruta (un id de cuenta NEAR, o una dirección EVM, guardada en minúsculas), acreditada en el activo que envió el pagador, en puntos básicos enteros del depósito. El comercio recibe el monto del enlace, o el monto menos la comisión con `paidBy: recipient`. La ruta paga a un solo destinatario en cadena, así que la comisión no se envía a una dirección de la red del enlace; la cuenta de la comisión la retira de la ruta.
- **Los enlaces en Stellar, Solana y Monad también se pueden pagar desde otra red** si están en mainnet y no tienen comisión del comercio (allí la comisión se reparte en la propia cadena), con o sin monto (`crossChainPayment` en la lectura pública). Un enlace de Monad sin direcciones de depósito no puede: su observer reconoce un pago por su monto en la dirección del comercio, donde también llegaría un pago de la ruta.
- **La comisión.** Un pago desde otra red paga la comisión de swap del plan (`X-Plan-Swap-Fee-Bps`) a `NEAR_INTENTS_FEE_RECIPIENT`, además del monto del enlace: el comercio recibe el monto y el depósito del pagador lleva las comisiones. La tasa se lee al crear el enlace (`crossChainFeeBps`), porque las rutas de depósito no llevan clave. Una tasa sin destino rechaza un enlace en las redes nuevas (`503 misconfigured`); en Stellar, Solana y Monad el enlace se crea sin pagos desde otras redes.
- **Sin clave y acotado.** Las rutas de depósito son `@Public()` bajo `/v1/payment-links/{id}`, la ruta sin clave del gateway que ya existe: el id del enlace es la capacidad. Un depósito paga solo al destino del enlace su monto y reembolsa solo a `refundTo`; el mismo cliente pidiendo otra vez el mismo activo y dirección de reembolso recibe su depósito abierto. Cada cliente (una dirección IPv4 o un /48 de IPv6, guardado solo como HMAC) puede tener `PAYMENT_DEPOSIT_MAX_OPEN_PER_CLIENT` (2) abiertos por enlace (`409`), así que nadie con el enlace puede ocupar el lugar de otro pagador; un enlace acepta `PAYMENT_DEPOSIT_LINK_BUDGET` (20) depósitos nuevos cada `PAYMENT_DEPOSIT_LINK_WINDOW_MS` (5 minutos) de todos los clientes, un presupuesto que se recarga y se responde con `429` y `Retry-After`, nunca un conteo de depósitos abiertos que pudiera dejar afuera a los pagadores. Un depósito sin pagar pasado su plazo no cuenta para nada. El lugar se reserva bajo el advisory lock del enlace antes de la cotización en vivo (`payment_deposit_reservation`), así que solicitudes concurrentes no pueden pasar el conteo juntas. Presupuestos por dirección de cliente: `payment-links:deposit-assets` (30 por minuto), `payment-links:quote` (30), `payment-links:deposits` (10), `payment-links:deposit-read` (60). El comercio puede subir ambos para un enlace (`depositLimits` al crear o con `PATCH`) hasta `PAYMENT_DEPOSIT_MAX_OPEN_PER_CLIENT_CEILING` (10) por pagador y `PAYMENT_DEPOSIT_LINK_BUDGET_CEILING` (200) por ventana, validados aquí.
- **Mínimos.** Las rutas tienen montos mínimos propios que cambian con el tiempo. `GET /v1/payment-intents/{id}/route-check` cotiza en seco los orígenes principales (`PAYMENT_ROUTE_PROBE_ORIGINS`) para el monto del enlace, así el dashboard avisa cuáles no pueden pagarlo (nunca bloquea el enlace); `deposit-assets` responde la misma verificación como `routes`, así el checkout desactiva esos orígenes con el motivo. Una cotización rechazada es `400 provider_error` con su motivo, mostrada antes de que exista una dirección de depósito.
- **El email del pagador y el comprobante.** El checkout alojado pide un email antes de ofrecer cualquier forma de pago y lo registra con `POST /v1/payment-links/{id}/payer` como una sesión de checkout: la primera llamada responde un `payerToken` aleatorio (solo se guarda su SHA-256 y nunca se registra en logs), que la página conserva y envía en sus llamadas siguientes (un email corregido, `events`, `deposits`). Cada sesión conserva su propio email y ninguna puede cambiar el de otra, así que un segundo visitante nunca bloquea al pagador. Con su token, una sesión también registra con qué paga en `events` (`address`, la cuenta desde la que paga su wallet; `txHash`, la transacción que le devolvió su wallet). Cuando el pago se completa, `PaymentReceiptsService` envía un comprobante en el idioma de esa sesión con el mailer de este servicio (`MAIL_*`), reclamado una sola vez entre réplicas y reintentado por `PaymentReceiptSweeperService` durante tres días: a la sesión del depósito para un pago desde otra red (solo ella recibió esa dirección de depósito); si no, a la sesión cuya transacción registrada coincide con la de la liquidación (una cuenta sola no prueba nada, porque las direcciones son públicas; una prueba cuenta solo si se registró `PAYMENT_PAYER_PROOF_MARGIN_MS` (30 s) antes de la hora en cadena de la transacción, nunca si esa hora no se conoce, y nunca si coincide en dos sesiones); si no, cuando exactamente una sesión dio un email, a ella; si no, a nadie (`receiptSkippedAt`), y el comercio lee los emails recibidos con `GET /v1/payment-intents/{id}/payer-emails`. Un reporte `sent` no prueba nada y no decide nada. El pagador se vincula a los clientes del comercio (`emailProvidedByPayer: true`: sin verificar) solo con una prueba (un depósito o una coincidencia), nunca fusionado con un cliente que creó el comercio. Un enlace de wallet escaneado fuera del checkout no lleva email, así que no puede recibir comprobante.
- **Una dirección que nadie verificó, así que el comprobante tiene límites.** El comprobante lleva solo lo que genera este servicio (monto, activo, red, fecha, el id del pago y la transacción, y enlaces a la página del pago en el checkout y a la transacción en el explorador), nunca el mensaje del enlace ni otro texto del comercio. Una dirección recibe como máximo `PAYMENT_RECEIPT_MAX_PER_RECIPIENT` (10) comprobantes por día de todos los comercios juntos, y un comercio envía como máximo `PAYMENT_RECEIPT_MAX_PER_MERCHANT` (1000): un comprobante que supera cualquiera de los dos espera la ventana. Riesgo residual: un pagador cuya wallet no informa su transacción (un enlace de wallet escaneado en otro dispositivo, por ejemplo), en un enlace donde varias sesiones dieron un email, no recibe comprobante automático; el comercio ve los emails recibidos.

Arc también es una red de pago, liquidada de forma nativa (ver la sección de Arc más arriba): `PAYMENT_NETWORKS` son todas las cadenas y después las demás redes a las que llega la ruta, 36 en total. La ruta no llega a Arc, así que un enlace en Arc nunca se paga desde otra red.

### Sandbox: enlaces de pago en las redes de prueba

La ruta entre redes no tiene red de pruebas, así que el enlace de una clave `dev` en una red que se paga con direcciones de depósito se liquida en el sandbox propio de este servicio (`src/sandbox-settlement/`), detrás de las mismas rutas, estados de depósito y webhooks `PAYMENT_INTENT_*`. `GET /v1/payment-intents/networks` responde, por red y para la clave de quien llama, si se puede crear un enlace ahí, en qué activo y, si no, por qué.

- **Cómo va un pago.** Cada dirección de depósito se deriva para ese único pago a partir de `SANDBOX_DEPOSIT_SEED`, y su ruta se guarda como `correlationId` del depósito (la clave nunca se guarda): BIP-32 en la ruta endurecida `m/44'/60'/7007'/a'/b'` en las redes EVM, SLIP-0010 ed25519 en `m/44'/<coin>'/7007'/a'/b'` en NEAR (coin 397, una cuenta implícita), Sui (784) y Aptos (637). En el XRP Ledger el pagador le paga a la propia tesorería con una etiqueta de destino creada para ese pago, el `depositMemo` del depósito, que el pagador debe adjuntar: una cuenta por pago necesitaría una reserva y una trustline antes de que alguien pudiera pagarle. `SandboxDepositObserverService` lee lo que llegó a la red de prueba de origen (el saldo de la stablecoin de prueba de la dirección; en el XRP Ledger, los pagos validados que llevan la etiqueta, por monto entregado); cuando el monto está, la tesorería le paga al comercio el monto del enlace en la red de prueba del enlace, y el depósito pasa a `SUCCEEDED` con ese pago como `txHash` del intent. Un depósito que llega después de su plazo se reembolsa desde la tesorería a `refundTo` en la red de origen. Cada pago y reembolso se firma y se escribe en `sandbox_payout` (uno por depósito y tipo) antes de difundirse, y luego se vuelve a difundir con los mismos bytes hasta que es definitivo, sin firmarse nunca una segunda vez, así que ni una caída ni una segunda réplica pagan dos veces. Una transferencia que ya no puede ejecutarse (pasado su `LastLedgerSequence` del XRP Ledger, su hash de bloque de NEAR o su vencimiento de Aptos, o cuyas entradas de Sui ya se gastaron) deja el depósito en `FAILED`.
- **Uno a uno, sin comisión.** Solo se acepta y se paga la stablecoin de prueba de la red: el USDC de prueba oficial donde existe, y `cUSD` (`contracts/SandboxUsd.sol`, 6 decimales, desplegado desde este repo) donde no. Una cotización es uno a uno, sin comisión ni slippage; nunca se usa un precio de mainnet. Un enlace del sandbox registra `crossChainFeeBps` 0. Los montos abiertos funcionan como en mainnet; un enlace con comisión del comercio todavía no se liquida en el sandbox (`400 merchant_fee_unsupported`).
- **Dónde se liquida.** USDC de prueba en Sepolia, Base Sepolia, Arbitrum Sepolia, OP Sepolia, Polygon Amoy, Avalanche Fuji, Plasma Testnet, X Layer Testnet, XRP Ledger Testnet, NEAR Testnet, Sui Testnet y Aptos Testnet, y en Monad Testnet como red desde la que pagar (un enlace en Monad se paga de forma nativa). cUSD en BNB Smart Chain Testnet, Gnosis Chiado, Berachain Bepolia y Robinhood Chain Testnet, una vez que `SANDBOX_CUSD_ADDRESSES` nombra su despliegue. Cada USDC de prueba respondió on-chain su símbolo y sus 6 decimales. Cada nodo se comprueba antes de confiar en él, así que ningún cliente del sandbox puede llegar a una mainnet: el chain id EVM (también comprobado contra chainlist), el `network_id` 1 del XRP Ledger, el `chain_id` `testnet` de NEAR, el identificador de cadena de la testnet de Sui, el `chain_id` 2 de Aptos. La red de prueba de Scroll se apagó, así que un enlace en Scroll no se liquida. Abstract (EraVM), HyperCore, Starknet (su USDC de prueba existe, pero pagar desde la tesorería necesita una cuenta de Starknet desplegada y firmas con la curva Stark) y las demás redes todavía no se liquidan; la ruta de redes da el motivo.
- **Operarlo.** La tesorería hace cada pago y reembolso, así que necesita el gas y la stablecoin de prueba de cada red; una tesorería sin fondos solo hace esperar a los depósitos (una transferencia que todavía no puede pagar no se firma). En las redes EVM es la dirección de `SANDBOX_TREASURY_PRIVATE_KEY`; en el XRP Ledger, NEAR, Sui y Aptos es una clave propia por red, derivada de esa (HKDF-SHA256 etiquetada con la red), así que no hace falta otra variable. `npm run sandbox:keys -- --out <file>` crea la semilla, la tesorería y una clave de despliegue de cUSD en un archivo fuera del repo, `npm run sandbox:status -- --secrets-file <file>` imprime la dirección y los saldos de la tesorería en cada red, y `npm run sandbox:deploy-cusd -- --network bsc --secrets-file <file>` despliega cUSD e imprime la entrada de `SANDBOX_CUSD_ADDRESSES`. Sin configurar, el sandbox está apagado y cada red que se paga con direcciones de depósito responde `available: false` a una clave `dev`.
- **Por red.** El XRP Ledger y NEAR necesitan una preparación única una vez que la tesorería tiene su moneda de gas: `npm run sandbox:prepare -- --secrets-file <file>` agrega la trustline del USDC de prueba en el XRP Ledger (hasta entonces el pago de un pagador a la tesorería falla en su propia wallet, y conserva sus fondos) y registra la tesorería en el USDC de prueba en NEAR. En el XRP Ledger un pago espera hasta que la cuenta del comercio tenga una trustline del USDC de prueba (solo esa cuenta puede agregarla) y acepte pagos sin autorización de depósito. En NEAR una cuenta debe estar registrada en el token antes de poder tenerlo: la tesorería registra cada cuenta de depósito mientras espera al pagador, y cada pago y reembolso registra a su destinatario en la misma transacción. En Sui la tesorería solo gasta objetos coin: el SUI o USDC de prueba acreditado al saldo de su dirección no se gasta, y `sandbox:status` lo muestra aparte. Sui se lee a través de su servicio GraphQL, ya que sus nodos públicos ya no responden JSON-RPC. Los depósitos de los pagadores quedan en sus direcciones de depósito, y en el XRP Ledger en la tesorería (todavía no hay barrido).

### Checkout sessions: una compra, todas las formas de pagarla

`POST /v1/checkout/sessions` es un checkout alojado: el comercio dice qué cobra (`amount` de un activo en `chain`, a su propio `destination`), adónde va el comprador después (`successUrl`, `cancelUrl`) y su propia `reference`, y manda al comprador a `url`. Pague como pague el comprador, la sesión termina `completed` (`CHECKOUT_SESSION_COMPLETED`) o `expired` (`CHECKOUT_SESSION_EXPIRED`), con un webhook durable cada una.

- **Métodos.** Esta versión ofrece `crypto`: el payment intent de la sesión, pagado desde cualquier wallet en su red o desde otra red con una dirección de depósito. Los métodos fiat llegan en versiones posteriores y aparecen en `methods` sin cambios del lado del comercio.
- **Un intent por sesión.** El intent se crea con la clave del comercio bajo un memo derivado del id de la sesión, la clave de idempotencia del intent, así que un reintento nunca crea otro. La sesión nunca dura más que él: `expiresAt` es el vencimiento del intent salvo que `expiresInMinutes` pida menos.
- **Cierre.** Con el `PAYMENT_INTENT_SUCCEEDED` del intent, con cualquier lectura y con un barrido que corre al ritmo del observador (`OBSERVER_ENABLED`) y además vence las sesiones pasadas de `expiresAt`. Un pago que llega después completa una sesión `expired`: el dinero llegó al comercio. `POST /v1/checkout/sessions/{id}/expire` primero cancela el intent, así una orden cancelada no se puede pagar.
- **La página.** `GET /v1/payment-links/checkout-sessions/{id}` es la vista del comprador, leída sin clave bajo la ruta sin clave `/v1/payment-links/`: el uuid de la sesión es la capacidad, y no lleva `reference`, wallet ni cuenta.
- El mismo `Idempotency-Key` con los mismos términos responde la misma sesión; con otros términos, `409 idempotency_conflict`. La clave pública compartida se rechaza.

### Inicio de sesión de la wallet en Solana y Monad

`POST /v1/wallet/auth/finish` y `PUT /v1/wallet/backup` aceptan un `chain` opcional y
la cuenta como `address`; `stellarAddress` se sigue aceptando para Stellar, y se
sigue devolviendo junto a `chain` y `address`. El desafío que firma una cuenta de
Solana o Monad lleva una línea `chain: <chain>` tras la primera —una misma clave
ed25519 es a la vez dirección de Stellar y de Solana, y la línea impide que una
firma para una abra la otra— mientras que los desafíos de Stellar no cambian ni un
byte. Solana firma los bytes UTF-8 con ed25519 (`signMessage`; base64 o base58);
Monad con `personal_sign` de EIP-191 (hex con 0x; se rechazan las firmas high-s).
Una dirección de Monad se guarda en su grafía EIP-55. La configuración de
recuperación (`POST /v1/wallet/recovery/setup`) sigue siendo solo Stellar. Las keys
de la cuenta se emiten igual en todas las cadenas (ver
[Ninguna solicitud depende de la plataforma para desarrolladores](#ninguna-solicitud-depende-de-la-plataforma-para-desarrolladores)).

Las cuentas de Arc inician sesión como las de Monad: una línea `chain: arc`, EIP-191 `personal_sign` y la ortografía EIP-55.

En una wallet app `isolated`, la cuenta, sus respaldos y sus direcciones pueden estar en cualquier red en la que se liquidan los links de pago menos Aleo, cuyas firmas no tienen un verificador que este servicio pueda distribuir (`WALLET_CHAINS`, 35 redes). Cada una firma el desafío como sus propios wallets firman un mensaje (`src/chains/wallet-message-signature.ts`): las demás redes EVM como Monad; Fogo como Solana; Bitcoin, Litecoin, Dogecoin, Bitcoin Cash, Dash y Zcash con un mensaje firmado BIP-137 (base64, con la línea mágica propia de cada moneda; direcciones legacy, P2SH-SegWit y SegWit nativas, nunca Taproot); Tron con TIP-191 (`signMessageV2`, 0x-hex); Sui con un personal message (su firma serializada, base64); las cuentas implícitas de NEAR con ed25519 sobre los bytes. En XRP Ledger, Aptos, Movement, Cardano, TON y Starknet la dirección es un hash de la clave, así que la firma lleva la clave como `<public key hex>:<signature hex>`, y la dirección tiene que ser la que esa clave genera: en TON su wallet v5r1 o v4r2 con el id por defecto, en Starknet su cuenta en cualquiera de las dos clases de cuenta habituales, desplegada o no. Cosmos Pay Wallet, y las apps `shared` cuyos usuarios inician sesión a través de ella, siguen en Stellar, Solana, Monad y Arc: otra cadena sin `X-Cosmos-App` recibe `400 validation_failed`.

### Las direcciones de un wallet en cada cadena

El wallet deriva una dirección en Stellar, Solana, Monad y Arc a partir de una sola
semilla, pero inicia sesión con una de ellas y paga directo desde el dispositivo, así
que este servicio solo conocería esa dirección de inicio de sesión.
`PUT /v1/wallet/addresses` guarda las demás junto a la cuenta
(`wallet_account_address`, una fila por cuenta y cadena), para que más adelante pueda
contarse la actividad on-chain pública de cada wallet (volumen, wallets activos).

- **Cada dirección se prueba a sí misma.** La cuenta firma el desafío, como para el
  backup (incluido el firmante actual de una cuenta Stellar recuperada), y cada
  dirección listada firma los mismos bytes con su propia clave:
  `Cosmos Pay Wallet addresses`, luego `app:` en una app de wallet, `chain:` para una
  cuenta que no está en Stellar, `account:`, `addresses:` (el SHA-256 en hex de las
  líneas `{chain}:{address}`, ordenadas y unidas por `\n`) y `at:`. Una sola
  firma que no verifica rechaza la lista entera (`400 wallet_signature_invalid`), y
  `signedAt` tiene la ventana de diez minutos del inicio de sesión.
- **Una dirección por cadena.** Como máximo 8 entradas y una por cadena; una entrada
  en la cadena de la propia cuenta debe ser la cuenta misma (`400 validation_failed`).
  Cada cadena listada se crea o se actualiza, así que una semilla reimportada la
  sobrescribe, y una cadena que la lista omite conserva su dirección. Las direcciones
  de Monad y Arc se guardan en su ortografía EIP-55.
- **Solo para una cuenta que existe.** La lista va a cada cuenta del realm (el del
  Cosmos Pay Wallet, o el de la app de wallet que nombra `X-Cosmos-App`) cuya
  dirección de inicio de sesión es `account`; si no hay ninguna, es
  `404 wallet_account_mismatch`, respondido solo después de verificar cada firma. Su
  presupuesto es `wallet-addresses` (20 cada diez minutos por dirección de cliente), y
  borrar una app de wallet borra las filas de sus cuentas.

### Recuperación fácil: mover un wallet entre dos dispositivos

`/v1/wallet/easy-recovery` mueve un wallet desde el dispositivo que lo tiene (el
viejo) a otro (el nuevo), a través de un buzón que vive cinco minutos y que este
servicio no puede abrir:

1. El dispositivo nuevo genera un par de claves X25519, abre una sesión con
   `POST /v1/wallet/easy-recovery/sessions` (`receiverKey`: la clave pública, en
   base64url) y muestra un QR con el `id` de la sesión y esa clave, nada más.
2. El dispositivo viejo lo escanea, la persona confirma y desbloquea, y el wallet
   sella su secreto para esa clave (ECIES, en el dispositivo), elige un código
   aleatorio de cinco dígitos, envía ambos con `POST …/sessions/{id}/offer` y
   muestra el código.
3. La persona escribe el código en el dispositivo nuevo, que llama a
   `POST …/sessions/{id}/claim`, recibe el secreto sellado y lo abre localmente.
   Ambos dispositivos consultan `GET …/sessions/{id}` (`open` → `offered` → `claimed`).

| Respuesta | Cuándo |
| ------ | ---- |
| `201` `{ id, expiresAt }` | La sesión queda abierta, por cinco minutos |
| `200` `{ status, expiresAt }` | Una consulta. Nunca la clave, el secreto sellado ni el código |
| `200` `{ status: "offered" }` | La primera oferta |
| `200` `{ ciphertext }` | El código correcto, una sola vez |
| `404 easy_recovery_not_found` | Desconocida, vencida, quemada o (en un claim) ya reclamada |
| `409 easy_recovery_already_offered` | Una segunda oferta: gana la primera |
| `409 easy_recovery_not_offered` | Un claim antes de la oferta: primero consultar hasta `offered` |
| `422 easy_recovery_code_invalid` | Un código incorrecto; `details.attemptsLeft` dice cuántos intentos quedan |
| `410 easy_recovery_burned` | El quinto código incorrecto: se borran la sesión y el secreto sellado |

Por qué puede llamarla la API key pública compartida:

- **Este servicio no puede abrir lo que guarda.** Nunca tiene la clave privada
  receptora, y rechaza un `receiverKey` que sea un punto X25519 de orden bajo,
  cuyo secreto compartido cualquiera podría calcular. El dispositivo viejo también
  debe rechazarlo.
- **El código es lo que frena a una página de phishing.** Una página que muestra
  su propio QR tiene la clave receptora, así que podría leer el secreto sellado;
  igual necesita el código que aparece en la pantalla de la víctima. Cinco códigos
  incorrectos borran la sesión. Cada código incorrecto se cuenta con un update
  condicional en Postgres y el correcto solo se acepta por debajo del límite, así
  que los intentos enviados en paralelo no consiguen más de cinco. Solo se guarda
  el SHA-256 de `{id}:{code}`, y el claim lo borra junto con el secreto.
- **Una oferta, cinco minutos.** Gana la primera oferta, y todas las rutas
  responden 404 una vez pasado `expiresAt`. Un sweeper borra las filas vencidas
  con el calendario de `WALLET_AUTH_SWEEP_*`; una sesión reclamada se conserva
  hasta entonces solo para que la consulta del dispositivo viejo lea `claimed`.
- **El id de sesión es un identificador, no un record token.** Son 128 bits
  aleatorios, nunca se lista, y su lectura responde solo el estado. Aparece en las
  rutas de los logs de solicitudes; tenerlo da cinco intentos de adivinar el
  código, nunca el secreto. Todo está en Postgres, así que cada réplica cuenta
  sobre la misma fila.

Los presupuestos por ruta (por dirección de cliente) están en
`src/easy-recovery/easy-recovery.constants.ts`.

### Apps de wallet: inicio de sesión para tus propios usuarios

Una app de wallet es un producto propio de una organización que inicia la sesión de
sus usuarios con el inicio de sesión del wallet: Google, GitHub, X o Discord a través
de las sources de Authentik propias de Cosmos Pay (Google y GitHub con el cliente
OAuth propio de la app cuando trae uno), o un código por email, y termina en un
wallet no custodial que solo tiene el dispositivo del usuario, con la misma semilla,
los mismos respaldos y los mismos desafíos que el Cosmos Pay Wallet. La organización
registra la app en `/v1/wallet-apps` (`wallet-apps:read` / `wallet-apps:write`,
acotado por el `X-Consumer-Org` de la key; una key sin organización recibe
`403 wallet_app_organization_required`, y una organización tiene como máximo 20
apps). Las páginas de la app llaman a las mismas rutas `/v1/wallet/auth/*` con la
API key pública compartida y `X-Cosmos-App: {appId}`.

- **Dos modos, fijados al crearla.** `isolated`: la app es un realm propio, así que
  una persona tiene una cuenta, un wallet y un juego de respaldos por app, y el
  mismo email en dos apps son dos desconocidos. `shared`: la persona inicia sesión
  con su propio Cosmos Pay Wallet. Por ahora solo inician sesión las apps
  `isolated`: una app `shared` aprobada recibe `400 wallet_app_unavailable` en las
  rutas de inicio de sesión hasta que salga la parte del wallet.
- **Una app `shared` necesita primero la aprobación de Cosmos Pay.** Llega a los
  wallets propios de las personas, así que no toda organización obtiene una: la
  creación lleva `reviewRequest` (qué es la app y por qué necesita el wallet propio
  de la persona, de 20 a 1000 caracteres) y la app empieza con
  `review.status: pending`. Un operador la aprueba, o la rechaza con una nota que lee
  el desarrollador, desde la consola de la plataforma
  (`POST /v1/admin/wallet-apps/{id}/approve` y `/reject`, auditadas; no se aceptan
  si la app cambió desde que el revisor la leyó). Hasta entonces las rutas de inicio
  de sesión responden `403 wallet_app_not_approved`. Una app rechazada vuelve a
  pedirla con `POST /v1/wallet-apps/{id}/review`, y una app aprobada a la que le
  cambian el nombre, el logo o los orígenes vuelve a quedar pendiente: lo que se
  aprobó es lo que ven las personas. Una app `isolated` no tiene revisión.
- **Solo desde las páginas de la app.** Cada ruta que recibe `X-Cosmos-App` compara
  el `Origin` del navegador con los `allowedOrigins` de la app, de forma exacta
  (https, o http en localhost), y a cualquier otra página le responde
  `403 wallet_app_origin_not_allowed`. Los `returnUrls` de la app reemplazan a
  `WALLET_AUTH_RETURN_URLS` para sus callbacks de OAuth. `status: disabled` frena
  todo inicio de sesión y toda renovación del token y conserva los usuarios.
  `DELETE` borra la app para siempre, en una sola transacción con su realm: las
  cuentas de una app `isolated`, sus respaldos y cualquier inicio de sesión abierto
  (los wallets quedan en los dispositivos de los usuarios); los usuarios de una app
  `shared` conservan su Cosmos Pay Wallet.
- **Los métodos son los de la app y los del despliegue.** Con `X-Cosmos-App`,
  `GET /v1/wallet/auth/providers` lista lo que la app habilitó (`methods`) y puede
  ofrecer, y `oauth/authorize` y `email/start` rechazan cualquier otra cosa. La
  página de login propia de Authentik nunca se ofrece a una app, porque lista todas
  las puertas que tiene el operador, y ninguna app se envía nunca a un proveedor
  OAuth directo: todo método OAuth pasa por una source de Authentik. `x` y
  `discord` son las sources del despliegue (`WALLET_AUTH_OIDC_SOURCES`). El email
  con el código nombra a la app y dice que Cosmos Pay provee el inicio de sesión.
  Muestra el logo de la app junto al nombre solo cuando el dominio del logo prueba que
  es de la app: sirve `/.well-known/cosmos-pay.json` como
  `{ "walletApps": ["app_…"] }` con el id de la app, que se lee cada vez que la app se
  guarda con un logo (`logoInEmail` dice si pasó). Nadie revisa una app aislada, y
  poner un dominio en `allowedOrigins` no prueba nada, así que cualquier otro logo
  queda solo en la plataforma de desarrolladores. Las páginas del proveedor muestran
  la app igual: el tema de Authentik del operador la lee por el `state` de la URL del
  flujo (`GET /v1/wallet/auth/oauth/session/{state}/app`: el nombre, y el logo solo
  en esos términos) y la pone junto a la de Cosmos.
- **Google y GitHub son el inicio de sesión de Cosmos Pay salvo que la app
  traiga su propio cliente.** Una app sin nada configurado inicia la sesión
  de sus usuarios con las sources de Google y GitHub del despliegue, como con
  X y Discord, así que funciona desde el momento en que se crea (igualmente
  en su propio realm: sus cuentas, wallets y tokens de identidad son suyos).
  `PUT /v1/wallet-apps/{id}/oauth/{method}` (`google` o `github`) recibe el
  `clientId` y el `clientSecret` del desarrollador y crea, a través de la API de
  Authentik, una source solo para esa app con su flow
  `wallet-source-wa-<app>-<method>`; esa source encuentra solo a los usuarios que
  ella misma inscribió, nunca una cuenta que casualmente tenga el mismo email. El
  secreto va a Authentik y aquí nunca se guarda ni se responde. El flow primero cierra la sesión de Authentik del navegador (el stage `cosmos-wallet-source-logout`, compartido por todos los flows de sources de la wallet): Authentik vincula la cuenta que devuelve una source a quien tenga la sesión abierta en el navegador, así que sin él una persona con sesión en otro servicio de Cosmos Pay le entregaría esa identidad a la app.
  `GET /v1/wallet-apps/{id}` responde el `clientId` de cada método y el
  `redirectUri` que hay que registrar en la consola del proveedor (se conoce antes
  de guardar el cliente), y `DELETE /v1/wallet-apps/{id}/oauth/{method}` borra la
  source. Mientras hay un cliente guardado, el método lo usa; sin
  uno, usa la source del despliegue con ese nombre, que se ofrece solo
  donde `WALLET_AUTH_OIDC_SOURCES` la lista. Para guardarlo hace falta
  `WALLET_AUTH_AUTHENTIK_API_TOKEN`; sin esa variable la ruta responde
  `503 misconfigured`, y un error de Authentik es `502 provider_unavailable`
  (guardar de nuevo repara un guardado a medias). Borrar la app borra primero sus
  sources, y conserva la app cuando no se puede llegar a Authentik.
- **Cada app elige las cadenas en las que sus usuarios tienen wallets.** `chains`
  (`stellar`, `solana`, `monad`, `arc`, al menos una; Stellar cuando la creación no
  nombra ninguna; cualquier cadena de wallet en una app `isolated`, solo estas cuatro en una `shared`, cuyos usuarios tienen sus wallets en Cosmos Pay Wallet) se fija al crear la app y puede cambiar después.
  `GET /v1/wallet/auth/providers` con `X-Cosmos-App` responde esa lista, así que la
  página de la app crea esos wallets y vincula cada uno con `finish`. Un wallet nuevo
  en cualquier otra cadena recibe `400 wallet_app_chain_not_allowed`; un wallet que
  la cuenta ya tiene nunca se rechaza, así que quitar una cadena no deja a nadie sin
  acceso. El token de identidad y la lista de usuarios nombran solo los wallets en
  las cadenas de la app: los demás quedan en la cuenta, con sus respaldos, y vuelven
  si vuelve la cadena.
- **La línea de la app.** En una app, cada desafío que firma el dispositivo
  (`finish`, `PUT /v1/wallet/backup`, `PUT /v1/wallet/addresses`) lleva `app: {appId}` justo después de su
  primera línea y antes de `chain:`, así que una firma para una app no abre otra app
  ni el Cosmos Pay Wallet, cuyos desafíos no cambian ni un byte. Un token de sesión
  lleva su realm, y `finish` rechaza uno iniciado en otro lado
  (`401 wallet_session_invalid`).
- **Qué recibe el backend de la app.** `finish` en una app no emite keys del
  gateway: responde `userId` e `identityToken`, un JWT EdDSA (Ed25519) con
  `iss` = `WALLET_AUTH_PUBLIC_BASE_URL`, `aud` = el id de la app, `sub` = el id del
  usuario en esa app (uno distinto en cada app), `email`, `email_verified`, `name`,
  `picture`, `auth_method` y `wallets`, válido por una hora. El backend lo verifica
  contra el conjunto de claves propio de la app, `GET /v1/wallet-apps/jwks/{appId}`
  (sin key, cacheable por diez minutos, y respondido como el `jwksUrl` de la app),
  con cualquier librería JOSE. El dispositivo lo renueva con
  `POST /v1/wallet/auth/token`, firmando `Cosmos Pay Wallet session` / `app:` /
  `account:` / `at:` con la clave del wallet; una dirección sin cuenta en la app
  recibe `404 wallet_account_mismatch`, que se responde solo después de verificar la
  firma.
- **Cada app firma con claves propias.** Cada app recibe una clave Ed25519
  aleatoria al crearse, nunca derivada de un secreto del despliegue y nunca
  compartida con otra app, así que una clave que se filtra firma solo para una app
  y rotarla no toca ninguna otra. Su semilla se guarda sellada en reposo bajo
  `WALLET_BACKUP_ENCRYPTION_KEY` (atada a la app y al id de la clave); el `kid` es
  el thumbprint RFC 7638 de la clave. `GET /v1/wallet-apps/{id}/keys` lista las
  claves de la app, y `POST /v1/wallet-apps/{id}/keys/rotate` crea una nueva: la
  anterior sigue en el conjunto de claves durante la vida del token más la caché
  (70 minutos), así que a nadie se le cierra la sesión, salvo que
  `revokePrevious: true` la quite en el acto y todo token que firmó deje de
  verificar. Sin `WALLET_BACKUP_ENCRYPTION_KEY`, el `finish`, la renovación del
  token y el conjunto de claves de una app responden `503 misconfigured`.
- **Usuarios.** `GET /v1/wallet-apps/{id}/users` pagina los usuarios de la app,
  primero los vistos más recientemente, con su email, nombre, método de inicio de
  sesión y direcciones de wallet, y `GET /v1/wallet-apps/{id}` los cuenta (todos, y
  los de los últimos 30 días).
- **No disponible en apps:** la configuración de recuperación patrocinada
  (`POST /v1/wallet/recovery/setup` responde `409 wallet_recovery_setup_refused` a
  la sesión de una app).
- **Gateway.** Las páginas de la app llaman desde sus propios orígenes, que la lista
  CORS de la ruta con key no nombra: sirve `/v1/wallet/*` con una política CORS que
  admita cualquier origen sin credenciales y permita los headers `X-Cosmos-App` y
  `X-Wallet-Session` (este servicio compara el origen con la lista de la app), y
  agrega una ruta de prefijo sin key para `GET /v1/wallet-apps/jwks/*`.

## La API key pública compartida

La wallet de código abierto incluye una API key que comparten todos, para que
cualquiera pueda hacer swaps, agregar liquidez o crear un enlace de pago sin
registrarse. Esas llamadas pagan la comisión del plan `community` (65 bps, la tarifa
más alta, igual que la de Starter); un plan pago permite obtener una menor. El gateway inyecta la tarifa
exactamente igual que para una key privada (ver `resolvePlanCommissionBps`).

La diferencia está en el aislamiento entre tenants. Todo llamante anónimo llega como el
mismo consumidor de APISIX, y los endpoints de lectura filtran las filas por
consumidor:

```ts
// swaps.service.ts
where: { id, consumer: { apisixUsername: consumer.username } }
```

Por lo tanto, `GET /v1/swaps` con la key pública devolvería el historial de swaps de
todos los usuarios anónimos. Los scopes no pueden evitarlo, porque todos tienen la
misma key — y `POST /v1/swaps/quote` requiere `swaps:read`, el mismo scope que lista
el historial.

**`PublicKeyGuard` es una allowlist.** El consumidor público es rechazado en toda ruta
que no tenga `@AllowPublicKey()`, por lo que las rutas nuevas le quedan cerradas por
defecto.

Accesible hoy con la key pública:

| Ruta | Por qué es seguro |
| --- | --- |
| `POST /v1/swaps/quote` | Cotiza un camino desde Horizon; es una función pura de la solicitud |
| `POST /v1/swaps` | Construye un envelope sin firmar que firma quien llama |
| `POST /v1/swaps/:id/submit` | Transmite un envelope firmado por quien llama: no se responde nada sobre el swap, ni siquiera su estado, hasta que el cuerpo sea el envelope de ese swap con al menos una firma (un `txHash` de Monad: hasta que la transacción que nombra, leída de la red, sea la llamada de ese swap enviada por su source); un `X-Record-Token` incorrecto se rechaza, y uno ausente por ahora se sigue aceptando (ver más abajo); con límite de tasa |
| `GET /v1/cross-chain-swaps/assets` \| `POST /v1/cross-chain-swaps/quote` | La lista de tokens de NEAR Intents y una cotización en seco; funciones puras de la solicitud |
| `POST /v1/cross-chain-swaps` | Una dirección de depósito para los fondos de quien llama; un `Idempotency-Key` repetido solo se responde si la solicitud coincide |
| `POST /v1/cross-chain-swaps/:id/deposit` | Indica a NEAR Intents una transacción que él mismo verifica on-chain; un `X-Record-Token` incorrecto se rechaza, y uno ausente por ahora se sigue aceptando (ver más abajo); con límite de tasa |
| `GET /v1/swaps/:id` \| `GET /v1/cross-chain-swaps/:id` | Un swap por su id Y su token de registro (`X-Record-Token`, ver más abajo), para que un swap hecho sin cuenta pueda seguir su propio estado; sigue limitado al consumidor |
| `GET /v1/usdt0/routes` \| `POST /v1/usdt0/quote` | El catálogo de rutas y una cotización simulada; funciones puras de la solicitud |
| `POST /v1/usdt0/transfers` | Construye una transacción sin firmar que firma quien llama; un `Idempotency-Key` repetido solo se responde si la solicitud coincide |
| `POST /v1/usdt0/transfers/:id/submit` | Transmite una transacción firmada por quien llama, después de comprobar que es la de esa transferencia y que lleva una firma; requiere el `X-Record-Token` de la transferencia; con límite de tasa |
| `GET /v1/usdt0/transfers/:id` | Una transferencia por su id y su token de registro, como en un swap |
| `GET /v1/cctp/routes` \| `POST /v1/cctp/quote` | El catálogo de rutas y una cotización de la tabla de comisiones de Circle; funciones puras de la solicitud |
| `POST /v1/cctp/transfers` \| `POST /v1/cctp/transfers/submit` | Construye una transacción sin firmar que firma quien llama; el envío retransmite solo una transacción construida para el mismo consumidor (su `submitToken`); con límite de tasa |
| `GET /v1/cctp/transfers/{hash}` | Datos públicos del ledger y de la atestación, leídos por hash de transacción |
| `POST /v1/liquidity-pools/deposit` \| `withdraw` | Construyen envelopes sin firmar |
| `POST /v1/liquidity-pools/operations/:id/submit` | Transmite un envelope firmado por quien llama, bajo las mismas verificaciones que el submit de swaps; con límite de tasa |
| `GET /v1/liquidity-pools` \| `/:poolId` \| `/positions` | Datos públicos on-chain leídos desde Horizon |
| `POST /v1/payment-intents/tx` \| `pay` | Construyen una intención SEP-7 a partir de la solicitud |
| `POST /v1/activity/events` | Ingesta de telemetría — ver más abajo |
| `GET /v1/assets` | El catálogo público de activos |
| `GET /v1/aliases/resolve/:name` \| `availability/:name` \| `by-address/:address` | Un pagador que resuelve un identificador es precisamente el llamante anónimo para el que existe esta key; la respuesta es una función pura de la solicitud y nunca incluye el buzón del propietario |

Rechazadas: `GET /v1/swaps`, `GET /v1/cross-chain-swaps`, `GET /v1/usdt0/transfers`,
`GET /v1/liquidity-pools/operations{,/:id}`, `GET /v1/activity/events`,
`GET /v1/activity/summary`, toda lectura de intenciones de pago, toda ruta de
propietario de alias (reclamar, listar, agregar o quitar una dirección, liberar,
recuperar), y todo lo que está bajo `/v1/kyc`, `/v1/onramp`, `/v1/offramp`, `/v1/defindex` y
`/v1/webhooks`. Una wallet sin cuenta lee su historial desde Horizon, y sigue un
swap o una transferencia por el id y el token de registro que se le entregaron.

**Tokens de registro.** Esta key es un único consumidor para todos los visitantes
anónimos y cualquiera puede obtenerla, así que el id de un registro no es un secreto,
y limitar al consumidor no deja a un visitante fuera del swap de otro. Por eso, un
create con esta key (`POST /v1/swaps`, `POST /v1/cross-chain-swaps`,
`POST /v1/usdt0/transfers`) responde `publicToken`:
`base64url(HMAC-SHA256(key, "<kind>:<id>"))`, un tipo por tabla, con una clave
derivada con HKDF de `APISIX_GATEWAY_SECRET` (etiqueta `public-record-token v1`). Las
rutas de ese registro lo reciben en el header `X-Record-Token`, comparado en tiempo
constante, y un token incorrecto responde el mismo `404` que un registro que no
existe, antes de leer la tabla:

| Ruta, con la key pública | Un token ausente |
| --- | --- |
| `GET /v1/swaps/{id}`, `GET /v1/cross-chain-swaps/{id}`, `GET /v1/usdt0/transfers/{id}`, `POST /v1/usdt0/transfers/{id}/submit` | Rechazado (`404`): estas rutas son nuevas, nadie las llamó sin token |
| `POST /v1/swaps/{id}/submit`, `POST /v1/cross-chain-swaps/{id}/deposit` | Por ahora se sigue aceptando, con un aviso de uso obsoleto en el log que nombra la ruta y el id del registro, porque la wallet ya las llama con la key pública. El submit de swaps sigue sin responder nada hasta que el cuerpo sea el envelope firmado del swap. `PUBLIC_RECORD_TOKEN_REQUIRED_ON_LEGACY=true` hace que el token también sea obligatorio aquí |

El token se deriva, no se almacena: un create repetido responde el mismo, y rotar
`APISIX_GATEWAY_SECRET` invalida todos los tokens entregados. Las keys reales nunca
reciben uno ni lo necesitan. Una página pública envía el header, así que
`allow_headers` del CORS del gateway debe incluir `X-Record-Token`.

**La telemetría está permitida** para que sigan llegando los reportes de fallos de las
wallets sin cuenta. Los eventos que llegan con esta key son anónimos (un único
consumidor compartido), por lo que la wallet elimina dirección, destino, monto y
txHash antes de enviarlos.

El guard identifica al consumidor público por **cualquiera** de dos señales: el rol
reenviado (`X-Consumer-Role: public`) **o** el nombre de usuario de
`APISIX_PUBLIC_CONSUMER`. Definir ambas: si el gateway deja de reenviar roles, el
nombre de usuario sigue coincidiendo, y sin el nombre de usuario el guard depende solo
de un header.

**De dónde la obtiene un wallet.** `GET /v1/public-key?env=dev|prod` responde
`{ env, apiKey }` sin key y sin secreto del gateway (`@Public()`), a partir de
`PUBLIC_API_KEY_DEV` / `PUBLIC_API_KEY_PROD`; un entorno sin key responde
`503 misconfigured`. Rotar la key es cambiar esas variables — cada wallet toma la
nueva dentro de los 5 minutos de caché. La ruta de APISIX para este path NO debe
ejecutar `key-auth` (quien llama todavía no tiene key): sírvela desde la ruta sin
key, como `/v1/wallet/auth/oauth/callback/*`.

## Ninguna solicitud depende de la plataforma para desarrolladores

La plataforma para desarrolladores crea API keys para desarrolladores y muestra
datos. Nada de lo que hace un cliente pasa por ella: el wallet y cada integración
hablan con APISIX, y APISIX con este servicio. Antes no era así, y la plataforma —
la pieza que más se cae — se llevaba consigo cada inicio de sesión:

| Antes pasaba por la plataforma | Ahora |
| --- | --- |
| Enviar el código de inicio de sesión del wallet | Lo envía este servicio (`MAIL_FROM` + `MAIL_SMTP_*`) |
| Emitir las API keys de una cuenta de wallet al terminar el inicio de sesión | Las emite este servicio en APISIX (`APISIX_ADMIN_URL`, `APISIX_ADMIN_KEY`) |
| El código por email de un servidor de recuperación | Cada servidor de recuperación envía el suyo (`RECOVERY_EMAIL_CODES=true` + su propio `MAIL_*`) |
| La key pública compartida (`/api/public-key`) | `GET /v1/public-key` |
| El catálogo de activos y la telemetría anónima (`/api/assets`, `/api/telemetry`) | El wallet llama a `GET /v1/assets` y `POST /v1/activity/events` con la key pública |

Lo que la plataforma sigue haciendo es suyo: las keys de los desarrolladores, el
panel, y `/v1/admin`, al que ella llama — nunca al revés. Si está caída, nadie puede
crear una key de desarrollador ni abrir el panel; los wallets inician sesión, pagan
y hacen swaps como siempre.

**Keys de wallet.** Un inicio de sesión terminado recibe una key `dev` y una `prod`
bajo el consumidor `cosmos_wallet_<accountId>`, con los scopes, labels y el
forwarder de consumidor que antes generaba la plataforma (plan `community`, comisión
de swap `WALLET_KEY_SWAP_FEE_BPS`, 65 bps por defecto). Cada arranque vuelve a generar los consumidores de wallet que
todavía llevan otra tarifa, así que un cambio de `WALLET_KEY_SWAP_FEE_BPS` llega a
todas las cuentas de inmediato y no recién en su próximo inicio de sesión. Un segundo inicio de sesión
devuelve las keys que la cuenta ya tiene en lugar de emitir otro par.
`organizationId` en la respuesta es el id de la cuenta.

**La admin key es el costo de seguridad.** APISIX no tiene un permiso más acotado que
su admin key, que puede reescribir todas las rutas. El cliente de aquí solo escribe
consumidores bajo `cosmos_wallet_` y rechaza cualquier otro nombre antes de armar la
solicitud, pero esa es una promesa de este código, no de APISIX: trata
`APISIX_ADMIN_KEY` como `APISIX_GATEWAY_SECRET`, da a los pods de este servicio
acceso de red a la admin API y a nada más de ella, y nunca la definas en un servidor
de recuperación (el arranque lo rechaza).

**Las cuentas que la plataforma aprovisionó antes de este cambio** siguen funcionando
con las keys que tienen. En su próximo inicio de sesión reciben keys nuevas bajo
`cosmos_wallet_<accountId>`, un consumidor nuevo, así que el historial registrado bajo
el consumidor anterior (`cosmos_<platformUserId>`) no es visible con la key nueva.

## Swaps nativos de Stellar (path payments)

Stellar no tiene una operación de "swap" dedicada. El intercambio de activos se
realiza con un **`PathPaymentStrictSend`**, que Horizon enruta automáticamente a
través de la mejor combinación disponible de los **libros de órdenes del DEX de
Stellar** y los **pools de liquidez AMM**. Cosmos Pay lo envuelve en un flujo de swap
que, igual que las intenciones de pago, es **completamente no custodial** — los fondos
nunca pasan por el servicio. Este solo:

1. **Cotiza**, consultando la búsqueda de caminos strict-send de Horizon.
2. **Construye** la transacción sin firmar (un pago opcional de la comisión de la
   plataforma + el path payment) y devuelve su `xdr` + URI SEP-7 `tx` + QR.
3. **Retransmite** la transacción que el cliente firma en su propia wallet.

```
quote → build XDR → customer signs in wallet → POST /submit → Stellar executes
```

La red la determina el tipo de API key (prod → public, dev → testnet), igual que en
las intenciones de pago, y cada swap se **persiste** (tabla `swap`) y queda limitado
al consumidor que llama (`PENDING → SUBMITTED → SUCCEEDED/FAILED`).

**Comisión (por organización, aplicada del lado del servidor).** La comisión es **la
tarifa del plan de la organización que llama**, inyectada por el gateway como un
header de confianza (`X-Plan-Swap-Fee-Bps`) que la plataforma para desarrolladores
deriva del plan de la organización. **Nunca es un parámetro de la solicitud**, y
APISIX sobrescribe cualquier copia enviada por el cliente, por lo que la tarifa no
puede evadirse ni reducirse. La comisión se toma del **activo de origen** y se paga a
la wallet de la plataforma (`STELLAR_SWAP_FEE_WALLET`) como una primera operación de
pago; el **resto** se enruta a través del swap. Cuando el origen ES esa wallet (el operador haciendo swap de sus propios fondos), no se cobra comisión: los swaps en Solana y Monad y los retiros de liquidez la omiten igual, y una cotización, que no nombra el origen, sigue mostrando la tarifa del plan. Si corresponde una comisión de plan
pero no hay una wallet de la plataforma configurada, la creación del swap falla con
`503` (error de configuración del operador). `STELLAR_SWAP_FEE_BPS` es solo un
fallback para desarrollo local sin el gateway (y queda desactivado cuando no hay una
wallet definida).

**Slippage.** La estimación de la cotización, reducida en `slippageBps` (por defecto
`STELLAR_SWAP_SLIPPAGE_BPS`, con tope en `STELLAR_SWAP_MAX_SLIPPAGE_BPS`), se
convierte en el `destMin` on-chain del path payment — de modo que el swap **se
revierte** en lugar de entregar menos de lo que quien llama aceptó recibir.

**Trustline.** Un activo de destino no nativo necesita una trustline en la cuenta
que lo recibe, y solo esa cuenta puede firmar el `changeTrust` que la agrega.
Cuando quien recibe es `source` (un self-swap, el caso por defecto) y todavía no
confía en el activo, la construcción pone ese `changeTrust` primero, antes del pago
de la comisión y del path payment, así que una sola firma agrega la trustline y hace
el swap; el `trustline` de la respuesta nombra el activo (`null` cuando no se agrega
nada), para que una wallet lo avise antes de que su usuario firme. Una trustline
inmoviliza otra reserva base de 0.5 XLM: si `source` no pudiera mantener su nuevo
saldo mínimo después de los XLM que envía el swap y de la comisión de red (contando
patrocinios y ofertas abiertas como los cuenta la red), la construcción responde
`400 insufficient_balance` en lugar de devolver un sobre que la red rechazaría.
Cualquier otro `destination` no firma nada aquí, así que si no confía en el activo
se rechaza con `400 trustline_missing`, que dice que solo esa cuenta puede
agregarla. (XLM no necesita trustline.)

**`POST /v1/swaps/quote`** — solo precio, no se persiste nada (`swaps:read`).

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

**`POST /v1/swaps`** — construye la transacción firmable (`swaps:write`). Recibe los
mismos campos más `source` (la cuenta que paga y firma); `destination` toma por
defecto el valor de `source` (un self-swap) y un `memo` opcional (MEMO_ID) se replica
on-chain.

**Idempotencia** opcional: enviar un header `Idempotency-Key` (preferido) o
`idempotencyKey` en el cuerpo. Un reintento con la misma key **y la misma solicitud**
— red, origen, destino, ambos activos, monto, slippage y memo — devuelve el swap
**existente** (`id` + `txHash`) en lugar de construir otra transacción. La misma key
con una solicitud diferente es `409 idempotency_conflict`, y el error no dice nada
sobre el swap almacenado. Los depósitos y retiros de liquidez siguen la misma regla,
comparando además el tipo de operación. Sin key, la restricción única
`(network, txHash)` igualmente rechaza una reconstrucción idéntica byte a byte con
**409** (colisión de secuencia / XDR). Cuando `STELLAR_SWAP_SINGLE_INFLIGHT=true`, un segundo swap
`PENDING` no expirado para el mismo `(consumer, source, network)` también devuelve
**409** indicando el id existente (por defecto **desactivado** — los swaps
concurrentes distintos desde una misma cuenta siguen estando permitidos). Solo
retiene ese guard un swap que **podría estar ya on-chain**: una fila cuyo número de
secuencia la cuenta todavía no usó no puede haberse liquidado, y el swap que se está
construyendo toma ese mismo número, así que como mucho uno de los dos podrá hacerlo.
Cualquiera puede indicar cualquier `source`, así que sin esa comprobación un solo swap
de polvo congelaba los swaps de la cuenta de un tercero durante toda una ventana de
expiración — y con la key pública compartida, tanto tiempo como el atacante lo
repitiera.

```jsonc
// response → { id, status: "PENDING", network, sendAmount, feeAmount, swapAmount,
//              destEstimated, destMin, path, trustline, xdr, uri: "web+stellar:tx?xdr=…", qr, txHash, … }
```

**Cotizar y construir también tienen límite**, por consumidor y dirección del
cliente: **60 cotizaciones por minuto** y **20 construcciones por minuto**, en buckets
separados del de submit. Una cotización no persiste nada y aun así cuesta una búsqueda
de ruta strict-send, la llamada más cara que este servicio le hace a Horizon — y ese
presupuesto por IP lo comparten swaps, liquidity pools e intenciones de pago por
igual, así que un precio consultado en bucle degradaba los tres a la vez para todos
los llamadores anónimos.

**`POST /v1/swaps/:id/submit`** — retransmite el envelope firmado (`swaps:write`).

```jsonc
// request
{ "signedXdr": "AAAAAgAAA…(signed base64 XDR)…" }
// response
{ "submitted": true, "status": "SUCCEEDED", "txHash": "…", "swap": { … } }
// on a network rejection → { "submitted": false, "status": "FAILED", "reason": "…", "resultCodes": ["op_under_dest_min"], "swap": { … } }
// rejected, outcome not on the ledger yet → { "submitted": false, "status": "SUBMITTED", "reason": "…", "resultCodes": ["tx_bad_seq"], "swap": { … } }
```

Antes de transmitirla, el servicio verifica que el hash de la transacción firmada
coincida con el de la que construyó, por lo que nunca retransmite una transacción
arbitraria. Un swap dispara los eventos de
webhook `SWAP_CREATED` / `SWAP_SUBMITTED` / `SWAP_SUCCEEDED` / `SWAP_FAILED` a través
del mismo dispatcher.

**El submit es estricto sobre lo que retransmite.** No se responde nada sobre el
swap — ni siquiera su estado — hasta que `signedXdr` se puede parsear, su hash
coincide con el `txHash` del swap y lleva al menos una firma, por lo que el `xdr`
sin firmar de la respuesta de creación es `400 validation_failed`. Un swap cuyo
envelope superó sus límites de tiempo (`STELLAR_TX_TIMEOUT`, 300 s por defecto) es
`400 invalid_state_transition` y no se transmite; si llegó a la red a tiempo, el
observador igual lo liquida. Tras un rechazo de la red, el mismo envelope puede
reenviarse como máximo **3** veces, y luego hay que construir un swap nuevo — un
reintento después de `503 provider_unavailable` no cuenta. La ruta permite **20
llamadas por minuto** por consumidor y dirección del cliente (`429 rate_limited`);
bajo la key pública compartida, cada wallet anónima es un solo consumidor, así que
las wallets detrás de un mismo NAT comparten ese cupo.
`POST /v1/liquidity-pools/operations/:id/submit` sigue las mismas reglas, con su
propio cupo, y `POST /v1/liquidity-pools/deposit` · `/withdraw` comparten un
presupuesto de **20 construcciones por minuto** — las dos direcciones de un mismo
flujo, así que buckets separados solo dejarían que un bucle las alternara y se llevara
ambos.

### Swaps en Solana y Monad (Jupiter, Kuru Flow)

`/v1/swaps` acepta un `chain` opcional. Sin él — o con `stellar` — cada
solicitud se responde exactamente como antes. `solana` pasa por
[Jupiter](https://jup.ag) y `monad` por [Kuru Flow](https://kuru.io):
agregadores que recorren todas las fuentes de liquidez de su red, así que un
swap obtiene la mejor tasa de esa red en lugar del precio de un solo pool. El
flujo es el de Stellar, no custodio de punta a punta:

```
POST /v1/swaps/quote {chain} → POST /v1/swaps {chain, source} → wallet signs `transaction`
  → POST /v1/swaps/{id}/submit {signedTransaction | txHash} → observer → SUCCEEDED / FAILED
```

- **Activos:** el ticker nativo (`SOL`, `MON`), `native`, o la dirección del
  mint SPL / ERC-20. Los emisores, `memo` y un `destination` distinto son solo de
  Stellar y se rechazan en las otras redes: la salida va a `source`.
- **`transaction`** es lo que firma la billetera. Solana: una
  VersionedTransaction sin firmar (base64), válida cerca de un minuto, hasta que
  vence su blockhash. Monad: `{ to, data, value, chainId }`, firmado como
  transacción EIP-1559, válido dos minutos. Vender un ERC-20 en Monad con un
  allowance insuficiente también devuelve `approval`: la llamada `approve` exacta
  que hay que enviar y confirmar antes.
- **Submit** comprueba que la transacción firmada sea la construida — los mismos
  bytes de mensaje en Solana, la misma llamada en Monad — y firmada por `source`,
  y la transmite por el RPC propio de este servicio. Si un nodo la rechaza es
  `400 transaction_rejected` y el swap queda `PENDING`; solo el veredicto de la
  propia red, que lee el observador, lo pasa a `SUCCEEDED` o `FAILED`. Los swaps
  sin enviar o que no aparecen pasan a `EXPIRED`. Los webhooks son los mismos
  eventos `SWAP_*`.
- **`txHash` (solo Monad)** es para una wallet que envía la transacción ella
  misma y devuelve solo su hash (el `eth_sendTransaction` de una wallet EVM de
  navegador): submit recibe el hash en lugar de `signedTransaction`, lee esa
  transacción del RPC de Monad propio de este servicio, comprueba que sea la
  misma llamada (`to`, `input`, `value`, cadena 143) enviada desde `source` y la
  registra como `SUBMITTED` sin transmitir nada. Si el nodo todavía no la tiene
  es `400 transaction_not_found`: no se registra nada, reintentá en unos
  segundos. El mismo hash otra vez responde el swap tal como está; un hash
  registrado en otro swap se rechaza. La ventana de dos minutos no aplica: la
  transacción ya está en la red. La `approval` la envía la wallet antes y nunca
  se envía aquí. Solana sigue con `signedTransaction`, porque sus wallets firman
  sin enviar.
- **Comisión:** la tarifa del plan, igual que en Stellar, pero el agregador la
  toma de la **salida**. Jupiter paga su `platformFeeBps` en la cuenta de tokens
  de `SOLANA_SWAP_FEE_WALLET` para el mint de salida, que debe existir — si falta
  se responde `503 misconfigured` indicando la cuenta a crear. Kuru Flow paga su
  `referrerFeeBps` a `MONAD_SWAP_FEE_WALLET`.
- **Solo mainnet**; una clave `dev` es `400 network_unsupported`.
  `GET /v1/swaps?chain=solana` lista esa red; los ids son únicos entre redes, así
  que `GET /v1/swaps/{id}` y submit encuentran cualquier swap.
- **Claves.** Kuru Flow sin `KURU_API_KEY` emite un token por dirección limitado
  a una solicitud por segundo — suficiente para probarlo, no para producción. El
  nivel sin clave de Jupiter es el predeterminado; con `JUPITER_API_KEY`, apunta
  `JUPITER_BASE_URL` a `https://api.jup.ag/swap/v1`.

Arc no tiene ruta de swaps: la validación rechaza `chain: arc` (`400 validation_failed`), y la ruta entre redes tampoco llega a Arc.

## Swaps entre redes (NEAR Intents)

Los swaps **entre redes** los liquida
[NEAR Intents](https://intents.near.org/) a través de su API 1Click, entre dos redes
cualesquiera de las que lista y este servicio puede validar, 35 hoy: Stellar, Solana
y Monad; las redes EVM (Ethereum, Base, Arbitrum, Optimism, BNB Chain, Polygon,
Avalanche, Gnosis, Berachain, Scroll, X Layer, Abstract, Plasma, Robinhood Chain,
Hyperliquid); las monedas UTXO (Bitcoin, Litecoin, Dogecoin, Bitcoin Cash, Dash,
Zcash); y XRP Ledger, Tron, TON, NEAR, Sui, Aptos, Movement, Starknet, Cardano, Aleo
y Fogo. Igual que los swaps de Stellar de arriba, son **no custodios**: quien paga
envía la entrada a una dirección de depósito que 1Click deriva para esa única
cotización, y los solvers de NEAR Intents pagan la salida al destinatario en la red
de destino, o reembolsan a quien pagó. Ninguna de las dos patas pasa por Cosmos Pay.

Una red se nombra por su id: `stellar`, `solana` y `monad`, como en el resto de este
servicio, y el código propio de 1Click para las demás (`eth`, `base`, `btc`, `near`,
...; el registro es `src/cross-chain-swaps/cross-chain-networks.ts`).
`GET /v1/cross-chain-swaps/assets` lista cada token con su `chain`, un `chainName`
para mostrar y `priceUsd`, el precio de referencia de NEAR Intents: solo indicativo,
para mostrar una estimación antes de cotizar, porque cada importe sigue saliendo de
una cotización. 1Click también lista `qtc` y `adi`; no se ofrecen, porque sus
formatos de dirección no pudieron confirmarse, y una dirección de reembolso que este
servicio no puede validar es un reembolso que no puede prometer.

```
quote → create (deposit address + wallet link + QR) → payer sends the deposit
      → POST /deposit (optional) → observer polls 1Click → SUCCEEDED / REFUNDED / FAILED + webhook
```

**Qué swap va por dónde.**

| Par | Lo liquida | Por qué |
| --- | --- | --- |
| Stellar → Stellar | `/v1/swaps` (DEX de Stellar) | El protocolo hace el swap de forma nativa; `/v1/cross-chain-swaps` responde `400` y remite allí |
| Dos redes distintas cualesquiera | NEAR Intents | Hace falta un puente, y NEAR Intents es ese puente |
| Solana → Solana, Monad → Monad | `/v1/swaps` con `chain` (Jupiter, Kuru Flow) | Cada agregador recorre todas las fuentes de liquidez de su red para la mejor tasa; `/v1/cross-chain-swaps` responde `400` y remite allí |
| Dentro de cualquier otra red (`eth` → `eth`, ...) | NEAR Intents | Este servicio no tiene allí un venue propio |

Lo que este servicio hace por sí mismo, en cada red: resuelve los activos contra la
lista de tokens de 1Click (`GET /v1/cross-chain-swaps/assets`), valida cada dirección
contra su propia red (`recipient` en la de destino, `refundTo` en la de origen),
construye la solicitud de depósito como enlace de billetera donde la red tiene un
estándar (SEP-7 `pay`, Solana Pay, EIP-681 con el id de cadena verificado, los
enlaces estilo BIP-21 `bitcoin:`, `litecoin:`, `dogecoin:`, `bitcoincash:`, `dash:` y
`zcash:`, `ton://transfer` y CIP-13 `web+cardano:`), comprueba en Horizon que un
destinatario de Stellar confía en el activo que va a recibir, y refleja el estado en
su propia tabla.

**Algunos depósitos no tienen enlace.** XRP Ledger, Tron, NEAR, Sui, Aptos, Movement,
Starknet, Aleo, Fogo, Robinhood Chain e Hyperliquid no tienen un estándar de enlace de
billetera que este servicio construya, y los enlaces de TON y Cardano solo llevan la
moneda nativa. Ahí `depositUri` es `null`: quien paga envía `amountIn` a
`depositAddress` desde cualquier billetera de esa red, y `qr` codifica la dirección.
Fuera de Stellar este servicio pide a 1Click una dirección propia del swap
(`depositMode: SIMPLE`), sin memo; si 1Click alguna vez emite uno igualmente, se
guarda y se devuelve en `depositMemo`, hay que adjuntarlo, y no se construye ningún
enlace que lo perdería.

**Comisión.** La tarifa del plan de la organización — el mismo
`X-Plan-Swap-Fee-Bps` de confianza que en los swaps de Stellar, nunca un parámetro de
la solicitud — se envía a 1Click como una entrada de `appFees` pagada a
`NEAR_INTENTS_FEE_RECIPIENT`, una cuenta de NEAR. NEAR Intents la descuenta de la
entrada, la salida cotizada ya viene neta de ella, y se acumula en esa cuenta dentro
de NEAR Intents, desde donde el operador la retira. Un plan con tarifa y sin
destinatario configurado responde `503 misconfigured` en lugar de hacer el swap gratis.

**Configura `NEAR_INTENTS_API_KEY`.** 1Click funciona sin clave de socio, pero no al
mismo precio: sin ella (comprobado el 2026-09-30) cada cotización lleva una comisión
propia de 1Click del 0,2 %, y la mitad de la comisión pedida en `appFees` va a 1Click
en lugar de a `NEAR_INTENTS_FEE_RECIPIENT`.

**Solo mainnet.** NEAR Intents no tiene red de pruebas. Una clave `dev` puede listar
activos y cotizar — el precio es el de mainnet de todos modos —, pero
`POST /v1/cross-chain-swaps` responde `400 network_unsupported`: una dirección de
depósito tomaría dinero real.

**Los depósitos en Stellar llevan memo.** 1Click recibe todos los depósitos de
Stellar en una sola cuenta y los distingue por el memo, así que `depositMemo` es
obligatorio ahí y el enlace SEP-7 lo adjunta como **`MEMO_TEXT`** — el tipo que llevan
los depósitos a esa cuenta. Un depósito sin él, o con un `MEMO_ID`, no se acredita al
swap.

**Estados.** `AWAITING_DEPOSIT` → `DEPOSIT_DETECTED` / `INCOMPLETE_DEPOSIT` →
`PROCESSING` → `SUCCEEDED`, `REFUNDED` o `FAILED`, que son finales. La palabra propia
de 1Click se guarda en `providerStatus`. Un swap que sigue esperando cuando vence su
plazo (`CROSS_CHAIN_SWAP_DEADLINE_SECONDS`, 30 minutos por defecto) pasa a `EXPIRED`;
un depósito que llega después lo reembolsa NEAR Intents, así que un swap `EXPIRED` se
sigue consultando durante un día y lo acompaña hasta `REFUNDED`. El observador corre
junto con el observador de liquidación (`OBSERVER_ENABLED`, `OBSERVER_INTERVAL_MS`);
ninguna billetera tiene que volver para que un swap se liquide. Cada cambio emite
`CROSS_CHAIN_SWAP_UPDATED`, `_EXPIRED`, `_SUCCEEDED`, `_REFUNDED` o `_FAILED`; los tres
últimos son durables y deduplicados como los de las payment intents.

**Guarda `quoteSignature`.** Es la firma de 1Click sobre la cotización y su dirección
de depósito — lo que resuelve una disputa con NEAR Intents. La cotización firmada
completa también se guarda del lado del servidor.

**Límites.** Quote: 60 llamadas por minuto; create y deposit: 20 cada una, por
consumidor y dirección de cliente (`429 rate_limited`).

### Rutas de swaps entre redes

| Ruta | Scope | Propósito |
| --- | --- | --- |
| `GET /v1/cross-chain-swaps/assets` | `swaps:read` | Los tokens que NEAR Intents puede intercambiar en cada red que alcanza este servicio, con un precio indicativo en USD. Solo los operables: un token que marca como deprecated, o que lista sin precio (no cotiza ninguno de esos), queda afuera, y uno deprecated se rechaza como `asset_unsupported` |
| `POST /v1/cross-chain-swaps/quote` | `swaps:read` | Una cotización en seco: salida, mínimo, comisión; no persiste nada |
| `POST /v1/cross-chain-swaps` | `swaps:write` | Una cotización en vivo: dirección de depósito, memo, enlace de billetera y QR; admite `Idempotency-Key` |
| `GET /v1/cross-chain-swaps` | `swaps:read` | Los swaps entre redes del consumidor |
| `GET /v1/cross-chain-swaps/{id}` | `swaps:read` | Un swap, tal como lo vio el observador por última vez (la key pública compartida también, con el `X-Record-Token` del swap) |
| `POST /v1/cross-chain-swaps/{id}/deposit` | `swaps:write` | Informar la transacción de depósito para que NEAR Intents empiece sin esperar a su indexador |
## Comisión del comercio (tu propia comisión en cada operación)

Una organización que revende estos rieles a otras empresas a través de esta API puede
cobrar a sus propios clientes una comisión en cada operación, pagada on-chain a una
wallet que ella indica. Es aparte de la comisión del plan que cobra Cosmos Pay, que no
cambia.

```json
"merchantFee": { "bps": 150, "fixed": "0.25", "wallet": "G...", "paidBy": "recipient" }
```

- **`bps` y `fixed`:** la comisión es `amount × bps / 10.000`, redondeada hacia abajo,
  más `fixed` (en el activo de la operación, con a lo sumo sus decimales). `bps` llega
  hasta 1.000 (10 %); al menos uno de los dos debe ser mayor que cero. Una comisión que
  sobre el monto redondea a nada se rechaza (`400 invalid_amount`).
- **`paidBy`:** `recipient` (por defecto) descuenta la comisión de `amount`; `payer` la
  suma encima, así el pagador envía `amount` más la comisión.
- **`wallet`:** dónde se paga la comisión, en la cadena por la que viaja.
- **Qué guarda la fila:** `merchantFee` (`bps`, `fixed`, el `amount` cobrado, `asset`,
  `wallet`, `paidBy`) en cada lectura y webhook, null si no hay. Un reintento con el mismo
  `Idempotency-Key` debe nombrar la misma comisión, o es `409 idempotency_conflict`, como
  lo es otro destino.

| Operación | Cómo se paga la comisión |
| --- | --- |
| Swaps en Stellar (`POST /v1/swaps`) | Con su propio `payment` en el activo de origen, en la transacción del swap, después de la comisión del plan. `wallet` es una cuenta de Stellar que tiene la trustline del activo de origen (si no, se rechaza antes de construir nada) |
| Enlaces de pago en Stellar (`POST /v1/payment-intents/tx` y `/pay`) | Un segundo `payment` en el mismo envelope, a `wallet`, después del del comercio. El envelope de un intent `tx` lleva los dos. Un enlace `pay` no puede (SEP-7 `pay` paga a una sola cuenta) y necesita un `amount`: su `uri` es el checkout alojado (`PAYMENT_LINK_CHECKOUT_URL/<id>`), el enlace público dice `payerAccountRequired: true` y `POST /v1/payment-links/{id}/transaction` arma el envelope del pagador a partir de su cuenta. El intent solo se liquida con una transacción que paga los dos tramos con su memo |
| Swaps entre cadenas (`POST /v1/cross-chain-swaps`) | Una segunda app fee de NEAR Intents. `wallet` es un id de cuenta de NEAR, acreditada dentro de NEAR Intents. Las app fees son puntos básicos enteros del depósito, así que la comisión se convierte en los puntos básicos que representa, redondeados hacia abajo; una comisión menor a un punto básico se rechaza. Con `payer`, la comisión del plan también es una parte del depósito mayor |
| Enlaces de pago en Solana (`POST /v1/payment-intents/pay`, `chain: solana`) | Un transfer request de Solana Pay nombra un solo destinatario, así que ese enlace (con `amount`) es un **transaction request** de Solana Pay: `uri` es `solana:<PAYMENT_LINK_API_URL>/v1/payment-links/{id}/solana-pay`, y la wallet le envía por POST la cuenta del pagador para obtener la transacción: el memo, la transferencia al comercio con la referencia del enlace y la de la comisión (las cuentas de token se crean si faltan, a cargo del pagador). Una comisión en SOL va a una cuenta que ya existe. El observer la encuentra por la referencia y solo liquida con los dos tramos |
| Enlaces de pago en Monad (`POST /v1/payment-intents/pay`, `chain: monad`) | Solo con direcciones de depósito (`MONAD_RELAYER_PRIVATE_KEY`; sin ellas `merchant_fee_unsupported`) y con `amount`: la dirección es un `contracts/PaymentSplitForwarder.sol` (la wallet y el monto de la comisión son dos argumentos más del constructor, así que la dirección se compromete con ellos), cuyo constructor paga al relayer su fee, después la comisión del comercio y después al comercio. El enlace pide el depósito: el monto, más la comisión cuando la paga el pagador |
| Enlaces de pago en Arc (`POST /v1/payment-intents/pay`, `chain: arc`) | Como en Monad: solo con direcciones de depósito (`ARC_RELAYER_PRIVATE_KEY`; sin ellas no hay ningún enlace en Arc: `network_unsupported`) y un `amount`, a través de `contracts/PaymentSplitForwarder.sol`, en el activo del enlace (USDC por su interfaz ERC-20, EURC u otro ERC-20) |
| Swaps en Solana (`POST /v1/swaps`, `chain: solana`) | Jupiter paga una sola comisión de integrador por swap y la usa la comisión del plan, así que la transferencia de la comisión (desde la cuenta de origen, en el activo de origen: una transferencia del System Program para SOL, si no un TransferChecked después de crear la cuenta de token de la wallet) se agrega a la propia transacción v0 de Jupiter: se reusan las cuentas que cargan sus tablas de direcciones, se reescriben todos los índices, se sube su límite de cómputo y la ruta se pide con a lo sumo 40 cuentas para que siga entrando en un paquete. Una comisión en SOL va a una cuenta que ya existe |
| Pagos privados (`POST /v1/zk-payments`) | Una tercera transferencia confidencial, en XLM, del pagador a `wallet`, así la comisión queda tan privada como el pago. `wallet` debe tener una cuenta confidencial en el token de Cosmos Pay bajo el auditor 0 (si no, `400 recipient_not_registered`) y no ser ni el destinatario ni la cuenta de comisiones. La comisión del 0,18 % sigue siendo una parte de `amount`, y el `amount` de la fila es lo que el pagador paga en total. El confirm recibe el tercer hash como `merchantFeeTxHash` y verifica esa transferencia como las otras dos |
| Liquidez (`POST /v1/liquidity-pools/deposit` y `/withdraw`) | Un depósito o un retiro mueve dos activos, así que la comisión es `bps` de CADA uno (redondeado hacia abajo), pagada a `wallet` con un pago por activo en la misma transacción, después del depósito, o después del retiro y su comisión del plan; `fixed` se rechaza (`400 validation_failed`). En un depósito, `recipient` la descuenta de los montos (entra menos al pool) y `payer` la suma por encima. En un retiro sale de lo que el retiro paga, como parte de sus mínimos garantizados, diga lo que diga `paidBy`. `wallet` debe existir y tener trustline de ambos activos. El `amount` / `asset` del registro son la pata del activo A, y `amountB` / `assetB` la del activo B |
| Swaps en Monad (`POST /v1/swaps`, `chain: monad`) | Kuru Flow paga una sola comisión de referido por swap y la usa la comisión del plan, así que un swap con comisión del comercio pasa por `contracts/MerchantFeeSwapRouter.sol`, que el operador despliega una vez para el router de Kuru y nombra en `KURU_MERCHANT_FEE_ROUTER`: Kuru cotiza para el router, la wallet le envía (MON) o le aprueba (ERC-20) la entrada más la comisión, y en esa única transacción el router paga la comisión, ejecuta el calldata de Kuru, reenvía la salida y devuelve lo que Kuru no usó, y revierte por debajo del mínimo de Kuru. El código desplegado se compara con el artefacto antes de darle la dirección a una wallet. Sin la variable, `400 merchant_fee_unsupported` |
| Transferencias USDT0 (`POST /v1/usdt0/transfers`) | Una transacción de Soroban lleva una sola operación, así que la operación de esa transferencia es `contracts/soroban/usdt0-fee-wrapper` (`USDT0_FEE_WRAPPER`) en lugar del OFT: bajo la única autorización del titular transfiere la comisión en USDT0 a `wallet` (que debe tener trustline de USDT0), luego llama al `send` del OFT con los mismos argumentos y devuelve su recibo. `recipient` descuenta la comisión de `amount` (se envía menos), `payer` la suma por encima. El wasm desplegado y el OFT y el token a los que está ligado se verifican antes de darle la transacción al titular. Sin la variable, `400 merchant_fee_unsupported` |

Todas las operaciones de arriba aceptan el campo. Donde este despliegue no configuró el
contrato que una operación necesita (`KURU_MERCHANT_FEE_ROUTER`,
`USDT0_FEE_WRAPPER`), responde `400 merchant_fee_unsupported`.

## USDT0 desde Stellar (LayerZero)

[USDT0](https://docs.usdt0.to) es el USDT omnichain de Tether. En Stellar es el
activo clásico `USDT0:GATISXX6BZ6NC7IKQBY37CJD4SOZL3CYZJWXEDG6JVIY4WBS6KXJHN6Q` detrás
del contrato OFT de LayerZero (`CBOWOLFSDM5PZXNFIVDMP5NZ7U2GSIHED6H6R446QOHF266XINKUMMF6`),
y el OFT existe para enviarlo a otras redes: `send` quema el USDT0 en Stellar y
LayerZero lo entrega. En Ethereum llega como **USDT nativo** (allí la contraparte es
el adaptador OFT de Tether, que desbloquea USDT real); en las otras 20 rutas llega
como USDT0. Toda ruta pide un destinatario EVM. `/v1/usdt0` lo envía **desde
Stellar**: el titular firma una transacción de Soroban (con Freighter, o a través del
enlace SEP-7), y este servicio es no custodio, como en los swaps. Cotiza el OFT por
simulación, construye la transacción, comprueba que la copia firmada sea esa
transacción, la retransmite y sigue el mensaje en LayerZero Scan.

```
routes → quote → create (unsigned XDR + SEP-7 link) → the holder signs
       → POST /submit (or the wallet broadcasts it) → GET /{id} → SUBMITTED → DELIVERED / FAILED
```

**Solo mainnet.** USDT0 no existe en la testnet de Stellar. Una clave `dev` lee
`GET /v1/usdt0/routes` como `available: false`, sin rutas, y recibe
`400 network_unsupported` en la cotización, la construcción y el submit.

**Dos comisiones, ambas en XLM, ambas a cargo del titular.** La comisión de
mensajería de LayerZero (`nativeFee`: unos 3.5 XLM hacia Ethereum y de 0.13 a 0.5 XLM
hacia las demás el 2026-10-25; sigue los feeds de precios de LayerZero) y la comisión
de red de Stellar (`networkFee`: unos 1.45 XLM de recursos de Soroban, de los que la
red reembolsa una parte). La transacción le ofrece a LayerZero `nativeFeeLimit`, la
cotización más un 20 %: llega al ledger minutos después de construirse, y una oferta
por debajo de la comisión de ese momento falla on-chain y aun así cuesta la comisión
de red. El endpoint cobra la comisión real y le devuelve el resto al titular en la
misma transacción (comprobado por simulación en mainnet), así que el margen no cuesta
nada, pero la cuenta tiene que tenerlo.

**Polvo.** El activo tiene 7 decimales y el OFT transporta 6, así que el séptimo
decimal de `amount` no puede viajar. Es `dust`, y se queda en la cuenta: `amountSent`
es lo que toma el OFT. Menos de 0.000001 USDT0 es todo polvo y se rechaza con
`400 invalid_amount`. `amountReceived` es además el piso on-chain: la transacción
falla antes que entregar menos.

**Rechazos antes de construir nada** (`400`): una cuenta de origen que no existe
(`validation_failed`), que no confía en USDT0 (`trustline_missing`), que tiene menos
USDT0 del que toma la transferencia, o que tiene muy poco XLM para cubrir a la vez su
saldo mínimo, sus ofertas abiertas, el límite de comisión y la comisión de red
(`insufficient_balance`, que indica cuántos XLM agregar); un destinatario que no es
una dirección EVM o que trae un checksum EIP-55 incorrecto (`validation_failed`); un
monto fuera de los límites del OFT (`invalid_amount`). Lo que rechaza el propio OFT
es `400 provider_error`, con su error de contrato.

**Estados.** `PENDING` (construida) → `SUBMITTED` (en el ledger de Stellar; LayerZero
la está entregando, y `guid` es el id de su mensaje) → `DELIVERED` (con
`destinationTxHash`) o `FAILED` (con `failureReason`). `EXPIRED` significa que la
transacción nunca llegó al ledger antes de `expiresAt` (`STELLAR_TX_TIMEOUT`). No hay
observador en segundo plano: `GET /v1/usdt0/transfers/{id}` actualiza una
transferencia `PENDING` o `SUBMITTED` desde el ledger de Stellar (una wallet puede
transmitir el enlace SEP-7 por su cuenta y nunca llamar a submit) y desde la API
pública de LayerZero Scan (`scan.layerzero-api.com`, primero por guid), como mucho
una vez cada 15 segundos por transferencia, y responde desde la fila cuando alguno de
los dos no está disponible. `scanStatus` es la palabra propia de Scan:
`PAYLOAD_STORED` y `BLOCKED` se quedan en `SUBMITTED`, porque cualquiera puede
destrabarlos en la red de destino. La entrega tarda unos 27 minutos en cada ruta (las
45 transferencias desde Stellar que Scan listó el 2026-10-25 tardaron de 1612 a 1661
segundos), porque los verificadores de LayerZero esperan confirmaciones de Stellar.

**Sin QR, por lo general.** La huella en el ledger de una transacción de Soroban hace
que su XDR tenga unos 7000 caracteres, más de lo que cabe en un código QR, así que
`qr` suele ser `null`: firma con una wallet conectada o a través del enlace `uri`.

**Comisión: la tarifa del plan, a través del wrapper de comisiones.** Una transacción de
Soroban lleva una sola operación, así que la comisión pasa por el mismo contrato que la
comisión del comercio (`USDT0_FEE_WRAPPER`, más abajo): `feeBps` de `amount`, redondeado
hacia abajo, pagado en USDT0 a `STELLAR_SWAP_FEE_WALLET` (que debe tener trustline de
USDT0, si no `503 misconfigured`), y se envía el resto. Sin el wrapper configurado una
transferencia no lleva comisión (`feeBps: 0`), por decisión del responsable de producto
(2026-10-26).

**La comisión del comercio pasa por un contrato.** Con `merchantFee` (ver **Comisión del
comercio**) la operación es el `send` del wrapper (`USDT0_FEE_WRAPPER`): transfiere
la comisión en USDT0 a la wallet de la comisión y llama al `send` del OFT con los mismos
argumentos, bajo la única autorización del titular, y devuelve el recibo del OFT, así la
transferencia se sigue por el mismo guid. Se despliega una vez, sin dueño:
`USDT0_OFT=CBOWOLFSDM5PZXNFIVDMP5NZ7U2GSIHED6H6R446QOHF266XINKUMMF6 USDT0_SAC=CBSJZEIO5C7KC2SF3MKSNXXJSW5G3VTNBX4ATMKUI3B2MR4JKM4R26YF; stellar contract deploy --wasm contracts/soroban/usdt0-fee-wrapper/usdt0_fee_wrapper.wasm --network mainnet -- --oft "$USDT0_OFT" --token "$USDT0_SAC"`.

**El RPC.** Todo pasa por el RPC de Soroban de mainnet de Stellar,
`STELLAR_RPC_URL_MAINNET` (por defecto, el endpoint público de Gateway.fm, que tiene
límite de tasa: en producción configura el de un proveedor). Su passphrase se
comprueba antes de usarlo, y un nodo de otra red responde `503 misconfigured`.

**Límites.** Quote: 60 llamadas por minuto; create y submit: 20 cada una, por
consumidor y dirección de cliente (`429 rate_limited`). La key pública compartida
puede llamar a todas las rutas excepto al listado; leer o transmitir una transferencia
requiere el `publicToken` que respondió su create, enviado como `X-Record-Token`.

### Rutas de USDT0

| Ruta | Scope | Propósito |
| --- | --- | --- |
| `GET /v1/usdt0/routes` | `swaps:read` | Las redes a las que llega USDT0 desde Stellar, qué llega a cada una, el token y el OFT |
| `POST /v1/usdt0/quote` | `swaps:read` | Qué llega, el polvo, la comisión de LayerZero y el límite ofrecido, por simulación; no persiste nada |
| `POST /v1/usdt0/transfers` | `swaps:write` | La transacción `send` sin firmar (XDR y enlace SEP-7); admite `Idempotency-Key` |
| `GET /v1/usdt0/transfers` | `swaps:read` | Las transferencias del consumidor (no con la key pública compartida) |
| `GET /v1/usdt0/transfers/{id}` | `swaps:read` | Una transferencia, actualizada desde el ledger y LayerZero Scan |
| `POST /v1/usdt0/transfers/{id}/submit` | `swaps:write` | Retransmitir la transacción firmada y esperar al ledger: `SUBMITTED`, con el guid |

## USDC desde Stellar (el puente de USDC, Circle CCTP)

`/v1/cctp` envía USDC desde Stellar a **USDC nativo** en Ethereum, Arbitrum, Avalanche,
Base, Monad, Optimism, Polygon y Solana a través del Cross-Chain Transfer Protocol de
Circle (CCTP V2) y su Forwarding Service: el USDC se quema en Stellar, Circle atestigua
la quema y el relayer de Circle acuña en el destino y cobra su comisión de lo que acuña,
así que allí no se firma ni se paga nada. El titular firma una sola transacción Soroban:
el router inmutable de Creit Tech (`CBZV3HBP672BV7FF3ZILVT4CNPW3N5V2WTJ2LAGOAYW5R7L2D5SLUDFZ`)
ejecuta `exec` con el `USDC.transfer` de la comisión del plan, un `approve` de exactamente
lo quemado al TokenMessengerMinter (`CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL`)
y `deposit_for_burn_with_hook`. La autorización que registra la simulación tiene que ser
exactamente ese árbol, o no se entrega nada. No hay que registrarse en Circle ni hace
falta clave: la API de atestaciones (Iris, `CCTP_IRIS_API_URL`) es pública.

```
routes → quote → create (unsigned XDR + submitToken) → the holder signs
       → POST /transfers/submit → GET /transfers/{hash}: attesting → forwarding → complete
```

**Solo mainnet**, como USDT0: una clave `dev` lee las rutas como `available: false` y
recibe `400 network_unsupported` en todo lo demás. **Comisiones:** la comisión del plan en
USDC (como en los swaps, pagada a `STELLAR_SWAP_FEE_WALLET`, que debe confiar en USDC),
el `maxFee` de Circle sobre lo quemado (su comisión de reenvío más la del protocolo; Circle
puede cobrarlo entero, así que `amountReceived` es el peor caso) y la comisión de red de
Stellar en XLM. El USDC de Stellar tiene 7 decimales y CCTP lleva 6, así que un 7.º
decimal queda en la cuenta como `dust`. Un destinatario de Solana es una dirección de
wallet: el USDC se acuña en su cuenta de token USDC y, cuando esa cuenta todavía no existe,
el hook le pide al relayer que la abra (`recipientSetup`, que cuesta más).

**Sin estado.** Sin tabla: una transferencia se sigue por el hash de su transacción de
Stellar, desde Iris y el ledger. El envío retransmite solo una transacción que este
servicio construyó para el mismo consumidor: la creación responde `submitToken`, un HMAC
del consumidor y el hash con una clave derivada de `APISIX_GATEWAY_SECRET`, y el envío
rechaza cualquier otra. Rotar ese secreto invalida los tokens de las transacciones que
todavía no se enviaron. Iris bloquea una dirección que pasa de 35 solicitudes por
segundo, así que sus respuestas se reutilizan unos segundos.

### Rutas del puente de USDC

| Ruta | Scope | Para qué |
| --- | --- | --- |
| `GET /v1/cctp/routes` | `swaps:read` | Las redes a las que llega USDC desde Stellar, con sus dominios y tokens |
| `POST /v1/cctp/quote` | `swaps:read` | La comisión, lo quemado, el tope de comisión de Circle y lo que llega en el peor caso; no persiste nada |
| `POST /v1/cctp/transfers` | `swaps:write` | La transacción del router sin firmar y su `submitToken`; `maxFee` rechaza una comisión que subió (`quote_expired`) |
| `POST /v1/cctp/transfers/submit` | `swaps:write` | Retransmitir la transacción firmada con su `submitToken` y esperar hasta 30 segundos el ledger |
| `GET /v1/cctp/transfers/{hash}` | `swaps:read` | En qué estado está una transferencia, según la API de atestaciones de Circle y el ledger |

### Rutas encadenadas: una sola comisión

Una ruta que encadena tramos cobra la comisión del plan una sola vez, en el tramo que corre primero: un swap en Stellar a USDC y después el puente de USDC; un swap en Stellar a USDT0 y después el puente de USDT0 y el swap cross-chain que ese puente paga; o, desde USDT0 que ya está en Stellar, el swap cross-chain y después el puente de USDT0 que paga su dirección de depósito. Un tramo posterior se cotiza con `routeLeg: true` (sin comisión y sin verificar nada: una cotización no mueve nada) y se crea con `routeAfter`, que nombra el tramo que pagó. Se construye entonces sin comisión, una vez que `src/route-legs/` verificó que continúa ese tramo:

- el tramo es del propio llamador, en mainnet, y con la clave pública compartida se nombra con su token de registro (`routeAfter.recordToken`);
- un swap llegó al ledger, cobró comisión, compró el activo que envía el tramo siguiente, acreditó a la cuenta que lo firma y entregó al menos lo que este envía; un swap cross-chain sigue esperando su depósito, cobró comisión, y el puente de USDT0 paga exactamente su dirección de depósito y entrega como mucho lo que ese swap recibe;
- el tramo que pagó tiene como mucho 30 minutos (`ROUTE_LEG_WINDOW_MS`);
- cada tramo que pagó se continúa una vez por tipo de tramo (`route_leg`): un puente reconstruido desde la misma cuenta con el mismo número de secuencia reemplaza su registro, porque solo una de las dos transacciones puede llegar al ledger.
- después de un swap a USDT0, el puente USDT0 y el swap cross-chain quedan exentos juntos solo como una misma ruta: abierto el swap cross-chain, el puente tiene que pagar su dirección de depósito, y un swap cross-chain abierto después del puente paga su propia comisión.

Cualquier otra cosa es `route_leg_refused` (400, o 409 cuando otro tramo ya lo continuó), nunca un cobro en su lugar: quien llama mostró una sola comisión. Un swap cross-chain reembolsado después de que el puente de USDT0 pagó su depósito deja esa ruta sin comisión.

## Pagos privados (montos confidenciales en Stellar)

Un **pago privado** es un pago cuyo monto queda oculto on-chain. Se hace sobre la
instancia propia de Cosmos Pay del Confidential Token de OpenZeppelin
(`stellar-confidential` 0.8.0): los saldos son compromisos de Pedersen, cada
transferencia lleva una prueba UltraHonk que el token verifica on-chain, y el monto
viaja cifrado para el destinatario y para el auditor. Cosmos Pay despliega el
registro de auditores de ese token, así que tiene la clave de auditor (id 0) de cada
cuenta registrada en él y lee el monto de cada transferencia que se hace ahí. Nadie
más que observe el ledger puede leerlo.

**Por qué el código dice ZK.** Todo lo que lee una persona los llama pagos privados. Las rutas, las variables, la tabla y los códigos de error los llaman pagos ZK (`/v1/zk-payments`, `/v1/zk-checkout`, `ZK_PAYMENTS_*`, `zk_payment`, `ZK_PAYMENT_SUCCEEDED`), por las pruebas de conocimiento cero (zero-knowledge) que mantienen privado el monto.

**Por ahora, solo testnet.** El token envuelve XLM nativo. Mainnet sigue apagada
hasta que un operador despliegue allí y configure `ZK_PAYMENTS_MAINNET_*`: hasta
entonces, `GET /v1/zk-payments/config` con una key `prod` responde `enabled: false`,
y un create responde `400 network_unsupported`.

**Comisión: 0,18 % (18 bps) por pago**, `ZK_PAYMENT_FEE_BPS` en
`src/zk-payments/zk-payments.constants.ts`, la misma en todos los despliegues. En un
pago de `amount`, `feeAmount = ceil(amount_in_stroops * 1 / 10000)` stroops, al menos
uno, y `netAmount = amount - feeAmount`: el comercio recibe el neto, Cosmos Pay la
comisión, y quien paga paga `amount` en total. Un monto cuyo neto sería cero se
rechaza (`400 invalid_amount`).

```
merchant: POST /v1/zk-payments (recipient registered on the token)
payer:    GET  /v1/zk-checkout/{id}
          -> confidential transfer of netAmount to the recipient
          -> confidential transfer of feeAmount to the fee account
          POST /v1/zk-checkout/{id}/confirm { paymentTxHash, feeTxHash }
          -> both read back from the chain and decrypted with the auditor key
          -> SUCCEEDED + ZK_PAYMENT_SUCCEEDED webhook
```

**Dos prefijos.** Las rutas del comercio viven bajo `/v1/zk-payments` y llevan API
key; las de quien paga viven bajo `/v1/zk-checkout` y no llevan ninguna (`@Public()`,
presupuesto por dirección de cliente). La división es por el gateway: APISIX sirve
una lectura sin key como ruta de prefijo, lo que solo funciona cuando nada bajo ese
prefijo necesita key. La página de cuenta confidencial del comercio (registro, saldo,
retiro) tampoco tiene sesión, así que lee los contratos para los que genera sus
pruebas desde `GET /v1/zk-checkout/config?network=testnet` (o `public`): el mismo
constructor, y la misma respuesta, que el `GET /v1/zk-payments/config` autenticado.
Todo lo que contiene son datos públicos on-chain; el secreto del auditor nunca sale
del servidor.

**El destinatario tiene que estar registrado antes.** `POST /v1/zk-payments` lee la
cuenta confidencial del destinatario desde el RPC de Soroban y rechaza un
destinatario sin cuenta en el token, o uno registrado bajo otro auditor
(`400 recipient_not_registered`): una transferencia hacia él fallaría on-chain
después de que quien paga ya gastó una prueba.

**Qué verifica confirm, en este orden.** `POST /v1/zk-checkout/{id}/confirm` vuelve a
leer las dos transacciones a través del RPC de Soroban y liquida el pago solo cuando:

1. ninguno de los dos hashes liquidó otro pago privado, de ningún comercio (se comprueba
   en la base de datos antes de preguntarle nada a la cadena;
   `409 transaction_already_settled`);
2. las dos transacciones existen (`transaction_not_found`) y tuvieron éxito
   (`transaction_rejected`);
3. cada una es una única llamada a `confidential_transfer` sobre el token del pago,
   con un solo evento `transfer`;
4. las dos se cerraron mientras el pago estaba abierto: no antes de su creación (con
   un minuto de margen por desfase de reloj) ni después de `expiresAt` (`expired`);
5. las dos vienen de la misma cuenta (`payer_mismatch`);
6. la transferencia del pago va al destinatario, y la de la comisión a la cuenta de
   comisiones;
7. cada una se descifra con la clave del auditor exactamente a `netAmount` o
   `feeAmount`, en los dos canales del auditor, y la apertura descifrada coincide con
   el compromiso de la transferencia (`C_transfer`) que llevaba la invocación.

Los pasos 3, 6 y 7 responden `payment_transfer_mismatch` o `fee_transfer_mismatch`,
según la pata de que se trate. Un rechazo deja el pago en `PENDING`; un confirm con
los mismos hashes con los que un pago ya se liquidó vuelve a devolver ese pago.

**Con comisión del comercio** (`merchantFee` en el alta; ver **Comisión del comercio**)
el pagador hace una tercera transferencia, de `merchantFee.amount` a
`merchantFee.wallet`, y el confirm recibe su hash como `merchantFeeTxHash`: obligatorio
para ese pago, rechazado para cualquier otro. Pasa por cada paso junto a las otras dos,
en el mismo orden; un desajuste responde `merchant_fee_transfer_mismatch`.

**Confirm no es un oráculo de montos.** Es público y descifra lo que recibe, así que
nunca dice a qué monto se descifró algo, y compara los montos al final: un pago
creado después de que una transferencia se cerró rechaza esa transferencia por la
ventana de tiempo, y una transferencia de comisión desde la propia cuenta no puede
avalar la transferencia de pago de otra persona. Mantén ese orden al modificarlo.

**Estados.** `PENDING` hasta que se confirma, luego `SUCCEEDED`. Nada guarda
`EXPIRED`: un pago `PENDING` pasado `expiresAt` se lee como `EXPIRED`, en cada
respuesta y en el filtro del listado, y todavía se puede confirmar, porque las
transferencias que se cerraron antes de `expiresAt` lo pagaron. `expiresInMinutes`
vale 60 por defecto y como máximo siete días.

**Confirma pronto.** El RPC de Soroban guarda las transacciones durante una ventana
limitada (unos siete días en el RPC de testnet de SDF); pasada esa ventana, confirm
responde `transaction_not_found`. Un checkout confirma justo después de las
transferencias.

**Límites.** Create: 30 por minuto por consumidor y dirección de cliente. Las
lecturas sin key (`/config` y `/{id}` comparten un presupuesto): 60 por minuto por
dirección de cliente. Confirm: 20 por minuto por dirección de cliente. Cada uno
responde `429 rate_limited` con `Retry-After`.

**Despliegue:** sirve `/v1/zk-checkout/*` desde la ruta sin key de APISIX (sin
`key-auth`), como `/v1/payment-links/*`. Este servicio no envía cabeceras CORS ahí;
las agrega el plugin CORS de la ruta.

### Despliegue del token de testnet

```bash
npm run zk:deploy-testnet -- --env-file .env --secrets-file .zk-secrets/testnet.json
npm run zk:e2e-testnet
```

`scripts/zk/deploy-testnet.ts` no necesita compilar Rust ni fondos reales: con un
deployer descartable financiado por Friendbot, lee los hashes wasm del registro de
auditores y del token vanilla de la demo del confidential token desde sus instancias
en testnet, despliega un registro de auditores nuevo (admin y manager: el deployer)
con la clave de Cosmos Pay `K_aud = k·H` bajo el id 0, despliega un token vanilla
nuevo sobre XLM nativo con el verificador de la demo (sus claves de verificación
v0.8.0 están registradas, y verificar es público), comprueba la paridad de `addr_f`,
y registra la cuenta de comisiones en el token con una prueba de registro generada
en Node. Con `--env-file` escribe el conjunto `ZK_PAYMENTS_TESTNET_*` en ese archivo,
y con `--secrets-file` las claves del operador (el admin del registro, y el secreto y
el escalar de gasto confidencial de la cuenta de comisiones, con los que se retiran
las comisiones cobradas) en ese otro; sin ellos imprime ambos. El servidor no
necesita ninguna de las claves del operador. Si se vuelve a ejecutar, verifica
on-chain el conjunto configurado en lugar de volver a desplegar; `--redeploy`
despliega un conjunto nuevo, lo que deja varados todos los pagos hechos sobre el
token anterior.

`scripts/zk/e2e-testnet.ts` es la comprobación contra la cadena real. Con cuentas de
Friendbot registra un comercio y un pagador, crea pagos a través del propio servicio
del módulo, deposita, hace el merge, hace las dos transferencias y confirma a través
del propio confirm del módulo: un monto incorrecto se rechaza, el correcto se
liquida, y los hashes no se pueden reutilizar. Después paga uno con comisión del
comercio: la tercera transferencia va a una tercera cuenta registrada, y el confirm lo
liquida solo con los tres hashes.

**Testnet se reinicia** cada pocos meses, y sus contratos con ella: vuelve a ejecutar
el deploy después de un reinicio. El verificador que reutiliza es el de la demo; si
ya no existe, el deploy falla hasta que exista un verificador con las claves v0.8.0 y
el script lo nombre.

### Rutas de pagos privados

| Ruta | Scope | Propósito |
| --- | --- | --- |
| `GET /v1/zk-payments/config` | `payments:read` | La red de la key: token, registros, id del auditor, comisión, cuenta de comisiones |
| `POST /v1/zk-payments` | `payments:write` | Crear un pago a un comercio registrado; admite `Idempotency-Key` |
| `GET /v1/zk-payments` | `payments:read` | Los pagos privados del consumidor, filtrados por estado tal como se lee ahora |
| `GET /v1/zk-payments/{id}` | `payments:read` | Un pago, tal como lo ve su dueño |
| `GET /v1/zk-checkout/config` | ninguno, `@Public()` | La misma configuración para `?network=testnet` o `public`, para una página sin key |
| `GET /v1/zk-checkout/{id}` | ninguno, `@Public()` | Un pago tal como lo ve quien paga: qué transferir, a quién, sobre qué contratos |
| `POST /v1/zk-checkout/{id}/confirm` | ninguno, `@Public()` | Liquidarlo con las dos transferencias (tres con comisión del comercio), verificadas on-chain |

## Alias — identificadores de pago reclamables

Un alias permite que un pagador escriba `emanuel250` en lugar de `GA5ZSE…`. Los
pagadores confían en ese nombre justo antes de enviar dinero, por lo que las reglas de
abajo son estrictas: un error significa un pago a la cuenta equivocada.

### Se reclama demostrando el control de una clave, no pidiéndolo

```
wallet ──1. POST /v1/aliases/challenges {name, address, network} ──▶ nonce + the EXACT message to sign
wallet ──2. signs SHA-256(domain ‖ 0x00 ‖ uint32be(length) ‖ message) with that address's key
wallet ──3. POST /v1/aliases {name, email, nonce, signature} ────────▶ alias bound to the calling consumer
```

- **Firmar el mensaje exacto que devuelve el servicio.** No reconstruirlo en el
  cliente.
- **La firma cubre un digest etiquetado con un dominio, nunca una transacción.** Nada
  de lo que se firma en este flujo puede enviarse a la red, y el dominio
  (`Cosmos Pay alias claim v1`) es exclusivo de esta funcionalidad, por lo que una
  firma obtenida por otra dapp no puede usarse como reclamo.
- **El propósito está dentro de los bytes firmados** (`CLAIM`, `ADD_ADDRESS`,
  `RECOVER`), por lo que una firma obtenida para agregar una dirección no puede
  reutilizarse para completar una recuperación.
- **La dirección proviene del desafío, no del cuerpo del reclamo.** El reclamo no
  tiene campo de dirección, así que nadie puede firmar con una dirección y registrar
  otra.
- **Los desafíos son de un solo uso y duran cinco minutos.** La firma se verifica
  *antes* de consumir el desafío, por lo que una firma inválida no puede consumir el
  nonce de otra persona, y consumirlo es un compare-and-swap.
- **Una carrera se resuelve con el índice único sobre `alias.name`**, no con una
  verificación previa; el perdedor recibe `409 alias_taken`.

### Qué puede ser un identificador

`a-z` en minúsculas, `0-9` y `_` (nunca en los extremos), 3–32 caracteres, convertido
a minúsculas antes de decidir la unicidad. Sin Unicode: el conjunto de homoglifos no
tiene límite, y ninguna normalización hace seguro mostrar una `а` cirílica junto a un
monto. También se rechazan las palabras reservadas (`admin`, `support`, `cosmospay`,
`stellar`, …) y cualquier cosa que parezca una cuenta de Stellar (`g` o `m` seguida de
20 o más caracteres base32). La regla está en `src/aliases/alias-name.ts`.

### Muchas direcciones, un solo nombre

Un alias apunta a hasta 20 direcciones en distintas redes — un teléfono, una
computadora de escritorio, una cold wallet, testnet — con exactamente una principal
por red, garantizado por un índice único parcial. Agregar una dirección requiere
**dos** pruebas: que quien llama es propietario del alias, y que la nueva dirección
firma su propio desafío `ADD_ADDRESS`. La última dirección restante no puede
eliminarse (en su lugar, se libera el alias), y un consumidor puede tener como máximo
25 alias.

Un alias `SUSPENDED` (una retención impuesta por un operador) no resuelve a nada.

### La recuperación pasa por el correo electrónico, enviado por este servicio

Un reclamo registra un correo de recuperación para que perder una clave no signifique
perder el nombre. La recuperación funciona así:

1. El wallet (cualquier key con `payments:write`, incluida la key pública compartida)
   llama a `POST /v1/aliases/:name/recovery {email}`. La respuesta es siempre
   `{ accepted: true }`, coincidan o no el identificador y el buzón; si coinciden,
   este servicio **envía por correo** un token de un solo uso (30 minutos, almacenado
   solo como SHA-256) al buzón registrado. El token nunca aparece en una respuesta.
2. El usuario obtiene un desafío `RECOVER` para la nueva clave y llama a
   `POST /v1/aliases/:name/recovery/complete {token, address, network, nonce, signature}`
   con su propia API key. Se requieren ambas pruebas: el token demuestra el buzón y la
   firma demuestra la clave.
3. La propiedad pasa al consumidor que llama y **se eliminan todas las direcciones
   anteriores**, por lo que quien tenga las claves antiguas deja de recibir pagos.

Iniciar una recuperación está abierto a cualquiera porque el token solo llega al
buzón: lo único que puede hacer un extraño es que el propietario reciba un correo. Eso
está acotado dos veces — 5 inicios cada 10 minutos por dirección (`429 rate_limited`),
y como máximo un correo por alias por minuto, lo pida quien lo pida (una repetición
dentro de ese minuto responde igual y no envía nada). Un despliegue sin remitente de
correo responde `503 misconfigured`. Un alias suspendido no puede recuperarse.

Un token de recuperación puede presentarse **cinco** veces. Una presentación cuyo
desafío o firma falle igual consume un intento, y la sexta se rechaza; el
propietario puede iniciar otra recuperación. Un token que no coincide con ninguna
recuperación vigente de ese alias recibe el mismo `400 alias_recovery_invalid` y no
cambia nada, de modo que nadie puede agotar la recuperación de un propietario
enviando tokens al azar. `POST /v1/aliases/:name/recovery/complete` permite 10
llamadas y `POST /v1/aliases/challenges` 30 llamadas cada 10 minutos, por
consumidor y dirección del cliente (`429 rate_limited`).

`AliasChallengeSweeperService` elimina los desafíos y las recuperaciones expirados un
día después de su expiración (cada hora, una réplica por ciclo).

### Direcciones en Solana y Monad

Un alias puede apuntar a cuentas de Solana y Monad además de las de Stellar.
`POST /v1/aliases/challenges`, `POST /v1/aliases/{name}/addresses` y
`POST /v1/aliases/{name}/recovery/complete` aceptan un `chain` opcional; el mensaje
del desafío lleva entonces una línea `chain:`, que ata la firma a esa cadena.
Stellar sigue firmando el digest enmarcado; Solana firma el texto del desafío con
ed25519 y Monad con `personal_sign` de EIP-191. La dirección por defecto es por
cadena y red, así que añadir una dirección de Solana nunca degrada una de Stellar.
`GET /v1/aliases/resolve/{name}` resuelve en Stellar salvo que `?chain=` nombre otra
cadena —una wallet que no pide ninguna nunca recibe una dirección que no puede
pagar— y `GET /v1/aliases/by-address/{address}` deduce la cadena de la forma de la
propia dirección. Una dirección de Monad se guarda y se compara en su grafía EIP-55.

Las direcciones de Arc funcionan como las de Monad (`chain: arc`, EIP-191, EIP-55). Una dirección sola no distingue Arc de Monad, así que `by-address` sin `?chain=` lee una dirección `0x` como Monad: pasa `?chain=arc` para buscarla en Arc.

### Rutas

| Método | Ruta | Scope | Descripción |
| ------ | ---- | ----- | ----------- |
| GET | `/v1/aliases/resolve/:name` | `payments:read` · API key pública | Las direcciones a las que resuelve un alias (`?network=` filtra) |
| GET | `/v1/aliases/availability/:name` | `payments:read` · API key pública | Si un identificador puede reclamarse y, si no, por qué |
| GET | `/v1/aliases/by-address/:address` | `payments:read` · API key pública | Los alias que apuntan a una dirección |
| POST | `/v1/aliases/challenges` | `payments:write` | Un nonce y el mensaje exacto que debe firmarse |
| POST | `/v1/aliases` | `payments:write` | Reclamar un alias con una firma |
| GET | `/v1/aliases` | `payments:read` | Los alias de quien llama |
| POST | `/v1/aliases/:name/addresses` | `payments:write` | Agregar una dirección, firmada por esa dirección |
| DELETE | `/v1/aliases/:name/addresses/:addressId` | `payments:write` | Eliminar una dirección |
| DELETE | `/v1/aliases/:name` | `payments:write` | Liberar el alias |
| POST | `/v1/aliases/:name/recovery` | `payments:write` | Iniciar una recuperación → el token se envía por correo al propietario |
| POST | `/v1/aliases/:name/recovery/complete` | `payments:write` | Completar una recuperación con el token y la firma de la nueva clave |

## BlindPay — onramp / offramp / KYC (fiat ⇄ stablecoin)

> **Un plugin nativo.** Todo lo de esta sección es el plugin `blindpay`
> (`src/native-plugins/blindpay/`), que solo se sirve cuando `PLUGINS_ENABLED` lista
> `blindpay`; vea *Plugins nativos: BlindPay y DeFindex*. BlindPay liquida en
> Stellar, Solana, cadenas EVM (Ethereum, Base, Arbitrum, Polygon) y Tron;
> **Monad no es una red de BlindPay**, así que en ella no hay rampa fiat de entrada
> ni de salida.

Además de las intenciones de pago on-chain, el servicio integra
[BlindPay](https://www.blindpay.com/docs) para mover dinero entre **fiat y
stablecoins**: ingreso de dinero (**onramp / payin**), retiro de dinero (**offramp /
payout**) y el **KYC** obligatorio (los *receivers* de BlindPay) que respalda a ambos.
Se ejecuta **una instancia de BlindPay de la plataforma por entorno de API key** —
producción para las keys `prod` (`BLINDPAY_API_KEY` + `BLINDPAY_INSTANCE_ID`),
desarrollo para las keys `dev` (las variables `_DEV`); cada receiver/wallet/cuenta bancaria/payin/payout
se replica en el Postgres del servicio y **queda limitado al consumidor de APISIX que
llama**, por lo que cada integrador solo ve sus propios registros. El servicio **nunca
guarda claves de blockchain** — el offramp devuelve el artefacto a firmar (contrato
`approve` de EVM / XDR de Stellar) y acepta de vuelta la tx firmada, exactamente igual
que las intenciones de pago.

Los cambios de estado se sincronizan desde los **webhooks Svix** de BlindPay
(verificados sobre el cuerpo en crudo) y se **reemiten** a los propios endpoints de
webhook del integrador como nuevos tipos de evento (`RECEIVER_UPDATED`, `PAYIN_*`,
`PAYOUT_*`) a través del dispatcher existente.

**Un payin o payout se registra antes de pedirle a BlindPay que lo cree.**
`POST /v1/onramp/payins` y `POST /v1/offramp/payouts` escriben primero una fila en
`pending_provider` con la cotización y su clave de ejecución, después llaman a
BlindPay con esa clave como `Idempotency-Key` y por último completan el id del
proveedor. Un timeout, o una escritura fallida después de la llamada, deja por lo
tanto una fila y no un pago que nadie aquí conoce: reintentar el mismo create con la
misma cotización reutiliza la fila y repite la clave, y el webhook de BlindPay
completa la fila por `quote_id`. Las lecturas del tenant omiten esas filas hasta que
tienen id del proveedor. Una que sigue sin id después de una hora pasa a
`provider_unconfirmed` y queda registrada en el log para un operador — nada vuelve a
enviar el create, porque el llamador pudo haber pagado con otra cotización mientras
tanto. Un rechazo de BlindPay (cualquier 4xx salvo 408 y 409) elimina la fila.

**Un webhook que no coincide con ninguna fila no se descarta.** Un evento de payin o
payout se atribuye a través de la cotización que ejecutó — al consumer que la emitió
— y el espejo se crea o se repara allí. Un evento que aun así no puede atribuirse se
confirma pero queda abierto, y el reconciliador de BlindPay (activo con
`OBSERVER_ENABLED`, una vez por minuto, en una sola réplica a la vez) lo vuelve a leer
de BlindPay durante siete días, registrando su `svix-id` en cada intento fallido para
que la entrega pueda reenviarse desde el panel de Svix. El mismo reconciliador vuelve
a leer los payins y payouts abiertos cuyos webhooks dejaron de llegar y repara su
estado. `PAYIN_COMPLETED` y `PAYOUT_COMPLETED` salen una sola vez por payin o payout,
sea cual sea la vía que vea primero la finalización — el webhook, un reenvío con un
`svix-id` nuevo o el reconciliador.

| Método | Ruta                                                  | Scope          | Descripción |
| ------ | ----------------------------------------------------- | -------------- | ----------- |
| POST   | `/v1/kyc/receivers`                                   | `kyc:write`    | Crear un receiver (iniciar KYC/KYB) |
| GET    | `/v1/kyc/receivers` · `/:id`                          | `kyc:read`     | Listar / obtener (obtener actualiza el estado de KYC) |
| PATCH  | `/v1/kyc/receivers/:id`                               | `kyc:write`    | Actualizar un receiver (una vez en BlindPay, los campos de identidad requieren una key elevada) |
| DELETE | `/v1/kyc/receivers/:id`                               | `kyc:write`    | Eliminar un receiver |
| POST   | `/v1/kyc/upload`                                      | `kyc:write`    | Subir un documento de KYC → `file_url` |
| GET    | `/v1/kyc/rails` · `/v1/kyc/bank-details?rail=`        | `kyc:read`     | Catálogo de rails / campos requeridos |
| POST   | `/v1/kyc/receivers/:id/wallets`                       | `kyc:write`    | Registrar una wallet de blockchain |
| GET    | `/v1/kyc/receivers/:id/wallets/sign-message`          | `kyc:read`     | Mensaje a firmar (flujo EOA seguro) |
| POST   | `/v1/kyc/receivers/:id/bank-accounts`                 | `kyc:write`    | Agregar una cuenta bancaria fiat (cualquier rail) |
| POST   | `/v1/onramp/quotes`                                   | `onramp:write` | Cotizar un payin (expira en ~5 min) |
| POST   | `/v1/onramp/payins`                                   | `onramp:write` | Crear un payin → instrucciones de fondeo |
| GET    | `/v1/onramp/payins` · `/:id`                          | `onramp:read`  | Listar / obtener (obtener actualiza el estado) |
| POST   | `/v1/onramp/trustline`                                | `onramp:write` | Construir un XDR de trustline de Stellar sin firmar |
| POST   | `/v1/onramp/receivers/:id/virtual-accounts`           | `onramp:write` | Crear una cuenta virtual |
| POST   | `/v1/offramp/quotes`                                  | `offramp:write`| Cotizar un payout (EVM → contrato `approve`) |
| POST   | `/v1/offramp/payouts/authorize`                       | `offramp:write`| Construir la tx de payout de Stellar/Solana sin firmar |
| POST   | `/v1/offramp/payouts`                                 | `offramp:write`| Crear un payout a partir de una cotización |
| GET    | `/v1/offramp/payouts` · `/:id`                        | `offramp:read` | Listar / obtener (obtener actualiza el estado) |
| POST   | `/v1/offramp/payouts/:id/documents`                   | `offramp:write`| Adjuntar un documento de cumplimiento normativo |
| POST   | `/v1/blindpay/webhooks`                               | _público_      | Webhook entrante de BlindPay (Svix) |

Los montos son **enteros en unidades menores** (p. ej., `$123.45` → `12345`).
Configurar el webhook del dashboard de BlindPay hacia `<gateway>/v1/blindpay/webhooks`
y establecer `BLINDPAY_WEBHOOK_SECRET` con el secreto de firma de ese endpoint — el
valor `whsec_…` completo. El arranque falla cuando su clave decodifica a menos de
24 bytes, y el verificador rechaza esa clave de todos modos: un base64 inválido
decodifica a una clave vacía, y cualquiera puede firmar con eso. Dejar
vacías las variables `BLINDPAY_*` desactiva la funcionalidad: esas rutas devuelven
entonces `503` `misconfigured`, igual que el webhook entrante mientras
`BLINDPAY_WEBHOOK_SECRET` no esté definido. Ver `.env.example`.

**Una key `dev` nunca llega a la instancia de producción.** El entorno de la key elige
la instancia de BlindPay igual que elige la red de Stellar, y cada fila espejada
registra la instancia de la que viene, así que las keys `dev` y `prod` de un tenant
— un mismo consumidor — ven receivers, wallets, cuentas bancarias, cotizaciones,
payins y payouts separados. Sin instancia de desarrollo configurada, las rutas de
BlindPay responden `503` `misconfigured` a las keys `dev`. Apuntar los webhooks del
dashboard de ambas instancias al mismo `<gateway>/v1/blindpay/webhooks` y establecer
`BLINDPAY_WEBHOOK_SECRET_DEV` para la de desarrollo: el secreto con el que verifica
una entrega es lo que dice qué instancia la envió.

**La identidad se revisa antes de llegar a BlindPay, también en las ediciones.** Hasta
que un receiver se habilita, un `PATCH` que toca datos de KYC lo devuelve a
`pending_review`. Una vez que existe en BlindPay, una key de tenant solo puede cambiar
`external_id` e `image_url`; cualquier otro campo es `403` `kyc_review_required` salvo
que la key sea elevada (`X-Consumer-Role: admin`), porque ese `PUT` reescribe la
identidad directamente en el proveedor.

**Una aprobación queda fijada al expediente que se revisó.** La lectura de un receiver
incluye `dossierVersion`, que cuenta cada edición de los datos de KYC enviados.
Devuélvelo como `expected_version` al aprobar y un expediente que cambió desde que lo
leíste es `409 kyc_state_invalid` en lugar de la aprobación de datos que nadie vio —
una edición deja el estado en `pending_review`, así que la aprobación por sí sola no
podía notarlo. Lo aprobado queda como `reviewedVersion`, y
`POST /v1/kyc/receivers/:id/enable` se niega a crear el receiver en BlindPay mientras
los dos difieran.

**Las rutas de fiat tienen presupuestos.** Cada escritura que el proveedor conserva
está limitada por consumidor y dirección del cliente, y toda ruta respaldada por
BlindPay cuenta además contra un techo por consumidor de **60 solicitudes al proveedor
por minuto**: una sola instancia atiende a todos los tenants de la key, así que un
tenant en bucle sobre las cotizaciones hace fallar los payins de los demás. Pasarse es
`429 rate_limited` con `Retry-After`.

| Ruta | Presupuesto (por consumidor + dirección del cliente) |
| ---- | --------------------------------------------------- |
| `POST /v1/kyc/upload` | 20 cada 10 min |
| `POST /v1/kyc/terms-of-service` | 10 cada 10 min |
| `POST /v1/onramp/quotes` · `POST /v1/offramp/quotes` | 30 por minuto, buckets separados |
| `POST /v1/onramp/payins` | 10 por minuto |
| `POST /v1/offramp/payouts/authorize` · `POST /v1/offramp/payouts` | 10 por minuto, compartido |
| `POST /v1/offramp/payouts/:id/documents` | 20 cada 10 min |
| `POST /v1/onramp/trustline` | 20 por minuto |

### Las URL de redirección de KYC se validan contra una lista de permitidos por consumidor

El flujo de términos de servicio envía al usuario a BlindPay y luego de vuelta a una
`redirect_url` que proporciona el integrador. Para evitar una redirección abierta, cada
`redirect_url` pasa por dos verificaciones:

| Capa | Regla | Dónde |
| ---- | ----- | ----- |
| Forma | una URL `https` absoluta sin credenciales incrustadas (`user:pass@`), sin fragmento (`#…`) y sin barra invertida, espacios ni caracteres de control | `@IsRedirectUrl()` en cada DTO que incluye una, y de nuevo en la capa de servicio |
| Host | en la lista de permitidos **del consumidor que llama** — el host exacto, o un subdominio en un límite de etiqueta (`app.acme.com` coincide con `acme.com`; `evilacme.com` no) | `KYC_REDIRECT_URL_WHITELIST`, aplicada en la capa de servicio |

```
KYC_REDIRECT_URL_WHITELIST={"cosmos_acme":["acme.com","app.acme.com"]}
```

Las reglas de forma son lo que hace valiosa la verificación del host. Una barra
invertida se lee como `/` dentro de la parte de autoridad para un parser WHATWG y como
parte del userinfo para otros, así que `https://app.acme.com\@evil.test` tiene dos
lecturas honestas y este servicio no es el último en leerla — el valor va a BlindPay,
vuelve en una página alojada y termina en un navegador. Los espacios y los caracteres
de control son la misma categoría, un fragmento se traga el `?tos_id=` que añade el
proveedor, y las credenciales mueven el host al otro lado del `@`.

**Falla en modo cerrado**: un consumidor sin entrada no puede usar ninguna
redirección, y un host con un punto al final o en forma IDN se rechaza en lugar de
normalizarse. Cada ruta que recibe una `redirect_url` la verifica, incluida la
aprobación desde administración, que usa la lista del consumidor al que pertenece el
receiver. Un esquema o un host rechazado es un `400`.

## Pagos protegidos (Trustless Work)

> **Un plugin nativo.** Todo lo de esta sección es el plugin `trustless-work`
> (`src/native-plugins/trustless-work/`), que solo se sirve cuando `PLUGINS_ENABLED`
> lista `trustless-work`. Solo Stellar y solo USDC (el emisor que avala el registro
> de activos en la red de la key). Trustless Work llama a su contrato escrow; este
> servicio, sus rutas y sus webhooks lo llaman pago protegido.

Un pago protegido retiene el dinero del comprador hasta que el pedido se entrega. El
comercio lo crea (`POST /v1/protected-payments`) y le envía al comprador su
`checkoutUrl`, el checkout alojado en `<payments origin>/protected/<id>`. La primera
vez que el comprador lo fondea, este servicio despliega en Stellar un contrato V1 de
liberación única (single-release) de [Trustless Work](https://www.trustlesswork.com),
firmado y pagado por la clave de plataforma de Cosmos Pay, y le entrega al comprador
el depósito en USDC para que lo firme. A partir de ahí el dinero se mueve solo
on-chain: el comercio marca el pedido como enviado con evidencia de seguimiento,
quien aprueba confirma la entrega, quien firma la liberación libera los fondos al
comercio, y cualquiera de las partes puede, en cambio, abrir una disputa. Este
servicio nunca retiene el dinero ni firma por una parte: construye cada transacción
a través de la API de Trustless Work, comprueba que el envelope sea exactamente la
llamada pedida, la registra, y retransmite solo una copia firmada de una transacción
registrada.

### Cómo funciona

```
CREATED --fund (the deploy)--> AWAITING_FUNDING --deposit--> FUNDED --ship--> SHIPPED
        --approve--> APPROVED --release--> RELEASED
FUNDED | SHIPPED | APPROVED --dispute--> DISPUTED --resolve--> RESOLVED
CREATED | AWAITING_FUNDING --funding window passes--> EXPIRED
CREATED | AWAITING_FUNDING --merchant cancels--> CANCELLED
```

- **El comprador queda vinculado en el despliegue.** El comercio puede indicar
  `buyerAddress` al crearlo (lo habitual en B2B); si no, queda vinculada la primera
  cuenta que lo fondea. El despliegue ocurre una sola vez por pago, y solo después de
  que Horizon muestre que el comprador tiene el monto en USDC y que el comercio confía
  en USDC. Un comprador distinto después recibe `409 protected_payment_buyer_mismatch`.
- **Cada envelope se comprueba antes de registrarlo o firmarlo**
  (`trustless-work-envelope.ts`): sin memo, límites de tiempo dentro de 15 minutos,
  una comisión dentro de `TRUSTLESS_WORK_MAX_FEE_STROOPS`, una sola llamada al
  contrato del propio pago con exactamente los argumentos pedidos, y una sola entrada
  de autorización, la de quien firma, sin nada debajo (bajo un depósito, solo la
  transferencia de USDC del comprador al contrato). Un despliegue debe inicializar el
  contrato con exactamente los roles, el monto, la comisión y el contrato de USDC
  esperados, y un solo hito (milestone) sin aprobar; el id del contrato al que paga
  el comprador se deriva del deployer y del salt que firmó la plataforma, nunca se
  toma de la respuesta de Trustless Work. Un rechazo se registra en el log y se
  responde con `502 provider_error`.
- **Un submit retransmite solo lo que se construyó aquí**, para ese pago, su red y la
  propia dirección de quien llama, antes de que expire, y una sola vez: la respuesta
  se guarda y cada reenvío la devuelve, como en DeFindex.
- **La cadena es la autoridad.** Trustless Work no tiene webhooks, así que una tarea
  de sincronización (activa con `OBSERVER_ENABLED`, cada 30 segundos) vuelve a leer
  los contratos abiertos a través de Trustless Work, comprobados on-chain, y lleva
  cada pago al estado que muestra su contrato; las rutas de submit lo avanzan de forma
  optimista cuando Trustless Work responde `SUCCESS`. Cada paso emite su webhook una
  sola vez, sea cual sea la vía que lo vea primero, y `PROTECTED_PAYMENT_RELEASED`,
  `_RESOLVED`, `_EXPIRED` y `_CANCELLED` son eventos terminales durables.
- **Las rutas del comprador no llevan API key.** `/v1/protected-payment-links/{id}` es
  `@Public()`, como `/v1/payment-links/{id}`: el id (un uuid) es la credencial, cada
  ruta tiene un presupuesto por dirección de cliente, y la respuesta es la proyección
  del comprador, nunca la cuenta del comercio ni su `reference`. Nada de lo que el id
  desbloquea por sí solo mueve dinero: cada envelope que construye es para que lo
  firme el comprador vinculado, el despliegue ocurre una sola vez, y una disputa que
  la plataforma abre por un comprador sin rol necesita la firma del comprador sobre
  `disputeChallenge`.

### Modelos de liberación

| `releaseModel` | Aprueba la entrega | Libera los fondos | Notas |
| --- | --- | --- | --- |
| `BUYER_RELEASES` | comprador | comprador | Como un pago contra entrega: el comprador confirma la recepción y libera (dos firmas en V1) |
| `MERCHANT_RELEASES` | comercio | comercio | El comercio aprueba y libera cuando despacha. El comprador no tiene ningún rol en el contrato, así que la clave de plataforma abre su disputa una vez que el comprador firma `disputeChallenge` |
| `BUYER_APPROVES_MERCHANT_RELEASES` | comprador | comercio | El comprador confirma la recepción, el comercio cobra |

En todos los modelos el comercio es el proveedor del servicio y el receptor, el rol
de plataforma es la cuenta de plataforma de Cosmos Pay, y quien resuelve las disputas
depende de la política de plazo.

### Políticas de plazo

El comercio fija `deliveryWindowHours` (de 1 a 2160); el plazo de entrega es el
momento del fondeo más esa ventana. Cuando vence sobre un pago que sigue fondeado y
que no se liberó, no se disputó ni se resolvió:

| `deadlinePolicy` | Quien resuelve las disputas | Al vencer el plazo |
| --- | --- | --- |
| `MANUAL_REVIEW` | la dirección de operaciones (`TRUSTLESS_WORK_OPS_RESOLVER_*`), cuya clave nunca está en este servidor | se fija `deadlinePassedAt` y se emite `PROTECTED_PAYMENT_DEADLINE_PASSED`; las partes todavía pueden aprobar, liberar o disputar, y operaciones resuelve una disputa con `POST /v1/admin/protected-payments/{id}/resolve`, firmándola en una wallet |
| `REFUND_BUYER` | la clave del resolutor automático (`TRUSTLESS_WORK_RESOLVER_SECRET_*`) | la tarea de plazos abre una disputa con la clave de plataforma y luego resuelve todo el saldo a favor del comprador con la clave del resolutor |
| `RELEASE_MERCHANT` | la clave del resolutor automático | lo mismo, resolviendo todo el saldo a favor del comercio |

La tarea de plazos nunca resuelve una disputa que abrió una de las partes: la decide
operaciones a través de la ruta de administración (en un pago con política
automática, el servidor la firma entonces con la clave del resolutor). Una resolución
solo paga al comprador y al comercio del propio pago, y lo que paga suma el saldo del
contrato. Una política automática se rechaza al crear (`503 misconfigured`) cuando la
red no tiene clave de resolutor, y `MANUAL_REVIEW` cuando no tiene dirección de
operaciones. Un pago que nadie fondeó expira al cabo de `fundingWindowHours` (72 por
defecto), y el comercio puede cancelarlo antes.

### Claves y su riesgo

| Variable (por red, `_TESTNET` / `_MAINNET`) | Qué es | Si se filtra |
| --- | --- | --- |
| `TRUSTLESS_WORK_API_KEY_*` | La API key de Trustless Work (`x-api-key`); vacía, todas las rutas de pagos protegidos de esa red responden `503 misconfigured` | Alguien gasta la cuota de Trustless Work del despliegue (50 solicitudes por minuto) |
| `TRUSTLESS_WORK_PLATFORM_SECRET_*` | La cuenta de plataforma de Cosmos Pay: firma cada despliegue (y paga su XLM) y las disputas que abre la plataforma, y recibe la comisión de la plataforma | Su XLM y las comisiones acumuladas en ella; junto con la clave del resolutor, ver abajo |
| `TRUSTLESS_WORK_RESOLVER_SECRET_*` | El resolutor automático de las políticas `REFUND_BUYER` y `RELEASE_MERCHANT` | Junto con la clave de plataforma, todos los pagos fondeados con política automática |
| `TRUSTLESS_WORK_OPS_RESOLVER_*` | Solo una dirección: operaciones firma las resoluciones de `MANUAL_REVIEW` en una wallet | Nada en este servidor |

- **Un par filtrado de clave de plataforma y clave de resolutor puede vaciar todos los
  pagos fondeados con política automática:** la plataforma abre una disputa, y el
  contrato deja que el resolutor pague a cualquier dirección. El código solo resuelve
  a favor del comprador y del comercio del propio pago, pero esa es una protección del
  código, no de las claves. Los pagos `MANUAL_REVIEW` no están expuestos: la clave de
  su resolutor no está en el servidor. Guarda las dos claves en un almacén de
  secretos, y fija `TRUSTLESS_WORK_DEPLOYER_CONTRACT_*` y
  `TRUSTLESS_WORK_CONTRACT_WASM_HASH_*` en cuanto el primer despliegue en testnet los
  registre en el log. En mainnet ambos valores son obligatorios: sin ellos el plugin
  no arranca.
- **La comisión de la plataforma se acumula en una clave caliente.** El contrato paga
  la parte de Cosmos Pay a la cuenta de plataforma en cada liberación y resolución:
  transfiérela con regularidad a un almacenamiento en frío. Esa cuenta debe confiar en
  USDC, o fallan todas las liberaciones y resoluciones.
- El arranque rechaza una red cuya API key y clave de plataforma no estén configuradas
  juntas, un secreto que no se puede decodificar, y una misma cuenta en dos de los
  tres roles (el contrato nunca deja que quien resuelve las disputas abra una).

### Comisiones

Un pago protegido cuesta **1,95 %**: el 0,30 % fijo de Trustless Work, escrito en el
código de su contrato, más el `TRUSTLESS_WORK_PLATFORM_FEE_BPS` de Cosmos Pay (165 por
defecto, 1,65 %), que el contrato guarda por pago. El contrato descuenta las dos
on-chain, cada una redondeada hacia abajo, de lo que paga: de la liberación al
comercio y de cada parte de una resolución de disputa, así que **un reembolso también
le llega al comprador con el 1,95 % descontado**. Ejemplo práctico, un pago de 100
USDC:

| Paso | USDC |
| --- | --- |
| El comprador deposita | 100 |
| Comisión de Trustless Work (0,30 %) | 0,30 |
| Comisión de Cosmos Pay (1,65 %) | 1,65 |
| El comercio recibe al liberarse el pago | 98,05 |
| Un reembolso total le llega al comprador | 98,05 |
| Una resolución 60 / 40 le paga al comprador / al comercio | 58,83 / 39,22 |

El XLM del despliegue lo pone la plataforma; cada parte paga la comisión de red de las
transacciones que firma. Cada respuesta muestra el reparto en `fees`
(`trustlessWorkBps`, `platformBps`, `totalBps`, `merchantReceives`).

### Rutas de pagos protegidos

| Método | Ruta | Propósito |
| ------ | ---- | --------- |
| POST | `/v1/protected-payments` | Crear (todavía sin ninguna acción on-chain), con `Idempotency-Key` |
| GET | `/v1/protected-payments` | Los pagos de la key en su red |
| GET | `/v1/protected-payments/{id}` | Un pago, con `checkoutUrl` y `fees` |
| POST | `/v1/protected-payments/{id}/ship` | Construir la marca de envío con la `evidence` de seguimiento |
| POST | `/v1/protected-payments/{id}/approve` | Construir la aprobación del comercio (`MERCHANT_RELEASES`) |
| POST | `/v1/protected-payments/{id}/release` | Construir la liberación del comercio |
| POST | `/v1/protected-payments/{id}/dispute` | Construir la disputa del comercio |
| POST | `/v1/protected-payments/{id}/cancel` | Cancelar un pago que nadie fondeó |
| POST | `/v1/protected-payments/submit` | Retransmitir una transacción construida aquí y firmada por el comercio |
| GET | `/v1/protected-payment-links/{id}` | La vista del comprador, sin API key |
| POST | `/v1/protected-payment-links/{id}/fund` | Desplegar (primera llamada) y construir el depósito del comprador |
| POST | `/v1/protected-payment-links/{id}/approve` | Construir la confirmación de entrega del comprador |
| POST | `/v1/protected-payment-links/{id}/release` | Construir la liberación del comprador (`BUYER_RELEASES`) |
| POST | `/v1/protected-payment-links/{id}/dispute` | La disputa del comprador: para que la firme, o abierta por la plataforma |
| POST | `/v1/protected-payment-links/{id}/submit` | Retransmitir una transacción construida aquí y firmada por el comprador |
| GET | `/v1/admin/protected-payments` | Consola de la plataforma: los pagos protegidos de todos los tenants |
| POST | `/v1/admin/protected-payments/{id}/resolve` | Consola de la plataforma: resolver una disputa |
| POST | `/v1/admin/protected-payments/{id}/submit` | Consola de la plataforma: retransmitir la resolución firmada en la wallet de operaciones |

## On-ramp y off-ramp P2P (El Dorado)

> **Un plugin nativo.** Todo lo de esta sección es el plugin `eldorado`
> (`src/native-plugins/eldorado/`), que solo se sirve cuando `PLUGINS_ENABLED` incluye `eldorado`.
> Sus rutas, sus errores y el contrato publicado llaman a El Dorado "el mercado P2P":
> los clientes no saben sobre qué está construido Cosmos Pay.

Un comprador paga moneda local (una transferencia bancaria en Argentina, PIX, Nequi, Yape, Zelle y más) a un vendedor del mercado P2P de [El Dorado](https://eldorado.io) y recibe un token en cualquier cadena que liste el mercado (en mainnet, once el 2026-11-05: Arbitrum, Ethereum, Base, Optimism, Polygon, BNB Chain, Avalanche, Celo, World Chain, Unichain y Blast, con miles de tokens entre todas). El tramo P2P se liquida en una stablecoin en USD, y el widget la intercambia y la lleva por puente hasta el token pedido. Este servicio nunca tiene el dinero ni firma nada: lee el mercado, cotiza una orden y abre una sesión, que es el widget alojado del mercado con la orden completa y el destinatario fijo. El comprador inicia sesión en el mercado, verifica su identidad y paga ahí.

| Método | Ruta | Scope | Para qué |
| --- | --- | --- | --- |
| GET | `/v1/onramp/p2p/market` | `onramp:read` | Monedas, métodos de pago, precio de compra y mínimo, las cadenas (cada una con su cantidad de tokens) y el token con el que empieza un formulario (la clave pública compartida puede leerlo) |
| GET | `/v1/onramp/p2p/tokens` | `onramp:read` | Los tokens de una cadena, por páginas, los más operados primero, buscados por símbolo o dirección (la clave pública compartida puede leerlo) |
| POST | `/v1/onramp/p2p/quotes` | `onramp:write` | Una cotización firme, con comisiones y el intercambio incluidos; necesita los ids de integrador |
| GET | `/v1/onramp/p2p/sessions` | `onramp:read` | Las sesiones del consumer en la red de la clave |
| POST | `/v1/onramp/p2p/sessions` | `onramp:write` | Registra una orden y responde su `widgetUrl` |
| GET | `/v1/onramp/p2p/sessions/{id}` | `onramp:read` | Una de ellas |
| POST | `/v1/onramp/p2p/payment-requests` | `onramp:write` | Un cobro en moneda local que se muestra como QR, pagado a tu propia dirección (la clave pública compartida puede crear uno) |
| GET | `/v1/onramp/p2p/payment-requests` | `onramp:read` | Los cobros del consumer en la red de la clave |
| GET | `/v1/onramp/p2p/payment-requests/{id}` | `onramp:read` | Uno de ellos, y si se pagó |
| POST | `/v1/onramp/p2p/payment-requests/{id}/cancel` | `onramp:write` | Impide que se pague un cobro abierto |
| GET | `/v1/payment-links/fiat/{id}` | ninguno (`@Public()`) | Lo que ve quien paga de un cobro: monto, estimación en vivo, métodos de pago |
| POST | `/v1/payment-links/fiat/{id}/sessions` | ninguno (`@Public()`) | Quien paga empieza a pagar: una compra del monto exacto, entregada al vendedor |
| POST | `/v1/payment-links/fiat/{id}/direct/login` | ninguno (`@Public()`) | Quien paga empieza a verificarse por email, para pagar un cobro en ARS desde la página |
| POST | `/v1/payment-links/fiat/{id}/direct/login/verify` | ninguno (`@Public()`) | El código del email, a cambio de la sesión de quien paga |
| GET | `/v1/payment-links/fiat/{id}/direct/kyc` | ninguno (`@Public()`) | Qué le falta a la verificación de quien paga |
| POST | `/v1/payment-links/fiat/{id}/direct/kyc/details` | ninguno (`@Public()`) | La ciudad y el teléfono de quien paga |
| POST | `/v1/payment-links/fiat/{id}/direct/kyc/phone` | ninguno (`@Public()`) | El código enviado al teléfono de quien paga |
| GET | `/v1/payment-links/fiat/{id}/direct/accounts` | ninguno (`@Public()`) | Las cuentas bancarias guardadas de quien paga, solo una pista |
| POST | `/v1/payment-links/fiat/{id}/direct/orders` | ninguno (`@Public()`) | Un pago del monto exacto a través de un vendedor verificado |
| GET | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}` | ninguno (`@Public()`) | Uno de esos pagos: a quién transferir y hasta cuándo |
| POST | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}/paid` | ninguno (`@Public()`) | Quien paga transfirió: el cobro queda en `processing` |
| POST | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}/cancel` | ninguno (`@Public()`) | Cancelar un pago que quien paga todavía no hizo |
| POST | `/v1/onramp/p2p/webhooks` | ninguno (`@Public()`, firmado) | Las actualizaciones de órdenes del mercado |
| GET | `/v1/offramp/p2p/market` | `offramp:read` | Monedas, métodos de pago, precio de venta y mínimo (en USD), las cadenas y el token con el que empieza un formulario (la clave pública compartida puede leerlo) |
| GET | `/v1/offramp/p2p/tokens` | `offramp:read` | Las mismas listas de tokens, para una venta (la clave pública compartida puede leerlo) |
| POST | `/v1/offramp/p2p/quotes` | `offramp:write` | Una cotización firme de una venta, con comisiones y el intercambio incluidos; necesita los ids de integrador |
| GET | `/v1/offramp/p2p/sessions` | `offramp:read` | Las ventas del consumer en la red de la clave |
| POST | `/v1/offramp/p2p/sessions` | `offramp:write` | Registra una venta y responde su `widgetUrl` |
| GET | `/v1/offramp/p2p/sessions/{id}` | `offramp:read` | Una de ellas |

- **Una orden nombra una cadena y un token por su dirección.** `chainId` es una de las `networks` del mercado y `token` una dirección de contrato de `GET .../tokens?chainId=` (la dirección cero es la moneda propia de la cadena; un símbolo puede repetirse en una cadena, una dirección no). El `amount` de una compra es moneda local, con dos decimales como máximo; el de una venta es el token, hasta sus decimales.
- **Los precios están en stablecoins en USD.** El `price` de una moneda es moneda local por stablecoin en USD, y cada token trae `priceUsd`: el del mercado, o 1 para una stablecoin en USD que no tiene precio. `estimatedAmountOut` pasa por los dos y es null para un token sin precio en USD. El mínimo de una venta está en USD y aquí se controla solo donde el token tiene precio; el widget controla el resto antes de que se mueva nada.
- **Vender es el mismo flujo al revés.** En `/v1/offramp/p2p` la persona vende un token por moneda local que le paga un comprador P2P con el método elegido. `address` es entonces la cuenta desde la que se envía y `estimatedAmountOut` la moneda local al precio del mercado. El widget de una venta no lleva `address`: con él, el widget daría la billetera por conectada sin nada con qué firmar la transferencia, así que el vendedor conecta ahí la billetera que tiene el token. Cada prefijo lista y lee solo su lado (`side` en cada sesión); una sesión del otro lado es el 404 de una que no existe.
- **La red de la clave elige el mercado.** Una clave `prod` opera en mainnet; una `dev`, en el sandbox, cuya única cadena es Arbitrum Sepolia y cuyo único token es su USDT de prueba, y donde una orden se completa solo contra un anuncio de market maker en la app de desarrollo de El Dorado.
- **El destinatario es fijo.** La URL del widget lleva `address`, que el widget toma como la wallet conectada y no deja cambiar al comprador; sin él, el comprador conectaría cualquier wallet y el token llegaría ahí. El parámetro no está en la documentación de El Dorado (se leyó del código del widget el 2026-11-05): si deja de funcionar, deja de abrir sesiones.
- **Abre el widget en una pestaña o una ventana, no en un iframe.** Tiene su propio inicio de sesión, una verificación de identidad que usa la cámara y un paso de pago que puede durar más que un popup.
- **Los ids de integrador son opcionales, salvo para la cotización firme.** `ELDORADO_CLIENT_ID` y `ELDORADO_REFERRAL_ID` son los que El Dorado entrega a un integrador (api@eldorado.io). Sin ellos funcionan el mercado y las sesiones, y el widget cotiza antes del pago; con ellos responden `POST /v1/onramp/p2p/quotes` y `POST /v1/offramp/p2p/quotes`, y el widget de cada sesión lleva los ids, que atribuyen la orden a Cosmos Pay.
- **Las wallets sin cuenta también compran y venden.** La clave pública compartida puede cotizar, abrir una sesión y volver a leer esa sesión con su `publicToken` en `X-Record-Token`; nunca lista sesiones, porque todas las wallets anónimas son ese mismo consumidor. Sus cotizaciones y sesiones llevan `ELDORADO_PUBLIC_REFERRAL_ID` en lugar de `ELDORADO_REFERRAL_ID` cuando está definido: El Dorado fija la comisión del integrador por referral id, así que pide uno con la tarifa más alta y el uso anónimo paga más, como en los swaps.
- **Qué se cachea.** El mercado (monedas, precios y la lista de cadenas), un minuto por red (`ELDORADO_MARKET_TTL_MS`); la lista de tokens de cada cadena, una hora (`ELDORADO_TOKENS_TTL_MS`; la de Ethereum pesa unos 1,2 MB). Una moneda sin precio, sin mínimo o sin método de pago queda fuera, y también una cadena cuya lista de tokens falla o llega vacía: se registra en el log y se vuelve a pedir en la próxima lectura, y el mercado es un 502 solo cuando fallan la lista de cadenas o todas las listas de tokens.

### Cobrar con un QR (solicitudes de pago)

Un vendedor cobra un monto en moneda local con un QR, y quien paga lo paga con un método local a través del mismo mercado: el token va del mercado directo a la dirección propia del vendedor, y Cosmos Pay nunca lo tiene en su poder. `POST /v1/onramp/p2p/payment-requests` controla las condiciones contra el mercado en vivo exactamente como se controla una compra (moneda, monto y su mínimo, cadena y token; quien paga elige el método de pago después) y responde `url`, la página de quien paga (`PAYMENT_LINK_CHECKOUT_URL/fiat/<id>`), y `qr`, un PNG de ella. La página lee el cobro con `GET /v1/payment-links/fiat/{id}` y, cuando quien paga elige un método, `POST /v1/payment-links/fiat/{id}/sessions` abre una compra del monto exacto, entregada al vendedor, y responde su `widgetUrl`.

- **Las rutas de quien paga no llevan API key.** Viven bajo `/v1/payment-links/fiat/`, así que las sirve la ruta sin key del gateway que ya sirve `/v1/payment-links/*`, y el segmento `fiat/` las separa de las rutas `{id}` propias de los enlaces de pago. El id (un `cuid()`) es la capacidad: la respuesta es el monto, la descripción, el token, una estimación al precio del mercado en este momento y los métodos de pago, nunca la cuenta ni la dirección del vendedor, el token de registro, las sesiones ni las transacciones. Las lecturas tienen un presupuesto de 60 por minuto por dirección de cliente (`payment-links-fiat:read`) y empezar a pagar, uno de 10 (`payment-links-fiat:session`); ambas responden `Cache-Control: no-store`.
- **La compra es del vendedor.** Es una sesión BUY del consumer de la solicitud, listada en su `GET /v1/onramp/p2p/sessions` con `paymentRequestId`, y su widget lleva el referral id de ese consumer: una solicitud creada con la clave pública compartida lleva `ELDORADO_PUBLIC_REFERRAL_ID` (cuando está definido), como las sesiones propias de esa clave. Quien paga puede empezar más de una compra; cada una es una sesión, y la primera que se completa paga la solicitud.
- **Pagada significa que el mercado lo dijo.** No se lee nada on-chain: una solicitud pasa a `paid` solo cuando el webhook firmado del mercado informa una de sus sesiones `COMPLETED` como `BUY`, entregada a la dirección, la cadena y el token de la solicitud (sin distinguir mayúsculas de minúsculas), pagada en su moneda y por al menos su monto (el widget deja que un comprador cambie la moneda y el monto, y un pago en otra moneda o menor no es este cobro). `paidAt`, `paidAmount` (el token entregado) y `paidTxHash` registran la primera de esas compras completadas; las siguientes no cambian nada. Una solicitud abierta pasado `expiresAt` se lee como `expired` (nunca se guarda), y una solicitud vencida o cancelada igual pasa a `paid` cuando se completa una compra que ya estaba en curso: el dinero llegó. Hasta que el webhook esté registrado nada marca una solicitud como pagada, así que una wallet también debería vigilar su propio saldo.
- **El webhook.** `POST /v1/onramp/p2p/webhooks` es `@Public()` y queda fuera del contrato OpenAPI, como el del socio fiat. Una entrega se acepta solo cuando `x-webhook-hash` es el `sha256` del cuerpo crudo (hex en minúsculas) y `x-webhook-signature` es una firma RSA-SHA256 en base64 de ese hex hecha con una clave del JWKS de una red (`ELDORADO_WEBHOOK_JWKS_URL_MAINNET` / `ELDORADO_WEBHOOK_JWKS_URL_TESTNET`, por defecto el del propio mercado); la clave que la verifica decide las sesiones de qué red puede cambiar. Cualquier otra cosa es `401 webhook_signature_invalid`, y un conjunto de claves que no se puede leer es `503`, así que el mercado vuelve a enviar la entrega. Las claves se guardan en memoria y se vuelven a leer como mucho una vez por minuto por red cuando una entrega no verifica. Una entrega verificada que no nombra ninguna sesión se registra en el log y se responde `200`. Cada escritura es condicional: una sesión conserva `COMPLETED` una vez que lo tiene, y una solicitud se paga una sola vez. Las sesiones responden como `status` el último estado de la orden en el mercado.
- **Pasos del operador.** El mercado registra el webhook por Client ID, por correo a la misma dirección que entrega los ids de integrador: envíale el Client ID y la URL `https://api.cosmospay.lat/cosmos-api/v1/onramp/p2p/webhooks` (el prefijo público del gateway, y luego `/v1/onramp/p2p/webhooks`). El gateway necesita una ruta sin key para exactamente `POST /v1/onramp/p2p/webhooks` que deje pasar el cuerpo sin cambios; las rutas de quien paga no necesitan nada nuevo.
- **No está en esta versión:** un evento de webhook saliente cuando se paga una solicitud, una vista de las solicitudes en el dashboard, y QR reutilizables donde quien paga escribe el monto.

### Pagar un cobro desde la página de quien paga (directo)

En un cobro en ARS, quien paga puede pagar a través del mismo mercado sin su ventana: se verifica una sola vez y se le dice a quién transferir el monto exacto, en la propia página del cobro, mientras este servicio maneja la API del mercado por él (`/v1/payment-links/fiat/{id}/direct/*`). El mercado sigue siendo la contraparte (quien paga es su cliente y el mercado hace su verificación de identidad), y el token sigue yendo directo a la dirección del vendedor. `p2pDirect` en las vistas del vendedor y de quien paga dice si un cobro lo ofrece: el cobro es en ARS, `p2p` está en sus `methods`, y el despliegue define `ELDORADO_CLIENT_ID`, `ELDORADO_API_REFERRAL_ID` (un referral id de tipo de origen API) y `P2P_DIRECT_SESSION_SECRET`. `methods` no cambia: `p2p` sigue significando el mercado, y la página elige entre el flujo directo y la ventana según el flag.

- **Los pasos.** `login` le envía un código por email a quien paga (en el idioma que prefiere `Accept-Language` entre español, inglés y portugués) y `login/verify` lo cambia por una `session`. Después `kyc` dice qué pedir: `details` (ciudad y teléfono), `phone` (el código enviado por mensaje), `document` (una verificación del documento en `documentUrl`), `review`, `rejected` o `ready`. `accounts` lista las cuentas guardadas de quien paga a su nombre (una pista, nunca el número), `orders` abre un pago del monto exacto desde una de ellas o desde una `account` nueva (se verifican los dígitos verificadores de su CVU/CBU y de su CUIT/CUIL), y la página consulta la orden: `matching`, después `pay` con `payTo` y `dueAt`. Quien paga la marca `paid` después de transferir, o la cancela antes.
- **La sesión.** El token de inicio de sesión del mercado nunca sale de este servicio en claro y nunca se guarda: `session` es ese token sellado con AES-256-GCM bajo una clave derivada de `P2P_DIRECT_SESSION_SECRET`, atado al cobro y a su red, y vence con el token o a las dos horas, lo que llegue primero. Cada ruta posterior al inicio de sesión lo recibe en `X-Payer-Session`; uno ausente, alterado, vencido o ajeno es `401 session_expired`. Rotar el secreto cierra la sesión de todos los pagadores.
- **Lo que el id habilita sigue acotado.** Una orden siempre entrega el token del cobro a la dirección del cobro por su monto, y nombra el cobro en `externalReferenceId`; una orden leída, marcada pagada o cancelada a través de un cobro tiene que nombrarlo ahí, o es el 404 de una que no existe. Empezar algo (el inicio de sesión, la verificación, las cuentas, una orden) necesita un cobro abierto con `p2pDirect`; una orden ya en curso se puede seguir, marcar pagada y cancelar aunque el cobro venza o se pague, para que quien paga termine lo que empezó.
- **El estado del cobro.** Marcar una orden como pagada pasa un cobro abierto a `processing` por esa orden. Después decide el webhook del mercado: `COMPLETED` lo paga (los mismos controles que una compra en la ventana), `CANCELLED` lo vuelve a abrir (solo si esa orden es la que lo puso en `processing`; una transferencia bancaria que llega mientras tanto lo toma) y `DISPUTED` lo deja en `processing`. Gana el primer pago completado, incluido el de una transferencia bancaria. Una lectura de la orden desde la página de quien paga que la encuentra `COMPLETED` o `CANCELLED` se aplica igual, con los mismos controles, así que una entrega perdida no deja el cobro esperando. Si no pasa ninguna de las dos antes del vencimiento de la orden más un día (`P2P_DIRECT_PROCESSING_GRACE_MS`), el cobro vuelve a abrirse (`P2pDirectProcessingSweepService`, cada cinco minutos con `OBSERVER_ENABLED`): quien marca pagado sin transferir ya no lo congela, y un pago completado que llegue después igual lo paga.
- **Qué se guarda.** Nada de quien paga: ni email, ni nombre, ni cuenta, ni documento, ni token, en una fila ni en un log (un rechazo del mercado se registra por los nombres de sus claves y su código de error). La orden se registra como una sesión BUY del vendedor, con el id de orden por el que la encuentra el webhook y la página del cobro como su `widgetUrl`.
- **Errores y presupuestos.** `400 method_unavailable` cuando el cobro no se puede pagar así, `409 request_closed` si no está abierto, `400 invalid_email`, `400 invalid_code`, `400 invalid_phone`, `400 invalid_cbu`, `400 invalid_document`, `400 invalid_bank`, `400 invalid_account`, `409 kyc_required`, `409 too_many_orders` (el mercado permite a quien paga dos pagos en curso), `409 order_not_payable`, `409 order_not_cancellable`, `503 no_sellers` cuando nadie lo puede tomar ahora y `503 p2p_unavailable` cuando no se llega al mercado; cualquier otro rechazo es un `400 rejected` neutral. Por dirección de cliente: 5 inicios de sesión por minuto (`payment-links-fiat:direct-login`), 10 controles de código (`payment-links-fiat:direct-verify`), 30 lecturas (`payment-links-fiat:direct-read`) y 30 cambios (`payment-links-fiat:direct-write`). Además, los códigos de inicio de sesión tienen un presupuesto por dirección de email (5 por hora, `payment-links-fiat:direct-login-email`, contado bajo un HMAC de la dirección, sin distinguir mayúsculas ni un `+tag`) y por cobro (20 cada diez minutos, `payment-links-fiat:direct-login-request`), sumando todos los clientes: `429 rate_limited` con `Retry-After` al pasar cualquiera de los dos. Toda respuesta es `Cache-Control: no-store`.
- **Pasos del operador.** Pedir al mercado un referral id de tipo de origen API (el del widget es de tipo WIDGET) y definirlo como `ELDORADO_API_REFERRAL_ID`, y definir `P2P_DIRECT_SESSION_SECRET` (`openssl rand -base64 32`). Las rutas están bajo la ruta sin key del gateway para `/v1/payment-links/*`, cuyo plugin de CORS tiene que permitir el header `X-Payer-Session`.

## Cobros por transferencia bancaria

> **Un plugin nativo.** Todo lo de esta sección es el plugin `koywe`
> (`src/native-plugins/koywe/`), servido solo cuando `PLUGINS_ENABLED` incluye `koywe` y
> `eldorado` (no arranca sin `eldorado`, dueño de las solicitudes de pago). Sus rutas,
> sus errores y el contrato publicado llaman al proveedor "el socio de transferencias
> bancarias"; solo sus variables y su slug llevan su nombre.

Quien paga en Argentina paga un cobro con QR en pesos por transferencia bancaria, desde una cuenta a su propio nombre, y el vendedor recibe el token del cobro en su propia dirección. Cada vendedor abre primero una cuenta de transferencias: un comercio propio bajo la organización de Cosmos Pay en el socio, verificado por el KYB del socio en un formulario que el socio aloja, con un CVU y un alias en ARS a nombre del vendedor. Desde entonces un cobro ofrece `transfer` en `methods`, antes que `p2p`, cuando es en ARS, entre `KOYWE_MIN_ARS` y `KOYWE_MAX_ARS`, en un token que el socio entrega (USDC y USDT en Ethereum, Polygon y Base, USDT en BNB Chain; en testnet cada par que lista el sandbox P2P, convertido en el sandbox) y la cuenta de su dueño está aprobada.

| Método | Ruta | Scope | Para qué |
| ------ | ---- | ----- | -------- |
| GET | `/v1/onramp/transfer/account` | `onramp:read` | La cuenta del vendedor: estado, enlace de verificación, alias y CVU |
| POST | `/v1/onramp/transfer/account` | `onramp:write` | Abrirla (persona o empresa, con CUIT/CUIL) e iniciar su KYB |
| POST | `/v1/payment-links/fiat/{id}/transfers` | ninguno (`@Public()`) | Quien paga da un CUIT/CUIL o DNI y recibe el monto, el alias y el CVU |
| POST | `/v1/onramp/transfer/webhooks` | ninguno (`@Public()`, firmado) | Los depósitos, las órdenes de conversión y los resultados de KYB del socio |

- **El dinero es del vendedor, a su nombre.** Un depósito entra al saldo del comercio propio del vendedor; Cosmos Pay convierte el depósito completo al token del cobro a través del socio (una cotización y una orden ONRAMP cuyo `externalId` es el id de la transferencia) y el socio lo envía al `address` del cobro. El cobro se lee `processing` desde el depósito hasta que la orden se completa, y luego `paid` con `paidMethod: "transfer"`; un cobro `processing` nunca se lee vencido y no se puede cancelar. Con `KOYWE_POOLED_ENABLED=true`, el comercio propio de Cosmos Pay (`KOYWE_MERCHANT_ID` / `KOYWE_SANDBOX_MERCHANT_ID`) toma los cobros de vendedores sin cuenta aprobada, incluidos los de la clave pública compartida, y el dinero pasa por la cuenta de Cosmos Pay esos minutos. Apagado por defecto.
- **El documento de quien paga identifica el depósito y nunca se guarda.** La ruta de transferencias acepta un CUIT/CUIL (con dígito verificador comprobado) o un DNI y guarda solo el HMAC-SHA256 de su parte de DNI bajo `KOYWE_DOCUMENT_PEPPER` y tres dígitos; sin el pepper no se ofrece ninguna transferencia. El mismo documento recibe la misma transferencia, respondida con `200` sea nueva o no, así que la ruta nunca revela si un documento ya pidió pagar ese cobro. Cada transferencia abierta de una misma persona en un mismo comercio pide un monto distinto: un segundo cobro del mismo monto pide unos centavos más, y `amount` en la respuesta es lo que hay que transferir.
- **Conciliación.** Un depósito paga la transferencia abierta del mismo documento en el mismo comercio que pide exactamente su monto; un depósito mayor paga una solo cuando esa persona tiene una única transferencia abierta allí (y se convierte completo). Un depósito que no concilia (otro documento, un monto menor, uno mayor con varias candidatas) se guarda `unmatched` en `bank_income_event` y se registra como error: operaciones lo devuelve a mano. Una transferencia sigue conciliando hasta 24 horas después de que termina su hora.
- **El webhook.** `POST /v1/onramp/transfer/webhooks` es `@Public()` y queda fuera del contrato OpenAPI. Una entrega se acepta solo cuando `Koywe-Signature` es el HMAC-SHA256 en hex minúscula del cuerpo crudo bajo `KOYWE_WEBHOOK_SECRET` o `KOYWE_SANDBOX_WEBHOOK_SECRET`, comparado en tiempo constante; el secreto que verifica decide la red. Cualquier otra cosa es `401 webhook_signature_invalid`. El id de cada sobre se guarda antes de aplicar nada (una reentrega no cambia nada), la respuesta sale enseguida y las llamadas al socio corren después; solo un fallo al guardarlo responde `5xx`, para que el socio la reenvíe.
- **Conversiones trabadas.** La política de aprobación del socio debe permitir, para el usuario de API, crear comercios, disparar el KYB, crear cuentas virtuales, cuentas CRYPTO y órdenes ONRAMP en todos los comercios. Una orden o una cuenta que la política retiene deja la transferencia en `converting` con el motivo, registrado como error. Un barrido (cada minuto, con `OBSERVER_ENABLED`) reintenta las conversiones sin orden (desde un minuto, duplicando, como mucho una hora), vuelve a leer las órdenes sin terminar tras diez minutos y los KYB pendientes cada diez minutos. Una orden fallida deja el cobro en `processing` con los pesos en el saldo del comercio: operaciones.
- **Pasos del operador.** Registrar el webhook una vez por entorno con `npm run bank-transfer:webhook -- register --network testnet` (y `public`); firma con el secreto de webhook de ese entorno, y `list` y `ping --id <id>` lo comprueban. El gateway necesita una ruta sin clave exactamente para `POST /v1/onramp/transfer/webhooks` que pase el cuerpo sin cambios; `/v1/payment-links/*` ya es sin clave. En el sandbox, `npm run bank-transfer:simulate -- --merchant <id> --amount 6000 --document 20123456786` dispara un depósito de punta a punta. Los scripts no imprimen ningún secreto.
## Pagos locales en América Latina

> **Un plugin nativo.** Todo lo de esta sección es el plugin `manteca`
> (`src/native-plugins/manteca/`), que se sirve solo cuando `PLUGINS_ENABLED` incluye `manteca`.
> Sus rutas, sus errores y el contrato publicado llaman al proveedor "el socio de pagos
> regionales"; solo sus variables y su slug llevan su nombre.

El socio de pagos regionales mueve dinero local en América Latina: rampas entre moneda local y stablecoins, pagos con QR locales (QR 3.0, PIX, Yape, Bre-B y otros) y cuentas virtuales. Cada uno necesita antes al titular verificado, así que esta versión sirve ese paso: la persona se registra en el socio, que hace el KYC (su modelo de usuario final), y el webhook del socio informa cada tarea a medida que avanza. Sobre esa verificación sirve las rampas: compras (entra moneda local, sale USDC o USDT a la dirección propia de la persona) y ventas (entra la stablecoin, sale moneda local a la cuenta propia de la persona). También paga los QR y las claves de pago locales de los comercios con la stablecoin de la persona. Y abre cuentas bancarias propias de la persona en moneda local, en las que cualquiera puede pagarle.

| Método | Ruta | Scope | Para qué |
| ------ | ---- | ----- | -------- |
| GET | `/v1/local-payments/verification` | `onramp:read` | En qué está la verificación: estado, tareas, lo que falta |
| POST | `/v1/local-payments/verification` | `onramp:write` | Iniciarla: país, identificación tributaria, email y, opcionalmente, datos personales |
| POST | `/v1/local-payments/verification/documents` | `onramp:write` | Un enlace de un solo uso para subir un lado del documento de identidad |
| GET | `/v1/local-payments/ramps/quote` | `onramp:read` | El precio actual de una orden y su otro lado (indicativo) |
| POST | `/v1/local-payments/ramps` | `onramp:write` | Abrir una compra o una venta (respeta `Idempotency-Key`); necesita una verificación `active` |
| GET | `/v1/local-payments/ramps` | `onramp:read` | Las rampas del llamador en la red de la clave, la más nueva primero |
| GET | `/v1/local-payments/ramps/{id}` | `onramp:read` | Una rampa, refrescada desde el socio mientras está abierta |
| POST | `/v1/local-payments/qr-payments/preview` | `offramp:write` | Decodificar y cotizar el QR o la clave de pago de un comercio (el lock del socio) |
| POST | `/v1/local-payments/qr-payments/{id}/pay` | `offramp:write` | Pagar una vista previa, una sola vez |
| GET | `/v1/local-payments/qr-payments` | `offramp:read` | Los pagos con QR del llamador en la red de la clave, el más nuevo primero |
| GET | `/v1/local-payments/qr-payments/{id}` | `offramp:read` | Un pago con QR, refrescado desde el socio mientras está en curso |
| POST | `/v1/local-payments/accounts` | `onramp:write` | Abrir una cuenta bancaria propia de la persona en una moneda, o responder la que ya tiene |
| GET | `/v1/local-payments/accounts` | `onramp:read` | Las cuentas locales del llamador en la red de la clave |
| GET | `/v1/local-payments/accounts/{id}` | `onramp:read` | Una cuenta local, refrescada desde el socio mientras está `pending` |
| GET | `/v1/local-payments/accounts/{id}/transfers` | `onramp:read` | El dinero que entra y sale de ella, el más nuevo primero |
| POST | `/v1/local-payments/webhooks` | ninguno (`@Public()`, firmado) | Los cambios de estado y de onboarding de los usuarios del socio |

- **Una persona por cuenta y red.** Una clave de producción verifica en la producción del socio; una de sandbox, en su sandbox. La clave pública compartida se rechaza con `403 account_required`: todas las wallets anónimas son ese único consumidor. Una identificación tributaria o un email ya verificados en otra cuenta dan `409 identity_in_use`; una persona que el socio no puede verificar da `400 identity_refused`, sin decir el motivo.
- **Qué se guarda.** El número de usuario del socio, el estado, cada tarea publicada, el país y los últimos tres dígitos de la identificación tributaria (`local_payments_verification`). La identificación tributaria, el email, los datos personales y el documento van al socio y a ningún otro lado: el documento se sube directo al enlace de un solo uso del socio (90 segundos), nunca a través de este servicio, y el texto de error del socio nunca se registra ni se reenvía.
- **Rampas.** Cada rampa es una operación que el socio corre de punta a punta: espera el dinero en `deposit` (moneda local a una cuenta bancaria, alias o código de pago en una compra; la stablecoin a la dirección de depósito propia de la persona en `network` en una venta), ordena y paga. Una compra entrega USDC o USDT en Stellar, Solana, Ethereum, Polygon, Base, Arbitrum, BNB Chain o Tron (cada red lleva solo las stablecoins que el socio lista para ella) a la `address` pedida; una venta paga ARS, BRL, MXN, CLP, PEN o COP a la cuenta propia de la persona, de la que se guardan solo los últimos cuatro caracteres. Una venta todavía no se puede fondear en Stellar, hasta que el socio confirme cómo distingue un depósito allí. Estados: `creating`, `awaiting_deposit`, `processing`, `completed`, `cancelled`, movidos por el `SYNTHETIC_STATUS_UPDATE` del socio y por las lecturas (como mucho cada 15 segundos mientras está abierta). El id de la rampa es el `externalId` de la operación en el socio, así que una creación que no tuvo respuesta se encuentra de nuevo por él; la misma `Idempotency-Key` con los mismos términos responde la misma rampa, y con otros términos da `409 idempotency_conflict`. Las cotizaciones son indicativas: la orden vuelve a cotizar cuando corre.
- **Pagos con QR.** El QR o la clave de pago de un comercio (QR 3.0, PIX, Bre-B, Yape y Plin, QR de Paraguay y Bolivia) primero se previsualiza: el socio lo decodifica y bloquea su precio, y quien paga ve el nombre del comercio, lo que el comercio recibe y lo que cuesta en USDC o USDT, hasta `expiresAt`. Un QR sin monto propio da `422 amount_required` hasta que se envía `amount`; uno que el socio no puede pagar da `400 payment_destination_invalid`. Pagar una vista previa corre una operación del socio, una sola vez (una segunda llamada la responde tal como está; pasado el lock, `409 payment_lock_expired`). El socio debita el saldo de la persona en la stablecoin; donde su configuración de empresa hace que el pago espere un depósito, el pago queda en `awaiting_deposit` con la dirección de depósito propia de la persona en la red que eligió, y la wallet envía la stablecoin ahí, así que el dinero queda en la wallet hasta ese momento. Del destino se guarda solo un SHA-256 (una clave puede ser un teléfono, un email o una identificación tributaria), y de la identificación tributaria del comercio, tres dígitos. `PAYMENT_REFUND` suma a `refundedAmount`; un reembolso total queda `cancelled`.
- **Cuentas locales.** Una persona verificada abre una cuenta bancaria propia en moneda local: un CVU (ARS, Argentina), una clave PIX (BRL, Brasil), una CLABE (MXN, México) o una llave Bre-B (COP, Colombia). Cualquiera puede pagarle ahí desde un banco o una app de pagos. El socio la abre para la persona ya verificada (una por persona y moneda; pedirla de nuevo responde la que ya tiene, y una `failed` se vuelve a abrir con el mismo id). Queda `pending` mientras el banco la registra, y sus `details` (número, alias y, en Brasil, un código PIX estático) aparecen cuando está `active`. Una que la persona abrió fuera de esta cuenta de Cosmos Pay da `409 local_account_exists`. El `VIRTUAL_ACCOUNT_STATUS_UPDATE` del socio solo mueve una cuenta hacia adelante (el evento no trae hora), `VIRTUAL_ACCOUNT_TRANSFER_STATUS` registra cada transferencia por la cuenta que movió, y `VIRTUAL_ACCOUNT_TRANSFER_REVERTED` solo baja `filledAmount` (si no queda nada: `cancelled`). De una transferencia se guardan solo los montos, el estado y los últimos cuatro caracteres de la cuenta del otro lado: ni nombre ni identificación tributaria. Convertir la moneda local en stablecoin todavía no se ofrece: espera la respuesta del socio sobre cómo el saldo de una cuenta se usa en una compra.
- **Una creación que muere a mitad de camino no se pierde.** El id de la fila es el `externalId` de la persona en el socio. Cuando el socio no responde una creación, la fila se conserva y el intento siguiente adopta a la persona que pudo haber creado; un rechazo borra la fila para que se pueda intentar de nuevo.
- **El webhook.** `POST /v1/local-payments/webhooks` es `@Public()` y queda fuera del contrato OpenAPI. Una entrega se acepta solo cuando `md-webhook-signature` es el HMAC-SHA256 en hex, con `MANTECA_WEBHOOK_SECRET` o `MANTECA_SANDBOX_WEBHOOK_SECRET`, del cuerpo o de su serialización con claves ordenadas (el socio documenta ambas); el secreto que verifica decide la red. Cualquier otra cosa es `401 webhook_signature_invalid`, que el socio no reintenta. El sobre no trae id, así que cada entrega se guarda por el SHA-256 de su cuerpo antes de aplicarse, y un reintento se aplica una sola vez. Un informe más viejo nunca pisa un estado más nuevo (el `updatedAt` del socio), y un evento que trae solo parte del usuario nunca borra el resto. Las lecturas se refrescan desde el socio como mucho cada 30 segundos y sirven el último estado conocido mientras no se lo puede alcanzar.
- **Pasos del operador.** Definir `MANTECA_SANDBOX_API_KEY` y `MANTECA_SANDBOX_WEBHOOK_SECRET` (y el par de producción), agregar `manteca` a `PLUGINS_ENABLED` y registrar `<gateway>/v1/local-payments/webhooks` en el socio con el secreto de ese entorno (su `PATCH /crypto/v2/company`, `notificationInfo`). El gateway necesita una ruta sin clave exactamente para `POST /v1/local-payments/webhooks` que pase el cuerpo sin cambios; puede admitir solo las cuatro direcciones de webhook del socio (`18.229.68.94`, `15.229.180.233`, `177.71.146.43`, `18.230.111.80`).

## Plugins — extensiones bajo un slug

Otros equipos integran su tecnología en este servicio como un **plugin**: una carpeta
en `plugins/`, servida en `/v1/plugins/<slug>/…`, que trabaja con los clientes,
productos e intents de pago de un tenant sin tocar nunca el core directamente. El
objetivo es que un plugin pueda estar mal —con bugs, lento, voraz— sin que el core
quede mal con él.

### Un plugin es una carpeta

Todos los plugins viven en **una sola carpeta**, `plugins/` en la raíz del
repositorio: los que distribuye soporte de Cosmos Pay y los que instala un operador.
Un plugin son tres archivos legibles, y ninguno corre hasta que su slug esté en
`PLUGINS_ENABLED`:

```
plugins/
  README.md
  example/
    plugin.json       what the plugin is, and what it may touch
    index.ts          what it does — plain TypeScript, no build step
    signature.json    who vouches for the two files above
  sub-rosa/           (the same three files)
```

`plugin.json` dice qué es el plugin y qué puede tocar; es lo primero que lee un revisor y un tenant:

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

`index.ts` es el código: TypeScript normal, transpilado al arrancar el servicio. Su único import es el SDK (`@/plugins/sdk`):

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

Vienen dos plugins preinstalados, ambos desactivados hasta que `PLUGINS_ENABLED` los
nombre:

| Slug | Qué hace | Capacidades | Egress |
| ---- | -------- | ----------- | ------ |
| `example` | Plugin de referencia: una línea de tiempo de notas por intent de pago. Usa una query, un command, un evento y un ajuste del tenant. Empieza por ahí | `payment_intents:read` | ninguno |
| `sub-rosa` | Solicitudes de cotización privadas (Sub Rosa, de sus colaboradores, revisado por soporte): vincula un RFQ a una ronda de propuestas selladas `ReceiptOnly` de Sub Rosa en Stellar, registra el resultado que verificó el cliente del comercio y asocia el intent de pago que le paga al proveedor elegido | `payment_intents:read` | ninguno |

`sub-rosa` no puede leer el ledger, así que comprueba por sí mismo lo que puede: `itemRef`
se recalcula como el SHA-256 del JSON canónico del RFQ, la ronda tiene que estar en el
contrato de Sub Rosa revisado de su red (fijado en el código), un resultado se acepta
solo después del plazo de commit, y el intent de pago asociado tiene que estar en
Stellar, en la red de la ronda, pagable o pagado, y pagarle al proveedor seleccionado.
Sus escrituras son compare-and-set, así que dos llamadas concurrentes no pueden
registrar ambas un resultado. Su comentario de cabecera en `plugins/sub-rosa/index.ts`
enumera lo que acepta sin verificar.

### Escribir uno

```sh
npm run plugins -- new my-plugin          # plugins/my-plugin/ from a template
npm run plugins -- check my-plugin        # compile, load and validate it
PLUGINS_ENABLED=my-plugin PLUGINS_ALLOW_UNSIGNED=true npm run start:dev
npm run plugins -- sign my-plugin --key support.pem --key-id cosmos-support
```

`check` compila el plugin, corre todas las validaciones que hace el servidor al
arrancar e imprime las capacidades, el `egress` y los ajustes tal como los interpretó
el loader: revisa contra esa lista. `PLUGINS_ALLOW_UNSIGNED=true` lo deja correr sin
firma mientras trabajas en local, y solo se acepta con `NODE_ENV` en `development` o
`test` y `STELLAR_NETWORK` distinto de `public`: sin definir no cuenta, porque un
despliegue puede servir mainnet sin `NODE_ENV` definido. Abre un pull request con la
carpeta; una vez revisado, soporte lo firma y se distribuye preinstalado.

Lo que lee un revisor tiene que ser lo que corre, así que hay dos cosas que se rechazan
al arrancar y también en `check`, `sign` e `install`: un `plugin.json` que repite una
clave en un mismo objeto (`JSON.parse` se queda con la última, quien lee ve la
primera), y un carácter de control bidireccional o invisible en cualquier parte de
cualquiera de los dos archivos (Trojan Source); una marca de orden de bytes solo se
admite como primer carácter de un archivo.

Firmar nunca ejecuta el código del plugin —solo lo hace `check`, y la CI lo corre en
cada pull request—, así que un pull request no puede lograr que su código se ejecute en
la máquina que guarda la clave de soporte. Firma lo que ya pasó la revisión y la CI.

### Qué puede y qué no puede alcanzar un plugin

Los handlers de un plugin reciben un `PluginContext` y nada más: ni Prisma, ni
providers de Nest, ni `process.env`, ni sockets:

| `ctx.` | Alcanza | Limitado por |
| ------ | ------- | ------------ |
| `storage` | los registros propios del plugin (`plugin_record`), solo de esta instalación: `get`, `put`, `delete`, `list` y `compareAndSet`, que escribe solo si el valor guardado sigue siendo igual al que leyó el plugin (`null`: solo si no existe), en una sola sentencia | 16 KiB por valor, 10 000 registros por instalación |
| `core.customers`, `core.products` | listar / leer / crear / actualizar, a través de los servicios y DTOs del propio core | la capacidad concedida (`customers:read`, `customers:write`, …); no existe borrar |
| `core.paymentIntents` | listar / leer, solo lectura | `payment_intents:read`; nada que firme o mueva dinero |
| `http` | HTTPS en el puerto 443 a los hosts de `egress` | solo direcciones públicas (las reglas SSRF de los webhooks), socket fijado a la dirección verificada, sin redirecciones, respuestas de 1 MiB |
| `installation.config` | los ajustes del tenant; los secretos, descifrados solo para esta llamada | — |

Lo que el runtime garantiza en cada invocación:

- **Aislamiento entre tenants.** El contexto se construye a partir del consumer que
  llama y de su instalación; ningún método recibe un id de consumer o de instalación.
- **Proyecciones, no filas.** Las lecturas del core llegan como una proyección fija
  —sin `consumerId`, sin `xdr`/`uri`, sin payloads de proveedores—, copiadas y
  congeladas.
- **La validación del core sigue aplicando.** Las escrituras pasan por los mismos DTOs
  que validan las rutas HTTP; los campos desconocidos se rechazan.
- **Las queries no pueden escribir.** Una query se puede llamar con `plugins:read`, así
  que dentro de ella toda escritura de storage o del core se rechaza.
- **Presupuestos.** 10 s por invocación, 200 llamadas al contexto, 64 KiB de entrada,
  256 KiB de salida. Cuando se acaba el tiempo, quien llama recibe `504 plugin_failed`
  y el contexto se revoca, así que el trabajo que quedó corriendo no puede escribir
  después.
- **Concurrencia.** Una invocación tiene como máximo 4 llamadas al contexto en curso;
  las demás esperan su turno, así que un `Promise.all` sobre storage no puede acaparar
  el pool de la base de datos. Un proceso corre como máximo 16 invocaciones a la vez, y
  un consumer como máximo 4 acciones: pasado cualquiera de los dos límites, la acción
  es `429 rate_limited` con `Retry-After: 1`. Un evento, en cambio, espera un lugar
  libre, porque no hay nadie que lo reintente, pero
  dentro de la cuota de su consumidor: 2 en curso y 200 pendientes como máximo; pasado eso
  se descarta y se registra, así una ráfaga de un tenant espera detrás de sí misma. Las
  llamadas se cuentan y se verifica su tamaño a medida que llegan, antes de interpretar
  nada (512 KiB por llamada, 1 MiB en espera por invocación), y la primera llamada que
  supera un presupuesto termina la invocación en el acto. Las llamadas a storage y al core
  de todos los plugins comparten como máximo 5 conexiones a la base de datos, un cuarto
  del pool.
- **Los fallos quedan contenidos.** Un `PluginError` es `400 plugin_rejected` con su
  mensaje; cualquier otra cosa es `502 plugin_failed`, registrada y nunca devuelta. Un
  plugin que falla con un evento no afecta el webhook de ese evento ni a otros plugins.
- **Aislamiento.** El código de un plugin nunca corre en este proceso. Cada
  invocación recibe un isolate de V8 nuevo (`isolated-vm`) sin nada de Node dentro
  —sin `process`, `require`, red, sistema de archivos ni timers—, un heap de 32 MB y un
  hilo propio. Su única salida es un puente que acepta los nombres de los métodos del
  contexto de arriba, con copias JSON de ida y vuelta; ningún objeto de este proceso
  llega nunca a él, así que el código escrito para escapar no encuentra de dónde
  trepar. Las opciones de transferencia del puente son objetos congelados sin
  prototipo, así que un plugin que escribe en `Object.prototype` no puede cambiar cómo
  cruza una respuesta. Cada invocación compila, carga y corre el plugin, su nivel
  superior incluido, en el hilo del isolate: el código de un plugin nunca ocupa el
  event loop de este proceso. Cuando se agota el presupuesto el isolate se destruye,
  lo que detiene al plugin donde esté —un bucle síncrono incluido— y nada de lo que
  guardó en memoria sobrevive a la siguiente llamada, tampoco la de otro tenant.
  Además, ESLint solo deja que `plugins/**/*.ts` importe el SDK.

### Quién responde por un plugin

Un plugin solo corre si una clave de confianza firmó exactamente su `plugin.json` y su
`index.ts` con su slug y su versión (`signature.json`). Si cambia un carácter del código
o una capacidad, la firma falla y el arranque se detiene. El formato de `plugin.json` y
los finales de línea no cuentan como cambios.

- **Preinstalado por soporte.** Las claves públicas de soporte están en el código
  (`PLUGIN_SUPPORT_KEYS`), así que un plugin firmado por soporte y versionado en
  `plugins/` carga en cualquier despliegue sin configuración. `plugins/` está en
  `.github/CODEOWNERS`, y la CI comprueba que cada carpeta esté firmada y sea válida.
- **Instalado a mano.** Todo lo demás se instala desde un registry —cualquier host HTTPS
  estático— y debe estar firmado por soporte o por una clave de `PLUGINS_TRUSTED_KEYS`:

```sh
npm run plugins -- install acme@1.0.0 --registry https://plugins.example.com
# then add "acme" to PLUGINS_ENABLED and restart
```

El registry no es de confianza: `install` verifica la firma antes de escribir nada, y
el servidor la vuelve a verificar en cada arranque. Lee cada archivo con un tope de
tamaño a medida que llega, y se niega a reemplazar un plugin instalado por una versión
anterior (un registry que revierte un arreglo) salvo que reciba `--allow-downgrade`.

### Instalar es dar consentimiento

Un plugin corre para un tenant solo después de que ese tenant lo instala con
`PUT /v1/plugins/{slug}/installation`, enviando `grantCapabilities` igual a la lista de
`plugin.json`: ni un subconjunto ni un superconjunto (`400 plugin_consent_mismatch`).
Si una versión posterior declara más, la instalación conserva su consentimiento anterior
y cada acción responde `409 plugin_not_installed` hasta que el tenant lo instale de nuevo
(`installation.pendingCapabilities` muestra la diferencia). Desinstalar borra todos los
registros que el plugin guardó para ese tenant. Los ajustes marcados como `secret` se
sellan con `PLUGINS_SECRET` y nunca se devuelven.

### Rutas de plugins

| Método | Ruta | Propósito |
| ------ | ---- | --------- |
| GET | `/v1/plugins` | Los plugins que sirve este despliegue, con las instalaciones de quien llama |
| GET | `/v1/plugins/{slug}` | Un plugin: capacidades, egress, ajustes, acciones, instalación |
| PUT | `/v1/plugins/{slug}/installation` | Instalar, volver a consentir o reconfigurar |
| DELETE | `/v1/plugins/{slug}/installation` | Desinstalar, borrando los registros del plugin |
| POST | `/v1/plugins/{slug}/queries/{action}` | Ejecutar una acción de solo lectura (`plugins:read`) |
| POST | `/v1/plugins/{slug}/commands/{action}` | Ejecutar una acción que escribe (`plugins:write`) |

Ninguna ruta de plugins admite la API key pública compartida: un plugin actúa sobre los
datos de un solo tenant. Las dos rutas de acciones comparten un presupuesto de 120
solicitudes por minuto por consumer, y como máximo 4 acciones de un consumer (16 en el
proceso) corren a la vez.

### Plugins nativos: BlindPay y DeFindex

Algunas integraciones no son la cadena en sí —un proveedor fiat, un protocolo DeFi— y
necesitan lo que el sandbox niega a propósito: tablas propias, webhooks entrantes,
credenciales de todo el despliegue. Son **plugins nativos**: módulos de Nest
compilados en el servicio bajo `src/native-plugins/<slug>/`, que se activan con la
misma lista `PLUGINS_ENABLED` que los plugins aislados.

| Slug | Qué sirve |
| ---- | --------- |
| `blindpay` | KYC, onramp, offramp, el webhook de BlindPay, sus rutas de `/v1/admin` (`receivers`, `payins`, `payouts`) y la sección `fiat` del resumen de administración |
| `defindex` | `/v1/defindex`: vaults de DeFindex en Stellar |
| `eldorado` | `/v1/onramp/p2p` y `/v1/offramp/p2p`: tokens en todas las cadenas que lista el mercado P2P de El Dorado, comprados y vendidos por moneda local; cobros con QR, pagados a través de `/v1/payment-links/fiat/{id}` (sin key); el webhook de órdenes del mercado |
| `koywe` | `/v1/onramp/transfer/account` y el `/v1/payment-links/fiat/{id}/transfers` sin clave: solicitudes de pago cobradas por transferencia bancaria en ARS a la cuenta propia del vendedor en el socio de transferencias, convertidas al token de la solicitud; el webhook del socio. Requiere `eldorado` |
| `manteca` | `/v1/local-payments/verification` y `/v1/local-payments/ramps`: la verificación de identidad del titular en el socio de pagos regionales, compras y ventas de USDC y USDT por moneda local en América Latina, y `/v1/local-payments/qr-payments`, QR de comercios pagados con la stablecoin, y `/v1/local-payments/accounts`, cuentas bancarias propias de la persona en moneda local; el webhook del socio |
| `trustless-work` | `/v1/protected-payments`, `/v1/protected-payment-links` (sin key) y `/v1/admin/protected-payments`: pagos protegidos sobre Trustless Work (Stellar) |

- **Si no está en la lista, no existe.** Un plugin nativo que `PLUGINS_ENABLED` no
  nombra nunca se instancia: sus rutas responden 404, sus tareas nunca arrancan y
  sus variables no se validan. El arranque avisa cuando sus claves están
  configuradas pero su slug no.
- **El núcleo nunca importa un plugin.** El lint rechaza `@/native-plugins/*` en
  cualquier parte de `src/` salvo `src/native-plugins/native-plugins.module.ts`, y
  rechaza que un plugin importe a otro. Donde el núcleo necesita datos de un plugin
  —la vista general de administración— expone un punto de extensión
  (`AdminExtensions`) en el que el plugin se registra.
- **Ni aislado ni por inquilino.** Un plugin nativo es código revisado con los
  privilegios del núcleo; no se instala por inquilino, y sus rutas conservan sus
  propios scopes (`kyc:*`, `onramp:*`, `offramp:*`, `liquidity:*`). Un plugin
  aislado no puede tomar un slug nativo.
- **El contrato OpenAPI documenta las rutas de todos los plugins nativos**, estén
  activados o no: `openapi:generate` los activa todos.
- **El submit de DeFindex retransmite solo lo que entregaron sus propias
  construcciones.** Al construir un depósito o un retiro se comprueba que el
  envelope que devuelve DeFindex es exactamente la llamada pedida (origen `caller`,
  una llamada al vault con los montos o las participaciones pedidas) y se registra
  en `defindex_transaction` para el consumer y la red de la key, hasta que cierren
  sus límites de tiempo (15 minutos como máximo). `POST /v1/defindex/submit` calcula
  el hash del envelope firmado y lo retransmite solo si es una de esas filas; antes
  retransmitía cualquier transacción firmada. Cada una se retransmite una vez: la
  respuesta de DeFindex se guarda y se devuelve en cada envío posterior. Ninguna
  ruta de DeFindex admite la key pública compartida: la pantalla Earn de la wallet
  las llama con la key propia de la cuenta con sesión iniciada.
- **Los pagos protegidos también siguen la regla de DeFindex**: cada envelope que
  construye Trustless Work se comprueba antes de registrarlo o firmarlo, y sus submits
  retransmiten solo esas filas (ver *Pagos protegidos (Trustless Work)*). Sus rutas
  del comprador son el único grupo de rutas de un plugin nativo que no lleva API key.

## Actualización — cambios incompatibles y notas de despliegue

### Montos que Stellar no puede llevar: `400` en lugar de `500` o `201`

- **`POST /v1/payment-intents/tx` y `/pay` en Stellar rechazan `amount: "0"` y todo lo que supere `922337203685.4775807` con `400 invalid_amount`**, y también una comisión del comercio sumada al monto (`paidBy: payer`) que lleve el total por encima. Antes `/tx` respondía `500` y `/pay` guardaba la intención (`201`) como un enlace que nadie podía pagar. Para un monto abierto, omite `amount`.
- **Los swaps, los pools de liquidez y los pagos privados** responden el mismo `400` por encima de ese límite, donde antes respondían `500`. Sin migración, sin variables nuevas y sin códigos de error nuevos.

### Los flujos de sources de la wallet cierran la sesión primero: un paso en Authentik

- **Vincula el stage User Logout `cosmos-wallet-source-logout` primero (order 0) en `wallet-source-google` y `wallet-source-github`**: vuelve a importar la sección 5 de `deploy/authentik/wallet-sign-in.yaml`, que crea el stage y los dos bindings y no cambia nada más. Sin él, un navegador con sesión abierta en Authentik que elige una cuenta de Google o GitHub que nadie vinculó termina con esa cuenta vinculada al usuario de la sesión: la app recibe la identidad de ese usuario, o el callback de la source responde 500 cuando ese usuario ya tiene una cuenta de esa source.
- **Las apps con cliente propio** (`wallet-source-wa-<app>-<method>`) reciben el stage en su próximo `PUT /v1/wallet-apps/{id}/oauth/{method}`. No cambia ninguna ruta, respuesta, migración ni variable.

### Wallet apps en las páginas del proveedor: una ruta de lectura nueva

- **Ruta nueva `GET /v1/wallet/auth/oauth/session/{state}/app`** (`payments:read`, la clave pública compartida puede llamarla): la wallet app a la que pertenece un inicio de sesión OAuth pendiente, su nombre y su logo en los términos del email con el código (si no, `app` es null). Sin migración, sin variable nueva, y ninguna respuesta existente cambia.
- **El gateway no necesita nada nuevo**: va por la ruta de la wallet (`/v1/wallet/*`, CORS para cualquier origen). El tema de Authentik del operador la llama desde la página del flujo para mostrar la app junto a Cosmos; un tema que no la llama deja las páginas como estaban.

### Logos de wallet apps en el email de inicio de sesión: una migración y una prueba de dominio

- **La migración `20261216150000_wallet_app_logo_proof`** agrega dos columnas que admiten null a `wallet_app` (`logoVerifiedOrigin`, `logoVerifiedAt`); no se reescribe nada existente. Ejecuta `migrate deploy` antes de que la nueva build atienda.
- **El email con el código de inicio de sesión puede mostrar el logo de una app junto a su nombre**, solo cuando el dominio del logo sirve `/.well-known/cosmos-pay.json` con el id de la app en `walletApps` y la app se guarda con ese logo (`PATCH /v1/wallet-apps/{id}` con `logoUrl`). El guardado lee el archivo como se llega a un webhook: solo direcciones públicas, sin redirecciones, 5 s y 16 KiB como máximo, y un archivo que no se puede leer solo deja el logo fuera del email. Las apps guardadas antes de esto no lo muestran en el email hasta que se guarden de nuevo.
- **Nuevo campo de respuesta `logoInEmail`** (booleano) en cada wallet app. Sin rutas, scopes ni códigos de error nuevos.

### Wallet apps en todas las redes: sin migración

- `chains` de una wallet app `isolated`, y `chain` en `POST /v1/wallet/auth/finish`, `PUT /v1/wallet/backup`, `PUT /v1/wallet/addresses` y `POST /v1/wallet/auth/token` enviados con su `X-Cosmos-App`, aceptan todas las redes en las que se liquidan los links de pago menos Aleo. Las columnas de cadena son texto: no se migra nada. Sin `X-Cosmos-App`, y en `chains` de una app `shared`, solo se aceptan `stellar`, `solana`, `monad` y `arc`, como antes (`400 validation_failed`).
- Una firma de wallet puede tener hasta 256 caracteres (antes 200), por la forma `<public key hex>:<signature hex>`.
- Dependencias nuevas: `@scure/base` y `@scure/starknet` (MIT), sobre los `@noble/curves` y `@noble/hashes` ya instalados.

### Métricas de la plataforma: un módulo nuevo, tres tablas y un job activo por defecto

- **La migración `20261209000000_platform_metrics`** crea `platform_metric_daily`, `platform_metric_cursor` y `platform_metric_snapshot`, tres tablas nuevas y vacías; no se reescribe nada existente. Ejecuta `migrate deploy` antes de que el build nuevo atienda.
- **El job está activo por defecto** (`PLATFORM_METRICS_ENABLED=false` lo detiene). Su primera ejecución completa 2026 desde la base de datos, el precio de XLM y el registro de paquetes; el escaneo de las wallets de Stellar lee como máximo 1500 páginas de Horizon por ejecución (más o menos una solicitud por wallet por día, más una cada 200 operaciones), así que se pone al día en varias ejecuciones. El `coverage` del resumen dice dónde está cada fuente. Ver *Métricas de la plataforma*.
- **El tráfico web necesita `PLATFORM_METRICS_CLOUDFLARE_API_TOKEN`**, un token de API de Cloudflare con Zone > Analytics > Read sobre `PLATFORM_METRICS_CLOUDFLARE_ZONES` (más Zone > Zone > Read para una zona dada solo por nombre). Sin él, las cifras `web` quedan apagadas y nada más cambia.
- **Las podas del log de accesos y de la actividad pueden conservar hasta 7 días más** mientras el job no haya contado un día.
- **Rutas nuevas de la consola** `GET /v1/admin/metrics/summary` y `GET /v1/admin/metrics/daily`, detrás del mismo guard y la misma auditoría de lectura que el resto de `/v1/admin`. Sin scope nuevo ni código de error nuevo.

### Direcciones del wallet: una ruta nueva y una tabla nueva

- **La migración `20261208230643_wallet_account_addresses`** crea `wallet_account_address`, una tabla nueva y vacía; no se reescribe nada existente. Ejecuta `migrate deploy` antes de que el build nuevo atienda.
- **Ruta nueva `PUT /v1/wallet/addresses`** (`payments:write`, admite la API key pública compartida, `X-Cosmos-App` opcional, presupuesto `wallet-addresses`: 20 cada diez minutos por dirección de cliente): ver *Las direcciones de un wallet en cada cadena*. Ninguna variable nueva ni código de error nuevo; la ruta con clave del gateway ya la atiende.

### Cosmos Explorer: los wallets y la actividad de quien inició sesión

- **Nueva ruta `GET /v1/explorer/account`** (`@Public()`, presupuesto `explorer:account`: 300 por minuto por dirección de cliente) para el servidor de Cosmos Explorer. No lleva API key: su autoridad es el access token OIDC propio del explorer en `Authorization: Bearer`, verificado aquí (solo RS256, una clave que publica el JWKS del issuer, `iss` exacto, `aud` igual a `EXPLORER_OIDC_CLIENT_ID`, `exp` y `nbf` con 30 s de margen). Responde `Cache-Control: no-store` con `wallets` (los wallets de la cuenta de Cosmos Wallet, uno por red y dirección) y `activity` (sus últimos 50 eventos). Códigos de error nuevos: `invalid_token` (401, para cualquier problema del token, sin detalle) y `explorer_link_disabled` (503).
- **La cuenta se busca por el email del token, y solo cuando el token dice `email_verified: true`.** Cualquier otro token, por genuino que sea, recibe listas vacías; no hay alternativa. La actividad es solo lo que escribió el consumer propio de la cuenta (`cosmos_wallet_<id>`): swaps en todas las cadenas, swaps cross-chain, transferencias USDT0, payment intents, operaciones de liquidez, las sesiones P2P que abrió y sus pagos protegidos. Las filas de otros consumers que solo nombran una de sus direcciones quedan fuera, porque cualquiera puede escribir una dirección.
- **Apagado hasta configurarlo:** definir `EXPLORER_OIDC_ISSUER` y `EXPLORER_OIDC_CLIENT_ID` juntos. El servidor del explorer llama al servicio directamente, así que no se agrega ninguna ruta al gateway; debería enviar la dirección del visitante en `X-Forwarded-For`, o todos los visitantes comparten el presupuesto del host del explorer. Sin migración.

### Rutas encadenadas: una sola comisión, una tabla nueva

- **La migración `20261208000000_route_leg`** crea `route_leg`. Ejecuta `migrate deploy` antes de que el build nuevo atienda.
- **Campos opcionales nuevos, sin ellos nada cambia:** `routeLeg` en `POST /v1/cctp/quote`, `POST /v1/usdt0/quote` y `POST /v1/cross-chain-swaps/quote`; `routeAfter` en `POST /v1/cctp/transfers`, `POST /v1/usdt0/transfers` y `POST /v1/cross-chain-swaps`, que entonces no cobran comisión (ver *Rutas encadenadas: una sola comisión*). Código de error nuevo `route_leg_refused` (400, 409).

### Puente de USDC: un módulo nuevo, sin tabla

- **Rutas nuevas** (`swaps:read` / `swaps:write`, admiten la clave pública compartida): `GET /v1/cctp/routes`, `POST /v1/cctp/quote`, `POST /v1/cctp/transfers`, `POST /v1/cctp/transfers/submit` y `GET /v1/cctp/transfers/{hash}`. Presupuestos nuevos: `cctp:quote` (60 por minuto), `cctp:create` y `cctp:submit` (20 por minuto), `cctp:status` (120 por minuto).
- **Sin migración y sin nada que configurar:** `CCTP_IRIS_API_URL` y `CCTP_IRIS_TIMEOUT_MS` son opcionales, y la ruta del gateway que ya existe sirve `/v1/cctp/*`. La comisión del plan se paga a `STELLAR_SWAP_FEE_WALLET`, que debe confiar en USDC; si no, una transferencia con comisión responde `503 misconfigured`.

### Apps de wallet: un módulo nuevo, cuatro tablas, cuentas por realm y dos scopes nuevos

- **La migración `20261206200000_wallet_apps`** crea `wallet_app` y `wallet_app_user`, agrega `realm` (por defecto `cosmos`) a `wallet_account`, `wallet_auth_handshake` y `wallet_login_code`, y reemplaza el email único de `wallet_account` por un `(realm, email)` único. Cada fila existente queda en el realm del Cosmos Pay Wallet; no se reescribe nada más. **La migración `20261206230000_wallet_app_review_keys_oauth`** agrega las columnas de revisión a `wallet_app`, crea `wallet_app_key` (como máximo una clave activa por app, con un índice único parcial) y `wallet_app_oauth_client`, y deja cada app `shared` existente en `pending`. **La migración `20261207000000_wallet_app_chains`** agrega `chains` a `wallet_app` (por defecto `{stellar}`, así que cada app existente conserva los wallets de Stellar que tenía). Ejecuta `migrate deploy` antes de servir la nueva versión.
- **Nada cambia para el Cosmos Pay Wallet:** sin `X-Cosmos-App`, cada ruta, desafío y respuesta es igual.
- **Rutas nuevas:** `POST` y `GET /v1/wallet-apps`, `GET`, `PATCH` y `DELETE /v1/wallet-apps/{id}`, `GET /v1/wallet-apps/{id}/users`, `POST /v1/wallet-apps/{id}/review`, `GET /v1/wallet-apps/{id}/keys`, `POST /v1/wallet-apps/{id}/keys/rotate` y `PUT` y `DELETE /v1/wallet-apps/{id}/oauth/{method}` (`wallet-apps:*`), la ruta sin clave `GET /v1/wallet-apps/jwks/{id}` (presupuesto `wallet-app-jwks`, 120 por minuto por dirección de cliente) y `POST /v1/wallet/auth/token` (`payments:write`, API key pública compartida, presupuesto `wallet-app-token`, 30 cada diez minutos). Las rutas de inicio de sesión aceptan un header `X-Cosmos-App` opcional, y `finish` en una app responde `userId` e `identityToken` en lugar de keys. Códigos de error nuevos: `wallet_app_unavailable` y `wallet_app_chain_not_allowed` (400), `wallet_app_origin_not_allowed`, `wallet_app_organization_required` y `wallet_app_not_approved` (403), `wallet_app_limit` (409).
- **Las apps compartidas esperan a un operador.** La consola de la plataforma las revisa en `GET /v1/admin/wallet-apps`, `POST /v1/admin/wallet-apps/{id}/approve` y `POST /v1/admin/wallet-apps/{id}/reject` (auditadas como `walletApps.approve` / `walletApps.reject`); hasta que se aprueban, las rutas de inicio de sesión responden `403 wallet_app_not_approved`.
- **Los scopes `wallet-apps:read` y `wallet-apps:write` son nuevos.** Las keys existentes no los tienen y reciben `insufficient_scope`; concédelos desde la plataforma para desarrolladores. El registro también necesita `X-Consumer-Org`, que el gateway completa desde la metadata de una key de organización.
- **Claves por app, selladas con `WALLET_BACKUP_ENCRYPTION_KEY`:** la clave de firma de cada app es aleatoria y se guarda sellada bajo ella, e `iss` es `WALLET_AUTH_PUBLIC_BASE_URL`; sin alguna de las dos, el conjunto de claves y el `finish` y la renovación del token de una app responden `503 misconfigured`. Después de rotar `WALLET_BACKUP_ENCRYPTION_KEY`, `npm run backups:reencrypt` vuelve a sellar las claves de las apps junto con los backups; quita la clave vieja de `WALLET_BACKUP_ENCRYPTION_PREVIOUS_KEYS` solo después de que no informe ningún fallo, o ninguna app podrá firmar un token de identidad.
- **Variable nueva `WALLET_AUTH_AUTHENTIK_API_TOKEN`:** un token de la API de Authentik con permiso para administrar sources, flows y stages, necesario para el inicio de sesión con Google y GitHub propio de una app (necesita `WALLET_AUTH_OIDC_ISSUER`, y un servidor de recuperación la rechaza). Sin esa variable, guardar el cliente OAuth de una app responde `503 misconfigured` y las apps inician sesión con las sources de Google y GitHub del despliegue; todo lo demás funciona.
- **Gateway:** agrega una ruta de prefijo sin clave para `GET /v1/wallet-apps/jwks/*`, y sirve `/v1/wallet/*` con una política CORS que admita los orígenes de las apps (cualquier origen, sin credenciales) y permita los headers `X-Cosmos-App` y `X-Wallet-Session` (ver *Apps de wallet: inicio de sesión para tus propios usuarios*).

### Correo: solo SMTP, la API de Resend ya no está

- **`MAIL_RESEND_API_KEY` ya no se lee.** Todo correo que envía este servicio (códigos de inicio de sesión del wallet, códigos de recuperación, recuperación de alias, comprobantes de pago) sale por SMTP (`MAIL_SMTP_HOST`, `MAIL_SMTP_PORT`, `MAIL_SMTP_SECURE`, `MAIL_SMTP_USER`, `MAIL_SMTP_PASS`). En producción es el servidor de correo propio de Cosmos, solo de envío (Postfix con DKIM), en el mismo host, así que no hay cuota de envío de terceros; los límites propios de cada puerta siguen.
- **Cambia el entorno antes de desplegar.** La versión que corre hoy ya envía por SMTP cuando `MAIL_RESEND_API_KEY` no está definida: define `MAIL_SMTP_*` y el nuevo `MAIL_FROM`, quita `MAIL_RESEND_API_KEY` en el despliegue principal y en los dos servidores de recuperación, reinícialos y recién entonces despliega esta. Un despliegue que todavía tiene `MAIL_FROM` con solo `MAIL_RESEND_API_KEY` se niega a arrancar y nombra la variable.
- **Los envíos fallidos se registran solo como `smtp failed: <code> <reply code>`**: el texto del servidor SMTP puede llevar la dirección del destinatario.

### Checkout sessions: un módulo nuevo, una tabla y dos eventos de webhook

- **La migración `20261203230000_checkout_sessions`** crea `checkout_session` y agrega `CHECKOUT_SESSION_COMPLETED` y `CHECKOUT_SESSION_EXPIRED` a `WebhookEventType`.
- **Rutas nuevas:** `POST /v1/checkout/sessions`, `GET /v1/checkout/sessions`, `GET /v1/checkout/sessions/{id}` y `POST /v1/checkout/sessions/{id}/expire` (`payments:*`), y la ruta sin clave `GET /v1/payment-links/checkout-sessions/{id}` (presupuesto `payment-links-checkout:read`, 60 por minuto), servida por la ruta sin clave `/v1/payment-links/*` que ya existe.
- **Nada que configurar**: el barrido corre al ritmo del observador (`OBSERVER_ENABLED`, `OBSERVER_INTERVAL_MS`).

### Pagos locales: cuentas locales, y dos tablas

- **La migración `20261203210000_local_payments_accounts`** crea `local_payments_account` y `local_payments_account_transfer`. Solo tablas nuevas.
- **Rutas nuevas** (plugin `manteca`): `POST /v1/local-payments/accounts`, `GET /v1/local-payments/accounts`, `GET /v1/local-payments/accounts/{id}` y `GET /v1/local-payments/accounts/{id}/transfers`, con los scopes `onramp:*`. Código de error nuevo: `local_account_exists` (409). Presupuesto nuevo: `local-payments:accounts` (5 por minuto).
- **Pedile al socio que envíe los eventos de las cuentas** (`VIRTUAL_ACCOUNT_STATUS_UPDATE`, `VIRTUAL_ACCOUNT_TRANSFER_STATUS`, `VIRTUAL_ACCOUNT_TRANSFER_REVERTED`) al webhook ya registrado, con el mismo secreto. Sin ellos una cuenta igual se activa al leerla, pero no se lista ninguna transferencia.

### Pagos locales: pagos con QR, y una tabla

- **La migración `20261203180000_local_payments_qr_payments`** crea `local_payments_qr_payment`. Solo una tabla nueva.
- **Rutas nuevas** (plugin `manteca`): `POST /v1/local-payments/qr-payments/preview`, `POST /v1/local-payments/qr-payments/{id}/pay`, `GET /v1/local-payments/qr-payments` y `GET /v1/local-payments/qr-payments/{id}`, con los scopes `offramp:*`. Códigos de error nuevos: `payment_destination_invalid` (400), `payment_lock_expired` (409), `amount_required` (422). Presupuestos nuevos: `local-payments:qr-preview` (20 por minuto) y `local-payments:qr-pay` (10).
- **Nada que configurar**; el `PAYMENT_REFUND` del socio llega al webhook ya registrado. Que un pago espere un depósito es una configuración del socio para la empresa: pedile que active la etapa de depósito para wallets de autocustodia.

### Pagos locales: compras y ventas, y una tabla

- **La migración `20261203150000_local_payments_ramps`** crea `local_payments_ramp`. Solo una tabla nueva.
- **Rutas nuevas** (plugin `manteca`): `GET /v1/local-payments/ramps/quote`, `POST` y `GET /v1/local-payments/ramps`, `GET /v1/local-payments/ramps/{id}`. Ningún código de error nuevo: una rampa antes de que la verificación esté `active` da `409 verification_required`. Presupuestos nuevos: `local-payments:ramps` (10 por minuto) y `local-payments:ramp-quotes` (60).
- **Nada que configurar** más allá de las variables que el plugin ya tiene; el `SYNTHETIC_STATUS_UPDATE` del socio llega al webhook ya registrado.

### Pagos locales: un plugin nativo nuevo y dos tablas

- **La migración `20261203120000_local_payments_verification`** crea `local_payments_verification` y `local_payments_webhook_event`. Solo tablas nuevas.
- **Rutas nuevas** (plugin `manteca`): `GET` y `POST /v1/local-payments/verification`, `POST /v1/local-payments/verification/documents` y `POST /v1/local-payments/webhooks`. Códigos de error nuevos: `identity_refused` (400), `verification_exists`, `verification_required` e `identity_in_use` (409), `local_payments_unavailable` (503). Presupuestos nuevos: `local-payments:verification` (5 por minuto) y `local-payments:documents` (10).
- **Apagado hasta configurarlo:** agregar `manteca` a `PLUGINS_ENABLED`, definir las variables `MANTECA_*` de cada entorno, agregar la ruta del gateway y registrar el webhook (ver *Pagos locales en América Latina*).

### Cobros pagados desde la página de quien paga a través del mercado P2P (directo)

- **Las migraciones `20261113120000_p2p_direct_orders` y `20261124120000_p2p_direct_processing_deadline`** agregan las columnas nullable `processingSessionId` y `processingUntil` (con un índice sobre `status, processingUntil`) a `p2p_payment_request`; no se reescribe nada. Correr `migrate deploy` antes de que sirva el build nuevo.
- **Solicitudes de pago (aditivo):** `p2pDirect` en las vistas del vendedor y de quien paga. `processing` ahora también puede significar que quien paga una orden directa dijo que transfirió: pasa a `paid` cuando la orden se completa, o vuelve a `open` cuando se cancela.
- **Rutas nuevas sin key** bajo `/v1/payment-links/fiat/{id}/direct/`: `login`, `login/verify`, `kyc`, `kyc/details`, `kyc/phone`, `accounts`, `orders`, `orders/{orderId}`, `orders/{orderId}/paid` y `orders/{orderId}/cancel`. Códigos de error nuevos: `session_expired` (401), `invalid_email`, `invalid_code`, `invalid_phone`, `invalid_account`, `invalid_cbu`, `invalid_bank` y `rejected` (400), `kyc_required`, `too_many_orders`, `order_not_payable` y `order_not_cancellable` (409), `p2p_unavailable` y `no_sellers` (503). Presupuestos nuevos: `payment-links-fiat:direct-login` (5 por minuto por dirección de cliente), `payment-links-fiat:direct-verify` (10), `payment-links-fiat:direct-read` (30) y `payment-links-fiat:direct-write` (30), más `payment-links-fiat:direct-login-email` (5 por hora por dirección de email) y `payment-links-fiat:direct-login-request` (20 cada diez minutos por cobro).
- **Una orden directa es una sesión del vendedor** (`GET /v1/onramp/p2p/sessions`) cuyo `widgetUrl` es la propia página del cobro, porque no hay ventana.
- **Apagado hasta configurarlo:** definir `ELDORADO_API_REFERRAL_ID` y `P2P_DIRECT_SESSION_SECRET` (con `ELDORADO_CLIENT_ID`). **Gateway:** agregar `X-Payer-Session` a los `allow_headers` de CORS de la ruta sin key de `/v1/payment-links/*`; ninguna ruta nueva.

### Cobros por transferencia bancaria: un plugin nativo nuevo, cinco tablas y `processing`

- **La migración `20261112180000_bank_transfer_charges`** crea `bank_transfer_account`, `bank_transfer`, `bank_transfer_webhook_event`, `bank_income_event` y `bank_transfer_crypto_account`, y agrega `methods` y `paidMethod` a `p2p_payment_request` (rellenadas para las filas existentes: `["p2p"]`, y `p2p` para las pagadas). Ejecutar `migrate deploy` antes de que sirva el nuevo build.
- **Solicitudes de pago (aditivo):** `methods` en las vistas del vendedor y de quien paga, `paidMethod` en la del vendedor, y el estado `processing`. Un cliente que decide según `status` debe manejar `processing` (dinero recibido, token en camino): nunca se lee vencido y no se puede cancelar (`409 request_closed`).
- **Rutas nuevas** (plugin `koywe`): `GET` y `POST /v1/onramp/transfer/account`, el `POST /v1/payment-links/fiat/{id}/transfers` sin clave y `POST /v1/onramp/transfer/webhooks`. Códigos de error nuevos: `invalid_document`, `method_unavailable` e `invalid_tax_id` (400), `account_required` (403), `account_exists` (409), `transfer_unavailable` (503). Presupuestos nuevos: `payment-links-fiat:transfer` (10 por minuto por dirección de cliente) y `onramp-transfer:account` (5).
- **Apagado hasta configurarlo:** agregar `koywe` a `PLUGINS_ENABLED` (con `eldorado`), definir las variables `KOYWE_*` de cada entorno y `KOYWE_DOCUMENT_PEPPER`, agregar la ruta del gateway, registrar el webhook y las reglas de política del socio (ver *Cobros por transferencia bancaria*).

### Arc: una cuarta cadena liquidada de forma nativa

- **`arc` es un valor nuevo de `chain`** en intenciones y enlaces de pago, wallets de clientes, alias e inicio de sesión de la wallet, y en cada enum de OpenAPI que lista cadenas (`PAYMENT_NETWORKS` tiene ahora 36 entradas, y `GET /v1/payment-intents/networks` una fila más). Un cliente que hace un switch sobre `chain` debe contemplarlo. Nada de lo existente cambia: Monad conserva su comportamiento y sus variables, y una dirección `0x` que no nombra cadena se sigue leyendo como Monad.
- **Sin migración:** las cadenas se guardan como texto, y las direcciones de depósito de Arc van a `evm_deposit_address` junto a las de Monad (`chain = 'arc'`).
- **Variables nuevas, todas opcionales:** `ARC_RPC_URL_MAINNET`, `ARC_RPC_URL_TESTNET`, `ARC_RPC_TIMEOUT_MS`, `ARC_LOG_BLOCK_RANGE`, `ARC_RELAYER_PRIVATE_KEY`, `ARC_DEPOSIT_TOKEN_FEES`. Sin la clave del relayer, los enlaces en Arc se rechazan (`400 network_unsupported`) y `GET /v1/payment-intents/networks` informa Arc como no disponible; con ella, financia su dirección con USDC en cada nivel (ver la sección de Arc). El arranque rechaza un `ARC_RELAYER_PRIVATE_KEY` igual a `MONAD_RELAYER_PRIVATE_KEY`.
- **Monad y Arc: el polvo en un forwarder desplegado ya no se vacía.** El relayer vacía un saldo que llega a un forwarder después de su despliegue solo cuando vale el gas: por encima de la comisión del propio depósito o, para un token sin comisión, el monto completo de la intención (nunca para un monto abierto). Un saldo menor queda en el forwarder, donde cualquiera puede llamar a `flush` / `flushToken`, que solo pagan al comercio. La comisión de un depósito tampoco se cotiza nunca por debajo del mínimo de gas de la cadena (en Arc, 20 gwei).
- **No disponible en Arc:** swaps en la misma cadena y entre redes, pagos desde otras redes, USDT0, pagos protegidos, pagos privados y el sandbox. Las rutas de swaps rechazan `arc` en la validación.
- **Monad: una transacción revertida ya no hace fallar una intención.** `POST /v1/payment-intents/{id}/validate` marcaba `FAILED` una intención en Monad ante una transacción revertida que llamaba a `transfer(payee, amount)` en el token o enviaba el monto al beneficiario. Una transacción así no lleva nada de la intención, así que cualquiera podía dejar una intención en `FAILED` (que es final) por el precio del gas. En Monad y Arc ahora es una simple discrepancia (`valid: false`, el estado no cambia); Stellar y Solana, donde el memo o la referencia la atan, no cambian.

### Enlaces de pago: un sandbox para las redes de prueba

- **La migración `20261117130000_sandbox_payouts`** crea la tabla `sandbox_payout`; no se reescribe nada.
- **Una clave `dev` puede crear un enlace en una red que se paga con direcciones de depósito** donde el sandbox liquida (antes recibía `400 network_unsupported` en todas). Ese enlace es en la stablecoin de prueba de la red y registra `crossChainFeeBps` 0.
- **Ruta nueva:** `GET /v1/payment-intents/networks` (`payments:read`, la clave pública compartida puede llamarla).
- **Variables nuevas, todas opcionales:** `SANDBOX_DEPOSIT_SEED`, `SANDBOX_TREASURY_PRIVATE_KEY`, `SANDBOX_RPC_URLS`, `SANDBOX_CUSD_ADDRESSES`, `SANDBOX_RPC_TIMEOUT_MS`. Las dos primeras se configuran solo donde deban liquidarse pagos de prueba, con claves hechas para el sandbox: el arranque rechaza una clave de tesorería igual a `MONAD_RELAYER_PRIVATE_KEY`.
- **Las redes de prueba del XRP Ledger, NEAR, Sui y Aptos también se liquidan**, sin variable nueva: sus tesorerías se derivan de `SANDBOX_TREASURY_PRIVATE_KEY`. Ejecuta `npm run sandbox:status -- --secrets-file <file>` para ver sus direcciones, fondea cada una con su moneda de gas y USDC de prueba, y luego ejecuta `npm run sandbox:prepare -- --secrets-file <file>` una vez (la trustline del XRP Ledger, el registro en el token de NEAR). Scroll ya no se liquida: su red de prueba se apagó, y una entrada `scroll` en `SANDBOX_CUSD_ADDRESSES` se ignora.

### Enlaces de pago: montos abiertos, comisiones del comercio y comprobantes en todas las redes

- **La migración `20261117120000_payment_link_payer_and_limits`** agrega columnas anulables a `payment_intent` (`payerEmail`, `payerLang`, `receiptClaimedAt`, `receiptSentAt`, `depositMaxPerPayer`, `depositBudgetPerWindow`) y a `payment_deposit` (`payerEmail`, `payerLang`, `merchantFee`), y `customer.emailProvidedByPayer` (por defecto `false`). Ejecuta `migrate deploy` en cada base de datos.
- **Las migraciones `20261117121000_payment_receipt_safety`, `20261117122000_payment_payer_sessions`, `20261117123000_payment_payer_session_proof` y `20261117124000_payment_intent_paid_on_chain_at`** agregan `payment_intent.receiptTo`, `receiptToAt` y `receiptSkippedAt`, la tabla `payment_payer_session` y `payment_deposit.payerSessionId`, y eliminan las columnas del pagador que agregó la primera migración de esta versión (`payment_intent.payerEmail`, `payerLang`; `payment_deposit.payerEmail`, `payerLang`), que nunca tuvieron datos. Los comprobantes ya no incluyen el mensaje del enlace.
- **Rutas nuevas:** la ruta sin clave `POST /v1/payment-links/{id}/payer` (responde `payerToken`), `GET /v1/payment-intents/{id}/route-check` y `GET /v1/payment-intents/{id}/payer-emails` (`payments:read`). `POST /v1/payment-links/{id}/deposits` ahora exige `payerToken`, y `events` lo acepta con `address` y `txHash`; la cotización y el depósito aceptan `amount` en un enlace sin monto; `deposit-assets` responde `routes` junto a `data`.
- **Los comprobantes necesitan el mailer:** define `MAIL_FROM` y `MAIL_RESEND_API_KEY` o `MAIL_SMTP_*`. Sin ellos los comprobantes esperan (queda registrado) y salen cuando haya un remitente configurado, hasta tres días.
- **Campos de respuesta nuevos:** `depositLimits`, `receiptTo`, `receiptSentAt` y `receiptSkippedAt` en los payment intents (y sus webhooks), `merchantFee` en los depósitos, `emailProvidedByPayer` en los clientes.

### Enlaces de pago: todas las redes, pagados desde cualquier red

- **La migración `20261116120000_payment_deposits`** crea las tablas `payment_deposit` y `payment_deposit_reservation` y agrega dos columnas anulables a `payment_intent` (`crossChainFeeBps`, `paidFrom`); no se reescribe nada. Ejecuta `migrate deploy` en cada base de datos antes de que sirva la nueva versión.
- **`chain` en los payment intents acepta 32 redes más** (`POST /v1/payment-intents/pay`, el filtro de la lista, las respuestas y los payloads de los webhooks). Una integración que distinga entre `stellar`, `solana` y `monad` debe contemplar las demás. En la lectura pública `payTo` ahora es anulable (null en esas redes) y `crossChainPayment` es nuevo; en las lecturas del dueño y los webhooks `paidFrom` es nuevo.
- **Rutas nuevas:** las rutas sin clave `GET /v1/payment-links/{id}/deposit-assets`, `POST /v1/payment-links/{id}/quote`, `POST /v1/payment-links/{id}/deposits` y `GET /v1/payment-links/{id}/deposits/{depositId}`, y `GET /v1/payment-intents/{id}/deposits` (`payments:read`). La ruta sin clave `/v1/payment-links/*` del gateway ya sirve GET y POST.
- **Ninguna variable nueva**, pero `NEAR_INTENTS_FEE_RECIPIENT` debe estar definida donde un plan cobre comisión de swap: sin ella se rechaza un enlace en las redes nuevas (`503`) y un enlace en Stellar, Solana o Monad se crea sin pagos desde otras redes. El observer de depósitos corre con los demás (`OBSERVER_ENABLED`).

### On-ramp P2P: cobros con QR en moneda local, y el webhook de órdenes del mercado

- **La migración `20261112120000_p2p_payment_requests`** crea la tabla `p2p_payment_request` y agrega columnas nullable a `p2p_ramp_session` (`paymentRequestId`, `providerOrderId`, `providerStatus`, `deliveredAmount`, `txHash`, `completedAt`); no reescribe nada. Corre `migrate deploy` antes de que sirva el build nuevo.
- **Rutas nuevas** (el plugin `eldorado`): `POST` y `GET /v1/onramp/p2p/payment-requests`, `GET /v1/onramp/p2p/payment-requests/{id}`, `POST /v1/onramp/p2p/payment-requests/{id}/cancel`, las rutas sin key `GET /v1/payment-links/fiat/{id}` y `POST /v1/payment-links/fiat/{id}/sessions`, y `POST /v1/onramp/p2p/webhooks`. Códigos de error nuevos: `request_closed` (409) y `webhook_signature_invalid` (401).
- **Las sesiones suman dos campos nullable** (un cambio aditivo): `status`, el último estado de la orden en el mercado, y `paymentRequestId`.
- **Gateway:** agrega una ruta sin key para exactamente `POST /v1/onramp/p2p/webhooks`. `/v1/payment-links/*` ya se sirve sin key; su plugin CORS debe permitir `POST`, como ya lo hace para las rutas propias de los enlaces de pago.
- **Registra el webhook** en el mercado por correo, con el Client ID: `https://api.cosmospay.lat/cosmos-api/v1/onramp/p2p/webhooks`. Hasta entonces ninguna solicitud se marca como pagada.
- **Variables opcionales** `ELDORADO_WEBHOOK_JWKS_URL_MAINNET` y `ELDORADO_WEBHOOK_JWKS_URL_TESTNET` (por defecto: el JWKS del propio mercado).
- **Presupuestos nuevos:** `onramp-p2p:payment-request` (20 por minuto por consumer y dirección del cliente), `payment-links-fiat:read` (60) y `payment-links-fiat:session` (10) por dirección del cliente.

### Swaps, liquidez, pagos privados, swaps cross-chain y USDT0: un registro por su id sigue la red de la clave

- **`GET /v1/swaps/{id}`, `POST /v1/swaps/{id}/submit`, `GET /v1/liquidity-pools/operations/{id}`, `POST /v1/liquidity-pools/operations/{id}/submit`, `GET /v1/zk-payments/{id}`, `GET /v1/cross-chain-swaps/{id}`, `POST /v1/cross-chain-swaps/{id}/deposit` y `GET /v1/usdt0/transfers/{id}` responden a un registro de la otra red como a uno inexistente (`404`)** (una corrección del comportamiento de la API): una clave sandbox solo alcanza los registros de la red de pruebas de la cuenta y una clave de producción solo los de mainnet, como ya hacía cada listado. Los swaps de Solana y Monad, los swaps cross-chain y las transferencias USDT0 son solo de mainnet, así que una clave sandbox ya no encuentra ninguno por su id. Antes, una clave sandbox podía leer y enviar los swaps y las operaciones de liquidez de mainnet de la misma cuenta, leer sus swaps cross-chain e informar sus depósitos, y leer sus transferencias USDT0, y una clave de producción podía leer los pagos privados de la red de pruebas de la cuenta. Sin migración ni variables nuevas.

### Intenciones de pago: una intención por su id sigue la red de la clave

- **`GET`, `PATCH` y `DELETE /v1/payment-intents/{id}`, `POST /v1/payment-intents/{id}/validate` y `GET /v1/payment-intents/{id}/transitions` responden `404` a una intención de la otra red** (una corrección del comportamiento de la API): una clave sandbox solo alcanza las intenciones de la red de pruebas de la cuenta y una clave de producción solo las de mainnet, como ya hacía la lista. Antes, una clave sandbox podía leer, cambiar, validar y borrar las intenciones de mainnet de la misma cuenta. Sin migración ni variables nuevas.

### On-ramp y off-ramp P2P: abiertos a la clave pública compartida

- **Sin migración.** La clave pública compartida ahora puede llamar a `POST .../quotes`, `POST .../sessions` y `GET .../sessions/{id}` en `/v1/onramp/p2p` y `/v1/offramp/p2p`; los listados le siguen cerrados. Una sesión que abre responde `publicToken`, obligatorio en `X-Record-Token` para volver a leerla.
- **La clave pública necesita los scopes.** Dale al consumidor público `onramp:read`, `onramp:write`, `offramp:read` y `offramp:write` (lo emite la plataforma de desarrolladores); sin ellos estas rutas responden `403 insufficient_scope` como antes.
- **`ELDORADO_PUBLIC_REFERRAL_ID` opcional** cobra el uso anónimo aparte de las cuentas (ver **Variables de entorno**).

### Las respuestas nunca nombran a un proveedor

- **Sin migración, sin variable nueva y sin cambios de código:** solo cambió la prosa. Compara con `code`, nunca con un mensaje o una etiqueta.
- **Los mensajes y el contrato dicen qué hace un servicio, nunca quién lo opera:** la ruta cross-chain, el socio fiat, el marketplace P2P, las rutas de swap de Solana y Monad, el puente, el protocolo de vaults, el servicio de pagos protegidos. El motivo propio de un proveedor que se reenvía en un mensaje `provider_error` se limpia de sus nombres y enlaces.
- **Un `503 misconfigured` ya no nombra la variable que falta:** la nombra el log del servidor, con la ruta (`AllExceptionsFilter`).
- **Las etiquetas de `x-cosmos-upstream`** son `Fiat partner`, `Cross-chain route`, `Solana swap route`, `Monad swap route`, `Vault protocol`, `Protected-payments service` (eran `BlindPay`, `NEAR Intents`, `Jupiter`, `Kuru Flow`, `DeFindex`, `Trustless Work`). Las operaciones de `/v1/defindex` llevan la etiqueta `Yield vaults`, sus operation ids son `VaultsController_*` y sus esquemas `VaultDepositDto`, `VaultWithdrawDto`, `VaultSubmitDto`, `VaultBuildEntity`, `VaultSubmitResultEntity`.
- **Campos nuevos junto a los anteriores, que siguen y quedan obsoletos:** `bridgeContract` (`oft`) en `GET /v1/usdt0/routes`, `fees.serviceFeeBps` (`fees.trustlessWorkBps`) en los pagos protegidos, y `fiatReceivers` (`blindpayReceivers`) en los conteos por organización de la consola de la plataforma.
- **Presupuestos renombrados:** `fiat:quota` (era `blindpay:quota`), `vaults:build` y `vaults:submit` (eran `defindex:build`, `defindex:submit`). Sus contadores empiezan de cero con el despliegue.
- **Siguen con el nombre de un proveedor, porque son el contrato:** las rutas `/v1/defindex`, `blindpayId`, los valores `jupiter` / `kuru` de `provider`, los rails `spei_bitso`, `transfers_bitso` y `ach_cop_bitso`, y los campos que pasan tal cual desde las respuestas del socio fiat (`blindpay_bank_details`, `blindpayContractAddress`).

### On-ramp y off-ramp P2P: un plugin nativo nuevo y una tabla

- **La migración `20261105120000_p2p_ramp_sessions`** crea la tabla `p2p_ramp_session`; no
  reescribe nada. Corre `migrate deploy` antes de que sirva el build nuevo.
- **Apagado hasta habilitarlo.** Agrega `eldorado` a `PLUGINS_ENABLED`. No hace falta ninguna
  variable; `ELDORADO_CLIENT_ID` y `ELDORADO_REFERRAL_ID` activan la cotización firme.
- **Presupuestos nuevos:** `onramp-p2p:quote` y `offramp-p2p:quote` (30 por minuto cada uno), `onramp-p2p:session` y `offramp-p2p:session` (20 por
  minuto), por consumer y dirección del cliente.

### Plugins: Sub Rosa preinstalado, escrituras atómicas en storage y límites de concurrencia

- **Sin migración, sin variable nueva.** `sub-rosa` viene en `plugins/`, firmado por
  soporte y desactivado hasta que `PLUGINS_ENABLED` lo nombre; después cada tenant lo
  instala concediendo `payment_intents:read`.
- **`ctx.storage.compareAndSet`** es nuevo: un plugin que lee un registro y lo vuelve
  a escribir ahora puede negarse a sobrescribir una escritura concurrente en vez de
  perder su actualización. `put` no cambia.
- **Las acciones de plugins pueden responder `429 rate_limited`** con `Retry-After: 1`
  cuando un consumer ya tiene 4 en curso, o el proceso 16. El 429 ya estaba
  documentado en ambas rutas (su presupuesto por minuto).
- **`PLUGINS_ALLOW_UNSIGNED=true` ahora necesita `NODE_ENV` en `development` o `test`,
  y `STELLAR_NETWORK` distinto de `public`.** Un `NODE_ENV` sin definir ya no cuenta
  como desarrollo para esto.
- **El arranque rechaza un plugin cuyo `plugin.json` repite una clave, o cuyos
  archivos contienen un carácter de control invisible o bidireccional.** Ejecuta
  `npm run plugins -- check <slug>` en cada plugin que instalaste a mano antes de
  desplegar; los de este repositorio pasan.
- **Se rotó la clave de firma de soporte.** `PLUGIN_SUPPORT_KEYS` tiene una clave
  `cosmos-support` nueva, y `example` y `sub-rosa` están firmados con ella. Un plugin
  firmado con la clave anterior detiene el arranque hasta que soporte lo vuelva a firmar.
- **`npm run plugins -- install` rechaza instalar una versión anterior** salvo que
  reciba `--allow-downgrade`.

### Pagos protegidos: un plugin nativo nuevo, dos tablas y diez eventos de webhook

- **La migración `20261102120000_protected_payments`** crea las tablas
  `protected_payment` y `protected_payment_transaction` y cinco enums, y añade diez
  valores a `WebhookEventType`; no se reescribe nada. Ejecuta `migrate deploy` antes
  de que el build nuevo sirva tráfico.
- **Apagado hasta que se activa.** Agrega `trustless-work` a `PLUGINS_ENABLED` y
  configura al menos `TRUSTLESS_WORK_API_KEY_*` y `TRUSTLESS_WORK_PLATFORM_SECRET_*`
  para una red; sin ellas, sus rutas responden `503 misconfigured` en esa red. La
  cuenta de plataforma necesita XLM (paga cada despliegue) y una trustline de USDC
  (recibe la comisión de cada liberación).
- **APISIX necesita una ruta sin key para el lado del comprador.**
  `/v1/protected-payment-links/*` es `@Public()`, como `/v1/payment-links/*`: sírvela
  como ruta de prefijo sin key-auth, junto a las rutas con key de
  `/v1/protected-payments`. La plataforma para desarrolladores agrega esa ruta y la
  página de checkout (`<payments origin>/protected/<id>`, con el origen tomado de
  `PAYMENT_LINK_CHECKOUT_URL`) en una versión posterior.
- **Eventos de webhook nuevos:** `PROTECTED_PAYMENT_CREATED`, `PROTECTED_PAYMENT_FUNDED`, `PROTECTED_PAYMENT_SHIPPED`, `PROTECTED_PAYMENT_APPROVED`, `PROTECTED_PAYMENT_RELEASED`, `PROTECTED_PAYMENT_DISPUTED`, `PROTECTED_PAYMENT_RESOLVED`, `PROTECTED_PAYMENT_DEADLINE_PASSED`, `PROTECTED_PAYMENT_EXPIRED`, `PROTECTED_PAYMENT_CANCELLED`. Los endpoints
  suscritos a todos los eventos los reciben; un endpoint con una lista explícita no
  los recibe hasta que los agregue.
- **Códigos de error nuevos** `protected_payment_buyer_mismatch` (409) y
  `protected_payment_signature_invalid` (400).
- **Presupuestos nuevos:** `protected-payments:create` (30 por minuto),
  `protected-payments:build` y `protected-payments:submit` (20 por minuto cada uno),
  por consumer y dirección del cliente; en las rutas sin key, por dirección del
  cliente, `protected-payment-links:read` (60), `protected-payment-links:build` (10) y
  `protected-payment-links:submit` (20).
- **DeFindex no cambia:** sus comprobaciones del envelope se movieron a
  `src/stellar/soroban-envelope.ts`, que comparte con este plugin, con las mismas
  reglas y los mismos mensajes.

### DeFindex: el submit queda atado a las construcciones de este servicio y cerrado a la key pública

- **La migración `20261101120000_defindex_transactions`** crea la tabla
  `defindex_transaction` y los enums `DefindexTransactionStatus` y
  `DefindexOperationKind`; no se reescribe nada. Ejecutá `migrate deploy` antes de
  que el nuevo build atienda tráfico.
- **`POST /v1/defindex/submit` retransmite solo una copia firmada de una
  transacción que `POST /v1/defindex/vaults/{vault}/deposit` o `/withdraw`
  construyó para el consumer de la misma API key, en su red, antes de que expire**
  (sus límites de tiempo, 15 minutos como máximo). Cualquier otra cosa:
  `404 not_found` (modificada después de construirla, construida para otra key o
  red, o nunca construida acá), `400 invalid_state_transition` (expirada),
  `400 validation_failed` (sin firma, un fee bump), `409 operation_in_flight` (la
  misma transacción se está enviando). Enviar de nuevo la misma transacción
  devuelve la primera respuesta sin llamar a DeFindex. Un cliente que firma el XDR
  construido sin cambiarlo y lo envía con la misma key, como hace la wallet, no
  necesita cambios.
- **Una construcción se rechaza (`502 provider_error`, registrada en el log con el
  motivo) salvo que el envelope de DeFindex sea la llamada pedida y nada más:** sin
  memo y sin otra precondición que límites de tiempo que cierren dentro de 15
  minutos, una comisión (incluida la de recursos de Soroban) dentro de
  `DEFINDEX_MAX_FEE_STROOPS`, una sola operación, mínimos de depósito dentro del
  `slippageBps` pedido, y una sola entrada de autorización, la de `caller`, para
  exactamente esa llamada (bajo un depósito, solo el vault tomando como máximo los
  montos pedidos de `caller`).
- **La key pública compartida se rechaza en todas las rutas de `/v1/defindex`**
  (`403 insufficient_scope`), y ya no llevan `x-cosmos-public-key`.
- **Un monto demasiado grande es `400 validation_failed`, ya no
  `502 provider_error`:** `amounts` y `shares` son strings enteros no mayores que
  9007199254740991, el mayor que `@defindex/sdk` transporta con exactitud.
- **Presupuestos nuevos:** las dos construcciones comparten `vaults:build` y el
  submit tiene `vaults:submit`, 20 por minuto cada uno por consumer y dirección
  del cliente (`429 rate_limited`). Sus fallas de DeFindex ahora están en el
  contrato (`x-cosmos-upstream`: 502, 503).
- **Variable nueva `DEFINDEX_MAX_FEE_STROOPS`** (por defecto `10000000`, 1 XLM, el
  tope que la wallet ya aplica): lo máximo que una transacción de DeFindex puede
  cobrarle a quien la firma.

### Recuperación fácil: un módulo nuevo, una tabla nueva y `details` en la estructura de error

- **Rutas nuevas** bajo `/v1/wallet/easy-recovery` (`payments:read` /
  `payments:write`, admiten la API key pública compartida): mover un wallet entre
  dos dispositivos, descrito en
  [Recuperación fácil](#recuperación-fácil-mover-un-wallet-entre-dos-dispositivos).
  Ninguna ruta existente cambió, y la ruta que ya existe en el gateway las sirve.
- **La migración `20261028200000_easy_recovery_sessions`** crea la tabla
  `easy_recovery_session` y el enum `EasyRecoveryStatus`; no se reescribe nada.
  Ejecuta `migrate deploy` antes de servir la nueva versión.
- **La estructura de error puede traer `details`**, solo en los códigos que lo
  documentan (hoy `easy_recovery_code_invalid`, con `attemptsLeft`). Un campo
  opcional nuevo: los demás errores no cambian.
- **Sin variables nuevas.** Un sweeper nuevo borra las sesiones vencidas con el
  calendario de `WALLET_AUTH_SWEEP_ENABLED` / `WALLET_AUTH_SWEEP_INTERVAL_MS`,
  bajo su propio advisory lock (`881_015`).

### Pagos: cuándo vio el checkout un enlace; volumen liquidado de los swaps en USD

- **Migración `20261027180000_payment_checkout_seen`:** una columna `checkoutSeenAt` opcional en
  `payment_intent`; no se reescribe nada. Ejecuta `migrate deploy` antes de servir la nueva versión.
- **Los payment intents responden `checkoutSeenAt`:** cuándo leyó el checkout alojado el intent por
  última vez mientras estaba abierto (pendiente o enviado). La página consulta
  `GET /v1/payment-links/{id}` mientras un pagador la tiene abierta, así que un valor de los últimos
  30 segundos indica que alguien está en la página de pago. Se escribe como mucho cada 10 segundos,
  sin tocar `updatedAt`.
- **`GET /v1/summary/series` valora los swaps:** `swaps.buckets[].volumeUsd`,
  `swaps.totals.volumeUsd` (con `unpriced`) y `swaps.previous.volumeUsd`, lo que vendieron los
  swaps completados en USD a los precios actuales de NEAR Intents.
- **El checkout alojado informa la wallet del pagador:** `POST /v1/payment-links/{id}/events`
  (`@Public()`, presupuesto por dirección de cliente) recibe `walletOpened`, `walletClosed` o `sent`,
  y los intents los responden como `checkoutWalletAt`, `checkoutWalletClosedAt` y `checkoutSentAt`.
  Solo informativo: el estado sigue cambiando según la cadena. La migración
  `20261027190000_payment_checkout_events` agrega las tres columnas opcionales.

### Clientes: wallets en varias cadenas en lugar de una cuenta

- **Un cliente tiene wallets** (`wallets`: `chain`, `address`, `label`), las que necesite
  hasta 20, en Stellar, Solana o Monad. `POST /v1/customers` acepta `wallets`; las rutas nuevas
  `POST /v1/customers/{id}/wallets` y `DELETE /v1/customers/{id}/wallets/{walletId}` agregan y
  quitan una. Una wallet pertenece a un solo cliente de un comercio: una que ya tiene otro
  cliente responde `409 customer_wallet_taken` (un código de error nuevo).
- **`account` queda obsoleto, no se elimina.** Las respuestas lo mantienen como la dirección de
  la primera wallet (null sin wallets). Al crear agrega una wallet; en `PATCH` una dirección
  reemplaza la primera wallet (o agrega una) y null la quita, como editaba la única cuenta
  antes. `PATCH` no acepta `wallets`.
- **`payments`, `succeeded` y `total` suman todas las wallets** de un cliente, cada una en su
  cadena y en la red de la key.
- **Migración `20261027120000_customer_wallets`:** una tabla `customer_wallet`; cada `account`
  guardada pasa a ser la primera wallet de su cliente, en la cadena que indica su forma, y
  después se elimina la columna `account`. Si dos clientes de un comercio tenían la misma
  cuenta, la conserva el más antiguo; una cuenta que no se pudo mover se agrega a la `note`
  del cliente como `Previous account: ...`.
- **El pagador de un pago liquidado se busca por wallet y cadena:** un pagador que ya está entre
  las wallets de un cliente no se vuelve a agregar; uno nuevo pasa a ser un cliente automático
  con esa wallet.

### Comisión del comercio: `merchantFee` en los swaps y una columna opcional en siete tablas

- **Nuevo, aditivo:** `merchantFee` en `POST /v1/swaps` (Stellar), `/v1/swaps/quote`,
  `POST /v1/cross-chain-swaps` y su cotización; ver **Comisión del comercio**. Las
  respuestas suman un `merchantFee` que puede ser null (las cotizaciones, junto a `fee`).
  Un pedido sin comisión construye exactamente lo mismo que antes.
- **Migración `20261026150000_merchant_fee`:** una columna JSONB `merchantFee` opcional en
  `payment_intent`, `swap`, `chain_swap`, `cross_chain_swap`,
  `liquidity_pool_operation`, `zk_payment` y `usdt0_transfer`. Sin backfill: las filas
  existentes se leen sin comisión.
- **Nuevo código de error `merchant_fee_unsupported`** (400): una comisión del comercio
  en un swap de Solana o Monad.
- **Los enlaces de pago en Stellar también aceptan `merchantFee`** (`POST
  /v1/payment-intents/tx` y `/pay`; un enlace `pay` necesita un `amount`). Los enlaces de
  Solana y Monad responden `merchant_fee_unsupported`. Las respuestas y el enlace público
  suman `merchantFee`; el enlace público también `payerAccountRequired`.
- **Nueva ruta `POST /v1/payment-links/{id}/transaction`** (`@Public()`): el envelope que
  firma el pagador de un enlace de Stellar con comisión. **Paso de despliegue:** la ruta
  sin clave de APISIX para `/v1/payment-links/*` debe permitir `POST` (y su plugin CORS,
  `POST` con `Content-Type`), o el checkout no puede armarlo.
- **Nueva variable `PAYMENT_LINK_CHECKOUT_URL`** (por defecto
  `https://payments.cosmospay.lat`): adónde apunta el `uri` de esos enlaces.
- **Los enlaces de pago en Solana aceptan `merchantFee`** (con `amount`): el enlace es un
  transaction request de Solana Pay en las nuevas rutas sin clave `GET` / `POST
  /v1/payment-links/{id}/solana-pay` (`@Public()`, presupuesto por dirección), que sirve la
  ruta sin clave de payment-links del gateway. **Nueva variable `PAYMENT_LINK_API_URL`**
  (por defecto `WALLET_AUTH_PUBLIC_BASE_URL`).
- **Los enlaces de pago en Monad aceptan `merchantFee`** con direcciones de depósito: un
  contrato nuevo, `contracts/PaymentSplitForwarder.sol` (artefacto
  `src/evm/payment-split-forwarder.artifact.ts`, compilado por `npm run contracts:compile`
  junto al PaymentForwarder, que no cambia). La migración
  `20261026190000_evm_deposit_merchant_fee` suma `feeWallet` y `merchantFee` a
  `evm_deposit_address` (null en toda dirección existente, que sigue siendo un
  PaymentForwarder).
- **Los swaps en Solana aceptan `merchantFee`**: la transferencia de la comisión se agrega a
  la transacción de Jupiter (`src/solana/solana-message.ts` lee y reescribe una transacción
  v0; las tablas de direcciones se leen por el RPC de Solana). Los swaps en Monad siguen
  respondiendo `merchant_fee_unsupported`.
- **Los pagos privados aceptan `merchantFee`**: una tercera transferencia confidencial a la
  wallet de la comisión. `POST /v1/zk-checkout/{id}/confirm` recibe `merchantFeeTxHash`
  (obligatorio exactamente cuando el pago tiene comisión del comercio); nuevo código de
  error `merchant_fee_transfer_mismatch`; las respuestas suman `merchantFee`, y la vista del
  dueño `merchantFeeTxHash`. La migración `20261026210000_zk_payment_merchant_fee_tx` agrega
  a `zk_payment` un `merchantFeeTxHash` nullable y único.
- **Una comisión del comercio que redondea a nada se rechaza** en toda operación
  (`400 invalid_amount`); en Stellar antes armaba un pago de cero.
- **Las operaciones de liquidez aceptan `merchantFee`** (`POST /v1/liquidity-pools/deposit`
  y `/withdraw`): `bps` de cada activo, un pago por activo en la misma transacción; `fixed`
  se rechaza. Las respuestas y los webhooks suman `merchantFee`, cuyos `amountB` /
  `assetB` son la pata del activo B.
- **Los swaps en Monad aceptan `merchantFee`** cuando `KURU_MERCHANT_FEE_ROUTER` nombra un
  `contracts/MerchantFeeSwapRouter.sol` desplegado (artefacto
  `src/evm/merchant-fee-swap-router.artifact.ts`). **Paso de despliegue:** desplegar el
  bytecode del artefacto seguido de la dirección del router de Kuru Flow como palabra de
  32 bytes, desde cualquier cuenta (el contrato no tiene dueño), y fijar la variable. La
  wallet de ese swap aprueba al router, no a Kuru. Sin ella, los swaps en Monad siguen
  respondiendo `merchant_fee_unsupported`.
- **Las transferencias USDT0 aceptan `merchantFee`** cuando `USDT0_FEE_WRAPPER`
  nombra un `contracts/soroban/usdt0-fee-wrapper` desplegado (wasm commiteado junto al crate,
  fijado por `USDT0_FEE_WRAPPER_WASM_SHA256`). **Paso de despliegue:** el comando
  `stellar contract deploy` de la sección de USDT0, y después fijar la variable. Las
  respuestas suman `merchantFee`. Sin ella, `merchant_fee_unsupported`.
- **Las transferencias USDT0 cobran la comisión del plan** a través del wrapper de
  comisiones (`USDT0_FEE_WRAPPER`, cuyo `send` toma una lista de comisiones): `feeBps` de
  `amount` a `STELLAR_SWAP_FEE_WALLET`, que debe tener trustline de USDT0. La migración
  `20261026230000_usdt0_commission` agrega `feeBps`, `feeAmount` y `feeWallet` a
  `usdt0_transfer`; las transferencias y las cotizaciones los devuelven. Sin el wrapper,
  sin comisión, como antes.

### Los listados siguen la red de la clave; las lecturas del dashboard se cachean

- **Cada listado se limita a la red a la que apunta la clave** (una corrección de
  comportamiento de la API): `GET /v1/payment-intents`, `/v1/swaps` (también con `?chain=`),
  `/v1/cross-chain-swaps`, `/v1/usdt0/transfers`, `/v1/liquidity-pools/operations` y
  `/v1/zk-payments` responden solo las filas de la red de la clave, en la página y en
  `total`, como siempre hizo `/v1/summary`. Una clave de producción ya no ve payment intents
  de la red de pruebas (el dashboard en Producción los listaba), ni una clave sandbox los de
  mainnet. Los swaps de Solana y Monad, los swaps cross-chain y las transferencias USDT0 son
  solo de mainnet, así que una clave sandbox no lista ninguno. Leer una fila por su id no
  cambia.
- **`/v1/summary`, `/v1/summary/series` y `/v1/balances` se reutilizan por consumidor y red
  durante `ANALYTICS_CACHE_TTL_MS`** (10 s por defecto; `0` lo desactiva), y las llamadas
  idénticas que llegan juntas comparten un solo cálculo. Una cifra puede tardar hasta ese
  tiempo en reflejar un pago nuevo, y cada réplica tiene su propia caché. Los logs no se
  cachean.
- **La lista de tokens de NEAR Intents se descarga al arrancar y se renueva en segundo
  plano**: pasado su TTL de cinco minutos se sirve la lista que hay (hasta una hora) mientras
  una sola descarga la reemplaza, así que las cifras en USD y la lista de activos cross-chain
  ya no esperan unos 0,8 s a 1Click cada cinco minutos. `NEAR_INTENTS_TOKENS_PREFETCH=false`
  omite la descarga al arrancar. Sin migración.
- **`GET /v1/summary/series` responde una parte `zkPayments`**: los pagos privados por
  intervalo (`count`, `succeeded`, `expired`, `volume`, `volumeUsd`) y en ambas ventanas
  (también con `fees` y `feesUsd`), en la red de la clave como cada otra parte. Los importes
  son XLM, valuados al precio de XLM; `expired` cuenta un pago pendiente pasado su plazo, como
  lo hace cada lectura de ellos. Aditivo: ningún campo cambió ni se fue. Sin migración.

### Panel: volumen liquidado en USD

- **`GET /v1/summary` y `GET /v1/summary/series` valoran el volumen liquidado en USD.**
  `volume` sigue sumando el monto de cada activo; a su lado `/v1/summary` responde
  `amountUsd` en cada fila de `volume` más `volumeUsd` y `unpriced`, y la serie responde
  `volumeUsd` en cada bucket de pagos y `volumeUsd` y `unpriced` en `totals` y
  `previous`. Es aditivo: ningún campo cambió ni desapareció.
- **Cada activo se valora al precio de referencia actual de NEAR Intents** (su lista de
  tokens, la misma que lee `GET /v1/cross-chain-swaps/assets`, en caché durante minutos):
  una cifra orientativa al precio de hoy, no al del día de cada pago. Un token de mainnet
  se valora solo por su contrato (en Stellar, su código y su emisor), así que un token que
  NEAR Intents no lista cuenta en `unpriced`; un pago del sandbox se valora como su
  homónimo de mainnet (el XLM de testnet al precio del XLM).
- **Los precios nunca hacen fallar el panel.** Si la lista de NEAR Intents no se puede
  leer en 2,5 s (`USD_PRICES_WAIT_MS`), los campos en USD son null (un bucket sin
  actividad sigue en `"0.00"`) y todo lo demás responde como antes. Sin migración ni
  variable nueva; un despliegue que bloquea las llamadas salientes a
  `NEAR_INTENTS_BASE_URL` recibe los campos en USD en null.

### Transferencias de USDT0, y lecturas públicas de un swap

- **Rutas nuevas bajo `/v1/usdt0`** (`swaps:read` / `swaps:write`): USDT0 enviado
  desde Stellar a 21 redes EVM a través del OFT de LayerZero, solo mainnet. Qué hacen
  está en [USDT0 desde Stellar](#usdt0-desde-stellar-layerzero). Ninguna respuesta
  existente cambió.
- **`GET /v1/swaps/{id}` y `GET /v1/cross-chain-swaps/{id}` ahora admiten la key
  pública compartida, con un token de registro**, para que un swap hecho sin cuenta
  pueda seguir su propio estado. Un create con esa key ahora responde `publicToken`;
  las dos lecturas, `GET /v1/usdt0/transfers/{id}` y
  `POST /v1/usdt0/transfers/{id}/submit` lo requieren en `X-Record-Token` (o responden
  `404`). **No es un cambio incompatible:** `POST /v1/swaps/{id}/submit` y
  `POST /v1/cross-chain-swaps/{id}/deposit`, que la wallet ya llama con la key pública,
  rechazan un token incorrecto pero siguen aceptando uno ausente, con un aviso de uso
  obsoleto en el log. Las wallets deberían empezar a enviar `X-Record-Token` con el
  token de la respuesta del create; cuando lo hagan, configura
  `PUBLIC_RECORD_TOKEN_REQUIRED_ON_LEGACY=true` y esas dos rutas también lo
  requerirán. Las keys reales no se ven afectadas, y `GET /v1/swaps` y
  `GET /v1/cross-chain-swaps` siguen cerradas a la key pública. Paso de despliegue:
  agrega `X-Record-Token` a `allow_headers` del CORS del gateway.
- **La migración `20261025210000_usdt0_transfers`** crea la tabla `usdt0_transfer` y
  el enum `Usdt0TransferStatus`; no se reescribe nada. Ejecuta `migrate deploy` antes
  de que el build nuevo sirva tráfico.
- **Variable nueva `STELLAR_RPC_URL_MAINNET`**, opcional: el RPC de Soroban de mainnet
  de Stellar. Sin definir, el servicio usa el endpoint público de Gateway.fm, que tiene
  límite de tasa; en producción configura el de un proveedor.
- **`GET /v1/summary/series` cuenta las transferencias de USDT0 como swaps** de un
  tipo nuevo, `usdt0` (en `swaps.totals.byKind` y en cada cifra de swaps), y responde
  `buckets` también para las operaciones de liquidez y las entregas de webhooks; ver la
  nota de la serie más abajo. Las transferencias de USDT0 todavía no emiten ningún
  evento de webhook.

### Swaps: la transacción agrega la trustline que le falta a su source

- **`POST /v1/swaps` en Stellar ya no rechaza un `source` que no confía en el
  activo que compra.** Cuando el destino es el `source` (el caso por defecto), el
  sobre empieza con un `changeTrust` para ese activo, antes del pago de la comisión
  y del path payment, y una sola firma cubre ambos. Antes respondía
  `400 trustline_missing`. Un `destination` distinto sin la trustline se sigue
  rechazando con `400 trustline_missing`, y el mensaje ahora dice que solo esa
  cuenta puede agregarla (lo mismo para el `recipient` Stellar de un swap
  cross-chain).
- **Campo nuevo `trustline` en la respuesta** (`{ code, issuer }` o `null`) en el
  swap que devuelven la creación, la lectura individual y el submit: el activo para
  el que la transacción agrega una trustline. Se lee del sobre guardado, así que los
  swaps construidos antes de esta versión responden `null` y un replay idempotente
  responde exactamente como la primera llamada. `GET /v1/swaps` no lo incluye, igual
  que `qr`.
- **Rechazo nuevo `400 insufficient_balance`** cuando agregar esa trustline dejaría
  al `source` por debajo de su nuevo saldo mínimo (una reserva base más de 0.5 XLM)
  después de los XLM que envía el swap y la comisión de red. La verificación de
  saldo de un depósito de liquidez ahora también cuenta los patrocinios y los XLM
  que retienen las ofertas abiertas, como lo hace la red.
- **`POST /v1/payment-intents/tx` rechaza un activo emitido en el que su
  `destination` no confía** con `400 trustline_missing` (documentado antes, nunca
  aplicado), y para saberlo lee la cuenta del destino en Horizon. Sin migración ni
  variables nuevas.

### Pagos privados: un módulo nuevo, una tabla nueva y un evento de webhook

- **Rutas nuevas** bajo `/v1/zk-payments` (`payments:read` / `payments:write`) y la
  ruta sin key `/v1/zk-checkout` (`@Public()`): pagos confidenciales sobre el token
  confidencial de Cosmos Pay, por ahora solo en testnet. Qué hacen está en
  [Pagos privados](#pagos-privados-montos-confidenciales-en-stellar). Ninguna respuesta
  existente cambió.
- **La migración `20261025180000_zk_payments`** crea la tabla `zk_payment` y el enum
  `ZkPaymentStatus`, y añade `ZK_PAYMENT_SUCCEEDED` a `WebhookEventType`; no se
  reescribe nada. Ejecuta `migrate deploy` antes de que el build nuevo sirva tráfico.
- **Evento de webhook nuevo `ZK_PAYMENT_SUCCEEDED`**, durable como los demás eventos
  de liquidación. Un endpoint suscrito a todos los eventos lo recibe; uno con una
  lista explícita no, hasta que se le agregue el evento.
- **Variables nuevas**, todas opcionales: el conjunto `ZK_PAYMENTS_TESTNET_*` activa
  la funcionalidad para las keys `dev` (`npm run zk:deploy-testnet` lo escribe), y el
  arranque rechaza un conjunto configurado a medias. `ZK_PAYMENTS_MAINNET_*` existe y
  sigue sin definir.
- **Dependencia nueva** `stellar-confidential-token-sdk`, fijada a un commit de su
  repositorio de GitHub (no está en npm); `npm ci` construye su `dist/` mediante su
  script `prepare`. El servidor la carga de forma diferida, en la primera solicitud
  de pago privado.
- **Paso de despliegue:** agrega `/v1/zk-checkout/*` a la ruta sin key de APISIX, con
  CORS para `GET` y `POST`, exponiendo `Retry-After` y `ratelimit-*`, como para
  `/v1/payment-links/*`.

### Clientes: una cuenta en cualquier cadena, y estadísticas en la red de la key

- **`account` en `POST /v1/customers` y `PATCH /v1/customers/{id}` acepta una dirección
  de Solana o de Monad** además de una cuenta de Stellar, distinguidas por su forma. Una
  dirección de Monad se guarda con checksum EIP-55, como las intenciones de pago registran
  a un pagador de Monad. Una cuenta de Stellar ahora debe pasar su checksum StrKey: un
  texto `G...` que solo lo parecía, y que el patrón anterior dejaba pasar, se rechaza con
  `400`. Sin migración: las cuentas guardadas no cambian.
- **`payments`, `succeeded` y `total` en `GET /v1/customers` cuentan solo la red a la
  que apunta la key** (`prod` → `public`, `dev` → `testnet`), y encuentran al pagador
  en cualquier cadena. Antes sumaban ambas redes, así que la lista de una key de sandbox
  mostraba pagos de mainnet; las cifras pueden bajar para un consumer que cobra en las dos.

### Series del dashboard: swaps, liquidez y webhooks junto a los pagos

- **Nueva ruta `GET /v1/summary/series`** (`payments:read`; `period` es `day`, `week`,
  `month` o `year`): las cifras que grafica el resumen del dashboard, en 30 días, 12
  semanas, 12 meses o 5 años de buckets en UTC (las semanas empiezan el lunes, un bucket
  sin actividad es un cero), con los totales de la ventana y los de la ventana
  inmediatamente anterior, para el crecimiento. Los pagos llevan su volumen liquidado y
  sus pagadores distintos; los swaps de todo tipo se cuentan por bucket y se dividen por
  tipo (`dex` para el DEX de Stellar, `chain` para Jupiter y Kuru Flow, `crossChain`
  para NEAR Intents, `usdt0` para USDT0 enviado desde Stellar a través de LayerZero);
  las operaciones de liquidez (`liquidity.buckets`: `count`, `succeeded`, `failed`) y
  las entregas de webhooks (`webhooks.buckets`: `deliveries`, `failed`) también se
  cuentan por bucket, en los mismos buckets, además de sus totales de la ventana. Solo
  agrega en Postgres: sin migración, sin variable nueva, y ninguna respuesta existente
  cambió.
- **Cada cifra tiene el alcance de los propios datos de la key.** Pagos, swaps y
  operaciones de liquidez son los del consumer en la red a la que apunta su key
  (`prod` → `public`, `dev` → `testnet`), así que una key de sandbox no cuenta ningún
  swap de Solana, Monad ni entre redes, ni ninguna transferencia de USDT0: esos corren
  solo en mainnet. Las entregas de
  webhooks son las del consumer en todos sus endpoints, porque un endpoint no pertenece
  a ninguna red. `GET /v1/swaps`, `GET /v1/cross-chain-swaps` y
  `GET /v1/liquidity-pools/operations` no filtran por red, así que sus totales pueden
  ser mayores que los de la serie.
- **Exitoso, fallido y en curso son una tabla por modelo** en
  `src/analytics/analytics.constants.ts`: un swap u operación fallido o expirado cuenta
  como fallido, y también un swap entre redes reembolsado; una transferencia de USDT0
  entregada cuenta como exitosa; todo lo que no es final está en curso. Un valor nuevo
  de `SwapStatus`, `CrossChainSwapStatus` o `Usdt0TransferStatus` no compila hasta que
  se mapea ahí.

### Swaps entre redes: todas las redes de NEAR Intents, y un `depositUri` nullable

- **`originChain` y `destinationChain` aceptan 35 ids de red**: `stellar`, `solana`
  y `monad` como antes, y los códigos de 1Click para el resto (`eth`, `base`, `arb`,
  `op`, `bsc`, `pol`, `avax`, `gnosis`, `bera`, `scroll`, `xlayer`, `abs`, `plasma`,
  `hood`, `hypercore`, `btc`, `ltc`, `doge`, `bch`, `dash`, `zec`, `xrp`, `tron`,
  `ton`, `near`, `sui`, `aptos`, `movement`, `starknet`, `cardano`, `aleo`, `fogo`).
  Las solicitudes existentes y las filas guardadas no cambian; `recipient` y
  `refundTo` se validan contra la red nombrada, y el enum de redes crece en cada
  respuesta de swaps entre redes.
- **`depositUri` puede ser `null`** en las respuestas de swaps entre redes y en los
  webhooks `CROSS_CHAIN_SWAP_*`, en una red sin estándar de enlace de billetera;
  `qr` codifica entonces `depositAddress`. Un cliente que abre `depositUri` sin
  comprobarlo debe manejar `null`.
- **Un par dentro de una misma red se cotiza en todas las demás redes** (`eth` →
  `eth`). Stellar, Solana y Monad siguen respondiendo `400` y remiten a `/v1/swaps`.
- **`GET /v1/cross-chain-swaps/assets` lista los tokens de todas las redes**, cada
  uno con dos campos nuevos: `chainName` y `priceUsd` (solo indicativo, de unos
  minutos de antigüedad como mucho, nunca se usa para cotizar). Un cliente que
  rechaza campos de respuesta desconocidos debe regenerarse desde el contrato.
- **La migración `20261025120000_cross_chain_deposit_uri_nullable`** quita el
  `NOT NULL` de `cross_chain_swap.depositUri`; no se reescribe nada. Ejecuta
  `migrate deploy` antes de que el nuevo build reciba tráfico: escribe `null` ahí.

### Intenciones de pago: un diseño de checkout por intención

- **Nuevo campo opcional `checkoutTheme`** (`classic`, `split`, `ticket` o `card`)
  en `POST /v1/payment-intents/tx`, `POST /v1/payment-intents/pay` y
  `PATCH /v1/payment-intents/{id}`, y en cada respuesta de intención de pago y en
  `GET /v1/payment-links/{id}`. Es aditivo: una solicitud sin él se comporta como
  antes, y toda intención existente responde `classic`. Un cliente que rechaza
  campos de respuesta desconocidos debe regenerarse desde el contrato.
- **La migración `20261024120000_payment_intent_checkout_theme`** agrega una
  columna nullable, `payment_intent.checkoutTheme`; no se reescribe nada. Ejecuta
  `migrate deploy` antes de que el nuevo build reciba tráfico: cada lectura de
  intenciones de pago selecciona la columna.

### Enlaces de pago: una lectura pública para páginas de checkout alojadas

- **Nueva ruta `GET /v1/payment-links/{id}`** (`@Public()`): una intención de pago
  tal como puede verla quien paga, para el checkout en
  `https://payments.cosmospay.lat/<id>`. Qué devuelve, y por qué, está en API. Sin
  migración, sin variable nueva, y ninguna respuesta existente cambió.
- **Paso de despliegue:** agrega `/v1/payment-links/*` a la ruta sin key de APISIX
  (sin `key-auth`) y permite `https://payments.cosmospay.lat` en el plugin CORS de
  esa ruta para `GET`, exponiendo `Retry-After` y `ratelimit-*`. Sin la ruta la
  página recibe `401`; sin CORS el navegador descarta cada respuesta.

### `X-Cosmos-Internal` debe llevar un MAC del secreto del gateway

- **Un `X-Cosmos-Internal: 1` sin más se rechaza.** `/v1/admin` responde `403 admin_console_only`, y quien llama ya no se trata como interno en ningún sitio: se le aplican los límites de tasa por consumidor y sus filas del registro de solicitudes no se marcan. El header lleva ahora `v1.<unix seconds>.<hex>`, un HMAC-SHA256 firmado con `APISIX_GATEWAY_SECRET` y aceptado dentro de los cinco minutos del reloj del servidor (`src/admin/console-marker.ts`).
- **Los scripts de operaciones que llaman a `/v1/admin` directamente deben generar el marcador en cada llamada.** El fragmento `openssl` + `curl` al final de la entrada de `ADMIN_API_CREDENTIALS`, más abajo, lo hace.
- **Desplegar juntos el servicio y la plataforma para desarrolladores.** Ahora es la consola la que genera el marcador. Una consola antigua contra este servicio recibe `403` en cada llamada de administración; una consola nueva contra un servicio anterior sigue funcionando, porque el servicio anterior admite cualquier valor salvo `0`, `false`, `no` y `off`. Si no pueden salir a la vez, desplegar primero la plataforma para desarrolladores.
- **Ninguna variable de entorno nueva.** El MAC se firma con `APISIX_GATEWAY_SECRET`, que el servicio y la consola ya comparten.

### Campos de receptor y consultas de listas de admin más estrictos

- **`POST /v1/kyc/receivers` y `PUT /v1/kyc/receivers/{id}` rechazan con `400` los campos de identidad mal formados.** `country` e `id_doc_country` (en el nivel superior y en `owners[]`) deben ser códigos ISO 3166-1 alfa-2 en mayúsculas (`US`, no `us` ni `USA`); `date_of_birth` (en el nivel superior y en `owners[]`) y `formation_date` deben ser fechas-hora ISO 8601 con desfase (`1985-04-12T00:00:00.000Z`, no `1985-04-12`); `owners[].ownership_percentage` debe ser un número de 0 a 100; `website` debe ser una URL `http`/`https` absoluta sin credenciales. Antes cada uno se guardaba tal cual y fallaba en BlindPay solo al habilitar el receptor, después de la revisión.
- **Las consultas de las listas de `/v1/admin` se validan.** Un `status` desconocido para esa lista, un `take` fuera de 1–200, un `skip` negativo o un parámetro que la ruta no acepta ahora es `400`; un `status` inválido llegaba antes a la base de datos y volvía como `500`. Los valores por defecto no cambian (`take=50`, `skip=0`).
- **Las lecturas de admin de receptores, payins y payouts devuelven una lista explícita de campos.** Los campos son los que se devolvían antes; una columna añadida más adelante a esas tablas ya no se devuelve hasta que se incluya en la lista.

### BlindPay: filas antes de la llamada al proveedor, y una sola finalización por pago

- **La migración `20261006120000_blindpay_pending_rows`** hace anulables
  `payin.blindpayId` y `payout.blindpayId`, añade `executionKey` (único) y
  `lastCheckedAt` a ambas tablas, y añade `environment`, `blindpayId`, `appliedAt` y
  `lastAttemptAt` a `blindpay_webhook_event`. Las filas de entrega existentes se
  marcan como aplicadas.
- **Ninguna respuesta cambia de forma.** Las filas que aún esperan un id del
  proveedor (`pending_provider`, `provider_unconfirmed`) no las devuelven las rutas
  del tenant; las listas de administración `/v1/admin/payins` y `/v1/admin/payouts`
  las muestran, con `blindpayId: null`.
- **`PAYIN_COMPLETED` y `PAYOUT_COMPLETED` se deduplican** como los demás eventos
  terminales: una segunda finalización con un `svix-id` nuevo ya no produce un
  segundo evento con un `evt_` nuevo. Los demás eventos de BlindPay se reemiten solo
  cuando la fila cambió de verdad.
- **El reconciliador de BlindPay corre con el observador de liquidación**
  (`OBSERVER_ENABLED`); apagar el observador también lo apaga.

### Payment intents: una transacción liquida un solo intent, entre todos los tenants

- **La migración `20261006130000_payment_settlement`** añade `payment_settlement` y la rellena a partir de cada intent SUCCEEDED. Donde un mismo hash ya liquidó varios intents, el más antiguo conserva la reclamación; el archivo de la migración incluye la consulta que lista los demás para revisarlos.
- **Una transacción que ya liquidó un payment intent — de cualquier consumer — ya no liquida otro.** `POST /v1/payment-intents/{id}/validate` y `PATCH /v1/payment-intents/{id}` con `status: SUCCEEDED` responden `409 transaction_already_settled` y dejan el intent como estaba. El destino no está ligado a un consumer y el memo lo elige quien llama, así que otro tenant — o cualquier llamante con la clave pública compartida — podía copiar un intent término a término y quedar liquidado con la transacción de su pagador. El observer trata esa coincidencia como ausencia de pago: el intent sigue PENDING y expira sin pagar.
- **El pago va al intent más antiguo que paga.** Un intent recibe el mismo `409 transaction_already_settled` cuando la transacción también paga un intent más antiguo de otro consumer, así que una copia hecha después del original pierde aunque su liquidación se ejecute primero, y el original se liquida en su siguiente pasada. Una copia hecha ANTES del original gana, pero solo mientras sigue abierta: un intent EXPIRED no supera a nadie, así que cuando la copia expira el original se liquida. Crearla exige conocer de antemano el memo del original, así que deja que este servicio genere los memos (omite `memo`) en lugar de enviar memos predecibles como números de pedido. La otra cara de la regla: un pago que llega después de que el original expiró puede ir a una copia más reciente que no haya expirado. En Monad también cubre una copia pagada en la dirección de depósito de otro intent, cuyo pago el reenvío del relayer liquidó con otro hash. Solo un rival que la cadena confirma como pagado rechaza una liquidación, nunca la cantidad de rivales, y un rival debe describir el mismo pago (memo, destino, activo e importe en Stellar). **Monad sin relayer es la excepción:** un pago directo no lleva nada propio del intent — destino, token e importe son públicos —, así que dos intents en modo directo para la misma dirección e importe son indistinguibles y no se ordenan por antigüedad; el primero en liquidarse se queda el pago. Usa las direcciones de depósito del relayer en Monad y memos generados por el servicio en Stellar.
- **`DELETE /v1/payment-intents/{id}` responde `409 operation_in_flight`** cuando el estado del intent cambia entre su lectura y el borrado, normalmente porque se acaba de pagar. Antes lo borraba igualmente.

### Inicio de sesión de la wallet: los firmantes de una wallet recuperada siguen a `STELLAR_NETWORK`

- **`WALLET_AUTH_SIGNERS_HORIZON_URL` ahora usa por defecto el Horizon de `STELLAR_NETWORK`** (`STELLAR_HORIZON_URL_PUBLIC` / `STELLAR_HORIZON_URL_TESTNET`, o el de SDF), y no siempre el de la red pública. Se consulta cuando una wallet recuperada por SEP-30 firma `POST /v1/wallet/auth/finish` con la clave que reemplazó a su clave maestra. En un despliegue en testnet la consulta iba a mainnet, no encontraba la cuenta, y el inicio de sesión de toda wallet recuperada respondía `400 wallet_signature_invalid`.
- **`WALLET_RECOVERY_SPONSOR_NETWORK_PASSPHRASE` y `WALLET_RECOVERY_SPONSOR_HORIZON_URL` también la siguen**, para que el sponsor lea la cuenta en el mismo ledger.
- **Paso de despliegue:** `STELLAR_NETWORK` vale `testnet` por defecto. Un despliegue que sirve wallets de mainnet y la deja sin definir (las API keys eligen la red en cada request) ahora debe definir `STELLAR_NETWORK=public`, o estas tres variables, de forma explícita. Si no, las wallets de mainnet recuperadas ya no pueden iniciar sesión, y un sponsor configurado arma transacciones de testnet.
- **Siempre se consulta un solo ledger.** Consultar los dos permitiría que una clave agregada a la misma dirección en la otra red firme por esta.

### Respaldos de la wallet: una puerta de recuperación por email, en manos de los dos servidores de recuperación

- **La migración `20261004120000_recovery_backup_shares`** añade `recovery_backup_share`. Solo
  la escribe un servidor de recuperación (`RECOVERY_ROLE`); aplica la migración en ambos.
- **Rutas nuevas en los servidores de recuperación:** `PUT`, `GET` y `DELETE /v1/sep30/shares/{address}`,
  `@Public()` como el resto de SEP-30 y servidas desde la misma ruta sin clave. La wallet parte
  una clave aleatoria en dos, entrega una mitad a cada servidor con el token SEP-10 de la cuenta
  y sella la clave de datos del respaldo bajo la clave completa como una puerta `recovery`.
  Probar el email ante AMBOS servidores (el ID token de Authentik, o el código que envía cada
  servidor) devuelve las dos mitades: el respaldo se abre y la persona pone una contraseña
  nueva. La semilla — y la dirección en cada cadena — sobrevive, a diferencia de SEP-30, que
  solo recupera la cuenta de Stellar.
- **La confianza que añade:** un servidor solo guarda ruido aleatorio. Los dos juntos, o quien
  controle el buzón Y consiga que ambos servidores lo acepten, pueden abrir un respaldo que
  tenga esta puerta. Despliega los dos en infraestructura separada y con remitentes `MAIL_*`
  distintos, como SEP-30 ya exige.
- **`GET /v1/sep30/shares` (sin dirección) lista todas las mitades archivadas bajo el correo
  probado**, paginado por `after` como `GET /v1/sep30/accounts`. Quien respaldó varias wallets con
  un mismo correo olvida la contraseña de todas a la vez; ahora una prueba por servidor devuelve
  todos los respaldos y no solo el más reciente. Solo con un token de identidad: el token SEP-10 de
  una cuenta recibe `403`, porque ya alcanza su única mitad por dirección.
- **`isBackupBox` acepta una ranura `recovery` en una caja `v: 4`**, junto a al menos una ranura
  de contraseña o de passkey. Se rechaza una caja cuya única puerta sea `recovery`.
- **El código por email de un servidor de recuperación** ahora también llega a un buzón que
  solo guarda allí una mitad de respaldo.

### Swaps en Solana y Monad: `chain` en `/v1/swaps` y una tabla nueva

- **La migración `20261003120000_chain_swaps`** agrega la tabla `chain_swap`. No
  cambia nada existente: `/v1/swaps` sin `chain` responde byte a byte como antes.
- **`/v1/swaps` acepta `chain`** (`stellar` | `solana` | `monad`) en los cuerpos de
  quote y create, y como parámetro del listado. Para Solana y Monad, create, la
  lectura individual y submit responden un `ChainSwapEntity` (`oneOf` en el contrato).
- **`POST /v1/swaps/{id}/submit`:** `signedXdr` ya no es obligatorio cuando se envía
  `signedTransaction`. Un swap de Stellar lo sigue necesitando, con el mismo mensaje.
- **`/v1/cross-chain-swaps` ahora rechaza todo par en la misma red** — antes cotizaba
  Solana → Solana y Monad → Monad por NEAR Intents — y remite a `/v1/swaps`.
- **Que un nodo de Solana o Monad rechace una transmisión es `400 transaction_rejected`**,
  ya no `502 provider_error`. Incluye al relayer del reenviador de depósitos de Monad,
  que registra y reintenta como antes.
- **Antes de habilitarlo:** configura `SOLANA_SWAP_FEE_WALLET` y crea su cuenta de
  tokens para cada mint de salida que esperes, configura `MONAD_SWAP_FEE_WALLET` y
  consigue una `KURU_API_KEY` para volumen de producción.

### Swaps entre redes: un módulo nuevo, una tabla nueva y seis eventos de webhook

- **La migración `20261002120000_cross_chain_swaps`** agrega la tabla
  `cross_chain_swap` y añade seis valores a `WebhookEventType`:
  `CROSS_CHAIN_SWAP_CREATED`, `_UPDATED`, `_SUCCEEDED`, `_REFUNDED`, `_FAILED`,
  `_EXPIRED`. No se reescribe nada existente.
- **Rutas nuevas bajo `/v1/cross-chain-swaps`**, que reutilizan los scopes
  `swaps:read` / `swaps:write`; la clave pública compartida llega a assets, quote,
  create y deposit, nunca a las dos lecturas.
- **Antes de habilitarlo:** configura `NEAR_INTENTS_FEE_RECIPIENT` (una cuenta de
  NEAR) o todo plan con comisión responde `503 misconfigured`, y configura
  `NEAR_INTENTS_API_KEY`, o 1Click agrega su propia comisión y se queda con la mitad
  de la tuya.
- **`provider_error` ahora también es un `400`**: que NEAR Intents rechace una
  cotización ("amount is too low for bridge") es algo que quien llama puede cambiar,
  así que llega como `400 provider_error` con el motivo de 1Click, como ya ocurría con
  un 4xx de BlindPay.
### Backups de wallet: Argon2id y cifrado en reposo

- **Define `WALLET_BACKUP_ENCRYPTION_KEY` antes de desplegar** (`openssl rand -base64 32`);
  el arranque rechaza una puerta de inicio de sesión sin ella. Cada caja guardada se cifra
  de nuevo con ella (AES-256-GCM, ligada a su `chain:address`), así que un volcado, réplica
  o respaldo de la base no es una copia del backup de nadie. Luego ejecuta
  **`npm run backups:reencrypt`** una vez: cifra las filas escritas antes. Rotación: mueve la
  clave vieja a `WALLET_BACKUP_ENCRYPTION_PREVIOUS_KEYS`, define una nueva, ejecuta el script
  y quita la vieja.
- **Se aceptan cajas `v: 4`**: la forma por slots de v3 con una puerta de contraseña Argon2id
  (`kdf: "argon2id"`, `m` ≥ 19 MiB, `t` ≥ 2). El wallet sella cada backup nuevo como v4
  (64 MiB, 2 pasadas) y vuelve a sellar como v4 una caja v2/v3 solo con contraseña al
  restaurarla. v2 y v3 se siguen aceptando y entregando.
- **El wallet pide una contraseña de 12 caracteres** que no sea común; las contraseñas
  existentes siguen funcionando hasta que se cambien.
- **La base de datos en sí** sigue necesitando cifrado en la capa de almacenamiento (disco /
  volumen), respaldos cifrados y acceso limitado a este servicio: la clave en reposo protege
  la columna de backups, no el resto de las filas.

### Backups de wallet: uno por wallet, todos restaurados al iniciar sesión

- **La migración `20261001120000_wallet_backups_per_wallet`** cambia la regla de un backup
  por cuenta a uno por `(chain, address)` dentro de la cuenta. Las filas existentes se
  conservan tal cual.
- **`POST /v1/wallet/auth/oauth/claim` y `email/verify` devuelven `backups`**, todas las
  cajas que guarda la cuenta, de la más nueva a la más vieja. `backup` se mantiene como la
  más nueva y queda obsoleto.
- **`POST /v1/wallet/auth/finish` con un `backup` de otro wallet lo agrega**; ya no responde
  `backup_conflict`. Una caja del mismo wallet reemplaza la suya. `replaceBackup` se acepta
  y se ignora. Hasta 20 wallets por cuenta; el número 21 es `400 wallet_backup_limit`.

### La plataforma para desarrolladores sale del camino de las solicitudes

- **Variables eliminadas:** `WALLET_AUTH_CONSOLE_URL`, `WALLET_AUTH_CONSOLE_SECRET`,
  `RECOVERY_EMAIL_DELIVERY_URL`, `RECOVERY_EMAIL_DELIVERY_SECRET`. Se ignoran.
- **La puerta de email ahora necesita** `MAIL_FROM` + `MAIL_RESEND_API_KEY` / `MAIL_SMTP_*` (un
  remitente verificado en Resend) **y** `APISIX_ADMIN_URL` + `APISIX_ADMIN_KEY`. Sin
  ambos, `GET /v1/wallet/auth/providers` informa `email: false`; un inicio de sesión
  con proveedor completa igual el callback, pero `POST /v1/wallet/auth/finish`
  responde `503 misconfigured` hasta que el par admin esté definido. Cada par se
  define junto o el arranque lo rechaza.
- **Un servidor de recuperación que enviaba códigos por email** define
  `RECOVERY_EMAIL_CODES=true` y su propio `MAIL_*`. `APISIX_ADMIN_KEY` en un servidor
  de recuperación impide el arranque.
- **Nueva ruta `GET /v1/public-key`** (`@Public()`), alimentada por
  `PUBLIC_API_KEY_DEV` / `PUBLIC_API_KEY_PROD`: copia los valores que la plataforma
  emitió para la key pública. Agrega el path a la ruta sin key de APISIX (sin
  `key-auth`), o los wallets reciben `401`.
- **Las keys de wallet viven ahora bajo `cosmos_wallet_<accountId>`**; ver la sección
  de arriba para las cuentas que aprovisionó la plataforma. Las formas de respuesta
  no cambian.
- **`POST /v1/wallet/auth/finish` sin `backup`** conecta el wallet que firma a la cuenta y devuelve sus keys: ya no responde `backup_conflict` cuando la cuenta respalda otro wallet, y ya no mueve el `address` de la cuenta. Con `backup` no cambió nada. Así se conecta ahora a Cosmos Pay un wallet importado desde una semilla.
- **`POST /v1/aliases/{name}/recovery` queda abierto a keys con `payments:write`, incluida la key pública compartida**, y responde solo `{ accepted: true }`: este servicio envía el token por correo él mismo, así que `token`, `email` y `expiresAt` desaparecen de la respuesta y la consola de la plataforma ya no participa (esa ruta ya no devuelve `403 admin_console_only`). Necesita `MAIL_*`; sin él la ruta responde `503 misconfigured`.
- **Sin migración.**

### Solana y Monad; BlindPay y DeFindex pasan a ser plugins nativos

- **La migración `20260930120000_multichain`** añade `chain` (por defecto
  `stellar`) a `payment_intent`, `alias_address`, `alias_challenge`,
  `wallet_account` y `wallet_backup`, más `assetDecimals`, `chainReference` y
  `chainCursor` a `payment_intent`, y amplía el índice único de direcciones de
  alias a `(aliasId, chain, network, address)`. Toda fila existente sigue siendo
  Stellar; no se reescribe nada.
- **BlindPay (KYC, onramp, offramp) y DeFindex solo se sirven cuando
  `PLUGINS_ENABLED` lista `blindpay` / `defindex`.** Un despliegue que tenía sus
  claves configuradas y no añade los slugs pierde `/v1/kyc`, `/v1/onramp`,
  `/v1/offramp`, `/v1/blindpay/webhooks`, `/v1/defindex` y las rutas de BlindPay en
  `/v1/admin` (404), y el arranque registra un aviso con el slug. Configure por
  ejemplo `PLUGINS_ENABLED=blindpay,defindex` antes de desplegar. Por lo demás,
  rutas, scopes, tablas y respuestas no cambian.
- **Las variables de BlindPay se comprueban cuando arranca el plugin**, no en la
  validación del entorno: una instancia a medio configurar sigue impidiendo el
  arranque, pero solo donde `blindpay` está activado.
- **`GET /v1/admin/summary` incluye `fiat` solo con `blindpay` activado**, y
  `GET /v1/admin/consumers` cuenta `blindpayReceivers`, `payins` y `payouts` solo
  entonces. El `volume` del resumen etiqueta una fila de Solana o Monad como
  `<chain>:<asset>`.
- **Campos nuevos en las respuestas** (aditivos): `chain` y `chainReference` en las
  intenciones de pago; `chain` en las direcciones de alias, las resoluciones y las
  filas de by-address; `chain` y `address` en las copias de seguridad de la wallet,
  junto a `stellarAddress`; `chain` en las filas `volume`, `recent` y de saldos del
  panel, que ahora se agrupan por cadena: SOL y MON ya no se suman a XLM.
- **`txHash` acepta la forma de cualquier cadena** en `validate` y `PATCH`, y se
  comprueba contra la cadena de la intención (si no, `400 validation_failed`). Solo
  el hex se pasa a minúsculas; una firma de Solana se guarda tal como llega.
- **La resolución de alias sin `?chain=` devuelve solo direcciones de Stellar.**
- **Variables nuevas**, todas opcionales (RPC públicos por defecto):
  `SOLANA_RPC_URL_MAINNET`, `SOLANA_RPC_URL_DEVNET`, `SOLANA_RPC_TIMEOUT_MS`,
  `MONAD_RPC_URL_MAINNET`, `MONAD_RPC_URL_TESTNET`, `MONAD_RPC_TIMEOUT_MS`,
  `MONAD_LOG_BLOCK_RANGE`. El observador ahora también consulta Solana y Monad para
  las intenciones pendientes en esas cadenas.
- **`/wallet/console/provision` de la plataforma de desarrollo** recibe ahora
  `chain` y `address`, y `stellarAddress: null` en un inicio de sesión de Solana o
  Monad; debe aceptarlo antes de que las wallets ofrezcan esas cadenas.
- **Las direcciones de depósito de Monad** solo se activan con
  `MONAD_RELAYER_PRIVATE_KEY`; la migración también crea `evm_deposit_address`, y
  las intenciones ganan `networkFee`. Sin la clave, las intenciones en Monad se
  comportan como antes (pagando directamente al comercio).
- **Sin cambios en APISIX.**

### Plugins: un módulo nuevo, dos tablas nuevas y dos scopes nuevos

`/v1/plugins` es nuevo; ninguna ruta ni respuesta existente cambió. Al desplegar:

- **La migración `20260929120000_plugins`** crea `plugin_installation` y
  `plugin_record`. Ninguna tabla del core cambia.
- **Los scopes `plugins:read` y `plugins:write` son nuevos.** Las keys existentes no los
  tienen y reciben `insufficient_scope`; concédelos desde la plataforma para
  desarrolladores.
- **Nada corre hasta que `PLUGINS_ENABLED` liste un plugin**, y entonces solo para los
  tenants que lo instalaron. `plugins/example` viene preinstalado y desactivado.
- **`typescript` ahora es dependencia de runtime**: el `index.ts` de los plugins se
  transpila al arrancar. No lo quites de las instalaciones de producción.
- **Define `PLUGINS_SECRET`** antes de habilitar un plugin con ajustes secretos: de lo
  contrario el arranque se niega. `PLUGINS_TRUSTED_KEYS` añade firmantes además de los
  de soporte.
- **Despliega la carpeta `plugins/` junto con el build.** Se lee desde el directorio
  de trabajo al arrancar, al lado de `dist/`; un despliegue que solo copia `dist/` y
  `node_modules/` no sirve ningún plugin, y uno habilitado detiene el arranque.
- **Node debe correr con `--no-node-snapshot` cuando hay un plugin habilitado**: el
  sandbox (`isolated-vm`, un módulo nativo) lo requiere, y si falta el arranque se
  niega. Todos los scripts de npm lo pasan (`start`, `start:prod`, `test`, …); un
  proceso iniciado de otra forma lo necesita en el comando o en `NODE_OPTIONS`.
- **Sin cambios en APISIX:** la ruta comodín ya reenvía `/v1/plugins`.
- **Códigos de error nuevos:** `plugin_not_installed`, `plugin_consent_mismatch`,
  `plugin_rejected`, `plugin_quota_exceeded`, `plugin_failed`.

### Pollar se eliminó

Todo lo que había bajo `/v1/pollar` desapareció — el bridge OAuth (`/v1/pollar/oauth/*`), el
aprovisionamiento de wallets y trustlines (`/v1/pollar/wallets/*`) y `/v1/pollar/users` — junto
con los códigos de error `pollar_identity_required`, `pollar_identity_mismatch` y
`elevated_key_required`, y todas las variables `POLLAR_*`. Esas rutas ahora responden `404`.

- **La migración `20260927120000_remove_pollar`** elimina `pollar_oauth_session` y
  `pollar_user_wallet`. No se puede deshacer: si necesitás ese historial, respaldá las dos
  tablas antes.
- **Borrá las rutas de APISIX para `/v1/pollar/*`**, en especial la del callback sin
  key-auth, y quitá las variables `POLLAR_*` — se ignoran.
- **Las keys pueden seguir teniendo scopes `pollar:*`.** Ya nada los comprueba.
- **Los ids de advisory lock `881_005` y `881_007` quedan retirados** y no se reutilizan.
- **Wallets:** Cosmos Wallet quita cualquier wallet de Pollar del dispositivo la próxima vez
  que arranca. Los fondos siguen en Pollar, en la misma dirección.

### Correcciones de la revisión de seguridad

La mayoría no cambia nada para un llamante que se comporta correctamente; revisar la
columna "Quién lo nota" antes de desplegar.

| Cambio | Quién lo nota | Por qué |
| ------ | ------------- | ------- |
| `POST /v1/aliases/:name/recovery` es **solo para la consola de la plataforma**: una API key recibe `403 admin_console_only`, y la ruta salió del contrato publicado | Quien iniciaba recuperaciones con una API key | La respuesta incluye el token de recuperación, que demuestra el control del buzón del propietario |
| Completar una recuperación sobre un alias `SUSPENDED` es un `404` | Nadie legítimo | Un token emitido antes de una suspensión podía saltarse la retención impuesta por el operador |
| Las rutas `@Public()` (webhook de BlindPay, health) ignoran `X-Consumer-Username` | Dashboards: esas solicitudes ahora se registran como anónimas | Esas rutas no tienen key-auth, así que el header lo ponía el cliente |
| Los rechazos de `AdminGuard` y `ConsoleOnlyGuard` se registran en nivel `warn` | Operadores | Los guards se ejecutan antes del log de acceso, así que las solicitudes rechazadas no dejaban rastro |
| Ambas rutas `POST …/trustlines` comparten un presupuesto de `429` de 20 llamadas cada 10 minutos | Scripts que agregan trustlines de forma masiva | Cada trustline inmoviliza 0.5 XLM de la wallet de fondeo del operador |
| `GET /v1/offramp/payouts/:id` ya no devuelve `raw`, `consumerId`, `receiverId`, `quoteId`, `bankAccountId` ni `updatedAt`; la respuesta de creación de una cuenta virtual ya no devuelve `raw`, `receiverId`, `consumerId` ni `updatedAt` | Quienes leen esos campos | `raw` es el objeto almacenado de BlindPay, con datos bancarios y del beneficiario |
| `POST /v1/kyc/upload` devuelve `400` ante más de 4 campos de texto, un campo de más de 1 KiB, un segundo archivo, o bytes de archivo que no coinciden con el tipo declarado | Nadie que envíe una carga bien formada | Los campos no tenían límite y la verificación de tipo confiaba en el `Content-Type` del cliente |
| `POST /v1/payment-intents/tx` y `/pay`: el mismo memo con cualquier término diferente es `409 idempotency_conflict`. Un reintento idéntico sigue devolviendo la intención almacenada (`2` y `2.0` son el mismo monto) | Quienes reutilizan un mismo memo para pagos distintos | Con la API key pública compartida, un memo que otra persona creó primero devolvía su intención |
| `POST /v1/payment-intents/:id/validate` marca `FAILED` solo ante una tx fallida que sea el pago propio de esta intención; cualquier otra tx fallida es `valid: false` con el estado sin cambios. Una tx que se cerró más de 60 s antes de crearse la intención se rechaza ("Transaction predates this payment intent") — en validate, en `PATCH {status: SUCCEEDED}` y en el observador | Nadie legítimo | Cualquier transacción fallida podía hacer fallar una intención, y un pago antiguo con los mismos términos podía liquidar una nueva |
| `PATCH /v1/payment-intents/:id` que cambia `txHash` en una intención en estado terminal es `400 invalid_state_transition`; un cambio de estado que compite con esa escritura es `409 operation_in_flight` | Nadie legítimo | Podía reescribir la evidencia de liquidación de una intención `SUCCEEDED` |
| El observador de intenciones de pago concilia como máximo 10 intenciones por consumidor en cada ciclo y nunca recorre filas expiradas | Operadores que monitorean el throughput del observador | Un solo consumidor podía retrasar la liquidación de todos los demás tenants |
| `POST /v1/swaps`, `/v1/liquidity-pools/deposit` y `/withdraw`: un `Idempotency-Key` reutilizado con una solicitud diferente — otro memo u otro slippage, la otra red, o una key de depósito reutilizada para un retiro — es `409 idempotency_conflict`. Un replay con un activo, slippage o memo inválido ahora recibe el `400` normal | Clientes que reutilizan una misma key para operaciones distintas | Con la API key pública compartida, alguien podía crear de antemano un envelope bajo una key adivinable y hacer que se devolviera al reintento de otro usuario |
| `POST /v1/liquidity-pools/withdraw` ya no responde `409 operation_in_flight` ante un retiro en curso cuyo número de secuencia la cuenta todavía no usó (un envelope sin firmar o abandonado) | Usuarios de wallets que quedaban bloqueados | Un envelope construido para la cuenta de otra persona podía bloquear indefinidamente los retiros de esa posición |
| El observador de liquidaciones toma como máximo 10 filas por consumidor por tabla en cada ciclo, y `GET /v1/liquidity-pools/positions` lee Horizon mediante un único listado paginado en lugar de una solicitud por pool | Operadores | Un solo consumidor podía retrasar la liquidación de todos los demás, y muchas participaciones en pools implicaban llamadas a Horizon sin límite |
| `GET /v1/onramp/payins/:id` ya no devuelve `receiverId` ni `updatedAt` — la misma forma que devuelve `GET /v1/onramp/payins` | Quien lea esos dos campos en la lectura de un solo payin | El mismo payin podía llegar con dos formas distintas |
| `POST /v1/kyc/upload` con un archivo de más de 10 MiB es `413` con `code: "payload_too_large"`; antes era `internal_error` | Integradores que ramifican según `code` | Es un límite del lado del cliente, no un error del servidor |
| `POST /v1/liquidity-pools/deposit`, `/withdraw`, `GET /v1/liquidity-pools/operations`, `/operations/:id`, `POST /v1/liquidity-pools/operations/:id/submit` y los webhooks `LIQUIDITY_*` ahora incluyen `memo` (el MEMO_ID de quien llama, o `null`). Las operaciones creadas antes de la migración `20260915120000_liquidity_pool_operation_memo` devuelven `null` aunque su envelope lleve uno | Nadie, salvo un cliente que rechace campos desconocidos | El memo solo se guardaba dentro del XDR |
| El contrato publicado de `GET /v1/swaps` y `GET /v1/liquidity-pools/operations` ya no declara `qr` ni `commissionMemo` en los elementos de la lista. Las respuestas no cambian — esos dos campos nunca se enviaban ahí; se obtienen leyendo el elemento individual | Clientes generados a partir del spec OpenAPI | El contrato declaraba los elementos de la lista con la forma de la lectura individual |
| El servicio se niega a arrancar cuando `APISIX_GATEWAY_SECRET` es un placeholder — el valor que `.env.example` traía antes, o cualquier cosa que contenga `replace-with`, `change-me`, `your-secret` o `placeholder` — y `.env.example` ahora lo deja vacío | Despliegues que todavía usan el valor copiado de `.env.example` | Ese valor es público y suficientemente largo para superar el piso de 32 caracteres, así que cualquiera que pudiera alcanzar el servicio podía nombrar cualquier consumidor y llegar a `/v1/admin` |
| El servicio se niega a arrancar cuando `BLINDPAY_WEBHOOK_SECRET` está definido pero su clave (el base64 después de `whsec_`) está mal formada o decodifica a menos de 24 bytes, y `POST /v1/blindpay/webhooks` rechaza toda entrega mientras la clave configurada sea inutilizable | Despliegues con un secreto truncado o mal tipeado, cuyos webhooks de BlindPay ya venían fallando | Node decodifica un base64 inválido a una clave HMAC corta o vacía sin lanzar error, y una entrega firmada con una clave vacía puede ser falsificada por cualquiera |
| `GET /v1/health/readiness` responde una verificación fallida con el envelope de error estándar (`error: "Service Unavailable"`); antes ponía el reporte de salud, mensaje de error de la base de datos incluido, en `error` | Sondas que leen el reporte del cuerpo en lugar del código de estado | La ruta es `@Public()`, y el mensaje de Prisma nombra el host y el usuario de la base de datos |
| `POST /v1/onramp/receivers/:id/virtual-accounts` es `403 account_disabled` cuando el receiver, o el receiver dueño de `blockchain_wallet_id`, está deshabilitado | Nadie legítimo | Era la única operación fiat que el kill switch no cubría: una cuenta deshabilitada todavía podía abrir un nuevo riel de depósito |
| `POST /v1/swaps/:id/submit` y `POST /v1/liquidity-pools/operations/:id/submit` verifican el envelope antes que cualquier otra cosa: un cuerpo que no se puede parsear, que no es el envelope de la fila, o que no lleva firmas, es `400 validation_failed` sea cual sea el estado de la fila. Un `signedXdr` arbitrario ya no devuelve una fila `SUCCEEDED`, y una fila `EXPIRED` responde a un cuerpo que no coincide con `validation_failed` en lugar de `invalid_state_transition` | Clientes que enviaban el `xdr` sin firmar y dependían del rechazo `tx_bad_auth` | Las firmas no cambian el hash de una transacción, así que el envelope sin firmar podía retransmitirse y rechazarse en bucle, y bajo la key pública compartida el id de una fila por sí solo permitía leer una fila ya liquidada |
| Ambas rutas de submit rechazan un envelope que superó sus límites de tiempo (`400 invalid_state_transition`, no se transmite; el observador igual lo liquida si llegó a la red) y una fila `FAILED` que ya se reenvió 3 veces (`400 invalid_state_transition`: hay que construir una nueva). Un reintento después de `503 provider_unavailable` no cuenta | Clientes que reintentan el submit en bucle: deben detenerse ante `invalid_state_transition` | Cada reenvío rechazado era una nueva presentación a Horizon y un nuevo evento de webhook terminal, sin ningún límite |
| Un submit rechazado se contrasta con el ledger antes de registrarse. Una transacción que ya está on-chain y fue exitosa (la wallet la transmitió por su cuenta y el reenvío volvió con `tx_bad_seq`) responde `SUCCEEDED` y dispara `*_SUCCEEDED`; una de la que el ledger todavía no puede dar cuenta responde `submitted: false` con `status: "SUBMITTED"` y queda en vuelo para el observador. El observador además vuelve a revisar las filas `FAILED` creadas en las últimas 24 horas y promueve la que se liquidó, disparando `*_SUCCEEDED` después del `*_FAILED` anterior | Clientes que leen `submitted: false` como definitivo: revisen `status`, y traten un `*_SUCCEEDED` posterior a un `*_FAILED` del mismo recurso como una corrección | Un swap o depósito liquidado podía quedar `FAILED` para siempre, sin webhook de éxito y, en un depósito, sin base de costo |
| Ambas rutas de submit permiten 20 llamadas por minuto por consumidor y dirección del cliente, en cupos separados (`429 rate_limited`) | Wallets detrás de un mismo NAT que comparten la key pública | Las rutas aceptan la key pública compartida, y cada llamada puede transmitir a Horizon |
| `GET /v1/webhooks`, `GET /v1/webhooks/:id` y `PATCH /v1/webhooks/:id` devuelven solo los campos documentados del endpoint; `POST /v1/webhooks` y `POST /v1/webhooks/:id/rotate-secret` devuelven esos más `secret`. `consumerId`, `previousSecret` y `previousSecretExpiresAt` salieron de las cinco | Quienes leen esos campos | `previousSecret` es un secreto de firma que un integrador todavía podría aceptar, y una key con solo `webhooks:read` podía leerlo |
| Un token de recuperación que no coincide con ninguna recuperación vigente del alias ya no cuenta en su contra. Un token vigente consume un intento en cada presentación, incluida una cuyo desafío o firma luego falle; al quinto es `400 alias_recovery_invalid` | Nadie legítimo | Los nombres de alias son públicos, así que cinco tokens al azar desde cualquier key agotaban toda recuperación que la consola iniciara |
| `POST /v1/aliases/:name/recovery/complete` (10 cada 10 min), `POST /v1/aliases/challenges` (30), `POST /v1/webhooks/:id/ping` (20) y `POST /v1/webhooks/:id/deliveries/:deliveryId/redeliver` (30) son `429 rate_limited` al superar el presupuesto, por consumidor y dirección del cliente | Scripts que repiten estas rutas en bucle | Cada llamada guarda una fila, prueba un token de recuperación, o envía solicitudes a una URL que eligió quien llama |
| `PATCH /v1/payment-intents/:id` exige que `txHash` sea un hash de transacción de Stellar en hex de 64 caracteres (cualquier otra cosa es `400`) y lo guarda en minúsculas; `POST /v1/payment-intents/:id/validate` convierte el suyo a minúsculas también. Un hash es único entre las intenciones de un consumidor, en lugar de entre todos los tenants, y un hash que ya está en otra de tus intenciones es `409 idempotency_conflict` (antes era `500`) | Llamantes que envían hashes de relleno o truncados | Cualquier tenant podía dejar el hash de transacción de otro tenant en una intención propia; la liquidación del otro tenant entonces chocaba con el índice global, respondía `500`, y la intención pagada expiraba sin `PAYMENT_INTENT_SUCCEEDED` |
| Una intención `EXPIRED` pasa a `SUCCEEDED` cuando su pago se verifica on-chain: por el observador, que ahora revisa la cadena antes de expirar, o por `POST /v1/payment-intents/:id/validate` y `PATCH {status: SUCCEEDED}`, que responden `200` en lugar de `400 invalid_state_transition`. `PAYMENT_INTENT_SUCCEEDED` puede seguir a la actualización que emitió `EXPIRED` | Consumidores de webhooks que tratan `EXPIRED` como estado final | La expiración nunca miraba la cadena, y el verificador leía solo los 50 pagos más recientes al destino, así que un pago tardío o enterrado dejaba una intención pagada `EXPIRED` para siempre |
| Las respuestas de swaps, operaciones de liquidity pools, payment intents y customers devuelven solo sus campos documentados, más `expiresAt` en swaps y payment intents, ahora documentado. `consumerId` y la contabilidad de liquidación (`settlementEpoch`, `lastCheckedAt`, `notFoundStreak`, `sharesReceived`, `settledAmountA`/`B`, `horizonCursor`) ya no se envían | Quienes leían esos campos | Son internos, y varias de estas rutas son accesibles con la key pública compartida |
| `PATCH /v1/kyc/receivers/:id` sobre un receiver que ya existe en BlindPay es `403 kyc_review_required` para cualquier campo salvo `external_id` e `image_url`, a menos que la key sea elevada (`X-Consumer-Role: admin`) | Integradores que corrigen la identidad de un receiver activo con una key de tenant: hay que pasarla por el revisor | El `PUT` enviaba datos de identidad nunca revisados directamente a un proveedor regulado, mientras la misma edición antes de habilitarlo vuelve a revisión |
| Las rutas de BlindPay usan la instancia del entorno de la key: las keys `prod` la de las variables `BLINDPAY_*` sin sufijo, las keys `dev` la de `BLINDPAY_*_DEV`, y una key `dev` sin instancia de desarrollo configurada recibe `503 misconfigured`. Receivers, wallets, cuentas bancarias, cuentas virtuales, cotizaciones, payins y payouts solo se leen y ejecutan en esa instancia | Quien use BlindPay con keys `dev` | Una key `dev` operaba la instancia de producción: podía listar y borrar identidades KYC reales y crear payouts reales |
| Un login en testnet ya no aprovisiona una wallet de mainnet a su usuario: `network_wallets` en un canje de testnet lista solo la wallet de testnet. Un login en mainnet sigue aprovisionando testnet | Quien lea una entrada de mainnet de un login de testnet | Una key `dev` que cualquiera puede generar gastaba XLM real del operador en una reserva de mainnet por cada login |
| `POST /v1/kyc/receivers/:id/approve` acepta `expected_version` (el `dossierVersion` que leíste) y responde `409 kyc_state_invalid` cuando los datos de KYC cambiaron desde entonces. `POST /v1/kyc/receivers/:id/enable` rechaza un expediente que no es el aprobado, y las lecturas de receivers incluyen `dossierVersion` y `reviewedVersion` | Los revisores, cuando empiecen a enviar `expected_version`; nadie más — el campo es opcional | Una revisión es una persona leyendo los datos y aprobándolos después, y una edición en medio deja el estado en `pending_review`, así que la aprobación recaía sobre un expediente que nadie había visto y `enable` lo enviaba a un proveedor regulado |
| `POST /v1/kyc/upload`, `/v1/kyc/terms-of-service`, las escrituras de onramp y offramp, `POST /v1/payment-intents/tx` y `/pay`, `POST /v1/swaps/quote` y `/v1/swaps`, y `POST /v1/liquidity-pools/deposit` y `/withdraw` ahora responden `429 rate_limited` al pasarse del presupuesto, por consumidor y dirección del cliente. Toda ruta respaldada por BlindPay cuenta además contra un techo por consumidor de 60 peticiones al proveedor por minuto | Scripts que repiten esas rutas en bucle; un importador masivo por encima del techo debería tener su propia key | No tenían ningún límite: cada una deja algo en el proveedor que ningún error devuelve, o gasta el presupuesto de Horizon por IP que comparten todas las rutas de aquí. Solo los submits estaban limitados |
| `POST /v1/swaps` ya no responde `409 operation_in_flight` por un swap `PENDING` cuyo número de secuencia la cuenta todavía no usó (un envelope sin firmar o abandonado). Solo aplica con `STELLAR_SWAP_SINGLE_INFLIGHT=true` | Usuarios de wallet que quedaban bloqueados | Cualquiera puede indicar cualquier `source`, así que un swap de polvo congelaba la cuenta de un tercero una ventana de expiración tras otra — el gemelo de la corrección de liquidity pools de arriba |
| Un destino de webhook rechazado por su host — no resuelve, privado, link-local, metadatos — es un solo `400` con un solo mensaje; el motivo queda en el log del servicio. Una URL malformada, un esquema que no es https, credenciales o la falta de host siguen diciendo qué está mal | Integradores que leían el motivo en la respuesta | Registrar un endpoint resuelve un nombre al que este servicio puede llegar, así que una respuesta por motivo permitía mapear la red interna una URL a la vez |
| Una `redirect_url` se rechaza cuando lleva un fragmento, una barra invertida, espacios o un carácter de control; https sin credenciales incrustadas ya era obligatorio | Nadie que envíe una URL normal | `https://app.acme.com\@evil.test` nombra un host distinto según quién la parsee, y el valor lo vuelven a leer BlindPay y un navegador |
| `POST /v1/wallet/auth/oauth/claim`: un inicio de sesión con Authentik cuyo email el proveedor no ha confirmado (`email_verified` distinto de `true`) completa el callback y responde `verify_email` con un código enviado a esa bandeja, haya cuenta o no, en lugar de fallar con `email_unverified`. No se entrega ID token en ese caso, así que no puede iniciar una recuperación SEP-30, y comparte el enfriamiento por dirección de `POST /v1/wallet/auth/email/start` (`400 wallet_login_code_cooldown`). Ejecuta antes la migración `20260926120000_wallet_auth_unverified_email` | Wallets: manejar `verify_email` también en una cuenta nueva | La persona quedaba en una página sin salida; el código prueba la dirección que el proveedor no confirmó |
| `POST /v1/wallet/auth/finish` y `POST /v1/wallet/recovery/setup` leen el token de sesión de `X-Wallet-Session: {sessionToken}`. `Authorization: Bearer` se sigue leyendo, pero solo llega al servicio en una llamada directa | Wallets: enviar `X-Wallet-Session` junto a la API key | El gateway elimina `Authorization` (y `apikey`) antes de hacer proxy, así que a través de APISIX el token nunca llegaba y ambas rutas respondían `401 wallet_session_invalid` |
| Un inicio de sesión del wallet con Authentik pide `max_age=300` en lugar de `prompt=login`, y el `auth_time` del ID token debe estar dentro de esos 5 minutos (si no, el callback falla con `profile_invalid`). Con Google / GitHub como fuentes de Authentik, configura `default-source-authentication` en *Authentication: No requirement* | Operadores con Authentik y fuentes sociales | Con `prompt=login`, Authentik pedía iniciar sesión dos veces a un navegador sin sesión, y el segundo inicio a través de una fuente se rechazaba con "Flow does not apply to current user" |
| `POST /v1/wallet/auth/finish` y `PUT /v1/wallet/backup` también aceptan una caja de backup `v: 3`: la semilla bajo una clave de datos aleatoria, y esa clave sellada una vez por puerta en `slots` (`kind: "password"` o `kind: "passkey"`, como máximo 8). Toda puerta de contraseña tiene el mismo mínimo de PBKDF2 que una caja `v: 2`; una puerta de passkey no tiene costo, porque su clave es la salida PRF de WebAuthn del autenticador. Las cajas `v: 2` no cambian | Wallets: un backup solo con passkey es válido, y una wallet que escribió uno necesita este servidor | Permite restaurar con una passkey en lugar de tipear la contraseña original, sin que este servicio tenga nunca una clave que abra la caja |
| `POST /v1/wallet/auth/oauth/authorize` acepta un `returnTo` opcional. Si está en `WALLET_AUTH_RETURN_URLS`, `GET /v1/wallet/auth/oauth/callback/{provider}` responde `302` hacia él con `?state=…` (más `&error=<reason>` si falla) en lugar de mostrar la página; uno que no está en la lista es `400 wallet_return_url_not_allowed`. Solo viaja el `state`: el handshake se sigue canjeando con el verificador PKCE. Ejecutá antes la migración `20260927180000_wallet_auth_return_to` | Wallets nativas (escritorio y móvil): enviar `returnTo` y registrar esa URL en el sistema operativo | Una sesión de autenticación de la plataforma (`ASWebAuthenticationSession`, una Custom Tab, un deep link o listener loopback de escritorio) solo se cierra cuando el navegador llega a una URL de la app, así que la persona quedaba en la página y tenía que cerrarla a mano |
| `GET /v1/wallet/auth/providers` también devuelve `mfaSettingsUrl`: la página de la cuenta de Authentik donde una persona agrega o quita un segundo factor (llave de seguridad o passkey, app autenticadora, códigos de recuperación), pasando por el login de Authentik si no hay sesión; `null` sin Authentik. El segundo factor es opcional en el inicio de sesión de la wallet: `deploy/authentik/wallet-sign-in.yaml` devuelve la etapa de MFA a *skip*, pide el factor después de la contraseña a quien tiene uno, deja entrar con passkey desde la pantalla del usuario y, a quien no tiene ninguno, le ofrece elegir después de la contraseña (ahora no, una llave de seguridad, una app autenticadora). También suma Google / GitHub a la página de registro, arriba del formulario. El inicio de sesión y el registro con contraseña no cambian | Operadores con Authentik: importar el blueprint. Wallets: ofrecer la URL como un ajuste | El segundo factor era obligatorio para todos o inalcanzable: los usuarios de la wallet nunca entran a los ajustes de Authentik, los flows de configuración rechazan a un navegador sin sesión de Authentik, y el botón passwordless de la etapa de identificación apuntaba al mismo flow, así que solo recargaba la página |
| `/v1/admin` exige que `X-Cosmos-Internal` lleve un MAC reciente firmado con `APISIX_GATEWAY_SECRET` (`v1.<unix seconds>.<hex>`, dentro de cinco minutos); un `1` sin más es `403 admin_console_only`, y solo un marcador verificado exime de los límites de tasa por consumidor o marca las filas del registro de solicitudes | Scripts de operaciones que llaman a `/v1/admin` directamente, y una plataforma para desarrolladores desplegada sin este cambio | Valía cualquier valor salvo `0`, `false`, `no` u `off`, así que una sola ruta de APISIX que olvidara eliminar el header daba a cualquier API key la superficie de administración entre tenants, la exención de límites de tasa y una forma de ocultar sus llamadas del registro de solicitudes del tenant |

Notas de despliegue que lo acompañan:

- **La migración `20260910120000_aliases`** crea `alias`, `alias_address`,
  `alias_challenge` y `alias_recovery`. Ejecutar `migrate deploy` antes de que el
  nuevo build reciba tráfico.
- **Un nuevo id de advisory lock, `881_008` (`AliasChallengeSweeper`).** No hay nada
  que configurar.
- **Establecer `NODE_ENV=production` en producción.** `.env.example` viene con
  `development`, y dos protecciones dependen de ese valor: una solicitud sin
  `X-Plan-Swap-Fee-Bps` es un `503` solo en producción (en cualquier otro entorno los
  swaps recurren en silencio a `STELLAR_SWAP_FEE_BPS`), y `/docs` — fuera de todo
  guard — está desactivado por defecto solo en producción.
- **Cambiaron las líneas de log del observador de liquidaciones** a
  `Settlement observer started (every Nms)`,
  `Settlement observer (OBSERVER_ENABLED=false) disabled` y
  `SettlementObserverService cycle failed` en nivel `error`. Actualizar las alertas
  que busquen el texto anterior. `OBSERVER_ENABLED`, `OBSERVER_INTERVAL_MS` y el
  advisory lock no cambian.
- **La migración `20260915120000_liquidity_pool_operation_memo`** añade la columna
  nullable `liquidity_pool_operation.memo`: no reescribe la tabla, solo toma un lock
  exclusivo breve. No hay backfill — el memo de las filas anteriores vive en XDR
  base64, que SQL no puede decodificar, y el servicio recurre al envelope para ellas.
- **Dos variables ahora se verifican en el arranque.** Un `APISIX_GATEWAY_SECRET`
  de tipo placeholder, o un `BLINDPAY_WEBHOOK_SECRET` cuya clave no decodifique a
  al menos 24 bytes, impide que el servicio arranque, con un error que nombra la
  variable. Hay que reemplazar un gateway secret de placeholder en la ruta de
  APISIX y aquí, en el mismo cambio (`openssl rand -hex 32`); un desajuste hace que
  toda solicitud falle como si no viniera del gateway.
- **La migración `20260915150000_payment_intent_tx_hash_per_consumer`** reemplaza
  el índice único sobre `payment_intent."txHash"` por uno sobre `("consumerId",
  "txHash")`. No es `CONCURRENTLY`: `payment_intent` queda bloqueada para
  escritura mientras se construye el índice. No hay backfill.
- **Los valores almacenados de `webhook_endpoint.previousSecret` ya no se
  devuelven, pero nada los borra.** Si una rotación en una versión anterior dejó
  uno y se quiere que desaparezca de la base de datos, hay que anular las dos
  columnas manualmente.
- **La migración `20260915160000_blindpay_environment`** añade `environment` (por
  defecto `'prod'`) a las siete tablas espejo de BlindPay — un cambio solo de
  catálogo, sin reescribir tablas —, así que las filas existentes quedan marcadas
  como producción. **Si las variables `BLINDPAY_*` sin sufijo apuntaban a una
  instancia de desarrollo de BlindPay**, hay que moverlas a las variables `_DEV` y
  reetiquetar las filas (`UPDATE … SET environment = 'dev'` en `blindpay_receiver`,
  `blindpay_blockchain_wallet`, `blindpay_bank_account`, `blindpay_virtual_account`,
  `payin`, `payout` y `blindpay_quote`), o las keys `prod` las seguirán leyendo.
- **Configurar la instancia de desarrollo de BlindPay** (`BLINDPAY_API_KEY_DEV`,
  `BLINDPAY_INSTANCE_ID_DEV`, `BLINDPAY_WEBHOOK_SECRET_DEV`) si las keys `dev` usan
  BlindPay, y apuntar su webhook del dashboard a la misma URL `/v1/blindpay/webhooks`.
- **La migración `20260915200000_receiver_dossier_version`** agrega `dossierVersion`
  (por defecto `1`) y `reviewedVersion` a `blindpay_receiver` — solo catálogo, sin
  reescritura de la tabla — y rellena `reviewedVersion` en todo receiver que ya pasó
  la revisión, para que su `enable` siga funcionando. Los receivers todavía en
  `inactive` o `pending_review` quedan en `NULL`, que es la verdad sobre ellos.
- **Nuevos `429` en rutas que nunca devolvían uno.** Los presupuestos de la tabla de
  arriba rigen desde esta versión; un cliente que repita en bucle subidas de KYC,
  cotizaciones, payins, payouts, construcción de intenciones, cotizaciones de swap o
  construcciones de pool tiene que respetar `Retry-After`. `RATE_LIMIT_ENABLED=false`
  apaga el limitador durante un incidente.

### El contrato OpenAPI lista solo lo que devuelve cada ruta

Nada cambió en la respuesta real; cambió el contrato publicado. Regenerar cualquier
cliente construido a partir de `openapi/openapi.json`:

- Cada operación lista solo los fallos que puede devolver. `409` aparece solo donde
  la ruta documenta un conflicto propio, `429` solo en rutas con rate limit,
  `502`/`503`/`504` solo donde la ruta llama a un proveedor, y los probes de salud no
  listan `401`/`403`. Los fallos compartidos son `$ref` a `components.responses`.
- Cada ejemplo de fallo es real para su status. Antes la especificación mostraba un
  único `409 idempotency_conflict` bajo todos los status de todas las rutas.
- `X-Gateway-Secret` y `X-Consumer-Username` forman un solo requisito de seguridad
  (ambos headers), con `Authorization: Bearer` publicado como alternativa para las
  llamadas a través del gateway. Antes eran dos alternativas, lo que les decía a las
  herramientas que bastaba con cualquiera de los dos.
- El `503` de `GET /v1/health/readiness` se documenta como la estructura de error.
  Antes se documentaba como el reporte de Terminus, que el filtro de excepciones
  nunca devuelve.

### NestJS 12, TypeScript 6 y Node 24.9 como versión mínima

El servicio ahora usa NestJS 12 y TypeScript 6 y **requiere Node 24.9 o posterior**
(`engines`; CI fija `node-version: 24`). Actualizar los entornos de despliegue en
consecuencia.

NestJS 12 se publica como ESM, y Jest solo puede cargarlo en Node >= 24.9 con
`--experimental-vm-modules`, por lo que los scripts de pruebas ejecutan Jest
directamente a través de Node:

```
"test": "node --experimental-vm-modules node_modules/jest/bin/jest.js"
```

El contrato OpenAPI publicado incorporó esquemas de health más completos de
`@nestjs/terminus@12` (enums de status y `responseTime`). No cambió ninguna ruta ni
esquema de negocio.

### Una API key pública compartida y el guard que la restringe

`PublicKeyGuard` (global, después de `PermissionsGuard`) y el decorador
`@AllowPublicKey()` son nuevos. Las keys existentes no se ven afectadas. Al desplegar:

- **Establecer `APISIX_PUBLIC_CONSUMER`** con el nombre de usuario que la plataforma
  para desarrolladores aprovisiona para la key pública, en cada despliegue que publique
  una. Sin esa variable, el guard depende únicamente del `X-Consumer-Role` reenviado.
- **Crear la key pública con `role: public`** y solo con los scopes que necesitan las
  rutas de la allowlist. Scopes adicionales como `kyc:*` no abrirían esas rutas, pero
  una key que tienen todos no debería llevarlos.

Ver "La API key pública compartida" más arriba.

### El registro de activos: `GET /v1/assets`

Una lista curada de los pares (code, issuer) que admite esta plataforma, por red, con
la organización emisora. No requiere scope, ya que no contiene datos de tenants, pero
sí requiere un consumidor autenticado (la key pública compartida sirve).

`npm run assets:verify` verifica cada fila contra Horizon en vivo: que el par exista en
su red, que `contract` coincida con el `contract_id` de Horizon y que los flags del
emisor coincidan con la cadena. Ejecutarlo al editar el registro; necesita acceso a
internet, por lo que no forma parte de las pruebas unitarias.

### Actividad del cliente: un módulo nuevo, una tabla nueva y dos scopes nuevos

`POST /v1/activity/events` acepta telemetría de la wallet y del dashboard para
desarrolladores; `GET /v1/activity/events` y `GET /v1/activity/summary` permiten
consultarla. No cambió ninguna respuesta existente. Al desplegar:

- **La migración `20260906140000_activity_event`** crea `activity_event` (solo de
  inserción, limitada por `consumerId`, única sobre `(consumerId, eventId)`).
- **Los scopes `activity:write` y `activity:read` son nuevos.** Las keys existentes no
  los obtienen automáticamente y reciben `insufficient_scope`. La plataforma para
  desarrolladores otorga ambos a las keys aprovisionadas para wallets y los vuelve a
  aplicar al rotarlas; hay que agregarlos a las keys creadas manualmente.
- **`ACTIVITY_RETENTION_DAYS`** (por defecto 30) se suma al job de retención. Estas
  filas contienen datos personales, igual que el log de acceso.

### `429` ahora reporta `rate_limited`

Antes, un `429` reportaba `code: "provider_unavailable"`. Ahora reporta
`code: "rate_limited"` (`ApiErrorCode.RateLimited`, parte del enum publicado).
Conviene ramificar según ese valor si se reintenta ante throttling.

### Un BlindPay sin configurar ahora reporta `misconfigured`

Cuando BlindPay no está configurado, cambiaron dos respuestas:

| Solicitud | Antes | Ahora |
| --------- | ----- | ----- |
| Una ruta que llama a BlindPay — bajo `/v1/kyc`, `/v1/onramp` o `/v1/offramp` — mientras `BLINDPAY_API_KEY` o `BLINDPAY_INSTANCE_ID` no están definidos | `503` `provider_unavailable` | `503` `misconfigured` |
| `POST /v1/blindpay/webhooks` mientras `BLINDPAY_WEBHOOK_SECRET` no está definido | `400` `validation_failed` | `503` `misconfigured` |

Ambos son errores de configuración del despliegue que un reintento no puede resolver.
Svix reintenta ante cualquier respuesta que no sea 2xx, así que la entrega de webhooks
no cambia.

### Formatos de respuesta que cambiaron

Cambiaron tres formatos de respuesta publicados bajo `/v1` (no existe `/v2`), así que
hay que avisar a los integradores antes de desplegar.

| Endpoint | Antes | Ahora | Por qué |
| -------- | ----- | ----- | ------- |
| `GET /v1/webhooks` | array simple, recortado en silencio a 100 | `{ data, total, take, skip }` | Los resultados se recortaban a 100 sin un `total` con el que paginar |
| `GET /v1/products` | array simple, tabla completa | `{ data, total, take, skip }` | Lectura sin límite |
| `GET /v1/webhooks/:id/deliveries` y la respuesta de reenvío | incluía `payload` | `payload` eliminado | Un cuerpo `RECEIVER_UPDATED` es un expediente KYC completo y estas rutas están protegidas por `webhooks:read`, no por `kyc:read` |

Los llamantes que iteran la respuesta o leen `delivery.payload` se rompen: leer
`res.data` en su lugar, y obtener los detalles de KYC desde los endpoints de KYC con
una key que tenga `kyc:read`.

Los **cuerpos de webhook** `RECEIVER_UPDATED` / `PAYIN_*` / `PAYOUT_*` también se
redujeron a identidad y estado — ver la sección Webhooks.

### La migración de audit-hardening

Se distribuye como dos archivos que deben aplicarse en orden:

- `20260901120000_audit_hardening` — el trabajo de corrección: una columna nueva, un
  `DELETE` de deduplicación sobre `liquidity_pool_operation`, dos índices `UNIQUE` y
  dos tablas nuevas. El DELETE y el índice único se ejecutan en una sola transacción
  bajo un lock `SHARE ROW EXCLUSIVE`, por lo que las escrituras en esa tabla se
  bloquean durante unos pocos milisegundos.
- `20260901120100_audit_hardening_indexes` — nueve índices aditivos, construidos con
  `CONCURRENTLY` para que el despliegue **no** bloquee escrituras en `payment_intent`,
  `swap`, `webhook_delivery` o `request_log`. No se necesita ventana de mantenimiento.

Son archivos separados porque PostgreSQL no permite `CREATE INDEX CONCURRENTLY` dentro
de una transacción, y el primer archivo necesita una.

Si el segundo archivo falla a mitad de camino, puede dejar un índice **inválido** que
`IF NOT EXISTS` considera presente. Encontrarlo, eliminarlo y volver a ejecutar:

```sql
SELECT c.relname FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid
WHERE NOT i.indisvalid;
```

### `ADMIN_API_CREDENTIALS` desaparece — `/v1/admin` pertenece a la consola de la plataforma

**Eliminar la variable.** Ya no se lee, y las correspondientes
`COSMOS_ADMIN_API_SECRET` / `COSMOS_ADMIN_API_SECRET_READ` de la plataforma para
desarrolladores se eliminan con ella.

Era una segunda verificación de administración, además de la verificación de rol de la
propia plataforma para desarrolladores, y los despliegues que no la configuraban
recibían `401 admin_credentials_required` en las lecturas entre tenants desde la
consola. Ahora `/v1/admin` acepta una solicitud solo cuando viene de la consola de la
plataforma, algo que establecen dos datos de la solicitud:

1. `X-Gateway-Secret` coincide con `APISIX_GATEWAY_SECRET` — verificado por
   `ApisixGuard`, como en cualquier otra ruta. Solo el gateway y el backend de la
   consola lo tienen.
2. `X-Cosmos-Internal` es un marcador de la consola: `v1.<unix seconds>.<hex>`,
   donde el hex es `HMAC-SHA256(APISIX_GATEWAY_SECRET, "cosmos-admin-console:v1:" +
   seconds)` y la marca de tiempo está a menos de cinco minutos del reloj del servidor.
   Un llamante con API key no tiene el secreto del gateway, así que no puede generarlo
   ni siquiera a través de una ruta que olvidó eliminar el header
   (`proxy-rewrite.headers.remove`). Esa misma verificación es la que exime a la
   consola de los límites de tasa por consumidor y marca sus filas en el registro de
   solicitudes.

Un `X-Cosmos-Internal: 1` sin más — lo que enviaba la consola antes — se rechaza como
cualquier otra falsificación, así que el servicio y la plataforma para desarrolladores
se despliegan juntos. Ambos repositorios fijan el mismo vector de prueba para el
marcador. La consola es el único lugar que decide quién es administrador de la
plataforma, y las filas de auditoría nombran la cuenta de la consola que actuó
(`cosmos_<userId>`) y su rol de plataforma, en cada mutación **y** en cada lectura.

Lo que esto cambia para quien llama:

| Antes | Ahora |
| ----- | ----- |
| `401` `admin_credentials_required` sin un secreto Bearer | `403` `admin_console_only` para todo lo que no sea una llamada de la consola |
| `403` `admin_role_required` para una credencial `read` en una mutación | eliminado — la consola ya decidió que la cuenta puede actuar |
| `actorId` / `actorRole` en una fila de auditoría nombraban la credencial | nombran la cuenta de la consola y su rol de plataforma |

Para llamar a `/v1/admin` directamente (por ejemplo, desde un script de operaciones),
enviar `X-Gateway-Secret`, `X-Consumer-Username` y un `X-Cosmos-Internal` recién
generado; agregar `X-Cosmos-Admin-Role: owner` para etiquetar la fila de auditoría.
Mantener el servicio fuera de internet pública.

```sh
TS=$(date +%s)
MAC=$(printf 'cosmos-admin-console:v1:%s' "$TS" | openssl dgst -sha256 -hmac "$APISIX_GATEWAY_SECRET" -r | cut -d' ' -f1)
curl -H "X-Gateway-Secret: $APISIX_GATEWAY_SECRET" -H "X-Consumer-Username: ops" -H "X-Cosmos-Internal: v1.$TS.$MAC" http://localhost:3000/v1/admin/summary
```

### `APISIX_GATEWAY_SECRET` ahora requiere 32 caracteres

El servicio se niega a arrancar con un secreto más corto. Ahora también protege
`/v1/admin` (ver arriba). Generar uno con `openssl rand -hex 32` y actualizarlo en
APISIX al mismo tiempo.

### Funcionalidades de `v0.1.0`–`v0.1.5` que esta versión reemplaza

Un despliegue que se actualiza desde `v0.1.5` pierde el siguiente comportamiento.
Todos los puntos son visibles para los integradores, así que conviene planificar la
actualización en función de ellos.

| Existía en `v0.1.5` | Ahora |
| ------------------- | ----- |
| `POST /v1/webhooks/:id/rotate-secret` aceptaba `graceSeconds` y mantenía el secreto anterior verificando durante `WEBHOOK_SECRET_GRACE_SECONDS` | El secreto se reemplaza directamente; el anterior deja de verificar de inmediato. Actualizar el secreto almacenado en el receptor en la misma ventana que la llamada de rotación. |
| Un worker de reintentos con lease entregaba los webhooks (`maxAttempts` / `nextAttemptAt` / `leaseUntil`, estado `RETRYING`) | Lo hace el sweeper de entregas, con `WEBHOOK_MAX_ATTEMPTS` de vuelta en `3` por bucle en proceso (un techo real de 9 entre barridos). `WEBHOOK_MAX_BACKOFF_MS`, `WEBHOOK_WORKER_*`, `WEBHOOK_LEASE_MS`, `WEBHOOK_FANOUT_CONCURRENCY` y `WEBHOOK_PAUSE_AFTER_FAILURES` desaparecieron, y ninguna entrega se escribe nunca como `RETRYING`. |
| Se emitían `SWAP_EXPIRED` y `LIQUIDITY_EXPIRED` | No se emite ninguno de los dos. La expiración se sigue registrando en la fila; consultarla, o suscribirse a los eventos `*_FAILED`. |
| `GET /v1/products` filtraba por `kind`, `active` y `reference`, y `DELETE` aceptaba `hard=true` | Nada de eso existe. Las eliminaciones son lógicas (`active=false`). |
| `GET /v1/products` y `GET /v1/customers` usaban por defecto `take=20` | Ambos usan por defecto `take=100` (que sigue siendo el máximo), por lo que una llamada sin parámetros devuelve más filas que antes. |
| `analytics.apiLogs` / `analytics.webhookLogs` devolvían `{ data, total }` y solo respetaban `take` | Ambos se paginan como cualquier otro listado: `take` + `skip` de entrada, `{ data, total, take, skip, hasMore }` de salida. Los filtros por rango de fechas de la vista general desaparecieron. |
| `/v1/health` reportaba un indicador de readiness de Stellar junto con la base de datos | Solo reporta la base de datos. |
| `STELLAR_HTTP_TIMEOUT_MS`, `STELLAR_MAX_ATTEMPTS`, `STELLAR_RETRY_BASE_MS` acotaban las llamadas a Horizon | Los límites de las llamadas a Horizon viven en `stellar/stellar.constants.ts` y no son configurables por entorno. Esas tres variables ya no se leen ni se validan. |

**No se elimina nada de la base de datos.** Las columnas, índices y valores de enum que
agregaron esas funcionalidades (`webhook_delivery.maxAttempts` / `nextAttemptAt` /
`leaseUntil`, `webhook_endpoint.previousSecret*`, `lastCheckedAt` / `notFoundStreak` de
`swap` y `liquidity_pool_operation`, la tabla `horizon_account_cursor`, `RETRYING`,
`SWAP_EXPIRED`, `LIQUIDITY_EXPIRED`) siguen declarados en `schema.prisma` y presentes
después de `migrate deploy`; simplemente ya no se escriben. Eliminarlos requeriría una
migración destructiva (PostgreSQL no puede quitar un valor de enum sin recrear el
tipo).

## Variables de entorno

Cada variable leída de `process.env` en `src/` se valida en el arranque mediante
`src/config/env.validation.ts` (fail-fast). Copiar `.env.example` y ajustar al menos
`DATABASE_URL` y `APISIX_GATEWAY_SECRET`.

| Variable | Obligatoria | Valor por defecto | Efecto |
| -------- | ----------- | ----------------- | ------ |
| `NODE_ENV` | no | `development` | Debe ser `development`, `test` o `production`. **Establecer `production` en producción** — tanto la verificación fail-closed de la comisión del plan como la documentación desactivada por defecto dependen de ese valor |
| `PORT` | no | `3000` | Puerto HTTP de escucha |
| `ENV_FILE` | no | `.env` | El archivo dotenv que lee este proceso (Nest y Prisma). Las instancias locales lo comparten — lo que cambia por instancia está en `dev-instances.json` (`npm run dev:local`); los valores ya presentes en el entorno siguen ganando |
| `DATABASE_URL` | **sí** | — | Conexión PostgreSQL para Prisma |
| `APISIX_GATEWAY_SECRET` | **sí** | — | Secreto compartido que demuestra que la solicitud pasó por APISIX. **Mínimo 32 caracteres**; un placeholder se rechaza en el arranque |
| `APISIX_GATEWAY_SECRET_HEADER` | no | `x-gateway-secret` | Nombre del header del secreto del gateway |
| `APISIX_CONSUMER_HEADER` | no | `x-consumer-username` | Nombre de usuario del consumidor autenticado |
| `APISIX_CREDENTIAL_HEADER` | no | `x-credential-identifier` | Id de la credencial de key-auth |
| `APISIX_ENVIRONMENT_HEADER` | no | `x-consumer-env` | Entorno de la key (`dev` / `prod`) |
| `APISIX_ROLE_HEADER` | no | `x-consumer-role` | Rol del consumidor reenviado por el gateway |
| `APISIX_PERMISSIONS_HEADER` | no | `x-consumer-permissions` | Lista de permisos reenviada por el gateway |
| `APISIX_ORGANIZATION_HEADER` | no | `x-consumer-org` | Id de la organización |
| `APISIX_PLAN_HEADER` | no | `x-consumer-plan` | Plan de la organización |
| `APISIX_SWAP_FEE_BPS_HEADER` | no | `x-plan-swap-fee-bps` | Comisión de swap del plan (bps) |
| `APISIX_EMAIL_HEADER` | no | `x-consumer-email` | Email verificado de la cuenta de la key, reenviado por el gateway. Hoy nada en este servicio depende de él |
| `APISIX_PUBLIC_CONSUMER` | no | — | Nombre de usuario del consumidor público compartido (ver arriba). Definirla en todo despliegue donde se publique una key pública |
| `PUBLIC_API_KEY_DEV` | no | — | La key pública compartida de testnet, servida por `GET /v1/public-key?env=dev`. Sin definir responde `503 misconfigured` |
| `PUBLIC_API_KEY_PROD` | no | — | Lo mismo para mainnet (`env=prod`) |
| `PUBLIC_RECORD_TOKEN_REQUIRED_ON_LEGACY` | no | `false` | Con la key pública compartida, exige `X-Record-Token` también en `POST /v1/swaps/{id}/submit` y `POST /v1/cross-chain-swaps/{id}/deposit` (un token incorrecto se rechaza en ambos casos). Actívala cuando la wallet envíe el token de la respuesta del create |
| `APISIX_ADMIN_URL` | con la admin key | — | Base de la Admin API de APISIX, p. ej. `http://apisix:9180/apisix/admin`. Solo se usa para emitir las keys de las cuentas de wallet |
| `APISIX_ADMIN_KEY` | para el inicio de sesión del wallet | — | Admin key de APISIX. Vale para todo el gateway — ver [Ninguna solicitud depende de la plataforma para desarrolladores](#ninguna-solicitud-depende-de-la-plataforma-para-desarrolladores). Rechazada en un servidor de recuperación |
| `APISIX_ADMIN_TIMEOUT_MS` | no | `10000` | Presupuesto de una llamada a la Admin API (ms) |
| `WALLET_KEY_SWAP_FEE_BPS` | no | `65` | Comisión de swap incluida en las keys de las cuentas de wallet (la tarifa del plan `community`) |
| `MAIL_FROM` | con `MAIL_SMTP_HOST` | — | Remitente en el dominio que firma el servidor de correo (DKIM), p. ej. `Cosmos Pay <no-reply@mailing.example.com>` |
| `MAIL_SMTP_HOST` | para la puerta de email | — | Servidor SMTP por el que este servicio envía los correos de inicio de sesión, recuperación y comprobantes (en producción, el Postfix propio en `127.0.0.1`) |
| `MAIL_SMTP_PORT` | no | `587` | Puerto SMTP |
| `MAIL_SMTP_SECURE` | no | `false` | `true` para TLS implícito (465), `false` para STARTTLS (587) |
| `MAIL_SMTP_USER` | no | — | Usuario SMTP |
| `MAIL_SMTP_PASS` | no | — | Contraseña SMTP |
| `MAIL_TIMEOUT_MS` | no | `15000` | Presupuesto de un envío (ms) |
| `RECOVERY_EMAIL_CODES` | no | `false` | En un servidor de recuperación: envía sus propios códigos con su `MAIL_*` |
| `WALLET_BACKUP_ENCRYPTION_KEY` | con cualquier puerta de inicio de sesión | — | Cifra en reposo cada backup de wallet guardado (AES-256-GCM, 32 bytes en base64/hex), y la clave de firma de cada app de wallet. Vive solo en el entorno: una copia de la base contiene cifrado del cifrado del dispositivo. Perderla significa que los backups guardados no se pueden volver a entregar y que ninguna app puede firmar un token de identidad |
| `WALLET_BACKUP_ENCRYPTION_PREVIOUS_KEYS` | no | — | Claves retiradas separadas por comas, solo lectura, para una rotación; se quitan tras `npm run backups:reencrypt` |
| `STELLAR_NETWORK` | no | `testnet` | Red de Stellar de fallback (`public` / `testnet`) |
| `STELLAR_HORIZON_URL_PUBLIC` | no | `https://horizon.stellar.org` | URL base de Horizon para mainnet |
| `STELLAR_HORIZON_URL_TESTNET` | no | `https://horizon-testnet.stellar.org` | URL base de Horizon para testnet |
| `STELLAR_RPC_URL_MAINNET` | no | `https://soroban-rpc.mainnet.stellar.gateway.fm` | El RPC de Soroban de mainnet de Stellar, para las transferencias de USDT0 (su passphrase se comprueba antes de usarlo). El endpoint público tiene límites de tasa: en producción use el de un proveedor |
| `USDT0_FEE_WRAPPER` | para comisiones del comercio en USDT0 | — | Un `contracts/soroban/usdt0-fee-wrapper` desplegado y ligado al OFT y al token de USDT0. Sin ella, una transferencia USDT0 con comisión del comercio responde `merchant_fee_unsupported`; un contrato que no ejecuta el wasm fijado, o ligado a otra cosa, responde `503 misconfigured`. También lleva la comisión del plan; sin ella las transferencias USDT0 no cobran ninguna. |
| `CCTP_IRIS_API_URL` | no | `https://iris-api.circle.com` | La API de atestaciones de Circle (Iris), para las comisiones del puente de USDC y el estado de las transferencias. Pública, sin clave |
| `CCTP_IRIS_TIMEOUT_MS` | no | `10000` | Tiempo de espera de cada solicitud a Iris, en milisegundos |
| `SOLANA_RPC_URL_MAINNET` | no | `https://api.mainnet-beta.solana.com` | RPC de Solana para claves `prod` (mainnet-beta; el genesis hash se comprueba antes de usarlo). El endpoint público tiene límites de tasa: en producción use el de un proveedor |
| `SOLANA_RPC_URL_DEVNET` | no | `https://api.devnet.solana.com` | RPC de Solana para claves `dev` (devnet) |
| `SOLANA_RPC_TIMEOUT_MS` | no | `10000` | Presupuesto de una llamada RPC a Solana (ms) |
| `MONAD_RPC_URL_MAINNET` | no | `https://rpc.monad.xyz` | RPC de Monad para claves `prod` (chain id 143, comprobado antes de usarlo) |
| `MONAD_RPC_URL_TESTNET` | no | `https://testnet-rpc.monad.xyz` | RPC de Monad para claves `dev` (chain id 10143) |
| `MONAD_RPC_TIMEOUT_MS` | no | `10000` | Presupuesto de una llamada RPC a Monad (ms) |
| `MONAD_LOG_BLOCK_RANGE` | no | `100` | Bloques que puede abarcar un `eth_getLogs`: el límite del proveedor RPC (el RPC público admite 100) |
| `MONAD_RELAYER_PRIVATE_KEY` | no | — | Clave del relayer (hex de 32 bytes). Configurada, cada intención en Monad recibe su propia dirección de depósito y el relayer reenvía los depósitos al comercio, menos una comisión. Solo guarda dinero para gas: los reenviadores que despliega no pueden pagar a nadie más |
| `MONAD_DEPOSIT_TOKEN_FEES` | no | — | Comisión del relayer por depósito de cada ERC-20, JSON `{"0xToken": "0.05"}` en unidades del token. Un token sin entrada se reenvía gratis (el relayer paga el gas) |
| `ARC_RPC_URL_MAINNET` | no | `https://rpc.mainnet.arc.io` | RPC de Arc para claves `prod` (chain id 5042, comprobado antes de usarlo) |
| `ARC_RPC_URL_TESTNET` | no | `https://rpc.testnet.arc.io` | RPC de Arc para claves `dev` (Arc Testnet, chain id 5042002) |
| `ARC_RPC_TIMEOUT_MS` | no | `10000` | Presupuesto de una llamada RPC a Arc (ms) |
| `ARC_LOG_BLOCK_RANGE` | no | `5000` | Bloques que puede abarcar un `eth_getLogs` en Arc: el límite del proveedor (el RPC público admite 10.000) |
| `ARC_RELAYER_PRIVATE_KEY` | no | ninguno | Clave del relayer de Arc (32 bytes en hex), como `MONAD_RELAYER_PRIVATE_KEY` en Monad: configurada, cada enlace en Arc recibe su propia dirección de depósito; sin configurar, los enlaces en Arc se rechazan. Solo guarda dinero para gas (USDC); nunca la clave de la tesorería del sandbox ni la del relayer de Monad (el arranque rechaza ambas) |
| `ARC_DEPOSIT_TOKEN_FEES` | no | ninguno | Comisión del relayer por depósito de cada ERC-20 en Arc, JSON `{"0xToken": "0.05"}` en unidades del token. USDC no necesita entrada (su comisión se calcula a partir del gas); otro token sin entrada se reenvía gratis |
| `SANDBOX_DEPOSIT_SEED` | no | ninguno | Semilla HD del sandbox (16 a 64 bytes, hex). Junto con `SANDBOX_TREASURY_PRIVATE_KEY` enciende el sandbox: los enlaces de una clave `dev` en redes que se pagan con direcciones de depósito se liquidan en redes de prueba. Solo fondos de prueba |
| `SANDBOX_TREASURY_PRIVATE_KEY` | no | ninguno | Clave de la tesorería del sandbox (hex de 32 bytes): hace los pagos y reembolsos del sandbox en las redes de prueba EVM, y es la raíz de la clave propia de la tesorería en cada una de las demás (HKDF por red). Nunca una clave de mainnet; el arranque rechaza `MONAD_RELAYER_PRIVATE_KEY` / `ARC_RELAYER_PRIVATE_KEY` |
| `SANDBOX_RPC_URLS` | no | RPC públicos de las redes de prueba | Pares `net=url` separados por comas que reemplazan el nodo de una red de prueba (una URL JSON-RPC, salvo `sui`, una URL GraphQL, y `aptos`, la base `/v1` de su API REST). Cada uno se comprueba contra la identidad de cadena de su red de prueba antes de confiar en él |
| `SANDBOX_CUSD_ADDRESSES` | no | ninguno | Pares `net=0x...`: dónde se desplegó cUSD (`npm run sandbox:deploy-cusd`). Una red de cUSD sin su entrada sigue sin estar disponible |
| `SANDBOX_RPC_TIMEOUT_MS` | no | `15000` | Tiempo máximo de una llamada del sandbox a una red de prueba (ms) |
| `STELLAR_BASE_FEE` | no | `100` | Fee base de Stellar (stroops) para construir txs |
| `STELLAR_TX_TIMEOUT` | no | `300` | Timeout de la transacción (segundos) |
| `STELLAR_SWAP_FEE_WALLET` | cuando fee > 0 | — | Cuenta G... de la plataforma para las comisiones de swap |
| `STELLAR_SWAP_FEE_BPS` | no | `65` | Comisión de swap en puntos básicos |
| `STELLAR_SWAP_SLIPPAGE_BPS` | no | `50` | Tolerancia de slippage por defecto para swaps (bps) |
| `STELLAR_SWAP_MAX_SLIPPAGE_BPS` | no | `500` | Tope máximo del slippage que puede pedir quien llama (bps) |
| `STELLAR_SWAP_SINGLE_INFLIGHT` | no | `false` | Cuando es `true`, 409 si ya existe un swap PENDING no expirado para el mismo source |
| `NEAR_INTENTS_BASE_URL` | no | `https://1click.chaindefuser.com` | API 1Click de NEAR Intents, para los swaps entre redes |
| `NEAR_INTENTS_API_KEY` | recomendada | — | Clave de socio de 1Click (`X-API-Key`). Sin ella 1Click agrega una comisión propia del 0,2 % y se queda con la mitad de la tuya |
| `NEAR_INTENTS_FEE_RECIPIENT` | con comisión de plan | — | Cuenta de NEAR que recibe la comisión entre redes (`appFees`). Sin configurar y con tarifa de plan: `503 misconfigured` |
| `SWAP_COMMISSION_DEV_WAIVER` | no | `false` | Fuera de producción, renuncia (y lo registra) a una comisión de plan cuyo destinatario (`NEAR_INTENTS_FEE_RECIPIENT`, `SOLANA_SWAP_FEE_WALLET`, `MONAD_SWAP_FEE_WALLET`) no está configurado, en lugar de responder `503 misconfigured`. Solo para un servicio local: el arranque lo rechaza cuando `NODE_ENV=production` |
| `NEAR_INTENTS_TIMEOUT_MS` | no | `20000` | Presupuesto de una llamada a 1Click (ms) |
| `NEAR_INTENTS_TOKENS_PREFETCH` | no | `true` | Descargar la lista de tokens de 1Click al arrancar; después se renueva en segundo plano mientras se sirve la que hay. `false` deja la primera descarga al primer llamador |
| `CROSS_CHAIN_SWAP_SLIPPAGE_BPS` | no | `100` | Slippage por defecto entre redes (bps); por debajo del mínimo NEAR Intents reembolsa |
| `CROSS_CHAIN_SWAP_MAX_SLIPPAGE_BPS` | no | `500` | El máximo slippage que puede pedir quien llama |
| `CROSS_CHAIN_SWAP_DEADLINE_SECONDS` | no | `1800` | Cuánto tiempo acepta el depósito una dirección de depósito; los posteriores se reembolsan |
| `SOLANA_SWAP_FEE_WALLET` | con comisión de plan | — | Dueño de las cuentas de tokens donde se paga la comisión de los swaps en Solana (`feeAccount` de Jupiter, una por mint de salida — créalas antes). Sin configurar y con tarifa de plan: `503 misconfigured` |
| `MONAD_SWAP_FEE_WALLET` | con comisión de plan | — | Dirección que recibe la comisión de los swaps en Monad (`referrerAddress` de Kuru Flow) |
| `JUPITER_BASE_URL` | no | `https://lite-api.jup.ag/swap/v1` | API de swaps de Jupiter; `https://api.jup.ag/swap/v1` con clave |
| `JUPITER_API_KEY` | no | — | Clave de API de Jupiter (`x-api-key`), para límites mayores |
| `JUPITER_TIMEOUT_MS` | no | `15000` | Presupuesto de una llamada a Jupiter (ms) |
| `KURU_BASE_URL` | no | `https://ws.kuru.io` | API de Kuru Flow (Monad) |
| `KURU_API_KEY` | para producción | — | Clave de API de Kuru Flow (`X-API-Key`). Sin ella cada dirección recibe un token limitado a una solicitud por segundo |
| `KURU_TIMEOUT_MS` | no | `15000` | Presupuesto de una llamada a Kuru Flow (ms) |
| `KURU_MERCHANT_FEE_ROUTER` | para comisiones del comercio en Monad | — | Un `contracts/MerchantFeeSwapRouter.sol` desplegado para el router de Kuru Flow. Sin ella, un swap en Monad con comisión del comercio responde `merchant_fee_unsupported`; una dirección cuyo código no es el del artefacto responde `503 misconfigured` |
| `ANALYTICS_CACHE_TTL_MS` | no | `10000` | Cuánto tiempo `/v1/summary`, `/v1/summary/series` y `/v1/balances` reutilizan una respuesta por consumidor y red (ms), en cada réplica. `0` lo desactiva |
| `OBSERVER_ENABLED` | no | `true` | `true` / `false` — reconciliador on-chain |
| `OBSERVER_INTERVAL_MS` | no | `15000` | Intervalo de sondeo del observador (ms, mín. 1000) |
| `OBSERVER_BATCH_SIZE` | no | `50` | Máximo de intenciones/swaps por ciclo del observador |
| `PAYMENT_INTENT_TTL_SECONDS` | no | `3600` | Vida de una intención impaga antes de pasar a `EXPIRED` |
| `PAYMENT_LINK_CHECKOUT_URL` | no | `https://payments.cosmospay.lat` | El checkout alojado que abre un enlace de pago de Stellar con comisión del comercio (`<url>/<id>`) |
| `PAYMENT_LINK_API_URL` | no | `WALLET_AUTH_PUBLIC_BASE_URL` | La URL pública del gateway para esta API, que un enlace de pago de Solana con comisión del comercio nombra como transaction request de Solana Pay; sin ella ese enlace responde `503 misconfigured` |
| `WEBHOOK_TIMEOUT_MS` | no | `5000` | Fallback heredado del timeout de webhooks (ms) |
| `WEBHOOK_CONNECT_TIMEOUT_MS` | no | `3000` | Presupuesto de conexión de los webhooks salientes (ms) |
| `WEBHOOK_READ_TIMEOUT_MS` | no | `5000` | Presupuesto de lectura de los webhooks salientes (ms) |
| `WEBHOOK_MAX_RESPONSE_BYTES` | no | `65536` | Tamaño máximo del cuerpo de respuesta del webhook que se consume |
| `WEBHOOK_MAX_ATTEMPTS` | no | `3` | Cantidad de reintentos de entrega |
| `WEBHOOK_BACKOFF_MS` | no | `2000` | Backoff lineal entre reintentos (ms) |
| `WEBHOOK_SIGNATURE_HEADER` | no | `x-cosmos-signature` | Header HMAC enviado a los integradores |
| `WEBHOOK_SWEEP_ENABLED` | no | `true` | Recuperar entregas varadas por una caída. Interruptor de incidentes |
| `WEBHOOK_SWEEP_INTERVAL_MS` | no | `60000` | Intervalo del sweeper (ms, mín. 1000) |
| `WEBHOOK_PAYLOAD_RETENTION_DAYS` | no | `30` | Días que se conserva el cuerpo de una entrega finalizada antes de redactarlo. `0` lo conserva para siempre |
| `REQUEST_LOG_RETENTION_DAYS` | no | `30` | Días que se conservan las filas de `request_log` (IP / user-agent del pagador). `0` desactiva la depuración |
| `ACTIVITY_RETENTION_DAYS` | no | `30` | Días que se conservan las filas de `activity_event` (IP / user-agent / `props` del cliente). Las depura el mismo job. `0` conserva los eventos para siempre |
| `REQUEST_LOG_PRUNE_INTERVAL_MS` | no | `3600000` | Intervalo del temporizador de retención (ms) |
| `REQUEST_LOG_PRUNE_BATCH_SIZE` | no | `1000` | Filas por lote de eliminación (mantiene corto cada lock) |
| `REQUEST_LOG_PRUNE_MAX_PER_CYCLE` | no | `50000` | Tope máximo de filas examinadas por ciclo |
| `PLATFORM_METRICS_ENABLED` | no | `true` | El job de métricas de la plataforma (ver *Métricas de la plataforma*). `false` lo detiene; las rutas de la consola siguen sirviendo lo guardado |
| `PLATFORM_METRICS_INTERVAL_MS` | no | `900000` | Cada cuánto se ejecuta (ms, mín. 60000). Cada ejecución completa el día que terminó y escanea las wallets de Stellar por como máximo 1500 páginas |
| `PLATFORM_METRICS_STELLAR_WALLETS` | no | — | Más cuentas de Stellar (`G...`, separadas por comas) contadas como wallets de Cosmos on-chain, además de cada cuenta de wallet, dirección registrada y `STELLAR_SWAP_FEE_WALLET`. Una inválida impide el arranque |
| `PLATFORM_METRICS_CLOUDFLARE_API_TOKEN` | no | — | Activa las cifras de tráfico web: un token de API de Cloudflare con Zone > Analytics > Read (más Zone > Zone > Read para una zona dada solo por nombre) |
| `PLATFORM_METRICS_CLOUDFLARE_ZONES` | no | `cosmospay.lat,cosmosapp.lat` | Las zonas, separadas por comas: `name` o `name:<32-hex id>` |
| `SWAGGER_ENABLED` | no | desactivado en `production` | Publicar `/docs` (middleware de Express, sin guards) |
| `OPENAPI_SERVER_URL` | no | — | Host del gateway que se fija en el OpenAPI exportado |
| `BLINDPAY_API_KEY` | no | — | API key de la instancia de producción de BlindPay, usada por las keys `prod` |
| `BLINDPAY_INSTANCE_ID` | si hay API key | — | Id de instancia de BlindPay (`in_...`) |
| `BLINDPAY_BASE_URL` | no | `https://api.blindpay.com/v1` | URL base de la API de BlindPay |
| `BLINDPAY_WEBHOOK_SECRET` | si hay API key | — | Secreto Svix para los webhooks entrantes de BlindPay: el valor `whsec_…` completo, cuya clave debe decodificar a al menos 24 bytes (verificado en el arranque) |
| `BLINDPAY_API_KEY_DEV` | no | — | API key de la instancia de desarrollo de BlindPay, usada por las keys `dev`. Sin definir: las rutas de BlindPay responden `503 misconfigured` a las keys `dev` |
| `BLINDPAY_INSTANCE_ID_DEV` | si hay API key de desarrollo | — | Id de la instancia de desarrollo (`in_...`) |
| `BLINDPAY_WEBHOOK_SECRET_DEV` | si hay API key de desarrollo | — | Secreto Svix del endpoint de webhook de la instancia de desarrollo; mismas reglas que `BLINDPAY_WEBHOOK_SECRET` |
| `BLINDPAY_TIMEOUT_MS` | no | `15000` | Timeout del cliente HTTP de BlindPay (ms) |
| `DEFINDEX_API_KEY` | no | — | Clave API de servidor de DeFindex. Las rutas existen solo con `defindex` en `PLUGINS_ENABLED`; sin la clave responden `503 misconfigured` |
| `DEFINDEX_BASE_URL` | no | `https://api.defindex.io` | URL base de la API DeFindex |
| `DEFINDEX_TIMEOUT_MS` | no | `30000` | Timeout HTTP de DeFindex (ms) |
| `DEFINDEX_MAX_FEE_STROOPS` | no | `10000000` | Lo máximo que una transacción de DeFindex construida puede cobrarle a quien la firma, comisión de inclusión y de recursos de Soroban juntas (stroops); una construcción por encima se rechaza con `502 provider_error` |
| `ELDORADO_CLIENT_ID` | no | ninguno | El ClientID que El Dorado entrega a un integrador. Con `ELDORADO_REFERRAL_ID`, activa `POST /v1/onramp/p2p/quotes` y `POST /v1/offramp/p2p/quotes` y atribuye la orden de cada sesión; sin ambos, esas rutas responden `503 misconfigured` |
| `ELDORADO_REFERRAL_ID` | no | ninguno | El ReferralID que acompaña a `ELDORADO_CLIENT_ID` |
| `ELDORADO_PUBLIC_REFERRAL_ID` | no | ninguno | El ReferralID que llevan las cotizaciones y sesiones de la clave pública compartida en lugar de `ELDORADO_REFERRAL_ID`; pide a El Dorado uno con la comisión más alta. Vacío: la clave pública usa `ELDORADO_REFERRAL_ID` |
| `ELDORADO_API_REFERRAL_ID` | no | ninguno | Un ReferralID cuyo tipo de origen es API (no el del widget): el que llevan los inicios de sesión, cotizaciones y órdenes del flujo directo. Con `ELDORADO_CLIENT_ID` y `P2P_DIRECT_SESSION_SECRET` habilita pagar un cobro en ARS desde la página de quien paga (`p2pDirect`). Vacío: el flujo está apagado |
| `P2P_DIRECT_SESSION_SECRET` | no | ninguno | 32 o más bytes aleatorios en base64 o hex (`openssl rand -base64 32`): sella el inicio de sesión de quien paga en el mercado dentro del `X-Payer-Session` que guarda la página (AES-256-GCM). Debe ser distinto de cualquier otro secreto; rotarlo cierra la sesión de todos los pagadores. Vacío: el flujo directo está apagado |
| `ELDORADO_TIMEOUT_MS` | no | `10000` | Presupuesto de una llamada al mercado P2P (ms) |
| `ELDORADO_WEBHOOK_JWKS_URL_MAINNET` | no | `https://api.eldorado.io/api/.well-known/jwks.json` | Dónde publica el mercado P2P las claves con las que firma sus webhooks de órdenes de mainnet (`POST /v1/onramp/p2p/webhooks`) |
| `ELDORADO_WEBHOOK_JWKS_URL_TESTNET` | no | `https://api-testnet.eldorado.io/api/.well-known/jwks.json` | Lo mismo para el sandbox |
| `EXPLORER_OIDC_ISSUER` | no | — | El issuer OIDC propio de Cosmos Explorer, exactamente como lo declara su documento de discovery, por https (el de Authentik termina en barra). Con `EXPLORER_OIDC_CLIENT_ID` activa `GET /v1/explorer/account`, que verifica los access tokens RS256 del explorer contra el JWKS del issuer. Los dos o ninguno (si no, el arranque se rechaza); sin definir, la ruta responde `503 explorer_link_disabled` |
| `EXPLORER_OIDC_CLIENT_ID` | con el issuer | — | El client id OIDC del explorer: el `aud` de un access token tiene que ser exactamente este |
| `KOYWE_API_URL` | no | `https://api.koywe.com` | La API de producción del socio de transferencias (cobros de la red `public`) |
| `KOYWE_API_KEY` | para transferencias en mainnet | — | La clave de API del socio; con `KOYWE_SECRET`, `KOYWE_ORGANIZATION_ID` y `KOYWE_WEBHOOK_SECRET` activa las transferencias en mainnet |
| `KOYWE_SECRET` | con la clave de API | — | El secreto de esa clave |
| `KOYWE_ORGANIZATION_ID` | con la clave de API | — | La organización de Cosmos Pay en el socio: las cuentas de los vendedores son comercios bajo ella |
| `KOYWE_MERCHANT_ID` | para el modo agrupado | — | El comercio propio de Cosmos Pay, usado solo con `KOYWE_POOLED_ENABLED` |
| `KOYWE_WEBHOOK_SECRET` | con la clave de API | — | El secreto con el que se registró el endpoint del webhook (32 caracteres o más); las entregas se verifican con él. Distinto del del sandbox |
| `KOYWE_SANDBOX_API_URL` | no | `https://api-sandbox.koywe.com` | El sandbox del socio (cobros de la red `testnet`) |
| `KOYWE_SANDBOX_API_KEY`, `KOYWE_SANDBOX_SECRET`, `KOYWE_SANDBOX_ORGANIZATION_ID`, `KOYWE_SANDBOX_MERCHANT_ID`, `KOYWE_SANDBOX_WEBHOOK_SECRET` | para transferencias en testnet | — | El mismo juego para el sandbox |
| `KOYWE_SANDBOX_NETWORK` | no | `POLYGON` | Dónde convierte el sandbox cada cobro de prueba: `ETHEREUM`, `POLYGON`, `BASE` o `BSC` |
| `KOYWE_SANDBOX_TOKEN` | no | `USDT` | El token al que convierte: `USDC` o `USDT` (solo `USDT` en `BSC`) |
| `KOYWE_POOLED_ENABLED` | no | `false` | Que el comercio de Cosmos Pay tome los cobros de vendedores sin cuenta aprobada (el dinero pasa por la cuenta de Cosmos Pay) |
| `KOYWE_DOCUMENT_PEPPER` | para transferencias | — | La clave (32 caracteres o más) bajo la que se hashean los documentos de quien paga. Sin ella no se ofrece ninguna transferencia. No cambiarla con transferencias abiertas |
| `KOYWE_ACCOUNT_HOLDER` | no | — | El titular que se muestra para la cuenta agrupada |
| `KOYWE_ALIAS`, `KOYWE_CVU` | no | — | Reemplazan el alias y el CVU (22 dígitos) de la cuenta agrupada |
| `KOYWE_MIN_ARS`, `KOYWE_MAX_ARS` | no | `1000`, `5000000` | Los montos que un cobro puede pedir por transferencia |
| `MANTECA_API_URL` | no | `https://api.manteca.dev` | La API de producción del socio de pagos regionales (la red `public`) |
| `MANTECA_API_KEY` | para pagos locales en mainnet | — | La clave de API del socio, válida para toda la cuenta: se guarda solo en el servidor. Con `MANTECA_WEBHOOK_SECRET` activa los pagos locales en mainnet. Debe ser distinta de la del sandbox |
| `MANTECA_WEBHOOK_SECRET` | con la clave de API | — | El secreto registrado en el socio para sus webhooks (32 caracteres o más). Debe ser distinto del del sandbox |
| `MANTECA_SANDBOX_API_URL` | no | `https://sandbox.manteca.dev` | El sandbox del socio (la red `testnet`; no se mueve dinero real) |
| `MANTECA_SANDBOX_API_KEY`, `MANTECA_SANDBOX_WEBHOOK_SECRET` | para pagos locales en testnet | — | El mismo par para el sandbox |
| `TRUSTLESS_WORK_API_KEY_TESTNET` | para pagos protegidos en testnet | — | API key de Trustless Work para testnet (keys `dev`). Las rutas existen solo con `trustless-work` en `PLUGINS_ENABLED`; sin la key responden `503 misconfigured` en testnet. Requiere `TRUSTLESS_WORK_PLATFORM_SECRET_TESTNET` |
| `TRUSTLESS_WORK_BASE_URL_TESTNET` | no | `https://dev.api.trustlesswork.com` | API V1 de Trustless Work para testnet |
| `TRUSTLESS_WORK_PLATFORM_SECRET_TESTNET` | con la API key | — | La cuenta de plataforma de Cosmos Pay (S...): firma los despliegues y las disputas de la plataforma, paga su XLM y recibe la comisión de la plataforma. Debe confiar en USDC. Es una clave caliente: retira sus comisiones |
| `TRUSTLESS_WORK_RESOLVER_SECRET_TESTNET` | para `REFUND_BUYER` / `RELEASE_MERCHANT` | — | El resolutor automático de disputas (S...). Sin definir: esas políticas responden `503 misconfigured` al crear. Debe ser distinta de la clave de plataforma |
| `TRUSTLESS_WORK_OPS_RESOLVER_TESTNET` | para `MANUAL_REVIEW` | — | La dirección (G...) del resolutor de operaciones, que firma en una wallet. Sin definir: `MANUAL_REVIEW` responde `503 misconfigured` al crear. Debe ser distinta de las dos claves |
| `TRUSTLESS_WORK_DEPLOYER_CONTRACT_TESTNET` | no | — | Valor fijado: un despliegue debe llamar a este contrato deployer de Trustless Work (C...). Sin definir, el que se usa se registra en el log en cada despliegue |
| `TRUSTLESS_WORK_CONTRACT_WASM_HASH_TESTNET` | no | — | Valor fijado: un despliegue debe instalar este wasm de contrato (64 hex). Sin definir, el que se instala se registra en el log en cada despliegue |
| `TRUSTLESS_WORK_*_MAINNET` | no | — | El mismo conjunto para las keys `prod` (`_API_KEY`, `_BASE_URL` con valor por defecto `https://api.trustlesswork.com`, `_PLATFORM_SECRET`, `_RESOLVER_SECRET`, `_OPS_RESOLVER`, `_DEPLOYER_CONTRACT`, `_CONTRACT_WASM_HASH`) |
| `TRUSTLESS_WORK_PLATFORM_FEE_BPS` | no | `165` | Comisión de Cosmos Pay sobre un pago protegido, en puntos básicos; Trustless Work suma sus 30 fijos (1,95 % en total). Se aplica a los pagos creados después de un cambio |
| `TRUSTLESS_WORK_TIMEOUT_MS` | no | `30000` | Presupuesto de una llamada a Trustless Work (ms) |
| `TRUSTLESS_WORK_MAX_FEE_STROOPS` | no | `20000000` | Lo máximo que una transacción de pago protegido puede cobrarle a quien la firma, comisión de inclusión y de recursos de Soroban juntas (stroops); una construcción por encima se rechaza con `502 provider_error`. 2 XLM, por el despliegue |
| `PLUGINS_ENABLED` | no | — | Slugs, separados por comas, de los plugins que sirve este despliegue: los aislados de `plugins/` y los nativos `blindpay`, `defindex`, `eldorado` y `trustless-work`. Vacío no sirve ninguno; un plugin no listado nunca se carga |
| `PLUGINS_SECRET` | cuando un plugin habilitado tiene ajustes secretos | — | Sella los ajustes secretos de las instalaciones de plugins (mínimo 32 caracteres). Cambiarlo deja ilegibles todos los secretos de plugins guardados |
| `PLUGINS_TRUSTED_KEYS` | no | — | Firmantes cuyos plugins corren aquí además de soporte de Cosmos Pay: `<keyId>:<clave pública Ed25519 en base64url>` separados por comas. Un plugin firmado por otro, o modificado después de firmarse, detiene el arranque |
| `PLUGINS_ALLOW_UNSIGNED` | no | `false` | Ejecutar plugins sin `signature.json`, para escribir uno en local. Solo se acepta con `NODE_ENV` en `development` o `test` y `STELLAR_NETWORK` distinto de `public` |
| `KYC_REDIRECT_URL_WHITELIST` | no | — | Lista de hosts permitidos por consumidor para las redirecciones de KYC |
| `WALLET_AUTH_AUTHENTIK_API_TOKEN` | para el Google / GitHub propio de una app | — | Un token de la API de Authentik con permiso para administrar sources, flows y stages. Con él, el cliente OAuth guardado de una app de wallet pasa a ser una source de Authentik solo de esa app (`PUT /v1/wallet-apps/{id}/oauth/{method}`). Necesita `WALLET_AUTH_OIDC_ISSUER` (la API de Authentik está en su origen) y se rechaza en un servidor de recuperación. Sin definir: guardar un cliente es `503 misconfigured`, y las apps usan solo las sources de Google y GitHub del despliegue |
| `WALLET_AUTH_RETURN_URLS` | no | — | URLs de la app, separadas por comas, a las que el callback del inicio de sesión de la wallet puede redirigir (`returnTo` en `POST /v1/wallet/auth/oauth/authorize`): un esquema propio, un universal/app link, o `http://127.0.0.1/…` (cualquier puerto). Coincidencia exacta; una entrada en http plano fuera de loopback, con query o con `javascript:`/`data:`/`file:` se rechaza al arrancar. Sin definir, todo callback muestra la página y un `returnTo` es `400 wallet_return_url_not_allowed` |
| `WALLET_AUTH_SIGNERS_HORIZON_URL` | no | el Horizon de `STELLAR_NETWORK` | Lista quién puede firmar por una cuenta; se consulta cuando una wallet recuperada firma con la clave que reemplazó a su clave maestra. Debe ser el ledger donde viven las wallets: otro responde 404 y el inicio de sesión es `400 wallet_signature_invalid` |
| `WALLET_RECOVERY_SPONSOR_NETWORK_PASSPHRASE` | no | la passphrase de `STELLAR_NETWORK` | Red para la que se arma el setup de recuperación patrocinado (`POST /v1/wallet/recovery/setup`) |
| `WALLET_RECOVERY_SPONSOR_HORIZON_URL` | no | el Horizon de `STELLAR_NETWORK` | Horizon del que el setup de recuperación patrocinado lee la cuenta |
| `RATE_LIMIT_ENABLED` | no | `true` | Límites por dirección en las rutas que gastan XLM. Interruptor de incidentes |
| `RATE_LIMIT_PRUNE_INTERVAL_MS` | no | `600000` | Intervalo de depuración de las ventanas del contador (ms, mín. 1000) |
| `ZK_PAYMENTS_TESTNET_TOKEN` | para pagos privados en testnet | ninguno | El token confidencial de Cosmos Pay en testnet (C...). Su presencia activa los pagos privados para las keys `dev`; con él, todas las demás variables del conjunto salvo `_RPC_URL` son obligatorias en el arranque |
| `ZK_PAYMENTS_TESTNET_AUDITOR_REGISTRY` | con el token | ninguno | El registro de auditores que guarda la clave de Cosmos Pay bajo el id 0 (C...) |
| `ZK_PAYMENTS_TESTNET_VERIFIER` | con el token | ninguno | El registro de verificadores UltraHonk con el que el token comprueba las pruebas (C...) |
| `ZK_PAYMENTS_TESTNET_AUDITOR_SECRET` | con el token | ninguno | El escalar `k` del auditor (64 hex): todo monto confidencial del token se descifra con él. Un secreto del mismo peso que el secreto del gateway; nunca en el repositorio |
| `ZK_PAYMENTS_TESTNET_FEE_ACCOUNT` | con el token | ninguno | La cuenta a la que se transfiere la comisión del 0,18 % (G...), registrada en el token |
| `ZK_PAYMENTS_TESTNET_DEPLOYED_LEDGER` | con el token | ninguno | El ledger en el que se desplegó el token, desde donde una wallet reconstruye su saldo |
| `ZK_PAYMENTS_TESTNET_RPC_URL` | no | `https://soroban-testnet.stellar.org` | El RPC de Soroban a través del cual los pagos privados leen la cadena; su network passphrase se comprueba antes de usarlo |
| `ZK_PAYMENTS_MAINNET_*` | no | ninguno | El mismo conjunto para las keys `prod` (`_TOKEN`, `_AUDITOR_REGISTRY`, `_VERIFIER`, `_AUDITOR_SECRET`, `_FEE_ACCOUNT`, `_DEPLOYED_LEDGER`, `_RPC_URL`). Sin definir: los pagos privados están apagados en mainnet. `_RPC_URL` no tiene valor por defecto ahí y es obligatoria con el conjunto |

La variable heredada `STELLAR_HORIZON_URL` se rechaza en el arranque — usar
`STELLAR_HORIZON_URL_PUBLIC` / `STELLAR_HORIZON_URL_TESTNET` en su lugar.

## Primeros pasos

```bash
cp .env.example .env          # set DATABASE_URL and a strong APISIX_GATEWAY_SECRET
npm install
npm run db:generate           # prisma generate
npm run db:migrate            # create the schema (needs a running Postgres)
npm run start:dev
```

Generar un secreto:

```bash
openssl rand -hex 32
```

Ejecutar las mismas verificaciones que ejecuta CI (no se necesita base de datos —
Prisma está mockeado):

```bash
npm run lint
npm test                 # unit suites (src/**/*.spec.ts)
npm run test:e2e         # e2e suites (test/*.e2e-spec.ts)
npm run openapi:check    # the committed contract matches the controllers
npm run readme:check     # the seven READMEs match in structure and list every route
```

## Configuración de rutas en APISIX

El helper de rutas de la plataforma para desarrolladores (`paydev/src/utils/apisix.ts`)
ya convierte `Authorization: Bearer <token>` en el header `apikey`, valida `key-auth`
y elimina las credenciales antes de reenviar. Para apuntar una ruta a este servicio,
agregar la **inyección del secreto del gateway** al plugin `proxy-rewrite` para que el
header llegue aquí — y eliminar cualquier copia enviada por el cliente:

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

`key-auth` reenvía `X-Consumer-Username` / `X-Credential-Identifier` al upstream
después de una autenticación exitosa, sobrescribiendo cualquier copia enviada por el
cliente, y el guard depende de eso.

> **La lista de eliminación es un control de seguridad, y no puede verificarse desde
> este repositorio.** Este servicio acepta tal cual cada header de esa lista;
> `X-Gateway-Secret` solo demuestra que la solicitud pasó por un gateway, no que esos
> valores sean honestos. Revisar la lista cada vez que se agrega o se copia una ruta.
> `X-Cosmos-Internal` ya no depende de ella — el servicio verifica un MAC firmado con
> el secreto del gateway —, pero cada header `X-Consumer-*` sí, y una ruta que reenvíe
> la copia de un cliente le permite nombrar a cualquier consumidor. Mantener el servicio
> en una red privada para que APISIX sea la única vía de entrada; el secreto compartido
> es una segunda capa, no la única.
>
> En producción, la ausencia de `X-Plan-Swap-Fee-Bps` devuelve `503` en lugar de
> recurrir al valor por defecto del entorno.
