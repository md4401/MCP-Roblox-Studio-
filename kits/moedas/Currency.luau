--!strict
--[[
	Kit Moedas — moeda do jogo, salva pelo kit Dados.

	API (somente no servidor):
	  Currency.Get(jogador) -> número
	  Currency.Add(jogador, quantidade)            quantidade inteira > 0; retorna o novo saldo
	  Currency.Spend(jogador, quantidade) -> bool  false se o saldo for insuficiente
	  Currency.Changed:Connect(function(jogador, saldo) end)

	Multiplicadores (renascimento, pets, eventos…):
	  Currency.RegisterMultiplier(function(jogador) return 1.5 end)
	  Currency.Multiplier(jogador) -> produto de todos os multiplicadores registrados
	  Currency.AddBoosted(jogador, base) -> quantidade dada (base × multiplicador, arredondada, mínimo 1)
	  Currency.RefreshMultiplier(jogador)  atualiza o atributo "Multiplicador" do Player (para a interface)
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

local multipliers: { (Player) -> number } = {}

function Currency.RegisterMultiplier(fn: (Player) -> number)
	table.insert(multipliers, fn)
end

function Currency.Multiplier(player: Player): number
	local total = 1
	for _, fn in multipliers do
		local ok, value = pcall(fn, player)
		if ok and type(value) == "number" and value == value and value > 0 and value ~= math.huge then
			total *= value
		end
	end
	return total
end

function Currency.RefreshMultiplier(player: Player)
	player:SetAttribute("Multiplicador", math.floor(Currency.Multiplier(player) * 100 + 0.5) / 100)
end

function Currency.AddBoosted(player: Player, base: number): number
	if type(base) ~= "number" or base ~= base or base <= 0 or base == math.huge then
		error("[Moedas] a quantidade base precisa ser um número positivo", 2)
	end
	local amount = math.max(1, math.floor(base * Currency.Multiplier(player) + 0.5))
	Currency.Add(player, amount)
	return amount
end

PlayerData.Changed:Connect(function(player: Player, key: string, value: any)
	if key == Config.DATA_KEY then
		changedEvent:Fire(player, value)
	end
end)

return Currency
