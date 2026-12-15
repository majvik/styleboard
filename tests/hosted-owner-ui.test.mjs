import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { authorizedHostedSelection,hostedBackupReferences,UNAVAILABLE_PROJECT_MEDIA,hostedRequest,loadHostedOwnerEntry } from '../src/hosted-workspace.ts';
const root = 'anchor-workspace', chosen = 'p-'+'1'.repeat(24), archive = 'p-'+'2'.repeat(24);
const catalog={anchorId:root,catalog:{version:2,active:root,projects:[],workspaces:[
  {id:root,name:'Shared workspace',projectId:null,pinned:false,archived:false,editedAt:null,revision:4},
  {id:chosen,name:'Separate workspace',projectId:null,pinned:false,archived:false,editedAt:95000,revision:1},
  {id:archive,name:'Archived',projectId:null,pinned:false,archived:true,editedAt:48000,revision:1},
]}};
const record=workspaceId=>({workspaceId,revision:0,boards:{moodboard:{width:1920,height:1080,items:[]},styleboard:{width:1920,height:1920,items:[]}}});
function json(value,status=200){return new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});}
test('normal authenticated entry validates a handoff hint with catalog membership before a scoped workspace GET',async()=>{
  const previous=globalThis.fetch,calls=[];
  try{
    globalThis.fetch=async (address,options)=>{
      const path=new URL(address,'https://styleboard.invalid/');
      assert.equal(options.method,'GET');
      assert.equal(options.credentials,'same-origin');
      assert.equal(options.headers.Authorization,undefined);
      calls.push([path.searchParams.get('op'),path.searchParams.get('workspace')]);
      return path.searchParams.get('op')==='owner-catalog'?json(catalog):json({workspace:record(path.searchParams.get('workspace'))});
    };
    const selected=await loadHostedOwnerEntry(chosen);
    assert.equal(selected.initial.workspace.workspaceId,chosen);
    assert.equal(selected.catalog.active,chosen);
    assert.deepEqual(calls,[['owner-catalog',null],['workspace',chosen]]);
    calls.length=0;
    for(const invalid of [archive,'outside-deployment']){
      const fallback=await loadHostedOwnerEntry(invalid);
      assert.equal(fallback.initial.workspace.workspaceId,root);
    }
    assert.equal(authorizedHostedSelection(catalog,null),root);
    assert.deepEqual(calls,[['owner-catalog',null],['workspace',root],['owner-catalog',null],['workspace',root]]);
    calls.length=0;
    const initial=await loadHostedOwnerEntry(null,record(root));
    assert.equal(initial.initial.workspace.workspaceId,root);
    assert.deepEqual(calls,[['owner-catalog',null]]);
  }finally{globalThis.fetch=previous;}
});
test('catalog failure stops before any workspace read; sharing and stopping use target IDs and no raw read key',async()=>{
  const previous=globalThis.fetch,calls=[];
  try{
    globalThis.fetch=async (address,options)=>{
      calls.push({address,options});
      return address.includes('owner-catalog')?json({code:'unauthorized'},401):json({status:'ok'});
    };
    await assert.rejects(()=>loadHostedOwnerEntry(chosen),e=>e.status===401);
    assert.equal(calls.length,1);
    calls.length=0;
    await hostedRequest('publish-review',{revision:2,includePrivateMedia:false},undefined,chosen);
    await hostedRequest('owner-revoke-review',{},undefined,chosen);
    assert.ok(calls.every(x=>x.address.endsWith('&workspace='+chosen)&&x.options.method==='POST'&&!x.options.headers.Authorization));
    assert.equal(JSON.parse(calls[0].options.body).includePrivateMedia,false);
    await assert.rejects(()=>hostedRequest('publish-review',{},undefined,'unknown&workspace='+root),/invalid_scope/);
    assert.equal(calls.length,2);
  }finally{globalThis.fetch=previous;}
});
test('the actual App connects owner controls and outside interactions to the protected workspace, not Review',()=>{
  const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8');
  const entry=readFileSync(new URL('../src/HostedAccess.tsx',import.meta.url),'utf8');
  assert.match(entry,/setState\(\{mode:'editor',owner:resumeReview\(owner\),deadline\}\)/);
  assert.match(app,/onHostedOpen=\{open\} onHostedAction=\{act\}/);
  assert.match(app,/listenForOutsidePanelTap\(document,panelBlankHit,[\s\S]*?onProjectsOpen\(false\)[\s\S]*?setSettingsOpen\(false\)/);
  assert.match(app,/revision:prompt\.revision,includePrivateMedia:hostedSharePrivate\},undefined,prompt\.id/);
  assert.match(app,/key=\{'hosted-workspace:'\+active\}[\s\S]*?key=\{'hosted-tooltips:'\+active\}/);
  assert.doesNotMatch(app,/review-edit-save|setLinkedEditor/);
});

test('owner backup keeps a private card without session URLs, storage keys or occurrence credentials',()=>{
  const card={id:'item',kind:'image',gx:0,gy:0,gw:12,gh:12,mediaKey:'scoped-private',version:'version-000000000',url:'/.netlify/functions/hosted-workspace?op=media&board=moodboard&id=item&workspace='+chosen};
  const result=hostedBackupReferences([card])[0];
  assert.equal(result.url,UNAVAILABLE_PROJECT_MEDIA);
  assert.equal(result.mediaKey,undefined);
  assert.equal(result.version,undefined);
  assert.equal(result.gw,12);
  assert.doesNotMatch(JSON.stringify(result),/scoped-private|\.netlify|version-000/);
});
