// Minimal JSON-Schema subset validator for MCP/HTTP inputs (no dependency): object, string, boolean, integer, array of strings, enum.
export interface Schema { type: "object"; properties: Record<string, Prop>; required?: string[]; additionalProperties?: boolean }
export interface Prop { type?: "string" | "boolean" | "integer" | "array" | "object"; description?: string; enum?: string[]; maxLength?: number; minLength?: number; minimum?: number; maximum?: number; items?: { type: "string"; maxLength?: number }; maxItems?: number }

/** Returns a human-readable problem, or null when the arguments are valid. Never throws. */
export function validateArgs(schema: Schema, args: unknown): string | null {
  if (!args || typeof args !== "object" || Array.isArray(args)) return "arguments must be an object";
  const a = args as Record<string, unknown>; const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
  for (const r of schema.required ?? []) if (a[r] === undefined || a[r] === null) return `"${r}" is required`;
  if (schema.additionalProperties === false) for (const k of Object.keys(a)) if (!Object.prototype.hasOwnProperty.call(schema.properties, k)) return `unknown argument "${k}" (allowed: ${Object.keys(schema.properties).join(", ")})`;
  for (const [k, p] of Object.entries(schema.properties)) {
    const v = a[k]; if (v === undefined) continue;
    if (p.type === "string") { if (typeof v !== "string") return `"${k}" must be a string`; if (v.includes("\0")) return `"${k}" contains a NUL byte`; if (p.maxLength !== undefined && v.length > p.maxLength) return `"${k}" is longer than ${p.maxLength} characters`; if (p.minLength !== undefined && v.length < p.minLength) return `"${k}" must not be empty`; if (p.enum && !p.enum.includes(v)) return `"${k}" must be one of: ${p.enum.join(", ")}`; }
    else if (p.type === "boolean") { if (typeof v !== "boolean") return `"${k}" must be true or false`; }
    else if (p.type === "integer") { if (typeof v !== "number" || !Number.isInteger(v)) return `"${k}" must be an integer`; if (p.minimum !== undefined && v < p.minimum) return `"${k}" must be >= ${p.minimum}`; if (p.maximum !== undefined && v > p.maximum) return `"${k}" must be <= ${p.maximum}`; }
    else if (p.type === "array") { if (!Array.isArray(v)) return `"${k}" must be an array`; if (p.maxItems !== undefined && v.length > p.maxItems) return `"${k}" has more than ${p.maxItems} items`; for (const i of v) { if (typeof i !== "string") return `every item of "${k}" must be a string`; if (i.includes("\0")) return `"${k}" contains a NUL byte`; if (p.items?.maxLength !== undefined && i.length > p.items.maxLength) return `an item of "${k}" is too long`; } }
    else if (p.type === "object") { if (!v || typeof v !== "object" || Array.isArray(v)) return `"${k}" must be an object`; }
  }
  return null;
}
