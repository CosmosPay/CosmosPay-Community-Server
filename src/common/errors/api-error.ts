import { STATUS_CODES } from 'node:http';
import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * "Conflict", "Not Found", … — the standard reason phrase for a status.
 *
 * Exported because the published error examples carry the same `error` field a
 * real response does, and deriving it twice is how the two drift apart.
 */
export function reasonPhrase(status: number): string {
  return STATUS_CODES[status] ?? 'Error';
}

/**
 * Machine-readable error codes.
 *
 * Every failure used to be an `HttpException` carrying English prose, so an
 * integrator could not tell "slippage exceeded" from "insufficient balance" from
 * "bad memo format" without substring-matching a sentence — they are all 400 —
 * and idempotency conflicts shared 409 with KYC state-machine violations. The
 * `code` is the stable contract; the message stays human and may be reworded.
 *
 * Codes are `snake_case`, grouped by domain, and must never be renamed once
 * published: an integrator's branch on `code` is exactly what they are for.
 *
 * A plain `enum`, deliberately, not a `const enum`. A const enum is erased at
 * compile time: it emits `declare const enum` into the .d.ts (unusable by any
 * consumer built with `isolatedModules`, and broken outright under an SWC
 * builder), and it leaves no runtime object — so the codes could not be
 * enumerated to publish them in the OpenAPI spec or ship them in an SDK. Since
 * these codes ARE the published contract, they have to exist at runtime.
 * `AdvisoryLockKey` is a plain enum for the same class of reason.
 */
export enum ApiErrorCode {
  // --- authorization -------------------------------------------------------
  InsufficientScope = 'insufficient_scope',
  NoAuthenticatedConsumer = 'no_authenticated_consumer',
  GatewayRequired = 'gateway_required',
  /**
   * `/v1/admin` reached by something other than the platform console. It
   * replaces `admin_credentials_required` / `admin_role_required`, which named
   * a per-service admin secret that no longer exists.
   */
  AdminConsoleOnly = 'admin_console_only',

  // --- resources -----------------------------------------------------------
  NotFound = 'not_found',
  ValidationFailed = 'validation_failed',
  /**
   * The body exceeded a size the service enforces — today the KYC document
   * upload's file cap. Multer refuses it as a plain 413, which used to fall
   * through to `internal_error` and read as a bug in this service rather than a
   * limit the caller can stay inside.
   */
  PayloadTooLarge = 'payload_too_large',

  // --- idempotency / concurrency -------------------------------------------
  IdempotencyConflict = 'idempotency_conflict',
  OperationInFlight = 'operation_in_flight',
  InvalidStateTransition = 'invalid_state_transition',
  PayerSessionUnknown = 'payer_session_unknown',

  // --- money / Stellar ------------------------------------------------------
  SlippageExceeded = 'slippage_exceeded',
  InsufficientBalance = 'insufficient_balance',
  NoPathFound = 'no_path_found',
  TrustlineMissing = 'trustline_missing',
  InvalidAmount = 'invalid_amount',
  InvalidMemo = 'invalid_memo',
  TransactionRejected = 'transaction_rejected',
  /**
   * The transaction already settled a payment intent — any consumer's — or
   * also pays an OLDER intent of another consumer, which outranks this one: one
   * payment settles at most one intent, the oldest it pays. Distinct from
   * `idempotency_conflict`, which says a hash is recorded on another of the
   * caller's OWN intents: this one names a payment someone else may have been
   * paid with, so retrying it on any intent is pointless.
   */
  TransactionAlreadySettled = 'transaction_already_settled',

  // --- Private payments (confidential token) --------------------------------------
  /**
   * The recipient of a private payment holds no confidential account on Cosmos
   * Pay's token (or holds one under another auditor): a transfer to it would
   * be refused on-chain, so the payment is refused before it exists.
   */
  RecipientNotRegistered = 'recipient_not_registered',
  /**
   * The payment transaction is not a confidential transfer, on Cosmos Pay's
   * token, of exactly the payment's net amount to its recipient, made while
   * the payment was open. Never says what the amount decrypted to: the route
   * is public and the amount is the secret.
   */
  PaymentTransferMismatch = 'payment_transfer_mismatch',
  /** {@link PaymentTransferMismatch}, for the commission transfer to the fee account. */
  FeeTransferMismatch = 'fee_transfer_mismatch',
  /** {@link PaymentTransferMismatch}, for the merchant fee's transfer to its wallet. */
  MerchantFeeTransferMismatch = 'merchant_fee_transfer_mismatch',
  /** The two transfers of one private payment come from different accounts. */
  PayerMismatch = 'payer_mismatch',
  /**
   * The RPC has no transaction with that hash: it has not closed yet, or it is
   * older than the RPC keeps transactions for.
   */
  TransactionNotFound = 'transaction_not_found',
  /** A transfer of a private payment closed after the payment expired. */
  Expired = 'expired',

