--[[
	Catálogo de missões (compartilhado com o cliente para exibição).
	  objective.type:
	    "ir"        tocar uma peça com a tag ObjetivoMissao e atributo Alvo = target
	    "coletar"   ganhar itens do kit Inventário com id = target
	    "derrotar"  derrotar inimigos do kit Combate com atributo Tipo (ou nome) = target; "*" = qualquer
	    "evento"    progresso enviado pelo jogo: Quests.Progress(jogador, "evento", target, n)
	  reward: { moedas = n, xp = n, itens = { { id = "...", n = 1 } } }  (kits Moedas/Níveis/Inventário, se instalados)
	  requires: missões que precisam estar concluídas antes
	  autoStart: começa sozinha quando os requisitos são cumpridos (senão, por um DadorDeMissao)
]]
return {
	{
		id = "primeiros_passos",
		name = "Primeiros passos",
		description = "Chegue à praça da vila.",
		objective = { type = "ir", target = "Praca", amount = 1 },
		reward = { moedas = 10 },
		autoStart = true,
	},
	{
		id = "lenhador",
		name = "Lenhador",
		description = "Colete 5 madeiras.",
		objective = { type = "coletar", target = "madeira", amount = 5 },
		reward = { moedas = 25, itens = { { id = "pocao", n = 1 } } },
		requires = { "primeiros_passos" },
		autoStart = true,
	},
	{
		id = "cacador",
		name = "Caçador de goblins",
		description = "Derrote 3 goblins.",
		objective = { type = "derrotar", target = "Goblin", amount = 3 },
		reward = { moedas = 50, xp = 100 },
		requires = { "primeiros_passos" },
	},
}
