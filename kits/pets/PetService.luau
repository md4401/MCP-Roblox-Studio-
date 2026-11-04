--!strict
--[[
	Kit Pets — API do servidor (pets salvos pelo kit Dados, ovos pagos com o kit Moedas).

	  PetService.List(jogador) -> {[uid] = {id = petId, eq = equipado}}
	  PetService.Multiplier(jogador) -> 1 + soma dos bônus equipados (registrado no Currency)
	  PetService.Give(jogador, petId) -> uid ou nil (cheio / pet desconhecido)
	  PetService.Hatch(jogador, ovoId) -> (petId ou nil, mensagem)
	  PetService.SetEquipped(jogador, uid, equipado) -> (ok, mensagem)
	  PetService.Remove(jogador, uid) -> bool
	Evento (servidor): ServerScriptService/Pets/PetChocado:Fire(jogador, petId)
]]

local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerScriptService = game:GetService("ServerScriptService")

local PlayerData = require(ServerScriptService.Dados.PlayerData)
local Currency = require(ServerScriptService.Moedas.Currency)
local Config = require(script.Parent.Config)
local shared = ReplicatedStorage:WaitForChild("Pets")
local Catalog = require(shared:WaitForChild("Catalogo"))
local updatedRemote = shared:WaitForChild("Atualizado") :: RemoteEvent
local hatchedEvent = script.Parent:WaitForChild("PetChocado") :: BindableEvent

type Entry = { id: string, eq: boolean }
type Data = { next: number, list: { [string]: Entry } }

local PetService = {}

PlayerData.RegisterDefault(Config.DATA_KEY, { next = 1, list = {} })

local eggsById: { [string]: any } = {}
for _, egg in Catalog.eggs do
	eggsById[egg.id] = egg
end

local function data(player: Player): Data
	local value = PlayerData.Get(player, Config.DATA_KEY)
	if type(value) ~= "table" or type(value.list) ~= "table" then
		return { next = 1, list = {} }
	end
	return value
end

local function save(player: Player, value: Data)
	PlayerData.Set(player, Config.DATA_KEY, value)
end

function PetService.List(player: Player): { [string]: Entry }
	return data(player).list
end

local function count(list: { [string]: Entry }, equippedOnly: boolean): number
	local n = 0
	for _, entry in list do
		if not equippedOnly or entry.eq then
			n += 1
		end
	end
	return n
end

