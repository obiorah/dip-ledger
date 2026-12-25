'use client';

import { useEffect, useRef, type ReactNode } from 'react';

/**
 * NFR-25, NFR-18: a modal sheet on the left (the phone menu) or the right (shift details, notifications).
 * The native <dialog> keeps focus inside and closes on Escape; a click on the shade closes it too, focus
 * goes back to the button that opened it, and the page behind does not scroll (globals.css). Its content
 * is only rendered while it is open, so the closed sheet adds nothing to the page.
 */
export function Sheet({
  open,
  onClose,
  side,
  label,
  children,
}: {
  open: boolean;
  onClose: () => void;
  side: 'left' | 'right';
  label: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      opener.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  return (
    <dialog
      ref={ref}
      className={`sheet ${side}`}
      aria-label={label}
      onClose={() => {
        onClose();
        opener.current?.focus();
        opener.current = null;
      }}
      // The dialog fills the sheet edge to edge, so a click on the dialog itself is a click on the shade.
      onClick={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
    >
      {open ? <div className="sheet-body">{children}</div> : null}
    </dialog>
  );
}
