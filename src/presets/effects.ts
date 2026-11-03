/**
 * Catálogo de efeitos visuais (studio_effect e kit efeitos). FONTE ÚNICA: este arquivo gera
 *  - os nós do studio_build (efeitos colocados no mapa), e
 *  - o `kits/efeitos/Catalogo.luau` usado em tempo de jogo (npm run gen-effects).
 *
 * Valores no formato JSON do studio_build: cor "#RRGGBB"; ColorSequence/NumberSequence como lista de [tempo, valor];
 * NumberRange [min, max]; Vector2/Vector3 como listas; Enum pelo nome. Os textos "$c1" e "$c2" são trocados pelas
 * cores pedidas (color e color2). Texturas só dos assets embutidos do Roblox (sparkles, smoke, fire) ou um ID do usuário.
 */

export const CATEGORIES = ["particulas", "aura", "trilha", "raio", "luz", "clima", "animacao", "tela", "interface"] as const;
export type Category = (typeof CATEGORIES)[number];

/** Onde o efeito vive: ponto (num lugar), corpo (aura em personagem), trilha (rastro), raio (entre dois pontos), alvo (no próprio objeto), area (clima), comportamento (tag + atributos) ou runtime (só pela API do kit). */
export const PLACEMENTS = ["ponto", "corpo", "trilha", "raio", "alvo", "area", "comportamento", "runtime"] as const;
export type Placement = (typeof PLACEMENTS)[number];

export const COMPONENT_CLASSES = ["ParticleEmitter", "Trail", "Beam", "PointLight", "SpotLight", "Highlight", "Fire", "Smoke", "Sparkles", "ForceField"] as const;
export type ComponentClass = (typeof COMPONENT_CLASSES)[number];

/** Tipo de cada propriedade usada, para converter os valores JSON em tipos do Roblox no kit (e validar o catálogo). */
export const PROP_TYPES: Record<ComponentClass, Record<string, string>> = {
  ParticleEmitter: {
    Texture: "string",
    Color: "ColorSequence",
    Size: "NumberSequence",
    Transparency: "NumberSequence",
    Squash: "NumberSequence",
    Lifetime: "NumberRange",
    Speed: "NumberRange",
    Rotation: "NumberRange",
    RotSpeed: "NumberRange",
    SpreadAngle: "Vector2",
    Acceleration: "Vector3",
    Rate: "number",
    Drag: "number",
    LightEmission: "number",
    LightInfluence: "number",
    ZOffset: "number",
    TimeScale: "number",
    Enabled: "boolean",
    LockedToPart: "boolean",
    EmissionDirection: "Enum.NormalId",
    Shape: "Enum.ParticleEmitterShape",
    ShapeStyle: "Enum.ParticleEmitterShapeStyle",
    ShapeInOut: "Enum.ParticleEmitterShapeInOut",
    Orientation: "Enum.ParticleOrientation",
  },
  Trail: {
    Texture: "string",
    Color: "ColorSequence",
    Transparency: "NumberSequence",
    WidthScale: "NumberSequence",
    Lifetime: "number",
    MinLength: "number",
    LightEmission: "number",
    LightInfluence: "number",
    FaceCamera: "boolean",
    Enabled: "boolean",
  },
  Beam: {
    Texture: "string",
    Color: "ColorSequence",
    Transparency: "NumberSequence",
    Width0: "number",
    Width1: "number",
    Segments: "number",
    CurveSize0: "number",
    CurveSize1: "number",
    TextureLength: "number",
    TextureSpeed: "number",
    LightEmission: "number",
    LightInfluence: "number",
    FaceCamera: "boolean",
  },
  PointLight: { Brightness: "number", Range: "number", Color: "Color3", Shadows: "boolean" },
  SpotLight: { Brightness: "number", Range: "number", Angle: "number", Color: "Color3", Shadows: "boolean" },
  Highlight: {
    FillColor: "Color3",
    OutlineColor: "Color3",
    FillTransparency: "number",
    OutlineTransparency: "number",
    DepthMode: "Enum.HighlightDepthMode",
  },
  Fire: { Color: "Color3", SecondaryColor: "Color3", Heat: "number", Size: "number" },
  Smoke: { Color: "Color3", Opacity: "number", RiseVelocity: "number", Size: "number" },
  Sparkles: { SparkleColor: "Color3" },
  ForceField: { Visible: "boolean" },
};

export interface Component {
  className: ComponentClass;
  name: string;
  properties: Record<string, unknown>;
  /** Propriedades multiplicadas por `scale`. */
  scaled?: string[];
  /** true = criado direto no alvo (Highlight, ForceField, Fire, Smoke, Sparkles), não em um Attachment. */
  onTarget?: boolean;
}

