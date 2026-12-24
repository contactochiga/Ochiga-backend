// src/controllers/homeUsers.controller.ts
import { Response } from "express";
import crypto from "crypto";
import QRCode from "qrcode";
import { supabaseAdmin } from "../supabase/supabaseClient";
import { NotificationService } from "../services/NotificationService";
import { sendResidentInviteEmail } from "../services/residentInviteEmailService";
import { rankOfMembershipRole } from "../services/estateMembershipRoles";
import { HOUSEHOLD_PERMISSION_KEYS, householdDeniedPermissions } from "../core/foundation/householdPermissions";
import { permissionsForRole } from "../core/foundation/permissions";
import { buildConsumerHomeInviteUrl } from "../config/publicUrls";

/**
 * Rules:
 * - Home Users are PRIVATE by default.
 * - Only:
 *    - Estate owner/admin/manager/security/estate_admin/operator (estate_memberships)
 *    - Home owner (home_memberships role=owner)
 *   can manage home users.
 *
 * IMPORTANT (YOUR SCHEMA):
 * - home_memberships has NO estate_id column.
 * - invites table is `invites` (NOT home_invites).
 */

type ReqAny = any;

/** -----------------------------
 * Types
 * ---------------------------- */
type AccessDenied = { ok: false; code: number; error: string };
type AccessOk = {
  ok: true;
  home: { id: string; estate_id: string | null };
  canView: boolean;
  canManage: boolean;
  estateRole: string | null;
  homeRole: string | null;
};
type AccessResult = AccessDenied | AccessOk;

/** -----------------------------
 * Helpers
 * ---------------------------- */
function cleanEmail(email: string) {
  return String(email || "").trim().toLowerCase();
}

// membership_role enum in your schema
function normalizeMembershipRole(input?: string) {
  const r = String(input || "").trim().toLowerCase();
  const allowed = new Set([
    "owner",
    "admin",
    "manager",
    "security",
    "resident",
    "member",
    "guest",
    "staff",
    "viewer",
  ]);
  return allowed.has(r) ? r : undefined;
}

function extractMissingColumnName(msg: string): string | null {
  const m = String(msg || "").match(/Could not find the '([^']+)' column/i);
  return m?.[1] || null;
}

function compact<T extends Record<string, any>>(obj: T): Partial<T> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out as Partial<T>;
}

function makeInviteToken() {
  const rawToken = crypto.randomBytes(32).toString("hex");
  return {
    rawToken,
    tokenHash: crypto.createHash("sha256").update(rawToken).digest("hex"),
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
  };
}

// Production incident: this used to chain through CONSUMER_APP_BASE
// (defined nowhere) and VISITOR_LINK_BASE (a real var, but scoped to
// visitor-pass deep links, not Consumer onboarding) before falling back
// to the hardcoded literal "https://oyi.com" -- a third-party domain-
// parking page, not ours. buildConsumerHomeInviteUrl is the one
// canonical builder now; see src/config/publicUrls.ts.
function makeResidentInviteUrl(rawToken: string) {
  return buildConsumerHomeInviteUrl(rawToken);
}

function homeDisplayLabel(home: { block?: string | null; unit?: string | null; name?: string | null }) {
  return home.block && home.unit ? `${home.block} / ${home.unit}` : home.name || home.unit || home.block || "your home";
}

async function deliverResidentInvite(input: {
  invite: any;
  invitedEmail: string;
  residentName?: string | null;
  estateName?: string | null;
  homeLabel: string;
  role?: string | null;
  inviteUrl: string;
  qrDataUrl: string;
}) {
  await supabaseAdmin.from("invites").update({ delivery_status: "pending" }).eq("id", input.invite.id);
  try {
    await sendResidentInviteEmail({
      to: input.invitedEmail,
      residentName: input.residentName,
      estateName: input.estateName,
      homeLabel: input.homeLabel,
      role: input.role,
      inviteUrl: input.inviteUrl,
      qrDataUrl: input.qrDataUrl,
      expiresAt: input.invite.expires_at,
    });
    const updated = await supabaseAdmin
      .from("invites")
      .update({ delivery_status: "sent", last_sent_at: new Date().toISOString() })
      .eq("id", input.invite.id)
      .select("id, status, expires_at, delivery_status, last_sent_at")
      .single();
    return updated.data || { ...input.invite, delivery_status: "sent" };
  } catch (error) {
    console.warn("Resident invite email failed:", error);
    const updated = await supabaseAdmin
      .from("invites")
      .update({ delivery_status: "failed", last_sent_at: new Date().toISOString() })
      .eq("id", input.invite.id)
      .select("id, status, expires_at, delivery_status, last_sent_at")
      .single();
    return updated.data || { ...input.invite, delivery_status: "failed" };
  }
}

