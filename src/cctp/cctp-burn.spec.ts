import {
  Account,
  Address,
  Contract,
  Keypair,
  Networks,
  type Transaction,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import {
  authMatches,
  type CctpBurnCall,
  evmMintRecipient,
  forwardHook,
  isCctpCall,
  parseCctpEnvelope,
  priceCctp,
  protocolFee,
  routerExecArgs,
  routerInvocations,
  solanaBytes,
  solanaSetupHook,
  solanaUsdcAccount,
  withoutDust,
} from '@/cctp/cctp-burn';
import {
  CCTP_FORWARD_HOOK_HEX,
  CCTP_ROUTER,
  CCTP_ROUTES,
  CCTP_TOKEN_MESSENGER_MINTER,
  CCTP_USDC_SAC,
} from '@/cctp/cctp.constants';
import { ApiError, ApiErrorCode } from '@/common/errors/api-error';

/**
 * A real transfer: Stellar mainnet transaction 117f0dc0… (ledger 65768937,
 * 2026-12-07), 68.080712 USDC to Base through the router, which the bridge
 * attested and minted. The builder must reproduce its call exactly.
 */
const MAINNET_ENVELOPE = [
  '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',
  'g8QcV3yumkYElCQ9fcR5BAQ0GF7jhd0hHAM=',
].join('');
const MAINNET_HASH =
  '117f0dc0595c61fad32e8c0325f9f39269ab79e23e62b64421f706c854990f4d';

const MAINNET_CALL: CctpBurnCall = {
  source: 'GCLPEQDPPJ3MMABUCVPPKVK57ATOK7YKBNOJTWBQYQQMNWTCH4Q7YOEZ',
  commission: 7_516_000n,
  feeWallet: 'GALSKFBPXLG34WYJ7RFT3HQ26HKNLB3WOOTJAOGQBD3JLEEJKJWLQLUM',
  burned: 680_807_120n,
  domain: CCTP_ROUTES.base.domain,
  mintRecipient: Buffer.from(
    '000000000000000000000000beda219ce19d594ce89a480180d89617602123ce',
    'hex',
  ),
  maxFee: 807_120n,
  minFinalityThreshold: 1000,
  hookData: Buffer.from(CCTP_FORWARD_HOOK_HEX, 'hex'),
  expirationLedger: 65_769_933,
};

/** The mainnet transaction, parsed. */
function mainnetTx(): Transaction {
  return TransactionBuilder.fromXDR(
    MAINNET_ENVELOPE,
    Networks.PUBLIC,
  ) as Transaction;
}

/** Its one operation's `exec` arguments and authorization. */
function mainnetOp() {
  const op = mainnetTx().operations[0] as unknown as {
    func: { invokeContract: { args: xdr.ScVal[] } };
    auth: xdr.SorobanAuthorizationEntry[];
  };
  return { args: op.func.invokeContract.args, auth: op.auth };
}

const b64 = (vals: xdr.ScVal[]) => vals.map((v) => v.toXDR('base64'));

function contractFn(
  contract: string,
  fn: string,
  args: xdr.ScVal[],
  subs: xdr.SorobanAuthorizedInvocation[] = [],
): xdr.SorobanAuthorizedInvocation {
  return new xdr.SorobanAuthorizedInvocation({
    function:
      xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: new Address(contract).toScAddress(),
          functionName: fn,
          args,
        }),
      ),
    subInvocations: subs,
  });
}

/** The source-account authorization a simulation of `call` records. */
function recordedAuth(
  call: CctpBurnCall,
  edit: (
    subs: xdr.SorobanAuthorizedInvocation[],
  ) => xdr.SorobanAuthorizedInvocation[] = (s) => s,
): xdr.SorobanAuthorizationEntry {
  const subs = routerInvocations(call).map((inv) =>
    contractFn(inv.contract, inv.fn, inv.args),
  );
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: contractFn(
      CCTP_ROUTER,
      'exec',
      routerExecArgs(call),
      edit(subs),
    ),
  });
}

function refusalOf(fn: () => unknown): { code: string; message: string } {
  try {
    fn();
  } catch (err) {
    if (err instanceof ApiError) {
      return {
        code: err.code,
        message: (err.getResponse() as { message: string }).message,
      };
    }
    throw err;
  }
  throw new Error('expected a refusal');
}

