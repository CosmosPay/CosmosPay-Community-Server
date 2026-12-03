-- Checkout sessions paid from a local wallet account (native plugin
-- `mercadopago`): a session's price in local money, the methods plugins serve,
-- and the plugin's own tables (the merchants' connected accounts, OAuth
-- authorizations in flight, and each session's checkout at the partner).
-- AlterTable
ALTER TABLE "checkout_session" ADD COLUMN     "completedReference" TEXT,
ADD COLUMN     "localAmount" TEXT,
ADD COLUMN     "localCurrency" TEXT;

-- CreateTable
CREATE TABLE "checkout_session_method" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "checkout_session_method_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mercadopago_connection" (
    "id" TEXT NOT NULL,
    "consumerId" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "liveMode" BOOLEAN NOT NULL,
    "accessTokenSealed" TEXT NOT NULL,
    "refreshTokenSealed" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "refreshedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mercadopago_connection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mercadopago_oauth_state" (
    "id" TEXT NOT NULL,
    "consumerId" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "returnUrl" TEXT NOT NULL,
    "codeVerifierSealed" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mercadopago_oauth_state_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mercadopago_checkout" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "connectionId" TEXT,
    "accountId" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "preferenceId" TEXT NOT NULL,
    "checkoutUrl" TEXT NOT NULL,
    "amount" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "feeAmount" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "paymentId" TEXT,
    "paidAt" TIMESTAMP(3),
    "lastCheckedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mercadopago_checkout_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "checkout_session_method_sessionId_method_key" ON "checkout_session_method"("sessionId", "method");

-- CreateIndex
CREATE INDEX "mercadopago_connection_expiresAt_idx" ON "mercadopago_connection"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "mercadopago_connection_consumerId_network_key" ON "mercadopago_connection"("consumerId", "network");

-- CreateIndex
CREATE INDEX "mercadopago_oauth_state_expiresAt_idx" ON "mercadopago_oauth_state"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "mercadopago_checkout_sessionId_key" ON "mercadopago_checkout"("sessionId");

-- CreateIndex
CREATE INDEX "mercadopago_checkout_status_lastCheckedAt_idx" ON "mercadopago_checkout"("status", "lastCheckedAt");

-- AddForeignKey
ALTER TABLE "checkout_session_method" ADD CONSTRAINT "checkout_session_method_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "checkout_session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mercadopago_connection" ADD CONSTRAINT "mercadopago_connection_consumerId_fkey" FOREIGN KEY ("consumerId") REFERENCES "consumer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mercadopago_oauth_state" ADD CONSTRAINT "mercadopago_oauth_state_consumerId_fkey" FOREIGN KEY ("consumerId") REFERENCES "consumer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mercadopago_checkout" ADD CONSTRAINT "mercadopago_checkout_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "checkout_session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mercadopago_checkout" ADD CONSTRAINT "mercadopago_checkout_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "mercadopago_connection"("id") ON DELETE SET NULL ON UPDATE CASCADE;
