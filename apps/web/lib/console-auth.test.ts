import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import type {} from "@marketing-agents/db/testing";
import { guardRequest } from "./guard";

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

async function signIn(withPassword: string): Promise<Response> {
  return authRoute.POST(
    new Request(`${origin}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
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
