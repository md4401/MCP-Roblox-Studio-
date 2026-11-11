import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StudioBridge } from "../src/bridge/server.js";
import { loadKits, type BuildNode } from "../src/kits.js";
import { PREFABS } from "../src/prefabs.js";
import { LIGHTING_PRESETS } from "../src/presets/lighting.js";
import { DOC_SECTIONS, ProjectStore, ROLES } from "../src/project/store.js";
import { createMcpServer } from "../src/server.js";
import { OBBY_MAX_GAP, TEMPLATES } from "../src/templates.js";
import { FakePlugin } from "./fakePlugin.js";

const root = join(import.meta.dirname, "..");
const stylua = join(root, "node_modules", ".bin", process.platform === "win32" ? "stylua.cmd" : "stylua");

/** Caminhos de todas as instâncias criadas por um build (parent/nome/...). */
function paths(parent: string, nodes: BuildNode[], out: string[] = []): string[] {
  for (const n of nodes) {
    const p = `${parent}/${n.name ?? n.className}`;
    out.push(p);
    paths(p, n.children ?? [], out);
  }
  return out;
}
const flatten = (nodes: BuildNode[]): BuildNode[] => nodes.flatMap((n) => [n, ...flatten(n.children ?? [])]);

describe("templates", () => {
  const kits = loadKits();

  it("existem os templates esperados", () => {
    expect(Object.keys(TEMPLATES).sort()).toEqual(["arena", "corte", "limpe", "obby", "roube", "rpg", "simulador"]);
  });

  const tagged = (t: string, tag: string) =>
    t === "" ? [] : flatten(TEMPLATES[t].world.flatMap((w) => w.nodes)).filter((n) => ((n.properties?.$tags as string[]) ?? []).includes(tag));

  it("roube: 6 bases com vagas, porta, entrega, trava e placa (tags do kit roubo)", () => {
    const bases = tagged("roube", "BaseRoubo");
    expect(bases).toHaveLength(6);
    for (const base of bases) {
      const tags = flatten(base.children ?? []).flatMap((n) => (n.properties?.$tags as string[]) ?? []);
      expect(tags.filter((t) => t === "SlotRoubo")).toHaveLength(8);
      for (const tag of ["PortaBase", "EntregaBase", "TravaBase", "PlacaBase"]) expect(tags, `${base.name} ${tag}`).toContain(tag);
    }
    expect(tagged("roube", "SpawnRoubo")).toHaveLength(1);
    const kit = loadKits().get("roubo")!;
    expect(kit.options.find((o) => o.name === "BASE_TAG")!.default).toBe("BaseRoubo");
    expect(kit.options.find((o) => o.name === "SPAWN_TAG")!.default).toBe("SpawnRoubo");
    // Bases giradas para o centro: a porta fica mais perto do centro que o fundo.
    for (const base of bases) {
      const pos = (name: string) => {
        const cf = base.children!.find((c) => c.name === name)!.properties!.CFrame as number[];
        return Math.hypot(cf[0], cf[2]);
      };
      expect(pos("Porta")).toBeLessThan(pos("ParedeFundo"));
    }
  });

  it("corte: recursos com tag Recurso nos prefabs e no mapa, ovos e ponto de venda", () => {
    const t = TEMPLATES.corte;
    const resources = t.prefabs.filter((p) => p.tags?.includes("Recurso"));
    expect(resources.map((p) => p.attributes?.Recurso)).toEqual(["madeira", "madeira", "pedra"]);
    expect(new Set(t.prefabs.map((p) => p.folderName)).size).toBe(t.prefabs.length);
    expect(tagged("corte", "Recurso").length).toBeGreaterThan(0);
    expect(tagged("corte", "OvoPet").map((n) => n.properties!["@Ovo"])).toEqual(["basico", "raro"]);
    expect(tagged("corte", "PontoDeVenda")).toHaveLength(1);
  });

  it("limpe: 3 zonas em ordem, manchas em cada uma e barreiras para as zonas 2 e 3", () => {
    const zones = tagged("limpe", "ZonaLimpeza");
    expect(zones.map((z) => z.properties!["@Ordem"])).toEqual([1, 2, 3]);
    for (const zone of zones) expect(flatten(zone.children ?? []).filter((n) => n.name?.startsWith("Mancha"))).toHaveLength(10);
    expect(tagged("limpe", "BarreiraZona").map((b) => b.properties!["@Zona"])).toEqual([2, 3]);
  });

  for (const [name, t] of Object.entries(TEMPLATES)) {
    it(`${name}: kits, luz, prefabs, documentos e tarefas são válidos`, () => {
      for (const k of t.kits) {
        expect(kits.has(k.name), `kit ${k.name}`).toBe(true);
        const optionNames = kits.get(k.name)!.options.map((o) => o.name);
        for (const opt of Object.keys(k.options ?? {})) expect(optionNames, `${k.name}.${opt}`).toContain(opt);
      }
      expect(Object.keys(LIGHTING_PRESETS)).toContain(t.lighting);
      for (const p of t.prefabs) expect(Object.keys(PREFABS), `prefab ${p.name}`).toContain(p.name);
      for (const section of Object.keys(t.docs)) expect(DOC_SECTIONS as readonly string[]).toContain(section);
      const seen = new Set<string>();
      for (const task of t.tasks) {
        expect(ROLES as readonly string[]).toContain(task.role);
        for (const dep of task.dependsOn ?? []) expect(seen.has(dep), `${task.key} depende de ${dep}, que vem antes`).toBe(true);
        seen.add(task.key);
      }
      expect(t.tasks.some((task) => task.role === "tester")).toBe(true);
    });

    it(`${name}: referências do mapa apontam para instâncias criadas no mesmo build`, () => {
      for (const { parent, nodes } of t.world) {
        const created = new Set(paths(parent, nodes));
        for (const node of flatten(nodes)) {
          for (const [key, value] of Object.entries(node.properties ?? {})) {
            if ((key === "Part0" || key === "Part1") && typeof value === "string") {
              expect(created.has(value), `${node.name}.${key} -> ${value}`).toBe(true);
            }
          }
        }
        // irmãos com o mesmo nome deixariam caminhos ambíguos
        for (const node of flatten(nodes)) {
          const names = (node.children ?? []).map((c) => c.name);
          expect(new Set(names).size, `filhos de ${node.name}`).toBe(names.length);
        }
      }
    });

    it(`${name}: scripts embutidos são Luau válido`, () => {
      for (const { nodes } of t.world) {
        for (const node of flatten(nodes)) {
          if (typeof node.source !== "string") continue;
          // stylua lê da entrada padrão e falha (exit != 0) se não conseguir analisar a sintaxe.
          expect(() =>
            execFileSync(stylua, ["--syntax", "luau", "-"], { input: node.source, stdio: ["pipe", "pipe", "pipe"] }),
          ).not.toThrow();
        }
      }
    });
  }
});

