/**
 * Protocolo entre o servidor MCP (Node) e o plugin do Roblox Studio (Luau).
 *
 * O plugin não pode abrir um servidor, então ele faz long-poll:
 *   POST /hello   -> anuncia a sessão do Studio
 *   GET  /poll    -> recebe o próximo comando (200) ou nada (204)
 *   POST /result  -> devolve o resultado de um comando
 *   GET  /health  -> estado da ponte
 */

export const PROTOCOL_VERSION = 1;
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
  placeName?: string;
  placeId?: number;
  gameId?: number;
  pluginVersion?: string;
  protocolVersion?: number;
  connectedAt: string;
}

export function isBridgeResult(value: unknown): value is BridgeResult {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "string" || typeof v.ok !== "boolean") return false;
  if (v.ok === false && typeof v.error !== "string") return false;
  return true;
}
