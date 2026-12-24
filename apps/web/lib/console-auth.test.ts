import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import type {} from "@marketing-agents/db/testing";
import { signInError } from "../app/sign-in/sign-in-form";
import { guardRequest } from "./guard";
import { safeNext } from "./safe-next";

const origin = "http://localhost:3000";
let tenantsRoute: typeof import("../app/api/tenants/route");
let exportRoute: typeof import("../app/api/tenants/[tenantId]/contracts/[contractId]/export/route");
let authRoute: typeof import("../app/api/auth/[...all]/route");
let closeDatabase: () => Promise<void>;
const email = `operator-${randomUUID().slice(0, 8)}@example.test`;
const password = "correct horse battery staple";

beforeAll(async () => {
  process.env.DATABASE_URL = inject("databaseUrl");
  process.env.BETTER_AUTH_SECRET = "test-secret-that-is-at-least-thirty-two-characters";
  process.env.BETTER_AUTH_URL = origin;
  process.env.ERASURE_MARKER_KEY = "test-key-for-erased-person-markers-0123456789";
  tenantsRoute = await import("../app/api/tenants/route");
  exportRoute = await import("../app/api/tenants/[tenantId]/contracts/[contractId]/export/route");
  authRoute = await import("../app/api/auth/[...all]/route");
  const { auth } = await import("./auth");
  const { consoleDatabase } = await import("./db");
  const { createOperatorAccount } = await import("./operators");
  await createOperatorAccount(auth(), { email, name: "Test Operator", password, role: "operator" });
  closeDatabase = () => consoleDatabase().close();
});

afterAll(async () => {
  await closeDatabase?.();
});

async function signIn(withPassword: string, address = "198.51.100.1"): Promise<Response> {
  return authRoute.POST(
    new Request(`${origin}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin, "x-forwarded-for": address },
      body: JSON.stringify({ email, password: withPassword }),
    }),
  );
}

function sessionCookie(response: Response): string {
  const cookies = response.headers.getSetCookie();
  const session = cookies.find((cookie) => cookie.startsWith("better-auth.session_token="));
  if (!session) throw new Error("no session cookie");
  return session.split(";")[0]!;
}

describe("msf WI-05-T01: unauthenticated requests are refused", () => {
  it("redirects a console page to sign-in when there is no session", () => {
    const response = guardRequest(new NextRequest(`${origin}/tenants/${randomUUID()}`));
    expect(response.status).toBe(307);
    expect(new URL(response.headers.get("location")!).pathname).toBe("/sign-in");
  });

  it("keeps the query string in the path to return to after sign-in", () => {
    const response = guardRequest(new NextRequest(`${origin}/tenants/abc?tab=contracts&page=2`));
    expect(new URL(response.headers.get("location")!).searchParams.get("next")).toBe("/tenants/abc?tab=contracts&page=2");
  });

  it("only returns to same-site paths after sign-in", () => {
    expect(safeNext("/tenants/abc?x=1")).toBe("/tenants/abc?x=1");
    for (const unsafe of ["https://evil.example", "//evil.example", "/\\evil.example", "/\t/evil.example", "/\n/x", "", undefined]) {
      expect(safeNext(unsafe)).toBe("/");
    }
  });

  it("answers 401 with no data on an API route when there is no session", async () => {
    const proxied = guardRequest(new NextRequest(`${origin}/api/tenants`));
    expect(proxied.status).toBe(401);
    expect(await proxied.json()).toEqual({ error: "unauthorized" });

    // The route handler refuses on its own too, so a request that skips the proxy gets nothing.
    const direct = await tenantsRoute.GET(new Request(`${origin}/api/tenants`));
    expect(direct.status).toBe(401);
    expect(await direct.json()).toEqual({ error: "unauthorized" });
    const exported = await exportRoute.GET(new Request(`${origin}/api/tenants/x/contracts/y/export`), {
      params: Promise.resolve({ tenantId: randomUUID(), contractId: randomUUID() }),
    });
    expect(exported.status).toBe(401);
  });

  it("refuses a forged session cookie at the route handler", async () => {
    const forged = await tenantsRoute.GET(
      new Request(`${origin}/api/tenants`, { headers: { cookie: "better-auth.session_token=forged.value" } }),
    );
    expect(forged.status).toBe(401);
  });

  it("refuses a wrong password and has no public sign-up", async () => {
    expect((await signIn("wrong password entirely")).ok).toBe(false);
    const signUp = await authRoute.POST(
      new Request(`${origin}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({ email: "stranger@example.test", password: "a long enough password", name: "Stranger" }),
      }),
    );
    expect(signUp.ok).toBe(false);
  });

  it("rate-limits repeated sign-in attempts from one address and says so", async () => {
    const address = "203.0.113.77";
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) statuses.push((await signIn("wrong password entirely", address)).status);
    expect(statuses.slice(0, 5).every((status) => status !== 429)).toBe(true);
    expect(statuses[5]).toBe(429);
    // The count lives in the database, so every console instance sees it.
    const { consoleDatabase } = await import("./db");
    const { sql } = await import("drizzle-orm");
    const rows = await consoleDatabase().db.execute(sql`SELECT count FROM auth_rate_limits WHERE key LIKE ${`%${address}%`}`);
    expect(rows.rows.length).toBeGreaterThan(0);
    expect(signInError(429)).toMatch(/Too many/);
    expect(signInError(401)).toMatch(/do not match/);
    expect(signInError(500)).toMatch(/unavailable/);
  });

  it("lets a signed-in operator through, and leaves sign-in and health public", async () => {
    const response = await signIn(password);
    expect(response.ok).toBe(true);
    const cookie = sessionCookie(response);
    const tenants = await tenantsRoute.GET(new Request(`${origin}/api/tenants`, { headers: { cookie } }));
    expect(tenants.status).toBe(200);
    expect(await tenants.json()).toHaveProperty("tenants");
    expect(guardRequest(new NextRequest(`${origin}/sign-in`)).headers.get("x-middleware-next")).toBe("1");
    expect(guardRequest(new NextRequest(`${origin}/api/health`)).headers.get("x-middleware-next")).toBe("1");
  });
});

