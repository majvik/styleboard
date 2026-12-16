import { strict as assert } from 'node:assert';
import test from 'node:test';
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { publicShareMediaUrl } from '../src/project-share.ts';
import { HostedReviewHandoffError, consumeHostedReviewHandoff, navigateReviewToEditor } from '../src/hosted-review-handoff.ts';

const source = readFileSync(new URL('../src/HostedReviewGate.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/hosted-review.css', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: {
  jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
} }).outputText;
const readKey = 'r2_' + 'Q'.repeat(43);
const tick = () => new Promise(resolve => setImmediate(resolve));
const plain = value => JSON.parse(JSON.stringify(value));
const reject = status => { throw Object.assign(new Error('opaque'), { status }); };
const fixture = () => {
  const card = (id, approved = false) => ({
    id, approved, version: id + '-immutable-version', kind: 'image', url: 'https://image.example/asset.jpg',
    gx: 0, gy: 0, gw: 100, gh: 55,
  });
  return { workspaceId: 'one', revision: 3, boards: {
    moodboard: { width: 1920, height: 1080, items: [card('first'), card('second', true)] },
    styleboard: { width: 1920, height: 1920, items: [card('first')] },
  } };
};
const defaults = { 'review-status': () => ({valid:true}), 'review-read': fixture, 'review-unlock': () => reject(401) };

// Exercise the actual handlers and effects without a browser, network or persisted data.
function mount(answers = {}, key = readKey, { storageDenied = false, compact = false, tablet = false, browserLocked = false } = {}) {
  const events = new Map(), calls = [], navigations = [], storage = new Map();
  const browser = {
    location:{replace:url=>navigations.push(url)},
    get sessionStorage(){
      if(storageDenied)throw Error('storage denied');
      return {getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)};
    },
  };
  const slots = [], effects = [];
  let pointer = 0, tree, timer;
  const react = {
    useSyncExternalStore(_subscribe,getSnapshot) { return getSnapshot(); },
    useState(initial) {
      const slot = pointer++;
      if (!(slot in slots)) slots[slot] = initial;
      return [slots[slot], value => { slots[slot] = typeof value === 'function' ? value(slots[slot]) : value; }];
    },
    useRef(initial) { const slot = pointer++; return slots[slot] ??= { current:initial }; },
    useCallback(fn) { const slot = pointer++; return slots[slot] ??= fn; },
    useEffect(fn,deps) {
      const slot = pointer++, previous = slots[slot];
      if (deps && previous?.deps && previous.deps.every((x,i) => deps[i] === x)) return;
      effects.push(() => { previous?.cleanup?.(); slots[slot] = { deps, cleanup:fn() }; });
    },
  };
  const element = (type, props, key) => ({ type, props:props ?? {}, key });
  const eventTarget = { addEventListener:(name,fn)=>events.set(name,fn),removeEventListener:name=>events.delete(name) };
  const exports = {};
  runInNewContext(compiled, {
    exports, URL,
    window:{...eventTarget, setInterval:fn=>{timer=fn;return 1;}, clearInterval:()=>{timer=null;}},
    document:{...eventTarget,hidden:false},
    require:name=>({
      'react/jsx-runtime':{jsx:element,jsxs:element},react,
      glisse:{Button:'Button',Glass:'Glass',Input:'Input',Modal:'Modal',SegmentedControl:'SegmentedControl'},
      'lucide-react':{},'./EditorTooltips':{EditorTooltips:'Tooltips'},'./project-share':{publicShareMediaUrl},'./hosted-review.css':{},
      './MoodboardComments':{useMoodboardComments:props=>({
        launcher:props.enabled?element('MoodComments',props):null,cardLayer:()=>null,
      })},
      './WorkspaceComments':{WorkspaceComments:'WorkspaceComments'},
      './CompactBoardControls':{CompactBoardControls:'CompactBoardControls',CompactButton:'CompactButton'},
      './compact-editor':{compactEditorMatches:()=>compact,tabletEditorMatches:()=>tablet,subscribeCompactEditor:()=>{},subscribeTabletEditor:()=>{}},
      './hosted-review-handoff':{HostedReviewHandoffError,navigateReviewToEditor:(...args)=>navigateReviewToEditor(...args,browser)},
      './hosted-owner-lock':{hostedBrowserLocked:()=>browserLocked,setHostedBrowserLocked:next=>{browserLocked=next;}},
    })[name] ?? assert.fail(name),
  });
  const props = {
    readKey:key,
    request:async (action,payload,token,workspaceId) => {
      if(action==='review-comments')assert.equal(workspaceId, 'one');
      assert.equal(token,key);
      calls.push({action, payload:payload && plain(payload)});
      return (answers[action] ?? defaults[action] ?? (()=>assert.fail('unexpected '+action)))(payload);
    },
  };
  const root = exports.HostedReviewGate(props);
  const render = () => {
    pointer = 0;
    tree = root.type(root.props);
    while (effects.length) effects.shift()();
    return tree;
  };
  const all = (node = tree) => !node || typeof node !== 'object' ? []
    : Array.isArray(node) ? node.flatMap(n=>all(n??null)) : [node,...all(node.props?.children??null)];
  const find = (type, text) => all().find(n=>n.type===type && (!text || n.props.children === text || n.props['aria-label']?.startsWith(text)));
  const action = (label) => find('button',label) ?? find('Button',label) ?? find('CompactButton',label) ?? assert.fail('Control missing: '+label);
  const flush = async () => { await tick(); render(); await tick(); render(); };
  const click = async label => {
    const tabs=find('SegmentedControl','Boards');
    const board=tabs?.props.items.find(item=>item.label===label);
    if(board){tabs.props.onValueChange(board.value);await flush();return;}
    const node=action(label);
    assert.ok(!node.props.disabled,label+' unexpectedly disabled');
    node.props.onClick();await flush();
  };
  const submit = async value => {
    find('Input').props.onValueChange(value);render();
    find('form').props.onSubmit({preventDefault(){}});await flush();
  };
  const keydown = async (key, extra={}) => {
    let blocked=false;
    events.get('keydown')?.({key,ctrlKey:true,preventDefault(){blocked=true;},...extra});await flush();
    return blocked;
  };
  const media = card => {
    const view=all().find(n=>n.type?.name==='ReviewMedia');
    assert.ok(view);
    const original=pointer;pointer=120;
    const result=view.type({...view.props,...card});pointer=original;
    return result;
  };
  render();
  return { all, calls, navigations, storage, flush, click, action, submit, keydown, find, media, recheck:async()=>{timer();await flush();},
    consume:workspaceId=>consumeHostedReviewHandoff(workspaceId,Date.now(),browser),
    text:()=>JSON.stringify(tree, (k,v)=>k==='key'?undefined:v) };
}

