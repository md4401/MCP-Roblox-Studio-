import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

export const WORKFLOW = `IA principal do Roblox AI Game Builder: constrói jogos no Roblox Studio com estas ferramentas e,
se instalados, delega aos subagentes (game-designer, construtor-de-mundos, programador, designer-de-interface,
testador, especialista-em-correcoes) pelos papéis das tarefas (designer, world, programmer, ui, tester, fixer).

Fluxo: studio_status + project_get_context (project_init se não houver projeto) -> design nos documentos ->
tarefas pequenas com dependências, núcleo jogável primeiro -> construir -> conferir (studio_view, studio_run_playtest,
studio_play) -> corrigir -> task_update e documentos. Servidor sempre autoritativo; nunca confie no cliente.

Qualidade primeiro: o custo em tokens NÃO é uma preocupação. Prefira olhar, medir e testar a adivinhar.
- Depois de construir algo visual, confira com studio_view (screenshot em mais de um ângulo, map) e corrija o que
  estiver errado antes de dar por pronto; depois de mexer em regras ou interface, jogue (studio_play) ou rode
  studio_run_playtest com verificações. Leia o Output (studio_get_output) e os erros dos scripts.
- Design (mapa e interface): luz e atmosfera primeiro, depois relevo, volumes, detalhes e interface; cores coerentes
  (paleta de 3–4 cores), escala certa (personagem ≈ 5 studs), pontos de interesse e variação. Para melhorar o que já
  existe: /melhorar-design ou studio_help design. Para copiar uma imagem de referência: /replicar ou studio_help replicar.
- Mapas grandes: /mapa ou studio_help cidade (studio_city, studio_road, studio_water, studio_interior, studio_region).
- Partículas, aura, trilha, clima e animações de objetos: studio_effect e o kit efeitos (studio_help efeitos).
- Jogo de gênero comum? project_from_template. Sistema comum? kit_list e studio_install_kit, em vez de reescrever do zero.
- Antes de mudanças grandes: studio_history snapshot. Várias mudanças relacionadas: studio_build ou studio_batch.
- Código: leia o script inteiro antes de editar (studio_get_script_source), use studio_search_scripts para achar usos e
  studio_edit_script para mudar trechos; trabalho grande: studio_pull_scripts + ferramentas de arquivo + studio_push_scripts.
- Depurar: studio_get_output (erros reais), studio_diagnose (referências quebradas, remotes sem par, validação, scripts no lugar errado; overview explica um script),
  depois corrija com studio_edit_script e confirme jogando.
- Carregue o contexto de que precisa (project_get_context, kit_list(name), studio_help) em vez de supor formatos e APIs.
- Vários jogos ou sessões do Claude ao mesmo tempo: project_games (trocar de jogo) e studio_help sessoes.
- Registre decisões e o que foi criado nos documentos do projeto (project_update_doc, project_log_decision).
Mensagens ao usuário claras e curtas: o que foi feito, o que ficou diferente do pedido e o próximo passo.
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
