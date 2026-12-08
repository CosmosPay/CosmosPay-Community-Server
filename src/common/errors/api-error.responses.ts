import {
  type ContentObject,
  type HeadersObject,
  type ResponseObject,
} from '@nestjs/swagger';
import {
  ApiErrorCode,
  reasonPhrase,
  type ApiErrorBody,
  type ApiErrorDetails,
} from '@/common/errors/api-error';
import { API_ERROR_BODY_SCHEMA } from '@/common/errors/api-error.entity';
import { RATE_LIMIT_HEADER } from '@/common/rate-limit.constants';

/**
 * What every documented failure looks like on the wire, one entry per
 * `ApiErrorCode`.
 *
 * The spec used to publish ONE example — a 409 `idempotency_conflict`, carried
 * by the envelope schema's property examples — and attach that schema to every
 * status of every route. So Swagger UI and Postman showed "A swap already
 * exists for this Idempotency-Key" as the sample body of a 401, a 404 and a
 * 500, on routes that have no idempotency at all. Nothing an integrator read
 * there was true except the field names.
 *
 * The table is a `Record<ApiErrorCode, …>` on purpose: it is not optional
 * documentation that may lag behind, it is exhaustive, so adding a code to the
 * enum fails `tsc --noEmit` until the code says what it looks like returned.
 *
 * Messages are the real ones from the throw sites with the interpolated parts
 * filled in — an example that cannot occur is worse than no example at all.
 */
interface ApiErrorCase {
  /**
   * Every status this code can arrive with, the usual one first. One code is
   * not one status: `provider_unavailable` is a 503 from this service's own
   * guards, a 502 when the provider's socket fails, and a 504 when it times
   * out. `apiErrorExample` stamps in the status it is asked for, so a published
   * example always agrees with the response it sits under.
   */
  statuses: readonly number[];
  /** One line, shown in the Swagger UI / Postman example picker. */
  summary: string;
  /** Verbatim from the throw site, with the interpolated parts filled in. */
  message: string | string[];
  /** A path this code is really returned from — the envelope carries one. */
  path: string;
  /**
   * The envelope's `details`, for the few codes that carry them — what the throw
   * site passes, filled in. Absent means the code never carries any.
   */
  details?: ApiErrorDetails;
}

/**
 * Fixed, so regenerating the spec is deterministic and `openapi:check` does not
 * fail on the clock. A real envelope carries `new Date().toISOString()`.
 */
export const API_ERROR_EXAMPLE_TIMESTAMP = '2026-09-01T12:00:00.000Z';

