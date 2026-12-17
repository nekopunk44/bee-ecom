import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  describeFailure,
  planMigrations,
} from '../infra/scripts/migration-plan.mjs';

const first = {
  name: '0001_foundation.sql',
  sql: 'CREATE TABLE example (id int);\n',
};
const second = {
  name: '0002_catalog.sql',
  sql: 'ALTER TABLE example ADD COLUMN name text;\n',
};
test('orders new migrations and skips immutable applied migrations', () => {
  const plan = planMigrations([second, first], []);
  assert.deepEqual(
    plan.map((entry) => entry.name),
    [first.name, second.name],
  );
  const again = planMigrations(
    [first, second],
    [{ version: first.name, checksum: plan[0].checksum }],
  );
  assert.equal(again[0].applied, true);
  assert.equal(again[1].applied, false);
});
test('rejects changed or removed applied migrations', () => {
  const [migration] = planMigrations([first], []);
  const history = [{ version: first.name, checksum: migration.checksum }];
  assert.throws(
    () => planMigrations([{ ...first, sql: 'SELECT 1;' }], history),
    /changed/,
  );
  assert.throws(() => planMigrations([], history), /missing/);
});
test('rejects late insertion before applied history and invalid names', () => {
  const [migration] = planMigrations([second], []);
  assert.throws(
    () =>
      planMigrations(
        [first, second],
        [{ version: second.name, checksum: migration.checksum }],
      ),
    /Out-of-order/,
  );
  assert.throws(
    () => planMigrations([{ ...first, name: '../escape.sql' }], []),
    /Invalid/,
  );
});
test('describes a failure by codes and never by its message', () => {
  const entry = { service: 'bee-migrate', event: 'migration_failed' };
  const [migration] = planMigrations([first], []);
  const history = [{ version: first.name, checksum: migration.checksum }];
  let refused;
  try {
    planMigrations([{ ...first, sql: 'SELECT 1;' }], history);
  } catch (error) {
    refused = error;
  }
  assert.deepEqual(describeFailure(refused), {
    ...entry,
    reason: 'applied_changed',
    version: first.name,
  });

  // What pg throws: the message names the host, the user or the SQL.
  const database = Object.assign(
    new Error('password authentication failed for user "bee"'),
    { severity: 'FATAL', code: '28P01' },
  );
  assert.deepEqual(describeFailure(database, second.name), {
    ...entry,
    reason: 'database',
    sqlstate: '28P01',
    version: second.name,
  });
  const network = Object.assign(
    new Error('getaddrinfo ENOTFOUND dpg-secret-a'),
    { code: 'ENOTFOUND', hostname: 'dpg-secret-a' },
  );
  assert.deepEqual(describeFailure(network), {
    ...entry,
    reason: 'connection',
    code: 'ENOTFOUND',
  });
  assert.deepEqual(
    describeFailure(
      new Error('Connection terminated due to connection timeout'),
    ),
    { ...entry, reason: 'connection', code: 'TIMEOUT' },
  );
  assert.deepEqual(
    describeFailure(new Error('Connection terminated unexpectedly')),
    { ...entry, reason: 'connection', code: 'CLOSED' },
  );
  assert.deepEqual(describeFailure(new Error('postgres://bee:secret@host')), {
    ...entry,
    reason: 'unknown',
  });
  for (const error of [database, network])
    assert.doesNotMatch(
      JSON.stringify(describeFailure(error)),
      /secret|authentication|bee"/,
    );
});
