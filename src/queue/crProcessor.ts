import IORedis from "ioredis";
import { Octokit } from "@octokit/rest";
import { Queue, Worker, Job } from 'bullmq';
import { runMultiAgentReviewWithPG, verifyIncrementalFixWithPG } from "../agent/graph";
import { prisma } from "../utils/db";

const connection: any = new IORedis(process.env.REDIS_URL || "redis://127.0.0.1:6379");
const octokit = new Octokit({ auth: process.env.GITHUB_TOKEN });

export const crQueue = new Queue("enterprise-cr-stream", { connection });
export const crWorker = new Worker('enterprise-cr-stream', async (job: Job) => {
    const { action, owner, repo, prNumber, commitId, chunk, config, latesFilePatches } = job.data;
    if (action == 'review_new_chunk') {
        const suggestions = await runMultiAgentReviewWithPG.invoke({
            chunk, prNumber, config, securityIssues: [], logicIssues: [], performanceIssues: [], finalSuggestions: []
        });
        for (const sg of suggestions.finalSugIssues) {
            try {
                const { data: ghComment } = await octokit.rest.pulls.createReviewComment({
                    owner, repo, pull_number: prNumber, commit_id: commitId,
                    path: sg.path, line: sg.line, side: "RIGHT", body: sg.body
                });
                await prisma.prReviewComment.create({
                    data: { prNumber, filePath: sg.path, line: sg.line, body: sg.body, ghCommentId: ghComment.id.toString(), fixStatus: "PENDING" }
                })

            } catch (e: any) {
                console.warn(`[GitHub API] 规避行号漂移拦截: ${sg.path}:${sg.line} -> ${e.message}`);
            }
        }
    }

    if (action == 'incremental_audit') {
        const activeDebts = await prisma.prReviewComment.findMany({
            where: {
                prNumber, fixStatus: "PENDING"
            }
        })
        for (const debt of activeDebts) {
            const latestPatch = latesFilePatches[debt.filePath];
            if (!latestPatch) continue;
            const audit = await verifyIncrementalFixWithPG(prNumber, debt.filePath, debt.body, latestPatch, config)
            if (audit.isFixed) {
                await octokit.rest.pulls.createReplyForReviewComment({
                    owner, repo, pull_number: prNumber, comment_id: parseInt(debt.ghCommentId, 10),
                    body: `🟢 **AI 自动核销成功:**\n\n> ⚖️ **审计依据：** ${audit.reason}\n\n 经台账审计流水比对，最新订正代码已妥善修复此问题。本对话自动结案。`
                });
                await prisma.prReviewComment.update({
                    where: { id: debt.id }, data: { fixStatus: "RESOLVED" }
                })
            }
        }
    }

    // ================= 财务总账汇总更新 =================
    const costAgg = await prisma.agentAuditLog.aggregate({
        where: { prNumber }, _sum: { calculatedCostUSD: true }, _count: { id: true }
    })
    const totalCost = costAgg._sum.calculatedCostUSD || 0;
    await prisma.crTaskSummary.upsert({
        where: { prNumber },
        update: { totalChunksProcessed: (costAgg._count.id || 0) / 3, totalCostUSD: totalCost, status: "COMPLETED" },
        create: { prNumber, totalChunksProcessed: 1, totalCostUSD: totalCost, status: "COMPLETED" }
    });

    console.log(`\n================= 💾 PostgreSQL 财务结算看板 =================`);
    console.log(`* 截止当前该 PR 产生的真实美金账单: $${totalCost.toFixed(6)} USD`);
    console.log(`=================================================================\n`);
}, { connection, concurrency: 4 }) // 并发控频，确保不触发厂商 429 频限雪崩)
