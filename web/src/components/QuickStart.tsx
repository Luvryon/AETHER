import { useLayoutEffect, useRef, useState } from "react";
import { start } from "../content";
import { Balloon } from "./Balloon";
import { gsap } from "../lib/gsap";
import bunting from "../assets/bunting.webp";

export function QuickStart() {
  const [copied, setCopied] = useState(false);
  const flags = useRef<HTMLImageElement>(null);
  const text = start.code.map(([l]) => l).join("\n");

  useLayoutEffect(() => {
    const el = flags.current; if (!el) return;
    const ctx = gsap.context(() => {
      const mm = gsap.matchMedia();
      mm.add("(prefers-reduced-motion: no-preference)", () => {
        gsap.fromTo(el, { rotation: -1.3 }, { rotation: 1.3, duration: 3.4, yoyo: true, repeat: -1, ease: "sine.inOut", transformOrigin: "50% 0%" });
      });
    });
    return () => ctx.revert();
  }, []);

  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { /* clipboard blocked */ }
  };

  return (
    <section className="s6" id="start" aria-labelledby="h-start">
      <div className="bunting-wrap" aria-hidden="true"><img ref={flags} className="bunting" src={bunting} alt="" /></div>
      <div className="wrap start-grid">
        <div className="start-main">
          <h2 id="h-start" data-reveal>{start.h2}</h2>
          <p className="sub" data-reveal>{start.sub}</p>
          <div className="code-wrap" data-reveal>
            <button type="button" className="copy" onClick={copy}>{copied ? "Copied" : start.copy}</button>
            <pre className="code" tabIndex={0} aria-label="Install and first commands">
              {start.code.map(([l], i) => <span key={i} className={l.startsWith("#") ? "cm" : undefined}>{l}{"\n"}</span>)}
            </pre>
          </div>
        </div>
        <Balloon />
      </div>
    </section>
  );
}
