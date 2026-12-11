// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CatalogDataset } from "../../src/client/studio-client.js";
import { registerAllStudioElements } from "../../src/elements/registry.js";
import type { HonuaStudioLifecyclePanelElement } from "../../src/elements/studio-lifecycle-panel-element.js";
import type {
  StudioContentItemListResponse,
  StudioContentItemSummary,
  StudioContentVersion,
  StudioPublicationRequest,
} from "../../src/lifecycle/lifecycle-types.js";

registerAllStudioElements();

const PARKS_SOURCE: CatalogDataset = {
  id: "parks",
  title: "Parks",
  protocol: "geoservices-feature-service",
  geometryType: "esriGeometryPoint",
  locator: { serviceId: "parks", layerId: 0, url: "https://maps.example/rest/services/parks/FeatureServer" },
};

const PUBLICATION = {
  publicationId: "pub-1",
  routeSlug: "parks-map",
  routePath: "/parks-map",
  lifecycle: "active",
  activeRevision: 1,
  updatedAt: "2026-12-09T05:00:00Z",
} as const;

const FEATURES_JSON = '{"type":"FeatureCollection","features":[]}';

function jsonResponse(body = FEATURES_JSON, status = 200): Response {
  return new Response(body, { status, headers: { "content-type": "application/json" } });
}

function savedVersion(): StudioContentVersion {
  return {
    itemId: "item-1",
    packageKey: "parks-map",
    versionId: "version-1",
    versionNumber: 1,
    contentHash: "abc123def456",
    envelope: {
      family: "map",
      schemaVersion: "1.0",
      body: { layers: [{ id: "layer-1", sourceId: "parks", title: "Parks", visible: true }], view: {}, widgets: [] },
    },
    validation: { status: "valid", diagnostics: [] },
    createdAt: "2026-12-09T05:00:00Z",
  };
}

class PublishingClient {
  public publishedItem: StudioContentItemSummary | undefined;
  public requestPublishCalls: unknown[] = [];
  public publicationUrl: string | undefined;
  public versionBody: unknown = savedVersion().envelope.body;
  public contentItemsReady: Promise<void> = Promise.resolve();

  async listVersions(itemId: string) {
    const version = savedVersion();
    return { itemId, versions: [{ ...version, envelope: { ...version.envelope, body: this.versionBody } }] };
  }

  async listContentItems(): Promise<StudioContentItemListResponse> {
    await this.contentItemsReady;
    const item: StudioContentItemSummary = this.publishedItem ?? {
      itemId: "item-1",
      packageKey: "parks-map",
      family: "map",
      state: "current",
      createdAt: "2026-12-09T05:00:00Z",
      updatedAt: "2026-12-09T05:00:00Z",
    };
    return { items: [item], total: 1, nextCursor: null };
  }

  async requestPublish(itemId: string, versionId: string, input: unknown): Promise<StudioPublicationRequest> {
    this.requestPublishCalls.push({ itemId, versionId, input });
    this.publishedItem = publishedSummary();
    return {
      requestId: "req-1",
      itemId,
      versionId,
      status: "accepted",
      createdAt: "2026-12-09T05:01:00Z",
      ...(this.publicationUrl ? { publicationUrl: this.publicationUrl } : {}),
    };
  }
}

