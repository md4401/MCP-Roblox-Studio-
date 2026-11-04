--[[
	Kit Rodadas — ciclo Aguardando -> Intervalo -> Rodada -> Intervalo...

	Estado público (atributos da pasta ReplicatedStorage/Rodadas, legíveis pelo cliente):
	  Estado         "Aguardando" | "Intervalo" | "Rodada"
	  TempoRestante  segundos restantes da fase atual
	  Rodada         número da rodada
	  Vivos          jogadores ainda na rodada

	Ganchos para o resto do jogo (BindableEvents em ServerScriptService/Rodadas):
	  RodadaIniciada:Fire(jogadores)       ao teleportar para a arena
	  RodadaTerminada:Fire(sobreviventes)  ao fim (tempo esgotado, todos eliminados ou, com LAST_STANDING, um só de pé)
]]

local CollectionService = game:GetService("CollectionService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local Config = require(script.Parent.Config)
local state = ReplicatedStorage:WaitForChild("Rodadas")
local roundStarted = script.Parent:WaitForChild("RodadaIniciada") :: BindableEvent
local roundEnded = script.Parent:WaitForChild("RodadaTerminada") :: BindableEvent

local roundNumber = 0

local function setState(name: string, seconds: number)
	state:SetAttribute("Estado", name)
	state:SetAttribute("TempoRestante", seconds)
end

local function countdown(name: string, seconds: number, shouldStop: (() -> boolean)?)
	-- Pelo menos 1 s por fase: com os dois tempos em 0, o laço principal giraria sem nenhuma espera.
	for remaining = math.max(1, math.floor(seconds)), 1, -1 do
		setState(name, remaining)
		task.wait(1)
		if shouldStop and shouldStop() then
			return
		end
	end
	setState(name, 0)
end

local function teleportToArena(players: { Player }): { Player }
	-- Só objetos no Workspace (cópias em snapshots/ServerStorage mantêm as tags e devem ser ignoradas).
	local spawns = {}
	for _, spawnPart in CollectionService:GetTagged(Config.ARENA_SPAWN_TAG) do
		if spawnPart:IsA("BasePart") and spawnPart:IsDescendantOf(workspace) then
			table.insert(spawns, spawnPart)
		end
	end
	if #spawns == 0 then
		warn(("[Rodadas] nenhuma peça com a tag %s; os jogadores ficam onde estão"):format(Config.ARENA_SPAWN_TAG))
	end
	local participants = {}
	for i, player in players do
		local character = player.Character
		local humanoid = character and character:FindFirstChildOfClass("Humanoid")
		if humanoid and humanoid.Health > 0 then
			if #spawns > 0 then
				local spawnPart = spawns[(i - 1) % #spawns + 1] :: BasePart
				character:PivotTo(spawnPart.CFrame + Vector3.new(0, spawnPart.Size.Y / 2 + 3, 0))
			end
			table.insert(participants, player)
		end
	end
	return participants
end

local function runRound()
	roundNumber += 1
	state:SetAttribute("Rodada", roundNumber)

	local alive: { [Player]: boolean } = {}
	local connections: { RBXScriptConnection } = {}
	local aliveCount = 0

	local function eliminate(player: Player)
		if alive[player] then
			alive[player] = nil
			aliveCount -= 1
			state:SetAttribute("Vivos", aliveCount)
		end
	end

	for _, player in teleportToArena(Players:GetPlayers()) do
		alive[player] = true
		aliveCount += 1
		local humanoid = (player.Character :: Model):FindFirstChildOfClass("Humanoid") :: Humanoid
		table.insert(
			connections,
			humanoid.Died:Connect(function()
				eliminate(player)
			end)
		)
		-- Personagem trocado sem morrer (LoadCharacter de outro sistema, queda no vazio) também elimina.
		table.insert(
			connections,
			player.CharacterRemoving:Connect(function()
				eliminate(player)
			end)
		)
	end
	table.insert(connections, Players.PlayerRemoving:Connect(eliminate))
	state:SetAttribute("Vivos", aliveCount)

	local participants = {}
	for player in alive do
		table.insert(participants, player)
	end
	roundStarted:Fire(participants)

	local lastStanding = Config.LAST_STANDING and #participants >= 2
	countdown("Rodada", Config.ROUND_SECONDS, function()
		return aliveCount <= 0 or (lastStanding and aliveCount <= 1)
	end)

	for _, connection in connections do
		connection:Disconnect()
	end
	local survivors = {}
	for player in alive do
		if player.Parent then
			table.insert(survivors, player)
		end
	end
	roundEnded:Fire(survivors)

	-- Quem jogou a rodada volta para o lobby (SpawnLocation) renascendo; quem entrou no meio já está lá.
	for _, player in participants do
		if player.Parent then
			task.spawn(function()
				player:LoadCharacter()
			end)
		end
	end
end

while true do
	if #Players:GetPlayers() < Config.MIN_PLAYERS then
		setState("Aguardando", 0)
		repeat
			task.wait(1)
		until #Players:GetPlayers() >= Config.MIN_PLAYERS
	end
	countdown("Intervalo", Config.INTERMISSION_SECONDS)
	if #Players:GetPlayers() >= Config.MIN_PLAYERS then
		runRound()
	end
end
