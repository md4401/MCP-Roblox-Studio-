-- Kit Melhorias — servidor: compras pelo remote e velocidade de corrida.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerScriptService = game:GetService("ServerScriptService")

local PlayerData = require(ServerScriptService.Dados.PlayerData)
local Config = require(script.Parent.Config)
local Upgrades = require(script.Parent.Upgrades)

local shared = ReplicatedStorage:WaitForChild("Melhorias")
local buyRemote = shared:WaitForChild("Comprar") :: RemoteFunction
-- O cliente não enxerga o Config do servidor: a opção de interface vai como atributo replicado.
shared:SetAttribute("MostrarInterface", Config.SHOW_DEFAULT_UI)

local lastBuy: { [Player]: number } = {}

buyRemote.OnServerInvoke = function(player: Player, id: unknown)
	local now = os.clock()
	if lastBuy[player] and now - lastBuy[player] < 0.2 then
		return { ok = false, message = "Devagar." }
	end
	lastBuy[player] = now
	if type(id) ~= "string" then
		return { ok = false, message = "Pedido inválido." }
	end
	local ok, message = Upgrades.Buy(player, id)
	return { ok = ok, message = message }
end

-- WalkSpeed = VelocidadeBase × FatorVelocidade (o fator é usado por outros kits, ex.: Roubo).
local function applySpeed(player: Player)
	if Config.SPEED_ID == "" or not Upgrades.Item(Config.SPEED_ID) then
		return
	end
	local character = player.Character
	local humanoid = character and character:FindFirstChildOfClass("Humanoid")
	if not humanoid then
		return
	end
	local base = Upgrades.Value(player, Config.SPEED_ID) or 16
	humanoid:SetAttribute("VelocidadeBase", base)
	local factor = humanoid:GetAttribute("FatorVelocidade")
	humanoid.WalkSpeed = base * (if type(factor) == "number" then factor else 1)
end

local function setup(player: Player)
	if not PlayerData.WaitForData(player) then
		return
	end
	Upgrades.Publish(player)
	player.CharacterAdded:Connect(function(character)
		character:WaitForChild("Humanoid", 10)
		applySpeed(player)
	end)
	applySpeed(player)
end

script.Parent:WaitForChild("Comprada").Event:Connect(function(player: Player, id: string)
	if id == Config.SPEED_ID then
		applySpeed(player)
	end
end)

Players.PlayerAdded:Connect(setup)
Players.PlayerRemoving:Connect(function(player)
	lastBuy[player] = nil
end)
for _, player in Players:GetPlayers() do
	task.spawn(setup, player)
end
