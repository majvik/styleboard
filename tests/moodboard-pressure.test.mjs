import test from 'node:test';
import assert from 'node:assert/strict';
import { createMoodboardSampler } from '../src/moodboard-pressure.ts';

function sampler(source = 'longtask') {
  const monitor = createMoodboardSampler(source);
  let now = 1000;
  monitor.probe(now);
  return (gaps, entries = [], delays = []) => {
    for (const [offset,duration] of entries) monitor.addLongTask(now + offset,duration);
    let status;
    for (const [i,gap] of gaps.entries()) status = monitor.probe(now += gap, delays[i] ?? 0);
    return status;
  };
}
const steady = Array(10).fill(100);
const throttled = Array(5).fill(200);
const lag = [100,220,100,100,230,100,150];
const delays = [0,90,4,0,85,3,7];
const heavy = [[150,80],[600,100]];

test('stable or changing callback cadence without blocking is not overload', () => {
  for (const mode of ['longtask','delay']) {
    const sample = sampler(mode);
    for (const gaps of [steady,steady,throttled,throttled,throttled,[500,500],[500,500],
      [2000],[1000],[1000],steady,steady]) assert.equal(sample(gaps),0);
  }
  assert.equal(sampler('longtask')(lag),0,'rAF FPS and timer delay are not evidence in Long Tasks mode');
});

test('sustained confirmed main-thread tasks shed and recover one tier at a time', () => {
  const sample = sampler();
  assert.deepEqual(Array.from({length:4},()=>sample(steady,heavy)),[0,1,1,2]);
  assert.deepEqual(Array.from({length:12},()=>sample(steady)),[2,2,2,2,2,1,1,1,1,1,1,0]);
});

test('ignores duplicate, stale and isolated task evidence; ambiguous interval interrupts recovery', () => {
  const sample = sampler();
  for (let i=0;i<4;i++) assert.equal(sample(steady,[[200,100],[200,100],[-200,100]]),0);
  assert.equal(sample(steady,heavy),0);
  assert.equal(sample([3000],heavy),0);
  assert.equal(sample(steady,heavy),0);
  assert.equal(sample(steady,heavy),1);
  for (let i=0;i<5;i++) assert.equal(sample(steady),1);
  assert.equal(sample(steady,[[100,140]]),1);
  for (let i=0;i<5;i++) assert.equal(sample(steady,[[120,100]]),1);
  assert.equal(sample(steady,[[120,100]]),0);
});

test('fallback uses repeated irregular delays, not infrequent observations or one slow probe', () => {
  const sample = sampler('delay');
  assert.equal(sample([200,100,100,100,100,100,100,100,100],[],[105]),0);
  for (let i=0;i<4;i++) assert.equal(sample(throttled,[],Array(5).fill(100)),0);
  assert.equal(sample(lag,[],delays),0);
  assert.equal(sample([1200]),0,'sleep-like sampling invalidates the run');
  assert.equal(sample(lag,[],delays),0);
  assert.equal(sample(lag,[],delays),1);
  for (let i=0;i<5;i++) assert.equal(sample(steady,[],[105]),1);
  assert.equal(sample(steady,[],[105]),0);
});
