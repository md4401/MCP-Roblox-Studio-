--[[
	Catálogo de habilidades (compartilhado: o cliente monta os atalhos, o servidor valida).
	  key            tecla (nome de Enum.KeyCode); no celular vira botão na tela
	  cooldown       recarga em segundos
	  kind           "dash" (investida), "area" (dano em volta), "heal" (cura)
	  requiresLevel  nível mínimo (usa o kit Níveis se instalado; sem ele, é ignorado)
]]
return {
	{ id = "investida", name = "Investida", key = "Q", cooldown = 4, kind = "dash", params = { speed = 90 } },
	{
		id = "golpe",
		name = "Golpe em área",
		key = "E",
		cooldown = 8,
		kind = "area",
		params = { radius = 12, damage = 35 },
		requiresLevel = 2,
	},
	{ id = "cura", name = "Cura", key = "R", cooldown = 15, kind = "heal", params = { amount = 40 } },
}
