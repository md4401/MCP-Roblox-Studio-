import { describe, expect, it } from "vitest";
import { DEFAULT_PORT } from "../src/bridge/protocol.js";
import { parsePort } from "../src/config.js";

describe("parsePort", () => {
  it("usa a porta padrão quando não configurada", () => {
    expect(parsePort(undefined)).toBe(DEFAULT_PORT);
    expect(parsePort("  ")).toBe(DEFAULT_PORT);
  });

  it("aceita portas válidas, inclusive 0 (porta livre)", () => {
    expect(parsePort("45000")).toBe(45000);
    expect(parsePort("0")).toBe(0);
  });

  it("volta para a padrão e avisa quando o valor é inválido", () => {
    const warnings: string[] = [];
    for (const bad of ["abc", "70000", "-1", "12.5"]) {
      expect(parsePort(bad, (m) => warnings.push(m))).toBe(DEFAULT_PORT);
    }
    expect(warnings).toHaveLength(4);
    expect(warnings[0]).toMatch(/RAGB_PORT inválida/);
  });
});
