import { useEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, X } from "lucide-react";

// Small store so any admin page can say what happened, without browser alert() boxes.
interface Toast { id: number; kind: "ok" | "error"; text: string }
interface Question { title: string; text: string; action: string; danger?: boolean; answer: (yes: boolean) => void }

let push: ((t: Toast) => void) | null = null;
let ask: ((q: Question) => void) | null = null;
let nextId = 1;

export const notify = {
  ok: (text: string) => push?.({ id: nextId++, kind: "ok", text }),
  error: (text: string) => push?.({ id: nextId++, kind: "error", text }),
};

/** Resolves to true only when the person presses the action button. */
export function confirmAction(q: Omit<Question, "answer">): Promise<boolean> {
  return new Promise((resolve) => (ask ? ask({ ...q, answer: resolve }) : resolve(false)));
}

export function AdminFeedback() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [question, setQuestion] = useState<Question | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const drop = (id: number) => setToasts((all) => all.filter((t) => t.id !== id));
    push = (t) => {
      setToasts((all) => [...all.slice(-2), t]);
      if (t.kind === "ok") setTimeout(() => drop(t.id), 5000); // errors stay until closed
    };
    ask = setQuestion;
    return () => {
      push = null;
      ask = null;
    };
  }, []);

  useEffect(() => {
    if (question) dialog.current?.showModal();
  }, [question]);

  const close = (yes: boolean) => {
    question?.answer(yes);
    setQuestion(null);
    dialog.current?.close();
  };

  return (
    <>
      <div className="fixed bottom-4 right-4 left-4 sm:left-auto z-[60] grid gap-2 sm:w-96" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`admin-toast ${t.kind === "error" ? "admin-toast-error" : ""}`}>
            {t.kind === "ok" ? <CheckCircle2 size={18} aria-hidden /> : <AlertCircle size={18} aria-hidden />}
            <p className="flex-1">{t.text}</p>
            <button type="button" className="icon-btn" aria-label="Dismiss" onClick={() => setToasts((all) => all.filter((x) => x.id !== t.id))}>
              <X size={16} />
            </button>
          </div>
        ))}
      </div>
      <dialog
        ref={dialog}
        className="admin-dialog"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-text"
        onCancel={(e) => {
          e.preventDefault();
          close(false);
        }}
      >
        {question && (
          <>
            <h2 id="confirm-title" className="font-display text-xl mb-2">{question.title}</h2>
            <p id="confirm-text" className="text-sm text-text-secondary mb-6">{question.text}</p>
            <div className="flex flex-wrap justify-end gap-3">
              <button type="button" className="btn-outline btn-sm" autoFocus onClick={() => close(false)}>Cancel</button>
              <button type="button" className={question.danger ? "btn-danger btn-sm" : "btn-primary btn-sm"} onClick={() => close(true)}>
                {question.action}
              </button>
            </div>
          </>
        )}
      </dialog>
    </>
  );
}
