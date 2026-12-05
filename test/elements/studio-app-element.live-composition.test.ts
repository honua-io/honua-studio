// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const attachedAgentOptions = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock("@honua/studio-agent-sdk/agent-tools", async (importOriginal) => {
  const original = await importOriginal<typeof import("@honua/studio-agent-sdk/agent-tools")>();
  return {
    ...original,
    createStudioAgentSession: (options: Record<string, unknown>) => {
      attachedAgentOptions.push(options);
      return original.createStudioAgentSession(
        options as unknown as Parameters<typeof original.createStudioAgentSession>[0],
      );
    },
  };
});

import { mintFixtureAccessToken, startMockServer } from "../../mock-server.mjs";
import { registerAllStudioElements } from "../../src/elements/registry.js";
import type { HonuaStudioAppElement } from "../../src/elements/studio-app-element.js";
import type { HonuaStudioChatElement } from "../../src/elements/studio-chat-element.js";
import type { HonuaStudioEditingModeChangeDetail } from "../../src/elements/types.js";
import { parseStudioDraftResult } from "../../src/mcp/studio-tools.js";

const networkFetch = globalThis.fetch;

import { installRuntimeConfig, runtimeConfig } from "../../src/runtime-config.js";

registerAllStudioElements();

/**
 * Same discipline as `studio-app-element.test.ts`: assign a `SessionAdapter`
 * BEFORE `appendChild` so the element is in host-adapter auth mode (no OIDC
 * discovery fetch to race), and disable the network so the catalog fetch this
 * shell makes on connect fails fast and silently.
 * Nothing in this file is about either.
 */
function mount(token = "fixture-token"): HonuaStudioAppElement {
  const element = document.createElement("honua-studio-app") as HonuaStudioAppElement;
  element.session = { getToken: async () => token, onExpired: () => () => {} };
  document.body.appendChild(element);
  return element;
}

function control<T extends Element>(element: HonuaStudioAppElement, testId: string): T {
  const found = element.shadowRoot?.querySelector<T>(`[data-testid="${testId}"]`);
  if (!found) throw new Error(`missing control: ${testId}`);
  return found;
}

function enableDraftFetch(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { id: number; method: string };
      if (body.method === "initialize") {
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-03-26" } }),
          { headers: { "content-type": "application/json", "mcp-session-id": "session-1" } },
        );
      }
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            structuredContent: {
              draftId: "draft-current",
              packageKey: "pkg-live",
              generation: 1,
              envelope: { family: "map", schemaVersion: "1", body: { layers: [], view: {}, widgets: [] } },
            },
          },
        }),
        { headers: { "content-type": "application/json" } },
      );
    }),
  );
}

async function goLive(element: HonuaStudioAppElement, packageKey: string, family?: string): Promise<void> {
  control<HTMLButtonElement>(element, "live-composition-toggle").click();
  control<HTMLInputElement>(element, "live-composition-package-key").value = packageKey;
  if (family) control<HTMLSelectElement>(element, "live-composition-family").value = family;
  control<HTMLFormElement>(element, "live-composition-form").dispatchEvent(
    new Event("submit", { bubbles: true, cancelable: true }),
  );
}

beforeEach(() => {
  attachedAgentOptions.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new Error("network disabled in unit tests"))),
  );
});

afterEach(async () => {
  // `HostAdapterAuthSession` resolves the host token in a fire-and-forget
  // microtask and re-renders on the result. Most tests here are synchronous,
  // so that resolution would otherwise land *after* the DOM was torn down and
  // repaint a detached shadow root — which happy-dom reports as an unhandled
  // rejection rather than a test failure. Let it settle first.
  await new Promise((resolve) => setTimeout(resolve, 0));
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  installRuntimeConfig(undefined);
});

