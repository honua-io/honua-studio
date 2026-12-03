import type { HonuaMapDocumentSourceBinding } from "@honua/sdk-js/runtime";
/**
 * Typed wrappers over `McpClient.callTool` for 18 `honua_studio_*` tools
 * (honua-server#3002; `gh pr diff 3016` in honua-server — draft lifecycle:
 * create/get/update/validate/preview, composition mutation: add/remove
 * layer, set layer style, set layer visibility, set view, add/remove widget,
 * and propose_publication). One method per tool, each returning the tool's
 * plain JSON result — no lifecycle logic lives here, it all runs
 * server-side (AD-8: composition state IS the server draft).
 *
 * Field shapes mirror the server's DTOs exactly (`StudioMcpModels.cs`):
 * `styleRef` is a flat string binding (not this app's
 * `CompositionStyleRef` object) and the composed `view` carries an optional
 * `crs` this app's `CompositionView` does not — `tool-bridge.ts` owns
 * translating between the two, this module only owns the wire shapes.
 *
 * @module
 */
import { readStudioApprovalPending } from "../lifecycle/approval-pending.js";
import { StudioLifecycleApprovalPendingError } from "../lifecycle/lifecycle-errors.js";
import { isRecord } from "../shared/is-record.js";
import type { CompositionStyleDefinition, MapStyleDocument } from "../styles/map-style-edit.js";
import type { McpClient } from "./client.js";
import { McpToolError } from "./errors.js";
import type { McpToolsCallResult } from "./protocol.js";

// Wire shapes (mirror StudioMcpModels.cs / StudioCompositionBody)

export type StudioPackageFamilyWire =
  | "query"
  | "analysis"
  | "map"
  | "dashboard"
  | "report"
  | "form"
  | "app"
  | "workflow"
  | "gp"
  | "etl";

export interface StudioMcpLayerInput {
  readonly id: string;
  readonly sourceId?: string;
  readonly type?: string;
  readonly title?: string;
  readonly visible?: boolean;
  readonly styleRef?: string;
  readonly metadata?: Record<string, unknown>;
}

export interface StudioMcpViewInput {
  readonly bbox?: readonly [number, number, number, number];
  readonly center?: readonly [number, number];
  readonly zoom?: number;
  readonly pitch?: number;
  readonly bearing?: number;
  readonly crs?: string;
}

export interface StudioMcpWidgetInput {
  readonly id: string;
  readonly kind: string;
  readonly title?: string;
  readonly sourceId?: string;
  readonly config?: Record<string, unknown>;
}

/** ADR-0031's control entry, as honua-server#3196 models it (`StudioCompositionControl`). Same shape as the widget entry, deliberately. */
export interface StudioMcpControlInput {
  readonly id: string;
  readonly kind: string;
  readonly title?: string;
  readonly sourceId?: string;
  readonly config?: Record<string, unknown>;
}

/** ADR-0030's binding, as honua-server#3175 models it (`StudioInteraction`). */
export interface StudioMcpInteractionInput {
  readonly id: string;
  readonly on: { readonly ref: string; readonly event: string };
  readonly do: { readonly ref: string; readonly verb: string; readonly args?: Record<string, unknown> };
  readonly disabled?: boolean;
}

export interface StudioCompositionBodyWire {
  readonly sourceBindings?: readonly HonuaMapDocumentSourceBinding[];
  readonly styleRefs?: readonly CompositionStyleDefinition[];
  readonly mapSpec?: MapStyleDocument;
  readonly layers: readonly StudioMcpLayerInput[];
  readonly view: StudioMcpViewInput;
  readonly widgets: readonly StudioMcpWidgetInput[];
  /**
   * Optional, and **nullable rather than empty-by-default** on the server
   * side: honua-server#3175/#3196 keep both blocks unset until something
   * writes one, so an unrelated edit does not stamp `"controls": []` into
   * every stored package. This client mirrors that by omitting the key
   * entirely when the composition holds none.
   */
  readonly controls?: readonly StudioMcpControlInput[];
  readonly interactions?: readonly StudioMcpInteractionInput[];
}

/** Mirrors `StudioPackageDraft` restricted to the fields this app reads (matches `composition/history.ts`'s `CompositionDraft`). */
export interface StudioMcpDraft {
  readonly draftId: string;
  readonly itemId?: string;
  readonly packageKey: string;
  readonly workspaceId?: string;
  readonly ownerId?: string;
  readonly generation: number;
  readonly envelope: {
    readonly family: StudioPackageFamilyWire;
    readonly schemaVersion: string;
    readonly format?: string;
    readonly body?: StudioCompositionBodyWire | Record<string, unknown>;
  };
}

