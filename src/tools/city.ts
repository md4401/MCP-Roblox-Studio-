import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { StudioBridge } from "../bridge/server.js";
import { ROAD_KINDS, roadNodes, TRAIL_MATERIALS, type Point } from "../roads.js";
import { cityNodes, describePlan } from "../city.js";
import { PALETTES } from "../presets/palettes.js";
import { fountainNodes, lagoonCalls, poolNodes, riverParams, WATER_KINDS } from "../water.js";
import { formatBuild, type BuildResult } from "./format.js";
import { safe, text } from "./util.js";

const point = z.array(z.number()).length(2);

export function registerRoadTool(server: McpServer, bridge: StudioBridge): void {
  server.registerTool(
    "studio_road",
    {
      description:
        "Ruas, calçadas, trilhas e ciclovias por uma linha de pontos [[x, z], ...] (coordenadas absolutas). rua: asfalto com faixa central amarela dupla, bordas brancas e calçadas com meio-fio dos dois lados; calcada; trilha (terra, pedra, madeira, areia, cascalho, concreto); ciclovia. " +
        "smooth arredonda as curvas, crosswalks põe faixas de pedestre nas pontas, y é a altura do chão. Detalhes: studio_help cidade.",
      inputSchema: {
        kind: z.enum(ROAD_KINDS),
        points: z.array(point).min(2).max(80).describe("pontos [x, z] pelos quais a via passa, em ordem"),
        y: z.number().default(0).describe("altura do chão onde a via fica"),
        width: z.number().positive().max(200).optional().describe("largura da pista (rua 20, calçada 6, trilha 6, ciclovia 5)"),
        sidewalks: z.boolean().optional().describe("rua: calçadas dos dois lados (padrão sim)"),
        crosswalks: z.boolean().optional().describe("rua: faixas de pedestre perto das pontas"),
        smooth: z.boolean().optional().describe("arredonda as curvas"),
        material: z.string().optional().describe(`trilha: ${Object.keys(TRAIL_MATERIALS).join(", ")}`),
        name: z.string().optional(),
        parent: z.string().default("Workspace"),
      },
    },
    safe(async ({ parent, ...req }) => {
      const { nodes, parts, length } = roadNodes({ ...req, points: req.points as Point[] });
      const built = (await bridge.call("build", { parent, nodes }, 120_000)) as BuildResult;
      return text(`${formatBuild(built, false)}\n${req.kind} com ${length} studs e ${parts} peças. Confira com studio_view; se o chão for terreno irregular, ajuste y ou aplane antes.`);
    }),
  );
}

const vec3 = z.array(z.number()).length(3);

