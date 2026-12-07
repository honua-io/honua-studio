import {
  ArtifactImportTracker,
  IMPORT_LOAD_MODES,
  IMPORT_TARGET_EXISTS_CODE,
  type ImportLoadMode,
  type ProcessImportReceipt,
  importedDataset,
} from "./artifact-import.js";
import type { ArtifactImportSource, ImportAuthority, ImportedProcessDataset } from "./artifact-import.js";
import { describeImportFailure, failedImportResult, refusedImport } from "./import-failure.js";
export { IMPORT_LOAD_MODES, IMPORT_TARGET_EXISTS_CODE } from "./artifact-import.js";
export type { ImportLoadMode, ImportedProcessDataset, ProcessImportReceipt } from "./artifact-import.js";
export interface ArtifactImportTarget {
  readonly tableName: string;
  readonly loadMode?: ImportLoadMode;
}

interface NormalizedImportTarget {
  readonly tableName: string;
  readonly loadMode: ImportLoadMode;
}

function normalizeImportTarget(target: string | ArtifactImportTarget): NormalizedImportTarget {
  const tableName = typeof target === "string" ? target : target.tableName;
  const loadMode = typeof target === "string" ? "CreateOnly" : (target.loadMode ?? "CreateOnly");
  if (!IMPORT_LOAD_MODES.includes(loadMode)) {
    throw new Error("LoadMode must be CreateOnly, Append or Replace.");
  }
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(tableName)) {
    throw new Error(
      "Enter a dataset table name using letters, numbers and underscores, starting with a letter or underscore.",
    );
  }
  return { tableName, loadMode };
}

function buildImportForm(
  uploadId: string,
  content: ArrayBuffer,
  metadata: { readonly fileName: string; readonly tableName: string; readonly loadMode: ImportLoadMode },
): FormData {
  const form = new FormData();
  form.set("UploadId", uploadId);
  form.set("File", new Blob([content]), metadata.fileName);
  form.set("TableName", metadata.tableName);
  form.set("LoadMode", metadata.loadMode);
  return form;
}
export interface LocalSourceFile {
  readonly path: string;
  readonly content: string;
  readonly sha256: string;
}
export interface LocalProjectIdentity {
  readonly projectId: string;
  readonly revision: number;
  readonly sourceDigest: string;
  readonly image: string;
  readonly binding: {
    readonly ownerActorId: string;
    readonly tenantId: string | null;
    readonly environmentId: string;
    readonly workspaceId: string;
  } | null;
}
export interface LocalReadOnlyFile {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly role: "fixture" | "source";
  readonly readOnly: true;
}
export interface LocalProject extends LocalProjectIdentity {
  readonly files: readonly LocalSourceFile[];
  readonly readOnlyFiles?: readonly LocalReadOnlyFile[];
  readonly ideHandoff?: { readonly kind: string; readonly workspace: string };
}
export interface LocalSnapshot {
  readonly projectId: string;
  readonly snapshotId: string;
  readonly snapshotDigest: string;
  readonly image: string;
  readonly revision: number;
}
export interface LocalRunReceipt {
  readonly projectId: string;
  readonly snapshotId: string;
  readonly image: string;
  readonly runId: string;
  readonly status: "queued" | "running" | "unknown" | "succeeded" | "failed" | "cancelled" | "timed-out";
  readonly snapshotDigest: string;
  readonly diagnostics?: string;
  readonly cancellationRequested?: boolean;
  readonly artifacts?: readonly { readonly path: string; readonly bytes: number; readonly sha256: string }[];
}
class LocalProcessRequestError extends Error {
  constructor(readonly status: number) {
    super(
      status === 409
        ? "Project changed or a run is active; observe its actual state before retrying."
        : `Processes returned ${status}.`,
    );
  }
}
interface UploadAttempt {
  readonly imports: ArtifactImportTracker;
  readonly upload: ImportAuthority;
  readonly source: ArtifactImportSource;
  readonly form: FormData;
}
type UploadAnswer = {
  success?: boolean;
  tableName?: string;
  physicalTableName?: string;
  schema?: string;
  jobId?: string;
};
function dataOf<T>(value: unknown): T {
  const envelope = value as { data?: T };
  return (envelope.data ?? value) as T;
}
export interface PublishedProcessLayer {
  readonly layerId: number;
  readonly serviceName: string;
  readonly [key: string]: unknown;
}

