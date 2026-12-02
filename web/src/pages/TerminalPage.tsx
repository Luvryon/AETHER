import { useLayoutEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { terminalPage as c } from "../content";
import { gsap } from "../lib/gsap";
import { Stage } from "../components/Stage";
import { Words } from "../components/Words";
import { TerminalWindow } from "../components/TerminalWindow";
import type { TerminalHandle } from "../components/Terminal";

export function TerminalPage() {
  const term = useRef<TerminalHandle>(null);
  const root = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const ctx = gsap.context(() => {
      const mm = gsap.matchMedia();
      mm.add("(prefers-reduced-motion: no-preference)", () => {
        gsap.timeline({ defaults: { ease: "power3.out" } })
          .from(".page-h1 .h1-word", { yPercent: 115, rotate: 3, duration: 0.8, stagger: 0.07 })
          .from(".lede", { y: 20, opacity: 0, duration: 0.6 }, "-=0.45")
          .from(".chip", { y: 12, opacity: 0, duration: 0.4, stagger: 0.05 }, "-=0.3")
          .from(".term", { y: 40, opacity: 0, duration: 0.7 }, "-=0.3")
          .from(".tips > div", { y: 20, opacity: 0, duration: 0.5, stagger: 0.1 }, "-=0.2");
      });
    }, root);
    return () => ctx.revert();
  }, []);

  return (
    <div className="page inner" ref={root}>
      <Stage />
      <div className="wrap pagehead">
        <h1 className="page-h1"><Words text={c.h1} /></h1>
        <p className="lede">{c.lede}</p>
        <div className="chips" role="group" aria-label="Run a scripted demo">
          {c.chips.map(([label, id]) => <button key={id} type="button" className="chip" onClick={() => term.current?.play(id)}>{label}</button>)}
        </div>
        <p className="muted small demo-note" data-testid="demo-note">This terminal is a <b>demo</b> over a built-in sample project: it runs the real deterministic engines in your browser, but no real repository, Git remote or test run is involved. To run AETHER on <em>your</em> repository (plans, agents, isolated worktree, tests, approvals), start <code>aether serve</code> and open the <Link to="/dashboard">Dashboard</Link>.</p>
        <TerminalWindow ref={term} tall autoFocus />
        <div className="tips">
          {c.tips.map((t) => <div key={t.title}><b>{t.title}</b>{t.body}</div>)}
        </div>
      </div>
    </div>
  );
}
