-- Kit Níveis — servidor: placar, vida extra por nível e XP por abate (kit Combate, se instalado).
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerScriptService = game:GetService("ServerScriptService")

local PlayerData = require(ServerScriptService.Dados.PlayerData)
local Config = require(script.Parent.Config)
local Levels = require(script.Parent.Levels)

local shared = ReplicatedStorage:WaitForChild("Niveis")
-- O cliente não enxerga o Config do servidor: a opção de interface vai como atributo replicado.
shared:SetAttribute("MostrarInterface", Config.SHOW_DEFAULT_UI)

local function applyHealth(player: Player, character: Model)
	local humanoid = character:WaitForChild("Humanoid", 10) :: Humanoid?
	if not humanoid then
		return
	end
	local bonus = (Levels.GetLevel(player) - 1) * Config.HEALTH_PER_LEVEL
	local baseMax = humanoid:GetAttribute("VidaBase")
	if type(baseMax) ~= "number" then
		baseMax = humanoid.MaxHealth
		humanoid:SetAttribute("VidaBase", baseMax)
	end
	humanoid.MaxHealth = baseMax + bonus
	humanoid.Health = humanoid.MaxHealth
end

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
	(stat :: IntValue).Value = Levels.GetLevel(player)
end

local function setup(player: Player)
	if not PlayerData.WaitForData(player) then
		return
	end
	Levels.Publish(player)
	updateStat(player)
	player.CharacterAdded:Connect(function(character)
		applyHealth(player, character)
	end)
	if player.Character then
		applyHealth(player, player.Character)
	end
end

Players.PlayerAdded:Connect(setup)
for _, player in Players:GetPlayers() do
	task.spawn(setup, player)
end

script.Parent:WaitForChild("SubiuDeNivel").Event:Connect(function(player: Player)
	updateStat(player)
	if player.Character then
		applyHealth(player, player.Character)
	end
end)

-- XP por abate (kit Combate).
local combate = ServerScriptService:FindFirstChild("Combate")
local abate = combate and combate:FindFirstChild("Abate")
if abate and abate:IsA("BindableEvent") then
	abate.Event:Connect(function(victim: Model, killer: Player?)
		if not killer or Players:GetPlayerFromCharacter(victim) then
			return
		end
		local xp = victim:GetAttribute("XP")
		local amount = if type(xp) == "number" and xp == xp and xp < math.huge then xp else Config.XP_PER_KILL
		if amount > 0 then
			Levels.AddXP(killer, amount)
		end
	end)
end
