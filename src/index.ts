#!/usr/bin/env node
import { basename, join } from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { SharedBridge } from "./bridge/shared.js";
import { parsePort } from "./config.js";
import { ProjectStore } from "./project/store.js";
import { SERVER_VERSION, createMcpServer } from "./server.js";

// stdout é o canal do MCP: todo log vai para stderr.
const log = (msg: string) => process.stderr.write(`[roblox-ai-game-builder] ${msg}\n`);

async function main(): Promise<void> {
  const port = parsePort(process.env.RAGB_PORT, log);
  const projectRoot = process.env.RAGB_PROJECT_DIR ?? process.cwd();

  const store = new ProjectStore(projectRoot);
  // A primeira sessão do Claude abre a porta; as outras se ligam a ela (ponte compartilhada, ver bridge/shared.ts).
  const bridge = new SharedBridge({
    port,
    log,
    label: process.env.RAGB_SESSION_NAME?.trim() || basename(projectRoot) || "Claude",
    version: SERVER_VERSION,
    projectDir: () => store.root,
  });
  await bridge.start();
  // Sem a ponte as ferramentas de projeto funcionam e as do Studio explicam o problema.
  if (bridge.startError) log(bridge.startError);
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
