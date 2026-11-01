import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { markdownToRichText } from "../chatMarkdown.js";
import type { ChatChannel } from "../chat.js";
import { safe, text } from "./util.js";

export function registerChatTool(server: McpServer, chat: ChatChannel): void {
  server.registerTool(
    "studio_chat_reply",
    {
      description: "Responde no chat do Studio (mensagens <channel>).",
      inputSchema: { text: z.string().min(1) },
    },
    safe(async ({ text: reply }) => {
      await chat.append({ kind: "claude", text: reply, rich: markdownToRichText(reply) });
      return text("enviado");
    }),
  );
}
