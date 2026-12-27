# Changelog

All notable changes to the Cosmos Pay Community Server are documented here.
Generated from [Conventional Commits](https://www.conventionalcommits.org) by [git-cliff](https://git-cliff.org).
## [1.24.3] - 2026-12-27

### Dependencies
- Move to Nodemailer 11 and drop the unused ts-loader (8ae777e)

## [1.24.2] - 2026-12-26

### Bug Fixes
- Refuse an amount Stellar cannot carry with a 400 (efcbe50)

### Documentation
- Record the refused Stellar amounts in the upgrade notes (1f19040)

## [1.24.1] - 2026-12-26

### Bug Fixes
- Sign out of Authentik before a wallet source sign-in (fd7dc17)
- Patch axios and mysql2, send Dependabot to dev (aaaf7e8)

### Miscellaneous
- Bump the minor-and-patch group across 1 directory with 18 updates (ddd1230)

## [1.24.0] - 2026-12-17

### Features
- Name a sign-in's app for the provider's pages (5e91e10)

## [1.23.0] - 2026-12-16

### Features
- Show the app's logo in the sign-in email from its own origin (4dc8771)
- Mail an app's logo only from a domain that proves the app (7ddc1fa)

## [1.22.0] - 2026-12-16

### Features
- Isolated apps on every payment network (a34aed4)

## [1.21.2] - 2026-12-16

### Miscellaneous
- Bump the minor-and-patch group with 8 updates (0361f88)
- Bump helmet from 8.3.0 to 9.0.0 (05bc6b3)

## [1.21.1] - 2026-12-14

### Documentation
- Correct stale route descriptions (c4c5845)

## [1.21.0] - 2026-12-10

### Features
- Record a wallet's signed addresses on every chain (4fe914b)
- Daily platform figures and the console's monthly and yearly summaries (3c478d4)

## [1.20.0] - 2026-12-08

### Features
- GET /v1/explorer/account for Cosmos Explorer sign-ins (5f32deb)
- Send USDC out of Stellar through the USDC bridge (3644bd5)
- Charge a chained route's commission once (0b635f7)

### Bug Fixes
- Bind the relay's bridge and last leg into one route (dc9f338)

### Miscellaneous
- Bump the minor-and-patch group across 1 directory with 11 updates (dc860ad)

### Testing
- Expect the lookup in the Cosmos realm (caf9c42)

## [1.19.0] - 2026-12-07

### Features
- Sign-in and wallets for developers' own users (d57468c)
- New Cosmos email design for wallet codes, recovery and receipts (02592d8)

### Bug Fixes
- Register the app sign-in answer as a spec schema (cc89ef6)
- Bump cross-spawn to 7.1.2 (314c61a)

### Refactor
- Send through SMTP only, drop the Resend API (9c7bb59)

### Dependencies
- Cross-spawn 7.1.2 and minimatch 11.0.10 for new advisories (c91f8fc)

## [1.18.0] - 2026-12-03

### Features
- Checkout sessions, one purchase paid every way the merchant can be paid (#179) (8370520)

## [1.17.0] - 2026-12-03

### Features
- Manteca native plugin, identity verification first (#174) (602342c)
- Purchases and sales of stablecoins (Manteca ramps) (#175) (98efd8b)
- Pay merchants' local QR codes from the stablecoin (#176) (acaedfe)
- Local bank accounts in local money (CVU, PIX, CLABE, Bre-B) (#177) (449206a)

### Bug Fixes
- Bump cross-spawn to 7.1.2 (GHSA-ghv9-86vm-4v8m) (#178) (34f908b)

## [1.16.0] - 2026-11-25

### Features
- Charge with a QR in local money through the P2P marketplace (f71ba76)
- Payment request rails extension point (b6b2cce)
- Payment methods, processing status and paidMethod on QR charges (e0a76d1)
- QR charges paid by bank transfer (native plugin koywe) (b517df1)
- Bank transfer webhook registration and sandbox deposit (ec92609)
- Personal-data mode for upstream JSON calls (5cdb43d)
- Marketplace API client for paying from the payer's page (098a324)
- CBU/CVU check digits (da6c53d)
- Settle direct orders and reopen on their cancellation (c9df877)
- Pay an ARS charge from the payer's page (P2P direct) (e119726)
- Payment links on every network, paid from any network (4440965)
- Open amounts, merchant fees, route minimums, payer receipts and per-link limits (576d969)
- Settle deposit-network links on test networks in a sandbox (8ce142c)
- Settle payment links on the XRP Ledger testnet (1ac60ce)
- Settle payment links on the Sui testnet (226816b)
- Settle payment links on the NEAR testnet (90a38b5)
- Settle payment links on the Aptos testnet (3ee38ab)
- Settle payment links natively on Circle's Arc (1c66a4a)

### Bug Fixes
- Pay a request only in its own currency (306e916)
- Cap open deposits per client, atomically (bd72a2c)
- Keep a per-link ceiling beside the per-client cap (e046316)
- A refilling per-link creation budget, not a link cap (414e239)
- Bind the payer email to its client, bound receipts, keep deposits on their tier (a473851)
- One payer email per checkout session, never per link (24959fa)
- Only a proof decides who gets the receipt and the customer link (d9eaa94)
- Late or shared proofs do not count for the receipt (64588aa)
- Fail closed without the chain time, one margin for proofs (5cbe1fb)
- No chain time for a forwarder sweep, and never a forward as proof (fd77bc5)
- Say why Starknet is not settled yet (dfdb193)
- Stop settling on Scroll, whose test network was shut down (ef2bff6)
- Never order one bank transfer deposit twice after a crash (f311b1d)
- Default payment request methods to p2p in the migration (53b63fd)
- Read a blank KOYWE_MIN_ARS or KOYWE_MAX_ARS as unset (405f14d)
- Answer bank transfer instructions 200 for every document (853f583)
- Settle direct orders on read, budget sign-ins, expire processing (fd282f7)
- Patch effect, minimatch and glob; in-range updates (596b0de)
- A registered account no longer proves who paid (c84bdf9)
- A reverted EVM transaction never fails an intent (9b52c64)
- Refuse Arc links without deposit addresses, harden the relayer (94d298c)

### Refactor
- Move the CUIT check digit to the core (651ad8c)
- Settle through one ledger per kind of test network (c074899)

### Documentation
- The XRP Ledger, NEAR, Sui and Aptos test networks, and Scroll's shutdown (db04d9f)

### Testing
- A sandbox deposit is stored as testnet and followed by the sandbox observer alone (6feb7ae)
- Deposits belong to a checkout session in the settler's fixture (47ff43b)
- Always change the character the tamper test flips (ab72cb4)
- A production key's catalog reports Arc unavailable without its relayer (6276b07)

## [1.15.1] - 2026-11-11

### Bug Fixes
- Scope by-id reads and writes to the key's network in every module (9de606f)

## [1.15.0] - 2026-11-11

### Features
- Let wallets without an account buy and sell (744b419)

### Bug Fixes
- Scope by-id reads and writes to the key's network (f122fdf)

## [1.14.0] - 2026-11-11

### Features
- Never name a provider in what a client receives (5bbd75a)

### Bug Fixes
- Describe every service by what it does, never by its provider (a5a7c65)
- Drop a stray "Flow" from the swap quote description (7d8ccd7)

### Documentation
- A client never reads a provider's name (ddf8515)

## [1.13.1] - 2026-11-09

### Bug Fixes
- Charge no commission to the fee wallet itself (30d87d1)

## [1.13.0] - 2026-11-08

### Features
- Submit a Monad swap by the hash of the transaction its wallet sent (9fb1eb5)

### Documentation
- Brand banner (9328d9a)

## [1.12.1] - 2026-11-08

### Miscellaneous
- Bump the minor-and-patch group with 9 updates (00a6e61)

## [1.12.0] - 2026-11-06

### Features
- Each token's logo as the marketplace lists it (1f56bda)
- Flag each network's main assets in the token list (ebb3568)

## [1.11.0] - 2026-11-06

### Features
- Buy stablecoins with local money through P2P sellers (585ae30)
- Sell stablecoins for local money to P2P buyers (4b4a1af)
- Trade every token on every chain the P2P marketplace lists (65cfed0)
- Each network's main assets first in its token list (6c5047b)

## [1.10.0] - 2026-11-03

### Features
- Preinstall Sub Rosa and harden the plugin runtime (030d0f1)
- Approve Sub Rosa 0.2.0; rotate the support signing key (198d159)

### Bug Fixes
- Wider review-text rule; a per-consumer share for events (e7334cf)
- Bound the bridge on arrival; DB share; explicit dev env for unsigned (72cd03c)
- Re-check the invocation when a queued database call runs (bf14a32)

## [1.9.0] - 2026-11-03

### Features
- Protected payments on Trustless Work V1 (2d95d78)

### Bug Fixes
- Require the deploy pins on mainnet (da08589)

### Refactor
- Share the Soroban envelope checks between plugins (1d450f1)

## [1.8.6] - 2026-11-02

### Documentation
- Fix descriptions that contradict the code (4f6d632)

## [1.8.5] - 2026-11-01

### Documentation
- Describe every component schema and property (69a3c57)

## [1.8.4] - 2026-11-01

### Documentation
- Describe what the API covers across Stellar, Solana and Monad (85d00e8)

## [1.8.3] - 2026-11-01

### Bug Fixes
- Relay only transactions this service built, close DeFindex to the public key (36cb2b3)
- Refuse built envelopes that carry more than the requested call (29d45a6)

## [1.8.2] - 2026-11-01

### Documentation
- Describe every operation and say who may call it (80a735c)

## [1.8.1] - 2026-11-01

### Miscellaneous
- Bump the minor-and-patch group with 2 updates (d4de550)

## [1.8.0] - 2026-10-31

### Features
- Authentik sources, emailed sign-in link and device binding (20c2f3b)
- Move a wallet between devices with a QR and a 5-digit code (d19e469)

### Testing
- The callback page's one script is the close script its CSP allows (7f66bdc)

### Dependencies
- Bump @nestjs/swagger to 12.0.5 and @stellar/stellar-sdk to 17.4.0; keep solc pinned (f1ed552)

## [1.7.0] - 2026-10-27

### Features
- Public read of one payment intent for hosted checkout (33bf544)
- Let merchants choose the hosted checkout design (04b5c9a)
- Filter the list by creation date (b57e64a)
- Add the summary series endpoint and a local swap commission waiver (a7e3ee1)
- Reach every NEAR Intents network the service can validate (794848e)
- Count swaps, liquidity and webhooks in the summary series (af1d230)
- Accept an account on Stellar, Solana or Monad (44a404a)
- Confidential payments on Cosmos Pay's own confidential token (41ea04c)
- Add the missing trustline to the swap the source signs (2f3f2c9)
- Send USDT0 from Stellar to EVM networks through LayerZero's OFT (0434ee2)
- Per-bucket liquidity and webhooks, and USDT0 as a swap kind in the series (9bd7f72)
- The settled volume in USD on the summary and the series (adf3323)
- Private payments in the dashboard series (bf8c480)
- An organization's own fee on Stellar and cross-chain swaps (ea2797a)
- Stellar payment links, with the payer's envelope built on demand (590aafa)
- Solana payment links, as a Solana Pay transaction request (1d074f5)
- Monad payment links, paid by a new PaymentSplitForwarder (f79b906)
- Merchant fee on Solana swaps (ddfd5b6)
- Merchant fee on private payments (f79fdf1)
- Merchant fee on deposits and withdrawals (4ddaed7)
- Merchant fee on Monad swaps through MerchantFeeSwapRouter (b9a68ba)
- Merchant fee on USDT0 transfers through a Soroban wrapper (1e1b2ed)
- Charge the plan commission through the fee wrapper (7a6d46e)
- A customer holds wallets on several chains (ed516bc)
- Private payments at 0.18%, the community swap rate at 65 bps (207929e)
- When the checkout last saw a payment link; swaps' settled volume in USD (b695dd6)
- Hosted checkout reports the payer's wallet (18b4ef7)

### Bug Fixes
- Re-bake wallet consumers' swap fee at boot (4d49011)
- Refuse oversized base58 and address input before decoding (601262c)
- Per-record read tokens for what the shared public key creates (9cb4183)
- Keep swap submit and cross-chain deposit working for older wallets (f262dc1)
- Scope every list to the network the key targets (082cbef)
- Rank settlement rivals on what the destination receives (ad2c783)
- List only the assets NEAR Intents still trades (d1dc5a5)
- Clear the production dependency audit (960af20)
- Write checkoutSeenAt in UTC (8fb5b2d)

### Miscellaneous
- Drop the em dash from every message the server sends (cb4c2e8)
- Keep local runs and tests off every core (04c21d1)

### Performance
- Cache the dashboard reads and keep NEAR Intents' token list warm (3de7fc0)

### Documentation
- Note that a missing commission recipient is never a free swap (1d122fd)
- Call them private payments wherever a person reads (36cb9dc)
- Use the dashboard's term for private payments (d28752c)
- One colon per sentence in the submit routes' error notes (872a0df)
- Pass the wrapper's contract ids through shell variables (c17bad3)

### Testing
- Follow the private payment rate and the swaps' settled volume (a0fd168)

### Dependencies
- Bump the minor-and-patch group (18 updates) (791f8f9)

## [1.6.0] - 2026-10-07

### Features
- Wallet accounts pay the community plan's new 0.5% swap rate (c359841)

## [1.5.2] - 2026-10-07

### Features
- Add endpoint to list all shares for a proven inbox (8844eb5)
- Update CLAUDE.md with new commands and improve wallet-auth documentation (dd95b2a)
- Add 503 response for upstream unavailability and implement ApiUpstream decorator (2bc86cb)
- Update asset registry with new stablecoins and improve test coverage (adb8aac)

### Bug Fixes
- Require a gateway-secret MAC as the console marker (c3658b5)
- Check the ledger before recording a rejected relay as FAILED (4167030)
- Validate receiver country, date, ownership and website formats (70d97e4)
- Read admin receivers, payins and payouts through an allowlist (17a209b)
- Validate admin list query strings with DTOs (ac3dd8c)
- Record payins and payouts before the provider call, and notify a completion once (11722a7)
- Settle each transaction once across tenants, guard delete (3c7054b)
- Settle a payment on the oldest intent it pays (7f3bd8e)
- Stop counting EXPIRED intents as settlement rivals (5a5c214)
- Never refuse a settlement on a count of rivals (25a8fa7)
- Honour the ToS cooldown override only for a verified console call (0d17b5a)
- Patch proxy-addr and smol-toml advisories (9bf4499)

### Miscellaneous
- Check out Solidity sources with LF on every platform (f7e9580)

### Refactor
- Remove tsc-alias and implement alias checks in build process (d34b85a)

### Documentation
- Document the MAC console marker in all seven READMEs (ca81573)
- Say the request-log flag needs a verified marker; tidy the ops snippet (e211ef9)

## [1.5.1] - 2026-10-04

### Dependencies
- Apply Dependabot minor-and-patch bumps (#103) (8db50b4)

## [1.5.0] - 2026-10-04

### Features
- Implement plugin architecture with controller, module, and SDK (9f0a323)
- Implement plugin sandboxing with isolated-vm for enhanced security (09ebd25)
- Implement Defindex module, service, and DTOs (ee8e0a5)
- Enhance multi-chain support with address validation and signature handling (a28e0f0)
- Add EVM deposit address handling and forwarding logic (2e4edca)
- Implement public key retrieval endpoint with caching (42cc2ec)
- Remove ConsoleOnlyGuard implementation and tests (bde1801)
- Implement alias recovery email functionality (1af3929)
- Implement at-rest encryption for wallet backups using AES-256-GCM (1a516d7)
- Add Solana and Monad swap venues with comprehensive tests (4d27fd2)
- Add endpoints and functionality for chain swaps and cross-chain swaps in admin service (0d1f22d)
- Implement recovery shares functionality (9d7bfe8)
- Enable running multiple local instances with shared configuration (2da2a41)
- Support multiple ledgers in recovery service (c2c369a)

### Dependencies
- Apply Dependabot minor-and-patch bumps and patch fast-uri (95eadcb)

## [1.4.0] - 2026-09-27

### Features
- Add DeFindex gateway API (d5559ea)
- Add Swagger tests and enhance OpenAPI documentation (68cdd89)
- Add AGENTS.md with repository conventions and guidelines (afb37ec)
- Serve the wallet's own sign-in from the community server (3abb392)
- Add support for Authentik as an OIDC provider (c47422a)
- Implement SEP-30 security scheme for account routes in OpenAPI (0811412)
- Handle unverified emails in Authentik sign-in flow (c9490ad)
- Implement max_age for Authentik sign-in flow to enhance security (8c055bc)
- Implement v3 backup box structure supporting password and passkey slots (d446d02)
- Implement return URL handling for wallet authentication (0424ad2)

### Bug Fixes
- Make payment execution idempotent (a459067)
- Reject expired quotes (c4ab364)
- Match the wire contract the wallet actually sends (ae3ec36)
- Make dev CI green again (lint + wallet-auth e2e) (f4bf2a3)
- Fit quote expiry into dev's error contract (c4dad32)
- Return the execution key from the quote check (11d19c8)
- Serve the routes at /v1/defindex and pin the wiring (be576b2)

### Miscellaneous
- Bump dotenv from 17.4.2 to 18.0.3 (b97c5d8)
- Bump the minor-and-patch group with 15 updates (cb795ec)
- Sync package-lock with dev (d7ac10c)

### Refactor
- Send the display name to the provisioner (813b069)
- Keep the console legs inside the wallet namespace (1a93099)
- Remove PollarWalletsService and related e2e tests (c7b80cc)
- Remove Pollar references and related code (e68b6ed)

### Dependencies
- Update dependencies and actions to latest (7539e51)

## [1.3.1] - 2026-09-20

### Miscellaneous
- Bump the minor-and-patch group with 12 updates (f2c8de7)

## [1.3.0] - 2026-09-16

### Features
- Add end-to-end tests for payment intents txHash handling (8013ca0)
- Update API documentation for receiver updates with elevated key requirements (04147e5)
- Enhance OAuth session handling and user registration (2b19c55)
- Implement stored envelope handling for Stellar transactions (876a46b)

## [1.2.0] - 2026-09-15

### Features
- Enhance wallet ownership verification and provisioning logic (8a8e7d5)
- Implement SignedTransactionRelay service for relaying signed transactions (d28299c)
- Add unit tests for Blindpay webhooks controller (9792312)

### Refactor
- Eliminar archivos de evidencia obsoletos relacionados con la lista blanca de URL de redirección KYC (dab0dd0)
- Replace $transaction with Promise.all for improved performance and consistency (878ad1e)

## [1.1.1] - 2026-09-13

### Refactor
- Remove admin credentials and switch to console-based authorization (ad028aa)
- Remove deprecated admin API credentials section from .env.example (2ac9abd)

## [1.1.0] - 2026-09-10

### Features
- Implement aliases service with challenge and recovery mechanisms (f80ba5b)

### Bug Fixes
- Update js-yaml to version 4.3.2 for improved stability (1c0631b)
- Resolve smol-toml to 1.8.0 to clear a DoS advisory (feb6334)

## [1.0.0] - 2026-09-09

### Features
- Update Pollar bridge callback URL with gateway entry prefix and API key requirements (f8bb53f)
- Implement wallet provisioning for both Stellar networks (49c2d6b)
- Implement activity event ingestion and querying (666451a)
- Implement asset registry and public API for Stellar assets (960c7e3)
- Upgrade to NestJS 12 and TypeScript 6, raising Node to 24.9 (5f9f971)

### Bug Fixes
- Raise the multer override to ^2.3.0 to clear four advisories (7608388)

### Refactor
- Drop `baseUrl` and make the path aliases relative (bd1932b)

### Dependencies
- Bump globals to 17.12.0 and jest to 30.5.1 (edd32cc)
- Bump @types/node, eslint and typescript-eslint (72fbcda)

## [0.2.0] - 2026-09-03

### Features
- Enhance webhook endpoint management and delivery logging (4513ac8)
- Introduce asset resolution and memo handling utilities (a1e02f6)
- Add Pollar integration for wallet management and user registration (f2481ea)
- Add rate limiting for Pollar OAuth routes and configuration (f2f9112)

### Bug Fixes
- Update APISIX_GATEWAY_SECRET placeholder to meet length requirement for CI (5ccc61d)

### Refactor
- Update import paths to use absolute imports for better readability and maintainability (5f8e604)

## [0.1.5] - 2026-08-30

### Bug Fixes
- Migrate to @stellar/stellar-sdk 17 (Uint8Array hashes + ESM dep) (#70) (ce1f48e)

## [0.1.4] - 2026-08-30

### Bug Fixes
- Paginate exact per-asset totals (#68) (2128f62)

### Testing
- Cover tenant scoping and ToS safeguards (#69) (d67139f)

## [0.1.3] - 2026-08-30

### Bug Fixes
- Persist real status code via request-log middleware (issue #23) (#67) (bfcb3f3)

### Miscellaneous
- Bump the minor-and-patch group with 10 updates (#64) (abebf37)

## [0.1.2] - 2026-08-30

### Features
- Durable Postgres retry queue so deliveries survive restarts (75bdf1d)

### Bug Fixes
- Reject unsigned XDRs that would fail on-chain (a957f23)
- Pre-flight fee-wallet existence for native XLM fees (ce29e8d)
- Drop leftover merge junk that broke nest build (10b96fc)
- Expose tick and isRunning for the existing spec (3d39d87)
- Credit path payments and create_account on-chain (012ec76)
- Stabilize mismatch reason and document open amounts (4feacac)
- Main vuelve a compilar (#66) (75d827b)

## [0.1.1] - 2026-08-26

### Bug Fixes
- SQL aggregation and stroops precision (#21) (eb9c291)
- Rebase onto upstream main and repair broken observer merge (6d74ff1)
- Stabilize health YAML anchors for CI openapi:check (503ebea)
- Consume in-flight withdraws in cost basis (8a117ce)
- Restore tick() so CI can compile (047e9e2)
- Serialize withdraw cost basis with a Postgres advisory lock (f4dd289)
- Emit and QR after withdraw transaction commits (e4a2439)

### Refactor
- Avoid Number() in asInt helper (1ffdf24)

### Documentation
- Add EXPLAIN query for index verification (b4a1dec)

### Testing
- Cover QueryAnalyticsDto validation (from=hola → 400) (b2d2ab9)

## [0.1.0] - 2026-08-25

### Features
- Overlap signing secrets during rotation (73022f5)

### Bug Fixes
- Repair broken merge of watchdog and expiry safety (e6616dc)
- Stop emitting unstable YAML anchors (61f7885)
- Keep original secret on rapid re-rotation (c3dd3fc)

## [0.0.11] - 2026-08-25

### Bug Fixes
- Add Horizon timeout, retries, and observer watchdog (92b8413)
- Probe only the configured Horizon network (cce7d92)
- Bound findMatchingPayment by time and persist Horizon cursor (387b129)
- Restore settlement-observer after broken #56 merge (902ff0c)
- Key Horizon cursor by intentId (8b58bd8)

## [0.0.10] - 2026-08-25

### Bug Fixes
- Paginate list, fix OpenAPI shape, soft-delete by default (04ab33d)
- Stabilize health YAML anchors for CI openapi:check (a11d529)
- Stop expiring settlements on Horizon blips (576f428)
- Anchor rescue lookback on expiresAt (8b12bfa)

### Miscellaneous
- Regenerate OpenAPI for SWAP_EXPIRED / LIQUIDITY_EXPIRED (947a74e)

## [0.0.9] - 2026-08-24

### Bug Fixes
- La coma que falta en package.json deja main inconstruible (#53) (7d65e48)

## [0.0.8] - 2026-08-24

### Bug Fixes
- Add idempotency and unique txHash to prevent double SWAP_SUCCEEDED (4188907)
- Recover same-key races and mark Idempotency-Key optional in OpenAPI (4778f27)
- Unblock local receiver updates and KYC state transitions (91cb4f4)
- Demote pending_user to pending_review on post-approve edits (8a7f5ae)

## [0.0.7] - 2026-08-23

### Bug Fixes
- Fail fast on misconfigured env vars (#24) (9609260)
- Set swap fee wallet placeholder for openapi:generate (c8e7056)

### Miscellaneous
- Add issue #24 evidence reproducers (c0c2206)
- Sync generated spec after rebase (98d3da8)
- Revert to main spec (platform-neutral) (8798357)

## [0.0.6] - 2026-08-23

### Bug Fixes
- Validate redirect_url against per-consumer whitelist (4b6cfd3)
- Emit one terminal event when observer and submit race (95c26ed)
- Include settlement epoch in terminal event dedup key (0e0bcfc)

### Miscellaneous
- Sync redirect_url descriptions after KYC whitelist DTOs (e455b33)
- Regenerate OpenAPI specs (7d85c44)

## [0.0.5] - 2026-08-23

### Miscellaneous
- Bump the minor-and-patch group across 1 directory with 16 updates (bf54273)

## [0.0.4] - 2026-08-23

### Bug Fixes
- Guard submit/observer so liquidated ops stay SUCCEEDED (94f0f68)

## [0.0.3] - 2026-08-23

### Features
- Implement assertTransition against declared graph (6a55371)
- Single guarded transition with audit trail (4afd6b0)
- Replace plaintext marker with Bearer credentials and roles (1e58407)
- Append-only audit log for every mutating admin action (91f457f)

### Bug Fixes
- Sync contract and prevent drift (#37) (f279f62)
- Atomic mutation+audit transactions and credential warnings (b43d690)
- Restrict outbound delivery targets and disable redirects (ab97611)
- Actualizar overrides vencidos que bloquean el release (d6fca0e)
- Subir @nestjs/swagger en vez de forzar js-yaml por override (77ce263)

### Miscellaneous
- Sync destinationBlocked after main merge (9d282ae)

### Refactor
- Route transactional audit writes through shared helper (6a9d228)

### Documentation
- Tighten OpenAPI transitions response and evidence (1a9c4ec)

### Testing
- Add state-machine graph spec and red matrix suite (1f981f0)
- E2e guards for invalid transitions and history (28f79a9)
- Add auth spec and red AdminGuard suite for #34 (f00f2ac)
- E2e 401/403 matrix per mutator plus audit evidence (f2a140b)

## [0.0.2] - 2026-07-11

### CI/CD
- Add CI, Dependabot, versioning and git-cliff changelog automation (4a82917)
- Provide dummy DATABASE_URL so the CI build passes (fce513b)

### Dependencies
- Update dependencies to latest supported versions (2bfaaf9)


