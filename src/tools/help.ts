import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { CITY_HELP } from "../city.js";
import { EFFECTS_HELP } from "../effects.js";
import { INTERIOR_HELP } from "../interior.js";
import { REGION_HELP } from "../region.js";
import { ROAD_HELP } from "../roads.js";
import { WATER_HELP } from "../water.js";
import { STRUCTURE_HELP } from "../structures.js";
import { UI_HELP } from "../uiLayout.js";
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
- replaceExisting=true apaga, no pai, TODOS os filhos com o mesmo nome dos nós do topo.
- uniqueNames=true: se o nome já existe no pai, o nó novo vira "Nome_2", "Nome_3"... (caminhos são por nome: com dois
  irmãos iguais, "Workspace/Casa" sempre acha o primeiro). Use o caminho devolvido em "Raízes".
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
players (1–8): com mais de 1, roda servidor local com N clientes; ctx.players lista todos.
Servidor: ctx.player, ctx.players, ctx.character, ctx.humanoid, ctx.check(nome, condição, detalhe?), ctx.find(caminho),
  ctx.teleport(alvo), ctx.moveTo(alvo, timeout?) -> bool, ctx.touch(alvo), ctx.wait(s), ctx.log(...),
  ctx.mark(nome) (marca na linha do tempo), ctx.timeLeft(), ctx.errorCount(), ctx.equip(nomeDaTool?) -> bool,
  ctx.walk(alvo, timeout?), ctx.turn(graus), ctx.look(alvo), ctx.move(direção, segundos?) -> (ok, detalhe),
  ctx.prompt(alvo) -> (disparou, motivo), ctx.act(op, dados?, timeout?) -> (ok, detalhe), ctx.report(chave, valor),
  ctx.shot(nome) -> (tirou, detalhe) (print AGORA, na hora certa), ctx.uiReport() -> {elements, issues}, ctx.perf()
Cliente: ctx.player, ctx.character, ctx.gui (PlayerGui), ctx.findGui(nome), ctx.invoke(caminho RemoteFunction, ...),
  ctx.fire(caminho RemoteEvent, ...), ctx.check, ctx.find, ctx.wait, ctx.log,
  ctx.prompt(alvo) -> (ok, motivo), ctx.activate(), ctx.jump(), ctx.camera(posição, olharPara), ctx.uiReport()
Alvos: Vector3, {x,y,z}, peça/modelo ou caminho.
Ações do jogador (experimentais; o resultado diz por que algo não funcionou): ctx.act ops prompt, activate (usa a Tool
  equipada), jump, camera ({position, lookAt} ou {reset=true}). Botões de interface NÃO podem ser clicados (o Roblox bloqueia):
  use ctx.invoke/ctx.fire e prints. Dica: ctx.equip("Machado") e ctx.act("activate") para usar ferramentas.
Prints (até 6 por teste; salvos em .roblox-ai/screenshots; precisa de "Capturas de tela pela IA" ligado e o Studio visível):
  - ctx.shot("loja aberta") nas serverChecks: o jogo pede o print na hora e ele vem com esse nome (o melhor jeito).
  - shotOnMark=true: cada ctx.mark também tira um print.
  - screenshots=[segundos…]: por tempo, contado desde o envio (o Play leva ~6–12 s para abrir); só como reserva.
  A imagem vem recortada só na área do jogo (marcadores magenta nos cantos, que somem no recorte) e com aviso se saiu
  preta, de uma cor só (carregando) ou igual à anterior; print preto é refeito uma vez. Com 3+ prints, a primeira imagem é
  uma folha com todos numerados.
checkUi=true: no fim confere a interface que o jogador vê (texto que não cabe, fora da tela ou cortado, botões sobrepostos,
  texto < 12 px, botões < 32 px); cada problema vira uma verificação ✗.
Desempenho (sempre): FPS do cliente, Heartbeat e memória do servidor, instâncias e peças soltas; avisa FPS < 30 por 3 s+,
  memória subindo 100 MB+, +2000 instâncias e mais de 150 peças soltas.
Testes salvos (regressão): save="loja" guarda os parâmetros em .roblox-ai/tests/loja.json; scenario="loja" roda de novo;
  scenario="all" roda todos (até 10) e devolve passou/falhou com os detalhes só das falhas. Rode "all" antes de dar algo por pronto.
