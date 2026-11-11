--[[
	Mock do Roblox Studio para EXECUTAR o plugin (plugin/RobloxAIGameBuilder.server.luau) com o Luau oficial.
	Usado por test/pluginLuau.test.ts junto com test/luau/roblox.luau (relógio virtual e tarefas) e
	test/luau/pluginCases.luau.

	É um mock permissivo: toda instância aceita qualquer propriedade, qualquer evento (Connect/Once/Wait/Fire) e
	qualquer método, para o plugin inteiro (painel e chat inclusive) carregar. O que os casos conferem tem
	comportamento de verdade: árvore de instâncias, Vector3/CFrame, Enum, HttpService (JSON e RequestAsync roteirizado),
	ChangeHistoryService, configurações do plugin e Terrain:FillBlock (gravado).
	`Mock` vem de roblox.luau, definido antes deste trecho.
]]

local Studio = {}

-- ------------------------------------------------------------------ JSON
local function jsonEncode(value: any): string
	local kind = type(value)
	if value == nil then
		return "null"
	elseif kind == "boolean" then
		return tostring(value)
	elseif kind == "number" then
		if value ~= value or value == math.huge or value == -math.huge then
			error("JSON: número não finito", 0)
		end
		return if value % 1 == 0 and math.abs(value) < 1e15
			then string.format("%d", value)
			else string.format("%.14g", value)
	elseif kind == "string" then
		local escaped = string.gsub(value, '[%c"\\]', function(c)
			if c == '"' then
				return '\\"'
			elseif c == "\\" then
				return "\\\\"
			elseif c == "\n" then
				return "\\n"
			elseif c == "\t" then
				return "\\t"
			elseif c == "\r" then
				return "\\r"
			end
			return string.format("\\u%04x", string.byte(c))
		end)
		return '"' .. escaped .. '"'
	elseif kind == "table" then
		local parts = {}
		if #value > 0 or next(value) == nil then
			for _, item in ipairs(value) do
				table.insert(parts, jsonEncode(item))
			end
			return "[" .. table.concat(parts, ",") .. "]"
		end
		local keys = {}
		for key in value do
			if type(key) ~= "string" then
				error("JSON: chave que não é texto", 0)
			end
			table.insert(keys, key)
		end
		table.sort(keys)
		for _, key in keys do
			table.insert(parts, jsonEncode(key) .. ":" .. jsonEncode(value[key]))
		end
		return "{" .. table.concat(parts, ",") .. "}"
	end
	error("JSON: tipo não suportado (" .. kind .. ")", 0)
end

local function jsonDecode(text: string): any
	local pos = 1
	local function skip()
		pos = string.find(text, "%S", pos) or #text + 1
	end
	local parseValue
	local function parseString(): string
		local out = {}
		pos += 1
		while true do
			local c = string.sub(text, pos, pos)
			if c == "" then
				error("JSON: texto sem fim", 0)
			elseif c == '"' then
				pos += 1
				return table.concat(out)
			elseif c == "\\" then
				local e = string.sub(text, pos + 1, pos + 1)
				if e == "u" then
					table.insert(out, utf8.char(tonumber(string.sub(text, pos + 2, pos + 5), 16) :: number))
					pos += 6
				else
					table.insert(out, ({ n = "\n", t = "\t", r = "\r", b = "\b", f = "\f" })[e] or e)
					pos += 2
				end
			else
				table.insert(out, c)
				pos += 1
			end
		end
	end
	function parseValue(): any
		skip()
		local c = string.sub(text, pos, pos)
		if c == "{" then
			local object = {}
			pos += 1
			skip()
			if string.sub(text, pos, pos) == "}" then
				pos += 1
				return object
			end
			while true do
				skip()
				local key = parseString()
				skip()
				pos += 1 -- ":"
				object[key] = parseValue()
				skip()
				local sep = string.sub(text, pos, pos)
				pos += 1
				if sep == "}" then
					return object
				end
			end
		elseif c == "[" then
			local list = {}
			pos += 1
			skip()
			if string.sub(text, pos, pos) == "]" then
				pos += 1
				return list
			end
			while true do
				table.insert(list, parseValue())
				skip()
				local sep = string.sub(text, pos, pos)
				pos += 1
				if sep == "]" then
					return list
				end
			end
		elseif c == '"' then
			return parseString()
		elseif string.sub(text, pos, pos + 3) == "true" then
			pos += 4
			return true
		elseif string.sub(text, pos, pos + 4) == "false" then
			pos += 5
			return false
		elseif string.sub(text, pos, pos + 3) == "null" then
			pos += 4
			return nil
		end
		local number = string.match(text, "^-?%d+%.?%d*[eE]?[+-]?%d*", pos)
		if not number or number == "" then
			error("JSON inválido na posição " .. pos, 0)
		end
		pos += #number
		return tonumber(number)
	end
	return parseValue()
