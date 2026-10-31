#!/usr/bin/env node
import { join } from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StudioBridge } from "./bridge/server.js";
import { parsePort } from "./config.js";
import { ProjectStore } from "./project/store.js";
import { createMcpServer } from "./server.js";

// stdout é o canal do MCP: todo log vai para stderr.
const log = (msg: string) => process.stderr.write(`[roblox-ai-game-builder] ${msg}\n`);

async function main(): Promise<void> {
  const port = parsePort(process.env.RAGB_PORT, log);
  const projectRoot = process.env.RAGB_PROJECT_DIR ?? process.cwd();

  const bridge = new StudioBridge({ port, log });
  const store = new ProjectStore(projectRoot);

  try {
    await bridge.start();
    log(`ponte com o Studio ouvindo em http://127.0.0.1:${bridge.port}`);
  } catch (err) {
    // Continua sem a ponte: as ferramentas de projeto funcionam e as do Studio explicam o problema.
    log(String(err instanceof Error ? err.message : err));
  }
  log(`memória do projeto em ${store.dir}`);

  // Pasta visível (não oculta) para o Grep do Claude Code encontrar os scripts.
  const scriptsDir = process.env.RAGB_SCRIPTS_DIR ?? join(projectRoot, "studio-src");
  log(`scripts sincronizados em ${scriptsDir}`);
  const server = createMcpServer(bridge, store, { scriptsDir });
  await server.connect(new StdioServerTransport());

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await bridge.stop().catch(() => undefined);
    await server.close().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.stdin.on("close", shutdown);
}

main().catch((err) => {
  log(`erro fatal: ${err instanceof Error ? err.stack : String(err)}`);
  process.exit(1);
});
