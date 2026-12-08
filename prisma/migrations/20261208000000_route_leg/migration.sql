-- CreateTable
CREATE TABLE "route_leg" (
    "id" TEXT NOT NULL,
    "consumerId" TEXT NOT NULL,
    "anchorKind" TEXT NOT NULL,
    "anchorId" TEXT NOT NULL,
    "legKind" TEXT NOT NULL,
    "source" TEXT,
    "sequence" TEXT,
    "legRef" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "route_leg_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "route_leg_consumerId_createdAt_idx" ON "route_leg"("consumerId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "route_leg_anchorKind_anchorId_legKind_key" ON "route_leg"("anchorKind", "anchorId", "legKind");

-- AddForeignKey
ALTER TABLE "route_leg" ADD CONSTRAINT "route_leg_consumerId_fkey" FOREIGN KEY ("consumerId") REFERENCES "consumer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