describe("<honua-studio-app> live-composition affordance (honua-studio#23 REQ-004)", () => {
  it.each([
    { serverBaseUrl: "/api", mcpBaseUrl: "" },
    { serverBaseUrl: "https://example.test/tenant/api", mcpBaseUrl: "https://example.test/tenant" },
  ])("keeps the agent REST base separate from MCP at $mcpBaseUrl", async ({ serverBaseUrl, mcpBaseUrl }) => {
    installRuntimeConfig({ ...runtimeConfig(), serverBaseUrl, mcpBaseUrl });
    enableDraftFetch();
    const element = mount();
    element.sourceCatalog = [];
    element.enableLiveEditing({ baseUrl: mcpBaseUrl, packageKey: "pkg-live-routes" });
    await vi.waitFor(() => expect(attachedAgentOptions).toHaveLength(1));
    expect(attachedAgentOptions[0]?.baseUrl).toBe(serverBaseUrl);
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url) === `${mcpBaseUrl}/mcp`)).toBe(true);
  });

  it("boots in fixture mode with the control collapsed — fixture is the default (REQ-005)", () => {
    const element = mount();
    expect(control(element, "live-composition-status").textContent).toBe("Fixture mode");
    expect(control<HTMLFormElement>(element, "live-composition-form").hidden).toBe(true);
    expect(control(element, "live-composition-toggle").getAttribute("aria-expanded")).toBe("false");
    expect(element.toolCallOrchestrator.isLive).toBe(false);
  });

  it("opens the connect form from the header button", () => {
    const element = mount();
    control<HTMLButtonElement>(element, "live-composition-toggle").click();
    expect(control<HTMLFormElement>(element, "live-composition-form").hidden).toBe(false);
    expect(control(element, "live-composition-toggle").getAttribute("aria-expanded")).toBe("true");
  });

  it("attaches a live session from the UI — no window.__honuaStudioApp required", async () => {
    const element = mount();
    await goLive(element, "pkg-live-1", "app");

    expect(element.toolCallOrchestrator.isLive).toBe(true);
    expect(control(element, "live-composition-status").textContent).toContain("pkg-live-1");
    expect(control(element, "live-composition-status").getAttribute("data-mode")).toBe("live");
    expect(control(element, "live-composition-toggle").textContent).toBe("Return to fixture");
    expect(control<HTMLFormElement>(element, "live-composition-form").hidden).toBe(true);
  });

  it("refuses to connect without a package key rather than attaching a nameless session", async () => {
    const element = mount();
    await goLive(element, "   ");
    expect(element.toolCallOrchestrator.isLive).toBe(false);
    expect(control(element, "live-composition-status").textContent).toBe("Fixture mode");
  });

  it("returns to fixture mode from the same button", async () => {
    const element = mount();
    await goLive(element, "pkg-live-1");
    control<HTMLButtonElement>(element, "live-composition-toggle").click();

    expect(element.toolCallOrchestrator.isLive).toBe(false);
    expect(control(element, "live-composition-status").textContent).toBe("Fixture mode");
    expect(control(element, "live-composition-toggle").textContent).toBe("Go live…");
  });

  it("announces every mode change so an embedding host can mirror it", async () => {
    const element = mount();
    const changes: HonuaStudioEditingModeChangeDetail[] = [];
    element.addEventListener("honua-studio-editing-mode-change", (event) => {
      changes.push((event as CustomEvent<HonuaStudioEditingModeChangeDetail>).detail);
    });

    await goLive(element, "pkg-live-1", "map");
    element.disableLiveEditing();

    expect(changes).toEqual([{ mode: "live", packageKey: "pkg-live-1", family: "map" }, { mode: "fixture" }]);
  });

  it("records the switch in the shared activity log, like any other consequential action", async () => {
    const element = mount();
    await goLive(element, "pkg-live-1", "map");
    const chat = element.querySelector<HonuaStudioChatElement>("honua-studio-chat");
    const entries = chat?.activityLog.entries().filter((entry) => entry.type === "editing_mode_changed") ?? [];
    expect(entries).toHaveLength(1);
    expect(entries[0]?.detail).toMatchObject({ mode: "live", packageKey: "pkg-live-1" });
  });

  it("keeps the programmatic API working — the test hook path #7 established still applies", () => {
    const element = mount();
    element.enableLiveEditing({ packageKey: "pkg-programmatic", family: "map" });
    expect(element.toolCallOrchestrator.isLive).toBe(true);
    expect(control(element, "live-composition-status").textContent).toContain("pkg-programmatic");
  });

  it("offers only composition-eligible package families", () => {
    const element = mount();
    const options = [...control<HTMLSelectElement>(element, "live-composition-family").options].map(
      (option) => option.value,
    );
    expect(options).toEqual(["map", "app"]);
  });
});

