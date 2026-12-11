import { useEffect,useState,type FormEvent, type ReactNode } from 'react';
import { Button,Glass,Input } from 'glisse';
import { checkHostedWorkspace, hostedRequest, HostedRequestError, type HostedWorkspace } from './hosted-workspace';
import './hosted-access.css';

type State={mode:'checking'|'gate'|'opening'|'demo'|'editor';error?:string;workspace?:HostedWorkspace};
type Props={demo:(notice?:string)=>ReactNode;editor:(workspace:HostedWorkspace)=>ReactNode};

export function HostedAccess({demo,editor}:Props) {
  const [state,setState]=useState<State>({mode:'checking'});
  const [password,setPassword]=useState('');
  useEffect(()=>{
    let live=true;
    const run=async()=>{
      try{
        const session=await hostedRequest<{status:'editor'|'gate'}>('session');
        if(session.status!=='editor'){if(live)setState({mode:'gate'});return;}
        const {workspace}=await hostedRequest<{workspace:HostedWorkspace}>('workspace');
        if(!checkHostedWorkspace(workspace))throw Error();
        if(live)setState({mode:'editor',workspace});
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
      setState({mode:'editor',workspace});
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
  if(state.mode==='editor'&&state.workspace)return editor(state.workspace);
  return <main className="sb-hosted-gate" data-theme="dark">
    <Glass role="region" aria-label="Project access" variant="regular" className="sb-hosted-gate-card" data-glisse-refraction="off">
      <h1>Website Styleboard</h1><p>Open the cloud project or try the local Demo.</p>
      {state.error&&<p role="alert">{state.error}</p>}
      {state.mode==='checking'&&<p role="status">Checking project access…</p>}
      <form onSubmit={open}>
        <label htmlFor="hosted-password">WRITE_PASSWORD</label>
        <Input id="hosted-password" type="password" autoComplete="current-password" value={password} onValueChange={setPassword}
          aria-label="WRITE_PASSWORD" disabled={state.mode!=='gate'} maxLength={1024} />
        <div className="sb-hosted-gate-actions">
          <Button type="submit" disabled={!password||state.mode!=='gate'}>{state.mode==='opening'?'Opening…':'Open project'}</Button>
          <Button type="button" disabled={state.mode==='opening'||state.mode==='checking'} onClick={()=>{setPassword('');setState({mode:'demo'});}}>Access demo</Button>
        </div>
      </form>
    </Glass>
  </main>;
}