describe("msf WI-05-T01: operator accounts", () => {
  it("refuses to create an operator with a malformed email", async () => {
    const { auth } = await import("./auth");
    const { createOperatorAccount } = await import("./operators");
    await expect(
      createOperatorAccount(auth(), { email: "not-an-email", name: "Bad Address", password: "a-long-enough-password", role: "operator" }),
    ).rejects.toThrow(/Not a valid email/);
  });
});

describe("msf WI-05-T01: console configuration", () => {
  it("requires the public origin in production", async () => {
    const { loadConsoleConfig } = await import("@marketing-agents/core");
    const base = { DATABASE_URL: "postgres://u:p@localhost:5432/db", BETTER_AUTH_SECRET: "x".repeat(32), ERASURE_MARKER_KEY: "k".repeat(32) };
    expect(() => loadConsoleConfig({ ...base, NODE_ENV: "production" })).toThrow(/BETTER_AUTH_URL/);
    expect(loadConsoleConfig({ ...base, NODE_ENV: "development" }).BETTER_AUTH_URL).toBeUndefined();
    // The console erases people, so it cannot start without the key that remembers them.
    expect(() => loadConsoleConfig({ ...base, ERASURE_MARKER_KEY: "too short" })).toThrow(/ERASURE_MARKER_KEY/);
    expect(() => loadConsoleConfig({ ...base, ERASURE_MARKER_KEY: undefined })).toThrow(/ERASURE_MARKER_KEY/);
  });
});

describe("msf WI-05-T01: only admins change the kill switch", () => {
  it("refuses an operator and allows an admin", async () => {
    const { assertCanChangeKillSwitch, AdminRequiredError } = await import("./roles");
    expect(() => assertCanChangeKillSwitch({ role: "operator" })).toThrow(AdminRequiredError);
    expect(() => assertCanChangeKillSwitch({ role: "admin" })).not.toThrow();
  });
});
