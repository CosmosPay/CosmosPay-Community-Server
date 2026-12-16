import { ApiProperty, ApiPropertyOptional, ApiSchema } from '@nestjs/swagger';
import { WALLET_CHAINS } from '@/chains/wallet-chains';
import {
  WALLET_APP_METHODS,
  WALLET_APP_MODES,
  WALLET_APP_OAUTH_METHODS,
  WALLET_APP_REVIEWS,
  WALLET_APP_STATUSES,
} from '@/wallet-apps/wallet-apps.constants';

@ApiSchema({ description: 'How many people use an app.' })
export class WalletAppUserCountsEntity {
  @ApiProperty({ example: 1240, description: 'Users who ever signed in.' })
  total!: number;

  @ApiProperty({
    example: 310,
    description: 'Users who signed in or renewed a token in the last 30 days.',
  })
  active30d!: number;
}

@ApiSchema({
  description:
    'Cosmos’s review of a shared app: it signs nobody in until it is approved.',
})
export class WalletAppReviewEntity {
  @ApiProperty({ enum: WALLET_APP_REVIEWS, example: 'pending' })
  status!: string;

  @ApiProperty({
    nullable: true,
    example:
      'A loyalty program: members spend points from the Cosmos Pay Wallet they already use.',
    description: 'What the developer asked for.',
  })
  request!: string | null;

  @ApiProperty({
    nullable: true,
    example: null,
    description: 'Cosmos’s reason, when it rejected the request.',
  })
  note!: string | null;

  @ApiProperty({ nullable: true, example: null })
  reviewedAt!: Date | null;
}

@ApiSchema({ description: 'One of the app’s identity token signing keys.' })
export class WalletAppKeyEntity {
  @ApiProperty({
    example: 'NzbLsXh8uDCcd-6MNwXF4W_7noWXFZAfHkxZsRGC9Xs',
    description: 'The `kid` of the tokens it signs (its RFC 7638 thumbprint).',
  })
  kid!: string;

  @ApiProperty({
    enum: ['active', 'retired'],
    example: 'active',
    description:
      '`active` signs new tokens. `retired` signs nothing and stays in the key set until the tokens it signed expire.',
  })
  status!: string;

  @ApiProperty({ example: '2026-12-06T20:00:00.000Z' })
  createdAt!: Date;

  @ApiProperty({ nullable: true, example: null })
  retiredAt!: Date | null;
}

@ApiSchema({ description: 'The app’s signing keys, the active one first.' })
export class WalletAppKeyListEntity {
  @ApiProperty({ type: [WalletAppKeyEntity] })
  data!: WalletAppKeyEntity[];
}

@ApiSchema({
  description:
    'The app’s own OAuth client for one provider, optional: without one, Google and GitHub sign the app’s users in through Cosmos Pay’s own sign-in.',
})
export class WalletAppOAuthClientEntity {
  @ApiProperty({ enum: WALLET_APP_OAUTH_METHODS, example: 'google' })
  method!: string;

  @ApiProperty({
    nullable: true,
    example: '1234567890-abc123.apps.googleusercontent.com',
    description: 'The client id saved, or null when the app has none yet.',
  })
  clientId!: string | null;

  @ApiProperty({
    nullable: true,
    example:
      'https://auth.example.com/source/oauth/callback/wa-3f9a2c71d04e8b5a6c1f2e90-google/',
    description:
      'The redirect URI to register in the provider’s console, known before the client is saved. Null when this deployment cannot hold app clients.',
  })
  redirectUri!: string | null;

  @ApiProperty({ nullable: true, example: '2026-12-06T20:00:00.000Z' })
  updatedAt!: Date | null;
}

@ApiSchema({
  description: 'An app that signs its own users in with Cosmos wallet sign-in.',
})
export class WalletAppEntity {
  @ApiProperty({
    example: 'app_3f9a2c71d04e8b5a6c1f2e90',
    description:
      'Public: send it as `X-Cosmos-App` from the app’s pages. It is also the `aud` of the app’s identity tokens.',
  })
  id!: string;

  @ApiProperty({ example: 'Acme Rewards' })
  name!: string;

  @ApiProperty({ nullable: true, example: 'https://acme.example/logo.png' })
  logoUrl!: string | null;

  @ApiProperty({
    example: false,
    description:
      "Whether the sign-in code email shows the logo beside the app's name. It does once the logo's domain serves `/.well-known/cosmos-pay.json` with this app's id in `walletApps` and the app is saved with that logo; any other logo stays on the developer platform.",
  })
  logoInEmail!: boolean;

  @ApiProperty({ enum: WALLET_APP_MODES, example: 'isolated' })
  mode!: string;

  @ApiProperty({ type: [String], example: ['https://acme.example'] })
  allowedOrigins!: string[];

  @ApiProperty({ type: [String], example: ['https://acme.example/auth/done'] })
  returnUrls!: string[];

  @ApiProperty({
    enum: WALLET_APP_METHODS,
    isArray: true,
    example: ['google', 'email'],
  })
  methods!: string[];

