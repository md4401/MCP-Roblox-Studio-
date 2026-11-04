import type { BuildNode } from "./kits.js";
import type { PlaceRequest } from "./prefabs.js";
import type { DocSection, Role } from "./project/store.js";

/**
 * Templates de jogo por gênero: kits + mapa base + iluminação + documentos + tarefas iniciais.
 * O objetivo é a IA começar de um núcleo jogável, não do zero.
 */

export interface TemplateTask {
  key: string;
  title: string;
  role: Role;
  description: string;
  dependsOn?: string[];
}

export interface GameTemplate {
  title: string;
  genre: string;
  description: string;
  lighting: string;
  kits: { name: string; options?: Record<string, string | number | boolean> }[];
  terrain?: Record<string, unknown>[];
  world: { parent: string; nodes: BuildNode[] }[];
  prefabs: (Partial<PlaceRequest> & { name: string; position: [number, number, number]; parent?: string })[];
  docs: Partial<Record<DocSection, string>>;
  tasks: TemplateTask[];
}

type Vec = [number, number, number];

const part = (name: string, size: Vec, position: Vec, props: Record<string, unknown> = {}, className = "Part"): BuildNode => ({
  className,
  name,
  properties: { Anchored: true, Size: size, Position: position, ...props },
});

const spawn = (name: string, position: Vec, props: Record<string, unknown> = {}): BuildNode =>
  part(name, [12, 1, 12], position, { Neutral: true, Duration: 0, Material: "SmoothPlastic", Color: "#4caf50", ...props }, "SpawnLocation");

/**
 * Personagem simples de blocos (HumanoidRootPart + tronco + cabeça, soldados) que o Humanoid consegue mover.
 * As soldas usam caminhos absolutos: o studio_build resolve referências a peças criadas no mesmo build no fim.
 */
export function blockCharacter(
  path: string,
  name: string,
  position: Vec,
  opts: { color: string; anchored: boolean; tags?: string[]; attributes?: Record<string, unknown>; health?: number },
): BuildNode {
  const [x, y, z] = position;
  const full = `${path}/${name}`;
  const loose = { Anchored: opts.anchored };
  const attributes = Object.fromEntries(Object.entries(opts.attributes ?? {}).map(([k, v]) => [`@${k}`, v]));
  return {
    className: "Model",
    name,
    properties: { PrimaryPart: "./HumanoidRootPart", ...(opts.tags ? { $tags: opts.tags } : {}), ...attributes },
    children: [
      part("HumanoidRootPart", [2, 2, 1], [x, y + 3, z], { ...loose, Transparency: 1, CanCollide: false }),
      part("Tronco", [2, 2, 1], [x, y + 3, z], { ...loose, Color: opts.color }),
      part("Head", [1.6, 1.2, 1.2], [x, y + 4.6, z], { ...loose, Color: "#f2c9a0" }),
      { className: "WeldConstraint", name: "SoldaTronco", properties: { Part0: `${full}/HumanoidRootPart`, Part1: `${full}/Tronco` } },
      { className: "WeldConstraint", name: "SoldaCabeca", properties: { Part0: `${full}/Tronco`, Part1: `${full}/Head` } },
      {
        className: "Humanoid",
        name: "Humanoid",
        properties: { RigType: "R15", HipHeight: 2, MaxHealth: opts.health ?? 100, Health: opts.health ?? 100, DisplayName: name },
      },
    ],
  };
}

// ---------------------------------------------------------------- obby
/**
 * Vão máximo (de borda a borda) que um personagem padrão (WalkSpeed 16, JumpHeight 7,2) atravessa com folga:
 * no ar ele anda ~8,7 studs no plano e ~7,8 subindo 2,5. Os saltos do percurso ficam abaixo disso.
 */
export const OBBY_MAX_GAP = { rising: 6, flat: 8 } as const;

function obbyCourse(): BuildNode[] {
  const nodes: BuildNode[] = [spawn("Inicio", [0, 0.5, 0])];
  let x = 0;
  let y = 1;
  let prevHalf = 6; // metade do SpawnLocation (12 de lado)
  const colors = ["#2196f3", "#9c27b0", "#ff9800", "#00bcd4"];
  for (let i = 1; i <= 15; i++) {
    const rising = i % 4 !== 0;
    const isCheckpoint = i % 5 === 0;
    const half = isCheckpoint ? 5 : 3;
    // Dificuldade sobe aos poucos dentro de cada trio: 4, 5, 6 subindo; 6, 7, 8 no plano.
    const gap = (rising ? OBBY_MAX_GAP.rising - 2 : OBBY_MAX_GAP.flat - 2) + (i % 3);
    const prevEdge = x + prevHalf;
    const prevY = y;
    x = prevEdge + gap + half;
    if (rising) y += 2.5;
    const props: Record<string, unknown> = { Material: "SmoothPlastic", Color: isCheckpoint ? "#4caf50" : colors[i % colors.length] };
    if (isCheckpoint) Object.assign(props, { $tags: ["Checkpoint"], "@Ordem": i / 5 });
    nodes.push(part(isCheckpoint ? `Checkpoint${i / 5}` : `Plataforma${i}`, [half * 2, 1, half * 2], [x, y, 0], props));
    if (i % 4 === 2) {
      // Lava embaixo do vão: quem cai, recomeça do último checkpoint.
      nodes.push(part(`Lava${i}`, [gap + 2, 0.6, 14], [prevEdge + gap / 2, Math.min(prevY, y) - 4, 0], { Material: "Neon", Color: "#ff3d00", $tags: ["Lava"] }));
    }
    prevHalf = half;
  }
  return nodes;
}

