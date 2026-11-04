--!strict
--[[
	Kit Níveis — API do servidor (XP salvo pelo kit Dados).

	  Levels.GetXP(jogador) -> XP total
	  Levels.GetLevel(jogador) -> nível
	  Levels.AddXP(jogador, n) -> níveis ganhos (0 se nenhum)
	  Levels.XPForLevel(nível) -> XP total necessário para chegar a esse nível
	Evento (servidor): ServerScriptService/Niveis/SubiuDeNivel:Fire(jogador, nível)
	Atributos replicados no Player (para a interface): Nivel, XP, XPNivel (início do nível), XPProximo.
]]

local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerScriptService = game:GetService("ServerScriptService")

local PlayerData = require(ServerScriptService.Dados.PlayerData)
local Config = require(script.Parent.Config)

local levelUpEvent = script.Parent:WaitForChild("SubiuDeNivel") :: BindableEvent
local levelUpRemote = ReplicatedStorage:WaitForChild("Niveis"):WaitForChild("SubiuDeNivel") :: RemoteEvent

local Levels = {}

PlayerData.RegisterDefault(Config.DATA_KEY, 0)

-- XP total para chegar a cada nível (nível 1 = 0 XP), calculado uma vez (antes, cada GetLevel refazia milhares de potências).
local thresholds: { number } = { 0 }
for level = 2, math.max(1, Config.MAX_LEVEL) do
	thresholds[level] = thresholds[level - 1] + math.floor(Config.XP_BASE * Config.GROWTH ^ (level - 2))
end

function Levels.XPForLevel(level: number): number
	local wanted = math.max(1, math.floor(level))
	if thresholds[wanted] then
		return thresholds[wanted]
	end
	-- Acima do nível máximo (só para consulta): continua a curva a partir do último limite conhecido.
	local total = thresholds[#thresholds]
	for current = #thresholds, wanted - 1 do
		total += math.floor(Config.XP_BASE * Config.GROWTH ^ (current - 1))
	end
	return total
end

-- Busca binária no limite: o maior nível cujo XP necessário já foi atingido.
local function levelFromXP(xp: number): number
	local low, high = 1, #thresholds
	while low < high do
		local middle = (low + high + 1) // 2
		if xp >= thresholds[middle] then
			low = middle
		else
			high = middle - 1
		end
	end
	return low
end

function Levels.GetXP(player: Player): number
	return PlayerData.Get(player, Config.DATA_KEY) or 0
end

function Levels.GetLevel(player: Player): number
	return levelFromXP(Levels.GetXP(player))
end

function Levels.Publish(player: Player)
	local xp = Levels.GetXP(player)
	local level = levelFromXP(xp)
	player:SetAttribute("Nivel", level)
	player:SetAttribute("XP", xp)
	player:SetAttribute("XPNivel", Levels.XPForLevel(level))
	player:SetAttribute("XPProximo", if level >= Config.MAX_LEVEL then xp else Levels.XPForLevel(level + 1))
end

function Levels.AddXP(player: Player, amount: number): number
	if type(amount) ~= "number" or amount ~= amount or amount <= 0 or amount == math.huge then
		error("[Níveis] o XP precisa ser um número positivo", 2)
	end
	if not PlayerData.IsLoaded(player) then
		return 0
	end
	local before = Levels.GetLevel(player)
	PlayerData.Set(player, Config.DATA_KEY, Levels.GetXP(player) + math.floor(amount))
	local after = Levels.GetLevel(player)
	Levels.Publish(player)
	if after > before then
		levelUpEvent:Fire(player, after)
		levelUpRemote:FireClient(player, after)
	end
	return after - before
end

return Levels
