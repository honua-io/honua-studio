/**
 * Orchestration: the piece that actually wires a chat tool-call intent to
 * composition state (honua-studio#7 build item 3). The flow, per tool call:
 *
 * ```
 * chat tool-call intent (CompositionToolCall)
 *   -> tool-bridge.ts's resolveToolCall()         [translation]
 *   -> EITHER
 *        (a) a live session is attached AND the resolved command has a
 *            server-tool counterpart (AD-8 authoritative path):
 *            call the honua_studio_* tool directly, refresh local
 *            composition state from the RETURNED draft (never assume the
 *            server applied exactly what was asked — read back what it
 *            says happened), OR
 *        (b) no live session, OR the command has no server-tool
 *            counterpart (pin/unpin/addAnnotation/removeAnnotation — not
 *            part of the server's StudioCompositionBody wire schema at all,
 *            see tool-bridge.ts's module doc): apply through the local
 *            reducer only (fixture/offline mode's only path; also how
 *            annotation/pin commands are always applied, live session or
 *            not)
 *   -> canvas re-render (CompositionController.apply/replaceState already
 *      notifies its subscribers — <honua-studio-canvas> is one)
 *   -> an ActivityLog entry recording the outcome
 * ```
 *
 * The generation-conflict path (path (a) above): a `failed_precondition`
 * from the server tool call reloads the draft, refreshes the visible state,
 * and reports the failed action. The agent or human must reconsider the
 * intent against the observed state; this layer does not retry it blindly.
 *
 * Never throws from {@link ToolCallOrchestrator.handleToolCall} — every
 * outcome (bridge failure, local reducer rejection, server tool failure) is
 * a typed {@link ToolCallOrchestrationResult} AND an activity-log entry, so
 * a host never has to wrap this call in its own try/catch to keep the UI
 * responsive.
 *
 * ## What `StudioAgentSession` supersedes here
 *
 * `@honua/studio-agent-sdk/agent-tools` now ships `createStudioAgentSession`, and the
 * pin carries it. It is the retirement target for this
 * module and for `elements/studio-chat-element.ts`'s turn loop, but it is
 * #40's work, not #30's — wiring it changes behavior (it is what finally
 * CLOSES the model turn: declaring tool definitions to the proxy and feeding
 * tool results back), and #30 deletes mirrors without changing behavior.
 * Concretely, when #40 lands:
 *
 *  - **Superseded.** The turn loop itself — streaming a turn, routing each
 *    tool call to the tool plane, feeding the result back, and deciding when
 *    the turn is done. `StudioAgentSession` owns that, with its own
 *    generation-conflict policy; this host refuses blind retries (`parseStudioDraftResult` is the SDK's counterpart to
 *    `studio-tools.ts`'s draft parsing).
 *  - **Not superseded.** Everything that makes a tool call land in *this*
 *    app: `tool-bridge.ts`'s command→tool translation and its
 *    client-local-only commands (pin/annotate), the reducer application,
 *    `CompositionController` refresh from the returned draft, and the
 *    `ActivityLog` entries. `StudioAgentSession` takes a tool plane; it does
 *    not take a composition engine.
 * - **Also ported with that session.** The SDK's `studio-agent` entrypoint
 *    carries verbatim ports of `./client.ts`, `./protocol.ts`, `./errors.ts`
 *    and `../chat/{ai-contract,sse-parser,sse-transport,transport,capabilities-client}.ts`
 *    (its own module docs say so). Those are mirrors and should go, but they
 *    go with the session that replaces their caller, not before it.
 *
 * @module
 */
import type { ActivityLog } from "../chat/activity-log.js";
import type { CompositionCommand } from "../composition/commands.js";
import type { CompositionController } from "../composition/controller.js";
import { historyCommand } from "../composition/history-command.js";
import { canonicalCompositionJson } from "../composition/model.js";
import { applyCompositionCommand, isCompositionCommandError } from "../composition/reducer.js";
import type { CompositionToolCall } from "../composition/tool-call.js";
import type { StudioApprovalPending } from "../lifecycle/approval-pending.js";
import {
  StudioLifecycleApprovalPendingError,
  isStudioLifecycleApprovalPending,
} from "../lifecycle/lifecycle-errors.js";
import type { McpClient } from "./client.js";
import { MAP_COMPOSITION_ENVELOPE, toCompositionDraftBody } from "./composition-envelope.js";
import { isMcpGenerationConflict } from "./errors.js";
import type { StudioMcpDraft, StudioMcpToolName, StudioPackageFamilyWire } from "./studio-tools.js";
import { StudioMcpToolClient, callStudioDraftTool, parseStudioDraftValue } from "./studio-tools.js";
import {
  type ToolBridgeErrorCode,
  applyStudioDraft,
  buildServerToolInvocation,
  resolveToolCall,
  toStudioCompositionBody,
} from "./tool-bridge.js";

