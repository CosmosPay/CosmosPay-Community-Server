/**
 * An in-memory stand-in for the Prisma tables the `manteca` plugin owns,
 * with exactly the queries it writes: by id, by the compound unique keys,
 * `findFirst` with `OR`, conditional `deleteMany`, `select` ignored (every
 * column is returned). A unique key taken twice throws a P2002 like the
 * client. Named `*.fake-spec.ts`: kept out of the build and not a suite of
 * its own.
 */

export type Row = Record<string, unknown>;

/** The error the Prisma client throws on a unique violation. */
export class UniqueViolation extends Error {
  readonly code = 'P2002';
  constructor(readonly fields: string[]) {
    super(`Unique constraint failed on the fields: (${fields.join(', ')})`);
  }
}

const matches = (row: Row, where: Row): boolean =>
  Object.entries(where).every(([key, want]) => {
    if (key === 'OR') {
      return (want as Row[]).some((branch) => matches(row, branch));
    }
    if (key === 'consumerId_network') {
      const pair = want as Row;
      return row.consumerId === pair.consumerId && row.network === pair.network;
    }
    if (key === 'consumerId_network_idempotencyKey') {
      const triple = want as Row;
      return (
        row.consumerId === triple.consumerId &&
        row.network === triple.network &&
        row.idempotencyKey === triple.idempotencyKey
      );
    }
    if (
      want !== null &&
      typeof want === 'object' &&
      !(want instanceof Date) &&
      'gt' in want
    ) {
      const bound = (want as { gt: Date }).gt;
      return (row[key] as Date).getTime() > bound.getTime();
    }
    return row[key] === want;
  });

