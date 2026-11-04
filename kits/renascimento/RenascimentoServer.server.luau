-- Kit Renascimento — servidor: remote, placar e atributos para a interface.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerScriptService = game:GetService("ServerScriptService")

local PlayerData = require(ServerScriptService.Dados.PlayerData)
local Config = require(script.Parent.Config)
local Rebirth = require(script.Parent.Rebirth)

local shared = ReplicatedStorage:WaitForChild("Renascimento")
local rebirthRemote = shared:WaitForChild("Renascer") :: RemoteFunction
shared:SetAttribute("MostrarInterface", Config.SHOW_DEFAULT_UI)

local function updateStat(player: Player)
	if not Config.SHOW_LEADERSTATS then
		return
	end
	local leaderstats = player:FindFirstChild("leaderstats")
	if not leaderstats then
		leaderstats = Instance.new("Folder")
		leaderstats.Name = "leaderstats"
		leaderstats.Parent = player
	end
	local stat = leaderstats:FindFirstChild(Config.STAT_NAME)
	if not stat then
		stat = Instance.new("IntValue")
		stat.Name = Config.STAT_NAME
		stat.Parent = leaderstats
	end
	(stat :: IntValue).Value = Rebirth.Count(player)
end

local busy: { [Player]: boolean } = {}

rebirthRemote.OnServerInvoke = function(player: Player)
	if busy[player] then
		return { ok = false, message = "Aguarde." }
	end
	busy[player] = true
	-- pcall: um erro dentro de Do deixaria busy preso e o jogador nunca mais renasceria nesta sessão.
	local okCall, ok, message = pcall(Rebirth.Do, player)
	busy[player] = nil
	if not okCall then
		warn(("[Renascimento] erro ao renascer %s: %s"):format(player.Name, tostring(ok)))
		return { ok = false, message = "Não foi possível renascer agora. Tente de novo." }
	end
	if ok then
		updateStat(player)
	end
	return { ok = ok, message = message }
end

local function setup(player: Player)
	if PlayerData.WaitForData(player) then
		Rebirth.Publish(player)
		updateStat(player)
	end
end

Players.PlayerAdded:Connect(setup)
Players.PlayerRemoving:Connect(function(player)
	busy[player] = nil
end)
for _, player in Players:GetPlayers() do
	task.spawn(setup, player)
end
