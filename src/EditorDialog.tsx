import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Input, Modal } from 'glisse';

type DialogSpec = {
  title: string; detail?: string; accept: string; cancel?: string; danger?: boolean;
  field?: { name: string; initial?: string; password?: boolean; optional?: boolean };
};
type Pending = { seq: number; spec: DialogSpec; resolve: (value: string | null) => void };

export function useEditorDialog() {
  const active = useRef<Pending | null>(null);
  const sequence = useRef(0);
  const [dialog, setDialog] = useState<Pending | null>(null);
  const close = useCallback((value: string | null) => {
    const current = active.current;
    if (!current) return;
    active.current = null;
    setDialog(null);
    current.resolve(value);
  }, []);
  const ask = useCallback((spec: DialogSpec): Promise<string | null> => {
    if (active.current) return Promise.resolve(null);
    return new Promise(resolve => {
      const current = { seq: ++sequence.current, spec, resolve };
      active.current = current;
      setDialog(current);
    });
  }, []);
  useEffect(() => () => {
    const current = active.current;
    active.current = null;
    current?.resolve(null);
  }, []);
  return { ask, element: dialog && <EditorDialog key={dialog.seq} spec={dialog.spec} settle={close} /> };
}

function EditorDialog({ spec, settle }: { spec: DialogSpec; settle: (value: string | null) => void }) {
  const [value, setValue] = useState(spec.field?.initial ?? '');
  const invalid = Boolean(spec.field && !spec.field.optional && !value.trim());
  const accept = () => { if (!invalid) settle(spec.field ? value : 'confirmed'); };
  return <Modal open onOpenChange={visible => { if (!visible) settle(null); }}
    className="sb-site-dialog" data-glisse-refraction="off" title={spec.title} size="md"
    footer={<>
      <Button autoFocus={!spec.field} onClick={() => settle(null)}>{spec.cancel ?? 'Cancel'}</Button>
      <Button variant="filled" destructive={spec.danger || undefined} aria-disabled={invalid} disabled={invalid} onClick={accept}>{spec.accept}</Button>
    </>}>
    {spec.detail && <p className="sb-dialog-detail">{spec.detail}</p>}
    {spec.field && <form className="sb-dialog-form" onSubmit={event => { event.preventDefault(); accept(); }}>
      <label>{spec.field.name}<Input autoFocus value={value} onValueChange={setValue}
        type={spec.field.password ? 'password' : 'text'} autoComplete="off" aria-label={spec.field.name}
        maxLength={spec.field.password ? 512 : 80} /></label>
    </form>}
  </Modal>;
}
