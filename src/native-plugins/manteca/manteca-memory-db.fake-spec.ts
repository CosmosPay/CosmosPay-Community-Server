/**
 * An in-memory stand-in for the two Prisma tables the `manteca` plugin owns,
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

  return { localPaymentsVerification, localPaymentsWebhookEvent };
}
