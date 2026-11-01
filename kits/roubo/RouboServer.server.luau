-- Kit Roubo — servidor: liga as bases, a loja, a renda e a checagem de quem carrega itens.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local Config = require(script.Parent.Config)
local Bases = require(script.Parent.Bases)

local shared = ReplicatedStorage:WaitForChild("Roubo")
-- O cliente não enxerga o Config do servidor: as tags vão como atributos replicados.
shared:SetAttribute("TagBase", Config.BASE_TAG)

Bases.Start()

local function setup(player: Player)
	player.CharacterAdded:Connect(function(character)
		Bases.SpawnAtBase(player, character)
	end)
	Bases.AssignBase(player)
end

Players.PlayerAdded:Connect(setup)
Players.PlayerRemoving:Connect(Bases.ReleaseBase)
for _, player in Players:GetPlayers() do
	task.spawn(setup, player)
end

task.spawn(function()
	while true do
		task.wait(Config.SPAWN_INTERVAL)
		Bases.SpawnShopItem()
	end
end)

task.spawn(function()
	while true do
		task.wait(Config.INCOME_INTERVAL)
		Bases.PayIncome()
	end
end)

task.spawn(function()
	while true do
		task.wait(0.25)
		Bases.CheckCarries()
	end
end)
