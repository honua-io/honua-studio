import type { CatalogDataset } from "../client/studio-client.js";
import type { CompositionCommand } from "../composition/commands.js";
import type { CompositionController } from "../composition/controller.js";
import type { CompositionState } from "../composition/model.js";
import { applyCompositionCommands, isCompositionCommandError } from "../composition/reducer.js";
import type { HonuaStudioCanvasElement } from "../elements/studio-canvas-element.js";
import type { HonuaStudioChatToolCallResultDetail, HonuaStudioCommandOutcome } from "../elements/types.js";
import type { StudioApprovalPending } from "../lifecycle/approval-pending.js";
import type { EditorDraftBinding } from "../lifecycle/editor-draft.js";
import {
  isStudioLifecycleApprovalPending,
  isStudioLifecycleGenerationConflict,
} from "../lifecycle/lifecycle-errors.js";
import type { ToolCallOrchestrator } from "../mcp/orchestrator.js";
import { resolveToolCall } from "../mcp/tool-bridge.js";
import { EDITOR_SESSION_CHANGED, type EditorAuthority } from "./editor-authority.js";
import type { EditorDraftSession } from "./editor-draft-session.js";
import { bindNativeAuthoringSources } from "./native-source-authoring.js";
import type { ShellChrome } from "./shell-chrome.js";
import type { SourceCatalog } from "./source-catalog.js";
import type { EpochToken } from "./staleness-epoch.js";
import type { StudioAppChildren } from "./studio-app-children.js";

type HistoryAction = "undo" | "redo";
type CommandOptions = { readonly isCurrent?: () => boolean };
type LeaseSnapshot = { readonly auth: unknown; readonly token: EpochToken };
type PublishedLayer = { readonly layerId: number; readonly serviceName: string; readonly layerName?: string };

interface DraftEdit {
  readonly binding: EditorDraftBinding;
  readonly generation: EpochToken;
  readonly commands: readonly CompositionCommand[];
  readonly isCurrent?: () => boolean;
}

