/**
 * honua-studio#25's headline acceptance criterion, end to end and without a
 * DOM: **"a control `change` binding dispatches through the compiler with no
 * cascade"**, and the issue's second user workflow verbatim — "when the
 * district filter changes, filter the parcels layer".
 *
 * This is the test that would catch a regression to a parallel event path:
 * nothing here calls a Studio-private bus. A control publishes one
 * `FilterClause` through the SDK's exploration primitive, and both the
 * compiler and the map's appearance are downstream *reads* of that one write.
 */
import { describe, expect, it } from "vitest";

import { CompositionController } from "../../src/composition/controller.js";
import { canonicalCompositionJson, createEmptyCompositionState } from "../../src/composition/model.js";
import { StudioInteractionRuntime } from "../../src/interactions/studio-interactions.js";

function controllerWithParcels(): CompositionController {
  const controller = new CompositionController(createEmptyCompositionState());
  controller.apply({ name: "addLayer", layer: { id: "parcels", sourceId: "src-parcels" } });
  controller.apply({ name: "addLayer", layer: { id: "districts", sourceId: "src-districts" } });
  return controller;
}

/** Exploration listeners fire on a microtask so a burst of intents coalesces — let them land. */
async function flush(): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("interactions/StudioInteractionRuntime", () => {
  it("filters a control's OWN source layer with no authored binding — a filter bar filters what it reads from", async () => {
    const controller = controllerWithParcels();
    controller.apply({
      name: "addControl",
      control: { id: "zoning", kind: "filterSelect", sourceId: "src-parcels", config: { field: "zoning_code" } },
    });
    const runtime = new StudioInteractionRuntime({ controller });

    runtime.publishControlChange("zoning", { field: "zoning_code", operator: "=", value: "R-5" });
    await flush();

    expect(runtime.appearance.filters.parcels).toEqual(["==", ["get", "zoning_code"], "R-5"]);
    expect(runtime.appearance.filters.districts).toBeUndefined();
    runtime.dispose();
  });

  it('runs the issue\'s workflow: "when the district filter changes, filter the parcels layer"', async () => {
    const controller = controllerWithParcels();
    controller.apply({
      name: "addControl",
      control: { id: "district", kind: "filterSelect", sourceId: "src-districts", config: { field: "name" } },
    });
    controller.apply({
      name: "bindInteraction",
      interaction: {
        id: "district-drives-parcels",
        on: { ref: "control:district", event: "change" },
        do: { ref: "layer:parcels", verb: "setFilter", args: { field: "district_id", value: "$event.value" } },
      },
    });
    const runtime = new StudioInteractionRuntime({ controller });
    expect(runtime.compiled?.ok).toBe(true);
    expect(runtime.compiled?.bindings.map((binding) => binding.pair)).toEqual(["change -> setFilter"]);

    runtime.publishControlChange("district", { field: "name", operator: "=", value: "HON" });
    await flush();

    // The bound layer got the binding's rewritten field…
    expect(runtime.appearance.filters.parcels).toEqual(["==", ["get", "district_id"], "HON"]);
    // …and the control's own source layer got its own clause. Both are the
    // consequence of ONE published clause.
    expect(runtime.appearance.filters.districts).toEqual(["==", ["get", "name"], "HON"]);
    runtime.dispose();
  });

  it("does not cascade: the verb's own write never re-enters the compiler", async () => {
    const controller = controllerWithParcels();
    controller.apply({
      name: "addControl",
      control: { id: "district", kind: "filterSelect", sourceId: "src-districts", config: { field: "name" } },
    });
    controller.apply({
      name: "bindInteraction",
      interaction: {
        id: "b",
        on: { ref: "control:district", event: "change" },
        do: { ref: "layer:parcels", verb: "setFilter", args: { field: "district_id", value: "$event.value" } },
      },
    });
    const dispatches: string[] = [];
    const runtime = new StudioInteractionRuntime({
      controller,
      onDispatch: (record) => dispatches.push(record.interactionId),
    });

    runtime.publishControlChange("district", { field: "name", operator: "=", value: "HON" });
    await flush();
    await flush();

    // Exactly one action ran. A cascade would show up here as two, or as an
    // unbounded loop that never lets `flush` return.
    expect(dispatches).toEqual(["b"]);
    runtime.dispose();
  });

  it("clears the layer filter when the control clears (the All option)", async () => {
    const controller = controllerWithParcels();
    controller.apply({
      name: "addControl",
      control: { id: "zoning", kind: "filterSelect", sourceId: "src-parcels", config: { field: "zoning_code" } },
    });
    const runtime = new StudioInteractionRuntime({ controller });
    runtime.publishControlChange("zoning", { field: "zoning_code", operator: "=", value: "R-5" });
    await flush();
    expect(runtime.appearance.filters.parcels).toBeDefined();

    runtime.publishControlChange("zoning", undefined);
    await flush();
    expect(runtime.appearance.filters.parcels).toBeUndefined();
    runtime.dispose();
  });

  it("carries an opacity value on the same channel without it ever becoming a map filter", async () => {
    const controller = controllerWithParcels();
    controller.apply({
      name: "addControl",
      control: { id: "fade", kind: "opacity", sourceId: "parcels" },
    });
    const runtime = new StudioInteractionRuntime({ controller });

    runtime.publishOpacity("fade", 0.4);
    await flush();

    expect(runtime.appearance.opacity).toEqual({ parcels: 0.4 });
    expect(runtime.appearance.filters).toEqual({});
    runtime.dispose();
  });

  it("drives a setViewport verb through the reducer, so an action lands in history like any other write", async () => {
    const controller = controllerWithParcels();
    controller.apply({
      name: "addControl",
      control: { id: "year", kind: "filterSlider", config: { field: "year_built", min: 1900, max: 2020 } },
    });
    controller.apply({
      name: "bindInteraction",
      interaction: {
        id: "zoom-on-change",
        on: { ref: "control:year", event: "change" },
        // ADR-0030 spells a viewport argument flat; the SDK compiler reads
        // `bbox`/`center`/`zoom`/`pitch`/`bearing` off `args` directly.
        do: { ref: "map", verb: "setViewport", args: { zoom: 9 } },
      },
    });
    const runtime = new StudioInteractionRuntime({ controller });

    runtime.publishControlChange("year", { field: "year_built", operator: ">=", value: 1950 });
    await flush();

    expect(controller.state.view.zoom).toBe(9);
    expect(controller.canUndo()).toBe(true);
    runtime.dispose();
  });

  it("recompiles when the document changes, so a binding added mid-conversation goes live", async () => {
    const controller = controllerWithParcels();
    controller.apply({
      name: "addControl",
      control: { id: "district", kind: "filterSelect", sourceId: "src-districts", config: { field: "name" } },
    });
    const runtime = new StudioInteractionRuntime({ controller });
    expect(runtime.compiled?.bindings).toEqual([]);

    controller.apply({
      name: "bindInteraction",
      interaction: {
        id: "late",
        on: { ref: "control:district", event: "change" },
        do: { ref: "layer:parcels", verb: "setFilter", args: { field: "district_id", value: "$event.value" } },
      },
    });
    runtime.publishControlChange("district", { field: "name", operator: "=", value: "HON" });
    await flush();

    expect(runtime.appearance.filters.parcels).toEqual(["==", ["get", "district_id"], "HON"]);
    runtime.dispose();
  });

  it("preserves both date bounds across authored cross-layer bindings and updates when only To changes", async () => {
    const controller = controllerWithParcels();
    controller.apply({
      name: "addControl",
      control: { id: "period", kind: "filterDateRange", sourceId: "src-districts", config: { field: "day" } },
    });
    controller.apply({
      name: "bindInteraction",
      interaction: {
        id: "period-drives-parcels",
        on: { ref: "control:period", event: "change" },
        do: { ref: "layer:parcels", verb: "setFilter", args: { clause: "$event.clause" } },
      },
    });
    const dispatches: string[] = [];
    const runtime = new StudioInteractionRuntime({
      controller,
      onDispatch: (record) => dispatches.push(record.interactionId),
    });

    runtime.publishControlChange("period", {
      field: "day",
      operator: "between",
      value: { min: "2024-01-05", max: "2024-01-06", maxExclusive: true },
    });
    await flush();

    const expectedInitial = ["all", [">=", ["get", "day"], "2024-01-05"], ["<", ["get", "day"], "2024-01-06"]];
    expect(runtime.appearance.filters.districts).toEqual(expectedInitial);
    expect(runtime.appearance.filters.parcels).toEqual(expectedInitial);
    expect(runtime.temporaryFilterSummary()).toEqual([
      {
        controlId: "period",
        title: "Date range",
        sourceIds: ["src-districts"],
        layerIds: ["districts"],
        label: "day is at least 2024-01-05 and below 2024-01-06",
      },
    ]);

    // Re-publishing the same half-open range does not cause a redundant dispatch.
    runtime.publishControlChange("period", {
      field: "day",
      operator: "between",
      value: { min: "2024-01-05", max: "2024-01-06", maxExclusive: true },
    });
    await flush();
    expect(dispatches).toEqual(["period-drives-parcels"]);

    // Updating only To updates both the own layer and the bound target layer.
    runtime.publishControlChange("period", {
      field: "day",
      operator: "between",
      value: { min: "2024-01-05", max: "2024-01-11", maxExclusive: true },
    });
    await flush();
    const expectedUpdated = ["all", [">=", ["get", "day"], "2024-01-05"], ["<", ["get", "day"], "2024-01-11"]];
    expect(runtime.appearance.filters.districts).toEqual(expectedUpdated);
    expect(runtime.appearance.filters.parcels).toEqual(expectedUpdated);
    expect(dispatches).toEqual(["period-drives-parcels", "period-drives-parcels"]);

    runtime.clearTemporaryFilter("period");
    await flush();
    expect(runtime.appearance.filters.districts).toBeUndefined();
    expect(runtime.appearance.filters.parcels).toBeUndefined();
    runtime.dispose();
  });
});

