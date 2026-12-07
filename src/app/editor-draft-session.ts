import type { CompositionController } from "../composition/controller.js";
import { createEmptyCompositionState } from "../composition/model.js";
import type { StudioApprovalPending } from "../lifecycle/approval-pending.js";
import { readCompositionBody } from "../lifecycle/composition-draft-store.js";
import { EditorDraftBinding } from "../lifecycle/editor-draft.js";
import type { StudioLifecycleClient } from "../lifecycle/lifecycle-client.js";
import type { StudioPackageDraft } from "../lifecycle/lifecycle-types.js";
import { MAP_COMPOSITION_ENVELOPE, toCompositionDraftBody } from "../mcp/composition-envelope.js";
import { toStudioCompositionBody } from "../mcp/tool-bridge.js";
import { EDITOR_SESSION_CHANGED, type EditorAuthority } from "./editor-authority.js";
import { type EpochToken, StalenessEpoch } from "./staleness-epoch.js";

export type EditorDraftIdentity = { draftId: string; generation: number; packageKey: string };

/** Element callbacks; the public methods stay the seam hosts and tests can wrap. */
export interface EditorDraftSessionHooks {
  readonly prepareEditorTurn: () => Promise<unknown>;
  readonly attachEditorDraft: (draftId: string) => Promise<void>;
  readonly hasDirtyForm: () => boolean;
  readonly settleStyleEdits: () => Promise<void>;
  /** Runs when an attach targets a draft other than the active one. */
  readonly onDraftRequested: () => void;
  /** Runs before the active map changes to another draft. */
  readonly beforeMapSwitch: (draftId: string) => void;
  readonly afterMapSwitch: () => void;
  readonly onDraftChange: (identity: EditorDraftIdentity | undefined) => void;
  /** Runs when a held edit starts waiting for approval or stops waiting. */
  readonly onApprovalChange?: (pending: StudioApprovalPending | undefined) => void;
}

/**
 * The authorized server draft the workspace edits. Every read or write of it runs through one queue, so
 * a later operation observes the result of an earlier one; `activeMap` advances when another draft
 * becomes active.
 */
