import { ApiProperty, ApiSchema } from '@nestjs/swagger';
import { EXPLORER_NETWORK_IDS } from '@/explorer/explorer-networks';
import { EXPLORER_WALLET_SOURCE } from '@/explorer/explorer.constants';

/** One wallet of the signed-in person's Cosmos Wallet account. */
@ApiSchema({
  description:
    "One wallet of the signed-in person's Cosmos Wallet account: the address " +
    'it signed up with, or a wallet it backed up.',
})
export class ExplorerWalletEntity {
  @ApiProperty({
    example: 'stellar',
    description:
      'The chain the wallet is on: `stellar`, `solana`, `monad` or `arc`.',
  })
  chain!: string;

  @ApiProperty({
    enum: EXPLORER_NETWORK_IDS,
    nullable: true,
    example: 'stellar',
    description:
      "The chain's mainnet explorer id. A wallet records no network tier, and " +
      "the same key is the same account on the chain's test network.",
  })
  network!: string | null;

  @ApiProperty({
    example: 'GCALNQQBXAPZ2WIRSDDBMSTAKCUH5SG6U76YBFLQLIXJTF7FE5AX7AOO',
  })
  address!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: null,
    description: 'Always null today: no label is stored for a wallet.',
  })
  label!: string | null;

  @ApiProperty({
    enum: [EXPLORER_WALLET_SOURCE],
    example: EXPLORER_WALLET_SOURCE,
  })
  source!: string;
}

/** One thing the person did through a Cosmos product. */
@ApiSchema({
  description:
    'One thing the signed-in person did through a Cosmos product, from the ' +
    "records this service keeps under the account's own API keys.",
})
export class ExplorerActivityEntity {
  @ApiProperty({
    example: 'cmh4x2k9a0001l70g8v5q3z2w',
    description: "The record's id in its own product.",
  })
  id!: string;

  @ApiProperty({
    example: 'swaps',
    description:
      'The product: `swaps`, `pay`, `bridge`, `liquidity`, `ramps` or ' +
      '`protected-payments` (the last two where this deployment runs them).',
  })
  product!: string;

  @ApiProperty({
    example: 'swap',
    description:
      'What happened: `swap`, `cross_chain_swap`, `usdt0_transfer`, ' +
      '`payment_link`, `payment_request`, `pool_deposit`, `pool_withdraw`, ' +
      '`p2p_buy`, `p2p_sell` or `protected_payment`.',
  })
  kind!: string;

  @ApiProperty({
    enum: EXPLORER_NETWORK_IDS,
    nullable: true,
    example: 'stellar',
    description:
      'Where it happened, as an explorer network id; null when unknown.',
  })
  network!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'a3f1c9e2b4d5a6c7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1',
    description:
      'The transaction, once it reached its network. Null before that: a ' +
      'transaction built and never sent is not shown.',
  })
  txHash!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '25.5',
    description: "A decimal string in the asset's own units.",
  })
  amount!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'XLM',
    description:
      "The asset's code; null where only a contract address is known.",
  })
  asset!: string | null;

  @ApiProperty({
    example: 'succeeded',
    description: "The record's own status, lower-case.",
  })
  status!: string;

  @ApiProperty({ example: '2026-12-03T14:05:00.000Z' })
  createdAt!: string;
}

/** `GET /v1/explorer/account`. */
@ApiSchema({
  description:
    "The signed-in person's Cosmos Wallet wallets and their latest activity. " +
    'Both empty when the sign-in has no verified email, or no account uses it.',
})
export class ExplorerAccountEntity {
  @ApiProperty({
    type: [ExplorerWalletEntity],
    description: 'One per network and address.',
  })
  wallets!: ExplorerWalletEntity[];

  @ApiProperty({
    type: [ExplorerActivityEntity],
    description: 'The latest 50 events across products, newest first.',
  })
  activity!: ExplorerActivityEntity[];
}
