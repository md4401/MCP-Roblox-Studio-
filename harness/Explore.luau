--[[
	Teste automático do jogo (studio_run_playtest com explore = true).
	Roda no servidor do playtest, depois das verificações da IA. O jogador visita alvos (peças com as tags dos kits e
	ProximityPrompts), age em cada um e o relatório mostra o que mudou. Cada passo vira uma marca na linha do tempo,
	que o servidor MCP cruza com os prints.

	Experimental: andar, apertar prompts, equipar/usar ferramentas e apontar a câmera dependem de APIs do Roblox
	que variam por jogo; o resultado diz o que não funcionou em vez de esconder.
]]

local CollectionService = game:GetService("CollectionService")

-- tag -> o que fazer: "toque" (ir até a peça), "prompt" (apertar o ProximityPrompt) ou "ferramenta" (equipar e usar).
local TAGS = {
	Checkpoint = "toque",
	ObjetivoMissao = "toque",
	PontoDeVenda = "toque",
	SpawnRoubo = "toque",
	Coletavel = "toque",
	OvoPet = "prompt",
	NPCDialogo = "prompt",
	Recurso = "ferramenta",
	Inimigo = "ferramenta",
}

-- Ordem fixa das famílias (o dicionário TAGS não tem ordem garantida: o mesmo lugar daria visitas diferentes).
local TAG_ORDER = {
	"Checkpoint",
	"ObjetivoMissao",
	"PontoDeVenda",
	"SpawnRoubo",
	"Coletavel",
	"OvoPet",
	"NPCDialogo",
	"Recurso",
	"Inimigo",
}

local MAX_TARGETS = 10
local MAX_PER_KEY = 2
local DWELL = 1.5 -- pausa em cada alvo: é a "janela" para o print
local MAX_PROMPTS_SCAN = 60

local function positionOf(inst: Instance): Vector3?
	if inst:IsA("BasePart") then
		return inst.Position
	elseif inst:IsA("Model") then
		return inst:GetPivot().Position
	elseif inst:IsA("Attachment") then
		return inst.WorldPosition
	end
	return nil
end

local function describeValue(value: any): string?
	local kind = type(value)
	if kind == "number" or kind == "string" or kind == "boolean" then
		return tostring(value)
	end
	return nil
end

