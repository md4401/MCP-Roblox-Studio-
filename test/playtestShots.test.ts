import { mkdtemp, readdir, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StudioBridge } from "../src/bridge/server.js";
import {
  EXPLORE_SHOT_TIMES,
  MAX_PLAYTEST_SHOTS,
  ShotScheduler,
  describeShot,
  planShotTimes,
  type Shot,
} from "../src/playtestShots.js";
import { ProjectStore } from "../src/project/store.js";
import { createMcpServer } from "../src/server.js";
import { formatRun, type RunReport } from "../src/tools/format.js";
import { FakePlugin, type FakeHandler } from "./fakePlugin.js";

describe("planShotTimes", () => {
  it("sem pedido e sem explore não tira prints; com explore usa os instantes padrão", () => {
    expect(planShotTimes(undefined, false, 10)).toEqual([]);
    expect(planShotTimes([], false, 10)).toEqual([]);
    expect(planShotTimes(undefined, true, 45)).toEqual(EXPLORE_SHOT_TIMES);
  });

  it("ordena, tira repetidos e valores inválidos, respeita o espaçamento e o máximo", () => {
    expect(planShotTimes([9, 3, 3, -1, Number.NaN, 4], false, 30)).toEqual([3, 9]); // 4 fica a < 2 s do 3
    expect(planShotTimes([0, 2, 4, 6, 8, 10, 12, 14], false, 30)).toHaveLength(MAX_PLAYTEST_SHOTS);
    expect(planShotTimes([5, 500], false, 10)).toEqual([5]); // passa de duração + 25 s
  });
});

describe("ShotScheduler", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("tira os prints nos instantes pedidos, em ordem, com a hora de cada um", async () => {
    const capture = vi.fn(async () => "AAA=");
    const scheduler = new ShotScheduler(capture, () => Date.now());
    scheduler.start([1, 4]);
    await vi.advanceTimersByTimeAsync(1100);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith({ focus: true, maxSide: 1024 });
    await vi.advanceTimersByTimeAsync(3000);
    const shots = await scheduler.stop();
    expect(shots.map((s) => [s.index, s.requestedSec, s.data])).toEqual([
      [1, 1, "AAA="],
      [2, 4, "AAA="],
    ]);
    expect(shots[1].capturedAtMs).toBeGreaterThan(shots[0].capturedAtMs);
  });

  it("stop() cancela os prints que ainda não começaram e espera o que está em andamento", async () => {
    let release: () => void = () => undefined;
    const capture = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          release = () => resolve("BBB=");
        }),
    );
    const scheduler = new ShotScheduler(capture);
    scheduler.start([1, 50]);
    await vi.advanceTimersByTimeAsync(1100); // o 1º começou e está preso
    const stopping = scheduler.stop();
    release();
    const shots = await stopping;
    expect(shots).toHaveLength(1);
    expect(shots[0].data).toBe("BBB=");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it("nunca captura duas ao mesmo tempo e registra a falha sem derrubar os outros", async () => {
    let running = 0;
    let maxRunning = 0;
    let n = 0;
    const capture = async () => {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((r) => setTimeout(r, 3000));
      running -= 1;
      n += 1;
      if (n === 1) throw new Error("tela bloqueada");
      return "CCC=";
    };
    const scheduler = new ShotScheduler(capture);
    scheduler.start([1, 2]); // o 2º vence enquanto o 1º ainda captura
    await vi.advanceTimersByTimeAsync(10_000);
    const shots = await scheduler.stop();
    expect(maxRunning).toBe(1);
    expect(shots[0].error).toBe("tela bloqueada");
    expect(shots[1].data).toBe("CCC=");
  });
});

describe("describeShot (cruzamento com a linha do tempo)", () => {
  const timeline = [
    { t: 1, wall: 11_000, label: "indo até Checkpoint1 (toque)" },
    { t: 5, wall: 15_000, label: "fim: Checkpoint1" },
  ];
  const shot = (capturedAtMs: number): Shot => ({ index: 2, requestedSec: 8, capturedAtMs, data: "x" });

  it("diz em que segundo do Play e perto de qual marca o print saiu", () => {
    expect(describeShot(shot(12_500), 10_000, timeline, 30)).toBe("print 2 · ≈ 3 s do Play · indo até Checkpoint1 (toque)");
    expect(describeShot(shot(16_000), 10_000, timeline, 30)).toBe("print 2 · ≈ 6 s do Play · fim: Checkpoint1");
  });
  it("avisa quando o print saiu antes do Play abrir ou depois do fim", () => {
    expect(describeShot(shot(7_000), 10_000, timeline, 30)).toContain("antes do jogo abrir");
    expect(describeShot(shot(100_000), 10_000, timeline, 30)).toContain("depois do fim");
  });
  it("sem a hora do harness mostra só o pedido; erro mostra o motivo", () => {
    expect(describeShot(shot(1), undefined, [], 30)).toBe("print 2 · pedido aos 8 s");
    expect(describeShot({ index: 1, requestedSec: 1, capturedAtMs: 0, error: "sem permissão" }, 1, [], 30)).toContain("falhou: sem permissão");
  });
});