export interface EffectDef {
  category: Category;
  placement: Placement;
  description: string;
  color: string;
  color2?: string;
  components?: Component[];
  /** Efeito de rajada: no mapa vira repetido; em jogo (Efeitos.Tocar) emite `burst` partículas de uma vez. */
  oneShot?: boolean;
  burst?: number;
  /** Duração padrão, em segundos, de Efeitos.Tocar quando o efeito não é de rajada. */
  duration?: number;
  /** placement "comportamento": tag e atributos que o kit anima. */
  behavior?: { tag: string; attributes: Record<string, number | string | boolean>; note: string };
  /** placement "runtime": como chamar. */
  api?: string;
  /** placement "area": tamanho padrão da caixa [x, y, z] e altura acima do centro da câmera no clima. */
  area?: { size: [number, number, number]; height: number };
}

const SPARKLES = "rbxasset://textures/particles/sparkles_main.dds";
const SMOKE = "rbxasset://textures/particles/smoke_main.dds";
const FIRE = "rbxasset://textures/particles/fire_main.dds";

const SCALED = ["Size", "Speed", "Acceleration"];

function emitter(properties: Record<string, unknown>, name = "Particulas", extra: Partial<Component> = {}): Component {
  return {
    className: "ParticleEmitter",
    name,
    properties: {
      Texture: SPARKLES,
      Color: [
        [0, "$c1"],
        [1, "$c2"],
      ],
      Size: [
        [0, 1],
        [1, 0],
      ],
      Transparency: [
        [0, 0],
        [0.7, 0.3],
        [1, 1],
      ],
      Lifetime: [0.8, 1.4],
      Speed: [3, 6],
      SpreadAngle: [30, 30],
      Rate: 20,
      LightEmission: 0.5,
      LightInfluence: 0,
      ...properties,
    },
    scaled: SCALED,
    ...extra,
  };
}

function light(brightness: number, range: number, name = "Luz"): Component {
  return { className: "PointLight", name, properties: { Brightness: brightness, Range: range, Color: "$c1", Shadows: false }, scaled: ["Range"] };
}

function trail(properties: Record<string, unknown>): Component {
  return {
    className: "Trail",
    name: "Trilha",
    properties: {
      Color: [
        [0, "$c1"],
        [1, "$c2"],
      ],
      Transparency: [
        [0, 0.1],
        [1, 1],
      ],
      WidthScale: [
        [0, 1],
        [1, 0],
      ],
      Lifetime: 0.6,
      MinLength: 0.1,
      FaceCamera: true,
      LightEmission: 0.5,
      LightInfluence: 0,
      ...properties,
    },
    scaled: [],
  };
}

function beam(properties: Record<string, unknown>): Component {
  return {
    className: "Beam",
    name: "Raio",
    properties: {
      Color: [
        [0, "$c1"],
        [1, "$c2"],
      ],
      Width0: 0.6,
      Width1: 0.6,
      Segments: 12,
      FaceCamera: true,
      LightEmission: 1,
      LightInfluence: 0,
      Transparency: [
        [0, 0],
        [1, 0],
      ],
      ...properties,
    },
    scaled: ["Width0", "Width1", "CurveSize0", "CurveSize1"],
  };
}

/** Aura de corpo inteiro: emissor em volta do tronco (a peça-alvo é o HumanoidRootPart, ~2x2x1). */
function aura(color: string, color2: string, properties: Record<string, unknown>, description: string, withLight = true): EffectDef {
  return {
    category: "aura",
    placement: "corpo",
    description,
    color,
    color2,
    components: [
      emitter({
        Shape: "Cylinder",
        ShapeStyle: "Volume",
        EmissionDirection: "Top",
        Rate: 35,
        Speed: [2, 5],
        SpreadAngle: [10, 10],
        Lifetime: [1, 1.8],
        Size: [
          [0, 0.9],
          [1, 0],
        ],
        Acceleration: [0, 2, 0],
        ...properties,
      }),
      ...(withLight ? [light(1.5, 12)] : []),
    ],
  };
}

const RAINBOW = [
  [0, "#ef4444"],
  [0.2, "#f59e0b"],
  [0.4, "#84cc16"],
  [0.6, "#22d3ee"],
  [0.8, "#6366f1"],
  [1, "#d946ef"],
];

