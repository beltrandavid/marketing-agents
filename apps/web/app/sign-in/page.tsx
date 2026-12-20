import { safeNext } from "../../lib/safe-next";
import { SignInForm } from "./sign-in-form";

export const metadata = { title: "Sign in — Operator Console" };

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  return (
    <main className="narrow">
      <h1>Operator console</h1>
      <p>Sign in with the account an admin created for you. There is no public sign-up.</p>
      <SignInForm next={safeNext(next)} />
    </main>
  );
}
