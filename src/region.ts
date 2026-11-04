import { colorName, deltaE, type RGB } from "./imageCompare.js";
import type { BuildNode } from "./kits.js";
import { PALETTES } from "./presets/palettes.js";
import { part, type Vec } from "./roads.js";

/**
 * Edição de região (studio_region): regras de estilo por nome das peças, presets de colisão/sombra/ancoragem,
 * leitura do estilo de um lugar e spawns. As regras viram chamadas `bulk_set` do plugin.
 */

export interface BulkRule {
  /** Padrão Lua para o nome (ex.: "^Muro"). */
  name?: string;
  class?: string;
  maxSize?: number;
  minSize?: number;
  unanchoredOnly?: boolean;
  properties?: Record<string, unknown>;
}

/** Papéis das peças geradas pelo studio_structure / studio_city e o nome que começam. */
export const ROLE_PATTERNS: Record<"wall" | "trim" | "roof" | "floor" | "door" | "glass", string[]> = {
  wall: ["^Muro", "^Empena", "^Parede"],
  trim: ["^Fundacao", "^Friso", "^Peitoril", "^Ameia", "^Plat", "^Passarela", "^Degrau", "^Aduela", "^Coroa", "^Rodape"],
  roof: ["^Telhado", "^Teto", "^Cupula", "^Cone"],
  floor: ["^Piso"],
  door: ["^Verga", "^Porta"],
  glass: ["^Vidro"],
};

