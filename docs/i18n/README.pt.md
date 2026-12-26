# Cosmos Pay — Microsserviço de Pagamentos

[English](../../README.md) · [Español](./README.es.md) · **Português** · [Deutsch](./README.de.md) · [Français](./README.fr.md) · [हिन्दी](./README.hi.md) · [简体中文](./README.zh.md)

Microsserviço de pagamentos construído com **NestJS 12** + **Prisma 7 (PostgreSQL)**.

É uma aplicação *separada* da plataforma de desenvolvedores Cosmos (`paydev`). A
plataforma de desenvolvedores é um painel: **emite** API keys para desenvolvedores e
**mostra** os dados deles. Ela não está no caminho de nenhuma requisição que um
cliente faz — toda chamada vai cliente → APISIX → este serviço, então a plataforma
pode cair sem que uma wallet ou uma integração perceba (veja
[Nenhuma requisição depende da plataforma de desenvolvedores](#nenhuma-requisição-depende-da-plataforma-de-desenvolvedores)).
Este serviço fica **atrás do APISIX**, que faz o balanceamento de carga e autentica
cada requisição antes de encaminhá-la para cá. Ele nunca vê API keys em texto puro —
confia apenas no que o gateway encaminha.

## Como "somente APISIX" é garantido

Uma requisição só é aceita quando **ambas** as condições são satisfeitas (veja
`src/common/guards/apisix.guard.ts`):

1. **Segredo compartilhado do gateway.** A requisição traz `X-Gateway-Secret`,
   comparado em tempo constante com `APISIX_GATEWAY_SECRET`. O APISIX *injeta* esse
   header em toda requisição que passa pelo proxy e *remove* qualquer cópia enviada
   pelo cliente, de modo que um valor correto só pode ter origem no gateway. (Defesa
   em profundidade — combine com isolamento de rede para que o serviço não seja
   acessível diretamente.)
2. **Consumer autenticado.** O plugin `key-auth` do APISIX, depois de validar a API
   key de quem chama, encaminha `X-Consumer-Username` (e
   `X-Credential-Identifier`). O guard exige a presença do header do consumer, o que
   prova que a chave foi autenticada upstream.

As rotas podem ficar de fora com `@Public()` (usado pelas probes de health que o
orquestrador chama diretamente). A verificação está sempre ativa — não existe flag
para desligá-la. Em desenvolvimento local, rode atrás do APISIX ou envie você mesmo
`X-Gateway-Secret` + os headers `X-Consumer-*`.

`/v1/admin` é cross-tenant, então o `AdminGuard` também exige que
`X-Cosmos-Internal` traga um MAC recente assinado com o segredo do gateway
(`src/admin/console-marker.ts`). Quem chama com uma API key nunca tem esse segredo,
então só um backend que chama o serviço diretamente consegue gerá-lo — a plataforma de
desenvolvedores, que decide se a conta autenticada é owner ou admin. Não há uma
credencial de admin separada. O APISIX também remove o header de tudo o que passa pelo
seu proxy, mas isso é defesa em profundidade: uma rota que esqueça de removê-lo
encaminha um valor que nenhum cliente conseguiria forjar.

O pipeline:

```
request → ApisixContextMiddleware  (reads consumer headers → req.gatewayConsumer)
        → ApisixGuard (APP_GUARD)  (verifies secret + consumer, or @Public bypass)
        → ValidationPipe           (DTO validation)
        → Controller / Service     (@CurrentConsumer() gives the consumer)
```

## Estrutura do projeto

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
  checkout-sessions/              checkout sessions: uma compra oferecida de todas as formas em que o comerciante recebe,
                                  um webhook; GET /v1/payment-links/checkout-sessions/{id}: a visão do comprador, sem chave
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
  wallet-apps/                    apps de carteira: os apps próprios de uma organização, que fazem o login dos
                                  seus usuários com o login da carteira (registro, origens, usuários por app,
                                  tokens de identidade e o seu conjunto de chaves)
  mailer/                         this service's own sender (SMTP): sign-in, recovery and receipt mail
  gateway-keys/                   mints wallet accounts' keys in APISIX (admin client, consumer forwarder)
  analytics/                      summary, balances, API logs, webhook logs
  activity/                       client telemetry ingest + feed (wallet, dashboard)
  admin/                          cross-tenant platform admin (console-only), audited
  platform-metrics/               the platform's own daily figures for the console's monthly and yearly summaries
                                  (aggregates only): sources, the daily job, the Stellar wallets' on-chain moves
  audit/                          audit-trail writer, called inside other modules' transactions
  payment-request-rails/          ponto de extensão entre o plugin dono das solicitações de pagamento (seu livro)
                                  e os plugins que as cobram de outra forma (um trilho, p. ex. `transfer`)
  plugins/                        plugin runtime + SDK (sdk.ts): folder loader, signatures, V8-isolate sandbox
  native-plugins/                 first-party plugins, imported only when PLUGINS_ENABLED names them:
    blindpay/                     BlindPay: client, Svix verify, sync + webhook, kyc/, onramp/, offramp/, admin/
    defindex/                     DeFindex vaults (Stellar)
    eldorado/                     on-ramp e off-ramp P2P: moeda local e stablecoins na El Dorado (Arbitrum)
    koywe/                        transferências bancárias em ARS para cobranças com QR: contas dos vendedores (KYB hospedado),
                                  instruções de depósito, webhook assinado do parceiro, conversão para o token, varredura
    manteca/                      pagamentos locais na América Latina: a verificação de identidade do titular
                                  no parceiro de pagamentos regionais, o webhook assinado do parceiro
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

Todas as rotas são versionadas sob `/v1` (versionamento por URI).

Toda rota está listada no [índice de rotas](#índice-de-rotas) abaixo, com o seu
escopo. **Os schemas de requisição e resposta ficam no contrato OpenAPI gerado**, que
é regenerado a partir dos controllers e DTOs a cada execução da CI
(`npm run openapi:check` quebra o build se houver divergência):

- `openapi/openapi.json` / `openapi/openapi.yaml` — versionados no repositório, revisáveis em um diff
- `/docs` — Swagger UI, quando `SWAGGER_ENABLED=true`
- `/docs/json`, `/docs/yaml` — a mesma spec servida ao vivo

| Área              | Caminho base             | O que faz                                                |
| ----------------- | ------------------------ | -------------------------------------------------------- |
| Intenções de pagamento | `/v1/payment-intents`    | Intenções `pay` em Stellar (SEP-7), Solana (Solana Pay) e Monad (EIP-681), `tx` SEP-7, validação, observador on-chain |
| Links de pagamento | `/v1/payment-links`      | Uma intenção de pagamento como quem paga a vê, para páginas de checkout hospedadas, e uma cobrança P2P em moeda local (`/fiat/{id}`) — sem API key (`@Public`) |
| Checkout sessions | `/v1/checkout/sessions` | Uma compra oferecida de todas as formas em que você recebe, um webhook; a página do comprador lê `/v1/payment-links/checkout-sessions/{id}` (`@Public`) |
| Swaps             | `/v1/swaps`              | Cotação de path payment, montagem do XDR não assinado, envio do assinado · Solana via Jupiter, Monad via Kuru Flow |
| Swaps entre redes | `/v1/cross-chain-swaps` | Entre 35 redes pela NEAR Intents (Stellar, Solana, Monad, redes EVM, Bitcoin e as moedas UTXO, ...): cotação, endereço de depósito, status |
| USDT0             | `/v1/usdt0`              | USDT0 da Stellar para 21 redes EVM pela LayerZero (USDT nativo na Ethereum), somente mainnet: cotação, montagem, envio, status |
| Ponte de USDC     | `/v1/cctp`               | USDC da Stellar para USDC nativo em 8 redes (EVM e Solana) pelo Circle CCTP V2, somente mainnet: cotação, montagem, envio, status |
| Pagamentos privados | `/v1/zk-payments`        | Pagamentos confidenciais no token confidencial da Cosmos Pay (valor oculto on-chain, comissão de 0,18 %), por enquanto somente na testnet |
| Checkout privado  | `/v1/zk-checkout`        | A metade de um pagamento privado que cabe a quem paga: lê-lo, confirmá-lo, a configuração da rede (`@Public`) |
| Liquidity pools   | `/v1/liquidity-pools`    | Depósito / saque em AMM, posições, comissão sobre o ganho |
| Webhooks          | `/v1/webhooks`           | CRUD de endpoints, rotação de segredo, entregas, reentrega |
| KYC               | `/v1/kyc`                | Receivers (KYC/KYB), carteiras, contas bancárias, upload de documentos |
| Onramp            | `/v1/onramp`             | Cotações de payin, payins, contas virtuais               |
| On-ramp P2P | `/v1/onramp/p2p` | Moeda local para qualquer token nas redes que o mercado lista, com vendedores P2P: mercado, tokens, cotação firme, sessões de compra, cobranças com QR (solicitações de pagamento) |
| Offramp           | `/v1/offramp`            | Cotações de payout, autorização, payouts (assinados pelo cliente) |
| Off-ramp P2P | `/v1/offramp/p2p` | Qualquer token listado para moeda local com compradores P2P: mercado, tokens, cotação firme, sessões de venda |
| Produtos          | `/v1/products`           | Catálogo do comerciante                                  |
| Clientes          | `/v1/customers`          | Registros de pagadores derivados dos intents             |
| Aliases           | `/v1/aliases`            | Handles de pagamento reivindicáveis: reivindicar, resolver, recuperar |
| Login da carteira | `/v1/wallet` | Google / GitHub / código por e-mail, e o backup cifrado da seed |
| Recuperação fácil | `/v1/wallet/easy-recovery` | Mover uma carteira entre dois dispositivos por uma caixa de correio de cinco minutos que este serviço não consegue abrir |
| Explorer | `/v1/explorer` | As carteiras do Cosmos Wallet e a atividade recente de quem entrou no Cosmos Explorer, com o access token do próprio explorer (`@Public`) |
| Apps de carteira | `/v1/wallet-apps` | O seu próprio app faz o login dos seus usuários com o login da carteira (não custodial): registro, usuários, chaves dos tokens de identidade |
| Ativos            | `/v1/assets`             | Registro curado de ativos por rede                       |
| Chave pública     | `/v1/public-key`         | A API key pública compartilhada, servida sem chave (`@Public`) |
| Pagamentos protegidos | `/v1/protected-payments` | Pagamentos retidos em um contrato da Trustless Work até a entrega (USDC na Stellar, 1,95%): criar, marcar como enviado, aprovar, liberar, disputar |
| Links de pagamento protegido | `/v1/protected-payment-links` | O lado do comprador de um pagamento protegido: ler, depositar, confirmar, liberar, disputar (`@Public`) |
| Analytics         | `/v1/summary`, `/v1/balances`, `/v1/logs` | Agregados (pagamentos, swaps, liquidez, webhooks) e logs do dashboard |
| Atividade         | `/v1/activity`           | Eventos reportados pelo cliente: ingestão, feed, consolidação |
| Plugins           | `/v1/plugins`            | Extensões compiladas sob um slug, instaladas por tenant |
| Admin             | `/v1/admin`              | Leituras/escritas cross-tenant — somente console da plataforma, auditado |
| Health            | `/v1/health`             | Liveness / readiness (`@Public`)                         |

### Índice de rotas

Toda rota que este serviço atende. **Escopo** é o que a API key precisa ter — *um
de* significa que qualquer um dos escopos listados basta, e `—` significa qualquer
chave autenticada. **Chave pública** marca as rotas que a API key pública
compartilhada pode chamar (veja
[A API key pública compartilhada](#a-api-key-pública-compartilhada)). Uma rota
marcada como *console da plataforma* não aceita API key nenhuma; só o backend do
console chega até ela. Os caminhos usam a forma `{param}` do OpenAPI.

| Método | Caminho | Escopo | Chave pública |
| ------ | ------- | ------ | ------------- |
| GET | `/v1/activity/events` | `activity:read` |  |
| POST | `/v1/activity/events` | `activity:write` | ✓ |
| GET | `/v1/activity/summary` | `activity:read` |  |
| GET | `/v1/admin/audit-logs` | console da plataforma |  |
| GET | `/v1/admin/chain-swaps` | console da plataforma |  |
| GET | `/v1/admin/consumers` | console da plataforma |  |
| GET | `/v1/admin/cross-chain-swaps` | console da plataforma |  |
| GET | `/v1/admin/customers` | console da plataforma |  |
| GET | `/v1/admin/metrics/daily` | console da plataforma |  |
| GET | `/v1/admin/metrics/summary` | console da plataforma |  |
| GET | `/v1/admin/payins` | console da plataforma |  |
| GET | `/v1/admin/payment-intents` | console da plataforma |  |
| GET | `/v1/admin/payouts` | console da plataforma |  |
| GET | `/v1/admin/products` | console da plataforma |  |
| GET | `/v1/admin/protected-payments` | console da plataforma |  |
| POST | `/v1/admin/protected-payments/{id}/resolve` | console da plataforma |  |
| POST | `/v1/admin/protected-payments/{id}/submit` | console da plataforma |  |
| GET | `/v1/admin/receivers` | console da plataforma |  |
| PATCH | `/v1/admin/receivers/{id}/access` | console da plataforma |  |
| POST | `/v1/admin/receivers/{id}/approve` | console da plataforma |  |
| POST | `/v1/admin/receivers/{id}/enable` | console da plataforma |  |
| POST | `/v1/admin/receivers/{id}/tos` | console da plataforma |  |
| GET | `/v1/admin/summary` | console da plataforma |  |
| GET | `/v1/admin/swaps` | console da plataforma |  |
| GET | `/v1/admin/wallet-apps` | console da plataforma |  |
| POST | `/v1/admin/wallet-apps/{id}/approve` | console da plataforma |  |
| POST | `/v1/admin/wallet-apps/{id}/reject` | console da plataforma |  |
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
| POST | `/v1/blindpay/webhooks` | nenhum — `@Public()`, assinatura Svix |  |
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
| GET | `/v1/explorer/account` | nenhum, `@Public()`: o bearer token do próprio explorer, orçamento por endereço de cliente |  |
| GET | `/v1/health/liveness` | nenhum — `@Public()` |  |
| GET | `/v1/health/readiness` | nenhum — `@Public()` |  |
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
| GET | `/v1/liquidity-pools` | um de `liquidity:read`, `swaps:read` | ✓ |
| POST | `/v1/liquidity-pools/deposit` | um de `liquidity:write`, `swaps:write` | ✓ |
| GET | `/v1/liquidity-pools/operations` | um de `liquidity:read`, `swaps:read` |  |
| GET | `/v1/liquidity-pools/operations/{id}` | um de `liquidity:read`, `swaps:read` |  |
| POST | `/v1/liquidity-pools/operations/{id}/submit` | um de `liquidity:write`, `swaps:write` | ✓ |
| GET | `/v1/liquidity-pools/positions` | um de `liquidity:read`, `swaps:read` | ✓ |
| POST | `/v1/liquidity-pools/withdraw` | um de `liquidity:write`, `swaps:write` | ✓ |
| GET | `/v1/liquidity-pools/{poolId}` | um de `liquidity:read`, `swaps:read` | ✓ |
| GET | `/v1/defindex/vaults` | um de `liquidity:read`, `swaps:read` |  |
| GET | `/v1/defindex/vaults/{vault}` | um de `liquidity:read`, `swaps:read` |  |
| GET | `/v1/defindex/vaults/{vault}/balance` | um de `liquidity:read`, `swaps:read` |  |
| POST | `/v1/defindex/vaults/{vault}/deposit` | um de `liquidity:write`, `swaps:write` |  |
| POST | `/v1/defindex/vaults/{vault}/withdraw` | um de `liquidity:write`, `swaps:write` |  |
| POST | `/v1/defindex/submit` | um de `liquidity:write`, `swaps:write` |  |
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
| POST | `/v1/local-payments/webhooks` | nenhum: `@Public()`, assinado pelo parceiro de pagamentos regionais; fora do contrato OpenAPI |  |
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
| POST | `/v1/onramp/p2p/webhooks` | nenhum: `@Public()`, assinado pelo mercado P2P; fora do contrato OpenAPI |  |
| GET | `/v1/onramp/transfer/account` | `onramp:read` | ✓ |
| POST | `/v1/onramp/transfer/account` | `onramp:write` | ✓ |
| POST | `/v1/onramp/transfer/webhooks` | nenhum: `@Public()`, assinado pelo parceiro de transferências bancárias; fora do contrato OpenAPI |  |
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
| GET | `/v1/payment-links/{id}` | nenhum — `@Public()`, orçamento por endereço de cliente |  |
| POST | `/v1/payment-links/{id}/transaction` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| POST | `/v1/payment-links/{id}/events` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| GET | `/v1/payment-links/{id}/solana-pay` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| POST | `/v1/payment-links/{id}/solana-pay` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| GET | `/v1/payment-links/{id}/deposit-assets` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| POST | `/v1/payment-links/{id}/quote` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| POST | `/v1/payment-links/{id}/deposits` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| GET | `/v1/payment-links/{id}/deposits/{depositId}` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| POST | `/v1/payment-links/{id}/payer` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| GET | `/v1/payment-links/checkout-sessions/{id}` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| GET | `/v1/payment-links/fiat/{id}` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| POST | `/v1/payment-links/fiat/{id}/sessions` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| POST | `/v1/payment-links/fiat/{id}/direct/login` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| POST | `/v1/payment-links/fiat/{id}/direct/login/verify` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| GET | `/v1/payment-links/fiat/{id}/direct/kyc` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| POST | `/v1/payment-links/fiat/{id}/direct/kyc/details` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| POST | `/v1/payment-links/fiat/{id}/direct/kyc/phone` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| GET | `/v1/payment-links/fiat/{id}/direct/accounts` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| POST | `/v1/payment-links/fiat/{id}/direct/orders` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| GET | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| POST | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}/paid` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| POST | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}/cancel` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| POST | `/v1/payment-links/fiat/{id}/transfers` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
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
| GET | `/v1/protected-payment-links/{id}` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| POST | `/v1/protected-payment-links/{id}/approve` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| POST | `/v1/protected-payment-links/{id}/dispute` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| POST | `/v1/protected-payment-links/{id}/fund` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| POST | `/v1/protected-payment-links/{id}/release` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
| POST | `/v1/protected-payment-links/{id}/submit` | nenhum: `@Public()`, orçamento por endereço de cliente |  |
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
| GET | `/v1/wallet-apps/jwks/{id}` | nenhum, `@Public()`, orçamento por endereço de cliente |  |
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
| GET | `/v1/zk-checkout/config` | nenhum, `@Public()`, orçamento por endereço de cliente |  |
| GET | `/v1/zk-checkout/{id}` | nenhum, `@Public()`, orçamento por endereço de cliente |  |
| POST | `/v1/zk-checkout/{id}/confirm` | nenhum, `@Public()`, orçamento por endereço de cliente |  |
| GET | `/v1/zk-payments` | `payments:read` |  |
| POST | `/v1/zk-payments` | `payments:write` |  |
| GET | `/v1/zk-payments/config` | `payments:read` |  |
| GET | `/v1/zk-payments/{id}` | `payments:read` |  |

### Respostas de erro

Toda falha retorna o mesmo envelope, e `code` é a parte estável e legível por
máquina — decida com base nele, e não em `message`, que é texto livre e pode ser
reescrito:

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

O envelope e o enum completo de `code` são publicados na spec OpenAPI como
`ApiErrorBodyEntity` (fonte: `ApiErrorCode` em `src/common/errors/api-error.ts`).
Cada operação documenta apenas os status que realmente pode retornar, e cada status
traz um exemplo por `code` que pode carregar — a mensagem real, com o `statusCode` e
o `error` correspondentes —, então o Swagger UI e uma importação no Postman mostram o
corpo que você de fato recebe. **Códigos nunca são renomeados depois de
publicados**; novos podem ser adicionados, então trate um código desconhecido pelo
seu status HTTP.

Alguns códigos também trazem `details`, um objeto com dados legíveis por máquina
sobre aquela falha, entre `message` e `path`; o exemplo do código na
especificação o mostra. Hoje só `easy_recovery_code_invalid` o traz
(`"details": { "attemptsLeft": 4 }`). Nenhum outro envelope tem a chave
`details`.

Alguns que são fáceis de confundir:

| Código | Status | Significa |
| ------ | ------ | --------- |
| `insufficient_scope` | 403 | A API key não tem o escopo. Provisione a chave novamente |
| `account_disabled` | 403 | Um operador desativou esta conta fiat. Não é um problema da chave |
| `gateway_required` | 403 | A requisição não chegou pelo APISIX |
| `admin_console_only` | 403 | A rota pertence ao console da plataforma (`/v1/admin`). Nenhuma API key pode chamá-la |
| `idempotency_conflict` | 409 | Este `Idempotency-Key` (ou o memo do payment intent) já produziu um recurso para uma requisição *diferente*. Repita a requisição original ou use uma chave nova |
| `kyc_state_invalid` | 409 | Uma transição de estado de KYC ilegal — não é uma requisição duplicada |
| `operation_in_flight` | 409 | Uma operação conflitante ainda está sendo liquidada |
| `payload_expired` | 409 | O corpo da entrega passou do período de retenção e não pode ser reenviado |
| `provider_unavailable` | 502/503/504 | BlindPay ou Horizon está inacessível. Tente novamente |
| `misconfigured` | 503 | Um erro de configuração do lado do servidor. Tentar novamente não vai ajudar |

### Executando mais de uma réplica

O APISIX faz o balanceamento de carga entre instâncias, então todo timer em segundo
plano roda em todas as réplicas. As mudanças de status já são seguras — cada uma é um
compare-and-swap protegido com `updateMany` —, mas ciclos duplicados multiplicariam
as chamadas ao Horizon, uma API que aplica rate limit. Por isso, cada timer obtém um
**advisory lock em nível de transação** do PostgreSQL (`AdvisoryLockService`) e pula
o seu ciclo quando outra réplica o detém:

| Timer                          | Chave do lock            |
| ------------------------------ | ------------------------ |
| `SettlementObserverService`    | `SettlementObserver`     |
| `PaymentIntentObserverService`       | `PaymentIntentObserver`  |
| `RequestLogRetentionService`   | `RequestLogRetention`    |
| Sweeper de entregas de webhook | `WebhookDeliverySweeper` |
| `RateLimitPruneService`        | `RateLimitPrune`         |
| `AliasChallengeSweeperService` | `AliasChallengeSweeper`  |

`pg_try_advisory_xact_lock` nunca bloqueia e é liberado quando a transação termina,
mesmo em um crash ou em uma conexão perdida. Ao contrário de um lock em nível de
sessão, ele também funciona atrás do PgBouncer em modo transaction pooling.

Os ids de lock ficam no enum `AdvisoryLockKey`. Não renumere um id existente —
durante um rolling deploy, réplicas antigas e novas obteriam locks diferentes — e não
reutilize um id aposentado.

**Várias instâncias a partir do mesmo checkout, localmente.** `npm run dev:local` inicia a
api e uma segunda réplica a partir de um único `.env`; `npm run dev:local -- recovery` inicia
a api e os dois servidores de recuperação (A em `:3002`, B em `:3003`, testnet), e `-- all`
as quatro. Só o que muda por instância fica em `dev-instances.json` (ignorado pelo git; a
primeira execução o cria a partir de `dev-instances.example.json` e gera uma única vez as
chaves de cada servidor de recuperação — guarde-o, essas chaves derivam signatários que
estão no ledger): uma chave ali substitui a do `.env`, `""` a remove, e um objeto aninhado é
um prefixo (`{ "RECOVERY": { "ROLE": "a" } }` é `RECOVERY_ROLE=a`). Um único build em modo
watch compila em `dist-local/`, então nunca disputa `dist/` com `npm run dev` — mas também
inicia a api, então use um ou outro. As réplicas compartilham `DATABASE_URL` e segredos:
nada é estado por processo. Liste ambas no upstream do APISIX (`COSMOS_API_URL` do developer
platform, separadas por vírgula, e depois `npm run sync:route` lá).

### Validação de pagamentos e o observer on-chain

Um pagamento é confirmado contra a rede Stellar em um único lugar
(`StellarVerifierService`): a transação precisa ser **bem-sucedida**, conter um
**pagamento nativo (XLM)** para o `destination` do intent no **valor exato**,
— quando o intent tem memo — trazer um **memo correspondente** (`memo_type: id`) e
ter sido fechada **no máximo um minuto antes de o intent ser criado**
(`TX_CREATED_AT_SKEW_MS`). Esse piso de idade é o que impede que um pagamento
on-chain antigo com os mesmos termos liquide um intent novo.

Dois caminhos usam essa regra única:

- **Manual:** `POST /v1/payment-intents/:id/validate` com `{ "txHash": "<64-hex>" }`.
  Se houver correspondência, o intent passa a `SUCCEEDED` (e o `txHash` é salvo) e
  um webhook `PAYMENT_INTENT_SUCCEEDED` é disparado. Uma tx que falhou on-chain marca
  o intent como `FAILED` **somente quando era o próprio pagamento deste intent** —
  mesmo memo, destino e ativo. Qualquer outra transação, com falha ou não, é uma
  divergência que deixa o status inalterado, para que a tx correta ainda possa ser
  enviada. Um `txHash` informado via `PATCH /v1/payment-intents/:id` nunca liquida um
  intent sozinho: precisa ser um hash hex de 64 caracteres, é armazenado em
  minúsculas e é único apenas entre os intents do consumer que chama
  (`409 idempotency_conflict` em caso de colisão com outro intent dele).
  Na Monad e na Arc uma transação que falhou é sempre uma divergência: não leva memo nem referência que a ligue à intenção, então nunca a marca `FAILED`.
- **Automático (observer permanente):** `PaymentIntentObserverService` consulta o Horizon
  a cada `OBSERVER_INTERVAL_MS` em busca de intents `PENDING` — pelo `txHash`
  informado, ou varrendo os pagamentos para o destino — e finaliza as
  correspondências da mesma forma, de modo que os status mudam e os eventos disparam
  **sem que ninguém chame a API**. Um ciclo processa no máximo
  `OBSERVER_MAX_INTENTS_PER_CONSUMER` (10) intents por consumer e nunca varre um
  intent expirado, então um único consumer não consegue atrasar a liquidação de todos
  os outros. Desative em desenvolvimento local com `OBSERVER_ENABLED=false`.

**A expiração verifica a chain primeiro.** Um intent que passou de sua validade é
verificado mais uma vez antes de ser marcado como `EXPIRED`: se o pagamento está
on-chain, ele é liquidado como `SUCCEEDED` em vez disso, e se o Horizon não pode ser
alcançado, ele fica para o próximo ciclo. Quando esse hash já está em outro intent do
mesmo consumer, o intent é expirado em vez de ser tentado para sempre. Um pagamento
verificado após a expiração, seja pelo observer ou por `validate`, ainda move um
intent `EXPIRED` para `SUCCEEDED` e dispara `PAYMENT_INTENT_SUCCEEDED`, então não
trate `EXPIRED` como final. A varredura lê os pagamentos do destino até a criação do
intent, no máximo 1.000 (5 páginas de 200); se um destino receber mais que isso
durante a vida de um intent, chame `validate` com o hash.

### Retenção dos logs de requisições da API

Toda requisição recebida, exceto `/v1/health` e `/docs`, é gravada em
`request_log` pelo `LoggingInterceptor` e alimenta a visão **API logs** do dashboard
(`GET /v1/logs`). As linhas incluem caminho, status, duração e — quando presentes —
o `ip` / `userAgent` do pagador.

O tráfego do dashboard (marcador `X-Cosmos-Internal` verificado) é **registrado e marcado**
(`request_log.internal`), não ignorado, e a visão de logs da API filtra por essa
coluna, então nenhum header de requisição consegue deixar tráfego fora do log.

As linhas **não são mantidas para sempre**. `RequestLogRetentionService` apaga as
linhas mais antigas que `REQUEST_LOG_RETENTION_DAYS` (padrão **30**) em um timer
(`REQUEST_LOG_PRUNE_INTERVAL_MS`, padrão **1h**). Cada ciclo apaga em lotes curtos de
`REQUEST_LOG_PRUNE_BATCH_SIZE` (padrão **1000**) e continua em loop até o backlog
acabar ou até atingir `REQUEST_LOG_PRUNE_MAX_PER_CYCLE` (padrão **50000**), para que
um histórico grande possa ser posto em dia sem segurar um lock longo na tabela.
Defina `REQUEST_LOG_RETENTION_DAYS=0` para desativar a limpeza por completo (o
serviço registra isso no boot). O índice composto em `(consumer, createdAt)` mantém
a consulta do dashboard rápida à medida que o volume cresce.

### Atividade do cliente (o que a carteira e o dashboard reportam)

`request_log` registra apenas as requisições que chegaram a este serviço. Ele não
enxerga uma carteira que travou na tela de envio, uma assinatura que o usuário
cancelou ou uma página do dashboard que falhou antes de enviar qualquer coisa, então
os próprios clientes reportam esses eventos para `POST /v1/activity/events`.

- **Em lotes.** Os clientes enfileiram os eventos e os descarregam, então uma
  carteira offline os envia na próxima inicialização. Até `ACTIVITY_MAX_BATCH` (100)
  por requisição.
- **Seguro para repetir.** Um evento pode trazer o `eventId` do próprio cliente;
  `(consumerId, eventId)` é único e as duplicatas são ignoradas. A resposta informa
  `accepted` e `duplicates`.
- **Atribuição pelo gateway.** As linhas são gravadas sob o consumer que o APISIX
  autenticou; não existe campo no corpo para isso.
- **Tolerante a payloads ruins.** Um `message` longo demais é truncado e um `props`
  grande demais é substituído por `{"_dropped": "props_too_large"}`, em vez de
  rejeitar o lote inteiro.
- **Timestamps ajustados.** `occurredAt` é substituído pelo horário de recebimento
  quando está mais de cinco minutos adiantado ou mais de sete dias atrasado. Os dois
  horários são mantidos: `at` (o do cliente) e `receivedAt`.

Para ler de volta:

| Rota                    | Escopo            | Retorna                                                              |
| ----------------------- | ----------------- | -------------------------------------------------------------------- |
| `GET /v1/activity/events` | `activity:read` | O feed, do mais novo para o mais antigo. Filtros: `source`, `level`, `category`, `type` (prefixo), `network`, `since`/`until` |
| `GET /v1/activity/summary` | `activity:read` | Contagens por level/source/category, principais tipos de evento, principais erros, sessões, dispositivos, uma série diária |

`level` no feed é um **mínimo**, não uma correspondência exata: `level=warn` retorna
avisos *e* erros.

`activity_event` guarda um IP, um user agent e o que mais o cliente tiver anexado,
então é limpo pelo mesmo job e nos mesmos lotes limitados que `request_log` —
`ACTIVITY_RETENTION_DAYS`, padrão **30**, `0` para manter os eventos para sempre.

### Métricas da plataforma (os números mensais e anuais do console)

A análise web guarda 30 dias e os dois logs acima são podados, então os números
próprios da plataforma são guardados à parte para os resumos mensais e anuais:
`PlatformMetricsJob` (ligado por padrão, `PLATFORM_METRICS_ENABLED`) grava uma
linha por dia UTC, fonte, número e dimensão em `platform_metric_daily`. Só
agregados: nenhum endereço, hash, id de consumidor ou IP entra numa linha, numa
linha de log ou numa resposta, e não há linha por transferência. Cada execução
(`PLATFORM_METRICS_INTERVAL_MS`, 15 minutos) completa o dia que acabou de
terminar; executá-lo de novo grava os mesmos valores, e uma réplica por vez o
executa (um lease tomado sob o advisory lock `881_027`). Uma fonte que falha ou
não está configurada nunca para as outras.

| Fonte | Números | A primeira execução começa em |
| ----- | ------- | ----------------------------- |
| `prices` | o preço diário do XLM (negociações no Horizon contra o USDC da Circle); SOL, ETH e BTC a partir da primeira execução | 2026-01-01 (XLM) |
| `payments`, `swaps`, `liquidity` | registros criados, por status e concluídos; USD tentado e concluído. `swaps` é o DEX da Stellar, Solana e Monad, os swaps cross-chain e o USDT0 | 2026-01-01; os últimos 7 dias são recalculados a cada dia |
| `checkout` | sessões de checkout por status, só contadas (o valor vai nos seus payment links) | 2026-01-01 |
| `fiat_ramps`, `p2p_ramps`, `protected_payments` | o mesmo que `payments`, registradas pelo seu plugin nativo quando está habilitado (os valores da BlindPay são centavos) | 2026-01-01 |
| `wallets` | contas por realm, método e chain, backups, endereços registrados, aliases, wallet apps e seus usuários, totais acumulados | 2026-01-01 |
| `api`, `events` | requisições por classe de status e recurso, consumidores distintos, envios à ponte de USDC; eventos por tipo, plataforma e cliente, dispositivos e sessões distintos | o dia mais antigo que o log ainda guarda inteiro |
| `packages` | downloads de cada pacote publicado | 2026-01-01 |
| `web` | requisições, visualizações de página, visitas, visitantes únicos, bytes e ameaças por zona | até onde o plano guarda (30 dias no plano gratuito) |
| `stellar_wallets` | USD movidos por carteiras Cosmos na Stellar, transferências, operações, carteiras ativas | 2026-01-01 |

- **Volume é toda tentativa.** Na mainnet, um payment link, swap, rampa ou
  pagamento protegido conta em `attemptedUsd` qualquer que tenha sido o resultado,
  e `completedUsd` ao lado é a parte concluída. Redes de teste são contadas, nunca
  valoradas. Um token de dólar vale 1 e é reconhecido só pelo seu contrato (na
  Stellar, por código E emissor); uma moeda vale o preço guardado daquele dia;
  qualquer outra coisa é contada como `unpriced`. Uma fonte de registros espera o
  preço do XLM do dia antes de calculá-lo.
- **Os movimentos on-chain são lidos carteira por carteira no Horizon**: cada conta
  de carteira e endereço registrado na Stellar, `STELLAR_SWAP_FEE_WALLET` e
  `PLATFORM_METRICS_STELLAR_WALLETS`. Contam pagamentos, path payments (o lado
  enviado), criações de conta, claimable balances, depósitos e saques de pools e
  os movimentos de ativos das chamadas a contratos; só o USDC da Circle, o USDT0 e
  o XLM são valorados. Uma transferência entre duas carteiras Cosmos conta uma vez,
  valores 0 nunca, e uma transferência recebida de fora abaixo de 0.01 USDC ou
  USDT0 (0.1 XLM) é poeira. Cada carteira tem um cursor (com chave no SHA-256 do
  seu endereço) que avança dia a dia; uma execução lê no máximo 1500 páginas de
  200 operações, com 250 ms entre elas, então um backfill grande leva várias
  execuções.
- **Os logs são contados antes de serem podados.** As podas do log de acessos e da
  atividade esperam por um dia que o job ainda não contou, por 7 dias no máximo
  (`RETENTION_HOLD_MAX_DAYS`). Um dia em que a poda já cortou é pulado, nunca
  gravado como se estivesse inteiro.

Lendo os números (só o console da plataforma, auditado, fora do contrato OpenAPI):

| Rota | Retorna |
| ---- | ------- |
| `GET /v1/admin/metrics/summary?period=2026-11` | Um mês (`YYYY-MM`) ou um ano (`YYYY`) ao lado do anterior, e até onde cada fonte chegou (`coverage`). Um período fechado é congelado em `platform_metric_snapshot` pela primeira execução após o seu fim, assim que cada fonte habilitada o concluiu (3 dias depois no máximo), e servido congelado a partir daí; `live=true` o recalcula |
| `GET /v1/admin/metrics/daily?source=payments&metric=attempted_usd&from=2026-11-01&to=2026-11-30` | As linhas diárias de uma fonte, `metric` opcional, no máximo 1100 dias |

### Webhooks (notificando integradores)

Cada integrador (consumer do APISIX) registra um ou mais endpoints de webhook.
Quando um payment intent muda, a plataforma dispara um evento de domínio; o
**dispatcher** o distribui para cada endpoint habilitado desse consumer inscrito no
tipo de evento (inscrição vazia = todos), registra cada tentativa para
rastreabilidade e tenta novamente com backoff linear (env `WEBHOOK_*`).

Tipos de evento: `PAYMENT_INTENT_CREATED`, `PAYMENT_INTENT_UPDATED`,
`PAYMENT_INTENT_SUCCEEDED`, `PAYMENT_INTENT_FAILED`, `PAYMENT_INTENT_CANCELLED`,
`PAYMENT_INTENT_DELETED`, `SWAP_CREATED`, `SWAP_SUBMITTED`, `SWAP_SUCCEEDED`,
`SWAP_FAILED`, `LIQUIDITY_CREATED`, `LIQUIDITY_SUBMITTED`, `LIQUIDITY_SUCCEEDED`,
`LIQUIDITY_FAILED`, `CROSS_CHAIN_SWAP_CREATED`, `CROSS_CHAIN_SWAP_UPDATED`, `CROSS_CHAIN_SWAP_SUCCEEDED`, `CROSS_CHAIN_SWAP_REFUNDED`, `CROSS_CHAIN_SWAP_FAILED`, `CROSS_CHAIN_SWAP_EXPIRED`, além dos originados no BlindPay `RECEIVER_UPDATED`,
`PAYIN_CREATED`, `PAYIN_UPDATED`, `PAYIN_COMPLETED`, `PAYOUT_CREATED`,
`PAYOUT_UPDATED` e `PAYOUT_COMPLETED`, `ZK_PAYMENT_SUCCEEDED` e os dos pagamentos protegidos: `PROTECTED_PAYMENT_CREATED`, `PROTECTED_PAYMENT_FUNDED`, `PROTECTED_PAYMENT_SHIPPED`, `PROTECTED_PAYMENT_APPROVED`, `PROTECTED_PAYMENT_RELEASED`, `PROTECTED_PAYMENT_DISPUTED`, `PROTECTED_PAYMENT_RESOLVED`, `PROTECTED_PAYMENT_DEADLINE_PASSED`, `PROTECTED_PAYMENT_EXPIRED`, `PROTECTED_PAYMENT_CANCELLED`, e os das checkout sessions `CHECKOUT_SESSION_COMPLETED` e `CHECKOUT_SESSION_EXPIRED`. A lista oficial é o enum `WebhookEventType`
em `prisma/schema.prisma`.

**Corpos originados no BlindPay.** `RECEIVER_UPDATED` / `PAYIN_*` / `PAYOUT_*`
trazem apenas identidade e estado — ids, status, valores, rails — nunca dados
pessoais. O objeto do provedor não é encaminhado, porque o payload de um receiver é
um dossiê de KYC completo e se inscrever exige apenas `webhooks:write`. Busque os
detalhes na API com uma chave que tenha `kyc:read` / `onramp:read` / `offramp:read`.
A allowlist de campos está em `src/native-plugins/blindpay/blindpay-event-redaction.ts`.

A entrega é desacoplada via `EventEmitter2` do NestJS (`webhook.event`), então
emitir uma notificação nunca bloqueia a requisição da API que a disparou.

**Política de destino de saída (SSRF):** os endpoints precisam usar `https` e
resolver apenas para endereços públicos. O cadastro rejeita loopback, faixas
privadas RFC1918, link-local (`169.254.0.0/16`, incluindo o endpoint de metadata de
nuvem `169.254.169.254`) e hostnames de metadata conhecidos. **Toda recusa que depende
do host dá a mesma resposta** — «o host não é um destino permitido» — e o motivo vai
para o log: distinguir «aqui não resolve» de «resolve para `10.0.4.7`» e de «resolve
para o serviço de metadata» deixaria qualquer um que possa cadastrar um endpoint
mapear a rede em que este serviço roda, uma URL por vez. Uma URL malformada, um
esquema que não é https, credenciais ou a falta de host continuam dizendo exatamente o
que está errado: descrevem a string enviada, não a rede. A mesma verificação
roda de novo imediatamente antes de cada entrega (o DNS pode mudar depois do
cadastro). O client HTTP usa `redirect: manual` (nunca segue `3xx`), timeouts de
conexão/leitura vindos do env e um tamanho máximo de corpo de resposta.

| Variável | Padrão | Significado |
| -------- | ------ | ----------- |
| `WEBHOOK_CONNECT_TIMEOUT_MS` | `3000` | Orçamento de conexão (parte do timeout do AbortSignal) |
| `WEBHOOK_READ_TIMEOUT_MS` | `5000` | Orçamento de leitura (parte do timeout do AbortSignal) |
| `WEBHOOK_MAX_RESPONSE_BYTES` | `65536` | Limite do corpo de resposta drenado |
| `WEBHOOK_TIMEOUT_MS` | `5000` | Fallback legado se os timeouts separados não estiverem definidos |
| `WEBHOOK_MAX_ATTEMPTS` / `WEBHOOK_BACKOFF_MS` | `3` / `2000` | Loop de retry em processo, por tentativa de entrega |
| `WEBHOOK_SWEEP_ENABLED` | `true` | Recupera entregas abandonadas por um crash. É a chave de incidente — defina `false` para interromper a reentrega a um integrador que está entrando em colapso |
| `WEBHOOK_SWEEP_INTERVAL_MS` | `60000` | Com que frequência uma réplica tenta fazer a varredura (só uma vence por ciclo) |
| `WEBHOOK_PAYLOAD_RETENTION_DAYS` | `30` | Depois disso, o corpo armazenado de uma entrega concluída é substituído por um marcador de redação. `0` mantém os corpos para sempre |

**Uma entrega pode ser tentada até 9 vezes, não 3.** `WEBHOOK_MAX_ATTEMPTS` limita
um loop de retry em processo. Depois, o sweeper pega as entregas que ainda estão
abaixo de `WEBHOOK_MAX_ATTEMPTS × 3` tentativas no total, distribuídas ao longo de
horas, então uma entrega interrompida por um restart de pod não se perde.

**A reentrega só funciona dentro da janela de retenção.** Depois de
`WEBHOOK_PAYLOAD_RETENTION_DAYS`, o corpo armazenado é apagado (o log de entregas é
mantido). O sweeper ignora essas linhas, e
`POST /v1/webhooks/:id/deliveries/:id/redeliver` retorna `409 payload_expired`.

**Recebendo webhooks.** Qualquer `2xx` confirma o recebimento. Responda dentro de
`WEBHOOK_READ_TIMEOUT_MS` (5s por padrão). A ordem não é garantida, então reconcilie
com a API. Deduplique pelo `id` do evento; uma reentrega reutiliza o `id` original
(entrega at-least-once).

**Migrando endpoints existentes:** depois do deploy, execute

```bash
npm run webhooks:audit-destinations
```

As linhas inseguras recebem `destinationBlocked=true` e `enabled=false`. Os
integradores corrigem a URL com `PATCH /v1/webhooks/:id` `{ "url": "https://…" }`
(a validação roda de novo e limpa a flag), ou reativam o endpoint depois que o DNS
passar a ser público.

**Payload** (corpo do POST para a URL do integrador):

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
  `${t}.${rawBody}` usando o segredo `whsec_...` do endpoint.
- `X-Cosmos-Event`, `X-Cosmos-Event-Id`, `X-Cosmos-Delivery`.

**Verificando a assinatura (lado do integrador):**

```ts
import { createHmac, timingSafeEqual } from 'node:crypto';

function verify(rawBody: string, header: string, secret: string): boolean {
  const [t, v1] = header.split(',').map((p) => p.split('=')[1]);
  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
}
```

O segredo de assinatura é retornado **uma única vez** em `POST /webhooks` (e em
`rotate-secret`); as respostas de listagem/consulta nunca o incluem. Toda tentativa
é armazenada (`webhook_delivery`) com status, tentativas, código de resposta e erro
— consulte via `GET /webhooks/:id/deliveries` e reenvie com a rota `redeliver`.

Listar, obter e atualizar retornam exatamente os campos documentados do endpoint, e
criar e `rotate-secret` acrescentam `secret`. Mais nada da linha sai do serviço —
nem `consumerId`, nem as colunas `previousSecret` / `previousSecretExpiresAt` que
uma rotação com janela de graça anterior gravou.

**`ping` e `redeliver` têm limite de taxa**, por consumer e endereço do cliente:
`POST /v1/webhooks/:id/ping` 20 e
`POST /v1/webhooks/:id/deliveries/:deliveryId/redeliver` 30 a cada 10 minutos
(`429 rate_limited`). Ambas fazem este serviço enviar requisições assinadas para uma
URL que você escolheu, e `redeliver` roda todo o loop de retry dentro da
requisição. Para um backlog grande, deixe o sweeper reenviar em vez de reenviar uma
por uma.

### OpenAPI / Swagger

**Nota de segurança:** `GET /docs`, `/docs/json` e `/docs/yaml` são montados como
**middleware do Express**, não como controllers do Nest, então **não** passam pelo
`ApisixGuard` nem pelo `PermissionsGuard` — qualquer um que alcance a porta do serviço
pode baixar a spec. Em produção, a documentação fica **desligada por padrão**
(`NODE_ENV=production` e sem `SWAGGER_ENABLED`). Defina `SWAGGER_ENABLED=true` apenas
em uma rede confiável.

Exporte a spec para arquivos — não é preciso banco de dados nem o segredo real do
gateway:

```bash
npm run openapi:generate
# writes openapi/openapi.json and openapi/openapi.yaml
```

A CI regenera os dois arquivos versionados e rejeita divergências. Rode a mesma
verificação antes de fazer commit de uma mudança em um controller ou DTO:

```bash
npm run openapi:check
```

Os caminhos na spec já incluem a versão (`/v1/...`). Para colocar um host do gateway
em `servers` da spec, defina `OPENAPI_SERVER_URL` antes de gerar:

```bash
OPENAPI_SERVER_URL=https://gateway.example.com npm run openapi:generate
```

**Usando pelo Postman.** Importe `openapi/openapi.json`, ou
`http://localhost:3000/docs/json` de um serviço em execução. A spec oferece dois
servidores e dois requisitos de segurança; ferramentas que escolhem um pegam o
primeiro de cada lista:

| Chamada | Servidor | Autenticação |
| ------- | -------- | ------------ |
| Direto a este serviço (desenvolvimento local) | `http://localhost:{port}` (`port` padrão `3000`) | `X-Gateway-Secret` **e** `X-Consumer-Username`, juntos |
| Pelo gateway APISIX | `OPENAPI_SERVER_URL`, primeiro da lista quando definido | `Authorization: Bearer <api key>` |

A spec versionada é gerada sem `OPENAPI_SERVER_URL`, então o padrão é o par direto;
gere com a variável definida para ter uma collection que usa o gateway por padrão. O
Postman guarda uma única API key por request: se a importação configurar só
`X-Gateway-Secret`, adicione `X-Consumer-Username` como header da collection. Os
probes de saúde são publicados com `security: []`.

Cada operação traz extensões de fornecedor que dizem o que ela é:
`x-cosmos-rate-limit` (seus orçamentos; pode responder `429`), `x-cosmos-upstream`
(o tipo de serviço que chama, nunca o seu nome; pode responder `502`/`503`/`504`), `x-cosmos-public`,
`x-cosmos-public-key`, e `x-cosmos-scopes` / `x-cosmos-scopes-any` (os scopes que sua
API key precisa ter, todos / um deles, publicados por `@RequirePermissions` /
`@RequireAnyPermission`). Em toda rota que recebe uma API key, a descrição escrita no
seu `@ApiOperation` termina com uma frase gerada a partir desses scopes e de
`x-cosmos-public-key`, então o contrato nunca nomeia um scope que o guard não verifica.

`npm run openapi:generate` se recusa a escrever uma spec em que uma operação não tem
summary ou não tem descrição, uma tag usada por uma operação não tem descrição, algum
texto contém um travessão (em dash; a plataforma de desenvolvedores espelha este
contrato na sua documentação, que não aceita nenhum), uma falha não tem corpo nem exemplo, o `statusCode` de um exemplo não bate
com o status que documenta, ou um `429` aparece em uma rota sem orçamento. Sempre que
adicionar ou alterar uma rota, revise a operação regenerada; veja `CLAUDE.md`.

### Criando intents — duas operações SEP-7, dois endpoints

Conforme a [SEP-7](https://stellar.org/protocol/sep-7), as operações `tx` e `pay`
recebem **parâmetros diferentes** e produzem **respostas diferentes**, então cada uma
tem o seu próprio endpoint, DTO e schema de resposta. O serviço não guarda chaves —
ele apenas monta a requisição para a carteira do cliente (retorna `uri` + `qr`, mais
`xdr` para `tx`). O ativo assume **XLM nativo** por padrão quando `assetCode` é
omitido (ou é `XLM`/`native`); qualquer outro ativo exige `assetIssuer`.

**A rede é determinada pelo tipo da API key** que o gateway encaminha: uma chave
`prod` → public (mainnet), uma chave `dev` → testnet. `STELLAR_NETWORK` é apenas um
fallback para desenvolvimento local sem o gateway. Cada intent armazena a sua própria
rede, e todas as chamadas ao Horizon (montagem, validação, observer) apontam para ela.
Todo intent é armazenado (tabela `payment_intent`) e vinculado ao consumer que chama:
`PENDING → SUBMITTED → SUCCEEDED/FAILED/CANCELLED/EXPIRED`. A única saída de um
status final é `EXPIRED → SUCCEEDED`, mediante um pagamento verificado on-chain.

**O memo é um `MEMO_ID` obrigatório** — ele identifica o pagamento on-chain e torna a
criação **idempotente**: `(consumer, memo)` é único, então recriar com o mesmo memo
**e os mesmos termos** retorna o intent original. O mesmo memo com qualquer termo
diferente — tipo, rede, destino, valor, ativo, `msg`, `callback`, ou `source` no caso
de `tx` — resulta em `409 idempotency_conflict`, e o erro não diz nada sobre o intent
armazenado. Isso importa sob a chave pública compartilhada, em que toda carteira
anônima é o mesmo consumer. Os dois construtores dividem um orçamento de **30 chamadas
por minuto** por consumer e endereço do cliente (`429 rate_limited`): cada um lê a
conta do pagador no Horizon e escreve uma linha, e sob a chave pública compartilhada o
endereço é tudo o que separa uma carteira anônima da seguinte. Se você não passar
`memo`, um uint64 aleatório é gerado.

**O design do checkout.** Os dois construtores aceitam um `checkoutTheme`
opcional, o design com que a página de checkout hospedada
(`https://payments.cosmospay.lat/<id>`) mostra o intent: `classic` (o padrão),
`split`, `ticket` ou `card` (`CHECKOUT_THEMES` em
`src/payment-intents/payment-intents.constants.ts`). Qualquer outro valor resulta
em `400 validation_failed`. `PATCH /v1/payment-intents/{id}` o altera em qualquer
status, inclusive os finais, porque ele não muda nada no pagamento. Toda resposta
informa o design: um intent armazenado sem um — todo intent criado antes de o
campo existir — responde `classic`. Ele não é um dos termos com que uma nova
tentativa é comparada, então uma nova tentativa com outro `checkoutTheme` devolve o
intent armazenado com o design armazenado; para alterá-lo, use `PATCH`.

**`POST /v1/payment-intents/tx`** — o pagador (`source`) é conhecido, então montamos
o `TransactionEnvelope` não assinado e uma URI `web+stellar:tx?xdr=...`.
Para um ativo emitido, o `destination` já precisa confiar nele: o pagador assina
este envelope e o destino não assina nada, então a trustline não pode ir dentro
dele, e a montagem responde `400 trustline_missing` em vez de entregar ao pagador um
pagamento que falharia on-chain.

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

**`POST /v1/payment-intents/pay`** — sem source, então retornamos apenas uma URI
`web+stellar:pay?destination=...` (a carteira escolhe o ativo/caminho de origem).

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

Exemplo de resposta de `tx`:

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

Rede/Horizon/taxa/timeout são configurados pelas variáveis de ambiente `STELLAR_*`
(veja `.env.example`). O padrão é **testnet** por segurança — defina
`STELLAR_NETWORK=public` para mainnet (fundos reais).

### Intenções de pagamento em Solana e Monad

`POST /v1/payment-intents/pay` aceita um `chain` opcional: `stellar` (o padrão),
`solana` ou `monad`. Uma requisição sem ele é exatamente a requisição Stellar acima.
O nível de rede continua sendo o da chave de API — uma chave `prod` chega à Solana
mainnet-beta e à Monad mainnet (chain id 143), uma `dev` à Solana devnet e à Monad
testnet (10143) — e `network` é gravado como `public` / `testnet` em todas as
chains. `POST /v1/payment-intents/tx` continua só Stellar: um `tx` SEP-7 é um
envelope da Stellar.

| | Stellar | Solana | Monad |
| --- | --- | --- | --- |
| Link (`uri`) | SEP-7 `web+stellar:pay` | Solana Pay `solana:<recipient>?…` | EIP-681 `ethereum:<payee>@143?…` |
| Moeda (sem `assetCode`) | XLM | SOL | MON |
| Token (`assetCode` + `assetIssuer`) | conta emissora | mint SPL | contrato ERC-20 |
| Como o pagamento é encontrado | `MEMO_ID` | uma chave `reference` nova por intenção (`chainReference`) | o endereço de depósito próprio da intenção (com relayer); senão, destino + valor exato |
| Observador | pagamentos ao destino | as assinaturas da chave de referência | o saldo do endereço de depósito, MON nativo incluído (com relayer); senão, os logs `Transfer` do token |
| `amount` | opcional | opcional | opcional com relayer, obrigatório sem ele |
| `msg` / `callback` | ambos | `msg` (`message` do Solana Pay) | nenhum |
| `txHash` para `validate` / `PATCH` | 64 hex | assinatura base58 | `0x` + 64 hex |

- **O memo continua sendo a chave de idempotência**, e `chain` é um dos termos que
  uma repetição precisa igualar: o memo `42` na Stellar e o memo `42` na Solana são
  pagamentos diferentes (`409 idempotency_conflict`). Na Solana o memo também é
  gravado on-chain pelo programa SPL Memo.
- **Um token é resolvido contra a chain antes de a intenção ser gravada**: as
  casas decimais de um mint SPL (programa Token ou Token-2022), o `decimals()` de um
  ERC-20. Um endereço que não é um token dá `400 validation_failed`; um valor com
  mais casas decimais do que o token tem, `400 invalid_amount`.
- **Um pagamento na Monad não leva memo.** O EIP-681 não tem campo que uma wallet
  preencha com o id da intenção, então uma intenção na Monad é reconhecida pelo que
  paga: destino, token e valor exato, no bloco de criação ou depois. Dê **valores
  distintos** a intenções simultâneas para um mesmo destino. Um pagamento em **MON
  nativo** não emite log, então o observador não consegue encontrá-lo: liquide-o com
  `POST /v1/payment-intents/{id}/validate` e o hash da transação. Pagamentos ERC-20
  são encontrados pelo observador, `MONAD_LOG_BLOCK_RANGE` blocos por chamada e
  cinco chamadas por intenção por ciclo, retomando de onde parou (`chainCursor`).
- **Endereços de depósito (com `MONAD_RELAYER_PRIVATE_KEY`).** Cada intenção na
  Monad recebe seu próprio endereço, e o link paga para ele em vez do comerciante:
  um endereço `CREATE2` de `contracts/PaymentForwarder.sol` pelo proxy de deploy
  determinístico (`0x4e59…956c`, presente na Monad mainnet e testnet), cujo código
  de inicialização fixa o comerciante, o ativo, o relayer e a taxa dele. O endereço
  é o compromisso — ninguém, este serviço incluído, consegue fazer deploy ali de um
  código que pague a outro —, então o serviço não tem nenhuma chave do dinheiro. O
  encaminhador de depósitos observa o saldo do endereço (MON nativo incluído, sem
  precisar de logs); quando cobre a intenção (qualquer valor acima da taxa, se for
  aberta), o relayer faz o deploy do encaminhador, cujo construtor paga ao relayer
  a taxa e o restante ao comerciante, e a intenção é liquidada com essa transação.
  A taxa é fixada na criação da intenção e mostrada como `networkFee`: para MON, o
  orçamento de gas do encaminhamento ao preço atual mais 25%; para um token, a
  entrada de `MONAD_DEPOSIT_TOKEN_FEES` do operador, ou nada (o relayer absorve o
  gas). Um valor que a taxa consumiria dá `400 invalid_amount`. O que chega depois
  que uma intenção expira ou é cancelada ainda é encaminhado ao comerciante, e o
  pagador pode liquidar antes com `validate` e o próprio hash. Depois que o forwarder é implantado, um saldo posterior só é esvaziado quando vale o gas do relayer: acima da taxa do próprio depósito ou, para um token sem taxa, um pagamento completo do valor da intenção (nunca para um valor aberto); a poeira fica no forwarder, onde `flush` / `flushToken` estão abertos a qualquer um e só pagam o comerciante. A chave do relayer
  guarda só dinheiro para gas: abasteça-a com moderação e crie alertas de saldo. O
  bytecode está commitado (`src/evm/payment-forwarder.artifact.ts`) e um spec
  recompila o código-fonte para compará-lo; todo endereço de depósito depende dele,
  então nunca o altere enquanto endereços antigos ainda puderem receber dinheiro.
- **Um nó RPC é verificado antes de ser confiável**: antes da primeira leitura de
  um nível, o serviço compara o genesis hash do nó (Solana) ou seu `eth_chainId`
  (Monad) com o da chain, e responde `503 misconfigured` quando uma URL de mainnet
  aponta para uma rede de testes. Os RPCs públicos são o padrão e têm limites de
  taxa rígidos: em produção configure `SOLANA_RPC_URL_MAINNET` e
  `MONAD_RPC_URL_MAINNET` com os endpoints de um provedor.
- **Swaps, pools de liquidez e DeFindex continuam só Stellar.**

```jsonc
// POST /v1/payment-intents/pay — USDC na Solana
{ "chain": "solana", "destination": "<base58>", "amount": "25.5",
  "assetCode": "USDC", "assetIssuer": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" }
// response → { chain: "solana", uri: "solana:<base58>?amount=25.5&spl-token=…&reference=…&memo=…", chainReference, qr, … }
```

### Links de pagamento em Arc

`chain: "arc"` é a Arc, a rede EVM da Circle cujo gas é pago em USDC, liquidada de forma nativa como a Monad. Uma chave `prod` chega à Arc mainnet (chain id 5042), uma chave `dev` à Arc Testnet (5042002), e `network` é guardado como `public` / `testnet`. A rota entre redes não chega à Arc (não lista nenhum token da Arc), então um link em Arc é pago só na Arc (`crossChainPayment` é sempre false), e a Arc não tem rota de swaps: `/v1/swaps` e `/v1/cross-chain-swaps` recusam `arc` (`400 validation_failed`). Todo o resto funciona como na Monad: links EIP-681, o observador, `validate` / `PATCH` com um hash `0x` + 64 hex, endereços de depósito com um relayer, taxas do comerciante por meio deles, carteiras de clientes, aliases e login da wallet (EIP-191), `GET /v1/payment-intents/networks` e os links do explorador (`https://explorer.arc.io`, `https://explorer.testnet.arc.io`).

- **O USDC é cobrado pela sua interface ERC-20.** A moeda nativa da Arc é o USDC: 18 decimais como moeda, 6 pelo ERC-20 em `0x3600000000000000000000000000000000000000`, com um único saldo por trás dos dois. Um link em Arc nunca cobra a moeda pura: um ativo omitido, `native` e `USDC` guardam esse contrato como `assetIssuer`, com `asset: "USDC"` e `assetDecimals: 6`, então um valor tem no máximo 6 decimais e o link é `ethereum:0x3600000000000000000000000000000000000000@5042/transfer?address=<payee>&uint256=<amount in 6 decimals>`. `EURC` também é um preset, com o seu próprio contrato em cada nível. Qualquer outro ERC-20 é indicado por `assetIssuer`, e o seu `decimals()` é lido na Arc, como na Monad.
- **Qualquer das duas formas de pagar liquida, e nenhum pagamento conta duas vezes.** A wallet do pagador pode enviar USDC como o ERC-20 ou como uma transferência de valor simples: as duas movem o mesmo saldo. A Arc registra cada movimento de USDC uma vez a partir do seu emissor de sistema (`0xffff…fffe`, EIP-7708) em 18 decimais, e uma transferência ERC-20 também é registrada pelo token, em 6. O verificador e o observador leem só o log do emissor, cortado para 6 decimais (a poeira abaixo de um micro-USDC é descartada, como `balanceOf` a descarta), então o observador também encontra uma transferência de valor e os dois logs de uma transferência nunca são contados ao mesmo tempo. EURC e os outros tokens são lidos do seu próprio log `Transfer`.
- **Links em Arc precisam de endereços de depósito.** Sem `ARC_RELAYER_PRIVATE_KEY` um link em Arc é recusado (`400 network_unsupported`, antes de consultar qualquer nó) e `GET /v1/payment-intents/networks` informa a Arc com `available: false` e o motivo, nos dois níveis. Um link que paga o comerciante diretamente só é reconhecido por destino, ativo e valor exato, então o pagamento de um cliente poderia liquidar outra intenção mais antiga do mesmo valor, e outra conta poderia criar intenções com o endereço e o preço de um comerciante para ficar com os seus pagamentos por ordem de chegada: a Monad mantém esse modo, a Arc nunca o tem. Com a chave, cada link em Arc recebe o seu próprio endereço de depósito (valores abertos e taxas do comerciante incluídos), encaminhado pelos mesmos `contracts/PaymentForwarder.sol` e `PaymentSplitForwarder.sol` da Monad. O proxy de deploy determinístico está implantado na Arc mainnet e testnet, então cada endereço de depósito é o seu próprio deploy `CREATE2`, sem nada para implantar antes.
- **A taxa do relayer é em USDC.** O gas na Arc é pago em USDC, então o `networkFee` de um depósito em USDC é calculado como o do MON nativo: o orçamento de gas do encaminhamento (520k) ao preço de gas atual mais 25%, escrito em 6 decimais (0.01625 USDC a 25 gwei), a menos que `ARC_DEPOSIT_TOKEN_FEES` indique uma taxa para ele. EURC e os outros tokens pagam só uma taxa configurada. O relayer nunca oferece menos que o piso de 20 gwei da Arc (a Arc descarta uma transação assim sem nenhum erro), e nenhuma taxa é cotada abaixo dele, diga o que disser o `eth_gasPrice` do nó.
- **Final ao ser incluída.** Uma transação é final no seu bloco, então uma confirmação liquida; os timestamps dos blocos se repetem com granularidade de um segundo, e o observador ordena pelo número do bloco.
- **Como operar.** Não há nada para implantar. Para ativar os endereços de depósito, gere uma chave nova (nunca a do relayer da Monad nem a da tesouraria do sandbox: o boot recusa as duas), configure `ARC_RELAYER_PRIVATE_KEY` e envie USDC ao seu endereço em cada nível que ele atende: um encaminhamento precisa de cerca de 0.03 USDC disponíveis (o seu limite de gas a 45 gwei) e gasta cerca de 0.012, então 5 USDC cobrem algumas centenas de encaminhamentos. USDC de teste vem de `https://faucet.circle.com`. Crie um alerta sobre o saldo em vez de financiá-lo demais. Sem a chave, os links em Arc são recusados e o catálogo de redes informa a Arc como indisponível. Os RPCs públicos são os padrões (`ARC_RPC_URL_MAINNET`, `ARC_RPC_URL_TESTNET`), e cada um é verificado contra o chain id da Arc antes de ser confiável.

### Links de pagamento: a leitura pública por trás de um checkout hospedado

`GET /v1/payment-links/{id}` responde uma intenção de pagamento, por id, a quem chama
sem API key e sem segredo do gateway (`@Public()`). É o que a página de checkout em
`https://payments.cosmospay.lat/<id>` lê para mostrar o valor, o ativo e a rede, o
endereço para pagar, o link e seu QR, e para consultar o status até o pagamento ser
liquidado. A resposta (`PublicPaymentLinkEntity` no contrato) tem forma própria: não
é o `GET /v1/payment-intents/{id}` do dono com campos removidos, mas é montada campo
a campo (`toPublicPaymentLink`), então uma coluna adicionada depois a
`payment_intent` não é publicada aqui até alguém adicioná-la de propósito.

- **O id é a capacidade.** Qualquer um que tenha um link o lê aqui, seja de qual
  tenant for — é isso que um link de pagamento é. Um id que nunca existiu e uma
  intenção apagada recebem o mesmo `404 not_found` que a leitura do dono dá.
- **Nunca é devolvido:** o consumer dono, o `source` do pagador, o envelope (`xdr`),
  o `reference` e o `callback` do comerciante, o histórico de status, nem o endereço
  do próprio comerciante quando o pagador paga um endereço de depósito. Mas `uri` é
  o link literal, então um link SEP-7 ainda leva um `callback` que o comerciante
  definiu, e um link `tx` o envelope não assinado — exatamente o que a wallet do
  pagador lê do QR. Nunca coloque um segredo numa URL de `callback`.
- **`payTo` é o endereço dentro de `uri`** (`PAY_TO` em
  `src/payment-intents/pay-to.ts`, a mesma regra com que o verificador do Monad
  confere os pagamentos): a conta do comerciante em Stellar e Solana — nunca a
  reference key do Solana Pay — e, em Monad com relayer, o endereço de depósito da
  intenção, que repassa o dinheiro ao comerciante menos `networkFee`.
- **`checkoutTheme` é o design a desenhar** — `classic`, `split`, `ticket` ou
  `card`, como o comerciante definiu ao criar ou com `PATCH` — e nunca é `null`:
  uma intenção que não nomeia nenhum responde `classic`. Uma página que encontrar
  um valor que ainda não conhece deve desenhar `classic` também; novos designs são
  adicionados a esta lista.
- **O status é ao vivo, e `EXPIRED` não é final.** Toda resposta leva
  `Cache-Control: no-store`. Uma intenção não paga depois de `expiresAt` aparece como
  `PENDING` até o observador expirá-la, e um pagamento verificado depois ainda move
  `EXPIRED` para `SUCCEEDED`, então uma página deve continuar consultando um link
  expirado, mais devagar, em vez de parar.
- **60 leituras por minuto por endereço de cliente** (`PAYMENT_LINK_READ_RATE_LIMIT`;
  um cliente IPv6 por /64), e depois `429 rate_limited` com `Retry-After`. Uma página
  que consulta a cada 5 s gasta 12. O endereço é a chave inteira, então a página
  precisa chamar a partir do navegador do pagador: um servidor que faz proxy dessas
  leituras, ou as renderiza no servidor, coloca todos os pagadores no seu único
  bucket.
- **Um id é difícil de adivinhar, não secreto.** Os ids são `cuid()`s do Prisma (v1):
  um timestamp em milissegundos, um contador, uma impressão do host e cerca de 41
  bits de `Math.random()`, que não é um gerador criptográfico. Adivinhar um às cegas
  está fora de alcance com esse orçamento; ainda assim, trate um link como privado do
  pagador e do comerciante, não como uma credencial.
- **Deploy:** sirva `/v1/payment-links/*` pela rota sem chave do APISIX (sem
  `key-auth`), como `/v1/public-key`, ou a página recebe `401`. Este serviço não envia
  cabeçalhos CORS neste path, então o plugin CORS dessa rota precisa permitir `GET` da
  origem do checkout e expor `Retry-After` e `ratelimit-*`; sem isso o navegador
  descarta toda resposta.

### Links de pagamento em todas as redes, pagos a partir de qualquer rede

`POST /v1/payment-intents/pay` aceita em `chain` a lista de redes que os swaps entre redes alcançam (`PAYMENT_NETWORKS`, que é `CROSS_CHAIN_NETWORK_IDS`: 35 redes). Stellar, Solana e Monad mantêm seus links de wallet e seu observer. Em qualquer outra rede o link é o checkout hospedado e o pagador nunca paga o comerciante diretamente: o checkout pergunta com qual rede e ativo ele paga e um endereço de reembolso nessa rede, e `POST /v1/payment-links/{id}/deposits` responde com um endereço de depósito que a rota entre redes cria para esse único pagamento (tabela `payment_deposit`). A rota paga ao comerciante exatamente o valor do link no seu ativo (uma cotação de saída exata), e `PaymentDepositObserverService` liquida o intent com o relatório da rota, com a transação do pagamento como `txHash` e `paidFrom` indicando o que foi enviado. Nenhum indexador de cadeia novo: um depósito é acompanhado como um swap entre redes.

- **Nas redes de testes, o sandbox.** A rota não tem rede de testes, então o link de uma chave `dev` é liquidado no sandbox (seção seguinte) onde ele chega, e recebe `400 network_unsupported` nas demais. O ativo deve ser um que a rota negocia nessa rede (`GET /v1/cross-chain-swaps/assets`): nomeie-o pelo símbolo, ou pelo seu `contract` como `assetIssuer`.
- **Valores abertos.** Um link sem `amount` é aceito em todas as redes: o pagador digita o valor no checkout, a cotação e o depósito o levam (`amount`), e o depósito paga exatamente isso.
- **A taxa do comerciante nessas redes vai como a taxa de aplicação da própria rota** (seu suporte a vários destinatários): `merchantFee.wallet` é uma conta dentro da rota (um id de conta NEAR, ou um endereço EVM, guardado em minúsculas), creditada no ativo que o pagador enviou, em pontos-base inteiros do depósito. O comerciante recebe o valor do link, ou o valor menos a taxa com `paidBy: recipient`. A rota paga um único destinatário na cadeia, então a taxa não é enviada a um endereço da rede do link; a conta da taxa a saca da rota.
- **Links na Stellar, Solana e Monad também podem ser pagos a partir de outra rede** quando estão na mainnet e não têm taxa do comerciante (ali a taxa é dividida na própria cadeia), com ou sem valor (`crossChainPayment` na leitura pública). Um link da Monad sem endereços de depósito não pode: seu observer reconhece um pagamento pelo valor no endereço do comerciante, onde um pagamento da rota também chegaria.
- **A comissão.** Um pagamento a partir de outra rede paga a comissão de swap do plano (`X-Plan-Swap-Fee-Bps`) a `NEAR_INTENTS_FEE_RECIPIENT`, além do valor do link: o comerciante recebe o valor e o depósito do pagador leva as taxas. A taxa é lida quando o link é criado (`crossChainFeeBps`), porque as rotas de depósito não usam chave. Uma taxa sem destino recusa um link nas redes novas (`503 misconfigured`); na Stellar, Solana e Monad o link é criado sem pagamentos a partir de outras redes.
- **Sem chave e limitado.** As rotas de depósito são `@Public()` sob `/v1/payment-links/{id}`, a rota sem chave do gateway que já existe: o id do link é a capacidade. Um depósito paga apenas ao destino do link o seu valor e reembolsa apenas `refundTo`; o mesmo cliente pedindo de novo o mesmo ativo e endereço de reembolso recebe seu depósito aberto. Cada cliente (um endereço IPv4 ou um /48 de IPv6, guardado só como HMAC) pode ter `PAYMENT_DEPOSIT_MAX_OPEN_PER_CLIENT` (2) abertos por link (`409`), então ninguém com o link pode ocupar a vaga de outro pagador; um link aceita `PAYMENT_DEPOSIT_LINK_BUDGET` (20) depósitos novos a cada `PAYMENT_DEPOSIT_LINK_WINDOW_MS` (5 minutos) de todos os clientes, um orçamento que se recarrega e é respondido com `429` e `Retry-After`, nunca uma contagem de depósitos abertos que pudesse barrar pagadores. Um depósito não pago depois do prazo não conta para nada. A vaga é reservada sob o advisory lock do link antes da cotação ao vivo (`payment_deposit_reservation`), então requisições concorrentes não passam a contagem juntas. Orçamentos por endereço de cliente: `payment-links:deposit-assets` (30 por minuto), `payment-links:quote` (30), `payment-links:deposits` (10), `payment-links:deposit-read` (60). O comerciante pode aumentar ambos para um link (`depositLimits` na criação ou com `PATCH`) até `PAYMENT_DEPOSIT_MAX_OPEN_PER_CLIENT_CEILING` (10) por pagador e `PAYMENT_DEPOSIT_LINK_BUDGET_CEILING` (200) por janela, validados aqui.
- **Mínimos.** As rotas têm valores mínimos próprios que mudam com o tempo. `GET /v1/payment-intents/{id}/route-check` cota a seco as origens principais (`PAYMENT_ROUTE_PROBE_ORIGINS`) para o valor do link, para o dashboard avisar quais não podem pagá-lo (nunca bloqueia o link); `deposit-assets` responde a mesma verificação como `routes`, para o checkout desativar essas origens com o motivo. Uma cotação recusada é `400 provider_error` com o motivo, mostrada antes de existir qualquer endereço de depósito.
- **O e-mail do pagador e o comprovante.** O checkout hospedado pede um e-mail antes de oferecer qualquer forma de pagamento e o registra com `POST /v1/payment-links/{id}/payer` como uma sessão de checkout: a primeira chamada responde um `payerToken` aleatório (só o seu SHA-256 é guardado, e ele nunca vai para os logs), que a página guarda e envia nas chamadas seguintes (um e-mail corrigido, `events`, `deposits`). Cada sessão mantém o próprio e-mail e nenhuma pode alterar o de outra, então um segundo visitante nunca bloqueia o pagador. Com o seu token, uma sessão também registra com o que paga em `events` (`address`, a conta da qual a carteira paga; `txHash`, a transação que a carteira devolveu). Quando o pagamento é concluído, `PaymentReceiptsService` envia um comprovante no idioma dessa sessão pelo mailer deste serviço (`MAIL_*`), reivindicado uma única vez entre réplicas e retentado pelo `PaymentReceiptSweeperService` por três dias: para a sessão do depósito num pagamento a partir de outra rede (só ela recebeu aquele endereço de depósito); senão, para a sessão cuja transação registrada coincide com a da liquidação (uma conta sozinha não prova nada, porque os endereços são públicos; uma prova só conta se registrada `PAYMENT_PAYER_PROOF_MARGIN_MS` (30 s) antes do horário da transação na cadeia, nunca se esse horário for desconhecido, e nunca se coincidir em duas sessões); senão, quando exatamente uma sessão informou um e-mail, para ela; senão, para ninguém (`receiptSkippedAt`), e o comerciante lê os e-mails informados com `GET /v1/payment-intents/{id}/payer-emails`. Um relato `sent` não prova nada e não decide nada. O pagador só é vinculado aos clientes do comerciante (`emailProvidedByPayer: true`: não verificado) com uma prova (um depósito ou uma coincidência), nunca mesclado a um cliente que o comerciante criou. Um link de wallet escaneado fora do checkout não leva e-mail, então nenhum comprovante pode segui-lo.
- **Um endereço que ninguém verificou, então o comprovante tem limites.** O comprovante leva só o que este serviço gera (valor, ativo, rede, data, o id do pagamento e a transação, e links para a página do pagamento no checkout e para a transação no explorador), nunca a mensagem do link nem outro texto do comerciante. Um endereço recebe no máximo `PAYMENT_RECEIPT_MAX_PER_RECIPIENT` (10) comprovantes por dia de todos os comerciantes juntos, e um comerciante envia no máximo `PAYMENT_RECEIPT_MAX_PER_MERCHANT` (1000): um comprovante acima de qualquer um dos dois espera a janela. Risco residual: um pagador cuja carteira não informa a transação (um link de wallet escaneado em outro dispositivo, por exemplo), num link em que várias sessões informaram um e-mail, não recebe comprovante automático; o comerciante vê os e-mails informados.

A Arc também é uma rede de pagamento, liquidada de forma nativa (veja a seção da Arc acima): `PAYMENT_NETWORKS` são todas as redes nativas e depois as outras redes a que a rota chega, 36 no total. A rota não chega à Arc, então um link em Arc nunca é pago a partir de outra rede.

### Sandbox: links de pagamento nas redes de testes

A rota entre redes não tem rede de testes, então o link de uma chave `dev` numa rede paga por endereços de depósito é liquidado no sandbox próprio deste serviço (`src/sandbox-settlement/`), atrás das mesmas rotas, status de depósito e webhooks `PAYMENT_INTENT_*`. `GET /v1/payment-intents/networks` responde, por rede e para a chave de quem chama, se um link pode ser criado ali, em qual ativo e, se não, por quê.

- **Como um pagamento acontece.** Cada endereço de depósito é derivado para aquele único pagamento a partir de `SANDBOX_DEPOSIT_SEED`, e seu caminho é guardado como `correlationId` do depósito (a chave nunca é guardada): BIP-32 no caminho endurecido `m/44'/60'/7007'/a'/b'` nas redes EVM, SLIP-0010 ed25519 em `m/44'/<coin>'/7007'/a'/b'` na NEAR (coin 397, uma conta implícita), na Sui (784) e na Aptos (637). No XRP Ledger o pagador paga à própria tesouraria com uma tag de destino criada para aquele pagamento, o `depositMemo` do depósito, que o pagador precisa anexar: uma conta por pagamento precisaria de uma reserva e de uma trustline antes que alguém pudesse pagar a ela. `SandboxDepositObserverService` lê o que chegou na rede de testes de origem (o saldo da stablecoin de teste do endereço; no XRP Ledger, os pagamentos validados que levam a tag, pelo valor entregue); quando o valor chega, a tesouraria paga ao comerciante o valor do link na rede de testes do link, e o depósito passa a `SUCCEEDED` com esse pagamento como `txHash` do intent. Um depósito que chega depois do prazo é reembolsado pela tesouraria para `refundTo` na rede de origem. Cada pagamento e reembolso é assinado e gravado em `sandbox_payout` (um por depósito e tipo) antes de ser transmitido, e depois retransmitido com os mesmos bytes até ser definitivo, nunca assinado uma segunda vez, então nem uma queda nem uma segunda réplica pagam duas vezes. Uma transferência que já não pode ser executada (passado seu `LastLedgerSequence` do XRP Ledger, seu hash de bloco da NEAR ou sua expiração da Aptos, ou cujas entradas da Sui já foram gastas) encerra o depósito como `FAILED`.
- **Um para um, sem comissão.** Só a stablecoin de teste da rede é aceita e paga: o USDC de teste oficial onde existe, e `cUSD` (`contracts/SandboxUsd.sol`, 6 casas decimais, implantado a partir deste repo) onde não existe. Uma cotação é um para um, sem comissão nem slippage; nenhum preço de mainnet é usado. Um link do sandbox registra `crossChainFeeBps` 0. Valores abertos funcionam como na mainnet; um link com taxa do comerciante ainda não é liquidado no sandbox (`400 merchant_fee_unsupported`).
- **Onde liquida.** USDC de teste em Sepolia, Base Sepolia, Arbitrum Sepolia, OP Sepolia, Polygon Amoy, Avalanche Fuji, Plasma Testnet, X Layer Testnet, XRP Ledger Testnet, NEAR Testnet, Sui Testnet e Aptos Testnet, e na Monad Testnet como rede de onde pagar (um link na Monad é pago de forma nativa). cUSD em BNB Smart Chain Testnet, Gnosis Chiado, Berachain Bepolia e Robinhood Chain Testnet, assim que `SANDBOX_CUSD_ADDRESSES` nomeia sua implantação. Cada USDC de teste respondeu on-chain seu símbolo e suas 6 casas decimais. Cada nó é conferido antes de ser considerado confiável, então nenhum cliente do sandbox consegue chegar a uma mainnet: o chain id EVM (também conferido com a chainlist), o `network_id` 1 do XRP Ledger, o `chain_id` `testnet` da NEAR, o identificador de cadeia da testnet da Sui, o `chain_id` 2 da Aptos. A rede de testes da Scroll foi desligada, então um link na Scroll não é liquidado. Abstract (EraVM), HyperCore, Starknet (seu USDC de teste existe, mas pagar a partir da tesouraria exige uma conta Starknet implantada e assinaturas na curva Stark) e as demais redes ainda não são liquidadas; a rota de redes dá o motivo.
- **Operação.** A tesouraria faz cada pagamento e reembolso, então precisa do gás e da stablecoin de teste de cada rede; uma tesouraria sem fundos só faz os depósitos esperarem (uma transferência que ela ainda não pode pagar não é assinada). Nas redes EVM ela é o endereço de `SANDBOX_TREASURY_PRIVATE_KEY`; no XRP Ledger, na NEAR, na Sui e na Aptos é uma chave própria por rede, derivada dessa (HKDF-SHA256 rotulado com a rede), então nenhuma outra variável é necessária. `npm run sandbox:keys -- --out <file>` cria a semente, a tesouraria e uma chave de implantação do cUSD num arquivo fora do repo, `npm run sandbox:status -- --secrets-file <file>` imprime o endereço e os saldos da tesouraria em cada rede, e `npm run sandbox:deploy-cusd -- --network bsc --secrets-file <file>` implanta o cUSD e imprime a entrada de `SANDBOX_CUSD_ADDRESSES`. Sem configuração, o sandbox fica desligado e toda rede paga por endereços de depósito responde `available: false` a uma chave `dev`.
- **Por rede.** O XRP Ledger e a NEAR precisam de uma preparação única assim que a tesouraria tiver a moeda de gás deles: `npm run sandbox:prepare -- --secrets-file <file>` adiciona a trustline do USDC de teste no XRP Ledger (até lá, o pagamento de um pagador para a tesouraria falha na própria carteira dele, e ele fica com seus fundos) e registra a tesouraria no USDC de teste na NEAR. No XRP Ledger um pagamento espera até que a conta do comerciante tenha uma trustline do USDC de teste (só essa conta pode adicioná-la) e aceite pagamentos sem autorização de depósito. Na NEAR uma conta precisa estar registrada no token antes de poder mantê-lo: a tesouraria registra cada conta de depósito enquanto espera o pagador, e cada pagamento e reembolso registra seu destinatário na mesma transação. Na Sui a tesouraria só gasta objetos coin: SUI ou USDC de teste creditado ao saldo do endereço dela não é gasto, e `sandbox:status` o mostra à parte. A Sui é lida pelo seu serviço GraphQL, já que seus nós públicos não respondem mais a JSON-RPC. Os depósitos dos pagadores ficam nos seus endereços de depósito, e no XRP Ledger na tesouraria (ainda sem varredura).

### Checkout sessions: uma compra, todas as formas de pagá-la

`POST /v1/checkout/sessions` é um checkout hospedado: o comerciante diz o que recebe (`amount` de um ativo em `chain`, no seu próprio `destination`), para onde o comprador vai depois (`successUrl`, `cancelUrl`) e a sua própria `reference`, e envia o comprador para `url`. Seja como for que o comprador pague, a sessão termina `completed` (`CHECKOUT_SESSION_COMPLETED`) ou `expired` (`CHECKOUT_SESSION_EXPIRED`), com um webhook durável cada uma.

- **Métodos.** Esta versão oferece `crypto`: o payment intent da sessão, pago de qualquer wallet na sua rede ou de outra rede por um endereço de depósito. Os métodos fiat chegam em versões posteriores e aparecem em `methods` sem mudanças do lado do comerciante.
- **Um intent por sessão.** O intent é criado com a chave do comerciante sob um memo derivado do id da sessão, a chave de idempotência do intent, então uma nova tentativa nunca cria outro. A sessão nunca dura mais que ele: `expiresAt` é o vencimento do intent, a menos que `expiresInMinutes` peça menos.
- **Conclusão.** Com o `PAYMENT_INTENT_SUCCEEDED` do intent, com qualquer leitura e com uma varredura que roda no ritmo do observador (`OBSERVER_ENABLED`) e também vence as sessões passadas de `expiresAt`. Um pagamento que chega depois conclui uma sessão `expired`: o dinheiro chegou ao comerciante. `POST /v1/checkout/sessions/{id}/expire` primeiro cancela o intent, então um pedido cancelado não pode ser pago.
- **A página.** `GET /v1/payment-links/checkout-sessions/{id}` é a visão do comprador, lida sem chave sob a rota sem chave `/v1/payment-links/`: o uuid da sessão é a capacidade, e ela não traz `reference`, wallet nem conta.
- A mesma `Idempotency-Key` com os mesmos termos responde a mesma sessão; com outros termos, `409 idempotency_conflict`. A chave pública compartilhada é recusada.

### Login da wallet em Solana e Monad

`POST /v1/wallet/auth/finish` e `PUT /v1/wallet/backup` aceitam um `chain` opcional e
a conta como `address`; `stellarAddress` continua aceito para a Stellar, e continua
sendo devolvido ao lado de `chain` e `address`. O desafio que uma conta Solana ou
Monad assina tem uma linha `chain: <chain>` depois da primeira — uma mesma chave
ed25519 é endereço Stellar e Solana, e a linha impede que uma assinatura para uma
abra a outra — enquanto os desafios da Stellar não mudam um byte. A Solana assina os
bytes UTF-8 com ed25519 (`signMessage`; base64 ou base58); a Monad com
`personal_sign` do EIP-191 (hex com 0x; assinaturas high-s são recusadas). Um
endereço Monad é gravado em sua grafia EIP-55. A configuração de recuperação
(`POST /v1/wallet/recovery/setup`) continua só Stellar. As chaves da
conta são emitidas do mesmo jeito em todas as chains (veja
[Nenhuma requisição depende da plataforma de desenvolvedores](#nenhuma-requisição-depende-da-plataforma-de-desenvolvedores)).

As contas da Arc fazem login como as da Monad: uma linha `chain: arc`, EIP-191 `personal_sign` e a grafia EIP-55.

Num wallet app `isolated`, a conta, os seus backups e os seus endereços podem estar em qualquer rede em que os links de pagamento são liquidados, menos Aleo, cujas assinaturas não têm um verificador que este serviço possa distribuir (`WALLET_CHAINS`, 35 redes). Cada uma assina o desafio como as suas próprias carteiras assinam uma mensagem (`src/chains/wallet-message-signature.ts`): as demais redes EVM como a Monad; Fogo como a Solana; Bitcoin, Litecoin, Dogecoin, Bitcoin Cash, Dash e Zcash com uma mensagem assinada BIP-137 (base64, com a linha mágica própria de cada moeda; endereços legacy, P2SH-SegWit e SegWit nativos, nunca Taproot); Tron com TIP-191 (`signMessageV2`, 0x-hex); Sui com uma personal message (a sua assinatura serializada, base64); as contas implícitas da NEAR com ed25519 sobre os bytes. Na XRP Ledger, Aptos, Movement, Cardano, TON e Starknet o endereço é um hash da chave, então a assinatura leva a chave como `<public key hex>:<signature hex>`, e o endereço tem de ser o que essa chave gera: na TON a sua carteira v5r1 ou v4r2 com o id padrão, na Starknet a sua conta em qualquer uma das duas classes de conta habituais, implantada ou não. A Cosmos Pay Wallet, e os apps `shared` cujos usuários fazem login por ela, continuam na Stellar, Solana, Monad e Arc: outra chain sem `X-Cosmos-App` recebe `400 validation_failed`.

### Os endereços de uma carteira em cada chain

A carteira deriva um endereço na Stellar, Solana, Monad e Arc a partir de uma única
seed, mas faz login com um deles e paga direto do dispositivo, então este serviço só
conheceria esse endereço de login. `PUT /v1/wallet/addresses` guarda os outros junto à
conta (`wallet_account_address`, uma linha por conta e chain), para que a atividade
on-chain pública de cada carteira (volume, carteiras ativas) possa ser contada depois.

- **Cada endereço prova a si mesmo.** A conta assina o desafio, como no backup
  (incluído o signatário atual de uma conta Stellar recuperada), e cada endereço
  listado assina os mesmos bytes com a própria chave: `Cosmos Pay Wallet addresses`,
  depois `app:` num app de carteira, `chain:` para uma conta que não está na Stellar,
  `account:`, `addresses:` (o SHA-256 em hex das linhas `{chain}:{address}`, ordenadas
  e unidas por `\n`) e `at:`. Uma única assinatura que não verifica recusa a
  lista inteira (`400 wallet_signature_invalid`), e `signedAt` tem a janela de dez
  minutos do login.
- **Um endereço por chain.** No máximo 8 entradas e uma por chain; uma entrada na
  chain da própria conta tem de ser a própria conta (`400 validation_failed`). Cada
  chain listada é criada ou atualizada, então uma seed reimportada a sobrescreve, e
  uma chain que a lista omite mantém o seu endereço. Os endereços da Monad e da Arc
  são guardados na grafia EIP-55.
- **Só para uma conta que existe.** A lista vai para cada conta do realm (o da Cosmos
  Pay Wallet, ou o do app de carteira nomeado por `X-Cosmos-App`) cujo endereço de
  login é `account`; sem nenhuma, é `404 wallet_account_mismatch`, respondido só
  depois de verificar cada assinatura. O orçamento é `wallet-addresses` (20 a cada dez
  minutos por endereço de cliente), e apagar um app de carteira apaga as linhas das
  suas contas.

### Recuperação fácil: mover uma carteira entre dois dispositivos

`/v1/wallet/easy-recovery` move uma carteira do dispositivo que a guarda (o
antigo) para outro (o novo), por uma caixa de correio que vive cinco minutos e que
este serviço não consegue abrir:

1. O dispositivo novo gera um par de chaves X25519, abre uma sessão com
   `POST /v1/wallet/easy-recovery/sessions` (`receiverKey`: a chave pública, em
   base64url) e mostra um QR com o `id` da sessão e essa chave, nada mais.
2. O dispositivo antigo o escaneia, a pessoa confirma e desbloqueia, e a carteira
   sela o seu segredo para essa chave (ECIES, no dispositivo), escolhe um código
   aleatório de cinco dígitos, envia os dois com `POST …/sessions/{id}/offer` e
   mostra o código.
3. A pessoa digita o código no dispositivo novo, que chama
   `POST …/sessions/{id}/claim`, recebe o segredo selado e o abre localmente.
   Os dois dispositivos consultam `GET …/sessions/{id}` (`open` → `offered` → `claimed`).

| Resposta | Quando |
| ------ | ---- |
| `201` `{ id, expiresAt }` | A sessão fica aberta, por cinco minutos |
| `200` `{ status, expiresAt }` | Uma consulta. Nunca a chave, o segredo selado ou o código |
| `200` `{ status: "offered" }` | A primeira oferta |
| `200` `{ ciphertext }` | O código certo, uma única vez |
| `404 easy_recovery_not_found` | Desconhecida, expirada, queimada ou (num claim) já resgatada |
| `409 easy_recovery_already_offered` | Uma segunda oferta: a primeira vence |
| `409 easy_recovery_not_offered` | Um claim antes da oferta: consulte até `offered` primeiro |
| `422 easy_recovery_code_invalid` | Um código errado; `details.attemptsLeft` diz quantas tentativas restam |
| `410 easy_recovery_burned` | O quinto código errado: a sessão e o segredo selado são apagados |

Por que a API key pública compartilhada pode chamá-la:

- **Este serviço não consegue abrir o que guarda.** Ele nunca tem a chave privada
  receptora, e recusa um `receiverKey` que seja um ponto X25519 de ordem baixa,
  cujo segredo compartilhado qualquer um poderia calcular. O dispositivo antigo
  também deve recusá-lo.
- **O código é o que barra uma página de phishing.** Uma página que mostra o seu
  próprio QR tem a chave receptora, então poderia ler o segredo selado; ainda
  precisa do código que aparece na tela da vítima. Cinco códigos errados apagam a
  sessão. Cada código errado é contado por um update condicional no Postgres e o
  certo só é aceito abaixo do limite, então palpites enviados em paralelo não
  ganham mais de cinco tentativas. Só o SHA-256 de `{id}:{code}` é gravado, e o
  claim o apaga junto com o segredo.
- **Uma oferta, cinco minutos.** A primeira oferta vence, e toda rota responde 404
  depois de `expiresAt`. Um sweeper apaga as linhas expiradas no ritmo de
  `WALLET_AUTH_SWEEP_*`; uma sessão resgatada é mantida até lá só para que a
  consulta do dispositivo antigo leia `claimed`.
- **O id da sessão é um identificador, não um record token.** São 128 bits
  aleatórios, nunca é listado, e a sua leitura responde só o status. Ele aparece
  nos caminhos dos logs de requisição; tê-lo dá cinco palpites do código, nunca o
  segredo. Tudo fica no Postgres, então toda réplica conta sobre a mesma linha.

Os limites por rota (por endereço de cliente) estão em
`src/easy-recovery/easy-recovery.constants.ts`.

### Apps de carteira: login para os seus próprios usuários

Um app de carteira é um produto próprio de uma organização que faz o login dos seus
usuários com o login da carteira: Google, GitHub, X ou Discord por meio
das sources do Authentik da própria Cosmos Pay (Google e GitHub com o
cliente OAuth próprio do app quando ele traz um), ou um código por e-mail,
terminando numa carteira não custodial que só o dispositivo do usuário
guarda, com a mesma seed, os mesmos backups e os mesmos desafios da Cosmos Pay
Wallet. A organização registra o app em `/v1/wallet-apps` (`wallet-apps:read` /
`wallet-apps:write`, delimitado pelo `X-Consumer-Org` da chave; uma chave sem
organização recebe `403 wallet_app_organization_required`, e uma organização tem no
máximo 20 apps). As páginas do app chamam as mesmas rotas `/v1/wallet/auth/*` com a
API key pública compartilhada e `X-Cosmos-App: {appId}`.

- **Dois modos, fixados na criação.** `isolated`: o app é um realm próprio, então
  uma pessoa tem uma conta, uma carteira e um conjunto de backups por app, e o mesmo
  e-mail em dois apps são dois desconhecidos. `shared`: a pessoa faz login com a sua
  própria Cosmos Pay Wallet. Por enquanto só os apps `isolated` fazem login: um app
  `shared` aprovado recebe `400 wallet_app_unavailable` nas rotas de login até que a
  parte da carteira seja lançada.
- **Um app `shared` precisa primeiro da aprovação da Cosmos Pay.** Ele alcança as
  carteiras próprias das pessoas, então nem toda organização ganha um: a criação
  leva `reviewRequest` (o que o app é e por que precisa da carteira própria da
  pessoa, de 20 a 1000 caracteres) e o app começa com `review.status: pending`. Um
  operador o aprova, ou o rejeita com uma nota que o desenvolvedor lê, pelo console
  da plataforma (`POST /v1/admin/wallet-apps/{id}/approve` e `/reject`, auditados, e
  recusados quando o app mudou desde que o revisor o leu). Até lá as rotas de login
  respondem `403 wallet_app_not_approved`. Um app rejeitado pede de novo com
  `POST /v1/wallet-apps/{id}/review`, e um app aprovado cujo nome, logo ou origens
  mudam volta a ficar pendente: o que foi aprovado é o que as pessoas veem. Um app
  `isolated` não tem revisão.
- **Só a partir das páginas do app.** Toda rota que recebe `X-Cosmos-App` compara o
  `Origin` do navegador com os `allowedOrigins` do app, de forma exata (https, ou
  http em localhost), e responde `403 wallet_app_origin_not_allowed` a qualquer
  outra página. Os `returnUrls` do app substituem `WALLET_AUTH_RETURN_URLS` nos
  callbacks OAuth dele. `status: disabled` interrompe todo login e toda renovação do
  token e mantém os usuários. `DELETE` remove o app de vez, numa só transação com o
  seu realm: as contas de um app `isolated`, os seus backups e qualquer login aberto
  (as carteiras ficam nos dispositivos dos usuários); os usuários de um app `shared`
  mantêm a sua Cosmos Pay Wallet.
- **Os métodos são os do app e os do deploy.** Com `X-Cosmos-App`,
  `GET /v1/wallet/auth/providers` lista o que o app habilitou (`methods`) e pode
  oferecer, e `oauth/authorize` e `email/start` recusam qualquer outra coisa. A
  página de login do próprio Authentik nunca é oferecida a um app, porque ela lista
  todas as portas que o operador tem, e nenhum app é enviado a um provedor OAuth
  direto: todo método OAuth passa por uma source do Authentik. `x` e `discord` são
  as sources do deploy (`WALLET_AUTH_OIDC_SOURCES`). O e-mail com o código nomeia o
  app e diz que a Cosmos Pay fornece o login. Ele mostra o logo do app ao lado do
  nome só quando o domínio do logo prova que é do app: ele serve
  `/.well-known/cosmos-pay.json` como `{ "walletApps": ["app_…"] }` com o id do app,
  lido cada vez que o app é salvo com um logo (`logoInEmail` diz se passou). Ninguém
  revisa um app isolado, e pôr um domínio em `allowedOrigins` não prova nada, então
  qualquer outro logo fica só na plataforma de desenvolvedores. As páginas do
  provedor mostram o app do mesmo jeito: o tema do Authentik do operador o lê pelo
  `state` da URL do fluxo (`GET /v1/wallet/auth/oauth/session/{state}/app`: o nome,
  e o logo só nesses termos) e o põe ao lado da Cosmos.
- **Google e GitHub são o login da Cosmos Pay, a menos que o app traga o
  seu próprio cliente.** Um app sem nada configurado faz o login dos seus
  usuários pelas sources de Google e GitHub do deploy, como com X e Discord,
  então funciona desde o momento em que é criado (ainda assim no seu próprio
  realm: as suas contas, carteiras e tokens de identidade são só dele).
  `PUT /v1/wallet-apps/{id}/oauth/{method}` (`google` ou `github`) recebe o
  `clientId` e o `clientSecret` do desenvolvedor e cria, pela API do Authentik, uma
  source só para esse app com o seu flow `wallet-source-wa-<app>-<method>`; essa
  source encontra apenas os usuários que ela mesma inscreveu, nunca uma conta que por
  acaso tenha o mesmo e-mail. O segredo vai para o Authentik e nunca é armazenado nem
  respondido aqui. O flow primeiro encerra a sessão do Authentik no navegador (o stage `cosmos-wallet-source-logout`, compartilhado por todos os flows de sources da wallet): o Authentik vincula a conta que uma source devolve a quem estiver com a sessão aberta no navegador, então sem ele uma pessoa com sessão em outro serviço da Cosmos Pay entregaria essa identidade ao app. `GET /v1/wallet-apps/{id}` responde o `clientId` de cada método e
  o `redirectUri` a registrar no console do provedor (conhecido antes de o cliente
  ser salvo), e `DELETE /v1/wallet-apps/{id}/oauth/{method}` remove a source.
  Enquanto há um cliente salvo, o método usa esse cliente; sem um, usa a source do
  deploy com esse nome, oferecida só onde `WALLET_AUTH_OIDC_SOURCES` a lista. Para
  salvar, é preciso `WALLET_AUTH_AUTHENTIK_API_TOKEN`; sem essa variável a rota
  responde `503 misconfigured`, e um erro do Authentik é `502 provider_unavailable`
  (salvar de novo conserta um salvamento pela metade). Apagar o app remove primeiro
  as suas sources, e mantém o app quando o Authentik não pode ser alcançado.
- **Cada app escolhe as chains em que os seus usuários têm carteiras.** `chains`
  (`stellar`, `solana`, `monad`, `arc`, pelo menos uma; Stellar quando a criação não
  indica nenhuma; qualquer chain de carteira num app `isolated`, só estas quatro num `shared`, cujos usuários têm as carteiras na Cosmos Pay Wallet) é definido na criação e pode mudar depois.
  `GET /v1/wallet/auth/providers` com `X-Cosmos-App` responde essa lista, então a
  página do app cria essas carteiras e vincula cada uma com `finish`. Uma carteira
  nova em qualquer outra chain recebe `400 wallet_app_chain_not_allowed`; uma
  carteira que a conta já tem nunca é recusada, então remover uma chain não deixa
  ninguém sem acesso. O token de identidade e a lista de usuários nomeiam só as
  carteiras nas chains do app: as outras ficam na conta, com os seus backups, e
  voltam se a chain voltar.
- **A linha do app.** Num app, todo desafio que o dispositivo assina (`finish`,
  `PUT /v1/wallet/backup`, `PUT /v1/wallet/addresses`) leva `app: {appId}` logo depois da primeira linha e antes
  de `chain:`, então uma assinatura para um app não abre outro app nem a Cosmos Pay
  Wallet, cujos desafios não mudam um byte. Um token de sessão carrega o seu realm,
  e `finish` recusa um iniciado em outro lugar (`401 wallet_session_invalid`).
- **O que o backend do app recebe.** `finish` num app não emite chaves do gateway:
  responde `userId` e `identityToken`, um JWT EdDSA (Ed25519) com
  `iss` = `WALLET_AUTH_PUBLIC_BASE_URL`, `aud` = o id do app, `sub` = o id do
  usuário nesse app (um diferente em cada app), `email`, `email_verified`, `name`,
  `picture`, `auth_method` e `wallets`, válido por uma hora. O backend o verifica
  contra o conjunto de chaves próprio do app, `GET /v1/wallet-apps/jwks/{appId}`
  (sem chave, cacheável por dez minutos, respondido como o `jwksUrl` do app), com
  qualquer biblioteca JOSE. O dispositivo o renova com `POST /v1/wallet/auth/token`,
  assinando `Cosmos Pay Wallet session` / `app:` / `account:` / `at:` com a chave da
  carteira; um endereço sem conta no app recebe `404 wallet_account_mismatch`,
  respondido só depois de a assinatura ser verificada.
- **Cada app assina com chaves próprias.** Cada app recebe uma chave Ed25519
  aleatória ao ser criado, nunca derivada de um segredo do deploy e nunca
  compartilhada com outro app, então uma chave que vaza assina só para um app e
  rotacioná-la não toca em nenhum outro. A sua seed fica selada em repouso sob
  `WALLET_BACKUP_ENCRYPTION_KEY` (vinculada ao app e ao id da chave); o `kid` é o
  thumbprint RFC 7638 da chave. `GET /v1/wallet-apps/{id}/keys` lista as chaves do
  app, e `POST /v1/wallet-apps/{id}/keys/rotate` cria uma nova: a anterior continua
  no conjunto de chaves durante a validade do token mais o cache (70 minutos), então
  ninguém é desconectado, a menos que `revokePrevious: true` a retire na hora e todo
  token que ela assinou deixe de ser verificado. Sem `WALLET_BACKUP_ENCRYPTION_KEY`,
  o `finish`, a renovação do token e o conjunto de chaves de um app respondem
  `503 misconfigured`.
- **Usuários.** `GET /v1/wallet-apps/{id}/users` pagina os usuários do app, os
  vistos mais recentemente primeiro, com e-mail, nome, método de login e endereços
  de carteira, e `GET /v1/wallet-apps/{id}` os conta (todos, e os dos últimos 30
  dias).
- **Fora dos apps:** a configuração de recuperação patrocinada
  (`POST /v1/wallet/recovery/setup` responde `409 wallet_recovery_setup_refused` à
  sessão de um app).
- **Gateway.** As páginas do app chamam a partir das suas próprias origens, que a
  lista de CORS da rota com chave não inclui: sirva `/v1/wallet/*` com uma política
  de CORS que admita qualquer origem sem credenciais e permita os headers
  `X-Cosmos-App` e `X-Wallet-Session` (este serviço confere a origem com a lista do
  app), e adicione uma rota de prefixo sem chave para `GET /v1/wallet-apps/jwks/*`.

## A API key pública compartilhada

A carteira open source distribui uma API key que todo mundo compartilha, para que
qualquer pessoa possa fazer swap, adicionar liquidez ou criar um link de pagamento
sem se cadastrar. Essas chamadas pagam a comissão do plano `community` (65 bps, a
taxa mais alta, a mesma do Starter); um plano pago dá acesso a uma menor. O gateway injeta a taxa
exatamente como faz para uma chave privada (veja `resolvePlanCommissionBps`).

A diferença está no isolamento entre tenants. Todo chamador anônimo chega como o
mesmo consumer do APISIX, e os endpoints de leitura filtram as linhas por consumer:

```ts
// swaps.service.ts
where: { id, consumer: { apisixUsername: consumer.username } }
```

Então `GET /v1/swaps` sob a chave pública retornaria o histórico de swaps de todos
os usuários anônimos. Escopos não impedem isso, porque todos têm a mesma chave — e
`POST /v1/swaps/quote` exige `swaps:read`, o mesmo escopo que lista o histórico.

**O `PublicKeyGuard` é uma allowlist.** O consumer público é recusado em toda rota
que não traga `@AllowPublicKey()`, então rotas novas ficam fechadas para ele por
padrão.

Acessível com a chave pública hoje:

| Rota | Por que é seguro |
| --- | --- |
| `POST /v1/swaps/quote` | Precifica um caminho a partir do Horizon; uma função pura da requisição |
| `POST /v1/swaps` | Monta um envelope não assinado que quem chama assina |
| `POST /v1/swaps/:id/submit` | Transmite um envelope assinado por quem chama: nada sobre o swap, nem mesmo seu status, é respondido até que o corpo seja o envelope daquele swap trazendo uma assinatura (um `txHash` da Monad: até que a transação que ele nomeia, lida da rede, seja a chamada daquele swap enviada pelo seu source); um `X-Record-Token` errado é recusado, e um ausente ainda é aceito por enquanto (veja abaixo); com limite de taxa |
| `GET /v1/cross-chain-swaps/assets` \| `POST /v1/cross-chain-swaps/quote` | A lista de tokens da NEAR Intents e uma cotação a seco; funções puras da requisição |
| `POST /v1/cross-chain-swaps` | Um endereço de depósito para os fundos de quem chama; um `Idempotency-Key` repetido só é respondido se a requisição coincidir |
| `POST /v1/cross-chain-swaps/:id/deposit` | Aponta à NEAR Intents uma transação que ela mesma verifica on-chain; um `X-Record-Token` errado é recusado, e um ausente ainda é aceito por enquanto (veja abaixo); com limite de taxa |
| `GET /v1/swaps/:id` \| `GET /v1/cross-chain-swaps/:id` | Um swap pelo seu id E pelo seu token de registro (`X-Record-Token`, veja abaixo), para que um swap feito sem conta possa acompanhar o próprio status; continua vinculado ao consumer |
| `GET /v1/usdt0/routes` \| `POST /v1/usdt0/quote` | O catálogo de rotas e uma cotação simulada; funções puras da requisição |
| `POST /v1/usdt0/transfers` | Monta uma transação não assinada que quem chama assina; um `Idempotency-Key` repetido só é respondido se a requisição coincidir |
| `POST /v1/usdt0/transfers/:id/submit` | Transmite uma transação assinada por quem chama, depois de verificar que ela é a daquela transferência e traz uma assinatura; exige o `X-Record-Token` da transferência; com limite de taxa |
| `GET /v1/usdt0/transfers/:id` | Uma transferência pelo seu id e pelo seu token de registro, como para um swap |
| `GET /v1/cctp/routes` \| `POST /v1/cctp/quote` | O catálogo de rotas e uma cotação da tabela de taxas da Circle; funções puras da requisição |
| `POST /v1/cctp/transfers` \| `POST /v1/cctp/transfers/submit` | Monta uma transação não assinada que quem chama assina; o envio retransmite só uma transação montada para o mesmo consumidor (seu `submitToken`); com limite de taxa |
| `GET /v1/cctp/transfers/{hash}` | Dados públicos do ledger e da atestação, lidos pelo hash da transação |
| `POST /v1/liquidity-pools/deposit` \| `withdraw` | Montam envelopes não assinados |
| `POST /v1/liquidity-pools/operations/:id/submit` | Transmite um envelope assinado por quem chama, sob as mesmas verificações do submit de swaps; com limite de taxa |
| `GET /v1/liquidity-pools` \| `/:poolId` \| `/positions` | Dados públicos on-chain lidos do Horizon |
| `POST /v1/payment-intents/tx` \| `pay` | Montam um intent SEP-7 a partir da requisição |
| `POST /v1/activity/events` | Ingestão de telemetria — veja abaixo |
| `GET /v1/assets` | O catálogo público de ativos |
| `GET /v1/aliases/resolve/:name` \| `availability/:name` \| `by-address/:address` | Um pagador resolvendo um handle é justamente o chamador anônimo para o qual esta chave existe; a resposta é uma função pura da requisição e nunca inclui a caixa de e-mail do dono |

Recusadas: `GET /v1/swaps`, `GET /v1/cross-chain-swaps`, `GET /v1/usdt0/transfers`,
`GET /v1/liquidity-pools/operations{,/:id}`, `GET /v1/activity/events`,
`GET /v1/activity/summary`, toda leitura de payment intent, toda rota do dono de um
alias (reivindicar, listar, adicionar ou remover um endereço, liberar, recuperar) e
tudo sob `/v1/kyc`, `/v1/onramp`, `/v1/offramp`, `/v1/defindex` e `/v1/webhooks`. Uma carteira sem
conta lê o seu histórico no Horizon, e acompanha um swap ou uma transferência pelo id
e pelo token de registro que recebeu.

**Tokens de registro.** Esta chave é um único consumer para todo visitante anônimo e
qualquer um pode obtê-la, então o id de um registro não é segredo, e vincular ao
consumer não deixa um visitante fora do swap de outro. Por isso, um create com esta
chave (`POST /v1/swaps`, `POST /v1/cross-chain-swaps`, `POST /v1/usdt0/transfers`)
responde `publicToken`: `base64url(HMAC-SHA256(key, "<kind>:<id>"))`, um tipo por
tabela, sob uma chave derivada com HKDF de `APISIX_GATEWAY_SECRET` (rótulo
`public-record-token v1`). As rotas desse registro o recebem no header
`X-Record-Token`, comparado em tempo constante, e um token errado responde o mesmo
`404` de um registro que não existe, antes de a tabela ser lida:

| Rota, com a chave pública | Um token ausente |
| --- | --- |
| `GET /v1/swaps/{id}`, `GET /v1/cross-chain-swaps/{id}`, `GET /v1/usdt0/transfers/{id}`, `POST /v1/usdt0/transfers/{id}/submit` | Recusado (`404`): essas rotas são novas, ninguém as chamou sem token |
| `POST /v1/swaps/{id}/submit`, `POST /v1/cross-chain-swaps/{id}/deposit` | Ainda aceito por enquanto, com um aviso de uso obsoleto no log que nomeia a rota e o id do registro, porque a carteira já as chama com a chave pública. O submit de swaps continua sem responder nada até que o corpo seja o envelope assinado do swap. `PUBLIC_RECORD_TOKEN_REQUIRED_ON_LEGACY=true` torna o token obrigatório aqui também |

O token é derivado, não armazenado: um create repetido responde o mesmo, e rotacionar
`APISIX_GATEWAY_SECRET` invalida todo token já entregue. Chaves reais nunca recebem um
nem precisam de um. Uma página pública envia o header, então o `allow_headers` do CORS
do gateway precisa listar `X-Record-Token`.

**A telemetria é permitida** para que os relatórios de crash de carteiras sem conta
continuem chegando. Os eventos desta chave são anônimos (um único consumer
compartilhado), então a carteira remove endereço, destino, valor e txHash antes de
enviar.

O guard identifica o consumer público **ou** pelo papel encaminhado
(`X-Consumer-Role: public`) **ou** pelo username em `APISIX_PUBLIC_CONSUMER`. Defina
os dois: se o gateway deixar de encaminhar papéis, o username continua
correspondendo, e sem o username o guard depende apenas de um header.

**De onde uma wallet a obtém.** `GET /v1/public-key?env=dev|prod` responde
`{ env, apiKey }` sem chave e sem segredo do gateway (`@Public()`), a partir de
`PUBLIC_API_KEY_DEV` / `PUBLIC_API_KEY_PROD`; um ambiente sem chave responde
`503 misconfigured`. Rotacionar a chave é mudar essas variáveis — toda wallet pega a
nova dentro dos 5 minutos de cache. A rota do APISIX para este path NÃO deve rodar
`key-auth` (quem chama ainda não tem chave): sirva-a pela rota sem chave, como
`/v1/wallet/auth/oauth/callback/*`.

## Nenhuma requisição depende da plataforma de desenvolvedores

A plataforma de desenvolvedores cria API keys para desenvolvedores e mostra dados.
Nada do que um cliente faz passa por ela: a wallet e toda integração falam com o
APISIX, e o APISIX com este serviço. Antes não era assim, e a plataforma — a peça
que mais cai — levava junto todo login:

| Antes passava pela plataforma | Agora |
| --- | --- |
| Enviar o código de login da wallet | Este serviço envia (`MAIL_FROM` + `MAIL_SMTP_*`) |
| Emitir as API keys de uma conta de wallet ao fim do login | Este serviço as emite no APISIX (`APISIX_ADMIN_URL`, `APISIX_ADMIN_KEY`) |
| O código por email de um servidor de recuperação | Cada servidor de recuperação envia o seu (`RECOVERY_EMAIL_CODES=true` + seu próprio `MAIL_*`) |
| A chave pública compartilhada (`/api/public-key`) | `GET /v1/public-key` |
| O catálogo de ativos e a telemetria anônima (`/api/assets`, `/api/telemetry`) | A wallet chama `GET /v1/assets` e `POST /v1/activity/events` com a chave pública |

O que a plataforma continua fazendo é dela: as chaves dos desenvolvedores, o painel,
e `/v1/admin`, que ela chama — nunca o contrário. Se ela estiver fora, ninguém cria
uma chave de desenvolvedor nem abre o painel; as wallets fazem login, pagam e fazem
swaps normalmente.

**Chaves de wallet.** Um login concluído recebe uma chave `dev` e uma `prod` sob o
consumer `cosmos_wallet_<accountId>`, com os scopes, labels e o forwarder de consumer
que a plataforma gerava (plano `community`, comissão de swap
`WALLET_KEY_SWAP_FEE_BPS`, 65 bps por padrão). Cada inicialização gera de novo os consumers de wallet que
ainda carregam outra taxa, então uma mudança de `WALLET_KEY_SWAP_FEE_BPS` chega a
todas as contas de uma vez, e não só no próximo login. Um segundo login devolve as chaves
que a conta já tem em vez de emitir outro par. `organizationId` na resposta é o id
da conta.

**A admin key é o custo de segurança.** O APISIX não tem permissão mais estreita que
a admin key, que pode reescrever todas as rotas. O cliente daqui só escreve consumers
sob `cosmos_wallet_` e recusa qualquer outro nome antes de montar a requisição, mas
essa é uma promessa deste código, não do APISIX: trate `APISIX_ADMIN_KEY` como
`APISIX_GATEWAY_SECRET`, dê aos pods deste serviço acesso de rede à admin API e a
nada mais dela, e nunca a defina num servidor de recuperação (o boot recusa).

**Contas que a plataforma provisionou antes desta mudança** continuam funcionando com
as chaves que têm. No próximo login recebem chaves novas sob
`cosmos_wallet_<accountId>`, um consumer novo, então o histórico gravado sob o
consumer anterior (`cosmos_<platformUserId>`) não aparece com a chave nova.

## Swaps nativos da Stellar (path payments)

A Stellar não tem uma operação dedicada de "swap". A troca de ativos é feita com um
**`PathPaymentStrictSend`**, que o Horizon roteia automaticamente pela melhor
combinação disponível de **order books da DEX da Stellar** e **liquidity pools AMM**.
A Cosmos Pay encapsula isso em um fluxo de swap que, assim como os payment intents, é
**completamente não custodial** — os fundos nunca passam pelo serviço. Ele apenas:

1. **Cota**, consultando a busca de caminhos strict-send do Horizon.
2. **Monta** a transação não assinada (um pagamento opcional da taxa da plataforma +
   o path payment) e retorna o seu `xdr` + URI SEP-7 `tx` + QR.
3. **Retransmite** a transação que o cliente assina na sua própria carteira.

```
quote → build XDR → customer signs in wallet → POST /submit → Stellar executes
```

A rede é determinada pelo tipo da API key (prod → public, dev → testnet), igual aos
payment intents, e todo swap é **persistido** (tabela `swap`) e vinculado ao consumer
que chama (`PENDING → SUBMITTED → SUCCEEDED/FAILED`).

**Taxa (por organização, aplicada no servidor).** A comissão é **a taxa do plano da
organização que chama**, injetada pelo gateway como um header confiável
(`X-Plan-Swap-Fee-Bps`) que a plataforma de desenvolvedores deriva do plano da
organização. Ela **nunca é um parâmetro da requisição**, e o APISIX sobrescreve
qualquer cópia enviada pelo cliente, então a taxa não pode ser contornada nem
reduzida. A taxa é cobrada do **ativo de origem** e paga à carteira da plataforma
(`STELLAR_SWAP_FEE_WALLET`) como uma primeira operação de pagamento; o **restante** é
roteado pelo swap. Quando a origem É essa carteira (o operador fazendo swap dos próprios fundos), nenhuma taxa é cobrada: os swaps em Solana e Monad e as retiradas de liquidez a omitem da mesma forma, e uma cotação, que não informa a origem, continua mostrando a taxa do plano. Se uma taxa de plano se aplica, mas nenhuma carteira da plataforma
está configurada, a criação do swap falha com `503` (erro de configuração do
operador). `STELLAR_SWAP_FEE_BPS` é apenas um fallback para desenvolvimento local sem
o gateway (e ele próprio fica desativado quando nenhuma carteira está definida).

**Slippage.** A estimativa da cotação, reduzida por `slippageBps` (padrão
`STELLAR_SWAP_SLIPPAGE_BPS`, limitado por `STELLAR_SWAP_MAX_SLIPPAGE_BPS`), vira o
`destMin` on-chain do path payment — então o swap **é revertido** em vez de entregar
menos do que quem chama aceitou receber.

**Trustline.** Um ativo de destino não nativo precisa de uma trustline na conta que
o recebe, e só essa conta pode assinar o `changeTrust` que a adiciona. Quando quem
recebe é o `source` (um self-swap, o padrão) e ainda não confia no ativo, a montagem
coloca esse `changeTrust` primeiro, antes do pagamento da comissão e do path
payment, então uma só assinatura adiciona a trustline e faz o swap; o `trustline` da
resposta nomeia o ativo (`null` quando nada é adicionado), para que uma carteira
avise antes de o usuário assinar. Uma trustline trava mais uma reserva base de
0.5 XLM: se o `source` não puder manter o novo saldo mínimo depois dos XLM que o swap
envia e da taxa de rede (patrocínios e ofertas abertas contados como a rede os
conta), a montagem responde `400 insufficient_balance` em vez de devolver um
envelope que a rede rejeitaria. Qualquer outro `destination` não assina nada aqui,
então um que não confia no ativo é recusado com `400 trustline_missing`, que diz que
só essa conta pode adicioná-la. (XLM não precisa de trustline.)

**`POST /v1/swaps/quote`** — apenas preço, nada é persistido (`swaps:read`).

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

**`POST /v1/swaps`** — monta a transação assinável (`swaps:write`). Recebe os mesmos
campos mais `source` (a conta que paga/assina); `destination` assume `source` por
padrão (um self-swap), e um `memo` opcional (MEMO_ID) é repetido on-chain.

**Idempotência** opcional: envie um header `Idempotency-Key` (preferível) ou
`idempotencyKey` no corpo. Uma retentativa com a mesma chave **e a mesma requisição**
— rede, origem, destino, os dois ativos, valor, slippage e memo — retorna o swap
**existente** (`id` + `txHash`) em vez de montar outra transação. A mesma chave com
uma requisição diferente resulta em `409 idempotency_conflict`, e o erro não diz nada
sobre o swap armazenado. Depósitos e saques de liquidez seguem a mesma regra,
comparando também o tipo da operação. Sem chave, a constraint única
`(network, txHash)` ainda rejeita uma remontagem idêntica byte a byte com **409**
(colisão de sequence / XDR). Quando
`STELLAR_SWAP_SINGLE_INFLIGHT=true`, um segundo swap `PENDING` não expirado para o
mesmo `(consumer, source, network)` também retorna **409**, citando o id existente
(padrão **desligado** — swaps distintos e concorrentes a partir de uma mesma conta
continuam permitidos). Só segura esse guard um swap que **pode já estar on-chain**:
uma linha cujo sequence number a conta ainda não usou não pode ter liquidado, e o swap
que está sendo montado agora toma esse mesmo número, então no máximo um dos dois vai
conseguir. Qualquer um pode indicar qualquer `source`, então sem essa checagem um
único swap de poeira congelava os swaps da conta de um terceiro por toda uma janela de
expiração — e, sob a chave pública compartilhada, pelo tempo que o atacante
repetisse.

```jsonc
// response → { id, status: "PENDING", network, sendAmount, feeAmount, swapAmount,
//              destEstimated, destMin, path, trustline, xdr, uri: "web+stellar:tx?xdr=…", qr, txHash, … }
```

**Cotar e montar também têm limite**, por consumer e endereço do cliente: **60
cotações por minuto** e **20 montagens por minuto**, em buckets separados do submit.
Uma cotação não persiste nada e ainda assim custa uma busca de caminho strict-send, a
chamada mais cara que este serviço faz ao Horizon — e esse orçamento por IP é
compartilhado por swaps, liquidity pools e payment intents, então um preço consultado
em loop degradava os três de uma vez para todos os chamadores anônimos.

**`POST /v1/swaps/:id/submit`** — retransmite o envelope assinado (`swaps:write`).

```jsonc
// request
{ "signedXdr": "AAAAAgAAA…(signed base64 XDR)…" }
// response
{ "submitted": true, "status": "SUCCEEDED", "txHash": "…", "swap": { … } }
// on a network rejection → { "submitted": false, "status": "FAILED", "reason": "…", "resultCodes": ["op_under_dest_min"], "swap": { … } }
// rejected, outcome not on the ledger yet → { "submitted": false, "status": "SUBMITTED", "reason": "…", "resultCodes": ["tx_bad_seq"], "swap": { … } }
```

Antes de transmitir, o serviço verifica se o hash da transação assinada corresponde
ao da transação que ele montou, então nunca retransmite uma transação arbitrária. Um
swap dispara os eventos de webhook `SWAP_CREATED` / `SWAP_SUBMITTED` /
`SWAP_SUCCEEDED` / `SWAP_FAILED` pelo mesmo dispatcher.

**O submit é rigoroso sobre o que retransmite.** Nada sobre o swap — nem mesmo seu
status — é respondido até que `signedXdr` seja analisado, tenha o hash do `txHash`
do swap e traga ao menos uma assinatura, então o `xdr` não assinado da resposta de
criação é `400 validation_failed`. Um swap cujo envelope está fora do seu prazo
(`STELLAR_TX_TIMEOUT`, 300 s por padrão) é `400 invalid_state_transition` e não é
transmitido; se ele chegou à rede a tempo, o observer ainda o liquida. Depois de uma
rejeição da rede, o mesmo envelope pode ser reenviado no máximo **3** vezes; depois
disso, monte um novo swap — uma retentativa após `503 provider_unavailable` não
conta. A rota permite **20 chamadas por minuto** por consumer e endereço do cliente
(`429 rate_limited`); sob a chave pública compartilhada, cada carteira anônima é um
único consumer, então carteiras atrás de um mesmo NAT compartilham esse orçamento.
`POST /v1/liquidity-pools/operations/:id/submit` segue as mesmas regras, com um
orçamento só seu, e `POST /v1/liquidity-pools/deposit` · `/withdraw` dividem um
orçamento de **20 montagens por minuto** — as duas direções de um mesmo fluxo, então
buckets separados só deixariam um loop alternar entre elas e levar os dois.

### Swaps na Solana e na Monad (Jupiter, Kuru Flow)

`/v1/swaps` aceita um `chain` opcional. Sem ele — ou com `stellar` — cada
requisição é respondida exatamente como antes. `solana` passa pelo
[Jupiter](https://jup.ag) e `monad` pelo [Kuru Flow](https://kuru.io):
agregadores que percorrem todas as fontes de liquidez da sua rede, então um swap
obtém a melhor taxa daquela rede em vez do preço de um único pool. O fluxo é o
da Stellar, não custodial de ponta a ponta:

```
POST /v1/swaps/quote {chain} → POST /v1/swaps {chain, source} → wallet signs `transaction`
  → POST /v1/swaps/{id}/submit {signedTransaction | txHash} → observer → SUCCEEDED / FAILED
```

- **Ativos:** o ticker nativo (`SOL`, `MON`), `native`, ou o endereço do mint
  SPL / ERC-20. Emissores, `memo` e um `destination` diferente são só da Stellar
  e são recusados nas outras redes: a saída vai para `source`.
- **`transaction`** é o que a carteira assina. Solana: uma VersionedTransaction
  não assinada (base64), válida cerca de um minuto, até o blockhash expirar.
  Monad: `{ to, data, value, chainId }`, assinado como transação EIP-1559, válido
  por dois minutos. Vender um ERC-20 na Monad com allowance insuficiente também
  devolve `approval`: a chamada `approve` exata a enviar e confirmar antes.
- **Submit** verifica que a transação assinada é a montada — os mesmos bytes de
  mensagem na Solana, a mesma chamada na Monad — e assinada por `source`, e a
  transmite pelo RPC próprio deste serviço. Um nó recusá-la é
  `400 transaction_rejected` e o swap fica `PENDING`; só o veredito da própria
  rede, lido pelo observador, o torna `SUCCEEDED` ou `FAILED`. Swaps não enviados
  ou não vistos passam a `EXPIRED`. Os webhooks são os mesmos eventos `SWAP_*`.
- **`txHash` (só Monad)** é para uma wallet que envia a transação ela mesma e
  devolve só o seu hash (o `eth_sendTransaction` de uma wallet EVM de
  navegador): o submit recebe o hash em vez de `signedTransaction`, lê essa
  transação do RPC de Monad próprio deste serviço, confere que é a mesma chamada
  (`to`, `input`, `value`, chain 143) enviada de `source` e a registra como
  `SUBMITTED` sem transmitir nada. Se o nó ainda não a tem, é
  `400 transaction_not_found`: nada é registrado, tente de novo em alguns
  segundos. O mesmo hash de novo responde o swap como está; um hash registrado
  em outro swap é recusado. A janela de dois minutos não se aplica: a transação
  já está na rede. A `approval` é enviada pela wallet antes e nunca é submetida
  aqui. A Solana continua com `signedTransaction`, já que suas wallets assinam
  sem enviar.
- **Comissão:** a taxa do plano, como na Stellar, mas o agregador a tira da
  **saída**. O Jupiter paga seu `platformFeeBps` na conta de tokens de
  `SOLANA_SWAP_FEE_WALLET` para o mint de saída, que precisa existir — se faltar,
  a resposta é `503 misconfigured` indicando a conta a criar. O Kuru Flow paga
  seu `referrerFeeBps` a `MONAD_SWAP_FEE_WALLET`.
- **Somente mainnet**; uma chave `dev` é `400 network_unsupported`.
  `GET /v1/swaps?chain=solana` lista aquela rede; os ids são únicos entre redes,
  então `GET /v1/swaps/{id}` e submit encontram qualquer swap.
- **Chaves.** O Kuru Flow sem `KURU_API_KEY` emite um token por endereço limitado
  a uma requisição por segundo — suficiente para testar, não para produção. O
  nível sem chave do Jupiter é o padrão; com `JUPITER_API_KEY`, aponte
  `JUPITER_BASE_URL` para `https://api.jup.ag/swap/v1`.

A Arc não tem rota de swaps: a validação recusa `chain: arc` (`400 validation_failed`), e a rota entre redes também não chega à Arc.

## Swaps entre redes (NEAR Intents)

Os swaps **entre redes** são liquidados pela
[NEAR Intents](https://intents.near.org/) através da sua API 1Click, entre quaisquer
duas redes que ela lista e que este serviço consegue validar, 35 hoje: Stellar,
Solana e Monad; as redes EVM (Ethereum, Base, Arbitrum, Optimism, BNB Chain, Polygon,
Avalanche, Gnosis, Berachain, Scroll, X Layer, Abstract, Plasma, Robinhood Chain,
Hyperliquid); as moedas UTXO (Bitcoin, Litecoin, Dogecoin, Bitcoin Cash, Dash,
Zcash); e XRP Ledger, Tron, TON, NEAR, Sui, Aptos, Movement, Starknet, Cardano, Aleo
e Fogo. Como os swaps da Stellar acima, eles são **não custodiais**: quem paga envia
a entrada para um endereço de depósito que o 1Click deriva para aquela única
cotação, e os solvers da NEAR Intents pagam a saída ao destinatário na rede de
destino, ou reembolsam quem pagou. Nenhuma das duas pernas passa pela Cosmos Pay.

Uma rede é nomeada pelo seu id: `stellar`, `solana` e `monad`, como no resto deste
serviço, e o código do próprio 1Click para as demais (`eth`, `base`, `btc`, `near`,
...; o registro é `src/cross-chain-swaps/cross-chain-networks.ts`).
`GET /v1/cross-chain-swaps/assets` lista cada token com a sua `chain`, um
`chainName` para exibição e `priceUsd`, o preço de referência da NEAR Intents:
apenas indicativo, para mostrar uma estimativa antes de cotar, já que todo valor
continua vindo de uma cotação. O 1Click também lista `qtc` e `adi`; eles não são
oferecidos, porque os seus formatos de endereço não puderam ser confirmados, e um
endereço de reembolso que este serviço não consegue validar é um reembolso que ele
não pode prometer.

```
quote → create (deposit address + wallet link + QR) → payer sends the deposit
      → POST /deposit (optional) → observer polls 1Click → SUCCEEDED / REFUNDED / FAILED + webhook
```

**Qual swap vai por onde.**

| Par | Liquidado por | Por quê |
| --- | --- | --- |
| Stellar → Stellar | `/v1/swaps` (DEX da Stellar) | O protocolo faz o swap nativamente; `/v1/cross-chain-swaps` responde `400` e aponta para lá |
| Quaisquer duas redes diferentes | NEAR Intents | É preciso uma ponte, e a NEAR Intents é essa ponte |
| Solana → Solana, Monad → Monad | `/v1/swaps` com `chain` (Jupiter, Kuru Flow) | Cada agregador percorre todas as fontes de liquidez da sua rede pela melhor taxa; `/v1/cross-chain-swaps` responde `400` e aponta para lá |
| Dentro de qualquer outra rede (`eth` → `eth`, ...) | NEAR Intents | Este serviço não tem um venue próprio ali |

O que este serviço faz por conta própria, em cada rede: resolve os ativos contra a
lista de tokens do 1Click (`GET /v1/cross-chain-swaps/assets`), valida cada endereço
contra a sua própria rede (`recipient` na de destino, `refundTo` na de origem), monta
a solicitação de depósito como link de carteira onde a rede tem um padrão (SEP-7
`pay`, Solana Pay, EIP-681 com o id de chain verificado, os links no estilo BIP-21
`bitcoin:`, `litecoin:`, `dogecoin:`, `bitcoincash:`, `dash:` e `zcash:`,
`ton://transfer` e CIP-13 `web+cardano:`), verifica no Horizon que um destinatário da
Stellar confia no ativo que vai receber, e espelha o status na sua própria tabela.

**Alguns depósitos não têm link.** XRP Ledger, Tron, NEAR, Sui, Aptos, Movement,
Starknet, Aleo, Fogo, Robinhood Chain e Hyperliquid não têm um padrão de link de
carteira que este serviço monte, e os links de TON e Cardano levam apenas a moeda
nativa. Ali `depositUri` é `null`: quem paga envia `amountIn` para `depositAddress` a
partir de qualquer carteira daquela rede, e o `qr` codifica o endereço. Fora da
Stellar este serviço pede ao 1Click um endereço próprio do swap
(`depositMode: SIMPLE`), sem memo; se o 1Click algum dia emitir um mesmo assim, ele
é guardado e devolvido em `depositMemo`, precisa ser anexado, e nenhum link que o
perderia é montado.

**Comissão.** A taxa do plano da organização — o mesmo `X-Plan-Swap-Fee-Bps`
confiável dos swaps da Stellar, nunca um parâmetro da requisição — é enviada ao
1Click como uma entrada de `appFees` paga a `NEAR_INTENTS_FEE_RECIPIENT`, uma conta
NEAR. A NEAR Intents a desconta da entrada, a saída cotada já vem líquida dela, e ela
se acumula nessa conta dentro da NEAR Intents, de onde o operador a saca. Um plano
com taxa e sem destinatário configurado responde `503 misconfigured` em vez de fazer
o swap de graça.

**Configure `NEAR_INTENTS_API_KEY`.** O 1Click funciona sem chave de parceiro, mas
não pelo mesmo preço: sem ela (verificado em 2026-09-30) cada cotação leva uma taxa
própria do 1Click de 0,2 %, e metade da comissão pedida em `appFees` vai para o
1Click em vez de para `NEAR_INTENTS_FEE_RECIPIENT`.

**Somente mainnet.** A NEAR Intents não tem rede de testes. Uma chave `dev` pode
listar ativos e cotar — o preço é o da mainnet de qualquer forma —, mas
`POST /v1/cross-chain-swaps` responde `400 network_unsupported`: um endereço de
depósito receberia dinheiro real.

**Depósitos na Stellar levam memo.** O 1Click recebe todos os depósitos da Stellar
em uma única conta e os distingue pelo memo, então `depositMemo` é obrigatório ali e
o link SEP-7 o anexa como **`MEMO_TEXT`** — o tipo que os depósitos para essa conta
carregam. Um depósito sem ele, ou com um `MEMO_ID`, não é creditado ao swap.

**Status.** `AWAITING_DEPOSIT` → `DEPOSIT_DETECTED` / `INCOMPLETE_DEPOSIT` →
`PROCESSING` → `SUCCEEDED`, `REFUNDED` ou `FAILED`, que são finais. A palavra do
próprio 1Click fica em `providerStatus`. Um swap ainda esperando quando o prazo vence
(`CROSS_CHAIN_SWAP_DEADLINE_SECONDS`, 30 minutos por padrão) passa a `EXPIRED`; um
depósito que chega depois é reembolsado pela NEAR Intents, então um swap `EXPIRED`
continua sendo consultado por um dia e o acompanha até `REFUNDED`. O observador roda
junto com o observador de liquidação (`OBSERVER_ENABLED`, `OBSERVER_INTERVAL_MS`);
nenhuma carteira precisa voltar para que um swap seja liquidado. Cada mudança emite
`CROSS_CHAIN_SWAP_UPDATED`, `_EXPIRED`, `_SUCCEEDED`, `_REFUNDED` ou `_FAILED`; os três
últimos são duráveis e deduplicados como os das payment intents.

**Guarde `quoteSignature`.** É a assinatura do 1Click sobre a cotação e o seu
endereço de depósito — o que resolve uma disputa com a NEAR Intents. A cotação
assinada completa também é armazenada do lado do servidor.

**Limites.** Quote: 60 chamadas por minuto; create e deposit: 20 cada, por
consumidor e endereço de cliente (`429 rate_limited`).

### Rotas de swaps entre redes

| Rota | Scope | Finalidade |
| --- | --- | --- |
| `GET /v1/cross-chain-swaps/assets` | `swaps:read` | Os tokens que a NEAR Intents pode trocar em cada rede que este serviço alcança, com um preço indicativo em USD. Só os negociáveis: um token que ela marca como deprecated, ou lista sem preço (não cota nenhum desses), fica de fora, e um deprecated é recusado como `asset_unsupported` |
| `POST /v1/cross-chain-swaps/quote` | `swaps:read` | Uma cotação a seco: saída, mínimo, comissão; não persiste nada |
| `POST /v1/cross-chain-swaps` | `swaps:write` | Uma cotação ao vivo: endereço de depósito, memo, link de carteira e QR; aceita `Idempotency-Key` |
| `GET /v1/cross-chain-swaps` | `swaps:read` | Os swaps entre redes do consumidor |
| `GET /v1/cross-chain-swaps/{id}` | `swaps:read` | Um swap, como o observador o viu por último (a chave pública compartilhada também, com o `X-Record-Token` do swap) |
| `POST /v1/cross-chain-swaps/{id}/deposit` | `swaps:write` | Informar a transação de depósito para que a NEAR Intents comece sem esperar o seu indexador |
## Taxa do comerciante (a sua própria taxa em cada operação)

Uma organização que revende estes trilhos a outras empresas por meio desta API pode
cobrar dos seus próprios clientes uma taxa em cada operação, paga on-chain a uma wallet
que ela indica. É separada da comissão do plano que a Cosmos Pay cobra, que não muda.

```json
"merchantFee": { "bps": 150, "fixed": "0.25", "wallet": "G...", "paidBy": "recipient" }
```

- **`bps` e `fixed`:** a taxa é `amount × bps / 10.000`, arredondada para baixo, mais
  `fixed` (no ativo da operação, com no máximo as suas casas decimais). `bps` vai até
  1.000 (10%); pelo menos um dos dois deve ser maior que zero. Uma taxa que arredonda
  para nada sobre o valor é recusada (`400 invalid_amount`).
- **`paidBy`:** `recipient` (o padrão) desconta a taxa de `amount`; `payer` a soma por
  cima, então o pagador envia `amount` mais a taxa.
- **`wallet`:** onde a taxa é paga, na cadeia por onde ela viaja.
- **O que a linha guarda:** `merchantFee` (`bps`, `fixed`, o `amount` cobrado, `asset`,
  `wallet`, `paidBy`) em cada leitura e webhook, null quando não há. Uma repetição com o
  mesmo `Idempotency-Key` deve indicar a mesma taxa, ou é `409 idempotency_conflict`,
  como um destino diferente.

| Operação | Como a taxa é paga |
| --- | --- |
| Swaps na Stellar (`POST /v1/swaps`) | Com o seu próprio `payment` no ativo de origem, na transação do swap, depois da comissão do plano. `wallet` é uma conta Stellar com a trustline do ativo de origem (caso contrário é recusada antes de construir qualquer coisa) |
| Links de pagamento na Stellar (`POST /v1/payment-intents/tx` e `/pay`) | Um segundo `payment` no mesmo envelope, para `wallet`, depois do do comerciante. O envelope de um intent `tx` leva os dois. Um link `pay` não pode (SEP-7 `pay` paga uma única conta) e precisa de um `amount`: o seu `uri` é o checkout hospedado (`PAYMENT_LINK_CHECKOUT_URL/<id>`), o link público diz `payerAccountRequired: true` e `POST /v1/payment-links/{id}/transaction` monta o envelope do pagador a partir da conta dele. O intent só é liquidado por uma transação que paga as duas partes com o seu memo |
| Swaps entre cadeias (`POST /v1/cross-chain-swaps`) | Uma segunda app fee da NEAR Intents. `wallet` é um id de conta NEAR, creditada dentro da NEAR Intents. As app fees são pontos-base inteiros do depósito, então a taxa vira os pontos-base que representa, arredondados para baixo; uma taxa abaixo de um ponto-base é recusada. Com `payer`, a comissão do plano também é uma parte do depósito maior |
| Links de pagamento na Solana (`POST /v1/payment-intents/pay`, `chain: solana`) | Um transfer request do Solana Pay nomeia um único destinatário, então esse link (com `amount`) é um **transaction request** do Solana Pay: `uri` é `solana:<PAYMENT_LINK_API_URL>/v1/payment-links/{id}/solana-pay`, e a wallet envia ali por POST a conta do pagador para obter a transação: o memo, a transferência ao comerciante com a referência do link e a da taxa (as contas de token são criadas se faltarem, pagas pelo pagador). Uma taxa em SOL vai para uma conta que já existe. O observer a encontra pela referência e só liquida com as duas partes |
| Links de pagamento em Monad (`POST /v1/payment-intents/pay`, `chain: monad`) | Só com endereços de depósito (`MONAD_RELAYER_PRIVATE_KEY`; sem eles `merchant_fee_unsupported`) e com `amount`: o endereço é um `contracts/PaymentSplitForwarder.sol` (a wallet e o valor da taxa são mais dois argumentos do construtor, então o endereço se compromete com eles), cujo construtor paga ao relayer a sua taxa, depois a taxa do comerciante e depois o comerciante. O link pede o depósito: o valor, mais a taxa quando o pagador a paga |
| Links de pagamento em Arc (`POST /v1/payment-intents/pay`, `chain: arc`) | Como na Monad: só com endereços de depósito (`ARC_RELAYER_PRIVATE_KEY`; sem eles nenhum link em Arc: `network_unsupported`) e um `amount`, por meio de `contracts/PaymentSplitForwarder.sol`, no ativo do link (USDC pela sua interface ERC-20, EURC ou outro ERC-20) |
| Swaps na Solana (`POST /v1/swaps`, `chain: solana`) | O Jupiter paga uma única taxa de integrador por swap e a comissão do plano a usa, então a transferência da taxa (a partir da conta de origem, no ativo de origem: uma transferência do System Program para SOL, senão um TransferChecked depois de criar a conta de token da wallet) é acrescentada à própria transação v0 do Jupiter: as contas que as suas tabelas de endereços carregam são reaproveitadas, todos os índices reescritos, o seu limite de computação elevado e a rota pedida com no máximo 40 contas para continuar cabendo num pacote. Uma taxa em SOL vai para uma conta que já existe |
| Pagamentos privados (`POST /v1/zk-payments`) | Uma terceira transferência confidencial, em XLM, do pagador para `wallet`, então a taxa fica tão privada quanto o pagamento. `wallet` precisa ter uma conta confidencial no token da Cosmos Pay sob o auditor 0 (senão, `400 recipient_not_registered`) e não ser nem o destinatário nem a conta de comissões. A comissão de 0,18% continua sendo uma parte de `amount`, e o `amount` da linha é o que o pagador paga no total. O confirm recebe o terceiro hash como `merchantFeeTxHash` e verifica essa transferência como as outras duas |
| Liquidez (`POST /v1/liquidity-pools/deposit` e `/withdraw`) | Um depósito ou um saque move dois ativos, então a taxa é `bps` de CADA um (arredondado para baixo), paga a `wallet` com um pagamento por ativo na mesma transação, depois do depósito, ou depois do saque e da sua comissão do plano; `fixed` é recusado (`400 validation_failed`). Num depósito, `recipient` a desconta dos valores (entra menos no pool) e `payer` a soma por cima. Num saque ela sai do que o saque paga, como parte dos seus mínimos garantidos, seja qual for o `paidBy`. `wallet` precisa existir e ter trustline dos dois ativos. O `amount` / `asset` do registro são a perna do ativo A, e `amountB` / `assetB` a do ativo B |
| Swaps em Monad (`POST /v1/swaps`, `chain: monad`) | A Kuru Flow paga uma única taxa de indicação por swap e a comissão do plano a usa, então um swap com taxa do comerciante passa por `contracts/MerchantFeeSwapRouter.sol`, que o operador implanta uma vez para o router da Kuru e nomeia em `KURU_MERCHANT_FEE_ROUTER`: a Kuru cota para o router, a wallet envia (MON) ou aprova (ERC-20) a ele a entrada mais a taxa, e nessa única transação o router paga a taxa, executa o calldata da Kuru, repassa a saída e devolve o que a Kuru não usou, revertendo abaixo do mínimo da Kuru. O código implantado é comparado com o artefato antes de a wallet receber o endereço. Sem a variável, `400 merchant_fee_unsupported` |
| Transferências USDT0 (`POST /v1/usdt0/transfers`) | Uma transação Soroban carrega uma única operação, então a operação dessa transferência é `contracts/soroban/usdt0-fee-wrapper` (`USDT0_FEE_WRAPPER`) em vez do OFT: sob a única autorização do titular ele transfere a taxa em USDT0 para `wallet` (que precisa ter trustline de USDT0), depois chama o `send` do OFT com os mesmos argumentos e devolve o seu recibo. `recipient` desconta a taxa de `amount` (envia-se menos), `payer` a soma por cima. O wasm implantado e o OFT e o token aos quais está ligado são verificados antes de o titular receber a transação. Sem a variável, `400 merchant_fee_unsupported` |

Todas as operações acima aceitam o campo. Onde esta implantação não configurou o
contrato de que uma operação precisa (`KURU_MERCHANT_FEE_ROUTER`,
`USDT0_FEE_WRAPPER`), ela responde `400 merchant_fee_unsupported`.

## USDT0 a partir da Stellar (LayerZero)

[USDT0](https://docs.usdt0.to) é o USDT omnichain da Tether. Na Stellar ele é o
ativo clássico `USDT0:GATISXX6BZ6NC7IKQBY37CJD4SOZL3CYZJWXEDG6JVIY4WBS6KXJHN6Q` por
trás do contrato OFT da LayerZero (`CBOWOLFSDM5PZXNFIVDMP5NZ7U2GSIHED6H6R446QOHF266XINKUMMF6`),
e o OFT existe para enviá-lo a outras redes: `send` queima o USDT0 na Stellar e a
LayerZero o entrega. Na Ethereum ele chega como **USDT nativo** (a contraparte ali é
o adaptador OFT da Tether, que desbloqueia USDT de verdade); nas outras 20 rotas ele
chega como USDT0. Toda rota exige um destinatário EVM. `/v1/usdt0` o envia **a
partir da Stellar**: o titular assina uma transação Soroban (com a Freighter, ou pelo
link SEP-7), e este serviço é não custodial, como nos swaps. Ele cota o OFT por
simulação, monta a transação, verifica que a cópia assinada é essa transação, a
retransmite e acompanha a mensagem no LayerZero Scan.

```
routes → quote → create (unsigned XDR + SEP-7 link) → the holder signs
       → POST /submit (or the wallet broadcasts it) → GET /{id} → SUBMITTED → DELIVERED / FAILED
```

**Somente mainnet.** O USDT0 não existe na testnet da Stellar. Uma chave `dev` lê
`GET /v1/usdt0/routes` como `available: false`, sem rotas, e recebe
`400 network_unsupported` na cotação, na montagem e no submit.

**Duas taxas, ambas em XLM, ambas pagas pelo titular.** A taxa de mensageria da
LayerZero (`nativeFee`: cerca de 3.5 XLM para a Ethereum e de 0.13 a 0.5 XLM para as
demais em 2026-10-25; ela segue os feeds de preço da LayerZero) e a taxa de rede da
Stellar (`networkFee`: cerca de 1.45 XLM de recursos Soroban, parte deles reembolsada
pela rede). A transação oferece à LayerZero `nativeFeeLimit`, a cotação mais 20%: ela
chega ao ledger minutos depois de ser montada, e uma oferta abaixo da taxa naquele
momento falha on-chain e ainda custa a taxa de rede. O endpoint cobra a taxa real e
devolve o restante ao titular na mesma transação (verificado por simulação na
mainnet), então a margem não custa nada, mas a conta precisa tê-la.

**Poeira.** O ativo tem 7 casas decimais e o OFT carrega 6, então a sétima casa
decimal de `amount` não pode viajar. Ela é `dust`, e fica na conta: `amountSent` é o
que o OFT leva. Menos de 0.000001 USDT0 é tudo poeira e é recusado com
`400 invalid_amount`. `amountReceived` também é o piso on-chain: a transação falha em
vez de entregar menos.

**Recusado antes de montar qualquer coisa** (`400`): uma conta de origem que não
existe (`validation_failed`), não confia no USDT0 (`trustline_missing`), tem menos
USDT0 do que a transferência leva, ou tem XLM de menos para o seu saldo mínimo, as
suas ofertas abertas, o limite de taxa e a taxa de rede somados
(`insufficient_balance`, dizendo quanto XLM adicionar); um destinatário que não é um
endereço EVM ou traz um checksum EIP-55 inválido (`validation_failed`); um valor fora
dos limites do OFT (`invalid_amount`). O que o próprio OFT recusa é
`400 provider_error`, trazendo o erro do contrato.

**Status.** `PENDING` (montada) → `SUBMITTED` (no ledger da Stellar; a LayerZero a
está entregando, e `guid` é o id da sua mensagem) → `DELIVERED` (com
`destinationTxHash`) ou `FAILED` (com `failureReason`). `EXPIRED` significa que a
transação nunca chegou ao ledger antes de `expiresAt` (`STELLAR_TX_TIMEOUT`). Não há
observador em segundo plano: `GET /v1/usdt0/transfers/{id}` atualiza uma
transferência `PENDING` ou `SUBMITTED` a partir do ledger da Stellar (uma carteira
pode transmitir o link SEP-7 por conta própria e nunca chamar o submit) e da API
pública do LayerZero Scan (`scan.layerzero-api.com`, primeiro pelo guid), no máximo
uma vez a cada 15 segundos por transferência, e responde a partir da linha quando
qualquer um dos dois está fora do ar. `scanStatus` é a palavra do próprio Scan:
`PAYLOAD_STORED` e `BLOCKED` continuam `SUBMITTED`, porque qualquer um pode
liberá-los na rede de destino. A entrega leva cerca de 27 minutos em toda rota (as 45
transferências a partir da Stellar que o Scan listou em 2026-10-25 levaram de 1.612 a
1.661 segundos), porque os verificadores da LayerZero esperam confirmações da Stellar.

**Sem QR, em geral.** A pegada no ledger de uma transação Soroban deixa o seu XDR com
cerca de 7.000 caracteres, mais do que um QR code comporta, então `qr` costuma ser
`null`: assine com uma carteira conectada ou pelo link `uri`.

**Comissão: a taxa do plano, pelo wrapper de taxas.** Uma transação Soroban carrega uma
única operação, então a comissão passa pelo mesmo contrato que a taxa do comerciante
(`USDT0_FEE_WRAPPER`, abaixo): `feeBps` de `amount`, arredondado para baixo, paga em USDT0
a `STELLAR_SWAP_FEE_WALLET` (que precisa ter trustline de USDT0, senão
`503 misconfigured`), e o resto é enviado. Sem o wrapper configurado uma transferência
não leva comissão (`feeBps: 0`), por decisão do product owner (2026-10-26).

**A taxa do comerciante passa por um contrato.** Com `merchantFee` (veja **Taxa do
comerciante**) a operação é o `send` do wrapper (`USDT0_FEE_WRAPPER`): ele transfere
a taxa em USDT0 para a wallet da taxa e chama o `send` do OFT com os mesmos argumentos,
sob a única autorização do titular, e devolve o recibo do OFT, então a transferência é
acompanhada pelo mesmo guid. Implanta-se uma vez, sem dono:
`USDT0_OFT=CBOWOLFSDM5PZXNFIVDMP5NZ7U2GSIHED6H6R446QOHF266XINKUMMF6 USDT0_SAC=CBSJZEIO5C7KC2SF3MKSNXXJSW5G3VTNBX4ATMKUI3B2MR4JKM4R26YF; stellar contract deploy --wasm contracts/soroban/usdt0-fee-wrapper/usdt0_fee_wrapper.wasm --network mainnet -- --oft "$USDT0_OFT" --token "$USDT0_SAC"`.

**O RPC.** Tudo passa pelo RPC do Soroban da mainnet da Stellar,
`STELLAR_RPC_URL_MAINNET` (por padrão o endpoint público da Gateway.fm, que tem
limite de taxa: em produção configure o de um provedor). A sua passphrase é
verificada antes do uso, e um nó de outra rede responde `503 misconfigured`.

**Limites.** Quote: 60 chamadas por minuto; create e submit: 20 cada, por consumidor
e endereço de cliente (`429 rate_limited`). A chave pública compartilhada pode chamar
todas as rotas, exceto a listagem; ler ou transmitir uma transferência exige o
`publicToken` que o seu create respondeu, enviado como `X-Record-Token`.

### Rotas de USDT0

| Rota | Scope | Finalidade |
| --- | --- | --- |
| `GET /v1/usdt0/routes` | `swaps:read` | As redes que o USDT0 alcança a partir da Stellar, o que chega em cada uma, o token e o OFT |
| `POST /v1/usdt0/quote` | `swaps:read` | O que chega, a poeira, a taxa da LayerZero e o limite oferecido, por simulação; não persiste nada |
| `POST /v1/usdt0/transfers` | `swaps:write` | A transação `send` não assinada (XDR e link SEP-7); aceita `Idempotency-Key` |
| `GET /v1/usdt0/transfers` | `swaps:read` | As transferências do consumidor (não com a chave pública compartilhada) |
| `GET /v1/usdt0/transfers/{id}` | `swaps:read` | Uma transferência, atualizada a partir do ledger e do LayerZero Scan |
| `POST /v1/usdt0/transfers/{id}/submit` | `swaps:write` | Retransmitir a transação assinada e esperar o ledger: `SUBMITTED`, com o guid |

## USDC a partir da Stellar (a ponte de USDC, Circle CCTP)

`/v1/cctp` envia USDC da Stellar para **USDC nativo** em Ethereum, Arbitrum, Avalanche,
Base, Monad, Optimism, Polygon e Solana pelo Cross-Chain Transfer Protocol da Circle
(CCTP V2) e seu Forwarding Service: o USDC é queimado na Stellar, a Circle atesta a queima
e o relayer da Circle cunha no destino e cobra sua taxa do que cunha, então nada é
assinado nem pago lá. O titular assina uma única transação Soroban: o router imutável da
Creit Tech (`CBZV3HBP672BV7FF3ZILVT4CNPW3N5V2WTJ2LAGOAYW5R7L2D5SLUDFZ`) executa `exec` com
o `USDC.transfer` da comissão do plano, um `approve` de exatamente o valor queimado ao
TokenMessengerMinter (`CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL`) e
`deposit_for_burn_with_hook`. A autorização que a simulação registra precisa ser
exatamente essa árvore, ou nada é entregue. Não é preciso se registrar na Circle nem ter
chave: a API de atestações (Iris, `CCTP_IRIS_API_URL`) é pública.

```
routes → quote → create (unsigned XDR + submitToken) → the holder signs
       → POST /transfers/submit → GET /transfers/{hash}: attesting → forwarding → complete
```

**Somente mainnet**, como o USDT0: uma chave `dev` lê as rotas como `available: false` e
recebe `400 network_unsupported` em todo o resto. **Taxas:** a comissão do plano em USDC
(como nos swaps, paga a `STELLAR_SWAP_FEE_WALLET`, que precisa confiar em USDC), o
`maxFee` da Circle sobre o valor queimado (sua taxa de encaminhamento mais a do
protocolo; a Circle pode cobrá-lo inteiro, então `amountReceived` é o pior caso) e a taxa
de rede da Stellar em XLM. O USDC da Stellar tem 7 casas decimais e o CCTP carrega 6,
então uma 7ª casa fica na conta como `dust`. Um destinatário na Solana é um endereço de
carteira: o USDC é cunhado na sua conta de token USDC e, quando essa conta ainda não
existe, o hook pede ao relayer que a abra (`recipientSetup`, que custa mais).

**Sem estado.** Sem tabela: uma transferência é acompanhada pelo hash da sua transação
na Stellar, pela Iris e pelo ledger. O envio retransmite só uma transação que este
serviço montou para o mesmo consumidor: a criação responde `submitToken`, um HMAC do
consumidor e do hash com uma chave derivada de `APISIX_GATEWAY_SECRET`, e o envio recusa
qualquer outra. Trocar esse segredo invalida os tokens das transações ainda não
enviadas. A Iris bloqueia um endereço acima de 35 requisições por segundo, então suas
respostas são reaproveitadas por alguns segundos.

### Rotas da ponte de USDC

| Rota | Scope | Para quê |
| --- | --- | --- |
| `GET /v1/cctp/routes` | `swaps:read` | As redes que o USDC alcança a partir da Stellar, com seus domínios e tokens |
| `POST /v1/cctp/quote` | `swaps:read` | A comissão, o valor queimado, o teto de taxa da Circle e o que chega no pior caso; não persiste nada |
| `POST /v1/cctp/transfers` | `swaps:write` | A transação do router não assinada e seu `submitToken`; `maxFee` recusa uma taxa que subiu (`quote_expired`) |
| `POST /v1/cctp/transfers/submit` | `swaps:write` | Retransmitir a transação assinada com seu `submitToken` e esperar até 30 segundos pelo ledger |
| `GET /v1/cctp/transfers/{hash}` | `swaps:read` | Em que ponto está uma transferência, pela API de atestações da Circle e pelo ledger |

### Rotas encadeadas: uma única comissão

Uma rota que encadeia etapas cobra a comissão do plano uma única vez, na etapa que roda primeiro: um swap na Stellar para USDC e depois a ponte de USDC; um swap na Stellar para USDT0 e depois a ponte de USDT0 e o swap cross-chain que essa ponte paga; ou, a partir de USDT0 que já está na Stellar, o swap cross-chain e depois a ponte de USDT0 que paga o seu endereço de depósito. Uma etapa posterior é cotada com `routeLeg: true` (sem comissão e sem nada verificado: uma cotação não move nada) e criada com `routeAfter`, que nomeia a etapa que pagou. Ela é então construída sem comissão, depois que `src/route-legs/` verificou que ela continua aquela etapa:

- a etapa é do próprio chamador, na mainnet, e com a chave pública compartilhada é nomeada com o seu token de registro (`routeAfter.recordToken`);
- um swap chegou ao ledger, cobrou comissão, comprou o ativo que a etapa seguinte envia, creditou a conta que a assina e entregou pelo menos o que ela envia; um swap cross-chain ainda espera o seu depósito, cobrou comissão, e a ponte de USDT0 paga exatamente o seu endereço de depósito, entregando no máximo o que esse swap recebe;
- a etapa que pagou tem no máximo 30 minutos (`ROUTE_LEG_WINDOW_MS`);
- cada etapa que pagou é continuada uma vez por tipo de etapa (`route_leg`): uma ponte reconstruída a partir da mesma conta com o mesmo número de sequência substitui o seu registro, porque só uma das duas transações pode chegar ao ledger.
- depois de um swap para USDT0, a ponte USDT0 e o swap cross-chain ficam isentos juntos só como uma mesma rota: aberto o swap cross-chain, a ponte tem de pagar o seu endereço de depósito, e um swap cross-chain aberto depois da ponte paga a sua própria comissão.

Qualquer outra coisa é `route_leg_refused` (400, ou 409 quando outra etapa já a continuou), nunca uma cobrança no lugar: quem chama mostrou uma única comissão. Um swap cross-chain reembolsado depois que a ponte de USDT0 pagou o seu depósito deixa essa rota sem comissão.

## Pagamentos privados (valores confidenciais na Stellar)

Um **pagamento privado** é um pagamento cujo valor fica oculto on-chain. Ele é feito na
instância própria da Cosmos Pay do Confidential Token da OpenZeppelin
(`stellar-confidential` 0.8.0): os saldos são commitments de Pedersen, toda
transferência leva uma prova UltraHonk que o token verifica on-chain, e o valor
viaja cifrado para o destinatário e para o auditor. A Cosmos Pay faz o deploy do
registro de auditores desse token, então ela detém a chave de auditor (id 0) de
toda conta registrada nele e lê o valor de toda transferência feita ali. Ninguém
mais que observe o ledger consegue lê-lo.

**Por que o código diz ZK.** Tudo o que uma pessoa lê os chama de pagamentos privados. As rotas, as variáveis, a tabela e os códigos de erro os chamam de pagamentos ZK (`/v1/zk-payments`, `/v1/zk-checkout`, `ZK_PAYMENTS_*`, `zk_payment`, `ZK_PAYMENT_SUCCEEDED`), por causa das provas de conhecimento zero (zero-knowledge) que mantêm o valor privado.

**Por enquanto, somente testnet.** O token encapsula XLM nativo. A mainnet fica
desligada até um operador fazer o deploy lá e configurar `ZK_PAYMENTS_MAINNET_*`:
até lá, `GET /v1/zk-payments/config` com uma chave `prod` responde
`enabled: false`, e um create responde `400 network_unsupported`.

**Comissão: 0,18 % (18 bps) por pagamento**, `ZK_PAYMENT_FEE_BPS` em
`src/zk-payments/zk-payments.constants.ts`, a mesma em todo deploy. Num pagamento
de `amount`, `feeAmount = ceil(amount_in_stroops * 1 / 10000)` stroops, no mínimo
um, e `netAmount = amount - feeAmount`: o comerciante recebe o líquido, a Cosmos
Pay a taxa, e quem paga paga `amount` no total. Um valor cujo líquido seria zero é
recusado (`400 invalid_amount`).

```
merchant: POST /v1/zk-payments (recipient registered on the token)
payer:    GET  /v1/zk-checkout/{id}
          -> confidential transfer of netAmount to the recipient
          -> confidential transfer of feeAmount to the fee account
          POST /v1/zk-checkout/{id}/confirm { paymentTxHash, feeTxHash }
          -> both read back from the chain and decrypted with the auditor key
          -> SUCCEEDED + ZK_PAYMENT_SUCCEEDED webhook
```

**Dois prefixos.** As rotas do comerciante ficam sob `/v1/zk-payments` e exigem API
key; as de quem paga ficam sob `/v1/zk-checkout` e não exigem nenhuma
(`@Public()`, orçamento por endereço de cliente). A separação existe por causa do
gateway: o APISIX serve uma leitura sem chave como rota de prefixo, o que só
funciona quando nada sob o prefixo precisa de chave. A página de conta confidencial
do comerciante (registro, saldo, saque) também não tem sessão, então ela lê os
contratos contra os quais gera as suas provas em
`GET /v1/zk-checkout/config?network=testnet` (ou `public`): o mesmo builder, e a
mesma resposta, que o `GET /v1/zk-payments/config` autenticado. Tudo o que há ali
são dados públicos on-chain; o segredo do auditor nunca sai do servidor.

**O destinatário precisa estar registrado antes.** `POST /v1/zk-payments` lê a
conta confidencial do destinatário pelo RPC do Soroban e recusa um destinatário sem
conta no token, ou registrado sob outro auditor (`400 recipient_not_registered`):
uma transferência para ele falharia on-chain depois de quem paga já ter gastado uma
prova.

**O que o confirm verifica, nesta ordem.** `POST /v1/zk-checkout/{id}/confirm`
relê as duas transações pelo RPC do Soroban e liquida o pagamento somente quando:

1. nenhum dos dois hashes liquidou outro pagamento privado, de qualquer comerciante
   (verificado no banco de dados antes de perguntar qualquer coisa à chain;
   `409 transaction_already_settled`);
2. as duas transações existem (`transaction_not_found`) e tiveram sucesso
   (`transaction_rejected`);
3. cada uma é uma única chamada a `confidential_transfer` no token do pagamento,
   com um único evento `transfer`;
4. as duas fecharam enquanto o pagamento estava aberto: não antes de ele ser criado
   (com um minuto de tolerância para diferença de relógio) e não depois de
   `expiresAt` (`expired`);
5. as duas vêm da mesma conta (`payer_mismatch`);
6. a transferência do pagamento vai para o destinatário, e a da taxa para a conta
   de taxas;
7. cada uma é decifrada com a chave do auditor para exatamente `netAmount` ou
   `feeAmount`, nos dois canais do auditor, e a abertura decifrada corresponde ao
   commitment da transferência (`C_transfer`) que a invocação trazia.

Os passos 3, 6 e 7 respondem `payment_transfer_mismatch` ou `fee_transfer_mismatch`,
conforme a perna em questão. Uma recusa deixa o pagamento em `PENDING`; um confirm
com os mesmos hashes com que um pagamento já foi liquidado devolve esse pagamento
de novo.

**Com taxa do comerciante** (`merchantFee` na criação; veja **Taxa do comerciante**) o
pagador faz uma terceira transferência, de `merchantFee.amount` para
`merchantFee.wallet`, e o confirm recebe o seu hash como `merchantFeeTxHash`:
obrigatório para esse pagamento, recusado para qualquer outro. Ela passa por cada passo
ao lado das outras duas, na mesma ordem; uma divergência responde
`merchant_fee_transfer_mismatch`.

**O confirm não é um oráculo de valores.** Ele é público e decifra o que recebe,
então nunca diz para qual valor algo foi decifrado, e compara os valores por
último: um pagamento criado depois que uma transferência fechou recusa essa
transferência pela janela de tempo, e uma transferência de taxa a partir da própria
conta não pode avalizar a transferência de pagamento de outra pessoa. Mantenha essa
ordem ao alterá-lo.

**Status.** `PENDING` até ser confirmado, depois `SUCCEEDED`. Nada armazena
`EXPIRED`: um pagamento `PENDING` depois de `expiresAt` aparece como `EXPIRED`, em
toda resposta e no filtro da listagem, e ainda pode ser confirmado, porque as
transferências que fecharam antes de `expiresAt` o pagaram. `expiresInMinutes` é 60
por padrão e no máximo sete dias.

**Confirme logo.** O RPC do Soroban guarda as transações por uma janela limitada
(cerca de sete dias no RPC de testnet da SDF); depois dela, o confirm responde
`transaction_not_found`. Um checkout confirma logo depois das transferências.

**Limites.** Create: 30 por minuto por consumidor e endereço de cliente. As
leituras sem chave (`/config` e `/{id}` compartilham um orçamento): 60 por minuto
por endereço de cliente. Confirm: 20 por minuto por endereço de cliente. Cada um
responde `429 rate_limited` com `Retry-After`.

**Deploy:** sirva `/v1/zk-checkout/*` pela rota sem chave do APISIX (sem
`key-auth`), como `/v1/payment-links/*`. Este serviço não envia cabeçalhos CORS
ali; o plugin CORS da rota os adiciona.

### Fazendo o deploy do token de testnet

```bash
npm run zk:deploy-testnet -- --env-file .env --secrets-file .zk-secrets/testnet.json
npm run zk:e2e-testnet
```

`scripts/zk/deploy-testnet.ts` não precisa de build de Rust nem de fundos reais:
com um deployer descartável financiado pelo Friendbot, ele lê os hashes wasm do
registro de auditores e do token vanilla da demo do confidential token a partir das
suas instâncias na testnet, faz o deploy de um novo registro de auditores (admin e
manager: o deployer) com a chave da Cosmos Pay `K_aud = k·H` sob o id 0, faz o
deploy de um novo token vanilla sobre XLM nativo com o verificador da demo (as suas
chaves de verificação v0.8.0 estão registradas, e verificar é público), confere a
paridade de `addr_f`, e registra a conta de taxas no token com uma prova de
registro gerada em Node. Com `--env-file` ele escreve o conjunto
`ZK_PAYMENTS_TESTNET_*` nesse arquivo, e com `--secrets-file` as chaves do operador
(o admin do registro, e o segredo e o escalar de gasto confidencial da conta de
taxas, com os quais se sacam as taxas cobradas) nesse outro; sem eles, imprime os
dois. O servidor não precisa de nenhuma das chaves do operador. Executado de novo,
ele verifica on-chain o conjunto configurado em vez de refazer o deploy;
`--redeploy` faz o deploy de um conjunto novo, o que deixa órfãos todos os
pagamentos feitos no token antigo.

`scripts/zk/e2e-testnet.ts` é a verificação na chain real. Com contas do Friendbot,
ele registra um comerciante e um pagador, cria pagamentos pelo próprio service do
módulo, deposita, faz o merge, faz as duas transferências e confirma pelo próprio
confirm do módulo: um valor errado é recusado, o certo é liquidado, e os hashes não
podem ser reutilizados. Depois paga um com taxa do comerciante: a terceira
transferência vai para uma terceira conta registrada, e o confirm só o liquida com os
três hashes.

**A testnet é resetada** a cada poucos meses, e os seus contratos junto: rode o
deploy de novo depois de um reset. O verificador que ele reutiliza é o da demo; se
ele sumir, o deploy falha até existir um verificador com as chaves v0.8.0 e o
script apontá-lo.

### Rotas de pagamentos privados

| Rota | Scope | Finalidade |
| --- | --- | --- |
| `GET /v1/zk-payments/config` | `payments:read` | A rede da chave: token, registros, id do auditor, comissão, conta de taxas |
| `POST /v1/zk-payments` | `payments:write` | Criar um pagamento para um comerciante registrado; aceita `Idempotency-Key` |
| `GET /v1/zk-payments` | `payments:read` | Os pagamentos privados do consumidor, filtrados pelo status como ele aparece agora |
| `GET /v1/zk-payments/{id}` | `payments:read` | Um pagamento, como o seu dono o vê |
| `GET /v1/zk-checkout/config` | nenhum, `@Public()` | A mesma configuração para `?network=testnet` ou `public`, para uma página sem chave |
| `GET /v1/zk-checkout/{id}` | nenhum, `@Public()` | Um pagamento como quem paga o vê: o que transferir, para quem, em quais contratos |
| `POST /v1/zk-checkout/{id}/confirm` | nenhum, `@Public()` | Liquidá-lo com as duas transferências (três com taxa do comerciante), verificadas on-chain |

## Aliases — handles de pagamento reivindicáveis

Um alias permite que um pagador digite `emanuel250` em vez de `GA5ZSE…`. O pagador
confia nesse nome logo antes de enviar dinheiro, então as regras abaixo são rígidas:
um erro significa um pagamento para a conta errada.

### Reivindicado provando o controle de uma chave, não pedindo

```
wallet ──1. POST /v1/aliases/challenges {name, address, network} ──▶ nonce + the EXACT message to sign
wallet ──2. signs SHA-256(domain ‖ 0x00 ‖ uint32be(length) ‖ message) with that address's key
wallet ──3. POST /v1/aliases {name, email, nonce, signature} ────────▶ alias bound to the calling consumer
```

- **Assine exatamente a mensagem que o serviço retorna.** Não a reconstrua no
  cliente.
- **A assinatura cobre um digest com tag de domínio, nunca uma transação.** Nada do
  que é assinado neste fluxo pode ser enviado à rede, e o domínio
  (`Cosmos Pay alias claim v1`) é exclusivo desta funcionalidade, então uma
  assinatura obtida por outro dapp não pode ser usada como reivindicação.
- **O propósito está dentro dos bytes assinados** (`CLAIM`, `ADD_ADDRESS`,
  `RECOVER`), então uma assinatura coletada para adicionar um endereço não pode ser
  reutilizada para concluir uma recuperação.
- **O endereço vem do challenge, não do corpo da reivindicação.** A reivindicação não
  tem campo de endereço, então ninguém consegue assinar por um endereço e registrar
  outro.
- **Os challenges são de uso único e duram cinco minutos.** A assinatura é verificada
  *antes* de o challenge ser consumido, então uma assinatura inválida não consegue
  consumir o nonce de outra pessoa, e consumi-lo é um compare-and-swap.
- **Uma corrida é decidida pelo índice único em `alias.name`**, e não por uma
  verificação prévia; o perdedor recebe `409 alias_taken`.

### O que um handle pode ser

`a-z` minúsculo, `0-9` e `_` (nunca em nenhuma das pontas), de 3 a 32 caracteres,
convertido para minúsculas antes de a unicidade ser decidida. Sem Unicode: o conjunto
de homóglifos é ilimitado, e nenhuma normalização torna um `а` cirílico seguro de
exibir ao lado de um valor. Também são recusadas: palavras reservadas (`admin`,
`support`, `cosmospay`, `stellar`, …) e qualquer coisa que pareça uma conta Stellar
(`g` ou `m` seguido de 20 ou mais caracteres base32). A regra está em
`src/aliases/alias-name.ts`.

### Muitos endereços, um nome

Um alias aponta para até 20 endereços em várias redes — um celular, um desktop, uma
cold wallet, testnet — com exatamente um primário por rede, garantido por um índice
único parcial. Adicionar um endereço exige **duas** provas: quem chama é dono do
alias, e o novo endereço assina o seu próprio challenge `ADD_ADDRESS`. O último
endereço restante não pode ser removido (libere o alias em vez disso), e um consumer
pode ter no máximo 25 aliases.

Um alias `SUSPENDED` (um bloqueio imposto por um operador) não resolve para nada.

### A recuperação passa pelo e-mail, enviado por este serviço

Uma reivindicação registra um e-mail de recuperação para que perder uma chave não
signifique perder o nome. A recuperação funciona assim:

1. A wallet (qualquer chave com `payments:write`, inclusive a chave pública
   compartilhada) chama `POST /v1/aliases/:name/recovery {email}`. A resposta é
   sempre `{ accepted: true }`, coincidam ou não o identificador e a caixa de e-mail;
   se coincidirem, este serviço **envia por e-mail** um token de uso único (30
   minutos, armazenado só como SHA-256) para a caixa registrada. O token nunca aparece
   numa resposta.
2. O usuário obtém um desafio `RECOVER` para a nova chave e chama
   `POST /v1/aliases/:name/recovery/complete {token, address, network, nonce, signature}`
   com a sua própria API key. As duas provas são necessárias: o token prova a caixa de
   e-mail e a assinatura prova a chave.
3. A propriedade passa para o consumer que chama e **todos os endereços anteriores são
   removidos**, então quem tiver as chaves antigas deixa de receber pagamentos.

Iniciar uma recuperação é aberto a qualquer um porque o token só chega à caixa de
e-mail: tudo o que um estranho consegue é fazer o dono receber um e-mail. Isso é
limitado duas vezes — 5 inícios a cada 10 minutos por endereço (`429 rate_limited`), e
no máximo um e-mail por alias por minuto, peça quem pedir (uma repetição dentro desse
minuto responde igual e não envia nada). Um deploy sem remetente de e-mail responde
`503 misconfigured`. Um alias suspenso não pode ser recuperado.

Um token de recuperação pode ser apresentado **cinco** vezes. Uma apresentação cujo
challenge ou assinatura falhe ainda consome uma tentativa, e a sexta é recusada; o
dono pode iniciar outra recuperação. Um token que não corresponde a nenhuma
recuperação ativa desse alias recebe o mesmo `400 alias_recovery_invalid` e não muda
nada, de modo que ninguém consegue queimar a recuperação de um dono enviando lixo.
`POST /v1/aliases/:name/recovery/complete` permite 10 chamadas e
`POST /v1/aliases/challenges` 30 chamadas a cada 10 minutos, por consumer e
endereço do cliente (`429 rate_limited`).

Challenges e recuperações expirados são apagados um dia depois de expirarem pelo
`AliasChallengeSweeperService` (de hora em hora, uma réplica por ciclo).

### Endereços em Solana e Monad

Um alias pode apontar para contas Solana e Monad além das Stellar.
`POST /v1/aliases/challenges`, `POST /v1/aliases/{name}/addresses` e
`POST /v1/aliases/{name}/recovery/complete` aceitam um `chain` opcional; a mensagem
do desafio passa a ter uma linha `chain:`, que prende a assinatura àquela chain. A
Stellar continua assinando o digest emoldurado; a Solana assina o texto do desafio
com ed25519, a Monad com `personal_sign` do EIP-191. O endereço padrão é por chain e
rede, então adicionar um endereço Solana nunca rebaixa um Stellar.
`GET /v1/aliases/resolve/{name}` resolve na Stellar a menos que `?chain=` nomeie
outra chain — uma wallet que não pede nenhuma nunca recebe um endereço que não
consegue pagar — e `GET /v1/aliases/by-address/{address}` deduz a chain pelo formato
do próprio endereço. Um endereço Monad é gravado e comparado em sua grafia EIP-55.

Os endereços da Arc funcionam como os da Monad (`chain: arc`, EIP-191, EIP-55). Um endereço sozinho não distingue a Arc da Monad, então `by-address` sem `?chain=` lê um endereço `0x` como Monad: passe `?chain=arc` para buscá-lo na Arc.

### Rotas

| Método | Caminho | Escopo | Descrição |
| ------ | ------- | ------ | --------- |
| GET | `/v1/aliases/resolve/:name` | `payments:read` · chave pública | Os endereços para os quais um alias resolve (`?network=` filtra) |
| GET | `/v1/aliases/availability/:name` | `payments:read` · chave pública | Se um handle pode ser reivindicado e, se não, por quê |
| GET | `/v1/aliases/by-address/:address` | `payments:read` · chave pública | Os aliases que apontam para um endereço |
| POST | `/v1/aliases/challenges` | `payments:write` | Um nonce e a mensagem exata a assinar |
| POST | `/v1/aliases` | `payments:write` | Reivindicar um alias com uma assinatura |
| GET | `/v1/aliases` | `payments:read` | Os aliases de quem chama |
| POST | `/v1/aliases/:name/addresses` | `payments:write` | Adicionar um endereço, assinado por esse endereço |
| DELETE | `/v1/aliases/:name/addresses/:addressId` | `payments:write` | Remover um endereço |
| DELETE | `/v1/aliases/:name` | `payments:write` | Liberar o alias |
| POST | `/v1/aliases/:name/recovery` | `payments:write` | Iniciar uma recuperação → o token é enviado por e-mail ao dono |
| POST | `/v1/aliases/:name/recovery/complete` | `payments:write` | Concluir uma recuperação com o token e a assinatura da nova chave |

## BlindPay — onramp / offramp / KYC (fiat ⇄ stablecoin)

> **Um plugin nativo.** Tudo nesta seção é o plugin `blindpay`
> (`src/native-plugins/blindpay/`), servido só quando `PLUGINS_ENABLED` lista
> `blindpay`; veja *Plugins nativos: BlindPay e DeFindex*. A BlindPay liquida em
> Stellar, Solana, chains EVM (Ethereum, Base, Arbitrum, Polygon) e Tron; **a Monad
> não é uma rede da BlindPay**, então nela não há rampa fiat de entrada nem de saída.

Além dos payment intents on-chain, o serviço integra o
[BlindPay](https://www.blindpay.com/docs) para movimentar dinheiro entre **fiat e
stablecoins**: entrada (**onramp / payin**), saída (**offramp / payout**) e o **KYC**
obrigatório (os *receivers* do BlindPay) por trás de ambos. Rodamos **uma instância
BlindPay da plataforma por ambiente de API key** — produção para keys `prod`
(`BLINDPAY_API_KEY` + `BLINDPAY_INSTANCE_ID`), desenvolvimento para keys `dev` (as
variáveis `_DEV`); todo receiver/carteira/conta bancária/payin/payout é espelhado no nosso
Postgres e **vinculado ao consumer do APISIX que chama**, então cada integrador só vê
os seus próprios registros. O serviço **nunca guarda chaves de blockchain** — o
offramp retorna o artefato a assinar (contrato EVM `approve` / XDR Stellar) e aceita
de volta a tx assinada, exatamente como os payment intents.

As mudanças de estado são sincronizadas a partir dos **webhooks Svix** do BlindPay
(verificados sobre o corpo bruto) e **reemitidas** para os endpoints de webhook do
próprio integrador como novos tipos de evento (`RECEIVER_UPDATED`, `PAYIN_*`,
`PAYOUT_*`) pelo dispatcher existente.

**Um payin ou payout é registrado antes de o BlindPay ser chamado para criá-lo.**
`POST /v1/onramp/payins` e `POST /v1/offramp/payouts` primeiro gravam uma linha em
`pending_provider` com a cotação e sua chave de execução, depois chamam o BlindPay
com essa chave como `Idempotency-Key` e por fim preenchem o id do provedor. Um
timeout, ou uma gravação que falha depois da chamada, deixa portanto uma linha, e não
um pagamento que ninguém aqui conhece: repetir o mesmo create com a mesma cotação
reutiliza a linha e repete a chave, e o webhook do BlindPay preenche a linha pelo
`quote_id`. As leituras do tenant omitem essas linhas até que tenham um id do
provedor. Uma que continua sem id depois de uma hora passa a `provider_unconfirmed`
e é registrada no log para um operador — nada reenvia o create, porque quem chamou
pode ter pago com outra cotação nesse meio-tempo. Uma recusa do BlindPay (qualquer
4xx exceto 408 e 409) remove a linha.

**Um webhook que não corresponde a nenhuma linha não é descartado.** Um evento de
payin ou payout é atribuído pela cotação que executou — ao consumer que a emitiu — e
o espelho é criado ou reparado ali. Um evento que ainda assim não pode ser atribuído
é confirmado mas fica aberto, e o reconciliador do BlindPay (ativo com
`OBSERVER_ENABLED`, uma vez por minuto, em uma réplica por vez) o relê do BlindPay
durante sete dias, registrando seu `svix-id` a cada tentativa sem sucesso para que a
entrega possa ser reenviada pelo painel do Svix. O mesmo reconciliador relê os
payins e payouts abertos cujos webhooks pararam de chegar e repara seu status.
`PAYIN_COMPLETED` e `PAYOUT_COMPLETED` saem uma única vez por payin ou payout, qualquer
que seja o caminho que veja a conclusão primeiro — o webhook, um reenvio com um
`svix-id` novo ou o reconciliador.

| Método | Caminho                                               | Escopo         | Descrição |
| ------ | ----------------------------------------------------- | -------------- | --------- |
| POST   | `/v1/kyc/receivers`                                   | `kyc:write`    | Criar um receiver (iniciar KYC/KYB) |
| GET    | `/v1/kyc/receivers` · `/:id`                          | `kyc:read`     | Listar / consultar (a consulta atualiza o status de KYC) |
| PATCH  | `/v1/kyc/receivers/:id`                               | `kyc:write`    | Atualizar um receiver (uma vez no BlindPay, campos de identidade exigem uma key elevada) |
| DELETE | `/v1/kyc/receivers/:id`                               | `kyc:write`    | Excluir um receiver |
| POST   | `/v1/kyc/upload`                                      | `kyc:write`    | Enviar um documento de KYC → `file_url` |
| GET    | `/v1/kyc/rails` · `/v1/kyc/bank-details?rail=`        | `kyc:read`     | Catálogo de rails / campos obrigatórios |
| POST   | `/v1/kyc/receivers/:id/wallets`                       | `kyc:write`    | Registrar uma carteira de blockchain |
| GET    | `/v1/kyc/receivers/:id/wallets/sign-message`          | `kyc:read`     | Mensagem a assinar (fluxo EOA seguro) |
| POST   | `/v1/kyc/receivers/:id/bank-accounts`                 | `kyc:write`    | Adicionar uma conta bancária fiat (qualquer rail) |
| POST   | `/v1/onramp/quotes`                                   | `onramp:write` | Cotar um payin (expira em ~5 min) |
| POST   | `/v1/onramp/payins`                                   | `onramp:write` | Criar um payin → instruções de pagamento |
| GET    | `/v1/onramp/payins` · `/:id`                          | `onramp:read`  | Listar / consultar (a consulta atualiza o status) |
| POST   | `/v1/onramp/trustline`                                | `onramp:write` | Montar um XDR de trustline Stellar não assinado |
| POST   | `/v1/onramp/receivers/:id/virtual-accounts`           | `onramp:write` | Criar uma conta virtual |
| POST   | `/v1/offramp/quotes`                                  | `offramp:write`| Cotar um payout (EVM → contrato `approve`) |
| POST   | `/v1/offramp/payouts/authorize`                       | `offramp:write`| Montar a tx de payout Stellar/Solana não assinada |
| POST   | `/v1/offramp/payouts`                                 | `offramp:write`| Criar um payout a partir de uma cotação |
| GET    | `/v1/offramp/payouts` · `/:id`                        | `offramp:read` | Listar / consultar (a consulta atualiza o status) |
| POST   | `/v1/offramp/payouts/:id/documents`                   | `offramp:write`| Anexar um documento de compliance |
| POST   | `/v1/blindpay/webhooks`                               | _público_      | Webhook de entrada do BlindPay (Svix) |

Os valores são **inteiros em unidades menores** (por exemplo, `$123.45` → `12345`).
Configure o webhook no dashboard do BlindPay para `<gateway>/v1/blindpay/webhooks` e
defina `BLINDPAY_WEBHOOK_SECRET` com o segredo de assinatura desse endpoint — o
valor `whsec_…` completo. O boot falha quando a sua chave decodifica para menos de
24 bytes, e o verificador recusa essa chave de qualquer forma: base64 inválido
decodifica para uma chave vazia, e qualquer um consegue assinar com ela. Deixe as
variáveis `BLINDPAY_*` em branco para desativar a funcionalidade: essas rotas passam a
retornar `503` `misconfigured`, assim como o webhook de entrada enquanto
`BLINDPAY_WEBHOOK_SECRET` não estiver definido. Veja `.env.example`.

**Uma key `dev` nunca chega à instância de produção.** O ambiente da key escolhe a
instância do BlindPay do mesmo jeito que escolhe a rede Stellar, e cada linha
espelhada registra a instância de onde veio, então as keys `dev` e `prod` de um
tenant — um mesmo consumer — veem receivers, carteiras, contas bancárias, cotações,
payins e payouts separados. Sem instância de desenvolvimento configurada, as rotas do
BlindPay respondem `503` `misconfigured` às keys `dev`. Aponte os webhooks do
dashboard das duas instâncias para o mesmo `<gateway>/v1/blindpay/webhooks` e defina
`BLINDPAY_WEBHOOK_SECRET_DEV` para a de desenvolvimento: o segredo com que uma
entrega é verificada é o que diz qual instância a enviou.

**A identidade é revisada antes de chegar ao BlindPay, inclusive nas edições.** Até um
receiver ser habilitado, um `PATCH` que toca dados de KYC o devolve para
`pending_review`. Depois que ele existe no BlindPay, uma key de tenant só pode mudar
`external_id` e `image_url`; qualquer outro campo é `403` `kyc_review_required`, a
menos que a key seja elevada (`X-Consumer-Role: admin`), porque esse `PUT` reescreve
a identidade diretamente no provedor.

**Uma aprovação fica presa ao dossiê que foi revisado.** A leitura de um receiver traz
`dossierVersion`, que conta cada edição dos dados de KYC enviados. Devolva esse valor
como `expected_version` ao aprovar e um dossiê que mudou desde que você o leu vira
`409 kyc_state_invalid`, em vez da aprovação de dados que ninguém viu — uma edição
deixa o status em `pending_review`, então a aprovação sozinha não tinha como perceber.
O que foi aprovado fica em `reviewedVersion`, e
`POST /v1/kyc/receivers/:id/enable` se recusa a criar o receiver no BlindPay enquanto
os dois forem diferentes.

**As rotas de fiat têm orçamentos.** Toda escrita que o provedor guarda é limitada por
consumer e endereço do cliente, e toda rota apoiada no BlindPay conta também contra um
teto por consumer de **60 requisições ao provedor por minuto**: uma única instância
atende todos os tenants da chave, então um tenant em loop nas cotações derruba os
payins dos outros. Passar do orçamento é `429 rate_limited` com `Retry-After`.

| Rota | Orçamento (por consumer + endereço do cliente) |
| ---- | --------------------------------------------- |
| `POST /v1/kyc/upload` | 20 a cada 10 min |
| `POST /v1/kyc/terms-of-service` | 10 a cada 10 min |
| `POST /v1/onramp/quotes` · `POST /v1/offramp/quotes` | 30 por minuto, buckets separados |
| `POST /v1/onramp/payins` | 10 por minuto |
| `POST /v1/offramp/payouts/authorize` · `POST /v1/offramp/payouts` | 10 por minuto, compartilhado |
| `POST /v1/offramp/payouts/:id/documents` | 20 a cada 10 min |
| `POST /v1/onramp/trustline` | 20 por minuto |

### As URLs de redirecionamento do KYC ficam em allow-list por consumer

O fluxo de termos de serviço envia o usuário ao BlindPay e de volta para uma
`redirect_url` fornecida pelo integrador. Para evitar um open redirect, toda
`redirect_url` passa por duas verificações:

| Camada | Regra | Onde |
| ------ | ----- | ---- |
| Formato | uma URL `https` absoluta sem credenciais embutidas (`user:pass@`), sem fragmento (`#…`) e sem barra invertida, espaços ou caracteres de controle | `@IsRedirectUrl()` em todo DTO que traz uma, e de novo na camada de serviço |
| Host | na allow-list **do consumer que chama** — o host exato, ou um subdomínio em um limite de label (`app.acme.com` corresponde a `acme.com`; `evilacme.com` não) | `KYC_REDIRECT_URL_WHITELIST`, aplicado na camada de serviço |

```
KYC_REDIRECT_URL_WHITELIST={"cosmos_acme":["acme.com","app.acme.com"]}
```

As regras de formato são o que dá valor à verificação de host. Uma barra invertida é
lida como `/` dentro da autoridade por um parser WHATWG e como parte do userinfo por
outros, então `https://app.acme.com\@evil.test` tem duas leituras honestas e este
serviço não é o último a lê-la — o valor vai ao BlindPay, volta em uma página
hospedada e termina em um navegador. Espaços e caracteres de controle são da mesma
categoria, um fragmento engole o `?tos_id=` que o provedor acrescenta, e credenciais
movem o host para o outro lado do `@`.

Ela é **fail-closed**: um consumer sem entrada não pode usar redirecionamento algum, e
um host com ponto final ou em forma IDN é recusado em vez de normalizado. Toda rota
que recebe uma `redirect_url` a verifica, incluindo a aprovação pelo admin, que usa a
lista do próprio consumer do receiver. Um esquema ou host recusado resulta em `400`.

## Pagamentos protegidos (Trustless Work)

> **Um plugin nativo.** Tudo nesta seção é o plugin `trustless-work`
> (`src/native-plugins/trustless-work/`), servido só quando `PLUGINS_ENABLED` lista
> `trustless-work`. Somente Stellar, somente USDC (o emissor que o registro de
> ativos endossa na rede da key). A Trustless Work chama o seu contrato de escrow;
> este serviço, as suas rotas e os seus webhooks o chamam de pagamento protegido.

Um pagamento protegido retém o dinheiro do comprador até o pedido ser entregue. O
comerciante o cria (`POST /v1/protected-payments`) e envia ao comprador o seu
`checkoutUrl`, o checkout hospedado em `<payments origin>/protected/<id>`. Na
primeira vez que o comprador inicia o depósito, este serviço faz o deploy na Stellar
de um contrato V1 de liberação única (single-release) da
[Trustless Work](https://www.trustlesswork.com), assinado e pago pela chave da
plataforma da Cosmos Pay, e entrega ao comprador o depósito em USDC para assinar. A
partir daí o dinheiro só se move on-chain: o comerciante marca o pedido como
enviado com evidência de rastreio, o aprovador confirma a entrega, quem assina a
liberação libera os fundos para o comerciante, e qualquer uma das partes pode, em
vez disso, abrir uma disputa. Este serviço nunca guarda o dinheiro e nunca assina
por uma parte: ele constrói cada transação pela API da Trustless Work, verifica que
o envelope é exatamente a chamada pedida, o registra e só retransmite uma cópia
assinada de uma transação registrada.

### Como funciona

```
CREATED --fund (the deploy)--> AWAITING_FUNDING --deposit--> FUNDED --ship--> SHIPPED
        --approve--> APPROVED --release--> RELEASED
FUNDED | SHIPPED | APPROVED --dispute--> DISPUTED --resolve--> RESOLVED
CREATED | AWAITING_FUNDING --funding window passes--> EXPIRED
CREATED | AWAITING_FUNDING --merchant cancels--> CANCELLED
```

- **O comprador fica vinculado no deploy.** O comerciante pode indicar
  `buyerAddress` na criação (o típico em B2B); caso contrário, fica vinculada a
  primeira conta que deposita. O deploy acontece uma vez por pagamento, e só depois
  que o Horizon mostra que o comprador tem o valor em USDC e que o comerciante tem
  trustline de USDC. Um comprador diferente depois disso recebe
  `409 protected_payment_buyer_mismatch`.
- **Todo envelope é verificado antes de ser registrado ou assinado**
  (`trustless-work-envelope.ts`): sem memo, limites de tempo de até 15 minutos, uma
  taxa dentro de `TRUSTLESS_WORK_MAX_FEE_STROOPS`, uma única chamada ao próprio
  contrato do pagamento com exatamente os argumentos pedidos, e uma única entrada de
  autorização, a de quem assina, sem nada abaixo dela (sob um depósito, só a
  transferência de USDC do comprador para o contrato). Um deploy precisa inicializar
  o contrato com exatamente os papéis, o valor, a taxa e o contrato de USDC
  esperados e um único marco (milestone) não aprovado, e o id do contrato em que o
  comprador paga é derivado do deployer e do salt que a plataforma assinou, nunca
  tirado da resposta da Trustless Work. Uma recusa é registrada no log e respondida
  com `502 provider_error`.
- **Um submit só retransmite o que foi construído aqui**, para esse pagamento, a sua
  rede e o próprio endereço de quem chama, antes de expirar, e uma única vez: a
  resposta é guardada e todo reenvio a devolve, como no DeFindex.
- **A chain é a fonte da verdade.** A Trustless Work não tem webhooks, então uma
  tarefa de sincronização (ativa com `OBSERVER_ENABLED`, a cada 30 segundos) relê
  os contratos abertos pela Trustless Work, conferidos on-chain, e leva cada
  pagamento ao estado que o seu contrato mostra; as rotas de submit o movem de forma
  otimista quando a Trustless Work responde `SUCCESS`. Cada passo emite o seu
  webhook uma única vez, seja quem for que o veja primeiro, e
  `PROTECTED_PAYMENT_RELEASED`, `_RESOLVED`, `_EXPIRED` e `_CANCELLED` são eventos
  terminais duráveis.
- **As rotas do comprador não exigem API key.** `/v1/protected-payment-links/{id}`
  é `@Public()`, como `/v1/payment-links/{id}`: o id (um uuid) é a capacidade, toda
  rota tem orçamento por endereço de cliente, e a resposta é a projeção do
  comprador, nunca a conta do comerciante nem o seu `reference`. Nada que o id
  sozinho desbloqueia move dinheiro: todo envelope que ele constrói é para o
  comprador vinculado assinar, o deploy acontece uma vez, e uma disputa que a
  plataforma abre por um comprador sem papel no contrato exige a assinatura do
  comprador sobre `disputeChallenge`.

### Modelos de liberação

| `releaseModel` | Aprova a entrega | Libera os fundos | Notas |
| --- | --- | --- | --- |
| `BUYER_RELEASES` | comprador | comprador | Pagamento na entrega: o comprador confirma o recebimento e libera (duas assinaturas na V1) |
| `MERCHANT_RELEASES` | comerciante | comerciante | O comerciante aprova e libera quando envia. O comprador não tem papel no contrato, então a chave da plataforma abre a disputa dele assim que o comprador assina `disputeChallenge` |
| `BUYER_APPROVES_MERCHANT_RELEASES` | comprador | comerciante | O comprador confirma o recebimento, o comerciante recebe o dinheiro |

Em todos os modelos, o comerciante é o prestador do serviço (service provider) e o
recebedor (receiver), o papel de plataforma é a conta da plataforma da Cosmos Pay,
e o resolvedor de disputas segue a política de prazo.

### Políticas de prazo

O comerciante define `deliveryWindowHours` (de 1 a 2160); o prazo de entrega é o
momento do depósito mais essa janela. Quando ele vence num pagamento que ainda tem
os fundos depositados e não foi liberado, disputado nem resolvido:

| `deadlinePolicy` | Resolvedor de disputas | Ao vencer o prazo |
| --- | --- | --- |
| `MANUAL_REVIEW` | o endereço de ops (`TRUSTLESS_WORK_OPS_RESOLVER_*`), cuja chave nunca está neste servidor | `deadlinePassedAt` é definido e `PROTECTED_PAYMENT_DEADLINE_PASSED` é emitido; as partes ainda podem aprovar, liberar ou disputar, e a equipe de ops resolve uma disputa com `POST /v1/admin/protected-payments/{id}/resolve`, assinando-a numa carteira |
| `REFUND_BUYER` | a chave do resolvedor automático (`TRUSTLESS_WORK_RESOLVER_SECRET_*`) | a tarefa de prazo abre uma disputa com a chave da plataforma e então resolve o saldo inteiro para o comprador com a chave do resolvedor |
| `RELEASE_MERCHANT` | a chave do resolvedor automático | o mesmo, resolvendo o saldo inteiro para o comerciante |

A tarefa de prazo nunca resolve uma disputa que uma parte abriu: a equipe de ops a
decide pela rota de admin (num pagamento com política automática, o servidor então
assina com a chave do resolvedor). Uma resolução só paga o próprio comprador e o
próprio comerciante do pagamento, em partes que somam o saldo do contrato. Uma
política automática é recusada na criação (`503 misconfigured`) quando a rede não
tem chave de resolvedor, e `MANUAL_REVIEW` quando não tem endereço de ops. Um
pagamento em que ninguém depositou expira depois de `fundingWindowHours` (padrão
72), e o comerciante pode cancelá-lo antes disso.

### Chaves e os seus riscos

| Variável (por rede, `_TESTNET` / `_MAINNET`) | O que é | Se vazar |
| --- | --- | --- |
| `TRUSTLESS_WORK_API_KEY_*` | A API key da Trustless Work (`x-api-key`); vazia, toda rota de pagamento protegido nessa rede responde `503 misconfigured` | Alguém gasta a cota da Trustless Work do deploy (50 requisições por minuto) |
| `TRUSTLESS_WORK_PLATFORM_SECRET_*` | A conta da plataforma da Cosmos Pay: assina todo deploy (e paga o seu XLM) e as disputas que a plataforma abre, e recebe a taxa da plataforma | O seu XLM e as taxas acumuladas nela; junto com a chave do resolvedor, veja abaixo |
| `TRUSTLESS_WORK_RESOLVER_SECRET_*` | O resolvedor automático das políticas `REFUND_BUYER` e `RELEASE_MERCHANT` | Junto com a chave da plataforma, todo pagamento com fundos depositados e política automática |
| `TRUSTLESS_WORK_OPS_RESOLVER_*` | Só um endereço: a equipe de ops assina as resoluções de `MANUAL_REVIEW` numa carteira | Nada neste servidor |

- **Um par vazado de chave da plataforma e chave do resolvedor pode esvaziar todo
  pagamento com fundos depositados e política automática:** a plataforma abre uma
  disputa, e o contrato deixa o resolvedor pagar a qualquer endereço. O código só
  resolve para o próprio comprador e o próprio comerciante do pagamento, mas essa é
  uma proteção do código, não da chave. Os pagamentos `MANUAL_REVIEW` não ficam
  expostos: a chave do seu resolvedor não está no servidor. Guarde as duas chaves
  num cofre de segredos, e fixe `TRUSTLESS_WORK_DEPLOYER_CONTRACT_*` e
  `TRUSTLESS_WORK_CONTRACT_WASM_HASH_*` assim que o primeiro deploy na testnet os
  registrar no log. Na mainnet os dois valores são obrigatórios: sem eles o plugin
  não inicia.
- **A taxa da plataforma se acumula numa chave quente (hot key).** O contrato paga
  a parte da Cosmos Pay à conta da plataforma em toda liberação e resolução:
  transfira-a regularmente para armazenamento frio (cold storage). Essa conta
  precisa ter trustline de USDC, ou toda liberação e resolução falha.
- O boot recusa uma rede cuja API key e chave da plataforma não estejam definidas
  juntas, um segredo que não pode ser interpretado, e uma mesma conta em dois dos
  três papéis (o contrato nunca deixa um resolvedor de disputas abrir uma disputa).

### Taxas

Um pagamento protegido custa **1,95%**: a taxa fixa de 0,30% da Trustless Work,
gravada no código do seu contrato, mais o `TRUSTLESS_WORK_PLATFORM_FEE_BPS` da
Cosmos Pay (padrão 165, 1,65%), que o contrato guarda por pagamento. O contrato
desconta as duas on-chain, cada uma arredondada para baixo, do que ele paga: da
liberação ao comerciante e de cada parte de uma resolução de disputa, então **um
reembolso também chega ao comprador descontado de 1,95%**. Exemplo prático, um
pagamento de 100 USDC:

| Passo | USDC |
| --- | --- |
| O comprador deposita | 100 |
| Taxa da Trustless Work (0,30%) | 0,30 |
| Taxa da Cosmos Pay (1,65%) | 1,65 |
| O comerciante recebe na liberação | 98,05 |
| Um reembolso total chega ao comprador | 98,05 |
| Uma resolução 60 / 40 paga ao comprador / ao comerciante | 58,83 / 39,22 |

O XLM do deploy é pago pela plataforma; cada parte paga a taxa de rede das
transações que assina. Toda resposta mostra a divisão em `fees` (`trustlessWorkBps`,
`platformBps`, `totalBps`, `merchantReceives`).

### Rotas de pagamentos protegidos

| Método | Caminho | Finalidade |
| ------ | ------- | ---------- |
| POST | `/v1/protected-payments` | Criar (ainda sem ação na chain), com `Idempotency-Key` |
| GET | `/v1/protected-payments` | Os pagamentos da key na sua rede |
| GET | `/v1/protected-payments/{id}` | Um pagamento, com `checkoutUrl` e `fees` |
| POST | `/v1/protected-payments/{id}/ship` | Construir a marcação de enviado com a `evidence` de rastreio |
| POST | `/v1/protected-payments/{id}/approve` | Construir a aprovação do comerciante (`MERCHANT_RELEASES`) |
| POST | `/v1/protected-payments/{id}/release` | Construir a liberação do comerciante |
| POST | `/v1/protected-payments/{id}/dispute` | Construir a disputa do comerciante |
| POST | `/v1/protected-payments/{id}/cancel` | Cancelar um pagamento em que ninguém depositou |
| POST | `/v1/protected-payments/submit` | Retransmitir uma transação assinada pelo comerciante e construída aqui |
| GET | `/v1/protected-payment-links/{id}` | A visão do comprador, sem API key |
| POST | `/v1/protected-payment-links/{id}/fund` | Deploy (primeira chamada) e construção do depósito do comprador |
| POST | `/v1/protected-payment-links/{id}/approve` | Construir a confirmação de entrega do comprador |
| POST | `/v1/protected-payment-links/{id}/release` | Construir a liberação do comprador (`BUYER_RELEASES`) |
| POST | `/v1/protected-payment-links/{id}/dispute` | A disputa do comprador: para assinar, ou aberta pela plataforma |
| POST | `/v1/protected-payment-links/{id}/submit` | Retransmitir uma transação assinada pelo comprador e construída aqui |
| GET | `/v1/admin/protected-payments` | Console da plataforma: os pagamentos protegidos de todos os tenants |
| POST | `/v1/admin/protected-payments/{id}/resolve` | Console da plataforma: resolver uma disputa |
| POST | `/v1/admin/protected-payments/{id}/submit` | Console da plataforma: retransmitir a resolução da carteira de ops |

## On-ramp e off-ramp P2P (El Dorado)

> **Um plugin nativo.** Tudo nesta seção é o plugin `eldorado`
> (`src/native-plugins/eldorado/`), servido apenas quando `PLUGINS_ENABLED` inclui `eldorado`.
> Suas rotas, seus erros e o contrato publicado chamam a El Dorado de "o mercado P2P":
> os clientes não sabem sobre o que o Cosmos Pay é construído.

Um comprador paga moeda local (uma transferência bancária na Argentina, PIX, Nequi, Yape, Zelle e mais) a um vendedor do mercado P2P da [El Dorado](https://eldorado.io) e recebe um token em qualquer rede que o mercado liste (na mainnet, onze em 2026-11-05: Arbitrum, Ethereum, Base, Optimism, Polygon, BNB Chain, Avalanche, Celo, World Chain, Unichain e Blast, com milhares de tokens entre elas). A etapa P2P é liquidada em uma stablecoin em USD, e o widget a troca e a leva por ponte até o token pedido. Este serviço nunca guarda o dinheiro nem assina nada: lê o mercado, cota uma ordem e abre uma sessão, que é o widget hospedado do mercado com a ordem preenchida e o destinatário fixo. O comprador entra no mercado, verifica sua identidade e paga lá.

| Método | Rota | Scope | Para quê |
| --- | --- | --- | --- |
| GET | `/v1/onramp/p2p/market` | `onramp:read` | Moedas, métodos de pagamento, preço de compra e mínimo, as redes (cada uma com sua quantidade de tokens) e o token com que um formulário começa (a chave pública compartilhada pode ler) |
| GET | `/v1/onramp/p2p/tokens` | `onramp:read` | Os tokens de uma rede, por páginas, os mais negociados primeiro, buscados por símbolo ou endereço (a chave pública compartilhada pode ler) |
| POST | `/v1/onramp/p2p/quotes` | `onramp:write` | Uma cotação firme, com taxas e a troca incluídas; precisa dos ids de integrador |
| GET | `/v1/onramp/p2p/sessions` | `onramp:read` | As sessões do consumer na rede da chave |
| POST | `/v1/onramp/p2p/sessions` | `onramp:write` | Registra uma ordem e responde seu `widgetUrl` |
| GET | `/v1/onramp/p2p/sessions/{id}` | `onramp:read` | Uma delas |
| POST | `/v1/onramp/p2p/payment-requests` | `onramp:write` | Uma cobrança em moeda local mostrada como QR, paga ao seu próprio endereço (a chave pública compartilhada pode criar uma) |
| GET | `/v1/onramp/p2p/payment-requests` | `onramp:read` | As cobranças do consumer na rede da chave |
| GET | `/v1/onramp/p2p/payment-requests/{id}` | `onramp:read` | Uma delas, e se foi paga |
| POST | `/v1/onramp/p2p/payment-requests/{id}/cancel` | `onramp:write` | Impede que uma cobrança aberta seja paga |
| GET | `/v1/payment-links/fiat/{id}` | nenhum (`@Public()`) | A cobrança como quem paga a vê: valor, estimativa ao vivo, métodos de pagamento |
| POST | `/v1/payment-links/fiat/{id}/sessions` | nenhum (`@Public()`) | Quem paga começa a pagar: uma compra do valor exato, entregue ao vendedor |
| POST | `/v1/payment-links/fiat/{id}/direct/login` | nenhum (`@Public()`) | Quem paga começa a se verificar por email, para pagar uma cobrança em ARS pela página |
| POST | `/v1/payment-links/fiat/{id}/direct/login/verify` | nenhum (`@Public()`) | O código do email, trocado pela sessão de quem paga |
| GET | `/v1/payment-links/fiat/{id}/direct/kyc` | nenhum (`@Public()`) | O que falta na verificação de quem paga |
| POST | `/v1/payment-links/fiat/{id}/direct/kyc/details` | nenhum (`@Public()`) | A cidade e o telefone de quem paga |
| POST | `/v1/payment-links/fiat/{id}/direct/kyc/phone` | nenhum (`@Public()`) | O código enviado ao telefone de quem paga |
| GET | `/v1/payment-links/fiat/{id}/direct/accounts` | nenhum (`@Public()`) | As contas bancárias salvas de quem paga, só uma dica |
| POST | `/v1/payment-links/fiat/{id}/direct/orders` | nenhum (`@Public()`) | Um pagamento do valor exato por meio de um vendedor verificado |
| GET | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}` | nenhum (`@Public()`) | Um desses pagamentos: para quem transferir e até quando |
| POST | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}/paid` | nenhum (`@Public()`) | Quem paga transferiu: a cobrança fica em `processing` |
| POST | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}/cancel` | nenhum (`@Public()`) | Cancelar um pagamento que quem paga ainda não fez |
| POST | `/v1/onramp/p2p/webhooks` | nenhum (`@Public()`, assinado) | As atualizações de ordens do mercado |
| GET | `/v1/offramp/p2p/market` | `offramp:read` | Moedas, métodos de pagamento, preço de venda e mínimo (em USD), as redes e o token com que um formulário começa (a chave pública compartilhada pode ler) |
| GET | `/v1/offramp/p2p/tokens` | `offramp:read` | As mesmas listas de tokens, para uma venda (a chave pública compartilhada pode ler) |
| POST | `/v1/offramp/p2p/quotes` | `offramp:write` | Uma cotação firme de uma venda, com taxas e a troca incluídas; precisa dos ids de integrador |
| GET | `/v1/offramp/p2p/sessions` | `offramp:read` | As vendas do consumer na rede da chave |
| POST | `/v1/offramp/p2p/sessions` | `offramp:write` | Registra uma venda e responde seu `widgetUrl` |
| GET | `/v1/offramp/p2p/sessions/{id}` | `offramp:read` | Uma delas |

- **Uma ordem nomeia uma rede e um token pelo endereço.** `chainId` é uma das `networks` do mercado e `token` um endereço de contrato de `GET .../tokens?chainId=` (o endereço zero é a moeda própria da rede; um símbolo pode se repetir numa rede, um endereço não). O `amount` de uma compra é moeda local, com no máximo duas casas decimais; o de uma venda é o token, até as casas decimais dele.
- **Os preços são em stablecoins em USD.** O `price` de uma moeda é moeda local por stablecoin em USD, e cada token traz `priceUsd`: o do mercado, ou 1 para uma stablecoin em USD sem preço. `estimatedAmountOut` passa pelos dois e é null para um token sem preço em USD. O mínimo de uma venda é em USD e aqui só é verificado quando o token tem preço; o widget verifica o resto antes de qualquer movimento.
- **Vender é o mesmo fluxo ao contrário.** Em `/v1/offramp/p2p` a pessoa vende um token por moeda local paga por um comprador P2P com o método escolhido. `address` passa a ser a conta de onde ele é enviado, e `estimatedAmountOut` a moeda local ao preço de mercado. O widget de uma venda não leva `address`: com ele, o widget daria a carteira como conectada sem nada para assinar a transferência, então o vendedor conecta lá a carteira que tem o token. Cada prefixo lista e lê só o seu lado (`side` em cada sessão); uma sessão do outro lado é o 404 de uma que não existe.
- **A rede da chave escolhe o mercado.** Uma chave `prod` opera na mainnet; uma `dev`, no sandbox, cuja única rede é a Arbitrum Sepolia e cujo único token é seu USDT de teste, e onde uma ordem só se completa contra um anúncio de market maker no app de desenvolvimento da El Dorado.
- **O destinatário é fixo.** A URL do widget leva `address`, que o widget trata como a carteira conectada e não deixa o comprador mudar; sem ele, o comprador conectaria qualquer carteira e o token iria para lá. O parâmetro não está na documentação da El Dorado (foi lido do código do widget em 2026-11-05): se parar de funcionar, pare de abrir sessões.
- **Abra o widget em uma aba ou janela, não em um iframe.** Ele tem seu próprio login, uma verificação de identidade que usa a câmera e uma etapa de pagamento que pode durar mais que um popup.
- **Os ids de integrador são opcionais, exceto para a cotação firme.** `ELDORADO_CLIENT_ID` e `ELDORADO_REFERRAL_ID` são o que a El Dorado entrega a um integrador (api@eldorado.io). Sem eles o mercado e as sessões funcionam e o widget cota antes do pagamento; com eles respondem `POST /v1/onramp/p2p/quotes` e `POST /v1/offramp/p2p/quotes`, e o widget de cada sessão leva os ids, que atribuem a ordem à Cosmos Pay.
- **Carteiras sem conta também compram e vendem.** A chave pública compartilhada pode cotar, abrir uma sessão e ler de volta essa sessão com o seu `publicToken` em `X-Record-Token`; nunca lista sessões, porque todas as carteiras anônimas são esse mesmo consumidor. As suas cotações e sessões levam `ELDORADO_PUBLIC_REFERRAL_ID` em vez de `ELDORADO_REFERRAL_ID` quando definido: a El Dorado fixa a comissão do integrador por referral id, então peça um com a taxa mais alta e o uso anônimo paga mais, como nos swaps.
- **O que fica em cache.** O mercado (moedas, preços e a lista de redes), por um minuto por rede da chave (`ELDORADO_MARKET_TTL_MS`); a lista de tokens de cada rede, por uma hora (`ELDORADO_TOKENS_TTL_MS`; a da Ethereum tem cerca de 1,2 MB). Uma moeda sem preço, sem mínimo ou sem método de pagamento fica de fora, assim como uma rede cuja lista de tokens falha ou vem vazia: isso vai para o log e é pedido de novo na próxima leitura, e o mercado só é um 502 quando falham a lista de redes ou todas as listas de tokens.

### Cobrar com um QR (solicitações de pagamento)

Um vendedor cobra um valor em moeda local com um QR, e quem paga o paga com um método local pelo mesmo mercado: o token vai do mercado direto para o endereço do próprio vendedor, e a Cosmos Pay nunca o tem em mãos. `POST /v1/onramp/p2p/payment-requests` verifica as condições contra o mercado ao vivo exatamente como uma compra é verificada (moeda, valor e o seu mínimo, rede e token; quem paga escolhe o método de pagamento depois) e responde `url`, a página de quem paga (`PAYMENT_LINK_CHECKOUT_URL/fiat/<id>`), e `qr`, um PNG dela. A página lê a cobrança com `GET /v1/payment-links/fiat/{id}` e, quando quem paga escolhe um método, `POST /v1/payment-links/fiat/{id}/sessions` abre uma compra do valor exato, entregue ao vendedor, e responde o seu `widgetUrl`.

- **As rotas de quem paga não exigem API key.** Ficam sob `/v1/payment-links/fiat/`, então a rota sem chave do gateway que já serve `/v1/payment-links/*` também as serve, e o segmento `fiat/` as separa das rotas `{id}` dos próprios links de pagamento. O id (um `cuid()`) é a capacidade: a resposta é o valor, a descrição, o token, uma estimativa ao preço de mercado neste momento e os métodos de pagamento, nunca a conta nem o endereço do vendedor, o token de registro, as sessões ou as transações. As leituras têm um orçamento de 60 por minuto por endereço de cliente (`payment-links-fiat:read`) e começar a pagar, um de 10 (`payment-links-fiat:session`); ambas respondem `Cache-Control: no-store`.
- **A compra é do vendedor.** É uma sessão BUY do consumer da solicitação, listada no seu `GET /v1/onramp/p2p/sessions` com `paymentRequestId`, e o seu widget leva o referral id desse consumer: uma solicitação criada com a chave pública compartilhada leva `ELDORADO_PUBLIC_REFERRAL_ID` (quando definido), como as próprias sessões dessa chave. Quem paga pode começar mais de uma compra; cada uma é uma sessão, e a primeira a se completar paga a solicitação.
- **Paga significa que o mercado disse.** Nada on-chain é lido: uma solicitação passa a `paid` só quando o webhook assinado do mercado informa uma das suas sessões `COMPLETED` como `BUY`, entregue no endereço, na rede e no token da solicitação (sem diferenciar maiúsculas de minúsculas), paga na sua moeda e por pelo menos o seu valor (o widget deixa um comprador mudar a moeda e o valor, e um pagamento em outra moeda ou menor não é esta cobrança). `paidAt`, `paidAmount` (o token entregue) e `paidTxHash` registram a primeira dessas conclusões; as seguintes não mudam nada. Uma solicitação aberta depois de `expiresAt` aparece como `expired` (nunca gravado), e uma solicitação expirada ou cancelada ainda passa a `paid` quando uma compra já em andamento se completa: o dinheiro chegou. Até o webhook ser registrado nada marca uma solicitação como paga, então uma carteira também deve acompanhar o próprio saldo.
- **O webhook.** `POST /v1/onramp/p2p/webhooks` é `@Public()` e fica fora do contrato OpenAPI, como o do parceiro fiat. Uma entrega só é aceita quando `x-webhook-hash` é o `sha256` do corpo bruto (hex em minúsculas) e `x-webhook-signature` é uma assinatura RSA-SHA256 em base64 desse hex feita com uma chave do JWKS de uma rede (`ELDORADO_WEBHOOK_JWKS_URL_MAINNET` / `ELDORADO_WEBHOOK_JWKS_URL_TESTNET`, por padrão o do próprio mercado); a chave que a verifica decide de qual rede são as sessões que ela pode mudar. Qualquer outra coisa é `401 webhook_signature_invalid`, e um conjunto de chaves que não pode ser lido é `503`, então o mercado envia a entrega de novo. As chaves ficam em memória e são lidas de novo no máximo uma vez por minuto por rede quando uma entrega não é verificada. Uma entrega verificada que não nomeia nenhuma sessão vai para o log e é respondida com `200`. Toda escrita é condicional: uma sessão mantém `COMPLETED` depois que o recebe, e uma solicitação é paga uma única vez. As sessões respondem como `status` o último status da ordem no mercado.
- **Passos do operador.** O mercado registra o webhook por Client ID, por e-mail para o mesmo endereço que emite os ids de integrador: envie o Client ID e a URL `https://api.cosmospay.lat/cosmos-api/v1/onramp/p2p/webhooks` (o prefixo público do gateway, seguido de `/v1/onramp/p2p/webhooks`). O gateway precisa de uma rota sem chave para exatamente `POST /v1/onramp/p2p/webhooks` que repasse o corpo sem alterações; as rotas de quem paga não precisam de nada novo.
- **Fora desta versão:** um evento de webhook de saída quando uma solicitação é paga, uma visão das solicitações no dashboard, e QRs reutilizáveis em que quem paga digita o valor.

### Pagar uma cobrança pela página de quem paga (direto)

Numa cobrança em ARS, quem paga pode pagar pelo mesmo mercado sem a sua janela: verifica-se uma única vez e é informado para quem transferir o valor exato, na própria página da cobrança, enquanto este serviço opera a API do mercado por ele (`/v1/payment-links/fiat/{id}/direct/*`). O mercado continua sendo a contraparte (quem paga é cliente dele e ele faz a verificação de identidade), e o token continua indo direto para o endereço do vendedor. `p2pDirect` nas visões do vendedor e de quem paga diz se uma cobrança oferece isso: a cobrança é em ARS, `p2p` está nos seus `methods`, e o deploy define `ELDORADO_CLIENT_ID`, `ELDORADO_API_REFERRAL_ID` (um referral id de tipo de origem API) e `P2P_DIRECT_SESSION_SECRET`. `methods` não muda: `p2p` continua significando o mercado, e a página escolhe entre o fluxo direto e a janela pela flag.

- **Os passos.** `login` envia um código por email para quem paga (no idioma que `Accept-Language` prefere entre espanhol, inglês e português) e `login/verify` o troca por uma `session`. Depois `kyc` diz o que pedir: `details` (cidade e telefone), `phone` (o código enviado por mensagem), `document` (uma verificação do documento em `documentUrl`), `review`, `rejected` ou `ready`. `accounts` lista as contas salvas de quem paga em seu nome (uma dica, nunca o número), `orders` abre um pagamento do valor exato a partir de uma delas ou de uma `account` nova (os dígitos verificadores do seu CVU/CBU e do seu CUIT/CUIL são verificados), e a página consulta a ordem: `matching`, depois `pay` com `payTo` e `dueAt`. Quem paga a marca `paid` depois de transferir, ou a cancela antes.
- **A sessão.** O token de login do mercado nunca sai deste serviço em claro e nunca é guardado: `session` é esse token selado com AES-256-GCM sob uma chave derivada de `P2P_DIRECT_SESSION_SECRET`, vinculado à cobrança e à sua rede, e expira com o token ou em duas horas, o que vier primeiro. Toda rota depois do login o recebe em `X-Payer-Session`; um ausente, alterado, expirado ou alheio é `401 session_expired`. Trocar o segredo desconecta todos os pagadores.
- **O que o id libera continua limitado.** Uma ordem sempre entrega o token da cobrança ao endereço da cobrança pelo seu valor, e nomeia a cobrança em `externalReferenceId`; uma ordem lida, marcada como paga ou cancelada por meio de uma cobrança precisa nomeá-la ali, ou é o 404 de uma inexistente. Começar algo (o login, a verificação, as contas, uma ordem) exige uma cobrança aberta com `p2pDirect`; uma ordem já em andamento ainda pode ser acompanhada, marcada como paga e cancelada depois que a cobrança expira ou é paga, para que quem paga termine o que começou.
- **O status da cobrança.** Marcar uma ordem como paga leva uma cobrança aberta a `processing` por causa dessa ordem. Depois decide o webhook do mercado: `COMPLETED` a paga (as mesmas verificações de uma compra na janela), `CANCELLED` a abre de novo (só quando essa ordem é a que a colocou em `processing`; uma transferência bancária que chega nesse meio-tempo a assume) e `DISPUTED` a mantém em `processing`. Vence o primeiro pagamento concluído, inclusive o de uma transferência bancária. Uma leitura da ordem pela página de quem paga que a encontra `COMPLETED` ou `CANCELLED` é aplicada do mesmo jeito, com as mesmas verificações, então uma entrega perdida não deixa a cobrança esperando. Se nenhuma das duas acontece até o vencimento da ordem mais um dia (`P2P_DIRECT_PROCESSING_GRACE_MS`), a cobrança volta a ficar aberta (`P2pDirectProcessingSweepService`, a cada cinco minutos com `OBSERVER_ENABLED`): quem marca pago sem transferir não a congela mais, e um pagamento concluído que chegue depois ainda a paga.
- **O que é guardado.** Nada sobre quem paga: nem email, nem nome, nem conta, nem documento, nem token, numa linha ou num log (uma recusa do mercado é registrada pelos nomes das chaves e pelo código de erro). A ordem é registrada como uma sessão BUY do vendedor, com o id de ordem pelo qual o webhook a encontra e a página da cobrança como seu `widgetUrl`.
- **Erros e orçamentos.** `400 method_unavailable` quando a cobrança não pode ser paga assim, `409 request_closed` se não estiver aberta, `400 invalid_email`, `400 invalid_code`, `400 invalid_phone`, `400 invalid_cbu`, `400 invalid_document`, `400 invalid_bank`, `400 invalid_account`, `409 kyc_required`, `409 too_many_orders` (o mercado permite a quem paga dois pagamentos em andamento), `409 order_not_payable`, `409 order_not_cancellable`, `503 no_sellers` quando ninguém pode assumi-la agora e `503 p2p_unavailable` quando o mercado não responde; qualquer outra recusa é um `400 rejected` neutro. Por endereço de cliente: 5 logins por minuto (`payment-links-fiat:direct-login`), 10 verificações de código (`payment-links-fiat:direct-verify`), 30 leituras (`payment-links-fiat:direct-read`) e 30 alterações (`payment-links-fiat:direct-write`). Além disso, os códigos de login têm um orçamento por endereço de email (5 por hora, `payment-links-fiat:direct-login-email`, contado sob um HMAC do endereço, ignorando maiúsculas e um `+tag`) e por cobrança (20 a cada dez minutos, `payment-links-fiat:direct-login-request`), somando todos os clientes: `429 rate_limited` com `Retry-After` ao passar qualquer um dos dois. Toda resposta é `Cache-Control: no-store`.
- **Passos do operador.** Pedir ao mercado um referral id de tipo de origem API (o do widget é do tipo WIDGET) e defini-lo como `ELDORADO_API_REFERRAL_ID`, e definir `P2P_DIRECT_SESSION_SECRET` (`openssl rand -base64 32`). As rotas ficam sob a rota sem key do gateway para `/v1/payment-links/*`, cujo plugin de CORS precisa permitir o header `X-Payer-Session`.

## Cobranças pagas por transferência bancária

> **Um plugin nativo.** Tudo nesta seção é o plugin `koywe`
> (`src/native-plugins/koywe/`), servido só quando `PLUGINS_ENABLED` lista `koywe` e
> `eldorado` (ele não sobe sem `eldorado`, dono das solicitações de pagamento). Suas
> rotas, seus erros e o contrato publicado chamam o provedor de "o parceiro de
> transferências bancárias"; só suas variáveis e seu slug levam o nome dele.

Quem paga na Argentina paga uma cobrança com QR em pesos por transferência bancária, de uma conta em seu próprio nome, e o vendedor recebe o token da cobrança no seu próprio endereço. Cada vendedor abre antes uma conta de transferências: um merchant próprio sob a organização da Cosmos Pay no parceiro, verificado pelo KYB do parceiro num formulário que o parceiro hospeda, com um CVU e um alias em ARS em nome do vendedor. A partir daí uma cobrança oferece `transfer` em `methods`, antes de `p2p`, quando é em ARS, entre `KOYWE_MIN_ARS` e `KOYWE_MAX_ARS`, num token que o parceiro entrega (USDC e USDT em Ethereum, Polygon e Base, USDT em BNB Chain; em testnet cada par que o sandbox P2P lista, convertido no sandbox) e a conta do dono está aprovada.

| Método | Caminho | Escopo | Para quê |
| ------ | ------- | ------ | -------- |
| GET | `/v1/onramp/transfer/account` | `onramp:read` | A conta do vendedor: status, link de verificação, alias e CVU |
| POST | `/v1/onramp/transfer/account` | `onramp:write` | Abri-la (pessoa ou empresa, com CUIT/CUIL) e iniciar seu KYB |
| POST | `/v1/payment-links/fiat/{id}/transfers` | nenhum (`@Public()`) | Quem paga informa um CUIT/CUIL ou DNI e recebe o valor, o alias e o CVU |
| POST | `/v1/onramp/transfer/webhooks` | nenhum (`@Public()`, assinado) | Os depósitos, as ordens de conversão e os resultados de KYB do parceiro |

- **O dinheiro é do vendedor, em nome dele.** Um depósito cai no saldo do merchant próprio do vendedor; a Cosmos Pay converte o depósito inteiro para o token da cobrança pelo parceiro (uma cotação e uma ordem ONRAMP cujo `externalId` é o id da transferência) e o parceiro o envia ao `address` da cobrança. A cobrança fica `processing` do depósito até a ordem completar, e depois `paid` com `paidMethod: "transfer"`; uma cobrança `processing` nunca aparece vencida e não pode ser cancelada. Com `KOYWE_POOLED_ENABLED=true`, o merchant próprio da Cosmos Pay (`KOYWE_MERCHANT_ID` / `KOYWE_SANDBOX_MERCHANT_ID`) assume as cobranças de vendedores sem conta aprovada, inclusive as da chave pública compartilhada, e o dinheiro passa pela conta da Cosmos Pay nesses minutos. Desligado por padrão.
- **O documento de quem paga identifica o depósito e nunca é guardado.** A rota de transferências aceita um CUIT/CUIL (dígito verificador conferido) ou um DNI e guarda só o HMAC-SHA256 da sua parte de DNI sob `KOYWE_DOCUMENT_PEPPER` e três dígitos; sem o pepper nenhuma transferência é oferecida. O mesmo documento recebe a mesma transferência, respondida com `200` seja nova ou não, então a rota nunca revela se um documento já pediu para pagar essa cobrança. Cada transferência aberta de uma mesma pessoa num mesmo merchant pede um valor diferente: uma segunda cobrança do mesmo valor pede alguns centavos a mais, e `amount` na resposta é o que transferir.
- **Conciliação.** Um depósito paga a transferência aberta do mesmo documento no mesmo merchant que pede exatamente o seu valor; um depósito maior paga uma só quando essa pessoa tem uma única transferência aberta ali (e é convertido inteiro). Um depósito que não concilia (outro documento, um valor menor, um maior com várias candidatas) é guardado `unmatched` em `bank_income_event` e registrado como erro: operações o devolve à mão. Uma transferência continua conciliando até 24 horas depois que sua hora termina.
- **O webhook.** `POST /v1/onramp/transfer/webhooks` é `@Public()` e fica fora do contrato OpenAPI. Uma entrega é aceita só quando `Koywe-Signature` é o HMAC-SHA256 em hex minúsculo do corpo bruto sob `KOYWE_WEBHOOK_SECRET` ou `KOYWE_SANDBOX_WEBHOOK_SECRET`, comparado em tempo constante; o segredo que verifica decide a rede. Qualquer outra coisa é `401 webhook_signature_invalid`. O id de cada envelope é guardado antes de aplicar qualquer coisa (uma reentrega não muda nada), a resposta sai na hora e as chamadas ao parceiro rodam depois; só uma falha ao guardá-lo responde `5xx`, para o parceiro reenviar.
- **Conversões travadas.** A política de aprovação do parceiro deve permitir, para o usuário de API, criar merchants, disparar o KYB, criar contas virtuais, contas CRYPTO e ordens ONRAMP em todos os merchants. Uma ordem ou conta que a política retém deixa a transferência em `converting` com o motivo, registrado como erro. Uma varredura (a cada minuto, com `OBSERVER_ENABLED`) tenta de novo as conversões sem ordem (a partir de um minuto, dobrando, no máximo uma hora), relê as ordens não terminadas após dez minutos e os KYB pendentes a cada dez minutos. Uma ordem que falhou deixa a cobrança em `processing` com os pesos no saldo do merchant: operações.
- **Passos do operador.** Registrar o webhook uma vez por ambiente com `npm run bank-transfer:webhook -- register --network testnet` (e `public`); ele assina com o segredo de webhook desse ambiente, e `list` e `ping --id <id>` o conferem. O gateway precisa de uma rota sem chave exatamente para `POST /v1/onramp/transfer/webhooks` que repasse o corpo sem mudanças; `/v1/payment-links/*` já é sem chave. No sandbox, `npm run bank-transfer:simulate -- --merchant <id> --amount 6000 --document 20123456786` dispara um depósito de ponta a ponta. Os scripts não imprimem nenhum segredo.
## Pagamentos locais na América Latina

> **Um plugin nativo.** Tudo nesta seção é o plugin `manteca`
> (`src/native-plugins/manteca/`), servido só quando `PLUGINS_ENABLED` inclui `manteca`.
> Suas rotas, seus erros e o contrato publicado chamam o provedor de "o parceiro de pagamentos
> regionais"; só suas variáveis e seu slug levam o nome dele.

O parceiro de pagamentos regionais movimenta dinheiro local na América Latina: rampas entre moeda local e stablecoins, pagamentos com QR locais (QR 3.0, PIX, Yape, Bre-B e outros) e contas virtuais. Cada um precisa antes do titular verificado, então esta versão serve esse passo: a pessoa é registrada no parceiro, que faz o KYC (o seu modelo de usuário final), e o webhook do parceiro informa cada tarefa conforme avança. Sobre essa verificação ela serve as rampas: compras (entra moeda local, sai USDC ou USDT para o endereço da própria pessoa) e vendas (entra a stablecoin, sai moeda local para a conta da própria pessoa). Ela também paga os QR e as chaves de pagamento locais dos comerciantes com a stablecoin da pessoa. E abre contas bancárias da própria pessoa em moeda local, nas quais qualquer um pode lhe pagar.

| Método | Rota | Scope | Para quê |
| ------ | ---- | ----- | -------- |
| GET | `/v1/local-payments/verification` | `onramp:read` | Em que pé está a verificação: status, tarefas, o que falta |
| POST | `/v1/local-payments/verification` | `onramp:write` | Iniciá-la: país, identificação fiscal, email e, opcionalmente, dados pessoais |
| POST | `/v1/local-payments/verification/documents` | `onramp:write` | Um link de uso único para enviar um lado do documento de identidade |
| GET | `/v1/local-payments/ramps/quote` | `onramp:read` | O preço atual de uma ordem e o seu outro lado (indicativo) |
| POST | `/v1/local-payments/ramps` | `onramp:write` | Abrir uma compra ou uma venda (respeita `Idempotency-Key`); precisa de uma verificação `active` |
| GET | `/v1/local-payments/ramps` | `onramp:read` | As rampas de quem chama na rede da chave, a mais nova primeiro |
| GET | `/v1/local-payments/ramps/{id}` | `onramp:read` | Uma rampa, atualizada a partir do parceiro enquanto está aberta |
| POST | `/v1/local-payments/qr-payments/preview` | `offramp:write` | Decodificar e cotar o QR ou a chave de pagamento de um comerciante (o lock do parceiro) |
| POST | `/v1/local-payments/qr-payments/{id}/pay` | `offramp:write` | Pagar uma prévia, uma única vez |
| GET | `/v1/local-payments/qr-payments` | `offramp:read` | Os pagamentos com QR de quem chama na rede da chave, o mais novo primeiro |
| GET | `/v1/local-payments/qr-payments/{id}` | `offramp:read` | Um pagamento com QR, atualizado a partir do parceiro enquanto está em andamento |
| POST | `/v1/local-payments/accounts` | `onramp:write` | Abrir uma conta bancária própria da pessoa numa moeda, ou responder a que ela já tem |
| GET | `/v1/local-payments/accounts` | `onramp:read` | As contas locais de quem chama na rede da chave |
| GET | `/v1/local-payments/accounts/{id}` | `onramp:read` | Uma conta local, atualizada a partir do parceiro enquanto `pending` |
| GET | `/v1/local-payments/accounts/{id}/transfers` | `onramp:read` | O dinheiro que entra e sai dela, o mais novo primeiro |
| POST | `/v1/local-payments/webhooks` | nenhum (`@Public()`, assinado) | As mudanças de status e de onboarding dos usuários do parceiro |

- **Uma pessoa por conta e rede.** Uma chave de produção verifica na produção do parceiro; uma de sandbox, no sandbox dele. A chave pública compartilhada é recusada com `403 account_required`: todas as wallets anônimas são esse único consumidor. Uma identificação fiscal ou um email já verificados em outra conta dão `409 identity_in_use`; uma pessoa que o parceiro não consegue verificar dá `400 identity_refused`, sem dizer o motivo.
- **O que é guardado.** O número de usuário do parceiro, o status, cada tarefa publicada, o país e os três últimos dígitos da identificação fiscal (`local_payments_verification`). A identificação fiscal, o email, os dados pessoais e o documento vão para o parceiro e para nenhum outro lugar: o documento é enviado direto ao link de uso único do parceiro (90 segundos), nunca por este serviço, e o texto de erro do parceiro nunca é registrado nem repassado.
- **Rampas.** Cada rampa é uma operação que o parceiro executa de ponta a ponta: espera o dinheiro em `deposit` (moeda local para uma conta bancária, alias ou código de pagamento numa compra; a stablecoin para o endereço de depósito da própria pessoa em `network` numa venda), ordena e paga. Uma compra entrega USDC ou USDT em Stellar, Solana, Ethereum, Polygon, Base, Arbitrum, BNB Chain ou Tron (cada rede leva só as stablecoins que o parceiro lista para ela) no `address` pedido; uma venda paga ARS, BRL, MXN, CLP, PEN ou COP na conta da própria pessoa, da qual se guardam só os quatro últimos caracteres. Uma venda ainda não pode ser financiada em Stellar, até o parceiro confirmar como distingue um depósito ali. Status: `creating`, `awaiting_deposit`, `processing`, `completed`, `cancelled`, movidos pelo `SYNTHETIC_STATUS_UPDATE` do parceiro e pelas leituras (no máximo a cada 15 segundos enquanto está aberta). O id da rampa é o `externalId` da operação no parceiro, então uma criação que não teve resposta é encontrada de novo por ele; a mesma `Idempotency-Key` com os mesmos termos responde a mesma rampa, e com outros termos dá `409 idempotency_conflict`. As cotações são indicativas: a ordem é cotada de novo quando roda.
- **Pagamentos com QR.** O QR ou a chave de pagamento de um comerciante (QR 3.0, PIX, Bre-B, Yape e Plin, QR do Paraguai e da Bolívia) primeiro é pré-visualizado: o parceiro o decodifica e trava o preço, e quem paga vê o nome do comerciante, o que o comerciante recebe e quanto custa em USDC ou USDT, até `expiresAt`. Um QR sem valor próprio dá `422 amount_required` até que `amount` seja enviado; um que o parceiro não consegue pagar dá `400 payment_destination_invalid`. Pagar uma prévia executa uma operação do parceiro, uma única vez (uma segunda chamada a responde como está; passado o lock, `409 payment_lock_expired`). O parceiro debita o saldo da pessoa na stablecoin; onde a configuração da empresa faz o pagamento esperar um depósito, o pagamento fica em `awaiting_deposit` com o endereço de depósito da própria pessoa na rede escolhida, e a wallet envia a stablecoin para lá, então o dinheiro fica na wallet até esse momento. Do destino guarda-se só um SHA-256 (uma chave pode ser um telefone, um email ou uma identificação fiscal), e da identificação fiscal do comerciante, três dígitos. `PAYMENT_REFUND` soma a `refundedAmount`; um reembolso total fica `cancelled`.
- **Contas locais.** Uma pessoa verificada abre uma conta bancária própria em moeda local: um CVU (ARS, Argentina), uma chave PIX (BRL, Brasil), uma CLABE (MXN, México) ou uma chave Bre-B (COP, Colômbia). Qualquer um pode lhe pagar ali a partir de um banco ou de um app de pagamentos. O parceiro a abre para a pessoa já verificada (uma por pessoa e moeda; pedir de novo responde a que ela já tem, e uma `failed` é aberta de novo com o mesmo id). Fica `pending` enquanto o banco a registra, e seus `details` (número, alias e, no Brasil, um código PIX estático) aparecem quando está `active`. Uma que a pessoa abriu fora desta conta da Cosmos Pay dá `409 local_account_exists`. O `VIRTUAL_ACCOUNT_STATUS_UPDATE` do parceiro só move uma conta para a frente (o evento não traz horário), `VIRTUAL_ACCOUNT_TRANSFER_STATUS` registra cada transferência pela conta que movimentou, e `VIRTUAL_ACCOUNT_TRANSFER_REVERTED` só reduz `filledAmount` (sem nada restante: `cancelled`). De uma transferência guardam-se só os valores, o status e os últimos quatro caracteres da conta do outro lado: nem nome nem identificação fiscal. Converter a moeda local em stablecoin ainda não é oferecido: aguarda a resposta do parceiro sobre como o saldo de uma conta entra numa compra.
- **Uma criação que morre no meio do caminho não se perde.** O id da linha é o `externalId` da pessoa no parceiro. Quando o parceiro não responde a uma criação, a linha é mantida e a tentativa seguinte adota a pessoa que ele pode ter criado; uma recusa apaga a linha para que se possa tentar de novo.
- **O webhook.** `POST /v1/local-payments/webhooks` é `@Public()` e fica fora do contrato OpenAPI. Uma entrega é aceita só quando `md-webhook-signature` é o HMAC-SHA256 em hex, com `MANTECA_WEBHOOK_SECRET` ou `MANTECA_SANDBOX_WEBHOOK_SECRET`, do corpo ou da sua serialização com chaves ordenadas (o parceiro documenta as duas); o segredo que verifica decide a rede. Qualquer outra coisa é `401 webhook_signature_invalid`, que o parceiro não tenta de novo. O envelope não traz id, então cada entrega é guardada pelo SHA-256 do corpo antes de ser aplicada, e uma nova tentativa é aplicada uma única vez. Um relato mais antigo nunca sobrescreve um estado mais novo (o `updatedAt` do parceiro), e um evento que traz só parte do usuário nunca apaga o resto. As leituras se atualizam a partir do parceiro no máximo a cada 30 segundos e servem o último estado conhecido enquanto ele não pode ser alcançado.
- **Passos do operador.** Definir `MANTECA_SANDBOX_API_KEY` e `MANTECA_SANDBOX_WEBHOOK_SECRET` (e o par de produção), adicionar `manteca` a `PLUGINS_ENABLED` e registrar `<gateway>/v1/local-payments/webhooks` no parceiro com o segredo desse ambiente (o `PATCH /crypto/v2/company` dele, `notificationInfo`). O gateway precisa de uma rota sem chave exatamente para `POST /v1/local-payments/webhooks` que passe o corpo sem alterações; ele pode admitir só os quatro endereços de webhook do parceiro (`18.229.68.94`, `15.229.180.233`, `177.71.146.43`, `18.230.111.80`).

## Plugins — extensões sob um slug

Outras equipes integram sua tecnologia a este serviço como um **plugin**: uma pasta em
`plugins/`, servida em `/v1/plugins/<slug>/…`, que trabalha com os clientes, produtos e
intents de pagamento de um tenant sem nunca tocar o core diretamente. O objetivo é que
um plugin possa estar errado — com bugs, lento, guloso — sem que o core fique errado
junto.

### Um plugin é uma pasta

Todos os plugins vivem em **uma única pasta**, `plugins/` na raiz do repositório — os
que o suporte da Cosmos Pay distribui e os que um operador instala. Um plugin são três
arquivos legíveis, e nenhum roda até que seu slug esteja em `PLUGINS_ENABLED`:

```
plugins/
  README.md
  example/
    plugin.json       what the plugin is, and what it may touch
    index.ts          what it does — plain TypeScript, no build step
    signature.json    who vouches for the two files above
  sub-rosa/           (the same three files)
```

`plugin.json` diz o que o plugin é e o que pode tocar — o primeiro arquivo que um revisor e um tenant leem:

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

`index.ts` é o código: TypeScript comum, transpilado quando o serviço inicia. Seu único import é o SDK (`@/plugins/sdk`):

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

Dois plugins vêm pré-instalados, ambos desativados até que `PLUGINS_ENABLED` os liste:

| Slug | O que faz | Capacidades | Egress |
| ---- | --------- | ----------- | ------ |
| `example` | Plugin de referência: uma linha do tempo de notas por intent de pagamento. Usa uma query, um command, um evento e uma configuração do tenant. Comece por ele | `payment_intents:read` | nenhum |
| `sub-rosa` | Pedidos de cotação privados (Sub Rosa, dos seus colaboradores, revisado pelo suporte): vincula um RFQ a uma rodada de propostas seladas `ReceiptOnly` da Sub Rosa na Stellar, registra o resultado que o cliente do comerciante verificou e associa o intent de pagamento que paga o provedor escolhido | `payment_intents:read` | nenhum |

`sub-rosa` não consegue ler o ledger, então verifica por conta própria o que pode:
`itemRef` é recalculado como o SHA-256 do JSON canônico do RFQ, a rodada precisa estar
no contrato da Sub Rosa revisado da sua rede (fixado no código), um resultado só é
aceito depois do prazo de commit, e o intent de pagamento associado precisa estar na
Stellar, na rede da rodada, pagável ou pago, e pagar o provedor selecionado. As suas
escritas são compare-and-set, então duas chamadas concorrentes não conseguem ambas
registrar um resultado. O comentário de cabeçalho em `plugins/sub-rosa/index.ts` lista
o que ele aceita sem verificar.

### Escrevendo um

```sh
npm run plugins -- new my-plugin          # plugins/my-plugin/ from a template
npm run plugins -- check my-plugin        # compile, load and validate it
PLUGINS_ENABLED=my-plugin PLUGINS_ALLOW_UNSIGNED=true npm run start:dev
npm run plugins -- sign my-plugin --key support.pem --key-id cosmos-support
```

`check` compila o plugin, roda todas as validações que o servidor roda na
inicialização e imprime as capacidades, o `egress` e as configurações como o loader os
interpretou: revise contra essa lista. `PLUGINS_ALLOW_UNSIGNED=true` deixa rodar sem
assinatura enquanto você trabalha localmente, e só é aceito com `NODE_ENV` definido como
`development` ou `test` e `STELLAR_NETWORK` diferente de `public`: não definido não conta,
porque uma implantação pode servir a mainnet sem `NODE_ENV` definido. Abra um pull
request com a pasta; depois da revisão, o suporte assina e ele passa a ser distribuído
pré-instalado.

O que um revisor lê precisa ser o que roda, então duas coisas são recusadas na
inicialização e também em `check`, `sign` e `install`: um `plugin.json` que lista uma
chave duas vezes num mesmo objeto (`JSON.parse` fica com a última, quem lê vê a
primeira), e um caractere de controle bidirecional ou invisível em qualquer lugar de
qualquer um dos dois arquivos (Trojan Source); uma marca de ordem de bytes só é
permitida como primeiro caractere de um arquivo.

Assinar nunca executa o código do plugin — só o `check` executa, e a CI o roda em
todo pull request —, então um pull request não consegue ter seu código executado na
máquina que guarda a chave do suporte. Assine o que a revisão e a CI já aprovaram.

### O que um plugin pode e não pode alcançar

Os handlers de um plugin recebem um `PluginContext` e nada mais: nada de Prisma,
provider do Nest, `process.env` ou socket:

| `ctx.` | Alcança | Limitado por |
| ------ | ------- | ------------ |
| `storage` | os registros próprios do plugin (`plugin_record`), apenas desta instalação: `get`, `put`, `delete`, `list` e `compareAndSet`, que só escreve se o valor guardado ainda for igual ao que o plugin leu (`null`: só se não existir), numa única instrução | 16 KiB por valor, 10 000 registros por instalação |
| `core.customers`, `core.products` | listar / ler / criar / atualizar, pelos serviços e DTOs do próprio core | a capacidade concedida (`customers:read`, `customers:write`, …); não existe exclusão |
| `core.paymentIntents` | listar / ler, somente leitura | `payment_intents:read`; nada que assine ou movimente dinheiro |
| `http` | HTTPS na porta 443 para os hosts em `egress` | apenas endereços públicos (as regras SSRF dos webhooks), socket fixado no endereço verificado, sem redirecionamentos, respostas de 1 MiB |
| `installation.config` | as configurações do tenant; as secretas, decifradas só para esta chamada | — |

O que o runtime garante em cada invocação:

- **Isolamento entre tenants.** O contexto é construído a partir do consumer que chama
  e da sua instalação; nenhum método recebe um id de consumer ou de instalação.
- **Projeções, não linhas.** As leituras do core chegam como uma projeção fixa — sem
  `consumerId`, sem `xdr`/`uri`, sem payloads de provedores —, copiadas e congeladas.
- **A validação do core continua valendo.** As escritas passam pelos mesmos DTOs com
  que as rotas HTTP validam; campos desconhecidos são recusados.
- **Queries não podem escrever.** Uma query pode ser chamada com `plugins:read`, então
  dentro dela toda escrita no storage ou no core é recusada.
- **Orçamentos.** 10 s por invocação, 200 chamadas ao contexto, 64 KiB de entrada,
  256 KiB de saída. Quando o tempo acaba, quem chamou recebe `504 plugin_failed` e o
  contexto é revogado, então o trabalho que ficou rodando não consegue escrever depois.
- **Concorrência.** Uma invocação tem no máximo 4 chamadas ao contexto em andamento; as
  demais esperam a vez, então um `Promise.all` sobre o storage não consegue tomar o pool
  do banco de dados. Um processo roda no máximo 16 invocações ao mesmo tempo, e um
  consumer no máximo 4 ações: passando de qualquer um dos dois limites, a ação é
  `429 rate_limited` com `Retry-After: 1`. Um evento, em vez disso, espera uma vaga,
  porque não há ninguém para tentar de novo, mas
  dentro da cota do seu consumidor: no máximo 2 em execução e 200 pendentes; além disso
  é descartado e registrado, e assim uma rajada de um tenant espera atrás de si mesma.
  As chamadas são contadas e têm o tamanho verificado à medida que chegam, antes de
  qualquer coisa ser interpretada (512 KiB por chamada, 1 MiB em espera por invocação), e
  a primeira chamada que passa de um orçamento encerra a invocação na hora. As chamadas ao
  storage e ao core de todos os plugins dividem no máximo 5 conexões do banco de dados, um
  quarto do pool.
- **Falhas ficam contidas.** Um `PluginError` vira `400 plugin_rejected` com a mensagem
  dele; qualquer outra coisa vira `502 plugin_failed`, registrada e nunca devolvida. Um
  plugin que falha num evento não afeta o webhook desse evento nem outros plugins.
- **Isolamento.** O código de um plugin nunca roda neste processo. Cada invocação
  recebe um isolate V8 novo (`isolated-vm`) sem nada do Node dentro — sem `process`,
  `require`, rede, sistema de arquivos ou timers —, um heap de 32 MB e uma thread
  própria. Sua única saída é uma ponte que aceita os nomes dos métodos do contexto
  acima, com cópias JSON na ida e na volta; nenhum objeto deste processo chega a ele,
  então código escrito para escapar não encontra de onde subir. As opções de
  transferência da ponte são objetos congelados sem protótipo, então um plugin que
  escreve em `Object.prototype` não consegue mudar como uma resposta atravessa. Cada
  invocação compila, carrega e roda o plugin, inclusive o seu nível superior, na thread
  do isolate: o código de um plugin nunca ocupa o event loop deste processo. Quando o
  orçamento acaba o isolate é descartado, o que para o plugin onde estiver — um loop
  síncrono inclusive — e nada que ele guardou em memória sobrevive à próxima chamada,
  nem à de outro tenant. Além disso, o ESLint só deixa `plugins/**/*.ts` importar o SDK.

### Quem responde por um plugin

Um plugin só roda se uma chave confiável assinou exatamente seu `plugin.json` e seu
`index.ts` com seu slug e sua versão (`signature.json`). Mude um caractere do código ou
uma capacidade e a assinatura falha — a inicialização para. A formatação do
`plugin.json` e os finais de linha não contam como mudanças.

- **Pré-instalado pelo suporte.** As chaves públicas do suporte estão no código
  (`PLUGIN_SUPPORT_KEYS`), então um plugin assinado pelo suporte e versionado em
  `plugins/` carrega em qualquer implantação sem configuração. `plugins/` está no
  `.github/CODEOWNERS`, e a CI verifica que cada pasta está assinada e válida.
- **Instalado manualmente.** Todo o resto é instalado de um registry — qualquer host
  HTTPS estático — e deve ser assinado pelo suporte ou por uma chave de
  `PLUGINS_TRUSTED_KEYS`:

```sh
npm run plugins -- install acme@1.0.0 --registry https://plugins.example.com
# then add "acme" to PLUGINS_ENABLED and restart
```

O registry não é confiável: `install` verifica a assinatura antes de escrever qualquer
coisa, e o servidor a verifica de novo a cada inicialização. Ele lê cada arquivo com um
limite de tamanho à medida que chega, e se recusa a substituir um plugin instalado por
uma versão mais antiga (um registry revertendo uma correção) a menos que receba
`--allow-downgrade`.

### Instalar é consentir

Um plugin roda para um tenant só depois que esse tenant o instala com
`PUT /v1/plugins/{slug}/installation`, enviando `grantCapabilities` igual à lista do
`plugin.json` — nem um subconjunto, nem um superconjunto
(`400 plugin_consent_mismatch`). Quando uma versão posterior declara mais, a instalação
mantém o consentimento anterior e toda ação responde `409 plugin_not_installed` até o
tenant instalar de novo (`installation.pendingCapabilities` mostra a diferença).
Desinstalar apaga todos os registros que o plugin guardou para esse tenant.
Configurações marcadas como `secret` são seladas com `PLUGINS_SECRET` e nunca
devolvidas.

### Rotas de plugins

| Método | Caminho | Finalidade |
| ------ | ------- | ---------- |
| GET | `/v1/plugins` | Os plugins que esta implantação serve, com as instalações de quem chama |
| GET | `/v1/plugins/{slug}` | Um plugin: capacidades, egress, configurações, ações, instalação |
| PUT | `/v1/plugins/{slug}/installation` | Instalar, consentir de novo ou reconfigurar |
| DELETE | `/v1/plugins/{slug}/installation` | Desinstalar, apagando os registros do plugin |
| POST | `/v1/plugins/{slug}/queries/{action}` | Executar uma ação somente leitura (`plugins:read`) |
| POST | `/v1/plugins/{slug}/commands/{action}` | Executar uma ação que escreve (`plugins:write`) |

Nenhuma rota de plugins admite a API key pública compartilhada: um plugin age sobre os
dados de um único tenant. As duas rotas de ações compartilham um orçamento de 120
requisições por minuto por consumer, e no máximo 4 ações de um consumer (16 no processo)
rodam ao mesmo tempo.

### Plugins nativos: BlindPay e DeFindex

Algumas integrações não são a chain em si — um provedor fiat, um protocolo DeFi — e
precisam do que o sandbox nega de propósito: tabelas próprias, webhooks de entrada,
credenciais do deploy inteiro. São **plugins nativos**: módulos Nest compilados no
serviço em `src/native-plugins/<slug>/`, ligados pela mesma lista
`PLUGINS_ENABLED` que os plugins isolados.

| Slug | O que serve |
| ---- | ----------- |
| `blindpay` | KYC, onramp, offramp, o webhook da BlindPay, suas rotas de `/v1/admin` (`receivers`, `payins`, `payouts`) e a seção `fiat` do resumo de administração |
| `defindex` | `/v1/defindex` — vaults da DeFindex na Stellar |
| `eldorado` | `/v1/onramp/p2p` e `/v1/offramp/p2p`: tokens em todas as redes que o mercado P2P da El Dorado lista, comprados e vendidos por moeda local; cobranças com QR, pagas pelo `/v1/payment-links/fiat/{id}` sem chave; o webhook de ordens do mercado |
| `koywe` | `/v1/onramp/transfer/account` e o `/v1/payment-links/fiat/{id}/transfers` sem chave: solicitações de pagamento pagas por transferência bancária em ARS na conta própria do vendedor no parceiro de transferências, convertidas para o token da solicitação; o webhook do parceiro. Requer `eldorado` |
| `manteca` | `/v1/local-payments/verification` e `/v1/local-payments/ramps`: a verificação de identidade do titular no parceiro de pagamentos regionais, compras e vendas de USDC e USDT por moeda local na América Latina, e `/v1/local-payments/qr-payments`, QR de comerciantes pagos com a stablecoin, e `/v1/local-payments/accounts`, contas bancárias da própria pessoa em moeda local; o webhook do parceiro |
| `trustless-work` | `/v1/protected-payments`, o `/v1/protected-payment-links` sem chave e `/v1/admin/protected-payments`: pagamentos protegidos na Trustless Work (Stellar) |

- **Fora da lista, não existe.** Um plugin nativo que `PLUGINS_ENABLED` não nomeia
  nunca é instanciado: suas rotas respondem 404, suas tarefas nunca iniciam e suas
  variáveis não são validadas. O boot avisa quando suas chaves estão configuradas mas
  seu slug não.
- **O núcleo nunca importa um plugin.** O lint recusa `@/native-plugins/*` em
  qualquer lugar de `src/` exceto `src/native-plugins/native-plugins.module.ts`, e
  recusa que um plugin importe outro. Onde o núcleo precisa de dados de um plugin —
  a visão geral de administração — ele expõe um ponto de extensão
  (`AdminExtensions`) no qual o plugin se registra.
- **Nem isolado, nem por tenant.** Um plugin nativo é código revisado com os
  privilégios do núcleo; não é instalado por tenant, e suas rotas mantêm seus
  próprios scopes (`kyc:*`, `onramp:*`, `offramp:*`, `liquidity:*`). Um plugin
  isolado não pode usar um slug nativo.
- **O contrato OpenAPI documenta as rotas de todo plugin nativo**, ligado ou não:
  `openapi:generate` liga todos.
- **O submit do DeFindex retransmite só o que as suas próprias construções
  entregaram.** Ao construir um depósito ou um saque, verifica-se que o envelope que
  o DeFindex devolve é exatamente a chamada pedida (origem `caller`, uma chamada ao
  vault com os valores ou as cotas pedidas) e ele é registrado em
  `defindex_transaction` para o consumer e a rede da key, até que os seus limites
  de tempo fechem (15 minutos no máximo). `POST /v1/defindex/submit` calcula o hash
  do envelope assinado e só o retransmite quando ele é uma dessas linhas; antes,
  retransmitia qualquer transação assinada. Cada uma é retransmitida uma vez: a
  resposta do DeFindex é guardada e devolvida a cada envio posterior. Nenhuma rota
  do DeFindex admite a key pública compartilhada: a tela Earn da carteira as chama
  com a key própria da conta com sessão iniciada.
- **Os pagamentos protegidos também seguem a regra do DeFindex**: todo envelope que
  a Trustless Work constrói é verificado antes de ser registrado ou assinado, e os
  seus submits só retransmitem essas linhas (veja
  *Pagamentos protegidos (Trustless Work)*). As suas rotas do comprador são o único
  grupo de rotas de plugin nativo que não exige API key.

## Atualização — mudanças incompatíveis e notas de deploy

### Valores que a Stellar não consegue transportar: `400` em vez de `500` ou `201`

- **`POST /v1/payment-intents/tx` e `/pay` na Stellar recusam `amount: "0"` e tudo acima de `922337203685.4775807` com `400 invalid_amount`**, e também uma taxa do comerciante somada ao valor (`paidBy: payer`) que leve o total acima disso. Antes, `/tx` respondia `500` e `/pay` guardava a intenção (`201`) como um link que ninguém podia pagar. Para um valor em aberto, omita `amount`.
- **Swaps, pools de liquidez e pagamentos privados** respondem o mesmo `400` acima desse limite, onde antes respondiam `500`. Sem migração, sem variável nova e sem código de erro novo.

### Os flows de sources da wallet encerram a sessão primeiro: um passo no Authentik

- **Vincule o stage User Logout `cosmos-wallet-source-logout` primeiro (order 0) em `wallet-source-google` e `wallet-source-github`**: importe de novo a seção 5 de `deploy/authentik/wallet-sign-in.yaml`, que cria o stage e os dois bindings e não muda mais nada. Sem ele, um navegador com sessão aberta no Authentik que escolhe uma conta do Google ou do GitHub que ninguém vinculou acaba com essa conta vinculada ao usuário da sessão: o app recebe a identidade desse usuário, ou o callback da source responde 500 quando esse usuário já tem uma conta dessa source.
- **Os apps com cliente próprio** (`wallet-source-wa-<app>-<method>`) recebem o stage no próximo `PUT /v1/wallet-apps/{id}/oauth/{method}`. Nenhuma rota, resposta, migração ou variável muda.

### Wallet apps nas páginas do provedor: uma nova rota de leitura

- **Nova rota `GET /v1/wallet/auth/oauth/session/{state}/app`** (`payments:read`, a chave pública compartilhada pode chamá-la): o wallet app de um login OAuth pendente, o nome e o logo nos termos do email com o código (senão `app` é null). Sem migração, sem variável nova, e nenhuma resposta existente muda.
- **O gateway não precisa de nada novo**: ela passa pela rota da wallet (`/v1/wallet/*`, CORS para qualquer origem). O tema do Authentik do operador a chama da página do fluxo para mostrar o app ao lado da Cosmos; um tema que não a chama deixa as páginas como estavam.

### Logos de wallet apps no email de login: uma migração e uma prova de domínio

- **A migração `20261216150000_wallet_app_logo_proof`** adiciona duas colunas anuláveis a `wallet_app` (`logoVerifiedOrigin`, `logoVerifiedAt`); nada existente é reescrito. Rode `migrate deploy` antes que a nova build atenda.
- **O email com o código de login pode mostrar o logo de um app ao lado do nome**, só quando o domínio do logo serve `/.well-known/cosmos-pay.json` com o id do app em `walletApps` e o app é salvo com esse logo (`PATCH /v1/wallet-apps/{id}` com `logoUrl`). O salvamento lê o arquivo como se chega a um webhook: só endereços públicos, sem redirecionamentos, no máximo 5 s e 16 KiB, e um arquivo que não pode ser lido só deixa o logo fora do email. Apps salvos antes disso não o mostram no email até serem salvos de novo.
- **Novo campo de resposta `logoInEmail`** (booleano) em cada wallet app. Sem rotas, scopes ou códigos de erro novos.

### Wallet apps em todas as redes: sem migração

- `chains` de um wallet app `isolated`, e `chain` em `POST /v1/wallet/auth/finish`, `PUT /v1/wallet/backup`, `PUT /v1/wallet/addresses` e `POST /v1/wallet/auth/token` enviados com o seu `X-Cosmos-App`, aceitam todas as redes em que os links de pagamento são liquidados, menos Aleo. As colunas de chain são texto: nada é migrado. Sem `X-Cosmos-App`, e em `chains` de um app `shared`, só `stellar`, `solana`, `monad` e `arc` são aceitas, como antes (`400 validation_failed`).
- Uma assinatura de carteira pode ter até 256 caracteres (antes 200), por causa da forma `<public key hex>:<signature hex>`.
- Dependências novas: `@scure/base` e `@scure/starknet` (MIT), sobre os `@noble/curves` e `@noble/hashes` já instalados.

### Métricas da plataforma: um módulo novo, três tabelas e um job ligado por padrão

- **A migração `20261209000000_platform_metrics`** cria `platform_metric_daily`, `platform_metric_cursor` e `platform_metric_snapshot`, três tabelas novas e vazias; nada existente é reescrito. Rode `migrate deploy` antes que o build novo atenda.
- **O job é ligado por padrão** (`PLATFORM_METRICS_ENABLED=false` o para). A primeira execução preenche 2026 a partir do banco de dados, do preço do XLM e do registro de pacotes; a varredura das carteiras Stellar lê no máximo 1500 páginas do Horizon por execução (cerca de uma requisição por carteira por dia, mais uma a cada 200 operações), então se atualiza em várias execuções. O `coverage` do resumo diz onde cada fonte está. Veja *Métricas da plataforma*.
- **O tráfego web precisa de `PLATFORM_METRICS_CLOUDFLARE_API_TOKEN`**, um token de API da Cloudflare com Zone > Analytics > Read em `PLATFORM_METRICS_CLOUDFLARE_ZONES` (mais Zone > Zone > Read para uma zona dada só pelo nome). Sem ele os números `web` ficam desligados e nada mais muda.
- **As podas do log de acessos e da atividade podem guardar até 7 dias a mais** enquanto o job não contou um dia.
- **Novas rotas do console** `GET /v1/admin/metrics/summary` e `GET /v1/admin/metrics/daily`, atrás do mesmo guard e da mesma auditoria de leitura que o resto de `/v1/admin`. Nenhum scope novo e nenhum código de erro novo.

### Endereços da carteira: uma rota nova e uma tabela nova

- **A migração `20261208230643_wallet_account_addresses`** cria `wallet_account_address`, uma tabela nova e vazia; nada existente é reescrito. Rode `migrate deploy` antes que o build novo atenda.
- **Rota nova `PUT /v1/wallet/addresses`** (`payments:write`, admite a API key pública compartilhada, `X-Cosmos-App` opcional, orçamento `wallet-addresses`: 20 a cada dez minutos por endereço de cliente): ver *Os endereços de uma carteira em cada chain*. Nenhuma variável nova e nenhum código de erro novo; a rota com chave do gateway já a atende.

### Cosmos Explorer: as carteiras e a atividade de quem entrou

- **Nova rota `GET /v1/explorer/account`** (`@Public()`, orçamento `explorer:account`: 300 por minuto por endereço de cliente) para o servidor do Cosmos Explorer. Não leva API key: a sua autoridade é o access token OIDC do próprio explorer em `Authorization: Bearer`, verificado aqui (só RS256, uma chave que o JWKS do issuer publica, `iss` exato, `aud` igual a `EXPLORER_OIDC_CLIENT_ID`, `exp` e `nbf` com 30 s de margem). Responde `Cache-Control: no-store` com `wallets` (as carteiras da conta do Cosmos Wallet, uma por rede e endereço) e `activity` (os seus últimos 50 eventos). Novos códigos de erro: `invalid_token` (401, para qualquer problema do token, sem detalhe) e `explorer_link_disabled` (503).
- **A conta é encontrada pelo email do token, e só quando o token diz `email_verified: true`.** Qualquer outro token, por mais genuíno que seja, recebe listas vazias; não há alternativa. A atividade é só o que o consumer próprio da conta (`cosmos_wallet_<id>`) escreveu: swaps em todas as cadeias, swaps cross-chain, transferências USDT0, payment intents, operações de liquidez, as sessões P2P que abriu e os seus pagamentos protegidos. As linhas de outros consumers que apenas nomeiam um dos seus endereços ficam de fora, porque qualquer um pode digitar um endereço.
- **Desligado até ser configurado:** defina `EXPLORER_OIDC_ISSUER` e `EXPLORER_OIDC_CLIENT_ID` juntos. O servidor do explorer chama o serviço diretamente, por isso nenhuma rota de gateway é adicionada; ele deve enviar o endereço do visitante em `X-Forwarded-For`, senão todos os visitantes partilham o orçamento do host do explorer. Sem migração.

### Rotas encadeadas: uma única comissão, uma tabela nova

- **A migração `20261208000000_route_leg`** cria `route_leg`. Rode `migrate deploy` antes que o build novo atenda.
- **Campos opcionais novos, sem eles nada muda:** `routeLeg` em `POST /v1/cctp/quote`, `POST /v1/usdt0/quote` e `POST /v1/cross-chain-swaps/quote`; `routeAfter` em `POST /v1/cctp/transfers`, `POST /v1/usdt0/transfers` e `POST /v1/cross-chain-swaps`, que então não cobram comissão (ver *Rotas encadeadas: uma única comissão*). Código de erro novo `route_leg_refused` (400, 409).

### Ponte de USDC: um módulo novo, sem tabela

- **Rotas novas** (`swaps:read` / `swaps:write`, admitem a chave pública compartilhada): `GET /v1/cctp/routes`, `POST /v1/cctp/quote`, `POST /v1/cctp/transfers`, `POST /v1/cctp/transfers/submit` e `GET /v1/cctp/transfers/{hash}`. Orçamentos novos: `cctp:quote` (60 por minuto), `cctp:create` e `cctp:submit` (20 por minuto), `cctp:status` (120 por minuto).
- **Sem migração e nada a configurar:** `CCTP_IRIS_API_URL` e `CCTP_IRIS_TIMEOUT_MS` são opcionais, e a rota do gateway que já existe atende `/v1/cctp/*`. A comissão do plano é paga a `STELLAR_SWAP_FEE_WALLET`, que precisa confiar em USDC; senão, uma transferência com comissão responde `503 misconfigured`.

### Apps de carteira: um módulo novo, quatro tabelas, contas por realm e dois escopos novos

- **A migração `20261206200000_wallet_apps`** cria `wallet_app` e `wallet_app_user`, acrescenta `realm` (padrão `cosmos`) a `wallet_account`, `wallet_auth_handshake` e `wallet_login_code`, e troca o e-mail único de `wallet_account` por um `(realm, email)` único. Toda linha existente fica no realm da Cosmos Pay Wallet; nada mais é reescrito. **A migração `20261206230000_wallet_app_review_keys_oauth`** acrescenta as colunas de revisão a `wallet_app`, cria `wallet_app_key` (no máximo uma chave ativa por app, um índice único parcial) e `wallet_app_oauth_client`, e coloca todo app `shared` existente em `pending`. **A migração `20261207000000_wallet_app_chains`** acrescenta `chains` a `wallet_app` (padrão `{stellar}`, então todo app existente mantém as carteiras Stellar que tinha). Execute `migrate deploy` antes de servir a nova versão.
- **Nada muda para a Cosmos Pay Wallet:** sem `X-Cosmos-App`, toda rota, desafio e resposta continua igual.
- **Rotas novas:** `POST` e `GET /v1/wallet-apps`, `GET`, `PATCH` e `DELETE /v1/wallet-apps/{id}`, `GET /v1/wallet-apps/{id}/users`, `POST /v1/wallet-apps/{id}/review`, `GET /v1/wallet-apps/{id}/keys`, `POST /v1/wallet-apps/{id}/keys/rotate` e `PUT` e `DELETE /v1/wallet-apps/{id}/oauth/{method}` (`wallet-apps:*`), a rota sem chave `GET /v1/wallet-apps/jwks/{id}` (orçamento `wallet-app-jwks`, 120 por minuto por endereço de cliente) e `POST /v1/wallet/auth/token` (`payments:write`, API key pública compartilhada, orçamento `wallet-app-token`, 30 a cada dez minutos). As rotas de login aceitam um header `X-Cosmos-App` opcional, e `finish` num app responde `userId` e `identityToken` em vez de chaves. Códigos de erro novos: `wallet_app_unavailable` e `wallet_app_chain_not_allowed` (400), `wallet_app_origin_not_allowed`, `wallet_app_organization_required` e `wallet_app_not_approved` (403), `wallet_app_limit` (409).
- **Apps compartilhados esperam um operador.** O console da plataforma os revisa em `GET /v1/admin/wallet-apps`, `POST /v1/admin/wallet-apps/{id}/approve` e `POST /v1/admin/wallet-apps/{id}/reject` (auditados como `walletApps.approve` / `walletApps.reject`); até serem aprovados, as rotas de login respondem `403 wallet_app_not_approved`.
- **Os escopos `wallet-apps:read` e `wallet-apps:write` são novos.** Keys existentes não os recebem e ganham `insufficient_scope`; conceda-os pela plataforma de desenvolvedores. O registro também precisa de `X-Consumer-Org`, que o gateway define a partir dos metadados de uma chave de organização.
- **Chaves por app, seladas com `WALLET_BACKUP_ENCRYPTION_KEY`:** a chave de assinatura de cada app é aleatória e fica armazenada selada sob ela, e `iss` é `WALLET_AUTH_PUBLIC_BASE_URL`; sem qualquer um dos dois, o conjunto de chaves e o `finish` e a renovação do token de um app respondem `503 misconfigured`. Depois de rotacionar `WALLET_BACKUP_ENCRYPTION_KEY`, `npm run backups:reencrypt` sela de novo as chaves dos apps junto com os backups; remova a chave antiga de `WALLET_BACKUP_ENCRYPTION_PREVIOUS_KEYS` só depois que ele não reportar nenhuma falha, ou nenhum app vai conseguir assinar um token de identidade.
- **Variável nova `WALLET_AUTH_AUTHENTIK_API_TOKEN`:** um token da API do Authentik com permissão para gerenciar sources, flows e stages, necessário para o login com Google e GitHub próprio de um app (precisa de `WALLET_AUTH_OIDC_ISSUER`, e um servidor de recuperação a recusa). Sem ela, salvar o cliente OAuth de um app responde `503 misconfigured` e os apps fazem o login pelas sources de Google e GitHub do deploy; todo o resto funciona.
- **Gateway:** adicione uma rota de prefixo sem chave para `GET /v1/wallet-apps/jwks/*`, e sirva `/v1/wallet/*` com uma política de CORS que admita as origens dos apps (qualquer origem, sem credenciais) e permita os headers `X-Cosmos-App` e `X-Wallet-Session` (veja *Apps de carteira: login para os seus próprios usuários*).

### Email: só SMTP, a API do Resend saiu

- **`MAIL_RESEND_API_KEY` não é mais lida.** Todo email que este serviço envia (códigos de login da wallet, códigos de recuperação, recuperação de alias, comprovantes de pagamento) sai por SMTP (`MAIL_SMTP_HOST`, `MAIL_SMTP_PORT`, `MAIL_SMTP_SECURE`, `MAIL_SMTP_USER`, `MAIL_SMTP_PASS`). Em produção é o servidor de email próprio da Cosmos, só de envio (Postfix com DKIM), no mesmo host, então não há cota de envio de terceiros; os limites próprios de cada porta continuam.
- **Troque o ambiente antes do deploy.** A versão que roda hoje já envia por SMTP quando `MAIL_RESEND_API_KEY` não está definida: defina `MAIL_SMTP_*` e o novo `MAIL_FROM`, remova `MAIL_RESEND_API_KEY` no deploy principal e nos dois servidores de recuperação, reinicie-os e só então faça o deploy desta. Um deploy que ainda tem `MAIL_FROM` com apenas `MAIL_RESEND_API_KEY` se recusa a iniciar e nomeia a variável.
- **Envios que falham são registrados só como `smtp failed: <code> <reply code>`**: o texto do servidor SMTP pode trazer o endereço do destinatário.

### Checkout sessions: um módulo novo, uma tabela e dois eventos de webhook

- **A migração `20261203230000_checkout_sessions`** cria `checkout_session` e acrescenta `CHECKOUT_SESSION_COMPLETED` e `CHECKOUT_SESSION_EXPIRED` a `WebhookEventType`.
- **Rotas novas:** `POST /v1/checkout/sessions`, `GET /v1/checkout/sessions`, `GET /v1/checkout/sessions/{id}` e `POST /v1/checkout/sessions/{id}/expire` (`payments:*`), e a rota sem chave `GET /v1/payment-links/checkout-sessions/{id}` (orçamento `payment-links-checkout:read`, 60 por minuto), servida pela rota sem chave `/v1/payment-links/*` que já existe.
- **Nada para configurar**: a varredura roda no ritmo do observador (`OBSERVER_ENABLED`, `OBSERVER_INTERVAL_MS`).

### Pagamentos locais: contas locais, e duas tabelas

- **A migração `20261203210000_local_payments_accounts`** cria `local_payments_account` e `local_payments_account_transfer`. Só tabelas novas.
- **Rotas novas** (plugin `manteca`): `POST /v1/local-payments/accounts`, `GET /v1/local-payments/accounts`, `GET /v1/local-payments/accounts/{id}` e `GET /v1/local-payments/accounts/{id}/transfers`, com os scopes `onramp:*`. Código de erro novo: `local_account_exists` (409). Orçamento novo: `local-payments:accounts` (5 por minuto).
- **Peça ao parceiro para enviar os eventos das contas** (`VIRTUAL_ACCOUNT_STATUS_UPDATE`, `VIRTUAL_ACCOUNT_TRANSFER_STATUS`, `VIRTUAL_ACCOUNT_TRANSFER_REVERTED`) ao webhook já registrado, com o mesmo segredo. Sem eles uma conta ainda se ativa ao ser lida, mas nenhuma transferência é listada.

### Pagamentos locais: pagamentos com QR, e uma tabela

- **A migração `20261203180000_local_payments_qr_payments`** cria `local_payments_qr_payment`. Só uma tabela nova.
- **Rotas novas** (plugin `manteca`): `POST /v1/local-payments/qr-payments/preview`, `POST /v1/local-payments/qr-payments/{id}/pay`, `GET /v1/local-payments/qr-payments` e `GET /v1/local-payments/qr-payments/{id}`, com os scopes `offramp:*`. Códigos de erro novos: `payment_destination_invalid` (400), `payment_lock_expired` (409), `amount_required` (422). Orçamentos novos: `local-payments:qr-preview` (20 por minuto) e `local-payments:qr-pay` (10).
- **Nada para configurar**; o `PAYMENT_REFUND` do parceiro chega ao webhook já registrado. Se um pagamento espera um depósito é uma configuração do parceiro para a empresa: peça para ativar a etapa de depósito para wallets de autocustódia.

### Pagamentos locais: compras e vendas, e uma tabela

- **A migração `20261203150000_local_payments_ramps`** cria `local_payments_ramp`. Só uma tabela nova.
- **Rotas novas** (plugin `manteca`): `GET /v1/local-payments/ramps/quote`, `POST` e `GET /v1/local-payments/ramps`, `GET /v1/local-payments/ramps/{id}`. Nenhum código de erro novo: uma rampa antes de a verificação estar `active` dá `409 verification_required`. Orçamentos novos: `local-payments:ramps` (10 por minuto) e `local-payments:ramp-quotes` (60).
- **Nada para configurar** além das variáveis que o plugin já tem; o `SYNTHETIC_STATUS_UPDATE` do parceiro chega ao webhook já registrado.

### Pagamentos locais: um plugin nativo novo e duas tabelas

- **A migração `20261203120000_local_payments_verification`** cria `local_payments_verification` e `local_payments_webhook_event`. Só tabelas novas.
- **Rotas novas** (plugin `manteca`): `GET` e `POST /v1/local-payments/verification`, `POST /v1/local-payments/verification/documents` e `POST /v1/local-payments/webhooks`. Códigos de erro novos: `identity_refused` (400), `verification_exists`, `verification_required` e `identity_in_use` (409), `local_payments_unavailable` (503). Orçamentos novos: `local-payments:verification` (5 por minuto) e `local-payments:documents` (10).
- **Desligado até ser configurado:** adicionar `manteca` a `PLUGINS_ENABLED`, definir as variáveis `MANTECA_*` de cada ambiente, adicionar a rota do gateway e registrar o webhook (ver *Pagamentos locais na América Latina*).

### Cobranças pagas pela página de quem paga por meio do mercado P2P (direto)

- **As migrações `20261113120000_p2p_direct_orders` e `20261124120000_p2p_direct_processing_deadline`** adicionam as colunas anuláveis `processingSessionId` e `processingUntil` (com um índice em `status, processingUntil`) a `p2p_payment_request`; nada é reescrito. Rode `migrate deploy` antes de o build novo servir.
- **Solicitações de pagamento (aditivo):** `p2pDirect` nas visões do vendedor e de quem paga. `processing` agora também pode significar que quem paga uma ordem direta disse que transferiu: vira `paid` quando a ordem é concluída, ou volta a `open` quando é cancelada.
- **Rotas novas sem key** sob `/v1/payment-links/fiat/{id}/direct/`: `login`, `login/verify`, `kyc`, `kyc/details`, `kyc/phone`, `accounts`, `orders`, `orders/{orderId}`, `orders/{orderId}/paid` e `orders/{orderId}/cancel`. Códigos de erro novos: `session_expired` (401), `invalid_email`, `invalid_code`, `invalid_phone`, `invalid_account`, `invalid_cbu`, `invalid_bank` e `rejected` (400), `kyc_required`, `too_many_orders`, `order_not_payable` e `order_not_cancellable` (409), `p2p_unavailable` e `no_sellers` (503). Orçamentos novos: `payment-links-fiat:direct-login` (5 por minuto por endereço de cliente), `payment-links-fiat:direct-verify` (10), `payment-links-fiat:direct-read` (30) e `payment-links-fiat:direct-write` (30), mais `payment-links-fiat:direct-login-email` (5 por hora por endereço de email) e `payment-links-fiat:direct-login-request` (20 a cada dez minutos por cobrança).
- **Uma ordem direta é uma sessão do vendedor** (`GET /v1/onramp/p2p/sessions`) cujo `widgetUrl` é a própria página da cobrança, já que não há janela.
- **Desligado até ser configurado:** defina `ELDORADO_API_REFERRAL_ID` e `P2P_DIRECT_SESSION_SECRET` (com `ELDORADO_CLIENT_ID`). **Gateway:** adicione `X-Payer-Session` aos `allow_headers` de CORS da rota sem key de `/v1/payment-links/*`; nenhuma rota nova.

### Cobranças pagas por transferência bancária: um plugin nativo novo, cinco tabelas e `processing`

- **A migração `20261112180000_bank_transfer_charges`** cria `bank_transfer_account`, `bank_transfer`, `bank_transfer_webhook_event`, `bank_income_event` e `bank_transfer_crypto_account`, e adiciona `methods` e `paidMethod` a `p2p_payment_request` (preenchidas nas linhas existentes: `["p2p"]`, e `p2p` nas pagas). Rode `migrate deploy` antes de o novo build servir.
- **Solicitações de pagamento (aditivo):** `methods` nas visões do vendedor e de quem paga, `paidMethod` na do vendedor, e o status `processing`. Um cliente que decide por `status` deve tratar `processing` (dinheiro recebido, token a caminho): nunca aparece vencido e não pode ser cancelado (`409 request_closed`).
- **Rotas novas** (plugin `koywe`): `GET` e `POST /v1/onramp/transfer/account`, o `POST /v1/payment-links/fiat/{id}/transfers` sem chave e `POST /v1/onramp/transfer/webhooks`. Códigos de erro novos: `invalid_document`, `method_unavailable` e `invalid_tax_id` (400), `account_required` (403), `account_exists` (409), `transfer_unavailable` (503). Orçamentos novos: `payment-links-fiat:transfer` (10 por minuto por endereço de cliente) e `onramp-transfer:account` (5).
- **Desligado até configurar:** adicione `koywe` a `PLUGINS_ENABLED` (com `eldorado`), defina as variáveis `KOYWE_*` de cada ambiente e `KOYWE_DOCUMENT_PEPPER`, adicione a rota do gateway, registre o webhook e as regras de política do parceiro (veja *Cobranças pagas por transferência bancária*).

### Arc: uma quarta rede liquidada de forma nativa

- **`arc` é um valor novo de `chain`** em intenções e links de pagamento, carteiras de clientes, aliases e login da wallet, e em cada enum do OpenAPI que lista redes (`PAYMENT_NETWORKS` agora tem 36 entradas, e `GET /v1/payment-intents/networks` uma linha a mais). Um cliente que faz switch sobre `chain` deve tratá-lo. Nada do que existe muda: a Monad mantém o seu comportamento e as suas variáveis, e um endereço `0x` que não indica rede continua sendo lido como Monad.
- **Sem migração:** as redes são guardadas como texto, e os endereços de depósito da Arc vão para `evm_deposit_address` ao lado dos da Monad (`chain = 'arc'`).
- **Variáveis novas, todas opcionais:** `ARC_RPC_URL_MAINNET`, `ARC_RPC_URL_TESTNET`, `ARC_RPC_TIMEOUT_MS`, `ARC_LOG_BLOCK_RANGE`, `ARC_RELAYER_PRIVATE_KEY`, `ARC_DEPOSIT_TOKEN_FEES`. Sem a chave do relayer, os links em Arc são recusados (`400 network_unsupported`) e `GET /v1/payment-intents/networks` informa a Arc como indisponível; com ela, financie o seu endereço com USDC em cada nível (veja a seção da Arc). O boot recusa um `ARC_RELAYER_PRIVATE_KEY` igual a `MONAD_RELAYER_PRIVATE_KEY`.
- **Monad e Arc: poeira num forwarder implantado não é mais esvaziada.** O relayer esvazia um saldo que chega a um forwarder depois da sua implantação só quando vale o gas: acima da taxa do próprio depósito ou, para um token sem taxa, o valor completo da intenção (nunca para um valor aberto). Um saldo menor fica no forwarder, onde qualquer um pode chamar `flush` / `flushToken`, que só pagam o comerciante. A taxa de um depósito também nunca é cotada abaixo do piso de gas da rede (na Arc, 20 gwei).
- **Fora da Arc:** swaps na mesma rede e entre redes, pagamentos a partir de outras redes, USDT0, pagamentos protegidos, pagamentos privados e o sandbox. As rotas de swaps recusam `arc` na validação.
- **Monad: uma transação revertida não faz mais uma intenção falhar.** `POST /v1/payment-intents/{id}/validate` marcava `FAILED` uma intenção na Monad diante de uma transação revertida que chamava `transfer(payee, amount)` no token ou enviava o valor ao beneficiário. Uma transação assim não leva nada da intenção, então qualquer um podia deixar uma intenção em `FAILED` (que é final) pelo preço do gas. Na Monad e na Arc agora é uma simples divergência (`valid: false`, o status não muda); Stellar e Solana, onde o memo ou a referência a ligam, não mudam.

### Links de pagamento: um sandbox para as redes de testes

- **A migração `20261117130000_sandbox_payouts`** cria a tabela `sandbox_payout`; nada é reescrito.
- **Uma chave `dev` pode criar um link numa rede paga por endereços de depósito** onde o sandbox liquida (antes recebia `400 network_unsupported` em todas). Esse link é na stablecoin de teste da rede e registra `crossChainFeeBps` 0.
- **Rota nova:** `GET /v1/payment-intents/networks` (`payments:read`, a chave pública compartilhada pode chamá-la).
- **Variáveis novas, todas opcionais:** `SANDBOX_DEPOSIT_SEED`, `SANDBOX_TREASURY_PRIVATE_KEY`, `SANDBOX_RPC_URLS`, `SANDBOX_CUSD_ADDRESSES`, `SANDBOX_RPC_TIMEOUT_MS`. As duas primeiras se configuram só onde pagamentos de teste devem ser liquidados, com chaves feitas para o sandbox: a inicialização recusa uma chave de tesouraria igual a `MONAD_RELAYER_PRIVATE_KEY`.
- **As redes de testes do XRP Ledger, da NEAR, da Sui e da Aptos também são liquidadas**, sem variável nova: suas tesourarias derivam de `SANDBOX_TREASURY_PRIVATE_KEY`. Execute `npm run sandbox:status -- --secrets-file <file>` para ver seus endereços, abasteça cada uma com sua moeda de gás e USDC de teste, e depois execute `npm run sandbox:prepare -- --secrets-file <file>` uma vez (a trustline do XRP Ledger, o registro no token da NEAR). A Scroll não é mais liquidada: sua rede de testes foi desligada, e uma entrada `scroll` em `SANDBOX_CUSD_ADDRESSES` é ignorada.

### Links de pagamento: valores abertos, taxas do comerciante e comprovantes em todas as redes

- **A migração `20261117120000_payment_link_payer_and_limits`** adiciona colunas anuláveis a `payment_intent` (`payerEmail`, `payerLang`, `receiptClaimedAt`, `receiptSentAt`, `depositMaxPerPayer`, `depositBudgetPerWindow`) e a `payment_deposit` (`payerEmail`, `payerLang`, `merchantFee`), e `customer.emailProvidedByPayer` (padrão `false`). Execute `migrate deploy` em cada banco de dados.
- **As migrações `20261117121000_payment_receipt_safety`, `20261117122000_payment_payer_sessions`, `20261117123000_payment_payer_session_proof` e `20261117124000_payment_intent_paid_on_chain_at`** adicionam `payment_intent.receiptTo`, `receiptToAt` e `receiptSkippedAt`, a tabela `payment_payer_session` e `payment_deposit.payerSessionId`, e removem as colunas do pagador que a primeira migração desta versão adicionou (`payment_intent.payerEmail`, `payerLang`; `payment_deposit.payerEmail`, `payerLang`), que nunca tiveram dados. Os comprovantes não incluem mais a mensagem do link.
- **Rotas novas:** a rota sem chave `POST /v1/payment-links/{id}/payer` (responde `payerToken`), `GET /v1/payment-intents/{id}/route-check` e `GET /v1/payment-intents/{id}/payer-emails` (`payments:read`). `POST /v1/payment-links/{id}/deposits` agora exige `payerToken`, e `events` o aceita com `address` e `txHash`; a cotação e o depósito aceitam `amount` num link sem valor; `deposit-assets` responde `routes` ao lado de `data`.
- **Os comprovantes precisam do mailer:** defina `MAIL_FROM` e `MAIL_RESEND_API_KEY` ou `MAIL_SMTP_*`. Sem eles os comprovantes esperam (fica registrado) e saem quando houver um remetente configurado, por até três dias.
- **Campos de resposta novos:** `depositLimits`, `receiptTo`, `receiptSentAt` e `receiptSkippedAt` nos payment intents (e seus webhooks), `merchantFee` nos depósitos, `emailProvidedByPayer` nos clientes.

### Links de pagamento: todas as redes, pagos a partir de qualquer rede

- **A migração `20261116120000_payment_deposits`** cria as tabelas `payment_deposit` e `payment_deposit_reservation` e adiciona duas colunas anuláveis a `payment_intent` (`crossChainFeeBps`, `paidFrom`); nada é reescrito. Execute `migrate deploy` em cada banco de dados antes de a nova versão atender.
- **`chain` nos payment intents aceita mais 32 redes** (`POST /v1/payment-intents/pay`, o filtro da lista, as respostas e os payloads dos webhooks). Uma integração que distingue `stellar`, `solana` e `monad` precisa tratar as demais. Na leitura pública `payTo` agora é anulável (null nessas redes) e `crossChainPayment` é novo; nas leituras do dono e nos webhooks `paidFrom` é novo.
- **Rotas novas:** as rotas sem chave `GET /v1/payment-links/{id}/deposit-assets`, `POST /v1/payment-links/{id}/quote`, `POST /v1/payment-links/{id}/deposits` e `GET /v1/payment-links/{id}/deposits/{depositId}`, e `GET /v1/payment-intents/{id}/deposits` (`payments:read`). A rota sem chave `/v1/payment-links/*` do gateway já atende GET e POST.
- **Nenhuma variável nova**, mas `NEAR_INTENTS_FEE_RECIPIENT` deve estar definida onde um plano cobra comissão de swap: sem ela um link nas redes novas é recusado (`503`) e um link na Stellar, Solana ou Monad é criado sem pagamentos a partir de outras redes. O observer de depósitos roda com os demais (`OBSERVER_ENABLED`).

### On-ramp P2P: cobranças com QR em moeda local, e o webhook de ordens do mercado

- **A migração `20261112120000_p2p_payment_requests`** cria a tabela `p2p_payment_request` e adiciona colunas nullable a `p2p_ramp_session` (`paymentRequestId`, `providerOrderId`, `providerStatus`, `deliveredAmount`, `txHash`, `completedAt`); nada é reescrito. Rode `migrate deploy` antes de o novo build servir.
- **Novas rotas** (o plugin `eldorado`): `POST` e `GET /v1/onramp/p2p/payment-requests`, `GET /v1/onramp/p2p/payment-requests/{id}`, `POST /v1/onramp/p2p/payment-requests/{id}/cancel`, as rotas sem chave `GET /v1/payment-links/fiat/{id}` e `POST /v1/payment-links/fiat/{id}/sessions`, e `POST /v1/onramp/p2p/webhooks`. Novos códigos de erro: `request_closed` (409) e `webhook_signature_invalid` (401).
- **As sessões ganham dois campos nullable** (uma mudança aditiva): `status`, o último status da ordem no mercado, e `paymentRequestId`.
- **Gateway:** adicione uma rota sem chave para exatamente `POST /v1/onramp/p2p/webhooks`. `/v1/payment-links/*` já é servido sem chave; o seu plugin CORS precisa permitir `POST`, como já faz para as rotas dos próprios links de pagamento.
- **Registre o webhook** no mercado por e-mail, com o Client ID: `https://api.cosmospay.lat/cosmos-api/v1/onramp/p2p/webhooks`. Até lá nenhuma solicitação é marcada como paga.
- **Variáveis opcionais** `ELDORADO_WEBHOOK_JWKS_URL_MAINNET` e `ELDORADO_WEBHOOK_JWKS_URL_TESTNET` (padrão: o JWKS do próprio mercado).
- **Novos orçamentos:** `onramp-p2p:payment-request` (20 por minuto por consumer e endereço do cliente), `payment-links-fiat:read` (60) e `payment-links-fiat:session` (10) por endereço do cliente.

### Swaps, liquidez, pagamentos privados, swaps cross-chain e USDT0: um registro pelo seu id segue a rede da chave

- **`GET /v1/swaps/{id}`, `POST /v1/swaps/{id}/submit`, `GET /v1/liquidity-pools/operations/{id}`, `POST /v1/liquidity-pools/operations/{id}/submit`, `GET /v1/zk-payments/{id}`, `GET /v1/cross-chain-swaps/{id}`, `POST /v1/cross-chain-swaps/{id}/deposit` e `GET /v1/usdt0/transfers/{id}` respondem a um registro da outra rede como a um inexistente (`404`)** (uma correção do comportamento da API): uma chave sandbox só alcança os registros da rede de testes da conta e uma chave de produção só os de mainnet, como cada lista já fazia. Os swaps de Solana e Monad, os swaps cross-chain e as transferências USDT0 são só da mainnet, então uma chave sandbox não encontra mais nenhum pelo id. Antes, uma chave sandbox podia ler e enviar os swaps e as operações de liquidez de mainnet da mesma conta, ler seus swaps cross-chain e informar seus depósitos, e ler suas transferências USDT0, e uma chave de produção podia ler os pagamentos privados da rede de testes da conta. Sem migração nem variáveis novas.

### Intenções de pagamento: uma intenção pelo seu id segue a rede da chave

- **`GET`, `PATCH` e `DELETE /v1/payment-intents/{id}`, `POST /v1/payment-intents/{id}/validate` e `GET /v1/payment-intents/{id}/transitions` respondem `404` a uma intenção da outra rede** (uma correção do comportamento da API): uma chave sandbox só alcança as intenções da rede de testes da conta e uma chave de produção só as de mainnet, como a lista já fazia. Antes, uma chave sandbox podia ler, alterar, validar e excluir as intenções de mainnet da mesma conta. Sem migração nem variáveis novas.

### On-ramp e off-ramp P2P: abertos à chave pública compartilhada

- **Sem migração.** A chave pública compartilhada agora pode chamar `POST .../quotes`, `POST .../sessions` e `GET .../sessions/{id}` em `/v1/onramp/p2p` e `/v1/offramp/p2p`; as listagens continuam fechadas para ela. Uma sessão que ela abre responde `publicToken`, obrigatório em `X-Record-Token` para lê-la de volta.
- **A chave pública precisa dos scopes.** Dê ao consumidor público `onramp:read`, `onramp:write`, `offramp:read` e `offramp:write` (a plataforma de desenvolvedores o emite); sem eles estas rotas respondem `403 insufficient_scope` como antes.
- **`ELDORADO_PUBLIC_REFERRAL_ID` opcional** cobra o uso anônimo à parte das contas (ver **Variáveis de ambiente**).

### As respostas nunca nomeiam um provedor

- **Sem migração, sem variável nova e sem mudança de código:** só a prosa mudou. Compare com `code`, nunca com uma mensagem ou um rótulo.
- **As mensagens e o contrato dizem o que um serviço faz, nunca quem o opera:** a rota cross-chain, o parceiro fiat, o marketplace P2P, as rotas de swap de Solana e Monad, a ponte, o protocolo de vaults, o serviço de pagamentos protegidos. O motivo próprio de um provedor repassado numa mensagem `provider_error` é limpo dos seus nomes e links.
- **Um `503 misconfigured` não nomeia mais a variável que falta:** o log do servidor nomeia, com a rota (`AllExceptionsFilter`).
- **Os rótulos de `x-cosmos-upstream`** são `Fiat partner`, `Cross-chain route`, `Solana swap route`, `Monad swap route`, `Vault protocol`, `Protected-payments service` (eram `BlindPay`, `NEAR Intents`, `Jupiter`, `Kuru Flow`, `DeFindex`, `Trustless Work`). As operações de `/v1/defindex` levam a tag `Yield vaults`, seus operation ids são `VaultsController_*` e seus schemas `VaultDepositDto`, `VaultWithdrawDto`, `VaultSubmitDto`, `VaultBuildEntity`, `VaultSubmitResultEntity`.
- **Campos novos ao lado dos antigos, que continuam e ficam obsoletos:** `bridgeContract` (`oft`) em `GET /v1/usdt0/routes`, `fees.serviceFeeBps` (`fees.trustlessWorkBps`) nos pagamentos protegidos, e `fiatReceivers` (`blindpayReceivers`) nas contagens por organização do console da plataforma.
- **Orçamentos renomeados:** `fiat:quota` (era `blindpay:quota`), `vaults:build` e `vaults:submit` (eram `defindex:build`, `defindex:submit`). Os contadores recomeçam no deploy.
- **Ainda com o nome de um provedor, porque são o contrato:** as rotas `/v1/defindex`, `blindpayId`, os valores `jupiter` / `kuru` de `provider`, os rails `spei_bitso`, `transfers_bitso` e `ach_cop_bitso`, e os campos repassados das respostas do parceiro fiat (`blindpay_bank_details`, `blindpayContractAddress`).

### On-ramp e off-ramp P2P: um novo plugin nativo e uma tabela

- **A migração `20261105120000_p2p_ramp_sessions`** cria a tabela `p2p_ramp_session`; nada é
  reescrito. Rode `migrate deploy` antes de o novo build servir.
- **Desligado até ser habilitado.** Adicione `eldorado` a `PLUGINS_ENABLED`. Nenhuma variável é
  obrigatória; `ELDORADO_CLIENT_ID` e `ELDORADO_REFERRAL_ID` ativam a cotação firme.
- **Novos orçamentos:** `onramp-p2p:quote` e `offramp-p2p:quote` (30 por minuto cada), `onramp-p2p:session` e `offramp-p2p:session` (20 por
  minuto), por consumer e endereço do cliente.

### Plugins: Sub Rosa pré-instalado, escritas atômicas no storage e limites de concorrência

- **Sem migração, sem variável nova.** `sub-rosa` vem em `plugins/`, assinado pelo
  suporte e desligado até que `PLUGINS_ENABLED` o liste; depois cada tenant o instala
  concedendo `payment_intents:read`.
- **`ctx.storage.compareAndSet`** é novo: um plugin que lê um registro e o grava de
  volta agora pode se recusar a sobrescrever uma escrita concorrente em vez de perder a
  sua atualização. `put` não mudou.
- **Ações de plugins podem responder `429 rate_limited`** com `Retry-After: 1` quando um
  consumer já tem 4 em andamento, ou o processo 16. O 429 já estava documentado nas
  duas rotas (o orçamento por minuto delas).
- **`PLUGINS_ALLOW_UNSIGNED=true` agora exige `NODE_ENV` definido como `development` ou
  `test`, e `STELLAR_NETWORK` diferente de `public`.** Um `NODE_ENV` não definido deixa
  de contar como desenvolvimento para ele.
- **A inicialização recusa um plugin cujo `plugin.json` lista uma chave duas vezes, ou
  cujos arquivos contêm um caractere de controle invisível ou bidirecional.** Rode
  `npm run plugins -- check <slug>` em cada plugin que você instalou manualmente antes
  do deploy; os deste repositório passam.
- **A chave de assinatura do suporte foi trocada.** `PLUGIN_SUPPORT_KEYS` tem uma
  chave `cosmos-support` nova, e `example` e `sub-rosa` estão assinados com ela. Um
  plugin assinado com a chave anterior impede o boot até o suporte assiná-lo de novo.
- **`npm run plugins -- install` recusa instalar uma versão mais antiga** a menos que
  receba `--allow-downgrade`.

### Pagamentos protegidos: um plugin nativo novo, duas tabelas e dez eventos de webhook

- **A migração `20261102120000_protected_payments`** cria as tabelas
  `protected_payment` e `protected_payment_transaction` e cinco enums, e acrescenta
  dez valores a `WebhookEventType`; nada é reescrito. Rode `migrate deploy` antes de
  o novo build atender.
- **Desligado até ser habilitado.** Adicione `trustless-work` a `PLUGINS_ENABLED` e
  defina pelo menos `TRUSTLESS_WORK_API_KEY_*` e `TRUSTLESS_WORK_PLATFORM_SECRET_*`
  para uma rede; sem elas, as suas rotas respondem `503 misconfigured` nessa rede. A
  conta da plataforma precisa de XLM (ela paga todo deploy) e de uma trustline de
  USDC (ela recebe a taxa em toda liberação).
- **O APISIX precisa de uma rota sem chave para o lado do comprador.**
  `/v1/protected-payment-links/*` é `@Public()`, como `/v1/payment-links/*`: sirva-a
  como rota de prefixo sem key-auth, ao lado das rotas com chave de
  `/v1/protected-payments`. A plataforma de desenvolvedores adiciona essa rota e a
  página de checkout (`<payments origin>/protected/<id>`, com a origem de
  `PAYMENT_LINK_CHECKOUT_URL`) numa versão posterior.
- **Eventos de webhook novos:** `PROTECTED_PAYMENT_CREATED`, `PROTECTED_PAYMENT_FUNDED`, `PROTECTED_PAYMENT_SHIPPED`, `PROTECTED_PAYMENT_APPROVED`, `PROTECTED_PAYMENT_RELEASED`, `PROTECTED_PAYMENT_DISPUTED`, `PROTECTED_PAYMENT_RESOLVED`, `PROTECTED_PAYMENT_DEADLINE_PASSED`, `PROTECTED_PAYMENT_EXPIRED`, `PROTECTED_PAYMENT_CANCELLED`. Os endpoints
  inscritos em todos os eventos os recebem; um com uma lista explícita não, até
  adicioná-los.
- **Códigos de erro novos** `protected_payment_buyer_mismatch` (409) e
  `protected_payment_signature_invalid` (400).
- **Orçamentos novos:** `protected-payments:create` (30 por minuto),
  `protected-payments:build` e `protected-payments:submit` (20 por minuto cada um),
  por consumer e endereço do cliente; nas rotas sem chave, por endereço do cliente,
  `protected-payment-links:read` (60), `protected-payment-links:build` (10) e
  `protected-payment-links:submit` (20).
- **O DeFindex não muda:** as suas verificações de envelope foram para
  `src/stellar/soroban-envelope.ts`, compartilhado com este plugin, com as mesmas
  regras e mensagens.

### DeFindex: o submit fica preso às construções deste serviço e fechado à key pública

- **A migração `20261101120000_defindex_transactions`** cria a tabela
  `defindex_transaction` e os enums `DefindexTransactionStatus` e
  `DefindexOperationKind`; nada é reescrito. Rode `migrate deploy` antes de o novo
  build atender.
- **`POST /v1/defindex/submit` retransmite só uma cópia assinada de uma transação
  que `POST /v1/defindex/vaults/{vault}/deposit` ou `/withdraw` construiu para o
  consumer da mesma API key, na sua rede, antes de expirar** (os seus limites de
  tempo, 15 minutos no máximo). Qualquer outra coisa: `404 not_found` (alterada
  depois da construção, construída para outra key ou rede, ou nunca construída
  aqui), `400 invalid_state_transition` (expirada), `400 validation_failed` (sem
  assinatura, um fee bump), `409 operation_in_flight` (a mesma transação está sendo
  enviada). Enviar de novo a mesma transação devolve a primeira resposta sem chamar
  o DeFindex. Um cliente que assina o XDR construído sem alterá-lo e o envia com a
  mesma key, como faz a carteira, não precisa mudar nada.
- **Uma construção é recusada (`502 provider_error`, registrada no log com o motivo)
  a menos que o envelope do DeFindex seja a chamada pedida e nada mais:** sem memo e
  sem outra pré-condição além de limites de tempo que fechem em até 15 minutos, uma
  taxa (incluída a de recursos do Soroban) dentro de `DEFINDEX_MAX_FEE_STROOPS`, uma
  única operação, mínimos de depósito dentro do `slippageBps` pedido, e uma única
  entrada de autorização, a de `caller`, para exatamente essa chamada (sob um
  depósito, só o vault puxando no máximo os valores pedidos de `caller`).
- **A key pública compartilhada é recusada em todas as rotas de `/v1/defindex`**
  (`403 insufficient_scope`), e elas não trazem mais `x-cosmos-public-key`.
- **Um valor grande demais é `400 validation_failed`, não mais
  `502 provider_error`:** `amounts` e `shares` são strings inteiras não maiores que
  9007199254740991, o maior que o `@defindex/sdk` carrega com exatidão.
- **Orçamentos novos:** as duas construções compartilham `vaults:build` e o
  submit tem `vaults:submit`, 20 por minuto cada um por consumer e endereço do
  cliente (`429 rate_limited`). As suas falhas do DeFindex agora estão no contrato
  (`x-cosmos-upstream`: 502, 503).
- **Variável nova `DEFINDEX_MAX_FEE_STROOPS`** (padrão `10000000`, 1 XLM, o teto que
  a carteira já aplica): o máximo que uma transação do DeFindex pode cobrar de quem a
  assina.

### Recuperação fácil: um módulo novo, uma tabela nova e `details` no envelope de erro

- **Rotas novas** em `/v1/wallet/easy-recovery` (`payments:read` /
  `payments:write`, aceitam a API key pública compartilhada): mover uma carteira
  entre dois dispositivos, descrito em
  [Recuperação fácil](#recuperação-fácil-mover-uma-carteira-entre-dois-dispositivos).
  Nenhuma rota existente mudou, e a rota que o gateway já tem as serve.
- **A migração `20261028200000_easy_recovery_sessions`** cria a tabela
  `easy_recovery_session` e o enum `EasyRecoveryStatus`; nada é reescrito.
  Execute `migrate deploy` antes de servir a nova versão.
- **O envelope de erro pode trazer `details`**, só nos códigos que o documentam
  (hoje `easy_recovery_code_invalid`, com `attemptsLeft`). Um campo opcional novo:
  os demais erros não mudam.
- **Nenhuma variável nova.** Um sweeper novo apaga as sessões expiradas no ritmo
  de `WALLET_AUTH_SWEEP_ENABLED` / `WALLET_AUTH_SWEEP_INTERVAL_MS`, sob o seu
  próprio advisory lock (`881_015`).

### Pagamentos: quando o checkout viu um link; volume liquidado dos swaps em USD

- **Migração `20261027180000_payment_checkout_seen`:** uma coluna `checkoutSeenAt` opcional em
  `payment_intent`; nada é reescrito. Execute `migrate deploy` antes de servir a nova versão.
- **Os payment intents respondem `checkoutSeenAt`:** quando o checkout hospedado leu o intent pela
  última vez enquanto estava aberto (pendente ou enviado). A página consulta
  `GET /v1/payment-links/{id}` enquanto um pagador a mantém aberta, então um valor dos últimos 30
  segundos indica que alguém está na página de pagamento. Gravado no máximo a cada 10 segundos, sem
  mexer em `updatedAt`.
- **`GET /v1/summary/series` valoriza os swaps:** `swaps.buckets[].volumeUsd`,
  `swaps.totals.volumeUsd` (com `unpriced`) e `swaps.previous.volumeUsd`, o que os swaps
  concluídos venderam em USD aos preços atuais da NEAR Intents.
- **O checkout hospedado informa a carteira do pagador:** `POST /v1/payment-links/{id}/events`
  (`@Public()`, orçamento por endereço de cliente) recebe `walletOpened`, `walletClosed` ou `sent`,
  e os intents os respondem como `checkoutWalletAt`, `checkoutWalletClosedAt` e `checkoutSentAt`.
  Apenas informativo: o status continua mudando pela blockchain. A migração
  `20261027190000_payment_checkout_events` adiciona as três colunas opcionais.

### Clientes: wallets em várias chains em vez de uma conta

- **Um cliente tem wallets** (`wallets`: `chain`, `address`, `label`), quantas precisar até
  20, na Stellar, Solana ou Monad. `POST /v1/customers` aceita `wallets`; as novas rotas
  `POST /v1/customers/{id}/wallets` e `DELETE /v1/customers/{id}/wallets/{walletId}` adicionam e
  removem uma. Uma wallet pertence a um único cliente de um comerciante: uma que outro cliente
  já tem responde `409 customer_wallet_taken` (um novo código de erro).
- **`account` fica obsoleto, não é removido.** As respostas o mantêm como o endereço da
  primeira wallet (null sem wallets). Na criação ele adiciona uma wallet; no `PATCH` um
  endereço substitui a primeira wallet (ou adiciona uma) e null a remove, como editava a única
  conta antes. O `PATCH` não aceita `wallets`.
- **`payments`, `succeeded` e `total` somam todas as wallets** de um cliente, cada uma na sua
  chain e na rede da key.
- **Migração `20261027120000_customer_wallets`:** uma tabela `customer_wallet`; cada `account`
  armazenada vira a primeira wallet do seu cliente, na chain que o seu formato indica, e depois
  a coluna `account` é removida. Se dois clientes de um comerciante tinham a mesma conta, o
  mais antigo fica com ela; uma conta que não pôde ser movida é acrescentada à `note` do
  cliente como `Previous account: ...`.
- **O pagador de um pagamento liquidado é buscado por wallet e chain:** um pagador que já está
  entre as wallets de um cliente não é adicionado de novo; um novo vira um cliente automático
  com essa wallet.

### Taxa do comerciante: `merchantFee` nos swaps e uma coluna opcional em sete tabelas

- **Novo, aditivo:** `merchantFee` em `POST /v1/swaps` (Stellar), `/v1/swaps/quote`,
  `POST /v1/cross-chain-swaps` e a sua cotação; veja **Taxa do comerciante**. As respostas
  ganham um `merchantFee` que pode ser null (as cotações, ao lado de `fee`). Um pedido
  sem taxa constrói exatamente o mesmo que antes.
- **Migração `20261026150000_merchant_fee`:** uma coluna JSONB `merchantFee` opcional em
  `payment_intent`, `swap`, `chain_swap`, `cross_chain_swap`,
  `liquidity_pool_operation`, `zk_payment` e `usdt0_transfer`. Sem backfill: as linhas
  existentes são lidas sem taxa.
- **Novo código de erro `merchant_fee_unsupported`** (400): uma taxa do comerciante num
  swap em Solana ou Monad.
- **Links de pagamento na Stellar também aceitam `merchantFee`** (`POST
  /v1/payment-intents/tx` e `/pay`; um link `pay` precisa de um `amount`). Links em Solana
  e Monad respondem `merchant_fee_unsupported`. As respostas e o link público ganham
  `merchantFee`; o link público também `payerAccountRequired`.
- **Nova rota `POST /v1/payment-links/{id}/transaction`** (`@Public()`): o envelope que o
  pagador de um link Stellar com taxa assina. **Passo de deploy:** a rota sem chave do
  APISIX para `/v1/payment-links/*` deve permitir `POST` (e o plugin CORS, `POST` com
  `Content-Type`), ou o checkout não consegue montá-lo.
- **Nova variável `PAYMENT_LINK_CHECKOUT_URL`** (padrão
  `https://payments.cosmospay.lat`): para onde aponta o `uri` desses links.
- **Links de pagamento na Solana aceitam `merchantFee`** (com `amount`): o link é um
  transaction request do Solana Pay nas novas rotas sem chave `GET` / `POST
  /v1/payment-links/{id}/solana-pay` (`@Public()`, orçamento por endereço), servidas pela
  rota sem chave de payment-links do gateway. **Nova variável `PAYMENT_LINK_API_URL`**
  (padrão `WALLET_AUTH_PUBLIC_BASE_URL`).
- **Links de pagamento em Monad aceitam `merchantFee`** com endereços de depósito: um
  contrato novo, `contracts/PaymentSplitForwarder.sol` (artefato
  `src/evm/payment-split-forwarder.artifact.ts`, compilado por `npm run contracts:compile`
  ao lado do PaymentForwarder, que não muda). A migração
  `20261026190000_evm_deposit_merchant_fee` adiciona `feeWallet` e `merchantFee` a
  `evm_deposit_address` (null em todo endereço existente, que continua um
  PaymentForwarder).
- **Swaps na Solana aceitam `merchantFee`**: a transferência da taxa é acrescentada à
  transação do Jupiter (`src/solana/solana-message.ts` lê e reescreve uma transação v0; as
  tabelas de endereços são lidas pelo RPC da Solana). Swaps em Monad continuam respondendo
  `merchant_fee_unsupported`.
- **Pagamentos privados aceitam `merchantFee`**: uma terceira transferência confidencial
  para a wallet da taxa. `POST /v1/zk-checkout/{id}/confirm` recebe `merchantFeeTxHash`
  (obrigatório exatamente quando o pagamento tem taxa do comerciante); novo código de erro
  `merchant_fee_transfer_mismatch`; as respostas ganham `merchantFee`, e a visão do dono
  `merchantFeeTxHash`. A migração `20261026210000_zk_payment_merchant_fee_tx` adiciona a
  `zk_payment` um `merchantFeeTxHash` anulável e único.
- **Uma taxa do comerciante que arredonda para nada é recusada** em toda operação
  (`400 invalid_amount`); na Stellar ela montava antes um pagamento de zero.
- **Operações de liquidez aceitam `merchantFee`** (`POST /v1/liquidity-pools/deposit` e
  `/withdraw`): `bps` de cada ativo, um pagamento por ativo na mesma transação; `fixed` é
  recusado. Respostas e webhooks ganham `merchantFee`, cujos `amountB` / `assetB` são a
  perna do ativo B.
- **Swaps em Monad aceitam `merchantFee`** quando `KURU_MERCHANT_FEE_ROUTER` nomeia um
  `contracts/MerchantFeeSwapRouter.sol` implantado (artefato
  `src/evm/merchant-fee-swap-router.artifact.ts`). **Passo de deploy:** implantar o bytecode
  do artefato seguido do endereço do router da Kuru Flow como palavra de 32 bytes, de
  qualquer conta (o contrato não tem dono), e definir a variável. A wallet desse swap
  aprova o router, não a Kuru. Sem ela, swaps em Monad continuam respondendo
  `merchant_fee_unsupported`.
- **Transferências USDT0 aceitam `merchantFee`** quando `USDT0_FEE_WRAPPER` nomeia
  um `contracts/soroban/usdt0-fee-wrapper` implantado (wasm commitado ao lado do crate, fixado
  por `USDT0_FEE_WRAPPER_WASM_SHA256`). **Passo de deploy:** o comando
  `stellar contract deploy` da seção de USDT0, e depois definir a variável. As respostas
  ganham `merchantFee`. Sem ela, `merchant_fee_unsupported`.
- **Transferências USDT0 cobram a comissão do plano** pelo wrapper de taxas
  (`USDT0_FEE_WRAPPER`, cujo `send` recebe uma lista de taxas): `feeBps` de `amount` para
  `STELLAR_SWAP_FEE_WALLET`, que precisa ter trustline de USDT0. A migração
  `20261026230000_usdt0_commission` adiciona `feeBps`, `feeAmount` e `feeWallet` a
  `usdt0_transfer`; transferências e cotações os devolvem. Sem o wrapper, sem comissão,
  como antes.

### As listas seguem a rede da chave; as leituras do dashboard ficam em cache

- **Cada lista se limita à rede para a qual a chave aponta** (uma correção de
  comportamento da API): `GET /v1/payment-intents`, `/v1/swaps` (também com `?chain=`),
  `/v1/cross-chain-swaps`, `/v1/usdt0/transfers`, `/v1/liquidity-pools/operations` e
  `/v1/zk-payments` respondem só as linhas da rede da chave, na página e em `total`, como
  `/v1/summary` sempre fez. Uma chave de produção não vê mais payment intents da rede de
  testes (o dashboard em Produção os listava), nem uma chave sandbox os da mainnet. Os swaps
  de Solana e Monad, os swaps cross-chain e as transferências USDT0 são só da mainnet, então
  uma chave sandbox não lista nenhum. Ler uma linha pelo seu id não muda.
- **`/v1/summary`, `/v1/summary/series` e `/v1/balances` são reaproveitados por consumidor e
  rede durante `ANALYTICS_CACHE_TTL_MS`** (10 s por padrão; `0` desliga), e chamadas idênticas
  que chegam juntas compartilham um só cálculo. Um número pode levar até esse tempo para
  refletir um pagamento novo, e cada réplica tem o seu próprio cache. Os logs não ficam em
  cache.
- **A lista de tokens da NEAR Intents é buscada na inicialização e renovada em segundo
  plano**: passado o TTL de cinco minutos, a lista que existe é servida (por até uma hora)
  enquanto uma única busca a substitui, então os valores em USD e a lista de ativos
  cross-chain não esperam mais cerca de 0,8 s pelo 1Click a cada cinco minutos.
  `NEAR_INTENTS_TOKENS_PREFETCH=false` pula a busca na inicialização. Sem migração.
- **`GET /v1/summary/series` responde uma parte `zkPayments`**: os pagamentos privados por
  intervalo (`count`, `succeeded`, `expired`, `volume`, `volumeUsd`) e nas duas janelas
  (também com `fees` e `feesUsd`), na rede da chave como todas as outras partes. Os valores
  são XLM, avaliados ao preço do XLM; `expired` conta um pagamento pendente após o prazo, como
  toda leitura deles faz. Aditivo: nenhum campo mudou nem saiu. Sem migração.

### Painel: volume liquidado em USD

- **`GET /v1/summary` e `GET /v1/summary/series` valorizam o volume liquidado em USD.**
  `volume` continua somando o valor de cada ativo; ao lado, `/v1/summary` responde
  `amountUsd` em cada linha de `volume` mais `volumeUsd` e `unpriced`, e a série responde
  `volumeUsd` em cada bucket de pagamentos e `volumeUsd` e `unpriced` em `totals` e
  `previous`. É aditivo: nenhum campo mudou nem saiu.
- **Cada ativo é valorizado pelo preço de referência atual da NEAR Intents** (a lista de
  tokens dela, a mesma que `GET /v1/cross-chain-swaps/assets` lê, em cache por minutos):
  um valor indicativo ao preço de hoje, não ao do dia de cada pagamento. Um token de mainnet
  só é precificado pelo contrato (na Stellar, código e emissor), então um token que a NEAR
  Intents não lista conta em `unpriced`; um pagamento do sandbox é valorizado como o seu
  homônimo de mainnet (o XLM de testnet ao preço do XLM).
- **Os preços nunca derrubam o painel.** Se a lista da NEAR Intents não puder ser lida em
  2,5 s (`USD_PRICES_WAIT_MS`), os campos em USD vêm null (um bucket sem atividade
  continua `"0.00"`) e todo o resto responde como antes. Sem migração nem variável nova;
  um deploy que bloqueia chamadas de saída para `NEAR_INTENTS_BASE_URL` recebe os campos
  em USD como null.

### Transferências de USDT0, e leituras públicas de um swap

- **Rotas novas sob `/v1/usdt0`** (`swaps:read` / `swaps:write`): USDT0 enviado da
  Stellar para 21 redes EVM pelo OFT da LayerZero, somente mainnet. O que elas fazem
  está em [USDT0 a partir da Stellar](#usdt0-a-partir-da-stellar-layerzero). Nenhuma
  resposta existente mudou.
- **`GET /v1/swaps/{id}` e `GET /v1/cross-chain-swaps/{id}` agora admitem a chave
  pública compartilhada, com um token de registro**, para que um swap feito sem conta
  possa acompanhar o próprio status. Um create com essa chave agora responde
  `publicToken`; as duas leituras, `GET /v1/usdt0/transfers/{id}` e
  `POST /v1/usdt0/transfers/{id}/submit` o exigem em `X-Record-Token` (ou respondem
  `404`). **Não é uma mudança incompatível:** `POST /v1/swaps/{id}/submit` e
  `POST /v1/cross-chain-swaps/{id}/deposit`, que a carteira já chama com a chave
  pública, recusam um token errado mas ainda aceitam um ausente, com um aviso de uso
  obsoleto no log. As carteiras devem começar a enviar `X-Record-Token` com o token da
  resposta do create; quando o fizerem, defina
  `PUBLIC_RECORD_TOKEN_REQUIRED_ON_LEGACY=true` e essas duas rotas também passam a
  exigi-lo. Chaves reais não são afetadas, e `GET /v1/swaps` e
  `GET /v1/cross-chain-swaps` continuam fechadas para a chave pública. Passo de
  deploy: adicione `X-Record-Token` ao `allow_headers` do CORS do gateway.
- **A migração `20261025210000_usdt0_transfers`** cria a tabela `usdt0_transfer` e o
  enum `Usdt0TransferStatus`; nada é reescrito. Rode `migrate deploy` antes de o novo
  build servir tráfego.
- **Nova variável `STELLAR_RPC_URL_MAINNET`**, opcional: o RPC do Soroban da mainnet
  da Stellar. Sem valor, o serviço usa o endpoint público da Gateway.fm, que tem limite
  de taxa; em produção configure o de um provedor.
- **`GET /v1/summary/series` conta as transferências de USDT0 como swaps** de um tipo
  novo, `usdt0` (em `swaps.totals.byKind` e em cada número de swaps), e responde
  `buckets` também para as operações de liquidez e as entregas de webhooks; veja a nota
  da série mais abaixo. Transferências de USDT0 ainda não emitem nenhum evento de
  webhook.

### Swaps: a transação adiciona a trustline que falta ao seu source

- **`POST /v1/swaps` na Stellar não recusa mais um `source` que não confia no ativo
  que compra.** Quando o destino é o `source` (o padrão), o envelope começa com um
  `changeTrust` para esse ativo, antes do pagamento da comissão e do path payment,
  e uma só assinatura cobre os dois. Antes respondia `400 trustline_missing`. Um
  `destination` diferente sem a trustline continua recusado com
  `400 trustline_missing`, e a mensagem agora diz que só essa conta pode
  adicioná-la (o mesmo vale para o `recipient` Stellar de um swap cross-chain).
- **Novo campo `trustline` na resposta** (`{ code, issuer }` ou `null`) no swap que
  a criação, a leitura individual e o submit devolvem: o ativo para o qual a
  transação adiciona uma trustline. É lido do envelope armazenado, então swaps
  montados antes desta versão respondem `null` e um replay idempotente responde
  exatamente como a primeira chamada. `GET /v1/swaps` não o traz, assim como `qr`.
- **Nova recusa `400 insufficient_balance`** quando adicionar essa trustline
  deixaria o `source` abaixo do novo saldo mínimo (mais uma reserva base de
  0.5 XLM) depois dos XLM que o swap envia e da taxa de rede. A verificação de saldo
  de um depósito de liquidez agora também conta patrocínios e os XLM que ofertas
  abertas retêm, como a rede faz.
- **`POST /v1/payment-intents/tx` recusa um ativo emitido em que o `destination`
  não confia** com `400 trustline_missing` (documentado antes, nunca aplicado),
  lendo a conta do destino na Horizon para saber. Sem migração e sem variável nova.

### Pagamentos privados: um módulo novo, uma tabela nova e um evento de webhook

- **Rotas novas** sob `/v1/zk-payments` (`payments:read` / `payments:write`) e a
  rota sem chave `/v1/zk-checkout` (`@Public()`): pagamentos confidenciais no token
  confidencial da Cosmos Pay, por enquanto somente na testnet. O que elas fazem está
  em [Pagamentos privados](#pagamentos-privados-valores-confidenciais-na-stellar). Nenhuma
  resposta existente mudou.
- **A migração `20261025180000_zk_payments`** cria a tabela `zk_payment` e o enum
  `ZkPaymentStatus`, e acrescenta `ZK_PAYMENT_SUCCEEDED` a `WebhookEventType`; nada
  é reescrito. Rode `migrate deploy` antes de o novo build servir tráfego.
- **Novo evento de webhook `ZK_PAYMENT_SUCCEEDED`**, durável como os demais eventos
  de liquidação. Um endpoint inscrito em todos os eventos o recebe; um com uma lista
  explícita não, até o evento ser adicionado a ela.
- **Variáveis novas**, todas opcionais: o conjunto `ZK_PAYMENTS_TESTNET_*` liga a
  funcionalidade para as chaves `dev` (`npm run zk:deploy-testnet` o escreve), e o
  boot recusa um conjunto configurado pela metade. `ZK_PAYMENTS_MAINNET_*` existe e
  continua sem valor.
- **Dependência nova** `stellar-confidential-token-sdk`, fixada em um commit do seu
  repositório no GitHub (ela não está no npm); `npm ci` gera o seu `dist/` pelo
  script `prepare` dela. O servidor a carrega sob demanda, na primeira requisição
  de pagamento privado.
- **Passo de deploy:** adicione `/v1/zk-checkout/*` à rota sem chave do APISIX, com
  CORS para `GET` e `POST`, expondo `Retry-After` e `ratelimit-*`, como para
  `/v1/payment-links/*`.

### Clientes: uma conta em qualquer chain, e estatísticas na rede da key

- **`account` em `POST /v1/customers` e `PATCH /v1/customers/{id}` aceita um endereço
  de Solana ou de Monad** além de uma conta Stellar, distinguidos pela forma. Um endereço
  de Monad é guardado com checksum EIP-55, como as intenções de pagamento registram um
  pagador de Monad. Uma conta Stellar agora precisa passar no checksum StrKey: um texto
  `G...` que só parecia uma, e que o padrão anterior deixava passar, é recusado com
  `400`. Sem migração: as contas guardadas não mudam.
- **`payments`, `succeeded` e `total` em `GET /v1/customers` contam só a rede para a
  qual a key aponta** (`prod` → `public`, `dev` → `testnet`), e encontram o pagador em
  qualquer chain. Antes somavam as duas redes, então a lista de uma key de sandbox
  mostrava pagamentos de mainnet; os números podem cair para um consumer que recebe nas
  duas.

### Séries do dashboard: swaps, liquidez e webhooks ao lado dos pagamentos

- **Nova rota `GET /v1/summary/series`** (`payments:read`; `period` é `day`, `week`,
  `month` ou `year`): os números que o resumo do dashboard mostra em gráfico, em 30
  dias, 12 semanas, 12 meses ou 5 anos de buckets em UTC (as semanas começam na
  segunda-feira, um bucket sem atividade é um zero), com os totais da janela e os da
  janela imediatamente anterior, para o crescimento. Os pagamentos trazem seu volume
  liquidado e seus pagadores distintos; os swaps de todo tipo são contados por bucket e
  divididos por tipo (`dex` para a DEX da Stellar, `chain` para Jupiter e Kuru Flow,
  `crossChain` para NEAR Intents, `usdt0` para USDT0 enviado a partir da Stellar através
  da LayerZero); operações de liquidez (`liquidity.buckets`: `count`, `succeeded`,
  `failed`) e entregas de webhooks (`webhooks.buckets`: `deliveries`, `failed`) também
  são contadas por bucket, nos mesmos buckets, além dos seus totais da janela. Só agrega
  no Postgres: sem migração, sem variável nova, e nenhuma resposta existente mudou.
- **Cada número tem o escopo dos próprios dados da key.** Pagamentos, swaps e operações
  de liquidez são os do consumer na rede para a qual sua key aponta (`prod` → `public`,
  `dev` → `testnet`), então uma key de sandbox não conta nenhum swap de Solana, Monad
  ou entre redes, nem nenhuma transferência de USDT0: esses rodam só em mainnet. As entregas de webhooks são as do consumer
  em todos os seus endpoints, porque um endpoint não pertence a nenhuma rede.
  `GET /v1/swaps`, `GET /v1/cross-chain-swaps` e `GET /v1/liquidity-pools/operations`
  não filtram por rede, então seus totais podem ser maiores que os da série.
- **Concluído, falho e em andamento são uma tabela por modelo** em
  `src/analytics/analytics.constants.ts`: um swap ou operação que falhou ou expirou
  conta como falho, assim como um swap entre redes reembolsado; uma transferência de
  USDT0 entregue conta como concluída; tudo o que não é final está em andamento. Um
  valor novo de `SwapStatus`, `CrossChainSwapStatus` ou `Usdt0TransferStatus` não
  compila até ser mapeado ali.

### Swaps entre redes: todas as redes da NEAR Intents, e um `depositUri` nullable

- **`originChain` e `destinationChain` aceitam 35 ids de rede**: `stellar`, `solana`
  e `monad` como antes, e os códigos do 1Click para o resto (`eth`, `base`, `arb`,
  `op`, `bsc`, `pol`, `avax`, `gnosis`, `bera`, `scroll`, `xlayer`, `abs`, `plasma`,
  `hood`, `hypercore`, `btc`, `ltc`, `doge`, `bch`, `dash`, `zec`, `xrp`, `tron`,
  `ton`, `near`, `sui`, `aptos`, `movement`, `starknet`, `cardano`, `aleo`, `fogo`).
  Requisições existentes e linhas guardadas não mudam; `recipient` e `refundTo` são
  validados contra a rede nomeada, e o enum de redes cresce em toda resposta de
  swaps entre redes.
- **`depositUri` pode ser `null`** nas respostas de swaps entre redes e nos webhooks
  `CROSS_CHAIN_SWAP_*`, numa rede sem padrão de link de carteira; o `qr` então
  codifica `depositAddress`. Um cliente que abre `depositUri` sem verificar precisa
  tratar `null`.
- **Um par dentro de uma mesma rede é cotado em todas as outras redes** (`eth` →
  `eth`). Stellar, Solana e Monad continuam respondendo `400` e apontando para
  `/v1/swaps`.
- **`GET /v1/cross-chain-swaps/assets` lista os tokens de todas as redes**, cada um
  com dois campos novos: `chainName` e `priceUsd` (apenas indicativo, com no máximo
  alguns minutos, nunca usado para cotar). Um cliente que recusa campos de resposta
  desconhecidos precisa ser regenerado a partir do contrato.
- **A migração `20261025120000_cross_chain_deposit_uri_nullable`** remove o
  `NOT NULL` de `cross_chain_swap.depositUri`; nada é reescrito. Rode
  `migrate deploy` antes de o novo build receber tráfego: ele grava `null` ali.

### Intenções de pagamento: um design de checkout por intenção

- **Novo campo opcional `checkoutTheme`** (`classic`, `split`, `ticket` ou `card`)
  em `POST /v1/payment-intents/tx`, `POST /v1/payment-intents/pay` e
  `PATCH /v1/payment-intents/{id}`, e em toda resposta de intenção de pagamento e em
  `GET /v1/payment-links/{id}`. É aditivo: uma requisição sem ele se comporta como
  antes, e toda intenção existente responde `classic`. Um cliente que recusa campos
  de resposta desconhecidos precisa ser regenerado a partir do contrato.
- **A migração `20261024120000_payment_intent_checkout_theme`** adiciona uma coluna
  nullable, `payment_intent.checkoutTheme`; nada é reescrito. Rode
  `migrate deploy` antes de o novo build receber tráfego: toda leitura de intenções
  de pagamento seleciona a coluna.

### Links de pagamento: uma leitura pública para páginas de checkout hospedadas

- **Nova rota `GET /v1/payment-links/{id}`** (`@Public()`): uma intenção de pagamento
  como quem paga pode vê-la, para o checkout em `https://payments.cosmospay.lat/<id>`.
  O que ela devolve, e por quê, está em API. Sem migração, sem variável nova, e
  nenhuma resposta existente mudou.
- **Passo de deploy:** adicione `/v1/payment-links/*` à rota sem chave do APISIX (sem
  `key-auth`) e permita `https://payments.cosmospay.lat` no plugin CORS dessa rota
  para `GET`, expondo `Retry-After` e `ratelimit-*`. Sem a rota a página recebe `401`;
  sem CORS o navegador descarta toda resposta.

### `X-Cosmos-Internal` precisa trazer um MAC do segredo do gateway

- **Um `X-Cosmos-Internal: 1` puro é recusado.** `/v1/admin` responde `403 admin_console_only`, e quem chama deixa de ser tratado como interno em qualquer lugar: recebe os limites de taxa por consumidor, e suas linhas no log de requisições não são marcadas. O header agora traz `v1.<unix seconds>.<hex>`, um HMAC-SHA256 assinado com `APISIX_GATEWAY_SECRET` e aceito dentro de cinco minutos do relógio do servidor (`src/admin/console-marker.ts`).
- **Scripts de operações que chamam `/v1/admin` diretamente precisam gerar o marcador a cada chamada.** O trecho `openssl` + `curl` no fim da entrada de `ADMIN_API_CREDENTIALS`, mais abaixo, faz isso.
- **Implante o serviço e a plataforma de desenvolvedores juntos.** Agora é o console que gera o marcador. Um console antigo contra este serviço recebe `403` em toda chamada de admin; um console novo contra um serviço anterior continua funcionando, porque o serviço anterior aceita qualquer valor exceto `0`, `false`, `no` e `off`. Se os dois não puderem sair ao mesmo tempo, implante primeiro a plataforma de desenvolvedores.
- **Nenhuma variável de ambiente nova.** O MAC é assinado com `APISIX_GATEWAY_SECRET`, que o serviço e o console já compartilham.

### Campos de recebedor e consultas de listas de admin mais rígidos

- **`POST /v1/kyc/receivers` e `PUT /v1/kyc/receivers/{id}` recusam com `400` campos de identidade malformados.** `country` e `id_doc_country` (no nível superior e em `owners[]`) devem ser códigos ISO 3166-1 alfa-2 em maiúsculas (`US`, não `us` nem `USA`); `date_of_birth` (no nível superior e em `owners[]`) e `formation_date` devem ser data-horas ISO 8601 com deslocamento (`1985-04-12T00:00:00.000Z`, não `1985-04-12`); `owners[].ownership_percentage` deve ser um número de 0 a 100; `website` deve ser uma URL `http`/`https` absoluta sem credenciais. Antes cada um era guardado como digitado e falhava na BlindPay só ao habilitar o recebedor, depois da revisão.
- **As consultas das listas de `/v1/admin` são validadas.** Um `status` desconhecido para aquela lista, um `take` fora de 1–200, um `skip` negativo ou um parâmetro que a rota não aceita agora é `400`; um `status` inválido chegava antes ao banco de dados e voltava como `500`. Os padrões não mudam (`take=50`, `skip=0`).
- **As leituras de admin de recebedores, payins e payouts retornam uma lista explícita de campos.** Os campos são os que eram retornados antes; uma coluna adicionada depois a essas tabelas não é mais retornada até ser incluída na lista.

### BlindPay: linhas antes da chamada ao provedor, e uma única conclusão por pagamento

- **A migração `20261006120000_blindpay_pending_rows`** torna anuláveis
  `payin.blindpayId` e `payout.blindpayId`, adiciona `executionKey` (único) e
  `lastCheckedAt` às duas tabelas, e adiciona `environment`, `blindpayId`,
  `appliedAt` e `lastAttemptAt` a `blindpay_webhook_event`. As linhas de entrega
  existentes são marcadas como aplicadas.
- **Nenhuma resposta muda de formato.** As linhas que ainda esperam um id do provedor
  (`pending_provider`, `provider_unconfirmed`) não são devolvidas pelas rotas do
  tenant; as listas de administração `/v1/admin/payins` e `/v1/admin/payouts` as
  mostram, com `blindpayId: null`.
- **`PAYIN_COMPLETED` e `PAYOUT_COMPLETED` são deduplicados** como os demais eventos
  terminais: uma segunda conclusão com um `svix-id` novo não produz mais um segundo
  evento com um `evt_` novo. Os outros eventos do BlindPay são reemitidos apenas
  quando a linha realmente mudou.
- **O reconciliador do BlindPay roda junto com o observador de liquidação**
  (`OBSERVER_ENABLED`); desligar o observador também o desliga.

### Payment intents: uma transação liquida um único intent, entre todos os tenants

- **A migração `20261006130000_payment_settlement`** adiciona `payment_settlement` e a preenche a partir de cada intent SUCCEEDED. Onde um mesmo hash já liquidou vários intents, o mais antigo mantém a reivindicação; o arquivo da migração traz a consulta que lista os demais para revisão.
- **Uma transação que já liquidou um payment intent — de qualquer consumer — não liquida mais outro.** `POST /v1/payment-intents/{id}/validate` e `PATCH /v1/payment-intents/{id}` com `status: SUCCEEDED` respondem `409 transaction_already_settled` e deixam o intent como estava. O destino não está vinculado a um consumer e o memo é escolhido por quem chama, então outro tenant — ou qualquer chamador sob a chave pública compartilhada — podia copiar um intent termo a termo e ser liquidado pela transação do pagador dele. O observer trata essa correspondência como ausência de pagamento: o intent continua PENDING e expira sem pagamento.
- **O pagamento vai para o intent mais antigo que ele paga.** Um intent recebe o mesmo `409 transaction_already_settled` quando a transação também paga um intent mais antigo de outro consumer, então uma cópia feita depois do original perde mesmo que sua liquidação rode primeiro, e o original é liquidado na passada seguinte. Uma cópia feita ANTES do original vence, mas só enquanto está aberta: um intent EXPIRED não supera ninguém, então quando a cópia expira o original é liquidado. Criá-la exige conhecer o memo do original de antemão, então deixe este serviço gerar os memos (omita `memo`) em vez de enviar memos previsíveis como números de pedido. O outro lado da regra: um pagamento que chega depois que o original expirou pode ir para uma cópia mais recente que não expirou. Na Monad isso também cobre uma cópia paga no endereço de depósito de outro intent, cujo pagamento o repasse do relayer liquidou com outro hash. Só um rival que a cadeia confirma como pago recusa uma liquidação, nunca a quantidade de rivais, e um rival precisa descrever o mesmo pagamento (memo, destino, ativo e valor na Stellar). **Monad sem relayer é a exceção:** um pagamento direto não carrega nada próprio do intent — destino, token e valor são públicos —, então dois intents em modo direto para o mesmo endereço e valor são indistinguíveis e não são ordenados por idade; o primeiro a liquidar fica com o pagamento. Use os endereços de depósito do relayer na Monad e memos gerados pelo serviço na Stellar.
- **`DELETE /v1/payment-intents/{id}` responde `409 operation_in_flight`** quando o status do intent muda entre a leitura e a exclusão, normalmente porque acabou de ser pago. Antes ele era excluído mesmo assim.

### Login da wallet: os signatários de uma wallet recuperada seguem `STELLAR_NETWORK`

- **`WALLET_AUTH_SIGNERS_HORIZON_URL` agora usa por padrão o Horizon de `STELLAR_NETWORK`** (`STELLAR_HORIZON_URL_PUBLIC` / `STELLAR_HORIZON_URL_TESTNET`, ou o da SDF), e não sempre o da rede pública. É consultado quando uma wallet recuperada via SEP-30 assina `POST /v1/wallet/auth/finish` com a chave que substituiu sua chave mestra. Num deploy em testnet a consulta ia para a mainnet, não encontrava a conta, e o login de toda wallet recuperada respondia `400 wallet_signature_invalid`.
- **`WALLET_RECOVERY_SPONSOR_NETWORK_PASSPHRASE` e `WALLET_RECOVERY_SPONSOR_HORIZON_URL` também a seguem**, para que o sponsor leia a conta no mesmo ledger.
- **Passo de deploy:** `STELLAR_NETWORK` vale `testnet` por padrão. Um deploy que serve wallets da mainnet e a deixa sem definir (as API keys escolhem a rede a cada request) agora precisa definir `STELLAR_NETWORK=public`, ou estas três variáveis, explicitamente. Caso contrário, as wallets da mainnet recuperadas não conseguem mais fazer login, e um sponsor configurado monta transações de testnet.
- **Só um ledger é consultado.** Consultar os dois permitiria que uma chave adicionada ao mesmo endereço na outra rede assinasse por esta.

### Backups da carteira: uma porta de recuperação por email, nas mãos dos dois servidores de recuperação

- **A migração `20261004120000_recovery_backup_shares`** adiciona `recovery_backup_share`. Só um
  servidor de recuperação (`RECOVERY_ROLE`) a escreve; aplique a migração nos dois.
- **Rotas novas nos servidores de recuperação:** `PUT`, `GET` e `DELETE /v1/sep30/shares/{address}`,
  `@Public()` como o resto do SEP-30 e servidas pela mesma rota sem chave. A carteira divide uma
  chave aleatória em duas, entrega uma metade a cada servidor com o token SEP-10 da conta e sela
  a chave de dados do backup sob a chave inteira como uma porta `recovery`. Provar o email aos
  DOIS servidores (o ID token do Authentik, ou o código que cada servidor envia) devolve as duas
  metades: o backup abre e a pessoa define uma senha nova. A semente — e o endereço em cada
  rede — sobrevive, ao contrário do SEP-30, que recupera só a conta Stellar.
- **A confiança que isto acrescenta:** um servidor sozinho guarda ruído aleatório. Os dois
  juntos, ou quem controle a caixa de email E consiga que os dois servidores a aceitem, podem
  abrir um backup com esta porta. Execute os dois em infraestrutura separada e com remetentes
  `MAIL_*` distintos, como o SEP-30 já exige.
- **`GET /v1/sep30/shares` (sem endereço) lista todas as metades arquivadas sob o e-mail
  comprovado**, paginado por `after` como `GET /v1/sep30/accounts`. Quem fez backup de várias
  carteiras com um mesmo e-mail esquece a senha de todas de uma vez; agora uma prova por servidor
  devolve todos os backups e não só o mais recente. Apenas com um token de identidade: o token
  SEP-10 de uma conta recebe `403`, pois já alcança a sua única metade pelo endereço.
- **`isBackupBox` aceita um slot `recovery` numa caixa `v: 4`**, ao lado de pelo menos um slot de
  senha ou de passkey. Uma caixa cuja única porta seja `recovery` é recusada.
- **O código por email de um servidor de recuperação** agora também vai para uma caixa de email
  que só guarda ali uma metade de backup.

### Swaps na Solana e na Monad: `chain` em `/v1/swaps` e uma tabela nova

- **A migração `20261003120000_chain_swaps`** adiciona a tabela `chain_swap`. Nada
  existente muda: `/v1/swaps` sem `chain` responde byte a byte como antes.
- **`/v1/swaps` aceita `chain`** (`stellar` | `solana` | `monad`) nos corpos de quote
  e create, e como parâmetro da listagem. Para Solana e Monad, create, a leitura
  individual e submit respondem um `ChainSwapEntity` (`oneOf` no contrato).
- **`POST /v1/swaps/{id}/submit`:** `signedXdr` deixa de ser obrigatório quando
  `signedTransaction` é enviado. Um swap da Stellar continua exigindo-o, com a
  mesma mensagem.
- **`/v1/cross-chain-swaps` agora recusa todo par na mesma rede** — antes cotava
  Solana → Solana e Monad → Monad pela NEAR Intents — e aponta para `/v1/swaps`.
- **Um nó da Solana ou da Monad recusar uma transmissão é `400 transaction_rejected`**,
  não mais `502 provider_error`. Isso inclui o relayer do encaminhador de depósitos
  da Monad, que registra e tenta de novo como antes.
- **Antes de habilitar:** configure `SOLANA_SWAP_FEE_WALLET` e crie sua conta de
  tokens para cada mint de saída esperado, configure `MONAD_SWAP_FEE_WALLET` e obtenha
  uma `KURU_API_KEY` para volume de produção.

### Swaps entre redes: um módulo novo, uma tabela nova e seis eventos de webhook

- **A migração `20261002120000_cross_chain_swaps`** adiciona a tabela
  `cross_chain_swap` e acrescenta seis valores a `WebhookEventType`:
  `CROSS_CHAIN_SWAP_CREATED`, `_UPDATED`, `_SUCCEEDED`, `_REFUNDED`, `_FAILED`,
  `_EXPIRED`. Nada existente é reescrito.
- **Rotas novas sob `/v1/cross-chain-swaps`**, reutilizando os scopes `swaps:read` /
  `swaps:write`; a chave pública compartilhada alcança assets, quote, create e
  deposit, nunca as duas leituras.
- **Antes de habilitar:** configure `NEAR_INTENTS_FEE_RECIPIENT` (uma conta NEAR) ou
  todo plano com comissão responde `503 misconfigured`, e configure
  `NEAR_INTENTS_API_KEY`, ou o 1Click adiciona a própria taxa e fica com metade da
  comissão.
- **`provider_error` agora também é um `400`**: a NEAR Intents recusar uma cotação
  ("amount is too low for bridge") é algo que quem chama pode mudar, então chega como
  `400 provider_error` com o motivo do 1Click, como já acontecia com um 4xx do
  BlindPay.
### Backups de wallet: Argon2id e cifragem em repouso

- **Defina `WALLET_BACKUP_ENCRYPTION_KEY` antes do deploy** (`openssl rand -base64 32`); o
  boot recusa uma porta de login sem ela. Cada caixa guardada é cifrada de novo com ela
  (AES-256-GCM, ligada ao seu `chain:address`), então um dump, réplica ou backup do banco
  não é uma cópia do backup de ninguém. Depois rode **`npm run backups:reencrypt`** uma vez:
  ele cifra as linhas escritas antes. Rotação: mova a chave antiga para
  `WALLET_BACKUP_ENCRYPTION_PREVIOUS_KEYS`, defina uma nova, rode o script e remova a antiga.
- **Caixas `v: 4` são aceitas**: o formato por slots do v3 com uma porta de senha Argon2id
  (`kdf: "argon2id"`, `m` ≥ 19 MiB, `t` ≥ 2). A wallet sela todo backup novo como v4
  (64 MiB, 2 passadas) e sela de novo como v4 uma caixa v2/v3 só com senha ao restaurá-la.
  v2 e v3 continuam aceitas e entregues.
- **A wallet pede uma senha de 12 caracteres** que não seja comum; as senhas existentes
  continuam funcionando até serem trocadas.
- **O banco em si** ainda precisa de cifragem na camada de armazenamento (disco / volume),
  backups cifrados e acesso limitado a este serviço: a chave em repouso protege a coluna de
  backups, não o resto das linhas.

### Backups de wallet: um por wallet, todos restaurados no login

- **A migração `20261001120000_wallet_backups_per_wallet`** troca a regra de um backup por
  conta por um por `(chain, address)` dentro da conta. As linhas existentes são mantidas
  como estão.
- **`POST /v1/wallet/auth/oauth/claim` e `email/verify` devolvem `backups`**, todas as caixas
  que a conta guarda, da mais nova para a mais antiga. `backup` continua como a mais nova e
  fica obsoleto.
- **`POST /v1/wallet/auth/finish` com um `backup` de outra wallet o adiciona**; não responde
  mais `backup_conflict`. Uma caixa da mesma wallet substitui a sua. `replaceBackup` é aceito
  e ignorado. Até 20 wallets por conta; a 21ª é `400 wallet_backup_limit`.

### A plataforma de desenvolvedores sai do caminho das requisições

- **Variáveis removidas:** `WALLET_AUTH_CONSOLE_URL`, `WALLET_AUTH_CONSOLE_SECRET`,
  `RECOVERY_EMAIL_DELIVERY_URL`, `RECOVERY_EMAIL_DELIVERY_SECRET`. São ignoradas.
- **A porta de email agora precisa de** `MAIL_FROM` + `MAIL_RESEND_API_KEY` / `MAIL_SMTP_*` (um
  remetente verificado no Resend) **e** `APISIX_ADMIN_URL` + `APISIX_ADMIN_KEY`. Sem
  os dois, `GET /v1/wallet/auth/providers` informa `email: false`; um login por
  provedor ainda conclui o callback, mas `POST /v1/wallet/auth/finish` responde
  `503 misconfigured` até o par admin ser definido. Cada par é definido junto ou o
  boot recusa.
- **Um servidor de recuperação que enviava códigos por email** define
  `RECOVERY_EMAIL_CODES=true` e seu próprio `MAIL_*`. `APISIX_ADMIN_KEY` num servidor
  de recuperação impede o boot.
- **Nova rota `GET /v1/public-key`** (`@Public()`), alimentada por
  `PUBLIC_API_KEY_DEV` / `PUBLIC_API_KEY_PROD`: copie os valores que a plataforma
  emitiu para a chave pública. Adicione o path à rota sem chave do APISIX (sem
  `key-auth`), ou as wallets recebem `401`.
- **As chaves de wallet agora ficam sob `cosmos_wallet_<accountId>`**; veja a seção
  acima para as contas que a plataforma provisionou. Os formatos de resposta não
  mudam.
- **`POST /v1/wallet/auth/finish` sem `backup`** conecta a wallet que assina à conta e devolve suas chaves: não responde mais `backup_conflict` quando a conta faz backup de outra wallet, e não move mais o `address` da conta. Com `backup` nada mudou. É assim que uma wallet importada de uma seed se conecta agora ao Cosmos Pay.
- **`POST /v1/aliases/{name}/recovery` fica aberto a chaves com `payments:write`, inclusive a chave pública compartilhada**, e responde só `{ accepted: true }`: este serviço envia o token por e-mail ele mesmo, então `token`, `email` e `expiresAt` saem da resposta e o console da plataforma não participa mais (essa rota não devolve mais `403 admin_console_only`). Precisa de `MAIL_*`; sem ele a rota responde `503 misconfigured`.
- **Sem migração.**

### Solana e Monad; BlindPay e DeFindex viram plugins nativos

- **A migração `20260930120000_multichain`** adiciona `chain` (padrão `stellar`) a
  `payment_intent`, `alias_address`, `alias_challenge`, `wallet_account` e
  `wallet_backup`, além de `assetDecimals`, `chainReference` e `chainCursor` a
  `payment_intent`, e amplia o índice único de endereços de alias para
  `(aliasId, chain, network, address)`. Toda linha existente continua Stellar; nada
  é reescrito.
- **BlindPay (KYC, onramp, offramp) e DeFindex só são servidos quando
  `PLUGINS_ENABLED` lista `blindpay` / `defindex`.** Um deploy que tinha as chaves
  configuradas e não adiciona os slugs perde `/v1/kyc`, `/v1/onramp`,
  `/v1/offramp`, `/v1/blindpay/webhooks`, `/v1/defindex` e as rotas da BlindPay em
  `/v1/admin` (404), e o boot registra um aviso com o slug. Configure por exemplo
  `PLUGINS_ENABLED=blindpay,defindex` antes do deploy. Fora isso, rotas, scopes,
  tabelas e respostas não mudam.
- **As variáveis da BlindPay são verificadas quando o plugin inicia**, não pela
  validação do ambiente: uma instância configurada pela metade continua impedindo o
  boot, mas só onde `blindpay` está ligado.
- **`GET /v1/admin/summary` traz `fiat` só com `blindpay` ligado**, e
  `GET /v1/admin/consumers` conta `blindpayReceivers`, `payins` e `payouts` só então.
  O `volume` do resumo rotula uma linha Solana ou Monad como `<chain>:<asset>`.
- **Campos novos nas respostas** (aditivos): `chain` e `chainReference` nas
  intenções de pagamento; `chain` nos endereços de alias, nas resoluções e nas linhas
  de by-address; `chain` e `address` nos backups da wallet, ao lado de
  `stellarAddress`; `chain` nas linhas `volume`, `recent` e de saldos do painel, que
  agora são agrupadas por chain — SOL e MON não se somam mais ao XLM.
- **`txHash` aceita o formato de qualquer chain** em `validate` e `PATCH`,
  verificado contra a chain da intenção (senão, `400 validation_failed`). Só o hex é
  passado para minúsculas; uma assinatura Solana é gravada como chega.
- **A resolução de alias sem `?chain=` devolve só endereços Stellar.**
- **Variáveis novas**, todas opcionais (RPCs públicos por padrão):
  `SOLANA_RPC_URL_MAINNET`, `SOLANA_RPC_URL_DEVNET`, `SOLANA_RPC_TIMEOUT_MS`,
  `MONAD_RPC_URL_MAINNET`, `MONAD_RPC_URL_TESTNET`, `MONAD_RPC_TIMEOUT_MS`,
  `MONAD_LOG_BLOCK_RANGE`. O observador agora também consulta Solana e Monad para as
  intenções pendentes nessas chains.
- **`/wallet/console/provision` da plataforma de desenvolvimento** agora recebe
  `chain` e `address`, e `stellarAddress: null` num login Solana ou Monad; ela
  precisa aceitar isso antes que as wallets ofereçam essas chains.
- **Os endereços de depósito da Monad** só são ativados com
  `MONAD_RELAYER_PRIVATE_KEY`; a migração também cria `evm_deposit_address`, e as
  intenções ganham `networkFee`. Sem a chave, as intenções na Monad se comportam
  como antes (pagando diretamente ao comerciante).
- **Nenhuma mudança no APISIX.**

### Plugins: um novo módulo, duas novas tabelas e dois novos escopos

`/v1/plugins` é novo; nenhuma rota ou resposta existente mudou. Na implantação:

- **A migração `20260929120000_plugins`** cria `plugin_installation` e
  `plugin_record`. Nenhuma tabela do core muda.
- **Os escopos `plugins:read` e `plugins:write` são novos.** Keys existentes não os
  recebem e ganham `insufficient_scope`; conceda-os pela plataforma de
  desenvolvedores.
- **Nada roda até que `PLUGINS_ENABLED` liste um plugin**, e então só para os tenants
  que o instalaram. `plugins/example` vem pré-instalado e desativado.
- **`typescript` agora é dependência de runtime**: o `index.ts` dos plugins é
  transpilado na inicialização. Não o remova das instalações de produção.
- **Defina `PLUGINS_SECRET`** antes de habilitar um plugin com configurações secretas —
  caso contrário a inicialização recusa. `PLUGINS_TRUSTED_KEYS` adiciona assinantes
  além dos do suporte.
- **Implante a pasta `plugins/` junto com o build.** Ela é lida do diretório de
  trabalho na inicialização, ao lado de `dist/`; uma implantação que copia só `dist/`
  e `node_modules/` não serve nenhum plugin, e um habilitado interrompe a
  inicialização.
- **O Node deve rodar com `--no-node-snapshot` quando um plugin está habilitado** — o
  sandbox (`isolated-vm`, um módulo nativo) exige isso, e sem ele a inicialização
  recusa. Todos os scripts npm o passam (`start`, `start:prod`, `test`, …); um processo
  iniciado de outra forma precisa dele no comando ou em `NODE_OPTIONS`.
- **Nenhuma mudança no APISIX:** a rota coringa já encaminha `/v1/plugins`.
- **Novos códigos de erro:** `plugin_not_installed`, `plugin_consent_mismatch`,
  `plugin_rejected`, `plugin_quota_exceeded`, `plugin_failed`.

### O Pollar foi removido

Tudo o que havia sob `/v1/pollar` foi removido — o bridge OAuth (`/v1/pollar/oauth/*`), o
provisionamento de wallets e trustlines (`/v1/pollar/wallets/*`) e `/v1/pollar/users` — junto
com os códigos de erro `pollar_identity_required`, `pollar_identity_mismatch` e
`elevated_key_required`, e todas as variáveis `POLLAR_*`. Essas rotas agora respondem `404`.

- **A migração `20260927120000_remove_pollar`** remove `pollar_oauth_session` e
  `pollar_user_wallet`. Não pode ser desfeita: se precisar desse histórico, faça backup das
  duas tabelas antes.
- **Apague as rotas do APISIX para `/v1/pollar/*`**, em especial a do callback sem
  key-auth, e remova as variáveis `POLLAR_*` — são ignoradas.
- **As keys ainda podem ter scopes `pollar:*`.** Nada mais os verifica.
- **Os ids de advisory lock `881_005` e `881_007` ficam aposentados** e não são reutilizados.
- **Wallets:** a Cosmos Wallet remove qualquer wallet Pollar do dispositivo na próxima vez
  que inicia. Os fundos continuam na Pollar, no mesmo endereço.

### Correções da revisão de segurança

A maioria destas mudanças não altera nada para quem chama de forma correta; confira
a coluna "Quem percebe" antes do deploy.

| Mudança | Quem percebe | Por quê |
| ------- | ------------ | ------- |
| `POST /v1/aliases/:name/recovery` é **exclusiva do console da plataforma**: uma API key recebe `403 admin_console_only`, e a rota saiu do contrato publicado | Quem iniciava recuperações com uma API key | A resposta traz o token de recuperação, que prova o controle da caixa de e-mail do dono |
| Concluir uma recuperação em um alias `SUSPENDED` resulta em `404` | Ninguém legítimo | Um token emitido antes de uma suspensão podia contornar o bloqueio do operador |
| Rotas `@Public()` (webhook do BlindPay, health) ignoram `X-Consumer-Username` | Dashboards: essas requisições agora aparecem no log como anônimas | Essas rotas não têm key-auth, então o header vinha do cliente |
| Recusas do `AdminGuard` e do `ConsoleOnlyGuard` são registradas em nível `warn` | Operadores | Os guards rodam antes do log de acesso, então as requisições recusadas não deixavam rastro |
| As duas rotas `POST …/trustlines` compartilham um orçamento de `429` de 20 chamadas a cada 10 minutos | Scripts que adicionam trustlines em massa | Cada trustline trava 0.5 XLM da carteira de financiamento do operador |
| `GET /v1/offramp/payouts/:id` não retorna mais `raw`, `consumerId`, `receiverId`, `quoteId`, `bankAccountId` nem `updatedAt`; a resposta de criação de conta virtual não retorna mais `raw`, `receiverId`, `consumerId` nem `updatedAt` | Quem lê esses campos | `raw` é o objeto armazenado do BlindPay, com dados bancários e do beneficiário |
| `POST /v1/kyc/upload` retorna `400` para mais de 4 campos de texto, um campo acima de 1 KiB, um segundo arquivo ou bytes de arquivo que não correspondem ao tipo declarado | Ninguém que envie um upload bem formado | Os campos não tinham limite e a verificação de tipo confiava no `Content-Type` do cliente |
| `POST /v1/payment-intents/tx` e `/pay`: o mesmo memo com qualquer termo diferente resulta em `409 idempotency_conflict`. Uma repetição idêntica continua retornando o intent armazenado (`2` e `2.0` são o mesmo valor) | Quem reutiliza um memo para pagamentos diferentes | Sob a chave pública compartilhada, um memo que outra pessoa criou primeiro retornava o intent dela |
| `POST /v1/payment-intents/:id/validate` marca `FAILED` somente para uma tx com falha que seja o próprio pagamento deste intent; qualquer outra tx com falha resulta em `valid: false` com o status inalterado. Uma tx fechada mais de 60 s antes de o intent ser criado é recusada ("Transaction predates this payment intent") — no validate, no `PATCH {status: SUCCEEDED}` e no observer | Ninguém legítimo | Qualquer transação com falha podia fazer um intent falhar, e um pagamento antigo com os mesmos termos podia liquidar um intent novo |
| `PATCH /v1/payment-intents/:id` alterando o `txHash` de um intent em estado terminal resulta em `400 invalid_state_transition`; uma mudança de status concorrente com a escrita resulta em `409 operation_in_flight` | Ninguém legítimo | Isso podia reescrever a evidência de liquidação de um intent `SUCCEEDED` |
| O observer de payment intents reconcilia no máximo 10 intents por consumer por ciclo e nunca varre linhas expiradas | Operadores que acompanham a vazão do observer | Um único consumer podia atrasar a liquidação de todos os outros tenants |
| `POST /v1/swaps`, `/v1/liquidity-pools/deposit` e `/withdraw`: um `Idempotency-Key` reutilizado com uma requisição diferente — outro memo ou slippage, a outra rede, ou uma chave de depósito reutilizada para um saque — resulta em `409 idempotency_conflict`. Uma repetição com ativo, slippage ou memo inválido agora recebe o `400` normal | Clientes que reutilizam uma chave para operações diferentes | Sob a chave pública compartilhada, alguém podia criar de antemão um envelope sob uma chave adivinhável e fazê-lo ser retornado na retentativa de outro usuário |
| `POST /v1/liquidity-pools/withdraw` não responde mais `409 operation_in_flight` para um saque em andamento cujo número de sequência a conta ainda não usou (um envelope não assinado ou abandonado) | Usuários de carteira que ficavam bloqueados | Um envelope montado para a conta de outra pessoa podia bloquear indefinidamente os saques daquela posição |
| O observer de liquidação processa no máximo 10 linhas por consumer, por tabela, por ciclo, e `GET /v1/liquidity-pools/positions` lê o Horizon por meio de uma única listagem paginada em vez de uma requisição por pool | Operadores | Um único consumer podia atrasar a liquidação de todos os outros, e muitas participações em pools significavam chamadas sem limite ao Horizon |
| `GET /v1/onramp/payins/:id` não retorna mais `receiverId` nem `updatedAt` — o mesmo formato que `GET /v1/onramp/payins` retorna | Quem lê esses dois campos na leitura de um único payin | O mesmo payin podia chegar em dois formatos |
| `POST /v1/kyc/upload` com um arquivo acima de 10 MiB é `413` com `code: "payload_too_large"`; antes era `internal_error` | Integradores que decidem pelo `code` | É um limite do lado do cliente, não um erro do servidor |
| `POST /v1/liquidity-pools/deposit`, `/withdraw`, `GET /v1/liquidity-pools/operations`, `/operations/:id`, `POST /v1/liquidity-pools/operations/:id/submit` e os webhooks `LIQUIDITY_*` agora trazem `memo` (o MEMO_ID de quem chama, ou `null`). Operações criadas antes da migration `20260915120000_liquidity_pool_operation_memo` retornam `null` mesmo quando o envelope carrega um | Ninguém, a menos que um cliente rejeite campos desconhecidos | O memo só ficava armazenado dentro do XDR |
| O contrato publicado de `GET /v1/swaps` e `GET /v1/liquidity-pools/operations` não declara mais `qr` nem `commissionMemo` nos itens da lista. As respostas não mudam — esses dois campos nunca foram enviados ali; obtenha-os lendo o item individual | Clientes gerados a partir do spec OpenAPI | O contrato declarava os itens da lista com o formato do item individual |
| O serviço recusa iniciar quando `APISIX_GATEWAY_SECRET` é um placeholder — o valor que o `.env.example` costumava trazer, ou qualquer coisa contendo `replace-with`, `change-me`, `your-secret` ou `placeholder` — e o `.env.example` agora o deixa vazio | Deploys ainda rodando o valor copiado do `.env.example` | Esse valor é público e longo o suficiente para passar do piso de 32 caracteres, então qualquer um que alcançasse o serviço podia nomear qualquer consumer e chegar a `/v1/admin` |
| O serviço recusa iniciar quando `BLINDPAY_WEBHOOK_SECRET` está definido mas a sua chave (o base64 depois de `whsec_`) é malformada ou decodifica para menos de 24 bytes, e `POST /v1/blindpay/webhooks` rejeita toda entrega enquanto a chave configurada estiver inutilizável | Deploys com um segredo truncado ou digitado errado, cujos webhooks do BlindPay já estavam falhando | O Node decodifica base64 inválido para uma chave HMAC curta ou vazia sem erro, e uma entrega assinada com uma chave vazia pode ser forjada por qualquer um |
| `GET /v1/health/readiness` responde uma verificação com falha com o envelope de erro padrão (`error: "Service Unavailable"`); antes colocava o relatório de saúde, incluindo a mensagem de erro do banco, em `error` | Probes que leem o relatório do corpo em vez do status code | A rota é `@Public()`, e a mensagem do Prisma nomeia o host e o usuário do banco |
| `POST /v1/onramp/receivers/:id/virtual-accounts` é `403 account_disabled` quando o receiver, ou o receiver dono de `blockchain_wallet_id`, está desabilitado | Ninguém legítimo | Era a única operação fiat que o kill switch não cobria: uma conta desabilitada ainda podia abrir um novo trilho de depósito |
| `POST /v1/swaps/:id/submit` e `POST /v1/liquidity-pools/operations/:id/submit` verificam o envelope antes de qualquer outra coisa: um corpo que não analisa, que não é o envelope da linha, ou que não traz assinaturas é `400 validation_failed` seja qual for o status da linha. Um `signedXdr` arbitrário não retorna mais uma linha `SUCCEEDED`, e uma linha `EXPIRED` responde a um corpo incompatível com `validation_failed` em vez de `invalid_state_transition` | Clientes que enviavam o `xdr` não assinado e contavam com a rejeição `tx_bad_auth` | Assinaturas não mudam o hash de uma transação, então o envelope não assinado podia ser retransmitido e rejeitado em loop, e sob a chave pública compartilhada só o id da linha bastava para ler uma linha já liquidada |
| As duas rotas de submit recusam um envelope fora do seu prazo (`400 invalid_state_transition`, não transmitido; o observer ainda o liquida se ele chegou à rede) e uma linha `FAILED` já reenviada 3 vezes (`400 invalid_state_transition`: monte uma nova). Uma retentativa após `503 provider_unavailable` não conta | Clientes que reenviam o submit em loop: pare em `invalid_state_transition` | Cada reenvio recusado era uma submissão ao Horizon e um novo evento de webhook terminal, sem limite |
| Um submit recusado é conferido com o ledger antes de ser registrado. Uma transação já on-chain e bem-sucedida (a wallet a transmitiu por conta própria e o reenvio voltou com `tx_bad_seq`) responde `SUCCEEDED` e dispara `*_SUCCEEDED`; uma pela qual o ledger ainda não consegue responder responde `submitted: false` com `status: "SUBMITTED"` e fica em andamento para o observer. O observer também reverifica as linhas `FAILED` criadas nas últimas 24 horas e promove aquela cuja transação foi liquidada, disparando `*_SUCCEEDED` depois do `*_FAILED` anterior | Clientes que leem `submitted: false` como definitivo: verifiquem `status`, e tratem um `*_SUCCEEDED` posterior a um `*_FAILED` do mesmo recurso como uma correção | Um swap ou depósito liquidado podia ficar `FAILED` para sempre, sem webhook de sucesso e, num depósito, sem base de custo |
| As duas rotas de submit permitem 20 chamadas por minuto por consumer e endereço do cliente, em orçamentos separados (`429 rate_limited`) | Carteiras atrás de um mesmo NAT compartilhando a chave pública | As rotas aceitam a chave pública compartilhada, e cada chamada pode transmitir para o Horizon |
| `GET /v1/webhooks`, `GET /v1/webhooks/:id` e `PATCH /v1/webhooks/:id` retornam apenas os campos documentados do endpoint; `POST /v1/webhooks` e `POST /v1/webhooks/:id/rotate-secret` retornam esses mais `secret`. `consumerId`, `previousSecret` e `previousSecretExpiresAt` saíram dos cinco | Quem lê esses campos | `previousSecret` é um segredo de assinatura que um integrador ainda pode aceitar, e uma chave com apenas `webhooks:read` conseguia lê-lo |
| Um token de recuperação que não corresponde a nenhuma recuperação ativa do alias deixa de contar contra ela. Um token ativo consome uma tentativa em toda apresentação, inclusive uma cujo challenge ou assinatura depois falha; após cinco é `400 alias_recovery_invalid` | Ninguém legítimo | Nomes de alias são públicos, então cinco tokens de lixo vindos de qualquer chave queimavam toda recuperação que o console iniciava |
| `POST /v1/aliases/:name/recovery/complete` (10 a cada 10 min), `POST /v1/aliases/challenges` (30), `POST /v1/webhooks/:id/ping` (20) e `POST /v1/webhooks/:id/deliveries/:deliveryId/redeliver` (30) são `429 rate_limited` acima do orçamento, por consumer e endereço do cliente | Scripts que fazem loop nessas rotas | Cada chamada grava uma linha, tenta um token de recuperação, ou envia requisições para uma URL que quem chama escolheu |
| `PATCH /v1/payment-intents/:id` exige que `txHash` seja um hash de transação Stellar em hex de 64 caracteres (qualquer outra coisa é `400`) e o armazena em minúsculas; `POST /v1/payment-intents/:id/validate` converte o seu próprio para minúsculas. Um hash é único entre os intents de um consumer, em vez de em todos os tenants, e um hash já presente em outro dos seus intents é `409 idempotency_conflict` (era `500`) | Chamadores enviando hashes placeholder ou truncados | Qualquer tenant podia estacionar o hash de transação de outro tenant em um intent próprio; a liquidação do outro tenant então caía no índice global, respondia `500`, e o intent pago expirava sem `PAYMENT_INTENT_SUCCEEDED` |
| Um intent `EXPIRED` passa a `SUCCEEDED` quando o seu pagamento é verificado on-chain: pelo observer, que agora verifica a chain antes de expirar, ou por `POST /v1/payment-intents/:id/validate` e `PATCH {status: SUCCEEDED}`, que passam a responder `200` em vez de `400 invalid_state_transition`. `PAYMENT_INTENT_SUCCEEDED` pode seguir a atualização que `EXPIRED` disparou | Consumidores de webhook que tratam `EXPIRED` como final | A expiração nunca olhava para a chain, e o verificador lia apenas os 50 pagamentos mais recentes ao destino, então um pagamento atrasado ou enterrado deixava um intent pago `EXPIRED` para sempre |
| As respostas de swaps, operações de liquidity pool, payment intents e customers retornam apenas os campos documentados, mais `expiresAt` em swaps e payment intents, agora documentado. `consumerId` e a contabilidade de liquidação (`settlementEpoch`, `lastCheckedAt`, `notFoundStreak`, `sharesReceived`, `settledAmountA`/`B`, `horizonCursor`) não são mais enviados | Quem lia esses campos | São internos, e várias dessas rotas são alcançáveis com a key pública compartilhada |
| `PATCH /v1/kyc/receivers/:id` em um receiver que já existe no BlindPay é `403 kyc_review_required` para qualquer campo exceto `external_id` e `image_url`, a menos que a key seja elevada (`X-Consumer-Role: admin`) | Integradores corrigindo a identidade de um receiver ativo com uma key de tenant: passe pelo revisor | O `PUT` enviava dados de identidade nunca revisados direto a um provedor regulado, enquanto a mesma edição antes de habilitar volta para revisão |
| As rotas do BlindPay usam a instância do ambiente da key: keys `prod` a das variáveis `BLINDPAY_*` sem sufixo, keys `dev` a de `BLINDPAY_*_DEV`, e uma key `dev` sem instância de desenvolvimento configurada recebe `503 misconfigured`. Receivers, carteiras, contas bancárias, contas virtuais, cotações, payins e payouts só são lidos e executados nessa instância | Quem usa o BlindPay com keys `dev` | Uma key `dev` operava a instância de produção: podia listar e excluir identidades KYC reais e criar payouts reais |
| Um login na testnet não provisiona mais uma carteira de mainnet para o usuário: `network_wallets` num resgate na testnet lista só a carteira da testnet. Um login na mainnet continua provisionando a testnet | Quem lê uma entrada de mainnet de um login na testnet | Uma key `dev` que qualquer um pode gerar gastava XLM real do operador numa reserva de mainnet a cada login |
| `POST /v1/kyc/receivers/:id/approve` aceita `expected_version` (o `dossierVersion` que você leu) e responde `409 kyc_state_invalid` quando os dados de KYC mudaram desde então. `POST /v1/kyc/receivers/:id/enable` recusa um dossiê que não é o aprovado, e as leituras de receiver trazem `dossierVersion` e `reviewedVersion` | Os revisores, quando começarem a enviar `expected_version`; mais ninguém — o campo é opcional | Uma revisão é uma pessoa lendo os dados e então aprovando, e uma edição no meio deixa o status em `pending_review`, então a aprovação recaía sobre um dossiê que ninguém tinha visto e o `enable` o enviava a um provedor regulado |
| `POST /v1/kyc/upload`, `/v1/kyc/terms-of-service`, as escritas de onramp e offramp, `POST /v1/payment-intents/tx` e `/pay`, `POST /v1/swaps/quote` e `/v1/swaps`, e `POST /v1/liquidity-pools/deposit` e `/withdraw` agora respondem `429 rate_limited` acima do orçamento, por consumer e endereço do cliente. Toda rota apoiada no BlindPay conta também contra um teto por consumer de 60 requisições ao provedor por minuto | Scripts que rodam essas rotas em loop; um importador em lote acima do teto deve ter a própria chave | Não tinham limite nenhum: cada uma deixa algo no provedor que erro nenhum devolve, ou gasta o orçamento por IP do Horizon que todas as rotas daqui compartilham. Só os submits eram limitados |
| `POST /v1/swaps` não responde mais `409 operation_in_flight` para um swap `PENDING` cujo sequence number a conta ainda não usou (um envelope não assinado ou abandonado). Só vale com `STELLAR_SWAP_SINGLE_INFLIGHT=true` | Usuários de carteira que ficavam bloqueados | Qualquer um pode indicar qualquer `source`, então um swap de poeira congelava a conta de um terceiro uma janela de expiração após a outra — o gêmeo da correção de liquidity pools acima |
| Um destino de webhook recusado pelo host — não resolve, privado, link-local, metadata — é um único `400` com uma única mensagem; o motivo fica no log do serviço. Uma URL malformada, um esquema que não é https, credenciais ou a falta de host continuam dizendo o que está errado | Integradores que liam o motivo na resposta | Cadastrar um endpoint resolve um nome que este serviço alcança, então uma resposta por motivo permitia mapear a rede interna uma URL por vez |
| Uma `redirect_url` é recusada quando traz fragmento, barra invertida, espaços ou caractere de controle; https sem credenciais embutidas já era obrigatório | Ninguém que envie uma URL comum | `https://app.acme.com\@evil.test` nomeia um host diferente dependendo de quem a analisa, e o valor ainda é lido pelo BlindPay e por um navegador |
| `POST /v1/wallet/auth/oauth/claim`: um login com Authentik cujo email o provedor não confirmou (`email_verified` diferente de `true`) conclui o callback e responde `verify_email` com um código enviado para essa caixa, com ou sem conta, em vez de falhar com `email_unverified`. Nenhum ID token é liberado nesse caso, então ele não pode iniciar uma recuperação SEP-30, e compartilha o intervalo por endereço de `POST /v1/wallet/auth/email/start` (`400 wallet_login_code_cooldown`). Rode antes a migração `20260926120000_wallet_auth_unverified_email` | Wallets: tratar `verify_email` também em uma conta nova | A pessoa ficava numa página sem saída; o código prova o endereço que o provedor não confirmou |
| `POST /v1/wallet/auth/finish` e `POST /v1/wallet/recovery/setup` leem o token de sessão de `X-Wallet-Session: {sessionToken}`. `Authorization: Bearer` continua sendo lido, mas só chega ao serviço numa chamada direta | Wallets: enviar `X-Wallet-Session` junto com a API key | O gateway remove `Authorization` (e `apikey`) antes do proxy, então via APISIX o token nunca chegava e as duas rotas respondiam `401 wallet_session_invalid` |
| Um login do wallet com Authentik pede `max_age=300` em vez de `prompt=login`, e o `auth_time` do ID token precisa estar dentro desses 5 minutos (senão o callback falha com `profile_invalid`). Com Google / GitHub como fontes do Authentik, configure `default-source-authentication` como *Authentication: No requirement* | Operadores com Authentik e fontes sociais | Com `prompt=login`, o Authentik pedia dois logins a um navegador sem sessão, e o segundo login por uma fonte era recusado com "Flow does not apply to current user" |
| `POST /v1/wallet/auth/finish` e `PUT /v1/wallet/backup` também aceitam uma caixa de backup `v: 3`: a semente sob uma chave de dados aleatória, e essa chave selada uma vez por porta em `slots` (`kind: "password"` ou `kind: "passkey"`, no máximo 8). Toda porta de palavra-passe tem o mesmo mínimo de PBKDF2 de uma caixa `v: 2`; uma porta de passkey não tem custo, porque a sua chave é a saída PRF do WebAuthn do autenticador. As caixas `v: 2` não mudam | Wallets: um backup só com passkey é válido, e uma wallet que escreveu um precisa deste servidor | Permite recuperar com uma passkey em vez de digitar a palavra-passe original, sem que este serviço tenha alguma vez uma chave que abra a caixa |
| `POST /v1/wallet/auth/oauth/authorize` aceita um `returnTo` opcional. Quando ele está em `WALLET_AUTH_RETURN_URLS`, `GET /v1/wallet/auth/oauth/callback/{provider}` responde `302` para ele com `?state=…` (mais `&error=<reason>` em caso de falha) em vez de renderizar a página; um que não está na lista é `400 wallet_return_url_not_allowed`. Só o `state` viaja — o handshake continua sendo resgatado com o verificador PKCE. Rode antes a migração `20260927180000_wallet_auth_return_to` | Wallets nativas (desktop e mobile): enviar `returnTo` e registrar essa URL no sistema operacional | Uma sessão de autenticação da plataforma (`ASWebAuthenticationSession`, uma Custom Tab, um deep link ou listener loopback de desktop) só fecha quando o navegador chega a uma URL do próprio app, então a pessoa ficava na página e tinha que fechá-la à mão |
| `GET /v1/wallet/auth/providers` também retorna `mfaSettingsUrl`: a página da conta do Authentik onde a pessoa adiciona ou remove um segundo fator (chave de segurança ou passkey, app autenticador, códigos de recuperação), passando pelo login do Authentik quando não há sessão; `null` sem Authentik. O segundo fator é opcional no login da wallet: `deploy/authentik/wallet-sign-in.yaml` volta a etapa de MFA para *skip*, pede o fator depois da senha a quem tem um, deixa entrar com passkey pela tela do usuário e, a quem não tem nenhum, oferece uma escolha depois da senha (agora não, uma chave de segurança, um app autenticador). Também adiciona Google / GitHub à página de cadastro, acima do formulário. O login e o cadastro com senha não mudam | Operadores com Authentik: importar o blueprint. Wallets: oferecer a URL como uma configuração | O segundo fator era obrigatório para todos ou inalcançável: os usuários da wallet nunca abrem as configurações do Authentik, os flows de configuração recusam um navegador sem sessão do Authentik, e o botão passwordless da etapa de identificação apontava para o mesmo flow, então só recarregava a página |
| `/v1/admin` exige que `X-Cosmos-Internal` traga um MAC recente assinado com `APISIX_GATEWAY_SECRET` (`v1.<unix seconds>.<hex>`, dentro de cinco minutos); um `1` puro é `403 admin_console_only`, e só um marcador verificado isenta quem chama dos limites de taxa por consumidor ou marca suas linhas no log de requisições | Scripts de operações que chamam `/v1/admin` diretamente, e uma plataforma de desenvolvedores implantada sem esta mudança | Qualquer valor exceto `0`, `false`, `no` ou `off` valia, então uma única rota do APISIX que esquecesse de remover o header dava a toda API key a superfície de admin cross-tenant, a isenção de limites de taxa e um jeito de esconder suas chamadas do log de requisições do tenant |

Notas de deploy que vêm junto:

- **A migration `20260910120000_aliases`** cria `alias`, `alias_address`,
  `alias_challenge` e `alias_recovery`. Rode `migrate deploy` antes de o novo build
  receber tráfego.
- **Um novo id de advisory lock, `881_008` (`AliasChallengeSweeper`).** Nada a
  configurar.
- **Defina `NODE_ENV=production` em produção.** O `.env.example` vem com
  `development`, e duas proteções dependem disso: uma requisição sem
  `X-Plan-Swap-Fee-Bps` é um `503` apenas em produção (em qualquer outro ambiente os
  swaps recorrem silenciosamente a `STELLAR_SWAP_FEE_BPS`), e `/docs` — fora de todo
  guard — fica desligado por padrão apenas em produção.
- **As linhas de log do observer de liquidação mudaram** para
  `Settlement observer started (every Nms)`,
  `Settlement observer (OBSERVER_ENABLED=false) disabled` e
  `SettlementObserverService cycle failed` no nível `error`. Atualize os alertas que
  procuram o texto antigo. `OBSERVER_ENABLED`, `OBSERVER_INTERVAL_MS` e o advisory
  lock não mudam.
- **A migration `20260915120000_liquidity_pool_operation_memo`** adiciona a coluna
  anulável `liquidity_pool_operation.memo`: não reescreve a tabela, apenas um lock
  exclusivo breve. Não há backfill — o memo das linhas antigas está em XDR base64,
  que o SQL não consegue decodificar, e o serviço recorre ao envelope para elas.
- **Duas variáveis agora são verificadas no boot.** Um `APISIX_GATEWAY_SECRET`
  placeholder, ou um `BLINDPAY_WEBHOOK_SECRET` cuja chave não decodifica para pelo
  menos 24 bytes, impede o serviço de iniciar com um erro que nomeia a variável.
  Troque um gateway secret placeholder na rota do APISIX e aqui, na mesma mudança
  (`openssl rand -hex 32`); uma incompatibilidade faz toda requisição falhar como
  se não viesse do gateway.
- **A migration `20260915150000_payment_intent_tx_hash_per_consumer`** substitui o
  índice único em `payment_intent."txHash"` por um em `("consumerId", "txHash")`.
  Não é `CONCURRENTLY`: `payment_intent` fica com lock de escrita enquanto o índice
  é construído. Não há backfill.
- **Valores armazenados em `webhook_endpoint.previousSecret` não são mais
  retornados, mas nada os limpa.** Se uma rotação de um release anterior deixou um
  para trás e você quiser removê-lo do banco, zere as duas colunas você mesmo.
- **A migration `20260915160000_blindpay_environment`** adiciona `environment`
  (padrão `'prod'`) às sete tabelas espelho do BlindPay — uma mudança só de catálogo,
  sem reescrever tabelas —, então as linhas existentes ficam marcadas como produção.
  **Se as suas variáveis `BLINDPAY_*` sem sufixo apontavam para uma instância de
  desenvolvimento do BlindPay**, mova-as para as variáveis `_DEV` e reetiquete as
  linhas (`UPDATE … SET environment = 'dev'` em `blindpay_receiver`,
  `blindpay_blockchain_wallet`, `blindpay_bank_account`, `blindpay_virtual_account`,
  `payin`, `payout` e `blindpay_quote`), ou as keys `prod` continuarão lendo-as.
- **Configure a instância de desenvolvimento do BlindPay** (`BLINDPAY_API_KEY_DEV`,
  `BLINDPAY_INSTANCE_ID_DEV`, `BLINDPAY_WEBHOOK_SECRET_DEV`) se keys `dev` usam o
  BlindPay, e aponte o webhook do dashboard dela para a mesma URL `/v1/blindpay/webhooks`.
- **A migration `20260915200000_receiver_dossier_version`** adiciona `dossierVersion`
  (padrão `1`) e `reviewedVersion` a `blindpay_receiver` — só catálogo, sem reescrita
  da tabela — e preenche `reviewedVersion` em todo receiver que já passou pelo portão
  de revisão, para que o `enable` deles continue funcionando. Receivers ainda em
  `inactive` ou `pending_review` ficam com `NULL`, que é a verdade sobre eles.
- **Novos `429` em rotas que nunca retornaram um.** Os orçamentos da tabela acima valem
  a partir desta versão; um cliente que roda em loop uploads de KYC, cotações, payins,
  payouts, montagem de intents, cotações de swap ou montagens de pool precisa respeitar
  o `Retry-After`. `RATE_LIMIT_ENABLED=false` desliga o limitador durante um
  incidente.

### O contrato OpenAPI lista apenas o que cada rota retorna

Nada mudou na resposta real; mudou o contrato publicado. Regenere qualquer client
gerado a partir de `openapi/openapi.json`:

- Cada operação lista apenas as falhas que pode retornar. `409` aparece só onde a
  rota documenta um conflito próprio, `429` só em rotas com rate limit,
  `502`/`503`/`504` só onde a rota chama um provedor, e os probes de saúde não listam
  `401`/`403`. Falhas compartilhadas são `$ref` para `components.responses`.
- Todo exemplo de falha é real para o seu status. Antes a spec mostrava um único
  `409 idempotency_conflict` sob todos os status de todas as rotas.
- `X-Gateway-Secret` e `X-Consumer-Username` formam um único requisito de segurança
  (os dois headers), com `Authorization: Bearer` publicado como alternativa para
  chamadas pelo gateway. Antes eram duas alternativas, o que dizia às ferramentas que
  qualquer um dos headers bastava.
- O `503` de `GET /v1/health/readiness` é documentado como o envelope de erro. Antes
  era documentado como o relatório do Terminus, que o filtro de exceções nunca
  retorna.

### NestJS 12, TypeScript 6 e Node 24.9 como versão mínima

O serviço agora roda sobre NestJS 12 e TypeScript 6 e **exige Node 24.9 ou
superior** (`engines`; a CI fixa `node-version: 24`). Atualize os ambientes de
deploy de acordo.

O NestJS 12 é publicado como ESM, e o Jest só consegue carregá-lo no Node >= 24.9
com `--experimental-vm-modules`, por isso os scripts de teste rodam o Jest
diretamente pelo Node:

```
"test": "node --experimental-vm-modules node_modules/jest/bin/jest.js"
```

O contrato OpenAPI publicado ganhou schemas de health mais ricos vindos do
`@nestjs/terminus@12` (enums de status e `responseTime`). Nenhuma rota ou schema de
negócio mudou.

### Uma API key pública compartilhada, e o guard que a restringe

`PublicKeyGuard` (global, depois do `PermissionsGuard`) e o decorator
`@AllowPublicKey()` são novos. As chaves existentes não são afetadas. No deploy:

- **Defina `APISIX_PUBLIC_CONSUMER`** com o username que a plataforma de
  desenvolvedores provisiona para a chave pública, em todo deploy que publique uma.
  Sem ela, o guard depende apenas do `X-Consumer-Role` encaminhado.
- **Crie a chave pública com `role: public`** e apenas com os escopos de que as rotas
  da allowlist precisam. Escopos extras como `kyc:*` não abririam essas rotas, mas
  uma chave que todo mundo tem não deveria carregá-los.

Veja "A API key pública compartilhada" acima.

### O registro de ativos: `GET /v1/assets`

Uma lista curada dos pares (code, issuer) que esta plataforma suporta, por rede, com
a organização emissora. Não exige escopo, já que não guarda dados de tenants, mas
exige um consumer autenticado (a chave pública compartilhada serve).

`npm run assets:verify` confere cada linha contra o Horizon ao vivo: que o par existe
na sua rede, que `contract` corresponde ao `contract_id` do Horizon e que as flags do
emissor batem com a chain. Rode-o ao editar o registro; ele precisa de acesso à
internet, por isso não faz parte dos testes unitários.

### Atividade do cliente: um novo módulo, uma nova tabela e dois novos escopos

`POST /v1/activity/events` aceita telemetria da carteira e do dashboard de
desenvolvedores; `GET /v1/activity/events` e `GET /v1/activity/summary` a leem de
volta. Nenhuma resposta existente mudou. No deploy:

- **A migration `20260906140000_activity_event`** cria `activity_event`
  (append-only, restrita por `consumerId`, única em `(consumerId, eventId)`).
- **Os escopos `activity:write` e `activity:read` são novos.** As chaves existentes
  não os ganham automaticamente e recebem `insufficient_scope`. A plataforma de
  desenvolvedores concede ambos às chaves provisionadas pela carteira e os reaplica na
  rotação; adicione-os às chaves criadas manualmente.
- **`ACTIVITY_RETENTION_DAYS`** (padrão 30) entra no job de retenção. Essas linhas
  guardam dados pessoais, como o log de acesso.

### `429` agora informa `rate_limited`

Um `429` costumava informar `code: "provider_unavailable"`. Agora ele informa
`code: "rate_limited"` (`ApiErrorCode.RateLimited`, parte do enum publicado). Use-o
como critério se você faz retry em caso de throttling.

### Um BlindPay não configurado agora informa `misconfigured`

Quando o BlindPay não está configurado, duas respostas mudaram:

| Requisição | Antes | Agora |
| ---------- | ----- | ----- |
| Uma rota que chama o BlindPay — sob `/v1/kyc`, `/v1/onramp` ou `/v1/offramp` — enquanto `BLINDPAY_API_KEY` ou `BLINDPAY_INSTANCE_ID` não estão definidos | `503` `provider_unavailable` | `503` `misconfigured` |
| `POST /v1/blindpay/webhooks` enquanto `BLINDPAY_WEBHOOK_SECRET` não está definido | `400` `validation_failed` | `503` `misconfigured` |

As duas são erros de configuração do deploy que um retry não resolve. O Svix faz
retry em qualquer resposta que não seja 2xx, então a entrega de webhooks não muda.

### Formatos de resposta que mudaram

Três formatos de resposta publicados mudaram sob `/v1` (não existe `/v2`), então
avise os integradores antes do deploy.

| Endpoint | Antes | Agora | Por quê |
| -------- | ----- | ----- | ------- |
| `GET /v1/webhooks` | array puro, cortado silenciosamente em 100 | `{ data, total, take, skip }` | Os resultados eram cortados em 100, sem `total` para paginar |
| `GET /v1/products` | array puro, a tabela inteira | `{ data, total, take, skip }` | Leitura sem limite |
| `GET /v1/webhooks/:id/deliveries` e a resposta de reentrega | incluíam `payload` | `payload` removido | Um corpo `RECEIVER_UPDATED` é um dossiê de KYC completo, e essas rotas são protegidas por `webhooks:read`, não por `kyc:read` |

Quem itera sobre a resposta ou lê `delivery.payload` vai quebrar: leia `res.data` em
vez disso, e busque os detalhes de KYC nos endpoints de KYC com uma chave que tenha
`kyc:read`.

Os **corpos de webhook** `RECEIVER_UPDATED` / `PAYIN_*` / `PAYOUT_*` também foram
reduzidos a identidade e estado — veja a seção Webhooks.

### A migration de audit-hardening

Ela é distribuída como dois arquivos que precisam ser aplicados em ordem:

- `20260901120000_audit_hardening` — o trabalho de corretude: uma nova coluna, um
  `DELETE` de deduplicação em `liquidity_pool_operation`, dois índices `UNIQUE`, duas
  tabelas novas. O DELETE e o índice único rodam em uma única transação sob um lock
  `SHARE ROW EXCLUSIVE`, então as escritas nessa tabela ficam bloqueadas por alguns
  milissegundos.
- `20260901120100_audit_hardening_indexes` — nove índices aditivos, criados
  `CONCURRENTLY` para que o deploy **não** bloqueie escritas em `payment_intent`,
  `swap`, `webhook_delivery` ou `request_log`. Não é necessária janela de manutenção.

São arquivos separados porque o PostgreSQL não permite `CREATE INDEX CONCURRENTLY`
dentro de uma transação, e o primeiro arquivo precisa de uma.

Se o segundo arquivo falhar no meio, ele pode deixar um índice **inválido** que
`IF NOT EXISTS` considera presente. Encontre-o, remova-o e rode de novo:

```sql
SELECT c.relname FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid
WHERE NOT i.indisvalid;
```

### `ADMIN_API_CREDENTIALS` foi removida — `/v1/admin` é do console da plataforma

**Apague a variável.** Ela não é mais lida, e as correspondentes
`COSMOS_ADMIN_API_SECRET` / `COSMOS_ADMIN_API_SECRET_READ` na plataforma de
desenvolvedores vão junto.

Era uma segunda verificação de admin por cima da verificação de papel da própria
plataforma de desenvolvedores, e os deploys que a pulavam recebiam
`401 admin_credentials_required` nas leituras cross-tenant feitas pelo console. Agora
`/v1/admin` só aceita uma requisição quando ela vem do console da plataforma, o que é
estabelecido por duas coisas presentes na requisição:

1. `X-Gateway-Secret` corresponde a `APISIX_GATEWAY_SECRET` — verificado pelo
   `ApisixGuard`, como em todas as outras rotas. Só o gateway e o backend do console o
   têm.
2. `X-Cosmos-Internal` é um marcador do console: `v1.<unix seconds>.<hex>`, onde
   o hex é `HMAC-SHA256(APISIX_GATEWAY_SECRET, "cosmos-admin-console:v1:" +
   seconds)` e o timestamp está a até cinco minutos do relógio do servidor. Quem
   chama com uma API key não tem o segredo do gateway, então não consegue gerá-lo nem
   mesmo por uma rota que esqueceu de remover o header
   (`proxy-rewrite.headers.remove`). É essa mesma verificação que isenta o console dos
   limites de taxa por consumidor e marca suas linhas no log de requisições.

Um `X-Cosmos-Internal: 1` puro — o que o console enviava antes — é recusado como
qualquer outra falsificação, então o serviço e a plataforma de desenvolvedores são
implantados juntos. Os dois repositórios fixam o mesmo vetor de teste para o marcador.
O console é o único lugar que decide quem é admin da plataforma, e as linhas de
auditoria nomeiam a conta do console que agiu (`cosmos_<userId>`) e o seu papel na
plataforma, em toda mutação **e** em toda leitura.

O que isso muda para quem chama:

| Antes | Agora |
| ----- | ----- |
| `401` `admin_credentials_required` sem um segredo Bearer | `403` `admin_console_only` para tudo o que não for uma chamada do console |
| `403` `admin_role_required` para uma credencial `read` em uma mutação | não existe mais — o console já decidiu que a conta pode agir |
| `actorId` / `actorRole` em uma linha de auditoria nomeavam a credencial | eles nomeiam a conta do console e o seu papel na plataforma |

Para chamar `/v1/admin` diretamente (de um script de operações, por exemplo), envie
`X-Gateway-Secret`, `X-Consumer-Username` e um `X-Cosmos-Internal` recém-gerado;
adicione `X-Cosmos-Admin-Role: owner` para rotular a linha de auditoria. Mantenha o
serviço fora da internet pública.

```sh
TS=$(date +%s)
MAC=$(printf 'cosmos-admin-console:v1:%s' "$TS" | openssl dgst -sha256 -hmac "$APISIX_GATEWAY_SECRET" -r | cut -d' ' -f1)
curl -H "X-Gateway-Secret: $APISIX_GATEWAY_SECRET" -H "X-Consumer-Username: ops" -H "X-Cosmos-Internal: v1.$TS.$MAC" http://localhost:3000/v1/admin/summary
```

### `APISIX_GATEWAY_SECRET` agora exige 32 caracteres

O serviço se recusa a iniciar com um segredo mais curto. Agora ele também protege
`/v1/admin` (veja acima). Gere um com `openssl rand -hex 32` e atualize o APISIX ao
mesmo tempo.

### Funcionalidades de `v0.1.0`–`v0.1.5` que esta versão substitui

Um deploy que atualiza a partir da `v0.1.5` perde o comportamento abaixo. Todos os
itens são visíveis para os integradores, então planeje a atualização levando-os em
conta.

| Existia na `v0.1.5` | Agora |
| ------------------- | ----- |
| `POST /v1/webhooks/:id/rotate-secret` aceitava `graceSeconds` e mantinha o segredo antigo válido para verificação por `WEBHOOK_SECRET_GRACE_SECONDS` | O segredo é trocado de uma vez; o anterior deixa de verificar imediatamente. Atualize o segredo armazenado no receptor na mesma janela da chamada de rotação. |
| Um worker de retry com lease entregava os webhooks (`maxAttempts` / `nextAttemptAt` / `leaseUntil`, status `RETRYING`) | O sweeper de entregas faz isso, com `WEBHOOK_MAX_ATTEMPTS` de volta a `3` por loop em processo (um teto real de 9 somando as varreduras). `WEBHOOK_MAX_BACKOFF_MS`, `WEBHOOK_WORKER_*`, `WEBHOOK_LEASE_MS`, `WEBHOOK_FANOUT_CONCURRENCY` e `WEBHOOK_PAUSE_AFTER_FAILURES` foram removidas, e nenhuma entrega é gravada como `RETRYING`. |
| `SWAP_EXPIRED` e `LIQUIDITY_EXPIRED` eram emitidos | Nenhum dos dois é emitido. A expiração continua registrada na linha; consulte-a, ou assine os eventos `*_FAILED`. |
| `GET /v1/products` filtrava por `kind`, `active` e `reference`, e `DELETE` aceitava `hard=true` | Nada disso existe. As exclusões são lógicas (`active=false`). |
| `GET /v1/products` e `GET /v1/customers` usavam `take=20` por padrão | Ambos usam `take=100` por padrão (ainda o máximo), então uma chamada sem parâmetros retorna mais linhas do que antes. |
| `analytics.apiLogs` / `analytics.webhookLogs` retornavam `{ data, total }` e respeitavam apenas `take` | Ambos são paginados como qualquer outra lista: `take` + `skip` na entrada, `{ data, total, take, skip, hasMore }` na saída. Os filtros de intervalo de datas da visão geral foram removidos. |
| `/v1/health` informava um indicador de readiness da Stellar junto com o banco de dados | Informa apenas o banco de dados. |
| `STELLAR_HTTP_TIMEOUT_MS`, `STELLAR_MAX_ATTEMPTS`, `STELLAR_RETRY_BASE_MS` limitavam as chamadas ao Horizon | Os limites das chamadas ao Horizon ficam em `stellar/stellar.constants.ts` e não são configuráveis por ambiente. Essas três variáveis não são mais lidas nem validadas. |

**Nada é removido do banco de dados.** As colunas, índices e valores de enum que
essas funcionalidades adicionaram (`webhook_delivery.maxAttempts` / `nextAttemptAt` /
`leaseUntil`, `webhook_endpoint.previousSecret*`, `lastCheckedAt` / `notFoundStreak`
de `swap` e `liquidity_pool_operation`, a tabela `horizon_account_cursor`,
`RETRYING`, `SWAP_EXPIRED`, `LIQUIDITY_EXPIRED`) continuam declarados em
`schema.prisma` e presentes depois de `migrate deploy`; apenas não são mais gravados.
Removê-los exigiria uma migration destrutiva (o PostgreSQL não consegue remover um
valor de enum sem recriar o tipo).

## Variáveis de ambiente

Toda variável lida de `process.env` em `src/` é validada no boot por
`src/config/env.validation.ts` (fail-fast). Copie `.env.example` e ajuste pelo menos
`DATABASE_URL` e `APISIX_GATEWAY_SECRET`.

| Variável | Obrigatória | Padrão | Efeito |
| -------- | ----------- | ------ | ------ |
| `NODE_ENV` | não | `development` | Deve ser `development`, `test` ou `production`. **Defina `production` em produção** — a verificação fail-closed da taxa do plano e a documentação desligada por padrão dependem disso |
| `PORT` | não | `3000` | Porta HTTP de escuta |
| `ENV_FILE` | não | `.env` | O arquivo dotenv que este processo lê (Nest e Prisma). As instâncias locais o compartilham — o que muda por instância está em `dev-instances.json` (`npm run dev:local`); valores já presentes no ambiente continuam prevalecendo |
| `DATABASE_URL` | **sim** | — | Conexão PostgreSQL para o Prisma |
| `APISIX_GATEWAY_SECRET` | **sim** | — | Segredo compartilhado que prova que a requisição veio pelo APISIX. **Mínimo de 32 caracteres**; um placeholder é recusado no boot |
| `APISIX_GATEWAY_SECRET_HEADER` | não | `x-gateway-secret` | Nome do header do segredo do gateway |
| `APISIX_CONSUMER_HEADER` | não | `x-consumer-username` | Username do consumer autenticado |
| `APISIX_CREDENTIAL_HEADER` | não | `x-credential-identifier` | Id da credencial vindo do key-auth |
| `APISIX_ENVIRONMENT_HEADER` | não | `x-consumer-env` | Ambiente da chave (`dev` / `prod`) |
| `APISIX_ROLE_HEADER` | não | `x-consumer-role` | Papel do consumer encaminhado pelo gateway |
| `APISIX_PERMISSIONS_HEADER` | não | `x-consumer-permissions` | Lista de permissões encaminhada pelo gateway |
| `APISIX_ORGANIZATION_HEADER` | não | `x-consumer-org` | Id da organização |
| `APISIX_PLAN_HEADER` | não | `x-consumer-plan` | Plano da organização |
| `APISIX_SWAP_FEE_BPS_HEADER` | não | `x-plan-swap-fee-bps` | Taxa de swap do plano (bps) |
| `APISIX_EMAIL_HEADER` | não | `x-consumer-email` | E-mail verificado da conta da key, repassado pelo gateway. Hoje nada neste serviço depende dele |
| `APISIX_PUBLIC_CONSUMER` | não | — | Username do consumer público compartilhado (veja acima). Defina-o onde quer que uma chave pública seja publicada |
| `PUBLIC_API_KEY_DEV` | não | — | A chave pública compartilhada da testnet, servida por `GET /v1/public-key?env=dev`. Sem definir responde `503 misconfigured` |
| `PUBLIC_API_KEY_PROD` | não | — | O mesmo para a mainnet (`env=prod`) |
| `PUBLIC_RECORD_TOKEN_REQUIRED_ON_LEGACY` | não | `false` | Com a chave pública compartilhada, exige `X-Record-Token` também em `POST /v1/swaps/{id}/submit` e `POST /v1/cross-chain-swaps/{id}/deposit` (um token errado é recusado de qualquer forma). Ative-a quando a carteira enviar o token da resposta do create |
| `APISIX_ADMIN_URL` | com a admin key | — | Base da Admin API do APISIX, ex. `http://apisix:9180/apisix/admin`. Usada só para emitir as chaves das contas de wallet |
| `APISIX_ADMIN_KEY` | para o login da wallet | — | Admin key do APISIX. Vale para todo o gateway — veja [Nenhuma requisição depende da plataforma de desenvolvedores](#nenhuma-requisição-depende-da-plataforma-de-desenvolvedores). Recusada num servidor de recuperação |
| `APISIX_ADMIN_TIMEOUT_MS` | não | `10000` | Orçamento de uma chamada à Admin API (ms) |
| `WALLET_KEY_SWAP_FEE_BPS` | não | `65` | Comissão de swap embutida nas chaves das contas de wallet (a taxa do plano `community`) |
| `MAIL_FROM` | com `MAIL_SMTP_HOST` | — | Remetente no domínio que o servidor de email assina (DKIM), ex. `Cosmos Pay <no-reply@mailing.example.com>` |
| `MAIL_SMTP_HOST` | para a porta de email | — | Servidor SMTP pelo qual este serviço envia os emails de login, recuperação e comprovantes (em produção, o Postfix próprio em `127.0.0.1`) |
| `MAIL_SMTP_PORT` | não | `587` | Porta SMTP |
| `MAIL_SMTP_SECURE` | não | `false` | `true` para TLS implícito (465), `false` para STARTTLS (587) |
| `MAIL_SMTP_USER` | não | — | Usuário SMTP |
| `MAIL_SMTP_PASS` | não | — | Senha SMTP |
| `MAIL_TIMEOUT_MS` | não | `15000` | Orçamento de um envio (ms) |
| `RECOVERY_EMAIL_CODES` | não | `false` | Num servidor de recuperação: envia os próprios códigos pelo seu `MAIL_*` |
| `WALLET_BACKUP_ENCRYPTION_KEY` | com qualquer porta de login | — | Cifra em repouso cada backup de wallet guardado (AES-256-GCM, 32 bytes em base64/hex), e a chave de assinatura de cada app de carteira. Fica só no ambiente: uma cópia do banco contém cifra da cifra do dispositivo. Perdê-la significa que os backups guardados não podem mais ser entregues e que nenhum app consegue assinar um token de identidade |
| `WALLET_BACKUP_ENCRYPTION_PREVIOUS_KEYS` | não | — | Chaves aposentadas separadas por vírgula, só leitura, para uma rotação; remova-as depois de `npm run backups:reencrypt` |
| `STELLAR_NETWORK` | não | `testnet` | Rede Stellar de fallback (`public` / `testnet`) |
| `STELLAR_HORIZON_URL_PUBLIC` | não | `https://horizon.stellar.org` | URL base do Horizon da mainnet |
| `STELLAR_HORIZON_URL_TESTNET` | não | `https://horizon-testnet.stellar.org` | URL base do Horizon da testnet |
| `STELLAR_RPC_URL_MAINNET` | não | `https://soroban-rpc.mainnet.stellar.gateway.fm` | RPC do Soroban da mainnet da Stellar, para as transferências de USDT0 (a passphrase é verificada antes do uso). O endpoint público tem limite de taxa: em produção use o de um provedor |
| `USDT0_FEE_WRAPPER` | para taxas do comerciante em USDT0 | — | Um `contracts/soroban/usdt0-fee-wrapper` implantado e ligado ao OFT e ao token do USDT0. Sem ela, uma transferência USDT0 com taxa do comerciante responde `merchant_fee_unsupported`; um contrato que não executa o wasm fixado, ou ligado a outra coisa, responde `503 misconfigured`. Também leva a comissão do plano; sem ela as transferências USDT0 não cobram nenhuma. |
| `CCTP_IRIS_API_URL` | não | `https://iris-api.circle.com` | A API de atestações da Circle (Iris), para as taxas da ponte de USDC e o status das transferências. Pública, sem chave |
| `CCTP_IRIS_TIMEOUT_MS` | não | `10000` | Tempo limite de cada requisição à Iris, em milissegundos |
| `SOLANA_RPC_URL_MAINNET` | não | `https://api.mainnet-beta.solana.com` | RPC da Solana para chaves `prod` (mainnet-beta; o genesis hash é verificado antes do uso). O endpoint público tem limite de taxa: em produção use o de um provedor |
| `SOLANA_RPC_URL_DEVNET` | não | `https://api.devnet.solana.com` | RPC da Solana para chaves `dev` (devnet) |
| `SOLANA_RPC_TIMEOUT_MS` | não | `10000` | Orçamento de uma chamada RPC à Solana (ms) |
| `MONAD_RPC_URL_MAINNET` | não | `https://rpc.monad.xyz` | RPC da Monad para chaves `prod` (chain id 143, verificado antes do uso) |
| `MONAD_RPC_URL_TESTNET` | não | `https://testnet-rpc.monad.xyz` | RPC da Monad para chaves `dev` (chain id 10143) |
| `MONAD_RPC_TIMEOUT_MS` | não | `10000` | Orçamento de uma chamada RPC à Monad (ms) |
| `MONAD_LOG_BLOCK_RANGE` | não | `100` | Blocos que um `eth_getLogs` pode abranger: o limite do provedor RPC (o RPC público permite 100) |
| `MONAD_RELAYER_PRIVATE_KEY` | não | — | Chave do relayer (hex de 32 bytes). Configurada, cada intenção na Monad recebe seu próprio endereço de depósito e o relayer encaminha os depósitos ao comerciante, menos uma taxa. Guarda só dinheiro para gas: os encaminhadores que ela implanta não podem pagar mais ninguém |
| `MONAD_DEPOSIT_TOKEN_FEES` | não | — | Taxa do relayer por depósito de cada ERC-20, JSON `{"0xToken": "0.05"}` em unidades do token. Um token sem entrada é encaminhado de graça (o relayer paga o gas) |
| `ARC_RPC_URL_MAINNET` | não | `https://rpc.mainnet.arc.io` | RPC da Arc para chaves `prod` (chain id 5042, verificado antes do uso) |
| `ARC_RPC_URL_TESTNET` | não | `https://rpc.testnet.arc.io` | RPC da Arc para chaves `dev` (Arc Testnet, chain id 5042002) |
| `ARC_RPC_TIMEOUT_MS` | não | `10000` | Orçamento de uma chamada RPC à Arc (ms) |
| `ARC_LOG_BLOCK_RANGE` | não | `5000` | Blocos que um `eth_getLogs` pode abranger na Arc: o limite do provedor (o RPC público permite 10.000) |
| `ARC_RELAYER_PRIVATE_KEY` | não | nenhum | Chave do relayer da Arc (32 bytes em hex), como `MONAD_RELAYER_PRIVATE_KEY` na Monad: configurada, cada link em Arc recebe o seu próprio endereço de depósito; sem ela, os links em Arc são recusados. Guarda só dinheiro para gas (USDC); nunca a chave da tesouraria do sandbox nem a do relayer da Monad (o boot recusa as duas) |
| `ARC_DEPOSIT_TOKEN_FEES` | não | nenhum | Taxa do relayer por depósito de cada ERC-20 na Arc, JSON `{"0xToken": "0.05"}` em unidades do token. O USDC não precisa de entrada (a sua taxa é calculada a partir do gas); outro token sem entrada é encaminhado de graça |
| `SANDBOX_DEPOSIT_SEED` | não | nenhum | Semente HD do sandbox (16 a 64 bytes, hex). Com `SANDBOX_TREASURY_PRIVATE_KEY`, liga o sandbox: os links de uma chave `dev` em redes pagas por endereços de depósito são liquidados em redes de testes. Só fundos de teste |
| `SANDBOX_TREASURY_PRIVATE_KEY` | não | nenhum | Chave da tesouraria do sandbox (hex de 32 bytes): faz os pagamentos e reembolsos do sandbox nas redes de testes EVM, e é a raiz da chave própria da tesouraria em cada uma das demais (HKDF por rede). Nunca uma chave de mainnet; a inicialização recusa `MONAD_RELAYER_PRIVATE_KEY` / `ARC_RELAYER_PRIVATE_KEY` |
| `SANDBOX_RPC_URLS` | não | RPCs públicos das redes de testes | Pares `net=url` separados por vírgula que substituem o nó de uma rede de testes (uma URL JSON-RPC, exceto `sui`, uma URL GraphQL, e `aptos`, a base `/v1` da sua API REST). Cada um é conferido pela identidade de cadeia da sua rede de testes antes de ser considerado confiável |
| `SANDBOX_CUSD_ADDRESSES` | não | nenhum | Pares `net=0x...`: onde o cUSD foi implantado (`npm run sandbox:deploy-cusd`). Uma rede de cUSD sem sua entrada continua indisponível |
| `SANDBOX_RPC_TIMEOUT_MS` | não | `15000` | Tempo máximo de uma chamada do sandbox a uma rede de testes (ms) |
| `STELLAR_BASE_FEE` | não | `100` | Taxa base da Stellar (stroops) para montagem de tx |
| `STELLAR_TX_TIMEOUT` | não | `300` | Timeout da transação (segundos) |
| `STELLAR_SWAP_FEE_WALLET` | quando fee > 0 | — | Conta G... da plataforma para as taxas de swap |
| `STELLAR_SWAP_FEE_BPS` | não | `65` | Taxa de swap em basis points |
| `STELLAR_SWAP_SLIPPAGE_BPS` | não | `50` | Tolerância de slippage padrão do swap (bps) |
| `STELLAR_SWAP_MAX_SLIPPAGE_BPS` | não | `500` | Limite rígido para o slippage de quem chama (bps) |
| `STELLAR_SWAP_SINGLE_INFLIGHT` | não | `false` | Quando `true`, 409 se já existir um swap PENDING não expirado para a mesma origem |
| `NEAR_INTENTS_BASE_URL` | não | `https://1click.chaindefuser.com` | API 1Click da NEAR Intents, para os swaps entre redes |
| `NEAR_INTENTS_API_KEY` | recomendada | — | Chave de parceiro do 1Click (`X-API-Key`). Sem ela o 1Click adiciona uma taxa própria de 0,2 % e fica com metade da comissão |
| `NEAR_INTENTS_FEE_RECIPIENT` | com comissão de plano | — | Conta NEAR que recebe a comissão entre redes (`appFees`). Sem configurar e com taxa de plano: `503 misconfigured` |
| `SWAP_COMMISSION_DEV_WAIVER` | não | `false` | Fora de produção, dispensa (e registra) uma comissão de plano cujo destinatário (`NEAR_INTENTS_FEE_RECIPIENT`, `SOLANA_SWAP_FEE_WALLET`, `MONAD_SWAP_FEE_WALLET`) não está configurado, em vez de responder `503 misconfigured`. Só para um serviço local: a inicialização o recusa quando `NODE_ENV=production` |
| `NEAR_INTENTS_TIMEOUT_MS` | não | `20000` | Orçamento de uma chamada ao 1Click (ms) |
| `NEAR_INTENTS_TOKENS_PREFETCH` | não | `true` | Buscar a lista de tokens do 1Click na inicialização; depois ela é renovada em segundo plano enquanto a existente é servida. `false` deixa a primeira busca para o primeiro chamador |
| `CROSS_CHAIN_SWAP_SLIPPAGE_BPS` | não | `100` | Slippage padrão entre redes (bps); abaixo do mínimo a NEAR Intents reembolsa |
| `CROSS_CHAIN_SWAP_MAX_SLIPPAGE_BPS` | não | `500` | O maior slippage que quem chama pode pedir |
| `CROSS_CHAIN_SWAP_DEADLINE_SECONDS` | não | `1800` | Por quanto tempo um endereço de depósito aceita o depósito; os posteriores são reembolsados |
| `SOLANA_SWAP_FEE_WALLET` | com comissão de plano | — | Dono das contas de tokens onde a comissão dos swaps na Solana é paga (`feeAccount` do Jupiter, uma por mint de saída — crie-as antes). Sem configurar e com taxa de plano: `503 misconfigured` |
| `MONAD_SWAP_FEE_WALLET` | com comissão de plano | — | Endereço que recebe a comissão dos swaps na Monad (`referrerAddress` do Kuru Flow) |
| `JUPITER_BASE_URL` | não | `https://lite-api.jup.ag/swap/v1` | API de swaps do Jupiter; `https://api.jup.ag/swap/v1` com chave |
| `JUPITER_API_KEY` | não | — | Chave de API do Jupiter (`x-api-key`), para limites maiores |
| `JUPITER_TIMEOUT_MS` | não | `15000` | Orçamento de uma chamada ao Jupiter (ms) |
| `KURU_BASE_URL` | não | `https://ws.kuru.io` | API do Kuru Flow (Monad) |
| `KURU_API_KEY` | para produção | — | Chave de API do Kuru Flow (`X-API-Key`). Sem ela cada endereço recebe um token limitado a uma requisição por segundo |
| `KURU_TIMEOUT_MS` | não | `15000` | Orçamento de uma chamada ao Kuru Flow (ms) |
| `KURU_MERCHANT_FEE_ROUTER` | para taxas do comerciante em Monad | — | Um `contracts/MerchantFeeSwapRouter.sol` implantado para o router da Kuru Flow. Sem ela, um swap em Monad com taxa do comerciante responde `merchant_fee_unsupported`; um endereço cujo código não é o do artefato responde `503 misconfigured` |
| `ANALYTICS_CACHE_TTL_MS` | não | `10000` | Por quanto tempo `/v1/summary`, `/v1/summary/series` e `/v1/balances` reaproveitam uma resposta por consumidor e rede (ms), em cada réplica. `0` desliga |
| `OBSERVER_ENABLED` | não | `true` | `true` / `false` — reconciliador on-chain |
| `OBSERVER_INTERVAL_MS` | não | `15000` | Intervalo de polling do observer (ms, mín. 1000) |
| `OBSERVER_BATCH_SIZE` | não | `50` | Máximo de intents/swaps por ciclo do observer |
| `PAYMENT_INTENT_TTL_SECONDS` | não | `3600` | Tempo de vida de um intent não pago antes de `EXPIRED` |
| `PAYMENT_LINK_CHECKOUT_URL` | não | `https://payments.cosmospay.lat` | O checkout hospedado que um link de pagamento Stellar com taxa do comerciante abre (`<url>/<id>`) |
| `PAYMENT_LINK_API_URL` | não | `WALLET_AUTH_PUBLIC_BASE_URL` | A URL pública do gateway para esta API, que um link de pagamento Solana com taxa do comerciante nomeia como transaction request do Solana Pay; sem ela esse link responde `503 misconfigured` |
| `WEBHOOK_TIMEOUT_MS` | não | `5000` | Fallback legado do timeout de webhook (ms) |
| `WEBHOOK_CONNECT_TIMEOUT_MS` | não | `3000` | Orçamento de conexão do webhook de saída (ms) |
| `WEBHOOK_READ_TIMEOUT_MS` | não | `5000` | Orçamento de leitura do webhook de saída (ms) |
| `WEBHOOK_MAX_RESPONSE_BYTES` | não | `65536` | Tamanho máximo do corpo de resposta de webhook drenado |
| `WEBHOOK_MAX_ATTEMPTS` | não | `3` | Número de retentativas de entrega |
| `WEBHOOK_BACKOFF_MS` | não | `2000` | Backoff linear entre retentativas (ms) |
| `WEBHOOK_SIGNATURE_HEADER` | não | `x-cosmos-signature` | Header HMAC enviado aos integradores |
| `WEBHOOK_SWEEP_ENABLED` | não | `true` | Recupera entregas abandonadas por um crash. Chave de incidente |
| `WEBHOOK_SWEEP_INTERVAL_MS` | não | `60000` | Intervalo do sweeper (ms, mín. 1000) |
| `WEBHOOK_PAYLOAD_RETENTION_DAYS` | não | `30` | Dias para manter o corpo de uma entrega concluída antes de redigi-lo. `0` o mantém para sempre |
| `REQUEST_LOG_RETENTION_DAYS` | não | `30` | Dias para manter as linhas de `request_log` (IP / user-agent do pagador). `0` desativa a limpeza |
| `ACTIVITY_RETENTION_DAYS` | não | `30` | Dias para manter as linhas de `activity_event` (IP / user-agent / `props` do cliente). Limpas pelo mesmo job. `0` mantém os eventos para sempre |
| `REQUEST_LOG_PRUNE_INTERVAL_MS` | não | `3600000` | Intervalo do timer de retenção (ms) |
| `REQUEST_LOG_PRUNE_BATCH_SIZE` | não | `1000` | Linhas por lote de exclusão (mantém cada lock curto) |
| `REQUEST_LOG_PRUNE_MAX_PER_CYCLE` | não | `50000` | Limite rígido de linhas examinadas por ciclo |
| `PLATFORM_METRICS_ENABLED` | não | `true` | O job de métricas da plataforma (veja *Métricas da plataforma*). `false` o para; as rotas do console continuam servindo o que está guardado |
| `PLATFORM_METRICS_INTERVAL_MS` | não | `900000` | A cada quanto ele roda (ms, mín. 60000). Cada execução completa o dia que terminou e varre as carteiras Stellar por no máximo 1500 páginas |
| `PLATFORM_METRICS_STELLAR_WALLETS` | não | — | Mais contas Stellar (`G...`, separadas por vírgula) contadas como carteiras Cosmos on-chain, além de cada conta de carteira, endereço registrado e `STELLAR_SWAP_FEE_WALLET`. Uma inválida impede o boot |
| `PLATFORM_METRICS_CLOUDFLARE_API_TOKEN` | não | — | Liga os números de tráfego web: um token de API da Cloudflare com Zone > Analytics > Read (mais Zone > Zone > Read para uma zona dada só pelo nome) |
| `PLATFORM_METRICS_CLOUDFLARE_ZONES` | não | `cosmospay.lat,cosmosapp.lat` | As zonas, separadas por vírgula: `name` ou `name:<32-hex id>` |
| `SWAGGER_ENABLED` | não | desligado em `production` | Publica `/docs` (middleware do Express, sem guards) |
| `OPENAPI_SERVER_URL` | não | — | Host do gateway gravado no OpenAPI exportado |
| `BLINDPAY_API_KEY` | não | — | API key da instância de produção do BlindPay, usada pelas keys `prod` |
| `BLINDPAY_INSTANCE_ID` | quando a API key estiver definida | — | Id da instância BlindPay (`in_...`) |
| `BLINDPAY_BASE_URL` | não | `https://api.blindpay.com/v1` | URL base da API do BlindPay |
| `BLINDPAY_WEBHOOK_SECRET` | quando a API key estiver definida | — | Segredo Svix para os webhooks de entrada do BlindPay: o valor `whsec_…` completo, cuja chave precisa decodificar para pelo menos 24 bytes (verificado no boot) |
| `BLINDPAY_API_KEY_DEV` | não | — | API key da instância de desenvolvimento do BlindPay, usada pelas keys `dev`. Não definida: as rotas do BlindPay respondem `503 misconfigured` às keys `dev` |
| `BLINDPAY_INSTANCE_ID_DEV` | quando a API key de dev estiver definida | — | Id da instância de desenvolvimento (`in_...`) |
| `BLINDPAY_WEBHOOK_SECRET_DEV` | quando a API key de dev estiver definida | — | Segredo Svix do endpoint de webhook da instância de desenvolvimento; mesmas regras de `BLINDPAY_WEBHOOK_SECRET` |
| `BLINDPAY_TIMEOUT_MS` | não | `15000` | Timeout do client HTTP do BlindPay (ms) |
| `DEFINDEX_API_KEY` | não | — | Chave de API de servidor da DeFindex. As rotas só existem com `defindex` em `PLUGINS_ENABLED`; sem a chave respondem `503 misconfigured` |
| `DEFINDEX_BASE_URL` | não | `https://api.defindex.io` | URL base da API DeFindex |
| `DEFINDEX_TIMEOUT_MS` | não | `30000` | Timeout HTTP DeFindex (ms) |
| `DEFINDEX_MAX_FEE_STROOPS` | não | `10000000` | O máximo que uma transação do DeFindex construída pode cobrar de quem a assina, taxa de inclusão e de recursos do Soroban juntas (stroops); uma construção acima é recusada com `502 provider_error` |
| `ELDORADO_CLIENT_ID` | não | nenhum | O ClientID que a El Dorado entrega a um integrador. Com `ELDORADO_REFERRAL_ID`, ativa `POST /v1/onramp/p2p/quotes` e `POST /v1/offramp/p2p/quotes` e atribui a ordem de cada sessão; sem os dois, essas rotas respondem `503 misconfigured` |
| `ELDORADO_REFERRAL_ID` | não | nenhum | O ReferralID que acompanha `ELDORADO_CLIENT_ID` |
| `ELDORADO_PUBLIC_REFERRAL_ID` | não | nenhum | O ReferralID que as cotações e sessões da chave pública compartilhada levam em vez de `ELDORADO_REFERRAL_ID`; peça à El Dorado um com a comissão mais alta. Vazio: a chave pública usa `ELDORADO_REFERRAL_ID` |
| `ELDORADO_API_REFERRAL_ID` | não | nenhum | Um ReferralID cujo tipo de origem é API (não o do widget): o que levam os logins, cotações e ordens do fluxo direto. Com `ELDORADO_CLIENT_ID` e `P2P_DIRECT_SESSION_SECRET` habilita pagar uma cobrança em ARS pela página de quem paga (`p2pDirect`). Vazio: o fluxo fica desligado |
| `P2P_DIRECT_SESSION_SECRET` | não | nenhum | 32 ou mais bytes aleatórios em base64 ou hex (`openssl rand -base64 32`): sela o login de quem paga no mercado dentro do `X-Payer-Session` que a página guarda (AES-256-GCM). Deve ser diferente de qualquer outro segredo; trocá-lo desconecta todos os pagadores. Vazio: o fluxo direto fica desligado |
| `ELDORADO_TIMEOUT_MS` | não | `10000` | Orçamento de uma chamada ao mercado P2P (ms) |
| `ELDORADO_WEBHOOK_JWKS_URL_MAINNET` | não | `https://api.eldorado.io/api/.well-known/jwks.json` | Onde o mercado P2P publica as chaves com que assina os seus webhooks de ordens da mainnet (`POST /v1/onramp/p2p/webhooks`) |
| `ELDORADO_WEBHOOK_JWKS_URL_TESTNET` | não | `https://api-testnet.eldorado.io/api/.well-known/jwks.json` | O mesmo para o sandbox |
| `EXPLORER_OIDC_ISSUER` | não | — | O issuer OIDC próprio do Cosmos Explorer, exatamente como o seu documento de discovery o declara, por https (o do Authentik termina em barra). Com `EXPLORER_OIDC_CLIENT_ID` ativa `GET /v1/explorer/account`, que verifica os access tokens RS256 do explorer contra o JWKS do issuer. Os dois ou nenhum (senão o boot recusa); sem eles, a rota responde `503 explorer_link_disabled` |
| `EXPLORER_OIDC_CLIENT_ID` | com o issuer | — | O client id OIDC do explorer: o `aud` de um access token tem de ser exatamente este |
| `KOYWE_API_URL` | não | `https://api.koywe.com` | A API de produção do parceiro de transferências (cobranças da rede `public`) |
| `KOYWE_API_KEY` | para transferências na mainnet | — | A chave de API do parceiro; com `KOYWE_SECRET`, `KOYWE_ORGANIZATION_ID` e `KOYWE_WEBHOOK_SECRET` liga as transferências na mainnet |
| `KOYWE_SECRET` | com a chave de API | — | O segredo dessa chave |
| `KOYWE_ORGANIZATION_ID` | com a chave de API | — | A organização da Cosmos Pay no parceiro: as contas dos vendedores são merchants sob ela |
| `KOYWE_MERCHANT_ID` | para o modo agrupado | — | O merchant próprio da Cosmos Pay, usado só com `KOYWE_POOLED_ENABLED` |
| `KOYWE_WEBHOOK_SECRET` | com a chave de API | — | O segredo com que o endpoint do webhook foi registrado (32 caracteres ou mais); as entregas são verificadas com ele. Diferente do do sandbox |
| `KOYWE_SANDBOX_API_URL` | não | `https://api-sandbox.koywe.com` | O sandbox do parceiro (cobranças da rede `testnet`) |
| `KOYWE_SANDBOX_API_KEY`, `KOYWE_SANDBOX_SECRET`, `KOYWE_SANDBOX_ORGANIZATION_ID`, `KOYWE_SANDBOX_MERCHANT_ID`, `KOYWE_SANDBOX_WEBHOOK_SECRET` | para transferências na testnet | — | O mesmo conjunto para o sandbox |
| `KOYWE_SANDBOX_NETWORK` | não | `POLYGON` | Onde o sandbox converte cada cobrança de teste: `ETHEREUM`, `POLYGON`, `BASE` ou `BSC` |
| `KOYWE_SANDBOX_TOKEN` | não | `USDT` | O token para o qual converte: `USDC` ou `USDT` (só `USDT` em `BSC`) |
| `KOYWE_POOLED_ENABLED` | não | `false` | Deixa o merchant da Cosmos Pay assumir as cobranças de vendedores sem conta aprovada (o dinheiro passa pela conta da Cosmos Pay) |
| `KOYWE_DOCUMENT_PEPPER` | para transferências | — | A chave (32 caracteres ou mais) sob a qual os documentos de quem paga viram hash. Sem ela nenhuma transferência é oferecida. Não a troque com transferências abertas |
| `KOYWE_ACCOUNT_HOLDER` | não | — | O titular exibido para a conta agrupada |
| `KOYWE_ALIAS`, `KOYWE_CVU` | não | — | Substituem o alias e o CVU (22 dígitos) da conta agrupada |
| `KOYWE_MIN_ARS`, `KOYWE_MAX_ARS` | não | `1000`, `5000000` | Os valores que uma cobrança pode pedir por transferência |
| `MANTECA_API_URL` | não | `https://api.manteca.dev` | A API de produção do parceiro de pagamentos regionais (a rede `public`) |
| `MANTECA_API_KEY` | para pagamentos locais na mainnet | — | A chave de API do parceiro, válida para a conta inteira: fica só no servidor. Com `MANTECA_WEBHOOK_SECRET` ativa os pagamentos locais na mainnet. Deve ser diferente da do sandbox |
| `MANTECA_WEBHOOK_SECRET` | com a chave de API | — | O segredo registrado no parceiro para os webhooks dele (32 caracteres ou mais). Deve ser diferente do do sandbox |
| `MANTECA_SANDBOX_API_URL` | não | `https://sandbox.manteca.dev` | O sandbox do parceiro (a rede `testnet`; nenhum dinheiro real se move) |
| `MANTECA_SANDBOX_API_KEY`, `MANTECA_SANDBOX_WEBHOOK_SECRET` | para pagamentos locais na testnet | — | O mesmo par para o sandbox |
| `TRUSTLESS_WORK_API_KEY_TESTNET` | para pagamentos protegidos na testnet | — | A API key da Trustless Work para a testnet (keys `dev`). As rotas só existem com `trustless-work` em `PLUGINS_ENABLED`; sem a chave respondem `503 misconfigured` na testnet. Exige `TRUSTLESS_WORK_PLATFORM_SECRET_TESTNET` |
| `TRUSTLESS_WORK_BASE_URL_TESTNET` | não | `https://dev.api.trustlesswork.com` | A API V1 da Trustless Work para a testnet |
| `TRUSTLESS_WORK_PLATFORM_SECRET_TESTNET` | com a API key | — | A conta da plataforma da Cosmos Pay (S...): assina os deploys e as disputas da plataforma, paga o seu XLM e recebe a taxa da plataforma. Precisa ter trustline de USDC. Uma chave quente: transfira as taxas acumuladas para fora dela |
| `TRUSTLESS_WORK_RESOLVER_SECRET_TESTNET` | para `REFUND_BUYER` / `RELEASE_MERCHANT` | — | O resolvedor automático de disputas (S...). Sem definir: essas políticas respondem `503 misconfigured` na criação. Precisa ser diferente da chave da plataforma |
| `TRUSTLESS_WORK_OPS_RESOLVER_TESTNET` | para `MANUAL_REVIEW` | — | O endereço do resolvedor de ops (G...), cujas assinaturas são feitas numa carteira. Sem definir: `MANUAL_REVIEW` responde `503 misconfigured` na criação. Precisa ser diferente das duas chaves |
| `TRUSTLESS_WORK_DEPLOYER_CONTRACT_TESTNET` | não | — | Fixação: um deploy precisa chamar este contrato deployer da Trustless Work (C...). Sem definir, ele é registrado no log a cada deploy |
| `TRUSTLESS_WORK_CONTRACT_WASM_HASH_TESTNET` | não | — | Fixação: um deploy precisa instalar este wasm de contrato (64 hex). Sem definir, ele é registrado no log a cada deploy |
| `TRUSTLESS_WORK_*_MAINNET` | não | — | O mesmo conjunto para as keys `prod` (`_API_KEY`, `_BASE_URL` com padrão `https://api.trustlesswork.com`, `_PLATFORM_SECRET`, `_RESOLVER_SECRET`, `_OPS_RESOLVER`, `_DEPLOYER_CONTRACT`, `_CONTRACT_WASM_HASH`) |
| `TRUSTLESS_WORK_PLATFORM_FEE_BPS` | não | `165` | A taxa da Cosmos Pay sobre um pagamento protegido, em pontos-base; a Trustless Work soma os seus 30 fixos (1,95% no total). Vale para os pagamentos criados depois de uma mudança |
| `TRUSTLESS_WORK_TIMEOUT_MS` | não | `30000` | Orçamento de uma chamada à Trustless Work (ms) |
| `TRUSTLESS_WORK_MAX_FEE_STROOPS` | não | `20000000` | O máximo que uma transação de pagamento protegido pode cobrar de quem a assina, taxa de inclusão e de recursos do Soroban juntas (stroops); uma construção acima é recusada com `502 provider_error`. 2 XLM, para o deploy |
| `PLUGINS_ENABLED` | não | — | Slugs, separados por vírgula, dos plugins que este deploy serve: os isolados em `plugins/` e os nativos `blindpay`, `defindex`, `eldorado` e `trustless-work`. Vazio não serve nenhum; um plugin não listado nunca é carregado |
| `PLUGINS_SECRET` | quando um plugin habilitado tem configurações secretas | — | Sela as configurações secretas das instalações de plugins (no mínimo 32 caracteres). Alterá-lo torna ilegíveis todos os segredos de plugins armazenados |
| `PLUGINS_TRUSTED_KEYS` | não | — | Assinantes cujos plugins rodam aqui além do suporte da Cosmos Pay: `<keyId>:<chave pública Ed25519 em base64url>` separados por vírgula. Um plugin assinado por outro, ou alterado depois de assinado, interrompe a inicialização |
| `PLUGINS_ALLOW_UNSIGNED` | não | `false` | Rodar plugins sem `signature.json`, para escrever um localmente. Aceito só com `NODE_ENV` definido como `development` ou `test` e `STELLAR_NETWORK` diferente de `public` |
| `KYC_REDIRECT_URL_WHITELIST` | não | — | Allow-list por consumer de hosts de redirecionamento do KYC |
| `WALLET_AUTH_AUTHENTIK_API_TOKEN` | para o Google / GitHub próprio de um app | — | Um token da API do Authentik com permissão para gerenciar sources, flows e stages. Com ele, o cliente OAuth salvo de um app de carteira vira uma source do Authentik só desse app (`PUT /v1/wallet-apps/{id}/oauth/{method}`). Precisa de `WALLET_AUTH_OIDC_ISSUER` (a API do Authentik fica na sua origem) e é recusado num servidor de recuperação. Sem valor: salvar um cliente é `503 misconfigured`, e os apps usam só as sources de Google e GitHub do deploy |
| `WALLET_AUTH_RETURN_URLS` | não | — | URLs do app, separadas por vírgula, para as quais o callback do login da wallet pode redirecionar (`returnTo` em `POST /v1/wallet/auth/oauth/authorize`): um esquema próprio, um universal/app link, ou `http://127.0.0.1/…` (qualquer porta). Correspondência exata; uma entrada em http puro fora do loopback, com query ou com `javascript:`/`data:`/`file:` é recusada na inicialização. Sem valor, todo callback renderiza a página e um `returnTo` é `400 wallet_return_url_not_allowed` |
| `WALLET_AUTH_SIGNERS_HORIZON_URL` | não | o Horizon de `STELLAR_NETWORK` | Lista quem pode assinar por uma conta; consultado quando uma wallet recuperada assina com a chave que substituiu sua chave mestra. Precisa ser o ledger onde as wallets vivem: outro responde 404 e o login é `400 wallet_signature_invalid` |
| `WALLET_RECOVERY_SPONSOR_NETWORK_PASSPHRASE` | não | a passphrase de `STELLAR_NETWORK` | Rede para a qual o setup de recuperação patrocinado (`POST /v1/wallet/recovery/setup`) é montado |
| `WALLET_RECOVERY_SPONSOR_HORIZON_URL` | não | o Horizon de `STELLAR_NETWORK` | Horizon do qual o setup de recuperação patrocinado lê a conta |
| `RATE_LIMIT_ENABLED` | não | `true` | Limites por endereço nas rotas que gastam XLM. Chave de incidente |
| `RATE_LIMIT_PRUNE_INTERVAL_MS` | não | `600000` | Intervalo de limpeza das janelas do contador (ms, mín. 1000) |
| `ZK_PAYMENTS_TESTNET_TOKEN` | para pagamentos privados na testnet | nenhum | O token confidencial da Cosmos Pay na testnet (C...). A presença dele liga os pagamentos privados para as chaves `dev`; com ele, todas as outras variáveis do conjunto exceto `_RPC_URL` são obrigatórias no boot |
| `ZK_PAYMENTS_TESTNET_AUDITOR_REGISTRY` | com o token | nenhum | O registro de auditores que guarda a chave da Cosmos Pay sob o id 0 (C...) |
| `ZK_PAYMENTS_TESTNET_VERIFIER` | com o token | nenhum | O registro de verificadores UltraHonk com que o token confere as provas (C...) |
| `ZK_PAYMENTS_TESTNET_AUDITOR_SECRET` | com o token | nenhum | O escalar `k` do auditor (64 hex): todo valor confidencial do token é decifrado com ele. Um segredo do mesmo peso que o segredo do gateway; nunca no repositório |
| `ZK_PAYMENTS_TESTNET_FEE_ACCOUNT` | com o token | nenhum | A conta para a qual a comissão de 0,18 % é transferida (G...), registrada no token |
| `ZK_PAYMENTS_TESTNET_DEPLOYED_LEDGER` | com o token | nenhum | O ledger em que foi feito o deploy do token, a partir do qual uma wallet reconstrói o seu saldo |
| `ZK_PAYMENTS_TESTNET_RPC_URL` | não | `https://soroban-testnet.stellar.org` | O RPC do Soroban pelo qual os pagamentos privados leem a chain; a sua network passphrase é verificada antes do uso |
| `ZK_PAYMENTS_MAINNET_*` | não | nenhum | O mesmo conjunto para as chaves `prod` (`_TOKEN`, `_AUDITOR_REGISTRY`, `_VERIFIER`, `_AUDITOR_SECRET`, `_FEE_ACCOUNT`, `_DEPLOYED_LEDGER`, `_RPC_URL`). Sem valor: os pagamentos privados ficam desligados na mainnet. `_RPC_URL` não tem padrão ali e é obrigatória com o conjunto |

O antigo `STELLAR_HORIZON_URL` é rejeitado no boot — use
`STELLAR_HORIZON_URL_PUBLIC` / `STELLAR_HORIZON_URL_TESTNET` no lugar dele.

## Primeiros passos

```bash
cp .env.example .env          # set DATABASE_URL and a strong APISIX_GATEWAY_SECRET
npm install
npm run db:generate           # prisma generate
npm run db:migrate            # create the schema (needs a running Postgres)
npm run start:dev
```

Gere um segredo:

```bash
openssl rand -hex 32
```

Rode as mesmas verificações que a CI roda (não é preciso banco de dados — o Prisma é
mockado):

```bash
npm run lint
npm test                 # unit suites (src/**/*.spec.ts)
npm run test:e2e         # e2e suites (test/*.e2e-spec.ts)
npm run openapi:check    # the committed contract matches the controllers
npm run readme:check     # the seven READMEs match in structure and list every route
```

## Configuração de rotas do APISIX

O helper de rotas da plataforma de desenvolvedores (`paydev/src/utils/apisix.ts`) já
converte `Authorization: Bearer <token>` no header `apikey`, valida o `key-auth` e
remove as credenciais antes de fazer o proxy. Para apontar uma rota para este serviço,
adicione a **injeção do segredo do gateway** ao plugin `proxy-rewrite`, para que o
header chegue aqui — e remova qualquer cópia enviada pelo cliente:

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

O `key-auth` encaminha `X-Consumer-Username` / `X-Credential-Identifier` ao upstream
depois de uma autenticação bem-sucedida, sobrescrevendo qualquer cópia enviada pelo
cliente, e o guard depende disso.

> **A lista de remoção é um controle de segurança, e não pode ser verificada a partir
> deste repositório.** Este serviço aceita cada header dela pelo valor declarado;
> `X-Gateway-Secret` só prova que a requisição passou por um gateway, não que esses
> valores são honestos. Revise a lista sempre que uma rota for adicionada ou copiada.
> `X-Cosmos-Internal` não depende mais dela — o serviço verifica um MAC assinado com o
> segredo do gateway —, mas cada header `X-Consumer-*` ainda depende, e uma rota que
> encaminhe a cópia de um cliente permite que ele se passe por qualquer consumidor.
> Mantenha o serviço em uma rede privada para que o APISIX seja o único caminho de
> entrada; o segredo compartilhado é uma segunda camada, não a única.
>
> Em produção, a ausência de `X-Plan-Swap-Fee-Bps` retorna `503` em vez de recorrer ao
> padrão do ambiente.
