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

	Bloqueio de sessão (Config.SESSION_LOCK): os dados guardam a chave reservada "__sessao" = { id, t } do servidor que
	está usando o jogador. Ao entrar, se outro servidor tem um bloqueio recente (ex.: o jogador trocou de servidor e o
	antigo ainda está salvando), este espera até LOCK_WAIT_SECONDS e depois assume. O autosave renova o bloqueio e a
	saída do jogador o libera. Isso evita, por exemplo, a recompensa diária paga duas vezes ou um salvamento antigo por
	cima de um novo. Dados salvos antes desta versão continuam valendo (sem a chave = sem bloqueio).
]]

local DataStoreService = game:GetService("DataStoreService")
local HttpService = game:GetService("HttpService")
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

-- Bloqueio de sessão: chave reservada nos dados, identificador deste servidor e quando um bloqueio fica velho.
local LOCK_KEY = "__sessao"
local SERVER_ID = if game.JobId ~= "" then game.JobId else HttpService:GenerateGUID(false)
local LOCK_STALE_SECONDS = Config.AUTOSAVE_SECONDS * 2 + 30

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

-- Outro servidor está usando estes dados agora (bloqueio recente que não é nosso)?
local function lockedByOther(stored: any): boolean
	local lock = type(stored) == "table" and stored[LOCK_KEY] or nil
	return type(lock) == "table"
		and lock.id ~= SERVER_ID
		and type(lock.t) == "number"
		and os.time() - lock.t < LOCK_STALE_SECONDS
end

-- Os dados do jogador sem a chave do bloqueio (o resto do jogo nunca a vê).
local function withoutLock(stored: any): { [string]: any }
	local data = if type(stored) == "table" then stored else {}
	data[LOCK_KEY] = nil
	return data
end

-- Lê e, com o bloqueio ligado, marca os dados como deste servidor. Devolve (ok, dados ou erro).
local function readAndLock(player: Player, dataStore: DataStore): (boolean, any)
	if not Config.SESSION_LOCK then
		return withRetries(function()
			return dataStore:GetAsync(keyFor(player))
		end)
	end
	local deadline = os.clock() + Config.LOCK_WAIT_SECONDS
	while true do
		local force = os.clock() >= deadline
		local busy = false
		local ok, result = withRetries(function()
			local loaded = nil
			dataStore:UpdateAsync(keyFor(player), function(stored)
				busy = false
				if not force and lockedByOther(stored) then
					busy = true
					return nil -- não grava: o outro servidor ainda está com o jogador
				end
				local data = if type(stored) == "table" then stored else {}
				if force and lockedByOther(stored) then
					warn(
						("[Dados] %s: o outro servidor não liberou os dados em %ds; assumindo"):format(
							player.Name,
							Config.LOCK_WAIT_SECONDS
						)
					)
				end
				data[LOCK_KEY] = { id = SERVER_ID, t = os.time() }
				loaded = deepCopy(data)
				return data
			end)
			return loaded
		end)
		if not ok then
			return false, result
		end
		if not busy then
			return true, result
		end
		if not player.Parent then
			return false, "o jogador saiu enquanto esperava os dados"
		end
		task.wait(2)
	end
end

-- Solta o bloqueio de sessão sem mexer nos dados (só se ainda for deste servidor).
local function releaseLock(player: Player, dataStore: DataStore)
	inFlight += 1
	withRetries(function()
		dataStore:UpdateAsync(keyFor(player), function(stored)
			local lock = type(stored) == "table" and stored[LOCK_KEY] or nil
			if type(lock) ~= "table" or lock.id ~= SERVER_ID then
				return nil -- não é nosso (ou já foi solto): não grava
			end
			stored[LOCK_KEY] = nil
			return stored
		end)
	end)
	inFlight -= 1
end

-- O mesmo jogador (UserId) já tem outro perfil neste servidor? (saiu e voltou enquanto o primeiro carregamento rodava)
local function hasOtherProfile(player: Player): boolean
	for other in profiles do
		if other ~= player and other.UserId == player.UserId then
			return true
		end
	end
	return false
end

local function load(player: Player)
	local profile: Profile = { data = {}, loaded = false, canSave = false, dirty = false, saving = false }
	profiles[player] = profile
	local dataStore = getStore()
	local locked = false
	if dataStore then
		local ok, result = readAndLock(player, dataStore)
		if ok then
			profile.data = withoutLock(result)
			profile.canSave = true
			locked = Config.SESSION_LOCK
		else
			-- Não salva nesta sessão para não sobrescrever dados bons com dados vazios.
			warn(("[Dados] falha ao carregar dados de %s: %s"):format(player.Name, tostring(result)))
		end
	end
	if profiles[player] ~= profile then
		-- O jogador saiu enquanto carregava: o PlayerRemoving não salvou nada (o perfil ainda não estava pronto), então
		-- o bloqueio que acabamos de gravar ficaria preso e o próximo servidor esperaria LOCK_WAIT_SECONDS à toa.
		if locked and dataStore and not hasOtherProfile(player) then
			releaseLock(player, dataStore)
		end
		return
	end
	profile.loaded = true
	loadedEvent:Fire(player)
end

-- `mode`: "normal" (só se mudou), "renovar" (autosave: também renova o bloqueio) ou "liberar" (saída/fechamento).
local function save(player: Player, profile: Profile, mode: string?)
	-- Um salvamento por perfil de cada vez: o segundo espera o primeiro e salva de novo só se algo mudou nesse meio-tempo.
	while profile.saving do
		task.wait(0.1)
	end
	local touchLock = Config.SESSION_LOCK and (mode == "renovar" or mode == "liberar")
	if not profile.canSave or (not profile.dirty and not touchLock) then
		return
	end
	local dataStore = getStore()
	if not dataStore then
		return
	end
	local snapshot = deepCopy(profile.data)
	if Config.SESSION_LOCK then
		snapshot[LOCK_KEY] = if mode == "liberar" then nil else { id = SERVER_ID, t = os.time() }
	end
	profile.dirty = false
	profile.saving = true
	inFlight += 1
	local lost = false
	local ok, err = withRetries(function()
		dataStore:UpdateAsync(keyFor(player), function(stored)
			lost = false
			-- Outro servidor assumiu (o nosso ficou sem renovar por muito tempo): não grava dados velhos por cima.
			if Config.SESSION_LOCK and lockedByOther(stored) then
				lost = true
				return nil
			end
			return snapshot
		end)
	end)
	if lost then
		profile.canSave = false
		warn(
			("[Dados] outro servidor assumiu os dados de %s; este servidor não salva mais por cima"):format(
				player.Name
			)
		)
	end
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
	if key == LOCK_KEY then
		error(("[Dados] a chave %s é reservada"):format(LOCK_KEY), 2)
	end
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
				save(player, profile, "liberar")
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
					save(player, profile, "liberar")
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
					task.spawn(save, player, profile, "renovar")
				end
			end
		end
	end)
end

return PlayerData
