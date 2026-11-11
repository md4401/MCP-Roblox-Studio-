import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { StudioLink } from "../bridge/link.js";
import { PlayError } from "../bridge/play.js";
import { loadHarness } from "../harness.js";
import {
  MAX_SHOTS_PER_CALL,
  formatPlay,
  parseSteps,
  splitAtShots,
  stepsTimeoutMs,
  type PlayResult,
  type PlayStep,
} from "../play.js";
import { PLAYTEST_SHOT_SIDE } from "../playtestShots.js";
import { contactSheet, type Raster } from "../imageCompare.js";
import { SCREENSHOT_BLOCKED, saveScreenshot, takeScreenshot, type CaptureFn } from "../screenshot.js";
import { ShotTaker } from "../shotCheck.js";
import { formatRun, type RunReport } from "./format.js";
import { safe } from "./util.js";
import { captureWindow, screenshotsAllowed, wrongWindowWarning } from "./view.js";
import { dirOf, type DirRef } from "../paths.js";

/** Quanto o Play pode levar para abrir e o harness dizer olá. */
const HELLO_TIMEOUT_MS = 75_000;
/** Tempo máximo de uma sessão (o plugin também usa): depois disso o jogo é encerrado. */
const SESSION_SECONDS = 1800;
/** Sem comandos por este tempo, o próprio jogo encerra (evita Play esquecido aberto). */
const IDLE_SECONDS = 300;

interface Session {
  run: Promise<RunReport>;
  /** Permissão de captura lida ANTES da sessão (depois o plugin fica ocupado e não responde). */
  allowShots: boolean;
  /** Prints da sessão (lembra o anterior para avisar "nada mudou"; o harness mostra os marcadores da viewport). */
  taker: ShotTaker;
  ended: boolean;
  report?: RunReport;
  error?: string;
  settled: Promise<void>;
}

const text = (value: string): CallToolResult => ({ content: [{ type: "text", text: value }] });