const LAVA_SCRIPT = `-- Peças com a tag "Lava" eliminam quem encostar.
local CollectionService = game:GetService("CollectionService")

local function setup(part: Instance)
	if not part:IsA("BasePart") or not part:IsDescendantOf(workspace) then
		return
	end
	part.Touched:Connect(function(hit)
		local humanoid = hit.Parent and hit.Parent:FindFirstChildOfClass("Humanoid")
		if humanoid then
			humanoid.Health = 0
		end
	end)
end

for _, part in CollectionService:GetTagged("Lava") do
	setup(part)
end
CollectionService:GetInstanceAddedSignal("Lava"):Connect(setup)
`;

// ---------------------------------------------------------------- simulador
const SELL_SCRIPT = `-- Ponto de venda: tocar na peça com a tag "PontoDeVenda" troca toda a madeira por moedas.
local CollectionService = game:GetService("CollectionService")
local Players = game:GetService("Players")
local ServerScriptService = game:GetService("ServerScriptService")

local Inventory = require(ServerScriptService.Inventario.Inventory)
local Currency = require(ServerScriptService.Moedas.Currency)

local PRICE_PER_ITEM = 5
local ITEM = "madeira"
local cooldown: { [Player]: number } = {}

local function setup(part: Instance)
	if not part:IsA("BasePart") or not part:IsDescendantOf(workspace) then
		return
	end
	part.Touched:Connect(function(hit)
		local player = Players:GetPlayerFromCharacter(hit.Parent)
		if not player or (cooldown[player] or 0) > os.clock() then
			return
		end
		cooldown[player] = os.clock() + 1
		local count = Inventory.Count(player, ITEM)
		if count > 0 and Inventory.Remove(player, ITEM, count) then
			Currency.Add(player, count * PRICE_PER_ITEM)
		end
	end)
end

for _, part in CollectionService:GetTagged("PontoDeVenda") do
	setup(part)
end
CollectionService:GetInstanceAddedSignal("PontoDeVenda"):Connect(setup)
Players.PlayerRemoving:Connect(function(player)
	cooldown[player] = nil
end)
`;

function pickups(count: number, center: Vec, radius: number): BuildNode[] {
  const nodes: BuildNode[] = [];
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2;
    const dist = radius * (0.5 + ((i * 37) % 10) / 20);
    nodes.push(
      part(`Madeira${i + 1}`, [2, 2, 2], [Math.round(center[0] + Math.cos(angle) * dist), center[1] + 1, Math.round(center[2] + Math.sin(angle) * dist)], {
        Material: "WoodPlanks",
        Color: "#a0743f",
        $tags: ["Coletavel"],
        "@Item": "madeira",
        "@Quantidade": 1,
      }),
    );
  }
  return nodes;
}

// ---------------------------------------------------------------- rpg
function goblins(): BuildNode[] {
  const out: BuildNode[] = [];
  for (let i = 0; i < 4; i++) {
    out.push(
      blockCharacter("Workspace/RPG/Inimigos", `Goblin${i + 1}`, [120 + (i % 2) * 12, 4, -20 + i * 14], {
        color: "#5b8c2a",
        anchored: false,
        tags: ["Inimigo"],
        attributes: { Tipo: "Goblin", XP: 20, Recompensa: 5, Dano: 8 },
        health: 60,
      }),
    );
  }
  return out;
}

// ---------------------------------------------------------------- arena
function arena(): BuildNode[] {
  const nodes: BuildNode[] = [part("Chao", [120, 2, 120], [0, 50, 300], { Material: "Concrete", Color: "#37474f" })];
  const wall = { Material: "Concrete", Color: "#263238" };
  nodes.push(part("ParedeN", [120, 12, 2], [0, 57, 241], wall), part("ParedeS", [120, 12, 2], [0, 57, 359], wall));
  nodes.push(part("ParedeL", [2, 12, 120], [59, 57, 300], wall), part("ParedeO", [2, 12, 120], [-59, 57, 300], wall));
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2;
    nodes.push(
      part(`Spawn${i + 1}`, [6, 1, 6], [Math.round(Math.cos(angle) * 45), 51.5, Math.round(300 + Math.sin(angle) * 45)], {
        Material: "Neon",
        Color: "#ff2bd6",
        Transparency: 0.5,
        CanCollide: false,
        $tags: ["ArenaSpawn"],
      }),
    );
  }
  for (let i = 0; i < 6; i++) {
    nodes.push(part(`Cobertura${i + 1}`, [8, 6, 2], [-30 + i * 12, 54, 300 + (i % 2 ? 15 : -15)], { Material: "Metal", Color: "#455a64" }));
  }
  return nodes;
}

