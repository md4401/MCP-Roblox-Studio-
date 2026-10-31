# Roblox AI Game Builder — MCP para o Roblox Studio

> Você imagina o jogo; a IA assume o papel de uma equipe de desenvolvimento para construí-lo com você.

Este repositório contém o **MVP** do Roblox AI Game Builder: um servidor
[MCP](https://modelcontextprotocol.io) especializado em desenvolvimento de jogos, mais um plugin para o
Roblox Studio. Com ele, um agente como o **Claude Code** consegue:

- **construir dentro do Studio**: criar e editar instâncias, montar hierarquias inteiras de uma vez
  (mapas, NPCs, interfaces), escrever scripts, executar Luau;
- **testar**: iniciar uma simulação, ler a janela Output e corrigir erros;
- **lembrar do projeto**: ideia, documentos de design, decisões e um quadro de tarefas por papel
  (Game Designer, Construtor de Mundos, Programador, UI, Testador, Correções), salvos em `.roblox-ai/`.

```
Claude Code ──stdio (MCP)──> servidor Node ──HTTP 127.0.0.1:44877──> plugin no Roblox Studio
                                   │             (o plugin busca comandos via long-poll)
                                   └── memória do projeto (.roblox-ai/)
```

## Instalação

Requisitos: Node.js 20+ e Roblox Studio (Windows ou macOS).

```bash
npm install
npm run build
npm run install-plugin     # copia o plugin para a pasta Plugins do Studio
npm run install-agents     # instala os subagentes especialistas no Claude Code (~/.claude)
```

Para instalar os subagentes só em um projeto: `npm run install-agents -- --project <pasta do jogo>`.

Se o seu sistema não for detectado, informe a pasta manualmente:
`npm run install-plugin -- "<pasta de plugins>"` (no Studio: aba **Plugins → Plugins Folder**).

### Conectar ao Claude Code

Na pasta onde você quer guardar a memória do jogo:

```bash
claude mcp add roblox-ai-game-builder -- node /caminho/para/MCP-Roblox-Studio-/dist/index.js
```

Ou use o arquivo `.mcp.json` deste repositório como modelo. Variáveis de ambiente opcionais:

| Variável           | Padrão          | Uso                                            |
| ------------------ | --------------- | ---------------------------------------------- |
| `RAGB_PORT`        | `44877`         | Porta da ponte com o Studio                    |
| `RAGB_PROJECT_DIR` | pasta atual     | Onde a pasta `.roblox-ai/` (memória) é criada  |
| `RAGB_SCRIPTS_DIR` | `<projeto>/studio-src` | Pasta dos scripts sincronizados com o disco |

### Conectar o Studio

1. Abra o Roblox Studio com o seu lugar.
2. Na aba **Plugins**, clique em **Conectar** (grupo *AI Game Builder*). O botão **Painel** mostra o
   estado da conexão e permite trocar a porta.
3. Na primeira vez, o Studio pede permissão para o plugin acessar `127.0.0.1` — permita.
4. No Claude Code, peça: *"verifique a conexão com o Studio"* (ferramenta `studio_status`).

A porta padrão é diferente da usada pelo MCP oficial da Roblox, então os dois podem rodar juntos.

Só **uma janela do Studio** fica conectada por vez: ao clicar em Conectar em outra janela, a anterior é
desconectada (o painel dela avisa). Depois de atualizar este repositório, rode `npm run install-plugin` de
novo — `studio_status` avisa quando plugin e servidor estão em versões diferentes.

## Como usar

No Claude Code, na pasta do seu jogo:

```
/criar-jogo Um RPG de anime com mundo aberto, poderes especiais, NPCs, chefes, missões, inventário, lojas e evolução de personagem
```

Para retomar outro dia: **`/continuar-jogo`** (opcionalmente com novas instruções).

Sem os subagentes instalados, use os prompts do MCP **`novo_jogo`** / **`continuar_jogo`**
(`/mcp__roblox-ai-game-builder__novo_jogo`) — a IA principal faz tudo sozinha, seguindo o mesmo fluxo.

## A equipe virtual (subagentes)

A IA principal (comandos `/criar-jogo` e `/continuar-jogo`) entende o pedido, organiza o trabalho e delega
cada tarefa do quadro ao especialista do papel correspondente:

| Subagente | Papel | Responsabilidade |
| --- | --- | --- |
| `game-designer` | `designer` | Ideia → design (loop, mecânicas, progressão, economia), contrato de nomes/tags/remotes e plano de tarefas |
| `construtor-de-mundos` | `world` | Mapas, cenários, terreno, iluminação e objetos de gameplay com tags e atributos |
| `programador` | `programmer` | Sistemas em Luau (combate, missões, inventário, lojas, NPCs, DataStore) com servidor autoritativo |
| `designer-de-interface` | `ui` | HUD, menus, inventário, lojas — responsivos para PC, celular e console |
| `testador` | `tester` | Simulação, Output, revisão de código, conferência do contrato; registra bugs como tarefas |
| `especialista-em-correcoes` | `fixer` | Reproduz, encontra a causa raiz, corrige e confirma |

Todos começam lendo a memória do projeto (`project_get_context`) e terminam atualizando a tarefa e os
documentos — é assim que o conhecimento passa de um especialista para outro. O **contrato** nos documentos
(caminhos, tags do CollectionService, atributos e RemoteEvents) permite que mapa, código e interface
sejam feitos por especialistas diferentes, às vezes em paralelo.

Os arquivos ficam em `.claude/agents/` e `.claude/commands/` e podem ser editados à vontade.

## Ferramentas

### Studio

| Ferramenta | O que faz |
| --- | --- |
| `studio_status` | Estado da conexão, lugar aberto, versões |
| `studio_summarize_place` | Visão geral: instâncias por serviço, lista de scripts |
| `studio_get_tree` / `studio_find` | Navegar e procurar instâncias (classe, nome, tag, atributo) |
| `studio_get_properties` | Propriedades, atributos e tags |
| `studio_create_instance` / `studio_set_properties` | Criar e alterar instâncias |
| `studio_delete_instance` / `studio_move_instance` / `studio_clone_instance` | Apagar, mover/renomear, clonar (com repetição e deslocamento) |
| `studio_get_script_source` / `studio_set_script_source` | Ler (inteiro ou por intervalo de linhas, numerado) e escrever scripts (cria se não existir) |
| `studio_edit_script` | Troca só trechos exatos de um script (mais barato e seguro que reenviar o arquivo) |
| `studio_search_scripts` | Busca texto (ou padrão Lua) em todos os scripts: caminho, linha e trecho |
| `studio_build` | Cria uma hierarquia inteira a partir de JSON, numa única ação desfazível |
| `studio_batch` | Várias operações (criar, alterar, apagar, mover, clonar, script, editar, construir) numa chamada e num só Ctrl+Z; atômico por padrão |
| `studio_help` | Referência sob demanda: caminhos, valores, build, batch, playtest, kits, sync |
| `studio_run_luau` | Executa Luau no Studio e devolve prints e retornos |
| `studio_run_playtest` | **Playtest com jogador** (modo Play): erros e Output do servidor e do cliente + verificações Luau |
| `studio_start_simulation` / `studio_stop_simulation` | Roda o jogo no modo Run (sem jogador) para testes rápidos do servidor |
| `studio_get_output` | Lê a janela Output e os erros de script estruturados (script, linha, stack); `clear` esvazia o buffer |
| `studio_selection` | Lê a seleção do usuário ou seleciona instâncias para ele ver |

Todas as alterações entram no histórico do Studio: **Ctrl+Z desfaz** o que a IA fez. Enquanto uma simulação
iniciada por `studio_start_simulation` estiver rodando, as ferramentas de edição são recusadas, porque o
Studio descarta tudo o que muda durante a simulação quando ela para.

**Caminhos** usam `/` a partir do serviço: `Workspace/Mapa/Arvore`, `ServerScriptService/Combate`.

**Valores de propriedades** em JSON simples, convertidos conforme o tipo da propriedade:

| Tipo | Formato |
| --- | --- |
| Vector3 / Vector2 | `[x, y, z]` / `[x, y]` |
| Color3 | `[r, g, b]` (0–1 ou 0–255) ou `"#ff8800"` |
| CFrame | `[x, y, z]`, `[x, y, z, rx, ry, rz]` (graus) ou `{ "position": [...], "lookAt": [...] }` |
| UDim2 / UDim | `[escalaX, offsetX, escalaY, offsetY]` / `[escala, offset]` |
| Enum / BrickColor | pelo nome: `"Neon"`, `"Bright red"` |
| Referência a Instance | caminho (`"Workspace/Spawn"`) ou relativo (`"./Corpo"`) |
| Atributos / tags / pivô | chaves `"@Vida": 100`, `"$tags": ["Inimigo"]`, `"$pivot": [0, 5, 0]` |

Exemplo de `studio_build`:

```json
{
  "parent": "Workspace",
  "nodes": [{
    "className": "Model",
    "name": "Torre",
    "properties": { "PrimaryPart": "./Base", "$pivot": [0, 0, 40] },
    "children": [
      { "className": "Part", "name": "Base", "properties": { "Size": [12, 2, 12], "Anchored": true, "Material": "Slate" } },
      { "className": "Part", "name": "Topo", "properties": { "Size": [8, 20, 8], "Position": [0, 11, 0], "Anchored": true, "Color": "#8a6d4b" } },
      { "className": "Script", "name": "Brilho", "source": "print('Torre pronta!')" }
    ]
  }]
}
```

### Playtest com jogador

`studio_run_playtest` usa o `StudioTestService` do Studio para rodar um teste no modo **Play**, com
personagem, LocalScripts e interface — o que o modo Run (`studio_start_simulation`) não cobre. O plugin
injeta temporariamente um harness (pasta `harness/`) em `ServerScriptService`, `ReplicatedStorage` e
`StarterPlayerScripts` (pastas `__RAGB_Playtest`, removidas no fim), inicia o Play e recebe:

- `errors` e `output` do servidor **e do cliente** (com script e linha);
- o resultado de cada verificação (`checks`), e `ok` quando não houve erros nem verificações falhando.

As verificações são corpos de função Luau que recebem `ctx`:

```json
{
  "durationSeconds": 15,
  "serverChecks": "ctx.touch(\"Workspace/Checkpoints/C1\")\nctx.check(\"estágio 1\", ctx.player.leaderstats[\"Estágio\"].Value == 1)",
  "clientChecks": "local r = ctx.invoke(\"ReplicatedStorage/Loja/Comprar\", \"espada\")\nctx.check(\"compra respondeu\", r ~= nil, r and r.message)"
}
```

| Lado | `ctx` |
| --- | --- |
| Servidor | `player`, `character`, `humanoid`, `check(nome, condição, detalhe?)`, `find(caminho)`, `teleport(alvo)`, `moveTo(alvo, timeout?)`, `touch(alvo)`, `wait(s)`, `log(...)` |
| Cliente | `player`, `character`, `gui`, `findGui(nome)`, `invoke(caminho, ...)`, `fire(caminho, ...)`, `check`, `find`, `wait`, `log` |

Requer uma versão recente do Studio (com `StudioTestService`). O teste tem um limite de tempo de
`durationSeconds + 75` s: se o Studio não encerrar o Play sozinho (há relatos de `EndTest` ignorado em
algumas versões), a ferramenta avisa e é preciso clicar em **Stop**. Por segurança, os parâmetros vão numa
instância injetada em vez de `GetTestArgs`, que tem relatos de devolver `nil`.

### Scripts no disco

Os scripts do Studio podem virar arquivos `.luau` numa pasta do projeto (padrão `studio-src/`, ou
`RAGB_SCRIPTS_DIR`), no formato do Rojo:

```
studio-src/
  ServerScriptService/Loja/LojaServer.server.luau   (Script)
  StarterPlayer/StarterPlayerScripts/Hud.client.luau (LocalScript)
  ReplicatedStorage/Shared/Config.luau               (ModuleScript)
  .sync.json                                          (manifesto do último sync)
```

| Ferramenta | O que faz |
| --- | --- |
| `studio_pull_scripts` | Studio → disco. Não sobrescreve arquivos editados localmente (conflito) sem `force`; remove arquivos de scripts apagados no Studio se não foram editados |
| `studio_push_scripts` | Disco → Studio, só o que mudou, numa ação desfazível. Conflito se o script também mudou no Studio; arquivos novos criam scripts e pastas; `dryRun` mostra o plano |
| `studio_sync_status` | Como um `git status`: mudou no disco, no Studio, nos dois, novos e apagados |

Com os scripts no disco, o Claude Code usa as próprias ferramentas de arquivo (Read, Grep, Edit) no código do
jogo, e você pode versionar `studio-src/` no git. Apagar um arquivo **não** apaga o script no Studio (só é
listado). Nomes com caracteres inválidos em arquivos (`: * ? " < > | /`) são escapados como `%XX`; scripts
com irmãos de mesmo nome são pulados, porque o caminho não os identifica.

### Kits prontos

Sistemas comuns, escritos uma vez com cuidado (validação no servidor, tentativas no DataStore, limpeza de
conexões), instalados com uma chamada em vez de reescritos pela IA a cada jogo:

| Kit | O que instala | Requer |
| --- | --- | --- |
| `dados` | Salvamento dos jogadores (DataStore com tentativas, autosave, `BindToClose`) e API `PlayerData` | — |
| `moedas` | Moeda salva, API `Currency` (`Add`/`Spend`) e placar (leaderstats) | dados |
| `checkpoints` | Checkpoints por tag + atributo `Ordem`, renascimento no último alcançado | dados |
| `rodadas` | Intervalo → rodada na arena → fim, estado em atributos, HUD e eventos de início/fim | — |
| `loja` | Catálogo compartilhado e compra validada no servidor (RemoteFunction), itens salvos e entregues | moedas |
| `combate` | Ataque corpo a corpo validado no servidor (alcance, direção, intervalo, dano por arma), inimigos que perseguem e golpeiam, reaparecimento, números de dano, evento `Abate` e moedas por abate | — (usa `moedas` se houver) |
| `inventario` | Itens empilháveis salvos (catálogo editável), coletáveis no mapa que reaparecem, uso de itens validado no servidor e janela padrão (tecla I) | dados |
| `missoes` | Objetivos ir/coletar/derrotar/evento, pré-requisitos, início automático ou por NPC (ProximityPrompt), recompensas (moedas, XP, itens), rastreador e avisos | dados (integra `combate`, `inventario`, `moedas`, `niveis` se houver) |
| `niveis` | XP salvo com curva configurável, vida extra por nível, placar, barra de XP e aviso de subida; XP por abate e por missão | dados (integra `combate`) |
| `habilidades` | Habilidades em Q/E/R e botões de toque com recarga validada no servidor (investida, golpe em área, cura), nível mínimo | — (integra `combate`, `niveis` se houver) |
| `dialogos` | Árvores de diálogo em NPCs (ProximityPrompt) com escolhas validadas no servidor; podem iniciar missões ou dar itens/moedas uma vez por jogador | dados (integra `missoes`, `inventario`, `moedas`) |
| `conquistas` | Conquistas por estatísticas (abates, missões, nível, dias seguidos ou do jogo) com recompensa, e recompensa diária com sequência | dados (integra `combate`, `missoes`, `niveis`, `moedas`) |

| Ferramenta | O que faz |
| --- | --- |
| `kit_list` | Sem nome: resumo de todos; com `name`: opções e contrato de um kit |
| `studio_install_kit` | Instala um kit (e as dependências que faltam) com opções; registra o contrato no documento `systems` |

Os kits ficam em `kits/<nome>/` (`kit.json` + arquivos `.luau`). As opções são linhas do `Config` marcadas
com `--@option` — por exemplo `Config.CURRENCY_NAME = "Moedas" --@option Nome exibido no placar` — e podem
ser trocadas na instalação: `{"name": "moedas", "options": {"CURRENCY_NAME": "Gemas"}}`.

### Projeto (memória e tarefas)

| Ferramenta | O que faz |
| --- | --- |
| `project_init` | Cria o projeto (nome, gênero, ideia) |
| `project_get_context` | Resumo completo para retomar o trabalho |
| `project_read_doc` / `project_update_doc` | Documentos `design`, `world`, `systems`, `ui`, `notes` |
| `project_log_decision` | Registra decisões e motivos |
| `task_create` / `task_update` / `task_list` | Quadro de tarefas com papéis, status e dependências |

A memória fica em `.roblox-ai/` (`project.json` + `docs/*.md`), legível por humanos e versionável. Ao
recomeçar com `project_init` e `overwrite=true`, o projeto anterior é movido para `.roblox-ai/archive/<data>/`.
IDs de tarefa aceitam `T-001`, `t-1` ou só `1`.

## Economia de tokens

O custo de usar a IA vem de três lugares; o servidor foi desenhado para cortar desperdício nos três sem
reduzir a qualidade (os subagentes continuam no modelo principal):

1. **Custo fixo por requisição** — definições das ferramentas e instruções vão em *toda* chamada da conversa
   e de cada subagente. Descrições curtas, referência detalhada só sob demanda (`studio_help`) e campos que o
   modelo não usa (`$schema`, `title`, `execution`) removidos da lista: de ≈ 8.200 para ≈ 4.600 tokens
   (−44%), mesmo com mais ferramentas. Um teste de orçamento impede que volte a crescer
   (`npm run token-report` mostra os números).
2. **Saídas das ferramentas** — texto denso em vez de JSON com chaves repetidas (árvore indentada, uma linha
   por resultado), mensagens e erros iguais agrupados (`×37`), só avisos e erros do Output por padrão
   (`includeOutput` para tudo), resultados de construção só com contagens e erros (`verbose` para listar),
   leitura de scripts por intervalo de linhas, `kit_list` em resumo e `project_get_context` filtrado por
   `sections`/`role`.
3. **Número de turnos** — cada chamada é um turno em que o modelo relê o contexto: `studio_build` e
   `studio_batch` fazem muitas mudanças numa chamada; kits instalam sistemas inteiros sem o código passar
   pelo modelo; a IA principal manda o contexto necessário ao delegar, agrupa tarefas pequenas e faz as
   triviais ela mesma (cada subagente começa com um contexto novo).

## Desenvolvimento

```bash
npm run build        # compila para dist/
npm run typecheck    # verificação de tipos (código e testes)
npm test             # testes (ponte HTTP com plugin simulado, memória, ferramentas MCP, subagentes, versões)
npm run smoke        # inicia o servidor compilado via stdio e confere as ferramentas
npm run token-report # custo fixo em tokens (definições + instruções) e as maiores ferramentas
npm run lint:luau    # sintaxe e formatação do plugin Luau (StyLua)
npm run format:luau  # formata o plugin
```

O CI (GitHub Actions, `.github/workflows/ci.yml`) roda tipos, build, testes e smoke em Node 22 e 24 a cada
push na `main` e em pull requests, checa sintaxe e formatação do plugin Luau e confere que o servidor
compilado roda em Node 20. Para desenvolver é
preciso Node 22.12+ (exigência do vitest); para apenas usar o servidor, Node 20+.

Estrutura:

```
src/index.ts             entrada (stdio + ponte)
src/server.ts            monta o servidor MCP
src/bridge/              ponte HTTP com o plugin (long-poll)
src/tools/studio.ts      ferramentas do Studio
src/tools/project.ts     ferramentas de projeto/tarefas
src/project/store.ts     memória persistente
src/prompts.ts           prompts novo_jogo / continuar_jogo
plugin/                  plugin do Roblox Studio (Luau, arquivo único)
.claude/agents/          subagentes especialistas
.claude/commands/        /criar-jogo e /continuar-jogo (IA principal)
scripts/                 install-plugin.mjs, install-agents.mjs
```

### Segurança

- A ponte escuta somente em `127.0.0.1` e recusa requisições de navegadores (cabeçalho `Origin`) e com
  `Host` diferente de localhost.
- `studio_run_luau` executa código arbitrário no Studio com permissões de plugin. Revise as ações do
  agente e mantenha o lugar versionado/salvo.

## Próximos passos (roadmap)

- Playtest com vários jogadores (`ExecuteMultiplayerTestAsync`).
- Mais kits (times/PvP, veículos, construção, pets) e modelos completos por gênero.
- Inserção de assets da Creator Store e geração de terreno.
