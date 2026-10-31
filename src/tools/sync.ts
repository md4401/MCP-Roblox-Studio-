import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { StudioBridge } from "../bridge/server.js";
import {
  hashSource,
  isScriptClass,
  localChanges,
  normalizeSource,
  planPull,
  readLocal,
  readManifest,
  removeLocal,
  toFilePath,
  writeLocal,
  writeManifest,
  type StudioScript,
} from "../sync.js";
import { json, safe } from "./util.js";

interface ListScriptsResult {
  count: number;
  truncated: boolean;
  scripts: StudioScript[];
}

interface SourceResult {
  path: string;
  exists: boolean;
  className?: string;
  source?: string;
  notScript?: boolean;
}

interface SetSourceResult {
  path: string;
  ok: boolean;
  error?: string;
  created?: boolean;
  createdFolders?: string[];
}

const LONG = 180_000;

function list<T>(items: T[]): T[] | undefined {
  return items.length ? items : undefined;
}

export function registerSyncTools(server: McpServer, bridge: StudioBridge, scriptsDir: string): void {
  server.registerTool(
    "studio_pull_scripts",
    {
      title: "Baixar scripts para o disco",
      description:
        `Copia os scripts do Studio para arquivos .luau em ${scriptsDir} (Script -> .server.luau, LocalScript -> .client.luau, ` +
        "ModuleScript -> .luau, pastas iguais à hierarquia). Depois disso dá para usar Read/Grep/Edit do Claude Code e git nos " +
        "scripts e mandar as mudanças de volta com studio_push_scripts. Arquivos editados no disco desde o último sync não são " +
        "sobrescritos (conflito) a menos que force=true. Scripts que sumiram do Studio têm o arquivo removido se ele não foi editado.",
      inputSchema: {
        root: z.string().default("game").describe('Só os scripts sob este caminho (ex.: "ServerScriptService"). "game" = todos.'),
        force: z.boolean().default(false).describe("Sobrescreve arquivos editados no disco com a versão do Studio."),
      },
    },
    safe(async ({ root, force }) => {
      const studio = (await bridge.call("list_scripts", { root }, LONG)) as ListScriptsResult;
      const manifest = await readManifest(scriptsDir);
      const plan = await planPull(scriptsDir, manifest, studio.scripts, force, root);

      const updated: string[] = [];
      for (const item of plan.write) {
        const before = await readLocal(scriptsDir, item.rel);
        if (before === null || hashSource(before) !== item.entry.hash) {
          await writeLocal(scriptsDir, item.rel, item.source);
          updated.push(item.rel);
        }
        manifest.files[item.rel] = item.entry;
      }
      for (const rel of plan.remove) {
        await removeLocal(scriptsDir, rel);
        delete manifest.files[rel];
      }
      await writeManifest(scriptsDir, manifest);

      return json({
        dir: scriptsDir,
        scripts: plan.write.length,
        updated: updated.length,
        updatedFiles: list(updated.slice(0, 200)),
        removed: list(plan.remove),
        conflicts: list(plan.conflicts),
        conflictHint: plan.conflicts.length
          ? "Estes arquivos foram editados no disco desde o último sync e o Studio tem outra versão. Envie com studio_push_scripts ou use force=true para descartar a versão do disco."
          : undefined,
        deletedInStudioButEditedLocally: list(plan.keptDeleted),
        skipped: list(plan.skipped),
        truncated: studio.truncated || undefined,
      });
    }),
  );

  server.registerTool(
    "studio_push_scripts",
    {
      title: "Enviar scripts do disco para o Studio",
      description:
        `Envia para o Studio os arquivos .luau de ${scriptsDir} que mudaram desde o último sync (editados ou novos), numa ` +
        "única ação desfazível (Ctrl+Z). Se o script também mudou no Studio desde o último sync, é conflito e não é enviado " +
        "(a menos que force=true). Arquivos novos criam o script (e pastas que faltarem). Arquivos apagados no disco só são " +
        "listados: nada é apagado no Studio. Use dryRun=true para ver o que seria enviado.",
      inputSchema: {
        files: z
          .array(z.string())
          .optional()
          .describe("Só estes arquivos (caminho relativo, ex.: ServerScriptService/Loja/LojaServer.server.luau). Padrão: todos os alterados."),
        force: z.boolean().default(false).describe("Envia mesmo se o script mudou no Studio desde o último sync."),
        dryRun: z.boolean().default(false),
        createFolders: z.boolean().default(true).describe("Cria Folders que faltarem no caminho de arquivos novos."),
      },
    },
    safe(async ({ files, force, dryRun, createFolders }) => {
      const manifest = await readManifest(scriptsDir);
      const { changes, deleted, invalid } = await localChanges(scriptsDir, manifest);
      const wanted = files ? new Set(files.map((f) => f.replace(/\\/g, "/"))) : null;
      const selected = wanted ? changes.filter((c) => wanted.has(c.rel)) : changes;
      const missing = wanted ? [...wanted].filter((f) => !changes.some((c) => c.rel === f)) : [];

      const current = selected.length
        ? ((await bridge.call("get_sources", { paths: selected.map((c) => c.path) }, LONG)) as SourceResult[])
        : [];
      const toSend = [];
      const conflicts = [];
      for (const [i, change] of selected.entries()) {
        const studio = current[i];
        const studioHash = studio?.exists && studio.source !== undefined ? hashSource(studio.source) : null;
        const localHash = hashSource(change.source);
        let conflict: string | null = null;
        if (studio?.notScript) conflict = "existe no Studio, mas não é um script";
        else if (studioHash && studioHash !== localHash) {
          if (change.kind === "added") conflict = "já existe no Studio com outro código (faça studio_pull_scripts antes)";
          else if (studioHash !== change.baseHash) conflict = "mudou no Studio desde o último sync";
        }
        if (conflict && !(force && !studio?.notScript)) conflicts.push({ file: change.rel, path: change.path, reason: conflict });
        else toSend.push(change);
      }

      const report = {
        dir: scriptsDir,
        toSend: toSend.map((c) => ({ file: c.rel, path: c.path, kind: c.kind })),
        conflicts: list(conflicts),
        conflictHint: conflicts.length
          ? "Compare com studio_get_script_source, junte as mudanças no arquivo e envie de novo com force=true."
          : undefined,
        deletedLocally: list(deleted.map((d) => d.path)),
        deletedHint: deleted.length
          ? "Arquivos apagados no disco não apagam nada no Studio; use studio_delete_instance se for o caso."
          : undefined,
        invalidFiles: list(invalid),
        notChanged: list(missing),
      };
      if (dryRun || toSend.length === 0) return json({ ...report, sent: 0, dryRun: dryRun || undefined });

      const results = (await bridge.call(
        "set_sources",
        {
          files: toSend.map((c) => ({ path: c.path, className: c.className, source: c.source })),
          createFolders,
        },
        LONG,
      )) as SetSourceResult[];

      const failed = [];
      const createdFolders: string[] = [];
      for (const [i, change] of toSend.entries()) {
        const result = results[i];
        if (result?.ok) {
          manifest.files[change.rel] = { path: change.path, className: change.className, hash: hashSource(change.source) };
          createdFolders.push(...(result.createdFolders ?? []));
        } else {
          failed.push({ file: change.rel, error: result?.error ?? "sem resposta" });
        }
      }
      await writeManifest(scriptsDir, manifest);
      return json({
        ...report,
        sent: toSend.length - failed.length,
        failed: list(failed),
        createdFolders: list(createdFolders),
      });
    }),
  );

  server.registerTool(
    "studio_sync_status",
    {
      title: "Estado da sincronização",
      description:
        `Compara ${scriptsDir} com o Studio desde o último sync, como um "git status": o que mudou só no disco (enviar com ` +
        "studio_push_scripts), só no Studio (baixar com studio_pull_scripts), nos dois (conflito), e scripts novos ou apagados.",
      annotations: { readOnlyHint: true },
    },
    safe(async () => {
      const manifest = await readManifest(scriptsDir);
      const studio = (await bridge.call("list_scripts", { root: "game" }, LONG)) as ListScriptsResult;
      const { changes, deleted, invalid } = await localChanges(scriptsDir, manifest);
      const changedLocally = new Map(changes.map((c) => [c.rel, c]));

      const studioByRel = new Map<string, StudioScript>();
      for (const s of studio.scripts) {
        if (isScriptClass(s.className) && !s.ambiguous) studioByRel.set(toFilePath(s.path, s.className), s);
      }

      const localOnly: string[] = [];
      const studioOnly: string[] = [];
      const conflicts: string[] = [];
      const deletedInStudio: string[] = [];
      for (const [rel, entry] of Object.entries(manifest.files)) {
        const s = studioByRel.get(rel);
        const studioChanged = s?.source !== undefined && hashSource(normalizeSource(s.source)) !== entry.hash;
        const local = changedLocally.get(rel);
        if (!s) {
          deletedInStudio.push(rel);
        } else if (local && studioChanged) {
          if (hashSource(local.source) !== hashSource(s.source ?? "")) conflicts.push(rel);
        } else if (local) {
          localOnly.push(rel);
        } else if (studioChanged) {
          studioOnly.push(rel);
        }
      }
      const newLocal = changes.filter((c) => c.kind === "added").map((c) => c.rel);
      const newInStudio = [...studioByRel.keys()].filter((rel) => !manifest.files[rel] && !newLocal.includes(rel));

      const clean =
        !localOnly.length && !studioOnly.length && !conflicts.length && !newLocal.length && !newInStudio.length &&
        !deleted.length && !deletedInStudio.length;
      return json({
        dir: scriptsDir,
        lastSync: Object.keys(manifest.files).length ? manifest.updatedAt : "nunca (use studio_pull_scripts)",
        clean,
        changedLocally: list(localOnly),
        changedInStudio: list(studioOnly),
        conflicts: list(conflicts),
        newLocal: list(newLocal),
        newInStudio: list(newInStudio),
        deletedLocally: list(deleted.map((d) => d.path)),
        deletedInStudio: list(deletedInStudio),
        invalidFiles: list(invalid),
      });
    }),
  );
}
