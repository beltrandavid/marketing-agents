import Link from "next/link";
import type { ReactNode } from "react";
import { requireOperator } from "../../lib/session";
import { signOut } from "../sign-in/actions";

export const dynamic = "force-dynamic";

export default async function ConsoleLayout({ children }: { children: ReactNode }) {
  const operator = await requireOperator();
  return (
    <>
      <header className="top">
        <nav aria-label="Console">
          <Link href="/">
            <strong>Operator console</strong>
          </Link>
        </nav>
        <nav aria-label="Account">
          <span className="muted">
            {operator.name} ({operator.role})
          </span>
          <form action={signOut}>
            <button type="submit" className="secondary">
              Sign out
            </button>
          </form>
        </nav>
      </header>
      {children}
    </>
  );
}
