import { callAI, MODEL, providerAllowed, privacyMode, isLocalBaseUrl } from "../services/ai";
import { hasAI } from "../lib/ui";
import { redactSecrets } from "../core/redact";

/** Capability hints used for routing (context size, tool support, etc.). */
export interface ProviderCapabilities {
  maxContextTokens: number;
  supportsTools: boolean;
  supportsJsonMode: boolean;
  localOnly: boolean;
}

/** A model backend. Output is ALWAYS untrusted text: callers validate it before acting. */
export interface Provider {
  id: string;
  available(): boolean;
  capabilities(): ProviderCapabilities;
  complete(system: string, user: string, temperature?: number): Promise<string | null>;
}

const DEFAULT_CAPS: ProviderCapabilities = {
  maxContextTokens: 32_000,
  supportsTools: false,
  supportsJsonMode: true,
  localOnly: false,
};

function capsForModel(model: string): ProviderCapabilities {
  const m = model.toLowerCase();
  if (m.includes("nemotron") || m.includes("70b") || m.includes("405b")) {
    return { ...DEFAULT_CAPS, maxContextTokens: 128_000 };
  }
  if (m.includes("mini") || m.includes("nano") || m.includes("8b")) {
    return { ...DEFAULT_CAPS, maxContextTokens: 16_000 };
  }
  return { ...DEFAULT_CAPS };
}

/** Nebius / any OpenAI-compatible endpoint, through the existing hardened client. */
export class OpenAICompatProvider implements Provider {
  id = `openai-compatible:${MODEL}`;
  private maxRetries: number;
  constructor(opts: { maxRetries?: number } = {}) {
    this.maxRetries = Math.max(0, Math.min(2, opts.maxRetries ?? 0));
  }
  available(): boolean { return hasAI() && providerAllowed(); }
  capabilities(): ProviderCapabilities {
    return { ...capsForModel(MODEL), localOnly: privacyMode() === "local-only" || isLocalBaseUrl() };
  }
  async complete(system: string, user: string, temperature = 0.3): Promise<string | null> {
    let last: string | null = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      last = await callAI(system, redactSecrets(user), temperature);
      if (last !== null) return last;
    }
    return last;
  }
}

export class ScriptedProvider implements Provider {
  id = "scripted";
  calls: { system: string; user: string }[] = [];
  constructor(private script: (system: string, user: string, call: number) => string | null) {}
  available(): boolean { return true; }
  capabilities(): ProviderCapabilities { return { ...DEFAULT_CAPS, maxContextTokens: 8_000, localOnly: true }; }
  async complete(system: string, user: string): Promise<string | null> {
    this.calls.push({ system, user });
    return this.script(system, user, this.calls.length);
  }
}

export class NoProvider implements Provider {
  id = "none";
  available(): boolean { return false; }
  capabilities(): ProviderCapabilities { return { ...DEFAULT_CAPS, maxContextTokens: 0, localOnly: true }; }
  async complete(): Promise<string | null> { return null; }
}

export const defaultProvider = (): Provider => (hasAI() ? new OpenAICompatProvider() : new NoProvider());

export function selectProvider(task: { needsLargeContext?: boolean; preferLocal?: boolean }): Provider {
  const p = defaultProvider();
  if (!p.available()) return new NoProvider();
  const caps = p.capabilities();
  if (task.preferLocal && !caps.localOnly && privacyMode() === "local-only") return new NoProvider();
  return p;
}

/** Never throws: a provider failure degrades to the deterministic path and is reported. */
export async function tryComplete(p: Provider, system: string, user: string, temperature?: number): Promise<{ text: string | null; error?: string; usedAI: boolean }> {
  if (!p.available()) return { text: null, usedAI: false };
  try {
    const text = await p.complete(redactSecrets(system), redactSecrets(user), temperature);
    return { text, usedAI: text !== null };
  } catch (e) {
    return { text: null, error: redactSecrets(e instanceof Error ? e.message : String(e)), usedAI: false };
  }
}

export { extractJson } from "../services/ai";
