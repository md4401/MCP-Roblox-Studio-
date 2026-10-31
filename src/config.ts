import { DEFAULT_PORT } from "./bridge/protocol.js";

/**
 * Lê a porta da ponte (RAGB_PORT). Valores inválidos voltam para a porta padrão;
 * 0 significa "qualquer porta livre" (útil em testes).
 */
export function parsePort(raw: string | undefined, warn: (msg: string) => void = () => {}): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    warn(`RAGB_PORT inválida ("${raw}"); usando a porta padrão ${DEFAULT_PORT}.`);
    return DEFAULT_PORT;
  }
  return port;
}
