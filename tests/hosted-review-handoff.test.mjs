import assert from 'node:assert/strict';
import test from 'node:test';
import { HostedReviewHandoffError, consumeHostedReviewHandoff, navigateReviewToEditor } from '../src/hosted-review-handoff.ts';

const pending=Object.freeze([{board:'styleboard',id:'card-1',version:'content-v-123456789',readKey:'r2_'+ 'V'.repeat(43),password:'never-store'}].map(Object.freeze));
const now=1710000000100;
const fixture=()=>{
  const entries=new Map(), nav=[];
  const sessionStorage={getItem:key=>entries.get(key)??null,removeItem:key=>entries.delete(key),setItem:(key,val)=>entries.set(key,val)};
  const browser={location:{replace:url=>nav.push(url)},sessionStorage};
  return {entries,nav,browser};
};

test('hard same-origin replacement and one-use workspace-matched handoff contain no capability, password or board data',()=>{
  const {entries,nav,browser}=fixture();
  navigateReviewToEditor('cloud-b','styleboard',pending,browser,now);
  assert.deepEqual(nav,['/?workspace=cloud-b']);
  assert.equal(nav[0].includes('#'),false);
  assert.equal(entries.size,1);
  const raw=[...entries.values()][0];
  assert.doesNotMatch(raw,/readKey|password|never-store|r2_V|https:/);
  assert.deepEqual(consumeHostedReviewHandoff('cloud-b',now,browser),{board:'styleboard',pending:[{board:'styleboard',id:'card-1',version:'content-v-123456789'}]});
  assert.equal(entries.size,0);
  assert.equal(consumeHostedReviewHandoff('cloud-b',now,browser),null);
});

test('a handoff cannot apply to another workspace, after expiry or if replaced with malformed drafts',()=>{
  for(const [destination,time,replace] of [
    ['another',now],['cloud-b',now+300_000],
    ['cloud-b',now,{v:9}],['cloud-b',now,{board:'other'}],
    ['cloud-b',now,{pending:[{board:'styleboard',id:'card-1',version:'old'}]}],
    ['cloud-b',now,{pending:[...pending,...pending]}],['cloud-b',now,{pending:'a'.repeat(320_001)}],
  ]){
    const {entries,browser}=fixture();
    navigateReviewToEditor('cloud-b','styleboard',pending,browser,now);
    const [key,raw]=[...entries.entries()][0];
    if(replace)entries.set(key,JSON.stringify({...JSON.parse(raw),...replace}));
    assert.equal(consumeHostedReviewHandoff(destination,time,browser),null);
    assert.equal(consumeHostedReviewHandoff('cloud-b',now,browser),null);
  }
});

test('broken, risky or empty server hints cannot navigate or touch storage; aborted replace removes only this handoff',()=>{
  const {entries,nav,browser}=fixture();
  for(const bad of [undefined,'','//external.example','../other','x&user=y','id#secret','x'.repeat(97)]) {
    assert.throws(()=>navigateReviewToEditor(bad,'moodboard',[],browser,now),/invalid editor workspace/);
  }
  assert.deepEqual(nav,[]);assert.equal(entries.size,0);
  const blocked={...browser,location:{replace:()=>{throw Error('navigation blocked');}}};
  assert.throws(()=>navigateReviewToEditor('cloud-b','moodboard',pending,blocked,now),/navigation blocked/);
  assert.equal(entries.size,0);
  assert.throws(()=>navigateReviewToEditor('cloud-b','moodboard',[...pending,...pending],blocked,now),HostedReviewHandoffError);
});
