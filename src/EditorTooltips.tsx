import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Glass } from 'glisse';

const tooltipId = 'sb-editor-tooltip';
type Tip = { text: string; x: number; y: number; above: boolean; host: HTMLElement };

export function EditorTooltips() {
  const [tip, setTip] = useState<Tip>();
  useEffect(() => {
    let source: HTMLElement | null = null;
    let timer: ReturnType<typeof setTimeout>;
    let describedBy: string | null = null;
    let described = false;
    const close = () => {
      clearTimeout(timer);
      if (source && described) {
        if (describedBy) source.setAttribute('aria-describedby', describedBy);
        else source.removeAttribute('aria-describedby');
      }
      described = false;
      source = null;
      setTip(undefined);
    };
    const open = (event: Event) => {
      if (event instanceof PointerEvent && event.pointerType === 'touch') return;
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-tooltip]') : null;
      if (!target || target === source || !target.dataset.tooltip) return;
      close();
      source = target;
      timer = setTimeout(() => {
        if (source !== target || !target.isConnected || !target.dataset.tooltip) return;
        const rect = target.getBoundingClientRect();
        const above = window.innerHeight - rect.bottom < 64 && rect.top > 56;
        const inset = Math.min(window.innerWidth / 2, 134);
        describedBy = target.getAttribute('aria-describedby');
        described = true;
        target.setAttribute('aria-describedby', [describedBy, tooltipId].filter(Boolean).join(' '));
        setTip({ text: target.dataset.tooltip, x: Math.max(inset, Math.min(window.innerWidth - inset, rect.left + rect.width / 2)),
          y: above ? rect.top - 8 : rect.bottom + 8, above,
          host: target.closest<HTMLDialogElement>('dialog[open]') ?? target.closest<HTMLElement>('[popover]') ?? document.body });
      }, event.type === 'focusin' ? 100 : 400);
    };
    const out = (event: PointerEvent | FocusEvent) => {
      if (source && event.target instanceof Node && source.contains(event.target) &&
        (!(event.relatedTarget instanceof Node) || !source.contains(event.relatedTarget))) close();
    };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    document.addEventListener('pointerover', open, true);
    document.addEventListener('pointerout', out, true);
    document.addEventListener('focusin', open, true);
    document.addEventListener('focusout', out, true);
    document.addEventListener('keydown', key, true);
    document.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      close();
      document.removeEventListener('pointerover', open, true);
      document.removeEventListener('pointerout', out, true);
      document.removeEventListener('focusin', open, true);
      document.removeEventListener('focusout', out, true);
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, []);
  return tip ? createPortal(<Glass variant="regular" role="tooltip" id={tooltipId} className="sb-editor-tooltip" data-theme="dark" data-glisse-refraction="off"
    data-above={tip.above || undefined} style={{ left: tip.x, top: tip.y }}>{tip.text}</Glass>, tip.host) : null;
}
