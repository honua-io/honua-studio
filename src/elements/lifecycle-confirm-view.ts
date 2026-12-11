import type {
  StudioPackageFamily,
  StudioPublicationIntent,
  StudioRollbackPointer,
} from "../lifecycle/lifecycle-types.js";

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

export type PendingConfirm =
  | { readonly kind: "publish"; readonly versionId: string; readonly intent: StudioPublicationIntent | undefined }
  | { readonly kind: "rollback"; readonly targetVersionId: string; readonly pointer: StudioRollbackPointer }
  | { readonly kind: "delete"; readonly family: StudioPackageFamily };

export interface ConfirmDialogCopy {
  readonly title: string;
  readonly warning: string;
  readonly submitLabel: string;
}

export function confirmDialogCopy(pending: PendingConfirm, expectedKey: string): ConfirmDialogCopy {
  if (pending.kind === "publish") {
    return {
      title: `Confirm publish of version ${pending.versionId}`,
      warning: "This action is irreversible except by a further rollback.",
      submitLabel: "Confirm publish",
    };
  }
  if (pending.kind === "rollback") {
    return {
      title: `Confirm rollback (${pending.pointer}) to version ${pending.targetVersionId}`,
      warning: "This action is irreversible except by a further rollback.",
      submitLabel: "Confirm rollback",
    };
  }
  return {
    title: `Confirm delete of ${pending.family} ${expectedKey}`,
    warning: `This permanently deletes the ${pending.family}, its drafts, and its saved versions.`,
    submitLabel: "Confirm delete",
  };
}

export function renderDeleteSectionHtml(family: StudioPackageFamily): string {
  const escaped = escapeHtml(family);
  return `
      <div class="lifecycle-section" data-testid="lifecycle-danger-section">
        <h3>Delete ${escaped}</h3>
        <p class="hn-muted">Permanently removes this ${escaped}, its drafts, and its saved versions.</p>
        <div class="lifecycle-actions">
          <button type="button" class="hn-btn hn-btn--sm" data-testid="lifecycle-delete-item">Delete ${escaped}…</button>
        </div>
      </div>
    `;
}
