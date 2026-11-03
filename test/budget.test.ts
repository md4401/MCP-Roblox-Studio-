import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { StudioBridge } from "../src/bridge/server.js";
import { ProjectStore } from "../src/project/store.js";
import { WORKFLOW } from "../src/prompts.js";
import { createMcpServer } from "../src/server.js";
import { HELP_TOPICS } from "../src/tools/help.js";

/**
 * Limites de sanidade das definições e instruções do servidor. Desde a v0.13.0 o custo em tokens NÃO é mais uma
 * preocupação do projeto (decisão do dono: qualidade das descrições e das instruções vem primeiro), então estes
 * limites são folgados de propósito: servem só para pegar acidentes (uma descrição de milhares de linhas colada por
 * engano, um esquema gigante) e não para espremer texto. Antes (até a v0.12.0) o orçamento era de ≈ 6.000 tokens de
 * definições, 260 por ferramenta e 450 de instruções.
 */
const estimate = (text: string) => Math.round(text.length / 3.5);

const BUDGET = {
  definitions: 40000,
  perTool: 4000,
  instructions: 4000,
  kitSummary: 4000,
};

describe("orçamento de tokens", () => {
  let root: string;
  let client: Client;
  let tools: Record<string, unknown>[];

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "ragb-budget-"));
    const server = createMcpServer(new StudioBridge({ port: 0 }), new ProjectStore(root));
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    client = new Client({ name: "budget", version: "0" });
    await client.connect(a);
    tools = (await client.listTools()).tools as Record<string, unknown>[];
  });

  afterAll(async () => {
    await client.close();
    await rm(root, { recursive: true, force: true });
  });

  it("definições das ferramentas cabem no orçamento", () => {
    const total = tools.reduce((sum, t) => sum + estimate(JSON.stringify(t)), 0);
    expect(total, `definições ≈ ${total} tokens`).toBeLessThanOrEqual(BUDGET.definitions);
    for (const tool of tools) {
      const size = estimate(JSON.stringify(tool));
      expect(size, `${String(tool.name)} ≈ ${size} tokens`).toBeLessThanOrEqual(BUDGET.perTool);
    }
  });

  it("campos repetidos que o modelo não usa são removidos da lista", () => {
    for (const tool of tools) {
      expect(tool).not.toHaveProperty("title");
      expect(tool).not.toHaveProperty("execution");
      expect(tool.inputSchema as Record<string, unknown>).not.toHaveProperty("$schema");
      expect((tool.inputSchema as Record<string, unknown>).type).toBe("object");
    }
  });

  it("instruções do servidor cabem no orçamento", () => {
    expect(estimate(WORKFLOW), `instruções ≈ ${estimate(WORKFLOW)} tokens`).toBeLessThanOrEqual(BUDGET.instructions);
  });

  it("kit_list sem nome é um resumo curto", async () => {
    const result = await client.callTool({ name: "kit_list", arguments: {} });
    const size = estimate((result.content as { text: string }[])[0].text);
    expect(size, `kit_list ≈ ${size} tokens`).toBeLessThanOrEqual(BUDGET.kitSummary);
  });

  it("toda referência citada nas descrições existe em studio_help", () => {
    const all = JSON.stringify(tools);
    for (const [, topic] of all.matchAll(/studio_help ([a-z]+)/g)) {
      expect(Object.keys(HELP_TOPICS), `tópico "${topic}"`).toContain(topic);
    }
  });
});
