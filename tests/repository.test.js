import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('AC-024 the product checkout includes the accepted revision in its history', () => {
  const cwd = fileURLToPath(new URL('../', import.meta.url));
  const accepted = '67d1157234f3dd2e6be6035e0deffc4f03d4e32d';
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('merge-base', '--is-ancestor', accepted, 'HEAD');
  const published = '286971496fa438a7f82e6113a61eb4aeb7fb6c34';
  git('merge-base', '--is-ancestor', published, 'HEAD');
  const files = git('ls-tree', '-r', '--name-only', published).split('\n');
  assert.ok(files.includes('README.md'));
  assert.ok(files.some(path => path.startsWith('tests/') && path.endsWith('.test.js')));
});

test('AC-025 excludes dependencies, secrets and local results from the publication tree', () => {
  const cwd = fileURLToPath(new URL('../', import.meta.url));
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd, encoding: 'utf8' }).split('\0');
  const excluded = /(?:^|\/)(?:node_modules|artifacts|\.wrangler|\.dev\.vars(?:\.[^/]+)?|\.env(?:\.[^/]+)?)(?:\/|$)|\.(?:pem|key)$/;
  assert.deepEqual(tracked.filter(path => excluded.test(path)), []);
});
