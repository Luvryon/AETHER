import { add, Calculator } from "./math";
import { format } from "../lib/format";
export function run(a: number, b: number) {
  const c = new Calculator();
  return format(add(a, b) + c.sum([a, b]));
}
