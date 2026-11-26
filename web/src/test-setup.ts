// jsdom has no matchMedia; GSAP reads it while it is being imported, so it must exist before any test file loads.
window.matchMedia = ((q: string) => ({
  matches: false, media: q, onchange: null,
  addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;
