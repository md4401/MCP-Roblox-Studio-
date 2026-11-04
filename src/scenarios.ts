import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

/**
 * Testes salvos (regressão): os parâmetros de um studio_run_playtest guardados em `.roblox-ai/tests/<nome>.json`,
 * para rodar de novo depois de cada mudança (um por um ou todos de uma vez).
 */

export interface Scenario {
  name: string;
  durationSeconds?: number;
  players?: number;
  serverChecks?: string;
  clientChecks?: string;
  screenshots?: number[];
  shotOnMark?: boolean;
  checkUi?: boolean;
  explore?: boolean;
  savedAt?: string;
}

/** Quantos testes salvos o "all" roda numa chamada (cada um abre o Play). */
export const MAX_SCENARIOS_PER_RUN = 10;

/** Nome de arquivo seguro: letras, números, - e _ (acentos e espaços viram -). */
export function scenarioName(raw: string): string {
  const name = raw
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  if (!name || name === "all") throw new Error(`nome de teste inválido: "${raw}" (use letras, números, - e _; "all" é reservado)`);
  return name;
}

export async function saveScenario(dir: string, scenario: Scenario): Promise<string> {
  const name = scenarioName(scenario.name);
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${name}.json`);
  const tmp = `${file}.${randomUUID().slice(0, 8)}.tmp`;
  const data: Scenario = { ...scenario, name, savedAt: new Date().toISOString() };
  await writeFile(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  await rename(tmp, file);
  return file;
}

export async function listScenarios(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir))
      .filter((f) => f.endsWith(".json"))
      .map((f) => f.slice(0, -5))
      .sort();
  } catch {
    return [];
  }
}

export async function loadScenario(dir: string, raw: string): Promise<Scenario> {
  const name = scenarioName(raw);
  let text: string;
  try {
    text = await readFile(join(dir, `${name}.json`), "utf8");
  } catch {
    const known = await listScenarios(dir);
    throw new Error(`teste salvo "${name}" não existe${known.length ? `; salvos: ${known.join(", ")}` : " (nenhum teste salvo ainda: use save)"}`);
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`o teste salvo "${name}" está corrompido (JSON inválido): apague ${join(dir, `${name}.json`)} ou salve de novo`);
  }
  if (!data || typeof data !== "object") throw new Error(`o teste salvo "${name}" está corrompido`);
  const d = data as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const bool = (v: unknown) => (typeof v === "boolean" ? v : undefined);
  return {
    name,
    durationSeconds: num(d.durationSeconds),
    players: num(d.players),
    serverChecks: str(d.serverChecks),
    clientChecks: str(d.clientChecks),
    screenshots: Array.isArray(d.screenshots) ? d.screenshots.filter((t): t is number => typeof t === "number") : undefined,
    shotOnMark: bool(d.shotOnMark),
    checkUi: bool(d.checkUi),
    explore: bool(d.explore),
    savedAt: str(d.savedAt),
  };
}
