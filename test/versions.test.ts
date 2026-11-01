import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "../src/bridge/protocol.js";
import { SERVER_VERSION } from "../src/server.js";

const root = join(import.meta.dirname, "..");
const plugin = readFileSync(join(root, "plugin", "RobloxAIGameBuilder.server.luau"), "utf8");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string };

describe("versões", () => {
  it("pacote, servidor e plugin têm a mesma versão", () => {
    const pluginVersion = /local VERSION = "([^"]+)"/.exec(plugin)?.[1];
    expect(SERVER_VERSION).toBe(pkg.version);
    expect(pluginVersion).toBe(pkg.version);
  });

  it("plugin e servidor falam a mesma versão do protocolo", () => {
    const pluginProtocol = Number(/local PROTOCOL_VERSION = (\d+)/.exec(plugin)?.[1]);
    expect(pluginProtocol).toBe(PROTOCOL_VERSION);
  });

  it("o plugin usa todos os comandos que o servidor envia", () => {
    const toolsDir = join(root, "src", "tools");
    const sources = readdirSync(toolsDir)
      .filter((f) => f.endsWith(".ts"))
      .map((f) => readFileSync(join(toolsDir, f), "utf8"))
      .join("\n");
    // call("x"), call<T>("x"), bridge.call("x"), bridge.call<T>("x")
    const sent = new Set([...sources.matchAll(/\bcall(?:<[^>(]*>)?\(\s*"([a-z_]+)"/g)].map((m) => m[1]));
    const handled = new Set([...plugin.matchAll(/handlers\.([a-z_]+) = function/g)].map((m) => m[1]));
    expect(sent.size).toBeGreaterThan(15);
    for (const command of sent) expect(handled, `plugin sem handler para "${command}"`).toContain(command);
  });
});
