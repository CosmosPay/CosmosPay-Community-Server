# Cosmos Pay — 支付微服务

[English](../../README.md) · [Español](./README.es.md) · [Português](./README.pt.md) · [Deutsch](./README.de.md) · [Français](./README.fr.md) · [हिन्दी](./README.hi.md) · **简体中文**

基于 **NestJS 12** + **Prisma 7 (PostgreSQL)** 构建的支付微服务。

它是一个与 Cosmos 开发者平台（`paydev`）*相互独立*的应用。开发者平台是一个仪表盘：它为开发者**签发** API key，并**展示**他们的数据。它不在任何客户端请求的路径上——每次调用都是 客户端 → APISIX → 本服务，所以平台宕机时，钱包和集成方都不会察觉（见[没有任何请求依赖开发者平台](#没有任何请求依赖开发者平台)）。本服务位于 **APISIX 之后**，APISIX 对每个请求进行负载均衡和身份验证，然后才将其转发到这里。本服务从不接触原始 API key——它只信任网关转发过来的内容。

## 如何强制“只经由 APISIX”

只有**同时**满足以下两个条件，请求才会被接受（见 `src/common/guards/apisix.guard.ts`）：

1. **网关共享密钥。** 请求携带 `X-Gateway-Secret`，并以恒定时间与 `APISIX_GATEWAY_SECRET` 进行比较。APISIX 会在每个代理的请求上*注入*该请求头，并*剥离*客户端自行提供的副本，因此正确的值只可能来自网关。（纵深防御——请配合网络隔离，确保服务无法被直接访问。）
2. **已认证的消费者。** APISIX 的 `key-auth` 插件在验证调用方的 API key 之后，会转发 `X-Consumer-Username`（以及 `X-Credential-Identifier`）。guard 要求消费者请求头必须存在，以此证明该 key 已在上游完成认证。

路由可以通过 `@Public()` 退出该检查（编排器直接访问的健康探针使用了它）。强制检查始终开启——不存在关闭它的开关。本地开发时，请在 APISIX 之后运行，或自行发送 `X-Gateway-Secret` + `X-Consumer-*` 请求头。

`/v1/admin` 是跨租户的，因此 `AdminGuard` 还要求 `X-Cosmos-Internal` 携带一个以网关密钥为键的新鲜 MAC（`src/admin/console-marker.ts`）。API key 调用方从不持有这个密钥，因此只有直接调用本服务的后端才能生成它——也就是开发者平台，由它判定当前登录的账户是否为 owner 或 admin。不存在单独的管理员凭证。APISIX 也会从它代理的所有请求中移除这个请求头，但那只是纵深防御：一个忘记剥离它的路由转发的是任何客户端都无法伪造的值。

处理流程：

```
request → ApisixContextMiddleware  (reads consumer headers → req.gatewayConsumer)
        → ApisixGuard (APP_GUARD)  (verifies secret + consumer, or @Public bypass)
        → ValidationPipe           (DTO validation)
        → Controller / Service     (@CurrentConsumer() gives the consumer)
```

## 项目结构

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
  checkout-sessions/              checkout sessions：一笔购买，以商户能收款的所有方式提供，
                                  一个 webhook；GET /v1/payment-links/checkout-sessions/{id}：买家视图，无需密钥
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
  wallet-apps/                    钱包应用：组织自己的应用用钱包登录让其用户登录
                                  （注册表、来源、每个应用的用户、身份 token 及其密钥集）
  mailer/                         this service's own sender (SMTP): sign-in, recovery and receipt mail
  gateway-keys/                   mints wallet accounts' keys in APISIX (admin client, consumer forwarder)
  analytics/                      summary, balances, API logs, webhook logs
  activity/                       client telemetry ingest + feed (wallet, dashboard)
  admin/                          cross-tenant platform admin (console-only), audited
  platform-metrics/               the platform's own daily figures for the console's monthly and yearly summaries
                                  (aggregates only): sources, the daily job, the Stellar wallets' on-chain moves
  audit/                          audit-trail writer, called inside other modules' transactions
  payment-request-rails/          扩展点：拥有付款请求的插件（其账本）与以其他方式支付它们的插件
                                  （一条通道，例如 `transfer`）之间的接口
  plugins/                        plugin runtime + SDK (sdk.ts): folder loader, signatures, V8-isolate sandbox
  native-plugins/                 first-party plugins, imported only when PLUGINS_ENABLED names them:
    blindpay/                     BlindPay: client, Svix verify, sync + webhook, kyc/, onramp/, offramp/, admin/
    defindex/                     DeFindex vaults (Stellar)
    eldorado/                     P2P 入金与出金：在 El Dorado 上用本地货币买卖稳定币（Arbitrum）
    koywe/                        二维码收款的 ARS 银行转账：卖家账户（托管 KYB）、存款说明、
                                  合作方的签名 webhook、兑换为代币、清扫任务
    manteca/                      拉丁美洲本地支付：在区域支付合作方处进行账户持有人身份验证、
                                  合作方的签名 webhook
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

所有路由都在 `/v1` 下进行版本化（URI 版本控制）。

每个路由及其 scope 都列在下方的[路由索引](#路由索引)中。**请求和响应的 schema 位于生成的 OpenAPI 契约中**，该契约在每次 CI 运行时都会根据 controller 和 DTO 重新生成（一旦出现偏差，`npm run openapi:check` 会让构建失败）：

- `openapi/openapi.json` / `openapi/openapi.yaml` — 已提交到仓库，可在 diff 中审查
- `/docs` — Swagger UI，当 `SWAGGER_ENABLED=true` 时启用
- `/docs/json`、`/docs/yaml` — 实时提供的同一份规范

| 领域 | 基础路径 | 功能 |
| ----------------- | ------------------------ | -------------------------------------------------------- |
| 支付意图          | `/v1/payment-intents`    | Stellar（SEP-7）、Solana（Solana Pay）和 Monad（EIP-681）上的 `pay` 意图、SEP-7 `tx`、校验、链上观察器 |
| 支付链接          | `/v1/payment-links`      | 付款方所见的单个支付意图，供托管收银页使用，以及一笔以本地货币计的 P2P 收款（`/fiat/{id}`）——无需 API key（`@Public`） |
| Checkout sessions | `/v1/checkout/sessions` | 一笔购买，以你能收款的所有方式提供，一个 webhook；买家页面读取 `/v1/payment-links/checkout-sessions/{id}`（`@Public`） |
| Swap | `/v1/swaps` | 路径支付报价、构建未签名 XDR、提交已签名交易 · Solana 经由 Jupiter，Monad 经由 Kuru Flow |
| 跨链 swap | `/v1/cross-chain-swaps` | 通过 NEAR Intents 在 35 个网络之间（Stellar、Solana、Monad、EVM 链、Bitcoin 与 UTXO 币等）：报价、充值地址、状态 |
| USDT0 | `/v1/usdt0` | 通过 LayerZero 把 USDT0 从 Stellar 发送到 21 个 EVM 网络（在 Ethereum 上到账为原生 USDT），仅限主网：报价、构建、提交、状态 |
| USDC 桥 | `/v1/cctp` | 通过 Circle CCTP V2 把 USDC 从 Stellar 发送为 8 个网络（EVM 与 Solana）上的原生 USDC，仅限主网：报价、构建、提交、状态 |
| 隐私支付 | `/v1/zk-payments` | 基于 Cosmos Pay 保密代币的保密支付（金额在链上隐藏，0.18% 佣金），目前仅限测试网 |
| 隐私收银 | `/v1/zk-checkout` | 隐私支付中付款方的那一半：读取、确认，以及网络配置（`@Public`） |
| 流动性池 | `/v1/liquidity-pools` | AMM 存入 / 取出、持仓、按收益收取佣金 |
| Webhooks | `/v1/webhooks` | 端点 CRUD、密钥轮换、投递记录、重新投递 |
| KYC | `/v1/kyc` | Receiver（KYC/KYB）、钱包、银行账户、文档上传 |
| Onramp | `/v1/onramp` | Payin 报价、payin、虚拟账户 |
| P2P 入金 | `/v1/onramp/p2p` | 通过 P2P 卖家用本地货币换取市场所列各链上的任意代币：市场、代币、确定报价、购买会话、二维码收款（收款请求） |
| Offramp | `/v1/offramp` | Payout 报价、授权、payout（客户端签名） |
| P2P 出金 | `/v1/offramp/p2p` | 通过 P2P 买家把任意所列代币换成本地货币：市场、代币、确定报价、出售会话 |
| 商品 | `/v1/products` | 商户商品目录 |
| 客户 | `/v1/customers` | 由支付意图派生的付款方记录 |
| 别名 | `/v1/aliases` | 可认领的支付标识：认领、解析、恢复 |
| 钱包登录 | `/v1/wallet` | Google / GitHub / 邮件验证码，以及加密的助记词备份 |
| 轻松恢复 | `/v1/wallet/easy-recovery` | 通过一个本服务无法打开、只存在五分钟的信箱，在两台设备之间迁移钱包 |
| 浏览器 | `/v1/explorer` | 登录 Cosmos Explorer 的用户的 Cosmos Wallet 钱包和最近活动，凭 explorer 自己的访问令牌读取（`@Public`） |
| 钱包应用 | `/v1/wallet-apps` | 你自己的应用用钱包登录（非托管）让其用户登录：注册表、用户、身份 token 的密钥 |
| 资产 | `/v1/assets` | 按网络划分的精选资产注册表 |
| 公共 key | `/v1/public-key` | 共享的公共 API key，无需 key 即可获取（`@Public`） |
| 受保护付款 | `/v1/protected-payments` | 在交付之前由 Trustless Work 合约持有的付款（Stellar 上的 USDC，1.95%）：创建、发货、批准、放款、争议 |
| 受保护付款链接 | `/v1/protected-payment-links` | 受保护付款中买家的那一侧：读取、注资、确认、放款、争议（`@Public`） |
| 分析 | `/v1/summary`, `/v1/balances`, `/v1/logs` | 仪表盘汇总（支付、swap、流动性、webhook）与日志 |
| 活动 | `/v1/activity` | 客户端上报的事件：接收、事件流、汇总 |
| 插件 | `/v1/plugins` | 以 slug 命名的编译内置扩展，按 tenant 安装 |
| 管理 | `/v1/admin` | 跨租户读写 — 仅限平台控制台，全程审计 |
| 健康检查 | `/v1/health` | 存活 / 就绪（`@Public`） |

### 路由索引

本服务提供的全部路由。**Scope** 是 API key 必须持有的权限——*之一* 表示持有所列 scope 中的任意一个即可，`—` 表示任何已认证的 key 均可。**公共 key** 标记了共享公共 key 可以调用的路由（见[共享公共 API key](#共享公共-api-key)）。标记为*平台控制台*的路由完全不接受 API key；只有控制台后端能够访问它们。路径使用 OpenAPI 的 `{param}` 形式。

| 方法 | 路径 | Scope | 公共 key |
| ------ | ---- | ----- | ---------- |
| GET | `/v1/activity/events` | `activity:read` |  |
| POST | `/v1/activity/events` | `activity:write` | ✓ |
| GET | `/v1/activity/summary` | `activity:read` |  |
| GET | `/v1/admin/audit-logs` | 平台控制台 |  |
| GET | `/v1/admin/chain-swaps` | 平台控制台 |  |
| GET | `/v1/admin/consumers` | 平台控制台 |  |
| GET | `/v1/admin/cross-chain-swaps` | 平台控制台 |  |
| GET | `/v1/admin/customers` | 平台控制台 |  |
| GET | `/v1/admin/metrics/daily` | 平台控制台 |  |
| GET | `/v1/admin/metrics/summary` | 平台控制台 |  |
| GET | `/v1/admin/payins` | 平台控制台 |  |
| GET | `/v1/admin/payment-intents` | 平台控制台 |  |
| GET | `/v1/admin/payouts` | 平台控制台 |  |
| GET | `/v1/admin/products` | 平台控制台 |  |
| GET | `/v1/admin/protected-payments` | 平台控制台 |  |
| POST | `/v1/admin/protected-payments/{id}/resolve` | 平台控制台 |  |
| POST | `/v1/admin/protected-payments/{id}/submit` | 平台控制台 |  |
| GET | `/v1/admin/receivers` | 平台控制台 |  |
| PATCH | `/v1/admin/receivers/{id}/access` | 平台控制台 |  |
| POST | `/v1/admin/receivers/{id}/approve` | 平台控制台 |  |
| POST | `/v1/admin/receivers/{id}/enable` | 平台控制台 |  |
| POST | `/v1/admin/receivers/{id}/tos` | 平台控制台 |  |
| GET | `/v1/admin/summary` | 平台控制台 |  |
| GET | `/v1/admin/swaps` | 平台控制台 |  |
| GET | `/v1/admin/wallet-apps` | 平台控制台 |  |
| POST | `/v1/admin/wallet-apps/{id}/approve` | 平台控制台 |  |
| POST | `/v1/admin/wallet-apps/{id}/reject` | 平台控制台 |  |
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
| POST | `/v1/blindpay/webhooks` | 无 — `@Public()`，Svix 签名 |  |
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
| GET | `/v1/explorer/account` | 无，`@Public()`：explorer 自己的 bearer token，按客户端地址计预算 |  |
| GET | `/v1/health/liveness` | 无 — `@Public()` |  |
| GET | `/v1/health/readiness` | 无 — `@Public()` |  |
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
| GET | `/v1/liquidity-pools` | `liquidity:read`、`swaps:read` 之一 | ✓ |
| POST | `/v1/liquidity-pools/deposit` | `liquidity:write`、`swaps:write` 之一 | ✓ |
| GET | `/v1/liquidity-pools/operations` | `liquidity:read`、`swaps:read` 之一 |  |
| GET | `/v1/liquidity-pools/operations/{id}` | `liquidity:read`、`swaps:read` 之一 |  |
| POST | `/v1/liquidity-pools/operations/{id}/submit` | `liquidity:write`、`swaps:write` 之一 | ✓ |
| GET | `/v1/liquidity-pools/positions` | `liquidity:read`、`swaps:read` 之一 | ✓ |
| POST | `/v1/liquidity-pools/withdraw` | `liquidity:write`、`swaps:write` 之一 | ✓ |
| GET | `/v1/liquidity-pools/{poolId}` | `liquidity:read`、`swaps:read` 之一 | ✓ |
| GET | `/v1/defindex/vaults` | `liquidity:read`、`swaps:read` 之一 |  |
| GET | `/v1/defindex/vaults/{vault}` | `liquidity:read`、`swaps:read` 之一 |  |
| GET | `/v1/defindex/vaults/{vault}/balance` | `liquidity:read`、`swaps:read` 之一 |  |
| POST | `/v1/defindex/vaults/{vault}/deposit` | `liquidity:write`、`swaps:write` 之一 |  |
| POST | `/v1/defindex/vaults/{vault}/withdraw` | `liquidity:write`、`swaps:write` 之一 |  |
| POST | `/v1/defindex/submit` | `liquidity:write`、`swaps:write` 之一 |  |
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
| POST | `/v1/local-payments/webhooks` | 无：`@Public()`，由区域支付合作方签名；不在 OpenAPI 契约中 |  |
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
| POST | `/v1/onramp/p2p/webhooks` | 无：`@Public()`，由 P2P 市场签名；不在 OpenAPI 契约中 |  |
| GET | `/v1/onramp/transfer/account` | `onramp:read` | ✓ |
| POST | `/v1/onramp/transfer/account` | `onramp:write` | ✓ |
| POST | `/v1/onramp/transfer/webhooks` | 无：`@Public()`，由银行转账合作方签名；不在 OpenAPI 契约中 |  |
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
| GET | `/v1/payment-links/{id}` | 无 — `@Public()`，按客户端地址计预算 |  |
| POST | `/v1/payment-links/{id}/transaction` | 无：`@Public()`，按客户端地址计预算 |  |
| POST | `/v1/payment-links/{id}/events` | 无：`@Public()`，按客户端地址计预算 |  |
| GET | `/v1/payment-links/{id}/solana-pay` | 无：`@Public()`，按客户端地址计预算 |  |
| POST | `/v1/payment-links/{id}/solana-pay` | 无：`@Public()`，按客户端地址计预算 |  |
| GET | `/v1/payment-links/{id}/deposit-assets` | 无：`@Public()`，按客户端地址计预算 |  |
| POST | `/v1/payment-links/{id}/quote` | 无：`@Public()`，按客户端地址计预算 |  |
| POST | `/v1/payment-links/{id}/deposits` | 无：`@Public()`，按客户端地址计预算 |  |
| GET | `/v1/payment-links/{id}/deposits/{depositId}` | 无：`@Public()`，按客户端地址计预算 |  |
| POST | `/v1/payment-links/{id}/payer` | 无：`@Public()`，按客户端地址计预算 |  |
| GET | `/v1/payment-links/checkout-sessions/{id}` | 无：`@Public()`，按客户端地址计预算 |  |
| GET | `/v1/payment-links/fiat/{id}` | 无：`@Public()`，按客户端地址计预算 |  |
| POST | `/v1/payment-links/fiat/{id}/sessions` | 无：`@Public()`，按客户端地址计预算 |  |
| POST | `/v1/payment-links/fiat/{id}/direct/login` | 无：`@Public()`，按客户端地址计预算 |  |
| POST | `/v1/payment-links/fiat/{id}/direct/login/verify` | 无：`@Public()`，按客户端地址计预算 |  |
| GET | `/v1/payment-links/fiat/{id}/direct/kyc` | 无：`@Public()`，按客户端地址计预算 |  |
| POST | `/v1/payment-links/fiat/{id}/direct/kyc/details` | 无：`@Public()`，按客户端地址计预算 |  |
| POST | `/v1/payment-links/fiat/{id}/direct/kyc/phone` | 无：`@Public()`，按客户端地址计预算 |  |
| GET | `/v1/payment-links/fiat/{id}/direct/accounts` | 无：`@Public()`，按客户端地址计预算 |  |
| POST | `/v1/payment-links/fiat/{id}/direct/orders` | 无：`@Public()`，按客户端地址计预算 |  |
| GET | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}` | 无：`@Public()`，按客户端地址计预算 |  |
| POST | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}/paid` | 无：`@Public()`，按客户端地址计预算 |  |
| POST | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}/cancel` | 无：`@Public()`，按客户端地址计预算 |  |
| POST | `/v1/payment-links/fiat/{id}/transfers` | 无：`@Public()`，按客户端地址计预算 |  |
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
| GET | `/v1/protected-payment-links/{id}` | 无：`@Public()`，按客户端地址计预算 |  |
| POST | `/v1/protected-payment-links/{id}/approve` | 无：`@Public()`，按客户端地址计预算 |  |
| POST | `/v1/protected-payment-links/{id}/dispute` | 无：`@Public()`，按客户端地址计预算 |  |
| POST | `/v1/protected-payment-links/{id}/fund` | 无：`@Public()`，按客户端地址计预算 |  |
| POST | `/v1/protected-payment-links/{id}/release` | 无：`@Public()`，按客户端地址计预算 |  |
| POST | `/v1/protected-payment-links/{id}/submit` | 无：`@Public()`，按客户端地址计预算 |  |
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
| GET | `/v1/wallet-apps/jwks/{id}` | 无，`@Public()`，按客户端地址计预算 |  |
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
| GET | `/v1/zk-checkout/config` | 无，`@Public()`，按客户端地址计预算 |  |
| GET | `/v1/zk-checkout/{id}` | 无，`@Public()`，按客户端地址计预算 |  |
| POST | `/v1/zk-checkout/{id}/confirm` | 无，`@Public()`，按客户端地址计预算 |  |
| GET | `/v1/zk-payments` | `payments:read` |  |
| POST | `/v1/zk-payments` | `payments:write` |  |
| GET | `/v1/zk-payments/config` | `payments:read` |  |
| GET | `/v1/zk-payments/{id}` | `payments:read` |  |

### 错误响应

所有失败都返回相同的响应结构，其中 `code` 是稳定的、机器可读的部分——请基于它做分支判断，而不是基于 `message`，后者是描述性文字，措辞可能会调整：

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

该响应结构及完整的 `code` 枚举以 `ApiErrorBodyEntity` 的形式发布在 OpenAPI 规范中（来源：`src/common/errors/api-error.ts` 中的 `ApiErrorCode`）。每个操作只记录它实际可能返回的状态码，每个状态码为其可能携带的每个 `code` 各提供一个示例——真实的消息，以及与之匹配的 `statusCode` 和 `error`——因此 Swagger UI 和 Postman 导入显示的就是你真正会收到的响应体。**错误码一经发布便永不重命名**；可能会新增错误码，因此请把无法识别的错误码按其 HTTP 状态码处理。

少数错误码还会携带 `details`：一个关于该失败的机器可读信息对象，位于 `message` 与 `path` 之间；规范中该错误码的示例会展示它。目前只有 `easy_recovery_code_invalid` 携带它（`"details": { "attemptsLeft": 4 }`）。其他所有错误响应都没有 `details` 键。

几个容易混淆的错误码：

| 错误码 | 状态码 | 含义 |
| ---- | ------ | ----- |
| `insufficient_scope` | 403 | API key 缺少所需的 scope。请重新配置该 key |
| `account_disabled` | 403 | 运营人员停用了该法币账户。与 key 无关 |
| `gateway_required` | 403 | 请求并非经由 APISIX 到达 |
| `admin_console_only` | 403 | 该路由属于平台控制台（`/v1/admin`）。任何 API key 都无法调用 |
| `idempotency_conflict` | 409 | 该 `Idempotency-Key`（或支付意图的 memo）已经为一个*不同的*请求创建过资源。请重复原始请求，或改用新的 key |
| `kyc_state_invalid` | 409 | 非法的 KYC 状态转换——并非重复请求 |
| `operation_in_flight` | 409 | 一个与之冲突的操作仍在结算中 |
| `payload_expired` | 409 | 投递内容已超出保留期，无法重新发送 |
| `provider_unavailable` | 502/503/504 | BlindPay 或 Horizon 无法访问。请重试 |
| `misconfigured` | 503 | 服务端配置错误。重试无济于事 |

### 运行多个副本

APISIX 会在多个实例之间进行负载均衡，因此每个后台定时器都会在每个副本上运行。状态变更本身已经是安全的——每次变更都是一次带条件的 `updateMany` compare-and-swap——但重复执行会让对一个有速率限制的 API 的 Horizon 调用成倍增加。因此每个定时器都会获取一个 PostgreSQL **事务级咨询锁（advisory lock）**（`AdvisoryLockService`），当另一个副本持有该锁时就跳过本轮执行：

| 定时器 | 锁键 |
| ------------------------------ | ------------------------ |
| `SettlementObserverService`    | `SettlementObserver`     |
| `PaymentIntentObserverService`       | `PaymentIntentObserver`  |
| `RequestLogRetentionService`   | `RequestLogRetention`    |
| Webhook 投递清扫器             | `WebhookDeliverySweeper` |
| `RateLimitPruneService`        | `RateLimitPrune`         |
| `AliasChallengeSweeperService` | `AliasChallengeSweeper`  |

`pg_try_advisory_xact_lock` 从不阻塞，并且在事务结束时释放，即使发生崩溃或连接断开也是如此。与会话级锁不同，它在事务池模式的 PgBouncer 之后也能正常工作。

锁 id 定义在 `AdvisoryLockKey` 枚举中。不要给已有的 id 重新编号——滚动部署期间，新旧副本会拿到不同的锁——也不要复用已退役的 id。

**本地从同一份代码运行多个实例。** `npm run dev:local` 用同一个 `.env` 启动 api 和第二个副本；
`npm run dev:local -- recovery` 启动 api 和两台恢复服务器（A 在 `:3002`，B 在 `:3003`，testnet），
`-- all` 则启动全部四个。每个实例的差异只写在 `dev-instances.json` 中（被 git 忽略；首次运行时从
`dev-instances.example.json` 生成，并只生成一次每台恢复服务器的密钥——请妥善保留，这些密钥会派生出
链上的签名者）：其中的键会替换 `.env` 中的同名键，`""` 表示删除该键，嵌套对象表示前缀
（`{ "RECOVERY": { "ROLE": "a" } }` 即 `RECOVERY_ROLE=a`）。只有一个 watch 构建，输出到
`dist-local/`，因此不会与 `npm run dev` 争用 `dist/`——但它也会启动 api，所以二者择一运行。各副本
共享 `DATABASE_URL` 与密钥：没有任何按进程保存的状态。请把两者都加入 APISIX 的 upstream（developer
platform 的 `COSMOS_API_URL`，用逗号分隔，然后在那里运行 `npm run sync:route`）。

### 支付验证与链上观察器

支付只在一个地方（`StellarVerifierService`）根据 Stellar 网络进行确认：交易必须**成功**；必须包含一笔发往意图 `destination` 的**原生（XLM）支付**且**金额完全一致**；当意图带有 memo 时，必须带有**匹配的 memo**（`memo_type: id`）；并且其关闭时间**不得早于意图创建前一分钟**（`TX_CREATED_AT_SKEW_MS`）。正是这个时间下限，阻止了一笔条款相同的旧链上支付去结算一个新的意图。

有两条路径使用这同一条规则：

- **手动：** `POST /v1/payment-intents/:id/validate`，请求体为 `{ "txHash": "<64-hex>" }`。匹配时，意图被置为 `SUCCEEDED`（并保存 `txHash`），同时触发 `PAYMENT_INTENT_SUCCEEDED` webhook。链上失败的交易**只有在它确实是该意图自己的支付时**——memo、目标地址和资产均相同——才会把意图标记为 `FAILED`。其他任何交易，无论失败与否，都属于不匹配，状态保持不变，以便仍可提交正确的交易。通过 `PATCH /v1/payment-intents/:id` 上报的 `txHash` 永远不会单凭自己结算一个意图：它必须是一个 64 字符的十六进制哈希，会以小写形式存储，并且只在发起调用的消费者自己的意图范围内保持唯一（与该消费者另一个意图冲突时返回 `409 idempotency_conflict`）。
  在 Monad 和 Arc 上，失败的交易一律视为不匹配：它不带任何把它绑定到该意图的 memo 或 reference，因此永远不会把意图标记为 `FAILED`。
- **自动（常驻观察器）：** `PaymentIntentObserverService` 每隔 `OBSERVER_INTERVAL_MS` 轮询一次 Horizon，查找 `PENDING` 状态的意图——按上报的 `txHash`，或扫描发往目标地址的支付——并以同样的方式终结匹配的意图，因此状态会变化、事件会触发，**无需任何人调用 API**。每个周期对每个消费者最多处理 `OBSERVER_MAX_INTENTS_PER_CONSUMER`（10）个意图，且从不扫描已过期的意图，因此单个消费者无法拖慢其他所有人的结算。本地开发时可用 `OBSERVER_ENABLED=false` 关闭。

**过期检查会先查链。** 一个已超过生命周期的意图在被标记为 `EXPIRED` 之前会再验证一次：如果它的支付已经上链，就改为结算为 `SUCCEEDED`；如果无法连接 Horizon，就留给下一个周期处理。当该笔支付的哈希已经存在于同一个消费者的另一个意图上时，该意图会被置为过期，而不是无休止地重试。在过期*之后*才被验证的支付——无论是被观察器还是被 `validate`——仍会把一个 `EXPIRED` 的意图变为 `SUCCEEDED` 并触发 `PAYMENT_INTENT_SUCCEEDED`，因此请不要把 `EXPIRED` 当作最终状态。该扫描会回溯读取目标地址自意图创建以来的所有支付，最多 1,000 条（5 页，每页 200 条）；如果某个目标地址在一个意图的生命周期内收到的支付超过这个数量，请改用 `validate` 并携带哈希。

### API 请求日志的保留期

除 `/v1/health` 和 `/docs` 之外，每个入站请求都会由 `LoggingInterceptor` 追加到 `request_log`，并为仪表盘的 **API 日志**视图（`GET /v1/logs`）提供数据。每行包含路径、状态码、耗时，以及——如果存在——付款方的 `ip` / `userAgent`。

仪表盘流量（经过验证的 `X-Cosmos-Internal` 标记）会被**记录并打上标记**（`request_log.internal`），而不是被跳过，API 日志视图基于该列进行过滤，因此任何请求头都无法让流量不进入日志。

日志行**不会永久保留**。`RequestLogRetentionService` 通过定时器（`REQUEST_LOG_PRUNE_INTERVAL_MS`，默认 **1h**）删除早于 `REQUEST_LOG_RETENTION_DAYS`（默认 **30**）的行。每个周期以较小的 `REQUEST_LOG_PRUNE_BATCH_SIZE` 分块删除（默认 **1000**），并持续循环，直到积压清空或达到 `REQUEST_LOG_PRUNE_MAX_PER_CYCLE`（默认 **50000**），这样大量历史数据可以逐步清理完毕，而无需长时间持有表锁。设置 `REQUEST_LOG_RETENTION_DAYS=0` 可完全禁用清理（服务会在启动时记录这一点）。`(consumer, createdAt)` 上的复合索引可在数据量增长时保持仪表盘查询的速度。

### 客户端活动（钱包和仪表盘上报的内容）

`request_log` 只记录到达本服务的请求。它看不到在发送页面崩溃的钱包、被用户取消的签名，或在发出任何请求之前就出错的仪表盘页面，因此客户端会自行把这些事件上报到 `POST /v1/activity/events`。

- **批量发送。** 客户端先把事件排队再批量刷新，因此离线的钱包会在下次启动时发送它们。每个请求最多 `ACTIVITY_MAX_BATCH`（100）条。
- **可以安全重试。** 事件可以携带客户端自己的 `eventId`；`(consumerId, eventId)` 是唯一的，重复项会被跳过。响应会报告 `accepted` 和 `duplicates`。
- **归属由网关决定。** 行会写在 APISIX 认证过的消费者名下；请求体中没有对应的字段。
- **容忍有问题的 payload。** 过长的 `message` 会被截断，过大的 `props` 会被替换为 `{"_dropped": "props_too_large"}`，而不是拒绝整个批次。
- **时间戳会被钳制。** 当 `occurredAt` 比接收时间快五分钟以上或慢七天以上时，会被替换为接收时间。两个时间都会保留：`at`（客户端的时间）和 `receivedAt`。

读取这些数据：

| 路由 | Scope | 返回 |
| ----------------------- | ----------------- | -------------------------------------------------------------------- |
| `GET /v1/activity/events` | `activity:read` | 事件流，最新的在前。过滤条件：`source`、`level`、`category`、`type`（前缀）、`network`、`since`/`until` |
| `GET /v1/activity/summary` | `activity:read` | 按 level/source/category 的计数、最常见的事件类型、最常见的错误、会话、设备、按日序列 |

事件流上的 `level` 是一个**最低级别**，而不是精确匹配：`level=warn` 会返回警告*和*错误。

`activity_event` 保存 IP、user agent 以及客户端附加的任何内容，因此它由同一个任务、以与 `request_log` 相同的有界批次进行清理——`ACTIVITY_RETENTION_DAYS`，默认 **30**，设为 `0` 则永久保留事件。

### 平台指标（控制台的月度与年度数据）

网站分析只保留 30 天，上面两种日志也会被清理，因此平台自己的数据单独保存，用于月度和年度汇总：`PlatformMetricsJob`（默认开启，`PLATFORM_METRICS_ENABLED`）在 `platform_metric_daily` 中为每个 UTC 日、数据源、指标和维度保存一行。只保存聚合值：任何地址、哈希、consumer id 或 IP 都不会进入数据行、日志行或响应，也没有按转账记录的行。每次运行（`PLATFORM_METRICS_INTERVAL_MS`，15 分钟）补全刚结束的那一天；重新运行会写入相同的值，并且同一时间只有一个副本运行它（在 advisory lock `881_027` 下获取的租约）。失败或未配置的数据源绝不会阻止其他数据源。

| 数据源 | 指标 | 首次运行的起点 |
| ------ | ---- | -------------- |
| `prices` | XLM 的每日价格（Horizon 上对 Circle USDC 的成交）；SOL、ETH 和 BTC 从首次运行起 | 2026-01-01（XLM） |
| `payments`、`swaps`、`liquidity` | 创建的记录、按状态统计和已完成的记录；尝试和完成的 USD。`swaps` 包括 Stellar DEX、Solana 与 Monad、跨链兑换和 USDT0 | 2026-01-01；最近 7 天每天重新计算 |
| `checkout` | 按状态统计的 checkout 会话，只计数（金额由其支付链接承载） | 2026-01-01 |
| `fiat_ramps`、`p2p_ramps`、`protected_payments` | 与 `payments` 相同，由各自的原生插件在启用时注册（BlindPay 的金额以分为单位） | 2026-01-01 |
| `wallets` | 按 realm、方式和链统计的账户、备份、登记的地址、别名、wallet apps 及其用户、累计总数 | 2026-01-01 |
| `api`、`events` | 按状态类别和资源统计的请求、不同的 consumer、USDC 桥提交；按类型、平台和客户端统计的事件、不同的设备和会话 | 日志仍完整保留的最早一天 |
| `packages` | 每个已发布包的下载量 | 2026-01-01 |
| `web` | 每个 zone 的请求、页面浏览、访问、独立访客、字节数和威胁 | 套餐保留的范围（免费套餐为 30 天） |
| `stellar_wallets` | Cosmos 钱包在 Stellar 上转移的 USD、转账、操作、活跃钱包 | 2026-01-01 |

- **交易量是每一次尝试。** 在主网上，支付链接、兑换、出入金或受保护支付无论结果如何都计入 `attemptedUsd`，旁边的 `completedUsd` 是已完成的部分。测试网络只计数，从不估值。美元代币价值 1，且只按其合约识别（在 Stellar 上按代码和发行方）；币按当天存储的价格估值；其他一律计为 `unpriced`。记录类数据源会等到当天的 XLM 价格后再计算。
- **链上转移从 Horizon 逐个钱包读取**：Stellar 上的每个钱包账户和登记地址、`STELLAR_SWAP_FEE_WALLET` 和 `PLATFORM_METRICS_STELLAR_WALLETS`。计入支付、path payment（发送方）、账户创建、claimable balance、资金池存入与取出以及合约调用的资产变动；只对 Circle 的 USDC、USDT0 和 XLM 估值。两个 Cosmos 钱包之间的转账只计一次，金额为 0 的从不计入，来自外部且低于 0.01 USDC 或 USDT0（0.1 XLM）的入账转账视为粉尘。每个钱包有一个游标（以其地址的 SHA-256 为键），逐日推进；一次运行最多读取 1500 页、每页 200 个操作，页与页之间间隔 250 ms，因此大量回填需要多次运行。
- **日志在清理之前被统计。** 访问日志和活动的清理会等待作业尚未统计的那一天，最多 7 天（`RETENTION_HOLD_MAX_DAYS`）。已被清理切入的那一天会被跳过，绝不会被当作完整的一天保存。

读取数据（仅限平台控制台，有审计，不在 OpenAPI 契约中）：

| 路由 | 返回 |
| ---- | ---- |
| `GET /v1/admin/metrics/summary?period=2026-11` | 一个月（`YYYY-MM`）或一年（`YYYY`）及其上一期，以及每个数据源的进度（`coverage`）。已结束的时段会在其结束后的第一次运行中、在每个已启用的数据源都完成它后（最迟 3 天后）冻结到 `platform_metric_snapshot`，此后按冻结版本提供；`live=true` 会重新计算 |
| `GET /v1/admin/metrics/daily?source=payments&metric=attempted_usd&from=2026-11-01&to=2026-11-30` | 某个数据源的每日数据行，`metric` 可选，最多 1100 天 |

### Webhooks（通知集成方）

每个集成方（APISIX 消费者）可以注册一个或多个 webhook 端点。当支付意图发生变化时，平台会触发一个领域事件；**分发器（dispatcher）**会将其扇出到该消费者所有已启用、且订阅了该事件类型的端点（订阅为空 = 全部），记录每次尝试以便追溯，并按线性退避进行重试（`WEBHOOK_*` 环境变量）。

事件类型：`PAYMENT_INTENT_CREATED`、`PAYMENT_INTENT_UPDATED`、`PAYMENT_INTENT_SUCCEEDED`、`PAYMENT_INTENT_FAILED`、`PAYMENT_INTENT_CANCELLED`、`PAYMENT_INTENT_DELETED`、`SWAP_CREATED`、`SWAP_SUBMITTED`、`SWAP_SUCCEEDED`、`SWAP_FAILED`、`LIQUIDITY_CREATED`、`LIQUIDITY_SUBMITTED`、`LIQUIDITY_SUCCEEDED`、`LIQUIDITY_FAILED`、`CROSS_CHAIN_SWAP_CREATED`、`CROSS_CHAIN_SWAP_UPDATED`、`CROSS_CHAIN_SWAP_SUCCEEDED`、`CROSS_CHAIN_SWAP_REFUNDED`、`CROSS_CHAIN_SWAP_FAILED`、`CROSS_CHAIN_SWAP_EXPIRED`，以及来自 BlindPay 的 `RECEIVER_UPDATED`、`PAYIN_CREATED`、`PAYIN_UPDATED`、`PAYIN_COMPLETED`、`PAYOUT_CREATED`、`PAYOUT_UPDATED` 和 `PAYOUT_COMPLETED`，以及 `ZK_PAYMENT_SUCCEEDED`，还有受保护付款的 `PROTECTED_PAYMENT_CREATED`、`PROTECTED_PAYMENT_FUNDED`、`PROTECTED_PAYMENT_SHIPPED`、`PROTECTED_PAYMENT_APPROVED`、`PROTECTED_PAYMENT_RELEASED`、`PROTECTED_PAYMENT_DISPUTED`、`PROTECTED_PAYMENT_RESOLVED`、`PROTECTED_PAYMENT_DEADLINE_PASSED`、`PROTECTED_PAYMENT_EXPIRED` 和 `PROTECTED_PAYMENT_CANCELLED`，以及 checkout sessions 的 `CHECKOUT_SESSION_COMPLETED` 和 `CHECKOUT_SESSION_EXPIRED`。权威列表是 `prisma/schema.prisma` 中的 `WebhookEventType` 枚举。

**来自 BlindPay 的事件体。** `RECEIVER_UPDATED` / `PAYIN_*` / `PAYOUT_*` 只携带标识和状态——id、状态、金额、支付通道——绝不包含个人数据。服务商对象不会被转发，因为 receiver 的 payload 是一份完整的 KYC 档案，而订阅事件只需要 `webhooks:write`。请使用持有 `kyc:read` / `onramp:read` / `offramp:read` 的 key 通过 API 获取详细信息。字段白名单见 `src/native-plugins/blindpay/blindpay-event-redaction.ts`。

投递通过 NestJS `EventEmitter2`（`webhook.event`）解耦，因此发出通知永远不会阻塞触发它的 API 请求。

**出站目标策略（SSRF）：** 端点必须使用 `https`，且只能解析到公网地址。注册时会拒绝回环地址、RFC1918 私有地址段、链路本地地址（`169.254.0.0/16`，包括云元数据地址 `169.254.169.254`）以及已知的元数据主机名。**所有取决于主机的拒绝都给出同一个答复**——「该主机不是允许的目标」——原因只写进日志：如果能区分「这里解析不到」「解析到 `10.0.4.7`」和「解析到元数据服务」，任何能注册端点的人就能一个 URL 一个 URL 地把本服务所在的网络摸清楚。格式错误的 URL、非 https 协议、内嵌凭证或缺少主机仍会准确说明问题所在：它们描述的是发来的字符串，而不是这张网络。每次投递之前会立即再次执行同样的检查（注册之后 DNS 可能发生变化）。HTTP 客户端使用 `redirect: manual`（从不跟随 `3xx`）、来自环境变量的连接/读取超时，以及响应体大小上限。

| 变量 | 默认值 | 含义 |
| -------- | ------- | ------- |
| `WEBHOOK_CONNECT_TIMEOUT_MS` | `3000` | 连接时间预算（AbortSignal 超时的一部分） |
| `WEBHOOK_READ_TIMEOUT_MS` | `5000` | 读取时间预算（AbortSignal 超时的一部分） |
| `WEBHOOK_MAX_RESPONSE_BYTES` | `65536` | 读取响应体的字节上限 |
| `WEBHOOK_TIMEOUT_MS` | `5000` | 未设置拆分超时时使用的旧版回退值 |
| `WEBHOOK_MAX_ATTEMPTS` / `WEBHOOK_BACKOFF_MS` | `3` / `2000` | 进程内重试循环，按每次投递尝试计 |
| `WEBHOOK_SWEEP_ENABLED` | `true` | 恢复因崩溃而滞留的投递。事故开关——当某个集成方的服务正在崩溃时，设为 `false` 可停止向其重新投递 |
| `WEBHOOK_SWEEP_INTERVAL_MS` | `60000` | 副本尝试清扫的频率（每个周期只有一个副本胜出） |
| `WEBHOOK_PAYLOAD_RETENTION_DAYS` | `30` | 超过该期限后，已结束投递的存储内容会被替换为脱敏标记。`0` 表示永久保留 |

**一次投递最多可被尝试 9 次，而不是 3 次。** `WEBHOOK_MAX_ATTEMPTS` 限制的是一次进程内重试循环。随后清扫器会接手总尝试次数仍低于 `WEBHOOK_MAX_ATTEMPTS × 3` 的投递，这些尝试分散在数小时内，因此因 pod 重启而中断的投递不会丢失。

**重新投递只在保留期内有效。** 超过 `WEBHOOK_PAYLOAD_RETENTION_DAYS` 后，存储的内容会被清除（投递日志会保留）。清扫器会跳过这些行，`POST /v1/webhooks/:id/deliveries/:id/redeliver` 会返回 `409 payload_expired`。

**接收 webhook。** 任何 `2xx` 都视为确认。请在 `WEBHOOK_READ_TIMEOUT_MS`（默认 5s）内响应。不保证顺序，因此请通过 API 进行对账。基于事件 `id` 去重；重新投递会复用原始 `id`（至少一次投递）。

**迁移现有端点：** 部署后运行

```bash
npm run webhooks:audit-destinations
```

不安全的行会被设置为 `destinationBlocked=true` 和 `enabled=false`。集成方可以通过 `PATCH /v1/webhooks/:id` `{ "url": "https://…" }` 修正 URL（校验会再次执行并清除该标记），或者在 DNS 解析为公网地址后重新启用。

**Payload**（发送到集成方 URL 的 POST 请求体）：

```jsonc
{
  "id": "evt_...",                 // stable event id (use for idempotency)
  "type": "PAYMENT_INTENT_SUCCEEDED",
  "createdAt": "2026-...",
  "data": { /* the payment intent */ }
}
```

**请求头**：

- `X-Cosmos-Signature: t=<unixSeconds>,v1=<hexHmacSha256>` — 使用端点的 `whsec_...` 密钥对 `${t}.${rawBody}` 计算的 HMAC-SHA256。
- `X-Cosmos-Event`、`X-Cosmos-Event-Id`、`X-Cosmos-Delivery`。

**验证签名（集成方侧）：**

```ts
import { createHmac, timingSafeEqual } from 'node:crypto';

function verify(rawBody: string, header: string, secret: string): boolean {
  const [t, v1] = header.split(',').map((p) => p.split('=')[1]);
  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
}
```

签名密钥只在 `POST /webhooks`（以及 `rotate-secret`）时返回**一次**；列表/详情响应中永远不会包含它。每次尝试都会被存储（`webhook_delivery`），包含状态、尝试次数、响应码和错误——可通过 `GET /webhooks/:id/deliveries` 查询，并用 `redeliver` 路由重新发送。

列表、详情和更新只返回已发布的端点字段，创建和 `rotate-secret` 会额外带上 `secret`。除此之外的任何内容都不会离开本服务——包括 `consumerId`，以及此前一次宽限期轮换写入的 `previousSecret` / `previousSecretExpiresAt` 两列。

**`ping` 和 `redeliver` 都有速率限制**，按消费者和客户端地址计算：`POST /v1/webhooks/:id/ping` 每 10 分钟 20 次，`POST /v1/webhooks/:id/deliveries/:deliveryId/redeliver` 每 10 分钟 30 次（`429 rate_limited`）。两者都会让本服务向你选择的 URL 发送已签名的请求，而 `redeliver` 会在这一次请求内运行完整的重试循环。面对大量积压时，请让清扫器去重试，而不是逐条手动重新投递。

### OpenAPI / Swagger

**安全提示：** `GET /docs`、`/docs/json` 和 `/docs/yaml` 以 **Express 中间件**的形式挂载，而不是 Nest controller，因此它们**不会**经过 `ApisixGuard` 或 `PermissionsGuard`——任何能访问服务端口的人都可以获取规范。在生产环境中，文档**默认关闭**（`NODE_ENV=production` 且未设置 `SWAGGER_ENABLED`）。只在受信任的网络中设置 `SWAGGER_ENABLED=true`。

将规范导出为文件——不需要数据库，也不需要真实的网关密钥：

```bash
npm run openapi:generate
# writes openapi/openapi.json and openapi/openapi.yaml
```

CI 会重新生成这两个已提交的文件，并拒绝任何偏差。提交 controller 或 DTO 的变更之前，请运行同样的检查：

```bash
npm run openapi:check
```

规范中的路径已经包含版本（`/v1/...`）。若要在规范的 `servers` 中设置网关主机，请在生成之前设置 `OPENAPI_SERVER_URL`：

```bash
OPENAPI_SERVER_URL=https://gateway.example.com npm run openapi:generate
```

**在 Postman 中使用。** 导入 `openapi/openapi.json`，或从运行中的服务导入 `http://localhost:3000/docs/json`。规范提供两个服务器和两种安全要求；只选其一的工具会取各自列表中的第一项：

| 调用方式 | 服务器 | 认证 |
| -------- | ------ | ---- |
| 直接调用本服务（本地开发） | `http://localhost:{port}`（`port` 默认为 `3000`） | `X-Gateway-Secret` **和** `X-Consumer-Username`，同时提供 |
| 通过 APISIX 网关 | `OPENAPI_SERVER_URL`，设置后排在第一位 | `Authorization: Bearer <api key>` |

提交到仓库的规范是在未设置 `OPENAPI_SERVER_URL` 的情况下生成的，因此默认使用直连的请求头组合；设置该变量后生成，可得到默认走网关的集合。Postman 每个请求只保存一个 API key：如果导入后只配置了 `X-Gateway-Secret`，请把 `X-Consumer-Username` 添加为集合级请求头。健康探针以 `security: []` 发布。

每个操作都带有说明其性质的厂商扩展：`x-cosmos-rate-limit`（其配额：可能返回 `429`）、`x-cosmos-upstream`（它调用的服务类型，从不写出其名称：可能返回 `502`/`503`/`504`）、`x-cosmos-public`、`x-cosmos-public-key`，以及 `x-cosmos-scopes` / `x-cosmos-scopes-any`（其 API key 必须持有的 scope，全部 / 其中之一，由 `@RequirePermissions` / `@RequireAnyPermission` 发布）。在每个需要 API key 的路由上，写在其 `@ApiOperation` 中的 description 都以一句由这些 scope 和 `x-cosmos-public-key` 生成的话结尾，因此契约绝不会写出 guard 并不检查的 scope。

`npm run openapi:generate` 会拒绝写出以下规范：某个操作没有 summary 或没有 description、某个操作使用的 tag 没有 description、任何文本含有破折号（em dash；开发者平台会把本契约同步到其文档中，而文档不允许出现任何破折号）、某个失败响应没有响应体或示例、某个示例的 `statusCode` 与其所记录的状态码不一致，或没有配额的路由上出现了 `429`。每次新增或修改路由时，请阅读其重新生成的操作（参见 `CLAUDE.md`）。

### 创建支付意图 — 两种 SEP-7 操作，两个端点

根据 [SEP-7](https://stellar.org/protocol/sep-7)，`tx` 和 `pay` 操作接受**不同的参数**并产生**不同的响应**，因此各自拥有独立的端点、DTO 和响应 schema。本服务不持有任何密钥——它只为客户端的钱包组装请求（返回 `uri` + `qr`，`tx` 还会返回 `xdr`）。省略 `assetCode`（或其值为 `XLM`/`native`）时，资产默认为**原生 XLM**；其他任何资产都需要 `assetIssuer`。

**网络由网关转发的 API key 类型决定**：`prod` key → public（主网），`dev` key → testnet。`STELLAR_NETWORK` 只是没有网关的本地开发环境中的回退值。每个意图都会存储自己的网络，所有 Horizon 调用（构建、验证、观察器）都以该网络为目标。意图保存在 `payment_intent` 表中，并限定在发起调用的消费者范围内：`PENDING → SUBMITTED → SUCCEEDED/FAILED/CANCELLED/EXPIRED`。唯一能走出终态的路径是 `EXPIRED → SUCCEEDED`，当支付在链上得到验证时。

**memo 是必需的 `MEMO_ID`**——它在链上标识这笔支付，并让创建操作具备**幂等性**：`(consumer, memo)` 是唯一的，因此使用相同的 memo **且相同的条款**再次创建会返回原来的意图。相同的 memo 搭配任何不同的条款——类型（kind）、网络、目标地址、金额、资产、`msg`、`callback`，或 `tx` 的 `source`——都会返回 `409 idempotency_conflict`，且该错误不会透露已存储意图的任何信息。这一点在共享公共 key 下尤为重要，因为所有匿名钱包都是同一个消费者。两个构建路由共用按消费者和客户端地址计算的**每分钟 30 次调用**预算（`429 rate_limited`）：它们都要从 Horizon 读取付款人账户并写入一行记录，而在共享公共 key 下，地址是区分不同匿名钱包的唯一依据。如果不传 `memo`，会随机生成一个 uint64。

**收银页设计。** 两个构建路由都接受可选的 `checkoutTheme`，即托管收银页（`https://payments.cosmospay.lat/<id>`）展示该意图所用的设计：`classic`（默认）、`split`、`ticket` 或 `card`（`src/payment-intents/payment-intents.constants.ts` 中的 `CHECKOUT_THEMES`）。其他任何值都会返回 `400 validation_failed`。`PATCH /v1/payment-intents/{id}` 可以在任何状态下修改它，包括终态，因为它不改变支付的任何内容。每个响应都会给出设计：未存储设计的意图——包括该字段出现之前创建的所有意图——返回 `classic`。它不属于重试时比较的条款，因此带着另一个 `checkoutTheme` 的重试会返回已存储的意图及其已存储的设计；要修改它，请使用 `PATCH`。

**`POST /v1/payment-intents/tx`** — 付款方（`source`）已知，因此我们构建未签名的 `TransactionEnvelope` 和一个 `web+stellar:tx?xdr=...` URI。
对于发行资产，`destination` 必须已经信任它：付款方签署这个信封，而目标方什么都不签，所以 trustline 无法放进去；构建步骤会返回 `400 trustline_missing`，而不是交给付款方一笔会在链上失败的付款。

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

**`POST /v1/payment-intents/pay`** — 没有 source，因此我们只返回一个 `web+stellar:pay?destination=...` URI（由钱包选择源资产/路径）。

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

`tx` 响应示例：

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

网络/Horizon/手续费/超时通过 `STELLAR_*` 环境变量配置（见 `.env.example`）。出于安全考虑，默认使用 **testnet**——设置 `STELLAR_NETWORK=public` 以使用主网（真实资金）。

### Solana 与 Monad 上的支付意图

`POST /v1/payment-intents/pay` 接受可选的 `chain`：`stellar`（默认）、`solana` 或
`monad`。不带该字段的请求就是上文的 Stellar 请求。网络层级仍由 API 密钥决定——`prod`
密钥对应 Solana mainnet-beta 和 Monad mainnet（chain id 143），`dev` 密钥对应 Solana
devnet 和 Monad testnet（10143）——所有链上的 `network` 都存为 `public` / `testnet`。
`POST /v1/payment-intents/tx` 仍仅限 Stellar：SEP-7 `tx` 是 Stellar 交易信封。

| | Stellar | Solana | Monad |
| --- | --- | --- | --- |
| 链接（`uri`） | SEP-7 `web+stellar:pay` | Solana Pay `solana:<recipient>?…` | EIP-681 `ethereum:<payee>@143?…` |
| 原生币（不传 `assetCode`） | XLM | SOL | MON |
| 代币（`assetCode` + `assetIssuer`） | 发行账户 | SPL mint | ERC-20 合约 |
| 如何找到付款 | `MEMO_ID` | 每个意图新生成的 `reference` 密钥（`chainReference`） | 意图专属的充值地址（有 relayer 时）；否则为目标地址 + 精确金额 |
| 观察器 | 向目标地址的付款 | reference 密钥的签名 | 充值地址的余额，含原生 MON（有 relayer 时）；否则为代币的 `Transfer` 日志 |
| `amount` | 可选 | 可选 | 有 relayer 时可选，否则必填 |
| `msg` / `callback` | 都支持 | `msg`（Solana Pay `message`） | 都不支持 |
| `validate` / `PATCH` 的 `txHash` | 64 位 hex | base58 签名 | `0x` + 64 位 hex |

- **memo 仍是幂等键**，且 `chain` 是重放必须一致的条件之一：Stellar 上的 memo `42` 与
  Solana 上的 memo `42` 是不同的付款（`409 idempotency_conflict`）。在 Solana 上，memo
  还会由 SPL Memo 程序写到链上。
- **保存意图前会向链解析代币**——SPL mint 的精度（Token 或 Token-2022 程序）、ERC-20 的
  `decimals()`。不是代币的地址返回 `400 validation_failed`；小数位多于代币精度的金额返回
  `400 invalid_amount`。
- **Monad 付款不带 memo。** EIP-681 没有供钱包填入意图 id 的字段，因此 Monad 意图按它支付
  的内容识别：目标地址、代币和精确金额，且在创建区块或之后。对同一目标地址的并发意图请使用
  **不同的金额**。**原生 MON** 付款不产生日志，观察器无法自行找到：请用
  `POST /v1/payment-intents/{id}/validate` 和交易哈希完成结算。ERC-20 付款由观察器查找，
  每次调用 `MONAD_LOG_BLOCK_RANGE` 个区块、每个意图每轮最多五次调用，并从上次停止处继续
  （`chainCursor`）。
- **充值地址（配置 `MONAD_RELAYER_PRIVATE_KEY` 时）。** 每个 Monad 意图都有自己的地址，
  链接付款到该地址而不是商户：它是 `contracts/PaymentForwarder.sol` 通过确定性部署代理
  （`0x4e59…956c`，Monad mainnet 和 testnet 上均已存在）得到的 `CREATE2` 地址，其初始化
  代码固定了商户、资产、relayer 及其手续费。地址本身就是承诺——任何人（包括本服务）都
  无法在该地址部署向他人付款的代码——因此本服务不持有资金的任何密钥。充值转发器监控该
  地址的余额（含原生 MON，无需日志）；余额覆盖意图金额后（开放金额意图为高于手续费的
  任意金额），relayer 部署转发合约，其构造函数把手续费付给 relayer、其余付给商户，意图
  以这笔交易结算。手续费在创建意图时确定，并以 `networkFee` 显示：MON 为按当前价格计算的
  转发 gas 预算加 25%；代币为运营方在 `MONAD_DEPOSIT_TOKEN_FEES` 中的配置，未配置则为零
  （由 relayer 承担 gas）。会被手续费吞掉的金额返回 `400 invalid_amount`。意图过期或取消
  后才到账的资金仍会转发给商户，付款方也可以用 `validate` 和自己的交易哈希提前结算。forwarder 部署后，之后到账的余额只有值得 relayer 付出的 gas 时才会被 flush：高于该充值自身的手续费，或对没有手续费的代币而言达到意图的完整金额（开放金额永不）；小额余额留在 forwarder 中，任何人都可以调用 `flush` / `flushToken`，且只会付给商户。
  relayer 密钥只存放 gas 资金：请适度充值并设置余额告警。字节码已提交
  （`src/evm/payment-forwarder.artifact.ts`），有一个 spec 会重新编译源码进行比对；所有
  充值地址都依赖它，只要旧地址仍可能收到资金，就绝不要修改它。
- **信任 RPC 节点前会先校验**：在首次读取某个层级前，服务会将节点的 genesis hash
  （Solana）或 `eth_chainId`（Monad）与该链比较；当 mainnet URL 指向测试网时返回
  `503 misconfigured`。默认使用公共 RPC，速率限制很严——生产环境请将
  `SOLANA_RPC_URL_MAINNET` 和 `MONAD_RPC_URL_MAINNET` 设为服务商的端点。
- **兑换、流动性池和 DeFindex 仍仅限 Stellar。**

```jsonc
// POST /v1/payment-intents/pay — Solana 上的 USDC
{ "chain": "solana", "destination": "<base58>", "amount": "25.5",
  "assetCode": "USDC", "assetIssuer": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" }
// response → { chain: "solana", uri: "solana:<base58>?amount=25.5&spl-token=…&reference=…&memo=…", chainReference, qr, … }
```

### Arc 上的支付链接

`chain: "arc"` 是 Arc，Circle 的 EVM 链，其 gas 以 USDC 支付，像 Monad 一样原生结算。`prod` 密钥访问 Arc 主网（chain id 5042），`dev` 密钥访问 Arc Testnet（5042002），`network` 存为 `public` / `testnet`。跨链路由不覆盖 Arc（它没有列出任何 Arc 代币），因此 Arc 链接只能在 Arc 上支付（`crossChainPayment` 始终为 false），Arc 也没有兑换路由：`/v1/swaps` 和 `/v1/cross-chain-swaps` 拒绝 `arc`（`400 validation_failed`）。其余一切与 Monad 相同：EIP-681 链接、观察器、带 `0x` + 64 位十六进制哈希的 `validate` / `PATCH`、配置 relayer 时的充值地址、通过充值地址收取的商户手续费、客户钱包、别名和钱包登录（EIP-191）、`GET /v1/payment-intents/networks`，以及浏览器链接（`https://explorer.arc.io`、`https://explorer.testnet.arc.io`）。

- **USDC 通过其 ERC-20 接口收款。** Arc 的原生币是 USDC：作为原生币有 18 位小数，通过位于 `0x3600000000000000000000000000000000000000` 的 ERC-20 有 6 位，两者背后是同一个余额。Arc 链接从不直接收取原生币：省略资产、`native` 和 `USDC` 都会把该合约存为 `assetIssuer`，并带上 `asset: "USDC"` 和 `assetDecimals: 6`，因此金额最多 6 位小数，链接为 `ethereum:0x3600000000000000000000000000000000000000@5042/transfer?address=<payee>&uint256=<amount in 6 decimals>`。`EURC` 也是预设，每个层级各有自己的合约。其他任何 ERC-20 都通过 `assetIssuer` 指定，并像在 Monad 上一样在 Arc 上读取其 `decimals()`。
- **两种付款方式都能结算，且任何付款都不会被计算两次。** 付款人的钱包可以把 USDC 作为 ERC-20 发送，也可以作为普通的价值转账发送：两者移动的是同一个余额。Arc 通过其系统发射器（`0xffff…fffe`，EIP-7708）以 18 位小数为每一笔 USDC 移动记录一次日志，ERC-20 转账还会由代币再以 6 位小数记录一次。验证器和观察器只读取发射器的日志，并截断为 6 位小数（低于一个 micro-USDC 的零头会被舍弃，与 `balanceOf` 相同），因此观察器也能找到价值转账，同一笔转账的两条日志永远不会被同时计算。EURC 和其他代币从其自身的 `Transfer` 日志读取。
- **Arc 链接需要充值地址。** 没有 `ARC_RELAYER_PRIVATE_KEY` 时，Arc 上的链接会被拒绝（`400 network_unsupported`，在询问任何节点之前），`GET /v1/payment-intents/networks` 在两个层级都将 Arc 报告为 `available: false` 并附上原因。直接付款给商户的链接只能通过目标地址、资产和精确金额识别，因此一位客户的付款可能结算另一笔金额相同、更早的意图，其他账户也可以按某商户的地址和价格创建意图，按先到先得抢走其付款：Monad 保留这种模式，Arc 永远没有。配置该密钥后，每个 Arc 链接都有自己的充值地址（包括开放金额和商户手续费），由与 Monad 相同的 `contracts/PaymentForwarder.sol` 和 `PaymentSplitForwarder.sol` 转发。确定性部署代理已部署在 Arc 主网和测试网上，因此每个充值地址都是各自的 `CREATE2` 部署，无需事先部署任何合约。
- **Relayer 的手续费以 USDC 计。** Arc 上的 gas 以 USDC 支付，因此 USDC 充值的 `networkFee` 按原生 MON 的方式定价：转发的 gas 预算（520k）乘以当前 gas 价格再加 25%，以 6 位小数表示（25 gwei 时为 0.01625 USDC），除非 `ARC_DEPOSIT_TOKEN_FEES` 为其指定了手续费。EURC 和其他代币只收取已配置的手续费。Relayer 的出价从不低于 Arc 的 20 gwei 下限（低于该下限的交易会被 Arc 静默丢弃，不返回任何错误），报价的手续费也从不低于该下限，无论节点的 `eth_gasPrice` 返回什么。
- **打包即最终确认。** 交易在其区块中即为最终状态，因此一次确认即可结算；区块时间戳的精度为一秒，可能重复，观察器按区块号排序。
- **运维。** 无需部署任何东西。要开启充值地址，请生成一个新密钥（绝不能是 Monad relayer 或沙盒金库的密钥：启动时两者都会被拒绝），设置 `ARC_RELAYER_PRIVATE_KEY`，并在它服务的每个层级向其地址转入 USDC：一次转发需要约 0.03 USDC 的可用余额（45 gwei 下的 gas 上限），实际花费约 0.012，因此 5 USDC 足够数百次转发。测试 USDC 可从 `https://faucet.circle.com` 获取。请对余额设置告警，而不是过量充值。没有该密钥时，Arc 链接会被拒绝，网络目录将 Arc 报告为不可用。公共 RPC 是默认值（`ARC_RPC_URL_MAINNET`、`ARC_RPC_URL_TESTNET`），每个节点在被信任前都会对照 Arc 的 chain id 进行校验。

### 支付链接：托管收银页背后的公开读取

`GET /v1/payment-links/{id}` 按 id 向没有 API key、也没有网关密钥的调用方（`@Public()`）返回一个支付意图。位于 `https://payments.cosmospay.lat/<id>` 的收银页读取它，用来展示金额、资产和网络、付款地址、链接及其二维码，并轮询状态直到付款结算。响应（契约中的 `PublicPaymentLinkEntity`）有自己的结构，并不是去掉若干字段的所有者版 `GET /v1/payment-intents/{id}`：它逐字段构建（`toPublicPaymentLink`），因此之后加到 `payment_intent` 的列，在有人有意添加之前不会在这里公开。

- **id 本身就是访问权限。** 任何持有链接的人都可以在这里读取它，无论它属于哪个租户——这正是支付链接的含义。从未存在过的 id 和已删除的意图，得到的都是所有者读取时同样的 `404 not_found`。
- **永不返回：** 所属 consumer、付款方的 `source`、交易信封（`xdr`）、商户的 `reference` 和 `callback`、状态历史，以及付款方向存款地址付款时商户自己的地址。不过 `uri` 是原样的链接，因此 SEP-7 链接仍会带着商户设置的 `callback`，`tx` 链接仍带着未签名的信封——这正是付款方钱包从二维码读到的内容。切勿在 `callback` URL 中放入任何密钥。
- **`payTo` 就是 `uri` 里的地址**（`src/payment-intents/pay-to.ts` 中的 `PAY_TO`，也是 Monad 校验器核对付款所用的同一规则）：在 Stellar 和 Solana 上是商户的账户——绝不是 Solana Pay 的 reference key——在启用中继（relayer）的 Monad 上是该意图的存款地址，它会把资金扣除 `networkFee` 后转给商户。
- **`checkoutTheme` 是要渲染的设计**——`classic`、`split`、`ticket` 或 `card`，即商户在创建时或通过 `PATCH` 设定的值——且永远不为 `null`：未指定设计的意图返回 `classic`。页面遇到尚不认识的值时也应渲染 `classic`；新设计会加入这个列表。
- **状态是实时的，且 `EXPIRED` 不是终态。** 每个响应都带 `Cache-Control: no-store`。超过 `expiresAt` 仍未支付的意图，在观察器将其过期之前显示为 `PENDING`；之后才验证的付款仍会把 `EXPIRED` 变为 `SUCCEEDED`，所以页面遇到已过期的链接应放慢频率继续轮询，而不是停止。
- **每个客户端地址每分钟 60 次读取**（`PAYMENT_LINK_READ_RATE_LIMIT`；IPv6 调用方按 /64 计），超出后返回带 `Retry-After` 的 `429 rate_limited`。每 5 秒轮询一次的页面消耗 12 次。地址就是全部的键，因此页面必须从付款方的浏览器发起调用：代理这些读取或在服务端渲染它们的服务器，会把所有付款方放进它唯一的一个桶里。
- **id 难以猜测，但不是秘密。** id 是 Prisma 的 `cuid()`（v1）：毫秒时间戳、计数器、主机指纹，以及来自 `Math.random()` 的约 41 位随机数，而 `Math.random()` 并非密码学生成器。在这一预算下盲猜一个 id 不可行；但仍应把链接视为付款方与商户之间的私有信息，而不是访问凭证。
- **部署：** 从 APISIX 的无 key 路由（不带 `key-auth`）提供 `/v1/payment-links/*`，与 `/v1/public-key` 一样，否则页面会收到 `401`。本服务在该路径上不发送任何 CORS 头，因此该路由的 CORS 插件必须允许来自收银页源站的 `GET`，并暴露 `Retry-After` 和 `ratelimit-*`；否则浏览器会丢弃每个响应。

### 所有网络上的支付链接，可从任意网络付款

`POST /v1/payment-intents/pay` 的 `chain` 取自跨链 swap 可达的网络列表（`PAYMENT_NETWORKS`，即 `CROSS_CHAIN_NETWORK_IDS`：35 个网络）。Stellar、Solana 和 Monad 保留各自的钱包链接和 observer。在其他任何网络上，链接就是托管 checkout，付款方从不直接向商户付款：checkout 询问付款方用哪个网络和资产付款，以及该网络上的退款地址，`POST /v1/payment-links/{id}/deposits` 返回跨链路由专为这一笔付款生成的充值地址（表 `payment_deposit`）。路由按链接资产向商户支付链接的准确金额（精确输出报价），`PaymentDepositObserverService` 根据路由的报告结算 intent，以付款交易作为 `txHash`，并在 `paidFrom` 中记录所发送的内容。没有新的链索引器：充值像跨链 swap 一样被跟踪。

- **测试网上走沙盒。** 该路由没有测试网，因此 `dev` 密钥的链接在沙盒（下一节）覆盖的网络上由沙盒结算，其他网络得到 `400 network_unsupported`。资产必须是路由在该网络上交易的资产（`GET /v1/cross-chain-swaps/assets`）：用其符号指定，或在 `assetIssuer` 中用其 `contract` 指定。
- **开放金额。** 所有网络都接受没有 `amount` 的链接：付款方在 checkout 中输入金额，报价和充值都带上它（`amount`），充值正好支付该金额。
- **这些网络上的商户手续费以路由自身的应用费用方式收取**（其多收款方支持）：`merchantFee.wallet` 是路由内的账户（NEAR 账户 id，或以小写存储的 EVM 地址），以付款方发送的资产、按充值的整数基点记入。商户收到链接金额；`paidBy: recipient` 时为金额减去手续费。路由只向一个链上收款方付款，因此手续费不会发送到链接所在网络的地址；手续费账户从路由中提取。
- **Stellar、Solana 和 Monad 上的链接也可从其他网络付款**，前提是在主网且没有商户手续费（这些链上的手续费在链上拆分），有无金额均可（公开读取中的 `crossChainPayment`）。没有充值地址的 Monad 链接不行：其 observer 通过商户地址上的金额识别付款，而路由的付款也会到达该地址。
- **佣金。** 从其他网络付款时，会在链接金额之外向 `NEAR_INTENTS_FEE_RECIPIENT` 支付套餐的 swap 佣金（`X-Plan-Swap-Fee-Bps`）：商户收到链接金额，费用由付款方的充值承担。费率在创建链接时读取（`crossChainFeeBps`），因为充值路由不需要密钥。费率没有收款方时，新网络上的链接会被拒绝（`503 misconfigured`）；在 Stellar、Solana 和 Monad 上，链接创建时不支持从其他网络付款。
- **无需密钥且有边界。** 充值路由是 `/v1/payment-links/{id}` 下的 `@Public()` 路由，即网关已有的无密钥路由：链接 id 就是凭证。充值只向链接的收款地址支付其金额，只退款到 `refundTo`；同一客户端再次请求同一资产和退款地址时，会拿回它已打开的充值。每个客户端（一个 IPv4 地址或一个 IPv6 /48，仅以 HMAC 形式存储）在每个链接上最多有 `PAYMENT_DEPOSIT_MAX_OPEN_PER_CLIENT`（2）个未完成充值（`409`），因此持有链接的人无法占用其他付款方的名额；每个链接每 `PAYMENT_DEPOSIT_LINK_WINDOW_MS`（5 分钟）从所有客户端接受 `PAYMENT_DEPOSIT_LINK_BUDGET`（20）个新充值，这是一个会回补的预算，超出时返回 `429` 和 `Retry-After`，而不是可能把付款方挡在外面的未完成充值计数。超过期限仍未付款的充值不计入任何限制。名额在实时报价之前于链接的 advisory lock 下预留（`payment_deposit_reservation`），因此并发请求无法同时通过计数。按客户端地址计预算：`payment-links:deposit-assets`（每分钟 30）、`payment-links:quote`（30）、`payment-links:deposits`（10）、`payment-links:deposit-read`（60）。 商户可以为单个链接提高这两项（创建时或通过 `PATCH` 设置 `depositLimits`），上限为每个付款方 `PAYMENT_DEPOSIT_MAX_OPEN_PER_CLIENT_CEILING`（10）、每个窗口 `PAYMENT_DEPOSIT_LINK_BUDGET_CEILING`（200），由本服务校验。
- **最低金额。** 路由有各自的最低金额，且会随时间变化。`GET /v1/payment-intents/{id}/route-check` 按链接金额对主要来源（`PAYMENT_ROUTE_PROBE_ORIGINS`）进行试算报价，供 dashboard 提醒哪些来源无法支付该金额（从不阻止链接）；`deposit-assets` 以 `routes` 返回同样的检查，供 checkout 带原因禁用这些来源。被拒绝的报价返回 `400 provider_error` 及原因，在任何充值地址生成之前显示。
- **付款方邮箱与收据。** 托管 checkout 在提供任何付款方式之前先要求填写邮箱，并通过 `POST /v1/payment-links/{id}/payer` 将其记录为一个 checkout 会话：第一次调用返回一个随机的 `payerToken`（只存储其 SHA-256，且从不写入日志），页面保存它并在之后的调用中发送（更改邮箱、`events`、`deposits`）。每个会话保留自己的邮箱，任何会话都不能更改其他会话的邮箱，因此第二个访问者永远不会阻挡付款方。会话还可凭 token 在 `events` 上登记其付款方式（`address`，其钱包付款的账户；`txHash`，其钱包返回的交易）。付款成功后，`PaymentReceiptsService` 通过本服务的邮件发送器（`MAIL_*`）以该会话的语言发送收据，在各副本间只认领一次，并由 `PaymentReceiptSweeperService` 在三天内重试：从其他网络付款时发给充值所属的会话（只有它拿到了该充值地址）；否则发给登记的交易与结算相符的会话（仅凭账户不能证明任何事，因为地址是公开的；证明只有在交易链上时间之前至少 `PAYMENT_PAYER_PROOF_MARGIN_MS`（30 秒）登记时才计入；该时间未知时从不计入；两个会话都匹配时也不计入）；否则，当恰好只有一个会话填写了邮箱时发给它；否则不发送（`receiptSkippedAt`），商户可通过 `GET /v1/payment-intents/{id}/payer-emails` 查看填写的邮箱。`sent` 报告不证明任何事，也不决定任何事。只有在有证明（充值或匹配）时，付款方才会被关联到商户的客户（`emailProvidedByPayer: true`：未验证），且从不合并到商户创建的客户。在 checkout 之外扫描的钱包链接不带邮箱，因此无法发送收据。
- **无人验证的地址，因此收据有边界。** 收据只包含本服务生成的内容（金额、资产、网络、日期、付款 id 和交易，以及指向 checkout 上付款页面和浏览器上交易的链接），从不包含链接的留言或其他商户文字。一个地址每天从所有商户合计最多收到 `PAYMENT_RECEIPT_MAX_PER_RECIPIENT`（10）份收据，一个商户每天最多发送 `PAYMENT_RECEIPT_MAX_PER_MERCHANT`（1000）份：超过任一限制的收据会等待窗口。剩余风险：如果付款方的钱包不报告交易（例如在另一台设备上扫描的钱包链接），在多个会话填写了邮箱的链接上不会自动收到收据；商户可以看到填写的邮箱。

Arc 也是一个支付网络，采用原生结算（见上文 Arc 一节）：`PAYMENT_NETWORKS` 先是所有链，然后是路由覆盖的其他网络，共 36 个。路由不覆盖 Arc，因此 Arc 链接永远不会从其他网络支付。

### 沙盒：测试网上的支付链接

跨链路由没有测试网，因此 `dev` 密钥在通过充值地址付款的网络上创建的链接，由本服务自己的沙盒（`src/sandbox-settlement/`）结算，使用相同的路由、充值状态和 `PAYMENT_INTENT_*` webhook。`GET /v1/payment-intents/networks` 按网络、按调用方的密钥回答：能否在该网络创建链接、使用哪种资产，以及不能时的原因。

- **一笔付款的流程。** 每个充值地址都为这一笔付款从 `SANDBOX_DEPOSIT_SEED` 派生，其路径作为充值的 `correlationId` 保存（私钥从不存储）：EVM 网络上为 BIP-32，硬化路径 `m/44'/60'/7007'/a'/b'`；NEAR（coin 397，隐式账户）、Sui（784）和 Aptos（637）上为 SLIP-0010 ed25519，路径 `m/44'/<coin>'/7007'/a'/b'`。在 XRP Ledger 上，付款方直接向金库本身付款，并且必须附上为这笔付款生成的目标标签（destination tag），即充值的 `depositMemo`：若每笔付款使用一个账户，在任何人能向它付款之前都需要先有储备金和 trustline。`SandboxDepositObserverService` 读取来源测试网上已到账的内容（该地址的测试稳定币余额；在 XRP Ledger 上，是带有该标签的已验证付款，按实际交付金额计）；金额到账后，金库在链接所在的测试网上向商户支付链接金额，充值变为 `SUCCEEDED`，该笔付款作为 intent 的 `txHash`。超过截止时间到账的充值由金库在来源网络上退还给 `refundTo`。每笔付款和退款在广播前先签名并写入 `sandbox_payout`（每个充值和类型一条），然后以相同的字节重复广播直到最终确认，绝不第二次签名，因此崩溃或第二个副本都不会重复付款。无法再执行的转账（超过其 XRP Ledger `LastLedgerSequence`、NEAR 区块哈希或 Aptos 过期时间，或其 Sui 输入已被花费）会使充值以 `FAILED` 结束。
- **一比一，无佣金。** 只接受并支付该网络的测试稳定币：有官方测试 USDC 的网络用它，没有的网络用 `cUSD`（`contracts/SandboxUsd.sol`，6 位小数，从本仓库部署）。报价一比一，无佣金、无滑点；从不使用主网价格。沙盒链接记录 `crossChainFeeBps` 为 0。开放金额与主网一致；带商户手续费的链接暂不在沙盒中结算（`400 merchant_fee_unsupported`）。
- **结算网络。** 测试 USDC：Sepolia、Base Sepolia、Arbitrum Sepolia、OP Sepolia、Polygon Amoy、Avalanche Fuji、Plasma Testnet、X Layer Testnet、XRP Ledger Testnet、NEAR Testnet、Sui Testnet 和 Aptos Testnet，Monad Testnet 则作为付款来源网络（Monad 链接以原生方式付款）。cUSD：BNB Smart Chain Testnet、Gnosis Chiado、Berachain Bepolia 和 Robinhood Chain Testnet，需 `SANDBOX_CUSD_ADDRESSES` 写明其部署地址。每个测试 USDC 都在链上返回了其符号和 6 位小数。每个节点在被信任前都会核验，因此沙盒客户端无法连到任何主网：EVM 的 chain id（同时对照 chainlist 核实）、XRP Ledger 的 `network_id` 1、NEAR 的 `chain_id` `testnet`、Sui 的测试网链标识符、Aptos 的 `chain_id` 2。Scroll 的测试网已关闭，因此 Scroll 链接不结算。Abstract（EraVM）、HyperCore、Starknet（其测试 USDC 存在，但从金库付款需要一个已部署的 Starknet 账户和 Stark 曲线签名）以及其他网络暂不结算；网络路由会给出原因。
- **运维。** 金库支付每一笔付款和退款，因此需要每个网络的 gas 币和测试稳定币；金库没有资金时，充值只会等待（金库暂时付不起的转账不会被签名）。在 EVM 网络上，金库是 `SANDBOX_TREASURY_PRIVATE_KEY` 对应的地址；在 XRP Ledger、NEAR、Sui 和 Aptos 上，金库是每个网络各自的密钥，由该密钥派生（以网络为标签的 HKDF-SHA256），因此不需要其他变量。`npm run sandbox:keys -- --out <file>` 在仓库之外的文件中生成种子、金库密钥和 cUSD 部署密钥，`npm run sandbox:status -- --secrets-file <file>` 打印每个网络上金库的地址和余额，`npm run sandbox:deploy-cusd -- --network bsc --secrets-file <file>` 部署 cUSD 并打印 `SANDBOX_CUSD_ADDRESSES` 的条目。未配置时沙盒关闭，所有通过充值地址付款的网络都对 `dev` 密钥返回 `available: false`。
- **各网络说明。** XRP Ledger 和 NEAR 在金库持有其 gas 币后需要一次性设置：`npm run sandbox:prepare -- --secrets-file <file>` 在 XRP Ledger 上添加测试 USDC 的 trustline（在此之前，付款方向金库的付款会在其自己的钱包中失败，资金仍在其手中），并在 NEAR 上将金库注册到测试 USDC。在 XRP Ledger 上，付款会一直等待，直到商户账户拥有测试 USDC 的 trustline（只有该账户自己能添加）并接受无需充值授权（deposit authorization）的付款。在 NEAR 上，账户必须先在代币上注册才能持有它：金库在等待付款方时为每个充值账户注册，每笔付款和退款都在同一笔交易中为其收款方注册。在 Sui 上，金库只花费 coin 对象：记入其地址余额（address balance）的测试 SUI 或 USDC 不会被花费，`sandbox:status` 会单独显示。Sui 通过其 GraphQL 服务读取，因为其公共节点已不再响应 JSON-RPC。付款方的充值留在各自的充值地址上，在 XRP Ledger 上则留在金库中（暂不归集）。

### Checkout sessions：一笔购买，所有支付方式

`POST /v1/checkout/sessions` 是托管收银台：商户说明收款内容（`chain` 上某资产的 `amount`，付到其自己的 `destination`）、买家之后去哪里（`successUrl`、`cancelUrl`）以及自己的 `reference`，然后把买家引导到 `url`。无论买家如何付款，会话都以 `completed`（`CHECKOUT_SESSION_COMPLETED`）或 `expired`（`CHECKOUT_SESSION_EXPIRED`）结束，各有一个持久的 webhook。

- **支付方式。** 本版本提供 `crypto`：会话的 payment intent，可从其网络上的任意钱包支付，也可通过充值地址从其他网络支付。法币方式在后续版本中加入，会出现在 `methods` 中，商户侧无需改动。
- **每个会话一个 intent。** intent 使用商户的密钥创建，memo 由会话 id 派生，即 intent 的幂等键，因此重试绝不会创建第二个。会话的有效期绝不超过它：`expiresAt` 是 intent 的截止时间，除非 `expiresInMinutes` 要求更短。
- **完成。** 在 intent 的 `PAYMENT_INTENT_SUCCEEDED` 时、任何一次读取时，以及按观察器节奏（`OBSERVER_ENABLED`）运行的扫描时完成；该扫描也会让超过 `expiresAt` 的会话过期。之后到账的付款会完成一个 `expired` 会话：钱已到达商户。`POST /v1/checkout/sessions/{id}/expire` 会先取消 intent，因此已取消的订单无法被支付。
- **页面。** `GET /v1/payment-links/checkout-sessions/{id}` 是买家视图，在无需密钥的 `/v1/payment-links/` 路由下无需密钥读取：会话的 uuid 就是访问凭证，不包含 `reference`、钱包或账户。
- 相同的 `Idempotency-Key` 加相同条款返回同一会话；条款不同则返回 `409 idempotency_conflict`。共享公钥会被拒绝。

### Solana 与 Monad 上的钱包登录

`POST /v1/wallet/auth/finish` 和 `PUT /v1/wallet/backup` 接受可选的 `chain`，账户以
`address` 传入；Stellar 仍接受 `stellarAddress`，并仍会与 `chain`、`address` 一并返回。
Solana 或 Monad 账户签名的挑战在第一行之后多一行 `chain: <chain>`——同一个 ed25519 密钥
既是 Stellar 地址也是 Solana 地址，这一行防止为其一所做的签名打开另一个——而 Stellar 的
挑战逐字节保持不变。Solana 用 ed25519 对 UTF-8 字节签名（`signMessage`；base64 或
base58）；Monad 用 EIP-191 `personal_sign`（0x 十六进制；拒绝 high-s 签名）。Monad 地址以
EIP-55 写法保存。恢复设置（`POST /v1/wallet/recovery/setup`）仍仅限 Stellar。账户的 key
在每条链上都以同样的方式签发（见[没有任何请求依赖开发者平台](#没有任何请求依赖开发者平台)）。

Arc 账户的登录方式与 Monad 账户相同：一行 `chain: arc`、EIP-191 `personal_sign`，以及 EIP-55 写法。

在 `isolated` 钱包应用中，账户、其备份和其地址可以位于支付链接结算的任何网络上，Aleo 除外：它的签名没有本服务可以分发的验证器（`WALLET_CHAINS`，35 个网络）。每个网络都按其自身钱包签名消息的方式对挑战签名（`src/chains/wallet-message-signature.ts`）：其他 EVM 网络与 Monad 相同；Fogo 与 Solana 相同；Bitcoin、Litecoin、Dogecoin、Bitcoin Cash、Dash 和 Zcash 使用 BIP-137 签名消息（base64，每种币各自的魔术行；legacy、P2SH-SegWit 和原生 SegWit 地址，从不支持 Taproot）；Tron 使用 TIP-191（`signMessageV2`，0x-hex）；Sui 使用 personal message（其序列化签名，base64）；NEAR 隐式账户对字节使用 ed25519。在 XRP Ledger、Aptos、Movement、Cardano、TON 和 Starknet 上，地址是密钥的哈希，因此签名以 `<public key hex>:<signature hex>` 的形式携带密钥，且地址必须是该密钥生成的地址：在 TON 上是其使用默认 id 的 v5r1 或 v4r2 钱包，在 Starknet 上是其在两种常见账户类之一中的账户，无论是否已部署。Cosmos Pay Wallet，以及用户通过它登录的 `shared` 应用，仍限于 Stellar、Solana、Monad 和 Arc：不带 `X-Cosmos-App` 的其他链会得到 `400 validation_failed`。

### 钱包在每条链上的地址

钱包用同一个种子在 Stellar、Solana、Monad 和 Arc 上各派生一个地址，但只用其中一个登录，并且直接从设备付款，因此本服务原本只知道那个登录地址。`PUT /v1/wallet/addresses` 把其他地址存放在账户旁边（`wallet_account_address`，每个账户每条链一行），以便日后统计每个钱包公开的链上活动（交易量、活跃钱包）。

- **每个地址自证。** 账户对挑战签名（与备份相同，包括已恢复的 Stellar 账户的当前签名者），每个列出的地址也用自己的密钥对同样的字节签名：`Cosmos Pay Wallet addresses`，然后在钱包应用中是 `app:`，不在 Stellar 上的账户是 `chain:`，接着是 `account:`、`addresses:`（各行 `{chain}:{address}` 排序后以 `\n` 连接，再取 SHA-256 十六进制）和 `at:`。只要有一个签名验证失败，整个列表都会被拒绝（`400 wallet_signature_invalid`），`signedAt` 适用登录的十分钟窗口。
- **每条链一个地址。** 最多 8 项，每条链一项；账户自身所在链上的条目必须就是账户本身（`400 validation_failed`）。每条列出的链都会被插入或更新，因此重新导入的种子会覆盖它，列表未列出的链保留原有地址。Monad 和 Arc 地址以 EIP-55 写法存储。
- **只针对已存在的账户。** 列表会写入该 realm（Cosmos Pay Wallet 的，或 `X-Cosmos-App` 指定的钱包应用的）中登录地址为 `account` 的每个账户；一个都没有时返回 `404 wallet_account_mismatch`，且只在所有签名都验证通过后才返回。其预算为 `wallet-addresses`（每个客户端地址每十分钟 20 次），删除钱包应用会一并删除其账户的这些行。

### 轻松恢复：在两台设备之间迁移钱包

`/v1/wallet/easy-recovery` 把钱包从持有它的设备（旧设备）迁移到另一台设备（新设备），途经一个只存在五分钟、本服务无法打开的信箱：

1. 新设备生成一个 X25519 密钥对，用 `POST /v1/wallet/easy-recovery/sessions`（`receiverKey`：公钥，base64url）打开一个会话，并显示一个只包含会话 `id` 和该公钥的二维码，别无其他。
2. 旧设备扫描它，用户确认并解锁，钱包在设备上把秘密密封给该公钥（ECIES），随机选一个五位数验证码，用 `POST …/sessions/{id}/offer` 发送两者，并显示验证码。
3. 用户在新设备上输入验证码，新设备调用 `POST …/sessions/{id}/claim`，取得密封的秘密并在本地打开。两台设备都轮询 `GET …/sessions/{id}`（`open` → `offered` → `claimed`）。

| 响应 | 何时 |
| ------ | ---- |
| `201` `{ id, expiresAt }` | 会话已打开，有效五分钟 |
| `200` `{ status, expiresAt }` | 一次轮询。从不返回公钥、密封的秘密或验证码 |
| `200` `{ status: "offered" }` | 第一次 offer |
| `200` `{ ciphertext }` | 正确的验证码，仅一次 |
| `404 easy_recovery_not_found` | 未知、已过期、已作废，或（claim 时）已被领取 |
| `409 easy_recovery_already_offered` | 第二次 offer：以第一次为准 |
| `409 easy_recovery_not_offered` | 在 offer 之前 claim：请先轮询到 `offered` |
| `422 easy_recovery_code_invalid` | 验证码错误；`details.attemptsLeft` 表示还剩几次机会 |
| `410 easy_recovery_burned` | 第五次错误的验证码：会话和密封的秘密被删除 |

为什么共享公共 API key 可以调用它：

- **本服务无法打开它存储的内容。** 它从不持有接收方私钥，并拒绝属于低阶 X25519 点的 `receiverKey`——用这种点得到的共享秘密任何人都能算出。旧设备也必须拒绝这种公钥。
- **验证码是阻止钓鱼页面的关键。** 显示自己二维码的页面持有接收方公钥对应的私钥，因此能读取密封的秘密；但它仍需要显示在受害者屏幕上的验证码。五次错误的验证码会删除会话。每次错误都由 Postgres 中的条件更新计数，而正确的验证码只在低于上限时才被接受，因此并行发送的猜测最多只有五次机会。只存储 `{id}:{code}` 的 SHA-256，claim 时它会与秘密一起被清除。
- **一次 offer，五分钟。** 以第一次 offer 为准，超过 `expiresAt` 后所有路由都返回 404。一个 sweeper 按 `WALLET_AUTH_SWEEP_*` 的周期删除过期的行；已领取的会话保留到那时，只是为了让旧设备的轮询读到 `claimed`。
- **会话 id 是一个句柄，而不是 record token。** 它是 128 个随机比特，从不被列出，读取它只返回状态。它会出现在请求日志的路径中；持有它只能换来五次猜验证码的机会，永远拿不到秘密。所有状态都在 Postgres 中，因此每个副本都在同一行上计数。

每个路由的预算（按客户端地址）见 `src/easy-recovery/easy-recovery.constants.ts`。

### 钱包应用：为你自己的用户提供登录

钱包应用是一个组织自己的产品，用钱包登录让它的用户登录：经由 Cosmos Pay 自己的 Authentik sources 的 Google、GitHub、X 或 Discord（应用自带 OAuth 客户端时，Google 和 GitHub 使用应用自己的客户端），或邮件验证码，最终得到一个只由用户设备持有的非托管钱包，助记词、备份和挑战都与 Cosmos Pay Wallet 相同。组织在 `/v1/wallet-apps` 下注册应用（`wallet-apps:read` / `wallet-apps:write`，按 key 的 `X-Consumer-Org` 限定范围；没有组织的 key 会得到 `403 wallet_app_organization_required`，一个组织最多 20 个应用）。应用的页面用共享公共 key 和 `X-Cosmos-App: {appId}` 调用同样的 `/v1/wallet/auth/*` 路由。

- **两种模式，创建时确定。** `isolated`：应用是一个独立的 realm，因此一个人在每个应用里各有一个账户、一个钱包和一套备份，两个应用里的同一个邮箱是两个互不相识的人。`shared`：用户用自己的 Cosmos Pay Wallet 登录。目前只有 `isolated` 应用可以登录：在钱包那一侧上线之前，已获批准的 `shared` 应用在登录路由上会得到 `400 wallet_app_unavailable`。
- **`shared` 应用需要先获得 Cosmos Pay 的批准。** 它会触及用户自己的钱包，因此并非每个组织都能拥有：创建时须附上 `reviewRequest`（说明应用是什么、为什么需要用户自己的钱包，20 到 1000 个字符），应用以 `review.status: pending` 开始。运营方在平台控制台中批准它，或附上一条开发者能读到的说明将其拒绝（`POST /v1/admin/wallet-apps/{id}/approve` 和 `/reject`，有审计记录；如果应用在审核人读取之后发生了变化，该操作会被拒绝）。在此之前，登录路由返回 `403 wallet_app_not_approved`。被拒绝的应用可以用 `POST /v1/wallet-apps/{id}/review` 再次申请；已批准的应用一旦更改名称、logo 或来源，就会回到 pending：用户看到的就是被批准的内容。`isolated` 应用无需审核。
- **只接受来自应用页面的请求。** 每个接受 `X-Cosmos-App` 的路由都会把浏览器的 `Origin` 与应用的 `allowedOrigins` 精确比对（https，或 localhost 上的 http），对其他任何页面都返回 `403 wallet_app_origin_not_allowed`。应用的 `returnUrls` 在其 OAuth 回调中取代 `WALLET_AUTH_RETURN_URLS`。`status: disabled` 会停止所有登录和 token 续期，但保留用户。`DELETE` 会永久删除应用，并在同一个事务中删除它的 realm：`isolated` 应用的账户、这些账户的备份以及任何未完成的登录（钱包仍留在用户的设备上）；`shared` 应用的用户保留他们的 Cosmos Pay Wallet。
- **登录方式取决于应用和本部署。** 带上 `X-Cosmos-App` 时，`GET /v1/wallet/auth/providers` 列出应用启用的（`methods`）且能够提供的方式，`oauth/authorize` 和 `email/start` 拒绝其他任何方式。Authentik 自己的登录页永远不会提供给应用，因为它列出运营方拥有的每一扇门；也永远不会把应用直接送往某个 OAuth 提供方：每种 OAuth 方式都经过一个 Authentik source。`x` 和 `discord` 是本部署的 sources（`WALLET_AUTH_OIDC_SOURCES`）。验证码邮件会写出应用的名称，并说明登录由 Cosmos Pay 提供。只有当 logo 的域名证明它属于该应用时，邮件才会在名称旁显示它：该域名以 `{ "walletApps": ["app_…"] }` 的形式提供包含应用 id 的 `/.well-known/cosmos-pay.json`，每次带 logo 保存应用时都会读取（`logoInEmail` 表示是否通过）。隔离应用无人审核，把域名写进 `allowedOrigins` 也证明不了什么，所以其他任何 logo 只显示在开发者平台上。提供方的页面也以同样方式显示应用：运营方的 Authentik 主题通过流程 URL 中的 `state` 读取它（`GET /v1/wallet/auth/oauth/session/{state}/app`：名称，以及仅在上述条件下的 logo），并把它放在 Cosmos 旁边。
- **除非应用自带客户端，否则 Google 和 GitHub 使用 Cosmos Pay 的登录。** 没有任何设置的应用会通过本部署的 Google 和 GitHub sources 让用户登录，与 X 和 Discord 一样，因此创建后即可使用（但仍在它自己的 realm 中：它的账户、钱包和身份 token 都是它自己的）。`PUT /v1/wallet-apps/{id}/oauth/{method}`（`google` 或 `github`）接收开发者的 `clientId` 和 `clientSecret`，并通过 Authentik 的 API 创建一个只属于该应用的 source，其 flow 为 `wallet-source-wa-<app>-<method>`；它只会找到通过它自己注册进来的用户，绝不会找到恰好持有相同邮箱的账户。secret 交给 Authentik，本服务从不存储，也从不在响应中返回它。 该 flow 会先让浏览器退出 Authentik（stage `cosmos-wallet-source-logout`，由钱包的所有 source flow 共用）：Authentik 会把 source 返回的账户关联到浏览器当前登录的用户，因此没有它时，已登录其他 Cosmos Pay 服务的人会把自己的身份交给应用。`GET /v1/wallet-apps/{id}` 返回每种方式的 `clientId`，以及要在提供方控制台中登记的 `redirectUri`（在保存客户端之前就已确定），`DELETE /v1/wallet-apps/{id}/oauth/{method}` 删除该 source。保存了客户端时，该方式使用它；没有客户端时，使用本部署同名的 source，且只在 `WALLET_AUTH_OIDC_SOURCES` 列出它时提供。保存需要 `WALLET_AUTH_AUTHENTIK_API_TOKEN`；没有它时该路由返回 `503 misconfigured`，Authentik 出错时返回 `502 provider_unavailable`（再次保存可以修复只完成了一半的保存）。删除应用时会先删除它的 sources，Authentik 无法访问时则保留该应用。
- **每个应用选择其用户持有钱包的链。** `chains`（`stellar`、`solana`、`monad`、`arc`，至少一个；创建时未指定则为 Stellar；`isolated` 应用可选任意钱包链，`shared` 应用只能选这四条，其用户的钱包在 Cosmos Pay Wallet 中）在创建时设定，之后可以更改。带上 `X-Cosmos-App` 时，`GET /v1/wallet/auth/providers` 会返回它，因此应用的页面会创建这些钱包，并用 `finish` 逐一关联。在其他任何链上的新钱包会得到 `400 wallet_app_chain_not_allowed`；账户已有的钱包永远不会被拒绝，因此移除一条链不会让任何人失去访问。身份 token 和用户列表只列出应用所选链上的钱包：其他钱包连同其备份仍留在账户中，该链恢复后它们也会回来。
- **应用行。** 在应用中，设备签名的每个挑战（`finish`、`PUT /v1/wallet/backup`、`PUT /v1/wallet/addresses`）都在第一行之后、`chain:` 之前带有 `app: {appId}`，因此为一个应用所做的签名既打不开另一个应用，也打不开 Cosmos Pay Wallet，而后者的挑战逐字节保持不变。会话 token 携带它的 realm，`finish` 会拒绝在别处开始的会话 token（`401 wallet_session_invalid`）。
- **应用后端拿到什么。** 应用中的 `finish` 不签发网关 key：它返回 `userId` 和 `identityToken`，后者是一个 EdDSA（Ed25519）JWT，其中 `iss` = `WALLET_AUTH_PUBLIC_BASE_URL`，`aud` = 应用 id，`sub` = 用户在该应用中的 id（每个应用各不相同），以及 `email`、`email_verified`、`name`、`picture`、`auth_method` 和 `wallets`，有效期一小时。后端可用任何 JOSE 库根据应用自己的密钥集 `GET /v1/wallet-apps/jwks/{appId}`（无需 key，可缓存十分钟，作为应用的 `jwksUrl` 返回）验证它。设备用 `POST /v1/wallet/auth/token` 续期，用钱包密钥签名 `Cosmos Pay Wallet session` / `app:` / `account:` / `at:`；在该应用中没有账户的地址会得到 `404 wallet_account_mismatch`，且只在签名验证通过后才这样回答。
- **每个应用都用自己的密钥签名。** 每个应用在创建时获得一个随机的 Ed25519 密钥，它从不由部署的秘密派生，也从不与其他应用共享，因此泄露的密钥只能为一个应用签名，轮换它也不会影响任何其他应用。它的种子用 `WALLET_BACKUP_ENCRYPTION_KEY` 封存后静态保存（绑定到该应用和密钥 id）；`kid` 是该密钥的 RFC 7638 指纹（thumbprint）。`GET /v1/wallet-apps/{id}/keys` 列出应用的密钥，`POST /v1/wallet-apps/{id}/keys/rotate` 生成一个新密钥：上一个密钥会在密钥集中保留 token 有效期加上缓存时间（70 分钟），因此没有人会被登出，除非 `revokePrevious: true` 立即将其移除，此时它签发的每个 token 都将无法再通过验证。没有 `WALLET_BACKUP_ENCRYPTION_KEY` 时，应用的 `finish`、token 续期和密钥集都返回 `503 misconfigured`。
- **用户。** `GET /v1/wallet-apps/{id}/users` 分页列出应用的用户，最近出现的排在前面，附带邮箱、姓名、登录方式和钱包地址；`GET /v1/wallet-apps/{id}` 统计用户数（全部，以及最近 30 天）。
- **应用中不提供：** 赞助的恢复设置（`POST /v1/wallet/recovery/setup` 对应用的会话返回 `409 wallet_recovery_setup_refused`）。
- **网关。** 应用的页面从它们自己的来源发起调用，而带 key 路由的 CORS 列表并未列出这些来源：请用一个允许任意来源（不带凭据）并允许 `X-Cosmos-App` 和 `X-Wallet-Session` 请求头的 CORS 策略来提供 `/v1/wallet/*`（本服务会把来源与应用的列表比对），并为 `GET /v1/wallet-apps/jwks/*` 添加一条无需 key 的前缀路由。

## 共享公共 API key

开源钱包内置了一个所有人共用的 API key，因此任何人无需注册即可进行 swap、添加流动性或创建支付链接。这些调用需要支付 `community` 套餐的佣金（65 bps，最高的费率，与 Starter 相同）；付费套餐可以获得更低的费率。网关注入费率的方式与私有 key 完全相同（见 `resolvePlanCommissionBps`）。

区别在于租户隔离。每个匿名调用方都以同一个 APISIX 消费者的身份到达，而读取端点按消费者过滤行：

```ts
// swaps.service.ts
where: { id, consumer: { apisixUsername: consumer.username } }
```

因此，在公共 key 下调用 `GET /v1/swaps` 会返回所有匿名用户的 swap 历史。scope 无法防止这种情况，因为所有人持有的是同一个 key——而且 `POST /v1/swaps/quote` 需要 `swaps:read`，也就是列出历史记录所用的同一个 scope。

**`PublicKeyGuard` 是白名单。** 公共消费者在所有未标注 `@AllowPublicKey()` 的路由上都会被拒绝，因此新路由默认对它关闭。

目前公共 key 可以访问的路由：

| 路由 | 为什么安全 |
| --- | --- |
| `POST /v1/swaps/quote` | 通过 Horizon 为路径定价；结果完全由请求决定 |
| `POST /v1/swaps` | 构建一个由调用方签名的未签名信封 |
| `POST /v1/swaps/:id/submit` | 广播调用方签名的信封：在请求体确实是该 swap 的信封并携带签名之前，关于这笔 swap 的任何信息，包括它的状态，都不会被回答（Monad 的 `txHash`：直到它指向的交易从链上读取后确认是该 swap 的调用且由其 source 发出）；错误的 `X-Record-Token` 会被拒绝，缺失的暂时仍被接受（见下文）；带有速率限制 |
| `GET /v1/cross-chain-swaps/assets` \| `POST /v1/cross-chain-swaps/quote` | NEAR Intents 的代币列表与试算报价；是请求的纯函数 |
| `POST /v1/cross-chain-swaps` | 为调用方自己的资金生成充值地址；重放的 `Idempotency-Key` 仅在请求一致时才会得到响应 |
| `POST /v1/cross-chain-swaps/:id/deposit` | 告诉 NEAR Intents 一笔由它自己在链上验证的交易；错误的 `X-Record-Token` 会被拒绝，缺失的暂时仍被接受（见下文）；带有速率限制 |
| `GET /v1/swaps/:id` \| `GET /v1/cross-chain-swaps/:id` | 同时凭 id **和**记录 token（`X-Record-Token`，见下文）读取单笔 swap，让没有账户发起的 swap 能跟踪自己的状态；仍限定在该消费者范围内 |
| `GET /v1/usdt0/routes` \| `POST /v1/usdt0/quote` | 路由目录与模拟报价；是请求的纯函数 |
| `POST /v1/usdt0/transfers` | 构建一笔由调用方签名的未签名交易；重放的 `Idempotency-Key` 仅在请求一致时才会得到响应 |
| `POST /v1/usdt0/transfers/:id/submit` | 广播调用方签名的交易，前提是先确认它属于该笔转账并携带签名；需要该笔转账的 `X-Record-Token`；带有速率限制 |
| `GET /v1/usdt0/transfers/:id` | 凭 id 和记录 token 读取单笔转账，与 swap 相同 |
| `GET /v1/cctp/routes` \| `POST /v1/cctp/quote` | 路由目录与基于 Circle 费用表的报价；是请求的纯函数 |
| `POST /v1/cctp/transfers` \| `POST /v1/cctp/transfers/submit` | 构建由调用方签名的未签名交易；提交只转发为同一 consumer 构建的交易（凭其 `submitToken`）；有速率限制 |
| `GET /v1/cctp/transfers/{hash}` | 公开的账本与证明数据，按交易哈希读取 |
| `POST /v1/liquidity-pools/deposit` \| `withdraw` | 构建未签名信封 |
| `POST /v1/liquidity-pools/operations/:id/submit` | 广播调用方签名的信封，遵循与 swap submit 相同的检查；带有速率限制 |
| `GET /v1/liquidity-pools` \| `/:poolId` \| `/positions` | 从 Horizon 读取的公开链上数据 |
| `POST /v1/payment-intents/tx` \| `pay` | 根据请求构建 SEP-7 意图 |
| `POST /v1/activity/events` | 遥测数据接收——见下文 |
| `GET /v1/assets` | 公开的资产目录 |
| `GET /v1/aliases/resolve/:name` \| `availability/:name` \| `by-address/:address` | 解析标识的付款方正是这个 key 所服务的匿名调用方；答案完全由请求决定，且从不包含所有者的邮箱 |

被拒绝的路由：`GET /v1/swaps`、`GET /v1/cross-chain-swaps`、`GET /v1/usdt0/transfers`、`GET /v1/liquidity-pools/operations{,/:id}`、`GET /v1/activity/events`、`GET /v1/activity/summary`、所有支付意图读取、所有别名所有者路由（认领、列出、添加或移除地址、释放、恢复），以及 `/v1/kyc`、`/v1/onramp`、`/v1/offramp`、`/v1/defindex` 和 `/v1/webhooks` 下的所有路由。没有账户的钱包改为从 Horizon 读取自己的历史记录，并凭拿到的 id 和记录 token 跟踪单笔 swap 或转账。

**记录 token。** 这个 key 是所有匿名访问者共用的一个消费者，而且任何人都能获取它，因此记录的 id 不是秘密，按消费者限定范围也无法把一个访问者挡在另一个访问者的 swap 之外。所以，在这个 key 上的创建（`POST /v1/swaps`、`POST /v1/cross-chain-swaps`、`POST /v1/usdt0/transfers`）会返回 `publicToken`：`base64url(HMAC-SHA256(key, "<kind>:<id>"))`，每张表一个 kind，所用的 key 由 HKDF 从 `APISIX_GATEWAY_SECRET` 派生（标签 `public-record-token v1`）。这一条记录的路由在 `X-Record-Token` 请求头中接收它，并以恒定时间比较，而错误的 token 会在读取表之前返回与不存在的记录相同的 `404`：

| 路由（使用公共 key） | 缺失 token 时 |
| --- | --- |
| `GET /v1/swaps/{id}`, `GET /v1/cross-chain-swaps/{id}`, `GET /v1/usdt0/transfers/{id}`, `POST /v1/usdt0/transfers/{id}/submit` | 拒绝（`404`）：这些路由是新的，没有人在不带 token 的情况下调用过它们 |
| `POST /v1/swaps/{id}/submit`, `POST /v1/cross-chain-swaps/{id}/deposit` | 暂时仍被接受，并记录一条注明路由和记录 id 的弃用日志，因为钱包已经在用公共 key 调用它们。在请求体是该 swap 的已签名信封之前，swap submit 仍然不回答任何内容。`PUBLIC_RECORD_TOKEN_REQUIRED_ON_LEGACY=true` 让这里也必须携带 token |

token 是派生的，不做存储：重放的创建返回同一个 token，而轮换 `APISIX_GATEWAY_SECRET` 会让已发出的所有 token 失效。私有 key 从不获得 token，也从不需要它。公开页面会发送这个请求头，因此网关 CORS 的 `allow_headers` 必须列出 `X-Record-Token`。

**允许遥测**，这样来自没有账户的钱包的崩溃报告仍然能够送达。通过这个 key 到达的事件是匿名的（一个共享消费者），因此钱包在发送之前会去除地址、目标、金额和 txHash。

guard 通过**以下任一**信号识别公共消费者：转发的角色（`X-Consumer-Role: public`）**或** `APISIX_PUBLIC_CONSUMER` 用户名。两个都要设置：如果网关停止转发角色，用户名仍然能够匹配；而没有用户名时，guard 只能依赖一个请求头。

**钱包从哪里获取它。** `GET /v1/public-key?env=dev|prod` 在没有 key、也没有网关密钥的情况下（`@Public()`）返回 `{ env, apiKey }`，取值来自 `PUBLIC_API_KEY_DEV` / `PUBLIC_API_KEY_PROD`；没有 key 的环境返回 `503 misconfigured`。轮换 key 就是修改这些变量——每个钱包会在 5 分钟缓存内取到新 key。该路径的 APISIX 路由**不得**运行 `key-auth`（调用方还没有 key）：请像 `/v1/wallet/auth/oauth/callback/*` 一样，通过无 key 路由提供它。

## 没有任何请求依赖开发者平台

开发者平台为开发者创建 API key 并展示数据。客户端所做的任何事都不经过它：钱包和每个集成都与 APISIX 通信，APISIX 再与本服务通信。以前并非如此，而平台——最常宕机的那一环——会连带让每一次登录失败：

| 以前经过平台 | 现在 |
| --- | --- |
| 发送钱包的登录验证码 | 由本服务发送（`MAIL_FROM` + `MAIL_SMTP_*`） |
| 在登录结束时为钱包账户签发 API key | 由本服务在 APISIX 中签发（`APISIX_ADMIN_URL`、`APISIX_ADMIN_KEY`） |
| 恢复服务器通过邮件发送的验证码 | 每台恢复服务器自己发送（`RECOVERY_EMAIL_CODES=true` + 各自的 `MAIL_*`） |
| 共享公共 key（`/api/public-key`） | `GET /v1/public-key` |
| 资产目录与匿名遥测（`/api/assets`、`/api/telemetry`） | 钱包使用公共 key 调用 `GET /v1/assets` 和 `POST /v1/activity/events` |

平台仍在做的都是它自己的事：开发者的 key、仪表盘，以及由它调用的 `/v1/admin`——从不反向调用。平台宕机时，没人能创建开发者 key 或打开仪表盘；钱包照常登录、付款和兑换。

**钱包 key。** 完成登录后，会在消费者 `cosmos_wallet_<accountId>` 下获得一个 `dev` key 和一个 `prod` key，带有平台以前生成的 scope、label 和消费者 forwarder（套餐 `community`，兑换佣金 `WALLET_KEY_SWAP_FEE_BPS`，默认 65 bps）。每次启动都会重新生成仍带有其他费率的钱包消费者，因此 `WALLET_KEY_SWAP_FEE_BPS` 的变更会立即作用于所有账户，而不必等到下次登录。第二次登录会返回账户已有的 key，而不是再签发一对。响应中的 `organizationId` 就是账户 id。

**admin key 是安全上的代价。** APISIX 没有比 admin key 更窄的授权，而 admin key 能改写所有路由。这里的客户端只写入 `cosmos_wallet_` 下的消费者，并在构造请求前拒绝任何其他名称，但这是本代码的承诺，不是 APISIX 的：请像对待 `APISIX_GATEWAY_SECRET` 一样对待 `APISIX_ADMIN_KEY`，只让本服务的 pod 通过网络访问 admin API 而不开放其他任何东西，并且绝不在恢复服务器上设置它（启动会拒绝）。

**在此变更之前由平台开通的账户**仍可使用其现有 key。下次登录时，它们会在 `cosmos_wallet_<accountId>` 下获得新 key，即一个新的消费者，因此记录在旧消费者（`cosmos_<platformUserId>`）下的历史用新 key 看不到。

## Stellar 原生 swap（路径支付）

Stellar 没有专门的“swap”操作。资产兑换通过 **`PathPaymentStrictSend`** 完成，Horizon 会自动在 **Stellar DEX 订单簿**和 **AMM 流动性池**的可用组合中选择最优路由。Cosmos Pay 将其封装为一个 swap 流程，与支付意图一样，**完全非托管**——资金从不经过本服务。它只做三件事：

1. **报价**：查询 Horizon 的 strict-send 路径搜索。
2. **构建**未签名交易（一笔可选的平台手续费支付 + 路径支付），并返回其 `xdr` + SEP-7 `tx` URI + 二维码。
3. **转发**客户在自己钱包中签名的交易。

```
quote → build XDR → customer signs in wallet → POST /submit → Stellar executes
```

网络由 API key 类型决定（prod → public，dev → testnet），与支付意图相同；每个 swap 都会被**持久化**（`swap` 表），并限定在发起调用的消费者范围内（`PENDING → SUBMITTED → SUCCEEDED/FAILED`）。

**手续费（按组织计，在服务端强制执行）。** 佣金是**发起调用的组织所属套餐的费率**，由网关以受信任请求头（`X-Plan-Swap-Fee-Bps`）的形式注入，开发者平台根据组织的套餐推导出该值。它**从不是请求参数**，而且 APISIX 会覆盖客户端提供的任何副本，因此费率无法被绕过或压低。手续费从**源资产**中扣除，作为第一个支付操作支付到平台钱包（`STELLAR_SWAP_FEE_WALLET`）；**剩余部分**通过 swap 进行路由。当 source 就是该钱包本身（运营方兑换自己的资金）时，不收取佣金：Solana 和 Monad 上的 swap 以及流动性提取同样跳过它；报价不指定 source，因此仍显示套餐费率。如果适用套餐手续费但未配置平台钱包，swap 创建会以 `503` 失败（运维配置错误）。`STELLAR_SWAP_FEE_BPS` 只是没有网关的本地开发环境中的回退值（未设置钱包时它本身也会被禁用）。

**滑点。** 报价的估算值减去 `slippageBps`（默认为 `STELLAR_SWAP_SLIPPAGE_BPS`，上限为 `STELLAR_SWAP_MAX_SLIPPAGE_BPS`）后，成为路径支付在链上的 `destMin`——因此 swap 宁可**回滚**，也不会交付少于调用方同意接受的数额。

**Trustline。** 非原生的目标资产需要接收它的账户上有一条 trustline，而添加它的 `changeTrust` 只能由该账户自己签名。当接收方就是 `source`（自兑换，默认情况）且尚未信任该资产时，构建步骤会把这个 `changeTrust` 放在最前面，位于佣金支付和 path payment 之前，因此一次签名既添加 trustline 又完成兑换；响应中的 `trustline` 给出该资产（未添加时为 `null`），以便钱包在用户签名前告知用户。一条 trustline 会再锁定 0.5 XLM 的基础储备：如果在兑换发送的 XLM 和网络费用之后，`source` 无法保持新的最低余额（赞助和挂单按网络的方式计算），构建步骤会返回 `400 insufficient_balance`，而不是返回一个会被网络拒绝的信封。其他任何 `destination` 在这里都不签名，因此不信任该资产的会被 `400 trustline_missing` 拒绝，消息会说明只有该账户才能添加 trustline。（XLM 不需要 trustline。）

**`POST /v1/swaps/quote`** — 仅报价，不持久化任何内容（`swaps:read`）。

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

**`POST /v1/swaps`** — 构建可签名的交易（`swaps:write`）。接受相同的字段，外加 `source`（付款/签名账户）；`destination` 默认为 `source`（自兑换），可选的 `memo`（MEMO_ID）会原样写入链上。

可选的**幂等**：发送 `Idempotency-Key` 请求头（推荐），或在请求体中发送 `idempotencyKey`。使用相同 key **且相同请求**——网络、源账户、目标账户、两种资产、金额、滑点和 memo——的重试会返回**已有的** swap（`id` + `txHash`），而不会再构建一笔交易。相同的 key 搭配不同的请求会返回 `409 idempotency_conflict`，且该错误不会透露已存储 swap 的任何信息。流动性存入和取出遵循相同的规则，并且还会比较操作的类型。没有 key 时，唯一约束 `(network, txHash)` 仍会以 **409** 拒绝字节级完全相同的重复构建（序列号 / XDR 冲突）。当 `STELLAR_SWAP_SINGLE_INFLIGHT=true` 时，同一 `(consumer, source, network)` 的第二个未过期的 `PENDING` swap 也会返回 **409**，并指明已有的 id（默认**关闭**——仍允许同一账户并发发起不同的 swap）。只有**可能已经上链**的 swap 才会占住这道防护：账户尚未用掉其序列号的那一行不可能已经结算，而此刻正在构建的 swap 会取用同一个序列号，因此两者最多只有一个能结算。任何调用方都可以填写任意 `source`，所以在没有这项判断之前，一笔粉尘 swap 就能把别人账户的兑换冻结整整一个超时窗口——在共享公共 key 下，攻击者反复发起就能一直冻结下去。

```jsonc
// response → { id, status: "PENDING", network, sendAmount, feeAmount, swapAmount,
//              destEstimated, destMin, path, trustline, xdr, uri: "web+stellar:tx?xdr=…", qr, txHash, … }
```

**报价和构建同样有限流**，按消费者和客户端地址计算：**每分钟 60 次报价**和**每分钟 20 次构建**，各自独立于提交的额度。报价不持久化任何东西，却仍要花掉一次 strict-send 路径搜索——本服务向 Horizon 发出的最昂贵的调用——而那份按 IP 的预算由 swap、流动性池和支付意图共同分享，因此在循环里刷价格会同时拖慢这三者，对所有匿名调用方都是如此。

**`POST /v1/swaps/:id/submit`** — 转发已签名的信封（`swaps:write`）。

```jsonc
// request
{ "signedXdr": "AAAAAgAAA…(signed base64 XDR)…" }
// response
{ "submitted": true, "status": "SUCCEEDED", "txHash": "…", "swap": { … } }
// on a network rejection → { "submitted": false, "status": "FAILED", "reason": "…", "resultCodes": ["op_under_dest_min"], "swap": { … } }
// rejected, outcome not on the ledger yet → { "submitted": false, "status": "SUBMITTED", "reason": "…", "resultCodes": ["tx_bad_seq"], "swap": { … } }
```

在广播之前，服务会检查已签名交易的哈希是否与它构建的交易一致，因此它永远不会转发任意交易。swap 会通过同一个分发器触发 `SWAP_CREATED` / `SWAP_SUBMITTED` / `SWAP_SUCCEEDED` / `SWAP_FAILED` webhook 事件。

**提交对它转发的内容非常严格。** 在 `signedXdr` 能被解析、其哈希与该 swap 的 `txHash` 一致、且携带至少一个签名之前，关于这笔 swap 的任何信息——包括它的状态——都不会被回答，因此创建响应中未签名的 `xdr` 会得到 `400 validation_failed`。一笔已超出其时间边界（`STELLAR_TX_TIMEOUT`，默认 300 秒）的 swap 信封会返回 `400 invalid_state_transition` 且不会被广播；如果它已经在时限内到达网络，观察器仍会将其结算。在遭到网络拒绝之后，同一个信封最多可以重新提交 **3** 次，之后请构建一笔新的 swap——在 `503 provider_unavailable` 之后的重试不计入次数。该路由允许每个消费者和客户端地址每分钟调用 **20** 次（`429 rate_limited`）；在共享公共 key 下，每个匿名钱包都是同一个消费者，因此位于同一 NAT 之后的钱包会共用这份预算。`POST /v1/liquidity-pools/operations/:id/submit` 遵循相同的规则，并拥有自己独立的额度；`POST /v1/liquidity-pools/deposit` · `/withdraw` 共用**每分钟 20 次构建**的一份预算——它们是同一条流程的两个方向，额度分开只会让循环在两者之间交替、把两份都吃掉。

### Solana 与 Monad 上的 swap（Jupiter、Kuru Flow）

`/v1/swaps` 接受可选的 `chain`。不传——或传 `stellar`——时，每个请求的响应都与以前完全
相同。`solana` 经由 [Jupiter](https://jup.ag)，`monad` 经由 [Kuru Flow](https://kuru.io)：
它们是会搜索本链所有流动性来源的聚合器，因此 swap 得到的是该链上的最佳汇率，而不是单个池子
的价格。流程与 Stellar 相同，全程非托管：

```
POST /v1/swaps/quote {chain} → POST /v1/swaps {chain, source} → wallet signs `transaction`
  → POST /v1/swaps/{id}/submit {signedTransaction | txHash} → observer → SUCCEEDED / FAILED
```

- **资产**是原生代币代号（`SOL`、`MON`）、`native`，或 SPL mint / ERC-20 地址。发行方、
  `memo` 以及不同的 `destination` 仅适用于 Stellar，在其他链上会被拒绝：输出发给 `source`。
- **`transaction`** 是钱包要签名的内容。Solana：一笔未签名的 VersionedTransaction
  （base64），约一分钟内有效，直到其 blockhash 过期。Monad：`{ to, data, value, chainId }`，
  以 EIP-1559 交易签名，两分钟内有效。在 Monad 上出售授权额度不足的 ERC-20 时，还会返回
  `approval`：需要先发送并确认的精确 `approve` 调用。
- **Submit** 会检查签名后的交易正是所构建的那一笔——Solana 上消息字节相同，Monad 上调用
  相同——且由 `source` 签名，然后通过本服务自己的 RPC 广播。节点拒绝时返回
  `400 transaction_rejected`，swap 保持 `PENDING`；只有观察器读取到的链上结果才会让它变为
  `SUCCEEDED` 或 `FAILED`。未提交或未上链的 swap 会变为 `EXPIRED`。Webhook 仍是相同的
  `SWAP_*` 事件。
- **`txHash`（仅 Monad）**用于自己发送交易、只返回哈希的钱包（浏览器 EVM 钱包的
  `eth_sendTransaction`）：submit 接收哈希而不是 `signedTransaction`，从本服务自己的
  Monad RPC 读取该交易，检查它是同一个调用（`to`、`input`、`value`、链 143）且由
  `source` 发出，然后记录为 `SUBMITTED`，不广播任何内容。节点尚未收到时返回
  `400 transaction_not_found`：不记录任何内容，几秒后重试。再次提交同一哈希会按
  swap 当前状态回答；已记录在另一笔 swap 上的哈希会被拒绝。两分钟有效期不适用：
  交易已经在网络上。`approval` 由钱包先发送，从不在这里提交。Solana 仍使用
  `signedTransaction`，因为它的钱包只签名不发送。
- **佣金：**与 Stellar 一样按套餐费率，但由聚合器从**输出**中扣除。Jupiter 把
  `platformFeeBps` 付到 `SOLANA_SWAP_FEE_WALLET` 针对输出 mint 的代币账户，该账户必须已存在
  ——缺失时返回 `503 misconfigured`，并指明需要创建的账户。Kuru Flow 把 `referrerFeeBps`
  付给 `MONAD_SWAP_FEE_WALLET`。
- **仅限主网**；`dev` key 返回 `400 network_unsupported`。`GET /v1/swaps?chain=solana`
  列出该链的 swap；id 在各链之间唯一，所以 `GET /v1/swaps/{id}` 和 submit 能找到任何 swap。
- **Key。**没有 `KURU_API_KEY` 时，Kuru Flow 为每个地址签发一个限速为每秒一次请求的 token
  ——足够试用，不适合生产。Jupiter 默认使用免 key 档位；设置 `JUPITER_API_KEY` 后，请把
  `JUPITER_BASE_URL` 指向 `https://api.jup.ag/swap/v1`。

Arc 没有兑换路由：校验会拒绝 `chain: arc`（`400 validation_failed`），跨链路由也不覆盖 Arc。

## 跨链 swap（NEAR Intents）

**跨链** swap 由 [NEAR Intents](https://intents.near.org/) 通过其 1Click API 结算，
可在它所列出、且本服务能够校验的任意两个网络之间进行，目前共 35 个：Stellar、Solana 与
Monad；EVM 链（Ethereum、Base、Arbitrum、Optimism、BNB Chain、Polygon、Avalanche、Gnosis、
Berachain、Scroll、X Layer、Abstract、Plasma、Robinhood Chain、Hyperliquid）；UTXO 币
（Bitcoin、Litecoin、Dogecoin、Bitcoin Cash、Dash、Zcash）；以及 XRP Ledger、Tron、TON、NEAR、
Sui、Aptos、Movement、Starknet、Cardano、Aleo 和 Fogo。与上文的 Stellar swap 一样，它们是
**非托管**的：付款方把输入发送到 1Click 专为这一笔报价派生的充值地址，NEAR Intents 的求解器
（solver）在目标链上把输出付给收款方，或者退款给付款方。两条腿都不经过 Cosmos Pay。

网络以其 id 命名：`stellar`、`solana` 和 `monad` 与本服务其他地方一致，其余网络使用 1Click
自己的代码（`eth`、`base`、`btc`、`near` 等；注册表是
`src/cross-chain-swaps/cross-chain-networks.ts`）。`GET /v1/cross-chain-swaps/assets` 列出每个
代币的 `chain`、用于显示的 `chainName` 以及 `priceUsd`，即 NEAR Intents 的参考价格：仅供参考，
用于在报价前显示估算值，每个金额仍然来自报价。1Click 还列出了 `qtc` 和 `adi`；它们不提供，
因为其地址格式无法确认，而本服务无法校验的退款地址就是它无法承诺的退款。

```
quote → create (deposit address + wallet link + QR) → payer sends the deposit
      → POST /deposit (optional) → observer polls 1Click → SUCCEEDED / REFUNDED / FAILED + webhook
```

**哪种 swap 走哪条路。**

| 交易对 | 结算方 | 原因 |
| --- | --- | --- |
| Stellar → Stellar | `/v1/swaps`（Stellar DEX） | 协议原生支持 swap；`/v1/cross-chain-swaps` 返回 `400` 并指向那里 |
| 任意两个不同网络 | NEAR Intents | 需要一座桥，NEAR Intents 就是这座桥 |
| Solana → Solana、Monad → Monad | 带 `chain` 的 `/v1/swaps`（Jupiter、Kuru Flow） | 各聚合器在本链所有流动性来源中路由以获得最佳汇率；`/v1/cross-chain-swaps` 返回 `400` 并指向那里 |
| 任何其他网络内部（`eth` → `eth` 等） | NEAR Intents | 本服务在那里没有自己的交易场所 |

本服务在每个网络上自己完成的工作：对照 1Click 的代币列表（`GET /v1/cross-chain-swaps/assets`）
解析资产，按各自的网络校验每个地址（`recipient` 按目标网络，`refundTo` 按源网络），在链有
钱包链接标准的地方把充值请求构建为钱包链接（SEP-7 `pay`、Solana Pay、使用已核实链 id 的
EIP-681、BIP-21 风格的 `bitcoin:`、`litecoin:`、`dogecoin:`、`bitcoincash:`、`dash:` 和
`zcash:` 链接、`ton://transfer` 以及 CIP-13 `web+cardano:`），在 Horizon 上检查 Stellar
收款方是否信任即将收到的资产，并把状态镜像到自己的表中。

**有些充值没有链接。** XRP Ledger、Tron、NEAR、Sui、Aptos、Movement、Starknet、Aleo、Fogo、
Robinhood Chain 和 Hyperliquid 没有本服务构建的钱包链接标准，TON 和 Cardano 的链接也只承载原生币。
这些情况下 `depositUri` 为 `null`：付款方用该链的任意钱包把 `amountIn` 发送到 `depositAddress`，
`qr` 编码的是该地址。在 Stellar 之外，本服务向 1Click 请求该 swap 专属的地址
（`depositMode: SIMPLE`），不带 memo；如果 1Click 仍然签发了 memo，它会被保存并在
`depositMemo` 中返回，必须附上，并且不会构建会丢失它的链接。

**佣金。** 组织套餐的费率——与 Stellar swap 相同的可信 `X-Plan-Swap-Fee-Bps`，绝不是请求
参数——作为一条 `appFees` 发送给 1Click，付给 `NEAR_INTENTS_FEE_RECIPIENT`（一个 NEAR 账户）。
NEAR Intents 从输入中扣除它，报价的输出已是扣除后的净额，佣金累积在 NEAR Intents 内的该账户中，
由运营方从那里提取。有费率但未配置收款账户的套餐会返回 `503 misconfigured`，而不是免费 swap。

**请设置 `NEAR_INTENTS_API_KEY`。** 没有合作伙伴 key 时 1Click 也能工作，但价格不同：没有它时
（2026-09-30 核实），每笔报价都带有 1Click 自己的 0.2% 费用，并且 `appFees` 中请求的佣金有一半
归 1Click，而不是 `NEAR_INTENTS_FEE_RECIPIENT`。

**仅限主网。** NEAR Intents 没有测试网。`dev` key 可以列出资产和报价——价格反正都是主网的——
但 `POST /v1/cross-chain-swaps` 会返回 `400 network_unsupported`：充值地址会收取真实的资金。

**Stellar 充值带有 memo。** 1Click 在同一个账户上接收所有 Stellar 充值，并按 memo 区分，因此
那里的 `depositMemo` 是必需的，SEP-7 链接以 **`MEMO_TEXT`** 形式附带它——这正是充值到该账户
所用的类型。没有 memo 或使用 `MEMO_ID` 的充值不会记入该 swap。

**状态。** `AWAITING_DEPOSIT` → `DEPOSIT_DETECTED` / `INCOMPLETE_DEPOSIT` → `PROCESSING` →
`SUCCEEDED`、`REFUNDED` 或 `FAILED`，后三者为最终状态。1Click 自己的状态词保存在
`providerStatus` 中。截止时间（`CROSS_CHAIN_SWAP_DEADLINE_SECONDS`，默认 30 分钟）过后仍在等待
的 swap 变为 `EXPIRED`；之后到达的充值会被 NEAR Intents 退款，因此 `EXPIRED` 的 swap 仍会被轮询
一天，并跟随到 `REFUNDED`。观察器与结算观察器一起运行（`OBSERVER_ENABLED`、
`OBSERVER_INTERVAL_MS`）；钱包无需回来，swap 也能完成结算。每次变化都会发出
`CROSS_CHAIN_SWAP_UPDATED`、`_EXPIRED`、`_SUCCEEDED`、`_REFUNDED` 或 `_FAILED`；后三者与支付意图
的事件一样持久且去重。

**请保存 `quoteSignature`。** 它是 1Click 对报价及其充值地址的签名——与 NEAR Intents 发生争议时
以它为准。完整的已签名报价也会在服务端保存。

**限制。** Quote：每分钟 60 次；create 与 deposit：各 20 次，按 consumer 和客户端地址计
（`429 rate_limited`）。

### 跨链 swap 路由

| 路由 | Scope | 用途 |
| --- | --- | --- |
| `GET /v1/cross-chain-swaps/assets` | `swaps:read` | NEAR Intents 可在本服务覆盖的每个网络上 swap 的代币，附带参考性的 USD 价格。仅列出可交易的代币：被标记为 deprecated 或没有价格（这类代币它都不报价）的代币不会列出，deprecated 代币会以 `asset_unsupported` 拒绝 |
| `POST /v1/cross-chain-swaps/quote` | `swaps:read` | 试算报价：输出、最小值、佣金；不持久化任何内容 |
| `POST /v1/cross-chain-swaps` | `swaps:write` | 正式报价：充值地址、memo、钱包链接和二维码；支持 `Idempotency-Key` |
| `GET /v1/cross-chain-swaps` | `swaps:read` | 该 consumer 的跨链 swap |
| `GET /v1/cross-chain-swaps/{id}` | `swaps:read` | 单笔 swap，即观察器最后一次看到的状态（共享公共 key 也可以读取，但需携带该 swap 的 `X-Record-Token`） |
| `POST /v1/cross-chain-swaps/{id}/deposit` | `swaps:write` | 上报充值交易，让 NEAR Intents 无需等待其索引器即可开始 |
## 商户手续费（你在每笔操作上的自有费用）

通过本 API 向其他企业转售这些通道的组织，可以在每笔操作上向自己的客户收取一笔费用，
链上支付到它指定的钱包。它与 Cosmos Pay 收取的套餐佣金分开，后者不变。

```json
"merchantFee": { "bps": 150, "fixed": "0.25", "wallet": "G...", "paidBy": "recipient" }
```

- **`bps` 与 `fixed`：** 费用为 `amount × bps / 10,000`（向下取整）加上 `fixed`
  （以操作的资产计，最多为其小数位数）。`bps` 最高 1,000（10%）；两者至少一个大于零。按金额计算后
  取整为零的费用会被拒绝（`400 invalid_amount`）。
- **`paidBy`：** `recipient`（默认）从 `amount` 中扣除费用；`payer` 在其之上加收，
  付款方发送 `amount` 加上费用。
- **`wallet`：** 费用支付到哪里，在费用所走的链上。
- **记录保存的内容：** 每次读取和 webhook 都带 `merchantFee`（`bps`、`fixed`、收取的
  `amount`、`asset`、`wallet`、`paidBy`），没有则为 null。使用相同 `Idempotency-Key`
  的重试必须指定相同的费用，否则返回 `409 idempotency_conflict`，与目标不同时一样。

| 操作 | 费用如何支付 |
| --- | --- |
| Stellar 兑换（`POST /v1/swaps`） | 在兑换交易中以源资产单独一笔 `payment` 支付，位于套餐佣金之后。`wallet` 是持有源资产 trustline 的 Stellar 账户（否则在构建任何东西之前拒绝） |
| Stellar 支付链接（`POST /v1/payment-intents/tx` 与 `/pay`） | 在同一个 envelope 中，在商户那笔之后，向 `wallet` 的第二笔 `payment`。`tx` intent 的 envelope 同时包含两笔。`pay` 链接做不到（SEP-7 `pay` 只付给一个账户）并且需要 `amount`：其 `uri` 为托管收银台（`PAYMENT_LINK_CHECKOUT_URL/<id>`），公开链接显示 `payerAccountRequired: true`，`POST /v1/payment-links/{id}/transaction` 根据付款方账户构建其 envelope。只有用其 memo 同时支付两部分的交易才会结算该 intent |
| 跨链兑换（`POST /v1/cross-chain-swaps`） | NEAR Intents 的第二个 app fee。`wallet` 是 NEAR 账户 id，在 NEAR Intents 内入账。App fee 是存入金额的整数基点，因此费用换算成其对应的基点并向下取整；不足一个基点的费用会被拒绝。使用 `payer` 时，套餐佣金也按更大的存入金额计算 |
| Solana 支付链接（`POST /v1/payment-intents/pay`，`chain: solana`） | Solana Pay 的 transfer request 只指定一个收款方，因此这类链接（需有 `amount`）是 Solana Pay **transaction request**：`uri` 为 `solana:<PAYMENT_LINK_API_URL>/v1/payment-links/{id}/solana-pay`，钱包向其 POST 付款方账户以获取交易：memo、携带链接 reference 的商户转账，以及手续费转账（缺少的代币账户会创建，由付款方支付）。SOL 手续费须转入已存在的账户。observer 通过 reference 找到它，且只有两部分都支付才会结算 |
| Monad 支付链接（`POST /v1/payment-intents/pay`，`chain: monad`） | 仅在启用存款地址（`MONAD_RELAYER_PRIVATE_KEY`；否则返回 `merchant_fee_unsupported`）且有 `amount` 时：地址为 `contracts/PaymentSplitForwarder.sol`（手续费的钱包和金额是构造函数的另外两个参数，因此地址承诺了它们），其构造函数先付 relayer 费用，再付商户手续费，最后付商户。链接要求的存款为金额，付款方支付手续费时再加上手续费 |
| Arc 支付链接（`POST /v1/payment-intents/pay`，`chain: arc`） | 与 Monad 相同：仅在启用充值地址（`ARC_RELAYER_PRIVATE_KEY`；未启用时完全不能创建 Arc 链接：`network_unsupported`）且有 `amount` 时，通过 `contracts/PaymentSplitForwarder.sol` 以链接的资产支付（通过 ERC-20 接口的 USDC、EURC 或其他 ERC-20） |
| Solana 兑换（`POST /v1/swaps`，`chain: solana`） | Jupiter 每笔兑换只支付一个集成方费用，已被套餐佣金使用，因此手续费转账（从源账户、以源资产支付：SOL 用 System Program 转账，否则先创建钱包的代币账户再 TransferChecked）被追加到 Jupiter 自己的 v0 交易中：复用其地址查找表已加载的账户，重写所有索引，提高其计算单元上限，并以最多 40 个账户请求路由，使其仍能放入一个数据包。SOL 手续费须转入已存在的账户 |
| 隐私支付（`POST /v1/zk-payments`） | 付款方以 XLM 向 `wallet` 进行第三笔保密转账，使该费用与付款本身一样保密。`wallet` 必须在 Cosmos Pay 的代币上持有审计方 0 下的保密账户（否则返回 `400 recipient_not_registered`），且不能是收款方或手续费账户。0.18% 的佣金仍按 `amount` 计算，记录中的 `amount` 是付款方支付的总额。confirm 以 `merchantFeeTxHash` 接收第三个哈希，并像另外两笔一样校验该转账 |
| 流动性（`POST /v1/liquidity-pools/deposit` 与 `/withdraw`） | 存入或取出会移动两种资产，因此费用为每种资产的 `bps`（向下取整），在同一笔交易中按每种资产各一笔付款支付给 `wallet`，位于存入操作之后，或位于取出操作及其套餐佣金之后；`fixed` 会被拒绝（`400 validation_failed`）。存入时，`recipient` 从金额中扣除（进入池子的更少），`payer` 在其之上加收。取出时，无论 `paidBy` 为何，费用都从取出所得中按其保证的最低金额的比例扣除。`wallet` 必须存在并对两种资产都有 trustline。记录中的 `amount` / `asset` 是资产 A 的部分，`amountB` / `assetB` 是资产 B 的部分 |
| Monad 上的兑换（`POST /v1/swaps`，`chain: monad`） | Kuru Flow 每笔兑换只支付一个推荐费用，已被套餐佣金使用，因此带商户手续费的兑换会经过 `contracts/MerchantFeeSwapRouter.sol`：由运营方针对 Kuru 的 router 部署一次，并在 `KURU_MERCHANT_FEE_ROUTER` 中指定。Kuru 以该 router 为用户报价，钱包向其发送（MON）或授权（ERC-20）输入加手续费，router 在同一笔交易中支付手续费、执行 Kuru 的 calldata、转出输出并退还 Kuru 未用完的部分，低于 Kuru 的最低值时回滚。在把地址交给钱包之前，会将已部署的代码与 artifact 比对。未设置该变量时返回 `400 merchant_fee_unsupported` |
| USDT0 转账（`POST /v1/usdt0/transfers`） | 一笔 Soroban 交易只承载一个操作，因此此类转账的操作是 `contracts/soroban/usdt0-fee-wrapper`（`USDT0_FEE_WRAPPER`）而不是 OFT：在持有人的同一授权下，它先以 USDT0 将手续费转给 `wallet`（必须对 USDT0 有 trustline），再以相同参数调用 OFT 的 `send` 并返回其回执。`recipient` 从 `amount` 中扣除手续费（发送更少），`payer` 在其之上加收。在把交易交给持有人之前，会校验已部署的 wasm 及其绑定的 OFT 和代币。未设置该变量时返回 `400 merchant_fee_unsupported` |

以上每项操作都接受该字段。若本部署未配置某项操作所需的合约（`KURU_MERCHANT_FEE_ROUTER`、
`USDT0_FEE_WRAPPER`），该操作返回 `400 merchant_fee_unsupported`。

## 从 Stellar 发送 USDT0（LayerZero）

[USDT0](https://docs.usdt0.to) 是 Tether 的全链 USDT。在 Stellar 上，它是经典资产 `USDT0:GATISXX6BZ6NC7IKQBY37CJD4SOZL3CYZJWXEDG6JVIY4WBS6KXJHN6Q`，背后是 LayerZero 的 OFT 合约（`CBOWOLFSDM5PZXNFIVDMP5NZ7U2GSIHED6H6R446QOHF266XINKUMMF6`），而 OFT 的用途就是把它发送到其他网络：`send` 在 Stellar 上销毁 USDT0，由 LayerZero 交付。在 Ethereum 上到账的是**原生 USDT**（那里的对端是 Tether 的 OFT adapter，它解锁真实的 USDT）；在其余 20 条路由上到账的是 USDT0。每条路由都接收 EVM 收款地址。`/v1/usdt0` **从 Stellar** 发送：持有者签署一笔 Soroban 交易（用 Freighter，或通过 SEP-7 链接），与 swap 一样，本服务是非托管的。它通过模拟向 OFT 报价、构建交易、检查签名后的副本正是这笔交易、转发它，并在 LayerZero Scan 上跟踪该消息。

```
routes → quote → create (unsigned XDR + SEP-7 link) → the holder signs
       → POST /submit (or the wallet broadcasts it) → GET /{id} → SUBMITTED → DELIVERED / FAILED
```

**仅限主网。** Stellar 测试网上没有 USDT0。`dev` key 读取 `GET /v1/usdt0/routes` 得到 `available: false` 且没有路由，报价、构建和提交都返回 `400 network_unsupported`。

**两笔费用，都以 XLM 计，都由持有者支付。** LayerZero 的消息费（`nativeFee`：2026-10-25 时到 Ethereum 约 3.5 XLM，到其他网络 0.13 至 0.5 XLM；随 LayerZero 的价格源变动）和 Stellar 网络费（`networkFee`：约 1.45 XLM 的 Soroban 资源费，其中一部分由网络退还）。交易向 LayerZero 提供 `nativeFeeLimit`，即报价加 20%：交易在构建几分钟后才上链，低于当时费用的出价会在链上失败，且仍要支付网络费。端点收取实际费用，并在同一笔交易中把余额退还给持有者（已在主网上通过模拟验证），因此这份缓冲不花钱，但账户必须持有它。

**粉尘。** 该资产有 7 位小数，OFT 承载 6 位，因此 `amount` 的第 7 位小数无法跨链。它就是 `dust`，留在账户中：`amountSent` 是 OFT 实际取走的数额。低于 0.000001 USDT0 的金额全是粉尘，以 `400 invalid_amount` 拒绝。`amountReceived` 也是链上下限：交易宁可失败，也不会少交付。

**在构建任何内容之前拒绝**（`400`）：源账户不存在（`validation_failed`）、不信任 USDT0（`trustline_missing`）、持有的 USDT0 少于转账所需，或持有的 XLM 不足以同时覆盖最低余额、挂单、费用上限和网络费（`insufficient_balance`，并说明需要补充多少 XLM）；收款方不是 EVM 地址或 EIP-55 校验和错误（`validation_failed`）；金额超出 OFT 的限额（`invalid_amount`）。OFT 自身拒绝的情况返回 `400 provider_error`，并附带其合约错误。

**状态。** `PENDING`（已构建）→ `SUBMITTED`（已上 Stellar 账本；LayerZero 正在交付，`guid` 是其消息 id）→ `DELIVERED`（附 `destinationTxHash`）或 `FAILED`（附 `failureReason`）。`EXPIRED` 表示交易在 `expiresAt`（`STELLAR_TX_TIMEOUT`）之前始终没有上账本。没有后台观察器：`GET /v1/usdt0/transfers/{id}` 会从 Stellar 账本（钱包可能自己广播 SEP-7 链接，而从不调用 submit）和 LayerZero Scan 的公开 API（`scan.layerzero-api.com`，优先按 guid 查询）刷新 `PENDING` 或 `SUBMITTED` 的转账，每笔转账每 15 秒最多一次，任一方不可用时就用已存储的行回答。`scanStatus` 是 Scan 自己的状态词：`PAYLOAD_STORED` 和 `BLOCKED` 保持为 `SUBMITTED`，因为任何人都可以在目标网络上清除它们。每条路由的交付都需要约 27 分钟（Scan 在 2026-10-25 列出的 45 笔来自 Stellar 的转账耗时 1,612 至 1,661 秒），因为 LayerZero 的验证者要等待 Stellar 的确认。

**通常没有二维码。** Soroban 交易的账本 footprint 使其 XDR 约有 7,000 个字符，超出二维码的容量，因此 `qr` 通常为 `null`：请用已连接的钱包或通过 `uri` 链接签名。

**佣金：套餐费率，通过手续费 wrapper 收取。** 一笔 Soroban 交易只承载一个操作，因此佣金与商户手续费经过同一个合约（`USDT0_FEE_WRAPPER`，见下文）：按 `amount` 的 `feeBps` 计算并向下取整，以 USDT0 支付给 `STELLAR_SWAP_FEE_WALLET`（必须对 USDT0 有 trustline，否则 `503 misconfigured`），其余部分发送。未配置 wrapper 时，转账不收取佣金（`feeBps: 0`），这是产品负责人的决定（2026-10-26）。

**商户手续费通过合约收取。** 使用 `merchantFee`（见 **商户手续费**）时，操作是 wrapper 的 `send`（`USDT0_FEE_WRAPPER`）：它在持有人的同一授权下，以 USDT0 将手续费转给手续费钱包，并以相同参数调用 OFT 的 `send`，然后返回 OFT 的回执，因此转账仍按同一个 guid 跟踪。只需部署一次，没有所有者：`USDT0_OFT=CBOWOLFSDM5PZXNFIVDMP5NZ7U2GSIHED6H6R446QOHF266XINKUMMF6 USDT0_SAC=CBSJZEIO5C7KC2SF3MKSNXXJSW5G3VTNBX4ATMKUI3B2MR4JKM4R26YF; stellar contract deploy --wasm contracts/soroban/usdt0-fee-wrapper/usdt0_fee_wrapper.wasm --network mainnet -- --oft "$USDT0_OFT" --token "$USDT0_SAC"`。

**RPC。** 所有调用都经过 Stellar 主网的 Soroban RPC，即 `STELLAR_RPC_URL_MAINNET`（默认是 Gateway.fm 的公共端点，有速率限制：生产环境请设置服务商的端点）。使用前会校验其 passphrase，连到其他网络的节点会返回 `503 misconfigured`。

**限制。** Quote：每分钟 60 次；create 与 submit：各 20 次，按 consumer 和客户端地址计（`429 rate_limited`）。共享公共 key 可以调用除列表之外的所有路由；读取或提交单笔转账需要其创建时返回的 `publicToken`，以 `X-Record-Token` 发送。

### USDT0 路由

| 路由 | Scope | 用途 |
| --- | --- | --- |
| `GET /v1/usdt0/routes` | `swaps:read` | USDT0 可从 Stellar 到达的网络、每个网络上到账的内容、代币与 OFT |
| `POST /v1/usdt0/quote` | `swaps:read` | 通过模拟得出到账数额、粉尘、LayerZero 的费用与所提供的上限；不持久化任何内容 |
| `POST /v1/usdt0/transfers` | `swaps:write` | 未签名的 `send` 交易（XDR 与 SEP-7 链接）；支持 `Idempotency-Key` |
| `GET /v1/usdt0/transfers` | `swaps:read` | 该 consumer 的转账（共享公共 key 不可调用） |
| `GET /v1/usdt0/transfers/{id}` | `swaps:read` | 单笔转账，从账本和 LayerZero Scan 刷新 |
| `POST /v1/usdt0/transfers/{id}/submit` | `swaps:write` | 转发已签名交易并等待上账本：`SUBMITTED`，附 guid |

## 从 Stellar 发送 USDC（USDC 桥，Circle CCTP）

`/v1/cctp` 通过 Circle 的 Cross-Chain Transfer Protocol（CCTP V2）及其 Forwarding Service，
把 Stellar 上的 USDC 发送为 Ethereum、Arbitrum、Avalanche、Base、Monad、Optimism、Polygon 和
Solana 上的**原生 USDC**：USDC 在 Stellar 上销毁，Circle 证明这次销毁，Circle 的 relayer 在目标
网络铸造并从铸造的金额中扣取费用，因此在目标网络无需签名或付费。持有人只签一笔 Soroban 交易：
Creit Tech 的不可变路由合约（`CBZV3HBP672BV7FF3ZILVT4CNPW3N5V2WTJ2LAGOAYW5R7L2D5SLUDFZ`）执行
`exec`，依次包含套餐佣金的 `USDC.transfer`、向 TokenMessengerMinter
（`CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL`）恰好授权销毁金额的 `approve`，
以及 `deposit_for_burn_with_hook`。模拟记录的授权必须恰好是这棵树，否则不交出任何交易。无需在
Circle 注册，也无需密钥：证明 API（Iris，`CCTP_IRIS_API_URL`）是公开的。

```
routes → quote → create (unsigned XDR + submitToken) → the holder signs
       → POST /transfers/submit → GET /transfers/{hash}: attesting → forwarding → complete
```

**仅限主网**，与 USDT0 相同：`dev` 密钥读取路由时得到 `available: false`，其他路由返回
`400 network_unsupported`。**费用：**以 USDC 计的套餐佣金（与 swap 相同，付给
`STELLAR_SWAP_FEE_WALLET`，它必须信任 USDC）；从销毁金额中扣除的 Circle `maxFee`（转发费加
协议费；Circle 可能全额收取，所以 `amountReceived` 是最差情况）；以及以 XLM 计的 Stellar 网络费。
Stellar 上的 USDC 有 7 位小数，CCTP 只承载 6 位，所以第 7 位留在账户中作为 `dust`。Solana
收款人是钱包地址：USDC 铸造到其 USDC 代币账户；该账户尚不存在时，hook 会请 relayer 开立它
（`recipientSetup`，费用更高）。

**无状态。**没有数据表：转账按其 Stellar 交易哈希，从 Iris 和账本跟踪。提交只转发本服务为同一
consumer 构建的交易：创建时返回 `submitToken`，即用从 `APISIX_GATEWAY_SECRET` 派生的密钥对
consumer 和哈希计算的 HMAC，提交会拒绝其他任何交易。轮换该密钥会使尚未提交的交易的 token 失效。
Iris 会封禁每秒超过 35 次请求的地址，所以其响应会复用几秒。

### USDC 桥路由

| 路由 | Scope | 用途 |
| --- | --- | --- |
| `GET /v1/cctp/routes` | `swaps:read` | USDC 从 Stellar 可到达的网络，及其 domain 和代币 |
| `POST /v1/cctp/quote` | `swaps:read` | 佣金、销毁金额、Circle 的费用上限和最差情况下的到账金额；不持久化任何内容 |
| `POST /v1/cctp/transfers` | `swaps:write` | 未签名的路由交易及其 `submitToken`；`maxFee` 会拒绝已上涨的费用（`quote_expired`） |
| `POST /v1/cctp/transfers/submit` | `swaps:write` | 连同 `submitToken` 转发已签名交易，并最多等待账本 30 秒 |
| `GET /v1/cctp/transfers/{hash}` | `swaps:read` | 转账进行到哪一步，依据 Circle 的证明 API 和账本 |

### 串联路由：只收一次佣金

串联多个环节的路由只收一次计划佣金，收在最先执行的环节上：先在 Stellar 上兑换成 USDC，再走 USDC 桥；先在 Stellar 上兑换成 USDT0，再走 USDT0 桥以及该桥付款的跨链兑换；或者从已在 Stellar 上的 USDT0 出发，先建跨链兑换，再由 USDT0 桥付款到它的存款地址。后续环节用 `routeLeg: true` 报价（不收佣金，也不做任何检查：报价不移动任何资金），并用 `routeAfter` 创建，指明已付款的那个环节。`src/route-legs/` 确认它确实接续那个环节后，它就以零佣金构建：

- 该环节属于调用方本人，在主网上；使用共享公钥时，需带上它的记录令牌（`routeAfter.recordToken`）；
- 兑换已上账、收过佣金、买入的正是下一环节发送的资产、入账到签署下一环节的账户，并且交付的数量不少于下一环节发送的数量；跨链兑换仍在等待存款、收过佣金，且 USDT0 桥恰好付款到它的存款地址，交付的数量不超过它接收的数量；
- 付款的环节创建不超过 30 分钟（`ROUTE_LEG_WINDOW_MS`）；
- 每个付款的环节对每种环节只能被接续一次（`route_leg`）：从同一账户、以同一序列号重建的桥会替换原记录，因为两笔交易中只有一笔能上账。
- 在一笔兑换成 USDT0 之后，USDT0 桥和跨链兑换只有作为同一条路由才一起免佣金：跨链兑换一旦开启，桥必须付款到它的存款地址；在桥之后开启的跨链兑换自付佣金。

其他情况一律返回 `route_leg_refused`（400；若已有其他环节接续则为 409），绝不改为收费：调用方展示的是一次佣金。USDT0 桥付款到存款地址后跨链兑换被退款时，该路由不收任何佣金。

## 隐私支付（Stellar 上的保密金额）

**隐私支付**是金额在链上隐藏的支付。它在 Cosmos Pay 自己部署的 OpenZeppelin Confidential Token 实例（`stellar-confidential` 0.8.0）上进行：余额是 Pedersen 承诺，每笔转账都携带一个由该代币在链上验证的 UltraHonk 证明，金额则加密后发送给收款方和审计方。该代币的审计方注册表（auditor registry）由 Cosmos Pay 部署，因此其上每个账户的审计方密钥（id 0）都由 Cosmos Pay 持有，它能读取在那里进行的每笔转账的金额。其他观察账本的人都读不到。

**为什么代码里写的是 ZK。** 所有面向人阅读的内容都称其为隐私支付。路由、变量、数据表和错误码则称其为 ZK 支付（`/v1/zk-payments`、`/v1/zk-checkout`、`ZK_PAYMENTS_*`、`zk_payment`、`ZK_PAYMENT_SUCCEEDED`），得名于让金额保持私密的零知识证明（zero-knowledge proofs）。

**目前仅限测试网。** 该代币包装的是原生 XLM。在运营方于主网部署并设置 `ZK_PAYMENTS_MAINNET_*` 之前，主网保持关闭：在此之前，`prod` key 的 `GET /v1/zk-payments/config` 返回 `enabled: false`，创建请求返回 `400 network_unsupported`。

**佣金：每笔支付 0.18%（18 bps）**，即 `src/zk-payments/zk-payments.constants.ts` 中的 `ZK_PAYMENT_FEE_BPS`，在每个部署上都相同。对金额为 `amount` 的支付，`feeAmount = ceil(amount_in_stroops * 1 / 10000)` stroops，至少为 1，且 `netAmount = amount - feeAmount`：商户收到净额，Cosmos Pay 收取手续费，付款方总共支付 `amount`。净额为零的金额会被拒绝（`400 invalid_amount`）。

```
merchant: POST /v1/zk-payments (recipient registered on the token)
payer:    GET  /v1/zk-checkout/{id}
          -> confidential transfer of netAmount to the recipient
          -> confidential transfer of feeAmount to the fee account
          POST /v1/zk-checkout/{id}/confirm { paymentTxHash, feeTxHash }
          -> both read back from the chain and decrypted with the auditor key
          -> SUCCEEDED + ZK_PAYMENT_SUCCEEDED webhook
```

**两个前缀。** 商户的路由位于 `/v1/zk-payments` 下，需要 API key；付款方的路由位于 `/v1/zk-checkout` 下，不需要 key（`@Public()`，按客户端地址计预算）。这样拆分是为了网关：APISIX 以前缀路由提供无 key 读取，而这只有在该前缀下没有任何路由需要 key 时才可行。商户的保密账户页面（注册、余额、提取）同样没有会话，因此它从 `GET /v1/zk-checkout/config?network=testnet`（或 `public`）读取其证明所针对的合约：与需要认证的 `GET /v1/zk-payments/config` 使用同一个构建函数，返回同样的答复。其中的所有内容都是链上公开数据；审计方私钥永远不会离开服务器。

**收款方必须先注册。** `POST /v1/zk-payments` 通过 Soroban RPC 读取收款方的保密账户，并拒绝在该代币上没有账户、或在其他审计方下注册的收款方（`400 recipient_not_registered`）：向它的转账会在付款方已经花掉一个证明之后在链上失败。

**confirm 校验什么，按此顺序。** `POST /v1/zk-checkout/{id}/confirm` 通过 Soroban RPC 读回两笔交易，并且只有在以下条件全部满足时才结算该支付：

1. 两个哈希都没有结算过其他隐私支付，无论属于哪个商户（在向链查询任何内容之前先在数据库中检查；`409 transaction_already_settled`）；
2. 两笔交易都存在（`transaction_not_found`）且执行成功（`transaction_rejected`）；
3. 每笔交易都是对该支付所用代币的单个 `confidential_transfer` 调用，并带有一个 `transfer` 事件；
4. 两笔交易所在账本的关闭时间都落在该支付开放期间：不早于其创建时间减去一分钟的时钟偏差，也不晚于 `expiresAt`（`expired`）；
5. 两笔交易来自同一个账户（`payer_mismatch`）；
6. 支付转账发给收款方，手续费转账发给手续费账户；
7. 每笔转账用审计方密钥解密后都恰好等于 `netAmount` 或 `feeAmount`，在两个审计方通道上都是如此，并且解密出的 opening 与调用所携带的转账承诺（`C_transfer`）一致。

第 3、6、7 步针对相应的那一笔转账返回 `payment_transfer_mismatch` 或 `fee_transfer_mismatch`。被拒绝时支付保持 `PENDING`；用某笔支付结算时所用的同一组哈希再次 confirm，会再次得到同样的答复。

**带商户手续费时**（创建时传 `merchantFee`，见 **商户手续费**），付款方进行第三笔转账，将 `merchantFee.amount` 转给 `merchantFee.wallet`，confirm 以 `merchantFeeTxHash` 接收其哈希：此类支付必须提供，其他支付则拒绝。它与另外两笔一起按相同顺序经过每一步；不符时返回 `merchant_fee_transfer_mismatch`。

**confirm 不是金额预言机（oracle）。** 它是公开的，会解密交给它的任何内容，因此它从不透露某个金额解密后是多少，并且最后才比较金额：在某笔转账关闭之后才创建的支付，会因时间窗口而拒绝该转账；用自己账户发起的手续费转账，也无法为别人的支付转账作担保。修改它时请保持这个顺序。

**状态。** 确认之前为 `PENDING`，之后为 `SUCCEEDED`。不会存储 `EXPIRED`：超过 `expiresAt` 的 `PENDING` 支付在每个响应和列表过滤中都读作 `EXPIRED`，并且仍然可以被确认，因为在 `expiresAt` 之前关闭的转账已经支付了它。`expiresInMinutes` 默认为 60，最多七天。

**尽快确认。** Soroban RPC 只在有限的时间窗口内保留交易（SDF 的测试网 RPC 约为七天）；超过之后，confirm 返回 `transaction_not_found`。收银页会在转账之后立即确认。

**限制。** 创建：每分钟 30 次，按 consumer 和客户端地址计。无 key 读取（`/config` 和 `/{id}` 共用一个预算）：每分钟 60 次，按客户端地址计。Confirm：每分钟 20 次，按客户端地址计。超出时均返回 `429 rate_limited` 并带有 `Retry-After`。

**部署：** 通过 APISIX 的无 key 路由（不带 `key-auth`）提供 `/v1/zk-checkout/*`，与 `/v1/payment-links/*` 相同。本服务在那里不发送 CORS 头，由该路由的 CORS 插件添加。

### 部署测试网代币

```bash
npm run zk:deploy-testnet -- --env-file .env --secrets-file .zk-secrets/testnet.json
npm run zk:e2e-testnet
```

`scripts/zk/deploy-testnet.ts` 不需要 Rust 构建，也不需要真实资金：它使用一个由 Friendbot 注资的一次性部署账户，从测试网上保密代币演示（demo）的审计方注册表和 vanilla 代币实例读取它们的 wasm 哈希；部署一个新的审计方注册表（admin 和 manager 均为该部署账户），在 id 0 下登记 Cosmos Pay 的密钥 `K_aud = k·H`；部署一个基于原生 XLM、使用该 demo 验证器的新 vanilla 代币（验证器已注册其 v0.8.0 验证密钥，且验证是公开的）；检查 `addr_f` 奇偶性（parity）；并用在 Node 中生成的注册证明把手续费账户注册到该代币上。带 `--env-file` 时，它把 `ZK_PAYMENTS_TESTNET_*` 这组变量写入该文件；带 `--secrets-file` 时，把运营方的密钥（注册表 admin，以及手续费账户的私钥和保密支出标量，用于提取已收取的手续费）写入那个文件；两者都不带时则全部打印出来。服务器不需要运营方的任何密钥。再次运行时，它会在链上校验已配置的这组合约，而不是重新部署；`--redeploy` 会部署一套全新的合约，旧代币上进行过的每笔支付都会因此被搁浅。

`scripts/zk/e2e-testnet.ts` 是真实链上的检查。它使用 Friendbot 账户注册一个商户和一个付款方，通过该模块自己的 service 创建支付，存入、合并，完成两笔转账，并通过该模块自己的 confirm 进行确认：错误的金额被拒绝，正确的金额完成结算，且哈希无法被复用。随后它支付一笔带商户手续费的支付：第三笔转账转入第三个已注册账户，confirm 只有在三个哈希齐全时才结算。

**测试网会被重置**，每隔几个月一次，其上的合约也随之消失：重置之后请重新运行部署。它复用的验证器是 demo 的；如果那个验证器不存在了，部署会一直失败，直到存在一个带有 v0.8.0 密钥的验证器、并在脚本中写明它为止。

### 隐私支付路由

| 路由 | Scope | 用途 |
| --- | --- | --- |
| `GET /v1/zk-payments/config` | `payments:read` | 该 key 所在网络的配置：代币、注册表、审计方 id、佣金、手续费账户 |
| `POST /v1/zk-payments` | `payments:write` | 向已注册的商户创建一笔支付；支持 `Idempotency-Key` |
| `GET /v1/zk-payments` | `payments:read` | 该 consumer 的隐私支付，按当前读取到的状态过滤 |
| `GET /v1/zk-payments/{id}` | `payments:read` | 单笔支付，即其所有者看到的样子 |
| `GET /v1/zk-checkout/config` | 无，`@Public()` | 同样的配置，针对 `?network=testnet` 或 `public`，供没有 key 的页面使用 |
| `GET /v1/zk-checkout/{id}` | 无，`@Public()` | 付款方看到的支付：转多少、转给谁、在哪些合约上 |
| `POST /v1/zk-checkout/{id}/confirm` | 无，`@Public()` | 用两笔转账（带商户手续费时为三笔）结算它，并在链上校验 |

## 别名 — 可认领的支付标识

别名让付款方可以输入 `emanuel250`，而不是 `GA5ZSE…`。付款方在转账前一刻信任的正是这个名称，因此下面的规则很严格：一旦出错，就是一笔打到错误账户的付款。

### 通过证明对密钥的控制来认领，而不是靠申请

```
wallet ──1. POST /v1/aliases/challenges {name, address, network} ──▶ nonce + the EXACT message to sign
wallet ──2. signs SHA-256(domain ‖ 0x00 ‖ uint32be(length) ‖ message) with that address's key
wallet ──3. POST /v1/aliases {name, email, nonce, signature} ────────▶ alias bound to the calling consumer
```

- **对服务返回的消息原样签名。** 不要在客户端自行重建。
- **签名覆盖的是带域标签的摘要，绝不是交易。** 该流程中签名的任何内容都无法提交到网络，而且域（`Cosmos Pay alias claim v1`）专属于本功能，因此从其他 dapp 获得的签名无法用作认领。
- **用途包含在被签名的字节中**（`CLAIM`、`ADD_ADDRESS`、`RECOVER`），因此为添加地址而收集的签名无法被重放来完成恢复。
- **地址来自 challenge，而不是认领请求体。** 认领请求没有地址字段，因此没有人能为一个地址签名、却注册另一个地址。
- **challenge 是一次性的，有效期五分钟。** 签名在 challenge 被消耗*之前*验证，因此无效签名无法消耗别人的 nonce；而消耗操作是一次 compare-and-swap。
- **竞争由 `alias.name` 上的唯一索引裁决**，而不是靠预检查；落败的一方收到 `409 alias_taken`。

### 标识的命名规则

小写 `a-z`、`0-9` 和 `_`（不能位于首尾），3–32 个字符，在判定唯一性之前统一转为小写。不允许 Unicode：同形字符的集合是无界的，没有任何规范化能让西里尔字母 `а` 显示在金额旁边时变得安全。同样会被拒绝的还有：保留词（`admin`、`support`、`cosmospay`、`stellar`……），以及任何看起来像 Stellar 账户的名称（`g` 或 `m` 后跟 20 个或更多 base32 字符）。规则位于 `src/aliases/alias-name.ts`。

### 多个地址，一个名称

一个别名最多可以指向跨网络的 20 个地址——手机、桌面端、冷钱包、testnet——且每个网络恰好有一个主地址，由部分唯一索引强制保证。添加地址需要**两项**证明：调用方拥有该别名，并且新地址对它自己的 `ADD_ADDRESS` challenge 进行签名。最后一个剩余的地址无法被移除（请改为释放别名），且一个消费者最多可持有 25 个别名。

处于 `SUSPENDED` 状态的别名（运营方冻结）不会解析到任何地址。

### 恢复经由邮箱，由本服务发送

认领时会记录一个恢复邮箱，这样丢失密钥并不意味着失去这个名称。恢复流程如下：

1. 钱包（任何持有 `payments:write` 的 key，包括共享公共 key）调用 `POST /v1/aliases/:name/recovery {email}`。无论标识与邮箱是否匹配，响应始终是 `{ accepted: true }`；匹配时，本服务会把一个一次性 token（30 分钟，仅以 SHA-256 形式存储）**通过邮件发送**到登记的邮箱。token 永远不会出现在响应中。
2. 用户为新密钥获取一个 `RECOVER` challenge，并使用自己的 API key 调用 `POST /v1/aliases/:name/recovery/complete {token, address, network, nonce, signature}`。两项证明缺一不可：token 证明邮箱，签名证明密钥。
3. 所有权转移到发起调用的消费者，并且**之前的所有地址都会被移除**，因此持有旧密钥的人不会再收到付款。

任何人都可以发起恢复，因为 token 只会到达邮箱：陌生人最多只能让所有者收到一封邮件。这有两重限制——每个地址每 10 分钟 5 次发起（`429 rate_limited`），以及无论谁请求，每个别名每分钟最多一封邮件（该分钟内的重复请求得到同样的响应且不发送任何内容）。没有配置邮件发件人的部署会返回 `503 misconfigured`。被冻结的别名无法被恢复。

一个恢复 token 最多可以被提交**五**次。即使某次提交的 challenge 或签名验证失败，也会算作一次用量，第六次会被拒绝；此时所有者可以重新发起一次恢复。一个与该别名任何一次有效恢复都不匹配的 token 会得到同样的 `400 alias_recovery_invalid`，且不会改变任何状态，因此没有人能靠发送垃圾 token 来耗尽所有者发起的恢复次数。`POST /v1/aliases/:name/recovery/complete` 每 10 分钟允许 10 次调用，`POST /v1/aliases/challenges` 每 10 分钟允许 30 次调用，均按消费者和客户端地址计算（`429 rate_limited`）。

过期的 challenge 和恢复记录会在过期一天后由 `AliasChallengeSweeperService` 删除（每小时一次，每个周期只有一个副本执行）。

### Solana 与 Monad 上的地址

别名除 Stellar 账户外，还可以指向 Solana 和 Monad 账户。`POST /v1/aliases/challenges`、
`POST /v1/aliases/{name}/addresses` 和 `POST /v1/aliases/{name}/recovery/complete` 接受可选
的 `chain`；此时挑战消息带有 `chain:` 行，把签名绑定到该链。Stellar 仍对带帧的摘要签名；
Solana 用 ed25519 对挑战文本签名，Monad 用 EIP-191 `personal_sign`。默认地址按链和网络
区分，因此添加 Solana 地址永远不会降级 Stellar 地址。`GET /v1/aliases/resolve/{name}` 默认
在 Stellar 上解析，除非 `?chain=` 指定了其他链——不指定链的钱包永远不会拿到它无法支付的
地址——`GET /v1/aliases/by-address/{address}` 则根据地址本身的格式判断链。Monad 地址以
EIP-55 写法保存和匹配。

Arc 地址的用法与 Monad 地址相同（`chain: arc`、EIP-191、EIP-55）。仅凭地址无法区分 Arc 和 Monad，因此不带 `?chain=` 的 `by-address` 会把 `0x` 地址当作 Monad：要在 Arc 上查询，请传 `?chain=arc`。

### 路由

| 方法 | 路径 | Scope | 说明 |
| ------ | ---- | ----- | ----------- |
| GET | `/v1/aliases/resolve/:name` | `payments:read` · 公共 key | 别名解析到的地址（可用 `?network=` 过滤） |
| GET | `/v1/aliases/availability/:name` | `payments:read` · 公共 key | 某个标识是否可认领，如不可认领则说明原因 |
| GET | `/v1/aliases/by-address/:address` | `payments:read` · 公共 key | 指向某个地址的别名 |
| POST | `/v1/aliases/challenges` | `payments:write` | 一个 nonce 以及需要签名的确切消息 |
| POST | `/v1/aliases` | `payments:write` | 通过签名认领别名 |
| GET | `/v1/aliases` | `payments:read` | 调用方的别名 |
| POST | `/v1/aliases/:name/addresses` | `payments:write` | 添加地址，由该地址签名 |
| DELETE | `/v1/aliases/:name/addresses/:addressId` | `payments:write` | 移除地址 |
| DELETE | `/v1/aliases/:name` | `payments:write` | 释放别名 |
| POST | `/v1/aliases/:name/recovery` | `payments:write` | 发起恢复 → token 通过邮件发送给所有者 |
| POST | `/v1/aliases/:name/recovery/complete` | `payments:write` | 使用 token 和新密钥的签名完成恢复 |

## BlindPay — onramp / offramp / KYC（法币 ⇄ 稳定币）

> **原生插件。** 本节的全部内容都是 `blindpay` 插件（`src/native-plugins/blindpay/`），
> 仅当 `PLUGINS_ENABLED` 包含 `blindpay` 时提供——参见*原生插件：BlindPay 与 DeFindex*。
> BlindPay 在 Stellar、Solana、EVM 链（Ethereum、Base、Arbitrum、Polygon）和 Tron 上结算；
> **Monad 不是 BlindPay 支持的网络**，因此其上没有法币出入金通道。

除了链上支付意图之外，本服务还集成了 [BlindPay](https://www.blindpay.com/docs)，用于在**法币与稳定币**之间转移资金：入金（**onramp / payin**）、出金（**offramp / payout**），以及两者背后必需的 **KYC**（BlindPay *receiver*）。我们**为每个 API key 环境运行一个平台级 BlindPay 实例**——`prod` key 使用生产实例（`BLINDPAY_API_KEY` + `BLINDPAY_INSTANCE_ID`），`dev` key 使用开发实例（`_DEV` 变量）；每个 receiver/钱包/银行账户/payin/payout 都会镜像到我们的 Postgres 中，并**限定在发起调用的 APISIX 消费者范围内**，因此每个集成方只能看到自己的记录。本服务**从不持有区块链密钥**——offramp 返回需要签名的内容（EVM `approve` 合约 / Stellar XDR），并接收签名后的交易，与支付意图完全一样。

状态变更通过 BlindPay 的 **Svix webhook** 同步（基于原始请求体验证），并通过现有的分发器以新的事件类型（`RECEIVER_UPDATED`、`PAYIN_*`、`PAYOUT_*`）**重新发送**到集成方自己的 webhook 端点。

**在请求 BlindPay 创建 payin 或 payout 之前，先记录它。**
`POST /v1/onramp/payins` 和 `POST /v1/offramp/payouts` 先写入一行状态为 `pending_provider` 的记录，其中带有报价及其执行密钥，然后以该密钥作为 `Idempotency-Key` 调用 BlindPay，最后补上服务商 id。因此，超时或调用之后的写入失败留下的是一行记录，而不是一笔这里无人知晓的付款：用同一报价重试同一个创建请求会复用这一行并重放该密钥，BlindPay 的 webhook 也会按 `quote_id` 补全这一行。在拥有服务商 id 之前，租户读取不会返回这些行。一小时后仍没有 id 的行会变为 `provider_unconfirmed` 并记录日志供运维处理——不会有任何东西重新发送创建请求，因为调用方可能已在此期间通过另一个报价付款。BlindPay 的拒绝（除 408 和 409 之外的任何 4xx）会删除该行。

**匹配不到任何行的 webhook 不会被丢弃。** payin 或 payout 事件会通过它所执行的报价进行归属——归属到生成该报价的 consumer——并在那里创建或修复镜像。仍无法归属的事件会被确认但保持打开状态，BlindPay 对账器（随 `OBSERVER_ENABLED` 开启，每分钟一次，同一时间只在一个副本上运行）会在七天内从 BlindPay 重新读取它，并在每次未命中时记录其 `svix-id`，以便从 Svix 控制台重放该投递。同一个对账器还会重新读取 webhook 停止到达的未结 payin 和 payout，并修复其状态。`PAYIN_COMPLETED` 和 `PAYOUT_COMPLETED` 对每个 payin 或 payout 只发送一次，无论哪条路径最先看到完成——webhook、使用新 `svix-id` 的重发，还是对账器。

| 方法 | 路径                                                  | Scope          | 说明 |
| ------ | ----------------------------------------------------- | -------------- | ----------- |
| POST   | `/v1/kyc/receivers`                                   | `kyc:write`    | 创建 receiver（开始 KYC/KYB） |
| GET    | `/v1/kyc/receivers` · `/:id`                          | `kyc:read`     | 列表 / 详情（获取详情时会刷新 KYC 状态） |
| PATCH  | `/v1/kyc/receivers/:id`                               | `kyc:write`    | 更新 receiver（进入 BlindPay 后，身份字段需要提升权限的 key） |
| DELETE | `/v1/kyc/receivers/:id`                               | `kyc:write`    | 删除 receiver |
| POST   | `/v1/kyc/upload`                                      | `kyc:write`    | 上传 KYC 文档 → `file_url` |
| GET    | `/v1/kyc/rails` · `/v1/kyc/bank-details?rail=`        | `kyc:read`     | 支付通道目录 / 必填字段 |
| POST   | `/v1/kyc/receivers/:id/wallets`                       | `kyc:write`    | 注册区块链钱包 |
| GET    | `/v1/kyc/receivers/:id/wallets/sign-message`          | `kyc:read`     | 待签名消息（安全 EOA 流程） |
| POST   | `/v1/kyc/receivers/:id/bank-accounts`                 | `kyc:write`    | 添加法币银行账户（任意支付通道） |
| POST   | `/v1/onramp/quotes`                                   | `onramp:write` | 为 payin 报价（约 5 分钟后过期） |
| POST   | `/v1/onramp/payins`                                   | `onramp:write` | 创建 payin → 入金指引 |
| GET    | `/v1/onramp/payins` · `/:id`                          | `onramp:read`  | 列表 / 详情（获取详情时会刷新状态） |
| POST   | `/v1/onramp/trustline`                                | `onramp:write` | 构建未签名的 Stellar trustline XDR |
| POST   | `/v1/onramp/receivers/:id/virtual-accounts`           | `onramp:write` | 创建虚拟账户 |
| POST   | `/v1/offramp/quotes`                                  | `offramp:write`| 为 payout 报价（EVM → `approve` 合约） |
| POST   | `/v1/offramp/payouts/authorize`                       | `offramp:write`| 构建未签名的 Stellar/Solana payout 交易 |
| POST   | `/v1/offramp/payouts`                                 | `offramp:write`| 根据报价创建 payout |
| GET    | `/v1/offramp/payouts` · `/:id`                        | `offramp:read` | 列表 / 详情（获取详情时会刷新状态） |
| POST   | `/v1/offramp/payouts/:id/documents`                   | `offramp:write`| 附加合规文件 |
| POST   | `/v1/blindpay/webhooks`                               | _公开_         | 入站 BlindPay（Svix）webhook |

金额是**以最小货币单位表示的整数**（例如 `$123.45` → `12345`）。请在 BlindPay 仪表盘中将 webhook 配置为 `<gateway>/v1/blindpay/webhooks`，并将 `BLINDPAY_WEBHOOK_SECRET` 设置为该端点的签名密钥——完整的 `whsec_…` 值。当它的 key 解码后不足 24 字节时服务会拒绝启动，且无论如何验证器都会拒绝这样的 key：无效的 base64 会解码成一个空 key，任何人都能用它来伪造签名。将 `BLINDPAY_*` 变量留空即可禁用该功能：相关路由随后返回 `503` `misconfigured`；在 `BLINDPAY_WEBHOOK_SECRET` 未设置期间，入站 webhook 也同样如此。见 `.env.example`。

**`dev` key 永远不会访问生产实例。** key 的环境决定使用哪个 BlindPay 实例，就像它决定 Stellar 网络一样；每一条镜像行都会记录它来自哪个实例，因此同一租户的 `dev` 和 `prod` key——同一个消费者——看到的是相互独立的 receiver、钱包、银行账户、报价、payin 和 payout。未配置开发实例时，BlindPay 路由会对 `dev` key 返回 `503` `misconfigured`。请把两个实例的仪表盘 webhook 都指向同一个 `<gateway>/v1/blindpay/webhooks`，并为开发实例设置 `BLINDPAY_WEBHOOK_SECRET_DEV`：一次投递用哪个密钥验证通过，就说明它来自哪个实例。

**身份信息在到达 BlindPay 之前会经过审核，修改也不例外。** receiver 启用之前，任何触及 KYC 数据的 `PATCH` 都会让它回到 `pending_review`。一旦它已存在于 BlindPay，租户 key 只能修改 `external_id` 和 `image_url`；其他任何字段都会返回 `403` `kyc_review_required`，除非该 key 是提升权限的 key（`X-Consumer-Role: admin`），因为这个 `PUT` 会直接在服务商那里改写身份信息。

**一次批准被钉在被审核的那份材料上。** 读取 receiver 时会带上 `dossierVersion`，它统计提交的 KYC 数据被修改过多少次。批准时把它作为 `expected_version` 回传，如果材料在你读取之后发生过变化，就会返回 `409 kyc_state_invalid`，而不是批准一份没人看过的数据——修改只会让状态停留在 `pending_review`，因此批准本身察觉不到。被签字确认的版本记在 `reviewedVersion` 中，只要两者不一致，`POST /v1/kyc/receivers/:id/enable` 就拒绝在 BlindPay 创建该 receiver。

**法币路由都有预算。** 服务商会保留下来的每一次写入都按消费者和客户端地址限流，并且每个由 BlindPay 支撑的路由还会计入**每分钟 60 次服务商请求**的按消费者上限：同一个实例服务该 key 下的所有租户，因此一个租户在报价上打循环就会让其他租户的 payin 失败。超出预算会返回带 `Retry-After` 的 `429 rate_limited`。

| 路由 | 预算（按消费者 + 客户端地址） |
| ---- | ----------------------------- |
| `POST /v1/kyc/upload` | 每 10 分钟 20 次 |
| `POST /v1/kyc/terms-of-service` | 每 10 分钟 10 次 |
| `POST /v1/onramp/quotes` · `POST /v1/offramp/quotes` | 各每分钟 30 次，额度分开 |
| `POST /v1/onramp/payins` | 每分钟 10 次 |
| `POST /v1/offramp/payouts/authorize` · `POST /v1/offramp/payouts` | 每分钟 10 次，共用 |
| `POST /v1/offramp/payouts/:id/documents` | 每 10 分钟 20 次 |
| `POST /v1/onramp/trustline` | 每分钟 20 次 |

### KYC 重定向 URL 按消费者设置白名单

服务条款流程会把用户引导到 BlindPay，再返回到集成方提供的 `redirect_url`。为避免开放重定向，每个 `redirect_url` 都要经过两项检查：

| 层 | 规则 | 位置 |
| ----- | ---- | ----- |
| 格式 | 绝对 `https` URL，且不含内嵌凭证（`user:pass@`）、不含片段（`#…`），也不含反斜杠、空白字符或控制字符 | 所有携带该字段的 DTO 上的 `@IsRedirectUrl()`，以及服务层的再次检查 |
| 主机 | 位于**发起调用的消费者**的白名单中——完全相同的主机，或在标签边界上的子域名（`app.acme.com` 匹配 `acme.com`；`evilacme.com` 不匹配） | `KYC_REDIRECT_URL_WHITELIST`，在服务层强制执行 |

```
KYC_REDIRECT_URL_WHITELIST={"cosmos_acme":["acme.com","app.acme.com"]}
```

这些格式规则决定了主机检查值多少钱。WHATWG 解析器把权限部分中的反斜杠读作 `/`，另一些解析器则把它当作 userinfo 的一部分，于是 `https://app.acme.com\@evil.test` 有两种同样成立的读法——而本服务并不是最后一个读它的人：这个值会发给 BlindPay，在托管页面上回来，最后落到浏览器里。空白字符和控制字符属于同一类问题，片段会吞掉服务商追加的 `?tos_id=`，而凭证会把主机挪到 `@` 的另一侧。

它**默认拒绝（fail closed）**：没有条目的消费者完全无法使用重定向，带末尾点号或 IDN 形式的主机会被拒绝，而不是被规范化。每个接受 `redirect_url` 的路由都会检查它，包括管理员批准，后者使用的是该 receiver 所属消费者的白名单。被拒绝的协议或主机返回 `400`。

## 受保护付款（Trustless Work）

> **原生插件。** 本节的全部内容都是 `trustless-work` 插件（`src/native-plugins/trustless-work/`），仅当 `PLUGINS_ENABLED` 包含 `trustless-work` 时提供。仅限 Stellar，仅限 USDC（即资产注册表在该 key 所在网络上担保的发行方）。Trustless Work 把它的合约称为 escrow；本服务、其路由和 webhook 则称之为受保护付款。

受保护付款会持有买家的钱，直到订单交付。商户创建它（`POST /v1/protected-payments`），并把它的 `checkoutUrl` 发给买家，即位于 `<payments origin>/protected/<id>` 的收银页。买家首次注资时，本服务会在 Stellar 上部署一个 [Trustless Work](https://www.trustlesswork.com) V1 单次放款（single-release）合约，由 Cosmos Pay 平台密钥签名并支付费用，然后把 USDC 存款交给买家签名。从那时起，资金只在链上流转：商户附上物流追踪证据，把订单标记为已发货；批准方确认交付；放款签名方把资金放给商户；任何一方也可以改为发起争议。本服务从不持有这笔钱，也从不代替任何一方签名：它通过 Trustless Work 的 API 构建每一笔交易，检查 envelope 恰好是所请求的调用，将其记录下来，并且只转发已记录交易的已签名副本。

### 工作原理

```
CREATED --fund (the deploy)--> AWAITING_FUNDING --deposit--> FUNDED --ship--> SHIPPED
        --approve--> APPROVED --release--> RELEASED
FUNDED | SHIPPED | APPROVED --dispute--> DISPUTED --resolve--> RESOLVED
CREATED | AWAITING_FUNDING --funding window passes--> EXPIRED
CREATED | AWAITING_FUNDING --merchant cancels--> CANCELLED
```

- **买家在部署时绑定。** 商户可以在创建时指定 `buyerAddress`（在 B2B 中很常见）；否则，第一个注资的账户会被绑定。每笔付款只部署一次，并且只有在 Horizon 显示买家持有足额的 USDC、且商户已信任 USDC（trustline）之后才会部署。此后换成另一个买家会得到 `409 protected_payment_buyer_mismatch`。
- **每个 envelope 在被记录或签名之前都会经过检查**（`trustless-work-envelope.ts`）：没有 memo，时间边界在 15 分钟以内，手续费不超过 `TRUSTLESS_WORK_MAX_FEE_STROOPS`，只有一次对该付款自身合约的调用且参数与所请求的完全一致，并且只有一个授权条目，即签名者的授权，其下不含任何内容（存款时，其下只允许买家向合约转入 USDC 的那一笔转账）。部署必须以完全符合预期的角色、金额、手续费、USDC 合约以及一个未批准的里程碑（milestone）来初始化合约；买家付款所进入的合约 id 由部署者和平台所签名的 salt 推导得出，绝不取自 Trustless Work 的答复。拒绝会记录到日志，并返回 `502 provider_error`。
- **submit 只转发在此构建的交易**：针对该付款、其网络和调用方自己的地址，在其过期之前，且只转发一次：答复会被保存，之后的每次重放都返回它，与 DeFindex 相同。
- **以链上状态为准。** Trustless Work 没有 webhook，因此一个同步任务（随 `OBSERVER_ENABLED` 开启，每 30 秒一次）通过 Trustless Work 读回未结束的合约（并在链上核对），把每笔付款推进到其合约所显示的状态；当 Trustless Work 答复 `SUCCESS` 时，submit 路由会乐观地推进它。每一步的 webhook 只发送一次，无论谁最先看到它；`PROTECTED_PAYMENT_RELEASED`、`_RESOLVED`、`_EXPIRED` 和 `_CANCELLED` 是持久的终态事件。
- **买家的路由不需要 API key。** `/v1/protected-payment-links/{id}` 与 `/v1/payment-links/{id}` 一样是 `@Public()`：id（一个 uuid）本身就是访问凭证（capability），每个路由都按客户端地址计预算，返回的是买家视图（projection），绝不包含商户的账户或 `reference`。仅凭 id 能解锁的任何操作都不会转移资金：它构建的每个 envelope 都要由已绑定的买家签名，部署只发生一次，而平台为没有角色的买家发起的争议，需要买家对 `disputeChallenge` 的签名。

### 放款模式

| `releaseModel` | 批准交付 | 放出资金 | 说明 |
| --- | --- | --- | --- |
| `BUYER_RELEASES` | 买家 | 买家 | 货到付款：买家确认收货并放款（V1 中需要两次签名） |
| `MERCHANT_RELEASES` | 商户 | 商户 | 商户在发货时批准并放款。买家在合约中没有角色，因此在买家对 `disputeChallenge` 签名后，由平台密钥为其发起争议 |
| `BUYER_APPROVES_MERCHANT_RELEASES` | 买家 | 商户 | 买家确认收货，商户收款 |

在所有模式中，商户都是服务提供方（service provider）和收款方（receiver），平台角色是 Cosmos Pay 的平台账户，争议裁决方则取决于截止时间策略。

### 截止时间策略

商户设置 `deliveryWindowHours`（1 到 2160）；交付截止时间等于注资时间加上这个时长。当截止时间已过，而付款仍处于已注资状态，且尚未放款、未发起争议、也未被裁决时：

| `deadlinePolicy` | 争议裁决方 | 截止时间到达时 |
| --- | --- | --- |
| `MANUAL_REVIEW` | 运维地址（`TRUSTLESS_WORK_OPS_RESOLVER_*`），其密钥从不存放在本服务器上 | 设置 `deadlinePassedAt` 并发出 `PROTECTED_PAYMENT_DEADLINE_PASSED`；双方仍可批准、放款或发起争议，运维通过 `POST /v1/admin/protected-payments/{id}/resolve` 裁决争议，并在钱包中签名 |
| `REFUND_BUYER` | 自动裁决密钥（`TRUSTLESS_WORK_RESOLVER_SECRET_*`） | 截止时间任务用平台密钥发起争议，然后用裁决密钥把全部余额裁决给买家 |
| `RELEASE_MERCHANT` | 自动裁决密钥 | 同上，但把全部余额裁决给商户 |

截止时间任务从不裁决由某一方发起的争议：由运维通过管理路由决定（对于自动策略的付款，服务器随后用裁决密钥签名）。裁决只会向该付款自己的买家和商户付款，两者合计等于合约的余额。当该网络没有裁决密钥时，自动策略在创建时会被拒绝（`503 misconfigured`）；没有运维地址时，`MANUAL_REVIEW` 同样会被拒绝。无人注资的付款在 `fundingWindowHours`（默认 72）之后过期，商户可以在此之前取消它。

### 密钥及其风险

| 变量（按网络，`_TESTNET` / `_MAINNET`） | 用途 | 泄露的后果 |
| --- | --- | --- |
| `TRUSTLESS_WORK_API_KEY_*` | Trustless Work 的 API key（`x-api-key`）；为空时，该网络上的每个受保护付款路由都返回 `503 misconfigured` | 有人会耗用本部署的 Trustless Work 配额（每分钟 50 次请求） |
| `TRUSTLESS_WORK_PLATFORM_SECRET_*` | Cosmos Pay 的平台账户：为每次部署（并支付其 XLM）以及平台发起的争议签名，并接收平台手续费 | 其上的 XLM 和手续费；与裁决密钥一起泄露时，见下文 |
| `TRUSTLESS_WORK_RESOLVER_SECRET_*` | `REFUND_BUYER` 和 `RELEASE_MERCHANT` 策略的自动裁决方 | 与平台密钥一起泄露时：每一笔已注资的自动策略付款 |
| `TRUSTLESS_WORK_OPS_RESOLVER_*` | 只是一个地址：运维在钱包中为 `MANUAL_REVIEW` 的裁决签名 | 本服务器上没有任何东西 |

- **平台密钥与裁决密钥同时泄露，可以掏空每一笔已注资的自动策略付款：** 平台发起争议，而合约允许裁决方向任意地址付款。代码只会裁决给该付款自己的买家和商户，但这只是代码层面的防护，而不是密钥层面的防护。`MANUAL_REVIEW` 付款不受影响：其裁决方的密钥不在服务器上。请把这两个密钥保存在机密存储（secret store）中，并在第一次测试网部署把 `TRUSTLESS_WORK_DEPLOYER_CONTRACT_*` 和 `TRUSTLESS_WORK_CONTRACT_WASM_HASH_*` 记录到日志之后，固定（pin）这两个值。在主网上这两个固定值都是必需的：缺少任何一个，插件都会拒绝启动。
- **平台手续费会在一个热密钥上不断累积。** 每次放款和裁决时，合约都会把 Cosmos Pay 的份额付给平台账户：请定期把它归集到冷存储。该账户必须信任 USDC，否则每次放款和裁决都会失败。
- 启动时会拒绝：API key 与平台密钥没有同时设置的网络、无法解析的密钥，以及在三个角色中身兼两个的同一账户（合约从不允许争议裁决方发起争议）。

### 手续费

一笔受保护付款的费用是 **1.95%**：Trustless Work 固定的 0.30%（硬编码在其合约中），加上 Cosmos Pay 的 `TRUSTLESS_WORK_PLATFORM_FEE_BPS`（默认 165，即 1.65%），后者由合约按每笔付款保存。合约在链上从其付出的款项中扣除这两项费用，各自向下取整：既从商户的放款中扣除，也从争议裁决的每一部分中扣除，因此**退款到达买家时同样已扣除 1.95%**。计算示例，一笔 100 USDC 的付款：

| 步骤 | USDC |
| --- | --- |
| 买家存入 | 100 |
| Trustless Work 的手续费（0.30%） | 0.30 |
| Cosmos Pay 的手续费（1.65%） | 1.65 |
| 放款时商户收到 | 98.05 |
| 全额退款时买家收到 | 98.05 |
| 按 60 / 40 裁决时付给买家 / 商户 | 58.83 / 39.22 |

部署所需的 XLM 由平台承担；每一方支付自己所签交易的网络手续费。每个响应都在 `fees` 中显示费用拆分（`trustlessWorkBps`、`platformBps`、`totalBps`、`merchantReceives`）。

### 受保护付款路由

| 方法 | 路径 | 用途 |
| ------ | ---- | ------- |
| POST | `/v1/protected-payments` | 创建（尚无链上操作），支持 `Idempotency-Key` |
| GET | `/v1/protected-payments` | 该 key 在其网络上的付款 |
| GET | `/v1/protected-payments/{id}` | 单笔付款，附带 `checkoutUrl` 和 `fees` |
| POST | `/v1/protected-payments/{id}/ship` | 构建附带物流追踪 `evidence` 的发货标记 |
| POST | `/v1/protected-payments/{id}/approve` | 构建商户的批准（`MERCHANT_RELEASES`） |
| POST | `/v1/protected-payments/{id}/release` | 构建商户的放款 |
| POST | `/v1/protected-payments/{id}/dispute` | 构建商户的争议 |
| POST | `/v1/protected-payments/{id}/cancel` | 取消一笔无人注资的付款 |
| POST | `/v1/protected-payments/submit` | 转发在此构建、由商户签名的交易 |
| GET | `/v1/protected-payment-links/{id}` | 买家视图，无需 API key |
| POST | `/v1/protected-payment-links/{id}/fund` | 部署（首次调用）并构建买家的存款 |
| POST | `/v1/protected-payment-links/{id}/approve` | 构建买家的交付确认 |
| POST | `/v1/protected-payment-links/{id}/release` | 构建买家的放款（`BUYER_RELEASES`） |
| POST | `/v1/protected-payment-links/{id}/dispute` | 买家的争议：交给买家签名，或由平台发起 |
| POST | `/v1/protected-payment-links/{id}/submit` | 转发在此构建、由买家签名的交易 |
| GET | `/v1/admin/protected-payments` | 平台控制台：所有 tenant 的受保护付款 |
| POST | `/v1/admin/protected-payments/{id}/resolve` | 平台控制台：裁决一项争议 |
| POST | `/v1/admin/protected-payments/{id}/submit` | 平台控制台：转发运维钱包签名的裁决 |

## P2P 入金与出金（El Dorado）

> **原生插件。** 本节的一切都是 `eldorado` 插件
> （`src/native-plugins/eldorado/`），只有当 `PLUGINS_ENABLED` 列出 `eldorado` 时才提供。
> 它的路由、错误和发布的合约都把 El Dorado 称为“P2P 市场”：
> 客户不会知道 Cosmos Pay 构建在什么之上。

买家用本地货币（阿根廷的银行转账、PIX、Nequi、Yape、Zelle 等）向 [El Dorado](https://eldorado.io) P2P 市场上的卖家付款，并在市场列出的任意链上收到一个代币（2026-11-05 主网上有十一条：Arbitrum, Ethereum, Base, Optimism, Polygon, BNB Chain, Avalanche, Celo, World Chain, Unichain 和 Blast，合计数千个代币）。P2P 部分以美元稳定币结算，widget 再将其兑换并跨链到所要的代币。本服务从不持有资金，也不签署任何东西：它读取市场、为订单报价并打开一个会话，即市场托管的 widget，订单已填好、收款地址已固定。买家在那里登录市场、验证身份并付款。

| 方法 | 路径 | Scope | 用途 |
| --- | --- | --- | --- |
| GET | `/v1/onramp/p2p/market` | `onramp:read` | 货币、支付方式、买入价和最低额、各条链（及其代币数量）以及表单默认的代币（共享公钥可以读取） |
| GET | `/v1/onramp/p2p/tokens` | `onramp:read` | 一条链的代币，分页返回，交易最多的在前，可按符号或地址搜索（共享公钥可以读取） |
| POST | `/v1/onramp/p2p/quotes` | `onramp:write` | 含费用和兑换的确定报价；需要集成方 id |
| GET | `/v1/onramp/p2p/sessions` | `onramp:read` | 该消费者在密钥网络上的会话 |
| POST | `/v1/onramp/p2p/sessions` | `onramp:write` | 记录订单并返回其 `widgetUrl` |
| GET | `/v1/onramp/p2p/sessions/{id}` | `onramp:read` | 其中一个 |
| POST | `/v1/onramp/p2p/payment-requests` | `onramp:write` | 以二维码展示的一笔本地货币收款，付到你自己的地址（共享公钥可以创建） |
| GET | `/v1/onramp/p2p/payment-requests` | `onramp:read` | 该消费者在密钥网络上的收款 |
| GET | `/v1/onramp/p2p/payment-requests/{id}` | `onramp:read` | 其中一个，以及它是否已付款 |
| POST | `/v1/onramp/p2p/payment-requests/{id}/cancel` | `onramp:write` | 阻止一笔未关闭的收款被支付 |
| GET | `/v1/payment-links/fiat/{id}` | 无（`@Public()`） | 付款方看到的收款：金额、实时估算、支付方式 |
| POST | `/v1/payment-links/fiat/{id}/sessions` | 无（`@Public()`） | 付款方开始付款：一笔金额精确的购买，交付给卖家 |
| POST | `/v1/payment-links/fiat/{id}/direct/login` | 无（`@Public()`） | 付款方开始通过邮件验证，以便在页面上支付 ARS 收款 |
| POST | `/v1/payment-links/fiat/{id}/direct/login/verify` | 无（`@Public()`） | 邮件中的验证码，换取付款方的会话 |
| GET | `/v1/payment-links/fiat/{id}/direct/kyc` | 无（`@Public()`） | 付款方的身份验证接下来需要什么 |
| POST | `/v1/payment-links/fiat/{id}/direct/kyc/details` | 无（`@Public()`） | 付款方的城市和电话 |
| POST | `/v1/payment-links/fiat/{id}/direct/kyc/phone` | 无（`@Public()`） | 发送到付款方电话的验证码 |
| GET | `/v1/payment-links/fiat/{id}/direct/accounts` | 无（`@Public()`） | 付款方已保存的银行账户，只给提示 |
| POST | `/v1/payment-links/fiat/{id}/direct/orders` | 无（`@Public()`） | 通过一位已验证卖家支付精确金额 |
| GET | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}` | 无（`@Public()`） | 其中一笔付款：转账给谁、截止何时 |
| POST | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}/paid` | 无（`@Public()`） | 付款方已转账：收款显示为 `processing` |
| POST | `/v1/payment-links/fiat/{id}/direct/orders/{orderId}/cancel` | 无（`@Public()`） | 取消付款方尚未完成的付款 |
| POST | `/v1/onramp/p2p/webhooks` | 无（`@Public()`，已签名） | 市场的订单更新 |
| GET | `/v1/offramp/p2p/market` | `offramp:read` | 货币、支付方式、卖出价和最低额（美元）、各条链以及表单默认的代币（共享公钥可以读取） |
| GET | `/v1/offramp/p2p/tokens` | `offramp:read` | 同样的代币列表，用于出售（共享公钥可以读取） |
| POST | `/v1/offramp/p2p/quotes` | `offramp:write` | 出售的确定报价，含费用和兑换；需要集成方 id |
| GET | `/v1/offramp/p2p/sessions` | `offramp:read` | 该消费者在密钥网络上的出售 |
| POST | `/v1/offramp/p2p/sessions` | `offramp:write` | 记录一笔出售并返回其 `widgetUrl` |
| GET | `/v1/offramp/p2p/sessions/{id}` | `offramp:read` | 其中一个 |

- **订单通过地址指定链和代币。** `chainId` 是市场 `networks` 之一，`token` 是来自 `GET .../tokens?chainId=` 的合约地址（零地址是该链的原生币；同一条链上符号可能重复，地址不会）。购买的 `amount` 是本地货币，最多两位小数；出售的 `amount` 是代币，最多到该代币的小数位。
- **价格以美元稳定币计。** 货币的 `price` 是每个美元稳定币对应的本地货币，每个代币带有 `priceUsd`：市场给出的价格，或对没有价格的美元稳定币取 1。`estimatedAmountOut` 由两者算出，没有美元价格的代币为 null。出售的最低额以美元计，只有在代币有价格时才在这里检查；其余由 widget 在任何资金移动前检查。
- **出售是同一流程反过来。** 在 `/v1/offramp/p2p` 上，用户卖出一个代币，换取 P2P 买家通过所选方式支付的本地货币。此时 `address` 是发送代币的账户，`estimatedAmountOut` 是按市价计的本地货币。出售的 widget 不带 `address`：带上它，widget 会把钱包视为已连接却没有任何东西来签署转账，所以卖家要在那里连接持有该代币的钱包。每个前缀只列出和读取自己这一侧（每个会话都有 `side`）；另一侧的会话就是不存在会话的 404。
- **密钥的网络决定市场。** `prod` 密钥在主网交易；`dev` 密钥在沙盒中，那里唯一的链是 Arbitrum Sepolia，唯一的代币是其测试 USDT，订单只能对着 El Dorado 开发应用上的做市商广告完成。
- **收款地址是固定的。** widget URL 带有 `address`，widget 将其视为已连接的钱包，买家无法更改；没有它，买家可以连接任意钱包，代币就会到那里。该参数不在 El Dorado 的文档中（2026-11-05 从 widget 代码中读到）：如果它失效，就停止打开会话。
- **在标签页或窗口中打开 widget，不要用 iframe。** 它有自己的登录、使用摄像头的身份验证，以及可能比弹窗持续更久的付款步骤。
- **集成方 id 是可选的，确定报价除外。** `ELDORADO_CLIENT_ID` 和 `ELDORADO_REFERRAL_ID` 是 El Dorado 发给集成方的（api@eldorado.io）。没有它们，市场和会话照常工作，widget 在付款前报价；有了它们，`POST /v1/onramp/p2p/quotes` 和 `POST /v1/offramp/p2p/quotes` 才会应答，每个会话的 widget 都带上这些 id，把订单归属到 Cosmos Pay。
- **没有账户的钱包也能买卖。** 共享公钥可以报价、开启会话，并凭该会话的 `publicToken`（放在 `X-Record-Token` 中）读回这一个会话；它永远不能列出会话，因为所有匿名钱包都是同一个消费者。设置了 `ELDORADO_PUBLIC_REFERRAL_ID` 时，它的报价和会话带上它而不是 `ELDORADO_REFERRAL_ID`：El Dorado 按 referral id 设定集成方佣金，所以申请一个费率最高的 id，匿名使用就付得最多，和兑换一样。
- **缓存什么。** 市场（货币、价格和链列表）按网络缓存一分钟（`ELDORADO_MARKET_TTL_MS`）；每条链的代币列表缓存一小时（`ELDORADO_TOKENS_TTL_MS`；Ethereum 的约 1.2 MB）。没有价格、最低额或支付方式的货币会被排除，代币列表读取失败或为空的链也会被排除：这会写入日志并在下次读取时重试，只有链列表或所有代币列表都失败时，市场才返回 502。

### 用二维码收款（收款请求）

卖家用二维码收取一笔本地货币，付款方通过同一个市场用本地支付方式付款：代币从市场直接到达卖家自己的地址，Cosmos Pay 从不持有它。`POST /v1/onramp/p2p/payment-requests` 按与购买完全相同的方式，对照实时市场检查条款（货币、金额及其最低额、链和代币；支付方式由付款方稍后选择），并返回 `url`（付款方的页面，`PAYMENT_LINK_CHECKOUT_URL/fiat/<id>`）和 `qr`（该页面的 PNG 二维码）。页面通过 `GET /v1/payment-links/fiat/{id}` 读取这笔收款；付款方选定支付方式后，`POST /v1/payment-links/fiat/{id}/sessions` 开启一笔金额精确、交付给卖家的购买，并返回其 `widgetUrl`。

- **付款方的路由不需要 API key。** 它们位于 `/v1/payment-links/fiat/` 下，因此已经提供 `/v1/payment-links/*` 的网关无 key 路由也会提供它们，而 `fiat/` 这一段把它们与支付链接自己的 `{id}` 路由区分开来。id（一个 `cuid()`）本身就是访问凭证（capability）：响应包含金额、描述、代币、按当前市价的估算以及支付方式，绝不包含卖家的账户或地址、记录 token、会话或交易。读取按每个客户端地址每分钟 60 次计预算（`payment-links-fiat:read`），开始付款为每分钟 10 次（`payment-links-fiat:session`）；两者都返回 `Cache-Control: no-store`。
- **这笔购买属于卖家。** 它是该请求所属消费者的一个 BUY 会话，带着 `paymentRequestId` 出现在该消费者的 `GET /v1/onramp/p2p/sessions` 中，其 widget 带有该消费者的 referral id：用共享公钥创建的请求带有 `ELDORADO_PUBLIC_REFERRAL_ID`（已设置时），与该公钥自己的会话一样。付款方可以开启不止一笔购买；每一笔都是一个会话，最先完成的那一笔支付该请求。
- **是否已付款，由市场说了算。** 不读取任何链上数据：只有当市场签名的 webhook 报告该请求的某个会话为 `COMPLETED` 的 `BUY`，交付到该请求的地址、链和代币（不区分大小写），且以该请求的货币支付、金额不少于该请求的金额时（widget 允许买家修改货币和金额，以其他货币支付或金额更少的付款不算这笔收款），请求才会变为 `paid`。`paidAt`、`paidAmount`（交付的代币数量）和 `paidTxHash` 记录第一次这样的完成；之后的完成不改变任何内容。超过 `expiresAt` 的未关闭请求读作 `expired`（从不存储），而已过期或已取消的请求，在一笔已经在进行中的购买完成时仍会变为 `paid`：钱已经到账了。在 webhook 注册之前，没有任何东西会把请求标记为已付款，因此钱包也应关注自己的余额。
- **Webhook。** `POST /v1/onramp/p2p/webhooks` 是 `@Public()`，并且与法币合作方的 webhook 一样不列入 OpenAPI 契约。只有当 `x-webhook-hash` 是原始请求体的 `sha256`（小写 hex），且 `x-webhook-signature` 是某个网络 JWKS 中的一把密钥对该 hex 所做的 base64 RSA-SHA256 签名时（`ELDORADO_WEBHOOK_JWKS_URL_MAINNET` / `ELDORADO_WEBHOOK_JWKS_URL_TESTNET`，默认为市场自己的），投递才会被接受；验证通过的那把密钥决定它可以修改哪个网络的会话。其他任何情况都是 `401 webhook_signature_invalid`；无法读取的密钥集返回 `503`，这样市场会重新发送该投递。密钥保存在内存中，当某次投递验证不通过时，每个网络每分钟最多重新读取一次。验证通过但没有指明任何会话的投递会写入日志并返回 `200`。每次写入都是有条件的：会话一旦达到 `COMPLETED` 就保持不变，请求只会被支付一次。会话以 `status` 返回市场最近一次的订单状态。
- **运维步骤。** 市场按 Client ID 注册 webhook，方式是发邮件到签发集成方 id 的同一个地址：把 Client ID 和 URL `https://api.cosmospay.lat/cosmos-api/v1/onramp/p2p/webhooks`（网关的公共前缀，后接 `/v1/onramp/p2p/webhooks`）发给它。网关需要一条只匹配 `POST /v1/onramp/p2p/webhooks` 的无 key 路由，并原样透传请求体；付款方的路由不需要任何新配置。
- **本版本不包含：** 请求被支付时发出的出站 webhook 事件、请求的仪表盘视图，以及由付款方输入金额的可重复使用二维码。

### 在付款方页面上支付收款（直接）

对于 ARS 收款，付款方可以通过同一个市场付款而无需打开其窗口：只需验证一次，就会在收款自己的页面上被告知把精确金额转账给谁，而本服务代其调用市场的 API（`/v1/payment-links/fiat/{id}/direct/*`）。市场仍是交易对手（付款方是它的客户，由它完成身份验证），代币仍直接到达卖家的地址。卖家和付款方视图中的 `p2pDirect` 表示某笔收款是否提供此方式：收款以 ARS 计价，`p2p` 在其 `methods` 中，且部署设置了 `ELDORADO_CLIENT_ID`、`ELDORADO_API_REFERRAL_ID`（来源类型为 API 的 referral id）和 `P2P_DIRECT_SESSION_SECRET`。`methods` 不变：`p2p` 仍表示市场，页面根据该标志在直接流程与窗口之间选择。

- **步骤。** `login` 向付款方发送邮件验证码（使用 `Accept-Language` 在西班牙语、英语和葡萄牙语中优先的语言），`login/verify` 用它换取一个 `session`。之后 `kyc` 说明下一步要问什么：`details`（城市和电话）、`phone`（短信验证码）、`document`（在 `documentUrl` 进行证件验证）、`review`、`rejected` 或 `ready`。`accounts` 列出付款方本人名下已保存的账户（只给提示，从不给号码），`orders` 从其中一个账户或新的 `account`（会校验其 CVU/CBU 和 CUIT/CUIL 的校验位）发起精确金额的付款，页面轮询该订单：先是 `matching`，然后是带 `payTo` 和 `dueAt` 的 `pay`。付款方在转账后将其标记为 `paid`，或在此之前取消。
- **会话。** 市场的登录令牌从不以明文离开本服务，也从不存储：`session` 是用从 `P2P_DIRECT_SESSION_SECRET` 派生的密钥以 AES-256-GCM 封装的该令牌，绑定到收款及其网络，并随令牌过期或在两小时后过期，以先到者为准。登录之后的每个路由都在 `X-Payer-Session` 中接收它；缺失、被篡改、已过期或属于其他收款的会话返回 `401 session_expired`。轮换该密钥会让所有付款方退出登录。
- **id 能解锁的范围仍然有限。** 订单总是按收款金额把收款的代币交付到收款的地址，并在 `externalReferenceId` 中写明该收款；通过某笔收款读取、标记已付或取消的订单必须在那里写明它，否则就是不存在订单的 404。开始任何操作（登录、验证、账户、订单）都需要一笔带 `p2pDirect` 的开放收款；已在进行中的订单在收款过期或已付后仍可查看、标记已付和取消，好让付款方完成已开始的操作。
- **收款状态。** 将订单标记为已付会因该订单把开放的收款转为 `processing`。之后由市场的 webhook 决定：`COMPLETED` 支付它（与窗口内购买相同的检查），`CANCELLED` 重新打开它（仅当正是该订单使其变为 `processing`；期间到达的银行转账会接管它），`DISPUTED` 使其保持 `processing`。第一笔完成的付款胜出，包括银行转账。从付款方页面读取订单时若发现其为 `COMPLETED` 或 `CANCELLED`，会以同样的方式、同样的检查处理，因此丢失的推送不会让收款一直等待。若到订单截止时间再加一天（`P2P_DIRECT_PROCESSING_GRACE_MS`）两者都未发生，收款会重新开放（`P2pDirectProcessingSweepService`，在 `OBSERVER_ENABLED` 下每五分钟一次）：标记已付款却未转账的付款方不再能冻结它，之后才到达的完成仍会支付它。
- **保存什么。** 不保存任何关于付款方的信息：无论在数据行还是日志中，都没有邮箱、姓名、账户、证件或令牌（市场的拒绝只按其键名和错误码记录）。订单被记录为卖家的一个 BUY 会话，带有 webhook 用于匹配的订单 id，并以收款页面作为其 `widgetUrl`。
- **错误与预算。** 收款不能以这种方式支付时返回 `400 method_unavailable`，未开放时返回 `409 request_closed`，以及 `400 invalid_email`、`400 invalid_code`、`400 invalid_phone`、`400 invalid_cbu`、`400 invalid_document`、`400 invalid_bank`、`400 invalid_account`、`409 kyc_required`、`409 too_many_orders`（市场允许一位付款方同时有两笔进行中的付款）、`409 order_not_payable`、`409 order_not_cancellable`，现在无人能接单时返回 `503 no_sellers`，无法连接市场时返回 `503 p2p_unavailable`；其他任何拒绝都是中性的 `400 rejected`。按客户端地址计：每分钟 5 次登录（`payment-links-fiat:direct-login`）、10 次验证码校验（`payment-links-fiat:direct-verify`）、30 次读取（`payment-links-fiat:direct-read`）和 30 次修改（`payment-links-fiat:direct-write`）。此外，登录验证码按电子邮件地址（每小时 5 次，`payment-links-fiat:direct-login-email`，按地址的 HMAC 计数，忽略大小写和 `+tag`）和按收款（每十分钟 20 次，`payment-links-fiat:direct-login-request`）设有预算，合计所有客户端：超出任一预算返回带 `Retry-After` 的 `429 rate_limited`。每个响应都是 `Cache-Control: no-store`。
- **运维步骤。** 向市场申请一个来源类型为 API 的 referral id（小组件的是 WIDGET 类型），设置为 `ELDORADO_API_REFERRAL_ID`，并设置 `P2P_DIRECT_SESSION_SECRET`（`openssl rand -base64 32`）。这些路由位于网关 `/v1/payment-links/*` 的无 key 路由之下，其 CORS 插件必须允许 `X-Payer-Session` 请求头。

## 银行转账收款

> **一个原生插件。** 本节的全部内容都是 `koywe` 插件
> （`src/native-plugins/koywe/`），只有在 `PLUGINS_ENABLED` 同时列出 `koywe` 和
> `eldorado` 时才提供（没有拥有付款请求的 `eldorado` 时它拒绝启动）。它的路由、错误和
> 公开契约把该提供方称为“银行转账合作方”；只有它的变量和 slug 带有其名称。

阿根廷的付款方用本人名下账户的银行转账以比索支付二维码收款，卖家在自己的地址收到该收款的代币。每个卖家先开立一个银行转账账户：在合作方处 Cosmos Pay 组织下属于卖家自己的商户，由合作方在其托管的表单上完成 KYB 审核，并拥有以卖家名义开立的 ARS CVU 和别名。此后，当收款为 ARS、金额介于 `KOYWE_MIN_ARS` 与 `KOYWE_MAX_ARS` 之间、代币为合作方可交付的代币（Ethereum、Polygon 和 Base 上的 USDC 与 USDT，BNB Chain 上的 USDT；测试网上为 P2P 沙盒列出的每个交易对，在沙盒中兑换），且其所有者的账户已获批时，收款会在 `methods` 中先于 `p2p` 提供 `transfer`。

| 方法 | 路径 | Scope | 用途 |
| ---- | ---- | ----- | ---- |
| GET | `/v1/onramp/transfer/account` | `onramp:read` | 卖家账户：状态、验证链接、别名和 CVU |
| POST | `/v1/onramp/transfer/account` | `onramp:write` | 开立账户（个人或公司，使用 CUIT/CUIL）并启动其 KYB |
| POST | `/v1/payment-links/fiat/{id}/transfers` | 无（`@Public()`） | 付款方提供 CUIT/CUIL 或 DNI，获得金额、别名和 CVU |
| POST | `/v1/onramp/transfer/webhooks` | 无（`@Public()`，已签名） | 合作方的存款、兑换订单和 KYB 结果 |

- **资金属于卖家，以卖家名义。** 存款进入卖家自有商户的余额；Cosmos Pay 通过合作方把整笔存款兑换为收款的代币（一个报价和一个 `externalId` 为转账 id 的 ONRAMP 订单），由合作方发送到收款的 `address`。从存款到订单完成，收款显示为 `processing`，之后显示为 `paid` 并带有 `paidMethod: "transfer"`；`processing` 的收款永远不会显示为过期，也不能取消。设置 `KOYWE_POOLED_ENABLED=true` 时，Cosmos Pay 自己的商户（`KOYWE_MERCHANT_ID` / `KOYWE_SANDBOX_MERCHANT_ID`）承接没有获批账户的卖家（包括共享公钥）的收款，资金在这几分钟内经过 Cosmos Pay 的账户。默认关闭。
- **付款方的证件用于识别存款，且从不保存。** 转账路由接受 CUIT/CUIL（校验位已验证）或 DNI，只保存其 DNI 部分在 `KOYWE_DOCUMENT_PEPPER` 下的 HMAC-SHA256 和三位数字；没有 pepper 时不提供任何转账。同一证件会得到同一笔转账，无论是否新建都以 `200` 响应，因此该路由从不透露某个证件是否已请求支付该笔收款。同一付款方在同一商户的每笔未结转账要求的金额都不同：同金额的第二笔收款会多要几分钱，响应中的 `amount` 就是应转账的金额。
- **匹配。** 存款支付同一商户中同一证件、要求金额与存款完全相等的未结转账；更大的存款只有在该付款方在那里只有一笔未结转账时才会支付它（并整笔兑换）。无法匹配的存款（其他证件、金额不足、金额更大但有多个候选）以 `unmatched` 存入 `bank_income_event` 并记录为错误：由运维手动退款。转账在其一小时结束后的 24 小时内仍可匹配。
- **Webhook。** `POST /v1/onramp/transfer/webhooks` 是 `@Public()`，不在 OpenAPI 契约中。只有当 `Koywe-Signature` 是原始请求体在 `KOYWE_WEBHOOK_SECRET` 或 `KOYWE_SANDBOX_WEBHOOK_SECRET` 下的小写十六进制 HMAC-SHA256（以恒定时间比较）时才接受投递；验证成功的密钥决定网络。其他一律为 `401 webhook_signature_invalid`。在应用任何内容之前先保存每个信封 id（重复投递不会改变任何东西），立即返回响应，对合作方的调用随后执行；只有保存失败时才返回 `5xx`，以便合作方重新投递。
- **卡住的兑换。** 合作方的审批策略必须允许 API 用户在所有商户上创建商户、触发 KYB、创建虚拟账户、CRYPTO 账户和 ONRAMP 订单。被策略挂起的订单或账户会使转账保持 `converting` 并附原因，并记录为错误。清扫任务（每分钟一次，需 `OBSERVER_ENABLED`）重试没有订单的兑换（从一分钟开始，加倍，最多一小时），重新读取十分钟后仍未完成的订单，并每十分钟重新读取待处理的 KYB。失败的订单会让收款停留在 `processing`，比索留在商户余额中：交由运维。
- **运维步骤。** 每个环境用 `npm run bank-transfer:webhook -- register --network testnet`（以及 `public`）注册一次 webhook；它使用该环境的 webhook 密钥签名，`list` 和 `ping --id <id>` 用于检查。网关需要一条恰好针对 `POST /v1/onramp/transfer/webhooks` 的免密钥路由，原样转发请求体；`/v1/payment-links/*` 已经免密钥。在沙盒中，`npm run bank-transfer:simulate -- --merchant <id> --amount 6000 --document 20123456786` 会端到端触发一笔存款。脚本不打印任何密钥。
## 拉丁美洲本地支付

> **原生插件。** 本节的一切都属于 `manteca` 插件
> （`src/native-plugins/manteca/`），只有当 `PLUGINS_ENABLED` 列出 `manteca` 时才会提供。
> 它的路由、错误和发布的契约都把该提供方称为“区域支付合作方”；只有它的变量和 slug 带有其名称。

区域支付合作方在整个拉丁美洲流转本地货币：本地货币与稳定币之间的出入金通道、本地二维码支付（QR 3.0、PIX、Yape、Bre-B 等）以及虚拟账户。每一项都需要先验证账户持有人，因此本版本提供的正是这一步：在合作方处登记此人，由合作方执行 KYC（其终端用户模式），合作方的 webhook 会在每项任务推进时发出通知。基于该验证，本插件提供出入金：买入（本地货币入，USDC 或 USDT 发往此人自己的地址）和卖出（稳定币入，本地货币付至此人自己的账户）。它还可以用此人的稳定币支付商户的本地二维码和支付密钥。它还会为此人开立本地货币的自有银行账户，任何人都可以向其付款。

| 方法 | 路径 | Scope | 用途 |
| ---- | ---- | ----- | ---- |
| GET | `/v1/local-payments/verification` | `onramp:read` | 验证进展：状态、任务、尚未完成的部分 |
| POST | `/v1/local-payments/verification` | `onramp:write` | 发起验证：国家、税号、邮箱，以及可选的个人资料 |
| POST | `/v1/local-payments/verification/documents` | `onramp:write` | 用于上传身份证件某一面的一次性链接 |
| GET | `/v1/local-payments/ramps/quote` | `onramp:read` | 订单的当前价格及另一侧金额（仅供参考） |
| POST | `/v1/local-payments/ramps` | `onramp:write` | 发起买入或卖出（遵循 `Idempotency-Key`）；需要 `active` 的验证 |
| GET | `/v1/local-payments/ramps` | `onramp:read` | 调用方在密钥所属网络上的出入金，最新的在前 |
| GET | `/v1/local-payments/ramps/{id}` | `onramp:read` | 单笔出入金，未结束时会从合作方刷新 |
| POST | `/v1/local-payments/qr-payments/preview` | `offramp:write` | 解码商户的二维码或支付密钥并定价（合作方的锁定） |
| POST | `/v1/local-payments/qr-payments/{id}/pay` | `offramp:write` | 支付一个预览，只付一次 |
| GET | `/v1/local-payments/qr-payments` | `offramp:read` | 调用方在密钥所属网络上的二维码支付，最新的在前 |
| GET | `/v1/local-payments/qr-payments/{id}` | `offramp:read` | 单笔二维码支付，进行中时会从合作方刷新 |
| POST | `/v1/local-payments/accounts` | `onramp:write` | 以某种货币为此人开立自有银行账户，或返回其已有账户 |
| GET | `/v1/local-payments/accounts` | `onramp:read` | 调用方在密钥所属网络上的本地账户 |
| GET | `/v1/local-payments/accounts/{id}` | `onramp:read` | 单个本地账户，`pending` 期间会从合作方刷新 |
| GET | `/v1/local-payments/accounts/{id}/transfers` | `onramp:read` | 进出该账户的资金，最新的在前 |
| POST | `/v1/local-payments/webhooks` | 无（`@Public()`，已签名） | 合作方用户的状态与开户进度变化 |

- **每个账户、每个网络一个人。** 生产密钥在合作方的生产环境中验证，沙箱密钥在其沙箱中验证。共享公钥会被以 `403 account_required` 拒绝：所有匿名钱包都是同一个使用方。已在另一个账户下验证过的税号或邮箱返回 `409 identity_in_use`；合作方无法验证的人返回 `400 identity_refused`，不说明原因。
- **保留哪些数据。** 合作方的用户编号、状态、每项已发布的任务、国家和税号的最后三位（`local_payments_verification`）。税号、邮箱、个人资料和证件只发往合作方，不去任何别处：证件直接上传到合作方的一次性链接（90 秒），从不经过本服务，合作方的错误文本也从不记录或转发。
- **出入金。** 每笔出入金都是合作方端到端执行的一个操作：在 `deposit` 等待资金（买入时为转入银行账户、别名或支付码的本地货币；卖出时为在 `network` 上转入此人自己存款地址的稳定币），下单并付款。买入会在 Stellar、Solana、Ethereum、Polygon、Base、Arbitrum、BNB Chain 或 Tron 上把 USDC 或 USDT 交付到指定的 `address`（每个网络只承载合作方为其列出的稳定币）；卖出会把 ARS、BRL、MXN、CLP、PEN 或 COP 付至此人自己的账户，只保留账户的最后四个字符。在合作方确认如何区分 Stellar 上的存款之前，卖出暂不能用 Stellar 注资。状态：`creating`、`awaiting_deposit`、`processing`、`completed`、`cancelled`，由合作方的 `SYNTHETIC_STATUS_UPDATE` 和读取推动（未结束时最多每 15 秒一次）。出入金的 id 就是该操作在合作方处的 `externalId`，因此未获响应的创建可以凭它重新找到；相同的 `Idempotency-Key` 搭配相同条件返回同一笔出入金，搭配不同条件则为 `409 idempotency_conflict`。报价仅供参考：订单执行时会重新定价。
- **二维码支付。** 商户的二维码或支付密钥（QR 3.0、PIX、Bre-B、Yape 与 Plin、巴拉圭和玻利维亚二维码）先做预览：合作方解码并锁定价格，付款人在 `expiresAt` 之前可以看到商户名称、商户收到的金额以及以 USDC 或 USDT 计的成本。没有自带金额的二维码在发送 `amount` 之前返回 `422 amount_required`；合作方无法支付的返回 `400 payment_destination_invalid`。支付预览会在合作方处执行一次操作，且只执行一次（再次调用会按当前状态返回；锁定过期后返回 `409 payment_lock_expired`）。合作方从此人的余额中扣除稳定币；若其公司设置让支付等待存款，支付会处于 `awaiting_deposit`，并给出此人在所选网络上自己的存款地址，由钱包把稳定币发到那里，因此在那一刻之前资金都留在钱包里。目的地只保留 SHA-256（密钥可能是电话、邮箱或税号），商户税号只保留三位。`PAYMENT_REFUND` 会累加到 `refundedAmount`；全额退款显示为 `cancelled`。
- **本地账户。** 已验证的个人可开立本地货币的自有银行账户：CVU（ARS，阿根廷）、PIX 密钥（BRL，巴西）、CLABE（MXN，墨西哥）或 Bre-B 密钥（COP，哥伦比亚）。任何人都可以从银行或支付应用向其付款。合作方为已验证的个人开立（每人每种货币一个；再次请求会返回已有的账户，`failed` 的账户会以同一 id 重新开立）。银行登记期间为 `pending`，变为 `active` 后才显示其 `details`（账号、别名，巴西还有静态 PIX 码）。此人在本 Cosmos Pay 账户之外开立的账户返回 `409 local_account_exists`。合作方的 `VIRTUAL_ACCOUNT_STATUS_UPDATE` 只会让账户状态向前推进（该事件不带时间），`VIRTUAL_ACCOUNT_TRANSFER_STATUS` 按其变动的账户记录每笔转账，`VIRTUAL_ACCOUNT_TRANSFER_REVERTED` 只会降低 `filledAmount`（降为零即 `cancelled`）。转账只保留金额、状态和对方账户的最后四个字符：不保留姓名或税号。将本地货币兑换为稳定币尚未提供：需等待合作方答复账户余额如何用于购买。
- **中途中断的创建不会丢失。** 该行的 id 就是此人在合作方处的 `externalId`。合作方未响应某次创建时，该行会保留，下一次尝试会接管合作方可能已创建的那个人；被拒绝时则删除该行，以便调用方重试。
- **Webhook。** `POST /v1/local-payments/webhooks` 是 `@Public()`，且不在 OpenAPI 契约中。只有当 `md-webhook-signature` 是在 `MANTECA_WEBHOOK_SECRET` 或 `MANTECA_SANDBOX_WEBHOOK_SECRET` 下、对请求体或其按键排序的序列化计算出的十六进制 HMAC-SHA256 时（合作方两种都有文档说明），投递才会被接受；能验证通过的密钥决定网络。其他一律为 `401 webhook_signature_invalid`，合作方不会重试。信封没有 id，因此每次投递在应用前按其请求体的 SHA-256 存储，重试只应用一次。较旧的报告绝不会覆盖较新的状态（合作方的 `updatedAt`），只携带部分用户信息的事件也绝不会抹掉其余部分。读取最多每 30 秒从合作方刷新一次，在无法连接合作方时返回最后已知的状态。
- **运维步骤。** 设置 `MANTECA_SANDBOX_API_KEY` 和 `MANTECA_SANDBOX_WEBHOOK_SECRET`（以及生产环境的一对），把 `manteca` 加入 `PLUGINS_ENABLED`，并用该环境的密钥在合作方处登记 `<gateway>/v1/local-payments/webhooks`（其 `PATCH /crypto/v2/company`，`notificationInfo`）。网关需要一条专门针对 `POST /v1/local-payments/webhooks` 的免密钥路由，并原样透传请求体；它可以只允许合作方的四个 webhook 地址（`18.229.68.94`、`15.229.180.233`、`177.71.146.43`、`18.230.111.80`）。

## 插件 — 以 slug 命名的扩展

其他团队以**插件**的形式把自己的技术集成到本服务：`plugins/` 下的一个目录，在
`/v1/plugins/<slug>/…` 提供服务，处理某个 tenant 的 customers、products 和 payment
intents，但从不直接接触 core。目标是：插件可以出错——有 bug、慢、贪婪——而 core 不会跟着出错。

### 插件就是一个目录

所有插件都位于**同一个目录**：仓库根目录下的 `plugins/`——包括 Cosmos Pay 支持团队
发布的插件和运维人员安装的插件。一个插件由三个可读文件组成，在其 slug 出现在
`PLUGINS_ENABLED` 中之前，任何插件都不会运行：

```
plugins/
  README.md
  example/
    plugin.json       what the plugin is, and what it may touch
    index.ts          what it does — plain TypeScript, no build step
    signature.json    who vouches for the two files above
  sub-rosa/           (the same three files)
```

`plugin.json` 说明插件是什么、可以访问什么——评审者和 tenant 最先阅读的文件：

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

`index.ts` 是代码：普通的 TypeScript，在服务启动时转译。它唯一的 import 是 SDK（`@/plugins/sdk`）：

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

预装了两个插件，在 `PLUGINS_ENABLED` 列出它们之前都处于禁用状态：

| Slug | 作用 | Capability | Egress |
| ---- | ---- | ---------- | ------ |
| `example` | 参考插件：为每个 payment intent 维护一条备注时间线。它使用了 query、command、事件和 tenant 设置。从它开始 | `payment_intents:read` | 无 |
| `sub-rosa` | 私密询价（Sub Rosa，由其贡献者编写，经支持团队评审）：把一个 RFQ 绑定到 Stellar 上的一个 Sub Rosa `ReceiptOnly` 密封提案轮次，记录商户客户端已验证的结果，并关联向所选供应商付款的 payment intent | `payment_intents:read` | 无 |

`sub-rosa` 无法读取账本，因此它检查自己能检查的内容：`itemRef` 会按 RFQ 规范 JSON 的
SHA-256 重新计算；轮次必须位于其网络上经过评审的 Sub Rosa 合约（固定在代码中）；结果只有在
commit 截止时间之后才被接受；关联的 payment intent 必须在 Stellar 上、位于该轮次的网络、
处于可支付或已支付状态，并向选中的供应商付款。它的写入是 compare-and-set，因此两个并发调用
不可能都记录结果。`plugins/sub-rosa/index.ts` 的头部注释列出了它不加验证而予以信任的内容。

### 编写插件

```sh
npm run plugins -- new my-plugin          # plugins/my-plugin/ from a template
npm run plugins -- check my-plugin        # compile, load and validate it
PLUGINS_ENABLED=my-plugin PLUGINS_ALLOW_UNSIGNED=true npm run start:dev
npm run plugins -- sign my-plugin --key support.pem --key-id cosmos-support
```

`check` 会编译插件，运行服务器启动时的所有校验，并按加载器解析的结果打印 capability、
`egress` 和设置：请对照这份列表评审。`PLUGINS_ALLOW_UNSIGNED=true` 让你在本地开发时无需
签名即可运行，但只有在 `NODE_ENV` 设为 `development` 或 `test`、且 `STELLAR_NETWORK` 不是
`public` 时才会被接受：未设置不算，因为部署可能在未设置 `NODE_ENV` 的情况下服务主网。带着
这个目录发起 pull request；评审通过后，由支持团队签名，它就会作为预装插件发布。

评审者读到的必须就是实际运行的内容，因此启动时以及 `check`、`sign` 和 `install` 都会拒绝
两种情况：在同一个对象中把某个 key 列出两次的 `plugin.json`（`JSON.parse` 保留最后一个，
读者看到的是第一个），以及两个文件中任意位置出现的双向控制字符或不可见字符（Trojan
Source）；字节顺序标记只允许作为文件的第一个字符出现。

签名从不运行插件代码——只有 `check` 会运行，CI 会在每个 pull request 上运行它——因此
pull request 无法让自己的代码在持有支持密钥的机器上执行。只签署已通过评审和 CI 的内容。

### 插件能访问什么、不能访问什么

插件的 handlers 只收到一个 `PluginContext`，别无其他——没有 Prisma、没有 Nest provider、
没有 `process.env`、没有 socket：

| `ctx.` | 可访问 | 限制 |
| ------ | ------ | ---- |
| `storage` | 插件自己的记录（`plugin_record`），仅限本次安装：`get`、`put`、`delete`、`list`，以及 `compareAndSet`，它只在存储的值仍等于插件读取到的值时才写入（`null`：仅当记录不存在时），且在一条语句中完成 | 每个值 16 KiB，每个安装 10 000 条记录 |
| `core.customers`, `core.products` | list / get / create / update，经由 core 自己的 service 和 DTO | 已授予的 capability（`customers:read`、`customers:write`……）；没有删除 |
| `core.paymentIntents` | list / get，只读 | `payment_intents:read`；没有任何签名或转移资金的操作 |
| `http` | 通过 443 端口的 HTTPS，访问 `egress` 中列出的 host | 仅公网地址（webhook 的 SSRF 规则），socket 固定到已校验的地址，不跟随重定向，响应上限 1 MiB |
| `installation.config` | tenant 的设置；secret 仅为本次调用解密 | — |

runtime 在每次调用前后保证：

- **Tenant 隔离。** 上下文由发起调用的 consumer 及其安装构建；没有任何方法接收 consumer 或
  安装 id。
- **投影，而非整行。** core 的读取结果是固定投影——没有 `consumerId`、没有 `xdr`/`uri`、
  没有供应商 payload——经复制并冻结。
- **core 的校验照常生效。** 写入经过与 HTTP 路由相同的 DTO 校验；未知字段会被拒绝。
- **Query 不能写入。** Query 可以用 `plugins:read` 调用，所以在 query 中所有 storage 和
  core 写入都会被拒绝。
- **预算。** 每次调用 10 s、200 次上下文调用、输入 64 KiB、输出 256 KiB。超时后调用方收到
  `504 plugin_failed`，上下文被撤销，仍在运行的工作之后无法再写入。
- **并发。** 一次调用最多同时有 4 个上下文调用在进行；其余的排队等待，因此对 storage 的
  `Promise.all` 无法占满数据库连接池。一个进程最多同时运行 16 次调用，一个 consumer 最多同时
  运行 4 个 action：超出任一上限，该 action 返回 `429 rate_limited` 并带 `Retry-After: 1`。
  事件则会等待空位，因为没有人会重试它，但只在其 consumer 的份额内：
  最多 2 个运行、200 个排队；超出则丢弃并记录日志，这样一个租户的突发只会排在自己后面。
  上下文调用在到达时、解析任何内容之前就会被计数并检查大小（每个上下文调用 512 KiB，每次
  调用排队等待的合计 1 MiB），第一个超出预算的上下文调用会立即结束这次调用。所有插件的
  storage 和 core 调用合计最多占用 5 个数据库连接，即连接池的四分之一。
- **故障被隔离。** `PluginError` 变为带其消息的 `400 plugin_rejected`；其他任何错误变为
  `502 plugin_failed`，记录日志且从不回显。插件处理事件失败不会影响该事件的 webhook，也不
  影响其他插件。
- **隔离。** 插件代码从不在本进程中运行。每次调用都会获得一个全新的 V8 isolate
  （`isolated-vm`），其中没有任何 Node——没有 `process`、`require`、网络、文件系统或
  定时器——堆上限 32 MB，并有自己的线程。它唯一的出口是一个桥，只接受上面列出的上下文
  方法名，进出都是 JSON 副本；本进程的任何对象都不会到达它，因此专为逃逸编写的代码无处
  可攀。桥的传输选项是没有原型的冻结对象，因此向 `Object.prototype` 写入的插件无法改变应答
  跨越边界的方式。每次调用都在 isolate 的线程上编译、加载并运行插件（包括顶层代码）：插件
  代码从不占用本进程的事件循环。预算用尽时 isolate 会被销毁，无论插件运行到哪里（包括同步
  循环）都会停止，它在内存中保存的任何内容都不会留到下一次调用，包括其他 tenant 的调用。
  此外，ESLint 只允许 `plugins/**/*.ts` 导入 SDK。

### 谁为插件担保

只有当受信任的密钥以插件的 slug 和版本签署了它的 `plugin.json` 和 `index.ts`
（`signature.json`）时，插件才会运行。改动一个代码字符或一项 capability，签名就会失败——
启动随之停止。`plugin.json` 的格式和换行符不算改动。

- **由支持团队预装。** 支持团队的公钥写在代码中（`PLUGIN_SUPPORT_KEYS`），因此由支持团队
  签名并提交到 `plugins/` 的插件，无需任何配置即可在所有部署中加载。`plugins/` 受
  `.github/CODEOWNERS` 保护，CI 会检查其中每个目录都已签名且有效。
- **手动安装。** 其他插件都从 registry（任何静态 HTTPS 主机）安装，并且必须由支持团队或
  `PLUGINS_TRUSTED_KEYS` 中的密钥签名：

```sh
npm run plugins -- install acme@1.0.0 --registry https://plugins.example.com
# then add "acme" to PLUGINS_ENABLED and restart
```

registry 不被信任：`install` 在写入任何内容前验证签名，服务器在每次启动时再次验证。它在
每个文件流入时按大小上限读取，并拒绝用更旧的版本替换已安装的插件（即 registry 回滚了某个
修复），除非指定 `--allow-downgrade`。

### 安装即授权

只有在 tenant 通过 `PUT /v1/plugins/{slug}/installation` 安装插件，且
`grantCapabilities` 与 `plugin.json` 中的列表完全一致——不能是子集，也不能是超集
（`400 plugin_consent_mismatch`）——之后，插件才会为该 tenant 运行。若后续版本声明了更多，
安装会保留旧的授权，所有 action 都返回 `409 plugin_not_installed`，直到 tenant 重新安装
（`installation.pendingCapabilities` 显示差异）。卸载会删除插件为该 tenant 保存的所有记录。
标记为 `secret` 的设置用 `PLUGINS_SECRET` 封存，永不返回。

### 插件路由

| 方法 | 路径 | 用途 |
| ---- | ---- | ---- |
| GET | `/v1/plugins` | 本部署提供的插件，以及调用方的安装 |
| GET | `/v1/plugins/{slug}` | 单个插件：capability、egress、设置、action、安装 |
| PUT | `/v1/plugins/{slug}/installation` | 安装、重新授权或重新配置 |
| DELETE | `/v1/plugins/{slug}/installation` | 卸载，并删除插件的记录 |
| POST | `/v1/plugins/{slug}/queries/{action}` | 运行只读 action (`plugins:read`) |
| POST | `/v1/plugins/{slug}/commands/{action}` | 运行会写入的 action (`plugins:write`) |

没有任何插件路由接受共享公共 API key：插件只作用于单个 tenant 的数据。两个 action 路由
共享每个 consumer 每分钟 120 次请求的预算，并且一个 consumer 最多同时运行 4 个 action（整个
进程最多 16 个）。

### 原生插件：BlindPay 与 DeFindex

有些集成并不是链本身——一个法币服务商、一个 DeFi 协议——它们需要沙箱刻意不提供的东西：
自己的数据表、入站 webhook、整个部署范围的凭据。它们是**原生插件**：编译进服务、位于
`src/native-plugins/<slug>/` 下的 Nest 模块，与沙箱插件使用同一个 `PLUGINS_ENABLED` 列表开启。

| Slug | 提供的内容 |
| ---- | ---------- |
| `blindpay` | KYC、入金、出金、BlindPay webhook、其 `/v1/admin` 路由（`receivers`、`payins`、`payouts`）以及管理概览中的 `fiat` 部分 |
| `defindex` | `/v1/defindex`——Stellar 上的 DeFindex vaults |
| `eldorado` | `/v1/onramp/p2p` 和 `/v1/offramp/p2p`：El Dorado 的 P2P 市场所列每条链上的代币，用本地货币买入和卖出；二维码收款，经由无需 key 的 `/v1/payment-links/fiat/{id}` 支付；市场的订单 webhook |
| `koywe` | `/v1/onramp/transfer/account` 和免密钥的 `/v1/payment-links/fiat/{id}/transfers`：通过 ARS 银行转账付入卖家在银行转账合作方处自有账户的付款请求，兑换为请求的代币；合作方的 webhook。需要 `eldorado` |
| `manteca` | `/v1/local-payments/verification` 和 `/v1/local-payments/ramps`：在区域支付合作方处进行账户持有人身份验证，在拉丁美洲用本地货币买入和卖出 USDC 与 USDT，以及 `/v1/local-payments/qr-payments`：用稳定币支付商户二维码，以及 `/v1/local-payments/accounts`：此人本地货币的自有银行账户；合作方的 webhook |
| `trustless-work` | `/v1/protected-payments`、无需 key 的 `/v1/protected-payment-links` 以及 `/v1/admin/protected-payments`：Stellar 上基于 Trustless Work 的受保护付款 |

- **未列出即不存在。** `PLUGINS_ENABLED` 未列出的原生插件永远不会被实例化：其路由返回
  404，其任务从不启动，其变量也不会被校验。若其密钥已设置而 slug 未列出，启动时会发出警告。
- **核心从不导入插件。** lint 禁止在 `src/` 中任何地方导入 `@/native-plugins/*`，
  `src/native-plugins/native-plugins.module.ts` 除外，也禁止一个插件导入另一个。核心需要插件
  数据的地方——管理概览——会提供一个扩展点（`AdminExtensions`），由插件注册进来。
- **不在沙箱中，也不按租户安装。** 原生插件是经过审查、拥有核心权限的代码；它不按租户安装，
  其路由保留各自的 scope（`kyc:*`、`onramp:*`、`offramp:*`、`liquidity:*`）。沙箱插件不能
  使用原生插件的 slug。
- **OpenAPI 契约记录每个原生插件的路由**，无论是否开启：`openapi:generate` 会全部开启。
- **DeFindex 的 submit 只转发它自己的构建交出去的交易。** 构建存款或取款时，会检查
  DeFindex 返回的 envelope 正是所请求的调用（来源为 `caller`，对该 vault 的一次调用，
  金额或份额与请求一致），并以该 key 的 consumer 和网络记录到 `defindex_transaction`，
  直到其时间边界关闭（最长 15 分钟）。`POST /v1/defindex/submit` 计算已签名 envelope
  的哈希，只有当它是这些记录之一时才转发；此前它会转发任何已签名的交易。每笔交易只转发
  一次：DeFindex 的回答会被保存，并返回给之后对它的每一次提交。任何 DeFindex 路由都不接受
  共享公共 key：钱包的 Earn 页面使用已登录账户自己的 key 调用它们。
- **受保护付款同样遵守 DeFindex 的规则**：Trustless Work 构建的每个 envelope 在被记录或签名之前都会经过检查，其 submit 只转发这些记录（见*受保护付款（Trustless Work）*）。其买家路由是原生插件中唯一不需要 API key 的路由组。

## 升级 — 破坏性变更与部署说明

### Stellar 无法承载的金额：返回 `400`，不再是 `500` 或 `201`

- **Stellar 上的 `POST /v1/payment-intents/tx` 和 `/pay` 以 `400 invalid_amount` 拒绝 `amount: "0"` 以及任何高于 `922337203685.4775807` 的金额**；附加在金额之上的商户费用（`paidBy: payer`）使总额超过该上限时也一样。此前 `/tx` 返回 `500`，而 `/pay` 会把该意图存下来（`201`），成为一个无人能支付的链接。如需开放金额，请省略 `amount`。
- **兑换、流动性池和私密支付**在超过该上限时返回同样的 `400`，此前返回 `500`。无需迁移，没有新变量，也没有新的错误码。

### 钱包的 source flow 先退出登录：Authentik 中的一个步骤

- **在 `wallet-source-google` 和 `wallet-source-github` 中把 User Logout stage `cosmos-wallet-source-logout` 绑定在最前面（order 0）**：重新导入 `deploy/authentik/wallet-sign-in.yaml` 的第 5 节，它会创建该 stage 和两个 binding，不改变其他任何内容。没有它时，已登录 Authentik 的浏览器若选择一个尚未被任何人关联的 Google 或 GitHub 账户，该账户会被关联到当前登录的用户：应用收到的是该用户的身份；若该用户已有这个 source 的账户，source 的回调会返回 500。
- **自带客户端的应用**（`wallet-source-wa-<app>-<method>`）会在下一次 `PUT /v1/wallet-apps/{id}/oauth/{method}` 时获得该 stage。没有任何路由、响应、迁移或变量发生变化。

### 提供方页面上的钱包应用：一个新的读取路由

- **新路由 `GET /v1/wallet/auth/oauth/session/{state}/app`**（`payments:read`，共享公钥可以调用）：一次待完成的 OAuth 登录所属的钱包应用，其名称，以及按验证码邮件同样条件显示的 logo（否则 `app` 为 null）。无需迁移，没有新变量，现有响应都不变。
- **网关无需任何新配置**：它走钱包路由（`/v1/wallet/*`，允许任何来源的 CORS）。运营方的 Authentik 主题在流程页面调用它，把应用显示在 Cosmos 旁边；不调用它的主题，页面保持原样。

### 登录邮件中的钱包应用 logo：一次迁移和一次域名证明

- **迁移 `20261216150000_wallet_app_logo_proof`** 为 `wallet_app` 新增两个可为空的列（`logoVerifiedOrigin`、`logoVerifiedAt`）；不改写任何现有数据。在新版本提供服务前运行 `migrate deploy`。
- **登录验证码邮件可以在应用名称旁显示其 logo**，但仅当 logo 的域名提供在 `walletApps` 中列出应用 id 的 `/.well-known/cosmos-pay.json`，且应用以该 logo 保存（带 `logoUrl` 的 `PATCH /v1/wallet-apps/{id}`）时。保存时按访问 webhook 的方式读取该文件：只访问公网地址，不跟随重定向，最多 5 s 和 16 KiB，读取不到文件只会让邮件不显示 logo。在此之前保存的应用，要再次保存后邮件才会显示 logo。
- **新增响应字段 `logoInEmail`**（布尔值），每个钱包应用都有。没有新路由、新 scope 或新错误码。

### 所有网络上的钱包应用：无需迁移

- `isolated` 钱包应用的 `chains`，以及带其 `X-Cosmos-App` 发送的 `POST /v1/wallet/auth/finish`、`PUT /v1/wallet/backup`、`PUT /v1/wallet/addresses` 和 `POST /v1/wallet/auth/token` 上的 `chain`，接受支付链接结算的所有网络，Aleo 除外。链字段是文本列：无需迁移任何数据。不带 `X-Cosmos-App` 时，以及 `shared` 应用的 `chains` 中，仍与以前一样只接受 `stellar`、`solana`、`monad` 和 `arc`（`400 validation_failed`）。
- 钱包签名最长可达 256 个字符（以前为 200），以容纳 `<public key hex>:<signature hex>` 形式。
- 新依赖：`@scure/base` 和 `@scure/starknet`（MIT），基于已安装的 `@noble/curves` 和 `@noble/hashes`。

### 平台指标：一个新模块、三张表和一个默认开启的作业

- **迁移 `20261209000000_platform_metrics`** 创建 `platform_metric_daily`、`platform_metric_cursor` 和 `platform_metric_snapshot` 三张新的空表；不会重写任何现有数据。在新构建提供服务前运行 `migrate deploy`。
- **作业默认开启**（`PLATFORM_METRICS_ENABLED=false` 可停止）。首次运行会从数据库、XLM 价格和包注册表回填 2026 年；Stellar 钱包扫描每次运行最多读取 1500 个 Horizon 页面（大约每个钱包每天一个请求，另加每 200 个操作一个），因此会在多次运行中追上进度。汇总中的 `coverage` 显示每个数据源的进度。参见*平台指标*。
- **网站流量需要 `PLATFORM_METRICS_CLOUDFLARE_API_TOKEN`**，即在 `PLATFORM_METRICS_CLOUDFLARE_ZONES` 上具有 Zone > Analytics > Read 权限的 Cloudflare API 令牌（只按名称给出的 zone 还需要 Zone > Zone > Read）。没有它，`web` 指标保持关闭，其他一切不变。
- **访问日志和活动的清理最多可多保留 7 天**，直到作业统计完某一天。
- **新的控制台路由** `GET /v1/admin/metrics/summary` 和 `GET /v1/admin/metrics/daily`，与 `/v1/admin` 的其他路由使用相同的守卫和读取审计。没有新的 scope，也没有新的错误码。

### 钱包地址：一条新路由和一张新表

- **迁移 `20261208230643_wallet_account_addresses`** 创建 `wallet_account_address`，一张新的空表；不会重写任何现有数据。在新构建提供服务前运行 `migrate deploy`。
- **新路由 `PUT /v1/wallet/addresses`**（`payments:write`，允许共享公共 key，可选 `X-Cosmos-App`，预算 `wallet-addresses`：每个客户端地址每十分钟 20 次）：见 *钱包在每条链上的地址*。没有新变量，也没有新错误码；网关现有的带密钥路由已经能提供它。

### Cosmos Explorer：已登录用户的钱包和活动

- **新路由 `GET /v1/explorer/account`**（`@Public()`，预算 `explorer:account`：每个客户端地址每分钟 300 次），供 Cosmos Explorer 的服务器调用。它不接受 API key：它的授权来自 `Authorization: Bearer` 中 explorer 自己的 OIDC 访问令牌，并在本服务内校验（仅 RS256，签名密钥须由 issuer 的 JWKS 发布，`iss` 完全一致，`aud` 等于 `EXPLORER_OIDC_CLIENT_ID`，`exp` 和 `nbf` 允许 30 s 偏差）。它以 `Cache-Control: no-store` 返回 `wallets`（该 Cosmos Wallet 账户的钱包，每个网络和地址一条）和 `activity`（最近 50 个事件）。新增错误码：`invalid_token`（401，任何令牌问题都返回它，不带细节）和 `explorer_link_disabled`（503）。
- **账户只按令牌中的 email 查找，且仅当令牌写明 `email_verified: true` 时。** 其他任何令牌，无论多么真实，都只得到空列表；没有任何回退。活动只包括该账户自己的 consumer（`cosmos_wallet_<id>`）写下的记录：所有链上的 swap、跨链 swap、USDT0 转账、payment intent、流动性操作、它发起的 P2P 会话以及它的受保护付款。其他 consumer 的记录即使写着它的某个地址也不包括在内，因为任何人都能输入一个地址。
- **配置前保持关闭：** 同时设置 `EXPLORER_OIDC_ISSUER` 和 `EXPLORER_OIDC_CLIENT_ID`。explorer 的服务器直接调用本服务，因此不新增网关路由；它应在 `X-Forwarded-For` 中带上访问者的地址，否则所有访问者共用 explorer 主机的预算。无需迁移。

### 串联路由：只收一次佣金，一张新表

- **迁移 `20261208000000_route_leg`** 创建 `route_leg`。在新构建提供服务前运行 `migrate deploy`。
- **新增可选字段，不使用时一切照旧：** `POST /v1/cctp/quote`、`POST /v1/usdt0/quote` 和 `POST /v1/cross-chain-swaps/quote` 上的 `routeLeg`；`POST /v1/cctp/transfers`、`POST /v1/usdt0/transfers` 和 `POST /v1/cross-chain-swaps` 上的 `routeAfter`，此时不收佣金（见 *串联路由：只收一次佣金*）。新错误码 `route_leg_refused`（400、409）。

### USDC 桥：新模块，无数据表

- **新路由**（`swaps:read` / `swaps:write`，接受共享公钥）：`GET /v1/cctp/routes`、`POST /v1/cctp/quote`、`POST /v1/cctp/transfers`、`POST /v1/cctp/transfers/submit` 和 `GET /v1/cctp/transfers/{hash}`。新预算：`cctp:quote`（每分钟 60 次）、`cctp:create` 和 `cctp:submit`（每分钟 20 次）、`cctp:status`（每分钟 120 次）。
- **无需迁移，无需配置：**`CCTP_IRIS_API_URL` 和 `CCTP_IRIS_TIMEOUT_MS` 均为可选，网关现有的路由已覆盖 `/v1/cctp/*`。套餐佣金付给 `STELLAR_SWAP_FEE_WALLET`，它必须信任 USDC；否则带佣金的转账返回 `503 misconfigured`。

### 钱包应用：一个新模块、四张表、按 realm 划分的账户和两个新 scope

- **迁移 `20261206200000_wallet_apps`** 创建 `wallet_app` 和 `wallet_app_user`，为 `wallet_account`、`wallet_auth_handshake` 和 `wallet_login_code` 添加 `realm`（默认 `cosmos`），并把 `wallet_account` 的唯一邮箱替换为唯一的 `(realm, email)`。所有现有行都归入 Cosmos Pay Wallet 的 realm；其他数据不做改写。**迁移 `20261206230000_wallet_app_review_keys_oauth`** 为 `wallet_app` 添加审核相关的列，创建 `wallet_app_key`（每个应用最多一个有效密钥，由部分唯一索引保证）和 `wallet_app_oauth_client`，并把所有现有的 `shared` 应用置为 `pending`。**迁移 `20261207000000_wallet_app_chains`** 为 `wallet_app` 添加 `chains`（默认 `{stellar}`，因此每个现有应用都保留它原有的 Stellar 钱包）。新版本上线前请运行 `migrate deploy`。
- **Cosmos Pay Wallet 没有任何变化：** 不带 `X-Cosmos-App` 时，每个路由、挑战和响应都与以前相同。
- **新路由：** `POST` 和 `GET /v1/wallet-apps`，`GET`、`PATCH` 和 `DELETE /v1/wallet-apps/{id}`，`GET /v1/wallet-apps/{id}/users`，`POST /v1/wallet-apps/{id}/review`，`GET /v1/wallet-apps/{id}/keys`，`POST /v1/wallet-apps/{id}/keys/rotate`，以及 `PUT` 和 `DELETE /v1/wallet-apps/{id}/oauth/{method}`（`wallet-apps:*`），无需密钥的 `GET /v1/wallet-apps/jwks/{id}`（预算 `wallet-app-jwks`，每个客户端地址每分钟 120 次），以及 `POST /v1/wallet/auth/token`（`payments:write`，共享公共 key，预算 `wallet-app-token`，每十分钟 30 次）。登录路由接受可选的 `X-Cosmos-App` 请求头，应用中的 `finish` 返回 `userId` 和 `identityToken` 而不是 key。新错误码：`wallet_app_unavailable` 和 `wallet_app_chain_not_allowed`（400），`wallet_app_origin_not_allowed`、`wallet_app_organization_required` 和 `wallet_app_not_approved`（403），`wallet_app_limit`（409）。
- **共享应用需等待运营方处理。** 平台控制台通过 `GET /v1/admin/wallet-apps`、`POST /v1/admin/wallet-apps/{id}/approve` 和 `POST /v1/admin/wallet-apps/{id}/reject` 审核它们（审计记录为 `walletApps.approve` / `walletApps.reject`）；在获得批准之前，登录路由返回 `403 wallet_app_not_approved`。
- **scope `wallet-apps:read` 和 `wallet-apps:write` 是新增的。** 现有 key 没有它们，会收到 `insufficient_scope`；请在开发者平台上授予。注册表还需要 `X-Consumer-Org`，由网关根据组织 key 的元数据设置。
- **每个应用各有密钥，用 `WALLET_BACKUP_ENCRYPTION_KEY` 封存：** 每个应用的签名密钥随机生成，并用它封存后存储，`iss` 是 `WALLET_AUTH_PUBLIC_BASE_URL`；缺少其中任何一个，密钥集以及应用的 `finish` 和 token 续期都会返回 `503 misconfigured`。轮换 `WALLET_BACKUP_ENCRYPTION_KEY` 之后，`npm run backups:reencrypt` 会连同备份一起重新封存应用密钥；只有在它报告没有任何失败之后，才能把旧密钥从 `WALLET_BACKUP_ENCRYPTION_PREVIOUS_KEYS` 中移除，否则任何应用都无法签发身份 token。
- **新变量 `WALLET_AUTH_AUTHENTIK_API_TOKEN`：** 一个有权管理 sources、flows 和 stages 的 Authentik API token，应用自己的 Google 和 GitHub 登录需要它（它需要 `WALLET_AUTH_OIDC_ISSUER`，且恢复服务器会拒绝它）。没有它时，保存应用的 OAuth 客户端会返回 `503 misconfigured`，应用通过本部署的 Google 和 GitHub sources 登录；其他一切照常工作。
- **网关：** 为 `GET /v1/wallet-apps/jwks/*` 添加一条无需密钥的前缀路由，并用一个接纳各应用来源（任意来源、不带凭据）且允许 `X-Cosmos-App` 和 `X-Wallet-Session` 请求头的 CORS 策略来提供 `/v1/wallet/*`（见*钱包应用：为你自己的用户提供登录*）。

### 邮件：仅 SMTP，Resend API 已移除

- **不再读取 `MAIL_RESEND_API_KEY`。** 本服务发送的所有邮件（钱包登录验证码、恢复验证码、别名恢复、付款收据）都通过 SMTP 发出（`MAIL_SMTP_HOST`、`MAIL_SMTP_PORT`、`MAIL_SMTP_SECURE`、`MAIL_SMTP_USER`、`MAIL_SMTP_PASS`）。生产环境中是同一台主机上 Cosmos 自己的仅发送邮件服务器（带 DKIM 的 Postfix），因此没有第三方的发送配额；各入口自身的限制保持不变。
- **部署前先切换环境变量。** 当前运行的版本在未设置 `MAIL_RESEND_API_KEY` 时已经通过 SMTP 发送：设置 `MAIL_SMTP_*` 和新的 `MAIL_FROM`，在主部署和两台恢复服务器上删除 `MAIL_RESEND_API_KEY`，重启它们，然后再部署本版本。仍然只有 `MAIL_FROM` 加 `MAIL_RESEND_API_KEY` 的部署会拒绝启动，并指出该变量。
- **发送失败只记录为 `smtp failed: <code> <reply code>`**：SMTP 服务器的文本可能包含收件人地址。

### Checkout sessions：一个新模块、一张表和两个 webhook 事件

- **迁移 `20261203230000_checkout_sessions`** 创建 `checkout_session`，并向 `WebhookEventType` 追加 `CHECKOUT_SESSION_COMPLETED` 和 `CHECKOUT_SESSION_EXPIRED`。
- **新路由：** `POST /v1/checkout/sessions`、`GET /v1/checkout/sessions`、`GET /v1/checkout/sessions/{id}` 和 `POST /v1/checkout/sessions/{id}/expire`（`payments:*`），以及无需密钥的 `GET /v1/payment-links/checkout-sessions/{id}`（预算 `payment-links-checkout:read`，每分钟 60 次），由已存在的无需密钥 `/v1/payment-links/*` 路由提供服务。
- **无需配置**：扫描按观察器节奏运行（`OBSERVER_ENABLED`、`OBSERVER_INTERVAL_MS`）。

### 本地支付：本地账户，以及两张表

- **迁移 `20261203210000_local_payments_accounts`** 创建 `local_payments_account` 和 `local_payments_account_transfer`。仅新增表。
- **新路由**（插件 `manteca`）：`POST /v1/local-payments/accounts`、`GET /v1/local-payments/accounts`、`GET /v1/local-payments/accounts/{id}` 和 `GET /v1/local-payments/accounts/{id}/transfers`，使用 `onramp:*` scope。新错误码：`local_account_exists`（409）。新预算：`local-payments:accounts`（每分钟 5 次）。
- **请合作方将账户事件**（`VIRTUAL_ACCOUNT_STATUS_UPDATE`、`VIRTUAL_ACCOUNT_TRANSFER_STATUS`、`VIRTUAL_ACCOUNT_TRANSFER_REVERTED`）发送到已登记的 webhook，使用同一密钥。没有这些事件时，账户在读取时仍会激活，但不会列出任何转账。

### 本地支付：二维码支付，以及一张表

- **迁移 `20261203180000_local_payments_qr_payments`** 创建 `local_payments_qr_payment`。仅新增一张表。
- **新路由**（插件 `manteca`）：`POST /v1/local-payments/qr-payments/preview`、`POST /v1/local-payments/qr-payments/{id}/pay`、`GET /v1/local-payments/qr-payments` 和 `GET /v1/local-payments/qr-payments/{id}`，使用 `offramp:*` scope。新错误码：`payment_destination_invalid`（400）、`payment_lock_expired`（409）、`amount_required`（422）。新预算：`local-payments:qr-preview`（每分钟 20 次）和 `local-payments:qr-pay`（10 次）。
- **无需配置**；合作方的 `PAYMENT_REFUND` 会送达已登记的 webhook。支付是否等待存款是合作方对公司的设置：请其为自托管钱包开启存款阶段。

### 本地支付：买入和卖出，以及一张表

- **迁移 `20261203150000_local_payments_ramps`** 创建 `local_payments_ramp`。仅新增一张表。
- **新路由**（插件 `manteca`）：`GET /v1/local-payments/ramps/quote`、`POST` 和 `GET /v1/local-payments/ramps`、`GET /v1/local-payments/ramps/{id}`。没有新错误码：验证尚未 `active` 时发起出入金返回 `409 verification_required`。新预算：`local-payments:ramps`（每分钟 10 次）和 `local-payments:ramp-quotes`（60 次）。
- **无需额外配置**，沿用插件已有的变量；合作方的 `SYNTHETIC_STATUS_UPDATE` 会送达已登记的 webhook。

### 本地支付：一个新的原生插件和两张表

- **迁移 `20261203120000_local_payments_verification`** 创建 `local_payments_verification` 和 `local_payments_webhook_event`。仅新增表。
- **新路由**（插件 `manteca`）：`GET` 和 `POST /v1/local-payments/verification`、`POST /v1/local-payments/verification/documents` 以及 `POST /v1/local-payments/webhooks`。新错误码：`identity_refused`（400），`verification_exists`、`verification_required` 和 `identity_in_use`（409），`local_payments_unavailable`（503）。新预算：`local-payments:verification`（每分钟 5 次）和 `local-payments:documents`（10 次）。
- **配置前保持关闭：** 把 `manteca` 加入 `PLUGINS_ENABLED`，设置每个环境的 `MANTECA_*` 变量，添加网关路由并登记 webhook（见 *拉丁美洲本地支付*）。

### 通过 P2P 市场在付款方页面上支付的收款（直接）

- **迁移 `20261113120000_p2p_direct_orders` 和 `20261124120000_p2p_direct_processing_deadline`** 为 `p2p_payment_request` 添加可为空的 `processingSessionId` 和 `processingUntil`（并在 `status, processingUntil` 上建索引）；不改写任何数据。新构建上线前运行 `migrate deploy`。
- **收款请求（新增字段）：** 卖家和付款方视图中的 `p2pDirect`。`processing` 现在也可能表示直接订单的付款方声称已转账：订单完成时变为 `paid`，订单取消时重新变为 `open`。
- **新的无 key 路由**，位于 `/v1/payment-links/fiat/{id}/direct/` 下：`login`、`login/verify`、`kyc`、`kyc/details`、`kyc/phone`、`accounts`、`orders`、`orders/{orderId}`、`orders/{orderId}/paid` 和 `orders/{orderId}/cancel`。新的错误码：`session_expired`（401），`invalid_email`、`invalid_code`、`invalid_phone`、`invalid_account`、`invalid_cbu`、`invalid_bank` 和 `rejected`（400），`kyc_required`、`too_many_orders`、`order_not_payable` 和 `order_not_cancellable`（409），`p2p_unavailable` 和 `no_sellers`（503）。新的预算：`payment-links-fiat:direct-login`（每个客户端地址每分钟 5 次）、`payment-links-fiat:direct-verify`（10）、`payment-links-fiat:direct-read`（30）和 `payment-links-fiat:direct-write`（30），以及 `payment-links-fiat:direct-login-email`（每个电子邮件地址每小时 5 次）和 `payment-links-fiat:direct-login-request`（每笔收款每十分钟 20 次）。
- **直接订单是卖家的一个会话**（`GET /v1/onramp/p2p/sessions`），其 `widgetUrl` 是收款自己的页面，因为没有窗口。
- **配置前保持关闭：** 设置 `ELDORADO_API_REFERRAL_ID` 和 `P2P_DIRECT_SESSION_SECRET`（以及 `ELDORADO_CLIENT_ID`）。**网关：** 在无 key 的 `/v1/payment-links/*` 路由的 CORS `allow_headers` 中加入 `X-Payer-Session`；无需新路由。

### 银行转账收款：一个新的原生插件、五张表和 `processing`

- **迁移 `20261112180000_bank_transfer_charges`** 创建 `bank_transfer_account`、`bank_transfer`、`bank_transfer_webhook_event`、`bank_income_event` 和 `bank_transfer_crypto_account`，并为 `p2p_payment_request` 添加 `methods` 和 `paidMethod`（已有行会被填充：`["p2p"]`，已支付的为 `p2p`）。在新构建提供服务前运行 `migrate deploy`。
- **付款请求（新增字段）：** 卖家和付款方视图中的 `methods`、卖家视图中的 `paidMethod`，以及状态 `processing`。按 `status` 分支的客户端必须处理 `processing`（已收款，代币在途）：它永远不会显示为过期，也不能取消（`409 request_closed`）。
- **新路由**（插件 `koywe`）：`GET` 和 `POST /v1/onramp/transfer/account`、免密钥的 `POST /v1/payment-links/fiat/{id}/transfers` 以及 `POST /v1/onramp/transfer/webhooks`。新错误码：`invalid_document`、`method_unavailable` 和 `invalid_tax_id`（400）、`account_required`（403）、`account_exists`（409）、`transfer_unavailable`（503）。新预算：`payment-links-fiat:transfer`（每个客户端地址每分钟 10 次）和 `onramp-transfer:account`（5 次）。
- **配置前保持关闭：** 将 `koywe` 加入 `PLUGINS_ENABLED`（与 `eldorado` 一起），设置每个环境的 `KOYWE_*` 变量和 `KOYWE_DOCUMENT_PEPPER`，添加网关路由，注册 webhook 和合作方的策略规则（见*银行转账收款*）。

### Arc：第四条原生结算的链

- **`arc` 是 `chain` 的新取值**，适用于支付意图和链接、客户钱包、别名和钱包登录，也出现在每个列出链的 OpenAPI 枚举中（`PAYMENT_NETWORKS` 现在有 36 项，`GET /v1/payment-intents/networks` 多一行）。对 `chain` 做分支判断的客户端应处理它。现有内容不变：Monad 保持原有行为和变量，未指定链的 `0x` 地址仍按 Monad 读取。
- **无需迁移：** 链以文本存储，Arc 的充值地址与 Monad 的一起存入 `evm_deposit_address`（`chain = 'arc'`）。
- **新变量，均为可选：** `ARC_RPC_URL_MAINNET`、`ARC_RPC_URL_TESTNET`、`ARC_RPC_TIMEOUT_MS`、`ARC_LOG_BLOCK_RANGE`、`ARC_RELAYER_PRIVATE_KEY`、`ARC_DEPOSIT_TOKEN_FEES`。没有 relayer 密钥时，Arc 链接会被拒绝（`400 network_unsupported`），`GET /v1/payment-intents/networks` 将 Arc 报告为不可用；有密钥时，请在每个层级为其地址充值 USDC（见 Arc 一节）。启动时会拒绝与 `MONAD_RELAYER_PRIVATE_KEY` 相同的 `ARC_RELAYER_PRIVATE_KEY`。
- **Monad 与 Arc：已部署 forwarder 上的小额余额不再被 flush。** forwarder 部署后到账的余额，只有值得 gas 时 relayer 才会 flush：高于该充值自身的手续费，或对没有手续费的代币而言达到意图的完整金额（开放金额永不）。更小的余额留在 forwarder 中，任何人都可以调用 `flush` / `flushToken`，它们只会付给商户。充值手续费的报价也从不低于该链的 gas 下限（Arc 为 20 gwei）。
- **Arc 不支持：** 同链兑换和跨链兑换、来自其他网络的付款、USDT0、受保护付款、私密付款以及沙盒。兑换路由在校验时拒绝 `arc`。
- **Monad：回滚的交易不再使意图失败。** `POST /v1/payment-intents/{id}/validate` 过去会在一笔回滚交易调用了代币的 `transfer(payee, amount)` 或向收款方发送了该金额时，把 Monad 意图标记为 `FAILED`。这样的交易不带任何属于该意图的内容，因此任何人只需付 gas 就能把意图变成 `FAILED`（终态）。现在在 Monad 和 Arc 上它只是普通的不匹配（`valid: false`，状态不变）；由 memo 或 reference 绑定的 Stellar 和 Solana 不变。

### 支付链接：测试网沙盒

- **迁移 `20261117130000_sandbox_payouts`** 创建 `sandbox_payout` 表；不改写任何数据。
- **`dev` 密钥可以在沙盒结算的、通过充值地址付款的网络上创建链接**（此前在所有这些网络上都得到 `400 network_unsupported`）。此类链接使用该网络的测试稳定币，并记录 `crossChainFeeBps` 为 0。
- **新路由：** `GET /v1/payment-intents/networks`（`payments:read`，共享公钥可以调用）。
- **新变量，均为可选：** `SANDBOX_DEPOSIT_SEED`、`SANDBOX_TREASURY_PRIVATE_KEY`、`SANDBOX_RPC_URLS`、`SANDBOX_CUSD_ADDRESSES`、`SANDBOX_RPC_TIMEOUT_MS`。前两个只在需要结算测试付款的部署上设置，并使用专为沙盒生成的密钥：启动时会拒绝与 `MONAD_RELAYER_PRIVATE_KEY` 相同的金库密钥。
- **XRP Ledger、NEAR、Sui 和 Aptos 测试网也会结算**，无需新变量：它们的金库由 `SANDBOX_TREASURY_PRIVATE_KEY` 派生。运行 `npm run sandbox:status -- --secrets-file <file>` 查看它们的地址，为每个金库充入其 gas 币和测试 USDC，然后运行一次 `npm run sandbox:prepare -- --secrets-file <file>`（XRP Ledger 的 trustline、NEAR 的代币注册）。Scroll 不再结算：其测试网已关闭，`SANDBOX_CUSD_ADDRESSES` 中的 `scroll` 条目会被忽略。

### 支付链接：所有网络上的开放金额、商户手续费和收据

- **迁移 `20261117120000_payment_link_payer_and_limits`** 为 `payment_intent` 增加可空列（`payerEmail`、`payerLang`、`receiptClaimedAt`、`receiptSentAt`、`depositMaxPerPayer`、`depositBudgetPerWindow`），为 `payment_deposit` 增加（`payerEmail`、`payerLang`、`merchantFee`），并增加 `customer.emailProvidedByPayer`（默认 `false`）。在每个数据库上运行 `migrate deploy`。
- **迁移 `20261117121000_payment_receipt_safety`、`20261117122000_payment_payer_sessions`、`20261117123000_payment_payer_session_proof` 和 `20261117124000_payment_intent_paid_on_chain_at`** 增加 `payment_intent.receiptTo`、`receiptToAt` 和 `receiptSkippedAt`、表 `payment_payer_session` 以及 `payment_deposit.payerSessionId`，并删除本版本第一个迁移添加的付款方列（`payment_intent.payerEmail`、`payerLang`；`payment_deposit.payerEmail`、`payerLang`），这些列从未存放数据。收据不再包含链接的留言。
- **新路由：** 无密钥的 `POST /v1/payment-links/{id}/payer`（返回 `payerToken`）、`GET /v1/payment-intents/{id}/route-check` 和 `GET /v1/payment-intents/{id}/payer-emails`（`payments:read`）。`POST /v1/payment-links/{id}/deposits` 现在要求 `payerToken`，`events` 也接受它以及 `address` 和 `txHash`；没有金额的链接上，报价和充值接受 `amount`；`deposit-assets` 在 `data` 旁返回 `routes`。
- **收据需要邮件发送器：** 设置 `MAIL_FROM` 以及 `MAIL_RESEND_API_KEY` 或 `MAIL_SMTP_*`。缺少时收据会等待（并记录日志），在配置发送方后的三天内发出。
- **新增响应字段：** 支付意图（及其 webhook）上的 `depositLimits`、`receiptTo`、`receiptSentAt` 和 `receiptSkippedAt`，充值上的 `merchantFee`，客户上的 `emailProvidedByPayer`。

### 支付链接：所有网络，可从任意网络付款

- **迁移 `20261116120000_payment_deposits`** 创建 `payment_deposit` 与 `payment_deposit_reservation` 表，并为 `payment_intent` 增加两个可空列（`crossChainFeeBps`、`paidFrom`）；不改写任何已有数据。在新版本提供服务前，在每个数据库上运行 `migrate deploy`。
- **支付意图的 `chain` 新增 32 个网络**（`POST /v1/payment-intents/pay`、列表筛选、响应和 webhook 负载）。按 `stellar`、`solana`、`monad` 分支的集成必须处理其他网络。公开读取中 `payTo` 现在可为空（在这些网络上为 null），并新增 `crossChainPayment`；所有者读取和 webhook 中新增 `paidFrom`。
- **新路由：** 无密钥的 `GET /v1/payment-links/{id}/deposit-assets`、`POST /v1/payment-links/{id}/quote`、`POST /v1/payment-links/{id}/deposits` 和 `GET /v1/payment-links/{id}/deposits/{depositId}`，以及 `GET /v1/payment-intents/{id}/deposits`（`payments:read`）。网关的无密钥 `/v1/payment-links/*` 路由已支持 GET 和 POST。
- **没有新变量**，但凡是套餐收取 swap 佣金的部署都必须设置 `NEAR_INTENTS_FEE_RECIPIENT`：否则新网络上的链接会被拒绝（`503`），Stellar、Solana 或 Monad 上的链接创建时不支持从其他网络付款。充值 observer 与其他 observer 一起运行（`OBSERVER_ENABLED`）。

### P2P 入金：以本地货币计的二维码收款，以及市场的订单 webhook

- **迁移 `20261112120000_p2p_payment_requests`** 创建 `p2p_payment_request` 表，并为 `p2p_ramp_session` 添加可空列（`paymentRequestId`、`providerOrderId`、`providerStatus`、`deliveredAmount`、`txHash`、`completedAt`）；不改写任何内容。在新构建提供服务前运行 `migrate deploy`。
- **新路由**（`eldorado` 插件）：`POST` 和 `GET /v1/onramp/p2p/payment-requests`、`GET /v1/onramp/p2p/payment-requests/{id}`、`POST /v1/onramp/p2p/payment-requests/{id}/cancel`，无需 key 的 `GET /v1/payment-links/fiat/{id}` 和 `POST /v1/payment-links/fiat/{id}/sessions`，以及 `POST /v1/onramp/p2p/webhooks`。新错误码：`request_closed`（409）和 `webhook_signature_invalid`（401）。
- **会话新增两个可空字段**（仅新增）：`status`，即市场对该订单的最新状态，以及 `paymentRequestId`。
- **网关：** 为恰好是 `POST /v1/onramp/p2p/webhooks` 的请求添加一条无 key 路由。`/v1/payment-links/*` 已经无需 key；其 CORS 插件必须允许 `POST`，与支付链接自己的路由一样。
- **注册 webhook：** 通过邮件连同 Client ID 向市场注册 `https://api.cosmospay.lat/cosmos-api/v1/onramp/p2p/webhooks`。在此之前，没有任何请求会被标记为已付款。
- **可选变量** `ELDORADO_WEBHOOK_JWKS_URL_MAINNET` 和 `ELDORADO_WEBHOOK_JWKS_URL_TESTNET`（默认：市场自己的 JWKS）。
- **新预算：** `onramp-p2p:payment-request`（按 consumer 和客户端地址计，每分钟 20 次），以及按客户端地址计的 `payment-links-fiat:read`（60）和 `payment-links-fiat:session`（10）。

### 兑换、流动性、隐私支付、跨链兑换和 USDT0：按 id 访问的记录遵循密钥的网络

- **`GET /v1/swaps/{id}`、`POST /v1/swaps/{id}/submit`、`GET /v1/liquidity-pools/operations/{id}`、`POST /v1/liquidity-pools/operations/{id}/submit`、`GET /v1/zk-payments/{id}`、`GET /v1/cross-chain-swaps/{id}`、`POST /v1/cross-chain-swaps/{id}/deposit` 和 `GET /v1/usdt0/transfers/{id}` 对另一个网络上的记录按不存在的记录处理（`404`）**（API 行为修复）：沙盒密钥只能访问该账户测试网络上的记录，生产密钥只能访问其主网记录，与各个列表一直以来的行为一致。Solana 和 Monad 兑换、跨链兑换和 USDT0 转账只在主网上，因此沙盒密钥按 id 再也找不到其中任何一条。此前，沙盒密钥可以读取和提交同一账户的主网兑换与流动性操作，读取其跨链兑换并上报其充值，读取其 USDT0 转账；生产密钥可以读取该账户测试网络上的隐私支付。无需迁移，没有新变量。

### 支付意图：按 id 访问的意图遵循密钥的网络

- **`GET`、`PATCH` 和 `DELETE /v1/payment-intents/{id}`、`POST /v1/payment-intents/{id}/validate` 以及 `GET /v1/payment-intents/{id}/transitions` 对另一个网络上的意图返回 `404`**（API 行为修复）：沙盒密钥只能访问该账户测试网络上的意图，生产密钥只能访问其主网意图，与列表一直以来的行为一致。此前，沙盒密钥可以读取、修改、验证和删除同一账户的主网意图。无需迁移，没有新变量。

### P2P 入金与出金：向共享公钥开放

- **无需迁移。** 共享公钥现在可以调用 `/v1/onramp/p2p` 和 `/v1/offramp/p2p` 上的 `POST .../quotes`、`POST .../sessions` 和 `GET .../sessions/{id}`；列表仍对它关闭。它开启的会话会返回 `publicToken`，读回时必须放在 `X-Record-Token` 中。
- **公钥需要相应 scope。** 给公共消费者 `onramp:read`、`onramp:write`、`offramp:read` 和 `offramp:write`（由开发者平台签发）；没有它们，这些路由照旧返回 `403 insufficient_scope`。
- **可选的 `ELDORADO_PUBLIC_REFERRAL_ID`** 让匿名使用与账户分开计价（见 **环境变量**）。

### 响应从不提及提供方的名称

- **无需迁移，没有新变量，没有改动 code：** 只改了文字。请按 `code` 匹配，不要按消息或标签匹配。
- **消息和契约只说明服务做什么，从不说明由谁运营：** 跨链路由、法币合作方、P2P 市场、Solana 和 Monad 的兑换路由、跨链桥、金库协议、受保护支付服务。在 `provider_error` 消息中转述的提供方原因会去掉其名称和链接。
- **`503 misconfigured` 不再写出需要设置的变量：** 服务器日志会连同路由一起记录它（`AllExceptionsFilter`）。
- **`x-cosmos-upstream` 的标签** 为 `Fiat partner`, `Cross-chain route`, `Solana swap route`, `Monad swap route`, `Vault protocol`, `Protected-payments service`（原为 `BlindPay`, `NEAR Intents`, `Jupiter`, `Kuru Flow`, `DeFindex`, `Trustless Work`）。`/v1/defindex` 的操作使用标签 `Yield vaults`，其 operation id 为 `VaultsController_*`，schema 为 `VaultDepositDto`、`VaultWithdrawDto`、`VaultSubmitDto`、`VaultBuildEntity`、`VaultSubmitResultEntity`。
- **新字段与旧字段并存，旧字段保留并标记为弃用：** `GET /v1/usdt0/routes` 上的 `bridgeContract`（`oft`），受保护支付上的 `fees.serviceFeeBps`（`fees.trustlessWorkBps`），以及平台控制台按组织统计中的 `fiatReceivers`（`blindpayReceivers`）。
- **重命名的配额：** `fiat:quota`（原 `blindpay:quota`），`vaults:build` 和 `vaults:submit`（原 `defindex:build`、`defindex:submit`）。其计数在部署时重新开始。
- **仍带有提供方名称，因为它们是契约：** `/v1/defindex` 路径、`blindpayId`、`provider` 的 `jupiter` / `kuru` 值、`spei_bitso`、`transfers_bitso` 和 `ach_cop_bitso` 通道，以及从法币合作方的原始响应中透传的字段（`blindpay_bank_details`、`blindpayContractAddress`）。

### P2P 入金与出金：一个新的原生插件和一张表

- **迁移 `20261105120000_p2p_ramp_sessions`** 创建 `p2p_ramp_session` 表；不改写任何内容。
  在新构建提供服务前运行 `migrate deploy`。
- **启用前保持关闭。** 将 `eldorado` 加入 `PLUGINS_ENABLED`。不需要任何变量；
  `ELDORADO_CLIENT_ID` 和 `ELDORADO_REFERRAL_ID` 开启确定报价。
- **新预算：** `onramp-p2p:quote` 与 `offramp-p2p:quote`（各每分钟 30 次），`onramp-p2p:session` 与 `offramp-p2p:session`（各每分钟 20 次），
  按 consumer 和客户端地址计。

### 插件：预装 Sub Rosa、原子化的 storage 写入与并发上限

- **无需迁移，没有新变量。** `sub-rosa` 随 `plugins/` 发布，由支持团队签名，在
  `PLUGINS_ENABLED` 列出它之前处于关闭状态；之后每个 tenant 授予 `payment_intents:read`
  来安装它。
- **`ctx.storage.compareAndSet`** 是新增的：读取一条记录再写回的插件，现在可以拒绝覆盖并发
  写入者的结果，而不是丢失自己的更新。`put` 保持不变。
- **插件 action 可能返回 `429 rate_limited`**，并带 `Retry-After: 1`，条件是某个 consumer
  已有 4 个在运行，或整个进程已有 16 个。这两个路由此前已经记录了 429（其每分钟预算）。
- **`PLUGINS_ALLOW_UNSIGNED=true` 现在要求 `NODE_ENV` 设为 `development` 或 `test`，且
  `STELLAR_NETWORK` 不是 `public`。** 未设置的 `NODE_ENV` 不再被它视为开发环境。
- **启动时会拒绝 `plugin.json` 中某个 key 出现两次、或文件中含有不可见字符或双向控制字符的
  插件。** 部署前，对每个手动安装的插件运行 `npm run plugins -- check <slug>`；本仓库中的
  插件都能通过。
- **支持团队的签名密钥已轮换。** `PLUGIN_SUPPORT_KEYS` 现在是一把新的 `cosmos-support`
  密钥，`example` 和 `sub-rosa` 已用它重新签名。用旧密钥签名的插件会阻止启动，直到支持团队重新签名。
- **`npm run plugins -- install` 会拒绝降级**，除非指定 `--allow-downgrade`。

### 受保护付款：一个新的原生插件、两张数据表和十个 webhook 事件

- **迁移 `20261102120000_protected_payments`** 创建 `protected_payment` 和 `protected_payment_transaction` 表以及五个枚举，并向 `WebhookEventType` 追加十个值；不改写任何已有数据。在新构建开始提供服务之前运行 `migrate deploy`。
- **启用之前处于关闭状态。** 把 `trustless-work` 加入 `PLUGINS_ENABLED`，并为某个网络至少设置 `TRUSTLESS_WORK_API_KEY_*` 和 `TRUSTLESS_WORK_PLATFORM_SECRET_*`；缺少它们时，其路由在该网络上返回 `503 misconfigured`。平台账户需要 XLM（它支付每一次部署）和 USDC trustline（它在每次放款时接收手续费）。
- **APISIX 需要为买家一侧配置一条无 key 路由。** `/v1/protected-payment-links/*` 与 `/v1/payment-links/*` 一样是 `@Public()`：请把它作为不带 key-auth 的前缀路由提供，与需要 key 的 `/v1/protected-payments` 路由并列。开发者平台会在之后的版本中添加这条路由和收银页（`<payments origin>/protected/<id>`，origin 取自 `PAYMENT_LINK_CHECKOUT_URL`）。
- **新的 webhook 事件：** `PROTECTED_PAYMENT_CREATED`、`PROTECTED_PAYMENT_FUNDED`、`PROTECTED_PAYMENT_SHIPPED`、`PROTECTED_PAYMENT_APPROVED`、`PROTECTED_PAYMENT_RELEASED`、`PROTECTED_PAYMENT_DISPUTED`、`PROTECTED_PAYMENT_RESOLVED`、`PROTECTED_PAYMENT_DEADLINE_PASSED`、`PROTECTED_PAYMENT_EXPIRED` 和 `PROTECTED_PAYMENT_CANCELLED`。订阅了所有事件的端点会收到它们；使用显式列表的端点在把它们加入列表之前不会收到。
- **新的错误码** `protected_payment_buyer_mismatch`（409）和 `protected_payment_signature_invalid`（400）。
- **新的配额：** `protected-payments:create`（每分钟 30 次）、`protected-payments:build` 和 `protected-payments:submit`（各每分钟 20 次），按 consumer 和客户端地址计；无 key 路由上按客户端地址计：`protected-payment-links:read`（60）、`protected-payment-links:build`（10）和 `protected-payment-links:submit`（20）。
- **DeFindex 保持不变：** 其 envelope 检查移到了 `src/stellar/soroban-envelope.ts`，与本插件共用，规则和消息都相同。

### DeFindex：submit 绑定到本服务的构建，并对公共 key 关闭

- **迁移 `20261101120000_defindex_transactions`** 创建 `defindex_transaction` 表以及
  `DefindexTransactionStatus` 和 `DefindexOperationKind` 枚举；不改写任何已有数据。在新
  构建开始提供服务之前运行 `migrate deploy`。
- **`POST /v1/defindex/submit` 只转发这样一笔交易的已签名副本：由
  `POST /v1/defindex/vaults/{vault}/deposit` 或 `/withdraw` 为同一个 API key 的
  consumer、在其网络上构建，且尚未过期**（其时间边界，最长 15 分钟）。其他一切：
  `404 not_found`（构建后被改动、为另一个 key 或网络构建，或从未在此构建）、
  `400 invalid_state_transition`（已过期）、`400 validation_failed`（没有签名、fee
  bump）、`409 operation_in_flight`（同一笔交易正在提交中）。再次提交同一笔交易会返回
  第一次的回答，而不调用 DeFindex。像钱包那样不加改动地签名所构建的 XDR、并用同一个 key
  提交的客户端，无需任何改动。
- **除非 DeFindex 的 envelope 正是所请求的调用且仅此而已，否则构建会被拒绝（`502 provider_error`，并在日志中记录原因）：** 没有 memo，除在 15 分钟内关闭的时间边界外没有其他前置条件，手续费（含 Soroban 资源费）不超过 `DEFINDEX_MAX_FEE_STROOPS`，只有一个操作，存款最小值在所请求的 `slippageBps` 范围内，并且只有一个授权条目，即 `caller` 恰好针对该调用的授权（存款下只允许 vault 从 `caller` 拉取不超过所请求的金额）。
- **共享公共 key 在每个 `/v1/defindex` 路由上都被拒绝**（`403 insufficient_scope`），
  这些路由也不再带有 `x-cosmos-public-key`。
- **过大的金额现在是 `400 validation_failed`，不再是 `502 provider_error`：**`amounts`
  和 `shares` 是不大于 9007199254740991 的整数字符串，这是 `@defindex/sdk` 能精确传递的
  最大值。
- **新的配额：** 两个构建共享 `vaults:build`，submit 使用 `vaults:submit`，每个都是
  每个 consumer 和客户端地址每分钟 20 次（`429 rate_limited`）。它们的 DeFindex 失败现已
  写入契约（`x-cosmos-upstream`：502、503）。
- **新变量 `DEFINDEX_MAX_FEE_STROOPS`**（默认 `10000000`，即 1 XLM，与钱包已执行的上限相同）：一笔 DeFindex 交易最多可向签名者收取的费用。

### 轻松恢复：新模块、新数据表，以及错误响应结构中的 `details`

- **新路由**位于 `/v1/wallet/easy-recovery` 下（`payments:read` / `payments:write`，允许共享公共 key）：在两台设备之间迁移钱包，见[轻松恢复](#轻松恢复在两台设备之间迁移钱包)。现有路由均未改变，网关现有的路由已经能转发它们。
- **迁移 `20261028200000_easy_recovery_sessions`** 创建 `easy_recovery_session` 表和 `EasyRecoveryStatus` 枚举；不改写任何数据。新版本上线前请运行 `migrate deploy`。
- **错误响应结构可能携带 `details`**，仅限记录了它的错误码（目前是 `easy_recovery_code_invalid`，带 `attemptsLeft`）。这是一个新的可选字段：其他错误均不变。
- **没有新变量。** 一个新的 sweeper 按 `WALLET_AUTH_SWEEP_ENABLED` / `WALLET_AUTH_SWEEP_INTERVAL_MS` 的周期删除过期会话，并使用自己的 advisory lock（`881_015`）。

### 支付：结账页何时看到链接；兑换的已结算金额（USD）

- **迁移 `20261027180000_payment_checkout_seen`：** 在 `payment_intent` 上新增可为空的
  `checkoutSeenAt` 列；不改写任何数据。新版本上线前请运行 `migrate deploy`。
- **支付意图返回 `checkoutSeenAt`：** 托管结账页在意图仍开放（待处理或已提交）时最后一次读取它的时间。
  付款方打开页面期间，页面会轮询 `GET /v1/payment-links/{id}`，因此最近 30 秒内的值表示有人正在支付页面上。
  最多每 10 秒写入一次，且不会改动 `updatedAt`。
- **`GET /v1/summary/series` 计算兑换的价值：** `swaps.buckets[].volumeUsd`、
  `swaps.totals.volumeUsd`（含 `unpriced`）和 `swaps.previous.volumeUsd`，即已完成兑换按 NEAR Intents
  当前价格以 USD 计算的卖出金额。
- **托管结账页上报付款方的钱包操作：** `POST /v1/payment-links/{id}/events`
  （`@Public()`，按客户端地址计预算）接收 `walletOpened`、`walletClosed` 或 `sent`，
  支付意图以 `checkoutWalletAt`、`checkoutWalletClosedAt` 和 `checkoutSentAt` 返回。
  仅供参考：状态仍以链上为准。迁移 `20261027190000_payment_checkout_events` 新增三个可为空的列。

### 客户：用多条链上的钱包取代单一账户

- **一个客户拥有钱包**（`wallets`：`chain`、`address`、`label`），按需最多 20 个，位于 Stellar、Solana 或 Monad。`POST /v1/customers` 接受 `wallets`；新路由 `POST /v1/customers/{id}/wallets` 和 `DELETE /v1/customers/{id}/wallets/{walletId}` 用于添加和移除钱包。一个钱包只属于商户的一个客户：若该钱包已属于另一个客户，返回 `409 customer_wallet_taken`（新错误码）。
- **`account` 已弃用，但未移除。** 响应中它保留为第一个钱包的地址（没有钱包时为 null）。创建时它会添加一个钱包；在 `PATCH` 中，地址会替换第一个钱包（或添加一个），null 则移除它，与以前编辑唯一账户的方式相同。`PATCH` 不接受 `wallets`。
- **`payments`、`succeeded` 和 `total` 汇总客户的所有钱包**，每个钱包按其所在链和 key 的网络统计。
- **迁移 `20261027120000_customer_wallets`：** 新增 `customer_wallet` 表；每个已存储的 `account` 成为其客户的第一个钱包，链由地址格式判断，随后删除 `account` 列。若同一商户的两个客户拥有相同账户，由较早创建的客户保留；无法迁移的账户会以 `Previous account: ...` 的形式追加到客户的 `note` 中。
- **已结算付款的付款人按钱包和链匹配：** 已在某个客户钱包中的付款人不会被重复添加；新的付款人会成为带有该钱包的自动客户。

### 商户手续费：兑换上的 `merchantFee`，以及七张表上的可空列

- **新增，向后兼容：** `POST /v1/swaps`（Stellar）、`/v1/swaps/quote`、
  `POST /v1/cross-chain-swaps` 及其报价上的 `merchantFee`；见 **商户手续费**。响应新增
  可为 null 的 `merchantFee`（报价中位于 `fee` 旁）。不带费用的请求构建的内容与之前完全相同。
- **迁移 `20261026150000_merchant_fee`：** 在 `payment_intent`、`swap`、`chain_swap`、
  `cross_chain_swap`、`liquidity_pool_operation`、`zk_payment` 和 `usdt0_transfer` 上新增
  可空的 JSONB 列 `merchantFee`。不回填：现有记录读作无费用。
- **新错误码 `merchant_fee_unsupported`**（400）：在 Solana 或 Monad 兑换上设置商户手续费。
- **Stellar 支付链接也接受 `merchantFee`**（`POST /v1/payment-intents/tx` 与 `/pay`；
  `pay` 链接需要 `amount`）。Solana 与 Monad 链接返回 `merchant_fee_unsupported`。响应与
  公开链接新增 `merchantFee`；公开链接还新增 `payerAccountRequired`。
- **新路由 `POST /v1/payment-links/{id}/transaction`**（`@Public()`）：带手续费的 Stellar
  链接的付款方所签名的 envelope。**部署步骤：** APISIX 为 `/v1/payment-links/*` 配置的
  免密钥路由必须允许 `POST`（其 CORS 插件需允许带 `Content-Type` 的 `POST`），否则收银台
  无法构建它。
- **新变量 `PAYMENT_LINK_CHECKOUT_URL`**（默认 `https://payments.cosmospay.lat`）：这类
  链接的 `uri` 指向的地址。
- **Solana 支付链接也接受 `merchantFee`**（需有 `amount`）：链接是位于新的免密钥路由 `GET` /
  `POST /v1/payment-links/{id}/solana-pay`（`@Public()`，按地址计预算）上的 Solana Pay
  transaction request，由网关的免密钥 payment-links 路由提供。**新变量
  `PAYMENT_LINK_API_URL`**（默认 `WALLET_AUTH_PUBLIC_BASE_URL`）。
- **Monad 支付链接也接受 `merchantFee`**（需启用存款地址）：新合约
  `contracts/PaymentSplitForwarder.sol`（产物 `src/evm/payment-split-forwarder.artifact.ts`，由
  `npm run contracts:compile` 与未改动的 PaymentForwarder 一起编译）。迁移
  `20261026190000_evm_deposit_merchant_fee` 为 `evm_deposit_address` 新增 `feeWallet` 和
  `merchantFee`（现有地址均为 null，仍是 PaymentForwarder）。
- **Solana 兑换也接受 `merchantFee`**：手续费转账被追加到 Jupiter 的交易中
  （`src/solana/solana-message.ts` 读取并重写 v0 交易；地址查找表通过 Solana RPC 读取）。Monad
  兑换仍返回 `merchant_fee_unsupported`。
- **隐私支付也接受 `merchantFee`**：向手续费钱包进行第三笔保密转账。
  `POST /v1/zk-checkout/{id}/confirm` 接收 `merchantFeeTxHash`（仅当支付带商户手续费时必填）；新增
  错误码 `merchant_fee_transfer_mismatch`；响应新增 `merchantFee`，所有者视图另有
  `merchantFeeTxHash`。迁移 `20261026210000_zk_payment_merchant_fee_tx` 为 `zk_payment` 添加可空且
  唯一的 `merchantFeeTxHash`。
- **取整为零的商户手续费会被拒绝**，适用于所有操作（`400 invalid_amount`）；此前在 Stellar 上会构建
  一笔金额为零的付款。
- **流动性操作也接受 `merchantFee`**（`POST /v1/liquidity-pools/deposit` 与 `/withdraw`）：按每种
  资产的 `bps` 收取，在同一笔交易中每种资产各一笔付款；`fixed` 会被拒绝。响应和 webhook 新增
  `merchantFee`，其中 `amountB` / `assetB` 是资产 B 的部分。
- **Monad 兑换也接受 `merchantFee`**：前提是 `KURU_MERCHANT_FEE_ROUTER` 指向已部署的
  `contracts/MerchantFeeSwapRouter.sol`（artifact `src/evm/merchant-fee-swap-router.artifact.ts`）。
  **部署步骤：**从任意账户部署 artifact 的字节码，其后跟上 Kuru Flow router 地址（32 字节字），
  合约没有所有者；然后设置该变量。此类兑换的钱包授权的是 router 而不是 Kuru。未设置时，Monad
  兑换仍返回 `merchant_fee_unsupported`。
- **USDT0 转账也接受 `merchantFee`**：前提是 `USDT0_FEE_WRAPPER` 指向已部署的
  `contracts/soroban/usdt0-fee-wrapper`（wasm 与 crate 一起提交，由
  `USDT0_FEE_WRAPPER_WASM_SHA256` 固定）。**部署步骤：**执行 USDT0 一节中的
  `stellar contract deploy` 命令，然后设置该变量。响应新增 `merchantFee`。未设置时返回
  `merchant_fee_unsupported`。
- **USDT0 转账收取套餐佣金**：通过手续费 wrapper（`USDT0_FEE_WRAPPER`，其 `send` 接收手续费列表），
  按 `amount` 的 `feeBps` 支付给 `STELLAR_SWAP_FEE_WALLET`（必须对 USDT0 有 trustline）。迁移
  `20261026230000_usdt0_commission` 为 `usdt0_transfer` 添加 `feeBps`、`feeAmount` 与 `feeWallet`；
  转账与报价都会返回它们。未配置 wrapper 时，与以前一样不收取佣金。

### 列表遵循密钥的网络；仪表盘读取会被缓存

- **每个列表都限定在密钥所指向的网络**（API 行为修复）：`GET /v1/payment-intents`、
  `/v1/swaps`（带 `?chain=` 时也是）、`/v1/cross-chain-swaps`、`/v1/usdt0/transfers`、
  `/v1/liquidity-pools/operations` 和 `/v1/zk-payments` 只返回该密钥网络的行，分页与
  `total` 都是如此，与 `/v1/summary` 一直以来的做法一致。生产密钥不再看到测试网的 payment
  intents（仪表盘在生产环境下曾列出它们），沙盒密钥也看不到主网的。Solana 和 Monad 兑换、
  跨链兑换和 USDT0 转账只在主网上，因此沙盒密钥不会列出任何一条。按 id 读取单行不变。
- **`/v1/summary`、`/v1/summary/series` 和 `/v1/balances` 按消费者和网络在
  `ANALYTICS_CACHE_TTL_MS` 内复用**（默认 10 秒；`0` 关闭），同时到达的相同调用共享一次计算。
  某个数字最多会滞后新付款这么长时间，且每个副本各有自己的缓存。日志不缓存。
- **NEAR Intents 的代币列表在启动时获取，并在后台刷新**：超过五分钟的 TTL 后，仍会提供现有
  列表（最多一小时），同时由一次获取替换它，因此 USD 数字和跨链资产列表不再每五分钟等待
  1Click 约 0.8 秒。`NEAR_INTENTS_TOKENS_PREFETCH=false` 跳过启动时的获取。无需迁移。
- **`GET /v1/summary/series` 新增 `zkPayments` 部分**：每个区间的隐私支付（`count`、
  `succeeded`、`expired`、`volume`、`volumeUsd`）以及两个窗口的数据（另含 `fees` 和
  `feesUsd`），与其他部分一样只统计密钥所属网络。金额以 XLM 计，按 XLM 价格估值；`expired`
  统计已过期限的待支付记录，与所有读取方式一致。仅为新增：没有字段被修改或移除。无需迁移。

### 仪表盘：以 USD 计的已结算交易额

- **`GET /v1/summary` 和 `GET /v1/summary/series` 以 USD 计算已结算交易额。**`volume` 仍然把每种资产的金额相加；在它旁边，`/v1/summary` 在每一行 `volume` 上返回 `amountUsd`，另外返回 `volumeUsd` 和 `unpriced`；序列在每个支付桶上返回 `volumeUsd`，并在 `totals` 和 `previous` 上返回 `volumeUsd` 和 `unpriced`。仅为新增：没有字段被修改或移除。
- **每种资产按 NEAR Intents 当前的参考价格估值**（其代币列表，即 `GET /v1/cross-chain-swaps/assets` 读取的那份，缓存数分钟）：按今天价格得出的参考数字，而不是每笔支付当天的价格。主网代币只按其合约定价（在 Stellar 上为代码和发行方），因此 NEAR Intents 未列出的代币计入 `unpriced`；沙盒支付按其主网同名资产估值（测试网 XLM 按 XLM 的价格）。
- **价格永远不会让仪表盘失败。** 如果在 2.5 秒（`USD_PRICES_WAIT_MS`）内无法读取 NEAR Intents 的列表，USD 字段为 null（没有活动的桶仍为 `"0.00"`），其余部分照常返回。无迁移，无新变量；阻止对 `NEAR_INTENTS_BASE_URL` 发起出站调用的部署会得到为 null 的 USD 字段。

### USDT0 转账，以及对单笔 swap 的公开读取

- **`/v1/usdt0` 下的新路由**（`swaps:read` / `swaps:write`）：通过 LayerZero 的 OFT 把 USDT0 从 Stellar 发送到 21 个 EVM 网络，仅限主网。它们的作用见 [从 Stellar 发送 USDT0](#从-stellar-发送-usdt0layerzero)。现有响应均未改变。
- **`GET /v1/swaps/{id}` 和 `GET /v1/cross-chain-swaps/{id}` 现在接受携带记录 token 的共享公共 key**，让没有账户发起的 swap 能跟踪自己的状态。在该 key 上，创建现在会返回 `publicToken`；这两个读取、`GET /v1/usdt0/transfers/{id}` 和 `POST /v1/usdt0/transfers/{id}/submit` 需要在 `X-Record-Token` 中携带它（否则返回 `404`）。**非破坏性变更：** 钱包已经在用公共 key 调用 `POST /v1/swaps/{id}/submit` 和 `POST /v1/cross-chain-swaps/{id}/deposit`，它们会拒绝错误的 token，但仍接受缺失的 token，并记录为弃用。钱包应开始发送创建响应中的 `X-Record-Token`；钱包这样做之后，设置 `PUBLIC_RECORD_TOKEN_REQUIRED_ON_LEGACY=true`，这两个路由也会要求携带它。私有 key 不受影响，`GET /v1/swaps` 和 `GET /v1/cross-chain-swaps` 仍对公共 key 关闭。部署步骤：把 `X-Record-Token` 加入网关 CORS 的 `allow_headers`。
- **迁移 `20261025210000_usdt0_transfers`** 创建 `usdt0_transfer` 表和 `Usdt0TransferStatus` 枚举；不改写任何数据。在新版本承接流量之前运行 `migrate deploy`。
- **新变量 `STELLAR_RPC_URL_MAINNET`**，可选：Stellar 主网的 Soroban RPC。未设置时，服务使用 Gateway.fm 的公共端点，它有速率限制；生产环境请设置服务商的端点。
- **`GET /v1/summary/series` 把 USDT0 转账计为 swap**，类型为新增的 `usdt0`（计入 `swaps.totals.byKind` 和每一个 swap 数字），并且现在也为流动性操作和 webhook 投递返回 `buckets`；见下方关于序列的说明。USDT0 转账目前仍不发出 webhook 事件。

### Swaps：交易会添加其 source 缺少的 trustline

- **Stellar 上的 `POST /v1/swaps` 不再拒绝不信任所购资产的 `source`。** 当目标就是 `source`（默认情况）时，信封以该资产的 `changeTrust` 开头，位于佣金支付和 path payment 之前，一次签名同时涵盖两者。以前会返回 `400 trustline_missing`。没有该 trustline 的其他 `destination` 仍会被 `400 trustline_missing` 拒绝，消息现在会说明只有该账户才能添加它（跨链兑换的 Stellar `recipient` 同样如此）。
- **新的响应字段 `trustline`**（`{ code, issuer }` 或 `null`），出现在创建、单条读取和 submit 返回的兑换上：交易为之添加 trustline 的资产。它从存储的信封中读取，因此本版本之前构建的兑换返回 `null`，幂等重放的回答与第一次调用完全相同。`GET /v1/swaps` 不包含它，与 `qr` 一样。
- **新的拒绝 `400 insufficient_balance`**：当添加该 trustline 会使 `source` 在兑换发送的 XLM 和网络费用之后低于新的最低余额（再多一份 0.5 XLM 基础储备）时。流动性存入的余额检查现在也会像网络一样计入赞助和挂单占用的 XLM。
- **`POST /v1/payment-intents/tx` 会拒绝其 `destination` 不信任的发行资产**，返回 `400 trustline_missing`（以前有文档，但从未执行），并为此从 Horizon 读取目标账户。无需迁移，也没有新变量。

### 隐私支付：一个新模块、一张新表和一个 webhook 事件

- **新路由**位于 `/v1/zk-payments`（`payments:read` / `payments:write`）和无 key 的 `/v1/zk-checkout`（`@Public()`）下：基于 Cosmos Pay 保密代币的保密支付，目前仅限测试网。它们的作用见 [隐私支付](#隐私支付stellar-上的保密金额)。现有响应均未改变。
- **迁移 `20261025180000_zk_payments`** 创建 `zk_payment` 表和 `ZkPaymentStatus` 枚举，并向 `WebhookEventType` 追加 `ZK_PAYMENT_SUCCEEDED`；不改写任何数据。在新版本承接流量之前运行 `migrate deploy`。
- **新 webhook 事件 `ZK_PAYMENT_SUCCEEDED`**，与其他结算事件一样持久。订阅了全部事件的端点会收到它；带有显式事件列表的端点，在把该事件加入列表之前不会收到。
- **新变量**，均为可选：`ZK_PAYMENTS_TESTNET_*` 这组变量为 `dev` key 开启该功能（`npm run zk:deploy-testnet` 会写入它），启动时会拒绝只配置了一半的变量组。`ZK_PAYMENTS_MAINNET_*` 已存在，保持未设置。
- **新依赖** `stellar-confidential-token-sdk`，固定在其 GitHub 仓库的某个 commit 上（它不在 npm 上）；`npm ci` 通过其 `prepare` 脚本构建它的 `dist/`。服务器延迟加载它，在第一个隐私支付请求时才加载。
- **部署步骤：** 把 `/v1/zk-checkout/*` 加入 APISIX 的无 key 路由，为 `GET` 和 `POST` 配置 CORS，并暴露 `Retry-After` 和 `ratelimit-*`，与 `/v1/payment-links/*` 相同。

### 客户：任意链上的账户，以及按 key 所在网络统计

- **`POST /v1/customers` 和 `PATCH /v1/customers/{id}` 中的 `account` 现在也接受 Solana 或 Monad 地址**，与 Stellar 账户并列，按地址形态区分。Monad 地址以 EIP-55 校验和形式存储，与支付意图记录 Monad 付款方的方式一致。Stellar 账户现在必须通过 StrKey 校验和：仅仅看起来像账户、旧规则会放行的 `G...` 字符串，现在以 `400` 拒绝。无迁移：已存储的账户不变。
- **`GET /v1/customers` 中的 `payments`、`succeeded` 和 `total` 只统计该 key 所指向的网络**（`prod` → `public`，`dev` → `testnet`），并在任意链上匹配付款方。此前它们把两个网络相加，因此 sandbox key 的列表会显示主网付款；对在两个网络上都收款的 consumer，这些数字可能下降。

### 仪表盘序列：支付旁边的 swap、流动性与 webhook

- **新路由 `GET /v1/summary/series`**（`payments:read`；`period` 为 `day`、`week`、`month` 或 `year`）：仪表盘概览所绘制的数据，按 UTC 分桶，覆盖 30 天、12 周、12 个月或 5 年（每周从周一开始，没有活动的桶为零），并附带该窗口的合计以及紧邻其前一个窗口的合计，用于计算增长。支付带有已结算金额和不同付款方数量；各类 swap 按桶计数并按类型拆分（`dex` 表示 Stellar DEX，`chain` 表示 Jupiter 和 Kuru Flow，`crossChain` 表示 NEAR Intents，`usdt0` 表示经由 LayerZero 从 Stellar 发送的 USDT0）；流动性操作（`liquidity.buckets`：`count`、`succeeded`、`failed`）和 webhook 投递（`webhooks.buckets`：`deliveries`、`failed`）同样按桶计数，使用相同的桶，此外还有各自的窗口合计。它只在 Postgres 中聚合：无迁移、无新变量，现有响应均未改变。
- **每个数字的范围与该 key 自身的数据一致。** 支付、swap 和流动性操作是该 consumer 在其 key 所指向网络上的数据（`prod` → `public`，`dev` → `testnet`），因此 sandbox key 不会计入任何 Solana、Monad 或跨链 swap，也不会计入任何 USDT0 转账：它们只在主网运行。webhook 投递是该 consumer 所有 endpoint 上的投递，因为 endpoint 不属于任何网络。`GET /v1/swaps`、`GET /v1/cross-chain-swaps` 和 `GET /v1/liquidity-pools/operations` 不按网络过滤，因此它们的合计可能大于序列中的合计。
- **成功、失败和进行中由每个模型的一张表定义**，位于 `src/analytics/analytics.constants.ts`：失败或过期的 swap 或操作计为失败，被退款的跨链 swap 也是如此；已送达的 USDT0 转账计为成功；所有尚未终结的都算进行中。`SwapStatus`、`CrossChainSwapStatus` 或 `Usdt0TransferStatus` 的新值在那里完成映射之前无法通过编译。

### 跨链 swap：NEAR Intents 的每个网络，以及可为空的 `depositUri`

- **`originChain` 和 `destinationChain` 接受 35 个网络 id**：`stellar`、`solana` 和 `monad` 与之前相同，其余使用 1Click 的代码（`eth`、`base`、`arb`、`op`、`bsc`、`pol`、`avax`、`gnosis`、`bera`、`scroll`、`xlayer`、`abs`、`plasma`、`hood`、`hypercore`、`btc`、`ltc`、`doge`、`bch`、`dash`、`zec`、`xrp`、`tron`、`ton`、`near`、`sui`、`aptos`、`movement`、`starknet`、`cardano`、`aleo`、`fogo`）。现有请求和已存储的行不变；`recipient` 和 `refundTo` 按所指定的网络校验，每个跨链响应中的链枚举随之扩大。
- **`depositUri` 可能为 `null`**：在没有钱包链接标准的网络上，跨链 swap 响应和 `CROSS_CHAIN_SWAP_*` webhook 中都是如此；此时 `qr` 编码 `depositAddress`。无条件打开 `depositUri` 的客户端必须处理 `null`。
- **同一网络内的交易对现在在其他所有网络上都会报价**（`eth` → `eth`）。Stellar、Solana 和 Monad 仍返回 `400` 并指向 `/v1/swaps`。
- **`GET /v1/cross-chain-swaps/assets` 列出所有网络的代币**，每个都有两个新字段：`chainName` 和 `priceUsd`（仅供参考，最多是几分钟前的数据，从不用于定价）。拒绝未知响应字段的客户端需要根据契约重新生成。
- **迁移 `20261025120000_cross_chain_deposit_uri_nullable`** 去掉 `cross_chain_swap.depositUri` 的 `NOT NULL`；不改写任何数据。在新版本承接流量之前运行 `migrate deploy`：它会在该列写入 `null`。

### 支付意图：每个意图一个收银页设计

- **新的可选字段 `checkoutTheme`**（`classic`、`split`、`ticket` 或 `card`），出现在 `POST /v1/payment-intents/tx`、`POST /v1/payment-intents/pay` 和 `PATCH /v1/payment-intents/{id}` 中，也出现在每个支付意图响应和 `GET /v1/payment-links/{id}` 中。这是新增字段：不带它的请求行为与以前相同，所有现有意图都返回 `classic`。拒绝未知响应字段的客户端需要根据契约重新生成。
- **迁移 `20261024120000_payment_intent_checkout_theme`** 新增一个可为空的列 `payment_intent.checkoutTheme`；不改写任何数据。在新版本承接流量之前运行 `migrate deploy`：每次读取支付意图都会选取该列。

### 支付链接：供托管收银页使用的公开读取

- **新路由 `GET /v1/payment-links/{id}`**（`@Public()`）：付款方可见的单个支付意图，供位于 `https://payments.cosmospay.lat/<id>` 的收银页使用。它返回什么以及原因，见 API 一节。无迁移、无新变量，现有响应均未改变。
- **部署步骤：** 把 `/v1/payment-links/*` 加入 APISIX 的无 key 路由（不带 `key-auth`），并在该路由的 CORS 插件中为 `GET` 允许 `https://payments.cosmospay.lat`，同时暴露 `Retry-After` 和 `ratelimit-*`。没有该路由，页面会收到 `401`；没有 CORS，浏览器会丢弃每个响应。

### `X-Cosmos-Internal` 必须携带网关密钥的 MAC

- **单独的 `X-Cosmos-Internal: 1` 会被拒绝。** `/v1/admin` 对它返回 `403 admin_console_only`，调用方也不再在任何地方被视为内部调用：它受按消费者计算的速率限制约束，其请求日志记录也不再被标记。该请求头现在携带 `v1.<unix seconds>.<hex>`——以 `APISIX_GATEWAY_SECRET` 为键的 HMAC-SHA256，在服务器时钟前后五分钟内有效（`src/admin/console-marker.ts`）。
- **直接调用 `/v1/admin` 的运维脚本必须在每次调用时生成该标记。** 下文 `ADMIN_API_CREDENTIALS` 条目末尾的 `openssl` + `curl` 片段就是这样做的。
- **本服务与开发者平台一起部署。** 标记现在由控制台生成。旧控制台调用本服务时，每个管理调用都会得到 `403`；新控制台调用旧服务仍然可用，因为旧服务接受除 `0`、`false`、`no` 和 `off` 之外的任何值。如果两者无法同时上线，请先部署开发者平台。
- **没有新的环境变量。** MAC 以 `APISIX_GATEWAY_SECRET` 为键，本服务和控制台已经共享该密钥。

### 收款人字段与管理列表查询更严格

- **`POST /v1/kyc/receivers` 与 `PUT /v1/kyc/receivers/{id}` 以 `400` 拒绝格式错误的身份字段。** `country` 与 `id_doc_country`（顶层及 `owners[]` 中）必须是大写的 ISO 3166-1 alpha-2 代码（`US`，而非 `us` 或 `USA`）；`date_of_birth`（顶层及 `owners[]` 中）与 `formation_date` 必须是带时区偏移的 ISO 8601 日期时间（`1985-04-12T00:00:00.000Z`，而非 `1985-04-12`）；`owners[].ownership_percentage` 必须是 0 到 100 之间的数字；`website` 必须是不含凭据的绝对 `http`/`https` URL。此前这些值按原样保存，直到审核之后启用收款人时才在 BlindPay 处失败。
- **`/v1/admin` 列表查询会被校验。** 该列表未知的 `status`、超出 1–200 的 `take`、负数 `skip` 或路由不接受的参数现在返回 `400`；此前无效的 `status` 会到达数据库并以 `500` 返回。默认值不变（`take=50`、`skip=0`）。
- **管理端对收款人、payin 与 payout 的读取返回显式字段列表。** 字段与此前返回的相同；之后加入这些表的列在被列出之前不会返回。

### BlindPay：在调用服务商之前写入行，每笔付款只完成一次

- **迁移 `20261006120000_blindpay_pending_rows`** 将 `payin.blindpayId` 和 `payout.blindpayId` 改为可为空，为两者添加 `executionKey`（唯一）和 `lastCheckedAt`，并为 `blindpay_webhook_event` 添加 `environment`、`blindpayId`、`appliedAt` 和 `lastAttemptAt`。现有的投递行会被标记为已应用。
- **任何响应的结构都不变。** 仍在等待服务商 id 的行（`pending_provider`、`provider_unconfirmed`）不会由租户路由返回；管理列表 `/v1/admin/payins` 和 `/v1/admin/payouts` 会显示它们，`blindpayId` 为 `null`。
- **`PAYIN_COMPLETED` 和 `PAYOUT_COMPLETED` 会去重**，与其他终态事件一样：使用新 `svix-id` 的第二次完成不再产生带有新 `evt_` 的第二个事件。其他 BlindPay 事件只有在行确实发生变化时才会重新发送。
- **BlindPay 对账器随结算观察器运行**（`OBSERVER_ENABLED`）；关闭观察器也会关闭它。

### Payment intents：一笔交易只结算一个 intent，跨所有 tenant

- **迁移 `20261006130000_payment_settlement`** 新增 `payment_settlement` 表，并从每个 SUCCEEDED intent 回填。若同一哈希已结算多个 intent，则最早的那个保留占用；迁移文件中附有列出其余 intent 以供核查的查询。
- **已经结算过某个 payment intent（无论属于哪个 consumer）的交易，不再结算其他 intent。** `POST /v1/payment-intents/{id}/validate` 以及带 `status: SUCCEEDED` 的 `PATCH /v1/payment-intents/{id}` 返回 `409 transaction_already_settled`，intent 保持原状。目标地址不绑定 consumer，memo 由调用方自选，因此另一个 tenant（或共享公钥下的任何调用方）可以逐项复制一个 intent，并被其付款人的交易结算。observer 将这种匹配视为未付款：intent 保持 PENDING，并以未付款状态过期。
- **付款归属于它所支付的最早的 intent。** 当交易同时支付了另一个 consumer 的更早的 intent 时，当前 intent 同样得到 `409 transaction_already_settled`；因此在原始 intent 之后创建的副本即使先执行结算也会失败，原始 intent 会在下一轮结算。在原始 intent 之前创建的副本则会胜出，但仅限于其仍处于开放状态时：EXPIRED 的 intent 不优先于任何 intent，因此副本一旦过期，原始 intent 即可结算。创建这种副本需要预先知道原始 intent 的 memo，因此请让本服务生成 memo（省略 `memo`），而不是发送订单号等可预测的 memo。这条规则的另一面：在原始 intent 过期之后到达的付款，可能归属于一个尚未过期的较新副本。在 Monad 上，这也涵盖支付到另一个 intent 的存款地址的副本，即使该付款已由 relayer 的转发以另一个哈希结算。只有链上确认已被支付的竞争 intent 才会拒绝一次结算，竞争 intent 的数量本身永远不会；并且竞争 intent 必须描述同一笔付款（在 Stellar 上为 memo、目标地址、资产和金额）。**没有 relayer 的 Monad 是例外：**直接付款不携带任何属于该 intent 自身的信息——目标地址、代币和金额都是公开的——因此同一地址、同一金额的两个直接模式 intent 无法区分，也不按创建时间排序；先结算者获得该付款。请在 Monad 上使用 relayer 的存款地址，在 Stellar 上使用由本服务生成的 memo。
- **`DELETE /v1/payment-intents/{id}` 返回 `409 operation_in_flight`**：当 intent 的状态在读取与删除之间发生变化时（通常是刚刚被支付）。此前它仍会被删除。

### 钱包登录：已恢复钱包的签名者跟随 `STELLAR_NETWORK`

- **`WALLET_AUTH_SIGNERS_HORIZON_URL` 现在默认使用 `STELLAR_NETWORK` 对应的 Horizon**（`STELLAR_HORIZON_URL_PUBLIC` / `STELLAR_HORIZON_URL_TESTNET`，否则使用 SDF 的），而不再总是公共网络的。当通过 SEP-30 恢复的钱包用替换其主密钥的那把密钥签署 `POST /v1/wallet/auth/finish` 时会读取它。在 testnet 部署上，查询原本发往主网，找不到账户，于是每个已恢复钱包的登录都返回 `400 wallet_signature_invalid`。
- **`WALLET_RECOVERY_SPONSOR_NETWORK_PASSPHRASE` 和 `WALLET_RECOVERY_SPONSOR_HORIZON_URL` 也随之变化**，让 sponsor 在同一个账本上读取账户。
- **部署步骤：** `STELLAR_NETWORK` 本身默认是 `testnet`。服务主网钱包却未设置它的部署（API key 按请求选择网络），现在必须显式设置 `STELLAR_NETWORK=public` 或这三个变量。否则已恢复的主网钱包将无法登录，已配置的 sponsor 会构建 testnet 交易。
- **始终只读取一个账本。** 同时检查两个账本会让在另一个网络上添加到同一地址的密钥为本网络签名。

### 钱包备份：由两台恢复服务器持有的邮箱恢复之门

- **迁移 `20261004120000_recovery_backup_shares`** 新增 `recovery_backup_share` 表。只有恢复服务器
  （`RECOVERY_ROLE`）会写入它；请在两台上都执行迁移。
- **恢复服务器上的新路由：** `PUT`、`GET` 和 `DELETE /v1/sep30/shares/{address}`，与其余 SEP-30 路由
  一样是 `@Public()`，并通过同一条无密钥路由提供。钱包把一个随机密钥拆成两半，用账户的 SEP-10 令牌
  分别交给每台服务器一半，并以完整密钥把备份的数据密钥封装为一个 `recovery` 门。向两台服务器都证明
  邮箱（Authentik 的 ID 令牌，或每台服务器各自发送的邮件验证码）即可取回两半：备份被打开，用户设置
  新密码。种子——以及每条链上的地址——都得以保留，这与只恢复 Stellar 账户的 SEP-30 不同。
- **由此增加的信任：** 单独一台服务器只持有随机噪声。两台服务器联合，或控制该邮箱且让两台服务器都
  接受它的人，可以打开带有此门的备份。请将两台服务器部署在彼此独立的基础设施上，并使用不同的
  `MAIL_*` 发件方，这正是 SEP-30 已有的要求。
- **`GET /v1/sep30/shares`（不带地址）列出以已验证邮箱登记的每一半密钥**，与
  `GET /v1/sep30/accounts` 一样按 `after` 分页。用同一邮箱备份了多个钱包的人会同时忘记所有钱包的密码；
  现在每台服务器一次证明即可取回全部备份，而不只是最新的一个。仅接受身份令牌：账户的 SEP-10 令牌会得到
  `403`，因为它已经可以按地址取回自己那一半。
- **`isBackupBox` 接受 `v: 4` 盒子中的一个 `recovery` 槽位**，且旁边至少要有一个密码或 passkey
  槽位。唯一一道门是 `recovery` 的盒子会被拒绝。
- **恢复服务器发送的邮件验证码** 现在也会发往在该服务器上仅持有一半备份密钥的邮箱。

### Solana 与 Monad 上的 swap：`/v1/swaps` 支持 `chain`，并新增一张表

- **迁移 `20261003120000_chain_swaps`** 新增 `chain_swap` 表。已有内容均不变：不带
  `chain` 的 `/v1/swaps` 响应与以前逐字节相同。
- **`/v1/swaps` 接受 `chain`**（`stellar` | `solana` | `monad`），在 quote 和 create 的
  请求体中，以及列表的查询参数中。对 Solana 和 Monad，create、单条读取和 submit 返回
  `ChainSwapEntity`（契约中为 `oneOf`）。
- **`POST /v1/swaps/{id}/submit`：**发送 `signedTransaction` 时不再必须提供 `signedXdr`。
  Stellar swap 仍然需要它，错误消息不变。
- **`/v1/cross-chain-swaps` 现在拒绝所有同链交易对**——以前它通过 NEAR Intents 为
  Solana → Solana 和 Monad → Monad 报价——并指向 `/v1/swaps`。
- **Solana 或 Monad 节点拒绝广播时返回 `400 transaction_rejected`**，不再是
  `502 provider_error`。这也包括 Monad 充值转发器的 relayer，它会像以前一样记录并重试。
- **启用前：**设置 `SOLANA_SWAP_FEE_WALLET` 并为每个预期的输出 mint 创建其代币账户，设置
  `MONAD_SWAP_FEE_WALLET`，并为生产流量申请 `KURU_API_KEY`。

### 跨链 swap：一个新模块、一张新表和六个 webhook 事件

- **迁移 `20261002120000_cross_chain_swaps`** 新增 `cross_chain_swap` 表，并向
  `WebhookEventType` 追加六个值：`CROSS_CHAIN_SWAP_CREATED`、`_UPDATED`、`_SUCCEEDED`、
  `_REFUNDED`、`_FAILED`、`_EXPIRED`。不改写任何已有数据。
- **`/v1/cross-chain-swaps` 下的新路由**，复用 `swaps:read` / `swaps:write` scope；共享公共
  key 可以访问 assets、quote、create 和 deposit，但永远无法访问两个读取路由。
- **启用前：** 设置 `NEAR_INTENTS_FEE_RECIPIENT`（一个 NEAR 账户），否则所有带佣金的套餐都会
  返回 `503 misconfigured`；并设置 `NEAR_INTENTS_API_KEY`，否则 1Click 会加收自己的费用并拿走
  一半佣金。
- **`provider_error` 现在也可能是 `400`**：NEAR Intents 拒绝报价（"amount is too low for
  bridge"）是调用方可以改正的问题，因此它以带有 1Click 原因的 `400 provider_error` 返回，与
  BlindPay 的 4xx 一样。
### 钱包备份：Argon2id 与静态加密

- **部署前设置 `WALLET_BACKUP_ENCRYPTION_KEY`**（`openssl rand -base64 32`）；缺少它时，只要配置了登录入口就会拒绝启动。每个存储的备份都会用它再次加密（AES-256-GCM，绑定到其 `chain:address`），因此数据库的转储、副本或备份都不是任何人备份的副本。然后运行一次 **`npm run backups:reencrypt`**：它会加密之前写入的记录。轮换：把旧密钥移到 `WALLET_BACKUP_ENCRYPTION_PREVIOUS_KEYS`，设置新密钥，运行脚本，再移除旧密钥。
- **接受 `v: 4` 备份**：沿用 v3 的槽位结构，密码入口使用 Argon2id（`kdf: "argon2id"`，`m` ≥ 19 MiB，`t` ≥ 2）。钱包把每个新备份封装为 v4（64 MiB，2 轮），并在恢复仅含密码入口的 v2/v3 备份时将其重新封装为 v4。v2 与 v3 仍被接受和提供。
- **钱包要求 12 个字符且不常见的密码**；现有密码在被修改之前仍然可用。
- **数据库本身**仍需要存储层加密（磁盘 / 卷）、加密的备份以及仅限本服务的访问：静态密钥保护的是备份列，而不是其余记录。

### 钱包备份：每个钱包一份，登录时全部恢复

- **迁移 `20261001120000_wallet_backups_per_wallet`** 把“每个账户一份备份”的规则改为账户内每个 `(chain, address)` 一份。现有记录保持不变。
- **`POST /v1/wallet/auth/oauth/claim` 和 `email/verify` 返回 `backups`**，即账户保存的全部备份，按从新到旧排列。`backup` 仍为其中最新的一份，已弃用。
- **携带其他钱包 `backup` 的 `POST /v1/wallet/auth/finish` 会新增该备份**；不再返回 `backup_conflict`。同一钱包的备份会替换其自身。`replaceBackup` 仍被接受但会被忽略。每个账户最多 20 个钱包；第 21 个返回 `400 wallet_backup_limit`。

### 开发者平台退出请求路径

- **已移除的变量：** `WALLET_AUTH_CONSOLE_URL`、`WALLET_AUTH_CONSOLE_SECRET`、`RECOVERY_EMAIL_DELIVERY_URL`、`RECOVERY_EMAIL_DELIVERY_SECRET`。它们会被忽略。
- **邮件入口现在需要** `MAIL_FROM` + `MAIL_RESEND_API_KEY` / `MAIL_SMTP_*`（在 Resend 上验证过的发件人）**以及** `APISIX_ADMIN_URL` + `APISIX_ADMIN_KEY`。两者缺一，`GET /v1/wallet/auth/providers` 就报告 `email: false`；通过身份提供方登录仍能完成回调，但在设置 admin 这一对之前，`POST /v1/wallet/auth/finish` 返回 `503 misconfigured`。每一对变量必须同时设置，否则拒绝启动。
- **原先通过邮件发送验证码的恢复服务器**需设置 `RECOVERY_EMAIL_CODES=true` 和自己的 `MAIL_*`。恢复服务器上设置 `APISIX_ADMIN_KEY` 会导致拒绝启动。
- **新路由 `GET /v1/public-key`**（`@Public()`），由 `PUBLIC_API_KEY_DEV` / `PUBLIC_API_KEY_PROD` 提供：复制平台为公共 key 签发的值。把该路径加入 APISIX 的无 key 路由（不带 `key-auth`），否则钱包会收到 `401`。
- **钱包 key 现在位于 `cosmos_wallet_<accountId>` 之下**；由平台开通的账户见上面的章节。响应结构不变。
- **不带 `backup` 的 `POST /v1/wallet/auth/finish`** 会把签名的钱包连接到该账户并返回其 key：当账户备份的是另一个钱包时，不再返回 `backup_conflict`，也不再移动账户的 `address`。带 `backup` 时没有变化。从助记词导入的钱包现在就是这样连接 Cosmos Pay 的。
- **`POST /v1/aliases/{name}/recovery` 现在对持有 `payments:write` 的 key 开放，包括共享公共 key**，且只返回 `{ accepted: true }`：本服务自己通过邮件发送 token，因此响应中不再有 `token`、`email` 和 `expiresAt`，平台控制台也不再参与（该路由不再返回 `403 admin_console_only`）。需要 `MAIL_*`；没有时该路由返回 `503 misconfigured`。
- **无需迁移。**

### Solana 与 Monad；BlindPay 与 DeFindex 成为原生插件

- **迁移 `20260930120000_multichain`** 为 `payment_intent`、`alias_address`、
  `alias_challenge`、`wallet_account` 和 `wallet_backup` 增加 `chain`（默认 `stellar`），
  为 `payment_intent` 增加 `assetDecimals`、`chainReference` 和 `chainCursor`，并把别名地址
  的唯一索引扩展为 `(aliasId, chain, network, address)`。所有现有行仍为 Stellar，不会改写
  任何数据。
- **BlindPay（KYC、入金、出金）和 DeFindex 仅在 `PLUGINS_ENABLED` 包含 `blindpay` /
  `defindex` 时提供。** 已设置其密钥但未添加 slug 的部署会失去 `/v1/kyc`、`/v1/onramp`、
  `/v1/offramp`、`/v1/blindpay/webhooks`、`/v1/defindex` 以及 `/v1/admin` 下的 BlindPay
  路由（404），启动时会记录一条点名该 slug 的警告。部署前请设置例如
  `PLUGINS_ENABLED=blindpay,defindex`。除此之外，路由、scope、数据表和响应均不变。
- **BlindPay 的变量在插件启动时校验**，不再由环境校验负责：只配置了一半的实例仍会阻止启动，
  但仅在开启 `blindpay` 的部署上。
- **`GET /v1/admin/summary` 仅在开启 `blindpay` 时包含 `fiat`**，`GET /v1/admin/consumers`
  也仅在此时统计 `blindpayReceivers`、`payins` 和 `payouts`。概览中的 `volume` 会把 Solana 或
  Monad 行标记为 `<chain>:<asset>`。
- **新增响应字段**（仅新增）：支付意图上的 `chain` 和 `chainReference`；别名地址、解析结果和
  by-address 行上的 `chain`；钱包备份上与 `stellarAddress` 并列的 `chain` 和 `address`；
  仪表盘 `volume`、`recent` 和余额行上的 `chain`，这些行现在按链分组——SOL 和 MON 不再并入
  XLM。
- **`txHash` 在 `validate` 和 `PATCH` 上接受各链的格式**，并按意图所在链校验（否则
  `400 validation_failed`）。只有 hex 会转为小写；Solana 签名按原样保存。
- **不带 `?chain=` 的别名解析只返回 Stellar 地址。**
- **新增变量**，均为可选（默认使用公共 RPC）：`SOLANA_RPC_URL_MAINNET`、
  `SOLANA_RPC_URL_DEVNET`、`SOLANA_RPC_TIMEOUT_MS`、`MONAD_RPC_URL_MAINNET`、
  `MONAD_RPC_URL_TESTNET`、`MONAD_RPC_TIMEOUT_MS`、`MONAD_LOG_BLOCK_RANGE`。观察器现在也会
  为这些链上的待处理意图轮询 Solana 和 Monad。
- **开发者平台的 `/wallet/console/provision`** 现在会收到 `chain` 和 `address`，Solana 或
  Monad 登录时 `stellarAddress: null`；在钱包提供这些链之前，它必须能接受这种情况。
- **Monad 充值地址**仅在配置 `MONAD_RELAYER_PRIVATE_KEY` 时启用；迁移还会创建
  `evm_deposit_address`，意图新增 `networkFee`。未配置密钥时，Monad 意图行为不变
  （直接付款给商户）。
- **APISIX 无需改动。**

### 插件：一个新模块、两张新表和两个新 scope

`/v1/plugins` 是新增的；现有路由和响应均未改变。部署时：

- **迁移 `20260929120000_plugins`** 创建 `plugin_installation` 和 `plugin_record`。core
  表没有变化。
- **scope `plugins:read` 和 `plugins:write` 是新增的。** 现有 key 没有它们，会收到
  `insufficient_scope`；请在开发者平台上授予。
- **在 `PLUGINS_ENABLED` 列出插件之前，什么都不会运行**，而且只对安装了该插件的 tenant
  运行。`plugins/example` 已预装且处于禁用状态。
- **`typescript` 现在是运行时依赖**：插件的 `index.ts` 在启动时转译。不要从生产环境安装中
  移除它。
- **启用带 secret 设置的插件前先设置 `PLUGINS_SECRET`**——否则启动会拒绝。
  `PLUGINS_TRUSTED_KEYS` 在支持团队之外添加签名者。
- **随构建产物一起部署 `plugins/` 目录。** 它在启动时从工作目录读取，与 `dist/` 并列；
  只复制 `dist/` 和 `node_modules/` 的部署不会提供任何插件，而已启用的插件会使启动失败。
- **启用插件时 Node 必须以 `--no-node-snapshot` 运行**——沙箱（`isolated-vm`，一个
  原生模块）需要它，否则启动会拒绝。所有 npm 脚本都会传入它（`start`、`start:prod`、
  `test`……）；以其他方式启动的进程需要在命令或 `NODE_OPTIONS` 中加上它。
- **APISIX 无需改动：** 通配路由已经会转发 `/v1/plugins`。
- **新错误码：** `plugin_not_installed`、`plugin_consent_mismatch`、
  `plugin_rejected`、`plugin_quota_exceeded`、`plugin_failed`。

### 已移除 Pollar

`/v1/pollar` 下的全部内容都已移除——OAuth bridge（`/v1/pollar/oauth/*`）、钱包与 trustline
开通（`/v1/pollar/wallets/*`）以及 `/v1/pollar/users`——同时移除的还有错误码
`pollar_identity_required`、`pollar_identity_mismatch` 和 `elevated_key_required`，以及所有
`POLLAR_*` 变量。这些路由现在返回 `404`。

- **迁移 `20260927120000_remove_pollar`** 会删除 `pollar_oauth_session` 和
  `pollar_user_wallet`。该操作不可撤销：如需保留其历史，请先备份这两张表。
- **删除 `/v1/pollar/*` 的 APISIX 路由**，尤其是关闭了 key-auth 的回调路由，并移除 `POLLAR_*`
  变量——它们会被忽略。
- **key 上可能仍带有 `pollar:*` scope。** 现在已不再检查它们。
- **advisory lock id `881_005` 和 `881_007` 已停用**，永不复用。
- **钱包：** Cosmos Wallet 会在下次启动时从设备上移除所有 Pollar 钱包。资金仍在 Pollar，地址不变。

### 安全审查修复

其中大多数变更对行为规范的调用方没有任何影响；部署前请查看“谁会注意到”一列。

| 变更 | 谁会注意到 | 原因 |
| ------ | ----------- | --- |
| `POST /v1/aliases/:name/recovery` **仅限平台控制台**：API key 会得到 `403 admin_console_only`，且该路由已从发布的契约中移除 | 用 API key 发起过恢复的任何人 | 响应携带恢复 token，而它证明了对所有者邮箱的控制权 |
| 对 `SUSPENDED` 别名完成恢复会返回 `404` | 没有正当用户会注意到 | 冻结之前签发的 token 可以绕过运营方冻结 |
| `@Public()` 路由（BlindPay webhook、健康检查）会忽略 `X-Consumer-Username` | 仪表盘：这些请求现在记录为匿名 | 这些路由不经过 key-auth，因此该请求头来自客户端 |
| `AdminGuard` 和 `ConsoleOnlyGuard` 的拒绝会以 `warn` 级别记录 | 运维人员 | guard 在访问日志之前运行，因此被拒绝的请求此前不会留下任何痕迹 |
| 两个 `POST …/trustlines` 路由共享一个 `429` 预算：每 10 分钟 20 次调用 | 批量添加 trustline 的脚本 | 每个 trustline 都会从运营方的注资钱包中锁定 0.5 XLM |
| `GET /v1/offramp/payouts/:id` 不再返回 `raw`、`consumerId`、`receiverId`、`quoteId`、`bankAccountId` 或 `updatedAt`；创建虚拟账户的响应不再返回 `raw`、`receiverId`、`consumerId` 或 `updatedAt` | 读取这些字段的调用方 | `raw` 是存储下来的 BlindPay 对象，含有银行和受益人数据 |
| `POST /v1/kyc/upload` 在以下情况返回 `400`：文本字段超过 4 个、单个字段超过 1 KiB、出现第二个文件，或文件字节与声明的类型不符 | 发送格式正确的上传请求的调用方不受影响 | 字段此前不受限制，而类型检查信任的是客户端的 `Content-Type` |
| `POST /v1/payment-intents/tx` 和 `/pay`：相同的 memo 搭配任何不同的条款会返回 `409 idempotency_conflict`。完全相同的重试仍会返回已存储的意图（`2` 和 `2.0` 视为相同金额） | 为不同付款复用同一个 memo 的调用方 | 在共享公共 key 下，别人先创建的 memo 会返回他们的意图 |
| `POST /v1/payment-intents/:id/validate` 只有在失败交易确实是该意图自己的支付时才标记为 `FAILED`；其他任何失败交易都返回 `valid: false`，状态保持不变。关闭时间早于意图创建 60 s 以上的交易会被拒绝（"Transaction predates this payment intent"）——在 validate、`PATCH {status: SUCCEEDED}` 以及观察器中均如此 | 没有正当用户会注意到 | 任何一笔失败的交易都能让意图失败，而一笔条款相同的旧支付可能会结算一个新意图 |
| `PATCH /v1/payment-intents/:id` 在已处于终态的意图上修改 `txHash` 会返回 `400 invalid_state_transition`；与该写入竞争的状态变更返回 `409 operation_in_flight` | 没有正当用户会注意到 | 它可能改写一个 `SUCCEEDED` 意图的结算证据 |
| 支付意图观察器每个周期对每个消费者最多对账 10 个意图，且从不扫描已过期的行 | 关注观察器吞吐量的运维人员 | 单个消费者可能拖慢其他所有租户的结算 |
| `POST /v1/swaps`、`/v1/liquidity-pools/deposit` 和 `/withdraw`：复用的 `Idempotency-Key` 搭配不同的请求——不同的 memo 或滑点、另一个网络，或把存入用的 key 复用于取出——会返回 `409 idempotency_conflict`。携带无效资产、滑点或 memo 的重放现在会得到正常的 `400` | 为不同操作复用同一个 key 的客户端 | 在共享公共 key 下，有人可以用一个可猜测的 key 预先创建信封，让它在另一个用户重试时被返回 |
| `POST /v1/liquidity-pools/withdraw` 对于账户尚未使用其序列号的进行中取出操作（未签名或已放弃的信封），不再返回 `409 operation_in_flight` | 曾被阻塞的钱包用户 | 为他人账户构建的信封可能无限期地阻止该持仓的取出 |
| 结算观察器每个周期对每个消费者、每张表最多处理 10 行，且 `GET /v1/liquidity-pools/positions` 通过一次分页列表读取 Horizon，而不是每个池发起一次请求 | 运维人员 | 单个消费者可能拖慢其他所有人的结算，而持有大量池份额会导致无上限的 Horizon 调用 |
| `GET /v1/onramp/payins/:id` 不再返回 `receiverId` 或 `updatedAt`——与 `GET /v1/onramp/payins` 返回的结构一致 | 从单个 payin 读取中使用这两个字段的调用方 | 同一个 payin 可能以两种结构返回 |
| `POST /v1/kyc/upload` 上传超过 10 MiB 的文件时返回 `413`，`code: "payload_too_large"`；此前为 `internal_error` | 依据 `code` 分支处理的集成方 | 这是客户端侧的限制，而不是服务器错误 |
| `POST /v1/liquidity-pools/deposit`、`/withdraw`、`GET /v1/liquidity-pools/operations`、`/operations/:id`、`POST /v1/liquidity-pools/operations/:id/submit` 以及 `LIQUIDITY_*` webhook 现在都带有 `memo`（调用方的 MEMO_ID，或 `null`）。在迁移 `20260915120000_liquidity_pool_operation_memo` 之前创建的操作返回 `null`，即使其信封中带有 memo | 无人受影响，除非客户端会拒绝未知字段 | memo 以前只存储在 XDR 中 |
| `GET /v1/swaps` 和 `GET /v1/liquidity-pools/operations` 的已发布契约不再在列表项上声明 `qr` 或 `commissionMemo`。响应本身没有变化——这两个字段从未在列表中返回；需要时请读取单个条目 | 根据 OpenAPI 规范生成的客户端 | 契约把列表项声明为单条读取的结构 |
| 当 `APISIX_GATEWAY_SECRET` 是一个占位符时——`.env.example` 过去附带的那个值，或任何包含 `replace-with`、`change-me`、`your-secret` 或 `placeholder` 的值——服务拒绝启动，且 `.env.example` 现在把它留空 | 仍在使用从 `.env.example` 复制来的值的部署 | 那个值是公开的，且长度足以通过 32 字符的下限，因此任何能访问到本服务的人都可以冒充任意消费者并访问 `/v1/admin` |
| 当 `BLINDPAY_WEBHOOK_SECRET` 已设置但其 key（`whsec_` 之后的 base64 部分）格式错误或解码后不足 24 字节时，服务拒绝启动；在配置的 key 不可用期间，`POST /v1/blindpay/webhooks` 会拒绝所有投递 | 密钥被截断或拼写错误的部署，其 BlindPay webhook 此前就已经在失败 | Node 会把无效的 base64 静默解码成一个很短甚至为空的 HMAC key，而用空 key 签名的投递任何人都能伪造 |
| `GET /v1/health/readiness` 在检查失败时返回标准的错误响应结构（`error: "Service Unavailable"`）；此前它会把健康报告——包括数据库错误信息——放在 `error` 中 | 从响应体而不是状态码读取报告的探针 | 该路由是 `@Public()`，而 Prisma 的错误信息会带出数据库主机名和用户名 |
| 当 receiver、或拥有 `blockchain_wallet_id` 的 receiver 被停用时，`POST /v1/onramp/receivers/:id/virtual-accounts` 返回 `403 account_disabled` | 没有正当用户会注意到 | 这是熔断开关此前唯一没有覆盖到的法币操作：被停用的账户仍能开出一条新的入金通道 |
| `POST /v1/swaps/:id/submit` 和 `POST /v1/liquidity-pools/operations/:id/submit` 会最先检查信封：无法解析、不是该行自己的信封，或不携带任何签名的请求体，无论该行处于什么状态都返回 `400 validation_failed`。任意的 `signedXdr` 不会再返回一行 `SUCCEEDED`，而 `EXPIRED` 行面对不匹配的请求体会返回 `validation_failed`，而不是 `invalid_state_transition` | 提交未签名的 `xdr` 并依赖 `tx_bad_auth` 拒绝的客户端 | 签名不会改变交易的哈希，因此未签名的信封可能被循环转发并遭拒绝，而在共享公共 key 下，仅凭一个行 id 就能读到一笔已结算的记录 |
| 两个提交路由都会拒绝一个已超出时间边界的信封（`400 invalid_state_transition`，不会广播；如果它已经上链，观察器仍会将其结算），以及一行已经重新提交过 3 次的 `FAILED` 记录（`400 invalid_state_transition`：请构建一笔新的）。在 `503 provider_unavailable` 之后的重试不计入次数 | 在循环中重试提交的客户端：遇到 `invalid_state_transition` 就应停止 | 每一次被拒绝的重新提交都是一次 Horizon 提交和一个新的终态 webhook 事件，且此前没有任何上限 |
| 被拒绝的提交在记录之前会先与账本核对。已经上链且成功的交易（钱包自行广播了它，重新提交返回 `tx_bad_seq`）会返回 `SUCCEEDED` 并触发 `*_SUCCEEDED`；账本暂时还无法给出结果的交易会返回 `submitted: false` 和 `status: "SUBMITTED"`，并保持进行中，交由观察器处理。观察器还会重新检查最近 24 小时内创建的 `FAILED` 记录，并将其交易已结算的记录提升为成功，在先前的 `*_FAILED` 之后触发 `*_SUCCEEDED` | 将 `submitted: false` 视为最终结果的客户端：请检查 `status`，并把同一资源在 `*_FAILED` 之后收到的 `*_SUCCEEDED` 视为更正 | 一笔已结算的兑换或存入可能被永久记录为 `FAILED`，既没有成功 webhook，存入也没有成本基础 |
| 两个提交路由都允许每个消费者和客户端地址每分钟调用 20 次，各自使用独立的额度（`429 rate_limited`） | 位于同一 NAT 之后、共用公共 key 的钱包 | 这两个路由都接受共享公共 key，且每次调用都可能向 Horizon 广播 |
| `GET /v1/webhooks`、`GET /v1/webhooks/:id` 和 `PATCH /v1/webhooks/:id` 只返回已发布的端点字段；`POST /v1/webhooks` 和 `POST /v1/webhooks/:id/rotate-secret` 在此基础上额外返回 `secret`。`consumerId`、`previousSecret` 和 `previousSecretExpiresAt` 从这五个路由的响应中全部移除 | 读取这些字段的调用方 | `previousSecret` 是一个集成方可能仍在接受的签名密钥，而只持有 `webhooks:read` 的 key 就能读到它 |
| 一个与该别名任何一次有效恢复都不匹配的 token，不再计入该次恢复的尝试次数。一个有效的 token 在每次提交时都会消耗一次用量，包括之后 challenge 或签名验证失败的那次；第五次之后返回 `400 alias_recovery_invalid` | 没有正当用户会注意到 | 别名名称是公开的，因此任何一个 key 发送的五个垃圾 token 就能耗尽控制台发起的每一次恢复 |
| `POST /v1/aliases/:name/recovery/complete`（每 10 分钟 10 次）、`POST /v1/aliases/challenges`（30 次）、`POST /v1/webhooks/:id/ping`（20 次）和 `POST /v1/webhooks/:id/deliveries/:deliveryId/redeliver`（30 次）在超出预算时返回 `429 rate_limited`，按消费者和客户端地址计算 | 在循环中调用这些路由的脚本 | 每次调用都会存储一行记录、尝试一个恢复 token，或向调用方选择的 URL 发送请求 |
| `PATCH /v1/payment-intents/:id` 要求 `txHash` 必须是 64 字符的十六进制 Stellar 交易哈希（其他任何值都返回 `400`），并以小写形式存储；`POST /v1/payment-intents/:id/validate` 会将自己收到的哈希转为小写。哈希唯一性现在只在一个消费者自己的意图范围内校验，而不是跨所有租户；与你自己另一个意图上的哈希冲突会返回 `409 idempotency_conflict`（此前是 `500`） | 发送占位符或被截断哈希的调用方 | 此前任何租户都能把别的租户的交易哈希占用到自己的意图上；那个租户的结算随后命中全局索引、得到 `500`，而那笔已支付的意图则在没有触发 `PAYMENT_INTENT_SUCCEEDED` 的情况下过期 |
| 当一笔 `EXPIRED` 意图的支付在链上得到验证时，它会转为 `SUCCEEDED`：既可能是观察器验证的——它现在会在使意图过期之前先查链，也可能是 `POST /v1/payment-intents/:id/validate` 或 `PATCH {status: SUCCEEDED}` 验证的，这两者现在返回 `200`，而不是 `400 invalid_state_transition`。`PAYMENT_INTENT_SUCCEEDED` 可能紧跟在 `EXPIRED` 这次更新触发的事件之后到来 | 把 `EXPIRED` 当作最终状态的 webhook 消费方 | 过期检查此前从不查链，而验证器只读取发往目标地址的最新 50 笔支付，因此一笔延迟到达或排在靠后位置的支付会让一个已支付的意图永久停留在 `EXPIRED` |
| swap、流动性池操作、支付意图和客户的响应现在只返回其文档化字段，另外 swap 和支付意图上的 `expiresAt` 现已写入文档。`consumerId` 以及结算记账字段（`settlementEpoch`、`lastCheckedAt`、`notFoundStreak`、`sharesReceived`、`settledAmountA`/`B`、`horizonCursor`）不再发送 | 读取这些字段的调用方 | 它们是内部字段，而且其中好几个路由可以用共享公共 key 访问 |
| 对已存在于 BlindPay 的 receiver 调用 `PATCH /v1/kyc/receivers/:id` 时，除 `external_id` 和 `image_url` 外的任何字段都会返回 `403 kyc_review_required`，除非该 key 是提升权限的 key（`X-Consumer-Role: admin`） | 用租户 key 修正已上线 receiver 身份信息的集成方：请交由审核者处理 | 该 `PUT` 会把从未审核过的身份数据直接发给受监管的服务商，而启用之前的同样修改会重新进入审核 |
| BlindPay 路由使用调用方 key 所属环境的实例：`prod` key 使用无后缀的 `BLINDPAY_*` 实例，`dev` key 使用 `BLINDPAY_*_DEV` 实例；未配置开发实例时，`dev` key 会得到 `503 misconfigured`。receiver、钱包、银行账户、虚拟账户、报价、payin 和 payout 只在该实例上读取和执行 | 使用 `dev` key 调用 BlindPay 的任何人 | 此前 `dev` key 操作的是生产实例：它可以列出和删除真实的 KYC 身份，并创建真实的 payout |
| testnet 登录不再为其用户开通主网钱包：testnet 兑换的 `network_wallets` 只列出 testnet 钱包。主网登录仍会开通 testnet | 读取 testnet 登录的主网条目的任何人 | 任何人都能创建的 `dev` key 每次登录都会花费运营方的真实 XLM 为主网储备金注资 |
| `POST /v1/kyc/receivers/:id/approve` 接受 `expected_version`（你读到的那个 `dossierVersion`），当 KYC 数据此后发生变化时返回 `409 kyc_state_invalid`。`POST /v1/kyc/receivers/:id/enable` 会拒绝并非被批准的那份材料，receiver 的读取结果也带上了 `dossierVersion` 和 `reviewedVersion` | 开始发送 `expected_version` 的审核方；其他人不受影响——该字段是可选的 | 审核就是有人先读数据、再予以批准，而中间的一次修改只会把状态留在 `pending_review`，于是批准落在了一份没人看过的材料上，`enable` 又把它送到了受监管的服务商 |
| `POST /v1/kyc/upload`、`/v1/kyc/terms-of-service`、onramp 和 offramp 的写入、`POST /v1/payment-intents/tx` 与 `/pay`、`POST /v1/swaps/quote` 与 `/v1/swaps`，以及 `POST /v1/liquidity-pools/deposit` 与 `/withdraw` 现在超出预算都会按消费者和客户端地址返回 `429 rate_limited`。每个由 BlindPay 支撑的路由还会计入每分钟 60 次服务商请求的按消费者上限 | 在这些路由上打循环的脚本；超过上限的批量导入方应当使用自己的 key | 它们此前完全没有限制：每一个要么在服务商那里留下任何错误都退不回的东西，要么消耗本服务所有路由共享的按 IP 的 Horizon 预算。此前只有提交路由受限 |
| 对于账户尚未用掉其序列号的 `PENDING` swap（未签名或已放弃的信封），`POST /v1/swaps` 不再返回 `409 operation_in_flight`。仅在 `STELLAR_SWAP_SINGLE_INFLIGHT=true` 时适用 | 此前被挡住的钱包用户 | 任何调用方都可以填写任意 `source`，因此一笔粉尘 swap 能把别人的账户一个超时窗口接一个超时窗口地冻住——与上面流动性池的修复是一对 |
| 因主机原因被拒绝的 webhook 目标——解析不到、私有地址、链路本地、元数据——统一为一个 `400` 和一条消息；原因留在服务日志里。格式错误的 URL、非 https 协议、内嵌凭证或缺少主机仍会说明问题所在 | 此前从响应里读取原因的集成方 | 注册端点会解析一个本服务能够到达的名称，因此逐条给出原因就等于让人一个 URL 一个 URL 地摸清内网 |
| 当 `redirect_url` 带有片段、反斜杠、空白字符或控制字符时会被拒绝；不含内嵌凭证的 https 此前就已是必需 | 发送普通 URL 的人不受影响 | `https://app.acme.com\@evil.test` 指向哪个主机取决于谁来解析，而这个值还会被 BlindPay 和浏览器再读一次 |
| `POST /v1/wallet/auth/oauth/claim`：提供方未确认邮箱（`email_verified` 不为 `true`）的 Authentik 登录，现在会完成回调并返回 `verify_email`，向该邮箱发送验证码（无论账户是否存在），而不再以 `email_unverified` 失败。此时不会发放 ID token，因此无法发起 SEP-30 恢复，并与 `POST /v1/wallet/auth/email/start` 共享按地址的冷却时间（`400 wallet_login_code_cooldown`）。请先运行迁移 `20260926120000_wallet_auth_unverified_email` | 钱包：新账户也要处理 `verify_email` | 用户会停在一个无路可走的页面；验证码证明了提供方未确认的邮箱地址 |
| `POST /v1/wallet/auth/finish` 和 `POST /v1/wallet/recovery/setup` 从 `X-Wallet-Session: {sessionToken}` 读取会话令牌。`Authorization: Bearer` 仍会读取，但只有直接调用时才能到达服务 | 钱包：在 API key 之外发送 `X-Wallet-Session` | 网关在代理前会移除 `Authorization`（以及 `apikey`），因此经由 APISIX 时令牌从未到达，两个路由都返回 `401 wallet_session_invalid` |
| 通过 Authentik 的钱包登录改为请求 `max_age=300` 而非 `prompt=login`，且 ID token 的 `auth_time` 必须在这 5 分钟内（否则回调以 `profile_invalid` 失败）。将 Google / GitHub 作为 Authentik 源时，把 `default-source-authentication` 设为 *Authentication: No requirement* | 使用 Authentik 社交源的运维人员 | 在 `prompt=login` 下，Authentik 会让没有会话的浏览器登录两次，而通过源的第二次登录会被 "Flow does not apply to current user" 拒绝 |
| `POST /v1/wallet/auth/finish` 和 `PUT /v1/wallet/backup` 现在也接受 `v: 3` 备份盒：种子由一个随机数据密钥加密，该密钥在 `slots` 中按每扇门各封装一次（`kind: "password"` 或 `kind: "passkey"`，最多 8 个）。每个密码门都与 `v: 2` 盒遵守同样的 PBKDF2 下限；passkey 门没有成本，因为其密钥是认证器的 WebAuthn PRF 输出。`v: 2` 盒保持不变 | 钱包：仅含 passkey 的备份是有效的，写入这种备份的钱包需要此服务器 | 让用户用 passkey 而不是输入原密码来恢复，且本服务从不持有能打开备份盒的密钥 |
| `POST /v1/wallet/auth/oauth/authorize` 接受可选的 `returnTo`。当它列在 `WALLET_AUTH_RETURN_URLS` 中时，`GET /v1/wallet/auth/oauth/callback/{provider}` 不再渲染页面，而是以 `302` 重定向到它，附带 `?state=…`（失败时另加 `&error=<reason>`）；未列出的返回 `400 wallet_return_url_not_allowed`。只传递 `state`——握手仍需用 PKCE verifier 兑换。请先执行迁移 `20260927180000_wallet_auth_return_to` | 原生钱包（桌面和移动端）：发送 `returnTo` 并在操作系统中注册该 URL | 平台的认证会话（`ASWebAuthenticationSession`、Custom Tab、桌面 deep link 或 loopback 监听）只有在浏览器到达应用自己的 URL 时才会关闭，因此用户会停留在页面上，只能手动关闭 |
| `GET /v1/wallet/auth/providers` 还会返回 `mfaSettingsUrl`：Authentik 账户中用户添加或移除第二因素（安全密钥或 passkey、身份验证器应用、恢复码）的页面，没有会话时先经过 Authentik 登录；没有 Authentik 时为 `null`。钱包登录时第二因素是可选的——`deploy/authentik/wallet-sign-in.yaml` 将 MFA 阶段改回 *skip*，在输入密码后向已有因素的用户索取它，允许 passkey 在用户名页面直接登录，并在输入密码后为没有任何因素的用户提供选择（暂不、安全密钥、身份验证器应用）。它还在注册页面的表单上方加入 Google / GitHub。密码登录和注册保持不变 | 运行 Authentik 的运维：导入该 blueprint。钱包：将该 URL 作为一项设置提供 | 第二因素要么对所有人强制，要么无法到达：钱包用户从不打开 Authentik 自身的设置，设置 flow 会拒绝没有 Authentik 会话的浏览器，而识别阶段的 passwordless 按钮指向同一个 flow，只会重新加载页面 |
| `/v1/admin` 要求 `X-Cosmos-Internal` 携带以 `APISIX_GATEWAY_SECRET` 为键的新鲜 MAC（`v1.<unix seconds>.<hex>`，五分钟内有效）；单独的 `1` 返回 `403 admin_console_only`，并且只有经过验证的标记才能让调用方免受按消费者计算的速率限制或标记其请求日志记录 | 直接调用 `/v1/admin` 的运维脚本，以及未随本变更一起部署的开发者平台 | 除 `0`、`false`、`no` 或 `off` 之外的任何值都算数，因此只要有一个 APISIX 路由忘记剥离该请求头，每个 API key 就能获得跨租户管理接口、速率限制豁免，以及在租户请求日志中隐藏自身调用的方法 |

随之而来的部署说明：

- **迁移 `20260910120000_aliases`** 会创建 `alias`、`alias_address`、`alias_challenge` 和 `alias_recovery`。请在新构建承接流量之前运行 `migrate deploy`。
- **新的咨询锁 id：`881_008`（`AliasChallengeSweeper`）。** 无需配置。
- **在生产环境中设置 `NODE_ENV=production`。** `.env.example` 中提供的是 `development`，而有两项保护依赖于它：缺少 `X-Plan-Swap-Fee-Bps` 的请求只有在生产环境中才会返回 `503`（在其他任何环境中，swap 会悄悄回退到 `STELLAR_SWAP_FEE_BPS`），而 `/docs`——不受任何 guard 保护——也只有在生产环境中才默认关闭。
- **结算观察器的日志行已更改**为 `Settlement observer started (every Nms)`、`Settlement observer (OBSERVER_ENABLED=false) disabled`，以及 `error` 级别的 `SettlementObserverService cycle failed`。请更新匹配旧文案的告警。`OBSERVER_ENABLED`、`OBSERVER_INTERVAL_MS` 和咨询锁均未改变。
- **迁移 `20260915120000_liquidity_pool_operation_memo`** 添加可空列 `liquidity_pool_operation.memo`：不会重写表，只会短暂持有排他锁。没有回填——旧行的 memo 位于 base64 XDR 中，SQL 无法解码，服务会对这些行回退到信封。
- **现在有两个变量会在启动时被检查。** 一个占位符形式的 `APISIX_GATEWAY_SECRET`，或一个 key 解码后不足 24 字节的 `BLINDPAY_WEBHOOK_SECRET`，都会让服务无法启动，并给出一条指名该变量的错误信息。请在同一次变更中，同时替换 APISIX 路由上和这里的占位符网关密钥（`openssl rand -hex 32`）；两边不一致会让每个请求都被判定为并非来自网关。
- **迁移 `20260915150000_payment_intent_tx_hash_per_consumer`** 把 `payment_intent."txHash"` 上的唯一索引替换为一个建在 `("consumerId", "txHash")` 上的索引。它不是 `CONCURRENTLY` 的：索引构建期间 `payment_intent` 会被加写锁。没有回填。
- **已存储的 `webhook_endpoint.previousSecret` 值不再被返回，但没有任何东西会清除它们。** 如果某次更早版本上的轮换留下了这样一个值，而你想把它从数据库中彻底清除，请自行把这两列置空。
- **迁移 `20260915160000_blindpay_environment`** 为七张 BlindPay 镜像表添加 `environment` 列（默认 `'prod'`）——只改动目录，不重写表——因此现有行都会被标记为生产。**如果你之前无后缀的 `BLINDPAY_*` 变量指向的是 BlindPay 开发实例**，请把它们移到 `_DEV` 变量，并重新标记这些行（在 `blindpay_receiver`、`blindpay_blockchain_wallet`、`blindpay_bank_account`、`blindpay_virtual_account`、`payin`、`payout` 和 `blindpay_quote` 上执行 `UPDATE … SET environment = 'dev'`），否则 `prod` key 会继续读到它们。
- **如果 `dev` key 要使用 BlindPay，请配置 BlindPay 开发实例**（`BLINDPAY_API_KEY_DEV`、`BLINDPAY_INSTANCE_ID_DEV`、`BLINDPAY_WEBHOOK_SECRET_DEV`），并把它的仪表盘 webhook 指向同一个 `/v1/blindpay/webhooks` URL。
- **迁移 `20260915200000_receiver_dossier_version`** 为 `blindpay_receiver` 增加 `dossierVersion`（默认 `1`）和 `reviewedVersion`——只改目录，不重写表——并为所有已经通过审核关卡的 receiver 回填 `reviewedVersion`，使它们的 `enable` 继续可用。仍处于 `inactive` 或 `pending_review` 的 receiver 保持 `NULL`，那正是它们的真实状态。
- **此前从不返回 `429` 的路由现在会返回。** 上表中的预算自本版本起生效；在 KYC 上传、报价、payin、payout、意图构建、swap 报价或流动性池构建上打循环的客户端需要遵守 `Retry-After`。发生故障时可用 `RATE_LIMIT_ENABLED=false` 关闭限流器。

### OpenAPI 契约只列出每个路由实际返回的内容

线上的响应没有任何变化；变化的是发布的契约。请重新生成所有基于 `openapi/openapi.json` 生成的客户端：

- 每个操作只列出它可能返回的失败。`409` 只出现在路由自行记录了冲突的地方，`429` 只出现在有限流的路由上，`502`/`503`/`504` 只出现在会调用提供方的路由上，健康探针不再列出 `401`/`403`。共用的失败响应以 `$ref` 指向 `components.responses`。
- 每个失败示例都与其状态码相符。此前规范在每个路由的每个状态码下都显示同一个 `409 idempotency_conflict`。
- `X-Gateway-Secret` 与 `X-Consumer-Username` 构成同一个安全要求（两个请求头都要），并发布 `Authorization: Bearer` 作为经网关调用时的替代方案。此前它们是两个可选项，让工具以为任意一个请求头就足够。
- `GET /v1/health/readiness` 的 `503` 以错误响应结构记录。此前它被记录为 Terminus 报告，而异常过滤器从不返回该报告。

### NestJS 12、TypeScript 6 与 Node 最低版本 24.9

本服务现在运行在 NestJS 12 和 TypeScript 6 上，**要求 Node 24.9 或更高版本**（`engines`；CI 固定为 `node-version: 24`）。请相应更新部署目标。

NestJS 12 以 ESM 形式发布，而 Jest 只有在 Node >= 24.9 且使用 `--experimental-vm-modules` 时才能加载它，因此测试脚本直接通过 Node 运行 Jest：

```
"test": "node --experimental-vm-modules node_modules/jest/bin/jest.js"
```

发布的 OpenAPI 契约从 `@nestjs/terminus@12` 获得了更丰富的健康检查 schema（状态枚举和 `responseTime`）。没有任何业务路由或 schema 发生变化。

### 共享公共 API key，以及限制它的 guard

`PublicKeyGuard`（全局，位于 `PermissionsGuard` 之后）和 `@AllowPublicKey()` 装饰器是新增的。现有的 key 不受影响。部署时：

- **设置 `APISIX_PUBLIC_CONSUMER`** 为开发者平台为公共 key 配置的用户名，每个发布了公共 key 的部署都要设置。没有它，guard 只依赖转发的 `X-Consumer-Role`。
- **以 `role: public` 创建公共 key**，并且只授予白名单路由所需的 scope。`kyc:*` 之类的额外 scope 并不会开放那些路由，但一个人人持有的 key 不应该带有它们。

见上文“共享公共 API key”。

### 资产注册表：`GET /v1/assets`

一份精选列表，按网络记录本平台支持的（code、issuer）对，并注明发行机构。它不需要任何 scope，因为其中没有租户数据，但它确实需要一个已认证的消费者（共享公共 key 也可以）。

`npm run assets:verify` 会对照实时的 Horizon 检查每一行：该资产对是否存在于它所在的网络上、`contract` 是否与 Horizon 的 `contract_id` 一致，以及发行方标志是否与链上一致。编辑注册表时请运行它；它需要访问互联网，因此不属于单元测试。

### 客户端活动：一个新模块、一张新表和两个新 scope

`POST /v1/activity/events` 接收来自钱包和开发者仪表盘的遥测数据；`GET /v1/activity/events` 和 `GET /v1/activity/summary` 用于读取。现有的响应都没有变化。部署时：

- **迁移 `20260906140000_activity_event`** 会创建 `activity_event`（仅追加、按 `consumerId` 隔离、在 `(consumerId, eventId)` 上唯一）。
- **scope `activity:write` 和 `activity:read` 是新增的。** 现有的 key 不会自动获得它们，会收到 `insufficient_scope`。开发者平台会把这两个 scope 授予为钱包配置的 key，并在轮换时重新应用；手动创建的 key 需要手动添加。
- **`ACTIVITY_RETENTION_DAYS`**（默认 30）加入保留期清理任务。这些行与访问日志一样包含个人数据。

### `429` 现在报告 `rate_limited`

过去 `429` 会报告 `code: "provider_unavailable"`。现在它报告 `code: "rate_limited"`（`ApiErrorCode.RateLimited`，属于已发布的枚举）。如果你在被限流时重试，请基于它做分支判断。

### 未配置的 BlindPay 现在报告 `misconfigured`

在 BlindPay 未配置时，有两个响应发生了变化：

| 请求 | 过去 | 现在 |
| ---- | ---- | ---- |
| 在 `BLINDPAY_API_KEY` 或 `BLINDPAY_INSTANCE_ID` 未设置时，调用 BlindPay 的路由（位于 `/v1/kyc`、`/v1/onramp` 或 `/v1/offramp` 下） | `503` `provider_unavailable` | `503` `misconfigured` |
| 在 `BLINDPAY_WEBHOOK_SECRET` 未设置时的 `POST /v1/blindpay/webhooks` | `400` `validation_failed` | `503` `misconfigured` |

这两者都是部署配置错误，重试无法修复。Svix 会对任何非 2xx 响应重试，因此 webhook 投递不受影响。

### 发生变化的响应结构

`/v1` 下有三个已发布的响应结构发生了变化（不存在 `/v2`），因此请在部署之前通知集成方。

| 端点 | 之前 | 现在 | 原因 |
| -------- | --- | --- | --- |
| `GET /v1/webhooks` | 裸数组，静默截断为 100 条 | `{ data, total, take, skip }` | 结果被截断为 100 条，且没有可用于分页的 `total` |
| `GET /v1/products` | 裸数组，整张表 | `{ data, total, take, skip }` | 无上限的读取 |
| `GET /v1/webhooks/:id/deliveries` 以及重新投递的响应 | 包含 `payload` | 移除了 `payload` | `RECEIVER_UPDATED` 的内容是一份完整的 KYC 档案，而这些路由受 `webhooks:read` 而非 `kyc:read` 保护 |

遍历响应或读取 `delivery.payload` 的调用方会出错：请改为读取 `res.data`，并使用持有 `kyc:read` 的 key 从 KYC 端点获取 KYC 详情。

`RECEIVER_UPDATED` / `PAYIN_*` / `PAYOUT_*` 的 **webhook 内容**也收窄为只包含标识和状态——见 Webhooks 一节。

### 审计加固迁移

它以两个文件的形式发布，必须按顺序应用：

- `20260901120000_audit_hardening` — 正确性相关的工作：一个新列、对 `liquidity_pool_operation` 执行去重的 `DELETE`、两个 `UNIQUE` 索引、两张新表。该 DELETE 和唯一索引在同一个事务中、在 `SHARE ROW EXCLUSIVE` 锁下运行，因此对该表的写入会阻塞几毫秒。
- `20260901120100_audit_hardening_indexes` — 九个新增索引，以 `CONCURRENTLY` 方式构建，因此部署**不会**阻塞对 `payment_intent`、`swap`、`webhook_delivery` 或 `request_log` 的写入。无需维护窗口。

之所以拆成两个文件，是因为 PostgreSQL 不允许在事务中执行 `CREATE INDEX CONCURRENTLY`，而第一个文件需要事务。

如果第二个文件中途失败，它可能会留下一个**无效**索引，而 `IF NOT EXISTS` 会把它视为已存在。找到它，删除它，然后重新运行：

```sql
SELECT c.relname FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid
WHERE NOT i.indisvalid;
```

### `ADMIN_API_CREDENTIALS` 已移除 — `/v1/admin` 归平台控制台所有

**删除该变量。** 它已不再被读取，开发者平台中对应的 `COSMOS_ADMIN_API_SECRET` / `COSMOS_ADMIN_API_SECRET_READ` 也随之移除。

它是叠加在开发者平台自身角色检查之上的第二道管理员检查，跳过它的部署在控制台发起跨租户读取时会得到 `401 admin_credentials_required`。现在 `/v1/admin` 只接受来自平台控制台的请求，这由请求上的两点来确认：

1. `X-Gateway-Secret` 与 `APISIX_GATEWAY_SECRET` 匹配——由 `ApisixGuard` 检查，与其他所有路由一样。只有网关和控制台后端持有它。
2. `X-Cosmos-Internal` 是控制台标记：`v1.<unix seconds>.<hex>`，其中 hex 为 `HMAC-SHA256(APISIX_GATEWAY_SECRET, "cosmos-admin-console:v1:" +
   seconds)`，且时间戳与服务器时钟相差不超过五分钟。API key 调用方不持有网关密钥，因此即使通过一个忘记剥离该请求头的路由（`proxy-rewrite.headers.remove`）也无法生成它。正是这个经过验证的标志让控制台免受按消费者计算的速率限制，并在请求日志中标记它的记录。

单独的 `X-Cosmos-Internal: 1`——控制台以前发送的值——会像任何其他伪造一样被拒绝，因此本服务和开发者平台必须一起部署。两个仓库为该标记固定了同一个测试向量。控制台是唯一决定谁是平台管理员的地方，并且审计记录会记下执行操作的控制台账户（`cosmos_<userId>`）及其平台角色，每次变更**和**每次读取都会记录。

这对调用方意味着什么：

| 之前 | 现在 |
| --- | --- |
| 没有 Bearer 密钥时返回 `401` `admin_credentials_required` | 任何非控制台调用返回 `403` `admin_console_only` |
| `read` 凭证执行变更操作时返回 `403` `admin_role_required` | 已移除——控制台已经判定该账户可以执行操作 |
| 审计记录上的 `actorId` / `actorRole` 指的是凭证 | 它们指的是控制台账户及其平台角色 |

要直接调用 `/v1/admin`（例如从运维脚本），请发送 `X-Gateway-Secret`、`X-Consumer-Username` 和一个新生成的 `X-Cosmos-Internal`；再添加 `X-Cosmos-Admin-Role: owner` 为审计记录打上标签。请让服务远离公网。

```sh
TS=$(date +%s)
MAC=$(printf 'cosmos-admin-console:v1:%s' "$TS" | openssl dgst -sha256 -hmac "$APISIX_GATEWAY_SECRET" -r | cut -d' ' -f1)
curl -H "X-Gateway-Secret: $APISIX_GATEWAY_SECRET" -H "X-Consumer-Username: ops" -H "X-Cosmos-Internal: v1.$TS.$MAC" http://localhost:3000/v1/admin/summary
```

### `APISIX_GATEWAY_SECRET` 现在要求 32 个字符

密钥短于该长度时服务拒绝启动。它现在还保护着 `/v1/admin`（见上文）。用 `openssl rand -hex 32` 生成一个，并同时更新 APISIX。

### 本版本取代的 `v0.1.0`–`v0.1.5` 功能

从 `v0.1.5` 升级的部署会失去以下行为。每一项集成方都能察觉，因此请围绕它们规划升级。

| `v0.1.5` 上的行为 | 现在 |
| --------------- | --- |
| `POST /v1/webhooks/:id/rotate-secret` 接受 `graceSeconds`，并在 `WEBHOOK_SECRET_GRACE_SECONDS` 期间让旧密钥继续通过验证 | 密钥被直接替换；旧密钥立即停止通过验证。请在调用轮换的同一时间窗口内更新接收方存储的密钥。 |
| 由基于租约的重试 worker 投递 webhook（`maxAttempts` / `nextAttemptAt` / `leaseUntil`，状态 `RETRYING`） | 改由投递清扫器负责，`WEBHOOK_MAX_ATTEMPTS` 恢复为每个进程内循环 `3` 次（跨多次清扫的实际上限为 9 次）。`WEBHOOK_MAX_BACKOFF_MS`、`WEBHOOK_WORKER_*`、`WEBHOOK_LEASE_MS`、`WEBHOOK_FANOUT_CONCURRENCY` 和 `WEBHOOK_PAUSE_AFTER_FAILURES` 已移除，且不会再有任何投递被写为 `RETRYING`。 |
| 会发出 `SWAP_EXPIRED` 和 `LIQUIDITY_EXPIRED` | 两者都不再发出。过期仍会记录在行上；请轮询它，或订阅 `*_FAILED` 事件。 |
| `GET /v1/products` 可按 `kind`、`active` 和 `reference` 过滤，`DELETE` 接受 `hard=true` | 两者都不存在了。删除是软删除（`active=false`）。 |
| `GET /v1/products` 和 `GET /v1/customers` 默认 `take=20` | 两者都默认 `take=100`（仍是最大值），因此不带参数的调用返回的行比以前多。 |
| `analytics.apiLogs` / `analytics.webhookLogs` 返回 `{ data, total }`，且只支持 `take` | 两者都像其他所有列表一样分页：传入 `take` + `skip`，返回 `{ data, total, take, skip, hasMore }`。概览的日期范围过滤已移除。 |
| `/v1/health` 除数据库外还报告一个 Stellar 就绪指标 | 它只报告数据库。 |
| `STELLAR_HTTP_TIMEOUT_MS`、`STELLAR_MAX_ATTEMPTS`、`STELLAR_RETRY_BASE_MS` 用于限制 Horizon 调用 | Horizon 调用的限制位于 `stellar/stellar.constants.ts`，无法通过环境变量配置。这三个变量不再被读取或校验。 |

**数据库中没有删除任何内容。** 这些功能添加的列、索引和枚举值（`webhook_delivery.maxAttempts` / `nextAttemptAt` / `leaseUntil`、`webhook_endpoint.previousSecret*`、`swap` 和 `liquidity_pool_operation` 的 `lastCheckedAt` / `notFoundStreak`、`horizon_account_cursor` 表、`RETRYING`、`SWAP_EXPIRED`、`LIQUIDITY_EXPIRED`）仍声明在 `schema.prisma` 中，并且在 `migrate deploy` 之后依然存在；只是不再被写入。删除它们需要一次破坏性迁移（PostgreSQL 无法在不重建类型的情况下删除枚举值）。

## 环境变量

`src/` 中从 `process.env` 读取的每个变量都会在启动时由 `src/config/env.validation.ts` 校验（快速失败）。复制 `.env.example`，并至少调整 `DATABASE_URL` 和 `APISIX_GATEWAY_SECRET`。

| 变量 | 必需 | 默认值 | 作用 |
| -------- | -------- | ------- | ------ |
| `NODE_ENV` | 否 | `development` | 必须为 `development`、`test` 或 `production`。**在生产环境中设置为 `production`**——默认拒绝的套餐手续费检查和默认关闭文档都依赖于它 |
| `PORT` | 否 | `3000` | HTTP 监听端口 |
| `ENV_FILE` | 否 | `.env` | 本进程读取的 dotenv 文件（Nest 与 Prisma）。本地各实例共用它——每个实例的差异写在 `dev-instances.json` 中（`npm run dev:local`）；环境中已有的值仍然优先 |
| `DATABASE_URL` | **是** | — | Prisma 使用的 PostgreSQL 连接 |
| `APISIX_GATEWAY_SECRET` | **是** | — | 证明请求经由 APISIX 到达的共享密钥。**至少 32 个字符**；占位符值会在启动时被拒绝 |
| `APISIX_GATEWAY_SECRET_HEADER` | 否 | `x-gateway-secret` | 网关密钥的请求头名称 |
| `APISIX_CONSUMER_HEADER` | 否 | `x-consumer-username` | 已认证的消费者用户名 |
| `APISIX_CREDENTIAL_HEADER` | 否 | `x-credential-identifier` | 来自 key-auth 的凭证 id |
| `APISIX_ENVIRONMENT_HEADER` | 否 | `x-consumer-env` | key 的环境（`dev` / `prod`） |
| `APISIX_ROLE_HEADER` | 否 | `x-consumer-role` | 网关转发的消费者角色 |
| `APISIX_PERMISSIONS_HEADER` | 否 | `x-consumer-permissions` | 网关转发的权限列表 |
| `APISIX_ORGANIZATION_HEADER` | 否 | `x-consumer-org` | 组织 id |
| `APISIX_PLAN_HEADER` | 否 | `x-consumer-plan` | 组织套餐 |
| `APISIX_SWAP_FEE_BPS_HEADER` | 否 | `x-plan-swap-fee-bps` | 套餐 swap 手续费（bps） |
| `APISIX_EMAIL_HEADER` | 否 | `x-consumer-email` | key 所属账户的已验证邮箱，由网关转发。目前本服务中没有任何功能依赖它 |
| `APISIX_PUBLIC_CONSUMER` | 否 | — | 共享公共消费者的用户名（见上文）。凡是发布了公共 key 的地方都要设置 |
| `PUBLIC_API_KEY_DEV` | 否 | — | 测试网的共享公共 key，由 `GET /v1/public-key?env=dev` 提供。未设置时返回 `503 misconfigured` |
| `PUBLIC_API_KEY_PROD` | 否 | — | 主网同上（`env=prod`） |
| `PUBLIC_RECORD_TOKEN_REQUIRED_ON_LEGACY` | 否 | `false` | 使用共享公共 key 时，`POST /v1/swaps/{id}/submit` 和 `POST /v1/cross-chain-swaps/{id}/deposit` 也必须携带 `X-Record-Token`（无论是否开启，错误的 token 都会被拒绝）。等钱包发送创建响应中的 token 之后再开启它 |
| `APISIX_ADMIN_URL` | 与 admin key 一起 | — | APISIX Admin API 的基础地址，如 `http://apisix:9180/apisix/admin`。仅用于签发钱包账户的 key |
| `APISIX_ADMIN_KEY` | 钱包登录需要 | — | APISIX admin key。作用于整个网关——见[没有任何请求依赖开发者平台](#没有任何请求依赖开发者平台)。在恢复服务器上会被拒绝 |
| `APISIX_ADMIN_TIMEOUT_MS` | 否 | `10000` | 一次 Admin API 调用的时间预算（ms） |
| `WALLET_KEY_SWAP_FEE_BPS` | 否 | `65` | 写入钱包账户 key 的兑换佣金（`community` 套餐的费率） |
| `MAIL_FROM` | 与 `MAIL_SMTP_HOST` 一起 | — | 邮件服务器签名（DKIM）域名下的发件人，如 `Cosmos Pay <no-reply@mailing.example.com>` |
| `MAIL_SMTP_HOST` | 邮件入口需要 | — | 本服务发送登录、恢复与收据邮件所用的 SMTP 服务器（生产环境为 `127.0.0.1` 上自托管的 Postfix） |
| `MAIL_SMTP_PORT` | 否 | `587` | SMTP 端口 |
| `MAIL_SMTP_SECURE` | 否 | `false` | 隐式 TLS（465）用 `true`，STARTTLS（587）用 `false` |
| `MAIL_SMTP_USER` | 否 | — | SMTP 用户名 |
| `MAIL_SMTP_PASS` | 否 | — | SMTP 密码 |
| `MAIL_TIMEOUT_MS` | 否 | `15000` | 一次发送的时间预算（ms） |
| `RECOVERY_EMAIL_CODES` | 否 | `false` | 在恢复服务器上：通过自己的 `MAIL_*` 发送自己的验证码 |
| `WALLET_BACKUP_ENCRYPTION_KEY` | 配置任一登录入口时 | — | 对每个已存储的钱包备份进行静态加密（AES-256-GCM，32 字节 base64/hex），每个钱包应用的签名密钥也用它封存。只存在于环境变量中：数据库副本里只有设备密文的密文。丢失它意味着已存储的备份无法再被提供，任何应用也都无法签发身份 token |
| `WALLET_BACKUP_ENCRYPTION_PREVIOUS_KEYS` | 否 | — | 以逗号分隔的已停用密钥，只读，用于轮换；运行 `npm run backups:reencrypt` 后移除 |
| `STELLAR_NETWORK` | 否 | `testnet` | 回退使用的 Stellar 网络（`public` / `testnet`） |
| `STELLAR_HORIZON_URL_PUBLIC` | 否 | `https://horizon.stellar.org` | 主网 Horizon 基础 URL |
| `STELLAR_HORIZON_URL_TESTNET` | 否 | `https://horizon-testnet.stellar.org` | 测试网 Horizon 基础 URL |
| `STELLAR_RPC_URL_MAINNET` | 否 | `https://soroban-rpc.mainnet.stellar.gateway.fm` | USDT0 转账使用的 Stellar 主网 Soroban RPC（使用前校验 passphrase）。公共端点有速率限制：生产环境请使用服务商的端点 |
| `USDT0_FEE_WRAPPER` | USDT0 上的商户手续费需要 | — | 已部署并绑定到 USDT0 的 OFT 与代币的 `contracts/soroban/usdt0-fee-wrapper`。未设置时，带商户手续费的 USDT0 转账返回 `merchant_fee_unsupported`；未运行固定 wasm 或绑定到其他合约的地址返回 `503 misconfigured`。它也承载套餐佣金；未设置时 USDT0 转账不收取佣金。 |
| `CCTP_IRIS_API_URL` | 否 | `https://iris-api.circle.com` | Circle 的证明 API（Iris），用于 USDC 桥的费用和转账状态。公开，无需密钥 |
| `CCTP_IRIS_TIMEOUT_MS` | 否 | `10000` | 每次 Iris 请求的超时，单位毫秒 |
| `SOLANA_RPC_URL_MAINNET` | 否 | `https://api.mainnet-beta.solana.com` | `prod` 密钥使用的 Solana RPC（mainnet-beta；使用前校验 genesis hash）。公共端点有速率限制：生产环境请使用服务商的端点 |
| `SOLANA_RPC_URL_DEVNET` | 否 | `https://api.devnet.solana.com` | `dev` 密钥使用的 Solana RPC（devnet） |
| `SOLANA_RPC_TIMEOUT_MS` | 否 | `10000` | 单次 Solana RPC 调用的时间预算（毫秒） |
| `MONAD_RPC_URL_MAINNET` | 否 | `https://rpc.monad.xyz` | `prod` 密钥使用的 Monad RPC（chain id 143，使用前校验） |
| `MONAD_RPC_URL_TESTNET` | 否 | `https://testnet-rpc.monad.xyz` | `dev` 密钥使用的 Monad RPC（chain id 10143） |
| `MONAD_RPC_TIMEOUT_MS` | 否 | `10000` | 单次 Monad RPC 调用的时间预算（毫秒） |
| `MONAD_LOG_BLOCK_RANGE` | 否 | `100` | 一次 `eth_getLogs` 可覆盖的区块数——RPC 服务商的上限（公共 RPC 允许 100） |
| `MONAD_RELAYER_PRIVATE_KEY` | 否 | — | relayer 密钥（32 字节 hex）。设置后每个 Monad 意图都有自己的充值地址，relayer 会扣除手续费后把充值转发给商户。只存放 gas 资金：它部署的转发合约不能向其他任何人付款 |
| `MONAD_DEPOSIT_TOKEN_FEES` | 否 | — | 每种 ERC-20 充值的 relayer 手续费，JSON `{"0xToken": "0.05"}`，以代币单位计。未配置的代币免费转发（gas 由 relayer 支付） |
| `ARC_RPC_URL_MAINNET` | 否 | `https://rpc.mainnet.arc.io` | `prod` 密钥使用的 Arc RPC（chain id 5042，使用前校验） |
| `ARC_RPC_URL_TESTNET` | 否 | `https://rpc.testnet.arc.io` | `dev` 密钥使用的 Arc RPC（Arc Testnet，chain id 5042002） |
| `ARC_RPC_TIMEOUT_MS` | 否 | `10000` | 单次 Arc RPC 调用的时间预算（毫秒） |
| `ARC_LOG_BLOCK_RANGE` | 否 | `5000` | Arc 上一次 `eth_getLogs` 可覆盖的区块数：服务商的上限（公共 RPC 允许 10,000） |
| `ARC_RELAYER_PRIVATE_KEY` | 否 | 无 | Arc relayer 密钥（32 字节 hex），与 Monad 上的 `MONAD_RELAYER_PRIVATE_KEY` 相同：设置后每个 Arc 链接都有自己的充值地址；未设置时 Arc 链接会被拒绝。只存放 gas 资金（USDC）；绝不能是沙盒金库或 Monad relayer 的密钥（启动时两者都会被拒绝） |
| `ARC_DEPOSIT_TOKEN_FEES` | 否 | 无 | Arc 上每种 ERC-20 充值的 relayer 手续费，JSON `{"0xToken": "0.05"}`，以代币单位计。USDC 无需配置（其手续费按 gas 定价）；其他未配置的代币免费转发 |
| `SANDBOX_DEPOSIT_SEED` | 否 | 无 | 沙盒的 HD 种子（16 到 64 字节，hex）。与 `SANDBOX_TREASURY_PRIVATE_KEY` 一起开启沙盒：`dev` 密钥在通过充值地址付款的网络上的链接在测试网上结算。仅限测试资金 |
| `SANDBOX_TREASURY_PRIVATE_KEY` | 否 | 无 | 沙盒金库密钥（32 字节 hex）：在 EVM 测试网上支付沙盒的付款和退款，并作为其他每个测试网上金库自有密钥的根（按网络 HKDF 派生）。绝不能是主网密钥；启动时拒绝 `MONAD_RELAYER_PRIVATE_KEY` / `ARC_RELAYER_PRIVATE_KEY` |
| `SANDBOX_RPC_URLS` | 否 | 测试网公共 RPC | 逗号分隔的 `net=url` 对，替换某个测试网的节点（JSON-RPC URL；`sui` 例外，为 GraphQL URL；`aptos` 为其 REST API 的 `/v1` 基础地址）。每个在被信任前都会核验其测试网的链身份 |
| `SANDBOX_CUSD_ADDRESSES` | 否 | 无 | `net=0x...` 对：cUSD 的部署地址（`npm run sandbox:deploy-cusd`）。没有条目的 cUSD 网络保持不可用 |
| `SANDBOX_RPC_TIMEOUT_MS` | 否 | `15000` | 沙盒对测试网单次调用的时间预算（ms） |
| `STELLAR_BASE_FEE` | 否 | `100` | 构建交易时使用的 Stellar 基础手续费（stroops） |
| `STELLAR_TX_TIMEOUT` | 否 | `300` | 交易超时（秒） |
| `STELLAR_SWAP_FEE_WALLET` | 手续费 > 0 时 | — | 收取 swap 手续费的平台 G... 账户 |
| `STELLAR_SWAP_FEE_BPS` | 否 | `65` | swap 手续费，单位为基点 |
| `STELLAR_SWAP_SLIPPAGE_BPS` | 否 | `50` | 默认 swap 滑点容忍度（bps） |
| `STELLAR_SWAP_MAX_SLIPPAGE_BPS` | 否 | `500` | 调用方滑点的硬上限（bps） |
| `STELLAR_SWAP_SINGLE_INFLIGHT` | 否 | `false` | 为 `true` 时，如果同一 source 已存在未过期的 PENDING swap，则返回 409 |
| `NEAR_INTENTS_BASE_URL` | 否 | `https://1click.chaindefuser.com` | NEAR Intents 的 1Click API，用于跨链 swap |
| `NEAR_INTENTS_API_KEY` | 建议 | — | 1Click 合作伙伴 key（`X-API-Key`）。没有它时 1Click 加收自己的 0.2% 费用，并拿走一半佣金 |
| `NEAR_INTENTS_FEE_RECIPIENT` | 有套餐佣金时 | — | 接收跨链佣金的 NEAR 账户（`appFees`）。有套餐费率却未设置：`503 misconfigured` |
| `SWAP_COMMISSION_DEV_WAIVER` | 否 | `false` | 在非生产环境中，套餐佣金的接收方（`NEAR_INTENTS_FEE_RECIPIENT`, `SOLANA_SWAP_FEE_WALLET`, `MONAD_SWAP_FEE_WALLET`）未设置时免除该佣金（并记录日志），而不是返回 `503 misconfigured`。仅用于本地服务：`NODE_ENV=production` 时启动会拒绝 |
| `NEAR_INTENTS_TIMEOUT_MS` | 否 | `20000` | 单次 1Click 调用的时间预算（毫秒） |
| `NEAR_INTENTS_TOKENS_PREFETCH` | 否 | `true` | 启动时获取 1Click 的代币列表；之后在后台刷新，同时提供现有列表。`false` 把第一次获取留给第一个调用方 |
| `CROSS_CHAIN_SWAP_SLIPPAGE_BPS` | 否 | `100` | 跨链默认滑点（bps）；低于最小值时 NEAR Intents 退款 |
| `CROSS_CHAIN_SWAP_MAX_SLIPPAGE_BPS` | 否 | `500` | 调用方可请求的最大滑点 |
| `CROSS_CHAIN_SWAP_DEADLINE_SECONDS` | 否 | `1800` | 充值地址接受充值的时长；之后的充值会被退款 |
| `SOLANA_SWAP_FEE_WALLET` | 有套餐佣金时 | — | 接收 Solana swap 佣金的代币账户所有者（Jupiter `feeAccount`，每个输出 mint 一个——请先创建）。有套餐费率却未设置：`503 misconfigured` |
| `MONAD_SWAP_FEE_WALLET` | 有套餐佣金时 | — | 接收 Monad swap 佣金的地址（Kuru Flow `referrerAddress`） |
| `JUPITER_BASE_URL` | 否 | `https://lite-api.jup.ag/swap/v1` | Jupiter Swap API；使用 key 时为 `https://api.jup.ag/swap/v1` |
| `JUPITER_API_KEY` | 否 | — | Jupiter API key（`x-api-key`），用于更高的限额 |
| `JUPITER_TIMEOUT_MS` | 否 | `15000` | 单次 Jupiter 调用的时间预算（毫秒） |
| `KURU_BASE_URL` | 否 | `https://ws.kuru.io` | Kuru Flow API（Monad） |
| `KURU_API_KEY` | 生产环境需要 | — | Kuru Flow API key（`X-API-Key`）。没有它时每个地址只能拿到限速每秒一次请求的 token |
| `KURU_TIMEOUT_MS` | 否 | `15000` | 单次 Kuru Flow 调用的时间预算（毫秒） |
| `KURU_MERCHANT_FEE_ROUTER` | Monad 上的商户手续费需要 | — | 针对 Kuru Flow router 部署的 `contracts/MerchantFeeSwapRouter.sol`。未设置时，带商户手续费的 Monad 兑换返回 `merchant_fee_unsupported`；代码与 artifact 不一致的地址返回 `503 misconfigured` |
| `ANALYTICS_CACHE_TTL_MS` | 否 | `10000` | `/v1/summary`、`/v1/summary/series` 和 `/v1/balances` 按消费者和网络复用一个响应的时长（毫秒），每个副本独立。`0` 关闭 |
| `OBSERVER_ENABLED` | 否 | `true` | `true` / `false` — 链上对账器 |
| `OBSERVER_INTERVAL_MS` | 否 | `15000` | 观察器轮询间隔（ms，最小 1000） |
| `OBSERVER_BATCH_SIZE` | 否 | `50` | 每个观察器周期处理的意图/swap 上限 |
| `PAYMENT_INTENT_TTL_SECONDS` | 否 | `3600` | 未支付意图变为 `EXPIRED` 之前的存活时间 |
| `PAYMENT_LINK_CHECKOUT_URL` | 否 | `https://payments.cosmospay.lat` | 带商户手续费的 Stellar 支付链接所打开的托管收银台（`<url>/<id>`） |
| `PAYMENT_LINK_API_URL` | 否 | `WALLET_AUTH_PUBLIC_BASE_URL` | 本 API 在网关上的公开 URL，带商户手续费的 Solana 支付链接将其作为 Solana Pay transaction request；未设置时此类链接返回 `503 misconfigured` |
| `WEBHOOK_TIMEOUT_MS` | 否 | `5000` | 旧版 webhook 超时回退值（ms） |
| `WEBHOOK_CONNECT_TIMEOUT_MS` | 否 | `3000` | 出站 webhook 连接时间预算（ms） |
| `WEBHOOK_READ_TIMEOUT_MS` | 否 | `5000` | 出站 webhook 读取时间预算（ms） |
| `WEBHOOK_MAX_RESPONSE_BYTES` | 否 | `65536` | 读取 webhook 响应体的字节上限 |
| `WEBHOOK_MAX_ATTEMPTS` | 否 | `3` | 投递重试次数 |
| `WEBHOOK_BACKOFF_MS` | 否 | `2000` | 重试之间的线性退避（ms） |
| `WEBHOOK_SIGNATURE_HEADER` | 否 | `x-cosmos-signature` | 发送给集成方的 HMAC 请求头 |
| `WEBHOOK_SWEEP_ENABLED` | 否 | `true` | 恢复因崩溃而滞留的投递。事故开关 |
| `WEBHOOK_SWEEP_INTERVAL_MS` | 否 | `60000` | 清扫器间隔（ms，最小 1000） |
| `WEBHOOK_PAYLOAD_RETENTION_DAYS` | 否 | `30` | 已结束投递的内容在脱敏前保留的天数。`0` 表示永久保留 |
| `REQUEST_LOG_RETENTION_DAYS` | 否 | `30` | `request_log` 行（付款方 IP / user-agent）的保留天数。`0` 表示禁用清理 |
| `ACTIVITY_RETENTION_DAYS` | 否 | `30` | `activity_event` 行（客户端 IP / user-agent / `props`）的保留天数。由同一个任务清理。`0` 表示永久保留事件 |
| `REQUEST_LOG_PRUNE_INTERVAL_MS` | 否 | `3600000` | 保留期定时器间隔（ms） |
| `REQUEST_LOG_PRUNE_BATCH_SIZE` | 否 | `1000` | 每个删除批次的行数（让每次加锁保持短暂） |
| `REQUEST_LOG_PRUNE_MAX_PER_CYCLE` | 否 | `50000` | 每个周期检查行数的硬上限 |
| `PLATFORM_METRICS_ENABLED` | 否 | `true` | 平台指标作业（见*平台指标*）。`false` 停止它；控制台路由仍提供已存储的数据 |
| `PLATFORM_METRICS_INTERVAL_MS` | 否 | `900000` | 运行间隔（毫秒，最小 60000）。每次运行补全已结束的一天，并扫描 Stellar 钱包最多 1500 页 |
| `PLATFORM_METRICS_STELLAR_WALLETS` | 否 | — | 额外的 Stellar 账户（`G...`，逗号分隔），在链上计为 Cosmos 钱包，此外还有每个钱包账户、登记的地址和 `STELLAR_SWAP_FEE_WALLET`。无效的账户会阻止启动 |
| `PLATFORM_METRICS_CLOUDFLARE_API_TOKEN` | 否 | — | 开启网站流量指标：具有 Zone > Analytics > Read 权限的 Cloudflare API 令牌（只按名称给出的 zone 还需要 Zone > Zone > Read） |
| `PLATFORM_METRICS_CLOUDFLARE_ZONES` | 否 | `cosmospay.lat,cosmosapp.lat` | zone 列表，逗号分隔：`name` 或 `name:<32-hex id>` |
| `SWAGGER_ENABLED` | 否 | 在 `production` 中关闭 | 发布 `/docs`（Express 中间件，无 guard） |
| `OPENAPI_SERVER_URL` | 否 | — | 写入导出的 OpenAPI 的网关主机 |
| `BLINDPAY_API_KEY` | 否 | — | BlindPay 生产实例的 API key，供 `prod` key 使用 |
| `BLINDPAY_INSTANCE_ID` | 设置了 API key 时 | — | BlindPay 实例 id（`in_...`） |
| `BLINDPAY_BASE_URL` | 否 | `https://api.blindpay.com/v1` | BlindPay API 基础 URL |
| `BLINDPAY_WEBHOOK_SECRET` | 设置了 API key 时 | — | 入站 BlindPay webhook 的 Svix 密钥：完整的 `whsec_…` 值，其 key 必须解码为至少 24 字节（启动时会检查） |
| `BLINDPAY_API_KEY_DEV` | 否 | — | BlindPay 开发实例的 API key，供 `dev` key 使用。未设置时，BlindPay 路由对 `dev` key 返回 `503 misconfigured` |
| `BLINDPAY_INSTANCE_ID_DEV` | 设置了开发 API key 时 | — | 开发实例 id（`in_...`） |
| `BLINDPAY_WEBHOOK_SECRET_DEV` | 设置了开发 API key 时 | — | 开发实例 webhook 端点的 Svix 密钥；规则与 `BLINDPAY_WEBHOOK_SECRET` 相同 |
| `BLINDPAY_TIMEOUT_MS` | 否 | `15000` | BlindPay HTTP 客户端超时（ms） |
| `DEFINDEX_API_KEY` | 否 | — | DeFindex 服务端 API 密钥。仅当 `PLUGINS_ENABLED` 包含 `defindex` 时路由才存在；没有密钥时返回 `503 misconfigured` |
| `DEFINDEX_BASE_URL` | 否 | `https://api.defindex.io` | DeFindex API 基础 URL |
| `DEFINDEX_TIMEOUT_MS` | 否 | `30000` | DeFindex HTTP 超时（ms） |
| `DEFINDEX_MAX_FEE_STROOPS` | 否 | `10000000` | 构建出的 DeFindex 交易最多可向签名者收取的费用，包含费与 Soroban 资源费合计（stroops）；超过时构建以 `502 provider_error` 拒绝 |
| `ELDORADO_CLIENT_ID` | 否 | 无 | El Dorado 发给集成方的 ClientID。与 `ELDORADO_REFERRAL_ID` 一起开启 `POST /v1/onramp/p2p/quotes` 和 `POST /v1/offramp/p2p/quotes` 并为每个会话的订单做归属；两者缺一，这些路由返回 `503 misconfigured` |
| `ELDORADO_REFERRAL_ID` | 否 | 无 | 与 `ELDORADO_CLIENT_ID` 配套的 ReferralID |
| `ELDORADO_PUBLIC_REFERRAL_ID` | 否 | 无 | 共享公钥的报价和会话代替 `ELDORADO_REFERRAL_ID` 携带的 ReferralID；向 El Dorado 申请佣金最高的一个。为空：公钥使用 `ELDORADO_REFERRAL_ID` |
| `ELDORADO_API_REFERRAL_ID` | 否 | 无 | 来源类型为 API（而非小组件）的 ReferralID：直接流程的登录、报价和订单携带它。与 `ELDORADO_CLIENT_ID` 和 `P2P_DIRECT_SESSION_SECRET` 一起，开启在付款方页面上支付 ARS 收款（`p2pDirect`）。为空：该流程关闭 |
| `P2P_DIRECT_SESSION_SECRET` | 否 | 无 | base64 或 hex 形式的 32 个或以上随机字节（`openssl rand -base64 32`）：把付款方在市场的登录封装进页面保存的 `X-Payer-Session`（AES-256-GCM）。必须与其他所有密钥不同；轮换它会让所有付款方退出登录。为空：直接流程关闭 |
| `ELDORADO_TIMEOUT_MS` | 否 | `10000` | 对 P2P 市场单次调用的预算（ms） |
| `ELDORADO_WEBHOOK_JWKS_URL_MAINNET` | 否 | `https://api.eldorado.io/api/.well-known/jwks.json` | P2P 市场发布其主网订单 webhook 签名密钥的位置（`POST /v1/onramp/p2p/webhooks`） |
| `ELDORADO_WEBHOOK_JWKS_URL_TESTNET` | 否 | `https://api-testnet.eldorado.io/api/.well-known/jwks.json` | 沙盒的同一项 |
| `EXPLORER_OIDC_ISSUER` | 否 | — | Cosmos Explorer 自己的 OIDC issuer，必须与其 discovery 文档所写完全一致，且使用 https（Authentik 的以斜杠结尾）。与 `EXPLORER_OIDC_CLIENT_ID` 一起开启 `GET /v1/explorer/account`，该路由用 issuer 的 JWKS 校验 explorer 的 RS256 访问令牌。两者都设或都不设（否则启动时拒绝）；未设置时该路由返回 `503 explorer_link_disabled` |
| `EXPLORER_OIDC_CLIENT_ID` | 与 issuer 一起 | — | explorer 的 OIDC client id：访问令牌的 `aud` 必须与之完全相同 |
| `KOYWE_API_URL` | 否 | `https://api.koywe.com` | 银行转账合作方的生产 API（`public` 网络的收款） |
| `KOYWE_API_KEY` | 主网银行转账需要 | — | 合作方的 API 密钥；与 `KOYWE_SECRET`、`KOYWE_ORGANIZATION_ID` 和 `KOYWE_WEBHOOK_SECRET` 一起开启主网银行转账 |
| `KOYWE_SECRET` | 与 API 密钥一起 | — | 该 API 密钥的 secret |
| `KOYWE_ORGANIZATION_ID` | 与 API 密钥一起 | — | Cosmos Pay 在合作方处的组织：卖家账户是其下的商户 |
| `KOYWE_MERCHANT_ID` | 资金池模式需要 | — | Cosmos Pay 自己的商户，仅在 `KOYWE_POOLED_ENABLED` 时使用 |
| `KOYWE_WEBHOOK_SECRET` | 与 API 密钥一起 | — | 注册 webhook 端点时使用的密钥（32 个字符或以上）；投递用它验证。必须与沙盒的不同 |
| `KOYWE_SANDBOX_API_URL` | 否 | `https://api-sandbox.koywe.com` | 合作方的沙盒（`testnet` 网络的收款） |
| `KOYWE_SANDBOX_API_KEY`, `KOYWE_SANDBOX_SECRET`, `KOYWE_SANDBOX_ORGANIZATION_ID`, `KOYWE_SANDBOX_MERCHANT_ID`, `KOYWE_SANDBOX_WEBHOOK_SECRET` | 测试网银行转账需要 | — | 沙盒的同一组变量 |
| `KOYWE_SANDBOX_NETWORK` | 否 | `POLYGON` | 沙盒兑换每笔测试收款的网络：`ETHEREUM`、`POLYGON`、`BASE` 或 `BSC` |
| `KOYWE_SANDBOX_TOKEN` | 否 | `USDT` | 兑换成的代币：`USDC` 或 `USDT`（`BSC` 上仅 `USDT`） |
| `KOYWE_POOLED_ENABLED` | 否 | `false` | 让 Cosmos Pay 的商户承接没有获批账户的卖家的收款（资金经过 Cosmos Pay 的账户） |
| `KOYWE_DOCUMENT_PEPPER` | 银行转账需要 | — | 对付款方证件做哈希的密钥（32 个字符或以上）。没有它就不提供任何银行转账。存在未结转账时切勿更改 |
| `KOYWE_ACCOUNT_HOLDER` | 否 | — | 资金池账户显示的户名 |
| `KOYWE_ALIAS`, `KOYWE_CVU` | 否 | — | 替换资金池账户的别名和 CVU（22 位） |
| `KOYWE_MIN_ARS`, `KOYWE_MAX_ARS` | 否 | `1000`, `5000000` | 收款可通过银行转账要求的金额范围 |
| `MANTECA_API_URL` | 否 | `https://api.manteca.dev` | 区域支付合作方的生产 API（`public` 网络） |
| `MANTECA_API_KEY` | 主网本地支付需要 | — | 合作方的 API 密钥，作用于整个账户：只放在服务器上。与 `MANTECA_WEBHOOK_SECRET` 一起开启主网本地支付。必须与沙箱的不同 |
| `MANTECA_WEBHOOK_SECRET` | 与 API 密钥一起 | — | 在合作方处为其 webhook 登记的密钥（32 个字符或以上）。必须与沙箱的不同 |
| `MANTECA_SANDBOX_API_URL` | 否 | `https://sandbox.manteca.dev` | 合作方的沙箱（`testnet` 网络；不涉及真实资金） |
| `MANTECA_SANDBOX_API_KEY`, `MANTECA_SANDBOX_WEBHOOK_SECRET` | 测试网本地支付需要 | — | 沙箱的同一对 |
| `TRUSTLESS_WORK_API_KEY_TESTNET` | 测试网上的受保护付款需要 | — | Trustless Work 的测试网 API key（供 `dev` key 使用）。仅当 `PLUGINS_ENABLED` 包含 `trustless-work` 时路由才存在；没有该 key 时，它们在测试网上返回 `503 misconfigured`。需要同时设置 `TRUSTLESS_WORK_PLATFORM_SECRET_TESTNET` |
| `TRUSTLESS_WORK_BASE_URL_TESTNET` | 否 | `https://dev.api.trustlesswork.com` | 测试网的 Trustless Work V1 API |
| `TRUSTLESS_WORK_PLATFORM_SECRET_TESTNET` | 与 API key 一起 | — | Cosmos Pay 的平台账户（S...）：为部署和平台发起的争议签名，支付其 XLM，并接收平台手续费。必须信任 USDC。这是热密钥：请归集其上的手续费 |
| `TRUSTLESS_WORK_RESOLVER_SECRET_TESTNET` | `REFUND_BUYER` / `RELEASE_MERCHANT` 需要 | — | 自动争议裁决方（S...）。未设置时，这些策略在创建时返回 `503 misconfigured`。必须与平台密钥不同 |
| `TRUSTLESS_WORK_OPS_RESOLVER_TESTNET` | `MANUAL_REVIEW` 需要 | — | 运维裁决方的地址（G...），在钱包中签名。未设置时，`MANUAL_REVIEW` 在创建时返回 `503 misconfigured`。必须与上述两个密钥都不同 |
| `TRUSTLESS_WORK_DEPLOYER_CONTRACT_TESTNET` | 否 | — | 固定值（pin）：部署必须调用这个 Trustless Work 部署合约（C...）。未设置时，每次部署都会把它记录到日志 |
| `TRUSTLESS_WORK_CONTRACT_WASM_HASH_TESTNET` | 否 | — | 固定值（pin）：部署必须安装这个合约 wasm（64 个 hex 字符）。未设置时，每次部署都会把它记录到日志 |
| `TRUSTLESS_WORK_*_MAINNET` | 否 | — | 供 `prod` key 使用的同一组变量（`_API_KEY`、默认值为 `https://api.trustlesswork.com` 的 `_BASE_URL`、`_PLATFORM_SECRET`、`_RESOLVER_SECRET`、`_OPS_RESOLVER`、`_DEPLOYER_CONTRACT`、`_CONTRACT_WASM_HASH`） |
| `TRUSTLESS_WORK_PLATFORM_FEE_BPS` | 否 | `165` | Cosmos Pay 对受保护付款收取的手续费，单位为基点；Trustless Work 另加其固定的 30（合计 1.95%）。修改后只对之后创建的付款生效 |
| `TRUSTLESS_WORK_TIMEOUT_MS` | 否 | `30000` | 单次 Trustless Work 调用的时间预算（ms） |
| `TRUSTLESS_WORK_MAX_FEE_STROOPS` | 否 | `20000000` | 一笔受保护付款交易最多可向签名者收取的费用，包含费与 Soroban 资源费合计（stroops）；超过时构建以 `502 provider_error` 拒绝。即 2 XLM，供部署使用 |
| `PLUGINS_ENABLED` | 否 | — | 本部署提供的插件 slug，逗号分隔：`plugins/` 中的沙箱插件，以及原生插件 `blindpay`、`defindex`、`eldorado` 和 `trustless-work`。为空则不提供任何插件；未列出的插件永远不会被加载 |
| `PLUGINS_SECRET` | 当已启用的插件有 secret 设置时 | — | 封存插件安装的 secret 设置（至少 32 个字符）。更改它会使所有已存储的插件 secret 无法读取 |
| `PLUGINS_TRUSTED_KEYS` | 否 | — | 除 Cosmos Pay 支持团队之外，其插件可在此运行的签名者：逗号分隔的 `<keyId>:<base64url Ed25519 公钥>`。由其他人签名、或签名后被修改的插件会使启动失败 |
| `PLUGINS_ALLOW_UNSIGNED` | 否 | `false` | 运行没有 `signature.json` 的插件，用于在本地编写插件。仅在 `NODE_ENV` 设为 `development` 或 `test` 且 `STELLAR_NETWORK` 不是 `public` 时接受 |
| `KYC_REDIRECT_URL_WHITELIST` | 否 | — | 按消费者划分的 KYC 重定向主机白名单 |
| `WALLET_AUTH_AUTHENTIK_API_TOKEN` | 应用使用自己的 Google / GitHub 时 | — | 一个有权管理 sources、flows 和 stages 的 Authentik API token。有了它，钱包应用保存的 OAuth 客户端会成为只属于该应用的 Authentik source（`PUT /v1/wallet-apps/{id}/oauth/{method}`）。需要 `WALLET_AUTH_OIDC_ISSUER`（Authentik 的 API 位于它的 origin 上），在恢复服务器上会被拒绝。未设置时，保存客户端返回 `503 misconfigured`，应用只使用本部署的 Google 和 GitHub sources |
| `WALLET_AUTH_RETURN_URLS` | 否 | — | 以逗号分隔的应用 URL，钱包登录回调可以重定向到这些地址（`POST /v1/wallet/auth/oauth/authorize` 的 `returnTo`）：自定义 scheme、universal/app link，或 `http://127.0.0.1/…`（任意端口）。精确匹配；回环地址之外的纯 http、带 query 或使用 `javascript:`/`data:`/`file:` 的条目在启动时被拒绝。未设置时，每个回调都渲染页面，`returnTo` 返回 `400 wallet_return_url_not_allowed` |
| `WALLET_AUTH_SIGNERS_HORIZON_URL` | 否 | `STELLAR_NETWORK` 的 Horizon | 列出谁可以为账户签名；当已恢复的钱包用替换其主密钥的密钥签名时读取。必须是钱包所在的账本：其他账本返回 404，登录结果为 `400 wallet_signature_invalid` |
| `WALLET_RECOVERY_SPONSOR_NETWORK_PASSPHRASE` | 否 | `STELLAR_NETWORK` 的 passphrase | 赞助的恢复设置（`POST /v1/wallet/recovery/setup`）所针对的网络 |
| `WALLET_RECOVERY_SPONSOR_HORIZON_URL` | 否 | `STELLAR_NETWORK` 的 Horizon | 赞助的恢复设置读取账户所用的 Horizon |
| `RATE_LIMIT_ENABLED` | 否 | `true` | 对花费 XLM 的路由按地址设置上限。事故开关 |
| `RATE_LIMIT_PRUNE_INTERVAL_MS` | 否 | `600000` | 计数器窗口清理间隔（ms，最小 1000） |
| `ZK_PAYMENTS_TESTNET_TOKEN` | 在测试网上启用隐私支付时 | 无 | Cosmos Pay 在测试网上的保密代币（C...）。设置它即为 `dev` key 开启隐私支付；设置后，该组中除 `_RPC_URL` 之外的其他变量在启动时都是必需的 |
| `ZK_PAYMENTS_TESTNET_AUDITOR_REGISTRY` | 与代币一起 | 无 | 在 id 0 下持有 Cosmos Pay 密钥的审计方注册表（C...） |
| `ZK_PAYMENTS_TESTNET_VERIFIER` | 与代币一起 | 无 | 代币用来校验证明的 UltraHonk 验证器注册表（C...） |
| `ZK_PAYMENTS_TESTNET_AUDITOR_SECRET` | 与代币一起 | 无 | 审计方标量 `k`（64 个 hex 字符）：代币上的每个保密金额都能用它解密。其敏感程度与网关密钥相当；绝不能放进仓库 |
| `ZK_PAYMENTS_TESTNET_FEE_ACCOUNT` | 与代币一起 | 无 | 0.18% 佣金转入的账户（G...），已在代币上注册 |
| `ZK_PAYMENTS_TESTNET_DEPLOYED_LEDGER` | 与代币一起 | 无 | 代币部署时所在的账本，钱包从这里开始重放其余额 |
| `ZK_PAYMENTS_TESTNET_RPC_URL` | 否 | `https://soroban-testnet.stellar.org` | 隐私支付读取链上数据所用的 Soroban RPC；使用前会检查其网络 passphrase |
| `ZK_PAYMENTS_MAINNET_*` | 否 | 无 | 供 `prod` key 使用的同一组变量（`_TOKEN`、`_AUDITOR_REGISTRY`、`_VERIFIER`、`_AUDITOR_SECRET`、`_FEE_ACCOUNT`、`_DEPLOYED_LEDGER`、`_RPC_URL`）。未设置时，主网上的隐私支付处于关闭状态。`_RPC_URL` 在主网上没有默认值，随该组变量一起为必需 |

旧版的 `STELLAR_HORIZON_URL` 会在启动时被拒绝——请改用 `STELLAR_HORIZON_URL_PUBLIC` / `STELLAR_HORIZON_URL_TESTNET`。

## 快速开始

```bash
cp .env.example .env          # set DATABASE_URL and a strong APISIX_GATEWAY_SECRET
npm install
npm run db:generate           # prisma generate
npm run db:migrate            # create the schema (needs a running Postgres)
npm run start:dev
```

生成密钥：

```bash
openssl rand -hex 32
```

运行与 CI 相同的检查（无需数据库——Prisma 已被 mock）：

```bash
npm run lint
npm test                 # unit suites (src/**/*.spec.ts)
npm run test:e2e         # e2e suites (test/*.e2e-spec.ts)
npm run openapi:check    # the committed contract matches the controllers
npm run readme:check     # the seven READMEs match in structure and list every route
```

## APISIX 路由配置

开发者平台的路由辅助工具（`paydev/src/utils/apisix.ts`）已经会把 `Authorization: Bearer <token>` 转换为 `apikey` 请求头、校验 `key-auth`，并在代理之前剥离凭证。要把某个路由指向本服务，请在 `proxy-rewrite` 插件中添加**网关密钥注入**，使该请求头到达这里——并移除客户端提供的任何副本：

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

`key-auth` 在认证成功后会把 `X-Consumer-Username` / `X-Credential-Identifier` 转发给上游，并覆盖客户端提供的任何副本，guard 正是依赖这一点。

> **移除列表是一项安全控制，而且无法在本仓库中验证。** 本服务对列表中的每个请求头都照单全收；`X-Gateway-Secret` 只能证明请求经过了网关，而不能证明这些值是可信的。每当添加或复制路由时都要审查这个列表。`X-Cosmos-Internal` 已不再依赖它——服务会验证以网关密钥为键的 MAC——但每个 `X-Consumer-*` 请求头仍然依赖它，一个转发客户端副本的路由会让客户端冒充任意消费者。请让服务位于私有网络中，使 APISIX 成为唯一入口；共享密钥是第二层防护，而不是唯一的一层。
>
> 在生产环境中，缺少 `X-Plan-Swap-Fee-Bps` 会返回 `503`，而不是回退到环境变量的默认值。