export interface ToolCallOrchestratorLiveOptions {
  readonly client: McpClient;
  /** The Studio package key a lazily-created draft is filed under. Ignored when `draftId` is supplied (attaching to an existing draft). */
  readonly packageKey: string;
  readonly family?: StudioPackageFamilyWire;
  readonly schemaVersion?: string;
  /** Attach to an already-existing draft instead of lazily creating one on the first server-bound tool call. */
  readonly draftId?: string;
  readonly generation?: number;
}

export type ToolCallOrchestrationMode = "local" | "server";

export interface ToolCallOrchestrationSuccess {
  readonly ok: true;
  readonly toolName: string;
  readonly mode: ToolCallOrchestrationMode;
  readonly command: CompositionCommand;
  /** Present only for `mode: "server"` — the draft returned by the server tool call this command resolved to. */
  readonly draft?: StudioMcpDraft;
}

export type ToolCallOrchestrationErrorCode =
  | ToolBridgeErrorCode
  | "reducer-rejected"
  | "server-error"
  | "approval-pending";

export interface ToolCallOrchestrationFailure {
  readonly ok: false;
  readonly toolName: string;
  readonly code: ToolCallOrchestrationErrorCode;
  readonly reason: string;
  readonly pending?: StudioApprovalPending;
}

export type ToolCallOrchestrationResult = ToolCallOrchestrationSuccess | ToolCallOrchestrationFailure;

export interface ToolCallOrchestratorOptions {
  readonly controller: CompositionController;
  /** Shared with the chat console's own log, if the host wants composition entries interleaved with chat entries (`chatEl.activityLog`) — same "shared activity log" pattern the console already documents. Entries are appended if present; orchestration still works without one. */
  readonly activityLog?: ActivityLog;
  /** When present: the AD-8 authoritative path is used for every resolved command that has a server-tool counterpart. Omit for fixture/offline mode (every command applies through the local reducer only). */
  readonly live?: ToolCallOrchestratorLiveOptions;
  /** Maximum milliseconds a source-bound control waits for its layer before settling as rejected. Defaults to 30000. */
  readonly deferredControlTimeoutMs?: number;
}

interface DeferredControlCall {
  readonly toolName: string;
  readonly command: CompositionCommand & { readonly name: "addControl" };
  readonly serverToolName: StudioMcpToolName;
  readonly resolve: (result: ToolCallOrchestrationResult) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_DEFERRED_CONTROL_TIMEOUT_MS = 30_000;

/**
 * Wires tool-call intents to composition state — see the module doc for the
 * full flow. One instance per composition session (one `CompositionController`,
 * at most one live server draft).
 */
export class ToolCallOrchestrator {
  readonly #controller: CompositionController;
  readonly #activityLog: ActivityLog | undefined;
  readonly #deferredControlTimeoutMs: number;
  #live: ToolCallOrchestratorLiveOptions | undefined;
  #studioTools: StudioMcpToolClient | undefined;
  #draftId: string | undefined;
  #generation: number | undefined;
  #pendingApproval: StudioApprovalPending | undefined;
  #draftSetupGeneration = 0;
  #draftSetup: Promise<{ readonly draftId: string; readonly generation: number }> | undefined;
  /** Serializes server-bound calls so two rapid tool-call events never race the same draft's generation against each other. */
  #serverQueue: Promise<unknown> = Promise.resolve();
  /** Source-bound controls emitted before their layer; flushed after a returned draft makes the source resolvable. */
  #deferredControls: DeferredControlCall[] = [];

