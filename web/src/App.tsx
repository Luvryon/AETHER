import { useEffect } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Masthead } from "./components/Masthead";
import { Footer } from "./components/Footer";
import { Home } from "./pages/Home";
import { TerminalPage } from "./pages/TerminalPage";
import { PlaygroundPage } from "./pages/PlaygroundPage";
import { DashboardPage } from "./pages/DashboardPage";

function ScrollManager() {
  const { pathname, state } = useLocation();
  useEffect(() => {
    const id = (state as { scrollTo?: string } | null)?.scrollTo;
    if (id) { requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" })); return; }
    window.scrollTo(0, 0);
  }, [pathname, state]);
  return null;
}

export function App() {
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <ScrollManager />
      <Masthead />
      <main id="main">
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/terminal" element={<TerminalPage />} />
          <Route path="/playground" element={<PlaygroundPage />} />
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
      <Footer />
    </>
  );
}
