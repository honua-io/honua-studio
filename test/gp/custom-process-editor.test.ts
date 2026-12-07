import { describe, expect, it, vi } from "vitest";
import { LocalProcessEditor, type LocalRunReceipt } from "../../src/gp/custom-process-editor.js";
const options = {
  csrfToken: "csrf",
  environmentId: "env-a",
  principalId: "partition-a",
  workspaceId: () => "ws-1",
  maxArtifactUploadBytes: 4 * 1024 * 1024,
};
const identity = {
  projectId: "a".repeat(32),
  revision: 1,
  sourceDigest: "b".repeat(64),
  image: `sha256:${"c".repeat(64)}`,
  binding: { ownerActorId: "owner", tenantId: null, environmentId: "target", workspaceId: "ws-1" },
};
const runIdentity = { projectId: identity.projectId, snapshotId: "d".repeat(32), image: identity.image };
describe("custom-code workspace adapter", () => {
  it("uses optimistic file hashes and separate immutable run endpoints", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ...identity, files: [] })))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            path: "process/tool.py",
            sha256: "f".repeat(64),
            projectId: identity.projectId,
            revision: 2,
            sourceDigest: "e".repeat(64),
          }),
        ),
      ) as typeof fetch;
    const client = new LocalProcessEditor({ ...options, fetchImpl });
    await client.project();
    await client.save({ path: "process/tool.py", sha256: "before", content: "broken" }, "corrected");
    const [url, init] = vi.mocked(fetchImpl).mock.calls[1]!;
    expect(url).toBe("/api/processes/local/sources/process/tool.py");
    expect(new Headers(init?.headers).get("If-Match")).toBe("before");
    expect(new Headers(init?.headers).get("X-Honua-Environment")).toBe("env-a");
    expect(new Headers(init?.headers).get("X-Honua-Workspace")).toBe("ws-1");
    for (const [, request] of vi.mocked(fetchImpl).mock.calls) {
      expect(new Headers(request?.headers).get("X-Honua-Session-Partition")).toBe("partition-a");
    }
    expect(init?.credentials).toBe("same-origin");
    expect(init?.body).toBe(
      JSON.stringify({ projectId: identity.projectId, expectedRevision: 1, content: "corrected" }),
    );
  });
  it("reconciles an uncertain submission by durable command before any retry execution", async () => {
    const entries = new Map<string, string>();
    const storage = {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => {
        entries.set(key, value);
      },
    };
    const snapshot = { ...runIdentity, snapshotDigest: identity.sourceDigest, revision: 1 };
    const receipt = { ...runIdentity, snapshotDigest: identity.sourceDigest, runId: "e".repeat(32), status: "queued" };
    const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).endsWith("/project")) return new Response(JSON.stringify({ ...identity, files: [] }));
      if (String(url).endsWith("/snapshots")) return new Response(JSON.stringify(snapshot));
      if (String(url).includes("/commands/")) return new Response(JSON.stringify(receipt));
      if (init?.method === "POST" && String(url).endsWith("/runs")) throw new Error("lost response");
      throw new Error("Unexpected route");
    }) as typeof fetch;
    const first = new LocalProcessEditor({ ...options, fetchImpl, commandStorage: storage });
    await first.project();
    await expect(first.run()).rejects.toThrow("lost response");
    const second = new LocalProcessEditor({ ...options, fetchImpl, commandStorage: storage });
    await second.project();
    expect((await second.run()).runId).toBe(receipt.runId);
    expect(vi.mocked(fetchImpl).mock.calls.filter(([url]) => String(url).endsWith("/runs"))).toHaveLength(1);
    expect(vi.mocked(fetchImpl).mock.calls.at(-1)?.[0]).toContain("/commands/");
  });
  it("does not advertise failed-run files as imported datasets", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const client = new LocalProcessEditor({ ...options, fetchImpl });
    await expect(
      client.importArtifact(
        { ...runIdentity, runId: "run", snapshotDigest: "hash", status: "failed" },
        "points.geojson",
        "points",
      ),
    ).rejects.toThrow("successful");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it("verifies file bytes, imports a dataset and publishes returned physical identity", async () => {
    const bytes = new TextEncoder().encode('{"type":"FeatureCollection","features":[]}');
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    const receipt: LocalRunReceipt = {
      ...runIdentity,
      runId: "run",
      snapshotDigest: "immutable",
      status: "succeeded",
      artifacts: [{ path: "runs/artifacts/points.geojson", bytes: bytes.length, sha256: digest }],
    };
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response(bytes))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            tableName: "points",
            physicalTableName: "imported_points_123",
            schema: "honua_data",
          }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, data: { layerId: 47, serviceName: "analysis" } })),
      ) as unknown as typeof fetch;
    const entries = new Map<string, string>();
    const commandStorage = {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => {
        entries.set(key, value);
      },
    };
    const client = new LocalProcessEditor({ ...options, fetchImpl, commandStorage });
    const imported = await client.importArtifact(receipt, receipt.artifacts![0]!.path, "points");
    expect(imported.status).toBe("completed");
    const dataset = imported.dataset!;
    expect(dataset.physicalTableName).toBe("imported_points_123");
    const layer = await client.publishDataset(dataset, "managed", "analysis", "Output points");
    expect(layer.layerId).toBe(47);
    const calls = vi.mocked(fetchImpl).mock.calls;
    expect(calls[1]![0]).toBe("/api/processes/admin/import/upload");
    const uploadForm = calls[1]![1]!.body as FormData;
    expect(uploadForm).toBeInstanceOf(FormData);
    expect(uploadForm.get("LoadMode")).toBe("CreateOnly");
    expect(uploadForm.get("overwriteExisting")).toBeNull();
    expect(JSON.parse(String(calls[2]![1]!.body))).toMatchObject({
      schema: "honua_data",
      table: "imported_points_123",
    });
  });

  it("sends LoadMode and allows retrying with Append or Replace after 409 import.target_exists", async () => {
    const bytes = new TextEncoder().encode('{"type":"FeatureCollection","features":[]}');
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    const receipt: LocalRunReceipt = {
      ...runIdentity,
      runId: "run",
      snapshotDigest: "immutable",
      status: "succeeded",
      artifacts: [{ path: "runs/artifacts/points.geojson", bytes: bytes.length, sha256: digest }],
    };
    const postedModes: Array<string | null> = [];
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== "POST") return new Response(bytes);
      const form = init.body as FormData;
      postedModes.push(form.get("LoadMode") as string | null);
      if (postedModes.length === 1) {
        return new Response(
          JSON.stringify({
            type: "https://honua.io/problems/admin",
            title: "Conflict",
            status: 409,
            detail: "A table with this name already exists.",
            code: "import.target_exists",
          }),
          { status: 409, headers: { "content-type": "application/problem+json" } },
        );
      }
      return new Response(
        JSON.stringify({
          success: true,
          tableName: "points",
          physicalTableName: "imported_points_123",
          schema: "honua_data",
        }),
      );
    }) as unknown as typeof fetch;
    const entries = new Map<string, string>();
    const commandStorage = {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => {
        entries.set(key, value);
      },
    };
    const client = new LocalProcessEditor({ ...options, fetchImpl, commandStorage });

    const conflict = await client.importArtifact(receipt, receipt.artifacts![0]!.path, {
      tableName: "points",
      loadMode: "CreateOnly",
    });
    expect(conflict).toMatchObject({ status: "failed", code: "import.target_exists" });

    const replaced = await client.importArtifact(receipt, receipt.artifacts![0]!.path, {
      tableName: "points",
      loadMode: "Replace",
    });
    expect(replaced.status).toBe("completed");

    const appended = await client.importArtifact(receipt, receipt.artifacts![0]!.path, {
      tableName: "points",
      loadMode: "Append",
    });
    expect(appended.status).toBe("completed");
    expect(postedModes).toEqual(["CreateOnly", "Replace", "Append"]);
  });

  it("rejects an unsupported LoadMode before issuing any network request", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const client = new LocalProcessEditor({ ...options, fetchImpl });
    await expect(
      client.importArtifact(
        {
          ...runIdentity,
          runId: "run",
          snapshotDigest: "immutable",
          status: "succeeded",
          artifacts: [{ path: "points.geojson", bytes: 4, sha256: "f".repeat(64) }],
        },
        "points.geojson",
        { tableName: "points", loadMode: "Overwrite" as never },
      ),
    ).rejects.toThrow("LoadMode must be CreateOnly, Append or Replace");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("artifact import acceptance boundaries", () => {
  function storage() {
    const entries = new Map<string, string>();
    return {
      entries,
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => {
        entries.set(key, value);
      },
    };
  }
  async function artifact() {
    const bytes = new TextEncoder().encode('{"type":"FeatureCollection","features":[]}');
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    return {
      bytes,
      receipt: {
        ...runIdentity,
        runId: "e".repeat(32),
        snapshotDigest: identity.sourceDigest,
        status: "succeeded",
        artifacts: [{ path: "points.geojson", bytes: bytes.length, sha256: hash }],
      } as LocalRunReceipt,
    };
  }
  it("rejects invalid dataset names before downloading or reserving an upload", async () => {
    const saved = storage();
    const { receipt } = await artifact();
    const fetchImpl = vi.fn();
    const client = new LocalProcessEditor({ ...options, commandStorage: saved, fetchImpl });
    await expect(client.importArtifact(receipt, "points.geojson", "")).rejects.toThrow("dataset table name");
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(saved.entries.size).toBe(0);
  });
  it("never silently retries an upload whose accepted response was lost", async () => {
    const saved = storage();
    const { bytes, receipt } = await artifact();
    const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") throw new Error("upload response lost");
      return new Response(bytes);
    });
    const first = new LocalProcessEditor({ ...options, commandStorage: saved, fetchImpl });
    expect(await first.importArtifact(receipt, "points.geojson", "points")).toMatchObject({
      status: "unknown",
      uploadId: expect.any(String),
    });
    const reopened = new LocalProcessEditor({ ...options, commandStorage: saved, fetchImpl });
    expect(await reopened.importArtifact(receipt, "points.geojson", "points")).toMatchObject({
      status: "unknown",
      uploadId: expect.any(String),
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const form = fetchImpl.mock.calls[1]?.[1]?.body as FormData;
    expect(form.get("UploadId")).toMatch(/^[a-f0-9-]{36}$/);
    expect([...saved.entries.values()].join("")).not.toContain("csrf");
  });
  it("does not submit after the workspace changes while artifact bytes are downloading", async () => {
    const saved = storage();
    const { bytes, receipt } = await artifact();
    let workspace = "original";
    let release!: (response: Response) => void;
    const fetchImpl = vi.fn(
      (_url: RequestInfo | URL, _init?: RequestInit) =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    const client = new LocalProcessEditor({
      ...options,
      workspaceId: () => workspace,
      commandStorage: saved,
      fetchImpl,
    });
    const pending = client.importArtifact(receipt, "points.geojson", "points");
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    workspace = "other";
    release(new Response(bytes));
    await expect(pending).rejects.toThrow("workspace changed");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(saved.entries.size).toBe(0);
  });
  it("does not persist an old workspace upload's job under a newly selected workspace", async () => {
    const saved = storage();
    const { bytes, receipt } = await artifact();
    let workspace = "original";
    let release!: (response: Response) => void;
    const fetchImpl = vi.fn((_url: RequestInfo | URL, init?: RequestInit) =>
      init?.method === "POST"
        ? new Promise<Response>((resolve) => {
            release = resolve;
          })
        : Promise.resolve(new Response(bytes)),
    );
    const client = new LocalProcessEditor({
      ...options,
      workspaceId: () => workspace,
      commandStorage: saved,
      fetchImpl,
    });
    const pending = client.importArtifact(receipt, "points.geojson", "points");
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
    workspace = "other";
    release(new Response(JSON.stringify({ jobId: "accepted-original" })));
    await expect(pending).rejects.toThrow("import scope changed");
    expect([...saved.entries.keys()].some((key) => key.includes('"other"'))).toBe(false);
    expect([...saved.entries.values()].every((value) => !value.includes("accepted-original"))).toBe(true);
  });
  function uploadAnswering(bytes: Uint8Array<ArrayBuffer>, answer: () => Response) {
    return vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) =>
      init?.method === "POST" ? answer() : new Response(bytes),
    );
  }
  const rowProblem = {
    type: "https://honua.io/problems/admin",
    title: "Unprocessable Entity",
    status: 422,
    detail: "Every row failed validation.",
    code: "import.all_rows_failed",
    errors: [
      {
        code: "import.geometry_missing",
        severity: "error",
        path: "/features/3",
        message: "Feature has no geometry.",
        fieldId: "geometry",
      },
      { code: "import.warning", severity: "warning", message: "2 records were skipped." },
    ],
  };
  it.each([
    [422, rowProblem],
    [409, { ...rowProblem, status: 409, detail: "The target table is owned elsewhere.", errors: undefined }],
    [413, { ...rowProblem, status: 413, detail: "The file is too large.", errors: undefined }],
    [
      500,
      {
        ...rowProblem,
        status: 500,
        detail: "The import failed on the server.",
        code: "import.server_fault",
        errors: undefined,
      },
    ],
  ])("reports a %s import problem as a definite failure and clears the upload intent", async (status, problem) => {
    const saved = storage();
    const { bytes, receipt } = await artifact();
    const fetchImpl = uploadAnswering(
      bytes,
      () => new Response(JSON.stringify(problem), { status, headers: { "content-type": "application/problem+json" } }),
    );
    const client = new LocalProcessEditor({ ...options, commandStorage: saved, fetchImpl });
    const observed = await client.importArtifact(receipt, "points.geojson", "points");
    expect(observed).toMatchObject({ status: "failed", code: problem.code });
    expect(observed.message).toContain(problem.detail);
    expect([...saved.entries.values()]).toEqual([""]);
  });
  it("carries per-row errors and warnings from an import problem", async () => {
    const { bytes, receipt } = await artifact();
    const fetchImpl = uploadAnswering(
      bytes,
      () =>
        new Response(JSON.stringify(rowProblem), {
          status: 422,
          headers: { "content-type": "application/problem+json" },
        }),
    );
    const client = new LocalProcessEditor({ ...options, commandStorage: storage(), fetchImpl });
    const observed = await client.importArtifact(receipt, "points.geojson", "points");
    expect(observed.errors).toEqual([
      {
        code: "import.geometry_missing",
        message: "Feature has no geometry.",
        path: "/features/3",
        field: "geometry",
      },
    ]);
    expect(observed.warnings).toEqual(["2 records were skipped."]);
    expect(observed.message).toBe(
      "Every row failed validation.\n/features/3 geometry: Feature has no geometry.\nWarning: 2 records were skipped.",
    );
  });
  it("reads the reason and rows from a failed import answered with 200", async () => {
    const saved = storage();
    const { bytes, receipt } = await artifact();
    const fetchImpl = uploadAnswering(
      bytes,
      () =>
        new Response(
          JSON.stringify({
            success: false,
            tableName: "points",
            errorMessage: "Every row failed validation.",
            errorCode: "import.all_rows_failed",
            validationErrors: [{ code: "import.geometry_missing", message: "No geometry.", featureIndex: 3 }],
            warnings: ["2 records were skipped."],
          }),
        ),
    );
    const client = new LocalProcessEditor({ ...options, commandStorage: saved, fetchImpl });
    const observed = await client.importArtifact(receipt, "points.geojson", "points");
    expect(observed).toMatchObject({
      status: "failed",
      code: "import.all_rows_failed",
      errors: [{ code: "import.geometry_missing", message: "No geometry.", path: "/features/3" }],
      warnings: ["2 records were skipped."],
    });
    expect(observed.message).toContain("Every row failed validation.");
    expect([...saved.entries.values()]).toEqual([""]);
  });
  it.each([
    [502, "<html>Bad Gateway</html>", "text/html"],
    [503, "", "text/plain"],
    [408, "", "text/plain"],
    [
      504,
      JSON.stringify({ status: 504, title: "Gateway Timeout", detail: "Upstream timed out." }),
      "application/problem+json",
    ],
  ])("keeps the upload intent when a %s answer carries no import problem", async (status, body, type) => {
    const saved = storage();
    const { bytes, receipt } = await artifact();
    const fetchImpl = uploadAnswering(bytes, () => new Response(body, { status, headers: { "content-type": type } }));
    const client = new LocalProcessEditor({ ...options, commandStorage: saved, fetchImpl });
    expect(await client.importArtifact(receipt, "points.geojson", "points")).toMatchObject({
      status: "unknown",
      uploadId: expect.any(String),
    });
    expect([...saved.entries.values()].join("")).toContain("uploadId");
  });
});