test('Review gate validates the new capability before showing either role, no fallback to Demo or stale data', async () => {
  for(const key of [null,'r_'+'A'.repeat(43),'a2_'+'A'.repeat(43),'r2_bad']){
    const ui=mount({},key);await ui.flush();
    assert.equal(ui.calls.length,0);
    assert.match(ui.text(),/expired or revoked/);
    assert.equal(ui.find('Input'),undefined);
  }
  for(const response of [() => reject(404),()=>({valid:false}),()=>({valid:true,expiresAt:'2019-01-01T00:00:00Z'})]){
    const ui=mount({'review-status':response});await ui.flush();
    assert.equal(ui.calls.length,1);
    assert.equal(ui.find('Button','Review'),undefined);
    assert.match(ui.text(),/Review link unavailable/);
  }
  const ui=mount();await ui.flush();
  assert.deepEqual(ui.calls.map(c=>c.action),['review-status']);
  assert.equal(ui.find('Input').props.type,'password');
  await ui.submit('not-the-password');
  assert.match(ui.text(),/Incorrect password/);
  assert.equal(ui.find('Input').props.value,'');
  assert.equal(ui.navigations.length,0);
  await ui.click('Review');
  assert.equal(ui.calls.at(-1).action,'review-read');
  assert.equal(ui.calls.at(-1).payload,undefined);
  assert.equal(ui.find('Input'),undefined);
  assert.doesNotMatch(ui.text(),/not-the-password|r2_Q/);
});

