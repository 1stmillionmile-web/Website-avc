"use client";
import { useState } from "react";

export default function LoginForm({ next }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (res.ok) {
        // Second check in the browser: only ever go to a page on this same site.
        let to = "/brief";
        try {
          const u = new URL(next, window.location.origin);
          if (u.origin === window.location.origin) to = u.pathname + u.search;
        } catch {}
        window.location.replace(to);
        return;
      }
      const body = await res.json().catch(() => ({}));
      setError(body.error || "Could not log in. Try again.");
    } catch {
      setError("No connection. Try again.");
    }
    setBusy(false);
  }

  return (
    <form onSubmit={submit} className="login-form">
      {/* Hidden user name so Chrome can offer to save the password for this site. */}
      <input type="text" name="username" autoComplete="username" defaultValue="asha-team" hidden readOnly />
      <input type="password" name="password" autoComplete="current-password" placeholder="Team password"
        value={password} onChange={(e) => setPassword(e.target.value)} autoFocus required />
      <button className="primary" type="submit" disabled={busy || !password}>{busy ? "Checking…" : "Log in"}</button>
      {error && <div className="login-error" role="alert">{error}</div>}
    </form>
  );
}
