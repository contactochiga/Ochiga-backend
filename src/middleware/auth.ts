// src/middleware/auth.ts
import jwt from "jsonwebtoken";
import { Request, Response, NextFunction } from "express";
import { UserRole } from "../types/user";
import { supabaseAdmin } from "../supabase/supabaseClient";
import { emitAuditEvent, hasPermission, permissionsForRole, type PermissionKey } from "../core/foundation";
import { householdDeniedPermissions } from "../core/foundation/householdPermissions";
import type { OisContext } from "../types/oisContext";
import { timeRequestStage } from "../observability/requestStageTiming";
import { patchRuntimeContext } from "../observability/runtimeContext";

const APP_JWT_SECRET = process.env.APP_JWT_SECRET;
if (!APP_JWT_SECRET) {
  console.warn("⚠️ APP_JWT_SECRET is missing in env");
}

/* ---------------------------------------------------------
 * AUTH USER (SINGLE SOURCE OF TRUTH)
 * --------------------------------------------------------- */
export interface AuthUser {
  id: string;
  email?: string;
  username?: string;
  role: UserRole;
  estate_id?: string;
  home_id?: string;
  permissions?: string[];
  permission_scopes?: string[];
  household_denied_permissions?: string[];
}

/* ---------------------------------------------------------
 * 🔥 EXPRESS DECLARATION MERGING (ONLY PLACE)
 * --------------------------------------------------------- */
declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
      oisContext?: OisContext;
    }
  }
}

/* ---------------------------------------------------------
 * TOKEN EXTRACTION (Bearer / raw / cookie)
 * --------------------------------------------------------- */
function extractToken(req: Request): string | null {
  // 1) Authorization header
  const authHeader = req.headers.authorization;
  if (authHeader) {
    // supports:
    // - "Bearer <token>"
    // - "bearer <token>"
    // - "<token>"
    const parts = authHeader.trim().split(/\s+/);
    if (parts.length === 1) return parts[0] || null;
    if (parts.length >= 2) return parts[1] || null;
  }

  // 2) Cookie-based token (requires cookie-parser middleware in app.ts)
  const anyReq = req as any;
  const cookieToken =
    anyReq?.cookies?.oyi_facility_token || // ✅ facility cookie
    anyReq?.cookies?.oyi_consumer_token || // ✅ consumer cookie
    anyReq?.cookies?.token ||
    anyReq?.cookies?.access_token ||
    anyReq?.cookies?.jwt ||
    null;

  if (cookieToken && typeof cookieToken === "string") return cookieToken;

  return null;
}

/* ---------------------------------------------------------
 * VERIFY TOKEN
 * --------------------------------------------------------- */
const RUNTIME_READ_AUTH_CACHE_TTL_MS = 30_000;
const runtimeReadAuthCache = new Map<string, { user: AuthUser; expires_at: number }>();
const runtimeReadAuthHydrations = new Map<string, Promise<AuthUser>>();

function runtimeAuthCacheKey(decoded: AuthUser) {
  const claims = decoded as AuthUser & { iat?: number; session_id?: string };
  return [claims.id, claims.role, claims.estate_id || "", claims.home_id || "", claims.iat || "", claims.session_id || ""].join(":");
}

class IdentityNotFoundError extends Error {}