  // --- cross-chain swaps (NEAR Intents) --------------------------------------
  /**
   * The caller's API key reaches a network the provider does not run on. NEAR
   * Intents settles on mainnets only, so a `dev` key (testnet) can quote a
   * cross-chain swap but never open one: a deposit address it handed out would
   * take real money.
   */
  NetworkUnsupported = 'network_unsupported',
  /** The asset is not one NEAR Intents can swap on the chain the request names. */
  AssetUnsupported = 'asset_unsupported',

  // --- merchant fee -----------------------------------------------------------
  /**
   * The request names a merchant fee on an operation that cannot pay one yet:
   * the chain or venue has no way to split the payment in the transaction this
   * service builds. Refused before anything is built, so nobody signs an
   * operation that would silently drop the merchant's fee.
   */
  MerchantFeeUnsupported = 'merchant_fee_unsupported',

  // --- chained routes ---------------------------------------------------------
  /**
   * `routeAfter` names a leg this one does not continue: not this account's, not
   * finished or no longer open, another asset or account, more than it delivers,
   * past the window, one that paid no commission (400); or another leg of the
   * same kind already continued it (409). Refused, never charged instead: the
   * caller showed a price with one commission.
   */
  RouteLegRefused = 'route_leg_refused',

  // --- provider / upstream --------------------------------------------------
  ProviderError = 'provider_error',
  ProviderUnavailable = 'provider_unavailable',
  QuoteNotFound = 'quote_not_found',
  QuoteExpired = 'quote_expired',

  // --- KYC ------------------------------------------------------------------
  KycStateInvalid = 'kyc_state_invalid',
  KycReviewRequired = 'kyc_review_required',
  /**
   * An operator disabled this fiat account. Distinct from `insufficient_scope`,
   * which is what a bare 403 used to report — sending integrators off to
   * re-provision an API key when the cause was a kill switch they cannot see.
   */
  AccountDisabled = 'account_disabled',

  // --- webhooks --------------------------------------------------------------
  /** The delivery body was cleared by retention and can no longer be re-sent. */
  PayloadExpired = 'payload_expired',

  // --- throttling -----------------------------------------------------------
  /**
   * This service refused the request to protect something it cannot undo — an
   * account created on-chain, XLM spent out of a funding wallet. Distinct from
   * `provider_unavailable`, which used to be the fallback for 429 and sent
   * integrators off to investigate an upstream that was perfectly healthy.
   */
  RateLimited = 'rate_limited',

  // --- customers -------------------------------------------------------------
  /**
   * Another customer of the same merchant already holds that wallet: a wallet belongs to one
   * customer, so a payment's payer counts toward exactly one.
   */
  CustomerWalletTaken = 'customer_wallet_taken',

  // --- aliases ---------------------------------------------------------------
  /** The handle is already claimed. First claim wins; there is no queue. */
  AliasTaken = 'alias_taken',
  /** Reserved, malformed, or too short/long — see `alias-name.ts` for the rule. */
  AliasNameInvalid = 'alias_name_invalid',
  /** No challenge, expired, already spent, or issued for a different name/address. */
  AliasChallengeInvalid = 'alias_challenge_invalid',
  /** The signature did not verify against the address that is claiming. */
  AliasSignatureInvalid = 'alias_signature_invalid',
  /** The recovery token is unknown, expired or spent. */
  AliasRecoveryInvalid = 'alias_recovery_invalid',
  /** This address is already on the alias, or the alias is at its address cap. */
  AliasAddressConflict = 'alias_address_conflict',

