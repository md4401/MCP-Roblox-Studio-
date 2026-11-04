import type { BuildNode } from "./kits.js";

/**
 * Ruas, calçadas, trilhas e ciclovias (studio_road): geradas por peças a partir de uma polilinha [[x, z], ...].
 * As coordenadas dos filhos são ABSOLUTAS (o modelo não é movido), então a rua nasce exatamente onde os pontos dizem.
 * Direção: o eixo Z da peça aponta ao longo do trecho (Orientation Y = atan2(dx, dz)).
 */

export type Vec = [number, number, number];
export type Point = [number, number];

export const ROAD_KINDS = ["rua", "calcada", "trilha", "ciclovia"] as const;
export type RoadKind = (typeof ROAD_KINDS)[number];

export const TRAIL_MATERIALS: Record<string, { material: string; color: string }> = {
  terra: { material: "Ground", color: "#7a5c3b" },
  pedra: { material: "Cobblestone", color: "#8a8a86" },
  madeira: { material: "WoodPlanks", color: "#8b6b43" },
  areia: { material: "Sand", color: "#d8c48a" },
  cascalho: { material: "Pebble", color: "#9b9488" },
  concreto: { material: "Concrete", color: "#b8b8b8" },
};

export interface RoadRequest {
  kind: RoadKind;
  points: Point[];
  /** Altura do chão onde a via fica. */
  y?: number;
  width?: number;
  /** rua: calçadas dos dois lados (padrão true). */
  sidewalks?: boolean;
  /** rua: faixas de pedestre nas pontas. */
  crosswalks?: boolean;
  /** Suaviza as curvas (spline). */
  smooth?: boolean;
  /** trilha: terra, pedra, madeira, areia, cascalho ou concreto. */
  material?: string;
  name?: string;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const MAX_PARTS = 1500;

export function part(name: string, size: Vec, position: Vec, props: Record<string, unknown> = {}, className = "Part"): BuildNode {
  return { className, name, properties: { Anchored: true, Size: size.map(r2), Position: position.map(r2), ...props } };
}

/** Faixa alinhada com um trecho: `lateral` desloca para o lado, `along` ao longo do trecho a partir do centro. */
export function strip(
  name: string,
  center: Point,
  yawDeg: number,
  y: number,
  width: number,
  thickness: number,
  length: number,
  lateral: number,
  props: Record<string, unknown>,
  along = 0,
): BuildNode {
  const yaw = (yawDeg * Math.PI) / 180;
  const nx = Math.cos(yaw);
  const nz = -Math.sin(yaw);
  const dx = Math.sin(yaw);
  const dz = Math.cos(yaw);
  const x = center[0] + nx * lateral + dx * along;
  const z = center[1] + nz * lateral + dz * along;
  return part(name, [width, thickness, length], [x, y + thickness / 2, z], { Orientation: [0, r2(yawDeg), 0], ...props });
}

export function yawOf(a: Point, b: Point): number {
  return (Math.atan2(b[0] - a[0], b[1] - a[1]) * 180) / Math.PI;
}

export function distance(a: Point, b: Point): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

/** Catmull-Rom: reamostra a polilinha em curva suave (passo ≈ 6 studs). */
export function smoothPoints(points: Point[], step = 6): Point[] {
  if (points.length < 3) return points;
  const out: Point[] = [];
  const at = (i: number): Point => points[Math.min(points.length - 1, Math.max(0, i))];
  for (let i = 0; i < points.length - 1; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const n = Math.max(1, Math.round(distance(p1, p2) / step));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      const t2 = t * t;
      const t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  out.push(points[points.length - 1]);
  return out;
}

export function polylineLength(points: Point[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += distance(points[i - 1], points[i]);
  return total;
}

interface Style {
  width: number;
  thickness: number;
  material: string;
  color: string;
}

function styleFor(req: RoadRequest): Style {
  if (req.kind === "rua") return { width: req.width ?? 20, thickness: 0.4, material: "Asphalt", color: "#3b3b3f" };
  if (req.kind === "calcada") return { width: req.width ?? 6, thickness: 0.6, material: "Concrete", color: "#b8b8b8" };
  if (req.kind === "ciclovia") return { width: req.width ?? 5, thickness: 0.4, material: "Asphalt", color: "#8b3a3a" };
  const trail = TRAIL_MATERIALS[req.material ?? "terra"];
  if (!trail) throw new Error(`material de trilha inválido (${Object.keys(TRAIL_MATERIALS).join(", ")})`);
  return { width: req.width ?? 6, thickness: 0.3, material: trail.material, color: trail.color };
}

export function roadNodes(req: RoadRequest): { nodes: BuildNode[]; parts: number; length: number } {
  if (req.points.length < 2) throw new Error("points: pelo menos 2 pontos [x, z]");
  if (req.points.length > 80) throw new Error("points: no máximo 80 pontos");
  for (const p of req.points) if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite)) throw new Error("points: cada ponto é [x, z]");
  const style = styleFor(req);
  if (!(style.width >= 1 && style.width <= 200)) throw new Error("width: entre 1 e 200 studs");
  const y = req.y ?? 0;
  const pts = req.smooth ? smoothPoints(req.points) : req.points;
  const children: BuildNode[] = [];
  const sidewalks = req.kind === "rua" && req.sidewalks !== false;
  const sw = 5;
  const W = style.width;
  const asphalt = { Material: style.material, Color: style.color };

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const L = distance(a, b);
    if (L < 0.2) continue;
    const yaw = yawOf(a, b);
    const mid: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    // Alonga nas pontas internas para os trechos se encontrarem nas curvas.
    const prevYaw = i > 0 ? yawOf(pts[i - 1], a) : yaw;
    const nextYaw = i < pts.length - 2 ? yawOf(b, pts[i + 2]) : yaw;
    const turn = (from: number, to: number) => Math.abs(((to - from + 540) % 360) - 180);
    const extA = i > 0 ? (W / 2) * Math.tan((Math.min(turn(prevYaw, yaw), 80) * Math.PI) / 360) : 0;
    const extB = i < pts.length - 2 ? (W / 2) * Math.tan((Math.min(turn(yaw, nextYaw), 80) * Math.PI) / 360) : 0;
    const len = L + extA + extB;
    const shift = (extB - extA) / 2;
    children.push(strip(`Via${i + 1}`, mid, yaw, y, W, style.thickness, len, 0, asphalt, shift));

    if (req.kind === "rua") {
      const lineY = y + style.thickness;
      const line = (name: string, lateral: number, color: string, width: number) => strip(name, mid, yaw, lineY, width, 0.05, L, lateral, { Material: "SmoothPlastic", Color: color, CanCollide: false });
      children.push(line(`LinhaCentroA${i + 1}`, -0.25, "#facc15", 0.22), line(`LinhaCentroB${i + 1}`, 0.25, "#facc15", 0.22));
      children.push(line(`BordaEsq${i + 1}`, -(W / 2 - 0.7), "#f8fafc", 0.2), line(`BordaDir${i + 1}`, W / 2 - 0.7, "#f8fafc", 0.2));
      if (sidewalks) {
        const trimA = i > 0 ? extA + 1 : 0;
        const trimB = i < pts.length - 2 ? extB + 1 : 0;
        const sLen = Math.max(0.5, L - trimA - trimB);
        const sShift = (trimA - trimB) / 2;
        for (const side of [-1, 1]) {
          const tag = side < 0 ? "Esq" : "Dir";
          children.push(strip(`Calcada${tag}${i + 1}`, mid, yaw, y, sw, 0.6, sLen, side * (W / 2 + sw / 2), { Material: "Concrete", Color: "#b8b8b8" }, sShift));
          children.push(strip(`MeioFio${tag}${i + 1}`, mid, yaw, y, 0.5, 0.6, sLen, side * (W / 2 + 0.25), { Material: "Concrete", Color: "#d4d4d8" }, sShift));
        }
      }
    } else if (req.kind === "ciclovia") {
      for (const side of [-1, 1]) children.push(strip(`Borda${side < 0 ? "Esq" : "Dir"}${i + 1}`, mid, yaw, y + style.thickness, 0.2, 0.05, L, side * (W / 2 - 0.4), { Material: "SmoothPlastic", Color: "#f8fafc", CanCollide: false }));
    } else if (req.kind === "calcada") {
      for (const side of [-1, 1]) children.push(strip(`MeioFio${side < 0 ? "Esq" : "Dir"}${i + 1}`, mid, yaw, y, 0.4, 0.7, L, side * (W / 2 - 0.2), { Material: "Concrete", Color: "#d4d4d8" }));
    }

    // Cantos: disco que fecha a quina por fora.
    if (i < pts.length - 2 && turn(yaw, nextYaw) > 10) {
      children.push(part(`Junta${i + 1}`, [style.thickness, W, W], [b[0], y + style.thickness / 2, b[1]], { Shape: "Cylinder", Orientation: [0, 0, 90], ...asphalt }));
    }
  }

