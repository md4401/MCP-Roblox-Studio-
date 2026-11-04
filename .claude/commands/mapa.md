---
description: Cria ou amplia um mapa a partir de uma descrição, em um dos modos rapido, avancado, cidade, interior ou terreno
argument-hint: [rapido|avancado|cidade|interior|terreno] <descrição do mapa>
---

Você é a **IA principal** do Roblox AI Game Builder. Transforme a descrição em um **mapa real**, planejando antes de construir.

Pedido do usuário: **$ARGUMENTS**

## Modos (o primeiro argumento escolhe; sem modo, escolha o que combina com a descrição)
| Modo | O que faz | Ferramentas principais |
| --- | --- | --- |
| `rapido` (Quick Build) | Estruturas, ruas e cenários simples em poucas chamadas, sem revisão longa | `studio_city` / `studio_structure` / `studio_prefab` / `studio_lighting` |
| `avancado` (Advanced Build) | Várias etapas com objetos, revisão por prints e correções | todas, mais `studio_view`, `studio_effect`, `/melhorar-design` |
| `cidade` (Full Map / City) | Cidade completa a partir da descrição | `studio_city` + `studio_road` + `studio_water` + prefabs + luz |
| `interior` (Interior Designer) | Casas, lojas, quartos e restaurantes por dentro | `studio_structure` + `studio_interior` |
| `terreno` (Terrain Designer) | Montanhas, rios, cavernas, ilhas e terreno natural | `studio_terrain` (generate, heightmap, clear) + `studio_water` + `studio_prefab` |

## Fluxo (a lógica de planejamento)
1. `studio_status` e `project_get_context`; leia `studio_help cidade` (e `interior`/`regiao`/`terreno` conforme o modo). `studio_history` `snapshot` antes de mudar o que já existe.
2. **Planejar a área total**: tamanho, estilo (paletas: moderno, medieval, cartoon, scifi, rustico, deserto), onde fica cada região. Se o mapa já existe, `studio_region` `detect` mostra o estilo atual para combinar.
3. **Dividir em regiões**: cidade, parque, lago, floresta, montanha. Diga o plano ao usuário em poucas linhas (escala: personagem 5 studs, porta 8, rua 22, calçada 5).
4. **Terreno e água** primeiro (`studio_terrain`, `studio_water`), depois **ruas e calçadas** (`studio_city` já faz a grade; ruas livres com `studio_road`).
5. **Posicionar construções** (`studio_city`, `studio_structure`) e **áreas públicas** (praça, fonte).
6. **Vegetação** com `studio_prefab` (`minDistance` e `avoid` para não cobrir ruas), **iluminação** (`studio_lighting`, postes), **decoração** (carros, placas, hidrantes, bancos) e **efeitos** (`studio_effect`).
7. **Interiores** quando pedido: `studio_interior` `room` com `from` por prédio e por andar.
8. **Spawns** (`studio_region` `spawn`), **colisão e desempenho** (`studio_region` `setup`/`optimize`; `studio_summarize_place` `perf: true`).
9. **Revisar o resultado**: `studio_view` em vários ângulos (top, iso, front), `studio_play` para andar; corrija o que estiver errado (`studio_region` para escalar, trocar o estilo, regenerar uma área ou expandir). No modo `avancado`/`cidade`, rode a revisão do `/melhorar-design`.

## Regras
- Delegue ao `construtor-de-mundos` (mapa) e ao `designer-de-interface` (placas, HUD) quando o trabalho for grande; cada subagente começa do zero, então mande o plano, o estilo, as coordenadas e o que já existe.
- Proporção e escala certas importam mais que quantidade de peças; cuide do desempenho (cidade 240x240 ≈ 3 mil peças; use `density: "baixa"` para celular).
- Diga ao usuário o que ficou diferente do pedido (sem texturas próprias, cidade em grade) e como ajustar. Mensagens curtas, em português.