end
Studio.jsonEncode = jsonEncode
Studio.jsonDecode = jsonDecode

-- ------------------------------------------------------------------ valores (Vector3, CFrame, UDim2...)
local function numeric(typeName: string, fields: { string })
	local meta = {}
	local function make(...)
		local value = setmetatable({ __type = typeName }, meta)
		for i, field in fields do
			value[field] = select(i, ...) or 0
		end
		return value
	end
	local function zip(a, b, fn)
		local out = {}
		for i, field in fields do
			local x = if type(a) == "number" then a else a[field]
			local y = if type(b) == "number" then b else b[field]
			out[i] = fn(x, y)
		end
		return make(table.unpack(out))
	end
	meta.__index = function(self, key)
		if key == "Magnitude" then
			local sum = 0
			for _, field in fields do
				sum += self[field] ^ 2
			end
			return math.sqrt(sum)
		elseif key == "Unit" then
			local m = self.Magnitude
			return zip(self, if m == 0 then 1 else m, function(x, y)
				return x / y
			end)
		end
		return nil
	end
	meta.__add = function(a, b)
		return zip(a, b, function(x, y)
			return x + y
		end)
	end
	meta.__sub = function(a, b)
		return zip(a, b, function(x, y)
			return x - y
		end)
	end
	meta.__mul = function(a, b)
		return zip(a, b, function(x, y)
			return x * y
		end)
	end
	meta.__div = function(a, b)
		return zip(a, b, function(x, y)
			return x / y
		end)
	end
	meta.__unm = function(a)
		return zip(a, -1, function(x, y)
			return x * y
		end)
	end
	meta.__eq = function(a, b)
		for _, field in fields do
			if a[field] ~= b[field] then
				return false
			end
		end
		return true
	end
	meta.__tostring = function(self)
		local parts = {}
		for i, field in fields do
			parts[i] = tostring(self[field])
		end
		return table.concat(parts, ", ")
	end
	return make
end

local newVector3 = numeric("Vector3", { "X", "Y", "Z" })
local newVector2 = numeric("Vector2", { "X", "Y" })
local Vector3 = { new = newVector3, zero = newVector3(0, 0, 0), one = newVector3(1, 1, 1) }
local Vector2 = { new = newVector2, zero = newVector2(0, 0), one = newVector2(1, 1) }

-- CFrame só com posição (as rotações não importam para o que os casos conferem).
local CFrame = {}
local cframeMeta = {}
local function newCFrame(x: any, y: number?, z: number?)
	local position = if type(x) == "table" then x else newVector3(x or 0, y or 0, z or 0)
	return setmetatable(
		{ __type = "CFrame", Position = position, X = position.X, Y = position.Y, Z = position.Z },
		cframeMeta
	)
end
cframeMeta.__index = function(self, key)
	if key == "Rotation" then
		return newCFrame(0, 0, 0)
	elseif key == "LookVector" then
		return newVector3(0, 0, -1)
	end
	return nil
end
cframeMeta.__mul = function(a, b)
	if b.__type == "Vector3" then
		return a.Position + b
	end
	return newCFrame(a.Position + b.Position)
end
cframeMeta.__add = function(a, b)
	return newCFrame(a.Position + b)
end
CFrame.new = newCFrame
CFrame.lookAt = function(at)
	return newCFrame(at)
end
CFrame.fromOrientation = function()
	return newCFrame(0, 0, 0)
end
CFrame.Angles = CFrame.fromOrientation
CFrame.identity = newCFrame(0, 0, 0)

-- Valor qualquer (UDim2, Color3, Font...): guarda os argumentos e aceita qualquer leitura.
local looseMeta = {}
looseMeta.__index = function()
	return 0
end
for _, op in { "__add", "__sub", "__mul", "__div" } do
	looseMeta[op] = function(a)
		return a
	end
