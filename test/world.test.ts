import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StudioBridge } from "../src/bridge/server.js";
import type { BuildNode } from "../src/kits.js";
import { PREFABS, prefabNodes, seededRandom } from "../src/prefabs.js";
import { LIGHTING_PRESETS, lightingOps } from "../src/presets/lighting.js";
import { ProjectStore } from "../src/project/store.js";
import { createMcpServer } from "../src/server.js";
import { parseDetails, parseIds, searchAssets } from "../src/tools/assets.js";
import { FakePlugin, type FakeHandler } from "./fakePlugin.js";

const all = (nodes: BuildNode[]): BuildNode[] => nodes.flatMap((n) => [n, ...all(n.children ?? [])]);

describe("prefabs", () => {
  it("todos geram modelos com Base invisível como PrimaryPart e peças ancoradas", () => {
    for (const name of Object.keys(PREFABS)) {
      const { nodes } = prefabNodes({ name, position: [0, 0, 0], count: 1, radius: 0, scale: 1, seed: 3 });
      const model = nodes[0];
      expect(model.className, name).toBe("Model");
      expect(model.properties?.PrimaryPart).toBe("./Base");
      const base = model.children?.find((c) => c.name === "Base");
      expect(base?.properties?.Transparency, name).toBe(1);
      const parts = all(model.children ?? []).filter((n) => n.className === "Part" || n.className === "Seat");
      expect(parts.length, name).toBeGreaterThan(1);
      for (const p of parts) expect(p.properties?.Anchored, `${name}/${p.name}`).toBe(true);
      // nomes únicos entre irmãos (caminhos não ambíguos)
      const names = (model.children ?? []).map((c) => c.name);
      expect(new Set(names).size, name).toBe(names.length);
    }
  });

  it("mesma semente dá o mesmo resultado; sementes diferentes variam", () => {
    const req = { name: "arvore", position: [10, 0, 5] as [number, number, number], count: 5, radius: 40, scale: 1 };
    expect(prefabNodes({ ...req, seed: 42 })).toEqual(prefabNodes({ ...req, seed: 42 }));
    expect(JSON.stringify(prefabNodes({ ...req, seed: 42 }))).not.toBe(JSON.stringify(prefabNodes({ ...req, seed: 43 })));
  });

  it("espalha N modelos numa pasta, dentro do raio", () => {
    const { nodes, modelNames, folder } = prefabNodes({
      name: "pedra",
      position: [100, 0, -50],
      count: 20,
      radius: 30,
      scale: 1,
      seed: 9,
    });
    expect(folder).toBe("Pedras");
    expect(nodes[0].className).toBe("Folder");
    expect(modelNames).toHaveLength(20);
    for (const m of nodes[0].children ?? []) {
      const [x, , z] = m.properties?.$pivot as number[];
      expect(Math.hypot(x - 100, z + 50)).toBeLessThanOrEqual(30.01);
    }
  });

  it("cerca respeita length e prefab desconhecido dá erro claro", () => {
    const short = prefabNodes({ name: "cerca", position: [0, 0, 0], count: 1, radius: 0, scale: 1, seed: 1, length: 12 });
    const long = prefabNodes({ name: "cerca", position: [0, 0, 0], count: 1, radius: 0, scale: 1, seed: 1, length: 60 });
    const posts = (n: typeof short) => (n.nodes[0].children ?? []).filter((c) => c.name?.startsWith("Poste")).length;
    expect(posts(long)).toBeGreaterThan(posts(short));
    expect(() => prefabNodes({ name: "dragao", position: [0, 0, 0], count: 1, radius: 0, scale: 1, seed: 1 })).toThrow(
      /Disponíveis: .*arvore/,
    );
  });

  it("gerador pseudoaleatório fica em [0, 1)", () => {
    const rng = seededRandom(123);
    for (let i = 0; i < 1000; i++) {
      const v = rng();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});

describe("presets de iluminação", () => {
  it("cada preset vira set do Lighting + build com nomes próprios", () => {
    for (const name of Object.keys(LIGHTING_PRESETS)) {
      const [set, build] = lightingOps(name) as { op: string; paths?: string[]; nodes?: { name: string }[]; replaceExisting?: boolean }[];
      expect(set.op).toBe("set");
      expect(set.paths).toEqual(["Lighting"]);
      expect(build.op).toBe("build");
      expect(build.replaceExisting).toBe(true);
      expect(build.nodes?.map((n) => n.name)).toEqual(["Atmosphere", "RAGB_Cor", "RAGB_Bloom"]);
    }
    expect(() => lightingOps("arco-iris")).toThrow(/Disponíveis/);
  });
});

describe("Creator Store", () => {
  it("entende os dois formatos de id e os detalhes", () => {
    expect(parseIds({ data: [{ id: 1 }, { asset: { id: 2 } }, { id: "x" }] })).toEqual([1, 2]);
    expect(parseIds({})).toEqual([]);
    expect(
      parseDetails({ data: [{ asset: { id: 5, name: "Árvore" }, creator: { name: "Roblox" }, voting: { upVotes: 10, downVotes: 1 } }] }),
    ).toEqual([{ id: 5, name: "Árvore", creator: "Roblox", upVotes: 10, downVotes: 1 }]);
  });

  it("busca junta ids e detalhes; detalhes falhando ainda devolve ids", async () => {
    const urls: string[] = [];
    const ok = await searchAssets("arvore", 2, async (url) => {
      urls.push(url);
      if (url.includes("/marketplace/")) return { data: [{ id: 11 }, { id: 22 }, { id: 33 }] };
      return { data: [{ asset: { id: 22, name: "Pinheiro" }, creator: { name: "Ana" } }] };
    });
    expect(urls[0]).toContain("keyword=arvore");
    expect(ok).toEqual([{ id: 11 }, { id: 22, name: "Pinheiro", creator: "Ana", upVotes: undefined, downVotes: undefined }]);
    const partial = await searchAssets("x", 5, async (url) => {
      if (url.includes("/marketplace/")) return { data: [{ id: 7 }] };
      throw new Error("500");
    });
    expect(partial).toEqual([{ id: 7 }]);
  });
});

describe("ferramentas de mundo", () => {
  let root: string;
  let bridge: StudioBridge;
  let client: Client;
  let plugin: FakePlugin | null = null;
  let fetchFails = false;

  const start = async (handlers: Record<string, FakeHandler>) => {
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, handlers);
    await plugin.hello();
    plugin.start();
  };
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: r.isError, text: (r.content as { text: string }[]).map((c) => c.text).join("\n") };
  };

  beforeEach(async () => {
    fetchFails = false;
    root = await mkdtemp(join(tmpdir(), "ragb-world-"));
    bridge = new StudioBridge({ port: 0, pollTimeoutMs: 300, defaultCallTimeoutMs: 3000 });
    await bridge.start();
    const server = createMcpServer(bridge, new ProjectStore(root), {
      fetchJson: async (url) => {
        if (fetchFails) throw new Error("HTTP 403");
        if (url.includes("/marketplace/")) return { data: [{ id: 99 }] };
        return { data: [{ asset: { id: 99, name: "Casa grátis" }, creator: { name: "Fulano" }, voting: { upVotes: 3, downVotes: 0 } }] };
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

  it("studio_terrain repassa a ação e resume a geração", async () => {
    const seen: Record<string, unknown>[] = [];
    await start({
      terrain: (p) => {
        seen.push(p);
        if (p.action === "generate") return { kind: "island", columns: 4096, step: 4, minHeight: -9, maxHeight: 70, waterLevel: 12 };
        return { action: p.action };
      },
    });
    const gen = await call("studio_terrain", { action: "generate", kind: "island", position: [0, 0, 0], size: [512], seed: 3 });
    expect(gen.text).toContain("Terreno island: 4096 colunas de 4 studs, altura -9 a 70, água em 12");
    await call("studio_terrain", { action: "ball", material: "Rock", position: [0, 10, 0], size: [20] });
    expect(seen[1]).toMatchObject({ action: "ball", material: "Rock", size: [20] });
  });

  it("studio_lighting lista e aplica via batch atômico", async () => {
    let batch: Record<string, unknown> = {};
    await start({
      batch: (p) => {
        batch = p;
        return { results: [{ op: "set", ok: true }, { op: "build", ok: true }] };
      },
    });
    expect((await call("studio_lighting")).text).toContain("- entardecer: sol baixo");
    expect((await call("studio_lighting", { preset: "noite" })).text).toBe('Iluminação "noite" aplicada.');
    expect(batch.atomic).toBe(true);
    expect((await call("studio_lighting", { preset: "xyz" })).isError).toBe(true);
  });

  it("studio_prefab constrói e assenta cada modelo no chão", async () => {
    let built: Record<string, unknown> = {};
    let snapped: string[] = [];
    await start({
      build: (p) => {
        built = p;
        return { createdCount: 40, roots: ["Workspace/Arvores"] };
      },
      snap_to_ground: (p) => {
        snapped = p.paths as string[];
        return { moved: snapped.length };
      },
    });
    expect((await call("studio_prefab")).text).toContain("- casa: casa simples");
    const r = await call("studio_prefab", { name: "arvore", count: 3, position: [0, 5, 0], seed: 2 });
    expect(built.parent).toBe("Workspace");
    expect(snapped).toEqual(["Workspace/Arvores/Arvore1", "Workspace/Arvores/Arvore2", "Workspace/Arvores/Arvore3"]);
    expect(r.text).toContain("Assentados no chão: 3/3.");
  });

  it("studio_prefab repetido assenta a pasta nova (nome com sufixo), não a antiga", async () => {
    // Simula o uniqueNames do plugin: o segundo "Arvores" no mesmo pai vira "Arvores_2".
    const existing = new Set<string>();
    const snapped: string[][] = [];
    await start({
      build: (p) => {
        expect(p.uniqueNames).toBe(true);
        const roots = (p.nodes as { name: string }[]).map((n) => {
          let name = n.name;
          for (let k = 2; existing.has(name); k++) name = `${n.name}_${k}`;
          existing.add(name);
          return `${String(p.parent)}/${name}`;
        });
        return { createdCount: 3, roots };
      },
      snap_to_ground: (p) => {
        snapped.push(p.paths as string[]);
        return { moved: (p.paths as string[]).length };
      },
    });
    await call("studio_prefab", { name: "arvore", count: 2, seed: 1 });
    await call("studio_prefab", { name: "arvore", count: 2, seed: 2 });
    await call("studio_prefab", { name: "casa", position: [5, 0, 5] });
    await call("studio_prefab", { name: "casa", position: [40, 0, 5] });
    expect(snapped).toEqual([
      ["Workspace/Arvores/Arvore1", "Workspace/Arvores/Arvore2"],
      ["Workspace/Arvores_2/Arvore1", "Workspace/Arvores_2/Arvore2"],
      ["Workspace/Casa"],
      ["Workspace/Casa_2"],
    ]);
  });

  it("studio_asset busca e insere apontando scripts removidos e suspeitos", async () => {
    await start({
      insert_asset: (p) => ({
        inserted: ["Workspace/Casa"],
        removedScripts: !p.keepScripts,
        scripts: [
          { name: "Casa.Porta", class: "Script" },
          { name: "Casa.Lixo", class: "Script", suspicious: "require(id), getfenv" },
        ],
      }),
    });
    expect((await call("studio_asset", { action: "search", query: "casa" })).text).toBe("- 99: Casa grátis (por Fulano) 👍3/👎0");
    const removed = await call("studio_asset", { action: "insert", assetId: 99 });
    expect(removed.text).toContain("2 script(s) REMOVIDOS");
    expect(removed.text).toContain("⚠ suspeito: require(id), getfenv");
    const kept = await call("studio_asset", { action: "insert", assetId: 99, keepScripts: true });
    expect(kept.text).toContain("MANTIDOS");
    expect(kept.text).toContain("podem ser backdoors");
    fetchFails = true;
    const failed = await call("studio_asset", { action: "search", query: "casa" });
    expect(failed.isError).toBe(true);
    expect(failed.text).toContain("create.roblox.com/store");
  });

  it("studio_selection lê sem paths e seleciona com paths; get_output clear esvazia", async () => {
    let selected: unknown;
    await start({
      get_selection: () => [{ path: "Workspace/A", class: "Part" }],
      set_selection: (p) => {
        selected = p.paths;
        return { selected: 1 };
      },
      clear_output: () => ({ cleared: true, lastId: 12 }),
    });
    expect((await call("studio_selection")).text).toBe("Selecionadas: 1\nWorkspace/A (Part)");
    await call("studio_selection", { paths: ["Workspace/B"] });
    expect(selected).toEqual(["Workspace/B"]);
    expect((await call("studio_get_output", { clear: true })).text).toBe("Buffer do Output esvaziado (lastId=12).");
  });
});