// ---------------------------------------------------------------- roube
/** Peça posicionada no referencial de uma base girada `ry` graus em torno de Y, com origem `origin`. */
function rotated(name: string, size: Vec, local: Vec, origin: Vec, ry: number, props: Record<string, unknown> = {}): BuildNode {
  const rad = (ry * Math.PI) / 180;
  const [lx, ly, lz] = local;
  const x = origin[0] + Math.cos(rad) * lx + Math.sin(rad) * lz;
  const z = origin[2] - Math.sin(rad) * lx + Math.cos(rad) * lz;
  const r = (n: number) => Math.round(n * 100) / 100;
  return { className: "Part", name, properties: { Anchored: true, Size: size, CFrame: [r(x), r(origin[1] + ly), r(z), 0, r(ry), 0], ...props } };
}

/** Base do kit Roubo: piso, paredes, porta laser, 8 vagas, piso de entrega, botão de trancar e placa. Frente (-Z local) voltada ao centro. */
function stealBase(index: number, origin: Vec, ry: number): BuildNode {
  const wall = { Material: "Brick", Color: "#8d6e63" };
  const P = (name: string, size: Vec, local: Vec, props: Record<string, unknown> = {}) => rotated(name, size, local, origin, ry, props);
  const children: BuildNode[] = [
    P("Piso", [36, 1, 30], [0, 0.5, 0], { Material: "WoodPlanks", Color: "#c8a165" }),
    P("ParedeFundo", [36, 10, 1], [0, 6, 15], wall),
    P("ParedeEsquerda", [1, 10, 30], [-18, 6, 0], wall),
    P("ParedeDireita", [1, 10, 30], [18, 6, 0], wall),
    P("FrenteEsquerda", [11, 10, 1], [-12.5, 6, -15], wall),
    P("FrenteDireita", [11, 10, 1], [12.5, 6, -15], wall),
    P("Porta", [14, 10, 1], [0, 6, -15], { Material: "Neon", Color: "#ff1744", Transparency: 0.85, CanCollide: false, $tags: ["PortaBase"] }),
    P("Entrega", [10, 0.4, 6], [0, 1.2, -10], { Material: "Neon", Color: "#00e676", Transparency: 0.4, $tags: ["EntregaBase"] }),
    P("Trava", [2, 2, 2], [-15, 2, -12], { Material: "Neon", Color: "#ffd600", $tags: ["TravaBase"] }),
    P("Placa", [10, 3, 0.6], [0, 13, 15], { Material: "SmoothPlastic", Color: "#263238", $tags: ["PlacaBase"] }),
  ];
  for (let i = 0; i < 8; i++) {
    const col = i % 4;
    const row = Math.floor(i / 4);
    children.push(P(`Vaga${i + 1}`, [4, 1, 4], [-10.5 + col * 7, 1.5, 3 + row * 7], { Material: "Marble", Color: "#eceff1", $tags: ["SlotRoubo"] }));
  }
  return { className: "Model", name: `Base${index}`, properties: { $tags: ["BaseRoubo"] }, children };
}

function stealBases(count: number, radius: number): BuildNode[] {
  const out: BuildNode[] = [];
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2;
    const origin: Vec = [Math.round(Math.cos(a) * radius), 0, Math.round(Math.sin(a) * radius)];
    out.push(stealBase(i + 1, origin, Math.round(90 - (a * 180) / Math.PI)));
  }
  return out;
}

// ---------------------------------------------------------------- corte
function goldOres(count: number, center: Vec, radius: number): BuildNode[] {
  const out: BuildNode[] = [];
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2;
    out.push(
      part(`Ouro${i + 1}`, [3, 3, 3], [Math.round(center[0] + Math.cos(a) * radius), 1.5, Math.round(center[2] + Math.sin(a) * radius)], {
        Material: "Neon",
        Color: "#ffc400",
        $tags: ["Recurso"],
        "@Recurso": "ouro",
        "@Vida": 20,
        "@Quantidade": 1,
        "@Reaparece": 40,
      }),
    );
  }
  return out;
}

const egg = (name: string, eggId: string, position: Vec, color: string): BuildNode =>
  part(name, [4, 5, 4], position, { Shape: "Ball", Material: "SmoothPlastic", Color: color, $tags: ["OvoPet"], "@Ovo": eggId });