test('Save sends only version-bound positive approvals from both boards, skips changed cards, never unapproves a saved one',async()=>{
  const ui=mount({'review-save':body=>({revision:4,approved:body.approvals.slice(0,1),alreadyApproved:[],skipped:body.approvals.slice(1)})});
  await ui.flush();await ui.click('Review');
  assert.equal(ui.action('Save').props.disabled,true);
  await ui.click('Approved.');
  assert.ok(ui.find('Modal'));await ui.click('Back to Review');
  assert.equal(ui.action('Save').props.disabled,true);
  await ui.click('Approve ·');
  await ui.click('Undo approval');
  assert.equal(ui.action('Save').props.disabled,true);
  await ui.click('Approve ·');
  await ui.click('Styleboard');
  await ui.click('Approve ·');
  assert.ok(await ui.keydown('z'));
  assert.equal(ui.action('Approve ·').props['aria-pressed'],false);
  await ui.click('Approve ·');await ui.click('Save');
  assert.deepEqual(ui.calls.at(-1),{action:'review-save',payload:{approvals:[
    {board:'moodboard',id:'first',version:'first-immutable-version'},
    {board:'styleboard',id:'first',version:'first-immutable-version'},
  ]}});
  assert.match(ui.text(),/1 skipped: removed or replaced/);
  assert.match(ui.text(),/No references on this board/);
  assert.equal(ui.action('Save').props.disabled,true);
  await ui.click('Moodboard');
  assert.equal(ui.action('Approved.').props['aria-pressed'],true);
  assert.equal(ui.find('button','Undo approval'),undefined);
});

test('Reset and keyboard editing require editor auth; retry preserves pending and does not execute the blocked action',async()=>{
  const editor = {scope:'editor',workspaceId:'one'};
  const ui=mount({'review-unlock':body=>body.password==='synthetic-good'?editor:reject(401)});
  await ui.flush();await ui.click('Review');await ui.click('Styleboard');await ui.click('Approve ·');
  assert.equal(await ui.keydown('0',{target:{closest:()=>true}}),false);
  assert.ok(!ui.find('Modal'));
  await ui.click('Reset');assert.ok(ui.find('Modal'));
  await ui.submit('synthetic-wrong');
  assert.match(ui.text(),/Incorrect password/);assert.ok(ui.find('Modal'));
  await ui.click('Back to Review');
  assert.equal(ui.action('Undo approval').props['aria-pressed'],true);
  for(const key of ['Delete','0','z','v']){
    assert.ok(await ui.keydown(key,{shiftKey:key==='z'}));
    assert.ok(ui.find('Modal'));await ui.click('Back to Review');
  }
  await ui.click('Reset');await ui.submit('synthetic-good');
  assert.deepEqual(ui.navigations,['/?workspace=one']);
  assert.match(ui.text(),/Opening editor/);
  assert.doesNotMatch([...ui.storage.values()].join(''),/r2_Q|synthetic-good|image\.example/);
  assert.deepEqual(ui.consume('one'),{board:'styleboard',pending:[{board:'styleboard',id:'first',version:'first-immutable-version'}]});
  assert.equal(ui.consume('one'),null);
  assert.deepEqual(ui.calls.map(c=>c.action),['review-status','review-read','review-unlock','review-unlock']);
});

test('a valid link with an existing instance-editor session hard-navigates; expiration during resume stays at gate',async()=>{
  let status={valid:true,editor:true};
  const ui=mount({'review-status':()=>status,'review-unlock':()=>({scope:'editor',workspaceId:'one'})});
  await ui.flush();
  assert.deepEqual(ui.calls.at(-1),{action:'review-unlock',payload:{password:''}});
  assert.deepEqual(ui.navigations,['/?workspace=one']);
  assert.deepEqual(ui.consume('one'),{board:'moodboard',pending:[]});
  const stale=mount({'review-status':()=>status});
  await stale.flush();assert.ok(stale.find('Input'));assert.equal(stale.navigations.length,0);
  await stale.click('Review');await stale.click('Approve ·');
  status={valid:false};await stale.recheck();
  assert.match(stale.text(),/Review link unavailable/);assert.equal(stale.find('article'),undefined);
});

test('bad or missing acknowledgement keeps pending approvals, concurrent Save is coalesced and a revoked capability closes',async()=>{
  let reply=()=>reject(503);
  const ui=mount({'review-save':body=>reply(body)});
  await ui.flush();await ui.click('Review');await ui.click('Approve ·');await ui.click('Save');
  assert.match(ui.text(),/Save was not confirmed/);
  assert.equal(ui.action('Save').props.disabled,false);
  reply=()=>({revision:4,approved:[{id:'first',version:'replacement',board:'moodboard'}],skipped:[],alreadyApproved:[]});
  await ui.click('Save');assert.equal(ui.action('Save').props.disabled,false);
  let complete;
  reply=()=>new Promise((_,rej)=>{complete=rej;});
  const count=ui.calls.length;
  ui.action('Save').props.onClick();ui.action('Save').props.onClick();
  assert.equal(ui.calls.length,count+1);
  complete({status:410});await ui.flush();
  assert.match(ui.text(),/Review link unavailable/);assert.equal(ui.find('button','Save'),undefined);
});

