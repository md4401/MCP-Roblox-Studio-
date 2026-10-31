import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export function text(value: string): CallToolResult {
  return { content: [{ type: "text", text: value }] };
}

/** Acima disso, o JSON vai compacto: indentação custa muitos tokens em árvores e listas grandes. */
const PRETTY_LIMIT = 4000;

export function json(value: unknown): CallToolResult {
  if (typeof value === "string") return text(value);
  const pretty = JSON.stringify(value, null, 2) ?? "null";
  return text(pretty.length <= PRETTY_LIMIT ? pretty : JSON.stringify(value));
}

export function errorResult(err: unknown): CallToolResult {
  const message = err instanceof Error ? err.message : String(err);
  return { content: [{ type: "text", text: `Erro: ${message}` }], isError: true };
}

/** Envolve um handler para que exceções virem resultados de erro legíveis pela IA. */
export function safe<A>(fn: (args: A) => Promise<CallToolResult>): (args: A) => Promise<CallToolResult> {
  return async (args: A) => {
    try {
      return await fn(args);
    } catch (err) {
      return errorResult(err);
    }
  };
}