it("blocks chat during setup and returns to fixture mode on failure", async () => {
  const element = mount();
  let rejectSetup!: (reason: Error) => void;
  vi.spyOn(element.toolCallOrchestrator, "ensureLiveDraft").mockImplementation(
    () =>
      new Promise((_, reject) => {
        rejectSetup = reject;
      }),
  );
  element.enableLiveEditing({ packageKey: "pkg-pending", family: "map" });
  const chat = element.querySelector<HonuaStudioChatElement>("honua-studio-chat")!;
  expect(chat.shadowRoot?.querySelector<HTMLButtonElement>('[data-testid="studio-chat-send"]')?.disabled).toBe(true);
  await chat.sendMessage("must not reach raw transport");
  expect(chat.activityLog.entries().some((entry) => entry.type === "user_message_sent")).toBe(false);
  rejectSetup(new Error("draft initialization failed"));
  await vi.waitFor(() => expect(element.toolCallOrchestrator.isLive).toBe(false));
  expect(control(element, "live-composition-status").textContent).toBe("Fixture mode");
  expect(chat.shadowRoot?.querySelector<HTMLButtonElement>('[data-testid="studio-chat-send"]')?.disabled).toBe(false);
});

it("retains approval during automatic setup and resumes chat after an authorized reload", async () => {
  const server = await startMockServer({ approvalTools: ["honua_studio_create_draft"] });
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.body) {
      const body = JSON.parse(String(init.body));
      if (body.method === "tools/call") calls.push(body.params.name);
    }
    return networkFetch(input, init);
  });
  installRuntimeConfig({ ...runtimeConfig(), serverBaseUrl: `${server.url}/api`, mcpBaseUrl: server.url });
  const element = mount(mintFixtureAccessToken());
  try {
    element.sourceCatalog = [];
    element.enableLiveEditing({ packageKey: "pkg-held" });
    const chat = element.querySelector<HonuaStudioChatElement>("honua-studio-chat")!;
    await vi.waitFor(() => expect(element.pendingEditorApproval).toBeDefined());
    expect(element.toolCallOrchestrator.isLive).toBe(true);
    expect(attachedAgentOptions).toHaveLength(0);
    expect(chat.shadowRoot?.querySelector<HTMLInputElement>('[data-testid="studio-chat-input"]')?.disabled).toBe(true);
    await chat.sendMessage("must remain held");
    expect(chat.activityLog.entries().some((entry) => entry.type === "user_message_sent")).toBe(false);
    await expect(element.toolCallOrchestrator.ensureLiveDraft()).rejects.toMatchObject({ code: "approval-pending" });
    expect(calls.filter((name) => name === "honua_studio_create_draft")).toHaveLength(1);
    const approved = parseStudioDraftResult(
      server.resolveDraftOperation(element.pendingEditorApproval!.proposalId, "approve") as Parameters<
        typeof parseStudioDraftResult
      >[0],
    );
    await element.resumeLiveDraft(approved.draftId);
    await vi.waitFor(() => expect(attachedAgentOptions).toHaveLength(1));
    expect(chat.shadowRoot?.querySelector<HTMLInputElement>('[data-testid="studio-chat-input"]')?.disabled).toBe(false);
    expect(element.pendingEditorApproval).toBeUndefined();
    expect(calls.filter((name) => name === "honua_studio_create_draft")).toHaveLength(1);
    expect(calls).toContain("honua_studio_get_draft");
  } finally {
    element.remove();
    await server.close();
  }
});

