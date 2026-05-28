import { Octokit } from '@octokit/rest';
import express from 'express';
import { crQueue } from './queue/crProcessor';
import { prisma } from './utils/db';
import { generateStaticFileSummary, splitPatchIntoSemanticHunks } from './utils/splitter';
const app = express();
app.use(express.json())

const ALLOWED_EXTENSIONS = ['.ts', '.js', '.jsx', '.tsx', '.py', '.go', '.java'];
const octokit = new Octokit({ auth: process.env.GITHUB_TOKEN });

app.post('/webhook/github', async (req, res) => {
    const event = req.headers['x-github-event'];
    const payload = req.body;
    if (event !== "pull_request" || !["opened", "synchronize"].includes(payload.action)) {
        return res.status(200).send("Ignored");
    }
    const owner = payload.repository.owner.login;
    const repo = payload.repository.name;
    const prNumber = payload.pull_request.number;
    const commitId = payload.pull_request.head.sha;
    const actionType = payload.action;
    // 全厂商热插拔精细化分流配置（可自由组合）
  const modelConfig = {
    securityProvider: "openai",   securityModel: "gpt-4o-mini",
    logicProvider: "qianwen",     logicModel: "qwen-max",
    perfProvider: "google",       perfModel: "gemini-2.5-flash",
    auditorProvider: "qianwen",   auditorModel: "qwen-plus"
  };
  try {
        const { data: files } = await octokit.rest.pulls.listFiles({
        owner,
        repo,
        pull_number: prNumber,
    });
    const latestFilePatches: Record<string, string> = {};
    files.forEach(f => {
        if (f.patch) {
            latestFilePatches[f.filename] = f.patch;
        }
    })

    if (actionType == 'synchronize') {
        // 二次代码提交绝不重复审查全量，直接丢给审计员进行点对点台账核销
      await crQueue.add("run-incremental-audit", { action: "incremental_audit", owner, repo, prNumber, latestFilePatches, config: modelConfig });    } else {
        for (const file of files) {
            if (!ALLOWED_EXTENSIONS.some(ext => file.filename.endsWith(ext))) {
                let fullContent = '';
                try {
                    const { data: src } = await octokit.rest.repos.getContent({ owner, repo, path: file.filename, ref: commitId }) as any;
                    fullContent = Buffer.from(src.content, "base64").toString("utf-8");
                } catch (error) {
                    console.log(error)
                }
                const summaryDict = generateStaticFileSummary(file.filename, fullContent)
                const chunks = splitPatchIntoSemanticHunks(file.filename, file.patch!, fullContent, summaryDict);
                for (const chunk of chunks) {
                await crQueue.add("run-new-chunk-review", { action: "review_new_chunk", owner, repo, prNumber, commitId, chunk, config: modelConfig });
                }
            }
        }
    }
    return res.status(200).send("Accepted");
  } catch (error) {
    return res.status(500).send("Error");
  }

})

app.get("/admin/cost/:prNumber", async (req, res) => {
  const prNumber = parseInt(req.params.prNumber, 10);
  const summary = await prisma.crTaskSummary.findUnique({ where: { prNumber } });
  if (!summary) return res.status(404).json({ error: "未找到该 PR 的结算快照" });
  return res.json(summary);
});

app.get('/admin/audit-logs/:prNumber',async (req , res) => {
    const prNumber = parseInt(req.params.prNumber ,10);
    const logs = await prisma.AgentAuditLog.findMany({
        where:{prNumber},
        orderBy:{timestamp: "desc"}
    })
    return res.json({ prNumber, totalModelCallsRecorded: logs.length, historyTrails: logs });
} )

app.listen(3000, () => console.log("3000 success"));