  // --- wallet sign-in --------------------------------------------------------
  /**
   * No handshake by that `state`, or one that has expired, failed or already
   * been redeemed.
   *
   * Deliberately ONE code for all of those. A wallet that could tell "expired"
   * from "already redeemed" from "never existed" could probe which `state`
   * values this service has seen, and none of the three changes what the wallet
   * does: start again.
   */
  WalletHandshakeInvalid = 'wallet_handshake_invalid',
  /**
   * The PKCE verifier does not hash to the challenge the handshake was opened
   * with. Whoever is redeeming is not the device that started it.
   */
  WalletVerifierInvalid = 'wallet_verifier_invalid',
  /** The emailed code is wrong, spent, expired, or its row is burned. */
  WalletLoginCodeInvalid = 'wallet_login_code_invalid',
  /**
   * Another code was sent to this mailbox moments ago. The cooldown is on the
   * ROW, so rotating a client address does not buy another email.
   */
  WalletLoginCodeCooldown = 'wallet_login_code_cooldown',
  /** The session token is forged, edited, expired, or was minted elsewhere. */
  WalletSessionInvalid = 'wallet_session_invalid',
  /**
   * The signature does not verify against the address it names, or the signed
   * timestamp sits outside the accepted window.
   */
  WalletSignatureInvalid = 'wallet_signature_invalid',
  /**
   * The backup box is not one the wallet could have produced — wrong version,
   * malformed, oversized, or sealed at a PBKDF2 cost below this service's floor.
   */
  WalletBackupInvalid = 'wallet_backup_invalid',
  WalletBackupLimit = 'wallet_backup_limit',
  /**
   * The account this sign-in resolves to is attached to a different Stellar
   * address, and no replacement was authorized. Replacing a backup is the
   * "forgot the password" door and is never taken implicitly.
   */
  WalletAccountMismatch = 'wallet_account_mismatch',
  /** This provider is not configured on this deployment. */
  WalletProviderUnavailable = 'wallet_provider_unavailable',
  /**
   * The `returnTo` a wallet asked the sign-in callback to redirect to is not in
   * this deployment's `WALLET_AUTH_RETURN_URLS`.
   */
  WalletReturnUrlNotAllowed = 'wallet_return_url_not_allowed',
  /**
   * The operator will not sponsor this recovery setup: the account does not
   * exist yet, or it already has a signer besides its master key — sponsorship
   * is for turning recovery on once, not a repeatable way to fund signers.
   */
  WalletRecoverySetupRefused = 'wallet_recovery_setup_refused',

  // --- wallet apps (a developer's app signing its users in) -----------------
  /**
   * No active isolated app by the `X-Cosmos-App` id: unknown, disabled, or a
   * shared app, whose users sign in inside the Cosmos Pay Wallet itself.
   */
  WalletAppUnavailable = 'wallet_app_unavailable',
  /** The request's `Origin` is not one of the app's `allowedOrigins`. */
  WalletAppOriginNotAllowed = 'wallet_app_origin_not_allowed',
  /**
   * A shared app Cosmos has not approved: its review is pending, or Cosmos
   * rejected it. A shared app reaches people's own Cosmos Pay Wallet, so it signs
   * nobody in before the approval.
   */
  WalletAppNotApproved = 'wallet_app_not_approved',
  /**
   * A sign-in tried to attach a new wallet on a chain the app does not offer.
   * The app's own chains are in `GET /v1/wallet/auth/providers` with its header;
   * a wallet the account already has is never refused, whatever its chain.
   */
  WalletAppChainNotAllowed = 'wallet_app_chain_not_allowed',
  /** The organization already has as many wallet apps as it may. */
  WalletAppLimit = 'wallet_app_limit',
  /**
   * The API key belongs to no organization, and wallet apps are an
   * organization's: there is nothing to list or create them under.
   */
  WalletAppOrganizationRequired = 'wallet_app_organization_required',

  // --- easy recovery (moving a wallet between two devices) ------------------
  /**
   * No session by that id, or one that expired, was claimed, or was burned by
   * wrong codes. ONE code for all of them on the read: none changes what either
   * device does next (start again), and a poll that told them apart would say
   * more about a session than its status.
   */
  EasyRecoveryNotFound = 'easy_recovery_not_found',
  /** The session already holds an offer. The first one wins; there is no replacing it. */
  EasyRecoveryAlreadyOffered = 'easy_recovery_already_offered',
  /** A claim arrived before the old device offered anything. Poll, then claim. */
  EasyRecoveryNotOffered = 'easy_recovery_not_offered',
  /**
   * The code is not the one the old device shows. The envelope carries
   * `details.attemptsLeft`: how many more wrong codes the session survives.
   */
  EasyRecoveryCodeInvalid = 'easy_recovery_code_invalid',
  /** That wrong code was the last one allowed: the session and its secret are deleted. */
  EasyRecoveryBurned = 'easy_recovery_burned',

