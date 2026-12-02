import { AsyncLocalStorage } from "node:async_hooks";

export type CompanyRole = "owner" | "admin" | "member";

export interface AuthContext {
  userId: string;
  userEmail: string;
  userName: string;
  orgId: string;
  orgName: string;
  role: CompanyRole;
}

const authStorage = new AsyncLocalStorage<AuthContext>();

export function runWithAuthContext<T>(
  context: AuthContext,
  fn: () => Promise<T>,
): Promise<T> {
  return authStorage.run(context, fn);
}

export function requireAuthContext(): AuthContext {
  const ctx = authStorage.getStore();
  if (!ctx) {
    throw new Error("Missing authenticated request context");
  }
  return ctx;
}

export function isAdminRole(role: CompanyRole): boolean {
  return role === "admin" || role === "owner";
}