async function loadUserContext(decoded: AuthUser): Promise<AuthUser> {
  if (!decoded?.id) return decoded;

  const { data, error } = await supabaseAdmin
    .from("users")
    .select("id,email,username,role,estate_id,home_id,permission_scopes")
    .eq("id", decoded.id)
    .maybeSingle();

  if (error) throw new Error("Authenticated identity unavailable");
  if (!data) throw new IdentityNotFoundError("Authenticated identity not found");

  const role = ((data as any)?.role || decoded.role) as UserRole;
  const permissionScopes = Array.isArray((data as any)?.permission_scopes)
    ? (data as any).permission_scopes
    : decoded.permission_scopes || [];

  const homeId = (data as any)?.home_id ?? null;
  let denied: string[] = [];
  if (["resident","member","guest","viewer"].includes(String(role)) && homeId) {
    const {data: membership,error: membershipError}=await supabaseAdmin.from("home_memberships").select("status,permissions").eq("home_id",homeId).eq("user_id",decoded.id).maybeSingle();
    if(membershipError) throw new Error("Household authority unavailable");
    denied=householdDeniedPermissions(membership?.permissions,membership?.status);
  }
  return {
    ...decoded,
    household_denied_permissions: denied,
    email: (data as any)?.email ?? decoded.email,
    username: (data as any)?.username ?? decoded.username,
    role,
    estate_id: (data as any)?.estate_id === null ? undefined : (data as any)?.estate_id ?? decoded.estate_id,
    home_id: (data as any)?.home_id === null ? undefined : (data as any)?.home_id ?? decoded.home_id,
    permission_scopes: permissionScopes,
    permissions: permissionsForRole(role, permissionScopes).filter(permission=>!denied.includes(permission)),
  };
}

async function hydrateUserContext(decoded: AuthUser, allowRuntimeReadCache = false): Promise<AuthUser> {
  if (!allowRuntimeReadCache || !decoded?.id || ["resident","member","guest","viewer"].includes(String(decoded.role))) return loadUserContext(decoded);
  const key = runtimeAuthCacheKey(decoded);
  const cached = runtimeReadAuthCache.get(key);
  if (cached && cached.expires_at > Date.now()) return cached.user;
  if (cached) runtimeReadAuthCache.delete(key);

  const pending = runtimeReadAuthHydrations.get(key);
  if (pending) return pending;
  const hydration = loadUserContext(decoded)
    .then((user) => {
      runtimeReadAuthCache.set(key, { user, expires_at: Date.now() + RUNTIME_READ_AUTH_CACHE_TTL_MS });
      if (runtimeReadAuthCache.size > 10_000) {
        const oldest = runtimeReadAuthCache.keys().next().value;
        if (oldest) runtimeReadAuthCache.delete(oldest);
      }
      return user;
    })
    .finally(() => runtimeReadAuthHydrations.delete(key));
  runtimeReadAuthHydrations.set(key, hydration);
  return hydration;
}

async function verifyToken(req: Request, res: Response, allowRuntimeReadCache = false, selectingHome = false): Promise<AuthUser | null> {
  try {
    if (!APP_JWT_SECRET) {
      res
        .status(500)
        .json({ error: "Server misconfigured (APP_JWT_SECRET missing)" });
      return null;
    }

    const token = extractToken(req);
    if (!token) {
      void emitAuditEvent({
        actorId: null,
        actorRole: "guest",
        action: "auth.failed",
        resourceType: "route",
        resourceId: req.path,
        status: "denied",
        metadata: { method: req.method, reason: "missing_token" },
        req,
      });
      res.status(401).json({ error: "Missing token" });
      return null;
    }

    const decoded = jwt.verify(token, APP_JWT_SECRET) as AuthUser;

    // minimal shape check
    if (!decoded?.id || !decoded?.role) {
      void emitAuditEvent({
        actorId: decoded?.id || null,
        actorRole: decoded?.role || "guest",
        action: "auth.failed",
        resourceType: "route",
        resourceId: req.path,
        status: "denied",
        metadata: { method: req.method, reason: "invalid_payload" },
        req,
      });
      res.status(401).json({ error: "Invalid token payload" });
      return null;
    }

    let hydrated: AuthUser;
    try {
      hydrated = await hydrateUserContext(decoded, allowRuntimeReadCache);
    } catch (err) {
      if (err instanceof IdentityNotFoundError) {
        res.status(401).json({ error: "Authenticated identity not found" });
      } else {
        console.warn("Authentication authority temporarily unavailable");
        res.setHeader("Retry-After", "5");
        res.status(503).json({ error: "Authentication temporarily unavailable", code: "AUTH_DEPENDENCY_UNAVAILABLE" });
      }
      return null;
    }
    // Do not permit a request to reuse another home’s permission snapshot.
    const source = req.method === "GET" ? req.query : req.body || {};
    const context = (source as any).context || {};
    const requestedHome = String(context.home_id || (source as any).home_id || req.headers["x-oyi-home-id"] || "").trim();
    if (!selectingHome && ["resident","member","guest","viewer"].includes(String(hydrated.role)) && requestedHome && requestedHome !== hydrated.home_id) {
      res.status(403).json({error:"Switch active home before accessing household operations"});
      return null;
    }
    req.user = hydrated;
    patchRuntimeContext({
      actorId: hydrated.id,
      estateId: hydrated.estate_id || null,
      homeId: hydrated.home_id || null,
    });
    return hydrated;
  } catch (err) {
    console.error("JWT Error:", err);
    void emitAuditEvent({
      actorId: null,
      actorRole: "guest",
      action: "auth.failed",
      resourceType: "route",
      resourceId: req.path,
      status: "denied",
      metadata: { method: req.method, reason: "invalid_or_expired_token" },
      req,
    });
    res.status(401).json({ error: "Invalid or expired token" });
    return null;
  }
}

