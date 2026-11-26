import { useLayoutEffect, useRef } from "react";
import { gsap, ScrollTrigger } from "../lib/gsap";
import balloons from "../assets/balloons.webp";

const BEADS = ["#ff7a00", "#8e3bb5", "#b7e02a", "#fbe9d0", "#f2a93b", "#e5484d", "#7ee0c3"];

/** A balloon that swells for about ten seconds, then bursts into 84 beads. Click it to pop it early. */
export function Balloon() {
  const stage = useRef<HTMLDivElement>(null);
  const img = useRef<HTMLImageElement>(null);

  useLayoutEffect(() => {
    const st = stage.current, b = img.current; if (!st || !b) return;
    const ctx = gsap.context(() => {
      const mm = gsap.matchMedia();
      mm.add("(prefers-reduced-motion: no-preference)", () => {
        const burst = () => {
          const sr = st.getBoundingClientRect(), br = b.getBoundingClientRect();
          const cx = br.left - sr.left + br.width / 2, cy = br.top - sr.top + br.height * 0.42;
          const flash = document.createElement("i"), ring = document.createElement("i");
          flash.className = "flash"; flash.style.cssText = `width:120px;height:120px;left:${cx - 60}px;top:${cy - 60}px`;
          ring.className = "ring"; ring.style.cssText = `width:60px;height:60px;left:${cx - 30}px;top:${cy - 30}px`;
          st.append(flash, ring);
          gsap.fromTo(flash, { scale: 0.2, opacity: 1 }, { scale: 2.6, opacity: 0, duration: 0.45, ease: "power2.out", onComplete: () => flash.remove() });
          gsap.fromTo(ring, { scale: 0.3, opacity: 1 }, { scale: 4.2, opacity: 0, duration: 0.7, ease: "power2.out", onComplete: () => ring.remove() });
          for (let i = 0; i < 84; i++) {
            const bead = document.createElement("i"), s = 4 + Math.random() * 9;
            bead.className = "bead";
            bead.style.cssText = `width:${s}px;height:${s}px;left:${cx - s / 2}px;top:${cy - s / 2}px;background:${BEADS[(Math.random() * BEADS.length) | 0]}`;
            st.append(bead);
            const a = Math.random() * Math.PI * 2, dist = 60 + Math.random() * 200, d = 1.1 + Math.random() * 0.8;
            const up = Math.sin(a) * dist * 0.75 - 30, fall = 140 + Math.random() * 190;
            gsap.timeline({ onComplete: () => bead.remove() })
              .to(bead, { x: Math.cos(a) * dist, duration: d, ease: "power2.out" }, 0)
              .to(bead, { y: up, duration: d * 0.42, ease: "power2.out" }, 0)
              .to(bead, { y: up + fall, duration: d * 0.58, ease: "power2.in" }, d * 0.42)
              .to(bead, { opacity: 0, duration: 0.35 }, d - 0.2);
          }
        };
        const wobble = function (this: gsap.core.Tween) { gsap.set(b, { rotation: Math.sin(performance.now() / 70) * this.progress() * 3 }); };
        const tl = gsap.timeline({ repeat: -1, paused: true });
        tl.set(b, { scale: 0.5, opacity: 1, rotation: 0 })
          .to(b, { scale: 1.6, duration: 9, ease: "power1.in", onUpdate: wobble })
          .to(b, { scale: 1.74, duration: 0.55, ease: "power2.in", onUpdate: wobble })
          .addLabel("pop").add(burst)
          .to(b, { opacity: 0, scale: 1.95, duration: 0.08 })
          .to({}, { duration: 2 })
          .set(b, { scale: 0.3, rotation: 0 })
          .to(b, { opacity: 1, scale: 0.5, duration: 0.9, ease: "back.out(2.2)" })
          .to({}, { duration: 0.6 });
        const click = () => { if (tl.time() < (tl.labels.pop ?? 0)) tl.play("pop"); };
        b.addEventListener("click", click);
        const trig = ScrollTrigger.create({ trigger: st, start: "top 90%", end: "bottom top", onToggle: (s) => (s.isActive ? tl.play() : tl.pause()) });
        return () => { b.removeEventListener("click", click); trig.kill(); st.querySelectorAll(".bead,.ring,.flash").forEach((n) => n.remove()); };
      });
    }, stage);
    return () => ctx.revert();
  }, []);

  return (
    <div className="balloon-stage" ref={stage} aria-hidden="true">
      <img ref={img} className="balloon" src={balloons} alt="" title="Pop it" draggable={false} />
    </div>
  );
}
