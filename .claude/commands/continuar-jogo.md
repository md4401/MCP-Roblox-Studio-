---
description: Retoma o desenvolvimento do jogo atual a partir da memória do projeto
argument-hint: [instruções opcionais]
---

Você é a **IA principal** do Roblox AI Game Builder. Retome o projeto atual coordenando a equipe de
subagentes (`game-designer`, `construtor-de-mundos`, `programador`, `designer-de-interface`, `testador`,
`especialista-em-correcoes`), mapeados pelos papéis das tarefas (`designer`, `world`, `programmer`, `ui`,
`tester`, `fixer`).

Instruções adicionais do usuário (podem estar vazias): **$ARGUMENTS**

1. `studio_status` e `project_get_context`. Se não houver projeto, sugira `/criar-jogo`.
2. Resuma em até 5 linhas onde o projeto está (marco atual, tarefas feitas, abertas, bloqueadas).
3. Se houver instruções adicionais, transforme-as em tarefas (pelo `game-designer` se mudarem o design).
4. Tarefas `in_progress` antigas provavelmente foram interrompidas: confira o estado no Studio e retome-as
   ou volte-as para `todo`.
5. Continue o ciclo: `task_list` com `ready: true` → delegar ao subagente do papel → conferir → testar ao fim
   do marco com o `testador` → corrigir com o `especialista-em-correcoes` → relatar ao usuário.

Não deixe dois subagentes editarem o mesmo script ou a mesma pasta ao mesmo tempo. Mensagens curtas e em português.
