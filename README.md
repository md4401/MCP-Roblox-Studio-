# Roblox AI Game Builder — MCP para o Roblox Studio

[![CI](https://github.com/md4401/mcp-roblox-studio-/actions/workflows/ci.yml/badge.svg)](https://github.com/md4401/mcp-roblox-studio-/actions/workflows/ci.yml)

> Você imagina o jogo; a IA assume o papel de uma equipe de desenvolvimento para construí-lo com você.

Um servidor [MCP](https://modelcontextprotocol.io) especializado em jogos Roblox, mais um plugin para o
Roblox Studio. Com ele, o **Claude Code** consegue:

- **construir dentro do Studio**: criar e editar instâncias, montar mapas, NPCs e interfaces de uma vez,
  escrever scripts (com checagem de sintaxe) e executar Luau;
- **montar mundos**: terreno procedural, presets de iluminação, objetos prontos e modelos da Creator Store
  (com remoção de scripts suspeitos);
- **começar de um template** (obby, simulador, RPG, arena, "roube", "corte", "limpe") ou de **kits prontos**
  (20 sistemas: dados, moedas, combate, missões, pets, renascimento, roubo…);
- **ver o que construiu**: mapa em texto e capturas de tela (opcional);
- **testar**: playtest com um ou vários jogadores, Output estruturado, desfazer e snapshots;
- **lembrar do projeto**: design, decisões e um quadro de tarefas por papel, salvos em `.roblox-ai/`;
- **conversar com você pelo próprio Studio**: um painel de chat no Roblox Studio fala com o Claude Code.

```
                         ┌── memória do projeto (.roblox-ai/)
Claude Code ──stdio (MCP)──> servidor Node ──HTTP 127.0.0.1:44877──> plugin no Roblox Studio
     ▲                              ▲  (o plugin busca comandos por long-poll)        │
     └── canal (chat) ──────────────┴────────── painel "AI Chat" ◄────────────────────┘
```

## Índice

- [Início rápido](#início-rápido) · [Instalação passo a passo (Windows e macOS)](#instalação-passo-a-passo) ·
  [Atualizar](#atualizar) · [Desinstalar](#desinstalar)
- [Chat dentro do Studio](#chat-dentro-do-studio) · [Várias sessões e vários jogos](#várias-sessões-e-vários-jogos) ·
  [Como usar](#como-usar) ·
  [A equipe virtual](#a-equipe-virtual-subagentes) · [Ferramentas](#ferramentas)
- [Custo em tokens](#custo-em-tokens) · [Solução de problemas](#solução-de-problemas) ·
  [Desenvolvimento](#desenvolvimento) · [Segurança](#segurança) · [Roadmap](#próximos-passos-roadmap)

## Início rápido

Já tem Node.js (22 LTS recomendado; funciona a partir do 20), Git, o [Claude Code](https://code.claude.com/docs/en/quickstart) (com login) e o Roblox Studio?

**Windows (PowerShell)** — um comando por linha, esperando cada um terminar:

```powershell
git clone https://github.com/md4401/mcp-roblox-studio-.git
cd mcp-roblox-studio-
npm.cmd install
npm.cmd run build
npm.cmd run install-plugin
npm.cmd run install-agents
claude mcp add --scope user roblox-ai-game-builder -- node "$PWD\dist\index.js"
```

**macOS / Linux:** os mesmos comandos, com `npm` no lugar de `npm.cmd` e `"$PWD/dist/index.js"` no último.

Depois: reinicie o Studio, clique em **Plugins → Conectar** e, no Claude Code, rode `/criar-jogo <seu jogo>`.
É a sua primeira vez? Siga o [passo a passo completo](#instalação-passo-a-passo): cada passo diz **como saber que deu certo**.

## Instalação passo a passo

Leva uns 15 minutos. Os passos 1–4 são feitos **uma vez**; depois só o passo 5 (conectar o Studio) a cada sessão.
Os exemplos usam o **Windows PowerShell**; onde o macOS é diferente, está indicado.

### Antes de começar: 5 dicas para o Windows

1. **Use o PowerShell.** O prompt começa com `PS C:\…>`. Para abrir **já na pasta certa**: no Explorador de Arquivos,
   entre na pasta, clique na barra de endereço, digite `powershell` e aperte Enter (no Windows 11 também vale
   botão direito → *Abrir no Terminal*). Para saber onde está: `Get-Location`; para listar a pasta: `dir`.
2. **Um comando por linha.** O `&&` **não funciona** no Windows PowerShell 5.1 (dá o erro *"O token '&&' não é um
   separador de instruções válido"*). Cole/digite uma linha, espere terminar e só então a próxima.
3. **Use `npm.cmd` se o `npm` for bloqueado.** Se aparecer *"a execução de scripts foi desabilitada neste sistema"*
   (arquivo `npm.ps1`), troque `npm` por `npm.cmd` em todos os comandos — ou libere uma vez, só para o seu usuário:
   `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` (responda `S`). Este guia usa `npm.cmd` nos exemplos.
4. **Caminhos entre aspas.** Se o caminho tiver espaço ou acento, escreva-o entre aspas: `cd "C:\Users\Maria Silva\Downloads\jogo"`.
   O `cd` só entra em uma pasta que está **dentro da pasta atual** (ou use o caminho completo).
5. **Terminal novo depois de instalar algo.** Depois de instalar Node.js, Git ou Claude Code, feche e abra o
   PowerShell para ele enxergar o programa novo.

### Programas necessários

| Você precisa de | Como conferir | Como instalar no Windows |
| --- | --- | --- |
| **Node.js 22 LTS** (recomendado; o servidor funciona a partir do Node 20) | `node -v` mostra `v22` ou maior (`v20` também serve) | `winget install OpenJS.NodeJS.LTS` ou o instalador LTS de [nodejs.org](https://nodejs.org) |
| **Git** (ou baixe o ZIP, veja o passo 1) | `git --version` | `winget install Git.Git` ou [git-scm.com](https://git-scm.com/downloads/win) |
| **Claude Code**, com login | `claude --version` | `irm https://claude.ai/install.ps1 \| iex` (PowerShell) ou `winget install Anthropic.ClaudeCode`; depois rode `claude` e faça o login no navegador |
| **Roblox Studio** | abre e carrega um lugar | [create.roblox.com](https://create.roblox.com) |

- No **Node 20**, o `npm install` mostra um aviso `npm warn EBADENGINE … vitest` (a ferramenta de testes pede o Node 22): pode ignorar, o build e o servidor funcionam normalmente. No Node 22 ou mais novo o aviso não aparece.
- O Claude Code exige um plano pago (Pro, Max, Team ou Enterprise) ou uma chave de API do Console; o plano grátis do claude.ai não inclui.
- **Sem terminal?** Em vez do `claude`, dá para usar o **app de desktop** do Claude (aba Code): veja o [passo 4 (alternativa)](#passo-4-alternativa--usar-o-app-claude-code-sem-terminal). O Node.js continua necessário.
- O Git para Windows é opcional para o Claude Code, mas é o que usamos para baixar este projeto.
- No macOS: `brew install node git` e `brew install --cask claude-code` (ou `curl -fsSL https://claude.ai/install.sh | bash`).
- O plugin só existe para **Windows e macOS** (é o que o Roblox Studio suporta). No Linux dá para desenvolver e
  testar o servidor, mas não usar o Studio.

✅ **Deu certo se** `node -v`, `git --version` e `claude --version` mostram versões (um comando de cada vez).

### Passo 1 — Baixar e compilar

**Com Git (recomendado):** escolha onde guardar o projeto (por exemplo, a pasta Documentos) e baixe:

```powershell
cd "$HOME\Documents"
git clone https://github.com/md4401/mcp-roblox-studio-.git
cd mcp-roblox-studio-
```

**Sem Git:** no [GitHub do projeto](https://github.com/md4401/mcp-roblox-studio-) clique em **Code → Download ZIP**,
extraia, e abra o PowerShell **dentro** da pasta extraída (a que contém o `package.json`).

Agora instale as dependências e compile (cada comando na sua linha):

```powershell
npm.cmd install
npm.cmd run build
```

✅ **Deu certo se** o `npm.cmd install` termina com algo como `added … packages … found 0 vulnerabilities`, o
`npm.cmd run build` não mostra erros, e este comando responde `True`. São **normais** e podem ser ignorados: o aviso
`npm notice New major version of npm available` e, no Node 20, o `EBADENGINE` do vitest.

```powershell
Test-Path dist\index.js
```

Sem o `build`, o Claude Code não consegue iniciar o servidor.

### Passo 2 — Instalar o plugin no Studio

```powershell
npm.cmd run install-plugin
```

O comando copia o plugin para a pasta de plugins locais do Studio e grava nele o **código de pareamento** deste
computador (guardado em `~/.roblox-ai-game-builder/plugin-token`). O servidor só aceita o plugin que tem esse código:
sempre instale por este comando, e não copie o arquivo instalado para outra máquina.

| Sistema | Pasta padrão |
| --- | --- |
| Windows | `%LOCALAPPDATA%\Roblox\Plugins` (algo como `C:\Users\você\AppData\Local\Roblox\Plugins`) |
| macOS | `~/Documents/Roblox/Plugins` |
| Outra / não detectada | informe a pasta: `npm.cmd run install-plugin -- "<pasta>"` (no Studio: aba **Plugins → Plugins Folder**) |

✅ **Deu certo se** aparece `Plugin instalado em …\RobloxAIGameBuilder.lua` (confira com
`Test-Path "$env:LOCALAPPDATA\Roblox\Plugins\RobloxAIGameBuilder.lua"` → `True`).

Agora **feche o Roblox Studio por completo** (todas as janelas; confira na bandeja do sistema e no Gerenciador de
Tarefas) e abra de novo. Na aba **Plugins** devem aparecer os botões **Conectar**, **Painel** e **Chat** (grupo *AI Game Builder*).
Se não aparecerem, veja [Solução de problemas](#solução-de-problemas).

### Passo 3 — Instalar a equipe de especialistas (recomendado)

```powershell
npm.cmd run install-agents
```

Instala 6 subagentes (game designer, construtor de mundos, programador, designer de interface, testador e
especialista em correções) e os comandos `/criar-jogo`, `/continuar-jogo`, `/replicar`, `/melhorar-design` e `/mapa` em `%USERPROFILE%\.claude`
(vale para todos os projetos). Para instalar só em um jogo: `npm.cmd run install-agents -- --project "<pasta do jogo>"`.

✅ **Deu certo se** a saída termina com `11 arquivos instalados em …`. Sem isso o servidor funciona do mesmo
jeito, mas a IA principal faz tudo sozinha (veja [Como usar](#como-usar)).

### Passo 4 — Registrar o servidor no Claude Code

Isso diz ao Claude Code como iniciar o servidor MCP. Rode o comando **de dentro da pasta do projeto**
(a mesma do passo 1), para o `$PWD` apontar para ela:

| Terminal | Comando |
| --- | --- |
| **Windows PowerShell** | `claude mcp add --scope user roblox-ai-game-builder -- node "$PWD\dist\index.js"` |
| Windows cmd | `claude mcp add --scope user roblox-ai-game-builder -- node "%CD%\dist\index.js"` |
| macOS / Linux | `claude mcp add --scope user roblox-ai-game-builder -- node "$PWD/dist/index.js"` |

Não está na pasta do projeto? Escreva o caminho completo:
`claude mcp add --scope user roblox-ai-game-builder -- node "C:\Users\você\Documents\mcp-roblox-studio-\dist\index.js"`.

- **`--scope user`** deixa o servidor disponível em **qualquer pasta** de jogo. Sem ele, o Claude Code registra
  só para a pasta onde você rodou o comando e o servidor "some" nas outras.
- A memória do jogo (`.roblox-ai\`) e os scripts (`studio-src\`) ficam na pasta **onde você abre o `claude`**.
- Para mudar a porta, coloque `-e` **depois** do nome (antes do `--`):
  `claude mcp add --scope user roblox-ai-game-builder -e RAGB_PORT=45000 -- node "…"`. O `-e` logo antes do nome
  faz o Claude Code confundir o nome com uma variável.
- Sem o comando `claude mcp add` (por exemplo, no app de desktop): use um arquivo `.mcp.json` na pasta do jogo — veja o [passo 4 (alternativa)](#passo-4-alternativa--usar-o-app-claude-code-sem-terminal). O `.mcp.json` que vem neste repositório é só um modelo (usa caminho relativo e só funciona dentro da pasta do projeto).

Variáveis de ambiente opcionais do servidor:

| Variável           | Padrão          | Uso                                            |
| ------------------ | --------------- | ---------------------------------------------- |
| `RAGB_PORT`        | `44877`         | Porta da ponte com o Studio (mude também no Painel do plugin) |
| `RAGB_PROJECT_DIR` | pasta atual     | Onde a pasta `.roblox-ai/` (memória) é criada  |
| `RAGB_SCRIPTS_DIR` | `<projeto>/studio-src` | Pasta dos scripts sincronizados com o disco |

✅ **Deu certo se** `claude mcp list` mostra a linha `roblox-ai-game-builder … Connected` (✓). Se mostrar
`Failed to connect`, o caminho está errado ou faltou o `npm.cmd run build`. Para registrar de novo, rode
`claude mcp remove roblox-ai-game-builder --scope user` e repita o comando.

### Passo 4 (alternativa) — usar o app Claude Code, sem terminal

Prefere o **app de desktop** do Claude (aba **Code**) em vez do terminal? Dá para usar. O app **não precisa do
`claude` no PowerShell** nem do `claude mcp add`: ele lê o mesmo tipo de configuração de MCP do terminal
(`.mcp.json`), e o Node.js que você já instalou basta para o nosso servidor.

1. Instale o app: [Windows (x64)](https://claude.ai/api/desktop/win32/x64/setup/latest/redirect) (ARM64: baixe pela
   [página de download](https://claude.com/download)) ou macOS, e entre com a sua conta. A aba **Code** exige plano pago (Pro, Max, Team ou Enterprise).
2. Crie a **pasta do jogo** (por exemplo `C:\Users\você\Documents\meu-jogo`).
3. Dentro dela, crie um arquivo chamado `.mcp.json` (com o ponto no começo) com o caminho **completo** do
   `dist/index.js`, **com barras normais** (`/`, assim não precisa dobrar as barras invertidas). No PowerShell, dentro da pasta do jogo:

   ```powershell
   cd "C:\Users\você\Documents\meu-jogo"
   $json = @'
   {
     "mcpServers": {
       "roblox-ai-game-builder": {
         "command": "node",
         "args": ["C:/Users/você/Documents/mcp-roblox-studio-/dist/index.js"]
       }
     }
   }
   '@
   [System.IO.File]::WriteAllText("$PWD\.mcp.json", $json, (New-Object System.Text.UTF8Encoding $false))
   ```

   (Ou crie o arquivo no Bloco de Notas: em *Salvar como*, escolha **Todos os arquivos** e o nome `.mcp.json`,
   senão ele vira `.mcp.json.txt`.) Para mudar a porta, acrescente `"env": { "RAGB_PORT": "45000" }` ao lado de `args`.
4. No app, abra a aba **Code**, escolha **Local** e **Open folder…** → a pasta do jogo e inicie uma sessão.
   Na primeira vez, o app pede para **aprovar o servidor MCP do projeto**: aprove.
5. Pronto: o servidor sobe com a sessão. Siga para o [passo 5](#passo-5--conectar-o-studio) e, para conferir, peça
   *"verifique a conexão com o Studio"*.

**Como fica:** a memória do jogo (`.roblox-ai\`) e os scripts (`studio-src\`) são criados na pasta do jogo.
O app também lê servidores do `claude_desktop_config.json` (o arquivo de configuração do app de chat do Claude) e do
`~/.claude.json`, mas o `.mcp.json` na pasta do jogo é o jeito mais simples e o que recomendamos: o servidor sobe
dentro da pasta do jogo e a memória fica nela.

**Limitações do app:**

- O **[chat dentro do Studio](#chat-dentro-do-studio)** depende de uma opção do terminal (`--dangerously-load-development-channels`)
  que a documentação do app não lista. Para usar o chat, abra o Claude Code **pelo terminal** (`npm.cmd run chat`).
  Todo o resto (construir, kits, templates, playtest…) funciona pelo app.
- Os subagentes e o `/criar-jogo` vêm do passo 3 (`npm.cmd run install-agents`); digite `/` no app para ver se aparecem.
  Se não aparecerem, descreva o jogo normalmente: a IA principal faz o fluxo sozinha.
- Se o Node.js foi instalado com o app aberto, **feche e abra o app** para ele enxergar o `node`. Se ainda assim não achar, troque `"node"` pelo caminho
  completo, como `"C:/Program Files/nodejs/node.exe"`.
- O app e o terminal podem ficar abertos juntos: as sessões dividem a mesma ponte (veja
  [Várias sessões e vários jogos](#várias-sessões-e-vários-jogos)).

### Passo 5 — Conectar o Studio

> **Importante:** o servidor MCP **só existe enquanto o Claude Code está aberto** — é o Claude Code que o inicia.
> Por isso, **abra o Claude Code antes** (`claude` no terminal, em qualquer pasta, ou uma sessão local no app, e deixe a janela aberta). Sem ele, o painel do
> plugin mostra *"Aguardando servidor na porta 44877… (HttpError: ConnectFail)"*. É normal: assim que o Claude
> Code abrir, o plugin conecta sozinho em até uns 10 segundos.

1. Abra o Claude Code (`claude` no terminal, ou uma sessão local na pasta do jogo no app) e deixe a janela aberta.
2. Abra o Roblox Studio e um lugar (um *Baseplate* serve para testar). Tem que ser a janela de **edição**, não um teste Play.
3. Na aba **Plugins**, clique em **Conectar** (grupo *AI Game Builder*). Na primeira vez o Studio pergunta se o
   plugin pode acessar `127.0.0.1` (o seu próprio computador) — **permita**.
4. Clique em **Painel** para ver o estado.

✅ **Deu certo se** o painel mostra **Conectado (porta 44877)** e o botão **Conectar** fica aceso.
Se aparecer *"requisições HTTP bloqueadas"*, o acesso a `127.0.0.1` foi negado. Ajuste a permissão do plugin
*AI Game Builder* nas configurações de plugins do Studio (o lugar e o nome do menu variam conforme a versão do Studio)
e clique em **Conectar** de novo. Se não encontrar essa opção, reinstale o plugin (`npm.cmd run install-plugin`),
feche o Studio por completo e abra de novo.

Várias janelas do Studio podem ficar conectadas ao mesmo tempo, uma por jogo (veja
[Várias sessões e vários jogos](#várias-sessões-e-vários-jogos)). Se o painel disser que o plugin *não tem o código de
pareamento*, rode `npm.cmd run install-plugin` e reinicie o Studio. A porta padrão é diferente da do MCP oficial da
Roblox, então os dois podem rodar juntos.

### Passo 6 — Conferir tudo junto

Abra o Claude Code (`claude`) em qualquer pasta e peça: *"verifique a conexão com o Studio"*.

✅ **Deu certo se** a resposta (da ferramenta `studio_status`) traz o nome do seu lugar e a versão do plugin.
Se disser que o Studio não está conectado, volte ao passo 5. Dentro do Claude Code, `/mcp` lista os servidores
e mostra se o `roblox-ai-game-builder` está conectado. Se o próprio `claude` estiver com problema, `claude doctor` faz um diagnóstico.
Para testar só o servidor, sem Studio: `npm.cmd run smoke` (depois do build).

### Passo 7 — Criar o primeiro jogo

Crie uma pasta para o jogo e abra o Claude Code dentro dela:

```powershell
cd "$HOME\Documents"
mkdir meu-jogo
cd meu-jogo
claude
```

Dentro do Claude Code, digite:

```
/criar-jogo Um simulador de cortar árvores com pets, melhorias e renascimento
```

Prefere conversar pelo próprio Studio? Veja [Chat dentro do Studio](#chat-dentro-do-studio).

### Atualizar

Já tinha baixado o projeto? Na pasta dele, rode (um comando por linha):

```powershell
git pull
npm.cmd install
npm.cmd run build
npm.cmd run install-plugin
npm.cmd run install-agents
```

Depois **feche por completo e abra o Studio de novo** e **reabra o Claude Code**. O servidor continua registrado
(não precisa do passo 4 de novo). `studio_status` avisa quando plugin e servidor estão em versões diferentes.
**Vindo de uma versão anterior à 0.21:** o `npm.cmd run install-plugin` é obrigatório. O servidor passou a exigir o
código de pareamento, e o plugin antigo fica em *"Aguardando servidor… (HTTP 401)"* até ser reinstalado.
No macOS, use `npm` no lugar de `npm.cmd`. Se baixou o ZIP (sem Git), baixe o ZIP novo, extraia por cima e rode a
partir do `npm.cmd install`; se extrair em outra pasta, refaça o passo 4.

### Desinstalar

Windows PowerShell (um bloco por vez):

```powershell
claude mcp remove roblox-ai-game-builder --scope user
Remove-Item "$env:LOCALAPPDATA\Roblox\Plugins\RobloxAIGameBuilder.lua"
```

Se instalou os especialistas (passo 3):

```powershell
$agentes = "construtor-de-mundos", "designer-de-interface", "especialista-em-correcoes", "game-designer", "programador", "testador"
foreach ($a in $agentes) { Remove-Item "$env:USERPROFILE\.claude\agents\$a.md" -ErrorAction SilentlyContinue }
foreach ($c in "criar-jogo", "continuar-jogo", "replicar", "melhorar-design", "mapa") { Remove-Item "$env:USERPROFILE\.claude\commands\$c.md" -ErrorAction SilentlyContinue }
```

No macOS, os arquivos ficam em `~/Documents/Roblox/Plugins/RobloxAIGameBuilder.lua` e em `~/.claude/agents` e
`~/.claude/commands` (mesmos nomes, terminados em `.md`). A memória dos jogos (`.roblox-ai`) fica nas pastas dos jogos.

## Chat dentro do Studio

Dá para falar com o Claude **sem sair do Roblox Studio**. O servidor funciona como um *canal* do Claude Code
([channels](https://code.claude.com/docs/en/channels), em *research preview*): as mensagens digitadas no
painel entram na sua sessão do Claude Code, e as respostas voltam para o painel.

Windows PowerShell:

```powershell
cd "C:\Users\você\Documents\meu-jogo"                                   # a pasta do seu jogo
npm.cmd run chat --prefix "C:\Users\você\Documents\mcp-roblox-studio-"  # abre o Claude Code com o canal ligado
```

macOS / Linux:

```bash
cd ~/meu-jogo
npm run chat --prefix ~/mcp-roblox-studio-
```

(Dentro da pasta do repositório basta `npm.cmd run chat`. O Claude Code abre na pasta de onde você chamou o comando.
Os passos 1 e 4 da [instalação](#instalação-passo-a-passo) precisam estar feitos.)

1. Na primeira vez, o Claude Code mostra um aviso de canal em desenvolvimento: escolha
   **I am using this for local development** (o recurso está em testes, então canais próprios usam
   `--dangerously-load-development-channels`; o script já passa a opção certa).
2. No Studio, conecte o plugin e abra **Plugins → AI Game Builder → Chat** (painel **AI Chat**).
3. Escreva e envie (**Enter** envia, **Shift+Enter** quebra a linha; **↑** e **↓** repetem as mensagens enviadas).
   O botão **Seleção** manda junto as peças que você selecionou, com classe, tamanho, posição, número de filhos e, em
   scripts, o começo do código — por exemplo, selecione uma torre e escreva *"deixa isso maior"*.
4. **📎 Imagem** abre o seletor de arquivos do Studio: a imagem (PNG/JPEG, até 8 MB) vai para `.roblox-ai/references/`
   e o Claude recebe o caminho para ver, medir e replicar (`/replicar`). O texto da caixa vai junto como legenda.

**O que o painel mostra:**

- **Barra de status ao vivo:** *Desconectado* · *Aguardando o servidor* · *Claude pensando…* · *Trabalhando: construindo
  (12 ações · 40 s)* (o que o Claude está fazendo no Studio, em português) · *Respondeu* · *Pronto*.
- **Respostas com formatação:** negrito, itálico, `código`, blocos de código, listas, títulos e links sublinhados (o
  texto é escapado: nada vira marcação do Studio). Respostas longas são divididas em blocos. **Copiar** abaixo da
  resposta troca o balão por um texto selecionável (Ctrl+C); cada bloco de código tem o seu **Copiar código**.
- **↶ Desfazer esta resposta:** aparece no balão quando a resposta mudou o lugar e desfaz de uma vez só as alterações
  daquela resposta (cada uma aparece no Ctrl+Z como `AI: build #12`). Se você mexeu depois, ou o Claude já fez coisas
  mais novas, ele para e explica em vez de desfazer o que não é dele. O Claude fica sabendo do desfazer.
- **Atalhos que mudam com o momento:** *Testar jogo*, *Tirar print*, *Ver mapa* e *Desfazer*; depois de uma resposta
  que mudou o lugar, *Testar de novo* e *↶ Desfazer resposta*; com o jogo rodando, *Print agora*, *Ver interface* e
  *Parar o jogo*.
- **Comandos `/`:** `/testar [o quê]`, `/print`, `/mapa [descrição]`, `/desfazer` (a última resposta), `/limpar`,
  `/som` (liga/desliga o aviso sonoro) e `/ajuda`.
- **Tema claro/escuro:** as cores seguem o tema do Studio. Balões com nome e hora; a caixa de texto cresce.
- **Histórico:** as últimas 40 mensagens ficam salvas entre sessões do Studio (**Limpar** apaga).
- **Aviso de resposta nova:** com o painel fechado, o título vira **AI Chat •** e o botão da barra acende (**Abrir ao
  responder** abre o painel sozinho); com o painel aberto mas sem foco, o título vira **AI Chat • nova resposta**. Um
  som curto toca nos dois casos (`/som` desliga). Pedidos de permissão sempre abrem o painel.

**Permissões:** quando o Claude Code pede permissão para uma ação (rodar um comando, editar um arquivo), o
pedido aparece no painel com os botões **Permitir** e **Negar**; responder no terminal também funciona, vale
a primeira resposta. Só o plugin pareado com este computador (veja [Segurança](#segurança)) consegue enviar mensagens
ou respostas. O chat continua funcionando enquanto o Claude joga (`studio_play`) ou roda um playtest.

**Limitações:**

- O terminal com o Claude Code precisa ficar **aberto** (pode ficar minimizado): é ele que recebe as mensagens.
- Exige login com conta claude.ai ou chave de API do Console. Em planos Team/Enterprise, um administrador
  precisa ativar os channels; Amazon Bedrock, Google Cloud e Microsoft Foundry não têm channels.
- O recurso pode mudar enquanto estiver em testes. O painel guarda só as últimas 40 mensagens; o histórico completo
  fica na sessão do Claude Code.
- O terminal mostra só "enviado" quando o Claude responde; o texto da resposta aparece no Studio.
- Mensagens de até 4.000 caracteres, no máximo uma por segundo.

Sem o chat, tudo continua funcionando normalmente pelo terminal.

## Várias sessões e vários jogos

Dá para abrir **várias sessões do Claude Code ao mesmo tempo** — no mesmo jogo (uma constrói o mapa, outra programa)
ou cada uma num jogo, com uma janela do Studio por jogo.

- **Ponte compartilhada:** a primeira sessão abre a porta 44877 (o plugin continua falando só com ela). As outras
  percebem a porta ocupada, leem `~/.roblox-ai-game-builder/hub-44877.json` (um segredo legível só pelo seu usuário) e
  passam por ela. Se a primeira sessão fechar, uma das outras assume a porta sozinha em poucos segundos e o plugin
  reconecta; um comando que estava no meio do caminho pede para tentar de novo.
- **Várias janelas do Studio:** cada janela conecta e fica conectada (não derruba mais a outra). Cada sessão do
  Claude manda os comandos para:
  1. a janela que ela fixou (`studio_status` com `use: "<nome do lugar>"`; `"auto"` desfaz);
  2. senão, a janela do lugar ligado ao projeto dela;
  3. senão, a única janela aberta.

  Com várias janelas e nenhum critério, a ferramenta explica como escolher em vez de adivinhar.
- **Mesmo jogo, várias sessões:**
  - os comandos entram na fila da janela, em ordem;
  - o Ctrl+Z mostra quem fez cada alteração (`AI (Obby do Rafa): build #12`);
  - o `studio_status` lista as sessões e o último comando de cada uma;
  - a memória do projeto tem uma trava, para duas sessões não perderem o que a outra gravou.
- **Jogo rodando:** um `studio_play` ou playtest trava só a janela daquele jogo; as outras continuam editáveis.
- **Chat:** com duas ou mais sessões, a barra do painel mostra **Para: <sessão> ▾**. Clique para escolher quem recebe
  as mensagens; o padrão é a sessão ligada ao lugar daquela janela. As respostas e os pedidos de permissão dizem de
  qual sessão vieram, e o **Desfazer esta resposta** só desfaz as alterações daquela sessão.
- **Nome da sessão:** é o nome do projeto (ou da pasta). Para trocar, use `RAGB_SESSION_NAME`.

**Memória por jogo:**
- Cada pasta continua sendo um projeto (`.roblox-ai/`). Uma lista global, `~/.roblox-ai-game-builder/jogos.json`,
  guarda todos os seus jogos, com pasta, lugar ligado e última abertura.
- `project_games` faz quatro coisas:
  - `list`: mostra os seus jogos;
  - `open`: troca o projeto desta sessão sem reabrir o Claude; memória, prints, testes salvos, referências e
    `studio-src` passam a ser da pasta nova;
  - `link`: liga o projeto à janela do Studio em uso;
  - `unlink`: desfaz a ligação.
- Na primeira vez que o Studio conecta com um projeto sem lugar ligado, o lugar é ligado sozinho. Daí em diante:
  - se o Studio estiver em outro jogo, o `studio_status` e o `project_get_context` avisam;
  - se o Claude foi aberto na pasta errada (sem projeto) e o lugar aberto é de um jogo conhecido, eles dizem qual jogo
    abrir (`project_games open "<nome>"`).
- Lugares publicados são ligados pelo `placeId`; os não publicados, pelo nome do arquivo (não renomeie o arquivo, ou
  publique o lugar).

## Como usar

No Claude Code, na pasta do seu jogo:

```
/criar-jogo Um RPG de anime com mundo aberto, poderes especiais, NPCs, chefes, missões, inventário, lojas e evolução de personagem
```

Para retomar outro dia: **`/continuar-jogo`** (opcionalmente com novas instruções). Para copiar uma imagem de referência:
**`/replicar minha-imagem.png`** (veja [Replicar uma imagem de referência](#replicar-uma-imagem-de-referência)). Para deixar o mapa e a
interface mais bonitos: **`/melhorar-design`** (veja [Melhorar o design](#melhorar-o-design-do-mapa-e-da-interface)).

Sem os subagentes instalados, use os prompts do MCP **`novo_jogo`** / **`continuar_jogo`**
(`/mcp__roblox-ai-game-builder__novo_jogo`) — a IA principal faz tudo sozinha, seguindo o mesmo fluxo.

Outros pedidos que funcionam bem (por terminal ou pelo chat do Studio):

| Quero… | Peça algo como |
| --- | --- |
| Começar rápido | *"Comece pelo template `corte`: um simulador de cortar árvores com pets"* |
| Um gênero de nicho | *"Um jogo de roubar itens raros da base dos outros ('Roube um Item')"* |
| Mexer no mundo | *"Gere uma ilha com montanhas, ponha 30 pinheiros e deixe com luz de entardecer"* |
| Conferir o resultado | *"Mostre o mapa de cima"* ou *"tire uma captura isométrica da torre"* |
| Mudar com segurança | *"Faça um snapshot da vila e depois troque as casas por modelos melhores"* |
| Testar | *"Rode um playtest com 2 jogadores e veja se dá para roubar um item"* |
| Achar problemas | *"Analise o desempenho do mapa e me diga o que otimizar"* |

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
| `studio_summarize_place` | Visão geral: instâncias por serviço, lista de scripts; `perf` traz um relatório de desempenho com recomendações |
| `studio_get_tree` / `studio_find` | Navegar e procurar instâncias (classe, nome, tag, atributo) |
| `studio_get_properties` | Propriedades, atributos e tags |
| `studio_create_instance` / `studio_set_properties` | Criar e alterar instâncias |
| `studio_delete_instance` / `studio_move_instance` / `studio_clone_instance` | Apagar, mover/renomear, clonar (com repetição e deslocamento) |
| `studio_get_script_source` / `studio_set_script_source` | Ler (inteiro ou por intervalo de linhas, numerado) e escrever scripts (cria se não existir); a sintaxe é checada ao gravar |
| `studio_edit_script` | Troca só trechos exatos de um script (mais barato e seguro que reenviar o arquivo) |
| `studio_search_scripts` | Busca texto (ou padrão Lua) em todos os scripts: caminho, linha e trecho |
| `studio_build` | Cria uma hierarquia inteira a partir de JSON, numa única ação desfazível; `uniqueNames` dá um sufixo (`_2`) quando o nome já existe no pai, e `replaceExisting` apaga todos os homônimos antes |
| `studio_batch` | Várias operações (criar, alterar, apagar, mover, clonar, script, editar, construir) numa chamada e num só Ctrl+Z; atômico por padrão |
| `studio_history` | `undo`/`redo` (N passos) e snapshots: `snapshot` copia uma pasta/modelo, `restore` volta a ele, `list`, `delete` |
| `studio_chat_reply` | Responde no painel de chat do Studio (usada pelo Claude nas mensagens do [chat](#chat-dentro-do-studio)) |
| `studio_help` | Referência sob demanda: caminhos, valores, build, batch, playtest, ver, terreno, prefabs, kits, sync |
| `studio_diagnose` | **Diagnóstico estático** (sem executar): referências a instâncias que não existem, remotes sem par entre cliente e servidor, argumentos de remote sem validação, scripts no lugar errado, laços sem `task.wait`, DataStore sem `pcall`, backdoors; `overview` resume um script para explicar como ele funciona |
| `studio_run_luau` | Executa Luau no Studio e devolve prints e retornos |
| `studio_run_playtest` | **Playtest com jogador** (modo Play, `players` 1–8): erros e Output do servidor e dos clientes, verificações Luau, prints na hora certa (`ctx.shot`), interface (`checkUi`), desempenho e testes salvos (`save` / `scenario`, `all` para todos) |
| `studio_play` | **Jogar de verdade**: sessão ao vivo em que o Claude anda, vira a câmera, aperta prompts, usa ferramentas e tira prints, vendo o resultado de cada passo (`start` / `do` / `stop`) |
| `studio_start_simulation` / `studio_stop_simulation` | Roda o jogo no modo Run (sem jogador) para testes rápidos do servidor |
| `studio_get_output` | Lê a janela Output e os erros de script estruturados (script, linha, stack); `clear` esvazia o buffer |
| `studio_selection` | Lê a seleção do usuário ou seleciona instâncias para ele ver |

Scripts gravados por `studio_set_script_source`, `studio_edit_script`, `studio_build` e `studio_push_scripts`
são compilados (sem executar) e um erro de sintaxe volta na resposta com a linha — a IA corrige antes de seguir.
Snapshots ficam em `ServerStorage/__RAGB_Snapshots` (scripts não rodam lá); apague-os antes de publicar.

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

### Ver o que constrói

| Ferramenta | O que faz |
| --- | --- |
| `studio_view` | `screenshot`: aponta a câmera para um caminho ou posição (ângulo `iso`, `top` ou `front`; ou `from` = posição exata da câmera + `fov`, para reproduzir o ponto de vista de uma imagem), captura e devolve a **imagem** só da viewport; `screen`: captura **como está agora**, sem mexer na câmera; `map`: planta vista de cima em texto (materiais e alturas, por raycasts); `focus`: só aponta a câmera para mostrar algo ao usuário |

A captura de tela é **opcional e desligada por padrão**: só funciona depois que você liga **Capturas de tela pela
IA** no painel do plugin. Antes de capturar, o servidor **traz o Roblox Studio para a frente** (senão o print sairia do
terminal que está por cima) e, no **Windows, captura só a janela do Studio** (se não achar a janela, cai para a tela
principal); no macOS captura a tela principal depois de ativar o Studio. O Studio não pode estar minimizado. A câmera
volta à posição anterior depois do `screenshot`.

**Só a área do jogo:** por um instante o plugin desenha quatro quadradinhos magenta nos cantos da viewport; o servidor
os acha no print e recorta só a cena 3D (sem Explorer, Properties, Output e barras) — vale para o Windows, o macOS e o
Linux, e para os prints do Play. Se não achar os marcadores (plugin antigo, viewport coberta), devolve a imagem inteira
e avisa. **Conferência:** todo print avisa quando saiu quase preto, de uma cor só (tela de carregamento) ou igual ao
anterior (nada mudou); no Play, um print preto é refeito uma vez depois de 1 s. Usa PowerShell no Windows, `screencapture`/`sips` + `osascript` no
macOS e `import` (ImageMagick) ou `gnome-screenshot` no Linux; a imagem é reduzida para no máximo 1280 px e salva em
`.roblox-ai/screenshots/` (os 60 mais novos). O modo `map` não precisa de permissão.

### Mundo

| Ferramenta | O que faz |
| --- | --- |
| `studio_terrain` | Formas (`block`, `ball`, `cylinder`, `wedge`), `clear`, `paint` (troca material numa região) `generate`: ilha, montanhas, planície ou lago com ruído por semente, materiais por altura e água, e `heightmap`: relevo a partir de uma matriz de alturas/materiais (para copiar o mapa de uma imagem) |
| `studio_lighting` | Presets de iluminação: dia, entardecer, noite, nublado, neblina, neon (Lighting, Atmosphere, cor e bloom) |
| `studio_prefab` | 27 objetos prontos (árvore, arbusto, flores, grama alta, pedra, tronco, casa, poste, semáforo, cerca, muro, portão, banco, mesa de piquenique, barraca, lixeira, hidrante, placa, caixa de correio, cone, carro, ponte, torre, caixa d'água, estátua...); `count` espalha N com variação numa área, `minDistance` e `avoid` impedem sobreposição e plantar sobre ruas; sempre assentados no chão |
| `studio_structure` | **Prédio** com andares, janelas e porta de verdade (as paredes são montadas ao redor das aberturas, dá para entrar), **torre**, **muralha** com ameias, **arco** e **escada**, em 6 estilos (medieval, rustico, moderno, cartoon, scifi, deserto) |
| `studio_effect` | **Efeitos visuais** (58 prontos e ajustáveis): partículas (fogo, fumaça, faíscas, brilho, magia, cura, gelo, explosão, confete...), aura de corpo, trilhas, raios entre dois pontos, contorno/escudo/luz, clima (chuva, neve, neblina, folhas, vaga-lumes...) e animação de objetos por tag (girar, flutuar, pulsar...); `list`, `add`, `preview`, `remove` |
| `studio_city` | **Cidade planejada**: grade de quarteirões, ruas de mão dupla, calçadas com meio-fio, faixas de pedestre, lotes, prédios (altos no centro, casas na periferia) com a porta para a calçada, praça central com fonte, árvores e postes, carros e spawn |
| `studio_road` | **Ruas, calçadas, trilhas e ciclovias** por uma linha de pontos, com curvas suaves, faixas e meio-fio |
| `studio_water` | **Rio** (escava o terreno em curva), **lagoa**, **piscina** e **fonte** com jatos |
| `studio_interior` | **Cômodos mobiliados** (sala, quarto, cozinha, banheiro, escritório, loja, restaurante, bar...) e 30+ móveis; mobilia o interior de um prédio por andar |
| `studio_region` | **Editar partes do mapa**: escalar, trocar o estilo, detectar o estilo existente, regenerar uma área, expandir o mapa, spawns, colisão/sombra em lote e otimização |
| `studio_asset` | Creator Store: `search` por palavra e `insert` por ID |

**Modelos da Creator Store** podem trazer scripts maliciosos (backdoors). Por isso todo modelo inserido é
varrido: por padrão os scripts são **removidos** e listados, com os suspeitos marcados (`require` por ID,
`getfenv`, `loadstring`, `HttpService`…). `keepScripts: true` mantém os scripts, com aviso. A busca usa a API
pública da Creator Store; se ela falhar, a IA pede um ID do site.

### Templates por gênero

`project_from_template` (sem nome: lista) monta um núcleo jogável em uma chamada: cria o projeto (ou
complementa o atual), instala os kits, gera o terreno, constrói o mapa, espalha os objetos, aplica a
iluminação, escreve os documentos e cria as tarefas iniciais com papéis e dependências.

| Template | Inclui |
| --- | --- |
| `obby` | `checkpoints`, percurso com 3 checkpoints e lava |
| `simulador` | `moedas`, `inventario`, `loja`, coletáveis e ponto de venda |
| `rpg` | 8 kits (combate, missões, níveis, habilidades, diálogos, conquistas…), vila, ferreiro com diálogo e goblins |
| `arena` | `rodadas`, `combate` com PvP e `moedas`, arena com 8 spawns e luz neon |
| `roube` | `roubo`, `melhorias`, `renascimento`: 6 bases viradas para a loja central |
| `corte` | `coleta`, `mochila`, `melhorias`, `renascimento`, `pets`: floresta, pedras e ouro, ponto de venda, ovos |
| `limpe` | `limpeza`, `melhorias`, `renascimento`, `pets`: casa com 3 cômodos-zona, manchas e barreiras |

Depois a IA adapta o design e as tarefas ao seu pedido — o template é o ponto de partida, não o jogo final.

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
| Servidor | `player`, `players`, `character`, `humanoid`, `check(nome, condição, detalhe?)`, `find(caminho)`, `teleport(alvo)`, `moveTo(alvo, timeout?)`, `touch(alvo)`, `wait(s)`, `log(...)`, `mark(nome)`, `shot(nome)`, `timeLeft()`, `errorCount()`, `equip(nome?)`, `prompt(alvo)`, `act(op, dados?)`, `uiReport()`, `perf()`, `report(chave, valor)` |
| Cliente | `player`, `character`, `gui`, `findGui(nome)`, `invoke(caminho, ...)`, `fire(caminho, ...)`, `check`, `find`, `wait`, `log`, `prompt(alvo)`, `activate()`, `jump()`, `camera(posição, olharPara)`, `uiReport()` |

**Interface (`checkUi: true` ou `ctx.uiReport()`):** confere o que o jogador vê — texto que não cabe (`TextFits`),
elemento fora da tela ou cortado pelo pai, botões sobrepostos, texto com menos de 12 px e botões com menos de 32 px.
Com `checkUi`, cada problema vira uma verificação que falha.

**Desempenho (sempre):** o relatório traz FPS do cliente (mínimo/média/máximo), Heartbeat e memória do servidor,
instâncias e peças soltas no Workspace, e avisa FPS abaixo de 30 por 3 s ou mais, memória subindo 100 MB+, +2.000
instâncias durante o teste e mais de 150 peças soltas.

**Testes salvos (regressão):** `save: "loja"` guarda os parâmetros do teste em `.roblox-ai/tests/loja.json`;
`scenario: "loja"` roda de novo; `scenario: "all"` roda todos (até 10) e devolve a tabela passou/falhou com os detalhes
só das falhas. O testador e o `/melhorar-design` rodam `all` antes de dar algo por pronto.

Com `players` de 2 a 8, o teste usa `ExecuteMultiplayerTestAsync` (servidor local com vários clientes): o
servidor espera todos entrarem, `ctx.players` lista os jogadores e as verificações de cliente rodam em cada
um. O limite de tempo ganha 45 s.

Requer uma versão recente do Studio (com `StudioTestService`). O teste tem um limite de tempo de
`durationSeconds + 75` s: se o Studio não encerrar o Play sozinho (há relatos de `EndTest` ignorado em
algumas versões), a ferramenta avisa e é preciso clicar em **Stop**. Por segurança, os parâmetros vão numa
instância injetada em vez de `GetTestArgs`, que tem relatos de devolver `nil`.

### Jogar o jogo (andar, virar a câmera, prints)

`studio_run_playtest` roda um teste fechado e só devolve o relatório no fim. Para o Claude **jogar de verdade** use
`studio_play`: ele abre o modo Play e fica nele, controlando um jogador e vendo o resultado de cada passo.

| Ação | O que faz |
| --- | --- |
| `start` | Abre o Play (10–20 s) e conecta. Devolve posição, para onde a câmera aponta e o que há por perto |
| `do` | Executa até 12 passos (texto) e devolve ✓/✗ por passo + estado; `shot: true` tira um print no fim |
| `stop` | Encerra o Play e devolve o relatório final (erros, Output). Sem comandos por 5 min, encerra sozinho |

| Passo | Exemplo | O que faz |
| --- | --- | --- |
| `walk` | `walk Workspace/Loja`, `walk 10 0 -5` | Anda com desvio de obstáculos (alvo = caminho, tag, nome ou parte do nome) |
| `move` | `move forward 2` | Anda na direção da câmera por alguns segundos |
| `turn` / `pitch` | `turn right 90`, `pitch up 20` | Vira / inclina a câmera |
| `look` | `look Loja`, `look reset` | Aponta a câmera para um alvo / volta ao normal |
| `jump`, `use`, `equip` | `use 3` | Pula, usa a Tool (equipa uma se precisar) |
| `prompt`, `touch`, `teleport` | `prompt Vendedor` | Aperta o ProximityPrompt (anda até ele), toca uma peça, teletransporta |
| `wait`, `around`, `state` | `around 120` | Espera, lista o que há por perto (distância e lado), mostra o estado |
| `ui` | `ui` | Confere a interface na tela (texto cortado, fora da tela, botões sobrepostos ou pequenos) |
| `perf` | `perf` | FPS do cliente, servidor e memória até agora |
| `shot` | `shot` | Tira um print só da área do jogo naquele ponto (3+ prints numa chamada vêm também numa folha numerada) |

Exemplo: `start`; `do ["look Loja","walk Loja","prompt Loja","wait 1","shot"]`; `do ["turn 90","move forward 3","shot"]`; `stop`.

**Cuidados:** durante a sessão o Studio fica "dentro do jogo": comandos de edição são recusados até o `stop`. Para os
prints ligue **Capturas de tela pela IA** *antes* do `start`. O plugin liga o `HttpService` durante a sessão (o jogo fala
com o servidor MCP em `127.0.0.1`, com um token novo a cada sessão) e o desliga no fim. **Experimental:** andar, a câmera
própria, o desvio de obstáculos e os prompts dependem de APIs do Roblox que variam por jogo e não foram testados em um
Studio real nesta versão; se o `start` falhar, use `studio_run_playtest` com `explore`.

### Melhorar o design do mapa e da interface

**`/melhorar-design [mapa|gui|tudo] [estilo]`** faz o Claude olhar o que existe, criticar e corrigir em ciclos:

1. salva um `studio_history snapshot` (dá para voltar);
2. **olha**: prints do mapa em 3 ângulos (`iso`, `front`, `top`) mais `map` e `perf`; a interface com `studio_view screen` ou jogando
   com `studio_play` e `shot`;
3. **critica** com o checklist de direção de arte (`studio_help design`) e lista os 5 maiores problemas em ordem de impacto;
4. **corrige um por vez** (`construtor-de-mundos` para o mapa, `designer-de-interface` para a GUI), com um print novo depois de cada correção;
5. **compara** antes e depois com `studio_reference compare` e repete até o ganho acabar (cerca de 4 voltas);
6. entrega antes e depois, o que mudou e o que ficou de fora.

O checklist cobre, no **mapa**: luz e atmosfera, relevo, composição e ponto focal, escala, paleta, variação e repetição, densidade
de detalhes, legibilidade para o jogador e desempenho; na **interface**: hierarquia, contraste e tamanho de texto, paleta,
espaçamento e alinhamento, escala para celular, feedback e consistência.

Exemplos: `/melhorar-design mapa medieval`, `/melhorar-design gui cartoon colorido`, `/melhorar-design tudo`. Para o ciclo dar
resultado, ligue **Capturas de tela pela IA** no Painel. Sem prints, a crítica fica só em texto (o `map` continua funcionando).
**Limite:** o Claude não cria texturas nem malhas próprias; o acabamento vem de luz, cor, escala, variação e modelos prontos
da Creator Store. O resultado visual ainda não foi visto em um Studio real nesta versão.

### Efeitos visuais (partículas, aura, trilha, clima, tela e animação)

`studio_effect` põe efeitos prontos e ajustáveis no mapa; o kit **`efeitos`** cuida do que acontece **durante o jogo**.

| Categoria | Efeitos (exemplos) | Como entra |
| --- | --- | --- |
| Partículas | fogo, fumaça, faíscas, brilho, estrelas, magia, cura, veneno, gelo, explosão, poeira, bolhas, vapor, energia, dano, moedas, confete | `studio_effect add` em uma peça ou posição; em jogo `Efeitos.Tocar` |
| Aura (corpo) | fogo, gelo, sombra, luz, elétrica, arco-íris, ouro | `add ... forPlayers` ou atributo `Aura` do jogador |
| Trilha | rastro, neon, fogo, luz, vento | em Tool/projétil/NPC, ou atributo `Trilha` do jogador |
| Raio | elétrico, laser, corrente de energia | entre dois alvos ou posições |
| Luz | brilho de luz, contorno (Highlight), escudo (ForceField) | no objeto |
| Clima | chuva, neve, neblina, folhas, vaga-lumes, poeira no ar, cinzas | região no mapa, ou `Efeitos.Clima` (segue a câmera) |
| Animação | girar, flutuar, pulsar, balançar, brilho pulsante | tag + atributos no objeto |
| Tela e interface | flash, vinheta de dano, tremor, desfoque, transição, nível acima, confete, brilho em botão, aviso, número flutuante, anel de impacto | só em jogo (`Efeitos.Tela`, `Efeitos.Interface`) |

Exemplos de pedido: *"coloque fogo nas tochas e uma luz quente"*, *"aura dourada nos jogadores VIP"*, *"chuva fraca sobre a floresta"*,
*"confete e um aviso quando o jogador subir de nível"*, *"moedas girando e flutuando"*. O Claude vê o resultado com `studio_effect preview`
(rajada no editor) e `studio_view`, e em movimento com `studio_play`.

Com o kit instalado (`studio_install_kit efeitos`; a ferramenta instala sozinha quando precisa), ele se **liga aos outros kits**:
explosão ao derrotar inimigo, estrelas e aviso ao subir de nível, brilho ao coletar, moedas ao comprar ou vender, confete ao concluir
missão ou conquista, anel ao renascer, estrelas ao chocar pet. Tudo configurável (`kit_list efeitos`): qualidade das partículas
(baixa/média/alta), máximo de efeitos simultâneos, auras e trilhas padrão, clima inicial, ciclo de dia e noite.

**Limites e cuidados:** texturas só as embutidas do Roblox (brilho, fumaça, fogo) ou um ID de imagem seu (`texture`); sem sons e sem
upload automático. Aparência, cores e taxas são estimativas: ajuste com `color`, `scale` e `intensity`. Celular sofre com muitas
partículas (o `perf: true` do `studio_summarize_place` avisa acima de ~1500/s). A animação por tag é só visual (no cliente) e não
muda a colisão. **Não testado em um Studio real nesta versão:** a aparência dos efeitos, o caminho das texturas embutidas, o
`Emit`/pré-visualização no editor, trilhas e raios, o clima seguindo a câmera e o desempenho no celular.

### Depurar, explicar e corrigir

| Preciso… | Como |
| --- | --- |
| Ler os erros | `studio_get_output` (script, linha e stack); o playtest traz os erros do servidor e do cliente (`[client]`) |
| Achar a causa sem rodar o jogo | `studio_diagnose` (`check`): **referências** que não existem (com "você quis dizer…?"), **remotes** sem par entre cliente e servidor (ou inexistentes, ou de classe errada), **segurança** (argumento do cliente sem validar, moeda ou vida aplicada direto, `loadstring`/`require(número)`), **onde o script roda** (LocalScript no servidor, Script em ReplicatedStorage, API de cliente no servidor) e **qualidade** (`while true` sem `task.wait`, DataStore sem `pcall`) |
| Entender um script | `studio_diagnose` `overview` + `script`: serviços, `require`, funções com linha, eventos, remotes, tags e atributos; o Claude lê o código (`studio_get_script_source`) e explica |
| Corrigir o script que selecionei | `studio_selection` devolve a seleção; `studio_edit_script` corrige o trecho (com checagem de sintaxe); `studio_history` desfaz |
| Confirmar | `studio_run_playtest` / `studio_play` reproduzem e provam que sumiu |

O diagnóstico é **heurístico**: lê o código-fonte e a lista de instâncias, mas não executa Luau. Não vê referências montadas dinamicamente
(nomes guardados em variáveis ou gerados em laços) e ignora o que o próprio código cria em tempo de execução. Os achados vêm com
gravidade (erro, aviso, informação) e correção sugerida; confirme jogando. O próprio teste do projeto roda o diagnóstico nos 81 scripts dos
kits, que passam sem erros nem avisos. Ele entende handlers anônimos e funções com nome ligadas ao remote, segue o valor do cliente por
variáveis locais, e trata ouvintes ligados por laço (`for _, remote in ...`) como "não dá para conferir" em vez de erro.

### Cidades, ruas, água, interiores e edição de região

Para mapas grandes o Claude não "espalha peças": ele **planeja** (área, regiões, ruas, lotes, praça) e gera tudo alinhado, sem sobreposição.

| Quero… | Ferramenta | O que acontece |
| --- | --- | --- |
| Uma cidade inteira | `studio_city` | Grade de quarteirões, ruas de mão dupla com faixa amarela, calçadas com meio-fio, faixas de pedestre, lotes, prédios mais altos no centro e casas na periferia (porta para a calçada), praça central com fonte, bancos e árvores, árvores e postes nas calçadas, carros e spawn; devolve um mapa em texto da divisão |
| Ruas ou caminhos livres | `studio_road` | Rua, calçada, trilha (terra, pedra, madeira, areia, cascalho) ou ciclovia por pontos `[x, z]`, com curvas suaves |
| Rio, lagoa, piscina, fonte | `studio_water` | Rio e lagoa escavam o terreno e enchem de água; piscina e fonte são peças (a fonte tem jatos) |
| Mobiliar por dentro | `studio_interior` | 10 tipos de cômodo e 30+ móveis, só o que cabe e sem bater em outro; `from` + `floor` mobilia o interior de um prédio |
| Mais natureza e decoração | `studio_prefab` | 27 objetos; `minDistance` e `avoid` para não sobrepor nem cobrir ruas |
| Mexer no que já existe | `studio_region` | `scale` ("aumente esse prédio em 30%"), `restyle` (troca o estilo), `detect` (estilo do mapa existente), `clear` (regenerar uma área), `expand` (ampliar o mapa), `spawn`, `setup`/`optimize` |

O comando **`/mapa [rapido|avancado|cidade|interior|terreno] <descrição>`** segue o roteiro de planejamento: área total → regiões → terreno e água → ruas e
calçadas → construções → áreas públicas → vegetação → iluminação → decoração → revisão com prints. Exemplo: `/mapa cidade Uma cidade moderna para roleplay, com ruas
largas, prédios comerciais, casas, praça central, árvores, postes e calçadas`.

**Limites:** tudo é feito de peças (sem malhas nem texturas próprias); a cidade é uma grade planejada, não orgânica; uma cidade de 240x240 tem cerca de 2.400 a 4.000 peças
(use `density: "baixa"` para celular). **Não testado em um Studio real nesta versão:** a aparência e as proporções, o rio escavado no terreno, a escala por `ScaleTo` e o desempenho.
A geometria é conferida por testes automáticos (lotes fora das ruas, sem sobreposição, móveis dentro do cômodo e longe da porta).

### Replicar uma imagem de referência

Mande uma imagem (cenário, construção, interface ou o visual de outro jogo) e use **`/replicar <imagem>`**. O Claude
**mede** em vez de adivinhar e corrige em ciclos:

| Ferramenta | Para quê |
| --- | --- |
| `studio_reference` `analyze` | Lê a imagem e devolve a **paleta** (cor, nome e % da área), um **mapa de cores** em letras, o **horizonte** e o brilho |
| `studio_reference` `compare` | Compara o jogo com a referência e devolve um **painel lado a lado** (referência, jogo e diferença em vermelho) e um relatório: semelhança 0–100, cores que faltam, brilho, horizonte e as regiões mais diferentes (com `x%`, `y%`) |
| `studio_structure` | Prédios, torres, muralhas, arcos e escadas por medidas, nos estilos acima |
| `studio_terrain` `heightmap` | Relevo e materiais estimados da imagem |
| `studio_ui` | Tela inteira a partir de **frações medidas** na imagem (posição, tamanho, cor, cantos, contorno, degradê, texto, barras) dentro de uma moldura com a proporção da referência |
| `studio_view` `from` + `fov` | Câmera na mesma posição e abertura da imagem, para a comparação ser justa |

O ciclo: **levantar** (paleta, inventário de elementos, escala, luz, câmera) → **construir em passes** (terreno, luz,
volumes, detalhes, interface) → **comparar** com `studio_reference compare` → **corrigir a maior diferença** → repetir
até a semelhança estabilizar (80 ou mais já é bem fiel). Os prints do jogo rodando (`studio_play` com `shot`) também
entram na comparação, passando o arquivo em `shot`.

**Como passar a imagem:** salve o arquivo na pasta do projeto ou em `.roblox-ai/references/` (PNG ou JPEG, até 25 MB) e
diga o nome; só colar no chat não cria um arquivo que as ferramentas consigam ler. Para o `compare` use o campo `crop`
(frações `[esquerda, topo, direita, base]`) para tirar do print os painéis do Studio (Explorer, Properties).

**Limites, sem rodeios:** é **fiel, não idêntico pixel a pixel**. O plugin não cria texturas nem malhas próprias (precisaria
enviar assets ao Roblox), então o Claude usa peças, materiais, cores, terreno, iluminação e modelos prontos da Creator Store.
A medição de proporção a partir de uma foto única é aproximada, e o Roblox renderiza luz e sombra de um jeito próprio. A
comparação mede, por região, a cor, o claro/escuro e os contornos (se há objetos nos mesmos lugares e na mesma quantidade:
um mapa vazio com as cores certas não passa por fiel). Ela não "entende" objetos; quem interpreta é o Claude olhando
o painel. Nada disso foi testado em um Studio real nesta versão (as estruturas, o terreno por grade e o `from`/`fov` são
gerados e conferidos por testes automáticos de geometria, mas não vistos rodando).

### Testar o jogo e tirar prints

Além das verificações em Luau, o Claude consegue **ver o jogo rodando** e **testá-lo sozinho**:

| Quero… | Como | O que volta |
| --- | --- | --- |
| Print na hora certa | `ctx.shot("loja aberta")` nas `serverChecks` (ou `shotOnMark: true`: um print a cada `ctx.mark`) | até 6 imagens do que o jogador vê, com o nome dado, salvas em `.roblox-ai/screenshots/` |
| Prints por tempo (reserva) | `studio_run_playtest` com `screenshots: [10, 15, 20]` (segundos desde o envio; o Play leva ~6–12 s para abrir) | as mesmas imagens, cruzadas com a linha do tempo |
| Teste automático | `studio_run_playtest` com `explore: true` (duração padrão 45 s) | relatório do que foi visitado e do que mudou + um print de cada alvo |
| Ver a minha tela agora | `studio_view` com `mode: "screen"` | imagem da viewport do Studio como está |

Com 3 prints ou mais, a primeira imagem é uma **folha de contato** com todos numerados na ordem.

**Teste automático (`explore`):** o jogador nasce, e o teste procura peças com as tags dos kits (`Checkpoint`,
`ObjetivoMissao`, `PontoDeVenda`, `Coletavel`, `Recurso`, `OvoPet`, `NPCDialogo`, `SpawnRoubo`, `Inimigo`) e todo
`ProximityPrompt`, visita até 10 (no máximo 2 de cada família, do mais perto ao mais longe), **age em cada um**
(anda até lá, aperta o prompt, toca o checkpoint, equipa uma Tool e usa) e mostra o que mudou (placar, atributos,
vida) e os erros novos. As suas `serverChecks` rodam antes. Exemplo do relatório:

```
Exploração: chegou a 4/5 alvos
- Checkpoint1 (toque): chegou · placar Estágio 0→1
- PontoDeVenda (toque): chegou
- Ovo (prompt): chegou · ação sem efeito · o prompt não disparou (fora de alcance, desabilitado…)
Prints (📷 = pedido pelo jogo; os outros são cruzados com a linha do tempo do teste):
- print 1 · ≈ 9 s do Play · 📷 Checkpoint1 — .roblox-ai/screenshots/playtest-1-….png
```

**Como o print combina com o teste:** o próprio jogo pede o print pela ponte local (`ctx.shot`, o explore em cada alvo)
e espera ele sair, então a imagem mostra exatamente aquele momento. Os prints por tempo (`screenshots`) continuam como
reserva: o teste grava a hora de cada passo e o servidor a hora de cada print, e no fim os dois são cruzados ("print 2
≈ 14 s do Play, perto de PontoDeVenda"). Se um print saiu antes do jogo abrir, o relatório diz.

**Ações do jogador nas suas verificações (experimental):** servidor — `ctx.mark(nome)`, `ctx.timeLeft()`,
`ctx.equip(nomeDaTool?)`, `ctx.prompt(alvo)` (segura o ProximityPrompt e confirma pelo `Triggered`),
`ctx.act("activate" | "jump" | "camera", …)`; cliente — `ctx.prompt`, `ctx.activate()`, `ctx.jump()`, `ctx.camera(posição,
olharPara)`. **Não dá para clicar botões de interface** (o Roblox bloqueia a entrada simulada): use `ctx.invoke`/`ctx.fire`
e prints para ver a interface.

**Cuidados:** exige **Capturas de tela pela IA** ligado e o Studio visível (ele vai para a frente a cada print);
com vários jogadores (`players` > 1) só a janela principal é capturada. As ações do jogador usam APIs do Roblox que
variam por jogo; o relatório diz o que não funcionou em vez de esconder.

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
| `dados` | Salvamento dos jogadores (DataStore com tentativas, autosave, `BindToClose`, bloqueio de sessão entre servidores) e API `PlayerData` | — |
| `moedas` | Moeda salva, API `Currency` (`Add`/`Spend`) e placar (leaderstats) | dados |
| `checkpoints` | Checkpoints por tag + atributo `Ordem`, renascimento no último alcançado | dados |
| `rodadas` | Intervalo → rodada na arena → fim, estado em atributos, HUD e eventos de início/fim; com 2+ jogadores acaba quando sobra um (`LAST_STANDING`) | — |
| `loja` | Catálogo compartilhado e compra validada no servidor (RemoteFunction), itens salvos e entregues | moedas |
| `combate` | Ataque corpo a corpo validado no servidor (alcance, direção, intervalo, dano por arma), inimigos que perseguem e golpeiam, reaparecimento, números de dano, evento `Abate` e moedas por abate | — (usa `moedas` se houver) |
| `inventario` | Itens empilháveis salvos (catálogo editável), coletáveis no mapa que reaparecem, uso de itens validado no servidor, janela padrão (tecla I) e `Inventory.CanAdd` (cabem todos?) | dados |
| `missoes` | Objetivos ir/coletar/derrotar/evento, pré-requisitos, início automático ou por NPC (ProximityPrompt), recompensas (moedas, XP, itens — a missão espera espaço no inventário em vez de perder o item), rastreador e avisos | dados (integra `combate`, `inventario`, `moedas`, `niveis` se houver) |
| `niveis` | XP salvo com curva configurável, vida extra por nível, placar, barra de XP e aviso de subida; XP por abate e por missão | dados (integra `combate`) |
| `habilidades` | Habilidades em Q/E/R e botões de toque com recarga validada no servidor (investida, golpe em área, cura), nível mínimo | — (integra `combate`, `niveis` se houver) |
| `dialogos` | Árvores de diálogo em NPCs (ProximityPrompt) com escolhas validadas no servidor; podem iniciar missões ou dar itens/moedas uma vez por jogador | dados (integra `missoes`, `inventario`, `moedas`) |
| `conquistas` | Conquistas por estatísticas (abates, missões, nível, dias seguidos ou do jogo) com recompensa, e recompensa diária com sequência | dados (integra `combate`, `missoes`, `niveis`, `moedas`) |
| `melhorias` | Força, alcance, capacidade da mochila e velocidade compráveis com preço crescente, salvas, janela (tecla U) | moedas |
| `renascimento` | Renascer zera moedas (e melhorias/mochila, por opção) por um multiplicador permanente de moedas | moedas (integra `melhorias`, `mochila`) |
| `mochila` | Recursos com capacidade (melhorável) e pontos de venda que trocam tudo por moedas; HUD de carga | moedas (integra `melhorias`) |
| `pets` | Ovos no mapa com chances por raridade; pets salvos seguem o jogador e multiplicam moedas; janela (tecla P) | moedas |
| `coleta` | **"Corte/minere/quebre um…"**: objetos com vida golpeados com ferramenta (Machado incluso), barra de vida, recompensa dividida pelo dano de cada jogador (`SHARE_REWARD`) e reaparecimento | — (integra `mochila`, `melhorias`, `moedas`) |
| `limpeza` | **"Limpe um…"**: manchas que somem com o esfregão (incluso), moedas proporcionais, regeneração, zonas que liberam a próxima com barreiras | — (integra `dados`, `moedas`, `melhorias`) |
| `efeitos` | **Efeitos em jogo**: `Efeitos.Tocar/Anexar/Raio/Anel/Numero`, auras e trilhas por atributo do jogador, clima que segue a câmera, efeitos de tela (flash, vinheta, tremor, desfoque, transição) e de interface (confete, brilho, aviso), animação por tag e ligação automática com os outros kits (abate, nível, coleta, compra, missão...) | — |
| `roubo` | **"Roube um…"**: base por jogador com vagas, loja de itens que rendem moedas/s, roubo com entrega (conferida no servidor), devolução e tranca da base; o item roubado só sai dos dados do dono na entrega, e se o dono sai o roubo é cancelado | moedas |

Os multiplicadores são do kit `moedas`: `Currency.AddBoosted(jogador, base)` aplica todos os registrados
(`renascimento`, `pets`, e os que o jogo criar com `Currency.RegisterMultiplier`), então toda recompensa dos
kits já sai multiplicada.

| Ferramenta | O que faz |
| --- | --- |
| `kit_list` | Sem nome: resumo de todos; com `name`: opções e contrato de um kit |
| `studio_install_kit` | Instala um kit (e as dependências que faltam) com opções; registra o contrato no documento `systems` |

Os kits ficam em `kits/<nome>/` (`kit.json` + arquivos `.luau`). As opções são linhas do `Config` marcadas
com `--@option` — por exemplo `Config.CURRENCY_NAME = "Moedas" --@option Nome exibido no placar` — e podem
ser trocadas na instalação: `{"name": "moedas", "options": {"CURRENCY_NAME": "Gemas"}}`.

**Reinstalar** um kit (`studio_install_kit` de novo) atualiza o código dele e **mantém o que é do jogo**: os módulos de
conteúdo (catálogo da loja, missões, diálogos, itens, conquistas, pets, habilidades, melhorias, preços) ficam como
estão no lugar, e as opções já escolhidas continuam valendo, a não ser as que você passar de novo. `reset: true` faz a
reinstalação limpa. Cada kit tem uma versão, gravada na pasta instalada; a ferramenta avisa quando uma dependência
está numa versão antiga.

### Projeto (memória e tarefas)

| Ferramenta | O que faz |
| --- | --- |
| `project_init` | Cria o projeto (nome, gênero, ideia) |
| `project_get_context` | Resumo completo para retomar o trabalho (avisa se o Studio está em outro jogo) |
| `project_games` | Seus jogos em todas as pastas: `list`, `open` (troca o projeto da sessão), `link` / `unlink` (lugar do Studio) |
| `project_read_doc` / `project_update_doc` | Documentos `design`, `world`, `systems`, `ui`, `notes` |
| `project_log_decision` | Registra decisões e motivos |
| `task_create` / `task_update` / `task_list` | Quadro de tarefas com papéis, status e dependências |

A memória fica em `.roblox-ai/` (`project.json` + `docs/*.md`), legível por humanos e versionável. Ao
recomeçar com `project_init` e `overwrite=true`, o projeto anterior é movido para `.roblox-ai/archive/<data>/`.
IDs de tarefa aceitam `T-001`, `t-1` ou só `1`.

## Custo em tokens

**Desde a v0.13.0 o projeto não otimiza mais o uso de tokens: qualidade vem primeiro.** As descrições das
ferramentas e as instruções do servidor são completas (com exemplos, formatos e avisos), a IA principal é orientada a
olhar mais (vários prints, comparar antes e depois), jogar e testar mais, e a ler os scripts inteiros antes de editar.
O teste de orçamento (`test/budget.test.ts`) virou só um limite de sanidade, bem folgado, para pegar acidentes (por exemplo,
um texto gigante colado por engano). `npm run token-report` continua mostrando os números.

O que continua existindo, mas por outro motivo (menos turnos e mais rapidez, não economia): `studio_build` e
`studio_batch` fazem muitas mudanças numa chamada, os kits instalam sistemas inteiros sem o código passar pelo modelo, as
saídas das ferramentas são texto denso e agrupado (`×37`), e a referência detalhada de formatos fica em `studio_help`.
Se você usa um plano com limite de uso, o consumo sobe: use `/melhorar-design`, `/replicar` e o `studio_play` quando valer a pena.

## Solução de problemas

**Instalação (Windows em destaque)**

| Sintoma | O que fazer |
| --- | --- |
| *"O token '&&' não é um separador de instruções válido"* | Você está no Windows PowerShell 5.1: rode **um comando por linha** (sem `&&`) |
| *"a execução de scripts foi desabilitada neste sistema"* (`npm.ps1`) | Use `npm.cmd` no lugar de `npm` (`npm.cmd install`) ou rode uma vez `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` e responda `S` |
| `cd` diz *"Não é possível localizar o caminho … porque ele não existe"* | Você já está dentro da pasta ou escreveu o nome errado. Veja onde está com `Get-Location` e liste com `dir`; use o caminho completo entre aspas ou `cd ..` para subir |
| `git`, `node` ou `npm` "não é reconhecido" / "command not found" | Instale o programa ([Programas necessários](#programas-necessários)) e **abra um PowerShell novo**. Sem Git, baixe o ZIP (passo 1) |
| `claude` "não é reconhecido" | Ou o Claude Code não está instalado, ou a pasta dele não está no PATH. No PowerShell: `Test-Path "$env:USERPROFILE\.local\bin\claude.exe"`. **`False`** → instale: `irm https://claude.ai/install.ps1 \| iex` e abra um PowerShell novo. **`True`** → falta o PATH: `$p = [Environment]::GetEnvironmentVariable('PATH', 'User')` e depois `[Environment]::SetEnvironmentVariable('PATH', "$p;$env:USERPROFILE\.local\bin", 'User')`; feche e abra o PowerShell e confira com `claude --version` |
| `node -v` mostra uma versão menor que 20 | Instale a versão LTS do Node.js (`winget install OpenJS.NodeJS.LTS`), abra um terminal novo e rode `npm.cmd install` e `npm.cmd run build` de novo |
| `npm.cmd run build` dá erro de tipos/módulos | Rode `npm.cmd install` primeiro; confira que está na pasta do projeto (`dir package.json`) |
| `claude mcp list` mostra `Failed to connect` | O caminho do `dist\index.js` está errado ou faltou o build: `claude mcp remove roblox-ai-game-builder --scope user` e refaça o [passo 4](#passo-4--registrar-o-servidor-no-claude-code) |
| `MCP server … already exists` ao registrar | Já está registrado: remova com `claude mcp remove roblox-ai-game-builder --scope user` e adicione de novo |
| O servidor aparece em uma pasta e em outra não | Foi registrado sem `--scope user` (vale só para a pasta do comando): remova e registre com `--scope user` |
| `$PWD` não funciona | PowerShell: `"$PWD\dist\index.js"`; cmd: `"%CD%\dist\index.js"`; ou escreva o caminho completo entre aspas |
| Os botões do plugin não aparecem no Studio | Rode `npm.cmd run install-plugin`, feche o Studio **por completo** (bandeja do sistema inclusa) e abra de novo; compare a pasta com a de **Plugins → Plugins Folder** e, se for outra, copie o arquivo `RobloxAIGameBuilder.lua` para lá |
| `/criar-jogo` não existe no Claude Code | Rode `npm.cmd run install-agents` e reabra o Claude Code (ou use o prompt `novo_jogo`, veja [Como usar](#como-usar)) |
| O Firewall do Windows pergunta sobre o Node.js | A conexão com o Studio é local (`127.0.0.1`); pode cancelar ou permitir só em redes privadas |

**Conexão e uso**

| Sintoma | O que fazer |
| --- | --- |
| O painel mostra *"Aguardando servidor na porta 44877… (ConnectFail)"* | Nenhum servidor está rodando: ele só existe com o **Claude Code aberto**. Abra `claude` (qualquer pasta), deixe aberto e espere ~10 s: o painel conecta sozinho. Para conferir, com o Claude Code aberto: `curl.exe http://127.0.0.1:44877/health` deve mostrar `"ok":true` (no macOS: `curl`); se mostrar erro, rode `claude mcp list` e veja se o servidor está `Connected` |
| O chat diz *"Ainda sem servidor"* ou *"plugin desconectado"* | Mesma causa: Claude Code fechado ou plugin desconectado. Abra o Claude Code e confira se o **Painel** mostra *Conectado* antes de escrever no chat |
| `studio_status` diz que o Studio não está conectado | No Studio, aba Plugins → **Conectar**; confira a porta no **Painel** (padrão `44877`) |
| "A porta 44877 está ocupada por um programa que não é a ponte compartilhada" | Outra sessão do Claude com uma versão antiga do servidor (atualize: `npm.cmd run build` e reabra as sessões) ou outro programa na porta: veja quem usa no PowerShell com `netstat -ano \| findstr 44877`. A sessão tenta de novo sozinha a cada 5 s. Duas sessões da versão atual dividem a porta sem erro |
| "Não sei em qual janela do Studio executar" | Há várias janelas do Studio conectadas: `studio_status` com `use: "<nome do lugar>"`, ou `project_games link` para ligar o projeto àquela janela |
| O Studio pede/bloqueia acesso a `127.0.0.1` | Permita o acesso quando o Studio perguntar. Se negou, ajuste a permissão do plugin nas configurações de plugins do Studio (o painel mostra "requisições HTTP bloqueadas" se negado) |
| Mensagem de plugin/protocolo desatualizado | Rode `npm.cmd run build` e `npm.cmd run install-plugin`, depois reinicie o Studio ou reconecte |
| "Desconectado: esta janela reconectou em outra sessão" | A mesma janela conectou de novo (ou um plugin antigo em outra janela): clique em Conectar. Com o plugin atual, janelas diferentes ficam conectadas juntas |
| `studio_reference` diz *"não achei a imagem"* | Salve o arquivo (PNG/JPEG) na pasta do projeto ou em `.roblox-ai/references/` e passe o nome ou o caminho completo |
| A comparação sai ruim por causa dos painéis do Studio | Use `crop` (frações das bordas) ou esconda Explorer/Properties; deixe a câmera com `from`/`fov` iguais aos da imagem |
| Captura de tela falha | Ligue **Capturas de tela pela IA** no Painel; no Linux instale `imagemagick` ou `gnome-screenshot` |
| O print sai do terminal / de outra janela | Deixe o Studio aberto e **não minimizado**: o servidor o traz para a frente antes de capturar. Se ainda sair errado, atualize o plugin (`npm.cmd run install-plugin`) |
| `studio_play start` diz *"não consegui entrar no jogo"* | Atualize o plugin (`npm.cmd run install-plugin`) e reconecte; confirme que o Studio permitiu requisições a `127.0.0.1`; sem `StudioTestService`/Play travado use `studio_run_playtest` com `explore` |
| Durante o `studio_play` os outros comandos dizem *"sessão de jogo"* | É esperado: o Studio está dentro do Play. Encerre com `studio_play stop` (ou clique em Stop no Studio) |
| O print mostra o jogo ainda carregando | Use `ctx.shot("nome")` nas verificações (o print sai na hora certa); com `screenshots`, peça mais tarde (ex.: `[12, 18]`). O relatório avisa print preto ou de uma cor só |
| O print vem com a janela inteira e o aviso "não recortei a viewport" | Atualize o plugin (`npm.cmd run install-plugin`); confira que nada cobre os cantos da viewport (janelas flutuantes) |
| `explore` diz "o prompt não disparou" / "ação sem efeito" | Ações de jogador são experimentais: o prompt pode estar fora de alcance, desabilitado ou bloqueado por uma regra do jogo; confira o print e o Output |
| Chat sem resposta | O Claude Code foi aberto com `npm.cmd run chat` (veja [Chat dentro do Studio](#chat-dentro-do-studio))? O terminal está aberto? Em Team/Enterprise, um admin precisa ativar channels |
| Chat diz "plugin antigo" ou "servidor não tem o chat" | Rode `npm.cmd run build` e `npm.cmd run install-plugin` e reconecte |
| O painel fica em *"Aguardando servidor… (HTTP 401)"* ou diz que o plugin *não tem o código de pareamento* | O plugin instalado é de antes da 0.21 ou foi copiado à mão: rode `npm.cmd run install-plugin`, feche o Studio por completo e abra de novo. O `studio_status` também avisa quando isso acontece |
| Pedido de permissão não aparece no painel | Ele sempre aparece no terminal; no painel só se o chat estiver ligado e o Studio conectado |

## Desenvolvimento

> No Windows PowerShell, se o `npm` for bloqueado, use `npm.cmd` no lugar de `npm`.

```bash
npm run build        # compila para dist/
npm run typecheck    # verificação de tipos (código e testes)
npm test             # testes (ponte HTTP, memória, ferramentas MCP, subagentes, versões; com o Luau, kits e plugin executados)
npm run smoke        # inicia o servidor compilado via stdio e confere as ferramentas
npm run token-report # custo fixo em tokens (definições + instruções) e as maiores ferramentas
npm run lint:luau    # sintaxe e formatação do Luau (plugin, kits, harness, testes) com o StyLua
npm run format:luau  # formata o Luau
npm run luau:setup   # baixa e compila o Luau oficial (git, cmake e C++); depois o npm test EXECUTA os kits
```

**Testes que executam os kits.** `test/luau.test.ts` roda o código real dos kits (salvamento e bloqueio de sessão do
`dados`, `moedas`, `niveis`, `inventario`) com o Luau oficial, sobre um mock do Roblox em `test/luau/roblox.luau`
(serviços, eventos, `task` num relógio virtual, DataStore em memória com latência e falhas). Sem o binário (`npm run
luau:setup`, ou `LUAU_BIN=<caminho>`), esse teste é pulado; no CI ele é obrigatório. O mock cobre só lógica de servidor:
interface, física e replicação continuam precisando do Studio.

**Testes que executam o plugin.** `test/pluginLuau.test.ts` carrega o plugin inteiro (o mesmo arquivo que vai para a
pasta Plugins) com o Luau oficial sobre um mock permissivo do Studio (`test/luau/studio.luau`) e exercita os handlers e
o laço de conexão contra uma ponte falsa: o `/hello` com o código de pareamento, comandos leves atendidos no meio de um
pesado, e o terreno gerado coluna por coluna. Prova a lógica do plugin; a aparência e as regras do motor continuam
precisando de um Studio de verdade.

O CI (GitHub Actions, `.github/workflows/ci.yml`) roda tipos, build, testes e smoke em Node 22 e 24 a cada
push na `main` e em pull requests, checa sintaxe e formatação do Luau, executa os kits com o Luau oficial e confere
que o servidor compilado roda em Node 20. Para desenvolver é
preciso Node 22.12+ (exigência do vitest); para apenas usar o servidor, Node 20+.

Estrutura:

```
src/index.ts             entrada (stdio + ponte)
src/server.ts            monta o servidor MCP
src/bridge/              ponte HTTP com o plugin (long-poll)
src/tools/studio.ts      ferramentas do Studio
src/tools/project.ts     ferramentas de projeto/tarefas
src/tools/*.ts           kits, sync, histórico, ver, mundo, assets, templates, chat, help
src/chat.ts              canal do Claude Code (chat do Studio)
scripts/chat.mjs         npm run chat: abre o Claude Code com o canal ligado
src/prefabs.ts           objetos procedurais (studio_prefab)
src/presets/             presets de iluminação
src/templates.ts         templates por gênero
src/screenshot.ts        captura de tela por sistema operacional
src/shotCheck.ts         recorte da viewport pelos marcadores e conferência do print (preto, igual ao anterior)
src/scenarios.ts         testes salvos do studio_run_playtest (.roblox-ai/tests)
src/project/store.ts     memória persistente
src/prompts.ts           prompts novo_jogo / continuar_jogo
plugin/                  plugin do Roblox Studio (Luau, arquivo único)
.claude/agents/          subagentes especialistas
.claude/commands/        /criar-jogo, /continuar-jogo, /replicar, /melhorar-design e /mapa (IA principal)
scripts/                 install-plugin.mjs, install-agents.mjs
```

### Segurança

- A ponte escuta somente em `127.0.0.1` e recusa requisições de navegadores (cabeçalho `Origin`) e com
  `Host` diferente de localhost.
- `studio_run_luau` executa código arbitrário no Studio com permissões de plugin. Revise as ações do
  agente e mantenha o lugar versionado/salvo.
- Capturas de tela só com a opção ligada no painel do plugin (desligada por padrão); no Windows capturam só a janela
  do Studio, são recortadas na viewport quando os marcadores aparecem e ficam em `.roblox-ai/screenshots/` (apague
  quando quiser).
- A ponte compartilhada entre sessões do Claude usa rotas `/relay/*` que exigem o segredo de
  `~/.roblox-ai-game-builder/hub-<porta>.json` (gravado com permissão só para o seu usuário, trocado a cada hub novo).
- Imagens anexadas pelo chat só são aceitas se forem PNG ou JPEG de verdade (pelo conteúdo), até 8 MB, e ficam em
  `.roblox-ai/references/`.
- Scripts de modelos da Creator Store são removidos por padrão (`keepScripts` para manter, com aviso).
- O chat só aceita mensagens da sessão do Studio conectada (identificador aleatório), com limite de tamanho e
  de frequência; um pedido de permissão só é liberado com um identificador que o próprio Claude Code emitiu.
- **Pareamento do plugin:** a ponte só aceita o plugin que manda o código de pareamento deste computador
  (`~/.roblox-ai-game-builder/plugin-token`, legível só pelo seu usuário), que o `npm run install-plugin` grava dentro
  do arquivo do plugin. Sem isso, outro programa local podia se passar pelo Studio, escrever no chat do Claude e
  aprovar pedidos de permissão. Quem roda **como o seu usuário** consegue ler o código (como qualquer arquivo seu): a
  proteção é contra outros usuários da máquina e programas sem acesso aos seus arquivos. O `/health` não mostra
  identificadores de sessão.

## Próximos passos (roadmap)

- Mais kits (times, veículos, construção, tycoon) e mais templates (corrida, terror).
- Simulação de entradas no playtest (teclas e cliques) e comparação de capturas antes/depois.
- Testar no Studio real a captura da janela (Windows/macOS), o teste automático e o playtest multiplayer em várias versões.
