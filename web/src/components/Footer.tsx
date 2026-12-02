import { useLayoutEffect, useRef } from "react";
import { footer } from "../content";
import { gsap } from "../lib/gsap";
import { usePrefersReducedMotion } from "../lib/motion";
import { DEVPOST } from "../lib/config";
import sign from "../assets/sign.webp";
import walkerAnim from "../assets/video/skeleton-walk.png";

/** Skeleton walks the footer top line L→R forever.
 *  APNG with real alpha — clean frames, no black box, no blend hacks. */
export function Footer() {
  const reduced = usePrefersReducedMotion();
  const walker = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = walker.current;
    if (!el || reduced) return;
    const ctx = gsap.context(() => {
      gsap.fromTo(el, { x: "-14vw" }, { x: "104vw", duration: 30, ease: "none", repeat: -1 });
    });
    return () => ctx.revert();
  }, [reduced]);

  return (
    <footer className="footer">
      {!reduced && (
        <div className="walker" ref={walker} aria-hidden="true">
          <img
            src={walkerAnim}
            alt=""
            width={145}
            height={189}
            draggable={false}
          />
        </div>
      )}
      <div className="wrap foot">
        <div className="">
          <span>{footer.line}</span>
          <h3>By Luvryon</h3>
        </div>
        <a
          href={DEVPOST}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Kiroween 2026 on Devpost"
        >
          <img
            className="sign"
            src={sign}
            alt="A signpost reading Halloween Party, with a spider on its web"
          />
        </a>
      </div>
    </footer>
  );
}
