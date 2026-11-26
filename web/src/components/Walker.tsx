import { useLayoutEffect, useRef } from "react";
import { gsap } from "../lib/gsap";
import { usePrefersReducedMotion } from "../lib/motion";
import mp4 from "../assets/video/skeleton-walk.mp4";
import webm from "../assets/video/skeleton-walk.webm";

/** The skeleton walks across the top of the footer, left to right, forever. Rendered at root level to avoid stacking context issues. */
export function Walker() {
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

  if (reduced) return null;

  return (
    <div className="walker" ref={walker} aria-hidden="true">
      <video autoPlay muted loop playsInline preload="metadata" disablePictureInPicture>
        <source src={webm} type="video/webm" />
        <source src={mp4} type="video/mp4" />
      </video>
    </div>
  );
}