export const API_ERROR_CASES: Readonly<Record<ApiErrorCode, ApiErrorCase>> = {
  // --- authorization -------------------------------------------------------
  [ApiErrorCode.InsufficientScope]: {
    statuses: [403],
    summary: 'The API key does not hold the scope this route requires',
    message: 'This API key is missing the required scope(s): swaps:write',
    path: '/v1/swaps',
  },
  [ApiErrorCode.NoAuthenticatedConsumer]: {
    statuses: [401],
    summary: 'The gateway forwarded no API key identity',
    message: 'No authenticated consumer',
    path: '/v1/swaps',
  },
  [ApiErrorCode.GatewayRequired]: {
    statuses: [403],
    summary: 'The request did not arrive through the APISIX gateway',
    message: 'Request did not originate from the gateway',
    path: '/v1/swaps',
  },
  [ApiErrorCode.AdminConsoleOnly]: {
    statuses: [403],
    summary:
      'The route belongs to the platform console; no API key may call it',
    message: 'This endpoint is reserved for the platform console',
    path: '/v1/admin/summary',
  },

  // --- resources -----------------------------------------------------------
  [ApiErrorCode.NotFound]: {
    statuses: [404],
    summary: 'No such resource, or it belongs to another consumer',
    message: 'Payment intent pi_7Yc3Qn0Kx2 not found',
    path: '/v1/payment-intents/pi_7Yc3Qn0Kx2',
  },
  [ApiErrorCode.ValidationFailed]: {
    statuses: [400],
    summary: 'The body, query or headers failed validation',
    // An array: this is what class-validator produces, and it is the one shape
    // an integrator has to special-case when rendering `message`.
    message: [
      'amount must be a positive decimal string',
      'destination must be a valid Stellar public key',
    ],
    path: '/v1/swaps',
  },
  [ApiErrorCode.PayloadTooLarge]: {
    statuses: [413],
    summary: 'The upload is larger than the route accepts',
    message: 'File too large',
    path: '/v1/kyc/upload',
  },

  // --- idempotency / concurrency -------------------------------------------
  [ApiErrorCode.IdempotencyConflict]: {
    statuses: [409],
    summary: 'This Idempotency-Key was already used for a different request',
    message: 'A swap already exists for this Idempotency-Key',
    path: '/v1/swaps',
  },
  [ApiErrorCode.PayerSessionUnknown]: {
    statuses: [400],
    summary: 'The checkout session is not one of this link',
    message:
      'This checkout session is not known for this payment link: give the email again.',
    path: '/v1/payment-links/cmh4x2k9a0001l70g8v5q3z2w/deposits',
  },
  [ApiErrorCode.OperationInFlight]: {
    statuses: [409],
    summary: 'A conflicting operation is still settling',
    message:
      'A withdrawal from this pool is already in flight for this account. ' +
      'Wait for it to settle or expire before starting another: the ' +
      'commission on a withdrawal depends on the position it leaves behind.',
    path: '/v1/liquidity-pools/withdraw',
  },
  [ApiErrorCode.InvalidStateTransition]: {
    statuses: [400],
    summary: 'The resource cannot move to that state from the one it is in',
    message:
      'txHash cannot be changed on a SUCCEEDED payment intent: the status is ' +
      'terminal',
    path: '/v1/payment-intents/pi_7Yc3Qn0Kx2',
  },

  // --- money / Stellar ------------------------------------------------------
  [ApiErrorCode.SlippageExceeded]: {
    statuses: [400],
    summary: 'The requested slippage is above what this service allows',
    message: 'slippageBps 900 exceeds the maximum allowed (500)',
    path: '/v1/swaps/quote',
  },
  [ApiErrorCode.InsufficientBalance]: {
    statuses: [400],
    summary:
      'The source account cannot cover the amount, or the XLM reserve the transaction needs',
    message:
      'Account GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ ' +
      'holds only 12.5000000 shares of this pool',
    path: '/v1/liquidity-pools/withdraw',
  },
  [ApiErrorCode.NoPathFound]: {
    statuses: [400],
    summary: 'Horizon found no payment path for this pair and amount',
    message: 'No swap path found for this asset pair and amount',
    path: '/v1/swaps/quote',
  },
  [ApiErrorCode.TrustlineMissing]: {
    statuses: [400],
    summary:
      'An account does not trust the asset, and this request cannot add the trustline for it',
    message:
      'Account GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ ' +
      'has no trustline for ' +
      'USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5, so it ' +
      'cannot receive the swap. Only that account can add the trustline, by ' +
      'signing a transaction of its own: ask its owner to add it, then try again.',
    path: '/v1/swaps',
  },
  [ApiErrorCode.InvalidAmount]: {
    statuses: [400],
    summary: 'Not a Stellar amount, or not greater than zero',
    message: 'Deposit amounts must be greater than zero',
    path: '/v1/liquidity-pools/deposit',
  },
  [ApiErrorCode.InvalidMemo]: {
    statuses: [400],
    summary: 'The memo is not the type this route requires',
    message: 'memo must be a MEMO_ID: a numeric uint64',
    path: '/v1/payment-intents/pay',
  },
  [ApiErrorCode.NetworkUnsupported]: {
    statuses: [400],
    summary:
      'Cross-chain swaps settle on mainnet only; a dev key cannot open one',
    message:
      'Cross-chain swaps run on mainnet only: the cross-chain route has no test network. Use a prod API key.',
    path: '/v1/cross-chain-swaps',
  },
  [ApiErrorCode.AssetUnsupported]: {
    statuses: [400],
    summary: 'The cross-chain route cannot swap this asset on the named chain',
    message:
      'The cross-chain route does not support asset "yXLM" on stellar. GET /v1/cross-chain-swaps/assets lists the ones it does.',
    path: '/v1/cross-chain-swaps/quote',
  },
  [ApiErrorCode.MerchantFeeUnsupported]: {
    statuses: [400],
    summary: 'This operation cannot pay a merchant fee yet',
    message:
      'A merchant fee is not available on monad swaps on this deployment: the Monad swap route takes one referrer fee per swap and the plan commission uses it, and this deployment has no merchant fee router configured.',
    path: '/v1/swaps',
  },
  [ApiErrorCode.RouteLegRefused]: {
    statuses: [400, 409],
    summary:
      'routeAfter names no earlier leg of this route that paid the commission',
    message:
      'routeAfter does not name a leg this one continues: the swap must be a finished swap of this account into USDC.',
    path: '/v1/cctp/transfers',
  },
  [ApiErrorCode.TransactionRejected]: {
    statuses: [400],
    summary: 'The submitted transaction does not do what the route needs',
    message:
      'The transaction does not settle this payment intent: the amount paid ' +
      'is below the amount requested',
    path: '/v1/payment-intents/pi_7Yc3Qn0Kx2/validate',
  },
  [ApiErrorCode.TransactionAlreadySettled]: {
    statuses: [409],
    summary: 'That transaction settles another payment intent',
    message:
      'This transaction settles another payment intent. One payment settles ' +
      'at most one intent: the oldest it pays.',
    path: '/v1/payment-intents/pi_7Yc3Qn0Kx2/validate',
  },

  // --- provider / upstream --------------------------------------------------
  [ApiErrorCode.ProviderError]: {
    // 400 when the provider refused the request itself — something the caller
    // can change: BlindPay passes its 4xx through, NEAR Intents' 400s ("amount
    // is too low for bridge") arrive as 400 `provider_error`.
    statuses: [502, 400],
    summary: 'The upstream provider refused the request',
    message: 'The payment provider rejected the request.',
    path: '/v1/onramp/quotes',
  },
  // --- Private payments ---------------------------------------------------------
  [ApiErrorCode.RecipientNotRegistered]: {
    statuses: [400],
    summary:
      "The recipient holds no confidential account on Cosmos Pay's token under auditor 0",
    message:
      'The recipient GCALNQQBXAPZ2WIRSDDBMSTAKCUH5SG6U76YBFLQLIXJTF7FE5AX7AOO is not ' +
      "registered on Cosmos Pay's confidential token. Register it with the " +
      'wallet first, under auditor id 0.',
    path: '/v1/zk-payments',
  },
  [ApiErrorCode.PaymentTransferMismatch]: {
    statuses: [400],
    summary:
      "The payment transaction does not pay this payment's net amount to its recipient",
    message:
      'The payment transaction does not settle this private payment: it is not a ' +
      "confidential transfer of the payment's net amount to its recipient.",
    path: '/v1/zk-checkout/cmh4x2k9a0001l70g8v5q3z2w/confirm',
  },
  [ApiErrorCode.FeeTransferMismatch]: {
    statuses: [400],
    summary:
      "The fee transaction does not pay this payment's commission to the fee account",
    message:
      'The fee transaction does not settle this private payment: it is not a ' +
      'confidential transfer of the commission to the fee account.',
    path: '/v1/zk-checkout/cmh4x2k9a0001l70g8v5q3z2w/confirm',
  },
  [ApiErrorCode.MerchantFeeTransferMismatch]: {
    statuses: [400],
    summary:
      "The merchant fee transaction does not pay this payment's merchant fee to its wallet",
    message:
      'The merchant fee transaction does not settle this private payment: it is ' +
      "not a confidential transfer of the merchant fee to the fee's wallet.",
    path: '/v1/zk-checkout/cmh4x2k9a0001l70g8v5q3z2w/confirm',
  },
  [ApiErrorCode.PayerMismatch]: {
    statuses: [400],
    summary: 'The payment and fee transfers come from different accounts',
    message:
      'The payment and fee transfers must come from the same account; they ' +
      'come from two different ones.',
    path: '/v1/zk-checkout/cmh4x2k9a0001l70g8v5q3z2w/confirm',
  },
  [ApiErrorCode.TransactionNotFound]: {
    statuses: [400],
    summary:
      'No such transaction on the network yet, or it is older than the RPC keeps',
    message:
      'Transaction 5f0e8a1d3c7b9e2f4a6c8d0b1e3f5a7c9d2b4e6f8a0c1d3e5f7a9b2c4d6e8f0a ' +
      'was not found on testnet: it has not closed yet, or it is older than ' +
      'the RPC keeps. Retry in a few seconds.',
    path: '/v1/zk-checkout/cmh4x2k9a0001l70g8v5q3z2w/confirm',
  },
  [ApiErrorCode.Expired]: {
    statuses: [400],
    summary:
      'A transfer of the private payment closed after the payment expired',
    message:
      'The payment transaction closed at 2026-10-25T14:05:12.000Z, after this ' +
      'Private payment expired at 2026-10-25T14:00:00.000Z.',
    path: '/v1/zk-checkout/cmh4x2k9a0001l70g8v5q3z2w/confirm',
  },
  [ApiErrorCode.ProviderUnavailable]: {
    statuses: [503, 502, 504],
    summary: 'The upstream provider could not be reached, or timed out',
    message: 'Could not reach the payment provider.',
    path: '/v1/onramp/quotes',
  },
  [ApiErrorCode.QuoteNotFound]: {
    statuses: [404],
    summary: 'The quote expired, or never existed',
    message: 'Quote not found',
    path: '/v1/onramp/payins',
  },
  [ApiErrorCode.QuoteExpired]: {
    statuses: [400],
    summary: 'The quote is ours and yours, but past its expiry',
    message: 'This fiat partner quote has expired. Request a new quote.',
    path: '/v1/onramp/payins',
  },

  // --- KYC ------------------------------------------------------------------
  [ApiErrorCode.KycStateInvalid]: {
    statuses: [409],
    summary: 'An illegal KYC state transition, not a duplicate request',
    message: "Cannot move receiver from 'approved' to 'pending'",
    path: '/v1/kyc/receivers/rc_4Kd9Wp1Lm3',
  },
  [ApiErrorCode.KycReviewRequired]: {
    statuses: [403],
    summary: 'The change has to be signed off with an elevated (admin) key',
    message:
      'Approving a receiver requires an elevated (admin) key: the KYC review ' +
      'must be signed off by someone other than the key that submitted it.',
    path: '/v1/kyc/receivers/rc_4Kd9Wp1Lm3/approve',
  },
  [ApiErrorCode.AccountDisabled]: {
    statuses: [403],
    summary: 'An operator disabled this fiat account, not a key problem',
    message:
      'This fiat account is disabled. Re-enable it to use onramp/offramp.',
    path: '/v1/onramp/quotes',
  },

  // --- webhooks --------------------------------------------------------------
  [ApiErrorCode.PayloadExpired]: {
    statuses: [409],
    summary: 'The delivery body is past retention and cannot be re-sent',
    message:
      'Delivery wd_8Rt2Vy6Hn4 is past its retention window: the event body ' +
      'was cleared and can no longer be re-sent.',
    path: '/v1/webhooks/we_5Mq0Zb3Jc7/deliveries/wd_8Rt2Vy6Hn4/redeliver',
  },

  // --- throttling -----------------------------------------------------------
  [ApiErrorCode.RateLimited]: {
    statuses: [429],
    summary: 'This route’s budget for this caller is spent',
    message: 'Too many requests. Retry in 42s.',
    path: '/v1/swaps',
  },

  // --- aliases ---------------------------------------------------------------
  [ApiErrorCode.AliasTaken]: {
    statuses: [409],
    summary: 'The handle is already claimed: first claim wins',
    message: 'The alias "alice" is already claimed.',
    path: '/v1/aliases',
  },
  [ApiErrorCode.AliasNameInvalid]: {
    statuses: [400],
    summary: 'Reserved, malformed, or the wrong length',
    message:
      'An alias may use a-z, 0-9 and underscores, and must start and end ' +
      'with a letter or digit.',
    path: '/v1/aliases',
  },
  [ApiErrorCode.AliasChallengeInvalid]: {
    statuses: [400],
    summary:
      'No challenge, expired, already spent, or issued for other details',
    message:
      'The challenge is unknown, expired, already used, or was issued for ' +
      'different details.',
    path: '/v1/aliases',
  },
  [ApiErrorCode.AliasSignatureInvalid]: {
    statuses: [400],
    summary: 'The signature does not verify against the claiming address',
    message:
      'The signature does not verify against the address that is claiming.',
    path: '/v1/aliases',
  },
  [ApiErrorCode.AliasRecoveryInvalid]: {
    statuses: [400],
    summary: 'The recovery token is unknown, expired or already spent',
    message: 'The recovery token is unknown, expired or already used.',
    path: '/v1/aliases/alice/recovery/complete',
  },
  [ApiErrorCode.CustomerWalletTaken]: {
    statuses: [409],
    summary: 'Another of your customers already holds that wallet',
    message:
      'The wallet GCALNQQBXAPZ2WIRSDDBMSTAKCUH5SG6U76YBFLQLIXJTF7FE5AX7AOO (stellar) already belongs to customer clz9xcust00002.',
    path: '/v1/customers/clz9xcust00001/wallets',
  },
  [ApiErrorCode.AliasAddressConflict]: {
    statuses: [400],
    summary: 'The address is already on the alias, or the alias is at its cap',
    message: 'That address is already on this alias for that network.',
    path: '/v1/aliases/alice/addresses',
  },

  // --- wallet sign-in --------------------------------------------------------
  [ApiErrorCode.WalletHandshakeInvalid]: {
    statuses: [400],
    summary: 'No such sign-in handshake, or one that is no longer open',
    message: 'This sign-in has expired. Start again.',
    path: '/v1/wallet/auth/oauth/claim',
  },
  [ApiErrorCode.WalletVerifierInvalid]: {
    statuses: [400],
    summary: 'The PKCE verifier does not match the handshake',
    message: 'The verifier does not match this handshake.',
    path: '/v1/wallet/auth/oauth/claim',
  },
  [ApiErrorCode.WalletLoginCodeInvalid]: {
    statuses: [400],
    summary: 'The emailed code is wrong, spent or expired',
    message: 'That code is not right.',
    path: '/v1/wallet/auth/email/verify',
  },
  [ApiErrorCode.WalletLoginCodeCooldown]: {
    statuses: [400],
    summary: 'Another code was sent to this mailbox moments ago',
    message:
      'A code was just sent to that address. Wait a moment before asking for another.',
    path: '/v1/wallet/auth/email/start',
  },
  [ApiErrorCode.WalletSessionInvalid]: {
    statuses: [401],
    summary: 'The sign-in token is missing, expired, or was not minted here',
    message: 'This sign-in has expired. Start again.',
    path: '/v1/wallet/auth/finish',
  },
  [ApiErrorCode.WalletSignatureInvalid]: {
    statuses: [400],
    summary: 'The signature does not verify, or its timestamp is out of window',
    message: 'The signature does not verify against that account.',
    path: '/v1/wallet/auth/finish',
  },
  [ApiErrorCode.WalletBackupInvalid]: {
    statuses: [400],
    summary: 'Not a backup box this service will keep',
    message: 'That is not a backup box this service will keep.',
    path: '/v1/wallet/backup',
  },
  [ApiErrorCode.WalletBackupLimit]: {
    statuses: [400],
    summary: 'The account already keeps as many wallet backups as it may',
    message: 'This account already keeps 20 wallet backups.',
    path: '/v1/wallet/auth/finish',
  },
  [ApiErrorCode.WalletAccountMismatch]: {
    statuses: [404],
    summary: 'No backup is stored for the account that signed',
    message: 'No backup is stored for that account.',
    path: '/v1/wallet/backup',
  },
  [ApiErrorCode.WalletRecoverySetupRefused]: {
    statuses: [409],
    summary: 'The account cannot be sponsored: missing, or already has signers',
    message:
      'This account already has signers besides its own key; sponsorship is for a first setup only.',
    path: '/v1/wallet/recovery/setup',
  },
  [ApiErrorCode.WalletProviderUnavailable]: {
    statuses: [400, 503],
    summary: 'That provider is unknown, or not configured on this deployment',
    message: 'google sign-in is not configured on this deployment.',
    path: '/v1/wallet/auth/oauth/authorize',
  },
  [ApiErrorCode.WalletReturnUrlNotAllowed]: {
    statuses: [400],
    summary: 'The return URL is not one this deployment redirects to',
    message:
      'returnTo is not one of this deployment’s wallet return URLs (WALLET_AUTH_RETURN_URLS).',
    path: '/v1/wallet/auth/oauth/authorize',
  },
  [ApiErrorCode.WalletAppUnavailable]: {
    statuses: [400],
    summary: 'No active isolated wallet app by that id',
    message:
      'No active isolated wallet app by that id. Check X-Cosmos-App, and that the app is not disabled or in shared mode.',
    path: '/v1/wallet/auth/oauth/authorize',
  },
  [ApiErrorCode.WalletAppOriginNotAllowed]: {
    statuses: [403],
    summary: 'The page calling is not one of the app’s origins',
    message:
      'This page’s origin is not one of the app’s allowed origins. Add it to the app on the developer platform.',
    path: '/v1/wallet/auth/oauth/authorize',
  },
  [ApiErrorCode.WalletAppNotApproved]: {
    statuses: [403],
    summary: 'A shared app Cosmos has not approved',
    message:
      'This shared app is waiting for Cosmos to approve it, or was not approved. Its status is on the developer platform.',
    path: '/v1/wallet/auth/oauth/authorize',
  },
  [ApiErrorCode.WalletAppChainNotAllowed]: {
    statuses: [400],
    summary: 'A new wallet on a chain the app does not offer',
    message:
      'This app’s users hold wallets on stellar only. Make the wallet on one of those chains.',
    path: '/v1/wallet/auth/finish',
  },
  [ApiErrorCode.WalletAppLimit]: {
    statuses: [409],
    summary: 'The organization already has as many wallet apps as it may',
    message: 'This organization already has 20 wallet apps.',
    path: '/v1/wallet-apps',
  },
  [ApiErrorCode.WalletAppOrganizationRequired]: {
    statuses: [403],
    summary: 'The API key belongs to no organization',
    message:
      'Wallet apps belong to an organization, and this key belongs to none. Use a key created in an organization.',
    path: '/v1/wallet-apps',
  },

  // --- easy recovery ---------------------------------------------------------
  [ApiErrorCode.EasyRecoveryNotFound]: {
    statuses: [404],
    summary: 'No such session, or it expired, was claimed or was burned',
    message:
      'This recovery session does not exist or has expired. Start again on the new device.',
    path: '/v1/wallet/easy-recovery/sessions/q2Z7rT0aV1bX9cD4eF6gHw',
  },
  [ApiErrorCode.EasyRecoveryAlreadyOffered]: {
    statuses: [409],
    summary: 'The session already holds an offer; the first one wins',
    message:
      'This recovery session already holds an offer. Start again on the new device.',
    path: '/v1/wallet/easy-recovery/sessions/q2Z7rT0aV1bX9cD4eF6gHw/offer',
  },
  [ApiErrorCode.EasyRecoveryNotOffered]: {
    statuses: [409],
    summary: 'Nothing has been offered on the session yet',
    message:
      'Nothing has been offered on this session yet. Confirm on the other device first.',
    path: '/v1/wallet/easy-recovery/sessions/q2Z7rT0aV1bX9cD4eF6gHw/claim',
  },
  [ApiErrorCode.EasyRecoveryCodeInvalid]: {
    statuses: [422],
    summary:
      'Wrong code; `details.attemptsLeft` says how many more the session survives',
    message: 'That code is not the one shown on the other device.',
    path: '/v1/wallet/easy-recovery/sessions/q2Z7rT0aV1bX9cD4eF6gHw/claim',
    details: { attemptsLeft: 4 },
  },
  [ApiErrorCode.EasyRecoveryBurned]: {
    statuses: [410],
    summary: 'That was the last wrong code allowed: the session was deleted',
    message:
      'Too many wrong codes: this recovery session was deleted. Start again on the new device.',
    path: '/v1/wallet/easy-recovery/sessions/q2Z7rT0aV1bX9cD4eF6gHw/claim',
  },

  // --- plugins --------------------------------------------------------------
  [ApiErrorCode.PluginNotInstalled]: {
    statuses: [409],
    summary:
      'The plugin is not installed for this key, or its consent is out of date',
    message:
      'Plugin example is not installed. Install it with PUT /v1/plugins/example/installation.',
    path: '/v1/plugins/example/queries/get-notes',
  },
  [ApiErrorCode.PluginConsentMismatch]: {
    statuses: [400],
    summary:
      'grantCapabilities must list exactly the capabilities the plugin declares',
    message:
      'grantCapabilities must be exactly the capabilities example declares: payment_intents:read',
    path: '/v1/plugins/example/installation',
  },
  [ApiErrorCode.PluginRejected]: {
    statuses: [400],
    summary: 'The plugin refused the input; the message is the plugin’s own',
    message:
      'paymentIntentId must be a non-empty string of at most 64 characters',
    path: '/v1/plugins/example/commands/add-note',
  },
  [ApiErrorCode.PluginQuotaExceeded]: {
    statuses: [409],
    summary: 'The installation holds as many records as it may',
    message: 'Plugin example has reached its limit of 10000 records.',
    path: '/v1/plugins/example/commands/add-note',
  },
  [ApiErrorCode.PluginFailed]: {
    statuses: [502, 504],
    summary:
      'The plugin failed or timed out (the detail is logged, never returned)',
    message: 'Plugin example failed while handling add-note.',
    path: '/v1/plugins/example/commands/add-note',
  },

  [ApiErrorCode.ProtectedPaymentBuyerMismatch]: {
    statuses: [409],
    summary: 'The protected payment is bound to another buyer',
    message:
      'This protected payment is bound to another buyer: only ' +
      'GARMB7W3FCR3GKIM3FLWVJASC2PUZ4VHUJZTNJVWWKNTCJNKO6TBCT76 may fund it.',
    path: '/v1/protected-payment-links/3f1c2b7e-8d4a-4c1e-9b2f-6a5d4c3b2a10/fund',
  },
  [ApiErrorCode.ProtectedPaymentSignatureInvalid]: {
    statuses: [400],
    summary: "The buyer's signed message does not verify, or it expired",
    message:
      "The signature does not verify against the payment's buyer address.",
    path: '/v1/protected-payment-links/3f1c2b7e-8d4a-4c1e-9b2f-6a5d4c3b2a10/dispute',
  },

  // --- P2P payment requests (native plugin `eldorado`) ---------------------
  [ApiErrorCode.RequestClosed]: {
    statuses: [409],
    summary: 'The payment request was paid, cancelled or expired',
    message:
      'Payment request cmh4x2k9a0001l70g8v5q3z2w is expired: it can no longer be paid',
    path: '/v1/payment-links/fiat/cmh4x2k9a0001l70g8v5q3z2w/sessions',
  },
  [ApiErrorCode.WebhookSignatureInvalid]: {
    statuses: [401],
    summary: 'The webhook body hash or signature does not verify',
    message: 'Invalid webhook signature',
    path: '/v1/onramp/p2p/webhooks',
  },

  // --- payment requests paid by bank transfer (native plugin `koywe`) -------
  [ApiErrorCode.InvalidDocument]: {
    statuses: [400],
    summary: 'The document is neither a valid CUIT/CUIL nor a DNI',
    message:
      'document must be a CUIT/CUIL (11 digits with a valid check digit) or a DNI (7 or 8 digits)',
    path: '/v1/payment-links/fiat/cmh4x2k9a0001l70g8v5q3z2w/transfers',
  },
  [ApiErrorCode.MethodUnavailable]: {
    statuses: [400],
    summary: 'The payment request cannot be paid by that method',
    message:
      'Payment request cmh4x2k9a0001l70g8v5q3z2w cannot be paid by bank transfer',
    path: '/v1/payment-links/fiat/cmh4x2k9a0001l70g8v5q3z2w/transfers',
  },
  [ApiErrorCode.TransferUnavailable]: {
    statuses: [503],
    summary: 'Bank transfers cannot be offered right now',
    message:
      'Bank transfers are not available right now: retry shortly or pay with another method.',
    path: '/v1/payment-links/fiat/cmh4x2k9a0001l70g8v5q3z2w/transfers',
  },
  [ApiErrorCode.AccountRequired]: {
    statuses: [403],
    summary: 'The shared public key cannot hold a bank transfer account',
    message:
      'Accepting bank transfers needs a Cosmos Pay account: sign in to use your own API key.',
    path: '/v1/onramp/transfer/account',
  },
  [ApiErrorCode.AccountExists]: {
    statuses: [409],
    summary: 'A bank transfer account already exists',
    message:
      'This account already has a bank transfer account (pending): only a rejected one can be submitted again.',
    path: '/v1/onramp/transfer/account',
  },
  [ApiErrorCode.InvalidTaxId]: {
    statuses: [400],
    summary: 'The tax id is not a valid CUIT/CUIL for the account type',
    message:
      'taxId must be a CUIT or CUIL: 11 digits whose check digit verifies (a company: a CUIT starting 30, 33 or 34)',
    path: '/v1/onramp/transfer/account',
  },
  [ApiErrorCode.VerificationExists]: {
    statuses: [409],
    summary: 'A verification already exists on this network',
    message:
      'This account already started a verification on this network: read it with GET /v1/local-payments/verification.',
    path: '/v1/local-payments/verification',
  },
  [ApiErrorCode.VerificationRequired]: {
    statuses: [409],
    summary: 'No verification has been started yet',
    message:
      'Start a verification first: POST /v1/local-payments/verification.',
    path: '/v1/local-payments/verification/documents',
  },
  [ApiErrorCode.IdentityInUse]: {
    statuses: [409],
    summary: 'The tax id or email belongs to another account',
    message:
      'This tax id or email is already verified under another account. Sign in with that account.',
    path: '/v1/local-payments/verification',
  },
  [ApiErrorCode.IdentityRefused]: {
    statuses: [400],
    summary: 'The person cannot be verified',
    message: 'This person cannot be verified for local payments.',
    path: '/v1/local-payments/verification',
  },
  [ApiErrorCode.AmountRequired]: {
    statuses: [422],
    summary: 'The QR or key has no amount of its own',
    message: 'This QR has no amount of its own: preview it again with amount.',
    path: '/v1/local-payments/qr-payments/preview',
  },
  [ApiErrorCode.PaymentDestinationInvalid]: {
    statuses: [400],
    summary: 'The QR or payment key cannot be paid',
    message:
      'This QR or payment key cannot be paid: it is unknown, expired or over the amount one payment may carry.',
    path: '/v1/local-payments/qr-payments/preview',
  },
  [ApiErrorCode.PaymentLockExpired]: {
    statuses: [409],
    summary: 'The preview lapsed before it was paid',
    message: 'This preview has expired: preview the QR again to pay it.',
    path: '/v1/local-payments/qr-payments/cmi9a1b2c0001l70g3h4j5k6m/pay',
  },
  [ApiErrorCode.LocalAccountExists]: {
    statuses: [409],
    summary:
      'The person already holds a local account in this currency elsewhere',
    message:
      'You already hold a local account in this currency, opened outside this Cosmos Pay account.',
    path: '/v1/local-payments/accounts',
  },
  [ApiErrorCode.LocalPaymentsUnavailable]: {
    statuses: [503],
    summary: 'Local payments cannot be served right now',
    message: 'Local payments are not available right now: retry shortly.',
    path: '/v1/local-payments/verification',
  },

  // --- payment requests paid from the payer's page, P2P (direct, `eldorado`) --
  [ApiErrorCode.SessionExpired]: {
    statuses: [401],
    summary: 'The payer session expired or belongs to another payment request',
    message: 'The payer session expired: verify your email again.',
    path: '/v1/payment-links/fiat/cmh4x2k9a0001l70g8v5q3z2w/direct/kyc',
  },
  [ApiErrorCode.P2pUnavailable]: {
    statuses: [503],
    summary: 'Paying through the P2P marketplace is not available right now',
    message:
      'Paying through a verified seller is not available right now: retry shortly or pay with another method.',
    path: '/v1/payment-links/fiat/cmh4x2k9a0001l70g8v5q3z2w/direct/login',
  },
  [ApiErrorCode.InvalidEmail]: {
    statuses: [400],
    summary: 'The email is not an email address',
    message: 'email must be an email address',
    path: '/v1/payment-links/fiat/cmh4x2k9a0001l70g8v5q3z2w/direct/login',
  },
  [ApiErrorCode.InvalidCode]: {
    statuses: [400],
    summary: 'The code is wrong, expired or malformed',
    message: 'The code is wrong or expired.',
    path: '/v1/payment-links/fiat/cmh4x2k9a0001l70g8v5q3z2w/direct/login/verify',
  },
  [ApiErrorCode.InvalidPhone]: {
    statuses: [400],
    summary: 'The phone is not an Argentine number',
    message:
      'phone must be an Argentine number: 10 digits with the area code, optionally after +54.',
    path: '/v1/payment-links/fiat/cmh4x2k9a0001l70g8v5q3z2w/direct/kyc/details',
  },
  [ApiErrorCode.InvalidAccount]: {
    statuses: [400],
    summary: 'The bank account to pay from cannot be sent',
    message: "account.holder must be the account holder's name",
    path: '/v1/payment-links/fiat/cmh4x2k9a0001l70g8v5q3z2w/direct/orders',
  },
  [ApiErrorCode.InvalidCbu]: {
    statuses: [400],
    summary: 'The CVU/CBU is not 22 digits whose check digits verify',
    message:
      'account.cbu must be a CVU or CBU: 22 digits whose two check digits verify',
    path: '/v1/payment-links/fiat/cmh4x2k9a0001l70g8v5q3z2w/direct/orders',
  },
  [ApiErrorCode.InvalidBank]: {
    statuses: [400],
    summary: 'The bank is not one an ARS account can be at',
    message: 'account.bank must be one of the listed banks',
    path: '/v1/payment-links/fiat/cmh4x2k9a0001l70g8v5q3z2w/direct/orders',
  },
  [ApiErrorCode.Rejected]: {
    statuses: [400],
    summary: 'The P2P marketplace refused the request',
    message: 'The request was refused. Check the details and try again.',
    path: '/v1/payment-links/fiat/cmh4x2k9a0001l70g8v5q3z2w/direct/orders',
  },
  [ApiErrorCode.KycRequired]: {
    statuses: [409],
    summary: 'The payer has not finished verifying their identity',
    message: 'Verify your identity before paying.',
    path: '/v1/payment-links/fiat/cmh4x2k9a0001l70g8v5q3z2w/direct/orders',
  },
  [ApiErrorCode.TooManyOrders]: {
    statuses: [409],
    summary: 'The payer already has two payments in progress',
    message:
      'You already have two payments in progress: finish or cancel one before starting another.',
    path: '/v1/payment-links/fiat/cmh4x2k9a0001l70g8v5q3z2w/direct/orders',
  },
  [ApiErrorCode.NoSellers]: {
    statuses: [503],
    summary: 'No verified seller can take this payment right now',
    message:
      'No verified seller can take this payment right now: retry shortly.',
    path: '/v1/payment-links/fiat/cmh4x2k9a0001l70g8v5q3z2w/direct/orders',
  },
  [ApiErrorCode.OrderNotPayable]: {
    statuses: [409],
    summary: 'The order is not waiting for the transfer',
    message:
      'This order is matching: only an order waiting for your transfer can be marked paid.',
    path: '/v1/payment-links/fiat/cmh4x2k9a0001l70g8v5q3z2w/direct/orders/0b8f4c6e-2a71-4c1e-9d3b-5f7a8e9c1d20/paid',
  },
  [ApiErrorCode.OrderNotCancellable]: {
    statuses: [409],
    summary: 'The order was paid or ended, so it cannot be cancelled',
    message:
      'This order is confirming: only an order you have not paid yet can be cancelled.',
    path: '/v1/payment-links/fiat/cmh4x2k9a0001l70g8v5q3z2w/direct/orders/0b8f4c6e-2a71-4c1e-9d3b-5f7a8e9c1d20/cancel',
  },

  // --- Cosmos Explorer -------------------------------------------------------
  [ApiErrorCode.InvalidToken]: {
    statuses: [401],
    summary: 'The bearer token is missing, invalid or expired',
    message: 'The access token is missing, invalid or expired. Sign in again.',
    path: '/v1/explorer/account',
  },
  [ApiErrorCode.ExplorerLinkDisabled]: {
    statuses: [503],
    summary: 'This deployment does not serve the explorer account read',
    message: 'The explorer account link is not enabled on this deployment.',
    path: '/v1/explorer/account',
  },

  // --- service --------------------------------------------------------------
  [ApiErrorCode.Misconfigured]: {
    statuses: [503],
    summary: 'A server-side configuration error: retrying will not help',
    message: 'Fiat is not configured on this deployment (prod).',
    path: '/v1/onramp/quotes',
  },
  [ApiErrorCode.Internal]: {
    statuses: [500],
    summary: 'Unexpected server error (the detail is logged, never returned)',
    message: 'Internal server error',
    path: '/v1/swaps',
  },
};

