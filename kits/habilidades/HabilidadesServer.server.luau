--[[
	Kit Habilidades — servidor: valida cada uso (habilidade existe, recarga, personagem vivo, nível mínimo)
	e aplica o efeito. A investida é aplicada pelo cliente (dono da física do próprio personagem) depois
	que o servidor autoriza.
]]

local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerScriptService = game:GetService("ServerScriptService")

local Config = require(script.Parent.Config)
local shared = ReplicatedStorage:WaitForChild("Habilidades")
local Catalog = require(shared:WaitForChild("Catalogo"))
local useRemote = shared:WaitForChild("Usar") :: RemoteEvent
local cooldownRemote = shared:WaitForChild("Recarga") :: RemoteEvent
local dashRemote = shared:WaitForChild("Investida") :: RemoteEvent
local effectRemote = shared:WaitForChild("Efeito") :: RemoteEvent

shared:SetAttribute("MostrarInterface", Config.SHOW_DEFAULT_UI)

local function optionalModule(folderName: string, moduleName: string): any
	local folder = ServerScriptService:FindFirstChild(folderName)
	local module = folder and folder:FindFirstChild(moduleName)
	return if module then require(module) else nil
end
local Combat = optionalModule("Combate", "Combat")
local Levels = optionalModule("Niveis", "Levels")

local byId = {}
for _, ability in Catalog do
	byId[ability.id] = ability
end

local readyAt: { [Player]: { [string]: number } } = {}

local function rootOf(model: Instance): BasePart?
	local root = model:FindFirstChild("HumanoidRootPart")
	return if root and root:IsA("BasePart") then root else nil
end

-- Primeiro modelo acima da peça que tem Humanoid (a peça pode estar num submodelo: armadura, acessório de NPC).
local function characterOf(part: BasePart): (Model?, Humanoid?)
	local model = part:FindFirstAncestorOfClass("Model")
	while model do
		local humanoid = model:FindFirstChildOfClass("Humanoid")
		if humanoid then
			return model, humanoid
		end
		model = model:FindFirstAncestorOfClass("Model")
	end
	return nil, nil
end

local function areaAttack(player: Player, root: BasePart, params: any)
	local radius = params.radius or 10
	local damage = params.damage or 20
	local overlap = OverlapParams.new()
	overlap.FilterType = Enum.RaycastFilterType.Exclude
	overlap.FilterDescendantsInstances = { player.Character }
	local hit: { [Model]: boolean } = {}
	for _, part in workspace:GetPartBoundsInRadius(root.Position, radius, overlap) do
		local model, humanoid = characterOf(part)
		if model and humanoid and humanoid.Health > 0 and not hit[model] then
			local isPlayer = Players:GetPlayerFromCharacter(model) ~= nil
			if not isPlayer or Config.PVP_ENABLED then
				hit[model] = true
				if Combat then
					Combat.Damage(player, humanoid, damage)
				else
					humanoid:TakeDamage(damage)
				end
			end
		end
	end
	effectRemote:FireAllClients("area", root.Position, radius)
end

useRemote.OnServerEvent:Connect(function(player: Player, abilityId: unknown)
	if type(abilityId) ~= "string" then
		return
	end
	local ability = byId[abilityId]
	local character = player.Character
	local humanoid = character and character:FindFirstChildOfClass("Humanoid")
	local root = character and rootOf(character)
	if not ability or not humanoid or humanoid.Health <= 0 or not root then
		return
	end
	if ability.requiresLevel and Levels and Levels.GetLevel(player) < ability.requiresLevel then
		-- Avisa no botão por que não funcionou (antes, nada acontecia).
		cooldownRemote:FireClient(player, abilityId, 0, ("Nível %d"):format(ability.requiresLevel))
		return
	end
	local timers = readyAt[player] or {}
	readyAt[player] = timers
	local now = os.clock()
	if (timers[abilityId] or 0) > now then
		return
	end
	timers[abilityId] = now + ability.cooldown

	local params = ability.params or {}
	if ability.kind == "dash" then
		dashRemote:FireClient(player, params.speed or 80)
	elseif ability.kind == "area" then
		areaAttack(player, root, params)
	elseif ability.kind == "heal" then
		humanoid.Health = math.min(humanoid.MaxHealth, humanoid.Health + (params.amount or 30))
		effectRemote:FireAllClients("heal", root.Position, 4)
	else
		warn(("[Habilidades] tipo desconhecido: %s"):format(tostring(ability.kind)))
		return
	end
	cooldownRemote:FireClient(player, abilityId, ability.cooldown)
end)

Players.PlayerRemoving:Connect(function(player)
	readyAt[player] = nil
end)
