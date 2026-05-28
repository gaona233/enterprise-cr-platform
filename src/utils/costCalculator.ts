// 定义一个多厂商模型价格表（每百万 Token 的美金数）
const PRICING_TABLE: Record<string, { inputPerM: number; outputPerM: number }> = {
  // Google
  "gemini-2.5-flash": { inputPerM: 0.075, outputPerM: 0.30 },
  "gemini-2.5-pro":   { inputPerM: 1.25,  outputPerM: 5.00 },
  // OpenAI
  "gpt-4o-mini":      { inputPerM: 0.15,  outputPerM: 0.60 },
  "gpt-4o":           { inputPerM: 2.50,  outputPerM: 10.00 },
  // 千问 (折算成美金后的近似汇率价)
  "qwen-plus":        { inputPerM: 0.14,  outputPerM: 0.28 }, 
  "qwen-max":         { inputPerM: 2.80,  outputPerM: 8.40 }
};

export function calculateMultiLLMCost(modelName: string, promptTokens: number, completionTokens: number): number {
  const price = PRICING_TABLE[modelName] || { inputPerM: 0.5, outputPerM: 1.5 }; // 找不到时的保守兜底价

  const inputCost = (promptTokens / 1000000) * price.inputPerM;
  const outputCost = (completionTokens / 1000000) * price.outputPerM;
  
  return parseFloat((inputCost + outputCost).toFixed(6));
}