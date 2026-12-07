// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import { CompositionEditor, type CompositionEditorOptions } from "../../src/app/composition-editor.js";
import { StalenessEpoch } from "../../src/app/staleness-epoch.js";
import { StudioClient } from "../../src/client/studio-client.js";
import { CompositionController } from "../../src/composition/controller.js";
import { createEmptyCompositionState } from "../../src/composition/model.js";
import { DesignInspectorPanel } from "../../src/design/design-inspector-panel.js";
import { registerAllStudioElements } from "../../src/elements/registry.js";
import type { HonuaStudioCanvasElement } from "../../src/elements/studio-canvas-element.js";
import { StudioLifecycleClient } from "../../src/lifecycle/lifecycle-client.js";
import { StudioLifecycleConflictError } from "../../src/lifecycle/lifecycle-errors.js";
import { MapStyleEditor } from "../../src/styles/map-style-editor.js";

registerAllStudioElements();

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("createDraftWithApproval 409 key conflict (#371)", () => {
  it("marks HTTP 409 key conflicts with createDraftRejected: true", async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          type: "https://honua.io/problems/studio",
          title: "Conflict",
          status: 409,
          detail: "Studio package key conflicts with an existing item.",
        }),
        { status: 409, headers: { "content-type": "application/json" } },
      );
    const client = new StudioLifecycleClient({ baseUrl: "/api", fetchImpl });
    const caught = await client
      .createDraftWithApproval(
        { packageKey: "existing-map", envelope: { family: "map", schemaVersion: "1.0", body: {} } },
        "cmd-1",
      )
      .catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(StudioLifecycleConflictError);
    expect(caught).toMatchObject({ status: 409, createDraftRejected: true });
  });
});

describe("layer extent framing on addPublishedLayer (#371)", () => {
  it("parses honua_list_layers extent into CatalogDataset.bbox", async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            structuredContent: {
              offset: 0,
              layerCount: 2,
              hasMore: false,
              layers: [
                {
                  serviceId: "svc-1",
                  serviceName: "maui",
                  serviceLayerIndex: 0,
                  name: "Parcels",
                  geometryType: "Polygon",
                  extent: { minX: -156.7, minY: 20.5, maxX: -155.9, maxY: 21.1 },
                },
                {
                  serviceId: "svc-1",
                  serviceName: "maui",
                  serviceLayerIndex: 1,
                  name: "World",
                  geometryType: "Polygon",
                  extent: { minX: -180, minY: -90, maxX: 180, maxY: 90 },
                },
              ],
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    const client = new StudioClient("/api", { fetchRequest: fetchImpl, getAccessToken: async () => undefined });
    const datasets = await client.listCatalog();

    expect(datasets[0]?.bbox).toEqual([-156.7, 20.5, -155.9, 21.1]);
    expect(datasets[1]?.bbox).toBeUndefined();
  });

  it("frames the added layer extent when the catalog source carries a bbox", async () => {
    const composition = new CompositionController(createEmptyCompositionState());
    const catalog = [
      {
        id: "svc-1/0",
        title: "Parcels",
        protocol: "geoservices-feature-service",
        geometryType: "Polygon",
        bbox: [-156.7, 20.5, -155.9, 21.1] as const,
        locator: { url: "/rest/services/maui/FeatureServer", layerId: 0, serviceId: "svc-1" },
      },
    ];
    const handleToolCall = vi.fn(async (call: { toolName: string; arguments: Record<string, unknown> }) => {
      if (call.toolName === "addLayer")
        composition.apply({ name: "addLayer", layer: call.arguments.layer as { id: string; sourceId: string } });
      if (call.toolName === "setView")
        composition.apply({ name: "setView", view: call.arguments.view as { bbox: [number, number, number, number] } });
      return { ok: true };
    });
    const editor = new CompositionEditor({
      authority: {
        epoch: new StalenessEpoch(),
        lease: new StalenessEpoch(),
        auth: {},
        studioClient: { listCatalog: async () => catalog },
      },
      drafts: { activeMap: new StalenessEpoch(), binding: undefined },
      catalog: { apply: vi.fn(), catalog },
      composition,
      orchestrator: () => ({ handleToolCall }),
      hasUnsavedStyleChanges: () => false,
    } as unknown as CompositionEditorOptions);

    const outcome = await editor.addPublishedLayer({ serviceName: "maui", layerId: 0 });
    expect(outcome).toEqual({ ok: true });
    expect(composition.state.layers.map((layer) => layer.id)).toEqual(["svc-1/0"]);
    expect(composition.state.view.bbox).toEqual([-156.7, 20.5, -155.9, 21.1]);
  });
});