async function insertWithSchemaFallback<T>(
  table: string,
  row: Record<string, any>
): Promise<T> {
  let payload = { ...row };

  for (let attempt = 0; attempt < 5; attempt++) {
    const { data, error } = await supabaseAdmin
      .from(table)
      .insert(payload)
      .select()
      .single();
    if (!error) return data as T;

    const msg = String(error.message || "");
    const missingCol = extractMissingColumnName(msg);

    if (missingCol && Object.prototype.hasOwnProperty.call(payload, missingCol)) {
      delete payload[missingCol];
      continue;
    }

    throw new Error(error.message);
  }

  throw new Error("Insert failed after removing missing columns.");
}

/** -----------------------------
 * Access Guard
 * ---------------------------- */
async function assertHomeAccess(userId: string, homeId: string): Promise<AccessResult> {
  // 1) Load home -> estate_id
  const { data: home, error: homeErr } = await supabaseAdmin
    .from("homes")
    .select("id, estate_id")
    .eq("id", homeId)
    .single();

  if (homeErr || !home) return { ok: false, code: 404, error: "Home not found" };

  // 2) Estate membership
  const { data: estMem, error: estErr } = await supabaseAdmin
    .from("estate_memberships")
    .select("role, status")
    .eq("estate_id", home.estate_id)
    .eq("user_id", userId)
    .maybeSingle();

  if (estErr) return { ok: false, code: 500, error: estErr.message };

  const estateRole = String(estMem?.role || "");
  const estateActive = estMem?.status === "active";

  // Phase 2 fix: the previous hardcoded list mixed legacy role strings with
  // exactly one canonical value ("estate_admin") and one value that has
  // never existed in either vocabulary ("operator"), so
  // maintenance_operator/security_operator/finance_operator accounts were
  // silently excluded from home management despite being legitimate estate
  // staff. Rank-based check (>= 50, i.e. any real staff tier: estate_admin,
  // facility_manager, or an operator role) replaces the stale list and
  // stays correct as new roles are added, via
  // src/services/estateMembershipRoles.ts (shared with estateUsers.controller.ts).
  const estateCanManage = estateActive && rankOfMembershipRole(estateRole) >= 50;

  // 3) Home membership (owner)
  const { data: homeMem, error: homeErr2 } = await supabaseAdmin
    .from("home_memberships")
    .select("role, status")
    .eq("home_id", homeId)
    .eq("user_id", userId)
    .maybeSingle();

  if (homeErr2) return { ok: false, code: 500, error: homeErr2.message };

  const homeRole = String(homeMem?.role || "");
  const homeActive = homeMem?.status === "active";
  const homeIsOwner = homeActive && homeRole === "owner";

  // 4) Read access:
  const canView = estateCanManage || homeActive;

  // 5) Manage access:
  const canManage = estateCanManage || homeIsOwner;

  return {
    ok: true,
    home,
    canView,
    canManage,
    estateRole: estateRole || null,
    homeRole: homeRole || null,
  };
}

