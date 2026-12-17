import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from 'prisma/prisma.service';

@Injectable()
export class FeatureRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /**
   * Выдаёт фичу, купленную PaymentIntent-ом. Идемпотентно по `paymentIntentId`:
   * ретрай вебхука того же платежа вторую запись не создаёт, а повторная покупка
   * (новый PaymentIntent) создаёт.
   */
  async createUserFeatureForPayment(
    userId: string,
    priceId: string,
    paymentIntentId: string,
  ) {
    try {
      await this.prisma.userFeature.upsert({
        where: { paymentIntentId },
        create: { userId, priceId, paymentIntentId },
        update: {},
      });
    } catch (error) {
      // Параллельный ретрай успел вставить ту же запись между поиском и вставкой
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        return;
      }

      throw error;
    }
  }
}
