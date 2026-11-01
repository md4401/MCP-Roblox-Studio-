-- Kit Inventário — servidor: remotes do cliente, uso de itens e coletáveis no mapa.
local CollectionService = game:GetService("CollectionService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerScriptService = game:GetService("ServerScriptService")

local PlayerData = require(ServerScriptService.Dados.PlayerData)
local Config = require(script.Parent.Config)
local Inventory = require(script.Parent.Inventory)

local remotes = ReplicatedStorage:WaitForChild("Inventario")
local getRemote = remotes:WaitForChild("Obter") :: RemoteFunction
local useRemote = remotes:WaitForChild("Usar") :: RemoteEvent
local updatedRemote = remotes:WaitForChild("Atualizado") :: RemoteEvent
local itemUsed = script.Parent:WaitForChild("ItemUsado") :: BindableEvent

-- O cliente não enxerga o Config do servidor: a opção de interface vai como atributo replicado.
remotes:SetAttribute("MostrarInterface", Config.SHOW_DEFAULT_UI)

getRemote.OnServerInvoke = function(player: Player)
	if not PlayerData.WaitForData(player, 10) then
		return {}
	end
	return Inventory.Get(player)
end

local lastUse: { [Player]: number } = {}
useRemote.OnServerEvent:Connect(function(player: Player, itemId: unknown)
	if type(itemId) ~= "string" or not Inventory.Item(itemId) or not PlayerData.IsLoaded(player) then
		return
	end
	local now = os.clock()
	if (lastUse[player] or 0) + Config.USE_COOLDOWN > now then
		return
	end
	lastUse[player] = now
	if Inventory.Count(player, itemId) < 1 then
		return
	end
	local item = Inventory.Item(itemId)
	if item.consumable and not Inventory.Remove(player, itemId, 1) then
		return
	end
	-- Efeito embutido da poção do catálogo de exemplo; outros itens são tratados pelo jogo via ItemUsado.
	if itemId == "pocao" then
		local humanoid = player.Character and player.Character:FindFirstChildOfClass("Humanoid")
		if humanoid then
			humanoid.Health = math.min(humanoid.MaxHealth, humanoid.Health + 30)
		end
	end
	itemUsed:Fire(player, itemId)
end)

Players.PlayerAdded:Connect(function(player)
	if PlayerData.WaitForData(player) then
		updatedRemote:FireClient(player, Inventory.Get(player))
	end
end)
Players.PlayerRemoving:Connect(function(player)
	lastUse[player] = nil
end)

-- Coletáveis: BasePart com a tag PICKUP_TAG e atributos "Item" (id) e "Quantidade" (padrão 1).
local function setupPickup(part: Instance)
	-- Só objetos no Workspace (cópias em snapshots/ServerStorage mantêm as tags e devem ser ignoradas).
	if not part:IsA("BasePart") or not part:IsDescendantOf(workspace) then
		return
	end
	local busy = false
	part.Touched:Connect(function(hit)
		if busy or part.Transparency >= 1 then
			return
		end
		local character = hit:FindFirstAncestorOfClass("Model")
		local player = character and Players:GetPlayerFromCharacter(character)
		if not player or not PlayerData.IsLoaded(player) then
			return
		end
		local itemId = part:GetAttribute("Item")
		local amount = part:GetAttribute("Quantidade")
		if type(itemId) ~= "string" then
			warn(("[Inventário] %s não tem o atributo Item"):format(part:GetFullName()))
			return
		end
		busy = true
		if Inventory.Add(player, itemId, if type(amount) == "number" then amount else 1) then
			if Config.PICKUP_RESPAWN_SECONDS > 0 then
				local transparency = part.Transparency
				part.Transparency = 1
				part.CanTouch = false
				task.delay(Config.PICKUP_RESPAWN_SECONDS, function()
					part.Transparency = transparency
					part.CanTouch = true
					busy = false
				end)
				return
			end
			part:Destroy()
			return
		end
		task.wait(1) -- inventário cheio: evita repetir a tentativa a cada frame
		busy = false
	end)
end

for _, part in CollectionService:GetTagged(Config.PICKUP_TAG) do
	setupPickup(part)
end
CollectionService:GetInstanceAddedSignal(Config.PICKUP_TAG):Connect(setupPickup)
