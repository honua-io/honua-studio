import type { StudioLifecycleClient } from "../lifecycle/lifecycle-client.js";
import type { StudioContentItemPublicationBadge } from "../lifecycle/lifecycle-types.js";
import type { AudienceAccessReport } from "./lifecycle-audience-access.js";
import { escapeHtml } from "./lifecycle-confirm-view.js";

export type AudienceReview = { readonly status: "checking" } | ({ readonly status: "checked" } & AudienceAccessReport);

/** Where a published Map can be opened, and the route it was published under. */
export interface PublishedMapLink {
  readonly route: string;
  readonly href?: string;
}

/** The publication currently serving `versionId`, if the content item reports one. */
export async function currentPublication(
  client: Pick<StudioLifecycleClient, "listContentItems">,
  itemId: string,
  versionId: string,
  contentKey: string | undefined,
): Promise<StudioContentItemPublicationBadge | undefined> {
  if (typeof client.listContentItems !== "function") return undefined;
  const { items } = await client.listContentItems(contentKey ? { q: contentKey } : {});
  const item = items.find((candidate) => candidate.itemId === itemId);
  return item?.publishedVersionId === versionId ? item.publication : undefined;
}

/** A server URL safe to link: same-origin absolute path or http(s). */
function isLinkableUrl(url: string | undefined): url is string {
  if (!url) return false;
  if (url.startsWith("/")) return !url.startsWith("//") && !url.startsWith("/\\");
  return /^https?:\/\//i.test(url);
}

/** The viewer link for `route` under the host's published-Map base, else the server's own publication URL. */
export function publishedMapLink(route: string, viewerBase: string | null, publicationUrl?: string): PublishedMapLink {
  if (!viewerBase) return { route, ...(isLinkableUrl(publicationUrl) ? { href: publicationUrl } : {}) };
  const key = route.replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/");
  return { route, href: `${viewerBase.replace(/\/+$/, "")}/${key}` };
}

export function renderPublishedLinkHtml(link: PublishedMapLink | undefined): string {
  if (!link) return "";
  const target = link.href
    ? `<a href="${escapeHtml(link.href)}" target="_blank" rel="noopener" data-testid="lifecycle-published-link">${escapeHtml(link.route)}</a>
       <button type="button" class="hn-btn hn-btn--sm" data-testid="lifecycle-published-copy">Copy link</button>`
    : `<code data-testid="lifecycle-published-route">${escapeHtml(link.route)}</code>`;
  return `<p class="lifecycle-section" data-testid="lifecycle-published">Published Map: ${target}</p>`;
}

/** The content item summary reports the route of the serving publication but not its visibility. */
export function renderCurrentPublicationHtml(publication: StudioContentItemPublicationBadge): string {
  return `
    <p data-testid="lifecycle-publication-current">
      This saved version is already published at <code>${escapeHtml(publication.routePath)}</code>.
      Publishing again replaces that publication with the route and visibility below.
    </p>
  `;
}

/** The Layer access notice while the person has not chosen to publish anyway. */
export function renderAudienceReviewHtml(review: AudienceReview | undefined): string {
  return renderAudienceNotice(review, "");
}

/** The Layer access notice after the person chose to publish anyway. */
export function renderAudienceReviewContinuingHtml(review: AudienceReview | undefined): string {
  return renderAudienceNotice(review, "checked");
}

function renderAudienceNotice(review: AudienceReview | undefined, continueAttribute: "" | "checked"): string {
  if (!review) return "";
  if (review.status === "checking") {
    return `<p class="hn-muted" data-testid="lifecycle-audience-checking">Checking which Layers a signed-out visitor can read…</p>`;
  }
  if (!needsDecision(review)) return "";
  const list = (titles: readonly string[]) =>
    `<ul>${titles.map((title) => `<li>${escapeHtml(title)}</li>`).join("")}</ul>`;
  const unreadable = review.unreadable.length
    ? `<div data-testid="lifecycle-audience-unreadable">
        <p>Signed-out visitors cannot read these Layers, so the public Map will show without them:</p>
        ${list(review.unreadable)}
      </div>`
    : "";
  const unchecked = review.unchecked.length
    ? `<div data-testid="lifecycle-audience-unchecked">
        <p>Studio could not check whether signed-out visitors can read:</p>
        ${list(review.unchecked)}
      </div>`
    : "";
  return `
    <div class="hn-error" role="alert">
      ${unreadable}
      ${unchecked}
      <p>Make those Layers public in Console, or remove them from the Map, then publish.</p>
      <div class="lifecycle-actions">
        <button type="button" class="hn-btn hn-btn--sm" data-testid="lifecycle-audience-fix">Fix Layers first</button>
        <label><input type="checkbox" data-testid="lifecycle-audience-continue" ${continueAttribute} /> Publish anyway</label>
      </div>
    </div>
  `;
}

function needsDecision(review: AudienceReview & { readonly status: "checked" }): boolean {
  return review.unreadable.length > 0 || review.unchecked.length > 0;
}

/** A public publication may proceed once every Layer was checked and found readable. */
export function audienceAllowsPublish(review: AudienceReview | undefined): boolean {
  if (!review) return true;
  return review.status === "checked" && !needsDecision(review);
}

/** After the person chose to publish anyway, only a check still in progress holds the publication. */
export function audienceAllowsPublishAnyway(review: AudienceReview | undefined): boolean {
  return review?.status !== "checking";
}

/** Copies the published Map's absolute link; resolves to the message to show, or is undefined without a clipboard. */
export function copyPublishedLink(href: string): Promise<string> | undefined {
  return navigator.clipboard?.writeText(new URL(href, location.href).href).then(
    () => "Link copied.",
    () => "The link could not be copied; copy it from the page.",
  );
}