explore=true: teste automático (duração padrão 45 s). Visita peças com tags dos kits (Checkpoint, ObjetivoMissao, PontoDeVenda,
  Coletavel, Recurso, OvoPet, NPCDialogo, SpawnRoubo, Inimigo) e ProximityPrompts, age em cada uma e lista o que mudou; sem
  screenshots, tira um print de cada alvo na hora certa (até 6). Suas serverChecks rodam antes da exploração.
Exemplos:
  serverChecks: ctx.touch("Workspace/Checkpoints/C1") ctx.check("estágio 1", ctx.player.leaderstats["Estágio"].Value == 1)
  clientChecks: local r = ctx.invoke("ReplicatedStorage/Loja/Comprar", "espada") ctx.check("compra", r ~= nil, r and r.message)
Retorno: resumo, verificações (✓/✗), erros agrupados do servidor e do cliente, avisos/erros do Output
(includeOutput=true traz tudo). Requer Studio com StudioTestService; se o Play não fechar, clique em Stop.`,

  play: `studio_play — jogar como um jogador, passo a passo (sessão ao vivo; o Claude vê o resultado de cada passo)
action start: abre o Play e conecta (10–20 s); já pode mandar steps. Devolve posição, para onde a câmera aponta e o que há por perto.
action do: executa steps (até 12) e devolve ✓/✗ por passo + estado: posição, câmera, vida, o que mudou (placar), o que há
  por perto (distância e lado), erros novos. shot: true tira um print no fim.
action stop: encerra o Play e devolve o relatório final (erros, Output). Sem comandos por 5 min o jogo se encerra sozinho.
Durante a sessão o Studio fica "no jogo": comandos de edição são recusados; encerre com stop antes de editar. O chat do
Studio (studio_chat_reply) e o Output (studio_get_output) continuam funcionando.
steps (um texto por passo):
  walk <alvo>|x y z [timeout]   anda com desvio de obstáculos; alvo = caminho, tag, nome ou parte do nome ("spawn" = nascimento)
  move forward|back|left|right [s]   anda na direção da câmera por s segundos
  turn [left|right] <graus>   vira a câmera (direita = positivo)   pitch [up|down] <graus>   inclina
  look <alvo>|x y z   aponta a câmera   look reset   volta à câmera normal
  jump   use [vezes] (usa a Tool; equipa a primeira se precisar)   equip [nome]
  prompt <alvo>   aperta o ProximityPrompt (anda até ele se estiver longe)   touch <alvo>   teleport <alvo>
  wait <s>   around [raio]   state   shot (print agora)
  ui   confere a interface na tela (texto cortado, fora da tela, botões sobrepostos ou pequenos)
  perf   FPS do cliente, servidor e memória até agora
Orientação: 0° = norte (-Z), 90° = leste (+X). "Por perto" diz à frente/à direita/à esquerda/atrás em relação à câmera.
Exemplo: start; do ["look Loja","walk Loja","prompt Loja","wait 1","shot"]; do ["turn 90","move forward 3","shot"]; stop.
Dicas: um "wait 1" antes do "shot" deixa a câmera assentar; "around 120" lista mais longe; precisa de "Capturas de tela pela IA" ligado para shot.
O print vem só com a área do jogo e avisa se saiu preto ou igual ao anterior; 3+ prints numa chamada vêm também numa folha numerada.
Se start falhar com HttpService/ponte: use studio_run_playtest (explore) como alternativa.`,

  ver: `studio_view — a IA ver o lugar
- screenshot: aponta a câmera para target (caminho) ou position [x,y,z] e devolve uma imagem da tela.
  angle: iso (padrão), top ou front; a distância vem do tamanho do alvo. A câmera volta depois.
  Precisa que o usuário ligue "Capturas de tela pela IA" no painel do plugin. Traz o Studio para a frente, captura e recorta
  só a viewport (o plugin põe marcadores magenta nos cantos por um instante); sem marcadores (plugin antigo, viewport
  coberta) vem a janela inteira no Windows ou a tela no macOS/Linux, com aviso. Avisa também se o print saiu preto, de uma
  cor só ou igual ao anterior (nada mudou).
