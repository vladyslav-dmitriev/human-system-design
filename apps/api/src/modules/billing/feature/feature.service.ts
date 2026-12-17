import { Inject } from '@nestjs/common';
import { FeatureRepository } from './feature.repository';

export class FeatureService {
  constructor(
    @Inject(FeatureRepository)
    private readonly featureRepository: FeatureRepository,
  ) {}

  async createUserFeatureForPayment(
    userId: string,
    priceId: string,
    paymentIntentId: string,
  ) {
    return this.featureRepository.createUserFeatureForPayment(
      userId,
      priceId,
      paymentIntentId,
    );
  }
}
