import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadKits, renderKit, type BuildNode } from "../src/kits.js";

/**
 * Executa o código REAL dos kits com o Luau oficial, sobre um mock do Roblox (test/luau/roblox.luau).
 * Precisa do binário `luau`: `npm run luau:setup` compila em .cache/luau, ou aponte LUAU_BIN para ele.
 * Sem o binário o teste é pulado; com LUAU_REQUIRED=1 (o CI usa) ele falha em vez de pular.
 */
const root = join(import.meta.dirname, "..");
const binary =
  process.env.LUAU_BIN ?? join(root, ".cache", "luau", "build", process.platform === "win32" ? "luau.exe" : "luau");
const available = existsSync(binary);
const required = process.env.LUAU_REQUIRED === "1";

/** Texto Luau entre colchetes longos, com um nível de "=" que não aparece no texto. */
function longString(text: string): string {
  let level = 0;
  while (text.includes(`]${"=".repeat(level)}]`)) level += 1;
  const eq = "=".repeat(level);
  return `[${eq}[\n${text}]${eq}]`;
}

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

  const run = available ? it : required ? it : it.skip;
  run(`casos Luau passam${available ? "" : " (sem binário: rode npm run luau:setup)"}`, () => {
    if (!available) throw new Error(`LUAU_REQUIRED=1, mas o binário luau não existe em ${binary}`);
    const dir = mkdtempSync(join(tmpdir(), "ragb-luau-"));
    try {
      const file = join(dir, "casos.luau");
      writeFileSync(file, luauScript());
      let output: string;
      try {
        output = execFileSync(binary, [file], { encoding: "utf8", timeout: 60_000 });
      } catch (err) {
        const e = err as { stdout?: string; stderr?: string; message: string };
        throw new Error(`o luau falhou:\n${e.stdout ?? ""}\n${e.stderr ?? e.message}`);
      }
      const failures = output.split("\n").filter((l) => l.startsWith("falhou "));
      expect(failures, output).toEqual([]);
      const result = /RESULTADO (\d+) (\d+)/.exec(output);
      expect(result, output).not.toBeNull();
      expect(Number(result![1])).toBeGreaterThan(0);
      expect(Number(result![2])).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
