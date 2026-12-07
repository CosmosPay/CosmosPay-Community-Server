import { ApiProperty, ApiSchema, OmitType } from '@nestjs/swagger';
import { CCTP_TRANSFER_STAGES } from '@/cctp/cctp-iris';
import { CCTP_CHAIN_IDS } from '@/cctp/cctp.constants';

/** USDC on Stellar: the classic asset and its Stellar Asset Contract. */
@ApiSchema({
  description:
    'USDC on Stellar: the classic asset (code and issuer) and its Stellar Asset Contract.',
})
export class CctpTokenEntity {
  @ApiProperty({ example: 'USDC', description: 'The Stellar asset code.' })
  code!: string;

  @ApiProperty({
    example: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    description: "The asset's issuer account.",
  })
  issuer!: string;

  @ApiProperty({
    example: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
    description: "The asset's Stellar Asset Contract (SAC).",
  })
  contract!: string;
}

/** One network USDC can be sent to from Stellar. */
@ApiSchema({
  description: 'One destination network USDC can be sent to from Stellar.',
})
export class CctpRouteEntity {
  @ApiProperty({
    enum: CCTP_CHAIN_IDS,
    example: 'base',
    description: 'The id requests name this network with (`to`).',
  })
  chain!: string;

  @ApiProperty({ example: 'Base', description: "The network's display name." })
  name!: string;

  @ApiProperty({
    example: 6,
    description: "The network's domain in the USDC bridge.",
  })
  domain!: number;

  @ApiProperty({
    example: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
    description: 'Native USDC on that network: what is minted.',
  })
  token!: string;

  @ApiProperty({
    enum: ['evm', 'solana'],
    example: 'evm',
    description:
      'The recipient it takes: an EVM address, or a Solana wallet address ' +
      '(its USDC token account receives it).',
  })
  recipient!: string;
}

/** Response of `GET /v1/cctp/routes`. */
@ApiSchema({
  description:
    'The networks USDC can be sent to from Stellar, with the contracts a ' +
    'transfer goes through.',
})
export class CctpRoutesEntity {
  @ApiProperty({
    example: 'public',
    description: 'Always `public`: transfers leave Stellar mainnet only.',
  })
  network!: string;

  @ApiProperty({
    example: true,
    description:
      'Whether this API key can send USDC this way: true for a prod (mainnet) ' +
      'key. A dev (testnet) key gets `false` and no routes.',
  })
  available!: boolean;

  @ApiProperty({
    type: CctpTokenEntity,
    description:
      'USDC on Stellar: its classic asset and Stellar Asset Contract.',
  })
  token!: CctpTokenEntity;

  @ApiProperty({
    example: 27,
    description: "Stellar's domain in the USDC bridge.",
  })
  domain!: number;

  @ApiProperty({
    example: 'CBZV3HBP672BV7FF3ZILVT4CNPW3N5V2WTJ2LAGOAYW5R7L2D5SLUDFZ',
    description:
      'The router contract the transaction calls (`exec`): it makes the ' +
      'commission payment, the approval and the burn under one authorization.',
  })
  router!: string;

  @ApiProperty({
    example: 'CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL',
    description:
      'The bridge contract that burns the USDC (`deposit_for_burn_with_hook`).',
  })
  tokenMessengerMinter!: string;

  @ApiProperty({
    type: [CctpRouteEntity],
    description:
      'The destination networks, Ethereum first and then by name. Empty for a dev (testnet) key.',
  })
  routes!: CctpRouteEntity[];
}

/** Response of `POST /v1/cctp/quote`: pricing only, nothing is persisted. */
@ApiSchema({
  description:
    'The price of a USDC transfer from Stellar: the commission, what is burned, ' +
    'the bridge fee ceiling and what arrives at worst. Nothing is persisted.',
})
export class CctpQuoteEntity {
  @ApiProperty({ enum: CCTP_CHAIN_IDS, example: 'base' })
  to!: string;

