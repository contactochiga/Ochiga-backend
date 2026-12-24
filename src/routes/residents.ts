import express from "express";
import { requireAuth, requirePermission } from "../middleware/auth";
import { auditOnSuccess } from "../middleware/audit";
import { inviteHomeUser } from "../controllers/homeUsers.controller";

const router = express.Router();

// Compatibility endpoint; all household onboarding goes through the exact
// home-scoped invitation path. No access is granted until acceptance.
router.post("/", requireAuth, requirePermission("staff.manage"),
  auditOnSuccess("user.invited", "resident", "email"), async (req, res) => {
    const { email, estateId, homeId, fullName } = req.body || {};
    if (!email || !estateId || !homeId) return res.status(400).json({ error: "email, estateId and homeId required" });
    req.params.homeId = String(homeId);
    req.body = { email, estate_id: String(estateId), full_name: fullName, role: "member" };
    return inviteHomeUser(req, res);
  });

export default router;
