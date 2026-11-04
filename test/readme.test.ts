import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Guarda do guia de instalação do README: os comandos e as afirmações que o usuário vai copiar/ler precisam
 * continuar batendo com o projeto (scripts do package.json, arquivos instalados, versões de Node, links).
 * Nasceu de erros reais de quem instalou no Windows PowerShell 5.1.
 */
const root = join(import.meta.dirname, "..");
const readme = readFileSync(join(root, "README.md"), "utf8");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  scripts: Record<string, string>;
  engines: { node: string };
};
const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")) as {
  packages: Record<string, { engines?: { node?: string } }>;
};

interface Fence {
  lang: string;
  body: string;
}

function fences(text: string): Fence[] {
  const out: Fence[] = [];
  for (const m of text.matchAll(/^[ \t]*```(\w*)\n([\s\S]*?)^[ \t]*```/gm)) out.push({ lang: m[1], body: m[2] });
  return out;
}

const blocks = fences(readme);
const dedent = (s: string) => {
  const lines = s.split("\n");
  const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => /^ */.exec(l)![0].length));
  return lines.map((l) => l.slice(indent)).join("\n");
};

describe("README: guia de instalação", () => {
  it("blocos de PowerShell não usam && (não existe no Windows PowerShell 5.1) nem `npm` sem .cmd", () => {
    const ps = blocks.filter((b) => b.lang === "powershell");
    expect(ps.length).toBeGreaterThan(5);
    for (const block of ps) {
      for (const line of block.body.split("\n")) {
        expect(line, `&& em bloco PowerShell: ${line}`).not.toContain("&&");
        expect(line.trim(), `npm sem .cmd em bloco PowerShell: ${line}`).not.toMatch(/^npm(\s|$)/);
      }
    }
  });

  it("todo `npm run X` / `npm.cmd run X` citado existe no package.json", () => {
    const names = new Set<string>();
    for (const m of readme.matchAll(/npm(?:\.cmd)?\s+run\s+([a-z][\w-]*(?::[a-z][\w-]*)?)/g)) names.add(m[1]);
    expect(names.size).toBeGreaterThan(5);
    for (const name of names) expect(pkg.scripts, `script ${name}`).toHaveProperty(name);
  });

  it("toda linha `claude mcp add` usa --scope user e o separador --, e o -e nunca vem colado antes do nome", () => {
    const lines = readme.split("\n").filter((l) => /claude mcp add/.test(l) && /roblox-ai-game-builder/.test(l));
    expect(lines.length).toBeGreaterThan(3);
    for (const line of lines) {
      if (line.includes("remove")) continue;
      expect(line, line).toContain("--scope user");
      expect(line, line).toContain(" -- ");
      expect(line, `-e antes do nome: ${line}`).not.toMatch(/(-e|--env)\s+\S+=\S+\s+roblox-ai-game-builder/);
    }
  });

  it("o exemplo de .mcp.json (PowerShell) é um JSON válido, com barras normais e aponta para dist/index.js", () => {
    const block = blocks.find((b) => b.lang === "powershell" && b.body.includes("$json = @'"));
    expect(block, "bloco com o here-string do .mcp.json").toBeDefined();
    const body = dedent(block!.body);
    const json = /\$json = @'\n([\s\S]*?)\n'@/.exec(body)![1];
    const parsed = JSON.parse(json) as { mcpServers: Record<string, { command: string; args: string[] }> };
    const server = parsed.mcpServers["roblox-ai-game-builder"];
    expect(server.command).toBe("node");
    expect(server.args[0]).toMatch(/\/dist\/index\.js$/);
    expect(server.args[0]).not.toContain("\\");
    expect(body).toContain("UTF8Encoding $false"); // sem BOM: o Windows PowerShell 5.1 grava BOM com -Encoding UTF8
  });

  it("os links internos (#âncora) apontam para títulos que existem", () => {
    const slug = (h: string) =>
      h
        .trim()
        .toLowerCase()
        .replace(/[`*_]/g, "")
        .replace(/[^\p{L}\p{N}\s-]/gu, "")
        .replace(/ /g, "-");
    const heads = new Set([...readme.matchAll(/^#{1,6}\s+(.*)$/gm)].map((m) => slug(m[1])));
    const links = new Set([...readme.matchAll(/\]\(#([^)]+)\)/g)].map((m) => m[1]));
    expect(links.size).toBeGreaterThan(10);
    for (const link of links) expect(heads.has(link), `âncora #${link}`).toBe(true);
  });

  it("a contagem e os nomes dos arquivos dos especialistas batem com o que o install-agents instala", () => {
    const agents = readdirSync(join(root, ".claude", "agents")).filter((f) => f.endsWith(".md"));
    const commands = readdirSync(join(root, ".claude", "commands")).filter((f) => f.endsWith(".md"));
    expect(readme).toContain(`${agents.length + commands.length} arquivos instalados`);
    expect(readme).toContain(`Instala ${agents.length} subagentes`);
    for (const file of [...agents, ...commands]) {
      const name = file.replace(/\.md$/, "");
      expect(readme, `desinstalar deve listar ${name}`).toContain(`"${name}"`);
    }
  });

  it("o número de kits (sistemas) e de linhas da tabela de kits bate com a pasta kits/", () => {
    const kits = readdirSync(join(root, "kits"), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    expect(readme).toContain(`(${kits.length} sistemas:`);
    for (const kit of kits) expect(readme, `tabela de kits deve ter ${kit}`).toMatch(new RegExp(`^\\| \`${kit}\` \\|`, "m"));
  });

  it("a pasta do plugin no Windows e no macOS é a que o install-plugin usa", () => {
    const script = readFileSync(join(root, "scripts", "install-plugin.mjs"), "utf8");
    expect(script).toContain("LOCALAPPDATA");
    expect(script).toMatch(/"Roblox",\s*"Plugins"/);
    expect(script).toMatch(/"Documents",\s*"Roblox",\s*"Plugins"/);
    expect(readme).toContain("%LOCALAPPDATA%\\Roblox\\Plugins");
    expect(readme).toContain("~/Documents/Roblox/Plugins");
    expect(script).toContain("RobloxAIGameBuilder.lua");
    expect(readme).toContain("RobloxAIGameBuilder.lua");
  });

  it("o Node mínimo do README bate com o engines, e o aviso EBADENGINE do vitest continua verdadeiro", () => {
    expect(pkg.engines.node).toBe(">=20");
    expect(readme).toContain("funciona a partir do Node 20");
    // Se o vitest passar a aceitar Node 20, o aviso EBADENGINE descrito no README deixa de existir: atualize o texto.
    const vitest = lock.packages["node_modules/vitest"]?.engines?.node ?? "";
    expect(vitest, "engines do vitest").toMatch(/22/);
    expect(vitest).not.toMatch(/\b20\b/);
    expect(readme).toContain("EBADENGINE");
  });
});
