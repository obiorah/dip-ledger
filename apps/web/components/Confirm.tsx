'use client';

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';

/**
 * README section 8: the one question asked before archive, revoke, deactivate and cancel, with today's words.
 * The safe answer has the focus; Escape and "Not now" both mean no, and focus goes back to the button pressed.
 */
export interface Question {
  /** Today's words, such as "Archive Ikeja? Its records are kept." */
  text: string;
  /** The button that goes ahead: "Archive", "Revoke", "Deactivate", "Cancel the price". */
  yes: string;
  /** The button that keeps things as they are; "Not now" unless today's words differ. */
  no?: string;
  /** What else it does, such as the scheduled prices it cancels. */
  detail?: ReactNode;
}

/** SET-14: nothing is deleted, but archiving still asks first. */
export function archiveQuestion(name: string): Question {
  return { text: `Archive ${name}? Its records are kept.`, yes: 'Archive' };
}

/** SET-02: a fuel product is deactivated, never deleted, and can be activated again. */
export function deactivateQuestion(name: string): Question {
  return { text: `Deactivate ${name}? You can activate it again.`, yes: 'Deactivate' };
}

export function ConfirmDialog({
  question,
  onAnswer,
}: {
  question: Question | null;
  onAnswer: (yes: boolean) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const answered = useRef(false);
  const textId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (question && !dialog.open) {
      opener.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      answered.current = false;
      dialog.showModal();
    } else if (!question && dialog.open) {
      answered.current = true;
      dialog.close();
    }
  }, [question]);

  const answer = (yes: boolean) => {
    answered.current = true;
    ref.current?.close();
    onAnswer(yes);
  };

  return (
    <dialog
      ref={ref}
      className="confirm"
      role="alertdialog"
      aria-labelledby={question ? textId : undefined}
      onClose={() => {
        // Escape closes the dialog by itself: that is a no.
        if (!answered.current) {
          answered.current = true;
          onAnswer(false);
        }
        opener.current?.focus();
        opener.current = null;
      }}
    >
      {question ? (
        <>
          <p id={textId} className="confirm-text">
            {question.text}
          </p>
          {question.detail ? <div className="confirm-detail">{question.detail}</div> : null}
          <div className="confirm-actions">
            <button type="button" className="btn alt" autoFocus onClick={() => answer(false)}>
              {question.no ?? 'Not now'}
            </button>
            <button type="button" className="btn danger" onClick={() => answer(true)}>
              {question.yes}
            </button>
          </div>
        </>
      ) : null}
    </dialog>
  );
}

/** `const [ask, dialog] = useConfirm()`: render `dialog` once, then `if (await ask(question)) …`. */
export function useConfirm(): [(question: Question) => Promise<boolean>, ReactNode] {
  const [pending, setPending] = useState<{
    question: Question;
    resolve: (yes: boolean) => void;
  } | null>(null);
  const ask = useCallback(
    (question: Question) => new Promise<boolean>((resolve) => setPending({ question, resolve })),
    [],
  );
  const dialog = (
    <ConfirmDialog
      question={pending?.question ?? null}
      onAnswer={(yes) => {
        pending?.resolve(yes);
        setPending(null);
      }}
    />
  );
  return [ask, dialog];
}
