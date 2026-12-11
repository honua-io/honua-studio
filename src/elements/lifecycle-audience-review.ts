import type { CatalogDataset } from "../client/studio-client.js";
import { runtimeMcpBaseUrl } from "../runtime-config.js";
import { ANONYMOUS_AUDIENCE, checkAnonymousMapAccess, loadSourceCatalog } from "./lifecycle-audience-access.js";
import {
  type AudienceReview,
  audienceAllowsPublish,
  audienceAllowsPublishAnyway,
  renderAudienceReviewContinuingHtml,
  renderAudienceReviewHtml,
} from "./lifecycle-publication-review.js";
import type { AuthSession } from "./types.js";

export interface AudienceReviewHost {
  /** The Layer catalog the host supplied, if any. */
  sourceCatalog(): readonly CatalogDataset[] | undefined;
  auth(): AuthSession | undefined;
  /** A check finished; the notice should be redrawn. */
  reviewed(): void;
  /** The person chose, or stopped choosing, to publish despite the notice. */
  decisionChanged(): void;
  /** The person chose to fix the Layers before publishing. */
  fixLayers(): void;
}

/** The signed-out-visitor Layer check shown while a public publication waits for confirmation. */
export class PublicationAudienceReview {
  readonly #host: AudienceReviewHost;
  #review: AudienceReview | undefined;
  #token = 0;
  #continueDespiteUnreadableLayers = false;
  /** The catalog loaded for the signed-in person when the host supplies none; dropped when the person or item changes. */
  #loadedCatalog: readonly CatalogDataset[] | undefined;

  public constructor(host: AudienceReviewHost) {
    this.#host = host;
  }

  public forgetLoadedCatalog(): void {
    this.#loadedCatalog = undefined;
  }

  public clear(): void {
    this.#token++;
    this.#continueDespiteUnreadableLayers = false;
    this.#review = undefined;
  }

  /** Checks the Map's Layers when the audience is signed-out visitors; clears the review for any other audience. */
  public start(visibility: string | undefined, mapBody: unknown): void {
    if (visibility !== ANONYMOUS_AUDIENCE) {
      this.clear();
      return;
    }
    const token = ++this.#token;
    this.#continueDespiteUnreadableLayers = false;
    this.#review = { status: "checking" };
    void this.#check(token, mapBody);
  }

  public allowsPublish(): boolean {
    return this.#continueDespiteUnreadableLayers
      ? audienceAllowsPublishAnyway(this.#review)
      : audienceAllowsPublish(this.#review);
  }

  public html(): string {
    return this.#continueDespiteUnreadableLayers
      ? renderAudienceReviewContinuingHtml(this.#review)
      : renderAudienceReviewHtml(this.#review);
  }

  public bindListeners(root: ShadowRoot, signal: AbortSignal | undefined): void {
    const continueAnyway = root.querySelector<HTMLInputElement>('[data-testid="lifecycle-audience-continue"]');
    continueAnyway?.addEventListener(
      "change",
      () => {
        this.#continueDespiteUnreadableLayers = continueAnyway.checked;
        this.#host.decisionChanged();
      },
      { signal },
    );
    root
      .querySelector('[data-testid="lifecycle-audience-fix"]')
      ?.addEventListener("click", () => this.#host.fixLayers(), { signal });
  }

  async #check(token: number, mapBody: unknown): Promise<void> {
    const review: AudienceReview = {
      status: "checked",
      ...(await checkAnonymousMapAccess(mapBody, {
        loadCatalog: () => this.#catalog(),
        baseUrl: runtimeMcpBaseUrl(),
      })),
    };
    if (token !== this.#token) return;
    this.#review = review;
    this.#host.reviewed();
  }

  async #catalog(): Promise<readonly CatalogDataset[]> {
    const supplied = this.#host.sourceCatalog();
    if (supplied) return supplied;
    const auth = this.#host.auth();
    const catalog = this.#loadedCatalog ?? (await loadSourceCatalog(auth));
    if (auth === this.#host.auth()) this.#loadedCatalog = catalog;
    return catalog;
  }
}
