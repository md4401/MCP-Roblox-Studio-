-- Configuração do kit Coleta.
local Config = {}

Config.TAG = "Recurso" --@option Tag dos objetos que podem ser golpeados
Config.DEFAULT_RESOURCE = "madeira" --@option Recurso de um objeto sem o atributo Recurso
Config.DEFAULT_HEALTH = 5 --@option Vida de um objeto sem o atributo Vida
Config.RESPAWN_SECONDS = 15 --@option Segundos para reaparecer (atributo Reaparece substitui)
Config.DAMAGE = 1 --@option Dano por golpe sem o kit Melhorias
Config.REACH = 10 --@option Alcance em studs sem o kit Melhorias
Config.DAMAGE_ID = "forca" --@option Id da melhoria (kit Melhorias) que define o dano
Config.REACH_ID = "alcance" --@option Id da melhoria (kit Melhorias) que define o alcance
Config.HIT_COOLDOWN = 0.4 --@option Segundos entre golpes do mesmo jogador
Config.COINS_PER_UNIT = 1 --@option Moedas por unidade quando não há kit Mochila (atributo Moedas substitui)
Config.SHARE_REWARD = true --@option Divide a recompensa pelo dano de cada jogador (false = cada um que ajudou ganha tudo)

return Config
