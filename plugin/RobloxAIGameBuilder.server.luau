--[[
	Roblox AI Game Builder — plugin do Roblox Studio

	Conecta o Studio ao servidor MCP local (roblox-ai-game-builder) via HTTP long-poll:
	  POST /hello              -> anuncia esta sessão do Studio (com o código de pareamento) e recebe um sessionId
	  GET  /poll?session=<id>  -> recebe o próximo comando
	  POST /result             -> devolve o resultado

	Várias janelas do Studio podem ficar conectadas ao mesmo tempo (cada uma com o seu WINDOW_ID).
	Um comando pesado roda por vez; os leves (chat, Output, status) são atendidos mesmo no meio de um playtest.

	Instalação: `npm run install-plugin`, que copia este arquivo para a pasta Plugins do Studio e grava nele o
	código de pareamento deste computador (sem o código o servidor recusa a conexão). Na aba Plugins, clique em "Conectar".
]]

local HttpService = game:GetService("HttpService")
local ChangeHistoryService = game:GetService("ChangeHistoryService")
local ScriptEditorService = game:GetService("ScriptEditorService")
local LogService = game:GetService("LogService")
local RunService = game:GetService("RunService")
local Selection = game:GetService("Selection")
local CollectionService = game:GetService("CollectionService")
local ScriptContext = game:GetService("ScriptContext")

local VERSION = "0.21.0"
local PROTOCOL_VERSION = 4
-- Código de pareamento com o servidor deste computador: o `npm run install-plugin` troca o texto vazio pelo código
-- guardado em ~/.roblox-ai-game-builder/plugin-token. Sem ele o servidor recusa o /hello (qualquer programa local
-- poderia se passar pelo Studio e escrever no chat do Claude).
local PAIRING_TOKEN = ""
-- Identifica esta janela do Studio na ponte: várias janelas (jogos) podem ficar conectadas ao mesmo tempo.
local WINDOW_ID = game:GetService("HttpService"):GenerateGUID(false)
local DEFAULT_PORT = 44877
local MAX_LOG_ENTRIES = 2000
local MAX_SCRIPT_ERRORS = 500

-- Serviços "visíveis" usados quando o caminho é a raiz (game).
local MAIN_SERVICES = {
	"Workspace",
	"Players",
	"Lighting",
	"MaterialService",
	"ReplicatedFirst",
	"ReplicatedStorage",
	"ServerScriptService",
	"ServerStorage",
	"StarterGui",
	"StarterPack",
	"StarterPlayer",
	"Teams",
	"SoundService",
	"TextChatService",
}

---------------------------------------------------------------------------
-- Estado e configurações
---------------------------------------------------------------------------

local port = tonumber(plugin:GetSetting("RAGB_Port")) or DEFAULT_PORT
local running = false
local loopToken = 0
local statusText = "Desconectado"
local lastActivity = "-"
local commandCount = 0
local chatSessionId: string? = nil -- sessão atual da ponte (usada pelo painel de chat)

-- Output e erros de script compartilham o mesmo contador de ids (sinceId vale para os dois).
local logEntries = {}
local scriptErrors = {}
local nextLogId = 1

local ui = {} -- preenchido mais abaixo
local function refreshUi() end -- substituída quando a UI é criada
local chatNote: (string, string?) -> () = function(_commandType: string, _origin: string?) end -- substituída quando o painel de chat é criado
-- O chat muda os atalhos enquanto um playtest roda (studio_play / studio_run_playtest).
local playtestActive = false
local chatRefreshChips: () -> () = function() end -- substituída quando o painel de chat é criado

local function setStatus(text: string)
	statusText = text
	refreshUi()
end

---------------------------------------------------------------------------
-- Buffer da janela Output
---------------------------------------------------------------------------

local MESSAGE_TYPES = {
	[Enum.MessageType.MessageOutput] = "output",
	[Enum.MessageType.MessageInfo] = "info",
	[Enum.MessageType.MessageWarning] = "warning",
	[Enum.MessageType.MessageError] = "error",
}

LogService.MessageOut:Connect(function(message, messageType)
	table.insert(logEntries, {
		id = nextLogId,
		time = os.time(),
		type = MESSAGE_TYPES[messageType] or "output",
		message = message,
	})
	nextLogId += 1
	if #logEntries > MAX_LOG_ENTRIES then
		table.remove(logEntries, 1)
	end
end)

local function logsSince(sinceId: number, maxEntries: number?, types: { string }?)
	local allowed = nil
	if types and #types > 0 then
		allowed = {}
		for _, t in types do
			allowed[t] = true
		end
	end
	local result = {}
	for _, entry in logEntries do
		if entry.id > sinceId and (not allowed or allowed[entry.type]) then
			table.insert(result, entry)
		end
	end
	local limit = maxEntries or 200
	if #result > limit then
		local trimmed = {}
		for i = #result - limit + 1, #result do
			table.insert(trimmed, result[i])
		end
		return trimmed, true
	end
	return result, false
end

---------------------------------------------------------------------------
-- Caminhos
---------------------------------------------------------------------------

local function pathOf(inst: Instance?): string
	if inst == nil then
		return "nil"
	end
	if inst == game then
		return "game"
	end
	local parts = {}
	local current: Instance? = inst
	while current and current ~= game do
		table.insert(parts, 1, current.Name)
		current = current.Parent
	end
	if current == nil then
		-- Fora da árvore do jogo (ex.: Parent = nil)
		return "<sem parent>/" .. table.concat(parts, "/")
	end
	return table.concat(parts, "/")
end

local function splitPath(path: string): { string }
	local segments = {}
	for segment in string.gmatch(path, "[^/]+") do
		table.insert(segments, segment)
	end
	return segments
end

local function resolveFrom(base: Instance, segments: { string }, original: string): Instance
	local current = base
	for i, segment in segments do
		if i == 1 and current == game and (segment == "game" or segment == "Game") then
			continue
		end
		if segment == "." then
			continue
		end
		if segment == ".." then
			current = current.Parent or error(("Caminho inválido '%s': acima da raiz"):format(original), 0)
			continue
		end
		local child = current:FindFirstChild(segment)
		if not child and current == game then
			local ok, service = pcall(game.GetService, game, segment)
			if ok then
				child = service
			end
		end
		if not child then
			error(
				("Instância não encontrada: '%s' (não existe '%s' em %s)"):format(original, segment, pathOf(current)),
				0
			)
		end
		current = child
	end
	return current
end

local function resolve(path: string?): Instance
	if path == nil or path == "" or path == "game" then
		return game
	end
	return resolveFrom(game, splitPath(path :: string), path :: string)
end

local function tryResolve(path: string?): Instance?
	local ok, inst = pcall(resolve, path)
	return if ok then inst else nil
end

local function topLevelRoots(root: Instance): { Instance }
	if root ~= game then
		return { root }
	end
	local roots = {}
	for _, name in MAIN_SERVICES do
		local ok, service = pcall(game.GetService, game, name)
		if ok and service then
			table.insert(roots, service)
		end
	end
	return roots
end

---------------------------------------------------------------------------
-- Erros de script estruturados (script + linha), além do texto do Output
---------------------------------------------------------------------------

local function parseLine(...: string?): number?
	for i = 1, select("#", ...) do
		local text = select(i, ...)
		if type(text) == "string" then
			local n = string.match(text, ":(%d+):")
				or string.match(text, ":(%d+)%s*$")
				or string.match(text, ":(%d+)\n")
				or string.match(text, "[Ll]ine (%d+)")
			if n then
				return tonumber(n)
			end
		end
	end
	return nil
end

ScriptContext.Error:Connect(function(message, stackTrace, script)
	table.insert(scriptErrors, {
		id = nextLogId,
		time = os.time(),
		message = message,
		path = if script then pathOf(script) else nil,
		line = parseLine(message, stackTrace),
		stack = stackTrace,
	})
	nextLogId += 1
	if #scriptErrors > MAX_SCRIPT_ERRORS then
		table.remove(scriptErrors, 1)
	end
end)

local function errorsSince(sinceId: number, maxEntries: number?)
	local result = {}
	for _, entry in scriptErrors do
		if entry.id > sinceId then
			table.insert(result, entry)
		end
	end
	local limit = maxEntries or 50
	while #result > limit do
		table.remove(result, 1)
	end
	return result
end

---------------------------------------------------------------------------
-- Conversão de valores (JSON <-> tipos do Roblox)
---------------------------------------------------------------------------

local function round(n: number, places: number?): number
	local m = 10 ^ (places or 3)
	return math.floor(n * m + 0.5) / m
end

local function serialize(value: any, depth: number?): any
	local t = typeof(value)
	local d = depth or 0
	if value == nil then
		return "nil"
	elseif t == "number" then
		if value ~= value or value == math.huge or value == -math.huge then
			return tostring(value)
		end
		return round(value, 4)
	elseif t == "string" or t == "boolean" then
		return value
	elseif t == "Vector3" then
		return { round(value.X), round(value.Y), round(value.Z) }
	elseif t == "Vector2" then
		return { round(value.X), round(value.Y) }
	elseif t == "Color3" then
		return "#" .. value:ToHex()
	elseif t == "CFrame" then
		local rx, ry, rz = value:ToOrientation()
		return {
			round(value.X),
			round(value.Y),
			round(value.Z),
			round(math.deg(rx)),
			round(math.deg(ry)),
			round(math.deg(rz)),
		}
	elseif t == "UDim2" then
		return { round(value.X.Scale), value.X.Offset, round(value.Y.Scale), value.Y.Offset }
	elseif t == "UDim" then
		return { round(value.Scale), value.Offset }
	elseif t == "EnumItem" then
		return value.Name
	elseif t == "BrickColor" then
		return value.Name
	elseif t == "Instance" then
		return pathOf(value)
	elseif t == "NumberRange" then
		return { value.Min, value.Max }
	elseif t == "NumberSequence" then
		local keys = {}
		for _, k in value.Keypoints do
			table.insert(keys, { round(k.Time), round(k.Value) })
		end
		return keys
	elseif t == "ColorSequence" then
		local keys = {}
		for _, k in value.Keypoints do
			table.insert(keys, { round(k.Time), "#" .. k.Value:ToHex() })
		end
		return keys
	elseif t == "Font" then
		return { family = value.Family, weight = value.Weight.Name, style = value.Style.Name }
	elseif t == "table" then
		if d >= 4 then
			return "<tabela>"
		end
		-- JSONEncode só aceita arrays sequenciais ou dicionários com chaves de texto;
		-- tabelas mistas ou esparsas viram dicionários com chaves convertidas para texto.
		local count = 0
		for _ in value do
			count += 1
		end
		local isArray = count == #value
		local out = {}
		local n = 0
		for k, v in value do
			n += 1
			if n > 200 then
				if not isArray then
					out["..."] = ("%d itens omitidos"):format(count - 200)
				end
				break
			end
			if isArray then
				out[k] = serialize(v, d + 1)
			else
				out[tostring(k)] = serialize(v, d + 1)
			end
		end
		return out
	else
		return tostring(value)
	end
end

local function toColor3(value: any): Color3
	if typeof(value) == "Color3" then
		return value
	elseif type(value) == "string" then
		if string.sub(value, 1, 1) == "#" then
			return Color3.fromHex(value)
		end
		return BrickColor.new(value).Color
	elseif type(value) == "table" then
		local r, g, b = value[1] or value.r or 0, value[2] or value.g or 0, value[3] or value.b or 0
		if r > 1 or g > 1 or b > 1 then
			return Color3.fromRGB(r, g, b)
		end
		return Color3.new(r, g, b)
	end
	error('cor inválida (use [r,g,b] ou "#rrggbb")', 0)
end

local function toVector3(value: any): Vector3
	if type(value) == "table" then
		return Vector3.new(value[1] or value.x or 0, value[2] or value.y or 0, value[3] or value.z or 0)
	elseif type(value) == "number" then
		return Vector3.new(value, value, value)
	end
	error("Vector3 inválido (use [x,y,z])", 0)
end

local function toCFrame(value: any): CFrame
	if type(value) ~= "table" then
		error("CFrame inválido (use [x,y,z], [x,y,z,rx,ry,rz] em graus ou 12 números)", 0)
	end
	if value.position then
		local pos = toVector3(value.position)
		if value.lookAt then
			return CFrame.lookAt(pos, toVector3(value.lookAt))
		end
		local rot = value.orientation or { 0, 0, 0 }
		return CFrame.new(pos) * CFrame.fromOrientation(math.rad(rot[1]), math.rad(rot[2]), math.rad(rot[3]))
	end
	local n = #value
	if n == 3 then
		return CFrame.new(value[1], value[2], value[3])
	elseif n == 6 then
		return CFrame.new(value[1], value[2], value[3])
			* CFrame.fromOrientation(math.rad(value[4]), math.rad(value[5]), math.rad(value[6]))
	elseif n == 12 then
		return CFrame.new(table.unpack(value))
	end
	error("CFrame inválido (use [x,y,z], [x,y,z,rx,ry,rz] em graus ou 12 números)", 0)
end

local function toEnum(current: EnumItem, value: any): EnumItem
	local enumType = current.EnumType
	for _, item in enumType:GetEnumItems() do
		if item.Name == value or item.Value == value then
			return item
		end
	end
	local names = {}
	for _, item in enumType:GetEnumItems() do
		table.insert(names, item.Name)
	end
	error(
		("valor inválido '%s' para %s (opções: %s)"):format(
			tostring(value),
			tostring(enumType),
			table.concat(names, ", ")
		),
		0
	)
end

