import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { PROTOCOL_VERSION } from "../bridge/protocol.js";
import { describeWindows, findWindow, type StudioLink, type WindowInfo } from "../bridge/link.js";
import { loadHarness, wrapChecks } from "../harness.js";
import { contactSheet, decodeImage, type Raster } from "../imageCompare.js";
import { ShotScheduler, describeShot, planShotTimes, type Shot } from "../playtestShots.js";
import { MAX_SCENARIOS_PER_RUN, listScenarios, loadScenario, saveScenario, scenarioName, type Scenario } from "../scenarios.js";
import { saveScreenshot, takeScreenshot, type CaptureFn } from "../screenshot.js";
import { SERVER_VERSION } from "../version.js";
import {
  formatBuild,
  formatErrors,
  formatLogs,
  formatMatches,
  formatPlace,
  formatPropertyResults,
  formatRun,
  formatSearch,
  formatScriptWrite,
  formatTree,
  numberLines,
  type ScriptWriteResult,
  type BuildResult,
  type LogEntry,
  type PathMatch,
  type PlaceSummary,
  type PropertyResult,
  type RunReport,
  type ScriptError,
  type TreeNode,
} from "./format.js";
import { formatPerf, type PerfData } from "./perf.js";
import { json, safe, text } from "./util.js";
import { captureWindow, ensureScreenshotsAllowed, wrongWindowWarning } from "./view.js";
import { dirOf, type DirRef } from "../paths.js";

// Descrições curtas: o detalhe fica em studio_help (custa tokens só quando usado).
const path = z.string().describe('Caminho "Servico/Pasta/Nome" (studio_help caminhos)');
const props = z.record(z.string(), z.any()).describe("Propriedade -> valor (studio_help valores)");
const scriptType = z.enum(["Script", "LocalScript", "ModuleScript"]);

/** Scripts maiores que isto, lidos inteiros, vêm com a sugestão de ler por intervalo. */
const LONG_SCRIPT_LINES = 300;