- map: mapa visto de cima em texto — center [x,z], size (studs), resolution (até 64). Materiais com legenda
  (~ água, , grama, . areia, ^ rocha, # e letras = peças) e alturas 0–9. Não precisa de permissão.
- screen: captura a viewport como está agora, sem mexer na câmera. Mesma permissão e recorte; o arquivo fica em
  .roblox-ai/screenshots.
- focus: só aponta a câmera, para mostrar algo ao usuário.`,

  terreno: `studio_terrain — terreno (um Ctrl+Z por chamada)
- block|ball|cylinder|wedge: preenche a forma com material (Grass, Sand, Rock, Water, Snow, Mud, Ground,
  Slate...), position [x,y,z], size [x,y,z] (ball: [diâmetro]; cylinder: [diâmetro, altura]).
- clear: apaga o terreno na região position/size. paint: troca from -> material na região.
- generate: kind island|mountains|plains|lake, position [x, altura base, z] (centro), size [lado] (até 2048),
  height (altura máx.), seed. Ilha e lago já vêm com água. Materiais por altura (areia na água, rocha/neve no
  alto). Mais água depois: action block com material Water.
- heightmap: terreno a partir de uma matriz — heights (linhas de norte para sul, colunas de oeste para leste, em studs acima de
  position[1]; até 64x64, interpolada), materials opcional (mesma forma, nomes), size [lado] ou [x, z], waterLevel opcional.
  Use para copiar o relevo de uma imagem de referência (estime as alturas por região; compare com studio_view map).
Depois de gerar, confira com studio_view (map ou screenshot).`,

  prefabs: `studio_prefab e studio_lighting
- studio_prefab sem name lista (27): arvore, pinheiro, pedra, arbusto, flores, grama_alta, tronco, casa, poste, semaforo, cerca, muro_baixo, portao, banco, mesa_de_piquenique, barraca,
  caixote, lixeira, hidrante, placa, caixa_de_correio, cone, ponte, torre, caixa_dagua, estatua, carro.
  minDistance (distância mínima entre os objetos) e avoid (retângulos [x, z, largura, profundidade] a evitar) impedem sobreposição e plantar sobre ruas.
  position [x,y,z] (pé do objeto), count + radius espalham numa área (árvores/pedras variam de tamanho),
  scale, seed (mesma semente = mesmo resultado), rotation (graus), length (cerca/ponte). Sempre assenta no chão.
  Cada modelo tem uma peça invisível "Base" como PrimaryPart.
- studio_lighting sem preset lista: dia, entardecer, noite, nublado, neblina, neon.
- studio_asset: search por palavra na Creator Store e insert por ID; scripts de modelos de terceiros são
  removidos por padrão (podem ser backdoors) e os suspeitos são apontados.`,

  kits: `Kits prontos
- kit_list sem nome: resumo de todos; kit_list(name): opções, padrões e contrato completo de um kit.
- studio_install_kit(name, options): instala dependências que faltam, aplica opções (Config "--@option"),
  registra o contrato em project systems. Reinstalar atualiza o código do kit e MANTÉM o que é do jogo: módulos de
  conteúdo (catálogo, missões, diálogos, itens... listados em kit_list(name)) e as opções já escolhidas; passe só as
  opções que quer mudar. reset=true volta conteúdo e opções ao padrão. Edite o conteúdo com studio_edit_script.
- Integrações entre kits são automáticas quando ambos estão instalados (abates -> XP/missões/conquistas etc.).
- Recompensas em moedas usam Currency.AddBoosted: renascimento e pets multiplicam tudo sem código extra.
- Gêneros: "corte/minere" = coleta + mochila + melhorias; "limpe" = limpeza + melhorias; "roube" = roubo;
  progressão = renascimento + pets. Ferramentas: Tool com @FerramentaColeta / @FerramentaLimpeza.`,

  diagnostico: `studio_diagnose — achar erros nos scripts SEM executar o jogo (leitura estática de todos os scripts + lista de instâncias)
action check (padrão): verificações (checks) — escolha algumas ou rode todas:
- referencias: WaitForChild/FindFirstChild/caminhos (game.ReplicatedStorage.X.Y, script.Parent.Z, variáveis intermediárias) e require que apontam
  para algo que não existe no lugar, com "Você quis dizer …?". WaitForChild que falta no servidor = "Infinite yield"; require de algo que não é ModuleScript.
  Ignora o que o próprio código cria em tempo de execução (Instance.new + Name), propriedades, eventos, Players/personagem e comentários.
- remotes: cliente dispara (FireServer/InvokeServer) sem ouvinte no servidor (OnServerEvent/OnServerInvoke); servidor dispara (FireClient/FireAllClients)
  sem OnClientEvent; remote que não existe; FireServer em RemoteFunction ou InvokeServer em RemoteEvent. Nomes iguais em lugares diferentes contam juntos.
  Ouvintes ligados por laço ou parâmetro (for _, remote in pasta:GetChildren()) não têm nome para casar: viram informação, não erro.
- seguranca: argumentos de remote (depois de player) usados sem validar tipo/faixa (aviso); valor do cliente somado em moeda/placar/vida ou aplicado em
  atributo (erro), também quando passa por uma variável local; require(número), loadstring, getfenv/setfenv (backdoor). Vale para handlers anônimos e
  para funções com nome ligadas ao remote. "if x then" não conta como validação; conferir tipo, comparar, limitar (math.clamp) ou consultar uma tabela conta.
- execucao: LocalScript fora de StarterPlayerScripts/StarterGui/StarterPack/ReplicatedFirst, Script comum em ReplicatedStorage, Script de servidor usando
  LocalPlayer/UserInputService/câmera, LocalScript usando ServerScriptService/ServerStorage/OnServerEvent/FireClient.
- qualidade: laço que não espera nem termina (while true / repeat until false sem task.wait nem break, e espera ocupada "while not x do end"),
  DataStore fora de pcall ou de um ajudante de tentativas, wait()/spawn()/delay() antigos, Instance.new com pai no 2º argumento.
scope = só mostra achados debaixo daquele caminho (a análise usa o lugar todo, senão os remotes não casariam).
Cada achado: gravidade (✗ erro, ⚠ aviso, ℹ info), script:linha, o problema e a correção sugerida.
action overview + script: resumo estrutural (serviços, require, funções com linha, eventos, remotes, tags, atributos, DataStore, configuração) para EXPLICAR como o script funciona; leia o código com studio_get_script_source para os detalhes.
Fluxo de depuração: 1) studio_get_output (erros reais com linha) 2) studio_diagnose (causas prováveis) 3) ler o trecho 4) studio_edit_script 5) confirmar com playtest.
Limites: é heurístico (sem análise completa de Luau): referências montadas dinamicamente (nomes em variáveis, loops) não são vistas, e achados "aviso"
dependem de contexto. Não substitui jogar (studio_run_playtest / studio_play).`,

  cidade: `Cidades, ruas, água e cenário planejado