export interface CompositionEditorOptions {
  readonly authority: EditorAuthority;
  readonly drafts: EditorDraftSession;
  readonly catalog: SourceCatalog;
  readonly composition: CompositionController;
  readonly chrome: ShellChrome;
  readonly orchestrator: () => ToolCallOrchestrator;
  readonly children: StudioAppChildren;
  readonly hasUnsavedStyleChanges: () => boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function approvalOf(pending: StudioApprovalPending): NonNullable<HonuaStudioCommandOutcome["approval"]> {
  return {
    proposalId: pending.proposalId,
    ...(pending.proposalUri !== undefined && { proposalUri: pending.proposalUri }),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function findPublishedSource(catalog: readonly CatalogDataset[], layer: PublishedLayer): CatalogDataset {
  const suffix = `/rest/services/${layer.serviceName.split("/").map(encodeURIComponent).join("/")}/FeatureServer`;
  const matches = catalog.filter(
    (entry) =>
      entry.locator?.layerId === layer.layerId &&
      typeof entry.locator.url === "string" &&
      entry.locator.url.endsWith(suffix),
  );
  if (matches.length !== 1) throw new Error("The published layer has no unique verified catalog source.");
  return matches[0]!;
}

/** Returns true when a keyboard event targets a text-entry control. */
export function isEditableEventTarget(event: KeyboardEvent): boolean {
  return event
    .composedPath()
    .some(
      (target) =>
        target instanceof HTMLElement &&
        (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)),
    );
}

/** Ctrl/Cmd+Z, Shift+Ctrl/Cmd+Z and Ctrl/Cmd+Y outside text entry. */
export function historyShortcutAction(event: KeyboardEvent): HistoryAction | undefined {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return undefined;
  if (isEditableEventTarget(event)) return undefined;
  const key = event.key.toLowerCase();
  if (key === "z") return event.shiftKey ? "redo" : "undo";
  return key === "y" ? "redo" : undefined;
}

/**
 * The one composition write path for widgets, chat, recipes and the editor. With an attached draft every
 * edit lands on the server first; otherwise the orchestrator applies it locally or through live MCP tools.
 */
export class CompositionEditor {
  constructor(private readonly options: CompositionEditorOptions) {}

  /**
   * Commands run in order and stop at the first failure: a compare switch's two toggles are one gesture,
   * and half of it landing is worse than none of it.
   */
  async dispatch(
    commands: readonly CompositionCommand[],
    options?: CommandOptions,
  ): Promise<HonuaStudioCommandOutcome> {
    if (options?.isCurrent?.() === false) return { ok: false, reason: "The initiating view changed." };
    if (this.options.hasUnsavedStyleChanges() && commands.some((command) => command.name !== "setMapStyle"))
      return { ok: false, reason: "Save or discard visual style edits before changing the map." };
    const { binding } = this.options.drafts;
    if (binding) {
      const generation = this.options.authority.epoch.current;
      return this.#dispatchToDraft({ binding, generation, commands, isCurrent: options?.isCurrent });
    }
    if (this.options.authority.hasCookieSession)
      return { ok: false, reason: "Attach the shared server draft before editing the map." };
    for (const command of commands) {
      const result = await this.options.orchestrator().handleToolCall({
        toolName: command.name,
        arguments: { ...command } as Record<string, unknown>,
      });
      if (!result.ok)
        return { ok: false, reason: result.reason, ...(result.pending && { approval: approvalOf(result.pending) }) };
    }
    return { ok: true };
  }

  /** Resolves one chat tool-call intent. Never throws: every outcome lands in the activity log. */
  async handleChatToolCall(detail: HonuaStudioChatToolCallResultDetail): Promise<void> {
    if (!detail.toolName) return;
    const args = isPlainObject(detail.arguments) ? detail.arguments : {};
    if (!this.options.drafts.binding) {
      await this.options.orchestrator().handleToolCall({ toolName: detail.toolName, arguments: args });
      return;
    }
    const resolved = resolveToolCall({ toolName: detail.toolName, arguments: args });
    const outcome = resolved.ok ? await this.dispatch([resolved.command]) : resolved;
    if (!outcome.ok)
      this.options.children.chat()?.activityLog.append("assistant_turn_error", {
        phase: "editor-command",
        errorMessage: outcome.reason,
      });
  }

  async addCatalogSource(dataset: CatalogDataset): Promise<void> {
    const { catalog } = this.options;
    if (!catalog.catalog?.some((entry) => entry.id === dataset.id)) {
      catalog.apply([...(catalog.catalog ?? []), dataset]);
    }
    const result = await this.dispatch([
      { name: "addLayer", layer: { id: dataset.id, sourceId: dataset.id, title: dataset.title } },
    ]);
    if (!result.ok) throw new Error(result.reason);
  }

  /**
   * The last target and lease checks, catalog installation and dispatch run in one continuation, so a map
   * or session replacement can never receive a catalog or edit discovered for its predecessor. A
   * same-authority cookie lease may renew during discovery; the catalog is then re-read with the new lease.
   */
  async addPublishedLayer(layer: PublishedLayer, options?: CommandOptions): Promise<HonuaStudioCommandOutcome> {
    const { authority } = this.options;
    let lease = this.#leaseSnapshot();
    const requireOriginalTarget = this.#originalTargetGuard(options);
    requireOriginalTarget();
    let catalog = await authority.studioClient.listCatalog();
    requireOriginalTarget();
    if (!this.#isLeaseCurrent(lease)) {
      lease = this.#leaseSnapshot();
      catalog = await authority.studioClient.listCatalog();
      requireOriginalTarget();
      if (!this.#isLeaseCurrent(lease))
        throw new Error("The Studio target changed while resolving the published layer.");
    }
    const source = findPublishedSource(catalog, layer);
    this.options.catalog.apply(catalog);
    const commands: CompositionCommand[] = [
      { name: "addLayer", layer: { id: source.id, sourceId: source.id, title: layer.layerName ?? source.title } },
    ];
    if (source.bbox) commands.push({ name: "setView", view: { bbox: source.bbox } });
    return this.dispatch(commands, options);
  }

  async applyHistory(action: HistoryAction): Promise<boolean> {
    const { drafts, chrome, authority } = this.options;
    if (drafts.historyBusy || this.options.hasUnsavedStyleChanges()) return false;
    if (drafts.pendingApproval) {
      this.options.chrome.setHistoryStatus(drafts.heldEditMessage() ?? "Waiting for separate human approval.");
      return false;
    }
    const authGeneration = authority.epoch.current;
    drafts.historyBusy = true;
    chrome.paintHistory();
    try {
      return await this.#runHistory(action);
    } catch (error) {
      if (drafts.binding && authority.epoch.isCurrent(authGeneration)) this.#holdOrConflict(error);
      chrome.setHistoryStatus(error instanceof Error ? error.message : `Unable to ${action}.`);
      return false;
    } finally {
      drafts.historyBusy = false;
      chrome.paintHistory();
    }
  }

  async #runHistory(action: HistoryAction): Promise<boolean> {
    const { composition, drafts } = this.options;
    const { binding } = drafts;
    let applied: boolean;
    if (binding) {
      const target = action === "undo" ? composition.history.peekUndo() : composition.history.peekRedo();
      if (!target) return false;
      applied = await this.#replaceDraftHistory(binding, target, action);
    } else applied = await this.options.orchestrator().applyHistoryAction(action);
    const { draftId, generation } = this.options.orchestrator();
    if (applied && draftId && generation !== undefined) {
      this.options.children.chat()?.agentSession?.attachDraft({ draftId, generation });
    }
    this.options.chrome.setHistoryStatus(
      applied ? (action === "undo" ? "Undone" : "Redone") : `Unable to ${action}. Review the activity log.`,
    );
    return applied;
  }

  #replaceDraftHistory(binding: EditorDraftBinding, target: CompositionState, action: HistoryAction): Promise<boolean> {
    const { authority, composition, drafts } = this.options;
    const generation = authority.epoch.current;
    return drafts.enqueue(async () => {
      authority.epoch.assertCurrent(generation, EDITOR_SESSION_CHANGED);
      // An edit queued ahead of this one may have been held for approval meanwhile.
      const held = drafts.pendingApproval && drafts.heldEditMessage();
      if (held) throw new LocallyRefusedEdit(held);
      const observed = await binding.replace(target);
      authority.epoch.assertCurrent(generation, EDITOR_SESSION_CHANGED);
      const changed = action === "undo" ? composition.undo(observed) : composition.redo(observed);
      drafts.announce();
      return changed;
    });
  }

  applyQueuedDraftCommands(commands: readonly CompositionCommand[]): Promise<HonuaStudioCommandOutcome> {
    const { binding } = this.options.drafts;
    if (!binding) return Promise.resolve({ ok: false, reason: "Open a map draft before editing." });
    return this.#runDraftEdit({ binding, generation: this.options.authority.epoch.current, commands });
  }

  #dispatchToDraft(edit: DraftEdit): Promise<HonuaStudioCommandOutcome> {
    return this.options.drafts.enqueue(() => this.#runDraftEdit(edit));
  }

  async #runDraftEdit(edit: DraftEdit): Promise<HonuaStudioCommandOutcome> {
    const { authority, drafts } = this.options;
    if (edit.isCurrent?.() === false)
      return { ok: false, reason: "The initiating view changed before the edit began." };
    const held = drafts.pendingApproval;
    if (held) return { ok: false, reason: drafts.heldEditMessage(), approval: approvalOf(held) };
    try {
      await this.#applyToDraft(edit);
      this.#recordAcceptedCommands(edit.commands);
      return { ok: true };
    } catch (error) {
      const reconcile = !(error instanceof LocallyRefusedEdit);
      if (reconcile && authority.epoch.isCurrent(edit.generation) && edit.binding === drafts.binding)
        this.#holdOrConflict(error);
      return {
        ok: false,
        reason: errorMessage(error),
        ...(isStudioLifecycleGenerationConflict(error) && { conflict: true }),
        ...(isStudioLifecycleApprovalPending(error) && { approval: approvalOf(error.pending) }),
      };
    }
  }

