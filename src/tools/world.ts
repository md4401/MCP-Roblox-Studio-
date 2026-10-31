import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { StudioBridge } from "../bridge/server.js";
import { PREFABS, prefabNodes } from "../prefabs.js";
import { LIGHTING_PRESETS, lightingOps } from "../presets/lighting.js";
import { formatBuild, type BuildResult } from "./format.js";
import { json, safe, text } from "./util.js";

const vec3 = z.array(z.number()).length(3);

export function registerWorldTools(server: McpServer, bridge: StudioBridge): void {
  server.registerTool(
    "studio_terrain",
    {
      description: "Terreno: forma, clear, paint ou generate (studio_help terreno).",
      inputSchema: {
        action: z.enum(["block", "ball", "cylinder", "wedge", "clear", "paint", "generate"]),
        material: z.string().optional(),
        from: z.string().optional(),
        position: vec3.optional(),
        size: z.array(z.number()).min(1).max(3).optional(),
        kind: z.enum(["island", "mountains", "plains", "lake"]).optional(),
        height: z.number().optional(),
        seed: z.number().int().optional(),
      },
    },
    safe(async (args) => {
      const r = (await bridge.call("terrain", args, 180_000)) as Record<string, unknown>;
      if (args.action !== "generate") return json(r);
      return text(
        `Terreno ${String(r.kind)}: ${String(r.columns)} colunas de ${String(r.step)} studs, altura ${String(r.minHeight)} a ${String(r.maxHeight)}` +
          (r.waterLevel !== undefined ? `, água em ${String(r.waterLevel)}` : "") +
          ". Confira com studio_view.",
      );
    }),
  );

  server.registerTool(
    "studio_lighting",
    {
      description: "Aplica um preset de iluminação (Lighting, Atmosphere, cor e bloom). Sem preset: lista.",
      inputSchema: { preset: z.string().optional() },
    },
    safe(async ({ preset }) => {
      if (!preset) {
        return text(Object.entries(LIGHTING_PRESETS).map(([name, p]) => `- ${name}: ${p.description}`).join("\n"));
      }
      const r = (await bridge.call("batch", { ops: lightingOps(preset), atomic: true }, 30_000)) as {
        results: { ok: boolean; error?: string }[];
        reverted?: boolean;
      };
      const failed = r.results.filter((x) => !x.ok);
      if (failed.length) throw new Error(`preset não aplicado: ${failed.map((f) => f.error).join("; ")}`);
      return text(`Iluminação "${preset}" aplicada.`);
    }),
  );

  server.registerTool(
    "studio_prefab",
    {
      description: "Objetos prontos ou N espalhados numa área, no chão. Sem name: lista (studio_help prefabs).",
      inputSchema: {
        name: z.string().optional(),
        position: vec3.default([0, 0, 0]),
        parent: z.string().default("Workspace"),
        count: z.number().int().min(1).max(200).default(1),
        radius: z.number().min(0).default(30),
        scale: z.number().positive().default(1),
        seed: z.number().int().default(1),
        rotation: z.number().optional(),
        length: z.number().positive().optional(),
      },
    },
    safe(async ({ name, parent, ...req }) => {
      const snap = true;
      if (!name) return text(Object.entries(PREFABS).map(([n, p]) => `- ${n}: ${p.description}`).join("\n"));
      const { nodes, modelNames, folder } = prefabNodes({ name, ...req, position: req.position as [number, number, number] });
      const built = (await bridge.call("build", { parent, nodes }, 120_000)) as BuildResult;
      let snapped = "";
      if (snap) {
        const base = folder ? `${parent}/${folder}` : parent;
        const r = (await bridge.call("snap_to_ground", { paths: modelNames.map((m) => `${base}/${m}`) }, 60_000)) as {
          moved: number;
        };
        snapped = `\nAssentados no chão: ${r.moved}/${modelNames.length}.`;
      }
      return text(formatBuild(built, false) + snapped);
    }),
  );
}