export interface StudioMcpValidationSummary {
  readonly isValid: boolean;
  readonly diagnostics?: readonly unknown[];
  readonly [key: string]: unknown;
}

export interface StudioMcpPreviewPlan {
  readonly [key: string]: unknown;
}

export interface CreateStudioDraftInput {
  readonly packageKey: string;
  readonly family: StudioPackageFamilyWire;
  readonly schemaVersion: string;
  readonly workspaceId?: string;
  readonly ownerId?: string;
  readonly body?: unknown;
  readonly itemId?: string;
  readonly baseVersionId?: string;
}

export interface UpdateStudioDraftInput {
  readonly draftId: string;
  readonly generation: number;
  readonly packageKey: string;
  readonly schemaVersion: string;
  readonly format?: string;
  readonly workspaceId?: string;
  readonly ownerId?: string;
  readonly body?: unknown;
}

export interface AddStudioLayerInput {
  readonly draftId: string;
  readonly generation: number;
  readonly layer: StudioMcpLayerInput;
  readonly beforeId?: string;
}

export interface RemoveStudioLayerInput {
  readonly draftId: string;
  readonly generation: number;
  readonly layerId: string;
}

export interface SetStudioLayerStyleInput {
  readonly draftId: string;
  readonly generation: number;
  readonly layerId: string;
  readonly styleRef?: string;
}

/**
 * `honua_studio_set_layer_visibility` (honua-server#3199, landed in
 * honua-server PR #3207). All four fields are required and the tool's schema
 * is `additionalProperties: false`, so this shape is exact, not a subset: a
 * stale `generation` comes back `failed_precondition`, an id no layer in the
 * draft carries comes back `not_found`.
 */
export interface SetStudioLayerVisibilityInput {
  readonly draftId: string;
  readonly generation: number;
  readonly layerId: string;
  readonly visible: boolean;
}

export interface SetStudioViewInput {
  readonly draftId: string;
  readonly generation: number;
  readonly view: StudioMcpViewInput;
}

export interface AddStudioWidgetInput {
  readonly draftId: string;
  readonly generation: number;
  readonly widget: StudioMcpWidgetInput;
}

export interface RemoveStudioWidgetInput {
  readonly draftId: string;
  readonly generation: number;
  readonly widgetId: string;
}

export interface AddStudioControlInput {
  readonly draftId: string;
  readonly generation: number;
  readonly control: StudioMcpControlInput;
}

export interface RemoveStudioControlInput {
  readonly draftId: string;
  readonly generation: number;
  readonly controlId: string;
  readonly cascadeInteractions?: boolean;
}

export interface BindStudioInteractionInput {
  readonly draftId: string;
  readonly generation: number;
  readonly interaction: StudioMcpInteractionInput;
}

export interface RemoveStudioInteractionInput {
  readonly draftId: string;
  readonly generation: number;
  readonly interactionId: string;
}

/** Canonical immutable-version proposal. The tool does not accept a draft, a decision, or a URL. */
export interface ProposeStudioPublicationInput {
  readonly itemId: string;
  readonly versionId: string;
  readonly contentHash: string;
  readonly route: string;
  readonly visibility: string;
  readonly note?: string;
}

interface StudioPublicationReceipt {
  readonly operationInstanceId: string;
  readonly auditId: string;
  readonly correlationId: string;
  readonly idempotencyIdentity: string;
  readonly message: string;
}

/** The server's configured policy determines whether publication completes or needs approval. */
export type ProposeStudioPublicationOutput = StudioPublicationReceipt &
  (
    | {
        readonly status: "Published";
        readonly humanConfirmationRequired: false;
        readonly shareUrl: string;
        readonly proposalId?: never;
        readonly proposalUri?: never;
      }
    | {
        readonly status: "AwaitingApproval";
        readonly humanConfirmationRequired: true;
        readonly proposalId: string;
        readonly proposalUri: string;
        readonly shareUrl?: never;
      }
  );

/** The tool name published in `tools/list` for every `honua_studio_*` tool. */
export const STUDIO_MCP_TOOL_NAMES = [
  "honua_studio_create_draft",
  "honua_studio_get_draft",
  "honua_studio_update_draft",
  "honua_studio_validate_draft",
  "honua_studio_preview_draft",
  "honua_studio_add_layer",
  "honua_studio_remove_layer",
  "honua_studio_set_layer_style",
  "honua_studio_set_map_style",
  "honua_studio_set_layer_visibility",
  "honua_studio_set_view",
  "honua_studio_add_widget",
  "honua_studio_remove_widget",
  "honua_studio_add_control",
  "honua_studio_remove_control",
  "honua_studio_bind_interaction",
  "honua_studio_remove_interaction",
  "honua_studio_propose_publication",
] as const;

