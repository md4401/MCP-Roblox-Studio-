import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";

/**
 * Sincronização dos scripts do Studio com arquivos .luau (estilo Rojo):
 *   ServerScriptService/Combate/Dano (ModuleScript) -> <dir>/ServerScriptService/Combate/Dano.luau
 *   Script      -> .server.luau
 *   LocalScript -> .client.luau
 *   ModuleScript-> .luau
 * O manifesto <dir>/.sync.json guarda o hash de cada script no último pull/push para detectar
 * o que mudou no disco, no Studio ou nos dois (conflito).
 */

export type ScriptClass = "Script" | "LocalScript" | "ModuleScript";

export const MANIFEST_FILE = ".sync.json";

export interface ManifestEntry {
  path: string;
  className: ScriptClass;
  hash: string;
}

export interface Manifest {
  version: 1;
  updatedAt: string;
  /** Chave: caminho relativo do arquivo, sempre com "/". */
  files: Record<string, ManifestEntry>;
}

export interface StudioScript {
  path: string;
  className: string;
  source?: string;
  ambiguous?: boolean;
}

const EXTENSIONS: Record<ScriptClass, string> = {
  Script: ".server.luau",
  LocalScript: ".client.luau",
  ModuleScript: ".luau",
};

// Caracteres que não podem aparecer em nomes de arquivo (Windows) e o próprio "%" usado no escape.
// eslint-disable-next-line no-control-regex
const UNSAFE = /[%<>:"/\\|?*\u0000-\u001f]/g;
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

export function normalizeSource(source: string): string {
  return source.replace(/\r\n/g, "\n");
}

export function hashSource(source: string): string {
  return createHash("sha256").update(normalizeSource(source), "utf8").digest("hex");
}

function encodeSegment(name: string): string {
  let out = name.replace(UNSAFE, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
  // Windows não aceita nomes terminados em ponto/espaço nem nomes reservados.
  out = out.replace(/[. ]$/, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  if (RESERVED.test(out) || out === "" || out === "." || out === "..") out = `%${out}`;
  return out;
}

function decodeSegment(name: string): string {
  if (name.startsWith("%") && RESERVED.test(name.slice(1))) return name.slice(1);
  return name.replace(/%([0-9A-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

export function isScriptClass(className: string): className is ScriptClass {
  return className in EXTENSIONS;
}

/** Caminho do Studio + classe -> caminho relativo do arquivo (com "/"). */
export function toFilePath(studioPath: string, className: ScriptClass): string {
  const segments = studioPath.split("/").filter(Boolean);
  const name = segments.pop()!;
  // Um nome terminado em ".server"/".client" (ex.: ModuleScript "Dano.server") viraria "Dano.server.luau" e voltaria
  // do disco como Script: o ponto é escapado ("Dano%2Eserver.luau").
  const file = encodeSegment(name).replace(/\.(server|client)$/i, "%2E$1");
  return [...segments.map(encodeSegment), file + EXTENSIONS[className]].join("/");
}

/** Caminho relativo do arquivo -> caminho do Studio + classe (ou null se não for um .luau de script). */
export function fromFilePath(relPath: string): { path: string; className: ScriptClass } | null {
  const segments = relPath.split(/[\\/]/).filter(Boolean);
  const file = segments.pop();
  if (!file || segments.length === 0) return null;
  let className: ScriptClass;
  let base: string;
  if (file.endsWith(".server.luau")) [className, base] = ["Script", file.slice(0, -".server.luau".length)];
  else if (file.endsWith(".client.luau")) [className, base] = ["LocalScript", file.slice(0, -".client.luau".length)];
  else if (file.endsWith(".luau")) [className, base] = ["ModuleScript", file.slice(0, -".luau".length)];
  else return null;
  if (!base) return null;
  return { path: [...segments, base].map(decodeSegment).join("/"), className };
}

export class ManifestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ManifestError";
  }
}

/**
 * Lê o manifesto. Sem arquivo = primeiro pull. Arquivo corrompido é um erro (e não um "primeiro pull" silencioso,
 * que faria todo arquivo do disco parecer novo ou em conflito).
 */
export async function readManifest(dir: string): Promise<Manifest> {
  const path = join(dir, MANIFEST_FILE);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, updatedAt: new Date(0).toISOString(), files: {} };
    throw new ManifestError(`não consegui ler ${path}: ${(err as Error).message}`);
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    data = undefined;
  }
  const files = (data as Manifest | undefined)?.files;
  if (typeof files !== "object" || files === null || Array.isArray(files)) {
    throw new ManifestError(
      `o manifesto ${path} está corrompido. Apague esse arquivo e rode studio_pull_scripts (arquivos editados no disco aparecem como conflito; use force só se puder descartá-los).`,
    );
  }
  return data as Manifest;
}

export async function writeManifest(dir: string, manifest: Manifest): Promise<void> {
  manifest.updatedAt = new Date().toISOString();
  await mkdir(dir, { recursive: true });
  // Sufixo aleatório: dois syncs ao mesmo tempo (no mesmo processo) não escrevem no mesmo arquivo temporário.
  const tmp = join(dir, `${MANIFEST_FILE}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  await writeFile(tmp, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  await rename(tmp, join(dir, MANIFEST_FILE));
}

/** Lista os arquivos .luau sob dir (caminhos relativos com "/"). */
export async function listLocalFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (current: string) => {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && entry.name.endsWith(".luau")) out.push(relative(dir, full).split(sep).join("/"));
    }
  };
  await walk(dir);
  return out.sort();
}

export async function readLocal(dir: string, rel: string): Promise<string | null> {
  try {
    return normalizeSource(await readFile(join(dir, ...rel.split("/")), "utf8"));
  } catch {
    return null;
  }
}

export async function writeLocal(dir: string, rel: string, source: string): Promise<void> {
  const full = join(dir, ...rel.split("/"));
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, source, "utf8");
}

export async function removeLocal(dir: string, rel: string): Promise<void> {
  await rm(join(dir, ...rel.split("/")), { force: true });
}

export interface PullPlan {
  write: { rel: string; entry: ManifestEntry; source: string }[];
  /** Arquivo mudou no disco desde o último sync e o Studio tem outra versão: não sobrescreve sem force. */
  conflicts: { rel: string; path: string }[];
  /** Script sumiu do Studio; o arquivo local não foi editado e pode ser removido. */
  remove: string[];
  /** Script sumiu do Studio, mas o arquivo local foi editado: fica, e é avisado. */
  keptDeleted: string[];
  skipped: { path: string; reason: string }[];
}

/**
 * Entrada do manifesto para um arquivo, ignorando maiúsculas quando não há uma exata: no Windows e no macOS
 * "Dano.luau" e "dano.luau" são o mesmo arquivo, então uma renomeação só de maiúsculas no Studio não é um arquivo novo.
 */
export function manifestEntryFor(manifest: Manifest, rel: string): ManifestEntry | undefined {
  const exact = manifest.files[rel];
  if (exact) return exact;
  const lower = rel.toLowerCase();
  for (const [key, entry] of Object.entries(manifest.files)) if (key.toLowerCase() === lower) return entry;
  return undefined;
}

/**
 * Decide o que um pull faz, sem tocar no disco.
 * `complete` = a lista do Studio veio inteira. Quando o plugin corta a lista (lugar com scripts demais), um script
 * ausente pode só não ter sido listado: nada é planejado para remoção.
 * Quem aplica o plano deve fazer as remoções ANTES das gravações (renomeação só de maiúsculas: remover o nome
 * antigo e depois gravar o novo; na ordem contrária, num disco que ignora maiúsculas, o arquivo novo seria apagado).
 */
export async function planPull(
  dir: string,
  manifest: Manifest,
  scripts: StudioScript[],
  force: boolean,
  root = "game",
  complete = true,
): Promise<PullPlan> {
  const plan: PullPlan = { write: [], conflicts: [], remove: [], keptDeleted: [], skipped: [] };
  const seen = new Set<string>();
  for (const script of scripts) {
    if (!isScriptClass(script.className)) {
      plan.skipped.push({ path: script.path, reason: `classe ${script.className} não sincronizada` });
      continue;
    }
    if (script.ambiguous) {
      plan.skipped.push({ path: script.path, reason: "outra instância com o mesmo nome no mesmo lugar (caminho ambíguo)" });
      continue;
    }
    if (script.source === undefined) {
      plan.skipped.push({ path: script.path, reason: "não foi possível ler o código" });
      continue;
    }
    const rel = toFilePath(script.path, script.className);
    if (seen.has(rel.toLowerCase())) {
      plan.skipped.push({ path: script.path, reason: "nome igual a outro script ignorando maiúsculas (conflita no disco)" });
      continue;
    }
    seen.add(rel.toLowerCase());
    const source = normalizeSource(script.source);
    const entry: ManifestEntry = { path: script.path, className: script.className, hash: hashSource(source) };
    const local = await readLocal(dir, rel);
    const known = manifestEntryFor(manifest, rel);
    const localEdited = local !== null && (!known || hashSource(local) !== known.hash);
    if (local !== null && hashSource(local) === entry.hash) {
      plan.write.push({ rel, entry, source }); // igual: só atualiza o manifesto
    } else if (localEdited && !force) {
      plan.conflicts.push({ rel, path: script.path });
    } else {
      plan.write.push({ rel, entry, source });
    }
  }
  const studioRels = new Set(
    scripts.filter((s) => isScriptClass(s.className)).map((s) => toFilePath(s.path, s.className as ScriptClass)),
  );
  const underRoot = (path: string) => root === "game" || root === "" || path === root || path.startsWith(`${root}/`);
  if (!complete) return plan;
  for (const [rel, known] of Object.entries(manifest.files)) {
    // Um pull parcial (root) não pode apagar arquivos de scripts fora dele.
    if (studioRels.has(rel) || !underRoot(known.path)) continue;
    const local = await readLocal(dir, rel);
    if (local === null) continue;
    if (hashSource(local) === known.hash || force) plan.remove.push(rel);
    else plan.keptDeleted.push(rel);
  }
  return plan;
}

export type LocalChangeKind = "modified" | "added";

export interface LocalChange {
  rel: string;
  path: string;
  className: ScriptClass;
  source: string;
  kind: LocalChangeKind;
  baseHash?: string;
}

/** Arquivos novos ou editados no disco desde o último sync, e os que foram apagados. */
export async function localChanges(
  dir: string,
  manifest: Manifest,
): Promise<{ changes: LocalChange[]; deleted: ManifestEntry[]; invalid: string[] }> {
  const changes: LocalChange[] = [];
  const invalid: string[] = [];
  const files = await listLocalFiles(dir);
  for (const rel of files) {
    const mapped = fromFilePath(rel);
    if (!mapped) {
      invalid.push(rel);
      continue;
    }
    const source = (await readLocal(dir, rel))!;
    const known = manifest.files[rel];
    if (!known) changes.push({ rel, ...mapped, source, kind: "added" });
    else if (hashSource(source) !== known.hash) changes.push({ rel, ...mapped, source, kind: "modified", baseHash: known.hash });
  }
  const present = new Set(files);
  const deleted = Object.entries(manifest.files)
    .filter(([rel]) => !present.has(rel))
    .map(([, entry]) => entry);
  return { changes, deleted, invalid };
}
