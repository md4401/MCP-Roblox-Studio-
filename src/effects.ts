import type { BuildNode } from "./kits.js";
import { CATEGORIES, EFFECTS, PROP_TYPES, type Component, type EffectDef } from "./presets/effects.js";

/**
 * Efeitos visuais: transforma o catálogo (src/presets/effects.ts) em nós do studio_build e em Luau para o kit.
 */

export interface EffectRequest {
  effect: string;
  /** Cor principal e secundária ("#RRGGBB"); o padrão vem do catálogo. */
  color?: string;
  color2?: string;
  /** Multiplica tamanho, velocidade e alcance (0,1–20). */
  scale?: number;
  /** Multiplica a taxa de partículas (0–10). */
  intensity?: number;
  /** Tempo de vida das partículas, em segundos (0,1–20). */
  lifetime?: number;
  /** ID de imagem do usuário (rbxassetid://123 ou só o número) no lugar da textura embutida. */
  texture?: string;
  /** false remove as luzes do efeito. */
  light?: boolean;
  name?: string;
}

export const LIMITS = { rate: 500, lifetime: 20, components: 12, scaleMin: 0.1, scaleMax: 20, intensityMax: 10, totalRateWarn: 1500 };

export function getEffect(name: string): EffectDef {
  const def = EFFECTS[name];
  if (!def) {
    throw new Error(`efeito "${name}" não existe. Disponíveis: ${Object.keys(EFFECTS).join(", ")} (action list mostra a descrição de cada um)`);
  }
  return def;
}

const HEX = /^#[0-9a-fA-F]{6}$/;

function checkColor(value: string | undefined, label: string): void {
  if (value !== undefined && !HEX.test(value)) throw new Error(`${label}: use o formato "#RRGGBB" (recebi "${value}")`);
}