export function registerPlayTool(server: McpServer, bridge: StudioLink, capture: CaptureFn = takeScreenshot, shotsDir?: DirRef): void {
  let session: Session | null = null;

  const endedMessage = (s: Session): string => {
    const lines = ["O jogo já foi encerrado" + (s.error ? `: ${s.error}` : " (parou por tempo, foi parado no Studio ou terminou).")];
    if (s.report) lines.push(formatRun(s.report, { title: "Resultado final" }));
    return lines.join("\n");
  };

  async function shotContent(
    current: Session,
    label: string,
  ): Promise<{ image: { type: "image"; data: string; mimeType: string }; file?: string; raster?: Raster; warnings: string[]; cropped: boolean }> {
    const shot = await current.taker.take({ focus: true, maxSide: PLAYTEST_SHOT_SIDE, markers: true, window: captureWindow(bridge) });
    const other = await wrongWindowWarning(bridge, shot.cropped, true);
    const file = dirOf(shotsDir) ? await saveScreenshot(dirOf(shotsDir)!, label, shot.data) : undefined;
    return { image: { type: "image", data: shot.data, mimeType: "image/png" }, file, raster: shot.raster, warnings: [...shot.warnings, ...other], cropped: shot.cropped };
  }

  /** Executa os passos no jogo (separados nos prints) e monta a resposta. */
  async function runSteps(steps: PlayStep[], extraShot: boolean): Promise<CallToolResult> {
    const content: CallToolResult["content"] = [];
    const lines: string[] = [];
    const plan = splitAtShots(steps);
    if (extraShot && plan.at(-1)?.kind !== "shot") plan.push({ kind: "shot" });
    if (plan.filter((p) => p.kind === "shot").length > MAX_SHOTS_PER_CALL) throw new Error(`no máximo ${MAX_SHOTS_PER_CALL} prints por chamada`);
    if (plan.some((p) => p.kind === "shot") && !session?.allowShots) throw new Error(`${SCREENSHOT_BLOCKED}; depois encerre (stop) e inicie o jogo de novo`);
    let lastRunIndex = -1;
    plan.forEach((p, i) => {
      if (p.kind === "run") lastRunIndex = i;
    });
    let shotNumber = 0;
    const rasters: Raster[] = [];
    for (const [i, block] of plan.entries()) {
      if (block.kind === "shot") {
        shotNumber += 1;
        const shot = await shotContent(session!, `jogo-${shotNumber}`);
        content.push(shot.image);
        if (shot.raster) rasters.push(shot.raster);
        lines.push(`✓ shot — print ${shotNumber}${shot.file ? ` salvo em ${shot.file}` : ""}`);
        lines.push(...shot.warnings.map((w) => `  ⚠ ${w}`));
        continue;
      }
      const result = (await bridge.play.send("do", { steps: block.steps }, stepsTimeoutMs(block.steps))) as PlayResult;
      // O estado do jogo só aparece no fim (ou antes de um print, que é o que a imagem vai mostrar).
      const showState = i === lastRunIndex || plan[i + 1]?.kind === "shot";
      lines.push(formatPlay(block.steps, showState ? result : { results: result.results }));
    }
    // Três prints ou mais: uma folha de contato numerada mostra a sequência de uma vez.
    if (rasters.length >= 3 && rasters.length === shotNumber) {
      const sheet = contactSheet(rasters).toString("base64");
      const file = dirOf(shotsDir) ? await saveScreenshot(dirOf(shotsDir)!, "jogo-sequencia", sheet) : undefined;
      content.unshift({ type: "image", data: sheet, mimeType: "image/png" });
      lines.push(`Primeira imagem: os ${rasters.length} prints lado a lado, numerados na ordem${file ? ` (${file})` : ""}.`);
    }
    return { content: [...content, { type: "text", text: lines.join("\n") }] };
  }

  server.registerTool(
    "studio_play",
    {
      title: "Jogar o jogo",
      description:
        "Joga o jogo como um jogador de verdade, numa sessão ao vivo dentro do modo Play. action start: abre o Play e conecta (10–20 s) e devolve posição, câmera e o que há por perto. action do: executa até 12 passos em texto (walk Loja, move forward 2, turn right 90, pitch up 20, look Loja, jump, use, equip, prompt Vendedor, touch, teleport, wait 1, around 120, state, ui, perf, shot) e devolve ✓/✗ por passo + estado (posição, câmera, vida, placar, erros novos); ui confere a interface (texto cortado, fora da tela, botões sobrepostos ou pequenos); perf mostra FPS e memória; shot tira um print só da área do jogo (com aviso se vier preto ou igual ao anterior; 3+ prints vêm também numa folha numerada). action stop: encerra e devolve o relatório final (erros e Output). Durante a sessão os comandos de edição ficam bloqueados. Precisa de 'Capturas de tela pela IA' ligado para os prints. Detalhes e exemplos: studio_help play.",
      inputSchema: {
        action: z.enum(["start", "do", "stop"]).describe("start abre o Play; do executa passos; stop encerra e devolve o relatório"),
        steps: z.array(z.string()).max(12).optional().describe('passos em texto, ex.: ["look Loja", "walk Loja", "prompt Loja", "wait 1", "shot"]'),
        shot: z.boolean().default(false).describe("tira um print da tela no fim dos passos"),
      },
    },
    safe(async ({ action, steps: lines, shot }): Promise<CallToolResult> => {
      if (session?.ended && action !== "start") {
        const message = endedMessage(session);
        session = null;
        return { content: [{ type: "text", text: message }], isError: action === "do" };
      }

      if (action === "stop") {
        if (!session) return text("Não há jogo em andamento.");
        const current = session;
        try {
          await bridge.play.send("finish", {}, 20_000);
        } catch {
          // o jogo pode já ter fechado: segue para esperar o resultado
        }
        const report = await Promise.race([
          current.run.catch(() => undefined),
          new Promise<undefined>((r) => setTimeout(() => r(undefined), 60_000)),
        ]);
        bridge.play.close("jogo encerrado");
        session = null;
        return text(report ? formatRun(report, { title: "Jogo encerrado" }) : "Pedi para encerrar; se o Play continuar aberto, clique em Stop no Studio.");
      }

      const { steps, errors } = parseSteps(lines ?? []);
      if (errors.length) throw new Error(`passos inválidos:\n${errors.map((e) => `- ${e}`).join("\n")}\nVeja studio_help play.`);

      if (action === "do") {
        if (!session) throw new Error("não há jogo em andamento: comece com action start");
        if (steps.length === 0 && !shot) throw new Error("informe steps (ex.: [\"walk Loja\", \"shot\"])");
        try {
          return await runSteps(steps.length ? steps : [{ op: "state" }], shot);
        } catch (err) {
          if (err instanceof PlayError && session?.ended) {
            const message = endedMessage(session);
            session = null;
            throw new Error(message);
          }
          throw err;
        }
      }

      // start
      if (session || bridge.play.active) throw new Error("já existe um jogo em andamento: use action do, ou stop para encerrar");
      // Lê a permissão de captura agora: depois que a sessão abre, o plugin fica ocupado e não responde.
      const allowShots = await screenshotsAllowed(bridge);
      if ((shot || steps.some((s) => s.op === "shot")) && !allowShots) throw new Error(SCREENSHOT_BLOCKED);
      const { token, hello } = bridge.play.open(HELLO_TIMEOUT_MS);
      const harness = loadHarness();
      const run = bridge.call<RunReport>(
        "run_playtest",
        {
          harness: { server: harness.server, client: harness.client },
          interactive: true,
          token,
          port: bridge.port,
          idleSeconds: IDLE_SECONDS,
          durationSeconds: SESSION_SECONDS,
          timeoutSeconds: SESSION_SECONDS,
          players: 1,
          markers: allowShots,
        },
        (SESSION_SECONDS + 30) * 1000,
      );
      const current: Session = { run, allowShots, taker: new ShotTaker(capture, 1000), ended: false, settled: Promise.resolve() };
      current.settled = run.then(
        (report) => {
          current.ended = true;
          current.report = report;
          bridge.play.close("o jogo terminou");
        },
        (err: unknown) => {
          current.ended = true;
          current.error = err instanceof Error ? err.message : String(err);
          bridge.play.close("o jogo terminou");
        },
      );
      session = current;

      const outcome = await Promise.race([hello.then(() => "hello" as const), current.settled.then(() => "ended" as const)]).catch((err: unknown) => err as Error);
      if (outcome !== "hello") {
        const reason = outcome instanceof Error ? outcome.message : endedMessage(current);
        if (!current.ended) bridge.play.close("falha ao iniciar");
        // O harness encerra o Play sozinho quando não consegue falar com a ponte (~10 s): espera isso antes de liberar,
        // senão o próximo comando ficaria preso atrás do run_playtest que ainda está no plugin.
        const settled = await Promise.race([
          current.settled.then(() => true),
          new Promise<boolean>((r) => setTimeout(() => r(false), 25_000)),
        ]);
        session = null;
        throw new Error(
          `não consegui entrar no jogo: ${reason}\n` +
            (settled ? "" : "O Play pode ter ficado aberto: clique em Stop no Studio antes de continuar.\n") +
            "Causas comuns: Studio sem StudioTestService, HttpService bloqueado no jogo ou Play ainda carregando. " +
            "Alternativa sem sessão ao vivo: studio_run_playtest (explore).",
        );
      }

      const first = steps.length ? steps : [{ op: "state" } as PlayStep, { op: "around", radius: 60 } as PlayStep];
      const result = await runSteps(first, shot);
      const head = "Jogo iniciado (você controla um jogador). Use action do com steps; ao terminar, action stop.";
      return { content: [...result.content.filter((c) => c.type === "image"), { type: "text", text: `${head}\n${result.content.filter((c) => c.type === "text").map((c) => (c as { text: string }).text).join("\n")}` }] };
    }),
  );
}
