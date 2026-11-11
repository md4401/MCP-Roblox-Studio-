import { PROTOCOL_VERSION } from "../src/bridge/protocol.js";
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
    expect(textOf(status)).toContain('"connected":false');
    const tree = await client.callTool({ name: "studio_get_tree", arguments: { path: "Workspace" } });
    expect(tree.isError).toBe(true);
    expect(textOf(tree)).toMatch(/não está conectado/);
  });

  it("encaminha ferramentas do Studio ao plugin com os parâmetros validados", async () => {
    const received: Record<string, unknown> = {};
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      get_tree: (p) => {
        received.get_tree = p;
        return {
          name: "Workspace",
          class: "Workspace",
          childCount: 2,
          children: [{ name: "Mapa", class: "Folder", childCount: 5 }],
        };
      },
      get_script_source: (p) => ({ path: p.path, className: "Script", source: "print('oi')" }),
      build: (p) => {
        received.build = p;
        return { createdCount: 2, roots: ["Workspace/Casa"], created: ["Workspace/Casa", "Workspace/Casa/Chao"] };
      },
    });
    await plugin.hello();
    plugin.start();

    const tree = await client.callTool({ name: "studio_get_tree", arguments: { path: "Workspace" } });
    expect(tree.isError).toBeFalsy();
    // Valores padrão aplicados pelo schema
    expect(received.get_tree).toEqual({ path: "Workspace", depth: 2, maxNodes: 300 });
    // Árvore em texto indentado; filhos não listados aparecem como [+N].
    expect(textOf(tree)).toMatch(/^Workspace \(Workspace\) \[\+1\]\n  Mapa \(Folder\) \[\+5\]/);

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
    // Resultado enxuto por padrão (sem a lista de criadas); verbose não é repassado ao plugin.
    expect(textOf(build)).toBe("Criadas 2 instâncias. Raízes: Workspace/Casa");
    expect(received.build).not.toHaveProperty("verbose");
    const verbose = await client.callTool({
      name: "studio_build",
      arguments: { parent: "Workspace", nodes: [{ className: "Model" }], verbose: true },
    });
    expect(textOf(verbose)).toContain("Workspace/Casa/Chao");
  });

  it("studio_status avisa quando o plugin usa outro protocolo", async () => {
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, { status: () => ({ placeName: "Velho" }) });
    await plugin.hello({ placeName: "Velho", protocolVersion: 1 });
    plugin.start();
    const status = JSON.parse(textOf(await client.callTool({ name: "studio_status", arguments: {} })));
    expect(status.connected).toBe(true);
    expect(status.warning).toMatch(/protocolo 1/);
  });

  it("studio_find devolve uma linha por instância, sem chaves JSON repetidas", async () => {
    const big = Array.from({ length: 300 }, (_, i) => ({ path: `Workspace/Parte${i}`, class: "Part" }));
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, { find: () => ({ matches: big }) });
    await plugin.hello();
    plugin.start();
    const out = textOf(await client.callTool({ name: "studio_find", arguments: { className: "Part" } }));
    const lines = out.split("\n");
    expect(lines[0]).toBe("Encontradas: 300");
    expect(lines[1]).toBe("Workspace/Parte0 (Part)");
    expect(out).not.toContain('"path"');
  });

  it("studio_get_script_source lê um intervalo de linhas numerado", async () => {
    const source = Array.from({ length: 12 }, (_, i) => `linha ${i + 1}`).join("\n");
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      get_script_source: (p) => ({ path: p.path, className: "ModuleScript", source }),
    });
    await plugin.hello();
    plugin.start();
    const out = textOf(
      await client.callTool({
        name: "studio_get_script_source",
        arguments: { path: "ReplicatedStorage/M", startLine: 9, endLine: 11 },
      }),
    );
    expect(out).toBe("-- ReplicatedStorage/M (ModuleScript) linhas 9-11 de 12\n 9\tlinha 9\n10\tlinha 10\n11\tlinha 11");
  });

  it("studio_get_output agrupa mensagens e erros repetidos", async () => {
    const spam = Array.from({ length: 50 }, (_, i) => ({ id: i + 1, type: "warning", message: "loop lento" }));
    const err = { message: "attempt to index nil", path: "ServerScriptService/Main", line: 7, stack: "Stack Begin\nScript 'x', Line 7\nStack End" };
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      get_output: () => ({ entries: [{ id: 0, type: "output", message: "oi" }, ...spam], errors: [err, err, err], lastId: 50 }),
    });
    await plugin.hello();
    plugin.start();
    const out = textOf(await client.callTool({ name: "studio_get_output", arguments: {} }));
    expect(out).toContain("lastId=50");
    expect(out).toContain("- ServerScriptService/Main:7 — attempt to index nil ×3");
    expect(out).toContain("[warning] loop lento ×50");
    expect(out.match(/loop lento/g)).toHaveLength(1);
    expect(out).not.toContain("Stack Begin");
  });

  it("studio_batch envia as operações e resume uma linha por operação", async () => {
    let received: Record<string, unknown> = {};
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      batch: (p) => {
        received = p;
        return {
          results: [
            { op: "create", ok: true, result: { path: "Workspace/A", class: "Part" } },
            { op: "edit", ok: false, error: "edição 1: trecho não encontrado" },
          ],
          reverted: true,
        };
      },
    });
    await plugin.hello();
    plugin.start();
    const out = textOf(
      await client.callTool({
        name: "studio_batch",
        arguments: {
          ops: [
            { op: "create", className: "Part", parent: "Workspace", name: "A" },
            { op: "edit", path: "ServerScriptService/Main", edits: [{ old: "x", new: "y" }] },
          ],
        },
      }),
    );
    expect(received.atomic).toBe(true);
    expect((received.ops as { op: string; className?: string }[])[0]).toEqual({
      op: "create",
      className: "Part",
      parent: "Workspace",
      name: "A",
    });
    expect(out).toContain("Nada foi aplicado (atomic)");
    expect(out).toContain("1. create: criado Workspace/A");
    expect(out).toContain("2. edit: ERRO edição 1: trecho não encontrado");

    const invalid = await client.callTool({ name: "studio_batch", arguments: { ops: [{ op: "explodir" }] } });
    expect(invalid.isError).toBe(true);
  });

  it("studio_status avisa quando o plugin está em outra versão", async () => {
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, { status: () => ({}) });
    await plugin.hello({ placeName: "X", protocolVersion: PROTOCOL_VERSION, pluginVersion: "0.2.0" });
    plugin.start();
    const status = JSON.parse(textOf(await client.callTool({ name: "studio_status", arguments: {} })));
    expect(status.warning).toMatch(/versão 0\.2\.0/);
  });

  it("studio_edit_script e studio_search_scripts repassam parâmetros com padrões", async () => {
    let searchParams: Record<string, unknown> = {};
    let editParams: Record<string, unknown> = {};
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      edit_script: (p) => {
        editParams = p;
        return { path: p.path, className: "Script", lines: 3, replacements: 1 };
      },
      search_scripts: (p) => {
        searchParams = p;
        return { count: 1, scriptsScanned: 4, matches: [{ path: "ServerScriptService/Main", line: 3, text: "  remote.OnServerEvent:Connect(f)" }] };
      },
    });
    await plugin.hello();
    plugin.start();

    const edit = textOf(
      await client.callTool({
        name: "studio_edit_script",
        arguments: { path: "ServerScriptService/Main", edits: [{ old: "local a = 1", new: "local a = 2" }] },
      }),
    );
    expect(editParams).toEqual({
      path: "ServerScriptService/Main",
      edits: [{ old: "local a = 1", new: "local a = 2", replaceAll: false }],
    });
    expect(edit).toBe("ServerScriptService/Main (Script, 3 linhas, 1 troca(s)) — sintaxe ok");

    const empty = await client.callTool({
      name: "studio_edit_script",
      arguments: { path: "ServerScriptService/Main", edits: [{ old: "", new: "x" }] },
    });
    expect(empty.isError).toBe(true);

    const search = textOf(await client.callTool({ name: "studio_search_scripts", arguments: { pattern: "OnServerEvent" } }));
    expect(search).toBe("1 ocorrência(s) em 4 scripts\nServerScriptService/Main:3: remote.OnServerEvent:Connect(f)");
    expect(searchParams).toEqual({
      pattern: "OnServerEvent",
      root: "game",
      plain: true,
      maxResults: 100,
    });
  });

  it("studio_run_playtest envia o harness, embrulha as verificações e ajusta o timeout", async () => {
    let received: Record<string, unknown> = {};
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      run_playtest: (p) => {
        received = p;
        return {
          ok: false,
          durationSeconds: 5,
          players: 1,
          checks: [
            { source: "server", name: "a", passed: true },
            { source: "client", name: "HUD existe", passed: false, detail: "nil" },
          ],
          errors: [{ source: "client", message: "erro no HUD", path: "StarterGui/HUD/Main", line: 4 }],
          output: [
            { source: "server", type: "output", message: "carregou" },
            { source: "client", type: "warning", message: "lento" },
          ],
        };
      },
    });
    await plugin.hello();
    plugin.start();

    const out = await client.callTool({
      name: "studio_run_playtest",
      arguments: { durationSeconds: 5, serverChecks: 'ctx.check("a", true)' },
    });
    expect(out.isError).toBeFalsy();
    const report = textOf(out);
    expect(report.split("\n")[0]).toBe("Playtest: FALHOU · 1 erro(s) · 1/2 verificação(ões) falharam · 5s · 1 jogador(es)");
    expect(report).toContain("✓ [server] a");
    expect(report).toContain("✗ [client] HUD existe — nil");
    expect(report).toContain("- [client] StarterGui/HUD/Main:4 — erro no HUD");
    // Por padrão só avisos/erros do Output; prints comuns são resumidos.
    expect(report).toContain("[client][warning] lento");
    expect(report).not.toContain("carregou");
    expect(report).toContain("1 mensagens comuns omitidas");
    expect(received).not.toHaveProperty("includeOutput");
    const harness = received.harness as { server: string; client: string };
    expect(harness.server).toContain("EndTest");
    expect(harness.client).toContain("FireServer");
    expect(received.serverChecks).toBe('return function(ctx)\nctx.check("a", true)\nend\n');
    expect(received).not.toHaveProperty("clientChecks");
    expect(received.durationSeconds).toBe(5);
    expect(received.timeoutSeconds).toBe(80);
    expect(received.players).toBe(1);

    await client.callTool({ name: "studio_run_playtest", arguments: { durationSeconds: 5, players: 3 } });
    expect(received.players).toBe(3);
    expect(received.timeoutSeconds).toBe(125);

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
    // Sem nome: uma linha por kit, sem opções nem contrato.
    const summary = textOf(await client.callTool({ name: "kit_list", arguments: {} }));
    expect(summary).toContain("- moedas: moeda salva, placar e multiplicadores (AddBoosted) [requer dados]");
    expect(summary).toContain("- roubo: ");
    expect(summary).not.toContain("Contrato:");
    expect(summary).not.toContain("CURRENCY_NAME");
    // Com nome: detalhe completo daquele kit.
    const out = textOf(await client.callTool({ name: "kit_list", arguments: { name: "moedas" } }));
    expect(out).toContain("## moedas");
    expect(out).toContain("Requer: dados");
    expect(out).toContain("`CURRENCY_NAME`");
    expect(out).toContain("Contrato:");
    const missing = await client.callTool({ name: "kit_list", arguments: { name: "nada" } });
    expect(missing.isError).toBe(true);
  });

  it("studio_install_kit instala dependências que faltam, aplica opções e documenta o contrato", async () => {
    const present = new Set<string>(["ServerScriptService/Dados"]);
    const builds: { parent: string; nodes: { name: string; children?: { name: string; source?: string }[] }[] }[] = [];
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      get_tree: (p) => {
        if (!present.has(p.path as string)) throw new Error(`Instância não encontrada: '${String(p.path)}'`);
        return { name: "ok" };
      },
      // Os scripts existem quando a pasta do kit existe (instalação completa).
      get_sources: (p) => (p.paths as string[]).map((path) => ({ path, exists: [...present].some((root) => path.startsWith(`${root}/`)) })),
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

    const result = textOf(
      await client.callTool({
        name: "studio_install_kit",
        arguments: { name: "loja", options: { COOLDOWN_SECONDS: 1 } },
      }),
    );
    // dados já estava no lugar; moedas foi instalado antes da loja.
    expect(result).toContain("Já instalados: dados");
    expect(result.indexOf("Instalado moedas")).toBeLessThan(result.indexOf("Instalado loja"));
    expect(result).toContain("Contratos registrados em project systems.");
    // Só o contrato do kit pedido vem na resposta.
    expect(result).toContain("Contrato de loja:");
    expect(result).not.toContain("Contrato de moedas:");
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
      get_sources: (p) => (p.paths as string[]).map((path) => ({ path, exists: false })),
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
    expect(textOf(task)).toBe("Criada - [todo] T-001 (programmer) Sistema de combate");

    await client.callTool({ name: "task_update", arguments: { id: "T-001", status: "in_progress", note: "começando" } });

    const list = await client.callTool({ name: "task_list", arguments: { status: "in_progress" } });
    expect(textOf(list)).toContain("[in_progress] T-001 (programmer) Sistema de combate");

    const ctx = textOf(await client.callTool({ name: "project_get_context", arguments: {} }));
    expect(ctx).toContain("Anime RPG");
    expect(ctx).toContain("Combate com cooldowns no servidor.");
    expect(ctx).toContain("Dados no DataStore");

    // Contexto filtrado: só as seções e o papel pedidos.
    await client.callTool({ name: "task_create", arguments: { title: "HUD", role: "ui" } });
    const filtered = textOf(
      await client.callTool({ name: "project_get_context", arguments: { sections: ["systems"], role: "ui" } }),
    );
    expect(filtered).toContain("Combate com cooldowns no servidor.");
    expect(filtered).not.toContain("## design");
    expect(filtered).toContain("T-002 (ui) HUD");
    expect(filtered).not.toContain("Sistema de combate");
    expect(filtered.length).toBeLessThan(ctx.length);

    const bad = await client.callTool({ name: "task_update", arguments: { id: "T-404", status: "done" } });
    expect(bad.isError).toBe(true);
  });
});