describe("source-scoped widget filter projection", () => {
  it("projects own-source controls but excludes opacity, layer-only scope and other sources", async () => {
    const controller = controllerWithParcels();
    for (const [id, sourceId] of [
      ["own", "src-parcels"],
      ["other", "src-districts"],
      ["layer-only", "src-parcels"],
    ])
      controller.apply({
        name: "addControl",
        control: { id, kind: "filterSelect", sourceId, config: { field: "district" } },
      });
    controller.apply({
      name: "addControl",
      control: { id: "fade", kind: "opacity", sourceId: "src-parcels", config: { layerIds: ["parcels"] } },
    });
    const runtime = new StudioInteractionRuntime({ controller });
    runtime.publishControlChange("own", {
      field: "district",
      operator: "=",
      value: "East",
      appliesTo: ["src-parcels"],
    });
    runtime.publishControlChange("other", { field: "district", operator: "=", value: "West" });
    runtime.publishControlChange("layer-only", {
      field: "district",
      operator: "=",
      value: "North",
      appliesTo: ["parcels"],
    });
    runtime.publishOpacity("fade", 0.5);
    await flush();
    expect(runtime.appearance.sourceFilters).toEqual({
      "src-parcels": [{ field: "district", operator: "=", value: "East", appliesTo: ["src-parcels"] }],
      "src-districts": [{ field: "district", operator: "=", value: "West" }],
    });
    runtime.publishControlChange("own", undefined);
    await flush();
    expect(runtime.appearance.sourceFilters?.["src-parcels"]).toBeUndefined();
    runtime.dispose();
  });
});

