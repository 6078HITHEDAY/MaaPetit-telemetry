import { useEffect, useId, useRef } from 'react';
import { AppIcon } from './Icon';

export function Modal({
  open,
  onClose,
  title,
  children,
  maxWidth = 680,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  maxWidth?: number;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open]);

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) {
        onClose();
      }
      pressedOutside = false;
    };
    const onCloseEvt = () => onClose();
    dlg.addEventListener('pointerdown', onDown);
    dlg.addEventListener('pointerup', onUp);
    dlg.addEventListener('close', onCloseEvt);
    return () => {
      dlg.removeEventListener('pointerdown', onDown);
      dlg.removeEventListener('pointerup', onUp);
      dlg.removeEventListener('close', onCloseEvt);
    };
  }, [onClose]);

  if (!open) return null;

  return (
    <dialog
      ref={ref}
      className="mp-dialog"
      style={{ maxWidth: `min(${maxWidth}px, calc(100vw - 32px))` }}
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as any)}
    >
      <div className="flex items-center justify-between px-8 pt-8 pb-6">
        <h1 id={titleId} className="mp-title">
          {title}
        </h1>
        <button
          type="button"
          className="mp-btn mp-btn-ghost px-2"
          onClick={onClose}
          aria-label="关闭"
        >
          <AppIcon name="x" />
        </button>
      </div>
      <div className="px-8 pb-8">{children}</div>
    </dialog>
  );
}