end
local function loose(typeName: string)
	return setmetatable({}, {
		__index = function()
			return function(...)
				return setmetatable({ __type = typeName, args = { ... } }, looseMeta)
			end
		end,
	})
end

-- Enum.Categoria.Item: sempre o mesmo objeto para o mesmo nome (serve de chave de tabela e compara por identidade).
local Enum = setmetatable({}, {
	__index = function(self, category)
		local items = setmetatable({ __type = "Enum" }, {
			__index = function(list, name)
				if name == "GetEnumItems" then
					return function()
						return {}
					end
				end
				local item = { __type = "EnumItem", Name = name, Value = 0, EnumType = list }
				rawset(list, name, item)
				return item
			end,
		})
		rawset(self, category, items)
		return items
	end,
})

-- ------------------------------------------------------------------ objeto permissivo e instâncias
local Signal = Mock.Signal

-- Qualquer campo existe e qualquer chamada funciona (resultado de métodos que o mock não conhece).
local anything
local anythingMeta = {}
anythingMeta.__index = function()
	return anything
end
anythingMeta.__call = function()
	return anything
end
anythingMeta.__newindex = function() end
anythingMeta.__len = function()
	return 0
end
anythingMeta.__tostring = function()
	return ""
end
for _, op in { "__add", "__sub", "__mul", "__div", "__mod", "__unm", "__concat" } do
	anythingMeta[op] = function()
		return 0
	end
end
anything = setmetatable({ __type = "Anything" }, anythingMeta)
Studio.anything = anything

local DEFAULTS: { [string]: any } = {
	AbsoluteSize = newVector2(800, 600),
	AbsolutePosition = newVector2(0, 0),
	AbsoluteContentSize = newVector2(0, 0),
	AbsoluteCanvasSize = newVector2(0, 0),
	AbsoluteWindowSize = newVector2(800, 600),
	TextSize = 14,
	LayoutOrder = 0,
	TextBounds = newVector2(100, 18),
	ViewportSize = newVector2(1280, 720),
	CanvasPosition = newVector2(0, 0),
	Text = "",
	Title = "",
	Enabled = false,
	Visible = true,
	Archivable = true,
	TextFits = true,
	Size = newVector3(4, 1, 2),
	Position = newVector3(0, 0, 0),
	CFrame = newCFrame(0, 0, 0),
	PlaceId = 0,
	GameId = 0,
	HttpEnabled = false,
}

local instanceMeta = {}
local methods = {}

local function newInstance(className: string, name: string?)
	return setmetatable({
		__type = "Instance",
		ClassName = className,
		Name = name or className,
		__children = {},
		__events = {},
		__attributes = {},
		__calls = {},
	}, instanceMeta)
end
Studio.newInstance = newInstance

instanceMeta.__index = function(self, key)
	if key == "Parent" then
		return rawget(self, "__parent")
	end
	local method = methods[key]
	if method then
		return method
	end
	for _, child in rawget(self, "__children") do
		if child.Name == key then
			return child
		end
	end
	local default = DEFAULTS[key]
	if default ~= nil then
		return default
	end
	-- Evento (ou método desconhecido): um sinal que também pode ser chamado como método.
	local events = rawget(self, "__events")
	local event = events[key]
	if not event then
		event = setmetatable({ handlers = {} }, {
			__index = Signal,
			__call = function(_, _, ...)
				table.insert(rawget(self, "__calls"), { name = key, args = { ... } })
				return anything
			end,
		})
		events[key] = event
	end
	return event
end
instanceMeta.__newindex = function(self, key, value)
	if key == "Parent" then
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
		return
	end
	rawset(self, key, value)
end
instanceMeta.__tostring = function(self)
	return self.Name
end

function methods:GetChildren()
	return table.clone(rawget(self, "__children"))
end
function methods:GetDescendants()
	local out = {}
	local function walk(inst)
		for _, child in rawget(inst, "__children") do
			table.insert(out, child)
			walk(child)
		end
	end
	walk(self)
	return out
end
function methods:FindFirstChild(name: string)
	for _, child in rawget(self, "__children") do
		if child.Name == name then
			return child
		end
	end
	return nil
end
methods.WaitForChild = methods.FindFirstChild
function methods:FindFirstChildOfClass(className: string)
	for _, child in rawget(self, "__children") do
		if child.ClassName == className then
			return child
		end
	end
	return nil
