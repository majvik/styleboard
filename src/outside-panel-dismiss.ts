type Hit = Pick<MouseEvent, 'target' | 'clientX' | 'clientY'>;
type Point = { x:number; y:number };
const protectedUi='[data-tile-id],button,input,textarea,select,label,a,[role="button"],[role="menu"],[popover],#sb-projects-panel,#sb-project-action-popup,.sb-editor-chrome,.sb-compact-hud-layer,[contenteditable="true"]';
const settingsScrim='dialog.sb-settings-window .lg-dialog-scrim';
const dragTolerance=7;

export function blankEditorPanelHit(event:Hit, stage:HTMLElement|null, pick:(point:Point)=>unknown) {
  const el=event.target as Element|null;
  if(!el || typeof el.closest!=='function'||el.closest(protectedUi))return false;
  // Only the Settings modal's own scrim is an exterior click; its content
  // and any other native/portalled dialogs belong to their own interaction.
  if(el.closest(settingsScrim))return !el.closest('.lg-dialog-card');
  if(!stage||el.closest('dialog')||el.closest('.sb-canvas-viewport')!==stage)return false;
  const rect=stage.getBoundingClientRect();
  const x=event.clientX-rect.left,y=event.clientY-rect.top;
  return x>=0&&y>=0&&x<rect.width&&y<rect.height&&!pick({x,y});
}
function simple(event:MouseEvent) {
  return event.button===0&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey;
}

/** Closing is an observation of a completed tap, never a consumer of the
 * editor pointer event. Native modal/backdrop focus behavior remains intact. */
export function listenForOutsidePanelTap(doc:Document, isBlank:(event:Hit)=>boolean, close:()=>void) {
  let pointer:{id:number;x:number;y:number;released:boolean}|null=null;
  const down=(e:PointerEvent)=>{
    pointer=null;
    if(e.isPrimary!==false&&simple(e)&&isBlank(e))pointer={id:e.pointerId,x:e.clientX,y:e.clientY,released:false};
  };
  const move=(e:PointerEvent)=>{
    if(pointer?.id===e.pointerId&&Math.hypot(pointer.x-e.clientX,pointer.y-e.clientY)>dragTolerance)pointer=null;
  };
  const cancel=(e:PointerEvent)=>{if(pointer?.id===e.pointerId)pointer=null;};
  const up=(e:PointerEvent)=>{
    if(pointer?.id!==e.pointerId)return;
    move(e);
    if(!pointer||!simple(e)||!isBlank(e)){pointer=null;return;}
    pointer.released=true;
  };
  const click=(e:MouseEvent)=>{
    const current=pointer;pointer=null;
    if(!current?.released||!simple(e)||e.detail===0||!isBlank(e))return;
    if(Math.hypot(current.x-e.clientX,current.y-e.clientY)<=dragTolerance)close();
  };
  const observe={capture:true,passive:true};
  doc.addEventListener('pointerdown',down,observe);
  doc.addEventListener('pointermove',move,observe);
  doc.addEventListener('pointercancel',cancel,observe);
  doc.addEventListener('pointerup',up,observe);
  doc.addEventListener('click',click,observe);
  return()=>{
    pointer=null;doc.removeEventListener('pointerdown',down,true);
    doc.removeEventListener('pointermove',move,true);doc.removeEventListener('pointercancel',cancel,true);
    doc.removeEventListener('pointerup',up,true);doc.removeEventListener('click',click,true);
  };
}
