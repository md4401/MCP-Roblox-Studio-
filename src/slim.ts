import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

type Handler = (request: unknown, extra: unknown) => Promise<{ tools: Record<string, unknown>[] }>;

/**
 * Remove das definições das ferramentas o que o modelo não usa e que se repete em todas, a cada
 * requisição: "$schema" do JSON Schema, "execution.taskSupport" padrão e "title" (o nome já identifica).
 *
 * O SDK não expõe um gancho para isso, então o handler de tools/list é envolvido. Se a estrutura interna
 * mudar numa versão futura, nada é alterado (o teste de orçamento de tokens acusa a regressão).
 */
export function slimToolList(server: McpServer): boolean {
  const lowLevel = server.server as unknown as {
    _requestHandlers?: Map<string, Handler>;
    setRequestHandler: (schema: typeof ListToolsRequestSchema, handler: Handler) => void;
  };
  const original = lowLevel._requestHandlers?.get("tools/list");
  if (!original) return false;
  lowLevel.setRequestHandler(ListToolsRequestSchema, async (request, extra) => {
    const result = await original(request, extra);
    return { ...result, tools: result.tools.map(slimTool) };
  });
  return true;
}

function slimTool(tool: Record<string, unknown>): Record<string, unknown> {
  const { title: _title, execution, ...rest } = tool as Record<string, unknown> & {
    execution?: { taskSupport?: string };
  };
  const out: Record<string, unknown> = { ...rest };
  if (execution && execution.taskSupport !== "forbidden") out.execution = execution;
  for (const key of ["inputSchema", "outputSchema"]) {
    const schema = out[key] as Record<string, unknown> | undefined;
    if (schema && "$schema" in schema) {
      const { $schema: _s, ...clean } = schema;
      out[key] = clean;
    }
  }
  return out;
}
