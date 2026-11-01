import type { BuildNode } from "./kits.js";

/**
 * Prefabs procedurais: objetos de cenário gerados como nós do studio_build (sem assets externos).
 * Cada modelo tem uma peça invisível "Base" no chão como PrimaryPart, para posicionar pelo pé.
 * Mesma semente => mesmo resultado (útil para refazer e para testes).
 */

export interface PrefabOptions {
  scale: number;
  rng: () => number;
  length?: number;
}

type Vec = [number, number, number];

/** Gerador pseudoaleatório pequeno e determinístico (mulberry32). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const r2 = (n: number) => Math.round(n * 100) / 100;

function part(name: string, size: Vec, position: Vec, props: Record<string, unknown> = {}, className = "Part"): BuildNode {
  return {
    className,
    name,
    properties: { Anchored: true, Size: size.map(r2), Position: position.map(r2), ...props },
  };
}

const base = (): BuildNode =>
  part("Base", [1, 0.2, 1], [0, 0.1, 0], { Transparency: 1, CanCollide: false, CanTouch: false, CanQuery: false });

function pick<T>(rng: () => number, list: T[]): T {
  return list[Math.floor(rng() * list.length) % list.length];
}

const GREENS = ["#4a8f3c", "#3f7f34", "#5a9e45", "#477a3a"];
const WOODS = ["#6b4a2b", "#5c3f25", "#7a5532"];

export const PREFABS: Record<string, { description: string; build: (o: PrefabOptions) => BuildNode[] }> = {
  arvore: {
    description: "árvore de copa redonda",
    build: ({ scale: s, rng }) => {
      const h = 8 * s;
      const children = [part("Tronco", [1.6 * s, h, 1.6 * s], [0, h / 2, 0], { Material: "Wood", Color: pick(rng, WOODS) })];
      for (let i = 0; i < 3; i++) {
        const d = (7 + rng() * 3) * s;
        const offset: Vec = [(rng() - 0.5) * 4 * s, h + (rng() * 2 - 0.5) * s, (rng() - 0.5) * 4 * s];
        children.push(part(`Copa${i + 1}`, [d, d, d], offset, { Shape: "Ball", Material: "LeafyGrass", Color: pick(rng, GREENS) }));
      }
      return children;
    },
  },
  pinheiro: {
    description: "pinheiro em camadas",
    build: ({ scale: s, rng }) => {
      const h = 10 * s;
      const children = [part("Tronco", [1.4 * s, h, 1.4 * s], [0, h / 2, 0], { Material: "Wood", Color: pick(rng, WOODS) })];
      const green = pick(rng, ["#2f5d34", "#2a5230", "#356b3b"]);
      [9, 6.5, 4].forEach((w, i) => {
        children.push(
          part(`Camada${i + 1}`, [w * s, 3 * s, w * s], [0, (5 + i * 3) * s, 0], {
            Material: "Grass",
            Color: green,
            Orientation: [0, i * 30 + rng() * 15, 0],
          }),
        );
      });
      return children;
    },
  },
  pedra: {
    description: "pedra ou rochedo",
    build: ({ scale: s, rng }) => {
      const children: BuildNode[] = [];
      const count = 2 + Math.floor(rng() * 2);
      for (let i = 0; i < count; i++) {
        const d = (3 + rng() * 3) * s;
        children.push(
          part(`Pedra${i + 1}`, [d, d * 0.8, d], [(rng() - 0.5) * 3 * s, d / 3, (rng() - 0.5) * 3 * s], {
            Shape: "Ball",
            Material: "Slate",
            Color: pick(rng, ["#7b7b7b", "#6d6a66", "#8a8782"]),
          }),
        );
      }
      return children;
    },
  },
  casa: {
    description: "casa simples com porta, janelas e telhado",
    build: ({ scale: s, rng }) => {
      const w = 16 * s;
      const d = 14 * s;
      const h = 10 * s;
      const t = 1 * s;
      const wall = { Material: "SmoothPlastic", Color: pick(rng, ["#e8dcc8", "#d9c7a7", "#cfd8dc", "#f0e0d0"]) };
      const doorW = 4 * s;
      const doorH = 7 * s;
      const side = (w - doorW) / 2;
      return [
        part("Piso", [w, t, d], [0, t / 2, 0], { Material: "WoodPlanks", Color: pick(rng, WOODS) }),
        part("ParedeFundo", [w, h, t], [0, h / 2, -d / 2 + t / 2], wall),
        part("ParedeEsq", [t, h, d], [-w / 2 + t / 2, h / 2, 0], wall),
        part("ParedeDir", [t, h, d], [w / 2 - t / 2, h / 2, 0], wall),
        part("FrenteEsq", [side, h, t], [-w / 2 + side / 2, h / 2, d / 2 - t / 2], wall),
        part("FrenteDir", [side, h, t], [w / 2 - side / 2, h / 2, d / 2 - t / 2], wall),
        part("Verga", [doorW, h - doorH, t], [0, doorH + (h - doorH) / 2, d / 2 - t / 2], wall),
        part("JanelaEsq", [t * 1.1, 3 * s, 4 * s], [-w / 2 + t / 2, h * 0.6, 0], { Material: "Glass", Transparency: 0.4, Color: "#a8d8ff" }),
        part("JanelaDir", [t * 1.1, 3 * s, 4 * s], [w / 2 - t / 2, h * 0.6, 0], { Material: "Glass", Transparency: 0.4, Color: "#a8d8ff" }),
        part("Telhado", [w + 2 * s, t, d + 2 * s], [0, h + t / 2, 0], { Material: "Slate", Color: pick(rng, ["#8b3a2b", "#5b4636", "#3e4a5b"]) }),
        part("TelhadoTopo", [w * 0.6, 2 * s, d * 0.6], [0, h + t + s, 0], { Material: "Slate", Color: "#6e3227" }),
      ];
    },
  },
  poste: {
    description: "poste de luz que acende",
    build: ({ scale: s }) => {
      const h = 12 * s;
      const lamp = part("Lampada", [1.6 * s, 1 * s, 1.6 * s], [0, h, 0], { Material: "Neon", Color: "#ffd58a" });
      lamp.children = [{ className: "PointLight", name: "Luz", properties: { Range: 24 * s, Brightness: 2, Color: "#ffd58a" } }];
      return [part("Haste", [0.6 * s, h, 0.6 * s], [0, h / 2, 0], { Material: "Metal", Color: "#3a3a3a" }), lamp];
    },
  },
  cerca: {
    description: "cerca de madeira (length = comprimento em studs)",
    build: ({ scale: s, rng, length }) => {
      const len = Math.max(6, length ?? 24) * s;
      const color = pick(rng, WOODS);
      const posts = Math.max(2, Math.round(len / (6 * s)) + 1);
      const children: BuildNode[] = [];
      for (let i = 0; i < posts; i++) {
        const x = -len / 2 + (len / (posts - 1)) * i;
        children.push(part(`Poste${i + 1}`, [0.6 * s, 4 * s, 0.6 * s], [x, 2 * s, 0], { Material: "Wood", Color: color }));
      }
      children.push(part("TabuaBaixo", [len, 0.4 * s, 0.3 * s], [0, 1.4 * s, 0], { Material: "WoodPlanks", Color: color }));
      children.push(part("TabuaAlto", [len, 0.4 * s, 0.3 * s], [0, 3 * s, 0], { Material: "WoodPlanks", Color: color }));
      return children;
    },
  },
  banco: {
    description: "banco onde dá para sentar",
    build: ({ scale: s, rng }) => {
      const color = pick(rng, WOODS);
      return [
        part("Assento", [6 * s, 0.6 * s, 2 * s], [0, 1.8 * s, 0], { Material: "WoodPlanks", Color: color }, "Seat"),
        part("Encosto", [6 * s, 2 * s, 0.4 * s], [0, 3 * s, -0.8 * s], { Material: "WoodPlanks", Color: color }),
        part("PeEsq", [0.5 * s, 1.5 * s, 1.6 * s], [-2.5 * s, 0.75 * s, 0], { Material: "Metal", Color: "#2f2f2f" }),
        part("PeDir", [0.5 * s, 1.5 * s, 1.6 * s], [2.5 * s, 0.75 * s, 0], { Material: "Metal", Color: "#2f2f2f" }),
      ];
    },
  },
  caixote: {
    description: "caixote de madeira",
    build: ({ scale: s, rng }) => [
      part("Caixa", [4 * s, 4 * s, 4 * s], [0, 2 * s, 0], { Material: "WoodPlanks", Color: pick(rng, ["#a0743f", "#8c6235", "#b58450"]) }),
    ],
  },
  ponte: {
    description: "ponte de tábuas com corrimão (length = comprimento)",
    build: ({ scale: s, length }) => {
      const len = Math.max(8, length ?? 40) * s;
      const w = 8 * s;
      return [
        part("Tabuleiro", [len, 1 * s, w], [0, 0.5 * s, 0], { Material: "WoodPlanks", Color: "#7a5532" }),
        part("CorrimaoEsq", [len, 0.5 * s, 0.5 * s], [0, 3.5 * s, -w / 2], { Material: "Wood", Color: "#5c3f25" }),
        part("CorrimaoDir", [len, 0.5 * s, 0.5 * s], [0, 3.5 * s, w / 2], { Material: "Wood", Color: "#5c3f25" }),
      ];
    },
  },
  torre: {
    description: "torre de pedra com ameias",
    build: ({ scale: s }) => {
      const h = 24 * s;
      const children = [
        part("Corpo", [10 * s, h, 10 * s], [0, h / 2, 0], { Material: "Slate", Color: "#7d7d7d" }),
        part("Plataforma", [12 * s, 1 * s, 12 * s], [0, h + 0.5 * s, 0], { Material: "Slate", Color: "#6b6b6b" }),
      ];
      const c = 5.5 * s;
      [[-c, -c], [c, -c], [-c, c], [c, c]].forEach(([x, z], i) => {
        children.push(part(`Ameia${i + 1}`, [1.5 * s, 2 * s, 1.5 * s], [x, h + 2 * s, z], { Material: "Slate", Color: "#6b6b6b" }));
      });
      return children;
    },
  },
};

export interface PlaceRequest {
  name: string;
  position: Vec;
  count: number;
  radius: number;
  scale: number;
  seed: number;
  rotation?: number;
  length?: number;
  /** Tags e atributos aplicados a cada modelo (ex.: árvores com tag Recurso para o kit Coleta). */
  tags?: string[];
  attributes?: Record<string, string | number | boolean>;
  /** Nome da pasta quando count > 1 (padrão: nome do prefab no plural). */
  folderName?: string;
}

