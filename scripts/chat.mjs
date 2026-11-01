#!/usr/bin/env node
// Abre o Claude Code com o servidor deste repositório carregado como canal, para você conversar
// com o Claude pelo painel "Chat" do plugin no Roblox Studio. Uso: npm run chat [-- argumentos do claude]
// O Claude Code abre na pasta de onde você chamou o npm (INIT_CWD), não na do repositório: para usar a
// pasta do seu jogo, rode dentro dela:  npm run chat --prefix /caminho/para/MCP-Roblox-Studio-
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SERVER = process.env.RAGB_MCP_NAME ?? "roblox-ai-game-builder";

if (!existsSync(join(root, "dist", "index.js"))) {
  console.error("O servidor ainda não foi compilado. Rode: npm run build");
  process.exit(1);
}

const probe = spawnSync("claude", ["--version"], { stdio: "ignore", shell: process.platform === "win32" });
if (probe.error || probe.status !== 0) {
  console.error("Não encontrei o comando `claude`. Instale o Claude Code: https://code.claude.com/docs/en/quickstart");
  process.exit(1);
}

console.error(
  [
    `Abrindo o Claude Code com o chat do Studio ligado, na pasta ${process.env.INIT_CWD ?? process.cwd()}`,
    "  1. Na primeira vez, o Claude Code mostra um aviso de canal em desenvolvimento: escolha",
    '     "I am using this for local development".',
    '  2. No Studio, abra o painel "Chat" (aba Plugins > AI Game Builder) e converse por lá.',
    "  Deixe este terminal aberto: é ele que recebe as mensagens. Ctrl+C encerra tudo.",
    "",
  ].join("\n"),
);

const child = spawn("claude", ["--dangerously-load-development-channels", `server:${SERVER}`, ...process.argv.slice(2)], {
  cwd: process.env.INIT_CWD ?? process.cwd(),
  stdio: "inherit",
  shell: process.platform === "win32",
});
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
