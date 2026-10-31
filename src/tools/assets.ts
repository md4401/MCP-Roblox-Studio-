import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { StudioBridge } from "../bridge/server.js";
import { safe, text } from "./util.js";

export interface AssetHit {
  id: number;
  name?: string;
  creator?: string;
  upVotes?: number;
  downVotes?: number;
}

type Fetcher = (url: string) => Promise<unknown>;

const TOOLBOX = "https://apis.roblox.com/toolbox-service/v1";

async function defaultFetch(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000), headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Lê ids de respostas da Creator Store com formatos ligeiramente diferentes (data[].id ou data[].asset.id). */
export function parseIds(body: unknown): number[] {
  const data = (body as { data?: unknown[] })?.data;
  if (!Array.isArray(data)) return [];
  return data
    .map((d) => {
      const item = d as { id?: unknown; asset?: { id?: unknown } };
      return Number(item.id ?? item.asset?.id);
    })
    .filter((n) => Number.isInteger(n) && n > 0);
}

export function parseDetails(body: unknown): AssetHit[] {
  const data = (body as { data?: unknown[] })?.data;
  if (!Array.isArray(data)) return [];
  return data
    .map((d) => {
      const item = d as {
        asset?: { id?: number; name?: string };
        creator?: { name?: string };
        voting?: { upVotes?: number; downVotes?: number };
      };
      return {
        id: Number(item.asset?.id),
        name: item.asset?.name,
        creator: item.creator?.name,
        upVotes: item.voting?.upVotes,
        downVotes: item.voting?.downVotes,
      };
    })
    .filter((h) => Number.isInteger(h.id) && h.id > 0);
}

/** Busca modelos na Creator Store (API pública, sem login). Pode mudar sem aviso: erros explicam a alternativa. */
export async function searchAssets(query: string, limit: number, get: Fetcher = defaultFetch): Promise<AssetHit[]> {
  const ids = parseIds(
    await get(`${TOOLBOX}/marketplace/10?keyword=${encodeURIComponent(query)}&limit=${limit}&includeOnlyVerifiedCreators=false`),
  ).slice(0, limit);
  if (!ids.length) return [];
  try {
    const details = parseDetails(await get(`${TOOLBOX}/items/details?assetIds=${ids.join(",")}`));
    const byId = new Map(details.map((d) => [d.id, d]));
    return ids.map((id) => byId.get(id) ?? { id });
  } catch {
    return ids.map((id) => ({ id }));
  }
}

interface InsertResult {
  inserted: string[];
  scripts: { name: string; class: string; suspicious?: string }[];
  removedScripts: boolean;
}

export function registerAssetTool(server: McpServer, bridge: StudioBridge, get: Fetcher = defaultFetch): void {
  server.registerTool(
    "studio_asset",
    {
      description:
        "Creator Store: search (modelos por palavra) ou insert (por ID). Scripts de modelos inseridos são removidos por padrão (keepScripts mantém).",
      inputSchema: {
        action: z.enum(["search", "insert"]),
        query: z.string().optional(),
        limit: z.number().int().min(1).max(30).default(10),
        assetId: z.number().int().positive().optional(),
        parent: z.string().default("Workspace"),
        position: z.array(z.number()).length(3).optional(),
        keepScripts: z.boolean().default(false),
      },
    },
    safe(async (args) => {
      if (args.action === "search") {
        if (!args.query) throw new Error("informe query");
        let hits: AssetHit[];
        try {
          hits = await searchAssets(args.query, args.limit, get);
        } catch (err) {
          throw new Error(
            `a busca da Creator Store falhou (${err instanceof Error ? err.message : String(err)}). ` +
              "Peça ao usuário um ID de create.roblox.com/store e use action insert.",
          );
        }
        if (!hits.length) return text(`Nada encontrado para "${args.query}".`);
        return text(
          hits
            .map((h) => {
              const votes = h.upVotes !== undefined ? ` 👍${h.upVotes}/👎${h.downVotes ?? 0}` : "";
              return `- ${h.id}: ${h.name ?? "?"}${h.creator ? ` (por ${h.creator})` : ""}${votes}`;
            })
            .join("\n"),
        );
      }
      if (!args.assetId) throw new Error("informe assetId");
      const r = (await bridge.call("insert_asset", args, 60_000)) as InsertResult;
      const out = [`Inserido: ${r.inserted.join(", ")}`];
      if (r.scripts.length) {
        out.push(`${r.scripts.length} script(s) ${r.removedScripts ? "REMOVIDOS" : "MANTIDOS"}:`);
        for (const s of r.scripts) out.push(`- ${s.name} (${s.class})${s.suspicious ? ` ⚠ suspeito: ${s.suspicious}` : ""}`);
        if (!r.removedScripts && r.scripts.some((s) => s.suspicious)) {
          out.push("Atenção: scripts suspeitos podem ser backdoors; revise antes de publicar o jogo.");
        }
      }
      return text(out.join("\n"));
    }),
  );
}
