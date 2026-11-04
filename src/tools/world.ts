import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { StudioBridge } from "../bridge/server.js";
import { PREFABS, prefabNodes } from "../prefabs.js";
import { PALETTES } from "../presets/palettes.js";
import { ROOFS, SIDES, STRUCTURE_KINDS, structureNodes, type StructureRequest } from "../structures.js";
import { LIGHTING_PRESETS, lightingOps } from "../presets/lighting.js";
import { formatBuild, type BuildResult } from "./format.js";
import { json, safe, text } from "./util.js";

const vec3 = z.array(z.number()).length(3);

/**
 * Caminhos dos modelos que um build de prefab acabou de criar. O build usa uniqueNames, então a pasta ou o modelo pode
 * ter ganhado um sufixo ("Arvores_2"): os caminhos vêm das raízes devolvidas pelo plugin, não do nome pedido.
 */
export function builtModelPaths(built: BuildResult, parent: string, modelNames: string[], folder?: string): string[] {
  const root = built.roots?.[0];
  if (folder) return modelNames.map((m) => `${root ?? `${parent}/${folder}`}/${m}`);
  return built.roots?.length ? built.roots : modelNames.map((m) => `${parent}/${m}`);
}

export function registerWorldTools(server: McpServer, bridge: StudioBridge): void {
  server.registerTool(
    "studio_terrain",
    {
      description:
        "Terreno do Roblox (um Ctrl+Z por chamada). block/ball/cylinder/wedge preenchem uma forma com um material; clear apaga uma região; paint troca um material por outro; generate cria ilha, montanhas, planície ou lago com relevo por semente, materiais por altura e água; heightmap monta o relevo a partir de uma matriz de alturas (e materiais) estimada de uma imagem. Formatos e exemplos: studio_help terreno.",
      inputSchema: {
        action: z.enum(["block", "ball", "cylinder", "wedge", "clear", "paint", "generate", "heightmap"]),
        material: z.string().optional(),
        from: z.string().optional(),
        position: vec3.optional(),
        size: z.array(z.number()).min(1).max(3).optional(),
        kind: z.enum(["island", "mountains", "plains", "lake"]).optional(),
        height: z.number().optional(),
        seed: z.number().int().optional(),
        heights: z.array(z.array(z.number())).max(64).optional(),
        materials: z.array(z.array(z.string())).max(64).optional(),
        waterLevel: z.number().optional(),
      },
    },
    safe(async (args) => {
      if (args.action === "heightmap" && !args.heights?.length) throw new Error("heightmap pede heights (matriz de alturas, linha 0 = norte)");
      const r = (await bridge.call("terrain", args, 180_000)) as Record<string, unknown>;
      if (args.action !== "generate" && args.action !== "heightmap") return json(r);
      return text(
        `Terreno ${String(r.kind ?? "mapa de alturas")}: ${String(r.columns)} colunas de ${String(r.step)} studs, altura ${String(r.minHeight)} a ${String(r.maxHeight)}` +
          (r.waterLevel !== undefined ? `, água em ${String(r.waterLevel)}` : "") +
          ". Confira com studio_view.",
      );
    }),
  );

  server.registerTool(
    "studio_lighting",
    {
      description:
        "Aplica um preset de iluminação e atmosfera (Lighting, Atmosphere, cores, bloom, neblina): dia, entardecer, noite, nublado, neblina ou neon. Sem preset: lista os disponíveis com a descrição. A luz é o que mais muda o visual de um mapa; depois do preset, ajuste os detalhes com studio_set_properties.",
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
      description:
        "Objetos de cenário prontos gerados pelo servidor (27: árvores, arbustos, flores, pedras, casa, postes, semáforo, cercas, muros, portão, bancos, mesas, barraca, lixeira, hidrante, placas, carro, ponte, torre, caixa d'água, estátua...), sempre assentados no chão. minDistance e avoid evitam sobreposição e ruas. count + radius espalham N com variação de tamanho e giro numa área; seed repete o resultado. Sem name: lista os objetos. Detalhes: studio_help prefabs.",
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
        minDistance: z.number().min(0).max(200).optional().describe("distância mínima entre os objetos espalhados (sem sobreposição)"),
        avoid: z.array(z.array(z.number()).length(4)).max(200).optional().describe("retângulos [x, z, largura, profundidade] (centro) onde não colocar nada: ruas, casas, lagos"),
      },
    },
    safe(async ({ name, parent, ...req }) => {
      if (!name) return text(Object.entries(PREFABS).map(([n, p]) => `- ${n}: ${p.description}`).join("\n"));
      const { nodes, modelNames, folder, skipped } = prefabNodes({ name, ...req, position: req.position as [number, number, number], avoid: req.avoid as [number, number, number, number][] | undefined });
      if (nodes.length === 0) return text(`Nenhum objeto coube: as ${skipped} posições caíram em áreas evitadas ou perto demais umas das outras. Aumente radius ou reduza minDistance/avoid.`);
      const built = (await bridge.call("build", { parent, nodes, uniqueNames: true }, 120_000)) as BuildResult;
      const r = (await bridge.call("snap_to_ground", { paths: builtModelPaths(built, parent, modelNames, folder) }, 60_000)) as {
        moved: number;
      };
      const snapped = `\nAssentados no chão: ${r.moved}/${modelNames.length}.`;
      return text(formatBuild(built, false) + snapped + (skipped ? `\n${skipped} não couberam (áreas evitadas ou distância mínima).` : ""));
    }),
  );

  server.registerTool(
    "studio_structure",
    {
      description:
        "Estruturas paramétricas por medidas: building (andares, janelas, porta de verdade, telhado), tower, wall, arch e stairs, em 6 estilos (medieval, rustico, moderno, cartoon, scifi, deserto). As paredes são montadas ao redor das aberturas, então dá para entrar. position [x,y,z] é o pé; y = 0 assenta no chão. Sem kind: lista tipos e estilos. Medidas de cada tipo: studio_help estruturas.",
      inputSchema: {
        kind: z.enum(STRUCTURE_KINDS).optional(),
        style: z.string().default("medieval"),
        position: vec3.default([0, 0, 0]),
        parent: z.string().default("Workspace"),
        size: z.array(z.number().positive()).min(1).max(3).optional(),
        floors: z.number().int().min(1).max(12).optional(),
        roof: z.string().optional(),
        windows: z.number().int().min(0).max(12).optional(),
        door: z.string().optional(),
        color: z.string().optional(),
        rotation: z.number().optional(),
        name: z.string().optional(),
      },
    },
    safe(async ({ kind, parent, ...req }) => {
      if (!kind) {
        return text(
          `Tipos: ${STRUCTURE_KINDS.join(", ")}. Estilos: ${Object.entries(PALETTES).map(([n, p]) => `${n} (${p.description})`).join("; ")}.`,
        );
      }
      if (req.roof && !(ROOFS as readonly string[]).includes(req.roof)) throw new Error(`roof inválido (${ROOFS.join(", ")})`);
      if (req.door && !(SIDES as readonly string[]).includes(req.door)) throw new Error(`door inválido (${SIDES.join(", ")})`);
      const { nodes, modelName, groundSnap } = structureNodes({ kind, ...req, position: req.position as [number, number, number] } as StructureRequest);
      const built = (await bridge.call("build", { parent, nodes, uniqueNames: true }, 120_000)) as BuildResult;
      let snapped = "";
      if (groundSnap) {
        const r = (await bridge.call("snap_to_ground", { paths: builtModelPaths(built, parent, [modelName]) }, 30_000)) as { moved: number };
        snapped = r.moved ? "\nAssentado no chão." : "\nNão achei chão embaixo (fica na altura 0).";
      }
      return text(formatBuild(built, false) + snapped);
    }),
  );
}
