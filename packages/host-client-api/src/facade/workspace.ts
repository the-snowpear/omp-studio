import type { ArtifactTextInput } from "@omp-studio/studio-protocol";
import { hostText, isHostLocaleZh } from "../locale.js";
import type {
  ClientCommandAccepted,
  ClientCommandRequest,
  ClientQueryRequest,
  ClientQueryResponse,
  CommandName,
  CommandInput,
  CommandReceipt,
  ExtensibilityReadModel,
  McpLogsReadModel,
  McpReadModel,
  AgentDefinitionsReadModel,
  QueryName,
  WorkspaceId,
  WorkspaceListReadModel,
  GitExecuteInput,
  GitHubExecuteInput,
  GitOperationResult,
  GitHubOperationResult,
} from "@omp-studio/client-contract";
import { isSystemFilePath } from "@omp-studio/client-contract";
import {
  toClientError,
  type HostWorkspaceFileService,
  type HostSystemFileService,
  type HostGitService,
  type HostGitHubService,
} from "../services.js";
import { clientError, unavailableError, type FacadeContext } from "./shared.js";

/** Transcript path probes are bounded per request; the Renderer batches by frame. */
const PATH_RESOLVE_LIMIT = 96;

type AgentDefinitionsCommandName =
  | "agents.definition.upsert"
  | "agents.definition.delete"
  | "agents.definition.configure";

const QUERY_NAMES = new Set<QueryName>([
  "canvas.projects.list", "canvas.project.read", "canvas.project.runs",
  "timeTravel.settings.get", "timeTravel.storage.get", "timeTravel.timeline.read",
  "timeTravel.restore.preview", "commit.draft.prepare", "commit.draft.read",
  "commit.draft.preview", "commit.draft.release", "agent.spawn.options.read",
  "agent.messages.list", "agent.peers.list", "extensions.links.list", "artifacts.text.read",
  "artifacts.list", "artifacts.storage.get", "skills.get",
  "mcp.get", "mcp.logs.get", "agents.definitions.get",
  "projects.list", "fs.places", "fs.list",
  "fs.file.inspect", "fs.file.readText", "fs.file.readChunk",
  "workspace.file.inspect", "workspace.file.readText", "workspace.file.readChunk",
  "workspace.paths.resolve", "workspace.fileTree", "git.toolchain.get",
  "git.repository.get", "git.repository.summary", "git.diff.get",
  "git.branches.list", "git.worktrees.list", "git.remotes.list",
  "git.log.list", "git.commit.changes", "git.commit.diff",
  "github.repositories.list", "github.items.list", "github.items.get",
  "github.discussion.list", "github.pr.files", "github.pr.diff",
  "github.auth.get", "github.pr.list", "github.pr.get",
  "github.pr.checks",
  "gitlab.repositories.list", "gitlab.auth.get", "gitlab.items.list", "gitlab.items.get", "gitlab.discussion.list",
  "gitlab.mr.files", "gitlab.mr.diff", "gitlab.pipelines.list", "gitlab.pipeline.get",
]);

const COMMAND_PREFIXES = [
  "canvas.", "timeTravel.", "workspace.", "fs.", "git.", "github.", "gitlab.", "forge.",
  "commit.", "artifacts.", "annotations.", "resource.", "services.", "extensions.",
  "skills.", "plugins.", "mcp.", "todo.", "agents.", "agent.", "templates.",
];

/** Host workspace resources, files, source control and extensibility. */
export class WorkspaceFacade {

  /** Last workspace list seen; feeds the bootstrap selection (`projects.list` wins in the Renderer). */
  #lastWorkspaceModel: WorkspaceListReadModel | undefined;

  readonly #context: FacadeContext;

  constructor(context: FacadeContext) {
    this.#context = context;
  }

  handlesQuery(name: QueryName): boolean {
    return QUERY_NAMES.has(name);
  }

  handlesCommand(name: CommandName): boolean {
    return COMMAND_PREFIXES.some(prefix => name.startsWith(prefix));
  }

