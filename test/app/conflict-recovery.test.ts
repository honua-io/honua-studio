import { describe, expect, it, vi } from "vitest";

import { CompositionEditor, type CompositionEditorOptions } from "../../src/app/composition-editor.js";
import { EditorDraftSession, type EditorDraftSessionHooks } from "../../src/app/editor-draft-session.js";
import { StalenessEpoch } from "../../src/app/staleness-epoch.js";
import { CompositionController } from "../../src/composition/controller.js";
import { createEmptyCompositionState } from "../../src/composition/model.js";
import { StudioLifecycleConflictError } from "../../src/lifecycle/lifecycle-errors.js";
import type { StudioPackageDraft } from "../../src/lifecycle/lifecycle-types.js";
import { MAP_COMPOSITION_ENVELOPE, toCompositionDraftBody } from "../../src/mcp/composition-envelope.js";

function mapDraft(generation: number, zoom = 2): StudioPackageDraft {
  const state = { ...createEmptyCompositionState(), view: { ...createEmptyCompositionState().view, zoom } };
  return {
    draftId: "shared-draft",
    itemId: "item-1",
    packageKey: "shared-map",
    generation,
    envelope: { ...MAP_COMPOSITION_ENVELOPE, body: toCompositionDraftBody(state, "shared-map") },
    createdAt: "2026-12-06T00:00:00Z",
    updatedAt: "2026-12-06T00:00:00Z",
  } as unknown as StudioPackageDraft;
}

function createHarness(drafts: StudioPackageDraft[], replaceDraft = vi.fn(), isDirty = () => false) {
  const getDraft = vi.fn(async () => drafts.shift() ?? mapDraft(1));
  const authority = { epoch: new StalenessEpoch(), lifecycleClient: () => ({ getDraft, replaceDraft }) };
  const composition = new CompositionController(createEmptyCompositionState());
  const hooks: EditorDraftSessionHooks = {
    prepareEditorTurn: async () => undefined,
    attachEditorDraft: (draftId) => session.attach(draftId),
    hasDirtyForm: isDirty,
    settleStyleEdits: async () => undefined,
    onDraftRequested: () => undefined,
    beforeMapSwitch: () => undefined,
    afterMapSwitch: () => undefined,
    onDraftChange: () => undefined,
  };
  const session: EditorDraftSession = new EditorDraftSession(
    authority as unknown as ConstructorParameters<typeof EditorDraftSession>[0],
    composition,
    hooks,
  );
  const editor = new CompositionEditor({
    authority: { epoch: new StalenessEpoch(), lease: new StalenessEpoch() },
    drafts: session,
    composition,
    chrome: { setHistoryStatus: vi.fn(), paintHistory: vi.fn() },
    children: { chat: () => undefined },
    hasUnsavedStyleChanges: () => false,
  } as unknown as CompositionEditorOptions);
  return { session, editor, composition, getDraft, replaceDraft };
}

describe("editor draft session: recovering after a 409 conflict", () => {
  it("re-reads the shared draft on refresh and allows later turns and edits without a page reload", async () => {
    const replaceDraft = vi
      .fn()
      .mockRejectedValueOnce(new StudioLifecycleConflictError("Stale generation.", { status: 409 }))
      .mockResolvedValueOnce(mapDraft(3, 9));
    const { session, editor, composition } = createHarness([mapDraft(1, 2), mapDraft(2, 7)], replaceDraft);
    await session.attach("shared-draft");

    const failed = await editor.dispatch([{ name: "setView", view: { zoom: 4 } }]);
    expect(failed).toMatchObject({ ok: false, conflict: true });
    expect(session.isEditPending()).toBe(true);
    await expect(session.prepareTurn()).rejects.toThrow("pending Studio edits");

    expect(await session.refresh()).toBe(true);
    expect(session.isEditPending()).toBe(false);
    expect(composition.state.view.zoom).toBe(7);
    await expect(session.prepareTurn()).resolves.toMatchObject({ draftId: "shared-draft", generation: 2 });

    expect(await editor.dispatch([{ name: "setView", view: { zoom: 9 } }])).toEqual({ ok: true });
    expect(replaceDraft).toHaveBeenLastCalledWith("shared-draft", expect.objectContaining({ generation: 2 }));
    expect(session.identity?.generation).toBe(3);
  });

  it("waits to recover from a conflict until unsaved form edits are cleared", async () => {
    let dirty = false;
    const { session } = createHarness([mapDraft(1, 2), mapDraft(2, 5)], vi.fn(), () => dirty);
    await session.attach("shared-draft");
    dirty = true;
    session.markConflict();

    expect(await session.refresh()).toBe(false);
    expect(session.isEditPending()).toBe(true);

    dirty = false;
    expect(await session.refresh()).toBe(true);
    expect(session.isEditPending()).toBe(false);
    expect(session.identity?.generation).toBe(2);
  });
});
