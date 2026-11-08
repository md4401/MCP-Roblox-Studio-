import { ClientError } from "./errors.js";
import type { ChatInbound, SelectionItem } from "./protocol.js";

/** Corpo do POST /chat: até 8 MB de imagem em base64 (≈ 11 MB de texto). */
export const CHAT_MAX_BODY_BYTES = 12 * 1024 * 1024;

const REQUEST_ID = /^[a-km-z]{5}$/;

function parseChatBody(body: unknown): ChatInbound {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new ClientError("o corpo do /chat deve ser um objeto JSON");
  }
  const b = body as Record<string, unknown>;
  if (b.kind === "message") {
    if (typeof b.text !== "string") throw new ClientError("text deve ser texto");
    const selection = Array.isArray(b.selection)
      ? b.selection
          .map(parseSelectionItem)
          .filter((p): p is string | SelectionItem => p !== undefined)
          .slice(0, 20)
      : undefined;
    return { kind: "message", text: b.text, selection };
  }
  if (b.kind === "attachment") {
    if (typeof b.name !== "string" || !b.name.trim() || b.name.length > 200) throw new ClientError("name inválido");
    if (typeof b.data !== "string" || !b.data) throw new ClientError("data deve ser a imagem em base64");
    return { kind: "attachment", name: b.name, data: b.data, text: typeof b.text === "string" ? b.text : undefined };
  }
  if (b.kind === "note") {
    if (typeof b.text !== "string" || !b.text.trim()) throw new ClientError("text deve ser texto");
    return { kind: "note", text: b.text.slice(0, 500) };
  }
  if (b.kind === "verdict") {
    if (typeof b.requestId !== "string" || !REQUEST_ID.test(b.requestId)) throw new ClientError("requestId inválido");
    if (b.behavior !== "allow" && b.behavior !== "deny") throw new ClientError("behavior deve ser allow ou deny");
    return { kind: "verdict", requestId: b.requestId, behavior: b.behavior };
  }
  throw new ClientError('kind deve ser "message", "attachment", "note" ou "verdict"');
}

/** Um item da seleção: texto (plugin antigo) ou objeto com caminho e detalhes (números saneados). */
function parseSelectionItem(value: unknown): string | SelectionItem | undefined {
  if (typeof value === "string") return value.slice(0, 300);
  if (typeof value !== "object" || value === null) return undefined;
  const v = value as Record<string, unknown>;
  if (typeof v.path !== "string") return undefined;
  const vec = (x: unknown) =>
    Array.isArray(x) && x.length === 3 && x.every((n) => typeof n === "number" && Number.isFinite(n)) ? (x as number[]) : undefined;
  const int = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? Math.round(x) : undefined);
  return {
    path: v.path.slice(0, 300),
    class: typeof v.class === "string" ? v.class.slice(0, 60) : undefined,
    size: vec(v.size),
    position: vec(v.position),
    children: int(v.children),
    lines: int(v.lines),
    preview: typeof v.preview === "string" ? v.preview.slice(0, 300) : undefined,
  };
}


/** Corpo do /chat validado; `target` diz para qual sessão do Claude vai (o painel escolhe no seletor). */
export function parseChatInbound(body: unknown): ChatInbound {
  const input = parseChatBody(body);
  const raw = (body as Record<string, unknown>).target;
  const target = typeof raw === "string" && raw.trim() ? raw.trim().slice(0, 100) : undefined;
  return target ? { ...input, target } : input;
}
