import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { Button, Glass } from 'glisse';
import { MessageCircle, MessageCircleMore, RefreshCw } from 'lucide-react';
import { clamp, makeCommentDeleteKeys, readDeletion, readPins, relativePoint, type Anchor, type CommentsRequest, type DeleteDraft, type Point, type Scope } from './comment-anchors';
import { Discussion } from './WorkspaceComments';
import type { CommentMode } from './workspace-comments';
import './moodboard-comment-toggle.css';

type Props = { enabled:boolean; mode:CommentMode; request:CommentsRequest; onRevoked?:()=>void; onPointerStart?:()=>void;guestProofScope?:string };
type Card = { id:string; kind:string; version?:string };

export function useMoodboardComments(props:Props) {
  const { enabled, mode } = props;
  const proofs=useMemo(()=>{
    let storage:Storage|undefined;
    if(props.guestProofScope)try{storage=window.localStorage;}catch{}
    return makeCommentDeleteKeys(props.guestProofScope,storage);
  },[props.guestProofScope]);
  const [active,setActive]=useState(false);
  const [selection,setSelection]=useState<Anchor>();
  const [pins,setPins]=useState<Anchor[]>([]);
  const [authors,setAuthors]=useState<string[]>([]);
  const [failed,setFailed]=useState(false);
  const [lastName,setLastName]=useState('');
  const [reload,setReload]=useState(0);
  const remote=useRef(props);
  const launched=useRef<HTMLButtonElement>(null);
  const origin=useRef<HTMLElement|null>(null);
  remote.current=props;
  const on=enabled&&active;
  useEffect(()=>{
    if (enabled) return;
    setActive(false);setSelection(undefined);setPins([]);setAuthors([]);setFailed(false);
  },[enabled]);
  useEffect(()=>{
    if(!on) return;
    let current=true;
    setFailed(false);
    void remote.current.request({board:'moodboard'}).then(result=>{
      if(!current)return;
      const page=readPins(result);setPins(page.pins);setAuthors(page.authors);
    }).catch(error=>{
      if(!current)return;
      if(mode==='guest'&&[401,403,404,410].includes(error?.status))remote.current.onRevoked?.();
      else {setPins([]);setAuthors([]);setFailed(true);}
    });
    return ()=>{current=false;};
  },[on,mode,reload]);
  useEffect(()=>{
    if(!on)return;
    const escape=(event:KeyboardEvent)=>{
      if(event.key!=='Escape'||document.querySelector('dialog[open]'))return;
      event.preventDefault();event.stopImmediatePropagation();
      setActive(false);launched.current?.focus();
    };
    window.addEventListener('keydown',escape,true);
    return ()=>window.removeEventListener('keydown',escape,true);
  },[on]);

  function open(target:Anchor, focus:HTMLElement){
    if(mode==='guest')proofs.reload();
    origin.current=focus;
    setSelection(target);
  }
  function close() {
    const target=origin.current;
    setSelection(undefined);
    requestAnimationFrame(()=>{(target?.isConnected ? target : launched.current)?.focus({preventScroll:true});});
  }
  function cardLayer(card:Card, scalePins=false) {
    // Hosted comments relate to a saved content version, never a private unsaved asset.
    if(!on || (mode!=='local'&&!card.version))return undefined;
    const matches=pins.filter(row=>row.cardId===card.id&&row.cardVersion===(card.version??null));
    return <CardCommentLayer card={card} pins={matches} scalePins={scalePins}
      onSelect={(point,from,threadId)=>open({cardId:card.id,cardVersion:card.version??null,threadId:threadId??'',...point},from)} />;
  }
  const LauncherIcon = on ? MessageCircleMore : MessageCircle;
  const launcher=enabled && <Button className="sb-comments-launch sb-compact-glisse sb-moodboard-comment-toggle" aria-pressed={on}
    aria-label="Comments" data-tooltip={on?'Comment mode on · Click to exit':'Comment mode off · Click to start'} type="button" ref={launched}
    icon={<LauncherIcon size={17} strokeWidth={1.6} aria-hidden="true"/>}
    onClick={event=>{
      if(on){setSelection(undefined);setPins([]);setAuthors([]);}
      else if(event.detail!==0)props.onPointerStart?.();
      setActive(!on);
    }}>
    {mode==='guest'?'Comments':undefined}
  </Button>;
  const notice=on && <Glass variant="regular" data-glisse-refraction="off" className="sb-card-comment-notice">
    <span role="status">{failed?'Could not load comment pins.':'Select a point on a card.'}</span>
    {failed && <Button size="sm" type="button" aria-label="Reload comment pins" icon={<RefreshCw size={14} aria-hidden="true"/>}
      onClick={()=>setReload(v=>v+1)}/>}
  </Glass>;
  let dialog;
  if (on && selection) {
    const scope:Scope={board:'moodboard',cardId:selection.cardId,
      cardVersion:selection.cardVersion??undefined,threadId:selection.threadId||undefined};
    dialog=createPortal(<Discussion board="moodboard" mode={mode} title="Card comments"
      scope={scope} placement={selection}
      knownNames={authors} initialAuthor={lastName}
      request={draft=>remote.current.request(scope,draft&&'cardId' in draft?draft:undefined)} onRevoked={props.onRevoked} onClose={close}
      deletion={scope.threadId ? {
        canDelete:id=>mode!=='guest'||!!proofs.get(id),
        execute:async id=>{
          const deleteKey=mode==='guest'?proofs.get(id):undefined;
          if(mode==='guest'&&!deleteKey)throw Object.assign(Error('Missing proof'),{status:403,code:'comment_delete_denied'});
          const draft:DeleteDraft={board:'moodboard',cardId:selection.cardId,cardVersion:scope.cardVersion,
            threadId:selection.threadId,deleteId:id,...(deleteKey?{deleteKey}:{})};
          try{
            const result=readDeletion(await remote.current.request(scope,draft),draft);
            proofs.forget(id);
            if(result.threadRemoved)setPins(previous=>previous.filter(pin=>pin.threadId!==result.threadId));
            return result;
          }catch(error){
            if((error as {code?:string})?.code==='comment_delete_denied')proofs.forget(id);
            throw error;
          }
        },
      } : undefined}
      onPosted={(row,deleteKey,expiresAt)=>{
        if(mode==='guest'&&deleteKey&&expiresAt)proofs.keep(row.id,deleteKey,expiresAt);
        setLastName(row.author);
        setAuthors(previous=>[row.author,...previous.filter(name=>name!==row.author)].slice(0,50));
        setSelection({threadId:row.threadId,cardId:row.cardId,cardVersion:row.cardVersion,x:row.x,y:row.y});
        setPins(previous=>previous.some(p=>p.threadId===row.threadId)?previous:[...previous,row]);
      }}/>,document.body);
  }
  return { on, launcher, notice, dialog, cardLayer };
}

