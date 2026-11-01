import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StudioBridge } from "../src/bridge/server.js";
import { ProjectStore } from "../src/project/store.js";
import { createMcpServer } from "../src/server.js";
import { formatScriptWrite } from "../src/tools/format.js";
import { perfRecommendations, type PerfData } from "../src/tools/perf.js";
import { FakePlugin, type FakeHandler } from "./fakePlugin.js";

type TextContent = { type: "text"; text: string };

const basePerf = (): PerfData => ({
  stats: {
    parts: 500,
    unanchored: 0,
    smallShadow: 0,
    meshes: 10,
    unions: 2,
    lights: 3,
    lightsShadow: 1,
    emitters: 1,
    emitterRate: 20,
    soundsPlaying: 0,
    decals: 4,
  },
  heaviest: [{ path: "Workspace/Map", parts: 450 }],
  scripts: 12,
  scriptLines: 800,
  streaming: false,
});

describe("qualidade: sintaxe e desempenho", () => {
  it("escrita de script mostra erro de sintaxe em destaque", () => {
    expect(formatScriptWrite({ path: "ServerScriptService/A", className: "Script", lines: 10 })).toBe(
      "ServerScriptService/A (Script, 10 linhas) — sintaxe ok",
    );
    const bad = formatScriptWrite({ path: "ServerScriptService/A", lines: 3, syntaxError: "linha 2: Expected 'end'" });
    expect(bad).toContain("ERRO DE SINTAXE linha 2: Expected 'end'");
    expect(bad).toContain("corrija agora");
  });

  it("lugar saudável não gera recomendações", () => {
    expect(perfRecommendations(basePerf())).toEqual([]);
  });

  it("recomenda o que importa quando passa dos limites", () => {
    const d = basePerf();
    d.stats.parts = 25_000;
    d.stats.smallShadow = 900;
    d.stats.lightsShadow = 20;
    d.stats.unanchored = 400;
    d.stats.emitterRate = 5_000;
    d.heaviest = [{ path: "Workspace/Cidade", parts: 9_000 }];
    const tips = perfRecommendations(d).join("\n");
    expect(tips).toContain("StreamingEnabled");
    expect(tips).toContain("CastShadow");
    expect(tips).toContain("20 luzes");
    expect(tips).toContain("400 peças soltas");
    expect(tips).toContain("Workspace/Cidade tem 9000 peças");
    d.streaming = true;
    expect(perfRecommendations(d).join("\n")).not.toContain("Ative Workspace.StreamingEnabled");
  });
});

describe("ferramentas de histórico e desempenho", () => {
  let root: string;
  let bridge: StudioBridge;
  let client: Client;
  let plugin: FakePlugin | null = null;

  const start = async (handlers: Record<string, FakeHandler>) => {
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, handlers);
    await plugin.hello();
    plugin.start();
  };
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: r.isError, text: (r.content as TextContent[]).map((c) => c.text).join("\n") };
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "ragb-quality-"));
    bridge = new StudioBridge({ port: 0, pollTimeoutMs: 300, defaultCallTimeoutMs: 3000 });
    await bridge.start();
    const server = createMcpServer(bridge, new ProjectStore(root));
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

  it("studio_history: undo, snapshot, restore e list", async () => {
    const received: Record<string, unknown>[] = [];
    await start({
      history: (p) => {
        received.push(p);
        switch (p.action) {
          case "undo":
            return { action: "undo", done: ["AI: construir", "AI: alterar propriedades"] };
          case "snapshot":
            return { name: "antes-da-vila", path: "Workspace/Vila", descendants: 120 };
          case "restore":
            return { restored: "Workspace/Vila", from: "antes-da-vila" };
          default:
            return { snapshots: [{ name: "antes-da-vila", origin: "Workspace/Vila", created: 1700000000, descendants: 120 }] };
        }
      },
    });
    expect((await call("studio_history", { action: "undo", steps: 2 })).text).toBe("undo: AI: construir · AI: alterar propriedades");
    expect(received[0]).toEqual({ action: "undo", steps: 2 });
    expect((await call("studio_history", { action: "snapshot", path: "Workspace/Vila", name: "antes-da-vila" })).text).toBe(
      'Snapshot "antes-da-vila" de Workspace/Vila (120 descendentes).',
    );
    expect((await call("studio_history", { action: "restore", name: "antes-da-vila" })).text).toContain("Restaurado Workspace/Vila");
    expect((await call("studio_history", { action: "list" })).text).toBe(
      "- antes-da-vila: Workspace/Vila (120 descendentes, 2023-11-14 22:13 UTC)",
    );
    expect((await call("studio_history", { action: "apagar-tudo" })).isError).toBe(true);
  });

  it("studio_summarize_place com perf acrescenta desempenho e recomendações", async () => {
    const perf = basePerf();
    perf.stats.smallShadow = 1000;
    let perfCalls = 0;
    await start({
      summarize_place: () => ({ placeName: "Teste", placeId: 1, services: {}, scripts: [] }),
      perf: () => {
        perfCalls += 1;
        return perf;
      },
    });
    const plain = await call("studio_summarize_place");
    expect(plain.text).not.toContain("Desempenho");
    expect(perfCalls).toBe(0);
    const withPerf = await call("studio_summarize_place", { perf: true });
    expect(withPerf.text).toContain("Desempenho:");
    expect(withPerf.text).toContain("desligue CastShadow");
  });

  it("escritas de script repassam o erro de sintaxe do plugin", async () => {
    await start({
      set_script_source: (p) => ({ path: p.path, className: "Script", lines: 2, created: true, syntaxError: "linha 2: Expected 'end'" }),
    });
    const r = await call("studio_set_script_source", { path: "ServerScriptService/Quebrado", source: "if true then\n" });
    expect(r.text).toContain("ServerScriptService/Quebrado (Script, 2 linhas, criado)");
    expect(r.text).toContain("ERRO DE SINTAXE linha 2");
  });
});
