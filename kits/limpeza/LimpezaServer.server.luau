-- Kit Limpeza — servidor: limpeza validada, recompensa proporcional, regeneração e zonas por jogador.
local CollectionService = game:GetService("CollectionService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerScriptService = game:GetService("ServerScriptService")

local Config = require(script.Parent.Config)
local spotCleanedEvent = script.Parent:WaitForChild("ManchaLimpa") :: BindableEvent
local zoneUnlockedEvent = script.Parent:WaitForChild("ZonaLiberada") :: BindableEvent
local shared = ReplicatedStorage:WaitForChild("Limpeza")
local cleanRemote = shared:WaitForChild("Limpar") :: RemoteEvent
local noticeRemote = shared:WaitForChild("Aviso") :: RemoteEvent
shared:SetAttribute("TagBarreira", Config.BARRIER_TAG)

local function optionalModule(folderName: string, moduleName: string): any
	local folder = ServerScriptService:FindFirstChild(folderName)
	local module = folder and folder:FindFirstChild(moduleName)
	return if module then require(module) else nil
end
local PlayerData = optionalModule("Dados", "PlayerData")
local Currency = optionalModule("Moedas", "Currency")
local Upgrades = optionalModule("Melhorias", "Upgrades")

if PlayerData then
	PlayerData.RegisterDefault(Config.DATA_KEY, { unlocked = 1, progress = {} })
end

-- ------------------------------------------------------------------ zonas
local function zoneOf(spot: Instance): number
	local direct = spot:GetAttribute("Zona")
	if type(direct) == "number" then
		return direct
	end
	local current = spot.Parent
	while current and current ~= workspace do
		if CollectionService:HasTag(current, Config.ZONE_TAG) then
			local order = current:GetAttribute("Ordem")
			return if type(order) == "number" then order else 1
		end
		current = current.Parent
	end
	return 1
end

-- Meta da zona `order` e a PRÓXIMA zona que existe (a menor Ordem maior que `order`): com zonas 1, 3, 4 a zona 1
-- libera a 3 (antes liberava a "2", que não existe, e o jogador ficava preso).
local function zoneInfo(order: number): (number, number?)
	local goal = Config.UNLOCK_SPOTS
	local nextOrder: number? = nil
	for _, zone in CollectionService:GetTagged(Config.ZONE_TAG) do
		if zone:IsDescendantOf(workspace) then
			local zoneOrder = zone:GetAttribute("Ordem")
			if zoneOrder == order and type(zone:GetAttribute("Meta")) == "number" then
				goal = zone:GetAttribute("Meta")
			end
			if type(zoneOrder) == "number" and zoneOrder > order and (nextOrder == nil or zoneOrder < nextOrder) then
				nextOrder = zoneOrder
			end
		end
	end
	return goal, nextOrder
end

-- Progresso sem o kit Dados fica só na sessão.
local sessionProgress: { [Player]: any } = {}

local function progressOf(player: Player): any
	if PlayerData and PlayerData.IsLoaded(player) then
		local value = PlayerData.Get(player, Config.DATA_KEY)
		if type(value) == "table" then
			return value
		end
	end
	sessionProgress[player] = sessionProgress[player] or { unlocked = 1, progress = {} }
	return sessionProgress[player]
end

local function saveProgress(player: Player, value: any)
	if PlayerData and PlayerData.IsLoaded(player) then
		PlayerData.Set(player, Config.DATA_KEY, value)
	else
		sessionProgress[player] = value
	end
end

local function publish(player: Player)
	local value = progressOf(player)
	local unlocked = value.unlocked or 1
	local goal, nextOrder = zoneInfo(unlocked)
	player:SetAttribute("ZonaLiberada", unlocked)
	player:SetAttribute("ZonaProgresso", (value.progress or {})[tostring(unlocked)] or 0)
	player:SetAttribute("ZonaMeta", if nextOrder then goal else 0)
end

local function addProgress(player: Player, zone: number)
	local value = progressOf(player)
	local unlocked = value.unlocked or 1
	local progress = table.clone(value.progress or {})
	local key = tostring(zone)
	progress[key] = (progress[key] or 0) + 1
	local newValue = { unlocked = unlocked, progress = progress }
	local goal, nextOrder = zoneInfo(unlocked)
	if zone == unlocked and nextOrder and progress[key] >= goal then
		newValue.unlocked = nextOrder
		zoneUnlockedEvent:Fire(player, nextOrder)
		noticeRemote:FireClient(player, ("Zona %d liberada!"):format(nextOrder))
	end
	saveProgress(player, newValue)
	publish(player)
end

-- ------------------------------------------------------------------ manchas
type Spot = {
	-- Zona da mancha, calculada uma vez (antes subia a hierarquia a cada golpe de cada jogador).
	zone: number,
	dirt: number,
	max: number,
	baseTransparency: { [Instance]: number },
	contributions: { [Player]: number },
}
local spots: { [BasePart]: Spot } = {}

local function setupSpot(instance: Instance)
	if not instance:IsA("BasePart") or not instance:IsDescendantOf(workspace) or spots[instance] then
		return
	end
	local amount = instance:GetAttribute("Sujeira")
	local max = if type(amount) == "number" and amount > 0 then amount else Config.DEFAULT_DIRT
	local base = { [instance] = instance.Transparency }
	for _, child in instance:GetChildren() do
		if child:IsA("Decal") or child:IsA("Texture") then
			base[child] = child.Transparency
		end
	end
	spots[instance] = { zone = zoneOf(instance), dirt = max, max = max, baseTransparency = base, contributions = {} }
	instance.Destroying:Connect(function()
		spots[instance] = nil
	end)
end

for _, spot in CollectionService:GetTagged(Config.DIRT_TAG) do
	setupSpot(spot)
end
CollectionService:GetInstanceAddedSignal(Config.DIRT_TAG):Connect(setupSpot)

local function render(part: BasePart, spot: Spot)
	local clean = 1 - spot.dirt / spot.max
	for target, base in spot.baseTransparency do
		local t = base + (1 - base) * clean;
		(target :: any).Transparency = t
	end
	part.CanQuery = spot.dirt > 0
	part:SetAttribute("Limpa", spot.dirt <= 0)
end

local function finish(part: BasePart, spot: Spot)
	local total = 0
	for _, amount in spot.contributions do
		total += amount
	end
	local coins = part:GetAttribute("Moedas")
	local rewardValue = if type(coins) == "number" and coins > 0 then coins else Config.COINS_PER_SPOT
	local zone = spot.zone
	for player, amount in spot.contributions do
		if player.Parent and total > 0 then
			local share = amount / total
			if Currency and PlayerData and PlayerData.IsLoaded(player) then
				local given = Currency.AddBoosted(player, rewardValue * share)
				noticeRemote:FireClient(player, ("+%d moedas"):format(given))
			end
			if share >= 0.25 then
				addProgress(player, zone)
				spotCleanedEvent:Fire(player, part)
			end
		end
	end
	spot.contributions = {}
	task.delay(Config.REGEN_SECONDS, function()
		if part.Parent and spots[part] == spot then
			spot.dirt = spot.max
			render(part, spot)
		end
	end)
end

local function spotFrom(target: Instance?): BasePart?
	local current = target
	while current and current ~= workspace do
		if current:IsA("BasePart") and spots[current] then
			return current
		end
		current = current.Parent
	end
	return nil
end

local function upgradeValue(player: Player, id: string, fallback: number): number
	local value = Upgrades and Upgrades.Value(player, id)
	return if type(value) == "number" then value else fallback
end

local function nearestSpot(player: Player, position: Vector3, reach: number): BasePart?
	local unlocked = progressOf(player).unlocked or 1
	local best, bestDistance = nil, math.huge
	for part, spot in spots do
		if spot.dirt > 0 and spot.zone <= unlocked then
			local distance = (part.Position - position).Magnitude - part.Size.Magnitude / 2
			if distance <= reach and distance < bestDistance then
				best, bestDistance = part, distance
			end
		end
	end
	return best
end

local lastClean: { [Player]: number } = {}

cleanRemote.OnServerEvent:Connect(function(player: Player, target: unknown)
	local now = os.clock()
	local previous = lastClean[player]
	if previous and now - previous < 0.1 then
		return
	end
	lastClean[player] = now
	local dt = if previous then math.min(now - previous, 0.3) else 0.15

	local character = player.Character
	local root = character and character:FindFirstChild("HumanoidRootPart") :: BasePart?
	local humanoid = character and character:FindFirstChildOfClass("Humanoid")
	local tool = character and character:FindFirstChildOfClass("Tool")
	if
		not root
		or not humanoid
		or humanoid.Health <= 0
		or not tool
		or tool:GetAttribute("FerramentaLimpeza") ~= true
	then
		return
	end

	local reach = upgradeValue(player, Config.REACH_ID, Config.REACH)
	local part = if typeof(target) == "Instance" then spotFrom(target) else nil
	if part and (spots[part].dirt <= 0 or spots[part].zone > (progressOf(player).unlocked or 1)) then
		part = nil
	end
	part = part or nearestSpot(player, root.Position, reach)
	if not part then
		return
	end
	local spot = spots[part]
	if (part.Position - root.Position).Magnitude - part.Size.Magnitude / 2 > reach + 2 then
		return
	end
	local zone = spot.zone
	if zone > (progressOf(player).unlocked or 1) then
		noticeRemote:FireClient(player, ("Libere a zona %d primeiro."):format(zone))
		return
	end

	local toolPower = tool:GetAttribute("Poder")
	local power = upgradeValue(player, Config.POWER_ID, 1) * (if type(toolPower) == "number" then toolPower else 1)
	local amount = math.min(spot.dirt, Config.CLEAN_PER_SECOND * power * dt)
	spot.dirt -= amount
	spot.contributions[player] = (spot.contributions[player] or 0) + amount
	if spot.dirt <= 0.001 then
		spot.dirt = 0
		render(part, spot)
		finish(part, spot)
	else
		render(part, spot)
	end
end)

local function setup(player: Player)
	if PlayerData then
		if PlayerData.WaitForData(player) then
			-- O que o jogador limpou enquanto os dados carregavam ficou na sessão: junta ao que está salvo.
			local early = sessionProgress[player]
			sessionProgress[player] = nil
			if early then
				local saved = progressOf(player)
				local progress = table.clone(saved.progress or {})
				for key, n in early.progress or {} do
					progress[key] = (progress[key] or 0) + n
				end
				saveProgress(player, {
					unlocked = math.max(saved.unlocked or 1, early.unlocked or 1),
					progress = progress,
				})
			end
		end
	end
	publish(player)
end

Players.PlayerAdded:Connect(setup)
Players.PlayerRemoving:Connect(function(player)
	lastClean[player] = nil
	sessionProgress[player] = nil
	for _, spot in spots do
		spot.contributions[player] = nil
	end
end)
for _, player in Players:GetPlayers() do
	task.spawn(setup, player)
end
