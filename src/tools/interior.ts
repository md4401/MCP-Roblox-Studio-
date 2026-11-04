import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { StudioBridge } from "../bridge/server.js";
import { FURNITURE } from "../furniture.js";
import { ROOM_DESCRIPTIONS, ROOM_PRESETS, furnitureOne, roomNodes, type RoomPreset } from "../interior.js";
import { PALETTES } from "../presets/palettes.js";
import { formatBuild, type BuildResult } from "./format.js";
import { safe, text } from "./util.js";

const vec3 = z.array(z.number()).length(3);

interface Bounds {
  path: string;
  center: number[];
  size: number[];
  yaw: number;
}

const SUGGESTED: Record<RoomPreset, string> = {
  sala: "18x14",
  quarto: "14x12",
  cozinha: "14x12",
  banheiro: "10x10",
  escritorio: "14x12",
  loja: "28x24",
  restaurante: "30x24",
  bar: "24x18",
  quarto_infantil: "12x12",
  sala_de_jantar: "14x12",
};

export function registerInteriorTool(server: McpServer, bridge: StudioBridge): void {
  server.registerTool(
    "studio_interior",
    {
      description:
        "Móveis e cômodos mobiliados. room: monta um cômodo por preset (sala, quarto, cozinha, banheiro, escritório, loja, restaurante, bar, quarto infantil, sala de jantar) com móveis contra as paredes, tapete, plantas e luz de teto; só entra o que cabe, longe da porta e sem sobreposição, e o que não coube é listado. " +
        "Use from + floor para mobiliar o interior de um prédio do studio_structure, ou position + size (e walls=true para criar piso, paredes com porta e teto). furniture: um móvel avulso (sofá, cama, mesa, estante, geladeira, vaso, balcão...). list: presets e móveis. Detalhes: studio_help interior.",
      inputSchema: {
        action: z.enum(["list", "room", "furniture"]),
        preset: z.enum(ROOM_PRESETS).optional().describe("room: tipo de cômodo"),
        furniture: z.string().optional().describe("furniture: nome do móvel (action list mostra)"),
        position: vec3.optional().describe("centro do piso [x, y, z] (y = altura do piso)"),
        size: z.array(z.number().positive()).length(2).optional().describe("room: tamanho útil [largura, profundidade]"),
        rotation: z.number().default(0).describe("giro em graus (Y)"),
        door: z.enum(["north", "south", "east", "west"]).default("south").describe("room: lado da porta (a área fica livre)"),
        from: z.string().optional().describe("room: caminho de um prédio do studio_structure para mobiliar por dentro (ex.: Workspace/Predio1)"),
        floor: z.number().int().min(0).max(11).default(0).describe("room com from: andar (0 = térreo)"),
        floorHeight: z.number().positive().default(11).describe("room com from: altura de cada andar do prédio (11; casas da cidade usam 10)"),
        style: z.string().default("moderno").describe(`paleta: ${Object.keys(PALETTES).join(", ")}`),
        seed: z.number().int().default(1),
        walls: z.boolean().default(false).describe("room: cria piso, paredes com a porta e teto (cômodo solto)"),
        lights: z.boolean().default(true).describe("room: luz de teto"),
        scale: z.number().min(0.3).max(4).default(1).describe("furniture: escala"),
        name: z.string().optional(),
        parent: z.string().default("Workspace"),
      },
    },
    safe(async (args) => {
      if (args.action === "list") {
        return text(
          [
            "Cômodos (preset: o que leva; tamanho sugerido):",
            ...ROOM_PRESETS.map((p) => `- ${p}: ${ROOM_DESCRIPTIONS[p]} (${SUGGESTED[p]})`),
            "Móveis e objetos:",
            ...Object.entries(FURNITURE).map(([n, f]) => `- ${n}: ${f.description}`),
          ].join("\n"),
        );
      }

      if (args.action === "furniture") {
        if (!args.furniture) throw new Error("furniture pede o nome do móvel (action list mostra)");
        if (!args.position) throw new Error("furniture pede position [x, y, z]");
        const nodes = furnitureOne(args.furniture, args.position as [number, number, number], args.rotation, args.style, args.seed, args.scale);
        const built = (await bridge.call("build", { parent: args.parent, nodes }, 60_000)) as BuildResult;
        return text(`${formatBuild(built, false)}\nA frente do móvel é +Z; use rotation para virar (180 = para -Z).`);
      }

      if (!args.preset) throw new Error("room pede preset");
      let position = args.position as [number, number, number] | undefined;
      let size = args.size as [number, number] | undefined;
      let rotation = args.rotation;
      let parent = args.parent;
      if (args.from) {
        const b = (await bridge.call("bounds_of", { path: args.from, part: "Fundacao" })) as Bounds;
        // Fundação do studio_structure = largura + 1 e profundidade + 1; paredes de 1,2 studs de cada lado.
        size = [Math.max(6, b.size[0] - 1 - 2.6), Math.max(6, b.size[2] - 1 - 2.6)];
        const bottom = b.center[1] - b.size[1] / 2;
        position = [b.center[0], bottom + 2 + args.floor * args.floorHeight, b.center[2]];
        rotation = b.yaw;
        parent = args.from;
      }
      if (!position) throw new Error("room pede position [x, y, z] (ou from com o caminho de um prédio)");
      if (!size) throw new Error("room pede size [largura, profundidade] (ou from)");
      const result = roomNodes({ preset: args.preset, position, size, rotation, door: args.door, style: args.style, seed: args.seed, walls: args.walls, lights: args.lights, name: args.name });
      const built = (await bridge.call("build", { parent, nodes: result.nodes }, 120_000)) as BuildResult;
      const counts = new Map<string, number>();
      for (const p of result.placed) counts.set(p.piece, (counts.get(p.piece) ?? 0) + 1);
      return text(
        [
          formatBuild(built, false),
          `Cômodo ${args.preset} ${size.map((n) => Math.round(n * 10) / 10).join("x")}: ${result.placed.length} peças de mobília (${[...counts].map(([k, v]) => `${k}${v > 1 ? ` ×${v}` : ""}`).join(", ")}).`,
          ...(result.skipped.length ? [`Não couberam: ${result.skipped.join("; ")}. Aumente o size ou use outro preset.`] : []),
          "Confira com studio_view (iso ou top) ou entrando com studio_play.",
        ].join("\n"),
      );
    }),
  );
}
