-- Configuração do kit Renascimento.
local Config = {}

Config.DATA_KEY = "Renascimentos" --@option Chave usada no kit Dados
Config.BASE_COST = 1000 --@option Moedas necessárias para o primeiro renascimento
Config.COST_GROWTH = 2.5 --@option Multiplicador do custo a cada renascimento
Config.BONUS = 0.5 --@option Multiplicador de moedas ganho por renascimento (0.5 = +50%)
Config.MAX_REBIRTHS = 1000 --@option Limite de renascimentos
Config.RESET_UPGRADES = true --@option Zerar as melhorias (kit Melhorias) ao renascer
Config.RESET_BACKPACK = true --@option Esvaziar a mochila (kit Mochila) ao renascer
Config.SHOW_LEADERSTATS = true --@option Mostrar os renascimentos no placar
Config.STAT_NAME = "Renascimentos" --@option Nome exibido no placar
Config.SHOW_DEFAULT_UI = true --@option Mostrar o botão de renascer

return Config