// Repair only a default pointing at the home whose access was removed.
// Other homes, estate roles, and active staff context are independent.
async function realignUserContext(userId: string, affectedHomeId: string) {
  const { data: profile, error: profileError } = await supabaseAdmin.from("users")
    .select("home_id,estate_id").eq("id", userId).maybeSingle();
  if (profileError) throw new Error(profileError.message);
  if (!profile || profile.home_id !== affectedHomeId) return;
  const { data: activeMemberships, error } = await supabaseAdmin.from("home_memberships")
    .select("home_id, homes(estate_id)").eq("user_id", userId)
    .eq("status", "active").order("created_at", { ascending: true });
  if (error) throw new Error(error.message);
  if ((activeMemberships || []).some(row => row.home_id === affectedHomeId)) return;
  const first = activeMemberships?.[0] as any;
  const home = Array.isArray(first?.homes) ? first.homes[0] : first?.homes;
  const { error: userError } = await supabaseAdmin.from("users")
    .update({ home_id: first?.home_id || null, estate_id: home?.estate_id || profile.estate_id || null, updated_at: new Date().toISOString() })
    .eq("id", userId).eq("home_id", affectedHomeId);
  if (userError) throw new Error(userError.message);
}

/**
 * GET /facility/homes/:homeId/users
 */
export async function listHomeUsers(req: ReqAny, res: Response) {
  try {
    const { homeId } = req.params;
    const userId = req.user?.id;

    if (!userId) return res.status(401).json({ error: "Not authenticated" });

    const access = await assertHomeAccess(userId, homeId);
    if (!access.ok) return res.status(access.code).json({ error: access.error });
    if (!access.canView) return res.status(403).json({ error: "No access to this home" });

    const { data, error } = await supabaseAdmin
      .from("home_memberships")
      .select(
        `
        id,
        home_id,
        role,
        status,
        permissions,
        created_at,
        users (
          id,
          email,
          full_name,
          username,
          role,
          avatar_url,
          profile_image_url
        )
      `
      )
      .eq("home_id", homeId)
      .order("created_at", { ascending: true });

    if (error) return res.status(500).json({ error: error.message });

    // Only expose policy decisions for the scope actually enforced by auth.
    const ids = (data || []).map((row:any)=>Array.isArray(row.users)?row.users[0]?.id:row.users?.id).filter(Boolean);
    const identities = ids.length ? await supabaseAdmin.from("users").select("id,role,home_id,permission_scopes").in("id",ids) : {data:[],error:null};
    if(identities.error) return res.status(500).json({error:"Membership policy unavailable"});
    const policyRows=(data||[]).map((row:any)=>{
      const uid=Array.isArray(row.users)?row.users[0]?.id:row.users?.id;
      const identity=identities.data?.find((item:any)=>item.id===uid);
      const supported=identity && ["resident","member","guest","viewer"].includes(String(identity.role)) && identity.home_id===homeId;
      const denied=householdDeniedPermissions(row.permissions,row.status);
      const base=supported?permissionsForRole(identity.role,Array.isArray(identity.permission_scopes)?identity.permission_scopes:[]):[];
      const effective=Object.fromEntries(HOUSEHOLD_PERMISSION_KEYS.map(key=>[key,supported?(base.includes(key as any)&&!denied.includes(key)?"allowed":"restricted"):"unavailable"]));
      const identityView=Array.isArray(row.users)?row.users[0]:row.users;
      const users=identityView?{...identityView,avatar_url:row.status==="active"?identityView.avatar_url:null,profile_image_url:row.status==="active"?identityView.profile_image_url:null}:null;
      return {...row,users,effective_permissions:effective,editable_permissions:supported&&access.canManage&&uid!==userId&&row.role!=="owner"&&row.status==="active"?HOUSEHOLD_PERMISSION_KEYS.filter(key=>base.includes(key as any)):[]};
    });
    let invites: any[] = [];
    if (access.canManage) {
      const { data: inviteRows, error: invitesError } = await supabaseAdmin
        .from("invites")
        .select("id, home_id, invited_email, role, status, expires_at, delivery_status, last_sent_at, claimed_at, revoked_at, created_at")
        .eq("home_id", homeId)
        .order("created_at", { ascending: false });
      if (invitesError) return res.status(500).json({ error: invitesError.message });
      invites = inviteRows || [];
    }

    return res.json({
      home_id: homeId,
      users: policyRows,
      invites,
      can_manage: access.canManage,
    });
  } catch (err: any) {
    console.error("listHomeUsers error:", err);
    return res.status(500).json({ error: err.message || "Server error" });
  }
}

