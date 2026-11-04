import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { StudioBridge } from "../bridge/server.js";
import { behaviorProperties, beamNodes, effectNodes, getEffect, listEffects, safeName, LIMITS } from "../effects.js";
import { loadKits } from "../kits.js";
import { CATEGORIES } from "../presets/effects.js";
import { formatBuild, type BuildResult } from "./format.js";
import { isInstalled, performInstall } from "./kits.js";
import { safe, text } from "./util.js";

const vec3 = z.array(z.number()).length(3);

interface Anchor {
  /** Peça (ou modelo/instância) onde criar o efeito. */
  path: string;
  className: string;
  size?: [number, number, number];
}

const KIT = "efeitos";

export function registerEffectsTool(server: McpServer, bridge: StudioBridge, kitsDir?: string): void {
  /** Garante o kit efeitos (animações por tag, auras e trilhas de jogadores, clima, tela e interface). */
  async function ensureKit(): Promise<string | null> {
    const kit = loadKits(kitsDir).get(KIT);
    if (!kit) throw new Error(`o kit ${KIT} não foi encontrado nesta instalação`);
    if (await isInstalled(bridge, kit)) return null;
    await performInstall(bridge, [kit]);
    return `Instalei o kit ${KIT} (ele anima os objetos, aplica auras/trilhas de jogadores, clima e efeitos de tela em jogo).`;
  }

  async function build(parent: string, nodes: unknown[], uniqueNames = false): Promise<BuildResult> {
    return (await bridge.call("build", { parent, nodes, uniqueNames }, 60_000)) as BuildResult;
  }

  async function anchorFor(target: string | undefined, position: number[] | undefined, parent: string, label: string, size?: number[]): Promise<Anchor> {
    if (target) {
      return (await bridge.call("effect_anchor", { path: target })) as Anchor;
    }
    if (!position) throw new Error("informe target (caminho de uma peça ou modelo) ou position [x,y,z]");
    const sz = size ?? [1, 1, 1];
    const built = await build(parent, [
      {
        className: "Part",
        name: `${label}_Ancora`,
        properties: { Anchored: true, CanCollide: false, CanTouch: false, CanQuery: false, CastShadow: false, Transparency: 1, Size: sz, Position: position },
      },
    ], true);
    const path = built.roots?.[0];
    if (!path) throw new Error(`não consegui criar a peça-âncora: ${JSON.stringify(built.errors ?? [])}`);
    return { path, className: "Part", size: sz as [number, number, number] };
  }

  server.registerTool(
    "studio_effect",
    {
      description:
        "Efeitos visuais prontos e ajustáveis: partículas (fogo, fumaça, faíscas, brilho, magia, cura, explosão, confete...), aura de corpo, trilhas, raios entre dois pontos, luzes/contorno/escudo, clima (chuva, neve, neblina, folhas, vaga-lumes), animação de objetos (girar, flutuar, pulsar, balançar) e efeitos de tela/interface (só em jogo, pelo kit efeitos). " +
        "action list: mostra o catálogo (opcionalmente por category). add: cria o efeito em um target (caminho de peça/modelo) ou position [x,y,z]; clima usa position + size; raio usa target/target2 ou position/position2; aura e trilha com forPlayers=true valem para todos os jogadores (instala o kit efeitos). " +
        "preview: dispara o efeito no editor (rajada) para tirar um print com studio_view. remove: apaga o efeito. Ajustes: color, color2 (\"#RRGGBB\"), scale, intensity, lifetime, texture (ID de imagem), light, name. Detalhes, API em jogo e exemplos: studio_help efeitos.",
      inputSchema: {
        action: z.enum(["list", "add", "preview", "remove"]),
        effect: z.string().optional().describe("nome do efeito do catálogo (action list mostra todos)"),
        category: z.enum(CATEGORIES).optional().describe("list: filtra por categoria"),
        target: z.string().optional().describe("caminho da peça, modelo ou Tool onde o efeito vai (ex.: Workspace/Tocha)"),
        target2: z.string().optional().describe("raio: caminho da segunda ponta"),
        position: vec3.optional().describe("[x,y,z] onde criar o efeito (cria uma peça-âncora invisível); clima: centro da região"),
        position2: vec3.optional().describe("raio: segunda ponta [x,y,z]"),
        size: z.array(z.number().positive()).length(3).optional().describe("clima: tamanho da região [x,y,z] (a chuva/neve cai da altura de position)"),
        offset: vec3.optional().describe("deslocamento do efeito dentro da peça [x,y,z]"),
        color: z.string().optional().describe('cor principal, ex.: "#ff6600"'),
        color2: z.string().optional().describe("cor secundária (fim do degradê)"),
        scale: z.number().optional().describe("multiplica tamanho, velocidade e alcance (0,1 a 20)"),
        intensity: z.number().optional().describe("multiplica a quantidade de partículas (0 a 10)"),
        lifetime: z.number().optional().describe("tempo de vida das partículas em segundos"),
        texture: z.string().optional().describe("ID de imagem do Roblox para as partículas (ex.: 1234567890)"),
        light: z.boolean().optional().describe("false remove as luzes do efeito"),
        name: z.string().optional().describe("nome do efeito (padrão: o do catálogo); use nomes diferentes para vários no mesmo objeto"),
        forPlayers: z.boolean().default(false).describe("aura/trilha para todos os jogadores (instala o kit efeitos e define o padrão)"),
        parent: z.string().default("Workspace").describe("onde criar a peça-âncora quando usar position"),
        settings: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).optional().describe("animação: troca atributos (ex.: {Velocidade: 180})"),
        count: z.number().int().min(1).max(200).default(30).describe("preview: partículas por emissor na rajada"),
      },
    },
    safe(async (args) => {
      if (args.action === "list") return text(listEffects(args.category));

      if (!args.effect && args.action === "add") throw new Error("informe effect (action list mostra o catálogo)");
      const req = {
        effect: args.effect ?? "",
        color: args.color,
        color2: args.color2,
        scale: args.scale,
        intensity: args.intensity,
        lifetime: args.lifetime,
        texture: args.texture,
        light: args.light,
        name: args.name,
      };

      if (args.action === "preview") {
        if (!args.target) throw new Error("preview pede target (caminho do objeto ou da peça-âncora do efeito)");
        const r = (await bridge.call("effect_preview", { path: args.target, count: args.count })) as Record<string, number>;
        return text(
          `Prévia em ${args.target}: ${r.emitters} emissor(es) disparados (${args.count} partículas cada), ${r.trails} trilha(s), ${r.beams} raio(s), ${r.lights} luz(es). ` +
            "Tire studio_view screenshot (ou screen) agora para ver. Trilhas só aparecem com movimento: use studio_play (walk + shot).",
        );
      }

      if (args.action === "remove") {
        if (!args.target) throw new Error("remove pede target (peça ou modelo que tem o efeito) e effect/name");
        const base = args.target;
        if (/_Ancora$/.test(base)) {
          return text(JSON.stringify(await bridge.call("delete_instance", { paths: [base] })));
        }
        const name = safeName(args.effect ?? "efeito", args.name);
        const paths = [`${base}/${name}`, `${base}/${name}_A`, `${base}/${name}_B`, `${base}/Contorno`, `${base}/Escudo`];
        return text(JSON.stringify(await bridge.call("delete_instance", { paths })));
      }

      // ---- add
      const def = getEffect(req.effect);
      const notes: string[] = [];

      if (def.placement === "runtime") {
        throw new Error(`"${req.effect}" só existe em jogo, pelo kit efeitos: ${def.api}. Use studio_install_kit efeitos e chame pelo script.`);
      }

      if (def.placement === "comportamento") {
        if (!args.target) throw new Error(`${req.effect} pede target (peça ou modelo a animar)`);
        const kitNote = await ensureKit();
        if (kitNote) notes.push(kitNote);
        const props = behaviorProperties(req.effect, args.settings);
        await bridge.call("set_properties", { paths: [args.target], properties: props });
        return text(
          [`Animação ${req.effect} aplicada em ${args.target} (tag ${def.behavior!.tag}; ${def.behavior!.note}).`, ...notes, "A animação roda em jogo (cliente), não no editor: confira com studio_play. Use em objetos decorativos sem colisão importante."].join("\n"),
        );
      }

      if ((def.placement === "corpo" || def.placement === "trilha") && (args.forPlayers || (!args.target && !args.position))) {
        const kitNote = await ensureKit();
        if (kitNote) notes.push(kitNote);
        const attribute = def.placement === "corpo" ? "@AuraPadrao" : "@TrilhaPadrao";
        await bridge.call("set_properties", { paths: ["ReplicatedStorage/Efeitos"], properties: { [attribute]: req.effect } });
        return text(
          [
            `${def.placement === "corpo" ? "Aura" : "Trilha"} "${req.effect}" definida como padrão de todos os jogadores (ReplicatedStorage/Efeitos ${attribute}).`,
            ...notes,
            "Para um jogador específico (loja, pet, VIP): Player:SetAttribute(\"" + (def.placement === "corpo" ? "Aura" : "Trilha") + "\", \"" + req.effect + "\"). Cores do catálogo (para outras cores use Efeitos.Aura/Efeitos.Trilha com opções).",
            "Veja em jogo: studio_play start + shot.",
          ].join("\n"),
        );
      }

      if (def.placement === "raio") {
        const startAnchor = await anchorFor(args.target, args.position, args.parent, safeName(req.effect, args.name), undefined);
        const endAnchor = await anchorFor(args.target2, args.position2, args.parent, `${safeName(req.effect, args.name)}_Fim`, undefined);
        const beam = beamNodes(req, endAnchor.path);
        await build(endAnchor.path, beam.end);
        const built = await build(startAnchor.path, beam.start);
        return text([formatBuild(built, false), `Raio ${req.effect} de ${startAnchor.path} até ${endAnchor.path}.`, "Veja com studio_effect preview ou studio_view screenshot."].join("\n"));
      }

      const areaSize = def.placement === "area" ? ((args.size ?? def.area?.size) as number[]) : undefined;
      const label = safeName(req.effect, args.name);
      const anchor = await anchorFor(args.target, args.position, args.parent, label, areaSize);
      if (def.placement === "area" && args.target) notes.push("Clima em um objeto existente: o emissor usa o tamanho dele como região.");
      const built = effectNodes(req, { size: anchor.size, offset: args.offset as [number, number, number] | undefined });
      const lines: string[] = [];
      if (built.nodes.length) {
        const result = await build(anchor.path, built.nodes);
        lines.push(formatBuild(result, false));
      }
      if (built.onTarget.length) {
        const result = await build(args.target ?? anchor.path, built.onTarget);
        lines.push(formatBuild(result, false));
      }
      lines.push(
        `Efeito ${req.effect} em ${anchor.path}: ${built.emitters} emissor(es), ≈ ${Math.round(built.totalRate)} partículas/s.`,
        ...built.warnings.map((w) => `Atenção: ${w}.`),
        ...notes,
      );
      if (def.placement === "trilha") lines.push("Trilhas só aparecem quando a peça se move (prenda em uma Tool, projétil ou NPC); para jogadores use forPlayers=true.");
      if (def.oneShot) lines.push("Efeito de rajada: no mapa ele repete; em jogo use Efeitos.Tocar para disparar uma vez.");
      if (def.placement === "area") lines.push(`Região ${areaSize?.join("x")} studs; a ${args.position?.[1] ?? "?"} de altura. Para seguir a câmera do jogador use Efeitos.Clima (kit efeitos).`);
      lines.push(`Limites: ≤ ${LIMITS.rate} partículas/s por emissor. Confira com studio_effect preview e studio_view screenshot.`);
      return text(lines.join("\n"));
    }),
  );
}
