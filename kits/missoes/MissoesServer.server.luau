--[[
	Kit Missões — servidor: liga os objetivos aos outros kits e ao mapa.
	  "derrotar" <- ServerScriptService/Combate/Abate (kit Combate)
	  "coletar"  <- ServerScriptService/Inventario/ItemAdicionado (kit Inventário)
	  "ir"       <- peças com a tag OBJECTIVE_TAG e atributo Alvo
	  doadores   <- NPCs/peças com a tag GIVER_TAG e atributo Missao (ganham um ProximityPrompt)
]]

local CollectionService = game:GetService("CollectionService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerScriptService = game:GetService("ServerScriptService")

local PlayerData = require(ServerScriptService.Dados.PlayerData)
local Config = require(script.Parent.Config)
local Quests = require(script.Parent.Quests)

local shared = ReplicatedStorage:WaitForChild("Missoes")
local getRemote = shared:WaitForChild("Obter") :: RemoteFunction
local noticeRemote = shared:WaitForChild("Aviso") :: RemoteEvent

-- O cliente não enxerga o Config do servidor: a opção de interface vai como atributo replicado.
shared:SetAttribute("MostrarInterface", Config.SHOW_DEFAULT_UI)

getRemote.OnServerInvoke = function(player: Player)
	if not PlayerData.WaitForData(player, 10) then
		return { active = {}, completed = {} }
	end
	return Quests.Get(player)
end

local function onPlayer(player: Player)
	if PlayerData.WaitForData(player) then
		Quests.OnPlayerLoaded(player)
	end
end
Players.PlayerAdded:Connect(onPlayer)
for _, player in Players:GetPlayers() do
	task.spawn(onPlayer, player)
end

-- Integração com o kit Combate.
local combate = ServerScriptService:FindFirstChild("Combate")
local abate = combate and combate:FindFirstChild("Abate")
if abate and abate:IsA("BindableEvent") then
	abate.Event:Connect(function(victim: Model, killer: Player?)
		-- Abates de jogadores (PvP) não contam como objetivo de missão.
		if killer and not Players:GetPlayerFromCharacter(victim) then
			local kind = victim:GetAttribute("Tipo")
			Quests.Progress(killer, "derrotar", if type(kind) == "string" then kind else victim.Name, 1)
		end
	end)
end

-- Integração com o kit Inventário.
local inventario = ServerScriptService:FindFirstChild("Inventario")
local itemAdded = inventario and inventario:FindFirstChild("ItemAdicionado")
if itemAdded and itemAdded:IsA("BindableEvent") then
	itemAdded.Event:Connect(function(player: Player, itemId: string, amount: number)
		Quests.Progress(player, "coletar", itemId, amount)
	end)
end

-- Objetivos "ir": peças de destino.
local touchDebounce: { [Player]: { [string]: number } } = {}
local function setupObjective(part: Instance)
	-- Só objetos no Workspace (cópias em snapshots/ServerStorage mantêm as tags e devem ser ignoradas).
	if not part:IsA("BasePart") or not part:IsDescendantOf(workspace) then
		return
	end
	part.Touched:Connect(function(hit)
		local character = hit:FindFirstAncestorOfClass("Model")
		local player = character and Players:GetPlayerFromCharacter(character)
		local target = part:GetAttribute("Alvo")
		if not player or type(target) ~= "string" then
			return
		end
		-- Intervalo por jogador E por alvo: tocar no objetivo A não bloqueia o B logo em seguida.
		local now = os.clock()
		local perTarget = touchDebounce[player] or {}
		touchDebounce[player] = perTarget
		if (perTarget[target] or 0) > now then
			return
		end
		perTarget[target] = now + 1
		Quests.Progress(player, "ir", target, 1)
	end)
end
for _, part in CollectionService:GetTagged(Config.OBJECTIVE_TAG) do
	setupObjective(part)
end
CollectionService:GetInstanceAddedSignal(Config.OBJECTIVE_TAG):Connect(setupObjective)

-- Doadores de missão: ProximityPrompt "Aceitar missão".
local function promptParent(giver: Instance): BasePart?
	if giver:IsA("BasePart") then
		return giver
	elseif giver:IsA("Model") then
		return giver.PrimaryPart or giver:FindFirstChild("HumanoidRootPart") or giver:FindFirstChildWhichIsA("BasePart")
	end
	return nil
end

local function setupGiver(giver: Instance)
	-- Só objetos no Workspace (cópias em snapshots/ServerStorage mantêm as tags e devem ser ignoradas).
	if not giver:IsDescendantOf(workspace) then
		return
	end
	local questId = giver:GetAttribute("Missao")
	local quest = if type(questId) == "string" then Quests.Definition(questId) else nil
	local part = promptParent(giver)
	if not quest or not part then
		warn(("[Missões] %s precisa do atributo Missao com um id válido e de uma peça"):format(giver:GetFullName()))
		return
	end
	local prompt = part:FindFirstChildOfClass("ProximityPrompt")
	if not prompt then
		prompt = Instance.new("ProximityPrompt")
		prompt.Parent = part
	end
	prompt.ActionText = "Aceitar missão"
	prompt.ObjectText = quest.name
	prompt.HoldDuration = 0.3
	prompt.Triggered:Connect(function(player)
		-- Quests.Start já avisa "Nova missão" quando dá certo; aqui só o motivo de não ter começado.
		local ok, message = Quests.Start(player, quest.id)
		if not ok then
			noticeRemote:FireClient(player, message)
		end
	end)
end
for _, giver in CollectionService:GetTagged(Config.GIVER_TAG) do
	setupGiver(giver)
end
CollectionService:GetInstanceAddedSignal(Config.GIVER_TAG):Connect(setupGiver)

Players.PlayerRemoving:Connect(function(player)
	touchDebounce[player] = nil
end)

-- Missões prontas que esperavam espaço no inventário: tenta concluir de tempos em tempos.
task.spawn(function()
	while true do
		task.wait(5)
		for _, player in Players:GetPlayers() do
			task.spawn(Quests.RetryReady, player)
		end
	end
end)
Players.PlayerRemoving:Connect(Quests.Forget)
