import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Arquivo da ponte compartilhada: a sessão do Claude que abriu a porta (o hub) grava aqui o segredo que as outras
 * sessões usam nas rotas /relay/*. Fica na pasta do usuário, legível só por ele (0600).
 */

export interface HubInfo {
  port: number;
  pid: number;
  token: string;
  startedAt: string;
  version: string;
}

/** Pasta global do Roblox AI Game Builder (hub, lista de jogos). RAGB_HOME troca (testes). */
export function homeDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.RAGB_HOME ?? join(homedir(), ".roblox-ai-game-builder");
}

function hubPath(port: number, home: string): string {
  return join(home, `hub-${port}.json`);
}

export function newHubToken(): string {
  return randomBytes(24).toString("hex");
}

export async function writeHubFile(info: HubInfo, home = homeDir()): Promise<string> {
  await mkdir(home, { recursive: true });
  const file = hubPath(info.port, home);
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, JSON.stringify(info, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  await rename(tmp, file);
  return file;
}

export async function readHubFile(port: number, home = homeDir()): Promise<HubInfo | null> {
  try {
    const data = JSON.parse(await readFile(hubPath(port, home), "utf8")) as Partial<HubInfo>;
    if (typeof data.token !== "string" || typeof data.port !== "number") return null;
    return {
      port: data.port,
      pid: typeof data.pid === "number" ? data.pid : 0,
      token: data.token,
      startedAt: typeof data.startedAt === "string" ? data.startedAt : "",
      version: typeof data.version === "string" ? data.version : "?",
    };
  } catch {
    return null;
  }
}

/** Apaga o arquivo só se ainda for deste hub (outro pode ter assumido a porta depois). */
export async function removeHubFile(port: number, token: string, home = homeDir()): Promise<void> {
  const current = await readHubFile(port, home);
  if (current?.token !== token) return;
  await unlink(hubPath(port, home)).catch(() => undefined);
}
