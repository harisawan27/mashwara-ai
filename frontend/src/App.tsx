/**
 * Boardroom AI — App Router
 * ============================
 * Main application component with React Router setup.
 * Routes: / → Home, /meeting/:template → Form, /loading → Loading, /report → Report
 */

import { BrowserRouter, Routes, Route, useLocation, useNavigate } from "react-router-dom";
import { useEffect, useRef } from "react";
import Dashboard from "./pages/Dashboard";
import Settings from "./pages/Settings";
import SharedMashwaraPage from "./pages/SharedMashwaraPage";
import { useViewportHeight } from "./hooks/useViewportHeight";
import { AUTH_SESSION_EXPIRED_EVENT } from "./api/client";
import { useAuthStore } from "./store/authStore";
import { useSessionStore } from "./store/sessionStore";

function tokenExpiresAt(token: string): number | null {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const claims = JSON.parse(window.atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")));
    return typeof claims.exp === "number" ? claims.exp * 1000 : null;
  } catch {
    return null;
  }
}

function AuthSessionManager() {
  const token = useAuthStore((state) => state.token);
  const logout = useAuthStore((state) => state.logout);
  const clearSessions = useSessionStore((state) => state.clearSessions);
  const navigate = useNavigate();
  const location = useLocation();
  const handledRef = useRef(false);

  useEffect(() => {
    const handleExpired = () => {
      if (handledRef.current || !localStorage.getItem("token")) return;
      handledRef.current = true;
      const returnTo = location.pathname.startsWith("/c/") ? location.pathname : undefined;
      navigate("/signin", { replace: true, state: { sessionExpired: true, returnTo } });
      logout();
      clearSessions();
    };
    window.addEventListener(AUTH_SESSION_EXPIRED_EVENT, handleExpired);
    return () => window.removeEventListener(AUTH_SESSION_EXPIRED_EVENT, handleExpired);
  }, [clearSessions, location.pathname, logout, navigate]);

  useEffect(() => {
    if (!token) return;
    handledRef.current = false;
    const expiresAt = tokenExpiresAt(token);
    if (!expiresAt) return;

    let timer: ReturnType<typeof setTimeout>;
    const checkExpiry = () => {
      const remaining = expiresAt - Date.now();
      if (remaining <= 0) {
        window.dispatchEvent(new Event(AUTH_SESSION_EXPIRED_EVENT));
        return;
      }
      timer = setTimeout(checkExpiry, Math.min(remaining, 24 * 60 * 60 * 1000));
    };
    checkExpiry();
    return () => clearTimeout(timer);
  }, [token]);

  return null;
}

export default function App() {
  useViewportHeight();
  return (
    <BrowserRouter>
      <AuthSessionManager />
      <Routes>
        <Route path="/" element={<Dashboard />} />
        <Route path="/c/:sessionId" element={<Dashboard />} />
        <Route path="/signin" element={<Dashboard requireSignIn />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/m/:shareId" element={<SharedMashwaraPage />} />
        {/* Catch-all route to redirect back to Dashboard */}
        <Route path="*" element={<Dashboard />} />
      </Routes>
    </BrowserRouter>
  );
}