/** A signed transaction calling `contract.fn(args)`, source `signer`. */
function signedCall(
  contract: string,
  fn: string,
  args: xdr.ScVal[],
  signer = Keypair.random(),
): Transaction {
  const tx = new TransactionBuilder(new Account(signer.publicKey(), '1'), {
    fee: '100',
    networkPassphrase: Networks.PUBLIC,
  })
    .addOperation(new Contract(contract).call(fn, ...args))
    .setTimeout(300)
    .build();
  tx.sign(signer);
  return tx;
}

// ── Amounts ─────────────────────────────────────────────────────────────────

describe('priceCctp', () => {
  const terms = {
    forwardFee: 52_413n,
    minimumFeeBps: 0,
    finalityThreshold: 1000,
  };

  it('takes the commission, burns the rest and caps the fee at the forwarding fee', () => {
    // 100 USDC at 50 bps: 0.5 commission, 99.5 burned, max fee 0.052413.
    expect(priceCctp(1_000_000_000n, 50, terms)).toEqual({
      amount: 1_000_000_000n,
      feeBps: 50,
      commission: 5_000_000n,
      burned: 995_000_000n,
      dust: 0n,
      maxFee: 524_130n,
      received: 994_475_870n,
    });
  });

  it('leaves the 7th decimal in the account as dust', () => {
    const price = priceCctp(125_000_001n, 0, terms);
    expect(price).toMatchObject({
      commission: 0n,
      burned: 125_000_000n,
      dust: 1n,
    });
    expect(price.burned % 10n).toBe(0n);
  });

  it('adds the protocol fee on the burn, rounded up, to the forwarding fee', () => {
    // 1000 USDC at 1.3 bps: 0.13 USDC protocol fee + 0.052413 forwarding.
    const price = priceCctp(10_000_000_000n, 0, {
      ...terms,
      minimumFeeBps: 1.3,
    });
    expect(price.maxFee).toBe(1_824_130n);
    expect(price.received).toBe(10_000_000_000n - 1_824_130n);
  });

  it('reproduces the mainnet burn: max fee 0.080712, 68 USDC minted', () => {
    // The bridge charged all of max_fee (feeExecuted 80712), minting 68.
    const price = priceCctp(MAINNET_CALL.burned, 0, {
      forwardFee: 80_712n,
      minimumFeeBps: 0,
      finalityThreshold: 1000,
    });
    expect(price.burned).toBe(MAINNET_CALL.burned);
    expect(price.maxFee).toBe(MAINNET_CALL.maxFee);
    expect(price.received).toBe(680_000_000n);
  });

  it('receives nothing when the fee eats the burn', () => {
    const price = priceCctp(500_000n, 0, terms);
    expect(price.maxFee).toBeGreaterThan(price.burned);
    expect(price.received).toBe(0n);
  });
});

describe('withoutDust', () => {
  it('drops the 7th decimal and never goes negative', () => {
    expect(withoutDust(125_000_001n)).toBe(125_000_000n);
    expect(withoutDust(125_000_000n)).toBe(125_000_000n);
    expect(withoutDust(0n)).toBe(0n);
    expect(withoutDust(-5n)).toBe(0n);
  });
});

describe('protocolFee', () => {
  it('reads basis points to a hundredth and rounds up', () => {
    expect(protocolFee(99_500_000n, 1.3)).toBe(12_935n);
    expect(protocolFee(1n, 1)).toBe(1n);
    expect(protocolFee(1_000_000n, 0.01)).toBe(1n);
    expect(protocolFee(1_000_000n, 0)).toBe(0n);
    expect(protocolFee(0n, 5)).toBe(0n);
  });

  it('refuses a rate outside [0, 10000] bps', () => {
    expect(() => protocolFee(1n, -1)).toThrow(RangeError);
    expect(() => protocolFee(1n, 10_001)).toThrow(RangeError);
    expect(() => protocolFee(1n, Number.NaN)).toThrow(RangeError);
  });
});

// ── Recipient and hook ──────────────────────────────────────────────────────

