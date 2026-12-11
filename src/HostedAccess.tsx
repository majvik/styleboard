import { useEffect,useState,useSyncExternalStore,type FormEvent, type ReactNode } from 'react';
import { Button,Glass,Input } from 'glisse';
import { subscribeTabletEditor, tabletEditorMatches } from './compact-editor';
import { checkHostedWorkspace, hostedRequest, HostedRequestError,loadHostedOwnerEntry, type HostedWorkspace,type HostedOwnerState } from './hosted-workspace';
import {consumeHostedReviewHandoff} from './hosted-review-handoff';
import './hosted-access.css';

type State={mode:'checking'|'gate'|'opening'|'demo'|'editor';error?:string;owner?:HostedOwnerState};
type Props={demo:(notice?:string)=>ReactNode;editor:(owner:HostedOwnerState)=>ReactNode};

function requestedWorkspace(){
  return new URLSearchParams(window.location.search).get('workspace');
}
function resumeReview(owner:HostedOwnerState):HostedOwnerState{
  const id=owner.initial.workspace.workspaceId;
  if(requestedWorkspace()!==id)return owner;
  const handoff=consumeHostedReviewHandoff(id);
  return handoff?{...owner,initial:{...owner.initial,board:handoff.board,pending:handoff.pending}}:owner;
}

export function HostedAccess({demo,editor}:Props) {
  const tablet=useSyncExternalStore(subscribeTabletEditor,tabletEditorMatches,()=>false);
  const [state,setState]=useState<State>({mode:'checking'});
  const [password,setPassword]=useState('');
  useEffect(()=>{
    let live=true;
    const run=async()=>{
      try{
        const session=await hostedRequest<{status:'editor'|'gate'}>('session');
        if(session.status!=='editor'){if(live)setState({mode:'gate'});return;}
        const owner=await loadHostedOwnerEntry(requestedWorkspace());
        if(live)setState({mode:'editor',owner:resumeReview(owner)});
      }catch{if(live)setState({mode:'gate',error:'Cloud project is unavailable. You can still access the local Demo.'});}
    };
    void run();return()=>{live=false;};
  },[]);
  async function open(event:FormEvent){
    event.preventDefault();if(!password||state.mode!=='gate')return;
    setState({mode:'opening'});
    try{
      const {workspace}=await hostedRequest<{workspace:HostedWorkspace}>('unlock',{password});
      if(!checkHostedWorkspace(workspace))throw Error();
      const owner=await loadHostedOwnerEntry(requestedWorkspace(),workspace);
      setState({mode:'editor',owner:resumeReview(owner)});
    }catch(error){
      if(error instanceof HostedRequestError&&error.code==='bad_password'){
        setState({mode:'demo',error:'Incorrect project password. Opened your local Demo instead.'});
      }else{
        setState({mode:'gate',error:error instanceof HostedRequestError&&error.status===429
          ? 'Too many attempts. Wait and try again, or access Demo.' : 'Cloud project is unavailable. No project was opened.'});
      }
    }finally{setPassword('');}
  }
  if(state.mode==='demo')return demo(state.error);
  if(state.mode==='editor'&&state.owner)return editor(state.owner);
  return <main className="sb-hosted-gate sb-access-page" data-theme="dark" data-sb-tablet={tablet || undefined}
    data-glisse-refraction={tablet ? 'off' : undefined}>
    <div className="sb-access-stage">
      <div className="sb-access-backdrop" data-glisse-backdrop={tablet ? undefined : ''} aria-hidden="true"><div className="sb-access-dots" /></div>
      <Glass role="region" aria-labelledby="hosted-access-title" variant="regular" className="sb-hosted-gate-card sb-access-surface">
        <h1 id="hosted-access-title">Website Styleboard</h1>
        <p className="sb-access-detail">Open the cloud project or try the local Demo.</p>
        {state.error&&<p className="sb-access-error" role="alert">{state.error}</p>}
        {state.mode==='checking'&&<p className="sb-access-detail" role="status">Checking project access…</p>}
        <form className="sb-access-form" onSubmit={open} aria-busy={state.mode==='opening'}>
          <label htmlFor="hosted-password">WRITE_PASSWORD</label>
          <Input id="hosted-password" type="password" autoComplete="current-password" value={password} onValueChange={setPassword}
            disabled={state.mode!=='gate'} maxLength={1024} />
          <div className="sb-access-actions">
            <Button type="submit" variant="filled" loading={state.mode==='opening'} disabled={!password||state.mode!=='gate'}>
              {state.mode==='opening'?'Opening…':'Open project'}
            </Button>
            <Button type="button" disabled={state.mode==='opening'||state.mode==='checking'} onClick={()=>{setPassword('');setState({mode:'demo'});}}>Access demo</Button>
          </div>
        </form>
      </Glass>
    </div>
  </main>;
}