return function(ctx)
	local player = ctx.player

	local function root(): BasePart?
		local current = player.Character
		return current and current:FindFirstChild("HumanoidRootPart") :: BasePart?
	end

	-- Estado do jogador (placar, atributos, vida) para mostrar o que cada passo mudou.
	local function snapshot(): { [string]: string }
		local data = {}
		local leaderstats = player:FindFirstChild("leaderstats")
		if leaderstats then
			for _, value in leaderstats:GetChildren() do
				if value:IsA("ValueBase") then
					data["placar " .. value.Name] = tostring((value :: any).Value)
				end
			end
		end
		for name, value in player:GetAttributes() do
			local text = describeValue(value)
			if text and not string.find(name, "^_") then
				data["@" .. name] = text
			end
		end
		local humanoid = player.Character and player.Character:FindFirstChildOfClass("Humanoid")
		if humanoid then
			data["vida"] = tostring(math.floor(humanoid.Health))
		end
		return data
	end

	local function diff(before: { [string]: string }, after: { [string]: string }): { string }
		local out = {}
		for key, value in after do
			if before[key] ~= value then
				table.insert(out, ("%s %s→%s"):format(key, before[key] or "-", value))
			end
		end
		table.sort(out)
		while #out > 4 do
			table.remove(out)
		end
		return out
	end

	-- ------------------------------------------------------------ descoberta de alvos
	local found = {}
	local seen = {}

	local function seenAbove(inst: Instance): boolean
		local current = inst.Parent
		while current and current ~= workspace do
			if seen[current] then
				return true
			end
			current = current.Parent
		end
		return false
	end

	local function add(key: string, kind: string, inst: Instance): boolean
		if seen[inst] or seenAbove(inst) or not inst:IsDescendantOf(workspace) then
			return false
		end
		local position = positionOf(inst)
		if not position then
			return false
		end
		seen[inst] = true
		table.insert(found, { key = key, name = inst.Name, kind = kind, instance = inst, position = position })
		return true
	end

	for _, tag in TAG_ORDER do
		for _, inst in CollectionService:GetTagged(tag) do
			add(tag .. "|" .. (string.gsub(inst.Name, "%d+$", "")), TAGS[tag], inst)
		end
	end
	local accepted = 0
	for _, descendant in workspace:GetDescendants() do
		if descendant:IsA("ProximityPrompt") and descendant.Enabled and descendant.Parent then
			-- Conta só os prompts aceitos: repetidos (já vistos por uma tag) não gastam o limite.
			if add("prompt|" .. (string.gsub(descendant.Parent.Name, "%d+$", "")), "prompt", descendant.Parent) then
				accepted += 1
				if accepted >= MAX_PROMPTS_SCAN then
					break
				end
			end
		end
	end
	-- Um alvo cujo ancestral também virou alvo (filho marcado antes do pai) seria visitado duas vezes.
	for i = #found, 1, -1 do
		if seenAbove(found[i].instance) then
			table.remove(found, i)
		end
	end

	-- No máximo MAX_PER_KEY de cada família (senão 30 coletáveis iguais ocupam todo o teste), do mais perto para o mais longe.
	local start = root()
	local origin = if start then start.Position else Vector3.zero
	table.sort(found, function(a, b)
		return (a.position - origin).Magnitude < (b.position - origin).Magnitude
	end)
	local perKey = {}
	local picked = {}
	for _, target in found do
		perKey[target.key] = (perKey[target.key] or 0) + 1
		if perKey[target.key] <= MAX_PER_KEY and #picked < MAX_TARGETS then
			table.insert(picked, target)
		end
	end
	-- Ordem de visita: vizinho mais próximo a partir do ponto de partida.
	local route = {}
	local here = origin
	while #picked > 0 do
		local bestIndex, bestDistance = 1, math.huge
		for i, target in picked do
			local distance = (target.position - here).Magnitude
			if distance < bestDistance then
				bestIndex, bestDistance = i, distance
			end
		end
		local target = table.remove(picked, bestIndex)
		table.insert(route, target)
		here = target.position
	end

	ctx.log(("exploração: %d alvo(s) encontrados, visitando %d"):format(#found, #route))
	if #route == 0 then
		ctx.log("nenhum alvo (peças com as tags dos kits ou ProximityPrompts habilitados) encontrado no Workspace")
		ctx.report("explore", { visited = 0, total = 0, targets = {} })
		return
	end

	-- ------------------------------------------------------------ visita
	local results = {}
	local reachedCount, promptsTotal, promptsOk = 0, 0, 0
	local errorsAtStart = ctx.errorCount()
	local skipped = 0

	for index, target in route do
		if ctx.timeLeft() < DWELL + 4 then
			skipped = #route - index + 1
			break
		end
		local result = { name = target.name, kind = target.kind }
		ctx.mark(("indo até %s (%s)"):format(target.name, target.kind))
		local before = snapshot()
		local errorsBefore = ctx.errorCount()

		-- Chegar: andando; se não der, teletransporta para perto e anota. A caminhada nunca passa do tempo que sobra
		-- (o fallback do Runner pode somar mais alguns segundos, por isso a folga).
		local walkBudget = math.clamp(ctx.timeLeft() - DWELL - 6, 1, 8)
		local reached = ctx.moveTo(target.instance, walkBudget)
		if not reached then
			local ok = pcall(ctx.teleport, target.position + Vector3.new(0, 4, 0))
			result.note = if ok
				then "não chegou andando (obstáculo ou longe); foi teletransportado"
				else "não foi possível chegar"
			reached = ok
		end
		result.reached = reached
		if reached then
			reachedCount += 1
		end

		-- Câmera olhando para o alvo, para o print mostrar o que importa.
		local rootPart = root()
		if rootPart then
			local back = rootPart.Position - target.position
			back = if back.Magnitude < 1 then Vector3.new(1, 0, 1) else back.Unit
			ctx.act(
				"camera",
				{ position = target.position + back * 14 + Vector3.new(0, 6, 0), lookAt = target.position },
				3
			)
		end

		-- Agir (só se ainda houver tempo para a ação e a pausa do print).
		local note = nil
		if reached and ctx.timeLeft() < DWELL + 2 then
			note = "sem tempo para agir"
		elseif reached then
			if target.kind == "prompt" then
				promptsTotal += 1
				local triggered, detail = ctx.prompt(target.instance)
				result.acted = triggered
				if triggered then
					promptsOk += 1
				else
					note = detail
				end
			elseif target.kind == "ferramenta" then
				if ctx.equip() then
					local anyOk, lastDetail = false, nil
					for _ = 1, 3 do
						if ctx.timeLeft() < DWELL + 1 then
							break
						end
						local ok, detail = ctx.act("activate", nil, 3)
						anyOk = anyOk or ok
						lastDetail = detail
						ctx.wait(0.4)
					end
					result.acted = anyOk
					if not anyOk then
						note = lastDetail
					end
				else
					result.acted = false
					note = "nenhuma Tool na mochila para usar aqui"
				end
			else
				pcall(ctx.touch, target.instance)
			end
		end

		-- Print do alvo na hora certa (com a câmera apontada e depois da ação), quando o teste pode pedir prints.
		if ctx.shotsEnabled and ctx.shotsEnabled() and ctx.timeLeft() > 3 then
			ctx.wait(0.4)
			ctx.shot(target.name)
		end

		ctx.wait(math.clamp(ctx.timeLeft() - 0.5, 0, DWELL))
		result.changes = diff(before, snapshot())
		local newErrors = ctx.errorCount() - errorsBefore
		if newErrors > 0 then
			note = ((note and (note .. "; ")) or "") .. ("%d erro(s) novo(s)"):format(newErrors)
		end
		if note then
			result.note = if result.note then result.note .. "; " .. note else note
		end
		table.insert(results, result)
		ctx.mark(("fim: %s"):format(target.name))
	end

	ctx.act("camera", { reset = true }, 2)
	ctx.report("explore", { visited = reachedCount, total = #route, targets = results })
	if skipped > 0 then
		ctx.log(("exploração: faltou tempo para %d alvo(s); aumente durationSeconds"):format(skipped))
	end
	ctx.check(
		"exploração: sem erros novos",
		ctx.errorCount() == errorsAtStart,
		("%d erro(s) durante a exploração"):format(ctx.errorCount() - errorsAtStart)
	)
	local attempted = #route - skipped
	ctx.check(
		("exploração: chegou a %d de %d alvos"):format(reachedCount, attempted),
		attempted > 0 and reachedCount >= attempted,
		if attempted == 0 then "nenhum alvo visitado: aumente durationSeconds" else nil
	)
	if promptsTotal > 0 then
		ctx.check(
			("exploração: prompts disparados %d de %d"):format(promptsOk, promptsTotal),
			promptsOk == promptsTotal,
			nil
		)
	end
end
