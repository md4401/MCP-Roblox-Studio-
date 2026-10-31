import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StudioBridge } from "../src/bridge/server.js";
import { ProjectStore } from "../src/project/store.js";
import { createMcpServer } from "../src/server.js";
import { FakePlugin } from "./fakePlugin.js";

type TextContent = { type: "text"; text: string };

function textOf(result: Awaited<ReturnType<Client["callTool"]>>): string {
  return (result.content as TextContent[]).map((c) => c.text).join("\n");
}

describe("servidor MCP", () => {
  let root: string;
  let bridge: StudioBridge;
  let client: Client;
  let plugin: FakePlugin | null = null;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "ragb-tools-"));
    bridge = new StudioBridge({ port: 0, pollTimeoutMs: 300, defaultCallTimeoutMs: 2000 });
    await bridge.start();
    const server = createMcpServer(bridge, new ProjectStore(root));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    client = new Client({ name: "teste", version: "0.0.0" });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await plugin?.stop();
    plugin = null;
    await client.close();
    await bridge.stop();
    await rm(root, { recursive: true, force: true });
  });

  it("lista as ferramentas e prompts esperados", async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const expected of [
      "studio_status",
      "studio_get_tree",
      "studio_build",
      "studio_set_script_source",
      "studio_run_luau",
      "studio_start_simulation",
      "project_init",
      "project_get_context",
      "task_create",
      "task_list",
    ]) {
      expect(names).toContain(expected);
    }
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toEqual(expect.arrayContaining(["novo_jogo", "continuar_jogo"]));
    const prompt = await client.getPrompt({ name: "novo_jogo", arguments: { descricao: "Um obby de lava" } });
    expect(JSON.stringify(prompt.messages)).toContain("Um obby de lava");
  });

  it("explica quando o Studio não está conectado", async () => {
    const status = await client.callTool({ name: "studio_status", arguments: {} });
    expect(textOf(status)).toContain('"connected": false');
    const tree = await client.callTool({ name: "studio_get_tree", arguments: { path: "Workspace" } });
    expect(tree.isError).toBe(true);
    expect(textOf(tree)).toMatch(/não está conectado/);
  });

  it("encaminha ferramentas do Studio ao plugin com os parâmetros validados", async () => {
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      get_tree: (p) => ({ name: "Workspace", class: "Workspace", params: p }),
      get_script_source: (p) => ({ path: p.path, className: "Script", source: "print('oi')" }),
      build: (p) => ({ createdCount: (p.nodes as unknown[]).length }),
    });
    await plugin.hello();
    plugin.start();

    const tree = await client.callTool({ name: "studio_get_tree", arguments: { path: "Workspace" } });
    expect(tree.isError).toBeFalsy();
    const parsed = JSON.parse(textOf(tree));
    // Valores padrão aplicados pelo schema
    expect(parsed.params).toEqual({ path: "Workspace", depth: 2, maxNodes: 300 });

    const src = await client.callTool({
      name: "studio_get_script_source",
      arguments: { path: "ServerScriptService/Main" },
    });
    expect(textOf(src)).toBe("-- ServerScriptService/Main (Script)\nprint('oi')");

    const build = await client.callTool({
      name: "studio_build",
      arguments: {
        parent: "Workspace",
        nodes: [{ className: "Model", name: "Casa", children: [{ className: "Part", name: "Chao" }] }],
      },
    });
    expect(JSON.parse(textOf(build))).toEqual({ createdCount: 1 });
  });

  it("studio_status avisa quando o plugin usa outro protocolo", async () => {
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, { status: () => ({ placeName: "Velho" }) });
    await plugin.hello({ placeName: "Velho", protocolVersion: 1 });
    plugin.start();
    const status = JSON.parse(textOf(await client.callTool({ name: "studio_status", arguments: {} })));
    expect(status.connected).toBe(true);
    expect(status.warning).toMatch(/protocolo 1/);
  });

  it("devolve JSON compacto quando a resposta é grande", async () => {
    const big = Array.from({ length: 300 }, (_, i) => ({ path: `Workspace/Parte${i}`, class: "Part" }));
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, { find: () => ({ matches: big }) });
    await plugin.hello();
    plugin.start();
    const out = textOf(await client.callTool({ name: "studio_find", arguments: { className: "Part" } }));
    expect(out).not.toContain("\n");
    expect(JSON.parse(out).matches).toHaveLength(300);
  });

  it("fluxo de projeto: init, docs, decisões, tarefas e contexto", async () => {
    const init = await client.callTool({
      name: "project_init",
      arguments: { name: "Anime RPG", genre: "RPG", pitch: "RPG de anime com chefes e missões" },
    });
    expect(init.isError).toBeFalsy();

    await client.callTool({
      name: "project_update_doc",
      arguments: { section: "systems", content: "Combate com cooldowns no servidor." },
    });
    await client.callTool({
      name: "project_log_decision",
      arguments: { title: "Dados no DataStore", rationale: "progresso persistente" },
    });
    const task = await client.callTool({
      name: "task_create",
      arguments: { title: "Sistema de combate", role: "programmer" },
    });
    expect(JSON.parse(textOf(task)).id).toBe("T-001");

    await client.callTool({ name: "task_update", arguments: { id: "T-001", status: "in_progress", note: "começando" } });

    const list = await client.callTool({ name: "task_list", arguments: { status: "in_progress" } });
    expect(textOf(list)).toContain("[in_progress] T-001 (programmer) Sistema de combate");

    const ctx = textOf(await client.callTool({ name: "project_get_context", arguments: {} }));
    expect(ctx).toContain("Anime RPG");
    expect(ctx).toContain("Combate com cooldowns no servidor.");
    expect(ctx).toContain("Dados no DataStore");

    const bad = await client.callTool({ name: "task_update", arguments: { id: "T-404", status: "done" } });
    expect(bad.isError).toBe(true);
  });
});