it.each([undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
  "does not allocate or upload without a valid host file-byte capability (%s)",
  async (capacity) => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const writes = vi.fn();
    const client = new LocalProcessEditor({
      ...options,
      maxArtifactUploadBytes: capacity,
      fetchImpl,
      commandStorage: { getItem: () => null, setItem: writes },
    });
    const observed = await client.importArtifact(
      {
        ...runIdentity,
        runId: "run",
        snapshotDigest: "d".repeat(64),
        status: "succeeded",
        artifacts: [{ path: "features.geojson", bytes: 471, sha256: "f".repeat(64) }],
      },
      "features.geojson",
      "features",
    );
    expect(observed.status).toBe("unsupported");
    expect(observed.message).toContain("capacity");
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
  },
);
it("preflights a multi-GB declared output before any download, allocation or upload intent", async () => {
  const fetchImpl = vi.fn() as unknown as typeof fetch;
  const writes = vi.fn();
  const client = new LocalProcessEditor({
    ...options,
    fetchImpl,
    commandStorage: { getItem: () => null, setItem: writes },
  });
  const observed = await client.importArtifact(
    {
      ...runIdentity,
      runId: "run",
      snapshotDigest: "d".repeat(64),
      status: "succeeded",
      artifacts: [{ path: "features.geojson", bytes: 8 * 1024 ** 3, sha256: "f".repeat(64) }],
    },
    "features.geojson",
    "features",
  );
  expect(observed.status).toBe("unsupported");
  expect(observed.message).toContain("resumable");
  expect(fetchImpl).not.toHaveBeenCalled();
  expect(writes).not.toHaveBeenCalled();
});
it.each([-1, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
  "refuses an invalid canonical artifact size before I/O (%s)",
  async (bytes) => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const client = new LocalProcessEditor({ ...options, fetchImpl });
    await expect(
      client.importArtifact(
        {
          ...runIdentity,
          runId: "run",
          snapshotDigest: "d".repeat(64),
          status: "succeeded",
          artifacts: [{ path: "features.geojson", bytes, sha256: "f".repeat(64) }],
        },
        "features.geojson",
        "features",
      ),
    ).rejects.toThrow("immutable byte size");
    expect(fetchImpl).not.toHaveBeenCalled();
  },
);

