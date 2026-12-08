-- Local payments in Latin America (native plugin `manteca`): each consumer's
-- identity verification at the regional payments partner, one per network, and
-- every signed webhook delivery by the SHA-256 of its body. New tables only.
-- CreateTable
CREATE TABLE "local_payments_verification" (
    "id" TEXT NOT NULL,
    "consumerId" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "taxIdHint" TEXT NOT NULL,
    "providerUserId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'onboarding',
    "tasks" JSONB,
    "providerUpdatedAt" TIMESTAMP(3),
    "checkedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "local_payments_verification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "local_payments_webhook_event" (
    "id" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "processedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "local_payments_webhook_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "local_payments_verification_consumerId_network_key" ON "local_payments_verification"("consumerId", "network");

-- CreateIndex
CREATE UNIQUE INDEX "local_payments_verification_network_providerUserId_key" ON "local_payments_verification"("network", "providerUserId");

-- CreateIndex
CREATE INDEX "local_payments_webhook_event_createdAt_idx" ON "local_payments_webhook_event"("createdAt");

-- AddForeignKey
ALTER TABLE "local_payments_verification" ADD CONSTRAINT "local_payments_verification_consumerId_fkey" FOREIGN KEY ("consumerId") REFERENCES "consumer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
