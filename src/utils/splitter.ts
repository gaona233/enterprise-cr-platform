import { Project, SyntaxKind, Node, SourceFile } from "ts-morph";

// 复用同一个内存 Project 实例,避免每次解析都重建 TS 编译器宿主。
// useInMemoryFileSystem 防止 ts-morph 误访问真实文件系统。
const project = new Project({ useInMemoryFileSystem: true });

const TS_JS_REGEX = /\.(?:ts|tsx|js|jsx)$/;
// 捕获组形式,用于 String.split:分隔符会出现在结果数组的奇数索引。
const HUNK_HEADER_SPLIT = /(@@ -\d+,\d+ \+\d+,\d+ @@)/g;
// 仅捕获原文件起始行号(即变更点在旧文件中的定位)。
const HUNK_TARGET_LINE = /@@ -(\d+)/;

// 闭合域的体积上限:超过则回退到滑动窗口,避免把超大函数整段塞进上下文。
const MAX_INLINE_FUNCTION_LINES = 120;
// 滑动窗口兜底参数:target 上 20 行 + 下 25 行起步,括号未闭合最多再向下扩到 target+65 行。
const FALLBACK_LINES_BEFORE = 20;
const FALLBACK_LINES_AFTER = 25;
const FALLBACK_MAX_EXTEND = 65;

export interface CodeChunk {
  filePath: string;
  hunkHeader: string;
  patch: string;
  semanticContext: string;
  fileSummary: string;
}

/**
 * 静态分析文件内全部方法的定义和入参结构,作为零 Token 成本的宏观上帝视角
 */
export function generateStaticFileSummary(filePath: string, fullContent: string): string {
  if (!fullContent || !TS_JS_REGEX.test(filePath)) {
    return "非 TS/JS 语言或无源码,跳过生成摘要字典。";
  }

  let sf: SourceFile | null = null;
  try {
    sf = createTransientSourceFile(fullContent);
    const callables = [
      ...sf.getDescendantsOfKind(SyntaxKind.FunctionDeclaration),
      ...sf.getDescendantsOfKind(SyntaxKind.MethodDeclaration),
      ...sf.getDescendantsOfKind(SyntaxKind.ArrowFunction),
    ];

    const lines: string[] = ["【该文件全局方法引用字典】:"];
    for (const item of callables) {
      const name = getCallableName(item);
      if (!name) continue;
      const start = item.getStartLineNumber();
      const end = item.getEndLineNumber();
      const params = item.getParameters()
        .map(p => `${p.getName()}: ${p.getType().getText()}`)
        .join(", ");
      lines.push(`- 函数 \`${name}(${params})\` (第 ${start}-${end} 行)`);
    }
    return lines.join("\n") + "\n";
  } catch {
    return "静态摘要提取失败。";
  } finally {
    if (sf) project.removeSourceFile(sf);
  }
}

/**
 * 拆分策略概览
 * ─────────────────────────────────────────────────────────
 * 1) 物理层:按 git hunk 头 `@@ -a,b +c,d @@` 把 patch 切成独立片段。
 * 2) 语义层:用 hunk 起始行定位到 AST 节点,沿父链向上找最近的函数/方法/箭头函数闭合域。
 *           闭合域行数 < MAX_INLINE_FUNCTION_LINES 才采用,避免上下文爆炸。
 * 3) 兜底层:非 TS/JS、AST 失败、或函数过大 → 行窗口 + 括号配平算法滑动扩展边界。
 *
 * 单 chunk 体积估算:
 *   - patch:       通常 200 ~ 3000 字符(取决于 git 上下文行数)
 *   - semanticContext:
 *       · AST 闭合域:上限约 7200 字符(120 行 × 60 字符)
 *       · 滑动窗口  :上限约 5000 字符(85 行)
 *   - fileSummary: 同一文件的所有 chunk 共享一份,大小随文件可调用数量线性增长
 */
export function splitPatchIntoSemanticHunks(
  filePath: string,
  patchText: string,
  fullContent: string,
  fileSummary: string,
): CodeChunk[] {
  const parts = patchText.split(HUNK_HEADER_SPLIT);
  const chunks: CodeChunk[] = [];

  // 同一文件的所有 hunk 共用一次 AST 解析与一份行偏移表,避免 N 次重复解析。
  const canParse = !!fullContent && TS_JS_REGEX.test(filePath);
  const sf = canParse ? createTransientSourceFile(fullContent) : null;
  const lineOffsets = fullContent ? computeLineOffsets(fullContent) : null;

  try {
    let currentHeader = "";
    // split + 捕获组的输出形如 [前置, 头1, 体1, 头2, 体2, ...],奇数位是 hunk 头。
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (i % 2 === 1) {
        currentHeader = part;
      } else if (part.trim() && currentHeader) {
        const semanticContext = extractSemanticContext(fullContent, currentHeader, sf, lineOffsets);
        chunks.push({ filePath, hunkHeader: currentHeader, patch: part, semanticContext, fileSummary });
      }
    }
  } finally {
    // 清理临时 SourceFile,防止内存中文件表无限增长。
    if (sf) project.removeSourceFile(sf);
  }

  return chunks;
}