export function registerStudioTools(
  server: McpServer,
  bridge: StudioLink,
  capture: CaptureFn = takeScreenshot,
  shotsDir?: DirRef,
  testsDir?: DirRef,
  /** Avisos do projeto sobre a janela em uso (lugar diferente do ligado, pasta errada): ver project/registry.ts. */
  projectNotes?: (window: WindowInfo | undefined) => Promise<string | undefined>,
): void {
  const call = <T = unknown>(type: string, params: Record<string, unknown> = {}, timeoutMs?: number) =>
    bridge.call<T>(type, params, timeoutMs);

  server.registerTool(
    "studio_status",
    {
      title: "Estado do Studio",
      description:
        'Conexão com o Studio, lugar aberto, versões e, com várias janelas do Studio ou sessões do Claude, a lista delas. use: "<nome do lugar ou placeId>" fixa esta sessão numa janela ("auto" desfaz). Use primeiro se algo studio_* falhar.',
      inputSchema: { use: z.string().max(200).optional() },
      annotations: { readOnlyHint: true },
    },
    safe(async ({ use }) => {
      if (use !== undefined) {
        if (use.trim().toLowerCase() === "auto") {
          bridge.target = { ...bridge.target, pin: undefined };
        } else {
          const listed = await bridge.status();
          const found = findWindow(listed.windows, use);
          if (!found) throw new Error(`nenhuma janela do Studio com "${use}"; conectadas: ${describeWindows(listed.windows) || "nenhuma"}`);
          bridge.target = { ...bridge.target, pin: found.windowId };
        }
      }
      const st = await bridge.status();
      const window = st.window;
      const base = {
        bridgePort: st.port,
        bridgeError: st.error,
        bridgeRole: st.role === "hub" ? "esta sessão abriu a ponte" : st.role === "client" ? "esta sessão passa pela ponte de outra sessão" : "sem ponte",
        connected: !!window,
        thisSession: st.label,
        session: window,
        ...(bridge.target.pin ? { pinned: true } : {}),
        ...(st.windows.length > 1
          ? { windows: st.windows.map((w) => ({ place: w.placeName, placeId: w.placeId, playing: w.playing, inUse: w.windowId === window?.windowId })) }
          : {}),
        ...(st.clients.length > 1
          ? {
              claudeSessions: st.clients.map((c) => ({
                label: c.label,
                me: c.clientId === st.clientId,
                lastCommand: c.lastCommand,
                at: c.lastCommandAt,
              })),
            }
          : {}),
      };
      const notes = projectNotes ? await projectNotes(window).catch(() => undefined) : undefined;
      // Um plugin tentou conectar sem o código de pareamento nos últimos minutos: é quase sempre o plugin antigo.
      const refused = st.refusedPlugin && Date.now() - Date.parse(st.refusedPlugin.at) < 10 * 60_000 ? st.refusedPlugin : undefined;
      const pairing = refused
        ? `Um plugin${refused.placeName ? ` (lugar "${refused.placeName}"${refused.pluginVersion ? `, versão ${refused.pluginVersion}` : ""})` : ""} tentou conectar sem o código de pareamento deste computador e foi recusado. ` +
          "Peça ao usuário para rodar npm run install-plugin (na pasta do roblox-ai-game-builder), fechar o Roblox Studio por completo e abrir de novo."
        : undefined;
      if (!window) {
        return json({
          ...base,
          problem: st.windowProblem,
          ...(pairing ? { pairing } : {}),
          ...(notes ? { project: notes } : {}),
          hint:
            st.windows.length > 1
              ? 'Várias janelas do Studio conectadas: escolha com studio_status use: "<nome do lugar>" ou ligue o projeto ao lugar (project_games link).'
              : "Abra o Roblox Studio, instale o plugin (npm run install-plugin) e clique em Conectar na aba Plugins.",
        });
      }
      const studio = await call("status", {}, 10_000).catch((e: Error) => ({ error: e.message }));
      const pluginProtocol = window.protocolVersion;
      const pluginVersion = window.pluginVersion;
      let warning: string | undefined;
      if (pluginProtocol !== PROTOCOL_VERSION) {
        warning = `O plugin usa o protocolo ${pluginProtocol ?? "?"} e o servidor o ${PROTOCOL_VERSION}. Atualize o plugin com npm run install-plugin e reinicie o Studio.`;
      } else if (pluginVersion && pluginVersion !== SERVER_VERSION) {
        warning = `O plugin está na versão ${pluginVersion} e o servidor na ${SERVER_VERSION}; ferramentas novas podem falhar. Atualize o plugin com npm run install-plugin e reinicie o Studio.`;
      }
      if (window.replacedPrevious) {
        const note =
          `Esta conexão (${window.placeName ?? "?"}, desde ${window.connectedAt}) substituiu outra da mesma janela que estava ativa. ` +
          "Se o usuário não reconectou, peça para clicar em Conectar na janela certa.";
        warning = warning ? `${warning} ${note}` : note;
      }
      return json({ ...base, studio, warning, ...(notes ? { project: notes } : {}) });
    }),
  );

  server.registerTool(
    "studio_summarize_place",
    {
      title: "Resumo do lugar",
      description: "Visão geral: instâncias por serviço e scripts por pasta. perf: true acrescenta desempenho e recomendações.",
      inputSchema: { perf: z.boolean().default(false) },
      annotations: { readOnlyHint: true },
    },
    safe(async ({ perf }) => {
      const summary = formatPlace(await call<PlaceSummary>("summarize_place", {}, 60_000));
      if (!perf) return text(summary);
      return text(`${summary}\n${formatPerf(await call<PerfData>("perf", {}, 60_000))}`);
    }),
  );

  server.registerTool(
    "studio_get_tree",
    {
      title: "Árvore de instâncias",
      description: "Hierarquia a partir de um caminho (Nome (Classe) [+filhos ocultos]).",
      inputSchema: {
        path: path.default("game"),
        depth: z.number().int().min(0).max(10).default(2),
        maxNodes: z.number().int().min(1).max(2000).default(300),
        classFilter: z.string().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    safe(async (args) => {
      const result = await call<TreeNode & { matches?: PathMatch[]; truncated?: boolean }>("get_tree", args);
      if (result.matches) return text(formatMatches(result.matches, result.truncated, `${args.classFilter} em ${args.path}`));
      return text(formatTree(result));
    }),
  );

  server.registerTool(
    "studio_find",
    {
      title: "Procurar instâncias",
      description: "Descendentes por classe (IsA), trecho do nome, tag ou atributo.",
      inputSchema: {
        root: path.default("game"),
        className: z.string().optional(),
        nameContains: z.string().optional(),
        tag: z.string().optional(),
        attribute: z.string().optional(),
        limit: z.number().int().min(1).max(1000).default(100),
      },
      annotations: { readOnlyHint: true },
    },
    safe(async (args) => {
      const r = await call<{ matches: PathMatch[]; truncated?: boolean }>("find", args);
      return text(formatMatches(r.matches, r.truncated));
    }),
  );

  server.registerTool(
    "studio_get_properties",
    {
      title: "Ler propriedades",
      description: "Propriedades, atributos e tags de uma instância (sem `properties`: as comuns da classe).",
      inputSchema: { path, properties: z.array(z.string()).optional() },
      annotations: { readOnlyHint: true },
    },
    safe(async (args) => json(await call("get_properties", args))),
  );

  server.registerTool(
    "studio_create_instance",
    {
      title: "Criar instância",
      description: "Cria uma instância com propriedades (Ctrl+Z desfaz). Várias de uma vez: studio_build.",
      inputSchema: { className: z.string(), parent: path, name: z.string().optional(), properties: props.optional() },
    },
    safe(async (args) => {
      const r = await call<{ path: string; class: string; errors?: Record<string, string> }>("create_instance", args);
      const errors = Object.entries(r.errors ?? {}).map(([prop, err]) => `- ${prop}: ${err}`);
      return text([`Criado ${r.path} (${r.class})`, ...(errors.length ? ["Erros:", ...errors] : [])].join("\n"));
    }),
  );

  server.registerTool(
    "studio_set_properties",
    {
      title: "Alterar propriedades",
      description: "Altera propriedades/atributos/tags de uma ou várias instâncias. Retorna só erros (verbose: tudo).",
      inputSchema: { paths: z.array(z.string()).min(1), properties: props, verbose: z.boolean().default(false) },
    },
    safe(async ({ verbose, ...args }) =>
      text(formatPropertyResults(await call<PropertyResult[]>("set_properties", args), verbose)),
    ),
  );

  server.registerTool(
    "studio_delete_instance",
    {
      title: "Apagar instâncias",
      description: "Apaga instâncias (Ctrl+Z desfaz).",
      inputSchema: { paths: z.array(z.string()).min(1) },
      annotations: { destructiveHint: true },
    },
    safe(async (args) => json(await call("delete_instance", args))),
  );

  server.registerTool(
    "studio_move_instance",
    {
      title: "Mover/renomear",
      description: "Muda o Parent e/ou o nome de uma instância.",
      inputSchema: { path, newParent: z.string().optional(), newName: z.string().optional() },
    },
    safe(async (args) => json(await call("move_instance", args))),
  );

  server.registerTool(
    "studio_clone_instance",
    {
      title: "Clonar instância",
      description: "Clona uma instância, opcionalmente N vezes com deslocamento [x,y,z] acumulado.",
      inputSchema: {
        path,
        newParent: z.string().optional(),
        newName: z.string().optional(),
        count: z.number().int().min(1).max(200).default(1),
        offset: z.array(z.number()).length(3).optional(),
      },
    },
    safe(async (args) => json(await call("clone_instance", args))),
  );

  server.registerTool(
    "studio_get_script_source",
    {
      title: "Ler script",
      description:
        "Código de um script. startLine/endLine leem só um trecho, numerado (use as linhas de studio_search_scripts).",
      inputSchema: {
        path,
        startLine: z.number().int().min(1).optional(),
        endLine: z.number().int().min(1).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    safe(async ({ path: scriptPath, startLine, endLine }) => {
      const r = await call<{ path: string; className: string; source: string }>("get_script_source", { path: scriptPath });
      const lines = r.source.split("\n");
      if (startLine !== undefined || endLine !== undefined) {
        const first = Math.min(startLine ?? 1, lines.length);
        const last = Math.min(endLine ?? lines.length, lines.length);
        const slice = lines.slice(first - 1, last).join("\n");
        return text(`-- ${r.path} (${r.className}) linhas ${first}-${last} de ${lines.length}\n${numberLines(slice, first)}`);
      }
      const hint = lines.length > LONG_SCRIPT_LINES ? ` — ${lines.length} linhas; para economizar, leia por intervalo` : "";
      return text(`-- ${r.path} (${r.className})${hint}\n${r.source}`);
    }),
  );

  server.registerTool(
    "studio_set_script_source",
    {
      title: "Escrever script",
      description: "Define o código inteiro de um script; cria se não existir. Para mudanças pontuais: studio_edit_script.",
      inputSchema: { path, source: z.string(), scriptType: scriptType.default("Script").describe("Só ao criar") },
    },
    safe(async (args) => text(formatScriptWrite(await call<ScriptWriteResult>("set_script_source", args)))),
  );

  server.registerTool(
    "studio_edit_script",
    {
      title: "Editar trechos de script",
      description:
        "Troca trechos exatos (old precisa ser único, salvo replaceAll), em ordem, num só Ctrl+Z. Copie o trecho com os mesmos espaços.",
      inputSchema: {
        path,
        edits: z
          .array(z.object({ old: z.string().min(1), new: z.string(), replaceAll: z.boolean().default(false) }))
          .min(1),
      },
    },
    safe(async (args) => text(formatScriptWrite(await call<ScriptWriteResult>("edit_script", args)))),
  );

  server.registerTool(
    "studio_search_scripts",
    {
      title: "Buscar nos scripts",
      description: "Busca texto em todos os scripts: caminho:linha: trecho.",
      inputSchema: {
        pattern: z.string().min(1),
        root: path.default("game"),
        plain: z.boolean().default(true).describe("false = padrão Lua"),
        maxResults: z.number().int().min(1).max(1000).default(100),
      },
      annotations: { readOnlyHint: true },
    },
    safe(async (args) =>
      text(
        formatSearch(
          await call<{ count: number; scriptsScanned?: number; truncated?: boolean; matches: { path: string; line: number; text: string }[] }>(
            "search_scripts",
            args,
            60_000,
          ),
        ),
      ),
    ),
  );

  server.registerTool(
    "studio_build",
    {
      title: "Construir hierarquia",
      description: "Cria uma hierarquia inteira (peças, modelos, GUIs, scripts) num só Ctrl+Z (formato: studio_help build).",
      inputSchema: {
        parent: path,
        nodes: z.array(z.record(z.string(), z.any())).min(1),
        replaceExisting: z.boolean().default(false).describe("Apaga antes, no pai, os filhos com o mesmo nome dos nós do topo"),
        uniqueNames: z
          .boolean()
          .default(false)
          .describe('Se já existir um irmão com o mesmo nome, o novo vira "Nome_2" (veja o caminho real em Raízes)'),
        verbose: z.boolean().default(false).describe("Lista todas as instâncias criadas"),
      },
    },
    safe(async ({ verbose, ...args }) => text(formatBuild(await call<BuildResult>("build", args, 120_000), verbose))),
  );

  server.registerTool(
    "studio_batch",
    {
      title: "Várias operações",
      description:
        "Executa create/set/delete/move/clone/script/edit/build numa chamada e num só Ctrl+Z (studio_help batch). Prefira a várias chamadas pequenas.",
      inputSchema: {
        ops: z
          .array(
            z
              .object({ op: z.enum(["create", "set", "delete", "move", "clone", "script", "edit", "build"]) })
              .passthrough(),
          )
          .min(1)
          .max(200),
        atomic: z.boolean().default(true).describe("Se uma falhar, nada é aplicado"),
      },
    },
    safe(async (args) => {
      const r = await call<{ results: { op: string; ok: boolean; result?: unknown; error?: string }[]; reverted?: boolean }>(
        "batch",
        args,
        120_000,
      );
      const lines = r.results.map((x, i) => `${i + 1}. ${x.op}: ${x.ok ? summarizeOp(x.op, x.result) : `ERRO ${x.error}`}`);
      if (r.reverted) lines.unshift("Nada foi aplicado (atomic): corrija a operação com erro e repita.");
      return text(lines.join("\n"));
    }),
  );

  server.registerTool(
    "studio_run_luau",
    {
      title: "Executar Luau",
      description: "Executa Luau no Studio (modo edição); devolve prints e retornos. Ctrl+Z desfaz.",
      inputSchema: { code: z.string(), timeoutSeconds: z.number().int().min(1).max(300).default(30) },
    },
    safe(async (args) => json(await call("run_luau", { code: args.code }, args.timeoutSeconds * 1000 + 5_000))),
  );

  server.registerTool(
    "studio_get_output",
    {
      title: "Ler Output",
      description: "Mensagens e erros (script e linha) recentes do Output, agrupados. sinceId: só as novas; clear: esvazia o buffer.",
      inputSchema: {
        sinceId: z.number().int().min(0).default(0),
        types: z.array(z.enum(["output", "info", "warning", "error"])).optional(),
        clear: z.boolean().default(false),
      },
    },
    safe(async ({ clear, ...args }) => {
      if (clear) {
        const cleared = await call<{ lastId: number }>("clear_output");
        return text(`Buffer do Output esvaziado (lastId=${cleared.lastId}).`);
      }
      const r = await call<{ entries: LogEntry[]; errors?: ScriptError[]; truncated?: boolean; lastId: number }>(
        "get_output",
        args,
      );
      const out = [`lastId=${r.lastId}${r.truncated ? " (truncado)" : ""}`];
      if (r.errors?.length) out.push("Erros:", ...formatErrors(r.errors));
      const logs = formatLogs(r.entries);
      out.push(...(logs.length ? ["Output:", ...logs] : ["(sem mensagens)"]));
      return text(out.join("\n"));
    }),
  );

  server.registerTool(
    "studio_start_simulation",
    {
      title: "Simular (modo Run)",
      description:
        "Roda os scripts sem jogador (Run). Com durationSeconds para sozinho e devolve erros/avisos. Com jogador: studio_run_playtest.",
      inputSchema: {
        durationSeconds: z.number().min(0).max(120).default(0),
        includeOutput: z.boolean().default(false).describe("Inclui prints, não só avisos/erros"),
      },
    },
    safe(async ({ durationSeconds, includeOutput }) => {
      const r = await call<RunReport & { running?: boolean; sinceId?: number }>(
        "start_simulation",
        { durationSeconds },
        (durationSeconds + 20) * 1000,
      );
      if (r.running) return text(`Simulação rodando (sinceId=${r.sinceId}). Use studio_get_output e studio_stop_simulation.`);
      return text(formatRun(r, { includeOutput, title: "Simulação" }));
    }),
  );

  /** Roda um playtest e monta a resposta (texto, prints, folha de contato). */
  async function runPlaytest(
    opts: Omit<Scenario, "name" | "savedAt"> & { players: number; shotOnMark: boolean; checkUi: boolean; explore: boolean },
    includeOutput: boolean,
    title: string,
  ): Promise<{ report: RunReport; content: CallToolResult["content"]; lines: string[] }> {
    const { durationSeconds, players, serverChecks, clientChecks, screenshots, shotOnMark, checkUi, explore } = opts;
    const duration = durationSeconds ?? (explore ? 45 : 10);
    const timeoutSeconds = duration + 75 + (players > 1 ? 45 : 0);
    const times = planShotTimes(screenshots, explore, duration);
    // Prints pedidos pelo próprio jogo (ctx.shot, shotOnMark, alvos do explore): saem na hora certa.
    const asksShot = /ctx\.shot\s*\(/.test(serverChecks ?? "");
    const gameShots = shotOnMark || explore || asksShot;
    const wantsShots = times.length > 0 || shotOnMark || asksShot;
    if (wantsShots) await ensureScreenshotsAllowed(bridge);
    const scheduler = wantsShots ? new ShotScheduler(capture, Date.now, { markers: true, retryBlankMs: 1000, window: captureWindow(bridge) }) : null;
    const channel =
      scheduler && gameShots
        ? bridge.play.open(timeoutSeconds * 1000, {
            onShot: async ({ label }) => {
              const shot = await scheduler.shootNow(label);
              if ("error" in shot && shot.error) return { ok: false, error: shot.error };
              return { ok: true, index: (shot as Shot).index, warnings: (shot as Shot).warnings };
            },
          })
        : null;
    // Explore sem instantes pedidos: os prints por tempo são só a reserva para quando o jogo não consegue pedir.
    if (channel && explore && !screenshots?.length) channel.hello.then(() => scheduler?.cancelTimers(), () => undefined);
    scheduler?.start(times);
    let report: RunReport;
    let shots: Shot[] = [];
    try {
      const harness = loadHarness();
      report = await call<RunReport>(
        "run_playtest",
        {
          harness: { server: harness.server, client: harness.client, ...(explore ? { explore: harness.explore } : {}) },
          durationSeconds: duration,
          timeoutSeconds,
          players,
          explore,
          markers: scheduler !== null,
          shotOnMark,
          checkUi,
          ...(channel ? { token: channel.token, port: bridge.port } : {}),
          ...(serverChecks ? { serverChecks: wrapChecks(serverChecks) } : {}),
          ...(clientChecks ? { clientChecks: wrapChecks(clientChecks) } : {}),
        },
        (timeoutSeconds + 15) * 1000,
      );
    } finally {
      shots = scheduler ? await scheduler.stop() : [];
      if (channel) bridge.play.close("o playtest terminou");
    }
    const content: CallToolResult["content"] = [];
    const lines: string[] = [formatRun(report, { includeOutput, title })];
    if (shots.length) {
      lines.push("Prints (📷 = pedido pelo jogo; os outros são cruzados com a linha do tempo do teste):");
      const rasters: Raster[] = [];
      for (const shot of shots) {
        const file =
          shot.data && dirOf(shotsDir) ? await saveScreenshot(dirOf(shotsDir)!, `playtest-${shot.index}`, shot.data, shot.capturedAtMs) : undefined;
        lines.push(`- ${describeShot(shot, report.startedWall, report.timeline ?? [], report.durationSeconds)}${file ? ` — ${file}` : ""}`);
        if (shot.data) {
          content.push({ type: "image", data: shot.data, mimeType: "image/png" });
          const raster = tryDecode(shot.data);
          if (raster) rasters.push(raster);
        }
      }
      // Print sem recorte com várias janelas do Studio abertas: pode ser de outro jogo.
      const uncropped = shots.some((s) => s.warnings?.some((w) => w.startsWith("não recortei a viewport")));
      lines.push(...(await wrongWindowWarning(bridge, !uncropped, true)).map((w) => `⚠ ${w}`));
      if (rasters.length >= 3) {
        const sheet = contactSheet(rasters).toString("base64");
        const file = dirOf(shotsDir) ? await saveScreenshot(dirOf(shotsDir)!, "playtest-sequencia", sheet) : undefined;
        content.unshift({ type: "image", data: sheet, mimeType: "image/png" });
        lines.push(`Primeira imagem: os ${rasters.length} prints lado a lado, numerados na ordem${file ? ` (${file})` : ""}.`);
      }
    }
    return { report, content, lines };
  }

  server.registerTool(
    "studio_run_playtest",
    {
      title: "Playtest com jogador",
      description:
        "Playtest com jogador: erros, verificações Luau (ctx), prints do jogo (ctx.shot, shotOnMark ou screenshots), interface (checkUi), desempenho e teste automático (explore). save guarda o teste com um nome; scenario roda um teste salvo, ou \"all\" para rodar todos (regressão). studio_help playtest.",
      inputSchema: {
        durationSeconds: z.number().min(2).max(180).optional(),
        players: z.number().int().min(1).max(8).default(1),
        serverChecks: z.string().optional(),
        clientChecks: z.string().optional(),
        screenshots: z.array(z.number().min(0).max(240)).max(6).optional().describe("segundos em que tirar prints (reserva: prefira ctx.shot nas verificações)"),
        shotOnMark: z.boolean().default(false).describe("cada ctx.mark das verificações também tira um print (no máximo 6)"),
        checkUi: z.boolean().default(false).describe("no fim, confere a interface (texto cortado, fora da tela, botões sobrepostos ou pequenos)"),
        explore: z.boolean().default(false),
        includeOutput: z.boolean().default(false).describe("Inclui prints, não só avisos/erros"),
        save: z.string().max(60).optional().describe("salva este teste com este nome em .roblox-ai/tests (para rodar de novo com scenario)"),
        scenario: z.string().max(60).optional().describe('roda um teste salvo pelo nome, ou "all" para todos (os outros parâmetros são ignorados)'),
      },
    },
    safe(async ({ save, scenario, includeOutput, ...params }): Promise<CallToolResult> => {
      if (scenario !== undefined) {
        if (!dirOf(testsDir)) throw new Error("testes salvos precisam de um projeto (project_init)");
        if (scenario.trim().toLowerCase() === "all") return runAllScenarios(includeOutput);
        const saved = await loadScenario(dirOf(testsDir)!, scenario);
        const run = await runPlaytest(fromScenario(saved), includeOutput, `Teste salvo "${saved.name}"`);
        return { content: [...run.content, { type: "text", text: run.lines.join("\n") }] };
      }
      let savedNote = "";
      if (save !== undefined) {
        if (!dirOf(testsDir)) throw new Error("testes salvos precisam de um projeto (project_init)");
        const file = await saveScenario(dirOf(testsDir)!, { name: save, ...params });
        savedNote = `Teste salvo em ${file}: rode de novo com scenario "${scenarioName(save)}" (ou "all").`;
      }
      const run = await runPlaytest(params, includeOutput, "Playtest");
      if (savedNote) run.lines.push(savedNote);
      return { content: [...run.content, { type: "text", text: run.lines.join("\n") }] };
    }),
  );

  /** Roda todos os testes salvos, um depois do outro, e devolve a tabela passou/falhou. */
  async function runAllScenarios(includeOutput: boolean): Promise<CallToolResult> {
    const names = (await listScenarios(dirOf(testsDir)!)).slice(0, MAX_SCENARIOS_PER_RUN);
    if (!names.length) throw new Error('nenhum teste salvo ainda: rode studio_run_playtest com save: "nome"');
    const rows: string[] = [];
    const details: string[] = [];
    let passed = 0;
    for (const name of names) {
      try {
        const saved = await loadScenario(dirOf(testsDir)!, name);
        // Em lote, os prints ficam só nos arquivos (a resposta traria imagens demais).
        const run = await runPlaytest(fromScenario(saved), includeOutput, `Teste "${name}"`);
        const ok = run.report.ok !== false;
        if (ok) passed += 1;
        const checks = run.report.checks ?? [];
        const failed = checks.filter((c) => !c.passed).length;
        rows.push(`${ok ? "✓" : "✗"} ${name} — ${(run.report.errors ?? []).length} erro(s), ${failed}/${checks.length} verificação(ões) falharam`);
        if (!ok) details.push(run.lines.join("\n"));
      } catch (err) {
        rows.push(`✗ ${name} — não rodou: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const total = await listScenarios(dirOf(testsDir)!);
    const head = `Testes salvos: ${passed}/${names.length} passaram${total.length > names.length ? ` (rodei os primeiros ${names.length} de ${total.length})` : ""}.`;
    return { content: [{ type: "text", text: [head, ...rows, ...(details.length ? ["", "Detalhes das falhas:", ...details] : [])].join("\n") }] };
  }

  server.registerTool(
    "studio_stop_simulation",
    { title: "Parar simulação", description: "Para a simulação do modo Run." },
    safe(async () => json(await call("stop_simulation", {}, 20_000))),
  );

  server.registerTool(
    "studio_selection",
    {
      description: "Sem paths: o que o usuário selecionou. Com paths: seleciona essas instâncias para o usuário ver.",
      inputSchema: { paths: z.array(z.string()).optional() },
    },
    safe(async ({ paths }) => {
      if (!paths) return text(formatMatches(await call<PathMatch[]>("get_selection"), false, "Selecionadas"));
      return json(await call("set_selection", { paths }));
    }),
  );
}

/** Uma linha por operação do studio_batch. */
function summarizeOp(op: string, result: unknown): string {
  const r = (result ?? {}) as Record<string, unknown>;
  switch (op) {
    case "create":
      return `criado ${String(r.path)}${r.errors ? ` (erros: ${JSON.stringify(r.errors)})` : ""}`;
    case "set": {
      const list = Array.isArray(result) ? (result as PropertyResult[]) : [];
      const errors = list.filter((x) => x.errors && Object.keys(x.errors).length);
      return `${list.length} alterada(s)${errors.length ? `; erros: ${JSON.stringify(errors.map((e) => ({ [e.path]: e.errors })))}` : ""}`;
    }
    case "build":
      return formatBuild(r as BuildResult, false).replace(/\n/g, " | ");
    case "script":
    case "edit":
      return formatScriptWrite(r as unknown as ScriptWriteResult).replace(/\n/g, " | ");
    default:
      return JSON.stringify(result);
  }
}

/** Decodifica um print (base64) para a folha de contato; imagem inválida é ignorada. */
function tryDecode(base64: string): Raster | undefined {
  try {
    return decodeImage(Buffer.from(base64, "base64"));
  } catch {
    return undefined;
  }
}

/** Parâmetros do playtest a partir de um teste salvo (com os padrões da ferramenta). */
function fromScenario(s: Scenario): Omit<Scenario, "name" | "savedAt"> & { players: number; shotOnMark: boolean; checkUi: boolean; explore: boolean } {
  return {
    durationSeconds: s.durationSeconds,
    players: Math.min(8, Math.max(1, Math.round(s.players ?? 1))),
    serverChecks: s.serverChecks,
    clientChecks: s.clientChecks,
    screenshots: s.screenshots,
    shotOnMark: s.shotOnMark ?? false,
    checkUi: s.checkUi ?? false,
    explore: s.explore ?? false,
  };
}
