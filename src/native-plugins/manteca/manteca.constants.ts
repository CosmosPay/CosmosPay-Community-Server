/**
 * The `manteca` native plugin's tunables and the provider's own vocabulary.
 *
 * Manteca is the regional payments partner: ramps between local money and
 * stablecoins, local QR payments and virtual accounts across Latin America.
 * This first release serves only what every one of those needs first: the
 * account holder's identity verification (the provider's "end-user" model,
 * where the provider runs the KYC and each person is one provider user).
 */

/** How the logs name the provider. Never a client: see `LOCAL_PAYMENTS_SERVICE`. */
export const MANTECA_PROVIDER = 'Manteca';

/** How a client is told about the provider (`src/common/provider-names.constants.ts`). */
export const LOCAL_PAYMENTS_SERVICE = 'the regional payments partner';

/** The header the provider reads the API key from. */
export const MANTECA_API_KEY_HEADER = 'md-api-key';

/** The header a webhook delivery carries its signature in: hex HMAC-SHA256 under the webhook secret. */
export const MANTECA_SIGNATURE_HEADER = 'md-webhook-signature';

/** A signature as the provider sends it: 64 hex characters. */
export const MANTECA_SIGNATURE_RE = /^[0-9a-fA-F]{64}$/;

/**
 * How long a call to the provider may take. Its documented webhook budget is
 * ten seconds; an API call is held to the same, so a slow provider is a 504
 * and not a request that outlives the client's own timeout.
 */
export const MANTECA_TIMEOUT_MS = 10_000;

/**
 * The countries a person can be verified in, as the provider's `exchange`
 * names them, keyed by ISO 3166-1 alpha-2 (what this API takes). The
 * countries whose local money the provider moves and that its onboarding
 * documents; `GLOBAL` and the European exchanges are left out until a
 * product here needs them.
 */
export const MANTECA_EXCHANGES = {
  AR: 'ARGENTINA',
  BO: 'BOLIVIA',
  BR: 'BRAZIL',
  CL: 'CHILE',
  CO: 'COLOMBIA',
  CR: 'COSTA_RICA',
  GT: 'GUATEMALA',
  MX: 'MEXICO',
  PA: 'PANAMA',
  PE: 'PERU',
  PH: 'PHILIPPINES',
  PY: 'PARAGUAY',
} as const;
export type LocalPaymentsCountry = keyof typeof MANTECA_EXCHANGES;
export const LOCAL_PAYMENTS_COUNTRIES = Object.keys(
  MANTECA_EXCHANGES,
) as LocalPaymentsCountry[];

/**
 * A verification as this service reports it:
 *
 * - `none`: the account has not started one on the key's network;
 * - `onboarding`: the person exists at the provider and has required tasks left;
 * - `active`: every required task is complete, the person may operate;
 * - `inactive`: the provider disabled or blocked the person (a PEP flag waiting
 *   for documentation reads the same until it is approved).
 */
export const VERIFICATION_STATUSES = [
  'none',
  'onboarding',
  'active',
  'inactive',
] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

/** The provider's user statuses, as this service names them. Anything else is not applied. */
export const MANTECA_USER_STATUSES: Record<string, VerificationStatus> = {
  ONBOARDING: 'onboarding',
  ACTIVE: 'active',
  INACTIVE: 'inactive',
};

/** A task's status at the provider. Anything else reads as `pending`. */
export const VERIFICATION_TASK_STATUSES = [
  'pending',
  'in_progress',
  'failed',
  'completed',
  'expired',
] as const;
export type VerificationTaskStatus =
  (typeof VERIFICATION_TASK_STATUSES)[number];

/**
 * The onboarding tasks a caller is told about, by the provider's name. A task
 * the provider adds later is not reported until it has a row here: a client
 * cannot act on a name nobody documented. The values are what the API
 * publishes (lower snake case, naming no provider).
 */
export const MANTECA_TASKS: Record<string, string> = {
  EMAIL_VALIDATION: 'email_validation',
  IDENTITY_DECLARATION: 'identity_declaration',
  BASIC_PERSONAL_DATA_DEFINITION: 'personal_data',
  BASIC_PERSONAL_DATA_DEFINITION_VA: 'personal_data_accounts',
  TYC_ACCEPTANCE: 'terms_acceptance',
  POLITICAL_CONSTRAINTS_VALIDATION: 'political_exposure',
  SECURITY_VALIDATION: 'security_validation',
  BANK_ACCOUNT_DEFINITION: 'bank_account',
  FEP_DOCUMENTATION_VALIDATION: 'fep_documentation',
  PEP_DOCUMENTATION_VALIDATION: 'pep_documentation',
  IDENTITY_VALIDATION: 'identity_document',
  SELFIE_VALIDATION: 'selfie',
  EXTERNAL_LIVENESS_VALIDATION: 'liveness',
};

/** The sides of an identity document, as the provider takes them (a passport sends its page as both). */
export const DOCUMENT_SIDES = ['FRONT', 'BACK'] as const;
export type DocumentSide = (typeof DOCUMENT_SIDES)[number];

/**
 * The file name an upload is announced with: letters, digits, `.`, `_`, `-`
 * and one of the image or PDF extensions the provider reads. The provider
 * keys the stored file by it, so it must say what the file is.
 */
export const DOCUMENT_FILE_NAME_RE =
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(?:jpe?g|png|pdf|heic|webp)$/i;

/**
 * How long the provider's upload link accepts the file, in seconds. Fixed by
 * the provider: reported so a client asks for the link only when the file is
 * in hand.
 */
export const DOCUMENT_UPLOAD_TTL_S = 90;

/**
 * How often a read of a verification that is not yet active may ask the
 * provider again: the webhook says it first, and a page polling the
 * verification must not turn into a client polling the provider.
 */
export const VERIFICATION_REFRESH_MS = 30 * 1000;

/**
 * Starting a verification creates a person at the provider: five a minute is
 * room to fix a typo, not to fill the provider with people.
 */
export const VERIFICATION_RATE_LIMIT = {
  name: 'local-payments:verification',
  limit: 5,
  windowMs: 60 * 1000,
};

/** Upload links: two sides per document, and room to retry a failed upload. */
export const DOCUMENT_RATE_LIMIT = {
  name: 'local-payments:documents',
  limit: 10,
  windowMs: 60 * 1000,
};

/** The webhook events this plugin acts on in this release; every other one is stored and acknowledged. */
export const MANTECA_USER_EVENTS = [
  'USER_ONBOARDING_UPDATE',
  'USER_STATUS_UPDATE',
  'USER_CRIPTO_STATUS_UPDATE',
] as const;

/** The longest event name kept (the provider's are short upper-case words). */
export const MANTECA_EVENT_NAME_MAX = 64;
