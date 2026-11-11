/**
 * Protocolo entre o servidor MCP (Node) e o plugin do Roblox Studio (Luau).
 *
 * O plugin não pode abrir um servidor, então ele faz long-poll:
 *   POST /hello              -> anuncia a sessão do Studio (com o código de pareamento) e recebe um sessionId
 *   GET  /poll?session=<id>  -> recebe o próximo comando (200) ou nada (204)
 *   POST /result             -> devolve o resultado de um comando
 *   POST /chat?session=<id>  -> mensagem do painel de chat do Studio (texto ou veredito de permissão)
 *   GET  /health             -> estado da ponte
 *
 * Várias janelas do Studio podem ficar conectadas ao mesmo tempo, cada uma com o seu windowId (plugin novo).
 * Um /hello com o mesmo windowId (ou de um plugin antigo, sem windowId) substitui a sessão anterior daquela
 * janela, e os polls da sessão antiga recebem 409 com reason "superseded".
 * Outras sessões do Claude chegam pela ponte compartilhada (rotas /relay/*, ver server.ts).
 *
 * Protocolo 4: o /hello leva `token` (código de pareamento, ver pairing.ts) e o plugin continua buscando comandos
 * leves (LIGHT_COMMANDS) enquanto executa um comando pesado, como um playtest.
 */

export const PROTOCOL_VERSION = 4;

/**
 * Comandos leves: rápidos, sem alterar o lugar. O plugin os executa na hora, mesmo no meio de um comando pesado
 * (o chat continua respondendo durante um studio_play). A lista é repetida no plugin (LIGHT_COMMANDS); um teste confere.
 */
export const LIGHT_COMMANDS: ReadonlySet<string> = new Set(["chat_append", "status", "get_output", "clear_output", "screenshot_check"]);

/** Primeiro protocolo em que o plugin atende comandos leves enquanto está ocupado. */
export const LIGHT_LANE_PROTOCOL = 4;
export const DEFAULT_PORT = 44877;

/** Comando enviado ao plugin. */
export interface BridgeCommand {
  id: string;
  type: string;
  params: Record<string, unknown>;
  /** Rótulo da sessão do Claude que mandou (aparece no Ctrl+Z e no status do chat). */
  origin?: string;
}

/** Resultado devolvido pelo plugin. */
export type BridgeResult =
  | { id: string; ok: true; data?: unknown }
  | { id: string; ok: false; error: string };

/** Informações enviadas pelo plugin em /hello. */
export interface StudioSession {
  sessionId: string;
  /** Identifica a janela do Studio (o plugin sorteia ao carregar); "legacy" para plugins antigos. */
  windowId: string;
  placeName?: string;
  placeId?: number;
  gameId?: number;
  pluginVersion?: string;
  protocolVersion?: number;
  connectedAt: string;
  /** Esta sessão substituiu outra que ainda estava ativa (outra janela do Studio, ou outro processo local). */
  replacedPrevious?: boolean;
}

/** Corpo do 401 do /hello quando o código de pareamento falta ou não confere. */
export const PAIRING_REQUIRED =
  "plugin sem o código de pareamento deste computador: rode npm run install-plugin e reinicie o Roblox Studio";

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
export type ChatInbound = (
  | { kind: "message"; text: string; selection?: (string | SelectionItem)[] }
  /** Imagem anexada pelo botão do painel (base64), com um texto opcional. */
  | { kind: "attachment"; name: string; data: string; text?: string }
  /** Aviso do painel para o Claude (ex.: o usuário desfez a última resposta). */
  | { kind: "note"; text: string }
  | { kind: "verdict"; requestId: string; behavior: "allow" | "deny" }
) & {
  /** Sessão do Claude que deve receber (escolhida no seletor do painel); sem isso, a padrão daquela janela. */
  target?: string;
};

export type ChatHandler = (input: ChatInbound) => Promise<{ ok: boolean; error?: string; file?: string }>;