/**
 * POST /facility/homes/:homeId/invite
 * Body: { email, role?, permissions? }
 *
 * ✅ Uses YOUR schema:
 * - Writes membership to `home_memberships` (NO estate_id)
 * - Creates invite in `invites` table
 * - Returns inviteUrl + qrDataUrl
 * - ✅ Creates in-app notification for invited user
 */
export async function inviteHomeUser(req: ReqAny, res: Response) {
  try {
    const { homeId } = req.params;
    const { email, role, permissions, full_name } = req.body || {};
    const userId = req.user?.id;

    if (!userId) return res.status(401).json({ error: "Not authenticated" });

    const normalizedEmail = cleanEmail(email);
    if (!normalizedEmail || !normalizedEmail.includes("@")) {
      return res.status(400).json({ error: "Valid email is required" });
    }

    const access = await assertHomeAccess(userId, homeId);
    if (!access.ok) return res.status(access.code).json({ error: access.error });
    if (!access.canManage) return res.status(403).json({ error: "Insufficient permissions" });

    // Load home details (for message + estate_id)
    const { data: home, error: homeErr } = await supabaseAdmin
      .from("homes")
      .select("id, estate_id, name, block, unit")
      .eq("id", homeId)
      .single();

    if (homeErr || !home) return res.status(404).json({ error: "Home not found" });

    if (!home.estate_id || (req.body?.estate_id && req.body.estate_id !== home.estate_id)) {
      return res.status(400).json({ error: "Home does not belong to the specified estate" });
    }
    const safeRole = normalizeMembershipRole(role || "member");
    if (!safeRole || !["owner", "admin", "resident", "member", "guest", "viewer"].includes(safeRole)) {
      return res.status(400).json({ error: "Choose a valid household role" });
    }

    // Load estate name (optional)
    let estateName: string | null = null;
    if (home.estate_id) {
      const { data: estateRow } = await supabaseAdmin
        .from("estates")
        .select("id, name")
        .eq("id", home.estate_id)
        .maybeSingle();

      estateName = estateRow?.name ?? null;
    }

    // Find or create user
    const { data: existingUser, error: findErr } = await supabaseAdmin
      .from("users")
      .select("id, email, full_name")
      .eq("email", normalizedEmail)
      .maybeSingle();

    if (findErr) return res.status(500).json({ error: findErr.message });

    let invitedUserId = existingUser?.id as string | undefined;

    if (!invitedUserId) {
      const created = await insertWithSchemaFallback<any>(
        "users",
        compact({
          email: normalizedEmail,
          full_name: String(full_name || "").trim() || null,
          password_hash: null,
          role: "resident",
        })
      );
      invitedUserId = created?.id;
    }

    // Preserve existing identities and estate roles. A Home invitation is
    // additive; a suspended/disabled estate member needs a separate review.
    const { data: existingEstateMembership, error: existingEstateMembershipError } = await supabaseAdmin
      .from("estate_memberships").select("id,role,status")
      .eq("estate_id", home.estate_id).eq("user_id", invitedUserId).maybeSingle();
    if (existingEstateMembershipError) return res.status(500).json({ error: existingEstateMembershipError.message });
    if (existingEstateMembership && !["active", "invited"].includes(existingEstateMembership.status)) {
      return res.status(409).json({ error: "Estate access is restricted. Review the existing membership before inviting." });
    }

    const { data: existingHomeMembership, error: existingHomeMembershipError } = await supabaseAdmin
      .from("home_memberships").select("id,status")
      .eq("home_id", homeId).eq("user_id", invitedUserId).maybeSingle();
    if (existingHomeMembershipError) return res.status(500).json({ error: existingHomeMembershipError.message });
    if (existingHomeMembership && existingHomeMembership.status !== "invited") {
      return res.status(409).json({ error: "This resident already has a membership. Review their access before inviting." });
    }

    // Never upsert over an existing estate role, permission overrides or status.
    if (!existingEstateMembership) {
      const { error } = await supabaseAdmin.from("estate_memberships").insert({
        estate_id: home.estate_id, user_id: invitedUserId, role: "resident", status: "invited", permissions: {},
      });
      if (error) return res.status(409).json({ error: "Estate membership changed. Refresh and try again." });
    }

    const membershipPayload = { role: safeRole, status: "invited", permissions: permissions || {} };
    const membershipWrite = existingHomeMembership
      ? supabaseAdmin.from("home_memberships").update(membershipPayload)
          .eq("id", existingHomeMembership.id).eq("status", "invited")
      : supabaseAdmin.from("home_memberships").insert({ home_id: homeId, user_id: invitedUserId, ...membershipPayload });
    const { data: membership, error: memErr } = await membershipWrite.select().single();
    if (memErr) return res.status(409).json({ error: "Home membership changed. Refresh and review access." });

    const existingPendingInvite = await supabaseAdmin
      .from("invites")
      .select("id")
      .eq("home_id", homeId)
      .eq("invited_email", normalizedEmail)
      .eq("status", "pending")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (existingPendingInvite.error) {
      return res.status(500).json({ error: existingPendingInvite.error.message });
    }

    // Create invite record in `invites`
    const { rawToken, tokenHash, expiresAt } = makeInviteToken();

    let inviteRow = existingPendingInvite.data || null;
    if (inviteRow?.id) {
      const refreshedInvite = await supabaseAdmin
        .from("invites")
        .update({
          created_by: userId,
          estate_id: home.estate_id || null,
          role: safeRole || "member",
          invite_type: "link",
          token_hash: tokenHash,
          invited_email: normalizedEmail,
          status: "pending",
          claimed_by: null,
          claimed_at: null,
          expires_at: expiresAt,
          delivery_status: "generated",
          last_sent_at: new Date().toISOString(),
          revoked_at: null,
          revoked_by: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", inviteRow.id)
        .eq("status", "pending")
        .select("id, expires_at, delivery_status")
        .single();

      if (refreshedInvite.error) return res.status(500).json({ error: refreshedInvite.error.message });
      inviteRow = refreshedInvite.data;
    } else {
      const createdInvite = await supabaseAdmin
        .from("invites")
        .insert({
          created_by: userId,
          estate_id: home.estate_id || null,
          home_id: homeId,
          role: safeRole || "member",
          invite_type: "link",
          token_hash: tokenHash,
          invited_email: normalizedEmail,
          status: "pending",
          expires_at: expiresAt,
          delivery_status: "generated",
          last_sent_at: new Date().toISOString(),
        })
        .select("id, expires_at, delivery_status")
        .single();

      if (createdInvite.error) return res.status(500).json({ error: createdInvite.error.message });
      inviteRow = createdInvite.data;
    }

    const inviteUrl = makeResidentInviteUrl(rawToken);
    const qrDataUrl = await QRCode.toDataURL(inviteUrl);
    inviteRow = await deliverResidentInvite({
      invite: inviteRow,
      invitedEmail: normalizedEmail,
      residentName: String(full_name || existingUser?.full_name || "").trim() || null,
      estateName,
      homeLabel: homeDisplayLabel(home),
      role: safeRole || "member",
      inviteUrl,
      qrDataUrl,
    });

    // ✅ Notification (best effort, don’t fail request if notif fails)
    try {
      const homeLabel = homeDisplayLabel(home);

      const message = estateName
        ? `You’ve been invited to join ${estateName} (${homeLabel}).`
        : `You’ve been invited to join ${homeLabel}.`;

      if (!existingPendingInvite.data?.id) {
        await NotificationService.sendToUser(invitedUserId!, {
          title: "New invite",
          message,
          type: "estate",
          payload: {
            inviteType: "home",
            invite_id: inviteRow?.id || null,
            estate_id: home.estate_id || null,
            estate_name: estateName,
            home_id: homeId,
            home_label: homeLabel,
            membership_id: membership?.id || null,
          },
          entityId: homeId,
        });
      }
    } catch (notifyErr) {
      console.warn("inviteHomeUser notification failed:", notifyErr);
    }

    return res.json({
      message: "Home invite created",
      inviteUrl,
      qrDataUrl,
      invited_user_id: invitedUserId,
      membership,
      invite: inviteRow,
    });
  } catch (err: any) {
    console.error("inviteHomeUser error:", err);
    return res.status(500).json({ error: err.message || "Server error" });
  }
}

/**
 * POST /facility/homes/:homeId/invites/:inviteId/revoke
 */
export async function revokeHomeInvite(req: ReqAny, res: Response) {
  try {
    const { homeId, inviteId } = req.params;
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: "Not authenticated" });

    const access = await assertHomeAccess(userId, homeId);
    if (!access.ok) return res.status(access.code).json({ error: access.error });
    if (!access.canManage) return res.status(403).json({ error: "Insufficient permissions" });

    const { data: invite, error: inviteError } = await supabaseAdmin
      .from("invites")
      .select("id, home_id, status")
      .eq("id", inviteId)
      .eq("home_id", homeId)
      .maybeSingle();
    if (inviteError) return res.status(500).json({ error: inviteError.message });
    if (!invite) return res.status(404).json({ error: "Invite not found" });
    if (invite.status !== "pending") return res.status(400).json({ error: "Only pending invites can be revoked" });

    const { data, error } = await supabaseAdmin
      .from("invites")
      .update({
        status: "revoked",
        revoked_at: new Date().toISOString(),
        revoked_by: userId,
        delivery_status: "revoked",
        updated_at: new Date().toISOString(),
      })
      .eq("id", inviteId)
      .eq("status", "pending")
      .select("id, status, revoked_at")
      .single();
    if (error) return res.status(500).json({ error: error.message });
    return res.json({ ok: true, invite: data });
  } catch (err: any) {
    console.error("revokeHomeInvite error:", err);
    return res.status(500).json({ error: err.message || "Server error" });
  }
}

