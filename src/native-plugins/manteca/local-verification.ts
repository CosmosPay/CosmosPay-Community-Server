import { ApiError, ApiErrorCode } from '@/common/errors/api-error';
import type { UpstreamStatusError } from '@/common/upstream-http';
import {
  MANTECA_TASKS,
  MANTECA_USER_STATUSES,
  VERIFICATION_TASK_STATUSES,
  type LocalPaymentsCountry,
  type VerificationStatus,
  type VerificationTaskStatus,
} from '@/native-plugins/manteca/manteca.constants';

/**
 * A verification's rules, pure: what is kept of the provider's user, what a
 * caller is shown, and how a provider refusal becomes this service's error.
 *
 * Kept: the provider's user number, the status, each known task's `required`
 * and `status`, the country, the last three digits of the tax id and the
 * provider's own `updatedAt`. Never the tax id, the email, a name, an address
 * or a document: those go to the provider in the creation call and nowhere
 * else (never a log).
 */

/** One task as stored and shown: keyed by the provider's task name in the row. */
export interface StoredTask {
  required: boolean;
  status: VerificationTaskStatus;
}
export type StoredTasks = Record<string, StoredTask>;

/** What a provider user reads as, once checked. */
export interface UserSnapshot {
  numberId: string | null;
  externalId: string | null;
  /** Null when the record carries no status this service knows: the stored one stands. */
  status: VerificationStatus | null;
  /** Empty when the record carries no `onboarding` map: the stored tasks stand. */
  tasks: StoredTasks;
  /** The provider's own `updatedAt`, to order deliveries; null when absent or unreadable. */
  updatedAt: Date | null;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const text = (value: unknown): string | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
};

/** A task status as this service names it; anything unknown reads `pending`. */
export function taskStatusOf(value: unknown): VerificationTaskStatus {
  const lowered = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return (VERIFICATION_TASK_STATUSES as readonly string[]).includes(lowered)
    ? (lowered as VerificationTaskStatus)
    : 'pending';
}

/** The known tasks of a provider `onboarding` map, every other key dropped. */
export function readTasks(onboarding: unknown): StoredTasks {
  if (!isObject(onboarding)) return {};
  const tasks: StoredTasks = {};
  for (const name of Object.keys(MANTECA_TASKS)) {
    const task = onboarding[name];
    if (!isObject(task)) continue;
    tasks[name] = {
      required: task.required === true,
      status: taskStatusOf(task.status),
    };
  }
  return tasks;
}

/**
 * A provider user (a creation's `user`, a read, or a webhook's `data.user`),
 * as far as this service reads it. A missing or unknown status is null and a
 * missing task map is empty, so an event that reports only part of the user
 * never erases what another reported.
 */
export function readUser(record: unknown): UserSnapshot {
  const user = isObject(record) && isObject(record.user) ? record.user : record;
  const data = isObject(user) ? user : {};
  const rawStatus = text(data.status)?.toUpperCase() ?? '';
  const updatedAt = text(data.updatedAt);
  const parsed = updatedAt ? new Date(updatedAt) : null;
  return {
    numberId: text(data.numberId),
    externalId: text(data.externalId),
    status: MANTECA_USER_STATUSES[rawStatus] ?? null,
    tasks: readTasks(data.onboarding),
    updatedAt: parsed && !Number.isNaN(parsed.getTime()) ? parsed : null,
  };
}

/** The tasks of a stored row, each re-checked (the column is `jsonb`). */
export function storedTasks(value: unknown): StoredTasks {
  if (!isObject(value)) return {};
  const tasks: StoredTasks = {};
  for (const name of Object.keys(MANTECA_TASKS)) {
    const task = value[name];
    if (!isObject(task)) continue;
    tasks[name] = {
      required: task.required === true,
      status: taskStatusOf(task.status),
    };
  }
  return tasks;
}

