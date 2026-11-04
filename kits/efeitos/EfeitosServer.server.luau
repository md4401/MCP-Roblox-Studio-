--[[
	Kit Efeitos — servidor: configuração replicada, auras e trilhas dos jogadores (atributos), clima inicial,
	ciclo de dia e noite e ligações automáticas com os outros kits instalados.
]]

local Lighting = game:GetService("Lighting")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerScriptService = game:GetService("ServerScriptService")

local Config = require(script.Parent.Config)
local pasta = ReplicatedStorage:WaitForChild("Efeitos")
local Efeitos = require(pasta:WaitForChild("Efeitos"))

local OURO = Color3.fromRGB(255, 214, 90)

-- O cliente lê estas configurações por atributos (o Config só existe no servidor).
pasta:SetAttribute("Qualidade", Config.QUALIDADE)
pasta:SetAttribute("MaxAtivos", Config.MAX_ATIVOS)
pasta:SetAttribute("DistanciaAnimacao", Config.DISTANCIA_ANIMACAO)
-- Padrões da configuração só valem se nada foi definido antes (studio_effect também grava estes atributos).
if Config.AURA_PADRAO ~= "" and pasta:GetAttribute("AuraPadrao") == nil then
	pasta:SetAttribute("AuraPadrao", Config.AURA_PADRAO)
end
if Config.TRILHA_PADRAO ~= "" and pasta:GetAttribute("TrilhaPadrao") == nil then
	pasta:SetAttribute("TrilhaPadrao", Config.TRILHA_PADRAO)
end
if Config.CLIMA_PADRAO ~= "" and pasta:GetAttribute("Clima") == nil then
	Efeitos.Clima(Config.CLIMA_PADRAO, Config.CLIMA_INTENSIDADE)
end

-- ---------------------------------------------------------------- aura e trilha dos jogadores

local function nomeValido(valor: any): string?
	if type(valor) == "string" and valor ~= "" then
		return valor
	end
	return nil
end

local function aplicar(jogador: Player)
	local personagem = jogador.Character
	if not personagem or not personagem:FindFirstChild("HumanoidRootPart") then
		return
	end
	local aura = nomeValido(jogador:GetAttribute("Aura")) or nomeValido(pasta:GetAttribute("AuraPadrao"))
	local trilha = nomeValido(jogador:GetAttribute("Trilha")) or nomeValido(pasta:GetAttribute("TrilhaPadrao"))
	Efeitos.Aura(personagem, aura)
	Efeitos.Trilha(personagem, trilha)
end

local function aoEntrar(jogador: Player)
	jogador.CharacterAdded:Connect(function(personagem)
		personagem:WaitForChild("HumanoidRootPart", 10)
		aplicar(jogador)
	end)
	jogador:GetAttributeChangedSignal("Aura"):Connect(function()
		aplicar(jogador)
	end)
	jogador:GetAttributeChangedSignal("Trilha"):Connect(function()
		aplicar(jogador)
	end)
	if jogador.Character then
		task.spawn(aplicar, jogador)
	end
end

Players.PlayerAdded:Connect(aoEntrar)
for _, jogador in Players:GetPlayers() do
	task.spawn(aoEntrar, jogador)
end

local function reaplicarTodos()
	for _, jogador in Players:GetPlayers() do
		aplicar(jogador)
	end
end
pasta:GetAttributeChangedSignal("AuraPadrao"):Connect(reaplicarTodos)
pasta:GetAttributeChangedSignal("TrilhaPadrao"):Connect(reaplicarTodos)

-- ---------------------------------------------------------------- ciclo de dia e noite

if Config.CICLO_DIA_MINUTOS > 0 then
	task.spawn(function()
		local horasPorSegundo = 24 / (Config.CICLO_DIA_MINUTOS * 60)
		while true do
			local passou = task.wait(0.5)
			Lighting.ClockTime = (Lighting.ClockTime + horasPorSegundo * passou) % 24
		end
	end)
end

-- ---------------------------------------------------------------- ligações com os outros kits

local function raizDe(jogador: any): BasePart?
	if typeof(jogador) ~= "Instance" or not jogador:IsA("Player") then
		return nil
	end
	local personagem = jogador.Character
	return personagem and personagem:FindFirstChild("HumanoidRootPart") :: BasePart?
end

