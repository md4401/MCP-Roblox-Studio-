--!strict
--[[
	Kit Missões — API do servidor (progresso salvo pelo kit Dados).

	  Quests.Get(jogador) -> { active = { [id]: progresso }, completed = { [id]: true } }   cópia
	  Quests.Start(jogador, id) -> (ok: boolean, mensagem: string)
	  Quests.Progress(jogador, tipo, alvo, n?)   avança missões ativas cujo objetivo combina
	  Quests.Definition(id)
	Evento (servidor): ServerScriptService/Missoes/MissaoConcluida:Fire(jogador, missão)
]]

local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerScriptService = game:GetService("ServerScriptService")

local PlayerData = require(ServerScriptService.Dados.PlayerData)
local Config = require(script.Parent.Config)
local Catalog = require(ReplicatedStorage.Missoes.Missoes)

local shared = ReplicatedStorage.Missoes
local updatedRemote = shared:WaitForChild("Atualizado") :: RemoteEvent
local noticeRemote = shared:WaitForChild("Aviso") :: RemoteEvent
local completedEvent = script.Parent:WaitForChild("MissaoConcluida") :: BindableEvent

type State = { active: { [string]: number }, completed: { [string]: boolean } }

local Quests = {}

local byId: { [string]: any } = {}
for _, quest in Catalog do
	byId[quest.id] = quest
end

PlayerData.RegisterDefault(Config.DATA_KEY, { active = {}, completed = {} })

-- Recompensas usam os kits Moedas e Inventário apenas se estiverem instalados.
local function optionalModule(folderName: string, moduleName: string): any
	local folder = ServerScriptService:FindFirstChild(folderName)
	local module = folder and folder:FindFirstChild(moduleName)
	return if module then require(module) else nil
end
local Currency = optionalModule("Moedas", "Currency")
local Inventory = optionalModule("Inventario", "Inventory")
local Levels = optionalModule("Niveis", "Levels")

local function load(player: Player): State
	local raw = PlayerData.Get(player, Config.DATA_KEY) or {}
	return {
		active = table.clone(raw.active or {}),
		completed = table.clone(raw.completed or {}),
	}
end

local function save(player: Player, state: State)
	PlayerData.Set(player, Config.DATA_KEY, state)
	updatedRemote:FireClient(player, state)
end

function Quests.Definition(id: string): any
	return byId[id]
end

function Quests.Get(player: Player): State
	return load(player)
end

local function requirementsMet(state: State, quest: any): boolean
	for _, required in quest.requires or {} do
		if not state.completed[required] then
			return false
		end
	end
	return true
end

local function countActive(state: State): number
	local n = 0
	for id in state.active do
		-- Missões que saíram do catálogo não ocupam vaga.
		if byId[id] then
			n += 1
		end
	end
	return n
end

function Quests.Start(player: Player, id: string): (boolean, string)
	local quest = byId[id]
	if not quest then
		return false, "Missão desconhecida."
	end
	if not PlayerData.IsLoaded(player) then
		return false, "Seus dados ainda estão carregando."
	end
	local state = load(player)
	if state.completed[id] then
		return false, "Você já concluiu esta missão."
	end
	if state.active[id] then
		return false, "Esta missão já está ativa."
	end
	if not requirementsMet(state, quest) then
		return false, "Conclua as missões anteriores primeiro."
	end
	if countActive(state) >= Config.MAX_ACTIVE then
		return false, "Você já tem missões demais ativas."
	end
	state.active[id] = 0
	save(player, state)
	noticeRemote:FireClient(player, ("Nova missão: %s"):format(quest.name))
	return true, ("Missão iniciada: %s"):format(quest.name)
end

local function startAvailable(player: Player)
	local state = load(player)
	for _, quest in Catalog do
		if quest.autoStart and not state.completed[quest.id] and not state.active[quest.id] then
			if requirementsMet(state, quest) then
				Quests.Start(player, quest.id)
				state = load(player)
			end
		end
	end
end

local function giveRewards(player: Player, quest: any)
	local reward = quest.reward or {}
	if reward.moedas and reward.moedas > 0 then
		if Currency then
			Currency.Add(player, math.floor(reward.moedas))
		else
			warn("[Missões] recompensa em moedas ignorada: instale o kit moedas")
		end
	end
	if reward.xp and reward.xp > 0 then
		if Levels then
			Levels.AddXP(player, reward.xp)
		else
			warn("[Missões] recompensa em XP ignorada: instale o kit niveis")
		end
	end
	for _, item in reward.itens or {} do
		if Inventory then
			if not Inventory.Add(player, item.id, item.n or 1) then
				noticeRemote:FireClient(player, ("Sem espaço para %s"):format(tostring(item.id)))
			end
		else
			warn("[Missões] recompensa em itens ignorada: instale o kit inventario")
		end
	end
end

-- A recompensa em itens cabe no inventário? Se não couber, a missão espera (progresso cheio) em vez de concluir e
-- perder os itens; ela conclui sozinha quando o jogador abrir espaço (Quests.RetryReady).
local function rewardFits(player: Player, quest: any): boolean
	local items = (quest.reward or {}).itens
	if not Inventory or not items or #items == 0 or not Inventory.CanAdd then
		return true
	end
	return Inventory.CanAdd(player, items)
end

local waitingNotice: { [Player]: { [string]: boolean } } = {}

local function complete(player: Player, state: State, quest: any)
	if not rewardFits(player, quest) then
		waitingNotice[player] = waitingNotice[player] or {}
		if not waitingNotice[player][quest.id] then
			waitingNotice[player][quest.id] = true
			noticeRemote:FireClient(
				player,
				("Inventário cheio: libere espaço para receber a recompensa de %s"):format(quest.name)
			)
		end
		return
	end
	if waitingNotice[player] then
		waitingNotice[player][quest.id] = nil
	end
	state.active[quest.id] = nil
	state.completed[quest.id] = true
	save(player, state)
	giveRewards(player, quest)
	noticeRemote:FireClient(player, ("Missão concluída: %s"):format(quest.name))
	completedEvent:Fire(player, quest)
	startAvailable(player)
end

function Quests.Progress(player: Player, objectiveType: string, target: string, amount: number?)
	if not PlayerData.IsLoaded(player) then
		return
	end
	local state = load(player)
	local finished = {}
	local changed = false
	for id, progress in state.active do
		local quest = byId[id]
		local objective = quest and quest.objective
		if
			objective
			and objective.type == objectiveType
			and (objective.target == target or objective.target == "*")
		then
			local goal = objective.amount or 1
			state.active[id] = math.min(goal, progress + (amount or 1))
			changed = true
			if state.active[id] >= goal then
				table.insert(finished, quest)
			end
		end
	end
	if not changed then
		return
	end
	save(player, state)
	for _, quest in finished do
		complete(player, load(player), quest)
	end
end

-- Conclui as missões com o objetivo já cumprido que esperavam espaço no inventário.
function Quests.RetryReady(player: Player)
	if not PlayerData.IsLoaded(player) then
		return
	end
	local ready = {}
	for id, progress in load(player).active do
		local quest = byId[id]
		local goal = quest and quest.objective and (quest.objective.amount or 1)
		if goal and progress >= goal then
			table.insert(ready, quest)
		end
	end
	-- Fora do laço: concluir pode iniciar outras missões e mudar a tabela active.
	for _, quest in ready do
		complete(player, load(player), quest)
	end
end

function Quests.Forget(player: Player)
	waitingNotice[player] = nil
end

function Quests.OnPlayerLoaded(player: Player)
	startAvailable(player)
	updatedRemote:FireClient(player, load(player))
end

return Quests
