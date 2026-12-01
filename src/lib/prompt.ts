import * as readline from "readline";
import type { Prompter, Choice } from "../engine/git/prompter";
import { theme } from "./ui";

/** Readline prompter for a real terminal. One interface for the whole session so piped/buffered input is not lost. */
export class ReadlinePrompter implements Prompter {
  private rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  private closed = false;
  constructor() { this.rl.on("close", () => { this.closed = true; }); }
  close(): void { if (!this.closed) this.rl.close(); }
  private ask(q: string): Promise<string> {
    if (this.closed) return Promise.resolve("");
    return new Promise((res) => { const onClose = (): void => res(""); this.rl.once("close", onClose); this.rl.question(q, (a) => { this.rl.off("close", onClose); res(a.trim()); }); });
  }
  async select<T>(question: string, choices: Choice<T>[]): Promise<T> {
    console.log(theme.brand.bold(`\n  ${question}`));
    choices.forEach((c, i) => console.log(`   ${theme.brand(`[${i + 1}]`)} ${c.label}`));
    for (let tries = 0; tries < 5; tries++) {
      const n = Number(await this.ask(theme.dim("  › ")));
      if (Number.isInteger(n) && n >= 1 && n <= choices.length) return choices[n - 1].value;
      if (this.closed) break;
      console.log(theme.warn(`  Enter a number 1-${choices.length}.`));
    }
    return choices[choices.length - 1].value; // last choice is always the safe "skip"/quit in OATH menus
  }
  async multiselect<T>(question: string, choices: Choice<T>[]): Promise<T[]> {
    console.log(theme.brand.bold(`\n  ${question}`));
    choices.forEach((c, i) => console.log(`   ${theme.brand(`[${i + 1}]`)} ${c.checked ? "[x]" : "[ ]"} ${c.label}`));
    const a = (await this.ask(theme.dim("  numbers (e.g. 1 3 4), 'all', 'none', Enter = defaults › "))).toLowerCase();
    if (!a) return choices.filter((c) => c.checked).map((c) => c.value);
    if (a === "all") return choices.map((c) => c.value);
    if (a === "none") return [];
    return a.split(/[\s,]+/).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= choices.length).map((n) => choices[n - 1].value);
  }
  async confirm(question: string, def = false): Promise<boolean> {
    const a = (await this.ask(`\n  ${theme.accent("?")} ${question} ${theme.dim(def ? "[Y/n]" : "[y/N]")} `)).toLowerCase();
    return a === "" ? def : a === "y" || a === "yes";
  }
  async input(question: string, def = ""): Promise<string> {
    const a = await this.ask(`  ${theme.brand("›")} ${question}${def ? theme.dim(` (${def})`) : ""}: `);
    return a === "" ? def : a;
  }
}
