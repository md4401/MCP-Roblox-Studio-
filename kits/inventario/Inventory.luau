--!strict
--[[
	Kit Inventário — API do servidor (dados salvos pelo kit Dados).

	  Inventory.Get(jogador) -> { [itemId]: quantidade }   cópia
	  Inventory.Count(jogador, itemId) -> número
	  Inventory.Add(jogador, itemId, n?) -> boolean        false se o item não existe ou não cabe
	  Inventory.Remove(jogador, itemId, n?) -> boolean     false se não houver o suficiente
	  Inventory.CanAdd(jogador, { {id, n}, ... }) -> boolean  todos cabem juntos? (não muda nada)
	  Inventory.Item(itemId) -> definição do catálogo ou nil
	Eventos (BindableEvents em ServerScriptService/Inventario):
	  ItemAdicionado:Fire(jogador, itemId, n)
	  ItemUsado:Fire(jogador, itemId)        quando o cliente usa um item (o jogo decide o efeito)
]]

local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerScriptService = game:GetService("ServerScriptService")

local PlayerData = require(ServerScriptService.Dados.PlayerData)
local Config = require(script.Parent.Config)
local Catalog = require(ReplicatedStorage.Inventario.Itens)

local Inventory = {}

local itemAdded = script.Parent:WaitForChild("ItemAdicionado") :: BindableEvent
local updatedRemote = ReplicatedStorage.Inventario:WaitForChild("Atualizado") :: RemoteEvent

local itemsById: { [string]: any } = {}
for _, item in Catalog do
	itemsById[item.id] = item
end

PlayerData.RegisterDefault(Config.DATA_KEY, {})

local function validCount(n: number?): number
	local count = n or 1
	if type(count) ~= "number" or count ~= count or count < 1 or count % 1 ~= 0 then
		error("[Inventário] a quantidade precisa ser um inteiro positivo", 3)
	end
	return count
end

function Inventory.Item(itemId: string): any
	return itemsById[itemId]
end

function Inventory.Get(player: Player): { [string]: number }
	return table.clone(PlayerData.Get(player, Config.DATA_KEY) or {})
end

function Inventory.Count(player: Player, itemId: string): number
	return (PlayerData.Get(player, Config.DATA_KEY) or {})[itemId] or 0
end

local function push(player: Player)
	updatedRemote:FireClient(player, Inventory.Get(player))
end

-- Cabem todos estes itens juntos? (lista de { id, n }). Não muda nada: use antes de dar uma recompensa com vários itens.
function Inventory.CanAdd(player: Player, items: { { id: string, n: number? } }): boolean
	local inventory = Inventory.Get(player)
	local slots = 0
	for _ in inventory do
		slots += 1
	end
	for _, entry in items do
		local item = itemsById[entry.id]
		local count = entry.n or 1
		if not item or type(count) ~= "number" or count < 1 then
			return false
		end
		local current = inventory[entry.id] or 0
		if current == 0 then
			slots += 1
			if slots > Config.MAX_SLOTS then
				return false
			end
		end
		if current + count > (item.maxStack or math.huge) then
			return false
		end
		inventory[entry.id] = current + count
	end
	return true
end

function Inventory.Add(player: Player, itemId: string, n: number?): boolean
	local count = validCount(n)
	local item = itemsById[itemId]
	if not item then
		warn(("[Inventário] item desconhecido: %s"):format(tostring(itemId)))
		return false
	end
	local inventory = Inventory.Get(player)
	local current = inventory[itemId] or 0
	if current == 0 then
		local slots = 0
		for _ in inventory do
			slots += 1
		end
		if slots >= Config.MAX_SLOTS then
			return false
		end
	end
	if current + count > (item.maxStack or math.huge) then
		return false
	end
	inventory[itemId] = current + count
	PlayerData.Set(player, Config.DATA_KEY, inventory)
	itemAdded:Fire(player, itemId, count)
	push(player)
	return true
end

function Inventory.Remove(player: Player, itemId: string, n: number?): boolean
	local count = validCount(n)
	local inventory = Inventory.Get(player)
	local current = inventory[itemId] or 0
	if current < count then
		return false
	end
	inventory[itemId] = if current - count > 0 then current - count else nil
	PlayerData.Set(player, Config.DATA_KEY, inventory)
	push(player)
	return true
end

return Inventory