/**
 * POST /facility/homes/:homeId/invites/:inviteId/resend
 * Rotates the token, emails a fresh link + QR, and returns the delivery state.
 */
export async function resendHomeInvite(req: ReqAny, res: Response) {
  try {
    const { homeId, inviteId } = req.params;
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: "Not authenticated" });

    const access = await assertHomeAccess(userId, homeId);
    if (!access.ok) return res.status(access.code).json({ error: access.error });
    if (!access.canManage) return res.status(403).json({ error: "Insufficient permissions" });

    const { data: invite, error: inviteError } = await supabaseAdmin
      .from("invites")
      .select("id, home_id, status, invited_email, role")
      .eq("id", inviteId)
      .eq("home_id", homeId)
      .maybeSingle();
    if (inviteError) return res.status(500).json({ error: inviteError.message });
    if (!invite) return res.status(404).json({ error: "Invite not found" });
    if (!["pending", "expired"].includes(invite.status)) return res.status(409).json({ error: "Only pending or expired invitations can be resent" });

    const { rawToken, tokenHash, expiresAt } = makeInviteToken();
    const { data, error } = await supabaseAdmin
      .from("invites")
      .update({
        token_hash: tokenHash,
        status: "pending",
        expires_at: expiresAt,
        claimed_by: null,
        claimed_at: null,
        revoked_at: null,
        revoked_by: null,
        delivery_status: "generated",
        last_sent_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("id", inviteId)
      .eq("status", invite.status)
      .select("id, status, expires_at, delivery_status, last_sent_at")
      .single();
    if (error) return res.status(500).json({ error: error.message });

    const inviteUrl = makeResidentInviteUrl(rawToken);
    const qrDataUrl = await QRCode.toDataURL(inviteUrl);
    const { data: home } = await supabaseAdmin
      .from("homes")
      .select("id, estate_id, name, block, unit")
      .eq("id", homeId)
      .single();
    const { data: estate } = home?.estate_id
      ? await supabaseAdmin.from("estates").select("name").eq("id", home.estate_id).maybeSingle()
      : { data: null };
    const { data: resident } = invite.invited_email
      ? await supabaseAdmin.from("users").select("full_name").eq("email", invite.invited_email).maybeSingle()
      : { data: null };
    const deliveredInvite = invite.invited_email && home
      ? await deliverResidentInvite({
          invite: data,
          invitedEmail: invite.invited_email,
          residentName: resident?.full_name || null,
          estateName: estate?.name || null,
          homeLabel: homeDisplayLabel(home),
          role: invite.role || "member",
          inviteUrl,
          qrDataUrl,
        })
      : data;
    return res.json({ ok: true, invite: deliveredInvite, inviteUrl, qrDataUrl });
  } catch (err: any) {
    console.error("resendHomeInvite error:", err);
    return res.status(500).json({ error: err.message || "Server error" });
  }
}

