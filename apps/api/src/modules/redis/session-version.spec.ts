/* eslint-disable @typescript-eslint/require-await -- in-memory fakes mimic async clients */
import { Logger } from '@nestjs/common';

import {
  SessionVersionService,
  TOKEN_VERSION_CACHE_TTL_SECONDS,
} from './session-version';

jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));

function createFakeRedis() {
  const store = new Map<string, string>();
  const ttl = new Map<string, number>();

  return {
    store,
    ttl,
    down: false,
    get: jest.fn(async function (this: { down: boolean }, key: string) {
      if (this.down) throw new Error('ECONNREFUSED');

      return store.get(key) ?? null;
    }),
    set: jest.fn(async function (
      this: { down: boolean },
      key: string,
      value: string,
      ...args: (string | number)[]
    ) {
      if (this.down) throw new Error('ECONNREFUSED');
      if (args.includes('NX') && store.has(key)) return null;
      store.set(key, value);
      const ex = args.indexOf('EX');

      if (ex >= 0) ttl.set(key, Number(args[ex + 1]));

      return 'OK';
    }),
    del: jest.fn(async function (this: { down: boolean }, key: string) {
      if (this.down) throw new Error('ECONNREFUSED');

      return store.delete(key) ? 1 : 0;
    }),
  };
}

/** Таблица User: id -> tokenVersion. */
function createFakePrisma(rows: Record<string, number>) {
  const users = new Map(Object.entries(rows));

  return {
    users,
    user: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
        users.has(where.id) ? { tokenVersion: users.get(where.id) } : null,
      ),
      update: jest.fn(async ({ where }: { where: { id: string } }) => {
        const next = users.get(where.id) + 1;

        users.set(where.id, next);

        return { tokenVersion: next };
      }),
      updateMany: jest.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string; tokenVersion: { lt: number } };
          data: { tokenVersion: number };
        }) => {
          const current = users.get(where.id);

          if (current === undefined || current >= where.tokenVersion.lt) {
            return { count: 0 };
          }

          users.set(where.id, data.tokenVersion);

          return { count: 1 };
        },
      ),
    },
  };
}

describe('SessionVersionService', () => {
  let redis: ReturnType<typeof createFakeRedis>;
  let prisma: ReturnType<typeof createFakePrisma>;
  let service: SessionVersionService;

  beforeEach(() => {
    redis = createFakeRedis();
    prisma = createFakePrisma({ u1: 0 });
    service = new SessionVersionService(redis as never, prisma as never);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('reads User.tokenVersion on a cache miss and caches it with a TTL', async () => {
    prisma.users.set('u1', 2);

    await expect(service.get('u1')).resolves.toBe(2);
    expect(redis.store.get('token-version:u1')).toBe('2');
    expect(redis.ttl.get('token-version:u1')).toBe(
      TOKEN_VERSION_CACHE_TTL_SECONDS,
    );
  });

  it('a cache hit does not touch the DB', async () => {
    redis.store.set('token-version:u1', '7');

    await expect(service.get('u1')).resolves.toBe(7);
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('returns null for a user that is not in the DB', async () => {
    await expect(service.get('ghost')).resolves.toBeNull();
    expect(redis.store.has('token-version:ghost')).toBe(false);
  });

  it('bump increments the DB value and overwrites the cache', async () => {
    redis.store.set('token-version:u1', '0');

    await expect(service.bump('u1')).resolves.toBe(1);
    expect(prisma.users.get('u1')).toBe(1);
    expect(redis.store.get('token-version:u1')).toBe('1');
    await expect(service.get('u1')).resolves.toBe(1);
  });

  it('losing Redis data does not bring revoked sessions back: the DB keeps the version', async () => {
    await service.bump('u1');
    await service.bump('u1');
    redis.store.clear();

    await expect(service.get('u1')).resolves.toBe(2);
  });

  it('Redis down: get falls back to the DB, bump still revokes in the DB', async () => {
    prisma.users.set('u1', 3);
    redis.down = true;

    await expect(service.get('u1')).resolves.toBe(3);
    await expect(service.bump('u1')).resolves.toBe(4);
    expect(prisma.users.get('u1')).toBe(4);
  });

  it('DB down on a cache miss: the error propagates (the guard answers 503)', async () => {
    prisma.user.findUnique.mockRejectedValueOnce(new Error('db down'));

    await expect(service.get('u1')).rejects.toThrow('db down');
  });

  describe('legacy Redis key session-version:<id>', () => {
    it('a higher legacy version moves into the DB and the key is removed', async () => {
      redis.store.set('session-version:u1', '5');

      await expect(service.get('u1')).resolves.toBe(5);
      expect(prisma.users.get('u1')).toBe(5);
      expect(redis.store.has('session-version:u1')).toBe(false);
    });

    it('bump continues from the legacy version, so old revoked tokens stay revoked', async () => {
      redis.store.set('session-version:u1', '5');

      await expect(service.bump('u1')).resolves.toBe(6);
    });

    it('a legacy version not above the DB value is just removed', async () => {
      prisma.users.set('u1', 4);
      redis.store.set('session-version:u1', '2');

      await expect(service.get('u1')).resolves.toBe(4);
      expect(prisma.users.get('u1')).toBe(4);
      expect(redis.store.has('session-version:u1')).toBe(false);
    });
  });
});
