// src/controllers/facilityOverview.controller.ts
import { Request, Response } from "express";
import { canonicalRole, permissionsForRole } from "../core/foundation/permissions";
import { supabaseAdmin } from "../supabase/supabaseClient";

type AuthenticatedRequest = Request & {
  user?: { id: string; estate_id?: string; role?: string };
};

type AmountRow = { amount: number };

function isMissingTable(err: any, table: string) {
  const msg = String(err?.message || "");
  return (
    msg.toLowerCase().includes("could not find the table") &&
    msg.toLowerCase().includes(table.toLowerCase())
  );
}

// A nominated estate must not inherit the actor's default-estate role or grants.
async function explicitOverview(req: AuthenticatedRequest, res: Response) {
  const estateId = req.query.estate_id;
  if (typeof estateId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(estateId)) {
    return res.status(400).json({ error: "Valid estate_id required" });
  }
  if (!req.user?.id) return res.status(401).json({ error: "Not authenticated" });

  const { data: members, error: membershipError } = await supabaseAdmin
    .from("estate_memberships").select("role")
    .eq("user_id", req.user.id).eq("estate_id", estateId).eq("status", "active").limit(2);
  if (membershipError) return res.status(503).json({ error: "Estate authority unavailable" });
  if (members?.length !== 1 || !members[0].role) return res.status(403).json({ error: "Estate overview not permitted" });
  const membershipRole = String(members[0].role).toLowerCase();
  const role = membershipRole === "admin" ? "estate_admin" : canonicalRole(membershipRole);
  if (!["estate_admin", "facility_manager", "security_operator", "maintenance_operator", "finance_operator"].includes(role)) {
    return res.status(403).json({ error: "Estate overview not permitted" });
  }
  const permissions = new Set(permissionsForRole(role));
  if (!permissions.has("estates.read")) return res.status(403).json({ error: "Estate overview not permitted" });

  const checked = new Date();
  const today = checked.toISOString().slice(0, 10);
  const nextDay = new Date(Date.UTC(checked.getUTCFullYear(), checked.getUTCMonth(), checked.getUTCDate() + 1)).toISOString();
  const count = (table: string) => supabaseAdmin.from(table).select("*", { count: "exact", head: true }).eq("estate_id", estateId);
  const unavailable: string[] = [];
  async function read<T>(key: string, request: () => PromiseLike<{ error: unknown } & T>, value: (result: T) => number | null) {
    try {
      const result = await request();
      if (!result.error) {
        const n = value(result);
        if (n !== null && Number.isFinite(n)) return n;
      }
    } catch { /* keep other independently successful source reads */ }
    unavailable.push(key);
    return null;
  }
  const can = (permission: Parameters<typeof permissions.has>[0], fn: () => Promise<number | null>) =>
    permissions.has(permission) ? fn() : Promise.resolve(null);
  const c = (result: { count: number | null }) => result.count;
  const [homes, activeDevices, openMaintenance, visitorsToday, alerts, balance, outstanding, collected] = await Promise.all([
    can("homes.read", () => read("homes", () => count("homes"), c)),
    can("devices.read", () => read("active_devices", () => count("devices"), c)),
    can("support.read", () => read("open_maintenance", () => count("maintenance_requests").in("status", ["open", "in_progress"]), c)),
    can("visitors.manage", () => read("visitors_today", () => count("visitor_access").gte("created_at", `${today}T00:00:00.000Z`).lt("created_at", nextDay), c)),
    can("notifications.read", () => read("alerts", () => count("notifications").eq("user_id", req.user!.id).or("status.is.null,status.neq.read"), c)),
    can("wallets.read", () => read("wallet.balance", () => supabaseAdmin.from("estate_wallets").select("balance").eq("estate_id", estateId).maybeSingle(), x => x.data ? Number(x.data.balance) : null)),
    can("wallets.read", () => read("wallet.outstanding_dues", () => supabaseAdmin.from("dues").select("amount").eq("estate_id", estateId).eq("status", "unpaid"), x => x.data?.reduce((sum: number, row: AmountRow) => sum + Number(row.amount || 0), 0) ?? null)),
    can("wallets.read", () => read("wallet.collected_this_month", () => supabaseAdmin.from("payments").select("amount").eq("estate_id", estateId).gte("created_at", `${today.slice(0, 7)}-01`), x => x.data?.reduce((sum: number, row: AmountRow) => sum + Number(row.amount || 0), 0) ?? null)),
  ]);
  res.setHeader("Cache-Control", "private, no-store");
  return res.json({ estate_id: estateId, homes, active_devices: activeDevices,
    open_maintenance: openMaintenance, visitors_today: visitorsToday, alerts,
    wallet: { balance, outstanding_dues: outstanding, collected_this_month: collected },
    unavailable: unavailable.sort(), checked_at: checked.toISOString() });
}

