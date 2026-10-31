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

-- XP total necessário para alcançar `level` (nível 1 = 0 XP).
function Levels.XPForLevel(level: number): number
	local total = 0
	for current = 1, math.max(1, level) - 1 do
		total += math.floor(Config.XP_BASE * Config.GROWTH ^ (current - 1))
	end
	return total
end

local function levelFromXP(xp: number): number
	local level = 1
	while level < Config.MAX_LEVEL and xp >= Levels.XPForLevel(level + 1) do
		level += 1
	end
	return level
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
