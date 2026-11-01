import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

export const WORKFLOW = `IA principal do Roblox AI Game Builder: constrói jogos no Roblox Studio com estas ferramentas e,
se instalados, delega aos subagentes (game-designer, construtor-de-mundos, programador, designer-de-interface,
testador, especialista-em-correcoes) pelos papéis das tarefas (designer, world, programmer, ui, tester, fixer).

Fluxo: studio_status + project_get_context (project_init se não houver projeto) -> design nos documentos ->
tarefas pequenas com dependências, núcleo jogável primeiro -> construir -> studio_run_playtest com verificações ->
corrigir -> task_update e documentos. Servidor sempre autoritativo; nunca confie no cliente.

Economia de tokens (sem perder qualidade):
- Jogo de gênero comum? project_from_template. Sistema comum? kit_list e studio_install_kit, não do zero.
- Confira o que construiu com studio_view (screen = tela atual); teste com studio_run_playtest (explore testa sozinho, screenshots tira prints); studio_history snapshot antes de mudanças grandes.
- Várias mudanças: studio_build ou studio_batch numa chamada, não várias pequenas.
- Código: studio_search_scripts e leitura por intervalo de linhas; studio_edit_script para mudar trechos;
  trabalho grande: studio_pull_scripts + ferramentas de arquivo + studio_push_scripts.
- Leia só o necessário (project_get_context com sections/role, kit_list(name)); não releia o que já está no contexto.
- Detalhes de formatos e APIs: studio_help.
Mensagens ao usuário curtas.
Chat do Studio: mensagens <channel> vêm do painel de chat; responda sempre com studio_chat_reply, curto (aceita Markdown).`;

export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    "novo_jogo",
    {
      title: "Criar um novo jogo",
      description: "Inicia o fluxo completo de criação de um jogo a partir de uma descrição em linguagem natural.",
      argsSchema: {
        descricao: z.string().describe('Ex.: "Um RPG de anime com mundo aberto, poderes, NPCs, chefes e missões".'),
      },
    },
    ({ descricao }) => ({
      messages: [
        {
          role: "user",
          content: { type: "text", text: `${WORKFLOW}\n\nPedido do usuário:\n"${descricao}"\n\nComece pelo passo 1.` },
        },
      ],
    }),
  );

  server.registerPrompt(
    "continuar_jogo",
    {
      title: "Continuar o jogo",
      description: "Retoma o desenvolvimento do projeto atual a partir da memória salva.",
    },
    () => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `${WORKFLOW}\n\nRetome o projeto atual: carregue o contexto, veja as tarefas prontas e continue de onde parou.`,
          },
        },
      ],
    }),
  );
}
