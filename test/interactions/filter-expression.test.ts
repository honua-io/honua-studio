/**
 * `FilterClause` -> MapLibre expression. The SDK's clause is protocol-neutral
 * by design ("adapters build the protocol-specific WHERE / CQL2 / $filter
 * expression"), so this adapter is where a wrong translation would turn a
 * working control into one that filters everything away.
 */
import type { FilterClause } from "@honua/sdk-js/exploration";
import { describe, expect, it } from "vitest";

import { clauseToMaplibreFilter, clausesToMaplibreFilter } from "../../src/interactions/filter-expression.js";
import { filterWidgetRows } from "../../src/widgets/filter-rows.js";

describe("interactions/filter-expression", () => {
  it("maps the comparison operators, spelling `=` as MapLibre's `==`", () => {
    expect(clauseToMaplibreFilter({ field: "zoning", operator: "=", value: "R-5" })).toEqual([
      "==",
      ["get", "zoning"],
      "R-5",
    ]);
    expect(clauseToMaplibreFilter({ field: "year", operator: ">=", value: 1950 })).toEqual([
      ">=",
      ["get", "year"],
      1950,
    ]);
    expect(clauseToMaplibreFilter({ field: "year", operator: "!=", value: 1950 })).toEqual([
      "!=",
      ["get", "year"],
      1950,
    ]);
  });

  it('reads a feature\'s own id through `["id"]`, not as a property that does not exist', () => {
    expect(clauseToMaplibreFilter({ field: "id", operator: "=", value: 7 })).toEqual(["==", ["id"], 7]);
  });

  it("expresses in / not-in over a literal list", () => {
    expect(clauseToMaplibreFilter({ field: "z", operator: "in", value: ["A", "B"] })).toEqual([
      "in",
      ["get", "z"],
      ["literal", ["A", "B"]],
    ]);
    expect(clauseToMaplibreFilter({ field: "z", operator: "not-in", value: ["A"] })).toEqual([
      "!",
      ["in", ["get", "z"], ["literal", ["A"]]],
    ]);
  });

  it("expresses between as an inclusive pair", () => {
    expect(clauseToMaplibreFilter({ field: "y", operator: "between", value: [1900, 2000] })).toEqual([
      "all",
      [">=", ["get", "y"], 1900],
      ["<=", ["get", "y"], 2000],
    ]);
  });

  it("expresses a plain %substring% LIKE, and refuses a pattern it cannot honour", () => {
    expect(clauseToMaplibreFilter({ field: "name", operator: "like", value: "%kai%" })).toEqual([
      ">=",
      ["index-of", "kai", ["to-string", ["get", "name"]]],
      0,
    ]);
    // A mid-pattern wildcard has no MapLibre equivalent — better unfiltered
    // than filtered wrongly.
    expect(clauseToMaplibreFilter({ field: "name", operator: "like", value: "ka%i" })).toBeUndefined();
  });

  it("returns nothing for a value of the wrong shape rather than emitting a filter that matches nothing", () => {
    expect(clauseToMaplibreFilter({ field: "z", operator: "in", value: "A" })).toBeUndefined();
    expect(clauseToMaplibreFilter({ field: "z", operator: "between", value: [1] })).toBeUndefined();
    expect(clauseToMaplibreFilter({ field: "z", operator: "=", value: { a: 1 } })).toBeUndefined();
    expect(clauseToMaplibreFilter(undefined)).toBeUndefined();
  });

  it("ANDs several clauses — each control narrows the result further", () => {
    const combined = clausesToMaplibreFilter(
      [
        { field: "zoning", operator: "=", value: "R-5" },
        { field: "year", operator: ">=", value: 1950 },
      ],
      ["parcels"],
    );
    expect(combined?.[0]).toBe("all");
    expect(combined).toHaveLength(3);
  });

  it("returns a lone clause unwrapped, and nothing at all for an empty set", () => {
    expect(clausesToMaplibreFilter([{ field: "z", operator: "=", value: "A" }], ["parcels"])?.[0]).toBe("==");
    expect(clausesToMaplibreFilter([], ["parcels"])).toBeUndefined();
  });

  it("deduplicates identical expressions — a control scoping to its own layer AND a binding naming it say the same thing once", () => {
    const clause = { field: "z", operator: "=" as const, value: "A" };
    expect(clausesToMaplibreFilter([clause, { ...clause }], ["parcels"])).toEqual(["==", ["get", "z"], "A"]);
  });

  it("honours appliesTo so a clause scoped elsewhere does not leak across layers", () => {
    const clauses = [{ field: "z", operator: "=" as const, value: "A", appliesTo: ["src-roads"] }];
    expect(clausesToMaplibreFilter(clauses, ["src-parcels"])).toBeUndefined();
    expect(clausesToMaplibreFilter(clauses, ["src-roads"])).toBeDefined();
  });
});

it("keeps the whole end day when feature dates are full ISO timestamps", () => {
  const rows = ["2026-01-02T23:00:00Z", "2026-01-03T00:00:00.000Z", "2026-01-03T18:30:00Z", "2026-01-04T00:00:00Z"].map(
    (day, featureId) => ({ featureId, properties: { day } }),
  );
  const kept = (clause: FilterClause) => {
    const result = filterWidgetRows(rows, [clause], "src");
    return result.ok ? result.rows.map((row) => row.featureId) : result.reason;
  };
  expect(clauseToMaplibreFilter({ field: "day", operator: "<=", value: "2026-01-03" })).toEqual([
    "<",
    ["get", "day"],
    "2026-01-04",
  ]);
  expect(kept({ field: "day", operator: "<=", value: "2026-01-03" })).toEqual([0, 1, 2]);
  expect(kept({ field: "day", operator: ">", value: "2026-01-02" })).toEqual([1, 2, 3]);
  expect(kept({ field: "day", operator: "between", value: ["2026-01-03", "2026-01-03"] })).toEqual([1, 2]);
  expect(clauseToMaplibreFilter({ field: "code", operator: "<=", value: "R-5" })).toEqual([
    "<=",
    ["get", "code"],
    "R-5",
  ]);
});

it("keeps ISO date bounds textual, admits finite negative numbers and rejects mixed or malformed ranges", () => {
  expect(clauseToMaplibreFilter({ field: "day", operator: "between", value: ["2026-01-01", "2026-01-03"] })).toEqual([
    "all",
    [">=", ["get", "day"], "2026-01-01"],
    ["<", ["get", "day"], "2026-01-04"],
  ]);
  expect(clauseToMaplibreFilter({ field: "temperature", operator: "between", value: [-10, 0] })).toEqual([
    "all",
    [">=", ["get", "temperature"], -10],
    ["<=", ["get", "temperature"], 0],
  ]);
  for (const value of [
    [1, "2026-01-03"],
    ["2026-01-01", 3],
    [false, true],
    [1, Number.POSITIVE_INFINITY],
    [Number.NaN, 2],
    [1],
    [1, 2, 3],
  ])
    expect(clauseToMaplibreFilter({ field: "day", operator: "between", value })).toBeUndefined();
});