/**
 * The IETF triple `RateLimitGuard` sets on the way out — on a successful
 * response as much as on a refusal, which is the point: a client that reads
 * them paces itself instead of being refused. Spelled from the constants the
 * guard uses, so the two cannot drift; HTTP header names are case-insensitive.
 */
export const RATE_LIMIT_RESPONSE_HEADERS: HeadersObject = {
  [RATE_LIMIT_HEADER.limit]: {
    description: 'Requests allowed in the current window.',
    schema: { type: 'integer', example: 30 },
  },
  [RATE_LIMIT_HEADER.remaining]: {
    description: 'Requests left in the current window.',
    schema: { type: 'integer', example: 0 },
  },
  [RATE_LIMIT_HEADER.reset]: {
    description: 'Seconds until the window resets.',
    schema: { type: 'integer', example: 42 },
  },
};

/** What a 429 carries: the triple, plus RFC 9110's `Retry-After`. */
export const RATE_LIMITED_RESPONSE_HEADERS: HeadersObject = {
  [RATE_LIMIT_HEADER.retryAfter]: {
    description:
      'Seconds to wait before retrying. The only one a browser or a naive ' +
      'retry loop honours: prefer it.',
    schema: { type: 'integer', example: 42 },
  },
  ...RATE_LIMIT_RESPONSE_HEADERS,
};