function publishedSummary(): StudioContentItemSummary {
  return {
    itemId: "item-1",
    packageKey: "parks-map",
    family: "map",
    state: "published",
    publishedVersionId: "version-1",
    createdAt: "2026-12-09T05:00:00Z",
    updatedAt: "2026-12-09T05:01:00Z",
    publication: PUBLICATION,
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

interface OpenOptions {
  readonly viewerBase?: string | null;
  readonly catalog?: readonly CatalogDataset[] | null;
}

async function openPublish(
  client: PublishingClient,
  options: OpenOptions = {},
): Promise<HonuaStudioLifecyclePanelElement> {
  const el = document.createElement("honua-studio-lifecycle-panel") as HonuaStudioLifecyclePanelElement;
  const viewerBase = options.viewerBase === undefined ? "/console/maps/published" : options.viewerBase;
  if (viewerBase) el.setAttribute("published-map-base", viewerBase);
  const catalog = options.catalog === undefined ? [PARKS_SOURCE] : options.catalog;
  if (catalog) el.sourceCatalog = catalog;
  // The fake satisfies the structural surface the element reads.
  el.client = client as any;
  el.itemId = "item-1";
  document.body.appendChild(el);
  await settle();
  el.shadowRoot!.querySelector<HTMLButtonElement>('[data-testid="lifecycle-version-publish"]')!.click();
  await settle();
  return el;
}

const find = <T extends Element>(el: HonuaStudioLifecyclePanelElement, testId: string) =>
  el.shadowRoot!.querySelector<T>(`[data-testid="${testId}"]`);

function chooseVisibility(el: HonuaStudioLifecyclePanelElement, visibility: string): void {
  const select = find<HTMLSelectElement>(el, "lifecycle-publication-visibility")!;
  select.value = visibility;
  select.dispatchEvent(new Event("change"));
}

function choosePublic(el: HonuaStudioLifecyclePanelElement): void {
  chooseVisibility(el, "public");
  const key = find<HTMLInputElement>(el, "lifecycle-confirm-input")!;
  key.value = "parks-map";
  key.dispatchEvent(new Event("input"));
}

describe("publishing a Map to an audience that cannot read its Layers", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("lists the Layers a signed-out reader is refused and publishes only after the person continues anyway", async () => {
    const anonymousReads: RequestInit[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        anonymousReads.push(init);
        return new Response("{}", { status: 401 });
      }),
    );
    const client = new PublishingClient();
    const el = await openPublish(client);

    choosePublic(el);
    await settle();

    expect(find(el, "lifecycle-audience-unreadable")?.textContent).toContain("Parks");
    expect(anonymousReads.every((init) => init.credentials === "omit")).toBe(true);
    const submit = find<HTMLButtonElement>(el, "lifecycle-confirm-submit")!;
    expect(submit.disabled).toBe(true);

    const proceed = find<HTMLInputElement>(el, "lifecycle-audience-continue")!;
    proceed.checked = true;
    proceed.dispatchEvent(new Event("change"));
    expect(find<HTMLButtonElement>(el, "lifecycle-confirm-submit")!.disabled).toBe(false);
    find<HTMLButtonElement>(el, "lifecycle-confirm-submit")!.click();
    await settle();
    expect(client.requestPublishCalls).toHaveLength(1);
  });

  it("raises no warning when the signed-out reader can read every Layer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse()),
    );
    const el = await openPublish(new PublishingClient());

    choosePublic(el);
    await settle();

    expect(find(el, "lifecycle-audience-unreadable")).toBeNull();
    expect(find<HTMLButtonElement>(el, "lifecycle-confirm-submit")!.disabled).toBe(false);
  });

  it("shows the published Map's link with a copy action after publication", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse()),
    );
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const el = await openPublish(new PublishingClient());
    choosePublic(el);
    await settle();

    find<HTMLButtonElement>(el, "lifecycle-confirm-submit")!.click();
    await settle();

    const link = find<HTMLAnchorElement>(el, "lifecycle-published-link")!;
    expect(link.getAttribute("href")).toBe("/console/maps/published/parks-map");
    find<HTMLButtonElement>(el, "lifecycle-published-copy")!.click();
    await settle();
    expect(writeText).toHaveBeenCalledWith(new URL("/console/maps/published/parks-map", location.href).href);
  });

  it("says a version is already published, with its route, instead of asking for one", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse()),
    );
    const client = new PublishingClient();
    client.publishedItem = publishedSummary();
    const el = await openPublish(client);

    expect(find(el, "lifecycle-publication-intent-required")).toBeNull();
    expect(find(el, "lifecycle-publication-current")?.textContent).toContain("/parks-map");
  });

  const submitDisabled = (el: HonuaStudioLifecyclePanelElement) =>
    find<HTMLButtonElement>(el, "lifecycle-confirm-submit")!.disabled;

  it("keeps Publish disabled while the Layer check runs", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => undefined)),
    );
    const el = await openPublish(new PublishingClient());

    choosePublic(el);
    await settle();

    expect(find(el, "lifecycle-audience-checking")).not.toBeNull();
    expect(submitDisabled(el)).toBe(true);
  });

  it("ignores a Layer check that finishes after the audience changed", async () => {
    let refuse: (response: Response) => void = () => undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            refuse = resolve;
          }),
      ),
    );
    const el = await openPublish(new PublishingClient());
    choosePublic(el);
    await settle();

    chooseVisibility(el, "organization");
    refuse(new Response("{}", { status: 401 }));
    await settle();

    expect(find(el, "lifecycle-audience-unreadable")).toBeNull();
    expect(submitDisabled(el)).toBe(false);
  });

  it.each([
    ["a redirect to a sign-in page", () => new Response(null, { status: 302, headers: { location: "/signin" } })],
    [
      "an HTML page",
      () => new Response("<html>Sign in</html>", { status: 200, headers: { "content-type": "text/html" } }),
    ],
  ])("counts %s as a Layer it could not check, and requires Publish anyway", async (_label, respond) => {
    const reads: RequestInit[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        reads.push(init);
        return respond();
      }),
    );
    const el = await openPublish(new PublishingClient());
    choosePublic(el);
    await settle();

    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((init) => init.redirect === "manual")).toBe(true);
    expect(find(el, "lifecycle-audience-unchecked")?.textContent).toContain("Parks");
    expect(submitDisabled(el)).toBe(true);
    const proceed = find<HTMLInputElement>(el, "lifecycle-audience-continue")!;
    proceed.checked = true;
    proceed.dispatchEvent(new Event("change"));
    expect(submitDisabled(el)).toBe(false);
  });

  it("lists every Layer as unchecked, and requires Publish anyway, when the Layer catalog cannot be read", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("unavailable", { status: 503 })),
    );
    const el = await openPublish(new PublishingClient(), { catalog: null });
    choosePublic(el);
    await settle();

    expect(find(el, "lifecycle-audience-unchecked")?.textContent).toContain("Parks");
    expect(submitDisabled(el)).toBe(true);
  });

  it("requires Publish anyway when the saved Map body cannot be read", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse()),
    );
    const client = new PublishingClient();
    client.versionBody = undefined;
    const el = await openPublish(client);
    choosePublic(el);
    await settle();

    expect(find(el, "lifecycle-audience-unchecked")).not.toBeNull();
    expect(submitDisabled(el)).toBe(true);
  });

  it("keeps a route the person typed when the existing publication arrives later", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse()),
    );
    const client = new PublishingClient();
    client.publishedItem = publishedSummary();
    let release: () => void = () => undefined;
    client.contentItemsReady = new Promise<void>((resolve) => {
      release = resolve;
    });
    const el = await openPublish(client);
    const route = find<HTMLInputElement>(el, "lifecycle-publication-route")!;
    route.value = "/my-route";
    route.dispatchEvent(new Event("input"));

    release();
    await settle();

    expect(find<HTMLInputElement>(el, "lifecycle-publication-route")!.value).toBe("/my-route");
    expect(find(el, "lifecycle-publication-current")?.textContent).toContain("/parks-map");
  });

  it.each(["javascript:alert(1)", "//elsewhere.example/parks-map"])(
    "does not link to the unsafe publication URL %j",
    async (publicationUrl) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => jsonResponse()),
      );
      const client = new PublishingClient();
      client.publicationUrl = publicationUrl;
      const el = await openPublish(client, { viewerBase: null });
      choosePublic(el);
      await settle();
      find<HTMLButtonElement>(el, "lifecycle-confirm-submit")!.click();
      await settle();

      expect(find(el, "lifecycle-published-link")).toBeNull();
      expect(find(el, "lifecycle-published-route")?.textContent).toBe("/parks-map");
    },
  );

  it("forgets the published link when another item opens", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse()),
    );
    const el = await openPublish(new PublishingClient());
    choosePublic(el);
    await settle();
    find<HTMLButtonElement>(el, "lifecycle-confirm-submit")!.click();
    await settle();
    expect(find(el, "lifecycle-published-link")).not.toBeNull();

    el.itemId = "item-2";
    await settle();

    expect(find(el, "lifecycle-published")).toBeNull();
  });
});
