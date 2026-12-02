import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const requested = process.env.WORKERS_TEST_ORIGIN;
assert.ok(requested, 'Set WORKERS_TEST_ORIGIN to the deployed HTTPS origin');
const url = new URL(requested);
assert.equal(url.protocol, 'https:');
assert.equal(requested, url.origin);
const result = spawnSync(process.execPath, ['--test', '--test-name-pattern=AC-026|AC-028|AC-037',
  'tests/workers.test.js', 'tests/workers-observability.test.js'], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
