-- Kit Mochila — servidor: pontos de venda (tag SELL_TAG) e atributos para o HUD.
local CollectionService = game:GetService("CollectionService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerScriptService = game:GetService("ServerScriptService")

local PlayerData = require(ServerScriptService.Dados.PlayerData)
local Config = require(script.Parent.Config)
local Backpack = require(script.Parent.Backpack)

ReplicatedStorage:WaitForChild("Mochila"):SetAttribute("MostrarInterface", Config.SHOW_DEFAULT_UI)

local lastSale: { [Player]: number } = {}

local configuredPoints: { [Instance]: boolean } = {}

local function setupSellPoint(part: Instance)
	-- Cópias guardadas fora do Workspace (ex.: snapshots em ServerStorage) não vendem; um ponto só é ligado uma vez.
	if not part:IsA("BasePart") or not part:IsDescendantOf(workspace) or configuredPoints[part] then
		return
	end
	configuredPoints[part] = true
	part.Destroying:Connect(function()
		configuredPoints[part] = nil
	end)
	part.Touched:Connect(function(hit: BasePart)
		local character = hit:FindFirstAncestorOfClass("Model")
		local player = character and Players:GetPlayerFromCharacter(character)
		if not player then
			return
		end
		local now = os.clock()
		if lastSale[player] and now - lastSale[player] < Config.SELL_COOLDOWN then
			return
		end
		lastSale[player] = now
		Backpack.SellAll(player)
	end)
end

for _, part in CollectionService:GetTagged(Config.SELL_TAG) do
	setupSellPoint(part)
end
CollectionService:GetInstanceAddedSignal(Config.SELL_TAG):Connect(setupSellPoint)

local function setup(player: Player)
	if PlayerData.WaitForData(player) then
		Backpack.Publish(player)
	end
end

Players.PlayerAdded:Connect(setup)
Players.PlayerRemoving:Connect(function(player)
	lastSale[player] = nil
end)
for _, player in Players:GetPlayers() do
	task.spawn(setup, player)
end