${CITY_HELP}

${ROAD_HELP}

${WATER_HELP}

ESCALAS E PROPORÇÕES (studs): personagem ≈ 5 de altura e 2 de largura; porta 5x7,5; andar 11; calçada 5; rua de mão dupla 22 (carro 4,2x9); quarteirão 50–70;
lote de casa 20x20, prédio 24x24; poste 12; árvore 8–14; banco 6x2; praça com fonte raio 5–10. Prédios mais altos no centro, casas na periferia, praça no meio, árvores
e postes alternados nas calçadas, ruas sem becos sem saída, um ponto focal por vista (fonte, torre).
PLANEJAR UM MAPA GRANDE (ordem): 1) área total e estilo 2) regiões (cidade, parque, lago, floresta) no papel 3) terreno (studio_terrain generate/heightmap) e água (studio_water)
4) ruas e calçadas (studio_city ou studio_road) 5) construções (studio_city/studio_structure) 6) áreas públicas (praça, fonte) 7) vegetação (studio_prefab com minDistance e avoid
para não cobrir ruas) 8) iluminação (studio_lighting + postes) 9) decoração (carros, placas, hidrantes, lixeiras, bancos) 10) revisar (studio_view top/iso, /melhorar-design).
studio_prefab: avoid = retângulos [x, z, largura, profundidade] para não plantar sobre ruas/lagos; minDistance = distância mínima entre os objetos (sem sobreposição).`,

  interior: INTERIOR_HELP,

  regiao: REGION_HELP,

  efeitos: EFFECTS_HELP,

  estruturas: STRUCTURE_HELP,

  ui: UI_HELP,

  design: `Direção de arte: melhorar o design do mapa e da interface (use com /melhorar-design)
Regra de ouro: olhe antes de mexer e olhe depois de cada mudança (studio_view screenshot/screen, map, studio_play shot).
Critique em ordem de impacto e corrija um problema por vez, comparando antes e depois.

MAPA — checklist (do que mais muda o visual para o que menos muda):
1. Luz e atmosfera: preset de studio_lighting que combine com o clima (entardecer e neblina costumam melhorar tudo); depois
   ClockTime/Brightness/ExposureCompensation, Ambient/OutdoorAmbient, Atmosphere (Density 0.25–0.4, Haze), Bloom discreto
   (Intensity 0.3–0.6), ColorCorrection leve, Sky. Sombras longas e luz quente dão profundidade; tudo claro e chapado parece vazio.
