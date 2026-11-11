import { mkdtemp, readdir, readFile, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runSteps, saveScreenshot, screenshotSteps, windowHint, windowsFocusScript } from "../src/screenshot.js";

const decode = (b64: string) => Buffer.from(b64, "base64").toString("utf16le");

describe("captura que traz o Studio para a frente", () => {
  it("sem focus os passos continuam os mesmos (compatibilidade)", () => {
    expect(screenshotSteps("darwin", "/tmp/a.png", 1280, false)).toEqual(screenshotSteps("darwin", "/tmp/a.png", 1280));
    expect(screenshotSteps("win32", "C:\\a.png", 1280, false)).toHaveLength(1);
  });

  it("macOS: ativa o RobloxStudio (passo opcional) antes de capturar", () => {
    const [steps] = screenshotSteps("darwin", "/tmp/a.png", 1024, true);
    expect(steps.map((s) => s.cmd)).toEqual(["osascript", "screencapture", "sips"]);
    expect(steps[0].optional).toBe(true);
    expect(steps[0].args.join(" ")).toContain('tell application "RobloxStudio" to activate');
    expect(steps[2].args).toEqual(["-Z", "1024", "/tmp/a.png"]);
  });

  it("Windows: primeiro a janela do Studio (comando codificado), depois a tela principal inteira", () => {
    const alternatives = screenshotSteps("win32", "C:\\Users\\O'Neil\\a.png", 1000, true);
    expect(alternatives).toHaveLength(2);
    const [[window]] = alternatives;
    expect(window.cmd).toBe("powershell");
    expect(window.args.slice(0, 3)).toEqual(["-NoProfile", "-NonInteractive", "-EncodedCommand"]);
    const script = decode(window.args[3]);
    for (const needle of ["RobloxStudioBeta", "SetForegroundWindow", "GetWindowRect", "IsIconic", "CopyFromScreen", "1000 /"]) {
      expect(script, needle).toContain(needle);
    }
    expect(script).toContain("'C:\\Users\\O''Neil\\a.png'");
    // DPI primeiro: antes de carregar o WinForms, senão o recorte sai deslocado em telas com escala.
    expect(script.indexOf("SetProcessDPIAware()")).toBeGreaterThan(-1);
    expect(script.indexOf("[RagbWin]::SetProcessDPIAware()")).toBeLessThan(script.indexOf("-AssemblyName System.Windows.Forms"));
    expect(script).toContain("$ErrorActionPreference = 'Stop'");
    const [[fullScreen]] = [alternatives[1]];
    expect(fullScreen.args.at(-1)).toContain("PrimaryScreen");
  });

  it("o script do Windows falha (para cair na tela inteira) quando não acha a janela", () => {
    const script = windowsFocusScript("C:\\a.png", 1280);
    expect(script).toContain("throw 'janela do Roblox Studio não encontrada'");
    expect(script).toContain("throw 'janela pequena demais'");
  });

  it("com o nome do lugar, o Windows escolhe a janela do Studio com esse nome no título (e cai na primeira se não achar)", () => {
    const script = windowsFocusScript("C:\\a.png", 1280, "Obby do Rafa");
    expect(script).toContain("$wanted = 'Obby do Rafa'");
    const byName = script.indexOf("MainWindowTitle.IndexOf($wanted");
    const first = script.indexOf("-like '*Studio*'");
    expect(byName).toBeGreaterThan(0);
    expect(byName).toBeLessThan(first); // tenta o lugar pedido antes da primeira janela qualquer
    // Sem nome, nada muda: a busca pelo nome é pulada.
    expect(windowsFocusScript("C:\\a.png", 1280)).toContain("$wanted = ''");
    // O nome vem do Studio: aspas e quebras de linha não podem sair do texto entre aspas do PowerShell.
    const hostile = windowsFocusScript("C:\\a.png", 1280, "x'; Remove-Item C:\\ -Recurse; '\nWrite-Host oi");
    expect(hostile).toContain("$wanted = 'x''; Remove-Item C:\\ -Recurse; '' Write-Host oi'");
    expect(hostile.split("\n").filter((l) => l.startsWith("$wanted"))).toHaveLength(1);
    expect(windowHint("  ")).toBeUndefined();
    expect(windowHint("a".repeat(500))).toHaveLength(120);
  });

  it("no macOS o nome do lugar levanta a janela certa antes de capturar, como passo opcional", () => {
    const [steps] = screenshotSteps("darwin", "/tmp/a.png", 1024, true, 'Meu "Jogo"');
    const raise = steps.find((s) => s.args.some((a) => a.includes("AXRaise")));
    expect(raise).toBeDefined();
    expect(raise!.optional).toBe(true);
    expect(raise!.args[1]).toContain('name contains "Meu \\"Jogo\\""');
    expect(steps.indexOf(raise!)).toBeLessThan(steps.findIndex((s) => s.cmd === "screencapture"));
    // Sem nome (ou sem foco) os passos são os de antes.
    expect(screenshotSteps("darwin", "/tmp/a.png", 1024, true).some((s) => s[0] && s.some((x) => x.args.some((a) => a.includes("AXRaise"))))).toBe(false);
  });

  it("Linux ignora o foco (o Studio não existe lá)", () => {
    expect(screenshotSteps("linux", "/tmp/a.png", 1280, true)).toEqual(screenshotSteps("linux", "/tmp/a.png", 1280, false));
  });

  it("runSteps ignora o passo opcional que falha, mas para no obrigatório", async () => {
    const calls: string[] = [];
    const exec = async (cmd: string) => {
      calls.push(cmd);
      if (cmd === "osascript" || cmd === "boom") throw new Error(`${cmd} falhou`);
    };
    await runSteps([{ cmd: "osascript", args: [], optional: true }, { cmd: "screencapture", args: [] }], exec);
    expect(calls).toEqual(["osascript", "screencapture"]);
    calls.length = 0;
    await expect(runSteps([{ cmd: "boom", args: [] }, { cmd: "depois", args: [] }], exec)).rejects.toThrow("boom falhou");
    expect(calls).toEqual(["boom"]);
  });
});

describe("saveScreenshot", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ragb-shots-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("grava o PNG com rótulo e hora, e o conteúdo é o mesmo", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).toString("base64");
    const file = await saveScreenshot(join(dir, "screenshots"), "tela", png, new Date(2026, 0, 2, 3, 4, 5, 6).getTime());
    expect(file).toMatch(/tela-20260102-030405-006\.png$/);
    expect((await readFile(file)).toString("base64")).toBe(png);
  });

  it("limpa o rótulo e mantém só os N mais novos", async () => {
    const png = Buffer.from("x").toString("base64");
    const files: string[] = [];
    for (let i = 0; i < 5; i++) {
      const file = await saveScreenshot(dir, "play/test: 1", png, 1_700_000_000_000 + i * 1000, 3);
      await utimes(file, new Date(1_700_000_000_000 + i * 1000), new Date(1_700_000_000_000 + i * 1000));
      files.push(file);
    }
    const left = (await readdir(dir)).sort();
    expect(left).toHaveLength(3);
    expect(left.every((f) => f.startsWith("play-test-1-"))).toBe(true);
    // os 3 mais novos ficaram
    expect(left).toEqual(files.slice(2).map((f) => f.split(/[\\/]/).pop()!).sort());
  });
});