describe("formatRun com exploração e linha do tempo", () => {
  it("lista os alvos visitados, o que mudou e as notas", () => {
    const report: RunReport = {
      ok: true,
      durationSeconds: 30,
      explore: {
        visited: 1,
        total: 2,
        targets: [
          { name: "Checkpoint1", kind: "toque", reached: true, changes: ["placar Estágio 0→1"] },
          { name: "Loja", kind: "prompt", reached: true, acted: false, note: "o prompt não disparou" },
        ],
      },
    };
    const out = formatRun(report, { title: "Playtest" });
    expect(out).toContain("Exploração: chegou a 1/2 alvos");
    expect(out).toContain("- Checkpoint1 (toque): chegou · placar Estágio 0→1");
    expect(out).toContain("- Loja (prompt): chegou · ação sem efeito · o prompt não disparou");
  });
  it("sem exploração, mostra a linha do tempo das marcas", () => {
    const out = formatRun({ ok: true, timeline: [{ t: 2.5, wall: 1, label: "peguei a espada" }] }, { title: "Playtest" });
    expect(out).toContain("Linha do tempo:\n- 2.5 s · peguei a espada");
  });
});

describe("studio_run_playtest e studio_view screen (prints)", () => {
  let root: string;
  let bridge: StudioBridge;
  let client: Client;
  let plugin: FakePlugin | null = null;
  let captures: { focus?: boolean; maxSide?: number }[];
  let runParams: Record<string, unknown>[];
  let allowed: boolean;
  let startedWallOffset: number;

  const start = async (handlers: Record<string, FakeHandler> = {}) => {
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      screenshot_check: () => ({ allowed }),
      run_playtest: async (p) => {
        runParams.push(p);
        const startedWall = Date.now() - startedWallOffset;
        await new Promise((r) => setTimeout(r, 250));
        return {
          ok: true,
          durationSeconds: 10,
          startedWall,
          timeline: [{ t: 0.5, wall: startedWall + 500, label: "indo até Checkpoint1 (toque)" }],
          checks: [],
          errors: [],
          output: [],
        };
      },
      ...handlers,
    });
    await plugin.hello();
    plugin.start();
  };

  beforeEach(async () => {
    captures = [];
    runParams = [];
    allowed = true;
    startedWallOffset = 1000;
    root = await mkdtemp(join(tmpdir(), "ragb-pt-"));
    bridge = new StudioBridge({ port: 0, pollTimeoutMs: 300, defaultCallTimeoutMs: 5000 });
    await bridge.start();
    const server = createMcpServer(bridge, new ProjectStore(root), {
      captureScreen: async (opts) => {
        captures.push(opts ?? {});
        return "iVBORw0KGgo=";
      },
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    client = new Client({ name: "teste", version: "0" });
    await client.connect(a);
  });

  afterEach(async () => {
    await plugin?.stop();
    plugin = null;
    await client.close();
    await bridge.stop();
    await rm(root, { recursive: true, force: true });
  });

  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    const content = r.content as { type: string; text?: string; data?: string }[];
    return { isError: r.isError, images: content.filter((c) => c.type === "image"), text: content.filter((c) => c.type === "text").map((c) => c.text).join("\n") };
  };

  it("screenshots: tira o print durante o teste, devolve a imagem, cruza com a linha do tempo e salva o arquivo", async () => {
    await start();
    const r = await call("studio_run_playtest", { durationSeconds: 10, screenshots: [0] });
    expect(r.isError).toBeFalsy();
    expect(captures).toEqual([{ focus: true, maxSide: 1024, window: "Teste" }]) // a janela do lugar desta sessão;
    expect(r.images).toHaveLength(1);
    expect(r.text).toContain("Prints (📷 = pedido pelo jogo; os outros são cruzados com a linha do tempo do teste):");
    expect(r.text).toMatch(/print 1 · ≈ \d+ s do Play · indo até Checkpoint1 \(toque\) — .*playtest-1-.*\.png/);
    const dir = join(root, ".roblox-ai", "screenshots");
    expect(existsSync(dir)).toBe(true);
    expect((await readdir(dir)).some((f) => f.startsWith("playtest-1-"))).toBe(true);
    expect(runParams[0]).toMatchObject({ durationSeconds: 10, explore: false });
    expect((runParams[0].harness as Record<string, unknown>).explore).toBeUndefined();
  });

  it("ctx.shot: o jogo pede o print pelo token da sessão e o print sai com o nome dado", async () => {
    const replies: unknown[] = [];
    await start({
      run_playtest: async (p) => {
        runParams.push(p);
        const base = `http://127.0.0.1:${String(p.port)}/play`;
        const q = `?token=${String(p.token)}`;
        await fetch(`${base}/hello${q}`, { method: "POST", body: "{}" });
        for (const label of ["loja aberta", "baú"]) {
          const res = await fetch(`${base}/shot${q}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ label }) });
          replies.push(await res.json());
        }
        return { ok: true, durationSeconds: 5, startedWall: Date.now() - 1000, timeline: [], checks: [], errors: [], output: [] };
      },
    });
    const r = await call("studio_run_playtest", { durationSeconds: 5, serverChecks: 'ctx.shot("loja aberta")' });
    expect(r.isError).toBeFalsy();
    expect(runParams[0]).toMatchObject({ markers: true, shotOnMark: false, port: bridge.port });
    expect(typeof runParams[0].token).toBe("string");
    expect(replies).toEqual([
      { ok: true, index: 1 },
      { ok: true, index: 2 },
    ]);
    expect(r.images).toHaveLength(2);
    expect(r.text).toMatch(/print 1 · ≈ \d+ s do Play · 📷 loja aberta/);
    expect(r.text).toMatch(/print 2 · .*📷 baú/);
    // A sessão do canal fecha junto com o teste: o Studio volta a aceitar comandos.
    expect(bridge.play.active).toBe(false);
  });

  it("sem permissão para capturar a tela, falha cedo e nem inicia o playtest", async () => {
    allowed = false;
    await start();
    const r = await call("studio_run_playtest", { screenshots: [0] });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("Capturas de tela pela IA");
    expect(runParams).toHaveLength(0);
    expect(captures).toHaveLength(0);
  });

  it("plugin antigo (sem screenshot_check) vira uma mensagem clara", async () => {
    await start({
      screenshot_check: () => {
        throw new Error("comando desconhecido: screenshot_check");
      },
    });
    const r = await call("studio_run_playtest", { screenshots: [0] });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("npm run install-plugin");
  });

  it("explore: duração padrão 45 s, envia o módulo Explore e usa os prints padrão (sem esperar neste teste)", async () => {
    await start();
    // Evita esperar 10 s: o teste termina em 250 ms e o agendador cancela os prints que não começaram.
    const r = await call("studio_run_playtest", { explore: true });
    expect(r.isError).toBeFalsy();
    expect(runParams[0]).toMatchObject({ durationSeconds: 45, explore: true });
    expect(typeof (runParams[0].harness as Record<string, string>).explore).toBe("string");
    expect((runParams[0].harness as Record<string, string>).explore).toContain("return function(ctx)");
    expect(captures).toHaveLength(0); // primeiro print só aos 10 s
    expect(r.images).toHaveLength(0);
  });

  it("studio_view screen: confere a permissão, captura sem mexer na câmera e informa o arquivo", async () => {
    let prepared = 0;
    await start({
      view_prepare: () => {
        prepared += 1;
        return { center: [0, 0, 0], distance: 1 };
      },
    });
    const r = await call("studio_view", { mode: "screen" });
    expect(r.isError).toBeFalsy();
    expect(prepared).toBe(0);
    expect(captures).toEqual([{ focus: true, window: "Teste" }]);
    expect(r.images).toHaveLength(1);
    expect(r.text).toContain("sem mexer na câmera");
    expect(r.text).toMatch(/screenshots[\\/]tela-.*\.png/);
  });

  it("studio_view screen respeita o bloqueio do usuário", async () => {
    allowed = false;
    await start();
    const r = await call("studio_view", { mode: "screen" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("Capturas de tela pela IA");
    expect(captures).toHaveLength(0);
  });
});