end
methods.FindFirstChildWhichIsA = methods.FindFirstChildOfClass
function methods:IsA(className: string)
	return self.ClassName == className or className == "Instance"
end
function methods:IsDescendantOf(ancestor)
	local current = rawget(self, "__parent")
	while current do
		if current == ancestor then
			return true
		end
		current = rawget(current, "__parent")
	end
	return false
end
function methods:GetFullName()
	local parts = {}
	local current = self
	while current and current.ClassName ~= "DataModel" do
		table.insert(parts, 1, current.Name)
		current = rawget(current, "__parent")
	end
	return table.concat(parts, ".")
end
function methods:Destroy()
	self.Parent = nil
end
methods.ClearAllChildren = function(self)
	for _, child in table.clone(rawget(self, "__children")) do
		child.Parent = nil
	end
end
function methods:Clone()
	local copy = newInstance(self.ClassName, self.Name)
	for _, child in rawget(self, "__children") do
		child:Clone().Parent = copy
	end
	return copy
end
function methods:GetAttribute(name: string)
	return rawget(self, "__attributes")[name]
end
function methods:SetAttribute(name: string, value: any)
	rawget(self, "__attributes")[name] = value
end
function methods:GetAttributes()
	return table.clone(rawget(self, "__attributes"))
end
function methods:GetPropertyChangedSignal(name: string)
	return self["Changed_" .. name]
end

