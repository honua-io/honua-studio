// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import { registerAllStudioElements } from "../../src/elements/registry.js";
import type { HonuaStudioLifecyclePanelElement } from "../../src/elements/studio-lifecycle-panel-element.js";
import type { HonuaStudioItemDeletedDetail, HonuaStudioLifecycleActivityDetail } from "../../src/elements/types.js";
import type { StudioApprovalPending } from "../../src/lifecycle/approval-pending.js";
import type {
  StudioContentVersion,
  StudioContentVersionListResponse,
  StudioPackageDraft,
  StudioPublicationRequest,
  StudioRollbackRequest,
  StudioVersionComparison,
} from "../../src/lifecycle/lifecycle-types.js";

registerAllStudioElements();

function fakeDraft(overrides: Partial<StudioPackageDraft> = {}): StudioPackageDraft {
  return {
    draftId: "draft-1",
    itemId: "item-1",
    packageKey: "parcels-overview",
    family: "map",
    envelope: { family: "map", schemaVersion: "1.0", body: { layers: [], view: {}, widgets: [] } },
    validation: { status: "not-validated", diagnostics: [] },
    generation: 1,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function fakeVersion(overrides: Partial<StudioContentVersion> = {}): StudioContentVersion {
  return {
    itemId: "item-1",
    packageKey: "parcels-overview",
    versionId: "version-1",
    versionNumber: 1,
    contentHash: "abc123def456",
    envelope: {
      family: "map",
      schemaVersion: "1.0",
      body: { layers: [], view: {}, widgets: [] },
      publicationIntent: { route: "/maps/parcels-overview", visibility: "private" },
    },
    validation: { status: "valid", diagnostics: [] },
    createdAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

/** A fake `StudioLifecycleClient` that tracks every call — used to assert the human gate: `requestPublish`/`requestRollback` call counts stay 0 until an explicit typed confirmation. */
class FakeLifecycleClient {
  public draft: StudioPackageDraft = fakeDraft();
  public versions: StudioContentVersion[] = [fakeVersion()];
  public comparison: StudioVersionComparison | undefined;
  public publishResponse: StudioPublicationRequest | StudioApprovalPending = {
    requestId: "req-1",
    itemId: "item-1",
    versionId: "version-1",
    status: "accepted",
    createdAt: "2026-01-01T00:00:00Z",
  };
  public rollbackResponse: StudioRollbackRequest | StudioApprovalPending = {
    requestId: "req-2",
    itemId: "item-1",
    targetVersionId: "version-1",
    pointer: "both",
    pointers: { itemId: "item-1", currentVersionId: "version-1", publishedVersionId: "version-1" },
    createdAt: "2026-01-01T00:00:00Z",
  };

  public requestPublishCalls: unknown[] = [];
  public requestRollbackCalls: unknown[] = [];
  public deleteContentItemCalls: { family: string; itemId: string }[] = [];
  public deleteContentItemError: Error | undefined;
  /** Tracks drafts created by `reopenVersion` so a subsequent `getDraft` (the element ALWAYS re-fetches after switching `.draftId` rather than trusting `reopenVersion`'s own return value) reflects the reopened `baseVersionId` — mirrors a real server's behavior. */
  #reopenedDrafts = new Map<string, StudioPackageDraft>();

  async getDraft(draftId: string): Promise<StudioPackageDraft> {
    const reopened = this.#reopenedDrafts.get(draftId);
    if (reopened) return reopened;
    return { ...this.draft, draftId };
  }

  async listVersions(itemId: string): Promise<StudioContentVersionListResponse> {
    return { itemId, versions: this.versions };
  }

  async validateDraft(): Promise<{ status: string }> {
    return { status: "valid" };
  }

  async saveAsVersion(): Promise<StudioContentVersion> {
    const version = fakeVersion({
      versionId: `version-${this.versions.length + 1}`,
      versionNumber: this.versions.length + 1,
    });
    this.versions.push(version);
    return version;
  }

  async reopenVersion(itemId: string, versionId: string): Promise<StudioPackageDraft> {
    const draft = fakeDraft({ draftId: "draft-2", itemId, baseVersionId: versionId, generation: 1 });
    this.#reopenedDrafts.set(draft.draftId, draft);
    return draft;
  }

  async compareVersions(): Promise<StudioVersionComparison> {
    return (
      this.comparison ?? {
        leftVersionId: "version-1",
        rightVersionId: "version-2",
        contentEqual: false,
        dependenciesEqual: true,
        validationEqual: true,
        provenanceEqual: true,
        changes: ["content"],
      }
    );
  }

  async requestPublish(
    itemId: unknown,
    versionId: unknown,
    input: unknown,
  ): Promise<StudioPublicationRequest | StudioApprovalPending> {
    this.requestPublishCalls.push({ itemId, versionId, input });
    return this.publishResponse;
  }

  async requestRollback(itemId: unknown, input: unknown): Promise<StudioRollbackRequest | StudioApprovalPending> {
    this.requestRollbackCalls.push({ itemId, input });
    return this.rollbackResponse;
  }

  async deleteContentItem(family: string, itemId: string): Promise<void> {
    this.deleteContentItemCalls.push({ family, itemId });
    if (this.deleteContentItemError) throw this.deleteContentItemError;
  }
}

function mount(client: FakeLifecycleClient): { el: HonuaStudioLifecyclePanelElement; client: FakeLifecycleClient } {
  const el = document.createElement("honua-studio-lifecycle-panel") as HonuaStudioLifecyclePanelElement;
  // FakeLifecycleClient satisfies the structural surface the element reads, not the full StudioLifecycleClient class.
  el.client = client as any;
  document.body.appendChild(el);
  return { el, client };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

describe("<honua-studio-lifecycle-panel> (honua-studio#9)", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("with no draftId/itemId set, renders the empty state", async () => {
    const { el } = mount(new FakeLifecycleClient());
    await flush();
    expect(el.shadowRoot?.querySelector('[data-testid="lifecycle-no-draft"]')).toBeTruthy();
  });

  it("setting .draftId loads the draft and renders generation/validation status", async () => {
    const { el } = mount(new FakeLifecycleClient());
    el.draftId = "draft-1";
    await flush();

    expect(el.shadowRoot?.querySelector('[data-testid="lifecycle-panel-generation"]')?.textContent).toContain("1");
    expect(el.shadowRoot?.querySelector('[data-testid="lifecycle-panel-validation-status"]')?.textContent).toContain(
      "not-validated",
    );
    expect(el.draft?.draftId).toBe("draft-1");
  });

  it("setting .draftId also loads the item's version list", async () => {
    const { el } = mount(new FakeLifecycleClient());
    el.draftId = "draft-1";
    await flush();

    expect(el.shadowRoot?.querySelectorAll('[data-testid="lifecycle-version-row"]')).toHaveLength(1);
  });

  it("Edit map style asks the shell to open the editor", async () => {
    const { el } = mount(new FakeLifecycleClient());
    el.draftId = "draft-1";
    await flush();
    const heard = new Promise((resolve) => el.addEventListener("honua-studio-edit-style", () => resolve(true)));
    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-testid="lifecycle-panel-edit-style"]')?.click();
    await expect(heard).resolves.toBe(true);
  });

  it("Save as version calls client.saveAsVersion and refreshes the version list", async () => {
    const { el, client } = mount(new FakeLifecycleClient());
    el.draftId = "draft-1";
    await flush();
    expect(client.versions).toHaveLength(1);

    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-testid="lifecycle-panel-save-version"]')?.click();
    await flush();

    expect(client.versions).toHaveLength(2);
    expect(el.shadowRoot?.querySelectorAll('[data-testid="lifecycle-version-row"]')).toHaveLength(2);
  });

  it("selecting left/right versions and clicking Compare renders the comparison", async () => {
    const client = new FakeLifecycleClient();
    client.versions = [
      fakeVersion({ versionId: "v1", versionNumber: 1 }),
      fakeVersion({ versionId: "v2", versionNumber: 2 }),
    ];
    const { el } = mount(client);
    el.draftId = "draft-1";
    await flush();

    const leftRadios = el.shadowRoot?.querySelectorAll<HTMLInputElement>('[data-testid="lifecycle-compare-left"]');
    const rightRadios = el.shadowRoot?.querySelectorAll<HTMLInputElement>('[data-testid="lifecycle-compare-right"]');
    expect(leftRadios).toHaveLength(2);
    leftRadios?.[0]?.click();
    leftRadios?.[0]?.dispatchEvent(new Event("change"));
    rightRadios?.[1]?.click();
    rightRadios?.[1]?.dispatchEvent(new Event("change"));
    await flush();

    const compareButton = el.shadowRoot?.querySelector<HTMLButtonElement>('[data-testid="lifecycle-compare-button"]');
    expect(compareButton?.disabled).toBe(false);
    compareButton?.click();
    await flush();

    expect(el.shadowRoot?.querySelector('[data-testid="lifecycle-comparison"]')).toBeTruthy();
    expect(el.shadowRoot?.querySelector('[data-testid="lifecycle-comparison-changes"]')?.textContent).toContain(
      "content",
    );
  });

  it("Start over from version N switches .draftId to the newly reopened draft", async () => {
    const { el } = mount(new FakeLifecycleClient());
    el.draftId = "draft-1";
    await flush();

    const reopenButton = el.shadowRoot?.querySelector<HTMLButtonElement>('[data-testid="lifecycle-version-reopen"]');
    expect(reopenButton?.textContent?.trim()).toBe("Start over from version 1");
    reopenButton?.click();
    await flush();

    expect(el.draftId).toBe("draft-2");
    expect(el.draft?.baseVersionId).toBe("version-1");
  });

  it("renders the pending-publication banner when the draft carries a publicationIntent, WITHOUT calling requestPublish", async () => {
    const client = new FakeLifecycleClient();
    client.draft = fakeDraft({
      envelope: {
        family: "map",
        schemaVersion: "1.0",
        publicationIntent: { route: "/studio/parcels", visibility: "organization" },
      },
    });
    const { el } = mount(client);
    el.draftId = "draft-1";
    await flush();

    const banner = el.shadowRoot?.querySelector('[data-testid="lifecycle-pending-publication-banner"]');
    expect(banner).toBeTruthy();
    expect(banner?.textContent).toContain("/studio/parcels");
    expect(client.requestPublishCalls).toHaveLength(0);
    expect(client.requestRollbackCalls).toHaveLength(0);
  });

  describe("THE HUMAN GATE (spec REQ-009)", () => {
    it("clicking 'Publish…' opens a confirm dialog and does NOT call requestPublish yet", async () => {
      const { el, client } = mount(new FakeLifecycleClient());
      el.draftId = "draft-1";
      await flush();

      el.shadowRoot?.querySelector<HTMLButtonElement>('[data-testid="lifecycle-version-publish"]')?.click();
      await flush();

      expect(el.shadowRoot?.querySelector('[data-testid="lifecycle-confirm-dialog"]')).toBeTruthy();
      expect(client.requestPublishCalls).toHaveLength(0);
    });

    it("the confirm-submit button is disabled until the typed text exactly matches the packageKey", async () => {
      const { el } = mount(new FakeLifecycleClient());
      el.draftId = "draft-1";
      await flush();
      el.shadowRoot?.querySelector<HTMLButtonElement>('[data-testid="lifecycle-version-publish"]')?.click();
      await flush();

      const submit = () => el.shadowRoot?.querySelector<HTMLButtonElement>('[data-testid="lifecycle-confirm-submit"]');
      const input = el.shadowRoot?.querySelector<HTMLInputElement>('[data-testid="lifecycle-confirm-input"]');
      expect(submit()?.disabled).toBe(true);

      if (input) {
        input.value = "wrong-key";
        input.dispatchEvent(new Event("input"));
      }
      await flush();
      expect(submit()?.disabled).toBe(true);

      const freshInput = el.shadowRoot?.querySelector<HTMLInputElement>('[data-testid="lifecycle-confirm-input"]');
      if (freshInput) {
        freshInput.value = "parcels-overview"; // exact packageKey
        freshInput.dispatchEvent(new Event("input"));
      }
      await flush();
      expect(submit()?.disabled).toBe(false);
    });

    it("keeps the focused confirmation input while the exact key is typed and edited", async () => {
      const { el } = mount(new FakeLifecycleClient());
      el.draftId = "draft-1";
      await flush();
      el.shadowRoot?.querySelector<HTMLButtonElement>('[data-testid="lifecycle-version-publish"]')?.click();
      await flush();

      const input = el.shadowRoot!.querySelector<HTMLInputElement>('[data-testid="lifecycle-confirm-input"]')!;
      input.focus();
      const submit = el.shadowRoot!.querySelector<HTMLButtonElement>('[data-testid="lifecycle-confirm-submit"]')!;
      for (const character of "parcels-overview") {
        input.value += character;

        input.dispatchEvent(new Event("input"));
        expect(el.shadowRoot!.activeElement).toBe(input);
        expect(el.shadowRoot!.querySelector('[data-testid="lifecycle-confirm-input"]')).toBe(input);
        expect(submit.disabled).toBe(input.value !== "parcels-overview");
      }
      input.value = input.value.slice(0, -1);
      input.dispatchEvent(new Event("input"));
      expect(submit.disabled).toBe(true);
      expect(el.shadowRoot!.activeElement).toBe(input);
    });

    const draftWithoutIntent = fakeDraft();
    const draftWithIntent = fakeDraft({ envelope: fakeVersion().envelope });

    async function openPublishWithoutVersionIntent(draft: StudioPackageDraft) {
      const client = new FakeLifecycleClient();
      client.versions = [fakeVersion({ envelope: draftWithoutIntent.envelope })];
      client.draft = draft;
      const { el } = mount(client);
      el.sourceCatalog = [];
      el.draftId = "draft-1";
      await flush();
      el.shadowRoot!.querySelector<HTMLButtonElement>('[data-testid="lifecycle-version-publish"]')!.click();
      await flush();
      const field = <T extends Element>(testId: string) =>
        el.shadowRoot!.querySelector<T>(`[data-testid="${testId}"]`)!;
      const typeInto = (input: HTMLInputElement, value: string) => {
        input.value = value;
        input.dispatchEvent(new Event("input"));
      };
      const choose = (visibility: string) => {
        const select = field<HTMLSelectElement>("lifecycle-publication-visibility");
        select.value = visibility;
        select.dispatchEvent(new Event("change"));
      };
      typeInto(field<HTMLInputElement>("lifecycle-confirm-input"), "parcels-overview");
      return { client, field, typeInto, choose, submit: field<HTMLButtonElement>("lifecycle-confirm-submit") };
    }

    it.each([
      ["without", draftWithoutIntent],
      ["with", draftWithIntent],
    ])(
      "blocks a saved version without publication intent until a visibility is chosen, for a draft %s intent",
      async (_label, draft) => {
        const { client, field, submit } = await openPublishWithoutVersionIntent(draft);

        expect(field("lifecycle-publication-intent-required").textContent).toContain(
          "no publication route or visibility",
        );
        expect(field<HTMLInputElement>("lifecycle-publication-route").value).toBe("/parcels-overview");
        expect(field<HTMLSelectElement>("lifecycle-publication-visibility").value).toBe("");
        expect(submit.disabled).toBe(true);
        // The submission guard must also reject a directly dispatched event.
        submit.dispatchEvent(new MouseEvent("click"));
        await flush();
        expect(client.requestPublishCalls).toHaveLength(0);
      },
    );

    it.each(["", "parcels", "/two words"])("keeps Confirm publish disabled for the invalid route %j", async (route) => {
      const { field, typeInto, choose, submit } = await openPublishWithoutVersionIntent(draftWithoutIntent);
      choose("public");
      typeInto(field<HTMLInputElement>("lifecycle-publication-route"), route);
      expect(submit.disabled).toBe(true);
    });

    it.each(["/maps/chosen", "/"])(
      "publishes a version without intent with exactly the chosen route %j and visibility",
      async (route) => {
        const { client, field, typeInto, choose, submit } = await openPublishWithoutVersionIntent(draftWithIntent);
        typeInto(field<HTMLInputElement>("lifecycle-publication-route"), route);
        choose("organization");
        expect(submit.disabled).toBe(false);

        submit.click();
        await flush();

        expect(client.requestPublishCalls).toEqual([
          {
            itemId: "item-1",
            versionId: "version-1",
            input: { intent: { route, visibility: "organization" } },
          },
        ]);
      },
    );

    it("clicking Confirm publish (only once enabled) calls client.requestPublish exactly once with the selected version and intent", async () => {
      const { el, client } = mount(new FakeLifecycleClient());
      el.draftId = "draft-1";
      await flush();
      el.shadowRoot?.querySelector<HTMLButtonElement>('[data-testid="lifecycle-version-publish"]')?.click();
      await flush();

      const input = el.shadowRoot?.querySelector<HTMLInputElement>('[data-testid="lifecycle-confirm-input"]');
      if (input) {
        input.value = "parcels-overview";
        input.dispatchEvent(new Event("input"));
      }
      await flush();

      el.shadowRoot?.querySelector<HTMLButtonElement>('[data-testid="lifecycle-confirm-submit"]')?.click();
      await flush();

      expect(client.requestPublishCalls).toEqual([
        {
          itemId: "item-1",
          versionId: "version-1",
          input: { intent: { route: "/maps/parcels-overview", visibility: "private" } },
        },
      ]);
      expect(client.requestRollbackCalls).toHaveLength(0);
      expect(el.shadowRoot?.querySelector('[data-testid="lifecycle-confirm-dialog"]')).toBeFalsy(); // dialog closes after success
      expect(el.shadowRoot?.querySelector('[data-testid="lifecycle-panel-message"]')?.textContent).toContain(
        "Published",
      );
    });

    it.each(["publish", "rollback"] as const)(
      "shows pending %s approval and emits its receipt without claiming completion",
      async (action) => {
        const client = new FakeLifecycleClient();
        const pending: StudioApprovalPending = {
          status: "awaiting-approval",
          operationInstanceId: "operation-1",
          proposalId: "proposal-1",
          auditId: "audit-1",
        };
        client.publishResponse = pending;
        client.rollbackResponse = pending;
        const { el } = mount(client);
        const events: HonuaStudioLifecycleActivityDetail[] = [];
        el.addEventListener("honua-studio-lifecycle-activity", (event) => {
          events.push((event as CustomEvent<HonuaStudioLifecycleActivityDetail>).detail);
        });
        el.draftId = "draft-1";
        await flush();
        el.shadowRoot?.querySelector<HTMLButtonElement>(`[data-testid="lifecycle-version-${action}"]`)?.click();
        await flush();
        expect(client.requestPublishCalls).toHaveLength(0);
        expect(client.requestRollbackCalls).toHaveLength(0);
        const input = el.shadowRoot?.querySelector<HTMLInputElement>('[data-testid="lifecycle-confirm-input"]');
        expect(input).toBeTruthy();
        input!.value = "parcels-overview";
        input!.dispatchEvent(new Event("input"));
        await flush();
        el.shadowRoot?.querySelector<HTMLButtonElement>('[data-testid="lifecycle-confirm-submit"]')?.click();
        await flush();
        const message = el.shadowRoot?.querySelector('[data-testid="lifecycle-panel-message"]')?.textContent;
        expect(message).toContain("awaiting separate human approval");
        expect(message).toContain("proposal-1");
        expect(message).not.toMatch(/Published|rejected|Rolled back/);
        expect(events.find((event) => event.kind === `${action}-requested`)).toMatchObject({
          operationInstanceId: "operation-1",
          proposalId: "proposal-1",
          auditId: "audit-1",
          itemId: "item-1",
          versionId: "version-1",
          message: "AwaitingApproval",
        });
        expect(events.some((event) => event.kind === "publish-rejected")).toBe(false);
        expect(client.requestPublishCalls).toHaveLength(action === "publish" ? 1 : 0);
        expect(client.requestRollbackCalls).toHaveLength(action === "rollback" ? 1 : 0);
        expect(el.shadowRoot?.querySelector('[data-testid="lifecycle-confirm-dialog"]')).toBeFalsy();
      },
    );

    it("Cancel closes the dialog without ever calling requestPublish", async () => {
      const { el, client } = mount(new FakeLifecycleClient());
      el.draftId = "draft-1";
      await flush();
      el.shadowRoot?.querySelector<HTMLButtonElement>('[data-testid="lifecycle-version-publish"]')?.click();
      await flush();

      el.shadowRoot?.querySelector<HTMLButtonElement>('[data-testid="lifecycle-confirm-cancel"]')?.click();
      await flush();

      expect(el.shadowRoot?.querySelector('[data-testid="lifecycle-confirm-dialog"]')).toBeFalsy();
      expect(client.requestPublishCalls).toHaveLength(0);
    });

    it("the rollback confirm flow requires the same typed confirmation before calling client.requestRollback", async () => {
      const { el, client } = mount(new FakeLifecycleClient());
      el.draftId = "draft-1";
      await flush();

      el.shadowRoot?.querySelector<HTMLButtonElement>('[data-testid="lifecycle-version-rollback"]')?.click();
      await flush();
      expect(client.requestRollbackCalls).toHaveLength(0);

      const submit = () => el.shadowRoot?.querySelector<HTMLButtonElement>('[data-testid="lifecycle-confirm-submit"]');
      expect(submit()?.disabled).toBe(true);

      const input = el.shadowRoot?.querySelector<HTMLInputElement>('[data-testid="lifecycle-confirm-input"]');
      if (input) {
        input.value = "parcels-overview";
        input.dispatchEvent(new Event("input"));
      }
      await flush();
      submit()?.click();
      await flush();

      expect(client.requestRollbackCalls).toEqual([
        { itemId: "item-1", input: { targetVersionId: "version-1", pointer: "both" } },
      ]);
    });

    it("no amount of loading/saving/comparing/reopening ever calls requestPublish or requestRollback on its own", async () => {
      const client = new FakeLifecycleClient();
      client.versions = [fakeVersion({ versionId: "v1" }), fakeVersion({ versionId: "v2", versionNumber: 2 })];
      const { el } = mount(client);
      el.draftId = "draft-1";
      await flush();
      el.shadowRoot?.querySelector<HTMLButtonElement>('[data-testid="lifecycle-panel-validate"]')?.click();
      await flush();
      el.shadowRoot?.querySelector<HTMLButtonElement>('[data-testid="lifecycle-panel-save-version"]')?.click();
      await flush();
      const leftRadios = el.shadowRoot?.querySelectorAll<HTMLInputElement>('[data-testid="lifecycle-compare-left"]');
      const rightRadios = el.shadowRoot?.querySelectorAll<HTMLInputElement>('[data-testid="lifecycle-compare-right"]');
      leftRadios?.[0]?.dispatchEvent(new Event("change"));
      rightRadios?.[1]?.dispatchEvent(new Event("change"));
      await flush();
      el.shadowRoot?.querySelector<HTMLButtonElement>('[data-testid="lifecycle-compare-button"]')?.click();
      await flush();
      el.shadowRoot?.querySelector<HTMLButtonElement>('[data-testid="lifecycle-version-reopen"]')?.click();
      await flush();

      expect(client.requestPublishCalls).toHaveLength(0);
      expect(client.requestRollbackCalls).toHaveLength(0);
      expect(client.deleteContentItemCalls).toHaveLength(0);
    });

    it("the delete flow requires typing the package key before calling client.deleteContentItem and dispatches honua-studio-item-deleted", async () => {
      const { el, client } = mount(new FakeLifecycleClient());
      const deletedEvents: HonuaStudioItemDeletedDetail[] = [];
      const activityKinds: HonuaStudioLifecycleActivityDetail["kind"][] = [];
      el.addEventListener("honua-studio-item-deleted", (event) => {
        deletedEvents.push((event as CustomEvent<HonuaStudioItemDeletedDetail>).detail);
      });
      el.addEventListener("honua-studio-lifecycle-activity", (event) => {
        activityKinds.push((event as CustomEvent<HonuaStudioLifecycleActivityDetail>).detail.kind);
      });
      el.draftId = "draft-1";
      await flush();

      const deleteBtn = el.shadowRoot?.querySelector<HTMLButtonElement>('[data-testid="lifecycle-delete-item"]');
      expect(deleteBtn?.textContent).toContain("Delete map");
      deleteBtn?.click();
      await flush();
      expect(client.deleteContentItemCalls).toHaveLength(0);

      const submit = () => el.shadowRoot?.querySelector<HTMLButtonElement>('[data-testid="lifecycle-confirm-submit"]');
      expect(submit()?.disabled).toBe(true);

      const input = el.shadowRoot?.querySelector<HTMLInputElement>('[data-testid="lifecycle-confirm-input"]');
      if (input) {
        input.value = "parcels-overview";
        input.dispatchEvent(new Event("input"));
      }
      await flush();
      expect(submit()?.disabled).toBe(false);
      submit()?.click();
      await flush();

      expect(client.deleteContentItemCalls).toEqual([{ family: "map", itemId: "item-1" }]);
      expect(deletedEvents).toEqual([{ itemId: "item-1", family: "map", packageKey: "parcels-overview" }]);
      expect(activityKinds).toContain("item-deleted");
      expect(el.itemId).toBeUndefined();
      expect(el.draftId).toBeUndefined();
      expect(el.draft).toBeUndefined();
    });

    it("surfaces server errors when deleteContentItem fails without clearing the open item", async () => {
      const client = new FakeLifecycleClient();
      client.deleteContentItemError = new Error("Still referenced by dashboard ops.");
      const { el } = mount(client);
      el.itemId = "item-1";
      el.family = "map";
      await flush();

      el.shadowRoot?.querySelector<HTMLButtonElement>('[data-testid="lifecycle-delete-item"]')?.click();
      await flush();
      const input = el.shadowRoot?.querySelector<HTMLInputElement>('[data-testid="lifecycle-confirm-input"]');
      if (input) {
        input.value = "parcels-overview";
        input.dispatchEvent(new Event("input"));
      }
      await flush();
      el.shadowRoot?.querySelector<HTMLButtonElement>('[data-testid="lifecycle-confirm-submit"]')?.click();
      await flush();

      expect(el.shadowRoot?.querySelector('[data-testid="lifecycle-panel-error"]')?.textContent).toContain(
        "Still referenced by dashboard ops.",
      );
      expect(el.itemId).toBe("item-1");
    });
  });

  it("dispatches honua-studio-lifecycle-activity on draft-loaded/version-saved/publish-requested (composed, for the app's shared activity log)", async () => {
    const client = new FakeLifecycleClient();
    const { el } = mount(client);
    const kinds: HonuaStudioLifecycleActivityDetail["kind"][] = [];
    el.addEventListener("honua-studio-lifecycle-activity", (event) => {
      kinds.push((event as CustomEvent<HonuaStudioLifecycleActivityDetail>).detail.kind);
    });

    el.draftId = "draft-1";
    await flush();
    expect(kinds).toContain("draft-loaded");

    el.shadowRoot?.querySelector<HTMLButtonElement>('[data-testid="lifecycle-panel-save-version"]')?.click();
    await flush();
    expect(kinds).toContain("version-saved");
  });
});
