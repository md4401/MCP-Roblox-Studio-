--!strict
--[[
	Kit Roubo — bases, itens, loja, roubo, entrega e tranca (servidor).

	  Bases.BaseOf(jogador) -> Model da base ou nil
	  Bases.Items(jogador) -> {ids} dos itens nas vagas
	  Bases.Give(jogador, itemId) -> bool (põe numa vaga livre)
	  Bases.IsLocked(base) -> bool
	Eventos (servidor): ServerScriptService/Roubo/ItemRoubado:Fire(ladrão, dono, itemId)
	                    ServerScriptService/Roubo/ItemComprado:Fire(jogador, itemId)
	Peças dentro de cada base (por tag): SlotRoubo, EntregaBase, TravaBase, PortaBase, PlacaBase.
]]

local CollectionService = game:GetService("CollectionService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerScriptService = game:GetService("ServerScriptService")

local PlayerData = require(ServerScriptService.Dados.PlayerData)
local Currency = require(ServerScriptService.Moedas.Currency)
local Config = require(script.Parent.Config)
local shared = ReplicatedStorage:WaitForChild("Roubo")
local Catalog = require(shared:WaitForChild("Itens"))
local modelsFolder = shared:WaitForChild("Modelos")
local noticeRemote = shared:WaitForChild("Aviso") :: RemoteEvent
local stolenEvent = script.Parent:WaitForChild("ItemRoubado") :: BindableEvent
local boughtEvent = script.Parent:WaitForChild("ItemComprado") :: BindableEvent

local PROMPT_TAG = "PromptRoubo"
local RARITY_COLORS = {
	["Comum"] = Color3.fromRGB(235, 235, 235),
	["Raro"] = Color3.fromRGB(90, 170, 255),
	["Épico"] = Color3.fromRGB(190, 110, 255),
	["Lendário"] = Color3.fromRGB(255, 200, 40),
	["Mítico"] = Color3.fromRGB(255, 70, 70),
}

type Item = {
	id: string,
	instance: PVInstance,
	anchor: BasePart,
	owner: Player?,
	base: Model?,
	slot: BasePart?,
}
type Base = {
	model: Model,
	owner: Player?,
	slots: { BasePart },
	items: { [BasePart]: Item },
	doors: { BasePart },
	doorLook: { [BasePart]: { number } },
	lock: BasePart?,
	deliveries: { BasePart },
	sign: BasePart?,
	lockedUntil: number,
	cooldownUntil: number,
	folder: Folder,
}
type Carry = { item: Item, from: Player?, started: number, weld: WeldConstraint?, origin: Vector3, speed: number }

local Bases = {}

PlayerData.RegisterDefault(Config.DATA_KEY, { items = {} })

local byId: { [string]: any } = {}
local totalChance = 0
for _, item in Catalog do
	byId[item.id] = item
	totalChance += math.max(0, item.chance or 0)
end

local bases: { [Model]: Base } = {}
local baseOf: { [Player]: Base } = {}
local carrying: { [Player]: Carry } = {}
local shopFolder = Instance.new("Folder")
shopFolder.Name = "RouboLoja"
shopFolder.Parent = workspace
local shopCount = 0

local function notify(player: Player?, text: string)
	if player and player.Parent then
		noticeRemote:FireClient(player, text)
	end
end

local function now(): number
	return workspace:GetServerTimeNow()
end

-- ------------------------------------------------------------------ visual dos itens
local function partsOf(instance: Instance): { BasePart }
	local parts = {}
	if instance:IsA("BasePart") then
		table.insert(parts, instance)
	end
	for _, descendant in instance:GetDescendants() do
		if descendant:IsA("BasePart") then
			table.insert(parts, descendant)
		end
	end
	return parts
end

local function createVisual(id: string): (PVInstance, BasePart)
	local info = byId[id]
	local template = modelsFolder:FindFirstChild(id)
	local instance: PVInstance
	local anchor: BasePart
	if template and template:IsA("Model") and template:FindFirstChildWhichIsA("BasePart", true) then
		local model = template:Clone()
		anchor = model.PrimaryPart or model:FindFirstChildWhichIsA("BasePart", true) :: BasePart
		model.PrimaryPart = anchor
		for _, part in partsOf(model) do
			if part ~= anchor then
				local weld = Instance.new("WeldConstraint")
				weld.Part0 = anchor
				weld.Part1 = part
				weld.Parent = part
			end
		end
		instance = model
	else
		local part = Instance.new("Part")
		local size = info.size or 2.5
		part.Size = Vector3.new(size, size, size)
		part.Color = Color3.fromRGB(info.color[1], info.color[2], info.color[3])
		part.Material = Enum.Material.SmoothPlastic
		anchor = part
		instance = part
	end
	instance.Name = info.name
	for _, part in partsOf(instance) do
		part.Anchored = true
		part.CanCollide = false
	end
	instance:SetAttribute("Item", id)

	local billboard = Instance.new("BillboardGui")
	billboard.Name = "Info"
	billboard.Size = UDim2.fromOffset(160, 44)
	billboard.StudsOffsetWorldSpace = Vector3.new(0, anchor.Size.Y / 2 + 1.6, 0)
	billboard.MaxDistance = 70
	local label = Instance.new("TextLabel")
	label.Size = UDim2.fromScale(1, 1)
	label.BackgroundTransparency = 1
	label.TextColor3 = RARITY_COLORS[info.rarity] or Color3.new(1, 1, 1)
	label.TextStrokeTransparency = 0.3
	label.FontFace = Font.fromEnum(Enum.Font.GothamBold)
	label.TextScaled = true
	label.Text = ("%s (%s)\n%d/s"):format(info.name, info.rarity, info.income)
	label.Parent = billboard
	billboard.Parent = anchor
	return instance, anchor
end

local function clearPrompts(item: Item)
	for _, child in item.anchor:GetChildren() do
		if child:IsA("ProximityPrompt") then
			child:Destroy()
		end
	end
end

-- O RequiresLineOfSight do prompt só vale no cliente: um cliente alterado dispara o prompt através da parede.
-- Aqui o servidor confere a visão com um raio do personagem até o item (peças sem colisão não bloqueiam).
local function canSee(player: Player, item: Item): boolean
	local character = player.Character
	local root = character and character:FindFirstChild("HumanoidRootPart") :: BasePart?
	if not root then
		return false
	end
	local origin = root.Position + Vector3.new(0, 1.5, 0)
	local target = item.anchor.Position
	local ignore: { Instance } = { character :: Model, item.instance }
	for _ = 1, 4 do
		local params = RaycastParams.new()
		params.FilterType = Enum.RaycastFilterType.Exclude
		params.FilterDescendantsInstances = ignore
		local hit = workspace:Raycast(origin, target - origin, params)
		if not hit then
			return true
		end
		if hit.Instance.CanCollide then
			return false
		end
		table.insert(ignore, hit.Instance)
	end
	return true
end

local function addPrompt(item: Item, name: string, action: string, object: string, audience: string, hold: number)
	local prompt = Instance.new("ProximityPrompt")
	prompt.Name = name
	prompt.ActionText = action
	prompt.ObjectText = object
	prompt.HoldDuration = hold
	prompt.MaxActivationDistance = 9
	prompt.RequiresLineOfSight = true
	prompt:SetAttribute("Para", audience)
	prompt:SetAttribute("Dono", if item.owner then item.owner.UserId else 0)
	if name == "Vender" then
		prompt.KeyboardKeyCode = Enum.KeyCode.F
		prompt.GamepadKeyCode = Enum.KeyCode.ButtonY
	end
	CollectionService:AddTag(prompt, PROMPT_TAG)
	prompt.Parent = item.anchor
	return prompt
end

-- Jogadores cujos itens salvos já foram colocados na base: antes disso, salvar apagaria os itens que ainda não
-- apareceram (ex.: os dados demoraram mais que o WaitForData para carregar).
local restored: { [Player]: boolean } = {}

-- Quantos itens estão sendo carregados para fora da base deste jogador (roubos em andamento).
local function carriedFrom(player: Player?): { string }
	local ids = {}
	if player then
		for _, carry in carrying do
			if carry.from == player then
				table.insert(ids, carry.item.id)
			end
		end
	end
	return ids
end

-- Vaga livre. Cada item em roubo reserva uma vaga do dono: se o ladrão for pego, o item sempre tem para onde voltar.
local function freeSlot(base: Base): BasePart?
	local reserved = #carriedFrom(base.owner)
	for _, slot in base.slots do
		if not base.items[slot] then
			if reserved == 0 then
				return slot
			end
			reserved -= 1
		end
	end
	return nil
end

-- Salva os itens da base E os que estão sendo roubados dela: o item só sai dos dados do dono quando o ladrão o entrega.
local function save(player: Player?)
	if not player or not player.Parent or not PlayerData.IsLoaded(player) or not restored[player] then
		return
	end
	local base = baseOf[player]
	local ids = {}
	if base then
		for _, slot in base.slots do
			local item = base.items[slot]
			if item then
				table.insert(ids, item.id)
			end
		end
	end
	for _, id in carriedFrom(player) do
		table.insert(ids, id)
	end
	PlayerData.Set(player, Config.DATA_KEY, { items = ids })
end

-- ------------------------------------------------------------------ vagas
local onStealPrompt: (Item, Player) -> ()
local onSellPrompt: (Item, Player) -> ()

local function placeInSlot(item: Item, player: Player): boolean
	local base = baseOf[player]
	local slot = base and freeSlot(base)
	if not base or not slot then
		return false
	end
	item.owner = player
	item.base = base.model
	item.slot = slot
	base.items[slot] = item
	for _, part in partsOf(item.instance) do
		part.Anchored = true
		part.CanCollide = false
	end
	item.instance:PivotTo(slot.CFrame * CFrame.new(0, slot.Size.Y / 2 + item.anchor.Size.Y / 2, 0))
	item.instance.Parent = base.folder
	clearPrompts(item)
	local info = byId[item.id]
	local steal = addPrompt(item, "Roubar", "Roubar", info.name, "outros", Config.STEAL_HOLD)
	steal.Triggered:Connect(function(thief)
		onStealPrompt(item, thief)
	end)
	local sellValue = math.floor(info.price * Config.SELL_FRACTION)
	local sell = addPrompt(item, "Vender", ("Vender (%d)"):format(sellValue), info.name, "dono", 0.5)
	sell.Triggered:Connect(function(seller)
		onSellPrompt(item, seller)
	end)
	return true
end

local function removeFromSlot(item: Item)
	local base = item.base and bases[item.base]
	if base and item.slot and base.items[item.slot] == item then
		base.items[item.slot] = nil
	end
	item.slot = nil
	item.base = nil
end

function Bases.Give(player: Player, id: string): boolean
	if not byId[id] then
		return false
	end
	local instance, anchor = createVisual(id)
	local item: Item = { id = id, instance = instance, anchor = anchor }
	if placeInSlot(item, player) then
		save(player)
		return true
	end
	instance:Destroy()
	return false
end

-- ------------------------------------------------------------------ carregar e devolver
local function setSpeedFactor(player: Player, factor: number)
	local character = player.Character
	local humanoid = character and character:FindFirstChildOfClass("Humanoid")
	if not humanoid then
		return
	end
	local base = humanoid:GetAttribute("VelocidadeBase")
	if type(base) ~= "number" then
		-- Sem o kit Melhorias (que mantém VelocidadeBase): guarda a velocidade atual como base, em vez de 16 fixo,
		-- para não apagar a velocidade definida pelo jogo.
		local previous = humanoid:GetAttribute("FatorVelocidade")
		base = humanoid.WalkSpeed / (if type(previous) == "number" and previous > 0 then previous else 1)
		humanoid:SetAttribute("VelocidadeBase", base)
	end
	humanoid:SetAttribute("FatorVelocidade", factor)
	humanoid.WalkSpeed = (base :: number) * factor
end

local function stopCarry(thief: Player): Carry?
	local carry = carrying[thief]
	if not carry then
		return nil
	end
	carrying[thief] = nil
	if carry.weld then
		carry.weld:Destroy()
	end
	-- O item pode ter caído do mapa (e sido destruído) junto com o personagem: recria o visual.
	if not carry.item.instance.Parent then
		local instance, anchor = createVisual(carry.item.id)
		carry.item.instance = instance
		carry.item.anchor = anchor
	end
	thief:SetAttribute("Carregando", nil)
	setSpeedFactor(thief, 1)
	return carry
end

local function returnItem(thief: Player, reason: string)
	local carry = stopCarry(thief)
	if not carry then
		return
	end
	local owner = carry.from
	if owner and owner.Parent and placeInSlot(carry.item, owner) then
		save(owner)
		notify(owner, ("%s voltou para sua base!"):format(byId[carry.item.id].name))
	else
		-- Sem dono na partida o item volta com ele (continua nos dados salvos dele); só o visual some.
		carry.item.instance:Destroy()
	end
	notify(thief, reason)
end

-- Entrega rápida demais para a distância? O cliente controla o próprio movimento, então um exploit poderia
-- teleportar o ladrão até a base. Folga generosa (2x a velocidade de quem carrega + 1 s) para não punir quem joga limpo.
local function tooFast(carry: Carry, pad: BasePart): boolean
	local distance = (Vector3.new(pad.Position.X, 0, pad.Position.Z) - Vector3.new(carry.origin.X, 0, carry.origin.Z)).Magnitude
	local minimum = distance / math.max(1, carry.speed * 2) - 1
	return now() - carry.started < minimum
end

local function deliver(thief: Player, pad: BasePart?)
	local carry = carrying[thief]
	if not carry then
		return
	end
	if pad and tooFast(carry, pad) then
		returnItem(thief, "Entrega impossível de tão rápida: o item voltou.")
		return
	end
	local base = baseOf[thief]
	if not base or not freeSlot(base) then
		notify(thief, "Sua base está cheia: venda um item para abrir espaço.")
		return
	end
	stopCarry(thief)
	placeInSlot(carry.item, thief)
	save(thief)
	save(carry.from) -- agora sim o item sai dos dados do dono
	stolenEvent:Fire(thief, carry.from, carry.item.id)
	notify(thief, ("Você roubou %s!"):format(byId[carry.item.id].name))
	if carry.from then
		notify(carry.from, ("%s roubou seu %s!"):format(thief.DisplayName, byId[carry.item.id].name))
	end
end

function Bases.IsLocked(model: Model): boolean
	local base = bases[model]
	return base ~= nil and now() < base.lockedUntil
end

onStealPrompt = function(item: Item, thief: Player)
	local owner = item.owner
	local base = item.base and bases[item.base]
	if not owner or owner == thief or not base or base.items[item.slot :: BasePart] ~= item then
		return
	end
	if carrying[thief] then
		notify(thief, "Você já está carregando um item.")
		return
	end
	if not baseOf[thief] then
		notify(thief, "Você precisa de uma base para guardar o item.")
		return
	end
	if not freeSlot(baseOf[thief]) then
		notify(thief, "Sua base está cheia: venda um item antes de roubar.")
		return
	end
	if Bases.IsLocked(base.model) then
		notify(thief, "Essa base está trancada.")
		return
	end
	if not canSee(thief, item) then
		return
	end
	local character = thief.Character
	local root = character and character:FindFirstChild("HumanoidRootPart") :: BasePart?
	local humanoid = character and character:FindFirstChildOfClass("Humanoid")
	if not root or not humanoid or humanoid.Health <= 0 then
		return
	end
	removeFromSlot(item)
	clearPrompts(item)
	item.instance.Parent = workspace
	item.instance:PivotTo(root.CFrame * CFrame.new(0, 3 + item.anchor.Size.Y / 2, 0))
	local weld = Instance.new("WeldConstraint")
	weld.Part0 = root
	weld.Part1 = item.anchor
	weld.Parent = item.anchor
	for _, part in partsOf(item.instance) do
		part.Massless = true
		part.CanCollide = false
		part.Anchored = false
	end
	carrying[thief] = {
		item = item,
		from = owner,
		started = now(),
		weld = weld,
		origin = root.Position,
		speed = humanoid.WalkSpeed * Config.CARRY_SPEED_FACTOR,
	}
	save(owner) -- mesma lista (o item roubado continua contando), mas grava o estado atual
	thief:SetAttribute("Carregando", byId[item.id].name)
	setSpeedFactor(thief, Config.CARRY_SPEED_FACTOR)
	notify(thief, "Leve até a sua base!")
	notify(owner, ("%s está roubando seu %s!"):format(thief.DisplayName, byId[item.id].name))
end

onSellPrompt = function(item: Item, seller: Player)
	if item.owner ~= seller or not item.slot then
		return
	end
	local value = math.floor(byId[item.id].price * Config.SELL_FRACTION)
	removeFromSlot(item)
	item.instance:Destroy()
	save(seller)
	if value > 0 then
		Currency.Add(seller, value)
	end
	notify(seller, ("Vendido por %d moedas."):format(value))
end

-- ------------------------------------------------------------------ bases
local function setDoors(base: Base, locked: boolean)
	for _, door in base.doors do
		local look = base.doorLook[door]
		door.CanCollide = locked
		door.Transparency = if locked then 0.35 else look[1]
	end
end

local function setupBase(model: Instance)
	if not model:IsA("Model") or not model:IsDescendantOf(workspace) or bases[model] then
		return
	end
	local folder = Instance.new("Folder")
	folder.Name = "Itens"
	folder.Parent = model
	local base: Base = {
		model = model,
		slots = {},
		items = {},
		doors = {},
		doorLook = {},
		deliveries = {},
		lockedUntil = 0,
		cooldownUntil = 0,
		folder = folder,
	}
	for _, descendant in model:GetDescendants() do
		if descendant:IsA("BasePart") then
			if CollectionService:HasTag(descendant, "SlotRoubo") then
				table.insert(base.slots, descendant)
			elseif CollectionService:HasTag(descendant, "PortaBase") then
				table.insert(base.doors, descendant)
				base.doorLook[descendant] = { descendant.Transparency }
			elseif CollectionService:HasTag(descendant, "TravaBase") then
				base.lock = descendant
			elseif CollectionService:HasTag(descendant, "EntregaBase") then
				table.insert(base.deliveries, descendant)
			elseif CollectionService:HasTag(descendant, "PlacaBase") then
				base.sign = descendant
			end
		end
	end
	table.sort(base.slots, function(a, b)
		return a.Name < b.Name
	end)
	if #base.slots == 0 then
		warn(("[Roubo] a base %s não tem peças com a tag SlotRoubo"):format(model:GetFullName()))
	end
	if #base.deliveries == 0 then
		base.deliveries = base.slots
	end
	setDoors(base, false)
	bases[model] = base

	for _, pad in base.deliveries do
		pad.Touched:Connect(function(hit: BasePart)
			local character = hit:FindFirstAncestorOfClass("Model")
			local player = character and Players:GetPlayerFromCharacter(character)
			if player and carrying[player] and baseOf[player] == base then
				deliver(player, pad)
			end
		end)
	end

	for _, door in base.doors do
		door.Touched:Connect(function(hit: BasePart)
			if not Config.DOOR_KILLS or not Bases.IsLocked(model) then
				return
			end
			local character = hit:FindFirstAncestorOfClass("Model")
			local player = character and Players:GetPlayerFromCharacter(character)
			local humanoid = character and character:FindFirstChildOfClass("Humanoid")
			if player and humanoid and player ~= base.owner then
				humanoid.Health = 0
			end
		end)
	end

	local lock = base.lock
	if lock then
		local prompt = Instance.new("ProximityPrompt")
		prompt.Name = "Trancar"
		prompt.ActionText = "Trancar base"
		prompt.ObjectText = ("%d s"):format(Config.LOCK_SECONDS)
		prompt.MaxActivationDistance = 8
		prompt:SetAttribute("Para", "dono")
		prompt:SetAttribute("Dono", 0)
		CollectionService:AddTag(prompt, PROMPT_TAG)
		prompt.Parent = lock
		prompt.Triggered:Connect(function(player: Player)
			if player ~= base.owner then
				return
			end
			local t = now()
			if t < base.cooldownUntil then
				notify(player, ("Espere %d s para trancar de novo."):format(math.ceil(base.cooldownUntil - t)))
				return
			end
			base.lockedUntil = t + Config.LOCK_SECONDS
			base.cooldownUntil = base.lockedUntil + Config.LOCK_COOLDOWN
			model:SetAttribute("TrancadaAte", base.lockedUntil)
			model:SetAttribute("TravaLiberaEm", base.cooldownUntil)
			setDoors(base, true)
			notify(player, ("Base trancada por %d s."):format(Config.LOCK_SECONDS))
			local lockedUntil = base.lockedUntil
			task.delay(Config.LOCK_SECONDS, function()
				if base.lockedUntil == lockedUntil then
					setDoors(base, false)
				end
			end)
		end)
	end
end

local function setSign(base: Base)
	local sign = base.sign
	if not sign then
		return
	end
	local gui = sign:FindFirstChild("Dono") :: BillboardGui?
	if not gui then
		local billboard = Instance.new("BillboardGui")
		billboard.Name = "Dono"
		billboard.Size = UDim2.fromOffset(220, 50)
		billboard.StudsOffsetWorldSpace = Vector3.new(0, sign.Size.Y / 2 + 2, 0)
		billboard.MaxDistance = 150
		local label = Instance.new("TextLabel")
		label.Size = UDim2.fromScale(1, 1)
		label.BackgroundTransparency = 1
		label.TextColor3 = Color3.new(1, 1, 1)
		label.TextStrokeTransparency = 0.2
		label.FontFace = Font.fromEnum(Enum.Font.GothamBlack)
		label.TextScaled = true
		label.Parent = billboard
		billboard.Parent = sign
		gui = billboard
	end
	local label = (gui :: BillboardGui):FindFirstChildOfClass("TextLabel") :: TextLabel
	label.Text = if base.owner then ("Base de %s"):format(base.owner.DisplayName) else "Base livre"
end

local function setPromptOwner(base: Base)
	local userId = if base.owner then base.owner.UserId else 0
	if base.lock then
		local prompt = base.lock:FindFirstChild("Trancar")
		if prompt then
			prompt:SetAttribute("Dono", userId)
		end
	end
end

function Bases.BaseOf(player: Player): Model?
	local base = baseOf[player]
	return if base then base.model else nil
end

function Bases.Items(player: Player): { string }
	local base = baseOf[player]
	local ids = {}
	if base then
		for _, slot in base.slots do
			local item = base.items[slot]
			if item then
				table.insert(ids, item.id)
			end
		end
	end
	return ids
end

function Bases.AssignBase(player: Player)
	local free = {}
	for _, base in bases do
		if not base.owner then
			table.insert(free, base)
		end
	end
	table.sort(free, function(a, b)
		return a.model.Name < b.model.Name
	end)
	local base = free[1]
	if not base then
		-- Adiado: na entrada o cliente ainda não está ouvindo o aviso.
		task.delay(
			5,
			notify,
			player,
			"Todas as bases estão ocupadas neste servidor: você recebe a próxima que vagar."
		)
		return
	end
	base.owner = player
	baseOf[player] = base
	base.model:SetAttribute("Dono", player.UserId)
	base.model:SetAttribute("DonoNome", player.DisplayName)
	setSign(base)
	setPromptOwner(base)
	local function restore()
		if baseOf[player] ~= base or restored[player] then
			return
		end
		local saved = PlayerData.Get(player, Config.DATA_KEY)
		local ids = type(saved) == "table" and saved.items or {}
		for _, id in ids do
			if type(id) == "string" and byId[id] then
				local instance, anchor = createVisual(id)
				local item: Item = { id = id, instance = instance, anchor = anchor }
				if not placeInSlot(item, player) then
					instance:Destroy()
				end
			end
		end
		restored[player] = true
	end
	if PlayerData.WaitForData(player) then
		restore()
	else
		-- Os dados demoraram: coloca os itens quando chegarem (até lá, nada é salvo por cima deles).
		local connection
		connection = PlayerData.Loaded:Connect(function(loaded: Player)
			if loaded == player then
				connection:Disconnect()
				restore()
			end
		end)
	end
	local spawnPoint = base.deliveries[1]
	local character = player.Character
	if spawnPoint and character then
		character:PivotTo(spawnPoint.CFrame + Vector3.new(0, 4, 0))
	end
end

function Bases.ReleaseBase(player: Player)
	if carrying[player] then
		returnItem(player, "")
	end
	-- Itens sendo roubados de quem saiu voltam com o dono (continuam nos dados dele): o ladrão perde o item.
	-- Assim um item nunca fica duplicado (com o ladrão e nos dados do dono) nem se perde.
	save(player)
	for thief, carry in carrying do
		if carry.from == player then
			carry.from = nil
			stopCarry(thief)
			carry.item.instance:Destroy()
			notify(thief, "O dono saiu do jogo e levou o item.")
		end
	end
	restored[player] = nil
	local base = baseOf[player]
	baseOf[player] = nil
	if not base then
		return
	end
	for slot, item in base.items do
		item.instance:Destroy()
		base.items[slot] = nil
	end
	base.owner = nil
	base.lockedUntil = 0
	base.cooldownUntil = 0
	setDoors(base, false)
	base.model:SetAttribute("Dono", nil)
	base.model:SetAttribute("DonoNome", nil)
	base.model:SetAttribute("TrancadaAte", nil)
	base.model:SetAttribute("TravaLiberaEm", nil)
	setSign(base)
	setPromptOwner(base)
	-- Quem entrou com todas as bases ocupadas recebe a que acabou de vagar.
	for _, waiting in Players:GetPlayers() do
		if waiting ~= player and not baseOf[waiting] then
			task.spawn(Bases.AssignBase, waiting)
			break
		end
	end
end

-- Ao renascer o personagem: leva o jogador para a própria base.
function Bases.SpawnAtBase(player: Player, character: Model)
	local base = baseOf[player]
	local spawnPoint = base and base.deliveries[1]
	if spawnPoint then
		task.defer(function()
			character:PivotTo(spawnPoint.CFrame + Vector3.new(0, 4, 0))
		end)
	end
end

-- ------------------------------------------------------------------ loja
local function pickItem(): string?
	if totalChance <= 0 then
		return nil
	end
	local roll = math.random() * totalChance
	for _, item in Catalog do
		roll -= math.max(0, item.chance or 0)
		if roll <= 0 then
			return item.id
		end
	end
	return Catalog[#Catalog].id
end

function Bases.SpawnShopItem()
	if shopCount >= Config.MAX_SPAWNED then
		return
	end
	local spots = {}
	for _, part in CollectionService:GetTagged(Config.SPAWN_TAG) do
		if part:IsA("BasePart") and part:IsDescendantOf(workspace) then
			table.insert(spots, part)
		end
	end
	local id = pickItem()
	if #spots == 0 or not id then
		return
	end
	local spot = spots[math.random(1, #spots)]
	local info = byId[id]
	local instance, anchor = createVisual(id)
	local item: Item = { id = id, instance = instance, anchor = anchor }
	local offset = Vector3.new(
		(math.random() - 0.5) * math.max(0, spot.Size.X - 4),
		spot.Size.Y / 2 + anchor.Size.Y / 2,
		(math.random() - 0.5) * math.max(0, spot.Size.Z - 4)
	)
	instance:PivotTo(spot.CFrame * CFrame.new(offset))
	instance.Parent = shopFolder
	shopCount += 1
	local sold = false
	local prompt = addPrompt(item, "Comprar", ("Comprar (%d)"):format(info.price), info.name, "todos", 0)
	prompt.Triggered:Connect(function(buyer: Player)
		if sold then
			return
		end
		local base = baseOf[buyer]
		if not canSee(buyer, item) then
			return
		end
		if not base or not freeSlot(base) then
			notify(buyer, "Sua base está cheia.")
			return
		end
		if not PlayerData.IsLoaded(buyer) or not Currency.Spend(buyer, info.price) then
			notify(buyer, ("%s custa %d moedas."):format(info.name, info.price))
			return
		end
		sold = true
		shopCount -= 1
		placeInSlot(item, buyer)
		save(buyer)
		boughtEvent:Fire(buyer, id)
		notify(buyer, ("Você comprou %s!"):format(info.name))
	end)
	task.delay(Config.ITEM_LIFETIME, function()
		if not sold then
			sold = true
			shopCount -= 1
			instance:Destroy()
		end
	end)
end

-- ------------------------------------------------------------------ laços
function Bases.PayIncome()
	for player, base in baseOf do
		local total = 0
		for _, item in base.items do
			total += byId[item.id].income or 0
		end
		if total > 0 and PlayerData.IsLoaded(player) then
			pcall(Currency.AddBoosted, player, total * Config.INCOME_INTERVAL)
		end
	end
end

function Bases.CheckCarries()
	local t = now()
	for thief, carry in carrying do
		local character = thief.Character
		local root = character and character:FindFirstChild("HumanoidRootPart") :: BasePart?
		local humanoid = character and character:FindFirstChildOfClass("Humanoid")
		if not root or not humanoid or humanoid.Health <= 0 or not (carry.weld and carry.weld.Parent) then
			returnItem(thief, "Você caiu e o item voltou!")
		elseif t - carry.started > Config.CARRY_TIMEOUT then
			returnItem(thief, "Demorou demais: o item voltou!")
		else
			local owner = carry.from
			local ownerRoot = owner
				and owner.Character
				and owner.Character:FindFirstChild("HumanoidRootPart") :: BasePart?
			if ownerRoot and (ownerRoot.Position - root.Position).Magnitude <= Config.RETURN_DISTANCE then
				returnItem(thief, "O dono pegou você! O item voltou.")
			end
		end
	end
end

function Bases.Start()
	for _, model in CollectionService:GetTagged(Config.BASE_TAG) do
		setupBase(model)
	end
	CollectionService:GetInstanceAddedSignal(Config.BASE_TAG):Connect(setupBase)
end

return Bases
