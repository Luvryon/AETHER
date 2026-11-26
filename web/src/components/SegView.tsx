import type { Seg } from "../shell/out";

/** Renders terminal segments as plain text spans. There is no HTML path from data to the DOM. */
export function SegView({ segs, className }: { segs: Seg[]; className?: string }) {
  return <pre className={className} aria-live="polite">{segs.map((s, i) => <span key={i} className={s.c ? `t-${s.c}` : undefined}>{s.t}</span>)}</pre>;
}