export type StudioMcpToolName = (typeof STUDIO_MCP_TOOL_NAMES)[number];

function structured<T>(result: McpToolsCallResult): T {
  if (result.structuredContent !== undefined) return result.structuredContent as T;
  const text = result.content?.find((block) => block.type === "text")?.text;
  if (text !== undefined) return JSON.parse(text) as T;
  throw new Error("MCP tool call succeeded but returned no structuredContent or text content to parse.");
}

/**
 * Validates an already-decoded draft payload from any draft-returning
 * `honua_studio_*` tool or `StudioAgentSession` event. Throws
 * {@link StudioLifecycleApprovalPendingError} for `RequiresApproval` receipts
 * and rejects non-completed operations or incomplete draft envelopes so no
 * caller treats a pending receipt as a completed draft.
 */
export function parseStudioDraftValue(value: unknown): StudioMcpDraft {
  if (!isRecord(value)) throw new Error("The server returned no completed map draft.");
  if ("operation" in value) {
    const pending = readStudioApprovalPending(value.operation);
    if (pending) throw new StudioLifecycleApprovalPendingError(pending);
    const status = isRecord(value.operation) ? value.operation.status : undefined;
    // OperationHandleStatus.Completed is 1 in the server contract.
    if (![1, "Completed", "completed"].includes(status as string | number)) {
      throw new Error("The map operation has not completed; no draft was applied.");
    }
  }
  if (
    typeof value.draftId !== "string" ||
    !value.draftId.trim() ||
    typeof value.packageKey !== "string" ||
    !value.packageKey.trim() ||
    !Number.isSafeInteger(value.generation) ||
    (value.generation as number) < 0 ||
    !isRecord(value.envelope) ||
    typeof value.envelope.family !== "string" ||
    typeof value.envelope.schemaVersion !== "string"
  )
    throw new Error("The server returned an incomplete map draft.");
  return value as unknown as StudioMcpDraft;
}

/**
 * Parses a raw `tools/call` result from ANY of the draft-returning
 * `honua_studio_*` tools (create/update/add-layer/remove-layer/…) into a
 * {@link StudioMcpDraft}. Exported for `../mcp/orchestrator.ts`'s generic,
 * bridge-driven dispatch path, which calls `McpClient.callTool` directly
 * (by a tool name resolved at runtime) rather than through one of this
 * class's named methods.
 */
export function parseStudioDraftResult(result: McpToolsCallResult): StudioMcpDraft {
  return parseStudioDraftValue(structured<unknown>(result));
}

/**
 * Calls a draft-returning `honua_studio_*` tool. honua-server answers a held
 * create with an operation receipt, but a held edit to an existing draft with
 * an `approvalRequired` refusal that names only the proposal. Reading that
 * proposal's operation makes both the same approval hold, so a retry never
 * raises a second proposal. An unreadable proposal keeps the original refusal.
 */
export async function callStudioDraftTool(
  client: McpClient,
  name: string,
  args: Record<string, unknown>,
): Promise<StudioMcpDraft> {
  let result: McpToolsCallResult;
  try {
    result = await client.callTool(name, args);
  } catch (error) {
    throw (await heldEditFromRefusal(client, error)) ?? error;
  }
  return parseStudioDraftResult(result);
}

const PROPOSAL_ID = /^[A-Za-z0-9_-]{1,200}$/;

function refusedProposalId(error: unknown): string | undefined {
  if (!(error instanceof McpToolError) || !isRecord(error.data) || error.data.approvalRequired !== true)
    return undefined;
  const proposalId = error.data.proposalId;
  return typeof proposalId === "string" && PROPOSAL_ID.test(proposalId) ? proposalId : undefined;
}

async function readProposal(client: McpClient, proposalId: string): Promise<unknown> {
  try {
    const read = await client.readResource(`honua://proposals/${proposalId}`);
    return JSON.parse(read.contents?.[0]?.text ?? "null");
  } catch {
    return undefined;
  }
}

async function heldEditFromRefusal(
  client: McpClient,
  error: unknown,
): Promise<StudioLifecycleApprovalPendingError | undefined> {
  const proposalId = refusedProposalId(error);
  if (!proposalId) return undefined;
  const proposal = await readProposal(client, proposalId);
  if (!isRecord(proposal) || proposal.proposalId !== proposalId || proposal.status !== "AwaitingApproval")
    return undefined;
  const pending = readStudioApprovalPending({ ...proposal, status: "RequiresApproval" });
  return pending ? new StudioLifecycleApprovalPendingError(pending) : undefined;
}

