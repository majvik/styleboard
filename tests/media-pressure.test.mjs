import test from 'node:test';
import assert from 'node:assert/strict';
import { createPressureSampler } from '../src/media-pressure.ts';

function sampler(initial) {
  const monitor = createPressureSampler(initial);
  let now = 0;
  monitor.frame(now);
  return (fps, task = 0) => {
    if (task) monitor.addLongTask(task);
    const end = now + 1000;
    for (let i=1;i<fps;i++) monitor.frame(now + i * 1000 / fps);
    now = end;
    return monitor.frame(now);
  };
}

test('relative measurement accepts 30/60/90/120 Hz and ignores a single hitch', () => {
  for (const hz of [30,60,90,120]) {
    const sample = sampler();
    assert.equal(sample(hz),0);
    assert.equal(sample(hz),0);
    assert.equal(sample(8),0);
    assert.equal(sample(hz),0);
    assert.equal(sample(8),0);
    assert.equal(sample(hz),0);
  }
});

test('two slow seconds shed a tier, six stable seconds restore one; sustained startup lag is not a new baseline', () => {
  const sample = sampler();
  assert.deepEqual(Array.from({length:4},()=>sample(12)),[0,1,1,2]);
  assert.deepEqual(Array.from({length:12},()=>sample(60)),[2,2,2,2,2,1,1,1,1,1,1,0]);
  assert.equal(sample(30),0);
  assert.equal(sample(30),1);
});

test('long tasks can shed load independently of cadence and interrupt recovery', () => {
  const sample = sampler();
  assert.equal(sample(60,160),0);
  assert.equal(sample(60,160),1);
  for (let i=0;i<5;i++) assert.equal(sample(60),1);
  assert.equal(sample(60,80),1);
  for (let i=0;i<5;i++) assert.equal(sample(60),1);
  assert.equal(sample(60),0);
});
