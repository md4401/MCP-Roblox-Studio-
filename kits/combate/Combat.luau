--!strict
--[[
	Kit Combate — API do servidor.

	  Combat.Damage(atacante: Player?, humanoid, quantidade)  aplica dano e registra quem atacou
	  Combat.Abate (BindableEvent em ServerScriptService/Combate/Abate):
	    :Fire(vítima: Model, matador: Player?)  ao morrer um personagem ou inimigo atingido pelo kit
]]

local Players = game:GetService("Players")

local Combat = {}

local KILL_CREDIT_SECONDS = 10

local abate = script.Parent:WaitForChild("Abate") :: BindableEvent
local lastHit: { [Humanoid]: { player: Player?, at: number } } = {}
local watched: { [Humanoid]: boolean } = {}

local function watch(humanoid: Humanoid)
	if watched[humanoid] then
		return
	end
	watched[humanoid] = true
	humanoid.Died:Connect(function()
		local hit = lastHit[humanoid]
		local killer = if hit and os.clock() - hit.at <= KILL_CREDIT_SECONDS then hit.player else nil
		lastHit[humanoid] = nil
		watched[humanoid] = nil
		local model = humanoid.Parent
		if model and model:IsA("Model") then
			abate:Fire(model, if killer and killer.Parent then killer else nil)
		end
	end)
end

function Combat.Damage(attacker: Player?, humanoid: Humanoid, amount: number)
	if humanoid.Health <= 0 or amount <= 0 then
		return
	end
	watch(humanoid)
	lastHit[humanoid] = { player = attacker, at = os.clock() }
	humanoid:TakeDamage(amount)
end

function Combat.IsPlayerCharacter(model: Instance): boolean
	return Players:GetPlayerFromCharacter(model) ~= nil
end

return Combat