/**
 * PATCH /facility/home-users/:membershipId
 */
export async function updateHomeUser(req: ReqAny, res: Response) {
  try {
    const { membershipId } = req.params;
    const { role, status, permissions, full_name, username, email } = req.body;
    const userId = req.user?.id;

    if (!userId) return res.status(401).json({ error: "Not authenticated" });
    if (!role && !status && permissions === undefined && full_name === undefined && username === undefined && email === undefined) {
      return res.status(400).json({ error: "Nothing to update" });
    }

    const { data: mem, error: memErr } = await supabaseAdmin
      .from("home_memberships")
      .select("id, home_id, role, status, user_id")
      .eq("id", membershipId)
      .single();

    if (memErr || !mem) return res.status(404).json({ error: "Membership not found" });

    const access = await assertHomeAccess(userId, mem.home_id);
    if (!access.ok) return res.status(access.code).json({ error: access.error });
    if (!access.canManage) return res.status(403).json({ error: "Insufficient permissions" });
    if (req.baseUrl?.endsWith("/home/members") && req.user?.home_id !== mem.home_id) return res.status(403).json({ error: "Active home mismatch" });
    if (mem.user_id === userId || mem.role === "owner") return res.status(403).json({ error: "Protected household membership" });

    if(permissions !== undefined && req.baseUrl?.endsWith("/home/members")) {
      if(!permissions || typeof permissions!=="object" || Array.isArray(permissions) || Object.entries(permissions).some(([key,value])=>!HOUSEHOLD_PERMISSION_KEYS.includes(key as any)||typeof value!=="boolean")) return res.status(400).json({error:"Unsupported household permission override"});
    }
    if (mem.status === "invited") return res.status(409).json({ error: "Pending invitations must be accepted or revoked through the invitation workflow." });
    if (full_name !== undefined || username !== undefined || email !== undefined) {
      return res.status(400).json({ error: "Account identity is managed by the user, separately from home access." });
    }
    const safeRole = role ? normalizeMembershipRole(role) : undefined;
    if (role && (!safeRole || !["admin", "resident", "member", "guest", "viewer"].includes(safeRole))) {
      return res.status(400).json({ error: "Choose a supported non-owner household role" });
    }
    if (status && !["active", "disabled", "suspended"].includes(status)) {
      return res.status(400).json({ error: "Choose an active or restricted access status" });
    }
    if (status === "active") {
      const { data: estateMember, error } = await supabaseAdmin.from("estate_memberships")
        .select("status").eq("estate_id", access.home.estate_id).eq("user_id", mem.user_id).maybeSingle();
      if (error) return res.status(500).json({ error: error.message });
      if (estateMember?.status !== "active") return res.status(409).json({ error: "Estate access requires review before home access can be restored." });
    }

    const { data, error } = await supabaseAdmin
      .from("home_memberships")
      .update(
        compact({
          role: safeRole || undefined,
          status: status || undefined,
          permissions: permissions === undefined ? undefined : permissions,
        })
      )
      .eq("id", membershipId)
      .eq("status", mem.status)
      .eq("role", mem.role)
      .select(
        `
        id,
        home_id,
        role,
        status,
        permissions,
        created_at,
        users (
          id,
          email,
          full_name,
          username,
          role
        )
      `
      )
      .single();

    if (error) return res.status(400).json({ error: error.message });
    if (status && ["active", "disabled", "suspended"].includes(String(status).toLowerCase())) {
      await realignUserContext(String(mem.user_id), String(mem.home_id));
    }

    try {
      const { data: home } = await supabaseAdmin
        .from("homes")
        .select("id, estate_id, name, block, unit")
        .eq("id", mem.home_id)
        .maybeSingle();

      const { data: estate } = home?.estate_id
        ? await supabaseAdmin.from("estates").select("id, name").eq("id", home.estate_id).maybeSingle()
        : { data: null as any };

      const homeLabel =
        home?.block && home?.unit
          ? `${home.block} / ${home.unit}`
          : home?.name || "your home";

      if (status && String(status).toLowerCase() === "active") {
        await NotificationService.sendToUser(String(mem.user_id), {
          title: "New home access activated",
          message: estate?.name
            ? `You now have active access to ${estate.name} (${homeLabel}).`
            : `You now have active access to ${homeLabel}.`,
          type: "home",
          payload: {
            home_id: mem.home_id,
            estate_id: home?.estate_id || null,
            home_label: homeLabel,
            membership_id: mem.id,
            kind: "home.membership_activated",
          },
          entityId: String(mem.id),
        });
      } else if (status && String(status).toLowerCase() === "disabled") {
        await NotificationService.sendToUser(String(mem.user_id), {
          title: "Home access updated",
          message: estate?.name
            ? `Your access to ${estate.name} (${homeLabel}) was disabled.`
            : `Your access to ${homeLabel} was disabled.`,
          type: "home",
          payload: {
            home_id: mem.home_id,
            estate_id: home?.estate_id || null,
            home_label: homeLabel,
            membership_id: mem.id,
            kind: "home.membership_disabled",
          },
          entityId: String(mem.id),
        });
      }
    } catch (notifyErr) {
      console.warn("updateHomeUser notification failed:", notifyErr);
    }

    return res.json({ message: "Home user updated", membership: data });
  } catch (err: any) {
    console.error("updateHomeUser error:", err);
    return res.status(500).json({ error: err.message || "Server error" });
  }
}

