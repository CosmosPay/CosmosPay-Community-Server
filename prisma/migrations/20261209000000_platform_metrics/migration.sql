-- CreateTable
CREATE TABLE "platform_metric_daily" (
    "day" DATE NOT NULL,
    "source" TEXT NOT NULL,
    "metric" TEXT NOT NULL,
    "dimension" TEXT NOT NULL DEFAULT '',
    "value" DECIMAL(38,10) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "platform_metric_daily_pkey" PRIMARY KEY ("day","source","metric","dimension")
);

-- CreateTable
CREATE TABLE "platform_metric_cursor" (
    "source" TEXT NOT NULL,
    "key" TEXT NOT NULL DEFAULT '',
    "cursor" TEXT NOT NULL DEFAULT '',
    "through" DATE,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "platform_metric_cursor_pkey" PRIMARY KEY ("source","key")
);

-- CreateTable
CREATE TABLE "platform_metric_snapshot" (
    "period" TEXT NOT NULL,
    "summary" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_metric_snapshot_pkey" PRIMARY KEY ("period")
);

-- CreateIndex
CREATE INDEX "platform_metric_daily_source_metric_day_idx" ON "platform_metric_daily"("source", "metric", "day");