  async query(request: ClientQueryRequest): Promise<ClientQueryResponse | undefined> {
    switch (request.queryName) {
      case "canvas.projects.list":
      case "canvas.project.read":
      case "canvas.project.runs": {
        const service = this.#context.options.canvas;
        if (!service) throw unavailableError(hostText("此 Host 不支持画布项目", "Canvas projects are unavailable on this Host"));
        const result = request.queryName === "canvas.projects.list" ? await service.list()
          : request.queryName === "canvas.project.runs" ? await service.runs(request.input as { projectId: string })
          : await service.read(request.input as { projectId: string });
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "timeTravel.settings.get": {
        const service = this.#context.options.timeTravel;
        if (!service) throw unavailableError("Time Travel is unavailable");
        return { ok: true, queryName: request.queryName, result: await service.settings() } as ClientQueryResponse;
      }
      case "timeTravel.storage.get": {
        const service = this.#context.options.timeTravel;
        if (!service) throw unavailableError("Time Travel is unavailable");
        return { ok: true, queryName: request.queryName, result: await service.storage() } as ClientQueryResponse;
      }
      case "timeTravel.timeline.read": {
        const service = this.#context.options.timeTravel;
        if (!service) throw unavailableError("Time Travel is unavailable");
        return { ok: true, queryName: request.queryName, result: await service.timeline(request.input as import("@omp-studio/client-contract").QueryInput<"timeTravel.timeline.read">) } as ClientQueryResponse;
      }
      case "timeTravel.restore.preview": {
        const service = this.#context.options.timeTravel;
        if (!service) throw unavailableError("Time Travel is unavailable");
        return { ok: true, queryName: request.queryName, result: await service.preview(request.input as import("@omp-studio/client-contract").QueryInput<"timeTravel.restore.preview">) } as ClientQueryResponse;
      }
      case "commit.draft.prepare":
      case "commit.draft.read":
      case "commit.draft.preview":
      case "commit.draft.release":
      case "agent.spawn.options.read":
      case "agent.messages.list":
      case "agent.peers.list":
      case "extensions.links.list": {
        return this.#context.runtime.readRuntimeView(request);
      }
      case "artifacts.text.read": {
        const service = this.#context.options.artifacts;
        if (!service?.readText) throw clientError("CAPABILITY_UNAVAILABLE", "Artifact text is unavailable");
        return { ok: true, queryName: request.queryName, result: await service.readText((request.input as { artifactId: string }).artifactId) } as ClientQueryResponse;
      }
      case "artifacts.list":
      case "artifacts.storage.get": {
        const service = this.#context.options.artifacts;
        if (!service) throw clientError("CAPABILITY_UNAVAILABLE", "The artifact library is not available on this Host");
        const result = request.queryName === "artifacts.list"
          ? await service.list(request.input as import("@omp-studio/client-contract").ArtifactListInput)
          : await service.state();
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "skills.get": {
        const result = await this.#querySkills();
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "mcp.get": {
        const result = await this.#queryMcp();
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "mcp.logs.get": {
        const result = await this.#queryMcpLogs(request.input as { readonly name: string });
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "agents.definitions.get": {
        const result = await this.#queryAgentDefinitions();
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "projects.list": {
        const result = await this.#queryProjects();
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "fs.places":
      case "fs.list":
      case "fs.file.inspect":
      case "fs.file.readText":
      case "fs.file.readChunk": {
        const service = this.#context.options.systemFiles;
        if (!service) throw clientError("CAPABILITY_UNAVAILABLE", hostText("此 Host 不支持文件浏览器，请更新 Host", "This Host does not support the file browser; please update the Host"));
        const input = request.input as import("@omp-studio/client-contract").SystemFileChunkInput;
        const result = request.queryName === "fs.places" ? await service.places()
          : request.queryName === "fs.list" ? await service.list(request.input as import("@omp-studio/client-contract").SystemListInput)
          : request.queryName === "fs.file.inspect" ? await service.inspect(input)
          : request.queryName === "fs.file.readText" ? await service.readText(input) : await service.readChunk(input);
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "workspace.file.inspect":
      case "workspace.file.readText":
      case "workspace.file.readChunk": {
        const service = this.#context.options.workspaceFiles;
        const input = request.input as import("@omp-studio/client-contract").WorkspaceFileChunkInput;
        if (!service?.inspect || !service.readText || !service.readChunk) throw clientError("CAPABILITY_UNAVAILABLE", hostText("此 Host 不支持文件查看，请更新 Host", "This Host does not support file viewing; please update the Host"));
        const result = request.queryName === "workspace.file.inspect" ? await service.inspect(input)
          : request.queryName === "workspace.file.readText" ? await service.readText(input) : await service.readChunk(input);
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "workspace.paths.resolve": {
        const input = request.input as import("@omp-studio/client-contract").WorkspacePathResolveInput;
        const workspaceFiles = this.#context.options.workspaceFiles, systemFiles = this.#context.options.systemFiles;
        if (!workspaceFiles?.resolveAll && !systemFiles?.resolveAll) {
          throw clientError("CAPABILITY_UNAVAILABLE", hostText("此 Host 不能解析文件路径，请更新 Host", "This Host cannot resolve file paths; please update the Host"));
        }
        const relative: string[] = [], absolute: string[] = [];
        for (const path of input.paths.slice(0, PATH_RESOLVE_LIMIT)) {
          if (typeof path !== "string" || path.length === 0) continue;
          (isSystemFilePath(path) ? absolute : relative).push(path);
        }
        const explicit = input.explicit === true;
        const [workspace, system] = await Promise.all([
          relative.length > 0 ? workspaceFiles?.resolveAll?.({ workspaceId: input.workspaceId, paths: relative, explicit }) : undefined,
          absolute.length > 0 ? systemFiles?.resolveAll?.({ paths: absolute, explicit }) : undefined,
        ]);
        return { ok: true, queryName: request.queryName, result: { resolutions: [...(workspace ?? []), ...(system ?? [])] } } as ClientQueryResponse;
      }
      case "workspace.fileTree": {
        const service = this.#context.options.workspaceFiles;
        if (service === undefined) throw clientError("CAPABILITY_UNAVAILABLE", "workspace.fileTree is not available on this Host");
        const result = await service.get(request.input as { readonly workspaceId: WorkspaceId; readonly path?: string });
        return { ok: true, queryName: request.queryName, result } as ClientQueryResponse;
      }
      case "git.toolchain.get": {
        const service = this.#requireGit(request.queryName);
        return { ok: true, queryName: request.queryName, result: await service.toolchain() } as ClientQueryResponse;
      }
      case "git.repository.get": {
        const service = this.#requireGit(request.queryName);
        return { ok: true, queryName: request.queryName, result: await service.repository(request.input as { readonly workspaceId: WorkspaceId }) } as ClientQueryResponse;
      }
      case "git.repository.summary": {
        const service = this.#requireGit(request.queryName);
        if (!service.summary) throw unavailableError("Git summary is unavailable on this Host");
        return { ok: true, queryName: request.queryName, result: await service.summary(request.input as { workspaceId: WorkspaceId }) } as ClientQueryResponse;
      }
      case "git.diff.get": {
        const service = this.#requireGit(request.queryName);
        return { ok: true, queryName: request.queryName, result: await service.diff(request.input as never) } as ClientQueryResponse;
      }
      case "git.branches.list": {
        const service = this.#requireGit(request.queryName);
        return { ok: true, queryName: request.queryName, result: await service.branches(request.input as { readonly workspaceId: WorkspaceId }) } as ClientQueryResponse;
      }
      case "git.worktrees.list": {
        const service = this.#requireGit(request.queryName);
        return { ok: true, queryName: request.queryName, result: await service.worktrees(request.input as { readonly workspaceId: WorkspaceId }) } as ClientQueryResponse;
      }
      case "git.remotes.list": {
        const service = this.#requireGit(request.queryName);
        return { ok: true, queryName: request.queryName, result: await service.remotes(request.input as { readonly workspaceId: WorkspaceId }) } as ClientQueryResponse;
      }
      case "git.log.list": {
        const service = this.#requireGit(request.queryName);
        return { ok: true, queryName: request.queryName, result: await service.log(request.input as { readonly workspaceId: WorkspaceId; readonly limit?: number; readonly skip?: number }) } as ClientQueryResponse;
      }
      case "git.commit.changes": {
        const service = this.#requireGit(request.queryName);
        return { ok: true, queryName: request.queryName, result: await service.commitChanges(request.input as { readonly workspaceId: WorkspaceId; readonly oid: string }) } as ClientQueryResponse;
      }
      case "git.commit.diff": {
        const service = this.#requireGit(request.queryName);
        return { ok: true, queryName: request.queryName, result: await service.commitDiff(request.input as { readonly workspaceId: WorkspaceId; readonly oid: string; readonly path: string }) } as ClientQueryResponse;
      }
      case "gitlab.repositories.list":
      case "gitlab.auth.get":
      case "gitlab.items.list":
      case "gitlab.items.get":
      case "gitlab.discussion.list":
      case "gitlab.mr.files":
      case "gitlab.mr.diff":
      case "gitlab.pipelines.list":
      case "gitlab.pipeline.get": {
        const service = this.#context.options.gitlab;
        if (!service) throw clientError("CAPABILITY_UNAVAILABLE", hostText("此 Host 未提供 GitLab 协作读取", "GitLab collaboration is unavailable on this Host"));
        return { ok: true, queryName: request.queryName, result: await service.query(request.queryName, request.input as never) } as ClientQueryResponse;
      }
      case "github.repositories.list": return { ok: true, queryName: request.queryName, result: await this.#requireGithub(request.queryName).repositories(request.input as never) } as ClientQueryResponse;
      case "github.items.list": return { ok: true, queryName: request.queryName, result: await this.#requireGithub(request.queryName).items(request.input as never) } as ClientQueryResponse;
      case "github.items.get": return { ok: true, queryName: request.queryName, result: await this.#requireGithub(request.queryName).item(request.input as never) } as ClientQueryResponse;
      case "github.discussion.list": return { ok: true, queryName: request.queryName, result: await this.#requireGithub(request.queryName).discussion(request.input as never) } as ClientQueryResponse;
      case "github.pr.files": return { ok: true, queryName: request.queryName, result: await this.#requireGithub(request.queryName).files(request.input as never) } as ClientQueryResponse;
      case "github.pr.diff": return { ok: true, queryName: request.queryName, result: await this.#requireGithub(request.queryName).fileDiff(request.input as never) } as ClientQueryResponse;
      case "github.auth.get": {
        const service = this.#requireGithub(request.queryName);
        return { ok: true, queryName: request.queryName, result: await service.auth(request.input as { readonly workspaceId?: WorkspaceId }) } as ClientQueryResponse;
      }
      case "github.pr.list": {
        const service = this.#requireGithub(request.queryName);
        return { ok: true, queryName: request.queryName, result: await service.pullRequests(request.input as never) } as ClientQueryResponse;
      }
      case "github.pr.get": {
        const service = this.#requireGithub(request.queryName);
        return { ok: true, queryName: request.queryName, result: await service.pullRequest(request.input as never) } as ClientQueryResponse;
      }
      case "github.pr.checks": {
        const service = this.#requireGithub(request.queryName);
        return { ok: true, queryName: request.queryName, result: await service.checks(request.input as never) } as ClientQueryResponse;
      }
    }
  }

  async command(request: ClientCommandRequest): Promise<ClientCommandAccepted> {
    switch (request.commandName) {
      case "canvas.project.create": {
        const service = this.#context.options.canvas;
        if (!service) throw unavailableError(hostText("此 Host 不支持画布项目", "Canvas projects are unavailable on this Host"));
        return this.#context.commandLocalTask(request, () => service.create(request.input as CommandInput<"canvas.project.create">));
      }
      case "canvas.project.rename": {
        const service = this.#context.options.canvas;
        if (!service) throw unavailableError(hostText("此 Host 不支持画布项目", "Canvas projects are unavailable on this Host"));
        return this.#context.commandLocalTask(request, () => service.rename(request.input as CommandInput<"canvas.project.rename">));
      }
      case "canvas.project.save": {
        const service = this.#context.options.canvas;
        if (!service) throw unavailableError(hostText("此 Host 不支持画布项目", "Canvas projects are unavailable on this Host"));
        return this.#context.commandLocalTask(request, () => service.save(request.input as CommandInput<"canvas.project.save">));
      }
      case "canvas.project.ensureSession": {
        const service = this.#context.options.canvas;
        if (!service) throw unavailableError(hostText("此 Host 不支持画布项目", "Canvas projects are unavailable on this Host"));
        return this.#context.commandLocalTask(request, () => service.ensureSession(request.input as CommandInput<"canvas.project.ensureSession">));
      }
      case "canvas.project.delete": {
        const service = this.#context.options.canvas;
        if (!service) throw unavailableError(hostText("此 Host 不支持画布项目", "Canvas projects are unavailable on this Host"));
        return this.#context.commandLocalTask(request, () => service.delete(request.input as CommandInput<"canvas.project.delete">));
      }
      case "canvas.project.start": {
        const service = this.#context.options.canvas;
        if (!service) throw clientError("CAPABILITY_UNAVAILABLE", hostText("此 Host 不支持画布项目", "Canvas projects are unavailable on this Host"));
        return this.#context.commandLocalTask(request, () => service.start(request.input as CommandInput<"canvas.project.start">));
      }
      case "canvas.project.releaseRun": {
        const service = this.#context.options.canvas;
        if (!service) throw clientError("CAPABILITY_UNAVAILABLE", hostText("此 Host 不支持画布项目", "Canvas projects are unavailable on this Host"));
        return this.#context.commandLocalTask(request, () => service.releaseRun(request.input as CommandInput<"canvas.project.releaseRun">));
      }
      case "timeTravel.settings.set": {
        const service = this.#context.options.timeTravel;
        if (!service) throw unavailableError("Time Travel is unavailable");
        return this.#context.commandLocalTask(request, () => service.updateSettings(request.input as import("@omp-studio/client-contract").CommandInput<"timeTravel.settings.set">));
      }
      case "timeTravel.restore": {
        const service = this.#context.options.timeTravel;
        if (!service) throw unavailableError("Time Travel is unavailable");
        return this.#context.commandLocalTask(request, () => service.restore(request.input as import("@omp-studio/client-contract").TimeTravelRestoreInput));
      }
      case "timeTravel.cleanup": {
        const service = this.#context.options.timeTravel;
        if (!service) throw unavailableError("Time Travel is unavailable");
        return this.#context.commandLocalTask(request, () => service.cleanup((request.input as import("@omp-studio/client-contract").CommandInput<"timeTravel.cleanup">).scope));
      }
      case "workspace.open":
      case "workspace.openPath":
      case "workspace.forgetUnavailable":
      case "workspace.remove":
      case "workspace.move":
      case "workspace.pick": {
        return this.#commandWorkspace(request as ClientCommandRequest<"workspace.open" | "workspace.pick" | "workspace.openPath" | "workspace.forgetUnavailable" | "workspace.remove" | "workspace.move">);
      }
      case "workspace.file.writeText":
      case "fs.file.writeText":
      case "fs.directory.create":
      case "fs.rename":
      case "fs.trash":
      case "workspace.file.create":
      case "workspace.directory.create": {
        return this.#commandWorkspaceFile(request as ClientCommandRequest<"workspace.file.create" | "workspace.directory.create" | "workspace.file.writeText" | "fs.file.writeText" | "fs.directory.create" | "fs.rename" | "fs.trash">);
      }
      case "artifacts.saveText": {
        const service = this.#context.options.artifacts;
        if (!service?.saveText) throw clientError("CAPABILITY_UNAVAILABLE", "Artifact text storage is unavailable");
        const input = request.input as ArtifactTextInput;
        return this.#context.commandLocalTask(request, () => service.saveText!(input));
      }
      case "artifacts.delete": {
        const service = this.#context.options.artifacts;
        if (!service) throw clientError("CAPABILITY_UNAVAILABLE", "The artifact library is not available on this Host");
        const { artifactId } = request.input as { artifactId: string };
        if (typeof artifactId !== "string" || !/^[a-f0-9-]{36}$/u.test(artifactId)) throw clientError("INVALID_ARGUMENT", "Invalid artifact ID");
        return this.#context.commandLocalTask(request, async () => {
          await service.remove(artifactId);
          return { deleted: true, artifactId };
        });
      }
      case "plugins.setEnabled":
      case "skills.setEnabled":
      case "skills.reveal":
      case "skills.revealRoot": {
        return this.#commandExtensibility(
          request as ClientCommandRequest<"plugins.setEnabled" | "skills.setEnabled" | "skills.reveal" | "skills.revealRoot">,
        );
      }
      case "mcp.setInstructions":
      case "mcp.setEnabled":
      case "mcp.refresh":
      case "mcp.test": {
        return this.#commandMcp(request as ClientCommandRequest<"mcp.setEnabled" | "mcp.setInstructions" | "mcp.refresh" | "mcp.test">);
      }
      case "agents.definition.upsert":
      case "agents.definition.delete":
      case "agents.definition.configure": {
        return this.#commandAgentDefinitions(request as ClientCommandRequest<AgentDefinitionsCommandName>);
      }
      case "git.execute": return this.#commandGit(request as ClientCommandRequest<"git.execute">);
      case "github.execute": return this.#commandGithub(request as ClientCommandRequest<"github.execute">);
      default:
        return this.#context.runtime.dispatchRuntimeCommand(request);
    }
  }

  get lastWorkspaceModel(): WorkspaceListReadModel | undefined {
    return this.#lastWorkspaceModel;
  }

  bindEvents(): void {
    const options = this.#context.options;
    this.#context.subscriptions.gitProgress = options.git?.onProgress?.((progress) => {
      this.#context.bus.emit({ kind: "operation.progress", progress });
    });
    const offGit = options.git?.onExternalRepositoryChange?.((change) => {
      this.#context.bus.emit({
        kind: "git.repository.changed",
        repository: { workspaceId: change.workspaceId, reason: "external" },
      });
    });
    const offForge = options.onForgeChanged?.(workspaceId => this.#context.bus.emit({
      kind: "git.repository.changed", repository: { workspaceId, reason: "collaboration" },
    }));
    this.#context.subscriptions.gitExternal = () => { offGit?.(); offForge?.(); };
    this.#context.subscriptions.githubProgress = options.github?.onProgress?.((progress) => {
      this.#context.bus.emit({ kind: "operation.progress", progress });
    });
  }

  #requireGit(name: string): HostGitService {
    const service = this.#context.options.git;
    if (service === undefined) throw clientError("CAPABILITY_UNAVAILABLE", `${name} is not available: no Git adapter is wired`);
    return service;
  }

  #requireGithub(name: string): HostGitHubService {
    const service = this.#context.options.github;
    if (service === undefined) throw clientError("CAPABILITY_UNAVAILABLE", `${name} is not available: no GitHub adapter is wired`);
    return service;
  }

  async #commandGit(request: ClientCommandRequest<"git.execute">): Promise<ClientCommandAccepted> {
    return this.#commandHostOperation(request, this.#requireGit(request.commandName), "git");
  }

  async #commandGithub(request: ClientCommandRequest<"github.execute">): Promise<ClientCommandAccepted> {
    return this.#commandHostOperation(request, this.#requireGithub(request.commandName), "github");
  }