test('media policy, icon Reset, touch targets and phone-width chrome remain scoped to Review',async()=>{
  const ui=mount();await ui.flush();await ui.click('Review');
  assert.equal(ui.media({}).type,'button');
  const valid='https://'+'a'.repeat(32)+'.r2.cloudflarestorage.com/safe?X-Amz-Signature=sample';
  const card={privateMedia:true,kind:'image',url:valid};
  assert.equal(ui.media({card}).type,'span');
  assert.equal(ui.media({card:{...card,url:'https://public.example/?X-Amz-Signature=sample'},allowPrivate:true}).type,'span');
  assert.equal(ui.media({card,allowPrivate:true}).type,'img');
  assert.equal(ui.media({card,allowPrivate:true}).props.referrerPolicy,'no-referrer');
  assert.equal(ui.media({card:{kind:'site',url:'javascript:alert(1)'}}).type,'span');
  const menu=ui.all().find(n=>n.props?.['aria-label']==='Review controls');
  assert.deepEqual(menu.props.children.flat(Infinity).map(x=>x.props['aria-label']||x.props.children).join('|'),'Boards|Reset|Save');
  assert.deepEqual(plain(ui.find('SegmentedControl','Boards').props.items.map(item=>item.label)),['Moodboard','Styleboard']);
  assert.equal(ui.action('Reset').type,'Button');
  assert.equal(ui.action('Save').type,'Button');
  assert.equal(ui.all().find(n=>n.props?.['aria-label']==='Save review'),undefined);
  assert.ok(ui.all().some(n=>n.type==='Glass' && n.props?.className?.includes('sb-review-chrome')));
  assert.match(css,/width: fit-content/);
  assert.match(css,/@media \(max-width: 600px\)[\s\S]*?sb-review-mobile-save\s+\.sb-review-mobile-save-button\.lg-button\[data-size\] \{ inline-size: 100%/);
  assert.match(css,/sb-review-approve\.lg-button \{ --lg-control-size: 42px; \}/);
  assert.doesNotMatch(source,/localStorage|sessionStorage|indexedDB|\.innerHTML|<iframe/);
});


test('both compact modes keep the bare lower Save and the same version-bound Review approval route', async () => {
  for (const tablet of [true,false]) {
    const ui=mount({'review-save':body=>({revision:4,approved:body.approvals,alreadyApproved:[],skipped:[]})},readKey,{compact:true,tablet});
    await ui.flush(); await ui.click('Review');
    assert.ok(ui.find('CompactBoardControls'));
    assert.equal(ui.find('main').props['data-sb-tablet'],tablet || undefined);
    assert.equal(ui.all().some(n=>n.type==='Glass' && n.props?.className?.includes('sb-review-chrome')),false);
    const bottom=ui.all().find(n=>n.props?.['aria-label']==='Save review');
    assert.equal(bottom.type,'div');
    assert.equal(bottom.props.children.type,'CompactButton');
    assert.equal(bottom.props.children.props.disabled,true);
    assert.equal(ui.find('button','Save'),undefined);
    assert.equal(ui.find('button','Approve ·'),undefined);
    assert.equal(ui.find('CompactButton','Approve ·').props['aria-pressed'],false);
    const controls = () => ui.find('CompactBoardControls').props;
    assert.equal(controls().value,'moodboard');
    controls().onValueChange('styleboard'); await ui.flush();
    assert.equal(controls().value,'styleboard');
    assert.equal(ui.find('section').props['aria-label'],'Styleboard');
    await ui.click('Approve ·');
    assert.equal(ui.find('CompactButton','Undo approval').props['aria-pressed'],true);
    await ui.click('Save review approvals');
    assert.deepEqual(ui.calls.at(-1),{action:'review-save',payload:{approvals:[
      {board:'styleboard',id:'first',version:'first-immutable-version'},
    ]}});
    assert.equal(ui.find('CompactButton','Save review approvals').props.disabled,true);
    await ui.find('CompactBoardControls').props.onReset(); await ui.flush();
    assert.ok(ui.find('Modal'),'Review Reset must remain gated by the password');
  }
});

test('only a scoped Editor response for the expected workspace starts a hard editor navigation',async()=>{
  const success={scope:'editor',workspaceId:'one'};
  const fresh=mount({'review-unlock':()=>success});
  await fresh.flush();await fresh.submit('synthetic-password');
  assert.deepEqual(fresh.navigations,['/?workspace=one']);
  assert.deepEqual(fresh.calls.map(c=>c.action),['review-status','review-unlock']);
  assert.doesNotMatch(fresh.text(),/synthetic-password|r2_Q/);
  for(const response of [
    {scope:'review',workspaceId:'one'}, {scope:'editor',workspace:{workspaceId:'one'}},
    {scope:'editor',workspaceId:'//other.test'}, {scope:'editor',workspaceId:'another'},
  ]){
    const retained=mount({'review-unlock':()=>response});
    await retained.flush();await retained.click('Review');await retained.click('Approve ·');
    await retained.click('Reset');await retained.submit('synthetic-password');
    assert.deepEqual(retained.navigations,[]);
    assert.equal(retained.storage.size,0);
    assert.ok(retained.find('Modal'));
    await retained.click('Back to Review');
    assert.equal(retained.action('Undo approval').props['aria-pressed'],true);
    assert.doesNotMatch(retained.text(),/another|other\.test/);
  }
});

test('storage denial never silently drops pending approvals, but allows a draft-free transition',async()=>{
  const ui=mount({'review-unlock':()=>({scope:'editor',workspaceId:'one'}),
    'review-save':body=>({revision:4,approved:body.approvals,alreadyApproved:[],skipped:[]})},readKey,{storageDenied:true});
  await ui.flush();await ui.click('Review');await ui.click('Approve ·');
  await ui.click('Reset');await ui.submit('synthetic-password');
  assert.deepEqual(ui.navigations,[]);
  assert.match(ui.text(),/Save them in Review first/);
  await ui.click('Back to Review');
  assert.equal(ui.action('Undo approval').props['aria-pressed'],true);
  await ui.click('Save');await ui.click('Reset');await ui.submit('synthetic-password');
  assert.deepEqual(ui.navigations,['/?workspace=one']);
  assert.equal(ui.storage.size,0);
});

test('an explicitly locked browser never enters from an existing cookie until the password is entered',async()=>{
  const ui=mount({'review-status':()=>({valid:true,editor:true}),
    'review-unlock':({password})=>password==='synthetic-password'?{scope:'editor',workspaceId:'one'}:reject(401)},
    readKey,{browserLocked:true});
  await ui.flush();
  assert.deepEqual(ui.calls.map(call=>call.action),['review-status']);
  assert.deepEqual(ui.navigations,[]);
  await ui.click('Review');await ui.click('Reset');await ui.submit('synthetic-password');
  assert.deepEqual(ui.navigations,['/?workspace=one']);
});


test('only Moodboard receives point comments; Styleboard keeps existing comments. Access is scoped to the open Review, not the password gate or the approval payload',async()=>{
  const ui=mount({'review-comments':()=>({comments:[],shareExpiresAt:Date.now()+60000})});
  await ui.flush();
  assert.equal(ui.find('WorkspaceComments'),undefined);
  assert.equal(ui.find('MoodComments'),undefined);
  await ui.click('Review');
  const comments=ui.find('MoodComments').props;
  assert.equal(ui.find('WorkspaceComments'),undefined);
  assert.equal(comments.mode,'guest');
  await comments.request({board:'moodboard'});
  assert.equal(ui.calls.at(-1).action,'review-comments');
  await ui.click('Styleboard');
  assert.equal(ui.find('MoodComments'),undefined);
  assert.equal(ui.find('WorkspaceComments').props.board,'styleboard');
  await ui.click('Moodboard');
  assert.equal(ui.find('WorkspaceComments'),undefined);
  assert.ok(ui.find('MoodComments'));
  comments.onRevoked();await ui.flush();
  assert.equal(ui.find('WorkspaceComments'),undefined);
  assert.match(ui.text(),/Review link unavailable/);
});
