import { afterEach, expect, it, vi } from "vitest";
import { ensureCohortAuthorLayer } from "../../scripts/cohort-author-layer.mjs";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("uploads cohort seed polygons with LoadMode=Replace instead of overwriteExisting", async () => {
  let uploadForm: FormData | undefined;
  let published = false;
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/FeatureServer?f=json")) {
      return new Response(JSON.stringify({ layers: published ? [{ id: 0, name: "studio-journey-212" }] : [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.endsWith("/api/v1/admin/import/upload")) {
      uploadForm = init?.body as FormData;
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }
    if (url.endsWith("/api/v1/admin/connections")) {
      return new Response(JSON.stringify({ data: { items: [{ id: "conn-1" }] } }), { status: 200 });
    }
    if (url.endsWith("/api/v1/admin/connections/conn-1/tables")) {
      return new Response(
        JSON.stringify({
          data: {
            items: [{ schema: "public", table: "studio_journey_212", geometryColumn: "geom", srid: 4326 }],
          },
        }),
        { status: 200 },
      );
    }
    if (url.endsWith("/api/v1/admin/connections/conn-1/layers")) {
      published = true;
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }
    if (url.endsWith("/access-policy")) {
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }
    if (url.includes("/query?where=1%3D1&returnCountOnly=true")) {
      return new Response(JSON.stringify({ count: 4 }), { status: 200 });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);

  const result = await ensureCohortAuthorLayer({ baseUrl: "https://cohort.example.test", apiKey: "test-key" });
  expect(result).toEqual({ service: "studio-journey", layerId: 0, count: 4 });
  expect(uploadForm).toBeInstanceOf(FormData);
  expect(uploadForm?.get("LoadMode")).toBe("Replace");
  expect(uploadForm?.get("overwriteExisting")).toBeNull();
});
