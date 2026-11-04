--!strict
--[[
	Kit Dados — salvamento de dados dos jogadores no DataStore.

	API (somente no servidor):
	  PlayerData.RegisterDefault(chave, valor)   valor inicial de uma chave (chamar no topo de módulos)
	  PlayerData.WaitForData(jogador, timeout?)  espera os dados carregarem; retorna true/false
	  PlayerData.IsLoaded(jogador)
	  PlayerData.Get(jogador, chave)             valor salvo ou o padrão registrado
	  PlayerData.Set(jogador, chave, valor)
	  PlayerData.Update(jogador, chave, função)  função(valorAtual) -> novoValor; retorna o novo valor
	  PlayerData.Changed:Connect(function(jogador, chave, valor) end)
	  PlayerData.Loaded:Connect(function(jogador) end)

	Valores precisam ser serializáveis: texto, número, booleano ou tabelas desses tipos.
	Limitação: não há bloqueio de sessão entre servidores; para jogos que trocam muito de servidor,
	considere uma biblioteca com session locking.
]]

local DataStoreService = game:GetService("DataStoreService")
local Players = game:GetService("Players")

local Config = require(script.Parent.Config)

type Profile = { data: { [string]: any }, loaded: boolean, canSave: boolean, dirty: boolean, saving: boolean }

local PlayerData = {}

local defaults: { [string]: any } = {}
local profiles: { [Player]: Profile } = {}

local changedEvent = Instance.new("BindableEvent")
local loadedEvent = Instance.new("BindableEvent")
PlayerData.Changed = changedEvent.Event
PlayerData.Loaded = loadedEvent.Event

-- Salvamentos em andamento (de qualquer origem: autosave, saída do jogador, fechamento). O BindToClose espera
-- todos: um salvamento começado pelo PlayerRemoving não pode ser cortado pelo fechamento do servidor.
local inFlight = 0

local store: DataStore? = nil
local storeUnavailable = false

local function getStore(): DataStore?
	if store or storeUnavailable then
		return store
	end
	local ok, result = pcall(function()
		return DataStoreService:GetDataStore(Config.DATASTORE_NAME)
	end)
	if ok then
		store = result
	else
		storeUnavailable = true
		warn(
			"[Dados] DataStore indisponível; os dados não serão salvos. No Studio, habilite "
				.. "'Enable Studio Access to API Services' nas configurações do jogo. Erro: "
				.. tostring(result)
		)
	end
	return store
end

local function withRetries<T>(operation: () -> T): (boolean, any)
	local lastError: any = nil
	for attempt = 1, Config.MAX_RETRIES do
		local ok, result = pcall(operation)
		if ok then
			return true, result
		end
		lastError = result
		if attempt < Config.MAX_RETRIES then
			task.wait(2 ^ (attempt - 1))
		end
	end
	return false, lastError
end

local function deepCopy(value: any): any
	if type(value) ~= "table" then
		return value
	end
	local copy = {}
	for k, v in value do
		copy[k] = deepCopy(v)
	end
	return copy
end

local function keyFor(player: Player): string
	return "jogador_" .. player.UserId
end

local function load(player: Player)
	local profile: Profile = { data = {}, loaded = false, canSave = false, dirty = false, saving = false }
	profiles[player] = profile
	local dataStore = getStore()
	if dataStore then
		local ok, result = withRetries(function()
			return dataStore:GetAsync(keyFor(player))
		end)
		if ok then
			profile.data = if type(result) == "table" then result else {}
			profile.canSave = true
		else
			-- Não salva nesta sessão para não sobrescrever dados bons com dados vazios.
			warn(("[Dados] falha ao carregar dados de %s: %s"):format(player.Name, tostring(result)))
		end
	end
	if profiles[player] ~= profile then
		return -- o jogador saiu enquanto carregava
	end
	profile.loaded = true
	loadedEvent:Fire(player)
end

local function save(player: Player, profile: Profile)
	-- Um salvamento por perfil de cada vez: o segundo espera o primeiro e salva de novo só se algo mudou nesse meio-tempo.
	while profile.saving do
		task.wait(0.1)
	end
	if not profile.canSave or not profile.dirty then
		return
	end
	local dataStore = getStore()
	if not dataStore then
		return
	end
	local snapshot = deepCopy(profile.data)
	profile.dirty = false
	profile.saving = true
	inFlight += 1
	local ok, err = withRetries(function()
		dataStore:UpdateAsync(keyFor(player), function()
			return snapshot
		end)
	end)
	inFlight -= 1
	profile.saving = false
	if not ok then
		profile.dirty = true
		warn(("[Dados] falha ao salvar dados de %s: %s"):format(player.Name, tostring(err)))
	end
end

function PlayerData.RegisterDefault(key: string, value: any)
	defaults[key] = value
end

function PlayerData.IsLoaded(player: Player): boolean
	local profile = profiles[player]
	return profile ~= nil and profile.loaded
end

function PlayerData.WaitForData(player: Player, timeout: number?): boolean
	local deadline = os.clock() + (timeout or 30)
	while player.Parent and not PlayerData.IsLoaded(player) and os.clock() < deadline do
		task.wait(0.1)
	end
	return PlayerData.IsLoaded(player)
end

function PlayerData.Get(player: Player, key: string): any
	local profile = profiles[player]
	local value = if profile then profile.data[key] else nil
	if value == nil then
		return deepCopy(defaults[key])
	end
	return value
end

function PlayerData.Set(player: Player, key: string, value: any)
	local profile = profiles[player]
	if not profile or not profile.loaded then
		error(("[Dados] os dados de %s ainda não carregaram (use WaitForData)"):format(player.Name), 2)
	end
	profile.data[key] = value
	profile.dirty = true
	changedEvent:Fire(player, key, value)
end

function PlayerData.Update(player: Player, key: string, transform: (any) -> any): any
	local newValue = transform(PlayerData.Get(player, key))
	PlayerData.Set(player, key, newValue)
	return newValue
end

local started = false

function PlayerData.Start()
	if started then
		return
	end
	started = true

	Players.PlayerAdded:Connect(load)
	for _, player in Players:GetPlayers() do
		task.spawn(load, player)
	end

	Players.PlayerRemoving:Connect(function(player)
		local profile = profiles[player]
		if profile then
			if profile.loaded then
				save(player, profile)
			end
			profiles[player] = nil
		end
	end)

	game:BindToClose(function()
		local pending = 0
		for player, profile in profiles do
			if profile.loaded then
				pending += 1
				task.spawn(function()
					save(player, profile)
					pending -= 1
				end)
			end
		end
		-- Espera os salvamentos deste fechamento E os que já estavam em andamento (ex.: o do PlayerRemoving de
		-- cada jogador expulso no fechamento, cujo perfil pode já ter saído da tabela).
		local deadline = os.clock() + 25
		while (pending > 0 or inFlight > 0) and os.clock() < deadline do
			task.wait(0.1)
		end
	end)

	task.spawn(function()
		while true do
			task.wait(Config.AUTOSAVE_SECONDS)
			for player, profile in profiles do
				if profile.loaded then
					task.spawn(save, player, profile)
				end
			end
		end
	end)
end

return PlayerData
