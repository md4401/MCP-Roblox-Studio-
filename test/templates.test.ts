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
import { TEMPLATES } from "../src/templates.js";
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

  it("existem os quatro templates esperados", () => {
    expect(Object.keys(TEMPLATES).sort()).toEqual(["arena", "obby", "rpg", "simulador"]);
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

  it("rpg gera terreno antes do mapa", async () => {
    await call("project_from_template", { name: "rpg" });
    const order = calls.map((c) => c.type);
    expect(order.indexOf("terrain")).toBeGreaterThan(-1);
    const firstWorldBuild = calls.findIndex((c) => c.type === "build" && (c.params.nodes as BuildNode[])[0].name === "RPG");
    expect(order.indexOf("terrain")).toBeLessThan(firstWorldBuild);
  });
});