-- ------------------------------------------------------------------ o Studio (game, serviços, plugin)
--[[
	Cria um Studio falso. `opts.settings` são as configurações salvas do plugin; `opts.request(req)` responde às
	requisições HTTP do plugin (sem ele, toda requisição falha como "ConnectFail").
	Devolve { env, game, settings, terrainFills, recordings, buttons, widgets, output }.
]]
function Studio.new(opts: { settings: { [string]: any }?, request: ((any) -> any)?, placeName: string? }?)
	local options = opts or {}
	local studio = {
		settings = options.settings or {},
		request = options.request,
		terrainFills = {} :: { { cframe: any, size: any, material: any } },
		recordings = {} :: { string },
		buttons = {} :: { [string]: any },
		widgets = {} :: { [string]: any },
		output = {} :: { string },
		running = false,
	}
	local game = newInstance("DataModel", options.placeName or "Lugar de teste")
	studio.game = game
	local services = {}
	local function service(name: string)
		local found = services[name]
		if not found then
			found = newInstance(name, name)
			found.Parent = game
			services[name] = found
		end
		return found
	end
	rawset(game, "GetService", function(_, name: string)
		return service(name)
	end)
	rawset(game, "FindService", function(_, name: string)
		return services[name]
	end)

	local workspace = service("Workspace")
	local terrain = newInstance("Terrain", "Terrain")
	terrain.Parent = workspace
	rawset(terrain, "FillBlock", function(_, cframe, size, material)
		table.insert(studio.terrainFills, { cframe = cframe, size = size, material = material })
	end)
	local camera = newInstance("Camera", "Camera")
	camera.Parent = workspace
	rawset(workspace, "CurrentCamera", camera)
	for _, name in
		{ "ReplicatedStorage", "ServerScriptService", "ServerStorage", "Lighting", "StarterGui", "StarterPack" }
	do
		service(name)
	end
	local starterPlayer = service("StarterPlayer")
	newInstance("StarterPlayerScripts", "StarterPlayerScripts").Parent = starterPlayer

	local http = service("HttpService")
	rawset(http, "JSONEncode", function(_, value)
		return jsonEncode(value)
	end)
	rawset(http, "JSONDecode", function(_, text)
		return jsonDecode(text)
	end)
	local guids = 0
	rawset(http, "GenerateGUID", function()
		guids += 1
		return ("guid-%04d"):format(guids)
	end)
	rawset(http, "UrlEncode", function(_, text)
		return (string.gsub(text, "[^%w%-_%.~]", function(c)
			return string.format("%%%02X", string.byte(c))
		end))
	end)
	rawset(http, "RequestAsync", function(_, request)
		if not studio.request then
			error("HttpError: ConnectFail", 0)
		end
		return studio.request(request)
	end)

	local history = service("ChangeHistoryService")
	rawset(history, "TryBeginRecording", function(_, name: string)
		table.insert(studio.recordings, name)
		return { name = name }
	end)
	rawset(history, "FinishRecording", function() end)

	local run = service("RunService")
	rawset(run, "IsRunning", function()
		return studio.running
	end)
	rawset(run, "IsEdit", function()
		return not studio.running
	end)
	rawset(run, "IsStudio", function()
		return true
	end)
	rawset(run, "Run", function()
		studio.running = true
	end)
	rawset(run, "Stop", function()
		studio.running = false
	end)

	local selection = service("Selection")
	rawset(selection, "Get", function()
		return {}
	end)
	rawset(service("CollectionService"), "GetTags", function()
		return {}
	end)

	local plugin = newInstance("Plugin", "Plugin")
	rawset(plugin, "GetSetting", function(_, key: string)
		return studio.settings[key]
	end)
	rawset(plugin, "SetSetting", function(_, key: string, value: any)
		studio.settings[key] = value
	end)
	rawset(plugin, "CreateToolbar", function(_, toolbarName: string)
		local toolbar = newInstance("PluginToolbar", toolbarName)
		rawset(toolbar, "CreateButton", function(_, buttonName: string)
			local button = newInstance("PluginToolbarButton", buttonName)
			studio.buttons[buttonName] = button
			return button
		end)
		return toolbar
	end)
	rawset(plugin, "CreateDockWidgetPluginGui", function(_, id: string)
		local widget = newInstance("DockWidgetPluginGui", id)
		studio.widgets[id] = widget
		return widget
	end)
	studio.plugin = plugin

	local function instanceNew(className: string, parent: any?)
		local inst = newInstance(className)
		if parent then
			inst.Parent = parent
		end
		return inst
	end

	studio.env = {
		game = game,
		workspace = workspace,
		plugin = plugin,
		script = newInstance("Script", "RobloxAIGameBuilder"),
		task = Mock.task,
		os = Mock.os,
		time = function()
			return Mock.now()
		end,
		tick = function()
			return Mock.now()
		end,
		version = function()
			return "0.0.0.0 (mock)"
		end,
		typeof = function(value: any): string
			local kind = type(value)
			if kind == "table" then
				return rawget(value, "__type") or "table"
			end
			return kind
		end,
		print = function(...)
			local parts = {}
			for i = 1, select("#", ...) do
				parts[i] = tostring((select(i, ...)))
			end
			table.insert(studio.output, table.concat(parts, " "))
		end,
		warn = function(...)
			local parts = {}
			for i = 1, select("#", ...) do
				parts[i] = tostring((select(i, ...)))
			end
			table.insert(studio.output, "warn: " .. table.concat(parts, " "))
		end,
		settings = function()
			return anything
		end,
		Instance = { new = instanceNew },
		Enum = Enum,
		Vector3 = Vector3,
		Vector2 = Vector2,
		CFrame = CFrame,
		UDim = loose("UDim"),
		UDim2 = loose("UDim2"),
		Color3 = loose("Color3"),
		BrickColor = loose("BrickColor"),
		Font = loose("Font"),
		Rect = loose("Rect"),
		Region3 = loose("Region3"),
		Region3int16 = loose("Region3int16"),
		Vector3int16 = loose("Vector3int16"),
		NumberRange = loose("NumberRange"),
		NumberSequence = loose("NumberSequence"),
		NumberSequenceKeypoint = loose("NumberSequenceKeypoint"),
		ColorSequence = loose("ColorSequence"),
		ColorSequenceKeypoint = loose("ColorSequenceKeypoint"),
		RaycastParams = loose("RaycastParams"),
		TweenInfo = loose("TweenInfo"),
		DockWidgetPluginGuiInfo = loose("DockWidgetPluginGuiInfo"),
		DateTime = {
			now = function()
				return { UnixTimestampMillis = math.floor(Mock.now() * 1000), UnixTimestamp = math.floor(Mock.now()) }
			end,
		},
	}
	return studio
end

--[[
	Carrega o plugin neste Studio. `source` é o código do plugin; `export` é acrescentado no fim do arquivo para
	devolver os locais que o caso quer conferir (o código acrescentado enxerga os locais do topo do plugin).
]]
function Studio.load(studio, source: string, export: string?)
	local fn, err = loadstring(source .. "\n" .. (export or "return { handlers = handlers }"), "=plugin")
	if not fn then
		error("o plugin não compila: " .. tostring(err), 0)
	end
	setfenv(fn, setmetatable(studio.env, { __index = getfenv(0) }))
	return fn()
end
