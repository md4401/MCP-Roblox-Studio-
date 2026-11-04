/**
 * Protocolo entre o servidor MCP (Node) e o plugin do Roblox Studio (Luau).
 *
 * O plugin não pode abrir um servidor, então ele faz long-poll:
 *   POST /hello              -> anuncia a sessão do Studio e recebe um sessionId
 *   GET  /poll?session=<id>  -> recebe o próximo comando (200) ou nada (204)
 *   POST /result             -> devolve o resultado de um comando
 *   POST /chat?session=<id>  -> mensagem do painel de chat do Studio (texto ou veredito de permissão)
 *   GET  /health             -> estado da ponte
 *
 * Só uma janela do Studio fica ativa por vez: um /hello novo substitui a sessão anterior,
 * e os polls da sessão antiga recebem 409 com reason "superseded".
 */

export const PROTOCOL_VERSION = 2;
export const DEFAULT_PORT = 44877;

/** Comando enviado ao plugin. */
export interface BridgeCommand {
  id: string;
  type: string;
  params: Record<string, unknown>;
}

/** Resultado devolvido pelo plugin. */
export type BridgeResult =
  | { id: string; ok: true; data?: unknown }
  | { id: string; ok: false; error: string };

/** Informações enviadas pelo plugin em /hello. */
export interface StudioSession {
  sessionId: string;
  placeName?: string;
  placeId?: number;
  gameId?: number;
  pluginVersion?: string;
  protocolVersion?: number;
  connectedAt: string;
  /** Esta sessão substituiu outra que ainda estava ativa (outra janela do Studio, ou outro processo local). */
  replacedPrevious?: boolean;
}

/** Motivos de um 409 no /poll. */
export type PollConflictReason = "no_session" | "superseded";

export function isBridgeResult(value: unknown): value is BridgeResult {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "string" || typeof v.ok !== "boolean") return false;
  if (v.ok === false && typeof v.error !== "string") return false;
  return true;
}

/** Um item da seleção do Studio mandado junto com a mensagem (o plugin antigo manda só o caminho). */
export interface SelectionItem {
  path: string;
  class?: string;
  /** Tamanho [x, y, z] em studs (peças e modelos). */
  size?: number[];
  /** Posição [x, y, z] do centro. */
  position?: number[];
  children?: number;
  /** Scripts: número de linhas e o começo do código. */
  lines?: number;
  preview?: string;
}

/** Corpo de POST /chat: o que o painel de chat do Studio envia ao servidor. */
export type ChatInbound =
  | { kind: "message"; text: string; selection?: (string | SelectionItem)[] }
  /** Imagem anexada pelo botão do painel (base64), com um texto opcional. */
  | { kind: "attachment"; name: string; data: string; text?: string }
  /** Aviso do painel para o Claude (ex.: o usuário desfez a última resposta). */
  | { kind: "note"; text: string }
  | { kind: "verdict"; requestId: string; behavior: "allow" | "deny" };

export type ChatHandler = (input: ChatInbound) => Promise<{ ok: boolean; error?: string; file?: string }>;
