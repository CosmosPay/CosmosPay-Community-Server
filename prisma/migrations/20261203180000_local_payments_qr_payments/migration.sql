-- Local payments (native plugin `manteca`): merchants' QR codes and payment keys
-- paid in local money from the person's stablecoin, through the regional
-- payments partner. A new table only.
-- CreateTable
CREATE TABLE "local_payments_qr_payment" (
    "id" TEXT NOT NULL,
    "consumerId" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "destinationHash" TEXT NOT NULL,
    "rail" TEXT,
    "asset" TEXT NOT NULL,
    "fundingNetwork" TEXT NOT NULL,
    "recipientName" TEXT,
    "recipientIdHint" TEXT,
    "localCurrency" TEXT,
    "localAmount" TEXT,
    "assetAmount" TEXT,
    "price" TEXT,
    "lockCode" TEXT NOT NULL,
    "lockExpiresAt" TIMESTAMP(3) NOT NULL,
    "syntheticId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'previewed',
    "depositAddress" TEXT,
    "refundedAmount" TEXT,
    "errorCodes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "providerUpdatedAt" TIMESTAMP(3),
    "checkedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "local_payments_qr_payment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "local_payments_qr_payment_consumerId_network_createdAt_idx" ON "local_payments_qr_payment"("consumerId", "network", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "local_payments_qr_payment_network_syntheticId_key" ON "local_payments_qr_payment"("network", "syntheticId");

-- AddForeignKey
ALTER TABLE "local_payments_qr_payment" ADD CONSTRAINT "local_payments_qr_payment_consumerId_fkey" FOREIGN KEY ("consumerId") REFERENCES "consumer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
