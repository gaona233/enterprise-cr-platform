import { Annotation, StateGraph } from "@langchain/langgraph"
import { CodeChunk } from "../utils/splitter"
import OpenAI from "openai";
import { z } from "zod";
import { requestUnifiedLLM, SupportedProvider } from "../utils/llmAdapter";
import { calculateMultiLLMCost } from "../utils/costCalculator";
import { prisma } from "../utils/db";

const ai = new OpenAI({
    apiKey: process.env.DASHSCOPE_API_KEY,
    baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
});

const AgentState = Annotation.Root({
    chunk: Annotation<CodeChunk>(),
    prNumber: Annotation<number>(),
    config: Annotation<any>(),
    securityIssues: Annotation<any[]>(),
    logicIssues: Annotation<any[]>(),
    performanceIssues: Annotation<any[]>(),
    finalSugIssues: Annotation<any[]>(),
    finalSuggestions: Annotation<any[]>(),
})

// =================【第一阶段：专家 Agent 矩阵，全同步并行审查】=================

const securityAgentNode = async (state: typeof AgentState.State) => {
    const { chunk, prNumber, config } = state
    const provider = config.securityProvider || 'qianwen'; // 动态指定厂商
    const model = config.securityModel || "qwen-max";      // 动态指定模型
    // 2. 准备提示词
    const systemInstruction = "你是一个代码安全专家。请严格审视补丁，搜寻密钥泄露、SQL注入或越权漏洞。必须严格按 Schema 结构返回 JSON。";
    const prompt = `【全局压缩引用字典】:\n${chunk.fileSummary}\n\n【评审变动代码】:\n${chunk.patch}`;

    console.log(`[Agent] 🚀 正在呼叫大模型，当前路由: [${provider} -> ${model}]`);
    // 3. 【核心调用】一行代码，抹平所有厂商底座差异
    const res = await requestUnifiedLLM(
        provider,
        model,
        prompt,
        getUniversalIssueSchema(), // 强行对齐的标准结构契约
        systemInstruction
    );
    try {
        const data = JSON.parse(res.text);
        const cost = calculateMultiLLMCost(model, res.promptTokens, res.completionTokens
        );
        await prisma.agentAuditLog.create({
            data: {
                prNumber, action: "review_new_chunk", agentName: "SecurityAgent", modelName: `${provider}/${model}`,
                filePath: chunk.filePath, hunkHeader: chunk.hunkHeader, promptTokens: res.promptTokens,
                completionTokens: res.completionTokens, calculatedCostUSD: cost, rawOutput: res.text
            }
        })
        return { securityIssues: data?.issues || [] }
    } catch (error) {
        console.error("[🔥 严重异常] 降级护栏均未接住，JSON 解析彻底失败:", res.text);
        return { securityIssues: [] }; // 生产环境兜底，防止单个切片异常导致整个队列中断
    }

}


const logicAgentNode = async (state: typeof AgentState.State) => {
    const { chunk, prNumber, config } = state
    const provider = config.securityProvider || 'qianwen'; // 动态指定厂商
    const model = config.securityModel || "qwen-max";      // 动态指定模型
    // 2. 准备提示词
    const systemInstruction = "你是一个硬核业务逻辑审计师。请挖掘此代码片段中是否有潜在的空指针、边界死角或逻辑并发竞争风险。必须严格按 Schema 结构返回 JSON。";
    const prompt = `【闭合语义上下文】:\n${chunk.semanticContext}\n\n【评审变动代码】:\n${chunk.patch}`;
    console.log(`[Agent] 🚀 正在呼叫大模型，当前路由: [${provider} -> ${model}]`);
    // 3. 【核心调用】一行代码，抹平所有厂商底座差异
    const res = await requestUnifiedLLM(
        provider,
        model,
        prompt,
        getUniversalIssueSchema(), // 强行对齐的标准结构契约
        systemInstruction
    );
    try {
        const data = JSON.parse(res.text);
        const cost = calculateMultiLLMCost(model, res.promptTokens, res.completionTokens
        );
        await prisma.agentAuditLog.create({
            data: {
                prNumber, action: "review_new_chunk", agentName: "LogicAgent", modelName: `${provider}/${model}`,
                filePath: chunk.filePath, hunkHeader: chunk.hunkHeader, promptTokens: res.promptTokens,
                completionTokens: res.completionTokens, calculatedCostUSD: cost, rawOutput: res.text
            }
        });
        return { logicIssues: data?.issues || [] }
    } catch (error) {
        console.error("[🔥 严重异常] 降级护栏均未接住，JSON 解析彻底失败:", res.text);
        return { logicIssues: [] }; // 生产环境兜底，防止单个切片异常导致整个队列中断
    }

}


