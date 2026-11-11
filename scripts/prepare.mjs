#!/usr/bin/env node
// Roda no `npm install` (script "prepare"): compila o servidor para dist/, para que o `.mcp.json` e o
// `claude mcp add ... dist/index.js` funcionem logo depois de instalar. Sem o TypeScript instalado
// (npm install --omit=dev) não há o que compilar: avisa e segue, em vez de derrubar a instalação.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tsc = join(root, "node_modules", "typescript", "bin", "tsc");
if (!existsSync(tsc)) {
  console.warn("roblox-ai-game-builder: TypeScript não instalado; pulei o build (rode npm install e npm run build).");
  process.exit(0);
}
const result = spawnSync(process.execPath, [tsc, "-p", join(root, "tsconfig.json")], { cwd: root, stdio: "inherit" });
process.exit(result.status ?? 1);
