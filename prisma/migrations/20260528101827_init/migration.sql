-- CreateTable
CREATE TABLE "PrReviewComment" (
    "id" TEXT NOT NULL,
    "prNumber" INTEGER NOT NULL,
    "filePath" TEXT NOT NULL,
    "line" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "ghCommentId" TEXT NOT NULL,
    "fixStatus" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PrReviewComment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrTaskSummary" (
    "prNumber" INTEGER NOT NULL,
    "totalChunksProcessed" INTEGER NOT NULL DEFAULT 0,
    "totalCostUSD" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "status" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrTaskSummary_pkey" PRIMARY KEY ("prNumber")
);

-- CreateTable
CREATE TABLE "AgentAuditLog" (
    "id" TEXT NOT NULL,
    "prNumber" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "agentName" TEXT NOT NULL,
    "modelName" TEXT NOT NULL,
    "filePath" TEXT NOT NULL,
    "hunkHeader" TEXT NOT NULL,
    "promptTokens" INTEGER NOT NULL,
    "completionTokens" INTEGER NOT NULL,
    "calculatedCostUSD" DOUBLE PRECISION NOT NULL,
    "rawOutput" TEXT NOT NULL,

    CONSTRAINT "AgentAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PrReviewComment_ghCommentId_key" ON "PrReviewComment"("ghCommentId");

-- CreateIndex
CREATE INDEX "PrReviewComment_prNumber_fixStatus_idx" ON "PrReviewComment"("prNumber", "fixStatus");

-- CreateIndex
CREATE INDEX "AgentAuditLog_prNumber_idx" ON "AgentAuditLog"("prNumber");