export function registerCityTool(server: McpServer, bridge: StudioBridge): void {
  server.registerTool(
    "studio_city",
    {
      description:
        "Cidade planejada de uma vez: grade de quarteirões com ruas de mão dupla, calçadas e meio-fio, faixas de pedestre, lotes, prédios (mais altos no centro) e casas (na periferia) com a porta para a calçada, praça central com fonte, caminhos, bancos e árvores, árvores e postes nas calçadas, carros opcionais e spawn. " +
        "Determinística por seed, em 6 estilos. Devolve um mapa em texto da divisão e a contagem de peças. position é o centro (y = altura do chão). Substitui uma cidade de mesmo nome. Detalhes: studio_help cidade.",
      inputSchema: {
        position: vec3.default([0, 0, 0]).describe("centro da cidade [x, y, z]; y é a altura do chão"),
        size: z.array(z.number().positive()).length(2).optional().describe("[largura X, profundidade Z] em studs (padrão 240x240)"),
        blocks: z.array(z.number().int().min(1).max(12)).length(2).optional().describe("[colunas, linhas] de quarteirões (padrão automático)"),
        roadWidth: z.number().min(12).max(60).optional().describe("largura da pista (22)"),
        style: z.string().default("moderno").describe(`paleta: ${Object.keys(PALETTES).join(", ")}`),
        seed: z.number().int().default(1),
        density: z.enum(["baixa", "media", "alta"]).default("media").describe("ocupação dos lotes e árvores"),
        plaza: z.boolean().default(true).describe("praça central com fonte"),
        trees: z.boolean().default(true),
        lamps: z.boolean().default(true),
        crosswalks: z.boolean().default(true),
        cars: z.number().int().min(0).max(80).default(0).describe("carros parados nas pistas"),
        base: z.boolean().default(true).describe("laje de base verde sob a cidade"),
        maxFloors: z.number().int().min(1).max(20).default(6),
        name: z.string().default("Cidade"),
        parent: z.string().default("Workspace"),
      },
    },
    safe(async ({ parent, position, ...req }) => {
      const result = cityNodes({ ...req, position: position as [number, number, number], size: req.size as [number, number] | undefined, blocks: req.blocks as [number, number] | undefined });
      const root = (await bridge.call("build", { parent, nodes: [{ className: "Folder", name: result.name }], replaceExisting: true }, 60_000)) as BuildResult;
      const rootPath = root.roots?.[0];
      if (!rootPath) throw new Error(`não consegui criar a pasta da cidade: ${JSON.stringify(root.errors ?? [])}`);
      const errors: string[] = [];
      let created = 0;
      for (const batch of result.batches) {
        const target = batch.parent ? `${rootPath}/${batch.parent}` : rootPath;
        const built = (await bridge.call("build", { parent: target, nodes: batch.nodes }, 180_000)) as BuildResult;
        created += built.createdCount ?? 0;
        for (const e of built.errors ?? []) errors.push(`${e.path ?? "?"}: ${e.error}`);
      }
      return text(
        [
          `Cidade "${result.name}" criada em ${rootPath}: ${created} instâncias.`,
          describePlan(result),
          ...(errors.length ? [`Erros (${errors.length}):`, ...errors.slice(0, 10).map((e) => `- ${e}`)] : []),
          "Confira com studio_view (top e iso); depois studio_lighting, studio_interior e studio_effect. Para refazer: mude seed/density e chame de novo (substitui).",
        ].join("\n"),
      );
    }),
  );

  server.registerTool(
    "studio_water",
    {
      description:
        "Água: rio (escava o terreno em curva ao longo de pontos [x, z] e enche de água), lagoa (cilindro escavado com areia e água), piscina (deck, bordas azulejadas, água translúcida, escada e luz) e fonte (bacia, pilar e jatos de partículas). " +
        "Rio e lagoa usam o terreno do Roblox (y = altura da superfície do terreno); piscina e fonte são peças. Detalhes: studio_help cidade.",
      inputSchema: {
        kind: z.enum(WATER_KINDS),
        position: vec3.optional().describe("lagoa, piscina e fonte: [x, y, z]"),
        points: z.array(point).min(2).max(60).optional().describe("rio: pontos [x, z] em ordem"),
        radius: z.number().positive().optional().describe("lagoa (6–400) ou fonte (3–40)"),
        size: z.array(z.number().positive()).length(2).optional().describe("piscina: [largura, profundidade]"),
        width: z.number().positive().optional().describe("rio: largura (16)"),
        depth: z.number().positive().optional().describe("rio e lagoa: profundidade (6)"),
        height: z.number().positive().optional().describe("piscina: altura da borda (3)"),
        y: z.number().default(0).describe("rio: altura da superfície do terreno"),
        smooth: z.boolean().default(true).describe("rio: suaviza as curvas"),
        name: z.string().optional(),
        parent: z.string().default("Workspace"),
      },
    },
    safe(async (args) => {
      if (args.kind === "rio") {
        if (!args.points) throw new Error("rio pede points [[x, z], ...]");
        const params = riverParams({ points: args.points as Point[], width: args.width, depth: args.depth, y: args.y, smooth: args.smooth });
        const r = (await bridge.call("terrain_path", params, 300_000)) as { blocks: number };
        return text(`Rio de ${params.width} studs de largura e ${params.depth} de profundidade (${r.blocks} blocos de terreno) ao longo de ${params.points.length} pontos. Confira com studio_view (map ou screenshot); atravesse com o prefab ponte.`);
      }
      if (!args.position) throw new Error(`${args.kind} pede position [x, y, z]`);
      const position = args.position as [number, number, number];
      if (args.kind === "lagoa") {
        const calls = lagoonCalls(position, args.radius ?? 30, args.depth ?? 6);
        for (const call of calls) await bridge.call("terrain", { ...call }, 180_000);
        return text(`Lagoa de raio ${args.radius ?? 30} escavada e cheia de água (superfície 1 stud abaixo de y = ${position[1]}). Confira com studio_view.`);
      }
      const nodes =
        args.kind === "piscina"
          ? poolNodes({ position, size: args.size as [number, number] | undefined, height: args.height, name: args.name })
          : fountainNodes({ position, radius: args.radius, name: args.name });
      const built = (await bridge.call("build", { parent: args.parent, nodes }, 60_000)) as BuildResult;
      return text(`${formatBuild(built, false)}\n${args.kind === "fonte" ? "Os jatos aparecem em jogo (studio_play) e no studio_effect preview." : "Piscina elevada: a água é translúcida, sem nado. Para uma sunken, escave com studio_terrain clear antes."}`);
    }),
  );
}
