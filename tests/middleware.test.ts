import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "../middleware";

const originalUsername = process.env.ADMIN_USERNAME;
const originalPassword = process.env.ADMIN_PASSWORD;

function requestWithAuth(header?: string): NextRequest {
  return new NextRequest("https://example.com/", {
    headers: header ? { authorization: header } : undefined
  });
}

function basicHeader(user: string, pass: string): string {
  return `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
}

describe("middleware", () => {
  afterEach(() => {
    process.env.ADMIN_USERNAME = originalUsername;
    process.env.ADMIN_PASSWORD = originalPassword;
  });

  it("passes every request through when no admin credentials are configured", () => {
    delete process.env.ADMIN_USERNAME;
    delete process.env.ADMIN_PASSWORD;

    const response = middleware(requestWithAuth());

    expect(response.status).toBe(200);
  });

  it("rejects a request with no Authorization header", () => {
    process.env.ADMIN_USERNAME = "admin";
    process.env.ADMIN_PASSWORD = "secret";

    const response = middleware(requestWithAuth());

    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain("Basic");
  });

  it("rejects wrong credentials", () => {
    process.env.ADMIN_USERNAME = "admin";
    process.env.ADMIN_PASSWORD = "secret";

    const response = middleware(requestWithAuth(basicHeader("admin", "wrong")));

    expect(response.status).toBe(401);
  });

  it("accepts correct credentials", () => {
    process.env.ADMIN_USERNAME = "admin";
    process.env.ADMIN_PASSWORD = "secret";

    const response = middleware(requestWithAuth(basicHeader("admin", "secret")));

    expect(response.status).toBe(200);
  });
});
