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

  it("carrega os cinco kits com manifestos válidos", () => {
    expect([...kits.keys()].sort()).toEqual(["checkpoints", "dados", "loja", "moedas", "rodadas"]);
    for (const kit of kits.values()) {
      expect(kit.description.length).toBeGreaterThan(30);
      expect(kit.contract.length).toBeGreaterThan(30);
    }
  });

  it("instala dependências antes de quem depende delas", () => {
    expect(installOrder(kits, ["loja"])).toEqual(["dados", "moedas", "loja"]);
    expect(installOrder(kits, ["checkpoints", "moedas"])).toEqual(["dados", "checkpoints", "moedas"]);
    expect(installOrder(kits, ["rodadas"])).toEqual(["rodadas"]);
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