describe('recipient bytes and hooks', () => {
  it('pads an EVM address to 32 bytes, as the mainnet burn did', () => {
    expect(
      evmMintRecipient('0xBeDa219Ce19D594cE89A480180D89617602123Ce'),
    ).toEqual(MAINNET_CALL.mintRecipient);
    expect(() => evmMintRecipient('0x1234')).toThrow(RangeError);
  });

  it('mints to the USDC token account of a Solana wallet', () => {
    // The account Jupiter creates for this wallet's USDC (mainnet).
    expect(
      solanaUsdcAccount(
        '13QkxhNMrTPxoCkRdYdJ65tFuwXPhL5gLS2Z5Nr6gjRK',
        CCTP_ROUTES.solana.token,
      ),
    ).toBe('6Ta6QEER1jvgZ2yYx5iJwXxtzYqMr6xv7gvxW5ZPX1iW');
  });

  it('reads 32 bytes of a Solana address and refuses anything else', () => {
    expect(solanaBytes(CCTP_ROUTES.solana.token)).toHaveLength(32);
    expect(() => solanaBytes('0xabc')).toThrow(RangeError);
    expect(() => solanaBytes('1111')).toThrow(RangeError);
  });

  it('forwards with the 32-byte hook the mainnet burn carried', () => {
    expect(forwardHook()).toEqual(MAINNET_CALL.hookData);
    expect(forwardHook().subarray(0, 12).toString('ascii')).toBe(
      'cctp-forward',
    );
    expect(forwardHook()).toHaveLength(32);
  });

  it('asks the relayer to open the Solana token account with a 65-byte hook', () => {
    const owner = '13QkxhNMrTPxoCkRdYdJ65tFuwXPhL5gLS2Z5Nr6gjRK';
    const hook = solanaSetupHook(owner);
    expect(hook).toHaveLength(65);
    expect(hook.subarray(0, 12).toString('ascii')).toBe('cctp-forward');
    expect(hook.subarray(12, 24)).toEqual(Buffer.alloc(12));
    expect(hook.readUInt32BE(24)).toBe(0); // version
    expect(hook.readUInt32BE(28)).toBe(33); // payload length
    expect(hook[32]).toBe(1); // create the recipient's token account
    expect(hook.subarray(33)).toEqual(solanaBytes(owner));
  });
});

// ── The router call ─────────────────────────────────────────────────────────

describe('routerExecArgs', () => {
  it('reproduces the mainnet transaction’s exec arguments byte for byte', () => {
    expect(b64(routerExecArgs(MAINNET_CALL))).toEqual(b64(mainnetOp().args));
  });

  it('makes no commission transfer when there is none or nowhere to pay it', () => {
    const fns = (call: CctpBurnCall) =>
      routerInvocations(call).map((inv) => `${inv.contract}.${inv.fn}`);
    const burnOnly = [
      `${CCTP_USDC_SAC}.approve`,
      `${CCTP_TOKEN_MESSENGER_MINTER}.deposit_for_burn_with_hook`,
    ];
    expect(fns({ ...MAINNET_CALL, commission: 0n })).toEqual(burnOnly);
    expect(fns({ ...MAINNET_CALL, feeWallet: null })).toEqual(burnOnly);
    expect(fns(MAINNET_CALL)).toEqual([
      `${CCTP_USDC_SAC}.transfer`,
      ...burnOnly,
    ]);
  });
});

describe('authMatches', () => {
  it('accepts the authorization the mainnet transaction carried', () => {
    expect(authMatches(mainnetOp().auth, MAINNET_CALL)).toBe(true);
  });

  it('accepts what a simulation of the same call records', () => {
    expect(authMatches([recordedAuth(MAINNET_CALL)], MAINNET_CALL)).toBe(true);
  });

  it.each<[string, Partial<CctpBurnCall>]>([
    ['a larger burn', { burned: MAINNET_CALL.burned + 10n }],
    ['another commission wallet', { feeWallet: Keypair.random().publicKey() }],
    ['a larger commission', { commission: MAINNET_CALL.commission + 1n }],
    ['no commission', { commission: 0n }],
    ['another domain', { domain: 0 }],
    ['a higher max fee', { maxFee: MAINNET_CALL.maxFee + 10n }],
    ['another expiration', { expirationLedger: 1 }],
  ])('refuses the mainnet authorization for %s', (_, edit) => {
    expect(authMatches(mainnetOp().auth, { ...MAINNET_CALL, ...edit })).toBe(
      false,
    );
  });

  it('refuses a second entry, an address credential and none at all', () => {
    const entry = recordedAuth(MAINNET_CALL);
    expect(authMatches([entry, entry], MAINNET_CALL)).toBe(false);
    expect(authMatches([], MAINNET_CALL)).toBe(false);

    const signer = Keypair.random();
    const addressCredential = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: new Address(signer.publicKey()).toScAddress(),
          nonce: xdr.Int64.fromString('1'),
          signatureExpirationLedger: 1,
          signature: xdr.ScVal.scvVoid(),
        }),
      ),
      rootInvocation: entry.rootInvocation,
    });
    expect(authMatches([addressCredential], MAINNET_CALL)).toBe(false);
  });

  it('refuses a call more, a call less, another order or a nested call', () => {
    const extra = contractFn(CCTP_USDC_SAC, 'transfer', []);
    const cases = [
      (s: xdr.SorobanAuthorizedInvocation[]) => [...s, extra],
      (s: xdr.SorobanAuthorizedInvocation[]) => s.slice(1),
      (s: xdr.SorobanAuthorizedInvocation[]) => [s[1], s[0], s[2]],
      (s: xdr.SorobanAuthorizedInvocation[]) => [
        s[0],
        s[1],
        contractFn(
          CCTP_TOKEN_MESSENGER_MINTER,
          'deposit_for_burn_with_hook',
          routerInvocations(MAINNET_CALL)[2].args,
          [extra],
        ),
      ],
    ];
    for (const edit of cases) {
      expect(
        authMatches([recordedAuth(MAINNET_CALL, edit)], MAINNET_CALL),
      ).toBe(false);
    }
  });

  it('refuses a root other than the router’s exec', () => {
    const entry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: contractFn(
        CCTP_TOKEN_MESSENGER_MINTER,
        'exec',
        routerExecArgs(MAINNET_CALL),
      ),
    });
    expect(authMatches([entry], MAINNET_CALL)).toBe(false);
  });
});

