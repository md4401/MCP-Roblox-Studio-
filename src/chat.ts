import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { StudioLink } from "./bridge/link.js";
import type { ChatInbound, SelectionItem } from "./bridge/protocol.js";
import { decodeImage } from "./imageCompare.js";
import { dirOf, type DirRef } from "./paths.js";

/** Tamanho máximo de uma mensagem do chat (o resto é recusado com um aviso no painel). */
export const MAX_CHAT_CHARS = 4000;
const MIN_INTERVAL_MS = 1000;
const MAX_PENDING_PERMISSIONS = 50;
/** Maior imagem aceita pelo botão "Imagem" do painel. */
export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
/** A seleção mandada junto com a mensagem: no máximo estes itens e caracteres. */
const MAX_SELECTION_ITEMS = 10;
const MAX_SELECTION_CHARS = 2000;

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Uma linha por item da seleção: classe, tamanho, posição, filhos e, em scripts, o começo do código. */
export function formatSelection(items: (string | SelectionItem)[]): string {
  const lines: string[] = [];
  let size = 0;
  let shown = 0;
  for (const item of items.slice(0, MAX_SELECTION_ITEMS)) {
    let line: string;
    if (typeof item === "string") {
      line = `- ${item}`;
    } else {
      const bits = [
        item.class,
        item.size ? `${item.size.map(round1).join("×")} studs` : undefined,
        item.position ? `em (${item.position.map(round1).join(", ")})` : undefined,
        item.children !== undefined && item.children > 0 ? `${item.children} filho(s)` : undefined,
        item.lines !== undefined ? `${item.lines} linha(s)` : undefined,
      ].filter(Boolean);
      line = `- ${item.path}${bits.length ? ` (${bits.join(" · ")})` : ""}`;
      if (item.preview) line += `\n  começo: ${item.preview.replace(/\s+/g, " ").slice(0, 160)}`;
    }
    if (size + line.length > MAX_SELECTION_CHARS) break;
    lines.push(line);
    size += line.length + 1;
    shown += 1;
  }
  const hidden = items.length - shown;
  if (hidden > 0) lines.push(`- … e mais ${hidden}`);
  return lines.join("\n");
}

/** Extensão pelo conteúdo (não pelo nome): só PNG e JPEG. */
function imageKind(buf: Buffer): "png" | "jpg" | undefined {
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "png";
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8) return "jpg";
  return undefined;
}

