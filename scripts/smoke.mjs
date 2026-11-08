#!/usr/bin/env node
// Teste rápido do servidor compilado: inicia dist/index.js via stdio, faz initialize,
// lista ferramentas e chama studio_status. Uso: npm run build && npm run smoke
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const projectDir = mkdtempSync(join(tmpdir(), "ragb-smoke-"));
const child = spawn(process.execPath, [join(here, "..", "dist", "index.js")], {
  env: { ...process.env, RAGB_PORT: "0", RAGB_PROJECT_DIR: projectDir, RAGB_HOME: join(projectDir, "home") },
  stdio: ["pipe", "pipe", "inherit"],
});

const pending = new Map();
let buffer = "";
child.stdout.on("data", (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      fail(`saída não-JSON no stdout (o canal do MCP precisa ser só JSON): ${line}`);
    }
    pending.get(msg.id)?.(msg);
    pending.delete(msg.id);
  }
});

let nextId = 1;
function send(method, params) {
  const id = nextId++;
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  return new Promise((resolve) => pending.set(id, resolve));
}

function fail(message) {
  console.error(`SMOKE FALHOU: ${message}`);
  child.kill();
  rmSync(projectDir, { recursive: true, force: true });
  process.exit(1);
}

const timer = setTimeout(() => fail("tempo esgotado"), 15000);

const init = await send("initialize", {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "smoke", version: "0" },
});
if (init.result?.serverInfo?.name !== "roblox-ai-game-builder") fail(`initialize inesperado: ${JSON.stringify(init)}`);
child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

const list = await send("tools/list", {});
const names = (list.result?.tools ?? []).map((t) => t.name);
for (const required of ["studio_status", "studio_build", "project_get_context", "task_list"]) {
  if (!names.includes(required)) fail(`ferramenta ausente: ${required}`);
}

const status = await send("tools/call", { name: "studio_status", arguments: {} });
const text = status.result?.content?.[0]?.text ?? "";
let parsedStatus;
try {
  parsedStatus = JSON.parse(text);
} catch {
  fail(`studio_status não é JSON: ${text}`);
}
if (parsedStatus.connected !== false) fail(`studio_status inesperado: ${text}`);

clearTimeout(timer);
child.kill();
rmSync(projectDir, { recursive: true, force: true });
console.log(`SMOKE OK: Node ${process.version}, ${names.length} ferramentas`);
