--[[
	Catálogo de conquistas (compartilhado com o cliente para exibição).
	  stat: estatística acompanhada. Automáticas: "abates" (kit Combate), "missoes" (kit Missões),
	        "nivel" (kit Níveis, maior nível alcançado), "dias" (dias seguidos jogando).
	        Outras: Achievements.Increment(jogador, "minha_stat", n) a partir do código do jogo.
	  goal: valor que desbloqueia; reward.moedas usa o kit Moedas se instalado.
]]
return {
	{
		id = "primeiro_abate",
		name = "Primeiro sangue",
		description = "Derrote um inimigo.",
		stat = "abates",
		goal = 1,
		reward = { moedas = 10 },
	},
	{
		id = "cacador_veterano",
		name = "Caçador veterano",
		description = "Derrote 50 inimigos.",
		stat = "abates",
		goal = 50,
		reward = { moedas = 100 },
	},
	{
		id = "aventureiro",
		name = "Aventureiro",
		description = "Conclua 5 missões.",
		stat = "missoes",
		goal = 5,
		reward = { moedas = 50 },
	},
	{
		id = "experiente",
		name = "Experiente",
		description = "Chegue ao nível 10.",
		stat = "nivel",
		goal = 10,
		reward = { moedas = 100 },
	},
	{
		id = "fiel",
		name = "Fiel",
		description = "Jogue 7 dias seguidos.",
		stat = "dias",
		goal = 7,
		reward = { moedas = 70 },
	},
}
