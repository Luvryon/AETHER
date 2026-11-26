/** A typed span of terminal output. `c` is a colour class, `t` is plain text (rendered as text, never as HTML). */
export type Cls = "" | "g" | "r" | "a" | "c" | "d" | "b";
export interface Seg { c: Cls; t: string }

/** Small builder for terminal output. */
export class Out {
  segs: Seg[] = [];
  s(c: Cls, t: string): this { if (t) this.segs.push({ c, t }); return this; }
  t(t: string): this { return this.s("", t); }
  nl(n = 1): this { return this.t("\n".repeat(n)); }
  hdr(title: string, sub: string, c: Cls = "a"): this { return this.nl().s(c, `  ${title}\n`).s("d", `     ${sub}\n`).nl(); }
  rule(): this { return this.s("d", `  ${"─".repeat(56)}\n`); }
  ok(msg: string, tail = ""): this { return this.t("  ").s("g", `✔ ${msg}`).s("d", tail).nl(); }
  warn(msg: string): this { return this.t("  ").s("a", "▲").t(` ${msg}\n`); }
  fail(msg: string): this { return this.t("  ").s("r", "✖").t(` ${msg}\n`); }
  note(msg: string): this { return this.s("d", `  ${msg}\n`); }
}
