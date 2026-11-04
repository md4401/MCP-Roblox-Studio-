import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { StudioBridge } from "../bridge/server.js";
import { installOrder, loadKits } from "../kits.js";
import { prefabNodes } from "../prefabs.js";
import { lightingOps } from "../presets/lighting.js";
import type { DocSection, ProjectStore } from "../project/store.js";
import { TEMPLATES } from "../templates.js";
import type { BuildResult } from "./format.js";
import { documentContracts, isInstalled, performInstall } from "./kits.js";
import { safe, text } from "./util.js";
import { builtModelPaths } from "./world.js";

export function registerTemplateTool(server: McpServer, bridge: StudioBridge, store: ProjectStore, kitsDir?: string): void {
  server.registerTool(
    "project_from_template",
    {
      description: "Começa um jogo por template (kits, mapa base, luz, documentos e tarefas). Sem name: lista.",
      inputSchema: { name: z.string().optional(), projectName: z.string().optional() },
    },
    safe(async ({ name, projectName }) => {
      if (!name) {
        return text(Object.entries(TEMPLATES).map(([n, t]) => `- ${n}: ${t.title} — ${t.description}`).join("\n"));
      }
      const template = TEMPLATES[name];
      if (!template) throw new Error(`template "${name}" não existe. Disponíveis: ${Object.keys(TEMPLATES).join(", ")}`);
      const log: string[] = [];

      if (!(await store.exists())) {
        await store.init({ name: projectName ?? template.title, genre: template.genre, pitch: template.description });
        log.push(`Projeto "${projectName ?? template.title}" criado.`);
      }

      // Kits: dependências primeiro; só instala o que ainda não está no lugar.
      const allKits = loadKits(kitsDir);
      const options = Object.fromEntries(template.kits.map((k) => [k.name, k.options ?? {}]));
      const toInstall = [];
      for (const kitName of installOrder(allKits, template.kits.map((k) => k.name))) {
        const kit = allKits.get(kitName)!;
        if (!(await isInstalled(bridge, kit))) toInstall.push(kit);
      }
      const installed = await performInstall(bridge, toInstall, options);
      await documentContracts(store, toInstall);
      log.push(`Kits: ${installed.map((i) => i.kit).join(", ") || "já estavam instalados"}.`);

      for (const params of template.terrain ?? []) {
        await bridge.call("terrain", params, 180_000);
        log.push(`Terreno: ${String(params.kind ?? params.action)}.`);
      }

      let created = 0;
      const errors: string[] = [];
      for (const { parent, nodes } of template.world) {
        const r = (await bridge.call("build", { parent, nodes }, 120_000)) as BuildResult;
        created += r.createdCount ?? 0;
        for (const e of r.errors ?? []) errors.push(`${e.path ?? "?"}${e.property ? `.${e.property}` : ""}: ${e.error}`);
      }
      for (const p of template.prefabs) {
        const { nodes, modelNames, folder } = prefabNodes({ count: 1, radius: 30, scale: 1, seed: 1, ...p });
        const parent = p.parent ?? "Workspace";
        const r = (await bridge.call("build", { parent, nodes, uniqueNames: true }, 120_000)) as BuildResult;
        created += r.createdCount ?? 0;
        await bridge.call("snap_to_ground", { paths: builtModelPaths(r, parent, modelNames, folder) }, 60_000);
      }
      log.push(`Mapa base: ${created} instâncias.${errors.length ? ` Erros: ${errors.join("; ")}` : ""}`);

      await bridge.call("batch", { ops: lightingOps(template.lighting), atomic: true }, 30_000);
      log.push(`Iluminação: ${template.lighting}.`);

      for (const [section, content] of Object.entries(template.docs)) {
        await store.updateDoc(section as DocSection, content, "append");
      }

      const ids = new Map<string, string>();
      for (const t of template.tasks) {
        const task = await store.createTask({
          title: t.title,
          description: t.description,
          role: t.role,
          dependsOn: (t.dependsOn ?? []).map((k) => ids.get(k)!).filter(Boolean),
        });
        ids.set(t.key, task.id);
      }
      log.push(`Documentos atualizados e ${template.tasks.length} tarefas criadas (task_list ready=true).`);
      log.push("Próximo: studio_run_playtest para conferir o núcleo jogável e studio_view para ver o mapa.");
      return text(log.join("\n"));
    }),
  );
}
