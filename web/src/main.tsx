import React from "react";
import ReactDOM from "react-dom/client";
import { MotionConfig } from "framer-motion";
import App from "./App";
import { API_ORIGIN } from "./config";
import { AppErrorBoundary } from "./components/AppErrorBoundary";
import { AuthProvider } from "./features/auth/AuthProvider";
import "./styles.css";
import "./features/home/new-theme.css";

// Start waking the remote API while the learner reads the landing page or signs in.
if (import.meta.env.PROD && API_ORIGIN.startsWith("https://")) {
  void fetch(`${API_ORIGIN}/api/health`, {
    credentials: "omit",
    signal: AbortSignal.timeout?.(60000),
  }).catch(() => undefined);
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {/* Nothing above this line can fail silently: a lazy chunk that will not
        load shows a reload instead of a blank page. */}
    <AppErrorBoundary>
      {/* Framer's animations ignore the CSS `prefers-reduced-motion` block, so
          the setting is honoured here instead: movement and layout animations
          are dropped for a learner who asked the system for less motion. */}
      <MotionConfig reducedMotion="user">
        <AuthProvider>
          <App />
        </AuthProvider>
      </MotionConfig>
    </AppErrorBoundary>
  </React.StrictMode>,
);
