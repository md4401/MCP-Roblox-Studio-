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

/** Cilindro em pé (o eixo do Cylinder do Roblox é X: gira 90° em Z). */
function cyl(name: string, diameter: number, height: number, position: Vec, props: Record<string, unknown> = {}): BuildNode {
  return part(name, [height, diameter, diameter], position, { Shape: "Cylinder", Orientation: [0, 0, 90], ...props });
}

const FLOWER_COLORS = ["#ef4444", "#f59e0b", "#facc15", "#ec4899", "#a855f7", "#38bdf8", "#fb7185"];
const CAR_COLORS = ["#c1121f", "#1d4ed8", "#e5e7eb", "#111827", "#f59e0b", "#15803d", "#6b7280"];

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

  arbusto: {
    description: "arbusto redondo (cerca viva, jardim, calçada)",
    build: ({ scale: s, rng }) => {
      const out: BuildNode[] = [];
      const green = pick(rng, GREENS);
      for (let i = 0; i < 3; i++) {
        const d = (2.4 + rng() * 1.4) * s;
        out.push(part(`Folhagem${i + 1}`, [d, d * 0.85, d], [(i - 1) * 1.3 * s + (rng() - 0.5) * 0.4 * s, d * 0.4, (rng() - 0.5) * 1.2 * s], { Shape: "Ball", Material: "LeafyGrass", Color: green }));
      }
      return out;
    },
  },
  flores: {
    description: "canteiro de flores coloridas",
    build: ({ scale: s, rng }) => {
      const out: BuildNode[] = [part("Terra", [6 * s, 0.6 * s, 3 * s], [0, 0.3 * s, 0], { Material: "Ground", Color: "#4a3426" })];
      for (let i = 0; i < 10; i++) {
        const x = (rng() - 0.5) * 5 * s;
        const z = (rng() - 0.5) * 2.2 * s;
        out.push(part(`Haste${i + 1}`, [0.15 * s, 1 * s, 0.15 * s], [x, 1 * s, z], { Material: "Grass", Color: "#3f7f34" }));
        out.push(part(`Flor${i + 1}`, [0.7 * s, 0.7 * s, 0.7 * s], [x, 1.7 * s, z], { Shape: "Ball", Material: "SmoothPlastic", Color: pick(rng, FLOWER_COLORS) }));
      }
      return out;
    },
  },
  grama_alta: {
    description: "tufo de grama alta (vegetação rasteira)",
    build: ({ scale: s, rng }) => {
      const out: BuildNode[] = [];
      for (let i = 0; i < 9; i++) {
        const h = (1.6 + rng() * 1.6) * s;
        out.push(part(`Folha${i + 1}`, [0.22 * s, h, 0.22 * s], [(rng() - 0.5) * 2.4 * s, h / 2, (rng() - 0.5) * 2.4 * s], { Material: "Grass", Color: pick(rng, GREENS), Orientation: [(rng() - 0.5) * 24, rng() * 360, (rng() - 0.5) * 24] }));
      }
      return out;
    },
  },
  tronco: {
    description: "tronco caído no chão",
    build: ({ scale: s, rng, length }) => {
      const len = (length ?? 10) * s;
      const d = 1.6 * s;
      return [part("Tronco", [len, d, d], [0, d / 2, 0], { Shape: "Cylinder", Material: "Wood", Color: pick(rng, WOODS) }), part("Corte", [0.3 * s, d * 0.8, d * 0.8], [len / 2, d / 2, 0], { Shape: "Cylinder", Material: "Wood", Color: "#c9a26b" })];
    },
  },
  lixeira: {
    description: "lixeira de rua com tampa",
    build: ({ scale: s }) => [cyl("Corpo", 2 * s, 2.8 * s, [0, 1.4 * s, 0], { Material: "Metal", Color: "#3b5b4a" }), cyl("Tampa", 2.2 * s, 0.3 * s, [0, 2.95 * s, 0], { Material: "Metal", Color: "#2a4337" })],
  },
  hidrante: {
    description: "hidrante vermelho",
    build: ({ scale: s }) => [
      cyl("Corpo", 1.1 * s, 2.2 * s, [0, 1.1 * s, 0], { Material: "Metal", Color: "#c1121f" }),
      cyl("Topo", 1.3 * s, 0.4 * s, [0, 2.4 * s, 0], { Material: "Metal", Color: "#a30d19" }),
      part("BocalEsq", [0.7 * s, 0.5 * s, 0.5 * s], [-0.8 * s, 1.4 * s, 0], { Material: "Metal", Color: "#a30d19" }),
      part("BocalDir", [0.7 * s, 0.5 * s, 0.5 * s], [0.8 * s, 1.4 * s, 0], { Material: "Metal", Color: "#a30d19" }),
    ],
  },
  placa: {
    description: "placa de rua (poste e painel)",
    build: ({ scale: s, rng }) => {
      const color = pick(rng, ["#1d4ed8", "#15803d", "#c1121f", "#f59e0b"]);
      return [
        part("Poste", [0.3 * s, 7 * s, 0.3 * s], [0, 3.5 * s, 0], { Material: "Metal", Color: "#6b7280" }),
        part("Painel", [4 * s, 2.4 * s, 0.25 * s], [0, 6.3 * s, 0.2 * s], { Material: "SmoothPlastic", Color: color }),
        part("Borda", [4.3 * s, 2.7 * s, 0.15 * s], [0, 6.3 * s, 0.1 * s], { Material: "SmoothPlastic", Color: "#f8fafc" }),
      ];
    },
  },
  caixa_de_correio: {
    description: "caixa de correio no poste",
    build: ({ scale: s, rng }) => [
      part("Poste", [0.4 * s, 3.4 * s, 0.4 * s], [0, 1.7 * s, 0], { Material: "Wood", Color: pick(rng, WOODS) }),
      part("Caixa", [1.4 * s, 1.1 * s, 2.4 * s], [0, 3.6 * s, 0], { Material: "Metal", Color: pick(rng, ["#1d4ed8", "#c1121f", "#374151"]) }),
      part("Bandeira", [0.15 * s, 0.9 * s, 0.4 * s], [0.8 * s, 4 * s, 0.6 * s], { Material: "SmoothPlastic", Color: "#f59e0b" }),
    ],
  },
  cone: {
    description: "cone de trânsito laranja",
    build: ({ scale: s }) => [
      part("Pe", [1.8 * s, 0.2 * s, 1.8 * s], [0, 0.1 * s, 0], { Material: "SmoothPlastic", Color: "#1f2937" }),
      cyl("Baixo", 1.4 * s, 0.8 * s, [0, 0.6 * s, 0], { Material: "SmoothPlastic", Color: "#f97316" }),
      cyl("Faixa", 1.1 * s, 0.35 * s, [0, 1.17 * s, 0], { Material: "SmoothPlastic", Color: "#f8fafc" }),
      cyl("Ponta", 0.75 * s, 0.7 * s, [0, 1.7 * s, 0], { Material: "SmoothPlastic", Color: "#f97316" }),
    ],
  },
  mesa_de_piquenique: {
    description: "mesa de piquenique com dois bancos",
    build: ({ scale: s, rng }) => {
      const color = pick(rng, WOODS);
      return [
        part("Tampo", [7 * s, 0.4 * s, 3 * s], [0, 2.6 * s, 0], { Material: "WoodPlanks", Color: color }),
        part("BancoA", [7 * s, 0.4 * s, 1 * s], [0, 1.6 * s, -2.4 * s], { Material: "WoodPlanks", Color: color }),
        part("BancoB", [7 * s, 0.4 * s, 1 * s], [0, 1.6 * s, 2.4 * s], { Material: "WoodPlanks", Color: color }),
        part("PernaA", [0.5 * s, 2.6 * s, 5.4 * s], [-2.6 * s, 1.3 * s, 0], { Material: "Wood", Color: color }),
        part("PernaB", [0.5 * s, 2.6 * s, 5.4 * s], [2.6 * s, 1.3 * s, 0], { Material: "Wood", Color: color }),
      ];
    },
  },
  barraca: {
    description: "barraca de camping (lona de duas águas)",
    build: ({ scale: s, rng }) => {
      const color = pick(rng, ["#f97316", "#38bdf8", "#84cc16", "#e11d48"]);
      const span = 6 * s;
      const rise = 4 * s;
      const angle = (Math.atan2(rise, span / 2) * 180) / Math.PI;
      const len = Math.hypot(span / 2, rise) + 0.2 * s;
      return [
        part("LonaOeste", [len, 0.2 * s, 7 * s], [-span / 4, rise / 2, 0], { Material: "Fabric", Color: color, Orientation: [0, 0, angle] }),
        part("LonaLeste", [len, 0.2 * s, 7 * s], [span / 4, rise / 2, 0], { Material: "Fabric", Color: color, Orientation: [0, 0, -angle] }),
        part("FundoTraseiro", [span * 0.9, rise * 0.55, 0.2 * s], [0, rise * 0.3, -3.5 * s], { Material: "Fabric", Color: "#374151" }),
        part("Piso", [span, 0.15 * s, 7 * s], [0, 0.08 * s, 0], { Material: "Fabric", Color: "#4b5563" }),
      ];
    },
  },
  estatua: {
    description: "estátua de pedra sobre pedestal",
    build: ({ scale: s }) => [
      part("Pedestal", [4 * s, 2.4 * s, 4 * s], [0, 1.2 * s, 0], { Material: "Marble", Color: "#d4d4d8" }),
      part("Corpo", [1.8 * s, 3.4 * s, 1.1 * s], [0, 4.1 * s, 0], { Material: "Marble", Color: "#e5e7eb" }),
      part("Cabeca", [1.3 * s, 1.3 * s, 1.3 * s], [0, 6.5 * s, 0], { Shape: "Ball", Material: "Marble", Color: "#e5e7eb" }),
      part("BracoEsq", [0.6 * s, 2.6 * s, 0.6 * s], [-1.3 * s, 4.1 * s, 0], { Material: "Marble", Color: "#e5e7eb" }),
      part("BracoDir", [0.6 * s, 2.6 * s, 0.6 * s], [1.3 * s, 4.6 * s, 0], { Material: "Marble", Color: "#e5e7eb" }),
    ],
  },
  muro_baixo: {
    description: "muro baixo de pedra com tampa (length = comprimento)",
    build: ({ scale: s, length }) => {
      const len = Math.max(4, length ?? 16) * s;
      return [part("Muro", [len, 3 * s, 1 * s], [0, 1.5 * s, 0], { Material: "Brick", Color: "#a8a29e" }), part("Tampa", [len + 0.4 * s, 0.4 * s, 1.5 * s], [0, 3.2 * s, 0], { Material: "Concrete", Color: "#d6d3d1" })];
    },
  },
  portao: {
    description: "portão de ferro entre dois pilares (length = largura da passagem)",
    build: ({ scale: s, length }) => {
      const w = Math.max(6, length ?? 10) * s;
      const out: BuildNode[] = [
        part("PilarEsq", [1.6 * s, 8 * s, 1.6 * s], [-w / 2 - 0.8 * s, 4 * s, 0], { Material: "Brick", Color: "#a8a29e" }),
        part("PilarDir", [1.6 * s, 8 * s, 1.6 * s], [w / 2 + 0.8 * s, 4 * s, 0], { Material: "Brick", Color: "#a8a29e" }),
        part("Travessa", [w + 3.2 * s, 0.6 * s, 0.6 * s], [0, 7.6 * s, 0], { Material: "Metal", Color: "#1f2937" }),
      ];
      const bars = Math.max(4, Math.round(w / (1.2 * s)));
      for (let i = 0; i < bars; i++) out.push(part(`Grade${i + 1}`, [0.2 * s, 5.4 * s, 0.2 * s], [-w / 2 + ((i + 0.5) * w) / bars, 2.9 * s, 0], { Material: "Metal", Color: "#1f2937" }));
      return out;
    },
  },
  caixa_dagua: {
    description: "caixa d'água elevada sobre pernas",
    build: ({ scale: s }) => {
      const out: BuildNode[] = [];
      [[-2, -2], [2, -2], [-2, 2], [2, 2]].forEach(([x, z], i) => out.push(part(`Perna${i + 1}`, [0.6 * s, 14 * s, 0.6 * s], [x * s, 7 * s, z * s], { Material: "Metal", Color: "#475569" })));
      out.push(cyl("Tanque", 7 * s, 6 * s, [0, 17 * s, 0], { Material: "Metal", Color: "#94a3b8" }));
      out.push(cyl("Teto", 5 * s, 1.6 * s, [0, 21.2 * s, 0], { Material: "Metal", Color: "#64748b" }));
      return out;
    },
  },
  semaforo: {
    description: "semáforo de rua com três luzes",
    build: ({ scale: s }) => {
      const light = (name: string, y: number, color: string) => {
        const node = part(name, [0.8 * s, 0.8 * s, 0.4 * s], [0, y * s, 0.6 * s], { Shape: "Ball", Material: "Neon", Color: color });
        return node;
      };
      return [
        part("Poste", [0.5 * s, 11 * s, 0.5 * s], [0, 5.5 * s, 0], { Material: "Metal", Color: "#1f2937" }),
        part("Caixa", [1.6 * s, 4.2 * s, 1 * s], [0, 9 * s, 0.1 * s], { Material: "Metal", Color: "#111827" }),
        light("Vermelha", 10.3, "#ef4444"),
        light("Amarela", 9, "#facc15"),
        light("Verde", 7.7, "#22c55e"),
      ];
    },
  },
  carro: {
    description: "carro simples parado (cor variável; use rotation para alinhar com a rua)",
    build: ({ scale: s, rng }) => {
      const color = pick(rng, CAR_COLORS);
      const wheel = (name: string, x: number, z: number) => cyl(name, 1.8 * s, 0.8 * s, [x * s, 0.9 * s, z * s], { Material: "Metal", Color: "#111827", Orientation: [90, 0, 0] });
      return [
        part("Carroceria", [4.2 * s, 1.5 * s, 9 * s], [0, 1.8 * s, 0], { Material: "Metal", Color: color }),
        part("Cabine", [3.6 * s, 1.4 * s, 4.4 * s], [0, 3.2 * s, -0.4 * s], { Material: "Metal", Color: color }),
        part("Vidros", [3.7 * s, 1 * s, 4.5 * s], [0, 3.25 * s, -0.4 * s], { Material: "Glass", Color: "#7dd3fc", Transparency: 0.35 }),
        part("FarolEsq", [0.9 * s, 0.6 * s, 0.2 * s], [-1.4 * s, 1.9 * s, 4.55 * s], { Material: "Neon", Color: "#fef9c3" }),
        part("FarolDir", [0.9 * s, 0.6 * s, 0.2 * s], [1.4 * s, 1.9 * s, 4.55 * s], { Material: "Neon", Color: "#fef9c3" }),
        wheel("RodaFE", -2.2, 3),
        wheel("RodaFD", 2.2, 3),
        wheel("RodaTE", -2.2, -3),
        wheel("RodaTD", 2.2, -3),
      ];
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
  /** Distância mínima (studs) entre dois objetos espalhados: sem sobreposição. */
  minDistance?: number;
  /** Retângulos [x, z, largura, profundidade] (centro) onde NÃO colocar nada (ruas, casas, lagos). */
  avoid?: [number, number, number, number][];
}

/** Monta os nós do build: um modelo, ou uma pasta com N modelos espalhados num disco de raio `radius`. */
export function prefabNodes(req: PlaceRequest): { nodes: BuildNode[]; modelNames: string[]; folder?: string; skipped: number } {
  const prefab = PREFABS[req.name];
  if (!prefab) throw new Error(`prefab "${req.name}" não existe. Disponíveis: ${Object.keys(PREFABS).join(", ")}`);
  const rng = seededRandom(req.seed);
  const natural = ["arvore", "pinheiro", "pedra"].includes(req.name);
  const models: BuildNode[] = [];
  const placed: [number, number][] = [];
  const blocked = (x: number, z: number): boolean => {
    for (const [ax, az, aw, ad] of req.avoid ?? []) {
      if (Math.abs(x - ax) <= aw / 2 + 1 && Math.abs(z - az) <= ad / 2 + 1) return true;
    }
    const min = req.minDistance ?? 0;
    return min > 0 && placed.some(([px, pz]) => Math.hypot(px - x, pz - z) < min);
  };
  let skipped = 0;
  for (let i = 0; i < req.count; i++) {
    let [x, y, z] = req.position;
    const baseX = x;
    const baseZ = z;
    if (req.count > 1) {
      let ok = false;
      for (let attempt = 0; attempt < 40 && !ok; attempt++) {
        const angle = rng() * Math.PI * 2;
        const dist = Math.sqrt(rng()) * req.radius;
        x = baseX + Math.cos(angle) * dist;
        z = baseZ + Math.sin(angle) * dist;
        ok = !blocked(x, z);
      }
      if (!ok) {
        skipped += 1;
        continue;
      }
    } else if (blocked(x, z)) {
      skipped += 1;
      continue;
    }
    placed.push([x, z]);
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
  if (models.length === 0) return { nodes: [], modelNames: [], skipped };
  if (req.count === 1) return { nodes: models, modelNames: [models[0].name!], skipped };
  const folder = req.folderName ?? `${capitalize(req.name)}s`;
  return { nodes: [{ className: "Folder", name: folder, children: models }], modelNames: models.map((m) => m.name!), folder, skipped };
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