function stamp(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** Capacidades que fazem o Claude Code tratar este servidor como um canal (channels, research preview). */
export const CHANNEL_CAPABILITIES = {
  experimental: { "claude/channel": {}, "claude/channel/permission": {} },
} as const;

const PermissionRequestSchema = z.object({
  method: z.literal("notifications/claude/channel/permission_request"),
  params: z.object({
    request_id: z.string(),
    tool_name: z.string(),
    description: z.string(),
    input_preview: z.string(),
  }),
});

/**
 * Chat do painel do Studio como canal do Claude Code: mensagens do painel viram
 * `notifications/claude/channel`; as respostas voltam pela ferramenta studio_chat_reply;
 * pedidos de permissão aparecem no painel com botões Permitir/Negar.
 */
export class ChatChannel {
  private lastSubmit = 0;
  private readonly pendingPermissions = new Set<string>();

  constructor(
    private readonly server: McpServer,
    private readonly bridge: StudioLink,
    private readonly now: () => number = () => Date.now(),
    /** Onde as imagens anexadas no painel são salvas (.roblox-ai/references). */
    private readonly referencesRef?: DirRef,
  ) {
    server.server.setNotificationHandler(PermissionRequestSchema, async ({ params }) => {
      this.pendingPermissions.add(params.request_id);
      if (this.pendingPermissions.size > MAX_PENDING_PERMISSIONS) {
        const oldest = this.pendingPermissions.values().next().value;
        if (oldest !== undefined) this.pendingPermissions.delete(oldest);
      }
      await this.append({
        kind: "permission",
        requestId: params.request_id,
        tool: params.tool_name,
        description: params.description,
        preview: params.input_preview,
      }).catch(() => undefined); // Studio fora do ar: o prompt continua no terminal.
    });
  }

  /** Entrada do POST /chat da ponte. */
  handle = async (input: ChatInbound): Promise<{ ok: boolean; error?: string; file?: string }> => {
    if (input.kind === "verdict") return this.verdict(input.requestId, input.behavior);
    if (input.kind === "attachment") return this.attachment(input.name, input.data, input.text);
    if (input.kind === "note") return this.note(input.text);
    return this.submit(input.text, input.selection);
  };

  private throttle(): string | undefined {
    const t = this.now();
    if (t - this.lastSubmit < MIN_INTERVAL_MS) return "devagar: uma mensagem por segundo";
    this.lastSubmit = t;
    return undefined;
  }

  private async send(content: string, meta: Record<string, string> = {}): Promise<void> {
    await this.server.server.notification({
      method: "notifications/claude/channel",
      params: { content, meta: { chat_id: "studio", ...meta } },
    });
  }

  async submit(rawText: string, selection?: (string | SelectionItem)[]): Promise<{ ok: boolean; error?: string }> {
    const text = rawText.trim();
    if (!text) return { ok: false, error: "mensagem vazia" };
    if (text.length > MAX_CHAT_CHARS) {
      return { ok: false, error: `mensagem grande demais (${text.length} de ${MAX_CHAT_CHARS} caracteres)` };
    }
    const slow = this.throttle();
    if (slow) return { ok: false, error: slow };
    await this.send(selection?.length ? `${text}\n\n[Seleção no Studio:\n${formatSelection(selection)}]` : text);
    return { ok: true };
  }

  /** Imagem anexada no painel: salva em .roblox-ai/references e avisa o Claude onde ela está. */
  async attachment(name: string, base64: string, rawText?: string): Promise<{ ok: boolean; error?: string; file?: string }> {
    const referencesDir = dirOf(this.referencesRef);
    if (!referencesDir) return { ok: false, error: "anexos precisam de uma pasta de projeto" };
    if (base64.length > Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 8) return { ok: false, error: "imagem grande demais (máximo 8 MB)" };
    const text = (rawText ?? "").trim();
    if (text.length > MAX_CHAT_CHARS) return { ok: false, error: `mensagem grande demais (${text.length} de ${MAX_CHAT_CHARS} caracteres)` };
    const buf = Buffer.from(base64, "base64");
    if (buf.length > MAX_ATTACHMENT_BYTES) return { ok: false, error: "imagem grande demais (máximo 8 MB)" };
    const kind = imageKind(buf);
    if (!kind) return { ok: false, error: "o arquivo não é PNG nem JPEG" };
    let dims = "";
    try {
      const img = decodeImage(buf);
      dims = ` (${img.width}x${img.height})`;
    } catch {
      return { ok: false, error: "não consegui ler a imagem (arquivo corrompido?)" };
    }
    const slow = this.throttle();
    if (slow) return { ok: false, error: slow };
    const base = name.replace(/\.[a-z0-9]+$/i, "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9_-]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "imagem";
    await mkdir(referencesDir, { recursive: true });
    const fileName = `${base}-${stamp(this.now())}.${kind}`;
    const file = join(referencesDir, fileName);
    await writeFile(file, buf);
    await this.send(
      `${text || "Anexei uma imagem de referência."}\n\n[Imagem anexada no painel do Studio: ${file}${dims}. ` +
        `Veja com Read; para medir/replicar use studio_reference analyze com image "${fileName}" ou siga /replicar.]`,
      { attachment: fileName },
    );
    return { ok: true, file };
  }

  /** Aviso do painel (o usuário desfez a resposta, por exemplo): o Claude fica sabendo sem precisar responder. */
  async note(text: string): Promise<{ ok: boolean; error?: string }> {
    await this.send(`[Painel do Studio] ${text.trim().slice(0, 500)} (só um aviso; responda só se precisar)`, { note: "true" });
    return { ok: true };
  }

  async verdict(requestId: string, behavior: "allow" | "deny"): Promise<{ ok: boolean; error?: string }> {
    if (!this.pendingPermissions.delete(requestId)) {
      return { ok: false, error: "pedido de permissão desconhecido ou já respondido" };
    }
    await this.server.server.notification({
      method: "notifications/claude/channel/permission",
      params: { request_id: requestId, behavior },
    });
    return { ok: true };
  }

  /** Mostra algo no painel (resposta do Claude ou pedido de permissão). */
  async append(item: Record<string, unknown>): Promise<void> {
    try {
      await this.bridge.call("chat_append", item, 5000);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/desconhecido/.test(message)) {
        throw new Error("o plugin do Studio é antigo e não tem o chat: rode npm run install-plugin e reconecte");
      }
      throw err;
    }
  }
}
