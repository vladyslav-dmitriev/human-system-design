import { Inject, Injectable, Logger } from '@nestjs/common';
import type Redis from 'ioredis';

import { PrismaService } from '../../prisma/prisma.service';
import { REDIS_CLIENT } from './redis.constants';

/**
 * Кэш версии в Redis. TTL ограничивает, сколько проживёт устаревшее значение, если
 * версию поменяли мимо api (триггер на смену role) или Redis не принял запись при отзыве.
 */
export const TOKEN_VERSION_CACHE_TTL_SECONDS = 60;

export const tokenVersionCacheKey = (userId: string) =>
  `token-version:${userId}`;

/**
 * Ключ, где версия жила до переноса в БД. Читается один раз на пользователя:
 * значение переносится в `User.tokenVersion`, ключ удаляется. Без переноса сессии,
 * отозванные до релиза (версия в Redis выше 0), снова стали бы валидными.
 */
export const legacySessionVersionKey = (userId: string) =>
  `session-version:${userId}`;

const toVersion = (raw: unknown): number | null => {
  const value = typeof raw === 'string' ? Number(raw) : raw;

  return typeof value === 'number' && Number.isInteger(value) && value >= 0
    ? value
    : null;
};

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : 'unknown error';

/**
 * Версия сессий пользователя (`User.tokenVersion`). Web кладёт её в JWT при входе,
 * `AuthGuard` сверяет с текущей; `bump` (выход, смена пароля, email, 2FA) отзывает
 * все выданные сессии. Источник истины — БД, Redis — кэш: потеря данных Redis
 * не воскрешает отозванные сессии, а при недоступном Redis версия читается из БД.
 */
@Injectable()
export class SessionVersionService {
  private readonly logger = new Logger(SessionVersionService.name);

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  /** Текущая версия; `null`, если пользователя нет в БД. */
  async get(userId: string): Promise<number | null> {
    const cached = await this.readCache(userId);

    if (cached !== null) {
      return cached;
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { tokenVersion: true },
    });

    if (!user) {
      return null;
    }

    const version = await this.migrateLegacy(userId, user.tokenVersion ?? 0);

    // NX: не перетирать значение, которое параллельный bump записал после нашего чтения из БД
    await this.writeCache(userId, version, true);

    return version;
  }

  /** +1 к версии: все ранее выданные сессии пользователя перестают приниматься. */
  async bump(userId: string): Promise<number> {
    // Сначала перенести версию из старого ключа, иначе +1 от 0 может совпасть с отозванной
    await this.get(userId);

    const { tokenVersion } = await this.prisma.user.update({
      where: { id: userId },
      data: { tokenVersion: { increment: 1 } },
      select: { tokenVersion: true },
    });

    await this.writeCache(userId, tokenVersion, false);

    return tokenVersion;
  }

  private async readCache(userId: string): Promise<number | null> {
    try {
      return toVersion(await this.redis.get(tokenVersionCacheKey(userId)));
    } catch (error) {
      this.logger.warn(
        `Token version cache read failed: ${errorMessage(error)}`,
      );

      return null;
    }
  }

  private async writeCache(
    userId: string,
    version: number,
    onlyIfAbsent: boolean,
  ) {
    const key = tokenVersionCacheKey(userId);
    const value = String(version);
    const ttl = TOKEN_VERSION_CACHE_TTL_SECONDS;

    try {
      if (onlyIfAbsent) {
        await this.redis.set(key, value, 'EX', ttl, 'NX');
      } else {
        await this.redis.set(key, value, 'EX', ttl);
      }
    } catch (error) {
      // Запись в БД уже прошла; старое значение в кэше проживёт не дольше TTL
      this.logger.warn(
        `Token version cache write failed: ${errorMessage(error)}`,
      );
    }
  }

  private async migrateLegacy(userId: string, version: number) {
    let legacy: number | null;

    try {
      legacy = toVersion(await this.redis.get(legacySessionVersionKey(userId)));
    } catch {
      // Redis недоступен: перенос случится при следующем обращении
      return version;
    }

    if (legacy === null) {
      return version;
    }

    let result = version;

    if (legacy > version) {
      await this.prisma.user.updateMany({
        where: { id: userId, tokenVersion: { lt: legacy } },
        data: { tokenVersion: legacy },
      });
      result = legacy;
    }

    await this.redis.del(legacySessionVersionKey(userId)).catch(() => 0);

    return result;
  }
}
