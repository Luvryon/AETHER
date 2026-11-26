import { Fragment } from "react";

/**
 * Headline split into words for the mask-rise intro. The space between words lives OUTSIDE each mask: GSAP may detach and
 * re-insert an animated element, and a whitespace text node next to it would otherwise end up on the wrong side.
 */
export function Words({ text, accentFrom }: { text: string; accentFrom?: string }) {
  const words = text.split(" ");
  const from = accentFrom ? words.indexOf(accentFrom) : -1;
  return (
    <>
      {words.map((w, i) => (
        <Fragment key={i}>
          <span className="w"><span className={`h1-word${from >= 0 && i >= from ? " accent" : ""}`}>{w}</span></span>
          {i < words.length - 1 ? " " : ""}
        </Fragment>
      ))}
    </>
  );
}
