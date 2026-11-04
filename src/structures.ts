import type { BuildNode } from "./kits.js";
import { PALETTES, type Palette, type Surface } from "./presets/palettes.js";

/**
 * Estruturas paramétricas (studio_structure): prédios com andares, janelas e portas de verdade (as paredes
 * são montadas ao redor das aberturas, sem precisar de união de peças), torres, muralhas, arcos e escadas.
 * Tudo alinhado aos eixos, em studs; o modelo tem a peça "Base" no pé como PrimaryPart.
 *
 * Convenção: norte = -Z, sul = +Z, leste = +X, oeste = -X (a mesma do studio_play).
 */

type Vec = [number, number, number];

export const STRUCTURE_KINDS = ["building", "tower", "wall", "arch", "stairs"] as const;
export type StructureKind = (typeof STRUCTURE_KINDS)[number];
export const ROOFS = ["flat", "gable", "pyramid", "dome", "battlement", "none"] as const;
export type Roof = (typeof ROOFS)[number];
export const SIDES = ["north", "south", "east", "west", "none"] as const;
export type Side = (typeof SIDES)[number];

export interface StructureRequest {
  kind: StructureKind;
  style: string;
  position: Vec;
  rotation?: number;
  /** Depende do tipo (ver STRUCTURE_HELP). */
  size?: number[];
  floors?: number;
  roof?: Roof;
  /** Janelas por andar em cada lado (padrão: automático pelo comprimento). */
  windows?: number;
  door?: Side;
  round?: boolean;
  color?: string;
  roofColor?: string;
  name?: string;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Giro em Y (graus) que aponta o eixo Z da peça para fora, no ângulo `a` (rad) em volta do centro. */
export const radialYaw = (a: number): number => r2(((Math.PI / 2 - a) * 180) / Math.PI);

function part(name: string, size: Vec, position: Vec, surface: Surface, extra: Record<string, unknown> = {}): BuildNode {
  return {
    className: "Part",
    name,
    properties: {
      Anchored: true,
      Size: size.map(r2),
      Position: position.map(r2),
      Material: surface.material,
      Color: surface.color,
      ...extra,
    },
  };
}

const baseNode = (): BuildNode => ({
  className: "Part",
  name: "Base",
  properties: {
    Anchored: true,
    Size: [1, 0.2, 1],
    Position: [0, 0.1, 0],
    Transparency: 1,
    CanCollide: false,
    CanTouch: false,
    CanQuery: false,
  },
});

export function paletteFor(style: string, overrides: { color?: string; roofColor?: string } = {}): Palette {
  const base = PALETTES[style];
  if (!base) throw new Error(`estilo "${style}" não existe. Disponíveis: ${Object.keys(PALETTES).join(", ")}`);
  return {
    ...base,
    wall: { ...base.wall, color: overrides.color ?? base.wall.color },
    roof: { ...base.roof, color: overrides.roofColor ?? base.roof.color },
  };
}

// ---------------------------------------------------------------- paredes com aberturas

interface Opening {
  /** Centro ao longo da parede (0 = meio). */
  c: number;
  w: number;
  /** Altura da base e do topo da abertura, a partir do pé da parede. */
  y0: number;
  y1: number;
  kind: "window" | "door";
}

/**
 * Uma parede (comprimento `len`, altura `h`, espessura `t`) montada em volta das aberturas.
 * `place` converte coordenadas locais (x ao longo da parede, y de baixo para cima) em peça do mundo.
 */
function wallPieces(
  name: string,
  len: number,
  h: number,
  openings: Opening[],
  place: (cx: number, cy: number, sx: number, sy: number, depth?: number) => { size: Vec; position: Vec },
  wall: Surface,
  glass: Surface,
  door: Surface,
  trim: Surface,
  thickness: number,
): BuildNode[] {
  const out: BuildNode[] = [];
  const sorted = [...openings].sort((a, b) => a.c - b.c);
  let cursor = -len / 2;
  let n = 0;
  const solid = (x0: number, x1: number, y0: number, y1: number) => {
    if (x1 - x0 < 0.05 || y1 - y0 < 0.05) return;
    const p = place((x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0);
    n += 1;
    out.push(part(`${name}${n}`, p.size, p.position, wall));
  };
  for (const o of sorted) {
    const x0 = o.c - o.w / 2;
    const x1 = o.c + o.w / 2;
    solid(cursor, x0, 0, h);
    solid(x0, x1, 0, o.y0);
    solid(x0, x1, o.y1, h);
    cursor = x1;
    if (o.kind === "window") {
      const pane = place(o.c, (o.y0 + o.y1) / 2, o.w, o.y1 - o.y0, 0.3);
      // O prefixo (Vidro, Peitoril, Verga) vem primeiro: studio_region reconhece o papel da peça pelo começo do nome.
      out.push(part(`Vidro${name}${out.length}`, pane.size, pane.position, glass, { Transparency: 0.45, CanCollide: false }));
      const sill = place(o.c, o.y0 - 0.25, o.w + 1, 0.5, thickness + 0.6);
      out.push(part(`Peitoril${name}${out.length}`, sill.size, sill.position, trim));
    } else {
      const lintel = place(o.c, o.y1 + 0.2, o.w + 1.2, 0.4, thickness + 0.4);
      out.push(part(`Verga${name}${out.length}`, lintel.size, lintel.position, door));
    }
  }
  solid(cursor, len / 2, 0, h);
  return out;
}

const DOOR_W = 5;
const DOOR_H = 7.5;
const WIN_W = 3.2;
const WIN_H = 4.6;
const WIN_SILL = 3;

function autoWindows(len: number): number {
  return Math.max(0, Math.min(12, Math.floor((len - 3) / 7)));
}

function windowOpenings(len: number, count: number, wallH: number, skipNear?: number): Opening[] {
  const out: Opening[] = [];
  const top = Math.min(WIN_SILL + WIN_H, wallH - 1.5);
  if (top - WIN_SILL < 1.5) return out;
  for (let i = 0; i < count; i++) {
    const c = -len / 2 + (len * (i + 0.5)) / count;
    if (skipNear !== undefined && Math.abs(c - skipNear) < DOOR_W / 2 + WIN_W / 2 + 1) continue;
    out.push({ c, w: WIN_W, y0: WIN_SILL, y1: top, kind: "window" });
  }
  return out;
}

// ---------------------------------------------------------------- prédio

const WALL_T = 1.2;
const FLOOR_H = 11;

export function roofGeometry(w: number, d: number, pitch = 0.6, overhang = 1.2) {
  const ridgeAlongX = w >= d;
  const span = ridgeAlongX ? d : w;
  const ridgeLen = ridgeAlongX ? w : d;
  const rise = (span / 2) * pitch;
  const angle = Math.atan2(rise, span / 2);
  const planeLen = span / 2 / Math.cos(angle) + overhang;
  return { ridgeAlongX, span, ridgeLen, rise, angle, planeLen, overhang };
}

function roofNodes(w: number, d: number, topY: number, roof: Roof, pal: Palette): BuildNode[] {
  const out: BuildNode[] = [];
  const surface = pal.roof;
  if (roof === "none") return out;
  if (roof === "flat" || roof === "battlement") {
    out.push(part("Teto", [w + 0.8, 1, d + 0.8], [0, topY + 0.5, 0], surface));
    if (roof === "flat") {
      const parapet: [string, Vec, Vec][] = [
        ["PlatN", [w + 0.8, 1.4, 0.8], [0, topY + 1.7, -d / 2 - 0.0]],
        ["PlatS", [w + 0.8, 1.4, 0.8], [0, topY + 1.7, d / 2]],
        ["PlatL", [0.8, 1.4, d - 0.8], [w / 2, topY + 1.7, 0]],
        ["PlatO", [0.8, 1.4, d - 0.8], [-w / 2, topY + 1.7, 0]],
      ];
      for (const [n, s, p] of parapet) out.push(part(n, s, p, pal.trim));
    } else {
      // Ameias: blocos de 2 com vão de 2 em volta do perímetro.
      let k = 0;
      for (let x = -w / 2 + 1; x <= w / 2 - 1; x += 4) {
        for (const z of [-d / 2 + 0.4, d / 2 - 0.4]) out.push(part(`Ameia${(k += 1)}`, [2, 2, 0.8], [x, topY + 2, z], pal.trim));
      }
      for (let z = -d / 2 + 5; z <= d / 2 - 5; z += 4) {
        for (const x of [-w / 2 + 0.4, w / 2 - 0.4]) out.push(part(`Ameia${(k += 1)}`, [0.8, 2, 2], [x, topY + 2, z], pal.trim));
      }
    }
    return out;
  }
  if (roof === "dome") {
    const dia = Math.min(w, d);
    out.push(part("Cupula", [dia, dia, dia], [0, topY, 0], surface, { Shape: "Ball" }));
    return out;
  }
  if (roof === "pyramid") {
    const h = Math.min(w, d) * 0.5 * 0.9;
    const layers = Math.max(2, Math.round(h / 1.5));
    for (let k = 0; k < layers; k++) {
      const f = 1 - k / layers;
      out.push(part(`Telhado${k + 1}`, [w * f + 0.8, h / layers, d * f + 0.8], [0, topY + (k + 0.5) * (h / layers), 0], surface));
    }
    return out;
  }
  // gable: duas águas inclinadas + empenas em degraus
  const g = roofGeometry(w, d);
  const sign = [1, -1];
  for (const s of sign) {
    const horizontal = g.span / 4 + (g.overhang * Math.cos(g.angle)) / 2;
    const centerY = topY + g.rise / 2 - (g.overhang * Math.sin(g.angle)) / 2;
    const deg = (g.angle * 180) / Math.PI;
    const thickness = 0.8;
    if (g.ridgeAlongX) {
      // planos inclinam em Z: o do norte (z<0) sobe para +Z (X negativo), o do sul o contrário
      out.push(
        part(s === 1 ? "TelhadoN" : "TelhadoS", [g.ridgeLen + g.overhang * 2, thickness, g.planeLen], [0, centerY, s === 1 ? -horizontal : horizontal], surface, {
          Orientation: [s === 1 ? -deg : deg, 0, 0],
        }),
      );
    } else {
      out.push(
        part(s === 1 ? "TelhadoO" : "TelhadoL", [g.planeLen, thickness, g.ridgeLen + g.overhang * 2], [s === 1 ? -horizontal : horizontal, centerY, 0], surface, {
          Orientation: [0, 0, s === 1 ? deg : -deg],
        }),
      );
    }
  }
  const steps = Math.max(2, Math.round(g.rise / 1.5));
  const stepH = g.rise / steps;
  for (let k = 0; k < steps; k++) {
    const width = g.span * (1 - (k + 0.5) / steps) - 0.4;
    for (const end of [1, -1]) {
      const along = (g.ridgeLen / 2 - WALL_T / 2) * end;
      out.push(
        g.ridgeAlongX
          ? part(`Empena${k}_${end}`, [WALL_T, stepH, width], [along, topY + (k + 0.5) * stepH, 0], pal.wall)
          : part(`Empena${k}_${end}`, [width, stepH, WALL_T], [0, topY + (k + 0.5) * stepH, along], pal.wall),
      );
    }
  }
  return out;
}

function buildingNodes(req: StructureRequest, pal: Palette): BuildNode[] {
  const [w = 24, d = 18, floorHeight = FLOOR_H] = req.size ?? [];
  const floors = Math.max(1, Math.min(12, req.floors ?? 2));
  const doorSide: Side = req.door ?? "south";
  const t = WALL_T;
  const out: BuildNode[] = [];
  out.push(part("Fundacao", [w + 1, 1, d + 1], [0, 0.5, 0], pal.trim));
  const wallH = floorHeight - 1;

  for (let f = 0; f < floors; f++) {
    const y = 1 + f * floorHeight;
    out.push(part(`Piso${f + 1}`, [w - 2 * t, 1, d - 2 * t], [0, y + 0.5, 0], pal.floor));
    const wallBottom = y + 1;
    const sides: { side: Exclude<Side, "none">; len: number }[] = [
      { side: "north", len: w },
      { side: "south", len: w },
      { side: "east", len: d - 2 * t },
      { side: "west", len: d - 2 * t },
    ];
    for (const { side, len } of sides) {
      const hasDoor = f === 0 && doorSide === side;
      const count = req.windows ?? autoWindows(len);
      const openings = windowOpenings(len, count, wallH, hasDoor ? 0 : undefined);
      if (hasDoor) openings.push({ c: 0, w: DOOR_W, y0: 0, y1: Math.min(DOOR_H, wallH - 1), kind: "door" });
      const place = (cx: number, cy: number, sx: number, sy: number, depth = t) => {
        const yy = wallBottom + cy;
        if (side === "north") return { size: [sx, sy, depth] as Vec, position: [cx, yy, -d / 2 + t / 2] as Vec };
        if (side === "south") return { size: [sx, sy, depth] as Vec, position: [-cx, yy, d / 2 - t / 2] as Vec };
        if (side === "east") return { size: [depth, sy, sx] as Vec, position: [w / 2 - t / 2, yy, cx] as Vec };
        return { size: [depth, sy, sx] as Vec, position: [-w / 2 + t / 2, yy, -cx] as Vec };
      };
      out.push(...wallPieces(`Muro${side[0].toUpperCase()}${f + 1}_`, len, wallH, openings, place, pal.wall, pal.glass, pal.door, pal.trim, t));
    }
    if (f < floors - 1) out.push(part(`Friso${f + 1}`, [w + 0.8, 0.8, d + 0.8], [0, y + floorHeight - 0.4, 0], pal.trim));
  }
  const topY = 1 + floors * floorHeight;
  out.push(...roofNodes(w, d, topY, req.roof ?? "gable", pal));
  if (doorSide !== "none") {
    const step = { north: [0, 0.4, -d / 2 - 1.2], south: [0, 0.4, d / 2 + 1.2], east: [w / 2 + 1.2, 0.4, 0], west: [-w / 2 - 1.2, 0.4, 0] }[doorSide] as Vec;
    out.push(part("Degrau", doorSide === "north" || doorSide === "south" ? [DOOR_W + 2, 0.8, 2.4] : [2.4, 0.8, DOOR_W + 2], step, pal.trim));
  }
  return out;
}

// ---------------------------------------------------------------- torre

function towerNodes(req: StructureRequest, pal: Palette): BuildNode[] {
  const [dia = 12, height = 36] = req.size ?? [];
  if (req.round === false) {
    const floorHeight = FLOOR_H;
    const floors = Math.max(1, Math.round((height - 1) / floorHeight));
    return buildingNodes({ ...req, size: [dia, dia, floorHeight], floors, roof: req.roof ?? "battlement", windows: req.windows ?? 1 }, pal);
  }
  const out: BuildNode[] = [];
  const cyl = (name: string, diameter: number, h: number, y: number, surface: Surface) =>
    part(name, [h, diameter, diameter], [0, y + h / 2, 0], surface, { Shape: "Cylinder", Orientation: [0, 0, 90] });
  out.push(cyl("Fundacao", dia + 1.5, 1.5, 0, pal.trim));
  out.push(cyl("Corpo", dia, height, 1.5, pal.wall));
  const top = 1.5 + height;
  const roof = req.roof ?? "pyramid";
  if (roof === "battlement" || roof === "flat") {
    out.push(cyl("Coroa", dia + 1.6, 1.2, top - 0.2, pal.trim));
    const n = Math.max(6, Math.round((Math.PI * dia) / 4));
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const rr = dia / 2 + 0.2;
      out.push(part(`Ameia${i + 1}`, [1.6, 2, 2.2], [Math.cos(a) * rr, top + 1.8, Math.sin(a) * rr], pal.trim, { Orientation: [0, radialYaw(a), 0] }));
    }
  } else if (roof === "dome") {
    out.push(part("Cupula", [dia + 1, dia + 1, dia + 1], [0, top, 0], pal.roof, { Shape: "Ball" }));
  } else if (roof !== "none") {
    const h = dia * 0.9;
    const layers = Math.max(3, Math.round(h / 1.5));
    for (let k = 0; k < layers; k++) {
      const f = 1 - k / layers;
      out.push(cyl(`Cone${k + 1}`, (dia + 2) * f + 0.2, h / layers, top + k * (h / layers), pal.roof));
    }
  }
  // Janelas e porta coladas na parede curva (sem cortar a parede).
  const windowsPerRing = req.windows ?? 2;
  const rings = Math.max(1, Math.floor(height / 12));
  for (let ring = 0; ring < rings; ring++) {
    const y = 1.5 + 6 + ring * 12;
    for (let i = 0; i < windowsPerRing; i++) {
      const a = ((i + 0.5) / windowsPerRing) * Math.PI * 2 + ring * 0.7;
      out.push(
        part(`Janela${ring + 1}_${i + 1}`, [1.4, 3.6, 0.5], [Math.cos(a) * (dia / 2 + 0.1), y, Math.sin(a) * (dia / 2 + 0.1)], pal.glass, {
          Orientation: [0, radialYaw(a), 0],
          CanCollide: false,
        }),
      );
    }
  }
  const doorA = { north: -Math.PI / 2, south: Math.PI / 2, east: 0, west: Math.PI, none: -1 }[req.door ?? "south"];
  if (doorA !== -1) {
    out.push(part("Porta", [4, 7, 0.6], [Math.cos(doorA) * (dia / 2 + 0.1), 5, Math.sin(doorA) * (dia / 2 + 0.1)], pal.door, { Orientation: [0, radialYaw(doorA), 0] }));
  }
  return out;
}

// ---------------------------------------------------------------- muralha, arco, escada

function wallNodes(req: StructureRequest, pal: Palette): BuildNode[] {
  const [len = 40, h = 14, t = 3] = req.size ?? [];
  const out: BuildNode[] = [part("Muralha", [len, h, t], [0, h / 2, 0], pal.wall)];
  // "Rodape" e não "Base": o modelo já tem a peça invisível "Base" (PrimaryPart); irmãos com o mesmo nome tornam o caminho ambíguo.
  out.push(part("Rodape", [len + 1, 1.2, t + 1], [0, 0.6, 0], pal.trim));
  if ((req.roof ?? "battlement") === "battlement") {
    out.push(part("Passarela", [len, 0.6, t + 0.6], [0, h + 0.3, 0], pal.trim));
    let k = 0;
    for (let x = -len / 2 + 1; x <= len / 2 - 1; x += 4) out.push(part(`Ameia${(k += 1)}`, [2, 2, t * 0.5], [x, h + 1.6, -t / 4 - 0.3], pal.trim));
  }
  return out;
}

export function archSegments(width: number, height: number, thickness: number) {
  const pillar = Math.max(1.5, width * 0.2);
  const opening = width - 2 * pillar;
  const radius = opening / 2;
  const straight = Math.max(1, height - radius - pillar);
  const n = Math.max(7, Math.round(radius * 1.6) | 1);
  const segments: { x: number; y: number; angleDeg: number; arc: number }[] = [];
  const rMid = radius + pillar / 2;
  for (let i = 0; i < n; i++) {
    const a = ((i + 0.5) / n) * Math.PI;
    segments.push({ x: Math.cos(a) * rMid, y: straight + Math.sin(a) * rMid, angleDeg: (a * 180) / Math.PI, arc: ((Math.PI * rMid) / n) * 1.06 });
  }
  return { pillar, opening, radius, straight, segments, thickness };
}

function archNodes(req: StructureRequest, pal: Palette): BuildNode[] {
  const [w = 14, h = 16, t = 3] = req.size ?? [];
  const a = archSegments(w, h, t);
  const out: BuildNode[] = [
    part("PilarO", [a.pillar, a.straight, t], [-(a.opening / 2 + a.pillar / 2), a.straight / 2, 0], pal.wall),
    part("PilarL", [a.pillar, a.straight, t], [a.opening / 2 + a.pillar / 2, a.straight / 2, 0], pal.wall),
  ];
  a.segments.forEach((s, i) => {
    out.push(part(`Aduela${i + 1}`, [a.pillar, s.arc, t], [s.x, s.y, 0], i === Math.floor(a.segments.length / 2) ? pal.trim : pal.wall, { Orientation: [0, 0, s.angleDeg] }));
  });
  return out;
}

function stairNodes(req: StructureRequest, pal: Palette): BuildNode[] {
  const [w = 8, rise = 8, run = 12] = req.size ?? [];
  const n = Math.max(2, Math.round(rise / 0.8));
  const stepH = rise / n;
  const stepD = run / n;
  const out: BuildNode[] = [];
  for (let k = 0; k < n; k++) {
    out.push(part(`Degrau${k + 1}`, [w, stepH * (k + 1), stepD], [0, (stepH * (k + 1)) / 2, run / 2 - stepD * (k + 0.5)], k % 2 ? pal.floor : pal.trim));
  }
  return out;
}

// ---------------------------------------------------------------- entrada

export function structureNodes(req: StructureRequest): { nodes: BuildNode[]; modelName: string; groundSnap: boolean } {
  const pal = paletteFor(req.style, req);
  const builders: Record<StructureKind, (r: StructureRequest, p: Palette) => BuildNode[]> = {
    building: buildingNodes,
    tower: towerNodes,
    wall: wallNodes,
    arch: archNodes,
    stairs: stairNodes,
  };
  const build = builders[req.kind];
  if (!build) throw new Error(`tipo "${req.kind}" não existe. Disponíveis: ${STRUCTURE_KINDS.join(", ")}`);
  if (req.windows !== undefined && (req.windows < 0 || req.windows > 12)) throw new Error("windows: 0 a 12 por lado");
  for (const s of req.size ?? []) if (!(s > 0 && s <= 400)) throw new Error("size: números entre 0 e 400 (studs)");
  const children = build(req, pal);
  const names: Record<StructureKind, string> = { building: "Predio", tower: "Torre", wall: "Muralha", arch: "Arco", stairs: "Escada" };
  const modelName = req.name ?? names[req.kind];
  const [x, y, z] = req.position;
  return {
    modelName,
    groundSnap: y === 0,
    nodes: [
      {
        className: "Model",
        name: modelName,
        properties: { PrimaryPart: "./Base", $pivot: [r2(x), r2(y), r2(z), 0, req.rotation ?? 0, 0] },
        children: [baseNode(), ...children],
      },
    ],
  };
}

export const STRUCTURE_HELP = `studio_structure — estruturas paramétricas (norte = -Z, sul = +Z, leste = +X); sem kind lista tipos e estilos
kind e size (studs):
- building: size [largura X, profundidade Z, altura de cada andar=11]; floors (1–12); roof flat|gable|pyramid|dome|battlement|none;
  windows = janelas por lado e andar (padrão automático); door north|south|east|west|none (andar de baixo; padrão south).
  As paredes são montadas ao redor das janelas e da porta (dá para entrar). Janela 3,2x4,6; porta 5x7,5; piso entre andares.
- tower: size [diâmetro, altura] (redonda); roof battlement|pyramid (padrão)|dome|flat|none; door. Torre quadrada: use building com size pequeno.
- wall: size [comprimento, altura=14, espessura=3]; roof battlement (padrão, com passarela e ameias) ou none.
- arch: size [largura, altura, espessura=3] — pilares e arco de blocos; dá para passar por baixo.
- stairs: size [largura, altura total, comprimento]; sobe de sul para norte (use rotation para virar).
style: ${Object.entries(PALETTES).map(([n, p]) => `${n} (${p.description})`).join("; ")}.
color ("#RRGGBB") troca a cor da parede do estilo. position [x,y,z] = centro do pé; y = 0 assenta no chão
(sobre o terreno), outro y vale exatamente. rotation em graus (Y). name dá o nome do modelo (use nomes diferentes para vários; parent padrão Workspace).
Para repetir (vila, muralha em volta) chame de novo com outra position/rotation. Detalhes finos (chaminé, varanda, placas):
studio_build/studio_batch no modelo criado.`;
