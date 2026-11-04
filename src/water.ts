import type { BuildNode } from "./kits.js";
import { part, smoothPoints, type Point, type Vec } from "./roads.js";

/**
 * Água (studio_water): fonte (bacia, pilar e jatos com partículas), piscina elevada com deck, e as chamadas de terreno
 * que escavam e enchem uma lagoa ou um rio. Rio e lagoa usam o terreno do Roblox (voxels de 4 studs); fonte e piscina são peças.
 */

export const WATER_KINDS = ["rio", "lagoa", "piscina", "fonte"] as const;
export type WaterKind = (typeof WATER_KINDS)[number];

const r2 = (n: number) => Math.round(n * 100) / 100;

function cylinder(name: string, diameter: number, height: number, position: Vec, props: Record<string, unknown> = {}): BuildNode {
  return part(name, [height, diameter, diameter], position, { Shape: "Cylinder", Orientation: [0, 0, 90], ...props });
}

export interface FountainRequest {
  position: Vec;
  radius?: number;
  name?: string;
}

/** Jato de água: partículas que sobem e caem. */
function spray(name: string, position: Vec, strength: number): BuildNode {
  return {
    className: "Attachment",
    name,
    properties: { Position: position.map(r2) },
    children: [
      {
        className: "ParticleEmitter",
        name: "Jato",
        properties: {
          Texture: "rbxasset://textures/particles/sparkles_main.dds",
          Color: [
            [0, "#e0f2fe"],
            [1, "#7dd3fc"],
          ],
          Size: [
            [0, 0.9],
            [1, 0.3],
          ],
          Transparency: [
            [0, 0.2],
            [1, 0.8],
          ],
          Lifetime: [0.9, 1.4],
          Speed: [strength * 0.85, strength],
          SpreadAngle: [14, 14],
          Acceleration: [0, -32, 0],
          Rate: 70,
          LightEmission: 0.4,
          LightInfluence: 0,
          EmissionDirection: "Top",
        },
      },
    ],
  };
}

export function fountainNodes(req: FountainRequest): BuildNode[] {
  const r = req.radius ?? 7;
  if (!(r >= 3 && r <= 40)) throw new Error("radius da fonte: entre 3 e 40 studs");
  const [x, y, z] = req.position;
  const stone = { Material: "Concrete", Color: "#d4d4d8" };
  const children: BuildNode[] = [
    part("Base", [1, 0.2, 1], [x, y + 0.1, z], { Transparency: 1, CanCollide: false, CanTouch: false, CanQuery: false }),
    cylinder("Bacia", r * 2, 1.4, [x, y + 0.7, z], stone),
    cylinder("Agua", r * 2 - 1.6, 0.3, [x, y + 1.2, z], { Material: "Glass", Color: "#38bdf8", Transparency: 0.4, CanCollide: false }),
    cylinder("Pilar", Math.max(1.2, r * 0.22), 3.6, [x, y + 1.8, z], stone),
    cylinder("Prato", Math.max(3, r * 0.6), 0.5, [x, y + 3.7, z], stone),
    spray("Jato", [x, y + 4.1, z], 15),
    { className: "PointLight", name: "Luz", properties: { Range: r * 3, Brightness: 1.2, Color: "#7dd3fc" } },
  ];
  // Pequenos jatos nas bordas da bacia.
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    children.push(spray(`JatoBorda${i + 1}`, [x + Math.cos(a) * (r - 1.2), y + 1.5, z + Math.sin(a) * (r - 1.2)], 7));
  }
  const lightIndex = children.findIndex((c) => c.className === "PointLight");
  const light = children.splice(lightIndex, 1)[0];
  const baseNode = children[0];
  baseNode.children = [light];
  return [{ className: "Model", name: req.name ?? "Fonte", properties: { PrimaryPart: "./Base" }, children }];
}

export interface PoolRequest {
  position: Vec;
  size?: [number, number];
  /** Altura da borda acima do chão. */
  height?: number;
  tile?: string;
  name?: string;
}

