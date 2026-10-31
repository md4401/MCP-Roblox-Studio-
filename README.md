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
```

Se o seu sistema não for detectado, informe a pasta manualmente:
`npm run install-plugin -- "<pasta de plugins>"` (no Studio: aba **Plugins → Plugins Folder**).

### Conectar ao Claude Code

Na pasta onde você quer guardar a memória do jogo:

```bash
claude mcp add roblox-ai -- node /caminho/para/MCP-Roblox-Studio-/dist/index.js
```

Ou use o arquivo `.mcp.json` deste repositório como modelo. Variáveis de ambiente opcionais:

| Variável           | Padrão          | Uso                                            |
| ------------------ | --------------- | ---------------------------------------------- |
| `RAGB_PORT`        | `44877`         | Porta da ponte com o Studio                    |
| `RAGB_PROJECT_DIR` | pasta atual     | Onde a pasta `.roblox-ai/` (memória) é criada  |

### Conectar o Studio

1. Abra o Roblox Studio com o seu lugar.
2. Na aba **Plugins**, clique em **Conectar** (grupo *AI Game Builder*). O botão **Painel** mostra o
   estado da conexão e permite trocar a porta.
3. Na primeira vez, o Studio pede permissão para o plugin acessar `127.0.0.1` — permita.
4. No Claude Code, peça: *"verifique a conexão com o Studio"* (ferramenta `studio_status`).

A porta padrão é diferente da usada pelo MCP oficial da Roblox, então os dois podem rodar juntos.

## Como usar

Use o prompt **`novo_jogo`** (no Claude Code: `/mcp__roblox-ai__novo_jogo`) ou simplesmente peça:

> "Crie um RPG de anime com um mundo aberto, poderes especiais, NPCs, chefes, missões, inventário,
> lojas e evolução de personagem."

A IA segue o fluxo: carregar contexto → escrever o design → quebrar em tarefas → construir → simular e
ler o Output → corrigir → registrar o progresso. Para retomar outro dia, use **`continuar_jogo`**.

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
| `studio_get_script_source` / `studio_set_script_source` | Ler e escrever scripts (cria se não existir) |
| `studio_build` | Cria uma hierarquia inteira a partir de JSON, numa única ação desfazível |
| `studio_run_luau` | Executa Luau no Studio e devolve prints e retornos |
| `studio_start_simulation` / `studio_stop_simulation` | Roda o jogo (modo Run) para testar |
| `studio_get_output` / `studio_clear_output` | Lê a janela Output (prints, avisos, erros) |
| `studio_get_selection` / `studio_set_selection` | Seleção do usuário no Studio |

Todas as alterações entram no histórico do Studio: **Ctrl+Z desfaz** o que a IA fez.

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

### Projeto (memória e tarefas)

| Ferramenta | O que faz |
| --- | --- |
| `project_init` | Cria o projeto (nome, gênero, ideia) |
| `project_get_context` | Resumo completo para retomar o trabalho |
| `project_read_doc` / `project_update_doc` | Documentos `design`, `world`, `systems`, `ui`, `notes` |
| `project_log_decision` | Registra decisões e motivos |
| `task_create` / `task_update` / `task_list` | Quadro de tarefas com papéis, status e dependências |

A memória fica em `.roblox-ai/` (`project.json` + `docs/*.md`), legível por humanos e versionável.

## Desenvolvimento

```bash
npm run build      # compila para dist/
npm test           # testes (ponte HTTP com plugin simulado, memória, ferramentas MCP)
```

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
scripts/install-plugin.mjs
```

### Segurança

- A ponte escuta somente em `127.0.0.1` e recusa requisições de navegadores (cabeçalho `Origin`) e com
  `Host` diferente de localhost.
- `studio_run_luau` executa código arbitrário no Studio com permissões de plugin. Revise as ações do
  agente e mantenha o lugar versionado/salvo.

## Próximos passos (roadmap)

- Subagentes especialistas do Claude Code (Game Designer, Construtor de Mundos, Programador, UI,
  Testador, Correções) usando estas ferramentas.
- Testes de jogo com jogador (Play) e verificações automáticas.
- Modelos/kits prontos por gênero (RPG, simulador, tycoon, obby, sobrevivência).
- Inserção de assets da Creator Store e geração de terreno.
