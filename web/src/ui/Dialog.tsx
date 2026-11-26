import { useEffect, useId, useRef } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';

interface Props {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  variant?: 'default' | 'wide' | 'drawer';
  /** When set, the body and footer are one form, so Enter submits and footer buttons can be type=submit. */
  onSubmit?: () => void;
}

/**
 * Native <dialog>: focus is trapped, Escape closes, the page behind is inert.
 * Rendered through a portal so dialogs can open other dialogs without nesting forms.
 */
export function Dialog({
  open,
  onClose,
  title,
  children,
  footer,
  variant = 'default',
  onSubmit,
}: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);

  if (!open) return null;

  const inner = (
    <>
      <div className="dlg-head">
        <h2 id={titleId}>{title}</h2>
        <button
          type="button"
          className="btn btn-ghost icon-btn"
          onClick={onClose}
          aria-label="Close"
        >
          <Icon name="x" />
        </button>
      </div>
      <div className="dlg-body">{children}</div>
      {footer ? <div className="dlg-foot">{footer}</div> : null}
    </>
  );

  return createPortal(
    <dialog
      ref={ref}
      className={`dlg ${variant === 'default' ? '' : variant}`}
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      {onSubmit ? (
        <form
          className="dlg-inner"
          noValidate={false}
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            e.stopPropagation();
            onSubmit();
          }}
        >
          {inner}
        </form>
      ) : (
        <div className="dlg-inner">{inner}</div>
      )}
    </dialog>,
    document.body,
  );
}
