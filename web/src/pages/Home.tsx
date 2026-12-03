import { useLayoutEffect, useRef, useState } from "react";
import { hero } from "../content";
import { gsap, ScrollTrigger } from "../lib/gsap";
import { Stage } from "../components/Stage";
import { TerminalWindow } from "../components/TerminalWindow";
import type { TerminalHandle } from "../components/Terminal";
import { Graveyard, TAB_IDS } from "../components/Graveyard";
import { Commands } from "../components/Commands";
import { Offline } from "../components/Offline";
import { Statement } from "../components/Statement";
import { KiroSection } from "../components/KiroSection";
import { QuickStart } from "../components/QuickStart";
import { Words } from "../components/Words";
import { useNavigate } from "react-router-dom";

export function Home() {
  const [active, setActive] = useState<string>("resurrect");
  const [burst, setBurst] = useState(0);
  const term = useRef<TerminalHandle>(null);
  const root = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();

  const select = (id: string) => {
    setActive(id);
    term.current?.play(id);
  };

  useLayoutEffect(() => {
    term.current?.play("resurrect");
  }, []);

  useLayoutEffect(() => {
    const ctx = gsap.context(() => {
      const mm = gsap.matchMedia();
      mm.add("(prefers-reduced-motion: no-preference)", () => {
        gsap
          .timeline({ defaults: { ease: "power3.out" } })
          .from(".h1-word", { yPercent: 115, rotate: 3, duration: 0.9, stagger: 0.07 })
          .from(".lede", { y: 22, opacity: 0, duration: 0.7 }, "-=0.5")
          .from(".cta .btn", { y: 16, opacity: 0, duration: 0.5, stagger: 0.1 }, "-=0.35")
          .from(".proof li", { x: -14, opacity: 0, duration: 0.45, stagger: 0.08 }, "-=0.3")
          .from(".hero .term-stack", { y: 60, opacity: 0, duration: 0.9, ease: "power4.out" }, "-=0.5");

        gsap.utils.toArray<HTMLElement>("[data-reveal]").forEach((el) =>
          gsap.from(el, {
            y: 28,
            opacity: 0,
            duration: 0.8,
            ease: "power3.out",
            clearProps: "transform",
            scrollTrigger: { trigger: el, start: "top 88%", once: true },
          })
        );

        const rows = gsap.utils.toArray<HTMLElement>("[data-row]");
        gsap.set(rows, { opacity: 0, y: 24 });
        ScrollTrigger.batch(rows, {
          start: "top 90%",
          once: true,
          onEnter: (b) =>
            gsap.to(b, {
              opacity: 1,
              y: 0,
              stagger: 0.07,
              duration: 0.6,
              ease: "power3.out",
              overwrite: true,
            }),
        });

        gsap.from(".yard .stone", {
          opacity: 0,
          duration: 0.7,
          stagger: 0.09,
          scrollTrigger: { trigger: ".yard", start: "top 85%", once: true },
        });
        gsap.from(".tree-big", {
          y: -120,
          opacity: 0,
          duration: 1.3,
          ease: "power3.out",
          scrollTrigger: { trigger: ".s2", start: "top 80%", once: true },
        });
        gsap.from(".s2 > .totem", {
          y: 90,
          opacity: 0,
          duration: 1,
          delay: 0.3,
          ease: "back.out(1.5)",
          scrollTrigger: { trigger: ".s2", start: "top 60%", once: true },
        });
        gsap.to(".tree-big", {
          y: 60,
          ease: "none",
          scrollTrigger: { trigger: ".s2", start: "top bottom", end: "bottom top", scrub: true },
        });
        gsap.fromTo(
          ".branch2",
          { rotation: -2.6 },
          { rotation: 2.6, duration: 3.2, yoyo: true, repeat: -1, ease: "sine.inOut" }
        );
      });
    }, root);
    return () => ctx.revert();
  }, []);

  return (
    <div className="page home" ref={root}>
      <Stage home />
      <section className="hero" id="top" aria-labelledby="h1">
        <div className="wrap">
          <h1 id="h1">
            <Words text={hero.h1} accentFrom="dead" />
          </h1>
          <p className="lede">{hero.lede}</p>
          <ul className="proof">
            {hero.proof.map((p) => (
              <li key={p}>
                <svg className="proof-ic" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                  <path d="M2 8.5 6 12.5 14 3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span>{p}</span>
              </li>
            ))}
          </ul>
          <div className="cta">
            <button
              className="btn primary"
              type="button"
              onClick={() =>
                document.getElementById(hero.primary.to)?.scrollIntoView({
                  behavior: "smooth",
                  block: "start",
                })
              }
            >
              {hero.primary.label}
            </button>
            <button className="btn" type="button" onClick={() => navigate(hero.secondary.to)}>
              {hero.secondary.label}
            </button>
          </div>
          {/* hero-rule dihapus */}
          <TerminalWindow
            ref={term}
            tabs={TAB_IDS.map((id) => ({ id, label: id }))}
            active={active}
            onTab={select}
            onReject={() => setBurst((b) => b + 1)}
          />
        </div>
      </section>
      <Graveyard active={active} onSelect={select} burst={burst} />
      <Commands />
      <Offline />
      <Statement />
      <KiroSection />
      <QuickStart />
    </div>
  );
}