import type { ConfigService } from '@nestjs/config';
import { IrisClient } from '@/cctp/iris.client';
import { ApiErrorCode } from '@/common/errors/api-error';

const IRIS = 'https://iris.example';

const FEES = [
  {
    finalityThreshold: 1000,
    minimumFee: 0,
    forwardFee: { low: 1, med: 52413, high: 60000 },
  },
];

describe('IrisClient', () => {
  const fetchMock = jest.fn();
  const realFetch = global.fetch;

  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock;
  });
  afterAll(() => {
    global.fetch = realFetch;
  });

  const client = () =>
    new IrisClient({
      get: () => ({ irisApiUrl: IRIS, irisTimeoutMs: 1000 }),
    } as unknown as ConfigService<any, true>);

  const answer = (status: number, body: unknown) =>
    fetchMock.mockResolvedValueOnce({
      ok: status >= 200 && status < 300,
      status,
      text: () => Promise.resolve(JSON.stringify(body)),
    });

  it('reads the forwarding fee table from Stellar to the domain', async () => {
    answer(200, FEES);
    await expect(client().feeTerms(6, false)).resolves.toEqual({
      forwardFee: 52_413n,
      minimumFeeBps: 0,
      finalityThreshold: 1000,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `${IRIS}/v2/burn/USDC/fees/27/6?forward=true`,
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('asks the setup price when the relayer must open the token account', async () => {
    answer(200, FEES);
    await client().feeTerms(5, true);
    expect(fetchMock).toHaveBeenCalledWith(
      `${IRIS}/v2/burn/USDC/fees/27/5?forward=true&includeRecipientSetup=true`,
      expect.anything(),
    );
  });

  it('reuses a fee table for a few seconds, never a failure', async () => {
    const iris = client();
    answer(500, { message: 'boom' });
    await expect(iris.feeTerms(6, false)).rejects.toMatchObject({
      code: ApiErrorCode.ProviderError,
    });
    answer(200, FEES);
    await iris.feeTerms(6, false);
    await iris.feeTerms(6, false);
    answer(200, FEES);
    await iris.feeTerms(0, false);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('answers a table in another shape as a 502', async () => {
    answer(200, [{ finalityThreshold: 1000 }]);
    const err = await client()
      .feeTerms(6, false)
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: ApiErrorCode.ProviderError });
    expect((err as { getStatus(): number }).getStatus()).toBe(502);
  });

  it('answers a 400 to a request it composed, and a 404 fee table, as a 502', async () => {
    for (const status of [400, 404]) {
      answer(status, { message: 'Invalid domain' });
      const err = await client()
        .feeTerms(99, false)
        .catch((e: unknown) => e);
      expect(err).toMatchObject({ code: ApiErrorCode.ProviderError });
      expect((err as { getStatus(): number }).getStatus()).toBe(502);
    }
  });

  it('reads a burn’s message by its transaction hash', async () => {
    const hash = 'ab'.repeat(32);
    answer(200, {
      messages: [{ status: 'pending_confirmations', decodedMessage: null }],
    });
    await expect(client().message(hash)).resolves.toMatchObject({
      stage: 'attesting',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `${IRIS}/v2/messages/27?transactionHash=${hash}`,
      expect.anything(),
    );
  });

  it('answers null while Iris has not seen the burn (404)', async () => {
    answer(404, { message: 'Message not found' });
    await expect(client().message('cd'.repeat(32))).resolves.toBeNull();
  });
});