/** One task, as a caller reads it. */
export interface VerificationTaskView {
  task: string;
  required: boolean;
  status: VerificationTaskStatus;
}

/** A verification, as a caller reads it. */
export interface VerificationView {
  status: VerificationStatus;
  country: LocalPaymentsCountry | null;
  taxIdHint: string | null;
  tasks: VerificationTaskView[];
  /** The required tasks not yet completed, by their published names. */
  pendingTasks: string[];
  updatedAt: Date | null;
}

/** The columns a view is built from. */
export interface VerificationRowView {
  status: string;
  country: string;
  taxIdHint: string;
  tasks: unknown;
  updatedAt: Date;
}

/** What a caller is shown of their verification (`none` without a row). */
export function toVerificationView(
  row: VerificationRowView | null,
): VerificationView {
  if (!row) {
    return {
      status: 'none',
      country: null,
      taxIdHint: null,
      tasks: [],
      pendingTasks: [],
      updatedAt: null,
    };
  }
  const tasks = storedTasks(row.tasks);
  const views = Object.entries(MANTECA_TASKS)
    .filter(([name]) => tasks[name])
    .map(([name, published]) => ({
      task: published,
      required: tasks[name].required,
      status: tasks[name].status,
    }));
  return {
    status: verificationStatusOf(row.status),
    country: row.country as LocalPaymentsCountry,
    taxIdHint: row.taxIdHint,
    tasks: views,
    pendingTasks: views
      .filter((task) => task.required && task.status !== 'completed')
      .map((task) => task.task),
    updatedAt: row.updatedAt,
  };
}

/** A stored status, re-checked; anything unexpected reads `onboarding`. */
export function verificationStatusOf(value: string): VerificationStatus {
  return value === 'active' || value === 'inactive' ? value : 'onboarding';
}

/** The last three digits of a tax id: what the row keeps of it. */
export function taxIdHint(legalId: string): string {
  return legalId.replace(/\D/g, '').slice(-3);
}

/**
 * Whether the provider refused a creation because the person (their tax id or
 * email) already exists at its company: this deployment's, under this
 * account or another.
 */
export function isIdentityConflict(failure: UpstreamStatusError): boolean {
  return (
    failure.status === 409 &&
    ['USER_EXISTS', 'PERSON_EXISTS'].some((word) => failure.mentions(word))
  );
}

/**
 * A provider refusal as this service's error. The provider's text is never
 * relayed (it may echo the tax id or the email it was sent); only its status
 * and its own error word decide the answer.
 *
 * - the person cannot be verified (deceased, under age, on a restriction
 *   list): `400 identity_refused`, the reason withheld;
 * - another refusal of the request: `400 provider_error` with `refused`;
 * - the key refused, or the provider does not know this company: `503 misconfigured`;
 * - the provider busy or failing: `503 local_payments_unavailable`.
 */
export function mantecaRefusal(
  failure: UpstreamStatusError,
  refused = 'The regional payments partner refused these details: check the tax id, the email and the personal data.',
): ApiError {
  if (
    failure.status === 400 &&
    ['IS_DEAD', 'IS_UNDER_AGE', 'IS_IN_LISTS'].some((word) =>
      failure.mentions(word),
    )
  ) {
    return ApiError.badRequest(
      ApiErrorCode.IdentityRefused,
      'This person cannot be verified for local payments.',
    );
  }
  if (failure.status === 400 || failure.status === 422) {
    return ApiError.badRequest(ApiErrorCode.ProviderError, refused);
  }
  if (
    failure.status === 401 ||
    failure.status === 403 ||
    (failure.status === 404 && failure.mentions('COMPANY_NF'))
  ) {
    return ApiError.misconfigured(
      'Local payments are not available on this deployment.',
      `${failure.provider} answered ${failure.status}: check the API key of this network`,
    );
  }
  return ApiError.unavailable(
    ApiErrorCode.LocalPaymentsUnavailable,
    'Local payments are not available right now: retry shortly.',
  );
}