/**
 * Typed convenience layer over {@link McpClient.callTool} for the 18
 * `honua_studio_*` tools. Every method is a thin `callTool(name, args)` plus
 * response parsing (`structuredContent`, falling back to the first text
 * block as JSON — the tool success side of the same shape
 * `client.ts`'s `parseToolError` reads on the failure side).
 */
export class StudioMcpToolClient {
  public constructor(private readonly client: McpClient) {}

  public async createDraft(input: CreateStudioDraftInput): Promise<StudioMcpDraft> {
    return callStudioDraftTool(this.client, "honua_studio_create_draft", { ...input });
  }

  public async getDraft(draftId: string): Promise<StudioMcpDraft> {
    return callStudioDraftTool(this.client, "honua_studio_get_draft", { draftId });
  }

  public async updateDraft(input: UpdateStudioDraftInput): Promise<StudioMcpDraft> {
    return callStudioDraftTool(this.client, "honua_studio_update_draft", { ...input });
  }

  public async validateDraft(draftId: string): Promise<StudioMcpValidationSummary> {
    const result = await this.client.callTool("honua_studio_validate_draft", { draftId });
    return structured<StudioMcpValidationSummary>(result);
  }

  public async previewDraft(draftId: string): Promise<StudioMcpPreviewPlan> {
    const result = await this.client.callTool("honua_studio_preview_draft", { draftId });
    return structured<StudioMcpPreviewPlan>(result);
  }

  public async addLayer(input: AddStudioLayerInput): Promise<StudioMcpDraft> {
    return callStudioDraftTool(this.client, "honua_studio_add_layer", { ...input });
  }

  public async removeLayer(input: RemoveStudioLayerInput): Promise<StudioMcpDraft> {
    return callStudioDraftTool(this.client, "honua_studio_remove_layer", { ...input });
  }

  public async setMapStyle(input: {
    readonly draftId: string;
    readonly generation: number;
    readonly mapSpec: MapStyleDocument;
  }): Promise<StudioMcpDraft> {
    return callStudioDraftTool(this.client, "honua_studio_set_map_style", { ...input });
  }

  public async setLayerStyle(input: SetStudioLayerStyleInput): Promise<StudioMcpDraft> {
    return callStudioDraftTool(this.client, "honua_studio_set_layer_style", { ...input });
  }

  /** `honua_studio_set_layer_visibility` — the durable half of a TOC toggle. `visible` is part of the server's `StudioCompositionLayer`, so this is what makes a toggle survive a draft sync. */
  public async setLayerVisibility(input: SetStudioLayerVisibilityInput): Promise<StudioMcpDraft> {
    return callStudioDraftTool(this.client, "honua_studio_set_layer_visibility", { ...input });
  }

  public async setView(input: SetStudioViewInput): Promise<StudioMcpDraft> {
    return callStudioDraftTool(this.client, "honua_studio_set_view", { ...input });
  }

  public async addWidget(input: AddStudioWidgetInput): Promise<StudioMcpDraft> {
    return callStudioDraftTool(this.client, "honua_studio_add_widget", { ...input });
  }

  public async removeWidget(input: RemoveStudioWidgetInput): Promise<StudioMcpDraft> {
    return callStudioDraftTool(this.client, "honua_studio_remove_widget", { ...input });
  }

  public async addControl(input: AddStudioControlInput): Promise<StudioMcpDraft> {
    return callStudioDraftTool(this.client, "honua_studio_add_control", { ...input });
  }

  public async removeControl(input: RemoveStudioControlInput): Promise<StudioMcpDraft> {
    return callStudioDraftTool(this.client, "honua_studio_remove_control", { ...input });
  }

  public async bindInteraction(input: BindStudioInteractionInput): Promise<StudioMcpDraft> {
    return callStudioDraftTool(this.client, "honua_studio_bind_interaction", { ...input });
  }

  public async removeInteraction(input: RemoveStudioInteractionInput): Promise<StudioMcpDraft> {
    return callStudioDraftTool(this.client, "honua_studio_remove_interaction", { ...input });
  }

  public async proposePublication(input: ProposeStudioPublicationInput): Promise<ProposeStudioPublicationOutput> {
    const result = await this.client.callTool("honua_studio_propose_publication", { ...input });
    return structured<ProposeStudioPublicationOutput>(result);
  }
}