it("discards a rejected live edit through the public host action before reloading", async () => {
  const server = await startMockServer({ approvalTools: ["honua_studio_add_layer"] });
  vi.stubGlobal("fetch", networkFetch);
  installRuntimeConfig({ ...runtimeConfig(), serverBaseUrl: `${server.url}/api`, mcpBaseUrl: server.url });
  const element = mount(mintFixtureAccessToken());
  try {
    element.sourceCatalog = [];
    element.enableLiveEditing({ packageKey: "pkg-rejected" });
    await vi.waitFor(() => expect(attachedAgentOptions).toHaveLength(1));
    const binding = await element.toolCallOrchestrator.ensureLiveDraft();
    const intent = { toolName: "addLayer", arguments: { layer: { id: "parcels", sourceId: "hi-parcels" } } };
    await element.toolCallOrchestrator.handleToolCall(intent);
    expect(element.pendingEditorApproval).toBeDefined();
    server.resolveDraftOperation(element.pendingEditorApproval!.proposalId, "reject");
    element.discardEditorApprovalHold();
    expect(element.pendingEditorApproval).toBeUndefined();
    await element.resumeLiveDraft(binding.draftId);
    expect((await element.toolCallOrchestrator.ensureLiveDraft()).generation).toBe(binding.generation);
    await element.toolCallOrchestrator.handleToolCall(intent);
    expect(element.pendingEditorApproval).toBeDefined();
  } finally {
    element.remove();
    await server.close();
  }
});

