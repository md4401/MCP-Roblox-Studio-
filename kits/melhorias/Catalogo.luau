-- Kit Melhorias — catálogo compartilhado (servidor e cliente). Edite à vontade.
-- valor = base + step × nível; preço do próximo nível = cost × growth ^ nível; max = nível máximo.
return {
	{
		id = "forca",
		name = "Força",
		description = "Dano de cada golpe ou limpeza",
		base = 1,
		step = 1,
		max = 50,
		cost = 25,
		growth = 1.35,
	},
	{
		id = "alcance",
		name = "Alcance",
		description = "Distância de uso das ferramentas",
		base = 10,
		step = 1,
		max = 15,
		cost = 40,
		growth = 1.4,
	},
	{
		id = "capacidade",
		name = "Mochila",
		description = "Quantos recursos cabem na mochila",
		base = 20,
		step = 10,
		max = 30,
		cost = 30,
		growth = 1.3,
	},
	{
		id = "velocidade",
		name = "Velocidade",
		description = "Velocidade de corrida",
		base = 16,
		step = 1,
		max = 14,
		cost = 50,
		growth = 1.45,
	},
}
