-- CreateEnum
CREATE TYPE "WalletAppReview" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "WalletAppKeyStatus" AS ENUM ('ACTIVE', 'RETIRED');

-- AlterTable
ALTER TABLE "wallet_app" ADD COLUMN     "review" "WalletAppReview",
ADD COLUMN     "reviewNote" TEXT,
ADD COLUMN     "reviewRequest" TEXT,
ADD COLUMN     "reviewedAt" TIMESTAMP(3),
ADD COLUMN     "reviewedBy" TEXT;

-- CreateTable
CREATE TABLE "wallet_app_key" (
    "kid" TEXT NOT NULL,
    "appId" TEXT NOT NULL,
    "publicKey" TEXT NOT NULL,
    "sealedSeed" TEXT NOT NULL,
    "status" "WalletAppKeyStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retiredAt" TIMESTAMP(3),

    CONSTRAINT "wallet_app_key_pkey" PRIMARY KEY ("kid")
);

-- CreateTable
CREATE TABLE "wallet_app_oauth_client" (
    "id" TEXT NOT NULL,
    "appId" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "sourceSlug" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "wallet_app_oauth_client_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "wallet_app_key_appId_status_idx" ON "wallet_app_key"("appId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_app_oauth_client_sourceSlug_key" ON "wallet_app_oauth_client"("sourceSlug");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_app_oauth_client_appId_method_key" ON "wallet_app_oauth_client"("appId", "method");

-- CreateIndex
CREATE INDEX "wallet_app_review_idx" ON "wallet_app"("review");

-- AddForeignKey
ALTER TABLE "wallet_app_key" ADD CONSTRAINT "wallet_app_key_appId_fkey" FOREIGN KEY ("appId") REFERENCES "wallet_app"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_app_oauth_client" ADD CONSTRAINT "wallet_app_oauth_client_appId_fkey" FOREIGN KEY ("appId") REFERENCES "wallet_app"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- At most one ACTIVE signing key per app (not expressible in the Prisma schema):
-- two requests racing to create an app's first key leave one, and the loser
-- reads the winner's.
CREATE UNIQUE INDEX "wallet_app_key_one_active" ON "wallet_app_key"("appId") WHERE "status" = 'ACTIVE';

-- Shared apps created before the review existed wait for it like a new one.
UPDATE "wallet_app" SET "review" = 'PENDING' WHERE "mode" = 'SHARED';
