import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiError } from '@/common/errors/api-error';
import {
  requestUpstreamJson,
  UpstreamStatusError,
} from '@/common/upstream-http';
import type {
  AppConfig,
  MantecaEnvironmentConfig,
  StellarNetwork,
} from '@/config/configuration';
import {
  isMantecaEnvironmentComplete,
  mantecaPrefixOf,
} from '@/native-plugins/manteca/manteca-config';
import {
  LOCAL_PAYMENTS_SERVICE,
  MANTECA_API_KEY_HEADER,
  MANTECA_PROVIDER,
  MANTECA_TIMEOUT_MS,
  type DocumentSide,
} from '@/native-plugins/manteca/manteca.constants';

/** `personalData` of `POST /crypto/v2/onboarding-actions/initial`, as far as this plugin sends it. */
export interface MantecaPersonalData {
  name: string;
  surname: string;
  sex: 'F' | 'M' | 'X';
  work: string;
  birthDate: string;
  phoneNumber: string;
  nationality: string;
  maritalStatus: 'Soltero' | 'Casado' | 'Divorciado' | 'Viudo' | 'Otros';
  isPep: boolean;
  isFep: boolean;
  isFacta: boolean;
  address?: {
    street: string;
    numeration?: string;
    floor?: string;
    apartment?: string;
    locality?: string;
    province?: string;
    postalCode?: string;
  };
}

/** `POST /crypto/v2/onboarding-actions/initial`: a person, in the end-user model. */
export interface CreateMantecaUserRequest {
  email: string;
  legalId: string;
  exchange: string;
  externalId: string;
  type: 'INDIVIDUAL';
  personalData?: MantecaPersonalData;
}

/** The fields this plugin reads of the provider's answers; everything is checked before use. */
export type MantecaRecord = Record<string, unknown>;

/**
 * The regional payments partner's API as this plugin uses it: the one place
 * that builds its URLs, holds its key and calls it (through
 * `requestUpstreamJson`, under {@link LOCAL_PAYMENTS_SERVICE}).
 *
 * Two environments, one per network: production (`MANTECA_*`) for `public`,
 * the sandbox (`MANTECA_SANDBOX_*`) for `testnet`. The key is account-wide and
 * goes only in the `md-api-key` header. Every call carries or returns a
 * person's data (a tax id, an email, a name), so every one is a
 * `personalData` request: a refusal is logged by its key names alone and
 * thrown as an {@link UpstreamStatusError} for the caller to map, never
 * relayed as the provider wrote it.
 */
@Injectable()
export class MantecaClient {
  private readonly logger = new Logger(MantecaClient.name);

  constructor(private readonly config: ConfigService<AppConfig, true>) {}

  /** Whether `network`'s environment can be called at all. */
  isConfigured(network: StellarNetwork): boolean {
    return isMantecaEnvironmentComplete(this.environment(network));
  }

  /** Creates a person (status `ONBOARDING`); `externalId` is this service's own id for them. */
  createUser(
    network: StellarNetwork,
    body: CreateMantecaUserRequest,
  ): Promise<MantecaRecord> {
    return this.call(
      network,
      'POST',
      '/crypto/v2/onboarding-actions/initial',
      body,
    );
  }

  /**
   * A person by any of their ids (the provider's `numberId`, its object id,
   * or our `externalId`), or null when the provider knows none.
   */
  async user(
    network: StellarNetwork,
    userAnyId: string,
  ): Promise<MantecaRecord | null> {
    try {
      return await this.call<MantecaRecord>(
        network,
        'GET',
        `/crypto/v2/users/${encodeURIComponent(userAnyId)}`,
      );
    } catch (error) {
      if (error instanceof UpstreamStatusError && error.status === 404) {
        return null;
      }
      throw error;
    }
  }

  /**
   * A one-time link the identity document's `side` is uploaded to (a `PUT`
   * of the file, within 90 seconds). The file never passes through this
   * service.
   */
  identityUploadUrl(
    network: StellarNetwork,
    body: { userAnyId: string; side: DocumentSide; fileName: string },
  ): Promise<MantecaRecord> {
    return this.call(
      network,
      'POST',
      '/crypto/v2/onboarding-actions/upload-identity-image',
      body,
    );
  }

  private environment(network: StellarNetwork): MantecaEnvironmentConfig {
    return this.config.get('manteca', { infer: true }).environments[network];
  }

  /** The environment, refused as `misconfigured` before any call when it is incomplete. */
  private ready(network: StellarNetwork): MantecaEnvironmentConfig {
    const environment = this.environment(network);
    if (!isMantecaEnvironmentComplete(environment)) {
      throw ApiError.misconfigured(
        'Local payments are not available on this deployment.',
        `${mantecaPrefixOf(network)}API_KEY and ${mantecaPrefixOf(network)}WEBHOOK_SECRET must both be set`,
      );
    }
    return environment;
  }

  private call<T>(
    network: StellarNetwork,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<T> {
    const environment = this.ready(network);
    return requestUpstreamJson<T>(
      {
        provider: MANTECA_PROVIDER,
        service: LOCAL_PAYMENTS_SERVICE,
        keyEnv: `${mantecaPrefixOf(network)}API_KEY`,
        method,
        url: `${environment.apiUrl}${path}`,
        headers: { [MANTECA_API_KEY_HEADER]: environment.apiKey },
        ...(body === undefined ? {} : { body }),
        timeoutMs: MANTECA_TIMEOUT_MS,
        personalData: true,
      },
      this.logger,
    );
  }
}
