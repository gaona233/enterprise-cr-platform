import { GoogleGenAI } from "@google/genai";
import { OpenAI } from "openai";

export interface UnifiedLLMResponse {
  text: string;
  promptTokens: number;
  completionTokens: number;
}

export type SupportedProvider = "google" | "openai" | "qianwen";

const googleAI = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY || "" });
const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY || "" });
const qianwen = new OpenAI({
  apiKey: process.env.QWEN_API_KEY || "",
  baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1", 
});

/**
 * 核心高可用适配器：具备全自动 Schema 降级与物理文本清洗能力
 */
export async function requestUnifiedLLM(
  provider: SupportedProvider,
  model: string,
  prompt: string,
  jsonSchema: any,
  systemInstruction?: string
): Promise<UnifiedLLMResponse> {
  
  // ------------------ 1. Google Gemini ------------------
  if (provider === "google") {
    const res = await googleAI.models.generateContent({
      model, contents: prompt,
      config: { systemInstruction, responseMimeType: "application/json", responseSchema: jsonSchema }
    });
    return {
      text: cleanRawJsonText(res.text || "{}"), // 过一遍清洗护栏
      promptTokens: res.usageMetadata?.promptTokenCount || 0,
      completionTokens: res.usageMetadata?.candidatesTokenCount || 0
    };
  }

  // ------------------ 2. OpenAI / 千问 (带自动降级重试) ------------------
  const client = provider === "openai" ? openai : qianwen;
  const messages: any[] = [];
  
  if (systemInstruction) messages.push({ role: "system", content: systemInstruction });
  messages.push({ role: "user", content: prompt });

  try {
    // 【Tier 1】：首次尝试——最高规格的强约束 json_schema
    const res = await client.chat.completions.create({
      model,
      messages,
      response_format: {
        type: "json_schema",
        json_schema: { name: "review_schema", strict: true, schema: jsonSchema }
      }
    });

    return {
      text: cleanRawJsonText(res.choices[0].message.content || "{}"),
      promptTokens: res.usage?.prompt_tokens || 0,
      completionTokens: res.usage?.completion_tokens || 0
    };

  } catch (error: any) {
    // 🛡️ 核心捕获异常：如果检测到不支持 schema 的特征报错，立即启动 Tier 2 降级
    const errorMsg = error?.message || "";
    if (errorMsg.includes("json_schema") || errorMsg.includes("not supported") || error.status === 400) {
      console.warn(`[LLM Fallback] ⚠️ 判定当前模型 [${provider}/${model}] 不支持 json_schema。正在自动激活 Tier 2 降级策略（json_object + Prompt 强化）...`);
      
      // 强化 Prompt：既然没有原生 Schema 护栏，就必须在文本层加大剂量注入 Few-Shot 样本，约束模型理智
      const enhancedMessages:any[] = [
        { 
          role: "system", 
          content: `${systemInstruction || ""}\n【硬性死命令】你必须无条件返回合法的 JSON 对象，不要包含任何 markdown \`\`\`json 外壳。必须完美对齐以下格式样例:\n{"issues": [{"lineOffset": 0, "severity": "WARNING", "body": "建议优化"}]}` 
        },
        { role: "user", content: prompt }
      ];

      // 【Tier 2】：次选尝试——全厂商模型 100% 支持的 json_object 语法
      const fallbackRes = await client.chat.completions.create({
        model,
        messages: enhancedMessages,
        response_format: { type: "json_object" } // 仅要求输出格式为 JSON，抹平 schema 字段不支持的报错
      });

      return {
        text: cleanRawJsonText(fallbackRes.choices[0].message.content || "{}"),
        promptTokens: fallbackRes.usage?.prompt_tokens || 0,
        completionTokens: fallbackRes.usage?.completion_tokens || 0
      };
    }

    // 其他未知非 Schema 错误（如网络中断、认证失败），正常上抛
    throw error;
  }
}

/**
 * 【Tier 3】：物理清洗拦截器
 * 作用：解决部分“不听话”的模型在降级为 json_object 后，依然固执地在前后包裹 ```json ... ``` 导致 JSON.parse 崩溃的问题
 */
function cleanRawJsonText(rawText: string): string {
  let cleaned = rawText.trim();
  
  // 1. 如果带有 Markdown 代码块外壳，用正则精准剔除皮毛
  if (cleaned.includes("```")) {
    cleaned = cleaned.replace(/```json\s*/gi, "").replace(/```\s*$/g, "").trim();
  }
  
  // 2. 极端边缘情况：模型在 JSON 前面胡言乱语说了句“好的，这是你要的结果：”
  // 寻找第一个 '{' 和最后一个 '}' 进行截取
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }
  
  return cleaned;
}