  @ApiProperty({
    example: 6,
    description: "The destination's domain: what the transaction names it by.",
  })
  domain!: number;

  @ApiProperty({
    example: '25',
    description: 'USDC the holder pays, commission included.',
  })
  amount!: string;

  @ApiProperty({
    example: 50,
    description:
      "The plan's commission rate in basis points; 0 when none is charged.",
  })
  feeBps!: number;

  @ApiProperty({
    example: '0.125',
    description: 'The commission in USDC, taken out of `amount`.',
  })
  feeAmount!: string;

  @ApiProperty({
    example: '24.875',
    description:
      'USDC burned on Stellar: `amount` less the commission, without a 7th decimal.',
  })
  amountBurned!: string;

  @ApiProperty({
    example: '0',
    description:
      'The 7th decimal the bridge cannot carry: it stays in the account.',
  })
  dust!: string;

  @ApiProperty({
    example: '0.065144',
    description:
      "The bridge fee ceiling (the relayer's mint and the protocol fee), taken " +
      'out of the burn on the destination. The bridge may charge all of it.',
  })
  maxFee!: string;

  @ApiProperty({
    example: '24.809856',
    description:
      'USDC minted on the destination at worst: `amountBurned` less `maxFee`.',
  })
  amountReceived!: string;

  @ApiProperty({
    enum: ['fast', 'standard'],
    example: 'fast',
    description: 'The finality the burn asks for.',
  })
  finality!: string;

  @ApiProperty({
    example: 1000,
    description: 'The same, as the burn spells it (1000 fast, 2000 standard).',
  })
  minFinalityThreshold!: number;

  @ApiProperty({
    example: false,
    description:
      "Solana only: the relayer also opens the recipient's USDC token account, " +
      'and `maxFee` includes that.',
  })
  recipientSetup!: boolean;

  @ApiProperty({
    example: 60,
    description:
      'About how long the transfer takes, burn to mint. An estimate.',
  })
  timeEstimateSeconds!: number;

  @ApiProperty({
    example: '1',
    description: 'The smallest `amount` a transfer takes.',
  })
  minAmount!: string;

  @ApiProperty({
    example: '10000000',
    description: 'The most one transfer can burn.',
  })
  maxAmount!: string;
}

/** Response of `POST /v1/cctp/transfers`: the transaction to sign. */
@ApiSchema({
  description:
    'A USDC transfer built for its holder: the quote it was priced at and the ' +
    'unsigned Soroban transaction, with the token that submits it.',
})
export class CctpTransferEntity extends CctpQuoteEntity {
  @ApiProperty({
    example: 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ',
    description:
      'The holder: the transaction source and the account that signs.',
  })
  source!: string;

  @ApiProperty({
    example: '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed',
    description:
      'The recipient on the destination, as requested (EVM in EIP-55).',
  })
  recipient!: string;

  @ApiProperty({
    example:
      '000000000000000000000000' + '5aaeb6053f3e94c9b9a09f33669435e7ef1beaed',
    description:
      'The `mint_recipient` the burn names (32 bytes, hex): the EVM address left ' +
      "padded, or the recipient's USDC token account on Solana.",
  })
  mintRecipient!: string;

