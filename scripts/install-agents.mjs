#!/usr/bin/env node
// Instala os subagentes especialistas e os comandos /criar-jogo, /continuar-jogo, /replicar, /melhorar-design e /mapa do Claude Code.
//
// Uso:
//   npm run install-agents                      -> ~/.claude (disponível em todos os projetos)
//   npm run install-agents -- --project <pasta> -> <pasta>/.claude (só naquele projeto)
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const sourceRoot = join(here, "..", ".claude");

const args = process.argv.slice(2);
const projectIndex = args.indexOf("--project");
let targetRoot;
if (projectIndex !== -1) {
  const dir = args[projectIndex + 1];
  if (!dir) {
    console.error("Informe a pasta: npm run install-agents -- --project <pasta>");
    process.exit(1);
  }
  targetRoot = join(resolve(dir), ".claude");
} else {
  targetRoot = join(homedir(), ".claude");
}

let total = 0;
for (const kind of ["agents", "commands"]) {
  const from = join(sourceRoot, kind);
  if (!existsSync(from)) continue;
  const to = join(targetRoot, kind);
  mkdirSync(to, { recursive: true });
  for (const file of readdirSync(from).filter((f) => f.endsWith(".md"))) {
    const src = join(from, file);
    const dest = join(to, file);
    const replaced = existsSync(dest) && readFileSync(dest, "utf8") !== readFileSync(src, "utf8");
    copyFileSync(src, dest);
    console.log(`  ${kind}/${file}${replaced ? "  (substituiu uma versão diferente)" : ""}`);
    total += 1;
  }
}
console.log(`${total} arquivos instalados em ${targetRoot}`);
console.log("Abra (ou reinicie) o Claude Code e use /criar-jogo <descrição do jogo>.");
