-- CreateTable
CREATE TABLE "WeightForecast" (
    "id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "startDate" TIMESTAMP(3) NOT NULL,
    "startWeightLb" DOUBLE PRECISION NOT NULL,
    "goalWeightLb" DOUBLE PRECISION NOT NULL,
    "dailyKcal" INTEGER NOT NULL,
    "proteinG" INTEGER,
    "carbsG" INTEGER,
    "fatG" INTEGER,
    "bigDaysPerMonth" INTEGER NOT NULL DEFAULT 0,
    "refBodyFatPct" DOUBLE PRECISION,
    "refWeightLb" DOUBLE PRECISION,
    "milestones" JSONB,
    "engineVersion" TEXT NOT NULL,
    "band" JSONB NOT NULL,
    "goalDays" JSONB NOT NULL,
    "note" TEXT,
    "archivedAt" TIMESTAMP(3),
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WeightForecast_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WeightForecast_userId_status_idx" ON "WeightForecast"("userId", "status");

-- CreateIndex
CREATE INDEX "WeightForecast_userId_startDate_idx" ON "WeightForecast"("userId", "startDate");

-- AddForeignKey
ALTER TABLE "WeightForecast" ADD CONSTRAINT "WeightForecast_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Hand-appended (Prisma cannot express partial indexes in the schema):
CREATE UNIQUE INDEX "weight_forecast_one_active_per_user" ON "WeightForecast"("userId") WHERE status = 'active';
