import type { BuildNode } from "./kits.js";
import { part, type Vec } from "./roads.js";

/**
 * Móveis e objetos de interior feitos de peças (studio_interior). Cada peça é desenhada com o centro da base na origem,
 * a frente voltada para +Z (o lado de uso) e as costas em -Z (encosta na parede). Alturas em studs (personagem ≈ 5).
 */

export interface Surface {
  color: string;
  material: string;
}

export interface FurnitureStyle {
  wood: Surface;
  accent: string;
  metal: string;
  fabric: string;
}

export interface Piece {
  /** Largura (X) e profundidade (Z) da área ocupada, em studs. */
  w: number;
  d: number;
  h: number;
  parts: BuildNode[];
  /** Peças decorativas planas (tapete) ou de parede (quadro) não contam para colisão entre móveis. */
  flat?: boolean;
  /** Pendurada na parede (altura fixa). */
  wall?: boolean;
}

type Builder = (style: FurnitureStyle, rng: () => number) => Piece;

const FABRICS = ["#3b6ea5", "#a64b4b", "#5b8c5a", "#8c6c9e", "#c9a14a", "#6b7280"];
const pick = <T>(rng: () => number, list: T[]): T => list[Math.floor(rng() * list.length) % list.length];

const box = (name: string, size: Vec, pos: Vec, color: string, material = "SmoothPlastic", extra: Record<string, unknown> = {}) => part(name, size, pos, { Material: material, Color: color, ...extra });
const cyl = (name: string, d: number, h: number, pos: Vec, color: string, material = "SmoothPlastic", extra: Record<string, unknown> = {}) =>
  part(name, [h, d, d], pos, { Shape: "Cylinder", Orientation: [0, 0, 90], Material: material, Color: color, ...extra });
const ball = (name: string, d: number, pos: Vec, color: string, material = "SmoothPlastic") => part(name, [d, d, d], pos, { Shape: "Ball", Material: material, Color: color });

function lightNode(name: string, size: Vec, pos: Vec, color: string, range = 18, brightness = 1.4): BuildNode {
  const node = part(name, size, pos, { Material: "Neon", Color: color, CanCollide: false });
  node.children = [{ className: "PointLight", name: "Luz", properties: { Range: range, Brightness: brightness, Color: color } }];
  return node;
}

