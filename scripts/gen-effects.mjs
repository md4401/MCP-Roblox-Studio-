#!/usr/bin/env node
// Gera kits/efeitos/Catalogo.luau a partir do catálogo em src/presets/effects.ts (compilado em dist/).
// Uso: npm run build && npm run gen-effects
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { luauCatalog } from "../dist/effects.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const file = join(root, "kits", "efeitos", "Catalogo.luau");
writeFileSync(file, luauCatalog());
const result = spawnSync("npx", ["stylua", file], { cwd: root, shell: true, stdio: "inherit" });
if (result.status !== 0) console.warn("StyLua não rodou: rode npm run lint:luau para conferir a formatação.");
console.log(`Gerado ${file}`);
