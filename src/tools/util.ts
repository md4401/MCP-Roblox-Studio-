import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export function text(value: string): CallToolResult {
  return { content: [{ type: "text", text: value }] };
}

/** JSON sempre compacto: indentação gasta tokens e não ajuda o modelo a ler. */
export function json(value: unknown): CallToolResult {
  if (typeof value === "string") return text(value);
  return text(JSON.stringify(value) ?? "null");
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