export function normalizeTexture(value: string): string {
  if (/^\d{3,}$/.test(value)) return `rbxassetid://${value}`;
  if (/^rbxassetid:\/\/\d+$/.test(value) || /^rbxasset:\/\/textures\/[\w/.-]+$/.test(value)) return value;
  throw new Error(`texture: use um ID de imagem (ex.: 1234567890 ou rbxassetid://1234567890); recebi "${value}"`);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function substitute(value: unknown, c1: string, c2: string): unknown {
  if (value === "$c1") return c1;
  if (value === "$c2") return c2;
  if (Array.isArray(value)) return value.map((v) => substitute(v, c1, c2));
  return value;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Multiplica números, listas de números (faixas, vetores) e sequências [[tempo, valor], ...]. */
export function scaleValue(value: unknown, k: number): unknown {
  if (typeof value === "number") return round3(value * k);
  if (Array.isArray(value)) {
    if (value.length > 0 && value.every((v) => Array.isArray(v))) {
      return value.map((pair: unknown[]) => [pair[0], typeof pair[1] === "number" ? round3(pair[1] * k) : pair[1], ...(pair.length > 2 ? [pair[2]] : [])]);
    }
    return value.map((v) => (typeof v === "number" ? round3(v * k) : v));
  }
  return value;
}

/** Os componentes do efeito já com cores, escala, intensidade, vida, textura e luz aplicados. */
export function customizeComponents(def: EffectDef, req: EffectRequest): Component[] {
  checkColor(req.color, "color");
  checkColor(req.color2, "color2");
  const scale = req.scale ?? 1;
  const intensity = req.intensity ?? 1;
  if (!(scale >= LIMITS.scaleMin && scale <= LIMITS.scaleMax)) throw new Error(`scale: entre ${LIMITS.scaleMin} e ${LIMITS.scaleMax}`);
  if (!(intensity >= 0 && intensity <= LIMITS.intensityMax)) throw new Error(`intensity: entre 0 e ${LIMITS.intensityMax}`);
  if (req.lifetime !== undefined && !(req.lifetime >= 0.1 && req.lifetime <= LIMITS.lifetime)) throw new Error(`lifetime: entre 0,1 e ${LIMITS.lifetime} segundos`);
  const texture = req.texture ? normalizeTexture(req.texture) : undefined;
  const c1 = req.color ?? def.color;
  const c2 = req.color2 ?? def.color2 ?? req.color ?? def.color;

  let components = clone(def.components ?? []);
  if (req.light === false) components = components.filter((c) => c.className !== "PointLight" && c.className !== "SpotLight");
  if (components.length > LIMITS.components) throw new Error(`no máximo ${LIMITS.components} componentes por efeito`);

  return components.map((component) => {
    const props: Record<string, unknown> = {};
    for (const [key, raw] of Object.entries(component.properties)) {
      let value = substitute(raw, c1, c2);
      if (component.scaled?.includes(key) && scale !== 1) value = scaleValue(value, scale);
      props[key] = value;
    }
    if (component.className === "ParticleEmitter") {
      if (typeof props.Rate === "number") props.Rate = Math.min(LIMITS.rate, round3(props.Rate * intensity));
      if (req.lifetime !== undefined) props.Lifetime = [round3(req.lifetime * 0.8), req.lifetime];
      if (texture) props.Texture = texture;
    } else if ((component.className === "Trail" || component.className === "Beam") && texture) {
      props.Texture = texture;
      if (component.className === "Trail" && req.lifetime !== undefined) props.Lifetime = req.lifetime;
    } else if (component.className === "Trail" && req.lifetime !== undefined) {
      props.Lifetime = req.lifetime;
    }
    // No mapa, efeitos de rajada repetem (em jogo, Efeitos.Tocar emite uma vez).
    if (def.oneShot && component.className === "ParticleEmitter" && def.burst) {
      props.Rate = Math.min(LIMITS.rate, round3((def.burst / 2.5) * intensity));
    }
    return { ...component, properties: props };
  });
}

export function safeName(effect: string, name?: string): string {
  const base = (name ?? effect).replace(/[^\p{L}\p{N}_-]+/gu, "");
  return `Efeito_${base || effect}`;
}

function node(component: Component, extra: Record<string, unknown> = {}): BuildNode {
  return { className: component.className, name: component.name, properties: { ...component.properties, ...extra } };
}

export interface PlacementInfo {
  /** Tamanho da peça onde o efeito vai [x, y, z] (para posicionar as pontas de uma trilha). */
  size?: [number, number, number];
  /** Deslocamento do efeito dentro da peça. */
  offset?: [number, number, number];
}

export interface EffectNodes {
  /** Nós para criar dentro da peça-âncora (Attachments e seus componentes). */
  nodes: BuildNode[];
  /** Nós para criar direto no alvo (Highlight, ForceField...). */
  onTarget: BuildNode[];
  /** Soma das taxas de partículas por segundo. */
  totalRate: number;
  emitters: number;
  warnings: string[];
}

function totals(components: Component[]): { rate: number; emitters: number } {
  let rate = 0;
  let emitters = 0;
  for (const c of components) {
    if (c.className === "ParticleEmitter") {
      emitters += 1;
      rate += Number(c.properties.Rate ?? 0);
    }
  }
  return { rate, emitters };
}

/** Nós de um efeito de ponto/corpo/trilha/área/alvo, prontos para o studio_build (parent = peça-âncora ou alvo). */
export function effectNodes(req: EffectRequest, info: PlacementInfo = {}): EffectNodes {
  const def = getEffect(req.effect);
  if (!def.components || def.placement === "comportamento" || def.placement === "runtime") {
    throw new Error(
      def.placement === "runtime"
        ? `"${req.effect}" é um efeito de execução: use pela API do kit efeitos (${def.api ?? "veja studio_help efeitos"}).`
        : `"${req.effect}" é uma animação por tag: use action add com um alvo (a ferramenta põe a tag e os atributos).`,
    );
  }
  const components = customizeComponents(def, req);
  const name = safeName(req.effect, req.name);
  const { rate, emitters } = totals(components);
  const warnings: string[] = [];
  if (rate > LIMITS.totalRateWarn) warnings.push(`taxa total de ${Math.round(rate)} partículas/s é alta; reduza intensity ou scale em celulares`);

  const onTarget = components.filter((c) => c.onTarget).map((c) => node(c));
  const inAttachment = components.filter((c) => !c.onTarget);
  const offset = info.offset ?? [0, 0, 0];

  if (def.placement === "trilha") {
    const half = Math.max(0.3, (info.size?.[1] ?? 2) * 0.4);
    const a = `${name}_A`;
    const b = `${name}_B`;
    const trailNodes = inAttachment.filter((c) => c.className === "Trail").map((c) => node(c, { Attachment0: `./../${a}`, Attachment1: `./../${b}` }));
    return {
      nodes: [
        { className: "Attachment", name: a, properties: { Position: [offset[0], offset[1] + half, offset[2]] }, children: trailNodes },
        { className: "Attachment", name: b, properties: { Position: [offset[0], offset[1] - half, offset[2]] } },
      ],
      onTarget,
      totalRate: rate,
      emitters,
      warnings,
    };
  }

  return {
    nodes: inAttachment.length
      ? [{ className: "Attachment", name, properties: { Position: offset }, children: inAttachment.map((c) => node(c)) }]
      : [],
    onTarget,
    totalRate: rate,
    emitters,
    warnings,
  };
}

/** Raio entre dois pontos: o Attachment B (ponta) e o Attachment A com o Beam apontando para B pelo caminho. */
export function beamNodes(req: EffectRequest, endPath: string): { start: BuildNode[]; end: BuildNode[]; endName: string; warnings: string[] } {
  const def = getEffect(req.effect);
  if (def.placement !== "raio") throw new Error(`"${req.effect}" não é um raio; use um destes: ${Object.entries(EFFECTS).filter(([, d]) => d.placement === "raio").map(([n]) => n).join(", ")}`);
  const components = customizeComponents(def, req);
  const name = safeName(req.effect, req.name);
  const endName = `${name}_B`;
  return {
    endName,
    warnings: [],
    end: [{ className: "Attachment", name: endName, properties: { Position: [0, 0, 0] } }],
    start: [
      {
        className: "Attachment",
        name: `${name}_A`,
        properties: { Position: [0, 0, 0] },
        children: components.filter((c) => c.className === "Beam").map((c) => node(c, { Attachment0: `./../${name}_A`, Attachment1: `${endPath}/${endName}` })),
      },
    ],
  };
}

/** Animação por tag: a tag e os atributos que o kit anima. */
export function behaviorProperties(effect: string, overrides: Record<string, number | string | boolean> = {}): Record<string, unknown> {
  const def = getEffect(effect);
  if (def.placement !== "comportamento" || !def.behavior) throw new Error(`"${effect}" não é uma animação por tag`);
  const props: Record<string, unknown> = { $tags: [def.behavior.tag] };
  for (const [k, v] of Object.entries({ ...def.behavior.attributes, ...overrides })) props[`@${k}`] = v;
  return props;
}

export function listEffects(category?: string): string {
  if (category && !(CATEGORIES as readonly string[]).includes(category)) throw new Error(`categoria inválida (${CATEGORIES.join(", ")})`);
  const lines: string[] = [];
  for (const cat of CATEGORIES) {
    if (category && cat !== category) continue;
    const entries = Object.entries(EFFECTS).filter(([, d]) => d.category === cat);
    if (!entries.length) continue;
    lines.push(`${cat}:`);
    for (const [name, d] of entries) {
      const how =
        d.placement === "runtime"
          ? `só em jogo: ${d.api}`
          : d.placement === "comportamento"
            ? `tag ${d.behavior?.tag} (${d.behavior?.note})`
            : d.placement === "area"
              ? "área (clima)"
              : d.placement === "corpo"
                ? "corpo/personagem"
                : d.placement === "raio"
                  ? "entre dois pontos"
                  : d.placement === "alvo"
                    ? "no próprio objeto"
                    : d.placement === "trilha"
                      ? "trilha (precisa de movimento)"
                      : "ponto";
      lines.push(`  - ${name} [${how}]: ${d.description}`);
    }
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------- Luau do kit

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Valor JSON como literal de tabela Luau (tabuladores; o StyLua ajusta o resto). */
export function toLuau(value: unknown, depth = 0): string {
  const pad = "\t".repeat(depth + 1);
  const end = "\t".repeat(depth);
  if (value === null || value === undefined) return "nil";
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    if (value.every((v) => typeof v === "number" || typeof v === "string") && value.length <= 6) return `{ ${value.map((v) => toLuau(v)).join(", ")} }`;
    return `{\n${value.map((v) => `${pad}${toLuau(v, depth + 1)},`).join("\n")}\n${end}}`;
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (!entries.length) return "{}";
  return `{\n${entries.map(([k, v]) => `${pad}${IDENT.test(k) ? k : `[${JSON.stringify(k)}]`} = ${toLuau(v, depth + 1)},`).join("\n")}\n${end}}`;
}

/** Conteúdo de kits/efeitos/Catalogo.luau (gerado; npm run gen-effects). */
export function luauCatalog(): string {
  const efeitos: Record<string, unknown> = {};
  for (const [name, def] of Object.entries(EFFECTS)) {
    efeitos[name] = {
      categoria: def.category,
      posicao: def.placement,
      descricao: def.description,
      cor: def.color,
      cor2: def.color2 ?? def.color,
      unico: def.oneShot === true,
      rajada: def.burst ?? 0,
      duracao: def.duration ?? 3,
      ...(def.area ? { area: { tamanho: def.area.size, altura: def.area.height } } : {}),
      ...(def.behavior ? { tag: def.behavior.tag } : {}),
      ...(def.api ? { api: def.api } : {}),
      componentes: (def.components ?? []).map((c) => ({
        classe: c.className,
        nome: c.name,
        props: c.properties,
        escalar: c.scaled ?? [],
        noAlvo: c.onTarget === true,
      })),
    };
  }
  const body = toLuau({ Tipos: PROP_TYPES, Efeitos: efeitos });
  return `-- GERADO por "npm run gen-effects" a partir de src/presets/effects.ts. NÃO edite à mão: mude o catálogo e gere de novo.\nreturn ${body}\n`;
}

// ---------------------------------------------------------------- ajuda

export const EFFECTS_HELP = `Efeitos visuais — studio_effect (no mapa) e kit efeitos (em jogo)

COMO USAR
- studio_effect action list [category]: o catálogo abaixo. add: cria o efeito. preview: dispara uma rajada no editor (depois
  tire studio_view screenshot). remove: apaga.
- add — onde: target (caminho de peça, modelo ou Tool) OU position [x,y,z] (cria uma peça-âncora invisível "..._Ancora").
  Ajustes (todos opcionais): color e color2 ("#RRGGBB"), scale (0,1–20: tamanho/velocidade/alcance), intensity (0–10: quantidade de
  partículas), lifetime (segundos), texture (ID de imagem seu), light=false (sem luz), name (vários efeitos no mesmo objeto), offset.
- Exemplos:
  studio_effect add fogo target "Workspace/Tocha"                       (chama + luz laranja)
  studio_effect add magia position [0,3,0] color "#22d3ee" scale 1.5   (altar azul)
  studio_effect add contorno target "Workspace/Bau" color "#ffe14d"    (contorno de item interativo)
  studio_effect add raio_eletrico target "Workspace/TorreA" target2 "Workspace/TorreB"
  studio_effect add chuva position [0,60,0] size [200,1,200]           (região de chuva)
  studio_effect add aura_luz forPlayers true                           (aura de todos os jogadores; instala o kit)
  studio_effect add girar target "Workspace/Moeda1" settings {"Velocidade":180}   (animação por tag)
- Trilhas só aparecem em movimento (prenda em Tool, projétil ou NPC; jogadores: forPlayers). Rajadas (explosao, confete,
  estrelas...) no mapa repetem; em jogo use Efeitos.Tocar. Efeitos de tela e interface só existem em jogo (API abaixo).
- Veja resultados de verdade com studio_play (start, andar, shot): partículas e trilhas se movem; o editor mostra só um instante.

CATÁLOGO
${listEffects()}

EM JOGO — kit efeitos (studio_install_kit efeitos; local Efeitos = require(ReplicatedStorage.Efeitos.Efeitos))
- Mundo: Efeitos.Tocar(nome, peça|Vector3|CFrame, opcoes) rajada que se apaga sozinha · Efeitos.Anexar(alvo, nome, opcoes) fixo, devolve
  { Destroy } · Efeitos.Raio(de, para, nome, opcoes) · Efeitos.Anel(onde, cor, raio) · Efeitos.Numero(onde, texto, cor).
  opcoes: Cor, Cor2 (Color3 ou "#RRGGBB"), Escala, Intensidade, Vida, Duracao, Quantidade.
- Jogadores: Player:SetAttribute("Aura", "aura_fogo") e ("Trilha", "trilha_neon") (loja, pet, VIP; "" remove); ou os padrões
  @AuraPadrao / @TrilhaPadrao em ReplicatedStorage/Efeitos (studio_effect forPlayers) · Efeitos.Aura(personagem, nome) / Efeitos.Trilha.
- Clima (servidor): Efeitos.Clima("chuva", 1.5) · Efeitos.Clima("") desliga. Segue a câmera de cada jogador.
- Tela (cliente): Efeitos.Tela.Flash(cor, tempo), Vinheta(cor, tempo), Tremer(forca, tempo), Borrar(forca, tempo),
  Transicao(cor, tempo, noMeio), NivelAcima(nivel). Do servidor: Efeitos.TelaPara(jogador, "Flash", cor, tempo) ou TelaParaTodos.
- Interface (cliente): Efeitos.Interface.Confete(qtd), Brilho(guiObject, cor), Aviso(texto, cor).
- Animação por tag em qualquer Part/Model: Girar (@Velocidade graus/s, @Eixo), Flutuar (@Altura, @Velocidade), Pulsar (@Escala,
  @Velocidade), Balancar (@Angulo, @Velocidade), BrilhoPulsante (@Velocidade). Rodam no cliente, só perto da câmera; a posição real
  (colisão) não muda: use em decoração, moedas e itens ancorados.
- Ligações automáticas (opção LIGACOES, só com o kit presente): Combate/Abate → EFEITO_ABATE; Niveis/SubiuDeNivel → EFEITO_NIVEL + anel +
  aviso; Coleta/Coletado e Inventario/ItemAdicionado → EFEITO_COLETA; Loja/ItemComprado, Melhorias/Comprada, Roubo/ItemComprado →
  EFEITO_COMPRA; Missoes/MissaoConcluida e Conquistas/ConquistaDesbloqueada → EFEITO_VITORIA + confete; Renascimento/Renasceu → anel
  + flash; Pets/PetChocado → EFEITO_PET; Limpeza/ManchaLimpa → bolhas; Mochila/Vendido → moedas + número; Rodadas → flash. Troque os
  nomes em ServerScriptService/Efeitos/Config (studio_edit_script) ou na instalação (options).
- Opções do kit: QUALIDADE (baixa/media/alta), MAX_ATIVOS, DISTANCIA_ANIMACAO, AURA_PADRAO, TRILHA_PADRAO, CLIMA_PADRAO,
  CLIMA_INTENSIDADE, CICLO_DIA_MINUTOS (dia/noite), EFEITO_* (veja kit_list efeitos).

DESEMPENHO (celular conta)
- Até ~1500 partículas/s no mapa inteiro (studio_summarize_place perf: true avisa); no máximo 500 por emissor. Poucos efeitos fixos
  grandes valem mais que muitos pequenos; luzes com Shadows ficam desligadas por padrão; QUALIDADE baixa corta 70% das partículas.
- Rajadas em jogo respeitam MAX_ATIVOS; clima e animações só funcionam perto da câmera.

LIMITES
- Texturas: só as embutidas do Roblox (brilho, fumaça, fogo) ou o ID de imagem que você passar em texture; sem upload automático.
  Sem sons (precisam de IDs). Aparência (cores, tamanhos, taxas) é estimada: confira com preview/studio_play e ajuste com scale,
  intensity e color. Para outro visual, edite as propriedades do ParticleEmitter criado (studio_set_properties).`;
