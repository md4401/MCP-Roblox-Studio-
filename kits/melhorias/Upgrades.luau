--!strict
--[[
	Kit Melhorias — API do servidor (níveis salvos pelo kit Dados, pagos com o kit Moedas).

	  Upgrades.Level(jogador, id) -> nível (0 = nenhum)
	  Upgrades.Value(jogador, id) -> valor atual (base + step × nível) ou nil se o id não existir
	  Upgrades.Cost(id, nível) -> preço para sair desse nível
	  Upgrades.Buy(jogador, id) -> (ok, mensagem)
	  Upgrades.Reset(jogador)   volta tudo ao nível 0 (usado pelo kit Renascimento)
	Evento (servidor): ServerScriptService/Melhorias/Comprada:Fire(jogador, id, nível)
	  (nível 0 = Reset do renascimento: recalcule valores, mas não trate como compra)
]]

local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerScriptService = game:GetService("ServerScriptService")

local PlayerData = require(ServerScriptService.Dados.PlayerData)
local Currency = require(ServerScriptService.Moedas.Currency)
local Config = require(script.Parent.Config)
local shared = ReplicatedStorage:WaitForChild("Melhorias")
local Catalog = require(shared:WaitForChild("Catalogo"))
local Formulas = require(shared:WaitForChild("Formulas"))

local boughtEvent = script.Parent:WaitForChild("Comprada") :: BindableEvent

local Upgrades = {}

PlayerData.RegisterDefault(Config.DATA_KEY, {})

local byId: { [string]: any } = {}
for _, item in Catalog do
	byId[item.id] = item
end

function Upgrades.Item(id: string): any
	return byId[id]
end

function Upgrades.Level(player: Player, id: string): number
	local levels = PlayerData.Get(player, Config.DATA_KEY)
	local level = type(levels) == "table" and levels[id] or 0
	if type(level) ~= "number" or level ~= level then
		return 0
	end
	-- Se o max do catálogo baixou, quem já estava acima volta ao novo máximo.
	local item = byId[id]
	return math.clamp(math.floor(level), 0, if item then item.max else level)
end

function Upgrades.Value(player: Player, id: string): number?
	local item = byId[id]
	if not item then
		return nil
	end
	return Formulas.Value(item, Upgrades.Level(player, id))
end

function Upgrades.Cost(id: string, level: number): number
	local item = byId[id]
	if not item then
		error(("[Melhorias] melhoria desconhecida: %s"):format(tostring(id)), 2)
	end
	return Formulas.Cost(item, level)
end

function Upgrades.Publish(player: Player)
	for id in byId do
		player:SetAttribute("Melhoria_" .. id, Upgrades.Level(player, id))
	end
end

function Upgrades.Buy(player: Player, id: string): (boolean, string)
	local item = type(id) == "string" and byId[id] or nil
	if not item then
		return false, "Melhoria desconhecida."
	end
	if not PlayerData.IsLoaded(player) then
		return false, "Seus dados ainda estão carregando."
	end
	local level = Upgrades.Level(player, id)
	if level >= item.max then
		return false, ("%s já está no máximo."):format(item.name)
	end
	local cost = Formulas.Cost(item, level)
	if not Currency.Spend(player, cost) then
		return false, ("Faltam moedas: %s custa %d."):format(item.name, cost)
	end
	PlayerData.Update(player, Config.DATA_KEY, function(levels)
		local copy = table.clone(if type(levels) == "table" then levels else {})
		copy[id] = level + 1
		return copy
	end)
	Upgrades.Publish(player)
	boughtEvent:Fire(player, id, level + 1)
	return true, ("%s nível %d!"):format(item.name, level + 1)
end

function Upgrades.Reset(player: Player)
	if not PlayerData.IsLoaded(player) then
		return
	end
	PlayerData.Set(player, Config.DATA_KEY, {})
	Upgrades.Publish(player)
	for id in byId do
		boughtEvent:Fire(player, id, 0)
	end
end

return Upgrades
