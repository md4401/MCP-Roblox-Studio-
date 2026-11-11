import { mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StudioBridge } from "../src/bridge/server.js";
import { KIT_NAME_ATTRIBUTE, KIT_VERSION_ATTRIBUTE, kitScripts, loadKits, planKit, readOptionLiterals, type BuildNode } from "../src/kits.js";
import { ProjectStore } from "../src/project/store.js";
import { createMcpServer } from "../src/server.js";
import { FakePlugin } from "./fakePlugin.js";

const kits = loadKits();
const kitFile = (kit: string, file: string) => readFileSync(join(import.meta.dirname, "..", "kits", kit, file), "utf8");
const find = (nodes: BuildNode[], name: string): BuildNode | undefined => {
  for (const node of nodes) {
    if (node.name === name) return node;
    const inside = find(node.children ?? [], name);
    if (inside) return inside;
  }
  return undefined;
};

describe("plano de instalação de um kit (planKit)", () => {
  const loja = kits.get("loja")!;
  const moedas = kits.get("moedas")!;

  it("todo kit tem versão, e os módulos de conteúdo do jogo estão marcados", () => {
    for (const kit of kits.values()) expect(Number.isInteger(kit.version) && kit.version >= 1, kit.name).toBe(true);
    const content = [...kits.values()].flatMap((kit) => kitScripts(kit).filter((s) => s.content).map((s) => s.path)).sort();
    expect(content).toEqual(
      [
        "ReplicatedStorage/Conquistas/Lista",
        "ReplicatedStorage/Dialogos/Dialogos",
        "ReplicatedStorage/Habilidades/Catalogo",
        "ReplicatedStorage/Inventario/Itens",
        "ReplicatedStorage/Loja/Catalog",
        "ReplicatedStorage/Melhorias/Catalogo",
        "ReplicatedStorage/Missoes/Missoes",
        "ReplicatedStorage/Mochila/Precos",
        "ReplicatedStorage/Pets/Catalogo",
        "ReplicatedStorage/Roubo/Itens",
      ].sort(),
    );
    // O catálogo de efeitos é gerado (npm run gen-effects): reinstalar tem de trocar.
    expect(kitScripts(kits.get("efeitos")!).every((s) => !s.content)).toBe(true);
  });

  it("instalação nova: fontes do kit, opções padrão e a pasta marcada com o kit e a versão", () => {
    const plan = planKit(loja);
    expect(plan.keptContent).toEqual([]);
    expect(plan.keptOptions).toEqual([]);
    for (const target of plan.targets) {
      for (const node of target.nodes) {
        expect(node.properties).toMatchObject({ [`@${KIT_NAME_ATTRIBUTE}`]: "loja", [`@${KIT_VERSION_ATTRIBUTE}`]: loja.version });
      }
    }
    expect(find(plan.targets.flatMap((t) => t.nodes), "Catalog")!.source).toBe(kitFile("loja", "Catalog.luau"));
  });

  it("reinstalação: o conteúdo do jogo fica como está no lugar e o código do kit é trocado", () => {
    const myCatalog = 'return { { id = "varinha", name = "Varinha", price = 300 } }\n';
    const existing = new Map([
      ["ReplicatedStorage/Loja/Catalog", myCatalog],
      ["ServerScriptService/Loja/LojaServer", "print('código velho, editado à mão')\n"],
    ]);
    const plan = planKit(loja, {}, existing);
    const nodes = plan.targets.flatMap((t) => t.nodes);
    expect(find(nodes, "Catalog")!.source).toBe(myCatalog);
    expect(find(nodes, "LojaServer")!.source).toBe(kitFile("loja", "LojaServer.server.luau"));
    expect(plan.keptContent).toEqual(["ReplicatedStorage/Loja/Catalog"]);
  });

  it("opções: vale o que foi pedido agora, senão o que já estava no lugar, senão o padrão", () => {
    const current = kitFile("moedas", "Config.luau")
      .replace('Config.CURRENCY_NAME = "Moedas"', 'Config.CURRENCY_NAME = "Gemas"')
      .replace("Config.START_AMOUNT = 0", "Config.START_AMOUNT = 10 * 5"); // editado à mão no Studio, com uma expressão
    const plan = planKit(moedas, { SHOW_LEADERSTATS: false }, new Map([["ServerScriptService/Moedas/Config", current]]));
    const config = readOptionLiterals(find(plan.targets.flatMap((t) => t.nodes), "Config")!.source!);
    expect(config.get("CURRENCY_NAME")).toBe('"Gemas"'); // mantida
    expect(config.get("START_AMOUNT")).toBe("10 * 5"); // mantida como estava escrita
    expect(config.get("SHOW_LEADERSTATS")).toBe("false"); // pedida agora
    expect(config.get("DATA_KEY")).toBe('"Coins"'); // padrão
    expect(plan.keptOptions.sort()).toEqual(["CURRENCY_NAME", "START_AMOUNT"]);
    // Uma opção pedida agora vence a que estava no lugar.
    const again = planKit(moedas, { CURRENCY_NAME: "Ouro" }, new Map([["ServerScriptService/Moedas/Config", current]]));
    expect(readOptionLiterals(find(again.targets.flatMap((t) => t.nodes), "Config")!.source!).get("CURRENCY_NAME")).toBe('"Ouro"');
  });
});