/** Monta os nós do build: um modelo, ou uma pasta com N modelos espalhados num disco de raio `radius`. */
export function prefabNodes(req: PlaceRequest): { nodes: BuildNode[]; modelNames: string[]; folder?: string } {
  const prefab = PREFABS[req.name];
  if (!prefab) throw new Error(`prefab "${req.name}" não existe. Disponíveis: ${Object.keys(PREFABS).join(", ")}`);
  const rng = seededRandom(req.seed);
  const natural = ["arvore", "pinheiro", "pedra"].includes(req.name);
  const models: BuildNode[] = [];
  for (let i = 0; i < req.count; i++) {
    let [x, y, z] = req.position;
    if (req.count > 1) {
      const angle = rng() * Math.PI * 2;
      const dist = Math.sqrt(rng()) * req.radius;
      x += Math.cos(angle) * dist;
      z += Math.sin(angle) * dist;
    }
    const scale = req.scale * (natural && req.count > 1 ? 0.8 + rng() * 0.4 : 1);
    const rotation = req.rotation ?? (req.count > 1 ? Math.round(rng() * 360) : 0);
    const name = req.count > 1 ? `${capitalize(req.name)}${i + 1}` : capitalize(req.name);
    models.push({
      className: "Model",
      name,
      properties: {
        PrimaryPart: "./Base",
        $pivot: [r2(x), r2(y), r2(z), 0, rotation, 0],
        ...(req.tags?.length ? { $tags: req.tags } : {}),
        ...Object.fromEntries(Object.entries(req.attributes ?? {}).map(([k, v]) => [`@${k}`, v])),
      },
      children: [base(), ...prefab.build({ scale, rng, length: req.length })],
    });
  }
  if (req.count === 1) return { nodes: models, modelNames: [models[0].name!] };
  const folder = req.folderName ?? `${capitalize(req.name)}s`;
  return { nodes: [{ className: "Folder", name: folder, children: models }], modelNames: models.map((m) => m.name!), folder };
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
