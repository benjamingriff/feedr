import pg from 'pg';

// Messages, stacks and arbitrary error names can include input or credentials.
export function errorKind(error: unknown): string {
  if (error instanceof pg.DatabaseError && error.code && /^[A-Z0-9]{5}$/.test(error.code)) return error.code;
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
    if (['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT', 'EAI_AGAIN'].includes(error.code)) return error.code;
  }
  if (error instanceof TypeError) return 'TypeError';
  if (error instanceof SyntaxError) return 'SyntaxError';
  if (error instanceof RangeError) return 'RangeError';
  return 'Error';
}
