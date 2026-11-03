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
 * Orçamento de tokens do custo fixo: definições das ferramentas + instruções vão em TODA requisição da
 * conversa principal e de cada subagente. Se um destes testes falhar, enxugue a descrição nova ou mova o
 * detalhe para studio_help em vez de subir o limite.
 */
const estimate = (text: string) => Math.round(text.length / 3.5);

// definitions: 4.500 até a v0.6.0; 5.200 a partir da v0.7.0 (7 ferramentas novas: ver, terreno, luz, prefabs,
// assets, histórico, templates); 5.300 a partir da v0.10.0 (studio_run_playtest ganha screenshots/explore e
// studio_view ganha o modo screen: +47 tokens; o detalhe fica em studio_help); 5.400 a partir da v0.11.0
// (studio_play, a sessão de jogo ao vivo: +113 tokens; os passos são texto livre documentado em
// studio_help play, então o esquema fica mínimo); 6.000 a partir da v0.12.0 (réplica de imagem de referência:
// studio_reference, studio_structure, studio_ui, heightmap no terreno e from/fov no studio_view: +609 tokens; os
// formatos e o protocolo ficam em studio_help estruturas/ui/replicar). perTool 260 (era 200) porque studio_terrain (ganhou
// heightmap) e studio_view (ganhou from/fov) concentram vários modos numa só ferramenta. Ao subir, justifique aqui.
const BUDGET = {
  definitions: 6000,
  perTool: 260,
  instructions: 450,
  kitSummary: 900,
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