/**
 * The envelope this service would really send for `code` at `status`.
 *
 * The status is stamped into `statusCode` and `error` rather than read from the
 * case, so an example is always consistent with the response it is published
 * under — including for the codes that arrive with more than one status.
 */
export function apiErrorExample(
  code: ApiErrorCode,
  status: number = API_ERROR_CASES[code].statuses[0],
): ApiErrorBody {
  const example = API_ERROR_CASES[code];
  return {
    statusCode: status,
    code,
    error: reasonPhrase(status),
    message: example.message,
    // Where the filter puts it, so the example reads in the order a response does.
    ...(example.details ? { details: example.details } : {}),
    path: example.path,
    timestamp: API_ERROR_EXAMPLE_TIMESTAMP,
  };
}

/**
 * What a route returns instead of the table's default, for a code whose message
 * or path is specific to it.
 *
 * The table holds one case per code because a code means one thing; but a few
 * routes phrase it their own way — the readiness probe answers
 * `provider_unavailable` with the generic exception text, never "could not
 * reach the payment provider". Overriding is how such a route documents what it
 * really sends rather than something close to it.
 */
export type ApiErrorExampleOverrides = Partial<
  Record<
    ApiErrorCode,
    Partial<Pick<ApiErrorCase, 'summary' | 'message' | 'path'>>
  >