const performanceAgentNode = async (state: typeof AgentState.State) => {
    const { chunk, prNumber, config } = state
    const provider = config.securityProvider || 'qianwen'; // 动态指定厂商
    const model = config.securityModel || "qwen-max";      // 动态指定模型
    // 2. 准备提示词
    const systemInstruction = "你是一个系统性能架构师。请搜寻这段代码中是否有严重的性能黑洞（如 ORM 大循环 N+1 次查询等）。必须严格按 Schema 结构返回 JSON。";
    const prompt = `请审查以下代码切片的变动是否存在系统性能问题：\n\n${chunk.patch}`;

    console.log(`[Agent] 🚀 正在呼叫大模型，当前路由: [${provider} -> ${model}]`);
    // 3. 【核心调用】一行代码，抹平所有厂商底座差异
    const res = await requestUnifiedLLM(
        provider,
        model,
        prompt,
        getUniversalIssueSchema(), // 强行对齐的标准结构契约
        systemInstruction
    );
    try {
        const data = JSON.parse(res.text);
        const cost = calculateMultiLLMCost(model, res.promptTokens, res.completionTokens
        );
        await prisma.agentAuditLog.create({
            data: {
                prNumber, action: "review_new_chunk", agentName: "PerformanceAgent", modelName: `${provider}/${model}`,
                filePath: chunk.filePath, hunkHeader: chunk.hunkHeader, promptTokens: res.promptTokens,
                completionTokens: res.completionTokens, calculatedCostUSD: cost, rawOutput: res.text
            }
        });
        return { logicIssues: data?.issues || [] }
    } catch (error) {
        console.error("[🔥 严重异常] 降级护栏均未接住，JSON 解析彻底失败:", res.text);
        return { performanceIssues: [] }; // 生产环境兜底，防止单个切片异常导致整个队列中断
    }

}

const reviewWorkflow = new StateGraph(AgentState)
    .addNode('securityAgentNode', securityAgentNode)
    .addNode('logicAgentNode', logicAgentNode)
    .addNode('performanceAgentNode', performanceAgentNode)
    .addNode('Aggregator', async (state) => {
        const merged: any[] = [];
        const match = state.chunk.hunkHeader.match(/@@ -\d+,\d+ \+(\d+),\d+ @@/);
        const startLine = match ? parseInt(match[1], 10) : 1;
        const add = (list: any[], t: string) => list.forEach(i => merged.push({ path: state.chunk.filePath, line: startLine + (i.lineOffset || 0), body: `#### 🤖 AI [${t}] Reviewer\n\n${i.body}` }));
        add(state.securityIssues, "🔥安全隐患"); add(state.logicIssues, "🔍逻辑漏洞"); add(state.performanceIssues, "⚡性能缺陷");
        return { finalSuggestions: merged };
    }).addEdge('__start__', 'securityAgentNode')
    .addEdge('__start__', 'logicAgentNode')
    .addEdge('__start__', 'performanceAgentNode')
    .addEdge('Aggregator', '__end__')

export const runMultiAgentReviewWithPG = reviewWorkflow.compile();

// =================【第二阶段：二次提交（synchronize），审计员点对点核账】=================


