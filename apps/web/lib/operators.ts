import type { Auth } from "./auth";

/**
 * Create an operator with an email and password. Sign-up is disabled for the public endpoint, so
 * this writes through Better Auth's own adapter and password hasher instead.
 */
export async function createOperatorAccount(
  auth: Auth,
  input: { email: string; name: string; password: string; role: "operator" | "admin" },
) {
  const context = await auth.$context;
  const email = input.email.trim().toLowerCase();
  if (input.password.length < 12) throw new Error("The password must be at least 12 characters");
  if (await context.internalAdapter.findUserByEmail(email)) throw new Error(`An operator with email ${email} already exists`);
  const user = await context.internalAdapter.createUser(
    { email, name: input.name.trim(), emailVerified: true, role: input.role },
    { method: "admin" },
  );
  await context.internalAdapter.linkAccount({
    userId: user.id,
    providerId: "credential",
    accountId: user.id,
    password: await context.password.hash(input.password),
  });
  return user;
}
