-- CreateEnum
CREATE TYPE "WalletAppMode" AS ENUM ('SHARED', 'ISOLATED');

-- CreateEnum
CREATE TYPE "WalletAppStatus" AS ENUM ('ACTIVE', 'DISABLED');

-- DropIndex
DROP INDEX "wallet_account_email_key";

-- AlterTable
ALTER TABLE "wallet_account" ADD COLUMN     "realm" TEXT NOT NULL DEFAULT 'cosmos';

-- AlterTable
ALTER TABLE "wallet_auth_handshake" ADD COLUMN     "realm" TEXT NOT NULL DEFAULT 'cosmos';

-- AlterTable
ALTER TABLE "wallet_login_code" ADD COLUMN     "realm" TEXT NOT NULL DEFAULT 'cosmos';

-- CreateTable
CREATE TABLE "wallet_app" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "logoUrl" TEXT,
    "mode" "WalletAppMode" NOT NULL,
    "allowedOrigins" TEXT[],
    "returnUrls" TEXT[],
    "methods" TEXT[],
    "status" "WalletAppStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "wallet_app_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallet_app_user" (
    "id" TEXT NOT NULL,
    "appId" TEXT NOT NULL,
    "walletAccountId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wallet_app_user_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "wallet_app_organizationId_idx" ON "wallet_app"("organizationId");

-- CreateIndex
CREATE INDEX "wallet_app_user_appId_lastSeenAt_idx" ON "wallet_app_user"("appId", "lastSeenAt");

-- CreateIndex
CREATE INDEX "wallet_app_user_walletAccountId_idx" ON "wallet_app_user"("walletAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_app_user_appId_walletAccountId_key" ON "wallet_app_user"("appId", "walletAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_account_realm_email_key" ON "wallet_account"("realm", "email");

-- AddForeignKey
ALTER TABLE "wallet_app_user" ADD CONSTRAINT "wallet_app_user_appId_fkey" FOREIGN KEY ("appId") REFERENCES "wallet_app"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_app_user" ADD CONSTRAINT "wallet_app_user_walletAccountId_fkey" FOREIGN KEY ("walletAccountId") REFERENCES "wallet_account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

