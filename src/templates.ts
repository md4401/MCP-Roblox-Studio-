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
  prefabs: (Partial<PlaceRequest> & { name: string; position: [number, number, number] })[];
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
function obbyCourse(): BuildNode[] {
  const nodes: BuildNode[] = [spawn("Inicio", [0, 0.5, 0])];
  let x = 0;
  let y = 1;
  const colors = ["#2196f3", "#9c27b0", "#ff9800", "#00bcd4"];
  for (let i = 1; i <= 15; i++) {
    x += 14 + (i % 3) * 2;
    y += i % 4 === 0 ? 0 : 2.5;
    const isCheckpoint = i % 5 === 0;
    const props: Record<string, unknown> = { Material: "SmoothPlastic", Color: isCheckpoint ? "#4caf50" : colors[i % colors.length] };
    if (isCheckpoint) Object.assign(props, { $tags: ["Checkpoint"], "@Ordem": i / 5 });
    nodes.push(part(isCheckpoint ? `Checkpoint${i / 5}` : `Plataforma${i}`, [isCheckpoint ? 10 : 6, 1, isCheckpoint ? 10 : 6], [x, y, 0], props));
    if (i % 4 === 2) {
      nodes.push(part(`Lava${i}`, [8, 0.6, 14], [x - 7, y - 4, 0], { Material: "Neon", Color: "#ff3d00", $tags: ["Lava"] }));
    }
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
};
