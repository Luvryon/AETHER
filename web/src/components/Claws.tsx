import { forwardRef, useImperativeHandle, useRef } from "react";
import { gsap } from "../lib/gsap";
import claws from "../assets/claws.webp";

export interface ClawsHandle { slash(): void }

/** Claw marks that tear across the panel they sit in (the panel must be position:relative with overflow hidden). */
export const Claws = forwardRef<ClawsHandle>(function Claws(_, ref) {
  const el = useRef<HTMLImageElement>(null);
  useImperativeHandle(ref, () => ({
    slash() {
      if (!el.current || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      gsap.killTweensOf(el.current);
      gsap.fromTo(el.current, { opacity: 0, scale: 0.94, rotate: -3, clipPath: "inset(0 100% 100% 0)" },
        { keyframes: [{ opacity: 1, clipPath: "inset(0 0% 0% 0)", duration: 0.25, ease: "power2.out" }, { opacity: 0.95, duration: 0.45 }, { opacity: 0, scale: 1.03, duration: 0.4 }] });
    },
  }));
  return <img ref={el} className="claws" src={claws} alt="" aria-hidden="true" />;
});
