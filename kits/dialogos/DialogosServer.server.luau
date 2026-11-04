--[[
	Kit Diálogos — servidor: abre conversas por ProximityPrompt, valida cada escolha (nó atual da conversa,
	distância do NPC) e executa as ações. Recompensas de item e moedas valem uma vez por jogador.
]]

local CollectionService = game:GetService("CollectionService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerScriptService = game:GetService("ServerScriptService")

local PlayerData = require(ServerScriptService.Dados.PlayerData)
local Config = require(script.Parent.Config)
local shared = ReplicatedStorage:WaitForChild("Dialogos")
local Catalog = require(shared:WaitForChild("Dialogos"))
local openRemote = shared:WaitForChild("Abrir") :: RemoteEvent
local chooseRemote = shared:WaitForChild("Escolher") :: RemoteEvent
local closeRemote = shared:WaitForChild("Fechar") :: RemoteEvent

PlayerData.RegisterDefault(Config.DATA_KEY, {})

local function optionalModule(folderName: string, moduleName: string): any
	local folder = ServerScriptService:FindFirstChild(folderName)
	local module = folder and folder:FindFirstChild(moduleName)
	return if module then require(module) else nil
end
local Quests = optionalModule("Missoes", "Quests")
local Inventory = optionalModule("Inventario", "Inventory")
local Currency = optionalModule("Moedas", "Currency")

type Session = { dialogId: string, nodeId: string, anchor: BasePart }
local sessions: { [Player]: Session } = {}

local function anchorOf(npc: Instance): BasePart?
	if npc:IsA("BasePart") then
		return npc
	elseif npc:IsA("Model") then
		return npc.PrimaryPart or npc:FindFirstChild("HumanoidRootPart") or npc:FindFirstChildWhichIsA("BasePart")
	end
	return nil
end

local function close(player: Player, message: string?)
	sessions[player] = nil
	closeRemote:FireClient(player, message)
end

local function alreadyClaimed(player: Player, key: string): boolean
	if not PlayerData.IsLoaded(player) then
		return true -- sem dados carregados não dá para garantir "uma vez só"
	end
	return (PlayerData.Get(player, Config.DATA_KEY) or {})[key] == true
end

-- Só marca depois de entregar: se a entrega falhar (inventário cheio), o jogador pode tentar de novo.
local function markClaimed(player: Player, key: string)
	local done = table.clone(PlayerData.Get(player, Config.DATA_KEY) or {})
	done[key] = true
	PlayerData.Set(player, Config.DATA_KEY, done)
end

-- Quantidade de uma ação (item/moedas): inteiro >= 1 (0, negativo ou NaN no catálogo viraria erro dentro do remote).
local function amountOf(action: any): number
	local n = tonumber(action.n) or 1
	if n ~= n then
		return 1
	end
	return math.max(1, math.floor(n))
end

-- Executa a ação de uma opção; devolve uma mensagem opcional para mostrar ao fechar.
local function runAction(player: Player, action: any, rewardKey: string): string?
	if not action or action.type == "fim" then
		return nil
	elseif action.type == "missao" then
		if not Quests then
			warn("[Diálogos] ação 'missao' ignorada: instale o kit missoes")
			return nil
		end
		local _, message = Quests.Start(player, action.id)
		return message
	elseif action.type == "item" then
		if not Inventory then
			warn("[Diálogos] ação 'item' ignorada: instale o kit inventario")
			return nil
		end
		if alreadyClaimed(player, rewardKey) then
			return "Você já recebeu isso."
		end
		if Inventory.Add(player, action.id, amountOf(action)) then
			markClaimed(player, rewardKey)
			local item = Inventory.Item(action.id)
			return ("Você recebeu %s."):format(if item then item.name else action.id)
		end
		return "Seu inventário está cheio."
	elseif action.type == "moedas" then
		if not Currency then
			warn("[Diálogos] ação 'moedas' ignorada: instale o kit moedas")
			return nil
		end
		if alreadyClaimed(player, rewardKey) then
			return "Você já recebeu isso."
		end
		Currency.Add(player, amountOf(action))
		markClaimed(player, rewardKey)
		return ("Você recebeu %d moedas."):format(amountOf(action))
	end
	warn(("[Diálogos] ação desconhecida: %s"):format(tostring(action.type)))
	return nil
end

chooseRemote.OnServerEvent:Connect(function(player: Player, dialogId: unknown, nodeId: unknown, index: unknown)
	local session = sessions[player]
	if not session or session.dialogId ~= dialogId or session.nodeId ~= nodeId then
		return -- escolha fora da conversa atual (pular nós não é permitido)
	end
	if type(index) ~= "number" or index % 1 ~= 0 then
		return
	end
	local node = Catalog[session.dialogId].nodes[session.nodeId]
	local option = node and node.options[index]
	if not option then
		return
	end
	local root = player.Character and player.Character:FindFirstChild("HumanoidRootPart")
	if not root or (root.Position - session.anchor.Position).Magnitude > Config.MAX_DISTANCE then
		close(player, "Você se afastou.")
		return
	end
	-- Com option.id a recompensa fica ligada à opção (reordenar as opções no catálogo não a libera de novo).
	local rewardKey = if type(option.id) == "string" and option.id ~= ""
		then ("%s:%s"):format(session.dialogId, option.id)
		else ("%s:%s:%d"):format(session.dialogId, session.nodeId, index)
	local message = runAction(player, option.action, rewardKey)
	if option.next and Catalog[session.dialogId].nodes[option.next] then
		session.nodeId = option.next
		openRemote:FireClient(player, session.dialogId, session.nodeId, message)
	else
		close(player, message)
	end
end)

closeRemote.OnServerEvent:Connect(function(player: Player)
	sessions[player] = nil
end)

local function setupNpc(npc: Instance)
	-- Só objetos no Workspace (cópias em snapshots/ServerStorage mantêm as tags e devem ser ignoradas).
	if not npc:IsDescendantOf(workspace) then
		return
	end
	local dialogId = npc:GetAttribute("Dialogo")
	local dialog = if type(dialogId) == "string" then Catalog[dialogId] else nil
	local anchor = anchorOf(npc)
	if not dialog or not anchor or not dialog.nodes[dialog.start] then
		warn(("[Diálogos] %s precisa do atributo Dialogo com um id válido e de uma peça"):format(npc:GetFullName()))
		return
	end
	local prompt = anchor:FindFirstChildOfClass("ProximityPrompt")
	if not prompt then
		prompt = Instance.new("ProximityPrompt")
		prompt.Parent = anchor
	end
	prompt.ActionText = "Conversar"
	prompt.ObjectText = dialog.npc
	prompt.RequiresLineOfSight = false
	prompt.Triggered:Connect(function(player)
		sessions[player] = { dialogId = dialogId :: string, nodeId = dialog.start, anchor = anchor :: BasePart }
		openRemote:FireClient(player, dialogId, dialog.start)
	end)
end

for _, npc in CollectionService:GetTagged(Config.TAG) do
	setupNpc(npc)
end
CollectionService:GetInstanceAddedSignal(Config.TAG):Connect(setupNpc)

Players.PlayerRemoving:Connect(function(player)
	sessions[player] = nil
end)

-- Quem se afasta do NPC sai da conversa (antes, a caixa ficava aberta até escolher uma opção).
task.spawn(function()
	while true do
		task.wait(1)
		for player, session in sessions do
			local root = player.Character and player.Character:FindFirstChild("HumanoidRootPart") :: BasePart?
			if
				not root
				or not session.anchor.Parent
				or (root.Position - session.anchor.Position).Magnitude > Config.MAX_DISTANCE
			then
				close(player, "Você se afastou.")
			end
		end
	end
end)
