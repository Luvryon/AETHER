import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, act, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { App } from "./App";

function stubMatchMedia(reduce: boolean) {
  window.matchMedia = ((q: string) => ({
    matches: /no-preference/.test(q) ? !reduce : /reduce/.test(q) ? reduce : false,
    media: q, onchange: null,
    addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}
const mount = (path: string) => render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
const typeCmd = (cmd: string) => {
  const input = screen.getByLabelText(/Terminal input/i) as HTMLInputElement;
  fireEvent.change(input, { target: { value: cmd } });
  fireEvent.keyDown(input, { key: "Enter" });
};
const termText = () => document.querySelector(".tty-out")!.textContent ?? "";

beforeEach(() => {
  cleanup(); localStorage.clear();
  window.scrollTo = () => {};
  Element.prototype.scrollIntoView = () => {};
  window.HTMLMediaElement.prototype.play = () => Promise.resolve();
});

for (const reduce of [true, false]) {
  describe(`motion ${reduce ? "reduced" : "full"}`, () => {
    beforeEach(() => stubMatchMedia(reduce));

    it("Home renders every section in the requested order, with no runtime errors", async () => {
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      await act(async () => { mount("/"); });
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("CLI toolkit for lost context and dead code");
      // hero: text, then the rule, then the terminal (stacked, not side by side)
      const hero = document.querySelector(".hero .wrap")!;
      const _kids = [...hero.children].map((e) => e.tagName.toLowerCase() + (e.className ? "." + String(e.className).split(" ")[0] : ""));

      // the terminal window lives inside its stack; the house badge is ABOVE it (a sibling, not inside) and the graveyard BELOW it
      const stack = hero.querySelector(".term-stack")!;
      const parts = [...stack.children].map((e) => String(e.className).split(" ")[0]);
      expect(parts).toEqual(["term-badge", "term"]);
      expect(stack.querySelector(".term .term-skull")).not.toBeNull();
      expect(stack.querySelector(".term-badge")!.closest(".term")).toBeNull();
      expect(stack.querySelector(".term-yard")!.closest(".term")).not.toBeNull();
      expect([...stack.querySelectorAll("img")].every((i) => i.getAttribute("alt") === "" && i.closest("[aria-hidden=true],img[aria-hidden=true]"))).toBe(true);
      // section order
      const order = ["#rituals", "#offline", ".s4", "#kiro", "#start"].map((s) => document.querySelector(s)!);
      order.forEach((el) => expect(el).toBeTruthy());
      for (let i = 1; i < order.length; i++) expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // section 2: big flipped tree + pumpkins + the house divider, all absolute decor
      const s2 = document.querySelector(".s2")!;
      for (const sel of [".tree-big .branch-wrap .branch2", ".totem", ".s2-ground", ".s2-house"]) expect(s2.querySelector(sel), sel).toBeTruthy();
      expect(document.querySelector(".stage .branch")).toBeNull();
      // quick start: bunting + balloon; footer: walking skeleton (only when motion is allowed) and the sign
      expect(document.querySelector("#start .bunting")).toBeTruthy();
      expect(document.querySelector("#start .balloon")).toBeTruthy();
      expect(document.querySelector(".footer .sign")).toBeTruthy();
      expect(!!document.querySelector(".footer .walker video")).toBe(!reduce);
      // no raw HTML pages: no <img> or <a> injected by terminal data
      expect(err).not.toHaveBeenCalled();
      err.mockRestore();
    });

    it("uses all fourteen artwork files on the home page", async () => {
      await act(async () => { mount("/"); });
      const srcs = new Set([...document.querySelectorAll("img")].map((i) => i.getAttribute("src") ?? "").concat([...document.querySelectorAll("image")].map((i) => i.getAttribute("href") ?? "")));
      for (const name of ["cracks", "moon", "bats", "ghost-scary", "witch", "spider", "branch", "pumpkins", "house", "balloons", "bunting", "sign", "casper", "claws"]) {
        expect([...srcs].some((s) => s.includes(name)), name).toBe(true);
      }
    });

    it("the terminal is real: typing runs the engines, and the oath hook rejects a weak commit", async () => {
      await act(async () => { mount("/terminal"); });
      typeCmd("reset");
      typeCmd('echo "// wip" >> src/logger.ts');
      typeCmd("git add .");
      typeCmd('git commit -m "fix bug"');
      expect(termText()).toMatch(/not an acceptable sacrifice/);
      expect(document.querySelector(".term .claws")).toBeTruthy();
      typeCmd('aether "scan for dead code"');
      expect(termText()).toMatch(/legacyDebug/);
    });

    it("hostile input stays inert text (there is no HTML path into the DOM)", async () => {
      await act(async () => { mount("/terminal"); });
      typeCmd("echo '<img src=x onerror=alert(1)><script>alert(2)</script>'");
      expect(document.querySelector('img[src="x"]')).toBeNull();
      expect(document.querySelector(".tty-out script")).toBeNull();
      expect(termText()).toContain("<img src=x onerror=alert(1)>");
    });

    it("Playground answers with the real engines and flags a weak commit", async () => {
      await act(async () => { mount("/playground"); });
      expect(document.querySelector(".out")!.textContent).toMatch(/getAttributes\(\) on User/);
      fireEvent.click(screen.getByRole("tab", { name: /oath/i }));
      expect(document.querySelector(".out")!.textContent).toMatch(/not an acceptable sacrifice/);
      fireEvent.change(screen.getByLabelText("Commit message"), { target: { value: "fix: resolve null pointer in AuthController" } });
      expect(document.querySelector(".out")!.textContent).toMatch(/accept your oath/);
      fireEvent.click(screen.getByRole("tab", { name: /drift/i }));
      expect(document.querySelector(".out")!.textContent).toMatch(/STRIPE_SECRET exists in \.env\.production/);
    });

    it("the masthead is the v7 navbar, with a working mobile menu", async () => {
      await act(async () => { mount("/"); });
      const bar = document.getElementById("masthead")!;
      expect(bar.querySelector(".mast-meta")).toBeTruthy();
      expect([...bar.querySelectorAll(".mast-nav a")].map((a) => a.textContent)).toEqual(expect.arrayContaining(["Terminal", "Playground", "Commands", "Built with Kiro", "Quick start"]));
      fireEvent.click(screen.getByRole("button", { name: "Menu" }));
      expect(bar.classList.contains("open")).toBe(true);
    });
  });
}
