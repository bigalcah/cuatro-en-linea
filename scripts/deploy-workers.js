import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';

const origin = process.env.WORKERS_ORIGIN;
assert.ok(origin, 'Set WORKERS_ORIGIN to the confirmed Workers HTTPS origin');
const url = new URL(origin);
assert.equal(url.protocol, 'https:');
assert.equal(origin, url.origin);
assert.equal(process.env.WORKERS_FREE_CONFIRMED, 'true', 'Verify the destination account uses Workers Free before deployment');
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
assert.equal(execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim(), '', 'Deploy a clean, committed checkout');

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.stdout) process.stdout.write(result.stdout);
  assert.equal(result.status, 0, `${command} ${args[0]} failed`);
  return result.stdout;
}

run('npm', ['test']);
const deployment = run('npm', ['exec', '--', 'wrangler', 'deploy', '--var', `GAME_ORIGINS:${origin}`,
  '--var', `GAME_REVISION:${commit}`, '--tag', commit.slice(0, 12), '--message', `Git ${commit}`], {
  encoding: 'utf8', stdio: ['inherit', 'pipe', 'inherit'],
});
const version = /Version ID:\s*([0-9a-f-]{36})/i.exec(deployment)?.[1];
assert.ok(version, 'Wrangler did not return a deployment version ID');
run('npm', ['run', 'test:published'], { env: { ...process.env, WORKERS_TEST_ORIGIN: origin, WORKERS_TEST_REVISION: commit } });
console.log(JSON.stringify({ origin, version, commit }));
