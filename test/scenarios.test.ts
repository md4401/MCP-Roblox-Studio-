import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StudioBridge } from "../src/bridge/server.js";
import { ProjectStore } from "../src/project/store.js";
import { listScenarios, loadScenario, saveScenario, scenarioName } from "../src/scenarios.js";
import { createMcpServer } from "../src/server.js";
import { FakePlugin } from "./fakePlugin.js";

describe("testes salvos (arquivos)", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ragb-sc-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("nome seguro, salva, lista e carrega só os campos conhecidos", async () => {
    expect(scenarioName("Loja Básica!")).toBe("loja-basica");
    expect(() => scenarioName("all")).toThrow(/reservado/);
    expect(() => scenarioName("!!!")).toThrow(/inválido/);
    await saveScenario(dir, { name: "Loja Básica", serverChecks: "ctx.check('a', true)", checkUi: true });
    await saveScenario(dir, { name: "coleta", durationSeconds: 20 });
    expect(await listScenarios(dir)).toEqual(["coleta", "loja-basica"]);
    const loaded = await loadScenario(dir, "loja básica");
    expect(loaded).toMatchObject({ name: "loja-basica", serverChecks: "ctx.check('a', true)", checkUi: true });
    expect(typeof loaded.savedAt).toBe("string");
  });

  it("explica teste inexistente e arquivo corrompido", async () => {
    await expect(loadScenario(dir, "nada")).rejects.toThrow(/nenhum teste salvo/);
    await saveScenario(dir, { name: "um" });
    await expect(loadScenario(dir, "nada")).rejects.toThrow(/salvos: um/);
    await writeFile(join(dir, "ruim.json"), "{", "utf8");
    await expect(loadScenario(dir, "ruim")).rejects.toThrow(/corrompido/);
  });
});

describe("studio_run_playtest com save e scenario", () => {
  let root: string;
  let bridge: StudioBridge;
  let client: Client;
  let plugin: FakePlugin | null = null;
  let runs: Record<string, unknown>[];

  beforeEach(async () => {
    runs = [];
    root = await mkdtemp(join(tmpdir(), "ragb-sc-tool-"));
    bridge = new StudioBridge({ port: 0, pollTimeoutMs: 300, defaultCallTimeoutMs: 5000 });
    await bridge.start();
    const server = createMcpServer(bridge, new ProjectStore(root), { captureScreen: async () => "AAA=" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    client = new Client({ name: "teste", version: "0" });
    await client.connect(a);
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      screenshot_check: () => ({ allowed: true }),
      run_playtest: (p) => {
        runs.push(p);
        const failing = String(p.serverChecks ?? "").includes("FALHA");
        return {
          ok: !failing,
          durationSeconds: 5,
          checks: [{ source: "server", name: "abre a loja", passed: !failing }],
          errors: [],
          output: [],
        };
      },
    });
    await plugin.hello();
    plugin.start();
  });

  afterEach(async () => {
    await plugin?.stop();
    plugin = null;
    await client.close();
    await bridge.stop();
    await rm(root, { recursive: true, force: true });
  });

  const call = async (args: Record<string, unknown>) => {
    const r = await client.callTool({ name: "studio_run_playtest", arguments: args });
    return { isError: r.isError === true, text: (r.content as { type: string; text?: string }[]).filter((c) => c.type === "text").map((c) => c.text).join("\n") };
  };

  it("save grava o teste; scenario roda com os mesmos parâmetros; all mostra passou/falhou", async () => {
    const saved = await call({ save: "Loja", serverChecks: "ctx.check('abre a loja', true)", durationSeconds: 5, checkUi: true });
    expect(saved.isError).toBe(false);
    expect(saved.text).toContain('rode de novo com scenario "loja"');
    const file = JSON.parse(await readFile(join(root, ".roblox-ai", "tests", "loja.json"), "utf8"));
    expect(file).toMatchObject({ name: "loja", durationSeconds: 5, checkUi: true });

    const again = await call({ scenario: "loja" });
    expect(again.text).toContain('Teste salvo "loja": OK');
    expect(runs[1]).toMatchObject({ durationSeconds: 5, checkUi: true, serverChecks: expect.stringContaining("abre a loja") });

    await call({ save: "quebrado", serverChecks: "-- FALHA", durationSeconds: 5 });
    const all = await call({ scenario: "all" });
    expect(all.text).toContain("Testes salvos: 1/2 passaram.");
    expect(all.text).toContain("✓ loja — 0 erro(s), 0/1 verificação(ões) falharam");
    expect(all.text).toContain("✗ quebrado — 0 erro(s), 1/1 verificação(ões) falharam");
    expect(all.text).toContain("Detalhes das falhas:");
  });

  it("scenario inexistente vira erro com a lista dos salvos", async () => {
    const r = await call({ scenario: "nada" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("nenhum teste salvo");
    expect(runs).toHaveLength(0);
  });
});
