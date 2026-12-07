import {
  IMPORT_LOAD_MODES,
  IMPORT_TARGET_EXISTS_CODE,
  type ImportLoadMode,
  type ImportedProcessDataset,
  type LocalProcessEditor,
  type LocalProjectIdentity,
  type LocalReadOnlyFile,
  type LocalRunReceipt,
  type LocalSourceFile,
  type ProcessImportReceipt,
  type PublishedProcessLayer,
} from "../gp/custom-process-editor.js";
import { HonuaStudioElementBase } from "./base-element.js";

const LOAD_MODE_LABELS: Readonly<Record<ImportLoadMode, string>> = {
  CreateOnly: "Create new table",
  Append: "Append to existing table",
  Replace: "Replace existing table",
};

/** Separate Python/.NET source/fixture lane. Every run is a local sandbox snapshot. */
export class HonuaStudioCustomProcessesElement extends HonuaStudioElementBase {
  #client: LocalProcessEditor | undefined;
  #project: LocalProjectIdentity | undefined;
  #pendingAction: Promise<void> = Promise.resolve();
  public get client(): LocalProcessEditor | undefined {
    return this.#client;
  }
  public set client(client: LocalProcessEditor | undefined) {
    if (client === this.#client) return;
    this.#stopImportPolling();
    this.#import = undefined;
    this.#client = client;
    this.#project = undefined;
    this.#files = [];
    this.#readOnlyFiles = [];
    this.#selected = undefined;
    this.#content = "";
    this.#receipt = undefined;
    this.#dataset = undefined;
    this.#layer = undefined;
    this.#selectedArtifact = undefined;
    this.#loadMode = "CreateOnly";
    this.#values = {};
    if (this.isConnected) this.render();
  }
  public async prepareEditorTask(): Promise<{ projectId: string; revision: number; sourceDigest: string }> {
    await this.#pendingAction;
    if (!this.#project || !this.client || this.#dirty())
      throw new Error("Load the actual project and save source before capturing a turn.");
    const client = this.client;
    const project = this.#project;
    const observed = await client.identity();
    this.#assertClient(client);
    if (this.#dirty() || !this.#matches(observed, project))
      throw new Error("The actual project changed; refresh it before capturing a turn.");
    return { projectId: observed.projectId, revision: observed.revision, sourceDigest: observed.sourceDigest };
  }
  public async attachEditorTask(reference: {
    projectId: string;
    revision: number;
    sourceDigest: string;
  }): Promise<boolean> {
    await this.#pendingAction;
    if (!this.client || this.#dirty()) return false;
    const client = this.client;
    const text = this.#content;
    const project = await client.project();
    if (client !== this.client || this.#dirty() || this.#content !== text || !this.#matches(project, reference))
      return false;
    this.#project = project;
    this.#files = project.files;
    this.#readOnlyFiles = project.readOnlyFiles ?? [];
    this.#selected = this.#files.find((file) => file.path === this.#selected?.path) ?? this.#files[0];
    this.#content = this.#selected?.content ?? "";
    this.#announceTask();
    this.render();
    return true;
  }
  public async refreshEditorTask(): Promise<boolean> {
    await this.#pendingAction;
    if (!this.client || !this.#project) return false;
    const client = this.client;
    const observed = await client.identity();
    if (client !== this.client || !observed.binding) return false;
    if (this.#dirty()) {
      if (!this.#matches(this.#project, observed)) {
        this.#message =
          "Project source changed outside this editor. Unsaved text is preserved; review the current revision before saving or running.";
        this.render();
      }
      return false;
    }
    return this.attachEditorTask(observed);
  }
  #assertClient(client: LocalProcessEditor): void {
    if (client !== this.client) throw new Error("The local process session changed.");
  }
  #matches(
    left: { projectId: string; revision: number; sourceDigest: string },
    right: { projectId: string; revision: number; sourceDigest: string },
  ): boolean {
    return (
      left.projectId === right.projectId && left.revision === right.revision && left.sourceDigest === right.sourceDigest
    );
  }
  #dirty(): boolean {
    return Boolean(this.#selected && this.#content !== this.#selected.content);
  }
  #announceTask(): void {
    const project = this.#project;
    this.dispatchEvent(
      new CustomEvent("honua-local-process-task-change", {
        bubbles: true,
        composed: true,
        detail:
          project && !this.#dirty()
            ? { projectId: project.projectId, revision: project.revision, sourceDigest: project.sourceDigest }
            : undefined,
      }),
    );
  }
  #files: readonly LocalSourceFile[] = [];
  #readOnlyFiles: readonly LocalReadOnlyFile[] = [];
  #selected: LocalSourceFile | undefined;
  #content = "";
  #receipt: LocalRunReceipt | undefined;
  #dataset: ImportedProcessDataset | undefined;
  #import: ProcessImportReceipt | undefined;
  #importTimer: ReturnType<typeof setTimeout> | undefined;
  #importPolls = 0;
  #layer: PublishedProcessLayer | undefined;
  #selectedArtifact: string | undefined;
  #loadMode: ImportLoadMode = "CreateOnly";
  #message = "Connect the local sandbox bridge to edit Python or .NET projects.";
  #busy = false;
  #values: Record<string, string> = {};
  protected onConnect(): void {
    this.render();
  }
  protected onDisconnect(): void {
    this.#stopImportPolling();
  }
  #stopImportPolling(): void {
    clearTimeout(this.#importTimer);
    this.#importTimer = undefined;
    this.#importPolls = 0;
  }
  #acceptImport(receipt: ProcessImportReceipt): void {
    this.#import = receipt;
    this.#dataset = receipt.status === "completed" ? receipt.dataset : undefined;
    this.#layer = undefined;
    this.#message = `Import ${receipt.status}${receipt.jobId || receipt.uploadId ? ` (${receipt.jobId ?? receipt.uploadId})` : ""}.\n${receipt.message ?? ""}${receipt.dataset ? `\n${JSON.stringify(receipt.dataset, null, 2)}` : ""}`;
  }
  render(): void {
    clearTimeout(this.#importTimer);
    this.#importTimer = undefined;
    const root = this.shadowRoot;
    if (!root) return;
    root.innerHTML = `<style>:host{display:block;padding:1rem;font:14px system-ui}textarea{display:block;box-sizing:border-box;width:100%;min-height:18rem;font:13px monospace}button,input,select{margin:.4rem}pre{white-space:pre-wrap}details{margin:.5rem 0}li{overflow-wrap:anywhere}label{display:block}</style><h2>Custom Python / .NET</h2><p>Source and fixture bytes are frozen for each run. Restore, build and execution stay in the isolated container. Open the project in your IDE for breakpoints.</p><button data-action="load">Load project</button><details data-read-only><summary>Read-only project files</summary><ul aria-label="Read-only project files"></ul></details><select aria-label="Source file"></select><textarea aria-label="Process source" spellcheck="false"></textarea><button data-action="save">Save source</button><button data-action="run">Run immutable snapshot</button><button data-action="refresh">Refresh run</button><button data-action="cancel">Cancel run</button><label>Output artifact<select data-artifact></select></label><label>Dataset table<input data-field="table" /></label><label>Load mode<select data-load-mode aria-label="Load mode"></select></label><button data-action="import">Import artifact as dataset</button><div data-target-exists role="alert" hidden><p>Target table already exists. Choose Append to add rows, Replace to overwrite its rows, or enter a different table name.</p><button data-action="import-append">Append to existing table</button><button data-action="import-replace">Replace existing table</button></div><button data-action="resume-import">Resume saved import</button><button data-action="cancel-import">Cancel import</button><label>Managed database connection ID<input data-field="connection" /></label><label>Service name<input data-field="service" /></label><label>Layer title<input data-field="layer" /></label><button data-action="publish">Publish imported dataset</button><button data-action="map">Add published layer to map</button><pre role="status"></pre>`;
    const readOnly = root.querySelector<HTMLDetailsElement>("[data-read-only]")!;
    readOnly.hidden = this.#readOnlyFiles.length === 0;
    readOnly.querySelector("summary")!.textContent = `Read-only project files (${this.#readOnlyFiles.length})`;
    for (const file of this.#readOnlyFiles) {
      const row = document.createElement("li");
      row.textContent = `${file.role === "fixture" ? "Fixture input" : "Source file"}: ${file.path}; ${file.bytes} bytes; SHA-256 ${file.sha256}. Read-only.`;
      readOnly.querySelector("ul")!.append(row);
    }
    const files = root.querySelector<HTMLSelectElement>('select[aria-label="Source file"]')!;
    for (const file of this.#files) {
      const option = document.createElement("option");
      option.value = file.path;
      option.textContent = file.path;
      option.selected = file.path === this.#selected?.path;
      files.append(option);
    }
    files.addEventListener("change", () => {
      if (this.#selected && this.#content !== this.#selected.content) {
        this.#message = "Save the current source before changing files.";
        this.render();
        return;
      }
      this.#selected = this.#files.find((file) => file.path === files.value);
      this.#content = this.#selected?.content ?? "";
      this.render();
    });
    const editor = root.querySelector("textarea")!;
    editor.value = this.#content;
    editor.addEventListener("input", () => {
      this.#content = editor.value;
      this.#announceTask();
    });
    const artifacts = this.#bindImportControls(root);
    for (const button of root.querySelectorAll<HTMLButtonElement>("button")) {
      const action = button.dataset.action!;
      button.addEventListener("click", () => {
        this.#pendingAction = this.#action(action, artifacts.value);
      });
    }
    this.#paintControls();
    this.#scheduleImportPolling();
  }
  #bindImportControls(root: ShadowRoot): HTMLSelectElement {
    const artifacts = root.querySelector<HTMLSelectElement>("[data-artifact]")!;
    const availableArtifacts = this.#receipt?.artifacts ?? [];
    if (!availableArtifacts.some((item) => item.path === this.#selectedArtifact)) {
      this.#selectedArtifact = availableArtifacts[0]?.path;
    }
    for (const artifact of availableArtifacts) {
      const option = document.createElement("option");
      option.value = artifact.path;
      option.textContent = artifact.path;
      option.selected = artifact.path === this.#selectedArtifact;
      artifacts.append(option);
    }
    artifacts.addEventListener("change", () => {
      this.#selectedArtifact = artifacts.value;
    });
    const loadModeSelect = root.querySelector<HTMLSelectElement>("[data-load-mode]")!;
    for (const mode of IMPORT_LOAD_MODES) {
      const option = document.createElement("option");
      option.value = mode;
      option.textContent = LOAD_MODE_LABELS[mode];
      option.selected = mode === this.#loadMode;
      loadModeSelect.append(option);
    }
    loadModeSelect.addEventListener("change", () => {
      if (IMPORT_LOAD_MODES.includes(loadModeSelect.value as ImportLoadMode)) {
        this.#loadMode = loadModeSelect.value as ImportLoadMode;
      }
    });
    for (const input of root.querySelectorAll<HTMLInputElement>("input")) {
      input.value = this.#values[input.dataset.field!] ?? "";
      input.addEventListener("input", () => {
        this.#values[input.dataset.field!] = input.value;
        if (input.dataset.field === "table" && this.#hasTargetExistsConflict()) {
          this.#import = undefined;
          this.#paintControls();
        }
      });
    }
    return artifacts;
  }
  #hasTargetExistsConflict(): boolean {
    return this.#import?.status === "failed" && this.#import.code === IMPORT_TARGET_EXISTS_CODE;
  }
  #paintControls(): void {
    const root = this.shadowRoot;
    if (!root) return;
    root.querySelector("pre")!.textContent = this.#message;
    const targetExists = this.#hasTargetExistsConflict();
    const conflictBox = root.querySelector<HTMLElement>("[data-target-exists]");
    if (conflictBox) conflictBox.hidden = !targetExists;
    for (const button of root.querySelectorAll<HTMLButtonElement>("button")) {
      const action = button.dataset.action!;
      button.disabled =
        !this.client ||
        this.#busy ||
        (action === "save" && !this.#selected) ||
        (["refresh", "cancel"].includes(action) && !this.#receipt) ||
        (action === "import" &&
          (this.#receipt?.status !== "succeeded" || ["pending", "unknown"].includes(this.#import?.status ?? ""))) ||
        (["import-append", "import-replace"].includes(action) &&
          (this.#receipt?.status !== "succeeded" || !targetExists)) ||
        (action === "cancel-import" &&
          (this.#import?.status !== "pending" || this.#import.cancellationRequested === true)) ||
        (action === "publish" && !this.#dataset) ||
        (action === "map" && !this.#layer);
    }
  }
  #scheduleImportPolling(): void {
    clearTimeout(this.#importTimer);
    this.#importTimer = undefined;
    if (this.isConnected && this.#import?.status === "pending" && this.#importPolls > 0) {
      const client = this.client;
      this.#importTimer = setTimeout(() => {
        if (client !== this.client || !this.isConnected) return;
        if (this.#busy) {
          this.#scheduleImportPolling();
          return;
        }
        this.#importPolls--;
        this.#pendingAction = this.#action("refresh-import", "");
      }, 1000);
    }
  }
  async #action(action: string, artifact: string): Promise<void> {
    const client = this.client;
    if (!client || this.#busy) return;
    this.#busy = true;
    try {
      if (action === "load") {
        if (this.#dirty()) throw new Error("Save the current source before loading another project.");
        await client.bind();
        this.#assertClient(client);
        const project = await client.project();
        this.#assertClient(client);
        this.#project = project;
        this.#files = project.files;
        this.#readOnlyFiles = project.readOnlyFiles ?? [];
        this.#selected = this.#files[0];
        this.#content = this.#selected?.content ?? "";
        this.#message = `Immutable image: ${project.image}\nIDE project: ${project.ideHandoff?.workspace ?? "Use the paired project in your IDE"}`;
        this.#announceTask();
      }
      if (action === "save" && this.#selected) {
        const content = this.#content;
        const saved = await client.save(this.#selected, content, this.#project);
        this.#assertClient(client);
        this.#selected = { ...this.#selected, content, sha256: saved.sha256 };
        if (this.#project)
          this.#project = { ...this.#project, revision: saved.revision, sourceDigest: saved.sourceDigest };
        this.#files = this.#files.map((file) => (file.path === saved.path ? this.#selected! : file));
        this.#message = "Source saved. Run a fresh snapshot to test the correction.";
        this.#announceTask();
      }
      if (action === "run") {
        if (this.#selected && this.#content !== this.#selected.content)
          throw new Error("Save source changes before running an immutable snapshot.");
        this.#import = undefined;
        this.#dataset = undefined;
        this.#layer = undefined;
        const receipt = await client.run(this.#project);
        this.#assertClient(client);
        this.#receipt = receipt;
        this.#message = JSON.stringify(this.#receipt, null, 2);
      }
      if (action === "refresh" && this.#receipt) {
        const receipt = await client.status(this.#receipt.runId);
        this.#assertClient(client);
        this.#receipt = receipt;
        this.#message = JSON.stringify(this.#receipt, null, 2);
      }
      if (action === "cancel" && this.#receipt) {
        const receipt = await client.cancel(this.#receipt.runId);
        this.#assertClient(client);
        this.#receipt = receipt;
        this.#message = JSON.stringify(this.#receipt, null, 2);
      }
      if ((action === "import" || action === "import-append" || action === "import-replace") && this.#receipt) {
        const loadMode: ImportLoadMode =
          action === "import-append" ? "Append" : action === "import-replace" ? "Replace" : this.#loadMode;
        this.#loadMode = loadMode;
        this.#dataset = undefined;
        this.#layer = undefined;
        const imported = await client.importArtifact(this.#receipt, artifact, {
          tableName: this.#values.table ?? "",
          loadMode,
        });
        this.#assertClient(client);
        this.#acceptImport(imported);
        this.#importPolls = 20;
      }
      if (action === "resume-import" || action === "refresh-import" || action === "cancel-import") {
        const imported = await (action === "cancel-import" ? client.cancelImport() : client.resumeImport());
        this.#assertClient(client);
        if (imported) this.#acceptImport(imported);
        else this.#message = "No saved import exists for this owner, environment and workspace.";
        if (action !== "refresh-import") this.#importPolls = 20;
      }
      if (action === "publish" && this.#dataset) {
        const layer = await client.publishDataset(
          this.#dataset,
          this.#values.connection ?? "",
          this.#values.service ?? "",
          this.#values.layer ?? "",
        );
        this.#assertClient(client);
        this.#layer = layer;
        this.#message = JSON.stringify(this.#layer, null, 2);
      }
      if (action === "map" && this.#layer)
        this.dispatchEvent(
          new CustomEvent("honua-processes-layer-ready", {
            bubbles: true,
            composed: true,
            detail: { layer: this.#layer, dataset: this.#dataset, run: this.#receipt },
          }),
        );
    } catch (error) {
      this.#importPolls = 0;
      this.#message = error instanceof Error ? error.message : String(error);
    } finally {
      this.#busy = false;
      if (action === "refresh-import") {
        this.#paintControls();
        this.#scheduleImportPolling();
      } else this.render();
    }
  }
}
