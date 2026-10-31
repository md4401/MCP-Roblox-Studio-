-- Configuração do kit Conquistas e recompensa diária.
local Config = {}

Config.DATA_KEY = "Achievements" --@option Chave usada no kit Dados
Config.DAILY_ENABLED = true --@option Dar recompensa diária ao entrar (uma vez por dia, em UTC)
Config.DAILY_BASE = 10 --@option Moedas da recompensa diária no 1º dia da sequência
Config.DAILY_MAX_STREAK = 7 --@option A recompensa cresce até este dia da sequência (BASE x dia)
Config.SHOW_DEFAULT_UI = true --@option Mostrar avisos de conquista e de recompensa diária

return Config
