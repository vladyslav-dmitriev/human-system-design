/*
  Warnings:

  - A unique constraint covering the columns `[paymentIntentId]` on the table `UserFeature` will be added. If there are existing duplicate values, this will fail.

  Столбец новый, у всех существующих строк NULL, а NULL уникальный индекс Postgres не сравнивает:
  дублей быть не может.

*/
-- AlterTable
ALTER TABLE "UserFeature" ADD COLUMN     "paymentIntentId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "UserFeature_paymentIntentId_key" ON "UserFeature"("paymentIntentId");