describe("studio_install_kit: reinstalar não apaga o que é do jogo", () => {
  let root: string;
  let bridge: StudioBridge;
  let plugin: FakePlugin;
  let client: Client;
  /** O "lugar": código de cada script e atributos de cada pasta, por caminho. */
  let sources: Map<string, string>;
  let attributes: Map<string, Record<string, unknown>>;

  const text = async (args: Record<string, unknown>) => {
    const r = await client.callTool({ name: "studio_install_kit", arguments: args });
    return { isError: r.isError === true, text: (r.content as { text: string }[]).map((c) => c.text).join("\n") };
  };

  beforeEach(async () => {
    sources = new Map();
    attributes = new Map();
    root = await mkdtemp(join(tmpdir(), "ragb-kits-"));
    bridge = new StudioBridge({ port: 0, pollTimeoutMs: 300, defaultCallTimeoutMs: 5000 });
    await bridge.start();
    const exists = (path: string) => attributes.has(path) || [...sources.keys()].some((k) => k === path || k.startsWith(`${path}/`));
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      get_tree: (p) => {
        if (!exists(p.path as string)) throw new Error(`Instância não encontrada: '${String(p.path)}'`);
        return { name: "ok", class: "Folder" };
      },
      get_sources: (p) => (p.paths as string[]).map((path) => (sources.has(path) ? { path, exists: true, className: "ModuleScript", source: sources.get(path) } : { path, exists: false })),
      get_properties: (p) => {
        if (!exists(p.path as string)) throw new Error(`Instância não encontrada: '${String(p.path)}'`);
        return { path: p.path, attributes: attributes.get(p.path as string) ?? {} };
      },
      // build com replaceExisting: tudo o que estava debaixo da raiz some antes de criar de novo.
      build: (p) => {
        const roots: string[] = [];
        let created = 0;
        const write = (node: BuildNode, parent: string) => {
          const path = `${parent}/${node.name ?? node.className}`;
          created += 1;
          if (node.source !== undefined) sources.set(path, node.source);
          const attrs = Object.fromEntries(Object.entries(node.properties ?? {}).filter(([k]) => k.startsWith("@")).map(([k, v]) => [k.slice(1), v]));
          if (Object.keys(attrs).length) attributes.set(path, attrs);
          for (const child of node.children ?? []) write(child, path);
        };
        for (const node of p.nodes as BuildNode[]) {
          const path = `${String(p.parent)}/${node.name ?? node.className}`;
          expect(p.replaceExisting).toBe(true);
          for (const key of [...sources.keys()]) if (key.startsWith(`${path}/`)) sources.delete(key);
          for (const key of [...attributes.keys()]) if (key === path || key.startsWith(`${path}/`)) attributes.delete(key);
          write(node, String(p.parent));
          roots.push(path);
        }
        return { createdCount: created, roots };
      },
    });
    await plugin.hello();
    plugin.start();
    const server = createMcpServer(bridge, new ProjectStore(root));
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

  it("mantém o catálogo e as opções, troca o código, e reset volta ao padrão", async () => {
    const first = await text({ name: "loja", options: {} });
    expect(first.isError).toBe(false);
    expect(first.text).toContain("Instalado dados v1");
    expect(first.text).toContain("Instalado moedas v1");
    expect(first.text).toContain("Instalado loja v1");
    expect(first.text).not.toContain("Conteúdo do jogo mantido"); // instalação nova: nada para manter
    expect(attributes.get("ReplicatedStorage/Loja")).toEqual({ RAGB_Kit: "loja", RAGB_KitVersion: 1 });

    // O jogo ganha o seu catálogo, alguém edita o servidor da loja à mão, e a moeda vira "Gemas".
    const myCatalog = 'return { { id = "varinha", name = "Varinha", price = 300 } }\n';
    sources.set("ReplicatedStorage/Loja/Catalog", myCatalog);
    sources.set("ServerScriptService/Loja/LojaServer", "print('editado à mão')\n");
    expect((await text({ name: "moedas", options: { CURRENCY_NAME: "Gemas" } })).isError).toBe(false);

    // Reinstalar a loja (para atualizar o código) não leva o catálogo embora.
    const again = await text({ name: "loja" });
    expect(again.isError).toBe(false);
    expect(sources.get("ReplicatedStorage/Loja/Catalog")).toBe(myCatalog);
    expect(sources.get("ServerScriptService/Loja/LojaServer")).toBe(kitFile("loja", "LojaServer.server.luau"));
    expect(again.text).toContain("Conteúdo do jogo mantido: ReplicatedStorage/Loja/Catalog");
    expect(again.text).toContain("Já instalados: dados, moedas");

    // Reinstalar moedas mudando outra opção mantém o nome da moeda.
    const coins = await text({ name: "moedas", options: { START_AMOUNT: 50 } });
    const config = readOptionLiterals(sources.get("ServerScriptService/Moedas/Config")!);
    expect(config.get("CURRENCY_NAME")).toBe('"Gemas"');
    expect(config.get("START_AMOUNT")).toBe("50");
    expect(coins.text).toContain("Opções mantidas como estavam: CURRENCY_NAME");

    // reset: true é a reinstalação limpa.
    const reset = await text({ name: "loja", reset: true });
    expect(reset.isError).toBe(false);
    expect(sources.get("ReplicatedStorage/Loja/Catalog")).toBe(kitFile("loja", "Catalog.luau"));
    expect(reset.text).not.toContain("Conteúdo do jogo mantido");
  });

  it("uma pasta com o nome do kit, mas sem os scripts dele, não conta como instalada", async () => {
    // O usuário tem uma pasta "Dados" própria (ou a instalação ficou pela metade).
    attributes.set("ServerScriptService/Dados", {});
    sources.set("ServerScriptService/Dados/MeuScript", "print('não é o kit')\n");
    const r = await text({ name: "moedas" });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Instalado dados v1");
    expect(r.text).not.toContain("Já instalados");
    expect(sources.has("ServerScriptService/Dados/PlayerData")).toBe(true);
  });

  it("avisa quando uma dependência já instalada está numa versão antiga", async () => {
    await text({ name: "moedas" });
    attributes.set("ServerScriptService/Dados", { RAGB_Kit: "dados", RAGB_KitVersion: 0 });
    const r = await text({ name: "loja" });
    expect(r.text).toContain("Desatualizados: dados (v0, atual v1)");
    // Reinstalar a dependência atualiza e informa de qual versão veio.
    const upgrade = await text({ name: "dados" });
    expect(upgrade.text).toContain("Instalado dados v1 (atualizado da v0)");
    expect(attributes.get("ServerScriptService/Dados")).toEqual({ RAGB_Kit: "dados", RAGB_KitVersion: 1 });
  });

  it("se não der para ler o que está no lugar, a instalação para em vez de apagar o conteúdo", async () => {
    await text({ name: "loja" });
    const myCatalog = "return {}\n";
    sources.set("ReplicatedStorage/Loja/Catalog", myCatalog);
    await plugin.stop();
    // Um plugin que não sabe ler os scripts (antigo): a reinstalação falha antes do build.
    let builds = 0;
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      get_tree: () => ({ name: "ok" }),
      build: () => ((builds += 1), { createdCount: 0, roots: [] }),
    });
    await plugin.hello();
    plugin.start();
    const r = await text({ name: "loja" });
    expect(r.isError).toBe(true);
    expect(builds).toBe(0);
    expect(sources.get("ReplicatedStorage/Loja/Catalog")).toBe(myCatalog);
  });
});