  // --- plugins --------------------------------------------------------------
  /**
   * The consumer has not installed this plugin, or installed an older version
   * that asked for fewer capabilities than the current one does. Either way
   * the answer is the same: install it (again) and consent to the list.
   */
  PluginNotInstalled = 'plugin_not_installed',
  /** The capabilities consented to are not exactly the ones the plugin declares. */
  PluginConsentMismatch = 'plugin_consent_mismatch',
  /** The plugin refused the input, with a message of its own. */
  PluginRejected = 'plugin_rejected',
  /** The installation is at its storage cap. */
  PluginQuotaExceeded = 'plugin_quota_exceeded',
  /**
   * The plugin crashed, overstepped what it was granted, or ran out of time.
   * The detail is logged; the caller learns only which plugin it was.
   */
  PluginFailed = 'plugin_failed',

  // --- protected payments (native plugin `trustless-work`) -----------------
  /**
   * The protected payment is bound to another buyer: the merchant named one at
   * create, or the first fund call bound it. Only that address may fund, and the
   * contract is deployed for it alone.
   */
  ProtectedPaymentBuyerMismatch = 'protected_payment_buyer_mismatch',
  /**
   * The buyer's signed message (what lets the platform open a dispute for a buyer
   * without an on-chain role) does not verify against the buyer's address, or its
   * expiry is past or too far ahead.
   */
  ProtectedPaymentSignatureInvalid = 'protected_payment_signature_invalid',

  // --- P2P payment requests (native plugin `eldorado`) ---------------------
  /**
   * The payment request is no longer open: it was paid, cancelled, or it
   * expired. Nothing more can be started on it (or cancelled); the seller
   * creates a new one.
   */
  RequestClosed = 'request_closed',
  /**
   * A webhook delivery whose body hash or signature does not verify against the
   * sender's published keys. Nothing in it was applied.
   */
  WebhookSignatureInvalid = 'webhook_signature_invalid',

  // --- payment requests paid by bank transfer (native plugin `koywe`) -------
  /**
   * The payer's document is neither a CUIT/CUIL (11 digits whose check digit
   * verifies) nor a DNI (7 or 8 digits); in the P2P direct flow, where the
   * account holder's tax id is asked, not a CUIT/CUIL whose check digit verifies.
   */
  InvalidDocument = 'invalid_document',
  /** The payment request cannot be paid by that method: its `methods` lack it. */
  MethodUnavailable = 'method_unavailable',
  /**
   * Bank transfers cannot be offered right now: the deposit account could not
   * be read, or the deployment cannot give its details. Retry, or pay another way.
   */
  TransferUnavailable = 'transfer_unavailable',
  /**
   * Accepting bank transfers needs an account of one's own: the shared public
   * key (every wallet without an account) cannot open or read one.
   */
  AccountRequired = 'account_required',
  /** This consumer already has a bank transfer account on the key's network (a rejected one may try again). */
  AccountExists = 'account_exists',
  /**
   * The tax id is not a CUIT/CUIL whose check digit verifies, or not one the
   * account's type can have (a company's CUIT, a person's CUIL or CUIT).
   */
  InvalidTaxId = 'invalid_tax_id',

  // --- local payments: identity verification (native plugin `manteca`) -----
  /** This consumer already started a verification on the key's network: read it, or continue it. */
  VerificationExists = 'verification_exists',
  /** The action needs a verification started first (`POST /v1/local-payments/verification`). */
  VerificationRequired = 'verification_required',
  /**
   * The tax id or the email already belongs to a person verified under
   * another account of this deployment: one person, one account.
   */
  IdentityInUse = 'identity_in_use',
  /**
   * The regional payments partner cannot verify this person. The reason is
   * not given: it may be a compliance screening result the person is not to be told.
   */
  IdentityRefused = 'identity_refused',
  /** The regional payments partner could not be reached or did not answer as expected. Retry shortly. */
  LocalPaymentsUnavailable = 'local_payments_unavailable',
  /** The QR or payment key has no amount of its own: send it again with `amount`. */
  AmountRequired = 'amount_required',
  /**
   * The QR or payment key cannot be paid: unknown, expired or inactive, over
   * the rail's cap for one payment, or (Brazil) the payer's name does not
   * match their tax id.
   */
  PaymentDestinationInvalid = 'payment_destination_invalid',
  /** The preview's price lock lapsed before it was paid: preview the QR again. */
  PaymentLockExpired = 'payment_lock_expired',
  /**
   * The person already holds a local account in this currency at the
   * regional payments partner, opened outside this account of Cosmos Pay.
   */
  LocalAccountExists = 'local_account_exists',

