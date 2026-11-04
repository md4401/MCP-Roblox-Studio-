import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HARNESS_DIR } from "../src/harness.js";
import { formatPlay, parseSteps } from "../src/play.js";
import { formatPlaytestPerf, formatRun, playtestPerfWarnings, type PlaytestPerf } from "../src/tools/format.js";

const series = (first: number, last: number, min = Math.min(first, last), max = Math.max(first, last), avg = (min + max) / 2) => ({
  first,
  last,
  min,
  max,
  avg,
  n: 10,
});

describe("passos ui e perf do studio_play", () => {
  it("aceita ui/interface e perf/desempenho", () => {
    expect(parseSteps(["ui", "interface", "perf", "desempenho"])).toEqual({
      steps: [{ op: "ui" }, { op: "ui" }, { op: "perf" }, { op: "perf" }],
      errors: [],
    });
  });

  it("mostra a lista de problemas da interface do jeito que o harness devolve", () => {
    const text = formatPlay([{ op: "ui" }], {
      results: [{ op: "ui", ok: false, detail: "2 problema(s) em 14 elemento(s) visível(is):\n  - HUD/Moedas: texto não cabe" }],
    });
    expect(text).toBe("✗ ui — 2 problema(s) em 14 elemento(s) visível(is):\n  - HUD/Moedas: texto não cabe");
  });
});

describe("desempenho do playtest", () => {
  const healthy: PlaytestPerf = {
    clientFps: series(58, 60, 55, 61, 59),
    serverHz: series(60, 60),
    serverMem: series(400, 420),
    clientMem: series(900, 910),
    instances: series(3000, 3050),
    unanchored: series(10, 12),
    lowFpsSeconds: 0,
  };

  it("resume as séries sem avisos quando está tudo bem", () => {
    expect(playtestPerfWarnings(healthy)).toEqual([]);
    expect(formatPlaytestPerf(healthy)).toEqual([
      "Desempenho: FPS do cliente 55/59/61 (mín/média/máx) · servidor 60 Hz · memória do servidor 400→420 MB · do cliente 900→910 MB · Workspace 3000→3050 instâncias · 12 peça(s) solta(s)",
    ]);
    expect(formatPlaytestPerf(undefined)).toEqual([]);
    expect(formatPlaytestPerf({})).toEqual([]);
  });

  it("avisa FPS baixo, servidor lento, memória e instâncias crescendo e física pesada", () => {
    const warnings = playtestPerfWarnings({
      clientFps: series(40, 20, 12, 41),
      lowFpsSeconds: 6,
      serverHz: series(30, 30),
      serverMem: series(400, 560),
      instances: series(3000, 9000),
      unanchored: series(10, 400),
    });
    expect(warnings).toEqual([
      "FPS do cliente abaixo de 30 por 6 s (mínimo 12)",
      expect.stringContaining("servidor lento"),
      "memória do servidor subiu 160 MB durante o teste (algo sendo criado sem parar?)",
      expect.stringContaining("+6000 instâncias"),
      expect.stringContaining("400 peças soltas"),
    ]);
  });

  it("entra no relatório do playtest", () => {
    const text = formatRun({ ok: true, durationSeconds: 10, perf: { ...healthy, lowFpsSeconds: 5 } }, { title: "Playtest" });
    expect(text).toContain("Desempenho: FPS do cliente");
    expect(text).toContain("⚠ FPS do cliente abaixo de 30 por 5 s");
  });
});

describe("harness: interface e desempenho", () => {
  const runner = readFileSync(join(HARNESS_DIR, "Runner.server.luau"), "utf8");
  const reporter = readFileSync(join(HARNESS_DIR, "Reporter.client.luau"), "utf8");

  it("o cliente audita a interface e manda FPS; o servidor junta tudo no relatório", () => {
    expect(reporter).toContain("function actions.ui(");
    expect(reporter).toContain("TextFits");
    expect(reporter).toContain('report:FireServer("perf"');
    expect(runner).toContain('kind == "perf"');
    expect(runner).toContain("perf = perfSummary()");
    expect(runner).toContain("function ctx.uiReport()");
    expect(runner).toContain("args.checkUi == true");
  });

  it("a interface do próprio teste (marcadores) fica de fora da auditoria", () => {
    expect(reporter).toContain('MARKER_GUI = "__RAGB_Marcadores"');
    expect(reporter).toContain('string.sub(screen.Name, 1, 7) == "__RAGB_"');
  });
});
