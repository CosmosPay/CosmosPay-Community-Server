-- AlterTable
ALTER TABLE "wallet_app" ADD COLUMN     "chains" TEXT[] DEFAULT ARRAY['stellar']::TEXT[];