export const FURNITURE: Record<string, { description: string; build: Builder }> = {
  sofa: {
    description: "sofá de 3 lugares",
    build: (st, rng) => {
      const c = pick(rng, FABRICS);
      return {
        w: 7.5, d: 3.2, h: 3.4,
        parts: [
          box("Assento", [7.5, 1.3, 3], [0, 1.5, 0.1], c),
          box("Encosto", [7.5, 2.2, 0.9], [0, 2.7, -1.15], c),
          box("BracoEsq", [0.9, 2.2, 3.2], [-3.3, 1.9, 0], c),
          box("BracoDir", [0.9, 2.2, 3.2], [3.3, 1.9, 0], c),
          box("PeEsq", [0.4, 0.8, 2.6], [-3.3, 0.4, 0], st.metal, "Metal"),
          box("PeDir", [0.4, 0.8, 2.6], [3.3, 0.4, 0], st.metal, "Metal"),
        ],
      };
    },
  },
  poltrona: {
    description: "poltrona",
    build: (st, rng) => {
      const c = pick(rng, FABRICS);
      return { w: 3.4, d: 3.4, h: 3.4, parts: [box("Assento", [3.2, 1.2, 3.2], [0, 1.4, 0], c), box("Encosto", [3.2, 2.2, 0.8], [0, 2.7, -1.2], c), box("BracoEsq", [0.7, 1.8, 3.2], [-1.25, 2, 0], c), box("BracoDir", [0.7, 1.8, 3.2], [1.25, 2, 0], c), box("Base", [3, 0.8, 3], [0, 0.4, 0], st.metal, "Metal")] };
    },
  },
  mesa_de_centro: {
    description: "mesa de centro",
    build: (st) => ({ w: 4.4, d: 2.6, h: 1.6, parts: [box("Tampo", [4.4, 0.3, 2.6], [0, 1.5, 0], st.wood.color, st.wood.material), box("PernaA", [0.3, 1.4, 0.3], [-1.9, 0.7, -1], st.metal, "Metal"), box("PernaB", [0.3, 1.4, 0.3], [1.9, 0.7, -1], st.metal, "Metal"), box("PernaC", [0.3, 1.4, 0.3], [-1.9, 0.7, 1], st.metal, "Metal"), box("PernaD", [0.3, 1.4, 0.3], [1.9, 0.7, 1], st.metal, "Metal")] }),
  },
  mesa_de_jantar: {
    description: "mesa de jantar retangular (para 6 cadeiras)",
    build: (st) => ({ w: 7, d: 3.6, h: 3, parts: [box("Tampo", [7, 0.4, 3.6], [0, 2.8, 0], st.wood.color, st.wood.material), box("PernaA", [0.5, 2.6, 0.5], [-3.1, 1.3, -1.4], st.wood.color, st.wood.material), box("PernaB", [0.5, 2.6, 0.5], [3.1, 1.3, -1.4], st.wood.color, st.wood.material), box("PernaC", [0.5, 2.6, 0.5], [-3.1, 1.3, 1.4], st.wood.color, st.wood.material), box("PernaD", [0.5, 2.6, 0.5], [3.1, 1.3, 1.4], st.wood.color, st.wood.material)] }),
  },
  cadeira: {
    description: "cadeira de madeira",
    build: (st) => ({
      w: 1.9, d: 1.9, h: 3.6,
      parts: [box("Assento", [1.8, 0.3, 1.8], [0, 1.8, 0], st.wood.color, st.wood.material), box("Encosto", [1.8, 1.8, 0.25], [0, 2.9, -0.85], st.wood.color, st.wood.material), box("PernaA", [0.25, 1.7, 0.25], [-0.75, 0.85, -0.75], st.wood.color, st.wood.material), box("PernaB", [0.25, 1.7, 0.25], [0.75, 0.85, -0.75], st.wood.color, st.wood.material), box("PernaC", [0.25, 1.7, 0.25], [-0.75, 0.85, 0.75], st.wood.color, st.wood.material), box("PernaD", [0.25, 1.7, 0.25], [0.75, 0.85, 0.75], st.wood.color, st.wood.material)],
    }),
  },
  banco_alto: {
    description: "banco alto de balcão ou bar",
    build: (st) => ({ w: 1.6, d: 1.6, h: 3.4, parts: [cyl("Assento", 1.6, 0.35, [0, 3.2, 0], st.accent), cyl("Haste", 0.3, 3, [0, 1.5, 0], st.metal, "Metal"), cyl("Base", 1.4, 0.2, [0, 0.1, 0], st.metal, "Metal")] }),
  },
  cama_de_casal: {
    description: "cama de casal com cabeceira, colchão e travesseiros (cabeceira em -Z)",
    build: (st, rng) => {
      const c = pick(rng, ["#e5e7eb", "#93c5fd", "#fca5a5", "#bbf7d0"]);
      return {
        w: 6.4, d: 7.8, h: 3.4,
        parts: [
          box("Estrado", [6.4, 1, 7.6], [0, 0.9, 0.1], st.wood.color, st.wood.material),
          box("Colchao", [6, 0.9, 7.2], [0, 1.85, 0.1], "#f1f5f9"),
          box("Coberta", [6, 0.5, 5], [0, 2.4, 1.1], c),
          box("Cabeceira", [6.4, 3.4, 0.5], [0, 1.9, -3.75], st.wood.color, st.wood.material),
          box("TravesseiroA", [2.4, 0.6, 1.4], [-1.5, 2.6, -2.7], "#ffffff"),
          box("TravesseiroB", [2.4, 0.6, 1.4], [1.5, 2.6, -2.7], "#ffffff"),
        ],
      };
    },
  },
  cama_de_solteiro: {
    description: "cama de solteiro (cabeceira em -Z)",
    build: (st, rng) => {
      const c = pick(rng, FABRICS);
      return { w: 3.6, d: 7.4, h: 3, parts: [box("Estrado", [3.6, 1, 7.2], [0, 0.9, 0.1], st.wood.color, st.wood.material), box("Colchao", [3.3, 0.9, 6.8], [0, 1.85, 0.1], "#f1f5f9"), box("Coberta", [3.3, 0.5, 4.6], [0, 2.4, 1.1], c), box("Cabeceira", [3.6, 3, 0.4], [0, 1.7, -3.6], st.wood.color, st.wood.material), box("Travesseiro", [2.2, 0.6, 1.3], [0, 2.6, -2.6], "#ffffff")] };
    },
  },
  guarda_roupa: {
    description: "guarda-roupa de duas portas",
    build: (st) => ({ w: 6.4, d: 2.4, h: 7.6, parts: [box("Corpo", [6.4, 7.6, 2.4], [0, 3.8, 0], st.wood.color, st.wood.material), box("PortaEsq", [3.1, 7.2, 0.15], [-1.6, 3.8, 1.25], shadeHex(st.wood.color, 1.12), st.wood.material), box("PortaDir", [3.1, 7.2, 0.15], [1.6, 3.8, 1.25], shadeHex(st.wood.color, 1.12), st.wood.material), box("PuxadorEsq", [0.2, 1.2, 0.2], [-0.4, 3.8, 1.4], st.metal, "Metal"), box("PuxadorDir", [0.2, 1.2, 0.2], [0.4, 3.8, 1.4], st.metal, "Metal")] }),
  },
  comoda: {
    description: "cômoda com gavetas",
    build: (st) => ({ w: 4.6, d: 2.2, h: 3.2, parts: [box("Corpo", [4.6, 3.2, 2.2], [0, 1.6, 0], st.wood.color, st.wood.material), box("Gaveta1", [4.2, 0.9, 0.12], [0, 0.9, 1.15], shadeHex(st.wood.color, 1.12), st.wood.material), box("Gaveta2", [4.2, 0.9, 0.12], [0, 2.1, 1.15], shadeHex(st.wood.color, 1.12), st.wood.material), box("Puxador1", [1, 0.15, 0.15], [0, 0.9, 1.3], st.metal, "Metal"), box("Puxador2", [1, 0.15, 0.15], [0, 2.1, 1.3], st.metal, "Metal")] }),
  },
  criado_mudo: {
    description: "criado-mudo com abajur",
    build: (st) => {
      const lamp = lightNode("Abajur", [0.9, 0.9, 0.9], [0, 3.6, 0], "#fde68a", 12, 1);
      return { w: 1.9, d: 1.9, h: 3.2, parts: [box("Corpo", [1.9, 2.4, 1.9], [0, 1.2, 0], st.wood.color, st.wood.material), box("Gaveta", [1.6, 0.8, 0.1], [0, 1.4, 1], shadeHex(st.wood.color, 1.12), st.wood.material), cyl("Haste", 0.2, 0.9, [0, 2.85, 0], st.metal, "Metal"), lamp] };
    },
  },
  estante: {
    description: "estante com livros",
    build: (st, rng) => {
      const parts: BuildNode[] = [box("Costas", [6, 7, 0.2], [0, 3.5, -0.6], st.wood.color, st.wood.material), box("LateralEsq", [0.3, 7, 1.5], [-2.85, 3.5, 0], st.wood.color, st.wood.material), box("LateralDir", [0.3, 7, 1.5], [2.85, 3.5, 0], st.wood.color, st.wood.material)];
      for (let i = 0; i < 4; i++) {
        parts.push(box(`Prateleira${i + 1}`, [5.7, 0.25, 1.5], [0, 0.4 + i * 2, 0], st.wood.color, st.wood.material));
        let x = -2.5;
        while (x < 2.4) {
          const w = 0.3 + rng() * 0.3;
          parts.push(box(`Livro${i + 1}_${parts.length}`, [w, 1.2 + rng() * 0.4, 1], [x + w / 2, 1.1 + i * 2, 0], pick(rng, FABRICS)));
          x += w + 0.08;
        }
      }
      parts.push(box("Topo", [6, 0.25, 1.5], [0, 7.1, 0], st.wood.color, st.wood.material));
      return { w: 6, d: 1.5, h: 7.2, parts };
    },
  },
  tv_com_movel: {
    description: "móvel de TV com televisão",
    build: (st) => ({ w: 6.2, d: 1.8, h: 4.6, parts: [box("Movel", [6.2, 1.6, 1.8], [0, 0.8, 0], st.wood.color, st.wood.material), box("TVTela", [4.8, 2.7, 0.2], [0, 3.15, 0], "#0f172a"), box("TVBorda", [5, 2.9, 0.12], [0, 3.15, -0.08], "#1f2937"), box("TVSuporte", [0.6, 0.5, 0.4], [0, 1.85, 0], "#1f2937"), box("Brilho", [4.4, 2.3, 0.05], [0, 3.15, 0.12], "#1e3a8a", "Neon", { Transparency: 0.4, CanCollide: false })] }),
  },
  mesa_de_escritorio: {
    description: "mesa de escritório com monitor e teclado",
    build: (st) => ({ w: 5.6, d: 2.6, h: 4.2, parts: [box("Tampo", [5.6, 0.3, 2.6], [0, 2.8, 0], st.wood.color, st.wood.material), box("PernaEsq", [0.3, 2.7, 2.4], [-2.6, 1.35, 0], st.metal, "Metal"), box("PernaDir", [0.3, 2.7, 2.4], [2.6, 1.35, 0], st.metal, "Metal"), box("Monitor", [2.4, 1.5, 0.15], [0, 4.1, -0.7], "#0f172a"), box("Suporte", [0.3, 0.9, 0.3], [0, 3.4, -0.7], "#1f2937"), box("Teclado", [1.8, 0.1, 0.6], [0, 3, 0.4], "#374151"), box("Gaveteiro", [1.6, 2.7, 2.2], [1.9, 1.35, 0], st.wood.color, st.wood.material)] }),
  },
  cadeira_de_escritorio: {
    description: "cadeira giratória de escritório",
    build: (st) => ({ w: 2, d: 2, h: 4.2, parts: [cyl("Assento", 1.9, 0.4, [0, 2, 0], "#1f2937"), box("Encosto", [1.7, 2, 0.3], [0, 3.2, -0.8], "#1f2937"), cyl("Haste", 0.3, 1.6, [0, 1.1, 0], st.metal, "Metal"), cyl("Base", 1.9, 0.2, [0, 0.2, 0], st.metal, "Metal")] }),
  },
  geladeira: {
    description: "geladeira de duas portas",
    build: () => ({ w: 2.8, d: 2.6, h: 6.6, parts: [box("Corpo", [2.8, 6.6, 2.6], [0, 3.3, 0], "#e5e7eb", "Metal"), box("PortaCima", [2.6, 2.4, 0.12], [0, 5.3, 1.33], "#f3f4f6", "Metal"), box("PortaBaixo", [2.6, 3.7, 0.12], [0, 2.1, 1.33], "#f3f4f6", "Metal"), box("PuxadorA", [0.15, 1.4, 0.15], [1, 5.2, 1.45], "#6b7280", "Metal"), box("PuxadorB", [0.15, 1.4, 0.15], [1, 2.6, 1.45], "#6b7280", "Metal")] }),
  },
  fogao: {
    description: "fogão com quatro bocas e forno",
    build: () => ({ w: 2.8, d: 2.4, h: 3.4, parts: [box("Corpo", [2.8, 3.2, 2.4], [0, 1.6, 0], "#d1d5db", "Metal"), box("Forno", [2.2, 1.6, 0.12], [0, 1.4, 1.25], "#111827", "Glass"), box("BocaA", [0.7, 0.1, 0.7], [-0.6, 3.25, -0.4], "#111827", "Metal"), box("BocaB", [0.7, 0.1, 0.7], [0.6, 3.25, -0.4], "#111827", "Metal"), box("BocaC", [0.7, 0.1, 0.7], [-0.6, 3.25, 0.5], "#111827", "Metal"), box("BocaD", [0.7, 0.1, 0.7], [0.6, 3.25, 0.5], "#111827", "Metal")] }),
  },
  pia_de_cozinha: {
    description: "balcão de cozinha com pia e torneira",
    build: (st) => ({ w: 5, d: 2.4, h: 4.2, parts: [box("Balcao", [5, 3.2, 2.4], [0, 1.6, 0], st.wood.color, st.wood.material), box("Bancada", [5.1, 0.3, 2.5], [0, 3.35, 0], "#d1d5db", "Marble"), box("Cuba", [1.8, 0.1, 1.4], [-0.8, 3.52, 0.1], "#9ca3af", "Metal"), cyl("Torneira", 0.2, 0.8, [-0.8, 3.9, -0.8], st.metal, "Metal"), box("Bico", [0.15, 0.15, 0.6], [-0.8, 4.25, -0.55], st.metal, "Metal")] }),
  },
  armario_aereo: {
    description: "armário suspenso de cozinha (na parede)",
    build: (st) => ({ w: 5, d: 1.4, h: 2.4, wall: true, parts: [box("Corpo", [5, 2.4, 1.4], [0, 6.2, 0], st.wood.color, st.wood.material), box("PortaA", [2.4, 2.2, 0.1], [-1.25, 6.2, 0.75], shadeHex(st.wood.color, 1.12), st.wood.material), box("PortaB", [2.4, 2.2, 0.1], [1.25, 6.2, 0.75], shadeHex(st.wood.color, 1.12), st.wood.material)] }),
  },
  balcao: {
    description: "balcão comprido (loja, bar, recepção)",
    build: (st) => ({ w: 7, d: 2.4, h: 3.6, parts: [box("Corpo", [7, 3.2, 2.4], [0, 1.6, 0], st.wood.color, st.wood.material), box("Tampo", [7.2, 0.35, 2.7], [0, 3.35, 0.1], shadeHex(st.wood.color, 0.8), "Wood"), box("Detalhe", [6.4, 0.3, 0.1], [0, 2.4, 1.25], st.accent, "Neon", { CanCollide: false })] }),
  },
  caixa_registradora: {
    description: "balcão de caixa com registradora",
    build: (st) => ({ w: 4.2, d: 2.4, h: 4.6, parts: [box("Balcao", [4.2, 3.2, 2.4], [0, 1.6, 0], st.wood.color, st.wood.material), box("Tampo", [4.4, 0.3, 2.6], [0, 3.35, 0], "#d1d5db", "Marble"), box("Registradora", [1.4, 0.9, 1], [-1, 4, 0.1], "#1f2937"), box("Tela", [1, 0.6, 0.1], [-1, 4.7, -0.2], "#22d3ee", "Neon", { CanCollide: false })] }),
  },
  prateleira_de_loja: {
    description: "prateleira de loja com produtos coloridos",
    build: (st, rng) => {
      const parts: BuildNode[] = [box("Costas", [6, 6.4, 0.2], [0, 3.2, -0.6], "#d1d5db", "Metal"), box("LateralEsq", [0.25, 6.4, 1.6], [-2.9, 3.2, 0], "#9ca3af", "Metal"), box("LateralDir", [0.25, 6.4, 1.6], [2.9, 3.2, 0], "#9ca3af", "Metal")];
      for (let i = 0; i < 4; i++) {
        parts.push(box(`Nivel${i + 1}`, [5.8, 0.2, 1.6], [0, 0.4 + i * 1.7, 0], "#9ca3af", "Metal"));
        for (let k = 0; k < 5; k++) parts.push(box(`Produto${i + 1}_${k + 1}`, [0.8, 0.9 + rng() * 0.4, 0.8], [-2.3 + k * 1.15, 1 + i * 1.7, 0], pick(rng, ["#ef4444", "#f59e0b", "#22c55e", "#3b82f6", "#a855f7", "#f8fafc"])));
      }
      return { w: 6, d: 1.6, h: 6.4, parts };
    },
  },
  vaso_sanitario: {
    description: "vaso sanitário",
    build: () => ({ w: 1.8, d: 2.6, h: 3, parts: [box("Caixa", [1.6, 1.8, 0.7], [0, 2.4, -0.9], "#f8fafc", "Marble"), box("Vaso", [1.5, 1.2, 1.7], [0, 0.7, 0.2], "#f8fafc", "Marble"), box("Assento", [1.4, 0.15, 1.5], [0, 1.4, 0.25], "#e5e7eb")] }),
  },
  pia_de_banheiro: {
    description: "pia de banheiro com pedestal e espelho",
    build: () => ({ w: 2.4, d: 1.8, h: 5.4, parts: [box("Pedestal", [0.8, 2.4, 0.8], [0, 1.2, -0.3], "#f8fafc", "Marble"), box("Cuba", [2.2, 0.7, 1.6], [0, 2.7, 0], "#f8fafc", "Marble"), cyl("Torneira", 0.2, 0.6, [0, 3.3, -0.55], "#9ca3af", "Metal"), box("Espelho", [2, 2.4, 0.1], [0, 5, -0.85], "#bae6fd", "Glass", { Transparency: 0.2, CanCollide: false })] }),
  },
  box_de_banho: {
    description: "box de chuveiro com vidro",
    build: () => ({ w: 3.6, d: 3.6, h: 7, parts: [box("Piso", [3.6, 0.3, 3.6], [0, 0.15, 0], "#e5e7eb", "Marble"), box("VidroFrente", [3.6, 6.4, 0.12], [0, 3.5, 1.75], "#bae6fd", "Glass", { Transparency: 0.55, CanCollide: false }), box("VidroLado", [0.12, 6.4, 3.6], [1.75, 3.5, 0], "#bae6fd", "Glass", { Transparency: 0.55, CanCollide: false }), cyl("Haste", 0.2, 5.4, [-1.4, 3.7, -1.4], "#9ca3af", "Metal"), box("Ducha", [1, 0.2, 1], [-1.0, 6.4, -1.0], "#9ca3af", "Metal")] }),
  },
  banheira: {
    description: "banheira (lado maior em X)",
    build: () => ({ w: 5.6, d: 2.8, h: 2.2, parts: [box("Casco", [5.6, 2, 2.8], [0, 1, 0], "#f8fafc", "Marble"), box("Agua", [5, 0.1, 2.2], [0, 1.95, 0], "#7dd3fc", "Glass", { Transparency: 0.5, CanCollide: false }), cyl("Torneira", 0.25, 0.8, [-2.4, 2.6, -1.1], "#9ca3af", "Metal")] }),
  },
  mesa_redonda: {
    description: "mesa redonda de restaurante",
    build: (st) => ({ w: 3.4, d: 3.4, h: 3, parts: [cyl("Tampo", 3.4, 0.3, [0, 2.85, 0], st.wood.color, st.wood.material), cyl("Haste", 0.4, 2.7, [0, 1.35, 0], st.metal, "Metal"), cyl("Base", 1.8, 0.2, [0, 0.1, 0], st.metal, "Metal")] }),
  },
  tapete: {
    description: "tapete retangular (plano, decorativo)",
    build: (st, rng) => ({ w: 8, d: 5.6, h: 0.1, flat: true, parts: [box("Tapete", [8, 0.08, 5.6], [0, 0.05, 0], pick(rng, ["#9a3412", "#1e3a8a", "#065f46", "#6b21a8"]), "Fabric", { CanCollide: false }), box("Borda", [7.2, 0.1, 4.8], [0, 0.06, 0], st.accent, "Fabric", { CanCollide: false })] }),
  },
  planta_em_vaso: {
    description: "planta em vaso",
    build: (_st, rng) => ({ w: 1.6, d: 1.6, h: 3.8, parts: [cyl("Vaso", 1.4, 1.1, [0, 0.55, 0], "#b45309", "Concrete"), box("Terra", [1.1, 0.1, 1.1], [0, 1.1, 0], "#3f2d1e", "Ground"), ball("Folhas", 2.2, [0, 2.5, 0], pick(rng, ["#4a8f3c", "#3f7f34", "#5a9e45"]), "LeafyGrass")] }),
  },
  quadro: {
    description: "quadro na parede",
    build: (st, rng) => ({ w: 3.2, d: 0.3, h: 2.4, wall: true, flat: true, parts: [box("Moldura", [3.2, 2.4, 0.2], [0, 5, 0.1], st.wood.color, st.wood.material, { CanCollide: false }), box("Tela", [2.8, 2, 0.1], [0, 5, 0.22], pick(rng, ["#60a5fa", "#f59e0b", "#34d399", "#f472b6", "#a78bfa"]), "SmoothPlastic", { CanCollide: false })] }),
  },
  luminaria_de_chao: {
    description: "luminária de chão com luz",
    build: (st) => ({ w: 1.4, d: 1.4, h: 5.6, parts: [cyl("Base", 1.2, 0.2, [0, 0.1, 0], st.metal, "Metal"), cyl("Haste", 0.2, 4.6, [0, 2.5, 0], st.metal, "Metal"), lightNode("Cupula", [1.2, 1, 1.2], [0, 5.1, 0], "#fde68a", 20, 1.3)] }),
  },
  lustre: {
    description: "luminária de teto (acende)",
    build: () => ({ w: 2.4, d: 2.4, h: 0.5, flat: true, parts: [lightNode("Luz", [2.4, 0.3, 2.4], [0, 9.6, 0], "#fff1c9", 28, 1.6)] }),
  },
  caixa_de_brinquedos: {
    description: "caixa de brinquedos com cubos coloridos",
    build: (st, rng) => ({ w: 3, d: 2, h: 2.4, parts: [box("Caixa", [3, 1.4, 2], [0, 0.7, 0], st.accent), ...[0, 1, 2].map((i) => box(`Cubo${i + 1}`, [0.8, 0.8, 0.8], [-0.9 + i * 0.9, 1.8, (rng() - 0.5) * 0.6], pick(rng, ["#ef4444", "#facc15", "#3b82f6", "#22c55e"])))] }),
  },
};

function shadeHex(hex: string, factor: number): string {
  const n = parseInt(hex.slice(1), 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.min(255, Math.max(0, Math.round(v * factor))));
  return `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

export function furnitureNames(): string[] {
  return Object.keys(FURNITURE);
}
