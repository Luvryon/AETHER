import { add } from "../src/math";
export function testAdd() { if (add(1, 2) !== 3) throw new Error("fail"); }
