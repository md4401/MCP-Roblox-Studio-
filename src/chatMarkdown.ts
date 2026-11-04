/**
 * Markdown (o que o Claude escreve) -> RichText do Roblox (o que o painel do chat mostra).
 * Segurança: todo texto do usuário/IA é escapado ANTES de qualquer tag ser criada, então ninguém consegue injetar
 * <font size="900">, <stroke> etc. Se o resultado ficar com tags desbalanceadas (o Roblox mostraria as tags cruas),
 * cai para texto simples escapado.
 */

/** Limite de caracteres do TextLabel do Roblox é 16.384; deixa folga para as tags. */
const MAX_RICH = 14_000;
const MAX_PLAIN = 8_000;
const CODE_MARK = '<mark color="#808080" transparency="0.78">';

export function escapeRich(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

/** true se cada tag aberta é fechada na ordem certa (como o Roblox exige). */
export function isBalanced(rich: string): boolean {
  const stack: string[] = [];
  for (const m of rich.matchAll(/<(\/?)([a-z]+)(?:\s[^<>]*)?>/g)) {
    if (m[1]) {
      if (stack.pop() !== m[2]) return false;
    } else {
      stack.push(m[2]);
    }
  }
  return stack.length === 0;
}

function code(escaped: string): string {
  return `<font face="Code">${CODE_MARK}${escaped}</mark></font>`;
}

/** Negrito, itálico, links e código em linha de UMA linha de texto. */
function inline(raw: string): string {
  const spans: string[] = [];
  // 1) Tira os trechos `código` (o conteúdo não recebe formatação) e deixa marcadores.
  const withoutCode = raw.replace(/`([^`\n]+)`/g, (_m, c: string) => {
    spans.push(code(escapeRich(c)));
    return `\u0000${spans.length - 1}\u0000`;
  });
  let s = escapeRich(withoutCode);
  // 2) Links [texto](url) -> texto sublinhado e o endereço entre parênteses (o painel não abre links).
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, "<u>$1</u> ($2)");
  // 3) Negrito e itálico.
  s = s.replace(/\*\*(?=\S)([^\n]*?\S)\*\*/g, "<b>$1</b>").replace(/(^|[^\w])__(?=\S)([^\n]*?\S)__(?!\w)/g, "$1<b>$2</b>");
  s = s.replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?![\w*])/g, "$1<i>$2</i>").replace(/(^|[^\w])_(?=\S)([^_\n]*?\S)_(?!\w)/g, "$1<i>$2</i>");
  // 4) Devolve os trechos de código.
  return s.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => spans[Number(i)] ?? "");
}

const HEADING_SIZE = [0, 18, 17, 16, 15, 15, 15];

/** Converte linhas de texto (fora de blocos de código) para RichText. */
function renderLines(lines: string[]): string {
  const out: string[] = [];
  for (const line of lines) {
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      out.push(`<b><font size="${HEADING_SIZE[heading[1].length]}">${inline(heading[2].trim())}</font></b>`);
      continue;
    }
    const bullet = /^(\s*)[-*+]\s+(.*)$/.exec(line);
    if (bullet) {
      out.push(`${" ".repeat(Math.min(8, bullet[1].length))}• ${inline(bullet[2])}`);
      continue;
    }
    const numbered = /^(\s*)(\d+)[.)]\s+(.*)$/.exec(line);
    if (numbered) {
      out.push(`${" ".repeat(Math.min(8, numbered[1].length))}${numbered[2]}. ${inline(numbered[3])}`);
      continue;
    }
    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) {
      out.push(`| <i>${inline(quote[1])}</i>`);
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push("—————————");
      continue;
    }
    out.push(inline(line));
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function codeRich(lines: string[]): string {
  return lines.map((line) => code(escapeRich(line) || " ")).join("\n");
}

/** RichText seguro ou, se ficar grande/desbalanceado, o texto puro escapado. */
function safeRich(rich: string, raw: string): string {
  if (rich.length <= MAX_RICH && isBalanced(rich)) return rich;
  const plain = raw.replace(/\u0000/g, "");
  return escapeRich(plain.length > MAX_PLAIN ? `${plain.slice(0, MAX_PLAIN)}…` : plain);
}

export function markdownToRichText(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, "\n").replace(/\u0000/g, "").split("\n");
  const out: string[] = [];
  let text: string[] = [];
  let fence: string[] | null = null;
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      if (fence) {
        out.push(codeRich(fence));
        fence = null;
      } else {
        out.push(renderLines(text));
        text = [];
        fence = [];
      }
      continue; // a cerca em si não aparece
    }
    (fence ?? text).push(line);
  }
  if (fence) out.push(codeRich(fence));
  out.push(renderLines(text));
  const rich = out.filter((part) => part !== "").join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return safeRich(rich, markdown);
}

export interface ChatBlock {
  /** text: parágrafos com formatação; code: um bloco de código (ganha "Copiar" próprio no painel). */
  kind: "text" | "code";
  rich: string;
  /** O texto original do bloco (o que o "Copiar" mostra). */
  raw: string;
}

/** Tamanho de um bloco de texto antes de começar outro (cada bloco vira um TextLabel no painel). */
const BLOCK_CHARS = 3000;
const MAX_BLOCKS = 30;

/**
 * A resposta em blocos: cada bloco de código separado e o texto dividido em parágrafos de até ~3000 caracteres.
 * Assim uma resposta longa não bate no limite de um TextLabel e cada código pode ser copiado sozinho.
 */
export function markdownToBlocks(markdown: string): ChatBlock[] {
  const lines = markdown.replace(/\r\n?/g, "\n").replace(/\u0000/g, "").split("\n");
  const blocks: ChatBlock[] = [];
  let text: string[] = [];
  let fence: string[] | null = null;
  const flushText = () => {
    // Quebra nos parágrafos (linha em branco) quando o pedaço passa do tamanho.
    let chunk: string[] = [];
    let size = 0;
    const push = () => {
      const raw = chunk.join("\n").trim();
      if (raw) blocks.push({ kind: "text", rich: safeRich(renderLines(chunk), raw), raw });
      chunk = [];
      size = 0;
    };
    for (const line of text) {
      if (line.trim() === "" && size >= BLOCK_CHARS) push();
      else {
        chunk.push(line);
        size += line.length + 1;
        if (size >= BLOCK_CHARS * 2) push(); // parágrafo enorme sem linha em branco
      }
    }
    push();
    text = [];
  };
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      if (fence) {
        const raw = fence.join("\n");
        blocks.push({ kind: "code", rich: safeRich(codeRich(fence), raw), raw });
        fence = null;
      } else {
        flushText();
        fence = [];
      }
      continue;
    }
    (fence ?? text).push(line);
  }
  if (fence) {
    const raw = fence.join("\n");
    blocks.push({ kind: "code", rich: safeRich(codeRich(fence), raw), raw });
  }
  flushText();
  if (blocks.length <= MAX_BLOCKS) return blocks;
  const rest = blocks.slice(MAX_BLOCKS - 1);
  const raw = rest.map((b) => b.raw).join("\n\n");
  return [...blocks.slice(0, MAX_BLOCKS - 1), { kind: "text", rich: safeRich(escapeRich(raw), raw), raw }];
}
