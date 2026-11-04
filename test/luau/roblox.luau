--[[
	Mock mínimo do Roblox para EXECUTAR o código dos kits com o Luau oficial (fora do Studio).
	Usado por test/luau.test.ts: o teste junta este arquivo, as fontes dos kits (KIT_TARGETS, gerado pelo Node) e
	test/luau/cases.luau num script só e roda com o binário `luau`.

	O que existe: game:GetService, Instance.new (Folder, ModuleScript, Script, LocalScript, BindableEvent, RemoteEvent,
	RemoteFunction), árvore de instâncias com acesso por nome (ServerScriptService.Dados.PlayerData),
	FindFirstChild/WaitForChild, atributos, Players com jogadores falsos, DataStoreService em memória com latência e
	falhas sob demanda, HttpService:GenerateGUID, game:BindToClose, task.wait/spawn/delay/defer num relógio virtual e
	os.clock/os.time ligados a ele. Vários "servidores" (cada um com seu game) podem compartilhar o mesmo DataStore.
	Não existe física, interface, Vector3 nem replicação: só a lógica de servidor dos módulos.
]]

local Mock = {}

-- ------------------------------------------------------------------ relógio e tarefas
local now = 0
local queue: { { at: number, seq: number, co: thread, args: { any } } } = {}
local seq = 0
Mock.errors = {} :: { string }

local function report(err: any)
	table.insert(Mock.errors, tostring(err))
end

local function resume(co: thread, ...)
	local ok, err = coroutine.resume(co, ...)
	if not ok then
		report(debug.traceback(co, tostring(err)))
	end
end

local function schedule(at: number, co: thread, ...)
	seq += 1
	table.insert(queue, { at = at, seq = seq, co = co, args = table.pack(...) })
end

local task = {}
function task.spawn(fn: any, ...)
	local co = if type(fn) == "thread" then fn else coroutine.create(fn)
	resume(co, ...)
	return co
end
function task.defer(fn: any, ...)
	local co = if type(fn) == "thread" then fn else coroutine.create(fn)
	schedule(now, co, ...)
	return co
end
function task.delay(seconds: number?, fn: any, ...)
	local co = if type(fn) == "thread" then fn else coroutine.create(fn)
	schedule(now + math.max(0, seconds or 0), co, ...)
	return co
end
function task.wait(seconds: number?): number
	local co = coroutine.running()
	local start = now
	schedule(now + math.max(1 / 60, seconds or 0), co)
	coroutine.yield()
	return now - start
end
Mock.task = task

-- Avança o relógio virtual executando o que estiver agendado, até `seconds` ou até `untilFn()` ficar verdadeiro.
function Mock.run(seconds: number, untilFn: (() -> boolean)?)
	local limit = now + seconds
	while true do
		if untilFn and untilFn() then
			return true
		end
		table.sort(queue, function(a, b)
			if a.at ~= b.at then
				return a.at < b.at
			end
			return a.seq < b.seq
		end)
		local nextItem = queue[1]
		if not nextItem or nextItem.at > limit then
			now = limit
			return untilFn ~= nil and untilFn()
		end
		table.remove(queue, 1)
		now = math.max(now, nextItem.at)
		if coroutine.status(nextItem.co) == "suspended" then
			resume(nextItem.co, table.unpack(nextItem.args, 1, nextItem.args.n))
		end
	end
end

function Mock.now(): number
	return now
end

local EPOCH = 1700000000
Mock.os = setmetatable({
	clock = function()
		return now
	end,
	time = function()
		return EPOCH + math.floor(now)
	end,
}, { __index = os })

-- ------------------------------------------------------------------ sinais
local Signal = {}
Signal.__index = Signal

function Signal.new()
	return setmetatable({ handlers = {} }, Signal)
end
function Signal:Connect(fn)
	local entry = { fn = fn, connected = true }
	table.insert(self.handlers, entry)
	return {
		Disconnect = function()
			entry.connected = false
		end,
		Connected = true,
	}
end
function Signal:Once(fn)
	local connection
	connection = self:Connect(function(...)
		connection.Disconnect()
		fn(...)
	end)
	return connection
end
function Signal:Fire(...)
	for _, entry in table.clone(self.handlers) do
		if entry.connected then
			task.spawn(entry.fn, ...)
		end
	end
end
function Signal:Wait()
	local co = coroutine.running()
	self:Once(function(...)
		task.spawn(co, ...)
	end)
	return coroutine.yield()
end
Mock.Signal = Signal

-- ------------------------------------------------------------------ instâncias
local Instance = {}
local methods = {}

