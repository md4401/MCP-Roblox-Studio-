-- Kit Pets — catálogo compartilhado (servidor e cliente). Edite à vontade.
-- eggs: pets = {[petId] = peso}; a chance de cada pet é peso / soma dos pesos.
-- pets: bonus = multiplicador extra de moedas (0.25 = +25%); color = {r, g, b} de 0 a 255.
return {
	eggs = {
		{
			id = "basico",
			name = "Ovo Básico",
			price = 100,
			pets = { gato = 50, cachorro = 35, coelho = 12, dragao = 3 },
		},
		{ id = "raro", name = "Ovo Raro", price = 1000, pets = { raposa = 55, coruja = 35, unicornio = 9, fenix = 1 } },
	},
	pets = {
		gato = { name = "Gato", rarity = "Comum", bonus = 0.1, color = { 255, 190, 120 } },
		cachorro = { name = "Cachorro", rarity = "Comum", bonus = 0.15, color = { 170, 120, 80 } },
		coelho = { name = "Coelho", rarity = "Raro", bonus = 0.3, color = { 240, 240, 240 } },
		dragao = { name = "Dragão", rarity = "Lendário", bonus = 1, color = { 80, 200, 90 } },
		raposa = { name = "Raposa", rarity = "Raro", bonus = 0.5, color = { 240, 120, 40 } },
		coruja = { name = "Coruja", rarity = "Raro", bonus = 0.7, color = { 150, 110, 70 } },
		unicornio = { name = "Unicórnio", rarity = "Épico", bonus = 1.5, color = { 255, 150, 230 } },
		fenix = { name = "Fênix", rarity = "Mítico", bonus = 4, color = { 255, 80, 30 } },
	},
}
