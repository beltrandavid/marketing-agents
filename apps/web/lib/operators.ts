import { isEmailAddress } from "@marketing-agents/core";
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
  // Better Auth's sign-in rejects a malformed address, so an account created with one could never sign in.
  if (!isEmailAddress(email)) throw new Error(`Not a valid email address: ${input.email}`);
  if (input.password.length < 12) throw new Error("The password must be at least 12 characters");
  if (input.password.length > 128) throw new Error("The password must be at most 128 characters");
  if (await context.internalAdapter.findUserByEmail(email)) throw new Error(`An operator with email ${email} already exists`);
  // Hash before writing anything, so a hashing failure leaves no user behind.
  const hash = await context.password.hash(input.password);
  const user = await context.internalAdapter.createUser(
    { email, name: input.name.trim(), emailVerified: true, role: input.role },
    { method: "admin" },
  );
  try {
    await context.internalAdapter.linkAccount({ userId: user.id, providerId: "credential", accountId: user.id, password: hash });
  } catch (error) {
    // Without its credential the user could never sign in but would block the email; remove it.
    await context.internalAdapter.deleteUser(user.id);
    throw new Error(`Could not save the password for ${email}; no account was created`, { cause: error });
  }
  return user;
}
