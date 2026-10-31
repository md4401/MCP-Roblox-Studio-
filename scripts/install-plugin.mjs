#!/usr/bin/env node
// Copia o plugin para a pasta de plugins locais do Roblox Studio.
// Uso: npm run install-plugin [-- <pasta-de-plugins>]
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, "..", "plugin", "RobloxAIGameBuilder.server.luau");

function defaultPluginsDir() {
  if (platform() === "win32") {
    const base = process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
    return join(base, "Roblox", "Plugins");
  }
  if (platform() === "darwin") {
    return join(homedir(), "Documents", "Roblox", "Plugins");
  }
  return null;
}

const target = process.argv[2] ?? defaultPluginsDir();
if (!target) {
  console.error(
    "Não sei onde fica a pasta de plugins neste sistema. Informe-a: npm run install-plugin -- <pasta>\n" +
      "Dica: no Studio, aba Plugins > Plugins Folder.",
  );
  process.exit(1);
}
if (!existsSync(source)) {
  console.error(`Plugin não encontrado em ${source}`);
  process.exit(1);
}

mkdirSync(target, { recursive: true });
// O Studio carrega arquivos .lua da pasta Plugins como plugins locais.
const dest = join(target, "RobloxAIGameBuilder.lua");
copyFileSync(source, dest);
console.log(`Plugin instalado em ${dest}`);
console.log("Reinicie o Roblox Studio (ou recarregue os plugins) e clique em 'Conectar' na aba Plugins.");
