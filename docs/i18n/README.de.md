# Cosmos Pay — Zahlungs-Microservice

[English](../../README.md) · [Español](./README.es.md) · [Português](./README.pt.md) · **Deutsch** · [Français](./README.fr.md) · [हिन्दी](./README.hi.md) · [简体中文](./README.zh.md)

Zahlungs-Microservice auf Basis von **NestJS 12** + **Prisma 7 (PostgreSQL)**.

Er ist eine *eigenständige* Anwendung, getrennt von der Cosmos-Entwicklerplattform
(`paydev`). Die Entwicklerplattform ist ein Dashboard: Sie **stellt** API-Keys für
Entwickler **aus** und **zeigt** deren Daten. Sie liegt im Pfad keiner Anfrage, die
ein Client stellt — jeder Aufruf läuft Client → APISIX → dieser Dienst, sodass die
Plattform ausfallen kann, ohne dass eine Wallet oder eine Integration es bemerkt
(siehe [Keine Anfrage hängt von der Entwicklerplattform ab](#keine-anfrage-hängt-von-der-entwicklerplattform-ab)).
Dieser Dienst steht **hinter APISIX**, das jede Anfrage lastverteilt und
authentifiziert, bevor es sie hierher weiterleitet. Er sieht nie rohe API-Keys — er
vertraut ausschließlich dem, was das Gateway weiterleitet.

## Wie „nur APISIX“ durchgesetzt wird

Eine Anfrage wird nur akzeptiert, wenn **beide** Bedingungen erfüllt sind (siehe
`src/common/guards/apisix.guard.ts`):

1. **Gemeinsames Gateway-Secret.** Die Anfrage trägt `X-Gateway-Secret`, das in
   konstanter Zeit mit `APISIX_GATEWAY_SECRET` verglichen wird. APISIX *injiziert*
   diesen Header in jede weitergeleitete Anfrage und *entfernt* jede vom Client
   mitgeschickte Kopie, sodass ein korrekter Wert nur vom Gateway stammen kann.
   (Defense in Depth — kombinieren Sie das mit Netzwerkisolation, damit der Dienst
   nicht direkt erreichbar ist.)
2. **Authentifizierter Consumer.** Das `key-auth`-Plugin von APISIX leitet nach der
   Prüfung des API-Keys des Aufrufers `X-Consumer-Username` (und
   `X-Credential-Identifier`) weiter. Der Guard verlangt, dass der Consumer-Header
   vorhanden ist, was belegt, dass der Key vorgelagert authentifiziert wurde.

Routen können sich mit `@Public()` ausnehmen (verwendet für die Health-Probes, die der
Orchestrator direkt aufruft). Die Durchsetzung ist immer aktiv — es gibt kein Flag zum
Abschalten. Für die lokale Entwicklung betreiben Sie den Dienst hinter APISIX oder
senden `X-Gateway-Secret` + die `X-Consumer-*`-Header selbst.

`/v1/admin` ist mandantenübergreifend, daher verlangt `AdminGuard` zusätzlich, dass
`X-Cosmos-Internal` einen frischen MAC trägt, der mit dem Gateway-Secret gebildet wird
(`src/admin/console-marker.ts`). API-Key-Aufrufer besitzen dieses Secret nie, sodass nur
ein Backend, das den Dienst direkt aufruft, einen erzeugen kann — die
Entwicklerplattform, die entscheidet, ob das angemeldete Konto Owner oder Admin ist. Es
gibt kein separates Admin-Credential. APISIX entfernt den Header zusätzlich aus allem,
was es weiterleitet, aber das ist Defence in Depth: Eine Route, die ihn zu entfernen
vergisst, leitet einen Wert weiter, den kein Client fälschen könnte.

Die Pipeline:

```
request → ApisixContextMiddleware  (reads consumer headers → req.gatewayConsumer)
        → ApisixGuard (APP_GUARD)  (verifies secret + consumer, or @Public bypass)
        → ValidationPipe           (DTO validation)
        → Controller / Service     (@CurrentConsumer() gives the consumer)
```

## Projektstruktur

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
  checkout-sessions/              Checkout-Sessions: ein Kauf, angeboten auf jede Art, wie der Händler bezahlt werden kann,
                                  ein Webhook; GET /v1/payment-links/checkout-sessions/{id}: die Sicht des Käufers, ohne Schlüssel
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
  wallet-apps/                    Wallet-Apps: die eigenen Apps einer Organisation, die ihre Nutzer mit der
                                  Wallet-Anmeldung anmelden (Register, Origins, Nutzer pro App, Identitäts-Tokens
                                  und ihr Schlüsselsatz)
  mailer/                         this service's own sender (SMTP): sign-in, recovery and receipt mail
  gateway-keys/                   mints wallet accounts' keys in APISIX (admin client, consumer forwarder)
  analytics/                      summary, balances, API logs, webhook logs
  activity/                       client telemetry ingest + feed (wallet, dashboard)
  admin/                          cross-tenant platform admin (console-only), audited
  platform-metrics/               the platform's own daily figures for the console's monthly and yearly summaries
                                  (aggregates only): sources, the daily job, the Stellar wallets' on-chain moves
  audit/                          audit-trail writer, called inside other modules' transactions
  payment-request-rails/          Erweiterungspunkt zwischen dem Plugin, dem die Zahlungsanforderungen gehören (sein Ledger),
                                  und den Plugins, die sie anders bezahlen (eine Schiene, z. B. `transfer`)
  plugins/                        plugin runtime + SDK (sdk.ts): folder loader, signatures, V8-isolate sandbox
  native-plugins/                 first-party plugins, imported only when PLUGINS_ENABLED names them:
    blindpay/                     BlindPay: client, Svix verify, sync + webhook, kyc/, onramp/, offramp/, admin/
    defindex/                     DeFindex vaults (Stellar)
    eldorado/                     P2P-On-Ramp und -Off-Ramp: Landeswährung und Stablecoins bei El Dorado (Arbitrum)
    koywe/                        Banküberweisungen in ARS für QR-Zahlungen: Verkäuferkonten (gehostetes KYB),
                                  Einzahlungsanweisungen, signierter Webhook des Partners, Umwandlung in den Token, Sweep
    manteca/                      lokale Zahlungen in Lateinamerika: die Identitätsprüfung des Kontoinhabers
                                  beim regionalen Zahlungspartner, der signierte Webhook des Partners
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

Alle Routen sind unter `/v1` versioniert (URI-Versionierung).

Jede Route ist im [Routenindex](#routenindex) unten mit ihrem Scope aufgeführt.
**Request- und Response-Schemas stehen im generierten OpenAPI-Vertrag**, der bei
jedem CI-Lauf aus den Controllern und DTOs neu erzeugt wird
(`npm run openapi:check` lässt den Build fehlschlagen, wenn er abweicht):

- `openapi/openapi.json` / `openapi/openapi.yaml` — eingecheckt, im Diff überprüfbar
- `/docs` — Swagger UI, wenn `SWAGGER_ENABLED=true`
- `/docs/json`, `/docs/yaml` — dieselbe Spezifikation, live ausgeliefert

| Bereich           | Basispfad                | Funktion                                                  |
| ----------------- | ------------------------ | --------------------------------------------------------- |
| Zahlungsabsichten   | `/v1/payment-intents`    | `pay`-Absichten auf Stellar (SEP-7), Solana (Solana Pay) und Monad (EIP-681), SEP-7-`tx`, Validierung, On-Chain-Beobachter |
| Zahlungslinks       | `/v1/payment-links`      | Eine Zahlungsabsicht, wie der Zahlende sie sieht, für gehostete Checkout-Seiten, und eine P2P-Zahlungsanforderung in Landeswährung (`/fiat/{id}`) — ohne API-Key (`@Public`) |
| Checkout-Sessions | `/v1/checkout/sessions` | Ein Kauf, angeboten auf jede Art, wie Sie bezahlt werden können, ein Webhook; die Seite des Käufers liest `/v1/payment-links/checkout-sessions/{id}` (`@Public`) |
| Swaps             | `/v1/swaps`              | Path-Payment-Quote, unsigniertes XDR bauen, signiertes übermitteln · Solana über Jupiter, Monad über Kuru Flow |
| Chain-übergreifende Swaps | `/v1/cross-chain-swaps` | Zwischen 35 Netzwerken über NEAR Intents (Stellar, Solana, Monad, EVM-Chains, Bitcoin und die UTXO-Coins, ...): Quote, Einzahlungsadresse, Status |
| USDT0             | `/v1/usdt0`              | USDT0 von Stellar an 21 EVM-Netzwerke über LayerZero (natives USDT auf Ethereum), nur Mainnet: Quote, Bauen, Übermitteln, Status |
| USDC-Brücke       | `/v1/cctp`               | USDC von Stellar als natives USDC an 8 Netzwerke (EVM und Solana) über Circle CCTP V2, nur Mainnet: Quote, Bauen, Übermitteln, Status |
| Private Zahlungen | `/v1/zk-payments`        | Vertrauliche Zahlungen auf dem vertraulichen Token von Cosmos Pay (Betrag on-chain verborgen, 0,18 % Provision), vorerst nur Testnet |
| Privater Checkout | `/v1/zk-checkout`        | Die Hälfte einer privaten Zahlung auf Seiten des Zahlenden: sie lesen, sie bestätigen, die Netzwerkkonfiguration (`@Public`) |
| Liquiditätspools  | `/v1/liquidity-pools`    | AMM-Einzahlung / -Auszahlung, Positionen, Provision auf Gewinn |
| Webhooks          | `/v1/webhooks`           | Endpunkt-CRUD, Secret-Rotation, Zustellungen, erneute Zustellung |
| KYC               | `/v1/kyc`                | Receiver (KYC/KYB), Wallets, Bankkonten, Dokument-Upload  |
| Onramp            | `/v1/onramp`             | Payin-Quotes, Payins, virtuelle Konten                    |
| P2P-On-Ramp | `/v1/onramp/p2p` | Landeswährung zu jedem Token auf den Chains, die der Marktplatz listet, über P2P-Verkäufer: Markt, Tokens, festes Angebot, Kaufsitzungen, Kassieren per QR-Code (Zahlungsanforderungen) |
| Offramp           | `/v1/offramp`            | Payout-Quotes, Autorisierung, Payouts (vom Client signiert) |
| P2P-Off-Ramp | `/v1/offramp/p2p` | Jeder gelistete Token zu Landeswährung über P2P-Käufer: Markt, Tokens, festes Angebot, Verkaufssitzungen |
| Produkte          | `/v1/products`           | Händlerkatalog                                            |
| Kunden            | `/v1/customers`          | Aus Intents abgeleitete Zahlerdatensätze                  |
| Aliase            | `/v1/aliases`            | Beanspruchbare Zahlungs-Handles: beanspruchen, auflösen, wiederherstellen |
| Wallet-Anmeldung | `/v1/wallet` | Google / GitHub / E-Mail-Code, und das verschlüsselte Seed-Backup |
| Einfache Wiederherstellung | `/v1/wallet/easy-recovery` | Ein Wallet über ein Fünf-Minuten-Postfach, das dieser Dienst nicht öffnen kann, zwischen zwei Geräten umziehen |
| Explorer | `/v1/explorer` | Die Cosmos-Wallet-Wallets und die letzten Aktivitäten der Person, die im Cosmos Explorer angemeldet ist, hinter dem eigenen Access-Token des Explorers (`@Public`) |
| Wallet-Apps | `/v1/wallet-apps` | Ihre eigene App meldet ihre Nutzer mit der Wallet-Anmeldung an (non-custodial): Register, Nutzer, Schlüssel der Identitäts-Tokens |
| Assets            | `/v1/assets`             | Kuratiertes Asset-Register pro Netzwerk                   |
| Öffentlicher Key  | `/v1/public-key`         | Der gemeinsame öffentliche API-Key, ohne Key ausgeliefert (`@Public`) |
| Geschützte Zahlungen | `/v1/protected-payments` | Zahlungen, die bis zur Lieferung in einem Trustless-Work-Contract gehalten werden (USDC auf Stellar, 1,95 %): erstellen, versenden, genehmigen, freigeben, anfechten |
| Geschützte Zahlungslinks | `/v1/protected-payment-links` | Die Seite des Käufers bei einer geschützten Zahlung: lesen, finanzieren, bestätigen, freigeben, anfechten (`@Public`) |
| Analytik          | `/v1/summary`, `/v1/balances`, `/v1/logs` | Dashboard-Aggregate (Zahlungen, Swaps, Liquidität, Webhooks) und Logs |
| Aktivität         | `/v1/activity`           | Vom Client gemeldete Events: Aufnahme, Feed, Zusammenfassung |
| Plugins           | `/v1/plugins`            | Einkompilierte Erweiterungen unter einem Slug, pro Tenant installiert |
| Admin             | `/v1/admin`              | Mandantenübergreifende Lese-/Schreibzugriffe — nur Plattform-Konsole, auditiert |
| Health            | `/v1/health`             | Liveness / Readiness (`@Public`)                          |

### Routenindex

Jede Route, die dieser Dienst bereitstellt. **Scope** ist das, was der API-Key besitzen
muss — *eines von* bedeutet, dass einer der aufgeführten Scopes genügt, und `—` bedeutet
jeden authentifizierten Key. **Öffentlicher Key** markiert die Routen, die der gemeinsame
öffentliche Key aufrufen darf (siehe
[Der gemeinsame öffentliche API-Key](#der-gemeinsame-öffentliche-api-key)). Eine mit
*Plattform-Konsole* markierte Route nimmt überhaupt keinen API-Key an; nur das
Konsolen-Backend erreicht sie. Pfade verwenden die OpenAPI-Form `{param}`.

| Methode | Pfad | Scope | Öffentlicher Key |
| ------- | ---- | ----- | ---------------- |
| GET | `/v1/activity/events` | `activity:read` |  |
| POST | `/v1/activity/events` | `activity:write` | ✓ |
| GET | `/v1/activity/summary` | `activity:read` |  |
| GET | `/v1/admin/audit-logs` | Plattform-Konsole |  |
| GET | `/v1/admin/chain-swaps` | Plattform-Konsole |  |
| GET | `/v1/admin/consumers` | Plattform-Konsole |  |
| GET | `/v1/admin/cross-chain-swaps` | Plattform-Konsole |  |
| GET | `/v1/admin/customers` | Plattform-Konsole |  |
| GET | `/v1/admin/metrics/daily` | Plattform-Konsole |  |
| GET | `/v1/admin/metrics/summary` | Plattform-Konsole |  |
| GET | `/v1/admin/payins` | Plattform-Konsole |  |
| GET | `/v1/admin/payment-intents` | Plattform-Konsole |  |
| GET | `/v1/admin/payouts` | Plattform-Konsole |  |
| GET | `/v1/admin/products` | Plattform-Konsole |  |
| GET | `/v1/admin/protected-payments` | Plattform-Konsole |  |
| POST | `/v1/admin/protected-payments/{id}/resolve` | Plattform-Konsole |  |
| POST | `/v1/admin/protected-payments/{id}/submit` | Plattform-Konsole |  |
| GET | `/v1/admin/receivers` | Plattform-Konsole |  |
| PATCH | `/v1/admin/receivers/{id}/access` | Plattform-Konsole |  |
| POST | `/v1/admin/receivers/{id}/approve` | Plattform-Konsole |  |
| POST | `/v1/admin/receivers/{id}/enable` | Plattform-Konsole |  |
| POST | `/v1/admin/receivers/{id}/tos` | Plattform-Konsole |  |
| GET | `/v1/admin/summary` | Plattform-Konsole |  |
| GET | `/v1/admin/swaps` | Plattform-Konsole |  |
| GET | `/v1/admin/wallet-apps` | Plattform-Konsole |  |
| POST | `/v1/admin/wallet-apps/{id}/approve` | Plattform-Konsole |  |
| POST | `/v1/admin/wallet-apps/{id}/reject` | Plattform-Konsole |  |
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
| POST | `/v1/blindpay/webhooks` | keiner — `@Public()`, Svix-Signatur |  |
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
| GET | `/v1/explorer/account` | keiner, `@Public()`: das eigene Bearer-Token des Explorers, Budget pro Client-Adresse |  |
| GET | `/v1/health/liveness` | keiner — `@Public()` |  |
| GET | `/v1/health/readiness` | keiner — `@Public()` |  |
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
| GET | `/v1/liquidity-pools` | eines von `liquidity:read`, `swaps:read` | ✓ |
| POST | `/v1/liquidity-pools/deposit` | eines von `liquidity:write`, `swaps:write` | ✓ |
| GET | `/v1/liquidity-pools/operations` | eines von `liquidity:read`, `swaps:read` |  |
| GET | `/v1/liquidity-pools/operations/{id}` | eines von `liquidity:read`, `swaps:read` |  |
| POST | `/v1/liquidity-pools/operations/{id}/submit` | eines von `liquidity:write`, `swaps:write` | ✓ |
| GET | `/v1/liquidity-pools/positions` | eines von `liquidity:read`, `swaps:read` | ✓ |
| POST | `/v1/liquidity-pools/withdraw` | eines von `liquidity:write`, `swaps:write` | ✓ |
| GET | `/v1/liquidity-pools/{poolId}` | eines von `liquidity:read`, `swaps:read` | ✓ |
| GET | `/v1/defindex/vaults` | eines von `liquidity:read`, `swaps:read` |  |
| GET | `/v1/defindex/vaults/{vault}` | eines von `liquidity:read`, `swaps:read` |  |
| GET | `/v1/defindex/vaults/{vault}/balance` | eines von `liquidity:read`, `swaps:read` |  |
| POST | `/v1/defindex/vaults/{vault}/deposit` | eines von `liquidity:write`, `swaps:write` |  |
| POST | `/v1/defindex/vaults/{vault}/withdraw` | eines von `liquidity:write`, `swaps:write` |  |
| POST | `/v1/defindex/submit` | eines von `liquidity:write`, `swaps:write` |  |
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
| POST | `/v1/local-payments/webhooks` | keiner: `@Public()`, vom regionalen Zahlungspartner signiert; nicht im OpenAPI-Vertrag |  |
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
| POST | `/v1/onramp/p2p/webhooks` | keiner: `@Public()`, vom P2P-Marktplatz signiert; nicht im OpenAPI-Vertrag |  |
| GET | `/v1/onramp/transfer/account` | `onramp:read` | ✓ |
| POST | `/v1/onramp/transfer/account` | `onramp:write` | ✓ |
| POST | `/v1/onramp/transfer/webhooks` | keiner: `@Public()`, vom Banküberweisungspartner signiert; nicht im OpenAPI-Vertrag |  |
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
| GET | `/v1/payment-links/{id}` | keiner — `@Public()`, Budget pro Client-Adresse |  |
| POST | `/v1/payment-links/{id}/transaction` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| POST | `/v1/payment-links/{id}/events` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| GET | `/v1/payment-links/{id}/solana-pay` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| POST | `/v1/payment-links/{id}/solana-pay` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| GET | `/v1/payment-links/{id}/deposit-assets` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| POST | `/v1/payment-links/{id}/quote` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| POST | `/v1/payment-links/{id}/deposits` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| GET | `/v1/payment-links/{id}/deposits/{depositId}` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| POST | `/v1/payment-links/{id}/payer` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| GET | `/v1/payment-links/checkout-sessions/{id}` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| GET | `/v1/payment-links/fiat/{id}` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| POST | `/v1/payment-links/fiat/{id}/sessions` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| POST | `/v1/payment-links/fiat/{id}/direct/login` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| POST | `/v1/payment-links/fiat/{id}/direct/login/verify` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| GET | `/v1/payment-links/fiat/{id}/direct/kyc` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| POST | `/v1/payment-links/fiat/{id}/direct/kyc/details` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| POST | `/v1/payment-links/fiat/{id}/direct/kyc/phone` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| GET | `/v1/payment-links/fiat/{id}/direct/accounts` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| POST | `/v1/payment-links/fiat/{id}/direct/orders` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| GET | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| POST | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}/paid` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| POST | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}/cancel` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| POST | `/v1/payment-links/fiat/{id}/transfers` | keiner: `@Public()`, Budget pro Client-Adresse |  |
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
| GET | `/v1/protected-payment-links/{id}` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| POST | `/v1/protected-payment-links/{id}/approve` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| POST | `/v1/protected-payment-links/{id}/dispute` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| POST | `/v1/protected-payment-links/{id}/fund` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| POST | `/v1/protected-payment-links/{id}/release` | keiner: `@Public()`, Budget pro Client-Adresse |  |
| POST | `/v1/protected-payment-links/{id}/submit` | keiner: `@Public()`, Budget pro Client-Adresse |  |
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
| GET | `/v1/wallet-apps/jwks/{id}` | keiner, `@Public()`, Budget pro Client-Adresse |  |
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
| GET | `/v1/zk-checkout/config` | keiner, `@Public()`, Budget pro Client-Adresse |  |
| GET | `/v1/zk-checkout/{id}` | keiner, `@Public()`, Budget pro Client-Adresse |  |
| POST | `/v1/zk-checkout/{id}/confirm` | keiner, `@Public()`, Budget pro Client-Adresse |  |
| GET | `/v1/zk-payments` | `payments:read` |  |
| POST | `/v1/zk-payments` | `payments:write` |  |
| GET | `/v1/zk-payments/config` | `payments:read` |  |
| GET | `/v1/zk-payments/{id}` | `payments:read` |  |

### Fehlerantworten

Jeder Fehler liefert denselben Umschlag, und `code` ist der stabile,
maschinenlesbare Teil — verzweigen Sie anhand dieses Werts statt anhand von
`message`, das Fließtext ist und umformuliert werden kann:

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

Der Umschlag und die vollständige `code`-Enum werden in der OpenAPI-Spezifikation als
`ApiErrorBodyEntity` veröffentlicht (Quelle: `ApiErrorCode` in
`src/common/errors/api-error.ts`). Jede Operation dokumentiert nur die Status, die sie
tatsächlich zurückgeben kann, und jeder Status trägt ein Beispiel pro möglichem `code` –
die echte Meldung, mit passendem `statusCode` und `error` –, sodass Swagger UI und ein
Postman-Import den Body zeigen, den Sie wirklich erhalten. **Einmal veröffentlichte
Codes werden nie umbenannt**; neue können hinzukommen, behandeln Sie einen unbekannten
Code daher gemäß seinem HTTP-Status.

Einige Codes tragen zusätzlich `details`, ein Objekt mit maschinenlesbaren Fakten
zu diesem Fehler, zwischen `message` und `path`; das Beispiel des Codes in der
Spec zeigt es. Derzeit tut das nur `easy_recovery_code_invalid`
(`"details": { "attemptsLeft": 4 }`). Kein anderer Umschlag hat einen
`details`-Schlüssel.

Einige, die leicht verwechselt werden:

| Code | Status | Bedeutung |
| ---- | ------ | --------- |
| `insufficient_scope` | 403 | Dem API-Key fehlt der Scope. Stellen Sie den Key neu aus |
| `account_disabled` | 403 | Ein Operator hat dieses Fiat-Konto deaktiviert. Kein Problem des Keys |
| `gateway_required` | 403 | Die Anfrage kam nicht über APISIX |
| `admin_console_only` | 403 | Die Route gehört zur Plattform-Konsole (`/v1/admin`). Kein API-Key kann sie aufrufen |
| `idempotency_conflict` | 409 | Dieser `Idempotency-Key` (oder dieses Payment-Intent-Memo) hat bereits eine Ressource für eine *andere* Anfrage erzeugt. Wiederholen Sie die ursprüngliche Anfrage oder verwenden Sie einen neuen Key |
| `kyc_state_invalid` | 409 | Ein unzulässiger KYC-Zustandsübergang — keine doppelte Anfrage |
| `operation_in_flight` | 409 | Eine kollidierende Operation wird noch abgewickelt |
| `payload_expired` | 409 | Der Body der Zustellung hat die Aufbewahrungsfrist überschritten und kann nicht erneut gesendet werden |
| `provider_unavailable` | 502/503/504 | BlindPay oder Horizon ist nicht erreichbar. Erneut versuchen |
| `misconfigured` | 503 | Ein serverseitiger Konfigurationsfehler. Ein erneuter Versuch hilft nicht |

### Betrieb mit mehr als einem Replikat

APISIX verteilt die Last auf mehrere Instanzen, daher läuft jeder Hintergrund-Timer auf
jedem Replikat. Statusänderungen sind bereits sicher — jede ist ein abgesichertes
`updateMany`-Compare-and-Swap —, doppelte Ticks würden aber die Horizon-Aufrufe gegen
eine API mit Rate Limit vervielfachen. Deshalb nimmt jeder Timer einen
PostgreSQL-**Advisory-Lock auf Transaktionsebene** (`AdvisoryLockService`) und
überspringt seinen Tick, wenn ein anderes Replikat ihn hält:

| Timer                          | Lock-Schlüssel           |
| ------------------------------ | ------------------------ |
| `SettlementObserverService`    | `SettlementObserver`     |
| `PaymentIntentObserverService`       | `PaymentIntentObserver`  |
| `RequestLogRetentionService`   | `RequestLogRetention`    |
| Sweeper für Webhook-Zustellungen | `WebhookDeliverySweeper` |
| `RateLimitPruneService`        | `RateLimitPrune`         |
| `AliasChallengeSweeperService` | `AliasChallengeSweeper`  |

`pg_try_advisory_xact_lock` blockiert nie und wird am Ende der Transaktion freigegeben,
auch bei einem Absturz oder einer abgebrochenen Verbindung. Anders als ein Lock auf
Sitzungsebene funktioniert er auch hinter PgBouncer im Transaction-Pooling-Modus.

Lock-IDs stehen in der Enum `AdvisoryLockKey`. Nummerieren Sie eine bestehende ID nicht
um — während eines Rolling Deploys würden alte und neue Replikate unterschiedliche Locks
nehmen — und verwenden Sie keine ausgemusterte ID wieder.

**Mehrere Instanzen aus einem Checkout, lokal.** `npm run dev:local` startet die API und
eine zweite Replik aus einer einzigen `.env`; `npm run dev:local -- recovery` startet die API
und die beiden Recovery-Server (A auf `:3002`, B auf `:3003`, Testnet), und `-- all` alle
vier. Nur was sich pro Instanz unterscheidet, steht in `dev-instances.json` (von git
ignoriert; der erste Lauf legt sie aus `dev-instances.example.json` an und erzeugt die
Schlüssel jedes Recovery-Servers genau einmal — behalten Sie sie, diese Schlüssel leiten
Signer ab, die im Ledger stehen): Ein Schlüssel dort ersetzt den aus `.env`, `""` entfernt
ihn, und ein verschachteltes Objekt ist ein Präfix (`{ "RECOVERY": { "ROLE": "a" } }` ist
`RECOVERY_ROLE=a`). Ein einziger Watch-Build kompiliert nach `dist-local/` und kommt
`npm run dev` daher nie in `dist/` in die Quere — er startet aber auch die API, also nutzen
Sie das eine oder das andere. Die Repliken teilen `DATABASE_URL` und Secrets: Nichts ist
Zustand pro Prozess. Tragen Sie beide im APISIX-Upstream ein (`COSMOS_API_URL` der Developer
Platform, kommagetrennt, dann dort `npm run sync:route`).

### Zahlungsvalidierung und der On-Chain-Observer

Eine Zahlung wird an genau einer Stelle gegen das Stellar-Netzwerk bestätigt
(`StellarVerifierService`): Die Transaktion muss **erfolgreich** sein, eine **native
(XLM-)Zahlung** an die `destination` des Intents über den **exakten Betrag** enthalten,
— wenn der Intent ein Memo hat — ein **übereinstimmendes Memo** tragen
(`memo_type: id`) und **frühestens eine Minute vor dem Anlegen des Intents**
abgeschlossen worden sein (`TX_CREATED_AT_SKEW_MS`). Diese Altersgrenze verhindert,
dass eine alte On-Chain-Zahlung mit denselben Konditionen einen neuen Intent begleicht.

Zwei Pfade nutzen diese eine Regel:

- **Manuell:** `POST /v1/payment-intents/:id/validate` mit `{ "txHash": "<64-hex>" }`.
  Bei Übereinstimmung wird der Intent auf `SUCCEEDED` gesetzt (und `txHash`
  gespeichert), und ein `PAYMENT_INTENT_SUCCEEDED`-Webhook wird ausgelöst. Eine
  on-chain fehlgeschlagene Transaktion setzt den Intent **nur dann auf `FAILED`, wenn
  sie die eigene Zahlung dieses Intents war** — gleiches Memo, gleiche Zieladresse und
  gleiches Asset. Jede andere Transaktion, ob fehlgeschlagen oder nicht, ist eine
  Nichtübereinstimmung, die den Status unverändert lässt, sodass die korrekte
  Transaktion weiterhin eingereicht werden kann. Ein per
  `PATCH /v1/payment-intents/:id` gemeldeter `txHash` begleicht einen Intent nie
  von sich aus: Er muss ein 64-stelliger Hex-Hash sein, wird kleingeschrieben
  gespeichert und ist nur unter den Intents des aufrufenden Consumers eindeutig
  (`409 idempotency_conflict` bei einer Kollision mit einem anderen davon).
  Auf Monad und Arc ist eine fehlgeschlagene Transaktion immer eine Abweichung: sie trägt kein Memo und keine Referenz, die sie an die Zahlungsabsicht bindet, und markiert sie daher nie `FAILED`.
- **Automatisch (permanenter Observer):** `PaymentIntentObserverService` fragt Horizon alle
  `OBSERVER_INTERVAL_MS` nach `PENDING`-Intents ab — über den gemeldeten `txHash` oder
  durch Durchsuchen der Zahlungen an die Zieladresse — und finalisiert Treffer auf
  dieselbe Weise, sodass sich Status ändern und Events ausgelöst werden, **ohne dass
  jemand die API aufruft**. Ein Tick übernimmt höchstens
  `OBSERVER_MAX_INTENTS_PER_CONSUMER` (10) Intents pro Consumer und durchsucht nie einen
  abgelaufenen, sodass ein einzelner Consumer die Abwicklung aller anderen nicht
  verzögern kann. Für die lokale Entwicklung mit `OBSERVER_ENABLED=false` deaktivieren.

**Der Ablauf prüft zuerst die Chain.** Ein Intent, dessen Lebensdauer abgelaufen
ist, wird noch einmal geprüft, bevor er auf `EXPIRED` gesetzt wird: Steht seine
Zahlung on-chain, wird er stattdessen auf `SUCCEEDED` abgewickelt, und ist
Horizon nicht erreichbar, bleibt er für den nächsten Tick liegen. Sitzt der Hash
dieser Zahlung bereits auf einem anderen Intent desselben Consumers, läuft der
Intent ab, statt endlos erneut versucht zu werden. Eine Zahlung, die nach dem
Ablauf bestätigt wird — durch den Observer oder durch `validate` —, bewegt einen
`EXPIRED`-Intent weiterhin nach `SUCCEEDED` und löst `PAYMENT_INTENT_SUCCEEDED`
aus; behandeln Sie `EXPIRED` also nicht als endgültig. Der Scan liest die
Zahlungen an die Zieladresse bis zur Erstellung des Intents zurück, höchstens
1.000 (5 Seiten zu 200); erhält eine Zieladresse während der Lebensdauer eines
Intents mehr als das, rufen Sie `validate` mit dem Hash auf.

### Aufbewahrung der API-Request-Logs

Jede eingehende Anfrage außer `/v1/health` und `/docs` wird von `LoggingInterceptor`
an `request_log` angehängt und speist die Dashboard-Ansicht **API-Logs**
(`GET /v1/logs`). Die Zeilen enthalten Pfad, Status, Dauer und — falls vorhanden —
`ip` / `userAgent` des Zahlers.

Dashboard-Traffic (verifizierter `X-Cosmos-Internal`-Marker) wird **aufgezeichnet und markiert**
(`request_log.internal`), nicht übersprungen, und die API-Log-Ansicht filtert nach
dieser Spalte, sodass kein Request-Header Traffic aus dem Log heraushalten kann.

Die Zeilen werden **nicht dauerhaft aufbewahrt**. `RequestLogRetentionService`
löscht Zeilen, die älter als `REQUEST_LOG_RETENTION_DAYS` (Standard **30**) sind, per
Timer (`REQUEST_LOG_PRUNE_INTERVAL_MS`, Standard **1h**). Jeder Zyklus löscht in kurzen
Blöcken von `REQUEST_LOG_PRUNE_BATCH_SIZE` (Standard **1000**) und läuft weiter, bis
der Rückstand abgebaut oder `REQUEST_LOG_PRUNE_MAX_PER_CYCLE` (Standard **50000**)
erreicht ist, sodass ein großer Bestand aufholen kann, ohne einen langen Tabellen-Lock
zu halten. Setzen Sie `REQUEST_LOG_RETENTION_DAYS=0`, um das Bereinigen ganz zu
deaktivieren (der Dienst protokolliert das beim Start). Der zusammengesetzte Index auf
`(consumer, createdAt)` hält die Dashboard-Abfrage auch bei wachsendem Volumen schnell.

### Client-Aktivität (was Wallet und Dashboard melden)

`request_log` zeichnet nur Anfragen auf, die diesen Dienst erreicht haben. Es sieht
weder eine Wallet, die auf ihrem Senden-Bildschirm abgestürzt ist, noch eine Signatur,
die der Benutzer abgebrochen hat, noch eine Dashboard-Seite, die einen Fehler warf,
bevor sie etwas gesendet hat. Deshalb melden die Clients diese Events selbst an
`POST /v1/activity/events`.

- **Gebündelt.** Clients sammeln Events in einer Warteschlange und senden sie in
  Batches, sodass eine Offline-Wallet sie beim nächsten Start nachliefert. Bis zu
  `ACTIVITY_MAX_BATCH` (100) pro Anfrage.
- **Sicher wiederholbar.** Ein Event kann die eigene `eventId` des Clients tragen;
  `(consumerId, eventId)` ist eindeutig, und Duplikate werden übersprungen. Die Antwort
  meldet `accepted` und `duplicates`.
- **Zuordnung durch das Gateway.** Zeilen werden unter dem Consumer geschrieben, den
  APISIX authentifiziert hat; im Body gibt es dafür kein Feld.
- **Tolerant gegenüber fehlerhaften Payloads.** Eine überlange `message` wird gekürzt,
  und ein übergroßes `props` wird durch `{"_dropped": "props_too_large"}` ersetzt, statt
  den ganzen Batch abzuweisen.
- **Begrenzte Zeitstempel.** `occurredAt` wird durch den Empfangszeitpunkt ersetzt, wenn
  es mehr als fünf Minuten in der Zukunft oder mehr als sieben Tage in der Vergangenheit
  liegt. Beide Zeiten werden gespeichert: `at` (die des Clients) und `receivedAt`.

Auslesen:

| Route                   | Scope             | Liefert                                                              |
| ----------------------- | ----------------- | -------------------------------------------------------------------- |
| `GET /v1/activity/events` | `activity:read` | Den Feed, neueste zuerst. Filter: `source`, `level`, `category`, `type` (Präfix), `network`, `since`/`until` |
| `GET /v1/activity/summary` | `activity:read` | Anzahlen pro Level/Quelle/Kategorie, häufigste Event-Typen, häufigste Fehler, Sitzungen, Geräte, eine Tagesreihe |

`level` ist im Feed eine **Mindeststufe**, keine exakte Übereinstimmung: `level=warn`
liefert Warnungen *und* Fehler.

`activity_event` enthält eine IP, einen User-Agent und alles, was der Client angehängt
hat, und wird daher vom selben Job und in denselben begrenzten Batches bereinigt wie
`request_log` — `ACTIVITY_RETENTION_DAYS`, Standard **30**, `0`, um Events dauerhaft
aufzubewahren.

### Plattform-Metriken (die Monats- und Jahreszahlen der Konsole)

Web-Analytics bewahren 30 Tage auf und die beiden Logs oben werden bereinigt,
darum werden die eigenen Zahlen der Plattform für die Monats- und
Jahresübersichten getrennt aufbewahrt: `PlatformMetricsJob` (standardmäßig an,
`PLATFORM_METRICS_ENABLED`) speichert eine Zeile pro UTC-Tag, Quelle, Kennzahl und
Dimension in `platform_metric_daily`. Nur Aggregate: keine Adresse, kein Hash,
keine Consumer-ID und keine IP gelangt in eine Zeile, eine Logzeile oder eine
Antwort, und es gibt keine Zeile pro Überweisung. Jeder Lauf
(`PLATFORM_METRICS_INTERVAL_MS`, 15 Minuten) schließt den gerade beendeten Tag ab;
ein erneuter Lauf schreibt dieselben Werte, und nur eine Replica führt ihn
gleichzeitig aus (ein Lease unter dem Advisory Lock `881_027`). Eine Quelle, die
fehlschlägt oder nicht konfiguriert ist, hält die anderen nie auf.

| Quelle | Kennzahlen | Der erste Lauf beginnt am |
| ------ | ---------- | ------------------------- |
| `prices` | der Tagespreis von XLM (Horizon-Trades gegen Circles USDC); SOL, ETH und BTC ab dem ersten Lauf | 2026-01-01 (XLM) |
| `payments`, `swaps`, `liquidity` | angelegte Datensätze, nach Status und abgeschlossen; versuchte und abgeschlossene USD. `swaps` umfasst die Stellar-DEX, Solana und Monad, Cross-Chain-Swaps und USDT0 | 2026-01-01; die letzten 7 Tage werden täglich neu berechnet |
| `checkout` | Checkout-Sessions nach Status, nur gezählt (den Betrag tragen ihre Payment Links) | 2026-01-01 |
| `fiat_ramps`, `p2p_ramps`, `protected_payments` | dasselbe wie `payments`, registriert von ihrem nativen Plugin, wenn es aktiviert ist (BlindPay-Beträge sind Cent) | 2026-01-01 |
| `wallets` | Konten nach Realm, Methode und Chain, Backups, erfasste Adressen, Aliase, Wallet-Apps und ihre Nutzer, laufende Summen | 2026-01-01 |
| `api`, `events` | Requests nach Statusklasse und Ressource, verschiedene Consumer, Übermittlungen an die USDC-Bridge; Ereignisse nach Typ, Plattform und Client, verschiedene Geräte und Sessions | der älteste Tag, den das Log noch vollständig enthält |
| `packages` | Downloads jedes veröffentlichten Pakets | 2026-01-01 |
| `web` | Requests, Seitenaufrufe, Besuche, eindeutige Besucher, Bytes und Bedrohungen pro Zone | so weit zurück, wie der Tarif aufbewahrt (30 Tage im kostenlosen Tarif) |
| `stellar_wallets` | von Cosmos-Wallets auf Stellar bewegte USD, Überweisungen, Operationen, aktive Wallets | 2026-01-01 |

- **Volumen ist jeder Versuch.** Im Mainnet zählt ein Payment Link, Swap, Ramp oder
  eine geschützte Zahlung in `attemptedUsd`, egal was daraus wurde, und
  `completedUsd` daneben ist der abgeschlossene Teil. Testnetze werden gezählt, nie
  bewertet. Ein Dollar-Token ist 1 wert und wird nur an seinem Contract erkannt (auf
  Stellar an Code UND Issuer); eine Coin ist den gespeicherten Preis dieses Tages
  wert; alles andere wird als `unpriced` gezählt. Eine Datensatzquelle wartet mit
  der Berechnung eines Tages auf dessen XLM-Preis.
- **On-Chain-Bewegungen werden Wallet für Wallet aus Horizon gelesen**: jedes
  Wallet-Konto und jede erfasste Adresse auf Stellar, `STELLAR_SWAP_FEE_WALLET` und
  `PLATFORM_METRICS_STELLAR_WALLETS`. Es zählen Zahlungen, Path Payments (die
  gesendete Seite), Kontoerstellungen, Claimable Balances, Pool-Einzahlungen und
  -Abhebungen sowie die Asset-Bewegungen von Contract-Aufrufen; bewertet werden nur
  Circles USDC, USDT0 und XLM. Eine Überweisung zwischen zwei Cosmos-Wallets zählt
  einmal, Beträge von 0 nie, und eine eingehende Überweisung von außen unter
  0.01 USDC oder USDT0 (0.1 XLM) ist Staub. Jede Wallet hat einen Cursor (mit dem
  SHA-256 ihrer Adresse als Schlüssel), der Tag für Tag vorrückt; ein Lauf liest
  höchstens 1500 Seiten zu 200 Operationen im Abstand von 250 ms, ein großer
  Backfill braucht also mehrere Läufe.
- **Die Logs werden gezählt, bevor sie bereinigt werden.** Die Bereinigungen von
  Zugriffslog und Aktivität warten auf einen Tag, den der Job noch nicht gezählt
  hat, höchstens 7 Tage (`RETENTION_HOLD_MAX_DAYS`). Ein Tag, in den die
  Bereinigung schon geschnitten hat, wird übersprungen und nie gespeichert, als wäre
  er vollständig.

Die Zahlen lesen (nur die Plattform-Konsole, auditiert, außerhalb des OpenAPI-Vertrags):

| Route | Liefert |
| ----- | ------- |
| `GET /v1/admin/metrics/summary?period=2026-11` | Einen Monat (`YYYY-MM`) oder ein Jahr (`YYYY`) neben dem vorherigen und wie weit jede Quelle ist (`coverage`). Ein abgeschlossener Zeitraum wird vom ersten Lauf nach seinem Ende in `platform_metric_snapshot` eingefroren, sobald jede aktivierte Quelle ihn abgeschlossen hat (spätestens 3 Tage danach), und ab dann eingefroren ausgeliefert; `live=true` berechnet ihn neu |
| `GET /v1/admin/metrics/daily?source=payments&metric=attempted_usd&from=2026-11-01&to=2026-11-30` | Die Tageszeilen einer Quelle, `metric` optional, höchstens 1100 Tage |

### Webhooks (Benachrichtigung der Integratoren)

Jeder Integrator (APISIX-Consumer) registriert einen oder mehrere Webhook-Endpunkte.
Wenn sich ein Payment Intent ändert, löst die Plattform ein Domain-Event aus; der
**Dispatcher** verteilt es an jeden aktivierten Endpunkt dieses Consumers, der den
Event-Typ abonniert hat (leeres Abonnement = alle), zeichnet jeden Versuch zur
Nachvollziehbarkeit auf und wiederholt mit linearem Backoff (`WEBHOOK_*`-Umgebungsvariablen).

Event-Typen: `PAYMENT_INTENT_CREATED`, `PAYMENT_INTENT_UPDATED`,
`PAYMENT_INTENT_SUCCEEDED`, `PAYMENT_INTENT_FAILED`, `PAYMENT_INTENT_CANCELLED`,
`PAYMENT_INTENT_DELETED`, `SWAP_CREATED`, `SWAP_SUBMITTED`, `SWAP_SUCCEEDED`,
`SWAP_FAILED`, `LIQUIDITY_CREATED`, `LIQUIDITY_SUBMITTED`, `LIQUIDITY_SUCCEEDED`,
`LIQUIDITY_FAILED`, `CROSS_CHAIN_SWAP_CREATED`, `CROSS_CHAIN_SWAP_UPDATED`, `CROSS_CHAIN_SWAP_SUCCEEDED`, `CROSS_CHAIN_SWAP_REFUNDED`, `CROSS_CHAIN_SWAP_FAILED`, `CROSS_CHAIN_SWAP_EXPIRED` sowie die aus BlindPay stammenden `RECEIVER_UPDATED`,
`PAYIN_CREATED`, `PAYIN_UPDATED`, `PAYIN_COMPLETED`, `PAYOUT_CREATED`, `PAYOUT_UPDATED`
und `PAYOUT_COMPLETED`, außerdem `ZK_PAYMENT_SUCCEEDED` und die Events der geschützten Zahlungen:
`PROTECTED_PAYMENT_CREATED`, `PROTECTED_PAYMENT_FUNDED`, `PROTECTED_PAYMENT_SHIPPED`,
`PROTECTED_PAYMENT_APPROVED`, `PROTECTED_PAYMENT_RELEASED`, `PROTECTED_PAYMENT_DISPUTED`,
`PROTECTED_PAYMENT_RESOLVED`, `PROTECTED_PAYMENT_DEADLINE_PASSED`, `PROTECTED_PAYMENT_EXPIRED`,
`PROTECTED_PAYMENT_CANCELLED` sowie die der Checkout-Sessions, `CHECKOUT_SESSION_COMPLETED` und `CHECKOUT_SESSION_EXPIRED`. Die maßgebliche Liste ist die Enum `WebhookEventType` in
`prisma/schema.prisma`.

**Aus BlindPay stammende Bodies.** `RECEIVER_UPDATED` / `PAYIN_*` / `PAYOUT_*` tragen
nur Identität und Zustand — IDs, Status, Beträge, Rails — nie personenbezogene Daten.
Das Provider-Objekt wird nicht weitergeleitet, weil ein Receiver-Payload ein
vollständiges KYC-Dossier ist und für ein Abonnement nur `webhooks:write` nötig ist.
Rufen Sie die Details über die API mit einem Key ab, der `kyc:read` / `onramp:read` /
`offramp:read` besitzt. Die Feld-Allowlist steht in
`src/native-plugins/blindpay/blindpay-event-redaction.ts`.

Die Zustellung ist über NestJS `EventEmitter2` (`webhook.event`) entkoppelt, sodass das
Auslösen einer Benachrichtigung die API-Anfrage, die sie verursacht hat, nie blockiert.

**Richtlinie für ausgehende Ziele (SSRF):** Endpunkte müssen `https` verwenden und
dürfen nur auf öffentliche Adressen auflösen. Die Registrierung lehnt Loopback, private
RFC1918-Bereiche, Link-Local (`169.254.0.0/16`, einschließlich Cloud-Metadaten
`169.254.169.254`) und bekannte Metadaten-Hostnamen ab. **Jede host-abhängige Ablehnung
gibt dieselbe Antwort** — „der Host ist kein erlaubtes Ziel“ — und der Grund geht
stattdessen ins Log: „löst hier nicht auf“ von „löst auf `10.0.4.7` auf“ und von „löst
auf den Metadatendienst auf“ zu unterscheiden, ließe jeden, der einen Endpunkt
registrieren kann, das Netz kartieren, in dem dieser Dienst läuft — eine URL nach der
anderen. Eine fehlerhafte URL, ein falsches Schema, Zugangsdaten oder ein fehlender
Host sagen weiterhin genau, was falsch ist: Sie beschreiben die gesendete
Zeichenkette, nicht das Netz. Dieselbe Prüfung läuft
unmittelbar vor jeder Zustellung erneut (DNS kann sich nach der Registrierung ändern).
Der HTTP-Client verwendet `redirect: manual` (folgt nie `3xx`), Verbindungs- und
Lese-Timeouts aus der Umgebung und eine maximale Größe des Response-Bodys.

| Variable | Standard | Bedeutung |
| -------- | -------- | --------- |
| `WEBHOOK_CONNECT_TIMEOUT_MS` | `3000` | Budget für den Verbindungsaufbau (Teil des AbortSignal-Timeouts) |
| `WEBHOOK_READ_TIMEOUT_MS` | `5000` | Budget für das Lesen (Teil des AbortSignal-Timeouts) |
| `WEBHOOK_MAX_RESPONSE_BYTES` | `65536` | Obergrenze für den ausgelesenen Response-Body |
| `WEBHOOK_TIMEOUT_MS` | `5000` | Veralteter Fallback, falls die getrennten Timeouts nicht gesetzt sind |
| `WEBHOOK_MAX_ATTEMPTS` / `WEBHOOK_BACKOFF_MS` | `3` / `2000` | In-Process-Retry-Schleife, pro Zustellversuch |
| `WEBHOOK_SWEEP_ENABLED` | `true` | Stellt Zustellungen wieder her, die durch einen Absturz liegen geblieben sind. Der Notfallschalter — auf `false` setzen, um die erneute Zustellung an einen Integrator zu stoppen, dessen System gerade zusammenbricht |
| `WEBHOOK_SWEEP_INTERVAL_MS` | `60000` | Wie oft ein Replikat einen Sweep versucht (nur eines gewinnt pro Tick) |
| `WEBHOOK_PAYLOAD_RETENTION_DAYS` | `30` | Danach wird der gespeicherte Body einer abgeschlossenen Zustellung durch eine Schwärzungsmarkierung ersetzt. `0` bewahrt Bodies dauerhaft auf |

**Eine Zustellung kann bis zu neunmal versucht werden, nicht dreimal.**
`WEBHOOK_MAX_ATTEMPTS` begrenzt eine In-Process-Retry-Schleife. Der Sweeper übernimmt
anschließend Zustellungen, die noch unter `WEBHOOK_MAX_ATTEMPTS × 3` Versuchen insgesamt
liegen, verteilt über Stunden, sodass eine durch einen Pod-Neustart unterbrochene
Zustellung nicht verloren geht.

**Die erneute Zustellung funktioniert nur innerhalb der Aufbewahrungsfrist.** Nach
`WEBHOOK_PAYLOAD_RETENTION_DAYS` wird der gespeicherte Body geleert (das
Zustellprotokoll bleibt erhalten). Der Sweeper überspringt diese Zeilen, und
`POST /v1/webhooks/:id/deliveries/:id/redeliver` liefert `409 payload_expired`.

**Webhooks empfangen.** Jeder `2xx` gilt als Bestätigung. Antworten Sie innerhalb von
`WEBHOOK_READ_TIMEOUT_MS` (standardmäßig 5s). Die Reihenfolge ist nicht garantiert,
gleichen Sie daher gegen die API ab. Deduplizieren Sie anhand der Event-`id`; eine
erneute Zustellung verwendet die ursprüngliche `id` wieder (At-least-once-Zustellung).

**Migration bestehender Endpunkte:** Führen Sie nach dem Deployment aus:

```bash
npm run webhooks:audit-destinations
```

Unsichere Zeilen erhalten `destinationBlocked=true` und `enabled=false`. Integratoren
korrigieren die URL mit `PATCH /v1/webhooks/:id` `{ "url": "https://…" }` (die
Validierung läuft erneut und entfernt die Markierung) oder aktivieren den Endpunkt
wieder, sobald das DNS öffentlich ist.

**Payload** (POST-Body an die URL des Integrators):

```jsonc
{
  "id": "evt_...",                 // stable event id (use for idempotency)
  "type": "PAYMENT_INTENT_SUCCEEDED",
  "createdAt": "2026-...",
  "data": { /* the payment intent */ }
}
```

**Header**:

- `X-Cosmos-Signature: t=<unixSeconds>,v1=<hexHmacSha256>` — HMAC-SHA256 von
  `${t}.${rawBody}` mit dem `whsec_...`-Secret des Endpunkts.
- `X-Cosmos-Event`, `X-Cosmos-Event-Id`, `X-Cosmos-Delivery`.

**Prüfen der Signatur (auf Seite des Integrators):**

```ts
import { createHmac, timingSafeEqual } from 'node:crypto';

function verify(rawBody: string, header: string, secret: string): boolean {
  const [t, v1] = header.split(',').map((p) => p.split('=')[1]);
  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
}
```

Das Signatur-Secret wird **einmalig** bei `POST /webhooks` (und bei `rotate-secret`)
zurückgegeben; List- und Get-Antworten enthalten es nie. Jeder Versuch wird mit Status,
Anzahl der Versuche, Response-Code und Fehler gespeichert (`webhook_delivery`) —
abfragbar über `GET /webhooks/:id/deliveries` und erneut sendbar über die
`redeliver`-Route.

List, Get und Update liefern genau die dokumentierten Endpunktfelder, und Create
und `rotate-secret` ergänzen `secret`. Sonst verlässt nichts von der Zeile den
Dienst — weder `consumerId` noch die Spalten `previousSecret` /
`previousSecretExpiresAt`, die eine frühere Rotation mit Übergangsfenster
geschrieben hat.

**`ping` und `redeliver` sind rate-limitiert**, pro Consumer und Client-Adresse:
`POST /v1/webhooks/:id/ping` 20 und
`POST /v1/webhooks/:id/deliveries/:deliveryId/redeliver` 30 pro 10 Minuten
(`429 rate_limited`). Beide lassen diesen Dienst signierte Anfragen an eine von
Ihnen gewählte URL senden, und `redeliver` durchläuft die gesamte
Wiederholungsschleife innerhalb der Anfrage. Bei einem großen Rückstand lassen
Sie den Sweeper erneut versuchen, statt einzeln erneut zuzustellen.

### OpenAPI / Swagger

**Sicherheitshinweis:** `GET /docs`, `/docs/json` und `/docs/yaml` werden als
**Express-Middleware** eingehängt, nicht als Nest-Controller, und laufen daher **nicht**
durch `ApisixGuard` oder `PermissionsGuard` — jeder, der den Port des Dienstes erreicht,
kann die Spezifikation abrufen. In Produktion sind die Docs **standardmäßig aus**
(`NODE_ENV=production` und kein `SWAGGER_ENABLED`). Setzen Sie `SWAGGER_ENABLED=true`
nur in einem vertrauenswürdigen Netzwerk.

Exportieren Sie die Spezifikation in Dateien — dafür sind weder eine Datenbank noch ein
echtes Gateway-Secret nötig:

```bash
npm run openapi:generate
# writes openapi/openapi.json and openapi/openapi.yaml
```

CI erzeugt beide eingecheckten Dateien neu und weist Abweichungen zurück. Führen Sie
dieselbe Prüfung aus, bevor Sie eine Änderung an einem Controller oder DTO committen:

```bash
npm run openapi:check
```

Pfade in der Spezifikation enthalten bereits die Version (`/v1/...`). Um einen
Gateway-Host in den `servers` der Spezifikation festzulegen, setzen Sie
`OPENAPI_SERVER_URL` vor dem Generieren:

```bash
OPENAPI_SERVER_URL=https://gateway.example.com npm run openapi:generate
```

**Verwendung mit Postman.** Importieren Sie `openapi/openapi.json` oder
`http://localhost:3000/docs/json` von einem laufenden Dienst. Die Spezifikation bietet
zwei Server und zwei Security-Anforderungen; Werkzeuge, die nur eine auswählen, nehmen
jeweils die erste:

| Aufruf | Server | Authentifizierung |
| ------ | ------ | ----------------- |
| Direkt an diesen Dienst (lokale Entwicklung) | `http://localhost:{port}` (`port` standardmäßig `3000`) | `X-Gateway-Secret` **und** `X-Consumer-Username`, zusammen |
| Über das APISIX-Gateway | `OPENAPI_SERVER_URL`, zuerst gelistet, wenn gesetzt | `Authorization: Bearer <api key>` |

Die eingecheckte Spezifikation wird ohne `OPENAPI_SERVER_URL` erzeugt und verwendet
daher standardmäßig das direkte Header-Paar; mit gesetzter Variable erzeugt, ergibt sie
eine Collection, die standardmäßig das Gateway verwendet. Postman speichert pro Request
nur einen API-Key: Setzt der Import nur `X-Gateway-Secret`, fügen Sie
`X-Consumer-Username` als Collection-Header hinzu. Die Health-Probes werden mit
`security: []` veröffentlicht.

Jede Operation trägt Vendor-Extensions, die sagen, was sie ist: `x-cosmos-rate-limit`
(ihre Budgets: sie kann `429` antworten), `x-cosmos-upstream` (die Art des
aufgerufenen Dienstes, nie sein Name: sie kann `502`/`503`/`504` antworten), `x-cosmos-public`,
`x-cosmos-public-key` sowie `x-cosmos-scopes` / `x-cosmos-scopes-any` (die Scopes, die
ihr API-Key halten muss, alle / einen davon, veröffentlicht von `@RequirePermissions` /
`@RequireAnyPermission`). Bei jeder Route, die einen API-Key nimmt, endet die in ihrer
`@ApiOperation` geschriebene Beschreibung mit einem Satz, der aus diesen Scopes und
`x-cosmos-public-key` erzeugt wird, damit der Vertrag nie einen Scope nennt, den der
Guard nicht prüft.

`npm run openapi:generate` verweigert das Schreiben einer Spezifikation, in der eine
Operation keine Summary oder keine Beschreibung hat, ein von einer Operation benutzter
Tag keine Beschreibung hat, ein Text einen Geviertstrich (em dash) enthält (die
Developer Platform spiegelt diesen Vertrag in ihre Dokumentation, die keinen zulässt),
ein Fehler weder Body noch Beispiel hat, der `statusCode`
eines Beispiels nicht zum dokumentierten Status passt oder ein `429` an einer Route ohne
Budget steht. Lesen Sie bei jeder neuen oder geänderten Route deren neu erzeugte
Operation – siehe `CLAUDE.md`.

### Intents anlegen — zwei SEP-7-Operationen, zwei Endpunkte

Gemäß [SEP-7](https://stellar.org/protocol/sep-7) nehmen die Operationen `tx` und
`pay` **unterschiedliche Parameter** entgegen und erzeugen **unterschiedliche
Antworten**, daher hat jede ihren eigenen Endpunkt, ihr eigenes DTO und ihr eigenes
Response-Schema. Der Dienst hält keine Schlüssel — er stellt lediglich die Anfrage für
die Wallet des Clients zusammen (liefert `uri` + `qr`, bei `tx` zusätzlich `xdr`). Das
Asset ist standardmäßig **natives XLM**, wenn `assetCode` fehlt (oder
`XLM`/`native` ist); jedes andere Asset erfordert `assetIssuer`.

**Das Netzwerk wird durch den Typ des API-Keys bestimmt**, den das Gateway weiterleitet:
ein `prod`-Key → public (Mainnet), ein `dev`-Key → Testnet. `STELLAR_NETWORK` ist nur
ein Fallback für die lokale Entwicklung ohne Gateway. Jeder Intent speichert sein
eigenes Netzwerk, und alle Horizon-Aufrufe (Build, Validierung, Observer) zielen darauf.
Jeder Intent wird gespeichert (Tabelle `payment_intent`) und dem aufrufenden Consumer
zugeordnet: `PENDING → SUBMITTED → SUCCEEDED/FAILED/CANCELLED/EXPIRED`. Der einzige
Ausweg aus einem Endzustand ist `EXPIRED → SUCCEEDED`, bei einer on-chain
bestätigten Zahlung.

**Das Memo ist ein verpflichtendes `MEMO_ID`** — es identifiziert die Zahlung on-chain
und macht das Anlegen **idempotent**: `(consumer, memo)` ist eindeutig, sodass ein
erneutes Anlegen mit demselben Memo **und denselben Konditionen** den ursprünglichen
Intent zurückgibt. Dasselbe Memo mit irgendeiner abweichenden Kondition — Art,
Netzwerk, Zieladresse, Betrag, Asset, `msg`, `callback` oder bei `tx` die `source` —
ergibt `409 idempotency_conflict`, und der Fehler verrät nichts über den gespeicherten
Intent. Das ist beim gemeinsamen öffentlichen Key wichtig, bei dem jede anonyme Wallet
derselbe Consumer ist. Beide Bauer teilen sich ein Budget von **30 Aufrufen pro
Minute** pro Consumer und Client-Adresse (`429 rate_limited`): Jeder liest das Konto
des Zahlers von Horizon und schreibt eine Zeile, und unter dem gemeinsamen
öffentlichen Key ist die Adresse das Einzige, was eine anonyme Wallet von der nächsten
trennt. Wenn Sie kein `memo` übergeben, wird ein zufälliges uint64 erzeugt.

**Das Checkout-Design.** Beide Bauer nehmen ein optionales `checkoutTheme`
entgegen, das Design, in dem die gehostete Checkout-Seite
(`https://payments.cosmospay.lat/<id>`) den Intent zeigt: `classic` (der
Standard), `split`, `ticket` oder `card` (`CHECKOUT_THEMES` in
`src/payment-intents/payment-intents.constants.ts`). Jeder andere Wert ergibt
`400 validation_failed`. `PATCH /v1/payment-intents/{id}` ändert es in jedem
Status, auch in den endgültigen, denn es ändert nichts an der Zahlung. Jede Antwort
nennt das Design: Ein Intent, der ohne Design gespeichert ist — jeder Intent, der
vor diesem Feld angelegt wurde —, antwortet `classic`. Es ist keine der
Konditionen, die ein erneutes Anlegen vergleicht; ein erneutes Anlegen mit einem
anderen `checkoutTheme` liefert daher den gespeicherten Intent mit seinem
gespeicherten Design. Ändern Sie es mit `PATCH`.

**`POST /v1/payment-intents/tx`** — der Zahler (`source`) ist bekannt, daher bauen wir
das unsignierte `TransactionEnvelope` und eine `web+stellar:tx?xdr=...`-URI.
Bei einem ausgegebenen Asset muss die `destination` ihm bereits vertrauen: Der
Zahler signiert diesen Umschlag und das Ziel signiert nichts, also kann die
Trustline nicht hinein, und der Build antwortet mit `400 trustline_missing`, statt
dem Zahler eine Zahlung zu übergeben, die on-chain scheitern würde.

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

**`POST /v1/payment-intents/pay`** — keine Quelle, daher liefern wir nur eine
`web+stellar:pay?destination=...`-URI (die Wallet wählt Quell-Asset und Pfad).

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

Beispielantwort für `tx`:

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

Netzwerk, Horizon, Gebühr und Timeout werden über die `STELLAR_*`-Umgebungsvariablen
konfiguriert (siehe `.env.example`). Aus Sicherheitsgründen ist **Testnet** der
Standard — setzen Sie `STELLAR_NETWORK=public` für Mainnet (echte Gelder).

### Zahlungsabsichten auf Solana und Monad

`POST /v1/payment-intents/pay` nimmt ein optionales `chain` an: `stellar`
(Standard), `solana` oder `monad`. Eine Anfrage ohne das Feld ist genau die
Stellar-Anfrage von oben. Die Netzwerkstufe bleibt die des API-Schlüssels — ein
`prod`-Schlüssel erreicht Solana mainnet-beta und Monad mainnet (Chain-ID 143), ein
`dev`-Schlüssel Solana devnet und Monad testnet (10143) — und `network` wird auf
jeder Chain als `public` / `testnet` gespeichert. `POST /v1/payment-intents/tx`
bleibt Stellar-only: ein SEP-7-`tx` ist ein Stellar-Envelope.

| | Stellar | Solana | Monad |
| --- | --- | --- | --- |
| Link (`uri`) | SEP-7 `web+stellar:pay` | Solana Pay `solana:<recipient>?…` | EIP-681 `ethereum:<payee>@143?…` |
| Münze (ohne `assetCode`) | XLM | SOL | MON |
| Token (`assetCode` + `assetIssuer`) | Emittentenkonto | SPL-Mint | ERC-20-Vertrag |
| Wie die Zahlung gefunden wird | `MEMO_ID` | ein neuer `reference`-Schlüssel je Absicht (`chainReference`) | die eigene Einzahlungsadresse der Absicht (mit Relayer); sonst Ziel + exakter Betrag |
| Beobachter | Zahlungen an das Ziel | die Signaturen des Referenzschlüssels | das Guthaben der Einzahlungsadresse, natives MON eingeschlossen (mit Relayer); sonst die `Transfer`-Logs des Tokens |
| `amount` | optional | optional | optional mit Relayer, sonst Pflicht |
| `msg` / `callback` | beide | `msg` (Solana-Pay-`message`) | keines |
| `txHash` für `validate` / `PATCH` | 64 Hex | Base58-Signatur | `0x` + 64 Hex |

- **Das Memo bleibt der Idempotenzschlüssel**, und `chain` gehört zu den
  Bedingungen, die eine Wiederholung erfüllen muss: Memo `42` auf Stellar und Memo
  `42` auf Solana sind verschiedene Zahlungen (`409 idempotency_conflict`). Auf
  Solana schreibt das SPL-Memo-Programm das Memo zusätzlich on-chain.
- **Ein Token wird gegen die Chain aufgelöst, bevor die Absicht gespeichert
  wird** — die Dezimalstellen eines SPL-Mints (Token- oder Token-2022-Programm), das
  `decimals()` eines ERC-20. Eine Adresse, die keiner ist, ergibt
  `400 validation_failed`; ein Betrag mit mehr Dezimalstellen, als der Token hat,
  `400 invalid_amount`.
- **Eine Monad-Zahlung trägt kein Memo.** EIP-681 hat kein Feld, das eine Wallet
  mit der ID der Absicht füllt, also wird eine Monad-Absicht an dem erkannt, was sie
  zahlt: Ziel, Token und exakter Betrag, im Erstellungsblock oder danach. Geben Sie
  gleichzeitigen Absichten an dasselbe Ziel **unterschiedliche Beträge**. Eine
  Zahlung in **nativem MON** erzeugt kein Log, also kann der Beobachter sie nicht
  finden: schließen Sie sie mit `POST /v1/payment-intents/{id}/validate` und dem
  Transaktions-Hash ab. ERC-20-Zahlungen findet der Beobachter,
  `MONAD_LOG_BLOCK_RANGE` Blöcke pro Aufruf und fünf Aufrufe je Absicht und Durchlauf,
  und setzt dort fort, wo er aufgehört hat (`chainCursor`).
- **Einzahlungsadressen (mit `MONAD_RELAYER_PRIVATE_KEY`).** Jede Monad-Absicht
  erhält eine eigene Adresse, und der Link zahlt an sie statt an den Händler: eine
  `CREATE2`-Adresse von `contracts/PaymentForwarder.sol` über den deterministischen
  Deployment-Proxy (`0x4e59…956c`, auf Monad mainnet und testnet vorhanden), dessen
  Init-Code Händler, Asset, Relayer und dessen Gebühr festschreibt. Die Adresse ist
  die Zusage — niemand, auch dieser Dienst nicht, kann dort Code deployen, der an
  jemand anderen zahlt —, daher hält der Dienst keinen Schlüssel zum Geld. Der
  Einzahlungs-Weiterleiter beobachtet das Guthaben der Adresse (natives MON
  eingeschlossen, ohne Logs); sobald es die Absicht deckt (bei offenem Betrag jeder
  Betrag über der Gebühr), deployt der Relayer den Weiterleiter, dessen Konstruktor
  dem Relayer seine Gebühr und den Rest dem Händler zahlt, und die Absicht wird mit
  dieser Transaktion abgeschlossen. Die Gebühr wird beim Erstellen der Absicht
  festgelegt und als `networkFee` angezeigt: für MON das Gas-Budget der
  Weiterleitung zum aktuellen Preis plus 25 %; für einen Token der Eintrag des
  Betreibers in `MONAD_DEPOSIT_TOKEN_FEES` oder nichts (der Relayer trägt das Gas).
  Ein Betrag, den die Gebühr aufzehren würde, ergibt `400 invalid_amount`. Was nach
  Ablauf oder Stornierung einer Absicht ankommt, wird trotzdem an den Händler
  weitergeleitet, und der Zahler kann mit `validate` und seinem eigenen Hash früher
  abschließen. Ist der Forwarder deployt, wird ein späteres Guthaben nur geleert, wenn es das Gas des Relayers wert ist: über der eigenen Gebühr der Einzahlung oder, bei einem Token ohne Gebühr, eine ganze Zahlung über den Betrag der Absicht (nie bei einem offenen Betrag); Staub bleibt im Forwarder, wo `flush` / `flushToken` jedem offenstehen und nur den Händler bezahlen. Der Relayer-Schlüssel hält nur Gas-Geld: sparsam aufladen und den
  Kontostand überwachen. Der Bytecode ist eingecheckt
  (`src/evm/payment-forwarder.artifact.ts`), und ein Spec kompiliert den Quelltext
  dagegen neu; jede Einzahlungsadresse hängt von ihm ab, also nie ändern, solange
  alte Adressen noch Geld erhalten können.
- **Ein RPC-Knoten wird geprüft, bevor ihm vertraut wird**: vor seinem ersten Lesen
  einer Stufe vergleicht der Dienst den Genesis-Hash (Solana) bzw. `eth_chainId`
  (Monad) des Knotens mit dem der Chain und antwortet mit `503 misconfigured`, wenn
  eine Mainnet-URL auf ein Testnetz zeigt. Die öffentlichen RPCs sind der Standard
  und stark ratenbegrenzt — setzen Sie in Produktion `SOLANA_RPC_URL_MAINNET` und
  `MONAD_RPC_URL_MAINNET` auf die Endpunkte eines Anbieters.
- **Swaps, Liquiditätspools und DeFindex bleiben Stellar-only.**

```jsonc
// POST /v1/payment-intents/pay — USDC auf Solana
{ "chain": "solana", "destination": "<base58>", "amount": "25.5",
  "assetCode": "USDC", "assetIssuer": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" }
// response → { chain: "solana", uri: "solana:<base58>?amount=25.5&spl-token=…&reference=…&memo=…", chainReference, qr, … }
```

### Zahlungslinks auf Arc

`chain: "arc"` ist Arc, die EVM-Chain von Circle, deren Gas in USDC bezahlt wird, nativ abgewickelt wie Monad. Ein `prod`-Schlüssel erreicht Arc Mainnet (Chain-ID 5042), ein `dev`-Schlüssel Arc Testnet (5042002), und `network` wird als `public` / `testnet` gespeichert. Die chainübergreifende Route erreicht Arc nicht (sie listet keinen Arc-Token), daher wird ein Arc-Link nur auf Arc bezahlt (`crossChainPayment` ist immer false), und Arc hat keine Swap-Route: `/v1/swaps` und `/v1/cross-chain-swaps` lehnen `arc` ab (`400 validation_failed`). Alles andere funktioniert wie auf Monad: EIP-681-Links, der Beobachter, `validate` / `PATCH` mit einem Hash aus `0x` + 64 Hex, Einzahlungsadressen mit einem Relayer, Händlergebühren über diese, Kunden-Wallets, Aliase und die Wallet-Anmeldung (EIP-191), `GET /v1/payment-intents/networks` und die Explorer-Links (`https://explorer.arc.io`, `https://explorer.testnet.arc.io`).

- **USDC wird über seine ERC-20-Schnittstelle berechnet.** Die native Münze von Arc ist USDC: 18 Dezimalstellen als Münze, 6 über den ERC-20 unter `0x3600000000000000000000000000000000000000`, mit einem einzigen Saldo hinter beiden. Ein Arc-Link berechnet nie die bloße Münze: ein weggelassenes Asset, `native` und `USDC` speichern alle diesen Vertrag als `assetIssuer`, mit `asset: "USDC"` und `assetDecimals: 6`, sodass ein Betrag höchstens 6 Dezimalstellen hat und der Link `ethereum:0x3600000000000000000000000000000000000000@5042/transfer?address=<payee>&uint256=<amount in 6 decimals>` lautet. `EURC` ist ebenfalls ein Preset, mit eigenem Vertrag auf jeder Stufe. Jeder andere ERC-20 wird über `assetIssuer` benannt, sein `decimals()` auf Arc gelesen, wie auf Monad.
- **Beide Zahlungswege wickeln ab, und keine Zahlung zählt doppelt.** Die Wallet des Zahlers kann USDC als ERC-20 oder als einfachen Werttransfer senden: beide bewegen denselben Saldo. Arc protokolliert jede USDC-Bewegung einmal über seinen System-Emitter (`0xffff…fffe`, EIP-7708) in 18 Dezimalstellen, und ein ERC-20-Transfer wird zusätzlich vom Token protokolliert, in 6. Prüfer und Beobachter lesen nur das Log des Emitters, auf 6 Dezimalstellen gekürzt (Staub unter einem Mikro-USDC entfällt, wie bei `balanceOf`), sodass der Beobachter auch einen Werttransfer findet und die zwei Logs eines Transfers nie beide gezählt werden. EURC und andere Token werden aus ihrem eigenen `Transfer`-Log gelesen.
- **Arc-Links brauchen Einzahlungsadressen.** Ohne `ARC_RELAYER_PRIVATE_KEY` wird ein Link auf Arc abgelehnt (`400 network_unsupported`, bevor ein Node gefragt wird), und `GET /v1/payment-intents/networks` meldet Arc auf beiden Stufen mit `available: false` und dem Grund. Ein Link, der den Händler direkt bezahlt, wird nur an Ziel, Asset und exaktem Betrag erkannt, sodass die Zahlung eines Kunden eine andere, ältere Absicht über denselben Betrag begleichen könnte und ein anderes Konto Absichten zur Adresse und zum Preis eines Händlers anlegen könnte, um dessen Zahlungen nach dem Windhundprinzip abzufangen: Monad behält diesen Modus, Arc hat ihn nie. Mit dem Schlüssel erhält jeder Arc-Link seine eigene Einzahlungsadresse (offene Beträge und Händlergebühren eingeschlossen), weitergeleitet von denselben `contracts/PaymentForwarder.sol` und `PaymentSplitForwarder.sol` wie auf Monad. Der deterministische Deployment-Proxy ist auf Arc Mainnet und Testnet vorhanden, daher ist jede Einzahlungsadresse ihr eigenes `CREATE2`-Deployment, ohne dass vorher etwas deployt werden muss.
- **Die Gebühr des Relayers ist in USDC.** Gas wird auf Arc in USDC bezahlt, daher wird das `networkFee` einer USDC-Einzahlung wie das von nativem MON berechnet: das Gas-Budget der Weiterleitung (520k) zum aktuellen Gaspreis plus 25 %, in 6 Dezimalstellen geschrieben (0.01625 USDC bei 25 gwei), sofern `ARC_DEPOSIT_TOKEN_FEES` keine Gebühr dafür nennt. EURC und andere Token zahlen nur eine konfigurierte Gebühr. Der Relayer bietet nie unter dem Minimum von 20 gwei (Arc verwirft eine solche Transaktion ohne Fehlermeldung), und auch eine Gebühr wird nie darunter angeboten, was auch immer `eth_gasPrice` des Nodes meldet.
- **Endgültig mit der Aufnahme.** Eine Transaktion ist in ihrem Block endgültig, daher reicht eine Bestätigung; Block-Zeitstempel wiederholen sich bei einer Auflösung von einer Sekunde, und der Beobachter sortiert nach Blocknummer.
- **Betrieb.** Es muss nichts deployt werden. Um Einzahlungsadressen einzuschalten, erzeugen Sie einen neuen Schlüssel (nie den des Monad-Relayers oder der Sandbox-Kasse: der Start lehnt beide ab), setzen `ARC_RELAYER_PRIVATE_KEY` und senden seiner Adresse USDC auf jeder Stufe, die er bedient: eine Weiterleitung braucht etwa 0.03 USDC verfügbar (ihr Gaslimit bei 45 gwei) und verbraucht etwa 0.012, also decken 5 USDC einige hundert Weiterleitungen. Test-USDC gibt es unter `https://faucet.circle.com`. Überwachen Sie den Saldo mit einem Alarm, statt ihn zu überfinanzieren. Ohne den Schlüssel werden Arc-Links abgelehnt, und der Netzwerkkatalog meldet Arc als nicht verfügbar. Die öffentlichen RPCs sind die Standardwerte (`ARC_RPC_URL_MAINNET`, `ARC_RPC_URL_TESTNET`), und jeder wird gegen die Chain-ID von Arc geprüft, bevor ihm vertraut wird.

### Zahlungslinks: der öffentliche Lesezugriff hinter einem gehosteten Checkout

`GET /v1/payment-links/{id}` liefert eine Zahlungsabsicht, per id, an einen Aufrufer
ohne API-Key und ohne Gateway-Secret (`@Public()`). Das liest die Checkout-Seite unter
`https://payments.cosmospay.lat/<id>`, um Betrag, Asset und Netzwerk, die
Zahlungsadresse, den Link und seinen QR-Code anzuzeigen und den Status abzufragen, bis
die Zahlung abgewickelt ist. Die Antwort (`PublicPaymentLinkEntity` im Vertrag) hat
eine eigene Form und ist nicht das `GET /v1/payment-intents/{id}` des Eigentümers mit
entfernten Feldern: Sie wird Feld für Feld aufgebaut (`toPublicPaymentLink`), sodass
eine später zu `payment_intent` hinzugefügte Spalte hier erst veröffentlicht wird, wenn
jemand sie bewusst ergänzt.

- **Die id ist die Berechtigung.** Wer einen Link hat, liest ihn hier, egal welchem
  Tenant er gehört — genau das ist ein Zahlungslink. Eine id, die nie existierte, und
  eine gelöschte Absicht erhalten dasselbe `404 not_found`, das der Lesezugriff des
  Eigentümers liefert.
- **Nie zurückgegeben:** der besitzende Consumer, die `source` des Zahlenden, der
  Envelope (`xdr`), `reference` und `callback` des Händlers, der Statusverlauf und die
  eigene Adresse des Händlers, wenn der Zahlende an eine Einzahlungsadresse zahlt.
  `uri` ist allerdings der Link im Wortlaut: Ein SEP-7-Link trägt also weiterhin einen
  vom Händler gesetzten `callback` und ein `tx`-Link den unsignierten Envelope — genau
  das, was die Wallet des Zahlenden aus dem QR-Code liest. Legen Sie nie ein Geheimnis
  in eine `callback`-URL.
- **`payTo` ist die Adresse in `uri`** (`PAY_TO` in `src/payment-intents/pay-to.ts`,
  dieselbe Regel, gegen die der Monad-Verifier Zahlungen prüft): das Konto des Händlers
  auf Stellar und Solana — nie der Reference-Key von Solana Pay — und auf Monad mit
  Relayer die Einzahlungsadresse der Absicht, die das Geld abzüglich `networkFee` an den
  Händler weiterleitet.
- **`checkoutTheme` ist das Design, das zu zeichnen ist** — `classic`, `split`,
  `ticket` oder `card`, wie der Händler es beim Anlegen oder per `PATCH` gesetzt
  hat — und nie `null`: Eine Absicht ohne Design antwortet `classic`. Eine Seite,
  die auf einen Wert trifft, den sie noch nicht kennt, sollte ebenfalls `classic`
  zeichnen; neue Designs kommen zu dieser Liste hinzu.
- **Der Status ist live, und `EXPIRED` ist nicht endgültig.** Jede Antwort trägt
  `Cache-Control: no-store`. Eine unbezahlte Absicht nach `expiresAt` steht auf
  `PENDING`, bis der Beobachter sie verfallen lässt, und eine später verifizierte
  Zahlung setzt `EXPIRED` noch auf `SUCCEEDED` — eine Seite sollte einen abgelaufenen
  Link daher langsamer weiter abfragen, statt aufzuhören.
- **60 Lesezugriffe pro Minute pro Client-Adresse** (`PAYMENT_LINK_READ_RATE_LIMIT`;
  ein IPv6-Aufrufer pro /64), danach `429 rate_limited` mit `Retry-After`. Eine Seite,
  die alle 5 s abfragt, verbraucht 12. Die Adresse ist der ganze Schlüssel, also muss
  die Seite aus dem Browser des Zahlenden aufrufen: Ein Server, der diese Abfragen
  weiterreicht oder serverseitig rendert, steckt alle Zahlenden in seinen einen Bucket.
- **Eine id ist schwer zu erraten, aber nicht geheim.** Ids sind Prisma-`cuid()`s
  (v1): ein Millisekunden-Zeitstempel, ein Zähler, ein Host-Fingerabdruck und etwa 41
  Bit aus `Math.random()`, das kein kryptografischer Generator ist. Eine blind zu
  erraten ist bei diesem Budget außer Reichweite; behandeln Sie einen Link trotzdem als
  privat für Zahlenden und Händler, nicht als Zugangsdaten.
- **Deployment:** Liefern Sie `/v1/payment-links/*` über die schlüssellose APISIX-Route
  aus (ohne `key-auth`), wie `/v1/public-key`, sonst erhält die Seite `401`. Dieser
  Dienst sendet auf diesem Pfad keine CORS-Header, also muss das CORS-Plugin dieser
  Route `GET` vom Origin des Checkouts erlauben und `Retry-After` sowie `ratelimit-*`
  freigeben; ohne das verwirft der Browser jede Antwort.

### Zahlungslinks auf jedem Netzwerk, bezahlt von jedem Netzwerk

`POST /v1/payment-intents/pay` nimmt in `chain` die Netzwerke, die chain-übergreifende Swaps erreichen (`PAYMENT_NETWORKS`, also `CROSS_CHAIN_NETWORK_IDS`: 35 Netzwerke). Stellar, Solana und Monad behalten ihre Wallet-Links und ihren Observer. Auf jedem anderen Netzwerk ist der Link der gehostete Checkout, und der Zahler zahlt nie direkt an den Händler: Der Checkout fragt, mit welchem Netzwerk und Asset er zahlt und nach einer Rückerstattungsadresse dort, und `POST /v1/payment-links/{id}/deposits` antwortet mit einer Einzahlungsadresse, die die chain-übergreifende Route für genau diese Zahlung erzeugt (Tabelle `payment_deposit`). Die Route zahlt dem Händler genau den Betrag des Links in seinem Asset (ein Quote mit exaktem Ausgangsbetrag), und `PaymentDepositObserverService` begleicht den Intent auf den Bericht der Route hin, mit der Auszahlungstransaktion als `txHash` und `paidFrom` mit dem, was gesendet wurde. Kein neuer Chain-Indexer: Eine Einzahlung wird wie ein chain-übergreifender Swap verfolgt.

- **Auf den Testnetzen die Sandbox.** Die Route hat kein Testnetz, deshalb wird der Link eines `dev`-Schlüssels in der Sandbox (nächster Abschnitt) abgerechnet, wo sie hinreicht, und erhält sonst `400 network_unsupported`. Das Asset muss eines sein, das die Route auf diesem Netzwerk handelt (`GET /v1/cross-chain-swaps/assets`): per Symbol oder über seinen `contract` als `assetIssuer`.
- **Offene Beträge.** Ein Link ohne `amount` wird auf jedem Netzwerk angenommen: Der Zahler gibt den Betrag im Checkout ein, Quote und Einzahlung tragen ihn (`amount`), und die Einzahlung zahlt genau diesen.
- **Händlergebühren auf diesen Netzwerken laufen als App-Gebühr der Route selbst** (ihre Unterstützung mehrerer Empfänger): `merchantFee.wallet` ist ein Konto in der Route (eine NEAR-Konto-ID oder eine EVM-Adresse, kleingeschrieben gespeichert), gutgeschrieben im Asset, das der Zahler gesendet hat, in ganzen Basispunkten der Einzahlung. Der Händler erhält den Betrag des Links oder, mit `paidBy: recipient`, den Betrag abzüglich der Gebühr. Die Route zahlt an einen On-Chain-Empfänger, daher geht die Gebühr nicht an eine Adresse im Netzwerk des Links; das Gebührenkonto hebt sie in der Route ab.
- **Links auf Stellar, Solana und Monad lassen sich ebenfalls von einem anderen Netzwerk bezahlen**, wenn sie auf Mainnet liegen und keine Händlergebühr haben (dort wird die Gebühr auf der Chain selbst aufgeteilt), mit oder ohne Betrag (`crossChainPayment` im öffentlichen Read). Ein Monad-Link ohne Einzahlungsadressen nicht: Sein Observer erkennt eine Zahlung am Betrag auf der Adresse des Händlers, wo auch eine Auszahlung der Route landen würde.
- **Die Provision.** Eine Zahlung von einem anderen Netzwerk zahlt die Swap-Provision des Plans (`X-Plan-Swap-Fee-Bps`) an `NEAR_INTENTS_FEE_RECIPIENT`, zusätzlich zum Betrag des Links: Der Händler erhält den Betrag, die Einzahlung des Zahlers trägt die Gebühren. Der Satz wird beim Anlegen des Links gelesen (`crossChainFeeBps`), weil die Einzahlungsrouten keinen Schlüssel nehmen. Ein Satz ohne Empfänger lehnt einen Link auf den neuen Netzwerken ab (`503 misconfigured`); auf Stellar, Solana und Monad wird der Link ohne Zahlungen von anderen Netzwerken angelegt.
- **Ohne Schlüssel und begrenzt.** Die Einzahlungsrouten sind `@Public()` unter `/v1/payment-links/{id}`, der bestehenden schlüssellosen Gateway-Route: Die Link-ID ist die Berechtigung. Eine Einzahlung zahlt nur an das Ziel des Links dessen Betrag und erstattet nur an `refundTo`; derselbe Client, der erneut dasselbe Asset und dieselbe Rückerstattungsadresse anfragt, erhält seine offene Einzahlung zurück. Jeder Client (eine IPv4-Adresse oder ein IPv6-/48, nur als HMAC gespeichert) darf `PAYMENT_DEPOSIT_MAX_OPEN_PER_CLIENT` (2) offene pro Link haben (`409`), sodass niemand mit dem Link den Platz eines anderen Zahlers belegen kann; ein Link nimmt `PAYMENT_DEPOSIT_LINK_BUDGET` (20) neue Einzahlungen pro `PAYMENT_DEPOSIT_LINK_WINDOW_MS` (5 Minuten) von allen Clients an, ein sich auffüllendes Budget, beantwortet mit `429` und `Retry-After`, nie eine Zählung offener Einzahlungen, die Zahler aussperren könnte. Eine unbezahlte Einzahlung nach ihrer Frist zählt für nichts. Der Platz wird unter dem Advisory Lock des Links vor dem Live-Quote reserviert (`payment_deposit_reservation`), sodass gleichzeitige Anfragen die Zählung nicht gemeinsam passieren. Budgets pro Client-Adresse: `payment-links:deposit-assets` (30 pro Minute), `payment-links:quote` (30), `payment-links:deposits` (10), `payment-links:deposit-read` (60). Der Händler kann beide für einen Link erhöhen (`depositLimits` beim Anlegen oder per `PATCH`), bis `PAYMENT_DEPOSIT_MAX_OPEN_PER_CLIENT_CEILING` (10) pro Zahler und `PAYMENT_DEPOSIT_LINK_BUDGET_CEILING` (200) pro Fenster, hier geprüft.
- **Mindestbeträge.** Routen haben eigene Mindestbeträge, die sich mit der Zeit ändern. `GET /v1/payment-intents/{id}/route-check` holt trockene Quotes der wichtigsten Ursprünge (`PAYMENT_ROUTE_PROBE_ORIGINS`) für den Betrag des Links, damit das Dashboard vor denen warnt, die ihn nicht zahlen können (es blockiert den Link nie); `deposit-assets` liefert dieselbe Prüfung als `routes`, damit der Checkout diese Ursprünge mit Grund deaktiviert. Ein abgelehntes Quote ist `400 provider_error` mit seinem Grund und wird gezeigt, bevor eine Einzahlungsadresse existiert.
- **Die E-Mail des Zahlers und der Beleg.** Der gehostete Checkout fragt nach einer E-Mail, bevor er einen Zahlungsweg anbietet, und speichert sie mit `POST /v1/payment-links/{id}/payer` als eine Checkout-Sitzung: Der erste Aufruf antwortet einen zufälligen `payerToken` (gespeichert wird nur sein SHA-256, und er wird nie protokolliert), den die Seite behält und bei ihren weiteren Aufrufen mitsendet (eine geänderte E-Mail, `events`, `deposits`). Jede Sitzung behält ihre eigene E-Mail, und keine kann die einer anderen ändern, sodass ein zweiter Besucher den Zahler nie blockiert. Mit ihrem Token meldet eine Sitzung über `events` auch, womit sie zahlt (`address`, das Konto, von dem ihre Wallet zahlt; `txHash`, die Transaktion, die ihre Wallet zurückgab). Ist die Zahlung erfolgreich, sendet `PaymentReceiptsService` einen Beleg in der Sprache dieser Sitzung über den Mailer dieses Dienstes (`MAIL_*`), einmal über alle Replikas beansprucht und drei Tage lang von `PaymentReceiptSweeperService` erneut versucht: an die Sitzung der Einzahlung bei einer Zahlung von einem anderen Netzwerk (nur sie erhielt diese Einzahlungsadresse); sonst an die Sitzung, deren gemeldete Transaktion zur Abwicklung passt (ein Konto allein beweist nichts, denn Adressen sind öffentlich; ein Nachweis zählt nur, wenn er `PAYMENT_PAYER_PROOF_MARGIN_MS` (30 s) vor der On-Chain-Zeit der Transaktion gemeldet wurde, nie wenn diese Zeit unbekannt ist, und nie wenn er auf zwei Sitzungen passt); sonst, wenn genau eine Sitzung eine E-Mail angab, an diese; sonst an niemanden (`receiptSkippedAt`), und der Händler liest die angegebenen E-Mails mit `GET /v1/payment-intents/{id}/payer-emails`. Eine `sent`-Meldung beweist nichts und entscheidet nichts. Der Zahler wird nur mit einem Nachweis (einer Einzahlung oder einer Übereinstimmung) mit den Kunden des Händlers verknüpft (`emailProvidedByPayer: true`: unverifiziert), nie mit einem Kunden, den der Händler angelegt hat, zusammengeführt. Ein außerhalb des Checkouts gescannter Wallet-Link trägt keine E-Mail, daher kann ihm kein Beleg folgen.
- **Eine Adresse, die niemand geprüft hat, daher ist der Beleg begrenzt.** Der Beleg enthält nur, was dieser Dienst erzeugt (Betrag, Asset, Netzwerk, Datum, die Zahlungs-ID und die Transaktion sowie Links zur Seite der Zahlung im Checkout und zur Transaktion im Explorer), nie die Nachricht des Links oder anderen Text des Händlers. Eine Adresse erhält höchstens `PAYMENT_RECEIPT_MAX_PER_RECIPIENT` (10) Belege pro Tag von allen Händlern zusammen, und ein Händler sendet höchstens `PAYMENT_RECEIPT_MAX_PER_MERCHANT` (1000): Ein Beleg über einer der beiden Grenzen wartet auf das Fenster. Restrisiko: Ein Zahler, dessen Wallet ihre Transaktion nicht meldet (etwa ein auf einem anderen Gerät gescannter Wallet-Link), erhält auf einem Link, für den mehrere Sitzungen eine E-Mail angaben, keinen automatischen Beleg; der Händler sieht die angegebenen E-Mails.

Arc ist ebenfalls ein Zahlungsnetzwerk, nativ abgewickelt (siehe den Arc-Abschnitt oben): `PAYMENT_NETWORKS` sind alle Chains, danach die übrigen Netzwerke, die die Route erreicht, insgesamt 36. Die Route erreicht Arc nicht, daher wird ein Arc-Link nie aus einem anderen Netzwerk bezahlt.

### Sandbox: Zahlungslinks auf den Testnetzen

Die netzübergreifende Route hat kein Testnetz, deshalb wird der Link eines `dev`-Schlüssels auf einem Netz, das über Einzahlungsadressen bezahlt wird, in der eigenen Sandbox dieses Dienstes abgerechnet (`src/sandbox-settlement/`), hinter denselben Routen, Einzahlungsstatus und `PAYMENT_INTENT_*`-Webhooks. `GET /v1/payment-intents/networks` beantwortet je Netz und für den Schlüssel des Aufrufers, ob dort ein Link angelegt werden kann, in welchem Asset und warum nicht.

- **Wie eine Zahlung abläuft.** Jede Einzahlungsadresse wird für genau diese Zahlung aus `SANDBOX_DEPOSIT_SEED` abgeleitet, ihr Pfad als `correlationId` der Einzahlung gespeichert (der Schlüssel selbst wird nie gespeichert): BIP-32 am gehärteten Pfad `m/44'/60'/7007'/a'/b'` auf den EVM-Netzen, SLIP-0010 ed25519 an `m/44'/<coin>'/7007'/a'/b'` auf NEAR (Coin 397, ein implizites Konto), Sui (784) und Aptos (637). Auf dem XRP Ledger zahlt der Zahler direkt an die Treasury, mit einem eigens für diese Zahlung erzeugten Destination Tag, dem `depositMemo` der Einzahlung, den der Zahler mitgeben muss: ein Konto pro Zahlung bräuchte eine Reserve und eine Trustline, bevor irgendjemand darauf zahlen könnte. `SandboxDepositObserverService` liest, was auf dem Ursprungs-Testnetz angekommen ist (das Test-Stablecoin-Guthaben der Adresse; auf dem XRP Ledger die validierten Zahlungen mit diesem Tag, nach geliefertem Betrag); sobald der Betrag da ist, zahlt die Treasury dem Händler den Betrag des Links auf dem Testnetz des Links, und die Einzahlung wird `SUCCEEDED`, mit dieser Auszahlung als `txHash` des Intents. Eine Einzahlung, die nach ihrer Frist eintrifft, wird aus der Treasury an `refundTo` auf dem Ursprungsnetz erstattet. Jede Auszahlung und Erstattung wird signiert und in `sandbox_payout` geschrieben (eine pro Einzahlung und Art), bevor sie gesendet wird, dann mit denselben Bytes erneut gesendet, bis sie final ist, und nie ein zweites Mal signiert; so zahlt weder ein Absturz noch eine zweite Replika doppelt. Eine Überweisung, die nicht mehr ausgeführt werden kann (über ihre `LastLedgerSequence` auf dem XRP Ledger, ihren NEAR-Block-Hash oder ihre Aptos-Ablaufzeit hinaus, oder deren Sui-Inputs bereits ausgegeben wurden), beendet die Einzahlung mit `FAILED`.
- **Eins zu eins, ohne Provision.** Angenommen und ausgezahlt wird nur der Test-Stablecoin des Netzes: der offizielle Test-USDC, wo es einen gibt, und `cUSD` (`contracts/SandboxUsd.sol`, 6 Dezimalstellen, aus diesem Repo deployt), wo nicht. Ein Quote ist eins zu eins, ohne Provision und ohne Slippage; nie wird ein Mainnet-Preis verwendet. Ein Sandbox-Link speichert `crossChainFeeBps` 0. Offene Beträge funktionieren wie auf Mainnet; ein Link mit Händlergebühr wird in der Sandbox noch nicht abgerechnet (`400 merchant_fee_unsupported`).
- **Wo sie abrechnet.** Test-USDC auf Sepolia, Base Sepolia, Arbitrum Sepolia, OP Sepolia, Polygon Amoy, Avalanche Fuji, Plasma Testnet, X Layer Testnet, XRP Ledger Testnet, NEAR Testnet, Sui Testnet und Aptos Testnet, und auf Monad Testnet als Netz, von dem aus bezahlt wird (ein Monad-Link wird nativ bezahlt). cUSD auf BNB Smart Chain Testnet, Gnosis Chiado, Berachain Bepolia und Robinhood Chain Testnet, sobald `SANDBOX_CUSD_ADDRESSES` das Deployment nennt. Jeder Test-USDC hat on-chain sein Symbol und 6 Dezimalstellen gemeldet. Jeder Knoten wird geprüft, bevor ihm vertraut wird, sodass kein Sandbox-Client ein Mainnet erreichen kann: die EVM-Chain-ID (zusätzlich gegen chainlist geprüft), die `network_id` 1 des XRP Ledger, die `chain_id` `testnet` von NEAR, die Chain-Kennung des Sui-Testnetzes, die `chain_id` 2 von Aptos. Das Testnetz von Scroll wurde abgeschaltet, deshalb wird ein Scroll-Link nicht abgerechnet. Abstract (EraVM), HyperCore, Starknet (sein Test-USDC existiert, aber eine Zahlung aus der Treasury braucht ein deploytes Starknet-Konto und Signaturen auf der Stark-Kurve) und die übrigen Netze werden noch nicht abgerechnet; die Netzroute nennt den Grund.
- **Betrieb.** Die Treasury leistet jede Auszahlung und Erstattung, braucht also auf jedem Netz Gas und den Test-Stablecoin; eine ungedeckte Treasury lässt Einzahlungen nur warten (eine Überweisung, die sie noch nicht bezahlen kann, wird nicht signiert). Auf den EVM-Netzen ist sie die Adresse von `SANDBOX_TREASURY_PRIVATE_KEY`; auf dem XRP Ledger, NEAR, Sui und Aptos ist sie ein eigener Schlüssel pro Netz, aus diesem abgeleitet (HKDF-SHA256 mit dem Netz als Label), sodass keine weitere Variable nötig ist. `npm run sandbox:keys -- --out <file>` erzeugt Seed, Treasury und einen cUSD-Deployer-Schlüssel in einer Datei außerhalb des Repos, `npm run sandbox:status -- --secrets-file <file>` gibt für jedes Netz Adresse und Guthaben der Treasury aus, und `npm run sandbox:deploy-cusd -- --network bsc --secrets-file <file>` deployt cUSD und gibt den Eintrag für `SANDBOX_CUSD_ADDRESSES` aus. Ohne Konfiguration ist die Sandbox aus, und jedes über Einzahlungsadressen bezahlte Netz antwortet einem `dev`-Schlüssel mit `available: false`.
- **Pro Netz.** Der XRP Ledger und NEAR brauchen eine einmalige Einrichtung, sobald die Treasury ihren Gas-Coin hält: `npm run sandbox:prepare -- --secrets-file <file>` legt auf dem XRP Ledger die Trustline für den Test-USDC an (bis dahin scheitert die Zahlung eines Zahlers an die Treasury in seiner eigenen Wallet, und er behält sein Geld) und registriert die Treasury auf NEAR beim Test-USDC. Auf dem XRP Ledger wartet eine Auszahlung, bis das Konto des Händlers eine Trustline für den Test-USDC hat (nur dieses Konto kann sie anlegen) und Zahlungen ohne Einzahlungsautorisierung annimmt. Auf NEAR muss ein Konto beim Token registriert sein, bevor es ihn halten kann: die Treasury registriert jedes Einzahlungskonto, während sie auf den Zahler wartet, und jede Auszahlung und Erstattung registriert ihren Empfänger in derselben Transaktion. Auf Sui gibt die Treasury nur Coin-Objekte aus: Test-SUI oder -USDC, das ihrem Adressguthaben gutgeschrieben wurde, wird nicht ausgegeben, und `sandbox:status` zeigt es getrennt an. Sui wird über seinen GraphQL-Dienst gelesen, da seine öffentlichen Knoten kein JSON-RPC mehr beantworten. Die Einzahlungen der Zahler bleiben auf ihren Einzahlungsadressen, auf dem XRP Ledger in der Treasury (noch kein Sweep).

### Checkout-Sessions: ein Kauf, jede Art, ihn zu bezahlen

`POST /v1/checkout/sessions` ist ein gehosteter Checkout: Der Händler sagt, was er erhält (`amount` eines Assets auf `chain`, an sein eigenes `destination`), wohin der Käufer danach geht (`successUrl`, `cancelUrl`) und seine eigene `reference`, und schickt den Käufer zu `url`. Wie auch immer der Käufer bezahlt, die Session endet `completed` (`CHECKOUT_SESSION_COMPLETED`) oder `expired` (`CHECKOUT_SESSION_EXPIRED`), mit je einem dauerhaften Webhook.

- **Methoden.** Diese Version bietet `crypto`: die Payment-Intent der Session, bezahlt aus jeder Wallet in ihrem Netzwerk oder aus einem anderen Netzwerk über eine Einzahlungsadresse. Fiat-Methoden folgen in späteren Versionen und erscheinen in `methods`, ohne dass der Händler etwas ändert.
- **Eine Intent pro Session.** Die Intent wird mit dem Schlüssel des Händlers unter einem aus der id der Session abgeleiteten Memo angelegt, dem Idempotenzschlüssel der Intent, sodass eine Wiederholung nie eine zweite anlegt. Die Session lebt nie länger als sie: `expiresAt` ist die Frist der Intent, es sei denn, `expiresInMinutes` verlangt weniger.
- **Abschluss.** Mit dem `PAYMENT_INTENT_SUCCEEDED` der Intent, bei jedem Lesen und mit einem Durchlauf im Takt des Observers (`OBSERVER_ENABLED`), der auch Sessions nach `expiresAt` ablaufen lässt. Eine Zahlung, die danach eingeht, schließt eine `expired`-Session ab: Das Geld hat den Händler erreicht. `POST /v1/checkout/sessions/{id}/expire` storniert zuerst die Intent, sodass eine stornierte Bestellung nicht bezahlt werden kann.
- **Die Seite.** `GET /v1/payment-links/checkout-sessions/{id}` ist die Sicht des Käufers, ohne Schlüssel unter der schlüssellosen Route `/v1/payment-links/` gelesen: Die uuid der Session ist die Berechtigung, und sie enthält weder `reference` noch Wallet noch Konto.
- Derselbe `Idempotency-Key` mit denselben Bedingungen liefert dieselbe Session; mit anderen Bedingungen `409 idempotency_conflict`. Der geteilte öffentliche Schlüssel wird abgelehnt.

### Wallet-Anmeldung auf Solana und Monad

`POST /v1/wallet/auth/finish` und `PUT /v1/wallet/backup` nehmen ein optionales
`chain` und das Konto als `address` an; `stellarAddress` wird für Stellar weiterhin
akzeptiert und weiterhin neben `chain` und `address` zurückgegeben. Die
Herausforderung, die ein Solana- oder Monad-Konto signiert, hat nach der ersten
Zeile eine Zeile `chain: <chain>` — ein ed25519-Schlüssel ist zugleich Stellar- und
Solana-Adresse, und die Zeile verhindert, dass eine Signatur für das eine das andere
öffnet —, während die Stellar-Herausforderungen byte-genau unverändert bleiben.
Solana signiert die UTF-8-Bytes mit ed25519 (`signMessage`; Base64 oder Base58),
Monad mit EIP-191 `personal_sign` (0x-Hex; High-s-Signaturen werden abgelehnt). Eine
Monad-Adresse wird in ihrer EIP-55-Schreibweise gespeichert. Die
Wiederherstellungseinrichtung (`POST /v1/wallet/recovery/setup`) bleibt
Stellar-only. Die Keys des Kontos werden auf jeder Chain gleich ausgestellt (siehe
[Keine Anfrage hängt von der Entwicklerplattform ab](#keine-anfrage-hängt-von-der-entwicklerplattform-ab)).

Arc-Konten melden sich wie Monad-Konten an: eine Zeile `chain: arc`, EIP-191 `personal_sign` und die EIP-55-Schreibweise.

In einer `isolated` Wallet-App dürfen das Konto, seine Backups und seine Adressen auf jedem Netzwerk liegen, auf dem Zahlungslinks abgewickelt werden, außer Aleo, für dessen Signaturen es keinen Verifier gibt, den dieser Dienst ausliefern kann (`WALLET_CHAINS`, 35 Netzwerke). Jedes signiert die Challenge so, wie seine eigenen Wallets eine Nachricht signieren (`src/chains/wallet-message-signature.ts`): die übrigen EVM-Netzwerke wie Monad; Fogo wie Solana; Bitcoin, Litecoin, Dogecoin, Bitcoin Cash, Dash und Zcash mit einer BIP-137-signierten Nachricht (base64, mit der eigenen Magic-Zeile jeder Münze; Legacy-, P2SH-SegWit- und native SegWit-Adressen, nie Taproot); Tron mit TIP-191 (`signMessageV2`, 0x-hex); Sui mit einer Personal Message (ihre serialisierte Signatur, base64); implizite NEAR-Konten mit ed25519 über die Bytes. Auf dem XRP Ledger, Aptos, Movement, Cardano, TON und Starknet ist die Adresse ein Hash des Schlüssels, also trägt die Signatur den Schlüssel als `<public key hex>:<signature hex>`, und die Adresse muss die sein, die dieser Schlüssel ergibt: auf TON sein Wallet v5r1 oder v4r2 mit der Standard-ID, auf Starknet sein Konto in einer der beiden üblichen Kontoklassen, bereitgestellt oder nicht. Das Cosmos Pay Wallet und die `shared` Apps, deren Nutzer sich darüber anmelden, bleiben bei Stellar, Solana, Monad und Arc: eine andere Chain ohne `X-Cosmos-App` erhält `400 validation_failed`.

### Die Adressen eines Wallets auf jeder Chain

Das Wallet leitet aus einem einzigen Seed eine Adresse auf Stellar, Solana, Monad und
Arc ab, meldet sich aber mit einer davon an und zahlt direkt vom Gerät, daher kennt
dieser Dienst sonst nur diese Anmeldeadresse. `PUT /v1/wallet/addresses` speichert die
übrigen neben dem Konto (`wallet_account_address`, eine Zeile pro Konto und Chain),
damit sich die öffentliche On-Chain-Aktivität jedes Wallets (Volumen, aktive Wallets)
später zählen lässt.

- **Jede Adresse beweist sich selbst.** Das Konto signiert die Herausforderung wie
  beim Backup (einschließlich des aktuellen Signers eines wiederhergestellten
  Stellar-Kontos), und jede aufgeführte Adresse signiert dieselben Bytes mit ihrem
  eigenen Schlüssel: `Cosmos Pay Wallet addresses`, dann `app:` in einer Wallet-App,
  `chain:` für ein Konto, das nicht auf Stellar ist, `account:`, `addresses:` (der
  SHA-256 in Hex der Zeilen `{chain}:{address}`, sortiert und mit `\n`
  verbunden) und `at:`. Eine einzige Signatur, die nicht verifiziert, lehnt die ganze
  Liste ab (`400 wallet_signature_invalid`), und `signedAt` hat das
  Zehn-Minuten-Fenster der Anmeldung.
- **Eine Adresse pro Chain.** Höchstens 8 Einträge und einer pro Chain; ein Eintrag
  auf der eigenen Chain des Kontos muss das Konto selbst sein
  (`400 validation_failed`). Jede aufgeführte Chain wird angelegt oder aktualisiert,
  ein neu importierter Seed überschreibt sie also, und eine Chain, die die Liste
  auslässt, behält ihre Adresse. Monad- und Arc-Adressen werden in ihrer
  EIP-55-Schreibweise gespeichert.
- **Nur für ein Konto, das existiert.** Die Liste geht an jedes Konto des Realms (dem
  des Cosmos Pay Wallet oder dem der Wallet-App, die `X-Cosmos-App` nennt), dessen
  Anmeldeadresse `account` ist; ohne eines ist es `404 wallet_account_mismatch`,
  beantwortet erst, nachdem jede Signatur verifiziert wurde. Das Budget ist
  `wallet-addresses` (20 alle zehn Minuten pro Client-Adresse), und das Löschen einer
  Wallet-App löscht die Zeilen ihrer Konten.

### Einfache Wiederherstellung: ein Wallet zwischen zwei Geräten umziehen

`/v1/wallet/easy-recovery` zieht ein Wallet von dem Gerät, das es hält (dem
alten), auf ein anderes (das neue) um, über ein Postfach, das fünf Minuten lebt
und das dieser Dienst nicht öffnen kann:

1. Das neue Gerät erzeugt ein X25519-Schlüsselpaar, öffnet mit
   `POST /v1/wallet/easy-recovery/sessions` eine Sitzung (`receiverKey`: der
   öffentliche Schlüssel, base64url) und zeigt einen QR-Code mit der `id` der
   Sitzung und diesem Schlüssel, sonst nichts.
2. Das alte Gerät scannt ihn, die Person bestätigt und entsperrt, und das Wallet
   versiegelt sein Geheimnis für diesen Schlüssel (ECIES, auf dem Gerät), wählt
   einen zufälligen fünfstelligen Code, sendet beides mit
   `POST …/sessions/{id}/offer` und zeigt den Code an.
3. Die Person tippt den Code auf dem neuen Gerät ein, das
   `POST …/sessions/{id}/claim` aufruft, das versiegelte Geheimnis erhält und es
   lokal öffnet. Beide Geräte fragen `GET …/sessions/{id}` ab
   (`open` → `offered` → `claimed`).

| Antwort | Wann |
| ------ | ---- |
| `201` `{ id, expiresAt }` | Die Sitzung ist offen, für fünf Minuten |
| `200` `{ status, expiresAt }` | Eine Abfrage. Nie der Schlüssel, das versiegelte Geheimnis oder der Code |
| `200` `{ status: "offered" }` | Das erste Angebot |
| `200` `{ ciphertext }` | Der richtige Code, genau einmal |
| `404 easy_recovery_not_found` | Unbekannt, abgelaufen, verbrannt oder (bei einem Claim) bereits abgeholt |
| `409 easy_recovery_already_offered` | Ein zweites Angebot: das erste gewinnt |
| `409 easy_recovery_not_offered` | Ein Claim vor dem Angebot: zuerst bis `offered` abfragen |
| `422 easy_recovery_code_invalid` | Ein falscher Code; `details.attemptsLeft` sagt, wie viele Versuche bleiben |
| `410 easy_recovery_burned` | Der fünfte falsche Code: Sitzung und versiegeltes Geheimnis werden gelöscht |

Warum der gemeinsame öffentliche API-Key sie aufrufen darf:

- **Dieser Dienst kann nicht öffnen, was er speichert.** Er hält nie den privaten
  Empfängerschlüssel und lehnt einen `receiverKey` ab, der ein X25519-Punkt
  niedriger Ordnung ist, dessen gemeinsames Geheimnis jeder berechnen könnte. Das
  alte Gerät muss einen solchen ebenfalls ablehnen.
- **Der Code ist das, was eine Phishing-Seite stoppt.** Eine Seite, die ihren
  eigenen QR-Code zeigt, hält den Empfängerschlüssel und könnte das versiegelte
  Geheimnis lesen; sie braucht trotzdem den Code auf dem Bildschirm des Opfers.
  Fünf falsche Codes löschen die Sitzung. Jeder falsche Code wird durch ein
  bedingtes Update in Postgres gezählt, und der richtige wird nur unterhalb des
  Limits angenommen, sodass parallel gesendete Versuche nicht mehr als fünf
  bekommen. Gespeichert wird nur SHA-256 von `{id}:{code}`, und der Claim löscht
  ihn zusammen mit dem Geheimnis.
- **Ein Angebot, fünf Minuten.** Das erste Angebot gewinnt, und jede Route
  antwortet 404, sobald `expiresAt` überschritten ist. Ein Sweeper löscht
  abgelaufene Zeilen im Takt von `WALLET_AUTH_SWEEP_*`; eine abgeholte Sitzung
  bleibt bis dahin nur, damit die Abfrage des alten Geräts `claimed` liest.
- **Die Sitzungs-ID ist ein Handle, kein Record-Token.** Sie besteht aus 128
  Zufallsbits, wird nie gelistet, und ihr Lesen liefert nur den Status. Sie
  erscheint in den Pfaden der Request-Logs; wer sie hat, bekommt fünf Versuche am
  Code, nie das Geheimnis. Alles liegt in Postgres, sodass jede Replik auf
  derselben Zeile zählt.

Die Budgets pro Route (pro Client-Adresse) stehen in
`src/easy-recovery/easy-recovery.constants.ts`.

### Wallet-Apps: Anmeldung für Ihre eigenen Nutzer

Eine Wallet-App ist ein eigenes Produkt einer Organisation, das seine Nutzer mit der
Wallet-Anmeldung anmeldet: Google, GitHub, X oder Discord über die eigenen
Authentik-Sources von Cosmos Pay (Google und GitHub mit dem eigenen OAuth-Client der
App, wenn sie einen mitbringt) oder ein E-Mail-Code. Am Ende steht ein non-custodial
Wallet, das nur das Gerät des Nutzers hält, mit demselben Seed, denselben Backups und
denselben Herausforderungen wie das Cosmos Pay Wallet. Die Organisation registriert
die App unter `/v1/wallet-apps` (`wallet-apps:read` / `wallet-apps:write`,
eingegrenzt durch das `X-Consumer-Org` des Keys; ein Key ohne Organisation erhält
`403 wallet_app_organization_required`, und eine Organisation hat höchstens 20 Apps).
Die Seiten der App rufen dieselben Routen `/v1/wallet/auth/*` mit dem gemeinsamen
öffentlichen API-Key und `X-Cosmos-App: {appId}` auf.

- **Zwei Modi, bei der Erstellung festgelegt.** `isolated`: Die App ist ein eigenes
  Realm, sodass eine Person pro App ein Konto, ein Wallet und einen Satz Backups hat,
  und dieselbe E-Mail in zwei Apps sind zwei Fremde. `shared`: Die Person meldet sich
  mit ihrem eigenen Cosmos Pay Wallet an. Vorerst melden sich nur `isolated`-Apps an:
  Eine genehmigte `shared`-App erhält auf den Anmelderouten
  `400 wallet_app_unavailable`, bis der Teil auf Seiten des Wallets ausgeliefert ist.
- **Eine `shared`-App braucht zuerst die Genehmigung von Cosmos Pay.** Sie erreicht
  die eigenen Wallets der Personen, daher bekommt nicht jede Organisation eine: Die
  Erstellung trägt `reviewRequest` (was die App ist und warum sie das eigene Wallet
  der Person braucht, 20 bis 1000 Zeichen), und die App beginnt mit
  `review.status: pending`. Ein Betreiber genehmigt sie in der Plattform-Konsole oder
  lehnt sie dort mit einer Notiz ab, die der Entwickler liest
  (`POST /v1/admin/wallet-apps/{id}/approve` und `/reject`, auditiert; der Aufruf
  wird verweigert, wenn sich die App geändert hat, seit der Prüfer sie gelesen hat).
  Bis dahin antworten die Anmelderouten mit `403 wallet_app_not_approved`. Eine
  abgelehnte App fragt mit `POST /v1/wallet-apps/{id}/review` erneut an, und eine
  genehmigte App, deren Name, Logo oder Origins sich ändern, ist wieder ausstehend:
  Was genehmigt wurde, ist das, was die Personen sehen. Eine `isolated`-App hat keine
  Prüfung.
- **Nur von den Seiten der App.** Jede Route, die `X-Cosmos-App` annimmt, vergleicht
  den `Origin` des Browsers exakt mit den `allowedOrigins` der App (https, oder http
  auf localhost) und antwortet jeder anderen Seite mit
  `403 wallet_app_origin_not_allowed`. Die `returnUrls` der App treten für ihre
  OAuth-Callbacks an die Stelle von `WALLET_AUTH_RETURN_URLS`. `status: disabled`
  stoppt jede Anmeldung und jede Token-Erneuerung und behält die Nutzer. `DELETE`
  entfernt die App endgültig, in einer Transaktion mit ihrem Realm: die Konten einer
  `isolated`-App, deren Backups und jede offene Anmeldung (die Wallets bleiben auf
  den Geräten der Nutzer); die Nutzer einer `shared`-App behalten ihr Cosmos Pay
  Wallet.
- **Die Methoden sind die der App und die des Deployments.** Mit `X-Cosmos-App`
  listet `GET /v1/wallet/auth/providers`, was die App aktiviert hat (`methods`) und
  anbieten kann, und `oauth/authorize` und `email/start` lehnen alles andere ab. Die
  eigene Login-Seite von Authentik wird einer App nie angeboten, weil sie jede Tür
  auflistet, die der Betreiber hat, und keine App wird je zu einem direkten
  OAuth-Provider geschickt: Jede OAuth-Methode läuft über eine Authentik-Source. `x`
  und `discord` sind die Sources des Deployments (`WALLET_AUTH_OIDC_SOURCES`). Die
  Code-E-Mail nennt die App und sagt, dass Cosmos Pay die Anmeldung bereitstellt.
  Das Logo der App zeigt sie neben dem Namen erst, wenn die Domain des Logos belegt,
  dass sie zur App gehört: Sie liefert `/.well-known/cosmos-pay.json` als
  `{ "walletApps": ["app_…"] }` mit der ID der App, gelesen bei jedem Speichern der
  App mit einem Logo (`logoInEmail` sagt, ob es bestanden hat). Niemand prüft eine
  isolierte App, und eine Domain in `allowedOrigins` belegt nichts, also bleibt
  jedes andere Logo auf der Developer Platform. Die Seiten des Anbieters zeigen die
  App genauso: Das Authentik-Theme des Betreibers liest sie über den `state` in der
  URL des Flows (`GET /v1/wallet/auth/oauth/session/{state}/app`: den Namen, und das
  Logo nur unter diesen Bedingungen) und zeigt sie neben Cosmos.
- **Google und GitHub sind die Anmeldung von Cosmos Pay, außer die App bringt
  ihren eigenen Client mit.** Eine App, bei der nichts eingerichtet ist, meldet
  ihre Nutzer über die Google- und GitHub-Sources des Deployments an, wie bei
  X und Discord, und funktioniert so ab dem Moment, in dem sie erstellt wird
  (trotzdem in ihrem eigenen Realm: Konten, Wallets und Identitäts-Tokens sind ihre
  eigenen). `PUT /v1/wallet-apps/{id}/oauth/{method}` (`google` oder `github`) nimmt
  `clientId` und `clientSecret` des Entwicklers an und legt über die API von
  Authentik eine Source nur für diese App an, mit ihrem Flow
  `wallet-source-wa-<app>-<method>`; sie findet nur die Nutzer, die sie selbst
  registriert hat, nie ein Konto, das zufällig dieselbe E-Mail trägt. Das Secret geht
  an Authentik und wird hier nie gespeichert oder zurückgegeben. Der Flow meldet den Browser zuerst bei Authentik ab (die Stage `cosmos-wallet-source-logout`, die alle Source-Flows der Wallet teilen): Authentik verknüpft das Konto, das eine Source zurückgibt, mit dem im Browser angemeldeten Nutzer, und ohne sie gäbe eine bei einem anderen Cosmos-Pay-Dienst angemeldete Person der App diese Identität.
  `GET /v1/wallet-apps/{id}` antwortet für jede Methode mit der `clientId` und der
  `redirectUri`, die in der Konsole des Providers einzutragen ist (bekannt, bevor der
  Client gespeichert wird), und `DELETE /v1/wallet-apps/{id}/oauth/{method}` entfernt
  die Source. Solange ein Client gespeichert ist, nutzt die Methode
  ihn; ohne ihn nutzt sie die gleichnamige Source des Deployments, die
  nur angeboten wird, wo `WALLET_AUTH_OIDC_SOURCES` sie aufführt. Das
  Speichern braucht `WALLET_AUTH_AUTHENTIK_API_TOKEN`; fehlt die Variable,
  antwortet die Route mit `503 misconfigured`, und ein Fehler von Authentik ist
  `502 provider_unavailable` (erneutes Speichern repariert ein halb fertiges
  Speichern). Das Löschen der App entfernt zuerst ihre Sources und behält die App,
  wenn Authentik nicht erreichbar ist.
- **Jede App wählt die Chains, auf denen ihre Nutzer Wallets haben.** `chains`
  (`stellar`, `solana`, `monad`, `arc`, mindestens eine; Stellar, wenn die Erstellung
  keine nennt; jede Wallet-Chain in einer `isolated` App, nur diese vier in einer `shared` App, deren Nutzer ihre Wallets im Cosmos Pay Wallet haben) wird bei der Erstellung festgelegt und kann sich später ändern.
  `GET /v1/wallet/auth/providers` mit `X-Cosmos-App` antwortet mit dieser Liste,
  sodass die Seite der App diese Wallets erzeugt und jedes mit `finish` anhängt. Ein
  neues Wallet auf jeder anderen Chain erhält `400 wallet_app_chain_not_allowed`; ein
  Wallet, das das Konto schon hat, wird nie abgelehnt, sodass das Entfernen einer
  Chain niemanden aussperrt. Das Identitätstoken und die Nutzerliste nennen nur die
  Wallets auf den Chains der App: Die anderen bleiben mit ihren Backups im Konto und
  kommen zurück, wenn die Chain zurückkommt.
- **Die App-Zeile.** In einer App trägt jede Herausforderung, die das Gerät signiert
  (`finish`, `PUT /v1/wallet/backup`, `PUT /v1/wallet/addresses`), direkt nach ihrer ersten Zeile und vor
  `chain:` die Zeile `app: {appId}`, sodass eine Signatur für eine App weder eine
  andere App noch das Cosmos Pay Wallet öffnet, dessen Herausforderungen byte-genau
  unverändert bleiben. Ein Sitzungstoken trägt sein Realm, und `finish` lehnt eines
  ab, das anderswo begonnen wurde (`401 wallet_session_invalid`).
- **Was das Backend der App bekommt.** `finish` in einer App stellt keine
  Gateway-Keys aus: Es antwortet mit `userId` und `identityToken`, einem EdDSA-JWT
  (Ed25519) mit `iss` = `WALLET_AUTH_PUBLIC_BASE_URL`, `aud` = die App-ID, `sub` =
  die ID des Nutzers in dieser App (in jeder App eine andere), `email`,
  `email_verified`, `name`, `picture`, `auth_method` und `wallets`, eine Stunde
  gültig. Das Backend prüft es gegen den eigenen Schlüsselsatz der App,
  `GET /v1/wallet-apps/jwks/{appId}` (ohne Key, zehn Minuten cachebar, als `jwksUrl`
  der App angegeben), mit einer beliebigen JOSE-Bibliothek. Das Gerät erneuert es mit
  `POST /v1/wallet/auth/token` und signiert dabei `Cosmos Pay Wallet session` /
  `app:` / `account:` / `at:` mit dem Wallet-Schlüssel; eine Adresse ohne Konto in
  der App erhält `404 wallet_account_mismatch`, und zwar erst, nachdem die Signatur
  geprüft wurde.
- **Jede App signiert mit eigenen Schlüsseln.** Jede App erhält bei ihrer Erstellung
  einen zufälligen Ed25519-Schlüssel, der nie aus einem Geheimnis des Deployments
  abgeleitet und nie mit einer anderen App geteilt wird, sodass ein geleakter
  Schlüssel nur für eine App signiert und seine Rotation keine andere berührt. Sein
  Seed wird im Ruhezustand versiegelt unter `WALLET_BACKUP_ENCRYPTION_KEY` aufbewahrt
  (an die App und die Schlüssel-ID gebunden); die `kid` ist der Fingerabdruck des
  Schlüssels nach RFC 7638. `GET /v1/wallet-apps/{id}/keys` listet die Schlüssel der
  App, und `POST /v1/wallet-apps/{id}/keys/rotate` erzeugt einen neuen: Der vorherige
  Schlüssel bleibt für die Token-Lebensdauer plus den Cache (70 Minuten) im
  Schlüsselsatz, sodass niemand abgemeldet wird, außer `revokePrevious: true`
  entfernt ihn sofort, und dann lässt sich kein von ihm signiertes Token mehr prüfen.
  Ohne `WALLET_BACKUP_ENCRYPTION_KEY` antworten `finish`, die Token-Erneuerung und
  der Schlüsselsatz einer App mit `503 misconfigured`.
- **Nutzer.** `GET /v1/wallet-apps/{id}/users` listet die Nutzer der App
  seitenweise, die zuletzt gesehenen zuerst, mit E-Mail, Name, Anmeldemethode und
  Wallet-Adressen, und `GET /v1/wallet-apps/{id}` zählt sie (alle und die der
  letzten 30 Tage).
- **Nicht in Apps:** die gesponserte Wiederherstellungseinrichtung
  (`POST /v1/wallet/recovery/setup` antwortet der Sitzung einer App mit
  `409 wallet_recovery_setup_refused`).
- **Gateway.** Die Seiten der App rufen von ihren eigenen Origins aus auf, die die
  CORS-Liste der Route mit Key nicht nennt: Liefern Sie `/v1/wallet/*` mit einer
  CORS-Richtlinie aus, die jeden Origin ohne Credentials zulässt und die Header
  `X-Cosmos-App` und `X-Wallet-Session` erlaubt (dieser Dienst prüft den Origin gegen
  die Liste der App), und legen Sie eine schlüssellose Präfix-Route für
  `GET /v1/wallet-apps/jwks/*` an.

## Der gemeinsame öffentliche API-Key

Die Open-Source-Wallet liefert einen API-Key mit, den sich alle teilen, sodass jeder
swappen, Liquidität bereitstellen oder einen Zahlungslink erstellen kann, ohne sich zu
registrieren. Diese Aufrufe zahlen die Provision des `community`-Plans (65 bps, der
höchste Satz, derselbe wie bei Starter); mit einem bezahlten Tarif gibt es einen niedrigeren. Das Gateway injiziert
den Satz genau wie bei einem privaten Key (siehe `resolvePlanCommissionBps`).

Der Unterschied liegt in der Mandantentrennung. Jeder anonyme Aufrufer kommt als
derselbe APISIX-Consumer an, und Lese-Endpunkte filtern Zeilen nach Consumer:

```ts
// swaps.service.ts
where: { id, consumer: { apisixUsername: consumer.username } }
```

`GET /v1/swaps` unter dem öffentlichen Key würde also die Swap-Historie aller anonymen
Benutzer liefern. Scopes können das nicht verhindern, weil alle denselben Key besitzen —
und `POST /v1/swaps/quote` braucht `swaps:read`, denselben Scope, mit dem die Historie
aufgelistet wird.

**`PublicKeyGuard` ist eine Allowlist.** Der öffentliche Consumer wird auf jeder Route
abgewiesen, die nicht `@AllowPublicKey()` trägt, sodass neue Routen für ihn
standardmäßig gesperrt sind.

Heute mit dem öffentlichen Key erreichbar:

| Route | Warum sie sicher ist |
| --- | --- |
| `POST /v1/swaps/quote` | Bepreist einen Pfad über Horizon; eine reine Funktion der Anfrage |
| `POST /v1/swaps` | Baut einen unsignierten Envelope, den der Aufrufer signiert |
| `POST /v1/swaps/:id/submit` | Sendet einen vom Aufrufer signierten Envelope: Nichts zum Swap, nicht einmal sein Status, wird beantwortet, bevor der Body der Envelope dieses Swaps mit einer Signatur ist (bei einem Monad-`txHash`: bevor die Transaktion, die er nennt, von der Chain gelesen, der Aufruf dieses Swaps ist, gesendet von seiner Source); ein falsches `X-Record-Token` wird abgewiesen, ein fehlendes vorerst noch akzeptiert (siehe unten); rate-limitiert |
| `GET /v1/cross-chain-swaps/assets` \| `POST /v1/cross-chain-swaps/quote` | Die Token-Liste von NEAR Intents und ein Trocken-Quote; reine Funktionen des Requests |
| `POST /v1/cross-chain-swaps` | Eine Einzahlungsadresse für das eigene Geld des Aufrufers; ein wiederholter `Idempotency-Key` wird nur beantwortet, wenn der Request übereinstimmt |
| `POST /v1/cross-chain-swaps/:id/deposit` | Verweist NEAR Intents auf eine Transaktion, die es selbst on-chain prüft; ein falsches `X-Record-Token` wird abgewiesen, ein fehlendes vorerst noch akzeptiert (siehe unten); rate-limitiert |
| `GET /v1/swaps/:id` \| `GET /v1/cross-chain-swaps/:id` | Ein Swap über seine ID UND sein Datensatz-Token (`X-Record-Token`, siehe unten), damit ein ohne Konto erstellter Swap seinen eigenen Status verfolgen kann; weiterhin auf den Consumer eingegrenzt |
| `GET /v1/usdt0/routes` \| `POST /v1/usdt0/quote` | Der Routenkatalog und ein simuliertes Quote; reine Funktionen des Requests |
| `POST /v1/usdt0/transfers` | Baut eine unsignierte Transaktion, die der Aufrufer signiert; ein wiederholter `Idempotency-Key` wird nur beantwortet, wenn der Request übereinstimmt |
| `POST /v1/usdt0/transfers/:id/submit` | Sendet eine vom Aufrufer signierte Transaktion, nachdem geprüft wurde, dass sie zu diesem Transfer gehört und eine Signatur trägt; braucht das `X-Record-Token` des Transfers; rate-limitiert |
| `GET /v1/usdt0/transfers/:id` | Ein Transfer über seine ID und sein Datensatz-Token, wie bei einem Swap |
| `GET /v1/cctp/routes` \| `POST /v1/cctp/quote` | Der Routenkatalog und ein Quote aus Circles Gebührentabelle; reine Funktionen des Requests |
| `POST /v1/cctp/transfers` \| `POST /v1/cctp/transfers/submit` | Baut eine unsignierte Transaktion, die der Aufrufer signiert; das Übermitteln leitet nur eine für denselben Consumer gebaute Transaktion weiter (ihr `submitToken`); mit Rate-Limit |
| `GET /v1/cctp/transfers/{hash}` | Öffentliche Ledger- und Attestierungsdaten, gelesen über den Transaktions-Hash |
| `POST /v1/liquidity-pools/deposit` \| `withdraw` | Bauen unsignierte Envelopes |
| `POST /v1/liquidity-pools/operations/:id/submit` | Sendet einen vom Aufrufer signierten Envelope, unter denselben Prüfungen wie beim Swap-Submit; rate-limitiert |
| `GET /v1/liquidity-pools` \| `/:poolId` \| `/positions` | Öffentliche On-Chain-Daten, gelesen von Horizon |
| `POST /v1/payment-intents/tx` \| `pay` | Bauen einen SEP-7-Intent aus der Anfrage |
| `POST /v1/activity/events` | Telemetrie-Aufnahme — siehe unten |
| `GET /v1/assets` | Der öffentliche Asset-Katalog |
| `GET /v1/aliases/resolve/:name` \| `availability/:name` \| `by-address/:address` | Ein Zahler, der ein Handle auflöst, ist genau der anonyme Aufrufer, für den dieser Key existiert; die Antwort ist eine reine Funktion der Anfrage und enthält nie das Postfach des Inhabers |

Abgewiesen: `GET /v1/swaps`, `GET /v1/cross-chain-swaps`, `GET /v1/usdt0/transfers`,
`GET /v1/liquidity-pools/operations{,/:id}`, `GET /v1/activity/events`,
`GET /v1/activity/summary`, jeder Lesezugriff auf Payment Intents, jede Inhaber-Route
für Aliase (Beanspruchen, Auflisten, Hinzufügen oder Entfernen einer Adresse, Freigeben,
Wiederherstellung) sowie alles unter `/v1/kyc`, `/v1/onramp`, `/v1/offramp`, `/v1/defindex` und
`/v1/webhooks`. Eine Wallet ohne Konto liest ihre Historie stattdessen aus Horizon
und verfolgt einen einzelnen Swap oder Transfer über die ID und das Datensatz-Token,
die ihr übergeben wurden.

**Datensatz-Tokens.** Dieser Key ist ein einziger Consumer für jeden anonymen Besucher,
und jeder kann ihn abrufen, daher ist die ID eines Datensatzes kein Geheimnis, und die
Eingrenzung auf den Consumer hält einen Besucher nicht vom Swap eines anderen fern.
Deshalb antwortet ein Create mit diesem Key (`POST /v1/swaps`,
`POST /v1/cross-chain-swaps`, `POST /v1/usdt0/transfers`) mit `publicToken`:
`base64url(HMAC-SHA256(key, "<kind>:<id>"))`, eine Art (`<kind>`) pro Tabelle, unter
einem Schlüssel, der mit HKDF aus `APISIX_GATEWAY_SECRET` abgeleitet wird (Label
`public-record-token v1`). Die Routen dieses Datensatzes nehmen es im Header
`X-Record-Token` entgegen, in konstanter Zeit verglichen, und ein falsches Token ergibt
dasselbe `404` wie ein Datensatz, der nicht existiert, noch bevor die Tabelle gelesen
wird:

| Route, mit dem öffentlichen Key | Ein fehlendes Token |
| --- | --- |
| `GET /v1/swaps/{id}`, `GET /v1/cross-chain-swaps/{id}`, `GET /v1/usdt0/transfers/{id}`, `POST /v1/usdt0/transfers/{id}/submit` | Abgewiesen (`404`): Diese Routen sind neu, niemand hat sie ohne Token aufgerufen |
| `POST /v1/swaps/{id}/submit`, `POST /v1/cross-chain-swaps/{id}/deposit` | Vorerst noch akzeptiert und mit einer Deprecation-Warnung protokolliert, die die Route und die ID des Datensatzes nennt, weil die Wallet sie bereits mit dem öffentlichen Key aufruft. Swap-Submit beantwortet weiterhin nichts, bevor der Body der signierte Envelope des Swaps ist. `PUBLIC_RECORD_TOKEN_REQUIRED_ON_LEGACY=true` macht das Token auch hier zur Pflicht |

Das Token wird abgeleitet, nicht gespeichert: Ein wiederholtes Create antwortet mit
demselben, und `APISIX_GATEWAY_SECRET` zu rotieren macht jedes ausgegebene Token
ungültig. Echte Keys erhalten nie eines und brauchen nie
eines. Eine öffentliche Seite sendet den Header, daher muss `allow_headers` im CORS des
Gateways `X-Record-Token` enthalten.

**Telemetrie ist erlaubt**, damit Absturzberichte von Wallets ohne Konto trotzdem
ankommen. Events über diesen Key sind anonym (ein gemeinsamer Consumer), daher entfernt
die Wallet Adresse, Ziel, Betrag und txHash vor dem Senden.

Der Guard erkennt den öffentlichen Consumer **entweder** an der weitergeleiteten Rolle
(`X-Consumer-Role: public`) **oder** am Benutzernamen `APISIX_PUBLIC_CONSUMER`. Setzen
Sie beides: Leitet das Gateway keine Rollen mehr weiter, passt immer noch der
Benutzername, und ohne den Benutzernamen hängt der Guard allein von einem Header ab.

**Woher eine Wallet ihn bekommt.** `GET /v1/public-key?env=dev|prod` antwortet
`{ env, apiKey }` ohne Key und ohne Gateway-Secret (`@Public()`), aus
`PUBLIC_API_KEY_DEV` / `PUBLIC_API_KEY_PROD`; eine Umgebung ohne Key antwortet
`503 misconfigured`. Den Key zu rotieren heißt, diese Variablen zu ändern — jede
Wallet übernimmt den neuen innerhalb des 5-Minuten-Caches. Die APISIX-Route für
diesen Pfad darf KEIN `key-auth` ausführen (der Aufrufer hat noch keinen Key):
liefern Sie ihn über die schlüssellose Route aus, wie
`/v1/wallet/auth/oauth/callback/*`.

## Keine Anfrage hängt von der Entwicklerplattform ab

Die Entwicklerplattform erstellt API-Keys für Entwickler und zeigt Daten an. Nichts,
was ein Client tut, läuft über sie: Die Wallet und jede Integration sprechen mit
APISIX, und APISIX mit diesem Dienst. Früher war das anders, und die Plattform — das
Teil, das am häufigsten ausfällt — riss jede Anmeldung mit:

| Lief früher über die Plattform | Jetzt |
| --- | --- |
| Den Anmeldecode der Wallet senden | Dieser Dienst sendet ihn (`MAIL_FROM` + `MAIL_SMTP_*`) |
| Die API-Keys eines Wallet-Kontos am Ende einer Anmeldung ausstellen | Dieser Dienst stellt sie in APISIX aus (`APISIX_ADMIN_URL`, `APISIX_ADMIN_KEY`) |
| Der per E-Mail versandte Code eines Wiederherstellungsservers | Jeder Wiederherstellungsserver sendet seinen eigenen (`RECOVERY_EMAIL_CODES=true` + eigenes `MAIL_*`) |
| Der gemeinsame öffentliche Key (`/api/public-key`) | `GET /v1/public-key` |
| Der Asset-Katalog und anonyme Telemetrie (`/api/assets`, `/api/telemetry`) | Die Wallet ruft `GET /v1/assets` und `POST /v1/activity/events` mit dem öffentlichen Key auf |

Was die Plattform weiterhin tut, ist ihr Eigenes: die Keys der Entwickler, das
Dashboard und `/v1/admin`, das sie aufruft — nie umgekehrt. Ist sie ausgefallen,
kann niemand einen Entwickler-Key erstellen oder das Dashboard öffnen; Wallets melden
sich an, zahlen und tauschen wie gewohnt.

**Wallet-Keys.** Eine abgeschlossene Anmeldung erhält einen `dev`- und einen
`prod`-Key unter dem Consumer `cosmos_wallet_<accountId>`, mit den Scopes, Labels und
dem Consumer-Forwarder, den früher die Plattform erzeugte (Plan `community`,
Swap-Provision `WALLET_KEY_SWAP_FEE_BPS`, standardmäßig 65 bps). Jeder Start erzeugt die Wallet-Consumer neu, die noch einen
anderen Satz tragen, sodass eine Änderung von `WALLET_KEY_SWAP_FEE_BPS` jedes Konto
sofort erreicht statt erst bei seiner nächsten Anmeldung. Eine zweite
Anmeldung liefert die Keys zurück, die das Konto schon hat, statt ein weiteres Paar
auszustellen. `organizationId` in der Antwort ist die Konto-ID.

**Der Admin-Key ist der Sicherheitspreis.** APISIX kennt keine engere Berechtigung
als seinen Admin-Key, der jede Route umschreiben kann. Der Client hier schreibt nur
Consumer unter `cosmos_wallet_` und lehnt jeden anderen Namen ab, bevor er eine
Anfrage baut — aber das ist ein Versprechen dieses Codes, nicht von APISIX: Behandeln
Sie `APISIX_ADMIN_KEY` wie `APISIX_GATEWAY_SECRET`, geben Sie den Pods dieses Dienstes
Netzwerkzugriff auf die Admin-API und auf nichts sonst davon, und setzen Sie ihn nie
auf einem Wiederherstellungsserver (der Start verweigert es).

**Konten, die die Plattform vor dieser Änderung provisioniert hat,** funktionieren mit
ihren Keys weiter. Bei ihrer nächsten Anmeldung erhalten sie neue Keys unter
`cosmos_wallet_<accountId>`, einem neuen Consumer; die unter dem alten Consumer
(`cosmos_<platformUserId>`) erfasste Historie ist mit dem neuen Key nicht sichtbar.

## Native Stellar-Swaps (Path Payments)

Stellar hat keine eigene „Swap“-Operation. Der Tausch von Assets erfolgt mit einem
**`PathPaymentStrictSend`**, das Horizon automatisch über die beste verfügbare
Kombination aus den **Orderbüchern der Stellar DEX** und **AMM-Liquiditätspools**
routet. Cosmos Pay verpackt das in einen Swap-Ablauf, der wie Payment Intents
**vollständig non-custodial** ist — Gelder fließen nie durch den Dienst. Er
beschränkt sich auf Folgendes:

1. **Bepreisen** durch Abfrage der Strict-Send-Pfadsuche von Horizon.
2. **Bauen** der unsignierten Transaktion (eine optionale Zahlung der Plattformgebühr +
   das Path Payment) und Rückgabe von `xdr` + SEP-7-`tx`-URI + QR.
3. **Weiterleiten** der Transaktion, die der Kunde in seiner eigenen Wallet signiert.

```
quote → build XDR → customer signs in wallet → POST /submit → Stellar executes
```

Das Netzwerk wird durch den Typ des API-Keys bestimmt (prod → public, dev → testnet),
genau wie bei Payment Intents, und jeder Swap wird **persistiert** (Tabelle `swap`) und
dem aufrufenden Consumer zugeordnet (`PENDING → SUBMITTED → SUCCEEDED/FAILED`).

**Gebühr (pro Organisation, serverseitig durchgesetzt).** Die Provision ist **der Satz
des Plans der aufrufenden Organisation**, vom Gateway als vertrauenswürdiger Header
(`X-Plan-Swap-Fee-Bps`) injiziert, den die Entwicklerplattform aus dem Plan der
Organisation ableitet. Sie ist **nie ein Request-Parameter**, und APISIX überschreibt
jede vom Client mitgeschickte Kopie, sodass der Satz weder umgangen noch unterboten
werden kann. Die Gebühr wird vom **Quell-Asset** abgezogen und als erste
Payment-Operation an die Plattform-Wallet (`STELLAR_SWAP_FEE_WALLET`) gezahlt; der
**Rest** wird durch den Swap geroutet. Ist die Quelle diese Wallet selbst (der Operator tauscht eigene Mittel), wird keine Provision berechnet: Swaps auf Solana und Monad sowie Liquiditätsabhebungen lassen sie ebenso weg, und ein Angebot, das keine Quelle nennt, zeigt weiterhin den Plansatz. Wenn eine Plan-Gebühr gilt, aber keine
Plattform-Wallet konfiguriert ist, schlägt das Anlegen des Swaps mit `503` fehl
(Fehlkonfiguration durch den Operator). `STELLAR_SWAP_FEE_BPS` ist nur ein Fallback für
die lokale Entwicklung ohne Gateway (und ist selbst deaktiviert, wenn keine Wallet
gesetzt ist).

**Slippage.** Die Schätzung des Quotes, verringert um `slippageBps` (Standard
`STELLAR_SWAP_SLIPPAGE_BPS`, begrenzt durch `STELLAR_SWAP_MAX_SLIPPAGE_BPS`), wird zum
On-Chain-`destMin` des Path Payments — der Swap wird also **rückgängig gemacht**, statt
weniger zu liefern, als der Aufrufer zu akzeptieren bereit war.

**Trustline.** Ein nicht-natives Ziel-Asset braucht eine Trustline auf dem Konto,
das es empfängt, und nur dieses Konto kann den `changeTrust` signieren, der sie
anlegt. Ist der Empfänger die `source` (ein Self-Swap, der Standard) und vertraut
dem Asset noch nicht, setzt der Build diesen `changeTrust` an den Anfang, vor die
Gebührenzahlung und die Path Payment, sodass eine Signatur die Trustline anlegt und
den Swap ausführt; `trustline` in der Antwort nennt das Asset (`null`, wenn nichts
angelegt wird), damit eine Wallet es ihrem Nutzer vor dem Signieren sagen kann. Eine
Trustline bindet eine weitere Basisreserve von 0.5 XLM: Könnte die `source` nach den
XLM, die der Swap sendet, und der Netzwerkgebühr ihr neues Mindestguthaben nicht
halten (Sponsorings und offene Angebote so gezählt, wie das Netzwerk sie zählt),
antwortet der Build mit `400 insufficient_balance`, statt einen Umschlag
zurückzugeben, den das Netzwerk ablehnen würde. Jede andere `destination` signiert
hier nichts; vertraut sie dem Asset nicht, wird sie mit `400 trustline_missing`
abgelehnt, und die Meldung sagt, dass nur dieses Konto die Trustline anlegen kann.
(XLM benötigt keine Trustline.)

**`POST /v1/swaps/quote`** — nur Preis, nichts wird persistiert (`swaps:read`).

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

**`POST /v1/swaps`** — baut die signierbare Transaktion (`swaps:write`). Nimmt dieselben
Felder plus `source` (das zahlende und signierende Konto) entgegen; `destination` ist
standardmäßig `source` (ein Self-Swap), und ein optionales `memo` (MEMO_ID) wird
on-chain übernommen.

Optionale **Idempotenz**: Senden Sie einen `Idempotency-Key`-Header (bevorzugt) oder
`idempotencyKey` im Body. Ein Wiederholungsversuch mit demselben Key **und derselben
Anfrage** — Netzwerk, Quelle, Ziel, beide Assets, Betrag, Slippage und Memo — liefert
den **bestehenden** Swap (`id` + `txHash`), statt eine weitere Transaktion zu bauen.
Derselbe Key mit einer abweichenden Anfrage ergibt `409 idempotency_conflict`, und der
Fehler verrät nichts über den gespeicherten Swap. Einzahlungen in und Auszahlungen aus
Liquiditätspools folgen derselben Regel, wobei zusätzlich die Art der Operation
verglichen wird. Ohne Key weist die Unique-Constraint `(network, txHash)` einen
byte-identischen Neubau dennoch mit **409** ab (Sequenz- bzw. XDR-Kollision). Wenn
`STELLAR_SWAP_SINGLE_INFLIGHT=true` gesetzt ist, liefert ein
zweiter, nicht abgelaufener `PENDING`-Swap für dasselbe `(consumer, source, network)`
ebenfalls **409** mit Nennung der bestehenden ID (standardmäßig **aus** — gleichzeitige,
voneinander verschiedene Swaps von einem Konto bleiben erlaubt). Diese Sperre hält nur
ein Swap, der **bereits on-chain sein könnte**: Eine Zeile, deren Sequenznummer das
Konto noch nicht verbraucht hat, kann nicht abgeschlossen sein, und der gerade gebaute
Swap nimmt dieselbe Nummer — höchstens einer von beiden kann es also je werden. Jeder
darf jede `source` nennen, ohne diese Prüfung fror ein einziger Staub-Swap die Swaps
eines fremden Kontos für ein ganzes Timeout-Fenster ein — und unter dem gemeinsamen
öffentlichen Key so lange, wie der Angreifer es wiederholte.

```jsonc
// response → { id, status: "PENDING", network, sendAmount, feeAmount, swapAmount,
//              destEstimated, destMin, path, trustline, xdr, uri: "web+stellar:tx?xdr=…", qr, txHash, … }
```

**Auch Angebot und Bau sind begrenzt**, pro Consumer und Client-Adresse: **60 Angebote
pro Minute** und **20 Bauvorgänge pro Minute**, in eigenen Buckets neben dem des
Submit. Ein Angebot speichert nichts und kostet trotzdem eine Strict-Send-Pfadsuche,
den teuersten Aufruf, den dieser Dienst an Horizon stellt — und dieses Budget pro IP
teilen sich Swaps, Liquiditätspools und Payment Intents, eine in einer Schleife
abgefragte Preisangabe verschlechterte also alle drei auf einmal für jeden anonymen
Aufrufer.

**`POST /v1/swaps/:id/submit`** — leitet den signierten Envelope weiter (`swaps:write`).

```jsonc
// request
{ "signedXdr": "AAAAAgAAA…(signed base64 XDR)…" }
// response
{ "submitted": true, "status": "SUCCEEDED", "txHash": "…", "swap": { … } }
// on a network rejection → { "submitted": false, "status": "FAILED", "reason": "…", "resultCodes": ["op_under_dest_min"], "swap": { … } }
// rejected, outcome not on the ledger yet → { "submitted": false, "status": "SUBMITTED", "reason": "…", "resultCodes": ["tx_bad_seq"], "swap": { … } }
```

Vor dem Senden prüft der Dienst, ob der Hash der signierten Transaktion mit dem der von
ihm gebauten übereinstimmt, sodass er nie eine beliebige Transaktion weiterleitet. Ein
Swap löst die Webhook-Events `SWAP_CREATED` / `SWAP_SUBMITTED` / `SWAP_SUCCEEDED` /
`SWAP_FAILED` über denselben Dispatcher aus.

**Submit ist streng bei dem, was es weiterleitet.** Nichts zum Swap — nicht
einmal sein Status — wird beantwortet, bevor `signedXdr` sich parsen lässt, auf
den `txHash` des Swaps hasht und mindestens eine Signatur trägt, sodass das
unsignierte `xdr` aus der Create-Antwort `400 validation_failed` ergibt. Ein
Swap, dessen Envelope seine Zeitgrenzen überschritten hat (`STELLAR_TX_TIMEOUT`,
standardmäßig 300 s), ergibt `400 invalid_state_transition` und wird nicht
gesendet; erreichte er das Netzwerk rechtzeitig, wickelt ihn der Observer
trotzdem ab. Nach einer Ablehnung durch das Netzwerk darf derselbe Envelope
höchstens **3**-mal erneut eingereicht werden, danach bauen Sie einen neuen
Swap — ein Wiederholungsversuch nach `503 provider_unavailable` zählt nicht
mit. Die Route erlaubt **20 Aufrufe pro Minute** pro Consumer und
Client-Adresse (`429 rate_limited`); unter dem gemeinsamen öffentlichen Key ist
jede anonyme Wallet derselbe Consumer, sodass sich Wallets hinter demselben NAT
dieses Budget teilen. `POST /v1/liquidity-pools/operations/:id/submit` folgt
denselben Regeln, mit einem eigenen Kontingent, und `POST
/v1/liquidity-pools/deposit` · `/withdraw` teilen sich ein Budget von **20
Bauvorgängen pro Minute** — die beiden Richtungen eines Ablaufs, getrennte Buckets
würden eine Schleife nur zwischen ihnen wechseln und beide verbrauchen lassen.

### Swaps auf Solana und Monad (Jupiter, Kuru Flow)

`/v1/swaps` nimmt ein optionales `chain`. Ohne es — oder mit `stellar` — wird
jede Anfrage genau wie bisher beantwortet. `solana` läuft über
[Jupiter](https://jup.ag) und `monad` über [Kuru Flow](https://kuru.io):
Aggregatoren, die jede Liquiditätsquelle ihrer Chain durchsuchen, sodass ein
Swap dort den besten Kurs bekommt statt des Preises eines einzelnen Pools. Der
Ablauf ist der von Stellar, durchgehend nicht verwahrend:

```
POST /v1/swaps/quote {chain} → POST /v1/swaps {chain, source} → wallet signs `transaction`
  → POST /v1/swaps/{id}/submit {signedTransaction | txHash} → observer → SUCCEEDED / FAILED
```

- **Assets** sind der native Ticker (`SOL`, `MON`), `native` oder die SPL-Mint- /
  ERC-20-Adresse. Issuer, `memo` und eine abweichende `destination` gibt es nur
  auf Stellar; anderswo werden sie abgelehnt: Der Output geht an `source`.
- **`transaction`** ist das, was die Wallet signiert. Solana: eine unsignierte
  VersionedTransaction (base64), etwa eine Minute gültig, bis ihr Blockhash
  abläuft. Monad: `{ to, data, value, chainId }`, als EIP-1559-Transaktion
  signiert, zwei Minuten gültig. Wer auf Monad ein ERC-20 mit zu kleiner
  Allowance verkauft, bekommt zusätzlich `approval`: den exakten
  `approve`-Aufruf, der zuerst gesendet und bestätigt werden muss.
- **Submit** prüft, dass die signierte Transaktion die gebaute ist — dieselben
  Message-Bytes auf Solana, derselbe Aufruf auf Monad — und von `source`
  signiert, und sendet sie über den eigenen RPC dieses Dienstes. Lehnt ein Node
  sie ab, ist das `400 transaction_rejected` und der Swap bleibt `PENDING`; nur
  das Urteil der Chain selbst, vom Observer gelesen, macht ihn `SUCCEEDED` oder
  `FAILED`. Nicht übermittelte oder nicht gesehene Swaps werden `EXPIRED`. Die
  Webhooks sind dieselben `SWAP_*`-Events.
- **`txHash` (nur Monad)** ist für eine Wallet, die die Transaktion selbst
  sendet und nur ihren Hash zurückgibt (das `eth_sendTransaction` einer
  EVM-Browser-Wallet): Submit nimmt den Hash statt `signedTransaction`, liest
  diese Transaktion über den eigenen Monad-RPC dieses Dienstes, prüft, dass es
  derselbe Aufruf ist (`to`, `input`, `value`, Chain 143), gesendet von
  `source`, und speichert sie als `SUBMITTED`, ohne etwas zu senden. Kennt der
  Node sie noch nicht, ist das `400 transaction_not_found`: nichts wird
  gespeichert, in ein paar Sekunden erneut versuchen. Derselbe Hash noch einmal
  beantwortet den Swap, wie er ist; ein Hash, der bei einem anderen Swap
  gespeichert ist, wird abgewiesen. Das Zwei-Minuten-Fenster gilt nicht: die
  Transaktion ist schon im Netzwerk. Die `approval` sendet die Wallet vorher,
  sie wird nie hier eingereicht. Solana bleibt bei `signedTransaction`, da seine
  Wallets signieren, ohne zu senden.
- **Provision:** der Plan-Satz wie auf Stellar, aber vom Aggregator aus dem
  **Output** genommen. Jupiter zahlt seine `platformFeeBps` auf das Token-Konto
  von `SOLANA_SWAP_FEE_WALLET` für die Output-Mint, das existieren muss — fehlt
  es, lautet die Antwort `503 misconfigured` mit dem anzulegenden Konto. Kuru
  Flow zahlt seine `referrerFeeBps` an `MONAD_SWAP_FEE_WALLET`.
- **Nur Mainnet**; ein `dev`-Key ist `400 network_unsupported`.
  `GET /v1/swaps?chain=solana` listet diese Chain; IDs sind über alle Chains
  eindeutig, daher finden `GET /v1/swaps/{id}` und Submit jeden Swap.
- **Keys.** Kuru Flow ohne `KURU_API_KEY` stellt pro Adresse ein Token aus, das
  auf eine Anfrage pro Sekunde begrenzt ist — genug zum Ausprobieren, nicht für
  Produktion. Jupiters Stufe ohne Key ist der Standard; mit `JUPITER_API_KEY`
  `JUPITER_BASE_URL` auf `https://api.jup.ag/swap/v1` setzen.

Arc hat keine Swap-Route: die Validierung lehnt `chain: arc` ab (`400 validation_failed`), und die chainübergreifende Route erreicht Arc ebenfalls nicht.

## Chain-übergreifende Swaps (NEAR Intents)

Swaps **über Chains hinweg** werden von
[NEAR Intents](https://intents.near.org/) über dessen 1Click-API abgewickelt, zwischen
zwei beliebigen Netzwerken, die es listet und die dieser Dienst validieren kann, heute
35: Stellar, Solana und Monad; die EVM-Chains (Ethereum, Base, Arbitrum, Optimism, BNB
Chain, Polygon, Avalanche, Gnosis, Berachain, Scroll, X Layer, Abstract, Plasma,
Robinhood Chain, Hyperliquid); die UTXO-Coins (Bitcoin, Litecoin, Dogecoin, Bitcoin
Cash, Dash, Zcash); und XRP Ledger, Tron, TON, NEAR, Sui, Aptos, Movement, Starknet,
Cardano, Aleo und Fogo. Wie die Stellar-Swaps oben sind sie **nicht verwahrend**: Der
Zahlende sendet den Input an eine Einzahlungsadresse, die 1Click für genau dieses
eine Quote ableitet, und die Solver von NEAR Intents zahlen den Output an den
Empfänger auf der Ziel-Chain aus oder erstatten den Zahlenden. Keines der beiden
Beine läuft über Cosmos Pay.

Ein Netzwerk wird über seine id benannt: `stellar`, `solana` und `monad` wie überall
sonst in diesem Dienst, für alle anderen der eigene Code von 1Click (`eth`, `base`,
`btc`, `near`, ...; die Registry ist `src/cross-chain-swaps/cross-chain-networks.ts`).
`GET /v1/cross-chain-swaps/assets` listet jedes Token mit seiner `chain`, einem
`chainName` zur Anzeige und `priceUsd`, dem Referenzpreis von NEAR Intents: nur
indikativ, um vor einem Quote eine Schätzung zu zeigen, denn jeder Betrag kommt
weiterhin aus einem Quote. 1Click listet auch `qtc` und `adi`; sie werden nicht
angeboten, weil ihre Adressformate nicht bestätigt werden konnten, und eine
Rückerstattungsadresse, die dieser Dienst nicht validieren kann, ist eine
Rückerstattung, die er nicht versprechen kann.

```
quote → create (deposit address + wallet link + QR) → payer sends the deposit
      → POST /deposit (optional) → observer polls 1Click → SUCCEEDED / REFUNDED / FAILED + webhook
```

**Welcher Swap wohin geht.**

| Paar | Abgewickelt von | Warum |
| --- | --- | --- |
| Stellar → Stellar | `/v1/swaps` (Stellar-DEX) | Das Protokoll swappt nativ; `/v1/cross-chain-swaps` antwortet mit `400` und verweist dorthin |
| Zwei beliebige verschiedene Netzwerke | NEAR Intents | Es braucht eine Brücke, und NEAR Intents ist diese Brücke |
| Solana → Solana, Monad → Monad | `/v1/swaps` mit `chain` (Jupiter, Kuru Flow) | Jeder Aggregator routet über jede Liquiditätsquelle seiner Chain zum besten Kurs; `/v1/cross-chain-swaps` antwortet mit `400` und verweist dorthin |
| Innerhalb jedes anderen Netzwerks (`eth` → `eth`, ...) | NEAR Intents | Dieser Dienst hat dort keinen eigenen Venue |

Was dieser Dienst auf jedem Netzwerk selbst erledigt: Er löst die Assets gegen die
Token-Liste von 1Click auf (`GET /v1/cross-chain-swaps/assets`), validiert jede
Adresse gegen ihr eigenes Netzwerk (`recipient` auf dem Ziel, `refundTo` auf dem
Ursprung), baut die Einzahlungsanfrage als Wallet-Link, wo die Chain einen Standard
hat (SEP-7 `pay`, Solana Pay, EIP-681 mit der verifizierten Chain-ID, die Links im
BIP-21-Stil `bitcoin:`, `litecoin:`, `dogecoin:`, `bitcoincash:`, `dash:` und
`zcash:`, `ton://transfer` und CIP-13 `web+cardano:`), prüft auf Horizon, dass ein
Stellar-Empfänger dem Asset vertraut, das er gleich erhält, und spiegelt den Status
in seine eigene Tabelle.

**Manche Einzahlungen haben keinen Link.** XRP Ledger, Tron, NEAR, Sui, Aptos,
Movement, Starknet, Aleo, Fogo, Robinhood Chain und Hyperliquid haben keinen
Wallet-Link-Standard, den dieser Dienst baut, und die TON- und Cardano-Links tragen
nur die native Coin. Dort ist `depositUri` `null`: Der Zahlende sendet `amountIn` mit
einer beliebigen Wallet dieser Chain an `depositAddress`, und `qr` kodiert die
Adresse. Außerhalb von Stellar fordert dieser Dienst bei 1Click eine eigene Adresse
für den Swap an (`depositMode: SIMPLE`), ohne Memo; gibt 1Click trotzdem eines aus,
wird es gespeichert und in `depositMemo` zurückgegeben, muss mitgeschickt werden, und
es wird kein Link gebaut, der es verlieren würde.

**Provision.** Der Satz aus dem Plan der Organisation — derselbe vertrauenswürdige
`X-Plan-Swap-Fee-Bps` wie bei Stellar-Swaps, nie ein Request-Parameter — geht als
`appFees`-Eintrag an 1Click, zahlbar an `NEAR_INTENTS_FEE_RECIPIENT`, ein NEAR-Konto.
NEAR Intents zieht ihn vom Input ab, der quotierte Output ist bereits netto, und er
sammelt sich auf diesem Konto innerhalb von NEAR Intents, von wo der Betreiber ihn
abhebt. Ein Plan mit Satz ohne konfigurierten Empfänger antwortet mit
`503 misconfigured`, statt kostenlos zu swappen.

**Setze `NEAR_INTENTS_API_KEY`.** 1Click funktioniert ohne Partner-Key, aber nicht
zum selben Preis: Ohne ihn (geprüft am 2026-09-30) trägt jedes Quote eine eigene
1Click-Gebühr von 0,2 %, und die Hälfte der in `appFees` angefragten Provision geht an
1Click statt an `NEAR_INTENTS_FEE_RECIPIENT`.

**Nur Mainnet.** NEAR Intents hat kein Testnetz. Ein `dev`-Key darf Assets auflisten
und quoten — der Preis ist ohnehin der des Mainnets —, aber
`POST /v1/cross-chain-swaps` antwortet mit `400 network_unsupported`: Eine
Einzahlungsadresse würde echtes Geld annehmen.

**Stellar-Einzahlungen tragen ein Memo.** 1Click empfängt jede Stellar-Einzahlung auf
einem einzigen Konto und unterscheidet sie am Memo, deshalb ist `depositMemo` dort
Pflicht, und der SEP-7-Link hängt es als **`MEMO_TEXT`** an — den Typ, den die
Einzahlungen auf dieses Konto tragen. Eine Einzahlung ohne Memo oder mit `MEMO_ID`
wird dem Swap nicht gutgeschrieben.

**Status.** `AWAITING_DEPOSIT` → `DEPOSIT_DETECTED` / `INCOMPLETE_DEPOSIT` →
`PROCESSING` → `SUCCEEDED`, `REFUNDED` oder `FAILED`, die endgültig sind. Das eigene
Wort von 1Click steht in `providerStatus`. Ein Swap, der beim Ablauf seiner Frist
noch wartet (`CROSS_CHAIN_SWAP_DEADLINE_SECONDS`, standardmäßig 30 Minuten), wird
`EXPIRED`; eine später eintreffende Einzahlung erstattet NEAR Intents, daher wird ein
`EXPIRED`-Swap noch einen Tag lang abgefragt und folgt bis `REFUNDED`. Der Observer
läuft mit dem Settlement-Observer (`OBSERVER_ENABLED`, `OBSERVER_INTERVAL_MS`); keine
Wallet muss zurückkommen, damit ein Swap abgeschlossen wird. Jeder Wechsel sendet
`CROSS_CHAIN_SWAP_UPDATED`, `_EXPIRED`, `_SUCCEEDED`, `_REFUNDED` oder `_FAILED`; die
letzten drei sind dauerhaft und dedupliziert wie die der Payment Intents.

**Bewahre `quoteSignature` auf.** Das ist die Signatur von 1Click über das Quote und
seine Einzahlungsadresse — das, was einen Streit mit NEAR Intents entscheidet. Das
vollständige signierte Quote wird zusätzlich serverseitig gespeichert.

**Limits.** Quote: 60 Aufrufe pro Minute; Create und Deposit: je 20, pro Consumer und
Client-Adresse (`429 rate_limited`).

### Routen für chain-übergreifende Swaps

| Route | Scope | Zweck |
| --- | --- | --- |
| `GET /v1/cross-chain-swaps/assets` | `swaps:read` | Die Token, die NEAR Intents auf jedem Netzwerk swappen kann, das dieser Dienst erreicht, mit einem indikativen USD-Preis. Nur handelbare: ein Token, das es als deprecated markiert oder ohne Preis listet (für solche gibt es keinen Quote), fehlt, und ein deprecated Token wird als `asset_unsupported` abgelehnt |
| `POST /v1/cross-chain-swaps/quote` | `swaps:read` | Ein Trocken-Quote: Output, Minimum, Provision; speichert nichts |
| `POST /v1/cross-chain-swaps` | `swaps:write` | Ein Live-Quote: Einzahlungsadresse, Memo, Wallet-Link und QR; unterstützt `Idempotency-Key` |
| `GET /v1/cross-chain-swaps` | `swaps:read` | Die chain-übergreifenden Swaps des Consumers |
| `GET /v1/cross-chain-swaps/{id}` | `swaps:read` | Ein Swap, wie der Observer ihn zuletzt gesehen hat (auch der gemeinsame öffentliche Key darf ihn lesen, mit dem `X-Record-Token` des Swaps) |
| `POST /v1/cross-chain-swaps/{id}/deposit` | `swaps:write` | Die Einzahlungstransaktion melden, damit NEAR Intents startet, ohne auf seinen Indexer zu warten |
## Händlergebühr (Ihre eigene Gebühr auf jede Operation)

Eine Organisation, die diese Schienen über diese API an andere Unternehmen weiterverkauft,
kann ihren eigenen Kunden auf jede Operation eine Gebühr berechnen, on-chain an eine von
ihr genannte Wallet gezahlt. Sie kommt zur Plan-Provision von Cosmos Pay hinzu, die sich
nicht ändert.

```json
"merchantFee": { "bps": 150, "fixed": "0.25", "wallet": "G...", "paidBy": "recipient" }
```

- **`bps` und `fixed`:** die Gebühr ist `amount × bps / 10.000`, abgerundet, plus `fixed`
  (im Asset der Operation, mit höchstens dessen Dezimalstellen). `bps` geht bis 1.000
  (10 %); mindestens einer der beiden Werte muss über null liegen. Eine Gebühr, die auf
  den Betrag gerundet nichts ergibt, wird abgelehnt (`400 invalid_amount`).
- **`paidBy`:** `recipient` (Standard) zieht die Gebühr von `amount` ab; `payer` schlägt
  sie auf, der Zahler sendet also `amount` plus die Gebühr.
- **`wallet`:** wohin die Gebühr gezahlt wird, auf der Chain, über die sie läuft.
- **Was die Zeile speichert:** `merchantFee` (`bps`, `fixed`, der berechnete `amount`,
  `asset`, `wallet`, `paidBy`) bei jedem Lesen und Webhook, null ohne Gebühr. Eine
  Wiederholung mit demselben `Idempotency-Key` muss dieselbe Gebühr nennen, sonst ist es
  `409 idempotency_conflict`, wie bei einem anderen Ziel.

| Operation | Wie die Gebühr gezahlt wird |
| --- | --- |
| Swaps auf Stellar (`POST /v1/swaps`) | Mit einem eigenen `payment` im Quell-Asset, in der Transaktion des Swaps, nach der Plan-Provision. `wallet` ist ein Stellar-Konto mit der Trustline des Quell-Assets (sonst abgelehnt, bevor etwas gebaut wird) |
| Zahlungslinks auf Stellar (`POST /v1/payment-intents/tx` und `/pay`) | Ein zweites `payment` im selben Envelope, an `wallet`, nach dem des Händlers. Das Envelope eines `tx`-Intents trägt beide. Ein `pay`-Link kann das nicht (SEP-7 `pay` zahlt ein einziges Konto) und braucht einen `amount`: sein `uri` ist der gehostete Checkout (`PAYMENT_LINK_CHECKOUT_URL/<id>`), der öffentliche Link meldet `payerAccountRequired: true`, und `POST /v1/payment-links/{id}/transaction` baut das Envelope des Zahlers aus seinem Konto. Der Intent wird nur durch eine Transaktion beglichen, die beide Anteile mit seinem Memo zahlt |
| Swaps zwischen Chains (`POST /v1/cross-chain-swaps`) | Eine zweite App-Fee von NEAR Intents. `wallet` ist eine NEAR-Account-ID, gutgeschrieben in NEAR Intents. App-Fees sind ganze Basispunkte der Einzahlung, also wird die Gebühr zu den Basispunkten, die sie ausmacht, abgerundet; eine Gebühr unter einem Basispunkt wird abgelehnt. Mit `payer` ist auch die Plan-Provision ein Anteil der größeren Einzahlung |
| Zahlungslinks auf Solana (`POST /v1/payment-intents/pay`, `chain: solana`) | Ein Solana-Pay-Transfer-Request nennt nur einen Empfänger, also ist ein solcher Link (mit `amount`) ein Solana-Pay-**Transaction-Request**: `uri` ist `solana:<PAYMENT_LINK_API_URL>/v1/payment-links/{id}/solana-pay`, und die Wallet sendet dort per POST das Konto des Zahlers und erhält die Transaktion: das Memo, die Überweisung an den Händler mit der Referenz des Links und die der Gebühr (Token-Konten werden bei Bedarf angelegt, vom Zahler bezahlt). Eine SOL-Gebühr geht an ein bereits existierendes Konto. Der Observer findet sie über die Referenz und begleicht nur mit beiden Anteilen |
| Zahlungslinks auf Monad (`POST /v1/payment-intents/pay`, `chain: monad`) | Nur mit Einzahlungsadressen (`MONAD_RELAYER_PRIVATE_KEY`; ohne sie `merchant_fee_unsupported`) und mit `amount`: die Adresse ist ein `contracts/PaymentSplitForwarder.sol` (Wallet und Betrag der Gebühr sind zwei weitere Konstruktorargumente, die Adresse bindet sich also an sie), dessen Konstruktor dem Relayer seine Gebühr zahlt, dann die Händlergebühr, dann den Händler. Der Link verlangt die Einzahlung: den Betrag, plus die Gebühr, wenn der Zahler sie zahlt |
| Zahlungslinks auf Arc (`POST /v1/payment-intents/pay`, `chain: arc`) | Wie auf Monad: nur mit Einzahlungsadressen (`ARC_RELAYER_PRIVATE_KEY`; ohne sie gar kein Arc-Link: `network_unsupported`) und einem `amount`, über `contracts/PaymentSplitForwarder.sol`, im Asset des Links (USDC über seine ERC-20-Schnittstelle, EURC oder ein anderer ERC-20) |
| Swaps auf Solana (`POST /v1/swaps`, `chain: solana`) | Jupiter zahlt nur eine Integrator-Gebühr pro Swap, und die Plan-Provision nutzt sie, also wird die Überweisung der Gebühr (vom Quellkonto, im Quell-Asset: eine System-Program-Überweisung für SOL, sonst ein TransferChecked nach Anlegen des Token-Kontos der Wallet) an Jupiters eigene v0-Transaktion angehängt: die Konten, die ihre Lookup-Tabellen laden, werden wiederverwendet, alle Indizes neu geschrieben, ihr Compute-Limit erhöht und die Route mit höchstens 40 Konten angefragt, damit sie in ein Paket passt. Eine SOL-Gebühr geht an ein bereits existierendes Konto |
| Private Zahlungen (`POST /v1/zk-payments`) | Ein dritter vertraulicher Transfer, in XLM, vom Zahlenden an `wallet`, sodass die Gebühr so privat bleibt wie die Zahlung. `wallet` muss ein vertrauliches Konto auf dem Token von Cosmos Pay unter Auditor 0 haben (sonst `400 recipient_not_registered`) und darf weder der Empfänger noch das Gebührenkonto sein. Die Provision von 0,18 % bleibt ein Anteil von `amount`, und `amount` in der Zeile ist, was der Zahlende insgesamt zahlt. Confirm nimmt den dritten Hash als `merchantFeeTxHash` und prüft diesen Transfer wie die anderen beiden |
| Liquidität (`POST /v1/liquidity-pools/deposit` und `/withdraw`) | Eine Einzahlung oder Auszahlung bewegt zwei Assets, daher ist die Gebühr `bps` von JEDEM (abgerundet), an `wallet` gezahlt mit einer Zahlung pro Asset in derselben Transaktion, nach der Einzahlung, oder nach der Auszahlung und ihrer Plan-Provision; `fixed` wird abgelehnt (`400 validation_failed`). Bei einer Einzahlung zieht `recipient` sie von den Beträgen ab (weniger geht in den Pool), `payer` schlägt sie obendrauf. Bei einer Auszahlung kommt sie aus dem, was die Auszahlung zahlt, als Anteil ihrer garantierten Mindestbeträge, gleich was `paidBy` nennt. `wallet` muss existieren und beiden Assets vertrauen. `amount` / `asset` des Eintrags sind das Bein von Asset A, `amountB` / `assetB` das von Asset B |
| Swaps auf Monad (`POST /v1/swaps`, `chain: monad`) | Kuru Flow zahlt eine einzige Referrer-Gebühr pro Swap, und die Plan-Provision nutzt sie, daher läuft ein Swap mit Händlergebühr über `contracts/MerchantFeeSwapRouter.sol`, das der Betreiber einmal für Kurus Router deployt und in `KURU_MERCHANT_FEE_ROUTER` nennt: Kuru quotiert für den Router, die Wallet sendet (MON) oder genehmigt (ERC-20) ihm den Input plus die Gebühr, und in dieser einen Transaktion zahlt der Router die Gebühr, führt Kurus Calldata aus, leitet den Output weiter und erstattet, was Kuru übrig ließ, und revertiert unter Kurus Minimum. Der deployte Code wird mit dem Artefakt verglichen, bevor eine Wallet die Adresse erhält. Ohne die Variable `400 merchant_fee_unsupported` |
| USDT0-Transfers (`POST /v1/usdt0/transfers`) | Eine Soroban-Transaktion trägt eine einzige Operation, daher ist die Operation eines solchen Transfers `contracts/soroban/usdt0-fee-wrapper` (`USDT0_FEE_WRAPPER`) statt des OFT: unter der einen Autorisierung des Inhabers überweist er die Gebühr in USDT0 an `wallet` (das USDT0 vertrauen muss), ruft dann `send` des OFT mit denselben Argumenten auf und gibt dessen Beleg zurück. `recipient` zieht die Gebühr von `amount` ab (es wird weniger gesendet), `payer` schlägt sie obendrauf. Das deployte Wasm und der OFT und Token, an die es gebunden ist, werden geprüft, bevor der Inhaber die Transaktion erhält. Ohne die Variable `400 merchant_fee_unsupported` |

Jede Operation oben nimmt das Feld. Wo dieses Deployment den Vertrag, den eine Operation
braucht, nicht konfiguriert hat (`KURU_MERCHANT_FEE_ROUTER`, `USDT0_FEE_WRAPPER`),
antwortet sie `400 merchant_fee_unsupported`.

## USDT0 von Stellar (LayerZero)

[USDT0](https://docs.usdt0.to) ist Tethers Omnichain-USDT. Auf Stellar ist es das
klassische Asset `USDT0:GATISXX6BZ6NC7IKQBY37CJD4SOZL3CYZJWXEDG6JVIY4WBS6KXJHN6Q` hinter
dem OFT-Contract von LayerZero (`CBOWOLFSDM5PZXNFIVDMP5NZ7U2GSIHED6H6R446QOHF266XINKUMMF6`),
und der OFT ist dafür da, es in andere Netzwerke zu senden: `send` verbrennt das USDT0
auf Stellar, und LayerZero stellt es zu. Auf Ethereum kommt es als **natives USDT** an
(die Gegenstelle dort ist der OFT-Adapter von Tether, der echtes USDT freigibt); auf den
anderen 20 Routen kommt es als USDT0 an. Jede Route nimmt einen EVM-Empfänger.
`/v1/usdt0` sendet es **von Stellar aus**: Der Inhaber signiert eine einzige
Soroban-Transaktion (mit Freighter oder über den SEP-7-Link), und dieser Dienst ist
nicht verwahrend, wie bei den Swaps. Er ermittelt das Quote des OFT per Simulation,
baut die Transaktion, prüft, dass die signierte Kopie genau diese Transaktion ist,
leitet sie weiter und verfolgt die Nachricht auf LayerZero Scan.

```
routes → quote → create (unsigned XDR + SEP-7 link) → the holder signs
       → POST /submit (or the wallet broadcasts it) → GET /{id} → SUBMITTED → DELIVERED / FAILED
```

**Nur Mainnet.** USDT0 existiert nicht im Stellar-Testnet. Ein `dev`-Key liest
`GET /v1/usdt0/routes` als `available: false` ohne Routen und erhält
`400 network_unsupported` bei Quote, Build und Submit.

**Zwei Gebühren, beide in XLM, beide vom Inhaber bezahlt.** Die Messaging-Gebühr von
LayerZero (`nativeFee`: am 2026-10-25 etwa 3.5 XLM nach Ethereum und 0.13 bis 0.5 XLM zu
den anderen; sie folgt den Preis-Feeds von LayerZero) und die Stellar-Netzwerkgebühr
(`networkFee`: etwa 1.45 XLM an Soroban-Ressourcen, von denen das Netzwerk einen Teil
erstattet). Die Transaktion bietet LayerZero `nativeFeeLimit` an, das Quote plus 20 %:
Sie landet Minuten nach ihrem Bau im Ledger, und ein Angebot unter der Gebühr zu diesem
Zeitpunkt schlägt on-chain fehl und kostet trotzdem die Netzwerkgebühr. Der Endpoint von
LayerZero berechnet die echte Gebühr und gibt den Rest in derselben Transaktion an den
Inhaber zurück (auf Mainnet per Simulation geprüft), sodass der Puffer nichts kostet,
aber das Konto muss ihn halten.

**Staub.** Das Asset hat 7 Dezimalstellen und der OFT überträgt 6, daher kann die 7.
Dezimalstelle von `amount` nicht mitreisen. Sie ist `dust` und bleibt auf dem Konto:
`amountSent` ist das, was der OFT nimmt. Weniger als 0.000001 USDT0 ist vollständig
Staub und wird mit `400 invalid_amount` abgelehnt. `amountReceived` ist zugleich die
On-Chain-Untergrenze: Die Transaktion schlägt fehl, statt weniger zu liefern.

**Abgelehnt, bevor etwas gebaut wird** (`400`): ein Quellkonto, das nicht existiert
(`validation_failed`), USDT0 nicht vertraut (`trustline_missing`), weniger USDT0 hält,
als der Transfer nimmt, oder zu wenig XLM für sein Mindestguthaben, seine offenen
Angebote, das Gebührenlimit und die Netzwerkgebühr zusammen (`insufficient_balance`,
mit der Angabe, wie viel XLM hinzuzufügen ist); ein Empfänger, der keine EVM-Adresse ist
oder eine falsche EIP-55-Prüfsumme trägt (`validation_failed`); ein Betrag außerhalb der
Limits des OFT (`invalid_amount`). Was der OFT selbst ablehnt, ist `400 provider_error`,
mit seinem Contract-Fehler.

**Status.** `PENDING` (gebaut) → `SUBMITTED` (im Stellar-Ledger; LayerZero stellt ihn
zu, und `guid` ist seine Nachrichten-ID) → `DELIVERED` (mit `destinationTxHash`) oder
`FAILED` (mit `failureReason`). `EXPIRED` heißt, dass die Transaktion das Ledger vor
`expiresAt` (`STELLAR_TX_TIMEOUT`) nie erreicht hat. Es gibt keinen Hintergrund-Observer:
`GET /v1/usdt0/transfers/{id}` aktualisiert einen `PENDING`- oder `SUBMITTED`-Transfer
aus dem Stellar-Ledger (eine Wallet kann den SEP-7-Link selbst senden und Submit nie
aufrufen) und aus der öffentlichen API von LayerZero Scan (`scan.layerzero-api.com`,
zuerst per guid), höchstens einmal alle 15 Sekunden pro Transfer, und antwortet aus der
Zeile, wenn eine der beiden Quellen nicht erreichbar ist. `scanStatus` ist das eigene
Wort von Scan: `PAYLOAD_STORED` und `BLOCKED` bleiben `SUBMITTED`, weil jeder sie im
Zielnetzwerk auflösen kann. Die Zustellung dauert auf jeder Route etwa 27 Minuten (die
45 Transfers von Stellar, die Scan am 2026-10-25 listete, brauchten 1.612 bis 1.661
Sekunden), weil die Verifier von LayerZero auf Stellar-Bestätigungen warten.

**Meist kein QR.** Der Ledger-Footprint einer Soroban-Transaktion macht ihr XDR etwa
7.000 Zeichen lang, mehr als ein QR-Code fasst, daher ist `qr` meist `null`: Signieren
Sie mit einer verbundenen Wallet oder über den `uri`-Link.

**Provision: der Satz des Plans, über den Gebühren-Wrapper.** Eine Soroban-Transaktion
trägt eine einzige Operation, daher läuft die Provision über denselben Vertrag wie eine
Händlergebühr (`USDT0_FEE_WRAPPER`, unten): `feeBps` von `amount`, abgerundet, in USDT0
an `STELLAR_SWAP_FEE_WALLET` gezahlt (das USDT0 vertrauen muss, sonst
`503 misconfigured`), und der Rest wird gesendet. Ohne konfigurierten Wrapper trägt ein
Transfer keine Provision (`feeBps: 0`), nach Entscheidung des Product Owners (2026-10-26).

**Die Händlergebühr läuft über einen Vertrag.** Mit `merchantFee` (siehe **Händlergebühr**)
ist die Operation das `send` des Wrappers (`USDT0_FEE_WRAPPER`): Er überweist die
Gebühr in USDT0 an die Wallet der Gebühr und ruft `send` des OFT mit denselben Argumenten
auf, unter der einen Autorisierung des Inhabers, und gibt den Beleg des OFT zurück, sodass
der Transfer über dieselbe guid verfolgt wird. Einmal deployen, ohne Eigentümer:
`USDT0_OFT=CBOWOLFSDM5PZXNFIVDMP5NZ7U2GSIHED6H6R446QOHF266XINKUMMF6 USDT0_SAC=CBSJZEIO5C7KC2SF3MKSNXXJSW5G3VTNBX4ATMKUI3B2MR4JKM4R26YF; stellar contract deploy --wasm contracts/soroban/usdt0-fee-wrapper/usdt0_fee_wrapper.wasm --network mainnet -- --oft "$USDT0_OFT" --token "$USDT0_SAC"`.

**Der RPC.** Alles läuft über den Soroban-RPC des Stellar-Mainnets,
`STELLAR_RPC_URL_MAINNET` (standardmäßig der öffentliche Endpunkt von Gateway.fm, der
ratenbegrenzt ist: in Produktion den eines Anbieters setzen). Seine Passphrase wird vor
der Nutzung geprüft, und ein Node in einem anderen Netzwerk antwortet mit
`503 misconfigured`.

**Limits.** Quote: 60 Aufrufe pro Minute; Create und Submit: je 20, pro Consumer und
Client-Adresse (`429 rate_limited`). Der gemeinsame öffentliche Key darf jede Route
außer der Liste aufrufen; zum Lesen oder Einreichen eines einzelnen Transfers braucht
er das `publicToken` aus der Antwort auf dessen Create, gesendet als `X-Record-Token`.

### Routen für USDT0

| Route | Scope | Zweck |
| --- | --- | --- |
| `GET /v1/usdt0/routes` | `swaps:read` | Die Netzwerke, die USDT0 von Stellar aus erreicht, was auf jedem ankommt, das Token und der OFT |
| `POST /v1/usdt0/quote` | `swaps:read` | Was ankommt, der Staub, die Gebühr von LayerZero und das angebotene Limit, per Simulation; speichert nichts |
| `POST /v1/usdt0/transfers` | `swaps:write` | Die unsignierte `send`-Transaktion (XDR und SEP-7-Link); unterstützt `Idempotency-Key` |
| `GET /v1/usdt0/transfers` | `swaps:read` | Die Transfers des Consumers (nicht mit dem gemeinsamen öffentlichen Key) |
| `GET /v1/usdt0/transfers/{id}` | `swaps:read` | Ein Transfer, aktualisiert aus dem Ledger und von LayerZero Scan |
| `POST /v1/usdt0/transfers/{id}/submit` | `swaps:write` | Die signierte Transaktion weiterleiten und auf das Ledger warten: `SUBMITTED`, mit der guid |

## USDC von Stellar (die USDC-Brücke, Circle CCTP)

`/v1/cctp` sendet USDC von Stellar als **natives USDC** an Ethereum, Arbitrum, Avalanche,
Base, Monad, Optimism, Polygon und Solana, über Circles Cross-Chain Transfer Protocol
(CCTP V2) und dessen Forwarding Service: Das USDC wird auf Stellar verbrannt, Circle
attestiert die Verbrennung, und Circles Relayer mintet am Ziel und zieht seine Gebühr vom
Geminteten ab, sodass dort nichts signiert oder bezahlt wird. Der Inhaber signiert eine
einzige Soroban-Transaktion: Creit Techs unveränderlicher Router
(`CBZV3HBP672BV7FF3ZILVT4CNPW3N5V2WTJ2LAGOAYW5R7L2D5SLUDFZ`) führt `exec` mit dem
`USDC.transfer` der Plan-Kommission aus, einem `approve` genau des verbrannten Betrags an
den TokenMessengerMinter (`CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL`) und
`deposit_for_burn_with_hook`. Die Autorisierung, die die Simulation aufzeichnet, muss
genau dieser Baum sein, sonst wird nichts ausgegeben. Es gibt nichts bei Circle zu
registrieren und keinen Schlüssel: Die Attestierungs-API (Iris, `CCTP_IRIS_API_URL`) ist
öffentlich.

```
routes → quote → create (unsigned XDR + submitToken) → the holder signs
       → POST /transfers/submit → GET /transfers/{hash}: attesting → forwarding → complete
```

**Nur Mainnet**, wie USDT0: Ein `dev`-Schlüssel liest die Routen als `available: false`
und erhält überall sonst `400 network_unsupported`. **Gebühren:** die Plan-Kommission in
USDC (wie bei Swaps, an `STELLAR_SWAP_FEE_WALLET`, das USDC vertrauen muss), Circles
`maxFee` vom verbrannten Betrag (seine Weiterleitungsgebühr plus die Protokollgebühr;
Circle darf sie ganz berechnen, also ist `amountReceived` der schlechteste Fall) und die
Stellar-Netzwerkgebühr in XLM. Stellars USDC hat 7 Dezimalstellen und CCTP trägt 6, also
bleibt eine 7. Stelle als `dust` im Konto. Ein Solana-Empfänger ist eine Wallet-Adresse:
Das USDC wird auf ihr USDC-Token-Konto gemintet, und wenn es dieses Konto noch nicht gibt,
bittet der Hook den Relayer, es zu eröffnen (`recipientSetup`, das mehr kostet).

**Zustandslos.** Keine Tabelle: Ein Transfer wird über den Hash seiner
Stellar-Transaktion verfolgt, aus Iris und dem Ledger. Das Übermitteln leitet nur eine
Transaktion weiter, die dieser Dienst für denselben Consumer gebaut hat: Das Erstellen
antwortet `submitToken`, ein HMAC aus Consumer und Hash unter einem aus
`APISIX_GATEWAY_SECRET` abgeleiteten Schlüssel, und das Übermitteln lehnt jede andere ab.
Wer dieses Secret rotiert, entwertet die Tokens noch nicht übermittelter Transaktionen.
Iris sperrt eine Adresse ab 35 Anfragen pro Sekunde, daher werden ihre Antworten einige
Sekunden wiederverwendet.

### Routen der USDC-Brücke

| Route | Scope | Zweck |
| --- | --- | --- |
| `GET /v1/cctp/routes` | `swaps:read` | Die Netzwerke, die USDC von Stellar erreicht, mit ihren Domains und Tokens |
| `POST /v1/cctp/quote` | `swaps:read` | Die Kommission, der verbrannte Betrag, Circles Gebührenobergrenze und was im schlechtesten Fall ankommt; speichert nichts |
| `POST /v1/cctp/transfers` | `swaps:write` | Die unsignierte Router-Transaktion und ihr `submitToken`; `maxFee` lehnt eine gestiegene Gebühr ab (`quote_expired`) |
| `POST /v1/cctp/transfers/submit` | `swaps:write` | Die signierte Transaktion mit ihrem `submitToken` weiterleiten und bis zu 30 Sekunden auf das Ledger warten |
| `GET /v1/cctp/transfers/{hash}` | `swaps:read` | Wo ein Transfer steht, laut Circles Attestierungs-API und dem Ledger |

### Verkettete Routen: eine einzige Provision

Eine Route, die Abschnitte verkettet, berechnet die Plan-Provision nur einmal, auf dem Abschnitt, der zuerst läuft: ein Stellar-Swap zu USDC, dann die USDC-Brücke; ein Stellar-Swap zu USDT0, dann die USDT0-Brücke und der Cross-Chain-Swap, den sie bezahlt; oder, von USDT0, das schon auf Stellar liegt, der Cross-Chain-Swap, dann die USDT0-Brücke, die seine Einzahlungsadresse bezahlt. Ein späterer Abschnitt wird mit `routeLeg: true` angefragt (keine Provision, nichts geprüft: ein Angebot bewegt nichts) und mit `routeAfter` angelegt, das den Abschnitt nennt, der bezahlt hat. Er wird dann ohne Provision gebaut, sobald `src/route-legs/` geprüft hat, dass er diesen Abschnitt fortsetzt:

- der Abschnitt gehört dem Aufrufer, liegt auf Mainnet und wird mit dem geteilten öffentlichen Schlüssel mit seinem Record-Token genannt (`routeAfter.recordToken`);
- ein Swap hat das Ledger erreicht, eine Provision berechnet, das Asset gekauft, das der nächste Abschnitt sendet, dem Konto gutgeschrieben, das ihn signiert, und mindestens das geliefert, was er sendet; ein Cross-Chain-Swap wartet noch auf seine Einzahlung, hat eine Provision berechnet, und die USDT0-Brücke bezahlt genau seine Einzahlungsadresse und liefert höchstens, was er annimmt;
- der bezahlende Abschnitt ist höchstens 30 Minuten alt (`ROUTE_LEG_WINDOW_MS`);
- jeder bezahlende Abschnitt wird pro Art von Abschnitt einmal fortgesetzt (`route_leg`): eine Brücke, die vom selben Konto mit derselben Sequenznummer neu gebaut wird, ersetzt ihren Eintrag, weil nur eine der beiden Transaktionen das Ledger erreichen kann.
- nach einem Swap in USDT0 sind die USDT0-Brücke und der Cross-Chain-Swap nur gemeinsam als eine Route befreit: Ist der Cross-Chain-Swap eröffnet, muss die Brücke seine Einzahlungsadresse bezahlen, und ein nach der Brücke eröffneter Cross-Chain-Swap zahlt seine eigene Provision.

Alles andere ist `route_leg_refused` (400, oder 409, wenn ein anderer Abschnitt ihn schon fortgesetzt hat), nie stattdessen eine Belastung: der Aufrufer hat eine einzige Provision angezeigt. Ein Cross-Chain-Swap, der erstattet wird, nachdem die USDT0-Brücke seine Einzahlung bezahlt hat, lässt diese Route ohne Provision.

## Private Zahlungen (vertrauliche Beträge auf Stellar)

Eine **private Zahlung** ist eine Zahlung, deren Betrag on-chain verborgen ist. Sie läuft
über die eigene Instanz, die Cosmos Pay von OpenZeppelins Confidential Token
(`stellar-confidential` 0.8.0) betreibt: Salden sind Pedersen-Commitments, jeder
Transfer trägt einen UltraHonk-Beweis, den das Token on-chain verifiziert, und der
Betrag reist verschlüsselt zum Empfänger und zum Auditor. Cosmos Pay deployt die
Auditor-Registry dieses Tokens, hält also den Auditor-Schlüssel (id 0) jedes Kontos
darauf und liest den Betrag jedes Transfers, der dort ausgeführt wird. Sonst kann das
niemand, der das Ledger beobachtet.

**Warum der Code ZK sagt.** Überall, wo Menschen lesen, heißen sie private Zahlungen. Routen, Variablen, Tabelle und Fehlercodes nennen sie ZK-Zahlungen (`/v1/zk-payments`, `/v1/zk-checkout`, `ZK_PAYMENTS_*`, `zk_payment`, `ZK_PAYMENT_SUCCEEDED`), nach den Zero-Knowledge-Beweisen, die den Betrag privat halten.

**Vorerst nur Testnet.** Das Token kapselt natives XLM. Mainnet bleibt aus, bis ein
Betreiber dort deployt und `ZK_PAYMENTS_MAINNET_*` setzt: Bis dahin antwortet
`GET /v1/zk-payments/config` einem `prod`-Key mit `enabled: false`, und ein Create
antwortet mit `400 network_unsupported`.

**Provision: 0,18 % (18 bps) pro Zahlung**, `ZK_PAYMENT_FEE_BPS` in
`src/zk-payments/zk-payments.constants.ts`, auf jedem Deployment gleich. Bei einer
Zahlung über `amount` gilt `feeAmount = ceil(amount_in_stroops * 1 / 10000)` Stroops,
mindestens einer, und `netAmount = amount - feeAmount`: Der Händler erhält den
Nettobetrag, Cosmos Pay die Gebühr, und der Zahlende zahlt insgesamt `amount`. Ein
Betrag, dessen Nettobetrag null wäre, wird abgelehnt (`400 invalid_amount`).

```
merchant: POST /v1/zk-payments (recipient registered on the token)
payer:    GET  /v1/zk-checkout/{id}
          -> confidential transfer of netAmount to the recipient
          -> confidential transfer of feeAmount to the fee account
          POST /v1/zk-checkout/{id}/confirm { paymentTxHash, feeTxHash }
          -> both read back from the chain and decrypted with the auditor key
          -> SUCCEEDED + ZK_PAYMENT_SUCCEEDED webhook
```

**Zwei Präfixe.** Die Routen des Händlers liegen unter `/v1/zk-payments` und
verlangen einen API-Key; die des Zahlenden liegen unter `/v1/zk-checkout` und
verlangen keinen (`@Public()`, Budget pro Client-Adresse). Die Trennung dient dem
Gateway: APISIX bedient einen schlüssellosen Lesezugriff als Präfix-Route, was nur
funktioniert, wenn nichts unter dem Präfix einen Key braucht. Die Seite des Händlers
für sein vertrauliches Konto (Registrierung, Saldo, Abhebung) hat ebenfalls keine
Session und liest die Contracts, gegen die sie beweist, deshalb aus
`GET /v1/zk-checkout/config?network=testnet` (oder `public`): derselbe Builder und
dieselbe Antwort wie beim authentifizierten `GET /v1/zk-payments/config`. Alles darin
sind öffentliche On-Chain-Daten; das Auditor-Secret verlässt nie den Server.

**Der Empfänger muss zuerst registriert sein.** `POST /v1/zk-payments` liest das
vertrauliche Konto des Empfängers über den Soroban-RPC und lehnt einen Empfänger ohne
Konto auf dem Token ab, ebenso einen, der unter einem anderen Auditor registriert ist
(`400 recipient_not_registered`): Ein Transfer an ihn würde on-chain scheitern,
nachdem der Zahlende einen Beweis aufgewendet hat.

**Was Confirm prüft, in dieser Reihenfolge.** `POST /v1/zk-checkout/{id}/confirm`
liest beide Transaktionen über den Soroban-RPC zurück und wickelt die Zahlung nur ab,
wenn:

1. keiner der beiden Hashes eine andere private Zahlung abgewickelt hat, gleich welchen
   Händlers (in der Datenbank geprüft, bevor die Chain überhaupt gefragt wird;
   `409 transaction_already_settled`);
2. beide Transaktionen existieren (`transaction_not_found`) und erfolgreich waren
   (`transaction_rejected`);
3. jede ein einzelner `confidential_transfer`-Aufruf auf dem Token der Zahlung ist,
   mit genau einem `transfer`-Event;
4. beide abgeschlossen wurden, während die Zahlung offen war: nicht vor ihrer
   Erstellung (abzüglich einer Minute Uhrenabweichung) und nicht nach `expiresAt`
   (`expired`);
5. beide vom selben Konto stammen (`payer_mismatch`);
6. der Zahlungstransfer an den Empfänger geht und der Gebührentransfer an das
   Gebührenkonto;
7. jeder sich mit dem Auditor-Schlüssel zu genau `netAmount` bzw. `feeAmount`
   entschlüsselt, auf beiden Auditor-Kanälen, und die entschlüsselte Öffnung zum
   Transfer-Commitment (`C_transfer`) passt, das der Aufruf trug.

Schritte 3, 6 und 7 antworten mit `payment_transfer_mismatch` oder
`fee_transfer_mismatch`, je nach betroffenem Bein. Eine Ablehnung lässt die Zahlung
auf `PENDING`; ein Confirm mit den Hashes, mit denen eine Zahlung bereits abgewickelt
wurde, liefert diese Zahlung erneut.

**Mit Händlergebühr** (`merchantFee` beim Erstellen; siehe **Händlergebühr**) macht der
Zahlende einen dritten Transfer, `merchantFee.amount` an `merchantFee.wallet`, und
Confirm nimmt dessen Hash als `merchantFeeTxHash`: Pflicht für eine solche Zahlung,
abgelehnt für jede andere. Er durchläuft jeden Schritt neben den anderen beiden, in
derselben Reihenfolge; eine Abweichung antwortet mit `merchant_fee_transfer_mismatch`.

**Confirm ist kein Betrags-Orakel.** Es ist öffentlich und entschlüsselt, was es
bekommt, daher verrät es nie, zu welchem Betrag etwas entschlüsselt wurde, und es
vergleicht Beträge zuletzt: Eine Zahlung, die erst nach dem Abschluss eines Transfers
erstellt wurde, lehnt diesen Transfer am Zeitfenster ab, und ein Gebührentransfer vom
eigenen Konto kann nicht für den Zahlungstransfer eines anderen bürgen. Behalte diese
Reihenfolge bei, wenn du Confirm änderst.

**Status.** `PENDING` bis zur Bestätigung, dann `SUCCEEDED`. Nichts speichert
`EXPIRED`: Eine `PENDING`-Zahlung nach `expiresAt` liest sich als `EXPIRED`, in jeder
Antwort und im Listenfilter, und kann noch bestätigt werden, denn Transfers, die vor
`expiresAt` abgeschlossen wurden, haben sie bezahlt. `expiresInMinutes` ist
standardmäßig 60 und höchstens sieben Tage.

**Bestätige zeitnah.** Der Soroban-RPC hält Transaktionen nur für ein begrenztes
Fenster vor (etwa sieben Tage beim Testnet-RPC von SDF); danach antwortet Confirm mit
`transaction_not_found`. Ein Checkout bestätigt direkt nach den Transfers.

**Limits.** Create: 30 pro Minute pro Consumer und Client-Adresse. Die schlüssellosen
Lesezugriffe (`/config` und `/{id}` teilen sich ein Budget): 60 pro Minute pro
Client-Adresse. Confirm: 20 pro Minute pro Client-Adresse. Jeder antwortet mit
`429 rate_limited` und `Retry-After`.

**Deploy:** Liefere `/v1/zk-checkout/*` über die schlüssellose APISIX-Route aus (ohne
`key-auth`), wie `/v1/payment-links/*`. Dieser Dienst sendet dort keine CORS-Header;
das CORS-Plugin der Route fügt sie hinzu.

### Das Testnet-Token deployen

```bash
npm run zk:deploy-testnet -- --env-file .env --secrets-file .zk-secrets/testnet.json
npm run zk:e2e-testnet
```

`scripts/zk/deploy-testnet.ts` braucht keinen Rust-Build und kein echtes Geld: Mit
einem über Friendbot finanzierten Wegwerf-Deployer liest es die Wasm-Hashes der
Auditor-Registry und des Vanilla-Tokens der Confidential-Token-Demo aus deren
Instanzen auf Testnet, deployt eine neue Auditor-Registry (Admin und Manager: der
Deployer) mit dem Schlüssel von Cosmos Pay `K_aud = k·H` unter id 0, deployt ein
neues Vanilla-Token über natives XLM mit dem Verifier der Demo (dessen
v0.8.0-Verifikationsschlüssel sind registriert, und das Verifizieren ist öffentlich),
prüft die `addr_f`-Parität und registriert das Gebührenkonto auf dem Token mit einem
in Node erzeugten Registrierungsbeweis. Mit `--env-file` schreibt es den Satz
`ZK_PAYMENTS_TESTNET_*` in diese Datei, und mit `--secrets-file` die Schlüssel des
Betreibers (den Registry-Admin sowie das Secret und den vertraulichen Spending-Skalar
des Gebührenkontos, mit denen die eingenommenen Gebühren abgehoben werden) in jene;
ohne sie gibt es beides aus. Der Server braucht keinen der Schlüssel des Betreibers.
Erneut ausgeführt, verifiziert es den konfigurierten Satz on-chain, statt neu zu
deployen; `--redeploy` deployt einen frischen Satz, wodurch jede Zahlung auf dem alten
Token verwaist.

`scripts/zk/e2e-testnet.ts` ist die Prüfung auf der echten Chain. Mit
Friendbot-Konten registriert es einen Händler und einen Zahlenden, erstellt Zahlungen
über den eigenen Service des Moduls, zahlt ein, führt den Merge aus, macht beide
Transfers und bestätigt über das eigene Confirm des Moduls: Ein falscher Betrag wird
abgelehnt, der richtige wickelt die Zahlung ab, und die Hashes lassen sich nicht
wiederverwenden. Danach bezahlt es eine mit Händlergebühr: Der dritte Transfer geht an
ein drittes registriertes Konto, und Confirm wickelt sie nur mit allen drei Hashes ab.

**Testnet wird zurückgesetzt**, alle paar Monate, und seine Contracts mit ihm: Führe
das Deployment nach einem Reset erneut aus. Der wiederverwendete Verifier ist der der
Demo; ist dieser weg, schlägt das Deployment fehl, bis ein Verifier mit den
v0.8.0-Schlüsseln existiert und das Skript ihn nennt.

### Routen für private Zahlungen

| Route | Scope | Zweck |
| --- | --- | --- |
| `GET /v1/zk-payments/config` | `payments:read` | Das Netzwerk des Keys: Token, Registries, Auditor-ID, Provision, Gebührenkonto |
| `POST /v1/zk-payments` | `payments:write` | Eine Zahlung an einen registrierten Händler erstellen; unterstützt `Idempotency-Key` |
| `GET /v1/zk-payments` | `payments:read` | Die privaten Zahlungen des Consumers, gefiltert nach dem Status, wie er sich jetzt liest |
| `GET /v1/zk-payments/{id}` | `payments:read` | Eine Zahlung, wie ihr Eigentümer sie sieht |
| `GET /v1/zk-checkout/config` | keiner, `@Public()` | Dieselbe Konfiguration für `?network=testnet` oder `public`, für eine Seite ohne Key |
| `GET /v1/zk-checkout/{id}` | keiner, `@Public()` | Eine Zahlung, wie ihr Zahlender sie sieht: was zu transferieren ist, an wen, auf welchen Contracts |
| `POST /v1/zk-checkout/{id}/confirm` | keiner, `@Public()` | Sie mit den beiden Transfers (drei mit Händlergebühr) abwickeln, on-chain verifiziert |

## Aliase — beanspruchbare Zahlungs-Handles

Ein Alias ermöglicht es einem Zahler, `emanuel250` statt `GA5ZSE…` einzugeben. Zahler
vertrauen diesem Namen unmittelbar, bevor sie Geld senden, daher sind die folgenden
Regeln streng: Ein Fehler bedeutet eine Zahlung an das falsche Konto.

### Beansprucht durch den Nachweis der Kontrolle über einen Schlüssel, nicht auf Zuruf

```
wallet ──1. POST /v1/aliases/challenges {name, address, network} ──▶ nonce + the EXACT message to sign
wallet ──2. signs SHA-256(domain ‖ 0x00 ‖ uint32be(length) ‖ message) with that address's key
wallet ──3. POST /v1/aliases {name, email, nonce, signature} ────────▶ alias bound to the calling consumer
```

- **Signieren Sie genau die Nachricht, die der Dienst liefert.** Bauen Sie sie nicht
  auf dem Client nach.
- **Die Signatur deckt einen Digest mit Domain-Tag ab, nie eine Transaktion.** Nichts,
  was in diesem Ablauf signiert wird, kann an das Netzwerk übermittelt werden, und die
  Domain (`Cosmos Pay alias claim v1`) gibt es nur für diese Funktion, sodass eine
  Signatur, die eine andere Dapp eingeholt hat, nicht als Claim verwendet werden kann.
- **Der Zweck steckt in den signierten Bytes** (`CLAIM`, `ADD_ADDRESS`, `RECOVER`),
  sodass eine Signatur, die zum Hinzufügen einer Adresse eingeholt wurde, nicht erneut
  verwendet werden kann, um eine Wiederherstellung abzuschließen.
- **Die Adresse stammt aus der Challenge, nicht aus dem Claim-Body.** Der Claim hat
  kein Adressfeld, sodass niemand für eine Adresse signieren und eine andere
  registrieren kann.
- **Challenges sind einmalig verwendbar und fünf Minuten gültig.** Die Signatur wird
  geprüft, *bevor* die Challenge verbraucht wird, sodass eine ungültige Signatur nicht
  die Nonce eines anderen verbrauchen kann, und das Verbrauchen ist ein Compare-and-Swap.
- **Ein Wettlauf wird durch den eindeutigen Index auf `alias.name` entschieden**, nicht
  durch eine Vorabprüfung; der Verlierer erhält `409 alias_taken`.

### Was ein Handle sein darf

Kleinbuchstaben `a-z`, `0-9` und `_` (nie am Anfang oder Ende), 3–32 Zeichen, vor der
Eindeutigkeitsprüfung in Kleinbuchstaben umgewandelt. Kein Unicode: Die Menge der
Homoglyphen ist unbegrenzt, und keine Normalisierung macht ein kyrillisches `а` sicher
genug, um es neben einem Betrag darzustellen. Ebenfalls abgewiesen: reservierte Wörter
(`admin`, `support`, `cosmospay`, `stellar`, …) und alles, was wie ein Stellar-Konto
aussieht (`g` oder `m` gefolgt von 20 oder mehr Base32-Zeichen). Die Regel steht in
`src/aliases/alias-name.ts`.

### Viele Adressen, ein Name

Ein Alias verweist auf bis zu 20 Adressen über Netzwerke hinweg — ein Telefon, ein
Desktop, eine Cold Wallet, Testnet — mit genau einer primären Adresse pro Netzwerk,
erzwungen durch einen partiellen eindeutigen Index. Das Hinzufügen einer Adresse
erfordert **zwei** Nachweise: Der Aufrufer besitzt den Alias, und die neue Adresse
signiert ihre eigene `ADD_ADDRESS`-Challenge. Die letzte verbleibende Adresse kann nicht
entfernt werden (geben Sie stattdessen den Alias frei), und ein Consumer darf höchstens
25 Aliase halten.

Ein `SUSPENDED`-Alias (eine Sperre durch einen Operator) löst zu nichts auf.

### Die Wiederherstellung läuft über E-Mail, versendet von diesem Dienst

Ein Anspruch hinterlegt eine Wiederherstellungs-E-Mail, damit der Verlust eines
Schlüssels nicht den Verlust des Namens bedeutet. Die Wiederherstellung läuft so ab:

1. Die Wallet (jeder Key mit `payments:write`, auch der gemeinsame öffentliche Key)
   ruft `POST /v1/aliases/:name/recovery {email}` auf. Die Antwort ist immer
   `{ accepted: true }`, ob Handle und Postfach übereinstimmen oder nicht; bei
   Übereinstimmung **sendet dieser Dienst** ein Einmal-Token (30 Minuten, nur als
   SHA-256 gespeichert) per E-Mail an das hinterlegte Postfach. Das Token erscheint
   nie in einer Antwort.
2. Der Nutzer holt sich eine `RECOVER`-Challenge für den neuen Schlüssel und ruft
   `POST /v1/aliases/:name/recovery/complete {token, address, network, nonce, signature}`
   mit seinem eigenen API-Key auf. Beide Nachweise sind nötig: Das Token belegt das
   Postfach, die Signatur den Schlüssel.
3. Der Besitz geht an den aufrufenden Consumer über und **alle bisherigen Adressen
   werden entfernt**, sodass wer die alten Schlüssel hält, keine Zahlungen mehr erhält.

Der Start einer Wiederherstellung steht jedem offen, weil das Token nur das Postfach
erreicht: Ein Fremder kann höchstens bewirken, dass der Besitzer eine E-Mail erhält.
Das ist doppelt begrenzt — 5 Starts pro 10 Minuten und Adresse (`429 rate_limited`)
und höchstens eine E-Mail pro Alias und Minute, egal wer fragt (eine Wiederholung
innerhalb dieser Minute antwortet gleich und sendet nichts). Ein Deployment ohne
E-Mail-Absender antwortet `503 misconfigured`. Ein gesperrter Alias kann nicht
wiederhergestellt werden.

Ein Wiederherstellungs-Token kann **fünf**-mal vorgelegt werden. Eine Vorlage,
deren Challenge oder Signatur fehlschlägt, verbraucht trotzdem einen Versuch,
und die sechste wird abgewiesen; der Inhaber kann eine neue Wiederherstellung
starten. Ein Token, das zu keiner laufenden Wiederherstellung dieses Alias
passt, erhält denselben `400 alias_recovery_invalid` und ändert nichts, sodass
niemand die Wiederherstellung eines Inhabers durch das Senden von Datenmüll
verbrauchen kann. `POST /v1/aliases/:name/recovery/complete` erlaubt 10 Aufrufe
und `POST /v1/aliases/challenges` 30 Aufrufe pro 10 Minuten, pro Consumer und
Client-Adresse (`429 rate_limited`).

Abgelaufene Challenges und Wiederherstellungen werden einen Tag nach ihrem Ablauf von
`AliasChallengeSweeperService` gelöscht (stündlich, ein Replikat pro Tick).

### Adressen auf Solana und Monad

Ein Alias kann neben Stellar- auch auf Solana- und Monad-Konten zeigen.
`POST /v1/aliases/challenges`, `POST /v1/aliases/{name}/addresses` und
`POST /v1/aliases/{name}/recovery/complete` nehmen ein optionales `chain` an; die
Challenge-Nachricht trägt dann eine Zeile `chain:`, die die Signatur an diese Chain
bindet. Stellar signiert weiterhin den gerahmten Digest; Solana signiert den
Challenge-Text mit ed25519, Monad mit EIP-191 `personal_sign`. Die Standardadresse
gilt je Chain und Netzwerk, also stuft eine hinzugefügte Solana-Adresse nie eine
Stellar-Adresse herab. `GET /v1/aliases/resolve/{name}` löst auf Stellar auf, sofern
`?chain=` keine andere Chain nennt — eine Wallet, die nach keiner fragt, bekommt nie
eine Adresse, die sie nicht bezahlen kann —, und
`GET /v1/aliases/by-address/{address}` liest die Chain an der Form der Adresse ab.
Eine Monad-Adresse wird in ihrer EIP-55-Schreibweise gespeichert und verglichen.

Arc-Adressen funktionieren wie Monad-Adressen (`chain: arc`, EIP-191, EIP-55). Eine Adresse allein unterscheidet Arc nicht von Monad, daher liest `by-address` ohne `?chain=` eine `0x`-Adresse als Monad: übergeben Sie `?chain=arc`, um sie auf Arc nachzuschlagen.

### Routen

| Methode | Pfad | Scope | Beschreibung |
| ------- | ---- | ----- | ------------ |
| GET | `/v1/aliases/resolve/:name` | `payments:read` · öffentlicher Key | Die Adressen, auf die ein Alias auflöst (`?network=` filtert) |
| GET | `/v1/aliases/availability/:name` | `payments:read` · öffentlicher Key | Ob ein Handle beanspruchbar ist, und falls nicht, warum |
| GET | `/v1/aliases/by-address/:address` | `payments:read` · öffentlicher Key | Die Aliase, die auf eine Adresse verweisen |
| POST | `/v1/aliases/challenges` | `payments:write` | Eine Nonce und die exakte zu signierende Nachricht |
| POST | `/v1/aliases` | `payments:write` | Einen Alias mit einer Signatur beanspruchen |
| GET | `/v1/aliases` | `payments:read` | Die Aliase des Aufrufers |
| POST | `/v1/aliases/:name/addresses` | `payments:write` | Eine Adresse hinzufügen, signiert von dieser Adresse |
| DELETE | `/v1/aliases/:name/addresses/:addressId` | `payments:write` | Eine Adresse entfernen |
| DELETE | `/v1/aliases/:name` | `payments:write` | Den Alias freigeben |
| POST | `/v1/aliases/:name/recovery` | `payments:write` | Eine Wiederherstellung starten → das Token wird dem Besitzer per E-Mail gesendet |
| POST | `/v1/aliases/:name/recovery/complete` | `payments:write` | Eine Wiederherstellung mit dem Token und der Signatur des neuen Schlüssels abschließen |

## BlindPay — Onramp / Offramp / KYC (Fiat ⇄ Stablecoin)

> **Ein natives Plugin.** Alles in diesem Abschnitt ist das Plugin `blindpay`
> (`src/native-plugins/blindpay/`), das nur ausgeliefert wird, wenn
> `PLUGINS_ENABLED` `blindpay` aufführt — siehe *Native Plugins: BlindPay und
> DeFindex*. BlindPay wickelt auf Stellar, Solana, EVM-Chains (Ethereum, Base,
> Arbitrum, Polygon) und Tron ab; **Monad ist kein BlindPay-Netzwerk**, dort gibt es
> also keine Fiat-On-/Off-Ramp.

Zusätzlich zu On-Chain-Payment-Intents integriert der Dienst
[BlindPay](https://www.blindpay.com/docs), um Geld zwischen **Fiat und Stablecoins** zu
bewegen: Einzahlung (**Onramp / Payin**), Auszahlung (**Offramp / Payout**) und das für
beides verpflichtende **KYC** (BlindPay-*Receiver*). Wir betreiben **eine
BlindPay-Plattforminstanz pro API-Key-Umgebung** — Produktion für `prod`-Keys
(`BLINDPAY_API_KEY` + `BLINDPAY_INSTANCE_ID`), Entwicklung für `dev`-Keys (die
`_DEV`-Variablen); jeder Receiver, jede Wallet, jedes Bankkonto, jeder Payin und jeder Payout
wird in unserer Postgres-Datenbank gespiegelt und ist **dem aufrufenden
APISIX-Consumer zugeordnet**, sodass jeder Integrator nur seine eigenen Datensätze
sieht. Der Dienst **hält nie Blockchain-Schlüssel** — der Offramp liefert das zu
signierende Artefakt (EVM-`approve`-Contract / Stellar-XDR) und nimmt die signierte
Transaktion wieder entgegen, genau wie bei Payment Intents.

Zustandsänderungen werden über die **Svix-Webhooks** von BlindPay synchronisiert (über
den rohen Body verifiziert) und als neue Event-Typen (`RECEIVER_UPDATED`, `PAYIN_*`,
`PAYOUT_*`) über den bestehenden Dispatcher an die eigenen Webhook-Endpunkte des
Integrators **weitergegeben**.

**Ein Payin oder Payout wird gespeichert, bevor BlindPay ihn anlegen soll.**
`POST /v1/onramp/payins` und `POST /v1/offramp/payouts` schreiben zuerst eine Zeile
in `pending_provider` mit dem Quote und seinem Ausführungsschlüssel, rufen dann
BlindPay mit diesem Schlüssel als `Idempotency-Key` auf und tragen danach die
Provider-ID ein. Ein Timeout oder ein fehlgeschlagener Schreibvorgang nach dem Aufruf
hinterlässt also eine Zeile statt einer Zahlung, von der hier niemand weiß: Derselbe
Create-Aufruf mit demselben Quote verwendet die Zeile wieder und wiederholt den
Schlüssel, und der Webhook von BlindPay füllt die Zeile über `quote_id`. Lesezugriffe
des Tenants lassen solche Zeilen aus, bis sie eine Provider-ID haben. Eine Zeile, die
nach einer Stunde noch keine ID hat, wird zu `provider_unconfirmed` und für einen
Operator geloggt — nichts sendet den Create-Aufruf erneut, denn der Aufrufer hat
inzwischen vielleicht über einen anderen Quote bezahlt. Eine Ablehnung durch
BlindPay (jeder 4xx außer 408 und 409) entfernt die Zeile.

**Ein Webhook ohne passende Zeile wird nicht verworfen.** Ein Payin- oder
Payout-Event wird über den Quote zugeordnet, den es ausgeführt hat — dem Consumer,
der ihn erzeugt hat —, und der Spiegel wird dort angelegt oder repariert. Ein Event,
das sich auch so nicht zuordnen lässt, wird bestätigt, bleibt aber offen, und der
BlindPay-Reconciler (aktiv mit `OBSERVER_ENABLED`, einmal pro Minute, auf jeweils
einer Replika) liest es sieben Tage lang erneut von BlindPay und loggt bei jedem
Fehlschlag seine `svix-id`, damit die Zustellung im Svix-Dashboard erneut ausgelöst
werden kann. Derselbe Reconciler liest offene Payins und Payouts, deren Webhooks
ausbleiben, erneut und repariert ihren Status. `PAYIN_COMPLETED` und
`PAYOUT_COMPLETED` gehen pro Payin bzw. Payout genau einmal hinaus, gleich welcher
Weg den Abschluss zuerst sieht — der Webhook, eine erneute Sendung unter einer neuen
`svix-id` oder der Reconciler.

| Methode | Pfad                                                  | Scope          | Beschreibung |
| ------- | ----------------------------------------------------- | -------------- | ------------ |
| POST   | `/v1/kyc/receivers`                                   | `kyc:write`    | Einen Receiver anlegen (KYC/KYB starten) |
| GET    | `/v1/kyc/receivers` · `/:id`                          | `kyc:read`     | Auflisten / abrufen (Abrufen aktualisiert den KYC-Status) |
| PATCH  | `/v1/kyc/receivers/:id`                               | `kyc:write`    | Einen Receiver aktualisieren (sobald er bei BlindPay existiert, brauchen Identitätsfelder einen erhöhten Key) |
| DELETE | `/v1/kyc/receivers/:id`                               | `kyc:write`    | Einen Receiver löschen |
| POST   | `/v1/kyc/upload`                                      | `kyc:write`    | Ein KYC-Dokument hochladen → `file_url` |
| GET    | `/v1/kyc/rails` · `/v1/kyc/bank-details?rail=`        | `kyc:read`     | Rail-Katalog / Pflichtfelder |
| POST   | `/v1/kyc/receivers/:id/wallets`                       | `kyc:write`    | Eine Blockchain-Wallet registrieren |
| GET    | `/v1/kyc/receivers/:id/wallets/sign-message`          | `kyc:read`     | Zu signierende Nachricht (sicherer EOA-Ablauf) |
| POST   | `/v1/kyc/receivers/:id/bank-accounts`                 | `kyc:write`    | Ein Fiat-Bankkonto hinzufügen (beliebige Rail) |
| POST   | `/v1/onramp/quotes`                                   | `onramp:write` | Einen Payin bepreisen (läuft nach ~5 min ab) |
| POST   | `/v1/onramp/payins`                                   | `onramp:write` | Einen Payin anlegen → Einzahlungsanweisungen |
| GET    | `/v1/onramp/payins` · `/:id`                          | `onramp:read`  | Auflisten / abrufen (Abrufen aktualisiert den Status) |
| POST   | `/v1/onramp/trustline`                                | `onramp:write` | Ein unsigniertes Stellar-Trustline-XDR bauen |
| POST   | `/v1/onramp/receivers/:id/virtual-accounts`           | `onramp:write` | Ein virtuelles Konto anlegen |
| POST   | `/v1/offramp/quotes`                                  | `offramp:write`| Einen Payout bepreisen (EVM → `approve`-Contract) |
| POST   | `/v1/offramp/payouts/authorize`                       | `offramp:write`| Die unsignierte Stellar/Solana-Payout-Transaktion bauen |
| POST   | `/v1/offramp/payouts`                                 | `offramp:write`| Einen Payout aus einem Quote anlegen |
| GET    | `/v1/offramp/payouts` · `/:id`                        | `offramp:read` | Auflisten / abrufen (Abrufen aktualisiert den Status) |
| POST   | `/v1/offramp/payouts/:id/documents`                   | `offramp:write`| Ein Compliance-Dokument anhängen |
| POST   | `/v1/blindpay/webhooks`                               | _öffentlich_   | Eingehender BlindPay-(Svix-)Webhook |

Beträge sind **Ganzzahlen in kleinsten Währungseinheiten** (z. B. `$123.45` →
`12345`). Konfigurieren Sie den Webhook im BlindPay-Dashboard auf
`<gateway>/v1/blindpay/webhooks` und setzen Sie `BLINDPAY_WEBHOOK_SECRET` auf das
Signatur-Secret dieses Endpunkts — den vollständigen `whsec_…`-Wert. Der Start
schlägt fehl, wenn dessen Schlüssel zu weniger als 24 Byte dekodiert, und der
Verifier weist einen solchen Schlüssel ohnehin ab: Ungültiges Base64 dekodiert zu
einem leeren Schlüssel, mit dem jeder signieren kann. Lassen Sie die
`BLINDPAY_*`-Variablen leer, um die
Funktion zu deaktivieren: Diese Routen liefern dann `503` `misconfigured`, ebenso der
eingehende Webhook, solange `BLINDPAY_WEBHOOK_SECRET` nicht gesetzt ist. Siehe
`.env.example`.

**Ein `dev`-Key erreicht nie die Produktionsinstanz.** Die Umgebung des Keys wählt die
BlindPay-Instanz so, wie sie das Stellar-Netzwerk wählt, und jede gespiegelte Zeile
hält fest, von welcher Instanz sie stammt; die `dev`- und `prod`-Keys eines Tenants —
ein einziger Consumer — sehen also getrennte Receiver, Wallets, Bankkonten, Quotes,
Payins und Payouts. Ohne konfigurierte Entwicklungsinstanz antworten die
BlindPay-Routen `dev`-Keys mit `503` `misconfigured`. Richten Sie die
Dashboard-Webhooks beider Instanzen auf dasselbe `<gateway>/v1/blindpay/webhooks` und
setzen Sie `BLINDPAY_WEBHOOK_SECRET_DEV` für die Entwicklungsinstanz: Das Secret, gegen
das eine Zustellung verifiziert wird, bestimmt, welche Instanz sie gesendet hat.

**Identität wird geprüft, bevor sie BlindPay erreicht — auch bei Änderungen.** Bis ein
Receiver aktiviert ist, schickt ein `PATCH`, das KYC-Daten berührt, ihn zurück nach
`pending_review`. Sobald er bei BlindPay existiert, darf ein Tenant-Key nur
`external_id` und `image_url` ändern; jedes andere Feld ist `403`
`kyc_review_required`, es sei denn, der Key ist erhöht (`X-Consumer-Role: admin`), weil
dieses `PUT` die Identität direkt beim Anbieter überschreibt.

**Eine Genehmigung ist an das geprüfte Dossier gebunden.** Ein Receiver-Read liefert
`dossierVersion` mit, das jede Änderung an den eingereichten KYC-Daten zählt. Schicken
Sie den Wert beim Genehmigen als `expected_version` zurück, dann ergibt ein seit dem
Lesen geändertes Dossier `409 kyc_state_invalid` statt der Genehmigung von Daten, die
niemand gesehen hat — eine Änderung belässt den Status auf `pending_review`, die
Genehmigung allein konnte es also nicht merken. Was abgezeichnet wurde, steht in
`reviewedVersion`, und `POST /v1/kyc/receivers/:id/enable` weigert sich, den Receiver
bei BlindPay anzulegen, solange die beiden auseinanderlaufen.

**Die Fiat-Routen haben Budgets.** Jeder Schreibvorgang, den der Anbieter behält, ist
pro Consumer und Client-Adresse begrenzt, und jede BlindPay-gestützte Route zählt
zusätzlich gegen eine Obergrenze pro Consumer von **60 Anbieteranfragen pro Minute**:
Eine Instanz bedient alle Tenants eines Keys, ein Tenant in einer Angebotsschleife
lässt also die Payins der anderen scheitern. Über Budget ist `429 rate_limited` mit
`Retry-After`.

| Route | Budget (pro Consumer + Client-Adresse) |
| ----- | -------------------------------------- |
| `POST /v1/kyc/upload` | 20 pro 10 Min. |
| `POST /v1/kyc/terms-of-service` | 10 pro 10 Min. |
| `POST /v1/onramp/quotes` · `POST /v1/offramp/quotes` | je 30 pro Minute, getrennte Buckets |
| `POST /v1/onramp/payins` | 10 pro Minute |
| `POST /v1/offramp/payouts/authorize` · `POST /v1/offramp/payouts` | 10 pro Minute, gemeinsam |
| `POST /v1/offramp/payouts/:id/documents` | 20 pro 10 Min. |
| `POST /v1/onramp/trustline` | 20 pro Minute |

### KYC-Redirect-URLs werden pro Consumer per Allowlist freigegeben

Der Ablauf für die Nutzungsbedingungen schickt den Benutzer zu BlindPay und zurück an
eine `redirect_url`, die der Integrator angibt. Um einen Open Redirect zu verhindern,
durchläuft jede `redirect_url` zwei Prüfungen:

| Ebene | Regel | Wo |
| ----- | ----- | -- |
| Form | eine absolute `https`-URL ohne eingebettete Zugangsdaten (`user:pass@`), ohne Fragment (`#…`) und ohne Backslash, Leerzeichen oder Steuerzeichen | `@IsRedirectUrl()` auf jedem DTO, das eine trägt, und erneut in der Service-Schicht |
| Host | auf der Allowlist **des aufrufenden Consumers** — der exakte Host oder eine Subdomain an einer Label-Grenze (`app.acme.com` passt zu `acme.com`; `evilacme.com` nicht) | `KYC_REDIRECT_URL_WHITELIST`, durchgesetzt in der Service-Schicht |

```
KYC_REDIRECT_URL_WHITELIST={"cosmos_acme":["acme.com","app.acme.com"]}
```

Die Formregeln sind das, was die Host-Prüfung wert ist. Ein Backslash wird von einem
WHATWG-Parser innerhalb der Authority als `/` gelesen und von anderen als Teil der
Userinfo, `https://app.acme.com\@evil.test` hat also zwei ehrliche Lesarten — und
dieser Dienst ist nicht der letzte Leser: Der Wert geht an BlindPay, kommt auf einer
gehosteten Seite zurück und landet in einem Browser. Leerzeichen und Steuerzeichen sind
dieselbe Klasse, ein Fragment verschluckt das `?tos_id=`, das der Anbieter anhängt, und
Zugangsdaten schieben den Host auf die andere Seite des `@`.

Die Prüfung arbeitet **fail-closed**: Ein Consumer ohne Eintrag kann überhaupt keinen
Redirect verwenden, und ein Host mit abschließendem Punkt oder in IDN-Form wird
abgewiesen statt normalisiert. Jede Route, die eine `redirect_url` entgegennimmt, prüft
sie, auch die Admin-Genehmigung, die die Liste des Consumers verwendet, dem der Receiver
gehört. Ein abgewiesenes Schema oder ein abgewiesener Host ergibt `400`.

## Geschützte Zahlungen (Trustless Work)

> **Ein natives Plugin.** Alles in diesem Abschnitt ist das Plugin `trustless-work`
> (`src/native-plugins/trustless-work/`), das nur ausgeliefert wird, wenn
> `PLUGINS_ENABLED` `trustless-work` aufführt. Nur Stellar, nur USDC (der Emittent,
> für den das Asset-Register im Netzwerk des Keys bürgt). Trustless Work nennt seinen
> Contract einen Escrow; dieser Dienst, seine Routen und seine Webhooks nennen ihn
> eine geschützte Zahlung.

Eine geschützte Zahlung hält das Geld des Käufers zurück, bis die Bestellung
geliefert ist. Der Händler erstellt sie (`POST /v1/protected-payments`) und schickt
dem Käufer ihre `checkoutUrl`, den gehosteten Checkout unter
`<payments origin>/protected/<id>`. Wenn der Käufer sie zum ersten Mal finanziert,
deployt dieser Dienst einen V1-Single-Release-Contract von
[Trustless Work](https://www.trustlesswork.com) auf Stellar, signiert und bezahlt
vom Plattformschlüssel von Cosmos Pay, und übergibt dem Käufer die USDC-Einzahlung
zum Signieren. Ab dann bewegt sich das Geld nur noch on-chain: Der Händler markiert
die Bestellung mit Sendungsnachweis als versendet, der Approver bestätigt die
Lieferung, der Release Signer gibt die Mittel an den Händler frei, und jede der
beiden Parteien kann stattdessen einen Streitfall eröffnen. Dieser Dienst hält das
Geld nie und signiert nie für eine Partei: Er baut jede Transaktion über die API von
Trustless Work, prüft, dass der Umschlag genau der angefragte Aufruf ist, speichert
ihn und leitet nur eine signierte Kopie eines gespeicherten Umschlags weiter.

### Wie es funktioniert

```
CREATED --fund (the deploy)--> AWAITING_FUNDING --deposit--> FUNDED --ship--> SHIPPED
        --approve--> APPROVED --release--> RELEASED
FUNDED | SHIPPED | APPROVED --dispute--> DISPUTED --resolve--> RESOLVED
CREATED | AWAITING_FUNDING --funding window passes--> EXPIRED
CREATED | AWAITING_FUNDING --merchant cancels--> CANCELLED
```

- **Der Käufer wird beim Deploy gebunden.** Der Händler kann `buyerAddress` beim
  Erstellen angeben (typisch im B2B-Geschäft); andernfalls wird das erste Konto
  gebunden, das einzahlt. Der Deploy erfolgt einmal pro Zahlung und erst, nachdem
  Horizon zeigt, dass der Käufer den Betrag in USDC hält und der Händler eine
  USDC-Trustline hat. Ein anderer Käufer danach ergibt
  `409 protected_payment_buyer_mismatch`.
- **Jeder Umschlag wird geprüft, bevor er gespeichert oder signiert wird**
  (`trustless-work-envelope.ts`): kein Memo, Zeitgrenzen innerhalb von 15 Minuten,
  eine Gebühr innerhalb von `TRUSTLESS_WORK_MAX_FEE_STROOPS`, ein einziger Aufruf
  des eigenen Contracts der Zahlung mit genau den angefragten Argumenten und ein
  einziger Autorisierungseintrag, der des Unterzeichners, ohne etwas darunter (unter
  einer Einzahlung nur der USDC-Transfer vom Käufer in den Contract). Ein Deploy
  muss den Contract mit genau den erwarteten Rollen, dem erwarteten Betrag, der
  erwarteten Gebühr, dem USDC-Contract und einem nicht genehmigten Meilenstein
  initialisieren, und die Contract-ID, in die der Käufer einzahlt, wird aus dem
  Deployer und dem von der Plattform signierten Salt abgeleitet, nie aus der Antwort
  von Trustless Work übernommen. Eine Ablehnung wird geloggt und mit
  `502 provider_error` beantwortet.
- **Ein Submit leitet nur weiter, was hier gebaut wurde**, für diese Zahlung, ihr
  Netzwerk und die eigene Adresse des Aufrufers, bevor es abläuft, und nur einmal:
  Die Antwort wird gespeichert und bei jeder Wiederholung zurückgegeben, wie bei
  DeFindex.
- **Die Chain ist maßgeblich.** Trustless Work hat keine Webhooks, deshalb liest ein
  Sync-Job (aktiv mit `OBSERVER_ENABLED`, alle 30 Sekunden) die offenen Contracts
  über Trustless Work zurück, on-chain geprüft, und setzt jede Zahlung auf den
  Zustand, den ihr Contract zeigt; die Submit-Routen setzen sie optimistisch weiter,
  wenn Trustless Work mit `SUCCESS` antwortet. Jeder Schritt löst sein Webhook-Event
  einmal aus, gleich wer ihn zuerst bemerkt, und `PROTECTED_PAYMENT_RELEASED`,
  `_RESOLVED`, `_EXPIRED` und `_CANCELLED` sind dauerhafte terminale Events.
- **Die Routen des Käufers verlangen keinen API-Key.**
  `/v1/protected-payment-links/{id}` ist `@Public()`, wie `/v1/payment-links/{id}`:
  Die ID (eine UUID) ist die Berechtigung, jede Route hat ein Budget pro
  Client-Adresse, und die Antwort ist die Projektion für den Käufer, nie das Konto
  oder die `reference` des Händlers. Nichts, was die ID allein freischaltet, bewegt
  Geld: Jeder Umschlag, der darüber gebaut wird, ist vom gebundenen Käufer zu
  signieren, der Deploy erfolgt einmal, und ein Streitfall, den die Plattform für
  einen Käufer ohne Rolle eröffnet, verlangt die Signatur des Käufers über
  `disputeChallenge`.

### Freigabemodelle

| `releaseModel` | Genehmigt die Lieferung | Gibt die Mittel frei | Hinweise |
| --- | --- | --- | --- |
| `BUYER_RELEASES` | Käufer | Käufer | Zahlung bei Lieferung: Der Käufer bestätigt den Erhalt und gibt frei (zwei Signaturen in V1) |
| `MERCHANT_RELEASES` | Händler | Händler | Der Händler genehmigt und gibt frei, wenn er versendet. Der Käufer hat keine Rolle im Contract, daher eröffnet der Plattformschlüssel seinen Streitfall, sobald der Käufer `disputeChallenge` signiert |
| `BUYER_APPROVES_MERCHANT_RELEASES` | Käufer | Händler | Der Käufer bestätigt den Erhalt, der Händler kassiert |

In jedem Modell ist der Händler Service Provider und Receiver, die Plattform-Rolle
ist das Plattformkonto von Cosmos Pay, und der Dispute Resolver richtet sich nach der
Fristrichtlinie.

### Fristrichtlinien

Der Händler legt `deliveryWindowHours` fest (1 bis 2160); die Lieferfrist ist der
Zeitpunkt der Finanzierung plus dieses Fenster. Verstreicht sie bei einer Zahlung,
die noch finanziert ist und weder freigegeben noch angefochten noch entschieden
wurde:

| `deadlinePolicy` | Dispute Resolver | Bei Fristablauf |
| --- | --- | --- |
| `MANUAL_REVIEW` | die Ops-Adresse (`TRUSTLESS_WORK_OPS_RESOLVER_*`), deren Schlüssel nie auf diesem Server liegt | `deadlinePassedAt` wird gesetzt und `PROTECTED_PAYMENT_DEADLINE_PASSED` ausgelöst; die Parteien können weiterhin genehmigen, freigeben oder anfechten, und Ops entscheidet einen Streitfall mit `POST /v1/admin/protected-payments/{id}/resolve` und signiert die Entscheidung in einem Wallet |
| `REFUND_BUYER` | der automatische Resolver-Schlüssel (`TRUSTLESS_WORK_RESOLVER_SECRET_*`) | der Fristen-Job eröffnet mit dem Plattformschlüssel einen Streitfall und entscheidet dann mit dem Resolver-Schlüssel den gesamten Saldo zugunsten des Käufers |
| `RELEASE_MERCHANT` | der automatische Resolver-Schlüssel | dasselbe, mit dem gesamten Saldo zugunsten des Händlers |

Der Fristen-Job entscheidet nie einen Streitfall, den eine Partei eröffnet hat: Ops
entscheidet ihn über die Admin-Route (bei einer Zahlung mit automatischer Richtlinie
signiert der Server dann mit dem Resolver-Schlüssel). Eine Entscheidung zahlt immer
nur an den eigenen Käufer und Händler der Zahlung, in der Summe genau den Saldo des
Contracts. Eine automatische Richtlinie wird beim Erstellen abgewiesen
(`503 misconfigured`), wenn das Netzwerk keinen Resolver-Schlüssel hat, und
`MANUAL_REVIEW`, wenn es keine Ops-Adresse hat. Eine Zahlung, die niemand finanziert
hat, läuft nach `fundingWindowHours` ab (Standard 72), und der Händler kann sie
vorher stornieren.

### Schlüssel und ihr Risiko

| Variable (pro Netzwerk, `_TESTNET` / `_MAINNET`) | Was sie ist | Bei einem Leak |
| --- | --- | --- |
| `TRUSTLESS_WORK_API_KEY_*` | Der API-Key von Trustless Work (`x-api-key`); ist er leer, antwortet jede Route für geschützte Zahlungen in diesem Netzwerk mit `503 misconfigured` | Jemand verbraucht das Trustless-Work-Kontingent des Deployments (50 Anfragen pro Minute) |
| `TRUSTLESS_WORK_PLATFORM_SECRET_*` | Das Plattformkonto von Cosmos Pay: signiert jeden Deploy (und bezahlt dessen XLM) sowie die Streitfälle, die die Plattform eröffnet, und erhält die Plattformgebühr | Sein XLM und die Gebühren darauf; zusammen mit dem Resolver-Schlüssel: siehe unten |
| `TRUSTLESS_WORK_RESOLVER_SECRET_*` | Der automatische Resolver der Richtlinien `REFUND_BUYER` und `RELEASE_MERCHANT` | Zusammen mit dem Plattformschlüssel: jede finanzierte Zahlung mit automatischer Richtlinie |
| `TRUSTLESS_WORK_OPS_RESOLVER_*` | Nur eine Adresse: Ops signiert die Entscheidungen bei `MANUAL_REVIEW` in einem Wallet | Nichts auf diesem Server |

- **Ein geleaktes Paar aus Plattform- und Resolver-Schlüssel kann jede finanzierte
  Zahlung mit automatischer Richtlinie leeren:** Die Plattform eröffnet einen
  Streitfall, und der Contract lässt den Resolver an jede beliebige Adresse zahlen.
  Der Code entscheidet immer nur zugunsten des eigenen Käufers und Händlers der
  Zahlung, aber das ist ein Schutz im Code, nicht im Schlüssel. Zahlungen mit
  `MANUAL_REVIEW` sind nicht betroffen: Der Schlüssel ihres Resolvers liegt nicht auf
  dem Server. Bewahren Sie beide Schlüssel in einem Secret Store auf und pinnen Sie
  `TRUSTLESS_WORK_DEPLOYER_CONTRACT_*` und `TRUSTLESS_WORK_CONTRACT_WASM_HASH_*`,
  sobald der erste Testnet-Deploy sie loggt. Im Mainnet sind beide Pins Pflicht:
  Ohne sie startet das Plugin nicht.
- **Die Plattformgebühr sammelt sich auf einem Hot Key.** Der Contract zahlt den
  Anteil von Cosmos Pay bei jeder Freigabe und jeder Entscheidung an das
  Plattformkonto: Übertragen Sie ihn regelmäßig in einen Cold Storage. Dieses Konto
  muss eine USDC-Trustline haben, sonst scheitert jede Freigabe und jede
  Entscheidung.
- Der Start lehnt ein Netzwerk ab, dessen API-Key und Plattformschlüssel nicht
  gemeinsam gesetzt sind, ebenso ein Secret, das sich nicht parsen lässt, und ein
  Konto in zwei der drei Rollen (der Contract lässt einen Dispute Resolver nie einen
  Streitfall eröffnen).

### Gebühren

Eine geschützte Zahlung kostet **1,95 %**: die festen 0,30 % von Trustless Work, fest
in dessen Contract kodiert, plus `TRUSTLESS_WORK_PLATFORM_FEE_BPS` von Cosmos Pay
(Standard 165, also 1,65 %), die der Contract pro Zahlung speichert. Der Contract
zieht beide on-chain ab, jeweils abgerundet, von dem, was er auszahlt: von der
Freigabe an den Händler und von jedem Teil einer Streitfallentscheidung, sodass
**auch eine Rückerstattung beim Käufer abzüglich 1,95 % ankommt**. Rechenbeispiel
für eine Zahlung über 100 USDC:

| Schritt | USDC |
| --- | --- |
| Der Käufer zahlt ein | 100 |
| Gebühr von Trustless Work (0,30 %) | 0,30 |
| Gebühr von Cosmos Pay (1,65 %) | 1,65 |
| Der Händler erhält bei der Freigabe | 98,05 |
| Eine vollständige Rückerstattung kommt beim Käufer an | 98,05 |
| Eine Entscheidung 60 / 40 zahlt dem Käufer / dem Händler | 58,83 / 39,22 |

Das XLM für den Deploy trägt die Plattform; jede Partei zahlt die Netzwerkgebühr der
Transaktionen, die sie signiert. Jede Antwort zeigt die Aufteilung in `fees`
(`trustlessWorkBps`, `platformBps`, `totalBps`, `merchantReceives`).

### Routen für geschützte Zahlungen

| Methode | Pfad | Zweck |
| ------- | ---- | ----- |
| POST | `/v1/protected-payments` | Erstellen (noch ohne Aktion auf der Chain), mit `Idempotency-Key` |
| GET | `/v1/protected-payments` | Die Zahlungen des Keys in seinem Netzwerk |
| GET | `/v1/protected-payments/{id}` | Eine Zahlung, mit `checkoutUrl` und `fees` |
| POST | `/v1/protected-payments/{id}/ship` | Die Markierung als versendet bauen, mit Sendungsnachweis in `evidence` |
| POST | `/v1/protected-payments/{id}/approve` | Die Genehmigung des Händlers bauen (`MERCHANT_RELEASES`) |
| POST | `/v1/protected-payments/{id}/release` | Die Freigabe des Händlers bauen |
| POST | `/v1/protected-payments/{id}/dispute` | Den Streitfall des Händlers bauen |
| POST | `/v1/protected-payments/{id}/cancel` | Eine Zahlung stornieren, die niemand finanziert hat |
| POST | `/v1/protected-payments/submit` | Eine vom Händler signierte, hier gebaute Transaktion weiterleiten |
| GET | `/v1/protected-payment-links/{id}` | Die Sicht des Käufers, ohne API-Key |
| POST | `/v1/protected-payment-links/{id}/fund` | Deployen (erster Aufruf) und die Einzahlung des Käufers bauen |
| POST | `/v1/protected-payment-links/{id}/approve` | Die Lieferbestätigung des Käufers bauen |
| POST | `/v1/protected-payment-links/{id}/release` | Die Freigabe des Käufers bauen (`BUYER_RELEASES`) |
| POST | `/v1/protected-payment-links/{id}/dispute` | Der Streitfall des Käufers: zum Signieren oder von der Plattform eröffnet |
| POST | `/v1/protected-payment-links/{id}/submit` | Eine vom Käufer signierte, hier gebaute Transaktion weiterleiten |
| GET | `/v1/admin/protected-payments` | Plattform-Konsole: die geschützten Zahlungen aller Tenants |
| POST | `/v1/admin/protected-payments/{id}/resolve` | Plattform-Konsole: einen Streitfall entscheiden |
| POST | `/v1/admin/protected-payments/{id}/submit` | Plattform-Konsole: die Entscheidung aus dem Ops-Wallet weiterleiten |

## P2P-On-Ramp und -Off-Ramp (El Dorado)

> **Ein natives Plugin.** Alles in diesem Abschnitt ist das Plugin `eldorado`
> (`src/native-plugins/eldorado/`), das nur ausgeliefert wird, wenn `PLUGINS_ENABLED` `eldorado` enthält.
> Seine Routen, seine Fehler und der veröffentlichte Vertrag nennen El Dorado "den P2P-Marktplatz":
> Kunden erfahren nicht, worauf Cosmos Pay aufbaut.

Ein Käufer zahlt Landeswährung (eine Banküberweisung in Argentinien, PIX, Nequi, Yape, Zelle und mehr) an einen Verkäufer auf dem P2P-Marktplatz von [El Dorado](https://eldorado.io) und erhält einen Token auf jeder Chain, die der Marktplatz listet (im Mainnet elf am 2026-11-05: Arbitrum, Ethereum, Base, Optimism, Polygon, BNB Chain, Avalanche, Celo, World Chain, Unichain und Blast, mit Tausenden Tokens zusammen). Der P2P-Teil wird in einem USD-Stablecoin abgewickelt, und das Widget tauscht und überbrückt ihn zum gewünschten Token. Dieser Dienst hält das Geld nie und signiert nichts: Er liest den Markt, bepreist eine Order und öffnet eine Sitzung, also das gehostete Widget des Marktplatzes mit ausgefüllter Order und festem Empfänger. Der Käufer meldet sich dort an, bestätigt seine Identität und zahlt.

| Methode | Pfad | Scope | Wofür |
| --- | --- | --- | --- |
| GET | `/v1/onramp/p2p/market` | `onramp:read` | Währungen, Zahlungsmethoden, Kaufpreis und Minimum, die Chains (jede mit ihrer Token-Anzahl) und der Token, mit dem ein Formular beginnt (der gemeinsame öffentliche Schlüssel darf ihn lesen) |
| GET | `/v1/onramp/p2p/tokens` | `onramp:read` | Die Tokens einer Chain, seitenweise, die meistgehandelten zuerst, gesucht nach Symbol oder Adresse (der gemeinsame öffentliche Schlüssel darf sie lesen) |
| POST | `/v1/onramp/p2p/quotes` | `onramp:write` | Ein festes Angebot, Gebühren und Tausch inklusive; braucht die Integrator-IDs |
| GET | `/v1/onramp/p2p/sessions` | `onramp:read` | Die Sitzungen des Consumers im Netzwerk des Schlüssels |
| POST | `/v1/onramp/p2p/sessions` | `onramp:write` | Eine Order speichern und ihre `widgetUrl` antworten |
| GET | `/v1/onramp/p2p/sessions/{id}` | `onramp:read` | Eine davon |
| POST | `/v1/onramp/p2p/payment-requests` | `onramp:write` | Eine Zahlungsanforderung in Landeswährung, als QR-Code angezeigt und an die eigene Adresse gezahlt (der gemeinsame öffentliche Schlüssel darf eine anlegen) |
| GET | `/v1/onramp/p2p/payment-requests` | `onramp:read` | Die Zahlungsanforderungen des Consumers im Netzwerk des Schlüssels |
| GET | `/v1/onramp/p2p/payment-requests/{id}` | `onramp:read` | Eine davon, und ob sie bezahlt wurde |
| POST | `/v1/onramp/p2p/payment-requests/{id}/cancel` | `onramp:write` | Verhindern, dass eine offene Zahlungsanforderung bezahlt wird |
| GET | `/v1/payment-links/fiat/{id}` | keiner (`@Public()`) | Die Sicht des Zahlenden auf eine Zahlungsanforderung: Betrag, aktuelle Schätzung, Zahlungsmethoden |
| POST | `/v1/payment-links/fiat/{id}/sessions` | keiner (`@Public()`) | Der Zahlende beginnt zu zahlen: ein Kauf über genau den Betrag, an den Verkäufer geliefert |
| POST | `/v1/payment-links/fiat/{id}/direct/login` | keiner (`@Public()`) | Der Zahlende beginnt die Verifizierung per E-Mail, um eine ARS-Anforderung auf der Seite zu bezahlen |
| POST | `/v1/payment-links/fiat/{id}/direct/login/verify` | keiner (`@Public()`) | Der Code aus der E-Mail, eingetauscht gegen die Sitzung des Zahlenden |
| GET | `/v1/payment-links/fiat/{id}/direct/kyc` | keiner (`@Public()`) | Was der Verifizierung des Zahlenden noch fehlt |
| POST | `/v1/payment-links/fiat/{id}/direct/kyc/details` | keiner (`@Public()`) | Stadt und Telefon des Zahlenden |
| POST | `/v1/payment-links/fiat/{id}/direct/kyc/phone` | keiner (`@Public()`) | Der an das Telefon des Zahlenden gesendete Code |
| GET | `/v1/payment-links/fiat/{id}/direct/accounts` | keiner (`@Public()`) | Die gespeicherten Bankkonten des Zahlenden, nur ein Hinweis |
| POST | `/v1/payment-links/fiat/{id}/direct/orders` | keiner (`@Public()`) | Eine Zahlung über genau den Betrag über einen verifizierten Verkäufer |
| GET | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}` | keiner (`@Public()`) | Eine dieser Zahlungen: an wen überweisen und bis wann |
| POST | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}/paid` | keiner (`@Public()`) | Der Zahlende hat überwiesen: die Anforderung steht auf `processing` |
| POST | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}/cancel` | keiner (`@Public()`) | Eine Zahlung abbrechen, die der Zahlende noch nicht geleistet hat |
| POST | `/v1/onramp/p2p/webhooks` | keiner (`@Public()`, signiert) | Die Order-Updates des Marktplatzes |
| GET | `/v1/offramp/p2p/market` | `offramp:read` | Währungen, Zahlungsmethoden, Verkaufspreis und Minimum (in USD), die Chains und der Token, mit dem ein Formular beginnt (der gemeinsame öffentliche Schlüssel darf ihn lesen) |
| GET | `/v1/offramp/p2p/tokens` | `offramp:read` | Dieselben Token-Listen, für einen Verkauf (der gemeinsame öffentliche Schlüssel darf sie lesen) |
| POST | `/v1/offramp/p2p/quotes` | `offramp:write` | Ein festes Angebot für einen Verkauf, Gebühren und Tausch inklusive; braucht die Integrator-IDs |
| GET | `/v1/offramp/p2p/sessions` | `offramp:read` | Die Verkäufe des Consumers im Netzwerk des Schlüssels |
| POST | `/v1/offramp/p2p/sessions` | `offramp:write` | Einen Verkauf speichern und seine `widgetUrl` antworten |
| GET | `/v1/offramp/p2p/sessions/{id}` | `offramp:read` | Einer davon |

- **Eine Order nennt eine Chain und einen Token über seine Adresse.** `chainId` ist eines der `networks` des Markts und `token` eine Vertragsadresse aus `GET .../tokens?chainId=` (die Nulladresse ist die eigene Münze der Chain; ein Symbol kann sich auf einer Chain wiederholen, eine Adresse nicht). Das `amount` eines Kaufs ist Landeswährung, höchstens zwei Nachkommastellen; das eines Verkaufs ist der Token, bis zu seinen Dezimalstellen.
- **Preise sind in USD-Stablecoins.** Der `price` einer Währung ist Landeswährung pro USD-Stablecoin, und jeder Token trägt `priceUsd`: den des Marktplatzes, oder 1 für einen USD-Stablecoin ohne Preis. `estimatedAmountOut` geht durch beide und ist null für einen Token ohne USD-Preis. Das Minimum eines Verkaufs ist in USD und wird hier nur geprüft, wo der Token einen Preis hat; den Rest prüft das Widget, bevor sich etwas bewegt.
- **Verkaufen ist derselbe Ablauf in die andere Richtung.** Unter `/v1/offramp/p2p` verkauft die Person einen Token gegen Landeswährung, die ein P2P-Käufer über die gewählte Methode zahlt. `address` ist dann das Konto, von dem er gesendet wird, und `estimatedAmountOut` die Landeswährung zum Marktpreis. Das Widget eines Verkaufs trägt kein `address`: Damit würde das Widget die Wallet als verbunden ansehen, ohne etwas, das die Überweisung signiert, also verbindet der Verkäufer dort die Wallet, die den Token hält. Jedes Präfix listet und liest nur seine eigene Seite (`side` an jeder Sitzung); eine Sitzung der anderen Seite ist das 404 einer fehlenden.
- **Das Netzwerk des Schlüssels wählt den Marktplatz.** Ein `prod`-Schlüssel handelt im Mainnet; ein `dev`-Schlüssel in der Sandbox, deren einzige Chain Arbitrum Sepolia und deren einziger Token ihr Test-USDT ist und in der eine Order nur gegen eine Market-Maker-Anzeige in El Dorados Entwicklungs-App abgeschlossen wird.
- **Der Empfänger ist fest.** Die Widget-URL trägt `address`, die das Widget als verbundene Wallet behandelt und die der Käufer nicht ändern kann; ohne sie würde der Käufer irgendeine Wallet verbinden und der Token käme dort an. Der Parameter steht nicht in El Dorados Dokumentation (er wurde am 2026-11-05 aus dem Code des Widgets gelesen): Wenn er nicht mehr funktioniert, keine Sitzungen mehr öffnen.
- **Das Widget in einem Tab oder Fenster öffnen, nicht in einem iframe.** Es hat seine eigene Anmeldung, eine Identitätsprüfung mit der Kamera und einen Zahlungsschritt, der länger dauern kann als ein Popup.
- **Die Integrator-IDs sind optional, außer für das feste Angebot.** `ELDORADO_CLIENT_ID` und `ELDORADO_REFERRAL_ID` sind das, was El Dorado einem Integrator ausstellt (api@eldorado.io). Ohne sie funktionieren der Markt und die Sitzungen, und das Widget bepreist vor der Zahlung; mit ihnen antworten `POST /v1/onramp/p2p/quotes` und `POST /v1/offramp/p2p/quotes`, und das Widget jeder Sitzung trägt die IDs, die die Order Cosmos Pay zuordnen.
- **Wallets ohne Konto kaufen und verkaufen ebenfalls.** Der geteilte öffentliche Schlüssel darf ein Angebot einholen, eine Sitzung öffnen und genau diese Sitzung mit ihrem `publicToken` in `X-Record-Token` wieder lesen; Sitzungen auflisten darf er nie, denn jede anonyme Wallet ist derselbe Consumer. Seine Angebote und Sitzungen tragen `ELDORADO_PUBLIC_REFERRAL_ID` statt `ELDORADO_REFERRAL_ID`, wenn sie gesetzt ist: El Dorado legt die Integratorprovision pro Referral-ID fest, also fordere eine mit dem höchsten Satz an, dann zahlt die anonyme Nutzung am meisten, wie bei Swaps.
- **Was gecacht wird.** Der Markt (Währungen, Preise und die Chain-Liste) eine Minute pro Netzwerk (`ELDORADO_MARKET_TTL_MS`); die Token-Liste jeder Chain eine Stunde (`ELDORADO_TOKENS_TTL_MS`; die von Ethereum hat etwa 1,2 MB). Eine Währung ohne Preis, Minimum oder Zahlungsmethode bleibt außen vor, ebenso eine Chain, deren Token-Liste fehlschlägt oder leer zurückkommt: Das wird geloggt und beim nächsten Lesen erneut angefragt, und der Markt ist nur dann ein 502, wenn die Chain-Liste oder jede Token-Liste fehlschlägt.

### Kassieren per QR-Code (Zahlungsanforderungen)

Ein Verkäufer fordert einen Betrag in Landeswährung per QR-Code an, und der Zahlende zahlt ihn mit einer lokalen Methode über denselben Marktplatz: Der Token geht vom Marktplatz direkt an die eigene Adresse des Verkäufers, und Cosmos Pay hält ihn nie. `POST /v1/onramp/p2p/payment-requests` prüft die Bedingungen genau wie bei einem Kauf gegen den aktuellen Markt (Währung, Betrag und sein Minimum, Chain und Token; die Zahlungsmethode wählt der Zahlende später) und antwortet mit `url`, der Seite des Zahlenden (`PAYMENT_LINK_CHECKOUT_URL/fiat/<id>`), und `qr`, einem PNG davon. Die Seite liest die Zahlungsanforderung mit `GET /v1/payment-links/fiat/{id}`, und sobald der Zahlende eine Methode wählt, öffnet `POST /v1/payment-links/fiat/{id}/sessions` einen Kauf über genau den Betrag, an den Verkäufer geliefert, und antwortet mit seiner `widgetUrl`.

- **Die Routen des Zahlenden brauchen keinen API-Key.** Sie liegen unter `/v1/payment-links/fiat/`, also bedient sie die schlüssellose Gateway-Route, die bereits `/v1/payment-links/*` bedient, und das Segment `fiat/` hält sie von den eigenen `{id}`-Routen der Zahlungslinks getrennt. Die id (eine `cuid()`) ist die Berechtigung: Die Antwort enthält den Betrag, die Beschreibung, den Token, eine Schätzung zum aktuellen Marktpreis und die Zahlungsmethoden, nie das Konto oder die Adresse des Verkäufers, das Datensatz-Token, die Sitzungen oder die Transaktionen. Lesezugriffe haben ein Budget von 60 pro Minute pro Client-Adresse (`payment-links-fiat:read`) und der Beginn einer Zahlung eines von 10 (`payment-links-fiat:session`); beide antworten mit `Cache-Control: no-store`.
- **Der Kauf gehört dem Verkäufer.** Er ist eine BUY-Sitzung des Consumers der Anforderung, aufgeführt in dessen `GET /v1/onramp/p2p/sessions` mit `paymentRequestId`, und sein Widget trägt dessen Referral-ID: Eine mit dem geteilten öffentlichen Schlüssel angelegte Anforderung trägt `ELDORADO_PUBLIC_REFERRAL_ID` (wenn sie gesetzt ist), wie die eigenen Sitzungen dieses Schlüssels. Ein Zahlender darf mehr als einen Kauf beginnen; jeder ist eine Sitzung, und der erste, der abgeschlossen wird, bezahlt die Anforderung.
- **Bezahlt heißt: Der Marktplatz hat es gemeldet.** On-Chain wird nichts gelesen: Eine Anforderung wird erst `paid`, wenn der signierte Webhook des Marktplatzes eine ihrer Sitzungen als `BUY` mit `COMPLETED` meldet, geliefert an Adresse, Chain und Token der Anforderung (ohne Beachtung der Groß- und Kleinschreibung), bezahlt in ihrer Währung und über mindestens ihren Betrag (das Widget lässt einen Käufer Währung und Betrag ändern, und eine Zahlung in einer anderen Währung oder über weniger ist nicht diese Zahlungsanforderung). `paidAt`, `paidAmount` (die gelieferte Token-Menge) und `paidTxHash` halten den ersten solchen Abschluss fest; spätere ändern nichts. Eine offene Anforderung nach `expiresAt` liest sich als `expired` (nie gespeichert), und eine abgelaufene oder stornierte Anforderung wird trotzdem `paid`, wenn ein bereits laufender Kauf abgeschlossen wird: Das Geld ist angekommen. Solange der Webhook nicht registriert ist, markiert nichts eine Anforderung als bezahlt, also sollte eine Wallet auch ihr eigenes Guthaben beobachten.
- **Der Webhook.** `POST /v1/onramp/p2p/webhooks` ist `@Public()` und bleibt aus dem OpenAPI-Vertrag heraus, wie der des Fiat-Partners. Eine Zustellung wird nur angenommen, wenn `x-webhook-hash` der `sha256` des rohen Bodys ist (Hex in Kleinbuchstaben) und `x-webhook-signature` eine Base64-RSA-SHA256-Signatur dieses Hex-Werts durch einen Schlüssel aus dem JWKS eines Netzwerks (`ELDORADO_WEBHOOK_JWKS_URL_MAINNET` / `ELDORADO_WEBHOOK_JWKS_URL_TESTNET`, standardmäßig das des Marktplatzes); der Schlüssel, der sie verifiziert, legt fest, in welchem Netzwerk sie Sitzungen ändern darf. Alles andere ist `401 webhook_signature_invalid`, und ein Schlüsselsatz, der sich nicht lesen lässt, ist `503`, damit der Marktplatz die Zustellung erneut sendet. Die Schlüssel werden im Speicher gehalten und höchstens einmal pro Minute und Netzwerk neu gelesen, wenn sich eine Zustellung nicht verifizieren lässt. Eine verifizierte Zustellung, die keine Sitzung nennt, wird geloggt und mit `200` beantwortet. Jeder Schreibzugriff ist bedingt: Eine Sitzung behält `COMPLETED`, sobald sie es hat, und eine Anforderung wird nur einmal bezahlt. Sitzungen geben den letzten Order-Status des Marktplatzes als `status` zurück.
- **Schritte für den Betreiber.** Der Marktplatz registriert den Webhook pro Client ID, per E-Mail an dieselbe Adresse, die die Integrator-IDs ausstellt: Schicken Sie ihr die Client ID und die URL `https://api.cosmospay.lat/cosmos-api/v1/onramp/p2p/webhooks` (das öffentliche Präfix des Gateways, dann `/v1/onramp/p2p/webhooks`). Das Gateway braucht eine schlüssellose Route für genau `POST /v1/onramp/p2p/webhooks`, die den Body unverändert durchreicht; die Routen des Zahlenden brauchen nichts Neues.
- **Nicht in dieser Version:** ein ausgehendes Webhook-Event, wenn eine Anforderung bezahlt wird, eine Dashboard-Ansicht der Anforderungen und wiederverwendbare QR-Codes, bei denen der Zahlende den Betrag eingibt.

### Eine Anforderung auf der Seite des Zahlenden bezahlen (direkt)

Bei einer ARS-Anforderung kann der Zahlende über denselben Marktplatz ohne dessen Fenster zahlen: Er verifiziert sich einmal und erfährt, an wen er genau den Betrag überweist, auf der eigenen Seite der Anforderung, während dieser Dienst für ihn die API des Marktplatzes bedient (`/v1/payment-links/fiat/{id}/direct/*`). Der Marktplatz bleibt die Gegenpartei (der Zahlende ist sein Kunde, und er führt dessen Identitätsprüfung durch), und der Token geht weiterhin direkt an die Adresse des Verkäufers. `p2pDirect` in den Ansichten des Verkäufers und des Zahlenden sagt, ob eine Anforderung das anbietet: Sie ist in ARS, `p2p` steht in ihren `methods`, und das Deployment setzt `ELDORADO_CLIENT_ID`, `ELDORADO_API_REFERRAL_ID` (eine Referral-ID mit Quelltyp API) und `P2P_DIRECT_SESSION_SECRET`. `methods` ändert sich nicht: `p2p` bedeutet weiterhin den Marktplatz, und die Seite wählt anhand des Flags zwischen dem direkten Ablauf und dem Fenster.

- **Die Schritte.** `login` schickt dem Zahlenden einen Code per E-Mail (in der Sprache, die `Accept-Language` unter Spanisch, Englisch und Portugiesisch bevorzugt), und `login/verify` tauscht ihn gegen eine `session`. Danach sagt `kyc`, was als Nächstes zu erfragen ist: `details` (Stadt und Telefon), `phone` (der per SMS gesendete Code), `document` (eine Ausweisprüfung unter `documentUrl`), `review`, `rejected` oder `ready`. `accounts` listet die gespeicherten Konten des Zahlenden auf seinen Namen (ein Hinweis, nie die Nummer), `orders` eröffnet eine Zahlung über genau den Betrag von einem davon oder von einem neuen `account` (dessen CVU/CBU- und CUIT/CUIL-Prüfziffern geprüft werden), und die Seite fragt den Auftrag ab: `matching`, dann `pay` mit `payTo` und `dueAt`. Der Zahlende markiert ihn nach der Überweisung als `paid` oder bricht ihn vorher ab.
- **Die Sitzung.** Das Anmelde-Token des Marktplatzes verlässt diesen Dienst nie im Klartext und wird nie gespeichert: `session` ist dieses Token, mit AES-256-GCM unter einem aus `P2P_DIRECT_SESSION_SECRET` abgeleiteten Schlüssel versiegelt, an die Anforderung und ihr Netzwerk gebunden, und es läuft mit dem Token oder nach zwei Stunden ab, je nachdem, was zuerst eintritt. Jede Route nach der Anmeldung nimmt es in `X-Payer-Session`; ein fehlendes, verändertes, abgelaufenes oder fremdes ist `401 session_expired`. Ein Wechsel des Secrets meldet alle Zahlenden ab.
- **Was die ID freischaltet, bleibt begrenzt.** Ein Auftrag liefert immer den Token der Anforderung an deren Adresse für deren Betrag und nennt die Anforderung in `externalReferenceId`; ein Auftrag, der über eine Anforderung gelesen, als bezahlt markiert oder abgebrochen wird, muss sie dort nennen, sonst ist er die 404 eines fehlenden. Etwas zu beginnen (die Anmeldung, die Verifizierung, die Konten, ein Auftrag) braucht eine offene Anforderung mit `p2pDirect`; ein laufender Auftrag kann auch nach Ablauf oder Bezahlung der Anforderung noch verfolgt, als bezahlt markiert und abgebrochen werden, damit der Zahlende abschließen kann, was er begonnen hat.
- **Der Status der Anforderung.** Einen Auftrag als bezahlt zu markieren, setzt eine offene Anforderung wegen dieses Auftrags auf `processing`. Danach entscheidet der Webhook des Marktplatzes: `COMPLETED` bezahlt sie (dieselben Prüfungen wie bei einem Kauf im Fenster), `CANCELLED` öffnet sie wieder (nur wenn genau dieser Auftrag sie auf `processing` gesetzt hat; eine zwischenzeitlich eingehende Banküberweisung übernimmt sie), und `DISPUTED` lässt sie auf `processing`. Der erste Abschluss gewinnt, auch der einer Banküberweisung. Ein Lesen des Auftrags von der Seite des Zahlenden, das ihn `COMPLETED` oder `CANCELLED` findet, wird genauso angewendet, mit denselben Prüfungen, sodass eine verlorene Zustellung die Zahlung nicht warten lässt. Geschieht beides nicht bis zur Fälligkeit des Auftrags plus einem Tag (`P2P_DIRECT_PROCESSING_GRACE_MS`), ist die Zahlung wieder offen (`P2pDirectProcessingSweepService`, alle fünf Minuten mit `OBSERVER_ENABLED`): Wer als bezahlt markiert, ohne zu überweisen, friert sie nicht mehr ein, und ein später noch eintreffender Abschluss bezahlt sie trotzdem.
- **Was gespeichert wird.** Nichts über den Zahlenden: keine E-Mail, kein Name, kein Konto, kein Dokument, kein Token, weder in einer Zeile noch in einem Log (eine Ablehnung des Marktplatzes wird mit ihren Schlüsselnamen und ihrem Fehlercode protokolliert). Der Auftrag wird als BUY-Sitzung des Verkäufers gespeichert, mit der Auftrags-ID, über die der Webhook ihn findet, und der Seite der Anforderung als `widgetUrl`.
- **Fehler und Budgets.** `400 method_unavailable`, wenn die Anforderung so nicht bezahlt werden kann, `409 request_closed`, wenn sie nicht offen ist, `400 invalid_email`, `400 invalid_code`, `400 invalid_phone`, `400 invalid_cbu`, `400 invalid_document`, `400 invalid_bank`, `400 invalid_account`, `409 kyc_required`, `409 too_many_orders` (der Marktplatz erlaubt einem Zahlenden zwei laufende Zahlungen), `409 order_not_payable`, `409 order_not_cancellable`, `503 no_sellers`, wenn sie gerade niemand übernehmen kann, und `503 p2p_unavailable`, wenn der Marktplatz nicht erreichbar ist; jede andere Ablehnung ist ein neutrales `400 rejected`. Pro Client-Adresse: 5 Anmeldungen pro Minute (`payment-links-fiat:direct-login`), 10 Codeprüfungen (`payment-links-fiat:direct-verify`), 30 Lesezugriffe (`payment-links-fiat:direct-read`) und 30 Änderungen (`payment-links-fiat:direct-write`). Zusätzlich haben Anmeldecodes ein Budget pro E-Mail-Adresse (5 pro Stunde, `payment-links-fiat:direct-login-email`, gezählt unter einem HMAC der Adresse, ohne Groß- und Kleinschreibung und ein `+tag` zu unterscheiden) und pro Zahlung (20 alle zehn Minuten, `payment-links-fiat:direct-login-request`), über alle Clients zusammen: `429 rate_limited` mit `Retry-After`, sobald eines davon überschritten ist. Jede Antwort ist `Cache-Control: no-store`.
- **Schritte für den Betreiber.** Beim Marktplatz eine Referral-ID mit Quelltyp API anfordern (die des Widgets hat den Typ WIDGET) und als `ELDORADO_API_REFERRAL_ID` setzen, und `P2P_DIRECT_SESSION_SECRET` setzen (`openssl rand -base64 32`). Die Routen liegen unter der schlüssellosen Gateway-Route für `/v1/payment-links/*`, deren CORS-Plugin den Header `X-Payer-Session` erlauben muss.

## Zahlungen per Banküberweisung

> **Ein natives Plugin.** Alles in diesem Abschnitt ist das Plugin `koywe`
> (`src/native-plugins/koywe/`), nur ausgeliefert, wenn `PLUGINS_ENABLED` `koywe` und
> `eldorado` nennt (ohne `eldorado`, dem die Zahlungsanforderungen gehören, startet es
> nicht). Seine Routen, seine Fehler und der veröffentlichte Vertrag nennen den Anbieter
> "den Banküberweisungspartner"; nur seine Variablen und sein Slug tragen seinen Namen.

Ein Zahlender in Argentinien bezahlt eine QR-Zahlung in Pesos per Banküberweisung von einem Konto auf seinen eigenen Namen, und der Verkäufer erhält den Token der Zahlung an seiner eigenen Adresse. Jeder Verkäufer eröffnet zuerst ein Überweisungskonto: einen eigenen Händler unter der Organisation von Cosmos Pay beim Partner, geprüft durch das KYB des Partners in einem Formular, das der Partner hostet, mit einer CVU und einem Alias in ARS auf den Namen des Verkäufers. Danach bietet eine Zahlung `transfer` in `methods` an, vor `p2p`, wenn sie in ARS ist, zwischen `KOYWE_MIN_ARS` und `KOYWE_MAX_ARS` liegt, auf einen Token lautet, den der Partner liefert (USDC und USDT auf Ethereum, Polygon und Base, USDT auf BNB Chain; im Testnet jedes Paar, das die P2P-Sandbox listet, in der Sandbox umgewandelt) und das Konto ihres Eigentümers genehmigt ist.

| Methode | Pfad | Scope | Zweck |
| ------- | ---- | ----- | ----- |
| GET | `/v1/onramp/transfer/account` | `onramp:read` | Das Konto des Verkäufers: Status, Prüfungslink, Alias und CVU |
| POST | `/v1/onramp/transfer/account` | `onramp:write` | Es eröffnen (Person oder Unternehmen, mit CUIT/CUIL) und sein KYB starten |
| POST | `/v1/payment-links/fiat/{id}/transfers` | keiner (`@Public()`) | Der Zahlende gibt eine CUIT/CUIL oder DNI an und erhält Betrag, Alias und CVU |
| POST | `/v1/onramp/transfer/webhooks` | keiner (`@Public()`, signiert) | Einzahlungen, Umwandlungsaufträge und KYB-Ergebnisse des Partners |

- **Das Geld gehört dem Verkäufer, auf seinen Namen.** Eine Einzahlung landet im Guthaben des eigenen Händlers des Verkäufers; Cosmos Pay wandelt die ganze Einzahlung über den Partner in den Token der Zahlung um (ein Angebot und ein ONRAMP-Auftrag, dessen `externalId` die ID der Überweisung ist), und der Partner sendet ihn an die `address` der Zahlung. Die Zahlung liest sich ab der Einzahlung als `processing`, bis der Auftrag abgeschlossen ist, dann als `paid` mit `paidMethod: "transfer"`; eine Zahlung in `processing` liest sich nie als abgelaufen und kann nicht storniert werden. Mit `KOYWE_POOLED_ENABLED=true` übernimmt der eigene Händler von Cosmos Pay (`KOYWE_MERCHANT_ID` / `KOYWE_SANDBOX_MERCHANT_ID`) die Zahlungen von Verkäufern ohne genehmigtes Konto, auch die des geteilten öffentlichen Schlüssels, und das Geld läuft für diese Minuten über das Konto von Cosmos Pay. Standardmäßig aus.
- **Das Dokument des Zahlenden identifiziert die Einzahlung und wird nie gespeichert.** Die Überweisungsroute nimmt eine CUIT/CUIL (Prüfziffer verifiziert) oder eine DNI und speichert nur das HMAC-SHA256 ihres DNI-Teils unter `KOYWE_DOCUMENT_PEPPER` und drei Ziffern; ohne den Pepper wird keine Überweisung angeboten. Dasselbe Dokument erhält dieselbe Überweisung zurück, beantwortet mit `200`, ob sie neu ist oder nicht, sodass die Route nie verrät, ob ein Dokument diese Zahlung schon angefragt hat. Jede offene Überweisung einer Person bei einem Händler verlangt einen anderen Betrag: eine zweite Zahlung desselben Betrags verlangt ein paar Centavos mehr, und `amount` in der Antwort ist der zu überweisende Betrag.
- **Zuordnung.** Eine Einzahlung bezahlt die offene Überweisung desselben Dokuments beim selben Händler, die genau ihren Betrag verlangt; eine höhere Einzahlung bezahlt eine nur, wenn diese Person dort eine einzige offene Überweisung hat (und wird ganz umgewandelt). Eine Einzahlung ohne Zuordnung (ein anderes Dokument, ein zu kleiner Betrag, ein höherer mit mehreren Kandidaten) wird als `unmatched` in `bank_income_event` gespeichert und als Fehler protokolliert: der Betrieb erstattet sie von Hand. Eine Überweisung wird noch bis 24 Stunden nach Ablauf ihrer Stunde zugeordnet.
- **Der Webhook.** `POST /v1/onramp/transfer/webhooks` ist `@Public()` und nicht im OpenAPI-Vertrag. Eine Zustellung wird nur angenommen, wenn `Koywe-Signature` das HMAC-SHA256 des rohen Bodys in Kleinbuchstaben-Hex unter `KOYWE_WEBHOOK_SECRET` oder `KOYWE_SANDBOX_WEBHOOK_SECRET` ist, in konstanter Zeit verglichen; das Geheimnis, das verifiziert, bestimmt das Netzwerk. Alles andere ist `401 webhook_signature_invalid`. Die ID jedes Umschlags wird gespeichert, bevor etwas angewendet wird (eine erneute Zustellung ändert nichts), die Antwort geht sofort zurück und die Aufrufe beim Partner laufen danach; nur ein Fehler beim Speichern antwortet `5xx`, damit der Partner erneut zustellt.
- **Hängende Umwandlungen.** Die Freigaberichtlinie des Partners muss dem API-Benutzer erlauben, Händler anzulegen, das KYB auszulösen, virtuelle Konten, CRYPTO-Konten und ONRAMP-Aufträge bei jedem Händler anzulegen. Ein Auftrag oder ein Konto, das die Richtlinie zurückhält, lässt die Überweisung mit dem Grund in `converting`, als Fehler protokolliert. Ein Sweep (jede Minute, mit `OBSERVER_ENABLED`) wiederholt die Umwandlungen ohne Auftrag (ab einer Minute, verdoppelnd, höchstens eine Stunde), liest Aufträge, die nach zehn Minuten nicht fertig sind, und offene KYBs alle zehn Minuten erneut. Ein gescheiterter Auftrag lässt die Zahlung in `processing` mit den Pesos im Guthaben des Händlers: Betrieb.
- **Schritte für den Betreiber.** Den Webhook einmal pro Umgebung registrieren mit `npm run bank-transfer:webhook -- register --network testnet` (und `public`); er signiert mit dem Webhook-Geheimnis dieser Umgebung, und `list` und `ping --id <id>` prüfen ihn. Das Gateway braucht eine schlüssellose Route genau für `POST /v1/onramp/transfer/webhooks`, die den Body unverändert durchreicht; `/v1/payment-links/*` ist bereits schlüssellos. In der Sandbox löst `npm run bank-transfer:simulate -- --merchant <id> --amount 6000 --document 20123456786` eine Einzahlung von Anfang bis Ende aus. Die Skripte geben kein Geheimnis aus.
## Lokale Zahlungen in Lateinamerika

> **Ein natives Plugin.** Alles in diesem Abschnitt ist das Plugin `manteca`
> (`src/native-plugins/manteca/`), das nur bedient wird, wenn `PLUGINS_ENABLED` `manteca` enthält.
> Seine Routen, seine Fehler und der veröffentlichte Vertrag nennen den Anbieter "den regionalen
> Zahlungspartner"; nur seine Variablen und sein Slug tragen seinen Namen.

Der regionale Zahlungspartner bewegt lokales Geld in ganz Lateinamerika: Rampen zwischen Landeswährung und Stablecoins, lokale QR-Zahlungen (QR 3.0, PIX, Yape, Bre-B und andere) und virtuelle Konten. Jedes davon braucht zuerst einen geprüften Kontoinhaber, daher bedient diese Version genau diesen Schritt: Die Person wird beim Partner registriert, der das KYC durchführt (sein Endnutzer-Modell), und der Webhook des Partners meldet jede Aufgabe, sobald sie vorankommt. Auf dieser Prüfung bedient sie Rampen: Käufe (Landeswährung rein, USDC oder USDT raus an die eigene Adresse der Person) und Verkäufe (der Stablecoin rein, Landeswährung raus auf das eigene Konto der Person). Sie bezahlt außerdem lokale QR-Codes und Zahlungsschlüssel von Händlern mit dem Stablecoin der Person. Und sie eröffnet eigene Bankkonten der Person in Landeswährung, auf die jeder einzahlen kann.

| Methode | Pfad | Scope | Zweck |
| ------- | ---- | ----- | ----- |
| GET | `/v1/local-payments/verification` | `onramp:read` | Wo die Prüfung steht: Status, Aufgaben, was noch fehlt |
| POST | `/v1/local-payments/verification` | `onramp:write` | Sie starten: Land, Steuernummer, E-Mail und optional persönliche Daten |
| POST | `/v1/local-payments/verification/documents` | `onramp:write` | Ein einmaliger Link zum Hochladen einer Seite des Ausweisdokuments |
| GET | `/v1/local-payments/ramps/quote` | `onramp:read` | Der aktuelle Preis eines Auftrags und seine andere Seite (unverbindlich) |
| POST | `/v1/local-payments/ramps` | `onramp:write` | Einen Kauf oder Verkauf eröffnen (beachtet `Idempotency-Key`); braucht eine `active` Prüfung |
| GET | `/v1/local-payments/ramps` | `onramp:read` | Die Rampen des Aufrufers im Netzwerk des Schlüssels, neueste zuerst |
| GET | `/v1/local-payments/ramps/{id}` | `onramp:read` | Eine Rampe, beim Partner aktualisiert, solange sie offen ist |
| POST | `/v1/local-payments/qr-payments/preview` | `offramp:write` | Den QR-Code oder Zahlungsschlüssel eines Händlers dekodieren und bepreisen (der Lock des Partners) |
| POST | `/v1/local-payments/qr-payments/{id}/pay` | `offramp:write` | Eine Vorschau bezahlen, einmal |
| GET | `/v1/local-payments/qr-payments` | `offramp:read` | Die QR-Zahlungen des Aufrufers im Netzwerk des Schlüssels, neueste zuerst |
| GET | `/v1/local-payments/qr-payments/{id}` | `offramp:read` | Eine QR-Zahlung, beim Partner aktualisiert, solange sie läuft |
| POST | `/v1/local-payments/accounts` | `onramp:write` | Ein eigenes Bankkonto der Person in einer Währung eröffnen oder das vorhandene liefern |
| GET | `/v1/local-payments/accounts` | `onramp:read` | Die lokalen Konten des Aufrufers im Netzwerk des Schlüssels |
| GET | `/v1/local-payments/accounts/{id}` | `onramp:read` | Ein lokales Konto, beim Partner aktualisiert, solange es `pending` ist |
| GET | `/v1/local-payments/accounts/{id}/transfers` | `onramp:read` | Das Geld, das ein- und ausgeht, neueste zuerst |
| POST | `/v1/local-payments/webhooks` | keiner (`@Public()`, signiert) | Status- und Onboarding-Änderungen der Nutzer des Partners |

- **Eine Person pro Konto und Netzwerk.** Ein Produktionsschlüssel prüft in der Produktion des Partners, ein Sandbox-Schlüssel in seiner Sandbox. Der geteilte öffentliche Schlüssel wird mit `403 account_required` abgelehnt: Jede anonyme Wallet ist dieser eine Consumer. Eine Steuernummer oder E-Mail, die schon unter einem anderen Konto geprüft ist, ergibt `409 identity_in_use`; eine Person, die der Partner nicht prüfen kann, ergibt `400 identity_refused`, ohne den Grund zu nennen.
- **Was gespeichert wird.** Die Nutzernummer des Partners, der Status, jede veröffentlichte Aufgabe, das Land und die letzten drei Ziffern der Steuernummer (`local_payments_verification`). Steuernummer, E-Mail, persönliche Daten und Dokument gehen an den Partner und nirgendwo sonst hin: Das Dokument wird direkt zum einmaligen Link des Partners hochgeladen (90 Sekunden), nie über diesen Dienst, und der Fehlertext des Partners wird nie protokolliert oder weitergegeben.
- **Rampen.** Jede Rampe ist ein Vorgang, den der Partner vollständig ausführt: Er wartet auf das Geld bei `deposit` (Landeswährung auf ein Bankkonto, einen Alias oder einen Zahlungscode bei einem Kauf; den Stablecoin an die eigene Einzahlungsadresse der Person auf `network` bei einem Verkauf), ordert und zahlt aus. Ein Kauf liefert USDC oder USDT auf Stellar, Solana, Ethereum, Polygon, Base, Arbitrum, BNB Chain oder Tron (jedes Netzwerk trägt nur die Stablecoins, die der Partner dafür listet) an die angegebene `address`; ein Verkauf zahlt ARS, BRL, MXN, CLP, PEN oder COP auf das eigene Konto der Person, von dem nur die letzten vier Zeichen gespeichert werden. Ein Verkauf kann auf Stellar noch nicht finanziert werden, bis der Partner bestätigt, wie er eine Einzahlung dort zuordnet. Status: `creating`, `awaiting_deposit`, `processing`, `completed`, `cancelled`, bewegt durch das `SYNTHETIC_STATUS_UPDATE` des Partners und durch Lesezugriffe (höchstens alle 15 Sekunden, solange sie offen ist). Die Id der Rampe ist die `externalId` des Vorgangs beim Partner, daher wird eine Anlage ohne Antwort über sie wiedergefunden; derselbe `Idempotency-Key` mit denselben Bedingungen liefert dieselbe Rampe, mit anderen Bedingungen ergibt er `409 idempotency_conflict`. Angebote sind unverbindlich: Der Auftrag wird bei der Ausführung neu bepreist.
- **QR-Zahlungen.** Der QR-Code oder Zahlungsschlüssel eines Händlers (QR 3.0, PIX, Bre-B, Yape und Plin, paraguayische und bolivianische QR-Codes) wird zuerst als Vorschau abgerufen: Der Partner dekodiert ihn und sperrt den Preis, und der Zahler sieht bis `expiresAt` den Namen des Händlers, was der Händler erhält und was es in USDC oder USDT kostet. Ein QR-Code ohne eigenen Betrag ergibt `422 amount_required`, bis `amount` gesendet wird; einer, den der Partner nicht bezahlen kann, ergibt `400 payment_destination_invalid`. Das Bezahlen einer Vorschau startet einen Vorgang beim Partner, einmal (ein zweiter Aufruf liefert ihn, wie er steht; nach Ablauf des Locks `409 payment_lock_expired`). Der Partner belastet das Guthaben der Person im Stablecoin; wo seine Firmeneinstellung die Zahlung auf eine Einzahlung warten lässt, steht sie auf `awaiting_deposit` mit der eigenen Einzahlungsadresse der Person im gewählten Netzwerk, und die Wallet sendet den Stablecoin dorthin, sodass das Geld bis zu diesem Moment in der Wallet bleibt. Vom Ziel wird nur ein SHA-256 gespeichert (ein Schlüssel kann eine Telefonnummer, eine E-Mail oder eine Steuernummer sein), von der Steuernummer des Händlers drei Ziffern. `PAYMENT_REFUND` erhöht `refundedAmount`; eine vollständige Erstattung steht auf `cancelled`.
- **Lokale Konten.** Eine verifizierte Person eröffnet ein eigenes Bankkonto in Landeswährung: eine CVU (ARS, Argentinien), einen PIX-Schlüssel (BRL, Brasilien), eine CLABE (MXN, Mexiko) oder einen Bre-B-Schlüssel (COP, Kolumbien). Jeder kann von einer Bank oder einer Zahlungs-App darauf einzahlen. Der Partner eröffnet es für die bereits verifizierte Person (eines pro Person und Währung; eine erneute Anfrage liefert das vorhandene, ein `failed` wird unter derselben id neu eröffnet). Es steht auf `pending`, solange die Bank es registriert, und seine `details` (Nummer, Alias und in Brasilien ein statischer PIX-Code) erscheinen, sobald es `active` ist. Eines, das die Person außerhalb dieses Cosmos-Pay-Kontos eröffnet hat, ergibt `409 local_account_exists`. Das `VIRTUAL_ACCOUNT_STATUS_UPDATE` des Partners bewegt ein Konto nur vorwärts (das Ereignis trägt keine Zeit), `VIRTUAL_ACCOUNT_TRANSFER_STATUS` erfasst jede Überweisung beim Konto, das sie bewegt hat, und `VIRTUAL_ACCOUNT_TRANSFER_REVERTED` senkt nur `filledAmount` (bleibt nichts: `cancelled`). Von einer Überweisung werden nur die Beträge, der Status und die letzten vier Zeichen des Kontos der Gegenseite gespeichert: kein Name, keine Steuernummer. Das Umwandeln der Landeswährung in einen Stablecoin wird noch nicht angeboten: Es wartet auf die Antwort des Partners, wie das Guthaben eines Kontos in einen Kauf eingeht.
- **Eine Anlage, die mittendrin abbricht, geht nicht verloren.** Die Id der Zeile ist die `externalId` der Person beim Partner. Antwortet der Partner auf eine Anlage nicht, bleibt die Zeile erhalten, und der nächste Versuch übernimmt die Person, die er vielleicht angelegt hat; eine Ablehnung löscht die Zeile, damit es erneut versucht werden kann.
- **Der Webhook.** `POST /v1/local-payments/webhooks` ist `@Public()` und nicht im OpenAPI-Vertrag. Eine Zustellung wird nur angenommen, wenn `md-webhook-signature` der hexadezimale HMAC-SHA256 unter `MANTECA_WEBHOOK_SECRET` oder `MANTECA_SANDBOX_WEBHOOK_SECRET` über den Body oder über seine Serialisierung mit sortierten Schlüsseln ist (der Partner dokumentiert beides); das Geheimnis, das passt, bestimmt das Netzwerk. Alles andere ist `401 webhook_signature_invalid`, was der Partner nicht wiederholt. Der Umschlag trägt keine Id, daher wird jede Zustellung vor der Anwendung unter dem SHA-256 ihres Bodys gespeichert, und eine Wiederholung wird einmal angewendet. Eine ältere Meldung überschreibt nie einen neueren Stand (das `updatedAt` des Partners), und ein Ereignis, das nur einen Teil des Nutzers trägt, löscht nie den Rest. Lesezugriffe aktualisieren sich höchstens alle 30 Sekunden beim Partner und liefern den letzten bekannten Stand, solange er nicht erreichbar ist.
- **Schritte für den Betreiber.** `MANTECA_SANDBOX_API_KEY` und `MANTECA_SANDBOX_WEBHOOK_SECRET` setzen (und das Produktionspaar), `manteca` zu `PLUGINS_ENABLED` hinzufügen und `<gateway>/v1/local-payments/webhooks` beim Partner mit dem Geheimnis dieser Umgebung registrieren (sein `PATCH /crypto/v2/company`, `notificationInfo`). Das Gateway braucht eine schlüssellose Route genau für `POST /v1/local-payments/webhooks`, die den Body unverändert durchreicht; es darf nur die vier Webhook-Adressen des Partners zulassen (`18.229.68.94`, `15.229.180.233`, `177.71.146.43`, `18.230.111.80`).

## Plugins — Erweiterungen unter einem Slug

Andere Teams integrieren ihre Technologie als **Plugin** in diesen Service: ein Ordner
unter `plugins/`, bereitgestellt unter `/v1/plugins/<slug>/…`, der mit den Kunden,
Produkten und Payment Intents eines Tenants arbeitet, ohne je den Core direkt
anzufassen. Ziel ist, dass ein Plugin fehlerhaft sein kann — verbuggt, langsam, gierig
—, ohne dass der Core mit ihm fehlerhaft wird.

### Ein Plugin ist ein Ordner

Alle Plugins liegen in **einem einzigen Ordner**, `plugins/` im Wurzelverzeichnis
des Repositorys — die, die der Cosmos-Pay-Support ausliefert, und die, die ein Betreiber
installiert. Ein Plugin besteht aus drei lesbaren Dateien, und keines läuft, bevor sein
Slug in `PLUGINS_ENABLED` steht:

```
plugins/
  README.md
  example/
    plugin.json       what the plugin is, and what it may touch
    index.ts          what it does — plain TypeScript, no build step
    signature.json    who vouches for the two files above
  sub-rosa/           (the same three files)
```

`plugin.json` sagt, was das Plugin ist und was es anfassen darf — die Datei, die ein Reviewer und ein Tenant zuerst lesen:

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

`index.ts` ist der Code: normales TypeScript, beim Start des Service transpiliert. Sein einziger Import ist das SDK (`@/plugins/sdk`):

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

Zwei Plugins sind vorinstalliert, beide deaktiviert, bis `PLUGINS_ENABLED` sie aufführt:

| Slug | Was es tut | Capabilities | Egress |
| ---- | ---------- | ------------ | ------ |
| `example` | Referenz-Plugin: eine Zeitleiste von Notizen pro Payment Intent. Es nutzt eine Query, ein Command, ein Event und eine Tenant-Einstellung. Fang dort an | `payment_intents:read` | keine |
| `sub-rosa` | Private Angebotsanfragen (Sub Rosa, von seinen Mitwirkenden, vom Support geprüft): bindet eine RFQ an eine `ReceiptOnly`-Runde versiegelter Angebote von Sub Rosa auf Stellar, speichert das Ergebnis, das der Client des Händlers geprüft hat, und verknüpft den Payment Intent, der den gewählten Anbieter bezahlt | `payment_intents:read` | keine |

`sub-rosa` kann das Ledger nicht lesen, also prüft es selbst, was es kann: `itemRef`
wird als SHA-256 des kanonischen JSON der RFQ neu berechnet, die Runde muss auf dem
geprüften Sub-Rosa-Contract ihres Netzwerks liegen (im Code festgelegt), ein Ergebnis
wird erst nach der Commit-Frist angenommen, und der verknüpfte Payment Intent muss auf
Stellar und im Netzwerk der Runde liegen, zahlbar oder bezahlt sein und den
ausgewählten Anbieter bezahlen. Seine Schreibzugriffe sind Compare-and-Set, sodass
nicht zwei gleichzeitige Aufrufe beide ein Ergebnis speichern können. Sein
Kopfkommentar in `plugins/sub-rosa/index.ts` listet auf, was es ungeprüft übernimmt.

### Eines schreiben

```sh
npm run plugins -- new my-plugin          # plugins/my-plugin/ from a template
npm run plugins -- check my-plugin        # compile, load and validate it
PLUGINS_ENABLED=my-plugin PLUGINS_ALLOW_UNSIGNED=true npm run start:dev
npm run plugins -- sign my-plugin --key support.pem --key-id cosmos-support
```

`check` kompiliert das Plugin, führt jede Validierung aus, die der Server beim Start
ausführt, und gibt die Capabilities, `egress` und die Einstellungen so aus, wie der
Loader sie gelesen hat: Prüfe anhand dieser Liste. `PLUGINS_ALLOW_UNSIGNED=true` lässt
es unsigniert laufen, während du lokal arbeitest, und wird nur akzeptiert, wenn
`NODE_ENV` auf `development` oder `test` gesetzt ist und `STELLAR_NETWORK` nicht
`public` ist: Nicht gesetzt zählt nicht, denn ein Deployment kann Mainnet auch ohne
gesetztes `NODE_ENV` bedienen. Öffne einen Pull Request mit dem Ordner; nach dem
Review signiert der Support es, und es wird vorinstalliert ausgeliefert.

Was ein Reviewer liest, muss das sein, was läuft; deshalb lehnen der Start, `check`,
`sign` und `install` zwei Dinge ab: eine `plugin.json`, die einen Schlüssel in einem
Objekt zweimal aufführt (`JSON.parse` behält den letzten, ein Leser sieht den ersten),
und ein bidirektionales Steuerzeichen oder unsichtbares Zeichen irgendwo in einer der
beiden Dateien (Trojan Source); eine Byte-Order-Mark ist nur als erstes Zeichen einer
Datei erlaubt.

Signieren führt den Code des Plugins nie aus — nur `check` tut das, und die CI führt
es bei jedem Pull Request aus —, also kann ein Pull Request seinen Code nicht auf dem
Rechner ausführen lassen, der den Support-Schlüssel hält. Signiere, was Review und CI
bereits bestanden hat.

### Was ein Plugin erreichen kann und was nicht

Die Handler eines Plugins erhalten einen `PluginContext` und sonst nichts — kein
Prisma, keinen Nest-Provider, kein `process.env`, keinen Socket:

| `ctx.` | Erreicht | Begrenzt durch |
| ------ | -------- | -------------- |
| `storage` | die eigenen Datensätze des Plugins (`plugin_record`), nur für diese Installation: `get`, `put`, `delete`, `list` und `compareAndSet`, das nur schreibt, wenn der gespeicherte Wert noch dem entspricht, den das Plugin gelesen hat (`null`: nur wenn keiner existiert), in einer einzigen Anweisung | 16 KiB pro Wert, 10 000 Datensätze pro Installation |
| `core.customers`, `core.products` | auflisten / lesen / anlegen / ändern, über die eigenen Services und DTOs des Core | die gewährte Capability (`customers:read`, `customers:write`, …); Löschen gibt es nicht |
| `core.paymentIntents` | auflisten / lesen, nur lesend | `payment_intents:read`; nichts, was signiert oder Geld bewegt |
| `http` | HTTPS auf Port 443 zu den Hosts in `egress` | nur öffentliche Adressen (die SSRF-Regeln der Webhooks), Socket an die geprüfte Adresse gebunden, keine Redirects, 1-MiB-Antworten |
| `installation.config` | die Einstellungen des Tenants; geheime nur für diesen Aufruf entschlüsselt | — |

Was die Runtime bei jedem Aufruf garantiert:

- **Tenant-Isolation.** Der Kontext wird aus dem aufrufenden Consumer und seiner
  Installation gebaut; keine Methode nimmt eine Consumer- oder Installations-ID.
- **Projektionen, keine Zeilen.** Lesezugriffe auf den Core liefern eine feste
  Projektion — kein `consumerId`, kein `xdr`/`uri`, keine Provider-Payloads —, kopiert
  und eingefroren.
- **Die Validierung des Core gilt weiter.** Schreibzugriffe laufen durch dieselben DTOs
  wie die HTTP-Routen; unbekannte Felder werden abgelehnt.
- **Queries können nicht schreiben.** Eine Query ist mit `plugins:read` aufrufbar, daher
  lehnt darin jeder Storage- und Core-Schreibzugriff ab.
- **Budgets.** 10 s pro Aufruf, 200 Kontext-Aufrufe, 64 KiB Eingabe, 256 KiB Ausgabe.
  Läuft die Zeit ab, erhält der Aufrufer `504 plugin_failed` und der Kontext wird
  widerrufen, sodass weiterlaufende Arbeit danach nicht mehr schreiben kann.
- **Nebenläufigkeit.** Ein Aufruf hat höchstens 4 Kontext-Aufrufe gleichzeitig offen;
  die übrigen warten, bis sie an der Reihe sind, sodass ein `Promise.all` über den
  Storage nicht den Datenbank-Pool belegen kann. Ein Prozess führt höchstens 16 Aufrufe
  gleichzeitig aus, ein Consumer höchstens 4 Aktionen: Darüber hinaus antwortet die
  Aktion `429 rate_limited` mit `Retry-After: 1`. Ein Event wartet stattdessen auf einen
  freien Platz, da niemand da ist, der es erneut versucht,
  aber innerhalb des Anteils seines Consumers: höchstens 2 laufend und 200 wartend; darüber
  hinaus wird es verworfen und geloggt, sodass der Ansturm eines Tenants hinter sich selbst wartet.
  Kontext-Aufrufe werden beim Eintreffen gezählt und auf ihre Größe geprüft, bevor
  irgendetwas geparst wird (512 KiB pro Kontext-Aufruf, 1 MiB wartend pro Aufruf), und der
  erste Kontext-Aufruf, der ein Budget überschreitet, beendet den Aufruf sofort. Die
  Storage- und Core-Aufrufe aller Plugins teilen sich höchstens 5 Datenbankverbindungen,
  ein Viertel des Pools.
- **Fehler bleiben eingegrenzt.** Ein `PluginError` wird zu `400 plugin_rejected` mit
  seiner Meldung; alles andere zu `502 plugin_failed`, geloggt und nie zurückgegeben.
  Ein Plugin, das bei einem Event scheitert, stört weder den Webhook dieses Events noch
  andere Plugins.
- **Isolation.** Plugin-Code läuft nie in diesem Prozess. Jeder Aufruf erhält einen
  frischen V8-Isolate (`isolated-vm`) ohne Node darin — kein `process`, `require`,
  Netzwerk, Dateisystem oder Timer —, einen Heap von 32 MB und einen eigenen Thread.
  Sein einziger Weg nach draußen ist eine Brücke, die die obigen Kontext-Methodennamen
  mit JSON-Kopien hin und zurück annimmt; kein Objekt dieses Prozesses erreicht ihn je,
  also findet Code, der ausbrechen will, nichts zum Hochklettern. Die Transferoptionen
  der Brücke sind eingefrorene Objekte ohne Prototyp, sodass ein Plugin, das in
  `Object.prototype` schreibt, nicht ändern kann, wie eine Antwort hinübergelangt.
  Jeder Aufruf kompiliert, lädt und führt das Plugin, die oberste Ebene eingeschlossen,
  auf dem Thread des Isolates aus: Plugin-Code blockiert nie die Event-Loop dieses
  Prozesses. Endet das Budget,
  wird der Isolate verworfen, was das Plugin stoppt, wo immer es ist — eine synchrone
  Schleife eingeschlossen —, und nichts, was es im Speicher hielt, überlebt bis zum
  nächsten Aufruf, auch nicht bis zu dem eines anderen Tenants. Zusätzlich erlaubt
  ESLint `plugins/**/*.ts` nur den Import des SDK.

### Wer für ein Plugin bürgt

Ein Plugin läuft nur, wenn ein vertrauenswürdiger Schlüssel genau seine `plugin.json`
und seine `index.ts` unter seinem Slug und seiner Version signiert hat
(`signature.json`). Ändere ein Zeichen Code oder eine Capability, und die Signatur
schlägt fehl — der Start bricht ab. Die Formatierung von `plugin.json` und Zeilenenden
zählen nicht als Änderung.

- **Vom Support vorinstalliert.** Die öffentlichen Schlüssel des Supports stehen im Code
  (`PLUGIN_SUPPORT_KEYS`), daher lädt ein vom Support signiertes und in `plugins/`
  eingechecktes Plugin auf jedem Deployment ohne Konfiguration. `plugins/` steht in
  `.github/CODEOWNERS`, und die CI prüft, dass jeder Ordner darin signiert und gültig
  ist.
- **Von Hand installiert.** Alles andere wird aus einer Registry installiert — einem
  beliebigen statischen HTTPS-Host — und muss vom Support oder von einem Schlüssel aus
  `PLUGINS_TRUSTED_KEYS` signiert sein:

```sh
npm run plugins -- install acme@1.0.0 --registry https://plugins.example.com
# then add "acme" to PLUGINS_ENABLED and restart
```

Der Registry wird nicht vertraut: `install` prüft die Signatur, bevor etwas geschrieben
wird, und der Server prüft sie bei jedem Start erneut. `install` liest jede Datei mit
einer Größenobergrenze, während sie eintrifft, und ersetzt ein installiertes Plugin
nicht durch eine ältere Version (eine Registry, die einen Fix zurückrollt), sofern
nicht `--allow-downgrade` angegeben ist.

### Installieren heißt zustimmen

Ein Plugin läuft für einen Tenant erst, nachdem dieser es mit
`PUT /v1/plugins/{slug}/installation` installiert und `grantCapabilities` genau gleich
der Liste in `plugin.json` sendet — keine Teilmenge, keine Obermenge
(`400 plugin_consent_mismatch`). Deklariert eine spätere Version mehr, behält die
Installation ihre alte Zustimmung, und jede Aktion antwortet `409 plugin_not_installed`,
bis der Tenant erneut installiert (`installation.pendingCapabilities` zeigt den
Unterschied). Deinstallieren löscht alle Datensätze des Plugins für diesen Tenant. Als
`secret` markierte Einstellungen werden mit `PLUGINS_SECRET` versiegelt und nie
zurückgegeben.

### Plugin-Routen

| Methode | Pfad | Zweck |
| ------- | ---- | ----- |
| GET | `/v1/plugins` | Die Plugins dieses Deployments, mit den Installationen des Aufrufers |
| GET | `/v1/plugins/{slug}` | Ein Plugin: Capabilities, Egress, Einstellungen, Aktionen, Installation |
| PUT | `/v1/plugins/{slug}/installation` | Installieren, erneut zustimmen oder umkonfigurieren |
| DELETE | `/v1/plugins/{slug}/installation` | Deinstallieren und die Datensätze des Plugins löschen |
| POST | `/v1/plugins/{slug}/queries/{action}` | Eine nur lesende Aktion ausführen (`plugins:read`) |
| POST | `/v1/plugins/{slug}/commands/{action}` | Eine schreibende Aktion ausführen (`plugins:write`) |

Keine Plugin-Route lässt den gemeinsamen öffentlichen API-Key zu: Ein Plugin handelt
auf den Daten genau eines Tenants. Die beiden Aktionsrouten teilen sich ein Budget von
120 Anfragen pro Minute und Consumer, und höchstens 4 Aktionen eines Consumers (16 im
Prozess) laufen gleichzeitig.

### Native Plugins: BlindPay und DeFindex

Manche Integrationen sind nicht die Chain selbst — ein Fiat-Anbieter, ein
DeFi-Protokoll — und brauchen, was die Sandbox absichtlich verweigert: eigene
Tabellen, eingehende Webhooks, deploymentweite Zugangsdaten. Das sind **native
Plugins**: Nest-Module, die unter `src/native-plugins/<slug>/` in den Dienst
kompiliert und über dieselbe Liste `PLUGINS_ENABLED` wie isolierte Plugins
eingeschaltet werden.

| Slug | Was es ausliefert |
| ---- | ----------------- |
| `blindpay` | KYC, Onramp, Offramp, den BlindPay-Webhook, seine `/v1/admin`-Routen (`receivers`, `payins`, `payouts`) und den Abschnitt `fiat` der Admin-Übersicht |
| `defindex` | `/v1/defindex` — DeFindex-Vaults auf Stellar |
| `eldorado` | `/v1/onramp/p2p` und `/v1/offramp/p2p`: Tokens auf jeder Chain, die der P2P-Marktplatz von El Dorado listet, mit Landeswährung gekauft und gegen sie verkauft; Zahlungsanforderungen per QR-Code, bezahlt über das schlüssellose `/v1/payment-links/fiat/{id}`; der Order-Webhook des Marktplatzes |
| `koywe` | `/v1/onramp/transfer/account` und das schlüssellose `/v1/payment-links/fiat/{id}/transfers`: Zahlungsanforderungen, per Banküberweisung in ARS auf das eigene Konto des Verkäufers beim Banküberweisungspartner bezahlt und in den Token der Anforderung umgewandelt; der Webhook des Partners. Braucht `eldorado` |
| `manteca` | `/v1/local-payments/verification` und `/v1/local-payments/ramps`: die Identitätsprüfung des Kontoinhabers beim regionalen Zahlungspartner Käufe und Verkäufe von USDC und USDT gegen Landeswährung in Lateinamerika sowie `/v1/local-payments/qr-payments`, mit dem Stablecoin bezahlte QR-Codes von Händlern sowie `/v1/local-payments/accounts`, eigene Bankkonten der Person in Landeswährung; der Webhook des Partners |
| `trustless-work` | `/v1/protected-payments`, das schlüssellose `/v1/protected-payment-links` und `/v1/admin/protected-payments`: geschützte Zahlungen auf Trustless Work (Stellar) |

- **Nicht aufgeführt, nicht vorhanden.** Ein natives Plugin, das `PLUGINS_ENABLED`
  nicht nennt, wird nie instanziiert: seine Routen antworten mit 404, seine Jobs
  starten nie und seine Variablen werden nicht validiert. Der Start warnt, wenn seine
  Schlüssel gesetzt sind, sein Slug aber nicht.
- **Der Kern importiert nie ein Plugin.** Der Lint verweigert `@/native-plugins/*`
  überall in `src/` außer in `src/native-plugins/native-plugins.module.ts` und
  verweigert, dass ein Plugin ein anderes importiert. Wo der Kern Daten eines Plugins
  braucht — die Admin-Übersicht —, stellt er einen Erweiterungspunkt
  (`AdminExtensions`) bereit, in den sich das Plugin einträgt.
- **Weder isoliert noch pro Mandant.** Ein natives Plugin ist geprüfter Code mit den
  Rechten des Kerns; es wird nicht pro Mandant installiert, und seine Routen behalten
  ihre eigenen Scopes (`kyc:*`, `onramp:*`, `offramp:*`, `liquidity:*`). Ein
  isoliertes Plugin darf keinen nativen Slug verwenden.
- **Der OpenAPI-Vertrag dokumentiert die Routen jedes nativen Plugins**, ob
  eingeschaltet oder nicht: `openapi:generate` schaltet alle ein.
- **Der Submit von DeFindex leitet nur weiter, was seine eigenen Builds
  ausgegeben haben.** Ein Einzahlungs- oder Auszahlungs-Build prüft, dass der
  Umschlag, den DeFindex zurückgibt, genau der angefragte Aufruf ist (Quelle
  `caller`, ein Aufruf des Vaults mit den angefragten Beträgen oder Anteilen), und
  speichert ihn in `defindex_transaction` für den Consumer und das Netzwerk des
  Keys, bis seine Zeitgrenzen schließen (höchstens 15 Minuten).
  `POST /v1/defindex/submit` hasht den signierten Umschlag und leitet ihn nur
  weiter, wenn er eine dieser Zeilen ist; vorher leitete er jede signierte
  Transaktion weiter. Jede wird einmal weitergeleitet: Die Antwort von DeFindex wird
  gespeichert und jedem späteren Submit zurückgegeben. Keine DeFindex-Route lässt den
  gemeinsamen öffentlichen Key zu: Der Earn-Bildschirm der Wallet ruft sie mit dem
  eigenen Key des angemeldeten Kontos auf.
- **Auch geschützte Zahlungen unterliegen der Regel von DeFindex**: Jeder Umschlag,
  den Trustless Work baut, wird geprüft, bevor er gespeichert oder signiert wird, und
  ihre Submits leiten nur diese Zeilen weiter
  (siehe *Geschützte Zahlungen (Trustless Work)*). Ihre Käufer-Routen sind die
  einzige Routengruppe eines nativen Plugins, die keinen API-Key verlangt.

## Upgrade — Breaking Changes und Deploy-Hinweise

### Beträge, die Stellar nicht tragen kann: `400` statt `500` oder `201`

- **`POST /v1/payment-intents/tx` und `/pay` auf Stellar lehnen `amount: "0"` und alles über `922337203685.4775807` mit `400 invalid_amount` ab**, ebenso eine aufgeschlagene Händlergebühr (`paidBy: payer`), die die Summe darüber hebt. Bisher antwortete `/tx` mit `500`, und `/pay` speicherte die Zahlungsabsicht (`201`) als Link, den niemand bezahlen konnte. Für einen offenen Betrag lassen Sie `amount` weg.
- **Swaps, Liquiditätspools und private Zahlungen** antworten oberhalb dieser Grenze mit demselben `400`, wo sie bisher mit `500` antworteten. Keine Migration, keine neue Variable und kein neuer Fehlercode.

### Source-Flows der Wallet melden zuerst ab: ein Schritt in Authentik

- **Binde die User-Logout-Stage `cosmos-wallet-source-logout` zuerst (order 0) in `wallet-source-google` und `wallet-source-github`**: Importiere Abschnitt 5 von `deploy/authentik/wallet-sign-in.yaml` erneut; er legt die Stage und beide Bindings an und ändert sonst nichts. Ohne sie wird in einem bei Authentik angemeldeten Browser ein Google- oder GitHub-Konto, das noch niemand verknüpft hat, mit dem angemeldeten Nutzer verknüpft: Die App erhält dessen Identität, oder der Callback der Source antwortet 500, wenn der Nutzer schon ein Konto dieser Source hat.
- **Apps mit eigenem Client** (`wallet-source-wa-<app>-<method>`) erhalten die Stage beim nächsten `PUT /v1/wallet-apps/{id}/oauth/{method}`. Keine Route, Antwort, Migration oder Variable ändert sich.

### Wallet-Apps auf den Seiten des Anbieters: eine neue Leseroute

- **Neue Route `GET /v1/wallet/auth/oauth/session/{state}/app`** (`payments:read`, der geteilte öffentliche Schlüssel darf sie aufrufen): die Wallet-App, zu der eine offene OAuth-Anmeldung gehört, ihr Name und ihr Logo zu den Bedingungen der Code-E-Mail (sonst ist `app` null). Keine Migration, keine neue Variable, und keine bestehende Antwort ändert sich.
- **Das Gateway braucht nichts Neues**: Sie läuft über die Wallet-Route (`/v1/wallet/*`, CORS für jeden Origin). Das Authentik-Theme des Betreibers ruft sie von der Flow-Seite auf, um die App neben Cosmos zu zeigen; ein Theme, das das nicht tut, lässt die Seiten, wie sie waren.

### Logos von Wallet-Apps in der Anmelde-E-Mail: eine Migration und ein Domain-Nachweis

- **Die Migration `20261216150000_wallet_app_logo_proof`** fügt `wallet_app` zwei nullable Spalten hinzu (`logoVerifiedOrigin`, `logoVerifiedAt`); nichts Bestehendes wird umgeschrieben. Führe `migrate deploy` aus, bevor der neue Build ausliefert.
- **Die E-Mail mit dem Anmeldecode kann das Logo einer App neben ihrem Namen zeigen**, erst wenn die Domain des Logos `/.well-known/cosmos-pay.json` mit der ID der App in `walletApps` ausliefert und die App mit diesem Logo gespeichert wird (`PATCH /v1/wallet-apps/{id}` mit `logoUrl`). Das Speichern liest die Datei so, wie ein Webhook erreicht wird: nur öffentliche Adressen, keine Weiterleitung, höchstens 5 s und 16 KiB, und eine nicht lesbare Datei lässt nur das Logo aus der E-Mail weg. Vorher gespeicherte Apps zeigen keins in der E-Mail, bis sie erneut gespeichert werden.
- **Neues Antwortfeld `logoInEmail`** (Boolean) an jeder Wallet-App. Keine neue Route, kein neuer Scope, kein neuer Fehlercode.

### Wallet-Apps auf jedem Netzwerk: keine Migration

- `chains` einer `isolated` Wallet-App, und `chain` auf `POST /v1/wallet/auth/finish`, `PUT /v1/wallet/backup`, `PUT /v1/wallet/addresses` und `POST /v1/wallet/auth/token` mit ihrem `X-Cosmos-App`, nehmen jedes Netzwerk an, auf dem Zahlungslinks abgewickelt werden, außer Aleo. Die Chain-Spalten sind Text: nichts wird migriert. Ohne `X-Cosmos-App` und in `chains` einer `shared` App werden wie bisher nur `stellar`, `solana`, `monad` und `arc` angenommen (`400 validation_failed`).
- Eine Wallet-Signatur darf bis zu 256 Zeichen lang sein (bisher 200), wegen der Form `<public key hex>:<signature hex>`.
- Neue Abhängigkeiten: `@scure/base` und `@scure/starknet` (MIT), auf den bereits installierten `@noble/curves` und `@noble/hashes`.

### Plattform-Metriken: ein neues Modul, drei Tabellen und ein standardmäßig aktiver Job

- **Die Migration `20261209000000_platform_metrics`** legt `platform_metric_daily`, `platform_metric_cursor` und `platform_metric_snapshot` an, drei neue, leere Tabellen; nichts Bestehendes wird umgeschrieben. `migrate deploy` ausführen, bevor der neue Build bedient.
- **Der Job ist standardmäßig an** (`PLATFORM_METRICS_ENABLED=false` stoppt ihn). Sein erster Lauf füllt 2026 aus der Datenbank, dem XLM-Preis und der Paket-Registry nach; der Scan der Stellar-Wallets liest höchstens 1500 Horizon-Seiten pro Lauf (etwa ein Request pro Wallet und Tag plus einer pro 200 Operationen) und holt daher über mehrere Läufe auf. Das `coverage` der Übersicht zeigt, wo jede Quelle steht. Siehe *Plattform-Metriken*.
- **Web-Traffic braucht `PLATFORM_METRICS_CLOUDFLARE_API_TOKEN`**, ein Cloudflare-API-Token mit Zone > Analytics > Read auf `PLATFORM_METRICS_CLOUDFLARE_ZONES` (plus Zone > Zone > Read für eine nur per Name angegebene Zone). Ohne es bleiben die `web`-Kennzahlen aus, und sonst ändert sich nichts.
- **Die Bereinigungen von Zugriffslog und Aktivität können bis zu 7 Tage länger aufbewahren**, solange der Job einen Tag nicht gezählt hat.
- **Neue Konsolen-Routen** `GET /v1/admin/metrics/summary` und `GET /v1/admin/metrics/daily`, hinter demselben Guard und demselben Lese-Audit wie der Rest von `/v1/admin`. Kein neuer Scope und kein neuer Fehlercode.

### Wallet-Adressen: eine neue Route und eine neue Tabelle

- **Die Migration `20261208230643_wallet_account_addresses`** legt `wallet_account_address` an, eine neue, leere Tabelle; nichts Bestehendes wird umgeschrieben. `migrate deploy` ausführen, bevor der neue Build bedient.
- **Neue Route `PUT /v1/wallet/addresses`** (`payments:write`, gemeinsamer öffentlicher Key zugelassen, optional `X-Cosmos-App`, Budget `wallet-addresses`: 20 alle zehn Minuten pro Client-Adresse): siehe *Die Adressen eines Wallets auf jeder Chain*. Keine neue Variable und kein neuer Fehlercode; die Route mit Schlüssel des Gateways bedient sie bereits.

### Cosmos Explorer: Wallets und Aktivität der angemeldeten Person

- **Neue Route `GET /v1/explorer/account`** (`@Public()`, Budget `explorer:account`: 300 pro Minute pro Client-Adresse) für den Server des Cosmos Explorers. Sie nimmt keinen API-Key: ihre Autorität ist das eigene OIDC-Access-Token des Explorers in `Authorization: Bearer`, hier geprüft (nur RS256, ein Schlüssel, den das JWKS des Issuers veröffentlicht, exaktes `iss`, `aud` gleich `EXPLORER_OIDC_CLIENT_ID`, `exp` und `nbf` mit 30 s Toleranz). Sie antwortet mit `Cache-Control: no-store`, `wallets` (die Wallets des Cosmos-Wallet-Kontos, eines pro Netzwerk und Adresse) und `activity` (seine letzten 50 Ereignisse). Neue Fehlercodes: `invalid_token` (401, für jedes Problem mit dem Token, ohne Details) und `explorer_link_disabled` (503).
- **Das Konto wird über die E-Mail des Tokens gefunden, und nur, wenn das Token `email_verified: true` sagt.** Jedes andere Token, so echt es auch ist, bekommt leere Listen; es gibt keinen Ausweichweg. Aktivität ist nur, was der eigene Consumer des Kontos (`cosmos_wallet_<id>`) geschrieben hat: Swaps auf jeder Chain, Cross-Chain-Swaps, USDT0-Transfers, Payment Intents, Liquiditätsoperationen, die P2P-Sitzungen, die es geöffnet hat, und seine geschützten Zahlungen. Zeilen anderer Consumer, die nur eine seiner Adressen nennen, bleiben draußen, denn jeder kann eine Adresse eintippen.
- **Aus, bis konfiguriert:** `EXPLORER_OIDC_ISSUER` und `EXPLORER_OIDC_CLIENT_ID` zusammen setzen. Der Server des Explorers ruft den Dienst direkt auf, daher kommt keine Gateway-Route hinzu; er sollte die Adresse des Besuchers in `X-Forwarded-For` mitschicken, sonst teilen sich alle Besucher das Budget des Explorer-Hosts. Keine Migration.

### Verkettete Routen: eine einzige Provision, eine neue Tabelle

- **Die Migration `20261208000000_route_leg`** legt `route_leg` an. `migrate deploy` ausführen, bevor der neue Build bedient.
- **Neue optionale Felder, ohne sie ändert sich nichts:** `routeLeg` auf `POST /v1/cctp/quote`, `POST /v1/usdt0/quote` und `POST /v1/cross-chain-swaps/quote`; `routeAfter` auf `POST /v1/cctp/transfers`, `POST /v1/usdt0/transfers` und `POST /v1/cross-chain-swaps`, die dann keine Provision berechnen (siehe *Verkettete Routen: eine einzige Provision*). Neuer Fehlercode `route_leg_refused` (400, 409).

### USDC-Brücke: ein neues Modul, keine Tabelle

- **Neue Routen** (`swaps:read` / `swaps:write`, der geteilte öffentliche Schlüssel ist zugelassen): `GET /v1/cctp/routes`, `POST /v1/cctp/quote`, `POST /v1/cctp/transfers`, `POST /v1/cctp/transfers/submit` und `GET /v1/cctp/transfers/{hash}`. Neue Budgets: `cctp:quote` (60 pro Minute), `cctp:create` und `cctp:submit` (20 pro Minute), `cctp:status` (120 pro Minute).
- **Keine Migration, nichts zu konfigurieren:** `CCTP_IRIS_API_URL` und `CCTP_IRIS_TIMEOUT_MS` sind optional, und die bestehende Gateway-Route bedient `/v1/cctp/*` bereits. Die Plan-Kommission geht an `STELLAR_SWAP_FEE_WALLET`, das USDC vertrauen muss; sonst antwortet ein Transfer mit Kommission `503 misconfigured`.

### Wallet-Apps: ein neues Modul, vier Tabellen, Konten pro Realm und zwei neue Scopes

- **Die Migration `20261206200000_wallet_apps`** legt `wallet_app` und `wallet_app_user` an, fügt `realm` (Standard `cosmos`) zu `wallet_account`, `wallet_auth_handshake` und `wallet_login_code` hinzu und ersetzt die eindeutige E-Mail von `wallet_account` durch ein eindeutiges `(realm, email)`. Jede bestehende Zeile landet im Realm des Cosmos Pay Wallet; sonst wird nichts umgeschrieben. **Die Migration `20261206230000_wallet_app_review_keys_oauth`** fügt `wallet_app` die Prüfspalten hinzu, legt `wallet_app_key` (höchstens ein aktiver Schlüssel pro App, ein partieller eindeutiger Index) und `wallet_app_oauth_client` an und setzt jede bestehende `shared`-App auf `pending`. **Die Migration `20261207000000_wallet_app_chains`** fügt `wallet_app` die Spalte `chains` hinzu (Standard `{stellar}`, sodass jede bestehende App die Stellar-Wallets behält, die sie hatte). Führen Sie `migrate deploy` aus, bevor die neue Version ausliefert.
- **Für das Cosmos Pay Wallet ändert sich nichts:** Ohne `X-Cosmos-App` bleiben jede Route, jede Herausforderung und jede Antwort gleich.
- **Neue Routen:** `POST` und `GET /v1/wallet-apps`, `GET`, `PATCH` und `DELETE /v1/wallet-apps/{id}`, `GET /v1/wallet-apps/{id}/users`, `POST /v1/wallet-apps/{id}/review`, `GET /v1/wallet-apps/{id}/keys`, `POST /v1/wallet-apps/{id}/keys/rotate` und `PUT` und `DELETE /v1/wallet-apps/{id}/oauth/{method}` (`wallet-apps:*`), die schlüssellose `GET /v1/wallet-apps/jwks/{id}` (Budget `wallet-app-jwks`, 120 pro Minute pro Client-Adresse) und `POST /v1/wallet/auth/token` (`payments:write`, gemeinsamer öffentlicher Key, Budget `wallet-app-token`, 30 alle zehn Minuten). Die Anmelderouten nehmen einen optionalen Header `X-Cosmos-App` an, und `finish` in einer App antwortet mit `userId` und `identityToken` statt mit Keys. Neue Fehlercodes: `wallet_app_unavailable` und `wallet_app_chain_not_allowed` (400), `wallet_app_origin_not_allowed`, `wallet_app_organization_required` und `wallet_app_not_approved` (403), `wallet_app_limit` (409).
- **`shared`-Apps warten auf einen Betreiber.** Die Plattform-Konsole prüft sie unter `GET /v1/admin/wallet-apps`, `POST /v1/admin/wallet-apps/{id}/approve` und `POST /v1/admin/wallet-apps/{id}/reject` (auditiert als `walletApps.approve` / `walletApps.reject`); bis zur Genehmigung antworten die Anmelderouten mit `403 wallet_app_not_approved`.
- **Die Scopes `wallet-apps:read` und `wallet-apps:write` sind neu.** Bestehende Keys haben sie nicht und erhalten `insufficient_scope`; vergeben Sie sie über die Entwicklerplattform. Das Register braucht außerdem `X-Consumer-Org`, das das Gateway aus den Metadaten eines Organisations-Keys setzt.
- **Schlüssel pro App, versiegelt mit `WALLET_BACKUP_ENCRYPTION_KEY`:** Der Signaturschlüssel jeder App ist zufällig und wird damit versiegelt gespeichert, und `iss` ist `WALLET_AUTH_PUBLIC_BASE_URL`; fehlt eine der beiden Variablen, antworten der Schlüsselsatz sowie `finish` und die Token-Erneuerung einer App mit `503 misconfigured`. Nach einer Rotation von `WALLET_BACKUP_ENCRYPTION_KEY` versiegelt `npm run backups:reencrypt` die App-Schlüssel zusammen mit den Backups neu; entfernen Sie den alten Schlüssel erst dann aus `WALLET_BACKUP_ENCRYPTION_PREVIOUS_KEYS`, wenn der Lauf keinen Fehler meldet, sonst kann keine App ein Identitäts-Token signieren.
- **Neue Variable `WALLET_AUTH_AUTHENTIK_API_TOKEN`:** ein Authentik-API-Token, das Sources, Flows und Stages verwalten darf, nötig für die eigene Google- und GitHub-Anmeldung einer App (es braucht `WALLET_AUTH_OIDC_ISSUER`, und ein Wiederherstellungsserver lehnt es ab). Ohne dieses Token antwortet das Speichern des OAuth-Clients einer App mit `503 misconfigured`, und Apps melden ihre Nutzer über die Google- und GitHub-Sources des Deployments an; alles andere funktioniert.
- **Gateway:** Legen Sie eine schlüssellose Präfix-Route für `GET /v1/wallet-apps/jwks/*` an, und liefern Sie `/v1/wallet/*` mit einer CORS-Richtlinie aus, die die Origins der Apps zulässt (jeder Origin, ohne Credentials) und die Header `X-Cosmos-App` und `X-Wallet-Session` erlaubt (siehe *Wallet-Apps: Anmeldung für Ihre eigenen Nutzer*).

### Mail: nur noch SMTP, die Resend-API entfällt

- **`MAIL_RESEND_API_KEY` wird nicht mehr gelesen.** Jede E-Mail dieses Dienstes (Anmeldecodes der Wallet, Wiederherstellungscodes, Alias-Wiederherstellung, Zahlungsbelege) geht über SMTP raus (`MAIL_SMTP_HOST`, `MAIL_SMTP_PORT`, `MAIL_SMTP_SECURE`, `MAIL_SMTP_USER`, `MAIL_SMTP_PASS`). In Produktion ist das der eigene reine Versand-Mailserver von Cosmos (Postfix mit DKIM) auf demselben Host, also ohne Versandkontingent eines Dritten; die eigenen Limits jeder Tür bleiben.
- **Stellen Sie die Umgebung vor dem Deploy um.** Die heute laufende Version sendet bereits über SMTP, wenn `MAIL_RESEND_API_KEY` nicht gesetzt ist: Setzen Sie `MAIL_SMTP_*` und das neue `MAIL_FROM`, entfernen Sie `MAIL_RESEND_API_KEY` im Haupt-Deployment und auf beiden Wiederherstellungsservern, starten Sie sie neu und deployen Sie erst dann diese Version. Ein Deployment, das noch `MAIL_FROM` mit nur `MAIL_RESEND_API_KEY` hat, startet nicht und nennt die Variable.
- **Fehlgeschlagene Sendungen werden nur als `smtp failed: <code> <reply code>` protokolliert**: Der Text des SMTP-Servers kann die Adresse des Empfängers enthalten.

### Checkout-Sessions: ein neues Modul, eine Tabelle und zwei Webhook-Ereignisse

- **Die Migration `20261203230000_checkout_sessions`** legt `checkout_session` an und hängt `CHECKOUT_SESSION_COMPLETED` und `CHECKOUT_SESSION_EXPIRED` an `WebhookEventType` an.
- **Neue Routen:** `POST /v1/checkout/sessions`, `GET /v1/checkout/sessions`, `GET /v1/checkout/sessions/{id}` und `POST /v1/checkout/sessions/{id}/expire` (`payments:*`), sowie die schlüssellose `GET /v1/payment-links/checkout-sessions/{id}` (Budget `payment-links-checkout:read`, 60 pro Minute), bedient von der bereits vorhandenen schlüssellosen Route `/v1/payment-links/*`.
- **Nichts zu konfigurieren**: Der Durchlauf läuft im Takt des Observers (`OBSERVER_ENABLED`, `OBSERVER_INTERVAL_MS`).

### Lokale Zahlungen: lokale Konten, und zwei Tabellen

- **Die Migration `20261203210000_local_payments_accounts`** legt `local_payments_account` und `local_payments_account_transfer` an. Nur neue Tabellen.
- **Neue Routen** (Plugin `manteca`): `POST /v1/local-payments/accounts`, `GET /v1/local-payments/accounts`, `GET /v1/local-payments/accounts/{id}` und `GET /v1/local-payments/accounts/{id}/transfers`, unter den Scopes `onramp:*`. Neuer Fehlercode: `local_account_exists` (409). Neues Budget: `local-payments:accounts` (5 pro Minute).
- **Bitten Sie den Partner, die Ereignisse der Konten** (`VIRTUAL_ACCOUNT_STATUS_UPDATE`, `VIRTUAL_ACCOUNT_TRANSFER_STATUS`, `VIRTUAL_ACCOUNT_TRANSFER_REVERTED`) an den bereits registrierten Webhook zu senden, unter demselben Secret. Ohne sie wird ein Konto beim Lesen trotzdem aktiv, aber keine Überweisung wird gelistet.

### Lokale Zahlungen: QR-Zahlungen, und eine Tabelle

- **Die Migration `20261203180000_local_payments_qr_payments`** legt `local_payments_qr_payment` an. Nur eine neue Tabelle.
- **Neue Routen** (Plugin `manteca`): `POST /v1/local-payments/qr-payments/preview`, `POST /v1/local-payments/qr-payments/{id}/pay`, `GET /v1/local-payments/qr-payments` und `GET /v1/local-payments/qr-payments/{id}`, unter den Scopes `offramp:*`. Neue Fehlercodes: `payment_destination_invalid` (400), `payment_lock_expired` (409), `amount_required` (422). Neue Budgets: `local-payments:qr-preview` (20 pro Minute) und `local-payments:qr-pay` (10).
- **Nichts zu konfigurieren**; das `PAYMENT_REFUND` des Partners kommt am bereits registrierten Webhook an. Ob eine Zahlung auf eine Einzahlung wartet, ist eine Einstellung des Partners für die Firma: Bitten Sie ihn, die Einzahlungsstufe für Self-Custody-Wallets einzuschalten.

### Lokale Zahlungen: Käufe und Verkäufe, und eine Tabelle

- **Die Migration `20261203150000_local_payments_ramps`** legt `local_payments_ramp` an. Nur eine neue Tabelle.
- **Neue Routen** (Plugin `manteca`): `GET /v1/local-payments/ramps/quote`, `POST` und `GET /v1/local-payments/ramps`, `GET /v1/local-payments/ramps/{id}`. Kein neuer Fehlercode: Eine Rampe, bevor die Prüfung `active` ist, ergibt `409 verification_required`. Neue Budgets: `local-payments:ramps` (10 pro Minute) und `local-payments:ramp-quotes` (60).
- **Nichts zu konfigurieren** über die vorhandenen Variablen des Plugins hinaus; das `SYNTHETIC_STATUS_UPDATE` des Partners kommt am bereits registrierten Webhook an.

### Lokale Zahlungen: ein neues natives Plugin und zwei Tabellen

- **Die Migration `20261203120000_local_payments_verification`** legt `local_payments_verification` und `local_payments_webhook_event` an. Nur neue Tabellen.
- **Neue Routen** (Plugin `manteca`): `GET` und `POST /v1/local-payments/verification`, `POST /v1/local-payments/verification/documents` und `POST /v1/local-payments/webhooks`. Neue Fehlercodes: `identity_refused` (400), `verification_exists`, `verification_required` und `identity_in_use` (409), `local_payments_unavailable` (503). Neue Budgets: `local-payments:verification` (5 pro Minute) und `local-payments:documents` (10).
- **Aus, bis es konfiguriert ist:** `manteca` zu `PLUGINS_ENABLED` hinzufügen, die `MANTECA_*`-Variablen jeder Umgebung setzen, die Gateway-Route anlegen und den Webhook registrieren (siehe *Lokale Zahlungen in Lateinamerika*).

### Anforderungen, die auf der Seite des Zahlenden über den P2P-Marktplatz bezahlt werden (direkt)

- **Die Migrationen `20261113120000_p2p_direct_orders` und `20261124120000_p2p_direct_processing_deadline`** fügen `p2p_payment_request` die nullable Spalten `processingSessionId` und `processingUntil` hinzu (mit einem Index auf `status, processingUntil`); nichts wird umgeschrieben. Vor dem neuen Build `migrate deploy` ausführen.
- **Zahlungsanforderungen (additiv):** `p2pDirect` in den Ansichten des Verkäufers und des Zahlenden. `processing` kann jetzt auch heißen, dass der Zahlende eines direkten Auftrags angegeben hat, überwiesen zu haben: Sie wird `paid`, wenn der Auftrag abgeschlossen wird, oder wieder `open`, wenn er abgebrochen wird.
- **Neue schlüssellose Routen** unter `/v1/payment-links/fiat/{id}/direct/`: `login`, `login/verify`, `kyc`, `kyc/details`, `kyc/phone`, `accounts`, `orders`, `orders/{orderId}`, `orders/{orderId}/paid` und `orders/{orderId}/cancel`. Neue Fehlercodes: `session_expired` (401), `invalid_email`, `invalid_code`, `invalid_phone`, `invalid_account`, `invalid_cbu`, `invalid_bank` und `rejected` (400), `kyc_required`, `too_many_orders`, `order_not_payable` und `order_not_cancellable` (409), `p2p_unavailable` und `no_sellers` (503). Neue Budgets: `payment-links-fiat:direct-login` (5 pro Minute pro Client-Adresse), `payment-links-fiat:direct-verify` (10), `payment-links-fiat:direct-read` (30) und `payment-links-fiat:direct-write` (30), dazu `payment-links-fiat:direct-login-email` (5 pro Stunde pro E-Mail-Adresse) und `payment-links-fiat:direct-login-request` (20 alle zehn Minuten pro Zahlung).
- **Ein direkter Auftrag ist eine Sitzung des Verkäufers** (`GET /v1/onramp/p2p/sessions`), deren `widgetUrl` die eigene Seite der Anforderung ist, da es kein Fenster gibt.
- **Aus, bis konfiguriert:** `ELDORADO_API_REFERRAL_ID` und `P2P_DIRECT_SESSION_SECRET` setzen (mit `ELDORADO_CLIENT_ID`). **Gateway:** `X-Payer-Session` zu den CORS-`allow_headers` der schlüssellosen Route `/v1/payment-links/*` hinzufügen; keine neue Route.

### Zahlungen per Banküberweisung: ein neues natives Plugin, fünf Tabellen und `processing`

- **Die Migration `20261112180000_bank_transfer_charges`** legt `bank_transfer_account`, `bank_transfer`, `bank_transfer_webhook_event`, `bank_income_event` und `bank_transfer_crypto_account` an und fügt `p2p_payment_request` `methods` und `paidMethod` hinzu (für bestehende Zeilen gefüllt: `["p2p"]`, und `p2p` für die bezahlten). `migrate deploy` ausführen, bevor der neue Build ausliefert.
- **Zahlungsanforderungen (additiv):** `methods` in den Ansichten des Verkäufers und des Zahlenden, `paidMethod` in der des Verkäufers und der Status `processing`. Ein Client, der nach `status` verzweigt, muss `processing` behandeln (Geld eingegangen, Token unterwegs): liest sich nie als abgelaufen und kann nicht storniert werden (`409 request_closed`).
- **Neue Routen** (Plugin `koywe`): `GET` und `POST /v1/onramp/transfer/account`, das schlüssellose `POST /v1/payment-links/fiat/{id}/transfers` und `POST /v1/onramp/transfer/webhooks`. Neue Fehlercodes: `invalid_document`, `method_unavailable` und `invalid_tax_id` (400), `account_required` (403), `account_exists` (409), `transfer_unavailable` (503). Neue Budgets: `payment-links-fiat:transfer` (10 pro Minute pro Client-Adresse) und `onramp-transfer:account` (5).
- **Aus, bis es konfiguriert ist:** `koywe` zu `PLUGINS_ENABLED` hinzufügen (mit `eldorado`), die `KOYWE_*`-Variablen jeder Umgebung und `KOYWE_DOCUMENT_PEPPER` setzen, die Gateway-Route anlegen, den Webhook und die Richtlinienregeln beim Partner registrieren (siehe *Zahlungen per Banküberweisung*).

### Arc: eine vierte, nativ abgewickelte Chain

- **`arc` ist ein neuer Wert von `chain`** bei Zahlungsabsichten und -links, Kunden-Wallets, Aliasen und der Wallet-Anmeldung sowie in jedem OpenAPI-Enum, das Chains auflistet (`PAYMENT_NETWORKS` hat jetzt 36 Einträge, `GET /v1/payment-intents/networks` eine Zeile mehr). Ein Client, der über `chain` verzweigt, sollte ihn behandeln. Bestehendes ändert sich nicht: Monad behält sein Verhalten und seine Variablen, und eine `0x`-Adresse ohne Chain wird weiterhin als Monad gelesen.
- **Keine Migration:** Chains werden als Text gespeichert, und die Einzahlungsadressen von Arc landen in `evm_deposit_address` neben denen von Monad (`chain = 'arc'`).
- **Neue Variablen, alle optional:** `ARC_RPC_URL_MAINNET`, `ARC_RPC_URL_TESTNET`, `ARC_RPC_TIMEOUT_MS`, `ARC_LOG_BLOCK_RANGE`, `ARC_RELAYER_PRIVATE_KEY`, `ARC_DEPOSIT_TOKEN_FEES`. Ohne den Relayer-Schlüssel werden Arc-Links abgelehnt (`400 network_unsupported`), und `GET /v1/payment-intents/networks` meldet Arc als nicht verfügbar; mit ihm finanzieren Sie seine Adresse auf jeder Stufe mit USDC (siehe den Arc-Abschnitt). Der Start lehnt einen `ARC_RELAYER_PRIVATE_KEY` ab, der `MONAD_RELAYER_PRIVATE_KEY` gleicht.
- **Monad und Arc: Staub in einem deployten Forwarder wird nicht mehr geleert.** Der Relayer leert ein Guthaben, das nach dem Deployment bei einem Forwarder ankommt, nur, wenn es das Gas wert ist: über der eigenen Gebühr der Einzahlung oder, bei einem Token ohne Gebühr, der ganze Betrag der Absicht (nie bei einem offenen Betrag). Ein kleineres Guthaben bleibt im Forwarder, wo jeder `flush` / `flushToken` aufrufen kann, die nur den Händler bezahlen. Die Gebühr einer Einzahlung wird außerdem nie unter dem Gas-Minimum der Chain angeboten (auf Arc 20 gwei).
- **Nicht auf Arc:** Swaps innerhalb einer Chain und chainübergreifend, Zahlungen aus anderen Netzwerken, USDT0, geschützte Zahlungen, private Zahlungen und die Sandbox. Die Swap-Routen lehnen `arc` bei der Validierung ab.
- **Monad: eine zurückgesetzte Transaktion lässt eine Zahlungsabsicht nicht mehr scheitern.** `POST /v1/payment-intents/{id}/validate` markierte eine Monad-Zahlungsabsicht als `FAILED`, wenn eine zurückgesetzte Transaktion `transfer(payee, amount)` auf dem Token aufrief oder den Betrag an den Empfänger sandte. Eine solche Transaktion trägt nichts von der Zahlungsabsicht, also konnte jeder eine Zahlungsabsicht für den Preis des Gases auf `FAILED` (endgültig) setzen. Auf Monad und Arc ist sie jetzt eine einfache Abweichung (`valid: false`, Status unverändert); Stellar und Solana, wo Memo oder Referenz sie binden, bleiben unverändert.

### Zahlungslinks: eine Sandbox für die Testnetze

- **Die Migration `20261117130000_sandbox_payouts`** legt die Tabelle `sandbox_payout` an; nichts wird umgeschrieben.
- **Ein `dev`-Schlüssel kann einen Link auf einem über Einzahlungsadressen bezahlten Netz anlegen**, wo die Sandbox abrechnet (bisher bekam er überall `400 network_unsupported`). Ein solcher Link lautet auf den Test-Stablecoin des Netzes und speichert `crossChainFeeBps` 0.
- **Neue Route:** `GET /v1/payment-intents/networks` (`payments:read`, der geteilte öffentliche Schlüssel darf sie aufrufen).
- **Neue Variablen, alle optional:** `SANDBOX_DEPOSIT_SEED`, `SANDBOX_TREASURY_PRIVATE_KEY`, `SANDBOX_RPC_URLS`, `SANDBOX_CUSD_ADDRESSES`, `SANDBOX_RPC_TIMEOUT_MS`. Die ersten beiden nur dort setzen, wo Testzahlungen abgerechnet werden sollen, mit eigens für die Sandbox erzeugten Schlüsseln: der Start verweigert einen Treasury-Schlüssel, der `MONAD_RELAYER_PRIVATE_KEY` entspricht.
- **Auch auf den Testnetzen von XRP Ledger, NEAR, Sui und Aptos wird abgerechnet**, ohne neue Variable: ihre Treasuries leiten sich aus `SANDBOX_TREASURY_PRIVATE_KEY` ab. `npm run sandbox:status -- --secrets-file <file>` für ihre Adressen ausführen, jede mit ihrem Gas-Coin und Test-USDC aufladen, dann einmal `npm run sandbox:prepare -- --secrets-file <file>` ausführen (die Trustline auf dem XRP Ledger, die Token-Registrierung auf NEAR). Scroll wird nicht mehr abgerechnet: sein Testnetz wurde abgeschaltet, und ein `scroll`-Eintrag in `SANDBOX_CUSD_ADDRESSES` wird ignoriert.

### Zahlungslinks: offene Beträge, Händlergebühren und Belege auf jedem Netzwerk

- **Die Migration `20261117120000_payment_link_payer_and_limits`** fügt `payment_intent` nullbare Spalten hinzu (`payerEmail`, `payerLang`, `receiptClaimedAt`, `receiptSentAt`, `depositMaxPerPayer`, `depositBudgetPerWindow`), ebenso `payment_deposit` (`payerEmail`, `payerLang`, `merchantFee`), dazu `customer.emailProvidedByPayer` (Standard `false`). Führen Sie `migrate deploy` auf jeder Datenbank aus.
- **Die Migrationen `20261117121000_payment_receipt_safety`, `20261117122000_payment_payer_sessions`, `20261117123000_payment_payer_session_proof` und `20261117124000_payment_intent_paid_on_chain_at`** fügen `payment_intent.receiptTo`, `receiptToAt` und `receiptSkippedAt`, die Tabelle `payment_payer_session` und `payment_deposit.payerSessionId` hinzu und entfernen die Zahler-Spalten, die die erste Migration dieses Releases angelegt hat (`payment_intent.payerEmail`, `payerLang`; `payment_deposit.payerEmail`, `payerLang`) und die nie Daten enthielten. Belege enthalten die Nachricht des Links nicht mehr.
- **Neue Routen:** die schlüssellose `POST /v1/payment-links/{id}/payer` (antwortet `payerToken`), `GET /v1/payment-intents/{id}/route-check` und `GET /v1/payment-intents/{id}/payer-emails` (`payments:read`). `POST /v1/payment-links/{id}/deposits` verlangt jetzt `payerToken`, und `events` nimmt ihn mit `address` und `txHash` an; Quote und Einzahlung nehmen `amount` bei einem Link ohne Betrag; `deposit-assets` liefert `routes` neben `data`.
- **Belege brauchen den Mailer:** Setzen Sie `MAIL_FROM` und `MAIL_RESEND_API_KEY` oder `MAIL_SMTP_*`. Ohne sie warten Belege (protokolliert) und gehen raus, sobald ein Absender konfiguriert ist, bis zu drei Tage lang.
- **Neue Antwortfelder:** `depositLimits`, `receiptTo`, `receiptSentAt` und `receiptSkippedAt` bei Payment Intents (und ihren Webhooks), `merchantFee` bei Einzahlungen, `emailProvidedByPayer` bei Kunden.

### Zahlungslinks: jedes Netzwerk, bezahlt von jedem Netzwerk

- **Die Migration `20261116120000_payment_deposits`** legt die Tabellen `payment_deposit` und `payment_deposit_reservation` an und fügt `payment_intent` zwei nullbare Spalten hinzu (`crossChainFeeBps`, `paidFrom`); nichts wird umgeschrieben. Führen Sie `migrate deploy` auf jeder Datenbank aus, bevor der neue Build bedient.
- **`chain` bei Payment Intents nimmt 32 weitere Netzwerke an** (`POST /v1/payment-intents/pay`, der Listenfilter, die Antworten und die Webhook-Payloads). Eine Integration, die nach `stellar`, `solana` und `monad` unterscheidet, muss die anderen behandeln. Im öffentlichen Read ist `payTo` jetzt nullbar (null auf diesen Netzwerken) und `crossChainPayment` neu; in den Reads des Eigentümers und den Webhooks ist `paidFrom` neu.
- **Neue Routen:** die schlüssellosen `GET /v1/payment-links/{id}/deposit-assets`, `POST /v1/payment-links/{id}/quote`, `POST /v1/payment-links/{id}/deposits` und `GET /v1/payment-links/{id}/deposits/{depositId}` sowie `GET /v1/payment-intents/{id}/deposits` (`payments:read`). Die schlüssellose Gateway-Route `/v1/payment-links/*` bedient bereits GET und POST.
- **Keine neue Variable**, aber `NEAR_INTENTS_FEE_RECIPIENT` muss gesetzt sein, wo ein Plan eine Swap-Provision berechnet: Ohne sie wird ein Link auf den neuen Netzwerken abgelehnt (`503`) und ein Link auf Stellar, Solana oder Monad ohne Zahlungen von anderen Netzwerken angelegt. Der Einzahlungs-Observer läuft mit den anderen (`OBSERVER_ENABLED`).

### P2P-On-Ramp: Zahlungsanforderungen per QR-Code in Landeswährung und der Order-Webhook des Marktplatzes

- **Die Migration `20261112120000_p2p_payment_requests`** legt die Tabelle `p2p_payment_request` an und fügt `p2p_ramp_session` nullable Spalten hinzu (`paymentRequestId`, `providerOrderId`, `providerStatus`, `deliveredAmount`, `txHash`, `completedAt`); nichts wird umgeschrieben. `migrate deploy` ausführen, bevor der neue Build ausliefert.
- **Neue Routen** (das Plugin `eldorado`): `POST` und `GET /v1/onramp/p2p/payment-requests`, `GET /v1/onramp/p2p/payment-requests/{id}`, `POST /v1/onramp/p2p/payment-requests/{id}/cancel`, die schlüssellosen `GET /v1/payment-links/fiat/{id}` und `POST /v1/payment-links/fiat/{id}/sessions` sowie `POST /v1/onramp/p2p/webhooks`. Neue Fehlercodes: `request_closed` (409) und `webhook_signature_invalid` (401).
- **Sitzungen erhalten zwei nullable Felder** (additiv): `status`, der letzte Status der Order beim Marktplatz, und `paymentRequestId`.
- **Gateway:** eine schlüssellose Route für genau `POST /v1/onramp/p2p/webhooks` hinzufügen. `/v1/payment-links/*` ist bereits schlüssellos; ihr CORS-Plugin muss `POST` erlauben, wie schon für die eigenen Routen der Zahlungslinks.
- **Den Webhook beim Marktplatz registrieren lassen**, per E-Mail mit der Client ID: `https://api.cosmospay.lat/cosmos-api/v1/onramp/p2p/webhooks`. Bis dahin wird keine Anforderung als bezahlt markiert.
- **Optionale Variablen** `ELDORADO_WEBHOOK_JWKS_URL_MAINNET` und `ELDORADO_WEBHOOK_JWKS_URL_TESTNET` (Standard: das eigene JWKS des Marktplatzes).
- **Neue Budgets:** `onramp-p2p:payment-request` (20 pro Minute, pro Consumer und Client-Adresse), `payment-links-fiat:read` (60) und `payment-links-fiat:session` (10) pro Client-Adresse.

### Swaps, Liquidität, private Zahlungen, Cross-Chain-Swaps und USDT0: ein Datensatz über seine ID folgt dem Netzwerk des Schlüssels

- **`GET /v1/swaps/{id}`, `POST /v1/swaps/{id}/submit`, `GET /v1/liquidity-pools/operations/{id}`, `POST /v1/liquidity-pools/operations/{id}/submit`, `GET /v1/zk-payments/{id}`, `GET /v1/cross-chain-swaps/{id}`, `POST /v1/cross-chain-swaps/{id}/deposit` und `GET /v1/usdt0/transfers/{id}` antworten bei einem Datensatz des anderen Netzwerks wie bei einem fehlenden (`404`)** (eine Korrektur des API-Verhaltens): Ein Sandbox-Schlüssel erreicht nur die Testnetz-Datensätze des Kontos und ein Produktionsschlüssel nur dessen Mainnet-Datensätze, wie es jede Liste schon tat. Swaps auf Solana und Monad, Cross-Chain-Swaps und USDT0-Transfers gibt es nur im Mainnet, ein Sandbox-Schlüssel findet also keinen davon mehr über seine ID. Vorher konnte ein Sandbox-Schlüssel die Mainnet-Swaps und -Liquiditätsoperationen desselben Kontos lesen und einreichen, seine Cross-Chain-Swaps lesen und deren Einzahlungen melden und seine USDT0-Transfers lesen, und ein Produktionsschlüssel konnte die privaten Zahlungen des Kontos im Testnetz lesen. Keine Migration, keine neue Variable.

### Zahlungsabsichten: eine Absicht über ihre ID folgt dem Netzwerk des Schlüssels

- **`GET`, `PATCH` und `DELETE /v1/payment-intents/{id}`, `POST /v1/payment-intents/{id}/validate` und `GET /v1/payment-intents/{id}/transitions` antworten bei einer Absicht des anderen Netzwerks mit `404`** (eine Korrektur des API-Verhaltens): Ein Sandbox-Schlüssel erreicht nur die Testnetz-Absichten des Kontos und ein Produktionsschlüssel nur dessen Mainnet-Absichten, wie es die Liste schon tat. Vorher konnte ein Sandbox-Schlüssel die Mainnet-Absichten desselben Kontos lesen, ändern, validieren und löschen. Keine Migration, keine neue Variable.

### P2P-On-Ramp und -Off-Ramp: für den geteilten öffentlichen Schlüssel geöffnet

- **Keine Migration.** Der geteilte öffentliche Schlüssel darf jetzt `POST .../quotes`, `POST .../sessions` und `GET .../sessions/{id}` auf `/v1/onramp/p2p` und `/v1/offramp/p2p` aufrufen; die Listen bleiben ihm verschlossen. Eine Sitzung, die er öffnet, antwortet mit `publicToken`, das in `X-Record-Token` nötig ist, um sie wieder zu lesen.
- **Der öffentliche Schlüssel braucht die Scopes.** Gib dem öffentlichen Consumer `onramp:read`, `onramp:write`, `offramp:read` und `offramp:write` (die Entwicklerplattform stellt ihn aus); ohne sie antworten diese Routen wie bisher mit `403 insufficient_scope`.
- **Optionales `ELDORADO_PUBLIC_REFERRAL_ID`** bepreist die anonyme Nutzung getrennt von Konten (siehe **Umgebungsvariablen**).

### Antworten nennen nie einen Anbieter

- **Keine Migration, keine neue Variable, kein geänderter Code:** Nur die Prosa hat sich geändert. Vergleiche mit `code`, nie mit einer Nachricht oder einem Label.
- **Nachrichten und der Vertrag sagen, was ein Dienst tut, nie wer ihn betreibt:** die Cross-Chain-Route, der Fiat-Partner, der P2P-Marktplatz, die Swap-Routen von Solana und Monad, die Bridge, das Vault-Protokoll, der Dienst für geschützte Zahlungen. Der eigene Grund eines Anbieters, der in einer `provider_error`-Nachricht weitergegeben wird, wird von seinen Namen und Links bereinigt.
- **Ein `503 misconfigured` nennt die fehlende Variable nicht mehr:** Das Server-Log nennt sie, mit der Route (`AllExceptionsFilter`).
- **Die Labels von `x-cosmos-upstream`** sind `Fiat partner`, `Cross-chain route`, `Solana swap route`, `Monad swap route`, `Vault protocol`, `Protected-payments service` (waren `BlindPay`, `NEAR Intents`, `Jupiter`, `Kuru Flow`, `DeFindex`, `Trustless Work`). Die Operationen unter `/v1/defindex` tragen das Tag `Yield vaults`, ihre Operation-IDs sind `VaultsController_*` und ihre Schemas `VaultDepositDto`, `VaultWithdrawDto`, `VaultSubmitDto`, `VaultBuildEntity`, `VaultSubmitResultEntity`.
- **Neue Felder neben den alten, die bleiben und veraltet sind:** `bridgeContract` (`oft`) bei `GET /v1/usdt0/routes`, `fees.serviceFeeBps` (`fees.trustlessWorkBps`) bei geschützten Zahlungen und `fiatReceivers` (`blindpayReceivers`) in den Zählungen pro Organisation der Plattform-Konsole.
- **Umbenannte Budgets:** `fiat:quota` (war `blindpay:quota`), `vaults:build` und `vaults:submit` (waren `defindex:build`, `defindex:submit`). Ihre Zähler beginnen mit dem Deploy neu.
- **Weiterhin nach einem Anbieter benannt, weil sie der Vertrag sind:** die Pfade `/v1/defindex`, `blindpayId`, die Werte `jupiter` / `kuru` von `provider`, die Rails `spei_bitso`, `transfers_bitso` und `ach_cop_bitso` sowie die Felder, die aus den Antworten des Fiat-Partners durchgereicht werden (`blindpay_bank_details`, `blindpayContractAddress`).

### P2P-On-Ramp und -Off-Ramp: ein neues natives Plugin und eine Tabelle

- **Die Migration `20261105120000_p2p_ramp_sessions`** legt die Tabelle `p2p_ramp_session`
  an; nichts wird umgeschrieben. `migrate deploy` ausführen, bevor der neue Build ausliefert.
- **Aus, bis aktiviert.** `eldorado` zu `PLUGINS_ENABLED` hinzufügen. Keine Variable ist
  Pflicht; `ELDORADO_CLIENT_ID` und `ELDORADO_REFERRAL_ID` schalten das feste Angebot ein.
- **Neue Budgets:** `onramp-p2p:quote` und `offramp-p2p:quote` (je 30 pro Minute), `onramp-p2p:session` und `offramp-p2p:session` (je 20 pro Minute),
  pro Consumer und Client-Adresse.

### Plugins: Sub Rosa vorinstalliert, atomare Storage-Schreibzugriffe und Nebenläufigkeitsgrenzen

- **Keine Migration, keine neue Variable.** `sub-rosa` wird in `plugins/` ausgeliefert,
  vom Support signiert und aus, bis `PLUGINS_ENABLED` es aufführt; danach installiert
  jeder Tenant es und gewährt dabei `payment_intents:read`.
- **`ctx.storage.compareAndSet`** ist neu: Ein Plugin, das einen Datensatz liest und
  zurückschreibt, kann sich jetzt weigern, einen gleichzeitigen Schreiber zu
  überschreiben, statt sein Update zu verlieren. `put` ist unverändert.
- **Plugin-Aktionen können `429 rate_limited` antworten**, mit `Retry-After: 1`, wenn
  ein Consumer bereits 4 laufen hat oder der Prozess 16. Der 429 war auf beiden Routen
  bereits dokumentiert (ihr Budget pro Minute).
- **`PLUGINS_ALLOW_UNSIGNED=true` braucht jetzt `NODE_ENV` auf `development` oder
  `test` und `STELLAR_NETWORK` ungleich `public`.** Ein nicht gesetztes `NODE_ENV` zählt
  dafür nicht mehr als Entwicklung.
- **Der Start lehnt ein Plugin ab, dessen `plugin.json` einen Schlüssel zweimal aufführt
  oder dessen Dateien ein unsichtbares oder bidirektionales Steuerzeichen enthalten.**
  Führen Sie vor dem Deploy `npm run plugins -- check <slug>` für jedes von Hand
  installierte Plugin aus; die in diesem Repository bestehen.
- **Der Signaturschlüssel des Supports wurde rotiert.** `PLUGIN_SUPPORT_KEYS` enthält
  einen neuen `cosmos-support`-Schlüssel, und `example` und `sub-rosa` sind damit
  signiert. Ein mit dem vorherigen Schlüssel signiertes Plugin stoppt den Start, bis
  der Support es neu signiert.
- **`npm run plugins -- install` lehnt ein Downgrade ab**, sofern nicht
  `--allow-downgrade` angegeben ist.

### Geschützte Zahlungen: ein neues natives Plugin, zwei Tabellen und zehn Webhook-Events

- **Migration `20261102120000_protected_payments`** legt die Tabellen
  `protected_payment` und `protected_payment_transaction` sowie fünf Enums an und
  hängt zehn Werte an `WebhookEventType` an; nichts wird umgeschrieben. Führen Sie
  `migrate deploy` aus, bevor der neue Build Traffic bedient.
- **Aus, bis es eingeschaltet wird.** Fügen Sie `trustless-work` zu `PLUGINS_ENABLED`
  hinzu und setzen Sie für ein Netzwerk mindestens `TRUSTLESS_WORK_API_KEY_*` und
  `TRUSTLESS_WORK_PLATFORM_SECRET_*`; ohne sie antworten die Routen in diesem
  Netzwerk mit `503 misconfigured`. Das Plattformkonto braucht XLM (es bezahlt jeden
  Deploy) und eine USDC-Trustline (es erhält die Gebühr bei jeder Freigabe).
- **APISIX braucht eine schlüssellose Route für die Seite des Käufers.**
  `/v1/protected-payment-links/*` ist `@Public()`, wie `/v1/payment-links/*`: Liefern
  Sie es als Präfix-Route ohne key-auth aus, neben den Routen unter
  `/v1/protected-payments`, die einen Key verlangen. Die Entwicklerplattform ergänzt
  diese Route und die Checkout-Seite (`<payments origin>/protected/<id>`, der Origin
  aus `PAYMENT_LINK_CHECKOUT_URL`) in einem späteren Release.
- **Neue Webhook-Events:** `PROTECTED_PAYMENT_CREATED`, `PROTECTED_PAYMENT_FUNDED`, `PROTECTED_PAYMENT_SHIPPED`,
  `PROTECTED_PAYMENT_APPROVED`, `PROTECTED_PAYMENT_RELEASED`, `PROTECTED_PAYMENT_DISPUTED`,
  `PROTECTED_PAYMENT_RESOLVED`, `PROTECTED_PAYMENT_DEADLINE_PASSED`, `PROTECTED_PAYMENT_EXPIRED`,
  `PROTECTED_PAYMENT_CANCELLED`.
  Endpoints, die alle Events abonniert haben, erhalten sie; ein Endpoint mit
  expliziter Liste erst, wenn er sie ergänzt.
- **Neue Fehlercodes** `protected_payment_buyer_mismatch` (409) und
  `protected_payment_signature_invalid` (400).
- **Neue Budgets:** `protected-payments:create` (30 pro Minute),
  `protected-payments:build` und `protected-payments:submit` (je 20 pro Minute), pro
  Consumer und Client-Adresse; auf den schlüssellosen Routen, pro Client-Adresse,
  `protected-payment-links:read` (60), `protected-payment-links:build` (10) und
  `protected-payment-links:submit` (20).
- **DeFindex ist unverändert:** Seine Umschlagprüfungen sind nach
  `src/stellar/soroban-envelope.ts` umgezogen, das es mit diesem Plugin teilt, mit
  denselben Regeln und Meldungen.

### DeFindex: Submit an die Builds dieses Dienstes gebunden und für den öffentlichen Key gesperrt

- **Migration `20261101120000_defindex_transactions`** legt die Tabelle
  `defindex_transaction` und die Enums `DefindexTransactionStatus` und
  `DefindexOperationKind` an; nichts wird umgeschrieben. Führe `migrate deploy`
  aus, bevor der neue Build Traffic bedient.
- **`POST /v1/defindex/submit` leitet nur eine signierte Kopie einer Transaktion
  weiter, die `POST /v1/defindex/vaults/{vault}/deposit` oder `/withdraw` für den
  Consumer desselben API-Keys in dessen Netzwerk gebaut hat, bevor sie abläuft**
  (ihre Zeitgrenzen, höchstens 15 Minuten). Alles andere: `404 not_found` (nach dem
  Build verändert, für einen anderen Key oder ein anderes Netzwerk gebaut oder nie
  hier gebaut), `400 invalid_state_transition` (abgelaufen), `400 validation_failed`
  (keine Signatur, ein Fee Bump), `409 operation_in_flight` (dieselbe Transaktion
  wird gerade eingereicht). Dieselbe Transaktion erneut einzureichen liefert die
  erste Antwort, ohne DeFindex aufzurufen. Ein Client, der das gebaute XDR
  unverändert signiert und mit demselben Key einreicht, wie die Wallet es tut,
  muss nichts ändern.
- **Ein Build wird abgewiesen (`502 provider_error`, mit Grund geloggt), wenn der
  Umschlag von DeFindex nicht genau der angefragte Aufruf ist und nichts darüber
  hinaus:** kein Memo und keine Vorbedingung außer Zeitgrenzen, die innerhalb von 15
  Minuten schließen, eine Gebühr (Soroban-Ressourcengebühr eingeschlossen) innerhalb
  von `DEFINDEX_MAX_FEE_STROOPS`, eine Operation, Mindestbeträge der Einzahlung
  innerhalb des angefragten `slippageBps` und genau ein Autorisierungseintrag, der
  von `caller`, für genau diesen Aufruf (unter einer Einzahlung nur der Vault, der
  höchstens die angefragten Beträge von `caller` abzieht).
- **Der gemeinsame öffentliche Key wird auf jeder `/v1/defindex`-Route abgewiesen**
  (`403 insufficient_scope`), und sie tragen kein `x-cosmos-public-key` mehr.
- **Ein zu großer Betrag ist `400 validation_failed`, nicht mehr
  `502 provider_error`:** `amounts` und `shares` sind Ganzzahl-Strings bis
  höchstens 9007199254740991, dem größten Wert, den `@defindex/sdk` exakt trägt.
- **Neue Budgets:** Die beiden Builds teilen sich `vaults:build`, der Submit hat
  `vaults:submit`, jeweils 20 pro Minute pro Consumer und Client-Adresse
  (`429 rate_limited`). Ihre DeFindex-Fehler stehen jetzt im Vertrag
  (`x-cosmos-upstream`: 502, 503).
- **Neue Variable `DEFINDEX_MAX_FEE_STROOPS`** (Standard `10000000`, 1 XLM, die
  Obergrenze, die die Wallet bereits durchsetzt): das Höchste, was eine
  DeFindex-Transaktion ihrem Unterzeichner berechnen darf.

### Einfache Wiederherstellung: ein neues Modul, eine neue Tabelle und `details` im Fehler-Umschlag

- **Neue Routen** unter `/v1/wallet/easy-recovery` (`payments:read` /
  `payments:write`, der gemeinsame öffentliche Key ist erlaubt): ein Wallet
  zwischen zwei Geräten umziehen, beschrieben unter
  [Einfache Wiederherstellung](#einfache-wiederherstellung-ein-wallet-zwischen-zwei-geräten-umziehen).
  Keine bestehende Route hat sich geändert, und die bestehende Gateway-Route
  bedient sie bereits.
- **Migration `20261028200000_easy_recovery_sessions`** legt die Tabelle
  `easy_recovery_session` und das Enum `EasyRecoveryStatus` an; nichts wird
  umgeschrieben. Führen Sie `migrate deploy` aus, bevor die neue Version ausliefert.
- **Der Fehler-Umschlag kann `details` tragen**, nur bei den Codes, die es
  dokumentieren (derzeit `easy_recovery_code_invalid`, mit `attemptsLeft`). Ein
  neues optionales Feld: alle anderen Fehler bleiben unverändert.
- **Keine neuen Variablen.** Ein neuer Sweeper löscht abgelaufene Sitzungen im
  Takt von `WALLET_AUTH_SWEEP_ENABLED` / `WALLET_AUTH_SWEEP_INTERVAL_MS`, unter
  einem eigenen Advisory Lock (`881_015`).

### Zahlungen: wann der Checkout einen Link gesehen hat; abgerechnetes Swap-Volumen in USD

- **Migration `20261027180000_payment_checkout_seen`:** eine optionale Spalte `checkoutSeenAt` in
  `payment_intent`; nichts wird umgeschrieben. Führen Sie `migrate deploy` aus, bevor die neue Version ausliefert.
- **Payment Intents liefern `checkoutSeenAt`:** wann der gehostete Checkout den Intent zuletzt
  gelesen hat, solange er offen war (ausstehend oder eingereicht). Die Seite fragt
  `GET /v1/payment-links/{id}` ab, solange ein Zahler sie geöffnet hat: Ein Wert aus den letzten
  30 Sekunden heißt, dass gerade jemand auf der Zahlungsseite ist. Höchstens alle 10 Sekunden
  geschrieben, ohne `updatedAt` zu ändern.
- **`GET /v1/summary/series` bewertet die Swaps:** `swaps.buckets[].volumeUsd`,
  `swaps.totals.volumeUsd` (mit `unpriced`) und `swaps.previous.volumeUsd`, was die
  abgeschlossenen Swaps verkauft haben, in USD zu den aktuellen Preisen von NEAR Intents.
- **Der gehostete Checkout meldet die Wallet des Zahlers:** `POST /v1/payment-links/{id}/events`
  (`@Public()`, Budget pro Client-Adresse) nimmt `walletOpened`, `walletClosed` oder `sent`, und
  Intents liefern sie als `checkoutWalletAt`, `checkoutWalletClosedAt` und `checkoutSentAt`.
  Nur informativ: Der Status ändert sich weiterhin nach der Blockchain. Die Migration
  `20261027190000_payment_checkout_events` fügt die drei optionalen Spalten hinzu.

### Kunden: Wallets auf mehreren Chains statt eines Kontos

- **Ein Kunde hat Wallets** (`wallets`: `chain`, `address`, `label`), so viele wie nötig bis
  20, auf Stellar, Solana oder Monad. `POST /v1/customers` nimmt `wallets` an; die neuen Routen
  `POST /v1/customers/{id}/wallets` und `DELETE /v1/customers/{id}/wallets/{walletId}` fügen
  eine hinzu oder entfernen sie. Eine Wallet gehört zu genau einem Kunden eines Händlers: eine,
  die bereits ein anderer Kunde hat, antwortet mit `409 customer_wallet_taken` (ein neuer
  Fehlercode).
- **`account` ist veraltet, nicht entfernt.** Antworten behalten es als Adresse der ersten
  Wallet (null ohne Wallets). Beim Anlegen fügt es eine Wallet hinzu; bei `PATCH` ersetzt eine
  Adresse die erste Wallet (oder fügt eine hinzu) und null entfernt sie, so wie es zuvor das
  einzige Konto bearbeitete. `PATCH` nimmt `wallets` nicht an.
- **`payments`, `succeeded` und `total` summieren alle Wallets** eines Kunden, jede auf ihrer
  Chain und im Netzwerk des Schlüssels.
- **Migration `20261027120000_customer_wallets`:** eine Tabelle `customer_wallet`; jedes
  gespeicherte `account` wird zur ersten Wallet seines Kunden, auf der Chain, die seine Form
  angibt, danach wird die Spalte `account` gelöscht. Hatten zwei Kunden eines Händlers
  dasselbe Konto, behält es der ältere; ein Konto, das nicht übertragen werden konnte, wird als
  `Previous account: ...` an die `note` des Kunden angehängt.
- **Der Zahler einer abgewickelten Zahlung wird über Wallet und Chain gefunden:** ein Zahler, der
  schon unter den Wallets eines Kunden ist, wird nicht erneut angelegt; ein neuer wird ein
  automatischer Kunde mit dieser Wallet.

### Händlergebühr: `merchantFee` auf Swaps und eine optionale Spalte in sieben Tabellen

- **Neu, additiv:** `merchantFee` auf `POST /v1/swaps` (Stellar), `/v1/swaps/quote`,
  `POST /v1/cross-chain-swaps` und dessen Quote; siehe **Händlergebühr**. Antworten
  erhalten ein `merchantFee`, das null sein kann (Quotes neben `fee`). Eine Anfrage ohne
  Gebühr baut genau das, was sie vorher baute.
- **Migration `20261026150000_merchant_fee`:** eine optionale JSONB-Spalte `merchantFee`
  in `payment_intent`, `swap`, `chain_swap`, `cross_chain_swap`,
  `liquidity_pool_operation`, `zk_payment` und `usdt0_transfer`. Kein Backfill:
  bestehende Zeilen lesen sich ohne Gebühr.
- **Neuer Fehlercode `merchant_fee_unsupported`** (400): eine Händlergebühr auf einem
  Solana- oder Monad-Swap.
- **Zahlungslinks auf Stellar nehmen `merchantFee` ebenfalls** (`POST
  /v1/payment-intents/tx` und `/pay`; ein `pay`-Link braucht einen `amount`). Links auf
  Solana und Monad antworten `merchant_fee_unsupported`. Antworten und der öffentliche Link
  erhalten `merchantFee`; der öffentliche Link auch `payerAccountRequired`.
- **Neue Route `POST /v1/payment-links/{id}/transaction`** (`@Public()`): das Envelope, das
  der Zahler eines Stellar-Links mit Gebühr signiert. **Deploy-Schritt:** die schlüssellose
  APISIX-Route für `/v1/payment-links/*` muss `POST` erlauben (und ihr CORS-Plugin `POST`
  mit `Content-Type`), sonst kann der Checkout es nicht bauen.
- **Neue Variable `PAYMENT_LINK_CHECKOUT_URL`** (Standard
  `https://payments.cosmospay.lat`): wohin das `uri` solcher Links zeigt.
- **Zahlungslinks auf Solana nehmen `merchantFee`** (mit `amount`): der Link ist ein
  Solana-Pay-Transaction-Request auf den neuen schlüssellosen Routen `GET` / `POST
  /v1/payment-links/{id}/solana-pay` (`@Public()`, Budget pro Adresse), die die
  schlüssellose payment-links-Route des Gateways bedient. **Neue Variable
  `PAYMENT_LINK_API_URL`** (Standard `WALLET_AUTH_PUBLIC_BASE_URL`).
- **Zahlungslinks auf Monad nehmen `merchantFee`** mit Einzahlungsadressen: ein neuer
  Vertrag, `contracts/PaymentSplitForwarder.sol` (Artefakt
  `src/evm/payment-split-forwarder.artifact.ts`, von `npm run contracts:compile` neben dem
  unveränderten PaymentForwarder kompiliert). Die Migration
  `20261026190000_evm_deposit_merchant_fee` ergänzt `feeWallet` und `merchantFee` in
  `evm_deposit_address` (null bei jeder bestehenden Adresse, die ein PaymentForwarder bleibt).
- **Swaps auf Solana nehmen `merchantFee`**: die Überweisung der Gebühr wird an Jupiters
  Transaktion angehängt (`src/solana/solana-message.ts` liest und schreibt eine v0-Transaktion;
  die Lookup-Tabellen werden über den Solana-RPC gelesen). Swaps auf Monad antworten weiter
  `merchant_fee_unsupported`.
- **Private Zahlungen nehmen `merchantFee`**: ein dritter vertraulicher Transfer an die
  Wallet der Gebühr. `POST /v1/zk-checkout/{id}/confirm` nimmt `merchantFeeTxHash`
  (Pflicht genau dann, wenn die Zahlung eine Händlergebühr hat); neuer Fehlercode
  `merchant_fee_transfer_mismatch`; Antworten erhalten `merchantFee`, die Sicht des
  Eigentümers auch `merchantFeeTxHash`. Die Migration
  `20261026210000_zk_payment_merchant_fee_tx` ergänzt `zk_payment` um ein nullbares,
  eindeutiges `merchantFeeTxHash`.
- **Eine Händlergebühr, die auf nichts abgerundet wird, wird abgelehnt**, bei jeder
  Operation (`400 invalid_amount`); auf Stellar baute sie vorher eine Zahlung von null.
- **Liquiditätsoperationen nehmen `merchantFee`** (`POST /v1/liquidity-pools/deposit` und
  `/withdraw`): `bps` jedes Assets, eine Zahlung pro Asset in derselben Transaktion; `fixed`
  wird abgelehnt. Antworten und Webhooks erhalten `merchantFee`, dessen `amountB` /
  `assetB` das Bein von Asset B sind.
- **Swaps auf Monad nehmen `merchantFee`**, sobald `KURU_MERCHANT_FEE_ROUTER` ein deploytes
  `contracts/MerchantFeeSwapRouter.sol` nennt (Artefakt
  `src/evm/merchant-fee-swap-router.artifact.ts`). **Deploy-Schritt:** den Bytecode des
  Artefakts, gefolgt von der Router-Adresse von Kuru Flow als 32-Byte-Wort, von einem
  beliebigen Konto deployen (der Vertrag hat keinen Eigentümer) und die Variable setzen.
  Die Wallet eines solchen Swaps genehmigt den Router, nicht Kuru. Ohne sie antworten
  Swaps auf Monad weiter `merchant_fee_unsupported`.
- **USDT0-Transfers nehmen `merchantFee`**, sobald `USDT0_FEE_WRAPPER` ein
  deploytes `contracts/soroban/usdt0-fee-wrapper` nennt (Wasm neben dem Crate committet,
  festgelegt durch `USDT0_FEE_WRAPPER_WASM_SHA256`). **Deploy-Schritt:** der Befehl
  `stellar contract deploy` im USDT0-Abschnitt, dann die Variable setzen. Antworten erhalten
  `merchantFee`. Ohne sie `merchant_fee_unsupported`.
- **USDT0-Transfers erheben die Plan-Provision** über den Gebühren-Wrapper
  (`USDT0_FEE_WRAPPER`, dessen `send` eine Liste von Gebühren nimmt): `feeBps` von `amount`
  an `STELLAR_SWAP_FEE_WALLET`, das USDT0 vertrauen muss. Die Migration
  `20261026230000_usdt0_commission` ergänzt `usdt0_transfer` um `feeBps`, `feeAmount` und
  `feeWallet`; Transfers und Quotes liefern sie. Ohne Wrapper keine Provision, wie bisher.

### Listen folgen dem Netzwerk des Schlüssels; Dashboard-Abfragen werden gecacht

- **Jede Liste ist auf das Netzwerk beschränkt, auf das der Schlüssel zielt** (eine
  Korrektur im Verhalten der API): `GET /v1/payment-intents`, `/v1/swaps` (auch mit
  `?chain=`), `/v1/cross-chain-swaps`, `/v1/usdt0/transfers`, `/v1/liquidity-pools/operations`
  und `/v1/zk-payments` liefern nur die Zeilen des Netzwerks des Schlüssels, in der Seite und
  in `total`, wie es `/v1/summary` immer getan hat. Ein Produktionsschlüssel sieht keine
  Payment Intents des Testnetzes mehr (das Dashboard unter Produktion listete sie), und ein
  Sandbox-Schlüssel keine des Mainnets. Swaps auf Solana und Monad, Cross-Chain-Swaps und
  USDT0-Transfers gibt es nur im Mainnet, ein Sandbox-Schlüssel listet also keine. Das Lesen
  einer Zeile über ihre ID bleibt unverändert.
- **`/v1/summary`, `/v1/summary/series` und `/v1/balances` werden pro Consumer und Netzwerk
  für `ANALYTICS_CACHE_TTL_MS` wiederverwendet** (standardmäßig 10 s; `0` schaltet es ab), und
  gleiche Aufrufe, die zusammen eintreffen, teilen sich eine Berechnung. Eine Kennzahl kann
  einer neuen Zahlung bis zu dieser Zeit hinterherhinken, und jede Replica hat ihren eigenen
  Cache. Die Logs werden nicht gecacht.
- **Die Token-Liste von NEAR Intents wird beim Start geladen und im Hintergrund erneuert**:
  nach ihrer TTL von fünf Minuten wird die vorhandene Liste (bis zu einer Stunde) ausgeliefert,
  während ein einziger Abruf sie ersetzt. Die USD-Werte und die Cross-Chain-Asset-Liste warten
  also nicht mehr alle fünf Minuten etwa 0,8 s auf 1Click. `NEAR_INTENTS_TOKENS_PREFETCH=false`
  überspringt den Abruf beim Start. Keine Migration.
- **`GET /v1/summary/series` liefert einen Teil `zkPayments`**: private Zahlungen pro
  Intervall (`count`, `succeeded`, `expired`, `volume`, `volumeUsd`) und in beiden Fenstern
  (zusätzlich mit `fees` und `feesUsd`), im Netz des Schlüssels wie jeder andere Teil. Beträge
  sind XLM, bewertet zum XLM-Preis; `expired` zählt eine ausstehende Zahlung nach ihrer Frist,
  wie jedes Lesen von ihnen. Additiv: kein Feld geändert oder entfernt. Keine Migration.

### Dashboard: abgewickeltes Volumen in USD

- **`GET /v1/summary` und `GET /v1/summary/series` bewerten das abgewickelte Volumen in
  USD.** `volume` addiert weiterhin die Beträge aller Assets; daneben liefert
  `/v1/summary` `amountUsd` in jeder `volume`-Zeile sowie `volumeUsd` und `unpriced`,
  und die Serie liefert `volumeUsd` in jedem Zahlungs-Bucket sowie `volumeUsd` und
  `unpriced` in `totals` und `previous`. Rein additiv: kein Feld wurde geändert oder
  entfernt.
- **Jedes Asset wird zum aktuellen Referenzpreis von NEAR Intents bewertet** (deren
  Token-Liste, dieselbe, die `GET /v1/cross-chain-swaps/assets` liest, einige Minuten
  zwischengespeichert): ein Richtwert zum heutigen Preis, nicht zum Preis am Tag jeder
  Zahlung. Ein Mainnet-Token wird nur über seinen Contract bewertet (auf Stellar Code und
  Issuer), ein Token, den NEAR Intents nicht listet, zählt daher in `unpriced`; eine
  Sandbox-Zahlung wird wie ihr Mainnet-Namensvetter bewertet (Testnet-XLM zum XLM-Preis).
- **Preise lassen das Dashboard nie scheitern.** Lässt sich die Liste von NEAR Intents
  nicht innerhalb von 2,5 s lesen (`USD_PRICES_WAIT_MS`), sind die USD-Felder null (ein
  ruhiger Bucket bleibt `"0.00"`) und alles andere antwortet wie bisher. Keine Migration,
  keine neue Variable; ein Deployment, das ausgehende Aufrufe an `NEAR_INTENTS_BASE_URL`
  blockiert, erhält null in den USD-Feldern.

### USDT0-Transfers und öffentliche Lesezugriffe auf einen Swap

- **Neue Routen unter `/v1/usdt0`** (`swaps:read` / `swaps:write`): USDT0, von
  Stellar über den OFT von LayerZero an 21 EVM-Netzwerke gesendet, nur Mainnet. Was
  sie tun, steht unter [USDT0 von Stellar](#usdt0-von-stellar-layerzero). Keine
  bestehende Antwort hat sich geändert.
- **`GET /v1/swaps/{id}` und `GET /v1/cross-chain-swaps/{id}` lassen jetzt den
  gemeinsamen öffentlichen Key zu, mit einem Datensatz-Token**, damit ein ohne Konto
  erstellter Swap seinen eigenen Status verfolgen kann. Ein Create mit diesem Key
  antwortet jetzt mit `publicToken`; diese beiden Lesezugriffe sowie
  `GET /v1/usdt0/transfers/{id}` und `POST /v1/usdt0/transfers/{id}/submit` brauchen es
  in `X-Record-Token` (sonst antworten sie mit `404`). **Kein Breaking Change:**
  `POST /v1/swaps/{id}/submit` und `POST /v1/cross-chain-swaps/{id}/deposit`, die die
  Wallet bereits mit dem öffentlichen Key aufruft, weisen ein falsches Token ab,
  akzeptieren ein fehlendes aber weiterhin, mit einer Deprecation-Warnung protokolliert.
  Wallets sollten beginnen, `X-Record-Token` aus der Antwort des Creates mitzusenden;
  sobald sie das tun, setzen Sie `PUBLIC_RECORD_TOKEN_REQUIRED_ON_LEGACY=true`, und diese
  beiden Routen verlangen es ebenfalls. Echte Keys sind nicht betroffen, und
  `GET /v1/swaps` und `GET /v1/cross-chain-swaps` bleiben für den öffentlichen Key
  gesperrt. Deploy-Schritt: Fügen Sie `X-Record-Token` zu `allow_headers` im CORS des
  Gateways hinzu.
- **Die Migration `20261025210000_usdt0_transfers`** legt die Tabelle `usdt0_transfer`
  und die Enum `Usdt0TransferStatus` an; nichts wird umgeschrieben. Führen Sie
  `migrate deploy` aus, bevor der neue Build Traffic bedient.
- **Neue Variable `STELLAR_RPC_URL_MAINNET`**, optional: der Soroban-RPC des
  Stellar-Mainnets. Ohne sie nutzt der Dienst den öffentlichen Endpunkt von
  Gateway.fm, der ratenbegrenzt ist; setzen Sie in Produktion den eines Anbieters.
- **`GET /v1/summary/series` zählt USDT0-Transfers als Swaps** einer neuen Art,
  `usdt0` (in `swaps.totals.byKind` und in jeder Swap-Zahl), und liefert `buckets` jetzt
  auch für Liquiditätsoperationen und Webhook-Zustellungen; siehe den Hinweis zur Reihe
  weiter unten. USDT0-Transfers senden noch kein Webhook-Event.

### Swaps: Die Transaktion legt die Trustline an, die ihrer Source fehlt

- **`POST /v1/swaps` auf Stellar lehnt eine `source`, die dem gekauften Asset nicht
  vertraut, nicht mehr ab.** Ist das Ziel die `source` (der Standard), beginnt der
  Umschlag mit einem `changeTrust` für dieses Asset, vor der Gebührenzahlung und der
  Path Payment, und eine Signatur deckt beides ab. Bisher kam
  `400 trustline_missing`. Eine andere `destination` ohne die Trustline wird
  weiterhin mit `400 trustline_missing` abgelehnt, und die Meldung sagt jetzt, dass
  nur dieses Konto sie anlegen kann (ebenso für den Stellar-`recipient` eines
  Cross-Chain-Swaps).
- **Neues Antwortfeld `trustline`** (`{ code, issuer }` oder `null`) auf dem Swap,
  den Erstellen, Einzelabruf und Submit zurückgeben: das Asset, für das die
  Transaktion eine Trustline anlegt. Es wird aus dem gespeicherten Umschlag gelesen,
  daher antworten vor diesem Release gebaute Swaps mit `null`, und ein idempotenter
  Replay antwortet genau wie der erste Aufruf. `GET /v1/swaps` liefert es nicht, wie
  `qr`.
- **Neue Ablehnung `400 insufficient_balance`**, wenn das Anlegen dieser Trustline
  die `source` nach den XLM, die der Swap sendet, und der Netzwerkgebühr unter ihr
  neues Mindestguthaben (eine weitere Basisreserve von 0.5 XLM) brächte. Die
  Guthabenprüfung einer Liquiditätseinzahlung zählt jetzt auch Sponsorings und die
  XLM, die offene Angebote binden, wie das Netzwerk.
- **`POST /v1/payment-intents/tx` lehnt ein ausgegebenes Asset ab, dem die
  `destination` nicht vertraut**, mit `400 trustline_missing` (bisher dokumentiert,
  nie durchgesetzt), und liest dafür das Konto des Ziels von Horizon. Keine
  Migration und keine neue Variable.

### Private Zahlungen: ein neues Modul, eine neue Tabelle und ein Webhook-Event

- **Neue Routen** unter `/v1/zk-payments` (`payments:read` / `payments:write`) und
  unter dem schlüssellosen `/v1/zk-checkout` (`@Public()`): vertrauliche Zahlungen auf
  dem vertraulichen Token von Cosmos Pay, vorerst nur auf Testnet. Was sie tun, steht
  unter [Private Zahlungen](#private-zahlungen-vertrauliche-beträge-auf-stellar). Keine
  bestehende Antwort hat sich geändert.
- **Die Migration `20261025180000_zk_payments`** legt die Tabelle `zk_payment` und die
  Enum `ZkPaymentStatus` an und hängt `ZK_PAYMENT_SUCCEEDED` an `WebhookEventType` an;
  nichts wird umgeschrieben. Führen Sie `migrate deploy` aus, bevor der neue Build
  Traffic bedient.
- **Neues Webhook-Event `ZK_PAYMENT_SUCCEEDED`**, dauerhaft wie die anderen
  Settlement-Events. Ein Endpoint, der alle Events abonniert hat, erhält es; einer mit
  expliziter Liste erst, wenn das Event dort ergänzt wird.
- **Neue Variablen**, alle optional: Der Satz `ZK_PAYMENTS_TESTNET_*` schaltet die
  Funktion für `dev`-Keys ein (`npm run zk:deploy-testnet` schreibt ihn), und der
  Start lehnt einen halb konfigurierten Satz ab. `ZK_PAYMENTS_MAINNET_*` existiert und
  bleibt ungesetzt.
- **Neue Abhängigkeit** `stellar-confidential-token-sdk`, auf einen Commit ihres
  GitHub-Repositorys gepinnt (sie ist nicht auf npm); `npm ci` baut ihr `dist/` über
  ihr `prepare`-Skript. Der Server lädt sie lazy, bei der ersten Anfrage zu privaten Zahlungen.
- **Deploy-Schritt:** Fügen Sie `/v1/zk-checkout/*` der schlüssellosen APISIX-Route
  hinzu, mit CORS für `GET` und `POST` und mit `Retry-After` und `ratelimit-*` als
  freigegebenen Headern, wie bei `/v1/payment-links/*`.

### Kunden: ein Konto auf jeder Chain und Statistiken im Netzwerk des Schlüssels

- **`account` bei `POST /v1/customers` und `PATCH /v1/customers/{id}` nimmt eine Solana-
  oder Monad-Adresse** ebenso wie ein Stellar-Konto, unterschieden an ihrer Form. Eine
  Monad-Adresse wird mit EIP-55-Prüfsumme gespeichert, so wie Zahlungsabsichten einen
  Monad-Zahlenden festhalten. Ein Stellar-Konto muss jetzt seine StrKey-Prüfsumme
  bestehen: eine `G...`-Zeichenkette, die nur so aussah und die das alte Muster
  durchließ, wird mit `400` abgelehnt. Keine Migration: gespeicherte Konten bleiben
  unverändert.
- **`payments`, `succeeded` und `total` bei `GET /v1/customers` zählen nur das
  Netzwerk, auf das der Schlüssel zielt** (`prod` → `public`, `dev` → `testnet`), und
  finden den Zahlenden auf jeder Chain. Bisher addierten sie beide Netzwerke, sodass die
  Liste eines Sandbox-Schlüssels Mainnet-Zahlungen zeigte; die Zahlen können für einen
  Consumer sinken, der auf beiden bezahlt wird.

### Dashboard-Reihen: Swaps, Liquidität und Webhooks neben den Zahlungen

- **Neue Route `GET /v1/summary/series`** (`payments:read`; `period` ist `day`,
  `week`, `month` oder `year`): die Zahlen, die die Übersicht des Dashboards als
  Diagramm zeigt, in 30 Tagen, 12 Wochen, 12 Monaten oder 5 Jahren an UTC-Buckets
  (Wochen beginnen am Montag, ein Bucket ohne Aktivität ist eine Null), mit den Summen
  des Zeitfensters und denen des unmittelbar davor liegenden, für das Wachstum.
  Zahlungen tragen ihr abgewickeltes Volumen und ihre verschiedenen Zahlenden; Swaps
  jeder Art werden pro Bucket gezählt und nach Art aufgeteilt (`dex` für die
  Stellar-DEX, `chain` für Jupiter und Kuru Flow, `crossChain` für NEAR Intents,
  `usdt0` für USDT0, das von Stellar über LayerZero gesendet wird);
  Liquiditätsoperationen (`liquidity.buckets`: `count`, `succeeded`, `failed`) und
  Webhook-Zustellungen (`webhooks.buckets`: `deliveries`, `failed`) werden ebenfalls pro
  Bucket gezählt, auf denselben Buckets, zusätzlich zu ihren Summen des Zeitfensters. Es
  aggregiert nur in Postgres: keine Migration, keine neue Variable, und keine
  bestehende Antwort hat sich geändert.
- **Jede Zahl hat den Geltungsbereich der eigenen Daten des Schlüssels.** Zahlungen,
  Swaps und Liquiditätsoperationen sind die des Consumers in dem Netzwerk, auf das sein
  Schlüssel zielt (`prod` → `public`, `dev` → `testnet`); ein Sandbox-Schlüssel
  zählt also keinen Solana-, Monad- oder Cross-Chain-Swap und keinen USDT0-Transfer,
  denn diese laufen nur im Mainnet. Webhook-Zustellungen sind die des Consumers an allen seinen Endpoints, weil
  ein Endpoint zu keinem Netzwerk gehört. `GET /v1/swaps`, `GET /v1/cross-chain-swaps`
  und `GET /v1/liquidity-pools/operations` filtern nicht nach Netzwerk, ihre Summen
  können also größer sein als die der Reihe.
- **Erfolgreich, fehlgeschlagen und laufend sind eine Tabelle pro Modell** in
  `src/analytics/analytics.constants.ts`: Ein fehlgeschlagener oder abgelaufener Swap
  oder eine solche Operation zählt als fehlgeschlagen, ebenso ein erstatteter
  Cross-Chain-Swap; ein zugestellter USDT0-Transfer zählt als erfolgreich; alles, was
  nicht endgültig ist, läuft noch. Ein neuer Wert von `SwapStatus`,
  `CrossChainSwapStatus` oder `Usdt0TransferStatus` kompiliert erst, wenn er dort
  zugeordnet ist.

### Chain-übergreifende Swaps: jedes NEAR-Intents-Netzwerk und ein nullable `depositUri`

- **`originChain` und `destinationChain` nehmen 35 Netzwerk-IDs**: `stellar`,
  `solana` und `monad` wie bisher, für den Rest die Codes von 1Click (`eth`, `base`,
  `arb`, `op`, `bsc`, `pol`, `avax`, `gnosis`, `bera`, `scroll`, `xlayer`, `abs`,
  `plasma`, `hood`, `hypercore`, `btc`, `ltc`, `doge`, `bch`, `dash`, `zec`, `xrp`,
  `tron`, `ton`, `near`, `sui`, `aptos`, `movement`, `starknet`, `cardano`, `aleo`,
  `fogo`). Bestehende Anfragen und gespeicherte Zeilen ändern sich nicht;
  `recipient` und `refundTo` werden gegen das genannte Netzwerk validiert, und das
  Chain-Enum wächst in jeder Cross-Chain-Antwort.
- **`depositUri` kann `null` sein** in Cross-Chain-Swap-Antworten und in den
  `CROSS_CHAIN_SWAP_*`-Webhooks, auf einem Netzwerk ohne Wallet-Link-Standard; `qr`
  kodiert dann `depositAddress`. Ein Client, der `depositUri` ungeprüft öffnet, muss
  `null` behandeln.
- **Ein Paar innerhalb desselben Netzwerks wird auf jedem anderen Netzwerk
  quotiert** (`eth` → `eth`). Stellar, Solana und Monad antworten weiterhin mit `400`
  und verweisen auf `/v1/swaps`.
- **`GET /v1/cross-chain-swaps/assets` listet die Token aller Netzwerke**, jedes mit
  zwei neuen Feldern: `chainName` und `priceUsd` (nur indikativ, höchstens ein paar
  Minuten alt, nie zur Preisbildung genutzt). Ein Client, der unbekannte
  Antwortfelder ablehnt, muss aus dem Vertrag neu generiert werden.
- **Die Migration `20261025120000_cross_chain_deposit_uri_nullable`** entfernt das
  `NOT NULL` von `cross_chain_swap.depositUri`; nichts wird umgeschrieben. Führen Sie
  `migrate deploy` aus, bevor der neue Build Traffic bedient: Er schreibt dort `null`.

### Zahlungsabsichten: ein Checkout-Design pro Absicht

- **Neues optionales Feld `checkoutTheme`** (`classic`, `split`, `ticket` oder
  `card`) bei `POST /v1/payment-intents/tx`, `POST /v1/payment-intents/pay` und
  `PATCH /v1/payment-intents/{id}` sowie in jeder Antwort einer Zahlungsabsicht und
  in `GET /v1/payment-links/{id}`. Rein additiv: Eine Anfrage ohne das Feld verhält
  sich wie bisher, und jede bestehende Absicht antwortet `classic`. Ein Client, der
  unbekannte Antwortfelder ablehnt, muss aus dem Vertrag neu generiert werden.
- **Die Migration `20261024120000_payment_intent_checkout_theme`** fügt eine
  nullable Spalte hinzu, `payment_intent.checkoutTheme`; nichts wird umgeschrieben.
  Führen Sie `migrate deploy` aus, bevor der neue Build Traffic bedient: Jeder
  Lesezugriff auf Zahlungsabsichten wählt die Spalte aus.

### Zahlungslinks: ein öffentlicher Lesezugriff für gehostete Checkout-Seiten

- **Neue Route `GET /v1/payment-links/{id}`** (`@Public()`): eine Zahlungsabsicht, wie
  der Zahlende sie sehen darf, für den Checkout unter
  `https://payments.cosmospay.lat/<id>`. Was sie liefert und warum, steht unter API.
  Keine Migration, keine neue Variable, und keine bestehende Antwort hat sich geändert.
- **Deploy-Schritt:** Fügen Sie `/v1/payment-links/*` der schlüssellosen APISIX-Route
  hinzu (ohne `key-auth`) und erlauben Sie `https://payments.cosmospay.lat` im
  CORS-Plugin dieser Route für `GET`, mit `Retry-After` und `ratelimit-*` als
  freigegebenen Headern. Ohne die Route erhält die Seite `401`; ohne CORS verwirft der
  Browser jede Antwort.

### `X-Cosmos-Internal` muss einen MAC des Gateway-Secrets tragen

- **Ein bloßes `X-Cosmos-Internal: 1` wird abgelehnt.** `/v1/admin` beantwortet es mit `403 admin_console_only`, und der Aufrufer gilt nirgends mehr als intern: Für ihn gelten die Rate-Limits pro Consumer, und seine Zeilen im Request-Log werden nicht markiert. Der Header trägt jetzt `v1.<unix seconds>.<hex>`, einen HMAC-SHA256 mit `APISIX_GATEWAY_SECRET` als Schlüssel, der innerhalb von fünf Minuten um die Serveruhr akzeptiert wird (`src/admin/console-marker.ts`).
- **Ops-Skripte, die `/v1/admin` direkt aufrufen, müssen den Marker bei jedem Aufruf erzeugen.** Das `openssl`- + `curl`-Snippet am Ende des Eintrags zu `ADMIN_API_CREDENTIALS` weiter unten erledigt das.
- **Rollen Sie den Dienst und die Entwicklerplattform gemeinsam aus.** Den Marker erzeugt jetzt die Konsole. Eine alte Konsole gegen diesen Dienst erhält bei jedem Admin-Aufruf `403`; eine neue Konsole gegen einen älteren Dienst funktioniert weiter, weil der ältere Dienst jeden Wert außer `0`, `false`, `no` und `off` zulässt. Wenn beide nicht gleichzeitig ausgerollt werden können, rollen Sie zuerst die Entwicklerplattform aus.
- **Keine neue Umgebungsvariable.** Der MAC wird mit `APISIX_GATEWAY_SECRET` gebildet, das Dienst und Konsole bereits teilen.

### Strengere Empfängerfelder und Admin-Listenabfragen

- **`POST /v1/kyc/receivers` und `PUT /v1/kyc/receivers/{id}` lehnen fehlerhafte Identitätsfelder mit `400` ab.** `country` und `id_doc_country` (auf oberster Ebene und in `owners[]`) müssen ISO-3166-1-Alpha-2-Codes in Großbuchstaben sein (`US`, nicht `us` oder `USA`); `date_of_birth` (auf oberster Ebene und in `owners[]`) und `formation_date` müssen ISO-8601-Zeitpunkte mit Offset sein (`1985-04-12T00:00:00.000Z`, nicht `1985-04-12`); `owners[].ownership_percentage` muss eine Zahl von 0 bis 100 sein; `website` muss eine absolute `http`/`https`-URL ohne Zugangsdaten sein. Bisher wurde jedes davon wie eingegeben gespeichert und scheiterte bei BlindPay erst beim Aktivieren des Empfängers, nach der Prüfung.
- **Abfragen der `/v1/admin`-Listen werden validiert.** Ein für diese Liste unbekannter `status`, ein `take` außerhalb von 1–200, ein negatives `skip` oder ein Parameter, den die Route nicht kennt, ergibt jetzt `400`; ein ungültiger `status` erreichte bisher die Datenbank und kam als `500` zurück. Die Standardwerte bleiben (`take=50`, `skip=0`).
- **Die Admin-Lesezugriffe auf Empfänger, Payins und Payouts liefern eine explizite Feldliste.** Es sind die bisher gelieferten Felder; eine später zu diesen Tabellen hinzugefügte Spalte wird erst geliefert, wenn sie aufgeführt ist.

### BlindPay: Zeilen vor dem Provider-Aufruf und ein Abschluss pro Zahlung

- **Die Migration `20261006120000_blindpay_pending_rows`** macht `payin.blindpayId`
  und `payout.blindpayId` nullable, ergänzt beide um `executionKey` (eindeutig) und
  `lastCheckedAt` und ergänzt `blindpay_webhook_event` um `environment`,
  `blindpayId`, `appliedAt` und `lastAttemptAt`. Bestehende Zustellungszeilen werden
  als angewendet markiert.
- **Keine Antwort ändert ihre Form.** Zeilen, die noch auf eine Provider-ID warten
  (`pending_provider`, `provider_unconfirmed`), geben die Tenant-Routen nicht zurück;
  die Admin-Listen `/v1/admin/payins` und `/v1/admin/payouts` zeigen sie, mit
  `blindpayId: null`.
- **`PAYIN_COMPLETED` und `PAYOUT_COMPLETED` werden dedupliziert** wie die anderen
  terminalen Events: Ein zweiter Abschluss unter einer neuen `svix-id` erzeugt kein
  zweites Event mit neuer `evt_` mehr. Andere BlindPay-Events werden nur dann erneut
  gesendet, wenn sich die Zeile tatsächlich geändert hat.
- **Der BlindPay-Reconciler läuft mit dem Settlement-Observer**
  (`OBSERVER_ENABLED`); wer den Observer abschaltet, schaltet auch ihn ab.

### Payment Intents: eine Transaktion begleicht einen Intent, über alle Tenants hinweg

- **Die Migration `20261006130000_payment_settlement`** legt `payment_settlement` an und füllt sie aus jedem SUCCEEDED-Intent. Wo ein Hash bereits mehrere Intents beglichen hat, behält der früheste den Anspruch; die Migrationsdatei enthält die Abfrage, die die übrigen zur Prüfung auflistet.
- **Eine Transaktion, die bereits einen Payment Intent — gleich welchen Consumers — beglichen hat, begleicht keinen weiteren mehr.** `POST /v1/payment-intents/{id}/validate` und `PATCH /v1/payment-intents/{id}` mit `status: SUCCEEDED` antworten `409 transaction_already_settled` und lassen den Intent unverändert. Das Ziel ist an keinen Consumer gebunden und das Memo wählt der Aufrufer, also konnte ein anderer Tenant — oder jeder Aufrufer unter dem geteilten Public Key — einen Intent Punkt für Punkt kopieren und von der Transaktion dessen Zahlers beglichen werden. Der Observer behandelt einen solchen Treffer als keine Zahlung: Der Intent bleibt PENDING und läuft unbezahlt ab.
- **Die Zahlung geht an den ältesten Intent, den sie bezahlt.** Ein Intent erhält dasselbe `409 transaction_already_settled`, wenn die Transaktion auch einen älteren Intent eines anderen Consumers bezahlt. Eine nach dem Original angelegte Kopie verliert also auch dann, wenn ihre Abrechnung zuerst läuft, und das Original wird im nächsten Durchlauf beglichen. Eine VOR dem Original angelegte Kopie gewinnt dagegen, aber nur, solange sie offen ist: Ein EXPIRED-Intent hat Vorrang vor niemandem, also wird das Original beglichen, sobald die Kopie abgelaufen ist. Dafür muss das Memo des Originals vorab bekannt sein, also lassen Sie die Memos von diesem Dienst erzeugen (`memo` weglassen), statt vorhersagbare wie Bestellnummern zu senden. Die Kehrseite der Regel: Eine Zahlung, die nach dem Ablauf des Originals eingeht, kann an eine neuere, noch nicht abgelaufene Kopie gehen. Auf Monad deckt das auch eine Kopie ab, die an die Deposit-Adresse eines anderen Intents bezahlt wurde, dessen Zahlung die Weiterleitung des Relayers unter einem anderen Hash beglichen hat. Nur ein Rivale, den die Chain als bezahlt bestätigt, lehnt eine Abrechnung ab, nie die Anzahl der Rivalen, und ein Rivale muss dieselbe Zahlung beschreiben (Memo, Ziel, Asset und Betrag auf Stellar). **Monad ohne Relayer ist die Ausnahme:** Eine direkte Zahlung trägt nichts, was dem Intent allein gehört — Ziel, Token und Betrag sind öffentlich —, daher sind zwei Direct-Mode-Intents für dieselbe Adresse und denselben Betrag nicht unterscheidbar und werden nicht nach Alter gereiht; wer zuerst abrechnet, erhält die Zahlung. Nutzen Sie auf Monad die Deposit-Adressen des Relayers und auf Stellar vom Dienst erzeugte Memos.
- **`DELETE /v1/payment-intents/{id}` antwortet `409 operation_in_flight`**, wenn sich der Status des Intents zwischen dem Lesen und dem Löschen ändert, typischerweise weil er gerade bezahlt wurde. Früher wurde er trotzdem gelöscht.

### Wallet-Anmeldung: die Signer einer wiederhergestellten Wallet folgen `STELLAR_NETWORK`

- **`WALLET_AUTH_SIGNERS_HORIZON_URL` nutzt jetzt standardmäßig den Horizon von `STELLAR_NETWORK`** (`STELLAR_HORIZON_URL_PUBLIC` / `STELLAR_HORIZON_URL_TESTNET`, sonst den von SDF), nicht mehr immer den des öffentlichen Netzes. Er wird gelesen, wenn eine per SEP-30 wiederhergestellte Wallet `POST /v1/wallet/auth/finish` mit dem Schlüssel signiert, der ihren Master ersetzt hat. Auf einem Testnet-Deployment ging die Abfrage ans Mainnet, fand kein Konto, und die Anmeldung jeder wiederhergestellten Wallet antwortete `400 wallet_signature_invalid`.
- **`WALLET_RECOVERY_SPONSOR_NETWORK_PASSPHRASE` und `WALLET_RECOVERY_SPONSOR_HORIZON_URL` folgen ihm ebenfalls**, damit der Sponsor das Konto auf demselben Ledger liest.
- **Deploy-Schritt:** `STELLAR_NETWORK` selbst ist standardmäßig `testnet`. Ein Deployment, das Mainnet-Wallets bedient und die Variable nicht setzt (API-Keys wählen das Netz pro Request), muss jetzt `STELLAR_NETWORK=public` oder diese drei Variablen explizit setzen. Sonst können sich wiederhergestellte Mainnet-Wallets nicht mehr anmelden, und ein konfigurierter Sponsor baut Testnet-Transaktionen.
- **Es wird immer nur ein Ledger gelesen.** Beide zu prüfen würde einen Schlüssel, der auf dem anderen Netz zur selben Adresse hinzugefügt wurde, für dieses signieren lassen.

### Wallet-Backups: eine E-Mail-Wiederherstellungstür, verwahrt von den beiden Recovery-Servern

- **Die Migration `20261004120000_recovery_backup_shares`** fügt `recovery_backup_share` hinzu.
  Nur ein Recovery-Server (`RECOVERY_ROLE`) schreibt sie; führen Sie die Migration auf beiden aus.
- **Neue Routen auf den Recovery-Servern:** `PUT`, `GET` und `DELETE /v1/sep30/shares/{address}`,
  `@Public()` wie der Rest von SEP-30 und über dieselbe schlüssellose Route ausgeliefert. Die
  Wallet teilt einen Zufallsschlüssel in zwei Hälften, hinterlegt je eine Hälfte mit dem
  SEP-10-Token des Kontos bei jedem Server und versiegelt den Datenschlüssel des Backups unter
  dem ganzen Schlüssel als `recovery`-Tür. Wer die E-Mail gegenüber BEIDEN Servern nachweist
  (das Authentik-ID-Token oder der eigene E-Mail-Code jedes Servers), erhält beide Hälften: Das
  Backup öffnet sich, und die Person setzt ein neues Passwort. Der Seed — und die Adresse auf
  jeder Chain — bleibt erhalten, anders als bei SEP-30, das nur das Stellar-Konto wiederherstellt.
- **Das zusätzliche Vertrauen:** Ein Server allein hält nur Zufallsrauschen. Beide Server
  zusammen, oder wer das Postfach kontrolliert UND beide Server dazu bringt, es zu akzeptieren,
  können ein Backup mit dieser Tür öffnen. Betreiben Sie beide auf getrennter Infrastruktur mit
  getrennten `MAIL_*`-Absendern, wie SEP-30 es bereits verlangt.
- **`GET /v1/sep30/shares` (ohne Adresse) listet alle unter dem nachgewiesenen Postfach
  hinterlegten Hälften**, geblättert über `after` wie `GET /v1/sep30/accounts`. Wer mehrere
  Wallets unter einer E-Mail gesichert hat, vergisst das Passwort für alle zugleich; ein Nachweis
  pro Server bringt jetzt jedes Backup zurück statt nur des neuesten. Nur mit einem
  Identitäts-Token: das SEP-10-Token eines Kontos erhält `403`, da es seine eine Hälfte bereits
  über die Adresse erreicht.
- **`isBackupBox` akzeptiert einen `recovery`-Slot in einer `v: 4`-Box**, neben mindestens einem
  Passwort- oder Passkey-Slot. Eine Box, deren einzige Tür `recovery` ist, wird abgelehnt.
- **Der E-Mail-Code eines Recovery-Servers** geht jetzt auch an ein Postfach, das dort nur eine
  Backup-Hälfte hält.

### Swaps auf Solana und Monad: `chain` auf `/v1/swaps` und eine neue Tabelle

- **Die Migration `20261003120000_chain_swaps`** legt die Tabelle `chain_swap` an.
  Nichts Bestehendes ändert sich: `/v1/swaps` ohne `chain` antwortet Byte für Byte
  wie bisher.
- **`/v1/swaps` nimmt `chain`** (`stellar` | `solana` | `monad`) in den Bodies von
  Quote und Create sowie als Query-Parameter der Liste. Für Solana und Monad
  antworten Create, der Einzelabruf und Submit mit einer `ChainSwapEntity`
  (`oneOf` im Vertrag).
- **`POST /v1/swaps/{id}/submit`:** `signedXdr` ist nicht mehr Pflicht, wenn
  `signedTransaction` gesendet wird. Ein Stellar-Swap braucht es weiterhin, mit
  derselben Meldung.
- **`/v1/cross-chain-swaps` lehnt jetzt jedes Paar auf derselben Chain ab** — früher
  quotierte es Solana → Solana und Monad → Monad über NEAR Intents — und verweist
  auf `/v1/swaps`.
- **Lehnt ein Solana- oder Monad-Node einen Broadcast ab, ist das
  `400 transaction_rejected`**, nicht mehr `502 provider_error`. Das gilt auch für
  den Relayer des Monad-Einzahlungs-Forwarders, der wie bisher loggt und es erneut
  versucht.
- **Vor dem Aktivieren:** `SOLANA_SWAP_FEE_WALLET` setzen und dessen Token-Konto für
  jede erwartete Output-Mint anlegen, `MONAD_SWAP_FEE_WALLET` setzen und für
  Produktionsvolumen einen `KURU_API_KEY` besorgen.

### Chain-übergreifende Swaps: ein neues Modul, eine neue Tabelle und sechs Webhook-Events

- **Die Migration `20261002120000_cross_chain_swaps`** legt die Tabelle
  `cross_chain_swap` an und hängt sechs Werte an `WebhookEventType` an:
  `CROSS_CHAIN_SWAP_CREATED`, `_UPDATED`, `_SUCCEEDED`, `_REFUNDED`, `_FAILED`,
  `_EXPIRED`. Nichts Bestehendes wird umgeschrieben.
- **Neue Routen unter `/v1/cross-chain-swaps`**, die die Scopes `swaps:read` /
  `swaps:write` wiederverwenden; der gemeinsame öffentliche Key erreicht assets,
  quote, create und deposit, nie die beiden Lesezugriffe.
- **Vor dem Aktivieren:** `NEAR_INTENTS_FEE_RECIPIENT` (ein NEAR-Konto) setzen, sonst
  antwortet jeder Plan mit Provision mit `503 misconfigured`, und
  `NEAR_INTENTS_API_KEY` setzen, sonst erhebt 1Click eine eigene Gebühr und behält die
  Hälfte der Provision.
- **`provider_error` ist jetzt auch ein `400`**: Lehnt NEAR Intents ein Quote ab
  ("amount is too low for bridge"), kann der Aufrufer das ändern, daher kommt es als
  `400 provider_error` mit dem Grund von 1Click an, wie schon ein 4xx von BlindPay.
### Wallet-Backups: Argon2id und Verschlüsselung im Ruhezustand

- **Setzen Sie `WALLET_BACKUP_ENCRYPTION_KEY` vor dem Deployment**
  (`openssl rand -base64 32`); der Start verweigert eine Anmeldetür ohne ihn. Jede
  gespeicherte Box wird damit erneut verschlüsselt (AES-256-GCM, an ihr `chain:address`
  gebunden), sodass ein Dump, eine Replik oder ein Backup der Datenbank keine Kopie von
  jemandes Backup ist. Führen Sie danach einmal **`npm run backups:reencrypt`** aus: Es
  verschlüsselt die zuvor geschriebenen Zeilen. Rotation: alten Schlüssel nach
  `WALLET_BACKUP_ENCRYPTION_PREVIOUS_KEYS` verschieben, neuen setzen, Skript ausführen, alten
  entfernen.
- **`v: 4`-Boxen werden akzeptiert**: die Slot-Form von v3 mit einer Argon2id-Passworttür
  (`kdf: "argon2id"`, `m` ≥ 19 MiB, `t` ≥ 2). Die Wallet versiegelt jedes neue Backup als v4
  (64 MiB, 2 Durchläufe) und versiegelt eine reine Passwort-v2/v3-Box bei der
  Wiederherstellung erneut als v4. v2 und v3 werden weiter akzeptiert und ausgeliefert.
- **Die Wallet verlangt ein 12-stelliges Passwort**, das nicht gängig ist; bestehende
  Passwörter funktionieren weiter, bis sie geändert werden.
- **Die Datenbank selbst** braucht weiterhin Verschlüsselung auf Speicherebene (Festplatte /
  Volume), verschlüsselte Backups und auf diesen Dienst beschränkten Zugriff: Der
  Ruheschlüssel schützt die Backup-Spalte, nicht die übrigen Zeilen.

### Wallet-Backups: eines pro Wallet, alle bei der Anmeldung wiederhergestellt

- **Die Migration `20261001120000_wallet_backups_per_wallet`** ersetzt die Regel „ein Backup
  pro Konto“ durch „eines pro `(chain, address)` im Konto“. Bestehende Zeilen bleiben
  unverändert.
- **`POST /v1/wallet/auth/oauth/claim` und `email/verify` liefern `backups`**, alle Boxen des
  Kontos, die neueste zuerst. `backup` bleibt als die neueste erhalten und ist veraltet.
- **`POST /v1/wallet/auth/finish` mit einem `backup` für ein anderes Wallet fügt es hinzu**;
  es antwortet nicht mehr `backup_conflict`. Eine Box desselben Wallets ersetzt dessen eigene.
  `replaceBackup` wird akzeptiert und ignoriert. Bis zu 20 Wallets pro Konto; das 21. ist
  `400 wallet_backup_limit`.

### Die Entwicklerplattform verlässt den Anfragepfad

- **Entfernte Variablen:** `WALLET_AUTH_CONSOLE_URL`, `WALLET_AUTH_CONSOLE_SECRET`,
  `RECOVERY_EMAIL_DELIVERY_URL`, `RECOVERY_EMAIL_DELIVERY_SECRET`. Sie werden
  ignoriert.
- **Die E-Mail-Tür braucht jetzt** `MAIL_FROM` + `MAIL_RESEND_API_KEY` / `MAIL_SMTP_*` (einen bei
  Resend verifizierten Absender) **und** `APISIX_ADMIN_URL` + `APISIX_ADMIN_KEY`. Ohne
  beide meldet `GET /v1/wallet/auth/providers` `email: false`; eine Anmeldung über
  einen Provider schließt den Callback zwar ab, aber `POST /v1/wallet/auth/finish`
  antwortet `503 misconfigured`, bis das Admin-Paar gesetzt ist. Jedes Paar wird
  gemeinsam gesetzt, sonst verweigert der Start.
- **Ein Wiederherstellungsserver, der Codes per E-Mail versandte,** setzt
  `RECOVERY_EMAIL_CODES=true` und sein eigenes `MAIL_*`. `APISIX_ADMIN_KEY` auf einem
  Wiederherstellungsserver verhindert den Start.
- **Neue Route `GET /v1/public-key`** (`@Public()`), gespeist aus
  `PUBLIC_API_KEY_DEV` / `PUBLIC_API_KEY_PROD`: Übernehmen Sie die Werte, die die
  Plattform für den öffentlichen Key ausgestellt hat. Fügen Sie den Pfad der
  schlüssellosen APISIX-Route hinzu (ohne `key-auth`), sonst erhalten Wallets `401`.
- **Wallet-Keys liegen jetzt unter `cosmos_wallet_<accountId>`**; zu den von der
  Plattform provisionierten Konten siehe den Abschnitt oben. Die Antwortformen
  bleiben unverändert.
- **`POST /v1/wallet/auth/finish` ohne `backup`** verbindet die signierende Wallet mit dem Konto und liefert dessen Keys: Es antwortet nicht mehr `backup_conflict`, wenn das Konto eine andere Wallet sichert, und verschiebt die `address` des Kontos nicht mehr. Mit `backup` hat sich nichts geändert. So verbindet sich jetzt eine aus einer Seed importierte Wallet mit Cosmos Pay.
- **`POST /v1/aliases/{name}/recovery` steht Keys mit `payments:write` offen, auch dem gemeinsamen öffentlichen Key**, und antwortet nur `{ accepted: true }`: Dieser Dienst versendet das Token selbst per E-Mail, daher fallen `token`, `email` und `expiresAt` aus der Antwort weg und die Plattform-Konsole ist nicht mehr beteiligt (die Route liefert kein `403 admin_console_only` mehr). Benötigt `MAIL_*`; ohne antwortet die Route `503 misconfigured`.
- **Keine Migration.**

### Solana und Monad; BlindPay und DeFindex werden native Plugins

- **Die Migration `20260930120000_multichain`** fügt `payment_intent`,
  `alias_address`, `alias_challenge`, `wallet_account` und `wallet_backup` die Spalte
  `chain` (Standard `stellar`) hinzu, dazu `assetDecimals`, `chainReference` und
  `chainCursor` in `payment_intent`, und erweitert den eindeutigen Index der
  Alias-Adressen auf `(aliasId, chain, network, address)`. Jede bestehende Zeile
  bleibt Stellar; nichts wird umgeschrieben.
- **BlindPay (KYC, Onramp, Offramp) und DeFindex werden nur ausgeliefert, wenn
  `PLUGINS_ENABLED` `blindpay` / `defindex` aufführt.** Ein Deployment, das ihre
  Schlüssel gesetzt hatte und die Slugs nicht ergänzt, verliert `/v1/kyc`,
  `/v1/onramp`, `/v1/offramp`, `/v1/blindpay/webhooks`, `/v1/defindex` und die
  BlindPay-Routen unter `/v1/admin` (404), und der Start protokolliert eine Warnung
  mit dem Slug. Setzen Sie vor dem Deployment z. B.
  `PLUGINS_ENABLED=blindpay,defindex`. Routen, Scopes, Tabellen und Antworten bleiben
  ansonsten unverändert.
- **Die BlindPay-Variablen werden beim Start des Plugins geprüft**, nicht von der
  Umgebungsvalidierung: eine halb konfigurierte Instanz verhindert den Start
  weiterhin, aber nur dort, wo `blindpay` eingeschaltet ist.
- **`GET /v1/admin/summary` enthält `fiat` nur mit eingeschaltetem `blindpay`**,
  und `GET /v1/admin/consumers` zählt `blindpayReceivers`, `payins` und `payouts` nur
  dann. Das `volume` der Übersicht beschriftet eine Solana- oder Monad-Zeile als
  `<chain>:<asset>`.
- **Neue Antwortfelder** (additiv): `chain` und `chainReference` an
  Zahlungsabsichten; `chain` an Alias-Adressen, Auflösungen und by-address-Zeilen;
  `chain` und `address` an Wallet-Backups, neben `stellarAddress`; `chain` an den
  Zeilen `volume`, `recent` und den Salden des Dashboards, die jetzt je Chain
  gruppiert werden — SOL und MON fallen nicht mehr mit XLM zusammen.
- **`txHash` akzeptiert die Form jeder Chain** bei `validate` und `PATCH` und wird
  gegen die Chain der Absicht geprüft (sonst `400 validation_failed`). Nur Hex wird
  kleingeschrieben; eine Solana-Signatur wird so gespeichert, wie sie ankommt.
- **Die Alias-Auflösung ohne `?chain=` liefert nur Stellar-Adressen.**
- **Neue Variablen**, alle optional (öffentliche RPCs als Standard):
  `SOLANA_RPC_URL_MAINNET`, `SOLANA_RPC_URL_DEVNET`, `SOLANA_RPC_TIMEOUT_MS`,
  `MONAD_RPC_URL_MAINNET`, `MONAD_RPC_URL_TESTNET`, `MONAD_RPC_TIMEOUT_MS`,
  `MONAD_LOG_BLOCK_RANGE`. Der Beobachter fragt jetzt auch Solana und Monad nach
  offenen Absichten auf diesen Chains ab.
- **`/wallet/console/provision` der Entwicklerplattform** erhält jetzt `chain` und
  `address` sowie `stellarAddress: null` bei einer Solana- oder Monad-Anmeldung; sie
  muss das akzeptieren, bevor Wallets diese Chains anbieten.
- **Monad-Einzahlungsadressen** sind nur mit `MONAD_RELAYER_PRIVATE_KEY` aktiv;
  die Migration legt zusätzlich `evm_deposit_address` an, und Absichten erhalten
  `networkFee`. Ohne den Schlüssel verhalten sich Monad-Absichten wie bisher
  (Zahlung direkt an den Händler).
- **Keine Änderung an APISIX.**

### Plugins: ein neues Modul, zwei neue Tabellen und zwei neue Scopes

`/v1/plugins` ist neu; keine bestehende Route und keine Antwort hat sich geändert. Beim
Deployment:

- **Die Migration `20260929120000_plugins`** legt `plugin_installation` und
  `plugin_record` an. Keine Core-Tabelle ändert sich.
- **Die Scopes `plugins:read` und `plugins:write` sind neu.** Bestehende Keys haben sie
  nicht und erhalten `insufficient_scope`; vergib sie über die Entwicklerplattform.
- **Nichts läuft, bevor `PLUGINS_ENABLED` ein Plugin auflistet**, und dann nur für die
  Tenants, die es installiert haben. `plugins/example` ist vorinstalliert und
  deaktiviert.
- **`typescript` ist jetzt eine Laufzeitabhängigkeit**: Die `index.ts` der Plugins wird
  beim Start transpiliert. Entferne es nicht aus Produktionsinstallationen.
- **Setze `PLUGINS_SECRET`**, bevor du ein Plugin mit geheimen Einstellungen
  aktivierst — sonst verweigert der Start. `PLUGINS_TRUSTED_KEYS` fügt Signierer neben
  denen des Supports hinzu.
- **Liefere den Ordner `plugins/` mit dem Build aus.** Er wird beim Start aus dem
  Arbeitsverzeichnis gelesen, neben `dist/`; ein Deployment, das nur `dist/` und
  `node_modules/` kopiert, stellt keine Plugins bereit, und ein aktiviertes bricht den
  Start ab.
- **Node muss mit `--no-node-snapshot` laufen, wenn ein Plugin aktiviert ist** — die
  Sandbox (`isolated-vm`, ein natives Modul) verlangt es, sonst verweigert der Start.
  Alle npm-Skripte übergeben es (`start`, `start:prod`, `test`, …); ein anders
  gestarteter Prozess braucht es im Befehl oder in `NODE_OPTIONS`.
- **Keine APISIX-Änderung:** Die Catch-all-Route leitet `/v1/plugins` bereits weiter.
- **Neue Fehlercodes:** `plugin_not_installed`, `plugin_consent_mismatch`,
  `plugin_rejected`, `plugin_quota_exceeded`, `plugin_failed`.

### Pollar wurde entfernt

Alles unter `/v1/pollar` ist entfallen — die OAuth-Bridge (`/v1/pollar/oauth/*`), die
Wallet- und Trustline-Bereitstellung (`/v1/pollar/wallets/*`) und `/v1/pollar/users` —
zusammen mit den Fehlercodes `pollar_identity_required`, `pollar_identity_mismatch` und
`elevated_key_required` sowie allen `POLLAR_*`-Variablen. Die Routen antworten jetzt mit `404`.

- **Die Migration `20260927120000_remove_pollar`** löscht `pollar_oauth_session` und
  `pollar_user_wallet`. Sie lässt sich nicht rückgängig machen: Sichern Sie die beiden
  Tabellen vorher, wenn Sie deren Verlauf brauchen.
- **Löschen Sie die APISIX-Routen für `/v1/pollar/*`**, insbesondere die Callback-Route
  ohne key-auth, und entfernen Sie die `POLLAR_*`-Variablen — sie werden ignoriert.
- **Keys können weiterhin `pollar:*`-Scopes tragen.** Nichts prüft sie mehr.
- **Die Advisory-Lock-IDs `881_005` und `881_007` sind außer Dienst** und werden nie
  wiederverwendet.
- **Wallets:** Die Cosmos Wallet entfernt jede Pollar-Wallet beim nächsten Start vom Gerät.
  Das Guthaben bleibt bei Pollar, unter derselben Adresse.

### Korrekturen aus dem Security-Review

Die meisten dieser Änderungen betreffen einen sich korrekt verhaltenden Aufrufer nicht;
prüfen Sie vor dem Deployment die Spalte „Wer es bemerkt“.

| Änderung | Wer es bemerkt | Warum |
| -------- | -------------- | ----- |
| `POST /v1/aliases/:name/recovery` ist **nur für die Plattform-Konsole**: Ein API-Key erhält `403 admin_console_only`, und die Route wurde aus dem veröffentlichten Vertrag entfernt | Jeder, der Wiederherstellungen mit einem API-Key gestartet hat | Die Antwort enthält das Wiederherstellungs-Token, das die Kontrolle über das Postfach des Inhabers belegt |
| Das Abschließen einer Wiederherstellung für einen `SUSPENDED`-Alias ergibt `404` | Niemand mit legitimen Absichten | Ein vor einer Sperre ausgestelltes Token konnte die Sperre durch den Operator umgehen |
| `@Public()`-Routen (BlindPay-Webhook, Health) ignorieren `X-Consumer-Username` | Dashboards: Diese Anfragen werden jetzt als anonym protokolliert | Diese Routen haben kein key-auth, der Header kam also vom Client |
| Ablehnungen durch `AdminGuard` und `ConsoleOnlyGuard` werden auf `warn` protokolliert | Operatoren | Guards laufen vor dem Access-Log, sodass abgewiesene Anfragen keine Spur hinterließen |
| Beide `POST …/trustlines`-Routen teilen sich ein `429`-Budget von 20 Aufrufen pro 10 Minuten | Skripte, die Trustlines massenhaft hinzufügen | Jede Trustline bindet 0.5 XLM aus der Funding-Wallet des Operators |
| `GET /v1/offramp/payouts/:id` liefert `raw`, `consumerId`, `receiverId`, `quoteId`, `bankAccountId` und `updatedAt` nicht mehr; die Antwort beim Anlegen eines virtuellen Kontos liefert `raw`, `receiverId`, `consumerId` und `updatedAt` nicht mehr | Aufrufer, die diese Felder lesen | `raw` ist das gespeicherte Objekt von BlindPay mit Bank- und Begünstigtendaten |
| `POST /v1/kyc/upload` liefert `400` bei mehr als 4 Textfeldern, einem Feld über 1 KiB, einer zweiten Datei oder Dateibytes, die nicht zum deklarierten Typ passen | Niemand, der einen wohlgeformten Upload sendet | Felder waren unbegrenzt, und die Typprüfung vertraute dem `Content-Type` des Clients |
| `POST /v1/payment-intents/tx` und `/pay`: Dasselbe Memo mit irgendeiner abweichenden Kondition ergibt `409 idempotency_conflict`. Ein identischer Wiederholungsversuch liefert weiterhin den gespeicherten Intent (`2` und `2.0` sind derselbe Betrag) | Aufrufer, die ein Memo für verschiedene Zahlungen wiederverwenden | Unter dem gemeinsamen öffentlichen Key gab ein Memo, das jemand anderes zuerst angelegt hatte, dessen Intent zurück |
| `POST /v1/payment-intents/:id/validate` setzt `FAILED` nur bei einer fehlgeschlagenen Transaktion, die die eigene Zahlung dieses Intents ist; jede andere fehlgeschlagene Transaktion ergibt `valid: false` bei unverändertem Status. Eine Transaktion, die mehr als 60 s vor dem Anlegen des Intents abgeschlossen wurde, wird abgewiesen ("Transaction predates this payment intent") — bei validate, bei `PATCH {status: SUCCEEDED}` und im Observer | Niemand mit legitimen Absichten | Jede beliebige fehlgeschlagene Transaktion konnte einen Intent scheitern lassen, und eine alte Zahlung mit denselben Konditionen konnte einen neuen begleichen |
| `PATCH /v1/payment-intents/:id`, das `txHash` bei einem Intent in einem Endzustand ändert, ergibt `400 invalid_state_transition`; eine Statusänderung, die mit dem Schreibvorgang konkurriert, ergibt `409 operation_in_flight` | Niemand mit legitimen Absichten | Es konnte den Abwicklungsnachweis eines `SUCCEEDED`-Intents überschreiben |
| Der Payment-Intent-Observer gleicht pro Tick höchstens 10 Intents pro Consumer ab und durchsucht nie abgelaufene Zeilen | Operatoren, die den Durchsatz des Observers beobachten | Ein einzelner Consumer konnte die Abwicklung aller anderen Mandanten verzögern |
| `POST /v1/swaps`, `/v1/liquidity-pools/deposit` und `/withdraw`: Ein wiederverwendeter `Idempotency-Key` mit einer abweichenden Anfrage — einem anderen Memo oder einer anderen Slippage, dem anderen Netzwerk oder einem für eine Auszahlung wiederverwendeten Einzahlungs-Key — ergibt `409 idempotency_conflict`. Eine Wiederholung mit ungültigem Asset, ungültiger Slippage oder ungültigem Memo erhält jetzt das normale `400` | Clients, die einen Key für verschiedene Operationen wiederverwenden | Unter dem gemeinsamen öffentlichen Key konnte jemand unter einem erratbaren Key vorab einen Envelope anlegen, der dann beim Wiederholungsversuch eines anderen Benutzers zurückgegeben wurde |
| `POST /v1/liquidity-pools/withdraw` antwortet nicht mehr mit `409 operation_in_flight` auf eine laufende Auszahlung, deren Sequenznummer das Konto noch nicht verwendet hat (ein unsignierter oder aufgegebener Envelope) | Wallet-Benutzer, die blockiert waren | Ein für das Konto eines anderen gebauter Envelope konnte Auszahlungen aus dieser Position unbegrenzt blockieren |
| Der Settlement-Observer übernimmt pro Tick höchstens 10 Zeilen pro Consumer pro Tabelle, und `GET /v1/liquidity-pools/positions` liest Horizon über eine einzige paginierte Auflistung statt über eine Anfrage pro Pool | Operatoren | Ein einzelner Consumer konnte die Abwicklung aller anderen verzögern, und viele Pool-Anteile bedeuteten unbegrenzt viele Horizon-Aufrufe |
| `GET /v1/onramp/payins/:id` liefert `receiverId` und `updatedAt` nicht mehr — dieselbe Form, die `GET /v1/onramp/payins` liefert | Aufrufer, die diese beiden Felder aus dem Einzelabruf eines Payins lesen | Derselbe Payin konnte in zwei Formen zurückkommen |
| `POST /v1/kyc/upload` mit einer Datei über 10 MiB ergibt `413` mit `code: "payload_too_large"`; bisher war es `internal_error` | Integratoren, die nach `code` verzweigen | Es ist ein Limit auf Seiten des Clients, kein Serverfehler |
| `POST /v1/liquidity-pools/deposit`, `/withdraw`, `GET /v1/liquidity-pools/operations`, `/operations/:id`, `POST /v1/liquidity-pools/operations/:id/submit` und die `LIQUIDITY_*`-Webhooks enthalten jetzt `memo` (die MEMO_ID des Aufrufers oder `null`). Operationen, die vor der Migration `20260915120000_liquidity_pool_operation_memo` erstellt wurden, liefern `null`, auch wenn ihr Envelope eine trägt | Niemand, außer ein Client lehnt unbekannte Felder ab | Das Memo war nur im XDR gespeichert |
| Der veröffentlichte Vertrag für `GET /v1/swaps` und `GET /v1/liquidity-pools/operations` führt `qr` und `commissionMemo` bei Listeneinträgen nicht mehr auf. Die Antworten bleiben unverändert — diese beiden Felder wurden dort nie gesendet; man erhält sie über den Einzelabruf | Aus der OpenAPI-Spezifikation generierte Clients | Der Vertrag beschrieb Listeneinträge in der Form des Einzelabrufs |
| Der Dienst verweigert den Start, wenn `APISIX_GATEWAY_SECRET` ein Platzhalter ist — der Wert, den `.env.example` früher auslieferte, oder alles, was `replace-with`, `change-me`, `your-secret` oder `placeholder` enthält —, und `.env.example` lässt sie jetzt leer | Deployments, die noch den aus `.env.example` kopierten Wert verwenden | Dieser Wert ist öffentlich und lang genug, um die 32-Zeichen-Untergrenze zu erfüllen, sodass jeder, der den Dienst erreichen konnte, jeden beliebigen Consumer benennen und `/v1/admin` erreichen konnte |
| Der Dienst verweigert den Start, wenn `BLINDPAY_WEBHOOK_SECRET` gesetzt ist, sein Schlüssel (das Base64 nach `whsec_`) aber fehlgeformt ist oder zu weniger als 24 Byte dekodiert, und `POST /v1/blindpay/webhooks` weist jede Zustellung ab, solange der konfigurierte Schlüssel unbrauchbar ist | Deployments mit einem abgeschnittenen oder falsch getippten Secret, deren BlindPay-Webhooks bereits fehlschlugen | Node dekodiert ungültiges Base64 ohne Fehler zu einem kurzen oder leeren HMAC-Schlüssel, und eine mit einem leeren Schlüssel signierte Zustellung kann von jedem gefälscht werden |
| `GET /v1/health/readiness` beantwortet eine fehlgeschlagene Prüfung mit dem Standard-Fehlerumschlag (`error: "Service Unavailable"`); früher legte sie den Health-Report, einschließlich der Datenbank-Fehlermeldung, in `error` ab | Probes, die den Report aus dem Body statt aus dem Statuscode lesen | Die Route ist `@Public()`, und die Meldung von Prisma nennt Datenbank-Host und -Benutzer |
| `POST /v1/onramp/receivers/:id/virtual-accounts` ergibt `403 account_disabled`, wenn der Receiver oder der Receiver, dem `blockchain_wallet_id` gehört, deaktiviert ist | Niemand mit legitimen Absichten | Es war die eine Fiat-Operation, die der Kill-Switch nicht abdeckte: Ein deaktiviertes Konto konnte weiterhin eine neue Einzahlungs-Rail eröffnen |
| `POST /v1/swaps/:id/submit` und `POST /v1/liquidity-pools/operations/:id/submit` prüfen den Envelope vor allem anderen: Ein Body, der sich nicht parsen lässt, nicht der Envelope der Zeile ist oder keine Signaturen trägt, ergibt `400 validation_failed`, unabhängig vom Status der Zeile. Ein beliebiges `signedXdr` liefert keine `SUCCEEDED`-Zeile mehr, und eine `EXPIRED`-Zeile beantwortet einen nicht passenden Body mit `validation_failed` statt mit `invalid_state_transition` | Clients, die das unsignierte `xdr` eingereicht und sich auf die Ablehnung mit `tx_bad_auth` verlassen haben | Signaturen ändern den Hash einer Transaktion nicht, sodass der unsignierte Envelope in einer Schleife weitergeleitet und abgelehnt werden konnte, und unter dem gemeinsamen öffentlichen Key genügte allein die ID einer Zeile, um eine abgewickelte Zeile zu lesen |
| Beide Submit-Routen weisen einen Envelope ab, dessen Zeitgrenzen überschritten sind (`400 invalid_state_transition`, wird nicht gesendet; landete er dennoch, wickelt ihn der Observer trotzdem ab), sowie eine `FAILED`-Zeile, die bereits 3-mal erneut eingereicht wurde (`400 invalid_state_transition`: bauen Sie eine neue). Ein Wiederholungsversuch nach `503 provider_unavailable` zählt nicht mit | Clients, die Submit in einer Schleife wiederholen: Halten Sie bei `invalid_state_transition` an | Jeder abgelehnte Wiederholungsversuch war eine Horizon-Einreichung und ein neues terminales Webhook-Event, ohne Obergrenze |
| Ein abgelehnter Submit wird vor dem Festschreiben mit dem Ledger abgeglichen. Eine Transaktion, die bereits erfolgreich on-chain ist (die Wallet hat sie selbst gesendet und die erneute Einreichung kam mit `tx_bad_seq` zurück), antwortet mit `SUCCEEDED` und löst `*_SUCCEEDED` aus; eine, über die das Ledger noch keine Auskunft geben kann, antwortet mit `submitted: false` und `status: "SUBMITTED"` und bleibt für den Observer in Bearbeitung. Der Observer prüft außerdem `FAILED`-Zeilen der letzten 24 Stunden erneut und stuft eine hoch, deren Transaktion abgewickelt wurde, wobei `*_SUCCEEDED` nach dem früheren `*_FAILED` ausgelöst wird | Clients, die `submitted: false` als endgültig lesen: Prüfen Sie `status`, und behandeln Sie ein `*_SUCCEEDED` nach einem `*_FAILED` für dieselbe Ressource als Korrektur | Ein abgewickelter Swap oder eine abgewickelte Einzahlung konnte dauerhaft als `FAILED` festgeschrieben werden, ohne Erfolgs-Webhook und bei einer Einzahlung ohne Kostenbasis |
| Beide Submit-Routen erlauben 20 Aufrufe pro Minute pro Consumer und Client-Adresse, in getrennten Kontingenten (`429 rate_limited`) | Wallets hinter demselben NAT, die sich den öffentlichen Key teilen | Die Routen nehmen den gemeinsamen öffentlichen Key an, und jeder Aufruf kann an Horizon senden |
| `GET /v1/webhooks`, `GET /v1/webhooks/:id` und `PATCH /v1/webhooks/:id` liefern nur die dokumentierten Endpunktfelder; `POST /v1/webhooks` und `POST /v1/webhooks/:id/rotate-secret` liefern diese plus `secret`. `consumerId`, `previousSecret` und `previousSecretExpiresAt` sind bei allen fünf entfallen | Aufrufer, die diese Felder lesen | `previousSecret` ist ein Signatur-Secret, das ein Integrator noch akzeptieren kann, und ein Key mit nur `webhooks:read` konnte es lesen |
| Ein Wiederherstellungs-Token, das zu keiner laufenden Wiederherstellung des Alias passt, zählt nicht mehr gegen sie. Ein laufendes Token verbraucht bei jeder Vorlage einen Versuch, auch wenn dessen Challenge oder Signatur anschließend fehlschlägt; nach fünf ist es `400 alias_recovery_invalid` | Niemand mit legitimen Absichten | Alias-Namen sind öffentlich, sodass fünf Datenmüll-Tokens von einem beliebigen Key jede von der Konsole gestartete Wiederherstellung verbrauchten |
| `POST /v1/aliases/:name/recovery/complete` (10 pro 10 min), `POST /v1/aliases/challenges` (30), `POST /v1/webhooks/:id/ping` (20) und `POST /v1/webhooks/:id/deliveries/:deliveryId/redeliver` (30) ergeben bei Budgetüberschreitung `429 rate_limited`, pro Consumer und Client-Adresse | Skripte, die diese Routen in einer Schleife aufrufen | Jeder Aufruf speichert eine Zeile, probiert ein Wiederherstellungs-Token oder sendet Anfragen an eine vom Aufrufer gewählte URL |
| `PATCH /v1/payment-intents/:id` verlangt, dass `txHash` ein 64-stelliger Hex-Stellar-Transaktions-Hash ist (alles andere ergibt `400`), und speichert ihn kleingeschrieben; `POST /v1/payment-intents/:id/validate` schreibt seinen eigenen ebenfalls klein. Ein Hash ist nur unter den Intents eines Consumers eindeutig statt mandantenübergreifend, und ein Hash, der bereits auf einem anderen Ihrer Intents liegt, ergibt `409 idempotency_conflict` (früher `500`) | Aufrufer, die Platzhalter- oder abgeschnittene Hashes senden | Jeder Mandant konnte den Transaktions-Hash eines anderen Mandanten auf einem eigenen Intent ablegen; die Abwicklung des anderen Mandanten traf dann auf den globalen Index, antwortete mit `500`, und der bezahlte Intent lief ab, ohne dass `PAYMENT_INTENT_SUCCEEDED` ausgelöst wurde |
| Ein `EXPIRED`-Intent wechselt nach `SUCCEEDED`, wenn seine Zahlung on-chain bestätigt wird: durch den Observer, der jetzt vor dem Ablaufen die Chain prüft, oder durch `POST /v1/payment-intents/:id/validate` und `PATCH {status: SUCCEEDED}`, die jetzt mit `200` statt mit `400 invalid_state_transition` antworten. `PAYMENT_INTENT_SUCCEEDED` kann auf das von `EXPIRED` ausgelöste Update folgen | Webhook-Consumer, die `EXPIRED` als endgültig behandeln | Der Ablauf prüfte nie die Chain, und der Verifier las nur die 50 neuesten Zahlungen an die Zieladresse, sodass eine späte oder vergrabene Zahlung einen bezahlten Intent dauerhaft `EXPIRED` ließ |
| Antworten zu Swaps, Liquidity-Pool-Operationen, Payment Intents und Customers enthalten nur noch ihre dokumentierten Felder, plus das jetzt dokumentierte `expiresAt` bei Swaps und Payment Intents. `consumerId` und die Settlement-Buchführung (`settlementEpoch`, `lastCheckedAt`, `notFoundStreak`, `sharesReceived`, `settledAmountA`/`B`, `horizonCursor`) werden nicht mehr gesendet | Wer diese Felder liest | Sie sind intern, und mehrere dieser Routen sind mit dem gemeinsamen öffentlichen Key erreichbar |
| `PATCH /v1/kyc/receivers/:id` auf einen Receiver, der bereits bei BlindPay existiert, ist `403 kyc_review_required` für jedes Feld außer `external_id` und `image_url`, es sei denn, der Key ist erhöht (`X-Consumer-Role: admin`) | Integratoren, die die Identität eines aktiven Receivers mit einem Tenant-Key korrigieren: über den Prüfer leiten | Das `PUT` schickte nie geprüfte Identitätsdaten direkt an einen regulierten Anbieter, während dieselbe Änderung vor dem Aktivieren erneut in die Prüfung geht |
| BlindPay-Routen nutzen die Instanz der Key-Umgebung: `prod`-Keys die der unsuffigierten `BLINDPAY_*`-Variablen, `dev`-Keys die von `BLINDPAY_*_DEV`, und ein `dev`-Key ohne konfigurierte Entwicklungsinstanz erhält `503 misconfigured`. Receiver, Wallets, Bankkonten, virtuelle Konten, Quotes, Payins und Payouts werden nur auf dieser Instanz gelesen und ausgeführt | Alle, die BlindPay mit `dev`-Keys nutzen | Ein `dev`-Key bediente die Produktionsinstanz: Er konnte echte KYC-Identitäten auflisten und löschen und echte Payouts anlegen |
| Ein Testnet-Login stellt seinem Benutzer keine Mainnet-Wallet mehr bereit: `network_wallets` einer Testnet-Einlösung listet nur die Testnet-Wallet. Ein Mainnet-Login stellt weiterhin Testnet bereit | Wer einen Mainnet-Eintrag aus einem Testnet-Login liest | Ein `dev`-Key, den jeder erzeugen kann, gab pro Login echte XLM des Betreibers für eine Mainnet-Reserve aus |
| `POST /v1/kyc/receivers/:id/approve` nimmt `expected_version` entgegen (die gelesene `dossierVersion`) und antwortet `409 kyc_state_invalid`, wenn sich die KYC-Daten seitdem geändert haben. `POST /v1/kyc/receivers/:id/enable` weist ein Dossier ab, das nicht das genehmigte ist, und Receiver-Reads liefern `dossierVersion` und `reviewedVersion` | Prüfer, sobald sie `expected_version` senden; sonst niemand — das Feld ist optional | Eine Prüfung ist ein Mensch, der die Daten liest und danach genehmigt, und eine Änderung dazwischen belässt den Status auf `pending_review` — die Genehmigung traf also ein Dossier, das niemand gesehen hatte, und `enable` schickte es an einen regulierten Anbieter |
| `POST /v1/kyc/upload`, `/v1/kyc/terms-of-service`, die Schreibvorgänge von Onramp und Offramp, `POST /v1/payment-intents/tx` und `/pay`, `POST /v1/swaps/quote` und `/v1/swaps` sowie `POST /v1/liquidity-pools/deposit` und `/withdraw` antworten über Budget jetzt `429 rate_limited`, pro Consumer und Client-Adresse. Jede BlindPay-gestützte Route zählt zusätzlich gegen eine Obergrenze pro Consumer von 60 Anbieteranfragen pro Minute | Skripte, die diese Routen in Schleifen aufrufen; ein Massenimport über der Obergrenze sollte einen eigenen Key haben | Sie hatten überhaupt kein Limit: Jede hinterlässt entweder etwas beim Anbieter, das kein Fehler zurückholt, oder verbraucht das Horizon-Budget pro IP, das sich alle Routen hier teilen. Begrenzt waren nur die Submits |
| `POST /v1/swaps` antwortet nicht mehr `409 operation_in_flight` für einen `PENDING`-Swap, dessen Sequenznummer das Konto noch nicht verbraucht hat (ein unsignierter oder aufgegebener Envelope). Gilt nur bei `STELLAR_SWAP_SINGLE_INFLIGHT=true` | Wallet-Nutzer, die blockiert waren | Jeder darf jede `source` nennen, ein Staub-Swap fror also ein fremdes Konto ein Timeout-Fenster nach dem anderen ein — das Gegenstück zur Liquiditätspool-Korrektur oben |
| Ein wegen seines Hosts abgelehntes Webhook-Ziel — nicht auflösbar, privat, Link-Local, Metadaten — ist ein `400` mit einer Meldung; der Grund steht im Log des Dienstes. Eine fehlerhafte URL, ein Schema, das nicht https ist, Zugangsdaten oder ein fehlender Host sagen weiterhin, was falsch ist | Integratoren, die den Grund aus der Antwort gelesen haben | Einen Endpunkt zu registrieren löst einen Namen auf, den dieser Dienst erreichen kann — eine Antwort pro Grund ließ das interne Netz eine URL nach der anderen kartieren |
| Eine `redirect_url` wird abgewiesen, wenn sie ein Fragment, einen Backslash, Leerzeichen oder ein Steuerzeichen trägt; https ohne eingebettete Zugangsdaten war bereits Pflicht | Niemand, der eine gewöhnliche URL sendet | `https://app.acme.com\@evil.test` benennt je nach Parser einen anderen Host, und der Wert wird von BlindPay und von einem Browser erneut gelesen |
| `POST /v1/wallet/auth/oauth/claim`: Eine Authentik-Anmeldung, deren E-Mail der Anbieter nicht bestätigt hat (`email_verified` nicht `true`), schließt den Callback ab und antwortet mit `verify_email` und einem Code an dieses Postfach, ob ein Konto existiert oder nicht, statt mit `email_unverified` zu scheitern. Dabei wird kein ID-Token herausgegeben, sie kann also keine SEP-30-Wiederherstellung starten, und sie teilt die Sperrfrist pro Adresse von `POST /v1/wallet/auth/email/start` (`400 wallet_login_code_cooldown`). Vorher Migration `20260926120000_wallet_auth_unverified_email` ausführen | Wallets: `verify_email` auch bei einem neuen Konto behandeln | Die Person landete auf einer Sackgassen-Seite; der Code beweist die Adresse, die der Anbieter nicht bestätigt hat |
| `POST /v1/wallet/auth/finish` und `POST /v1/wallet/recovery/setup` lesen das Sitzungstoken aus `X-Wallet-Session: {sessionToken}`. `Authorization: Bearer` wird weiter gelesen, erreicht den Dienst aber nur bei einem direkten Aufruf | Wallets: `X-Wallet-Session` neben dem API-Key senden | Das Gateway entfernt `Authorization` (und `apikey`) vor dem Proxying, daher kam das Token über APISIX nie an und beide Routen antworteten mit `401 wallet_session_invalid` |
| Eine Wallet-Anmeldung über Authentik fordert `max_age=300` statt `prompt=login` an, und das `auth_time` des ID-Tokens muss innerhalb dieser 5 Minuten liegen (sonst scheitert der Callback mit `profile_invalid`). Mit Google / GitHub als Authentik-Quellen `default-source-authentication` auf *Authentication: No requirement* stellen | Betreiber mit Authentik und Social-Quellen | Unter `prompt=login` verlangte Authentik von einem Browser ohne Sitzung zwei Anmeldungen, und die zweite über eine Quelle wurde mit "Flow does not apply to current user" abgelehnt |
| `POST /v1/wallet/auth/finish` und `PUT /v1/wallet/backup` akzeptieren auch eine Backup-Box `v: 3`: der Seed unter einem zufälligen Datenschlüssel, und dieser Schlüssel einmal pro Tür in `slots` versiegelt (`kind: "password"` oder `kind: "passkey"`, höchstens 8). Jede Passwort-Tür unterliegt derselben PBKDF2-Untergrenze wie eine `v: 2`-Box; eine Passkey-Tür hat keine Kosten, weil ihr Schlüssel die WebAuthn-PRF-Ausgabe des Authentifikators ist. `v: 2`-Boxen bleiben unverändert | Wallets: ein Backup nur mit Passkey ist gültig, und eine Wallet, die eines geschrieben hat, braucht diesen Server | Ermöglicht die Wiederherstellung mit einem Passkey statt des ursprünglichen Passworts, ohne dass dieser Dienst je einen Schlüssel hält, der die Box öffnet |
| `POST /v1/wallet/auth/oauth/authorize` akzeptiert ein optionales `returnTo`. Steht es in `WALLET_AUTH_RETURN_URLS`, antwortet `GET /v1/wallet/auth/oauth/callback/{provider}` mit `302` dorthin, mit `?state=…` (plus `&error=<reason>` bei Fehlschlag), statt die Seite zu rendern; ein nicht gelistetes ist `400 wallet_return_url_not_allowed`. Nur der `state` wird übertragen — der Handshake wird weiterhin mit dem PKCE-Verifier eingelöst. Zuerst Migration `20260927180000_wallet_auth_return_to` ausführen | Native Wallets (Desktop und Mobil): `returnTo` senden und diese URL beim Betriebssystem registrieren | Eine Auth-Session der Plattform (`ASWebAuthenticationSession`, ein Custom Tab, ein Desktop-Deep-Link oder Loopback-Listener) schließt sich erst, wenn der Browser eine URL der App erreicht; die Person blieb also auf der Seite und musste sie von Hand schließen |
| `GET /v1/wallet/auth/providers` liefert zusätzlich `mfaSettingsUrl`: die Seite des Authentik-Kontos, auf der eine Person einen zweiten Faktor hinzufügt oder entfernt (Sicherheitsschlüssel oder Passkey, Authenticator-App, Wiederherstellungscodes), ohne Sitzung über die Authentik-Anmeldung; `null` ohne Authentik. Ein zweiter Faktor ist bei der Wallet-Anmeldung optional — `deploy/authentik/wallet-sign-in.yaml` setzt die MFA-Stage auf *skip* zurück, fragt Personen mit einem Faktor nach dem Passwort danach, lässt einen Passkey direkt auf der Benutzernamen-Seite anmelden und bietet allen ohne Faktor nach dem Passwort eine Auswahl an (jetzt nicht, ein Sicherheitsschlüssel, eine Authenticator-App). Außerdem bietet die Registrierungsseite Google / GitHub über dem Formular an. Anmeldung und Registrierung mit Passwort bleiben unverändert | Betreiber mit Authentik: Blueprint importieren. Wallets: die URL als Einstellung anbieten | Ein zweiter Faktor war entweder für alle Pflicht oder unerreichbar: Wallet-Nutzer öffnen nie die Einstellungen von Authentik, die Einrichtungs-Flows lehnen einen Browser ohne Authentik-Sitzung ab, und der Passwordless-Button der Identification-Stage zeigte auf denselben Flow und lud die Seite nur neu |
| `/v1/admin` verlangt, dass `X-Cosmos-Internal` einen frischen MAC mit `APISIX_GATEWAY_SECRET` als Schlüssel trägt (`v1.<unix seconds>.<hex>`, innerhalb von fünf Minuten); ein bloßes `1` ist `403 admin_console_only`, und nur ein verifizierter Marker nimmt einen Aufrufer von den Rate-Limits pro Consumer aus oder markiert seine Request-Log-Zeilen | Ops-Skripte, die `/v1/admin` direkt aufrufen, und eine Entwicklerplattform, die ohne diese Änderung ausgerollt ist | Jeder Wert außer `0`, `false`, `no` oder `off` zählte, sodass eine einzige APISIX-Route, die den Header nicht entfernte, jedem API-Key die mandantenübergreifende Admin-Oberfläche, die Rate-Limit-Ausnahme und eine Möglichkeit gab, seine Aufrufe im Request-Log des Mandanten zu verbergen |

Dazugehörige Deploy-Hinweise:

- **Migration `20260910120000_aliases`** erstellt `alias`, `alias_address`,
  `alias_challenge` und `alias_recovery`. Führen Sie `migrate deploy` aus, bevor der
  neue Build Traffic bedient.
- **Eine neue Advisory-Lock-ID, `881_008` (`AliasChallengeSweeper`).** Nichts zu
  konfigurieren.
- **Setzen Sie `NODE_ENV=production` in Produktion.** `.env.example` liefert
  `development` aus, und zwei Schutzmaßnahmen hängen davon ab: Eine Anfrage ohne
  `X-Plan-Swap-Fee-Bps` ergibt nur in Produktion `503` (überall sonst fallen Swaps
  stillschweigend auf `STELLAR_SWAP_FEE_BPS` zurück), und `/docs` — außerhalb jedes
  Guards — ist nur in Produktion standardmäßig aus.
- **Die Logzeilen des Settlement-Observers lauten jetzt**
  `Settlement observer started (every Nms)`,
  `Settlement observer (OBSERVER_ENABLED=false) disabled` und
  `SettlementObserverService cycle failed` auf Level `error`. Passen Sie Alerts an, die
  auf den alten Wortlaut prüfen. `OBSERVER_ENABLED`, `OBSERVER_INTERVAL_MS` und der
  Advisory-Lock bleiben unverändert.
- **Migration `20260915120000_liquidity_pool_operation_memo`** fügt die nullbare
  Spalte `liquidity_pool_operation.memo` hinzu: kein Neuschreiben der Tabelle, nur ein
  kurzer exklusiver Lock. Es gibt kein Backfill — das Memo älterer Zeilen steckt in
  base64-XDR, das SQL nicht dekodieren kann, und der Service greift für sie auf das
  Envelope zurück.
- **Zwei Variablen werden jetzt beim Start geprüft.** Ein platzhalterhaftes
  `APISIX_GATEWAY_SECRET` oder ein `BLINDPAY_WEBHOOK_SECRET`, dessen Schlüssel
  nicht zu mindestens 24 Byte dekodiert, hindert den Dienst am Start, mit einer
  Fehlermeldung, die die Variable nennt. Ersetzen Sie ein platzhalterhaftes
  Gateway-Secret auf der APISIX-Route und hier in derselben Änderung
  (`openssl rand -hex 32`); eine Abweichung lässt jede Anfrage fehlschlagen, als
  käme sie nicht vom Gateway.
- **Migration `20260915150000_payment_intent_tx_hash_per_consumer`** ersetzt den
  eindeutigen Index auf `payment_intent."txHash"` durch einen auf
  `("consumerId", "txHash")`. Sie läuft nicht `CONCURRENTLY`: `payment_intent`
  ist während des Indexaufbaus schreibgesperrt. Es gibt kein Backfill.
- **Gespeicherte `webhook_endpoint.previousSecret`-Werte werden nicht mehr
  zurückgegeben, aber nichts löscht sie.** Hat eine Rotation in einem früheren
  Release einen solchen Wert hinterlassen und Sie möchten ihn aus der Datenbank
  entfernen, setzen Sie die beiden Spalten selbst auf null.
- **Migration `20260915160000_blindpay_environment`** fügt den sieben
  BlindPay-Spiegeltabellen `environment` (Standard `'prod'`) hinzu — eine reine
  Katalogänderung ohne Neuschreiben der Tabellen —, sodass bestehende Zeilen als
  Produktion markiert sind. **Zeigten Ihre unsuffigierten `BLINDPAY_*`-Variablen auf
  eine BlindPay-Entwicklungsinstanz**, verschieben Sie sie in die `_DEV`-Variablen
  und markieren Sie die Zeilen um (`UPDATE … SET environment = 'dev'` auf
  `blindpay_receiver`, `blindpay_blockchain_wallet`, `blindpay_bank_account`,
  `blindpay_virtual_account`, `payin`, `payout` und `blindpay_quote`), sonst lesen
  `prod`-Keys sie weiterhin.
- **Konfigurieren Sie die BlindPay-Entwicklungsinstanz** (`BLINDPAY_API_KEY_DEV`,
  `BLINDPAY_INSTANCE_ID_DEV`, `BLINDPAY_WEBHOOK_SECRET_DEV`), wenn `dev`-Keys
  BlindPay nutzen, und richten Sie ihren Dashboard-Webhook auf dieselbe URL
  `/v1/blindpay/webhooks`.
- **Migration `20260915200000_receiver_dossier_version`** fügt `blindpay_receiver` die
  Spalten `dossierVersion` (Standard `1`) und `reviewedVersion` hinzu — nur Katalog,
  kein Tabellen-Rewrite — und füllt `reviewedVersion` für jeden Receiver, der das
  Prüf-Tor bereits passiert hat, damit dessen `enable` weiter funktioniert. Receiver in
  `inactive` oder `pending_review` behalten `NULL`, was die Wahrheit über sie ist.
- **Neue `429` auf Routen, die nie eine geliefert haben.** Die Budgets in der Tabelle
  oben gelten ab dieser Version; ein Client, der KYC-Uploads, Angebote, Payins,
  Payouts, Intent-Bauvorgänge, Swap-Angebote oder Pool-Bauvorgänge in Schleifen
  aufruft, muss `Retry-After` beachten. `RATE_LIMIT_ENABLED=false` schaltet den Limiter
  während eines Vorfalls ab.

### Der OpenAPI-Vertrag listet nur, was jede Route zurückgibt

Auf der Leitung hat sich nichts geändert, wohl aber der veröffentlichte Vertrag.
Erzeugen Sie jeden aus `openapi/openapi.json` generierten Client neu:

- Jede Operation listet nur die Fehler, die sie zurückgeben kann. `409` erscheint nur,
  wo die Route einen eigenen Konflikt dokumentiert, `429` nur an Routen mit
  Rate-Limit, `502`/`503`/`504` nur, wo die Route einen Anbieter aufruft, und die
  Health-Probes listen kein `401`/`403`. Gemeinsame Fehler sind `$ref`s auf
  `components.responses`.
- Jedes Fehlerbeispiel ist für seinen Status echt. Früher zeigte die Spezifikation ein
  einziges `409 idempotency_conflict` unter jedem Status jeder Route.
- `X-Gateway-Secret` und `X-Consumer-Username` bilden eine Security-Anforderung (beide
  Header), mit `Authorization: Bearer` als veröffentlichter Alternative für Aufrufe über
  das Gateway. Früher waren es zwei Alternativen, was Werkzeugen sagte, dass einer der
  beiden Header genüge.
- Das `503` von `GET /v1/health/readiness` ist als Fehler-Umschlag dokumentiert.
  Früher war es als Terminus-Bericht dokumentiert, den der Exception-Filter nie
  zurückgibt.

### NestJS 12, TypeScript 6 und Node 24.9 als Mindestversion

Der Dienst läuft jetzt auf NestJS 12 und TypeScript 6 und **erfordert Node 24.9 oder
neuer** (`engines`; CI pinnt `node-version: 24`). Passen Sie die Deploy-Ziele
entsprechend an.

NestJS 12 wird als ESM veröffentlicht, und Jest kann es nur auf Node >= 24.9 mit
`--experimental-vm-modules` laden, daher rufen die Testskripte Jest direkt über Node auf:

```
"test": "node --experimental-vm-modules node_modules/jest/bin/jest.js"
```

Der veröffentlichte OpenAPI-Vertrag hat durch `@nestjs/terminus@12` reichhaltigere
Health-Schemas erhalten (Status-Enums und `responseTime`). Keine fachliche Route und
kein Schema hat sich geändert.

### Ein gemeinsamer öffentlicher API-Key und der Guard, der ihn eingrenzt

`PublicKeyGuard` (global, nach `PermissionsGuard`) und der Decorator `@AllowPublicKey()`
sind neu. Bestehende Keys sind nicht betroffen. Beim Deployment:

- **Setzen Sie `APISIX_PUBLIC_CONSUMER`** auf den Benutzernamen, den die
  Entwicklerplattform für den öffentlichen Key bereitstellt, und zwar auf jedem
  Deployment, das einen veröffentlicht. Ohne ihn stützt sich der Guard nur auf das
  weitergeleitete `X-Consumer-Role`.
- **Stellen Sie den öffentlichen Key mit `role: public` aus** und nur mit den Scopes,
  die die freigegebenen Routen benötigen. Zusätzliche Scopes wie `kyc:*` würden diese
  Routen nicht öffnen, aber ein Key, den alle besitzen, sollte sie nicht tragen.

Siehe „Der gemeinsame öffentliche API-Key“ oben.

### Das Asset-Register: `GET /v1/assets`

Eine kuratierte Liste der (code, issuer)-Paare, die diese Plattform unterstützt, pro
Netzwerk und mit der ausgebenden Organisation. Sie erfordert keinen Scope, da sie keine
Mandantendaten enthält, aber einen authentifizierten Consumer (der gemeinsame
öffentliche Key funktioniert).

`npm run assets:verify` prüft jede Zeile gegen das Live-Horizon: dass das Paar in seinem
Netzwerk existiert, dass `contract` mit der `contract_id` von Horizon übereinstimmt und
dass die Issuer-Flags zur Chain passen. Führen Sie es aus, wenn Sie das Register
bearbeiten; es braucht Internetzugang und ist deshalb nicht Teil der Unit-Tests.

### Client-Aktivität: ein neues Modul, eine neue Tabelle und zwei neue Scopes

`POST /v1/activity/events` nimmt Telemetrie von der Wallet und dem
Entwickler-Dashboard entgegen; `GET /v1/activity/events` und
`GET /v1/activity/summary` lesen sie aus. Keine bestehende Antwort hat sich geändert.
Beim Deployment:

- **Migration `20260906140000_activity_event`** erstellt `activity_event` (nur
  anhängend, `consumerId`-bezogen, eindeutig auf `(consumerId, eventId)`).
- **Die Scopes `activity:write` und `activity:read` sind neu.** Bestehende Keys erhalten
  sie nicht automatisch und bekommen `insufficient_scope`. Die Entwicklerplattform
  gewährt beide an von der Wallet bereitgestellte Keys und wendet sie bei der Rotation
  erneut an; ergänzen Sie sie bei von Hand ausgestellten Keys.
- **`ACTIVITY_RETENTION_DAYS`** (Standard 30) kommt zum Aufbewahrungs-Job hinzu. Diese
  Zeilen enthalten personenbezogene Daten, wie das Access-Log.

### `429` meldet jetzt `rate_limited`

Ein `429` meldete früher `code: "provider_unavailable"`. Jetzt meldet es
`code: "rate_limited"` (`ApiErrorCode.RateLimited`, Teil der veröffentlichten Enum).
Verzweigen Sie darauf, wenn Sie bei Drosselung erneut versuchen.

### Ein nicht konfiguriertes BlindPay meldet jetzt `misconfigured`

Wenn BlindPay nicht konfiguriert ist, haben sich zwei Antworten geändert:

| Anfrage | Vorher | Jetzt |
| ------- | ------ | ----- |
| Eine Route, die BlindPay aufruft — unter `/v1/kyc`, `/v1/onramp` oder `/v1/offramp` —, während `BLINDPAY_API_KEY` oder `BLINDPAY_INSTANCE_ID` nicht gesetzt ist | `503` `provider_unavailable` | `503` `misconfigured` |
| `POST /v1/blindpay/webhooks`, während `BLINDPAY_WEBHOOK_SECRET` nicht gesetzt ist | `400` `validation_failed` | `503` `misconfigured` |

Beides sind Konfigurationsfehler des Deployments, die ein erneuter Versuch nicht behebt.
Svix wiederholt jede Nicht-2xx-Antwort, die Webhook-Zustellung ändert sich also nicht.

### Geänderte Antwortformate

Drei veröffentlichte Antwortformate haben sich unter `/v1` geändert (es gibt kein
`/v2`); informieren Sie daher die Integratoren, bevor Sie deployen.

| Endpunkt | Vorher | Jetzt | Warum |
| -------- | ------ | ----- | ----- |
| `GET /v1/webhooks` | bloßes Array, stillschweigend auf 100 begrenzt | `{ data, total, take, skip }` | Ergebnisse wurden auf 100 begrenzt, ohne `total` zum Blättern |
| `GET /v1/products` | bloßes Array, gesamte Tabelle | `{ data, total, take, skip }` | Unbegrenzter Lesezugriff |
| `GET /v1/webhooks/:id/deliveries` und die Redelivery-Antwort | enthielten `payload` | `payload` entfernt | Ein `RECEIVER_UPDATED`-Body ist ein vollständiges KYC-Dossier, und diese Routen sind über `webhooks:read` abgesichert, nicht über `kyc:read` |

Aufrufer, die über die Antwort iterieren oder `delivery.payload` lesen, brechen: Lesen
Sie stattdessen `res.data`, und rufen Sie KYC-Details über die KYC-Endpunkte mit einem
Key ab, der `kyc:read` besitzt.

Auch die **Webhook-Bodies** von `RECEIVER_UPDATED` / `PAYIN_*` / `PAYOUT_*` wurden auf
Identität und Zustand eingeschränkt — siehe den Abschnitt zu Webhooks.

### Die Audit-Hardening-Migration

Sie wird als zwei Dateien ausgeliefert, die in dieser Reihenfolge angewendet werden
müssen:

- `20260901120000_audit_hardening` — die Korrektheitsarbeit: eine neue Spalte, ein
  deduplizierendes `DELETE` auf `liquidity_pool_operation`, zwei `UNIQUE`-Indizes, zwei
  neue Tabellen. Das DELETE und der eindeutige Index laufen in einer Transaktion unter
  einem `SHARE ROW EXCLUSIVE`-Lock, sodass Schreiber auf diese Tabelle für einige
  Millisekunden blockieren.
- `20260901120100_audit_hardening_indexes` — neun additive Indizes, `CONCURRENTLY`
  erstellt, sodass das Deployment Schreibvorgänge auf `payment_intent`, `swap`,
  `webhook_delivery` oder `request_log` **nicht** blockiert. Kein Wartungsfenster nötig.

Es sind getrennte Dateien, weil PostgreSQL `CREATE INDEX CONCURRENTLY` innerhalb einer
Transaktion nicht erlaubt und die erste Datei eine braucht.

Schlägt die zweite Datei mittendrin fehl, kann sie einen **ungültigen** Index
hinterlassen, den `IF NOT EXISTS` für vorhanden hält. Finden Sie ihn, löschen Sie ihn
und führen Sie die Migration erneut aus:

```sql
SELECT c.relname FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid
WHERE NOT i.indisvalid;
```

### `ADMIN_API_CREDENTIALS` entfällt — `/v1/admin` gehört der Plattform-Konsole

**Löschen Sie die Variable.** Sie wird nicht mehr gelesen, und die zugehörigen
`COSMOS_ADMIN_API_SECRET` / `COSMOS_ADMIN_API_SECRET_READ` in der Entwicklerplattform
entfallen mit ihr.

Sie war eine zweite Admin-Prüfung zusätzlich zur eigenen Rollenprüfung der
Entwicklerplattform, und Deployments, die sie ausgelassen hatten, bekamen bei
mandantenübergreifenden Lesezugriffen aus der Konsole `401 admin_credentials_required`.
Jetzt nimmt `/v1/admin` eine Anfrage nur an, wenn sie von der Plattform-Konsole kommt,
was zwei Dinge in der Anfrage belegen:

1. `X-Gateway-Secret` stimmt mit `APISIX_GATEWAY_SECRET` überein — geprüft von
   `ApisixGuard` wie auf jeder anderen Route. Nur das Gateway und das Konsolen-Backend
   besitzen es.
2. `X-Cosmos-Internal` ist ein Konsolen-Marker: `v1.<unix seconds>.<hex>`, wobei
   das Hex `HMAC-SHA256(APISIX_GATEWAY_SECRET, "cosmos-admin-console:v1:" +
   seconds)` ist und der Zeitstempel höchstens fünf Minuten von der Serveruhr abweicht.
   Ein API-Key-Aufrufer besitzt kein Gateway-Secret und kann daher keinen erzeugen,
   selbst über eine Route, die den Header nicht entfernt
   (`proxy-rewrite.headers.remove`). Dasselbe verifizierte Flag nimmt die Konsole von
   den Rate-Limits pro Consumer aus und markiert ihre Zeilen im Request-Log.

Ein bloßes `X-Cosmos-Internal: 1` — das, was die Konsole bisher sendete — wird wie jede
andere Fälschung abgelehnt, daher werden der Dienst und die Entwicklerplattform
gemeinsam ausgerollt. Beide Repositories fixieren denselben Testvektor für den Marker.
Die Konsole ist der einzige Ort, der entscheidet, wer Plattform-Admin ist, und
Audit-Zeilen nennen das Konsolenkonto, das gehandelt hat (`cosmos_<userId>`), und seine
Plattformrolle, bei jeder Mutation **und** jedem Lesezugriff.

Was sich für einen Aufrufer ändert:

| Vorher | Jetzt |
| ------ | ----- |
| `401` `admin_credentials_required` ohne Bearer-Secret | `403` `admin_console_only` für alles, was kein Konsolenaufruf ist |
| `403` `admin_role_required` für ein `read`-Credential bei einer Mutation | entfällt — die Konsole hat bereits entschieden, dass das Konto handeln darf |
| `actorId` / `actorRole` in einer Audit-Zeile nannten das Credential | sie nennen das Konsolenkonto und seine Plattformrolle |

Um `/v1/admin` direkt aufzurufen (etwa aus einem Ops-Skript), senden Sie
`X-Gateway-Secret`, `X-Consumer-Username` und ein frisch erzeugtes
`X-Cosmos-Internal`; fügen Sie `X-Cosmos-Admin-Role: owner` hinzu, um die Audit-Zeile
zu kennzeichnen. Halten Sie den Dienst vom öffentlichen Internet fern.

```sh
TS=$(date +%s)
MAC=$(printf 'cosmos-admin-console:v1:%s' "$TS" | openssl dgst -sha256 -hmac "$APISIX_GATEWAY_SECRET" -r | cut -d' ' -f1)
curl -H "X-Gateway-Secret: $APISIX_GATEWAY_SECRET" -H "X-Consumer-Username: ops" -H "X-Cosmos-Internal: v1.$TS.$MAC" http://localhost:3000/v1/admin/summary
```

### `APISIX_GATEWAY_SECRET` erfordert jetzt 32 Zeichen

Mit einem kürzeren Secret verweigert der Dienst den Start. Es schützt jetzt auch
`/v1/admin` (siehe oben). Erzeugen Sie eines mit `openssl rand -hex 32` und
aktualisieren Sie es gleichzeitig in APISIX.

### Funktionen aus `v0.1.0`–`v0.1.5`, die dieses Release ersetzt

Ein Deployment, das von `v0.1.5` aktualisiert wird, verliert das folgende Verhalten.
Jeder Punkt ist für Integratoren sichtbar; planen Sie das Upgrade daher entsprechend.

| Auf `v0.1.5` | Jetzt |
| ------------ | ----- |
| `POST /v1/webhooks/:id/rotate-secret` akzeptierte `graceSeconds` und ließ das alte Secret für `WEBHOOK_SECRET_GRACE_SECONDS` weiterhin gültig | Das Secret wird direkt ausgetauscht; das vorherige verifiziert sofort nicht mehr. Aktualisieren Sie das gespeicherte Secret des Empfängers im selben Zeitfenster wie den Rotationsaufruf. |
| Ein Retry-Worker mit Leases stellte Webhooks zu (`maxAttempts` / `nextAttemptAt` / `leaseUntil`, Status `RETRYING`) | Das übernimmt der Zustellungs-Sweeper, mit `WEBHOOK_MAX_ATTEMPTS` wieder bei `3` pro In-Process-Schleife (eine tatsächliche Obergrenze von 9 über Sweeps hinweg). `WEBHOOK_MAX_BACKOFF_MS`, `WEBHOOK_WORKER_*`, `WEBHOOK_LEASE_MS`, `WEBHOOK_FANOUT_CONCURRENCY` und `WEBHOOK_PAUSE_AFTER_FAILURES` entfallen, und keine Zustellung wird je als `RETRYING` geschrieben. |
| `SWAP_EXPIRED` und `LIQUIDITY_EXPIRED` wurden ausgelöst | Keines von beiden wird ausgelöst. Der Ablauf wird weiterhin in der Zeile festgehalten; fragen Sie ihn ab oder abonnieren Sie die `*_FAILED`-Events. |
| `GET /v1/products` filterte nach `kind`, `active` und `reference`, und `DELETE` akzeptierte `hard=true` | Beides existiert nicht mehr. Löschvorgänge sind weich (`active=false`). |
| `GET /v1/products` und `GET /v1/customers` hatten `take=20` als Standard | Beide haben jetzt `take=100` als Standard (weiterhin das Maximum), sodass ein Aufruf ohne Parameter mehr Zeilen liefert als zuvor. |
| `analytics.apiLogs` / `analytics.webhookLogs` lieferten `{ data, total }` und berücksichtigten nur `take` | Beide sind wie jede andere Liste paginiert: `take` + `skip` hinein, `{ data, total, take, skip, hasMore }` heraus. Die Datumsbereichsfilter der Übersicht entfallen. |
| `/v1/health` meldete neben der Datenbank einen Stellar-Readiness-Indikator | Es meldet nur die Datenbank. |
| `STELLAR_HTTP_TIMEOUT_MS`, `STELLAR_MAX_ATTEMPTS`, `STELLAR_RETRY_BASE_MS` begrenzten Horizon-Aufrufe | Die Begrenzung für Horizon liegt in `stellar/stellar.constants.ts` und ist nicht über die Umgebung konfigurierbar. Diese drei Variablen werden nicht mehr gelesen oder validiert. |

**Nichts wird aus der Datenbank entfernt.** Die Spalten, Indizes und Enum-Werte, die
diese Funktionen hinzugefügt haben (`webhook_delivery.maxAttempts` / `nextAttemptAt` /
`leaseUntil`, `webhook_endpoint.previousSecret*`, `swap` und
`liquidity_pool_operation` `lastCheckedAt` / `notFoundStreak`, die Tabelle
`horizon_account_cursor`, `RETRYING`, `SWAP_EXPIRED`, `LIQUIDITY_EXPIRED`) sind weiterhin
in `schema.prisma` deklariert und nach `migrate deploy` vorhanden; sie werden nur nicht
mehr geschrieben. Sie zu entfernen, würde eine destruktive Migration erfordern
(PostgreSQL kann einen Enum-Wert nicht entfernen, ohne den Typ neu zu erstellen).

## Umgebungsvariablen

Jede Variable, die in `src/` aus `process.env` gelesen wird, wird beim Start von
`src/config/env.validation.ts` validiert (Fail-fast). Kopieren Sie `.env.example` und
passen Sie mindestens `DATABASE_URL` und `APISIX_GATEWAY_SECRET` an.

| Variable | Erforderlich | Standard | Wirkung |
| -------- | ------------ | -------- | ------- |
| `NODE_ENV` | nein | `development` | Muss `development`, `test` oder `production` sein. **Setzen Sie in Produktion `production`** — die Fail-closed-Prüfung der Plan-Gebühr und die standardmäßig deaktivierten Docs hängen beide davon ab |
| `PORT` | nein | `3000` | HTTP-Port, auf dem der Dienst lauscht |
| `ENV_FILE` | nein | `.env` | Die dotenv-Datei, die dieser Prozess liest (Nest und Prisma). Lokale Instanzen teilen sie — was sich pro Instanz unterscheidet, steht in `dev-instances.json` (`npm run dev:local`); bereits gesetzte Umgebungswerte haben weiterhin Vorrang |
| `DATABASE_URL` | **ja** | — | PostgreSQL-Verbindung für Prisma |
| `APISIX_GATEWAY_SECRET` | **ja** | — | Gemeinsames Secret, das belegt, dass die Anfrage über APISIX kam. **Mindestens 32 Zeichen**; ein Platzhalter wird beim Start abgewiesen |
| `APISIX_GATEWAY_SECRET_HEADER` | nein | `x-gateway-secret` | Header-Name für das Gateway-Secret |
| `APISIX_CONSUMER_HEADER` | nein | `x-consumer-username` | Benutzername des authentifizierten Consumers |
| `APISIX_CREDENTIAL_HEADER` | nein | `x-credential-identifier` | Credential-ID aus key-auth |
| `APISIX_ENVIRONMENT_HEADER` | nein | `x-consumer-env` | Umgebung des Keys (`dev` / `prod`) |
| `APISIX_ROLE_HEADER` | nein | `x-consumer-role` | Vom Gateway weitergeleitete Consumer-Rolle |
| `APISIX_PERMISSIONS_HEADER` | nein | `x-consumer-permissions` | Vom Gateway weitergeleitete Berechtigungsliste |
| `APISIX_ORGANIZATION_HEADER` | nein | `x-consumer-org` | Organisations-ID |
| `APISIX_PLAN_HEADER` | nein | `x-consumer-plan` | Plan der Organisation |
| `APISIX_SWAP_FEE_BPS_HEADER` | nein | `x-plan-swap-fee-bps` | Swap-Gebühr des Plans (bps) |
| `APISIX_EMAIL_HEADER` | nein | `x-consumer-email` | Verifizierte E-Mail des Kontos des Keys, vom Gateway weitergereicht. Derzeit hängt in diesem Dienst nichts davon ab |
| `APISIX_PUBLIC_CONSUMER` | nein | — | Benutzername des gemeinsamen öffentlichen Consumers (siehe oben). Setzen Sie ihn überall, wo ein öffentlicher Key veröffentlicht wird |
| `PUBLIC_API_KEY_DEV` | nein | — | Der gemeinsame öffentliche Key für das Testnet, ausgeliefert von `GET /v1/public-key?env=dev`. Nicht gesetzt: `503 misconfigured` |
| `PUBLIC_API_KEY_PROD` | nein | — | Dasselbe für das Mainnet (`env=prod`) |
| `PUBLIC_RECORD_TOKEN_REQUIRED_ON_LEGACY` | nein | `false` | Verlangt mit dem gemeinsamen öffentlichen Key `X-Record-Token` auch bei `POST /v1/swaps/{id}/submit` und `POST /v1/cross-chain-swaps/{id}/deposit` (ein falsches Token wird in jedem Fall abgewiesen). Aktivieren Sie sie, sobald die Wallet das Token aus der Antwort des Creates sendet |
| `APISIX_ADMIN_URL` | mit dem Admin-Key | — | Basis der APISIX-Admin-API, z. B. `http://apisix:9180/apisix/admin`. Nur zum Ausstellen der Keys von Wallet-Konten |
| `APISIX_ADMIN_KEY` | für die Wallet-Anmeldung | — | APISIX-Admin-Key. Gilt für das ganze Gateway — siehe [Keine Anfrage hängt von der Entwicklerplattform ab](#keine-anfrage-hängt-von-der-entwicklerplattform-ab). Auf einem Wiederherstellungsserver abgelehnt |
| `APISIX_ADMIN_TIMEOUT_MS` | nein | `10000` | Budget für einen Admin-API-Aufruf (ms) |
| `WALLET_KEY_SWAP_FEE_BPS` | nein | `65` | Swap-Provision in den Keys von Wallet-Konten (der Satz des Plans `community`) |
| `MAIL_FROM` | mit `MAIL_SMTP_HOST` | — | Absender auf der Domain, die der Mailserver signiert (DKIM), z. B. `Cosmos Pay <no-reply@mailing.example.com>` |
| `MAIL_SMTP_HOST` | für die E-Mail-Tür | — | SMTP-Server, über den dieser Dienst Anmelde-, Wiederherstellungs- und Beleg-Mails sendet (in Produktion das selbst gehostete Postfix auf `127.0.0.1`) |
| `MAIL_SMTP_PORT` | nein | `587` | SMTP-Port |
| `MAIL_SMTP_SECURE` | nein | `false` | `true` für implizites TLS (465), `false` für STARTTLS (587) |
| `MAIL_SMTP_USER` | nein | — | SMTP-Benutzer |
| `MAIL_SMTP_PASS` | nein | — | SMTP-Passwort |
| `MAIL_TIMEOUT_MS` | nein | `15000` | Budget für einen Versand (ms) |
| `RECOVERY_EMAIL_CODES` | nein | `false` | Auf einem Wiederherstellungsserver: eigene Codes über sein `MAIL_*` senden |
| `WALLET_BACKUP_ENCRYPTION_KEY` | mit jeder Anmeldetür | — | Verschlüsselt jedes gespeicherte Wallet-Backup im Ruhezustand (AES-256-GCM, 32 Bytes base64/hex) und den Signaturschlüssel jeder Wallet-App. Liegt nur in der Umgebung: Eine Kopie der Datenbank enthält Chiffretext des Geräte-Chiffretexts. Geht er verloren, können die gespeicherten Backups nicht mehr ausgeliefert werden, und keine App kann ein Identitäts-Token signieren |
| `WALLET_BACKUP_ENCRYPTION_PREVIOUS_KEYS` | nein | — | Kommagetrennte ausgemusterte Schlüssel, nur lesend, für eine Rotation; nach `npm run backups:reencrypt` entfernen |
| `STELLAR_NETWORK` | nein | `testnet` | Fallback-Stellar-Netzwerk (`public` / `testnet`) |
| `STELLAR_HORIZON_URL_PUBLIC` | nein | `https://horizon.stellar.org` | Horizon-Basis-URL für Mainnet |
| `STELLAR_HORIZON_URL_TESTNET` | nein | `https://horizon-testnet.stellar.org` | Horizon-Basis-URL für Testnet |
| `STELLAR_RPC_URL_MAINNET` | nein | `https://soroban-rpc.mainnet.stellar.gateway.fm` | Soroban-RPC des Stellar-Mainnets, für USDT0-Transfers (die Passphrase wird vor der Nutzung geprüft). Der öffentliche Endpunkt ist ratenbegrenzt: in Produktion den eines Anbieters verwenden |
| `USDT0_FEE_WRAPPER` | für Händlergebühren auf USDT0 | — | Ein deploytes `contracts/soroban/usdt0-fee-wrapper`, gebunden an OFT und Token von USDT0. Ohne sie antwortet ein USDT0-Transfer mit Händlergebühr `merchant_fee_unsupported`; ein Vertrag, der nicht das festgelegte Wasm ausführt oder an etwas anderes gebunden ist, antwortet `503 misconfigured`. Er trägt auch die Plan-Provision; ohne ihn erheben USDT0-Transfers keine. |
| `CCTP_IRIS_API_URL` | nein | `https://iris-api.circle.com` | Circles Attestierungs-API (Iris), für die Gebühren der USDC-Brücke und den Status von Transfers. Öffentlich, ohne Schlüssel |
| `CCTP_IRIS_TIMEOUT_MS` | nein | `10000` | Timeout jeder Iris-Anfrage, in Millisekunden |
| `SOLANA_RPC_URL_MAINNET` | nein | `https://api.mainnet-beta.solana.com` | Solana-RPC für `prod`-Schlüssel (mainnet-beta; der Genesis-Hash wird vor der Nutzung geprüft). Der öffentliche Endpunkt ist ratenbegrenzt: in Produktion den eines Anbieters verwenden |
| `SOLANA_RPC_URL_DEVNET` | nein | `https://api.devnet.solana.com` | Solana-RPC für `dev`-Schlüssel (devnet) |
| `SOLANA_RPC_TIMEOUT_MS` | nein | `10000` | Budget für einen Solana-RPC-Aufruf (ms) |
| `MONAD_RPC_URL_MAINNET` | nein | `https://rpc.monad.xyz` | Monad-RPC für `prod`-Schlüssel (Chain-ID 143, vor der Nutzung geprüft) |
| `MONAD_RPC_URL_TESTNET` | nein | `https://testnet-rpc.monad.xyz` | Monad-RPC für `dev`-Schlüssel (Chain-ID 10143) |
| `MONAD_RPC_TIMEOUT_MS` | nein | `10000` | Budget für einen Monad-RPC-Aufruf (ms) |
| `MONAD_LOG_BLOCK_RANGE` | nein | `100` | Blöcke, die ein `eth_getLogs` umfassen darf — das Limit des RPC-Anbieters (der öffentliche RPC erlaubt 100) |
| `MONAD_RELAYER_PRIVATE_KEY` | nein | — | Relayer-Schlüssel (32-Byte-Hex). Gesetzt, erhält jede Monad-Absicht eine eigene Einzahlungsadresse, und der Relayer leitet Einzahlungen abzüglich einer Gebühr an den Händler weiter. Hält nur Gas-Geld: die von ihm deployten Weiterleiter können niemand anderen bezahlen |
| `MONAD_DEPOSIT_TOKEN_FEES` | nein | — | Relayer-Gebühr je ERC-20-Einzahlung, JSON `{"0xToken": "0.05"}` in Token-Einheiten. Ein Token ohne Eintrag wird gebührenfrei weitergeleitet (der Relayer zahlt das Gas) |
| `ARC_RPC_URL_MAINNET` | nein | `https://rpc.mainnet.arc.io` | Arc-RPC für `prod`-Schlüssel (Chain-ID 5042, vor der Nutzung geprüft) |
| `ARC_RPC_URL_TESTNET` | nein | `https://rpc.testnet.arc.io` | Arc-RPC für `dev`-Schlüssel (Arc Testnet, Chain-ID 5042002) |
| `ARC_RPC_TIMEOUT_MS` | nein | `10000` | Budget für einen Arc-RPC-Aufruf (ms) |
| `ARC_LOG_BLOCK_RANGE` | nein | `5000` | Blöcke, die ein `eth_getLogs` auf Arc umfassen darf: das Limit des Anbieters (der öffentliche RPC erlaubt 10.000) |
| `ARC_RELAYER_PRIVATE_KEY` | nein | keiner | Arc-Relayer-Schlüssel (32 Byte, hex), wie `MONAD_RELAYER_PRIVATE_KEY` auf Monad: gesetzt erhält jeder Arc-Link seine eigene Einzahlungsadresse; ungesetzt werden Arc-Links abgelehnt. Hält nur Gasgeld (USDC); nie der Schlüssel der Sandbox-Kasse oder des Monad-Relayers (der Start lehnt beide ab) |
| `ARC_DEPOSIT_TOKEN_FEES` | nein | keiner | Relayer-Gebühr je ERC-20-Einzahlung auf Arc, JSON `{"0xToken": "0.05"}` in Token-Einheiten. USDC braucht keinen Eintrag (seine Gebühr wird aus dem Gas berechnet); ein anderer Token ohne Eintrag wird gebührenfrei weitergeleitet |
| `SANDBOX_DEPOSIT_SEED` | nein | keiner | HD-Seed der Sandbox (16 bis 64 Bytes, hex). Zusammen mit `SANDBOX_TREASURY_PRIVATE_KEY` schaltet er die Sandbox ein: Links eines `dev`-Schlüssels auf über Einzahlungsadressen bezahlten Netzen werden auf Testnetzen abgerechnet. Nur Testguthaben |
| `SANDBOX_TREASURY_PRIVATE_KEY` | nein | keiner | Treasury-Schlüssel der Sandbox (32 Byte hex): leistet die Auszahlungen und Erstattungen der Sandbox auf den EVM-Testnetzen und ist auf jedem der übrigen die Wurzel des eigenen Schlüssels der Treasury (HKDF pro Netz). Nie ein Mainnet-Schlüssel; der Start verweigert `MONAD_RELAYER_PRIVATE_KEY` / `ARC_RELAYER_PRIVATE_KEY` |
| `SANDBOX_RPC_URLS` | nein | öffentliche Testnetz-RPCs | Kommagetrennte `net=url`-Paare, die den Knoten eines Testnetzes ersetzen (eine JSON-RPC-URL, außer bei `sui`, einer GraphQL-URL, und `aptos`, der `/v1`-Basis seiner REST-API). Jeder wird auf die Chain-Identität seines Testnetzes geprüft, bevor ihm vertraut wird |
| `SANDBOX_CUSD_ADDRESSES` | nein | keiner | `net=0x...`-Paare: wo cUSD deployt wurde (`npm run sandbox:deploy-cusd`). Ein cUSD-Netz ohne Eintrag bleibt nicht verfügbar |
| `SANDBOX_RPC_TIMEOUT_MS` | nein | `15000` | Budget für einen Aufruf der Sandbox an ein Testnetz (ms) |
| `STELLAR_BASE_FEE` | nein | `100` | Stellar-Basisgebühr (Stroops) für Transaktions-Builds |
| `STELLAR_TX_TIMEOUT` | nein | `300` | Transaktions-Timeout (Sekunden) |
| `STELLAR_SWAP_FEE_WALLET` | wenn Gebühr > 0 | — | G...-Plattformkonto für Swap-Gebühren |
| `STELLAR_SWAP_FEE_BPS` | nein | `65` | Swap-Gebühr in Basispunkten |
| `STELLAR_SWAP_SLIPPAGE_BPS` | nein | `50` | Standardtoleranz für Swap-Slippage (bps) |
| `STELLAR_SWAP_MAX_SLIPPAGE_BPS` | nein | `500` | Harte Obergrenze für die Slippage des Aufrufers (bps) |
| `STELLAR_SWAP_SINGLE_INFLIGHT` | nein | `false` | Bei `true` 409, wenn für dieselbe Quelle bereits ein nicht abgelaufener PENDING-Swap existiert |
| `NEAR_INTENTS_BASE_URL` | nein | `https://1click.chaindefuser.com` | 1Click-API von NEAR Intents, für chain-übergreifende Swaps |
| `NEAR_INTENTS_API_KEY` | empfohlen | — | 1Click-Partner-Key (`X-API-Key`). Ohne ihn erhebt 1Click eine eigene Gebühr von 0,2 % und behält die Hälfte der Provision |
| `NEAR_INTENTS_FEE_RECIPIENT` | bei Plan-Provision | — | NEAR-Konto, an das die chain-übergreifende Provision geht (`appFees`). Ungesetzt bei einem Plan-Satz: `503 misconfigured` |
| `SWAP_COMMISSION_DEV_WAIVER` | nein | `false` | Außerhalb der Produktion wird eine Plan-Provision, deren Empfänger (`NEAR_INTENTS_FEE_RECIPIENT`, `SOLANA_SWAP_FEE_WALLET`, `MONAD_SWAP_FEE_WALLET`) nicht gesetzt ist, erlassen (und protokolliert), statt `503 misconfigured` zu antworten. Nur für einen lokalen Dienst: der Start lehnt es bei `NODE_ENV=production` ab |
| `NEAR_INTENTS_TIMEOUT_MS` | nein | `20000` | Budget für einen 1Click-Aufruf (ms) |
| `NEAR_INTENTS_TOKENS_PREFETCH` | nein | `true` | Die Token-Liste von 1Click beim Start laden; danach wird sie im Hintergrund erneuert, während die vorhandene ausgeliefert wird. `false` überlässt den ersten Abruf dem ersten Aufrufer |
| `CROSS_CHAIN_SWAP_SLIPPAGE_BPS` | nein | `100` | Standard-Slippage chain-übergreifend (bps); unter dem Minimum erstattet NEAR Intents |
| `CROSS_CHAIN_SWAP_MAX_SLIPPAGE_BPS` | nein | `500` | Die höchste Slippage, die ein Aufrufer verlangen darf |
| `CROSS_CHAIN_SWAP_DEADLINE_SECONDS` | nein | `1800` | Wie lange eine Einzahlungsadresse die Einzahlung annimmt; spätere werden erstattet |
| `SOLANA_SWAP_FEE_WALLET` | bei Plan-Provision | — | Eigentümer der Token-Konten, auf die die Provision der Solana-Swaps geht (Jupiter-`feeAccount`, eines pro Output-Mint — vorher anlegen). Ungesetzt bei einem Plan-Satz: `503 misconfigured` |
| `MONAD_SWAP_FEE_WALLET` | bei Plan-Provision | — | Adresse, an die die Provision der Monad-Swaps geht (Kuru-Flow-`referrerAddress`) |
| `JUPITER_BASE_URL` | nein | `https://lite-api.jup.ag/swap/v1` | Jupiter-Swap-API; mit Key `https://api.jup.ag/swap/v1` |
| `JUPITER_API_KEY` | nein | — | Jupiter-API-Key (`x-api-key`), für höhere Limits |
| `JUPITER_TIMEOUT_MS` | nein | `15000` | Budget für einen Jupiter-Aufruf (ms) |
| `KURU_BASE_URL` | nein | `https://ws.kuru.io` | Kuru-Flow-API (Monad) |
| `KURU_API_KEY` | für Produktion | — | Kuru-Flow-API-Key (`X-API-Key`). Ohne ihn bekommt jede Adresse ein Token mit einer Anfrage pro Sekunde |
| `KURU_TIMEOUT_MS` | nein | `15000` | Budget für einen Kuru-Flow-Aufruf (ms) |
| `KURU_MERCHANT_FEE_ROUTER` | für Händlergebühren auf Monad | — | Ein deploytes `contracts/MerchantFeeSwapRouter.sol` für den Router von Kuru Flow. Ohne sie antwortet ein Monad-Swap mit Händlergebühr `merchant_fee_unsupported`; eine Adresse, deren Code nicht der des Artefakts ist, antwortet `503 misconfigured` |
| `ANALYTICS_CACHE_TTL_MS` | nein | `10000` | Wie lange `/v1/summary`, `/v1/summary/series` und `/v1/balances` eine Antwort pro Consumer und Netzwerk wiederverwenden (ms), pro Replica. `0` schaltet es ab |
| `OBSERVER_ENABLED` | nein | `true` | `true` / `false` — On-Chain-Reconciler |
| `OBSERVER_INTERVAL_MS` | nein | `15000` | Abfrageintervall des Observers (ms, mind. 1000) |
| `OBSERVER_BATCH_SIZE` | nein | `50` | Max. Intents/Swaps pro Observer-Tick |
| `PAYMENT_INTENT_TTL_SECONDS` | nein | `3600` | Lebensdauer eines unbezahlten Intents bis `EXPIRED` |
| `PAYMENT_LINK_CHECKOUT_URL` | nein | `https://payments.cosmospay.lat` | Der gehostete Checkout, den ein Stellar-Zahlungslink mit Händlergebühr öffnet (`<url>/<id>`) |
| `PAYMENT_LINK_API_URL` | nein | `WALLET_AUTH_PUBLIC_BASE_URL` | Die öffentliche Gateway-URL dieser API, die ein Solana-Zahlungslink mit Händlergebühr als Solana-Pay-Transaction-Request nennt; ohne sie antwortet ein solcher Link `503 misconfigured` |
| `WEBHOOK_TIMEOUT_MS` | nein | `5000` | Veralteter Fallback für das Webhook-Timeout (ms) |
| `WEBHOOK_CONNECT_TIMEOUT_MS` | nein | `3000` | Budget für den Verbindungsaufbau ausgehender Webhooks (ms) |
| `WEBHOOK_READ_TIMEOUT_MS` | nein | `5000` | Lese-Budget ausgehender Webhooks (ms) |
| `WEBHOOK_MAX_RESPONSE_BYTES` | nein | `65536` | Max. ausgelesener Webhook-Response-Body |
| `WEBHOOK_MAX_ATTEMPTS` | nein | `3` | Anzahl der Zustellversuche |
| `WEBHOOK_BACKOFF_MS` | nein | `2000` | Linearer Backoff zwischen Wiederholungen (ms) |
| `WEBHOOK_SIGNATURE_HEADER` | nein | `x-cosmos-signature` | An Integratoren gesendeter HMAC-Header |
| `WEBHOOK_SWEEP_ENABLED` | nein | `true` | Durch einen Absturz liegen gebliebene Zustellungen wiederherstellen. Notfallschalter |
| `WEBHOOK_SWEEP_INTERVAL_MS` | nein | `60000` | Sweeper-Intervall (ms, mind. 1000) |
| `WEBHOOK_PAYLOAD_RETENTION_DAYS` | nein | `30` | Tage, die der Body einer abgeschlossenen Zustellung vor dem Schwärzen aufbewahrt wird. `0` bewahrt ihn dauerhaft auf |
| `REQUEST_LOG_RETENTION_DAYS` | nein | `30` | Tage, die `request_log`-Zeilen (IP / User-Agent des Zahlers) aufbewahrt werden. `0` deaktiviert das Bereinigen |
| `ACTIVITY_RETENTION_DAYS` | nein | `30` | Tage, die `activity_event`-Zeilen (Client-IP / User-Agent / `props`) aufbewahrt werden. Vom selben Job bereinigt. `0` bewahrt Events dauerhaft auf |
| `REQUEST_LOG_PRUNE_INTERVAL_MS` | nein | `3600000` | Intervall des Aufbewahrungs-Timers (ms) |
| `REQUEST_LOG_PRUNE_BATCH_SIZE` | nein | `1000` | Zeilen pro Lösch-Batch (hält jeden Lock kurz) |
| `REQUEST_LOG_PRUNE_MAX_PER_CYCLE` | nein | `50000` | Harte Obergrenze für pro Tick untersuchte Zeilen |
| `PLATFORM_METRICS_ENABLED` | nein | `true` | Der Plattform-Metriken-Job (siehe *Plattform-Metriken*). `false` stoppt ihn; die Konsolen-Routen liefern weiter, was gespeichert ist |
| `PLATFORM_METRICS_INTERVAL_MS` | nein | `900000` | Wie oft er läuft (ms, min. 60000). Jeder Lauf schließt den beendeten Tag ab und scannt die Stellar-Wallets für höchstens 1500 Seiten |
| `PLATFORM_METRICS_STELLAR_WALLETS` | nein | — | Weitere Stellar-Konten (`G...`, kommagetrennt), die on-chain als Cosmos-Wallets zählen, neben jedem Wallet-Konto, jeder erfassten Adresse und `STELLAR_SWAP_FEE_WALLET`. Ein ungültiges verhindert den Start |
| `PLATFORM_METRICS_CLOUDFLARE_API_TOKEN` | nein | — | Schaltet die Web-Traffic-Kennzahlen ein: ein Cloudflare-API-Token mit Zone > Analytics > Read (plus Zone > Zone > Read für eine nur per Name angegebene Zone) |
| `PLATFORM_METRICS_CLOUDFLARE_ZONES` | nein | `cosmospay.lat,cosmosapp.lat` | Die Zonen, kommagetrennt: `name` oder `name:<32-hex id>` |
| `SWAGGER_ENABLED` | nein | aus in `production` | `/docs` veröffentlichen (Express-Middleware, keine Guards) |
| `OPENAPI_SERVER_URL` | nein | — | In die exportierte OpenAPI-Spezifikation eingetragener Gateway-Host |
| `BLINDPAY_API_KEY` | nein | — | API-Key der BlindPay-Produktionsinstanz, genutzt von `prod`-Keys |
| `BLINDPAY_INSTANCE_ID` | wenn API-Key gesetzt | — | BlindPay-Instanz-ID (`in_...`) |
| `BLINDPAY_BASE_URL` | nein | `https://api.blindpay.com/v1` | Basis-URL der BlindPay API |
| `BLINDPAY_WEBHOOK_SECRET` | wenn API-Key gesetzt | — | Svix-Secret für eingehende BlindPay-Webhooks: der vollständige `whsec_…`-Wert, dessen Schlüssel zu mindestens 24 Byte dekodieren muss (wird beim Start geprüft) |
| `BLINDPAY_API_KEY_DEV` | nein | — | API-Key der BlindPay-Entwicklungsinstanz, genutzt von `dev`-Keys. Nicht gesetzt: BlindPay-Routen antworten `dev`-Keys mit `503 misconfigured` |
| `BLINDPAY_INSTANCE_ID_DEV` | wenn Dev-API-Key gesetzt | — | ID der Entwicklungsinstanz (`in_...`) |
| `BLINDPAY_WEBHOOK_SECRET_DEV` | wenn Dev-API-Key gesetzt | — | Svix-Secret des Webhook-Endpunkts der Entwicklungsinstanz; gleiche Regeln wie `BLINDPAY_WEBHOOK_SECRET` |
| `BLINDPAY_TIMEOUT_MS` | nein | `15000` | Timeout des BlindPay-HTTP-Clients (ms) |
| `DEFINDEX_API_KEY` | nein | — | Server-API-Schlüssel von DeFindex. Die Routen existieren nur mit `defindex` in `PLUGINS_ENABLED`; ohne Schlüssel antworten sie mit `503 misconfigured` |
| `DEFINDEX_BASE_URL` | nein | `https://api.defindex.io` | Basis-URL der DeFindex-API |
| `DEFINDEX_TIMEOUT_MS` | nein | `30000` | DeFindex-HTTP-Timeout (ms) |
| `DEFINDEX_MAX_FEE_STROOPS` | nein | `10000000` | Das Höchste, was eine gebaute DeFindex-Transaktion ihrem Unterzeichner berechnen darf, Inklusions- und Soroban-Ressourcengebühr zusammen (Stroops); ein Build darüber wird mit `502 provider_error` abgewiesen |
| `ELDORADO_CLIENT_ID` | nein | keiner | Die ClientID, die El Dorado an einen Integrator vergibt. Mit `ELDORADO_REFERRAL_ID` schaltet sie `POST /v1/onramp/p2p/quotes` und `POST /v1/offramp/p2p/quotes` ein und ordnet die Order jeder Sitzung zu; ohne beide antworten diese Routen `503 misconfigured` |
| `ELDORADO_REFERRAL_ID` | nein | keiner | Die ReferralID, die zu `ELDORADO_CLIENT_ID` gehört |
| `ELDORADO_PUBLIC_REFERRAL_ID` | nein | keiner | Die ReferralID, die Angebote und Sitzungen des geteilten öffentlichen Schlüssels statt `ELDORADO_REFERRAL_ID` tragen; fordere bei El Dorado eine mit der höchsten Provision an. Leer: der öffentliche Schlüssel nutzt `ELDORADO_REFERRAL_ID` |
| `ELDORADO_API_REFERRAL_ID` | nein | keiner | Eine ReferralID mit Quelltyp API (nicht die des Widgets): Anmeldungen, Angebote und Aufträge des direkten Ablaufs tragen sie. Zusammen mit `ELDORADO_CLIENT_ID` und `P2P_DIRECT_SESSION_SECRET` schaltet sie das Bezahlen einer ARS-Anforderung auf der Seite des Zahlenden frei (`p2pDirect`). Leer: der Ablauf ist aus |
| `P2P_DIRECT_SESSION_SECRET` | nein | keiner | 32 oder mehr zufällige Bytes in Base64 oder Hex (`openssl rand -base64 32`): versiegelt die Marktplatz-Anmeldung des Zahlenden in das `X-Payer-Session`, das die Seite hält (AES-256-GCM). Muss sich von jedem anderen Secret unterscheiden; ein Wechsel meldet alle Zahlenden ab. Leer: der direkte Ablauf ist aus |
| `ELDORADO_TIMEOUT_MS` | nein | `10000` | Budget für einen Aufruf des P2P-Marktplatzes (ms) |
| `ELDORADO_WEBHOOK_JWKS_URL_MAINNET` | nein | `https://api.eldorado.io/api/.well-known/jwks.json` | Wo der P2P-Marktplatz die Schlüssel veröffentlicht, mit denen seine Order-Webhooks im Mainnet signiert sind (`POST /v1/onramp/p2p/webhooks`) |
| `ELDORADO_WEBHOOK_JWKS_URL_TESTNET` | nein | `https://api-testnet.eldorado.io/api/.well-known/jwks.json` | Dasselbe für die Sandbox |
| `EXPLORER_OIDC_ISSUER` | nein | — | Der eigene OIDC-Issuer des Cosmos Explorers, genau so, wie sein Discovery-Dokument ihn angibt, über https (der von Authentik endet mit einem Schrägstrich). Zusammen mit `EXPLORER_OIDC_CLIENT_ID` schaltet er `GET /v1/explorer/account` ein, das die RS256-Access-Tokens des Explorers gegen das JWKS des Issuers prüft. Beide oder keiner (sonst verweigert der Start); ungesetzt antwortet die Route `503 explorer_link_disabled` |
| `EXPLORER_OIDC_CLIENT_ID` | mit dem Issuer | — | Die OIDC-Client-ID des Explorers: das `aud` eines Access-Tokens muss genau diese sein |
| `KOYWE_API_URL` | nein | `https://api.koywe.com` | Die Produktions-API des Banküberweisungspartners (Zahlungen des Netzwerks `public`) |
| `KOYWE_API_KEY` | für Überweisungen im Mainnet | — | Der API-Schlüssel des Partners; mit `KOYWE_SECRET`, `KOYWE_ORGANIZATION_ID` und `KOYWE_WEBHOOK_SECRET` schaltet er Überweisungen im Mainnet ein |
| `KOYWE_SECRET` | mit dem API-Schlüssel | — | Das Geheimnis dieses Schlüssels |
| `KOYWE_ORGANIZATION_ID` | mit dem API-Schlüssel | — | Die Organisation von Cosmos Pay beim Partner: die Konten der Verkäufer sind Händler darunter |
| `KOYWE_MERCHANT_ID` | für den Pool-Modus | — | Der eigene Händler von Cosmos Pay, nur mit `KOYWE_POOLED_ENABLED` genutzt |
| `KOYWE_WEBHOOK_SECRET` | mit dem API-Schlüssel | — | Das Geheimnis, mit dem der Webhook-Endpunkt registriert ist (32 Zeichen oder mehr); Zustellungen werden damit geprüft. Muss sich von dem der Sandbox unterscheiden |
| `KOYWE_SANDBOX_API_URL` | nein | `https://api-sandbox.koywe.com` | Die Sandbox des Partners (Zahlungen des Netzwerks `testnet`) |
| `KOYWE_SANDBOX_API_KEY`, `KOYWE_SANDBOX_SECRET`, `KOYWE_SANDBOX_ORGANIZATION_ID`, `KOYWE_SANDBOX_MERCHANT_ID`, `KOYWE_SANDBOX_WEBHOOK_SECRET` | für Überweisungen im Testnet | — | Derselbe Satz für die Sandbox |
| `KOYWE_SANDBOX_NETWORK` | nein | `POLYGON` | Wo die Sandbox jede Testzahlung umwandelt: `ETHEREUM`, `POLYGON`, `BASE` oder `BSC` |
| `KOYWE_SANDBOX_TOKEN` | nein | `USDT` | Der Token, in den sie umwandelt: `USDC` oder `USDT` (auf `BSC` nur `USDT`) |
| `KOYWE_POOLED_ENABLED` | nein | `false` | Lässt den Händler von Cosmos Pay die Zahlungen von Verkäufern ohne genehmigtes Konto übernehmen (das Geld läuft über das Konto von Cosmos Pay) |
| `KOYWE_DOCUMENT_PEPPER` | für Überweisungen | — | Der Schlüssel (32 Zeichen oder mehr), unter dem die Dokumente der Zahlenden gehasht werden. Ohne ihn wird keine Überweisung angeboten. Nie ändern, solange Überweisungen offen sind |
| `KOYWE_ACCOUNT_HOLDER` | nein | — | Der für das Pool-Konto angezeigte Inhaber |
| `KOYWE_ALIAS`, `KOYWE_CVU` | nein | — | Ersetzen Alias und CVU (22 Ziffern) des Pool-Kontos |
| `KOYWE_MIN_ARS`, `KOYWE_MAX_ARS` | nein | `1000`, `5000000` | Die Beträge, die eine Zahlung per Überweisung verlangen darf |
| `MANTECA_API_URL` | nein | `https://api.manteca.dev` | Die Produktions-API des regionalen Zahlungspartners (das Netzwerk `public`) |
| `MANTECA_API_KEY` | für lokale Zahlungen im Mainnet | — | Der API-Schlüssel des Partners, gilt für das ganze Konto: nur auf dem Server. Mit `MANTECA_WEBHOOK_SECRET` schaltet er lokale Zahlungen im Mainnet ein. Muss sich vom Sandbox-Schlüssel unterscheiden |
| `MANTECA_WEBHOOK_SECRET` | mit dem API-Schlüssel | — | Das beim Partner für seine Webhooks registrierte Geheimnis (32 Zeichen oder mehr). Muss sich vom Sandbox-Geheimnis unterscheiden |
| `MANTECA_SANDBOX_API_URL` | nein | `https://sandbox.manteca.dev` | Die Sandbox des Partners (das Netzwerk `testnet`; kein echtes Geld) |
| `MANTECA_SANDBOX_API_KEY`, `MANTECA_SANDBOX_WEBHOOK_SECRET` | für lokale Zahlungen im Testnet | — | Dasselbe Paar für die Sandbox |
| `TRUSTLESS_WORK_API_KEY_TESTNET` | für geschützte Zahlungen auf Testnet | — | API-Key von Trustless Work für Testnet (`dev`-Keys). Die Routen existieren nur mit `trustless-work` in `PLUGINS_ENABLED`; ohne den Key antworten sie auf Testnet mit `503 misconfigured`. Erfordert `TRUSTLESS_WORK_PLATFORM_SECRET_TESTNET` |
| `TRUSTLESS_WORK_BASE_URL_TESTNET` | nein | `https://dev.api.trustlesswork.com` | V1-API von Trustless Work für Testnet |
| `TRUSTLESS_WORK_PLATFORM_SECRET_TESTNET` | wenn API-Key gesetzt | — | Das Plattformkonto von Cosmos Pay (S...): signiert Deploys und Streitfälle der Plattform, bezahlt deren XLM und erhält die Plattformgebühr. Muss eine USDC-Trustline haben. Ein Hot Key: Schöpfen Sie seine Gebühren ab |
| `TRUSTLESS_WORK_RESOLVER_SECRET_TESTNET` | für `REFUND_BUYER` / `RELEASE_MERCHANT` | — | Der automatische Dispute Resolver (S...). Nicht gesetzt: Diese Richtlinien antworten beim Erstellen mit `503 misconfigured`. Muss sich vom Plattformschlüssel unterscheiden |
| `TRUSTLESS_WORK_OPS_RESOLVER_TESTNET` | für `MANUAL_REVIEW` | — | Die Adresse des Ops-Resolvers (G...), für die in einem Wallet signiert wird. Nicht gesetzt: `MANUAL_REVIEW` antwortet beim Erstellen mit `503 misconfigured`. Muss sich von beiden Schlüsseln unterscheiden |
| `TRUSTLESS_WORK_DEPLOYER_CONTRACT_TESTNET` | nein | — | Pin: Ein Deploy muss diesen Deployer-Contract von Trustless Work (C...) aufrufen. Nicht gesetzt: Der Wert wird bei jedem Deploy geloggt |
| `TRUSTLESS_WORK_CONTRACT_WASM_HASH_TESTNET` | nein | — | Pin: Ein Deploy muss dieses Contract-Wasm installieren (64 Hex-Zeichen). Nicht gesetzt: Der Wert wird bei jedem Deploy geloggt |
| `TRUSTLESS_WORK_*_MAINNET` | nein | — | Derselbe Satz für `prod`-Keys (`_API_KEY`, `_BASE_URL` mit Standard `https://api.trustlesswork.com`, `_PLATFORM_SECRET`, `_RESOLVER_SECRET`, `_OPS_RESOLVER`, `_DEPLOYER_CONTRACT`, `_CONTRACT_WASM_HASH`) |
| `TRUSTLESS_WORK_PLATFORM_FEE_BPS` | nein | `165` | Die Gebühr von Cosmos Pay auf eine geschützte Zahlung, in Basispunkten; Trustless Work schlägt seine festen 30 auf (insgesamt 1,95 %). Gilt für Zahlungen, die nach einer Änderung erstellt werden |
| `TRUSTLESS_WORK_TIMEOUT_MS` | nein | `30000` | Budget für einen Aufruf an Trustless Work (ms) |
| `TRUSTLESS_WORK_MAX_FEE_STROOPS` | nein | `20000000` | Das Höchste, was eine Transaktion einer geschützten Zahlung ihrem Unterzeichner berechnen darf, Inklusions- und Soroban-Ressourcengebühr zusammen (Stroops); ein Build darüber wird mit `502 provider_error` abgewiesen. 2 XLM, für den Deploy |
| `PLUGINS_ENABLED` | nein | — | Kommagetrennte Slugs der Plugins, die dieses Deployment ausliefert: die isolierten in `plugins/` und die nativen `blindpay`, `defindex`, `eldorado` und `trustless-work`. Leer liefert keines aus; ein nicht aufgeführtes Plugin wird nie geladen |
| `PLUGINS_SECRET` | wenn ein aktiviertes Plugin geheime Einstellungen hat | — | Versiegelt die geheimen Einstellungen von Plugin-Installationen (mindestens 32 Zeichen). Eine Änderung macht alle gespeicherten Plugin-Geheimnisse unlesbar |
| `PLUGINS_TRUSTED_KEYS` | nein | — | Signierer, deren Plugins hier neben dem Cosmos-Pay-Support laufen: kommagetrennt `<keyId>:<base64url Ed25519 Public Key>`. Ein von jemand anderem signiertes oder nach dem Signieren verändertes Plugin bricht den Start ab |
| `PLUGINS_ALLOW_UNSIGNED` | nein | `false` | Plugins ohne `signature.json` ausführen, um lokal eines zu schreiben. Nur akzeptiert mit `NODE_ENV` auf `development` oder `test` und `STELLAR_NETWORK` ungleich `public` |
| `KYC_REDIRECT_URL_WHITELIST` | nein | — | Allowlist der KYC-Redirect-Hosts pro Consumer |
| `WALLET_AUTH_AUTHENTIK_API_TOKEN` | für das eigene Google / GitHub einer App | — | Ein Authentik-API-Token, das Sources, Flows und Stages verwalten darf. Damit wird der gespeicherte OAuth-Client einer Wallet-App zu einer Authentik-Source nur dieser App (`PUT /v1/wallet-apps/{id}/oauth/{method}`). Braucht `WALLET_AUTH_OIDC_ISSUER` (die API von Authentik liegt auf dessen Origin) und wird auf einem Wiederherstellungsserver abgelehnt. Ohne Wert ist das Speichern eines Clients `503 misconfigured`, und Apps nutzen nur die Google- und GitHub-Sources des Deployments |
| `WALLET_AUTH_RETURN_URLS` | nein | — | Kommagetrennte App-URLs, auf die der Callback der Wallet-Anmeldung umleiten darf (`returnTo` bei `POST /v1/wallet/auth/oauth/authorize`): ein eigenes Schema, ein Universal/App Link oder `http://127.0.0.1/…` (beliebiger Port). Exakter Vergleich; ein Eintrag mit reinem http außerhalb von Loopback, mit Query oder mit `javascript:`/`data:`/`file:` wird beim Start abgelehnt. Ohne Wert rendert jeder Callback die Seite, und ein `returnTo` ist `400 wallet_return_url_not_allowed` |
| `WALLET_AUTH_SIGNERS_HORIZON_URL` | nein | Horizon von `STELLAR_NETWORK` | Listet, wer für ein Konto signieren darf; gelesen, wenn eine wiederhergestellte Wallet mit dem Schlüssel signiert, der ihren Master ersetzt hat. Muss das Ledger der Wallets sein: ein anderes antwortet 404 und die Anmeldung ist `400 wallet_signature_invalid` |
| `WALLET_RECOVERY_SPONSOR_NETWORK_PASSPHRASE` | nein | Passphrase von `STELLAR_NETWORK` | Netz, für das das gesponserte Recovery-Setup (`POST /v1/wallet/recovery/setup`) gebaut wird |
| `WALLET_RECOVERY_SPONSOR_HORIZON_URL` | nein | Horizon von `STELLAR_NETWORK` | Horizon, von dem das gesponserte Recovery-Setup das Konto liest |
| `RATE_LIMIT_ENABLED` | nein | `true` | Obergrenzen pro Adresse auf den Routen, die XLM ausgeben. Notfallschalter |
| `RATE_LIMIT_PRUNE_INTERVAL_MS` | nein | `600000` | Bereinigungsintervall der Zählerfenster (ms, mind. 1000) |
| `ZK_PAYMENTS_TESTNET_TOKEN` | für private Zahlungen auf Testnet | keiner | Das vertrauliche Token von Cosmos Pay auf Testnet (C...). Ist es gesetzt, sind private Zahlungen für `dev`-Keys eingeschaltet; dann ist beim Start jede andere Variable des Satzes außer `_RPC_URL` Pflicht |
| `ZK_PAYMENTS_TESTNET_AUDITOR_REGISTRY` | mit dem Token | keiner | Die Auditor-Registry, die den Schlüssel von Cosmos Pay unter id 0 hält (C...) |
| `ZK_PAYMENTS_TESTNET_VERIFIER` | mit dem Token | keiner | Die UltraHonk-Verifier-Registry, mit der das Token Beweise prüft (C...) |
| `ZK_PAYMENTS_TESTNET_AUDITOR_SECRET` | mit dem Token | keiner | Der Auditor-Skalar `k` (64 Hex-Zeichen): Jeder vertrauliche Betrag auf dem Token lässt sich damit entschlüsseln. Ein Secret vom Gewicht des Gateway-Secrets; nie im Repository |
| `ZK_PAYMENTS_TESTNET_FEE_ACCOUNT` | mit dem Token | keiner | Das Konto, an das die Provision von 0,18 % transferiert wird (G...), auf dem Token registriert |
| `ZK_PAYMENTS_TESTNET_DEPLOYED_LEDGER` | mit dem Token | keiner | Das Ledger, in dem das Token deployt wurde und ab dem eine Wallet ihren Saldo nachspielt |
| `ZK_PAYMENTS_TESTNET_RPC_URL` | nein | `https://soroban-testnet.stellar.org` | Der Soroban-RPC, über den private Zahlungen die Chain lesen; seine Network-Passphrase wird vor der Nutzung geprüft |
| `ZK_PAYMENTS_MAINNET_*` | nein | keiner | Derselbe Satz für `prod`-Keys (`_TOKEN`, `_AUDITOR_REGISTRY`, `_VERIFIER`, `_AUDITOR_SECRET`, `_FEE_ACCOUNT`, `_DEPLOYED_LEDGER`, `_RPC_URL`). Nicht gesetzt: private Zahlungen sind im Mainnet aus. `_RPC_URL` hat dort keinen Standardwert und ist mit dem Satz Pflicht |

Das veraltete `STELLAR_HORIZON_URL` wird beim Start abgewiesen — verwenden Sie
stattdessen `STELLAR_HORIZON_URL_PUBLIC` / `STELLAR_HORIZON_URL_TESTNET`.

## Erste Schritte

```bash
cp .env.example .env          # set DATABASE_URL and a strong APISIX_GATEWAY_SECRET
npm install
npm run db:generate           # prisma generate
npm run db:migrate            # create the schema (needs a running Postgres)
npm run start:dev
```

Ein Secret erzeugen:

```bash
openssl rand -hex 32
```

Dieselben Prüfungen ausführen, die CI ausführt (keine Datenbank nötig — Prisma wird
gemockt):

```bash
npm run lint
npm test                 # unit suites (src/**/*.spec.ts)
npm run test:e2e         # e2e suites (test/*.e2e-spec.ts)
npm run openapi:check    # the committed contract matches the controllers
npm run readme:check     # the seven READMEs match in structure and list every route
```

## APISIX-Routenkonfiguration

Der Routen-Helper der Entwicklerplattform (`paydev/src/utils/apisix.ts`) wandelt
`Authorization: Bearer <token>` bereits in den `apikey`-Header um, validiert `key-auth`
und entfernt Credentials vor dem Weiterleiten. Um eine Route auf diesen Dienst zu
richten, fügen Sie dem `proxy-rewrite`-Plugin die **Injektion des Gateway-Secrets**
hinzu, damit der Header hier ankommt — und entfernen Sie jede vom Client mitgeschickte
Kopie:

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

`key-auth` leitet nach erfolgreicher Authentifizierung `X-Consumer-Username` /
`X-Credential-Identifier` an den Upstream weiter und überschreibt dabei jede vom Client
mitgeschickte Kopie; der Guard verlässt sich darauf.

> **Die Entfernungsliste ist eine Sicherheitskontrolle, und sie lässt sich nicht aus
> diesem Repository heraus verifizieren.** Dieser Dienst akzeptiert jeden Header darin
> unbesehen; `X-Gateway-Secret` belegt nur, dass die Anfrage durch ein Gateway kam,
> nicht, dass diese Werte ehrlich sind. Prüfen Sie die Liste, wann immer eine Route
> hinzugefügt oder kopiert wird. `X-Cosmos-Internal` hängt nicht mehr von ihr ab — der
> Dienst verifiziert einen MAC, der mit dem Gateway-Secret gebildet wird —, aber jeder
> `X-Consumer-*`-Header weiterhin, und eine Route, die die Kopie eines Clients
> weiterleitet, lässt ihn jeden beliebigen Consumer benennen. Halten Sie den Dienst in
> einem privaten Netzwerk, sodass APISIX der einzige Zugang ist; das gemeinsame Secret
> ist eine zweite Schutzschicht, nicht die einzige.
>
> In Produktion liefert ein fehlendes `X-Plan-Swap-Fee-Bps` `503`, statt auf den
> Standardwert aus der Umgebung zurückzufallen.
