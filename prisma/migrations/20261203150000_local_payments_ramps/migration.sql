-- Local payments (native plugin `manteca`): purchases and sales of stablecoins
-- for local money, one synthetic operation each at the regional payments
-- partner. A new table only.
-- CreateTable
CREATE TABLE "local_payments_ramp" (
    "id" TEXT NOT NULL,
    "consumerId" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "side" TEXT NOT NULL,
    "asset" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "cryptoNetwork" TEXT NOT NULL,
    "address" TEXT,
    "payoutNetwork" TEXT,
    "payoutHint" TEXT,
    "amountUnit" TEXT NOT NULL,
    "amount" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "requestHash" TEXT NOT NULL,
    "syntheticId" TEXT,
    "syntheticNumberId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'creating',
    "depositAddress" TEXT,
    "depositAlias" TEXT,
    "depositExpiresAt" TIMESTAMP(3),
    "fiatAmount" TEXT,
    "tokenAmount" TEXT,
    "price" TEXT,
    "errorCodes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "providerUpdatedAt" TIMESTAMP(3),
    "checkedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "local_payments_ramp_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "local_payments_ramp_consumerId_network_createdAt_idx" ON "local_payments_ramp"("consumerId", "network", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "local_payments_ramp_consumerId_network_idempotencyKey_key" ON "local_payments_ramp"("consumerId", "network", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "local_payments_ramp_network_syntheticId_key" ON "local_payments_ramp"("network", "syntheticId");

-- AddForeignKey
ALTER TABLE "local_payments_ramp" ADD CONSTRAINT "local_payments_ramp_consumerId_fkey" FOREIGN KEY ("consumerId") REFERENCES "consumer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
