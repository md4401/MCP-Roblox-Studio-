import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { StudioBridge } from "../bridge/server.js";
import { takeScreenshot } from "../screenshot.js";
import { safe, text } from "./util.js";

export interface MapSample {
  center: [number, number];
  size: number;
  resolution: number;
  cell: number;
  names: string[];
  heights: number[];
  materials: number[];
  minHeight?: number;
  maxHeight?: number;
}

/** Símbolo por material (terreno); peças usam letras maiúsculas por material. */
const TERRAIN_CHARS: Record<string, string> = {
  Water: "~",
  Grass: ",",
  LeafyGrass: ",",
  Sand: ".",
  Sandstone: ".",
  Rock: "^",
  Slate: "^",
  Basalt: "^",
  CrackedLava: "!",
  Snow: "*",
  Glacier: "*",
  Ice: "*",
  Mud: ":",
  Ground: ":",
  Salt: ":",
  Asphalt: "=",
  Concrete: "=",
  Pavement: "=",
  Brick: "b",
  Cobblestone: "c",
  WoodPlanks: "w",
  Limestone: "l",
};

const PART_CHARS = "#ABCDEFGHIJKLMNOPQRSTUVWXYZ";

function charFor(name: string, partIndex: Map<string, string>): string {
  if (!name.startsWith("Part:")) return TERRAIN_CHARS[name] ?? "?";
  let c = partIndex.get(name);
  if (!c) {
    c = PART_CHARS[Math.min(partIndex.size, PART_CHARS.length - 1)];
    partIndex.set(name, c);
  }
  return c;
}

/** Mapa visto de cima em texto: materiais e alturas (0–9), com legenda e orientação. */
export function renderMap(m: MapSample): string {
  const partIndex = new Map<string, string>();
  const n = m.resolution;
  const matRows: string[] = [];
  const heightRows: string[] = [];
  const range = m.maxHeight !== undefined && m.minHeight !== undefined ? Math.max(1, m.maxHeight - m.minHeight) : 1;
  const used = new Map<string, string>();
  for (let row = 0; row < n; row++) {
    let mats = "";
    let hs = "";
    for (let col = 0; col < n; col++) {
      const i = row * n + col;
      const idx = m.materials[i];
      if (!idx) {
        mats += " ";
        hs += " ";
        continue;
      }
      const name = m.names[idx - 1];
      const c = charFor(name, partIndex);
      used.set(c, name.replace(/^Part:/, "peça "));
      mats += c;
      hs += String(Math.min(9, Math.floor(((m.heights[i] - (m.minHeight ?? 0)) / range) * 10)));
    }
    matRows.push(mats.trimEnd());
    heightRows.push(hs.trimEnd());
  }
  const legend = [...used.entries()].map(([c, name]) => `${c}=${name}`).join(" ");
  return [
    `Mapa ${n}x${n} centrado em x=${m.center[0]}, z=${m.center[1]}; ${m.size} studs (célula ${m.cell}). ` +
      "Colunas: x crescente →; linhas: z crescente ↓. Espaço = vazio.",
    `Legenda: ${legend || "(nada atingido)"}`,
    "Materiais:",
    ...matRows,
    `Alturas 0–9 (0=${m.minHeight ?? "?"}, 9=${m.maxHeight ?? "?"} studs):`,
    ...heightRows,
  ].join("\n");
}

export function registerViewTool(
  server: McpServer,
  bridge: StudioBridge,
  capture: () => Promise<string> = takeScreenshot,
): void {
  server.registerTool(
    "studio_view",
    {
      description: "Ver o lugar: screenshot (imagem), map (mapa de cima em texto) ou focus (câmera). studio_help ver.",
      inputSchema: {
        mode: z.enum(["screenshot", "map", "focus"]),
        target: z.string().optional(),
        position: z.array(z.number()).length(3).optional(),
        angle: z.enum(["iso", "top", "front"]).default("iso"),
        center: z.array(z.number()).length(2).optional(),
        size: z.number().min(8).max(4096).default(200),
        resolution: z.number().int().min(4).max(64).default(32),
      },
      annotations: { readOnlyHint: true },
    },
    safe(async (args): Promise<CallToolResult> => {
      if (args.mode === "map") {
        const sample = (await bridge.call("map_sample", {
          center: args.center ?? [0, 0],
          size: args.size,
          resolution: args.resolution,
        })) as MapSample;
        return text(renderMap(sample));
      }
      const framing = { target: args.target, position: args.position, angle: args.angle };
      const prepared = (await bridge.call("view_prepare", {
        ...framing,
        forScreenshot: args.mode === "screenshot",
      })) as { center: number[]; distance: number };
      const where = `câmera em ${args.target ?? JSON.stringify(args.position)} (${args.angle}, distância ${prepared.distance})`;
      if (args.mode === "focus") return text(`Câmera apontada: ${where}.`);
      try {
        const data = await capture();
        return {
          content: [
            { type: "image", data, mimeType: "image/png" },
            { type: "text", text: `Captura da tela com a ${where}. A câmera voltou à posição anterior.` },
          ],
        };
      } finally {
        await bridge.call("view_restore", {}, 10_000).catch(() => undefined);
      }
    }),
  );
}
