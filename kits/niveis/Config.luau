-- Configuração do kit Níveis.
local Config = {}

Config.DATA_KEY = "XP" --@option Chave usada no kit Dados (XP total acumulado)
Config.XP_BASE = 100 --@option XP necessário para ir do nível 1 ao 2
Config.GROWTH = 1.25 --@option Multiplicador do XP necessário a cada nível
Config.MAX_LEVEL = 100 --@option Nível máximo
Config.XP_PER_KILL = 10 --@option XP por inimigo derrotado (kit Combate; atributo "XP" no inimigo substitui)
Config.HEALTH_PER_LEVEL = 5 --@option Vida máxima extra por nível acima do 1
Config.SHOW_LEADERSTATS = true --@option Mostrar o nível no placar
Config.STAT_NAME = "Nível" --@option Nome exibido no placar
Config.SHOW_DEFAULT_UI = true --@option Mostrar a barra de XP e o aviso de subida de nível

return Config
