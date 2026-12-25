'use client';

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';

/**
 * README section 8: the one question asked before archive, revoke, deactivate and cancel, with today's words.
 * The safe answer has the focus; Escape and "Not now" both mean no, and focus goes back to the button pressed.
 * With a field it asks for one line of text instead, such as a new name; then the field has the focus.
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
  /** One text field, filled with today's value; going ahead needs something in it. */
  field?: { label: string; value: string; maxLength?: number };
}

/** SET-14: nothing is deleted, but archiving still asks first. */
export function archiveQuestion(name: string): Question {
  return { text: `Archive ${name}? Its records are kept.`, yes: 'Archive' };
}

/** SET-02: a fuel product is deactivated, never deleted, and can be activated again. */
export function deactivateQuestion(name: string): Question {
  return { text: `Deactivate ${name}? You can activate it again.`, yes: 'Deactivate' };
}

/** SET-02 SET-14: rename in the shared dialog, filled with today's name. */
export function renameQuestion(name: string, what?: string): Question {
  return {
    text: what ? `Rename ${what} ${name}` : `Rename ${name}`,
    yes: 'Rename',
    no: 'Cancel',
    field: { label: 'New name', value: name, maxLength: 80 },
  };
}

export function ConfirmDialog({
  question,
  onAnswer,
}: {
  question: Question | null;
  onAnswer: (yes: boolean, text?: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState(question?.field?.value ?? '');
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
      setText(question.field?.value ?? '');
      dialog.showModal();
    } else if (!question && dialog.open) {
      answered.current = true;
      dialog.close();
    }
  }, [question]);

  const answer = (yes: boolean) => {
    answered.current = true;
    ref.current?.close();
    onAnswer(yes, question?.field ? text.trim() : undefined);
  };
  const field = question?.field;

  return (
    <dialog
      ref={ref}
      className="confirm"
      role={field ? 'dialog' : 'alertdialog'}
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
          {field ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (text.trim()) answer(true);
              }}
            >
              <label className="confirm-field">
                <span>{field.label}</span>
                <input
                  className="field"
                  autoFocus
                  required
                  maxLength={field.maxLength}
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                  onFocus={(event) => event.target.select()}
                />
              </label>
              <div className="confirm-actions">
                <button type="button" className="btn alt" onClick={() => answer(false)}>
                  {question.no ?? 'Not now'}
                </button>
                <button type="submit" className="btn" disabled={!text.trim()}>
                  {question.yes}
                </button>
              </div>
            </form>
          ) : (
            <div className="confirm-actions">
              <button type="button" className="btn alt" autoFocus onClick={() => answer(false)}>
                {question.no ?? 'Not now'}
              </button>
              <button type="button" className="btn danger" onClick={() => answer(true)}>
                {question.yes}
              </button>
            </div>
          )}
        </>
      ) : null}
    </dialog>
  );
}

/**
 * `const [ask, dialog, askText] = useConfirm()`: render `dialog` once, then `if (await ask(question)) …`, or
 * `const name = await askText(renameQuestion(today))`, null when the person did not go ahead.
 */
export function useConfirm(): [
  (question: Question) => Promise<boolean>,
  ReactNode,
  (question: Question) => Promise<string | null>,
] {
  const [pending, setPending] = useState<{
    question: Question;
    resolve: (yes: boolean, text?: string) => void;
  } | null>(null);
  const ask = useCallback(
    (question: Question) => new Promise<boolean>((resolve) => setPending({ question, resolve })),
    [],
  );
  const askText = useCallback(
    (question: Question) =>
      new Promise<string | null>((resolve) =>
        setPending({ question, resolve: (yes, text) => resolve(yes && text ? text : null) }),
      ),
    [],
  );
  const dialog = (
    <ConfirmDialog
      question={pending?.question ?? null}
      onAnswer={(yes, text) => {
        pending?.resolve(yes, text);
        setPending(null);
      }}
    />
  );
  return [ask, dialog, askText];
}
