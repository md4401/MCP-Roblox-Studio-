import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StudioBridge } from "../src/bridge/server.js";
import { ProjectStore } from "../src/project/store.js";
import { createMcpServer } from "../src/server.js";
import { fromFilePath, hashSource, planPull, readManifest, toFilePath } from "../src/sync.js";
import { FakePlugin } from "./fakePlugin.js";

type TextContent = { type: "text"; text: string };

describe("mapeamento caminho <-> arquivo", () => {
  it("usa extensões estilo Rojo e faz ida e volta", () => {
    expect(toFilePath("ServerScriptService/Loja/LojaServer", "Script")).toBe("ServerScriptService/Loja/LojaServer.server.luau");
    expect(toFilePath("StarterPlayer/StarterPlayerScripts/Hud", "LocalScript")).toBe(
      "StarterPlayer/StarterPlayerScripts/Hud.client.luau",
    );
    expect(toFilePath("ReplicatedStorage/Util", "ModuleScript")).toBe("ReplicatedStorage/Util.luau");
    for (const [path, cls] of [
      ["ServerScriptService/A/B", "Script"],
      ["ReplicatedStorage/Shared/Config", "ModuleScript"],
      ["StarterGui/HUD/Main", "LocalScript"],
    ] as const) {
      expect(fromFilePath(toFilePath(path, cls))).toEqual({ path, className: cls });
    }
  });

  it("escapa nomes que não podem virar arquivo e desfaz o escape", () => {
    const weird = 'Workspace/Porta: "A"?/Script*1/con/fim.';
    const file = toFilePath(weird, "Script");
    expect(file).not.toMatch(/[:"?*]/);
    expect(file.split("/")).toContain("%con");
    expect(fromFilePath(file)).toEqual({ path: weird, className: "Script" });
    expect(fromFilePath(toFilePath("ReplicatedStorage/100%", "ModuleScript"))!.path).toBe("ReplicatedStorage/100%");
  });

  it("nome terminado em .server/.client não muda a classe na volta do disco", () => {
    for (const cls of ["ModuleScript", "Script", "LocalScript"] as const) {
      for (const name of ["Dano.server", "Hud.client", "Dano.Server"]) {
        const path = `ReplicatedStorage/${name}`;
        expect(fromFilePath(toFilePath(path, cls))).toEqual({ path, className: cls });
      }
    }
    expect(toFilePath("ReplicatedStorage/Dano.server", "ModuleScript")).toBe("ReplicatedStorage/Dano%2Eserver.luau");
  });

  it("ignora arquivos que não são scripts ou estão na raiz", () => {
    expect(fromFilePath("README.md")).toBeNull();
    expect(fromFilePath("Solto.luau")).toBeNull();
    expect(fromFilePath("ServerScriptService/.luau")).toBeNull();
  });
});

describe("sincronização com o Studio", () => {
  let root: string;
  let scriptsDir: string;
  let bridge: StudioBridge;
  let client: Client;
  let plugin: FakePlugin;
  /** Studio de mentira: caminho -> script. */
  let studio: Map<string, { className: string; source: string; ambiguous?: boolean }>;
  let setSourcesCalls: number;
  /** Simula um lugar com scripts demais: o plugin devolve só os N primeiros e truncated = true. */
  let listLimit: number | null;

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as TextContent[]).map((c) => c.text).join("\n");
    if (result.isError) throw new Error(text);
    return JSON.parse(text);
  };
  const file = (rel: string) => join(scriptsDir, ...rel.split("/"));

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "ragb-sync-"));
    scriptsDir = join(root, "studio-src");
    setSourcesCalls = 0;
    listLimit = null;
    studio = new Map([
      ["ServerScriptService/Main", { className: "Script", source: 'print("oi")\n' }],
      ["ReplicatedStorage/Shared/Config", { className: "ModuleScript", source: "return { vida = 100 }\n" }],
      ["StarterPlayer/StarterPlayerScripts/Hud", { className: "LocalScript", source: "-- hud\n" }],
      ["Workspace/Porta/Script", { className: "Script", source: "-- duplicado\n", ambiguous: true }],
    ]);
    bridge = new StudioBridge({ port: 0, pollTimeoutMs: 300, defaultCallTimeoutMs: 5000 });
    await bridge.start();
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      list_scripts: (p) => {
        const prefix = p.root === "game" ? "" : `${String(p.root)}/`;
        const scripts = [...studio.entries()]
          .filter(([path]) => !prefix || path.startsWith(prefix))
          .map(([path, s]) => ({ path, className: s.className, source: s.source, ambiguous: s.ambiguous }));
        if (listLimit !== null && scripts.length > listLimit) {
          return { count: listLimit, truncated: true, scripts: scripts.slice(0, listLimit) };
        }
        return { count: scripts.length, truncated: false, scripts };
      },
      get_sources: (p) =>
        (p.paths as string[]).map((path) => {
          const s = studio.get(path);
          return s ? { path, exists: true, className: s.className, source: s.source } : { path, exists: false };
        }),
      set_sources: (p) => {
        setSourcesCalls += 1;
        return (p.files as { path: string; className: string; source: string }[]).map((f) => {
          const existing = studio.get(f.path);
          if (existing && existing.className !== f.className) return { path: f.path, ok: false, error: "classe diferente" };
          studio.set(f.path, { className: f.className, source: f.source });
          return { path: f.path, ok: true, created: !existing || undefined };
        });
      },
    });
    await plugin.hello();
    plugin.start();
    const server = createMcpServer(bridge, new ProjectStore(root), { scriptsDir });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    client = new Client({ name: "teste", version: "0" });
    await client.connect(a);
  });

  afterEach(async () => {
    await plugin.stop();
    await client.close();
    await bridge.stop();
    await rm(root, { recursive: true, force: true });
  });

  it("pull grava os scripts como .luau e pula caminhos ambíguos", async () => {
    const result = await call("studio_pull_scripts");
    expect(result.scripts).toBe(3);
    expect(result.updated).toBe(3);
    expect(await readFile(file("ServerScriptService/Main.server.luau"), "utf8")).toBe('print("oi")\n');
    expect(await readFile(file("ReplicatedStorage/Shared/Config.luau"), "utf8")).toBe("return { vida = 100 }\n");
    expect(existsSync(file("StarterPlayer/StarterPlayerScripts/Hud.client.luau"))).toBe(true);
    expect(result.skipped).toEqual([expect.objectContaining({ path: "Workspace/Porta/Script" })]);
    const manifest = JSON.parse(await readFile(join(scriptsDir, ".sync.json"), "utf8"));
    expect(manifest.files["ServerScriptService/Main.server.luau"].hash).toBe(hashSource('print("oi")\n'));

    const again = await call("studio_pull_scripts");
    expect(again.updated).toBe(0);
  });

  it("edição no disco -> status -> push -> Studio atualizado e status limpo", async () => {
    await call("studio_pull_scripts");
    await writeFile(file("ServerScriptService/Main.server.luau"), 'print("editado no disco")\n');

    const status = await call("studio_sync_status");
    expect(status.changedLocally).toEqual(["ServerScriptService/Main.server.luau"]);
    expect(status.clean).toBe(false);

    const dry = await call("studio_push_scripts", { dryRun: true });
    expect(dry.toSend).toEqual([{ file: "ServerScriptService/Main.server.luau", path: "ServerScriptService/Main", kind: "modified" }]);
    expect(setSourcesCalls).toBe(0);

    const push = await call("studio_push_scripts");
    expect(push.sent).toBe(1);
    expect(studio.get("ServerScriptService/Main")!.source).toBe('print("editado no disco")\n');
    expect((await call("studio_sync_status")).clean).toBe(true);
  });

  it("mudança no Studio aparece no status e o pull atualiza o arquivo", async () => {
    await call("studio_pull_scripts");
    studio.get("ReplicatedStorage/Shared/Config")!.source = "return { vida = 200 }\n";
    expect((await call("studio_sync_status")).changedInStudio).toEqual(["ReplicatedStorage/Shared/Config.luau"]);
    const pull = await call("studio_pull_scripts");
    expect(pull.updatedFiles).toEqual(["ReplicatedStorage/Shared/Config.luau"]);
    expect(await readFile(file("ReplicatedStorage/Shared/Config.luau"), "utf8")).toBe("return { vida = 200 }\n");
  });

  it("edição dos dois lados é conflito: push e pull não sobrescrevem sem force", async () => {
    await call("studio_pull_scripts");
    await writeFile(file("ServerScriptService/Main.server.luau"), "-- disco\n");
    studio.get("ServerScriptService/Main")!.source = "-- studio\n";

    expect((await call("studio_sync_status")).conflicts).toEqual(["ServerScriptService/Main.server.luau"]);

    const push = await call("studio_push_scripts");
    expect(push.sent).toBe(0);
    expect(push.conflicts[0]).toMatchObject({ path: "ServerScriptService/Main", reason: expect.stringMatching(/mudou no Studio/) });
    expect(studio.get("ServerScriptService/Main")!.source).toBe("-- studio\n");

    const pull = await call("studio_pull_scripts");
    expect(pull.conflicts).toEqual([{ rel: "ServerScriptService/Main.server.luau", path: "ServerScriptService/Main" }]);
    expect(await readFile(file("ServerScriptService/Main.server.luau"), "utf8")).toBe("-- disco\n");

    const forced = await call("studio_push_scripts", { force: true });
    expect(forced.sent).toBe(1);
    expect(studio.get("ServerScriptService/Main")!.source).toBe("-- disco\n");
  });

  it("arquivo novo no disco cria o script (com pastas) no Studio", async () => {
    await call("studio_pull_scripts");
    await mkdir(file("ServerScriptService/Combate"), { recursive: true });
    await writeFile(file("ServerScriptService/Combate/Dano.luau"), "return {}\n");
    expect((await call("studio_sync_status")).newLocal).toEqual(["ServerScriptService/Combate/Dano.luau"]);
    const push = await call("studio_push_scripts");
    expect(push.toSend[0]).toMatchObject({ path: "ServerScriptService/Combate/Dano", kind: "added" });
    expect(studio.get("ServerScriptService/Combate/Dano")).toEqual({ className: "ModuleScript", source: "return {}\n" });
  });

  it("script apagado no Studio: remove o arquivo não editado e mantém o editado", async () => {
    await call("studio_pull_scripts");
    await writeFile(file("ReplicatedStorage/Shared/Config.luau"), "-- editado\n");
    studio.delete("ServerScriptService/Main");
    studio.delete("ReplicatedStorage/Shared/Config");
    const pull = await call("studio_pull_scripts");
    expect(pull.removed).toEqual(["ServerScriptService/Main.server.luau"]);
    expect(pull.deletedInStudioButEditedLocally).toEqual(["ReplicatedStorage/Shared/Config.luau"]);
    expect(existsSync(file("ServerScriptService/Main.server.luau"))).toBe(false);
    expect(existsSync(file("ReplicatedStorage/Shared/Config.luau"))).toBe(true);
  });

  it("pull parcial não apaga arquivos de fora do root", async () => {
    await call("studio_pull_scripts");
    const partial = await call("studio_pull_scripts", { root: "ServerScriptService" });
    expect(partial.scripts).toBe(1);
    expect(partial.removed).toBeUndefined();
    expect(existsSync(file("ReplicatedStorage/Shared/Config.luau"))).toBe(true);
  });

  it("arquivo apagado no disco só é listado, nada é apagado no Studio", async () => {
    await call("studio_pull_scripts");
    await rm(file("StarterPlayer/StarterPlayerScripts/Hud.client.luau"));
    const push = await call("studio_push_scripts");
    expect(push.deletedLocally).toEqual(["StarterPlayer/StarterPlayerScripts/Hud"]);
    expect(studio.has("StarterPlayer/StarterPlayerScripts/Hud")).toBe(true);
  });

  it("quebras de linha CRLF do editor não contam como mudança", async () => {
    await call("studio_pull_scripts");
    await writeFile(file("ReplicatedStorage/Shared/Config.luau"), "return { vida = 100 }\r\n");
    expect((await call("studio_sync_status")).clean).toBe(true);
  });

  it("arquivo com classe diferente da do Studio falha sem afetar os outros", async () => {
    await call("studio_pull_scripts");
    await rm(file("ServerScriptService/Main.server.luau"));
    await writeFile(file("ServerScriptService/Main.client.luau"), "-- virou LocalScript\n");
    await writeFile(file("ReplicatedStorage/Shared/Config.luau"), "return {}\n");
    const push = await call("studio_push_scripts", { force: true });
    expect(push.failed).toEqual([{ file: "ServerScriptService/Main.client.luau", error: "classe diferente" }]);
    expect(push.sent).toBe(1);
    expect(studio.get("ReplicatedStorage/Shared/Config")!.source).toBe("return {}\n");
  });

  it("lista truncada pelo plugin não apaga arquivos nem acusa scripts apagados", async () => {
    await call("studio_pull_scripts");
    listLimit = 1; // só o primeiro script volta; os outros "somem" da lista
    const pull = await call("studio_pull_scripts");
    expect(pull.truncated).toBe(true);
    expect(pull.removed).toBeUndefined();
    expect(pull.truncatedHint).toMatch(/nenhum arquivo foi removido/);
    expect(existsSync(file("ReplicatedStorage/Shared/Config.luau"))).toBe(true);
    expect(existsSync(file("StarterPlayer/StarterPlayerScripts/Hud.client.luau"))).toBe(true);
    const status = await call("studio_sync_status");
    expect(status.deletedInStudio).toBeUndefined();
    expect(status.clean).toBe(false);
  });

  it("script ambíguo que já estava no manifesto não aparece como apagado no Studio", async () => {
    studio.set("Workspace/Porta/Script", { className: "Script", source: "-- duplicado\n" });
    await call("studio_pull_scripts");
    studio.set("Workspace/Porta/Script", { className: "Script", source: "-- duplicado\n", ambiguous: true });
    const status = await call("studio_sync_status");
    expect(status.deletedInStudio).toBeUndefined();
    expect(status.notCompared).toEqual(["Workspace/Porta/Script.server.luau"]);
  });

  it("renomeação só de maiúsculas no Studio troca o arquivo sem perder o código", async () => {
    await call("studio_pull_scripts");
    const old = studio.get("ReplicatedStorage/Shared/Config")!;
    studio.delete("ReplicatedStorage/Shared/Config");
    studio.set("ReplicatedStorage/Shared/config", old);
    const pull = await call("studio_pull_scripts");
    expect(pull.conflicts).toBeUndefined();
    expect(pull.removed).toEqual(["ReplicatedStorage/Shared/Config.luau"]);
    expect(await readFile(file("ReplicatedStorage/Shared/config.luau"), "utf8")).toBe("return { vida = 100 }\n");
    const manifest = await readManifest(scriptsDir);
    expect(Object.keys(manifest.files)).toContain("ReplicatedStorage/Shared/config.luau");
    expect(Object.keys(manifest.files)).not.toContain("ReplicatedStorage/Shared/Config.luau");
  });

  it("no plano, a entrada do manifesto é achada ignorando maiúsculas (disco do Windows/macOS)", async () => {
    // Simula um disco que ignora maiúsculas: o arquivo antigo "Config.luau" é lido como "config.luau".
    await mkdir(file("ReplicatedStorage/Shared"), { recursive: true });
    await writeFile(file("ReplicatedStorage/Shared/config.luau"), "return { vida = 100 }\n");
    const manifest = {
      version: 1 as const,
      updatedAt: "",
      files: {
        "ReplicatedStorage/Shared/Config.luau": {
          path: "ReplicatedStorage/Shared/Config",
          className: "ModuleScript" as const,
          hash: hashSource("return { vida = 100 }\n"),
        },
      },
    };
    const plan = await planPull(scriptsDir, manifest, [
      { path: "ReplicatedStorage/Shared/config", className: "ModuleScript", source: "return { vida = 200 }\n" },
    ], false);
    expect(plan.conflicts).toEqual([]);
    expect(plan.write.map((w) => w.rel)).toEqual(["ReplicatedStorage/Shared/config.luau"]);
  });

  it("manifesto corrompido é um erro claro, não um primeiro pull silencioso", async () => {
    await call("studio_pull_scripts");
    await writeFile(join(scriptsDir, ".sync.json"), "{ quebrado");
    await expect(call("studio_sync_status")).rejects.toThrow(/corrompido/);
    await expect(call("studio_push_scripts")).rejects.toThrow(/corrompido/);
  });
});
