-- Local payments (native plugin `manteca`): bank accounts of the person's own
-- in local money at the regional payments partner, and the transfers into and
-- out of them. New tables only.
-- CreateTable
CREATE TABLE "local_payments_account" (
    "id" TEXT NOT NULL,
    "consumerId" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "providerAccountId" TEXT,
    "rail" TEXT,
    "address" TEXT,
    "alias" TEXT,
    "qrCode" TEXT,
    "checkedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "local_payments_account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "local_payments_account_transfer" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "providerTransferId" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "amount" TEXT NOT NULL,
    "filledAmount" TEXT NOT NULL,
    "counterpartyHint" TEXT,
    "providerCreatedAt" TIMESTAMP(3),
    "providerUpdatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "local_payments_account_transfer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "local_payments_account_consumerId_network_currency_key" ON "local_payments_account"("consumerId", "network", "currency");

-- CreateIndex
CREATE UNIQUE INDEX "local_payments_account_network_address_key" ON "local_payments_account"("network", "address");

-- CreateIndex
CREATE INDEX "local_payments_account_transfer_accountId_createdAt_idx" ON "local_payments_account_transfer"("accountId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "local_payments_account_transfer_network_providerTransferId_key" ON "local_payments_account_transfer"("network", "providerTransferId");

-- AddForeignKey
ALTER TABLE "local_payments_account" ADD CONSTRAINT "local_payments_account_consumerId_fkey" FOREIGN KEY ("consumerId") REFERENCES "consumer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "local_payments_account_transfer" ADD CONSTRAINT "local_payments_account_transfer_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "local_payments_account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