  @ApiProperty({
    example: '636374702d666f72776172640000000000000000000000000000000000000000',
    description:
      'The hook data the burn carries (hex): the forwarding request, with the ' +
      'token account setup on Solana when `recipientSetup`.',
  })
  hookData!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'GALSKFBPXLG34WYJ7RFT3HQ26HKNLB3WOOTJAOGQBD3JLEEJKJWLQLUM',
    description: 'Where the commission is paid; null when there is none.',
  })
  feeWallet!: string | null;

  @ApiProperty({
    example: '0.0417170',
    description:
      "The transaction's network fee in XLM (inclusion plus resources).",
  })
  networkFee!: string;

  @ApiProperty({
    example: 'AAAAAgAAAABx…(base64 XDR)…AAAAAAAAAAA=',
    description: 'The unsigned transaction (base64 XDR): one router `exec`.',
  })
  xdr!: string;

  @ApiProperty({
    example: '117f0dc0595c61fad32e8c0325f9f39269ab79e23e62b64421f706c854990f4d',
    description:
      "The transaction's hash (64 hex): what the status route reads it by.",
  })
  txHash!: string;

  @ApiProperty({
    example: 'q9V3vYb1oV8m8b7J0uY0p8u9Z2nq3o2b2kD1V4m3pQw',
    description:
      'Send it back with the signed transaction to `POST /v1/cctp/transfers/submit`.',
  })
  submitToken!: string;

  @ApiProperty({
    example: 65769933,
    description: 'The ledger the approval of the burn lapses at.',
  })
  expirationLedger!: number;

  @ApiProperty({
    example: '2026-12-07T18:05:00.000Z',
    description: 'When the transaction stops being valid (its time bounds).',
  })
  expiresAt!: string;
}

/** Response of `POST /v1/cctp/transfers/submit`. */
@ApiSchema({
  description: 'Where the relayed transaction stands on the Stellar ledger.',
})
export class CctpSubmitResultEntity {
  @ApiProperty({
    example: '117f0dc0595c61fad32e8c0325f9f39269ab79e23e62b64421f706c854990f4d',
    description: "The transaction's hash.",
  })
  hash!: string;

  @ApiProperty({
    enum: ['SUCCESS', 'FAILED', 'PENDING', 'ERROR'],
    example: 'SUCCESS',
    description:
      '`SUCCESS`: applied, the USDC is burned. `FAILED`: applied and failed ' +
      '(the network fee was charged, no USDC moved). `PENDING`: accepted but not ' +
      'on a ledger within 30 seconds; follow the status route. `ERROR`: the ' +
      'network refused it; nothing was charged.',
  })
  status!: string;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 65768937,
    description: 'The ledger that applied it; null until one did.',
  })
  ledger!: number | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: null,
    description: 'Why it failed or was refused (result codes); null otherwise.',
  })
  error!: string | null;
}

/** Response of `GET /v1/cctp/transfers/{hash}`. */
@ApiSchema({
  description: 'Where a USDC transfer stands, burn to mint.',
})
export class CctpTransferStatusEntity extends OmitType(CctpSubmitResultEntity, [
  'status',
  'ledger',
] as const) {
  @ApiProperty({
    enum: CCTP_TRANSFER_STAGES,
    example: 'complete',
    description:
      '`pending`: not on the Stellar ledger. `attesting`: burned, the bridge ' +
      'has not attested it yet. `forwarding`: attested, the relayer is minting. ' +
      '`complete`: minted on the destination. `failed`: the burn failed on ' +
      'Stellar, or the relayer could not mint.',
  })
  status!: string;

  @ApiProperty({
    enum: CCTP_CHAIN_IDS,
    nullable: true,
    example: 'base',
    description: 'The destination, once the bridge reports the message.',
  })
  to!: string | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 6,
    description:
      "The destination's domain, once the bridge reports the message.",
  })
  domain!: number | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '68.080712',
    description: 'USDC burned, once the bridge reports the message.',
  })
  amountBurned!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '0.080712',
    description: 'The bridge fee charged; null until the mint.',
  })
  fee!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '68',
    description: 'USDC minted on the destination; null until the mint.',
  })
  amountReceived!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example:
      '0x5abe672c27abd18c4b9c489fe5650293ca5bfedba7dbc4637a6acbff6e7dab2f',
    description: "The relayer's transaction on the destination, once sent.",
  })
  forwardTxHash!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example:
      '0x5abe672c27abd18c4b9c489fe5650293ca5bfedba7dbc4637a6acbff6e7dab2f',
    description: 'The destination transaction that minted, once complete.',
  })
  destinationTxHash!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: null,
    description: 'Why the attestation is delayed, as the bridge says it.',
  })
  delayReason!: string | null;
}