export const verifyIncrementalFixWithPG = async (
    prNumber: number,
    filePath: string,
    historicalComment: string,
    currentPatch: string,
    config: any
) => {
    // 1. 从项目全局配置或参数中动态抓取审计员要使用的厂商与模型（默认用极速且便宜的 gpt-4o-mini 或 qwen-plus）
    const provider: SupportedProvider = config.auditorProvider || "qianwen";
    const model = config.auditorModel || "qwen-plus";
    // 2. 组装具备强大判准能力的系统级硬指令
    const systemInstruction = `你是一个严谨的代码对账审计员。
你的唯一任务是对比人类开发者最新的代码补丁，判定原先遗留的代码隐患是否已被成功修复。
你必须抛弃感性，进行极其客观的布尔判定。
如果补丁确实改对了，isFixed 返回 true；如果开发者无视了该意见、或者改错了、没改彻底，isFixed 必须返回 false。`;
    // 3. 组装输入上下文
    const prompt = `
=== [历史遗留隐患台账] ===
文件路径: ${filePath}
原 AI 审查意见: 
${historicalComment}

=== [开发者最新提交的订正补丁 (Git Diff Patch)] ===
${currentPatch}

请结合上述两者进行点对点核账审计，并输出指定的 JSON 结构。
`;

    console.log(`[Agent] 🚀 正在呼叫大模型，当前路由: [${provider} -> ${model}]`);
    // 4. 【核心调用】扔给带全自动降级护栏的统一适配器
    const res = await requestUnifiedLLM(
        provider,
        model,
        prompt,
        getAuditorSchema(), // 传入上面的布尔强约束 Schema
        systemInstruction
    );
    try {
        const data = JSON.parse(res.text);
        const cost = calculateMultiLLMCost(model, res.promptTokens, res.completionTokens
        );
        await prisma.agentAuditLog.create({
            data: {
                prNumber, action: "incremental_audit", agentName: "AuditorAgent", modelName: `${provider}/${model}`,
                filePath, hunkHeader: "增量核销比对", promptTokens: res.promptTokens,
                completionTokens: res.completionTokens, calculatedCostUSD: cost, rawOutput: res.text
            }
        });
        return data
    } catch (error) {
        console.error("[🔥 审计员崩溃] 极端恶劣情况下 JSON 再次解析失败，强制维持挂账状态:", res.text);
        return { isFixed: false, reason: "审计数据解析异常，安全起见维持挂账状态，等待人工核验。" };
    }

}

export const IssueSchema = z.object({
    issues: z.array(
        z.object({
            lineOffset: z.number(),
            severity: z.enum([
                "low",
                "medium",
                "high",
            ]),
            body: z.string(),
        })
    )
})

/**
 * 生产级高兼容标准 JSON Schema 定义
 * 提示：所有 properties 里的字段都必须出现在 required 数组中，才能通过 OpenAI/千问的 strict: true 校验
 */
export function getUniversalIssueSchema() {
    return {
        type: "OBJECT",
        properties: {
            issues: {
                type: "ARRAY",
                description: "代码缺陷或隐患列表",
                items: {
                    type: "OBJECT",
                    properties: {
                        lineOffset: {
                            type: "INTEGER",
                            description: "缺陷所在位置相对于当前代码块第一行的相对偏移行数（从0开始计数）"
                        },
                        severity: {
                            type: "STRING",
                            description: "严重程度，只能是: CRITICAL, WARNING, ADVICE"
                        },
                        body: {
                            type: "STRING",
                            description: "详细的审查意见与修改建议，支持 Markdown 格式"
                        }
                    },
                    // ⚠️ 极其关键：必须100%全包含，一个都不能漏
                    required: ["lineOffset", "severity", "body"],
                    additionalProperties: false // OpenAI 强约束模式要求必须显式声明禁止多余属性
                }
            }
        },
        required: ["issues"],
        additionalProperties: false
    };
}

/**
 * 审计员核账专用的统一 JSON Schema
 */
export function getAuditorSchema() {
    return {
        type: "OBJECT",
        properties: {
            isFixed: {
                type: "BOOLEAN",
                description: "最新提交的代码补丁是否已经完美修复/解决了原意见中提到的隐患漏洞。修复了返回 true，未修复或未理睬返回 false。"
            },
            reason: {
                type: "STRING",
                description: "做出该核销判定的核心依据和简短理由（支持 Markdown）"
            }
        },
        required: ["isFixed", "reason"],
        additionalProperties: false
    };
}