function CardCommentLayer({card,pins,scalePins,onSelect}:{card:Card;pins:Anchor[];scalePins:boolean;
  onSelect:(point:Point,from:HTMLElement,threadId?:string)=>void}) {
  const [point,setPoint]=useState<Point>({x:.5,y:.5});
  const pressed=useRef<{x:number;y:number}>();
  function place(event:MouseEvent<HTMLButtonElement>){
    event.stopPropagation();
    const start=pressed.current;
    pressed.current=undefined;
    if(event.detail!==0&&start&&Math.hypot(start.x-event.clientX,start.y-event.clientY)>7)return;
    onSelect(event.detail===0?point:relativePoint(event.clientX,event.clientY,event.currentTarget.getBoundingClientRect()),event.currentTarget);
  }
  const xy=(location:Point)=>({left:location.x*100+'%',top:location.y*100+'%'});
  return <div className="sb-card-comments" data-internal-scale={scalePins || undefined}>
    <button type="button" className="sb-card-comment-target" aria-label={'Add comment to '+card.kind+' card'}
      aria-description="Use arrow keys to position the point, then press Enter or Space."
      onClick={place} onPointerDown={event=>{
        event.stopPropagation();pressed.current={x:event.clientX,y:event.clientY};
      }} onPointerCancel={()=>{pressed.current=undefined;}} onDoubleClick={event=>event.stopPropagation()}
      onKeyDown={event=>{
        const offset={ArrowLeft:[-.05,0],ArrowRight:[.05,0],ArrowUp:[0,-.05],ArrowDown:[0,.05]}[
          event.key as 'ArrowLeft'|'ArrowRight'|'ArrowUp'|'ArrowDown'];
        if(!offset)return;event.preventDefault();event.stopPropagation();
        setPoint(p=>({x:clamp(p.x+offset[0]),y:clamp(p.y+offset[1])}));
      }}>
      <span className="sb-card-comment-key-point" style={xy(point)} aria-hidden="true"/>
    </button>
    {pins.map((pin,index)=><button type="button" className="sb-card-comment-pin" key={pin.threadId}
      aria-label={'Open comment thread '+(index+1)} style={xy(pin)}
      onPointerDown={event=>event.stopPropagation()} onDoubleClick={event=>event.stopPropagation()}
      onClick={event=>{event.stopPropagation();onSelect(pin,event.currentTarget,pin.threadId);}}>
      {index+1}
    </button>)}
  </div>;
}
