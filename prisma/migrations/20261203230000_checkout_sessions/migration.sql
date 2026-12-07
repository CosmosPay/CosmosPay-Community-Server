-- Checkout sessions: one purchase a merchant asks to be paid, offered to the
-- buyer in every way the merchant can be paid. A new table and two webhook
-- event types.
-- AlterEnum
ALTER TYPE "WebhookEventType" ADD VALUE 'CHECKOUT_SESSION_COMPLETED';
ALTER TYPE "WebhookEventType" ADD VALUE 'CHECKOUT_SESSION_EXPIRED';

-- CreateTable
CREATE TABLE "checkout_session" (
    "id" TEXT NOT NULL,
    "consumerId" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "amount" TEXT NOT NULL,
    "chain" TEXT NOT NULL,
    "destination" TEXT NOT NULL,
    "asset" TEXT,
    "assetIssuer" TEXT,
    "description" TEXT,
    "reference" TEXT,
    "successUrl" TEXT,
    "cancelUrl" TEXT,
    "idempotencyKey" TEXT,
    "requestHash" TEXT NOT NULL,
    "paymentIntentId" TEXT,
    "completedMethod" TEXT,
    "completedAt" TIMESTAMP(3),
    "notifiedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "checkout_session_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "checkout_session_paymentIntentId_key" ON "checkout_session"("paymentIntentId");

-- CreateIndex
CREATE INDEX "checkout_session_consumerId_network_createdAt_idx" ON "checkout_session"("consumerId", "network", "createdAt");

-- CreateIndex
CREATE INDEX "checkout_session_status_expiresAt_idx" ON "checkout_session"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "checkout_session_consumerId_network_idempotencyKey_key" ON "checkout_session"("consumerId", "network", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "checkout_session" ADD CONSTRAINT "checkout_session_consumerId_fkey" FOREIGN KEY ("consumerId") REFERENCES "consumer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
