export function add(a: number, b: number): number { return a + b; }
export function multiply(a: number, b: number): number { return a * b; }
export class Calculator { sum(xs: number[]) { return xs.reduce((s, x) => s + x, 0); } }
