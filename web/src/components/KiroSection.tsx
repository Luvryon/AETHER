import { kiro } from "../content";

export function KiroSection() {
  return (
    <section className="s5" id="kiro" aria-labelledby="h-kiro">
      <div className="wrap">
        <h2 id="h-kiro" data-reveal>{kiro.h2}</h2>
        <p className="sub" data-reveal>{kiro.sub}</p>
        <div className="two kiro-grid">
          <pre className="tree" aria-label="The .kiro directory">
            {kiro.tree.map(([a, b]) => <span key={a}>{a}{b && <em>{"  "}{b}</em>}{"\n"}</span>)}
          </pre>
          <ul className="points">
            {kiro.points.map((p) => <li key={p.title} data-reveal><b>{p.title}</b>{p.body}</li>)}
          </ul>
        </div>
      </div>
    </section>
  );
}
