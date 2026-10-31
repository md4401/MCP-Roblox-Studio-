#!/usr/bin/env node
// Estima o custo fixo em tokens do servidor MCP (definições das ferramentas + instruções), que é enviado
// em toda requisição da conversa principal e de cada subagente. Uso: npm run build && npm run token-report
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StudioBridge } from "../dist/bridge/server.js";
import { ProjectStore } from "../dist/project/store.js";
import { WORKFLOW } from "../dist/prompts.js";
import { createMcpServer } from "../dist/server.js";

/** Aproximação usada também no teste de orçamento: ~3,5 caracteres por token em pt-BR + JSON. */
export const estimateTokens = (text) => Math.round(text.length / 3.5);

const dir = mkdtempSync(join(tmpdir(), "ragb-tokens-"));
const server = createMcpServer(new StudioBridge({ port: 0 }), new ProjectStore(dir));
const [a, b] = InMemoryTransport.createLinkedPair();
await server.connect(b);
const client = new Client({ name: "token-report", version: "0" });
await client.connect(a);

const { tools } = await client.listTools();
const rows = tools.map((t) => [t.name, estimateTokens(JSON.stringify(t))]).sort((x, y) => y[1] - x[1]);
const total = rows.reduce((sum, [, n]) => sum + n, 0);
const kitSummary = await client.callTool({ name: "kit_list", arguments: {} });

console.log(`Ferramentas: ${tools.length}`);
console.log(`Definições: ≈ ${total} tokens (média ${Math.round(total / tools.length)})`);
console.log(`Instruções: ≈ ${estimateTokens(WORKFLOW)} tokens`);
console.log(`Custo fixo por requisição: ≈ ${total + estimateTokens(WORKFLOW)} tokens`);
console.log(`kit_list (resumo): ≈ ${estimateTokens(kitSummary.content[0].text)} tokens`);
console.log("Maiores:", rows.slice(0, 8).map(([n, t]) => `${n} ${t}`).join(" · "));
await client.close();
rmSync(dir, { recursive: true, force: true });
