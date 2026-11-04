-- Kit Coleta — servidor: golpes validados, vida dos objetos, recompensa e reaparecimento.
local CollectionService = game:GetService("CollectionService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerScriptService = game:GetService("ServerScriptService")

local Config = require(script.Parent.Config)
local collectedEvent = script.Parent:WaitForChild("Coletado") :: BindableEvent
local shared = ReplicatedStorage:WaitForChild("Coleta")
local hitRemote = shared:WaitForChild("Golpear") :: RemoteEvent
local noticeRemote = shared:WaitForChild("Aviso") :: RemoteEvent
-- O cliente usa o intervalo só para não mandar golpes à toa; quem valida é o servidor.
shared:SetAttribute("Intervalo", Config.HIT_COOLDOWN)

local function optionalModule(folderName: string, moduleName: string): any
	local folder = ServerScriptService:FindFirstChild(folderName)
	local module = folder and folder:FindFirstChild(moduleName)
	return if module then require(module) else nil
end
local Backpack = optionalModule("Mochila", "Backpack")
local Upgrades = optionalModule("Melhorias", "Upgrades")
local Currency = optionalModule("Moedas", "Currency")

type State = {
	health: number,
	hitters: { [Player]: number },
	-- Dano de cada jogador no recurso atual (para dividir a recompensa).
	damage: { [Player]: number },
	pivot: CFrame,
	hidden: { [BasePart]: { number | boolean } }?,
	bar: BillboardGui?,
	hideBarAt: number,
}
local states: { [Instance]: State } = {}
local lastHit: { [Player]: number } = {}

local function anchorOf(resource: Instance): BasePart?
	if resource:IsA("BasePart") then
		return resource
	elseif resource:IsA("Model") then
		return resource.PrimaryPart or resource:FindFirstChildWhichIsA("BasePart", true)
	end
	return nil
end

local function pivotOf(resource: Instance): CFrame
	if resource:IsA("BasePart") then
		return resource.CFrame
	end
	return (resource :: Model):GetPivot()
end

local function setPivot(resource: Instance, cf: CFrame)
	if resource:IsA("BasePart") then
		resource.CFrame = cf
	else
		(resource :: Model):PivotTo(cf)
	end
end

local function radiusOf(resource: Instance): number
	if resource:IsA("BasePart") then
		return resource.Size.Magnitude / 2
	end
	local _, size = (resource :: Model):GetBoundingBox()
	return math.min(size.Magnitude / 2, 20)
end

local function maxHealth(resource: Instance): number
	local value = resource:GetAttribute("Vida")
	return if type(value) == "number" and value > 0 then value else Config.DEFAULT_HEALTH
end

local function stateOf(resource: Instance): State
	local state = states[resource]
	if not state then
		state = { health = maxHealth(resource), hitters = {}, damage = {}, pivot = pivotOf(resource), hideBarAt = 0 }
		states[resource] = state
		resource.Destroying:Connect(function()
			states[resource] = nil
		end)
	end
	return state
end

local function resourceFrom(target: Instance?): Instance?
	local current = target
	while current and current ~= workspace do
		if CollectionService:HasTag(current, Config.TAG) then
			return current
		end
		current = current.Parent
	end
	return nil
end

local function isAvailable(resource: Instance): boolean
	return resource:IsDescendantOf(workspace) and resource:GetAttribute("Esgotado") ~= true
end

local function nearest(position: Vector3, reach: number): Instance?
	local best, bestDistance = nil, math.huge
	for _, resource in CollectionService:GetTagged(Config.TAG) do
		if isAvailable(resource) then
			local distance = (pivotOf(resource).Position - position).Magnitude - radiusOf(resource)
			if distance <= reach and distance < bestDistance then
				best, bestDistance = resource, distance
			end
		end
	end
	return best
end

local function upgradeValue(player: Player, id: string, fallback: number): number
	local value = Upgrades and Upgrades.Value(player, id)
	return if type(value) == "number" then value else fallback
end

-- ------------------------------------------------------------------ visual
local function updateBar(resource: Instance, state: State)
	local anchor = anchorOf(resource)
	if not anchor then
		return
	end
	local bar = state.bar
	if not bar or not bar.Parent then
		local gui = Instance.new("BillboardGui")
		gui.Name = "BarraVida"
		gui.Size = UDim2.fromOffset(110, 14)
		gui.StudsOffsetWorldSpace = Vector3.new(0, radiusOf(resource) + 1, 0)
		gui.AlwaysOnTop = true
		gui.MaxDistance = 80
		local back = Instance.new("Frame")
		back.Size = UDim2.fromScale(1, 1)
		back.BackgroundColor3 = Color3.fromRGB(30, 30, 30)
		back.Parent = gui
		local fill = Instance.new("Frame")
		fill.Name = "Preenchimento"
		fill.BackgroundColor3 = Color3.fromRGB(110, 220, 90)
		fill.BorderSizePixel = 0
		fill.Parent = back
		gui.Parent = anchor
		state.bar = gui
		bar = gui
	end
	local fill = (bar :: BillboardGui):FindFirstChild("Preenchimento", true) :: Frame
	fill.Size = UDim2.fromScale(math.clamp(state.health / maxHealth(resource), 0, 1), 1)
	bar.Enabled = true
	state.hideBarAt = os.clock() + 3
	task.delay(3.1, function()
		if state.bar and os.clock() >= state.hideBarAt then
			state.bar.Enabled = false
		end
	end)
end

local function shake(resource: Instance, state: State)
	task.spawn(function()
		for _ = 1, 3 do
			local offset = Vector3.new(math.random() - 0.5, 0, math.random() - 0.5) * 0.4
			setPivot(resource, state.pivot + offset)
			task.wait(0.04)
		end
		setPivot(resource, state.pivot)
	end)
end

local function setHidden(resource: Instance, state: State, hidden: boolean)
	local parts = {}
	if resource:IsA("BasePart") then
		table.insert(parts, resource)
	end
	for _, descendant in resource:GetDescendants() do
		if descendant:IsA("BasePart") then
			table.insert(parts, descendant)
		end
	end
	if hidden then
		local saved = {}
		for _, part in parts do
			saved[part] = { part.Transparency, part.CanCollide, part.CanQuery }
			part.Transparency = 1
			part.CanCollide = false
			part.CanQuery = false
		end
		state.hidden = saved
		if state.bar then
			state.bar.Enabled = false
		end
	elseif state.hidden then
		for part, values in state.hidden do
			if part.Parent then
				part.Transparency = values[1] :: number
				part.CanCollide = values[2] :: boolean
				part.CanQuery = values[3] :: boolean
			end
		end
		state.hidden = nil
	end
	resource:SetAttribute("Esgotado", hidden)
end

-- ------------------------------------------------------------------ recompensa
local function resourceAmount(resource: Instance): number
	local amount = resource:GetAttribute("Quantidade")
	return if type(amount) == "number" and amount > 0 then math.floor(amount) else 1
end

local function reward(player: Player, resource: Instance, amount: number)
	local kind = resource:GetAttribute("Recurso")
	kind = if type(kind) == "string" and kind ~= "" then kind else Config.DEFAULT_RESOURCE
	if Backpack then
		local accepted = Backpack.Add(player, kind, amount)
		if accepted > 0 then
			collectedEvent:Fire(player, kind, accepted)
		end
	else
		if Currency then
			local coins = resource:GetAttribute("Moedas")
			local perUnit = if type(coins) == "number" and coins > 0 then coins else Config.COINS_PER_UNIT
			local ok, given = pcall(Currency.AddBoosted, player, amount * perUnit)
			if ok then
				noticeRemote:FireClient(player, ("+%d moedas"):format(given))
			end
		end
		collectedEvent:Fire(player, kind, amount)
	end
end

local function deplete(resource: Instance, state: State)
	local now = os.clock()
	local total = resourceAmount(resource)
	local helpers: { { player: Player, damage: number } } = {}
	local totalDamage = 0
	for player, time in state.hitters do
		if player.Parent and now - time <= 30 then
			local dealt = math.max(0, state.damage[player] or 0)
			table.insert(helpers, { player = player, damage = dealt })
			totalDamage += dealt
		end
	end
	if not Config.SHARE_REWARD or totalDamage <= 0 then
		for _, helper in helpers do
			task.spawn(reward, helper.player, resource, total)
		end
	else
		-- Divide as unidades pelo dano (maiores restos ganham as que sobram): N contas dando um golpe cada não
		-- multiplicam a recompensa por N.
		local shares = {}
		local given = 0
		for i, helper in helpers do
			local exact = total * helper.damage / totalDamage
			shares[i] = { index = i, units = math.floor(exact), rest = exact - math.floor(exact) }
			given += shares[i].units
		end
		table.sort(shares, function(a, b)
			return a.rest > b.rest
		end)
		for k = 1, total - given do
			local share = shares[(k - 1) % #shares + 1]
			share.units += 1
		end
		for _, share in shares do
			if share.units > 0 then
				task.spawn(reward, helpers[share.index].player, resource, share.units)
			end
		end
	end
	state.hitters = {}
	state.damage = {}
	setPivot(resource, state.pivot)
	setHidden(resource, state, true)
	local respawn = resource:GetAttribute("Reaparece")
	task.delay(if type(respawn) == "number" and respawn >= 0 then respawn else Config.RESPAWN_SECONDS, function()
		if resource.Parent then
			state.health = maxHealth(resource)
			setHidden(resource, state, false)
		end
	end)
end

-- ------------------------------------------------------------------ golpe
hitRemote.OnServerEvent:Connect(function(player: Player, target: unknown)
	local now = os.clock()
	if lastHit[player] and now - lastHit[player] < Config.HIT_COOLDOWN then
		return
	end
	local character = player.Character
	local root = character and character:FindFirstChild("HumanoidRootPart") :: BasePart?
	local humanoid = character and character:FindFirstChildOfClass("Humanoid")
	local tool = character and character:FindFirstChildOfClass("Tool")
	if
		not root
		or not humanoid
		or humanoid.Health <= 0
		or not tool
		or tool:GetAttribute("FerramentaColeta") ~= true
	then
		return
	end
	lastHit[player] = now

	local reach = upgradeValue(player, Config.REACH_ID, Config.REACH)
	local resource = if typeof(target) == "Instance" then resourceFrom(target) else nil
	if not resource or not isAvailable(resource) then
		resource = nearest(root.Position, reach)
	end
	if not resource then
		return
	end
	local distance = (pivotOf(resource).Position - root.Position).Magnitude - radiusOf(resource)
	if distance > reach + 2 then
		return
	end
	local required = resource:GetAttribute("Ferramenta")
	if type(required) == "string" and required ~= "" and tool.Name ~= required then
		noticeRemote:FireClient(player, ("Precisa de: %s"):format(required))
		return
	end

	local toolDamage = tool:GetAttribute("Dano")
	local damage = if type(toolDamage) == "number" and toolDamage > 0
		then toolDamage
		else upgradeValue(player, Config.DAMAGE_ID, Config.DAMAGE)
	local state = stateOf(resource)
	state.health -= damage
	state.hitters[player] = now
	state.damage[player] = (state.damage[player] or 0) + math.min(damage, math.max(0, state.health + damage))
	if state.health <= 0 then
		deplete(resource, state)
	else
		updateBar(resource, state)
		shake(resource, state)
	end
end)

Players.PlayerRemoving:Connect(function(player)
	lastHit[player] = nil
	for _, state in states do
		state.hitters[player] = nil
		state.damage[player] = nil
	end
end)