local function toNumberSequence(value: any): NumberSequence
	if type(value) == "number" then
		return NumberSequence.new(value)
	end
	local keys = {}
	for i, k in value do
		if type(k) == "number" then
			table.insert(keys, NumberSequenceKeypoint.new((i - 1) / math.max(#value - 1, 1), k))
		else
			table.insert(keys, NumberSequenceKeypoint.new(k[1], k[2], k[3] or 0))
		end
	end
	return NumberSequence.new(keys)
end

local function toColorSequence(value: any): ColorSequence
	if type(value) == "string" or (type(value) == "table" and type(value[1]) == "number") then
		return ColorSequence.new(toColor3(value))
	end
	local keys = {}
	for i, k in value do
		if type(k) == "table" and type(k[1]) == "number" and #k == 2 then
			table.insert(keys, ColorSequenceKeypoint.new(k[1], toColor3(k[2])))
		else
			table.insert(keys, ColorSequenceKeypoint.new((i - 1) / math.max(#value - 1, 1), toColor3(k)))
		end
	end
	return ColorSequence.new(keys)
end

local function toFont(value: any): Font
	if type(value) == "string" then
		local ok, enumFont = pcall(function()
			return (Enum.Font :: any)[value]
		end)
		if ok and enumFont then
			return Font.fromEnum(enumFont)
		end
		if string.find(value, "://") then
			return Font.new(value)
		end
		return Font.fromName(value)
	elseif type(value) == "table" then
		local family = value.family or "rbxasset://fonts/families/SourceSansPro.json"
		local weight = if value.weight then (Enum.FontWeight :: any)[value.weight] else Enum.FontWeight.Regular
		local style = if value.style then (Enum.FontStyle :: any)[value.style] else Enum.FontStyle.Normal
		return Font.new(family, weight, style)
	end
	error("fonte inválida", 0)
end

-- Converte um valor JSON para o tipo da propriedade, usando o valor atual como referência.
local function convertValue(inst: Instance, prop: string, value: any): any
	local okCurrent, current = pcall(function()
		return (inst :: any)[prop]
	end)
	if not okCurrent then
		error(("propriedade '%s' não existe em %s"):format(prop, inst.ClassName), 0)
	end
	local t = typeof(current)

	if t == "Vector3" then
		return toVector3(value)
	elseif t == "Vector2" then
		return Vector2.new(value[1] or value.x or 0, value[2] or value.y or 0)
	elseif t == "Color3" then
		return toColor3(value)
	elseif t == "CFrame" then
		return toCFrame(value)
	elseif t == "UDim2" then
		if type(value) ~= "table" or #value ~= 4 then
			error("UDim2 inválido (use [escalaX, offsetX, escalaY, offsetY])", 0)
		end
		return UDim2.new(value[1], value[2], value[3], value[4])
	elseif t == "UDim" then
		return UDim.new(value[1] or 0, value[2] or 0)
	elseif t == "EnumItem" then
		return toEnum(current, value)
	elseif t == "BrickColor" then
		if type(value) == "table" or (type(value) == "string" and string.sub(value, 1, 1) == "#") then
			return BrickColor.new(toColor3(value))
		end
		return BrickColor.new(value)
	elseif t == "NumberRange" then
		if type(value) == "number" then
			return NumberRange.new(value)
		end
		return NumberRange.new(value[1], value[2] or value[1])
	elseif t == "NumberSequence" then
		return toNumberSequence(value)
	elseif t == "ColorSequence" then
		return toColorSequence(value)
	elseif t == "Font" then
		return toFont(value)
	elseif t == "Rect" then
		return Rect.new(value[1], value[2], value[3], value[4])
	elseif t == "number" then
		return tonumber(value) or error(("'%s' espera um número"):format(prop), 0)
	elseif t == "string" then
		return tostring(value)
	elseif t == "boolean" then
		return value == true or value == "true"
	elseif t == "Instance" or (t == "nil" and type(value) == "string") then
		if value == "nil" or value == "" then
			return nil
		end
		if type(value) == "string" and string.sub(value, 1, 2) == "./" then
			return resolveFrom(inst, splitPath(string.sub(value, 3)), value)
		end
		return resolve(value)
	end
	return value
end

local function toAttributeValue(value: any): any
	if type(value) == "table" then
		if #value == 3 and type(value[1]) == "number" then
			return Vector3.new(value[1], value[2], value[3])
		elseif #value == 2 and type(value[1]) == "number" then
			return Vector2.new(value[1], value[2])
		end
		error("atributos aceitam número, texto, booleano, [x,y,z] ou [x,y]", 0)
	end
	return value
end

--[[
	Aplica um mapa de propriedades. Chaves especiais:
	  "@Nome"  -> atributo
	  "$tags"  -> lista de tags do CollectionService
	  "$pivot" -> PivotTo (Model/BasePart), em formato CFrame
	Retorna (aplicadas, erros). Referências não resolvidas vão para `deferred` quando fornecido.
]]
local function applyProperties(inst: Instance, props: { [string]: any }?, deferred: { any }?)
	local applied, errors = {}, {}
	if not props then
		return applied, errors
	end
	local pivot = nil
	for key, value in props do
		local ok, err = pcall(function()
			if string.sub(key, 1, 1) == "@" then
				inst:SetAttribute(string.sub(key, 2), toAttributeValue(value))
			elseif key == "$tags" then
				for _, tag in (if type(value) == "table" then value else { value }) do
					CollectionService:AddTag(inst, tag)
				end
			elseif key == "$pivot" then
				pivot = value
			elseif key == "ClassName" then
				return
			else
				local converted = convertValue(inst, key, value);
				(inst :: any)[key] = converted
			end
		end)
		if ok then
			table.insert(applied, key)
		elseif
			deferred
			and type(value) == "string"
			and string.find(tostring(err), "Instância não encontrada", 1, true)
		then
			table.insert(deferred, { inst = inst, key = key, value = value })
		else
			errors[key] = tostring(err)
		end
	end
	if pivot ~= nil then
		local ok, err = pcall(function()
			if not inst:IsA("PVInstance") then
				error("$pivot só funciona em Model/BasePart", 0)
			end
			(inst :: PVInstance):PivotTo(toCFrame(pivot))
		end)
		if ok then
			table.insert(applied, "$pivot")
		else
			errors["$pivot"] = tostring(err)
		end
	end
	return applied, errors
end

---------------------------------------------------------------------------
-- Histórico (Ctrl+Z)
---------------------------------------------------------------------------

-- Profundidade de gravações abertas por este plugin: operações aninhadas (studio_batch) participam da
-- gravação externa em vez de abrir outra, para que um cancelamento desfaça tudo de uma vez.
local historyDepth = 0

-- Gravações da IA com nome único ("AI: build #12"): o chat sabe exatamente quais alterações cada resposta fez
-- e o botão "Desfazer esta resposta" só desfaz essas (para se o topo do Ctrl+Z for outra coisa).
local aiHistory = {
	count = 0,
	names = {} :: { [number]: string },
	-- Sessão do Claude que fez cada alteração (com várias sessões, o "Desfazer esta resposta" só conta as dela).
	origins = {} :: { [number]: string },
	undone = {} :: { [string]: boolean },
}
-- Rótulo da sessão do Claude do comando em execução (vem da ponte em command.origin).
local currentOrigin: string? = nil
local AI_HISTORY_KEEP = 400
pcall(function()
	ChangeHistoryService.OnUndo:Connect(function(waypoint: string)
		aiHistory.undone[waypoint] = true
	end)
	ChangeHistoryService.OnRedo:Connect(function(waypoint: string)
		aiHistory.undone[waypoint] = nil
	end)
end)

local function withHistory(name: string, fn: () -> any): any
	local recording = nil
	local recordingName = if currentOrigin
		then ("AI (%s): %s #%d"):format(currentOrigin, name, aiHistory.count + 1)
		else ("AI: %s #%d"):format(name, aiHistory.count + 1)
	if historyDepth == 0 then
		pcall(function()
			recording = ChangeHistoryService:TryBeginRecording(recordingName)
		end)
	end
	historyDepth += 1
	local ok, result = pcall(fn)
	historyDepth -= 1
	if recording then
		ChangeHistoryService:FinishRecording(
			recording,
			if ok then Enum.FinishRecordingOperation.Commit else Enum.FinishRecordingOperation.Cancel
		)
		if ok then
			aiHistory.count += 1
			aiHistory.names[aiHistory.count] = recordingName
			aiHistory.origins[aiHistory.count] = currentOrigin or ""
			aiHistory.names[aiHistory.count - AI_HISTORY_KEEP] = nil
			aiHistory.origins[aiHistory.count - AI_HISTORY_KEEP] = nil
		end
	end
	if not ok then
		error(result, 0)
	end
	return result
end

-- Mudanças feitas durante a simulação são descartadas quando ela para; por isso as edições são recusadas.
local function assertEditable()
	if RunService:IsRunning() then
		error(
			"a simulação está rodando: pare com studio_stop_simulation antes de editar (mudanças durante a simulação são perdidas)",
			0
		)
	end
end

---------------------------------------------------------------------------
-- Leitura de propriedades
---------------------------------------------------------------------------

local TEXT_PROPS = { "Text", "TextColor3", "TextSize", "TextScaled", "FontFace", "TextXAlignment", "TextWrapped" }
local IMAGE_PROPS = { "Image", "ImageColor3", "ImageTransparency", "ScaleType" }

local COMMON_PROPS = {
	{ "Instance", { "Name", "ClassName", "Parent" } },
	{
		"BasePart",
		{
			"Position",
			"Orientation",
			"Size",
			"Color",
			"Material",
			"Transparency",
			"Anchored",
			"CanCollide",
			"CanTouch",
			"CastShadow",
		},
	},
	{ "Part", { "Shape" } },
	{ "MeshPart", { "MeshId", "TextureID" } },
	{ "Model", { "PrimaryPart", "WorldPivot" } },
	{ "Humanoid", { "Health", "MaxHealth", "WalkSpeed", "JumpPower", "DisplayName", "RigType" } },
	{ "BaseScript", { "Enabled", "RunContext" } },
	{
		"GuiObject",
		{
			"Position",
			"Size",
			"AnchorPoint",
			"BackgroundColor3",
			"BackgroundTransparency",
			"Visible",
			"ZIndex",
			"LayoutOrder",
		},
	},
	{ "LayerCollector", { "Enabled", "ResetOnSpawn" } },
	{ "ScreenGui", { "IgnoreGuiInset", "ZIndexBehavior", "DisplayOrder" } },
	{ "TextLabel", TEXT_PROPS },
	{ "TextButton", TEXT_PROPS },
	{ "TextBox", TEXT_PROPS },
	{ "TextBox", { "PlaceholderText", "ClearTextOnFocus" } },
	{ "ImageLabel", IMAGE_PROPS },
	{ "ImageButton", IMAGE_PROPS },
	{ "Light", { "Brightness", "Color", "Enabled", "Shadows" } },
	{ "PointLight", { "Range" } },
	{ "SpotLight", { "Range", "Angle", "Face" } },
	{ "Sound", { "SoundId", "Volume", "Looped", "PlaybackSpeed" } },
	{ "Decal", { "Texture", "Face", "Transparency" } },
	{ "ValueBase", { "Value" } },
	{ "Attachment", { "Position", "Orientation" } },
	{ "SpawnLocation", { "Duration", "Neutral", "TeamColor" } },
	{ "ProximityPrompt", { "ActionText", "ObjectText", "HoldDuration", "MaxActivationDistance", "KeyboardKeyCode" } },
	{
		"ParticleEmitter",
		{
			"Enabled",
			"Rate",
			"Lifetime",
			"Speed",
			"Color",
			"Texture",
			"Size",
			"Transparency",
			"SpreadAngle",
			"Acceleration",
			"Drag",
			"LightEmission",
			"LightInfluence",
			"Rotation",
			"RotSpeed",
			"Squash",
			"ZOffset",
			"TimeScale",
			"LockedToPart",
			"EmissionDirection",
			"Shape",
			"ShapeStyle",
			"ShapeInOut",
			"Orientation",
		},
	},
	{
		"Trail",
		{
			"Enabled",
			"Color",
			"Transparency",
			"WidthScale",
			"Lifetime",
			"MinLength",
			"LightEmission",
			"FaceCamera",
			"Texture",
			"Attachment0",
			"Attachment1",
		},
	},
	{
		"Beam",
		{
			"Enabled",
			"Color",
			"Transparency",
			"Width0",
			"Width1",
			"Segments",
			"CurveSize0",
			"CurveSize1",
			"LightEmission",
			"FaceCamera",
			"TextureSpeed",
			"Attachment0",
			"Attachment1",
		},
	},
	{ "Highlight", { "Enabled", "FillColor", "OutlineColor", "FillTransparency", "OutlineTransparency", "DepthMode" } },
	{ "Fire", { "Enabled", "Color", "SecondaryColor", "Heat", "Size" } },
	{ "Smoke", { "Enabled", "Color", "Opacity", "RiseVelocity", "Size" } },
	{ "Sparkles", { "Enabled", "SparkleColor" } },
	{ "ForceField", { "Visible" } },
	{ "BloomEffect", { "Enabled", "Intensity", "Size", "Threshold" } },
	{ "ColorCorrectionEffect", { "Enabled", "Brightness", "Contrast", "Saturation", "TintColor" } },
	{ "BlurEffect", { "Enabled", "Size" } },
	{ "SunRaysEffect", { "Enabled", "Intensity", "Spread" } },
	{ "DepthOfFieldEffect", { "Enabled", "FarIntensity", "FocusDistance", "InFocusRadius", "NearIntensity" } },
	{ "Atmosphere", { "Density", "Offset", "Color", "Decay", "Glare", "Haze" } },
	{
		"Lighting",
		{ "ClockTime", "Brightness", "Ambient", "OutdoorAmbient", "FogEnd", "FogColor", "GlobalShadows", "Technology" },
	},
	{ "Workspace", { "Gravity", "FallenPartsDestroyHeight" } },
	{ "Team", { "TeamColor", "AutoAssignable" } },
	{ "Tool", { "RequiresHandle", "CanBeDropped", "ToolTip" } },
}

local function defaultPropertyNames(inst: Instance): { string }
	local names, seen = {}, {}
	for _, entry in COMMON_PROPS do
		if inst:IsA(entry[1]) then
			for _, name in entry[2] do
				if not seen[name] then
					seen[name] = true
					table.insert(names, name)
				end
			end
		end
	end
	return names
end

local function lineCount(source: string): number
	local _, n = string.gsub(source, "\n", "\n")
	return n + 1
end

local function readSource(script: LuaSourceContainer): string
	local ok, source = pcall(function()
		return ScriptEditorService:GetEditorSource(script)
	end)
	if ok and type(source) == "string" then
		return source
	end
	return (script :: any).Source
end

---------------------------------------------------------------------------
-- Comandos
---------------------------------------------------------------------------

local handlers: { [string]: (params: any) -> any } = {}

handlers.status = function()
	return {
		placeName = game.Name,
		placeId = game.PlaceId,
		gameId = game.GameId,
		isEdit = RunService:IsEdit(),
		isRunning = RunService:IsRunning(),
		studioVersion = version(),
		pluginVersion = VERSION,
		selectionCount = #Selection:Get(),
		lastLogId = nextLogId - 1,
	}
end

local function nodeOf(inst: Instance, depth: number, budget: { n: number }): any
	budget.n -= 1
	local children = inst:GetChildren()
	local node: any = { name = inst.Name, class = inst.ClassName }
	if #children > 0 then
		node.childCount = #children
	end
	if depth > 0 and #children > 0 then
		node.children = {}
		for _, child in children do
			if budget.n <= 0 then
				node.truncated = true
				break
			end
			table.insert(node.children, nodeOf(child, depth - 1, budget))
		end
	end
	return node
end

handlers.get_tree = function(p)
	local root = resolve(p.path)
	local depth = p.depth or 2
	local budget = { n = p.maxNodes or 300 }

	if p.classFilter then
		local matches = {}
		local truncated = false
		for _, top in topLevelRoots(root) do
			for _, d in top:GetDescendants() do
				if d:IsA(p.classFilter) then
					if #matches >= budget.n then
						truncated = true
						break
					end
					table.insert(matches, { path = pathOf(d), class = d.ClassName })
				end
			end
			if truncated then
				break
			end
		end
		return { root = pathOf(root), classFilter = p.classFilter, matches = matches, truncated = truncated }
	end

	if root == game then
		local services = {}
		for _, service in topLevelRoots(game) do
			if budget.n <= 0 then
				break
			end
			table.insert(services, nodeOf(service, math.max(depth - 1, 0), budget))
		end
		return { name = "game", class = "DataModel", children = services, truncated = budget.n <= 0 or nil }
	end
	local tree = nodeOf(root, depth, budget)
	tree.path = pathOf(root)
	return tree
end

handlers.find = function(p)
	local root = resolve(p.root)
	local limit = p.limit or 100
	local needle = if p.nameContains then string.lower(p.nameContains) else nil
	local matches = {}
	local truncated = false
	for _, top in topLevelRoots(root) do
		for _, d in top:GetDescendants() do
			local ok = (not p.className or d:IsA(p.className))
				and (not needle or string.find(string.lower(d.Name), needle, 1, true) ~= nil)
				and (not p.tag or CollectionService:HasTag(d, p.tag))
				and (not p.attribute or d:GetAttribute(p.attribute) ~= nil)
			if ok then
				if #matches >= limit then
					truncated = true
					break
				end
				table.insert(matches, { path = pathOf(d), class = d.ClassName })
			end
		end
		if truncated then
			break
		end
	end
	return { count = #matches, truncated = truncated, matches = matches }
end

handlers.get_properties = function(p)
	local inst = resolve(p.path)
	local names = p.properties or defaultPropertyNames(inst)
	local props, errors = {}, {}
	for _, name in names do
		local ok, value = pcall(function()
			return (inst :: any)[name]
		end)
		if ok then
			props[name] = serialize(value)
		else
			errors[name] = "não existe ou não pode ser lida"
		end
	end
	local result: any = { path = pathOf(inst), class = inst.ClassName, properties = props }
	if next(errors) then
		result.errors = errors
	end
	local attributes = inst:GetAttributes()
	if next(attributes) then
		result.attributes = serialize(attributes)
	end
	local tags = CollectionService:GetTags(inst)
	if #tags > 0 then
		result.tags = tags
	end
	if inst:IsA("LuaSourceContainer") then
		result.lines = lineCount(readSource(inst :: LuaSourceContainer))
	end
	if inst:IsA("Model") and inst ~= workspace then
		local ok, size = pcall(function()
			return (inst :: Model):GetExtentsSize()
		end)
		if ok then
			result.extentsSize = serialize(size)
		end
	end
	result.childCount = #inst:GetChildren()
	return result
end

handlers.create_instance = function(p)
	assertEditable()
	return withHistory("criar " .. tostring(p.className), function()
		local parent = resolve(p.parent)
		local inst = Instance.new(p.className)
		inst.Name = p.name or p.className
		local applied, errors = applyProperties(inst, p.properties)
		inst.Parent = parent
		local result: any = { path = pathOf(inst), class = inst.ClassName, applied = applied }
		if next(errors) then
			result.errors = errors
		end
		return result
	end)
end

handlers.set_properties = function(p)
	assertEditable()
	return withHistory("alterar propriedades", function()
		local results = {}
		for _, path in p.paths do
			local inst = resolve(path)
			local applied, errors = applyProperties(inst, p.properties)
			local r: any = { path = pathOf(inst), applied = applied }
			if next(errors) then
				r.errors = errors
			end
			table.insert(results, r)
		end
		return results
	end)
end

handlers.delete_instance = function(p)
	assertEditable()
	return withHistory("apagar", function()
		local deleted, errors = {}, {}
		for _, path in p.paths do
			local inst = tryResolve(path)
			if not inst then
				errors[path] = "não encontrada"
			elseif inst == game or inst.Parent == game then
				errors[path] = "não é possível apagar serviços"
			else
				inst:Destroy()
				table.insert(deleted, path)
			end
		end
		return { deleted = deleted, errors = if next(errors) then errors else nil }
	end)
end

handlers.move_instance = function(p)
	assertEditable()
	return withHistory("mover", function()
		local inst = resolve(p.path)
		if inst == game or inst.Parent == game then
			error("não é possível mover serviços", 0)
		end
		if p.newName then
			inst.Name = p.newName
		end
		if p.newParent then
			inst.Parent = resolve(p.newParent)
		end
		return { path = pathOf(inst) }
	end)
end

handlers.clone_instance = function(p)
	assertEditable()
	return withHistory("clonar", function()
		local source = resolve(p.path)
		local parent = if p.newParent then resolve(p.newParent) else source.Parent
		local count = p.count or 1
		local offset = if p.offset then toVector3(p.offset) else nil
		local created = {}
		for i = 1, count do
			local copy = source:Clone()
			if not copy then
				error("a instância não pode ser clonada (Archivable = false?)", 0)
			end
			local baseName = p.newName or source.Name
			copy.Name = if count > 1 then ("%s_%d"):format(baseName, i) else baseName
			if offset and copy:IsA("PVInstance") then
				(copy :: PVInstance):PivotTo((source :: PVInstance):GetPivot() + offset * i)
			end
			copy.Parent = parent
			table.insert(created, pathOf(copy))
		end
		return { created = created }
	end)
end

handlers.get_script_source = function(p)
	local inst = resolve(p.path)
	if not inst:IsA("LuaSourceContainer") then
		error(("'%s' não é um script (%s)"):format(p.path, inst.ClassName), 0)
	end
	return { path = pathOf(inst), className = inst.ClassName, source = readSource(inst :: LuaSourceContainer) }
end

-- Compila (sem executar) para achar erros de sintaxe logo ao gravar. Devolve "linha N: mensagem" ou nil.
local function syntaxError(source: string): string?
	if type(loadstring) ~= "function" then
		return nil
	end
	local fn, err = loadstring(source, "=script")
	if fn then
		return nil
	end
	local message = tostring(err)
	local line, rest = string.match(message, "^script:(%d+):%s*(.*)$")
	return if line then ("linha %s: %s"):format(line, rest) else message
end

local function writeSource(script: LuaSourceContainer, source: string)
	local ok = pcall(function()
		ScriptEditorService:UpdateSourceAsync(script, function()
			return source
		end)
	end)
	if not ok then
		(script :: any).Source = source
	end
end

handlers.set_script_source = function(p)
	assertEditable()
	return withHistory("escrever script", function()
		local inst = tryResolve(p.path)
		local created = false
		if not inst then
			local segments = splitPath(p.path)
			local name = table.remove(segments)
			if not name then
				error("caminho vazio", 0)
			end
			local parent = resolveFrom(game, segments, p.path)
			inst = Instance.new(p.scriptType or "Script")
			inst.Name = name
			inst.Parent = parent
			created = true
		end
		local script = inst :: Instance
		if not script:IsA("LuaSourceContainer") then
			error(("'%s' já existe e não é um script (%s)"):format(p.path, script.ClassName), 0)
		end
		writeSource(script :: LuaSourceContainer, p.source)
		return {
			path = pathOf(script),
			className = script.ClassName,
			created = created,
			lines = lineCount(p.source),
			syntaxError = syntaxError(p.source),
		}
	end)
end

-- Sincronização de scripts com o disco (studio_pull_scripts / studio_push_scripts / studio_sync_status).

local function hasSiblingWithSameName(inst: Instance): boolean
	local parent = inst.Parent
	if not parent then
		return false
	end
	local count = 0
	for _, child in parent:GetChildren() do
		if child.Name == inst.Name then
			count += 1
			if count > 1 then
				return true
			end
		end
	end
	return false
end

local function isAmbiguous(inst: Instance): boolean
	-- O caminho só identifica a instância se nenhum ancestral (nem ela) tiver irmão com o mesmo nome.
	local current: Instance? = inst
	while current and current ~= game and current.Parent ~= game do
		if hasSiblingWithSameName(current) then
			return true
		end
		current = current.Parent
	end
	return false
end

local function isInternal(inst: Instance): boolean
	local current: Instance? = inst
	while current and current ~= game do
		if string.sub(current.Name, 1, 7) == "__RAGB_" then
			return true
		end
		current = current.Parent
	end
	return false
end

handlers.list_scripts = function(p)
	local root = resolve(p.root)
	local maxScripts = p.maxScripts or 2000
	local scripts = {}
	local truncated = false
	for _, top in topLevelRoots(root) do
		local candidates = if top:IsA("LuaSourceContainer") then { top } else {}
		for _, d in top:GetDescendants() do
			if d:IsA("LuaSourceContainer") then
				table.insert(candidates, d)
			end
		end
		for _, script in candidates do
			if not isInternal(script) then
				if #scripts >= maxScripts then
					truncated = true
					break
				end
				local okSource, source = pcall(readSource, script)
				table.insert(scripts, {
					path = pathOf(script),
					className = script.ClassName,
					source = if okSource then source else nil,
					ambiguous = isAmbiguous(script) or nil,
				})
			end
		end
		if truncated then
			break
		end
	end
	return { count = #scripts, truncated = truncated, scripts = scripts }
end

-- Lista plana "caminho|Classe" de todas as instâncias (studio_diagnose confere referências contra isto).
handlers.place_index = function(p)
	local maxNodes = math.clamp(tonumber(p.maxNodes) or 80000, 1000, 200000)
	local entries, truncated = {}, false
	for _, top in topLevelRoots(game) do
		if top.Name ~= "Players" then
			table.insert(entries, top.Name .. "|" .. top.ClassName)
			for _, d in top:GetDescendants() do
				if not isInternal(d) and not (d.Parent and d.Parent:IsA("Terrain")) then
					if #entries >= maxNodes then
						truncated = true
						break
					end
					table.insert(entries, pathOf(d) .. "|" .. d.ClassName)
				end
			end
		end
		if truncated then
			break
		end
	end
	return { count = #entries, truncated = truncated, entries = entries }
end

handlers.get_sources = function(p)
	local results = {}
	for _, path in p.paths do
		local inst = tryResolve(path)
		if inst and inst:IsA("LuaSourceContainer") then
			local okSource, source = pcall(readSource, inst)
			table.insert(results, {
				path = path,
				exists = true,
				className = inst.ClassName,
				source = if okSource then source else nil,
			})
		else
			table.insert(results, { path = path, exists = false, notScript = inst ~= nil or nil })
		end
	end
	return results
end

local function ensureParent(segments: { string }, original: string, createFolders: boolean): (Instance, { string })
	local created = {}
	local current: Instance = game
	for i, segment in segments do
		local child = current:FindFirstChild(segment)
		if not child and current == game then
			local ok, service = pcall(game.GetService, game, segment)
			child = if ok then service else nil
		end
		if not child then
			if not createFolders or current == game then
				error(
					("Instância não encontrada: '%s' (não existe '%s' em %s)"):format(
						original,
						segment,
						pathOf(current)
					),
					0
				)
			end
			child = Instance.new("Folder")
			child.Name = segment
			child.Parent = current
			table.insert(created, pathOf(child))
		end
		current = child
		if i == #segments then
			break
		end
	end
	return current, created
end

handlers.set_sources = function(p)
	assertEditable()
	return withHistory("sincronizar scripts", function()
		local results = {}
		for _, file in p.files do
			local ok, result = pcall(function()
				local inst = tryResolve(file.path)
				local created = false
				local folders = {}
				if inst and not inst:IsA("LuaSourceContainer") then
					error(("'%s' já existe e não é um script (%s)"):format(file.path, inst.ClassName), 0)
				end
				if inst and file.className and inst.ClassName ~= file.className then
					error(
						("'%s' é %s no Studio, mas o arquivo indica %s; renomeie o arquivo ou troque no Studio"):format(
							file.path,
							inst.ClassName,
							file.className
						),
						0
					)
				end
				if not inst then
					local segments = splitPath(file.path)
					local name = table.remove(segments)
					if not name or #segments == 0 then
						error("caminho inválido: " .. tostring(file.path), 0)
					end
					local parent
					parent, folders = ensureParent(segments, file.path, p.createFolders == true)
					inst = Instance.new(file.className or "ModuleScript")
					inst.Name = name
					inst.Parent = parent
					created = true
				end
				writeSource(inst :: LuaSourceContainer, file.source)
				return {
					path = pathOf(inst),
					ok = true,
					created = created or nil,
					createdFolders = if #folders > 0 then folders else nil,
					syntaxError = syntaxError(file.source),
				}
			end)
			table.insert(results, if ok then result else { path = file.path, ok = false, error = tostring(result) })
		end
		return results
	end)
end

local function countPlain(haystack: string, needle: string): number
	local count, init = 0, 1
	while true do
		local first, last = string.find(haystack, needle, init, true)
		if not first then
			return count
		end
		count += 1
		init = (last :: number) + 1
	end
end

local function replacePlain(haystack: string, needle: string, replacement: string, all: boolean): string
	local parts, init = {}, 1
	while true do
		local first, last = string.find(haystack, needle, init, true)
		if not first then
			break
		end
		table.insert(parts, string.sub(haystack, init, first - 1))
		table.insert(parts, replacement)
		init = (last :: number) + 1
		if not all then
			break
		end
	end
	table.insert(parts, string.sub(haystack, init))
	return table.concat(parts)
end

-- Edita trechos de um script sem reenviar o arquivo inteiro (substituição exata, como um "find/replace").
handlers.edit_script = function(p)
	assertEditable()
	local inst = resolve(p.path)
	if not inst:IsA("LuaSourceContainer") then
		error(("'%s' não é um script (%s)"):format(p.path, inst.ClassName), 0)
	end
	if type(p.edits) ~= "table" or #p.edits == 0 then
		error("informe ao menos uma edição", 0)
	end
	local source = readSource(inst :: LuaSourceContainer)
	local replacements = 0
	for i, edit in p.edits do
		local old, new = edit.old, edit.new
		if type(old) ~= "string" or old == "" or type(new) ~= "string" then
			error(("edição %d: 'old' (não vazio) e 'new' precisam ser textos"):format(i), 0)
		end
		local count = countPlain(source, old)
		if count == 0 then
			error(
				("edição %d: trecho não encontrado em %s (confira espaços, tabs e quebras de linha; use studio_get_script_source)"):format(
					i,
					p.path
				),
				0
			)
		elseif count > 1 and not edit.replaceAll then
			error(
				("edição %d: o trecho aparece %d vezes; inclua mais contexto ou use replaceAll"):format(i, count),
				0
			)
		end
		source = replacePlain(source, old, new, edit.replaceAll == true)
		replacements += if edit.replaceAll then count else 1
	end
	return withHistory("editar script", function()
		writeSource(inst :: LuaSourceContainer, source)
		return {
			path = pathOf(inst),
			edits = #p.edits,
			replacements = replacements,
			lines = lineCount(source),
			syntaxError = syntaxError(source),
		}
	end)
end

-- Procura texto (ou padrão Lua) em todos os scripts.
handlers.search_scripts = function(p)
	if type(p.pattern) ~= "string" or p.pattern == "" then
		error("pattern não pode ser vazio", 0)
	end
	local root = resolve(p.root)
	local plain = p.plain ~= false
	-- Ignorar maiúsculas só vale para busca literal: baixar a caixa de um padrão Lua muda seu sentido (%S vira %s).
	local lower = plain and p.caseSensitive ~= true
	local pattern = if lower then string.lower(p.pattern) else p.pattern
	if not plain then
		local ok, err = pcall(string.find, "", pattern)
		if not ok then
			error("padrão Lua inválido: " .. tostring(err), 0)
		end
	end
	local maxResults = p.maxResults or 100
	local matches, truncated, scanned = {}, false, 0
	for _, top in topLevelRoots(root) do
		local scripts = if top:IsA("LuaSourceContainer") then { top } else {}
		for _, d in top:GetDescendants() do
			if d:IsA("LuaSourceContainer") then
				table.insert(scripts, d)
			end
		end
		for _, script in scripts do
			scanned += 1
			local okSource, source = pcall(readSource, script)
			if okSource then
				local lineNumber = 0
				for line in string.gmatch(source .. "\n", "([^\n]*)\n") do
					lineNumber += 1
					local haystack = if lower then string.lower(line) else line
					if string.find(haystack, pattern, 1, plain) then
						if #matches >= maxResults then
							truncated = true
							break
						end
						table.insert(
							matches,
							{ path = pathOf(script), line = lineNumber, text = string.sub(line, 1, 200) }
						)
					end
				end
			end
			if truncated then
				break
			end
		end
		if truncated then
			break
		end
	end
	return { count = #matches, scriptsScanned = scanned, truncated = truncated, matches = matches }
end

local function buildNode(spec: any, created: { Instance }, errors: { any }, deferred: { any }): Instance
	if type(spec) ~= "table" or type(spec.className) ~= "string" then
		error("cada nó precisa de className", 0)
	end
	local ok, inst = pcall(Instance.new, spec.className)
	if not ok then
		error(("classe inválida '%s'"):format(spec.className), 0)
	end
	inst.Name = spec.name or spec.className
	table.insert(created, inst)
	if spec.source ~= nil then
		if inst:IsA("LuaSourceContainer") then
			(inst :: any).Source = spec.source
		else
			table.insert(errors, { node = inst.Name, error = "source só se aplica a scripts" })
		end
	end
	-- Filhos primeiro, para que "$pivot" e referências relativas ("./Filho") funcionem.
	if type(spec.children) == "table" then
		for _, childSpec in spec.children do
			local child = buildNode(childSpec, created, errors, deferred)
			child.Parent = inst
		end
	end
	local _, propErrors = applyProperties(inst, spec.properties, deferred)
	for key, err in propErrors do
		table.insert(errors, { instance = inst, property = key, error = err })
	end
	return inst
end

handlers.build = function(p)
	assertEditable()
	return withHistory("construir", function()
		local parent = resolve(p.parent)
		if p.replaceExisting then
			-- Todos os homônimos: com dois "Cidade" no lugar, apagar só o primeiro deixaria o outro para trás.
			for _, spec in p.nodes do
				local name = spec.name or spec.className or ""
				local existing = parent:FindFirstChild(name)
				while existing do
					existing:Destroy()
					existing = parent:FindFirstChild(name)
				end
			end
		elseif p.uniqueNames then
			-- Caminhos são por nome: um segundo "Arvores" no mesmo pai seria inalcançável ("Workspace/Arvores" acha o
			-- primeiro). Com uniqueNames, os nós do topo que colidem viram "Arvores_2", "Arvores_3"...
			local taken = {}
			for _, child in parent:GetChildren() do
				taken[child.Name] = true
			end
			for _, spec in p.nodes do
				if type(spec) == "table" then
					local base = spec.name or spec.className
					local name = base
					local n = 1
					while taken[name] do
						n += 1
						name = ("%s_%d"):format(base, n)
					end
					spec.name = name
					taken[name] = true
				end
			end
		end
		local created, errors, deferred = {}, {}, {}
		local roots = {}
		for _, spec in p.nodes do
			table.insert(roots, buildNode(spec, created, errors, deferred))
		end
		for _, root in roots do
			root.Parent = parent
		end
		-- Referências a instâncias que só passaram a existir depois de tudo ser montado.
		for _, item in deferred do
			local ok, err = pcall(function()
				(item.inst :: any)[item.key] = convertValue(item.inst, item.key, item.value)
			end)
			if not ok then
				table.insert(errors, { instance = item.inst, property = item.key, error = tostring(err) })
			end
		end
		local paths = {}
		for i, inst in created do
			if i > 300 then
				break
			end
			table.insert(paths, pathOf(inst))
		end
		local errorList = {}
		for _, e in errors do
			table.insert(errorList, {
				path = if e.instance then pathOf(e.instance) else e.node,
				property = e.property,
				error = e.error,
			})
		end
		for _, inst in created do
			if inst:IsA("LuaSourceContainer") then
				local problem = syntaxError((inst :: any).Source)
				if problem then
					table.insert(
						errorList,
						{ path = pathOf(inst), property = "Source", error = "sintaxe: " .. problem }
					)
				end
			end
		end
		return {
			createdCount = #created,
			roots = (function()
				local r = {}
				for _, inst in roots do
					table.insert(r, pathOf(inst))
				end
				return r
			end)(),
			created = paths,
			errors = if #errorList > 0 then errorList else nil,
		}
	end)
end

-- Desfazer/refazer e snapshots (cópias exatas guardadas em ServerStorage, onde scripts não rodam).
local SNAPSHOT_FOLDER = "__RAGB_Snapshots"

local function snapshotFolder(create: boolean): Folder?
	local storage = game:GetService("ServerStorage")
	local folder = storage:FindFirstChild(SNAPSHOT_FOLDER)
	if not folder and create then
		folder = Instance.new("Folder")
		folder.Name = SNAPSHOT_FOLDER
		folder.Parent = storage
	end
	return folder :: Folder?
end

handlers.history = function(p)
	local action = p.action
	if action == "undo" or action == "redo" then
		assertEditable()
		local done = {}
		for _ = 1, math.clamp(p.steps or 1, 1, 50) do
			local can, name
			if action == "undo" then
				can, name = ChangeHistoryService:GetCanUndo()
			else
				can, name = ChangeHistoryService:GetCanRedo()
			end
			if not can then
				break
			end
			if action == "undo" then
				ChangeHistoryService:Undo()
			else
				ChangeHistoryService:Redo()
			end
			table.insert(done, if type(name) == "string" then name else "?")
		end
		return { action = action, done = done }
	elseif action == "snapshot" then
		assertEditable()
		local inst = resolve(p.path)
		if inst == game or inst.Parent == game then
			error("escolha uma pasta ou modelo, não um serviço inteiro", 0)
		end
		return withHistory("snapshot", function()
			local name = p.name or ("%s_%s"):format(inst.Name, os.date("%H%M%S"))
			local folder = snapshotFolder(true) :: Folder
			local old = folder:FindFirstChild(name)
			if old then
				old:Destroy()
			end
			local copy = inst:Clone()
			if not copy then
				error("a instância não pode ser copiada (Archivable = false?)", 0)
			end
			local holder = Instance.new("Folder")
			holder.Name = name
			holder:SetAttribute("Origem", pathOf(inst))
			holder:SetAttribute("Criado", os.time())
			copy.Parent = holder
			holder.Parent = folder
			return { name = name, path = pathOf(inst), descendants = #copy:GetDescendants() }
		end)
	elseif action == "restore" then
		assertEditable()
		local folder = snapshotFolder(false)
		local holder = folder and folder:FindFirstChild(p.name or "")
		local copy = holder and holder:GetChildren()[1]
		if not holder or not copy then
			error(("snapshot '%s' não existe (use action list)"):format(tostring(p.name)), 0)
		end
		local origin = holder:GetAttribute("Origem") :: string
		local segments = splitPath(origin)
		table.remove(segments)
		return withHistory("restaurar snapshot", function()
			local parent = resolveFrom(game, segments, origin)
			local current = tryResolve(origin)
			if current then
				current:Destroy()
			end
			local restored = copy:Clone()
			restored.Parent = parent
			return { restored = pathOf(restored), from = holder.Name }
		end)
	elseif action == "list" then
		local items = {}
		local folder = snapshotFolder(false)
		for _, holder in (if folder then folder:GetChildren() else {}) do
			local copy = holder:GetChildren()[1]
			table.insert(items, {
				name = holder.Name,
				origin = holder:GetAttribute("Origem"),
				created = holder:GetAttribute("Criado"),
				descendants = if copy then #copy:GetDescendants() else 0,
			})
		end
		return { snapshots = items }
	elseif action == "delete" then
		local folder = snapshotFolder(false)
		local holder = folder and folder:FindFirstChild(p.name or "")
		if not holder then
			error(("snapshot '%s' não existe"):format(tostring(p.name)), 0)
		end
		return withHistory("apagar snapshot", function()
			holder:Destroy()
			return { deleted = p.name }
		end)
	end
	error("ação desconhecida: " .. tostring(action), 0)
end

-- Números para o relatório de desempenho (as recomendações são calculadas no servidor).
handlers.perf = function()
	local stats = {
		parts = 0,
		unanchored = 0,
		smallShadow = 0,
		meshes = 0,
		unions = 0,
		lightsShadow = 0,
		lights = 0,
		emitters = 0,
		emitterRate = 0,
		soundsPlaying = 0,
		decals = 0,
	}
	for _, d in workspace:GetDescendants() do
		if d:IsA("BasePart") and not d:IsA("Terrain") then
			stats.parts += 1
			if not d.Anchored then
				local model = d:FindFirstAncestorOfClass("Model")
				if not (model and model:FindFirstChildOfClass("Humanoid")) then
					stats.unanchored += 1
				end
			end
			if d.CastShadow and d.Size.Magnitude < 4 then
				stats.smallShadow += 1
			end
			if d:IsA("MeshPart") then
				stats.meshes += 1
			elseif d:IsA("UnionOperation") then
				stats.unions += 1
			end
		elseif d:IsA("Light") then
			stats.lights += 1
			if (d :: any).Shadows then
				stats.lightsShadow += 1
			end
		elseif d:IsA("ParticleEmitter") then
			stats.emitters += 1
			stats.emitterRate += (d :: ParticleEmitter).Rate
		elseif d:IsA("Sound") and (d :: Sound).Playing then
			stats.soundsPlaying += 1
		elseif d:IsA("Decal") then
			stats.decals += 1
		end
	end
	local heavy = {}
	for _, child in workspace:GetChildren() do
		local count = 0
		for _, d in child:GetDescendants() do
			if d:IsA("BasePart") then
				count += 1
			end
		end
		if count > 0 then
			table.insert(heavy, { path = pathOf(child), parts = count })
		end
	end
	table.sort(heavy, function(a, b)
		return a.parts > b.parts
	end)
	while #heavy > 5 do
		table.remove(heavy)
	end
	local scripts, lines = 0, 0
	for _, top in topLevelRoots(game) do
		for _, d in top:GetDescendants() do
			if d:IsA("LuaSourceContainer") and not isInternal(d) then
				scripts += 1
				local ok, source = pcall(readSource, d)
				if ok then
					lines += lineCount(source)
				end
			end
		end
	end
	local okStreaming, streaming = pcall(function()
		return workspace.StreamingEnabled
	end)
	return {
		stats = stats,
		heaviest = heavy,
		scripts = scripts,
		scriptLines = lines,
		streaming = if okStreaming then streaming else nil,
	}
end

-- Câmera e amostragem do mapa (studio_view).
local savedCamera: { cframe: CFrame, focus: CFrame, fov: number? }? = nil

local function boundsOf(inst: Instance): (Vector3, Vector3)
	if inst:IsA("Model") then
		local cf, size = (inst :: Model):GetBoundingBox()
		return cf.Position, size
	elseif inst:IsA("BasePart") then
		return (inst :: BasePart).Position, (inst :: BasePart).Size
	end
	local minV, maxV = nil, nil
	for _, d in inst:GetDescendants() do
		if d:IsA("BasePart") then
			local half = (d :: BasePart).Size / 2
			local p = (d :: BasePart).Position
			minV = if minV then minV:Min(p - half) else p - half
			maxV = if maxV then maxV:Max(p + half) else p + half
		end
	end
	if not minV or not maxV then
		error(("'%s' não tem peças para enquadrar"):format(pathOf(inst)), 0)
	end
	return (minV + maxV) / 2, maxV - minV
end

local VIEW_DIRECTIONS = {
	iso = Vector3.new(1, 0.8, 1).Unit,
	top = Vector3.new(0, 1, 0.001).Unit,
	front = Vector3.new(0, 0.25, 1).Unit,
}

-- Quadradinhos magenta nos cantos da viewport: o servidor os acha no print e recorta só a área 3D (sem os painéis
-- do Studio). Ficam no CoreGui só enquanto o print é tirado.
local MARKER_GUI = "__RAGB_Marcadores"
local MARKER_PX = 10

local function setViewportMarkers(show: boolean): { number }?
	local CoreGui = game:GetService("CoreGui")
	local existing = CoreGui:FindFirstChild(MARKER_GUI)
	if existing then
		existing:Destroy()
	end
	if not show then
		return nil
	end
	local gui = Instance.new("ScreenGui")
	gui.Name = MARKER_GUI
	gui.Archivable = false
	gui.IgnoreGuiInset = true
	gui.ResetOnSpawn = false
	gui.DisplayOrder = 100000
	for _, corner in { Vector2.new(0, 0), Vector2.new(1, 0), Vector2.new(0, 1), Vector2.new(1, 1) } do
		local square = Instance.new("Frame")
		square.AnchorPoint = corner
		square.Position = UDim2.fromScale(corner.X, corner.Y)
		square.Size = UDim2.fromOffset(MARKER_PX, MARKER_PX)
		square.BackgroundColor3 = Color3.fromRGB(255, 0, 255)
		square.BorderSizePixel = 0
		square.Parent = gui
	end
	gui.Parent = CoreGui
	local size = workspace.CurrentCamera and workspace.CurrentCamera.ViewportSize or Vector2.zero
	return { math.floor(size.X + 0.5), math.floor(size.Y + 0.5) }
end

handlers.viewport_markers = function(p)
	local viewport = setViewportMarkers(p.show == true)
	if viewport then
		task.wait(0.15) -- deixa o Studio desenhar os marcadores
	end
	return { shown = viewport ~= nil, viewport = viewport }
end

handlers.view_prepare = function(p)
	if p.forScreenshot and plugin:GetSetting("RAGB_AllowScreenshots") ~= true then
		error(
			"capturas de tela estão bloqueadas: o usuário precisa ligar 'Capturas de tela pela IA' no painel do plugin (botão Painel). Alternativa sem permissão: studio_view mode map",
			0
		)
	end
	local center, size
	if p.target then
		center, size = boundsOf(resolve(p.target))
	elseif type(p.position) == "table" then
		center, size = toVector3(p.position), Vector3.new(30, 30, 30)
	else
		error("informe target (caminho) ou position ([x,y,z])", 0)
	end
	local camera = workspace.CurrentCamera
	if not savedCamera then
		savedCamera = { cframe = camera.CFrame, focus = camera.Focus }
	end
	local direction = VIEW_DIRECTIONS[p.angle or "iso"] or VIEW_DIRECTIONS.iso
	local distance = p.distance or math.max(size.Magnitude * 1.1, 25)
	if type(p.fov) == "number" then
		savedCamera.fov = savedCamera.fov or camera.FieldOfView
		camera.FieldOfView = math.clamp(p.fov, 20, 120)
	end
	if type(p.from) == "table" then
		-- Câmera em posição exata (para reproduzir o ponto de vista de uma imagem de referência).
		local eye = toVector3(p.from)
		distance = (center - eye).Magnitude
		camera.CFrame = CFrame.lookAt(eye, center)
	else
		camera.CFrame = CFrame.lookAt(center + direction * distance, center)
	end
	camera.Focus = CFrame.new(center)
	local viewport = if p.markers == true then setViewportMarkers(true) else nil
	task.wait(0.4) -- deixa o Studio renderizar o novo ângulo
	return {
		center = serialize(center),
		size = serialize(size),
		distance = round(distance, 1),
		markers = viewport ~= nil,
		viewport = viewport,
	}
end

handlers.view_restore = function()
	setViewportMarkers(false)
	if savedCamera then
		local camera = workspace.CurrentCamera
		camera.CFrame = savedCamera.cframe
		camera.Focus = savedCamera.focus
		if savedCamera.fov then
			camera.FieldOfView = savedCamera.fov
		end
		savedCamera = nil
		return { restored = true }
	end
	return { restored = false }
end

-- Caixa e giro (Y) de um objeto, ou de uma peça dentro dele (ex.: "Fundacao" de um prédio do studio_structure).
handlers.bounds_of = function(p)
	local inst = resolve(p.path)
	local target = inst
	if type(p.part) == "string" then
		local found = inst:FindFirstChild(p.part, true)
		if found and found:IsA("BasePart") then
			target = found
		end
	end
	local center, size = boundsOf(target)
	local cf = if target:IsA("BasePart")
		then (target :: BasePart).CFrame
		elseif target:IsA("Model") then (target :: Model):GetPivot()
		else CFrame.new()
	local _, yaw = cf:ToEulerAnglesYXZ()
	return { path = pathOf(target), center = serialize(center), size = serialize(size), yaw = round(math.deg(yaw), 2) }
end

-- Edição de região (studio_region): ajustes em lote, escala, limpeza, expansão e análise de estilo.
local function positionOfPV(inst: Instance): Vector3?
	if inst:IsA("BasePart") then
		return (inst :: BasePart).Position
	elseif inst:IsA("Model") then
		return (inst :: Model):GetPivot().Position
	end
	return nil
end

local function regionContains(region: any, position: Vector3): boolean
	local center, size = toVector3(region.center), toVector3(region.size)
	local d = position - center
	return math.abs(d.X) <= size.X / 2 and math.abs(d.Y) <= size.Y / 2 and math.abs(d.Z) <= size.Z / 2
end

local function insideCharacter(inst: Instance): boolean
	local model = inst:FindFirstAncestorOfClass("Model")
	while model do
		if model:FindFirstChildOfClass("Humanoid") then
			return true
		end
		model = model:FindFirstAncestorOfClass("Model")
	end
	return false
end

local function ruleMatches(rule: any, inst: Instance, region: any): boolean
	if rule.class and not inst:IsA(rule.class) then
		return false
	end
	if rule.name then
		local ok, found = pcall(string.find, inst.Name, rule.name)
		if not ok or not found then
			return false
		end
	end
	local area = rule.region or region
	if area then
		local position = positionOfPV(inst)
		if not position or not regionContains(area, position) then
			return false
		end
	end
	if rule.maxSize or rule.minSize or rule.unanchoredOnly then
		if not inst:IsA("BasePart") then
			return false
		end
		local part = inst :: BasePart
		if rule.maxSize and part.Size.Magnitude > rule.maxSize then
			return false
		end
		if rule.minSize and part.Size.Magnitude < rule.minSize then
			return false
		end
		if rule.unanchoredOnly and (part.Anchored or insideCharacter(part)) then
			return false
		end
	end
	return true
end

handlers.bulk_set = function(p)
	local root = resolve(p.path or "Workspace")
	local rules = p.rules
	if type(rules) ~= "table" or #rules == 0 then
		error("rules deve ter ao menos uma regra", 0)
	end
	local function run()
		local scanned = 0
		local counts, samples = {}, {}
		local list = root:GetDescendants()
		table.insert(list, 1, root)
		for _, inst in list do
			scanned += 1
			if scanned > 80000 then
				break
			end
			if scanned % 2000 == 0 then
				task.wait()
			end
			if not isInternal(inst) and not inst:IsA("Terrain") then
				for index, rule in rules do
					if ruleMatches(rule, inst, p.region) then
						counts[index] = (counts[index] or 0) + 1
						if not p.dryRun and rule.properties then
							local ok, _, errors = pcall(applyProperties, inst, rule.properties)
							if not ok then
								if #samples < 5 then
									table.insert(samples, pathOf(inst))
								end
							elseif errors and next(errors) and #samples < 5 then
								table.insert(samples, pathOf(inst) .. ": " .. tostring(next(errors)))
							end
						end
					end
				end
			end
		end
		return { scanned = scanned, counts = counts, errors = samples, dryRun = p.dryRun == true }
	end
	if p.dryRun then
		return run()
	end
	assertEditable()
	return withHistory("ajuste em lote", run)
end

local function boxOf(inst: Instance)
	local ok, center, size = pcall(boundsOf, inst)
	if ok then
		return center, size
	end
	return nil
end

local function scaleAbout(inst: Instance, origin: Vector3, factor: number)
	if inst:IsA("Model") then
		local model = inst :: Model
		local pivot = model:GetPivot()
		model:ScaleTo(model:GetScale() * factor)
		model:PivotTo(CFrame.new(origin + (pivot.Position - origin) * factor) * pivot.Rotation)
	elseif inst:IsA("BasePart") then
		local part = inst :: BasePart
		local cf = part.CFrame
		part.Size = part.Size * factor
		part.CFrame = CFrame.new(origin + (cf.Position - origin) * factor) * cf.Rotation
	else
		for _, child in inst:GetChildren() do
			scaleAbout(child, origin, factor)
		end
	end
end

handlers.scale_instances = function(p)
	assertEditable()
	local factor = tonumber(p.factor)
	if not factor or factor < 0.05 or factor > 20 then
		error("factor deve estar entre 0,05 e 20", 0)
	end
	return withHistory("escalar", function()
		local done = {}
		for _, path in p.paths do
			local inst = resolve(path)
			local center, size = boxOf(inst)
			if not center or not size then
				error(("'%s' não tem peças para escalar"):format(path), 0)
			end
			local origin = if p.pivot == "center"
				then center
				else Vector3.new(center.X, center.Y - size.Y / 2, center.Z)
			if type(p.pivot) == "table" then
				origin = toVector3(p.pivot)
			end
			scaleAbout(inst, origin, factor)
			table.insert(done, pathOf(inst))
		end
		return { scaled = done, factor = factor }
	end)
end

handlers.region_clear = function(p)
	local root = resolve(p.path or "Workspace")
	local region = { center = p.center, size = p.size }
	local classes = p.classes
	local victims = {}
	local function visit(inst: Instance)
		for _, child in inst:GetChildren() do
			if
				not isInternal(child)
				and not child:IsA("Terrain")
				and not child:IsA("Camera")
				and not insideCharacter(child)
			then
				local position = positionOfPV(child)
				local matches = position ~= nil and regionContains(region, position)
				if matches and classes then
					matches = false
					for _, className in classes do
						if child:IsA(className) then
							matches = true
						end
					end
				end
				if matches and p.name then
					local ok, found = pcall(string.find, child.Name, p.name)
					matches = ok and found ~= nil
				end
				if matches then
					table.insert(victims, child)
				elseif not position then
					visit(child) -- pastas e outros contêineres: procura dentro
				end
			end
		end
	end
	visit(root)
	local names = {}
	for i, inst in victims do
		if i <= 200 then
			table.insert(names, pathOf(inst))
		end
	end
	if p.dryRun then
		return { count = #victims, names = names, dryRun = true }
	end
	assertEditable()
	return withHistory("limpar região", function()
		for _, inst in victims do
			inst:Destroy()
		end
		local terrainCleared = false
		if p.terrain then
			workspace.Terrain:FillBlock(CFrame.new(toVector3(p.center)), toVector3(p.size), Enum.Material.Air)
			terrainCleared = true
		end
		return { count = #victims, names = names, terrain = terrainCleared }
	end)
end

local function shiftTopLevel(inst: Instance, delta: Vector3)
	if inst:IsA("PVInstance") then
		(inst :: PVInstance):PivotTo((inst :: PVInstance):GetPivot() + delta)
	else
		for _, child in inst:GetChildren() do
			shiftTopLevel(child, delta)
		end
	end
end

handlers.region_expand = function(p)
	assertEditable()
	local source = resolve(p.path)
	local offset = toVector3(p.offset)
	local count = math.clamp(math.floor(tonumber(p.count) or 1), 1, 12)
	return withHistory("expandir mapa", function()
		local created = {}
		for i = 1, count do
			local copy = source:Clone()
			if not copy then
				error("a instância não pode ser clonada (Archivable = false?)", 0)
			end
			copy.Name = ("%s_%d"):format(p.newName or source.Name, i + 1)
			shiftTopLevel(copy, offset * i)
			if p.removeSpawns ~= false then
				for _, d in copy:GetDescendants() do
					if d:IsA("SpawnLocation") then
						d:Destroy()
					end
				end
			end
			copy.Parent = source.Parent
			table.insert(created, pathOf(copy))
		end
		return { created = created }
	end)
end

handlers.terrain_copy = function(p)
	assertEditable()
	local terrain = workspace.Terrain
	local center, size, offset = toVector3(p.center), toVector3(p.size), toVector3(p.offset)
	return withHistory("copiar terreno", function()
		local function cell(position: Vector3): Vector3int16
			local c = terrain:WorldToCell(position)
			return Vector3int16.new(c.X, c.Y, c.Z)
		end
		local low = center - size / 2
		local region = Region3int16.new(cell(low), cell(center + size / 2))
		local copy = terrain:CopyRegion(region)
		terrain:PasteRegion(copy, cell(low + offset), true)
		return { copied = true }
	end)
end

handlers.style_scan = function(p)
	local root = resolve(p.path)
	local materials, colors = {}, {}
	local parts, total = 0, 0
	local list = root:GetDescendants()
	table.insert(list, 1, root)
	for _, inst in list do
		if inst:IsA("BasePart") and not isInternal(inst) and not inst:IsA("Terrain") then
			parts += 1
			if parts > 8000 then
				break
			end
			local part = inst :: BasePart
			local weight =
				math.max(0.1, part.Size.X * part.Size.Y + part.Size.Y * part.Size.Z + part.Size.X * part.Size.Z)
			if part.Transparency < 0.9 then
				local key = ("%02x%02x%02x"):format(
					bit32.band(math.floor(part.Color.R * 255), 0xF0),
					bit32.band(math.floor(part.Color.G * 255), 0xF0),
					bit32.band(math.floor(part.Color.B * 255), 0xF0)
				)
				colors[key] = (colors[key] or 0) + weight
				materials[part.Material.Name] = (materials[part.Material.Name] or 0) + weight
				total += weight
			end
		end
	end
	local function top(tbl: { [string]: number }, n: number)
		local list2 = {}
		for key, weight in tbl do
			table.insert(list2, { key = key, weight = weight })
		end
		table.sort(list2, function(a, b)
			return a.weight > b.weight
		end)
		local out = {}
		for i = 1, math.min(n, #list2) do
			table.insert(out, { key = list2[i].key, percent = round(list2[i].weight / math.max(total, 1) * 100, 1) })
		end
		return out
	end
	return { parts = parts, colors = top(colors, 8), materials = top(materials, 6) }
end

-- Raycasts de cima numa grade: altura e material de cada célula (o servidor desenha o mapa em texto).
handlers.map_sample = function(p)
	local center = p.center or { 0, 0 }
	local size = math.clamp(p.size or 200, 8, 4096)
	local resolution = math.clamp(p.resolution or 32, 4, 64)
	local top = p.top or 1000
	local cell = size / resolution
	local params = RaycastParams.new()
	params.FilterType = Enum.RaycastFilterType.Exclude
	local exclude = {}
	for _, player in game:GetService("Players"):GetPlayers() do
		if player.Character then
			table.insert(exclude, player.Character)
		end
	end
	params.FilterDescendantsInstances = exclude
	local names, nameIndex = {}, {}
	local heights, materials = {}, {}
	local minH, maxH = math.huge, -math.huge
	for row = 0, resolution - 1 do
		for col = 0, resolution - 1 do
			local x = center[1] - size / 2 + (col + 0.5) * cell
			local z = center[2] - size / 2 + (row + 0.5) * cell
			local result = workspace:Raycast(Vector3.new(x, top, z), Vector3.new(0, -top * 2, 0), params)
			if result then
				local isTerrain = result.Instance:IsA("Terrain")
				local name = (if isTerrain then "" else "Part:") .. result.Material.Name
				if not nameIndex[name] then
					table.insert(names, name)
					nameIndex[name] = #names
				end
				local h = math.floor(result.Position.Y + 0.5)
				table.insert(heights, h)
				table.insert(materials, nameIndex[name])
				minH = math.min(minH, h)
				maxH = math.max(maxH, h)
			else
				table.insert(heights, 0)
				table.insert(materials, 0)
			end
		end
	end
	return {
		center = center,
		size = size,
		resolution = resolution,
		cell = round(cell, 2),
		names = names,
		heights = heights,
		materials = materials,
		minHeight = if minH == math.huge then nil else minH,
		maxHeight = if maxH == -math.huge then nil else maxH,
	}
end

-- Terreno: formas, limpar, pintar e paisagens geradas por ruído (um Ctrl+Z por chamada).
local function materialNamed(name: any): Enum.Material
	local ok, material = pcall(function()
		return (Enum.Material :: any)[name]
	end)
	if not ok or not material then
		error(
			("material inválido '%s' (ex.: Grass, Sand, Rock, Water, Snow, Mud, Ground, Slate)"):format(tostring(name)),
			0
		)
	end
	return material
end

local function noise01(x: number, z: number, seed: number, frequency: number): number
	-- Três oitavas de math.noise, normalizado para ~0..1.
	local total, amplitude, freq, maxSum = 0, 1, frequency, 0
	for _ = 1, 3 do
		total += math.noise(x * freq + seed, z * freq - seed, seed * 0.37) * amplitude
		maxSum += amplitude
		amplitude *= 0.5
		freq *= 2
	end
	return math.clamp(total / maxSum * 0.5 + 0.5, 0, 1)
end

-- Espessura mínima de chão sob qualquer coluna: o fundo acompanha o relevo. Antes o chão parava em baseY - 8 e as
-- colunas mais fundas (mar em volta da ilha, meio do lago) ficavam só com água, sem leito embaixo.
local TERRAIN_FLOOR = 8

-- Preenche uma coluna de terreno: corpo de Ground, capa de `surface` até `top` e água de `top` até `waterLevel`.
local function fillTerrainColumn(
	terrain: Terrain,
	cx: number,
	cz: number,
	step: number,
	baseY: number,
	top: number,
	surface: Enum.Material,
	waterLevel: number?
)
	local bottom = math.min(baseY, top) - TERRAIN_FLOOR
	local bodyTop = math.max(bottom + 1, top - 4)
	terrain:FillBlock(
		CFrame.new(cx, (bodyTop + bottom) / 2, cz),
		Vector3.new(step, bodyTop - bottom, step),
		Enum.Material.Ground
	)
	terrain:FillBlock(CFrame.new(cx, (top + bodyTop) / 2, cz), Vector3.new(step, top - bodyTop, step), surface)
	if waterLevel and top < waterLevel then
		terrain:FillBlock(
			CFrame.new(cx, (waterLevel + top) / 2, cz),
			Vector3.new(step, waterLevel - top, step),
			Enum.Material.Water
		)
	end
end

local function generateTerrain(p): any
	local terrain = workspace.Terrain
	local position = p.position or { 0, 0, 0 }
	local center = { position[1], position[3] }
	local size = math.clamp(if type(p.size) == "table" then p.size[1] else (p.size or 512), 32, 2048)
	local height = math.clamp(p.height or 60, 4, 500)
	local baseY = position[2] or 0
	local seed = p.seed or 7
	local kind = p.kind or "island"
	local step = math.max(4, math.floor(size / 128 / 4 + 0.5) * 4)
	local waterLevel = p.waterLevel
	if waterLevel == nil and (kind == "island" or kind == "lake") then
		waterLevel = baseY + height * 0.2
	end
	local frequency = 3 / size
	local half = size / 2
	local minH, maxH, columns = math.huge, -math.huge, 0
	for x = center[1] - half, center[1] + half - step, step do
		for z = center[2] - half, center[2] + half - step, step do
			local cx, cz = x + step / 2, z + step / 2
			local dist = math.sqrt((cx - center[1]) ^ 2 + (cz - center[2]) ^ 2) / half
			local n = noise01(cx, cz, seed, frequency)
			local h
			if kind == "island" then
				h = height * n * math.clamp(1 - dist * dist, 0, 1) * 1.4 - height * 0.15
			elseif kind == "mountains" then
				h = height * n ^ 1.6 * 1.3
			elseif kind == "plains" then
				h = height * 0.12 * n
			elseif kind == "lake" then
				h = height * 0.3 * n - height * 0.6 * math.clamp(1 - dist / 0.6, 0, 1)
			else
				error("kind inválido (island, mountains, plains, lake)", 0)
			end
			local top = baseY + h
			local surface = Enum.Material.Grass
			if waterLevel and top < waterLevel + 2 then
				surface = Enum.Material.Sand
			elseif h > height * 0.8 then
				surface = if kind == "mountains" then Enum.Material.Snow else Enum.Material.Rock
			elseif h > height * 0.55 and kind == "mountains" then
				surface = Enum.Material.Rock
			end
			fillTerrainColumn(terrain, cx, cz, step, baseY, top, surface, waterLevel)
			minH = math.min(minH, top)
			maxH = math.max(maxH, top)
			columns += 1
			if columns % 400 == 0 then
				task.wait() -- não congela o Studio em áreas grandes
			end
		end
	end
	return {
		kind = kind,
		columns = columns,
		step = step,
		minHeight = round(minH, 1),
		maxHeight = round(maxH, 1),
		waterLevel = if waterLevel then round(waterLevel, 1) else nil,
	}
end

-- Terreno a partir de uma matriz de alturas (e materiais) estimada de uma imagem de referência.
local function sampleGrid(grid, u: number, v: number): number
	local rows, cols = #grid, #grid[1]
	local fx = math.clamp(u * (cols - 1), 0, cols - 1)
	local fy = math.clamp(v * (rows - 1), 0, rows - 1)
	local x0, y0 = math.floor(fx), math.floor(fy)
	local x1, y1 = math.min(x0 + 1, cols - 1), math.min(y0 + 1, rows - 1)
	local tx, ty = fx - x0, fy - y0
	local function at(x: number, y: number): number
		return tonumber(grid[y + 1][x + 1]) or 0
	end
	local top = at(x0, y0) * (1 - tx) + at(x1, y0) * tx
	local bottom = at(x0, y1) * (1 - tx) + at(x1, y1) * tx
	return top * (1 - ty) + bottom * ty
end

local function heightmapTerrain(p): any
	local terrain = workspace.Terrain
	local grid = p.heights
	if type(grid) ~= "table" or #grid == 0 or type(grid[1]) ~= "table" or #grid[1] == 0 then
		error("heights deve ser uma matriz de números (linhas de norte para sul)", 0)
	end
	local position = p.position or { 0, 0, 0 }
	local sizeX = math.clamp(if type(p.size) == "table" then p.size[1] else (p.size or 256), 32, 2048)
	local sizeZ = if type(p.size) == "table" and p.size[2] then math.clamp(p.size[2], 32, 2048) else sizeX
	local baseY = position[2] or 0
	local step = math.max(4, math.floor(math.max(sizeX, sizeZ) / 128 / 4 + 0.5) * 4)
	local waterLevel = p.waterLevel
	local materials = p.materials
	local hasMaterials = type(materials) == "table" and #materials > 0 and type(materials[1]) == "table"
	local minH, maxH, columns = math.huge, -math.huge, 0
	local startX, startZ = position[1] - sizeX / 2, position[3] - sizeZ / 2
	for x = startX, startX + sizeX - step, step do
		for z = startZ, startZ + sizeZ - step, step do
			local cx, cz = x + step / 2, z + step / 2
			local u, v = (cx - startX) / sizeX, (cz - startZ) / sizeZ
			local top = baseY + sampleGrid(grid, u, v)
			local surface = Enum.Material.Grass
			if hasMaterials then
				local mrows, mcols = #materials, #materials[1]
				local name = materials[math.clamp(math.floor(v * mrows) + 1, 1, mrows)][math.clamp(
					math.floor(u * mcols) + 1,
					1,
					mcols
				)]
				surface = materialNamed(name)
			elseif waterLevel and top < waterLevel + 2 then
				surface = Enum.Material.Sand
			end
			fillTerrainColumn(terrain, cx, cz, step, baseY, top, surface, waterLevel)
			minH = math.min(minH, top)
			maxH = math.max(maxH, top)
			columns += 1
			if columns % 400 == 0 then
				task.wait()
			end
		end
	end
	return {
		columns = columns,
		step = step,
		minHeight = round(minH, 1),
		maxHeight = round(maxH, 1),
		waterLevel = if waterLevel then round(waterLevel, 1) else nil,
	}
end

-- Rio: escava o terreno ao longo de uma polilinha [[x, z], ...] e enche de água (areia nas margens e no leito).
handlers.terrain_path = function(p)
	assertEditable()
	local terrain = workspace.Terrain
	local points = p.points
	if type(points) ~= "table" or #points < 2 then
		error("points deve ter ao menos 2 pontos [x, z]", 0)
	end
	local width = math.clamp(tonumber(p.width) or 16, 4, 200)
	local depth = math.clamp(tonumber(p.depth) or 6, 3, 40)
	local y = tonumber(p.y) or 0
	local step = 4
	return withHistory("rio", function()
		local blocks = 0
		local function eachBlock(fn: (CFrame) -> ())
			for i = 1, #points - 1 do
				local a = Vector3.new(points[i][1], y, points[i][2])
				local b = Vector3.new(points[i + 1][1], y, points[i + 1][2])
				local delta = b - a
				local length = delta.Magnitude
				if length > 0.1 then
					local direction = delta.Unit
					local rotation = CFrame.lookAt(Vector3.zero, direction).Rotation
					for k = 0, math.ceil(length / step) do
						fn(CFrame.new(a + direction * math.min(length, k * step)) * rotation)
						blocks += 1
						if blocks % 150 == 0 then
							task.wait()
						end
					end
				end
			end
		end
		-- 1) margens e leito de areia, 2) escavação, 3) água (em passadas separadas para as curvas não cobrirem a água).
		eachBlock(function(cf)
			terrain:FillBlock(
				cf * CFrame.new(0, -depth / 2, 0),
				Vector3.new(width + 8, depth, step + 2),
				Enum.Material.Sand
			)
		end)
		local total = blocks
		blocks = 0
		eachBlock(function(cf)
			terrain:FillBlock(
				cf * CFrame.new(0, (7 - depth) / 2, 0),
				Vector3.new(width, depth + 5, step + 2),
				Enum.Material.Air
			)
		end)
		eachBlock(function(cf)
			terrain:FillBlock(
				cf * CFrame.new(0, -depth / 2, 0),
				Vector3.new(width, depth - 2, step + 2),
				Enum.Material.Water
			)
		end)
		return { blocks = total, width = width, depth = depth }
	end)
end

handlers.terrain = function(p)
	assertEditable()
	local terrain = workspace.Terrain
	return withHistory("terreno", function()
		if p.action == "generate" then
			return generateTerrain(p)
		end
		if p.action == "heightmap" then
			return heightmapTerrain(p)
		end
		local position = toVector3(p.position or { 0, 0, 0 })
		local size = toVector3(p.size or { 16, 16, 16 })
		local cframe = CFrame.new(position)
		if p.orientation then
			cframe =
				toCFrame({ position.X, position.Y, position.Z, p.orientation[1], p.orientation[2], p.orientation[3] })
		end
		local isShape = p.action == "block" or p.action == "ball" or p.action == "cylinder" or p.action == "wedge"
		if isShape or p.action == "fill" then
			local material = materialNamed(p.material or "Grass")
			local shape = if isShape then p.action else (p.shape or "block")
			if shape == "block" then
				terrain:FillBlock(cframe, size, material)
			elseif shape == "ball" then
				terrain:FillBall(position, size.X / 2, material)
			elseif shape == "cylinder" then
				terrain:FillCylinder(cframe, if size.Y > 0 then size.Y else size.X, size.X / 2, material)
			elseif shape == "wedge" then
				terrain:FillWedge(cframe, size, material)
			else
				error("shape inválido (block, ball, cylinder, wedge)", 0)
			end
			return { action = "fill", shape = shape, material = material.Name }
		elseif p.action == "clear" then
			terrain:FillBlock(cframe, size, Enum.Material.Air)
			return { action = "clear" }
		elseif p.action == "paint" then
			local from, to = materialNamed(p.from), materialNamed(p.material)
			local region = Region3.new(position - size / 2, position + size / 2):ExpandToGrid(4)
			terrain:ReplaceMaterial(region, 4, from, to)
			return { action = "paint", from = from.Name, to = to.Name }
		end
		error("action inválida (block, ball, cylinder, wedge, clear, paint, generate, heightmap)", 0)
	end)
end

-- Assenta modelos/peças no chão logo abaixo deles (usado ao espalhar prefabs).
-- Efeitos visuais (studio_effect): peça onde prender o efeito e pré-visualização no editor.
local function largestPart(root: Instance): BasePart?
	local best: BasePart? = nil
	local bestVolume = -1
	for _, d in root:GetDescendants() do
		if d:IsA("BasePart") then
			local size = (d :: BasePart).Size
			local volume = size.X * size.Y * size.Z
			if volume > bestVolume then
				best, bestVolume = d :: BasePart, volume
			end
		end
	end
	return best
end

handlers.effect_anchor = function(p)
	local inst = resolve(p.path)
	local part: Instance? = nil
	if inst:IsA("BasePart") or inst:IsA("Attachment") then
		part = inst
	elseif inst:IsA("Model") then
		part = inst:FindFirstChild("HumanoidRootPart") or (inst :: Model).PrimaryPart or largestPart(inst)
	elseif inst:IsA("Tool") then
		part = inst:FindFirstChild("Handle") or largestPart(inst)
	else
		part = largestPart(inst)
	end
	if not part then
		error(("'%s' não tem nenhuma peça para prender o efeito"):format(pathOf(inst)), 0)
	end
	local size = if part:IsA("BasePart") then serialize((part :: BasePart).Size) else { 1, 1, 1 }
	return { path = pathOf(part), className = part.ClassName, size = size }
end

handlers.effect_preview = function(p)
	local root = resolve(p.path)
	local count = math.clamp(tonumber(p.count) or 30, 1, 200)
	local result = { emitters = 0, trails = 0, beams = 0, lights = 0, count = count }
	for _, d in root:GetDescendants() do
		if d:IsA("ParticleEmitter") then
			local emitter = d :: ParticleEmitter
			emitter.Enabled = true
			local ok = pcall(function()
				emitter:Emit(count)
			end)
			if ok then
				result.emitters += 1
			end
		elseif d:IsA("Trail") then
			(d :: Trail).Enabled = true
			result.trails += 1
		elseif d:IsA("Beam") then
			(d :: Beam).Enabled = true
			result.beams += 1
		elseif d:IsA("Light") then
			(d :: Light).Enabled = true
			result.lights += 1
		end
	end
	if result.emitters + result.trails + result.beams + result.lights == 0 then
		error(("nenhum efeito (emissor, trilha, raio ou luz) dentro de '%s'"):format(pathOf(root)), 0)
	end
	return result
end

handlers.snap_to_ground = function(p)
	assertEditable()
	return withHistory("assentar no chão", function()
		local moved = 0
		for _, path in p.paths do
			local inst = tryResolve(path)
			if inst and inst:IsA("PVInstance") then
				local pivot = (inst :: PVInstance):GetPivot()
				local params = RaycastParams.new()
				params.FilterType = Enum.RaycastFilterType.Exclude
				params.FilterDescendantsInstances = { inst }
				local hit = workspace:Raycast(pivot.Position + Vector3.new(0, 200, 0), Vector3.new(0, -1000, 0), params)
				if hit then
					(inst :: PVInstance):PivotTo(pivot - pivot.Position + hit.Position)
					moved += 1
				end
			end
		end
		return { moved = moved }
	end)
end

-- Insere um asset da Creator Store. Modelos grátis podem conter scripts maliciosos (backdoors): por padrão
-- todos os scripts são removidos e listados; suspeitos são marcados mesmo quando mantidos.
local SUSPICIOUS = {
	{ "require%s*%(%s*%d", "require(id)" },
	{ "getfenv", "getfenv" },
	{ "setfenv", "setfenv" },
	{ "loadstring", "loadstring" },
	{ "HttpService", "HttpService" },
	{ "MarketplaceService", "MarketplaceService" },
}

handlers.insert_asset = function(p)
	assertEditable()
	local id = tonumber(p.assetId)
	if not id then
		error("assetId inválido", 0)
	end
	local ok, objects = pcall(function()
		return game:GetObjects("rbxassetid://" .. id)
	end)
	if not ok or type(objects) ~= "table" or #objects == 0 then
		local okLoad, model = pcall(function()
			return game:GetService("InsertService"):LoadAsset(id)
		end)
		if not okLoad or not model then
			error(("não foi possível carregar o asset %d (privado, removido ou sem permissão)"):format(id), 0)
		end
		objects = model:GetChildren()
	end
	return withHistory("inserir asset", function()
		local parent = resolve(p.parent or "Workspace")
		local inserted, scripts = {}, {}
		local kept = {}
		for _, object in objects do
			-- O próprio objeto inserido também pode ser um script.
			local candidates = object:GetDescendants()
			table.insert(candidates, object)
			for _, d in candidates do
				if d:IsA("LuaSourceContainer") then
					local source = (d :: any).Source or ""
					local flags = {}
					for _, entry in SUSPICIOUS do
						if string.find(source, entry[1]) then
							table.insert(flags, entry[2])
						end
					end
					table.insert(scripts, {
						name = d:GetFullName(),
						class = d.ClassName,
						suspicious = if #flags > 0 then table.concat(flags, ", ") else nil,
					})
					if not p.keepScripts and d ~= object then
						d:Destroy()
					end
				end
			end
			if p.keepScripts or not object:IsA("LuaSourceContainer") then
				table.insert(kept, object)
			end
		end
		for _, object in kept do
			if p.position and object:IsA("PVInstance") then
				(object :: PVInstance):PivotTo(CFrame.new(toVector3(p.position)))
			end
			object.Parent = parent
			table.insert(inserted, pathOf(object))
		end
		return { inserted = inserted, scripts = scripts, removedScripts = not p.keepScripts }
	end)
end

handlers.run_luau = function(p)
	if type(loadstring) ~= "function" then
		error("loadstring não está disponível neste contexto do Studio; use as outras ferramentas studio_*", 0)
	end
	local fn, compileError = loadstring(p.code, "=ai_code")
	if not fn then
		error("Erro de compilação: " .. tostring(compileError), 0)
	end
	local output = {}
	local function capture(kind: string, ...)
		local parts = {}
		for i = 1, select("#", ...) do
			parts[i] = tostring((select(i, ...)))
		end
		table.insert(output, (if kind == "warn" then "[warn] " else "") .. table.concat(parts, " "))
	end
	local env = setmetatable({
		print = function(...)
			capture("print", ...)
			print(...)
		end,
		warn = function(...)
			capture("warn", ...)
			warn(...)
		end,
		plugin = plugin,
	}, { __index = getfenv(1) })
	setfenv(fn, env)
	return withHistory("executar Luau", function()
		local results = table.pack(xpcall(fn, function(err)
			return debug.traceback(tostring(err), 2)
		end))
		if not results[1] then
			error({ luaError = results[2], output = output }, 0)
		end
		local returned = {}
		for i = 2, results.n do
			table.insert(returned, serialize(results[i]))
		end
		local result: any = { output = output, returned = returned }
		if RunService:IsRunning() then
			result.note = "executado durante a simulação: mudanças serão descartadas quando ela parar"
		end
		return result
	end)
end

handlers.get_output = function(p)
	local sinceId = p.sinceId or 0
	local entries, truncated = logsSince(sinceId, p.maxEntries, p.types)
	local wantsErrors = true
	if p.types and #p.types > 0 then
		wantsErrors = table.find(p.types, "error") ~= nil
	end
	return {
		entries = entries,
		errors = if wantsErrors then errorsSince(sinceId) else nil,
		truncated = truncated,
		lastId = nextLogId - 1,
	}
end

handlers.clear_output = function()
	table.clear(logEntries)
	table.clear(scriptErrors)
	return { cleared = true, lastId = nextLogId - 1 }
end

handlers.start_simulation = function(p)
	if RunService:IsRunning() then
		error("a simulação já está em execução; use studio_stop_simulation", 0)
	end
	if not RunService:IsEdit() then
		error("o Studio não está em modo edição", 0)
	end
	local startId = nextLogId - 1
	RunService:Run()
	local duration = p.durationSeconds or 0
	if duration > 0 then
		task.wait(duration)
		local entries = logsSince(startId, 300)
		RunService:Stop()
		local errorCount = 0
		for _, e in entries do
			if e.type == "error" then
				errorCount += 1
			end
		end
		local errors = errorsSince(startId)
		return {
			ran = duration,
			stopped = true,
			errorCount = math.max(errorCount, #errors),
			errors = errors,
			output = entries,
		}
	end
	return { running = true, sinceId = startId }
end

-- Playtest com jogador (Play Solo) via StudioTestService. O servidor MCP envia o código do harness
-- (pasta harness/ do repositório) e as verificações já embrulhadas como ModuleScripts.
local PLAYTEST_FOLDER = "__RAGB_Playtest"

local function playtestParents(): { Instance }
	local starterPlayer = game:GetService("StarterPlayer")
	return {
		game:GetService("ServerScriptService"),
		game:GetService("ReplicatedStorage"),
		starterPlayer:FindFirstChildOfClass("StarterPlayerScripts")
			or starterPlayer:WaitForChild("StarterPlayerScripts", 5),
	}
end

local function removePlaytestHarness()
	for _, parent in playtestParents() do
		if parent then
			for _, child in parent:GetChildren() do
				if child.Name == PLAYTEST_FOLDER then
					child:Destroy()
				end
			end
		end
	end
end

local function newScript(className: string, name: string, source: string, parent: Instance)
	local script = Instance.new(className)
	script.Name = name;
	(script :: any).Source = source
	script.Parent = parent
end

handlers.run_playtest = function(p)
	assertEditable()
	local okService, StudioTestService = pcall(game.GetService, game, "StudioTestService")
	if not okService or not StudioTestService then
		error("StudioTestService não está disponível nesta versão do Studio; atualize o Roblox Studio", 0)
	end
	if type(p.harness) ~= "table" or type(p.harness.server) ~= "string" or type(p.harness.client) ~= "string" then
		error("harness do playtest ausente (atualize o servidor roblox-ai-game-builder)", 0)
	end
	-- Erros de sintaxe nas verificações aparecem antes de iniciar o Play.
	if type(loadstring) == "function" then
		for label, source in { serverChecks = p.serverChecks, clientChecks = p.clientChecks } do
			if type(source) == "string" then
				local fn, compileError = loadstring(source, "=" .. label)
				if not fn then
					error(("erro de sintaxe em %s: %s"):format(label, tostring(compileError)), 0)
				end
			end
		end
	end

	local serverParent, sharedParent, clientParent = table.unpack(playtestParents())
	if not clientParent then
		error("StarterPlayer/StarterPlayerScripts não encontrado", 0)
	end
	removePlaytestHarness() -- sobras de um teste interrompido

	local okSetup, setupError = pcall(function()
		local serverFolder = Instance.new("Folder")
		serverFolder.Name = PLAYTEST_FOLDER
		newScript("Script", "Runner", p.harness.server, serverFolder)
		if type(p.serverChecks) == "string" then
			newScript("ModuleScript", "Checks", p.serverChecks, serverFolder)
		end
		if p.explore == true and type(p.harness.explore) == "string" then
			newScript("ModuleScript", "Explore", p.harness.explore, serverFolder)
		end

		local sharedFolder = Instance.new("Folder")
		sharedFolder.Name = PLAYTEST_FOLDER
		local argsValue = Instance.new("StringValue")
		argsValue.Name = "Args"
		argsValue.Value = HttpService:JSONEncode({
			durationSeconds = p.durationSeconds or 10,
			hasClientChecks = type(p.clientChecks) == "string",
			players = math.clamp(p.players or 1, 1, 8),
			explore = p.explore == true,
			-- Sessão interativa (studio_play): o jogo conversa com a ponte por HTTP usando este token.
			interactive = p.interactive == true,
			token = if type(p.token) == "string" then p.token else nil,
			port = if type(p.port) == "number" then p.port else nil,
			idleSeconds = if type(p.idleSeconds) == "number" then p.idleSeconds else nil,
			-- Prints: marcadores nos cantos da tela (recorte da viewport), print a cada ctx.mark, checagens extras.
			markers = p.markers == true,
			shotOnMark = p.shotOnMark == true,
			checkUi = p.checkUi == true,
		})
		argsValue.Parent = sharedFolder
		local reportEvent = Instance.new("RemoteEvent")
		reportEvent.Name = "Report"
		reportEvent.Parent = sharedFolder
		-- Servidor -> cliente: ações do jogador pedidas pelo teste (apertar prompt, usar Tool, pular, câmera).
		local actEvent = Instance.new("RemoteEvent")
		actEvent.Name = "Act"
		actEvent.Parent = sharedFolder
		if type(p.clientChecks) == "string" then
			newScript("ModuleScript", "ClientChecks", p.clientChecks, sharedFolder)
		end

		local clientFolder = Instance.new("Folder")
		clientFolder.Name = PLAYTEST_FOLDER
		newScript("LocalScript", "Reporter", p.harness.client, clientFolder)

		sharedFolder.Parent = sharedParent
		serverFolder.Parent = serverParent
		clientFolder.Parent = clientParent
	end)
	if not okSetup then
		removePlaytestHarness()
		error("falha ao preparar o playtest: " .. tostring(setupError), 0)
	end

	-- A sessão interativa precisa de HttpService no jogo (o jogo fala com a ponte em 127.0.0.1). O valor original é
	-- restaurado quando o teste termina.
	local previousHttp: boolean? = nil
	if p.interactive == true or type(p.token) == "string" then
		local okHttp, previous = pcall(function()
			local before = HttpService.HttpEnabled
			HttpService.HttpEnabled = true
			return before
		end)
		if okHttp then
			previousHttp = previous
		elseif p.interactive == true then
			removePlaytestHarness()
			error("não consegui habilitar o HttpService para a sessão interativa: " .. tostring(previous), 0)
		end
	end
	local function restoreHttp()
		if previousHttp ~= nil then
			pcall(function()
				HttpService.HttpEnabled = previousHttp :: boolean
			end)
			previousHttp = nil
		end
	end

	-- ExecutePlayModeAsync só retorna quando o servidor do teste chama EndTest; o timeout protege
	-- contra testes que nunca terminam (ex.: EndTest ignorado em algumas versões do Studio).
	local finished, okRun, value = false, false, nil
	playtestActive = true
	chatRefreshChips()
	task.spawn(function()
		okRun, value = pcall(function()
			local players = math.clamp(p.players or 1, 1, 8)
			if players > 1 then
				-- Servidor local com N clientes; EndTest continua sendo chamado pelo servidor.
				return (StudioTestService :: any):ExecuteMultiplayerTestAsync(players, "ragb-playtest")
			end
			return StudioTestService:ExecutePlayModeAsync("ragb-playtest")
		end)
		finished = true
	end)
	local timeout = p.timeoutSeconds or ((p.durationSeconds or 10) + 75)
	local deadline = os.clock() + timeout
	while not finished and os.clock() < deadline do
		task.wait(0.25)
	end
	playtestActive = false
	chatRefreshChips()
	-- O teste roda numa cópia do lugar; remover o harness aqui não afeta um teste em andamento.
	removePlaytestHarness()
	restoreHttp()

	if not finished then
		error(
			("o playtest não terminou em %ds. Pare o teste no Studio (botão Stop) antes de continuar."):format(
				timeout
			),
			0
		)
	end
	if not okRun then
		error("não foi possível iniciar o playtest: " .. tostring(value), 0)
	end
	if type(value) ~= "string" then
		error("o playtest terminou sem resultado (foi parado manualmente?)", 0)
	end
	local okDecode, result = pcall(HttpService.JSONDecode, HttpService, value)
	if not okDecode then
		error("resultado do playtest ilegível: " .. tostring(result), 0)
	end
	return result
end

-- O servidor pergunta antes de capturar a tela (durante o playtest, em "studio_view screen"...).
handlers.screenshot_check = function()
	return { allowed = plugin:GetSetting("RAGB_AllowScreenshots") == true }
end

handlers.stop_simulation = function()
	if not RunService:IsRunning() then
		return { stopped = false, message = "a simulação não estava rodando" }
	end
	RunService:Stop()
	return { stopped = true }
end

handlers.get_selection = function()
	local items = {}
	for _, inst in Selection:Get() do
		table.insert(items, { path = pathOf(inst), class = inst.ClassName })
	end
	return items
end

handlers.set_selection = function(p)
	local list, missing = {}, {}
	for _, path in p.paths do
		local inst = tryResolve(path)
		if inst then
			table.insert(list, inst)
		else
			table.insert(missing, path)
		end
	end
	Selection:Set(list)
	return { selected = #list, missing = if #missing > 0 then missing else nil }
end

handlers.summarize_place = function()
	local services = {}
	local scripts = {}
	for _, service in topLevelRoots(game) do
		local descendants = service:GetDescendants()
		local byClass = {}
		for _, d in descendants do
			byClass[d.ClassName] = (byClass[d.ClassName] or 0) + 1
			if d:IsA("LuaSourceContainer") and #scripts < 300 then
				local okSrc, src = pcall(readSource, d)
				local entry: any = {
					path = pathOf(d),
					class = d.ClassName,
					lines = if okSrc then lineCount(src) else nil,
				}
				if d:IsA("BaseScript") then
					entry.enabled = (d :: BaseScript).Enabled
				end
				table.insert(scripts, entry)
			end
		end
		local top = {}
		for className, n in byClass do
			table.insert(top, { class = className, count = n })
		end
		table.sort(top, function(a, b)
			return a.count > b.count
		end)
		local topClasses = {}
		for i = 1, math.min(8, #top) do
			topClasses[top[i].class] = top[i].count
		end
		local children = {}
		for i, child in service:GetChildren() do
			if i > 40 then
				table.insert(children, "...")
				break
			end
			table.insert(children, ("%s (%s)"):format(child.Name, child.ClassName))
		end
		if #descendants > 0 then
			services[service.Name] = {
				descendants = #descendants,
				topClasses = topClasses,
				children = children,
			}
		end
	end
	return { placeName = game.Name, placeId = game.PlaceId, services = services, scripts = scripts }
end

-- Várias operações numa chamada e numa única gravação de histórico (um Ctrl+Z).
-- Os handlers chamados por dentro participam desta gravação (ver historyDepth em withHistory).
local BATCH_HANDLERS = {
	create = "create_instance",
	set = "set_properties",
	delete = "delete_instance",
	move = "move_instance",
	clone = "clone_instance",
	script = "set_script_source",
	edit = "edit_script",
	build = "build",
}

handlers.batch = function(p)
	assertEditable()
	local atomic = p.atomic ~= false
	local results = {}
	local failed = false
	local ok, err = pcall(withHistory, "várias operações", function()
		for i, operation in p.ops do
			local handlerName = BATCH_HANDLERS[operation.op]
			if not handlerName then
				results[i] = { op = tostring(operation.op), ok = false, error = "operação desconhecida" }
				failed = true
			else
				local okOp, result = pcall(handlers[handlerName], operation)
				if okOp then
					results[i] = { op = operation.op, ok = true, result = result }
				else
					local message = if type(result) == "table" and result.luaError then result.luaError else result
					results[i] = { op = operation.op, ok = false, error = tostring(message) }
					failed = true
				end
			end
			if failed and atomic then
				-- Interrompe e faz o withHistory cancelar a gravação (desfaz o que já foi feito).
				error("__batch_atomic_abort__", 0)
			end
		end
	end)
	if not ok and err ~= "__batch_atomic_abort__" then
		error(err, 0)
	end
	return { results = results, reverted = (atomic and failed) or nil }
end

---------------------------------------------------------------------------
-- Comunicação com o servidor
---------------------------------------------------------------------------

local function baseUrl(): string
	return ("http://127.0.0.1:%d"):format(port)
end

local function request(method: string, route: string, body: any?)
	local ok, response = pcall(function()
		return HttpService:RequestAsync({
			Url = baseUrl() .. route,
			Method = method,
			Headers = { ["Content-Type"] = "application/json" },
			Body = if body ~= nil then HttpService:JSONEncode(body) else nil,
		})
	end)
	if not ok then
		return nil, tostring(response)
	end
	return response, nil
end

local function errorMessage(err: any): (string, { string }?)
	if type(err) == "table" and err.luaError then
		return tostring(err.luaError), err.output
	end
	return tostring(err), nil
end

-- Comandos leves (a mesma lista de LIGHT_COMMANDS em src/bridge/protocol.ts): rápidos e sem alterar o lugar. São
-- executados na hora, mesmo com um comando pesado em andamento; por isso não mexem no estado do comando pesado
-- (origem do Ctrl+Z, status do chat).
local LIGHT_COMMANDS = {
	chat_append = true,
	status = true,
	get_output = true,
	clear_output = true,
	screenshot_check = true,
}

local function handleCommand(command: any, light: boolean?)
	commandCount += 1
	if not light then
		currentOrigin = if type(command.origin) == "string" and command.origin ~= ""
			then string.sub(command.origin, 1, 60)
			else nil
		chatNote(tostring(command.type), currentOrigin)
		lastActivity = ("%s (%s)"):format(tostring(command.type), os.date("%H:%M:%S"))
		refreshUi()
	end
	local handler = handlers[command.type]
	local result
	if not handler then
		result = { id = command.id, ok = false, error = "comando desconhecido: " .. tostring(command.type) }
	else
		local ok, data = pcall(handler, command.params or {})
		if ok then
			result = { id = command.id, ok = true, data = data }
		else
			local message, output = errorMessage(data)
			if output and #output > 0 then
				message ..= "\nSaída antes do erro:\n" .. table.concat(output, "\n")
			end
			result = { id = command.id, ok = false, error = message }
		end
	end
	local okEncode = pcall(HttpService.JSONEncode, HttpService, result)
	if not okEncode then
		result = { id = command.id, ok = false, error = "o resultado não pôde ser convertido para JSON" }
	end
	for _ = 1, 3 do
		local response = request("POST", "/result", result)
		if response then
			return
		end
		task.wait(0.5)
	end
end

-- Comandos pesados rodam um por vez, numa thread própria, para o laço de conexão continuar buscando os leves
-- (assim o chat responde durante um playtest ou um studio_play de meia hora).
local heavyQueue = {}
local heavyRunning = false

local function runHeavy(command: any)
	table.insert(heavyQueue, command)
	if heavyRunning then
		return
	end
	heavyRunning = true
	task.spawn(function()
		while #heavyQueue > 0 do
			local nextCommand = table.remove(heavyQueue, 1)
			local ok, err = pcall(handleCommand, nextCommand, false)
			if not ok then
				warn("[AI Game Builder] falha ao executar um comando: " .. tostring(err))
			end
		end
		heavyRunning = false
	end)
end

local function dispatchCommand(command: any)
	if LIGHT_COMMANDS[command.type] then
		handleCommand(command, true)
	else
		runHeavy(command)
	end
end

local function decodeBody(response: any): any
	local ok, body = pcall(HttpService.JSONDecode, HttpService, response.Body)
	return if ok and type(body) == "table" then body else {}
end

local function connectLoop(token: number)
	local sessionId: string? = nil
	local backoff = 1
	local function stopWith(message: string)
		-- Desliga a conexão sem reconectar automaticamente.
		if token == loopToken then
			chatSessionId = nil
			running = false
			loopToken += 1
			plugin:SetSetting("RAGB_AutoConnect", false)
			setStatus(message)
		end
	end

	while running and token == loopToken do
		if not sessionId then
			local response, err = request("POST", "/hello", {
				placeName = game.Name,
				placeId = game.PlaceId,
				gameId = game.GameId,
				windowId = WINDOW_ID,
				pluginVersion = VERSION,
				protocolVersion = PROTOCOL_VERSION,
				token = PAIRING_TOKEN,
			})
			local body = if response and response.Success then decodeBody(response) else {}
			if type(body.sessionId) == "string" then
				sessionId = body.sessionId
				chatSessionId = sessionId
				backoff = 1
				if body.protocolVersion ~= PROTOCOL_VERSION then
					setStatus(
						("Conectado (porta %d), mas o servidor usa o protocolo %s e o plugin o %d: atualize os dois"):format(
							port,
							tostring(body.protocolVersion),
							PROTOCOL_VERSION
						)
					)
				else
					setStatus(("Conectado (porta %d)"):format(port))
				end
			else
				local reason = if response then ("HTTP %d"):format(response.StatusCode) else tostring(err)
				if string.find(reason, "Http requests are not enabled", 1, true) then
					reason = "requisições HTTP bloqueadas — permita o acesso a localhost para este plugin"
				elseif response and response.StatusCode == 401 then
					reason =
						"este plugin não tem o código de pareamento deste computador: rode npm run install-plugin e reinicie o Studio"
				elseif response and response.Success then
					reason = "servidor desatualizado (sem sessionId): atualize o roblox-ai-game-builder"
				elseif
					not response
					and (string.find(reason, "ConnectFail", 1, true) or string.find(reason, "Timedout", 1, true))
				then
					reason = "ninguém respondeu: abra o Claude Code — o servidor só roda enquanto ele está aberto"
				end
				setStatus(("Aguardando servidor na porta %d... (%s)"):format(port, reason))
				task.wait(backoff)
				backoff = math.min(backoff * 2, 10)
				continue
			end
		end

		local response = request("GET", "/poll?session=" .. HttpService:UrlEncode(sessionId :: string))
		if token ~= loopToken then
			-- Desconectado (ou reconectado) enquanto o poll estava aberto. Um comando já recebido
			-- ainda é executado abaixo para não se perder.
			if not (response and response.StatusCode == 200) then
				break
			end
		end
		if not response then
			sessionId = nil
			chatSessionId = nil
			task.wait(1)
			continue
		end
		if response.StatusCode == 200 then
			local command = decodeBody(response)
			if command.id then
				dispatchCommand(command)
			end
		elseif response.StatusCode == 409 then
			if decodeBody(response).reason == "superseded" then
				stopWith("Desconectado: esta janela reconectou em outra sessão. Clique em Conectar para retomar aqui.")
				break
			end
			sessionId = nil
			chatSessionId = nil
		elseif response.StatusCode == 426 then
			stopWith("Desconectado: " .. tostring(decodeBody(response).error or "versão incompatível com o servidor"))
			break
		elseif response.StatusCode ~= 204 then
			task.wait(1)
		end
	end
	if token == loopToken and not running then
		setStatus("Desconectado")
	end
end

local function setConnected(value: boolean)
	running = value
	if not value then
		chatSessionId = nil
	end
	loopToken += 1
	if value then
		setStatus("Conectando...")
		task.spawn(connectLoop, loopToken)
	else
		setStatus("Desconectado")
	end
	plugin:SetSetting("RAGB_AutoConnect", value)
end

---------------------------------------------------------------------------
-- Interface
---------------------------------------------------------------------------

local toolbar = plugin:CreateToolbar("AI Game Builder")
local connectButton = toolbar:CreateButton(
	"Conectar",
	"Conecta/desconecta o Studio do servidor MCP do AI Game Builder",
	"rbxasset://textures/StudioToolbox/AssetPreview/play.png"
)
connectButton.ClickableWhenViewportHidden = true
local panelButton = toolbar:CreateButton(
	"Painel",
	"Mostra o painel do AI Game Builder",
	"rbxasset://textures/ui/Settings/MenuBarIcons/GameSettingsTab.png"
)
panelButton.ClickableWhenViewportHidden = true
local chatToolbarButton = toolbar:CreateButton(
	"Chat",
	"Abre o chat com o Claude (inicie o Claude Code com npm run chat)",
	"rbxasset://textures/ui/Chat/ToggleChat.png"
)
chatToolbarButton.ClickableWhenViewportHidden = true

local widget = plugin:CreateDockWidgetPluginGui(
	"RobloxAIGameBuilder",
	DockWidgetPluginGuiInfo.new(Enum.InitialDockState.Right, false, false, 280, 200, 220, 160)
)
widget.Title = "AI Game Builder"

local frame = Instance.new("Frame")
frame.Size = UDim2.fromScale(1, 1)
frame.BackgroundColor3 = Color3.fromRGB(37, 37, 37)
frame.BorderSizePixel = 0
frame.Parent = widget

local layout = Instance.new("UIListLayout")
layout.Padding = UDim.new(0, 6)
layout.SortOrder = Enum.SortOrder.LayoutOrder
layout.Parent = frame

local padding = Instance.new("UIPadding")
padding.PaddingTop = UDim.new(0, 8)
padding.PaddingLeft = UDim.new(0, 8)
padding.PaddingRight = UDim.new(0, 8)
padding.Parent = frame

local function label(order: number, text: string, height: number?): TextLabel
	local l = Instance.new("TextLabel")
	l.LayoutOrder = order
	l.Size = UDim2.new(1, 0, 0, height or 20)
	l.BackgroundTransparency = 1
	l.TextColor3 = Color3.fromRGB(220, 220, 220)
	l.TextXAlignment = Enum.TextXAlignment.Left
	l.TextWrapped = true
	l.Font = Enum.Font.SourceSans
	l.TextSize = 15
	l.Text = text
	l.Parent = frame
	return l
end

ui.title = label(1, "Roblox AI Game Builder v" .. VERSION)
ui.title.Font = Enum.Font.SourceSansBold
ui.status = label(2, "", 78)

local portRow = Instance.new("Frame")
portRow.LayoutOrder = 3
portRow.Size = UDim2.new(1, 0, 0, 26)
portRow.BackgroundTransparency = 1
portRow.Parent = frame

local portLabel = Instance.new("TextLabel")
portLabel.Size = UDim2.new(0, 50, 1, 0)
portLabel.BackgroundTransparency = 1
portLabel.TextColor3 = Color3.fromRGB(220, 220, 220)
portLabel.Font = Enum.Font.SourceSans
portLabel.TextSize = 15
portLabel.TextXAlignment = Enum.TextXAlignment.Left
portLabel.Text = "Porta:"
portLabel.Parent = portRow

local portBox = Instance.new("TextBox")
portBox.Position = UDim2.new(0, 50, 0, 0)
portBox.Size = UDim2.new(0, 80, 1, 0)
portBox.BackgroundColor3 = Color3.fromRGB(55, 55, 55)
portBox.TextColor3 = Color3.fromRGB(255, 255, 255)
portBox.Font = Enum.Font.SourceSans
portBox.TextSize = 15
portBox.Text = tostring(port)
portBox.ClearTextOnFocus = false
portBox.Parent = portRow

portBox.FocusLost:Connect(function()
	local value = tonumber(portBox.Text)
	if value and value > 0 and value < 65536 then
		port = math.floor(value)
		plugin:SetSetting("RAGB_Port", port)
		if running then
			setConnected(false)
			setConnected(true)
		end
	end
	portBox.Text = tostring(port)
end)

local toggle = Instance.new("TextButton")
toggle.LayoutOrder = 4
toggle.Size = UDim2.new(1, 0, 0, 30)
toggle.BackgroundColor3 = Color3.fromRGB(0, 120, 215)
toggle.TextColor3 = Color3.fromRGB(255, 255, 255)
toggle.Font = Enum.Font.SourceSansBold
toggle.TextSize = 16
toggle.Parent = frame
toggle.MouseButton1Click:Connect(function()
	setConnected(not running)
end)
ui.toggle = toggle

ui.activity = label(5, "", 36)

-- Capturas de tela (studio_view screenshot) pegam a tela inteira: o usuário decide se permite.
local screenshotToggle = Instance.new("TextButton")
screenshotToggle.LayoutOrder = 6
screenshotToggle.Size = UDim2.new(1, 0, 0, 26)
screenshotToggle.TextColor3 = Color3.fromRGB(255, 255, 255)
screenshotToggle.Font = Enum.Font.SourceSans
screenshotToggle.TextSize = 14
screenshotToggle.TextWrapped = true
screenshotToggle.Parent = frame
screenshotToggle.MouseButton1Click:Connect(function()
	plugin:SetSetting("RAGB_AllowScreenshots", not plugin:GetSetting("RAGB_AllowScreenshots"))
	refreshUi()
end)
ui.screenshots = screenshotToggle

refreshUi = function()
	ui.status.Text = "Estado: " .. statusText
	ui.toggle.Text = if running then "Desconectar" else "Conectar"
	ui.toggle.BackgroundColor3 = if running then Color3.fromRGB(170, 60, 60) else Color3.fromRGB(0, 120, 215)
	ui.activity.Text = ("Comandos: %d · último: %s"):format(commandCount, lastActivity)
	local allowShots = plugin:GetSetting("RAGB_AllowScreenshots") == true
	ui.screenshots.Text = if allowShots
		then "Capturas de tela pela IA: PERMITIDAS — só a janela do Studio (clique para bloquear)"
		else "Capturas de tela pela IA: bloqueadas (clique para permitir)"
	ui.screenshots.BackgroundColor3 = if allowShots then Color3.fromRGB(60, 120, 60) else Color3.fromRGB(70, 70, 70)
	connectButton:SetActive(running)
end

---------------------------------------------------------------------------
-- Chat com o Claude (canal do Claude Code): painel próprio, mensagens vão ao servidor por POST /chat
---------------------------------------------------------------------------

do
	local UserInputService = game:GetService("UserInputService")
	local studioSettings = settings().Studio

	local CHAT_MAX_MESSAGES = 200
	local CHAT_HISTORY_KEEP = 40
	local CHAT_HISTORY_CHARS = 3000
	local CHAT_REPLY_HINT_SECONDS = 25
	local THINKING_TIMEOUT = 180
	local WORK_WINDOW = 6

	---------------------------------------------------------------------
	-- Tema: as cores seguem o tema claro/escuro do Studio
	---------------------------------------------------------------------
	local FALLBACK = {
		MainBackground = Color3.fromRGB(46, 46, 46),
		Titlebar = Color3.fromRGB(53, 53, 53),
		InputFieldBackground = Color3.fromRGB(37, 37, 37),
		InputFieldBorder = Color3.fromRGB(26, 26, 26),
		Border = Color3.fromRGB(34, 34, 34),
		MainText = Color3.fromRGB(204, 204, 204),
		SubText = Color3.fromRGB(150, 150, 150),
		Button = Color3.fromRGB(60, 60, 60),
		ButtonText = Color3.fromRGB(204, 204, 204),
		DialogMainButton = Color3.fromRGB(0, 162, 255),
		DialogMainButtonText = Color3.fromRGB(255, 255, 255),
		WarningText = Color3.fromRGB(255, 160, 0),
		ScrollBar = Color3.fromRGB(85, 85, 85),
	}

	local function themeColor(name: string): Color3
		local ok, color = pcall(function()
			local guide = (Enum.StudioStyleGuideColor :: any)[name]
			return (studioSettings :: any).Theme:GetColor(guide, Enum.StudioStyleGuideModifier.Default)
		end)
		if ok and typeof(color) == "Color3" then
			return color
		end
		return FALLBACK[name] or Color3.fromRGB(128, 128, 128)
	end

	local bindings: { { instance: Instance, property: string, color: string } } = {}

	local function bind(instance: Instance, property: string, color: string)
		table.insert(bindings, { instance = instance, property = property, color = color })
		local target: any = instance
		target[property] = themeColor(color)
	end

	-- Cores fixas (ex.: Permitir verde / Negar vermelho) não devem voltar ao tema ao trocá-lo.
	local function unbind(instance: Instance, property: string)
		local kept = {}
		for _, binding in bindings do
			if not (binding.instance == instance and binding.property == property) then
				table.insert(kept, binding)
			end
		end
		bindings = kept
	end

	local function applyTheme()
		local alive = {}
		for _, binding in bindings do
			if binding.instance.Parent ~= nil then
				local target: any = binding.instance
				target[binding.property] = themeColor(binding.color)
				table.insert(alive, binding)
			end
		end
		bindings = alive
	end

	pcall(function()
		(studioSettings :: any).ThemeChanged:Connect(applyTheme)
	end)

	local STATUS_COLORS = {
		ready = Color3.fromRGB(80, 175, 90),
		working = Color3.fromRGB(70, 140, 235),
		thinking = Color3.fromRGB(235, 165, 50),
		offline = Color3.fromRGB(205, 70, 70),
	}

	local COMMAND_LABELS = {
		status = "consultando o Studio",
		get_tree = "lendo a estrutura",
		find = "procurando objetos",
		get_properties = "lendo propriedades",
		create_instance = "criando objetos",
		set_properties = "alterando propriedades",
		delete_instance = "apagando objetos",
		move_instance = "movendo objetos",
		clone_instance = "clonando objetos",
		get_script_source = "lendo um script",
		set_script_source = "escrevendo um script",
		list_scripts = "listando scripts",
		get_sources = "lendo scripts",
		set_sources = "gravando scripts",
		edit_script = "editando um script",
		search_scripts = "buscando nos scripts",
		build = "construindo",
		history = "desfazer / snapshot",
		perf = "analisando o desempenho",
		view_prepare = "preparando a câmera",
		viewport_markers = "marcando a viewport para o print",
		view_restore = "restaurando a câmera",
		map_sample = "desenhando o mapa",
		terrain = "gerando terreno",
		snap_to_ground = "assentando objetos no chão",
		place_index = "listando as instâncias",
		bulk_set = "ajustando em lote",
		scale_instances = "mudando a escala",
		region_clear = "limpando uma região",
		region_expand = "expandindo o mapa",
		terrain_copy = "copiando o terreno",
		style_scan = "analisando o estilo",
		bounds_of = "medindo um objeto",
		terrain_path = "escavando um rio",
		effect_anchor = "preparando um efeito",
		effect_preview = "mostrando o efeito",
		insert_asset = "inserindo um modelo",
		run_luau = "rodando Luau",
		get_output = "lendo o Output",
		clear_output = "limpando o Output",
		start_simulation = "rodando a simulação",
		run_playtest = "testando o jogo",
		stop_simulation = "parando a simulação",
		get_selection = "lendo a seleção",
		set_selection = "selecionando objetos",
		summarize_place = "resumindo o lugar",
		batch = "várias alterações",
	}

	local chatState = {
		sentAt = 0,
		thinkingSince = nil :: number?,
		lastCommandAt = 0,
		lastLabel = "",
		commands = 0,
		lastReplyAt = 0,
		lastOrigin = nil :: string?,
	}

	---------------------------------------------------------------------
	-- Janela
	---------------------------------------------------------------------
	local chatWidget = plugin:CreateDockWidgetPluginGui(
		"RobloxAIGameBuilderChat",
		DockWidgetPluginGuiInfo.new(Enum.InitialDockState.Right, false, false, 380, 560, 280, 320)
	)
	chatWidget.Title = "AI Chat"

	local chatRoot = Instance.new("Frame")
	chatRoot.Size = UDim2.fromScale(1, 1)
	chatRoot.BorderSizePixel = 0
	chatRoot.Parent = chatWidget
	bind(chatRoot, "BackgroundColor3", "MainBackground")

	-- Barra de status
	local statusBar = Instance.new("Frame")
	statusBar.Size = UDim2.new(1, 0, 0, 26)
	statusBar.BorderSizePixel = 0
	statusBar.Parent = chatRoot
	bind(statusBar, "BackgroundColor3", "Titlebar")

	local statusDot = Instance.new("Frame")
	statusDot.AnchorPoint = Vector2.new(0, 0.5)
	statusDot.Position = UDim2.new(0, 10, 0.5, 0)
	statusDot.Size = UDim2.fromOffset(10, 10)
	statusDot.BorderSizePixel = 0
	statusDot.BackgroundColor3 = STATUS_COLORS.offline
	statusDot.Parent = statusBar
	local dotCorner = Instance.new("UICorner")
	dotCorner.CornerRadius = UDim.new(1, 0)
	dotCorner.Parent = statusDot

	local statusLabel = Instance.new("TextLabel")
	statusLabel.Position = UDim2.fromOffset(28, 0)
	statusLabel.Size = UDim2.new(1, -34, 1, 0)
	statusLabel.BackgroundTransparency = 1
	statusLabel.TextXAlignment = Enum.TextXAlignment.Left
	statusLabel.TextTruncate = Enum.TextTruncate.AtEnd
	statusLabel.Font = Enum.Font.SourceSansSemibold
	statusLabel.TextSize = 14
	statusLabel.Text = "Desconectado"
	statusLabel.Parent = statusBar
	bind(statusLabel, "TextColor3", "MainText")

	-- Com várias sessões do Claude ligadas à ponte: para qual delas vão as mensagens (clique alterna).
	local targetButton = Instance.new("TextButton")
	targetButton.AnchorPoint = Vector2.new(1, 0.5)
	targetButton.Position = UDim2.new(1, -6, 0.5, 0)
	targetButton.Size = UDim2.new(0, 0, 0, 20)
	targetButton.AutomaticSize = Enum.AutomaticSize.X
	targetButton.BorderSizePixel = 0
	targetButton.Font = Enum.Font.SourceSansSemibold
	targetButton.TextSize = 13
	targetButton.Visible = false
	targetButton.Parent = statusBar
	local targetPad = Instance.new("UIPadding")
	targetPad.PaddingLeft = UDim.new(0, 8)
	targetPad.PaddingRight = UDim.new(0, 8)
	targetPad.Parent = targetButton
	local targetCorner = Instance.new("UICorner")
	targetCorner.CornerRadius = UDim.new(0, 5)
	targetCorner.Parent = targetButton
	bind(targetButton, "BackgroundColor3", "Button")
	bind(targetButton, "TextColor3", "ButtonText")

	-- Lista de mensagens
	local chatScroll = Instance.new("ScrollingFrame")
	chatScroll.Position = UDim2.fromOffset(6, 32)
	chatScroll.Size = UDim2.new(1, -12, 1, -200)
	chatScroll.BackgroundTransparency = 1
	chatScroll.BorderSizePixel = 0
	chatScroll.ScrollBarThickness = 6
	chatScroll.AutomaticCanvasSize = Enum.AutomaticSize.Y
	chatScroll.CanvasSize = UDim2.new()
	chatScroll.Parent = chatRoot
	bind(chatScroll, "ScrollBarImageColor3", "ScrollBar")
	local scrollList = Instance.new("UIListLayout")
	scrollList.Padding = UDim.new(0, 8)
	scrollList.SortOrder = Enum.SortOrder.LayoutOrder
	scrollList.Parent = chatScroll

	-- Parte de baixo: atalhos, caixa de texto e botões (cresce com o conteúdo)
	local bottom = Instance.new("Frame")
	bottom.AnchorPoint = Vector2.new(0, 1)
	bottom.Position = UDim2.new(0, 6, 1, -6)
	bottom.Size = UDim2.new(1, -12, 0, 0)
	bottom.AutomaticSize = Enum.AutomaticSize.Y
	bottom.BackgroundTransparency = 1
	bottom.Parent = chatRoot
	local bottomList = Instance.new("UIListLayout")
	bottomList.Padding = UDim.new(0, 5)
	bottomList.SortOrder = Enum.SortOrder.LayoutOrder
	bottomList.Parent = bottom

	local function layoutScroll()
		chatScroll.Size = UDim2.new(1, -12, 1, -(32 + bottom.AbsoluteSize.Y + 12))
	end
	bottom:GetPropertyChangedSignal("AbsoluteSize"):Connect(layoutScroll)
	chatRoot:GetPropertyChangedSignal("AbsoluteSize"):Connect(layoutScroll)

	local function makeButton(parent: Instance, order: number, text: string, textSize: number): TextButton
		local b = Instance.new("TextButton")
		b.LayoutOrder = order
		b.AutoButtonColor = true
		b.BorderSizePixel = 0
		b.Font = Enum.Font.SourceSansSemibold
		b.TextSize = textSize
		b.TextTruncate = Enum.TextTruncate.AtEnd
		b.Text = text
		b.Parent = parent
		local corner = Instance.new("UICorner")
		corner.CornerRadius = UDim.new(0, 5)
		corner.Parent = b
		bind(b, "BackgroundColor3", "Button")
		bind(b, "TextColor3", "ButtonText")
		return b
	end

	-- Atalhos (enviam frases prontas)
	local chipsRow = Instance.new("Frame")
	chipsRow.LayoutOrder = 1
	chipsRow.Size = UDim2.new(1, 0, 0, 0)
	chipsRow.AutomaticSize = Enum.AutomaticSize.Y
	chipsRow.BackgroundTransparency = 1
	chipsRow.Parent = bottom
	local chipsLayout = Instance.new("UIListLayout")
	chipsLayout.FillDirection = Enum.FillDirection.Horizontal
	chipsLayout.Padding = UDim.new(0, 4)
	chipsLayout.SortOrder = Enum.SortOrder.LayoutOrder
	pcall(function()
		(chipsLayout :: any).Wraps = true
	end)
	chipsLayout.Parent = chipsRow

	-- Caixa de texto + Enviar
	local inputRow = Instance.new("Frame")
	inputRow.LayoutOrder = 2
	inputRow.Size = UDim2.new(1, 0, 0, 44)
	inputRow.BackgroundTransparency = 1
	inputRow.Parent = bottom

	local chatInput = Instance.new("TextBox")
	chatInput.Size = UDim2.new(1, -70, 1, 0)
	chatInput.BorderSizePixel = 0
	chatInput.PlaceholderText = "Fale com o Claude… (Enter envia, Shift+Enter quebra a linha, ↑ repete)"
	chatInput.Font = Enum.Font.SourceSans
	chatInput.TextSize = 15
	chatInput.TextXAlignment = Enum.TextXAlignment.Left
	chatInput.TextYAlignment = Enum.TextYAlignment.Top
	chatInput.TextWrapped = true
	chatInput.MultiLine = true
	chatInput.ClearTextOnFocus = false
	chatInput.Text = ""
	chatInput.Parent = inputRow
	bind(chatInput, "BackgroundColor3", "InputFieldBackground")
	bind(chatInput, "TextColor3", "MainText")
	bind(chatInput, "PlaceholderColor3", "SubText")
	local inputPad = Instance.new("UIPadding")
	inputPad.PaddingTop = UDim.new(0, 6)
	inputPad.PaddingBottom = UDim.new(0, 6)
	inputPad.PaddingLeft = UDim.new(0, 8)
	inputPad.PaddingRight = UDim.new(0, 8)
	inputPad.Parent = chatInput
	local inputCorner = Instance.new("UICorner")
	inputCorner.CornerRadius = UDim.new(0, 5)
	inputCorner.Parent = chatInput
	local inputStroke = Instance.new("UIStroke")
	inputStroke.Thickness = 1
	inputStroke.Parent = chatInput
	bind(inputStroke, "Color", "InputFieldBorder")

	local sendButton = makeButton(inputRow, 1, "Enviar", 15)
	sendButton.AnchorPoint = Vector2.new(1, 0)
	sendButton.Position = UDim2.new(1, 0, 0, 0)
	sendButton.Size = UDim2.new(0, 64, 1, 0)
	bind(sendButton, "BackgroundColor3", "DialogMainButton")
	bind(sendButton, "TextColor3", "DialogMainButtonText")

	-- A caixa cresce com o texto (até ~6 linhas).
	chatInput:GetPropertyChangedSignal("TextBounds"):Connect(function()
		local height = math.clamp(chatInput.TextBounds.Y + 16, 44, 124)
		inputRow.Size = UDim2.new(1, 0, 0, height)
	end)

	-- Botões de opções
	local optionsRow = Instance.new("Frame")
	optionsRow.LayoutOrder = 3
	optionsRow.Size = UDim2.new(1, 0, 0, 26)
	optionsRow.BackgroundTransparency = 1
	optionsRow.Parent = bottom
	local optionsLayout = Instance.new("UIListLayout")
	optionsLayout.FillDirection = Enum.FillDirection.Horizontal
	optionsLayout.Padding = UDim.new(0, 6)
	optionsLayout.SortOrder = Enum.SortOrder.LayoutOrder
	optionsLayout.Parent = optionsRow

	local function optionButton(order: number, widthScale: number): TextButton
		local b = makeButton(optionsRow, order, "", 13)
		b.Size = UDim2.new(widthScale, -5, 1, 0) -- 4 botões + 3 espaços de 6 px cabem na linha
		return b
	end
	local selectionToggle = optionButton(1, 0.27)
	local imageButton = optionButton(2, 0.2)
	imageButton.Text = "📎 Imagem"
	local clearButton = optionButton(3, 0.17)
	clearButton.Text = "Limpar"
	local autoOpenToggle = optionButton(4, 0.36)

	local includeSelection = plugin:GetSetting("RAGB_ChatSelection") ~= false
	local autoOpen = plugin:GetSetting("RAGB_ChatAutoOpen") == true
	local function refreshOptions()
		selectionToggle.Text = if includeSelection then "Seleção: SIM" else "Seleção: não"
		autoOpenToggle.Text = if autoOpen then "Abrir ao responder: SIM" else "Abrir ao responder: não"
	end
	refreshOptions()
	selectionToggle.MouseButton1Click:Connect(function()
		includeSelection = not includeSelection
		plugin:SetSetting("RAGB_ChatSelection", includeSelection)
		refreshOptions()
	end)
	autoOpenToggle.MouseButton1Click:Connect(function()
		autoOpen = not autoOpen
		plugin:SetSetting("RAGB_ChatAutoOpen", autoOpen)
		refreshOptions()
	end)

	---------------------------------------------------------------------
	-- Mensagens
	---------------------------------------------------------------------
	local history = {}
	local sentHistory: { string } = {}
	local sentCursor = 1
	local chatOrder = 0
	local chatCount = 0
	local sizeConstraints: { UISizeConstraint } = {}

	local function bubbleMaxWidth(): number
		return math.max(140, chatScroll.AbsoluteSize.X - 44)
	end
	chatScroll:GetPropertyChangedSignal("AbsoluteSize"):Connect(function()
		local alive = {}
		for _, constraint in sizeConstraints do
			if constraint.Parent ~= nil then
				constraint.MaxSize = Vector2.new(bubbleMaxWidth(), math.huge)
				table.insert(alive, constraint)
			end
		end
		sizeConstraints = alive
	end)

	local function scrollToEnd()
		task.defer(function()
			chatScroll.CanvasPosition = Vector2.new(0, math.max(0, chatScroll.AbsoluteCanvasSize.Y))
		end)
	end

	local function saveHistory()
		while #history > CHAT_HISTORY_KEEP do
			table.remove(history, 1)
		end
		pcall(function()
			plugin:SetSetting("RAGB_ChatHistory", HttpService:JSONEncode(history))
		end)
	end

	-- Cria a linha de uma mensagem. Devolve a linha, o balão (para acrescentar botões) e o texto.
	local function buildRow(
		kind: string,
		text: string,
		rich: string?,
		time: string?,
		blocks: { any }?,
		from: string?
	): (Frame, Frame?, TextLabel, { { label: TextLabel, block: any } })
		chatOrder += 1
		chatCount += 1
		local row = Instance.new("Frame")
		row.LayoutOrder = chatOrder
		row.Size = UDim2.new(1, -8, 0, 0)
		row.AutomaticSize = Enum.AutomaticSize.Y
		row.BackgroundTransparency = 1
		row.Parent = chatScroll
		local rowLayout = Instance.new("UIListLayout")
		rowLayout.Padding = UDim.new(0, 2)
		rowLayout.SortOrder = Enum.SortOrder.LayoutOrder
		rowLayout.HorizontalAlignment = if kind == "user"
			then Enum.HorizontalAlignment.Right
			elseif kind == "system" then Enum.HorizontalAlignment.Center
			else Enum.HorizontalAlignment.Left
		rowLayout.Parent = row

		if kind ~= "system" then
			local header = Instance.new("TextLabel")
			header.LayoutOrder = 1
			header.Size = UDim2.new(0, 0, 0, 14)
			header.AutomaticSize = Enum.AutomaticSize.X
			header.BackgroundTransparency = 1
			header.Font = Enum.Font.SourceSans
			header.TextSize = 12
			header.Text = (if kind == "user" then "Você" else "Claude")
				.. (if from and kind ~= "user" then " · " .. from else "")
				.. (if time then " · " .. time else "")
			header.Parent = row
			bind(header, "TextColor3", "SubText")
		end

		local bubble: Frame? = nil
		local parent: Instance = row
		if kind ~= "system" then
			local b = Instance.new("Frame")
			b.LayoutOrder = 2
			b.Size = UDim2.new(0, 0, 0, 0)
			b.AutomaticSize = Enum.AutomaticSize.XY
			b.BorderSizePixel = 0
			b.Parent = row
			local corner = Instance.new("UICorner")
			corner.CornerRadius = UDim.new(0, 8)
			corner.Parent = b
			local pad = Instance.new("UIPadding")
			pad.PaddingTop = UDim.new(0, 6)
			pad.PaddingBottom = UDim.new(0, 6)
			pad.PaddingLeft = UDim.new(0, 9)
			pad.PaddingRight = UDim.new(0, 9)
			pad.Parent = b
			local inner = Instance.new("UIListLayout")
			inner.Padding = UDim.new(0, 4)
			inner.SortOrder = Enum.SortOrder.LayoutOrder
			inner.Parent = b
			bind(b, "BackgroundColor3", if kind == "user" then "DialogMainButton" else "InputFieldBackground")
			if kind == "permission" then
				local stroke = Instance.new("UIStroke")
				stroke.Thickness = 1.5
				stroke.Parent = b
				bind(stroke, "Color", "WarningText")
			end
			bubble = b
			parent = b
		end

		local function makeLabel(order: number, content: string, isRich: boolean): TextLabel
			local label = Instance.new("TextLabel")
			label.LayoutOrder = order
			label.Size = UDim2.new(0, 0, 0, 0)
			label.AutomaticSize = Enum.AutomaticSize.XY
			label.BackgroundTransparency = 1
			label.TextXAlignment = Enum.TextXAlignment.Left
			label.TextYAlignment = Enum.TextYAlignment.Top
			label.TextWrapped = true
			label.Font = Enum.Font.SourceSans
			label.TextSize = if kind == "system" then 13 else 15
			-- Só o texto do Claude vira RichText (o servidor já escapou tudo); o resto é sempre texto puro.
			label.RichText = isRich
			label.Text = if isRich then content else string.sub(content, 1, 8000)
			label.Parent = parent
			bind(
				label,
				"TextColor3",
				if kind == "user" then "DialogMainButtonText" elseif kind == "system" then "SubText" else "MainText"
			)
			local constraint = Instance.new("UISizeConstraint")
			constraint.MaxSize = Vector2.new(bubbleMaxWidth(), math.huge)
			constraint.Parent = label
			table.insert(sizeConstraints, constraint)
			return label
		end

		-- Resposta em blocos (um TextLabel por parágrafo/código); sem blocos, um TextLabel só.
		local parts: { { label: TextLabel, block: any } } = {}
		local label: TextLabel
		if kind == "claude" and type(blocks) == "table" and #blocks > 0 then
			for index, block in blocks do
				if type(block) == "table" and type(block.rich) == "string" then
					local part = makeLabel(index * 2 - 1, block.rich, true)
					table.insert(parts, { label = part, block = block })
				end
			end
		end
		if #parts > 0 then
			label = parts[1].label
		else
			label =
				makeLabel(1, if kind == "claude" and rich ~= nil then rich else text, kind == "claude" and rich ~= nil)
			parts = { { label = label, block = nil } }
		end

		-- Mantém só as últimas mensagens.
		if chatCount > CHAT_MAX_MESSAGES then
			local oldest, oldestOrder = nil, math.huge
			for _, child in chatScroll:GetChildren() do
				if child:IsA("Frame") and child ~= row and child.LayoutOrder < oldestOrder then
					oldest, oldestOrder = child, child.LayoutOrder
				end
			end
			if oldest then
				oldest:Destroy()
				chatCount -= 1
			end
		end
		return row, bubble, label, parts
	end

	-- "Copiar": troca o balão por uma caixa de texto selecionável (o Studio não deixa plugins usarem a área de transferência).
	local function attachCopy(bubble: Frame, labels: { TextLabel }, raw: string, caption: string?, order: number?)
		local label = labels[1]
		local copyCaption = caption or "Copiar"
		local copy = Instance.new("TextButton")
		copy.LayoutOrder = order or 999
		copy.Size = UDim2.new(0, 0, 0, 16)
		copy.AutomaticSize = Enum.AutomaticSize.X
		copy.BackgroundTransparency = 1
		copy.BorderSizePixel = 0
		copy.Font = Enum.Font.SourceSans
		copy.TextSize = 12
		copy.Text = copyCaption
		copy.Parent = bubble
		bind(copy, "TextColor3", "SubText")
		local box: TextBox? = nil
		copy.MouseButton1Click:Connect(function()
			if box then
				box:Destroy()
				box = nil
				for _, each in labels do
					each.Visible = true
				end
				copy.Text = copyCaption
				return
			end
			local selectable = Instance.new("TextBox")
			selectable.LayoutOrder = label.LayoutOrder
			selectable.Size = UDim2.new(0, math.max(120, label.AbsoluteSize.X), 0, 0)
			selectable.AutomaticSize = Enum.AutomaticSize.Y
			selectable.BackgroundTransparency = 1
			selectable.BorderSizePixel = 0
			selectable.MultiLine = true
			selectable.TextWrapped = true
			selectable.TextEditable = false
			selectable.ClearTextOnFocus = false
			selectable.TextXAlignment = Enum.TextXAlignment.Left
			selectable.TextYAlignment = Enum.TextYAlignment.Top
			selectable.Font = Enum.Font.SourceSans
			selectable.TextSize = 15
			selectable.Text = string.sub(raw, 1, 8000)
			selectable.Parent = bubble
			bind(selectable, "TextColor3", "MainText")
			box = selectable
			for _, each in labels do
				each.Visible = false
			end
			copy.Text = "Voltar"
			selectable:CaptureFocus()
			selectable.CursorPosition = #selectable.Text + 1
			selectable.SelectionStart = 1
		end)
	end

	local function addMessage(
		kind: string,
		text: string,
		rich: string?,
		time: string?,
		skipSave: boolean?,
		blocks: { any }?,
		from: string?
	): Frame?
		local stamp = time or os.date("%H:%M")
		local _, bubble, _, parts = buildRow(kind, text, rich, stamp, blocks, from)
		if kind == "claude" and bubble then
			local labels = {}
			for _, part in parts do
				table.insert(labels, part.label)
				-- Cada bloco de código ganha um "Copiar código" só dele.
				if part.block and part.block.kind == "code" and type(part.block.raw) == "string" and #parts > 1 then
					attachCopy(bubble, { part.label }, part.block.raw, "Copiar código", part.label.LayoutOrder + 1)
				end
			end
			attachCopy(bubble, labels, text)
		end
		if (kind == "user" or kind == "claude") and not skipSave then
			table.insert(history, {
				kind = kind,
				text = string.sub(text, 1, CHAT_HISTORY_CHARS),
				rich = if rich and #rich <= CHAT_HISTORY_CHARS then rich else nil,
				time = stamp,
				from = from,
			})
			saveHistory()
		end
		scrollToEnd()
		return bubble
	end

	local function addSystem(text: string)
		addMessage("system", text, nil, nil, true)
	end

	local function clearChat()
		for _, child in chatScroll:GetChildren() do
			if child:IsA("Frame") then
				child:Destroy()
			end
		end
		chatCount = 0
		history = {}
		saveHistory()
	end

	---------------------------------------------------------------------
	-- Status ao vivo
	---------------------------------------------------------------------
	local chatAlive = true
	plugin.Unloading:Connect(function()
		chatAlive = false
	end)

	local function refreshStatus()
		local now = os.clock()
		local text, color
		if chatState.thinkingSince and now - chatState.thinkingSince > THINKING_TIMEOUT then
			chatState.thinkingSince = nil
		end
		if not running then
			text, color = "Desconectado — clique em Conectar no painel AI Game Builder", STATUS_COLORS.offline
		elseif not chatSessionId then
			text, color = "Aguardando o servidor — abra o Claude Code (npm.cmd run chat)", STATUS_COLORS.thinking
		elseif now - chatState.lastCommandAt < WORK_WINDOW and chatState.lastCommandAt > 0 then
			local since = if chatState.thinkingSince then math.floor(now - chatState.thinkingSince) else nil
			text = ("Trabalhando: %s (%d ações%s)%s"):format(
				chatState.lastLabel,
				chatState.commands,
				if since then (" · %d s"):format(since) else "",
				if chatState.lastOrigin then " · " .. chatState.lastOrigin else ""
			)
			color = STATUS_COLORS.working
		elseif chatState.thinkingSince then
			text = "Claude pensando" .. string.rep(".", 1 + math.floor(now * 2) % 3)
			color = STATUS_COLORS.thinking
		elseif chatState.lastReplyAt > 0 and now - chatState.lastReplyAt < 4 then
			text, color = "Respondeu", STATUS_COLORS.ready
		else
			text, color = "Pronto", STATUS_COLORS.ready
		end
		statusLabel.Text = text
		statusDot.BackgroundColor3 = color
	end

	chatNote = function(commandType: string, origin: string?)
		if commandType == "chat_append" or commandType == "screenshot_check" then
			return
		end
		chatState.lastCommandAt = os.clock()
		chatState.lastLabel = COMMAND_LABELS[commandType] or ("executando " .. commandType)
		chatState.lastOrigin = origin
		chatState.commands += 1
	end

	task.spawn(function()
		while chatAlive do
			task.wait(0.5)
			refreshStatus()
		end
	end)

	---------------------------------------------------------------------
	-- Sessões do Claude (várias podem estar ligadas à ponte)
	---------------------------------------------------------------------
	local chatSessions: { { id: string, label: string, default: boolean } } = {}
	local chatTarget: string? = nil -- escolhida no seletor; nil = a padrão desta janela

	local function currentTarget(): { id: string, label: string, default: boolean }?
		if chatTarget then
			for _, entry in chatSessions do
				if entry.id == chatTarget then
					return entry
				end
			end
		end
		for _, entry in chatSessions do
			if entry.default then
				return entry
			end
		end
		return chatSessions[1]
	end

	local function refreshTarget()
		local visible = #chatSessions > 1
		targetButton.Visible = visible
		local target = currentTarget()
		targetButton.Text = if target then "Para: " .. target.label .. " ▾" else ""
		statusLabel.Size = if visible
			then UDim2.new(1, -(34 + targetButton.AbsoluteSize.X + 8), 1, 0)
			else UDim2.new(1, -34, 1, 0)
	end
	targetButton:GetPropertyChangedSignal("AbsoluteSize"):Connect(refreshTarget)

	local function fetchSessions()
		if not chatSessionId then
			chatSessions = {}
			refreshTarget()
			return
		end
		local response = request("GET", "/chat/sessions?session=" .. HttpService:UrlEncode(chatSessionId))
		if response and response.StatusCode == 200 then
			local body = decodeBody(response)
			if type(body.sessions) == "table" then
				local list = {}
				for _, entry in body.sessions do
					if type(entry) == "table" and type(entry.id) == "string" and type(entry.label) == "string" then
						table.insert(
							list,
							{ id = entry.id, label = string.sub(entry.label, 1, 40), default = entry.default == true }
						)
					end
				end
				chatSessions = list
			end
		end
		refreshTarget()
	end

	targetButton.MouseButton1Click:Connect(function()
		if #chatSessions < 2 then
			return
		end
		local current = currentTarget()
		local index = 1
		for i, entry in chatSessions do
			if current and entry.id == current.id then
				index = i
			end
		end
		local nextEntry = chatSessions[index % #chatSessions + 1]
		chatTarget = nextEntry.id
		refreshTarget()
		addSystem("Mensagens agora vão para: " .. nextEntry.label)
	end)

	task.spawn(function()
		local ticks = 0
		while chatAlive do
			if ticks % 10 == 0 and chatWidget.Enabled then
				pcall(fetchSessions)
			end
			ticks += 1
			task.wait(0.5)
		end
	end)

	---------------------------------------------------------------------
	-- Envio
	---------------------------------------------------------------------
	local function postChat(body: any): (boolean, string?)
		-- Mensagens vão para a sessão escolhida no seletor (vereditos e avisos já dizem a sua).
		if body.target == nil and chatTarget then
			body.target = chatTarget
		end
		if not chatSessionId then
			if not running then
				return false, "O plugin está desconectado: clique em Conectar no painel AI Game Builder."
			end
			return false,
				"Ainda sem servidor: abra o Claude Code (npm.cmd run chat) e espere o painel AI Game Builder mostrar Conectado."
		end
		local response, err = request("POST", "/chat?session=" .. HttpService:UrlEncode(chatSessionId), body)
		if not response then
			return false, "Falha de rede: " .. tostring(err)
		end
		local decoded = decodeBody(response)
		if response.StatusCode == 200 and decoded.ok == true then
			return true, nil
		end
		if response.StatusCode == 200 then
			return false, tostring(decoded.error or "o servidor recusou a mensagem")
		elseif response.StatusCode == 409 then
			return false, "A sessão do Studio expirou: reconecte no painel principal."
		elseif response.StatusCode == 503 or response.StatusCode == 404 then
			return false, "O servidor não tem o chat: atualize o roblox-ai-game-builder (npm run build)."
		end
		return false, ("Erro do servidor (HTTP %d): %s"):format(response.StatusCode, tostring(decoded.error or ""))
	end

	-- Detalhes de um objeto selecionado: classe, tamanho, posição, filhos e, em scripts, o começo do código.
	local function describeSelected(inst: Instance): any
		local function vec(v: Vector3): { number }
			return { round(v.X, 1), round(v.Y, 1), round(v.Z, 1) }
		end
		local item: any = { path = pathOf(inst), class = inst.ClassName, children = #inst:GetChildren() }
		if inst:IsA("BasePart") then
			item.size = vec(inst.Size)
			item.position = vec(inst.Position)
		elseif inst:IsA("Model") then
			local ok, cframe, size = pcall(function()
				return (inst :: Model):GetBoundingBox()
			end)
			if ok and typeof(cframe) == "CFrame" and typeof(size) == "Vector3" then
				item.size = vec(size)
				item.position = vec(cframe.Position)
			end
		elseif inst:IsA("LuaSourceContainer") then
			local ok, source = pcall(function()
				return (inst :: any).Source
			end)
			if ok and type(source) == "string" then
				local _, breaks = string.gsub(source, "\n", "")
				item.lines = breaks + 1
				local preview = {}
				for line in string.gmatch(source, "[^\n]+") do
					local trimmed = string.match(line, "^%s*(.-)%s*$")
					if trimmed ~= "" and string.sub(trimmed, 1, 2) ~= "--" then
						table.insert(preview, trimmed)
						if #preview >= 2 then
							break
						end
					end
				end
				item.preview = string.sub(table.concat(preview, " "), 1, 160)
			end
		end
		return item
	end

	-- Alterações (gravações do Ctrl+Z) feitas pelo Claude desde a última resposta: viram o "Desfazer esta resposta".
	local turnStart = aiHistory.count
	-- Até onde cada sessão (pelo rótulo) já teve as alterações contadas numa resposta.
	local replyCursor: { [string]: number } = {}
	local lastReplyFromId: string? = nil

	local sendMessage: (string) -> ()
	local undoLastReply: () -> ()
	local lastReplyChanges: { string } = {}

	local function addSlashHelp()
		addSystem(
			"Comandos: /testar [o quê], /print, /mapa [descrição], /desfazer (a última resposta), /limpar (o histórico daqui), /som (liga/desliga o aviso sonoro), /ajuda"
		)
	end

	-- Comandos com "/": alguns são locais (limpar, desfazer, som), os outros viram um pedido pronto para o Claude.
	local function slashCommand(text: string): string?
		local command, rest = string.match(text, "^/(%S+)%s*(.*)$")
		if not command then
			return text
		end
		command = string.lower(command)
		if command == "ajuda" or command == "help" then
			addSlashHelp()
			return nil
		elseif command == "limpar" then
			clearChat()
			return nil
		elseif command == "desfazer" then
			undoLastReply()
			return nil
		elseif command == "som" then
			local enabled = plugin:GetSetting("RAGB_ChatSound") == false
			plugin:SetSetting("RAGB_ChatSound", enabled)
			addSystem(if enabled then "Aviso sonoro de resposta: ligado." else "Aviso sonoro de resposta: desligado.")
			return nil
		elseif command == "testar" then
			return "Teste o jogo"
				.. (if rest ~= "" then " (" .. rest .. ")" else "")
				.. ": rode studio_run_playtest com explore true (e scenario all se houver testes salvos), me mostre os prints e diga o que funcionou e o que deu errado."
		elseif command == "print" then
			return "Tire um print da minha tela agora (studio_view mode screen) e descreva o que você vê."
		elseif command == "mapa" then
			return "Crie ou amplie o mapa seguindo o fluxo do comando /mapa (studio_help cidade)"
				.. (if rest ~= "" then ": " .. rest else "; pergunte o que eu quero antes de construir.")
		end
		return text -- comando desconhecido: vai como texto (pode ser para o Claude)
	end

	sendMessage = function(raw: string)
		local text = string.gsub(raw, "^%s+", "")
		text = string.gsub(text, "%s+$", "")
		if text == "" then
			return
		end
		if string.sub(text, 1, 1) == "/" then
			local expanded = slashCommand(text)
			if not expanded then
				return
			end
			text = expanded
		end
		local selection = nil
		if includeSelection then
			selection = {}
			for index, inst in Selection:Get() do
				if index > 10 then
					break
				end
				table.insert(selection, describeSelected(inst))
			end
			if #selection == 0 then
				selection = nil
			end
		end
		turnStart = aiHistory.count
		addMessage("user", text)
		table.insert(sentHistory, text)
		sentCursor = #sentHistory + 1
		local sentAt = os.clock()
		chatState.sentAt = sentAt
		chatState.commands = 0
		chatState.thinkingSince = sentAt
		refreshStatus()
		task.spawn(function()
			local ok, problem = postChat({ kind = "message", text = text, selection = selection })
			if not ok then
				chatState.thinkingSince = nil
				addSystem(problem or "Não foi possível enviar.")
				refreshStatus()
				return
			end
			task.wait(CHAT_REPLY_HINT_SECONDS)
			if chatState.sentAt == sentAt and chatState.lastReplyAt < sentAt and chatState.commands == 0 then
				addSystem(
					"Ainda sem resposta. O Claude Code foi aberto com `npm.cmd run chat`? Ele precisa ficar aberto no terminal."
				)
			end
		end)
	end

	local function sendInput()
		local text = chatInput.Text
		chatInput.Text = ""
		sendMessage(text)
	end

	-- Imagem de referência: o usuário escolhe um PNG/JPEG; vai para .roblox-ai/references e o Claude recebe o caminho.
	local MAX_IMAGE_BYTES = 8 * 1024 * 1024
	local B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
	local function base64Encode(data: string): string
		local okService, encoded = pcall(function()
			local EncodingService = game:GetService("EncodingService") :: any
			return buffer.tostring(EncodingService:Base64Encode(buffer.fromstring(data)))
		end)
		if okService and type(encoded) == "string" then
			return encoded
		end
		local chars = {}
		for i = 1, 64 do
			chars[i - 1] = string.sub(B64, i, i)
		end
		local out = table.create(math.ceil(#data / 3))
		for i = 1, #data, 3 do
			local a, b, c = string.byte(data, i, i + 2)
			local n = a * 65536 + (b or 0) * 256 + (c or 0)
			out[#out + 1] = chars[bit32.rshift(n, 18)]
				.. chars[bit32.band(bit32.rshift(n, 12), 63)]
				.. (if b then chars[bit32.band(bit32.rshift(n, 6), 63)] else "=")
				.. (if c then chars[bit32.band(n, 63)] else "=")
			if i % 300000 == 1 then
				task.wait() -- não trava o Studio em imagens grandes
			end
		end
		return table.concat(out)
	end

	local attaching = false
	local function attachImage()
		if attaching then
			return
		end
		attaching = true
		imageButton.Text = "Abrindo…"
		local okPrompt, file = pcall(function()
			return game:GetService("StudioService"):PromptImportFile({ "png", "jpg", "jpeg" })
		end)
		imageButton.Text = "📎 Imagem"
		attaching = false
		if not okPrompt then
			addSystem("Não consegui abrir o seletor de arquivos: " .. tostring(file))
			return
		end
		if not file then
			return -- cancelado
		end
		local size = tonumber((file :: any).Size) or 0
		if size > MAX_IMAGE_BYTES then
			addSystem(("Imagem grande demais (%.1f MB; o máximo é 8 MB)."):format(size / 1048576))
			return
		end
		local okRead, bytes = pcall(function()
			return (file :: any):GetBinaryContents()
		end)
		if not okRead or type(bytes) ~= "string" then
			addSystem("Não consegui ler a imagem: " .. tostring(bytes))
			return
		end
		local caption = string.match(chatInput.Text, "^%s*(.-)%s*$") or ""
		chatInput.Text = ""
		local name = tostring((file :: any).Name)
		addMessage("user", "📎 " .. name .. (if caption ~= "" then "\n" .. caption else ""))
		turnStart = aiHistory.count
		chatState.sentAt = os.clock()
		chatState.commands = 0
		chatState.thinkingSince = chatState.sentAt
		task.spawn(function()
			local ok, problem =
				postChat({ kind = "attachment", name = name, data = base64Encode(bytes), text = caption })
			if ok then
				addSystem("Imagem enviada: salva em .roblox-ai/references para o Claude ver e replicar.")
			else
				chatState.thinkingSince = nil
				addSystem(problem or "Não foi possível enviar a imagem.")
			end
			refreshStatus()
		end)
	end
	imageButton.MouseButton1Click:Connect(attachImage)

	sendButton.MouseButton1Click:Connect(sendInput)
	clearButton.MouseButton1Click:Connect(clearChat)

	-- Enter envia; Shift+Enter quebra a linha (a caixa é multilinha, então o Enter chega como "\n" no texto).
	chatInput:GetPropertyChangedSignal("Text"):Connect(function()
		local text = chatInput.Text
		if
			string.sub(text, -1) == "\n"
			and not UserInputService:IsKeyDown(Enum.KeyCode.LeftShift)
			and not UserInputService:IsKeyDown(Enum.KeyCode.RightShift)
		then
			chatInput.Text = string.sub(text, 1, -2)
			sendInput()
		end
	end)

	-- ↑ / ↓ percorrem as mensagens enviadas.
	UserInputService.InputBegan:Connect(function(input)
		if not chatInput:IsFocused() or #sentHistory == 0 then
			return
		end
		local navigating = chatInput.Text == "" or chatInput.Text == sentHistory[sentCursor]
		if not navigating then
			return
		end
		if input.KeyCode == Enum.KeyCode.Up then
			sentCursor = math.max(1, sentCursor - 1)
			chatInput.Text = sentHistory[sentCursor]
			chatInput.CursorPosition = #chatInput.Text + 1
		elseif input.KeyCode == Enum.KeyCode.Down then
			sentCursor = math.min(#sentHistory + 1, sentCursor + 1)
			chatInput.Text = sentHistory[sentCursor] or ""
			chatInput.CursorPosition = #chatInput.Text + 1
		end
	end)

	-- Atalhos: mudam com o momento (jogo rodando, resposta que mudou o lugar).
	local TEST_TEXT =
		"Teste o jogo: rode studio_run_playtest com explore true, me mostre os prints e diga o que funcionou e o que deu errado."
	local function quickChips(): { { any } }
		if playtestActive then
			return {
				{
					"Print agora",
					"Tire um print do jogo agora (studio_play do com o passo shot) e descreva o que aparece.",
				},
				{
					"Ver interface",
					"Confira a interface do jogo agora (studio_play do com o passo ui) e diga o que está errado.",
				},
				{ "Parar o jogo", "Encerre o jogo (studio_play stop) e me diga o resultado." },
			}
		end
		local chips: { { any } } = {
			{ "Testar jogo", TEST_TEXT },
			{
				"Tirar print",
				"Tire um print da minha tela agora (studio_view mode screen) e descreva o que você vê.",
			},
			{ "Ver mapa", "Mostre o mapa de cima do meu lugar (studio_view mode map) e descreva o que existe." },
		}
		if #lastReplyChanges > 0 then
			table.insert(chips, 1, {
				"Testar de novo",
				"Teste de novo o que você acabou de mudar (studio_run_playtest com verificações, e scenario all se houver testes salvos) e me diga o resultado.",
			})
			table.insert(chips, {
				("↶ Desfazer resposta (%d)"):format(#lastReplyChanges),
				function()
					undoLastReply()
				end,
			})
		else
			table.insert(chips, { "Desfazer", "Desfaça a última alteração que você fez (studio_history undo)." })
		end
		return chips
	end

	local function refreshChips()
		for _, child in chipsRow:GetChildren() do
			if child:IsA("TextButton") then
				child:Destroy()
			end
		end
		for index, entry in quickChips() do
			local chip = makeButton(chipsRow, index, entry[1], 13)
			chip.Size = UDim2.new(0, 0, 0, 24)
			chip.AutomaticSize = Enum.AutomaticSize.X
			local chipPad = Instance.new("UIPadding")
			chipPad.PaddingLeft = UDim.new(0, 9)
			chipPad.PaddingRight = UDim.new(0, 9)
			chipPad.Parent = chip
			local action = entry[2]
			chip.MouseButton1Click:Connect(function()
				if type(action) == "function" then
					action()
				else
					sendMessage(action)
				end
			end)
		end
	end
	chatRefreshChips = function()
		task.defer(refreshChips)
	end
	refreshChips()

	-- Desfaz as alterações de uma resposta, da mais nova para a mais velha. Para se o topo do Ctrl+Z não for uma
	-- delas (o usuário mexeu depois) ou se o Claude já fez alterações mais novas.
	local function undoChanges(names: { string }): (number, string?)
		if RunService:IsRunning() then
			return 0, "pare a simulação antes de desfazer"
		end
		local pending = {}
		for _, name in names do
			if not aiHistory.undone[name] then
				table.insert(pending, name)
			end
		end
		if #pending == 0 then
			return 0, "essas alterações já foram desfeitas"
		end
		local newest = aiHistory.names[aiHistory.count]
		if newest and newest ~= pending[#pending] and not aiHistory.undone[newest] then
			return 0, "o Claude fez alterações mais novas: desfaça a resposta mais recente primeiro"
		end
		local done = 0
		for i = #pending, 1, -1 do
			local can, top = ChangeHistoryService:GetCanUndo()
			if not can or top ~= pending[i] then
				return done,
					("parei: a última alteração do Studio não é desta resposta (%s)"):format(
						if type(top) == "string" then '"' .. top .. '"' else "nada para desfazer"
					)
			end
			ChangeHistoryService:Undo()
			done += 1
		end
		return done, nil
	end

	local function runUndo(names: { string }, button: TextButton?, fromId: string?)
		local done, problem = undoChanges(names)
		if done > 0 then
			addSystem(("Desfeitas %d alteração(ões) da resposta do Claude."):format(done))
			task.spawn(function()
				postChat({
					kind = "note",
					target = fromId,
					text = ("O usuário desfez %d alteração(ões) da sua resposta pelo botão do chat (Ctrl+Z)."):format(
						done
					),
				})
			end)
		end
		if problem then
			addSystem("Desfazer: " .. problem)
		end
		if button and done > 0 then
			button.Text = ("Desfeito (%d)"):format(done)
			button.Active = false
			button.AutoButtonColor = false
		end
		if names == lastReplyChanges and done > 0 then
			lastReplyChanges = {}
			refreshChips()
		end
	end

	undoLastReply = function()
		if #lastReplyChanges == 0 then
			addSystem("A última resposta do Claude não mudou nada no lugar (nada para desfazer).")
			return
		end
		runUndo(lastReplyChanges, nil, lastReplyFromId)
	end

	-- Botão no balão da resposta: "Desfazer esta resposta (N)".
	local function attachUndo(bubble: Frame, names: { string }, fromId: string?)
		local undo = Instance.new("TextButton")
		undo.LayoutOrder = 1000
		undo.Size = UDim2.new(0, 0, 0, 16)
		undo.AutomaticSize = Enum.AutomaticSize.X
		undo.BackgroundTransparency = 1
		undo.BorderSizePixel = 0
		undo.Font = Enum.Font.SourceSansSemibold
		undo.TextSize = 12
		undo.Text = ("↶ Desfazer esta resposta (%d alteração(ões))"):format(#names)
		undo.Parent = bubble
		bind(undo, "TextColor3", "WarningText")
		undo.MouseButton1Click:Connect(function()
			if undo.Active then
				runUndo(names, undo, fromId)
			end
		end)
	end

	---------------------------------------------------------------------
	-- Avisos com o painel fechado
	---------------------------------------------------------------------
	local chatFocused = false
	pcall(function()
		chatWidget.WindowFocused:Connect(function()
			chatFocused = true
			chatWidget.Title = "AI Chat"
		end)
		chatWidget.WindowFocusReleased:Connect(function()
			chatFocused = false
		end)
	end)

	-- Aviso sonoro curto quando a resposta chega com o painel fechado ou sem foco (/som desliga).
	local function ping()
		if plugin:GetSetting("RAGB_ChatSound") == false then
			return
		end
		pcall(function()
			local sound = Instance.new("Sound")
			sound.SoundId = "rbxasset://sounds/electronicpingshort.wav"
			sound.Volume = 0.4
			game:GetService("SoundService"):PlayLocalSound(sound)
			task.delay(3, function()
				sound:Destroy()
			end)
		end)
	end

	local function notifyArrival()
		if chatWidget.Enabled then
			if not chatFocused then
				chatWidget.Title = "AI Chat • nova resposta"
				ping()
			end
			return
		end
		ping()
		if autoOpen then
			chatWidget.Enabled = true
			return
		end
		chatWidget.Title = "AI Chat •"
		chatToolbarButton:SetActive(true)
	end
	chatWidget:GetPropertyChangedSignal("Enabled"):Connect(function()
		if chatWidget.Enabled then
			chatWidget.Title = "AI Chat"
		end
		chatToolbarButton:SetActive(chatWidget.Enabled)
	end)

	---------------------------------------------------------------------
	-- Pedido de permissão (Permitir / Negar)
	---------------------------------------------------------------------
	local function addPermission(p: any)
		chatWidget.Enabled = true
		local preview = string.sub(tostring(p.preview or ""), 1, 600)
		local from = if type(p.from) == "string" and #chatSessions > 1
			then " (" .. string.sub(p.from, 1, 40) .. ")"
			else ""
		local fromId = if type(p.fromId) == "string" then p.fromId else nil
		local body = ("O Claude%s quer usar %s:\n%s%s"):format(
			from,
			string.sub(tostring(p.tool or "?"), 1, 80),
			string.sub(tostring(p.description or ""), 1, 400),
			if preview ~= "" then "\n" .. preview else ""
		)
		local _, bubble, text = buildRow("permission", body, nil, os.date("%H:%M"))
		if not bubble then
			return
		end
		local requestId = tostring(p.requestId or "")
		local row = Instance.new("Frame")
		row.LayoutOrder = 2
		row.Size = UDim2.new(1, 0, 0, 28)
		row.BackgroundTransparency = 1
		row.Parent = bubble
		-- A largura do balão vem do texto; a linha de botões precisa de um mínimo.
		local minWidth = Instance.new("UISizeConstraint")
		minWidth.MinSize = Vector2.new(190, 0)
		minWidth.Parent = bubble
		local function decide(behavior: string, label: string)
			for _, child in row:GetChildren() do
				if child:IsA("TextButton") then
					child.Active = false
					child.AutoButtonColor = false
				end
			end
			task.spawn(function()
				local ok, problem =
					postChat({ kind = "verdict", requestId = requestId, behavior = behavior, target = fromId })
				text.Text ..= if ok
					then "\n→ " .. label
					else "\n→ não foi possível responder: " .. tostring(problem)
			end)
		end
		local allow = makeButton(row, 1, "Permitir", 15)
		allow.Size = UDim2.new(0.5, -3, 1, 0)
		unbind(allow, "BackgroundColor3")
		unbind(allow, "TextColor3")
		allow.BackgroundColor3 = Color3.fromRGB(50, 130, 60)
		allow.TextColor3 = Color3.new(1, 1, 1)
		allow.MouseButton1Click:Connect(function()
			decide("allow", "Permitido")
		end)
		local deny = makeButton(row, 2, "Negar", 15)
		deny.Position = UDim2.new(0.5, 3, 0, 0)
		deny.Size = UDim2.new(0.5, -3, 1, 0)
		unbind(deny, "BackgroundColor3")
		unbind(deny, "TextColor3")
		deny.BackgroundColor3 = Color3.fromRGB(160, 60, 60)
		deny.TextColor3 = Color3.new(1, 1, 1)
		deny.MouseButton1Click:Connect(function()
			decide("deny", "Negado")
		end)
		scrollToEnd()
	end

	handlers.chat_append = function(p)
		if p.kind == "claude" then
			chatState.lastReplyAt = os.clock()
			chatState.thinkingSince = nil
			local from = if type(p.from) == "string" and p.from ~= "" then string.sub(p.from, 1, 40) else nil
			local fromId = if type(p.fromId) == "string" then p.fromId else nil
			local bubble = addMessage(
				"claude",
				tostring(p.text or ""),
				if type(p.rich) == "string" then p.rich else nil,
				nil,
				nil,
				if type(p.blocks) == "table" then p.blocks else nil,
				if #chatSessions > 1 then from else nil
			)
			-- As alterações desta sessão feitas desde a mensagem (ou desde a resposta anterior dela) são desta resposta.
			local key = from or ""
			local start = math.max(turnStart, replyCursor[key] or 0)
			local changes = {}
			for index = start + 1, aiHistory.count do
				local name = aiHistory.names[index]
				if name and (from == nil or aiHistory.origins[index] == from) then
					table.insert(changes, name)
				end
			end
			replyCursor[key] = aiHistory.count
			lastReplyChanges = changes
			lastReplyFromId = fromId
			if bubble and #changes > 0 then
				attachUndo(bubble, changes, fromId)
			end
			refreshChips()
			notifyArrival()
			refreshStatus()
		elseif p.kind == "permission" then
			chatState.lastReplyAt = os.clock()
			addPermission(p)
		else
			error("chat_append: kind desconhecido")
		end
		return { ok = true }
	end

	---------------------------------------------------------------------
	-- Histórico salvo e boas-vindas
	---------------------------------------------------------------------
	local okHistory, saved = pcall(function()
		local raw = plugin:GetSetting("RAGB_ChatHistory")
		return if type(raw) == "string" then HttpService:JSONDecode(raw) else nil
	end)
	if okHistory and type(saved) == "table" then
		for _, entry in saved do
			if
				type(entry) == "table"
				and (entry.kind == "user" or entry.kind == "claude")
				and type(entry.text) == "string"
			then
				table.insert(history, entry)
				addMessage(
					entry.kind,
					entry.text,
					if type(entry.rich) == "string" then entry.rich else nil,
					entry.time,
					true,
					nil,
					if type(entry.from) == "string" then entry.from else nil
				)
				if entry.kind == "user" then
					table.insert(sentHistory, entry.text)
				end
			end
		end
		sentCursor = #sentHistory + 1
	end
	if #history == 0 then
		addSystem(
			"Chat do AI Game Builder. Abra o Claude Code com `npm.cmd run chat` e escreva aqui. /ajuda lista os comandos."
		)
	end
	layoutScroll()
	refreshStatus()

	chatToolbarButton.Click:Connect(function()
		chatWidget.Enabled = not chatWidget.Enabled
	end)
end -- chat

connectButton.Click:Connect(function()
	setConnected(not running)
end)
panelButton.Click:Connect(function()
	widget.Enabled = not widget.Enabled
end)

plugin.Unloading:Connect(function()
	running = false
	loopToken += 1
end)

refreshUi()
-- Só reconecta automaticamente no Studio de edição (não nos DataModels de teste Play/Run).
if plugin:GetSetting("RAGB_AutoConnect") and RunService:IsEdit() then
	setConnected(true)
end
