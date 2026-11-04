--!strict
--[[
	Kit Mochila — API do servidor (conteúdo salvo pelo kit Dados).

	  Backpack.Get(jogador) -> {[recurso] = n}
	  Backpack.Total(jogador) -> número de recursos
	  Backpack.Capacity(jogador) -> capacidade (melhoria do kit Melhorias ou BASE_CAPACITY)
	  Backpack.Add(jogador, recurso, n) -> quantos couberam
	  Backpack.Clear(jogador)
	  Backpack.SellAll(jogador) -> moedas recebidas (com Currency.AddBoosted)
	Evento (servidor): ServerScriptService/Mochila/Vendido:Fire(jogador, moedas)
]]

local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerScriptService = game:GetService("ServerScriptService")

local PlayerData = require(ServerScriptService.Dados.PlayerData)
local Currency = require(ServerScriptService.Moedas.Currency)
local Config = require(script.Parent.Config)
local shared = ReplicatedStorage:WaitForChild("Mochila")
local Prices = require(shared:WaitForChild("Precos"))
local noticeRemote = shared:WaitForChild("Aviso") :: RemoteEvent
local soldEvent = script.Parent:WaitForChild("Vendido") :: BindableEvent

local function optionalModule(folderName: string, moduleName: string): any
	local folder = ServerScriptService:FindFirstChild(folderName)
	local module = folder and folder:FindFirstChild(moduleName)
	return if module then require(module) else nil
end
local Upgrades = optionalModule("Melhorias", "Upgrades")

local Backpack = {}

PlayerData.RegisterDefault(Config.DATA_KEY, {})

-- Cópia: mudar a tabela devolvida não mexe nos dados salvos (use Add/Clear).
function Backpack.Get(player: Player): { [string]: number }
	local contents = PlayerData.Get(player, Config.DATA_KEY)
	return if type(contents) == "table" then table.clone(contents) else {}
end

function Backpack.Total(player: Player): number
	local total = 0
	for _, n in Backpack.Get(player) do
		total += n
	end
	return total
end

function Backpack.Capacity(player: Player): number
	local value = Upgrades and Upgrades.Value(player, Config.CAPACITY_ID)
	return if type(value) == "number" then value else Config.BASE_CAPACITY
end

function Backpack.Publish(player: Player)
	player:SetAttribute("MochilaTotal", Backpack.Total(player))
	player:SetAttribute("MochilaCapacidade", Backpack.Capacity(player))
end

function Backpack.Add(player: Player, resource: string, amount: number): number
	if type(resource) ~= "string" or type(amount) ~= "number" or amount ~= amount or amount <= 0 then
		error("[Mochila] Add(jogador, recurso, n) com n positivo", 2)
	end
	if not PlayerData.IsLoaded(player) then
		return 0
	end
	local free = Backpack.Capacity(player) - Backpack.Total(player)
	local accepted = math.clamp(math.floor(amount), 0, math.max(0, free))
	if accepted > 0 then
		PlayerData.Update(player, Config.DATA_KEY, function(contents)
			local copy = table.clone(if type(contents) == "table" then contents else {})
			copy[resource] = (copy[resource] or 0) + accepted
			return copy
		end)
		Backpack.Publish(player)
	end
	if accepted < amount then
		noticeRemote:FireClient(player, "Mochila cheia! Venda no ponto de venda.")
	end
	return accepted
end

function Backpack.Clear(player: Player)
	if PlayerData.IsLoaded(player) then
		PlayerData.Set(player, Config.DATA_KEY, {})
		Backpack.Publish(player)
	end
end

function Backpack.SellAll(player: Player): number
	if not PlayerData.IsLoaded(player) then
		return 0
	end
	local value = 0
	for resource, n in Backpack.Get(player) do
		local entry = Prices[resource]
		value += n * (if entry and type(entry.price) == "number" then entry.price else Config.DEFAULT_PRICE)
	end
	if value <= 0 then
		return 0
	end
	Backpack.Clear(player)
	local coins = Currency.AddBoosted(player, value)
	soldEvent:Fire(player, coins)
	noticeRemote:FireClient(player, ("Vendido por %d moedas!"):format(coins))
	return coins
end

-- Melhorou a capacidade (kit Melhorias): atualiza o HUD.
local melhorias = ServerScriptService:FindFirstChild("Melhorias")
local bought = melhorias and melhorias:FindFirstChild("Comprada")
if bought and bought:IsA("BindableEvent") then
	bought.Event:Connect(function(player: Player)
		Backpack.Publish(player)
	end)
end

return Backpack
