/** Erro da ponte com o Studio (mensagem pronta para a IA). */
export class BridgeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BridgeError";
  }
}

/** Erro causado por uma requisição inválida do cliente (HTTP 400). */
export class ClientError extends BridgeError {}
