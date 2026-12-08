import { ApiErrorCode } from '@/common/errors/api-error';
import { UpstreamStatusError } from '@/common/upstream-http';
import {
  accountMoveAllowed,
  accountRefusal,
  counterpartyHintOf,
  fullyReturned,
  ownAddressOf,
  readAccount,
  readReversal,
  readTransfer,
  toAccountView,
  toTransferView,
  type AccountRow,
} from '@/native-plugins/manteca/local-account';

const refusal = (status: number, word: string) =>
  new UpstreamStatusError(
    'Manteca',
    status,
    null,
    ['internalStatus'],
    `{"internalStatus":"${word}","legalId":"20123456789"}`,
  );

describe('local account rules', () => {
  it('reads an account as the partner answers it, and as its webhook reports it', () => {
    expect(
      readAccount({
        id: 'va_1',
        address: '0000003100098765432100',
        alias: 'ANA.COSMOS.ARS',
        legalId: '20-12345678-9',
        status: 'ACTIVE',
        bank: 'BANK_TRANSFER',
        currency: 'ars',
        externalId: 'acc_1',
      }),
    ).toEqual({
      providerId: 'va_1',
      externalId: 'acc_1',
      status: 'active',
      rail: 'BANK_TRANSFER',
      address: '0000003100098765432100',
      alias: 'ANA.COSMOS.ARS',
      qrCode: null,
      currency: 'ARS',
    });
    expect(readAccount({ status: 'WEIRD' }).status).toBeNull();
    expect(readAccount('nope').address).toBeNull();
  });

  it('applies only forward moves: a late PENDING never undoes ACTIVE, nothing revives a closed account', () => {
    expect(accountMoveAllowed('pending', 'active')).toBe(true);
    expect(accountMoveAllowed('pending', 'failed')).toBe(true);
    expect(accountMoveAllowed('active', 'inactive')).toBe(true);
    expect(accountMoveAllowed('failed', 'pending')).toBe(true);
    expect(accountMoveAllowed('active', 'active')).toBe(true);
    expect(accountMoveAllowed('active', 'pending')).toBe(false);
    expect(accountMoveAllowed('inactive', 'active')).toBe(false);
  });

  it('maps a refusal to open an account without relaying the partner’s text', () => {
    expect(accountRefusal(refusal(409, 'OWNER_CONFLICT')).code).toBe(
      ApiErrorCode.IdentityInUse,
    );
    expect(accountRefusal(refusal(409, 'USER_STATUS')).code).toBe(
      ApiErrorCode.VerificationRequired,
    );
    expect(accountRefusal(refusal(409, 'BANK_ACCOUNT_EXISTS')).code).toBe(
      ApiErrorCode.LocalAccountExists,
    );
    const invalid = accountRefusal(refusal(400, 'INVALID_PARAMS'));
    expect(invalid.code).toBe(ApiErrorCode.ProviderError);
    expect(invalid.message).not.toContain('20123456789');
    expect(accountRefusal(refusal(500, 'BOOM')).code).toBe(
      ApiErrorCode.LocalPaymentsUnavailable,
    );
  });

  it('reads a transfer, the account it moved, and keeps four characters of the other side', () => {
    const deposit = readTransfer({
      id: 't1',
      type: 'DEPOSIT',
      from: '0140000003000012345678',
      fromName: 'Juan Pérez',
      fromLegalId: '20-87654321-0',
      to: '0000003100098765432100',
      currency: 'ARS',
      amount: '50000.00',
      status: 'COMPLETED',
      creationTime: '2026-03-26T14:30:00.000Z',
      updatedAt: '2026-03-26T14:30:05.000Z',
    });
    expect(deposit).toMatchObject({
      id: 't1',
      direction: 'deposit',
      status: 'completed',
      amount: '50000',
      filledAmount: null,
      updatedAt: new Date('2026-03-26T14:30:05.000Z'),
    });
    expect(ownAddressOf(deposit)).toBe('0000003100098765432100');
    expect(counterpartyHintOf(deposit)).toBe('5678');
    expect(JSON.stringify(deposit)).not.toMatch(/Juan|20-87654321-0/);

    const withdrawal = readTransfer({
      ...deposit,
      type: 'WITHDRAW',
      from: 'mine',
      to: 'theirs-9999',
    });
    expect(ownAddressOf(withdrawal)).toBe('mine');
    expect(counterpartyHintOf(withdrawal)).toBe('9999');
    expect(readTransfer({ type: 'SWAP' }).direction).toBeNull();
  });

  it('reads a return, and a return that leaves nothing delivered', () => {
    expect(
      readReversal({
        transferId: 't1',
        reversalId: 'r1',
        filledAmount: '20.00',
        partial: true,
      }),
    ).toEqual({ transferId: 't1', reversalId: 'r1', filledAmount: '20' });
    expect(fullyReturned('0')).toBe(true);
    expect(fullyReturned('0.01')).toBe(false);
  });

  it('shows an account’s details only once it can receive money', () => {
    const row: AccountRow = {
      id: 'acc_1',
      consumerId: 'c_1',
      network: 'testnet',
      currency: 'ARS',
      status: 'pending',
      providerAccountId: 'va_1',
      rail: 'BANK_TRANSFER',
      address: '0000003100098765432100',
      alias: 'ANA.COSMOS.ARS',
      qrCode: null,
      checkedAt: null,
      createdAt: new Date('2026-12-03T15:00:00.000Z'),
      updatedAt: new Date('2026-12-03T15:00:05.000Z'),
    };
    expect(toAccountView(row).details).toBeNull();
    expect(toAccountView({ ...row, status: 'active' })).toEqual({
      id: 'acc_1',
      currency: 'ARS',
      status: 'active',
      details: {
        rail: 'BANK_TRANSFER',
        address: '0000003100098765432100',
        alias: 'ANA.COSMOS.ARS',
        qrCode: null,
      },
      createdAt: '2026-12-03T15:00:00.000Z',
      updatedAt: '2026-12-03T15:00:05.000Z',
    });
    expect(
      JSON.stringify(toAccountView({ ...row, status: 'active' })),
    ).not.toMatch(/"c_1"|va_1/);
  });

  it('dates a transfer by when the partner made it', () => {
    const view = toTransferView({
      id: 'trf_1',
      direction: 'deposit',
      status: 'completed',
      currency: 'ARS',
      amount: '50000',
      filledAmount: '50000',
      counterpartyHint: '5678',
      providerCreatedAt: new Date('2026-03-26T14:30:00.000Z'),
      createdAt: new Date('2026-12-03T15:00:00.000Z'),
      updatedAt: new Date('2026-12-03T15:00:00.000Z'),
    });
    expect(view.createdAt).toBe('2026-03-26T14:30:00.000Z');
  });
});
