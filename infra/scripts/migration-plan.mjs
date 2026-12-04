import { createHash } from 'node:crypto';

// A refusal of the runner itself. Its reason and fields name only a setting or a
// migration file, so the log may show them.
export class MigrationError extends Error {
  constructor(reason, fields, message) {
    super(message);
    this.reason = reason;
    this.fields = fields;
  }
}

export function planMigrations(files, history) {
  const known = new Map(history.map((row) => [row.version, row.checksum]));
  const names = new Set(files.map((file) => file.name));
  for (const row of history) {
    if (!names.has(row.version))
      throw new MigrationError(
        'applied_missing',
        { version: row.version },
        `Applied migration is missing: ${row.version}`,
      );
  }
  const latest = [...known.keys()].sort().at(-1) ?? '';
  return [...files]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((file) => {
      if (!/^\d{4}_[a-z0-9_]+\.sql$/.test(file.name))
        throw new MigrationError(
          'invalid_name',
          { version: file.name },
          `Invalid migration name: ${file.name}`,
        );
      const checksum = createHash('sha256').update(file.sql).digest('hex');
      if (known.has(file.name) && known.get(file.name) !== checksum)
        throw new MigrationError(
          'applied_changed',
          { version: file.name },
          `Applied migration changed: ${file.name}`,
        );
      if (!known.has(file.name) && file.name < latest)
        throw new MigrationError(
          'out_of_order',
          { version: file.name },
          `Out-of-order migration: ${file.name}`,
        );
      return { ...file, checksum, applied: known.has(file.name) };
    });
}

// The log line for a failed run. Error messages stay out: a connection error names
// the host and the user, a database error may quote SQL. Codes are enough to act:
// a network code (ENOTFOUND, ECONNREFUSED), a SQLSTATE (28P01 is a wrong password,
// 3D000 a missing database) together with the migration that was running.
export function describeFailure(error, version) {
  const entry = { service: 'bee-migrate', event: 'migration_failed' };
  if (error instanceof MigrationError)
    return { ...entry, reason: error.reason, ...error.fields };
  const code = typeof error?.code === 'string' ? error.code : '';
  // Only errors sent by PostgreSQL carry a severity.
  if (typeof error?.severity === 'string' && /^[0-9A-Z]{5}$/.test(code))
    return {
      ...entry,
      reason: 'database',
      sqlstate: code,
      ...(version ? { version } : {}),
    };
  if (/^E[A-Z_]+$/.test(code)) return { ...entry, reason: 'connection', code };
  const message = typeof error?.message === 'string' ? error.message : '';
  if (/timeout/i.test(message))
    return { ...entry, reason: 'connection', code: 'TIMEOUT' };
  if (/^Connection terminated/.test(message))
    return { ...entry, reason: 'connection', code: 'CLOSED' };
  return { ...entry, reason: 'unknown' };
}