describe("project_from_template", () => {
  let dir: string;
  let bridge: StudioBridge;
  let client: Client;
  let plugin: FakePlugin | null = null;
  const calls: { type: string; params: Record<string, unknown> }[] = [];
  let installed = new Set<string>();

  beforeEach(async () => {
    calls.length = 0;
    installed = new Set();
    dir = await mkdtemp(join(tmpdir(), "ragb-tpl-"));
    bridge = new StudioBridge({ port: 0, pollTimeoutMs: 300, defaultCallTimeoutMs: 5000 });
    await bridge.start();
    const record = (type: string) => (p: Record<string, unknown>) => {
      calls.push({ type, params: p });
    };
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      get_tree: (p) => {
        if (!installed.has(p.path as string)) throw new Error(`Instância não encontrada: '${String(p.path)}'`);
        return { name: "ok", class: "Folder" };
      },
      get_sources: (p) => (p.paths as string[]).map((path) => ({ path, exists: [...installed].some((root) => path.startsWith(`${root}/`)) })),
      build: (p) => {
        record("build")(p);
        for (const n of p.nodes as BuildNode[]) installed.add(`${String(p.parent)}/${n.name}`);
        return { createdCount: 3, roots: [] };
      },
      snap_to_ground: (p) => {
        record("snap")(p);
        return { moved: (p.paths as string[]).length };
      },
      batch: (p) => {
        record("batch")(p);
        return { results: [{ op: "set", ok: true }, { op: "build", ok: true }] };
      },
      terrain: (p) => {
        record("terrain")(p);
        return { kind: p.kind };
      },
    });
    await plugin.hello();
    plugin.start();
    const server = createMcpServer(bridge, new ProjectStore(dir));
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
    await rm(dir, { recursive: true, force: true });
  });

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: r.isError, text: (r.content as { text: string }[]).map((c) => c.text).join("\n") };
  };

  it("lista templates e recusa nomes desconhecidos", async () => {
    expect((await call("project_from_template")).text).toContain("- rpg: RPG de aventura");
    const bad = await call("project_from_template", { name: "corrida" });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain("Disponíveis: obby");
  });

  it("monta o obby: projeto, kits, mapa, prefabs, luz, documentos e tarefas", async () => {
    const out = await call("project_from_template", { name: "obby", projectName: "Meu Obby" });
    expect(out.isError).toBeFalsy();
    expect(out.text).toContain('Projeto "Meu Obby" criado.');
    expect(out.text).toContain("Kits: dados, checkpoints.");
    const builds = calls.filter((c) => c.type === "build").map((c) => `${String(c.params.parent)}/${(c.params.nodes as BuildNode[])[0].name}`);
    expect(builds).toContain("ServerScriptService/Dados");
    expect(builds).toContain("ServerScriptService/Checkpoints");
    expect(builds).toContain("Workspace/Obby");
    expect(builds).toContain("Workspace/Arvores");
    expect(calls.some((c) => c.type === "snap")).toBe(true);
    const batch = calls.find((c) => c.type === "batch")!;
    expect(batch.params.atomic).toBe(true);

    const ctx = (await call("project_get_context")).text;
    expect(ctx).toContain("# Projeto: Meu Obby (obby)");
    expect(ctx).toContain("Checkpoints salvam o estágio");
    expect(ctx).toContain("### Kit: Checkpoints (obby) (checkpoints)");
    const tasks = (await call("task_list")).text;
    expect(tasks).toContain("T-001 (world) Criar 3 seções temáticas");
    expect(tasks).toContain("T-004 (tester) Testar o percurso inteiro (depende de T-001, T-002, T-003)");
  });

  it("não reinstala kits já presentes e mantém o projeto existente", async () => {
    await call("project_init", { name: "Já existe", genre: "x", pitch: "y" });
    installed.add("ServerScriptService/Dados");
    installed.add("ServerScriptService/Checkpoints");
    const out = await call("project_from_template", { name: "obby" });
    expect(out.text).not.toContain("criado.");
    expect(out.text).toContain("Kits: já estavam instalados.");
  });

  it("corte espalha prefabs com tags e atributos e instala os kits do gênero", async () => {
    const out = await call("project_from_template", { name: "corte" });
    expect(out.isError).toBeFalsy();
    expect(out.text).toContain("Kits: dados, moedas, mochila, coleta, melhorias, renascimento, pets.");
    const trees = calls.find((c) => c.type === "build" && (c.params.nodes as BuildNode[])[0].name === "Arvores")!;
    const first = (trees.params.nodes as BuildNode[])[0].children![0];
    expect(first.properties!.$tags).toEqual(["Recurso"]);
    expect(first.properties!["@Recurso"]).toBe("madeira");
    const snaps = calls.filter((c) => c.type === "snap").flatMap((c) => c.params.paths as string[]);
    expect(snaps).toContain("Workspace/Pedras/Pedra1");
  });

  it("rpg gera terreno antes do mapa", async () => {
    await call("project_from_template", { name: "rpg" });
    const order = calls.map((c) => c.type);
    expect(order.indexOf("terrain")).toBeGreaterThan(-1);
    const firstWorldBuild = calls.findIndex((c) => c.type === "build" && (c.params.nodes as BuildNode[])[0].name === "RPG");
    expect(order.indexOf("terrain")).toBeLessThan(firstWorldBuild);
  });
});

