--[[
	Kit Checkpoints — peças com a tag Config.TAG e o atributo Config.ORDER_ATTRIBUTE (1, 2, 3...).
	Tocar no próximo checkpoint salva o estágio; ao renascer, o jogador volta ao último checkpoint.
	Estágio 0 = SpawnLocation normal.
]]

local CollectionService = game:GetService("CollectionService")
local Players = game:GetService("Players")
local ServerScriptService = game:GetService("ServerScriptService")

local PlayerData = require(ServerScriptService.Dados.PlayerData)
local Config = require(script.Parent.Config)

PlayerData.RegisterDefault(Config.DATA_KEY, 0)

local checkpoints: { [number]: BasePart } = {}
local touchDebounce: { [Player]: number } = {}

local function orderOf(part: Instance): number?
	local order = part:GetAttribute(Config.ORDER_ATTRIBUTE)
	return if type(order) == "number" then order else nil
end

local function statFor(player: Player): IntValue?
	if not Config.SHOW_LEADERSTATS then
		return nil
	end
	local leaderstats = player:FindFirstChild("leaderstats")
	if not leaderstats then
		leaderstats = Instance.new("Folder")
		leaderstats.Name = "leaderstats"
		leaderstats.Parent = player
	end
	local stat = leaderstats:FindFirstChild(Config.STAT_NAME)
	if not stat then
		stat = Instance.new("IntValue")
		stat.Name = Config.STAT_NAME
		stat.Parent = leaderstats
	end
	return stat :: IntValue
end

local function onTouched(part: BasePart, hit: BasePart)
	local character = hit:FindFirstAncestorOfClass("Model")
	local player = character and Players:GetPlayerFromCharacter(character)
	if not player or not PlayerData.IsLoaded(player) then
		return
	end
	local humanoid = character:FindFirstChildOfClass("Humanoid")
	if not humanoid or humanoid.Health <= 0 then
		return
	end
	local now = os.clock()
	if (touchDebounce[player] or 0) > now then
		return
	end
	touchDebounce[player] = now + 0.5

	local order = orderOf(part)
	local current = PlayerData.Get(player, Config.DATA_KEY)
	if not order or order <= current then
		return
	end
	if not Config.ALLOW_SKIP and order ~= current + 1 then
		return
	end
	PlayerData.Set(player, Config.DATA_KEY, order)
	local stat = statFor(player)
	if stat then
		stat.Value = order
	end
end

local function register(instance: Instance)
	-- Só objetos no Workspace (cópias em snapshots/ServerStorage mantêm as tags e devem ser ignoradas).
	if not instance:IsA("BasePart") or not instance:IsDescendantOf(workspace) then
		return
	end
	local order = orderOf(instance)
	if not order then
		warn(("[Checkpoints] %s não tem o atributo %s"):format(instance:GetFullName(), Config.ORDER_ATTRIBUTE))
		return
	end
	checkpoints[order] = instance
	instance.Touched:Connect(function(hit)
		onTouched(instance, hit)
	end)
end

local function unregister(instance: Instance)
	for order, part in checkpoints do
		if part == instance then
			checkpoints[order] = nil
		end
	end
end

local function onCharacterAdded(player: Player, character: Model)
	local stage = PlayerData.Get(player, Config.DATA_KEY)
	local part = checkpoints[stage]
	if not part then
		return
	end
	-- Espera o personagem estar montado antes de reposicionar.
	character:WaitForChild("HumanoidRootPart", 5)
	task.defer(function()
		if character.Parent then
			character:PivotTo(part.CFrame + Vector3.new(0, part.Size.Y / 2 + 3, 0))
		end
	end)
end

local function setup(player: Player)
	if not PlayerData.WaitForData(player) then
		return
	end
	local stat = statFor(player)
	if stat then
		stat.Value = PlayerData.Get(player, Config.DATA_KEY)
	end
	player.CharacterAdded:Connect(function(character)
		onCharacterAdded(player, character)
	end)
	if player.Character then
		onCharacterAdded(player, player.Character)
	end
end

for _, instance in CollectionService:GetTagged(Config.TAG) do
	register(instance)
end
CollectionService:GetInstanceAddedSignal(Config.TAG):Connect(register)
CollectionService:GetInstanceRemovedSignal(Config.TAG):Connect(unregister)

Players.PlayerAdded:Connect(setup)
for _, player in Players:GetPlayers() do
	task.spawn(setup, player)
end
Players.PlayerRemoving:Connect(function(player)
	touchDebounce[player] = nil
end)
