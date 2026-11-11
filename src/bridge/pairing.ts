import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { homeDir } from "./hubFile.js";

/**
 * Código de pareamento entre o plugin do Studio e o servidor deste computador.
 *
 * Sem ele, qualquer programa local podia fazer POST /hello, virar uma "janela do Studio" e, pelo chat, mandar
 * mensagens ao Claude e aprovar pedidos de permissão. O código fica em `<home>/plugin-token` (legível só pelo
 * usuário, como o hub.json); o `npm run install-plugin` grava o mesmo código dentro do arquivo do plugin, e o
 * /hello só é aceito com ele. scripts/install-plugin.mjs repete esta leitura (roda antes do build).
 */

export const PAIRING_FILE = "plugin-token";
const TOKEN_PATTERN = /^[0-9a-f]{48}$/;

export function isPairingToken(value: unknown): value is string {
  return typeof value === "string" && TOKEN_PATTERN.test(value);
}

/** Lê o código de pareamento; cria um novo se ainda não existe (ou se o arquivo está inválido). */
export async function loadPairingToken(home: string = homeDir()): Promise<string> {
  const file = join(home, PAIRING_FILE);
  const read = async () => {
    try {
      const text = (await readFile(file, "utf8")).trim();
      return isPairingToken(text) ? text : null;
    } catch {
      return null;
    }
  };
  const existing = await read();
  if (existing) return existing;
  await mkdir(home, { recursive: true });
  const token = randomBytes(24).toString("hex");
  try {
    // "wx": se outra sessão criou o arquivo no mesmo instante, vale o dela.
    await writeFile(file, token + "\n", { encoding: "utf8", mode: 0o600, flag: "wx" });
    return token;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    const other = await read();
    if (other) return other;
    await writeFile(file, token + "\n", { encoding: "utf8", mode: 0o600 });
    return token;
  }
}

/** Comparação em tempo constante (não vaza o código pelo tempo de resposta). */
export function samePairingToken(given: unknown, expected: string): boolean {
  if (typeof given !== "string") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