  // --- payment requests paid from the payer's page, P2P (direct, `eldorado`) --
  /**
   * The payer's `X-Payer-Session` is missing, altered, expired, or was issued
   * for another payment request or network; or the marketplace no longer
   * accepts the sign-in it seals. The payer verifies their email again.
   */
  SessionExpired = 'session_expired',
  /**
   * Paying through the P2P marketplace from the payer's page cannot be served
   * right now: the marketplace is down, or this deployment cannot reach it.
   * Retry, or pay another way.
   */
  P2pUnavailable = 'p2p_unavailable',
  /** The email is not an email address. */
  InvalidEmail = 'invalid_email',
  /** The emailed or texted code is wrong, expired or malformed. */
  InvalidCode = 'invalid_code',
  /** The phone is not an Argentine number (10 digits with the area code, optionally after +54). */
  InvalidPhone = 'invalid_phone',
  /**
   * The bank account to pay from is not one this service can send: a missing
   * or malformed holder or account type, a saved account id that is not one,
   * or both or neither of a saved and a new account.
   */
  InvalidAccount = 'invalid_account',
  /** The CVU/CBU is not 22 digits whose two check digits verify. */
  InvalidCbu = 'invalid_cbu',
  /** The bank is not one the marketplace takes for an ARS account. */
  InvalidBank = 'invalid_bank',
  /** The marketplace refused the request for a reason it did not name in a way this service maps. */
  Rejected = 'rejected',
  /** The payer has not finished verifying their identity, which paying needs. */
  KycRequired = 'kyc_required',
  /** The payer already has the most payments in progress the marketplace allows (two). */
  TooManyOrders = 'too_many_orders',
  /** No verified seller can take this payment right now. Retry shortly. */
  NoSellers = 'no_sellers',
  /** The order is not waiting for the payer's transfer, so it cannot be marked paid. */
  OrderNotPayable = 'order_not_payable',
  /** The order was already paid, or ended, so it cannot be cancelled. */
  OrderNotCancellable = 'order_not_cancellable',

  // --- Cosmos Explorer (the explorer's own sign-in) --------------------------
  /**
   * The explorer's bearer token is missing, malformed, signed by the wrong key
   * or algorithm, for another issuer or audience, or out of its lifetime. One
   * code for all of them on purpose: which check failed is not the caller's to
   * learn.
   */
  InvalidToken = 'invalid_token',
  /** This deployment has no explorer sign-in configured, so the route is off. */
  ExplorerLinkDisabled = 'explorer_link_disabled',

  // --- service --------------------------------------------------------------
  Misconfigured = 'misconfigured',
  Internal = 'internal_error',
}

/**
 * The wire shape every error response takes. `AllExceptionsFilter` produces this
 * for plain `HttpException`s too, defaulting `code` from the status, so the
 * envelope is uniform whether or not a throw site was migrated to `ApiError`.
 */
export interface ApiErrorBody {
  statusCode: number;
  code: string;
  error: string;
  message: string | string[];
  /**
   * Machine-readable facts about THIS failure, present only on the codes that
   * document one (e.g. `easy_recovery_code_invalid` → `{ attemptsLeft }`).
   * Only an `ApiError` thrown with details puts it here: the filter never copies
   * a `details` key out of any other exception's body.
   */
  details?: ApiErrorDetails;
  path: string;
  timestamp: string;
}

/** What `details` may hold: flat, JSON-safe values a client can branch on. */
export type ApiErrorDetails = Readonly<
  Record<string, string | number | boolean>
>;

/**
 * An `HttpException` that also carries a stable machine-readable `code`.
 *
 * Prefer the named constructors below over `new ApiError(...)` at call sites —
 * they keep status and code paired correctly, which is the part that is easy to
 * get wrong when a throw is copied.
 */
export class ApiError extends HttpException {
  readonly code: ApiErrorCode;
  /** Published as the envelope's `details`; see {@link ApiErrorBody.details}. */
  readonly details?: ApiErrorDetails;
  /**
   * What the OPERATOR needs to fix it (the env var to set, the provider that
   * refused), logged by `AllExceptionsFilter` and never sent: a client is not
   * told which provider or setting is behind a failure. See
   * {@link ApiError.misconfigured}.
   */
  operatorDetail?: string;

