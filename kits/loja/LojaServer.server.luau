--[[
	Kit Loja — compras validadas no servidor.

	Cliente: ReplicatedStorage.Loja.Comprar:InvokeServer(itemId)
	  -> { ok = boolean, message = string, balance = number }
	Servidor: ServerScriptService.Loja.ItemComprado (BindableEvent) dispara (jogador, item) após a compra.
	Itens já comprados ficam salvos (kit Dados) e são reentregues a cada vez que o jogador renasce.
]]

local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerScriptService = game:GetService("ServerScriptService")
local ServerStorage = game:GetService("ServerStorage")

local PlayerData = require(ServerScriptService.Dados.PlayerData)
local Currency = require(ServerScriptService.Moedas.Currency)
local Config = require(script.Parent.Config)
local Catalog = require(ReplicatedStorage.Loja.Catalog)

local buyRemote = ReplicatedStorage.Loja.Comprar :: RemoteFunction
local purchasedEvent = script.Parent.ItemComprado :: BindableEvent

PlayerData.RegisterDefault(Config.DATA_KEY, {})

local itemsById = {}
for _, item in Catalog do
	itemsById[item.id] = item
end

local lastPurchase: { [Player]: number } = {}

local function owns(player: Player, itemId: string): boolean
	return table.find(PlayerData.Get(player, Config.DATA_KEY), itemId) ~= nil
end

local function giveItem(player: Player, itemId: string)
	local folder = ServerStorage:FindFirstChild("LojaItens")
	local template = folder and folder:FindFirstChild(itemId)
	if not template then
		return
	end
	local backpack = player:FindFirstChildOfClass("Backpack")
	if backpack and not backpack:FindFirstChild(itemId) then
		template:Clone().Parent = backpack
	end
	local starterGear = player:FindFirstChild("StarterGear")
	if starterGear and not starterGear:FindFirstChild(itemId) then
		template:Clone().Parent = starterGear
	end
end

buyRemote.OnServerInvoke = function(player: Player, itemId: unknown)
	local balance = Currency.Get(player)
	if type(itemId) ~= "string" then
		return { ok = false, message = "Item inválido.", balance = balance }
	end
	local item = itemsById[itemId]
	if not item then
		return { ok = false, message = "Item não encontrado.", balance = balance }
	end
	if not PlayerData.IsLoaded(player) then
		return { ok = false, message = "Seus dados ainda estão carregando.", balance = balance }
	end
	local now = os.clock()
	if (lastPurchase[player] or 0) + Config.COOLDOWN_SECONDS > now then
		return { ok = false, message = "Espere um pouco.", balance = balance }
	end
	lastPurchase[player] = now
	if owns(player, item.id) then
		return { ok = false, message = "Você já tem este item.", balance = balance }
	end
	if not Currency.Spend(player, item.price) then
		return { ok = false, message = "Moedas insuficientes.", balance = balance }
	end
	PlayerData.Update(player, Config.DATA_KEY, function(owned)
		local copy = table.clone(owned or {})
		table.insert(copy, item.id)
		return copy
	end)
	giveItem(player, item.id)
	purchasedEvent:Fire(player, item)
	return { ok = true, message = ("Você comprou %s!"):format(item.name), balance = Currency.Get(player) }
end

local function setup(player: Player)
	if not PlayerData.WaitForData(player) then
		return
	end
	local function giveOwned()
		for _, itemId in PlayerData.Get(player, Config.DATA_KEY) do
			giveItem(player, itemId)
		end
	end
	player.CharacterAdded:Connect(function()
		task.defer(giveOwned)
	end)
	giveOwned()
end

Players.PlayerAdded:Connect(setup)
for _, player in Players:GetPlayers() do
	task.spawn(setup, player)
end
Players.PlayerRemoving:Connect(function(player)
	lastPurchase[player] = nil
end)