// ---------------------------------------------------------------- limpe
/** Casa com 3 cômodos em fila (zonas 1..3), barreiras entre eles e manchas de sujeira. */
function cleaningHouse(): BuildNode[] {
  const rooms = [
    { name: "Sala", meta: 6, dirt: 100, coins: 5, color: "#6d4c41" },
    { name: "Cozinha", meta: 8, dirt: 160, coins: 10, color: "#558b2f" },
    { name: "Quarto", meta: 0, dirt: 250, coins: 20, color: "#455a64" },
  ];
  const wall = { Material: "SmoothPlastic", Color: "#eeeeee" };
  const out: BuildNode[] = [];
  rooms.forEach((room, index) => {
    const cx = index * 44;
    const children: BuildNode[] = [
      part("Piso", [40, 1, 40], [cx, 0.5, 0], { Material: "WoodPlanks", Color: "#d7ccc8" }),
      part("ParedeNorte", [44, 12, 1], [cx, 7, 20.5], wall),
      part("ParedeSul", [44, 12, 1], [cx, 7, -20.5], wall),
      part("ParedeLesteA", [1, 12, 16], [cx + 21.5, 7, 12], wall),
      part("ParedeLesteB", [1, 12, 16], [cx + 21.5, 7, -12], wall),
    ];
    if (index === 0) {
      children.push(part("EntradaA", [1, 12, 16], [cx - 21.5, 7, 12], wall), part("EntradaB", [1, 12, 16], [cx - 21.5, 7, -12], wall));
    }
    if (index < rooms.length - 1) {
      children.push(
        part("Barreira", [1, 12, 8], [cx + 21.5, 7, 0], {
          Material: "Neon",
          Color: "#ff5252",
          Transparency: 0.5,
          $tags: ["BarreiraZona"],
          "@Zona": index + 2,
        }),
      );
    } else {
      children.push(part("ParedeFim", [1, 12, 8], [cx + 21.5, 7, 0], wall));
    }
    for (let i = 0; i < 10; i++) {
      const sx = cx - 15 + ((i * 7) % 30);
      const sz = -15 + ((i * 13) % 30);
      const size = 3 + (i % 3);
      children.push(
        part(`Mancha${i + 1}`, [size, 0.1, size], [sx, 1.06, sz], {
          Material: "Slate",
          Color: room.color,
          CanCollide: false,
          CastShadow: false,
          $tags: ["Sujeira"],
          "@Sujeira": room.dirt,
          "@Moedas": room.coins,
        }),
      );
    }
    const props: Record<string, unknown> = { $tags: ["ZonaLimpeza"], "@Ordem": index + 1 };
    if (room.meta) props["@Meta"] = room.meta;
    out.push({ className: "Model", name: `Zona${index + 1}${room.name}`, properties: props, children });
  });
  return out;
}

