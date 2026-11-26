import { useLayoutEffect, useRef } from "react";
import { offline } from "../content";
import { gsap, ScrollTrigger } from "../lib/gsap";

/** Distance from the top of `root` to the top of `n`, ignoring transforms (so it is stable while items are nudged). */
function topWithin(n: HTMLElement, root: HTMLElement): number {
  let y = 0;
  let c: HTMLElement | null = n;
  while (c && c !== root) { y += c.offsetTop; c = c.offsetParent as HTMLElement | null; }
  return y;
}

/**
 * Moment: line-carries-colour. This section sits on a new (light) ground. Inside it, an inset panel in the old (dark)
 * ground is cleared by a one-pixel accent line that climbs from the panel's foot to its top. Below the line: the
 * section's own ground and words; above it: the old ground. Each item fades in once the line has passed above it.
 *
 * It is time-based, not scroll-scrubbed: it starts when the panel comes into view and finishes in about two seconds,
 * so the panel never sits half-covered while someone is trying to read it.
 */
export function Offline() {
  const panel = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    const ctx = gsap.context(() => {
      const mm = gsap.matchMedia();
      mm.add("(prefers-reduced-motion: no-preference)", () => {
        const items = gsap.utils.toArray<HTMLElement>("[data-line]", el);
        gsap.set(el, { "--p": "100%" });
        gsap.set(items, { opacity: 0, y: 14 });

        const play = () => {
          const H = el.offsetHeight || 1;
          const tops = items.map((i) => topWithin(i, el));
          const shown = new Set<HTMLElement>();
          const line = { t: 0 };
          gsap.to(line, {
            t: 1,
            duration: 2,
            ease: "power2.inOut",
            onUpdate: () => {
              const lineY = (1 - line.t) * H;
              el.style.setProperty("--p", `${(1 - line.t) * 100}%`);
              items.forEach((it, i) => {
                if (!shown.has(it) && lineY < tops[i]) {
                  shown.add(it);
                  gsap.to(it, { opacity: 1, y: 0, duration: 0.5, ease: "power3.out" });
                }
              });
            },
            onComplete: () => {
              el.style.setProperty("--p", "0%");
              gsap.to(items, { opacity: 1, y: 0, duration: 0.3, overwrite: "auto" });
            },
          });
        };

        const st = ScrollTrigger.create({ trigger: el, start: "top 70%", once: true, onEnter: play });
        return () => st.kill();
      });
    }, panel);
    return () => ctx.revert();
  }, []);

  return (
    <section className="s3" aria-labelledby="h-offline" id="offline">
      <div className="panel" ref={panel}>
        <div className="wrap panel-in">
          <h2 id="h-offline" data-line>{offline.h2}</h2>
          <p className="sub" data-line>{offline.sub}</p>
          <div className="two">
            {[offline.without, offline.with].map((col) => (
              <div key={col.title}>
                <h3 data-line>{col.title}</h3>
                <ul>{col.items.map((i) => <li key={i} data-line>{i}</li>)}</ul>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}