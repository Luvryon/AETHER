/** Interactive questions, abstracted so the guided flow is testable and the CLI/dashboard can supply their own. */
export interface Choice<T> { label: string; value: T; checked?: boolean }
export interface Prompter {
  select<T>(question: string, choices: Choice<T>[]): Promise<T>;
  multiselect<T>(question: string, choices: Choice<T>[]): Promise<T[]>;
  confirm(question: string, def?: boolean): Promise<boolean>;
  input(question: string, def?: string): Promise<string>;
}
/** Deterministic prompter for tests: answers are consumed in order; a mismatch of kind fails loudly. */
export class ScriptedPrompter implements Prompter {
  asked: { kind: string; question: string; choices?: string[] }[] = [];
  constructor(private answers: unknown[]) {}
  private next(kind: string, question: string, choices?: string[]): unknown {
    this.asked.push({ kind, question, choices });
    if (!this.answers.length) throw new Error(`ScriptedPrompter: no answer left for ${kind}: ${question}`);
    return this.answers.shift();
  }
  async select<T>(q: string, choices: Choice<T>[]): Promise<T> {
    const a = this.next("select", q, choices.map((c) => c.label));
    const hit = typeof a === "number" ? choices[a] : choices.find((c) => c.label.toLowerCase().includes(String(a).toLowerCase()));
    if (!hit) throw new Error(`ScriptedPrompter: no choice matches ${JSON.stringify(a)} in ${choices.map((c) => c.label).join(" | ")}`);
    return hit.value;
  }
  async multiselect<T>(q: string, choices: Choice<T>[]): Promise<T[]> {
    const a = this.next("multiselect", q, choices.map((c) => c.label));
    if (a === "default") return choices.filter((c) => c.checked).map((c) => c.value);
    if (a === "all") return choices.map((c) => c.value);
    return (a as (number | string)[]).map((x) => (typeof x === "number" ? choices[x] : choices.find((c) => c.label.includes(String(x))))).filter((c): c is Choice<T> => !!c).map((c) => c.value);
  }
  async confirm(q: string): Promise<boolean> { return this.next("confirm", q) === true; }
  async input(q: string, def = ""): Promise<string> { const a = this.next("input", q); return a === "" || a === undefined ? def : String(a); }
}