export const TEMPLATES: Record<string, GameTemplate> = {
  obby: {
    title: "Obby",
    genre: "obby",
    description: "Percurso de obstáculos com plataformas, lava e checkpoints que salvam o progresso.",
    lighting: "dia",
    kits: [{ name: "checkpoints" }],
    world: [
      { parent: "Workspace", nodes: [{ className: "Folder", name: "Obby", children: obbyCourse() }] },
      {
        parent: "ServerScriptService",
        nodes: [{ className: "Folder", name: "Obby", children: [{ className: "Script", name: "LavaServer", source: LAVA_SCRIPT }] }],
      },
    ],
    prefabs: [{ name: "arvore", position: [-20, 0, 0], count: 6, radius: 25, seed: 4 }],
    docs: {
      design:
        "## Obby\nLoop: pular de plataforma em plataforma, evitar lava e alcançar o fim. Checkpoints salvam o estágio (kit checkpoints).\n" +
        "Progressão: seções com dificuldade crescente; estágio no placar.",
      world:
        "- Percurso em `Workspace/Obby` (Inicio = SpawnLocation, Plataforma*, Checkpoint1..3 com tag `Checkpoint` e `@Ordem`).\n" +
        "- Lava: peças com a tag `Lava` (eliminam ao tocar).",
      systems: "- `ServerScriptService/Obby/LavaServer`: tag `Lava` zera a vida.\n- Checkpoints: kit `checkpoints`.",
      ui: "- Placar mostra o estágio (kit). Sugestão: HUD com tempo e estágio.",
    },
    tasks: [
      { key: "secoes", title: "Criar 3 seções temáticas com dificuldade crescente", role: "world", description: "Estender Workspace/Obby após o Checkpoint3 com novos obstáculos (plataformas móveis, saltos longos). Novos checkpoints com @Ordem 4+." },
      { key: "moveis", title: "Plataformas móveis e que somem", role: "programmer", description: "Script com TweenService para peças com tag Movel e Some.", dependsOn: ["secoes"] },
      { key: "hud", title: "HUD com estágio e cronômetro", role: "ui", description: "Ler leaderstats/Estágio; cronômetro local reinicia ao renascer." },
      { key: "teste", title: "Testar o percurso inteiro", role: "tester", description: "Playtest: tocar cada checkpoint, verificar estágio salvo e lava.", dependsOn: ["secoes", "moveis", "hud"] },
    ],
  },

  simulador: {
    title: "Simulador de coleta",
    genre: "simulador",
    description: "Colete madeira, venda por moedas e compre melhorias na loja.",
    lighting: "dia",
    kits: [{ name: "moedas" }, { name: "inventario" }, { name: "loja" }],
    world: [
      {
        parent: "Workspace",
        nodes: [
          {
            className: "Folder",
            name: "Simulador",
            children: [
              spawn("Spawn", [0, 0.5, 0]),
              part("Chao", [200, 1, 200], [0, -0.5, 0], { Material: "Grass", Color: "#5a9e45" }),
              part("PontoDeVenda", [10, 1, 10], [25, 0.5, 0], { Material: "Neon", Color: "#ffd600", $tags: ["PontoDeVenda"] }),
              ...pickups(16, [-40, 0, 0], 30),
            ],
          },
        ],
      },
      {
        parent: "ServerScriptService",
        nodes: [{ className: "Folder", name: "Simulador", children: [{ className: "Script", name: "VendaServer", source: SELL_SCRIPT }] }],
      },
    ],
    prefabs: [
      { name: "arvore", position: [-40, 0, 0], count: 10, radius: 45, seed: 7 },
      { name: "caixote", position: [25, 0, 12] },
    ],
    docs: {
      design:
        "## Simulador de coleta\nLoop: coletar madeira (coletáveis) -> vender no ponto amarelo (5 moedas cada) -> comprar melhorias na loja.\n" +
        "Economia: fontes = venda; drenos = loja. Próximo passo: melhorias que aumentam a coleta.",
      world: "- `Workspace/Simulador`: Spawn, Chao, PontoDeVenda (tag `PontoDeVenda`), Madeira* (tag `Coletavel`, `@Item` madeira).",
      systems:
        "- `ServerScriptService/Simulador/VendaServer`: troca madeira por moedas ao tocar no ponto de venda.\n- Kits: moedas, inventario, loja.",
      ui: "- Inventário (tecla I) e placar de moedas pelos kits. Falta: interface da loja.",
    },
    tasks: [
      { key: "loja-ui", title: "Interface da loja", role: "ui", description: "Tela que lê ReplicatedStorage/Loja/Catalog e chama Comprar." },
      { key: "melhorias", title: "Melhorias que aumentam a coleta", role: "programmer", description: "Itens da loja que multiplicam a quantidade coletada (atributo no jogador)." },
      { key: "areas", title: "Novas áreas desbloqueáveis", role: "world", description: "Áreas com coletáveis mais valiosos atrás de portões que custam moedas.", dependsOn: ["melhorias"] },
      { key: "teste", title: "Testar o ciclo coletar-vender-comprar", role: "tester", description: "Playtest com verificações de moedas e inventário.", dependsOn: ["loja-ui", "melhorias"] },
    ],
  },

  rpg: {
    title: "RPG de aventura",
    genre: "RPG",
    description: "Vila com NPC de missões, floresta com goblins, combate, níveis, habilidades, inventário e conquistas.",
    lighting: "entardecer",
    kits: [
      { name: "moedas" },
      { name: "inventario" },
      { name: "combate" },
      { name: "niveis" },
      { name: "missoes" },
      { name: "habilidades" },
      { name: "dialogos" },
      { name: "conquistas" },
    ],
    terrain: [{ action: "generate", kind: "plains", position: [60, 0, 0], size: [512], height: 30, seed: 11 }],
    world: [
      {
        parent: "Workspace",
        nodes: [
          {
            className: "Folder",
            name: "RPG",
            children: [
              spawn("Spawn", [0, 4, 0]),
              part("Praca", [24, 1, 24], [0, 3.5, 30], {
                Material: "Cobblestone",
                Color: "#9e9e9e",
                $tags: ["ObjetivoMissao"],
                "@Alvo": "Praca",
              }),
              {
                className: "Folder",
                name: "NPCs",
                children: [
                  blockCharacter("Workspace/RPG/NPCs", "Ferreiro", [10, 4, 30], {
                    color: "#795548",
                    anchored: true,
                    tags: ["NPCDialogo"],
                    attributes: { Dialogo: "ferreiro" },
                  }),
                ],
              },
              { className: "Folder", name: "Inimigos", children: goblins() },
              { className: "Folder", name: "Coletaveis", children: pickups(10, [110, 4, 0], 40) },
            ],
          },
        ],
      },
    ],
    prefabs: [
      { name: "casa", position: [-25, 4, 30], rotation: 90 },
      { name: "casa", position: [25, 4, 55], rotation: 180, seed: 2 },
      { name: "poste", position: [-8, 4, 18] },
      { name: "poste", position: [8, 4, 42] },
      { name: "arvore", position: [115, 4, 0], count: 18, radius: 60, seed: 5 },
    ],
    docs: {
      design:
        "## RPG de aventura\nLoop: aceitar missões na vila -> lutar com goblins na floresta e coletar -> subir de nível, ganhar moedas e itens -> missões maiores.\n" +
        "Progressão: níveis (XP por abate e missão), habilidades com nível mínimo, conquistas e recompensa diária.",
      world:
        "- Vila: `Workspace/RPG` (Spawn, Praca com tag `ObjetivoMissao` @Alvo Praca, NPCs/Ferreiro com `NPCDialogo` @Dialogo ferreiro).\n" +
        "- Floresta a leste (~x 110): Inimigos/Goblin1..4 (tag `Inimigo`, @Tipo Goblin, @XP 20), Coletaveis/Madeira*.",
      systems:
        "- Kits: dados, moedas, inventario, combate, niveis, missoes, habilidades, dialogos, conquistas (contratos abaixo).\n" +
        "- Missões do catálogo padrão já usam Praca, madeira e Goblin.",
      ui: "- Interfaces padrão dos kits: barra de XP, habilidades, inventário (I), rastreador de missões, diálogos e avisos.",
    },
    tasks: [
      { key: "chefe", title: "Chefe da floresta", role: "programmer", description: "Inimigo forte (tag Inimigo, @Tipo Chefe) com ataque em área; missão 'derrotar Chefe'." },
      { key: "dungeon", title: "Dungeon com o chefe", role: "world", description: "Área fechada além da floresta com o chefe e baús.", dependsOn: ["chefe"] },
      { key: "missoes", title: "Cadeia de missões da vila", role: "designer", description: "5 missões com diálogos novos que levam até o chefe (catálogos de missoes e dialogos)." },
      { key: "visual", title: "Trocar NPCs e goblins por modelos melhores", role: "world", description: "Usar studio_asset (ou criar) mantendo tags e atributos." },
      { key: "teste", title: "Testar a jornada do jogador", role: "tester", description: "Playtest: diálogo, missão Praca, abate de goblin, XP e conquista.", dependsOn: ["chefe", "missoes"] },
    ],
  },

  arena: {
    title: "Arena PvP",
    genre: "competitivo",
    description: "Rodadas de combate entre jogadores numa arena, com lobby, intervalo e eliminação.",
    lighting: "neon",
    kits: [{ name: "rodadas" }, { name: "combate", options: { PVP_ENABLED: true } }, { name: "moedas" }],
    world: [
      {
        parent: "Workspace",
        nodes: [
          {
            className: "Folder",
            name: "Arena",
            children: [
              spawn("Lobby", [0, 0.5, 0]),
              part("PisoLobby", [60, 1, 60], [0, -0.5, 0], { Material: "SmoothPlastic", Color: "#424242" }),
              ...arena(),
            ],
          },
        ],
      },
    ],
    prefabs: [{ name: "poste", position: [20, 0, 20] }, { name: "poste", position: [-20, 0, -20] }, { name: "banco", position: [0, 0, 22] }],
    docs: {
      design:
        "## Arena PvP\nLoop: esperar no lobby -> rodada na arena (combate PvP) -> sobreviventes vencem -> intervalo.\n" +
        "Recompensas sugeridas: moedas por abate e por vitória (eventos RodadaTerminada/Abate).",
      world: "- `Workspace/Arena`: Lobby (SpawnLocation), Chao/Paredes/Cobertura* da arena (y ~50, z ~300), Spawn1..8 com tag `ArenaSpawn`.",
      systems: "- Kits: rodadas, combate (PVP_ENABLED=true), moedas.",
      ui: "- HUD de rodada (kit rodadas). Falta: placar de vitórias e tela de fim de rodada.",
    },
    tasks: [
      { key: "premio", title: "Recompensas por vitória e abate", role: "programmer", description: "Ouvir RodadaTerminada e Abate e dar moedas; leaderstats Vitórias." },
      { key: "armas", title: "Armas na loja e no lobby", role: "programmer", description: "Tools com atributo Dano; instalar kit loja.", dependsOn: ["premio"] },
      { key: "placar", title: "Tela de fim de rodada", role: "ui", description: "Mostrar vencedores e moedas ganhas." },
      { key: "teste", title: "Playtest com vários jogadores", role: "tester", description: "studio_run_playtest com players 2–3: rodada inicia, PvP funciona, fim de rodada.", dependsOn: ["premio", "placar"] },
    ],
  },
  roube: {
    title: "Roube um item",
    genre: "simulador de roubo",
    description: "Cada jogador tem uma base; compre itens que rendem moedas, roube os dos outros e tranque a sua.",
    lighting: "dia",
    kits: [{ name: "moedas" }, { name: "roubo" }, { name: "melhorias" }, { name: "renascimento" }],
    world: [
      {
        parent: "Workspace",
        nodes: [
          {
            className: "Folder",
            name: "Roubo",
            children: [
              spawn("Spawn", [0, 0.5, -30]),
              part("Chao", [300, 1, 300], [0, -0.5, 0], { Material: "Grass", Color: "#5a9e45" }),
              part("Loja", [30, 1, 30], [0, 0.5, 0], { Material: "SmoothPlastic", Color: "#ffcc80", $tags: ["SpawnRoubo"] }),
              { className: "Folder", name: "Bases", children: stealBases(6, 95) },
            ],
          },
        ],
      },
    ],
    prefabs: [
      { name: "arvore", position: [0, 0, 0], count: 12, radius: 140, seed: 21, folderName: "ArvoresBorda" },
      { name: "poste", position: [18, 0, 18] },
    ],
    docs: {
      design:
        "## Roube um item\nLoop: comprar itens na loja central -> eles rendem moedas por segundo na base -> roubar itens melhores das bases alheias e levar para a sua -> trancar a base para se proteger -> melhorias e renascimento.\n" +
        "Tensão: o ladrão fica lento e o dono recupera o item se alcançá-lo; a tranca dura 30 s com recarga.",
      world:
        "- `Workspace/Roubo`: Spawn, Chao, Loja (tag `SpawnRoubo`, itens à venda aparecem nela).\n" +
        "- `Workspace/Roubo/Bases/Base1..6` (tag `BaseRoubo`): Piso, paredes, Porta (`PortaBase`), Entrega (`EntregaBase`), Trava (`TravaBase`), Placa (`PlacaBase`), Vaga1..8 (`SlotRoubo`).",
      systems: "- Kits: dados, moedas (multiplicadores), roubo, melhorias, renascimento. Catálogo em `ReplicatedStorage/Roubo/Itens`.",
      ui: "- HUDs padrão: estado da base / carregando, melhorias (U), renascer. Falta: índice dos itens descobertos.",
    },
    tasks: [
      { key: "itens", title: "Catálogo de itens do tema do jogo", role: "designer", description: "Trocar os itens de exemplo (Itens) por 10–15 itens do tema, com preço, renda e chance equilibrados (retorno do preço em ~1–3 min)." },
      { key: "modelos", title: "Modelos dos itens", role: "world", description: "Um Model por id em ReplicatedStorage/Roubo/Modelos (studio_asset ou construído), com PrimaryPart.", dependsOn: ["itens"] },
      { key: "esteira", title: "Esteira da loja", role: "programmer", description: "Itens à venda deslizam numa esteira (TweenService) em vez de ficarem parados; reaproveitar Workspace/RouboLoja." },
      { key: "indice", title: "Índice de itens", role: "ui", description: "Janela com os itens do catálogo, raridade e renda; marcar os que o jogador já teve.", dependsOn: ["itens"] },
      { key: "teste", title: "Playtest com 2 jogadores", role: "tester", description: "studio_run_playtest players 2: comprar, roubar, entregar, recuperar e trancar; renda e salvamento.", dependsOn: ["itens", "esteira"] },
    ],
  },

  corte: {
    title: "Corte uma árvore",
    genre: "simulador de coleta",
    description: "Corte árvores e quebre pedras, encha a mochila, venda, compre melhorias, choque pets e renasça.",
    lighting: "dia",
    kits: [{ name: "moedas" }, { name: "mochila" }, { name: "coleta" }, { name: "melhorias" }, { name: "renascimento" }, { name: "pets" }],
    world: [
      {
        parent: "Workspace",
        nodes: [
          {
            className: "Folder",
            name: "Corte",
            children: [
              spawn("Spawn", [0, 0.5, 0]),
              part("Chao", [320, 1, 320], [0, -0.5, 0], { Material: "Grass", Color: "#5a9e45" }),
              part("PontoDeVenda", [12, 1, 12], [22, 0.5, 0], { Material: "Neon", Color: "#ffd600", $tags: ["PontoDeVenda"] }),
              egg("OvoBasico", "basico", [-18, 3, 12], "#fff3e0"),
              egg("OvoRaro", "raro", [-28, 3, 12], "#b39ddb"),
              { className: "Folder", name: "Minerios", children: goldOres(6, [90, 0, 60], 14) },
            ],
          },
        ],
      },
    ],
    prefabs: [
      { name: "arvore", position: [-80, 0, 0], count: 25, radius: 50, seed: 3, folderName: "Arvores", tags: ["Recurso"], attributes: { Recurso: "madeira", Vida: 5, Quantidade: 1, Reaparece: 15 } },
      { name: "pinheiro", position: [-70, 0, 90], count: 15, radius: 40, seed: 8, folderName: "Pinheiros", tags: ["Recurso"], attributes: { Recurso: "madeira", Vida: 12, Quantidade: 3, Reaparece: 20 } },
      { name: "pedra", position: [80, 0, -50], count: 14, radius: 35, seed: 5, folderName: "Pedras", tags: ["Recurso"], attributes: { Recurso: "pedra", Vida: 10, Quantidade: 2, Reaparece: 25 } },
    ],
    docs: {
      design:
        "## Corte uma árvore\nLoop: golpear árvores/pedras/ouro com o machado -> recursos vão para a mochila -> vender no ponto amarelo -> comprar força, alcance, mochila e velocidade (U) -> chocar pets que multiplicam moedas -> renascer por multiplicador permanente.\n" +
        "Valores por recurso em `ReplicatedStorage/Mochila/Precos` (madeira 1, pedra 2, ouro 12).",
      world:
        "- `Workspace/Corte`: Spawn, Chao, PontoDeVenda (tag `PontoDeVenda`), OvoBasico/OvoRaro (tag `OvoPet`, `@Ovo`), Minerios/Ouro1..6 (`Recurso`, `@Recurso` ouro).\n" +
        "- `Workspace/Arvores`, `Workspace/Pinheiros`, `Workspace/Pedras`: prefabs com tag `Recurso` e `@Recurso`/`@Vida`/`@Quantidade`/`@Reaparece`.",
      systems: "- Kits: dados, moedas, mochila, coleta (Machado no StarterPack), melhorias, renascimento, pets.",
      ui: "- HUDs padrão: mochila, melhorias (U), renascer, pets (P). Falta: tela de áreas bloqueadas.",
    },
    tasks: [
      { key: "picareta", title: "Picareta para minérios", role: "programmer", description: "Tool Picareta no StarterPack (@FerramentaColeta, @Dano 2) vendida pela loja; Ouro* com @Ferramenta Picareta." },
      { key: "areas", title: "Áreas com árvores mais valiosas", role: "world", description: "2 áreas novas atrás de portões (custo em moedas) com recursos de @Vida/@Quantidade maiores e preço maior em Precos.", dependsOn: ["picareta"] },
      { key: "balanco", title: "Balancear economia", role: "designer", description: "Preços de melhorias, ovos e renascimento para ~5 min até o primeiro renascimento." },
      { key: "teste", title: "Testar o ciclo cortar-vender-melhorar", role: "tester", description: "Playtest: golpear árvore até cair, mochila enche, vender, comprar força, chocar ovo.", dependsOn: ["picareta", "balanco"] },
    ],
  },

  limpe: {
    title: "Limpe a casa",
    genre: "simulador de limpeza",
    description: "Limpe as manchas de cada cômodo com o esfregão para ganhar moedas e liberar o próximo cômodo.",
    lighting: "dia",
    kits: [{ name: "moedas" }, { name: "limpeza" }, { name: "melhorias" }, { name: "renascimento" }, { name: "pets" }],
    world: [
      {
        parent: "Workspace",
        nodes: [
          {
            className: "Folder",
            name: "Limpe",
            children: [
              spawn("Spawn", [-45, 0.5, 0]),
              part("Quintal", [80, 1, 80], [-50, -0.5, 0], { Material: "Grass", Color: "#5a9e45" }),
              egg("OvoBasico", "basico", [-45, 3, 18], "#fff3e0"),
              { className: "Folder", name: "Casa", children: cleaningHouse() },
            ],
          },
        ],
      },
    ],
    prefabs: [
      { name: "arvore", position: [-60, 0, -25], count: 5, radius: 15, seed: 9, folderName: "ArvoresQuintal" },
      { name: "banco", position: [-60, 0, 25] },
      { name: "cerca", position: [-88, 0, 0], rotation: 90, length: 60 },
    ],
    docs: {
      design:
        "## Limpe a casa\nLoop: segurar o clique com o esfregão sobre as manchas -> moedas pela parte limpa de cada mancha -> limpar 6 manchas da Sala libera a Cozinha, 8 da Cozinha libera o Quarto -> melhorias (força = limpeza mais rápida), pets e renascimento.\n" +
        "As manchas voltam a sujar depois de 45 s: sempre há o que limpar.",
      world:
        "- `Workspace/Limpe`: Spawn e Quintal; `Casa/Zona1Sala`, `Zona2Cozinha`, `Zona3Quarto` (tag `ZonaLimpeza`, `@Ordem`, `@Meta`), Mancha1..10 (tag `Sujeira`, `@Sujeira`, `@Moedas`), Barreira (tag `BarreiraZona`, `@Zona`).",
      systems: "- Kits: dados, moedas, limpeza (Esfregao no StarterPack), melhorias, renascimento, pets.",
      ui: "- HUD padrão de zona/progresso, melhorias (U), renascer, pets (P).",
    },
    tasks: [
      { key: "decor", title: "Mobiliar os cômodos", role: "world", description: "Sofá, mesa, fogão, cama (studio_build/studio_asset) sem cobrir as manchas; manchas também em paredes." },
      { key: "aspirador", title: "Aspirador mais forte", role: "programmer", description: "Tool Aspirador (@FerramentaLimpeza, @Poder 2.5) vendida pela loja; instalar kit loja." },
      { key: "zonas", title: "Mais 2 zonas (garagem e jardim)", role: "world", description: "Zona4/Zona5 com @Ordem 4/5, manchas mais difíceis e barreiras @Zona 4/5.", dependsOn: ["decor"] },
      { key: "teste", title: "Testar limpeza e desbloqueio", role: "tester", description: "Playtest: limpar manchas da Sala até liberar a Cozinha; barreira some só para esse jogador.", dependsOn: ["aspirador", "zonas"] },
    ],
  },
};
