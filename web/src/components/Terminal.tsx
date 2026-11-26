import { forwardRef, Fragment, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { MACROS, Shell } from "../shell/shell";
import type { Seg } from "../shell/out";
import { safeStorage, usePrefersReducedMotion } from "../lib/motion";

export interface TerminalHandle {
  /** Resets the project, then types the scripted commands for `name` like a person would. */
  play(name: string): void;
  focus(): void;
}

interface Block { id: number; cmd: string | null; out: Seg[] }
interface Props { onReject?: () => void; autoFocus?: boolean; className?: string }

const WELCOME: Seg[] = [
  { c: "b", t: "AETHER terminal" },
  { c: "d", t: " — type " }, { c: "a", t: "help" },
  { c: "d", t: ". A real shell over an in-memory project; nothing leaves your browser.\n" },
];
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export const Terminal = forwardRef<TerminalHandle, Props>(function Terminal({ onReject, autoFocus, className }, ref) {
  const shell = useMemo(() => new Shell(safeStorage()), []);
  const reduced = usePrefersReducedMotion();
  const [blocks, setBlocks] = useState<Block[]>([{ id: 0, cmd: null, out: WELCOME }]);
  const [value, setValue] = useState("");
  const idRef = useRef(1);
  const hist = useRef<string[]>([]);
  const hi = useRef(0);
  const token = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const rejectRef = useRef(onReject);
  rejectRef.current = onReject;

  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [blocks, value]);
  useEffect(() => { if (autoFocus) input.current?.focus({ preventScroll: true }); }, [autoFocus]);
  useEffect(() => () => { token.current++; }, []);

  const execute = useCallback((cmd: string) => {
    if (cmd.trim()) { hist.current.push(cmd); hi.current = hist.current.length; }
    const r = shell.exec(cmd);
    if (r.clear) setBlocks([]);
    else setBlocks((b) => [...b, { id: idRef.current++, cmd, out: r.out }]);
    if (r.reject) rejectRef.current?.();
  }, [shell]);

  const play = useCallback(async (name: string) => {
    const mine = ++token.current;
    shell.reset(); setBlocks([]); setValue("");
    for (const cmd of MACROS[name] ?? []) {
      if (reduced) { execute(cmd); continue; }
      for (let n = 1; n <= cmd.length; n++) { if (token.current !== mine) return; setValue(cmd.slice(0, n)); await sleep(16); }
      await sleep(260); if (token.current !== mine) return;
      setValue(""); execute(cmd); await sleep(450);
      if (token.current !== mine) return;
    }
  }, [shell, execute, reduced]);

  useImperativeHandle(ref, () => ({ play, focus: () => input.current?.focus({ preventScroll: true }) }), [play]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") { token.current++; const v = value; setValue(""); execute(v); }
    else if (e.key === "ArrowUp") { e.preventDefault(); if (hi.current > 0) { hi.current--; setValue(hist.current[hi.current] ?? ""); } }
    else if (e.key === "ArrowDown") { e.preventDefault(); if (hi.current < hist.current.length - 1) { hi.current++; setValue(hist.current[hi.current]); } else { hi.current = hist.current.length; setValue(""); } }
    else if (e.key === "Tab") { e.preventDefault(); const c = shell.complete(value); if (c) setValue(c); }
    else if (e.key === "l" && e.ctrlKey) { e.preventDefault(); setBlocks([]); }
  };

  return (
    <div ref={box} className={`tty ${className ?? ""}`} role="region" aria-label="Interactive AETHER terminal" onClick={() => { if (!window.getSelection()?.toString()) input.current?.focus({ preventScroll: true }); }}>
      <pre className="tty-out" aria-live="polite">
        {blocks.map((b) => (
          <Fragment key={b.id}>
            {b.cmd !== null && <><span className="tty-prompt">demo-shop <b>$</b></span>{` ${b.cmd}\n`}</>}
            {b.out.map((s, i) => <span key={i} className={s.c ? `t-${s.c}` : undefined}>{s.t}</span>)}
          </Fragment>
        ))}
      </pre>
      <label className="tty-line">
        <span className="tty-prompt" aria-hidden="true">demo-shop <b>$</b></span>
        <input ref={input} className="tty-in" type="text" value={value} spellCheck={false} autoComplete="off" autoCapitalize="off" autoCorrect="off" maxLength={500}
          aria-label="Terminal input. Type help for commands." onChange={(e) => { token.current++; setValue(e.target.value); }} onKeyDown={onKeyDown} />
      </label>
    </div>
  );
});