function createTransientSourceFile(content: string): SourceFile {
  const name = `__transient_${Date.now()}_${Math.random().toString(36).slice(2)}.ts`;
  return project.createSourceFile(name, content, { overwrite: true });
}

function getCallableName(item: Node): string | null {
  if (Node.isFunctionDeclaration(item) || Node.isMethodDeclaration(item)) {
    return item.getName() ?? null;
  }
  if (Node.isArrowFunction(item)) {
    const varDec = item.getFirstAncestorByKind(SyntaxKind.VariableDeclaration);
    return varDec?.getName() ?? null;
  }
  return null;
}

// 预计算 "行号 → 字符偏移" 映射表。
// 一次 O(n) 扫描换取后续每次行号定位的 O(1),避免反复 split + 累加 length。
function computeLineOffsets(content: string): number[] {
  const offsets: number[] = [0];
  for (let i = 0; i < content.length; i++) {
    if (content.charCodeAt(i) === 10 /* \n */) offsets.push(i + 1);
  }
  return offsets;
}

// 优先返回 AST 闭合域,失败或函数过大时降级到滑动窗口。
function extractSemanticContext(
  fullContent: string,
  hunkHeader: string,
  sf: SourceFile | null,
  lineOffsets: number[] | null,
): string {
  if (!fullContent) return "缺少全量源码。";

  const match = hunkHeader.match(HUNK_TARGET_LINE);
  if (!match) return fullContent.slice(0, 400);
  const targetLine = parseInt(match[1], 10);

  if (sf && lineOffsets && targetLine >= 1 && targetLine <= lineOffsets.length) {
    const enclosing = findEnclosingCallableAtLine(sf, lineOffsets, targetLine);
    // 只采用"中等体积"的容器:函数超过 120 行时它本身就该被拆,直接整段塞进上下文性价比低。
    if (enclosing && enclosing.getEndLineNumber() - enclosing.getStartLineNumber() < MAX_INLINE_FUNCTION_LINES) {
      return `[完整代码容器闭合域]\n${enclosing.getText()}`;
    }
  }

  return getBraceBalancedFallback(fullContent, targetLine);
}

function findEnclosingCallableAtLine(sf: SourceFile, lineOffsets: number[], targetLine: number): Node | null {
  try {
    const pos = lineOffsets[targetLine - 1];
    let node: Node | undefined = sf.getDescendantAtPos(pos);
    while (node) {
      const kind = node.getKind();
      if (
        kind === SyntaxKind.FunctionDeclaration ||
        kind === SyntaxKind.MethodDeclaration ||
        kind === SyntaxKind.ArrowFunction
      ) {
        return node;
      }
      node = node.getParent();
    }
  } catch {
    // fall through
  }
  return null;
}

// 滑动窗口 + 括号配平:从 target 上下取一段窗口,若 `{` 多于 `}` 则向下扩张直到配平或撞硬上限。
// 用于无法 AST 解析或函数过大的兜底场景。
function getBraceBalancedFallback(fullContent: string, targetLine: number): string {
  const lines = fullContent.split("\n");
  const start = Math.max(0, targetLine - FALLBACK_LINES_BEFORE);
  let end = Math.min(lines.length, targetLine + FALLBACK_LINES_AFTER);
  const hardEnd = Math.min(lines.length, targetLine + FALLBACK_MAX_EXTEND);

  // 先统计初始窗口的花括号差。
  let open = 0;
  let close = 0;
  for (let i = start; i < end; i++) {
    open += countChar(lines[i], 0x7b /* { */);
    close += countChar(lines[i], 0x7d /* } */);
  }
  // 一行可能同时含 `{` 和 `}`,要分别统计而不是各 +1。
  while (open > close && end < hardEnd) {
    open += countChar(lines[end], 0x7b);
    close += countChar(lines[end], 0x7d);
    end++;
  }

  return `[⚠️ 智能文本滑动窗口(第 ${start + 1} 至 ${end} 行)]\n` + lines.slice(start, end).join("\n");
}

function countChar(s: string, code: number): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === code) n++;
  return n;
}