  /** A write held for approval waits for that approval; any other server failure needs a reload. */
  #holdOrConflict(error: unknown): void {
    if (error instanceof LocallyRefusedEdit) return;
    if (isStudioLifecycleApprovalPending(error)) this.options.drafts.markAwaitingApproval(error.pending);
    else this.options.drafts.markConflict();
  }

  #recordAcceptedCommands(commands: readonly CompositionCommand[]): void {
    for (const command of commands) {
      this.options.children.chat()?.activityLog.append("composition_command_applied", {
        toolName: command.name,
        mode: "workspace",
        command: command.name,
        commandInput: structuredClone(command),
        ...this.options.drafts.identity,
      });
    }
  }

  async #applyToDraft(edit: DraftEdit): Promise<void> {
    const { authority, composition, drafts } = this.options;
    const { binding, generation, commands } = edit;
    authority.epoch.assertCurrent(generation, EDITOR_SESSION_CHANGED);
    if (binding !== drafts.binding) throw new Error("The active map changed before the edit began.");
    const styleCommand = commands.length === 1 && commands[0]?.name === "setMapStyle" ? commands[0] : undefined;
    let anchor = composition.state;
    if (styleCommand) {
      const current = anchor;
      const mapSpec = await this.#requireCanvas().editableMapStyle();
      this.#requireUnchangedSince(edit, current);
      // New composition sources are resolved by the authorized canvas, not supplied by the editor, so the
      // style candidate is validated against the canvas's current style snapshot.
      anchor = { ...current, mapSpec };
    }
    const target = bindNativeAuthoringSources(locallyValidatedTarget(anchor, commands), this.options.catalog?.catalog);
    const observed = styleCommand
      ? {
          ...(await binding.replaceStyle(styleCommand.mapSpec)),
          pins: target.pins,
          annotations: target.annotations,
        }
      : await binding.replace(target);
    authority.epoch.assertCurrent(generation, EDITOR_SESSION_CHANGED);
    // The accepted style response establishes one authoritative revision;
    // replaying it against the older source anchor would reject valid additions.
    if (styleCommand) composition.replaceState(observed);
    else {
      for (const [index, command] of commands.entries()) {
        const accepted =
          index === commands.length - 1
            ? observed
            : bindNativeAuthoringSources(
                locallyValidatedTarget(composition.state, [command]),
                this.options.catalog?.catalog,
              );
        composition.apply(command, accepted);
      }
    }
    drafts.announce();
  }

  #requireCanvas(): HonuaStudioCanvasElement {
    const canvas = this.options.children.canvas();
    if (!canvas) throw new Error("Open the map canvas before editing its style.");
    return canvas;
  }

  #requireUnchangedSince(edit: DraftEdit, state: CompositionState): void {
    const { authority, composition, drafts } = this.options;
    if (!authority.epoch.isCurrent(edit.generation) || edit.binding !== drafts.binding)
      throw new Error(EDITOR_SESSION_CHANGED);
    if (state !== composition.state || edit.isCurrent?.() === false)
      throw new Error("The map changed while preparing its style.");
  }

  #originalTargetGuard(options: CommandOptions | undefined): () => void {
    const { authority, drafts } = this.options;
    const mapEpoch = drafts.activeMap.current;
    const authorityGeneration = authority.epoch.current;
    return () => {
      if (
        !drafts.activeMap.isCurrent(mapEpoch) ||
        !authority.epoch.isCurrent(authorityGeneration) ||
        options?.isCurrent?.() === false
      )
        throw new Error("The active map changed while resolving the published layer. Review the map and try again.");
    };
  }

  #leaseSnapshot(): LeaseSnapshot {
    const { authority } = this.options;
    return { auth: authority.auth, token: authority.lease.current };
  }

  #isLeaseCurrent(lease: LeaseSnapshot): boolean {
    const { authority } = this.options;
    return authority.auth === lease.auth && authority.lease.isCurrent(lease.token);
  }
}

/** The reducer refused the edit before anything reached the server, so the draft needs no reconciliation. */
class LocallyRefusedEdit extends Error {}

function locallyValidatedTarget(anchor: CompositionState, commands: readonly CompositionCommand[]): CompositionState {
  try {
    return applyCompositionCommands(anchor, commands).state;
  } catch (error) {
    if (isCompositionCommandError(error)) throw new LocallyRefusedEdit(error.message, { cause: error });
    throw error;
  }
}
