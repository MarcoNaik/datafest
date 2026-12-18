import type {
  AnalyticsStore,
  AuthAdapter,
  AuthUserRecord,
  AuthUserStore,
  OperatorIdentity,
  WebsiteRole,
} from "@datafest/core";
import { createHash, createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";

const ROLE_RANK: Record<WebsiteRole, number> = {
  viewer: 1,
  member: 2,
  owner: 3,
};

function scryptAsync(password: string, salt: string, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, keylen, { N: 16384, r: 8, p: 1 }, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

export async function hashScryptPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derived = await scryptAsync(password, salt, 64);
  return `scrypt$${salt}$${derived.toString("hex")}`;
}

export async function verifyScryptPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hexDigest] = parts;
  if (!salt || !hexDigest || !/^[0-9a-f]+$/i.test(hexDigest)) return false;
  const expected = Buffer.from(hexDigest, "hex");
  if (expected.byteLength !== 64) return false;
  const derived = await scryptAsync(password, salt, 64);
  return derived.byteLength === expected.byteLength && timingSafeEqual(derived, expected);
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function signTokenHmac(rawToken: string, secret: string): string {
  return createHmac("sha256", secret).update(rawToken).digest("hex");
}

function verifySignedToken(cookieValue: string, secret: string): string | null {
  const dotIdx = cookieValue.lastIndexOf(".");
  if (dotIdx <= 0) return null;
  const rawToken = cookieValue.slice(0, dotIdx);
  const sigHex = cookieValue.slice(dotIdx + 1);
  if (!rawToken || !/^[0-9a-f]{64}$/i.test(sigHex)) return null;
  const expected = Buffer.from(signTokenHmac(rawToken, secret), "hex");
  const provided = Buffer.from(sigHex, "hex");
  if (expected.byteLength !== provided.byteLength || !timingSafeEqual(expected, provided)) {
    return null;
  }
  return rawToken;
}

function parseCookies(headerValue: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!headerValue) return map;
  for (const part of headerValue.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const rawVal = part.slice(eq + 1).trim();
    if (!key) continue;
    try {
      map.set(key, decodeURIComponent(rawVal));
    } catch {
      map.set(key, rawVal);
    }
  }
  return map;
}

function toOperatorIdentity(user: AuthUserRecord): OperatorIdentity {
  return {
    userId: user.id,
    email: user.email,
    name: user.name,
    imageUrl: user.imageUrl ?? null,
    createdAt: user.createdAt,
  };
}

function createHttpError(message: string, status: number, code?: string): Error {
  const err = new Error(message) as Error & { status?: number; code?: string };
  err.status = status;
  if (code) err.code = code;
  return err;
}

export type StandaloneAuthAdapterOptions = {
  store: AnalyticsStore;
  userStore: AuthUserStore;
  sessionSecret: string;
  cookieName?: string;
  cookieSecure?: boolean;
  sessionTtlMs?: number;
};

export class StandaloneAuthAdapter implements AuthAdapter {
  readonly mode = "standalone" as const;
  private readonly store: AnalyticsStore;
  private readonly userStore: AuthUserStore;
  private readonly sessionSecret: string;
  private readonly cookieName: string;
  private readonly cookieSecure: boolean;
  private readonly sessionTtlMs: number;
  private initialSignupLock: Promise<void> = Promise.resolve();

  constructor(opts: StandaloneAuthAdapterOptions) {
    if (!opts.sessionSecret || opts.sessionSecret.length < 16) {
      throw new Error("StandaloneAuthAdapter requires a sessionSecret of at least 16 characters.");
    }
    this.store = opts.store;
    this.userStore = opts.userStore;
    this.sessionSecret = opts.sessionSecret;
    this.cookieName = opts.cookieName ?? "df_session_token";
    this.cookieSecure = opts.cookieSecure ?? false;
    this.sessionTtlMs = opts.sessionTtlMs ?? 30 * 86_400_000;
  }

  private buildSetCookieHeader(value: string, maxAgeSeconds: number): string {
    const parts = [
      `${this.cookieName}=${encodeURIComponent(value)}`,
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
      `Max-Age=${maxAgeSeconds}`,
    ];
    if (this.cookieSecure) parts.push("Secure");
    return parts.join("; ");
  }

  private async issueWebSession(user: AuthUserRecord): Promise<{
    operator: OperatorIdentity;
    setCookieHeader: string;
  }> {
    const rawToken = randomBytes(32).toString("hex");
    const tokenHash = sha256Hex(rawToken);
    const now = Date.now();
    await this.store.saveAuthSession({
      userId: user.id,
      kind: "web",
      tokenHash,
      expiresAt: now + this.sessionTtlMs,
    });
    const signed = `${rawToken}.${signTokenHmac(rawToken, this.sessionSecret)}`;
    return {
      operator: toOperatorIdentity(user),
      setCookieHeader: this.buildSetCookieHeader(signed, Math.floor(this.sessionTtlMs / 1000)),
    };
  }

