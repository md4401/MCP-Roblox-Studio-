--[[
	Kit Combate — servidor: ataques validados dos jogadores, inimigos com perseguição simples,
	reaparecimento e recompensa por abate.
]]

local CollectionService = game:GetService("CollectionService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerScriptService = game:GetService("ServerScriptService")

local Config = require(script.Parent.Config)
local Combat = require(script.Parent.Combat)

local remotes = ReplicatedStorage:WaitForChild("Combate")
local attackRemote = remotes:WaitForChild("Atacar") :: RemoteEvent
local damageRemote = remotes:WaitForChild("Dano") :: RemoteEvent
local abate = script.Parent:WaitForChild("Abate") :: BindableEvent

-- Moedas são opcionais: só dá recompensa se o kit Moedas estiver instalado.
local Currency = nil
local moedasFolder = ServerScriptService:FindFirstChild("Moedas")
if moedasFolder and moedasFolder:FindFirstChild("Currency") then
	Currency = require(moedasFolder.Currency)
end

local lastAttack: { [Player]: number } = {}

local function weaponDamage(character: Model): number
	local tool = character:FindFirstChildOfClass("Tool")
	local damage = tool and tool:GetAttribute("Dano")
	return if type(damage) == "number" and damage > 0 then damage else Config.ATTACK_DAMAGE
end

local function rootOf(model: Instance): BasePart?
	local root = model:FindFirstChild("HumanoidRootPart")
	return if root and root:IsA("BasePart") then root else nil
end

attackRemote.OnServerEvent:Connect(function(player: Player)
	local now = os.clock()
	if (lastAttack[player] or 0) + Config.ATTACK_COOLDOWN > now then
		return
	end
	lastAttack[player] = now

	local character = player.Character
	local humanoid = character and character:FindFirstChildOfClass("Humanoid")
	local root = character and rootOf(character)
	if not character or not humanoid or humanoid.Health <= 0 or not root then
		return
	end

	local damage = weaponDamage(character)
	local params = OverlapParams.new()
	params.FilterType = Enum.RaycastFilterType.Exclude
	params.FilterDescendantsInstances = { character }
	local hitModels: { [Model]: boolean } = {}
	for _, part in workspace:GetPartBoundsInRadius(root.Position, Config.ATTACK_RANGE, params) do
		local model = part:FindFirstAncestorOfClass("Model")
		local target = model and model:FindFirstChildOfClass("Humanoid")
		local targetRoot = model and rootOf(model)
		if model and target and targetRoot and not hitModels[model] and target.Health > 0 then
			-- Só acerta o que está à frente do atacante.
			local toTarget = targetRoot.Position - root.Position
			local facing = toTarget.Magnitude < 0.1 or root.CFrame.LookVector:Dot(toTarget.Unit) > 0.2
			local isPlayer = Combat.IsPlayerCharacter(model)
			if facing and (not isPlayer or Config.PVP_ENABLED) then
				hitModels[model] = true
				Combat.Damage(player, target, damage)
				damageRemote:FireAllClients(targetRoot.Position, damage)
			end
		end
	end
end)

Players.PlayerRemoving:Connect(function(player)
	lastAttack[player] = nil
end)

-- Recompensa por abate de inimigos.
abate.Event:Connect(function(victim: Model, killer: Player?)
	if not killer or not CollectionService:HasTag(victim, Config.ENEMY_TAG) or not Currency then
		return
	end
	local reward = victim:GetAttribute("Recompensa")
	local amount = if type(reward) == "number" then reward else Config.REWARD_COINS
	if amount > 0 then
		Currency.Add(killer, math.floor(amount))
	end
end)

-- Inimigos: perseguem o jogador mais próximo dentro do alcance e golpeiam por contato.
local function nearestPlayer(position: Vector3): (Player?, BasePart?)
	local best, bestRoot, bestDistance = nil, nil, Config.ENEMY_AGGRO_RANGE
	for _, player in Players:GetPlayers() do
		local character = player.Character
		local humanoid = character and character:FindFirstChildOfClass("Humanoid")
		local root = character and rootOf(character)
		if humanoid and humanoid.Health > 0 and root then
			local distance = (root.Position - position).Magnitude
			if distance < bestDistance then
				best, bestRoot, bestDistance = player, root, distance
			end
		end
	end
	return best, bestRoot
end

local function runEnemy(enemy: Model)
	local humanoid = enemy:FindFirstChildOfClass("Humanoid")
	local root = rootOf(enemy)
	if not humanoid or not root then
		warn(("[Combate] %s precisa de Humanoid e HumanoidRootPart"):format(enemy:GetFullName()))
		return
	end
	local template = if Config.ENEMY_RESPAWN_SECONDS > 0 then enemy:Clone() else nil
	local parent = enemy.Parent
	local lastHitAt = 0
	local damageAttr = enemy:GetAttribute("Dano")
	local enemyDamage = if type(damageAttr) == "number" then damageAttr else Config.ENEMY_DAMAGE

	humanoid.Died:Once(function()
		task.wait(3)
		enemy:Destroy()
		if template and parent then
			task.wait(Config.ENEMY_RESPAWN_SECONDS)
			template.Parent = parent
		end
	end)

	task.spawn(function()
		while humanoid.Health > 0 and enemy.Parent do
			local target, targetRoot = nearestPlayer(root.Position)
			if target and targetRoot then
				humanoid:MoveTo(targetRoot.Position)
				local now = os.clock()
				if
					(targetRoot.Position - root.Position).Magnitude < 5
					and now - lastHitAt >= Config.ENEMY_ATTACK_COOLDOWN
				then
					lastHitAt = now
					local targetHumanoid = (target.Character :: Model):FindFirstChildOfClass("Humanoid")
					if targetHumanoid then
						Combat.Damage(nil, targetHumanoid, enemyDamage)
						damageRemote:FireAllClients(targetRoot.Position, enemyDamage)
					end
				end
			end
			task.wait(0.25)
		end
	end)
end

local function onEnemy(instance: Instance)
	if instance:IsA("Model") and instance:IsDescendantOf(workspace) then
		runEnemy(instance)
	end
end

for _, enemy in CollectionService:GetTagged(Config.ENEMY_TAG) do
	task.spawn(onEnemy, enemy)
end
CollectionService:GetInstanceAddedSignal(Config.ENEMY_TAG):Connect(onEnemy)