  async #commandHostOperation(
    request: ClientCommandRequest<"git.execute"> | ClientCommandRequest<"github.execute">,
    service: HostGitService | HostGitHubService,
    domain: "git" | "github",
  ): Promise<ClientCommandAccepted> {
    const acceptedAt = this.#context.options.diagnostics.now();
    const replay = this.#context.registry.accept(request as ClientCommandRequest, acceptedAt);
    if (replay !== undefined) {
      this.#context.replayTerminal(replay, request.requestId);
      return { commandName: request.commandName, requestId: request.requestId, status: "accepted", acceptedAt: replay.acceptedAt } as ClientCommandAccepted;
    }
    const accepted = { commandName: request.commandName, requestId: request.requestId, status: "accepted" as const, acceptedAt };
    this.#context.bus.emit({ kind: "command.accepted", accepted });
    void (async () => {
      try {
        const result: GitOperationResult | GitHubOperationResult = domain === "git"
          ? await (service as HostGitService).execute(request.input as GitExecuteInput, request.requestId)
          : await (service as HostGitHubService).execute(request.input as GitHubExecuteInput, request.requestId);
        this.#context.emitTerminal(request.requestId, { requestId: request.requestId, commandName: request.commandName, status: "completed", result, observedAt: this.#context.options.diagnostics.now() } as CommandReceipt);
        const changesLocalRepository = domain === "git" || (domain === "github" && request.input.operation.kind === "pr.checkout");
        if (changesLocalRepository && request.input.workspaceId !== undefined) {
          const repository = domain === "git" ? (result as GitOperationResult).repository : undefined;
          this.#context.bus.emit({
            kind: "git.repository.changed",
            repository: {
              workspaceId: request.input.workspaceId,
              ...(repository?.repositoryId === undefined ? {} : { repositoryId: repository.repositoryId }),
              ...(repository?.revision === undefined ? {} : { revision: repository.revision }),
              reason: "command",
            },
          });
        }
      } catch (error) {
        this.#context.emitTerminal(request.requestId, { requestId: request.requestId, commandName: request.commandName, status: "failed", error: toClientError(error), observedAt: this.#context.options.diagnostics.now() } as CommandReceipt);
      }
    })();
    return accepted as ClientCommandAccepted;
  }

  async #queryProjects(): Promise<WorkspaceListReadModel> {
    const service = this.#context.options.workspaces;
    if (service === undefined) {
      return { workspaces: [] };
    }
    const model = await service.list();
    this.#lastWorkspaceModel = model;
    return model;
  }

  #sharedProjectRead<T>(name: string, run: () => T | Promise<T>): Promise<T> {
    return this.#context.options.projectReads?.read(`${this.#context.options.workspaceCwd?.()}\0${name}\0${isHostLocaleZh() ? "zh" : "en"}`, run) ?? Promise.resolve(run());
  }

  async #querySkills(): Promise<ExtensibilityReadModel> {
    const service = this.#context.options.extensibility;
    if (service === undefined) {
      return {
        skills: [],
        plugins: [],
        warnings: [],
        generatedAt: this.#context.options.diagnostics.now(),
        unavailableReason: hostText("Host 未接入技能 / 插件适配器。", "Host skills/plugins adapter is not wired up."),
      };
    }
    return this.#sharedProjectRead("skills", service.get.bind(service));
  }

  async #queryMcp(): Promise<McpReadModel> {
    const service = this.#context.options.mcp;
    if (service === undefined) {
      return {
        servers: [],
        warnings: [],
        generatedAt: this.#context.options.diagnostics.now(),
        unavailableReason: hostText("Host 未接入 MCP 适配器。", "Host MCP adapter is not wired up."),
      };
    }
    return service.get();
  }

  async #queryMcpLogs(input: { readonly name: string }): Promise<McpLogsReadModel> {
    const service = this.#context.options.mcp;
    if (service === undefined) {
      throw clientError("CAPABILITY_UNAVAILABLE", "mcp.logs.get is not available: no MCP adapter is wired");
    }
    return service.logs(input);
  }

  async #queryAgentDefinitions(): Promise<AgentDefinitionsReadModel> {
    const service = this.#context.options.agentDefinitions;
    if (service === undefined) {
      return {
        agents: [],
        warnings: [],
        builtinToolNames: [],
        roleAliases: [],
        projectScopeAvailable: false,
        generatedAt: this.#context.options.diagnostics.now(),
        unavailableReason: hostText("Host 未接入子代理定义适配器。", "Host subagent definitions adapter is not wired up."),
      };
    }
    return service.get();
  }

  /**
   * Shared gate for the whole-package/whole-skill toggles: an explicit
   * injected extensibility service is required before anything is accepted;
   * a missing seam fails closed with CAPABILITY_UNAVAILABLE and no fake
   * completion is ever published. Like `models.*`, these are Host-owned
   * disk mutations and never require a Runtime snapshot.
   */
  async #commandExtensibility(
    request: ClientCommandRequest<"plugins.setEnabled" | "skills.setEnabled" | "skills.reveal" | "skills.revealRoot">,
  ): Promise<ClientCommandAccepted> {
    const service = this.#context.options.extensibility;
    if (
      service?.setEnabled === undefined
      || service.setSkillEnabled === undefined
      || service.revealSkill === undefined
      || service.revealSkillRoot === undefined
    ) {
      throw clientError("CAPABILITY_UNAVAILABLE", `${request.commandName} is not available: no extensibility adapter is wired`);
    }
    return this.#context.commandLocalTask(request, () => {
      switch (request.commandName) {
        case "plugins.setEnabled": return service.setEnabled(request.input as never);
        case "skills.setEnabled": return service.setSkillEnabled(request.input as never);
        case "skills.reveal": return service.revealSkill(request.input as never);
        case "skills.revealRoot": return service.revealSkillRoot(request.input as never);
      }
    });
  }

  /**
   * MCP enable/disable, refresh, and one-shot probe: Host-owned; no Runtime required.
   */
  async #commandMcp(
    request: ClientCommandRequest<"mcp.setEnabled" | "mcp.setInstructions" | "mcp.refresh" | "mcp.test">,
  ): Promise<ClientCommandAccepted> {
    const service = this.#context.options.mcp;
    if (service === undefined) {
      throw clientError("CAPABILITY_UNAVAILABLE", `${request.commandName} is not available: no MCP adapter is wired`);
    }
    return this.#context.commandLocalTask(request, () => {
      switch (request.commandName) {
        case "mcp.setInstructions":
          if (!service.setInstructions) throw clientError("CAPABILITY_UNAVAILABLE", "MCP instructions are unavailable in this Host");
          return service.setInstructions(request.input as never);
        case "mcp.setEnabled": return service.setEnabled(request.input as never);
        case "mcp.refresh": return service.refresh(request.input as never);
        case "mcp.test": return service.test(request.input as never);
      }
    });
  }

  /**
   * Shared gate for task-agent definition mutations: an explicit injected
   * service is required before anything is accepted; a missing seam fails
   * closed with CAPABILITY_UNAVAILABLE. These are Host-owned disk writes
   * and never require a Runtime snapshot.
   */
  async #commandAgentDefinitions(
    request: ClientCommandRequest<AgentDefinitionsCommandName>,
  ): Promise<ClientCommandAccepted> {
    const service = this.#context.options.agentDefinitions;
    if (service === undefined) {
      throw clientError(
        "CAPABILITY_UNAVAILABLE",
        `${request.commandName} is not available: no agent-definitions adapter is wired`,
      );
    }
    return this.#context.commandLocalTask(request, () => {
      switch (request.commandName) {
        case "agents.definition.upsert": return service.upsert(request.input as never);
        case "agents.definition.delete": return service.delete(request.input as never);
        case "agents.definition.configure": return service.configure(request.input as never);
      }
    });
  }

  /**
   * Shared gate for the two workspace commands: an explicit injected
   * service is required before anything is accepted; a missing seam fails
   * closed with CAPABILITY_UNAVAILABLE and no fake completion is published.
   * User cancellation of `workspace.pick` surfaces as a failed receipt,
   * never as a fabricated success.
   */
  async #commandWorkspace(
    request: ClientCommandRequest<"workspace.open" | "workspace.pick" | "workspace.openPath" | "workspace.forgetUnavailable" | "workspace.remove" | "workspace.move">,
  ): Promise<ClientCommandAccepted> {
    const service = this.#context.options.workspaces;
    if (service === undefined) {
      throw clientError(
        "CAPABILITY_UNAVAILABLE",
        `${request.commandName} is not available: no workspaces adapter is wired`,
      );
    }
    return this.#context.commandLocalTask(request, async () => {
      if (request.commandName === "workspace.move") {
        if (!service.move) throw clientError("CAPABILITY_UNAVAILABLE", hostText("此 Host 不支持移动项目文件夹", "This Host cannot move project folders"));
        const result = await service.move((request as ClientCommandRequest<"workspace.move">).input);
        this.#lastWorkspaceModel = result;
        this.#context.bus.emit({ kind: "state.changed" });
        return result;
      }
      if (request.commandName === "workspace.openPath" && !service.openPath) throw clientError("CAPABILITY_UNAVAILABLE", hostText("此 Host 不支持从路径打开项目，请更新 Host", "This Host does not support opening projects by path; please update the Host"));
      if (request.commandName === "workspace.forgetUnavailable" && !service.forgetUnavailable) throw clientError("CAPABILITY_UNAVAILABLE", hostText("此 Host 不支持清理失效项目记录，请更新 Host", "This Host does not support forgetting unavailable projects; please update the Host"));
      if (request.commandName === "workspace.remove" && !service.remove) throw clientError("CAPABILITY_UNAVAILABLE", hostText("此 Host 不支持移除项目记录，请更新 Host", "This Host does not support removing project records; please update the Host"));
      const result = request.commandName === "workspace.forgetUnavailable"
        ? await service.forgetUnavailable!()
        : request.commandName === "workspace.openPath"
        ? await service.openPath!(request.input as { readonly path: string })
        : request.commandName === "workspace.remove"
          ? await service.remove!(request.input as { readonly workspaceId: WorkspaceId; readonly deleteSessions?: boolean })
          : request.commandName === "workspace.open"
          ? await service.open(request.input as { readonly workspaceId: WorkspaceId })
          : await service.pick(request.input as { readonly name?: string });
      this.#lastWorkspaceModel = result;
      return result;
    });
  }

  async #commandWorkspaceFile(
    request: ClientCommandRequest<"workspace.file.create" | "workspace.directory.create" | "workspace.file.writeText" | "fs.file.writeText" | "fs.directory.create" | "fs.rename" | "fs.trash">,
  ): Promise<ClientCommandAccepted> {
    const service = request.commandName.startsWith("fs.") ? this.#context.options.systemFiles : this.#context.options.workspaceFiles;
    if (service === undefined) {
      throw clientError("CAPABILITY_UNAVAILABLE", `${request.commandName} is not available: no workspace file adapter is wired`);
    }
    return this.#context.commandLocalTask(request, () => {
      switch (request.commandName) {
        case "fs.file.writeText":
          return (service as HostSystemFileService).writeText(request.input as import("@omp-studio/client-contract").SystemFileWrite);
        case "fs.directory.create":
          return (service as HostSystemFileService).createDirectory(request.input as { parent: string; name: string });
        case "fs.rename":
          return (service as HostSystemFileService).rename(request.input as { path: string; name: string });
        case "fs.trash": {
          const files = service as HostSystemFileService;
          if (!files.trash) throw clientError("CAPABILITY_UNAVAILABLE", hostText("此 Host 不支持回收站", "This Host does not support the recycle bin"));
          return files.trash(request.input as { paths: readonly string[] });
        }
        case "workspace.file.writeText": {
          const files = service as HostWorkspaceFileService;
          if (!files.writeText) throw clientError("CAPABILITY_UNAVAILABLE", hostText("此 Host 不支持文件保存，请更新 Host", "This Host does not support saving files; please update the Host"));
          return files.writeText(request.input as import("@omp-studio/client-contract").WorkspaceFileWrite);
        }
        case "workspace.file.create":
          return (service as HostWorkspaceFileService).createFile(request.input as { readonly workspaceId: WorkspaceId; readonly path: string });
        case "workspace.directory.create":
          return (service as HostWorkspaceFileService).createDirectory(request.input as { readonly workspaceId: WorkspaceId; readonly path: string });
      }
    });
  }
}