local function ligar(nomePasta: string, nomeEvento: string, funcao: (...any) -> ())
	local dono = ServerScriptService:FindFirstChild(nomePasta)
	local evento = dono and dono:FindFirstChild(nomeEvento)
	if evento and evento:IsA("BindableEvent") then
		evento.Event:Connect(function(...)
			local ok, erro = pcall(funcao, ...)
			if not ok then
				warn("[Efeitos] ligação " .. nomePasta .. "/" .. nomeEvento .. ": " .. tostring(erro))
			end
		end)
	end
end

if Config.LIGACOES then
	ligar("Combate", "Abate", function(vitima: any)
		local raiz = typeof(vitima) == "Instance" and vitima:FindFirstChild("HumanoidRootPart")
		if raiz and raiz:IsA("BasePart") then
			-- Posição (não a peça): o inimigo some logo depois e o efeito precisa continuar.
			Efeitos.Tocar(Config.EFEITO_ABATE, raiz.Position)
		end
	end)

	ligar("Niveis", "SubiuDeNivel", function(jogador: any, nivel: any)
		local raiz = raizDe(jogador)
		if not raiz then
			return
		end
		Efeitos.Tocar(Config.EFEITO_NIVEL, raiz)
		Efeitos.Anel(raiz, OURO, 12)
		Efeitos.Numero(raiz.Position + Vector3.new(0, 3, 0), "Nível " .. tostring(nivel), OURO)
		Efeitos.TelaPara(jogador, "NivelAcima", nivel)
	end)

	local function aoColetar(jogador: any)
		local raiz = raizDe(jogador)
		if raiz then
			Efeitos.Tocar(Config.EFEITO_COLETA, raiz)
		end
	end
	ligar("Coleta", "Coletado", aoColetar)
	ligar("Inventario", "ItemAdicionado", aoColetar)

	local function aoComprar(jogador: any)
		local raiz = raizDe(jogador)
		if raiz then
			Efeitos.Tocar(Config.EFEITO_COMPRA, raiz)
		end
	end
	ligar("Loja", "ItemComprado", aoComprar)
	ligar("Melhorias", "Comprada", function(jogador: any, _id: any, nivel: any)
		-- Nível 0 é o reset do renascimento (uma vez por melhoria), não uma compra: sem efeito.
		if nivel ~= 0 then
			aoComprar(jogador)
		end
	end)
	ligar("Roubo", "ItemComprado", aoComprar)

	local function aoVencer(jogador: any)
		local raiz = raizDe(jogador)
		if raiz then
			Efeitos.Tocar(Config.EFEITO_VITORIA, raiz)
			Efeitos.TelaPara(jogador, "Confete", 40)
		end
	end
	ligar("Missoes", "MissaoConcluida", aoVencer)
	ligar("Conquistas", "ConquistaDesbloqueada", aoVencer)

	ligar("Renascimento", "Renasceu", function(jogador: any)
		local raiz = raizDe(jogador)
		if raiz then
			Efeitos.Anel(raiz, Color3.fromRGB(192, 132, 252), 16)
			Efeitos.Tocar(Config.EFEITO_VITORIA, raiz)
			Efeitos.TelaPara(jogador, "Flash", Color3.fromRGB(240, 220, 255), 0.9)
		end
	end)

	ligar("Pets", "PetChocado", function(jogador: any)
		local raiz = raizDe(jogador)
		if raiz then
			Efeitos.Tocar(Config.EFEITO_PET, raiz)
			Efeitos.Anel(raiz, OURO, 8)
		end
	end)

	ligar("Limpeza", "ManchaLimpa", function(jogador: any, parte: any)
		local raiz = raizDe(jogador)
		local ponto = if typeof(parte) == "Instance" and parte:IsA("BasePart")
			then parte.Position
			else (raiz and raiz.Position)
		if ponto then
			Efeitos.Tocar("bolhas", ponto)
		end
	end)

	ligar("Mochila", "Vendido", function(jogador: any, moedas: any)
		local raiz = raizDe(jogador)
		if raiz then
			Efeitos.Tocar("moedas", raiz)
			Efeitos.Numero(raiz.Position + Vector3.new(0, 3, 0), "+" .. tostring(moedas), OURO)
		end
	end)

	local function aoRodada(lista: any)
		if type(lista) ~= "table" then
			return
		end
		for _, jogador in lista do
			if typeof(jogador) == "Instance" and jogador:IsA("Player") then
				Efeitos.TelaPara(jogador, "Flash", Color3.new(1, 1, 1), 0.6)
			end
		end
	end
	ligar("Rodadas", "RodadaIniciada", aoRodada)
	ligar("Rodadas", "RodadaTerminada", aoRodada)
end