/* ---------------------------------------------------------
 * REQUIRE AUTH
 * --------------------------------------------------------- */
export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const user = await timeRequestStage(req, "auth", () => verifyToken(req, res));
  if (!user) return;
  next();
}

// Only the home selection endpoint may nominate a different home. Its handler
// independently verifies active membership before persisting the new scope.
export async function requireHomeSelectionAuth(req: Request, res: Response, next: NextFunction) {
  const user = await timeRequestStage(req, "auth", () => verifyToken(req, res, false, true));
  if (!user) return;
  next();
}

// Runtime state and dashboard reads may reuse a recently database-verified actor.
// Commands and every write route continue through uncached requireAuth.
export async function requireDeviceRuntimeReadAuth(req: Request, res: Response, next: NextFunction) {
  const user = await timeRequestStage(req, "auth", () => verifyToken(req, res, true));
  if (!user) return;
  next();
}

/* ---------------------------------------------------------
 * LOW-LEVEL ROLE GUARD (ADMIN OVERRIDE)
 * --------------------------------------------------------- */
export function requireRole(...roles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    const user = req.user;

    if (!user) {
      return res.status(401).json({ error: "Not authenticated" });
    }

    // 👑 Platform admin override
    if (user.role === "admin") return next();

    if (!roles.includes(user.role)) {
      return res.status(403).json({ error: "Insufficient permissions" });
    }

    next();
  };
}


/* ---------------------------------------------------------
 * ACTION-BASED PERMISSION GUARD
 * --------------------------------------------------------- */
export function requirePermission(permission: PermissionKey | string) {
  return (req: Request, res: Response, next: NextFunction) => {
    const user = req.user;
    if (!user) {
      void emitAuditEvent({
        actorId: null,
        actorRole: "guest",
        action: "permission.denied",
        resourceType: "route",
        resourceId: req.path,
        status: "denied",
        metadata: { method: req.method, permission },
        req,
      });
      return res.status(401).json({ error: "Not authenticated" });
    }
    if (!hasPermission(user, permission)) {
      void emitAuditEvent({
        actorId: user.id,
        actorRole: user.role,
        actorEmail: user.email,
        action: "permission.denied",
        resourceType: "route",
        resourceId: req.path,
        estateId: user.estate_id,
        status: "denied",
        metadata: { method: req.method, permission, actorEmail: user.email },
        req,
      });
      return res.status(403).json({ error: "Insufficient permissions", permission });
    }
    return next();
  };
}

/* ---------------------------------------------------------
 * OPTIONAL USER ATTACH (NON-BLOCKING)
 * --------------------------------------------------------- */
export function attachUser(req: Request, _res: Response, next: NextFunction) {
  try {
    if (!APP_JWT_SECRET) return next();

    const token = extractToken(req);
    if (!token) return next();

    const decoded = jwt.verify(token, APP_JWT_SECRET) as AuthUser;
    if (decoded?.id && decoded?.role) {
      req.user = {
        ...decoded,
        permissions: permissionsForRole(decoded.role, decoded.permission_scopes || []),
      };
    }
  } catch {
    // ignore invalid token
  }

  next();
}