// ── What a caller submits ───────────────────────────────────────────────────

describe('parseCctpEnvelope', () => {
  it('accepts the signed mainnet transfer and keeps its hash', () => {
    const tx = parseCctpEnvelope(MAINNET_ENVELOPE, Networks.PUBLIC);
    expect(Buffer.from(tx.hash()).toString('hex')).toBe(MAINNET_HASH);
    expect(isCctpCall(tx)).toBe(true);
  });

  it('refuses an envelope that is not XDR', () => {
    expect(
      refusalOf(() => parseCctpEnvelope('not-an-envelope', Networks.PUBLIC)),
    ).toMatchObject({
      code: ApiErrorCode.ValidationFailed,
      message: 'xdr is not a valid transaction envelope',
    });
  });

  it('refuses the same transfer unsigned', () => {
    const tx = mainnetTx();
    tx.signatures.splice(0);
    expect(
      refusalOf(() => parseCctpEnvelope(tx.toXDR(), Networks.PUBLIC)),
    ).toMatchObject({
      code: ApiErrorCode.ValidationFailed,
      message: expect.stringContaining('carries no signatures'),
    });
  });

  it('refuses a fee bump, which hashes differently', () => {
    const feeSource = Keypair.random();
    const bump = TransactionBuilder.buildFeeBumpTransaction(
      feeSource,
      '1000000',
      mainnetTx(),
      Networks.PUBLIC,
    );
    bump.sign(feeSource);
    expect(
      refusalOf(() => parseCctpEnvelope(bump.toXDR(), Networks.PUBLIC)),
    ).toMatchObject({
      code: ApiErrorCode.ValidationFailed,
      message: expect.stringContaining('not a USDC bridge transfer'),
    });
  });

  it('refuses a call to another contract, and a router exec that burns nothing', () => {
    const holder = Keypair.random().publicKey();
    const transfer = signedCall(CCTP_USDC_SAC, 'transfer', [
      new Address(holder).toScVal(),
      new Address(holder).toScVal(),
      xdr.ScVal.scvI32(1),
    ]);
    // The router's calls without the burn: a transfer and an approve.
    const noBurn = signedCall(CCTP_ROUTER, 'exec', [
      new Address(MAINNET_CALL.source).toScVal(),
      xdr.ScVal.scvVec(
        routerInvocations(MAINNET_CALL)
          .filter((inv) => inv.fn !== 'deposit_for_burn_with_hook')
          .map((inv) =>
            xdr.ScVal.scvVec([
              new Address(inv.contract).toScVal(),
              xdr.ScVal.scvSymbol(inv.fn),
              xdr.ScVal.scvVec(inv.args),
            ]),
          ),
      ),
    ]);
    for (const tx of [transfer, noBurn]) {
      expect(isCctpCall(tx)).toBe(false);
      expect(
        refusalOf(() => parseCctpEnvelope(tx.toXDR(), Networks.PUBLIC)).code,
      ).toBe(ApiErrorCode.ValidationFailed);
    }
  });

  it('accepts a router exec built here, signed by anyone', () => {
    const tx = signedCall(CCTP_ROUTER, 'exec', routerExecArgs(MAINNET_CALL));
    expect(parseCctpEnvelope(tx.toXDR(), Networks.PUBLIC)).toBeDefined();
  });
});
