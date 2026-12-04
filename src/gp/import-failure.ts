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
const REQUEST_TIMEOUT = 408;

type Fields = Record<string, unknown>;

function text(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function entries(value: unknown): Fields[] {
  return Array.isArray(value) ? value.filter((item): item is Fields => typeof item === "object" && item !== null) : [];
}

function rowError(code: unknown, message: unknown, path: unknown, field: unknown): ImportRowError | undefined {
  const reason = text(message);
  if (!reason) return undefined;
  const pointer = text(path);
  const fieldName = text(field);
  return {
    code: text(code) ?? "import.row_failed",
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
      .map((item) => rowError(item.code, item.message, item.path, item.fieldId))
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
        rowError(
          issue.code,
          issue.message,
          Number.isInteger(issue.featureIndex) ? `/features/${issue.featureIndex}` : undefined,
          issue.field,
        ),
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

/**
 * Reads a refused import. Returns undefined when the outcome is unknown: an answer without an import
 * problem from a gateway or timeout may follow an upload the server accepted.
 */
export async function refusedImport(response: Response): Promise<ImportFailure | undefined> {
  const body = await bodyOf(response);
  const failure = importProblem(body) ?? failedImportResult(body);
  if (failure) return failure;
  const clientError = response.status >= 400 && response.status < 500 && response.status !== REQUEST_TIMEOUT;
  return clientError
    ? { message: `The server refused the import (HTTP ${response.status}).`, errors: [], warnings: [] }
    : undefined;
}

export function describeImportFailure(failure: ImportFailure): string {
  const rows = failure.errors.map(
    (error) => `${[error.path, error.field].filter(Boolean).join(" ") || error.code}: ${error.message}`,
  );
  const warnings = failure.warnings.map((warning) => `Warning: ${warning}`);
  return [failure.message, ...rows, ...warnings].join("\n");
}