export function restyleRules(style: string, wallColor?: string): { rules: BulkRule[]; roles: string[] } {
  const palette = PALETTES[style];
  if (!palette) throw new Error(`estilo "${style}" não existe. Disponíveis: ${Object.keys(PALETTES).join(", ")}`);
  if (wallColor !== undefined && !/^#[0-9a-fA-F]{6}$/.test(wallColor)) throw new Error('wallColor: use o formato "#RRGGBB"');
  const surfaces = { wall: { ...palette.wall, color: wallColor ?? palette.wall.color }, trim: palette.trim, roof: palette.roof, floor: palette.floor, door: palette.door, glass: palette.glass };
  const rules: BulkRule[] = [];
  const roles: string[] = [];
  for (const [role, patterns] of Object.entries(ROLE_PATTERNS) as [keyof typeof ROLE_PATTERNS, string[]][]) {
    for (const name of patterns) {
      const surface = surfaces[role];
      rules.push({ name, class: "BasePart", properties: role === "glass" ? { Color: surface.color } : { Color: surface.color, Material: surface.material } });
      roles.push(`${role}:${name}`);
    }
  }
  return { rules, roles };
}

export const SETUP_PRESETS = ["decoracao", "solido", "sombras", "ancorar"] as const;
export type SetupPreset = (typeof SETUP_PRESETS)[number];

const DECOR_NAMES = ["^Folhagem", "^Copa", "^Camada", "^Folha", "^Flor", "^Vidro", "^Janela", "^Peitoril", "^Tapete", "^Quadro", "^Haste%d", "^Luz"];
const SOLID_NAMES = ["^Muro", "^Parede", "^Piso", "^Fundacao", "^Telhado", "^Calcada", "^Rua", "^Laje", "^Degrau", "^Tronco", "^Pilar", "^Corpo"];

export const SETUP_DESCRIPTIONS: Record<SetupPreset, string> = {
  decoracao: "folhagem, flores, vidros, tapetes e quadros sem colisão, toque nem consulta (o jogador não esbarra e o servidor poupa trabalho)",
  solido: "paredes, pisos, ruas, calçadas, telhados, degraus e troncos com colisão",
  sombras: "peças pequenas (< 4 studs) deixam de projetar sombra: bem mais leve no celular",
  ancorar: "peças soltas fora de personagens ficam ancoradas (a física não as derruba nem custa desempenho)",
};

export function setupRules(preset: SetupPreset): BulkRule[] {
  switch (preset) {
    case "decoracao":
      return DECOR_NAMES.map((name) => ({ name, class: "BasePart", properties: { CanCollide: false, CanTouch: false, CanQuery: false } }));
    case "solido":
      return SOLID_NAMES.map((name) => ({ name, class: "BasePart", properties: { CanCollide: true } }));
    case "sombras":
      return [{ class: "BasePart", maxSize: 4, properties: { CastShadow: false } }];
    case "ancorar":
      return [{ class: "BasePart", unanchoredOnly: true, properties: { Anchored: true } }];
  }
}

export interface StyleColor {
  key: string;
  percent: number;
}

const hexToRgb = (hex: string): RGB => {
  const n = parseInt(hex.slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

/** O plugin devolve cores quantizadas em 4 bits ("a0b0c0"); recentraliza e nomeia. */
export function describeColors(colors: StyleColor[]): { hex: string; name: string; percent: number }[] {
  return colors.map((c) => {
    const [r, g, b] = hexToRgb(c.key).map((v) => Math.min(255, v + 8)) as RGB;
    return { hex: `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase()}`, name: colorName([r, g, b]), percent: c.percent };
  });
}

export interface StyleMatch {
  style: string;
  distance: number;
}

/** Qual paleta do projeto mais se parece com as cores e materiais do lugar (menor distância = mais parecida). */
export function matchStyle(colors: StyleColor[], materials: StyleColor[]): StyleMatch[] {
  const sample = describeColors(colors);
  const totalWeight = sample.reduce((s, c) => s + c.percent, 0) || 1;
  const out: StyleMatch[] = [];
  for (const [style, p] of Object.entries(PALETTES)) {
    const keys = [p.wall.color, p.trim.color, p.roof.color, p.floor.color].map((h) => hexToRgb(h.slice(1)));
    let sum = 0;
    for (const c of sample) sum += c.percent * Math.min(...keys.map((k) => deltaE(hexToRgb(c.hex.slice(1)), k)));
    let distance = sum / totalWeight;
    for (const m of materials) {
      if ([p.wall.material, p.roof.material, p.floor.material, p.trim.material].includes(m.key)) distance -= Math.min(8, m.percent / 6);
    }
    out.push({ style, distance: Math.round(distance * 10) / 10 });
  }
  return out.sort((a, b) => a.distance - b.distance);
}

export interface SpawnRequest {
  center: Vec;
  count?: number;
  radius?: number;
  shape?: "anel" | "grade" | "lista";
  positions?: Vec[];
  name?: string;
}

export function spawnNodes(req: SpawnRequest): BuildNode[] {
  const [cx, cy, cz] = req.center;
  const shape = req.shape ?? (req.positions?.length ? "lista" : "anel");
  const count = Math.round(req.count ?? 4);
  if (!(count >= 1 && count <= 64)) throw new Error("count: de 1 a 64 spawns");
  const points: Vec[] = [];
  if (shape === "lista") {
    if (!req.positions?.length) throw new Error("shape lista pede positions [[x,y,z], ...]");
    points.push(...req.positions.slice(0, 64));
  } else if (shape === "grade") {
    const side = Math.ceil(Math.sqrt(count));
    for (let i = 0; i < count; i++) points.push([cx + (i % side - (side - 1) / 2) * 8, cy, cz + (Math.floor(i / side) - (side - 1) / 2) * 8]);
  } else {
    const radius = req.radius ?? Math.max(6, count * 1.6);
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      points.push([cx + Math.cos(a) * (count === 1 ? 0 : radius), cy, cz + Math.sin(a) * (count === 1 ? 0 : radius)]);
    }
  }
  const base = req.name ?? "Spawn";
  return points.map((p, i) => {
    const node = part(`${base}${points.length > 1 ? i + 1 : ""}`, [6, 1, 6], [p[0], p[1] + 0.5, p[2]], { Material: "SmoothPlastic", Color: "#38bdf8", Transparency: 0.5, Neutral: true, Duration: 0 });
    node.className = "SpawnLocation";
    return node;
  });
}

export const REGION_HELP = `studio_region — editar partes do mapa já construído
- scale: target (ou targets) + factor (0,05–20) + pivot base (padrão: o pé do objeto fica no chão) | center | [x,y,z]. Modelos usam ScaleTo (escala de verdade); peças e pastas
  escalam tamanho e posições em volta do pivô. "Aumente esse prédio em 30%" = factor 1.3. studio_selection mostra o que o usuário selecionou.
- restyle: target (pasta/modelo/cidade) + style (paleta) [+ wallColor]: recolore e troca o material por PAPEL, reconhecendo os nomes das peças do studio_structure/studio_city
  (Muro/Empena = parede, Telhado/Teto/Cupula = telhado, Piso, Fundacao/Friso/Peitoril/Ameia/Degrau = acabamento, Verga/Porta = porta, Vidro).
  Peças criadas à mão têm outros nomes: use studio_set_properties/studio_find. Antes de mexer em muita coisa: studio_history snapshot.
- detect: target (padrão Workspace): cores e materiais dominantes (com % da área) e a paleta do projeto mais parecida — use como style nos próximos studio_structure/studio_city
  para combinar com o que já existe (style matching).
- clear: center + size (caixa [x,y,z]) [+ target raiz, classes, namePattern, terrain=true para limpar também o terreno, dryRun]: apaga os objetos cujo centro está na caixa (regenerar
  uma área: clear → construir de novo). Use dryRun primeiro para ver a lista. Personagens e câmera nunca são apagados.
- expand: target + offset [x,y,z] (padrão: largura do objeto + 10 em X) + count (1–12) [+ terrain=true copia o terreno]: clona o trecho para além da borda (mapa maior); spawns das cópias saem.
- spawn: center + count (1–64) [+ radius, shape anel|grade|lista, positions]: cria SpawnLocations (neutros, translúcidos) e assenta no chão.
- setup: preset + target/região: ${(Object.entries(SETUP_DESCRIPTIONS) as [string, string][]).map(([k, v]) => `${k} (${v})`).join("; ")}.
- optimize: relatório do que dá para otimizar (dry-run de sombras, decoração e ancoragem, com contagens) e aplica os seguros com apply=true (sombras e decoração).
Região opcional em setup/optimize: center + size limitam a caixa. Tudo desfaz com Ctrl+Z (um passo por chamada).`;
