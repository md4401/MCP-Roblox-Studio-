import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { homeDir } from "../bridge/hubFile.js";
import { placeMatches, type PlaceLink, type StudioLink, type WindowInfo } from "../bridge/link.js";
import { withFileLock, type ProjectStore } from "./store.js";

/**
 * Lista global dos seus jogos (~/.roblox-ai-game-builder/jogos.json): cada projeto, a pasta, o lugar do Studio
 * ligado e quando foi aberto. Serve para achar o projeto do lugar aberto no Studio e trocar de jogo sem reabrir o Claude.
 */

export interface GameEntry {
  dir: string;
  name: string;
  genre?: string;
  place?: PlaceLink;
  lastOpenedAt: string;
}

const sameDir = (a: string, b: string) =>
  process.platform === "win32" || process.platform === "darwin" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);

export class GameRegistry {
  readonly file: string;

  constructor(private readonly home: string = homeDir()) {
    this.file = join(home, "jogos.json");
  }

  async list(): Promise<GameEntry[]> {
    try {
      const data = JSON.parse(await readFile(this.file, "utf8")) as { games?: unknown };
      if (!Array.isArray(data.games)) return [];
      return data.games.filter(
        (g): g is GameEntry => typeof g === "object" && g !== null && typeof (g as GameEntry).dir === "string" && typeof (g as GameEntry).name === "string",
      );
    } catch {
      return [];
    }
  }

  private async write(games: GameEntry[]): Promise<void> {
    await mkdir(this.home, { recursive: true });
    const tmp = `${this.file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(tmp, JSON.stringify({ version: 1, games }, null, 2) + "\n", "utf8");
    await rename(tmp, this.file);
  }

  /** Acrescenta ou atualiza o jogo da pasta (e marca como aberto agora). */
  upsert(entry: { dir: string; name: string; genre?: string; place?: PlaceLink | null }): Promise<GameEntry> {
    return withFileLock(join(this.home, "jogos.d"), async () => {
      const games = await this.list();
      const dir = resolve(entry.dir);
      const existing = games.find((g) => sameDir(g.dir, dir));
      const next: GameEntry = {
        dir,
        name: entry.name,
        ...(entry.genre ? { genre: entry.genre } : existing?.genre ? { genre: existing.genre } : {}),
        ...(entry.place === null ? {} : entry.place ? { place: entry.place } : existing?.place ? { place: existing.place } : {}),
        lastOpenedAt: new Date().toISOString(),
      };
      await this.write([next, ...games.filter((g) => g !== existing)]);
      return next;
    });
  }

  /** Acha um jogo pelo nome (igual, depois parte do nome) ou pela pasta. */
  async find(query: string): Promise<GameEntry | undefined> {
    const games = await this.list();
    const q = query.trim().toLowerCase();
    return (
      games.find((g) => sameDir(g.dir, query)) ??
      games.find((g) => g.name.toLowerCase() === q) ??
      games.find((g) => g.name.toLowerCase().includes(q))
    );
  }

  /** Jogos ligados a este lugar do Studio. */
  async byPlace(place: PlaceLink): Promise<GameEntry[]> {
    return (await this.list()).filter((g) => g.place && placeMatches(place, g.place));
  }
}

/** A pasta tem um projeto (.roblox-ai/project.json)? */
export function hasProject(dir: string): boolean {
  return existsSync(join(dir, ".roblox-ai", "project.json"));
}

function placeOf(w: WindowInfo): PlaceLink {
  return {
    ...(w.placeId ? { placeId: w.placeId } : {}),
    ...(w.gameId ? { gameId: w.gameId } : {}),
    ...(w.placeName ? { placeName: w.placeName } : {}),
  };
}

function describePlace(p: PlaceLink): string {
  return `"${p.placeName ?? "?"}"${p.placeId ? ` (placeId ${p.placeId})` : ""}`;
}

/**
 * Nome e lugar desta sessão a partir do projeto: o rótulo aparece no Studio (Ctrl+Z, chat) e o lugar escolhe a
 * janela quando há várias abertas.
 */
export async function syncSessionIdentity(store: ProjectStore, bridge: StudioLink, fallbackLabel?: string): Promise<void> {
  const data = await store.tryLoad().catch(() => null);
  if (data) bridge.label = process.env.RAGB_SESSION_NAME?.trim() || data.name;
  else if (fallbackLabel) bridge.label = fallbackLabel;
  const place = data?.studio ? { placeId: data.studio.placeId, gameId: data.studio.gameId, placeName: data.studio.placeName } : undefined;
  bridge.target = { ...bridge.target, place };
}

/**
 * Avisos do projeto sobre a janela do Studio em uso:
 * - projeto sem lugar ligado: liga a esta janela (e avisa);
 * - lugar diferente do ligado: avisa como resolver;
 * - pasta sem projeto, mas o lugar é de um projeto conhecido: diz qual e onde.
 */
export async function projectNotes(
  store: ProjectStore,
  bridge: StudioLink,
  window: WindowInfo | undefined,
  registry = new GameRegistry(),
): Promise<string | undefined> {
  const data = await store.tryLoad().catch(() => null);
  if (data) {
    if (!window) return undefined;
    const current = placeOf(window);
    if (!data.studio) {
      if (!current.placeName && !current.placeId) return undefined;
      await store.linkStudio(current);
      await registry.upsert({ dir: store.root, name: data.name, genre: data.genre, place: current }).catch(() => undefined);
      bridge.target = { ...bridge.target, place: current };
      return `Liguei o projeto "${data.name}" ao lugar ${describePlace(current)} do Studio: com várias janelas abertas, esta sessão usa a deste lugar (project_games unlink desfaz).`;
    }
    if (!placeMatches(current, data.studio)) {
      return (
        `Atenção: o Studio está no lugar ${describePlace(current)}, mas o projeto "${data.name}" é do lugar ${describePlace(data.studio)}. ` +
        'Abra o lugar certo no Studio, troque de projeto (project_games open) ou religue este projeto a este lugar (project_games link).'
      );
    }
    return undefined;
  }
  if (!window) return undefined;
  const known = (await registry.byPlace(placeOf(window))).filter((g) => hasProject(g.dir) && !sameDirSafe(g.dir, store.root));
  if (known.length === 0) return undefined;
  const game = known[0];
  return `Esta pasta (${store.root}) não tem projeto, mas o lugar ${describePlace(placeOf(window))} é do jogo "${game.name}" em ${game.dir}: use project_games open "${game.name}" para continuar nele.`;
}

function sameDirSafe(a: string, b: string): boolean {
  return sameDir(a, b);
}
