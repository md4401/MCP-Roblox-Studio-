-- Configuração do kit Dados (salvamento de dados dos jogadores).
local Config = {}

Config.DATASTORE_NAME = "DadosJogadores_v1" --@option Nome do DataStore (mude o sufixo para "zerar" os dados)
Config.AUTOSAVE_SECONDS = 60 --@option Intervalo do salvamento automático, em segundos
Config.MAX_RETRIES = 3 --@option Tentativas em cada leitura/gravação antes de desistir
Config.SESSION_LOCK = true --@option Bloqueio de sessão: dois servidores não usam os dados do mesmo jogador ao mesmo tempo
Config.LOCK_WAIT_SECONDS = 20 --@option Quanto esperar o outro servidor liberar os dados antes de assumir

return Config
