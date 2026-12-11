import type { KeyboardEvent, ReactNode } from 'react';
import { Button, SegmentedControl, type ButtonProps } from 'glisse';

type Board = 'moodboard' | 'styleboard';
const boards: {value:Board;label:string}[] = [{value:'moodboard',label:'Moodboard'},{value:'styleboard',label:'Styleboard'}];

export function CompactButton({className, size = 'sm', ...props}: ButtonProps) {
  return <Button {...props} size={size} className={['sb-compact-glisse',className].filter(Boolean).join(' ')} />;
}

export function CompactBoardControls({value, onValueChange, onReset, resetIcon, resetLabel, resetTooltip}: {
  value:Board; onValueChange:(value:Board)=>void; onReset:()=>void;
  resetIcon:ReactNode; resetLabel:string; resetTooltip?:string;
}) {
  // Glisse handles horizontal arrows, Home/End, native radio focus, presses
  // and dragging. Teach its compact radio only the missing vertical/RTL keys.
  function extraKeyboard(event: KeyboardEvent<HTMLDivElement>) {
    const { key } = event;
    const vertical = key === 'ArrowDown' || key === 'ArrowUp';
    const rtl = (key === 'ArrowLeft' || key === 'ArrowRight')
      && getComputedStyle(event.currentTarget).direction === 'rtl';
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || (!vertical && !rtl)) return;
    const radios = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="radio"]'));
    const current = radios.indexOf(event.target as HTMLButtonElement);
    if (current < 0 || radios.length !== boards.length) return;
    const delta = key === 'ArrowDown' || key === 'ArrowLeft' ? 1 : -1;
    const next = (current + delta + radios.length) % radios.length;
    event.preventDefault();
    event.stopPropagation();
    radios[next].focus({preventScroll:true});
    onValueChange(boards[next].value);
  }

  return <>
    <SegmentedControl className="sb-tabs sb-compact-glisse" aria-label="Boards" items={boards} value={value}
      onValueChange={next=>{if(next==='moodboard'||next==='styleboard')onValueChange(next);}}
      size="sm" onKeyDownCapture={extraKeyboard} />
    <CompactButton icon={resetIcon} aria-label={resetLabel} data-tooltip={resetTooltip} onClick={onReset} />
  </>;
}
