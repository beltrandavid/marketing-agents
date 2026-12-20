"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "../../lib/auth";

export interface SignInState {
  error?: string;
  email?: string;
}

/** Only same-site paths, so a crafted link cannot send an operator elsewhere after sign-in. */
function safeNext(value: FormDataEntryValue | null): string {
  const next = typeof value === "string" ? value : "";
  return next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : "/";
}

export async function signIn(_state: SignInState, formData: FormData): Promise<SignInState> {
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  if (!email || !password) return { error: "Enter your email and password.", email };
  try {
    await auth().api.signInEmail({ body: { email, password }, headers: await headers() });
  } catch {
    // One message for every failure, so the form does not reveal which emails have accounts.
    return { error: "That email and password do not match an operator account.", email };
  }
  redirect(safeNext(formData.get("next")));
}

export async function signOut(): Promise<void> {
  await auth().api.signOut({ headers: await headers() });
  redirect("/sign-in");
}
