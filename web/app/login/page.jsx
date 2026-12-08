// Login page: one team password. The browser then stays logged in (renewed on every visit).
import LoginForm from "@/components/LoginForm";
import { safeNext } from "@/lib/session";

export const metadata = { title: "Log in · Startup Radar" };

export default async function LoginPage({ searchParams }) {
  const sp = await searchParams;
  const next = safeNext(typeof sp?.next === "string" ? sp.next : "");
  return (
    <div className="login-wrap">
      <div className="login-card">
        <h1>Startup Radar</h1>
        <p className="sub">Enter the Asha team password. This browser will remember you, so you only do this once.</p>
        <LoginForm next={next} />
      </div>
    </div>
  );
}
