import { useLayoutEffect, useRef } from "react";
import { gsap, ScrollTrigger } from "../lib/gsap";
import cracks from "../assets/cracks.webp";
import moon from "../assets/moon.webp";
import bats from "../assets/bats.webp";
import ghost from "../assets/ghost-scary.webp";
import spider from "../assets/spider.webp";
import witch from "../assets/witch.webp";

/**
 * The page-wide backdrop. Order matters: the cracks are the first (backmost) layer.
 * Loops that never need to sync with anything are CSS; the moon, spider and witch are GSAP.
 */
export function Stage({ home }: { home?: boolean }) {
  const root = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!root.current) return;
    const ctx = gsap.context(() => {
      const mm = gsap.matchMedia();
      mm.add("(prefers-reduced-motion: no-preference)", () => {
        const q = (s: string) => root.current!.querySelector<HTMLElement>(s);
        const moonEl = q(".moon"), thread = q(".spider i"), witchEl = q(".witch");
        if (moonEl) {
          gsap.from(moonEl, { scale: 0.7, opacity: 0, duration: 1.6, ease: "power2.out" });
          gsap.to(moonEl, { scale: 1.05, duration: 4.5, yoyo: true, repeat: -1, ease: "sine.inOut", delay: 1.8 });
          gsap.to(moonEl, { y: 130, ease: "none", scrollTrigger: { trigger: document.documentElement, start: 0, end: "+=900", scrub: 0.6 } });
        }
        if (thread) gsap.fromTo(thread, { height: 36 }, { height: 210, duration: 4.5, ease: "sine.inOut", yoyo: true, repeat: -1, repeatDelay: 1.6 });
        if (witchEl) {
          // the witch crosses the sky every half minute, in front of the moon
          const tl = gsap.timeline({ repeat: -1, repeatDelay: 16, delay: 5 });
          tl.fromTo(witchEl, { x: "-32vw", rotate: -3 }, { x: "128vw", duration: 17, ease: "none" }, 0)
            .to(witchEl, { y: -46, duration: 2.1, yoyo: true, repeat: 7, ease: "sine.inOut" }, 0)
            .to(witchEl, { rotate: 3, duration: 1.7, yoyo: true, repeat: 9, ease: "sine.inOut" }, 0);
        }
      });
      return () => mm.revert();
    }, root);
    return () => { ctx.revert(); ScrollTrigger.refresh(); };
  }, []);

  return (
    <div className="stage" ref={root} aria-hidden="true">
      <img className="cracks" src={cracks} alt="" />
      <i className="blob b1" /><i className="blob b2" /><i className="blob b3" />
      <i className="band" style={{ top: 260 }} /><i className="band" style={{ top: 520, animationDelay: "-4s", width: "42%" }} /><i className="band" style={{ top: 760, animationDelay: "-7s" }} />
      {home && <img className="moon" src={moon} alt="" />}
      <img className="bats" src={bats} alt="" /><img className="bats rev" src={bats} alt="" />
      <img className="haunt" src={ghost} alt="" />
      {home && <img className="witch" src={witch} alt="" />}
      <div className="spider"><i /><img src={spider} alt="" /></div>
    </div>
  );
}
