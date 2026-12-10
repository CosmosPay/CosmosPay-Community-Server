-- CreateTable
CREATE TABLE "wallet_account_address" (
    "id" TEXT NOT NULL,
    "walletAccountId" TEXT NOT NULL,
    "chain" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "wallet_account_address_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "wallet_account_address_walletAccountId_chain_key" ON "wallet_account_address"("walletAccountId", "chain");

-- AddForeignKey
ALTER TABLE "wallet_account_address" ADD CONSTRAINT "wallet_account_address_walletAccountId_fkey" FOREIGN KEY ("walletAccountId") REFERENCES "wallet_account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