/** Separate custom-code lane: filesystem edits + sandbox fixtures, followed by ordinary server import. */
export class LocalProcessEditor {
  #identity: LocalProjectIdentity | undefined;
  constructor(
    private readonly options: {
      readonly csrfToken: string;
      readonly principalId?: string;
      readonly environmentId: string;
      readonly workspaceId: () => string;
      readonly commandStorage?: Pick<Storage, "getItem" | "setItem">;
      /** Effective file-byte capacity supplied by the authenticated host transport. */
      readonly maxArtifactUploadBytes?: number;
      readonly fetchImpl?: typeof fetch;
    },
  ) {}
  async #fetch(path: string, init?: RequestInit): Promise<Response> {
    const response = await this.#send(path, init);
    if (!response.ok) throw new LocalProcessRequestError(response.status);
    return response;
  }
  async #send(path: string, init?: RequestInit): Promise<Response> {
    const workspaceId = this.options.workspaceId();
    if (
      !workspaceId ||
      workspaceId !== workspaceId.trim() ||
      workspaceId.length > 256 ||
      [...workspaceId].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
    )
      throw new Error("An actual workspace is required.");
    const headers = new Headers(init?.headers);
    headers.set("X-Honua-Workspace", workspaceId);
    headers.set("X-Honua-Environment", this.options.environmentId);
    if (this.options.principalId) headers.set("X-Honua-Session-Partition", this.options.principalId);
    if ((init?.method ?? "GET") !== "GET") headers.set("X-CSRF-Token", this.options.csrfToken);
    const response = await (this.options.fetchImpl ?? fetch)(`/api/processes/${path}`, {
      ...init,
      headers,
      credentials: "same-origin",
      redirect: "error",
    });
    if (workspaceId !== this.options.workspaceId()) throw new Error("The workspace changed during the request.");
    return response;
  }
  async #json<T>(path: string, init?: RequestInit): Promise<T> {
    return dataOf<T>(await (await this.#fetch(path, init)).json());
  }
  #observe(identity: LocalProjectIdentity, accept = true): LocalProjectIdentity {
    if (
      !/^[a-f0-9]{32}$/.test(identity.projectId) ||
      !Number.isSafeInteger(identity.revision) ||
      identity.revision < 1 ||
      !/^[a-f0-9]{64}$/.test(identity.sourceDigest) ||
      !/^sha256:[a-f0-9]{64}$/.test(identity.image) ||
      (identity.binding && identity.binding.workspaceId !== this.options.workspaceId())
    )
      throw new Error("Invalid observed local project identity.");
    if (accept) this.#identity = identity.binding ? identity : undefined;
    return identity;
  }
  async identity(): Promise<LocalProjectIdentity> {
    return this.#observe(await this.#json("local/project/identity"), false);
  }
  async bind(): Promise<LocalProjectIdentity> {
    const observed = await this.identity();
    return this.#observe(
      await this.#json("local/project/bind", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: observed.projectId }),
      }),
    );
  }
  async project(): Promise<LocalProject> {
    const project = await this.#json<LocalProject>("local/project");
    if (
      project.readOnlyFiles !== undefined &&
      (!Array.isArray(project.readOnlyFiles) ||
        project.readOnlyFiles.length > 10000 ||
        project.readOnlyFiles.some(
          (file) =>
            !file ||
            typeof file !== "object" ||
            typeof file.path !== "string" ||
            !file.path ||
            file.path.length > 4096 ||
            !Number.isSafeInteger(file.bytes) ||
            file.bytes < 0 ||
            !/^[a-f0-9]{64}$/.test(file.sha256) ||
            !["fixture", "source"].includes(file.role) ||
            file.readOnly !== true ||
            Object.hasOwn(file, "content"),
        ))
    )
      throw new Error("The project returned invalid read-only file metadata.");
    this.#observe(project);
    if (!project.binding) throw new Error("Bind the configured project before reading source.");
    return project;
  }
  async save(
    file: LocalSourceFile,
    content: string,
    expectedProject?: Pick<LocalProjectIdentity, "projectId" | "revision" | "sourceDigest">,
  ): Promise<{ path: string; sha256: string; projectId: string; revision: number; sourceDigest: string }> {
    const identity = this.#identity;
    if (!identity) throw new Error("Load a bound local project before editing.");
    this.#expectedProject(identity, expectedProject);
    const saved = await this.#json<{
      path: string;
      sha256: string;
      projectId: string;
      revision: number;
      sourceDigest: string;
    }>(`local/sources/${file.path.split("/").map(encodeURIComponent).join("/")}`, {
      method: "PUT",
      headers: { "content-type": "application/json", "If-Match": file.sha256 },
      body: JSON.stringify({ projectId: identity.projectId, expectedRevision: identity.revision, content }),
    });
    if (
      saved.projectId !== identity.projectId ||
      saved.path !== file.path ||
      !/^[a-f0-9]{64}$/.test(saved.sha256) ||
      saved.revision < identity.revision
    )
      throw new Error("Source save returned no matching revision receipt.");
    this.#observe({ ...identity, revision: saved.revision, sourceDigest: saved.sourceDigest });
    return saved;
  }
  async run(
    expectedProject?: Pick<LocalProjectIdentity, "projectId" | "revision" | "sourceDigest">,
  ): Promise<LocalRunReceipt> {
    const identity = this.#identity;
    if (!identity?.binding) throw new Error("Load a bound local project before capturing a snapshot.");
    this.#expectedProject(identity, expectedProject);
    const storage = this.options.commandStorage ?? globalThis.localStorage;
    if (!storage) throw new Error("Durable command storage is required before submitting a local run.");
    const key = `honua.local-process.command:${this.options.environmentId}:${this.options.workspaceId()}:${identity.binding.ownerActorId}:${identity.projectId}:${identity.sourceDigest}`;
    const retained = storage.getItem(key);
    let pending: { commandId: string; snapshot: LocalSnapshot };
    if (retained && !retained.startsWith("accepted:")) {
      pending = JSON.parse(retained) as typeof pending;
      if (!/^[a-zA-Z0-9-]{1,80}$/.test(pending.commandId)) throw new Error("Invalid retained local command identity.");
      try {
        const observed = await this.#json<LocalRunReceipt>(`local/commands/${encodeURIComponent(pending.commandId)}`);
        this.#verifyRun(observed, pending.snapshot);
        if (observed.status !== "unknown")
          storage.setItem(key, `accepted:${JSON.stringify({ ...pending, run: observed })}`);
        return observed;
      } catch (error) {
        if (!(error instanceof LocalProcessRequestError) || error.status !== 404) throw error;
      }
    } else {
      const snapshot = await this.#json<LocalSnapshot>("local/snapshots", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          projectId: identity.projectId,
          expectedRevision: identity.revision,
          sourceDigest: identity.sourceDigest,
        }),
      });
      if (
        snapshot.projectId !== identity.projectId ||
        snapshot.revision !== identity.revision ||
        snapshot.snapshotDigest !== identity.sourceDigest ||
        snapshot.image !== identity.image ||
        !/^[a-f0-9]{32}$/.test(snapshot.snapshotId)
      )
        throw new Error("Server returned no matching immutable snapshot.");
      pending = { commandId: crypto.randomUUID(), snapshot };
      storage.setItem(key, JSON.stringify(pending));
    }
    if (
      pending.snapshot.projectId !== identity.projectId ||
      pending.snapshot.snapshotDigest !== identity.sourceDigest ||
      pending.snapshot.image !== identity.image
    )
      throw new Error("The retained command belongs to different source or runtime bytes.");
    const receipt = await this.#json<LocalRunReceipt>("local/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        projectId: pending.snapshot.projectId,
        snapshotId: pending.snapshot.snapshotId,
        snapshotDigest: pending.snapshot.snapshotDigest,
        commandId: pending.commandId,
      }),
    });
    this.#verifyRun(receipt, pending.snapshot);
    if (receipt.status !== "unknown") storage.setItem(key, `accepted:${JSON.stringify({ ...pending, run: receipt })}`);
    return receipt;
  }
  #expectedProject(
    identity: LocalProjectIdentity,
    expected: Pick<LocalProjectIdentity, "projectId" | "revision" | "sourceDigest"> | undefined,
  ): void {
    if (
      expected &&
      (identity.projectId !== expected.projectId ||
        identity.revision !== expected.revision ||
        identity.sourceDigest !== expected.sourceDigest)
    )
      throw new Error("The observed project changed; reload it before editing or running.");
  }
  #verifyRun(receipt: LocalRunReceipt, snapshot: LocalSnapshot): void {
    if (
      receipt.projectId !== snapshot.projectId ||
      receipt.snapshotId !== snapshot.snapshotId ||
      receipt.snapshotDigest !== snapshot.snapshotDigest ||
      receipt.image !== snapshot.image ||
      !/^[a-f0-9]{32}$/.test(receipt.runId)
    )
      throw new Error("Server returned no matching local run receipt.");
  }
  status(runId: string): Promise<LocalRunReceipt> {
    return this.#json(`local/runs/${encodeURIComponent(runId)}`);
  }
  cancel(runId: string): Promise<LocalRunReceipt> {
    return this.#json(`local/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST" });
  }

  /** File artifacts become datasets only after the normal import reports success. */
  async importArtifact(
    receipt: LocalRunReceipt,
    artifactPath: string,
    target: string | ArtifactImportTarget,
  ): Promise<ProcessImportReceipt> {
    if (receipt.status !== "succeeded") throw new Error("Only successful run artifacts may be imported.");
    const { tableName, loadMode } = normalizeImportTarget(target);
    const artifact = receipt.artifacts?.find((item) => item.path === artifactPath);
    if (!artifact || !/\.(?:geojson|json|gpkg|fgb|parquet|csv)$/i.test(artifact.path))
      throw new Error("Select a supported geospatial artifact.");
    if (!Number.isSafeInteger(artifact.bytes) || artifact.bytes < 0 || !/^[a-f0-9]{64}$/.test(artifact.sha256))
      throw new Error("The artifact receipt has no valid immutable byte size and digest.");
    const imports = this.#imports();
    const authority = imports.capture();
    const source = {
      projectId: receipt.projectId,
      snapshotDigest: receipt.snapshotDigest,
      runId: receipt.runId,
      path: artifact.path,
      sha256: artifact.sha256,
      bytes: artifact.bytes,
      tableName,
      loadMode,
    };
    const retained = await imports.reconcile(source, authority);
    if (retained) return retained;
    const unsupported = this.#capacityReceipt(artifact.bytes);
    if (unsupported) return unsupported;
    imports.assertAuthority(authority);
    const content = await this.#downloadVerifiedArtifact(receipt.runId, artifact);
    imports.assertAuthority(authority);
    const upload = imports.reserve(source, authority);
    const form = buildImportForm(imports.uploadId(upload), content, {
      fileName: artifactPath.split("/").at(-1)!,
      tableName,
      loadMode,
    });
    return this.#submitUpload({ imports, upload, source, form });
  }
  #capacityReceipt(bytes: number): ProcessImportReceipt | undefined {
    const capacity = this.options.maxArtifactUploadBytes;
    if (typeof capacity === "number" && Number.isSafeInteger(capacity) && capacity > 0 && bytes <= capacity) {
      return undefined;
    }
    return {
      status: "unsupported",
      message:
        typeof capacity === "number" && Number.isSafeInteger(capacity) && capacity > 0
          ? `This output contains ${bytes} bytes; this host accepts files up to ${capacity} bytes. A resumable import route is required. No artifact bytes were downloaded or uploaded.`
          : "This host has not declared its artifact import capacity. A verified transport or resumable import route is required before artifact bytes can be downloaded or uploaded.",
    };
  }
  async #downloadVerifiedArtifact(
    runId: string,
    artifact: { readonly path: string; readonly bytes: number; readonly sha256: string },
  ): Promise<ArrayBuffer> {
    const response = await this.#fetch(
      `local/runs/${encodeURIComponent(runId)}/artifacts/${artifact.path.split("/").map(encodeURIComponent).join("/")}`,
    );
    const content = await this.#boundedArtifact(response, artifact.bytes);
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", content)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    if (content.byteLength !== artifact.bytes || digest !== artifact.sha256)
      throw new Error("Artifact content no longer matches the immutable receipt.");
    return content;
  }
  async #submitUpload({ imports, upload, source, form }: UploadAttempt): Promise<ProcessImportReceipt> {
    let response: Response;
    let imported: UploadAnswer | undefined;
    try {
      response = await this.#send("admin/import/upload", { method: "POST", body: form });
      if (response.ok) imported = dataOf<UploadAnswer>(await response.json());
    } catch {
      // The server may have accepted the upload before its response was lost.
      // Preserve the exact attempt instead of issuing another mutation.
      return imports.uncertainUpload(upload);
    }
    if (imported?.jobId) {
      imports.assertAuthority(upload);
      return imports.start(imported.jobId, source, upload);
    }
    const failure = imported ? failedImportResult(imported) : await refusedImport(response);
    if (!imported && !failure) return imports.uncertainUpload(upload);
    imports.assertAuthority(upload);
    if (failure) {
      imports.completeSynchronous(upload);
      const { code, errors, warnings } = failure;
      return { status: "failed", message: describeImportFailure(failure), code, errors, warnings };
    }
    const dataset = imported?.success ? importedDataset(imported) : undefined;
    if (!dataset) throw new Error("Import did not return a verified dataset identity.");
    imports.completeSynchronous(upload);
    return { status: "completed", dataset };
  }
  async #boundedArtifact(response: Response, expectedBytes: number): Promise<ArrayBuffer> {
    const declared = response.headers.get("Content-Length");
    if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) !== expectedBytes)) {
      await response.body?.cancel();
      throw new Error("Artifact response size does not match its immutable receipt.");
    }
    if (!response.body) {
      if (expectedBytes === 0) return new ArrayBuffer(0);
      throw new Error("Artifact response has no readable body.");
    }
    // The host capacity and canonical receipt were checked before this bounded
    // allocation. Stop a dishonest/growing response before it can fill more.
    const content = new Uint8Array(expectedBytes);
    const reader = response.body.getReader();
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.byteLength > expectedBytes - total) {
          await reader.cancel();
          throw new Error("Artifact response exceeded its immutable byte size.");
        }
        content.set(value, total);
        total += value.byteLength;
      }
    } finally {
      reader.releaseLock();
    }
    if (total !== expectedBytes) throw new Error("Artifact response was truncated before its immutable byte size.");
    return content.buffer;
  }
  #imports(): ArtifactImportTracker {
    const storage = this.options.commandStorage ?? globalThis.localStorage;
    if (!storage || !this.options.principalId)
      throw new Error("A signed-in owner and durable import storage are required.");
    return new ArtifactImportTracker({
      storage,
      scope: () => JSON.stringify([this.options.environmentId, this.options.principalId, this.options.workspaceId()]),
      fetch: (path, init) => this.#fetch(path, init),
    });
  }
  resumeImport(signal?: AbortSignal): Promise<ProcessImportReceipt | undefined> {
    return this.#imports().resume(signal);
  }
  cancelImport(): Promise<ProcessImportReceipt | undefined> {
    return this.#imports().cancel();
  }
  /** Publishing uses the returned physical dataset identity; no layer is fabricated from a filename. */
  async publishDataset(
    dataset: ImportedProcessDataset,
    connectionId: string,
    serviceName: string,
    layerName: string,
  ): Promise<PublishedProcessLayer> {
    const layer = await this.#json<PublishedProcessLayer>(
      `admin/connections/${encodeURIComponent(connectionId)}/layers`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          schema: dataset.schema,
          table: dataset.physicalTableName,
          layerName,
          serviceName,
          enabled: true,
        }),
      },
    );
    if (!Number.isInteger(layer.layerId) || !layer.serviceName)
      throw new Error("Publication is pending or did not return a verified layer identity.");
    return layer;
  }
}
