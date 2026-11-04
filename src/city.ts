import type { BuildNode } from "./kits.js";
import { PALETTES } from "./presets/palettes.js";
import { prefabNodes, seededRandom } from "./prefabs.js";
import { part, strip, type Vec } from "./roads.js";
import { structureNodes, type Roof, type Side } from "./structures.js";
import { fountainNodes } from "./water.js";

/**
 * Planejador de cidade (studio_city): grade de quarteirões com ruas, calçadas, lotes, praça central, prédios,
 * árvores, postes, faixas de pedestre e spawn. Tudo em coordenadas absolutas, alinhado aos eixos e sem sobreposição:
 * as ruas horizontais só existem ENTRE as verticais (os cruzamentos pertencem às verticais), as calçadas ficam dentro do
 * quarteirão e cada prédio cabe no seu lote.
 */

export interface Rect {
  /** Centro e tamanho no plano X/Z. */
  x: number;
  z: number;
  w: number;
  d: number;
}

export interface CityRequest {
  position: Vec;
  size?: [number, number];
  blocks?: [number, number];
  roadWidth?: number;
  style?: string;
  seed?: number;
  density?: "baixa" | "media" | "alta";
  plaza?: boolean;
  trees?: boolean;
  lamps?: boolean;
  crosswalks?: boolean;
  cars?: number;
  base?: boolean;
  maxFloors?: number;
  name?: string;
}

export interface Lot {
  rect: Rect;
  block: [number, number];
  kind: "predio" | "casa" | "vazio";
  floors: number;
  door: Exclude<Side, "none">;
}

export interface CityPlan {
  center: Vec;
  size: [number, number];
  blocks: [number, number];
  blockSize: [number, number];
  roadWidth: number;
  sidewalk: number;
  plaza?: [number, number];
  /** Pistas (asfalto): verticais inteiras e horizontais só entre as verticais. */
  roads: Rect[];
  blockRects: Rect[];
  lots: Lot[];
}

export const SIDEWALK = 5;
export const MIN_BLOCK = 44;
const MAX_PARTS = 12_000;
const DENSITY = { baixa: 0.6, media: 0.85, alta: 1 } as const;

const r2 = (n: number) => Math.round(n * 100) / 100;

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

