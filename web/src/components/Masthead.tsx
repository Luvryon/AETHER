import { useState } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import { LogoMark } from "./Logo";
import { REPO, REPO_READY } from "../lib/config";

const SECTIONS = [
  { label: "Commands", id: "rituals" },
  { label: "Built with Kiro", id: "kiro" },
  { label: "Quick start", id: "start" },
] as const;

export function Masthead() {
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  const navigate = useNavigate();

  const go = (id: string) => (e: React.MouseEvent) => {
    e.preventDefault(); setOpen(false);
    if (pathname === "/") document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
    else navigate("/", { state: { scrollTo: id } });
  };
  const gh = REPO_READY
    ? { href: REPO, target: "_blank", rel: "noopener noreferrer" }
    : { href: "#/", onClick: go("start") };

  return (
    <header className={`masthead${open ? " open" : ""}`} id="masthead">
      <div className="mast-meta">
        <div className="wrap">
          <span className="live"><i />offline-first · v3.0</span>
          <span>Built for Kiroween 2026</span>
        </div>
      </div>
      <div className="wrap mast-main">
        <Link className="logo" to="/" aria-label="AETHER, the haunted terminal: home">
          <LogoMark />
          <span className="logo-word"><b>AETHER</b><small>the haunted terminal</small></span>
        </Link>
        <button className="nav-toggle" type="button" aria-expanded={open} aria-controls="mast-nav" onClick={() => setOpen((o) => !o)}>Menu</button>
        <nav className="mast-nav" id="mast-nav" aria-label="Primary">
          <NavLink to="/terminal" onClick={() => setOpen(false)}>Terminal</NavLink>
          <NavLink to="/playground" onClick={() => setOpen(false)}>Playground</NavLink>
          <NavLink to="/dashboard" onClick={() => setOpen(false)}>Dashboard</NavLink>
          {SECTIONS.map((s) => <a key={s.id} href="#/" onClick={go(s.id)}>{s.label}</a>)}
          <a className="only-mobile" {...gh}>GitHub ↗</a>
        </nav>
        <div className="mast-actions"><a className="gh-btn" {...gh}>GitHub <span aria-hidden="true">↗</span></a></div>
      </div>
    </header>
  );
}
