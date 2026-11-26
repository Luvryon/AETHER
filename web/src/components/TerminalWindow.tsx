import { forwardRef, useImperativeHandle, useRef } from "react";
import { Terminal, type TerminalHandle } from "./Terminal";
import { Claws, type ClawsHandle } from "./Claws";

interface Props {
  title?: string;
  tabs?: { id: string; label: string }[];
  active?: string;
  onTab?: (id: string) => void;
  onReject?: () => void;
  tall?: boolean;
  autoFocus?: boolean;
}

/** The terminal inside its window chrome; claws slash across it whenever the oath hook refuses a commit. */
export const TerminalWindow = forwardRef<TerminalHandle, Props>(function TerminalWindow({ title, tabs, active, onTab, onReject, tall, autoFocus }, ref) {
  const term = useRef<TerminalHandle>(null);
  const claws = useRef<ClawsHandle>(null);
  const win = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => ({ play: (n) => term.current?.play(n), focus: () => term.current?.focus() }), []);

  const reject = () => {
    claws.current?.slash();
    const w = win.current; if (w && !matchMedia("(prefers-reduced-motion: reduce)").matches) { w.classList.remove("bleed"); void w.offsetWidth; w.classList.add("bleed"); }
    onReject?.();
  };

  return (
    <div ref={win} className="term">
      {tabs ? (
        <div className="tabs" role="tablist" aria-label="Commands">
          {tabs.map((t) => (
            <button key={t.id} type="button" role="tab" className="tab" aria-selected={active === t.id} tabIndex={active === t.id ? 0 : -1} onClick={() => onTab?.(t.id)}>{t.label}</button>
          ))}
        </div>
      ) : (
        <div className="bar"><i /><i /><i /><span>{title ?? "demo-shop — aether"}</span></div>
      )}
      <Terminal ref={term} onReject={reject} className={tall ? "tall" : ""} autoFocus={autoFocus} />
      <Claws ref={claws} />
    </div>
  );
});