describe("percurso do obby", () => {
  it("todo salto cabe no pulo de um personagem padrão", () => {
    const course = (TEMPLATES.obby.world[0].nodes[0].children ?? []).filter((n) => n.className !== "Part" || !/^Lava/.test(n.name ?? ""));
    const steps = course.map((n) => {
      const props = n.properties as { Size: number[]; Position: number[] };
      return { name: n.name, half: props.Size[0] / 2, x: props.Position[0], top: props.Position[1] + props.Size[1] / 2 };
    });
    expect(steps.length).toBe(16);
    for (let i = 1; i < steps.length; i++) {
      const gap = steps[i].x - steps[i].half - (steps[i - 1].x + steps[i - 1].half);
      const rise = steps[i].top - steps[i - 1].top;
      expect(gap, `${steps[i].name}: vão`).toBeGreaterThan(0);
      expect(gap, `${steps[i].name}: vão de ${gap} subindo ${rise}`).toBeLessThanOrEqual(rise > 0 ? OBBY_MAX_GAP.rising : OBBY_MAX_GAP.flat);
      expect(rise, `${steps[i].name}: degrau`).toBeLessThanOrEqual(3);
    }
  });

  it("a lava fica embaixo de um vão, sem encostar nas plataformas", () => {
    const children = TEMPLATES.obby.world[0].nodes[0].children ?? [];
    const lava = children.filter((n) => /^Lava/.test(n.name ?? ""));
    expect(lava.length).toBeGreaterThan(0);
    for (const l of lava) {
      const p = l.properties as { Size: number[]; Position: number[] };
      const above = children.filter((n) => !/^Lava/.test(n.name ?? "")).map((n) => n.properties as { Size: number[]; Position: number[] });
      const lavaTop = p.Position[1] + p.Size[1] / 2;
      const overlapping = above.filter(
        (a) => Math.abs(a.Position[0] - p.Position[0]) < (a.Size[0] + p.Size[0]) / 2 && a.Position[1] - a.Size[1] / 2 - lavaTop < 2,
      );
      expect(overlapping, `${l.name} encosta numa plataforma`).toEqual([]);
    }
  });
});
