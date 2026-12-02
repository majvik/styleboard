import test from 'node:test';
import assert from 'node:assert/strict';
import { approvedStyleboardMarkdown } from '../src/design-export.ts';

test('exports only approved Styleboard HTTP references in geometry order', () => {
  const markdown = approvedStyleboardMarkdown('styleboard', [
    { id: 'right', url: 'https://right.example/ref', kind: 'site', gx: 20, gy: 0, approved: true },
    { id: 'lower', url: 'https://lower.example/ref', kind: 'video', gx: 0, gy: 10, approved: true },
    { id: 'left', url: 'https://left.example/ref', kind: 'image', gx: 0, gy: 0, approved: true },
    { id: 'unapproved', url: 'https://no.example/ref', kind: 'site', gx: 0, gy: 0, approved: false },
    { id: 'local', url: 'idb://private', kind: 'image', gx: 0, gy: 0, approved: true },
  ]);
  assert.ok(markdown.indexOf('left.example') < markdown.indexOf('right.example'));
  assert.ok(markdown.indexOf('right.example') < markdown.indexOf('lower.example'));
  assert.doesNotMatch(markdown, /unapproved|no\.example|idb:\/\//);
  assert.match(markdown, /!\[left\.example\]/);
});

test('does not export references from another board', () => {
  const markdown = approvedStyleboardMarkdown('moodboard', [
    { id: 'ref', url: 'https://example.test/ref', kind: 'site', gx: 0, gy: 0, approved: true },
  ]);
  assert.doesNotMatch(markdown, /example\.test/);
});
