import type {
  StudioContentVersion,
  StudioPackageDraft,
  StudioPublicationIntent,
  StudioVersionComparison,
} from "../lifecycle/lifecycle-types.js";
import { escapeHtml } from "./lifecycle-confirm-view.js";

/** The two versions picked for comparison. */
export interface VersionComparisonSelection {
  readonly leftId: string | undefined;
  readonly rightId: string | undefined;
}

function shortHash(hash: string): string {
  return hash.length > 12 ? `${hash.slice(0, 12)}…` : hash;
}

export function renderDraftSectionHtml(draft: StudioPackageDraft | undefined): string {
  if (!draft) {
    return `<p class="lifecycle-empty" data-testid="lifecycle-no-draft">No draft open. Start over from a version below, or open a draft from the content browser.</p>`;
  }
  const validation = draft.validation ?? { status: "not-validated", diagnostics: [] };
  return `
      <div class="lifecycle-section" data-testid="lifecycle-draft-status">
        <h3>Draft: ${escapeHtml(draft.packageKey)}</h3>
        <p class="lifecycle-row-meta">
          <span class="hn-badge" data-testid="lifecycle-panel-generation">generation ${draft.generation}</span>
          <span class="hn-badge hn-badge--status" data-testid="lifecycle-panel-validation-status">${escapeHtml(validation.status)}</span>
        </p>
        ${
          validation.diagnostics && validation.diagnostics.length > 0
            ? `<ul class="lifecycle-table" data-testid="lifecycle-validation-diagnostics">${validation.diagnostics
                .map(
                  (diagnostic) =>
                    `<li class="lifecycle-row"><span>${escapeHtml(diagnostic.severity)}: ${escapeHtml(diagnostic.message)}</span></li>`,
                )
                .join("")}</ul>`
            : ""
        }
        <div class="lifecycle-actions">
          <button type="button" class="hn-btn hn-btn--sm" data-testid="lifecycle-panel-edit-style">Edit map style</button>
          <button type="button" class="hn-btn hn-btn--sm" data-testid="lifecycle-panel-validate">Validate</button>
          <button type="button" class="hn-btn hn-btn--sm" data-testid="lifecycle-panel-save-version">Save as version</button>
        </div>
        <slot name="style-editor"></slot>
      </div>
    `;
}

export function renderVersionsSectionHtml(
  versions: readonly StudioContentVersion[],
  selection: VersionComparisonSelection,
): string {
  if (versions.length === 0) {
    return `<p class="lifecycle-empty" data-testid="lifecycle-versions-empty">No immutable versions yet.</p>`;
  }
  const rows = versions
    .map(
      (version) => `
          <li class="lifecycle-row" data-testid="lifecycle-version-row" data-version-id="${escapeHtml(version.versionId)}">
            <div class="lifecycle-row-main">
              <span class="lifecycle-row-title">v${version.versionNumber} · ${escapeHtml(shortHash(version.contentHash))}</span>
              <span class="lifecycle-row-meta hn-muted">
                <span class="hn-badge hn-badge--status">${escapeHtml(version.validation.status)}</span>
                <span>${escapeHtml(version.createdAt)}</span>
              </span>
            </div>
            <div class="lifecycle-actions">
              <label><input type="radio" name="compare-left" data-testid="lifecycle-compare-left" value="${escapeHtml(version.versionId)}" ${selection.leftId === version.versionId ? "checked" : ""}/> left</label>
              <label><input type="radio" name="compare-right" data-testid="lifecycle-compare-right" value="${escapeHtml(version.versionId)}" ${selection.rightId === version.versionId ? "checked" : ""}/> right</label>
              <button type="button" class="hn-btn hn-btn--sm" data-testid="lifecycle-version-reopen" data-version-id="${escapeHtml(version.versionId)}">Start over from version ${version.versionNumber}</button>
              <button type="button" class="hn-btn hn-btn--sm" data-testid="lifecycle-version-publish" data-version-id="${escapeHtml(version.versionId)}">Publish…</button>
              <button type="button" class="hn-btn hn-btn--sm" data-testid="lifecycle-version-rollback" data-version-id="${escapeHtml(version.versionId)}">Roll back…</button>
            </div>
          </li>
        `,
    )
    .join("");
  return `
      <div class="lifecycle-section" data-testid="lifecycle-versions-section">
        <h3>Versions</h3>
        <ul class="lifecycle-table" data-testid="lifecycle-versions-list">${rows}</ul>
        <button type="button" class="hn-btn hn-btn--sm" data-testid="lifecycle-compare-button" ${
          selection.leftId && selection.rightId && selection.leftId !== selection.rightId ? "" : "disabled"
        }>Compare selected</button>
      </div>
    `;
}

export function renderComparisonSectionHtml(comparison: StudioVersionComparison | undefined): string {
  if (!comparison) return "";
  const c = comparison;
  const fields: ReadonlyArray<readonly [name: string, equal: boolean]> = [
    ["content hash", c.contentEqual],
    ["dependencies", c.dependenciesEqual],
    ["validation", c.validationEqual],
    ["provenance", c.provenanceEqual],
  ];
  const items = fields
    .map(
      ([name, equal]) =>
        `<li class="lifecycle-diff-item" data-equal="${equal}">${name}: ${equal ? "same" : "different"}</li>`,
    )
    .join("\n          ");
  return `
      <div class="lifecycle-section" data-testid="lifecycle-comparison">
        <h3>Comparison</h3>
        <ul class="lifecycle-diff-grid">
          ${items}
        </ul>
        ${
          c.changes.length > 0
            ? `<p data-testid="lifecycle-comparison-changes">Changed: ${c.changes.map(escapeHtml).join(", ")}</p>`
            : `<p data-testid="lifecycle-comparison-changes">No differences.</p>`
        }
      </div>
    `;
}

/** The assistant's proposed publication intent on the loaded draft; informational only, it publishes nothing. */
export function renderPendingPublicationBannerHtml(
  intent: StudioPublicationIntent,
  latestVersion: StudioContentVersion | undefined,
): string {
  return `
      <div class="lifecycle-banner" data-testid="lifecycle-pending-publication-banner">
        <span class="lifecycle-banner-title">Publication proposed — human confirmation required</span>
        <ul class="lifecycle-diff-grid" data-testid="lifecycle-pending-intent">
          ${intent.route ? `<li>route: ${escapeHtml(intent.route)}</li>` : ""}
          ${intent.visibility ? `<li>visibility: ${escapeHtml(intent.visibility)}</li>` : ""}
          ${intent.embed !== undefined ? `<li>embed: ${intent.embed}</li>` : ""}
          ${(intent as { note?: string }).note ? `<li>note: ${escapeHtml(String((intent as { note?: string }).note))}</li>` : ""}
        </ul>
        <p class="hn-muted">
          This intent was proposed by the assistant. Nothing has been published — review and, if you agree, save a
          version (if needed) and confirm publish below.
        </p>
        ${
          latestVersion
            ? `<button type="button" class="hn-btn hn-btn--sm" data-testid="lifecycle-review-publish" data-version-id="${escapeHtml(latestVersion.versionId)}">Review &amp; publish latest version</button>`
            : `<p class="hn-muted" data-testid="lifecycle-review-publish-blocked">Save this draft as a version before it can be published.</p>`
        }
      </div>
    `;
}