  constructor(
    status: HttpStatus,
    code: ApiErrorCode,
    message: string | string[],
    details?: ApiErrorDetails,
  ) {
    // `error` must carry the HTTP reason phrase ("Conflict", "Not Found", …),
    // which is what Nest's own exceptions put there and what the documented
    // envelope promises. Omitting it does not leave the field absent — the
    // exception filter falls back to its initial value, so every migrated throw
    // site would report `"error": "Internal Server Error"` alongside a correct
    // 409 or 404. `STATUS_CODES` is the same table Nest derives its phrases
    // from, so the two stay consistent for un-migrated throws.
    super(
      {
        statusCode: status,
        code,
        error: reasonPhrase(status),
        message,
        ...(details ? { details } : {}),
      },
      status,
    );
    this.code = code;
    if (details) this.details = details;
  }

  static badRequest(code: ApiErrorCode, message: string | string[]): ApiError {
    return new ApiError(HttpStatus.BAD_REQUEST, code, message);
  }

  static notFound(message: string, code = ApiErrorCode.NotFound): ApiError {
    return new ApiError(HttpStatus.NOT_FOUND, code, message);
  }

  static conflict(code: ApiErrorCode, message: string): ApiError {
    return new ApiError(HttpStatus.CONFLICT, code, message);
  }

  static forbidden(code: ApiErrorCode, message: string): ApiError {
    return new ApiError(HttpStatus.FORBIDDEN, code, message);
  }

  static unauthorized(code: ApiErrorCode, message: string): ApiError {
    return new ApiError(HttpStatus.UNAUTHORIZED, code, message);
  }

  static unavailable(code: ApiErrorCode, message: string): ApiError {
    return new ApiError(HttpStatus.SERVICE_UNAVAILABLE, code, message);
  }

  /**
   * `503 misconfigured`: `message` says what the deployment cannot do, in words
   * that name no provider and no setting; `operatorDetail` (the env var to set)
   * goes to the log only.
   */
  static misconfigured(message: string, operatorDetail: string): ApiError {
    const error = new ApiError(
      HttpStatus.SERVICE_UNAVAILABLE,
      ApiErrorCode.Misconfigured,
      message,
    );
    error.operatorDetail = operatorDetail;
    return error;
  }

  static badGateway(code: ApiErrorCode, message: string): ApiError {
    return new ApiError(HttpStatus.BAD_GATEWAY, code, message);
  }

  static gone(code: ApiErrorCode, message: string): ApiError {
    return new ApiError(HttpStatus.GONE, code, message);
  }

  /** A well-formed request this resource refuses on its merits, e.g. a wrong code. */
  static unprocessable(
    code: ApiErrorCode,
    message: string,
    details?: ApiErrorDetails,
  ): ApiError {
    return new ApiError(
      HttpStatus.UNPROCESSABLE_ENTITY,
      code,
      message,
      details,
    );
  }
}

/**
 * Fallback `code` for exceptions thrown before/outside the `ApiError` migration,
 * so the field is always present and an integrator can rely on it existing.
 */
const CODE_BY_STATUS: Readonly<Record<number, ApiErrorCode>> = {
  [HttpStatus.BAD_REQUEST]: ApiErrorCode.ValidationFailed,
  [HttpStatus.UNAUTHORIZED]: ApiErrorCode.NoAuthenticatedConsumer,
  [HttpStatus.FORBIDDEN]: ApiErrorCode.InsufficientScope,
  [HttpStatus.NOT_FOUND]: ApiErrorCode.NotFound,
  [HttpStatus.CONFLICT]: ApiErrorCode.IdempotencyConflict,
  [HttpStatus.SERVICE_UNAVAILABLE]: ApiErrorCode.ProviderUnavailable,
  [HttpStatus.BAD_GATEWAY]: ApiErrorCode.ProviderError,
  // Without these three, an upstream timeout, an unprocessable body and a rate
  // limit all fell through to `internal_error` — telling an integrator their
  // own valid request hit a bug in this service.
  [HttpStatus.GATEWAY_TIMEOUT]: ApiErrorCode.ProviderUnavailable,
  [HttpStatus.UNPROCESSABLE_ENTITY]: ApiErrorCode.ValidationFailed,
  [HttpStatus.TOO_MANY_REQUESTS]: ApiErrorCode.RateLimited,
  // Raised by multer (via Nest's `PayloadTooLargeException`), never by a throw
  // site of ours, so the status is the only place a code can come from.
  [HttpStatus.PAYLOAD_TOO_LARGE]: ApiErrorCode.PayloadTooLarge,
};

export function defaultCodeForStatus(status: number): string {
  return CODE_BY_STATUS[status] ?? ApiErrorCode.Internal;
}
