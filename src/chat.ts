import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { StudioBridge } from "./bridge/server.js";
import type { ChatInbound } from "./bridge/protocol.js";

/** Tamanho máximo de uma mensagem do chat (o resto é recusado com um aviso no painel). */
export const MAX_CHAT_CHARS = 4000;
const MIN_INTERVAL_MS = 1000;
const MAX_PENDING_PERMISSIONS = 50;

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
    private readonly bridge: StudioBridge,
    private readonly now: () => number = () => Date.now(),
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
  handle = async (input: ChatInbound): Promise<{ ok: boolean; error?: string }> => {
    if (input.kind === "verdict") return this.verdict(input.requestId, input.behavior);
    return this.submit(input.text, input.selection);
  };

  async submit(rawText: string, selection?: string[]): Promise<{ ok: boolean; error?: string }> {
    const text = rawText.trim();
    if (!text) return { ok: false, error: "mensagem vazia" };
    if (text.length > MAX_CHAT_CHARS) {
      return { ok: false, error: `mensagem grande demais (${text.length} de ${MAX_CHAT_CHARS} caracteres)` };
    }
    const t = this.now();
    if (t - this.lastSubmit < MIN_INTERVAL_MS) return { ok: false, error: "devagar: uma mensagem por segundo" };
    this.lastSubmit = t;
    const content = selection?.length ? `${text}\n\n[Seleção no Studio: ${selection.join(", ")}]` : text;
    await this.server.server.notification({
      method: "notifications/claude/channel",
      params: { content, meta: { chat_id: "studio" } },
    });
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