describe("remove layer controls in canvas Details and Design Inspector (#371)", () => {
  it("dispatches removeLayer from canvas Details Remove button and Delete key", async () => {
    const composition = new CompositionController(createEmptyCompositionState());
    composition.apply({ name: "addLayer", layer: { id: "parcels", sourceId: "parcels", title: "Parcels" } });
    const dispatch = vi.fn(async () => ({ ok: true as const }));
    const canvas = document.createElement("honua-studio-canvas") as HonuaStudioCanvasElement;
    canvas.composition = composition;
    canvas.commandDispatch = dispatch;
    document.body.appendChild(canvas);

    const removeButton = canvas.shadowRoot?.querySelector<HTMLButtonElement>(
      '[data-testid="studio-canvas-remove-layer"]',
    );
    expect(removeButton?.getAttribute("aria-label")).toBe("Remove layer Parcels");
    removeButton?.click();
    await Promise.resolve();
    expect(dispatch).toHaveBeenCalledWith([{ name: "removeLayer", target: { kind: "layer", id: "parcels" } }]);

    const row = canvas.shadowRoot?.querySelector<HTMLButtonElement>(
      '[data-target-kind="layer"][data-target-id="parcels"]',
    );
    row?.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    await Promise.resolve();
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it("removes a layer from DesignInspectorPanel and announces confirmation", async () => {
    const composition = new CompositionController(createEmptyCompositionState());
    composition.apply({ name: "addLayer", layer: { id: "roads", sourceId: "roads", title: "Roads" } });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const removeLayer = vi.fn(async (layerId: string) => {
      composition.apply({ name: "removeLayer", target: { kind: "layer", id: layerId } });
      return { ok: true as const };
    });
    const panel = new DesignInspectorPanel({
      container,
      controller: composition,
      describeSource: async () => [],
      select: () => undefined,
      removeLayer,
      close: () => undefined,
    });
    try {
      const button = container.querySelector<HTMLButtonElement>('button[data-action="remove-layer"]');
      expect(button?.getAttribute("aria-label")).toBe("Remove layer Roads");
      button?.click();
      await vi.waitFor(() => expect(removeLayer).toHaveBeenCalledWith("roads"));
      expect(composition.state.layers).toHaveLength(0);
      expect(container.querySelector('[role="status"]')?.textContent).toContain("Removed layer roads.");
    } finally {
      panel.dispose();
    }
  });
});

describe("MapStyleEditor save confirmation (#371)", () => {
  it("preserves the saved confirmation status when the iframe echoes back the saved style", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const baseline = {
      version: 8,
      sources: { parcels: { type: "geojson", data: { type: "FeatureCollection", features: [] } } },
      layers: [{ id: "parcels", type: "fill", source: "parcels", paint: { "fill-color": "#336699" } }],
    };
    const updated = {
      ...baseline,
      layers: [{ id: "parcels", type: "fill", source: "parcels", paint: { "fill-color": "#aa2200" } }],
    };
    const onSaved = vi.fn();
    const editor = new MapStyleEditor({
      container,
      document: baseline,
      assetsUrl: `${location.origin}/maputnik/index.html`,
      scope: { kind: "map-local", detachesSharedStyles: false },
      layers: [{ id: "parcels", sourceId: "parcels", title: "Parcels" }],
      onPreview: () => undefined,
      onDirty: () => undefined,
      onSave: async (style) => style,
      onSaved,
      onDiscard: async () => baseline,
    });
    try {
      const iframe = container.querySelector("iframe")!;
      const channel = new URLSearchParams(new URL(iframe.src).hash.slice(1)).get("channel")!;
      const postFromFrame = (data: Record<string, unknown>) =>
        window.dispatchEvent(
          new MessageEvent("message", { origin: "null", source: iframe.contentWindow, data: { channel, ...data } }),
        );
      vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation((message: unknown) => {
        const payload = message as { type?: string; requestId?: string };
        if (payload?.type === "honua:style-flush" && payload.requestId) {
          postFromFrame({ type: "honua:style-flushed", requestId: payload.requestId, settled: true, style: updated });
        }
      });
      postFromFrame({ type: "honua:style-change", style: updated });
      await editor.save();
      expect(onSaved).toHaveBeenCalledOnce();
      const status = container.querySelector('[role="status"]');
      expect(status?.getAttribute("aria-live")).toBe("polite");
      expect(status?.textContent).toBe("Map style saved to the authorized draft.");

      postFromFrame({ type: "honua:style-change", style: updated });
      expect(status?.textContent).toBe("Map style saved to the authorized draft.");
    } finally {
      editor.dispose();
    }
  });
});
