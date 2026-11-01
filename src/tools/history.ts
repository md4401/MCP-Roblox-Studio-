import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { StudioBridge } from "../bridge/server.js";
import { safe, text } from "./util.js";

interface Snapshot {
  name: string;
  origin?: string;
  created?: number;
  descendants: number;
}

export function registerHistoryTool(server: McpServer, bridge: StudioBridge): void {
  server.registerTool(
    "studio_history",
    {
      description:
        "undo/redo (N passos) ou snapshots: snapshot (cópia exata de uma pasta/modelo antes de mudanças grandes), restore, list, delete.",
      inputSchema: {
        action: z.enum(["undo", "redo", "snapshot", "restore", "list", "delete"]),
        steps: z.number().int().min(1).max(50).optional(),
        path: z.string().optional().describe("snapshot: pasta ou modelo"),
        name: z.string().optional().describe("Nome do snapshot"),
      },
    },
    safe(async (args) => {
      const r = (await bridge.call("history", args, 60_000)) as Record<string, unknown>;
      switch (args.action) {
        case "undo":
        case "redo": {
          const done = (r.done as string[]) ?? [];
          return text(done.length ? `${args.action}: ${done.join(" · ")}` : `Nada para ${args.action === "undo" ? "desfazer" : "refazer"}.`);
        }
        case "snapshot":
          return text(`Snapshot "${String(r.name)}" de ${String(r.path)} (${String(r.descendants)} descendentes).`);
        case "restore":
          return text(`Restaurado ${String(r.restored)} a partir de "${String(r.from)}" (Ctrl+Z desfaz).`);
        case "delete":
          return text(`Snapshot "${String(r.deleted)}" apagado.`);
        default: {
          const list = (r.snapshots as Snapshot[]) ?? [];
          if (!list.length) return text("Nenhum snapshot.");
          return text(
            list
              .map((s) => {
                const when = s.created ? new Date(s.created * 1000).toISOString().slice(0, 16).replace("T", " ") : "?";
                return `- ${s.name}: ${s.origin ?? "?"} (${s.descendants} descendentes, ${when} UTC)`;
              })
              .join("\n"),
          );
        }
      }
    }),
  );
}