  if (req.kind === "rua" && req.crosswalks) {
    const ends: [number, Point, Point][] = [
      [0, pts[0], pts[1]],
      [pts.length - 1, pts[pts.length - 1], pts[pts.length - 2]],
    ];
    for (const [idx, point, other] of ends) {
      const toward = yawOf(point, other); // para dentro da via
      const cx = point[0] + Math.sin((toward * Math.PI) / 180) * 4;
      const cz = point[1] + Math.cos((toward * Math.PI) / 180) * 4;
      const stripes = Math.max(3, Math.floor((W - 2) / 1.8));
      for (let k = 0; k < stripes; k++) {
        children.push(strip(`Faixa${idx}_${k + 1}`, [cx, cz], toward, y + style.thickness, 0.9, 0.05, 3.2, -((stripes - 1) * 0.9) + k * 1.8, { Material: "SmoothPlastic", Color: "#f8fafc", CanCollide: false }));
      }
    }
  }

  if (children.length > MAX_PARTS) throw new Error(`a via geraria ${children.length} peças (máximo ${MAX_PARTS}): use menos pontos ou divida em vias menores`);
  const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const cz = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const base = part("Base", [1, 0.2, 1], [cx, y + 0.1, cz], { Transparency: 1, CanCollide: false, CanTouch: false, CanQuery: false });
  const label: Record<RoadKind, string> = { rua: "Rua", calcada: "Calcada", trilha: "Trilha", ciclovia: "Ciclovia" };
  return {
    nodes: [{ className: "Model", name: req.name ?? label[req.kind], properties: { PrimaryPart: "./Base" }, children: [base, ...children] }],
    parts: children.length,
    length: Math.round(polylineLength(pts)),
  };
}

export const ROAD_HELP = `studio_road — ruas, calçadas, trilhas e ciclovias por polilinha (coordenadas absolutas; y = altura do chão)
kind: rua (asfalto, faixa central amarela dupla, bordas brancas, calçadas com meio-fio nos dois lados; width padrão 20) · calcada (concreto com
meio-fio; width 6) · trilha (material terra|pedra|madeira|areia|cascalho|concreto; width 6) · ciclovia (asfalto vermelho com bordas; width 5).
points [[x, z], ...] (2 a 80 pontos): a via passa por eles; smooth=true arredonda as curvas (spline); curvas têm junta para fechar a quina.
crosswalks=true (rua): faixas de pedestre perto das duas pontas. sidewalks=false tira as calçadas da rua.
Alinhe com o terreno: y = altura do chão (use studio_view map para ver as alturas) ou faça a cidade/praça sobre uma base plana.
Para uma cidade inteira use studio_city (ele já gera ruas, calçadas, cruzamentos, faixas e postes sem sobreposição).`;
