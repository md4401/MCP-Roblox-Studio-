import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { StudioBridge } from "./bridge/server.js";
import type { ProjectStore } from "./project/store.js";
import { WORKFLOW, registerPrompts } from "./prompts.js";
import { registerProjectTools } from "./tools/project.js";
import { registerStudioTools } from "./tools/studio.js";

export const SERVER_NAME = "roblox-ai-game-builder";
export const SERVER_VERSION = "0.1.0";

export function createMcpServer(bridge: StudioBridge, store: ProjectStore): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { instructions: WORKFLOW },
  );
  registerStudioTools(server, bridge);
  registerProjectTools(server, store);
  registerPrompts(server);
  return server;
}
