"use client";

import { useState, type FormEvent } from "react";
import { safeNext } from "../../lib/safe-next";

/**
 * Posts to Better Auth's own endpoint rather than a server action, so every attempt passes
 * through its per-address rate limiter (lib/auth.ts).
 */
export function SignInForm({ next }: { next: string }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "").trim();
    const password = String(form.get("password") ?? "");
    if (!email || !password) {
      setError("Enter your email and password.");
      return;
    }
    setPending(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ email, password }),
      });
      if (response.ok) {
        window.location.assign(safeNext(next));
        return;
      }
      setError(signInError(response.status));
    } catch {
      setError(signInError(0));
    }
    setPending(false);
  }

  return (
    <form onSubmit={submit} className="stack" aria-describedby={error ? "sign-in-error" : undefined} noValidate>
      <label>
        Email
        <input name="email" type="email" autoComplete="username" required aria-required="true" />
      </label>
      <label>
        Password
        <input name="password" type="password" autoComplete="current-password" required aria-required="true" />
      </label>
      {error ? (
        <p id="sign-in-error" role="alert" className="error">
          {error}
        </p>
      ) : null}
      <button type="submit" disabled={pending}>
        {pending ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}

/** One message for every credential failure, so the form does not reveal which emails have accounts. */
export function signInError(status: number): string {
  if (status === 401 || status === 400 || status === 403) return "That email and password do not match an operator account.";
  if (status === 429) return "Too many sign-in attempts. Wait a minute, then try again.";
  return "Sign-in is unavailable right now. Try again in a few minutes.";
}
