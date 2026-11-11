import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StudioBridge } from "../src/bridge/server.js";
import {
  EFFECTS_HELP,
  LIMITS,
  behaviorProperties,
  beamNodes,
  customizeComponents,
  effectNodes,
  getEffect,
  luauCatalog,
  normalizeTexture,
  scaleValue,
  toLuau,
} from "../src/effects.js";
import { CATEGORIES, COMPONENT_CLASSES, EFFECTS, PLACEMENTS, PROP_TYPES } from "../src/presets/effects.js";
import { ProjectStore } from "../src/project/store.js";
import { createMcpServer } from "../src/server.js";
import { HELP_TOPICS } from "../src/tools/help.js";
import { FakePlugin, type FakeHandler } from "./fakePlugin.js";

const root = join(import.meta.dirname, "..");
const kitDir = join(root, "kits", "efeitos");
const read = (file: string) => readFileSync(join(kitDir, file), "utf8");

describe("catálogo de efeitos", () => {
  const entries = Object.entries(EFFECTS);

  it("tem a variedade prometida, com categorias e posições válidas", () => {
    expect(entries.length).toBeGreaterThanOrEqual(40);
    for (const [name, def] of entries) {
      expect(name, name).toMatch(/^[a-z_]+$/);
      expect(CATEGORIES, `${name}: categoria`).toContain(def.category);
      expect(PLACEMENTS, `${name}: posição`).toContain(def.placement);
      expect(def.description.length, `${name}: descrição`).toBeGreaterThan(15);
      expect(def.color, `${name}: cor`).toMatch(/^#[0-9a-fA-F]{6}$/);
      if (def.color2) expect(def.color2, `${name}: cor2`).toMatch(/^#[0-9a-fA-F]{6}$/);
    }
    // Cada pedido do usuário está coberto.
    const byCategory = (c: string) => entries.filter(([, d]) => d.category === c).length;
    for (const c of ["particulas", "aura", "trilha", "raio", "luz", "clima", "animacao", "tela", "interface"]) {
      expect(byCategory(c), c).toBeGreaterThan(0);
    }
    expect(byCategory("aura")).toBeGreaterThanOrEqual(6);
    expect(byCategory("trilha")).toBeGreaterThanOrEqual(5);
    expect(byCategory("clima")).toBeGreaterThanOrEqual(6);
  });

  it("só usa classes, propriedades e tipos conhecidos, dentro dos limites", () => {
    for (const [name, def] of entries) {
      for (const comp of def.components ?? []) {
        expect(COMPONENT_CLASSES, `${name}: ${comp.className}`).toContain(comp.className);
        const tipos = PROP_TYPES[comp.className];
        for (const key of Object.keys(comp.properties)) expect(tipos, `${name}.${comp.name}.${key} sem tipo`).toHaveProperty(key);
        for (const key of comp.scaled ?? []) expect(tipos, `${name}: escalar ${key}`).toHaveProperty(key);
        if (comp.className === "ParticleEmitter") {
          expect(Number(comp.properties.Rate), `${name}: Rate`).toBeLessThanOrEqual(LIMITS.rate);
          const life = comp.properties.Lifetime as number[];
          expect(life[1], `${name}: Lifetime`).toBeLessThanOrEqual(LIMITS.lifetime);
          const texture = comp.properties.Texture as string;
          expect(texture, `${name}: textura`).toMatch(/^rbxasset:\/\/textures\/particles\/[a-z_]+\.dds$/);
        }
        if (comp.className === "Trail" || comp.className === "Beam") expect(JSON.stringify(comp.properties)).toContain("$c1");
      }
      expect((def.components ?? []).length, `${name}: componentes`).toBeLessThanOrEqual(LIMITS.components);
    }
  });

  it("cada posição tem o que precisa (componentes, tag, API ou área)", () => {
    for (const [name, def] of entries) {
      if (def.placement === "comportamento") {
        expect(def.behavior?.tag, name).toBeTruthy();
        expect(def.components, name).toBeUndefined();
      } else if (def.placement === "runtime") {
        expect(def.api, name).toMatch(/^Efeitos\./);
      } else {
        expect(def.components?.length, `${name}: sem componentes`).toBeGreaterThan(0);
      }
      if (def.placement === "area") expect(def.area, name).toBeTruthy();
      if (def.placement === "trilha") expect(def.components!.every((c) => c.className === "Trail"), name).toBe(true);
      if (def.placement === "raio") expect(def.components!.every((c) => c.className === "Beam"), name).toBe(true);
      if (def.placement === "corpo") expect(def.components!.some((c) => c.className === "ParticleEmitter"), name).toBe(true);
    }
  });
});

describe("effectNodes", () => {
  const emitterOf = (nodes: ReturnType<typeof effectNodes>) => nodes.nodes[0].children!.find((c) => c.className === "ParticleEmitter")!;

  it("cria o Attachment com os componentes e as cores padrão do catálogo", () => {
    const r = effectNodes({ effect: "fogo" });
    expect(r.nodes).toHaveLength(1);
    expect(r.nodes[0].className).toBe("Attachment");
    expect(r.nodes[0].name).toBe("Efeito_fogo");
    const props = emitterOf(r).properties!;
    expect(props.Color).toEqual([
      [0, "#ff9a1f"],
      [1, "#d62700"],
    ]);
    expect(r.nodes[0].children!.some((c) => c.className === "PointLight")).toBe(true);
    expect(r.emitters).toBe(1);
    expect(r.totalRate).toBe(40);
  });

  it("recolore, escala, ajusta a intensidade, a vida e a textura, e tira a luz", () => {
    const r = effectNodes({ effect: "fogo", color: "#00ff00", color2: "#003300", scale: 2, intensity: 0.5, lifetime: 2, texture: "123456", light: false, name: "Chama Azul!" });
    expect(r.nodes[0].name).toBe("Efeito_ChamaAzul");
    const p = emitterOf(r).properties!;
    expect(p.Color).toEqual([
      [0, "#00ff00"],
      [1, "#003300"],
    ]);
    expect(p.Rate).toBe(20);
    expect(p.Lifetime).toEqual([1.6, 2]);
    expect(p.Texture).toBe("rbxassetid://123456");
    expect(p.Size).toEqual([
      [0, 5],
      [1, 0.4],
    ]);
    expect(p.Speed).toEqual([4, 8]);
    expect(r.nodes[0].children!.some((c) => c.className === "PointLight")).toBe(false);
  });

  it("limita a taxa e valida os parâmetros", () => {
    expect(emitterOf(effectNodes({ effect: "chuva", intensity: 10 })).properties!.Rate).toBe(LIMITS.rate);
    expect(() => effectNodes({ effect: "fogo", color: "vermelho" })).toThrow(/#RRGGBB/);
    expect(() => effectNodes({ effect: "fogo", scale: 100 })).toThrow(/scale/);
    expect(() => effectNodes({ effect: "fogo", intensity: -1 })).toThrow(/intensity/);
    expect(() => effectNodes({ effect: "fogo", lifetime: 100 })).toThrow(/lifetime/);
    expect(() => effectNodes({ effect: "fogo", texture: "http://x" })).toThrow(/texture/);
    expect(() => getEffect("inexistente")).toThrow(/Disponíveis/);
  });

  it("rajadas repetem no mapa; tela/interface e animação não viram nós", () => {
    expect(emitterOf(effectNodes({ effect: "explosao" })).properties!.Rate).toBe(16);
    expect(() => effectNodes({ effect: "flash" })).toThrow(/execução/);
    expect(() => effectNodes({ effect: "girar" })).toThrow(/animação por tag/);
  });

  it("trilha: dois Attachments e o Trail ligado a eles por caminho relativo", () => {
    const r = effectNodes({ effect: "trilha_neon", name: "N" }, { size: [2, 2, 1] });
    expect(r.nodes.map((n) => n.name)).toEqual(["Efeito_N_A", "Efeito_N_B"]);
    const trail = r.nodes[0].children![0];
    expect(trail.className).toBe("Trail");
    expect(trail.properties!.Attachment0).toBe("./../Efeito_N_A");
    expect(trail.properties!.Attachment1).toBe("./../Efeito_N_B");
    const [a, b] = [r.nodes[0].properties!.Position as number[], r.nodes[1].properties!.Position as number[]];
    expect(a[1]).toBeCloseTo(-b[1], 5);
  });

  it("contorno e escudo vão direto no alvo", () => {
    const r = effectNodes({ effect: "contorno", color: "#ff0000" });
    expect(r.nodes).toHaveLength(0);
    expect(r.onTarget[0].className).toBe("Highlight");
    expect(r.onTarget[0].properties!.FillColor).toBe("#ff0000");
    expect(effectNodes({ effect: "escudo" }).onTarget[0].className).toBe("ForceField");
  });

  it("raio: ponta B e Beam apontando para ela; animação devolve tag e atributos", () => {
    const b = beamNodes({ effect: "laser" }, "Workspace/B");
    expect(b.end[0].name).toBe("Efeito_laser_B");
    expect(b.start[0].children![0].properties!.Attachment1).toBe("Workspace/B/Efeito_laser_B");
    expect(b.start[0].children![0].properties!.Attachment0).toBe("./../Efeito_laser_A");
    expect(() => beamNodes({ effect: "fogo" }, "Workspace/B")).toThrow(/não é um raio/);
    expect(behaviorProperties("girar", { Velocidade: 200 })).toEqual({ $tags: ["Girar"], "@Velocidade": 200, "@Eixo": "Y" });
    expect(() => behaviorProperties("fogo")).toThrow(/animação/);
  });

  it("aura de corpo tem luz e cilindro; escalar sequências e textura", () => {
    const comps = customizeComponents(getEffect("aura_fogo"), { effect: "aura_fogo" });
    expect(comps.map((c) => c.className)).toEqual(["ParticleEmitter", "PointLight"]);
    expect(scaleValue([[0, 1], [1, 0.5]], 2)).toEqual([[0, 2], [1, 1]]);
    expect(scaleValue([1, 2, 3], 2)).toEqual([2, 4, 6]);
    expect(normalizeTexture("rbxassetid://99")).toBe("rbxassetid://99");
  });
});

describe("kit efeitos (Luau gerado e contrato)", () => {
  it("Catalogo.luau é exatamente o que o gerador produz (formatado pelo StyLua)", () => {
    const stylua = join(root, "node_modules", ".bin", process.platform === "win32" ? "stylua.cmd" : "stylua");
    expect(existsSync(stylua), "StyLua instalado").toBe(true);
    const formatted = execFileSync(stylua, ["--stdin-filepath", "kits/efeitos/Catalogo.luau", "-"], { cwd: root, input: luauCatalog(), encoding: "utf8" });
    expect(read("Catalogo.luau"), 'rode "npm run build && npm run gen-effects"').toBe(formatted);
  });

  it("o literal Luau escapa texto e usa chaves válidas", () => {
    expect(toLuau({ a: 1, "b-c": "x\"y", d: [1, 2] })).toContain('["b-c"] = "x\\"y"');
    expect(toLuau([1, "a"])).toBe('{ 1, "a" }');
  });

  it("toda função e atributo documentados existem no módulo Luau", () => {
    const efeitos = read("Efeitos.luau");
    const documented = [...EFFECTS_HELP.matchAll(/Efeitos\.(?:(Tela|Interface)\.)?([A-Z][A-Za-z]+)\(/g)].map((m) => ({ group: m[1], name: m[2] }));
    expect(documented.length).toBeGreaterThan(8);
    for (const { group, name } of documented) {
      const pattern = group ? `function ${group}.${name}(` : `function Efeitos.${name}(`;
      expect(efeitos, `Efeitos${group ? "." + group : ""}.${name}`).toContain(pattern);
    }
    for (const fn of ["Tocar", "Anexar", "Raio", "Anel", "Numero", "Aura", "Trilha", "Clima", "TelaPara", "TelaParaTodos"]) expect(efeitos).toContain(`function Efeitos.${fn}(`);
    // Cada efeito de tela/interface do catálogo aponta para uma função que existe.
    for (const [name, def] of Object.entries(EFFECTS)) {
      if (def.placement !== "runtime" || !def.api) continue;
      const m = /^Efeitos\.(?:(Tela|Interface)\.)?([A-Za-z]+)\(/.exec(def.api);
      expect(m, `${name}: api`).toBeTruthy();
      expect(efeitos, `${name}: ${def.api}`).toContain(`function ${m![1] ? `${m![1]}.` : "Efeitos."}${m![2]}(`);
    }
  });

  it("o cliente anima exatamente as tags do catálogo e só aceita nomes permitidos", () => {
    const client = read("EfeitosClient.client.luau");
    const tags = Object.values(EFFECTS).filter((d) => d.behavior).map((d) => d.behavior!.tag);
    expect(tags.length).toBe(5);
    for (const tag of tags) {
      expect(client, tag).toContain(`"${tag}"`);
      expect(client, tag).toContain(`${tag} = function`);
    }
    for (const nome of ["Flash", "Vinheta", "Tremer", "Borrar", "NivelAcima", "Confete", "Aviso"]) expect(client).toContain(`${nome} = Efeitos.`);
    for (const [name, def] of Object.entries(EFFECTS)) {
      if (def.placement === "comportamento") for (const key of Object.keys(def.behavior!.attributes)) expect(client, `${name}: @${key}`).toContain(`"${key}"`);
    }
  });

  it("as ligações automáticas apontam para eventos que existem nos outros kits", () => {
    const server = read("EfeitosServer.server.luau");
    const links = [...server.matchAll(/ligar\("(\w+)", "(\w+)"/g)].map((m) => [m[1], m[2]]);
    expect(links.length).toBeGreaterThanOrEqual(12);
    const folders: Record<string, string> = { Combate: "combate", Niveis: "niveis", Coleta: "coleta", Inventario: "inventario", Loja: "loja", Melhorias: "melhorias", Roubo: "roubo", Missoes: "missoes", Conquistas: "conquistas", Renascimento: "renascimento", Pets: "pets", Limpeza: "limpeza", Mochila: "mochila", Rodadas: "rodadas" };
    for (const [pasta, evento] of links) {
      const kit = JSON.parse(readFileSync(join(root, "kits", folders[pasta], "kit.json"), "utf8")) as { install: { parent: string; nodes: { name: string; children?: { className: string; name: string }[] }[] }[] };
      const found = kit.install.some((t) => t.parent === "ServerScriptService" && t.nodes.some((n) => n.name === pasta && n.children?.some((c) => c.className === "BindableEvent" && c.name === evento)));
      expect(found, `${pasta}/${evento}`).toBe(true);
    }
    // Os efeitos escolhidos nas opções existem no catálogo e são do tipo certo.
    const config = read("Config.luau");
    for (const m of config.matchAll(/Config\.(EFEITO_\w+) = "(\w+)"/g)) expect(EFFECTS[m[2]], m[1]).toBeTruthy();
    const aura = /AURA_PADRAO = "(\w*)"/.exec(config)![1];
    expect(aura === "" || EFFECTS[aura]?.placement === "corpo").toBe(true);
  });

  it("o plugin tem os handlers e as propriedades novas", () => {
    const plugin = readFileSync(join(root, "plugin", "RobloxAIGameBuilder.server.luau"), "utf8");
    expect(plugin).toContain("handlers.effect_anchor = function");
    expect(plugin).toContain("handlers.effect_preview = function");
    for (const cls of ["Trail", "Beam", "Highlight", "BloomEffect", "Atmosphere"]) expect(plugin, cls).toContain(`"${cls}"`);
    expect(plugin).toContain('"EmissionDirection"');
  });
});

describe("studio_effect (ferramenta)", () => {
  let dir: string;
  let bridge: StudioBridge;
  let client: Client;
  let plugin: FakePlugin | null = null;
  let calls: { type: string; params: Record<string, unknown> }[] = [];
  let kitInstalled = false;

  const rec = (type: string, result: unknown): FakeHandler => (params) => {
    calls.push({ type, params });
    return typeof result === "function" ? (result as (p: Record<string, unknown>) => unknown)(params) : result;
  };

  beforeEach(async () => {
    calls = [];
    kitInstalled = false;
    dir = await mkdtemp(join(tmpdir(), "ragb-fx-"));
    bridge = new StudioBridge({ port: 0, pollTimeoutMs: 300, defaultCallTimeoutMs: 3000 });
    await bridge.start();
    const server = createMcpServer(bridge, new ProjectStore(dir));
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    client = new Client({ name: "teste", version: "0" });
    await client.connect(a);
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      effect_anchor: rec("anchor", { path: "Workspace/Tocha/Cabo", className: "Part", size: [1, 6, 1] }),
      build: rec("build", (p: Record<string, unknown>) => {
        if (p.parent === "ReplicatedStorage" || p.parent === "ServerScriptService") kitInstalled = true;
        return { createdCount: 3, roots: [`${String(p.parent)}/${String((p.nodes as { name: string }[])[0].name)}`], errors: [] };
      }),
      get_tree: () => {
        if (!kitInstalled) throw new Error("Instância não encontrada: ReplicatedStorage/Efeitos");
        return {};
      },
      get_sources: (p: Record<string, unknown>) => (p.paths as string[]).map((path) => ({ path, exists: kitInstalled })),
      set_properties: rec("set", [{ path: "x", applied: [] }]),
      effect_preview: rec("preview", { emitters: 2, trails: 0, beams: 0, lights: 1, count: 30 }),
      delete_instance: rec("delete", { deleted: [] }),
    });
    await plugin.hello();
    plugin.start();
  });

  afterEach(async () => {
    await plugin?.stop();
    await client.close();
    await bridge.stop();
    await rm(dir, { recursive: true, force: true });
  });

  const run = async (args: Record<string, unknown>) => {
    const r = await client.callTool({ name: "studio_effect", arguments: args });
    return { isError: r.isError === true, text: (r.content as { text: string }[]).map((c) => c.text).join("\n") };
  };

  it("list mostra o catálogo por categoria e rejeita categoria inválida", async () => {
    const all = await run({ action: "list" });
    expect(all.text).toContain("aura_fogo");
    expect(all.text).toContain("Efeitos.Tela.Flash");
    const clima = await run({ action: "list", category: "clima" });
    expect(clima.text).toContain("chuva");
    expect(clima.text).not.toContain("aura_fogo");
    expect((await run({ action: "list", category: "nada" })).isError).toBe(true);
  });

  it("add em um alvo prende na peça escolhida pelo plugin", async () => {
    const r = await run({ action: "add", effect: "fogo", target: "Workspace/Tocha", color: "#00aaff" });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Workspace/Tocha/Cabo");
    expect(calls.map((c) => c.type)).toEqual(["anchor", "build"]);
    const build = calls[1].params as { parent: string; nodes: { name: string; children: { properties: { Color?: unknown } }[] }[] };
    expect(build.parent).toBe("Workspace/Tocha/Cabo");
    expect(build.nodes[0].name).toBe("Efeito_fogo");
    expect(JSON.stringify(build.nodes[0].children[0].properties.Color)).toContain("#00aaff");
  });

  it("add em uma posição cria a âncora invisível; clima usa o tamanho pedido", async () => {
    await run({ action: "add", effect: "chuva", position: [0, 60, 0], size: [200, 1, 200] });
    const first = calls[0].params as { parent: string; nodes: { name: string; properties: Record<string, unknown> }[] };
    expect(first.parent).toBe("Workspace");
    expect(first.nodes[0].name).toBe("Efeito_chuva_Ancora");
    expect(first.nodes[0].properties).toMatchObject({ Anchored: true, Transparency: 1, CanCollide: false, Size: [200, 1, 200], Position: [0, 60, 0] });
    expect(calls[1].type).toBe("build");
  });

  it("add sem alvo nem posição, efeito inexistente e efeito só de jogo viram erros claros", async () => {
    expect((await run({ action: "add", effect: "fogo" })).text).toContain("target");
    expect((await run({ action: "add", effect: "naoexiste", position: [0, 0, 0] })).text).toContain("Disponíveis");
    const runtime = await run({ action: "add", effect: "flash", position: [0, 0, 0] });
    expect(runtime.isError).toBe(true);
    expect(runtime.text).toContain("Efeitos.Tela.Flash");
  });

  it("highlight vai direto no alvo; raio cria a ponta e depois o Beam", async () => {
    await run({ action: "add", effect: "contorno", target: "Workspace/Bau" });
    expect(calls.at(-1)!.type).toBe("build");
    expect((calls.at(-1)!.params as { parent: string }).parent).toBe("Workspace/Bau");
    calls = [];
    await run({ action: "add", effect: "laser", position: [0, 5, 0], position2: [10, 5, 0] });
    const builds = calls.filter((c) => c.type === "build").map((c) => c.params as { parent: string; nodes: { name: string }[] });
    expect(builds.map((b) => b.nodes[0].name)).toEqual(["Efeito_laser_Ancora", "Efeito_laser_Fim_Ancora", "Efeito_laser_B", "Efeito_laser_A"]);
  });

  it("aura para jogadores instala o kit e grava o atributo padrão", async () => {
    const r = await run({ action: "add", effect: "aura_luz", forPlayers: true });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Instalei o kit efeitos");
    expect(calls.some((c) => c.type === "build" && c.params.parent === "ReplicatedStorage")).toBe(true);
    const set = calls.find((c) => c.type === "set")!;
    expect(set.params).toEqual({ paths: ["ReplicatedStorage/Efeitos"], properties: { "@AuraPadrao": "aura_luz" } });
    // Com o kit já instalado não instala de novo.
    calls = [];
    await run({ action: "add", effect: "trilha_neon", forPlayers: true });
    expect(calls.filter((c) => c.type === "build")).toHaveLength(0);
    expect((calls.find((c) => c.type === "set")!.params as { properties: object }).properties).toEqual({ "@TrilhaPadrao": "trilha_neon" });
  });

  it("animação por tag aplica tag e atributos no alvo", async () => {
    await run({ action: "add", effect: "flutuar", target: "Workspace/Cristal", settings: { Altura: 4 } });
    const set = calls.find((c) => c.type === "set")!;
    expect(set.params).toEqual({ paths: ["Workspace/Cristal"], properties: { $tags: ["Flutuar"], "@Altura": 4, "@Velocidade": 1 } });
  });

  it("preview e remove falam com o plugin", async () => {
    const p = await run({ action: "preview", target: "Workspace/Tocha/Cabo", count: 30 });
    expect(p.text).toContain("2 emissor");
    expect(calls.at(-1)).toMatchObject({ type: "preview", params: { path: "Workspace/Tocha/Cabo", count: 30 } });
    expect((await run({ action: "preview" })).text).toContain("target");
    await run({ action: "remove", target: "Workspace/Tocha/Cabo", effect: "fogo" });
    expect((calls.at(-1)!.params as { paths: string[] }).paths).toContain("Workspace/Tocha/Cabo/Efeito_fogo");
    await run({ action: "remove", target: "Workspace/Efeito_chuva_Ancora" });
    expect((calls.at(-1)!.params as { paths: string[] }).paths).toEqual(["Workspace/Efeito_chuva_Ancora"]);
  });

  it("o tópico de ajuda existe e o catálogo aparece nele", () => {
    expect(HELP_TOPICS.efeitos).toContain("studio_effect");
    for (const name of Object.keys(EFFECTS)) expect(HELP_TOPICS.efeitos, name).toContain(name);
  });
});
