import express from "express";
import { randomUUID } from "node:crypto";
import { issueStakeholderDeadlineReminders as issueStakeholderDeadlineRemindersJob } from "./reminders.js";
import { presignObject } from "./storage.js";
import { z } from "zod";
import { hasPermission } from "./authorization.js";

export function createOperationsRouter({ pool }) {
  const router = express.Router();
  const allowed = (request, response, permission) => {
    if (!hasPermission(request.auth?.role, permission)) {
      response.status(403).json({ error: "permission_denied" });
      return false;
    }
    return true;
  };
  const uuid = z.string().uuid();
  function safeBroadcastUrl(value) {
    if (value === null || value === undefined || value === "") return null;
    try {
      const url = new URL(value);
      if (url.protocol !== "https:") return undefined;
      const host = url.hostname.toLowerCase();
      if (["youtube.com","www.youtube.com","m.youtube.com","youtu.be","youtube-nocookie.com","www.youtube-nocookie.com"].includes(host)) {
        let id = "";
        if (host === "youtu.be") id = url.pathname.split("/").filter(Boolean)[0] || "";
        else if (url.pathname === "/watch") id = url.searchParams.get("v") || "";
        else id = url.pathname.match(/^\/(?:live|embed|shorts)\/([^/?]+)/)?.[1] || "";
        if (!/^[A-Za-z0-9_-]{6,20}$/.test(id)) return undefined;
        return { provider: "YouTube", sourceUrl: url.toString(), embedUrl: "https://www.youtube-nocookie.com/embed/" + id };
      }
      if (["vimeo.com","www.vimeo.com","player.vimeo.com"].includes(host)) {
        const id = url.pathname.split("/").filter(Boolean).filter(part => /^\d+$/.test(part)).pop();
        if (!id) return undefined;
        return { provider: "Vimeo", sourceUrl: url.toString(), embedUrl: "https://player.vimeo.com/video/" + id };
      }
      return undefined;
    } catch { return undefined; }
  }

  const voiceSchema = z.object({
    theme: z.enum(["education", "health", "protection", "water_sanitation", "participation", "environment", "other"]),
    title: z.string().trim().min(5).max(200),
    description: z.string().trim().min(10).max(8000),
    subCounty: z.string().trim().max(100).optional().default(""),
    ward: z.string().trim().max(100).optional().default(""),
    sourceForum: z.string().trim().max(160).optional().default(""),
    urgency: z.enum(["standard","urgent","critical"]).optional().default("standard")
  });
  const triageSchema = z.object({
    status: z.enum(["under_review", "consolidated", "escalated", "responded", "closed", "referred_to_safeguarding"]),
    publish: z.boolean().optional().default(false),
    note: z.string().trim().max(500).optional().default(""),
    publicSummary: z.string().trim().min(10).max(600).optional()
  }).refine(value => !value.publish || Boolean(value.publicSummary), {
    message: "public_summary_required_when_publishing"
  });
  const sittingSchema = z.object({
    title: z.string().trim().min(3).max(240),
    scheduledAt: z.string().datetime(),
    venue: z.string().trim().max(240).optional().default(""),
    sessionNumber: z.coerce.number().int().positive().optional()
  });
  const motionSchema = z.object({
    title: z.string().trim().min(5).max(240),
    description: z.string().trim().min(10).max(12000),
    committee: z.string().trim().max(160).optional().default("")
  });
  const updateSchema = z.object({
    status: z.enum(["received", "in_progress", "done"]),
    comment: z.string().trim().min(3).max(4000),
    publicSummary: z.string().trim().min(10).max(1000).optional()
  });
  const assignmentSchema = z.object({
    stakeholderId: uuid,
    organisation: z.string().trim().min(2).max(200),
    dueAt: z.string().datetime()
  }).strict();

  async function audit(client, actor, action, type, id, metadata = {}) {
    await client.query(
      "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, metadata) VALUES ($1,$2,$3,$4,$5::jsonb)",
      [actor, action, type, id, JSON.stringify(metadata)]
    );
  }

  // Publicly visible contributions are de-identified. Authors can also see their own submissions.
  router.get("/notifications", async (request, response) => {
    if (!allowed(request, response, "notifications:read_own")) return;
    try {
      const result = await pool.query("SELECT id,category,title,message,href,read_at,created_at FROM user_notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50", [request.auth.user_id]);
      const unread = await pool.query("SELECT count(*)::int AS count FROM user_notifications WHERE user_id=$1 AND read_at IS NULL", [request.auth.user_id]);
      return response.json({ notifications: result.rows, unreadCount: unread.rows[0]?.count || 0 });
    } catch { return response.status(503).json({ error: "notifications_unavailable" }); }
  });

  router.patch("/notifications/:notificationId/read", async (request, response) => {
    if (!allowed(request, response, "notifications:read_own")) return;
    const params = z.object({ notificationId: uuid }).safeParse(request.params);
    if (!params.success) return response.status(400).json({ error: "invalid_notification_id" });
    try {
      const result = await pool.query("UPDATE user_notifications SET read_at=COALESCE(read_at,now()) WHERE id=$1 AND user_id=$2 RETURNING id,read_at", [params.data.notificationId, request.auth.user_id]);
      if (!result.rowCount) return response.status(404).json({ error: "notification_not_found" });
      return response.json({ notification: result.rows[0] });
    } catch { return response.status(503).json({ error: "notification_update_unavailable" }); }
  });

  router.post("/notifications/read-all", async (request, response) => {
    if (!allowed(request, response, "notifications:read_own")) return;
    try {
      const result = await pool.query("UPDATE user_notifications SET read_at=now() WHERE user_id=$1 AND read_at IS NULL", [request.auth.user_id]);
      return response.json({ updated: result.rowCount || 0 });
    } catch { return response.status(503).json({ error: "notification_update_unavailable" }); }
  });

  async function notifyUser(userId, category, title, message, href) {
    if (!userId) return;
    try { await pool.query("INSERT INTO user_notifications (user_id,category,title,message,href) VALUES ($1,$2,$3,$4,$5)", [userId,category,title,message,href]); } catch {}
  }

  async function notifyRoles(roles, category, title, message, href, excludeUserId = null) {
    try { await pool.query("INSERT INTO user_notifications (user_id,category,title,message,href) SELECT id,$1,$2,$3,$4 FROM users WHERE role=ANY($5::text[]) AND status=$6 AND ($7::uuid IS NULL OR id<>$7)", [category,title,message,href,roles,"active",excludeUserId]); } catch {}
  }

  async function issueStakeholderDeadlineReminders() { try { await issueStakeholderDeadlineRemindersJob(pool); } catch {} }

  async function expireOverdueSpeakingTurns(db, sittingId) {
    const expired = await db.query(
      "UPDATE debate_requests dr SET speaking_ended_at = dr.speaking_started_at + (dr.allocated_seconds * interval '1 second') FROM motions m WHERE dr.motion_id=m.id AND m.sitting_id=$1 AND dr.speaking_started_at IS NOT NULL AND dr.speaking_ended_at IS NULL AND now() >= dr.speaking_started_at + (dr.allocated_seconds * interval '1 second') RETURNING dr.id,dr.motion_id,dr.speaker_id,dr.allocated_seconds",
      [sittingId]
    );
    for (const turn of expired.rows) {
      await db.query(
        "INSERT INTO assembly_proceedings (sitting_id,motion_id,actor_user_id,entry_type,content,status) VALUES ($1,$2,$3,'debate_turn_ended',$4,'recorded')",
        [sittingId,turn.motion_id,turn.speaker_id,"Speaking time expired automatically after "+turn.allocated_seconds+" seconds."]
      );
    }
    return expired.rowCount || 0;
  }

  router.get("/voices", async (request, response) => {
    try {
      const result = await pool.query(
        `SELECT id, theme, title, county, sub_county, ward, status, urgency, created_at,
                false AS is_own
         FROM public_concern_summary
         UNION ALL
         SELECT id, theme, title, county, sub_county, ward, status, urgency, created_at,
                true AS is_own
         FROM concerns
         WHERE submitted_by = $1 AND is_public = false
           AND status <> 'referred_to_safeguarding'
         ORDER BY created_at DESC
         LIMIT 100`,
        [request.auth.user_id]
      );
      return response.json({ voices: result.rows });
    } catch {
      return response.status(503).json({ error: "voices_unavailable" });
    }
  });

  router.post("/voices", async (request, response) => {
    if (!allowed(request, response, "proposals:create")) return;
    const parsed = voiceSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: "invalid_voice_submission" });
    try {
      const created = await pool.query(
        `INSERT INTO concerns
          (submitted_by, theme, title, description, county, sub_county, ward, status, is_public, urgency, source_forum)
         VALUES ($1,$2,$3,$4,'Mombasa',NULLIF($5,''),NULLIF($6,''),'submitted',false,$7,NULLIF($8,''))
         RETURNING id, theme, title, status, urgency, created_at`,
        [request.auth.user_id, parsed.data.theme, parsed.data.title, parsed.data.description,
          parsed.data.subCounty, parsed.data.ward, parsed.data.urgency, parsed.data.sourceForum]
      );
      await pool.query(
        "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, metadata) VALUES ($1,'child_voice_submitted','concern',$2,$3::jsonb)",
        [request.auth.user_id, created.rows[0].id, JSON.stringify({ theme: parsed.data.theme, urgency: parsed.data.urgency, source_forum: parsed.data.sourceForum || null })]
      );
      await notifyRoles(["coordinator"], "participation", "New contribution received", "A child has submitted a contribution for review.", "Voice Review & Fast-Track");
      return response.status(201).json({ voice: created.rows[0] });
    } catch {
      return response.status(503).json({ error: "voice_submission_unavailable" });
    }
  });

  router.get("/impact/summary", async (request, response) => {
    if (!allowed(request, response, "impact:read")) return;
    try {
      const [voiceTotals, voiceThemes, voiceMonths, assembly, committees, stakeholders, performance] = await Promise.all([
        pool.query(`SELECT count(*)::int AS total,
          count(*) FILTER (WHERE status IN ('submitted','under_review','escalated'))::int AS awaiting_review,
          count(*) FILTER (WHERE status='responded')::int AS responded,
          count(*) FILTER (WHERE status='closed')::int AS closed,
          count(*) FILTER (WHERE is_public=true AND public_summary IS NOT NULL)::int AS published
          FROM concerns WHERE theme <> 'protection'`),
        pool.query(`SELECT theme,count(*)::int AS count FROM concerns
          WHERE theme <> 'protection' GROUP BY theme ORDER BY count DESC`),
        pool.query(`SELECT to_char(date_trunc('month',created_at),'YYYY-MM') AS month,count(*)::int AS count
          FROM concerns WHERE theme <> 'protection' AND created_at >= now()-interval '6 months'
          GROUP BY 1 ORDER BY 1`),
        pool.query(`SELECT
          (SELECT count(*)::int FROM sittings WHERE status <> 'draft') AS published_sittings,
          (SELECT count(*)::int FROM sittings WHERE status='concluded') AS concluded_sittings,
          (SELECT count(*)::int FROM sitting_attendance) AS attendance_checkins,
          (SELECT count(*)::int FROM motions) AS motions,
          (SELECT count(*)::int FROM motions WHERE status='under_debate') AS motions_under_debate,
          (SELECT count(*)::int FROM resolutions) AS resolutions`),
        pool.query(`SELECT
          (SELECT count(*)::int FROM assembly_committees WHERE status='active') AS active_committees,
          (SELECT count(*)::int FROM committee_meetings) AS meetings,
          (SELECT count(*)::int FROM committee_reports WHERE status='published') AS published_reports`),
        pool.query(`SELECT
          (SELECT count(*)::int FROM stakeholder_assignments WHERE revoked_at IS NULL) AS active_assignments,
          (SELECT count(*)::int FROM stakeholder_updates) AS updates,
          (SELECT count(*)::int FROM stakeholder_updates WHERE status='done') AS completed_updates,
          (SELECT count(*)::int FROM stakeholder_updates WHERE publication_status='published') AS published_summaries,
          (SELECT count(*)::int FROM stakeholder_assignments sa
            LEFT JOIN LATERAL (SELECT status FROM stakeholder_updates WHERE assignment_id=sa.id ORDER BY created_at DESC LIMIT 1) latest ON true
            WHERE sa.revoked_at IS NULL AND sa.due_at < now() AND COALESCE(latest.status,'received') <> 'done') AS overdue_assignments`)
        ,
        pool.query(`SELECT
          (SELECT count(*)::int FROM resolutions) AS total_resolutions,
          (SELECT count(*)::int FROM resolutions WHERE result='passed') AS passed_resolutions,
          (SELECT count(*)::int FROM resolutions WHERE result='not_passed') AS not_passed_resolutions,
          (SELECT count(*)::int FROM stakeholder_assignments WHERE revoked_at IS NULL) AS active_assignments,
          (SELECT count(*)::int FROM stakeholder_assignments sa
            LEFT JOIN LATERAL (SELECT status FROM stakeholder_updates WHERE assignment_id=sa.id ORDER BY created_at DESC LIMIT 1) latest ON true
            WHERE sa.revoked_at IS NULL AND latest.status='done') AS completed_assignments,
          (SELECT count(*)::int FROM stakeholder_assignments sa
            LEFT JOIN LATERAL (SELECT status FROM stakeholder_updates WHERE assignment_id=sa.id ORDER BY created_at DESC LIMIT 1) latest ON true
            WHERE sa.revoked_at IS NULL AND latest.status='in_progress') AS in_progress_assignments,
          (SELECT count(*)::int FROM stakeholder_assignments sa
            LEFT JOIN LATERAL (SELECT status FROM stakeholder_updates WHERE assignment_id=sa.id ORDER BY created_at DESC LIMIT 1) latest ON true
            WHERE sa.revoked_at IS NULL AND latest.status IS NULL) AS awaiting_update_assignments,
          (SELECT count(*)::int FROM stakeholder_assignments sa
            LEFT JOIN LATERAL (SELECT status FROM stakeholder_updates WHERE assignment_id=sa.id ORDER BY created_at DESC LIMIT 1) latest ON true
            WHERE sa.revoked_at IS NULL AND latest.status IS NOT NULL) AS assignments_with_response,
          (SELECT count(*)::int FROM stakeholder_updates WHERE publication_status='published') AS published_progress_reports`)
      ]);
      return response.json({
        voices: { ...(voiceTotals.rows[0] || {}), byTheme: voiceThemes.rows, byMonth: voiceMonths.rows },
        assembly: assembly.rows[0] || {},
        committees: committees.rows[0] || {},
        stakeholders: stakeholders.rows[0] || {},
        performance: performance.rows[0] || {}
      });
    } catch {
      return response.status(503).json({ error: "impact_summary_unavailable" });
    }
  });

  router.get("/impact/accountability-summary", async (request,response) => {
    if (!allowed(request,response,"impact:read")) return;
    const period=z.object({
      from:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      to:z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
    }).safeParse(request.query);
    if(!period.success || period.data.from>period.data.to){
      return response.status(400).json({error:"invalid_report_period"});
    }
    const span=(Date.parse(period.data.to+"T00:00:00Z")-Date.parse(period.data.from+"T00:00:00Z"))/86400000;
    if(!Number.isFinite(span)||span>366*5) return response.status(400).json({error:"report_period_too_long"});
    try {
      const params=[period.data.from,period.data.to];
      const [voices,assembly,stakeholders]=await Promise.all([
        pool.query(`SELECT count(*)::int AS total,
          count(*) FILTER (WHERE status IN ('submitted','under_review','escalated'))::int AS awaiting_review,
          count(*) FILTER (WHERE status='responded')::int AS responded,
          count(*) FILTER (WHERE is_public=true AND public_summary IS NOT NULL)::int AS published
          FROM concerns
          WHERE theme <> 'protection'
            AND created_at >= $1::date AND created_at < ($2::date + interval '1 day')`,params),
        pool.query(`SELECT count(*)::int AS resolutions
          FROM resolutions
          WHERE created_at >= $1::date AND created_at < ($2::date + interval '1 day')`,params),
        pool.query(`SELECT count(*)::int AS overdue_assignments
          FROM stakeholder_assignments sa
          JOIN resolutions r ON r.id=sa.resolution_id
          LEFT JOIN LATERAL (
            SELECT status FROM stakeholder_updates
            WHERE assignment_id=sa.id ORDER BY created_at DESC LIMIT 1
          ) latest ON true
          WHERE sa.revoked_at IS NULL
            AND sa.due_at < now()
            AND COALESCE(latest.status,'received') <> 'done'
            AND r.created_at >= $1::date AND r.created_at < ($2::date + interval '1 day')`,params)
      ]);
      return response.json({
        period:period.data,
        voices:voices.rows[0]||{total:0,awaiting_review:0,responded:0,published:0},
        assembly:assembly.rows[0]||{resolutions:0},
        stakeholders:stakeholders.rows[0]||{overdue_assignments:0}
      });
    } catch {
      return response.status(503).json({error:"accountability_summary_unavailable"});
    }
  });

  router.get("/impact/accountability-report", async (request,response) => {
    if (!allowed(request,response,"impact:read")) return;
    const period=z.object({
      from:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      to:z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
    }).safeParse(request.query);
    if(!period.success || period.data.from>period.data.to){
      return response.status(400).json({error:"invalid_report_period"});
    }
    const span=(Date.parse(period.data.to+"T00:00:00Z")-Date.parse(period.data.from+"T00:00:00Z"))/86400000;
    if(!Number.isFinite(span)||span>366*5) return response.status(400).json({error:"report_period_too_long"});
    try {
      const params=[period.data.from,period.data.to];
      const [resolutions,implementation] = await Promise.all([
        pool.query(`SELECT r.resolution_number,r.result,r.status,r.created_at,r.approved_at,
          m.title AS motion_title,s.title AS sitting_title,
          count(v.id)::int AS votes_cast,
          count(v.id) FILTER (WHERE v.choice='yes')::int AS votes_in_favour,
          count(v.id) FILTER (WHERE v.choice='no')::int AS votes_against,
          count(v.id) FILTER (WHERE v.choice='abstain')::int AS abstentions
         FROM resolutions r
         JOIN motions m ON m.id=r.motion_id
         JOIN sittings s ON s.id=m.sitting_id
         LEFT JOIN votes v ON v.motion_id=m.id
         WHERE r.created_at >= $1::date AND r.created_at < ($2::date + interval '1 day')
         GROUP BY r.id,m.id,s.id
         ORDER BY r.created_at DESC
         LIMIT 200`,params),
        pool.query(`SELECT r.resolution_number,m.title AS motion_title,
          sa.organisation,sa.due_at,
          published.status AS published_status,
          published.public_summary,published.created_at AS published_at,
          (sa.due_at IS NOT NULL AND sa.due_at < now()
            AND COALESCE(published.status,'received') <> 'done') AS overdue
         FROM stakeholder_assignments sa
         JOIN resolutions r ON r.id=sa.resolution_id
         JOIN motions m ON m.id=r.motion_id
         LEFT JOIN LATERAL (
           SELECT status,public_summary,created_at
           FROM stakeholder_updates
           WHERE assignment_id=sa.id AND publication_status='published'
             AND public_summary IS NOT NULL
           ORDER BY created_at DESC LIMIT 1
         ) published ON true
         WHERE sa.revoked_at IS NULL
           AND r.created_at >= $1::date AND r.created_at < ($2::date + interval '1 day')
         ORDER BY sa.due_at ASC NULLS LAST,sa.granted_at DESC
         LIMIT 300`,params)
      ]);
      return response.json({generatedAt:new Date().toISOString(),period:period.data,resolutions:resolutions.rows,implementation:implementation.rows});
    } catch {
      return response.status(503).json({error:"accountability_report_unavailable"});
    }
  });

  router.post("/impact/accountability-archive",async(request,response)=>{
    if(!allowed(request,response,"impact:read"))return;
    if(request.auth.role!=="clerk")return response.status(403).json({error:"permission_denied"});
    const body=z.object({
      title:z.string().trim().min(3).max(160),
      from:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      to:z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
    }).strict().safeParse(request.body);
    if(!body.success||body.data.from>body.data.to)return response.status(400).json({error:"invalid_archive_request"});
    const span=(Date.parse(body.data.to+"T00:00:00Z")-Date.parse(body.data.from+"T00:00:00Z"))/86400000;
    if(!Number.isFinite(span)||span>366*5)return response.status(400).json({error:"report_period_too_long"});
    try{
      const params=[body.data.from,body.data.to];
      const [resolutions,implementation]=await Promise.all([
        pool.query(`SELECT r.resolution_number,r.result,r.status,r.created_at,r.approved_at,m.title AS motion_title,s.title AS sitting_title,
          count(v.id)::int AS votes_cast,count(v.id) FILTER (WHERE v.choice='yes')::int AS votes_in_favour,
          count(v.id) FILTER (WHERE v.choice='no')::int AS votes_against,count(v.id) FILTER (WHERE v.choice='abstain')::int AS abstentions
          FROM resolutions r JOIN motions m ON m.id=r.motion_id JOIN sittings s ON s.id=m.sitting_id
          LEFT JOIN votes v ON v.motion_id=m.id
          WHERE r.created_at >= $1::date AND r.created_at < ($2::date + interval '1 day')
          GROUP BY r.id,m.id,s.id ORDER BY r.created_at DESC LIMIT 200`,params),
        pool.query(`SELECT r.resolution_number,m.title AS motion_title,sa.organisation,sa.due_at,
          published.status AS published_status,published.public_summary,published.created_at AS published_at,
          (sa.due_at IS NOT NULL AND sa.due_at < now() AND COALESCE(published.status,'received') <> 'done') AS overdue
          FROM stakeholder_assignments sa JOIN resolutions r ON r.id=sa.resolution_id JOIN motions m ON m.id=r.motion_id
          LEFT JOIN LATERAL (SELECT status,public_summary,created_at FROM stakeholder_updates
            WHERE assignment_id=sa.id AND publication_status='published' AND public_summary IS NOT NULL
            ORDER BY created_at DESC LIMIT 1) published ON true
          WHERE sa.revoked_at IS NULL AND r.created_at >= $1::date AND r.created_at < ($2::date + interval '1 day')
          ORDER BY sa.due_at ASC NULLS LAST,sa.granted_at DESC LIMIT 300`,params)
      ]);
      const snapshot={generatedAt:new Date().toISOString(),period:{from:body.data.from,to:body.data.to},resolutions:resolutions.rows,implementation:implementation.rows};
      const saved=await pool.query(`INSERT INTO accountability_report_archive(title,period_from,period_to,report_snapshot,created_by)
        VALUES($1,$2::date,$3::date,$4::jsonb,$5) RETURNING id,title,period_from,period_to,created_at`,
        [body.data.title,body.data.from,body.data.to,JSON.stringify(snapshot),request.auth.user_id]);
      await audit(pool,request.auth.user_id,"accountability_report_archived","accountability_report",saved.rows[0].id,{period_from:body.data.from,period_to:body.data.to});
      return response.status(201).json({report:saved.rows[0]});
    }catch{return response.status(503).json({error:"accountability_archive_unavailable"});}
  });

  router.get("/impact/accountability-archive",async(request,response)=>{
    if(!allowed(request,response,"impact:read"))return;
    if(!["clerk","secretariat"].includes(request.auth.role))return response.status(403).json({error:"permission_denied"});
    try{
      const result=await pool.query(`SELECT id,title,period_from,period_to,created_at,publication_status,published_at,review_status,submitted_at,reviewed_at
        FROM accountability_report_archive ORDER BY created_at DESC LIMIT 100`);
      return response.json({reports:result.rows});
    }catch{return response.status(503).json({error:"accountability_archive_unavailable"});}
  });

  router.patch("/impact/accountability-archive/:reportId/publication",async(request,response)=>{
    if(!allowed(request,response,"impact:read"))return;
    const params=z.object({reportId:uuid}).safeParse(request.params);
    const body=z.object({
      action:z.enum(["save_draft","submit_for_review","approve_review","request_changes","publish","withdraw"]),
      foreword:z.string().trim().max(5000).optional().default(""),
      reviewNote:z.string().trim().max(1000).optional().default("")
    }).strict().safeParse(request.body);
    if(!params.success)return response.status(400).json({error:"invalid_report_id"});
    if(!body.success)return response.status(400).json({error:"invalid_publication_request"});
    const action=body.data.action,role=request.auth.role;
    if((["save_draft","submit_for_review"].includes(action)&&role!=="clerk")||
       (["approve_review","request_changes","publish","withdraw"].includes(action)&&role!=="secretariat"))
      return response.status(403).json({error:"permission_denied"});
    if(["submit_for_review","publish"].includes(action)&&body.data.foreword.length<20)
      return response.status(400).json({error:"secretariat_foreword_required"});
    if(action==="request_changes"&&body.data.reviewNote.length<10)
      return response.status(400).json({error:"review_note_required"});
    try{
      const current=await pool.query("SELECT id,publication_status,review_status FROM accountability_report_archive WHERE id=$1",[params.data.reportId]);
      if(!current.rows[0])return response.status(404).json({error:"archived_report_not_found"});
      const report=current.rows[0];
      if(action==="save_draft"&&!["draft","changes_requested"].includes(report.review_status||"draft"))return response.status(409).json({error:"report_already_submitted_for_review"});
      if(action==="submit_for_review"&&!["draft","changes_requested"].includes(report.review_status||"draft"))return response.status(409).json({error:"report_not_ready_for_submission"});
      if(["approve_review","request_changes"].includes(action)&&report.review_status!=="submitted")return response.status(409).json({error:"report_not_submitted_for_review"});
      if(action==="publish"&&report.review_status!=="approved")return response.status(409).json({error:"secretariat_review_required_before_publication"});
      if(action==="withdraw"&&report.publication_status!=="published")return response.status(409).json({error:"report_not_published"});
      const reviewStatus=action==="submit_for_review"?"submitted":action==="approve_review"?"approved":action==="request_changes"?"changes_requested":report.review_status||"draft";
      const publicationStatus=action==="publish"?"published":action==="withdraw"?"withdrawn":report.publication_status||"draft";
      const result=await pool.query(
        `UPDATE accountability_report_archive SET
          foreword=CASE WHEN $2 IN ('save_draft','submit_for_review') THEN $3 ELSE foreword END,
          review_status=$4,
          submitted_by=CASE WHEN $2='submit_for_review' THEN $5 ELSE submitted_by END,
          submitted_at=CASE WHEN $2='submit_for_review' THEN now() ELSE submitted_at END,
          reviewed_by=CASE WHEN $2 IN ('approve_review','request_changes') THEN $5 ELSE reviewed_by END,
          reviewed_at=CASE WHEN $2 IN ('approve_review','request_changes') THEN now() ELSE reviewed_at END,
          review_note=CASE WHEN $2 IN ('approve_review','request_changes') THEN $6 ELSE review_note END,
          publication_status=$7,
          published_at=CASE WHEN $2='publish' THEN now() WHEN $2='withdraw' THEN NULL ELSE published_at END,
          published_by=CASE WHEN $2='publish' THEN $5 WHEN $2='withdraw' THEN NULL ELSE published_by END,
          withdrawn_at=CASE WHEN $2='withdraw' THEN now() ELSE NULL END
         WHERE id=$1 RETURNING id,title,period_from,period_to,created_at,foreword,publication_status,published_at,withdrawn_at,review_status,submitted_at,reviewed_at,review_note`,
        [params.data.reportId,action,body.data.foreword,reviewStatus,request.auth.user_id,body.data.reviewNote,publicationStatus]
      );
      const auditAction={save_draft:"accountability_report_publication_draft_saved",submit_for_review:"accountability_report_submitted_for_secretariat_review",approve_review:"accountability_report_review_approved",request_changes:"accountability_report_changes_requested",publish:"accountability_report_published",withdraw:"accountability_report_withdrawn"}[action];
      await audit(pool,request.auth.user_id,auditAction,"accountability_report",params.data.reportId,{review_status:reviewStatus,publication_status:publicationStatus});
      return response.json({report:result.rows[0]});
    }catch{return response.status(503).json({error:"accountability_publication_unavailable"});}
  });

  router.get("/impact/accountability-archive/:reportId",async(request,response)=>{
    if(!allowed(request,response,"impact:read"))return;
    if(!["clerk","secretariat"].includes(request.auth.role))return response.status(403).json({error:"permission_denied"});
    const params=z.object({reportId:uuid}).safeParse(request.params);
    if(!params.success)return response.status(400).json({error:"invalid_report_id"});
    try{
      const result=await pool.query(`SELECT id,title,period_from,period_to,created_at,report_snapshot,foreword,publication_status,published_at,withdrawn_at,review_status,submitted_at,reviewed_at,review_note
        FROM accountability_report_archive WHERE id=$1`,[params.data.reportId]);
      if(!result.rows[0])return response.status(404).json({error:"archived_report_not_found"});
      return response.json({report:result.rows[0]});
    }catch{return response.status(503).json({error:"accountability_archive_unavailable"});}
  });

  router.get("/review/voices", async (request, response) => {
    if (!allowed(request, response, "concerns:triage")) return;
    try {
      const result = await pool.query(
        `SELECT id, theme, title, description, county, sub_county, ward, status, urgency,
                is_public, source_forum, created_at, updated_at
         FROM concerns
         WHERE status <> 'referred_to_safeguarding' AND theme <> 'protection'
           AND status IN ('submitted','under_review') AND assigned_coordinator IS NULL
         ORDER BY CASE status WHEN 'submitted' THEN 0 WHEN 'under_review' THEN 1 ELSE 2 END,
                  created_at ASC
         LIMIT 100`
      );
      await audit(pool,request.auth.user_id,"child_voice_review_queue_accessed","concerns",null,{returned_count:result.rows.length});
      return response.json({ voices: result.rows });
    } catch {
      return response.status(503).json({ error: "voice_review_queue_unavailable" });
    }
  });

  router.get("/review/voices/register", async (request, response) => {
    if (!allowed(request, response, "concerns:triage")) return;
    try {
      const result = await pool.query(
        `SELECT id, theme, title, description, county, sub_county, ward, status,
                is_public, public_summary, created_at, updated_at
         FROM concerns
         WHERE theme <> 'protection' AND status <> 'referred_to_safeguarding'
           AND (assigned_coordinator IS NOT NULL OR status NOT IN ('submitted','under_review'))
         ORDER BY updated_at DESC, created_at DESC
         LIMIT 500`
      );
      await audit(pool,request.auth.user_id,"child_voice_review_register_accessed","concerns",null,{returned_count:result.rows.length});
      return response.json({ voices: result.rows });
    } catch {
      return response.status(503).json({ error: "voice_review_register_unavailable" });
    }
  });

  router.get("/coordinator/implementation/assignments", async (request, response) => {
    if (!allowed(request, response, "assignments:read")) return;
    try {
      const result = await pool.query(
        `SELECT r.resolution_number,m.title AS motion_title,sa.organisation,sa.due_at,
          latest.status AS progress_status,
          CASE WHEN latest.publication_status='published' THEN latest.public_summary ELSE NULL END AS public_summary,
          latest.created_at AS last_update_at,
          (sa.due_at IS NOT NULL AND sa.due_at < now() AND COALESCE(latest.status,'received') <> 'done') AS is_overdue
         FROM stakeholder_assignments sa
         JOIN resolutions r ON r.id=sa.resolution_id
         JOIN motions m ON m.id=r.motion_id
         LEFT JOIN LATERAL (
           SELECT status,public_summary,publication_status,created_at
           FROM stakeholder_updates WHERE assignment_id=sa.id
           ORDER BY created_at DESC LIMIT 1
         ) latest ON true
         WHERE sa.revoked_at IS NULL
         ORDER BY is_overdue DESC,sa.due_at ASC NULLS LAST
         LIMIT 200`
      );
      await audit(pool,request.auth.user_id,"coordinator_implementation_progress_accessed","stakeholder_assignments",null,{returned_count:result.rows.length});
      return response.json({assignments:result.rows});
    } catch {
      return response.status(503).json({error:"coordinator_implementation_progress_unavailable"});
    }
  });

  router.get("/review/safeguarding", async (request, response) => {
    if (!allowed(request, response, "safeguarding:refer")) return;
    try {
      const result = await pool.query(
        `SELECT id,title,description,county,sub_county,ward,status,created_at
         FROM concerns
         WHERE theme='protection' AND status <> 'referred_to_safeguarding'
         ORDER BY created_at ASC LIMIT 100`
      );
      await audit(pool,request.auth.user_id,"safeguarding_queue_accessed","safeguarding_queue",null,{returned_count:result.rows.length});
      return response.json({ referrals: result.rows });
    } catch {
      return response.status(503).json({ error: "safeguarding_queue_unavailable" });
    }
  });


  const safeguardingDecisionSchema=z.object({
    decision:z.enum(["keep_open","record_referral"]),
    referralNotes:z.string().trim().min(10).max(4000),
    destinationOrganisation:z.string().trim().min(2).max(200).optional(),
    externalReference:z.string().trim().min(2).max(160).optional(),
    followUpDueAt:z.string().datetime().optional()
  }).strict().refine(value=>value.decision!=="record_referral"||(Boolean(value.destinationOrganisation)&&Boolean(value.externalReference)));

  router.patch("/review/safeguarding/:voiceId",async(request,response)=>{
    if(!allowed(request,response,"safeguarding:refer"))return;
    const params=z.object({voiceId:uuid}).safeParse(request.params);
    const body=safeguardingDecisionSchema.safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_safeguarding_decision"});
    let client;
    try{
      client=await pool.connect();
      await client.query("BEGIN");
      const selected=await client.query(
        "SELECT id,theme,status FROM concerns WHERE id=$1 FOR UPDATE",
        [params.data.voiceId]
      );
      const concern=selected.rows[0];
      if(!concern||concern.theme!=="protection"||concern.status==="referred_to_safeguarding"){
        await client.query("ROLLBACK");
        return response.status(404).json({error:"safeguarding_concern_not_found"});
      }
      if(body.data.decision==="keep_open"){
        const updated=await client.query(
          "UPDATE concerns SET status='under_review',is_public=false,moderation_note=$1,assigned_coordinator=$2,updated_at=now() WHERE id=$3 RETURNING id,status,updated_at",
          [body.data.referralNotes,request.auth.user_id,params.data.voiceId]
        );
        await audit(client,request.auth.user_id,"safeguarding_concern_kept_under_review","concern",params.data.voiceId,{});
        await client.query("COMMIT");
        return response.json({concern:updated.rows[0]});
      }
      const dueAt=body.data.followUpDueAt?new Date(body.data.followUpDueAt):null;
      await client.query(
        "UPDATE concerns SET status='referred_to_safeguarding',is_public=false,moderation_note=$1,assigned_coordinator=$2,referral_due_at=$3,updated_at=now() WHERE id=$4",
        [body.data.referralNotes,request.auth.user_id,dueAt,params.data.voiceId]
      );
      const referral=await client.query(
        `INSERT INTO safeguarding_referrals
          (concern_id,referred_by,destination_organisation,external_reference,referral_notes,follow_up_due_at)
         VALUES ($1,$2,$3,$4,$5,$6)
         RETURNING id,concern_id,destination_organisation,external_reference,referral_notes,follow_up_due_at,referral_status,created_at`,
        [params.data.voiceId,request.auth.user_id,body.data.destinationOrganisation,body.data.externalReference,body.data.referralNotes,dueAt]
      );
      await audit(client,request.auth.user_id,"safeguarding_external_referral_recorded","safeguarding_referral",referral.rows[0].id,{concern_id:params.data.voiceId,destination_organisation:body.data.destinationOrganisation,external_reference:body.data.externalReference});
      await client.query("COMMIT");
      return response.status(201).json({referral:referral.rows[0]});
    }catch{
      if(client){try{await client.query("ROLLBACK");}catch{}}
      return response.status(503).json({error:"safeguarding_decision_unavailable"});
    }finally{client?.release();}
  });

  router.get("/review/safeguarding/history",async(request,response)=>{
    if(!allowed(request,response,"safeguarding:refer"))return;
    try{
      const result=await pool.query(
        `SELECT sr.id,sr.concern_id,c.title,c.county,c.sub_county,c.ward,
                sr.destination_organisation,sr.external_reference,sr.referral_notes,
                sr.follow_up_due_at,sr.referral_status,sr.created_at,u.full_name AS referred_by_name
         FROM safeguarding_referrals sr
         JOIN concerns c ON c.id=sr.concern_id
         JOIN users u ON u.id=sr.referred_by
         ORDER BY sr.created_at DESC LIMIT 100`
      );
      await audit(pool,request.auth.user_id,"safeguarding_referral_history_accessed","safeguarding_referrals",null,{returned_count:result.rows.length});
      return response.json({referrals:result.rows});
    }catch{
      return response.status(503).json({error:"safeguarding_history_unavailable"});
    }
  });

  router.patch("/safeguarding-referrals/:referralId/status",async(request,response)=>{
    if(!allowed(request,response,"safeguarding:refer"))return;
    const params=z.object({referralId:uuid}).safeParse(request.params);
    const body=z.object({status:z.enum(["follow_up_due","completed","withdrawn"])}).strict().safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_safeguarding_follow_up"});
    try{
      const updated=await pool.query(
        "UPDATE safeguarding_referrals SET referral_status=$1,updated_at=now() WHERE id=$2 RETURNING id,referral_status,updated_at",
        [body.data.status,params.data.referralId]
      );
      if(!updated.rowCount)return response.status(404).json({error:"safeguarding_referral_not_found"});
      await pool.query(
        "INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'safeguarding_referral_follow_up_updated','safeguarding_referral',$2,$3::jsonb)",
        [request.auth.user_id,params.data.referralId,JSON.stringify({status:body.data.status})]
      );
      return response.json({referral:updated.rows[0]});
    }catch{
      return response.status(503).json({error:"safeguarding_follow_up_unavailable"});
    }
  });

  router.patch("/review/voices/:voiceId", async (request, response) => {
    if (!allowed(request, response, "concerns:triage")) return;
    const params = z.object({ voiceId: uuid }).safeParse(request.params);
    const body = triageSchema.safeParse(request.body);
    if (!params.success || !body.success) return response.status(400).json({ error: "invalid_voice_triage" });
    if (body.data.status === "referred_to_safeguarding" && !hasPermission(request.auth.role, "safeguarding:refer")) {
      return response.status(403).json({ error: "safeguarding_referral_permission_required" });
    }
    if (body.data.status === "referred_to_safeguarding" && body.data.publish) {
      return response.status(400).json({ error: "safeguarding_content_cannot_be_published" });
    }
    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const updated = await client.query(
        `UPDATE concerns SET status=$1::concern_status, is_public=$2, urgency=CASE WHEN $1::concern_status='escalated'::concern_status THEN 'urgent' ELSE urgency END,
           public_summary=CASE WHEN $2 THEN $6::text ELSE NULL::text END,
           moderation_note=NULLIF($3::text,''), assigned_coordinator=$4, updated_at=now()
         WHERE id=$5 AND status <> 'referred_to_safeguarding' AND theme <> 'protection'
         RETURNING id, status, is_public, public_summary, updated_at`,
        [body.data.status, body.data.publish && body.data.status !== "referred_to_safeguarding",
          body.data.note, request.auth.user_id, params.data.voiceId, body.data.publicSummary || null]
      );
      if (!updated.rowCount) {
        await client.query("ROLLBACK");
        return response.status(404).json({ error: "voice_not_found_or_restricted" });
      }
      await audit(client, request.auth.user_id, "child_voice_triaged", "concern", params.data.voiceId,
        { status: body.data.status, published: updated.rows[0].is_public, public_summary_length: body.data.publicSummary?.length || 0, note: body.data.note || null });
      await client.query("COMMIT");
      return response.json({ voice: updated.rows[0] });
    } catch (error) {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      // Log only database diagnostics; never log contribution text or credentials.
      console.error("voice_triage_failed", {
        code: error?.code || null,
        constraint: error?.constraint || null,
        table: error?.table || null,
        column: error?.column || null,
        routine: error?.routine || null
      });
      return response.status(503).json({ error: "voice_triage_unavailable" });
    } finally { client?.release(); }
  });

  router.get("/sittings", async (request, response) => {
    if (!allowed(request, response, "assembly:read")) return;
    try {
      const result = await pool.query(
        `SELECT s.id, s.title, s.session_number, s.scheduled_at, s.venue, s.status,
                count(DISTINCT sa.user_id)::int AS attendance_count,
                count(DISTINCT m.id)::int AS motion_count
         FROM sittings s
         LEFT JOIN sitting_attendance sa ON sa.sitting_id=s.id
         LEFT JOIN motions m ON m.sitting_id=s.id
         WHERE ($1::boolean OR s.status <> 'draft')
         GROUP BY s.id
         ORDER BY s.scheduled_at DESC LIMIT 50`,
        [hasPermission(request.auth.role, "sittings:manage")],
      );
      return response.json({ sittings: result.rows });
    } catch {
      return response.status(503).json({ error: "sittings_unavailable" });
    }
  });

  router.post("/sittings", async (request, response) => {
    if (!allowed(request, response, "sittings:manage")) return;
    const parsed = sittingSchema.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: "invalid_sitting" });
    try {
      const result = await pool.query(
        `INSERT INTO sittings (title, session_number, scheduled_at, venue, created_by, status)
         VALUES ($1,$2,$3,NULLIF($4,''),$5,'draft')
         RETURNING id,title,session_number,scheduled_at,venue,status`,
        [parsed.data.title, parsed.data.sessionNumber || null, parsed.data.scheduledAt, parsed.data.venue, request.auth.user_id]
      );
      await pool.query(
        "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, metadata) VALUES ($1,'assembly_sitting_created','sitting',$2,$3::jsonb)",
        [request.auth.user_id, result.rows[0].id, JSON.stringify({ title: parsed.data.title })]
      );
      return response.status(201).json({ sitting: result.rows[0] });
    } catch {
      return response.status(503).json({ error: "sitting_creation_unavailable" });
    }
  });

  router.get("/sittings/:sittingId/quorum", async (request, response) => {
    if (!allowed(request, response, "assembly:read")) return;
    const params = z.object({ sittingId: uuid }).safeParse(request.params);
    if (!params.success) return response.status(400).json({ error: "invalid_sitting_id" });
    try {
      const result = await pool.query(
        `SELECT s.id AS sitting_id,s.status,s.quorum_rule_type,s.quorum_rule_value,
          s.quorum_configured_at,s.quorum_configured_by,
          (SELECT count(*)::int FROM assembly_delegate_seats ads JOIN users u ON u.id=ads.user_id WHERE u.role='delegate' AND u.status='active') AS eligible_delegate_count,
          (SELECT count(DISTINCT sa.user_id)::int FROM sitting_attendance sa JOIN users u ON u.id=sa.user_id JOIN assembly_delegate_seats ads ON ads.user_id=sa.user_id WHERE sa.sitting_id=s.id AND u.role='delegate' AND u.status='active' AND sa.left_at IS NULL) AS present_delegate_count
         FROM sittings s WHERE s.id=$1`,
        [params.data.sittingId]
      );
      if (!result.rowCount) return response.status(404).json({ error: "sitting_not_found" });
      const row = result.rows[0];
      const configured = Boolean(row.quorum_rule_type && row.quorum_rule_value !== null);
      const statutoryMinimum = Math.ceil(Number(row.eligible_delegate_count) / 3);
      const configuredMinimum = !configured ? 0 : row.quorum_rule_type === "percentage"
        ? Math.ceil(Number(row.eligible_delegate_count) * Number(row.quorum_rule_value) / 100)
        : Number(row.quorum_rule_value);
      const required = Math.max(statutoryMinimum, configuredMinimum);
      return response.json({ quorum: {
        configured, ruleType: row.quorum_rule_type, ruleValue: row.quorum_rule_value,
        eligibleDelegateCount: Number(row.eligible_delegate_count),
        presentDelegateCount: Number(row.present_delegate_count),
        requiredCount: required,
        satisfied: Number(row.eligible_delegate_count) > 0 && Number(row.present_delegate_count) >= required,
        configuredAt: row.quorum_configured_at,
        configuredBy: row.quorum_configured_by
      }});
    } catch {
      return response.status(503).json({ error: "quorum_status_unavailable" });
    }
  });

  router.patch("/sittings/:sittingId/quorum", async (request, response) => {
    if (!allowed(request, response, "sittings:manage")) return;
    const params = z.object({ sittingId: uuid }).safeParse(request.params);
    const body = z.object({
      ruleType: z.enum(["percentage", "count"]),
      ruleValue: z.number().int().positive()
    }).strict().superRefine((value, ctx) => {
      if (value.ruleType === "percentage" && value.ruleValue > 100) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "percentage_must_not_exceed_100" });
      }
      if (value.ruleType === "count" && value.ruleValue > 1000) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "count_must_not_exceed_1000" });
      }
    }).safeParse(request.body);
    if (!params.success || !body.success) return response.status(400).json({ error: "invalid_quorum_rule" });
    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const sitting = await client.query("SELECT id,status FROM sittings WHERE id=$1 FOR UPDATE", [params.data.sittingId]);
      if (!sitting.rowCount) {
        await client.query("ROLLBACK");
        return response.status(404).json({ error: "sitting_not_found" });
      }
      if (!["draft", "published"].includes(sitting.rows[0].status)) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "quorum_rule_locked_after_sitting_starts" });
      }
      const updated = await client.query(
        `UPDATE sittings SET quorum_rule_type=$1,quorum_rule_value=$2,
          quorum_configured_by=$3,quorum_configured_at=now(),updated_at=now()
         WHERE id=$4 RETURNING id,quorum_rule_type,quorum_rule_value,quorum_configured_by,quorum_configured_at`,
        [body.data.ruleType, body.data.ruleValue, request.auth.user_id, params.data.sittingId]
      );
      await audit(client, request.auth.user_id, "assembly_quorum_rule_configured", "sitting", params.data.sittingId, {
        rule_type: body.data.ruleType, rule_value: body.data.ruleValue
      });
      await client.query("COMMIT");
      return response.json({ quorumRule: updated.rows[0] });
    } catch {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      return response.status(503).json({ error: "quorum_rule_update_unavailable" });
    } finally { client?.release(); }
  });

  router.post("/sittings/:sittingId/open", async (request, response) => {
    if (!allowed(request, response, "sittings:open")) return;
    const params = z.object({ sittingId: uuid }).safeParse(request.params);
    if (!params.success) return response.status(400).json({ error: "invalid_sitting_id" });
    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const current = await client.query(
        "SELECT id,status,quorum_rule_type,quorum_rule_value FROM sittings WHERE id=$1 FOR UPDATE",
        [params.data.sittingId]
      );
      if (!current.rowCount) {
        await client.query("ROLLBACK");
        return response.status(404).json({ error: "sitting_not_found" });
      }
      if (current.rows[0].status !== "published") {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "sitting_must_be_published_before_opening" });
      }
      const agenda = await client.query(
        "SELECT count(*)::int AS count FROM agenda_items WHERE sitting_id=$1 AND status='published'",
        [params.data.sittingId]
      );
      if (Number(agenda.rows[0]?.count || 0) < 1) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "published_agenda_required" });
      }
      const quorum = await client.query(
        `SELECT
          (SELECT count(*)::int FROM assembly_delegate_seats ads JOIN users u ON u.id=ads.user_id WHERE u.role='delegate' AND u.status='active') AS eligible_count,
          (SELECT count(DISTINCT sa.user_id)::int FROM sitting_attendance sa JOIN users u ON u.id=sa.user_id JOIN assembly_delegate_seats ads ON ads.user_id=sa.user_id WHERE sa.sitting_id=$1 AND sa.left_at IS NULL AND u.role='delegate' AND u.status='active') AS present_count`,
        [params.data.sittingId]
      );
      const rule = current.rows[0];
      const configured = Boolean(rule.quorum_rule_type && rule.quorum_rule_value !== null);
      const eligible = Number(quorum.rows[0]?.eligible_count || 0);
      const present = Number(quorum.rows[0]?.present_count || 0);
      const statutoryMinimum = Math.ceil(eligible / 3);
      const configuredMinimum = !configured ? 0 : rule.quorum_rule_type === "percentage"
        ? Math.ceil(eligible * Number(rule.quorum_rule_value) / 100)
        : Number(rule.quorum_rule_value);
      const required = Math.max(statutoryMinimum, configuredMinimum);
      const quorumSatisfied = eligible > 0 && present >= required;
      if (!quorumSatisfied) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "quorum_not_met", eligibleDelegateCount: eligible, presentDelegateCount: present, requiredCount: required });
      }
      const updated = await client.query(
        "UPDATE sittings SET status='in_progress',updated_at=now() WHERE id=$1 RETURNING id,status",
        [params.data.sittingId]
      );
      await audit(client, request.auth.user_id, "assembly_sitting_opened_by_speaker", "sitting", params.data.sittingId, {
        published_agenda_items: Number(agenda.rows[0].count),
        quorum_configured: configured, quorum_rule_type: rule.quorum_rule_type,
        quorum_rule_value: rule.quorum_rule_value, eligible_delegate_count: eligible,
        present_delegate_count: present, quorum_required_count: required,
        quorum_satisfied: quorumSatisfied
      });
      await client.query("COMMIT");
      await notifyRoles(["delegate", "clerk"], "assembly", "Assembly sitting opened", "The Speaker has formally opened the Assembly sitting.", "Assembly Operations");
      return response.json({ sitting: updated.rows[0], opening: {
        quorumConfigured: configured, quorumSatisfied, eligibleDelegateCount: eligible,
        presentDelegateCount: present, requiredCount: required
      }});
    } catch {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      return response.status(503).json({ error: "sitting_open_unavailable" });
    } finally { client?.release(); }
  });

  router.patch("/sittings/:sittingId/status", async (request, response) => {
    if (!allowed(request, response, "sittings:manage")) return;
    const params = z.object({ sittingId: uuid }).safeParse(request.params);
    const body = z.object({ status: z.enum(["published","in_progress","concluded","cancelled"]) }).strict().safeParse(request.body);
    if (!params.success || !body.success) return response.status(400).json({ error: "invalid_sitting_status" });

    // Publishing is a single atomic statement: avoid waiting for a separately
    // checked-out transaction connection in the Clerk control-room workflow.
    if (body.data.status === "published") {
      try {
        const result = await pool.query(
          `WITH current_sitting AS (
             SELECT id,status FROM sittings WHERE id=$1
           ), updated AS (
             UPDATE sittings
             SET status='published',
                 published_at=COALESCE(published_at,now()),
                 updated_at=now()
             WHERE id=$1 AND status='draft'
             RETURNING id,status
           ), logged AS (
             INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata)
             SELECT $2,'assembly_sitting_status_changed','sitting',u.id,
                    jsonb_build_object('from_status',c.status,'to_status','published')
             FROM updated u CROSS JOIN current_sitting c
             RETURNING entity_id
           )
           SELECT u.id,u.status FROM updated u
           WHERE (SELECT count(*) FROM logged)>=0`,
          [params.data.sittingId,request.auth.user_id]
        );
        if (result.rowCount) {
          void notifyRoles(["delegate","speaker"], "assembly", "Assembly sitting update", "An Assembly sitting has been published or moved into session.", "Assembly Operations").catch(() => {});
          return response.json({ sitting: result.rows[0] });
        }
        const current = await pool.query("SELECT id,status FROM sittings WHERE id=$1",[params.data.sittingId]);
        if (!current.rowCount) return response.status(404).json({ error: "sitting_not_found" });
        if (current.rows[0].status === "published") return response.json({ sitting: current.rows[0] });
        return response.status(409).json({ error: "invalid_sitting_transition", currentStatus: current.rows[0].status, requestedStatus: "published" });
      } catch {
        return response.status(503).json({ error: "sitting_update_unavailable" });
      }
    }

    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const current = await client.query(
        "SELECT id,status FROM sittings WHERE id=$1 FOR UPDATE",
        [params.data.sittingId]
      );
      if (!current.rowCount) {
        await client.query("ROLLBACK");
        return response.status(404).json({ error: "sitting_not_found" });
      }
      const from = current.rows[0].status;
      const to = body.data.status;
      const transitions = {
        draft: ["published","cancelled"],
        published: ["cancelled"],
        in_progress: ["concluded","cancelled"],
        concluded: [],
        cancelled: []
      };
      if (!transitions[from]?.includes(to)) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "invalid_sitting_transition", currentStatus: from, requestedStatus: to });
      }
      if (to === "in_progress") {
        const agenda = await client.query(
          "SELECT count(*)::int AS count FROM agenda_items WHERE sitting_id=$1 AND status='published'",
          [params.data.sittingId]
        );
        if (Number(agenda.rows[0]?.count || 0) < 1) {
          await client.query("ROLLBACK");
          return response.status(409).json({ error: "published_agenda_required" });
        }
        const quorum = await client.query(
          "SELECT (SELECT count(*)::int FROM assembly_delegate_seats ads JOIN users u ON u.id=ads.user_id WHERE u.role='delegate' AND u.status='active') AS eligible_count, (SELECT count(DISTINCT sa.user_id)::int FROM sitting_attendance sa JOIN users u ON u.id=sa.user_id JOIN assembly_delegate_seats ads ON ads.user_id=sa.user_id WHERE sa.sitting_id=$1 AND sa.left_at IS NULL AND u.role='delegate' AND u.status='active') AS present_count",
          [params.data.sittingId]
        );
        const eligible = Number(quorum.rows[0]?.eligible_count || 0);
        const present = Number(quorum.rows[0]?.present_count || 0);
        const required = Math.ceil(eligible / 3);
        if (!eligible || present < required) {
          await client.query("ROLLBACK");
          return response.status(409).json({ error: "quorum_not_met", eligibleDelegateCount: eligible, presentDelegateCount: present, requiredCount: required });
        }
      }
      let closeoutSnapshot = null;
      if (to === "concluded") {
        const closeout = await client.query(
          `SELECT
             (SELECT count(*)::int FROM motions m
              WHERE m.sitting_id=$1 AND (
                m.status IN ('submitted','under_debate') OR
                (m.status='committee_review' AND NOT EXISTS (
                  SELECT 1 FROM resolutions r WHERE r.motion_id=m.id
                ))
              )) AS unresolved_motions,
             (SELECT count(*)::int FROM debate_requests dr
              JOIN motions m ON m.id=dr.motion_id
              WHERE m.sitting_id=$1 AND (dr.status='pending' OR (dr.status='approved' AND dr.speaking_ended_at IS NULL))) AS active_speaker_requests,
             (SELECT count(*)::int FROM motions m
              WHERE m.sitting_id=$1 AND m.vote_opened_at IS NOT NULL AND m.vote_closed_at IS NULL) AS open_divisions,
             (SELECT count(*)::int FROM official_documents
              WHERE sitting_id=$1 AND document_type='minutes' AND status='available') AS verified_minutes,
             (SELECT count(*)::int FROM sitting_attendance WHERE sitting_id=$1) AS attendance_count,
             (SELECT count(*)::int FROM agenda_items WHERE sitting_id=$1) AS agenda_item_count,
             (SELECT count(*)::int FROM motions WHERE sitting_id=$1) AS motion_count,
             (SELECT count(v.id)::int FROM votes v JOIN motions m ON m.id=v.motion_id
              WHERE m.sitting_id=$1) AS votes_cast,
             (SELECT count(r.id)::int FROM resolutions r JOIN motions m ON m.id=r.motion_id
              WHERE m.sitting_id=$1) AS resolutions_count`,
          [params.data.sittingId]
        );
        closeoutSnapshot = closeout.rows[0] || {};
        const blockers = [];
        if (Number(closeoutSnapshot.unresolved_motions || 0) > 0) blockers.push("unresolved_motions");
        if (Number(closeoutSnapshot.active_speaker_requests || 0) > 0) blockers.push("active_speaker_requests");
        if (Number(closeoutSnapshot.open_divisions || 0) > 0) blockers.push("open_divisions");
        if (Number(closeoutSnapshot.verified_minutes || 0) < 1) blockers.push("verified_minutes_required");
        if (blockers.length) {
          await client.query("ROLLBACK");
          return response.status(409).json({ error: "sitting_closeout_incomplete", blockers, counts: closeoutSnapshot });
        }
      }
      if (to === "concluded") {
        const retired = await client.query(
          "UPDATE assembly_broadcast_sources SET live_published=false,updated_by=$2,updated_at=now() WHERE sitting_id=$1 AND live_published=true RETURNING sitting_id",
          [params.data.sittingId,request.auth.user_id]
        );
        if (retired.rowCount) {
          await client.query(
            "INSERT INTO assembly_broadcast_events (sitting_id,actor_user_id,event_type,details) VALUES ($1,$2,'live_retired',$3::jsonb)",
            [params.data.sittingId,request.auth.user_id,JSON.stringify({reason:"sitting_concluded"})]
          );
        }
      }
      const result = await client.query(
        `UPDATE sittings SET status=$1,
          published_at=CASE WHEN $1='published' AND published_at IS NULL THEN now() ELSE published_at END,
          concluded_at=CASE WHEN $1='concluded' THEN now() ELSE concluded_at END,
          updated_at=now()
         WHERE id=$2 RETURNING id,status`,
        [to, params.data.sittingId]
      );
      await audit(client,request.auth.user_id,"assembly_sitting_status_changed","sitting",params.data.sittingId,{
        from_status:from,to_status:to,
        ...(closeoutSnapshot ? { closeout_snapshot: closeoutSnapshot } : {})
      });
      await client.query("COMMIT");
      if (to === "published" || to === "in_progress") {
        // Notifications must never hold the sitting status response open.
        void notifyRoles(["delegate","speaker"], "assembly", "Assembly sitting update", "An Assembly sitting has been published or moved into session.", "Assembly Operations").catch(() => {});
      }
      return response.json({ sitting: result.rows[0] });
    } catch {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      return response.status(503).json({ error: "sitting_update_unavailable" });
    } finally { client?.release(); }
  });


  const agendaCreateSchema = z.object({
    itemNumber: z.coerce.number().int().positive().optional(),
    title: z.string().trim().min(5).max(240),
    description: z.string().trim().max(4000).optional().default(""),
    estimatedMinutes: z.coerce.number().int().min(1).max(180).optional(),
    motionId: uuid.optional()
  });
  const agendaUpdateSchema = z.object({
    itemNumber: z.coerce.number().int().positive().optional(),
    title: z.string().trim().min(5).max(240).optional(),
    description: z.string().trim().max(4000).optional(),
    estimatedMinutes: z.coerce.number().int().min(1).max(180).nullable().optional(),
    motionId: uuid.nullable().optional(),
    status: z.enum(["draft","published"]).optional()
  }).strict().refine(value => Object.keys(value).length > 0);

  router.get("/sittings/:sittingId/agenda", async (request, response) => {
    if (!allowed(request, response, "assembly:read")) return;
    const params = z.object({ sittingId: uuid }).safeParse(request.params);
    if (!params.success) return response.status(400).json({ error: "invalid_sitting_id" });
    try {
      const canManage = hasPermission(request.auth.role,"assembly:manage");
      const result = await pool.query(
        `SELECT ai.id,ai.sitting_id,ai.item_number,ai.title,ai.description,
                ai.estimated_minutes,ai.linked_motion_id,ai.status,ai.published_at,
                m.title AS linked_motion_title
         FROM agenda_items ai
         JOIN sittings s ON s.id=ai.sitting_id
         LEFT JOIN motions m ON m.id=ai.linked_motion_id
         WHERE ai.sitting_id=$1
           AND ($2::boolean OR (s.status<>'draft' AND ai.status='published'))
         ORDER BY ai.item_number`,
        [params.data.sittingId,canManage]
      );
      return response.json({ agenda: result.rows });
    } catch {
      return response.status(503).json({ error: "sitting_agenda_unavailable" });
    }
  });

  router.post("/sittings/:sittingId/agenda", async (request, response) => {
    if (!allowed(request, response, "assembly:manage")) return;
    const params = z.object({ sittingId: uuid }).safeParse(request.params);
    const body = agendaCreateSchema.safeParse(request.body);
    if (!params.success || !body.success) return response.status(400).json({ error: "invalid_agenda_item" });
    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const sitting = await client.query("SELECT id,status FROM sittings WHERE id=$1 FOR UPDATE",[params.data.sittingId]);
      if (!sitting.rowCount || !["draft","published"].includes(sitting.rows[0].status)) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "sitting_agenda_locked" });
      }
      if (body.data.motionId) {
        const linked = await client.query("SELECT id FROM motions WHERE id=$1 AND sitting_id=$2",[body.data.motionId,params.data.sittingId]);
        if (!linked.rowCount) {
          await client.query("ROLLBACK");
          return response.status(400).json({ error: "linked_motion_must_belong_to_sitting" });
        }
      }
      const created = await client.query(
        `INSERT INTO agenda_items
          (sitting_id,item_number,title,description,estimated_minutes,linked_motion_id,created_by)
         VALUES ($1,COALESCE($2,(SELECT COALESCE(MAX(item_number),0)+1 FROM agenda_items WHERE sitting_id=$1)),
           $3,$4,$5,$6,$7)
         RETURNING id,sitting_id,item_number,title,description,estimated_minutes,linked_motion_id,status,published_at`,
        [params.data.sittingId,body.data.itemNumber||null,body.data.title,body.data.description,
         body.data.estimatedMinutes??null,body.data.motionId??null,request.auth.user_id]
      );
      await audit(client,request.auth.user_id,"assembly_agenda_item_created","agenda_item",created.rows[0].id,{sitting_id:params.data.sittingId,item_number:created.rows[0].item_number});
      await client.query("COMMIT");
      return response.status(201).json({ agendaItem: created.rows[0] });
    } catch {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      return response.status(503).json({ error: "agenda_item_creation_unavailable" });
    } finally { client?.release(); }
  });

  router.patch("/agenda/:itemId", async (request, response) => {
    if (!allowed(request, response, "assembly:manage")) return;
    const params = z.object({ itemId: uuid }).safeParse(request.params);
    const body = agendaUpdateSchema.safeParse(request.body);
    if (!params.success || !body.success) return response.status(400).json({ error: "invalid_agenda_update" });
    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const existing = await client.query(
        `SELECT ai.id,ai.sitting_id,s.status AS sitting_status
         FROM agenda_items ai JOIN sittings s ON s.id=ai.sitting_id
         WHERE ai.id=$1 FOR UPDATE OF ai,s`,
        [params.data.itemId]
      );
      if (!existing.rowCount) {
        await client.query("ROLLBACK");
        return response.status(404).json({ error: "agenda_item_not_found" });
      }
      const sittingId=existing.rows[0].sitting_id;
      if (!["draft","published"].includes(existing.rows[0].sitting_status)) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "sitting_agenda_locked" });
      }
      if (body.data.motionId) {
        const linked = await client.query("SELECT id FROM motions WHERE id=$1 AND sitting_id=$2",[body.data.motionId,sittingId]);
        if (!linked.rowCount) {
          await client.query("ROLLBACK");
          return response.status(400).json({ error: "linked_motion_must_belong_to_sitting" });
        }
      }
      const input=body.data;
      const updated=await client.query(
        `UPDATE agenda_items SET
           item_number=COALESCE($2,item_number),
           title=COALESCE($3,title),
           description=COALESCE($4,description),
           estimated_minutes=CASE WHEN $5::boolean THEN $6::smallint ELSE estimated_minutes END,
           linked_motion_id=CASE WHEN $7::boolean THEN $8::uuid ELSE linked_motion_id END,
           status=COALESCE($9,status),
           published_at=CASE WHEN $9='published' AND status<>'published' THEN now() ELSE published_at END,
           updated_by=$10,updated_at=now()
         WHERE id=$1
         RETURNING id,sitting_id,item_number,title,description,estimated_minutes,linked_motion_id,status,published_at`,
        [params.data.itemId,input.itemNumber??null,input.title??null,input.description??null,
         Object.hasOwn(input,"estimatedMinutes"),input.estimatedMinutes??null,
         Object.hasOwn(input,"motionId"),input.motionId??null,input.status??null,request.auth.user_id]
      );
      await audit(client,request.auth.user_id,"assembly_agenda_item_updated","agenda_item",params.data.itemId,{fields:Object.keys(input)});
      await client.query("COMMIT");
      return response.json({ agendaItem: updated.rows[0] });
    } catch {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      return response.status(503).json({ error: "agenda_item_update_unavailable" });
    } finally { client?.release(); }
  });

  router.get("/motions", async (request, response) => {
    if (!allowed(request, response, "motions:read")) return;
    try {
      const result = await pool.query(
        `SELECT m.id,m.sitting_id,m.title,m.description,m.committee,m.status,m.created_at,m.vote_opened_at,m.vote_closed_at,s.title AS sitting_title,
          count(v.id)::int AS votes_cast,
          count(v.id) FILTER (WHERE v.choice='yes')::int AS yes_count,
          count(v.id) FILTER (WHERE v.choice='no')::int AS no_count,
          count(v.id) FILTER (WHERE v.choice='abstain')::int AS abstain_count,
          m.decision_category,m.decision_yes_required,m.decision_valid_votes,m.decision_passed,m.decision_recorded_at,
          COALESCE(bool_or(v.user_id=$2),false) AS own_has_voted
         FROM motions m JOIN sittings s ON s.id=m.sitting_id
         LEFT JOIN votes v ON v.motion_id=m.id
         WHERE (s.status <> 'draft' OR $1 = 'clerk')
         GROUP BY m.id,s.title ORDER BY m.created_at DESC LIMIT 100`
      , [request.auth.role, request.auth.user_id]
      );
      return response.json({ motions: result.rows });
    } catch {
      return response.status(503).json({ error: "motions_unavailable" });
    }
  });

  router.post("/sittings/:sittingId/motions", async (request, response) => {
    if (!allowed(request, response, "motions:manage")) return;
    const params = z.object({ sittingId: uuid }).safeParse(request.params);
    const body = motionSchema.safeParse(request.body);
    if (!params.success || !body.success) return response.status(400).json({ error: "invalid_motion" });
    try {
      const sitting = await pool.query("SELECT id,status FROM sittings WHERE id=$1", [params.data.sittingId]);
      if (!sitting.rowCount || !["draft","published","in_progress"].includes(sitting.rows[0].status)) {
        return response.status(409).json({ error: "sitting_unavailable_for_motions" });
      }
      const result = await pool.query(
        `INSERT INTO motions (sitting_id,title,description,proposed_by,committee,status,submitted_at)
         VALUES ($1,$2,$3,$4,NULLIF($5,''),'submitted',now())
         RETURNING id,title,description,committee,status,created_at`,
        [params.data.sittingId, body.data.title, body.data.description, request.auth.user_id, body.data.committee]
      );
      await pool.query(
        "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, metadata) VALUES ($1,'assembly_motion_submitted','motion',$2,$3::jsonb)",
        [request.auth.user_id, result.rows[0].id, JSON.stringify({ sitting_id: params.data.sittingId })]
      );
      return response.status(201).json({ motion: result.rows[0] });
    } catch {
      return response.status(503).json({ error: "motion_submission_unavailable" });
    }
  });

  router.get("/motions/:motionId/voices", async (request, response) => {
    if (!allowed(request, response, "motions:read")) return;
    const params = z.object({ motionId: uuid }).safeParse(request.params);
    if (!params.success) return response.status(400).json({ error: "invalid_motion" });
    try {
      const result = await pool.query(
        `SELECT l.id,l.motion_id,l.concern_id,l.created_at,c.public_summary,c.theme,c.county,c.sub_county,c.ward
         FROM motion_voice_links l
         JOIN concerns c ON c.id=l.concern_id
         WHERE l.motion_id=$1 AND c.is_public=true AND c.public_summary IS NOT NULL
           AND c.status <> 'referred_to_safeguarding' AND c.theme <> 'protection'
         ORDER BY l.created_at ASC`,
        [params.data.motionId]
      );
      return response.json({ voices: result.rows });
    } catch {
      return response.status(503).json({ error: "motion_voices_unavailable" });
    }
  });

  router.post("/motions/:motionId/voices", async (request, response) => {
    if (!allowed(request, response, "motions:manage")) return;
    const params = z.object({ motionId: uuid }).safeParse(request.params);
    const body = z.object({ voiceId: uuid }).strict().safeParse(request.body);
    if (!params.success || !body.success) return response.status(400).json({ error: "invalid_motion_voice_link" });
    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const motion = await client.query("SELECT id FROM motions WHERE id=$1 FOR UPDATE", [params.data.motionId]);
      if (!motion.rowCount) {
        await client.query("ROLLBACK");
        return response.status(404).json({ error: "motion_not_found" });
      }
      const voice = await client.query(
        `SELECT id, public_summary FROM concerns
         WHERE id=$1 AND is_public=true AND public_summary IS NOT NULL
           AND status <> 'referred_to_safeguarding' AND theme <> 'protection'
         FOR SHARE`,
        [body.data.voiceId]
      );
      if (!voice.rowCount) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "approved_public_voice_required" });
      }
      const linked = await client.query(
        `INSERT INTO motion_voice_links (motion_id,concern_id,linked_by)
         VALUES ($1,$2,$3)
         RETURNING id,motion_id,concern_id,created_at`,
        [params.data.motionId, body.data.voiceId, request.auth.user_id]
      );
      await audit(client, request.auth.user_id, "public_voice_linked_to_motion", "motion_voice_link", linked.rows[0].id,
        { motion_id: params.data.motionId, concern_id: body.data.voiceId });
      await client.query("COMMIT");
      return response.status(201).json({ link: { ...linked.rows[0], public_summary: voice.rows[0].public_summary } });
    } catch (error) {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      if (error?.code === "23505") return response.status(409).json({ error: "voice_already_linked_to_motion" });
      return response.status(503).json({ error: "motion_voice_link_unavailable" });
    } finally { client?.release(); }
  });

  router.patch("/motions/:motionId/classification", async (request, response) => {
    if (!allowed(request, response, "motions:manage") || request.auth.role !== "clerk") return response.status(403).json({ error: "permission_denied" });
    const params = z.object({ motionId: uuid }).safeParse(request.params);
    const body = z.object({ category: z.enum(["ordinary","important","charter_amendment"]) }).strict().safeParse(request.body);
    if (!params.success || !body.success) return response.status(400).json({ error: "invalid_decision_classification" });
    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const current = await client.query("SELECT id,status,vote_opened_at,vote_closed_at,decision_category FROM motions WHERE id=$1 FOR UPDATE", [params.data.motionId]);
      if (!current.rowCount) { await client.query("ROLLBACK"); return response.status(404).json({ error: "motion_not_found" }); }
      if (current.rows[0].status !== "submitted" || current.rows[0].vote_opened_at || current.rows[0].vote_closed_at) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "decision_classification_locked" });
      }
      const updated = await client.query("UPDATE motions SET decision_category=$1,decision_yes_required=NULL,decision_valid_votes=NULL,decision_passed=NULL,decision_recorded_at=NULL,updated_at=now() WHERE id=$2 RETURNING id,decision_category", [body.data.category, params.data.motionId]);
      await client.query("INSERT INTO assembly_proceedings (sitting_id,motion_id,actor_user_id,entry_type,content,status) VALUES ((SELECT sitting_id FROM motions WHERE id=$1),$1,$2,'decision_classification',$3,'recorded')", [params.data.motionId, request.auth.user_id, "The Clerk classified this motion as "+body.data.category.replaceAll("_"," ")+". The classification is locked when debate opens."]);
      await audit(client, request.auth.user_id, "assembly_motion_decision_classified", "motion", params.data.motionId, { category: body.data.category, previous_category: current.rows[0].decision_category || null });
      await client.query("COMMIT");
      return response.json({ motion: updated.rows[0] });
    } catch (error) {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      return response.status(503).json({ error: "decision_classification_unavailable" });
    } finally { client?.release(); }
  });

  router.patch("/motions/:motionId/status", async (request, response) => {
    if (!hasPermission(request.auth?.role, "motions:manage") && !hasPermission(request.auth?.role, "motions:preside")) return response.status(403).json({ error: "permission_denied" });
    const params = z.object({ motionId: uuid }).safeParse(request.params);
    const body = z.object({ status: z.enum(["under_debate","committee_review","withdrawn"]) }).strict().safeParse(request.body);
    if (!params.success || !body.success) return response.status(400).json({ error: "invalid_motion_status" });
    let client;
    let failureStage = "acquire_connection";
    try {
      client = await pool.connect();
      failureStage = "begin_transaction";
      await client.query("BEGIN");
      failureStage = "load_motion_and_sitting";
      const current = await client.query(
        `SELECT m.id,m.status,m.vote_opened_at,m.vote_closed_at,m.decision_category,s.status AS sitting_status
         FROM motions m JOIN sittings s ON s.id=m.sitting_id
         WHERE m.id=$1 FOR UPDATE OF m,s`,
        [params.data.motionId]
      );
      if (!current.rowCount) {
        await client.query("ROLLBACK");
        return response.status(404).json({ error: "motion_not_found" });
      }
      const from = current.rows[0].status;
      const sittingStatus = current.rows[0].sitting_status;
      const to = body.data.status;
      const valid =
        (from === "submitted" && to === "under_debate" && sittingStatus === "in_progress" && Boolean(current.rows[0].decision_category)) ||
        (from === "under_debate" && to === "committee_review" && sittingStatus === "in_progress") ||
        (["submitted","under_debate","committee_review"].includes(from) && to === "withdrawn" && !["concluded","cancelled"].includes(sittingStatus));
      if (!valid) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: from === "submitted" && to === "under_debate" && !current.rows[0].decision_category ? "decision_classification_required" : "invalid_motion_transition", currentStatus: from, sittingStatus });
      }
      if (to === "committee_review") {
        const pendingAmendments = await client.query(
          `SELECT count(*)::int AS pending_count FROM motion_amendments
           WHERE motion_id=$1 AND (
             admissibility_status='pending'
             OR (admissibility_status='admitted' AND status='proposed')
             OR (vote_opened_at IS NOT NULL AND vote_closed_at IS NULL)
           )`,
          [params.data.motionId]
        );
        const pendingCount = Number(pendingAmendments.rows[0]?.pending_count || 0);
        if (pendingCount > 0) {
          await client.query("ROLLBACK");
          return response.status(409).json({ error: "amendments_require_disposition", pendingAmendments: pendingCount });
        }
        if (!current.rows[0].vote_opened_at || !current.rows[0].vote_closed_at) {
          await client.query("ROLLBACK");
          return response.status(409).json({ error: "division_must_be_closed" });
        }
        const recordedVotes = await client.query("SELECT count(*)::int AS votes_cast FROM votes WHERE motion_id=$1", [params.data.motionId]);
        if (Number(recordedVotes.rows[0]?.votes_cast || 0) < 1) {
          await client.query("ROLLBACK");
          return response.status(409).json({ error: "recorded_vote_required" });
        }
      }
      failureStage = "update_motion";
      const result = await client.query(
        "UPDATE motions SET status=$1,closed_at=CASE WHEN $3 THEN now() ELSE closed_at END,updated_at=now() WHERE id=$2 RETURNING id,status",
        [to, params.data.motionId, to === "withdrawn"]
      );
      failureStage = "record_proceedings";
      await client.query(
        "INSERT INTO assembly_proceedings (sitting_id,motion_id,actor_user_id,entry_type,content,status) VALUES ((SELECT sitting_id FROM motions WHERE id=$1),$1,$2,'motion_status',$3,'recorded')",
        [params.data.motionId,request.auth.user_id,"Motion status changed from "+from.replaceAll("_"," ")+" to "+to.replaceAll("_"," ")+ "."]
      );
      failureStage = "write_audit_log";
      await audit(client,request.auth.user_id,"assembly_motion_status_changed","motion",params.data.motionId,{from_status:from,to_status:to,sitting_status:sittingStatus});
      failureStage = "commit_transaction";
      await client.query("COMMIT");
      return response.json({ motion: result.rows[0] });
    } catch (error) {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      console.error("[operations] motion status update failed", {
        stage: failureStage,
        role: request.auth?.role || "unknown",
        errorName: typeof error?.name === "string" ? error.name : "Error",
        errorCode: typeof error?.code === "string" ? error.code : undefined
      });
      return response.status(503).json({ error: "motion_update_unavailable" });
    } finally { client?.release(); }
  });

  router.patch("/motions/:motionId/vote", async (request,response) => {
    if (!allowed(request,response,"motions:preside")) return;
    const params=z.object({motionId:uuid}).safeParse(request.params);
    const body=z.object({action:z.enum(["open","close"])}).strict().safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_motion_vote_action"});
    let client;
    try{
      client=await pool.connect(); await client.query("BEGIN");
      const selected=await client.query(
        "SELECT m.id,m.sitting_id,m.status,m.vote_opened_at,m.vote_closed_at,m.decision_category,s.status AS sitting_status,s.quorum_rule_type,s.quorum_rule_value FROM motions m JOIN sittings s ON s.id=m.sitting_id WHERE m.id=$1 FOR UPDATE OF m,s",
        [params.data.motionId]
      );
      const motion=selected.rows[0];
      if(!motion||motion.status!=="under_debate"||motion.sitting_status!=="in_progress"){
        await client.query("ROLLBACK");return response.status(409).json({error:"motion_not_open_for_division"});
      }
      if(body.data.action==="open"){
        if (!motion.decision_category) { await client.query("ROLLBACK"); return response.status(409).json({error:"decision_classification_required"}); }
        const quorum = await client.query(
          "SELECT (SELECT count(*)::int FROM assembly_delegate_seats ads JOIN users u ON u.id=ads.user_id WHERE u.role='delegate' AND u.status='active') AS eligible_count, (SELECT count(DISTINCT sa.user_id)::int FROM sitting_attendance sa JOIN users u ON u.id=sa.user_id JOIN assembly_delegate_seats ads ON ads.user_id=sa.user_id WHERE sa.sitting_id=$1 AND sa.left_at IS NULL AND u.role='delegate' AND u.status='active') AS present_count",
          [motion.sitting_id]
        );
        const eligible = Number(quorum.rows[0]?.eligible_count || 0);
        const present = Number(quorum.rows[0]?.present_count || 0);
        const statutoryMinimum = Math.ceil(eligible / 3);
        const configuredMinimum = !motion.quorum_rule_type || motion.quorum_rule_value === null ? 0 : motion.quorum_rule_type === "percentage" ? Math.ceil(eligible * Number(motion.quorum_rule_value) / 100) : Number(motion.quorum_rule_value);
        const required = Math.max(statutoryMinimum, configuredMinimum);
        if (!eligible || present < required) {
          await client.query("ROLLBACK");
          return response.status(409).json({error:"quorum_not_met",eligibleDelegateCount:eligible,presentDelegateCount:present,requiredCount:required});
        }
        if(motion.vote_opened_at&&!motion.vote_closed_at){await client.query("ROLLBACK");return response.status(409).json({error:"division_already_open"});}
        if(motion.vote_closed_at){await client.query("ROLLBACK");return response.status(409).json({error:"division_already_closed"});}
        const updated=await client.query("UPDATE motions SET vote_opened_at=now(),vote_opened_by=$1 WHERE id=$2 RETURNING id,vote_opened_at,vote_closed_at",[request.auth.user_id,motion.id]);
        await client.query("INSERT INTO assembly_proceedings (sitting_id,motion_id,actor_user_id,entry_type,content,status) VALUES ($1,$2,$3,'division_opened','The Speaker opened the House division on this motion.','recorded')",[motion.sitting_id,motion.id,request.auth.user_id]);
        await audit(client,request.auth.user_id,"assembly_motion_division_opened","motion",motion.id,{});
        await client.query("COMMIT");return response.json({division:updated.rows[0]});
      }
      if(!motion.vote_opened_at||motion.vote_closed_at){await client.query("ROLLBACK");return response.status(409).json({error:"division_not_open"});}
      const tally=await client.query("SELECT count(*) FILTER (WHERE choice='yes')::int AS yes_count,count(*) FILTER (WHERE choice='no')::int AS no_count,count(*) FILTER (WHERE choice='abstain')::int AS abstain_count,count(*)::int AS votes_cast FROM votes WHERE motion_id=$1",[motion.id]);
      const t=tally.rows[0]||{yes_count:0,no_count:0,abstain_count:0,votes_cast:0};
      const validVotes=Number(t.yes_count)+Number(t.no_count);
      const threshold=motion.decision_category==="important"?{numerator:2,denominator:3,label:"Two-thirds"}:motion.decision_category==="charter_amendment"?{numerator:3,denominator:4,label:"Three-quarters"}:{numerator:1,denominator:2,label:"Simple majority"};
      const requiredYes=validVotes>0?(motion.decision_category==="ordinary"?Math.floor(validVotes/2)+1:Math.ceil(validVotes*threshold.numerator/threshold.denominator)):0;
      const passed=validVotes>0&&Number(t.yes_count)>=requiredYes;
      const decision={category:motion.decision_category,threshold:threshold.label,validVotes,requiredYes,passed};
      const updated=await client.query("UPDATE motions SET vote_closed_at=now(),vote_closed_by=$1,decision_yes_required=$3,decision_valid_votes=$4,decision_passed=$5,decision_recorded_at=now() WHERE id=$2 RETURNING id,vote_opened_at,vote_closed_at,decision_category,decision_yes_required,decision_valid_votes,decision_passed,decision_recorded_at",[request.auth.user_id,motion.id,requiredYes,validVotes,passed]);
      const outcome=passed?"PASSED":"NOT PASSED";
      await client.query("INSERT INTO assembly_proceedings (sitting_id,motion_id,actor_user_id,entry_type,content,status) VALUES ($1,$2,$3,'vote_result',$4,'recorded')",[motion.sitting_id,motion.id,request.auth.user_id,"Official division result: "+t.yes_count+" in favour, "+t.no_count+" against, "+t.abstain_count+" abstentions. "+threshold.label+" requirement: "+requiredYes+" of "+validVotes+" votes in favour. Motion "+outcome+". Abstentions are excluded from the majority denominator."]);
      await audit(client,request.auth.user_id,"assembly_motion_division_closed","motion",motion.id,{...t,...decision});
      await client.query("COMMIT");return response.json({division:updated.rows[0],tally:t,decision});
    }catch(error){if(client){try{await client.query("ROLLBACK");}catch{}}return response.status(503).json({error:"motion_vote_action_unavailable"});}
    finally{client?.release();}
  });

  router.post("/motions/:motionId/votes", async (request, response) => {
    if (!allowed(request, response, "votes:cast")) return;
    const params = z.object({ motionId: uuid }).safeParse(request.params);
    const body = z.object({ choice: z.enum(["yes","no","abstain"]) }).strict().safeParse(request.body);
    if (!params.success || !body.success) return response.status(400).json({ error: "invalid_vote" });
    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const motion = await client.query(
        `SELECT m.id,m.status,m.vote_opened_at,m.vote_closed_at,s.status AS sitting_status
         FROM motions m JOIN sittings s ON s.id=m.sitting_id
         WHERE m.id=$1 FOR UPDATE OF m,s`, [params.data.motionId]
      );
      if (!motion.rowCount || motion.rows[0].status !== "under_debate" || motion.rows[0].sitting_status !== "in_progress" || !motion.rows[0].vote_opened_at || motion.rows[0].vote_closed_at) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "motion_not_open_for_voting" });
      }
      const attendance = await client.query(
        `SELECT 1 FROM sitting_attendance
         WHERE sitting_id=(SELECT sitting_id FROM motions WHERE id=$1)
           AND user_id=$2 AND left_at IS NULL`,
        [params.data.motionId, request.auth.user_id]
      );
      if (!attendance.rowCount) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "sitting_check_in_required" });
      }
      if (request.auth.role === "delegate") {
        const seated = await client.query("SELECT 1 FROM assembly_delegate_seats WHERE user_id=$1", [request.auth.user_id]);
        if (!seated.rowCount) {
          await client.query("ROLLBACK");
          return response.status(403).json({ error: "seated_delegate_required" });
        }
      }
      const quorum = await client.query(
        "SELECT (SELECT count(*)::int FROM assembly_delegate_seats ads JOIN users u ON u.id=ads.user_id WHERE u.role='delegate' AND u.status='active') AS eligible_count, (SELECT count(DISTINCT sa.user_id)::int FROM sitting_attendance sa JOIN users u ON u.id=sa.user_id JOIN assembly_delegate_seats ads ON ads.user_id=sa.user_id WHERE sa.sitting_id=(SELECT sitting_id FROM motions WHERE id=$1) AND sa.left_at IS NULL AND u.role='delegate' AND u.status='active') AS present_count",
        [params.data.motionId]
      );
      const eligible = Number(quorum.rows[0]?.eligible_count || 0);
      const present = Number(quorum.rows[0]?.present_count || 0);
      const required = Math.ceil(eligible / 3);
      if (!eligible || present < required) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "quorum_not_met", eligibleDelegateCount: eligible, presentDelegateCount: present, requiredCount: required });
      }
      const existing = await client.query("SELECT 1 FROM votes WHERE motion_id=$1 AND user_id=$2",
        [params.data.motionId, request.auth.user_id]);
      if (existing.rowCount) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "vote_already_cast" });
      }
      await client.query("INSERT INTO votes (motion_id,user_id,choice) VALUES ($1,$2,$3)",
        [params.data.motionId, request.auth.user_id, body.data.choice]);
      await audit(client, request.auth.user_id, "assembly_vote_cast", "motion", params.data.motionId,
        { choice: body.data.choice });
      await client.query("COMMIT");
      return response.status(201).json({ vote: { motionId: params.data.motionId, choice: body.data.choice } });
    } catch (error) {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      if (error?.code === "23505") return response.status(409).json({ error: "vote_already_cast" });
      return response.status(503).json({ error: "vote_submission_unavailable" });
    } finally { client?.release(); }
  });

  router.post("/motions/:motionId/resolution", async (request, response) => {
    if (!allowed(request, response, "resolutions:manage")) return;
    const params = z.object({ motionId: uuid }).safeParse(request.params);
    const body = z.object({
      resolutionNumber: z.string().trim().min(3).max(80),
      result: z.enum(["passed","not_passed"]),
      minutesSummary: z.string().trim().max(5000).optional().default("")
    }).strict().safeParse(request.body);
    if (!params.success || !body.success) return response.status(400).json({ error: "invalid_resolution" });
    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const motion = await client.query(
        `SELECT m.id,m.status,m.vote_opened_at,m.vote_closed_at,m.decision_category,m.decision_yes_required,m.decision_valid_votes,m.decision_passed,s.status AS sitting_status
         FROM motions m JOIN sittings s ON s.id=m.sitting_id
         WHERE m.id=$1 FOR UPDATE OF m,s`,
        [params.data.motionId]
      );
      if (!motion.rowCount) {
        await client.query("ROLLBACK");
        return response.status(404).json({ error: "motion_not_found" });
      }
      if (motion.rows[0].status !== "committee_review" || !["in_progress","concluded"].includes(motion.rows[0].sitting_status)) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "motion_not_ready_for_resolution" });
      }
      if (!motion.rows[0].vote_opened_at || !motion.rows[0].vote_closed_at) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "division_must_be_closed" });
      }
      const tally = await client.query(
        `SELECT count(*)::int AS votes_cast,
          count(*) FILTER (WHERE choice='yes')::int AS yes_count,
          count(*) FILTER (WHERE choice='no')::int AS no_count,
          count(*) FILTER (WHERE choice='abstain')::int AS abstain_count
         FROM votes WHERE motion_id=$1`,
        [params.data.motionId]
      );
      const counts = tally.rows[0];
      if (Number(counts.votes_cast) < 1) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "recorded_vote_required" });
      }
      const validVotes = Number(counts.yes_count) + Number(counts.no_count);
      if (!motion.rows[0].decision_category || motion.rows[0].decision_yes_required === null || motion.rows[0].decision_valid_votes === null || motion.rows[0].decision_passed === null) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "official_decision_threshold_not_recorded" });
      }
      if (validVotes !== Number(motion.rows[0].decision_valid_votes) || (Number(counts.yes_count) >= Number(motion.rows[0].decision_yes_required)) !== Boolean(motion.rows[0].decision_passed)) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "recorded_decision_tally_mismatch" });
      }
      const calculatedResult = motion.rows[0].decision_passed ? "passed" : "not_passed";
      if (body.data.result !== calculatedResult) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "resolution_result_must_match_vote_tally", calculatedResult, tally: counts });
      }
      const created = await client.query(
        `INSERT INTO resolutions (motion_id,resolution_number,result,status,minutes_summary,approved_by,approved_at)
         VALUES ($1,$2,$3,'approved',NULLIF($4,''),$5,now())
         RETURNING id,motion_id,resolution_number,result,status,created_at`,
        [params.data.motionId,body.data.resolutionNumber,calculatedResult,body.data.minutesSummary,request.auth.user_id]
      );
      await client.query("UPDATE motions SET status=$1,closed_at=now(),updated_at=now() WHERE id=$2",
        [calculatedResult === "passed" ? "adopted" : "rejected", params.data.motionId]);
      await client.query(
        "INSERT INTO assembly_proceedings (sitting_id,motion_id,actor_user_id,entry_type,content,status) VALUES ((SELECT sitting_id FROM motions WHERE id=$1),$1,$2,'resolution_approved',$3,'recorded')",
        [params.data.motionId,request.auth.user_id,"Resolution "+body.data.resolutionNumber+" recorded as "+calculatedResult.replaceAll("_"," ")+". House division: "+counts.yes_count+" in favour, "+counts.no_count+" against, "+counts.abstain_count+" abstentions."]
      );
      await audit(client,request.auth.user_id,"assembly_resolution_approved","resolution",created.rows[0].id,
        {motion_id:params.data.motionId,result:calculatedResult,votes_cast:counts.votes_cast,yes_count:counts.yes_count,no_count:counts.no_count,abstain_count:counts.abstain_count});
      await client.query("COMMIT");
      return response.status(201).json({ resolution: created.rows[0], tally: counts });
    } catch (error) {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      if (error?.code === "23505") return response.status(409).json({ error: "resolution_already_exists_or_number_used" });
      return response.status(503).json({ error: "resolution_creation_unavailable" });
    } finally { client?.release(); }
  });

  router.get("/resolutions", async (request, response) => {
    if (!allowed(request, response, "assignments:manage")) return;
    try {
      const result = await pool.query(
        `SELECT r.id,r.resolution_number,r.result,r.status,m.title AS motion_title
         FROM resolutions r JOIN motions m ON m.id=r.motion_id
         ORDER BY r.created_at DESC LIMIT 100`
      );
      return response.json({ resolutions: result.rows });
    } catch {
      return response.status(503).json({ error: "resolutions_unavailable" });
    }
  });

  router.get("/implementation/assignments", async (request, response) => {
    if (!allowed(request, response, "assignments:manage")) return;
    await issueStakeholderDeadlineReminders();
    try {
      const result = await pool.query(
        `SELECT sa.id AS assignment_id,sa.organisation,sa.granted_at,sa.due_at,
          r.id AS resolution_id,r.resolution_number,r.result AS resolution_result,r.status AS resolution_status,
          m.title AS motion_title,u.full_name AS stakeholder_name,
          latest.status AS latest_update_status,latest.comment AS latest_update_comment,
          latest.public_summary AS latest_public_summary,latest.publication_status AS latest_publication_status,
          latest.created_at AS latest_update_at,
          (sa.due_at IS NOT NULL AND sa.due_at < now() AND COALESCE(latest.status,'received') <> 'done') AS is_overdue
         FROM stakeholder_assignments sa
         JOIN resolutions r ON r.id=sa.resolution_id
         JOIN motions m ON m.id=r.motion_id
         JOIN users u ON u.id=sa.stakeholder_id
         LEFT JOIN LATERAL (
           SELECT status,comment,public_summary,publication_status,created_at
           FROM stakeholder_updates WHERE assignment_id=sa.id
           ORDER BY created_at DESC LIMIT 1
         ) latest ON true
         WHERE sa.revoked_at IS NULL
         ORDER BY is_overdue DESC,sa.due_at ASC NULLS LAST,sa.granted_at DESC
         LIMIT 200`
      );
      return response.json({ assignments: result.rows });
    } catch {
      return response.status(503).json({ error: "implementation_register_unavailable" });
    }
  });

  router.get("/stakeholders", async (request, response) => {
    if (!allowed(request, response, "assignments:manage")) return;
    try {
      const result = await pool.query(
        `SELECT id,full_name,organisation FROM users
         WHERE role='stakeholder' AND status='active'
         ORDER BY full_name LIMIT 100`
      );
      return response.json({ stakeholders: result.rows });
    } catch {
      return response.status(503).json({ error: "stakeholders_unavailable" });
    }
  });

  router.post("/resolutions/:resolutionId/assignments", async (request, response) => {
    if (!allowed(request, response, "assignments:manage")) return;
    const params = z.object({ resolutionId: uuid }).safeParse(request.params);
    const body = assignmentSchema.safeParse(request.body);
    if (!params.success || !body.success) return response.status(400).json({ error: "invalid_assignment" });
    try {
      const target = await pool.query("SELECT id,role,status,organisation FROM users WHERE id=$1",
        [body.data.stakeholderId]);
      if (!target.rowCount || target.rows[0].role !== "stakeholder" || target.rows[0].status !== "active") {
        return response.status(409).json({ error: "active_stakeholder_account_required" });
      }
      const result = await pool.query(
        `INSERT INTO stakeholder_assignments (resolution_id,stakeholder_id,organisation,granted_by,due_at)
         SELECT r.id,$2,$3,$4,$5 FROM resolutions r
         WHERE r.id=$1 AND r.status IN ('approved','sent')
         RETURNING id,resolution_id,stakeholder_id,organisation,granted_at,due_at`,
        [params.data.resolutionId,body.data.stakeholderId,body.data.organisation,request.auth.user_id,body.data.dueAt]
      );
      if(!result.rowCount)return response.status(409).json({error:"approved_resolution_required"});
      await pool.query(
        "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, metadata) VALUES ($1,'stakeholder_assignment_created','stakeholder_assignment',$2,$3::jsonb)",
        [request.auth.user_id,result.rows[0].id,JSON.stringify({ organisation:body.data.organisation, due_at:body.data.dueAt })]
      );
      await notifyUser(body.data.stakeholderId, "stakeholder", "New resolution assigned", "A resolution has been assigned to your organisation for follow-up.", "Stakeholder Response");
      return response.status(201).json({ assignment: result.rows[0] });
    } catch (error) {
      if (error?.code === "23505") return response.status(409).json({ error: "stakeholder_already_assigned" });
      return response.status(503).json({ error: "assignment_creation_unavailable" });
    }
  });

  router.get("/stakeholder-updates/review",async(request,response)=>{
    if(!allowed(request,response,"stakeholder:updates:review"))return;
    try{
      const result=await pool.query(
        `SELECT su.id,su.status,su.comment,su.public_summary,su.created_at,
                sa.organisation,r.resolution_number,m.title AS motion_title,u.full_name AS stakeholder_name
         FROM stakeholder_updates su
         JOIN stakeholder_assignments sa ON sa.id=su.assignment_id
         JOIN resolutions r ON r.id=sa.resolution_id
         JOIN motions m ON m.id=r.motion_id
         JOIN users u ON u.id=su.stakeholder_id
         WHERE su.publication_status='pending'
         ORDER BY su.created_at ASC LIMIT 100`
      );
      return response.json({updates:result.rows});
    }catch{return response.status(503).json({error:"stakeholder_update_review_unavailable"});}
  });

  router.patch("/stakeholder-updates/:updateId/publication",async(request,response)=>{
    if(!allowed(request,response,"stakeholder:updates:review"))return;
    const params=z.object({updateId:uuid}).safeParse(request.params);
    const body=z.object({decision:z.enum(["publish","reject"]),publicSummary:z.string().trim().min(10).max(1000).optional(),reason:z.string().trim().max(500).optional()}).strict().safeParse(request.body);
    if(!params.success||!body.success||(body.data.decision==="publish"&&!body.data.publicSummary))return response.status(400).json({error:"invalid_publication_decision"});
    try{
      const status=body.data.decision==="publish"?"published":"rejected";
      const result=await pool.query(
        `UPDATE stakeholder_updates SET publication_status=$1,
           public_summary=CASE WHEN $1='published' THEN $2 ELSE NULL END,
           publication_reason=$3,reviewed_by=$4,reviewed_at=now()
         WHERE id=$5 AND publication_status='pending'
         RETURNING id,stakeholder_id,publication_status,public_summary,reviewed_at`,
        [status,body.data.publicSummary??null,body.data.reason??null,request.auth.user_id,params.data.updateId]
      );
      if(!result.rowCount)return response.status(404).json({error:"pending_stakeholder_update_not_found"});
      await audit(pool,request.auth.user_id,"stakeholder_update_publication_reviewed","stakeholder_update",params.data.updateId,{decision:body.data.decision,reason:body.data.reason??null});
      return response.json({update:result.rows[0]});
    }catch{return response.status(503).json({error:"stakeholder_update_publication_unavailable"});}
  });

  router.get("/stakeholder/assignments", async (request, response) => {
    if (!allowed(request, response, "stakeholder:assignments:read")) return;
    await issueStakeholderDeadlineReminders();
    try {
      const result = await pool.query(
        `SELECT sa.id AS assignment_id,sa.organisation,sa.due_at,r.resolution_number,r.result,
          r.status AS resolution_status,m.title AS motion_title,
          latest.status AS latest_update_status,latest.comment AS latest_update_comment,
          latest.publication_status AS latest_publication_status,latest.public_summary AS latest_public_summary,
          latest.created_at AS latest_update_at,
          (sa.due_at IS NOT NULL AND sa.due_at < now() AND COALESCE(latest.status,'received') <> 'done') AS is_overdue
         FROM stakeholder_assignments sa
         JOIN resolutions r ON r.id=sa.resolution_id
         JOIN motions m ON m.id=r.motion_id
         LEFT JOIN LATERAL (
           SELECT status,comment,created_at,publication_status,public_summary FROM stakeholder_updates
           WHERE assignment_id=sa.id ORDER BY created_at DESC LIMIT 1
         ) latest ON true
         WHERE sa.stakeholder_id=$1 AND sa.revoked_at IS NULL
         ORDER BY sa.granted_at DESC LIMIT 100`, [request.auth.user_id]
      );
      return response.json({ assignments: result.rows });
    } catch {
      return response.status(503).json({ error: "stakeholder_assignments_unavailable" });
    }
  });

  router.post("/stakeholder/assignments/:assignmentId/updates", async (request, response) => {
    if (!allowed(request, response, "stakeholder:updates:create")) return;
    const params = z.object({ assignmentId: uuid }).safeParse(request.params);
    const body = updateSchema.safeParse(request.body);
    if (!params.success || !body.success) return response.status(400).json({ error: "invalid_stakeholder_update" });
    try {
      const assignment = await pool.query(
        "SELECT id FROM stakeholder_assignments WHERE id=$1 AND stakeholder_id=$2 AND revoked_at IS NULL",
        [params.data.assignmentId,request.auth.user_id]
      );
      if (!assignment.rowCount) return response.status(404).json({ error: "assignment_not_found" });
      const result = await pool.query(
        `INSERT INTO stakeholder_updates (assignment_id,stakeholder_id,status,comment,public_summary,publication_status)
         VALUES ($1,$2,$3,$4,$5,CASE WHEN $5::text IS NULL THEN 'private' ELSE 'pending' END)
         RETURNING id,status,comment,public_summary,publication_status,created_at`,
        [params.data.assignmentId,request.auth.user_id,body.data.status,body.data.comment,body.data.publicSummary??null]
      );
      await pool.query(
        "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, metadata) VALUES ($1,'stakeholder_action_updated','stakeholder_assignment',$2,$3::jsonb)",
        [request.auth.user_id,params.data.assignmentId,JSON.stringify({ status:body.data.status })]
      );
      return response.status(201).json({ update: result.rows[0] });
    } catch {
      return response.status(503).json({ error: "stakeholder_update_unavailable" });
    }
  });


  // Delegate attendance is self-service and is only available during an active sitting.
  router.get("/sittings/:sittingId/attendance", async (request, response) => {
    if (!allowed(request, response, "attendance:read_own")) return;
    const params = z.object({ sittingId: uuid }).safeParse(request.params);
    if (!params.success) return response.status(400).json({ error: "invalid_sitting_id" });
    try {
      await expireOverdueSpeakingTurns(pool, params.data.sittingId);
      const manager = hasPermission(request.auth.role, "attendance:manage") || request.auth.role === "speaker";
      const result = await pool.query(
        `SELECT
           CASE WHEN $2::boolean OR sa.user_id=$3 THEN sa.user_id ELSE NULL END AS user_id,
           (sa.user_id=$3) AS is_own,
           CASE WHEN $2::boolean THEN u.full_name ELSE NULL END AS full_name,
           CASE WHEN $2::boolean THEN u.county ELSE NULL END AS county,
           CASE WHEN $2::boolean THEN u.sub_county ELSE NULL END AS sub_county,
           CASE WHEN $2::boolean THEN u.ward ELSE NULL END AS ward,
           CASE WHEN $2::boolean THEN u.role ELSE NULL END AS role,
           sa.joined_at,sa.left_at,
           CASE WHEN u.role='delegate' THEN ads.seat_number ELSE NULL END AS seat_number,
           (active.id IS NOT NULL AND now() < active.speaking_started_at + (active.allocated_seconds * interval '1 second')) AS is_speaking,
           CASE WHEN active.id IS NOT NULL THEN GREATEST(0,CEIL(active.allocated_seconds-EXTRACT(EPOCH FROM (now()-active.speaking_started_at))))::int ELSE NULL END AS seconds_remaining,
           CASE WHEN active.id IS NOT NULL THEN 'active' WHEN floor_request.status='pending' THEN 'requested' WHEN floor_request.status='approved' THEN 'recognised' ELSE 'idle' END AS microphone_status
         FROM sitting_attendance sa
         JOIN users u ON u.id=sa.user_id
         LEFT JOIN assembly_delegate_seats ads ON ads.user_id=sa.user_id
         LEFT JOIN LATERAL (
           SELECT dr.id,dr.allocated_seconds,dr.speaking_started_at
           FROM debate_requests dr
           JOIN motions m ON m.id=dr.motion_id
           WHERE m.sitting_id=sa.sitting_id AND dr.speaker_id=sa.user_id
             AND dr.speaking_started_at IS NOT NULL AND dr.speaking_ended_at IS NULL
           ORDER BY dr.speaking_started_at DESC LIMIT 1
         ) active ON true
         LEFT JOIN LATERAL (
           SELECT dr.status
           FROM debate_requests dr JOIN motions fm ON fm.id=dr.motion_id
           WHERE fm.sitting_id=sa.sitting_id AND dr.speaker_id=sa.user_id
             AND (dr.status='pending' OR (dr.status='approved' AND dr.speaking_ended_at IS NULL))
           ORDER BY CASE WHEN dr.speaking_started_at IS NOT NULL AND dr.speaking_ended_at IS NULL THEN 0 WHEN dr.status='pending' THEN 1 ELSE 2 END,dr.requested_at DESC
           LIMIT 1
         ) floor_request ON true
         WHERE sa.sitting_id=$1
         ORDER BY ads.seat_number NULLS LAST,sa.joined_at ASC,sa.user_id ASC`,
        [params.data.sittingId, manager, request.auth.user_id]
      );
      if(manager && request.query.live!=="1") await audit(pool,request.auth.user_id,"assembly_attendance_register_accessed","sitting",params.data.sittingId,{returned_count:result.rows.length});
      return response.json({ attendance: result.rows });
    } catch {
      return response.status(503).json({ error: "attendance_unavailable" });
    }
  });

  router.get("/sittings/:sittingId/floor-status", async (request,response) => {
    if (!allowed(request,response,"attendance:read_own")) return;
    const params=z.object({sittingId:uuid}).safeParse(request.params);
    if(!params.success)return response.status(400).json({error:"invalid_sitting_id"});
    try{
      await expireOverdueSpeakingTurns(pool,params.data.sittingId);
      const manager=hasPermission(request.auth.role,"attendance:manage")||request.auth.role==="speaker";
      const active=await pool.query(
        `SELECT m.id,m.title,m.vote_opened_at,
          (SELECT count(*)::int FROM assembly_delegate_seats ads JOIN users u ON u.id=ads.user_id WHERE u.role='delegate' AND u.status='active') AS eligible_count,
          (SELECT count(*)::int FROM votes v WHERE v.motion_id=m.id) AS votes_cast,
          (SELECT count(*)::int FROM votes v WHERE v.motion_id=m.id AND v.choice='yes') AS yes_count,
          (SELECT count(*)::int FROM votes v WHERE v.motion_id=m.id AND v.choice='no') AS no_count,
          (SELECT count(*)::int FROM votes v WHERE v.motion_id=m.id AND v.choice='abstain') AS abstain_count
         FROM motions m
         WHERE m.sitting_id=$1 AND m.vote_opened_at IS NOT NULL AND m.vote_closed_at IS NULL
         ORDER BY m.vote_opened_at DESC LIMIT 1`,
        [params.data.sittingId]
      );
      const division=active.rows[0]||null;
      let seatStatuses=[];
      if(manager&&division){
        const seats=await pool.query(
          `SELECT ads.seat_number,
             EXISTS(SELECT 1 FROM votes v WHERE v.motion_id=$2 AND v.user_id=sa.user_id) AS has_voted
           FROM sitting_attendance sa
           JOIN users u ON u.id=sa.user_id AND u.role IN ('delegate','speaker')
           JOIN assembly_delegate_seats ads ON ads.user_id=sa.user_id
           WHERE sa.sitting_id=$1 AND sa.left_at IS NULL
           ORDER BY ads.seat_number`,
          [params.data.sittingId,division.id]
        );
        seatStatuses=seats.rows.map(row=>({seatNumber:Number(row.seat_number),hasVoted:row.has_voted}));
      }
      let ownHasVoted=false;
      if(division){
        const own=await pool.query("SELECT 1 FROM votes WHERE motion_id=$1 AND user_id=$2",[division.id,request.auth.user_id]);
        ownHasVoted=own.rowCount>0;
      }
      return response.json({
        division:division?{
          motionId:division.id,title:division.title,openedAt:division.vote_opened_at,
          eligibleCount:Number(division.eligible_count||0),votesCast:Number(division.votes_cast||0),
          yesCount:Number(division.yes_count||0),noCount:Number(division.no_count||0),
          abstainCount:Number(division.abstain_count||0),ownHasVoted
        }:null,
        seatStatuses
      });
    }catch{return response.status(503).json({error:"floor_status_unavailable"});}
  });

  // Clerk-verified attendance is restricted to seated delegates and active sittings.
  router.get("/sittings/:sittingId/attendance/eligible-delegates", async (request,response) => {
    if (!allowed(request,response,"attendance:manage")) return;
    const params=z.object({sittingId:uuid}).safeParse(request.params);
    if(!params.success)return response.status(400).json({error:"invalid_sitting_id"});
    try{
      const sitting=await pool.query("SELECT status FROM sittings WHERE id=$1",[params.data.sittingId]);
      if(!sitting.rowCount)return response.status(404).json({error:"sitting_not_found"});
      const result=await pool.query(
        `SELECT u.id,u.full_name,ads.seat_number
         FROM assembly_delegate_seats ads
         JOIN users u ON u.id=ads.user_id AND u.role='delegate'
         LEFT JOIN sitting_attendance sa ON sa.sitting_id=$1 AND sa.user_id=u.id AND sa.left_at IS NULL
         WHERE sa.user_id IS NULL
         ORDER BY ads.seat_number,u.full_name`,
        [params.data.sittingId]
      );
      return response.json({delegates:result.rows});
    }catch{return response.status(503).json({error:"eligible_delegate_roster_unavailable"});}
  });

  router.post("/sittings/:sittingId/attendance/:delegateId/verify", async (request,response) => {
    if (!allowed(request,response,"attendance:manage")) return;
    const params=z.object({sittingId:uuid,delegateId:uuid}).safeParse(request.params);
    const body=z.object({reason:z.string().trim().min(8).max(500)}).safeParse(request.body||{});
    if(!params.success)return response.status(400).json({error:"invalid_attendance_target"});
    if(!body.success)return response.status(400).json({error:"attendance_verification_reason_required"});
    let client;
    try{
      client=await pool.connect();
      await client.query("BEGIN");
      const sitting=await client.query("SELECT id,status FROM sittings WHERE id=$1 FOR SHARE",[params.data.sittingId]);
      if(!sitting.rowCount||sitting.rows[0].status!=="in_progress"){
        await client.query("ROLLBACK");
        return response.status(409).json({error:"sitting_not_open_for_attendance"});
      }
      const delegate=await client.query(
        `SELECT u.id,u.full_name,ads.seat_number
         FROM users u JOIN assembly_delegate_seats ads ON ads.user_id=u.id
         WHERE u.id=$1 AND u.role='delegate' FOR SHARE OF u`,
        [params.data.delegateId]
      );
      if(!delegate.rowCount){
        await client.query("ROLLBACK");
        return response.status(404).json({error:"registered_seated_delegate_required"});
      }
      const result=await client.query(
        `INSERT INTO sitting_attendance (sitting_id,user_id,attendance_source)
         VALUES ($1,$2,'clerk_verified')
         ON CONFLICT (sitting_id,user_id) DO UPDATE
         SET joined_at=now(),left_at=NULL,attendance_source='clerk_verified'
         WHERE sitting_attendance.left_at IS NOT NULL
         RETURNING sitting_id,user_id,joined_at,left_at`,
        [params.data.sittingId,params.data.delegateId]
      );
      if(!result.rowCount){
        await client.query("ROLLBACK");
        return response.status(409).json({error:"attendance_already_recorded"});
      }
      await audit(client,request.auth.user_id,"assembly_attendance_clerk_verified","sitting",params.data.sittingId,{
        delegate_name:delegate.rows[0].full_name,seat_number:delegate.rows[0].seat_number,reason:body.data.reason
      });
      await client.query("COMMIT");
      return response.status(201).json({attendance:result.rows[0]});
    }catch{
      if(client){try{await client.query("ROLLBACK");}catch{}}
      return response.status(503).json({error:"attendance_verification_unavailable"});
    }finally{client?.release();}
  });

  router.post("/sittings/:sittingId/attendance", async (request, response) => {
    if (!allowed(request, response, "attendance:read_own")) return;
    if (!["delegate", "speaker"].includes(request.auth.role)) return response.status(403).json({ error: "verified_delegate_required" });
    const params = z.object({ sittingId: uuid }).safeParse(request.params);
    if (!params.success) return response.status(400).json({ error: "invalid_sitting_id" });
    let client;
    try {
      client=await pool.connect();
      await client.query("BEGIN");
      const sitting = await client.query("SELECT id,status FROM sittings WHERE id=$1 FOR SHARE", [params.data.sittingId]);
      if (!sitting.rowCount || sitting.rows[0].status !== "in_progress") {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "sitting_not_open_for_attendance" });
      }
      if(request.auth.role==="delegate") {
        const assignedSeat=await client.query(
          "SELECT seat_number FROM assembly_delegate_seats WHERE user_id=$1",
          [request.auth.user_id]
        );
        if(!assignedSeat.rowCount) {
          await client.query("LOCK TABLE assembly_delegate_seats IN EXCLUSIVE MODE");
          const capacity=await client.query("SELECT count(*)::int AS assigned FROM assembly_delegate_seats");
          if(Number(capacity.rows[0]?.assigned||0)>=100) {
            await client.query("ROLLBACK");
            return response.status(409).json({error:"assembly_chamber_full"});
          }
          await client.query(
            "INSERT INTO assembly_delegate_seats (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING",
            [request.auth.user_id]
          );
        }
      }
      const result = await client.query(
        `INSERT INTO sitting_attendance (sitting_id,user_id,attendance_source)
         VALUES ($1,$2,'self_check_in')
         ON CONFLICT (sitting_id,user_id) DO UPDATE
         SET joined_at=now(),left_at=NULL,attendance_source='self_check_in'
         WHERE sitting_attendance.left_at IS NOT NULL
         RETURNING sitting_id,user_id,joined_at,left_at`,
        [params.data.sittingId, request.auth.user_id]
      );
      if (!result.rowCount) {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "attendance_already_recorded" });
      }
      await audit(client,request.auth.user_id,"assembly_attendance_recorded","sitting",params.data.sittingId,{});
      await client.query("COMMIT");
      return response.status(201).json({ attendance: result.rows[0] });
    } catch {
      if(client) { try { await client.query("ROLLBACK"); } catch {} }
      return response.status(503).json({ error: "attendance_recording_unavailable" });
    } finally {
      client?.release();
    }
  });

  router.get("/motions/:motionId/debate-requests", async (request, response) => {
    if (!allowed(request, response, "debates:request")) return;
    const params = z.object({ motionId: uuid }).safeParse(request.params);
    if (!params.success) return response.status(400).json({ error: "invalid_motion_id" });
    try {
      const sitting = await pool.query("SELECT sitting_id FROM motions WHERE id=$1", [params.data.motionId]);
      if (sitting.rowCount) await expireOverdueSpeakingTurns(pool, sitting.rows[0].sitting_id);
      const manager = hasPermission(request.auth.role, "debates:manage");
      const result = await pool.query(
        `SELECT dr.id,dr.motion_id,dr.status,dr.requested_at,dr.allocated_seconds,dr.queue_position,dr.speaking_started_at,dr.speaking_ended_at,
                CASE WHEN $2::boolean THEN u.full_name ELSE NULL END AS speaker_name,
                CASE WHEN $2::boolean THEN dr.speaker_id ELSE NULL END AS speaker_id
         FROM debate_requests dr JOIN users u ON u.id=dr.speaker_id
         WHERE dr.motion_id=$1 AND ($2::boolean OR dr.speaker_id=$3)
         ORDER BY dr.queue_position NULLS LAST,dr.requested_at`,
        [params.data.motionId, manager, request.auth.user_id]
      );
      return response.json({ requests: result.rows });
    } catch {
      return response.status(503).json({ error: "debate_requests_unavailable" });
    }
  });

  router.post("/motions/:motionId/debate-requests", async (request, response) => {
    if (!allowed(request, response, "debates:request")) return;
    const params = z.object({ motionId: uuid }).safeParse(request.params);
    if (!params.success) return response.status(400).json({ error: "invalid_motion_id" });
    try {
      const motion = await pool.query(
        `SELECT m.id,m.status,s.status AS sitting_status FROM motions m
         JOIN sittings s ON s.id=m.sitting_id WHERE m.id=$1`,
        [params.data.motionId]
      );
      if (!motion.rowCount || motion.rows[0].status !== "under_debate" || motion.rows[0].sitting_status !== "in_progress") {
        return response.status(409).json({ error: "motion_not_open_for_debate" });
      }
      const existing = await pool.query(
        "SELECT id FROM debate_requests WHERE motion_id=$1 AND speaker_id=$2 AND status IN ('pending','approved')",
        [params.data.motionId, request.auth.user_id]
      );
      if (existing.rowCount) return response.status(409).json({ error: "debate_request_already_active" });
      const result = await pool.query(
        "INSERT INTO debate_requests (motion_id,speaker_id) VALUES ($1,$2) RETURNING id,motion_id,status,requested_at",
        [params.data.motionId, request.auth.user_id]
      );
      await pool.query(
        "INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'assembly_debate_requested','motion',$2,'{}'::jsonb)",
        [request.auth.user_id, params.data.motionId]
      );
      return response.status(201).json({ request: result.rows[0] });
    } catch {
      return response.status(503).json({ error: "debate_request_creation_unavailable" });
    }
  });

  router.patch("/debate-requests/:requestId/decision", async (request, response) => {
    if (!allowed(request, response, "debates:manage")) return;
    const params = z.object({ requestId: uuid }).safeParse(request.params);
    const body = z.object({
      decision: z.enum(["approved","rejected"]),
      allocatedSeconds: z.coerce.number().int().min(30).max(600).optional().default(120)
    }).safeParse(request.body);
    if (!params.success || !body.success) return response.status(400).json({ error: "invalid_debate_decision" });
    try {
      const result = await pool.query(
        `UPDATE debate_requests SET status=$1,reviewed_by=$2,reviewed_at=now(),
           allocated_seconds=$3,
           queue_position=CASE WHEN $1='approved' THEN
             (SELECT COALESCE(MAX(queue_position),0)+1 FROM debate_requests WHERE motion_id=debate_requests.motion_id AND status='approved')
             ELSE NULL END
         WHERE id=$4 AND status='pending'
         RETURNING id,motion_id,speaker_id,status,allocated_seconds,queue_position`,
        [body.data.decision, request.auth.user_id, body.data.allocatedSeconds, params.data.requestId]
      );
      if (!result.rowCount) return response.status(404).json({ error: "pending_debate_request_not_found" });
      await pool.query(
        "INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'assembly_debate_request_decided','debate_request',$2,$3::jsonb)",
        [request.auth.user_id, params.data.requestId, JSON.stringify({ decision: body.data.decision, allocated_seconds: body.data.allocatedSeconds })]
      );
      return response.json({ request: result.rows[0] });
    } catch {
      return response.status(503).json({ error: "debate_decision_unavailable" });
    }
  });

  router.get("/motions/:motionId/amendments", async (request, response) => {
    if (!allowed(request, response, "motions:read")) return;
    const params = z.object({ motionId: uuid }).safeParse(request.params);
    if (!params.success) return response.status(400).json({ error: "invalid_motion_id" });
    try {
      const result = await pool.query(
        `SELECT ma.id,ma.motion_id,ma.body,ma.status,ma.created_at,ma.admissibility_status,ma.admissibility_reason,ma.ruled_at,ma.vote_opened_at,ma.vote_closed_at,ma.vote_result,
                CASE WHEN $2::boolean THEN u.full_name ELSE NULL END AS proposer_name,
                count(av.id)::int AS votes_cast,count(av.id) FILTER (WHERE av.choice='yes')::int AS yes_count,
                count(av.id) FILTER (WHERE av.choice='no')::int AS no_count,count(av.id) FILTER (WHERE av.choice='abstain')::int AS abstain_count
         FROM motion_amendments ma JOIN users u ON u.id=ma.proposed_by LEFT JOIN amendment_votes av ON av.amendment_id=ma.id
         WHERE ma.motion_id=$1 GROUP BY ma.id,u.full_name ORDER BY ma.created_at`,
        [params.data.motionId, hasPermission(request.auth.role, "motions:manage") || hasPermission(request.auth.role, "motions:preside")]
      );
      return response.json({ amendments: result.rows });
    } catch {
      return response.status(503).json({ error: "amendments_unavailable" });
    }
  });

  router.post("/motions/:motionId/amendments", async (request, response) => {
    if (!allowed(request, response, "motions:amend")) return;
    const params = z.object({ motionId: uuid }).safeParse(request.params);
    const body = z.object({ body: z.string().trim().min(5).max(6000) }).safeParse(request.body);
    if (!params.success || !body.success) return response.status(400).json({ error: "invalid_amendment" });
    try {
      const motion = await pool.query("SELECT id,status FROM motions WHERE id=$1", [params.data.motionId]);
      if (!motion.rowCount || !["submitted","under_debate","committee_review"].includes(motion.rows[0].status)) {
        return response.status(409).json({ error: "motion_not_open_for_amendments" });
      }
      const result = await pool.query(
        "INSERT INTO motion_amendments (motion_id,proposed_by,body) VALUES ($1,$2,$3) RETURNING id,motion_id,body,status,created_at",
        [params.data.motionId, request.auth.user_id, body.data.body]
      );
      await pool.query(
        "INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'assembly_amendment_proposed','motion',$2,'{}'::jsonb)",
        [request.auth.user_id, params.data.motionId]
      );
      return response.status(201).json({ amendment: result.rows[0] });
    } catch {
      return response.status(503).json({ error: "amendment_submission_unavailable" });
    }
  });

  // Speaker decides admissibility; the Assembly decides substance by recorded vote.
  router.patch("/amendments/:amendmentId/admissibility",async(request,response)=>{
    if(!allowed(request,response,"motions:preside"))return;
    const p=z.object({amendmentId:uuid}).safeParse(request.params);
    const b=z.object({decision:z.enum(["admit","out_of_order"]),reason:z.string().trim().min(10).max(1500)}).strict().safeParse(request.body);
    if(!p.success||!b.success)return response.status(400).json({error:"invalid_amendment_ruling"});
    let c;
    try{
      c=await pool.connect();await c.query("BEGIN");
      const q=await c.query("SELECT ma.id,ma.motion_id,ma.body,ma.status,ma.admissibility_status,m.sitting_id,m.status AS motion_status,s.status AS sitting_status FROM motion_amendments ma JOIN motions m ON m.id=ma.motion_id JOIN sittings s ON s.id=m.sitting_id WHERE ma.id=$1 FOR UPDATE OF ma,m,s",[p.data.amendmentId]);
      const a=q.rows[0];
      if(!a||a.status!=="proposed"||a.admissibility_status!=="pending"||a.motion_status!=="under_debate"||a.sitting_status!=="in_progress"){await c.query("ROLLBACK");return response.status(409).json({error:"amendment_not_open_for_speaker_ruling"});}
      const status=b.data.decision==="admit"?"admitted":"out_of_order";
      const u=await c.query("UPDATE motion_amendments SET admissibility_status=$1,admissibility_reason=$2,ruled_by=$3,ruled_at=now() WHERE id=$4 RETURNING id,motion_id,body,status,admissibility_status,admissibility_reason,ruled_at",[status,b.data.reason,request.auth.user_id,a.id]);
      await c.query("INSERT INTO assembly_proceedings (sitting_id,motion_id,actor_user_id,entry_type,content,status) VALUES ($1,$2,$3,'amendment_decision',$4,'recorded')",[a.sitting_id,a.motion_id,request.auth.user_id,"Speaker ruling: amendment "+status+". Reason: "+b.data.reason+" Amendment: "+a.body]);
      await audit(c,request.auth.user_id,"assembly_amendment_admissibility_ruled","motion",a.motion_id,{amendment_id:a.id,decision:b.data.decision,reason:b.data.reason});
      await c.query("COMMIT");return response.json({amendment:u.rows[0]});
    }catch{if(c){try{await c.query("ROLLBACK");}catch{}}return response.status(503).json({error:"amendment_ruling_unavailable"});}finally{c?.release();}
  });

  router.patch("/amendments/:amendmentId/vote",async(request,response)=>{
    if(!allowed(request,response,"motions:preside"))return;
    const p=z.object({amendmentId:uuid}).safeParse(request.params);
    const b=z.object({action:z.enum(["open","close"])}).strict().safeParse(request.body);
    if(!p.success||!b.success)return response.status(400).json({error:"invalid_amendment_vote_action"});
    let c;
    try{
      c=await pool.connect();await c.query("BEGIN");
      const q=await c.query("SELECT ma.id,ma.motion_id,ma.body,ma.status,ma.admissibility_status,ma.vote_opened_at,ma.vote_closed_at,m.sitting_id,m.status AS motion_status,s.status AS sitting_status FROM motion_amendments ma JOIN motions m ON m.id=ma.motion_id JOIN sittings s ON s.id=m.sitting_id WHERE ma.id=$1 FOR UPDATE OF ma,m,s",[p.data.amendmentId]);
      const a=q.rows[0];
      if(!a||a.admissibility_status!=="admitted"||a.status!=="proposed"||a.motion_status!=="under_debate"||a.sitting_status!=="in_progress"){await c.query("ROLLBACK");return response.status(409).json({error:"amendment_not_ready_for_house_vote"});}
      if(b.data.action==="open"){
        if(a.vote_opened_at||a.vote_closed_at){await c.query("ROLLBACK");return response.status(409).json({error:"amendment_vote_already_started"});}
        await c.query("UPDATE motion_amendments SET vote_opened_at=now() WHERE id=$1",[a.id]);
        await c.query("INSERT INTO assembly_proceedings (sitting_id,motion_id,actor_user_id,entry_type,content,status) VALUES ($1,$2,$3,'amendment_decision',$4,'recorded')",[a.sitting_id,a.motion_id,request.auth.user_id,"House vote opened on admitted amendment: "+a.body]);
        await audit(c,request.auth.user_id,"assembly_amendment_vote_opened","motion",a.motion_id,{amendment_id:a.id});
        await c.query("COMMIT");return response.json({amendment:{id:a.id,vote_opened:true}});
      }
      if(!a.vote_opened_at||a.vote_closed_at){await c.query("ROLLBACK");return response.status(409).json({error:"amendment_vote_not_open"});}
      const t=(await c.query("SELECT count(*)::int AS votes_cast,count(*) FILTER (WHERE choice='yes')::int AS yes_count,count(*) FILTER (WHERE choice='no')::int AS no_count,count(*) FILTER (WHERE choice='abstain')::int AS abstain_count FROM amendment_votes WHERE amendment_id=$1",[a.id])).rows[0];
      if(!t||!t.votes_cast){await c.query("ROLLBACK");return response.status(409).json({error:"amendment_house_vote_requires_votes"});}
      const outcome=Number(t.yes_count)>Number(t.no_count)?"accepted":"rejected";
      const u=await c.query("UPDATE motion_amendments SET status=$1,reviewed_by=$2,vote_closed_at=now(),vote_result=$3 WHERE id=$4 RETURNING id,motion_id,status,vote_result,vote_closed_at",[outcome,request.auth.user_id,outcome,a.id]);
      await c.query("INSERT INTO assembly_proceedings (sitting_id,motion_id,actor_user_id,entry_type,content,status) VALUES ($1,$2,$3,'amendment_decision',$4,'recorded')",[a.sitting_id,a.motion_id,request.auth.user_id,"House division: "+t.yes_count+" in favour, "+t.no_count+" against, "+t.abstain_count+" abstentions. Amendment "+outcome+"."]);
      await audit(c,request.auth.user_id,"assembly_amendment_vote_closed","motion",a.motion_id,{amendment_id:a.id,...t,outcome});
      await c.query("COMMIT");return response.json({amendment:u.rows[0],tally:t});
    }catch{if(c){try{await c.query("ROLLBACK");}catch{}}return response.status(503).json({error:"amendment_vote_unavailable"});}finally{c?.release();}
  });

  router.post("/amendments/:amendmentId/votes",async(request,response)=>{
    if(!allowed(request,response,"votes:cast"))return;
    const p=z.object({amendmentId:uuid}).safeParse(request.params);
    const b=z.object({choice:z.enum(["yes","no","abstain"])}).strict().safeParse(request.body);
    if(!p.success||!b.success)return response.status(400).json({error:"invalid_amendment_vote"});
    let c;
    try{
      c=await pool.connect();await c.query("BEGIN");
      const q=await c.query("SELECT ma.id,ma.motion_id,ma.status,ma.admissibility_status,ma.vote_opened_at,ma.vote_closed_at,m.sitting_id,m.status AS motion_status,s.status AS sitting_status FROM motion_amendments ma JOIN motions m ON m.id=ma.motion_id JOIN sittings s ON s.id=m.sitting_id WHERE ma.id=$1 FOR UPDATE OF ma,m,s",[p.data.amendmentId]);
      const a=q.rows[0];
      if(!a||a.admissibility_status!=="admitted"||!a.vote_opened_at||a.vote_closed_at||a.status!=="proposed"||a.motion_status!=="under_debate"||a.sitting_status!=="in_progress"){await c.query("ROLLBACK");return response.status(409).json({error:"amendment_vote_not_open"});}
      const attendance=await c.query("SELECT 1 FROM sitting_attendance WHERE sitting_id=$1 AND user_id=$2 AND left_at IS NULL",[a.sitting_id,request.auth.user_id]);
      if(!attendance.rowCount){await c.query("ROLLBACK");return response.status(409).json({error:"sitting_check_in_required"});}
      await c.query("INSERT INTO amendment_votes (amendment_id,user_id,choice) VALUES ($1,$2,$3)",[a.id,request.auth.user_id,b.data.choice]);
      await audit(c,request.auth.user_id,"assembly_amendment_vote_cast","motion",a.motion_id,{amendment_id:a.id,choice:b.data.choice});
      await c.query("COMMIT");return response.status(201).json({vote:{amendmentId:a.id,choice:b.data.choice}});
    }catch(e){if(c){try{await c.query("ROLLBACK");}catch{}}if(e?.code==="23505")return response.status(409).json({error:"amendment_vote_already_cast"});return response.status(503).json({error:"amendment_vote_unavailable"});}finally{c?.release();}
  });

  // Official parliamentary proceedings: points of order, rulings and Hansard-style event record.
  // Clerk-entered procedural notes supplement automatically generated proceedings events.
  router.post("/sittings/:sittingId/proceedings/notes", async (request,response) => {
    if (!allowed(request,response,"assembly:manage")) return;
    const params=z.object({sittingId:uuid}).safeParse(request.params);
    const body=z.object({content:z.string().trim().min(10).max(2000)}).strict().safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_proceedings_note"});
    let client;
    try{
      client=await pool.connect();await client.query("BEGIN");
      const sitting=await client.query("SELECT id,status FROM sittings WHERE id=$1 FOR UPDATE",[params.data.sittingId]);
      if(!sitting.rowCount){await client.query("ROLLBACK");return response.status(404).json({error:"sitting_not_found"});}
      if(sitting.rows[0].status==="draft"||sitting.rows[0].status==="cancelled"){await client.query("ROLLBACK");return response.status(409).json({error:"sitting_not_open_for_proceedings_note"});}
      const saved=await client.query("INSERT INTO assembly_proceedings (sitting_id,actor_user_id,entry_type,content,status) VALUES ($1,$2,'clerk_record',$3,'recorded') RETURNING id,sitting_id,entry_type,content,status,created_at",[params.data.sittingId,request.auth.user_id,body.data.content]);
      await audit(client,request.auth.user_id,"assembly_proceedings_note_recorded","sitting",params.data.sittingId,{proceeding_id:saved.rows[0].id});
      await client.query("COMMIT");return response.status(201).json({proceeding:saved.rows[0]});
    }catch{if(client){try{await client.query("ROLLBACK");}catch{}}return response.status(503).json({error:"proceedings_note_unavailable"});}
    finally{client?.release();}
  });

  router.get("/sittings/:sittingId/proceedings", async (request, response) => {
    if (!allowed(request,response,"motions:read")) return;
    const params=z.object({sittingId:uuid}).safeParse(request.params);
    if(!params.success)return response.status(400).json({error:"invalid_sitting_id"});
    try{
      const result=await pool.query(
        "SELECT p.id,p.sitting_id,p.motion_id,p.entry_type,p.content,p.status,p.response_to_id,p.created_at,u.full_name AS member_name,u.role AS member_role,m.title AS motion_title FROM assembly_proceedings p JOIN users u ON u.id=p.actor_user_id LEFT JOIN motions m ON m.id=p.motion_id WHERE p.sitting_id=$1 ORDER BY p.created_at,p.id",
        [params.data.sittingId]
      );
      return response.json({proceedings:result.rows});
    }catch{return response.status(503).json({error:"proceedings_unavailable"});}
  });

  // Minutes are prepared by the Clerk, reviewed and digitally signed by the Speaker, then published by the Clerk.
  router.get("/sittings/:sittingId/minutes", async (request,response) => {
    if(!allowed(request,response,"minutes:read"))return;
    const params=z.object({sittingId:uuid}).safeParse(request.params);
    if(!params.success)return response.status(400).json({error:"invalid_sitting_id"});
    try{
      const result=await pool.query(
        "SELECT sm.id,sm.sitting_id,sm.minutes_text,sm.revision,sm.status,sm.prepared_by,sm.submitted_at,sm.review_note,sm.reviewed_at,sm.signer_name,sm.signed_at,sm.published_at,sm.updated_at,prep.full_name AS prepared_by_name,signer.full_name AS signed_by_name FROM sitting_minutes sm JOIN users prep ON prep.id=sm.prepared_by LEFT JOIN users signer ON signer.id=sm.signed_by WHERE sm.sitting_id=$1",
        [params.data.sittingId]
      );
      return response.json({minutes:result.rows[0]||null});
    }catch{return response.status(503).json({error:"minutes_unavailable"});}
  });

  router.get("/sittings/:sittingId/minutes/revisions", async (request,response) => {
    if(!allowed(request,response,"minutes:read"))return;
    const params=z.object({sittingId:uuid}).safeParse(request.params);
    if(!params.success)return response.status(400).json({error:"invalid_sitting_id"});
    try{
      const result=await pool.query("SELECT r.id,r.revision,r.minutes_text,r.status,r.saved_at,u.full_name AS prepared_by_name FROM sitting_minutes_revisions r JOIN users u ON u.id=r.prepared_by WHERE r.sitting_id=$1 ORDER BY r.revision DESC",[params.data.sittingId]);
      return response.json({revisions:result.rows});
    }catch{return response.status(503).json({error:"minutes_revisions_unavailable"});}
  });
  router.put("/sittings/:sittingId/minutes", async (request,response) => {
    if(!allowed(request,response,"minutes:manage"))return;
    const params=z.object({sittingId:uuid}).safeParse(request.params);
    const body=z.object({minutesText:z.string().trim().min(100).max(40000)}).strict().safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_minutes_draft"});
    let client;
    try{
      client=await pool.connect();await client.query("BEGIN");
      const sitting=await client.query("SELECT id,status FROM sittings WHERE id=$1 FOR UPDATE",[params.data.sittingId]);
      if(!sitting.rowCount){await client.query("ROLLBACK");return response.status(404).json({error:"sitting_not_found"});}
      if(sitting.rows[0].status==="cancelled"){await client.query("ROLLBACK");return response.status(409).json({error:"sitting_cancelled"});}
      const saved=await client.query(
        "INSERT INTO sitting_minutes (sitting_id,minutes_text,prepared_by,status) VALUES ($1,$2,$3,'draft') ON CONFLICT (sitting_id) DO UPDATE SET minutes_text=EXCLUDED.minutes_text,revision=sitting_minutes.revision+1,status='draft',prepared_by=EXCLUDED.prepared_by,submitted_by=NULL,submitted_at=NULL,review_note=NULL,reviewed_by=NULL,reviewed_at=NULL,signed_by=NULL,signer_name=NULL,signed_at=NULL,published_by=NULL,published_at=NULL,updated_at=now() WHERE sitting_minutes.status IN ('draft','changes_requested') RETURNING id,sitting_id,minutes_text,revision,status,updated_at",
        [params.data.sittingId,body.data.minutesText,request.auth.user_id]
      );
      if(!saved.rowCount){await client.query("ROLLBACK");return response.status(409).json({error:"minutes_locked_for_review"});}
      await client.query("INSERT INTO sitting_minutes_revisions (sitting_id,minutes_id,revision,minutes_text,status,prepared_by) VALUES ($1,$2,$3,$4,$5,$6)",[saved.rows[0].sitting_id,saved.rows[0].id,saved.rows[0].revision,saved.rows[0].minutes_text,saved.rows[0].status,request.auth.user_id]);
      await audit(client,request.auth.user_id,"assembly_minutes_draft_saved","sitting_minutes",saved.rows[0].id,{sitting_id:params.data.sittingId,revision:saved.rows[0].revision});
      await client.query("COMMIT");return response.status(200).json({minutes:saved.rows[0]});
    }catch{if(client){try{await client.query("ROLLBACK");}catch{}}return response.status(503).json({error:"minutes_save_unavailable"});}
    finally{client?.release();}
  });

  router.post("/sittings/:sittingId/minutes/submit", async (request,response) => {
    if(!allowed(request,response,"minutes:manage"))return;
    const params=z.object({sittingId:uuid}).safeParse(request.params);
    if(!params.success)return response.status(400).json({error:"invalid_sitting_id"});
    try{
      const result=await pool.query("UPDATE sitting_minutes SET status='submitted',submitted_by=$2,submitted_at=now(),updated_at=now() WHERE sitting_id=$1 AND status IN ('draft','changes_requested') RETURNING id,revision,status,submitted_at",[params.data.sittingId,request.auth.user_id]);
      if(!result.rowCount)return response.status(409).json({error:"minutes_not_ready_for_submission"});
      await audit(pool,request.auth.user_id,"assembly_minutes_submitted","sitting_minutes",result.rows[0].id,{revision:result.rows[0].revision});
      return response.json({minutes:result.rows[0]});
    }catch{return response.status(503).json({error:"minutes_submission_unavailable"});}
  });

  router.post("/sittings/:sittingId/minutes/review", async (request,response) => {
    if(!allowed(request,response,"minutes:review"))return;
    const params=z.object({sittingId:uuid}).safeParse(request.params);
    const body=z.object({decision:z.enum(["approve","request_changes"]),note:z.string().trim().max(2000).optional().default("")}).strict().safeParse(request.body);
    if(!params.success||!body.success||(body.data.decision==="request_changes"&&body.data.note.length<10))return response.status(400).json({error:"invalid_minutes_review"});
    let client;
    try{
      client=await pool.connect();await client.query("BEGIN");
      const current=await client.query("SELECT id,revision,status FROM sitting_minutes WHERE sitting_id=$1 FOR UPDATE",[params.data.sittingId]);
      if(!current.rowCount||current.rows[0].status!=="submitted"){await client.query("ROLLBACK");return response.status(409).json({error:"minutes_not_submitted"});}
      let result;
      if(body.data.decision==="approve"){
        const signer=await client.query("SELECT full_name FROM users WHERE id=$1",[request.auth.user_id]);
        result=await client.query("UPDATE sitting_minutes SET status='approved',review_note=NULLIF($2,''),reviewed_by=$3,reviewed_at=now(),signed_by=$3,signer_name=$4,signed_at=now(),updated_at=now() WHERE id=$1 RETURNING id,revision,status,reviewed_at,signer_name,signed_at",[current.rows[0].id,body.data.note,request.auth.user_id,signer.rows[0]?.full_name||"Assembly Speaker"]);
      }else{
        result=await client.query("UPDATE sitting_minutes SET status='changes_requested',review_note=$2,reviewed_by=$3,reviewed_at=now(),updated_at=now() WHERE id=$1 RETURNING id,revision,status,review_note,reviewed_at",[current.rows[0].id,body.data.note,request.auth.user_id]);
      }
      await audit(client,request.auth.user_id,body.data.decision==="approve"?"assembly_minutes_approved_and_signed":"assembly_minutes_changes_requested","sitting_minutes",current.rows[0].id,{revision:current.rows[0].revision,decision:body.data.decision});
      await client.query("COMMIT");return response.json({minutes:result.rows[0]});
    }catch{if(client){try{await client.query("ROLLBACK");}catch{}}return response.status(503).json({error:"minutes_review_unavailable"});}
    finally{client?.release();}
  });

  router.post("/sittings/:sittingId/minutes/publish", async (request,response) => {
    if(!allowed(request,response,"minutes:manage"))return;
    const params=z.object({sittingId:uuid}).safeParse(request.params);
    if(!params.success)return response.status(400).json({error:"invalid_sitting_id"});
    let client;
    try{
      client=await pool.connect();await client.query("BEGIN");
      const result=await client.query("UPDATE sitting_minutes SET status='published',published_by=$2,published_at=now(),updated_at=now() WHERE sitting_id=$1 AND status='approved' AND signed_by IS NOT NULL RETURNING id,revision,status,published_at,signer_name,signed_at",[params.data.sittingId,request.auth.user_id]);
      if(!result.rowCount){await client.query("ROLLBACK");return response.status(409).json({error:"minutes_not_approved"});}
      await audit(client,request.auth.user_id,"assembly_minutes_published","sitting_minutes",result.rows[0].id,{revision:result.rows[0].revision});
      await client.query("COMMIT");return response.json({minutes:result.rows[0]});
    }catch{if(client){try{await client.query("ROLLBACK");}catch{}}return response.status(503).json({error:"minutes_publish_unavailable"});}
    finally{client?.release();}
  });

  router.post("/motions/:motionId/points-of-order", async (request,response) => {
    if(!allowed(request,response,"debates:request"))return;
    const params=z.object({motionId:uuid}).safeParse(request.params);
    const body=z.object({content:z.string().trim().min(10).max(1500)}).strict().safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_point_of_order"});
    try{
      const motion=await pool.query("SELECT m.id,m.sitting_id,m.status,s.status AS sitting_status FROM motions m JOIN sittings s ON s.id=m.sitting_id WHERE m.id=$1",[params.data.motionId]);
      if(!motion.rowCount||motion.rows[0].status!=="under_debate"||motion.rows[0].sitting_status!=="in_progress")return response.status(409).json({error:"motion_not_open_for_points_of_order"});
      const attendance=await pool.query("SELECT 1 FROM sitting_attendance WHERE sitting_id=$1 AND user_id=$2 AND left_at IS NULL",[motion.rows[0].sitting_id,request.auth.user_id]);
      if(!attendance.rowCount)return response.status(409).json({error:"sitting_check_in_required"});
      const result=await pool.query("INSERT INTO assembly_proceedings (sitting_id,motion_id,actor_user_id,entry_type,content,status) VALUES ($1,$2,$3,'point_of_order',$4,'pending') RETURNING id,entry_type,content,status,created_at",[motion.rows[0].sitting_id,params.data.motionId,request.auth.user_id,body.data.content]);
      await audit(pool,request.auth.user_id,"assembly_point_of_order_raised","motion",params.data.motionId,{proceeding_id:result.rows[0].id});
      return response.status(201).json({pointOfOrder:result.rows[0]});
    }catch{return response.status(503).json({error:"point_of_order_unavailable"});}
  });

  router.post("/proceedings/:proceedingId/ruling", async (request,response) => {
    if(!allowed(request,response,"motions:preside"))return;
    const params=z.object({proceedingId:uuid}).safeParse(request.params);
    const body=z.object({decision:z.enum(["upheld","overruled","noted"]),content:z.string().trim().min(10).max(1500)}).strict().safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_speaker_ruling"});
    let client;
    try{
      client=await pool.connect();await client.query("BEGIN");
      const point=await client.query("SELECT id,sitting_id,motion_id,status FROM assembly_proceedings WHERE id=$1 AND entry_type='point_of_order' FOR UPDATE",[params.data.proceedingId]);
      if(!point.rowCount||point.rows[0].status!=="pending"){await client.query("ROLLBACK");return response.status(404).json({error:"pending_point_of_order_not_found"});}
      const sitting=await client.query("SELECT status FROM sittings WHERE id=$1 FOR UPDATE",[point.rows[0].sitting_id]);
      if(!sitting.rowCount||sitting.rows[0].status!=="in_progress"){await client.query("ROLLBACK");return response.status(409).json({error:"sitting_not_active"});}
      await client.query("UPDATE assembly_proceedings SET status=$1 WHERE id=$2",[body.data.decision,params.data.proceedingId]);
      const ruling=await client.query("INSERT INTO assembly_proceedings (sitting_id,motion_id,actor_user_id,entry_type,content,status,response_to_id) VALUES ($1,$2,$3,'speaker_ruling',$4,'recorded',$5) RETURNING id,entry_type,content,status,created_at,response_to_id",[point.rows[0].sitting_id,point.rows[0].motion_id,request.auth.user_id,body.data.content,params.data.proceedingId]);
      await audit(client,request.auth.user_id,"assembly_speaker_ruling_recorded","motion",point.rows[0].motion_id,{point_of_order_id:params.data.proceedingId,decision:body.data.decision});
      await client.query("COMMIT");return response.status(201).json({ruling:ruling.rows[0]});
    }catch{if(client){try{await client.query("ROLLBACK");}catch{}}return response.status(503).json({error:"speaker_ruling_unavailable"});}
    finally{client?.release();}
  });

  router.post("/debate-requests/:requestId/start", async (request,response) => {
    if(!allowed(request,response,"motions:preside"))return;
    const params=z.object({requestId:uuid}).safeParse(request.params);
    if(!params.success)return response.status(400).json({error:"invalid_debate_request_id"});
    let client;
    try{
      client=await pool.connect();await client.query("BEGIN");
      const turn=await client.query("SELECT dr.id,dr.motion_id,dr.status,dr.speaking_started_at,dr.speaking_ended_at,m.sitting_id,s.status AS sitting_status,u.full_name FROM debate_requests dr JOIN motions m ON m.id=dr.motion_id JOIN sittings s ON s.id=m.sitting_id JOIN users u ON u.id=dr.speaker_id WHERE dr.id=$1 FOR UPDATE OF dr,m,s",[params.data.requestId]);
      if(!turn.rowCount||turn.rows[0].status!=="approved"||turn.rows[0].speaking_started_at||turn.rows[0].speaking_ended_at||turn.rows[0].sitting_status!=="in_progress"){await client.query("ROLLBACK");return response.status(409).json({error:"debate_turn_not_ready"});}
      await expireOverdueSpeakingTurns(client, turn.rows[0].sitting_id);
      const active=await client.query("SELECT 1 FROM debate_requests active_request JOIN motions active_motion ON active_motion.id=active_request.motion_id WHERE active_motion.sitting_id=$1 AND active_request.speaking_started_at IS NOT NULL AND active_request.speaking_ended_at IS NULL",[turn.rows[0].sitting_id]);
      if(active.rowCount){await client.query("ROLLBACK");return response.status(409).json({error:"another_member_is_speaking"});}
      const updated=await client.query("UPDATE debate_requests SET speaking_started_at=now() WHERE id=$1 RETURNING id,speaking_started_at,speaking_ended_at,allocated_seconds,queue_position",[params.data.requestId]);
      await client.query("INSERT INTO assembly_proceedings (sitting_id,motion_id,actor_user_id,entry_type,content,status) VALUES ($1,$2,$3,'debate_turn_started',$4,'recorded')",[turn.rows[0].sitting_id,turn.rows[0].motion_id,request.auth.user_id,"The Speaker granted the floor to "+turn.rows[0].full_name+" for "+updated.rows[0].allocated_seconds+" seconds."]);
      await client.query("COMMIT");return response.json({turn:updated.rows[0]});
    }catch{if(client){try{await client.query("ROLLBACK");}catch{}}return response.status(503).json({error:"debate_turn_start_unavailable"});}
    finally{client?.release();}
  });

  router.post("/debate-requests/:requestId/end", async (request,response) => {
    if(!allowed(request,response,"motions:preside"))return;
    const params=z.object({requestId:uuid}).safeParse(request.params);
    if(!params.success)return response.status(400).json({error:"invalid_debate_request_id"});
    let client;
    try{
      client=await pool.connect();await client.query("BEGIN");
      const turn=await client.query("SELECT dr.id,dr.motion_id,dr.speaking_started_at,dr.speaking_ended_at,m.sitting_id,s.status AS sitting_status,u.full_name FROM debate_requests dr JOIN motions m ON m.id=dr.motion_id JOIN sittings s ON s.id=m.sitting_id JOIN users u ON u.id=dr.speaker_id WHERE dr.id=$1 FOR UPDATE OF dr,m,s",[params.data.requestId]);
      if(!turn.rowCount||!turn.rows[0].speaking_started_at||turn.rows[0].speaking_ended_at){await client.query("ROLLBACK");return response.status(409).json({error:"debate_turn_not_active"});}
      const updated=await client.query("UPDATE debate_requests SET speaking_ended_at=now() WHERE id=$1 RETURNING id,speaking_started_at,speaking_ended_at,allocated_seconds",[params.data.requestId]);
      await client.query("INSERT INTO assembly_proceedings (sitting_id,motion_id,actor_user_id,entry_type,content,status) VALUES ($1,$2,$3,'debate_turn_ended',$4,'recorded')",[turn.rows[0].sitting_id,turn.rows[0].motion_id,request.auth.user_id,"The Speaker concluded "+turn.rows[0].full_name+"'s speaking turn."]);
      await client.query("COMMIT");return response.json({turn:updated.rows[0]});
    }catch{if(client){try{await client.query("ROLLBACK");}catch{}}return response.status(503).json({error:"debate_turn_end_unavailable"});}
    finally{client?.release();}
  });

  const documentIntentSchema = z.object({
    title: z.string().trim().min(3).max(240),
    documentType: z.enum(["agenda","minutes","resolution","petition","committee_report","official_notice","supporting_paper","other"]),
    fileName: z.string().trim().min(1).max(240),
    contentType: z.literal("application/pdf"),
    byteSize: z.coerce.number().int().min(1).max(15728640),
    sittingId: uuid.optional(),
    resolutionId: uuid.optional(),
    petitionId: uuid.optional()
  }).strict().refine(value => Boolean(value.sittingId || value.resolutionId || value.petitionId)).refine(value => !value.petitionId || value.documentType === "petition");

  router.get("/documents", async (request, response) => {
    if (!allowed(request,response,"documents:read")) return;
    try {
      const canManage=hasPermission(request.auth.role,"documents:manage");
      const result=await pool.query(
        `SELECT d.id,d.sitting_id,d.resolution_id,d.title,d.document_type,d.original_filename,
                d.content_type,d.byte_size,d.status,d.visibility,d.created_at,d.uploaded_at,d.published_at,
                s.title AS sitting_title,r.resolution_number
         FROM official_documents d
         LEFT JOIN sittings s ON s.id=d.sitting_id
         LEFT JOIN resolutions r ON r.id=d.resolution_id
         WHERE d.status='available' AND ($1::boolean OR d.visibility='published')
         ORDER BY d.created_at DESC LIMIT 100`,
        [canManage]
      );
      return response.json({ documents:result.rows });
    } catch {
      return response.status(503).json({ error:"documents_unavailable" });
    }
  });

  router.post("/documents/upload-intent", async (request,response) => {
    const body=documentIntentSchema.safeParse(request.body);
    if (!body.success) return response.status(400).json({ error:"invalid_document_upload" });
    const input=body.data;
    const petitionUpload=Boolean(input.petitionId);
    if (!petitionUpload && !allowed(request,response,"documents:manage")) return;
    let client;
    try {
      if (petitionUpload) {
        if (!hasPermission(request.auth.role,"petitions:create") && !hasPermission(request.auth.role,"petitions:manage")) return response.status(403).json({error:"permission_denied"});
        const petition=await pool.query("SELECT id,petitioner_id FROM petitions WHERE id=$1",[input.petitionId]);
        if (!petition.rowCount) return response.status(404).json({error:"petition_not_found"});
        if (!hasPermission(request.auth.role,"petitions:manage") && petition.rows[0].petitioner_id!==request.auth.user_id) return response.status(403).json({error:"petition_attachment_forbidden"});
      } else if (input.sittingId && input.resolutionId) {
        const linked=await pool.query(
          "SELECT r.id FROM resolutions r JOIN motions m ON m.id=r.motion_id WHERE r.id=$1 AND m.sitting_id=$2",
          [input.resolutionId,input.sittingId]
        );
        if (!linked.rowCount) return response.status(400).json({ error:"document_resolution_sitting_mismatch" });
      } else if (input.sittingId) {
        const sitting=await pool.query("SELECT id FROM sittings WHERE id=$1",[input.sittingId]);
        if (!sitting.rowCount) return response.status(404).json({ error:"sitting_not_found" });
      } else {
        const resolution=await pool.query("SELECT id FROM resolutions WHERE id=$1",[input.resolutionId]);
        if (!resolution.rowCount) return response.status(404).json({ error:"resolution_not_found" });
      }
      const safeName=input.fileName.replace(/[\\/\\\\\\x00-\\x1f]/g,"_").slice(0,240);
      const objectKey="official/"+request.auth.user_id+"/"+randomUUID()+".pdf";
      const signed=presignObject({method:"PUT",objectKey,contentType:"application/pdf",expiresIn:600});
      client=await pool.connect();
      await client.query("BEGIN");
      const created=await client.query(
        `INSERT INTO official_documents
          (sitting_id,resolution_id,uploaded_by,title,document_type,original_filename,object_key,content_type,byte_size,petition_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'application/pdf',$8,$9)
         RETURNING id,title,document_type,original_filename,byte_size,status,created_at`,
        [input.sittingId??null,input.resolutionId??null,request.auth.user_id,input.title,input.documentType,safeName,objectKey,input.byteSize,input.petitionId??null]
      );
      await audit(client,request.auth.user_id,"official_document_upload_started","official_document",created.rows[0].id,{document_type:input.documentType,byte_size:input.byteSize});
      await client.query("COMMIT");
      return response.status(201).json({document:created.rows[0],upload:{url:signed.url,method:signed.method,headers:signed.headers,expiresAt:signed.expiresAt}});
    } catch(error) {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      if (error?.message==="storage_not_configured") return response.status(503).json({error:"document_storage_not_configured"});
      return response.status(503).json({error:"document_upload_intent_unavailable"});
    } finally { client?.release(); }
  });

  router.post("/documents/:documentId/confirm", async (request,response) => {
    const params=z.object({documentId:uuid}).safeParse(request.params);
    if (!params.success) return response.status(400).json({error:"invalid_document_id"});
    let client;
    try {
      const found=await pool.query(
        "SELECT id,object_key,content_type,byte_size,status,petition_id FROM official_documents WHERE id=$1",
        [params.data.documentId]
      );
      const document=found.rows[0];
      if (!document) return response.status(404).json({error:"document_not_found"});
      if (document.petition_id) {
        const owner=await pool.query("SELECT petitioner_id FROM petitions WHERE id=$1",[document.petition_id]);
        if (!hasPermission(request.auth.role,"petitions:manage") && owner.rows[0]?.petitioner_id!==request.auth.user_id) return response.status(403).json({error:"petition_attachment_forbidden"});
      } else if (!hasPermission(request.auth.role,"documents:manage")) return response.status(403).json({error:"permission_denied"});
      if (document.status!=="pending_upload") return response.status(409).json({error:"document_not_pending_upload"});
      const signed=presignObject({method:"HEAD",objectKey:document.object_key,expiresIn:120});
      const head=await fetch(signed.url,{method:"HEAD"});
      if (!head.ok) return response.status(409).json({error:"document_upload_not_verified"});
      const actualType=(head.headers.get("content-type")||"").split(";")[0].trim().toLowerCase();
      const actualSize=Number(head.headers.get("content-length")||0);
      if (actualType!=="application/pdf"||!Number.isSafeInteger(actualSize)||actualSize<1||actualSize>15728640||actualSize!==Number(document.byte_size)) {
        return response.status(400).json({error:"uploaded_document_validation_failed"});
      }
      const probeUrl=presignObject({method:"GET",objectKey:document.object_key,expiresIn:120});
      const probe=await fetch(probeUrl.url,{headers:{range:"bytes=0-4"}});
      if (!probe.ok) return response.status(409).json({error:"document_content_verification_failed"});
      const signature=String.fromCharCode(...new Uint8Array(await probe.arrayBuffer()).slice(0,5));
      if (signature!=="%PDF-") return response.status(400).json({error:"uploaded_file_is_not_a_valid_pdf"});

      // Storage I/O stays outside the database transaction. Re-lock and recheck
      // the row before making it visible; status change and audit must commit together.
      client=await pool.connect();
      await client.query("BEGIN");
      const locked=await client.query(
        "SELECT id,status FROM official_documents WHERE id=$1 FOR UPDATE",
        [params.data.documentId]
      );
      if (!locked.rowCount || locked.rows[0].status!=="pending_upload") {
        await client.query("ROLLBACK");
        return response.status(409).json({error:"document_already_confirmed"});
      }
      const updated=await client.query(
        "UPDATE official_documents SET status='available',byte_size=$1,uploaded_at=now() WHERE id=$2 AND status='pending_upload' RETURNING id,status,byte_size,uploaded_at",
        [actualSize,params.data.documentId]
      );
      if (!updated.rowCount) {
        await client.query("ROLLBACK");
        return response.status(409).json({error:"document_already_confirmed"});
      }
      await audit(client,request.auth.user_id,"official_document_uploaded","official_document",params.data.documentId,{byte_size:actualSize});
      await client.query("COMMIT");
      return response.json({document:updated.rows[0]});
    } catch(error) {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      if (error?.message==="storage_not_configured") return response.status(503).json({error:"document_storage_not_configured"});
      return response.status(503).json({error:"document_upload_confirmation_unavailable"});
    } finally {
      client?.release();
    }
  });

  router.get("/documents/:documentId/download", async (request,response) => {
    if (!hasPermission(request.auth.role,"documents:read") && !hasPermission(request.auth.role,"petitions:create") && !hasPermission(request.auth.role,"petitions:manage")) return response.status(403).json({error:"permission_denied"});
    const params=z.object({documentId:uuid}).safeParse(request.params);
    if (!params.success) return response.status(400).json({error:"invalid_document_id"});
    try {
      const canManage=hasPermission(request.auth.role,"documents:manage");
      const found=await pool.query(
        "SELECT d.id,d.object_key,d.title,d.original_filename,d.petition_id,p.petitioner_id,d.visibility FROM official_documents d LEFT JOIN petitions p ON p.id=d.petition_id WHERE d.id=$1 AND d.status='available'",
        [params.data.documentId]
      );
      if (!found.rowCount) return response.status(404).json({error:"document_not_found"});
      const doc=found.rows[0];
      if (doc.petition_id) {
        if (!hasPermission(request.auth.role,"petitions:manage") && doc.petitioner_id!==request.auth.user_id) return response.status(404).json({error:"document_not_found"});
      } else if (!canManage && doc.visibility!=="published") return response.status(404).json({error:"document_not_found"});
      const signed=presignObject({method:"GET",objectKey:doc.object_key,expiresIn:300});
      await audit(pool,request.auth.user_id,"official_document_download_link_issued","official_document",found.rows[0].id,{});
      return response.json({download:{url:signed.url,expiresAt:signed.expiresAt},document:{id:found.rows[0].id,title:found.rows[0].title,fileName:found.rows[0].original_filename}});
    } catch(error) {
      if (error?.message==="storage_not_configured") return response.status(503).json({error:"document_storage_not_configured"});
      return response.status(503).json({error:"document_download_unavailable"});
    }
  });

  router.patch("/documents/:documentId/publish", async (request,response) => {
    if (!allowed(request,response,"documents:manage")) return;
    const params=z.object({documentId:uuid}).safeParse(request.params);
    if (!params.success) return response.status(400).json({error:"invalid_document_id"});
    let client;
    try {
      client=await pool.connect();
      await client.query("BEGIN");
      const locked=await client.query(
        "SELECT id,status,visibility,petition_id FROM official_documents WHERE id=$1 FOR UPDATE",
        [params.data.documentId]
      );
      if (!locked.rowCount || locked.rows[0].status!=="available") {
        await client.query("ROLLBACK");
        return response.status(404).json({error:"available_document_not_found"});
      }
      if (locked.rows[0].petition_id) {
        await client.query("ROLLBACK");
        return response.status(403).json({error:"petition_attachments_cannot_be_published"});
      }
      const updated=await client.query(
        "UPDATE official_documents SET visibility='published',published_at=now() WHERE id=$1 AND status='available' RETURNING id,visibility,published_at",
        [params.data.documentId]
      );
      if (!updated.rowCount) {
        await client.query("ROLLBACK");
        return response.status(404).json({error:"available_document_not_found"});
      }
      await audit(client,request.auth.user_id,"official_document_published","official_document",params.data.documentId,{});
      await client.query("COMMIT");
      return response.json({document:updated.rows[0]});
    } catch {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
      return response.status(503).json({error:"document_publication_unavailable"});
    } finally {
      client?.release();
    }
  });


  router.get("/committee-candidates",async(request,response)=>{
    if(!allowed(request,response,"committees:manage"))return;
    try{
      const result=await pool.query("SELECT id,full_name,role,school,county,sub_county,ward FROM users WHERE role IN ('delegate','speaker') AND status='active' ORDER BY full_name LIMIT 100");
      await audit(pool,request.auth.user_id,"committee_candidate_directory_accessed","committee_candidates",null,{returned_count:result.rows.length});
      return response.json({candidates:result.rows});
    }catch{return response.status(503).json({error:"committee_candidates_unavailable"});}
  });

  const committeeSchema=z.object({name:z.string().trim().min(3).max(160),mandate:z.string().trim().min(10).max(4000)});
  const committeeMemberSchema=z.object({userId:uuid,membershipRole:z.enum(["member","chair"]).default("member"),appointmentReference:z.string().trim().min(3).max(200)});
  const committeeMeetingSchema=z.object({title:z.string().trim().min(3).max(240),scheduledAt:z.string().datetime(),venue:z.string().trim().max(240).optional().default("")});
  const committeeReportSchema=z.object({title:z.string().trim().min(5).max(240),summary:z.string().trim().min(10).max(8000),meetingId:uuid.optional()});

  async function committeeMember(client,userId,committeeId){
    const result=await client.query("SELECT id FROM committee_memberships WHERE user_id=$1 AND committee_id=$2 AND status='active'",[userId,committeeId]);
    return result.rowCount>0;
  }

  router.get("/committees",async(request,response)=>{
    const manager=hasPermission(request.auth.role,"committees:manage")||hasPermission(request.auth.role,"petitions:manage");
    if(!manager&&!hasPermission(request.auth.role,"committees:read_own"))return response.status(403).json({error:"permission_denied"});
    try{
      const result=await pool.query(
        `SELECT c.id,c.name,c.mandate,c.status,c.created_at,
                count(DISTINCT cm.user_id)::int AS member_count
         FROM assembly_committees c
         LEFT JOIN committee_memberships cm ON cm.committee_id=c.id AND cm.status='active'
         WHERE ($1::boolean OR EXISTS(SELECT 1 FROM committee_memberships own WHERE own.committee_id=c.id AND own.user_id=$2 AND own.status='active'))
         GROUP BY c.id ORDER BY c.name`,
        [manager,request.auth.user_id]
      );
      return response.json({committees:result.rows});
    }catch{return response.status(503).json({error:"committees_unavailable"});}
  });

  router.post("/committees",async(request,response)=>{
    if(!allowed(request,response,"committees:manage"))return;
    const body=committeeSchema.safeParse(request.body);
    if(!body.success)return response.status(400).json({error:"invalid_committee"});
    try{
      const result=await pool.query(
        "INSERT INTO assembly_committees (name,mandate,created_by) VALUES ($1,$2,$3) RETURNING id,name,mandate,status,created_at",
        [body.data.name,body.data.mandate,request.auth.user_id]
      );
      await pool.query("INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'assembly_committee_created','assembly_committee',$2,'{}'::jsonb)",[request.auth.user_id,result.rows[0].id]);
      return response.status(201).json({committee:result.rows[0]});
    }catch(error){if(error?.code==="23505")return response.status(409).json({error:"committee_name_already_exists"});return response.status(503).json({error:"committee_creation_unavailable"});}
  });

  router.patch("/committees/:committeeId/status",async(request,response)=>{
    if(!allowed(request,response,"committees:manage"))return;
    const params=z.object({committeeId:uuid}).safeParse(request.params);
    const body=z.object({status:z.enum(["active","inactive"])}).strict().safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_committee_status"});
    try{
      const result=await pool.query("UPDATE assembly_committees SET status=$1,updated_at=now() WHERE id=$2 RETURNING id,status",[body.data.status,params.data.committeeId]);
      if(!result.rowCount)return response.status(404).json({error:"committee_not_found"});
      await pool.query("INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'assembly_committee_status_updated','assembly_committee',$2,$3::jsonb)",[request.auth.user_id,params.data.committeeId,JSON.stringify({status:body.data.status})]);
      return response.json({committee:result.rows[0]});
    }catch{return response.status(503).json({error:"committee_status_unavailable"});}
  });

  router.get("/committees/:committeeId/members",async(request,response)=>{
    const manager=hasPermission(request.auth.role,"committees:manage")||hasPermission(request.auth.role,"petitions:manage");
    if(!manager&&!hasPermission(request.auth.role,"committees:read_own"))return response.status(403).json({error:"permission_denied"});
    const params=z.object({committeeId:uuid}).safeParse(request.params);
    if(!params.success)return response.status(400).json({error:"invalid_committee_id"});
    try{
      if(!manager&&!(await committeeMember(pool,request.auth.user_id,params.data.committeeId)))return response.status(404).json({error:"committee_not_found"});
      const result=await pool.query(
        `SELECT cm.id,cm.user_id,u.full_name,u.role,cm.membership_role,cm.appointment_reference,cm.status,cm.appointed_at
         FROM committee_memberships cm JOIN users u ON u.id=cm.user_id
         WHERE cm.committee_id=$1 AND cm.status='active' ORDER BY cm.membership_role DESC,u.full_name`,
        [params.data.committeeId]
      );
      return response.json({members:result.rows});
    }catch{return response.status(503).json({error:"committee_members_unavailable"});}
  });

  router.post("/committees/:committeeId/members",async(request,response)=>{
    if(!allowed(request,response,"committees:manage"))return;
    const params=z.object({committeeId:uuid}).safeParse(request.params);
    const body=committeeMemberSchema.safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_committee_appointment"});
    let client;
    try{
      client=await pool.connect();await client.query("BEGIN");
      const target=await client.query("SELECT id,role,status FROM users WHERE id=$1 FOR UPDATE",[body.data.userId]);
      if(!target.rowCount||!["delegate","speaker"].includes(target.rows[0].role)||target.rows[0].status!=="active"){
        await client.query("ROLLBACK");return response.status(409).json({error:"active_verified_delegate_required"});
      }
      const committee=await client.query("SELECT id,status FROM assembly_committees WHERE id=$1 FOR UPDATE",[params.data.committeeId]);
      if(!committee.rowCount||committee.rows[0].status!=="active"){
        await client.query("ROLLBACK");return response.status(409).json({error:"active_committee_required"});
      }
      const created=await client.query(
        `INSERT INTO committee_memberships (committee_id,user_id,membership_role,appointment_reference,appointed_by)
         VALUES ($1,$2,$3,$4,$5) RETURNING id,committee_id,user_id,membership_role,appointment_reference,status,appointed_at`,
        [params.data.committeeId,body.data.userId,body.data.membershipRole,body.data.appointmentReference,request.auth.user_id]
      );
      await audit(client,request.auth.user_id,"committee_member_appointed","committee_membership",created.rows[0].id,{committee_id:params.data.committeeId,role:body.data.membershipRole,appointment_reference:body.data.appointmentReference});
      await client.query("COMMIT");return response.status(201).json({membership:created.rows[0]});
    }catch(error){
      if(client){try{await client.query("ROLLBACK");}catch{}}
      if(error?.code==="23505")return response.status(409).json({error:"active_membership_or_chair_already_exists"});
      return response.status(503).json({error:"committee_appointment_unavailable"});
    }finally{client?.release();}
  });

  router.patch("/committee-memberships/:membershipId/status",async(request,response)=>{
    if(!allowed(request,response,"committees:manage"))return;
    const params=z.object({membershipId:uuid}).safeParse(request.params);
    const body=z.object({status:z.literal("ended"),reason:z.string().trim().min(10).max(500)}).strict().safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_membership_status"});
    try{
      const result=await pool.query("UPDATE committee_memberships SET status='ended',ended_at=now() WHERE id=$1 AND status='active' RETURNING id,committee_id,user_id,status,ended_at",[params.data.membershipId]);
      if(!result.rowCount)return response.status(404).json({error:"active_committee_membership_not_found"});
      await pool.query("INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'committee_membership_ended','committee_membership',$2,$3::jsonb)",[request.auth.user_id,params.data.membershipId,JSON.stringify({reason:body.data.reason})]);
      return response.json({membership:result.rows[0]});
    }catch{return response.status(503).json({error:"committee_membership_update_unavailable"});}
  });

  router.get("/committees/:committeeId/meetings",async(request,response)=>{
    const manager=hasPermission(request.auth.role,"committees:manage")||hasPermission(request.auth.role,"petitions:manage");
    if(!manager&&!hasPermission(request.auth.role,"committees:read_own"))return response.status(403).json({error:"permission_denied"});
    const params=z.object({committeeId:uuid}).safeParse(request.params);
    if(!params.success)return response.status(400).json({error:"invalid_committee_id"});
    try{
      if(!manager&&!(await committeeMember(pool,request.auth.user_id,params.data.committeeId)))return response.status(404).json({error:"committee_not_found"});
      const result=await pool.query(
        "SELECT id,committee_id,title,scheduled_at,venue,status,minutes_summary,published_at,concluded_at FROM committee_meetings WHERE committee_id=$1 AND ($2::boolean OR status<>'draft') ORDER BY scheduled_at DESC",
        [params.data.committeeId,manager]
      );
      return response.json({meetings:result.rows});
    }catch{return response.status(503).json({error:"committee_meetings_unavailable"});}
  });

  router.post("/committees/:committeeId/meetings",async(request,response)=>{
    if(!allowed(request,response,"committees:manage"))return;
    const params=z.object({committeeId:uuid}).safeParse(request.params);
    const body=committeeMeetingSchema.safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_committee_meeting"});
    try{
      const active=await pool.query("SELECT id FROM assembly_committees WHERE id=$1 AND status='active'",[params.data.committeeId]);
      if(!active.rowCount)return response.status(404).json({error:"active_committee_not_found"});
      const result=await pool.query(
        "INSERT INTO committee_meetings (committee_id,title,scheduled_at,venue,created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id,committee_id,title,scheduled_at,venue,status",
        [params.data.committeeId,body.data.title,body.data.scheduledAt,body.data.venue,request.auth.user_id]
      );
      await pool.query("INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'committee_meeting_created','committee_meeting',$2,'{}'::jsonb)",[request.auth.user_id,result.rows[0].id]);
      return response.status(201).json({meeting:result.rows[0]});
    }catch{return response.status(503).json({error:"committee_meeting_creation_unavailable"});}
  });

  router.patch("/committee-meetings/:meetingId/status",async(request,response)=>{
    if(!allowed(request,response,"committees:manage"))return;
    const params=z.object({meetingId:uuid}).safeParse(request.params);
    const body=z.object({status:z.enum(["published","in_progress","concluded","cancelled"]),minutesSummary:z.string().trim().min(10).max(8000).optional()}).strict().refine(value=>value.status!=="concluded"||Boolean(value.minutesSummary)).safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_committee_meeting_status"});
    try{
      const current=await pool.query("SELECT id,status FROM committee_meetings WHERE id=$1",[params.data.meetingId]);
      if(!current.rowCount)return response.status(404).json({error:"committee_meeting_not_found"});
      const transitions={draft:["published","cancelled"],published:["in_progress","cancelled"],in_progress:["concluded"],concluded:[],cancelled:[]};
      if(!transitions[current.rows[0].status]?.includes(body.data.status))return response.status(409).json({error:"invalid_committee_meeting_transition"});
      const result=await pool.query(
        `UPDATE committee_meetings SET status=$1,minutes_summary=COALESCE($2,minutes_summary),
           published_at=CASE WHEN $1='published' THEN now() ELSE published_at END,
           concluded_at=CASE WHEN $1='concluded' THEN now() ELSE concluded_at END,
           updated_at=now() WHERE id=$3 RETURNING id,status,minutes_summary,published_at,concluded_at`,
        [body.data.status,body.data.minutesSummary??null,params.data.meetingId]
      );
      await pool.query("INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'committee_meeting_status_updated','committee_meeting',$2,$3::jsonb)",[request.auth.user_id,params.data.meetingId,JSON.stringify({status:body.data.status})]);
      return response.json({meeting:result.rows[0]});
    }catch{return response.status(503).json({error:"committee_meeting_update_unavailable"});}
  });

  router.get("/committees/:committeeId/reports",async(request,response)=>{
    const manager=hasPermission(request.auth.role,"committees:manage");
    if(!manager&&!hasPermission(request.auth.role,"committees:read_own"))return response.status(403).json({error:"permission_denied"});
    const params=z.object({committeeId:uuid}).safeParse(request.params);
    if(!params.success)return response.status(400).json({error:"invalid_committee_id"});
    try{
      if(!manager&&!(await committeeMember(pool,request.auth.user_id,params.data.committeeId)))return response.status(404).json({error:"committee_not_found"});
      const result=await pool.query(
        `SELECT cr.id,cr.committee_id,cr.meeting_id,cr.title,cr.summary,cr.status,cr.created_at,cr.reviewed_at,
                u.full_name AS author_name
         FROM committee_reports cr JOIN users u ON u.id=cr.created_by
         WHERE cr.committee_id=$1 AND ($2::boolean OR cr.status='published' OR cr.created_by=$3)
         ORDER BY cr.created_at DESC LIMIT 100`,
        [params.data.committeeId,manager,request.auth.user_id]
      );
      return response.json({reports:result.rows});
    }catch{return response.status(503).json({error:"committee_reports_unavailable"});}
  });

  router.post("/committees/:committeeId/reports",async(request,response)=>{
    if(!allowed(request,response,"committees:report"))return;
    const params=z.object({committeeId:uuid}).safeParse(request.params);
    const body=committeeReportSchema.safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_committee_report"});
    try{
      const activeCommittee=await pool.query("SELECT id FROM assembly_committees WHERE id=$1 AND status='active'",[params.data.committeeId]);
      if(!activeCommittee.rowCount)return response.status(409).json({error:"active_committee_required"});
      if(!(await committeeMember(pool,request.auth.user_id,params.data.committeeId)))return response.status(403).json({error:"active_committee_membership_required"});
      if(body.data.meetingId){
        const meeting=await pool.query("SELECT id FROM committee_meetings WHERE id=$1 AND committee_id=$2 AND status IN ('published','in_progress','concluded')",[body.data.meetingId,params.data.committeeId]);
        if(!meeting.rowCount)return response.status(400).json({error:"meeting_not_in_committee"});
      }
      const result=await pool.query(
        "INSERT INTO committee_reports (committee_id,meeting_id,title,summary,created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id,committee_id,meeting_id,title,summary,status,created_at",
        [params.data.committeeId,body.data.meetingId??null,body.data.title,body.data.summary,request.auth.user_id]
      );
      await pool.query("INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'committee_report_submitted','committee_report',$2,'{}'::jsonb)",[request.auth.user_id,result.rows[0].id]);
      return response.status(201).json({report:result.rows[0]});
    }catch{return response.status(503).json({error:"committee_report_submission_unavailable"});}
  });

  router.patch("/committee-reports/:reportId/review",async(request,response)=>{
    if(!allowed(request,response,"committees:manage"))return;
    const params=z.object({reportId:uuid}).safeParse(request.params);
    const body=z.object({status:z.enum(["approved","published"])}).strict().safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_committee_report_review"});
    try{
      const result=await pool.query(
        `UPDATE committee_reports SET status=$1,reviewed_by=$2,reviewed_at=now(),
           published_at=CASE WHEN $1='published' THEN now() ELSE published_at END,updated_at=now()
         WHERE id=$3 AND status IN ('submitted','approved') RETURNING id,committee_id,status,reviewed_at,published_at`,
        [body.data.status,request.auth.user_id,params.data.reportId]
      );
      if(!result.rowCount)return response.status(404).json({error:"committee_report_not_reviewable"});
      await pool.query("INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'committee_report_reviewed','committee_report',$2,$3::jsonb)",[request.auth.user_id,params.data.reportId,JSON.stringify({status:body.data.status})]);
      return response.json({report:result.rows[0]});
    }catch{return response.status(503).json({error:"committee_report_review_unavailable"});}
  });


  // Petition register: submission, formal review, hearing, committee response and closure.
  const petitionSubmissionSchema=z.object({
    title:z.string().trim().min(5).max(240),
    petitionText:z.string().trim().min(20).max(8000),
    signedConfirmation:z.literal(true)
  }).strict();
  const petitionDecisionSchema=z.object({
    decision:z.enum(["accepted","declined"]),
    reason:z.string().trim().min(10).max(1000)
  }).strict();
  const petitionHearingSchema=z.object({
    committeeId:uuid,
    meetingId:uuid
  }).strict();
  const petitionHearingOutcomeSchema=z.object({
    hearingSummary:z.string().trim().min(10).max(4000)
  }).strict();
  const petitionResponseSchema=z.object({
    responseText:z.string().trim().min(10).max(8000)
  }).strict();
  const petitionDispatchSchema=z.object({
    channel:z.enum(["in_person","email","platform","postal"]),
    reference:z.string().trim().max(240).optional().default("")
  }).strict();

  router.get("/petitions",async(request,response)=>{
    const manager=hasPermission(request.auth.role,"petitions:manage");
    if(!manager&&!hasPermission(request.auth.role,"petitions:create"))return response.status(403).json({error:"permission_denied"});
    try{
      const result=await pool.query(
        `SELECT p.id,p.reference_code,p.title,p.petition_text,p.status,p.review_decision,p.review_reason,
                p.hearing_scheduled_at,p.hearing_started_at,p.hearing_deadline_at,p.hearing_ended_at,p.hearing_summary,p.response_text,p.response_sent_at,
                p.response_channel,p.created_at,p.updated_at,
                CASE WHEN $1::boolean THEN u.full_name ELSE NULL END AS petitioner_name,
                CASE WHEN $1::boolean THEN p.petitioner_id ELSE NULL END AS petitioner_id,
                c.name AS committee_name,cm.title AS committee_meeting_title,
                cm.scheduled_at AS committee_meeting_at,
                COALESCE((SELECT json_agg(json_build_object('id',d.id,'title',d.title,'fileName',d.original_filename,'byteSize',d.byte_size,'uploadedAt',d.uploaded_at) ORDER BY d.created_at) FROM official_documents d WHERE d.petition_id=p.id AND d.status='available'), '[]'::json) AS attachments
         FROM petitions p JOIN users u ON u.id=p.petitioner_id
         LEFT JOIN assembly_committees c ON c.id=p.committee_id
         LEFT JOIN committee_meetings cm ON cm.id=p.meeting_id
         WHERE ($1::boolean OR p.petitioner_id=$2)
         ORDER BY p.created_at DESC LIMIT 200`,
        [manager,request.auth.user_id]
      );
      return response.json({petitions:result.rows});
    }catch{return response.status(503).json({error:"petitions_unavailable"});}
  });

  router.post("/petitions",async(request,response)=>{
    if(!allowed(request,response,"petitions:create"))return;
    const body=petitionSubmissionSchema.safeParse(request.body);
    if(!body.success)return response.status(400).json({error:"invalid_petition_submission"});
    try{
      const result=await pool.query(
        `INSERT INTO petitions (reference_code,petitioner_id,title,petition_text,signed_confirmation)
         VALUES ('KCA-PET-'||to_char(now(),'YYYY')||'-'||lpad(nextval('petition_reference_seq')::text,5,'0'),$1,$2,$3,true)
         RETURNING id,reference_code,title,status,created_at`,
        [request.auth.user_id,body.data.title,body.data.petitionText]
      );
      await pool.query("INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'petition_submitted','petition',$2,'{}'::jsonb)",[request.auth.user_id,result.rows[0].id]);
      await notifyRoles(["clerk","speaker","secretariat"],"petition","New petition received","A new signed petition is awaiting formal review.","Petition Register");
      return response.status(201).json({petition:result.rows[0]});
    }catch{return response.status(503).json({error:"petition_submission_unavailable"});}
  });

  router.patch("/petitions/:petitionId/decision",async(request,response)=>{
    if(!allowed(request,response,"petitions:manage"))return;
    const params=z.object({petitionId:uuid}).safeParse(request.params);
    const body=petitionDecisionSchema.safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_petition_decision"});
    try{
      const result=await pool.query(
        `UPDATE petitions SET status=$1,review_decision=$1,review_reason=$2,reviewed_by=$3,reviewed_at=now(),updated_at=now()
         WHERE id=$4 AND status='submitted' RETURNING id,reference_code,status,review_decision,review_reason`,
        [body.data.decision,body.data.reason,request.auth.user_id,params.data.petitionId]
      );
      if(!result.rowCount)return response.status(409).json({error:"petition_not_awaiting_review"});
      await pool.query("INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'petition_decision_recorded','petition',$2,$3::jsonb)",[request.auth.user_id,params.data.petitionId,JSON.stringify({decision:body.data.decision})]);
      await notifyUser((await pool.query("SELECT petitioner_id FROM petitions WHERE id=$1",[params.data.petitionId])).rows[0]?.petitioner_id,"petition","Petition review updated","Your petition has received a formal review decision.","Petition Register");
      return response.json({petition:result.rows[0]});
    }catch{return response.status(503).json({error:"petition_decision_unavailable"});}
  });

  router.patch("/petitions/:petitionId/hearing",async(request,response)=>{
    if(!allowed(request,response,"petitions:manage"))return;
    const params=z.object({petitionId:uuid}).safeParse(request.params);
    const body=petitionHearingSchema.safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_petition_hearing"});
    try{
      const meeting=await pool.query(
        "SELECT id,committee_id,scheduled_at,venue,status FROM committee_meetings WHERE id=$1 AND committee_id=$2 AND status IN ('published','in_progress')",
        [body.data.meetingId,body.data.committeeId]
      );
      if(!meeting.rowCount)return response.status(409).json({error:"published_committee_meeting_required"});
      const result=await pool.query(
        `UPDATE petitions SET status='hearing_scheduled',committee_id=$1,meeting_id=$2,
          hearing_scheduled_at=$3,hearing_venue=$4,updated_at=now()
         WHERE id=$5 AND status='accepted' RETURNING id,reference_code,status,committee_id,meeting_id,hearing_scheduled_at,hearing_venue`,
        [body.data.committeeId,body.data.meetingId,meeting.rows[0].scheduled_at,meeting.rows[0].venue,params.data.petitionId]
      );
      if(!result.rowCount)return response.status(409).json({error:"petition_not_accepted_for_hearing"});
      await pool.query("INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'petition_hearing_scheduled','petition',$2,$3::jsonb)",[request.auth.user_id,params.data.petitionId,JSON.stringify({committee_id:body.data.committeeId,meeting_id:body.data.meetingId})]);
      return response.json({petition:result.rows[0]});
    }catch{return response.status(503).json({error:"petition_hearing_unavailable"});}
  });

  router.post("/petitions/:petitionId/hearing/start",async(request,response)=>{
    if(!allowed(request,response,"petitions:manage"))return;
    const params=z.object({petitionId:uuid}).safeParse(request.params);
    if(!params.success)return response.status(400).json({error:"invalid_petition_id"});
    try{
      const result=await pool.query(
        `UPDATE petitions p SET status='hearing_in_progress',hearing_started_at=now(),
          hearing_deadline_at=now()+interval '5 minutes',updated_at=now()
         FROM committee_meetings cm
         WHERE p.id=$1 AND p.status='hearing_scheduled' AND cm.id=p.meeting_id
           AND cm.status='in_progress'
         RETURNING p.id,p.reference_code,p.status,p.hearing_started_at,p.hearing_deadline_at`,
        [params.data.petitionId]
      );
      if(!result.rowCount)return response.status(409).json({error:"petition_or_committee_meeting_not_ready"});
      await pool.query("INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'petition_hearing_started','petition',$2,$3::jsonb)",[request.auth.user_id,params.data.petitionId,JSON.stringify({maximum_seconds:300})]);
      return response.json({petition:result.rows[0]});
    }catch{return response.status(503).json({error:"petition_hearing_start_unavailable"});}
  });

  router.patch("/petitions/:petitionId/hearing-outcome",async(request,response)=>{
    if(!allowed(request,response,"petitions:manage"))return;
    const params=z.object({petitionId:uuid}).safeParse(request.params);
    const body=petitionHearingOutcomeSchema.safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_petition_hearing_outcome"});
    try{
      const result=await pool.query(
        `UPDATE petitions SET status='heard',hearing_summary=$1,hearing_ended_at=LEAST(now(),hearing_deadline_at),heard_at=now(),updated_at=now()
         WHERE id=$2 AND status='hearing_in_progress' AND hearing_started_at IS NOT NULL
           AND hearing_deadline_at IS NOT NULL RETURNING id,reference_code,status,heard_at,hearing_started_at,hearing_ended_at`,
        [body.data.hearingSummary,params.data.petitionId]
      );
      if(!result.rowCount)return response.status(409).json({error:"petition_hearing_not_started"});
      await pool.query("INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'petition_hearing_recorded','petition',$2,'{}'::jsonb)",[request.auth.user_id,params.data.petitionId]);
      return response.json({petition:result.rows[0]});
    }catch{return response.status(503).json({error:"petition_hearing_outcome_unavailable"});}
  });

  router.post("/petitions/:petitionId/committee-response",async(request,response)=>{
    if(!allowed(request,response,"committees:report"))return;
    const params=z.object({petitionId:uuid}).safeParse(request.params);
    const body=petitionResponseSchema.safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_petition_response"});
    try{
      const petition=await pool.query("SELECT id,committee_id,status FROM petitions WHERE id=$1",[params.data.petitionId]);
      if(!petition.rowCount||petition.rows[0].status!=="heard")return response.status(409).json({error:"petition_must_be_heard_first"});
      if(!petition.rows[0].committee_id||!(await committeeMember(pool,request.auth.user_id,petition.rows[0].committee_id)))return response.status(403).json({error:"appointed_committee_member_required"});
      const result=await pool.query(
        `UPDATE petitions SET status='response_submitted',response_text=$1,response_submitted_by=$2,response_submitted_at=now(),updated_at=now()
         WHERE id=$3 AND status='heard' RETURNING id,reference_code,status,response_submitted_at`,
        [body.data.responseText,request.auth.user_id,params.data.petitionId]
      );
      await pool.query("INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'petition_response_submitted','petition',$2,'{}'::jsonb)",[request.auth.user_id,params.data.petitionId]);
      return response.status(201).json({petition:result.rows[0]});
    }catch{return response.status(503).json({error:"petition_response_unavailable"});}
  });

  router.patch("/petitions/:petitionId/send-response",async(request,response)=>{
    if(!allowed(request,response,"petitions:manage"))return;
    const params=z.object({petitionId:uuid}).safeParse(request.params);
    const body=petitionDispatchSchema.safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_petition_dispatch"});
    try{
      const result=await pool.query(
        `UPDATE petitions SET status='response_sent',response_sent_at=now(),response_sent_by=$1,
          response_channel=$2,response_delivery_reference=NULLIF($3,''),updated_at=now()
         WHERE id=$4 AND status='response_submitted' RETURNING id,reference_code,status,response_sent_at,response_channel`,
        [request.auth.user_id,body.data.channel,body.data.reference,params.data.petitionId]
      );
      if(!result.rowCount)return response.status(409).json({error:"petition_response_not_ready"});
      await pool.query("INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'petition_response_sent','petition',$2,$3::jsonb)",[request.auth.user_id,params.data.petitionId,JSON.stringify({channel:body.data.channel})]);
      const petitioner=(await pool.query("SELECT petitioner_id FROM petitions WHERE id=$1",[params.data.petitionId])).rows[0]?.petitioner_id;
      await notifyUser(petitioner,"petition","Response sent","A response to your petition has been sent. Contact the Secretariat if you need a copy.","Petition Register");
      return response.json({petition:result.rows[0]});
    }catch{return response.status(503).json({error:"petition_dispatch_unavailable"});}
  });

  router.patch("/petitions/:petitionId/close",async(request,response)=>{
    if(!allowed(request,response,"petitions:manage"))return;
    const params=z.object({petitionId:uuid}).safeParse(request.params);
    if(!params.success)return response.status(400).json({error:"invalid_petition_id"});
    try{
      const result=await pool.query("UPDATE petitions SET status='closed',closed_at=now(),updated_at=now() WHERE id=$1 AND status='response_sent' RETURNING id,reference_code,status,closed_at",[params.data.petitionId]);
      if(!result.rowCount)return response.status(409).json({error:"petition_response_must_be_sent_first"});
      await pool.query("INSERT INTO audit_logs (actor_user_id,action,entity_type,entity_id,metadata) VALUES ($1,'petition_closed','petition',$2,'{}'::jsonb)",[request.auth.user_id,params.data.petitionId]);
      return response.json({petition:result.rows[0]});
    }catch{return response.status(503).json({error:"petition_closure_unavailable"});}
  });

  router.get("/records", async (request, response) => {
    if (!allowed(request, response, "records:read")) return;
    try {
      const result = await pool.query(
        `SELECT r.id,r.resolution_number,r.result,r.status,r.minutes_summary,r.approved_at,
                m.title AS motion_title,s.title AS sitting_title
         FROM resolutions r JOIN motions m ON m.id=r.motion_id
         JOIN sittings s ON s.id=m.sitting_id
         WHERE r.status IN ('approved','sent','acknowledged','action_in_progress','completed','closed')
           AND s.status <> 'draft'
         ORDER BY r.approved_at DESC NULLS LAST LIMIT 100`
      );
      return response.json({ records: result.rows });
    } catch {
      return response.status(503).json({ error: "records_unavailable" });
    }
  });


  // Consultation management: only authorised staff can publish consultations;
  // child responses remain private and are never returned by public endpoints.
  const consultationSchema = z.object({
    title: z.string().trim().min(5).max(200),
    theme: z.enum(["education","health","protection","water_sanitation","participation","environment","other"]),
    description: z.string().trim().min(20).max(5000),
    opensAt: z.string().datetime(),
    closesAt: z.string().datetime(),
    questions: z.array(z.object({
      prompt: z.string().trim().min(5).max(500),
      type: z.enum(["text","single_choice"]),
      required: z.boolean().optional().default(true),
      options: z.array(z.string().trim().min(1).max(120)).max(8).optional().default([])
    }).strict()).min(1).max(10)
  }).strict().refine(v => new Date(v.closesAt) > new Date(v.opensAt), { message: "invalid_consultation_dates" })
    .refine(v => v.questions.every(q => q.type !== "single_choice" || q.options.length >= 2), { message: "choice_questions_need_options" });

  router.get("/consultations", async (request,response) => {
    try {
      const result = await pool.query(
        `SELECT c.id,c.title,c.theme,c.description,c.opens_at,c.closes_at,c.questions,
          (c.opens_at <= now() AND c.closes_at > now()) AS is_open,
          (mine.id IS NOT NULL) AS has_responded
         FROM consultations c LEFT JOIN consultation_submissions mine ON mine.consultation_id=c.id AND mine.submitted_by=$1 WHERE c.status='published'
         ORDER BY c.opens_at DESC LIMIT 100`,[request.auth.user_id]
      );
      return response.json({consultations:result.rows});
    } catch { return response.status(503).json({error:"consultations_unavailable"}); }
  });

  router.get("/consultations/manage", async (request,response) => {
    if (!allowed(request,response,"consultations:manage")) return;
    try {
      const result = await pool.query(
        `SELECT c.id,c.title,c.theme,c.description,c.opens_at,c.closes_at,c.status,c.questions,c.created_at,
          count(s.id)::int AS response_count
         FROM consultations c LEFT JOIN consultation_submissions s ON s.consultation_id=c.id
         GROUP BY c.id ORDER BY c.created_at DESC LIMIT 100`
      );
      return response.json({consultations:result.rows});
    } catch { return response.status(503).json({error:"consultations_unavailable"}); }
  });

  router.post("/consultations", async (request,response) => {
    if (!allowed(request,response,"consultations:manage")) return;
    const body=consultationSchema.safeParse(request.body);
    if(!body.success)return response.status(400).json({error:"invalid_consultation"});
    try {
      const d=body.data;
      const result=await pool.query(
        `INSERT INTO consultations(title,theme,description,opens_at,closes_at,questions,status,created_by)
         VALUES($1,$2,$3,$4,$5,$6::jsonb,'draft',$7)
         RETURNING id,title,theme,description,opens_at,closes_at,questions,status,created_at`,
        [d.title,d.theme,d.description,d.opensAt,d.closesAt,JSON.stringify(d.questions),request.auth.user_id]
      );
      await audit(pool,request.auth.user_id,"consultation_created","consultation",result.rows[0].id,{theme:d.theme});
      return response.status(201).json({consultation:result.rows[0]});
    } catch { return response.status(503).json({error:"consultation_creation_unavailable"}); }
  });

  router.patch("/consultations/:consultationId/status", async (request,response) => {
    if (!allowed(request,response,"consultations:manage")) return;
    const params=z.object({consultationId:uuid}).safeParse(request.params);
    const body=z.object({status:z.enum(["published","closed","withdrawn"])}).strict().safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_consultation_status"});
    try {
      const result=await pool.query(
        `UPDATE consultations SET status=$2,updated_at=now()
         WHERE id=$1 AND (status='draft' OR ($2 IN ('closed','withdrawn') AND status='published'))
         RETURNING id,title,status`,
        [params.data.consultationId,body.data.status]
      );
      if(!result.rowCount)return response.status(409).json({error:"invalid_consultation_transition"});
      await audit(pool,request.auth.user_id,"consultation_status_changed","consultation",params.data.consultationId,{status:body.data.status});
      return response.json({consultation:result.rows[0]});
    } catch { return response.status(503).json({error:"consultation_update_unavailable"}); }
  });

  router.post("/consultations/:consultationId/responses", async (request,response) => {
    if (!allowed(request,response,"consultations:respond")) return;
    const params=z.object({consultationId:uuid}).safeParse(request.params);
    if(!params.success)return response.status(400).json({error:"invalid_consultation_id"});
    const body=z.object({answers:z.array(z.object({questionIndex:z.number().int().min(0).max(9),answer:z.string().trim().max(3000)}).strict()).min(1).max(10)}).strict().safeParse(request.body);
    if(!body.success)return response.status(400).json({error:"invalid_consultation_response"});
    const client=await pool.connect();
    try{
      await client.query("BEGIN");
      const found=await client.query("SELECT id,questions FROM consultations WHERE id=$1 AND status='published' AND opens_at<=now() AND closes_at>now() FOR UPDATE",[params.data.consultationId]);
      if(!found.rowCount){await client.query("ROLLBACK");return response.status(409).json({error:"consultation_not_open"});}
      const questions=found.rows[0].questions;
      const answers=body.data.answers;
      const indexes=new Set(answers.map(a=>a.questionIndex));
      if(indexes.size!==answers.length||answers.some(a=>!questions[a.questionIndex])||
        questions.some((q,i)=>q.required&&!indexes.has(i))||
        answers.some(a=>questions[a.questionIndex].type==="single_choice"&&!questions[a.questionIndex].options.includes(a.answer))){
        await client.query("ROLLBACK");return response.status(400).json({error:"answers_do_not_match_questions"});
      }
      const saved=await client.query(
        "INSERT INTO consultation_submissions(consultation_id,submitted_by,answers) VALUES($1,$2,$3::jsonb) RETURNING id,submitted_at",
        [found.rows[0].id,request.auth.user_id,JSON.stringify(answers)]
      );
      await audit(client,request.auth.user_id,"consultation_response_submitted","consultation_submission",saved.rows[0].id,{consultation_id:found.rows[0].id});
      await client.query("COMMIT");
      return response.status(201).json({submission:{id:saved.rows[0].id,submitted_at:saved.rows[0].submitted_at}});
    }catch(error){
      await client.query("ROLLBACK").catch(()=>{});
      if(error?.code==="23505")return response.status(409).json({error:"response_already_submitted"});
      return response.status(503).json({error:"consultation_response_unavailable"});
    }finally{client.release();}
  });

  router.get("/consultations/:consultationId/results", async (request,response) => {
    if (!allowed(request,response,"consultations:manage")) return;
    const params=z.object({consultationId:uuid}).safeParse(request.params);
    if(!params.success)return response.status(400).json({error:"invalid_consultation_id"});
    try{
      const found=await pool.query("SELECT id,title,questions FROM consultations WHERE id=$1",[params.data.consultationId]);
      if(!found.rowCount)return response.status(404).json({error:"consultation_not_found"});
      const submissions=await pool.query("SELECT answers FROM consultation_submissions WHERE consultation_id=$1",[params.data.consultationId]);
      const questions=found.rows[0].questions.map((q,index)=>{
        const counts={};
        for(const submission of submissions.rows){
          const answer=submission.answers.find(a=>a.questionIndex===index)?.answer;
          if(answer)counts[answer]=(counts[answer]||0)+1;
        }
        return {prompt:q.prompt,type:q.type,answerCount:Object.values(counts).reduce((a,b)=>a+b,0),counts:q.type==="single_choice"?counts:undefined};
      });
      return response.json({title:found.rows[0].title,responseCount:submissions.rowCount,questions});
    }catch{return response.status(503).json({error:"consultation_results_unavailable"});}
  });


  const visitorSchema = z.object({
    visitorName: z.string().trim().min(2).max(160),
    organisation: z.string().trim().max(160).optional().default(""),
    visitPurpose: z.string().trim().min(5).max(500)
  }).strict();

  const visitorParams = z.object({ sittingId: uuid, visitorId: uuid });

  router.get("/sittings/:sittingId/gallery-status", async (request,response) => {
    if (!allowed(request,response,"assembly:read")) return;
    const params=z.object({sittingId:uuid}).safeParse(request.params);
    if(!params.success)return response.status(400).json({error:"invalid_sitting_id"});
    try{
      const result=await pool.query(
        "SELECT seat_number FROM assembly_gallery_visitors WHERE sitting_id=$1 AND status='checked_in' AND seat_number IS NOT NULL ORDER BY seat_number",
        [params.data.sittingId]
      );
      return response.json({occupiedSeats:result.rows.map(row=>Number(row.seat_number)),capacity:16});
    }catch{return response.status(503).json({error:"gallery_status_unavailable"});}
  });

  router.get("/sittings/:sittingId/visitors", async (request,response) => {
    if (!allowed(request,response,"gallery:manage")) return;
    const params=z.object({sittingId:uuid}).safeParse(request.params);
    if(!params.success)return response.status(400).json({error:"invalid_sitting_id"});
    try {
      const result=await pool.query(
        `SELECT id,visitor_name,organisation,visit_purpose,pass_code,status,seat_number,
          created_at,approved_at,checked_in_at,checked_out_at
         FROM assembly_gallery_visitors WHERE sitting_id=$1
         ORDER BY created_at DESC LIMIT 200`,
        [params.data.sittingId]
      );
      const occupied=result.rows.filter(v=>v.status==="checked_in").length;
      return response.json({visitors:result.rows,occupiedSeats:occupied,capacity:16});
    } catch { return response.status(503).json({error:"visitor_register_unavailable"}); }
  });

  router.post("/sittings/:sittingId/visitors", async (request,response) => {
    if (!allowed(request,response,"gallery:manage")) return;
    const params=z.object({sittingId:uuid}).safeParse(request.params);
    const body=visitorSchema.safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_visitor_registration"});
    try {
      const sitting=await pool.query("SELECT id,status FROM sittings WHERE id=$1",[params.data.sittingId]);
      if(!sitting.rowCount||!["published","in_progress"].includes(sitting.rows[0].status))
        return response.status(409).json({error:"sitting_not_accepting_visitors"});
      const passCode=randomUUID();
      const result=await pool.query(
        `INSERT INTO assembly_gallery_visitors
          (sitting_id,visitor_name,organisation,visit_purpose,pass_code,created_by,status)
         VALUES($1,$2,NULLIF($3,''),$4,$5,$6,'pending')
         RETURNING id,visitor_name,organisation,visit_purpose,pass_code,status,seat_number,created_at`,
        [params.data.sittingId,body.data.visitorName,body.data.organisation,body.data.visitPurpose,passCode,request.auth.user_id]
      );
      await audit(pool,request.auth.user_id,"gallery_visitor_registered","assembly_gallery_visitor",result.rows[0].id,{sitting_id:params.data.sittingId});
      return response.status(201).json({visitor:result.rows[0]});
    } catch { return response.status(503).json({error:"visitor_registration_unavailable"}); }
  });

  router.patch("/sittings/:sittingId/visitors/:visitorId/status", async (request,response) => {
    if (!allowed(request,response,"gallery:manage")) return;
    const params=visitorParams.safeParse(request.params);
    const body=z.object({status:z.enum(["approved","declined"])}).strict().safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_visitor_decision"});
    try {
      const result=await pool.query(
        `UPDATE assembly_gallery_visitors SET status=$3,approved_by=$4,approved_at=CASE WHEN $3='approved' THEN now() ELSE NULL END
         WHERE id=$1 AND sitting_id=$2 AND status='pending'
         RETURNING id,visitor_name,status,pass_code`,
        [params.data.visitorId,params.data.sittingId,body.data.status,request.auth.user_id]
      );
      if(!result.rowCount)return response.status(409).json({error:"visitor_decision_not_available"});
      await audit(pool,request.auth.user_id,"gallery_visitor_decision_recorded","assembly_gallery_visitor",params.data.visitorId,{status:body.data.status});
      return response.json({visitor:result.rows[0]});
    } catch { return response.status(503).json({error:"visitor_decision_unavailable"}); }
  });

  router.post("/sittings/:sittingId/visitors/:visitorId/check-in", async (request,response) => {
    if (!allowed(request,response,"gallery:manage")) return;
    const params=visitorParams.safeParse(request.params);
    if(!params.success)return response.status(400).json({error:"invalid_visitor_id"});
    let client;
    try {
      client=await pool.connect();await client.query("BEGIN");
      const sitting=await client.query("SELECT id FROM sittings WHERE id=$1 AND status IN ('published','in_progress') FOR UPDATE",[params.data.sittingId]);
      if(!sitting.rowCount){await client.query("ROLLBACK");return response.status(409).json({error:"sitting_not_accepting_visitors"});}
      const visitor=await client.query("SELECT id,status FROM assembly_gallery_visitors WHERE id=$1 AND sitting_id=$2 FOR UPDATE",[params.data.visitorId,params.data.sittingId]);
      if(!visitor.rowCount||visitor.rows[0].status!=="approved"){await client.query("ROLLBACK");return response.status(409).json({error:"visitor_not_approved"});}
      const occupied=await client.query("SELECT seat_number FROM assembly_gallery_visitors WHERE sitting_id=$1 AND status='checked_in' AND seat_number IS NOT NULL",[params.data.sittingId]);
      const taken=new Set(occupied.rows.map(row=>Number(row.seat_number)));
      let seatNumber=1;while(seatNumber<=16&&taken.has(seatNumber))seatNumber++;
      if(seatNumber>16){await client.query("ROLLBACK");return response.status(409).json({error:"visitor_gallery_full"});}
      const updated=await client.query(
        "UPDATE assembly_gallery_visitors SET status='checked_in',seat_number=$3,checked_in_at=now() WHERE id=$1 AND sitting_id=$2 RETURNING id,visitor_name,pass_code,status,seat_number,checked_in_at",
        [params.data.visitorId,params.data.sittingId,seatNumber]
      );
      await audit(client,request.auth.user_id,"gallery_visitor_checked_in","assembly_gallery_visitor",params.data.visitorId,{seat_number:seatNumber});
      await client.query("COMMIT");
      return response.json({visitor:updated.rows[0],capacity:16});
    } catch {
      if(client)await client.query("ROLLBACK").catch(()=>{});
      return response.status(503).json({error:"visitor_checkin_unavailable"});
    } finally {client?.release();}
  });

  router.post("/sittings/:sittingId/visitors/:visitorId/check-out", async (request,response) => {
    if (!allowed(request,response,"gallery:manage")) return;
    const params=visitorParams.safeParse(request.params);
    if(!params.success)return response.status(400).json({error:"invalid_visitor_id"});
    try {
      const result=await pool.query(
        `UPDATE assembly_gallery_visitors SET status='checked_out',seat_number=NULL,checked_out_at=now()
         WHERE id=$1 AND sitting_id=$2 AND status='checked_in'
         RETURNING id,visitor_name,status,checked_out_at`,
        [params.data.visitorId,params.data.sittingId]
      );
      if(!result.rowCount)return response.status(409).json({error:"visitor_not_checked_in"});
      await audit(pool,request.auth.user_id,"gallery_visitor_checked_out","assembly_gallery_visitor",params.data.visitorId,{});
      return response.json({visitor:result.rows[0]});
    } catch { return response.status(503).json({error:"visitor_checkout_unavailable"}); }
  });


  // Controlled video sources. Only Clerk and Secretariat have broadcast publication authority.
  router.get("/sittings/:sittingId/broadcast", async (request,response) => {
    if (!allowed(request,response,"broadcast:manage")) return;
    const params=z.object({sittingId:uuid}).safeParse(request.params);
    if(!params.success)return response.status(400).json({error:"invalid_sitting_id"});
    try {
      const result=await pool.query(`SELECT s.id AS sitting_id,s.title,s.status,b.live_url,b.backup_live_url,b.active_live_source,b.recording_url,
        b.live_published,b.recording_published,b.updated_at,
        (SELECT json_agg(json_build_object('id',h.id,'event_type',h.event_type,'details',h.details,'created_at',h.created_at,'actor_name',u.full_name) ORDER BY h.created_at DESC)
          FROM (SELECT * FROM assembly_broadcast_events WHERE sitting_id=s.id ORDER BY created_at DESC LIMIT 12) h
          LEFT JOIN users u ON u.id=h.actor_user_id) AS history
        FROM sittings s LEFT JOIN assembly_broadcast_sources b ON b.sitting_id=s.id WHERE s.id=$1`,[params.data.sittingId]);
      if(!result.rowCount)return response.status(404).json({error:"sitting_not_found"});
      const row=result.rows[0];
      const live=safeBroadcastUrl(row.live_url),backup=safeBroadcastUrl(row.backup_live_url),recording=safeBroadcastUrl(row.recording_url);
      const activeLiveSource=row.active_live_source==="backup"?"backup":"primary";
      const activeLive=activeLiveSource==="backup"?backup:live;
      return response.json({broadcast:{sittingId:row.sitting_id,title:row.title,sittingStatus:row.status,
        liveUrl:row.live_url||"",backupLiveUrl:row.backup_live_url||"",activeLiveSource,recordingUrl:row.recording_url||"",liveEmbedUrl:activeLive?.embedUrl||"",primaryLiveEmbedUrl:live?.embedUrl||"",backupLiveEmbedUrl:backup?.embedUrl||"",recordingEmbedUrl:recording?.embedUrl||"",
        livePublished:!!row.live_published,recordingPublished:!!row.recording_published,updatedAt:row.updated_at,
        diagnostics:{
          configuration:(!row.live_url&&!row.backup_live_url&&!row.recording_url)?"not_configured":"configured",
          liveSource:live?"valid":"missing_or_invalid",backupSource:backup?"valid":"missing_or_invalid",activeLiveSource,recordingSource:recording?"valid":"missing_or_invalid",
          livePublication:row.live_published&&row.status==="in_progress"&&live?"published":row.live_published?"not_publicly_available":"not_published",
          recordingPublication:row.recording_published&&row.status==="concluded"&&recording?"published":row.recording_published?"not_publicly_available":"not_published",
          checkedAt:new Date().toISOString(),
          note:"This checks URL format and Assembly publication rules. It cannot confirm that a provider is actively broadcasting or that a recording is playable."
        },history:row.history||[]}});
    } catch { return response.status(503).json({error:"broadcast_configuration_unavailable"}); }
  });

  router.put("/sittings/:sittingId/broadcast", async (request,response) => {
    if (!allowed(request,response,"broadcast:manage")) return;
    const params=z.object({sittingId:uuid}).safeParse(request.params);
    const body=z.object({
      liveUrl:z.string().trim().max(2048).optional().default(""),
      backupLiveUrl:z.string().trim().max(2048).optional().default(""),
      recordingUrl:z.string().trim().max(2048).optional().default(""),
      livePublished:z.boolean().default(false),
      recordingPublished:z.boolean().default(false)
    }).strict().safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_broadcast_configuration"});
    const live=safeBroadcastUrl(body.data.liveUrl), backup=safeBroadcastUrl(body.data.backupLiveUrl), recording=safeBroadcastUrl(body.data.recordingUrl);
    if(live===undefined||backup===undefined||recording===undefined)return response.status(400).json({error:"unsupported_video_url"});
    try {
      const sitting=await pool.query("SELECT id,status FROM sittings WHERE id=$1",[params.data.sittingId]);
      if(!sitting.rowCount)return response.status(404).json({error:"sitting_not_found"});
      if(body.data.livePublished&&(!live||sitting.rows[0].status!=="in_progress"))
        return response.status(409).json({error:"live_stream_requires_active_sitting_and_source"});
      if(body.data.livePublished){
        const readiness=await pool.query("SELECT checks FROM assembly_broadcast_readiness WHERE sitting_id=$1",[params.data.sittingId]);
        const checks=readiness.rows[0]?.checks||{};
        const required=7;
        const missing=Array.from({length:required},(_,index)=>String(index)).filter(key=>checks[key]!==true);
        if(missing.length)return response.status(409).json({error:"broadcast_readiness_incomplete",missingChecks:missing});
        const rehearsal=await pool.query("SELECT rehearsal_outcome FROM assembly_broadcast_readiness WHERE sitting_id=$1",[params.data.sittingId]);
        if(rehearsal.rows[0]?.rehearsal_outcome!=="passed")return response.status(409).json({error:"broadcast_rehearsal_not_passed"});
        const roster=await pool.query("SELECT count(*)::int AS count,count(acknowledged_at)::int AS acknowledged FROM assembly_broadcast_duty_roster WHERE sitting_id=$1",[params.data.sittingId]);
        if(Number(roster.rows[0]?.count||0)!==3)return response.status(409).json({error:"broadcast_roster_incomplete"});
        if(Number(roster.rows[0]?.acknowledged||0)!==3)return response.status(409).json({error:"broadcast_operator_acknowledgements_incomplete"});
      }
      if(body.data.recordingPublished&&(!recording||sitting.rows[0].status!=="concluded"))
        return response.status(409).json({error:"recording_requires_concluded_sitting_and_source"});
      if(body.data.recordingPublished){
        const readiness=await pool.query("SELECT checks FROM assembly_broadcast_readiness WHERE sitting_id=$1",[params.data.sittingId]);
        const checks=readiness.rows[0]?.checks||{};
        if(checks["7"]!==true)return response.status(409).json({error:"recording_verification_required"});
      }
      const previous=await pool.query("SELECT live_url,backup_live_url,active_live_source,recording_url,live_published,recording_published FROM assembly_broadcast_sources WHERE sitting_id=$1",[params.data.sittingId]);
      const before=previous.rows[0]||{};
      const livePublished=body.data.livePublished&&sitting.rows[0].status==="in_progress";
      const saved=await pool.query(`INSERT INTO assembly_broadcast_sources
        (sitting_id,live_url,backup_live_url,recording_url,live_published,recording_published,updated_by)
        VALUES($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT(sitting_id) DO UPDATE SET live_url=EXCLUDED.live_url,backup_live_url=EXCLUDED.backup_live_url,recording_url=EXCLUDED.recording_url,
          live_published=EXCLUDED.live_published,recording_published=EXCLUDED.recording_published,
          updated_by=EXCLUDED.updated_by,updated_at=now()
        RETURNING sitting_id,live_url,backup_live_url,active_live_source,recording_url,live_published,recording_published,updated_at`,
        [params.data.sittingId,live?.sourceUrl||null,backup?.sourceUrl||null,recording?.sourceUrl||null,livePublished,body.data.recordingPublished,request.auth.user_id]);
      await audit(pool,request.auth.user_id,"assembly_broadcast_source_updated","sitting",params.data.sittingId,
        {live_published:livePublished,recording_published:body.data.recordingPublished,
         live_provider:live?.provider||null,recording_provider:recording?.provider||null});
      const events=[];
      if((before.live_url||null)!==(live?.sourceUrl||null))events.push(["live_source_changed",{provider:live?.provider||null}]);
      if((before.backup_live_url||null)!==(backup?.sourceUrl||null))events.push(["configuration_checked",{action:"backup_source_changed",provider:backup?.provider||null}]);
      if((before.recording_url||null)!==(recording?.sourceUrl||null))events.push(["recording_source_changed",{provider:recording?.provider||null}]);
      if(!!before.live_published!==!!livePublished)events.push([livePublished?"live_published":"live_unpublished",{}]);
      if(!!before.recording_published!==!!body.data.recordingPublished)events.push([body.data.recordingPublished?"recording_published":"recording_unpublished",{}]);
      if(!events.length)events.push(["configuration_checked",{live_source_valid:!!live,recording_source_valid:!!recording}]);
      for(const [eventType,details] of events)await pool.query(
        "INSERT INTO assembly_broadcast_events (sitting_id,actor_user_id,event_type,details) VALUES ($1,$2,$3,$4::jsonb)",
        [params.data.sittingId,request.auth.user_id,eventType,JSON.stringify(details)]
      );
      const row=saved.rows[0];
      const activeLiveSource=row.active_live_source==="backup"?"backup":"primary";
      const activeLive=activeLiveSource==="backup"?backup:live;
      return response.json({broadcast:{sittingId:row.sitting_id,liveUrl:row.live_url||"",backupLiveUrl:row.backup_live_url||"",activeLiveSource,recordingUrl:row.recording_url||"",
        liveEmbedUrl:activeLive?.embedUrl||"",primaryLiveEmbedUrl:live?.embedUrl||"",backupLiveEmbedUrl:backup?.embedUrl||"",recordingEmbedUrl:recording?.embedUrl||"",livePublished:row.live_published,recordingPublished:row.recording_published,updatedAt:row.updated_at,
        diagnostics:{configuration:"configured",liveSource:live?"valid":"missing_or_invalid",backupSource:backup?"valid":"missing_or_invalid",activeLiveSource,recordingSource:recording?"valid":"missing_or_invalid",
          livePublication:row.live_published?"published":"not_published",recordingPublication:row.recording_published?"published":"not_published",
          checkedAt:new Date().toISOString(),note:"URL and publication rules checked; provider playback is not independently verified."}}});
    } catch { return response.status(503).json({error:"broadcast_configuration_update_unavailable"}); }
  });


  
  router.post("/sittings/:sittingId/broadcast/failover",async(request,response)=>{
    if(!allowed(request,response,"broadcast:manage"))return;
    const params=z.object({sittingId:uuid}).safeParse(request.params);
    const body=z.object({action:z.enum(["activate_backup","restore_primary"]),reason:z.string().trim().min(10).max(1000)}).strict().safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_broadcast_failover"});
    let client;
    try{
      client=await pool.connect();
      await client.query("BEGIN");
      const result=await client.query("SELECT s.status,s.title AS sitting_title,b.live_url,b.backup_live_url,b.active_live_source,b.live_published FROM sittings s LEFT JOIN assembly_broadcast_sources b ON b.sitting_id=s.id WHERE s.id=$1 FOR UPDATE OF s",[params.data.sittingId]);
      if(!result.rowCount){await client.query("ROLLBACK");return response.status(404).json({error:"sitting_not_found"});}
      const row=result.rows[0];
      if(row.status!=="in_progress"||!row.live_published){await client.query("ROLLBACK");return response.status(409).json({error:"live_broadcast_not_active"});}
      const target=body.data.action==="activate_backup"?"backup":"primary";
      const source=safeBroadcastUrl(target==="backup"?row.backup_live_url:row.live_url);
      if(!source){await client.query("ROLLBACK");return response.status(409).json({error:target==="backup"?"backup_live_source_unavailable":"primary_live_source_unavailable"});}
      const current=row.active_live_source==="backup"?"backup":"primary";
      if(current===target){await client.query("ROLLBACK");return response.status(409).json({error:"requested_live_source_already_active"});}
      await client.query("UPDATE assembly_broadcast_sources SET active_live_source=$2,updated_by=$3,updated_at=now() WHERE sitting_id=$1",[params.data.sittingId,target,request.auth.user_id]);
      if(target==="backup"){
        await client.query("INSERT INTO assembly_broadcast_incidents(sitting_id,actor_user_id,severity,category,summary,details,escalated_at) VALUES($1,$2,'critical','stream_continuity','Primary stream interrupted; backup stream activated',$3,now())",[params.data.sittingId,request.auth.user_id,body.data.reason]);
        await client.query("INSERT INTO user_notifications (user_id,category,title,message,href) SELECT id,'broadcast_incident',$1,$2,'Assembly Operations' FROM users WHERE role=ANY($3::text[]) AND status='active'",["CRITICAL broadcast failover · "+row.sitting_title,"The primary Assembly stream was interrupted. The backup stream has been activated. "+body.data.reason.slice(0,350),["clerk","secretariat"]]);
      }else{
        await client.query("UPDATE assembly_broadcast_incidents SET status='resolved',resolved_at=now(),resolved_by=$2,corrective_action=$3 WHERE sitting_id=$1 AND category='stream_continuity' AND status='open'",[params.data.sittingId,request.auth.user_id,body.data.reason]);
      }
      await audit(client,request.auth.user_id,"assembly_broadcast_failover_switched","sitting",params.data.sittingId,{from:current,to:target,reason:body.data.reason});
      await client.query("INSERT INTO assembly_broadcast_events(sitting_id,actor_user_id,event_type,details) VALUES($1,$2,'configuration_checked',$3::jsonb)",[params.data.sittingId,request.auth.user_id,JSON.stringify({action:"live_source_failover",from:current,to:target,reason:body.data.reason})]);
      await client.query("COMMIT");
      return response.json({failover:{activeLiveSource:target,provider:source.provider,embedUrl:source.embedUrl,switchedAt:new Date().toISOString()}});
    }catch{
      if(client)try{await client.query("ROLLBACK");}catch{}
      return response.status(503).json({error:"broadcast_failover_unavailable"});
    }finally{client?.release();}
  });

  // Per-sitting operational readiness checklist, restricted to broadcast operators.
  const broadcastChecklistItems = ["Network connection tested","Camera framing and focus checked","Microphones and audio levels tested","Public display and chamber view checked","Stream privacy and permissions reviewed","Recording destination confirmed","Clerk, Secretariat and technical roles assigned","Recording reviewed and playback verified"];
  router.get("/sittings/:sittingId/broadcast-readiness",async(request,response)=>{
    if(!allowed(request,response,"broadcast:manage"))return;
    const params=z.object({sittingId:uuid}).safeParse(request.params);
    if(!params.success)return response.status(400).json({error:"invalid_sitting_id"});
    try{
      const sitting=await pool.query("SELECT id,title,status FROM sittings WHERE id=$1",[params.data.sittingId]);
      if(!sitting.rowCount)return response.status(404).json({error:"sitting_not_found"});
      const saved=await pool.query("SELECT checks,updated_at,updated_by,rehearsal_outcome,rehearsal_notes,rehearsed_at FROM assembly_broadcast_readiness WHERE sitting_id=$1",[params.data.sittingId]);
      const checks=saved.rows[0]?.checks||{};
      return response.json({readiness:{sittingId:params.data.sittingId,title:sitting.rows[0].title,status:sitting.rows[0].status,items:broadcastChecklistItems.map((label,index)=>({id:String(index),label,checked:!!checks[String(index)]})),updatedAt:saved.rows[0]?.updated_at||null,complete:broadcastChecklistItems.every((_,index)=>!!checks[String(index)]),rehearsal:{outcome:saved.rows[0]?.rehearsal_outcome||null,notes:saved.rows[0]?.rehearsal_notes||"",at:saved.rows[0]?.rehearsed_at||null}}});
    }catch{return response.status(503).json({error:"broadcast_readiness_unavailable"});}
  });
  router.put("/sittings/:sittingId/broadcast-readiness",async(request,response)=>{
    if(!allowed(request,response,"broadcast:manage"))return;
    const params=z.object({sittingId:uuid}).safeParse(request.params);
    const body=z.object({checks:z.record(z.string(),z.boolean())}).strict().safeParse(request.body);
    if(!params.success||!body.success||Object.keys(body.data.checks).some(key=>!/^\d$/.test(key)||Number(key)>=broadcastChecklistItems.length))return response.status(400).json({error:"invalid_readiness_checklist"});
    try{
      const sitting=await pool.query("SELECT id FROM sittings WHERE id=$1",[params.data.sittingId]);
      if(!sitting.rowCount)return response.status(404).json({error:"sitting_not_found"});
      const saved=await pool.query(`INSERT INTO assembly_broadcast_readiness(sitting_id,checks,updated_by) VALUES($1,$2::jsonb,$3)
        ON CONFLICT(sitting_id) DO UPDATE SET checks=EXCLUDED.checks,updated_by=EXCLUDED.updated_by,updated_at=now()
        RETURNING checks,updated_at`,[params.data.sittingId,JSON.stringify(body.data.checks),request.auth.user_id]);
      await audit(pool,request.auth.user_id,"assembly_broadcast_readiness_updated","sitting",params.data.sittingId,{completed:broadcastChecklistItems.filter((_,index)=>!!body.data.checks[String(index)]).length,total:broadcastChecklistItems.length});
      const checks=saved.rows[0].checks||{};
      return response.json({readiness:{sittingId:params.data.sittingId,items:broadcastChecklistItems.map((label,index)=>({id:String(index),label,checked:!!checks[String(index)]})),updatedAt:saved.rows[0].updated_at,complete:broadcastChecklistItems.every((_,index)=>!!checks[String(index)])}});
    }catch{return response.status(503).json({error:"broadcast_readiness_update_unavailable"});}
  });

  router.post("/sittings/:sittingId/broadcast-rehearsal",async(request,response)=>{
    if(!allowed(request,response,"broadcast:manage"))return;
    const params=z.object({sittingId:uuid}).safeParse(request.params);
    const body=z.object({outcome:z.enum(["passed","needs_follow_up"]),notes:z.string().trim().min(5).max(2000)}).strict().safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_broadcast_rehearsal"});
    try{
      const sitting=await pool.query("SELECT id FROM sittings WHERE id=$1",[params.data.sittingId]);
      if(!sitting.rowCount)return response.status(404).json({error:"sitting_not_found"});
      const saved=await pool.query(`INSERT INTO assembly_broadcast_readiness(sitting_id,rehearsal_outcome,rehearsal_notes,rehearsed_by,rehearsed_at)
        VALUES($1,$2,$3,$4,now()) ON CONFLICT(sitting_id) DO UPDATE SET rehearsal_outcome=EXCLUDED.rehearsal_outcome,
        rehearsal_notes=EXCLUDED.rehearsal_notes,rehearsed_by=EXCLUDED.rehearsed_by,rehearsed_at=now()
        RETURNING rehearsal_outcome,rehearsal_notes,rehearsed_at`,[params.data.sittingId,body.data.outcome,body.data.notes,request.auth.user_id]);
      await audit(pool,request.auth.user_id,"assembly_broadcast_rehearsal_recorded","sitting",params.data.sittingId,{outcome:body.data.outcome});
      return response.json({rehearsal:{outcome:saved.rows[0].rehearsal_outcome,notes:saved.rows[0].rehearsal_notes,at:saved.rows[0].rehearsed_at}});
    }catch{return response.status(503).json({error:"broadcast_rehearsal_unavailable"});}
  });

  // Private incident register for broadcast operators; never exposed through public Assembly feeds.
  router.get("/sittings/:sittingId/broadcast-incidents",async(request,response)=>{
    if(!allowed(request,response,"broadcast:manage"))return;
    const params=z.object({sittingId:uuid}).safeParse(request.params);
    if(!params.success)return response.status(400).json({error:"invalid_sitting_id"});
    try{
      const sitting=await pool.query("SELECT id FROM sittings WHERE id=$1",[params.data.sittingId]);
      if(!sitting.rowCount)return response.status(404).json({error:"sitting_not_found"});
      const result=await pool.query(`SELECT i.id,i.severity,i.category,i.summary,i.details,i.status,i.corrective_action,
        i.opened_at,i.resolved_at,i.acknowledged_at,i.escalated_at,
        opened.full_name AS opened_by_name,resolved.full_name AS resolved_by_name,acknowledged.full_name AS acknowledged_by_name,
        COALESCE((SELECT json_agg(json_build_object('id',u.id,'update_type',u.update_type,'note',u.note,'created_at',u.created_at,'actor_name',operator.full_name) ORDER BY u.created_at ASC)
          FROM assembly_broadcast_incident_updates u LEFT JOIN users operator ON operator.id=u.actor_user_id WHERE u.incident_id=i.id),'[]'::json) AS updates
        FROM assembly_broadcast_incidents i
        LEFT JOIN users opened ON opened.id=i.actor_user_id
        LEFT JOIN users resolved ON resolved.id=i.resolved_by
        LEFT JOIN users acknowledged ON acknowledged.id=i.acknowledged_by
        WHERE i.sitting_id=$1 ORDER BY CASE i.status WHEN 'open' THEN 0 ELSE 1 END,i.opened_at DESC
        LIMIT 100`,[params.data.sittingId]);
      return response.json({incidents:result.rows});
    }catch{return response.status(503).json({error:"broadcast_incidents_unavailable"});}
  });

  router.post("/sittings/:sittingId/broadcast-incidents",async(request,response)=>{
    if(!allowed(request,response,"broadcast:manage"))return;
    const params=z.object({sittingId:uuid}).safeParse(request.params);
    const body=z.object({
      severity:z.enum(["low","medium","high","critical"]),
      category:z.string().trim().min(2).max(80),
      summary:z.string().trim().min(5).max(200),
      details:z.string().trim().min(10).max(3000)
    }).strict().safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_broadcast_incident"});
    try{
      const sitting=await pool.query("SELECT id,title FROM sittings WHERE id=$1",[params.data.sittingId]);
      if(!sitting.rowCount)return response.status(404).json({error:"sitting_not_found"});
      const saved=await pool.query(`INSERT INTO assembly_broadcast_incidents
        (sitting_id,actor_user_id,severity,category,summary,details,escalated_at)
        VALUES($1,$2,$3,$4,$5,$6,CASE WHEN $3='critical' THEN now() ELSE NULL END)
        RETURNING id,severity,category,summary,details,status,opened_at,escalated_at`,
        [params.data.sittingId,request.auth.user_id,body.data.severity,body.data.category,body.data.summary,body.data.details]);
      if(body.data.severity==="critical"){
        await pool.query(`INSERT INTO user_notifications (user_id,category,title,message,href)
          SELECT id,'broadcast_incident',$1,$2,'Assembly Operations'
          FROM users WHERE role=ANY($3::text[]) AND status='active'`,
          ["CRITICAL broadcast incident · "+sitting.rows[0].title,body.data.summary+" — "+body.data.category+" incident requires immediate operator attention.",["clerk","secretariat"]]);
      }
      await audit(pool,request.auth.user_id,"assembly_broadcast_incident_opened","assembly_broadcast_incident",saved.rows[0].id,{sitting_id:params.data.sittingId,severity:body.data.severity,category:body.data.category,escalated:body.data.severity==="critical"});
      return response.status(201).json({incident:{...saved.rows[0],updates:[]}});
    }catch{return response.status(503).json({error:"broadcast_incident_create_unavailable"});}
  });


  router.patch("/sittings/:sittingId/broadcast-incidents/:incidentId/acknowledge",async(request,response)=>{
    if(!allowed(request,response,"broadcast:manage"))return;
    const params=z.object({sittingId:uuid,incidentId:uuid}).safeParse(request.params);
    const body=z.object({note:z.string().trim().min(5).max(1000)}).strict().safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_broadcast_incident_acknowledgement"});
    try{
      const result=await pool.query(`UPDATE assembly_broadcast_incidents
        SET acknowledged_at=now(),acknowledged_by=$3
        WHERE id=$1 AND sitting_id=$2 AND status='open' AND acknowledged_at IS NULL
        RETURNING id,acknowledged_at`,[params.data.incidentId,params.data.sittingId,request.auth.user_id]);
      if(!result.rowCount)return response.status(409).json({error:"broadcast_incident_already_acknowledged_or_closed"});
      await pool.query("INSERT INTO assembly_broadcast_incident_updates (incident_id,actor_user_id,update_type,note) VALUES ($1,$2,'acknowledged',$3)",[params.data.incidentId,request.auth.user_id,body.data.note]);
      await audit(pool,request.auth.user_id,"assembly_broadcast_incident_acknowledged","assembly_broadcast_incident",params.data.incidentId,{sitting_id:params.data.sittingId});
      return response.json({acknowledgement:{at:result.rows[0].acknowledged_at,by:request.auth.user_id}});
    }catch{return response.status(503).json({error:"broadcast_incident_acknowledgement_unavailable"});}
  });

  router.post("/sittings/:sittingId/broadcast-incidents/:incidentId/updates",async(request,response)=>{
    if(!allowed(request,response,"broadcast:manage"))return;
    const params=z.object({sittingId:uuid,incidentId:uuid}).safeParse(request.params);
    const body=z.object({note:z.string().trim().min(5).max(2000)}).strict().safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_broadcast_incident_update"});
    try{
      const incident=await pool.query("SELECT id FROM assembly_broadcast_incidents WHERE id=$1 AND sitting_id=$2 AND status='open'",[params.data.incidentId,params.data.sittingId]);
      if(!incident.rowCount)return response.status(404).json({error:"open_broadcast_incident_not_found"});
      const saved=await pool.query("INSERT INTO assembly_broadcast_incident_updates (incident_id,actor_user_id,update_type,note) VALUES ($1,$2,'follow_up',$3) RETURNING id,update_type,note,created_at",[params.data.incidentId,request.auth.user_id,body.data.note]);
      await audit(pool,request.auth.user_id,"assembly_broadcast_incident_follow_up_added","assembly_broadcast_incident",params.data.incidentId,{sitting_id:params.data.sittingId});
      return response.status(201).json({update:{...saved.rows[0],actor_name:request.auth.full_name||"Operator"}});
    }catch{return response.status(503).json({error:"broadcast_incident_update_unavailable"});}
  });

  router.patch("/sittings/:sittingId/broadcast-incidents/:incidentId/resolve",async(request,response)=>{
    if(!allowed(request,response,"broadcast:manage"))return;
    const params=z.object({sittingId:uuid,incidentId:uuid}).safeParse(request.params);
    const body=z.object({correctiveAction:z.string().trim().min(5).max(2000)}).strict().safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_broadcast_incident_resolution"});
    try{
      const result=await pool.query(`UPDATE assembly_broadcast_incidents
        SET status='resolved',corrective_action=$3,resolved_at=now(),resolved_by=$4
        WHERE id=$1 AND sitting_id=$2 AND status='open'
        RETURNING id,status,corrective_action,resolved_at`,
        [params.data.incidentId,params.data.sittingId,body.data.correctiveAction,request.auth.user_id]);
      if(!result.rowCount)return response.status(404).json({error:"open_broadcast_incident_not_found"});
      await pool.query("INSERT INTO assembly_broadcast_incident_updates (incident_id,actor_user_id,update_type,note) VALUES ($1,$2,'resolved',$3)",[params.data.incidentId,request.auth.user_id,body.data.correctiveAction]);
      await audit(pool,request.auth.user_id,"assembly_broadcast_incident_resolved","assembly_broadcast_incident",params.data.incidentId,{sitting_id:params.data.sittingId});
      return response.json({incident:result.rows[0]});
    }catch{return response.status(503).json({error:"broadcast_incident_resolution_unavailable"});}
  });


  // Sitting-specific broadcast duty roster. Only active Clerk/Secretariat accounts may be assigned.
  router.get("/sittings/:sittingId/broadcast-roster",async(request,response)=>{
    if(!allowed(request,response,"broadcast:manage"))return;
    const params=z.object({sittingId:uuid}).safeParse(request.params);
    if(!params.success)return response.status(400).json({error:"invalid_sitting_id"});
    try{
      const sitting=await pool.query("SELECT id,title,status FROM sittings WHERE id=$1",[params.data.sittingId]);
      if(!sitting.rowCount)return response.status(404).json({error:"sitting_not_found"});
      const [operators,assignments,handovers]=await Promise.all([
        pool.query("SELECT id,full_name,role FROM users WHERE status='active' AND role IN ('clerk','secretariat') ORDER BY role,full_name"),
        pool.query("SELECT r.duty_role,r.user_id,u.full_name,u.role,r.assigned_at,r.notes,r.acknowledged_at,r.acknowledgement_note FROM assembly_broadcast_duty_roster r JOIN users u ON u.id=r.user_id WHERE r.sitting_id=$1 ORDER BY r.duty_role",[params.data.sittingId]),
        pool.query("SELECT h.duty_role,h.outgoing_user_id,old.full_name AS outgoing_name,h.incoming_user_id,new.full_name AS incoming_name,h.handover_note,h.handed_over_at FROM assembly_broadcast_duty_handovers h LEFT JOIN users old ON old.id=h.outgoing_user_id LEFT JOIN users new ON new.id=h.incoming_user_id WHERE h.sitting_id=$1 ORDER BY h.handed_over_at DESC LIMIT 20",[params.data.sittingId])
      ]);
      const rows=assignments.rows.map(row=>({...row,isCurrentUser:row.user_id===request.auth.user_id}));
      return response.json({roster:{sittingId:params.data.sittingId,title:sitting.rows[0].title,status:sitting.rows[0].status,operators:operators.rows,assignments:rows,handovers:handovers.rows,complete:["clerk","technical_operator","backup_operator"].every(slot=>rows.some(row=>row.duty_role===slot)),acknowledged:rows.length===3&&rows.every(row=>!!row.acknowledged_at)}});
    }catch{return response.status(503).json({error:"broadcast_roster_unavailable"});}
  });

  router.put("/sittings/:sittingId/broadcast-roster",async(request,response)=>{
    if(!allowed(request,response,"broadcast:manage"))return;
    const params=z.object({sittingId:uuid}).safeParse(request.params);
    const body=z.object({assignments:z.array(z.object({dutyRole:z.enum(["clerk","technical_operator","backup_operator"]),userId:uuid,notes:z.string().trim().max(500).optional().default("")}).strict()).length(3)}).strict().safeParse(request.body);
    if(!params.success||!body.success||new Set(body.data.assignments.map(item=>item.dutyRole)).size!==3||new Set(body.data.assignments.map(item=>item.userId)).size!==3)return response.status(400).json({error:"invalid_broadcast_roster"});
    let client;
    try{
      const sitting=await pool.query("SELECT id FROM sittings WHERE id=$1",[params.data.sittingId]);
      if(!sitting.rowCount)return response.status(404).json({error:"sitting_not_found"});
      const users=await pool.query("SELECT id,role FROM users WHERE id=ANY($1::uuid[]) AND status='active' AND role IN ('clerk','secretariat')",[body.data.assignments.map(item=>item.userId)]);
      if(users.rowCount!==3)return response.status(400).json({error:"broadcast_operator_unavailable"});
      const byId=new Map(users.rows.map(user=>[user.id,user]));
      if(body.data.assignments.some(item=>item.dutyRole==="clerk"&&byId.get(item.userId)?.role!=="clerk"))return response.status(400).json({error:"clerk_duty_requires_clerk_account"});
      client=await pool.connect();
      await client.query("BEGIN");
      await client.query("DELETE FROM assembly_broadcast_duty_roster WHERE sitting_id=$1",[params.data.sittingId]);
      for(const item of body.data.assignments){
        await client.query(`INSERT INTO assembly_broadcast_duty_roster(sitting_id,duty_role,user_id,assigned_by,notes)
          VALUES($1,$2,$3,$4,$5) ON CONFLICT(sitting_id,duty_role) DO UPDATE SET user_id=EXCLUDED.user_id,assigned_by=EXCLUDED.assigned_by,notes=EXCLUDED.notes,assigned_at=now()`,
          [params.data.sittingId,item.dutyRole,item.userId,request.auth.user_id,item.notes]);
      }
      await audit(client,request.auth.user_id,"assembly_broadcast_roster_updated","sitting",params.data.sittingId,{roles:body.data.assignments.map(item=>item.dutyRole)});
      await client.query("COMMIT");
      const saved=await pool.query("SELECT r.duty_role,r.user_id,u.full_name,u.role,r.assigned_at,r.notes FROM assembly_broadcast_duty_roster r JOIN users u ON u.id=r.user_id WHERE r.sitting_id=$1 ORDER BY r.duty_role",[params.data.sittingId]);
      return response.json({roster:{sittingId:params.data.sittingId,assignments:saved.rows,complete:saved.rows.length===3}});
    }catch{
      if(client)try{await client.query("ROLLBACK");}catch{}
      return response.status(503).json({error:"broadcast_roster_update_unavailable"});
    }finally{client?.release();}
  });


  router.post("/sittings/:sittingId/broadcast-roster/:dutyRole/acknowledge",async(request,response)=>{
    if(!allowed(request,response,"broadcast:manage"))return;
    const params=z.object({sittingId:uuid,dutyRole:z.enum(["clerk","technical_operator","backup_operator"])}).safeParse(request.params);
    const body=z.object({note:z.string().trim().max(500).optional().default("")}).strict().safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_duty_acknowledgement"});
    try{
      const result=await pool.query("UPDATE assembly_broadcast_duty_roster SET acknowledged_at=COALESCE(acknowledged_at,now()),acknowledgement_note=$4 WHERE sitting_id=$1 AND duty_role=$2 AND user_id=$3 RETURNING duty_role,user_id,acknowledged_at,acknowledgement_note",[params.data.sittingId,params.data.dutyRole,request.auth.user_id,body.data.note]);
      if(!result.rowCount)return response.status(403).json({error:"only_assigned_operator_can_acknowledge"});
      await audit(pool,request.auth.user_id,"assembly_broadcast_duty_acknowledged","sitting",params.data.sittingId,{duty_role:params.data.dutyRole});
      return response.json({acknowledgement:result.rows[0]});
    }catch{return response.status(503).json({error:"broadcast_duty_acknowledgement_unavailable"});}
  });

  router.post("/sittings/:sittingId/broadcast-roster/:dutyRole/handover",async(request,response)=>{
    if(!allowed(request,response,"broadcast:manage"))return;
    const params=z.object({sittingId:uuid,dutyRole:z.enum(["clerk","technical_operator","backup_operator"])}).safeParse(request.params);
    const body=z.object({replacementUserId:uuid,note:z.string().trim().min(5).max(1000)}).strict().safeParse(request.body);
    if(!params.success||!body.success)return response.status(400).json({error:"invalid_duty_handover"});
    let client;
    try{
      const current=await pool.query("SELECT user_id FROM assembly_broadcast_duty_roster WHERE sitting_id=$1 AND duty_role=$2",[params.data.sittingId,params.data.dutyRole]);
      if(!current.rowCount)return response.status(404).json({error:"broadcast_duty_assignment_not_found"});
      if(current.rows[0].user_id!==request.auth.user_id)return response.status(403).json({error:"only_assigned_operator_can_handover"});
      if(body.data.replacementUserId===request.auth.user_id)return response.status(400).json({error:"replacement_must_be_another_operator"});
      const replacement=await pool.query("SELECT id,role FROM users WHERE id=$1 AND status='active' AND role IN ('clerk','secretariat')",[body.data.replacementUserId]);
      if(!replacement.rowCount)return response.status(400).json({error:"broadcast_operator_unavailable"});
      if(params.data.dutyRole==="clerk"&&replacement.rows[0].role!=="clerk")return response.status(400).json({error:"clerk_duty_requires_clerk_account"});
      client=await pool.connect();
      await client.query("BEGIN");
      const changed=await client.query("UPDATE assembly_broadcast_duty_roster SET user_id=$3,assigned_by=$4,assigned_at=now(),acknowledged_at=NULL,acknowledgement_note='' WHERE sitting_id=$1 AND duty_role=$2 AND user_id=$5 RETURNING duty_role",[params.data.sittingId,params.data.dutyRole,body.data.replacementUserId,request.auth.user_id,request.auth.user_id]);
      if(!changed.rowCount){await client.query("ROLLBACK");return response.status(409).json({error:"broadcast_duty_assignment_changed"});}
      await client.query("INSERT INTO assembly_broadcast_duty_handovers(sitting_id,duty_role,outgoing_user_id,incoming_user_id,initiated_by,handover_note) VALUES($1,$2,$3,$4,$5,$6)",[params.data.sittingId,params.data.dutyRole,request.auth.user_id,body.data.replacementUserId,request.auth.user_id,body.data.note]);
      await audit(client,request.auth.user_id,"assembly_broadcast_duty_handed_over","sitting",params.data.sittingId,{duty_role:params.data.dutyRole,replacement_user_id:body.data.replacementUserId});
      await client.query("COMMIT");
      return response.json({success:true,dutyRole:params.data.dutyRole,replacementUserId:body.data.replacementUserId,acknowledgementRequired:true});
    }catch{
      if(client)try{await client.query("ROLLBACK");}catch{}
      return response.status(503).json({error:"broadcast_duty_handover_unavailable"});
    }finally{client?.release();}
  });


  return router;
}