  public constructor(options: ToolCallOrchestratorOptions) {
    this.#controller = options.controller;
    this.#activityLog = options.activityLog;
    this.#deferredControlTimeoutMs = options.deferredControlTimeoutMs ?? DEFAULT_DEFERRED_CONTROL_TIMEOUT_MS;
    if (options.live) this.attachLiveSession(options.live);
  }

  /** The draft this session is composing against in live mode, or `undefined` (fixture/offline mode, or no draft created yet). */
  public get draftId(): string | undefined {
    return this.#draftId;
  }

  public get generation(): number | undefined {
    return this.#generation;
  }

  public get pendingApproval(): StudioApprovalPending | undefined {
    return this.#pendingApproval;
  }

  /** Clear a rejected approval hold before reloading the authoritative draft. */
  public discardApprovalHold(): void {
    this.#pendingApproval = undefined;
  }

  /** Read an existing draft after human approval; never replay the held mutation. */
  public async resumeLiveDraft(draftId: string): Promise<void> {
    const tools = this.#studioTools;
    const live = this.#live;
    const epoch = this.#draftSetupGeneration;
    const execute = async () => {
      if (!tools || !live) throw new Error("No live Studio editing session is attached.");
      if (epoch !== this.#draftSetupGeneration || live !== this.#live) {
        throw new Error("Live Studio editing session changed while reloading the draft.");
      }
      const draft = await tools.getDraft(draftId);
      if (epoch !== this.#draftSetupGeneration || live !== this.#live) {
        throw new Error("Live Studio editing session changed while reloading the draft.");
      }
      if (this.#pendingApproval && draft.draftId === this.#draftId && draft.generation <= (this.#generation ?? -1)) {
        throw new Error("The held map edit has not completed; approve it in the Inbox, then reload the draft.");
      }
      if (!this.acceptServerDraft(draft, "honua_studio_get_draft")) {
        throw new Error("The server returned an incomplete map draft.");
      }
      this.#pendingApproval = undefined;
    };
    const run = this.#serverQueue.then(execute);
    this.#serverQueue = run.catch(() => undefined);
    return run;
  }

  public get isLive(): boolean {
    return this.#live !== undefined;
  }

