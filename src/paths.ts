/**
 * Pasta que pode mudar enquanto o servidor roda (project_games open troca o projeto da sessão): as ferramentas
 * recebem um texto fixo ou uma função e leem o valor atual a cada chamada.
 */
export type DirRef = string | (() => string);

export function dirOf(ref: DirRef): string;
export function dirOf(ref: DirRef | undefined): string | undefined;
export function dirOf(ref: DirRef | undefined): string | undefined {
  return typeof ref === "function" ? ref() : ref;
}
