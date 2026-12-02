/** Set VITE_REPO_URL at build time (the Pages workflow does this); until then the GitHub link points at Quick start. */
export const REPO: string = (import.meta.env.VITE_REPO_URL as string | undefined) ?? "https://github.com/Luvryon/AETHER";
export const REPO_READY = !!(import.meta.env.VITE_REPO_URL as string | undefined);
export const DEVPOST = "https://kiroween.devpost.com/";