  /** Creates or resolves the authoritative draft before a model turn begins. */
  public async ensureLiveDraft(): Promise<{ readonly draftId: string; readonly generation: number }> {
    if (!this.#live) throw new Error("No live Studio editing session is attached.");
    return this.#ensureDraft();
  }

  /** Commit undo/redo to the current server generation before advancing the local history cursor. */
  public async applyHistoryAction(action: "undo" | "redo"): Promise<boolean> {
    const execute = async () => {
      const tools = this.#studioTools;
      const live = this.#live;
      if (!live || !tools) return action === "undo" ? this.#controller.undo() : this.#controller.redo();
      const history = this.#controller.history;
      const target = action === "undo" ? history.peekUndo() : history.peekRedo();
      if (!target) return false;
      const before = this.#controller.state;
      const sessionGeneration = this.#draftSetupGeneration;
      try {
        const { draftId } = await this.#ensureDraft();
        const current = await tools.getDraft(draftId);
        if (
          sessionGeneration !== this.#draftSetupGeneration ||
          this.#live !== live ||
          this.#controller.state !== before
        )
          return false;
        if (
          canonicalCompositionJson(toStudioCompositionBody(applyStudioDraft(current))) !==
          canonicalCompositionJson(toStudioCompositionBody(before))
        ) {
          throw new Error("The server draft changed outside this history; reload before undo or redo.");
        }
        if (
          canonicalCompositionJson(toStudioCompositionBody(before)) ===
          canonicalCompositionJson(toStudioCompositionBody(target))
        ) {
          return action === "undo" ? this.#controller.undo() : this.#controller.redo();
        }
        const command = historyCommand(before, target);
        if (!command)
          throw new Error("This history revision has no single bounded inverse tool; no state was changed.");
        const { name, ...arguments_ } = command;
        const resolution = resolveToolCall({ toolName: name, arguments: arguments_ });
        const invocation = resolution.ok
          ? buildServerToolInvocation(resolution, { draftId, generation: current.generation })
          : undefined;
        if (!invocation) throw new Error("This history revision has no server mutation tool.");
        const draft = await callStudioDraftTool(live.client, invocation.name, invocation.arguments);
        if (sessionGeneration !== this.#draftSetupGeneration) return false;
        this.#generation = draft.generation;
        if (
          this.#controller.state !== before ||
          canonicalCompositionJson(toStudioCompositionBody(applyStudioDraft(draft))) !==
            canonicalCompositionJson(toStudioCompositionBody(target))
        ) {
          this.#controller.replaceState(applyStudioDraft(draft, this.#controller.state));
          throw new Error("History changed during synchronization; showing the authoritative server draft.");
        }
        return action === "undo" ? this.#controller.undo() : this.#controller.redo();
      } catch (error) {
        if (sessionGeneration === this.#draftSetupGeneration && isStudioLifecycleApprovalPending(error))
          this.#pendingApproval = error.pending;
        this.#activityLog?.append("assistant_turn_error", {
          phase: "history-sync",
          action,
          errorMessage: errorMessage(error),
        });
        return false;
      }
    };
    const run = this.#serverQueue.then(execute);
    this.#serverQueue = run.catch(() => undefined);
    return run;
  }

  /** Retains an operation approval hold surfaced outside direct orchestrator tool calls (e.g. StudioAgentSession). */
  public retainPendingApproval(pending: StudioApprovalPending, toolName = "honua_studio_draft"): void {
    if (!this.#live) return;
    this.#pendingApproval = pending;
    this.#reject(toolName, "approval-pending", new StudioLifecycleApprovalPendingError(pending).message);
  }

  /** Refreshes local composition from a completed draft returned by StudioAgentSession; never applies pending or incomplete receipts. */
  public acceptServerDraft(draft: StudioMcpDraft, toolName = "honua_studio_draft"): boolean {
    if (!this.#live) return false;
    let validated: StudioMcpDraft;
    try {
      validated = parseStudioDraftValue(draft);
    } catch (error) {
      if (isStudioLifecycleApprovalPending(error)) {
        this.retainPendingApproval(error.pending, toolName);
      } else {
        this.#reject(toolName, "server-error", errorMessage(error));
      }
      return false;
    }
    this.#draftId = validated.draftId;
    this.#generation = validated.generation;
    this.#controller.replaceState(applyStudioDraft(validated, this.#controller.state));
    return true;
  }

  /** Attaches (or replaces) the live session. Passing `draftId`/`generation` skips lazy draft creation. */
  public attachLiveSession(options: ToolCallOrchestratorLiveOptions): void {
    this.rejectDeferredControls("Live Studio editing session changed before the target layer became available.");
    this.#draftSetupGeneration += 1;
    this.#draftSetup = undefined;
    this.#pendingApproval = undefined;
    this.#live = options;
    this.#studioTools = new StudioMcpToolClient(options.client);
    this.#draftId = options.draftId;
    this.#generation = options.generation;
  }

  /** Reverts to fixture/offline mode — every subsequent command applies through the local reducer only. Does not clear local composition state. */
  public detachLiveSession(): void {
    this.#draftSetupGeneration += 1;
    this.#draftSetup = undefined;
    this.#pendingApproval = undefined;
    this.#live = undefined;
    this.#studioTools = undefined;
    this.#draftId = undefined;
    this.#generation = undefined;
    for (const pending of this.#deferredControls.splice(0)) {
      clearTimeout(pending.timer);
      pending.resolve(this.#applyLocal(pending.toolName, pending.command));
    }
  }

  /** Settles any unresolved deferred controls so their promises never hang past a turn boundary. */
  public rejectDeferredControls(reason = "Target layer was not added before the turn completed."): void {
    for (const pending of this.#deferredControls.splice(0)) {
      clearTimeout(pending.timer);
      pending.resolve(this.#reject(pending.toolName, "reducer-rejected", reason));
    }
  }

  /**
   * Resolves and applies one tool-call intent. Never throws — see the
   * module doc. Server-bound calls are queued (never overlapped) so a burst
   * of tool-call events applies to the draft strictly in order.
   */
  public async handleToolCall(call: CompositionToolCall): Promise<ToolCallOrchestrationResult> {
    const resolution = resolveToolCall(call);
    if (!resolution.ok) {
      return this.#reject(call.toolName, resolution.code, resolution.reason);
    }

    const useServer = this.#live !== undefined && resolution.serverToolName !== undefined;
    if (!useServer) {
      return this.#applyLocal(call.toolName, resolution.command);
    }

    if (
      resolution.command.name === "addControl" &&
      resolution.command.control.sourceId !== undefined &&
      !this.#sourceResolves(resolution.command.control.sourceId)
    ) {
      return new Promise<ToolCallOrchestrationResult>((resolve) => {
        const entry: DeferredControlCall = {
          toolName: call.toolName,
          command: resolution.command as CompositionCommand & { readonly name: "addControl" },
          serverToolName: resolution.serverToolName as StudioMcpToolName,
          resolve,
          timer: setTimeout(() => {
            const idx = this.#deferredControls.indexOf(entry);
            if (idx === -1) return;
            this.#deferredControls.splice(idx, 1);
            resolve(
              this.#reject(
                entry.toolName,
                "reducer-rejected",
                `Timed out waiting for layer "${entry.command.control.sourceId}" before adding control.`,
              ),
            );
          }, this.#deferredControlTimeoutMs),
        };
        this.#deferredControls.push(entry);
      });
    }

    // Queued: a burst of tool-call events (e.g. a multi-step assistant turn)
    // must hit the draft strictly in order, never two in flight at once
    // racing the same generation.
    const run = this.#serverQueue.then(() =>
      this.#applyServer(call.toolName, resolution.command, resolution.serverToolName as StudioMcpToolName),
    );
    // Swallow so one failed call doesn't poison the queue for the next one.
    this.#serverQueue = run.catch(() => undefined);
    return run;
  }

  #applyLocal(toolName: string, command: CompositionCommand): ToolCallOrchestrationResult {
    try {
      this.#controller.apply(command);
    } catch (error) {
      const reason = isCompositionCommandError(error) ? error.message : String(error);
      return this.#reject(toolName, "reducer-rejected", reason);
    }
    return this.#accept(toolName, "local", command);
  }

  async #applyServer(
    toolName: string,
    command: CompositionCommand,
    serverToolName: StudioMcpToolName,
  ): Promise<ToolCallOrchestrationResult> {
    // Pre-flight local validation against this client's cached view — fails
    // fast (duplicate id, out-of-bounds zoom, pinned target, …) without a
    // network round trip. Never committed to the controller's history: the
    // server's response is what actually lands via `replaceState` below, so
    // this check exists purely to reject obviously-invalid commands early.
    try {
      applyCompositionCommand(this.#controller.state, command);
    } catch (error) {
      const reason = isCompositionCommandError(error) ? error.message : String(error);
      return this.#reject(toolName, "reducer-rejected", reason);
    }

    const sessionGeneration = this.#draftSetupGeneration;
    let draftId: string;
    let generation: number;
    try {
      ({ draftId, generation } = await this.#ensureDraft());
    } catch (error) {
      return this.#rejectServerError(toolName, error, sessionGeneration);
    }

    const invocation = buildServerToolInvocation(
      { ok: true, toolName, vocabulary: "composition", command, serverToolName },
      { draftId, generation },
    );
    if (!invocation) {
      // Unreachable given `useServer`'s own guard, but keeps this method
      // total rather than asserting.
      return this.#reject(toolName, "unsupported", `"${command.name}" has no server tool invocation to build.`);
    }

    let draft: StudioMcpDraft;
    try {
      draft = await this.#callServerTool(invocation);
    } catch (error) {
      return this.#rejectServerError(toolName, error, sessionGeneration);
    }

    if (sessionGeneration !== this.#draftSetupGeneration)
      return this.#reject(toolName, "server-error", "Live Studio editing session changed during the map edit.");
    this.#generation = draft.generation;
    this.#controller.replaceState(applyStudioDraft(draft, this.#controller.state));
    const accepted = this.#accept(toolName, "server", command, draft);
    if (command.name === "addLayer") await this.#flushDeferredControls();
    return accepted;
  }

  #sourceResolves(sourceId: string): boolean {
    return this.#controller.state.layers.some((layer) => layer.id === sourceId || layer.sourceId === sourceId);
  }

  async #flushDeferredControls(): Promise<void> {
    const ready = this.#deferredControls.filter((pending) => {
      const sourceId = pending.command.control.sourceId;
      return sourceId !== undefined && this.#sourceResolves(sourceId);
    });
    if (ready.length === 0) return;
    this.#deferredControls = this.#deferredControls.filter((pending) => !ready.includes(pending));
    for (const pending of ready) {
      clearTimeout(pending.timer);
      pending.resolve(await this.#applyServer(pending.toolName, pending.command, pending.serverToolName));
    }
  }

  /** Refresh a stale draft, but do not replay an intent against changed state. */
  async #callServerTool(invocation: {
    readonly name: StudioMcpToolName;
    readonly arguments: Record<string, unknown>;
  }): Promise<StudioMcpDraft> {
    const live = this.#live;
    if (!live) throw new Error("ToolCallOrchestrator: no live session attached.");
    try {
      return await callStudioDraftTool(live.client, invocation.name, invocation.arguments);
    } catch (error) {
      if (!isMcpGenerationConflict(error) || !this.#draftId || !this.#studioTools) throw error;
      const refreshed = await this.#studioTools.getDraft(this.#draftId);
      this.#generation = refreshed.generation;
      this.#controller.replaceState(applyStudioDraft(refreshed, this.#controller.state));
      throw error;
    }
  }

  /** Lazily creates the draft this session composes against, seeded with whatever local composition state already exists — idempotent once a draft is established. */
  async #ensureDraft(): Promise<{ readonly draftId: string; readonly generation: number }> {
    if (this.#pendingApproval) throw new StudioLifecycleApprovalPendingError(this.#pendingApproval);
    if (this.#draftId !== undefined && this.#generation !== undefined) {
      return { draftId: this.#draftId, generation: this.#generation };
    }
    const live = this.#live;
    const tools = this.#studioTools;
    if (!live || !tools) throw new Error("ToolCallOrchestrator: no live session attached.");
    if (!this.#draftSetup) {
      const setupGeneration = this.#draftSetupGeneration;
      this.#draftSetup = tools
        .createDraft({
          packageKey: live.packageKey,
          family: live.family ?? "map",
          schemaVersion:
            live.schemaVersion ?? ((live.family ?? "map") === "map" ? MAP_COMPOSITION_ENVELOPE.schemaVersion : "1"),
          body: toCompositionDraftBody(this.#controller.state, live.packageKey, live.family),
        })
        .then((draft) => {
          if (setupGeneration !== this.#draftSetupGeneration || this.#live !== live) {
            throw new Error("Live Studio editing session changed while its draft was being created.");
          }
          this.#draftId = draft.draftId;
          this.#generation = draft.generation;
          this.#controller.replaceState(applyStudioDraft(draft, this.#controller.state));
          return { draftId: draft.draftId, generation: draft.generation };
        })
        .catch((error: unknown) => {
          if (setupGeneration === this.#draftSetupGeneration && isStudioLifecycleApprovalPending(error)) {
            this.#pendingApproval = error.pending;
          }
          throw error;
        })
        .finally(() => {
          if (setupGeneration === this.#draftSetupGeneration) this.#draftSetup = undefined;
        });
    }
    return this.#draftSetup;
  }

  #accept(
    toolName: string,
    mode: ToolCallOrchestrationMode,
    command: CompositionCommand,
    draft?: StudioMcpDraft,
  ): ToolCallOrchestrationSuccess {
    this.#activityLog?.append("composition_command_applied", {
      toolName,
      mode,
      command: command.name,
      ...(draft ? { draftId: draft.draftId, generation: draft.generation } : {}),
    });
    return { ok: true, toolName, mode, command, ...(draft ? { draft } : {}) };
  }

  #rejectServerError(toolName: string, error: unknown, sessionGeneration: number): ToolCallOrchestrationFailure {
    if (sessionGeneration !== this.#draftSetupGeneration)
      return this.#reject(toolName, "server-error", "Live Studio editing session changed during the map edit.");
    if (!isStudioLifecycleApprovalPending(error)) return this.#reject(toolName, "server-error", errorMessage(error));
    this.#pendingApproval = error.pending;
    return { ...this.#reject(toolName, "approval-pending", error.message), pending: error.pending };
  }

  #reject(toolName: string, code: ToolCallOrchestrationErrorCode, reason: string): ToolCallOrchestrationFailure {
    this.#activityLog?.append("composition_command_rejected", { toolName, code, reason });
    return { ok: false, toolName, code, reason };
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