/** Piscina elevada: deck, bordas azulejadas, água translúcida, escada e luz azul. */
export function poolNodes(req: PoolRequest): BuildNode[] {
  const [w, d] = req.size ?? [16, 10];
  if (!(w >= 6 && w <= 120 && d >= 4 && d <= 120)) throw new Error("size da piscina: [largura 6–120, profundidade 4–120]");
  const h = req.height ?? 3;
  const [x, y, z] = req.position;
  const tile = req.tile ?? "#e0f2fe";
  const t = 0.8;
  const children: BuildNode[] = [
    part("Base", [1, 0.2, 1], [x, y + 0.1, z], { Transparency: 1, CanCollide: false, CanTouch: false, CanQuery: false }),
    part("Deck", [w + 10, 0.4, d + 10], [x, y + 0.2, z], { Material: "Concrete", Color: "#d6d3d1" }),
    part("Fundo", [w, 0.4, d], [x, y + 0.6, z], { Material: "Marble", Color: tile }),
    part("BordaN", [w + 2 * t, h, t], [x, y + 0.4 + h / 2, z - d / 2 - t / 2], { Material: "Marble", Color: tile }),
    part("BordaS", [w + 2 * t, h, t], [x, y + 0.4 + h / 2, z + d / 2 + t / 2], { Material: "Marble", Color: tile }),
    part("BordaL", [t, h, d], [x + w / 2 + t / 2, y + 0.4 + h / 2, z], { Material: "Marble", Color: tile }),
    part("BordaO", [t, h, d], [x - w / 2 - t / 2, y + 0.4 + h / 2, z], { Material: "Marble", Color: tile }),
    part("Agua", [w, h - 0.9, d], [x, y + 0.8 + (h - 0.9) / 2, z], { Material: "Glass", Color: "#38bdf8", Transparency: 0.45, CanCollide: false }),
  ];
  for (const [i, dz] of [-0.8, 0.8].entries()) {
    children.push(part(`Escada${i + 1}`, [0.3, h + 1.6, 0.3], [x - w / 2 - t - 0.3, y + 0.4 + (h + 1.6) / 2, z + dz * 1.5], { Material: "Metal", Color: "#e5e7eb" }));
  }
  const light = part("LuzAzul", [w * 0.6, 0.15, 0.3], [x, y + 0.6, z - d / 2 + 0.6], { Material: "Neon", Color: "#22d3ee", CanCollide: false });
  light.children = [{ className: "PointLight", name: "Luz", properties: { Range: Math.max(w, d), Brightness: 1.4, Color: "#22d3ee" } }];
  children.push(light);
  return [{ className: "Model", name: req.name ?? "Piscina", properties: { PrimaryPart: "./Base" }, children }];
}

export interface TerrainCall {
  action: string;
  material?: string;
  position?: number[];
  size?: number[];
}

/** Lagoa: escava um cilindro de terreno, forra de areia e enche de água. A superfície da água fica 1 stud abaixo de position[1]. */
export function lagoonCalls(position: Vec, radius: number, depth = 6): TerrainCall[] {
  if (!(radius >= 6 && radius <= 400)) throw new Error("radius da lagoa: entre 6 e 400 studs");
  if (!(depth >= 3 && depth <= 40)) throw new Error("depth: entre 3 e 40 studs");
  const [x, y, z] = position;
  return [
    { action: "cylinder", material: "Air", position: [x, y - depth / 2 + 3, z], size: [radius * 2 + 4, depth + 6] },
    { action: "cylinder", material: "Sand", position: [x, y - depth - 1, z], size: [radius * 2 + 4, 4] },
    { action: "cylinder", material: "Sand", position: [x, y - depth / 2 - 0.5, z], size: [radius * 2 + 4, depth - 1] },
    { action: "cylinder", material: "Air", position: [x, y - depth / 2 + 0.5, z], size: [radius * 2 - 4, depth + 1] },
    { action: "cylinder", material: "Water", position: [x, y - (depth + 1) / 2 - 0.5, z], size: [radius * 2 - 4, depth - 1] },
  ];
}

export interface RiverRequest {
  points: Point[];
  width?: number;
  depth?: number;
  y?: number;
  smooth?: boolean;
}

/** Parâmetros do handler terrain_path do plugin (escava e enche o leito ao longo da polilinha). */
export function riverParams(req: RiverRequest): { points: Point[]; width: number; depth: number; y: number } {
  if (req.points.length < 2 || req.points.length > 60) throw new Error("points: de 2 a 60 pontos [x, z]");
  const width = req.width ?? 16;
  const depth = req.depth ?? 6;
  if (!(width >= 4 && width <= 200)) throw new Error("width do rio: entre 4 e 200 studs");
  if (!(depth >= 3 && depth <= 40)) throw new Error("depth: entre 3 e 40 studs");
  const points = (req.smooth === false ? req.points : smoothPoints(req.points, 8)).map((p) => [r2(p[0]), r2(p[1])] as Point);
  return { points, width, depth, y: req.y ?? 0 };
}

export const WATER_HELP = `studio_water — rio, lagoa, piscina e fonte
- rio: points [[x, z], ...] (2–60, em ordem), width (padrão 16), depth (6), y = altura da SUPERFÍCIE do terreno onde o rio passa. Escava o terreno
  em curva (smooth), forra o leito e as margens de areia e enche de água (terreno do Roblox, voxels de 4 studs: bordas ficam em degraus).
  Cruze com studio_road ponte: o prefab "ponte" (length = largura do rio + 8) assentado sobre ele.
- lagoa: position [x, y, z] (y = superfície do terreno), radius (6–400), depth (6). Cilindro escavado com areia e água.
- piscina: position [x, y, z] (chão), size [largura, profundidade] (16x10), height da borda (3). Peças: deck, bordas azulejadas, água translúcida, escada,
  luz azul. É elevada (a borda fica acima do chão); para uma sunken, escave com studio_terrain clear antes.
- fonte: position [x, y, z], radius (7). Bacia, pilar, prato, jatos de partículas e luz azul.
Confira com studio_view screenshot (e studio_play para ver os jatos em movimento).`;
