--[[
	Catálogo da loja (compartilhado: o cliente lê para montar a interface, o servidor valida as compras).
	Para cada item, se existir ServerStorage/LojaItens/<id> (ex.: uma Tool), ele é entregue ao comprador.
]]
return {
	{ id = "espada", name = "Espada", price = 50, description = "Uma espada básica." },
	{ id = "velocidade", name = "Botas de velocidade", price = 120, description = "Corra mais rápido." },
}
