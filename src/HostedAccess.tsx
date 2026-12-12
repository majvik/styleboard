import { useCallback,useEffect,useRef,useState,type FormEvent, type ReactNode } from 'react';
import { Button,Glass,Input } from 'glisse';
import { checkHostedWorkspace, hostedRequest, HostedRequestError,loadHostedOwnerEntry, type HostedWorkspace,type HostedOwnerState } from './hosted-workspace';
import {consumeHostedReviewHandoff} from './hosted-review-handoff';
import {clearHostedBrowserCookie,HOSTED_BROWSER_LOCK,hostedBrowserLocked,hostedSessionDeadline,setHostedBrowserLocked} from './hosted-owner-lock';
import './hosted-access.css';

type State={mode:'checking'|'gate'|'opening'|'locking'|'demo'|'editor';error?:string;owner?:HostedOwnerState;deadline?:number};
type ServerTiming={expiresAt?:number;serverTime?:number};
type Props={demo:(notice?:string)=>ReactNode;editor:(owner:HostedOwnerState,lockProject:()=>void)=>ReactNode};
const lockedNotice='Project locked. Saved local drafts remain on this device.';
const expiryNotice='Your editor session ended. Saved local drafts remain on this device.';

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
  const [state,setState]=useState<State>({mode:'checking'});
  const [password,setPassword]=useState('');
  const epoch=useRef(0);
  const locking=useRef(false);
  const lock=useCallback((reason=lockedNotice)=>{
    if(locking.current)return;
    locking.current=true;
    const current=++epoch.current;
    setHostedBrowserLocked(true);
    setPassword('');
    setState({mode:'locking',error:reason});
    void clearHostedBrowserCookie().then(clear=>{
      locking.current=false;
      if(current===epoch.current)setState({mode:'gate',error:clear?reason:
        'Editor closed here, but browser sign-out was not confirmed. Saved local drafts remain on this device.'});
    });
  },[]);
  useEffect(()=>{
    const current=++epoch.current;
    const onOtherTab=(event:StorageEvent)=>{
      if(event.key!==HOSTED_BROWSER_LOCK||event.newValue!=='1')return;
      epoch.current++;
      setPassword('');
      // Leave the local Demo alone: another workspace tab cannot overwrite it.
      setState(previous=>previous.mode==='demo'?previous:{mode:'gate',error:lockedNotice});
    };
    window.addEventListener('storage',onOtherTab);
    const run=async()=>{
      if(hostedBrowserLocked()){setState({mode:'gate',error:lockedNotice});return;}
      try{
        const requestedAt=Date.now();
        const session=await hostedRequest<{status:'editor'|'gate'}&ServerTiming>('session');
        if(current!==epoch.current)return;
        if(session.status!=='editor'){setState({mode:'gate'});return;}
        const deadline=hostedSessionDeadline(session,requestedAt);
        if(!deadline||deadline<=Date.now()){lock(expiryNotice);return;}
        const owner=await loadHostedOwnerEntry(requestedWorkspace());
        if(current!==epoch.current)return;
        if(deadline<=Date.now()){lock(expiryNotice);return;}
        setState({mode:'editor',owner:resumeReview(owner),deadline});
      }catch{if(current===epoch.current)setState({mode:'gate',error:'Cloud project is unavailable. You can still access the local Demo.'});}
    };
    void run();
    return()=>{epoch.current++;window.removeEventListener('storage',onOtherTab);};
  },[lock]);
  useEffect(()=>{
    if(state.mode!=='editor'||!state.deadline)return;
    const {deadline}=state;
    const check=()=>{if(Date.now()>=deadline)lock(expiryNotice);};
    const timer=window.setTimeout(check,Math.max(0,deadline-Date.now()));
    document.addEventListener('visibilitychange',check);
    window.addEventListener('pageshow',check);
    return()=>{
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange',check);
      window.removeEventListener('pageshow',check);
    };
  },[state.mode,state.deadline,lock]);
  async function open(event:FormEvent){
    event.preventDefault();if(!password||state.mode!=='gate'||locking.current)return;
    const current=++epoch.current;
    setState({mode:'opening'});
    try{
      const requestedAt=Date.now();
      const response=await hostedRequest<{workspace:HostedWorkspace}&ServerTiming>('unlock',{password});
      if(current!==epoch.current)return;
      const deadline=hostedSessionDeadline(response,requestedAt);
      if(!deadline||!checkHostedWorkspace(response.workspace))throw Error();
      const owner=await loadHostedOwnerEntry(requestedWorkspace(),response.workspace);
      if(current!==epoch.current)return;
      if(deadline<=Date.now()){lock(expiryNotice);return;}
      setHostedBrowserLocked(false);
      setState({mode:'editor',owner:resumeReview(owner),deadline});
    }catch(error){
      if(current!==epoch.current)return;
      if(error instanceof HostedRequestError&&error.code==='bad_password'){
        setState({mode:'demo',error:'Incorrect project password. Opened your local Demo instead.'});
      }else{
        setState({mode:'gate',error:error instanceof HostedRequestError&&error.status===429
          ? 'Too many attempts. Wait and try again, or access Demo.' : 'Cloud project is unavailable. No project was opened.'});
      }
    }finally{if(current===epoch.current)setPassword('');}
  }
  if(state.mode==='demo')return demo(state.error);
  if(state.mode==='editor'&&state.owner)return editor(state.owner,()=>lock());
  return <main className="sb-hosted-gate sb-access-page" data-theme="dark">
    <div className="sb-access-stage">
      <div className="sb-access-backdrop" data-glisse-backdrop="" aria-hidden="true"><div className="sb-access-dots" /></div>
      <Glass role="region" aria-labelledby="hosted-access-title" variant="regular" className="sb-hosted-gate-card sb-access-surface">
        <h1 id="hosted-access-title">Website Styleboard</h1>
        <p className="sb-access-detail">Open the cloud project or try the local Demo.</p>
        {state.error&&<p className="sb-access-error" role="alert">{state.error}</p>}
        {state.mode==='checking'&&<p className="sb-access-detail" role="status">Checking project access…</p>}
        {state.mode==='locking'&&<p className="sb-access-detail" role="status">Closing editor access…</p>}
        <form className="sb-access-form" onSubmit={open} aria-busy={state.mode==='opening'}>
          <label htmlFor="hosted-password">WRITE_PASSWORD</label>
          <Input id="hosted-password" type="password" autoComplete="current-password" value={password} onValueChange={setPassword}
            disabled={state.mode!=='gate'} maxLength={1024} />
          <div className="sb-access-actions">
            <Button type="submit" variant="filled" loading={state.mode==='opening'} disabled={!password||state.mode!=='gate'}>
              {state.mode==='opening'?'Opening…':'Open project'}
            </Button>
            <Button type="button" disabled={state.mode==='opening'||state.mode==='checking'||state.mode==='locking'} onClick={()=>{setPassword('');setState({mode:'demo'});}}>Access demo</Button>
          </div>
        </form>
      </Glass>
    </div>
  </main>;
}
