-- Kit Conquistas — servidor: recompensa diária e estatísticas automáticas a partir dos outros kits.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerScriptService = game:GetService("ServerScriptService")

local PlayerData = require(ServerScriptService.Dados.PlayerData)
local Config = require(script.Parent.Config)
local Achievements = require(script.Parent.Achievements)

local shared = ReplicatedStorage:WaitForChild("Conquistas")
local getRemote = shared:WaitForChild("Obter") :: RemoteFunction
shared:SetAttribute("MostrarInterface", Config.SHOW_DEFAULT_UI)

local function event(folderName: string, eventName: string): BindableEvent?
	local folder = ServerScriptService:FindFirstChild(folderName)
	local found = folder and folder:FindFirstChild(eventName)
	return if found and found:IsA("BindableEvent") then found else nil
end

local niveisFolder = ServerScriptService:FindFirstChild("Niveis")
local Levels = if niveisFolder and niveisFolder:FindFirstChild("Levels")
	then require(niveisFolder:FindFirstChild("Levels") :: ModuleScript)
	else nil

getRemote.OnServerInvoke = function(player: Player)
	if not PlayerData.WaitForData(player, 10) then
		return nil
	end
	return Achievements.Get(player)
end

local function onPlayer(player: Player)
	if not PlayerData.WaitForData(player) then
		return
	end
	if Levels then
		Achievements.SetMax(player, "nivel", Levels.GetLevel(player))
	end
	Achievements.ClaimDaily(player)
end
Players.PlayerAdded:Connect(onPlayer)
for _, player in Players:GetPlayers() do
	task.spawn(onPlayer, player)
end

-- Quem continua no jogo depois da meia-noite (UTC) recebe a recompensa do dia novo sem precisar sair e voltar.
task.spawn(function()
	while true do
		task.wait(60)
		for _, player in Players:GetPlayers() do
			task.spawn(Achievements.ClaimDaily, player)
		end
	end
end)

local abate = event("Combate", "Abate")
if abate then
	abate.Event:Connect(function(victim: Model, killer: Player?)
		if killer and not Players:GetPlayerFromCharacter(victim) then
			Achievements.Increment(killer, "abates", 1)
		end
	end)
end

local questDone = event("Missoes", "MissaoConcluida")
if questDone then
	questDone.Event:Connect(function(player: Player)
		Achievements.Increment(player, "missoes", 1)
	end)
end

local levelUp = event("Niveis", "SubiuDeNivel")
if levelUp then
	levelUp.Event:Connect(function(player: Player, level: number)
		Achievements.SetMax(player, "nivel", level)
	end)
end
