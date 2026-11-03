import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyOptions,
  installOrder,
  kitMarkerPath,
  loadKits,
  renderKit,
  resolveOptions,
  toLuauLiteral,
  type BuildNode,
} from "../src/kits.js";

function allNodes(nodes: BuildNode[]): BuildNode[] {
  return nodes.flatMap((n) => [n, ...allNodes(n.children ?? [])]);
}

describe("kits incluídos", () => {
  const kits = loadKits();

  it("carrega os kits com manifestos válidos", () => {
    expect([...kits.keys()].sort()).toEqual([
      "checkpoints",
      "coleta",
      "combate",
      "conquistas",
      "dados",
      "dialogos",
      "efeitos",
      "habilidades",
      "inventario",
      "limpeza",
      "loja",
      "melhorias",
      "missoes",
      "mochila",
      "moedas",
      "niveis",
      "pets",
      "renascimento",
      "rodadas",
      "roubo",
    ]);
    for (const kit of kits.values()) {
      expect(kit.description.length).toBeGreaterThan(30);
      expect(kit.contract.length).toBeGreaterThan(30);
      // Resumo curto para kit_list sem nome (o orçamento de tokens depende disso).
      expect(kit.summary, `${kit.name} sem summary`).toBeTruthy();
      expect(kit.summary!.length, `${kit.name}: summary longo`).toBeLessThanOrEqual(80);
    }
  });

  it("instala dependências antes de quem depende delas", () => {
    expect(installOrder(kits, ["loja"])).toEqual(["dados", "moedas", "loja"]);
    expect(installOrder(kits, ["checkpoints", "moedas"])).toEqual(["dados", "checkpoints", "moedas"]);
    expect(installOrder(kits, ["rodadas"])).toEqual(["rodadas"]);
    expect(installOrder(kits, ["missoes"])).toEqual(["dados", "missoes"]);
    expect(installOrder(kits, ["inventario", "combate"])).toEqual(["dados", "inventario", "combate"]);
    expect(installOrder(kits, ["habilidades"])).toEqual(["habilidades"]);
    expect(installOrder(kits, ["niveis", "dialogos", "conquistas"])).toEqual(["dados", "niveis", "dialogos", "conquistas"]);
    expect(installOrder(kits, ["roubo", "renascimento"])).toEqual(["dados", "moedas", "roubo", "renascimento"]);
    expect(installOrder(kits, ["coleta", "limpeza"])).toEqual(["coleta", "limpeza"]);
    expect(installOrder(kits, ["mochila", "melhorias", "pets"])).toEqual(["dados", "moedas", "mochila", "melhorias", "pets"]);
  });

  it("scripts só acessam diretamente kits declarados em requires; integrações opcionais usam FindFirstChild", () => {
    // Pasta instalada -> kit dono (ex.: "Moedas" -> "moedas").
    const owner = new Map<string, string>();
    for (const kit of kits.values()) {
      for (const target of kit.install) for (const node of target.nodes) owner.set(node.name ?? node.className, kit.name);
    }
    const allowed = (name: string): Set<string> => new Set(installOrder(kits, [name]));
    for (const kit of kits.values()) {
      const ok = allowed(kit.name);
      for (const target of renderKit(kit)) {
        for (const node of allNodes(target.nodes)) {
          if (!node.source) continue;
          const direct = [...node.source.matchAll(/\b(?:ServerScriptService|ReplicatedStorage)\.([A-Za-z]+)\b/g)].map((m) => m[1]);
          for (const folder of direct) {
            const dep = owner.get(folder);
            if (!dep) continue;
            expect(ok.has(dep), `${kit.name}/${node.name} acessa ${folder} (kit ${dep}) sem declarar em requires`).toBe(true);
          }
        }
      }
    }
  });

  it("integrações opcionais entre kits procuram pelos nomes reais das pastas e eventos", () => {
    const sources = (name: string) =>
      allNodes(renderKit(kits.get(name)!).flatMap((t) => t.nodes))
        .map((n) => n.source ?? "")
        .join("\n");
    const missoes = sources("missoes");
    const names = (kit: string) => allNodes(kits.get(kit)!.install.flatMap((t) => t.nodes as BuildNode[])).map((n) => n.name);
    // missoes ouve Combate/Abate e Inventario/ItemAdicionado e usa Moedas/Currency e Inventario/Inventory.
    expect(missoes).toContain('FindFirstChild("Combate")');
    expect(names("combate")).toEqual(expect.arrayContaining(["Combate", "Abate"]));
    expect(missoes).toContain('FindFirstChild("ItemAdicionado")');
    expect(names("inventario")).toEqual(expect.arrayContaining(["Inventario", "ItemAdicionado", "Inventory"]));
    expect(missoes).toContain('optionalModule("Moedas", "Currency")');
    expect(names("moedas")).toEqual(expect.arrayContaining(["Moedas", "Currency"]));
    expect(sources("combate")).toContain('FindFirstChild("Moedas")');

    // Kits novos: cada integração opcional procura uma pasta/objeto que existe no kit dono.
    const optional = [
      ["niveis", 'FindFirstChild("Combate")', "combate", "Abate"],
      ["missoes", 'optionalModule("Niveis", "Levels")', "niveis", "Levels"],
      ["habilidades", 'optionalModule("Combate", "Combat")', "combate", "Combat"],
      ["habilidades", 'optionalModule("Niveis", "Levels")', "niveis", "Levels"],
      ["dialogos", 'optionalModule("Missoes", "Quests")', "missoes", "Quests"],
      ["dialogos", 'optionalModule("Inventario", "Inventory")', "inventario", "Inventory"],
      ["dialogos", 'optionalModule("Moedas", "Currency")', "moedas", "Currency"],
      ["conquistas", 'event("Combate", "Abate")', "combate", "Abate"],
      ["conquistas", 'event("Missoes", "MissaoConcluida")', "missoes", "MissaoConcluida"],
      ["conquistas", 'event("Niveis", "SubiuDeNivel")', "niveis", "SubiuDeNivel"],
      ["conquistas", 'FindFirstChild("Moedas")', "moedas", "Currency"],
      ["renascimento", 'optionalModule("Melhorias", "Upgrades")', "melhorias", "Upgrades"],
      ["renascimento", 'optionalModule("Mochila", "Backpack")', "mochila", "Backpack"],
      ["mochila", 'optionalModule("Melhorias", "Upgrades")', "melhorias", "Upgrades"],
      ["mochila", 'FindFirstChild("Comprada")', "melhorias", "Comprada"],
      ["coleta", 'optionalModule("Mochila", "Backpack")', "mochila", "Backpack"],
      ["coleta", 'optionalModule("Melhorias", "Upgrades")', "melhorias", "Upgrades"],
      ["coleta", 'optionalModule("Moedas", "Currency")', "moedas", "Currency"],
      ["limpeza", 'optionalModule("Dados", "PlayerData")', "dados", "PlayerData"],
      ["limpeza", 'optionalModule("Moedas", "Currency")', "moedas", "Currency"],
      ["limpeza", 'optionalModule("Melhorias", "Upgrades")', "melhorias", "Upgrades"],
    ] as const;
    for (const [kit, snippet, owner, child] of optional) {
      expect(sources(kit), `${kit} deveria conter ${snippet}`).toContain(snippet);
      expect(names(owner), `${owner} deveria ter ${child}`).toContain(child);
    }
  });

  it("multiplicadores: renascimento e pets registram no Currency; recompensas usam AddBoosted", () => {
    const sources = (name: string) =>
      allNodes(renderKit(kits.get(name)!).flatMap((t) => t.nodes))
        .map((n) => n.source ?? "")
        .join("\n");
    expect(sources("moedas")).toMatch(/function Currency\.AddBoosted/);
    expect(sources("moedas")).toMatch(/function Currency\.RegisterMultiplier/);
    for (const kit of ["renascimento", "pets"]) expect(sources(kit)).toContain("Currency.RegisterMultiplier(");
    for (const kit of ["mochila", "coleta", "limpeza", "roubo"]) expect(sources(kit)).toContain("Currency.AddBoosted");
    expect(kits.get("moedas")!.contract).toContain("AddBoosted");
  });

  it("ferramentas dos kits são Tools no StarterPack com o atributo que o servidor exige", () => {
    for (const [kit, tool, attr] of [
      ["coleta", "Machado", "FerramentaColeta"],
      ["limpeza", "Esfregao", "FerramentaLimpeza"],
    ] as const) {
      const target = kits.get(kit)!.install.find((t) => t.parent === "StarterPack")!;
      const node = target.nodes.find((n) => n.name === tool)!;
      expect(node.className).toBe("Tool");
      expect(node.properties?.[`@${attr}`]).toBe(true);
      expect(node.children?.some((c) => c.name === "Handle")).toBe(true);
      const server = allNodes(renderKit(kits.get(kit)!).flatMap((t) => t.nodes)).find((n) => n.className === "Script")!;
      expect(server.source).toContain(`GetAttribute("${attr}")`);
    }
  });

  it("descobre as opções dos arquivos Config com tipos e padrões", () => {
    const moedas = kits.get("moedas")!;
    const byName = Object.fromEntries(moedas.options.map((o) => [o.name, o]));
    expect(byName.CURRENCY_NAME).toMatchObject({ type: "string", default: "Moedas" });
    expect(byName.START_AMOUNT).toMatchObject({ type: "number", default: 0 });
    expect(byName.SHOW_LEADERSTATS).toMatchObject({ type: "boolean", default: true });
    for (const kit of kits.values()) {
      for (const option of kit.options) expect(option.description, `${kit.name}.${option.name}`).not.toBe("");
    }
  });

  it("renderiza fontes com as opções aplicadas e sem sourceFile", () => {
    const targets = renderKit(kits.get("moedas")!, { CURRENCY_NAME: 'Gemas "raras"', START_AMOUNT: 100 });
    const nodes = allNodes(targets.flatMap((t) => t.nodes));
    const config = nodes.find((n) => n.name === "Config")!;
    expect(config.source).toContain('Config.CURRENCY_NAME = "Gemas \\"raras\\"" --@option');
    expect(config.source).toContain("Config.START_AMOUNT = 100 --@option");
    expect(config.source).toContain('Config.DATA_KEY = "Coins" --@option'); // padrão mantido
    for (const node of nodes) expect(node).not.toHaveProperty("sourceFile");
    for (const node of nodes.filter((n) => /Script$/.test(n.className))) expect(node.source).toBeTruthy();
  });

  it("todo kit tem uma pasta-marcador para saber se já está instalado", () => {
    expect(kitMarkerPath(kits.get("dados")!)).toBe("ServerScriptService/Dados");
    expect(kitMarkerPath(kits.get("loja")!)).toBe("ReplicatedStorage/Loja");
  });

  it("rejeita opções desconhecidas, com tipo errado ou inseguras", () => {
    const moedas = kits.get("moedas")!;
    expect(() => resolveOptions(moedas, { NAO_EXISTE: 1 })).toThrow(/não tem a opção/);
    expect(() => resolveOptions(moedas, { START_AMOUNT: "100" })).toThrow(/espera number/);
    expect(() => resolveOptions(moedas, { CURRENCY_NAME: "a\nb" })).toThrow(/caracteres de controle/);
    expect(() => resolveOptions(moedas, { START_AMOUNT: Number.POSITIVE_INFINITY })).toThrow(/finitos/);
  });
});

