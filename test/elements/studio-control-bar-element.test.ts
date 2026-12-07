// @vitest-environment happy-dom
/**
 * An unsupported control reports its reason in the DOM. Intrinsic behavior
 * that mutates the composition goes through the reducer.
 *
 * The map is a plain object literal satisfying {@link ControlBarMapBridge} —
 * the same injection discipline `mapFactory` and `dataLoader` established, so
 * every intrinsic affordance is exercised without a renderer.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { CompositionController } from "../../src/composition/controller.js";
import { COMPOSITION_CONTROL_KINDS, createEmptyCompositionState } from "../../src/composition/model.js";
import { registerAllStudioElements } from "../../src/elements/registry.js";
import type {
  ControlBarMapBridge,
  HonuaStudioControlBarElement,
} from "../../src/elements/studio-control-bar-element.js";
import type { HonuaStudioControlChangeDetail } from "../../src/elements/types.js";
import { StudioInteractionRuntime } from "../../src/interactions/studio-interactions.js";
import { filterWidgetRows } from "../../src/widgets/filter-rows.js";
import type { WidgetDataLoader } from "../../src/widgets/widget-data.js";

registerAllStudioElements();

const nudge = vi.fn();
const setBasemap = vi.fn();

function mapBridge(overrides: Partial<ControlBarMapBridge> = {}): ControlBarMapBridge {
  return {
    available: true,
    camera: () => ({ zoom: 10, center: [-157.8, 21.3], bearing: 0 }),
    nudge,
    container: () => document.body,
    attributions: () => ["Natural Earth (public domain) · vendored offline"],
    setBasemap,
    ...overrides,
  };
}

function controllerWithParcels(): CompositionController {
  const controller = new CompositionController(createEmptyCompositionState());
  controller.apply({ name: "addLayer", layer: { id: "parcels", sourceId: "src-parcels" } });
  return controller;
}

function mount(
  controller: CompositionController,
  options: { runtime?: StudioInteractionRuntime; map?: ControlBarMapBridge; loader?: WidgetDataLoader } = {},
): HonuaStudioControlBarElement {
  const element = document.createElement("honua-studio-control-bar") as HonuaStudioControlBarElement;
  document.body.appendChild(element);
  if (options.loader) element.dataLoader = options.loader;
  element.map = options.map ?? mapBridge();
  if (options.runtime) element.interactions = options.runtime;
  element.composition = controller;
  return element;
}

function card(element: HonuaStudioControlBarElement, controlId: string): HTMLElement | null {
  return element.shadowRoot?.querySelector<HTMLElement>(`[data-control-id="${controlId}"]`) ?? null;
}

function query<T extends Element>(element: HonuaStudioControlBarElement, selector: string): T | null {
  return element.shadowRoot?.querySelector<T>(selector) ?? null;
}

async function flush(): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  document.body.innerHTML = "";
  nudge.mockReset();
  setBasemap.mockReset();
});

describe("<honua-studio-control-bar>", () => {
  it("takes no space at all when the composition declares no controls", () => {
    const element = mount(controllerWithParcels());
    expect(element.dataset.empty).toBe("true");
  });

  it("REQ-001: renders or explicitly reports every kind in the closed vocabulary — nothing is dropped", async () => {
    const controller = controllerWithParcels();
    for (const kind of COMPOSITION_CONTROL_KINDS) {
      controller.apply({ name: "addControl", control: { id: kind, kind } });
    }
    const runtime = new StudioInteractionRuntime({ controller });
    const element = mount(controller, { runtime });
    await flush();

    expect(element.shadowRoot?.querySelectorAll("[data-testid='studio-control']")).toHaveLength(
      COMPOSITION_CONTROL_KINDS.length,
    );
    for (const kind of COMPOSITION_CONTROL_KINDS) {
      const article = card(element, kind);
      expect(article, kind).not.toBeNull();
      // Either it drew a body, or it says why it did not. Never neither.
      const hasBody = article?.querySelector(".control-body") !== null;
      const hasReason = article?.querySelector("[data-testid='studio-control-unsupported']") !== null;
      expect(hasBody || hasReason, `${kind} rendered nothing and said nothing`).toBe(true);
    }
    runtime.dispose();
  });

  it("marks search unsupported and names the upstream gap on the card", () => {
    const controller = controllerWithParcels();
    controller.apply({ name: "addControl", control: { id: "find", kind: "search" } });
    const element = mount(controller);
    expect(card(element, "find")?.dataset.state).toBe("unsupported");
    expect(card(element, "find")?.textContent).toContain("no search provider");
  });

  describe("REQ-003 — intrinsic behavior, with no authored binding", () => {
    it("zooms and resets bearing straight on the camera", () => {
      const controller = controllerWithParcels();
      controller.apply({ name: "addControl", control: { id: "nav", kind: "navigation" } });
      const element = mount(controller);
      const stateBefore = controller.state;
      query<HTMLButtonElement>(element, "[data-testid='studio-control-zoom-in']")?.click();
      query<HTMLButtonElement>(element, "[data-testid='studio-control-zoom-out']")?.click();
      query<HTMLButtonElement>(element, "[data-testid='studio-control-reset-north']")?.click();
      expect(nudge.mock.calls.map(([patch]) => patch)).toEqual([{ zoomBy: 1 }, { zoomBy: -1 }, { bearing: 0 }]);
      // A camera nudge is not a document edit — composition state is untouched
      // (identity, not just equality: no command ran at all).
      expect(controller.state).toBe(stateBefore);
    });

    it("draws a scale bar from the live camera, and reports when the camera cannot be read", () => {
      const controller = controllerWithParcels();
      controller.apply({ name: "addControl", control: { id: "scale", kind: "scale" } });
      const element = mount(controller);
      expect(query(element, "[data-testid='studio-control-scale-label']")?.textContent).toMatch(/(m|km)$/);

      element.map = mapBridge({ camera: () => undefined });
      expect(card(element, "scale")?.textContent).toContain("needs a live map");
    });

    it("travels to a bookmark through the reducer — the same write path an agent's setView takes", () => {
      const controller = controllerWithParcels();
      controller.apply({
        name: "addControl",
        control: {
          id: "places",
          kind: "bookmarks",
          config: { bookmarks: [{ label: "Oʻahu", bbox: [-158.3, 21.2, -157.6, 21.8] }] },
        },
      });
      const element = mount(controller);
      query<HTMLButtonElement>(element, "[data-testid='studio-control-bookmark']")?.click();
      expect(controller.state.view.bbox).toEqual([-158.3, 21.2, -157.6, 21.8]);
      expect(controller.canUndo()).toBe(true);
    });

    it("surfaces a refused intrinsic mutation on the card instead of swallowing it", () => {
      const controller = controllerWithParcels();
      controller.apply({
        name: "addControl",
        control: {
          id: "places",
          kind: "bookmarks",
          config: { bookmarks: [{ label: "Bad", center: [0, 0], zoom: 99 }] },
        },
      });
      const element = mount(controller);
      query<HTMLButtonElement>(element, "[data-testid='studio-control-bookmark']")?.click();
      expect(query(element, "[data-testid='studio-control-error']")?.textContent).toContain("out of bounds");
    });

    it("switches the basemap and announces it in the SDK kit's own change vocabulary", () => {
      const controller = controllerWithParcels();
      controller.apply({ name: "addControl", control: { id: "base", kind: "basemapSwitcher" } });
      const element = mount(controller);
      const details: HonuaStudioControlChangeDetail[] = [];
      element.addEventListener("honua-studio-control-change", (event) => {
        details.push((event as CustomEvent<HonuaStudioControlChangeDetail>).detail);
      });
      const options = element.shadowRoot?.querySelectorAll<HTMLButtonElement>(
        "[data-testid='studio-control-basemap-option']",
      );
      expect(options).toHaveLength(2);
      options?.[1]?.click();
      expect(setBasemap).toHaveBeenCalledWith(expect.objectContaining({ id: "honua-offline-dark", theme: "dark" }));
      expect(details[0]?.value).toEqual({
        value: "honua-offline-dark",
        kind: "vector",
        previousValue: "honua-offline-light",
      });
    });

    it("lists the composed attributions", () => {
      const controller = controllerWithParcels();
      controller.apply({ name: "addControl", control: { id: "credits", kind: "attribution" } });
      const element = mount(controller);
      expect(query(element, "[data-testid='studio-control-attribution']")?.textContent).toContain("Natural Earth");
    });

    it("measures from forwarded map clicks and persists nothing to the composition", () => {
      const controller = controllerWithParcels();
      controller.apply({ name: "addControl", control: { id: "ruler", kind: "measure" } });
      const element = mount(controller);
      const stateBefore = controller.state;
      expect(element.isMeasuring()).toBe(false);

      query<HTMLButtonElement>(element, "[data-testid='studio-control-measure-toggle']")?.click();
      expect(element.isMeasuring()).toBe(true);
      element.appendMeasurePoint({ lng: 0, lat: 0 });
      element.appendMeasurePoint({ lng: 0, lat: 1 });
      expect(query(element, "[data-testid='studio-control-measure-value']")?.textContent).toContain("km");

      query<HTMLButtonElement>(element, "[data-testid='studio-control-measure-clear']")?.click();
      expect(query(element, "[data-testid='studio-control-measure-value']")?.textContent).toBe("—");
      // ADR-0031 admits measure precisely because it is transient: it computes
      // on the client and persists nothing.
      expect(controller.state.annotations).toEqual([]);
      expect(controller.state).toBe(stateBefore);
    });
  });

  describe("REQ-002 — change publishes through the interaction runtime", () => {
    it("publishes a filterSelect pick, and the bound layer's filter follows", async () => {
      const controller = controllerWithParcels();
      controller.apply({
        name: "addControl",
        control: {
          id: "zoning",
          kind: "filterSelect",
          sourceId: "src-parcels",
          config: { field: "zoning_code", options: ["R-5", "B-2"] },
        },
      });
      const runtime = new StudioInteractionRuntime({ controller });
      const element = mount(controller, { runtime });
      const details: HonuaStudioControlChangeDetail[] = [];
      element.addEventListener("honua-studio-control-change", (event) => {
        details.push((event as CustomEvent<HonuaStudioControlChangeDetail>).detail);
      });

      const select = query<HTMLSelectElement>(element, "[data-testid='studio-control-filter-select']");
      expect(select?.options).toHaveLength(3); // "All" + two values
      if (select) {
        select.value = "R-5";
        select.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      }
      await flush();

      expect(runtime.clauseFor("zoning")).toEqual({ field: "zoning_code", operator: "=", value: "R-5" });
      expect(runtime.appearance.filters.parcels).toEqual(["==", ["get", "zoning_code"], "R-5"]);
      // The DOM event is a notification carrying the gesture's source tag.
      expect(details[0]).toEqual({ controlId: "zoning", kind: "filterSelect", source: "adapter", value: "R-5" });
      runtime.dispose();
    });

    it("clears the filter when the All option is picked", async () => {
      const controller = controllerWithParcels();
      controller.apply({
        name: "addControl",
        control: {
          id: "zoning",
          kind: "filterSelect",
          sourceId: "src-parcels",
          config: { field: "zoning_code", options: ["R-5"] },
        },
      });
      const runtime = new StudioInteractionRuntime({ controller });
      const element = mount(controller, { runtime });
      const select = query<HTMLSelectElement>(element, "[data-testid='studio-control-filter-select']");
      if (select) {
        select.value = "R-5";
        select.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
        select.value = "";
        select.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      }
      await flush();
      expect(runtime.clauseFor("zoning")).toBeUndefined();
      expect(runtime.appearance.filters.parcels).toBeUndefined();
      runtime.dispose();
    });

    it("summarizes active temporary filters and clears one or all through the runtime", async () => {
      const controller = controllerWithParcels();
      controller.apply({ name: "addLayer", layer: { id: "districts", sourceId: "src-districts", title: "Districts" } });
      controller.apply({
        name: "addControl",
        control: {
          id: "zoning",
          kind: "filterSelect",
          title: "Zoning",
          sourceId: "src-parcels",
          config: { field: "zoning_code", options: ["R-5", "B-2"] },
        },
      });
      controller.apply({
        name: "addControl",
        control: {
          id: "district",
          kind: "filterSelect",
          title: "District",
          sourceId: "src-districts",
          config: { field: "name", options: ["HON"] },
        },
      });
      const saved = JSON.stringify(controller.state);
      const runtime = new StudioInteractionRuntime({ controller });
      const element = mount(controller, { runtime });
      expect(query(element, "[data-testid='studio-exploration-filters']")).toBeNull();
      const pick = (controlId: string, value: string) => {
        const select = query<HTMLSelectElement>(element, `#filter-${controlId}`);
        if (!select) throw new Error(`missing ${controlId}`);
        select.value = value;
        select.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      };
      pick("zoning", "R-5");
      pick("district", "HON");
      await flush();
      const rows = () =>
        [...(element.shadowRoot?.querySelectorAll("[data-testid='studio-exploration-filter']") ?? [])].map((row) =>
          row.textContent?.replace(/\s+/g, " ").trim(),
        );
      expect(rows()).toEqual(["Zoning: zoning_code is R-5 · parcels Clear", "District: name is HON · Districts Clear"]);
      expect(query(element, "[data-testid='studio-exploration-filters']")?.textContent).toContain(
        "2 temporary filters. They are not saved with the map.",
      );

      query<HTMLButtonElement>(element, "[aria-label='Clear District filter']")?.click();
      await flush();
      expect(runtime.clauseFor("district")).toBeUndefined();
      expect(runtime.clauseFor("zoning")).toEqual({ field: "zoning_code", operator: "=", value: "R-5" });
      expect(runtime.appearance.filters.parcels).toEqual(["==", ["get", "zoning_code"], "R-5"]);
      expect(runtime.appearance.filters.districts).toBeUndefined();
      expect(query<HTMLSelectElement>(element, "#filter-district")?.value).toBe("");
      expect(rows()).toEqual(["Zoning: zoning_code is R-5 · parcels Clear"]);
      expect(element.shadowRoot?.activeElement?.getAttribute("aria-label")).toBe("Clear Zoning filter");

      query<HTMLButtonElement>(element, "[data-testid='studio-exploration-reset']")?.click();
      await flush();
      expect(runtime.temporaryFilterSummary()).toEqual([]);
      expect(runtime.appearance.filters).toEqual({});
      expect(query<HTMLSelectElement>(element, "#filter-zoning")?.value).toBe("");
      expect(query(element, "[data-testid='studio-exploration-filters']")).toBeNull();
      expect(element.shadowRoot?.activeElement?.id).toBe("filter-zoning");
      expect(JSON.stringify(controller.state)).toBe(saved);
      runtime.dispose();
    });

    it("derives a select's domain from the bound source when the agent authored no options", async () => {
      const controller = controllerWithParcels();
      controller.apply({
        name: "addControl",
        control: { id: "zoning", kind: "filterSelect", sourceId: "src-parcels", config: { field: "zoning_code" } },
      });
      const loader: WidgetDataLoader = vi.fn(async () => ({
        ok: true as const,
        truncated: false,
        rows: [
          { featureId: 1, properties: { zoning_code: "R-5" } },
          { featureId: 2, properties: { zoning_code: "B-2" } },
          { featureId: 3, properties: { zoning_code: "R-5" } },
        ],
      }));
      const runtime = new StudioInteractionRuntime({ controller });
      const element = mount(controller, { runtime, loader });
      await flush();

      const options = [
        ...(query<HTMLSelectElement>(element, "[data-testid='studio-control-filter-select']")?.options ?? []),
      ];
      expect(options.map((option) => option.value)).toEqual(["", "B-2", "R-5"]);
      expect(loader).toHaveBeenCalledTimes(1);
      runtime.dispose();
    });

    it("publishes a numeric field's pick as a number, so widget rows and the map still match", async () => {
      const controller = controllerWithParcels();
      controller.apply({
        name: "addControl",
        control: { id: "built", kind: "filterSelect", sourceId: "src-parcels", config: { field: "year_built" } },
      });
      const rows = [
        { featureId: 1, properties: { year_built: 1987 } },
        { featureId: 2, properties: { year_built: 2001 } },
        { featureId: 3, properties: { year_built: "1987" } },
      ];
      const loader: WidgetDataLoader = async () => ({ ok: true as const, truncated: false, rows });
      const runtime = new StudioInteractionRuntime({ controller });
      const element = mount(controller, { runtime, loader });
      await flush();

      const select = query<HTMLSelectElement>(element, "[data-testid='studio-control-filter-select']");
      const numericOption = [...(select?.options ?? [])].findIndex((option) => option.hasAttribute("data-numeric"));
      if (select) {
        select.selectedIndex = numericOption;
        select.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      }
      await flush();

      const clause = runtime.clauseFor("built");
      expect(clause).toEqual({ field: "year_built", operator: "=", value: 1987 });
      expect(runtime.appearance.filters.parcels).toEqual(["==", ["get", "year_built"], 1987]);
      expect(filterWidgetRows(rows, clause ? [clause] : [], "src-parcels")).toEqual({ ok: true, rows: [rows[0]] });
      const rendered = query<HTMLSelectElement>(element, "#filter-built");
      expect([...(rendered?.options ?? [])].map((option) => option.value)).toEqual(["", "1987", "1987", "2001"]);
      expect([...(rendered?.options ?? [])].filter((option) => option.selected).map((option) => option.value)).toEqual([
        "1987",
      ]);
      runtime.dispose();
    });

    it("publishes a date range whose To bound includes the full end day and reads back the chosen day", async () => {
      const controller = controllerWithParcels();
      controller.apply({
        name: "addControl",
        control: { id: "period", kind: "filterDateRange", sourceId: "src-parcels", config: { field: "observed_at" } },
      });
      const rows = [
        { featureId: 1, properties: { observed_at: "2024-01-04T23:59:59Z" } },
        { featureId: 2, properties: { observed_at: "2024-01-05T00:00:00Z" } },
        { featureId: 3, properties: { observed_at: "2024-01-05T18:30:00Z" } },
        { featureId: 4, properties: { observed_at: "2024-01-05T23:59:59.999Z" } },
        { featureId: 5, properties: { observed_at: "2024-01-05" } },
        { featureId: 6, properties: { observed_at: "2024-01-06" } },
        { featureId: 7, properties: { observed_at: "2024-01-06T00:00:00Z" } },
      ];
      const runtime = new StudioInteractionRuntime({ controller });
      const element = mount(controller, { runtime });
      const details: HonuaStudioControlChangeDetail[] = [];
      element.addEventListener("honua-studio-control-change", (event) => {
        details.push((event as CustomEvent<HonuaStudioControlChangeDetail>).detail);
      });

      const fromInput = query<HTMLInputElement>(element, "[data-testid='studio-control-date-from']")!;
      const toInput = query<HTMLInputElement>(element, "[data-testid='studio-control-date-to']")!;
      fromInput.value = "2024-01-05";
      fromInput.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      toInput.value = "2024-01-05";
      toInput.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      await flush();

      expect(runtime.clauseFor("period")).toEqual({
        field: "observed_at",
        operator: "between",
        value: { min: "2024-01-05", max: "2024-01-06", maxExclusive: true },
      });
      expect(runtime.appearance.filters.parcels).toEqual([
        "all",
        [">=", ["get", "observed_at"], "2024-01-05"],
        ["<", ["get", "observed_at"], "2024-01-06"],
      ]);
      const clause = runtime.clauseFor("period");
      const filtered = filterWidgetRows(rows, clause ? [clause] : [], "src-parcels");
      expect(filtered.ok && filtered.rows.map((row) => row.featureId)).toEqual([2, 3, 4, 5]);
      expect(details.at(-1)?.value).toEqual(["2024-01-05", "2024-01-05"]);

      element.refreshCamera();
      expect(query<HTMLInputElement>(element, "[data-testid='studio-control-date-from']")?.value).toBe("2024-01-05");
      expect(query<HTMLInputElement>(element, "[data-testid='studio-control-date-to']")?.value).toBe("2024-01-05");

      // Rollover across leap day stays exact on publish and read-back.
      const leapFrom = query<HTMLInputElement>(element, "[data-testid='studio-control-date-from']")!;
      const leapTo = query<HTMLInputElement>(element, "[data-testid='studio-control-date-to']")!;
      leapFrom.value = "";
      leapTo.value = "2024-02-29";
      leapTo.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      await flush();
      expect(runtime.clauseFor("period")).toEqual({ field: "observed_at", operator: "<", value: "2024-03-01" });
      expect(runtime.appearance.filters.parcels).toEqual(["<", ["get", "observed_at"], "2024-03-01"]);
      element.refreshCamera();
      expect(query<HTMLInputElement>(element, "[data-testid='studio-control-date-from']")?.value).toBe("");
      expect(query<HTMLInputElement>(element, "[data-testid='studio-control-date-to']")?.value).toBe("2024-02-29");

      // Clearing via the exploration bar removes the date filter cleanly.
      const resetFrom = query<HTMLInputElement>(element, "[data-testid='studio-control-date-from']")!;
      resetFrom.value = "2024-02-01";
      resetFrom.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      await flush();
      query<HTMLButtonElement>(element, "[data-testid='studio-exploration-clear']")?.click();
      await flush();
      expect(runtime.clauseFor("period")).toBeUndefined();
      expect(runtime.appearance.filters.parcels).toBeUndefined();
      expect(runtime.appearance.sourceFilters?.["src-parcels"]).toBeUndefined();
      runtime.dispose();
    });

    it("drives a cross-layer authored binding with both date bounds when From and To change", async () => {
      const controller = controllerWithParcels();
      controller.apply({ name: "addLayer", layer: { id: "permits", sourceId: "src-permits" } });
      controller.apply({
        name: "addControl",
        control: { id: "period", kind: "filterDateRange", sourceId: "src-parcels", config: { field: "observed_at" } },
      });
      controller.apply({
        name: "bindInteraction",
        interaction: {
          id: "period-drives-permits",
          on: { ref: "control:period", event: "change" },
          do: { ref: "layer:permits", verb: "setFilter", args: { clause: "$event.clause" } },
        },
      });
      const runtime = new StudioInteractionRuntime({ controller });
      const element = mount(controller, { runtime });

      const fromInput = query<HTMLInputElement>(element, "[data-testid='studio-control-date-from']")!;
      const toInput = query<HTMLInputElement>(element, "[data-testid='studio-control-date-to']")!;
      fromInput.value = "2024-01-05";
      fromInput.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      toInput.value = "2024-01-05";
      toInput.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      await flush();

      expect(runtime.appearance.filters.permits).toEqual([
        "all",
        [">=", ["get", "observed_at"], "2024-01-05"],
        ["<", ["get", "observed_at"], "2024-01-06"],
      ]);

      toInput.value = "2024-01-08";
      toInput.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      await flush();

      expect(runtime.appearance.filters.permits).toEqual([
        "all",
        [">=", ["get", "observed_at"], "2024-01-05"],
        ["<", ["get", "observed_at"], "2024-01-09"],
      ]);
      runtime.dispose();
    });

    it("publishes a timeSlider bound as < following day and reads back the chosen day", async () => {
      const controller = controllerWithParcels();
      controller.apply({
        name: "addControl",
        control: {
          id: "timeline",
          kind: "timeSlider",
          sourceId: "src-parcels",
          config: { field: "observed_at", from: "2024-01-01", to: "2024-01-10", stepDays: 1 },
        },
      });
      const rows = [
        { featureId: 1, properties: { observed_at: "2024-01-05T00:00:00Z" } },
        { featureId: 2, properties: { observed_at: "2024-01-05T18:30:00Z" } },
        { featureId: 3, properties: { observed_at: "2024-01-06" } },
        { featureId: 4, properties: { observed_at: "2024-01-06T00:00:00Z" } },
      ];
      const runtime = new StudioInteractionRuntime({ controller });
      const element = mount(controller, { runtime });
      const details: HonuaStudioControlChangeDetail[] = [];
      element.addEventListener("honua-studio-control-change", (event) => {
        details.push((event as CustomEvent<HonuaStudioControlChangeDetail>).detail);
      });

      const slider = query<HTMLInputElement>(element, "[data-testid='studio-control-time-slider']")!;
      slider.value = "4";
      slider.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      await flush();

      expect(runtime.clauseFor("timeline")).toEqual({ field: "observed_at", operator: "<", value: "2024-01-06" });
      expect(runtime.appearance.filters.parcels).toEqual(["<", ["get", "observed_at"], "2024-01-06"]);
      const filtered = filterWidgetRows(rows, runtime.appearance.sourceFilters?.["src-parcels"] ?? [], "src-parcels");
      expect(filtered.ok && filtered.rows.map((row) => row.featureId)).toEqual([1, 2]);
      expect(details.at(-1)?.value).toBe("2024-01-05");

      element.refreshCamera();
      const rerendered = query<HTMLInputElement>(element, "[data-testid='studio-control-time-slider']");
      expect(rerendered?.value).toBe("4");
      expect(rerendered?.getAttribute("aria-valuetext")).toBe("2024-01-05");
      expect(query(element, "[data-testid='studio-control-time-slider-value']")?.textContent).toBe("2024-01-05");
      runtime.dispose();
    });

    it("publishes an opacity value that becomes paint, never a filter", async () => {
      const controller = controllerWithParcels();
      controller.apply({ name: "addControl", control: { id: "fade", kind: "opacity", sourceId: "parcels" } });
      const runtime = new StudioInteractionRuntime({ controller });
      const element = mount(controller, { runtime });
      const slider = query<HTMLInputElement>(element, "[data-testid='studio-control-opacity']");
      if (slider) {
        slider.value = "0.4";
        slider.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      }
      await flush();
      expect(runtime.appearance.opacity).toEqual({ parcels: 0.4 });
      expect(runtime.appearance.filters).toEqual({});
      runtime.dispose();
    });

    it("reports a change-emitting control that has no runtime to publish to", () => {
      const controller = controllerWithParcels();
      controller.apply({
        name: "addControl",
        control: {
          id: "zoning",
          kind: "filterSelect",
          sourceId: "src-parcels",
          config: { field: "z", options: ["A"] },
        },
      });
      const element = mount(controller);
      expect(card(element, "zoning")?.textContent).toContain("no interaction runtime");
    });

    it("notes an unbound change-emitting control rather than leaving the user to discover it", () => {
      const controller = controllerWithParcels();
      controller.apply({
        name: "addControl",
        control: {
          id: "zoning",
          kind: "filterSelect",
          sourceId: "src-parcels",
          config: { field: "z", options: ["A"] },
        },
      });
      const runtime = new StudioInteractionRuntime({ controller });
      const element = mount(controller, { runtime });
      expect(query(element, "[data-testid='studio-control-note']")?.textContent).toContain("no interaction binds it");
      runtime.dispose();
    });
  });

  it("cleans up its subscription on disconnect (the leak probe every Studio element carries)", () => {
    const controller = controllerWithParcels();
    controller.apply({ name: "addControl", control: { id: "nav", kind: "navigation" } });
    const element = mount(controller);
    const probe = element.constructor as unknown as { instanceCount: number };
    const before = probe.instanceCount;
    element.remove();
    expect(probe.instanceCount).toBe(before - 1);
  });
});

it.each(["src-parcels", "parcels"].flatMap((source) => ["pending", "cached"].map((phase) => [source, phase])))(
  "%s control options bind backing source across %s rebind",
  async (controlSource, phase) => {
    const controller = controllerWithParcels();
    controller.apply({ name: "addLayer", layer: { id: "other", sourceId: "src-other" } });
    controller.apply({
      name: "addControl",
      control: { id: "district", kind: "filterSelect", sourceId: controlSource, config: { field: "district" } },
    });
    let resolveA!: (value: Awaited<ReturnType<WidgetDataLoader>>) => void;
    const loader: WidgetDataLoader = vi.fn(
      (source: string): ReturnType<WidgetDataLoader> =>
        source === "src-parcels"
          ? new Promise<Awaited<ReturnType<WidgetDataLoader>>>((resolve) => {
              resolveA = resolve;
            })
          : Promise.resolve({ ok: true, rows: [{ properties: { district: "B only" } }], truncated: false }),
    );
    const runtime = new StudioInteractionRuntime({ controller });
    const el = mount(controller, { runtime, loader });
    expect(resolveA).toBeDefined();
    if (phase === "cached") {
      resolveA({ ok: true, rows: [{ properties: { district: "A must not appear" } }], truncated: false });
      await flush();
    }
    controller.replaceState({
      ...controller.state,
      layers: controller.state.layers.map((layer) =>
        layer.id === "parcels" ? { ...layer, sourceId: "src-other" } : layer,
      ),
      controls: controller.state.controls.map((control) => ({
        ...control,
        sourceId: controlSource === "parcels" ? "parcels" : "src-other",
      })),
    });
    await flush();
    const options = () => [...(query<HTMLSelectElement>(el, "select")?.options ?? [])].map((option) => option.value);
    expect(options()).toEqual(["", "B only"]);
    if (phase === "pending")
      resolveA({ ok: true, rows: [{ properties: { district: "A must not appear" } }], truncated: false });
    await flush();
    expect(options()).toEqual(["", "B only"]);
    expect(vi.mocked(loader).mock.calls.map((call) => call[0])).toEqual(["src-parcels", "src-other"]);
    runtime.dispose();
    el.remove();
  },
);

it("replacing a loader invalidates its in-flight domain even when control, source and field stay the same", async () => {
  const controller = controllerWithParcels();
  controller.apply({
    name: "addControl",
    control: { id: "district", kind: "filterSelect", sourceId: "src-parcels", config: { field: "district" } },
  });
  let resolveOld!: (value: Awaited<ReturnType<WidgetDataLoader>>) => void;
  const runtime = new StudioInteractionRuntime({ controller });
  const el = mount(controller, {
    runtime,
    loader: () =>
      new Promise((resolve) => {
        resolveOld = resolve;
      }),
  });
  el.dataLoader = async () => ({ ok: true, rows: [{ properties: { district: "Current reader" } }], truncated: false });
  await flush();
  resolveOld({ ok: true, rows: [{ properties: { district: "Previous reader" } }], truncated: false });
  await flush();
  expect([...(query<HTMLSelectElement>(el, "select")?.options ?? [])].map((option) => option.value)).toEqual([
    "",
    "Current reader",
  ]);
  runtime.dispose();
  el.remove();
});
