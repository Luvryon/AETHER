// Renders src/content.ts to copy.md so the Taste Skill copy linter can check the words of the page.
import { writeFileSync } from "node:fs";
const c = await import("../src/content.ts");
const L = [];
L.push(`# ${c.hero.h1}`, "", c.hero.lede, "", `[${c.hero.primary.label}](#start)`, `[${c.hero.secondary.label}](/terminal)`, "");
c.hero.proof.forEach((p) => L.push(`- ${p}`));
L.push("", `## ${c.commands.h2}`, "", c.commands.sub, "");
c.commands.rows.forEach((r) => L.push(`### ${r.name} and ${r.also}`, "", r.body, ""));
L.push(`## ${c.offline.h2}`, "", c.offline.sub, "", `### ${c.offline.without.title}`, "");
c.offline.without.items.forEach((i) => L.push(`- ${i}`));
L.push("", `### ${c.offline.with.title}`, "");
c.offline.with.items.forEach((i) => L.push(`- ${i}`));
L.push("", `## ${c.kiro.h2}`, "", c.kiro.sub, "");
c.kiro.points.forEach((p) => L.push(`### ${p.title}`, "", p.body, ""));
L.push(`## ${c.start.h2}`, "", c.start.sub, "", "", c.statement.lines.map((line) => line.map((x) => x.w).join(" ")).join(". "), "", c.statement.fact, "");
writeFileSync(new URL("../copy.md", import.meta.url), L.join("\n"));
console.log("copy.md written (" + L.join(" ").split(/\s+/).length + " words)");