  async resolveOperator(request: Request): Promise<OperatorIdentity | null> {
    const cookies = parseCookies(request.headers.get("cookie"));
    const signed = cookies.get(this.cookieName);
    if (!signed) return null;
    const rawToken = verifySignedToken(signed, this.sessionSecret);
    if (!rawToken) return null;
    const session = await this.store.findAuthSessionByTokenHash(sha256Hex(rawToken), "web");
    if (!session || session.revokedAt != null || session.expiresAt <= Date.now() || !session.userId) {
      return null;
    }
    const user = await this.userStore.getAuthUserById(session.userId);
    return user ? toOperatorIdentity(user) : null;
  }

  async authorizeSiteAccess(
    operator: OperatorIdentity,
    websiteId: string,
    minRole: WebsiteRole,
  ): Promise<{ allowed: boolean; role: WebsiteRole | null }> {
    const website = await this.store.getWebsiteById(websiteId);
    if (!website) return { allowed: false, role: null };
    if (website.ownerUserId === operator.userId) {
      return { allowed: true, role: "owner" };
    }
    const members = await this.store.listWebsiteMembers(websiteId);
    const member = members.find(
      (m) => m.status === "active" && m.userId === operator.userId,
    );
    if (!member) return { allowed: false, role: null };
    return {
      allowed: ROLE_RANK[member.role] >= ROLE_RANK[minRole],
      role: member.role,
    };
  }

  async getOperatorById(userId: string): Promise<OperatorIdentity | null> {
    const user = await this.userStore.getAuthUserById(userId);
    return user ? toOperatorIdentity(user) : null;
  }

  async getOperatorsByIds(userIds: string[]): Promise<Record<string, OperatorIdentity>> {
    const out: Record<string, OperatorIdentity> = {};
    const unique = [...new Set(userIds.filter(Boolean))];
    for (const userId of unique) {
      const user = await this.userStore.getAuthUserById(userId);
      if (user) {
        out[userId] = toOperatorIdentity(user);
      }
    }
    return out;
  }

  async updateOperatorProfile(
    userId: string,
    patch: { name?: string | null; imageUrl?: string | null },
  ): Promise<OperatorIdentity | null> {
    const updated = await this.userStore.updateAuthUser(userId, patch);
    return updated ? toOperatorIdentity(updated) : null;
  }

  async signInWithPassword(
    email: string,
    password: string,
  ): Promise<{ operator: OperatorIdentity; setCookieHeader: string } | null> {
    const normalized = email.trim().toLowerCase();
    const user = await this.userStore.getAuthUserByEmail(normalized);
    if (!user) return null;
    const ok = await verifyScryptPassword(password, user.passwordHash);
    if (!ok) return null;
    return this.issueWebSession(user);
  }

  async signUpInitialOwner(input: {
    email: string;
    password: string;
    name?: string;
  }): Promise<{ operator: OperatorIdentity; setCookieHeader: string }> {
    const normalized = input.email.trim().toLowerCase();
    if ((await this.userStore.countAuthUsers()) > 0) {
      throw createHttpError(
        "Initial owner setup is already completed.",
        403,
        "initial_owner_already_exists",
      );
    }
    const existing = await this.userStore.getAuthUserByEmail(normalized);
    if (existing) {
      throw createHttpError(
        "Initial owner setup is already completed.",
        403,
        "initial_owner_already_exists",
      );
    }
    const passwordHash = await hashScryptPassword(input.password);
    const storeWithClaim = this.userStore as AuthUserStore & {
      createInitialAuthUser?: (input: {
        email: string;
        name: string | null;
        passwordHash: string;
      }) => Promise<AuthUserRecord>;
    };
    let user: AuthUserRecord;
    if (typeof storeWithClaim.createInitialAuthUser === "function") {
      user = await storeWithClaim.createInitialAuthUser({
        email: normalized,
        name: input.name ?? null,
        passwordHash,
      });
    } else {
      const prevLock = this.initialSignupLock;
      let releaseLock!: () => void;
      this.initialSignupLock = new Promise<void>((resolve) => {
        releaseLock = resolve;
      });
      await prevLock;
      try {
        if ((await this.userStore.countAuthUsers()) > 0) {
          throw createHttpError(
            "Initial owner setup is already completed.",
            403,
            "initial_owner_already_exists",
          );
        }
        user = await this.userStore.upsertAuthUser({
          email: normalized,
          name: input.name ?? null,
          passwordHash,
        });
      } finally {
        releaseLock();
      }
    }
    return this.issueWebSession(user);
  }

  async signOut(request: Request): Promise<{ setCookieHeader: string }> {
    const cookies = parseCookies(request.headers.get("cookie"));
    const signed = cookies.get(this.cookieName);
    if (signed) {
      const rawToken = verifySignedToken(signed, this.sessionSecret);
      if (rawToken) {
        await this.store.revokeAuthSession({ tokenHash: sha256Hex(rawToken) });
      }
    }
    return {
      setCookieHeader: this.buildSetCookieHeader("", 0),
    };
  }
}
