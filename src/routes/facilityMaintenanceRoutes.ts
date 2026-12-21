import { maintenanceCommunicationAction } from "../services/maintenanceCommunicationActions";
// src/routes/facilityMaintenanceRoutes.ts
import { Router } from "express";
import {
  listFacilityMaintenance,
  updateMaintenance,
  getMaintenanceTimeline,
  uploadFacilityMaintenanceMedia,
} from "../controllers/maintenance.controller";

import { requireAuth, requirePermission } from "../middleware/auth";
import { auditOnSuccess } from "../middleware/audit";
import { resolveRequestContext } from "../middleware/contextResolver";
import { hasActiveMaintenanceAuthority } from "../services/maintenanceAuthority";

const router = Router();

// ✅ THIS is what you were missing
router.use(requireAuth);
router.use(resolveRequestContext);
router.use(async (req,res,next)=>{
  const estateId=String(req.oisContext?.estate_id||"");
  const userId=String(req.user?.id||"");
  if(!estateId||!userId) return res.status(403).json({error:"Active Facility Maintenance authority required"});
  try {
    if(!await hasActiveMaintenanceAuthority(estateId,userId)) return res.status(403).json({error:"Active Facility Maintenance authority required"});
    return next();
  } catch {
    return res.status(503).json({error:"Maintenance authority unavailable"});
  }
});

// GET /facility/maintenance
router.get("/", requirePermission("support.read"), listFacilityMaintenance);
router.get("/:id/timeline", requirePermission("support.read"), getMaintenanceTimeline);

// PATCH /facility/maintenance/:id
router.patch("/:id", requirePermission("support.assign"), auditOnSuccess("support.ticket.assigned", "support_ticket", "id"), updateMaintenance);

router.post("/:id/communication/accept", requirePermission("support.read"), maintenanceCommunicationAction("accept","facility"));
router.post("/:id/communication/thread", requirePermission("support.read"), maintenanceCommunicationAction("thread","facility"));

router.post("/:id/media", requirePermission("support.assign"), uploadFacilityMaintenanceMedia);

export default router;
