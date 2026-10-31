-- Mostra o saldo de cada jogador no placar (leaderstats) e o mantém atualizado.
local Players = game:GetService("Players")
local ServerScriptService = game:GetService("ServerScriptService")

local PlayerData = require(ServerScriptService.Dados.PlayerData)
local Currency = require(script.Parent.Currency)
local Config = require(script.Parent.Config)

if not Config.SHOW_LEADERSTATS then
	return
end

local function statFor(player: Player): IntValue
	local leaderstats = player:FindFirstChild("leaderstats")
	if not leaderstats then
		leaderstats = Instance.new("Folder")
		leaderstats.Name = "leaderstats"
		leaderstats.Parent = player
	end
	local stat = leaderstats:FindFirstChild(Config.CURRENCY_NAME)
	if not stat then
		stat = Instance.new("IntValue")
		stat.Name = Config.CURRENCY_NAME
		stat.Parent = leaderstats
	end
	return stat :: IntValue
end

local function setup(player: Player)
	if PlayerData.WaitForData(player) then
		statFor(player).Value = Currency.Get(player)
	end
end

Currency.Changed:Connect(function(player: Player, balance: number)
	if player.Parent then
		statFor(player).Value = balance
	end
end)

Players.PlayerAdded:Connect(setup)
for _, player in Players:GetPlayers() do
	task.spawn(setup, player)
end