export function mantecaDb() {
  let sequence = 0;
  const verifications: Row[] = [];
  const events: Row[] = [];

  /** The unique key `candidate` would take twice, as the client reports it, or null. */
  const violation = (
    candidate: Row,
    self: Row | null,
  ): UniqueViolation | null => {
    for (const other of verifications) {
      if (other === self) continue;
      if (
        other.consumerId === candidate.consumerId &&
        other.network === candidate.network
      ) {
        return new UniqueViolation(['consumerId', 'network']);
      }
      if (
        candidate.providerUserId != null &&
        other.network === candidate.network &&
        other.providerUserId === candidate.providerUserId
      ) {
        return new UniqueViolation(['network', 'providerUserId']);
      }
    }
    return null;
  };

  const localPaymentsVerification = {
    rows: verifications,
    findUnique: jest.fn(({ where }: { where: Row }) =>
      Promise.resolve(verifications.find((row) => matches(row, where)) ?? null),
    ),
    findFirst: jest.fn(({ where }: { where: Row }) =>
      Promise.resolve(verifications.find((row) => matches(row, where)) ?? null),
    ),
    create: jest.fn(({ data }: { data: Row }) => {
      const now = new Date();
      const row: Row = {
        id: `ver_${++sequence}`,
        providerUserId: null,
        status: 'onboarding',
        tasks: null,
        providerUpdatedAt: null,
        checkedAt: null,
        createdAt: now,
        updatedAt: now,
        ...data,
      };
      const taken = violation(row, null);
      if (taken) return Promise.reject(taken);
      verifications.push(row);
      return Promise.resolve({ ...row });
    }),
    update: jest.fn(({ where, data }: { where: Row; data: Row }) => {
      const row = verifications.find((candidate) => matches(candidate, where));
      if (!row) return Promise.reject(new Error('memory db: no such row'));
      const next = { ...row, ...data, updatedAt: new Date() };
      const taken = violation(next, row);
      if (taken) return Promise.reject(taken);
      Object.assign(row, next);
      return Promise.resolve({ ...row });
    }),
    deleteMany: jest.fn(({ where }: { where: Row }) => {
      const before = verifications.length;
      for (let i = verifications.length - 1; i >= 0; i--) {
        if (matches(verifications[i], where)) verifications.splice(i, 1);
      }
      return Promise.resolve({ count: before - verifications.length });
    }),
  };

  const localPaymentsWebhookEvent = {
    rows: events,
    create: jest.fn(({ data }: { data: Row }) => {
      if (events.some((row) => row.id === data.id)) {
        return Promise.reject(new UniqueViolation(['id']));
      }
      const row = { processedAt: null, createdAt: new Date(), ...data };
      events.push(row);
      return Promise.resolve({ ...row });
    }),
    findUnique: jest.fn(({ where }: { where: Row }) =>
      Promise.resolve(events.find((row) => row.id === where.id) ?? null),
    ),
    update: jest.fn(({ where, data }: { where: Row; data: Row }) => {
      const row = events.find((candidate) => candidate.id === where.id);
      if (!row) return Promise.reject(new Error('memory db: no such row'));
      Object.assign(row, data);
      return Promise.resolve({ ...row });
    }),
  };

  const ramps: Row[] = [];
  const rampViolation = (
    candidate: Row,
    self: Row | null,
  ): UniqueViolation | null => {
    for (const other of ramps) {
      if (other === self) continue;
      if (
        candidate.idempotencyKey != null &&
        other.consumerId === candidate.consumerId &&
        other.network === candidate.network &&
        other.idempotencyKey === candidate.idempotencyKey
      ) {
        return new UniqueViolation(['consumerId', 'network', 'idempotencyKey']);
      }
      if (
        candidate.syntheticId != null &&
        other.network === candidate.network &&
        other.syntheticId === candidate.syntheticId
      ) {
        return new UniqueViolation(['network', 'syntheticId']);
      }
    }
    return null;
  };
  let clock = 0;
  const localPaymentsRamp = {
    rows: ramps,
    findUnique: jest.fn(({ where }: { where: Row }) =>
      Promise.resolve(ramps.find((row) => matches(row, where)) ?? null),
    ),
    findFirst: jest.fn(({ where }: { where: Row }) =>
      Promise.resolve(ramps.find((row) => matches(row, where)) ?? null),
    ),
    findMany: jest.fn(
      ({ where, take, skip }: { where: Row; take: number; skip: number }) =>
        Promise.resolve(
          ramps
            .filter((row) => matches(row, where))
            .sort(
              (a, b) =>
                (b.createdAt as Date).getTime() -
                (a.createdAt as Date).getTime(),
            )
            .slice(skip, skip + take)
            .map((row) => ({ ...row })),
        ),
    ),
    count: jest.fn(({ where }: { where: Row }) =>
      Promise.resolve(ramps.filter((row) => matches(row, where)).length),
    ),
    create: jest.fn(({ data }: { data: Row }) => {
      // Strictly increasing, so "newest first" is well defined in a spec.
      const now = new Date(Date.UTC(2026, 11, 3, 12, 0, ++clock));
      const row: Row = {
        id: `ramp_${++sequence}`,
        syntheticId: null,
        syntheticNumberId: null,
        status: 'creating',
        address: null,
        payoutNetwork: null,
        payoutHint: null,
        idempotencyKey: null,
        depositAddress: null,
        depositAlias: null,
        depositExpiresAt: null,
        fiatAmount: null,
        tokenAmount: null,
        price: null,
        errorCodes: [],
        providerUpdatedAt: null,
        checkedAt: null,
        createdAt: now,
        updatedAt: now,
        ...data,
      };
      const taken = rampViolation(row, null);
      if (taken) return Promise.reject(taken);
      ramps.push(row);
      return Promise.resolve({ ...row });
    }),
    update: jest.fn(({ where, data }: { where: Row; data: Row }) => {
      const row = ramps.find((candidate) => matches(candidate, where));
      if (!row) return Promise.reject(new Error('memory db: no such row'));
      const next = { ...row, ...data, updatedAt: new Date() };
      const taken = rampViolation(next, row);
      if (taken) return Promise.reject(taken);
      Object.assign(row, next);
      return Promise.resolve({ ...row });
    }),
    deleteMany: jest.fn(({ where }: { where: Row }) => {
      const before = ramps.length;
      for (let i = ramps.length - 1; i >= 0; i--) {
        if (matches(ramps[i], where)) ramps.splice(i, 1);
      }
      return Promise.resolve({ count: before - ramps.length });
    }),
  };

  const qrPayments: Row[] = [];
  const localPaymentsQrPayment = {
    rows: qrPayments,
    findFirst: jest.fn(({ where }: { where: Row }) =>
      Promise.resolve(qrPayments.find((row) => matches(row, where)) ?? null),
    ),
    findMany: jest.fn(
      ({ where, take, skip }: { where: Row; take: number; skip: number }) =>
        Promise.resolve(
          qrPayments
            .filter((row) => matches(row, where))
            .sort(
              (a, b) =>
                (b.createdAt as Date).getTime() -
                (a.createdAt as Date).getTime(),
            )
            .slice(skip, skip + take)
            .map((row) => ({ ...row })),
        ),
    ),
    count: jest.fn(({ where }: { where: Row }) =>
      Promise.resolve(qrPayments.filter((row) => matches(row, where)).length),
    ),
    create: jest.fn(({ data }: { data: Row }) => {
      const now = new Date(Date.now() + ++clock);
      const row: Row = {
        id: `qr_${++sequence}`,
        rail: null,
        recipientName: null,
        recipientIdHint: null,
        localCurrency: null,
        localAmount: null,
        assetAmount: null,
        price: null,
        syntheticId: null,
        status: 'previewed',
        depositAddress: null,
        refundedAmount: null,
        errorCodes: [],
        providerUpdatedAt: null,
        checkedAt: null,
        createdAt: now,
        updatedAt: now,
        ...data,
      };
      qrPayments.push(row);
      return Promise.resolve({ ...row });
    }),
    update: jest.fn(({ where, data }: { where: Row; data: Row }) => {
      const row = qrPayments.find((candidate) => matches(candidate, where));
      if (!row) return Promise.reject(new Error('memory db: no such row'));
      if (
        data.syntheticId != null &&
        qrPayments.some(
          (other) =>
            other !== row &&
            other.network === row.network &&
            other.syntheticId === data.syntheticId,
        )
      ) {
        return Promise.reject(new UniqueViolation(['network', 'syntheticId']));
      }
      Object.assign(row, data, { updatedAt: new Date() });
      return Promise.resolve({ ...row });
    }),
    updateMany: jest.fn(({ where, data }: { where: Row; data: Row }) => {
      const hit = qrPayments.filter((row) => matches(row, where));
      for (const row of hit)
        Object.assign(row, data, { updatedAt: new Date() });
      return Promise.resolve({ count: hit.length });
    }),
  };

  return {
    localPaymentsVerification,
    localPaymentsWebhookEvent,
    localPaymentsRamp,
    localPaymentsQrPayment,
  };
}
