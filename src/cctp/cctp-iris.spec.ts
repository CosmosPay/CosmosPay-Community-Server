import { feeTermsFrom, messageViewFrom } from '@/cctp/cctp-iris';

/** `GET /v2/burn/USDC/fees/27/6?forward=true` as Iris answered it on 2026-12-07. */
const BASE_FEES = [
  {
    finalityThreshold: 1000,
    minimumFee: 0,
    forwardFee: { low: 52378, med: 52413, high: 52669 },
  },
  {
    finalityThreshold: 2000,
    minimumFee: 0,
    forwardFee: { low: 52378, med: 52413, high: 52669 },
  },
];

/**
 * `GET /v2/messages/27?transactionHash=117f0dc0…` (the mainnet transfer to
 * Base), without the message and attestation bytes.
 */
const MINTED = {
  messages: [
    {
      eventNonce:
        '0x90ab29498f9fd7b079049533bae6988234f1709fb15d87f9cc8f643ad1750352',
      cctpVersion: 2,
      status: 'complete',
      decodedMessage: {
        sourceDomain: '27',
        destinationDomain: '6',
        minFinalityThreshold: '1000',
        finalityThresholdExecuted: '2000',
        decodedMessageBody: {
          burnToken: null,
          mintRecipient: '0xbeda219ce19d594ce89a480180d89617602123ce',
          amount: '68080712',
          messageSender: null,
          maxFee: '80712',
          feeExecuted: '80712',
          expirationBlock: '0',
          hookData:
            '0x636374702d666f72776172640000000000000000000000000000000000000000',
        },
      },
      delayReason: null,
      forwardState: 'COMPLETE',
      forwardTxHash:
        '0x5abe672c27abd18c4b9c489fe5650293ca5bfedba7dbc4637a6acbff6e7dab2f',
      destinationMintTxHash:
        '0x5abe672c27abd18c4b9c489fe5650293ca5bfedba7dbc4637a6acbff6e7dab2f',
    },
  ],
};

/** The same message with its attestation and relay at another point. */
function minted(edit: Record<string, unknown>) {
  return { messages: [{ ...MINTED.messages[0], ...edit }] };
}

describe('feeTermsFrom', () => {
  it('prices with the fast row and its median forwarding fee', () => {
    expect(feeTermsFrom(BASE_FEES)).toEqual({
      forwardFee: 52_413n,
      minimumFeeBps: 0,
      finalityThreshold: 1000,
    });
  });

  it('falls back to the standard row when there is no fast one', () => {
    expect(feeTermsFrom([{ ...BASE_FEES[1], minimumFee: 1.3 }])).toMatchObject({
      finalityThreshold: 2000,
      minimumFeeBps: 1.3,
    });
  });

  it.each<[string, unknown]>([
    ['a table that is not a list', { data: BASE_FEES }],
    ['a table with no usable row', [{ ...BASE_FEES[0], finalityThreshold: 1 }]],
    ['no forwarding fee', [{ ...BASE_FEES[0], forwardFee: null }]],
    [
      'a fractional forwarding fee',
      [{ ...BASE_FEES[0], forwardFee: { med: 1.5 } }],
    ],
    [
      'a negative forwarding fee',
      [{ ...BASE_FEES[0], forwardFee: { med: -1 } }],
    ],
    ['a minimum fee spelled as text', [{ ...BASE_FEES[0], minimumFee: '1' }]],
    ['a minimum fee above 100%', [{ ...BASE_FEES[0], minimumFee: 10_001 }]],
    ['a negative minimum fee', [{ ...BASE_FEES[0], minimumFee: -1 }]],
  ])('refuses %s', (_, payload) => {
    expect(() => feeTermsFrom(payload)).toThrow();
  });
});

describe('messageViewFrom', () => {
  it('reads the minted mainnet transfer: complete, the whole max fee charged', () => {
    expect(messageViewFrom(MINTED)).toEqual({
      stage: 'complete',
      destinationDomain: 6,
      amount: 68_080_712n,
      maxFee: 80_712n,
      feeExecuted: 80_712n,
      forwardTxHash:
        '0x5abe672c27abd18c4b9c489fe5650293ca5bfedba7dbc4637a6acbff6e7dab2f',
      destinationTxHash:
        '0x5abe672c27abd18c4b9c489fe5650293ca5bfedba7dbc4637a6acbff6e7dab2f',
      delayReason: null,
    });
  });

  it('is attesting until the attestation is complete', () => {
    const view = messageViewFrom(
      minted({
        status: 'pending_confirmations',
        forwardState: null,
        forwardTxHash: null,
        destinationMintTxHash: null,
      }),
    );
    expect(view).toMatchObject({
      stage: 'attesting',
      feeExecuted: null,
      destinationTxHash: null,
    });
  });

  it('is forwarding once attested and until the relayer minted', () => {
    expect(messageViewFrom(minted({ forwardState: 'PENDING' }))).toMatchObject({
      stage: 'forwarding',
      feeExecuted: null,
    });
    expect(messageViewFrom(minted({ forwardState: undefined }))?.stage).toBe(
      'forwarding',
    );
  });

  it('is failed when the relayer could not mint', () => {
    expect(messageViewFrom(minted({ forwardState: 'failed' }))?.stage).toBe(
      'failed',
    );
  });

  it('takes the forwarding transaction when no mint transaction is named', () => {
    expect(
      messageViewFrom(minted({ destinationMintTxHash: null }))
        ?.destinationTxHash,
    ).toBe(MINTED.messages[0].forwardTxHash);
  });

  it('keeps a Solana signature and drops a hash in any other shape', () => {
    const signature =
      '5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW';
    expect(
      messageViewFrom(minted({ forwardTxHash: signature }))?.forwardTxHash,
    ).toBe(signature);
    expect(
      messageViewFrom(minted({ forwardTxHash: '<script>' }))?.forwardTxHash,
    ).toBeNull();
  });

  it('keeps a delay reason short and reads amounts only as digits', () => {
    const view = messageViewFrom(
      minted({
        status: 'pending_confirmations',
        forwardState: null,
        delayReason: 'x'.repeat(200),
        decodedMessage: {
          destinationDomain: 'six',
          decodedMessageBody: { amount: '1e6', maxFee: -1 },
        },
      }),
    );
    expect(view).toMatchObject({
      delayReason: 'x'.repeat(64),
      destinationDomain: null,
      amount: null,
      maxFee: null,
    });
  });

  it('answers null when Iris lists no message', () => {
    expect(messageViewFrom({ messages: [] })).toBeNull();
    expect(messageViewFrom({})).toBeNull();
    expect(messageViewFrom(null)).toBeNull();
    expect(messageViewFrom({ messages: [null] })).toBeNull();
  });
});
