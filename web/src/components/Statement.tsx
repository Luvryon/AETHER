import { useLayoutEffect, useRef } from "react";
import { statement } from "../content";
import { gsap } from "../lib/gsap";

/** Each sentence sits on its own line, stepping left, centre, right, then starting over. */
const ALIGN = ["left", "center", "right"] as const;

/** Moment: word-highlight. A large statement turns from dim to ink one word at a time as you scroll; key words turn accent. */
export function Statement() {
  const root = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const ctx = gsap.context(() => {
      const mm = gsap.matchMedia();
      mm.add("(prefers-reduced-motion: no-preference)", () => {
        const words = gsap.utils.toArray<HTMLElement>(".hl-w", el);
        gsap.fromTo(
          words,
          { color: "#4b4350" },
          {
            color: (_i: number, t: HTMLElement) => (t.dataset.strong ? "#ff7a1a" : "#efe6d4"),
            stagger: 0.12,
            ease: "none",
            scrollTrigger: { trigger: el, start: "top 72%", end: "bottom 48%", scrub: true },
          },
        );
      });
    }, root);
    return () => ctx.revert();
  }, []);

  return (
    <section className="s4" ref={root} aria-label="Summary">
      <div className="wrap">
        <p className="statement">
          {statement.lines.map((line, li) => (
            <span key={li} className={`line ${ALIGN[li % ALIGN.length]}`}>
              {line.map((w, i) => (
                <span key={i} className={`hl-w${w.strong ? " strong" : ""}`} data-strong={w.strong ? "1" : undefined}>
                  {w.w}
                  {i < line.length - 1 ? " " : ""}
                </span>
              ))}
            </span>
          ))}
        </p>
        <p className="fact">{statement.fact}</p>
      </div>
    </section>
  );
}