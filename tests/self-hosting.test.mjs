import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { hostedConfiguration, sanitizeHostedSnapshot } from '../netlify/lib/hosted-workspace.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const guide = read('public/self-hosting.html');

test('setup guide is self-contained and documents the private hosted route', () => {
  assert.doesNotMatch(guide, /<(?:script|iframe|form|input)\b/i);
  assert.match(read('README.md'), /public\/self-hosting\.html/);
  assert.match(read('docs/hosted-workspace.md'), /public\/self-hosting\.html/);
  const names = ['WRITE_PASSWORD', 'STYLEBOARD_HOSTED_ORIGIN', 'STYLEBOARD_HOSTED_SESSION_SECRET',
    'STYLEBOARD_HOSTED_WORKSPACE_ID', 'CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN',
    'D1_DATABASE_ID', 'STYLEBOARD_HOSTED_R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'];
  for (const key of names) assert.ok(guide.includes('<code>' + key + '</code>'), key);
  assert.deepEqual(JSON.parse(guide.match(/<code id="cors">([^<]+)<\/code>/)[1]), [{
    AllowedOrigins: ['https://your-site.netlify.app'], AllowedMethods: ['GET','PUT'], AllowedHeaders: ['Content-Type'],
  }]);
});

test('the initial workspace SQL works against the bundled schema and cannot overwrite a workspace', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(read('docs/sql/hosted-workspace.sql'));
    const seed = guide.match(/<code id="seed">([^<]+)<\/code>/)[1];
    db.exec(seed);
    const config = hostedConfiguration({
      STYLEBOARD_HOSTED_ORIGIN: 'https://your-site.netlify.app',
      STYLEBOARD_HOSTED_WORKSPACE_ID: 'studio',
      WRITE_PASSWORD: 'synthetic-only',
      STYLEBOARD_HOSTED_SESSION_SECRET: 's'.repeat(32),
    });
    const row = db.prepare('SELECT revision, snapshot FROM sb_hosted_workspaces_v1 WHERE id=?').get(config.workspaceId);
    assert.equal(row.revision, 0);
    const boards = JSON.parse(row.snapshot);
    assert.deepEqual(sanitizeHostedSnapshot(boards, config.workspaceId, boards).snapshot, boards);
    assert.throws(() => db.exec(seed), /UNIQUE constraint failed/);
  } finally { db.close(); }
});

test('Board storage provides setup without connecting legacy cloud', () => {
  const app = read('src/WorkspaceSettingsContent.tsx');
  assert.match(app, /if \(role === 'review'\) return null/);
  assert.match(app, /<h2>Board storage<\/h2>\s*<details[^>]*>\s*<summary>Run your own Styleboard[\s\S]*?href="\/self-hosting\.html" target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"/);
});
