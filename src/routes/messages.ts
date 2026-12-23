import { activeSecurityDesk } from "../services/securityDeskCommunication";
import { hasPermission } from "../core/foundation/permissions";
import { hasActiveMaintenanceAuthority } from "../services/maintenanceAuthority";
import { jobMessageEnabled, jobTextProductionReadEnabled } from "../services/maintenanceCommunicationActions";
import { maintenanceCommunicationPilot } from "../services/maintenanceCommunicationPilot";
import type { RequestHandler } from "express";
import { Router } from "express";
import { requireAuth, requirePermission } from "../middleware/auth";
import { auditOnSuccess } from "../middleware/audit";
import { resolveRequestContext } from "../middleware/contextResolver";
import {
  createOrGetDirectThread,
  listInbox,
  listModerationReports,
  listResidents,
  listThreadMessages,
  markThreadRead,
  pingPresence,
  reportMessage,
  resolveModerationReport,
  sendMessage,
  setThreadArchived,
  uploadMessageMedia,
} from "../controllers/messagesController";

const router = Router();

// Technicians receive only exact job inbox threads, never a blanket Community grant.
function requireMessagesOrAssignedMaintenance(permission:"community.read"|"community.write"):RequestHandler {
  const normal=requirePermission(permission);
  return async (req,res,next)=>{
    if(req.user&&hasPermission(req.user,permission))return normal(req,res,next);
    const estate=String(req.oisContext?.estate_id||"");
    if(req.oisContext?.surface==="facility"&&req.user?.id&&hasPermission(req.user,"visitors.manage")){
      try{if(await activeSecurityDesk(estate,String(req.user.id))){res.locals.securityMessagesOnly=true;return next();}}
      catch{return res.status(503).json({error:"Security communication unavailable"});}
    }
    const pilot=maintenanceCommunicationPilot();
    const home=String(req.oisContext?.home_id||"");
    const actor=String(req.user?.id||"");
    const production=jobTextProductionReadEnabled()&&(permission==="community.read"||jobMessageEnabled());
    if((!production&&(!jobMessageEnabled()||!pilot||estate!==pilot.estate||
       (home&&home!==pilot.home)||actor!==pilot.technician))||req.oisContext?.surface!=="facility"||
       !hasPermission(req.user,"support.read"))return normal(req,res,next);
    try{
      if(!await hasActiveMaintenanceAuthority(estate,actor))return normal(req,res,next);
      res.locals.maintenanceMessagesOnly=true;
      return next();
    }catch{return res.status(503).json({error:"Job communication is unavailable"});}
  };
}

router.get("/residents", requireAuth, resolveRequestContext, requirePermission("community.read"), listResidents);
router.post("/presence/ping", requireAuth, resolveRequestContext, requirePermission("community.read"), pingPresence);
router.get("/inbox", requireAuth, resolveRequestContext, requireMessagesOrAssignedMaintenance("community.read"), listInbox);
router.post("/thread/direct", requireAuth, resolveRequestContext, requirePermission("community.write"), createOrGetDirectThread);
router.post("/media/upload", requireAuth, resolveRequestContext, requirePermission("community.write"), auditOnSuccess("document.generated", "message_media", "mediaId"), uploadMessageMedia);
router.get("/thread/:threadId/messages", requireAuth, resolveRequestContext, requireMessagesOrAssignedMaintenance("community.read"), listThreadMessages);
router.post("/thread/:threadId/messages", requireAuth, resolveRequestContext, requireMessagesOrAssignedMaintenance("community.write"), auditOnSuccess("message.sent", "thread", "threadId"), sendMessage);
router.post("/thread/:threadId/read", requireAuth, resolveRequestContext, requireMessagesOrAssignedMaintenance("community.read"), markThreadRead);
router.post("/thread/:threadId/archive", requireAuth, resolveRequestContext, requirePermission("community.write"), auditOnSuccess("message.thread_archived", "thread", "threadId"), setThreadArchived);

router.post("/message/:messageId/report", requireAuth, resolveRequestContext, requirePermission("community.write"), auditOnSuccess("message.moderated", "message", "messageId"), reportMessage);

router.get("/mod/reports", requireAuth, requirePermission("support.assign"), listModerationReports);
router.post("/mod/reports/:reportId/resolve", requireAuth, requirePermission("support.assign"), auditOnSuccess("message.moderated", "moderation_report", "reportId"), resolveModerationReport);

export default router;
