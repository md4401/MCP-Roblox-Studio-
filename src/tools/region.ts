import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { StudioBridge } from "../bridge/server.js";
import { PALETTES } from "../presets/palettes.js";
import { SETUP_DESCRIPTIONS, SETUP_PRESETS, describeColors, matchStyle, restyleRules, setupRules, spawnNodes, type BulkRule, type StyleColor } from "../region.js";
import { formatBuild, type BuildResult } from "./format.js";
import { formatPerf, type PerfData } from "./perf.js";
import { safe, text } from "./util.js";

const vec3 = z.array(z.number()).length(3);

interface BulkResult {
  scanned: number;
  counts: Record<string, number>;
  errors: string[];
  dryRun: boolean;
}

interface Bounds {
  center: number[];
  size: number[];
  yaw: number;
}

export function registerRegionTool(server: McpServer, bridge: StudioBridge): void {
  async function bulk(path: string, rules: BulkRule[], region?: { center: number[]; size: number[] }, dryRun = false): Promise<BulkResult> {
    return (await bridge.call("bulk_set", { path, rules, region, dryRun }, 180_000)) as BulkResult;
  }
  const total = (r: BulkResult) => Object.values(r.counts).reduce((a, b) => a + b, 0);

  server.registerTool(
    "studio_region",
    {
      description:
        "Edita partes do mapa já construído. scale (factor em volta do pé ou do centro; ScaleTo em modelos), restyle (troca cores e materiais pelo papel das peças — parede, telhado, piso, acabamento, porta — de prédios e cidades gerados), " +
        "detect (cores e materiais dominantes e a paleta mais parecida, para combinar o estilo), clear (apaga os objetos de uma caixa; regenerar uma área), expand (clona o trecho para ampliar o mapa, com o terreno se terrain=true), " +
        "spawn (SpawnLocations em anel, grade ou lista), setup (colisão/sombra/ancoragem em lote por preset) e optimize (relatório de otimização; apply aplica o seguro). Detalhes: studio_help regiao.",
      inputSchema: {
        action: z.enum(["scale", "restyle", "detect", "clear", "expand", "spawn", "setup", "optimize"]),
        target: z.string().optional().describe("caminho do objeto, pasta ou raiz da busca (padrão Workspace onde fizer sentido)"),
        targets: z.array(z.string()).max(50).optional().describe("scale: vários caminhos"),
        center: vec3.optional().describe("centro [x, y, z] da região ou dos spawns"),
        size: vec3.optional().describe("tamanho [x, y, z] da caixa da região"),
        factor: z.number().min(0.05).max(20).optional().describe("scale: fator (1.3 = 30% maior)"),
        pivot: z.union([z.enum(["base", "center"]), vec3]).default("base").describe("scale: ponto fixo (base = o pé fica no chão)"),
        style: z.string().optional().describe(`restyle: ${Object.keys(PALETTES).join(", ")}`),
        wallColor: z.string().optional().describe('restyle: cor das paredes "#RRGGBB"'),
        preset: z.enum(SETUP_PRESETS).optional().describe("setup: " + Object.keys(SETUP_DESCRIPTIONS).join(", ")),
        classes: z.array(z.string()).max(10).optional().describe("clear: só estas classes (Model, Part, Folder...)"),
        namePattern: z.string().optional().describe("clear: padrão Lua do nome (ex.: ^Arvore)"),
        offset: vec3.optional().describe("expand: deslocamento de cada cópia"),
        count: z.number().int().min(1).max(64).default(1).describe("expand: cópias (até 12); spawn: quantidade"),
        radius: z.number().positive().optional().describe("spawn: raio do anel"),
        shape: z.enum(["anel", "grade", "lista"]).optional(),
        positions: z.array(vec3).max(64).optional().describe("spawn: posições [x,y,z] (shape lista)"),
        terrain: z.boolean().default(false).describe("clear: limpa o terreno da caixa; expand: copia o terreno"),
        dryRun: z.boolean().default(false).describe("clear/setup: só mostra o que seria afetado"),
        apply: z.boolean().default(false).describe("optimize: aplica sombras e decoração"),
        name: z.string().optional(),
        parent: z.string().default("Workspace"),
      },
    },
    safe(async (args) => {
      const region = args.center && args.size ? { center: args.center, size: args.size } : undefined;

      if (args.action === "scale") {
        const paths = args.targets?.length ? args.targets : args.target ? [args.target] : [];
        if (!paths.length) throw new Error("scale pede target (ou targets)");
        if (!args.factor) throw new Error("scale pede factor (ex.: 1.3 = 30% maior)");
        const r = (await bridge.call("scale_instances", { paths, factor: args.factor, pivot: args.pivot }, 60_000)) as { scaled: string[] };
        return text(`Escalado ×${args.factor} (pivô ${Array.isArray(args.pivot) ? args.pivot.join(",") : args.pivot}): ${r.scaled.join(", ")}. Confira com studio_view.`);
      }

      if (args.action === "restyle") {
        if (!args.target) throw new Error("restyle pede target (pasta, modelo ou cidade)");
        if (!args.style) throw new Error(`restyle pede style (${Object.keys(PALETTES).join(", ")})`);
        const { rules, roles } = restyleRules(args.style, args.wallColor);
        const r = await bulk(args.target, rules, region);
        const byRole = new Map<string, number>();
        roles.forEach((role, i) => byRole.set(role.split(":")[0], (byRole.get(role.split(":")[0]) ?? 0) + (r.counts[String(i + 1)] ?? 0)));
        return text(
          [
            `Estilo ${args.style} aplicado em ${args.target}: ${total(r)} peças (${[...byRole].map(([k, v]) => `${k} ${v}`).join(", ")}) de ${r.scanned} instâncias examinadas.`,
            ...(total(r) === 0 ? ["Nenhuma peça tem os nomes do studio_structure/studio_city (Muro, Telhado, Piso...). Para peças feitas à mão use studio_set_properties."] : []),
            ...(r.errors.length ? [`Erros: ${r.errors.join("; ")}`] : []),
          ].join("\n"),
        );
      }

      if (args.action === "detect") {
        const r = (await bridge.call("style_scan", { path: args.target ?? "Workspace" }, 120_000)) as { parts: number; colors: StyleColor[]; materials: StyleColor[] };
        if (!r.parts) throw new Error("não achei peças nesse caminho");
        const matches = matchStyle(r.colors, r.materials);
        return text(
          [
            `Estilo de ${args.target ?? "Workspace"} (${r.parts} peças):`,
            "Cores dominantes: " + describeColors(r.colors).map((c) => `${c.hex} ${c.name} ${c.percent}%`).join(" · "),
            "Materiais: " + r.materials.map((m) => `${m.key} ${m.percent}%`).join(" · "),
            `Paleta mais parecida: ${matches[0].style} (distância ${matches[0].distance}); depois ${matches[1].style} (${matches[1].distance}), ${matches[2].style} (${matches[2].distance}).`,
            `Use style: "${matches[0].style}" no studio_structure/studio_city para combinar, ou restyle para uniformizar.`,
          ].join("\n"),
        );
      }

      if (args.action === "clear") {
        if (!region) throw new Error("clear pede center e size (a caixa [x,y,z])");
        const r = (await bridge.call("region_clear", { path: args.target ?? "Workspace", center: args.center, size: args.size, classes: args.classes, name: args.namePattern, terrain: args.terrain, dryRun: args.dryRun }, 180_000)) as { count: number; names: string[]; dryRun?: boolean; terrain?: boolean };
        return text(
          [
            `${r.dryRun ? "Seriam apagados" : "Apagados"} ${r.count} objeto(s) na caixa${r.terrain ? " e o terreno da caixa" : ""}.`,
            ...r.names.slice(0, 40).map((n) => `- ${n}`),
            ...(r.names.length > 40 ? [`… e mais ${r.names.length - 40}`] : []),
            r.dryRun ? "Rode de novo sem dryRun para apagar (use studio_history snapshot antes)." : "Reconstrua a área com studio_city/studio_structure/studio_prefab.",
          ].join("\n"),
        );
      }

      if (args.action === "expand") {
        if (!args.target) throw new Error("expand pede target (a pasta ou o modelo a repetir)");
        const b = (await bridge.call("bounds_of", { path: args.target })) as Bounds;
        const offset = args.offset ?? [Math.round(b.size[0] + 10), 0, 0];
        const count = Math.min(12, args.count);
        const r = (await bridge.call("region_expand", { path: args.target, offset, count, newName: args.name }, 180_000)) as { created: string[] };
        let terrainNote = "";
        if (args.terrain) {
          for (let i = 1; i <= count; i++) {
            await bridge.call("terrain_copy", { center: [b.center[0], 100, b.center[2]], size: [b.size[0], 400, b.size[2]], offset: [offset[0] * i, offset[1] * i, offset[2] * i] }, 300_000);
          }
          terrainNote = " Terreno copiado junto.";
        }
        return text(`Mapa expandido com ${r.created.length} cópia(s) deslocadas ${offset.join(", ")}: ${r.created.join(", ")}.${terrainNote} Confira as junções com studio_view (map).`);
      }

      if (args.action === "spawn") {
        if (!args.center && !args.positions?.length) throw new Error("spawn pede center [x, y, z] (ou positions)");
        const nodes = spawnNodes({ center: (args.center ?? args.positions?.[0]) as [number, number, number], count: args.count, radius: args.radius, shape: args.shape, positions: args.positions as [number, number, number][] | undefined, name: args.name });
        const built = (await bridge.call("build", { parent: args.parent, nodes, uniqueNames: true }, 60_000)) as BuildResult;
        let snapped = "";
        if (built.roots?.length) {
          const s = (await bridge.call("snap_to_ground", { paths: built.roots }, 60_000)) as { moved: number };
          snapped = ` Assentados no chão: ${s.moved}/${built.roots.length}.`;
        }
        return text(`${formatBuild(built, false)}${snapped}`);
      }

      if (args.action === "setup") {
        if (!args.preset) throw new Error(`setup pede preset (${SETUP_PRESETS.join(", ")})`);
        const r = await bulk(args.target ?? "Workspace", setupRules(args.preset), region, args.dryRun);
        return text(`${args.dryRun ? "Seriam ajustadas" : "Ajustadas"} ${total(r)} peças com "${args.preset}" (${SETUP_DESCRIPTIONS[args.preset]}). ${r.scanned} instâncias examinadas.${r.errors.length ? ` Erros: ${r.errors.join("; ")}` : ""}`);
      }

      // optimize
      const root = args.target ?? "Workspace";
      const report: string[] = [];
      const plans: [string, "sombras" | "decoracao" | "ancorar", boolean][] = [["peças pequenas com sombra", "sombras", true], ["decoração com colisão", "decoracao", true], ["peças soltas (não ancoradas)", "ancorar", false]];
      for (const [label, preset, safeToApply] of plans) {
        const dry = await bulk(root, setupRules(preset), region, true);
        const n = total(dry);
        if (args.apply && safeToApply && n > 0) {
          const done = await bulk(root, setupRules(preset), region, false);
          report.push(`- ${label}: ${total(done)} ajustadas (${preset})`);
        } else {
          report.push(`- ${label}: ${n}${n && !safeToApply ? ` — rode setup preset ancorar se forem cenário (NÃO ancore peças que precisam cair)` : n ? ` — rode optimize apply=true` : ""}`);
        }
      }
      let perf = "";
      try {
        perf = formatPerf((await bridge.call("perf", {}, 120_000)) as PerfData);
      } catch {
        perf = "";
      }
      return text([`Otimização de ${root}${args.apply ? " (aplicada)" : " (relatório; apply=true aplica sombras e decoração)"}:`, ...report, perf].filter(Boolean).join("\n"));
    }),
  );
}
