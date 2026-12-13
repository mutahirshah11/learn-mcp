import { describe, expect, it } from "vitest";
import {
  createTenantEnvelope,
  tenantKey,
  tenantObjectName,
} from "../../src/tenant.js";

describe("Multi-Tenant Isolation Helpers (Step 21 Capstone)", () => {
  it("prefixes every KV key with org:<orgId> and separates companies cleanly", () => {
    const keyA = tenantKey({ orgId: "org_7e6d8b8779bc" }, "settings");
    const keyB = tenantKey({ orgId: "org_beta_distributors" }, "settings");
    expect(keyA).toBe("org:org_7e6d8b8779bc:settings");
    expect(keyB).toBe("org:org_beta_distributors:settings");
    expect(keyA).not.toBe(keyB);
  });

  it("prefixes Durable Object names with org:<orgId>:user:<userId>", () => {
    const objA = tenantObjectName({ orgId: "org_a", userId: "u_1" }, "user");
    const objB = tenantObjectName({ orgId: "org_b", userId: "u_1" }, "user");
    expect(objA).toBe("org:org_a:user:u_1");
    expect(objB).toBe("org:org_b:user:u_1");
    expect(objA).not.toBe(objB);
  });

  it("rejects separator injection and path traversal in tenant key segments", () => {
    expect(() => tenantKey({ orgId: "org_a:org_b" }, "settings")).toThrow();
    expect(() => tenantKey({ orgId: "org_a" }, "../other")).toThrow();
    expect(() =>
      createTenantEnvelope({ orgId: "org_a", userId: "user:evil" }),
    ).toThrow();
  });
});
