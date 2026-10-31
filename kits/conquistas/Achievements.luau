--!strict
--[[
	Kit Conquistas — API do servidor (salvo pelo kit Dados).

	  Achievements.Increment(jogador, stat, n?)   soma à estatística e desbloqueia o que atingir a meta
	  Achievements.SetMax(jogador, stat, valor)   guarda o maior valor (ex.: nível)
	  Achievements.Get(jogador) -> { stats, unlocked, streak }
	  Achievements.ClaimDaily(jogador)            recompensa diária (chamada ao carregar os dados)
	Evento (servidor): ServerScriptService/Conquistas/ConquistaDesbloqueada:Fire(jogador, conquista)
]]

local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerScriptService = game:GetService("ServerScriptService")

local PlayerData = require(ServerScriptService.Dados.PlayerData)
local Config = require(script.Parent.Config)
local shared = ReplicatedStorage:WaitForChild("Conquistas")
local Catalog = require(shared:WaitForChild("Lista"))
local noticeRemote = shared:WaitForChild("Aviso") :: RemoteEvent
local unlockedEvent = script.Parent:WaitForChild("ConquistaDesbloqueada") :: BindableEvent

type State = {
	stats: { [string]: number },
	unlocked: { [string]: boolean },
	lastDailyDay: number?,
	streak: number,
}

local Achievements = {}

PlayerData.RegisterDefault(Config.DATA_KEY, { stats = {}, unlocked = {}, streak = 0 })

local currencyFolder = ServerScriptService:FindFirstChild("Moedas")
local Currency = if currencyFolder and currencyFolder:FindFirstChild("Currency")
	then require(currencyFolder:FindFirstChild("Currency") :: ModuleScript)
	else nil

local function load(player: Player): State
	local raw = PlayerData.Get(player, Config.DATA_KEY) or {}
	return {
		stats = table.clone(raw.stats or {}),
		unlocked = table.clone(raw.unlocked or {}),
		lastDailyDay = raw.lastDailyDay,
		streak = raw.streak or 0,
	}
end

local function giveCoins(player: Player, amount: number?)
	if not amount or amount <= 0 then
		return
	end
	if Currency then
		Currency.Add(player, math.floor(amount))
	else
		warn("[Conquistas] recompensa em moedas ignorada: instale o kit moedas")
	end
end

local function checkUnlocks(player: Player, state: State)
	local newlyUnlocked = {}
	for _, achievement in Catalog do
		if not state.unlocked[achievement.id] and (state.stats[achievement.stat] or 0) >= achievement.goal then
			state.unlocked[achievement.id] = true
			table.insert(newlyUnlocked, achievement)
		end
	end
	PlayerData.Set(player, Config.DATA_KEY, state)
	for _, achievement in newlyUnlocked do
		giveCoins(player, achievement.reward and achievement.reward.moedas)
		noticeRemote:FireClient(player, ("Conquista: %s"):format(achievement.name))
		unlockedEvent:Fire(player, achievement)
	end
end

function Achievements.Get(player: Player): State
	return load(player)
end

function Achievements.Increment(player: Player, stat: string, amount: number?)
	if not PlayerData.IsLoaded(player) then
		return
	end
	local state = load(player)
	state.stats[stat] = (state.stats[stat] or 0) + (amount or 1)
	checkUnlocks(player, state)
end

function Achievements.SetMax(player: Player, stat: string, value: number)
	if not PlayerData.IsLoaded(player) then
		return
	end
	local state = load(player)
	if value > (state.stats[stat] or 0) then
		state.stats[stat] = value
		checkUnlocks(player, state)
	end
end

function Achievements.ClaimDaily(player: Player)
	if not Config.DAILY_ENABLED or not PlayerData.IsLoaded(player) then
		return
	end
	local today = os.time() // 86400
	local state = load(player)
	if state.lastDailyDay == today then
		return
	end
	-- Sequência continua se o último resgate foi ontem; senão recomeça.
	state.streak = if state.lastDailyDay == today - 1 then state.streak + 1 else 1
	state.lastDailyDay = today
	state.stats.dias = math.max(state.stats.dias or 0, state.streak)
	local reward = Config.DAILY_BASE * math.min(state.streak, Config.DAILY_MAX_STREAK)
	checkUnlocks(player, state)
	giveCoins(player, reward)
	noticeRemote:FireClient(
		player,
		if Currency
			then ("Recompensa diária: %d moedas (dia %d seguido)"):format(reward, state.streak)
			else ("Bem-vindo de volta! Dia %d seguido"):format(state.streak)
	)
end

return Achievements