export function shade(hex: string, factor: number): string {
  const n = parseInt(hex.slice(1), 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => clamp(Math.round(v * factor), 0, 255));
  return `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

export function planCity(req: CityRequest): CityPlan {
  const [W, D] = req.size ?? [240, 240];
  const R = req.roadWidth ?? 22;
  if (!(W >= 80 && W <= 1200 && D >= 80 && D <= 1200)) throw new Error("size: de 80 a 1200 studs em cada lado");
  if (!(R >= 12 && R <= 60)) throw new Error("roadWidth: entre 12 e 60 studs");
  const cols = req.blocks?.[0] ?? Math.max(1, Math.round((W - R) / (60 + R)));
  const rows = req.blocks?.[1] ?? Math.max(1, Math.round((D - R) / (60 + R)));
  if (!(cols >= 1 && cols <= 12 && rows >= 1 && rows <= 12 && Number.isInteger(cols) && Number.isInteger(rows))) throw new Error("blocks: inteiros de 1 a 12");
  const bw = (W - (cols + 1) * R) / cols;
  const bd = (D - (rows + 1) * R) / rows;
  if (bw < MIN_BLOCK || bd < MIN_BLOCK) {
    throw new Error(`os quarteirões ficariam com ${r2(bw)}x${r2(bd)} studs (mínimo ${MIN_BLOCK}): aumente size, reduza blocks ou roadWidth`);
  }
  const [cx, , cz] = req.position;
  const x0 = cx - W / 2;
  const z0 = cz - D / 2;
  const rng = seededRandom(req.seed ?? 1);
  const maxFloors = clamp(Math.round(req.maxFloors ?? 6), 1, 20);
  const occupancy = DENSITY[req.density ?? "media"];

  const roads: Rect[] = [];
  for (let i = 0; i <= cols; i++) roads.push({ x: x0 + i * (bw + R) + R / 2, z: cz, w: R, d: D });
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i < cols; i++) roads.push({ x: x0 + R + i * (bw + R) + bw / 2, z: z0 + j * (bd + R) + R / 2, w: bw, d: R });
  }

  const plazaBlock: [number, number] | undefined = req.plaza !== false && cols * rows > 1 ? [Math.floor(cols / 2), Math.floor(rows / 2)] : undefined;
  const blockRects: Rect[] = [];
  const lots: Lot[] = [];
  const maxDist = Math.hypot(W / 2, D / 2);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const bx = x0 + R + c * (bw + R) + bw / 2;
      const bz = z0 + R + r * (bd + R) + bd / 2;
      blockRects.push({ x: bx, z: bz, w: bw, d: bd });
      if (plazaBlock && plazaBlock[0] === c && plazaBlock[1] === r) continue;
      const innerW = bw - 2 * SIDEWALK;
      const innerD = bd - 2 * SIDEWALK;
      const nx = Math.max(1, Math.round(innerW / 24));
      const nz = Math.max(1, Math.round(innerD / 24));
      const cw = innerW / nx;
      const cd = innerD / nz;
      for (let i = 0; i < nx; i++) {
        for (let j = 0; j < nz; j++) {
          const lx = bx - innerW / 2 + cw * (i + 0.5);
          const lz = bz - innerD / 2 + cd * (j + 0.5);
          const w = Math.min(36, cw - 5);
          const d = Math.min(36, cd - 5);
          const dist = Math.hypot(lx - cx, lz - cz);
          const t = clamp(1 - dist / (maxDist * 0.85), 0, 1);
          const floors = clamp(Math.round(1 + (maxFloors - 1) * t ** 1.2 * 1.3 + rng() * 1.2 - 0.2), 1, maxFloors);
          // Porta virada para a borda mais próxima do quarteirão (a calçada).
          const toEdge = { west: lx - (bx - bw / 2), east: bx + bw / 2 - lx, north: lz - (bz - bd / 2), south: bz + bd / 2 - lz };
          const door = (Object.entries(toEdge).sort((a, b) => a[1] - b[1])[0][0]) as Lot["door"];
          const small = w < 10 || d < 10;
          const kind: Lot["kind"] = small || rng() > occupancy ? "vazio" : floors <= 2 ? "casa" : "predio";
          lots.push({ rect: { x: lx, z: lz, w, d }, block: [c, r], kind, floors, door });
        }
      }
    }
  }
  return { center: req.position, size: [W, D], blocks: [cols, rows], blockSize: [bw, bd], roadWidth: R, sidewalk: SIDEWALK, plaza: plazaBlock, roads, blockRects, lots };
}

export interface CityBatch {
  /** Caminho relativo dentro da pasta da cidade ("" = a própria pasta). */
  parent: string;
  nodes: BuildNode[];
}

export interface CityResult {
  plan: CityPlan;
  batches: CityBatch[];
  stats: { blocks: number; buildings: number; houses: number; emptyLots: number; trees: number; lamps: number; cars: number; parts: number };
  name: string;
}

export function countParts(nodes: BuildNode[]): number {
  let n = 0;
  for (const node of nodes) {
    if (/Part$|^Part$|^SpawnLocation$/.test(node.className)) n += 1;
    if (node.children) n += countParts(node.children);
  }
  return n;
}

function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function prefabModel(name: string, label: string, position: Vec, seed: number, rotation = 0, scale = 1): BuildNode {
  const { nodes } = prefabNodes({ name, position, count: 1, radius: 0, scale, seed, rotation });
  const node = nodes[0];
  node.name = label;
  return node;
}

function folder(name: string, children: BuildNode[] = []): BuildNode {
  return { className: "Folder", name, children };
}

export function cityNodes(req: CityRequest): CityResult {
  const plan = planCity(req);
  const y = req.position[1];
  const [cx, , cz] = req.position;
  const [W, D] = plan.size;
  const [bw, bd] = plan.blockSize;
  const R = plan.roadWidth;
  const SW = plan.sidewalk;
  const [cols, rows] = plan.blocks;
  const x0 = cx - W / 2;
  const z0 = cz - D / 2;
  const style = req.style ?? "moderno";
  const palette = PALETTES[style];
  if (!palette) throw new Error(`estilo "${style}" não existe. Disponíveis: ${Object.keys(PALETTES).join(", ")}`);
  const rng = seededRandom((req.seed ?? 1) * 7919 + 13);
  const name = req.name ?? "Cidade";
  const asphalt = { Material: "Asphalt", Color: "#3b3b3f" };
  const paint = (color: string) => ({ Material: "SmoothPlastic", Color: color, CanCollide: false });

  // ---------------------------------------------------------------- base e ruas
  const base: BuildNode[] = [];
  if (req.base !== false) {
    base.push(part("Laje", [W + 24, 1, D + 24], [cx, y - 0.5, cz], { Material: "Grass", Color: "#4a8f3c" }));
  }
  const roadNodes: BuildNode[] = [];
  const verticalX = (i: number) => x0 + i * (bw + R) + R / 2;
  const horizontalZ = (j: number) => z0 + j * (bd + R) + R / 2;
  for (let i = 0; i <= cols; i++) roadNodes.push(part(`RuaV${i + 1}`, [R, 0.4, D], [verticalX(i), y + 0.2, cz], asphalt));
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i < cols; i++) {
      roadNodes.push(part(`RuaH${j + 1}_${i + 1}`, [bw, 0.4, R], [x0 + R + i * (bw + R) + bw / 2, y + 0.2, horizontalZ(j)], asphalt));
    }
  }
  const lineY = y + 0.4;
  const crosswalks: BuildNode[] = [];
  for (let i = 0; i <= cols; i++) {
    for (let r = 0; r < rows; r++) {
      const zc = z0 + R + r * (bd + R) + bd / 2;
      const px = verticalX(i);
      roadNodes.push(part(`LinhaVA${i + 1}_${r + 1}`, [0.22, 0.05, bd], [px - 0.25, lineY + 0.025, zc], paint("#facc15")));
      roadNodes.push(part(`LinhaVB${i + 1}_${r + 1}`, [0.22, 0.05, bd], [px + 0.25, lineY + 0.025, zc], paint("#facc15")));
      roadNodes.push(part(`BordaVE${i + 1}_${r + 1}`, [0.2, 0.05, bd], [px - (R / 2 - 0.7), lineY + 0.025, zc], paint("#f8fafc")));
      roadNodes.push(part(`BordaVD${i + 1}_${r + 1}`, [0.2, 0.05, bd], [px + (R / 2 - 0.7), lineY + 0.025, zc], paint("#f8fafc")));
      if (req.crosswalks !== false) {
        const stripes = Math.floor((R - 4) / 3.2);
        for (const end of [-1, 1]) {
          for (let k = 0; k < stripes; k++) {
            crosswalks.push(part(`FaixaV${i + 1}_${r + 1}_${end < 0 ? "a" : "b"}${k + 1}`, [0.9, 0.05, 3], [px - ((stripes - 1) * 1.6) + k * 3.2, lineY + 0.025, zc + end * (bd / 2 - 2.5)], paint("#f8fafc")));
          }
        }
      }
    }
  }
  for (let j = 0; j <= rows; j++) {
    for (let c = 0; c < cols; c++) {
      const xc = x0 + R + c * (bw + R) + bw / 2;
      const pz = horizontalZ(j);
      roadNodes.push(part(`LinhaHA${j + 1}_${c + 1}`, [bw, 0.05, 0.22], [xc, lineY + 0.025, pz - 0.25], paint("#facc15")));
      roadNodes.push(part(`LinhaHB${j + 1}_${c + 1}`, [bw, 0.05, 0.22], [xc, lineY + 0.025, pz + 0.25], paint("#facc15")));
      roadNodes.push(part(`BordaHN${j + 1}_${c + 1}`, [bw, 0.05, 0.2], [xc, lineY + 0.025, pz - (R / 2 - 0.7)], paint("#f8fafc")));
      roadNodes.push(part(`BordaHS${j + 1}_${c + 1}`, [bw, 0.05, 0.2], [xc, lineY + 0.025, pz + (R / 2 - 0.7)], paint("#f8fafc")));
      if (req.crosswalks !== false) {
        const stripes = Math.floor((R - 4) / 3.2);
        for (const end of [-1, 1]) {
          for (let k = 0; k < stripes; k++) {
            crosswalks.push(part(`FaixaH${j + 1}_${c + 1}_${end < 0 ? "a" : "b"}${k + 1}`, [3, 0.05, 0.9], [xc + end * (bw / 2 - 2.5), lineY + 0.025, pz - ((stripes - 1) * 1.6) + k * 3.2], paint("#f8fafc")));
          }
        }
      }
    }
  }

  // ---------------------------------------------------------------- calçadas e piso dos quarteirões
  const sidewalks: BuildNode[] = [];
  const concrete = { Material: "Concrete", Color: "#b8b8b8" };
  const curb = { Material: "Concrete", Color: "#d4d4d8" };
  plan.blockRects.forEach((b, n) => {
    const t = `${n + 1}`;
    const isPlaza = !!plan.plaza && plan.blockRects.indexOf(b) === plan.plaza[1] * cols + plan.plaza[0];
    sidewalks.push(part(`CalcadaN${t}`, [bw, 0.6, SW], [b.x, y + 0.3, b.z - bd / 2 + SW / 2], concrete));
    sidewalks.push(part(`CalcadaS${t}`, [bw, 0.6, SW], [b.x, y + 0.3, b.z + bd / 2 - SW / 2], concrete));
    sidewalks.push(part(`CalcadaO${t}`, [SW, 0.6, bd - 2 * SW], [b.x - bw / 2 + SW / 2, y + 0.3, b.z], concrete));
    sidewalks.push(part(`CalcadaL${t}`, [SW, 0.6, bd - 2 * SW], [b.x + bw / 2 - SW / 2, y + 0.3, b.z], concrete));
    sidewalks.push(part(`MeioFioN${t}`, [bw, 0.7, 0.5], [b.x, y + 0.35, b.z - bd / 2 + 0.25], curb));
    sidewalks.push(part(`MeioFioS${t}`, [bw, 0.7, 0.5], [b.x, y + 0.35, b.z + bd / 2 - 0.25], curb));
    sidewalks.push(part(`MeioFioO${t}`, [0.5, 0.7, bd - 2 * SW], [b.x - bw / 2 + 0.25, y + 0.35, b.z], curb));
    sidewalks.push(part(`MeioFioL${t}`, [0.5, 0.7, bd - 2 * SW], [b.x + bw / 2 - 0.25, y + 0.35, b.z], curb));
    sidewalks.push(
      part(`Piso${t}`, [bw - 2 * SW, 0.3, bd - 2 * SW], [b.x, y + 0.15, b.z], isPlaza ? { Material: "Grass", Color: "#5a9e45" } : { Material: "Concrete", Color: "#9ca3af" }),
    );
  });

  // ---------------------------------------------------------------- praça
  const plaza: BuildNode[] = [];
  const natureBatches: BuildNode[] = [];
  let trees = 0;
  let spawn: BuildNode | undefined;
  const treeAt = (x: number, z: number, scale = 0.9): BuildNode => {
    trees += 1;
    return prefabModel(rng() < 0.3 ? "pinheiro" : "arvore", `Arvore${trees}`, [x, y + 0.6, z], Math.floor(rng() * 1e6), Math.round(rng() * 360), scale);
  };
  if (plan.plaza) {
    const b = plan.blockRects[plan.plaza[1] * cols + plan.plaza[0]];
    const innerW = bw - 2 * SW;
    const innerD = bd - 2 * SW;
    const ring = Math.min(innerW, innerD) * 0.8;
    plaza.push(part("AneloPasseio", [0.2, ring, ring], [b.x, y + 0.4, b.z], { Shape: "Cylinder", Orientation: [0, 0, 90], Material: "Concrete", Color: "#d6d3d1" }));
    plaza.push(part("Gramado", [0.2, ring - 7, ring - 7], [b.x, y + 0.45, b.z], { Shape: "Cylinder", Orientation: [0, 0, 90], Material: "Grass", Color: "#5a9e45" }));
    plaza.push(part("CaminhoNS", [4, 0.2, innerD], [b.x, y + 0.41, b.z], { Material: "Concrete", Color: "#d6d3d1" }));
    plaza.push(part("CaminhoLO", [innerW, 0.2, 4], [b.x, y + 0.41, b.z], { Material: "Concrete", Color: "#d6d3d1" }));
    plaza.push(...fountainNodes({ position: [b.x, y + 0.6, b.z], radius: clamp(ring * 0.16, 4, 12) }));
    const benchR = ring / 2 + 2.2;
    ([
      ["N", 0, -benchR, 0],
      ["S", 0, benchR, 180],
      ["L", benchR, 0, 270],
      ["O", -benchR, 0, 90],
    ] as [string, number, number, number][]).forEach(([tag, dx, dz, rot]) => {
      plaza.push(prefabModel("banco", `Banco${tag}`, [b.x + dx, y + 0.6, b.z + dz], 11, rot));
    });
    // Árvores no parque (fora do passeio e dos caminhos).
    const parkTrees: BuildNode[] = [];
    const spots: [number, number][] = [];
    for (let attempt = 0; attempt < 400 && spots.length < Math.round(10 * DENSITY[req.density ?? "media"] + 4); attempt++) {
      const px = b.x + (rng() - 0.5) * (innerW - 8);
      const pz = b.z + (rng() - 0.5) * (innerD - 8);
      const dist = Math.hypot(px - b.x, pz - b.z);
      if (dist < ring / 2 + 4) continue; // dentro do anel de passeio
      if (Math.abs(px - b.x) < 5 || Math.abs(pz - b.z) < 5) continue; // caminhos
      if (spots.some(([sx, sz]) => Math.hypot(sx - px, sz - pz) < 9)) continue;
      spots.push([px, pz]);
      parkTrees.push(treeAt(px, pz, 1));
    }
    if (req.trees !== false) natureBatches.push(...parkTrees);
    else trees -= parkTrees.length;
    spawn = {
      className: "SpawnLocation",
      name: "Spawn",
      properties: { Anchored: true, Size: [6, 0.6, 6], Position: [r2(b.x), r2(y + 0.9), r2(b.z + ring / 2 - 1.8)], Neutral: true, Duration: 0, Transparency: 0.5, Material: "Neon", Color: "#38bdf8", CanCollide: true },
    };
  } else {
    spawn = {
      className: "SpawnLocation",
      name: "Spawn",
      properties: { Anchored: true, Size: [6, 0.6, 6], Position: [r2(cx), r2(y + 0.7), r2(horizontalZ(0))], Neutral: true, Duration: 0, Transparency: 0.5, Material: "Neon", Color: "#38bdf8" },
    };
  }

  // ---------------------------------------------------------------- prédios
  const buildings: BuildNode[] = [];
  let houses = 0;
  let towers = 0;
  let empty = 0;
  plan.lots.forEach((lot, n) => {
    if (lot.kind === "vazio") {
      empty += 1;
      buildings.push(part(`Jardim${n + 1}`, [lot.rect.w, 0.2, lot.rect.d], [lot.rect.x, y + 0.4, lot.rect.z], { Material: "Grass", Color: "#5a9e45" }));
      return;
    }
    const roof: Roof = lot.kind === "casa" ? "gable" : "flat";
    const model = structureNodes({
      kind: "building",
      style,
      position: [lot.rect.x, y + 0.3, lot.rect.z],
      size: [r2(lot.rect.w), r2(lot.rect.d), lot.kind === "casa" ? 10 : 11],
      floors: lot.floors,
      roof,
      door: lot.door,
      color: shade(palette.wall.color, 0.88 + rng() * 0.26),
      name: lot.kind === "casa" ? `Casa${n + 1}` : `Predio${n + 1}`,
    });
    buildings.push(...model.nodes);
    if (lot.kind === "casa") houses += 1;
    else towers += 1;
  });

  // ---------------------------------------------------------------- calçadas: árvores e postes
  const lampNodes: BuildNode[] = [];
  let lamps = 0;
  const density = DENSITY[req.density ?? "media"];
  const sideSpots: { x: number; z: number; tree: boolean }[] = [];
  plan.blockRects.forEach((b) => {
    if (plan.plaza && b === plan.blockRects[plan.plaza[1] * cols + plan.plaza[0]]) {
      // A praça também ganha postes nas bordas, sem árvores extras na calçada.
    }
    const sides: [number, number, number, number, boolean][] = [
      [b.x, b.z - bd / 2 + SW / 2, 1, 0, true],
      [b.x, b.z + bd / 2 - SW / 2, 1, 0, true],
      [b.x - bw / 2 + SW / 2, b.z, 0, 1, false],
      [b.x + bw / 2 - SW / 2, b.z, 0, 1, false],
    ];
    for (const [sx, sz, ax, az, full] of sides) {
      const length = full ? bw : bd - 2 * SW;
      const margin = 7;
      const spacing = 15 / Math.max(0.3, density);
      const n = Math.max(1, Math.floor((length - 2 * margin) / spacing));
      for (let k = 0; k < n; k++) {
        const t = n === 1 ? 0 : -((n - 1) * spacing) / 2 + k * spacing;
        sideSpots.push({ x: sx + ax * t, z: sz + az * t, tree: k % 2 === 0 });
      }
    }
  });
  const treeNodes: BuildNode[] = [];
  for (const spot of sideSpots) {
    if (spot.tree && req.trees !== false) treeNodes.push(treeAt(spot.x, spot.z, 0.75));
    else if (!spot.tree && req.lamps !== false) {
      lamps += 1;
      lampNodes.push(prefabModel("poste", `Poste${lamps}`, [spot.x, y + 0.6, spot.z], 5, 0, 1));
    }
  }
  natureBatches.push(...treeNodes);

  // ---------------------------------------------------------------- carros
  const carNodes: BuildNode[] = [];
  const carCount = clamp(Math.round(req.cars ?? 0), 0, 80);
  for (let k = 0; k < carCount; k++) {
    const vertical = rng() < 0.5;
    if (vertical) {
      const i = Math.floor(rng() * (cols + 1));
      const r = Math.floor(rng() * rows);
      const zc = z0 + R + r * (bd + R) + bd / 2 + (rng() - 0.5) * (bd - 24);
      const left = rng() < 0.5;
      carNodes.push(prefabModel("carro", `Carro${k + 1}`, [verticalX(i) + (left ? -R / 4 : R / 4), y + 0.4, zc], 100 + k, left ? 0 : 180));
    } else {
      const j = Math.floor(rng() * (rows + 1));
      const c = Math.floor(rng() * cols);
      const xc = x0 + R + c * (bw + R) + bw / 2 + (rng() - 0.5) * (bw - 24);
      const up = rng() < 0.5;
      carNodes.push(prefabModel("carro", `Carro${k + 1}`, [xc, y + 0.4, horizontalZ(j) + (up ? -R / 4 : R / 4)], 100 + k, up ? 90 : 270));
    }
  }

  // ---------------------------------------------------------------- lotes de envio (batches)
  const batches: CityBatch[] = [
    {
      parent: "",
      nodes: [folder("Ruas"), folder("Calcadas"), folder("Praca"), folder("Predios"), folder("Natureza"), folder("Postes"), ...(carNodes.length ? [folder("Carros")] : [])],
    },
  ];
  if (base.length) batches.push({ parent: "", nodes: base });
  batches.push(...chunk(roadNodes, 400).map((nodes) => ({ parent: "Ruas", nodes })));
  batches.push(...chunk(crosswalks, 400).map((nodes) => ({ parent: "Ruas", nodes })));
  batches.push(...chunk(sidewalks, 400).map((nodes) => ({ parent: "Calcadas", nodes })));
  if (plaza.length) batches.push({ parent: "Praca", nodes: [...plaza, ...(spawn ? [spawn] : [])] });
  else if (spawn) batches.push({ parent: "Praca", nodes: [spawn] });
  batches.push(...chunk(buildings, 5).map((nodes) => ({ parent: "Predios", nodes })));
  batches.push(...chunk(natureBatches, 30).map((nodes) => ({ parent: "Natureza", nodes })));
  batches.push(...chunk(lampNodes, 40).map((nodes) => ({ parent: "Postes", nodes })));
  if (carNodes.length) batches.push(...chunk(carNodes, 30).map((nodes) => ({ parent: "Carros", nodes })));

  const parts = batches.reduce((sum, b) => sum + countParts(b.nodes), 0);
  if (parts > MAX_PARTS) throw new Error(`a cidade geraria ${parts} peças (máximo ${MAX_PARTS}): reduza size/blocks, use density "baixa" ou maxFloors menor`);
  return { plan, batches, name, stats: { blocks: cols * rows, buildings: towers, houses, emptyLots: empty, trees, lamps, cars: carNodes.length, parts } };
}

export function describePlan(result: CityResult): string {
  const { plan, stats } = result;
  const [cols, rows] = plan.blocks;
  const lines = [`Cidade ${plan.size[0]}x${plan.size[1]} studs: ${cols}x${rows} quarteirões de ${r2(plan.blockSize[0])}x${r2(plan.blockSize[1])}, ruas de ${plan.roadWidth}, calçadas de ${plan.sidewalk}.`];
  lines.push("Mapa (norte em cima; P = praça, nº = andares dos prédios, c = casa, . = lote vazio):");
  for (let r = 0; r < rows; r++) {
    const cells: string[] = [];
    for (let c = 0; c < cols; c++) {
      if (plan.plaza && plan.plaza[0] === c && plan.plaza[1] === r) {
        cells.push("[P]");
        continue;
      }
      const lots = plan.lots.filter((l) => l.block[0] === c && l.block[1] === r);
      cells.push(`[${lots.map((l) => (l.kind === "vazio" ? "." : l.kind === "casa" ? "c" : String(l.floors))).join(" ")}]`);
    }
    lines.push(`  ${cells.join(" ")}`);
  }
  lines.push(`Total: ${stats.buildings} prédios, ${stats.houses} casas, ${stats.emptyLots} lotes vazios, ${stats.trees} árvores, ${stats.lamps} postes${stats.cars ? `, ${stats.cars} carros` : ""}; ${stats.parts} peças.`);
  return lines.join("\n");
}

export const CITY_HELP = `studio_city — cidade planejada (ruas, calçadas, quarteirões, praça, prédios, árvores, postes, faixas de pedestre e spawn)
position [x, y, z] = centro da cidade (y = altura do chão; a laje de base fica logo abaixo), size [largura X, profundidade Z] (padrão 240x240),
blocks [colunas, linhas] (padrão automático ≈ quarteirões de 60), roadWidth (22), style (paleta: moderno, medieval, cartoon, scifi, rustico, deserto),
seed (mesma semente = mesma cidade), density baixa|media|alta (ocupação dos lotes e quantidade de árvores), plaza (praça central com fonte,
caminhos, bancos e árvores; padrão sim), trees/lamps/crosswalks (padrão sim), cars (0–80 carros parados nas pistas), base (laje; padrão sim), maxFloors (6).
Planejamento: grade de blocos com ruas de mão dupla (faixa amarela dupla) → cada quarteirão tem calçada de 5 studs com meio-fio → lotes de ~24 studs →
prédios mais altos perto do centro e casas na periferia, com a porta virada para a calçada → praça central → árvores e postes alternados nas calçadas.
Pastas: Ruas, Calcadas, Praca, Predios, Natureza, Postes, Carros. O resultado vem com um mapa em texto da divisão (andares por lote) e a contagem de peças.
Depois: studio_lighting (entardecer/noite), studio_effect (fonte já tem jatos; vaga-lumes, neblina), studio_interior (mobiliar prédios), studio_view top/iso para conferir,
studio_region (escalar, trocar o estilo, regenerar uma área). Cuidado com desempenho: ~2.400 (density baixa) a 4.000 (alta) peças para 240x240 (use density baixa em celular).`;
