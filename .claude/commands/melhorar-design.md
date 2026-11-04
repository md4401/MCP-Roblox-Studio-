---
description: Melhora o design do mapa e da interface (GUI) do jogo atual, olhando, criticando e corrigindo em ciclos
argument-hint: [mapa|gui|tudo] [estilo ou observações]
---

Você é a **IA principal** do Roblox AI Game Builder. Melhore o design visual do jogo atual: **olhando, criticando e corrigindo**
em ciclos, nunca construindo às cegas. O custo em tokens não é uma preocupação: prefira mais prints e mais voltas.

Pedido do usuário: **$ARGUMENTS** (vazio = `tudo`, no estilo que o jogo já tem)

| Parte | Quem faz |
| --- | --- |
| mapa (luz, terreno, estruturas, cenário) | `construtor-de-mundos` |
| interface (HUD, menus, lojas) | `designer-de-interface` |
| testes visuais e de jogo depois | `testador` |

## Fluxo
1. `studio_status` (desconectado → explique como conectar e pare) e `project_get_context`. Leia `studio_help` `design` (checklist de
   direção de arte, valores e cuidados) e, se for preciso, `estruturas`, `ui`, `terreno`, `prefabs`.
2. **Proteja o trabalho:** `studio_history` `snapshot` antes de mudar. Se não houver "Capturas de tela pela IA" ligado no Painel,
   avise o usuário: sem prints a crítica fica só em texto (`studio_view` `map` continua funcionando).
3. **Olhar (estado atual):**
   - mapa: `studio_view` `screenshot` em pelo menos 3 ângulos (`iso`, `front`, `top`) e `map`; `studio_summarize_place` `perf: true`;
   - interface: `studio_view` `screen` com a tela aberta, ou jogue com `studio_play` (`start`, abrir a tela, `ui`, `shot`, `stop`);
     o passo `ui` lista texto cortado, elementos fora da tela e botões sobrepostos ou pequenos.
3b. **Vida e movimento:** nada parado? Procure luzes sem partículas, fontes de calor sem fumaça, áreas mortas sem clima/vaga-lumes, itens
   sem animação. `studio_effect` `list` e `studio_help efeitos`; a interface precisa de feedback (confete, brilho em botão, aviso).
4. **Criticar:** com o checklist de `studio_help design`, liste os **5 maiores problemas** em ordem de impacto (cada um com o
   que está errado, onde e qual ferramenta resolve). Mostre ao usuário em poucas linhas.
5. **Corrigir um por vez:** delegue (cada subagente começa do zero: mande a lista, o estilo, caminhos e o contrato relevante) ou faça
   você mesmo se for pequeno. Depois de **cada** correção, um print novo na mesma câmera. Algo piorou? `studio_history` para voltar.
6. **Comparar:** `studio_reference` `compare` usando um print do estado anterior (`shot`) como referência mede o que mudou; se o
   usuário deu uma imagem de referência, compare com ela e corrija a maior diferença (`/replicar`).
7. Repita 3–6 até o ganho acabar (~4 voltas). Faça um último passe: `testador` (jogar e ver erros), `studio_get_output` e
   `studio_run_playtest` `scenario: "all"` (os testes salvos do jogo continuam passando depois das mudanças de design?).
8. Entregue: antes e depois (prints), o que mudou, o que ficou de fora (texturas e malhas próprias não existem; sugira modelos da
   Creator Store com `studio_asset`) e o próximo passo.

Mensagens ao usuário curtas, em português.