>;

/**
 * Keyed by the code itself, so the picker reads as the list of codes. Narrower
 * than OpenAPI's `ExamplesObject`, which also admits a `$ref` — `@ApiResponse`
 * does not take one, and every example here is a literal envelope anyway.
 */
export function apiErrorExamples(
  status: number,
  codes: readonly ApiErrorCode[],
  overrides: ApiErrorExampleOverrides = {},
): Record<string, { summary: string; value: ApiErrorBody }> {
  const examples: Record<string, { summary: string; value: ApiErrorBody }> = {};
  for (const code of codes) {
    const override = overrides[code];
    examples[code] = {
      summary: `${code}: ${override?.summary ?? API_ERROR_CASES[code].summary}`,
      value: {
        ...apiErrorExample(code, status),
        ...pickExampleFields(override),
      },
    };
  }
  return examples;
}

/** `summary` describes the example; it is not part of the envelope. */
function pickExampleFields(
  override: ApiErrorExampleOverrides[ApiErrorCode],
): Partial<ApiErrorBody> {
  return {
    ...(override?.message !== undefined ? { message: override.message } : {}),
    ...(override?.path !== undefined ? { path: override.path } : {}),
  };
}

/** `content` for a failure body: the shared envelope schema plus the examples. */
export function apiErrorContent(
  status: number,
  codes: readonly ApiErrorCode[],
): ContentObject {
  return {
    'application/json': {
      schema: API_ERROR_BODY_SCHEMA,
      examples: apiErrorExamples(status, codes),
    },
  };
}

/**
 * The description a status gets when the route does not write its own: every
 * code it can carry, each with its one-liner. Markdown, which is what Swagger
 * UI renders.
 */
export function apiErrorDescription(codes: readonly ApiErrorCode[]): string {
  return codes
    .map((code) => `\`${code}\`: ${API_ERROR_CASES[code].summary}`)
    .join('\n\n');
}

/** A complete `ResponseObject` for one status. */
export function apiErrorResponse(
  status: number,
  codes: readonly ApiErrorCode[],
  options: { description?: string; headers?: ResponseObject['headers'] } = {},
): ResponseObject {
  return {
    description: options.description ?? apiErrorDescription(codes),
    ...(options.headers ? { headers: options.headers } : {}),
    content: apiErrorContent(status, codes),
  };
}
