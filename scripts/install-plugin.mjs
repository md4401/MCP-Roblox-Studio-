#!/usr/bin/env node
// Copia o plugin para a pasta de plugins locais do Roblox Studio.
// Uso: npm run install-plugin [-- <pasta-de-plugins>]
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

/**
 * Código de pareamento deste computador (o mesmo de src/bridge/pairing.ts; repetido aqui porque este script roda
 * sem o build). Fica em ~/.roblox-ai-game-builder/plugin-token, legível só pelo usuário. O servidor só aceita o
 * plugin que mandar este código, então outro programa não consegue se passar pelo Studio.
 */
function pairingToken() {
  const home = process.env.RAGB_HOME ?? join(homedir(), ".roblox-ai-game-builder");
  const file = join(home, "plugin-token");
  const read = () => {
    try {
      const text = readFileSync(file, "utf8").trim();
      return /^[0-9a-f]{48}$/.test(text) ? text : null;
    } catch {
      return null;
    }
  };
  const existing = read();
  if (existing) return existing;
  mkdirSync(home, { recursive: true });
  const token = randomBytes(24).toString("hex");
  try {
    writeFileSync(file, token + "\n", { encoding: "utf8", mode: 0o600, flag: "wx" });
    return token;
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
    const other = read();
    if (other) return other;
    writeFileSync(file, token + "\n", { encoding: "utf8", mode: 0o600 });
    return token;
  }
}

const PLACEHOLDER = 'local PAIRING_TOKEN = ""';
const pluginSource = readFileSync(source, "utf8");
if (!pluginSource.includes(PLACEHOLDER)) {
  console.error(`O plugin em ${source} não tem a linha ${PLACEHOLDER}: não sei onde gravar o código de pareamento.`);
  process.exit(1);
}

mkdirSync(target, { recursive: true });
// O Studio carrega arquivos .lua da pasta Plugins como plugins locais.
const dest = join(target, "RobloxAIGameBuilder.lua");
writeFileSync(dest, pluginSource.replace(PLACEHOLDER, `local PAIRING_TOKEN = "${pairingToken()}"`));
console.log(`Plugin instalado em ${dest}`);
console.log("O arquivo leva o código de pareamento deste computador: não o copie para outra máquina nem o publique.");
console.log("Reinicie o Roblox Studio (ou recarregue os plugins) e clique em 'Conectar' na aba Plugins.");