function PetService.Multiplier(player: Player): number
	-- Só os EQUIP_MAX melhores equipados contam (saves antigos podem ter mais equipados que o limite atual).
	local bonuses = {}
	for _, entry in PetService.List(player) do
		local pet = Catalog.pets[entry.id]
		if entry.eq and pet then
			table.insert(bonuses, pet.bonus)
		end
	end
	table.sort(bonuses, function(a, b)
		return a > b
	end)
	local total = 1
	for i = 1, math.min(#bonuses, Config.EQUIP_MAX) do
		total += bonuses[i]
	end
	return total
end

-- ------------------------------------------------------------------ seguidores
local activeFolder = workspace:FindFirstChild("PetsAtivos")
if not activeFolder then
	activeFolder = Instance.new("Folder")
	activeFolder.Name = "PetsAtivos"
	activeFolder.Parent = workspace
end

-- Visual de um pet: troque por um modelo seu (ex.: clone de ReplicatedStorage/Pets/Modelos/<id>).
local function createPetModel(petId: string): BasePart
	local pet = Catalog.pets[petId]
	local part = Instance.new("Part")
	part.Name = pet.name
	part.Shape = Enum.PartType.Ball
	part.Size = Vector3.new(1.6, 1.6, 1.6)
	part.Color = Color3.fromRGB(pet.color[1], pet.color[2], pet.color[3])
	part.Material = Enum.Material.SmoothPlastic
	local billboard = Instance.new("BillboardGui")
	billboard.Size = UDim2.fromOffset(120, 24)
	billboard.StudsOffset = Vector3.new(0, 1.6, 0)
	billboard.AlwaysOnTop = false
	billboard.MaxDistance = 60
	local label = Instance.new("TextLabel")
	label.Size = UDim2.fromScale(1, 1)
	label.BackgroundTransparency = 1
	label.TextColor3 = Color3.new(1, 1, 1)
	label.TextStrokeTransparency = 0.4
	label.FontFace = Font.fromEnum(Enum.Font.GothamBold)
	label.TextScaled = true
	label.Text = ("%s (%s)"):format(pet.name, pet.rarity)
	label.Parent = billboard
	billboard.Parent = part
	return part
end

function PetService.RefreshFollowers(player: Player)
	local old = activeFolder:FindFirstChild(player.Name)
	if old then
		old:Destroy()
	end
	local character = player.Character
	local root = character and character:FindFirstChild("HumanoidRootPart") :: BasePart?
	if not root then
		return
	end
	for _, child in root:GetChildren() do
		if child:IsA("Attachment") and child.Name:sub(1, 8) == "PetSlot_" then
			child:Destroy()
		end
	end
	local equipped = {}
	for _, entry in PetService.List(player) do
		if entry.eq and Catalog.pets[entry.id] then
			table.insert(equipped, entry.id)
		end
	end
	if #equipped == 0 then
		return
	end
	local folder = Instance.new("Folder")
	folder.Name = player.Name
	folder.Parent = activeFolder
	for index, petId in equipped do
		local slot = Instance.new("Attachment")
		slot.Name = "PetSlot_" .. index
		slot.Position = Vector3.new((index - (#equipped + 1) / 2) * 3, 1, Config.FOLLOW_DISTANCE)
		slot.Parent = root

		local part = createPetModel(petId)
		part.CanCollide = false
		part.CanQuery = false
		part.CanTouch = false
		part.Massless = true
		part.Anchored = false
		part.CFrame = root.CFrame * CFrame.new(slot.Position)
		local attachment = Instance.new("Attachment")
		attachment.Parent = part
		local align = Instance.new("AlignPosition")
		align.Attachment0 = attachment
		align.Attachment1 = slot
		align.Responsiveness = 25
		align.MaxForce = 100000
		align.Parent = part
		local orient = Instance.new("AlignOrientation")
		orient.Attachment0 = attachment
		orient.Attachment1 = slot
		orient.Responsiveness = 25
		orient.Parent = part
		part.Parent = folder
		pcall(part.SetNetworkOwner, part, player)
	end
end

local function changed(player: Player)
	Currency.RefreshMultiplier(player)
	PetService.RefreshFollowers(player)
	updatedRemote:FireClient(player, PetService.List(player))
end

-- ------------------------------------------------------------------ API
function PetService.Give(player: Player, petId: string): string?
	if not Catalog.pets[petId] or not PlayerData.IsLoaded(player) then
		return nil
	end
	local value = table.clone(data(player))
	local list = table.clone(value.list)
	if count(list, false) >= Config.MAX_PETS then
		return nil
	end
	local uid = tostring(value.next)
	value.next += 1
	list[uid] = { id = petId, eq = Config.AUTO_EQUIP and count(list, true) < Config.EQUIP_MAX }
	value.list = list
	save(player, value)
	changed(player)
	return uid
end

local function roll(egg: any): string?
	local total = 0
	for _, weight in egg.pets do
		total += weight
	end
	if total <= 0 then
		return nil
	end
	local pick = math.random() * total
	for petId, weight in egg.pets do
		pick -= weight
		if pick <= 0 then
			return petId
		end
	end
	local first = next(egg.pets)
	return first
end

function PetService.Hatch(player: Player, eggId: string): (string?, string)
	local egg = eggsById[eggId]
	if not egg then
		return nil, "Ovo desconhecido."
	end
	if not PlayerData.IsLoaded(player) then
		return nil, "Seus dados ainda estão carregando."
	end
	if count(PetService.List(player), false) >= Config.MAX_PETS then
		return nil, "Você não tem espaço para mais pets: apague algum."
	end
	local petId = roll(egg)
	if not petId or not Catalog.pets[petId] then
		return nil, "Ovo sem pets válidos no catálogo."
	end
	if not Currency.Spend(player, egg.price) then
		return nil, ("%s custa %d moedas."):format(egg.name, egg.price)
	end
	if not PetService.Give(player, petId) then
		-- Não deveria acontecer (o espaço foi conferido acima), mas se acontecer as moedas voltam.
		Currency.Add(player, egg.price)
		return nil, "Não foi possível chocar agora; suas moedas foram devolvidas."
	end
	hatchedEvent:Fire(player, petId)
	return petId, ("Você chocou: %s (%s)!"):format(Catalog.pets[petId].name, Catalog.pets[petId].rarity)
end

function PetService.SetEquipped(player: Player, uid: string, equipped: boolean): (boolean, string)
	local value = table.clone(data(player))
	local list = table.clone(value.list)
	local entry = list[uid]
	if not entry then
		return false, "Pet não encontrado."
	end
	if equipped and not entry.eq and count(list, true) >= Config.EQUIP_MAX then
		return false, ("No máximo %d pets equipados."):format(Config.EQUIP_MAX)
	end
	list[uid] = { id = entry.id, eq = equipped }
	value.list = list
	save(player, value)
	changed(player)
	return true, if equipped then "Equipado." else "Removido da equipe."
end

function PetService.Remove(player: Player, uid: string): boolean
	local value = table.clone(data(player))
	local list = table.clone(value.list)
	if not list[uid] then
		return false
	end
	list[uid] = nil
	value.list = list
	save(player, value)
	changed(player)
	return true
end

Currency.RegisterMultiplier(PetService.Multiplier)

Players.PlayerRemoving:Connect(function(player)
	local folder = activeFolder:FindFirstChild(player.Name)
	if folder then
		folder:Destroy()
	end
end)

return PetService