export const EFFECTS: Record<string, EffectDef> = {
  // ---------------------------------------------------------------- partículas (no lugar)
  fogo: {
    category: "particulas",
    placement: "ponto",
    description: "chama que sobe, com luz laranja (fogueira, tocha, braseiro)",
    color: "#ff9a1f",
    color2: "#d62700",
    components: [
      emitter(
        {
          Texture: FIRE,
          Rate: 40,
          Lifetime: [0.6, 1.2],
          Speed: [2, 4],
          SpreadAngle: [12, 12],
          Acceleration: [0, 6, 0],
          LightEmission: 1,
          Size: [
            [0, 2.5],
            [1, 0.2],
          ],
          Rotation: [0, 360],
          RotSpeed: [-40, 40],
        },
        "Chama",
      ),
      light(2, 16),
    ],
  },
  fumaca: {
    category: "particulas",
    placement: "ponto",
    description: "fumaça cinza que sobe e se espalha",
    color: "#9a9a9a",
    color2: "#4d4d4d",
    components: [
      emitter({
        Texture: SMOKE,
        Rate: 12,
        Lifetime: [3, 5],
        Speed: [2, 4],
        SpreadAngle: [15, 15],
        Acceleration: [0, 3, 0],
        LightEmission: 0,
        LightInfluence: 1,
        Size: [
          [0, 2],
          [1, 7],
        ],
        Transparency: [
          [0, 0.5],
          [1, 1],
        ],
        Rotation: [0, 360],
        RotSpeed: [-20, 20],
      }),
    ],
  },
  faiscas: {
    category: "particulas",
    placement: "ponto",
    description: "faíscas quentes que saltam e caem (solda, bigorna, fogueira)",
    color: "#ffe066",
    color2: "#ff7a00",
    components: [
      emitter({
        Rate: 30,
        Lifetime: [0.4, 0.9],
        Speed: [12, 22],
        SpreadAngle: [60, 60],
        Acceleration: [0, -35, 0],
        LightEmission: 1,
        Size: [
          [0, 0.5],
          [1, 0],
        ],
      }),
    ],
  },
  brilho: {
    category: "particulas",
    placement: "ponto",
    description: "brilhos suaves que piscam e flutuam (tesouro, item raro, magia leve)",
    color: "#fff3b0",
    color2: "#ffd166",
    components: [
      emitter({
        Rate: 15,
        Lifetime: [1, 2],
        Speed: [0.5, 2],
        SpreadAngle: [180, 180],
        Size: [
          [0, 0],
          [0.2, 0.9],
          [1, 0],
        ],
        Rotation: [0, 360],
        RotSpeed: [-60, 60],
        LightEmission: 1,
      }),
    ],
  },
  estrelas: {
    category: "particulas",
    placement: "ponto",
    description: "estrelas que sobem e caem (conquista, nível, recompensa)",
    color: "#ffe14d",
    color2: "#ffffff",
    oneShot: true,
    burst: 20,
    components: [
      emitter({
        Rate: 10,
        Lifetime: [1, 1.6],
        Speed: [8, 14],
        SpreadAngle: [180, 180],
        Acceleration: [0, -10, 0],
        Size: [
          [0, 1.2],
          [1, 0],
        ],
        Rotation: [0, 360],
        RotSpeed: [-180, 180],
        LightEmission: 1,
      }),
      light(2, 14),
    ],
  },
  magia: {
    category: "particulas",
    placement: "ponto",
    description: "energia mágica roxa e azul girando para cima (altar, feitiço, portal)",
    color: "#a855f7",
    color2: "#38bdf8",
    components: [
      emitter({
        Rate: 25,
        Lifetime: [1.2, 2],
        Speed: [1, 3],
        SpreadAngle: [25, 25],
        Acceleration: [0, 4, 0],
        Shape: "Cylinder",
        ShapeStyle: "Surface",
        Size: [
          [0, 0.4],
          [0.4, 1],
          [1, 0],
        ],
        LightEmission: 1,
        RotSpeed: [-120, 120],
      }),
      light(1.8, 14),
    ],
  },
  cura: {
    category: "particulas",
    placement: "ponto",
    description: "partículas verdes que sobem devagar (cura, regeneração, fonte de vida)",
    color: "#4ade80",
    color2: "#ecfccb",
    components: [
      emitter({
        Rate: 14,
        Lifetime: [1.5, 2.2],
        Speed: [2, 4],
        SpreadAngle: [8, 8],
        Acceleration: [0, 2, 0],
        Shape: "Cylinder",
        EmissionDirection: "Top",
        Size: [
          [0, 0.2],
          [0.3, 0.9],
          [1, 0],
        ],
        LightEmission: 1,
      }),
      light(1.5, 12),
    ],
  },
  veneno: {
    category: "particulas",
    placement: "ponto",
    description: "bolhas verde-roxas que sobem (veneno, pântano, poção)",
    color: "#84cc16",
    color2: "#7e22ce",
    components: [
      emitter({
        Rate: 10,
        Lifetime: [1.5, 2.5],
        Speed: [1, 3],
        SpreadAngle: [20, 20],
        Acceleration: [0, 2, 0],
        Size: [
          [0, 0.4],
          [1, 1.6],
        ],
        Transparency: [
          [0, 0.3],
          [1, 1],
        ],
        LightEmission: 0.6,
      }),
    ],
  },
  gelo: {
    category: "particulas",
    placement: "ponto",
    description: "cristais de gelo que flutuam e brilham (frio, magia de gelo)",
    color: "#bae6fd",
    color2: "#ffffff",
    components: [
      emitter({
        Rate: 18,
        Lifetime: [2, 3],
        Speed: [0.5, 2],
        SpreadAngle: [180, 180],
        Acceleration: [0, -1.5, 0],
        Size: [
          [0, 0.2],
          [0.3, 0.7],
          [1, 0],
        ],
        Rotation: [0, 360],
        RotSpeed: [-90, 90],
        LightEmission: 0.8,
      }),
    ],
  },
  explosao: {
    category: "particulas",
    placement: "ponto",
    description: "explosão com fogo, brasas e flash de luz (rajada; no mapa repete)",
    color: "#ffd24a",
    color2: "#c1121f",
    oneShot: true,
    burst: 40,
    components: [
      emitter(
        {
          Texture: FIRE,
          Rate: 20,
          Lifetime: [0.5, 1],
          Speed: [20, 40],
          SpreadAngle: [180, 180],
          Drag: 4,
          Size: [
            [0, 5],
            [1, 0.5],
          ],
          LightEmission: 1,
        },
        "Fogo",
      ),
      emitter(
        {
          Texture: SMOKE,
          Rate: 10,
          Lifetime: [1.5, 2.5],
          Speed: [6, 14],
          SpreadAngle: [180, 180],
          Drag: 3,
          Color: [
            [0, "#555555"],
            [1, "#222222"],
          ],
          Size: [
            [0, 3],
            [1, 9],
          ],
          Transparency: [
            [0, 0.4],
            [1, 1],
          ],
          LightEmission: 0,
        },
        "Fumaca",
      ),
      light(6, 28),
    ],
  },
  poeira: {
    category: "particulas",
    placement: "ponto",
    description: "nuvem de poeira baixa (passos, pouso, desabamento)",
    color: "#c9b79c",
    color2: "#8f7f66",
    oneShot: true,
    burst: 10,
    components: [
      emitter({
        Texture: SMOKE,
        Rate: 8,
        Lifetime: [1, 2],
        Speed: [3, 8],
        SpreadAngle: [90, 90],
        Acceleration: [0, 0.5, 0],
        LightEmission: 0,
        LightInfluence: 1,
        Size: [
          [0, 1],
          [1, 4],
        ],
        Transparency: [
          [0, 0.5],
          [1, 1],
        ],
      }),
    ],
  },
  bolhas: {
    category: "particulas",
    placement: "ponto",
    description: "bolhas claras que sobem (água, sabão, limpeza)",
    color: "#bde9ff",
    color2: "#ffffff",
    oneShot: true,
    burst: 12,
    components: [
      emitter({
        Rate: 10,
        Lifetime: [1.5, 3],
        Speed: [1, 3],
        SpreadAngle: [30, 30],
        Acceleration: [0, 2, 0],
        Size: [
          [0, 0.3],
          [1, 1.2],
        ],
        Transparency: [
          [0, 0.5],
          [1, 1],
        ],
        LightEmission: 0.3,
      }),
    ],
  },
  vapor: {
    category: "particulas",
    placement: "ponto",
    description: "vapor branco que sobe rápido (cano, geiser, panela)",
    color: "#ffffff",
    color2: "#d6e4ee",
    components: [
      emitter({
        Texture: SMOKE,
        Rate: 18,
        Lifetime: [1, 2],
        Speed: [6, 10],
        SpreadAngle: [8, 8],
        LightEmission: 0.2,
        LightInfluence: 0.5,
        Size: [
          [0, 1],
          [1, 5],
        ],
        Transparency: [
          [0, 0.4],
          [1, 1],
        ],
      }),
    ],
  },
  energia: {
    category: "particulas",
    placement: "ponto",
    description: "partículas sendo sugadas para o centro (carregando, núcleo, ataque)",
    color: "#22d3ee",
    color2: "#3b82f6",
    components: [
      emitter({
        Rate: 30,
        Lifetime: [0.8, 1.2],
        Speed: [-6, -3],
        SpreadAngle: [180, 180],
        Shape: "Sphere",
        ShapeStyle: "Surface",
        ShapeInOut: "Outward",
        Size: [
          [0, 0.7],
          [1, 0],
        ],
        LightEmission: 1,
      }),
      light(2.5, 14),
    ],
  },
  dano: {
    category: "particulas",
    placement: "ponto",
    description: "respingo vermelho ao tomar dano (rajada)",
    color: "#ef4444",
    color2: "#7f1d1d",
    oneShot: true,
    burst: 20,
    components: [
      emitter({
        Rate: 12,
        Lifetime: [0.4, 0.8],
        Speed: [8, 16],
        SpreadAngle: [90, 90],
        Acceleration: [0, -40, 0],
        Size: [
          [0, 0.7],
          [1, 0.1],
        ],
        LightEmission: 0.2,
      }),
    ],
  },
  moedas: {
    category: "particulas",
    placement: "ponto",
    description: "faíscas douradas que sobem e caem (moedas, ganho, loja; rajada)",
    color: "#ffd700",
    color2: "#ffb703",
    oneShot: true,
    burst: 15,
    components: [
      emitter({
        Rate: 10,
        Lifetime: [0.8, 1.4],
        Speed: [15, 25],
        SpreadAngle: [40, 40],
        Acceleration: [0, -50, 0],
        Size: [
          [0, 0.9],
          [1, 0.3],
        ],
        Rotation: [0, 360],
        RotSpeed: [-300, 300],
        LightEmission: 1,
      }),
    ],
  },
  confete: {
    category: "particulas",
    placement: "ponto",
    description: "confete colorido caindo (vitória, conquista; rajada)",
    color: "#facc15",
    color2: "#38bdf8",
    oneShot: true,
    burst: 60,
    components: [
      emitter({
        Rate: 30,
        Color: [
          [0, "#f87171"],
          [0.25, "#facc15"],
          [0.5, "#4ade80"],
          [0.75, "#38bdf8"],
          [1, "#c084fc"],
        ],
        Lifetime: [2, 3.5],
        Speed: [15, 35],
        SpreadAngle: [50, 50],
        Acceleration: [0, -25, 0],
        Drag: 2,
        Size: [
          [0, 0.6],
          [1, 0.6],
        ],
        Transparency: [
          [0, 0],
          [0.85, 0],
          [1, 1],
        ],
        Rotation: [0, 360],
        RotSpeed: [-400, 400],
        LightEmission: 0.2,
      }),
    ],
  },

  // ---------------------------------------------------------------- aura (corpo)
  aura_fogo: aura("#ff8a1f", "#d62700", { Texture: FIRE, LightEmission: 1, Size: [[0, 1.6], [1, 0]] }, "chamas em volta do corpo"),
  aura_gelo: aura("#bae6fd", "#ffffff", { Acceleration: [0, -1, 0], Rate: 28, Speed: [1, 3], SpreadAngle: [40, 40], LightEmission: 0.8 }, "cristais de gelo em volta do corpo"),
  aura_sombra: aura(
    "#2a0f4a",
    "#050505",
    { Texture: SMOKE, LightEmission: 0, LightInfluence: 0, Rate: 20, Size: [[0, 1.4], [1, 3]], Transparency: [[0, 0.4], [1, 1]], Lifetime: [1.5, 2.5] },
    "fumaça escura roxa em volta do corpo",
    false,
  ),
  aura_luz: aura("#fff6c2", "#ffd166", { LightEmission: 1, Rate: 40, Speed: [1, 3] }, "luz dourada subindo do corpo"),
  aura_eletrica: aura("#7dd3fc", "#ffffff", { Rate: 30, Lifetime: [0.2, 0.45], Speed: [6, 12], SpreadAngle: [180, 180], Acceleration: [0, 0, 0], Size: [[0, 0.8], [1, 0]], LightEmission: 1 }, "faíscas elétricas curtas em volta do corpo"),
  aura_arcoiris: aura("#ef4444", "#d946ef", { Color: RAINBOW, Rate: 45, LightEmission: 1, Size: [[0, 1], [1, 0]] }, "partículas em todas as cores do arco-íris", false),
  aura_ouro: aura("#ffd700", "#fff3b0", { LightEmission: 1, Rate: 30, Speed: [1, 3], RotSpeed: [-90, 90] }, "brilho dourado de poder (VIP, chefe, item lendário)"),

  // ---------------------------------------------------------------- trilha
  trilha_rastro: {
    category: "trilha",
    placement: "trilha",
    description: "rastro branco que some (corrida, espada, projétil)",
    color: "#ffffff",
    color2: "#cfe8ff",
    components: [trail({ Lifetime: 0.5 })],
  },
  trilha_neon: {
    category: "trilha",
    placement: "trilha",
    description: "rastro neon colorido que brilha",
    color: "#22d3ee",
    color2: "#d946ef",
    components: [trail({ Lifetime: 0.8, LightEmission: 1, Transparency: [[0, 0], [1, 1]] })],
  },
  trilha_fogo: {
    category: "trilha",
    placement: "trilha",
    description: "rastro de fogo (meteoro, espada flamejante, velocidade)",
    color: "#ffb703",
    color2: "#d00000",
    components: [trail({ Lifetime: 0.7, LightEmission: 1 })],
  },
  trilha_luz: {
    category: "trilha",
    placement: "trilha",
    description: "rastro largo de luz dourada",
    color: "#fff3b0",
    color2: "#ffd166",
    components: [trail({ Lifetime: 1, LightEmission: 1, WidthScale: [[0, 1.4], [1, 0]] })],
  },
  trilha_vento: {
    category: "trilha",
    placement: "trilha",
    description: "rastro fino e transparente de vento (corrida rápida, pulo)",
    color: "#ffffff",
    color2: "#dff3ff",
    components: [trail({ Lifetime: 0.35, Transparency: [[0, 0.5], [1, 1]], WidthScale: [[0, 0.6], [1, 0]], LightEmission: 0.2 })],
  },

  // ---------------------------------------------------------------- raio (entre dois pontos)
  raio_eletrico: {
    category: "raio",
    placement: "raio",
    description: "raio elétrico irregular entre dois pontos",
    color: "#a5f3fc",
    color2: "#ffffff",
    duration: 0.6,
    components: [beam({ Width0: 0.7, Width1: 0.7, Segments: 20, CurveSize0: 2.5, CurveSize1: -2.5 })],
  },
  laser: {
    category: "raio",
    placement: "raio",
    description: "laser reto e fino entre dois pontos",
    color: "#ff2e2e",
    color2: "#ff9a9a",
    duration: 1,
    components: [beam({ Width0: 0.3, Width1: 0.3, Segments: 1 })],
  },
  corrente_de_energia: {
    category: "raio",
    placement: "raio",
    description: "feixe grosso e ondulado de energia (ligação, canalização, cura em alvo)",
    color: "#a855f7",
    color2: "#38bdf8",
    duration: 2,
    components: [beam({ Width0: 1.6, Width1: 1.6, Segments: 24, CurveSize0: 4, CurveSize1: -4, TextureSpeed: 1 })],
  },

  // ---------------------------------------------------------------- luz
  brilho_de_luz: {
    category: "luz",
    placement: "ponto",
    description: "luz suave colorida (lampião, cristal, janela acesa)",
    color: "#ffd9a0",
    components: [light(2.5, 22)],
  },
  contorno: {
    category: "luz",
    placement: "alvo",
    description: "contorno colorido ao redor do objeto ou personagem (Highlight; item interativo, inimigo, tesouro)",
    color: "#ffe14d",
    color2: "#ffffff",
    components: [
      {
        className: "Highlight",
        name: "Contorno",
        onTarget: true,
        properties: { FillColor: "$c1", OutlineColor: "$c2", FillTransparency: 0.85, OutlineTransparency: 0, DepthMode: "Occluded" },
      },
    ],
  },
  escudo: {
    category: "luz",
    placement: "alvo",
    description: "campo de força brilhante no objeto (escudo, proteção, invencibilidade)",
    color: "#38bdf8",
    components: [{ className: "ForceField", name: "Escudo", onTarget: true, properties: { Visible: true } }],
  },

  // ---------------------------------------------------------------- clima (área)
  chuva: {
    category: "clima",
    placement: "area",
    description: "chuva sobre uma região (ou seguindo a câmera pelo kit)",
    color: "#bcd7f0",
    color2: "#8fb6dc",
    area: { size: [90, 1, 90], height: 45 },
    components: [
      emitter({
        Rate: 350,
        Lifetime: [1.2, 1.6],
        Speed: [60, 80],
        SpreadAngle: [3, 3],
        Shape: "Box",
        EmissionDirection: "Bottom",
        Orientation: "VelocityParallel",
        Size: [[0, 0.5], [1, 0.5]],
        Transparency: [[0, 0.45], [1, 0.45]],
        LightEmission: 0.3,
        LightInfluence: 1,
      }),
    ],
  },
  neve: {
    category: "clima",
    placement: "area",
    description: "neve caindo devagar",
    color: "#ffffff",
    color2: "#e6f0ff",
    area: { size: [90, 1, 90], height: 45 },
    components: [
      emitter({
        Rate: 140,
        Lifetime: [8, 12],
        Speed: [4, 8],
        SpreadAngle: [12, 12],
        Shape: "Box",
        EmissionDirection: "Bottom",
        Acceleration: [2, 0, 1],
        Size: [[0, 0.5], [1, 0.5]],
        Transparency: [[0, 0.1], [1, 0.1]],
        LightEmission: 0.4,
        LightInfluence: 1,
        Rotation: [0, 360],
        RotSpeed: [-30, 30],
      }),
    ],
  },
  neblina: {
    category: "clima",
    placement: "area",
    description: "neblina baixa e espessa (use junto com o preset de iluminação neblina)",
    color: "#e3ecf3",
    color2: "#cbd6df",
    area: { size: [90, 4, 90], height: 6 },
    components: [
      emitter({
        Texture: SMOKE,
        Rate: 5,
        Lifetime: [9, 13],
        Speed: [0.5, 1.5],
        SpreadAngle: [180, 180],
        Shape: "Box",
        Size: [[0, 25], [1, 40]],
        Transparency: [[0, 1], [0.3, 0.78], [1, 1]],
        LightEmission: 0,
        LightInfluence: 1,
      }),
    ],
  },
  folhas: {
    category: "clima",
    placement: "area",
    description: "folhas caindo e girando ao vento (floresta, outono)",
    color: "#7c9a2d",
    color2: "#b45309",
    area: { size: [80, 1, 80], height: 35 },
    components: [
      emitter({
        Rate: 18,
        Lifetime: [6, 9],
        Speed: [3, 6],
        SpreadAngle: [20, 20],
        Shape: "Box",
        EmissionDirection: "Bottom",
        Acceleration: [4, -1, 2],
        Size: [[0, 0.9], [1, 0.9]],
        Transparency: [[0, 0], [1, 0]],
        Rotation: [0, 360],
        RotSpeed: [-220, 220],
        LightEmission: 0,
        LightInfluence: 1,
      }),
    ],
  },
  vagalumes: {
    category: "clima",
    placement: "area",
    description: "vaga-lumes brilhando perto do chão (noite, floresta, pântano)",
    color: "#d9f99d",
    color2: "#facc15",
    area: { size: [60, 6, 60], height: 4 },
    components: [
      emitter({
        Rate: 12,
        Lifetime: [4, 7],
        Speed: [1, 3],
        SpreadAngle: [180, 180],
        Shape: "Box",
        Size: [[0, 0], [0.2, 0.6], [0.8, 0.6], [1, 0]],
        LightEmission: 1,
      }),
    ],
  },
  poeira_no_ar: {
    category: "clima",
    placement: "area",
    description: "partículas de poeira flutuando em raios de luz (ruínas, celeiro, caverna)",
    color: "#f1e6cf",
    color2: "#d8c8a6",
    area: { size: [60, 12, 60], height: 6 },
    components: [
      emitter({
        Rate: 25,
        Lifetime: [6, 10],
        Speed: [0.3, 1],
        SpreadAngle: [180, 180],
        Shape: "Box",
        Size: [[0, 0.18], [1, 0.18]],
        Transparency: [[0, 1], [0.2, 0.5], [0.8, 0.5], [1, 1]],
        LightEmission: 0.3,
      }),
    ],
  },
  cinzas: {
    category: "clima",
    placement: "area",
    description: "cinzas cinzentas caindo (vulcão, incêndio, mundo sombrio)",
    color: "#8a8a8a",
    color2: "#3b3b3b",
    area: { size: [80, 1, 80], height: 40 },
    components: [
      emitter({
        Rate: 60,
        Lifetime: [7, 10],
        Speed: [3, 6],
        SpreadAngle: [15, 15],
        Shape: "Box",
        EmissionDirection: "Bottom",
        Acceleration: [3, 0, 1],
        Size: [[0, 0.5], [1, 0.3]],
        Transparency: [[0, 0.2], [1, 0.6]],
        LightEmission: 0,
        LightInfluence: 1,
        Rotation: [0, 360],
        RotSpeed: [-60, 60],
      }),
    ],
  },

  // ---------------------------------------------------------------- animação por tag (comportamento)
  girar: {
    category: "animacao",
    placement: "comportamento",
    description: "gira o objeto continuamente (moeda, ventilador, item coletável)",
    color: "#ffffff",
    behavior: { tag: "Girar", attributes: { Velocidade: 90, Eixo: "Y" }, note: "@Velocidade em graus por segundo, @Eixo X, Y ou Z" },
  },
  flutuar: {
    category: "animacao",
    placement: "comportamento",
    description: "sobe e desce suavemente (item flutuante, plataforma, cristal)",
    color: "#ffffff",
    behavior: { tag: "Flutuar", attributes: { Altura: 2, Velocidade: 1 }, note: "@Altura em studs, @Velocidade em ciclos por segundo" },
  },
  pulsar: {
    category: "animacao",
    placement: "comportamento",
    description: "cresce e encolhe em ritmo (coração, botão, núcleo de energia)",
    color: "#ffffff",
    behavior: { tag: "Pulsar", attributes: { Escala: 1.15, Velocidade: 1.5 }, note: "@Escala é o tamanho máximo (1 = normal), @Velocidade em ciclos por segundo" },
  },
  balancar: {
    category: "animacao",
    placement: "comportamento",
    description: "balança de um lado para o outro (placa, lanterna, pêndulo)",
    color: "#ffffff",
    behavior: { tag: "Balancar", attributes: { Angulo: 8, Velocidade: 0.8 }, note: "@Angulo máximo em graus, @Velocidade em ciclos por segundo" },
  },
  brilho_pulsante: {
    category: "animacao",
    placement: "comportamento",
    description: "o brilho (luz e transparência neon) sobe e desce (cristal, portal, lâmpada)",
    color: "#ffffff",
    behavior: { tag: "BrilhoPulsante", attributes: { Velocidade: 1.5 }, note: "afeta PointLight/SpotLight filhos e a transparência de peças Neon" },
  },

  // ---------------------------------------------------------------- tela e interface (só pela API do kit, no cliente)
  flash: { category: "tela", placement: "runtime", description: "clarão que cobre a tela e some", color: "#ffffff", api: "Efeitos.Tela.Flash(cor?, tempo?)" },
  vinheta: { category: "tela", placement: "runtime", description: "bordas da tela avermelhadas (dano, perigo)", color: "#b91c1c", api: "Efeitos.Tela.Vinheta(cor?, tempo?)" },
  tremer: { category: "tela", placement: "runtime", description: "tremor de câmera (explosão, pouso, golpe forte)", color: "#ffffff", api: "Efeitos.Tela.Tremer(força?, tempo?)" },
  borrar: { category: "tela", placement: "runtime", description: "desfoque que aparece e some (atordoado, transição, pausa)", color: "#ffffff", api: "Efeitos.Tela.Borrar(força?, tempo?)" },
  transicao: { category: "tela", placement: "runtime", description: "escurece a tela, executa uma função no meio e clareia (teleporte, troca de fase)", color: "#000000", api: "Efeitos.Tela.Transicao(cor?, tempo?, noMeio?)" },
  nivel_acima: { category: "tela", placement: "runtime", description: "brilho dourado + estrelas no jogador (subir de nível, conquista)", color: "#ffd24a", api: "Efeitos.Tela.NivelAcima()" },
  confete_ui: { category: "interface", placement: "runtime", description: "confete caindo na interface (vitória, recompensa)", color: "#facc15", api: "Efeitos.Interface.Confete(quantidade?)" },
  brilho_botao: { category: "interface", placement: "runtime", description: "faixa de luz passando por um botão ou quadro", color: "#ffffff", api: "Efeitos.Interface.Brilho(guiObject, cor?)" },
  numero_flutuante: { category: "interface", placement: "runtime", description: "número ou texto flutuando e sumindo no mundo (dano, ganho de moedas); funciona no servidor e no cliente", color: "#ffffff", api: "Efeitos.Numero(posiçãoOuPeça, texto, cor?)" },
  aviso: { category: "interface", placement: "runtime", description: "aviso no topo da tela que entra e sai (nova área, bônus)", color: "#ffffff", api: "Efeitos.Interface.Aviso(texto, cor?)" },
  onda_de_choque: { category: "particulas", placement: "runtime", description: "anel neon que se expande e some (impacto, pouso, renascimento)", color: "#7dd3fc", api: "Efeitos.Anel(posiçãoOuPeça, cor?, raio?)" },
};

export function effectNames(): string[] {
  return Object.keys(EFFECTS);
}
