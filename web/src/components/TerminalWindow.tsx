import { forwardRef, useImperativeHandle, useRef } from "react";
import { Terminal, type TerminalHandle } from "./Terminal";
import { Claws, type ClawsHandle } from "./Claws";
import skull from "../assets/tengkorak-miring.png";
import yard from "../assets/kuburan.png";
import houseBadge from "../assets/rumah-hantu-badge.png";

interface Props {
  title?: string;
  tabs?: { id: string; label: string }[];
  active?: string;
  onTab?: (id: string) => void;
  onReject?: () => void;
  tall?: boolean;
  autoFocus?: boolean;
}

/**
 * Terminal window chrome + Halloween dressing:
 *   - haunted-house badge ABOVE the terminal (outside the window)
 *   - skull INSIDE the terminal, left edge
 *   - graveyard silhouette INSIDE the terminal, along the bottom edge
 */
export const TerminalWindow = forwardRef<TerminalHandle, Props>(function TerminalWindow(
  { title, tabs, active, onTab, onReject, tall, autoFocus },
  ref
) {
  const term = useRef<TerminalHandle>(null);
  const claws = useRef<ClawsHandle>(null);
  const win = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => ({
    play: (n) => term.current?.play(n),
    focus: () => term.current?.focus(),
  }), []);

  const reject = () => {
    claws.current?.slash();
    const w = win.current;
    if (w && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      w.classList.remove("bleed");
      void w.offsetWidth;
      w.classList.add("bleed");
    }
    onReject?.();
  };

  return (
    <div className="term-stack">
      <div className="term-badge" aria-hidden="true">
        <img src={houseBadge} alt="" draggable={false} />
      </div>

      <div ref={win} className="term">
        {tabs ? (
          <div className="tabs" role="tablist" aria-label="Commands">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                className="tab"
                aria-selected={active === t.id}
                tabIndex={active === t.id ? 0 : -1}
                onClick={() => onTab?.(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
        ) : (
          <div className="bar">
            <i /><i /><i />
            <span>{title ?? "demo-shop — aether"}</span>
          </div>
        )}

        <div className="term-body">
          <img className="term-skull" src={skull} alt="" aria-hidden="true" draggable={false} />
          <Terminal ref={term} onReject={reject} className={tall ? "tall" : ""} autoFocus={autoFocus} />
        </div>

        <Claws ref={claws} />

        {/* yard INSIDE the terminal, bottom strip */}
        <div className="term-yard" aria-hidden="true">
          <img src={yard} alt="" draggable={false} />
        </div>
      </div>
    </div>
  );
});