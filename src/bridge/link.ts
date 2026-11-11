import type { ChatHandler, StudioSession } from "./protocol.js";
import type { ShotRequestHandler } from "./play.js";

/**
 * O que as ferramentas usam para falar com o Studio. Duas implementações:
 * - StudioBridge (server.ts): a ponte de verdade, que o plugin acessa na porta 44877 (o "hub");
 * - RemoteBridge (remote.ts): uma sessão do Claude que chegou depois e passa pelo hub.
 * O SharedBridge (shared.ts) escolhe o papel ao iniciar e troca quando o hub fecha.
 */

/** Lugar do Studio ligado ao projeto (para escolher a janela certa quando há várias). */
export interface PlaceLink {
  placeId?: number;
  gameId?: number;
  placeName?: string;
}

/** Para qual janela do Studio vão os comandos desta sessão. */
export interface StudioTarget {
  /** Janela fixada com studio_status use (windowId). */
  pin?: string;
  /** Lugar ligado ao projeto da sessão. */
  place?: PlaceLink;
}

/** Uma janela do Studio conectada à ponte. */
export interface WindowInfo {
  windowId: string;
  sessionId: string;
  placeName?: string;
  placeId?: number;
  gameId?: number;
  pluginVersion?: string;
  protocolVersion?: number;
  connectedAt: string;
  /** Esta conexão substituiu outra da mesma janela que ainda estava ativa. */
  replacedPrevious?: boolean;
  /** Há um jogo (studio_play / playtest com prints) rodando nesta janela. */
  playing?: boolean;
}

/** Uma sessão do Claude ligada à ponte (o hub também é uma). */
export interface ClientInfo {
  clientId: string;
  label: string;
  projectDir?: string;
  place?: PlaceLink;
  /** É a sessão que abriu a porta (o hub). */
  hub?: boolean;
  /** Último comando e quando (para o studio_status mostrar o que cada sessão está fazendo). */
  lastCommand?: string;
  lastCommandAt?: string;
}

export interface LinkStatus {
  role: "hub" | "client" | "off";
  port: number;
  error?: string;
  label: string;
  clientId: string;
  windows: WindowInfo[];
  clients: ClientInfo[];
  /** A janela que esta sessão usa agora (ou o motivo de não haver uma). */
  window?: WindowInfo;
  windowProblem?: string;
  /** Último /hello recusado por falta do código de pareamento (plugin antigo ou copiado à mão). */
  refusedPlugin?: RefusedPlugin;
}

export interface RefusedPlugin {
  at: string;
  placeName?: string;
  pluginVersion?: string;
}

/** Sessão de jogo ao vivo (studio_play, prints pedidos pelo jogo) desta sessão do Claude. */
export interface PlayLink {
  readonly active: boolean;
  open(timeoutMs: number, opts?: { onShot?: ShotRequestHandler }): { token: string; hello: Promise<void> };
  send(op: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  close(reason?: string): void;
  matches(token: unknown): boolean;
}

export interface StudioLink {
  readonly port: number;
  readonly startError: string | null;
  call<T = unknown>(type: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
  readonly play: PlayLink;
  /** Quem recebe as mensagens do painel de chat endereçadas a esta sessão. */
  onChat: ChatHandler | null;
  /** Rótulo desta sessão (aparece no Studio: Ctrl+Z, chat, status). */
  label: string;
  /** Janela fixada e lugar do projeto: decidem para qual janela os comandos vão. */
  target: StudioTarget;
  /** Estado da ponte, das janelas do Studio e das sessões do Claude. */
  status(): Promise<LinkStatus>;
  /** A janela que esta sessão usaria agora (síncrono; no cliente, o último estado conhecido). */
  readonly session: StudioSession | null;
}

/** Escolhe a janela de um alvo. Devolve a janela ou o motivo (nenhuma, a fixada sumiu, várias sem critério). */
export function resolveWindow(windows: WindowInfo[], target: StudioTarget): WindowInfo | { problem: string } {
  if (windows.length === 0) {
    return { problem: "nenhuma janela do Roblox Studio está conectada (abra o Studio e clique em Conectar no plugin)" };
  }
  if (target.pin) {
    const pinned = windows.find((w) => w.windowId === target.pin);
    if (pinned) return pinned;
    if (windows.length > 1) {
      return { problem: `a janela do Studio escolhida desconectou; escolha outra com studio_status use (abertas: ${describeWindows(windows)})` };
    }
  }
  const place = target.place;
  if (place && windows.length > 1) {
    const matches = windows.filter((w) => placeMatches(w, place));
    if (matches.length >= 1) return [...matches].sort((a, b) => b.connectedAt.localeCompare(a.connectedAt))[0];
  }
  if (windows.length === 1) return windows[0];
  return {
    problem: `há ${windows.length} janelas do Studio conectadas (${describeWindows(windows)}): escolha uma com studio_status use: "<nome do lugar>", ou ligue o projeto ao lugar com project_games link`,
  };
}

export function placeMatches(w: PlaceLink, place: PlaceLink): boolean {
  if (place.placeId && w.placeId && place.placeId > 0) return w.placeId === place.placeId;
  if (place.gameId && w.gameId && place.gameId > 0) return w.gameId === place.gameId;
  return !!place.placeName && !!w.placeName && place.placeName.toLowerCase() === w.placeName.toLowerCase();
}

export function describeWindows(windows: WindowInfo[]): string {
  return windows.map((w) => `"${w.placeName ?? "?"}"${w.placeId ? ` (placeId ${w.placeId})` : ""}`).join(", ");
}

/** Acha uma janela pelo que o usuário escreveu: windowId, placeId ou o nome do lugar (ou parte dele). */
export function findWindow(windows: WindowInfo[], query: string): WindowInfo | undefined {
  const q = query.trim().toLowerCase();
  if (!q) return undefined;
  return (
    windows.find((w) => w.windowId.toLowerCase() === q) ??
    windows.find((w) => String(w.placeId ?? "") === q) ??
    windows.find((w) => (w.placeName ?? "").toLowerCase() === q) ??
    windows.find((w) => (w.placeName ?? "").toLowerCase().includes(q))
  );
}
