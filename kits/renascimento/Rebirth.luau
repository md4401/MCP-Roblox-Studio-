--!strict
--[[
	Kit Renascimento — API do servidor.

	  Rebirth.Count(jogador) -> renascimentos
	  Rebirth.Multiplier(jogador) -> 1 + n × BONUS (registrado no Currency: vale para Currency.AddBoosted)
	  Rebirth.Cost(jogador) -> moedas para o próximo renascimento
	  Rebirth.Do(jogador) -> (ok, mensagem)
	Evento (servidor): ServerScriptService/Renascimento/Renasceu:Fire(jogador, n)
]]

local ServerScriptService = game:GetService("ServerScriptService")

local PlayerData = require(ServerScriptService.Dados.PlayerData)
local Currency = require(ServerScriptService.Moedas.Currency)
local Config = require(script.Parent.Config)

local rebornEvent = script.Parent:WaitForChild("Renasceu") :: BindableEvent

local function optionalModule(folderName: string, moduleName: string): any
	local folder = ServerScriptService:FindFirstChild(folderName)
	local module = folder and folder:FindFirstChild(moduleName)
	return if module then require(module) else nil
end

local Rebirth = {}

PlayerData.RegisterDefault(Config.DATA_KEY, 0)

function Rebirth.Count(player: Player): number
	local n = PlayerData.Get(player, Config.DATA_KEY)
	return if type(n) == "number" then n else 0
end

function Rebirth.Multiplier(player: Player): number
	return 1 + Rebirth.Count(player) * Config.BONUS
end

function Rebirth.Cost(player: Player): number
	return math.floor(Config.BASE_COST * Config.COST_GROWTH ^ Rebirth.Count(player) + 0.5)
end

function Rebirth.Publish(player: Player)
	player:SetAttribute("Renascimentos", Rebirth.Count(player))
	player:SetAttribute("CustoRenascer", Rebirth.Cost(player))
	Currency.RefreshMultiplier(player)
end

function Rebirth.Do(player: Player): (boolean, string)
	if not PlayerData.IsLoaded(player) then
		return false, "Seus dados ainda estão carregando."
	end
	local count = Rebirth.Count(player)
	if count >= Config.MAX_REBIRTHS then
		return false, "Você já chegou ao limite de renascimentos."
	end
	local cost = Rebirth.Cost(player)
	local balance = Currency.Get(player)
	if balance < cost then
		return false, ("Faltam %d moedas para renascer."):format(cost - balance)
	end
	if balance > 0 then
		Currency.Spend(player, balance)
	end
	PlayerData.Set(player, Config.DATA_KEY, count + 1)
	if Config.RESET_UPGRADES then
		local Upgrades = optionalModule("Melhorias", "Upgrades")
		if Upgrades then
			Upgrades.Reset(player)
		end
	end
	if Config.RESET_BACKPACK then
		local Backpack = optionalModule("Mochila", "Backpack")
		if Backpack then
			Backpack.Clear(player)
		end
	end
	Rebirth.Publish(player)
	rebornEvent:Fire(player, count + 1)
	return true, ("Renascimento %d! Moedas ×%s"):format(count + 1, tostring(Rebirth.Multiplier(player)))
end

Currency.RegisterMultiplier(Rebirth.Multiplier)

return Rebirth