it("normalizes layer-alias widget clauses to backing sources without admitting unrelated explicit scopes", async () => {
  const controller = controllerWithParcels();
  controller.apply({
    name: "addControl",
    control: { id: "alias", kind: "filterSelect", sourceId: "parcels", config: { field: "district" } },
  });
  const runtime = new StudioInteractionRuntime({ controller });
  runtime.publishControlChange("alias", { field: "district", operator: "=", value: "East", appliesTo: ["parcels"] });
  await flush();
  expect(runtime.appearance.sourceFilters).toEqual({
    "src-parcels": [{ field: "district", operator: "=", value: "East", appliesTo: ["src-parcels"] }],
  });
  expect(runtime.appearance.filters.parcels).toEqual(["==", ["get", "district"], "East"]);
  expect(runtime.appearance.filters.districts).toBeUndefined();
  runtime.publishControlChange("alias", { field: "district", operator: "=", value: "West", appliesTo: ["districts"] });
  await flush();
  expect(runtime.appearance.sourceFilters).toEqual({});
  expect(runtime.appearance.filters).toEqual({});
  runtime.dispose();
});

it("summarizes temporary filters and resets them without changing the authored composition", async () => {
  const authoredFilter = ["==", ["get", "zoning_code"], "R-1"] as const;
  const controller = new CompositionController({
    ...createEmptyCompositionState(),
    mapSpec: {
      version: 8,
      sources: {
        "src-parcels": { type: "geojson", data: { type: "FeatureCollection", features: [] } },
      },
      layers: [{ id: "parcels", type: "fill", source: "src-parcels", filter: authoredFilter }],
    },
  });
  controller.apply({
    name: "addLayer",
    layer: { id: "parcels", sourceId: "src-parcels", type: "fill", visible: true },
  });
  controller.apply({
    name: "addLayer",
    layer: { id: "districts", sourceId: "src-districts", type: "fill", visible: true },
  });
  controller.apply({
    name: "addControl",
    control: { id: "zoning", kind: "filterSelect", sourceId: "src-parcels", config: { field: "zoning_code" } },
  });
  controller.apply({
    name: "addControl",
    control: { id: "district", kind: "filterSelect", sourceId: "src-districts", config: { field: "name" } },
  });
  controller.apply({
    name: "addControl",
    control: { id: "fade", kind: "opacity", sourceId: "src-parcels", config: { layerIds: ["parcels"] } },
  });
  controller.apply({
    name: "bindInteraction",
    interaction: {
      id: "district-drives-parcels",
      on: { ref: "control:district", event: "change" },
      do: { ref: "layer:parcels", verb: "setFilter", args: { field: "district_id", value: "$event.value" } },
    },
  });
  const runtime = new StudioInteractionRuntime({ controller });
  runtime.publishControlChange("zoning", { field: "zoning_code", operator: "=", value: "R-5" });
  runtime.publishControlChange("district", { field: "name", operator: "=", value: "HON" });
  runtime.publishOpacity("fade", 0.4);
  await flush();

  expect(runtime.temporaryFilterSummary()).toEqual([
    {
      controlId: "zoning",
      title: "Filter",
      sourceIds: ["src-parcels"],
      layerIds: ["parcels"],
      label: "zoning_code is R-5",
    },
    {
      controlId: "district",
      title: "Filter",
      sourceIds: ["src-districts"],
      layerIds: ["districts"],
      label: "name is HON",
    },
  ]);
  const saved = canonicalCompositionJson(controller.state);
  const revisions = controller.history.revisions().length;

  runtime.clearTemporaryFilter("district");
  await flush();
  expect(runtime.clauseFor("district")).toBeUndefined();
  expect(runtime.clauseFor("zoning")).toEqual({ field: "zoning_code", operator: "=", value: "R-5" });
  expect(runtime.appearance.filters.districts).toBeUndefined();
  expect(runtime.appearance.filters.parcels).toEqual(["==", ["get", "zoning_code"], "R-5"]);
  expect(runtime.temporaryFilterSummary().map((entry) => entry.controlId)).toEqual(["zoning"]);

  runtime.resetTemporaryFilters();
  await flush();
  expect(runtime.temporaryFilterSummary()).toEqual([]);
  expect(runtime.appearance.filters).toEqual({});
  expect(runtime.clauseFor("zoning")).toBeUndefined();
  expect(runtime.appearance.opacity).toEqual({ parcels: 0.4 });
  expect(canonicalCompositionJson(controller.state)).toBe(saved);
  expect(controller.history.revisions()).toHaveLength(revisions);
  expect(controller.state.layers.map((layer) => [layer.id, layer.visible])).toEqual([
    ["parcels", true],
    ["districts", true],
  ]);
  const authoredLayer = (controller.state.mapSpec?.layers as Record<string, unknown>[] | undefined)?.find(
    (layer) => layer.id === "parcels",
  );
  expect(authoredLayer?.filter).toEqual(authoredFilter);
  runtime.dispose();
});

