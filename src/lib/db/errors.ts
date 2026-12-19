export interface MySqlErrorDetails {
  code?: string;
  errno?: number;
  sqlState?: string;
  message: string;
}

/**
 * Unwrap DrizzleQueryError / mysql2 error chains to inspect MySQL error codes safely.
 */
export function extractMySqlError(err: unknown): MySqlErrorDetails {
  let current: unknown = err;
  let fallbackMessage = 'An unexpected database error occurred.';

  for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth++) {
    const record = current as Record<string, unknown>;
    const message =
      typeof record.sqlMessage === 'string'
        ? record.sqlMessage
        : typeof record.message === 'string'
          ? record.message
          : undefined;

    if (depth === 0 && message) {
      fallbackMessage = message;
    }

    const code = typeof record.code === 'string' ? record.code : undefined;
    const errno = typeof record.errno === 'number' ? record.errno : undefined;
    const sqlState = typeof record.sqlState === 'string' ? record.sqlState : undefined;

    if (code || errno !== undefined) {
      return {
        code,
        errno,
        sqlState,
        message: message || fallbackMessage,
      };
    }

    current = record.cause;
  }

  return {
    message: err instanceof Error ? err.message : fallbackMessage,
  };
}

/**
 * Detect MySQL duplicate unique-key violations (ER_DUP_ENTRY / errno 1062).
 */
export function isDuplicateKeyError(err: unknown): boolean {
  const info = extractMySqlError(err);
  return info.code === 'ER_DUP_ENTRY' || info.errno === 1062;
}

/**
 * Detect MySQL parent-row delete/update restriction (ER_ROW_IS_REFERENCED_2 / errno 1451).
 */
export function isForeignKeyDeleteRestrictedError(err: unknown): boolean {
  const info = extractMySqlError(err);
  return (
    info.code === 'ER_ROW_IS_REFERENCED_2' ||
    info.code === 'ER_ROW_IS_REFERENCED' ||
    info.errno === 1451 ||
    info.errno === 1217
  );
}

/**
 * Detect MySQL missing referenced parent row (ER_NO_REFERENCED_ROW_2 / errno 1452).
 */
export function isForeignKeyMissingParentError(err: unknown): boolean {
  const info = extractMySqlError(err);
  return (
    info.code === 'ER_NO_REFERENCED_ROW_2' ||
    info.code === 'ER_NO_REFERENCED_ROW' ||
    info.errno === 1452 ||
    info.errno === 1216
  );
}

/**
 * Detect any MySQL foreign-key constraint violation (parent missing or child restricted).
 */
export function isForeignKeyConstraintError(err: unknown): boolean {
  return isForeignKeyDeleteRestrictedError(err) || isForeignKeyMissingParentError(err);
}

/**
 * Detect MySQL CHECK constraint violation (ER_CHECK_CONSTRAINT_VIOLATED / errno 3819).
 */
export function isCheckConstraintViolationError(err: unknown): boolean {
  const info = extractMySqlError(err);
  return info.code === 'ER_CHECK_CONSTRAINT_VIOLATED' || info.errno === 3819;
}

/**
 * Extract a concise, safe database error message without leaking raw SQL queries.
 */
export function getDatabaseErrorMessage(
  err: unknown,
  fallback = 'Database operation failed.'
): string {
  const info = extractMySqlError(err);
  return info.message || fallback;
}
