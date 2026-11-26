import { useEffect, useRef } from "react";
import { gsap } from "../lib/gsap";
import casper from "../assets/casper.webp";

export const TAB_IDS = ["ask", "coffin", "resurrect", "sweep", "exorcise", "whisper", "oath", "drift"] as const;
const HEIGHTS = [62, 74, 58, 80, 66, 72, 60, 70];
const X = (i: number) => 90 + i * 140;

interface Props { active: string; onSelect: (id: string) => void; burst: number }

/** Eight tombstones, one per command. Picking one moves the ghost and runs that command in the terminal above. */
export function Graveyard({ active, onSelect, burst }: Props) {
  const splat = useRef<SVGGElement>(null);
  const first = useRef(true);
  const idx = Math.max(0, TAB_IDS.indexOf(active as (typeof TAB_IDS)[number]));

  useEffect(() => {
    if (first.current) { first.current = false; return; }
    splatter(splat.current, idx);
  }, [idx, burst]);

  return (
    <div className="yard wrap">
      <svg viewBox="0 0 1200 230" role="group" aria-label="A graveyard with eight tombstones, one for each command. Select a tombstone to run that command in the terminal.">
        <defs><linearGradient id="hill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#1d1624" /><stop offset="1" stopColor="#0d0a10" /></linearGradient></defs>
        <path d="M0 192c140-24 300-16 460-8s330 14 480 0 190-10 260-6v52H0z" fill="url(#hill)" />
        {TAB_IDS.map((id, i) => {
          const h = HEIGHTS[i]; const sel = i === idx;
          return (
            <g key={id} className="stone" role="button" tabIndex={0} aria-pressed={sel} aria-label={`Run the ${id} command`} transform={`translate(${X(i)} 196)`}
              onClick={() => onSelect(id)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(id); } }}>
              <path className="body" d={`M-30 0V-${h - 30}a30 30 0 0 1 60 0V0z`} />
              <path d={`M0 -${h - 14}v22M-8 -${h - 22}h16`} stroke="#8d8396" strokeWidth="2.5" strokeLinecap="round" fill="none" opacity=".7" />
              <rect x="-38" y="-4" width="76" height="8" rx="2" fill="#0d0a10" opacity=".6" />
              <path className="trickle" d={`M-12 -${h - 6}q3 14 -1 26t2 22`} style={{ strokeDashoffset: sel ? 0 : 60 }} />
            </g>
          );
        })}
        <g ref={splat} />
        <g className="ghost" style={{ transform: `translate(${X(idx)}px, ${196 - HEIGHTS[idx] - 62}px)` }}>
          <g className="bob"><image href={casper} x="-36" y="-37" width="72" height="77" /></g>
        </g>
      </svg>
    </div>
  );
}

function splatter(layer: SVGGElement | null, i: number) {
  if (!layer || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const cx = X(i), cy = 196 - HEIGHTS[i] + 14, NS = "http://www.w3.org/2000/svg";
  for (let k = 0; k < 18; k++) {
    const c = document.createElementNS(NS, "circle");
    c.setAttribute("cx", String(cx)); c.setAttribute("cy", String(cy)); c.setAttribute("r", String(1.5 + Math.random() * 4.5));
    c.setAttribute("fill", Math.random() > 0.3 ? "#c1122f" : "#8f0e22");
    layer.appendChild(c);
    const a = Math.random() * Math.PI * 2, d = 30 + Math.random() * 90;
    gsap.timeline({ onComplete: () => c.remove() })
      .to(c, { x: Math.cos(a) * d, y: Math.sin(a) * d * 0.7 - 20, duration: 0.55, ease: "power2.out" })
      .to(c, { y: "+=80", opacity: 0, duration: 0.55 + Math.random() * 0.4, ease: "power2.in" });
  }
}
