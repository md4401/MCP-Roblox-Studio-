import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { safe, text } from "./util.js";

/**
 * Referência detalhada sob demanda. Fica fora das descrições das ferramentas (que são enviadas em toda
 * requisição) e só custa tokens quando a IA realmente precisa do detalhe.
 */
export const HELP_TOPICS = {
  caminhos: `Caminhos de instância
- Separados por "/" a partir do serviço: "Workspace/Mapa/Arvore", "ServerScriptService/Combate". "game" = raiz.
- Em valores de propriedade: "./Filho" é relativo à própria instância (útil em PrimaryPart no studio_build).
- Nomes com "/" não podem ser endereçados; irmãos com o mesmo nome: vale o primeiro.`,

  valores: `Valores de propriedades (studio_create_instance, studio_set_properties, studio_build, studio_batch)
- Vector3/Vector2: [x,y,z] / [x,y]
- Color3: [r,g,b] (0–1 ou 0–255) ou "#ff8800"
- CFrame: [x,y,z], [x,y,z,rx,ry,rz] (graus) ou {"position":[...],"lookAt":[...]}
- UDim2: [escalaX,offsetX,escalaY,offsetY]; UDim: [escala,offset]
- Enum e BrickColor: pelo nome ("Neon", "Bright red"); NumberRange [min,max]
- NumberSequence/ColorSequence: número/cor única ou lista de [tempo, valor]
- Font (FontFace): nome de Enum.Font ("GothamBold") ou {"family","weight","style"}
- Referência a Instance: caminho ("Workspace/Spawn") ou relativo ("./Base"); "nil" limpa
Chaves especiais: "@Nome" = atributo (número, texto, booleano, [x,y,z]); "$tags" = lista de tags;
"$pivot" = PivotTo (formato CFrame) em Model/BasePart.`,

  build: `studio_build — cria uma hierarquia inteira numa ação desfazível
Nó: { "className", "name"?, "properties"?, "source"? (scripts), "children"?: [nós] }
- Filhos são criados antes das propriedades do pai: "$pivot" e "./Filho" funcionam.
- Referências a instâncias criadas no mesmo build são resolvidas no fim.
- replaceExisting=true apaga, no pai, filhos com o mesmo nome dos nós do topo.
Exemplo: {"parent":"Workspace","nodes":[{"className":"Model","name":"Torre",
 "properties":{"PrimaryPart":"./Base","$pivot":[0,0,40]},
 "children":[{"className":"Part","name":"Base","properties":{"Size":[12,2,12],"Anchored":true}}]}]}`,

  batch: `studio_batch — várias operações numa chamada e num único Ctrl+Z
ops: lista de { "op": tipo, ...parâmetros iguais aos da ferramenta correspondente }
- create  = studio_create_instance (className, parent, name?, properties?)
- set     = studio_set_properties (paths, properties)
- delete  = studio_delete_instance (paths)
- move    = studio_move_instance (path, newParent?, newName?)
- clone   = studio_clone_instance (path, newParent?, newName?, count?, offset?)
- script  = studio_set_script_source (path, source, scriptType?)
- edit    = studio_edit_script (path, edits)
- build   = studio_build (parent, nodes, replaceExisting?)
atomic=true (padrão): se uma operação falhar, nada é aplicado.`,

  playtest: `studio_run_playtest — modo Play com jogador (servidor + cliente)
serverChecks e clientChecks são CORPOS de função Luau que recebem ctx.
Servidor: ctx.player, ctx.character, ctx.humanoid, ctx.check(nome, condição, detalhe?), ctx.find(caminho),
  ctx.teleport(alvo), ctx.moveTo(alvo, timeout?) -> bool, ctx.touch(alvo), ctx.wait(s), ctx.log(...)
Cliente: ctx.player, ctx.character, ctx.gui (PlayerGui), ctx.findGui(nome), ctx.invoke(caminho RemoteFunction, ...),
  ctx.fire(caminho RemoteEvent, ...), ctx.check, ctx.find, ctx.wait, ctx.log
Alvos: Vector3, {x,y,z}, peça/modelo ou caminho.
Exemplos:
  serverChecks: ctx.touch("Workspace/Checkpoints/C1") ctx.check("estágio 1", ctx.player.leaderstats["Estágio"].Value == 1)
  clientChecks: local r = ctx.invoke("ReplicatedStorage/Loja/Comprar", "espada") ctx.check("compra", r ~= nil, r and r.message)
Retorno: resumo, verificações (✓/✗), erros agrupados do servidor e do cliente, avisos/erros do Output
(includeOutput=true traz tudo). Requer Studio com StudioTestService; se o Play não fechar, clique em Stop.`,

  ver: `studio_view — a IA ver o lugar
- screenshot: aponta a câmera para target (caminho) ou position [x,y,z] e devolve uma imagem da tela.
  angle: iso (padrão), top ou front; a distância vem do tamanho do alvo. A câmera volta depois.
  Precisa que o usuário ligue "Capturas de tela pela IA" no painel do plugin (captura a tela inteira).
- map: mapa visto de cima em texto — center [x,z], size (studs), resolution (até 64). Materiais com legenda
  (~ água, , grama, . areia, ^ rocha, # e letras = peças) e alturas 0–9. Não precisa de permissão.
- focus: só aponta a câmera, para mostrar algo ao usuário.`,

  kits: `Kits prontos
- kit_list sem nome: resumo de todos; kit_list(name): opções, padrões e contrato completo de um kit.
- studio_install_kit(name, options): instala dependências que faltam, aplica opções (Config "--@option"),
  registra o contrato em project systems. Reinstalar substitui as pastas do kit.
- Integrações entre kits são automáticas quando ambos estão instalados (abates -> XP/missões/conquistas etc.).`,

  sync: `Scripts no disco (studio-src/ ou RAGB_SCRIPTS_DIR)
- Script -> Nome.server.luau, LocalScript -> Nome.client.luau, ModuleScript -> Nome.luau; pastas = hierarquia.
- studio_pull_scripts: Studio -> disco (não sobrescreve arquivo editado no disco sem force).
- studio_push_scripts: disco -> Studio só o que mudou; conflito se também mudou no Studio (force para enviar).
- studio_sync_status: mudou no disco, no Studio, nos dois, novos e apagados.
- Apagar arquivo não apaga script no Studio. Caracteres inválidos em nomes viram %XX.`,
} as const;

export type HelpTopic = keyof typeof HELP_TOPICS;

export function registerHelpTool(server: McpServer): void {
  const topics = Object.keys(HELP_TOPICS) as [HelpTopic, ...HelpTopic[]];
  server.registerTool(
    "studio_help",
    {
      title: "Referência",
      description: `Referência detalhada sob demanda: ${topics.join(", ")}.`,
      inputSchema: { topico: z.enum(topics) },
      annotations: { readOnlyHint: true },
    },
    safe(async ({ topico }) => text(HELP_TOPICS[topico])),
  );
}