  @ApiProperty({
    enum: WALLET_CHAINS,
    isArray: true,
    example: ['stellar', 'solana'],
    description:
      'The chains the app’s users hold wallets on. A sign-in attaches a new wallet ' +
      'only on these, and the identity token lists only the wallets on these.',
  })
  chains!: string[];

  @ApiProperty({ enum: WALLET_APP_STATUSES, example: 'active' })
  status!: string;

  @ApiProperty({
    type: WalletAppReviewEntity,
    nullable: true,
    description: 'A shared app’s review by Cosmos; null for an isolated app.',
  })
  review!: WalletAppReviewEntity | null;

  @ApiProperty({
    nullable: true,
    example:
      'https://api.example.com/v1/wallet-apps/jwks/app_3f9a2c71d04e8b5a6c1f2e90',
    description:
      'The app’s own key set, which its identity tokens verify against. Null when this deployment issues no identity tokens.',
  })
  jwksUrl!: string | null;

  @ApiProperty({ example: '2026-12-06T20:00:00.000Z' })
  createdAt!: Date;

  @ApiProperty({ example: '2026-12-06T20:00:00.000Z' })
  updatedAt!: Date;

  @ApiPropertyOptional({
    type: WalletAppUserCountsEntity,
    description: 'Only on the read of one app.',
  })
  users?: WalletAppUserCountsEntity;

  @ApiPropertyOptional({
    type: [WalletAppKeyEntity],
    description: 'Only on the read of one app: its signing keys, active first.',
  })
  keys?: WalletAppKeyEntity[];

  @ApiPropertyOptional({
    type: [WalletAppOAuthClientEntity],
    description:
      'Only on the read of one app: its own OAuth client for each provider that can take one.',
  })
  oauthClients?: WalletAppOAuthClientEntity[];
}

@ApiSchema({ description: 'The app that was deleted.' })
export class WalletAppDeletedEntity {
  @ApiProperty({
    example: 'app_4ed6be99970b653bc925ed55',
    description: 'Id of the deleted app.',
  })
  id!: string;

  @ApiProperty({ example: true, description: 'Always true.' })
  deleted!: boolean;
}

@ApiSchema({ description: 'The organization’s wallet apps, newest first.' })
export class WalletAppListEntity {
  @ApiProperty({ type: [WalletAppEntity] })
  data!: WalletAppEntity[];

  @ApiProperty({ example: 2 })
  total!: number;
}

@ApiSchema({ description: 'One wallet the user holds in the app.' })
export class WalletAppUserWalletEntity {
  @ApiProperty({ example: 'stellar' })
  chain!: string;

  @ApiProperty({
    example: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
  })
  address!: string;
}

@ApiSchema({ description: 'One person who signed in to the app.' })
export class WalletAppUserEntity {
  @ApiProperty({
    example: 'cmabc123def456ghi789jkl0',
    description:
      'The user’s id in this app, the `sub` of their identity tokens. The same person has a different id in each app.',
  })
  id!: string;

  @ApiProperty({ example: 'ana@example.com' })
  email!: string;

  @ApiProperty({ example: 'Ana' })
  name!: string;

  @ApiProperty({ nullable: true, example: null })
  avatar!: string | null;

  @ApiProperty({
    example: 'google',
    description: 'How the email was proven the last time.',
  })
  method!: string;

  @ApiProperty({ type: [WalletAppUserWalletEntity] })
  wallets!: WalletAppUserWalletEntity[];

  @ApiProperty({ example: '2026-12-06T20:00:00.000Z' })
  createdAt!: Date;

  @ApiProperty({ example: '2026-12-06T21:00:00.000Z' })
  lastSeenAt!: Date;
}

@ApiSchema({
  description: 'A page of an app’s users, most recently seen first.',
})
export class WalletAppUserListEntity {
  @ApiProperty({ type: [WalletAppUserEntity] })
  data!: WalletAppUserEntity[];

  @ApiProperty({ example: 1240 })
  total!: number;

  @ApiProperty({ example: 50 })
  take!: number;

  @ApiProperty({ example: 0 })
  skip!: number;
}

@ApiSchema({ description: 'One public key in the identity token key set.' })
export class WalletAppJwkEntity {
  @ApiProperty({ example: 'OKP' })
  kty!: string;

  @ApiProperty({ example: 'Ed25519' })
  crv!: string;

  @ApiProperty({ example: '11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo' })
  x!: string;

  @ApiProperty({ example: 'NzbLsXh8uDCcd-6MNwXF4W_7noWXFZAfHkxZsRGC9Xs' })
  kid!: string;

  @ApiProperty({ example: 'EdDSA' })
  alg!: string;

  @ApiProperty({ example: 'sig' })
  use!: string;
}

@ApiSchema({
  description:
    'The keys that sign one app’s identity tokens (RFC 7517). Verify a token against the key whose `kid` it names.',
})
export class WalletAppJwksEntity {
  @ApiProperty({ type: [WalletAppJwkEntity] })
  keys!: WalletAppJwkEntity[];
}
