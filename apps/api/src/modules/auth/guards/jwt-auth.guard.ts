import {
  Inject,
  Injectable,
  CanActivate,
  ExecutionContext,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { decode, type JWT } from '@auth/core/jwt';

import type { AuthenticatedRequest } from '../decorators/get-user.decorator';
import { PrismaService } from 'prisma/prisma.service';
import { SessionVersionService } from '../../redis';
import { getSessionCookieNames } from '../session-cookie';
import { ErrorCode } from '../../../common/errors';

const unauthorized = (message: string) =>
  new UnauthorizedException({ code: ErrorCode.UNAUTHORIZED, message });

/** Версия сессии из токена: поля нет (старые сессии) = 0. */
const tokenSessionVersion = (value: unknown): number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0
    ? value
    : 0;

/** Сколько помнить, что пользователь существует: чтобы не ходить в БД на каждый запрос. */
const USER_EXISTS_TTL_MS = 30_000;
const USER_EXISTS_CACHE_LIMIT = 1000;

@Injectable()
export class AuthGuard implements CanActivate {
  private readonly logger = new Logger(AuthGuard.name);
  /** userId -> момент (мс), до которого считаем пользователя существующим. Только положительные ответы. */
  private readonly knownUsers = new Map<string, number>();

  constructor(
    @Inject(SessionVersionService)
    private readonly sessionVersions: SessionVersionService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  /**
   * Подпись токена валидна, но пользователя может не быть в БД (удалён, база восстановлена из старого бэкапа).
   * Без проверки такие запросы падали бы в сервисах с 500 «User not found», а web не отправлял бы на вход.
   */
  private async userExists(userId: string): Promise<boolean> {
    const now = Date.now();

    if ((this.knownUsers.get(userId) ?? 0) > now) {
      return true;
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });

    if (!user) {
      this.knownUsers.delete(userId);

      return false;
    }

    if (this.knownUsers.size >= USER_EXISTS_CACHE_LIMIT) {
      this.knownUsers.clear();
    }

    this.knownUsers.set(userId, now + USER_EXISTS_TTL_MS);

    return true;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const cookies = (request.cookies ?? {}) as Record<
      string,
      string | undefined
    >;

    const cookieName = getSessionCookieNames().find((name) => cookies[name]);

    if (!cookieName) {
      throw unauthorized('Session cookie is missing');
    }

    const sessionToken = cookies[cookieName];
    let payload: JWT | null;

    try {
      const secret = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET;

      if (!secret) {
        throw new Error('AUTH_SECRET or NEXTAUTH_SECRET is not set');
      }

      payload = await decode({
        token: sessionToken,
        secret: secret,
        salt: cookieName,
      });
    } catch (error) {
      // Только сообщение: стек и токен на каждый невалидный запрос в лог не пишем
      this.logger.warn(
        `Session decode failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      throw unauthorized('Invalid session token');
    }

    if (!payload) {
      throw unauthorized('Invalid session token');
    }

    const userId = (payload.id as string | undefined) || payload.sub;

    if (!userId) {
      throw unauthorized('Invalid session token');
    }

    // Отзыв сессий: выход, смена пароля, email, 2FA и роли увеличивают User.tokenVersion.
    // Версия из Redis-кэша, при промахе или недоступном Redis — из БД. БД недоступна: 503,
    // чтобы не пропускать отозванные сессии (и не выбрасывать пользователей на логин).
    let currentVersion: number | null;

    try {
      currentVersion = await this.sessionVersions.get(userId);
    } catch (error) {
      this.logger.warn(
        `Session version lookup failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      throw new ServiceUnavailableException({
        code: ErrorCode.INTERNAL,
        message: 'Session store is unavailable',
      });
    }

    if (currentVersion === null) {
      throw unauthorized('User no longer exists');
    }

    if (tokenSessionVersion(payload.sessionVersion) !== currentVersion) {
      throw unauthorized('Session has been revoked');
    }

    let exists: boolean;

    try {
      exists = await this.userExists(userId);
    } catch (error) {
      this.logger.warn(
        `User lookup failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      throw new ServiceUnavailableException({
        code: ErrorCode.INTERNAL,
        message: 'User store is unavailable',
      });
    }

    if (!exists) {
      throw unauthorized('User no longer exists');
    }

    request.user = {
      id: userId,
      email: payload.email,
      name: payload.name,
      role: payload.role as string | undefined,
    };

    return true;
  }
}
