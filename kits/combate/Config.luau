-- Configuração do kit Combate.
local Config = {}

Config.ATTACK_DAMAGE = 20 --@option Dano de um ataque sem arma (uma Tool com atributo "Dano" substitui)
Config.ATTACK_RANGE = 7 --@option Alcance do ataque corpo a corpo, em studs
Config.ATTACK_COOLDOWN = 0.6 --@option Intervalo mínimo entre ataques do mesmo jogador, em segundos
Config.PVP_ENABLED = false --@option Jogadores podem ferir outros jogadores
Config.ENEMY_TAG = "Inimigo" --@option Tag dos modelos inimigos (Model com Humanoid)
Config.ENEMY_AGGRO_RANGE = 40 --@option Distância em que um inimigo começa a perseguir um jogador
Config.ENEMY_DAMAGE = 10 --@option Dano padrão de um inimigo por golpe (atributo "Dano" no modelo substitui)
Config.ENEMY_ATTACK_COOLDOWN = 1.2 --@option Intervalo entre golpes de um inimigo
Config.ENEMY_RESPAWN_SECONDS = 15 --@option Tempo para o inimigo reaparecer (0 = não reaparece)
Config.REWARD_COINS = 0 --@option Moedas por inimigo derrotado (usa o kit Moedas, se instalado; atributo "Recompensa" substitui)

return Config
