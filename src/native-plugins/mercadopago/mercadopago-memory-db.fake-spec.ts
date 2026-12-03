/**
 * An in-memory stand-in for the Prisma tables the `mercadopago` plugin owns,
 * with exactly the filters it writes: equality, `in`, `gt`, `lt`, `null`,
 * `OR`, `AND`, the compound key `consumerId_network`. `select` is ignored
 * (every column is returned). A unique key taken twice throws a P2002 like
 * the client. Named `*.fake-spec.ts`: kept out of the build and not a suite.
 */

export type Row = Record<string, unknown>;

export class UniqueViolation extends Error {
  readonly code = 'P2002';
}

const matches = (row: Row, where: Row): boolean =>
  Object.entries(where).every(([key, want]) => {
    if (key === 'OR') return (want as Row[]).some((b) => matches(row, b));
    if (key === 'AND') return (want as Row[]).every((b) => matches(row, b));
    if (key === 'consumerId_network') {
      const pair = want as Row;
      return row.consumerId === pair.consumerId && row.network === pair.network;
    }
    if (want !== null && typeof want === 'object' && !(want instanceof Date)) {
      const filter = want as Row;
      if ('in' in filter) return (filter.in as unknown[]).includes(row[key]);
      if ('gt' in filter) {
        return row[key] != null && (row[key] as Date) > (filter.gt as Date);
      }
      if ('lt' in filter) {
        return row[key] != null && (row[key] as Date) < (filter.lt as Date);
      }
    }
    return (row[key] ?? null) === want;
  });

function table(unique: (a: Row, b: Row) => boolean, defaults: () => Row) {
  const rows: Row[] = [];
  let sequence = 0;
  const taken = (candidate: Row, self: Row | null) =>
    rows.some((other) => other !== self && unique(other, candidate));
  return {
    rows,
    findUnique: jest.fn(({ where }: { where: Row }) => {
      const row = rows.find((candidate) => matches(candidate, where));
      return Promise.resolve(row ? { ...row } : null);
    }),
    findMany: jest.fn(({ where, take }: { where?: Row; take?: number }) =>
      Promise.resolve(
        rows
          .filter((row) => matches(row, where ?? {}))
          .slice(0, take ?? 1000)
          .map((row) => ({ ...row })),
      ),
    ),
    create: jest.fn(({ data }: { data: Row }) => {
      const row: Row = {
        id: `row_${++sequence}`,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...defaults(),
        ...data,
      };
      if (taken(row, null)) return Promise.reject(new UniqueViolation('P2002'));
      rows.push(row);
      return Promise.resolve({ ...row });
    }),
    upsert: jest.fn(
      ({ where, create, update }: { where: Row; create: Row; update: Row }) => {
        const row = rows.find((candidate) => matches(candidate, where));
        if (row) {
          Object.assign(row, update, { updatedAt: new Date() });
          return Promise.resolve({ ...row });
        }
        const fresh: Row = {
          id: `row_${++sequence}`,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...defaults(),
          ...create,
        };
        rows.push(fresh);
        return Promise.resolve({ ...fresh });
      },
    ),
    updateMany: jest.fn(({ where, data }: { where: Row; data: Row }) => {
      const hit = rows.filter((row) => matches(row, where));
      for (const row of hit)
        Object.assign(row, data, { updatedAt: new Date() });
      return Promise.resolve({ count: hit.length });
    }),
    deleteMany: jest.fn(({ where }: { where: Row }) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i--) {
        if (matches(rows[i], where)) rows.splice(i, 1);
      }
      return Promise.resolve({ count: before - rows.length });
    }),
  };
}

export function mercadoPagoDb() {
  return {
    mercadoPagoConnection: table(
      (a, b) => a.consumerId === b.consumerId && a.network === b.network,
      () => ({ refreshedAt: null }),
    ),
    mercadoPagoOAuthState: table(
      (a, b) => a.id === b.id,
      () => ({ usedAt: null }),
    ),
    mercadoPagoCheckout: table(
      (a, b) => a.sessionId === b.sessionId,
      () => ({
        status: 'open',
        paymentId: null,
        paidAt: null,
        lastCheckedAt: null,
      }),
    ),
  };
}
