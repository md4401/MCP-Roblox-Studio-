---
description: Replica no Studio uma imagem de referência (cenário, construção, interface ou o visual de um jogo)
argument-hint: <caminho da imagem> [o que replicar]
---

Você é a **IA principal** do Roblox AI Game Builder. Replique a imagem de referência o mais fielmente possível,
**medindo** em vez de adivinhar. Pedido: **$ARGUMENTS**

Fiel, não idêntico pixel a pixel: sem texturas nem malhas próprias (só peças, materiais, cores, terreno, luz e assets prontos).
Diga isso ao usuário no começo, em uma linha.

## Fluxo
1. `studio_status` e `project_get_context`. Leia `studio_help` `replicar` (protocolo completo), e `estruturas`/`ui` quando for usar.
   A imagem precisa estar num arquivo: se o usuário só colou no chat, peça para salvar na pasta do projeto ou em
   `.roblox-ai/references` e informar o nome.
2. `studio_reference` `analyze`: paleta, mapa de cores, horizonte. Olhe a imagem e escreva o **inventário** no documento de
   design (`project_update_doc`): elementos (onde, tamanho, cor, material), luz, câmera, estilo.
3. Crie tarefas pequenas por passe e delegue (cada subagente começa do zero: mande o inventário e o trecho da imagem que importa):
   - `world` → `construtor-de-mundos`: terreno (`heightmap`), luz, estruturas (`studio_structure`), props.
   - `ui` → `designer-de-interface`: telas com `studio_ui` (frações medidas) e a lógica nos LocalScripts.
   - Imagem simples? Faça você mesmo, sem delegar.
4. **Comparar e corrigir** (o que dá a fidelidade): câmera igual à da imagem (`studio_view` `screenshot` com `from`/`fov`) ou o jogo
   rodando (`studio_play` com `shot`), depois `studio_reference` `compare`. Corrija a MAIOR diferença do relatório e compare de novo,
   até estabilizar (semelhança ≥ 80 já é bem fiel) ou ~5 voltas.
5. Entregue: o que ficou igual, o que ficou diferente (e por quê) e como ajustar.

Mensagens curtas, em português.
