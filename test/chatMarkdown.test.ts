import { describe, expect, it } from "vitest";
import { escapeRich, isBalanced, markdownToBlocks, markdownToRichText as md } from "../src/chatMarkdown.js";

describe("markdownToRichText", () => {
  it("escapa tudo antes de criar tags: não dá para injetar RichText", () => {
    const out = md('oi <font size="900" color="#f00">GRANDE</font> & <stroke thickness="9">x</stroke> "a" \'b\'');
    expect(out).not.toContain("<font");
    expect(out).not.toContain("<stroke");
    expect(out).toContain("&lt;font size=&quot;900&quot;");
    expect(out).toContain("&amp;");
    expect(isBalanced(out)).toBe(true);
  });

  it("negrito, itálico e código em linha", () => {
    expect(md("isto é **forte** e *leve* e _suave_")).toBe("isto é <b>forte</b> e <i>leve</i> e <i>suave</i>");
    const out = md("use `studio_build` aqui");
    expect(out).toContain('<font face="Code"><mark');
    expect(out).toContain("studio_build</mark></font>");
  });

  it("o conteúdo do código não recebe formatação nem tags", () => {
    const out = md("`**a** <b>x</b>` e **b**");
    expect(out).toContain("**a** &lt;b&gt;x&lt;/b&gt;</mark>");
    expect(out.endsWith("<b>b</b>")).toBe(true);
  });

  it("snake_case e asteriscos soltos não viram itálico", () => {
    expect(md("studio_run_playtest e my_var_name")).toBe("studio_run_playtest e my_var_name");
    expect(md("2 * 3 * 4")).toBe("2 * 3 * 4");
  });

  it("títulos, listas, citação, régua e links", () => {
    expect(md("# Título")).toBe('<b><font size="18">Título</font></b>');
    expect(md("### Menor")).toBe('<b><font size="16">Menor</font></b>');
    expect(md("- um\n- **dois**\n  - filho")).toBe("• um\n• <b>dois</b>\n  • filho");
    expect(md("1. a\n2) b")).toBe("1. a\n2. b");
    expect(md("> nota")).toBe("| <i>nota</i>");
    expect(md("---")).toBe("—————————");
    expect(md("veja [a doc](https://exemplo.com/x?a=1)")).toBe("veja <u>a doc</u> (https://exemplo.com/x?a=1)");
    expect(md("[x](javascript:alert(1))")).toBe("[x](javascript:alert(1))"); // só http(s) vira texto de link
  });

  it("bloco de código: cada linha em fonte de código, sem formatação e sem a cerca", () => {
    const out = md("antes\n```lua\nlocal a = <b>1</b> -- **x**\n\n  indentado\n```\ndepois");
    const lines = out.split("\n");
    expect(lines[0]).toBe("antes");
    expect(lines[1]).toContain("local a = &lt;b&gt;1&lt;/b&gt; -- **x**");
    expect(lines[1]).toContain('face="Code"');
    expect(lines[2]).toContain('<font face="Code">'); // linha em branco preservada
    expect(lines[3]).toContain("  indentado");
    expect(lines.at(-1)).toBe("depois");
    expect(isBalanced(out)).toBe(true);
  });

  it("cerca sem fechar não quebra", () => {
    const out = md("```\nlinha 1\nlinha 2");
    expect(isBalanced(out)).toBe(true);
    expect(out).toContain("linha 2");
  });

  it("marcação mal formada cai para texto simples escapado (o Roblox mostraria tags cruas)", () => {
    const out = md("**a *b** c*");
    expect(isBalanced(out)).toBe(true);
  });

  it("texto enorme vira texto simples truncado", () => {
    const out = md("palavra ".repeat(5000));
    expect(out.length).toBeLessThan(16384);
    expect(isBalanced(out)).toBe(true);
  });

  it("ignora caracteres de controle usados nos marcadores internos", () => {
    const out = md("a \u00000\u0000 `b`");
    expect(out).not.toContain("\u0000");
    expect(out).toContain("b</mark>");
  });

  it("escapeRich cobre os 5 caracteres", () => {
    expect(escapeRich(`<&>"'`)).toBe("&lt;&amp;&gt;&quot;&apos;");
  });
});

describe("markdownToBlocks", () => {
  it("separa texto e cada bloco de código, com o texto original para copiar", () => {
    const blocks = markdownToBlocks("Veja:\n\n```lua\nprint(1)\nprint(2)\n```\n\nPronto **ok**");
    expect(blocks.map((b) => b.kind)).toEqual(["text", "code", "text"]);
    expect(blocks[0]).toEqual({ kind: "text", rich: "Veja:", raw: "Veja:" });
    expect(blocks[1].raw).toBe("print(1)\nprint(2)");
    expect(blocks[1].rich).toContain('<font face="Code">');
    expect(blocks[2].rich).toBe("Pronto <b>ok</b>");
  });

  it("divide texto longo nos parágrafos e cada bloco cabe num TextLabel", () => {
    const paragraph = "palavra ".repeat(250).trim();
    const md = Array.from({ length: 6 }, () => paragraph).join("\n\n");
    const blocks = markdownToBlocks(md);
    expect(blocks.length).toBeGreaterThan(1);
    for (const b of blocks) expect(b.rich.length).toBeLessThan(14_000);
    expect(blocks.map((b) => b.raw).join("\n\n").replace(/\s+/g, " ")).toBe(md.replace(/\s+/g, " "));
  });

  it("código sem cerca de fechamento ainda vira bloco; texto vazio não gera bloco", () => {
    expect(markdownToBlocks("```\nx = 1").map((b) => [b.kind, b.raw])).toEqual([["code", "x = 1"]]);
    expect(markdownToBlocks("\n\n")).toEqual([]);
  });

  it("escapa tags também nos blocos", () => {
    const [block] = markdownToBlocks('<font size="900">x</font>');
    expect(block.rich).not.toContain("<font");
  });
});

