import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeBoardItems } from '../src/collaboration.ts';

const card = (id, gx, gy = 0) => ({ id, url: `https://example.test/${id}`, kind: 'image', gx, gy, gw: 4, gh: 4, approved: false });

test('merges a card move with another collaborator adding a non-overlapping card', () => {
  const base = [card('existing', 0)];
  const local = [card('existing', 12)];
  const remote = [card('existing', 0), card('new', 24)];
  const result = mergeBoardItems(base, local, remote);
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(result.items.map(item => [item.id, item.gx]), [['existing', 12], ['new', 24]]);
});

test('rebases a second same-tab edit on the preceding save while preserving merged remote cards', () => {
  const priorSubmitted = [card('moving', 12)];
  const newerLocal = [card('moving', 18)];
  const priorSaved = [card('moving', 12), card('collaborator-card', 30)];
  const result = mergeBoardItems(priorSubmitted, newerLocal, priorSaved);
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(result.items.map(item => [item.id, item.gx]), [['moving', 18], ['collaborator-card', 30]]);
});

test('reports concurrent edits to the same card and overlapping additions', () => {
  const base = [card('existing', 0)];
  const sameCard = mergeBoardItems(base, [card('existing', 12)], [card('existing', 24)]);
  assert.deepEqual(sameCard.conflicts, ['existing']);

  const overlap = mergeBoardItems([], [card('mine', 0)], [card('theirs', 0)]);
  assert.deepEqual(overlap.conflicts, ['mine,theirs']);
});
