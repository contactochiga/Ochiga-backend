import { maintenanceCommunicationAction } from "../services/maintenanceCommunicationActions";
// src/routes/maintenance.routes.ts
import { Router } from "express";
import {
  createMaintenance,
  listMyMaintenance,
  getResidentMaintenanceDetail,
  reviewResidentMaintenance,
  respondMaintenanceAppointment,
  uploadResidentMaintenanceMedia,
  listResidentMaintenanceMedia,
} from "../controllers/maintenance.controller";

import { requireAuth, requirePermission } from "../middleware/auth";
import { auditOnSuccess } from "../middleware/audit";
import { resolveRequestContext } from "../middleware/contextResolver";

const router = Router();

// ✅ THIS is what you were missing
router.use(requireAuth);
router.use(resolveRequestContext);

// GET /maintenance?status=open
router.get("/", requirePermission("support.read"), listMyMaintenance);

// POST /maintenance
router.post("/", requirePermission("support.read"), auditOnSuccess("support.ticket.created", "support_ticket", "id"), createMaintenance);

router.get("/:id", requirePermission("support.read"), getResidentMaintenanceDetail);

router.post("/:id/communication/thread", requirePermission("support.read"), requirePermission("community.write"), maintenanceCommunicationAction("thread","consumer"));

router.post("/:id/appointment", requirePermission("support.read"), respondMaintenanceAppointment);

router.post("/:id/review", requirePermission("support.read"), reviewResidentMaintenance);

router.get("/:id/media", requirePermission("support.read"), listResidentMaintenanceMedia);
router.post("/:id/media", requirePermission("support.read"), uploadResidentMaintenanceMedia);

export default router;
