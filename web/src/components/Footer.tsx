import { useLayoutEffect, useRef } from "react";
import { footer } from "../content";
import { gsap } from "../lib/gsap";
import { usePrefersReducedMotion } from "../lib/motion";
import { DEVPOST } from "../lib/config";
import sign from "../assets/sign.webp";
import mp4 from "../assets/video/skeleton-walk.mp4";
import webm from "../assets/video/skeleton-walk.webm";

/** The skeleton walks the footer's top line, left to right, forever. The video has a pure black background, so `screen` blending removes it. */
export function Footer() {
  const reduced = usePrefersReducedMotion();
  const walker = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = walker.current; if (!el || reduced) return;
    const ctx = gsap.context(() => { gsap.fromTo(el, { x: "-14vw" }, { x: "104vw", duration: 30, ease: "none", repeat: -1 }); });
    return () => ctx.revert();
  }, [reduced]);

  return (
    <footer className="footer">
      {!reduced && (
        <div className="walker" ref={walker} aria-hidden="true">
          <video autoPlay muted loop playsInline preload="metadata" disablePictureInPicture>
            <source src={webm} type="video/webm" />
            <source src={mp4} type="video/mp4" />
          </video>
        </div>
      )}
      <div className="wrap foot">
        <span>{footer.line}</span>
        <a href={DEVPOST} target="_blank" rel="noopener noreferrer" aria-label="Kiroween 2026 on Devpost"><img className="sign" src={sign} alt="A signpost reading Halloween Party, with a spider on its web" /></a>
      </div>
    </footer>
  );
}
