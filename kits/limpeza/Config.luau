-- Configuração do kit Limpeza.
local Config = {}

Config.DIRT_TAG = "Sujeira" --@option Tag das manchas de sujeira
Config.ZONE_TAG = "ZonaLimpeza" --@option Tag das zonas (com o atributo Ordem)
Config.BARRIER_TAG = "BarreiraZona" --@option Tag das barreiras entre zonas (com o atributo Zona)
Config.DATA_KEY = "Limpeza" --@option Chave usada no kit Dados (zonas liberadas)
Config.DEFAULT_DIRT = 100 --@option Quantidade de sujeira de uma mancha sem o atributo Sujeira
Config.CLEAN_PER_SECOND = 40 --@option Sujeira removida por segundo com força 1
Config.REACH = 12 --@option Alcance em studs sem o kit Melhorias
Config.POWER_ID = "forca" --@option Id da melhoria (kit Melhorias) que multiplica a limpeza
Config.REACH_ID = "alcance" --@option Id da melhoria (kit Melhorias) que define o alcance
Config.COINS_PER_SPOT = 5 --@option Moedas por mancha limpa sem o atributo Moedas
Config.REGEN_SECONDS = 45 --@option Segundos para uma mancha limpa sujar de novo
Config.UNLOCK_SPOTS = 10 --@option Manchas limpas numa zona para liberar a próxima (atributo Meta substitui)

return Config
