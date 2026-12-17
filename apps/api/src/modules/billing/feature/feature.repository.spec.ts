import { Prisma } from '@prisma/client';

import { FeatureRepository } from './feature.repository';

jest.mock('prisma/prisma.service', () => ({ PrismaService: class {} }), {
  virtual: true,
});

describe('FeatureRepository.createUserFeatureForPayment', () => {
  const upsert = jest.fn();
  const repository = new FeatureRepository({
    userFeature: { upsert },
  } as never);

  beforeEach(() => upsert.mockReset().mockResolvedValue({}));

  it('upserts by paymentIntentId and never overwrites an existing grant', async () => {
    await repository.createUserFeatureForPayment('u1', 'price_x', 'pi_1');

    expect(upsert).toHaveBeenCalledWith({
      where: { paymentIntentId: 'pi_1' },
      create: { userId: 'u1', priceId: 'price_x', paymentIntentId: 'pi_1' },
      update: {},
    });
  });

  it('a unique conflict from a concurrent retry counts as success', async () => {
    upsert.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );

    await expect(
      repository.createUserFeatureForPayment('u1', 'price_x', 'pi_1'),
    ).resolves.toBeUndefined();
  });

  it('other database errors propagate (the webhook job is retried)', async () => {
    upsert.mockRejectedValue(new Error('db down'));

    await expect(
      repository.createUserFeatureForPayment('u1', 'price_x', 'pi_1'),
    ).rejects.toThrow('db down');
  });
});