/**
 * DELETE /facility/home-users/:membershipId
 */
export async function removeHomeUser(req: ReqAny, res: Response) {
  try {
    const { membershipId } = req.params;
    const userId = req.user?.id;

    if (!userId) return res.status(401).json({ error: "Not authenticated" });

    const { data: mem, error: memErr } = await supabaseAdmin
      .from("home_memberships")
      .select("id, home_id, role, status, user_id")
      .eq("id", membershipId)
      .single();

    if (memErr || !mem) return res.status(404).json({ error: "Membership not found" });

    const access = await assertHomeAccess(userId, mem.home_id);
    if (!access.ok) return res.status(access.code).json({ error: access.error });
    if (!access.canManage) return res.status(403).json({ error: "Insufficient permissions" });
    if (req.baseUrl?.endsWith("/home/members") && req.user?.home_id !== mem.home_id) return res.status(403).json({ error: "Active home mismatch" });
    if (mem.user_id === userId || mem.role === "owner") return res.status(403).json({ error: "Protected household membership" });

    if (mem.status === "invited") return res.status(409).json({ error: "Revoke pending invitations instead of removing a member." });
    const { data: memberProfile, error: memberProfileError } = await supabaseAdmin
      .from("users").select("email").eq("id", mem.user_id).maybeSingle();
    if (memberProfileError || !memberProfile?.email) return res.status(409).json({ error: "Member identity could not be verified." });
    const { error: inviteError } = await supabaseAdmin.from("invites")
      .update({ status: "revoked", revoked_by: userId, revoked_at: new Date().toISOString(), delivery_status: "revoked" })
      .eq("home_id", mem.home_id).eq("invited_email", cleanEmail(memberProfile.email)).eq("status", "pending");
    if (inviteError) return res.status(500).json({ error: inviteError.message });
    const { data: removed, error } = await supabaseAdmin.from("home_memberships").delete()
      .eq("id", membershipId).eq("status", mem.status).eq("role", mem.role).select("id").maybeSingle();
    if (error || !removed) return res.status(409).json({ error: "Membership changed. Refresh and review access." });
    await realignUserContext(String(mem.user_id), String(mem.home_id));

    return res.json({ message: "User removed from home" });
  } catch (err: any) {
    console.error("removeHomeUser error:", err);
    return res.status(500).json({ error: err.message || "Server error" });
  }
}