describe("formato de kits", () => {
  let dir: string;

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function writeKit(name: string, manifest: Record<string, unknown>, files: Record<string, string> = {}) {
    mkdirSync(join(dir, name), { recursive: true });
    writeFileSync(join(dir, name, "kit.json"), JSON.stringify(manifest));
    for (const [file, content] of Object.entries(files)) writeFileSync(join(dir, name, file), content);
  }

  const base = (name: string, requires: string[] = []) => ({
    name,
    title: name,
    description: "kit de teste",
    contract: "contrato",
    requires,
    install: [{ parent: "ServerScriptService", nodes: [{ className: "Folder", name }] }],
  });

  it("detecta dependência circular e dependência inexistente", () => {
    dir = mkdtempSync(join(tmpdir(), "ragb-kits-"));
    writeKit("a", base("a", ["b"]));
    writeKit("b", base("b", ["a"]));
    expect(() => loadKits(dir)).toThrow(/circular/);

    rmSync(dir, { recursive: true, force: true });
    dir = mkdtempSync(join(tmpdir(), "ragb-kits-"));
    writeKit("a", base("a", ["fantasma"]));
    expect(() => loadKits(dir)).toThrow(/inexistente/);
  });

  it("detecta arquivo ausente e nome diferente da pasta", () => {
    dir = mkdtempSync(join(tmpdir(), "ragb-kits-"));
    writeKit("x", {
      ...base("x"),
      install: [{ parent: "ServerScriptService", nodes: [{ className: "Script", sourceFile: "falta.luau" }] }],
    });
    expect(() => loadKits(dir)).toThrow(/não existe/);

    rmSync(dir, { recursive: true, force: true });
    dir = mkdtempSync(join(tmpdir(), "ragb-kits-"));
    writeKit("pasta", base("outro-nome"));
    expect(() => loadKits(dir)).toThrow(/igual ao da pasta/);
  });

  it("recusa linha --@option fora do formato", () => {
    dir = mkdtempSync(join(tmpdir(), "ragb-kits-"));
    writeKit(
      "y",
      { ...base("y"), install: [{ parent: "ServerScriptService", nodes: [{ className: "ModuleScript", sourceFile: "c.luau" }] }] },
      { "c.luau": "local x = {} --@option errado\n" },
    );
    expect(() => loadKits(dir)).toThrow(/fora do formato/);
  });
});

describe("literais Luau", () => {
  it("gera literais válidos", () => {
    expect(toLuauLiteral("olá")).toBe('"olá"');
    expect(toLuauLiteral('a"b\\c')).toBe('"a\\"b\\\\c"');
    expect(toLuauLiteral(1.5)).toBe("1.5");
    expect(toLuauLiteral(false)).toBe("false");
  });

  it("só troca linhas de opções conhecidas", () => {
    const source = 'Config.A = 1 --@option a\nConfig.B = "x" --@option b\nlocal c = 3';
    expect(applyOptions(source, new Map([["A", 2]]))).toBe('Config.A = 2 --@option a\nConfig.B = "x" --@option b\nlocal c = 3');
  });
});