2. Relevo: terreno plano é o maior vício. studio_terrain generate (mountains/island) ou heightmap; vales, colinas, água; materiais
   por altura (areia perto da água, rocha e neve no alto) e Grass/Ground/Mud variando em manchas (paint).
3. Composição: um ponto focal por vista (castelo, árvore grande, fonte), caminhos que guiam o olhar, primeiro/segundo/terceiro plano,
   silhueta reconhecível ao longe. Evite tudo no mesmo nível e espaçado igual.
4. Escala: personagem ≈ 5 studs; porta ≥ 8 de altura; corredores ≥ 6; andar ≈ 11; árvore ≈ 8–16; torre ≥ 30. Escala errada
   é o que mais denuncia "mapa de iniciante".
5. Paleta: 3–4 cores dominantes + 1 de destaque; materiais coerentes (um estilo por área: studio_structure style). Evite
   Plastic puro e cores saturadas demais; varie o tom da mesma cor entre peças (±5–10% de brilho).
6. Variação e repetição: nunca a mesma árvore/pedra cem vezes igual: studio_prefab com count e seed varia tamanho e giro; misture
   2–3 tipos; agrupe em bosques com clareiras em vez de espalhar uniforme.
7. Densidade de detalhes: onde o jogador passa tem props (caixotes, bancos, postes, cercas, vegetação rasteira, pedras pequenas);
   áreas vazias grandes pedem um motivo (praça) ou desaparecem (relevo/névoa).
8. Vida e movimento: tocha com fogo + luz, chaminé com fumaça, água com bolhas, itens girando ou flutuando, clima (neblina, vaga-lumes,
   poeira no ar), auras e trilhas em chefes e jogadores especiais — com studio_effect (studio_help efeitos). Efeitos demais pesam: ~1500 partículas/s no máximo.
9. Gameplay legível: pontos de interesse visíveis, spawns e checkpoints destacados, caminhos largos o bastante, nada que prenda
   o personagem (confira studio_play: ande pelos caminhos principais).
10. Desempenho: poucas peças grandes em vez de milhares pequenas; decoração sem colisão (CanCollide/CanTouch/CanQuery = false),
   Anchored; conferir com studio_summarize_place perf: true.

INTERFACE (GUI) — checklist:
1. Hierarquia: o mais importante é maior, mais contrastado e fica no lugar natural (vida e moedas no topo, ações embaixo, menus no
   centro). Um destaque por tela.
2. Contraste e legibilidade: texto claro sobre fundo escuro (ou o contrário) com razão alta; tamanho ≥ 14 (títulos 20–28); fonte
   consistente (GothamBold para títulos, Gotham para corpo); nunca texto sobre imagem colorida sem contorno (UIStroke) ou sombra.
3. Paleta: 3–4 cores, uma de ação (verde/azul), uma de perigo (vermelho), neutros escuros; degradê sutil (UIGradient) e cantos
   arredondados (UICorner 8–16) dão acabamento; contorno fino (UIStroke 1–3).
4. Espaçamento e alinhamento: margens iguais (UIPadding), grades e listas com UIListLayout/UIGridLayout, nada colado na borda;
   múltiplos de 4/8 px; elementos relacionados agrupados.
5. Escala e dispositivos: UDim2 em escala + AnchorPoint; UIAspectRatioConstraint e UITextSizeConstraint; botão ≥ 44 px de toque;
   nada importante nos cantos superiores (barra do Roblox) nem sob o polegar no celular.
6. Feedback: hover/clique (TweenService curto, 0,1–0,25 s), estados desabilitados, números que sobem com animação, mensagens de
   erro claras. A UI só exibe e pede; quem decide é o servidor.
7. Consistência: mesmos botões, cores, cantos e espaçamentos em todas as telas; ícones do mesmo estilo; títulos no mesmo lugar.
8. Conferência: studio_view screen ou studio_play shot (com a tela aberta); em tela pequena e grande; texto cortado, sobreposição
   e botões fora da tela são defeitos a corrigir.

ESTILOS (studio_structure style): medieval (pedra cinza, telhado vermelho-escuro), rustico (madeira), moderno (concreto claro e
vidro), cartoon (cores vivas e lisas), scifi (metal e neon ciano), deserto (arenito). Escolha um por área e mantenha.

