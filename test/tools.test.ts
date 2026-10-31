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
      "studio_edit_script",
      "studio_run_playtest",
      "studio_search_scripts",
      "studio_install_kit",
      "kit_list",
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

  it("studio_status avisa quando o plugin está em outra versão", async () => {
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, { status: () => ({}) });
    await plugin.hello({ placeName: "X", protocolVersion: 2, pluginVersion: "0.2.0" });
    plugin.start();
    const status = JSON.parse(textOf(await client.callTool({ name: "studio_status", arguments: {} })));
    expect(status.warning).toMatch(/versão 0\.2\.0/);
  });

  it("studio_edit_script e studio_search_scripts repassam parâmetros com padrões", async () => {
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      edit_script: (p) => ({ received: p }),
      search_scripts: (p) => ({ received: p }),
    });
    await plugin.hello();
    plugin.start();

    const edit = JSON.parse(
      textOf(
        await client.callTool({
          name: "studio_edit_script",
          arguments: { path: "ServerScriptService/Main", edits: [{ old: "local a = 1", new: "local a = 2" }] },
        }),
      ),
    );
    expect(edit.received).toEqual({
      path: "ServerScriptService/Main",
      edits: [{ old: "local a = 1", new: "local a = 2", replaceAll: false }],
    });

    const empty = await client.callTool({
      name: "studio_edit_script",
      arguments: { path: "ServerScriptService/Main", edits: [{ old: "", new: "x" }] },
    });
    expect(empty.isError).toBe(true);

    const search = JSON.parse(
      textOf(await client.callTool({ name: "studio_search_scripts", arguments: { pattern: "OnServerEvent" } })),
    );
    expect(search.received).toEqual({
      pattern: "OnServerEvent",
      root: "game",
      plain: true,
      caseSensitive: false,
      maxResults: 100,
    });
  });

  it("studio_run_playtest envia o harness, embrulha as verificações e ajusta o timeout", async () => {
    let received: Record<string, unknown> = {};
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      run_playtest: (p) => {
        received = p;
        return { ok: true, errorCount: 0, failedChecks: 0, checks: [{ source: "server", name: "a", passed: true }] };
      },
    });
    await plugin.hello();
    plugin.start();

    const out = await client.callTool({
      name: "studio_run_playtest",
      arguments: { durationSeconds: 5, serverChecks: 'ctx.check("a", true)' },
    });
    expect(out.isError).toBeFalsy();
    expect(JSON.parse(textOf(out))).toMatchObject({ ok: true, failedChecks: 0 });
    const harness = received.harness as { server: string; client: string };
    expect(harness.server).toContain("EndTest");
    expect(harness.client).toContain("FireServer");
    expect(received.serverChecks).toBe('return function(ctx)\nctx.check("a", true)\nend\n');
    expect(received).not.toHaveProperty("clientChecks");
    expect(received.durationSeconds).toBe(5);
    expect(received.timeoutSeconds).toBe(80);

    const tooLong = await client.callTool({ name: "studio_run_playtest", arguments: { durationSeconds: 999 } });
    expect(tooLong.isError).toBe(true);
  });

  it("studio_run_playtest propaga falhas do Studio", async () => {
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      run_playtest: () => {
        throw new Error("o playtest não terminou em 85s. Pare o teste no Studio (botão Stop) antes de continuar.");
      },
    });
    await plugin.hello();
    plugin.start();
    const out = await client.callTool({ name: "studio_run_playtest", arguments: {} });
    expect(out.isError).toBe(true);
    expect(textOf(out)).toMatch(/botão Stop/);
  });

  it("kit_list descreve os kits com opções e contrato", async () => {
    const out = textOf(await client.callTool({ name: "kit_list", arguments: {} }));
    expect(out).toContain("## moedas");
    expect(out).toContain("Requer: dados");
    expect(out).toContain("`CURRENCY_NAME`");
    expect(out).toContain("Contrato:");
  });

  it("studio_install_kit instala dependências que faltam, aplica opções e documenta o contrato", async () => {
    const present = new Set<string>(["ServerScriptService/Dados"]);
    const builds: { parent: string; nodes: { name: string; children?: { name: string; source?: string }[] }[] }[] = [];
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      get_tree: (p) => {
        if (!present.has(p.path as string)) throw new Error(`Instância não encontrada: '${String(p.path)}'`);
        return { name: "ok" };
      },
      build: (p) => {
        builds.push(p as never);
        const roots = (p.nodes as { name: string }[]).map((n) => `${String(p.parent)}/${n.name}`);
        roots.forEach((r) => present.add(r));
        return { createdCount: 3, roots };
      },
    });
    await plugin.hello();
    plugin.start();
    await client.callTool({ name: "project_init", arguments: { name: "Loja", genre: "simulador", pitch: "x" } });

    const result = JSON.parse(
      textOf(
        await client.callTool({
          name: "studio_install_kit",
          arguments: { name: "loja", options: { COOLDOWN_SECONDS: 1 } },
        }),
      ),
    );
    // dados já estava no lugar; moedas foi instalado antes da loja.
    expect(result.alreadyPresent).toEqual(["dados"]);
    expect(result.installed.map((i: { kit: string }) => i.kit)).toEqual(["moedas", "loja"]);
    expect(builds.map((b) => `${b.parent}/${b.nodes[0].name}`)).toEqual([
      "ServerScriptService/Moedas",
      "ReplicatedStorage/Loja",
      "ServerScriptService/Loja",
    ]);
    expect(builds.every((b) => (b as unknown as { replaceExisting: boolean }).replaceExisting)).toBe(true);
    const lojaConfig = builds[2].nodes[0].children!.find((c) => c.name === "Config")!;
    expect(lojaConfig.source).toContain("Config.COOLDOWN_SECONDS = 1 --@option");

    const systems = textOf(await client.callTool({ name: "project_read_doc", arguments: { section: "systems" } }));
    expect(systems).toContain("### Kit: Moedas e placar (moedas)");
    expect(systems).toContain("### Kit: Loja (loja)");

    // Reinstalar não duplica o contrato no documento.
    await client.callTool({ name: "studio_install_kit", arguments: { name: "loja" } });
    const again = textOf(await client.callTool({ name: "project_read_doc", arguments: { section: "systems" } }));
    expect(again.split("### Kit: Loja (loja)").length).toBe(2);
  });

  it("studio_install_kit valida antes de mexer no Studio", async () => {
    const builds: unknown[] = [];
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      get_tree: (p) => {
        throw new Error(`Instância não encontrada: '${String(p.path)}'`);
      },
      build: (p) => builds.push(p),
    });
    await plugin.hello();
    plugin.start();

    const unknown = await client.callTool({ name: "studio_install_kit", arguments: { name: "nao-existe" } });
    expect(unknown.isError).toBe(true);
    expect(textOf(unknown)).toMatch(/Disponíveis: .*dados/);

    const badOption = await client.callTool({
      name: "studio_install_kit",
      arguments: { name: "moedas", options: { START_AMOUNT: "muitas" } },
    });
    expect(badOption.isError).toBe(true);

    const noDeps = await client.callTool({
      name: "studio_install_kit",
      arguments: { name: "moedas", withDependencies: false },
    });
    expect(noDeps.isError).toBe(true);
    expect(textOf(noDeps)).toMatch(/requer dados/);
    expect(builds).toHaveLength(0);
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
