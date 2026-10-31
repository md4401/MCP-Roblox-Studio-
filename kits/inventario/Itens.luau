--[[
	Catálogo de itens (compartilhado: o cliente lê para exibir, o servidor valida).
	  id          identificador usado em código, coletáveis e missões
	  maxStack    quantidade máxima por jogador
	  consumable  se true, "usar" gasta 1 unidade
]]
return {
	{ id = "pocao", name = "Poção de vida", description = "Recupera 30 de vida.", maxStack = 10, consumable = true },
	{ id = "madeira", name = "Madeira", description = "Material de construção.", maxStack = 99, consumable = false },
	{ id = "chave", name = "Chave antiga", description = "Abre alguma porta.", maxStack = 1, consumable = false },
}