Ciclo recomendado: 1) snapshot (studio_history) 2) prints do estado atual 3) crítica com os 5 maiores problemas 4) corrigir um
por vez, com print depois de cada correção 5) repetir até o ganho acabar (~4 voltas) 6) entregar antes/depois e o que ficou de fora.
Limite: sem texturas nem malhas próprias; o acabamento vem de luz, cor, escala, variação e modelos prontos (studio_asset).`,

  replicar: `Replicar uma imagem de referência (cenário, construção, interface ou um jogo inteiro)
Objetivo: chegar o mais perto possível medindo, não "a olho". Salve a imagem na pasta do projeto (ou em .roblox-ai/references) e
use o caminho nas ferramentas. Limite honesto: sem texturas/malhas próprias (só peças, materiais, cores, terreno, luz e assets
prontos da Creator Store); é fiel, não idêntico pixel a pixel.
1. LEVANTAR: studio_reference analyze (paleta com %, mapa de cores em letras, horizonte). Olhe a imagem e escreva um INVENTÁRIO
   em project_update_doc (design): elementos (nome, onde na imagem em % x/y, tamanho relativo, cor, material), tipo de luz
   (hora do dia, sombras, neblina), câmera (altura, inclinação, campo de visão), estilo (paleta de studio_structure mais parecida).
2. ESCALA: personagem ≈ 5 studs, porta ≈ 8, andar ≈ 11. Escolha um elemento conhecido da imagem e converta o resto por proporção.
3. CONSTRUIR EM PASSES (do grande ao pequeno), conferindo cada um:
   a) terreno: studio_terrain heightmap (estime alturas/materiais por região) ou generate; água com waterLevel.
   b) luz/atmosfera: studio_lighting (preset mais perto) e depois ajuste Brightness, ClockTime, Ambient, Atmosphere, Bloom por cor.
   c) volumes: studio_structure (prédios, torres, muralhas, arcos, escadas) e studio_prefab (árvores, pedras, cercas); posições
      por proporção da imagem; studio_clone_instance para repetir.
   d) detalhes e props: studio_build/studio_batch; modelos prontos com studio_asset (search); cores exatas por "#RRGGBB".
   e) interface: studio_ui (frações medidas na imagem, refSize = pixels dela).
4. COMPARAR: coloque a câmera igual à da imagem — studio_view screenshot com target/position, from [x,y,z] (posição da câmera) e
   fov — e rode studio_reference compare (crop [esq,topo,dir,base] em frações tira painéis do Studio do print). Para UI/jogo
   rodando use studio_play (shot) e passe o arquivo em shot. Leia o relatório: cores que faltam, brilho, horizonte, regiões mais
   diferentes (x%,y%) — corrija a MAIOR diferença primeiro, rode de novo. Pare quando a semelhança estabilizar (≥ 80 já é bem fiel)
   ou depois de ~5 voltas; avise o que não deu para igualar (texturas, malhas).
5. Registre em project_update_doc (world/ui) os caminhos criados e o que ficou diferente.`,

  sessoes: `Várias sessões do Claude e vários jogos
- A primeira sessão abre a ponte (porta 44877); as outras passam por ela sozinhas. Se ela fechar, outra assume em segundos.
- Várias janelas do Studio ficam conectadas juntas. Cada sessão usa: a janela fixada (studio_status use: "<lugar>",
  "auto" desfaz) > a do lugar ligado ao projeto > a única aberta. Com várias e nenhum critério: erro explicando.
- studio_status lista janelas (inUse) e sessões (último comando). Comandos de várias sessões na mesma janela vão em fila;
  o Ctrl+Z mostra "AI (<sessão>): …". Um jogo rodando (studio_play/playtest) trava só a janela dele.
- Mesmo jogo, várias sessões: combine quem faz o quê (tarefas com role), leia o script antes de editar (outra sessão pode
  ter mudado) e use studio_sync_status antes de studio_push_scripts.
- Memória: project_games list (seus jogos), open (troca o projeto desta sessão: memória, prints, testes, referências e
  studio-src), link/unlink (lugar do Studio). O projeto sem lugar é ligado sozinho na primeira conexão; se o Studio
  estiver em outro jogo, studio_status e project_get_context avisam. Pasta sem projeto mas lugar conhecido: dizem qual abrir.
- O chat do Studio tem "Para: <sessão>" quando há 2+ sessões; responda sempre com studio_chat_reply (vai para a janela
  que falou com você).`,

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
