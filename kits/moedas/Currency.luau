--!strict
--[[
	Kit Moedas — moeda do jogo, salva pelo kit Dados.

	API (somente no servidor):
	  Currency.Get(jogador) -> número
	  Currency.Add(jogador, quantidade)            quantidade inteira > 0; retorna o novo saldo
	  Currency.Spend(jogador, quantidade) -> bool  false se o saldo for insuficiente
	  Currency.Changed:Connect(function(jogador, saldo) end)
]]

local ServerScriptService = game:GetService("ServerScriptService")

local PlayerData = require(ServerScriptService.Dados.PlayerData)
local Config = require(script.Parent.Config)

local Currency = {}

local changedEvent = Instance.new("BindableEvent")
Currency.Changed = changedEvent.Event

PlayerData.RegisterDefault(Config.DATA_KEY, Config.START_AMOUNT)

local function assertAmount(amount: number)
	if type(amount) ~= "number" or amount ~= amount or amount <= 0 or amount % 1 ~= 0 or amount == math.huge then
		error("[Moedas] a quantidade precisa ser um inteiro positivo", 3)
	end
end

function Currency.Get(player: Player): number
	return PlayerData.Get(player, Config.DATA_KEY) or 0
end

function Currency.Add(player: Player, amount: number): number
	assertAmount(amount)
	return PlayerData.Update(player, Config.DATA_KEY, function(current)
		return (current or 0) + amount
	end)
end

function Currency.Spend(player: Player, amount: number): boolean
	assertAmount(amount)
	if Currency.Get(player) < amount then
		return false
	end
	PlayerData.Update(player, Config.DATA_KEY, function(current)
		return (current or 0) - amount
	end)
	return true
end

PlayerData.Changed:Connect(function(player: Player, key: string, value: any)
	if key == Config.DATA_KEY then
		changedEvent:Fire(player, value)
	end
end)

return Currency