export class EditorDraftSession {
  readonly activeMap = new StalenessEpoch();
  #binding: EditorDraftBinding | undefined;
  #conflict = false;
  #held: { readonly pending: StudioApprovalPending; readonly generation: number } | undefined;
  historyBusy = false;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly authority: EditorAuthority,
    private readonly composition: CompositionController,
    private readonly hooks: EditorDraftSessionHooks,
  ) {}

  get binding(): EditorDraftBinding | undefined {
    return this.#binding;
  }

  get identity(): EditorDraftIdentity | undefined {
    return this.#binding?.identity;
  }

  /** Blocks further edits until the human explicitly reloads the draft. */
  markConflict(): void {
    this.#conflict = true;
  }

  /** The edit the server holds for a separate human approval, if any. */
  get pendingApproval(): StudioApprovalPending | undefined {
    return this.#held?.pending;
  }

  /**
   * Blocks further edits while the server holds a write for approval; the first hold is kept. The held
   * write carries the draft generation it was based on, so once a reload observes a newer generation the
   * write has either been applied or is stale and cannot apply, and the hold ends. Until then it keeps blocking.
   * This relies on the server executing an approved draft replace only at its original generation.
   */
  markAwaitingApproval(pending: StudioApprovalPending): void {
    const generation = this.identity?.generation;
    if (generation === undefined) throw new Error("Open a map draft before editing.");
    if (!this.#held) this.#setHeld({ pending, generation });
  }

  /** Human choice to stop waiting (for example after a rejection); the next reload adopts the server draft. */
  discardApprovalHold(): void {
    this.#setHeld(undefined);
  }

  /** The refusal for any edit, save or turn while a write waits for approval. */
  heldEditMessage(): string | undefined {
    const held = this.#held?.pending;
    return (
      held &&
      `The last map edit is waiting for separate human approval (proposal ${held.proposalId}). Approve it in the Inbox, then reload the map before editing, saving a version or sending an editor turn.`
    );
  }

  #setHeld(next: { readonly pending: StudioApprovalPending; readonly generation: number } | undefined): void {
    if (this.#held === next) return;
    this.#held = next;
    this.hooks.onApprovalChange?.(next?.pending);
  }

  /** Runs `task` after every queued draft operation; a failure never blocks the queue. */
  enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(task);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async settled(): Promise<void> {
    await this.#queue;
  }

  isEditPending(): boolean {
    return this.#isPendingBesidesHold() || this.#held !== undefined;
  }

  /** Forgets the draft of a former authority. */
  detach(): void {
    this.#binding = undefined;
    this.#conflict = false;
    this.#setHeld(undefined);
  }

  rebind(client: StudioLifecycleClient): void {
    this.#binding?.rebind(client);
  }

  announce(): void {
    this.hooks.onDraftChange(this.identity);
  }

  /**
   * Keeps the edit token aligned after a version save advances the server draft.
   * A newer generation whose map is not the editor's map is a concurrent write:
   * leave the token alone and report `diverged` so the caller blocks the next edit.
   */
  noteNewerDraft(draft: StudioPackageDraft): "adopted" | "unchanged" | "diverged" | "foreign" {
    const binding = this.#binding;
    if (!binding) throw new Error("Open a map draft before using saved versions.");
    const kind = binding.classifyObservation(draft);
    if (kind === "foreign") return "foreign";
    if (kind === "stale") return "unchanged";
    let observed: ReturnType<typeof readCompositionBody>;
    try {
      observed = readCompositionBody(draft.envelope?.body);
    } catch {
      return "diverged";
    }
    const serverMap = JSON.stringify(toStudioCompositionBody(observed));
    const editorMap = JSON.stringify(toStudioCompositionBody(this.composition.state));
    if (serverMap !== editorMap) return "diverged";
    binding.adoptIfNewer(draft);
    this.announce();
    return "adopted";
  }

  async create(packageKey: string, commandId?: string): Promise<EditorDraftIdentity | StudioApprovalPending> {
    const key = packageKey.trim();
    if (!/^[A-Za-z0-9._-]{1,200}$/.test(key))
      throw new Error("Use 1–200 letters, numbers, dots, dashes or underscores for the content key.");
    const generation = this.authority.epoch.current;
    await this.hooks.prepareEditorTurn();
    this.authority.epoch.assertCurrent(generation, EDITOR_SESSION_CHANGED);
    const client = this.authority.lifecycleClient();
    const request = {
      packageKey: key,
      envelope: {
        ...MAP_COMPOSITION_ENVELOPE,
        body: toCompositionDraftBody(createEmptyCompositionState(), key),
      },
    };
    const created = await (commandId === undefined
      ? client.createDraft(request)
      : client.createDraftWithApproval(request, commandId));
    this.authority.epoch.assertCurrent(generation, EDITOR_SESSION_CHANGED);
    if ("status" in created) return created;
    await this.hooks.attachEditorDraft(created.draftId);
    const identity = this.identity;
    if (!identity || identity.draftId !== created.draftId) throw new Error("The created draft was not attached.");
    return identity;
  }

  attach(draftId: string, mayAccept?: () => void): Promise<void> {
    if (draftId !== this.identity?.draftId) this.hooks.onDraftRequested();
    const generation = this.authority.epoch.current;
    return this.enqueue(() => this.observe(draftId, generation, mayAccept));
  }

  async observe(draftId: string, generation: EpochToken, mayAccept?: () => void): Promise<void> {
    this.#requireAcceptable(generation, mayAccept);
    const previous = this.identity;
    // Observe prospectively: a refused read must not advance the active binding's generation.
    const binding = new EditorDraftBinding(this.authority.lifecycleClient());
    const state = await binding.observe(draftId);
    this.#requireAcceptable(generation, mayAccept);
    // A same-principal lease can renew while the prospective GET is in flight.
    // Adopt its observed state with the current transport, not the expired lease.
    binding.rebind(this.authority.lifecycleClient());
    const switchesMap = previous?.draftId !== draftId;
    if (switchesMap) {
      this.hooks.beforeMapSwitch(draftId);
      this.activeMap.next();
    }
    const wasConflicted = this.#conflict;
    this.#binding = binding;
    this.#conflict = false;
    const observed = binding.identity?.generation ?? 0;
    if (switchesMap || (this.#held && observed > this.#held.generation)) this.#setHeld(undefined);
    const reset = switchesMap || wasConflicted || previous?.generation !== binding.identity?.generation;
    const attach = reset
      ? this.composition.resetBaseline.bind(this.composition)
      : this.composition.replaceState.bind(this.composition);
    attach({
      ...state,
      pins: switchesMap ? state.pins : this.composition.state.pins,
      annotations: switchesMap ? state.annotations : this.composition.state.annotations,
    });
    if (switchesMap) {
      this.composition.clearSelection();
      this.hooks.afterMapSwitch();
    }
    this.announce();
  }

  async refresh(): Promise<boolean> {
    const binding = this.#binding;
    const generation = this.authority.epoch.current;
    await this.#queue;
    const identity = binding?.identity;
    // A conflict or approval hold does not block an explicit reload: re-reading the server draft is how both recover.
    if (!identity || binding !== this.#binding || this.#isBusyOrDirty()) return false;
    try {
      await this.hooks.attachEditorDraft(identity.draftId);
    } catch (error) {
      if (!this.authority.epoch.isCurrent(generation) || this.#isBusyOrDirty()) return false;
      throw error;
    }
    return this.authority.epoch.isCurrent(generation) && !this.hooks.hasDirtyForm() && !this.#held && !this.#conflict;
  }

  async prepareTurn(): Promise<EditorDraftIdentity | undefined> {
    await this.hooks.settleStyleEdits();
    await this.#queue;
    const held = this.heldEditMessage();
    if (held) throw new Error(held);
    if (this.isEditPending())
      throw new Error("Save or explicitly reload the pending Studio edits before sending an editor turn.");
    return this.identity;
  }

  #isBusyOrDirty(): boolean {
    return this.historyBusy || this.hooks.hasDirtyForm();
  }

  #isPendingBesidesHold(): boolean {
    return this.#isBusyOrDirty() || this.#conflict;
  }

  #requireAcceptable(generation: EpochToken, mayAccept: (() => void) | undefined): void {
    this.authority.epoch.assertCurrent(generation, EDITOR_SESSION_CHANGED);
    mayAccept?.();
    if (this.hooks.hasDirtyForm()) throw new Error("Save pending Studio edits before attaching a draft.");
  }
}
