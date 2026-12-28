import { useEffect, useRef } from "react";

const stack: symbol[] = [];
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="file"]), select:not([disabled]), textarea:not([disabled])';

/**
 * Keyboard behaviour for an overlay: focus moves in and back out, Tab stays inside, Escape closes the top one.
 * Put the returned ref on the overlay together with role="dialog", aria-modal and a label.
 */
export function useModal(open: boolean, close: () => void) {
  const box = useRef<HTMLDivElement>(null);
  const onClose = useRef(close);
  useEffect(() => {
    onClose.current = close;
  });

  useEffect(() => {
    if (!open) return;
    const me = Symbol();
    stack.push(me);
    const opener = document.activeElement as HTMLElement | null;
    const inside = () => [...(box.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter((e) => e.offsetParent !== null);
    (box.current?.querySelector<HTMLElement>("[data-first-focus]") ?? inside()[0])?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (stack.at(-1) !== me) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onClose.current();
      } else if (e.key === "Tab") {
        const all = inside();
        const edge = e.shiftKey ? all[0] : all.at(-1);
        if (document.activeElement === edge || !box.current?.contains(document.activeElement)) {
          e.preventDefault();
          (e.shiftKey ? all.at(-1) : all[0])?.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      stack.splice(stack.indexOf(me), 1);
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      opener?.focus();
    };
  }, [open]);

  return box;
}
