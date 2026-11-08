import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { StudioLink } from "./bridge/link.js";
import type { ProjectStore } from "./project/store.js";
import { projectNotes, syncSessionIdentity } from "./project/registry.js";
import { CHANNEL_CAPABILITIES, ChatChannel } from "./chat.js";
import { WORKFLOW, registerPrompts } from "./prompts.js";
import type { CaptureFn } from "./screenshot.js";
import { slimToolList } from "./slim.js";
import { registerHelpTool } from "./tools/help.js";
import { registerHistoryTool } from "./tools/history.js";
import { registerChatTool } from "./tools/chat.js";
import { registerReferenceTool, registerUiTool } from "./tools/reference.js";
import { registerCityTool, registerRoadTool } from "./tools/city.js";
import { registerInteriorTool } from "./tools/interior.js";
import { registerRegionTool } from "./tools/region.js";
import { registerDiagnoseTool } from "./tools/diagnose.js";
import { registerEffectsTool } from "./tools/effects.js";
import { registerPlayTool } from "./tools/play.js";
import { registerKitTools } from "./tools/kits.js";
import { registerProjectTools } from "./tools/project.js";
import { registerStudioTools } from "./tools/studio.js";
import { registerSyncTools } from "./tools/sync.js";
import { registerViewTool } from "./tools/view.js";
import { registerWorldTools } from "./tools/world.js";
import { registerTemplateTool } from "./tools/templates.js";
import { registerAssetTool } from "./tools/assets.js";
import { SERVER_NAME, SERVER_VERSION } from "./version.js";

export { SERVER_NAME, SERVER_VERSION };

export function createMcpServer(
  bridge: StudioLink,
  store: ProjectStore,
  opts: {
    kitsDir?: string;
    scriptsDir?: string;
    captureScreen?: CaptureFn;
    fetchJson?: (url: string) => Promise<unknown>;
  } = {},
): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { instructions: WORKFLOW, capabilities: CHANNEL_CAPABILITIES },
  );
  // As pastas seguem o projeto atual da sessão (project_games open troca).
  const shots = () => join(store.dir, "screenshots");
  const chat = new ChatChannel(server, bridge, undefined, () => join(store.dir, "references"));
  bridge.onChat = chat.handle;
  registerStudioTools(server, bridge, opts.captureScreen, shots, () => join(store.dir, "tests"), (window) => projectNotes(store, bridge, window));
  registerProjectTools(server, store, bridge);
  registerKitTools(server, bridge, store, opts.kitsDir);
  registerSyncTools(server, bridge, opts.scriptsDir ?? (() => join(store.root, "studio-src")));
  registerHistoryTool(server, bridge);
  registerViewTool(server, bridge, opts.captureScreen, shots);
  registerWorldTools(server, bridge);
  registerAssetTool(server, bridge, opts.fetchJson);
  registerTemplateTool(server, bridge, store, opts.kitsDir);
  registerChatTool(server, chat);
  registerPlayTool(server, bridge, opts.captureScreen, shots);
  registerReferenceTool(server, bridge, () => store.dir, opts.captureScreen);
  registerUiTool(server, bridge);
  registerEffectsTool(server, bridge, opts.kitsDir);
  registerDiagnoseTool(server, bridge);
  registerRoadTool(server, bridge);
  registerCityTool(server, bridge);
  registerInteriorTool(server, bridge);
  registerRegionTool(server, bridge);
  // Nome e lugar desta sessão vêm do projeto (aparecem no Studio e escolhem a janela quando há várias).
  void syncSessionIdentity(store, bridge).catch(() => undefined);
  registerHelpTool(server);
  registerPrompts(server);
  slimToolList(server);
  return server;
}
