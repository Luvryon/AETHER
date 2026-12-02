import { useLayoutEffect, useRef } from "react";
import { gsap } from "../lib/gsap";
import { usePrefersReducedMotion } from "../lib/motion";
import walkerAnim from "../assets/video/skeleton-walk.png";

/** Skeleton walks across the top of the footer, left to right, forever.
 *  APNG with real alpha — clean, no black box. */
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
      <img src={walkerAnim} alt="" width={145} height={189} draggable={false} />
    </div>
  );
}
