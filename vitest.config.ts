import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

// A pasta global (hub.json, lista de jogos) dos testes nunca é a do usuário.
const home = mkdtempSync(join(tmpdir(), "ragb-test-home-"));

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 15000,
    env: { RAGB_HOME: home },
  },
});
