import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadKits, renderKit, type BuildNode } from "../src/kits.js";
import { longString, luauAvailable, luauRequired, root, runLuauCases } from "./luauRunner.js";

/**
 * Executa o código REAL dos kits com o Luau oficial, sobre um mock do Roblox (test/luau/roblox.luau).
 * Precisa do binário `luau`: `npm run luau:setup` compila em .cache/luau, ou aponte LUAU_BIN para ele.
 * Sem o binário o teste é pulado; com LUAU_REQUIRED=1 (o CI usa) ele falha em vez de pular.
 */

function nodeToLuau(node: BuildNode): string {
  const fields = [`className = ${JSON.stringify(node.className)}`];
  if (node.name) fields.push(`name = ${JSON.stringify(node.name)}`);
  if (node.source !== undefined) fields.push(`source = ${longString(node.source)}`);
  if (node.children?.length) fields.push(`children = { ${node.children.map(nodeToLuau).join(", ")} }`);
  return `{ ${fields.join(", ")} }`;
}

/** KITS = { [kit] = { { parent = "...", nodes = { ... } }, ... } } com as opções padrão aplicadas. */
export function kitsTable(): string {
  const entries: string[] = [];
  for (const [name, kit] of loadKits()) {
    const targets = renderKit(kit).map(
      (t) => `{ parent = ${JSON.stringify(t.parent)}, nodes = { ${t.nodes.map(nodeToLuau).join(", ")} } }`,
    );
    entries.push(`[${JSON.stringify(name)}] = { ${targets.join(", ")} }`);
  }
  return `local KITS = {\n${entries.join(",\n")}\n}`;
}

export function luauScript(): string {
  const mock = readFileSync(join(root, "test", "luau", "roblox.luau"), "utf8");
  const cases = readFileSync(join(root, "test", "luau", "cases.luau"), "utf8");
  return [`local Mock = (function()\n${mock}\nend)()`, kitsTable(), cases].join("\n\n");
}

describe("kits executados com o Luau", () => {
  it("o script de teste é montado com todos os kits (sem precisar do binário)", () => {
    const script = luauScript();
    expect(script).toContain('["dados"]');
    expect(script).toContain('["moedas"]');
    expect(script).toContain("RESULTADO");
  });

  const run = luauAvailable || luauRequired ? it : it.skip;
  run(`casos Luau passam${luauAvailable ? "" : " (sem binário: rode npm run luau:setup)"}`, () => {
    const outcome = runLuauCases(luauScript());
    expect(outcome.failures, outcome.output).toEqual([]);
    expect(outcome.passed).toBeGreaterThan(0);
    expect(outcome.failed).toBe(0);
  });
});
