-- Configuração do kit Missões.
local Config = {}

Config.DATA_KEY = "Quests" --@option Chave usada no kit Dados
Config.GIVER_TAG = "DadorDeMissao" --@option Tag de NPCs/peças que oferecem uma missão (atributo "Missao" = id)
Config.OBJECTIVE_TAG = "ObjetivoMissao" --@option Tag das peças de destino de objetivos "ir" (atributo "Alvo")
Config.MAX_ACTIVE = 5 --@option Quantidade máxima de missões ativas ao mesmo tempo
Config.SHOW_DEFAULT_UI = true --@option Mostrar o rastreador de missões e os avisos padrão

return Config