export const getFacilityOverview = async (req: AuthenticatedRequest, res: Response) => {
  try {
    if (req.query.estate_id !== undefined) return await explicitOverview(req, res);
    let estateId = req.user?.estate_id;

    // ✅ membership fallback
    if (!estateId && req.user?.id) {
      const { data: mem } = await supabaseAdmin
        .from("estate_memberships")
        .select("estate_id")
        .eq("user_id", req.user.id)
        .eq("status", "active")
        .limit(1)
        .maybeSingle();

      estateId = mem?.estate_id;
    }

    if (!estateId) {
      return res.status(400).json({ error: "No estate linked. Create or join an estate." });
    }

    // ---------------------------
    // CORE OPS (must NEVER fail)
    // ---------------------------
    const { count: homes } = await supabaseAdmin
      .from("homes")
      .select("*", { count: "exact", head: true })
      .eq("estate_id", estateId);

    const { count: activeDevices } = await supabaseAdmin
      .from("devices")
      .select("*", { count: "exact", head: true })
      .eq("estate_id", estateId);

    const { count: openMaintenance } = await supabaseAdmin
      .from("maintenance_requests")
      .select("*", { count: "exact", head: true })
      .eq("estate_id", estateId)
      .in("status", ["open", "in_progress"]);

    // ✅ IMPORTANT: your real visitor system is visitor_access (not visitors)
    const today = new Date().toISOString().split("T")[0];
    const { count: visitorsToday } = await supabaseAdmin
      .from("visitor_access")
      .select("*", { count: "exact", head: true })
      .eq("estate_id", estateId)
      .gte("created_at", `${today}T00:00:00`)
      .lte("created_at", `${today}T23:59:59`);

    const { count: alerts } = await supabaseAdmin
      .from("notifications")
      .select("*", { count: "exact", head: true })
      .eq("estate_id", estateId)
      .eq("read", false);

    // ---------------------------
    // WALLET (OPTIONAL – SAFE)
    // ---------------------------
    let walletBalance = 0;
    let outstanding = 0;
    let collected = 0;

    // estate_wallets (optional)
    const walletRes = await supabaseAdmin
      .from("estate_wallets")
      .select("balance")
      .eq("estate_id", estateId)
      .maybeSingle();

    if (!walletRes.error) {
      walletBalance = Number(walletRes.data?.balance || 0);
    } else if (!isMissingTable(walletRes.error, "estate_wallets")) {
      console.error("estate_wallets error:", walletRes.error);
    }

    // dues (optional)
    const duesRes = await supabaseAdmin
      .from("dues")
      .select("amount")
      .eq("estate_id", estateId)
      .eq("status", "unpaid");

    if (!duesRes.error && duesRes.data) {
      outstanding = duesRes.data.reduce((s: number, d: AmountRow) => s + Number(d.amount || 0), 0);
    } else if (duesRes.error && !isMissingTable(duesRes.error, "dues")) {
      console.error("dues error:", duesRes.error);
    }

    // payments (optional)
    const paymentsRes = await supabaseAdmin
      .from("payments")
      .select("amount")
      .eq("estate_id", estateId)
      .gte("created_at", `${today.slice(0, 7)}-01`);

    if (!paymentsRes.error && paymentsRes.data) {
      collected = paymentsRes.data.reduce((s: number, p: AmountRow) => s + Number(p.amount || 0), 0);
    } else if (paymentsRes.error && !isMissingTable(paymentsRes.error, "payments")) {
      console.error("payments error:", paymentsRes.error);
    }

    return res.json({
      estate_id: estateId,
      homes: homes || 0,
      active_devices: activeDevices || 0,
      open_maintenance: openMaintenance || 0,
      visitors_today: visitorsToday || 0,
      alerts: alerts || 0,
      wallet: {
        balance: walletBalance,
        outstanding_dues: outstanding,
        collected_this_month: collected,
      },
    });
  } catch (err: any) {
    console.error("Facility overview error:", err);
    return res.status(500).json({ error: "Failed to load facility overview" });
  }
};