it("cancels a response that exceeds the receipt instead of growing its buffer or uploading", async () => {
  const cancel = vi.fn();
  const response = new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(4));
      },
      cancel,
    }),
  );
  const fetchImpl = vi.fn(async () => response) as typeof fetch;
  const writes = vi.fn();
  const client = new LocalProcessEditor({
    ...options,
    fetchImpl,
    commandStorage: { getItem: () => null, setItem: writes },
  });
  await expect(
    client.importArtifact(
      {
        ...runIdentity,
        runId: "run",
        snapshotDigest: "d".repeat(64),
        status: "succeeded",
        artifacts: [{ path: "features.geojson", bytes: 4, sha256: "f".repeat(64) }],
      },
      "features.geojson",
      "features",
    ),
  ).rejects.toThrow("exceeded its immutable byte size");
  expect(cancel).toHaveBeenCalledOnce();
  expect(fetchImpl).toHaveBeenCalledOnce();
  expect(writes).not.toHaveBeenCalled();
});
it("refuses a response declaring more bytes than the canonical artifact before reading it", async () => {
  const cancel = vi.fn();
  const response = new Response(new ReadableStream({ cancel }), { headers: { "Content-Length": "8589934592" } });
  const fetchImpl = vi.fn(async () => response) as typeof fetch;
  const client = new LocalProcessEditor({
    ...options,
    fetchImpl,
    commandStorage: { getItem: () => null, setItem: vi.fn() },
  });
  await expect(
    client.importArtifact(
      {
        ...runIdentity,
        runId: "run",
        snapshotDigest: "d".repeat(64),
        status: "succeeded",
        artifacts: [{ path: "features.geojson", bytes: 4, sha256: "f".repeat(64) }],
      },
      "features.geojson",
      "features",
    ),
  ).rejects.toThrow("response size");
  expect(cancel).toHaveBeenCalledOnce();
  expect(fetchImpl).toHaveBeenCalledOnce();
});

it("accepts metadata-only large fixtures and rejects fixture bodies in that metadata contract", async () => {
  const file = {
    path: "fixtures/large-input.geojson",
    bytes: 8 * 1024 * 1024,
    sha256: "f".repeat(64),
    role: "fixture",
    readOnly: true,
  };
  const fetchImpl = vi
    .fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ ...identity, files: [], readOnlyFiles: [file] })))
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ ...identity, files: [], readOnlyFiles: [{ ...file, content: "fixture body" }] })),
    ) as typeof fetch;
  const client = new LocalProcessEditor({ ...options, fetchImpl });
  expect((await client.project()).readOnlyFiles).toEqual([file]);
  await expect(client.project()).rejects.toThrow("read-only file metadata");
});
