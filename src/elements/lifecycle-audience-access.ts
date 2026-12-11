import { type CatalogDataset, StudioClient, type TokenSource } from "../client/studio-client.js";
import type { CompositionLayer } from "../composition/model.js";
import { readCompositionBody } from "../lifecycle/composition-draft-store.js";
import {
  type CompositionSourceDescriptor,
  isCompositionSourceResolution,
  resolveCompositionSource,
} from "../map/source-resolution.js";
import { runtimeMcpBaseUrl, runtimeServerBaseUrl } from "../runtime-config.js";

/** The audience whose read access Studio can check before publishing: a signed-out visitor. */
export const ANONYMOUS_AUDIENCE = "public";

const DENIED_STATUSES = new Set([401, 403]);
const DENIED_SERVICE_ERROR_CODES = new Set([401, 403, 498, 499]);

export interface AudienceAccessReport {
  /** Layer titles the server refuses to a signed-out reader. */
  readonly unreadable: readonly string[];
  /** Layer titles whose source could not be resolved or reached, so their access is unknown. */
  readonly unchecked: readonly string[];
}

export interface AudienceAccessOptions {
  readonly catalog: readonly CompositionSourceDescriptor[];
  readonly baseUrl: string;
  readonly fetchAnonymously?: (url: string) => Promise<Response>;
}

export interface MapAudienceAccessOptions extends Omit<AudienceAccessOptions, "catalog"> {
  readonly loadCatalog: () => Promise<readonly CompositionSourceDescriptor[]>;
}

const UNREADABLE_MAP_BODY = "the saved Map's Layers (its contents could not be read)";

/** Asks the server, as a signed-out reader, for one feature of each Layer, so its own access policy decides. */
export async function checkAnonymousLayerAccess(
  layers: readonly CompositionLayer[],
  options: AudienceAccessOptions,
): Promise<AudienceAccessReport> {
  const fetchAnonymously = options.fetchAnonymously ?? defaultAnonymousFetch;
  const verdicts = await Promise.all(
    layers.map(async (layer) => ({
      title: layer.title ?? layer.sourceId,
      verdict: await layerVerdict(layer, options, fetchAnonymously),
    })),
  );
  const titlesWith = (verdict: LayerVerdict) =>
    verdicts.filter((entry) => entry.verdict === verdict).map((entry) => entry.title);
  return { unreadable: titlesWith("denied"), unchecked: titlesWith("unknown") };
}

type LayerVerdict = "readable" | "denied" | "unknown";

async function layerVerdict(
  layer: CompositionLayer,
  options: AudienceAccessOptions,
  fetchAnonymously: (url: string) => Promise<Response>,
): Promise<LayerVerdict> {
  const resolution = resolveCompositionSource(layer, {
    catalog: options.catalog,
    baseUrl: options.baseUrl,
    featureLimit: 1,
  });
  if (!isCompositionSourceResolution(resolution)) return "unknown";
  const featureUrl = resolution.source.data;
  if (resolution.binding?.protocol === "pmtiles" || typeof featureUrl !== "string") return "readable";
  try {
    const response = await fetchAnonymously(new URL(featureUrl, globalThis.location?.href).href);
    if (DENIED_STATUSES.has(response.status)) return "denied";
    if (!response.ok || response.redirected || !isJson(response)) return "unknown";
    const body = (await response.json().catch(() => undefined)) as { error?: { code?: unknown } } | undefined;
    if (body === undefined) return "unknown";
    return DENIED_SERVICE_ERROR_CODES.has(Number(body?.error?.code)) ? "denied" : "readable";
  } catch {
    return "unknown";
  }
}

function isJson(response: Response): boolean {
  return /\bjson\b/i.test(response.headers.get("content-type") ?? "");
}

/** Never follows redirects: a sign-in page answering for a refused Layer must not read as access. */
function defaultAnonymousFetch(url: string): Promise<Response> {
  return fetch(url, {
    credentials: "omit",
    cache: "no-store",
    redirect: "manual",
    headers: { Accept: "application/json" },
  });
}

/** Checks the Layers of a saved Map body; any Layer that cannot be checked is reported as unchecked, never as readable. */
export async function checkAnonymousMapAccess(
  body: unknown,
  options: MapAudienceAccessOptions,
): Promise<AudienceAccessReport> {
  let layers: readonly CompositionLayer[];
  try {
    layers = readCompositionBody(body).layers;
  } catch {
    return { unreadable: [], unchecked: [UNREADABLE_MAP_BODY] };
  }
  if (layers.length === 0) return { unreadable: [], unchecked: [] };
  let catalog: readonly CompositionSourceDescriptor[];
  try {
    catalog = await options.loadCatalog();
  } catch {
    return { unreadable: [], unchecked: layers.map((layer) => layer.title ?? layer.sourceId) };
  }
  return checkAnonymousLayerAccess(layers, { ...options, catalog });
}

/** The Layer catalog the signed-in person can read, for resolving a Map's Layers to their sources. */
export function loadSourceCatalog(auth: TokenSource | undefined): Promise<readonly CatalogDataset[]> {
  return new StudioClient(runtimeServerBaseUrl(), auth, runtimeMcpBaseUrl()).listCatalog();
}