it.each([
  ["parcels", "src-parcels", true],
  ["parcels", "parcels", true],
  ["parcels", "sibling", false],
  ["src-parcels", "src-parcels", true],
  ["src-parcels", "parcels", false],
  ["src-parcels", "src-districts", false],
])(
  "control %s scoped to %s projects backing-source data only when source-wide=%s",
  async (controlSource, scope, admitted) => {
    const controller = controllerWithParcels();
    controller.apply({ name: "addLayer", layer: { id: "sibling", sourceId: "src-parcels" } });
    controller.apply({
      name: "addControl",
      control: { id: "filter", kind: "filterSelect", sourceId: controlSource as string, config: { field: "district" } },
    });
    const runtime = new StudioInteractionRuntime({ controller });
    runtime.publishControlChange("filter", {
      field: "district",
      operator: "=",
      value: "East",
      appliesTo: [scope as string],
    });
    await flush();
    expect(Boolean(runtime.appearance.sourceFilters?.["src-parcels"]?.length)).toBe(admitted);
    if (admitted)
      expect(runtime.appearance.sourceFilters?.["src-parcels"]).toEqual([
        { field: "district", operator: "=", value: "East", appliesTo: ["src-parcels"] },
      ]);
    if (controlSource === "src-parcels" && scope === "parcels") {
      expect(runtime.appearance.filters.parcels).toEqual(["==", ["get", "district"], "East"]);
      expect(runtime.appearance.filters.sibling).toBeUndefined();
    }
    runtime.dispose();
  },
);