local function newInstance(className: string, name: string?)
	local inst = {
		__class = className,
		__name = name or className,
		__children = {},
		__attributes = {},
		__parent = nil,
	}
	if className == "BindableEvent" then
		inst.Event = Signal.new()
	elseif className == "RemoteEvent" then
		inst.OnServerEvent = Signal.new()
		inst.OnClientEvent = Signal.new()
		inst.fired = {}
	end
	return setmetatable(inst, Instance)
end

Instance.__index = function(self, key)
	if key == "Name" then
		return rawget(self, "__name")
	elseif key == "ClassName" then
		return rawget(self, "__class")
	elseif key == "Parent" then
		return rawget(self, "__parent")
	end
	local method = methods[key]
	if method then
		return method
	end
	for _, child in rawget(self, "__children") do
		if rawget(child, "__name") == key then
			return child
		end
	end
	return nil
end

Instance.__newindex = function(self, key, value)
	if key == "Name" then
		rawset(self, "__name", value)
	elseif key == "Parent" then
		local old = rawget(self, "__parent")
		if old then
			local list = rawget(old, "__children")
			local index = table.find(list, self)
			if index then
				table.remove(list, index)
			end
		end
		rawset(self, "__parent", value)
		if value then
			table.insert(rawget(value, "__children"), self)
		end
	else
		rawset(self, key, value)
	end
end

Instance.__tostring = function(self)
	return rawget(self, "__name")
end

function methods:FindFirstChild(name: string)
	for _, child in rawget(self, "__children") do
		if rawget(child, "__name") == name then
			return child
		end
	end
	return nil
end
function methods:WaitForChild(name: string, timeout: number?)
	local deadline = now + (timeout or 5)
	while true do
		local child = methods.FindFirstChild(self, name)
		if child or now >= deadline then
			return child
		end
		task.wait(0.1)
	end
end
function methods:GetChildren()
	return table.clone(rawget(self, "__children"))
end
function methods:IsA(className: string)
	return rawget(self, "__class") == className
		or (className == "Instance")
		or (className == "LuaSourceContainer" and string.find(rawget(self, "__class"), "Script") ~= nil)
end
function methods:SetAttribute(name: string, value: any)
	rawget(self, "__attributes")[name] = value
end
function methods:GetAttribute(name: string)
	return rawget(self, "__attributes")[name]
end
function methods:GetAttributes()
	return table.clone(rawget(self, "__attributes"))
end
function methods:Fire(...)
	rawget(self, "Event"):Fire(...)
end
function methods:FireClient(player, ...)
	table.insert(rawget(self, "fired"), { player = player, args = table.pack(...) })
end
function methods:FireAllClients(...)
	table.insert(rawget(self, "fired"), { args = table.pack(...) })
end
function methods:Destroy()
	self.Parent = nil
end
function methods:GetFullName()
	local parts = {}
	local current = self
	while current and rawget(current, "__class") ~= "DataModel" do
		table.insert(parts, 1, rawget(current, "__name"))
		current = rawget(current, "__parent")
	end
	return table.concat(parts, ".")
end

Mock.newInstance = newInstance

-- ------------------------------------------------------------------ DataStore (compartilhado entre servidores)
local function deepCopy(value: any): any
	if type(value) ~= "table" then
		return value
	end
	local out = {}
	for k, v in value do
		out[k] = deepCopy(v)
	end
	return out
end
Mock.deepCopy = deepCopy

function Mock.newDataStoreService()
	local service = { stores = {}, latency = 0, failNext = 0, calls = 0 }
	function service:GetDataStore(name: string)
		local store = self.stores[name]
		if store then
			return store
		end
		store = { data = {} }
		local owner = self
		local function step()
			owner.calls += 1
			if owner.latency > 0 then
				task.wait(owner.latency)
			end
			if owner.failNext > 0 then
				owner.failNext -= 1
				error("DataStore indisponível (falha simulada)", 0)
			end
		end
		function store:GetAsync(key: string)
			step()
			return deepCopy(self.data[key])
		end
		function store:SetAsync(key: string, value: any)
			step()
			self.data[key] = deepCopy(value)
		end
		function store:UpdateAsync(key: string, transform: (any) -> any)
			step()
			local result = transform(deepCopy(self.data[key]))
			if result ~= nil then
				self.data[key] = deepCopy(result)
			end
			return deepCopy(result)
		end
		self.stores[name] = store
		return store
	end
	return service
end

-- ------------------------------------------------------------------ um servidor (game) com os kits instalados
local guidCount = 0