describe("<honua-studio-app> map wiring (honua-studio#23)", () => {
  it("keeps durable mutations out of the local runtime plane so SDK discovery owns them", () => {
    const element = document.createElement("honua-studio-app") as HonuaStudioAppElement;
    const names = element.agentToolDefinitions(element.aiMapKit).map((tool) => tool.name);
    expect(names).toContain("inspectMap");
    expect(names).toContain("selectFeature");
    expect(names).not.toContain("honua_studio_add_layer");
    expect(names).not.toContain("honua_studio_set_view");
    expect(names).not.toContain("honua_studio_set_layer_visibility");
    expect(names).not.toContain("addLayer");
    expect(names).not.toContain("setViewport");
    expect(names.some((name) => name.startsWith("honua_studio_"))).toBe(false);
  });

  it("retains a replaceable discovery-provider seam around today's static schemas", () => {
    const element = document.createElement("honua-studio-app") as HonuaStudioAppElement;
    element.agentToolDefinitions = () => [
      {
        name: "discoveredProbe",
        description: "Test replacement for the static schema provider.",
        mode: "read",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
      },
    ];
    expect(element.agentToolDefinitions(element.aiMapKit).map((tool) => tool.name)).toEqual(["discoveredProbe"]);
  });

  it("keeps pre-connect tool-schema configuration side-effect free so orchestration shares the chat log", async () => {
    const element = document.createElement("honua-studio-app") as HonuaStudioAppElement;
    element.agentToolDefinitions = () => [];
    element.session = { getToken: async () => "fixture-token", onExpired: () => () => {} };
    document.body.appendChild(element);

    await element.toolCallOrchestrator.handleToolCall({
      toolName: "addLayer",
      arguments: { layer: { id: "roads", sourceId: "roads-source" } },
    });

    const chat = element.querySelector<HonuaStudioChatElement>("honua-studio-chat");
    expect(chat?.activityLog.entries().some((entry) => entry.type === "composition_command_applied")).toBe(true);
  });

  it("rebuilds both live clients with replacement host credentials even when the host owns the catalog", async () => {
    enableDraftFetch();
    const element = mount();
    element.sourceCatalog = [];
    element.enableLiveEditing({ packageKey: "pkg-live-auth" });
    await vi.waitFor(() => expect(attachedAgentOptions).toHaveLength(1));
    const firstSession = element.querySelector<HonuaStudioChatElement>("honua-studio-chat")?.agentSession;

    element.session = { getToken: async () => "replacement-token", onExpired: () => () => {} };

    await vi.waitFor(() => expect(attachedAgentOptions).toHaveLength(2));
    const secondSession = element.querySelector<HonuaStudioChatElement>("honua-studio-chat")?.agentSession;
    expect(secondSession).not.toBe(firstSession);
    const replacementAuth = attachedAgentOptions[1]?.auth as { getAccessToken: () => Promise<string | undefined> };
    await expect(replacementAuth.getAccessToken()).resolves.toBe("replacement-token");
  });

  it("hands host certification options to the live agent session and rebuilds it when they change", async () => {
    enableDraftFetch();
    const element = mount();
    element.sourceCatalog = [];
    element.enableLiveEditing({ packageKey: "pkg-live-certified" });
    await vi.waitFor(() => expect(attachedAgentOptions).toHaveLength(1));
    expect(attachedAgentOptions[0]).not.toHaveProperty("certification");
    expect(attachedAgentOptions[0]).not.toHaveProperty("transcriptVerifier");

    const certification = {
      candidateId: "sha256:candidate",
      releaseId: "2026.1",
      endpointIdentity: "https://studio.example",
      actionId: "studio.setup",
      runNonce: "run-2",
    };
    const transcriptVerifier = { verify: vi.fn(async () => ({ ok: true })) };
    element.agentCertification = { certification, transcriptVerifier };

    await vi.waitFor(() => expect(attachedAgentOptions).toHaveLength(2));
    expect(attachedAgentOptions[1]?.certification).toBe(certification);
    expect(attachedAgentOptions[1]?.transcriptVerifier).toBe(transcriptVerifier);
    expect(element.agentCertification?.certification).toBe(certification);
  });

  it("ignores draft events emitted by a superseded agent session", async () => {
    enableDraftFetch();
    const element = mount();
    element.sourceCatalog = [];
    element.enableLiveEditing({ packageKey: "pkg-live-stale" });
    await vi.waitFor(() => expect(attachedAgentOptions).toHaveLength(1));
    const staleOnEvent = attachedAgentOptions[0]?.onEvent as (event: unknown) => void;

    element.agentToolDefinitions = () => [];
    await vi.waitFor(() => expect(attachedAgentOptions).toHaveLength(2));
    staleOnEvent({
      type: "toolResult",
      result: {
        draft: {
          draftId: "stale-draft",
          packageKey: "pkg-live-stale",
          generation: 99,
          envelope: { family: "map", schemaVersion: "1", body: { layers: [], view: {}, widgets: [] } },
        },
      },
    });

    expect(element.toolCallOrchestrator.draftId).not.toBe("stale-draft");
    expect(element.toolCallOrchestrator.generation).not.toBe(99);
  });

  it("shows direct publication and approval receipts from the active agent session", async () => {
    enableDraftFetch();
    const element = mount();
    element.sourceCatalog = [];
    element.enableLiveEditing({ packageKey: "pkg-live-publication" });
    await vi.waitFor(() => expect(attachedAgentOptions).toHaveLength(1));
    const onEvent = attachedAgentOptions[0]?.onEvent as (event: unknown) => void;
    const chat = element.querySelector<HonuaStudioChatElement>("honua-studio-chat")!;
    const receipt = (result: unknown) => ({
      type: "toolResult",
      result: {
        ok: true,
        toolName: "honua_studio_propose_publication",
        content: JSON.stringify({ status: "ok", result }),
      },
    });
    onEvent(receipt({ status: "Published", humanConfirmationRequired: false, shareUrl: "/apps/parcels" }));
    expect(chat.shareNote).toContain("Shared —");
    expect(chat.shareNote).toContain("/apps/parcels");
    onEvent(receipt({ status: "AwaitingApproval", humanConfirmationRequired: true }));
    expect(chat.shareNote).toContain("awaiting separate human approval");

    element.agentToolDefinitions = () => [];
    await vi.waitFor(() => expect(attachedAgentOptions).toHaveLength(2));
    onEvent(receipt({ status: "Published", humanConfirmationRequired: false, shareUrl: "/apps/stale" }));
    expect(chat.shareNote).not.toContain("/apps/stale");
  });

  it("retains awaiting-approval publication handles across reload and resumes via cookie-authenticated fetchRequest", async () => {
    window.sessionStorage.clear();
    enableDraftFetch();
    const element = mount();
    element.sourceCatalog = [];
    element.enableLiveEditing({ packageKey: "pkg-live-retain" });
    await vi.waitFor(() => expect(attachedAgentOptions).toHaveLength(1));
    const onEvent = attachedAgentOptions[0]?.onEvent as (event: unknown) => void;
    onEvent({
      type: "toolResult",
      result: {
        ok: true,
        toolName: "honua_studio_propose_publication",
        content: JSON.stringify({
          status: "ok",
          result: {
            status: "AwaitingApproval",
            humanConfirmationRequired: true,
            proposalId: "prop-reload-1",
            proposalUri: "honua://proposals/prop-reload-1",
            itemId: "item-1",
            versionId: "ver-1",
            contentHash: "hash-1",
            route: "/maps/retain",
            visibility: "private",
            operationInstanceId: "op-1",
            auditId: "audit-1",
            correlationId: "corr-1",
            idempotencyIdentity: "idem-1",
          },
        }),
      },
    });
    expect(window.sessionStorage.getItem("honua.studio.preview.share-proposal")).toContain("prop-reload-1");

    const cookieFetch = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).includes("publication-proposals/prop-reload-1")) {
        return new Response(
          JSON.stringify({
            data: {
              proposalId: "prop-reload-1",
              status: "Active",
              publicationUrl: "https://studio.example/maps/retain",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const reloaded = document.createElement("honua-studio-app") as HonuaStudioAppElement;
    reloaded.session = {
      kind: "cookie",
      baseUrl: "/api/v1/studio",
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      environmentId: "env-1",
      principalId: "adminsession:subject:idp:alice",
      fetchRequest: cookieFetch,
      onExpired: () => () => {},
    };
    document.body.appendChild(reloaded);
    const reloadedChat = reloaded.querySelector<HonuaStudioChatElement>("honua-studio-chat")!;
    await vi.waitFor(() => expect(reloadedChat.shareNote).toBe("Shared — https://studio.example/maps/retain"));
    expect(
      vi.mocked(cookieFetch).mock.calls.some(([url]) => String(url).includes("publication-proposals/prop-reload-1")),
    ).toBe(true);
    expect(window.sessionStorage.getItem("honua.studio.preview.share-proposal")).toBeNull();
  });

  it("still displays publication status when sessionStorage writes fail", async () => {
    enableDraftFetch();
    const element = mount();
    element.sourceCatalog = [];
    element.enableLiveEditing({ packageKey: "pkg-live-storage-full" });
    await vi.waitFor(() => expect(attachedAgentOptions).toHaveLength(1));
    const onEvent = attachedAgentOptions[0]?.onEvent as (event: unknown) => void;
    const chat = element.querySelector<HonuaStudioChatElement>("honua-studio-chat")!;
    vi.spyOn(window.sessionStorage, "setItem").mockImplementation(() => {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    });

    onEvent({
      type: "toolResult",
      result: {
        ok: true,
        toolName: "honua_studio_propose_publication",
        content: JSON.stringify({
          status: "ok",
          result: {
            status: "AwaitingApproval",
            humanConfirmationRequired: true,
            proposalId: "prop-quota-1",
            proposalUri: "honua://proposals/prop-quota-1",
            itemId: "item-1",
            versionId: "ver-1",
            contentHash: "hash-1",
            route: "/maps/quota",
            visibility: "private",
            operationInstanceId: "op-1",
            auditId: "audit-1",
            correlationId: "corr-1",
            idempotencyIdentity: "idem-1",
          },
        }),
      },
    });

    expect(chat.shareNote).toContain("awaiting separate human approval");
  });

  it("retains pending create-draft approval receipts from the active agent session without applying an empty envelope", async () => {
    enableDraftFetch();
    const element = mount();
    element.sourceCatalog = [];
    element.enableLiveEditing({ packageKey: "pkg-live-pending-create" });
    await vi.waitFor(() => expect(attachedAgentOptions).toHaveLength(1));
    const onEvent = attachedAgentOptions[0]?.onEvent as (event: unknown) => void;
    const chat = element.querySelector<HonuaStudioChatElement>("honua-studio-chat")!;
    const beforeState = element.composition.state;
    const beforeDraftId = element.toolCallOrchestrator.draftId;
    const beforeGeneration = element.toolCallOrchestrator.generation;

    onEvent({
      type: "toolResult",
      result: {
        ok: true,
        toolName: "honua_studio_create_draft",
        content: JSON.stringify({
          status: "ok",
          result: {
            operation: {
              operationId: "studio.draft.create",
              operationInstanceId: "op-create-1",
              status: "RequiresApproval",
              policyDecision: "RequireApproval",
              proposalId: "prop-create-1",
            },
            draftId: null,
            generation: null,
            envelope: null,
          },
        }),
      },
    });

    expect(element.pendingEditorApproval).toMatchObject({
      status: "awaiting-approval",
      operationInstanceId: "op-create-1",
      proposalId: "prop-create-1",
    });
    expect(element.composition.state).toBe(beforeState);
    expect(element.toolCallOrchestrator.draftId).toBe(beforeDraftId);
    expect(element.toolCallOrchestrator.generation).toBe(beforeGeneration);
    expect(
      chat.activityLog
        .entries()
        .some(
          (entry) =>
            entry.type === "composition_command_rejected" &&
            entry.detail?.toolName === "honua_studio_create_draft" &&
            entry.detail?.code === "approval-pending",
        ),
    ).toBe(true);

    element.discardEditorApprovalHold();
    onEvent({
      type: "toolResult",
      result: {
        ok: true,
        toolName: "honua_studio_create_draft",
        draft: {
          draftId: "draft-unapproved",
          packageKey: "pkg-live-pending-create",
          generation: 99,
          operation: {
            operationId: "studio.draft.create",
            operationInstanceId: "op-create-2",
            status: "RequiresApproval",
            proposalId: "prop-create-2",
          },
        },
        content: "{}",
      },
    });

    expect(element.pendingEditorApproval).toMatchObject({
      status: "awaiting-approval",
      operationInstanceId: "op-create-2",
      proposalId: "prop-create-2",
    });
    expect(element.toolCallOrchestrator.draftId).toBe(beforeDraftId);
    expect(element.toolCallOrchestrator.generation).toBe(beforeGeneration);
    expect(element.composition.state).toBe(beforeState);
  });

  it("hands an assigned catalog straight to the auto-composed canvas", () => {
    const element = mount();
    element.sourceCatalog = [{ id: "hi-parcels", title: "Parcels", protocol: "ogc-features", geometryType: "Polygon" }];
    const canvas = element.querySelector("honua-studio-canvas") as { sourceCatalog?: readonly { id: string }[] };
    expect(canvas.sourceCatalog?.map((entry) => entry.id)).toEqual(["hi-parcels"]);
  });

  it("builds an SDK AI map kit over the same composition controller", async () => {
    const element = mount();
    element.sourceCatalog = [{ id: "hi-parcels", title: "Parcels", protocol: "ogc-features", geometryType: "Polygon" }];
    const kit = element.aiMapKit;
    expect(kit.tools.map((tool) => tool.name)).toContain("addLayer");

    await kit.execute({ name: "setViewport", args: { zoom: 6 } });
    expect(element.composition.state.view.zoom).toBe(6);
  });
});
