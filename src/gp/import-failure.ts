export interface ImportRowError {
  readonly code: string;
  readonly message: string;
  /** JSON Pointer to the rejected record, such as `/features/3`. */
  readonly path?: string;
  readonly field?: string;
}
export interface ImportFailure {
  readonly code?: string;
  readonly message: string;
  readonly errors: readonly ImportRowError[];
  readonly warnings: readonly string[];
}

const WARNING_CODE = "import.warning";
const FALLBACK_MESSAGE = "The server reported that the import failed.";
const IMPORT_CODE_PREFIX = "import.";
const REQUEST_TIMEOUT = 408;

type Fields = Record<string, unknown>;

function text(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function entries(value: unknown): Fields[] {
  return Array.isArray(value) ? value.filter((item): item is Fields => typeof item === "object" && item !== null) : [];
}

interface ReportedRow {
  readonly code: unknown;
  readonly message: unknown;
  readonly path: unknown;
  readonly field: unknown;
}

function rowError(row: ReportedRow): ImportRowError | undefined {
  const reason = text(row.message);
  if (!reason) return undefined;
  const pointer = text(row.path);
  const fieldName = text(row.field);
  return {
    code: text(row.code) ?? "import.row_failed",
    message: reason,
    ...(pointer ? { path: pointer } : {}),
    ...(fieldName ? { field: fieldName } : {}),
  };
}

function present<T>(value: T | undefined): value is T {
  return value !== undefined;
}

/** An RFC 7807 problem: per-row issues and the import's warnings share its `errors` list. */
function fromProblem(problem: Fields): ImportFailure {
  const listed = entries(problem.errors);
  return {
    code: text(problem.code),
    message: text(problem.detail) ?? text(problem.title) ?? FALLBACK_MESSAGE,
    errors: listed
      .filter((item) => item.code !== WARNING_CODE)
      .map((item) => rowError({ code: item.code, message: item.message, path: item.path, field: item.fieldId }))
      .filter(present),
    warnings: listed
      .filter((item) => item.code === WARNING_CODE)
      .map((item) => text(item.message))
      .filter(present),
  };
}

/** An import result body with `success: false`, as servers answered before failed imports became problems. */
function fromResult(result: Fields): ImportFailure {
  return {
    code: text(result.errorCode),
    message: text(result.errorMessage) ?? FALLBACK_MESSAGE,
    errors: entries(result.validationErrors)
      .map((issue) =>
        rowError({
          code: issue.code,
          message: issue.message,
          path: Number.isInteger(issue.featureIndex) ? `/features/${issue.featureIndex}` : undefined,
          field: issue.field,
        }),
      )
      .filter(present),
    warnings: Array.isArray(result.warnings) ? result.warnings.map(text).filter(present) : [],
  };
}

function fieldsOf(body: unknown): Fields | undefined {
  return typeof body === "object" && body !== null ? (body as Fields) : undefined;
}

export function failedImportResult(body: unknown): ImportFailure | undefined {
  const fields = fieldsOf(body);
  return fields?.success === false ? fromResult(fields) : undefined;
}

function importProblem(body: unknown): ImportFailure | undefined {
  const fields = fieldsOf(body);
  return fields && typeof fields.status === "number" && (text(fields.detail) || text(fields.title))
    ? fromProblem(fields)
    : undefined;
}

async function bodyOf(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function isClientRefusal(status: number): boolean {
  return status >= 400 && status < 500 && status !== REQUEST_TIMEOUT;
}

/**
 * Reads a refused import. Returns undefined when the outcome is unknown: a timeout, or a 5xx whose
 * body is not an import problem (a gateway's own problem included), may follow an accepted upload.
 */
export async function refusedImport(response: Response): Promise<ImportFailure | undefined> {
  const body = await bodyOf(response);
  const failure = importProblem(body) ?? failedImportResult(body);
  if (isClientRefusal(response.status))
    return failure ?? { message: `The server refused the import (HTTP ${response.status}).`, errors: [], warnings: [] };
  return failure?.code?.startsWith(IMPORT_CODE_PREFIX) ? failure : undefined;
}

export function describeImportFailure(failure: ImportFailure): string {
  const rows = failure.errors.map(
    (error) => `${[error.path, error.field].filter(Boolean).join(" ") || error.code}: ${error.message}`,
  );
  const warnings = failure.warnings.map((warning) => `Warning: ${warning}`);
  return [failure.message, ...rows, ...warnings].join("\n");
}
