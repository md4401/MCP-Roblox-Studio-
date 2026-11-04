-- Kit Pets — servidor: ovos no mapa (tag EGG_TAG), remotes e seguidores ao renascer o personagem.
local CollectionService = game:GetService("CollectionService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerScriptService = game:GetService("ServerScriptService")

local PlayerData = require(ServerScriptService.Dados.PlayerData)
local Currency = require(ServerScriptService.Moedas.Currency)
local Config = require(script.Parent.Config)
local PetService = require(script.Parent.PetService)

local shared = ReplicatedStorage:WaitForChild("Pets")
local Catalog = require(shared:WaitForChild("Catalogo"))
local getRemote = shared:WaitForChild("Obter") :: RemoteFunction
local actionRemote = shared:WaitForChild("Acao") :: RemoteFunction
local hatchedRemote = shared:WaitForChild("Chocou") :: RemoteEvent
shared:SetAttribute("MostrarInterface", Config.SHOW_DEFAULT_UI)

local eggsById = {}
for _, egg in Catalog.eggs do
	eggsById[egg.id] = egg
end

local lastHatch: { [Player]: number } = {}
local lastAction: { [Player]: number } = {}

local configuredEggs: { [Instance]: boolean } = {}

local function setupEgg(egg: Instance)
	-- A tag pode ser posta de novo (ou o ovo clonado com a tag): um ovo só ganha um prompt.
	if not egg:IsDescendantOf(workspace) or configuredEggs[egg] then
		return
	end
	configuredEggs[egg] = true
	egg.Destroying:Connect(function()
		configuredEggs[egg] = nil
	end)
	local anchor = if egg:IsA("BasePart")
		then egg
		elseif egg:IsA("Model") then egg.PrimaryPart or egg:FindFirstChildWhichIsA("BasePart", true)
		else nil
	local eggId = egg:GetAttribute("Ovo")
	local info = type(eggId) == "string" and eggsById[eggId] or nil
	if not anchor or not info then
		warn(("[Pets] %s precisa do atributo Ovo com um id do catálogo"):format(egg:GetFullName()))
		return
	end
	local prompt = Instance.new("ProximityPrompt")
	prompt.Name = "Chocar"
	prompt.ActionText = "Chocar"
	prompt.ObjectText = ("%s (%d)"):format(info.name, info.price)
	prompt.HoldDuration = 0.3
	prompt.MaxActivationDistance = 10
	prompt.Parent = anchor
	prompt.Triggered:Connect(function(player: Player)
		local now = os.clock()
		if lastHatch[player] and now - lastHatch[player] < Config.HATCH_COOLDOWN then
			return
		end
		lastHatch[player] = now
		local petId, message = PetService.Hatch(player, info.id)
		hatchedRemote:FireClient(player, petId, message)
	end)
end

for _, egg in CollectionService:GetTagged(Config.EGG_TAG) do
	setupEgg(egg)
end
CollectionService:GetInstanceAddedSignal(Config.EGG_TAG):Connect(setupEgg)

getRemote.OnServerInvoke = function(player: Player)
	return { pets = PetService.List(player), equipMax = Config.EQUIP_MAX }
end

actionRemote.OnServerInvoke = function(player: Player, action: unknown, uid: unknown)
	local now = os.clock()
	if lastAction[player] and now - lastAction[player] < 0.2 then
		return { ok = false, message = "Devagar." }
	end
	lastAction[player] = now
	if type(uid) ~= "string" then
		return { ok = false, message = "Pedido inválido." }
	end
	if action == "equipar" or action == "desequipar" then
		local ok, message = PetService.SetEquipped(player, uid, action == "equipar")
		return { ok = ok, message = message }
	elseif action == "apagar" then
		local ok = PetService.Remove(player, uid)
		return { ok = ok, message = if ok then "Pet apagado." else "Pet não encontrado." }
	end
	return { ok = false, message = "Ação desconhecida." }
end

local function setup(player: Player)
	if not PlayerData.WaitForData(player) then
		return
	end
	Currency.RefreshMultiplier(player)
	player.CharacterAdded:Connect(function(character)
		character:WaitForChild("HumanoidRootPart", 10)
		PetService.RefreshFollowers(player)
	end)
	if player.Character then
		PetService.RefreshFollowers(player)
	end
end

Players.PlayerAdded:Connect(setup)
Players.PlayerRemoving:Connect(function(player)
	lastHatch[player] = nil
	lastAction[player] = nil
end)
for _, player in Players:GetPlayers() do
	task.spawn(setup, player)
end