function Mock.newServer(dataStoreService, kitTargets: { { parent: string, nodes: { any } } }, jobId: string?)
	local server = { closers = {}, modules = {} }
	local gameInst = newInstance("DataModel", "Jogo")
	local services = {}
	local function service(name: string)
		local inst = services[name]
		if not inst then
			inst = newInstance(name, name)
			inst.Parent = gameInst
			services[name] = inst
		end
		return inst
	end

	local players = service("Players")
	players.PlayerAdded = Signal.new()
	players.PlayerRemoving = Signal.new()
	players.list = {}
	function players:GetPlayers()
		return table.clone(players.list)
	end
	function players:GetPlayerFromCharacter()
		return nil
	end

	local http = service("HttpService")
	function http:GenerateGUID()
		guidCount += 1
		return ("guid-%d"):format(guidCount)
	end

	-- Métodos do DataModel: GetService, BindToClose e JobId.
	rawset(gameInst, "JobId", jobId or "")
	rawset(gameInst, "GetService", function(_, name: string)
		if name == "DataStoreService" then
			return dataStoreService
		end
		return service(name)
	end)
	rawset(gameInst, "BindToClose", function(_, fn)
		table.insert(server.closers, fn)
	end)
	server.game = gameInst
	server.players = players
	server.service = service

	-- Ambiente de cada script: os globais do Roblox apontam para este servidor.
	local cache = {}
	local function envFor(script)
		local env = {
			game = gameInst,
			workspace = service("Workspace"),
			script = script,
			task = task,
			os = Mock.os,
			warn = function(...)
				local parts = {}
				for i = 1, select("#", ...) do
					parts[i] = tostring((select(i, ...)))
				end
				table.insert(server.warnings, table.concat(parts, " "))
			end,
			Instance = {
				new = function(className: string)
					return newInstance(className)
				end,
			},
		}
		env.require = function(target)
			if type(target) ~= "table" or rawget(target, "__class") ~= "ModuleScript" then
				error("require: só ModuleScript neste mock", 2)
			end
			if cache[target] == nil then
				local fn, err = loadstring(rawget(target, "Source"), "=" .. target:GetFullName())
				if not fn then
					error(err, 2)
				end
				setfenv(fn, setmetatable(envFor(target), { __index = getfenv(0) }))
				cache[target] = fn()
			end
			return cache[target]
		end
		return env
	end
	server.warnings = {} :: { string }

	local function build(parent, node)
		local inst = newInstance(node.className, node.name)
		if node.source then
			rawset(inst, "Source", node.source)
		end
		for _, child in node.children or {} do
			build(inst, child)
		end
		inst.Parent = parent
		return inst
	end
	-- Caminho "Servico/Pasta/..." -> instância. Contêineres que o Studio cria sozinho (StarterPlayerScripts...) viram
	-- pastas quando faltam.
	local function resolve(path: string)
		local current = nil
		for segment in string.gmatch(path, "[^/]+") do
			if current == nil then
				current = service(segment)
			else
				local child = current:FindFirstChild(segment)
				if not child then
					child = newInstance("Folder", segment)
					child.Parent = current
				end
				current = child
			end
		end
		return current
	end
	for _, target in kitTargets do
		local parent = resolve(target.parent)
		for _, node in target.nodes do
			build(parent, node)
		end
	end

	-- require de um módulo instalado, pelo caminho ("ServerScriptService/Dados/PlayerData").
	function server.require(path: string)
		return envFor(nil).require(resolve(path))
	end

	-- Jogador falso.
	local function newPlayer(name: string, userId: number)
		local player = newInstance("Player", name)
		rawset(player, "UserId", userId)
		rawset(player, "DisplayName", name)
		return player
	end
	function server.addPlayer(name: string, userId: number)
		local player = newPlayer(name, userId)
		player.Parent = players
		table.insert(players.list, player)
		players.PlayerAdded:Fire(player)
		return player
	end
	function server.removePlayer(player)
		players.PlayerRemoving:Fire(player)
		local index = table.find(players.list, player)
		if index then
			table.remove(players.list, index)
		end
		-- Como no Roblox: o Parent vira nil um pouco depois de PlayerRemoving.
		task.defer(function()
			player.Parent = nil
		end)
	end

	-- Fecha o servidor como o Roblox: tira todos os jogadores e roda os BindToClose; devolve quando todos terminam.
	function server.close()
		for _, player in table.clone(players.list) do
			server.removePlayer(player)
		end
		local done = 0
		for _, fn in server.closers do
			task.spawn(function()
				fn()
				done += 1
			end)
		end
		while done < #server.closers do
			task.wait(0.05)
		end
	end

	return server
end

return Mock
