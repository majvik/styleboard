import type { ButtonHTMLAttributes, CSSProperties, KeyboardEvent, ReactNode } from 'react';
import { Button, SegmentedControl } from 'glisse';

type Board = 'moodboard' | 'styleboard';
const boards = [{value:'moodboard',label:'Moodboard'},{value:'styleboard',label:'Styleboard'}] as const;

type CompactButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  tablet: boolean; icon?: ReactNode; tint?: string;
};

export function CompactButton({tablet, icon, tint, children, className, style, type='button', ...props}: CompactButtonProps) {
  if (!tablet) return <Button {...props} type={type} size="sm" className={className} icon={icon} tint={tint} style={style}>{children}</Button>;
  // Glisse visual tokens, without mounting the material/spring runtime.
  return <button {...props} type={type} className={['lg-button','sb-tablet-button',className].filter(Boolean).join(' ')}
    data-icon={icon ? (children == null ? 'only' : '') : undefined}
    style={tint ? {...style,'--sb-tablet-tint':tint} as CSSProperties : style}>
    {icon}{children}
  </button>;
}

function StaticBoards({value,onValueChange}:{value:Board;onValueChange:(value:Board)=>void}) {
  function key(event: KeyboardEvent<HTMLDivElement>) {
    const current = boards.findIndex(board => board.value === value);
    const rtl = getComputedStyle(event.currentTarget).direction === 'rtl';
    const offset = event.key === 'ArrowDown' || (rtl ? event.key === 'ArrowLeft' : event.key === 'ArrowRight') ? 1
      : event.key === 'ArrowUp' || (rtl ? event.key === 'ArrowRight' : event.key === 'ArrowLeft') ? -1 : 0;
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? boards.length - 1
      : offset ? (current + offset + boards.length) % boards.length : -1;
    if (index < 0) return;
    event.preventDefault();
    event.currentTarget.querySelectorAll('button')[index]?.focus({preventScroll:true});
    onValueChange(boards[index].value);
  }
  return <div className="sb-tablet-tabs" role="radiogroup" aria-label="Boards" onKeyDown={key}>
    {boards.map(board => <button key={board.value} type="button" role="radio" aria-checked={board.value===value}
      tabIndex={board.value===value ? 0 : -1} onClick={()=>onValueChange(board.value)}>{board.label}</button>)}
  </div>;
}

export function CompactBoardControls({tablet, value, onValueChange, onReset, resetIcon, resetLabel, resetTooltip}: {
  tablet:boolean; value:Board; onValueChange:(value:Board)=>void; onReset:()=>void;
  resetIcon:ReactNode; resetLabel:string; resetTooltip?:string;
}) {
  return <>
    {tablet ? <StaticBoards value={value} onValueChange={onValueChange} />
      : <SegmentedControl className="sb-tabs" aria-label="Boards" items={[...boards]} value={value}
          onValueChange={next=>{if(next==='moodboard'||next==='styleboard')onValueChange(next);}} size="sm" />}
    <CompactButton tablet={tablet} icon={resetIcon} aria-label={resetLabel} data-tooltip={resetTooltip} onClick={onReset} />
  </>;
}
