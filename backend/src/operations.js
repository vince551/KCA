import express from "express";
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
    note: z.string().trim().max(500).optional().default("")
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
    comment: z.string().trim().min(3).max(4000)
  });
  const assignmentSchema = z.object({
    stakeholderId: uuid,
    organisation: z.string().trim().min(2).max(200)
  });

  async function audit(client, actor, action, type, id, metadata = {}) {
    await client.query(
      "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, metadata) VALUES ($1,$2,$3,$4,$5::jsonb)",
      [actor, action, type, id, JSON.stringify(metadata)]
    );
  }

  // Publicly visible contributions are de-identified. Authors can also see their own submissions.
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
      return response.status(201).json({ voice: created.rows[0] });
    } catch {
      return response.status(503).json({ error: "voice_submission_unavailable" });
    }
  });

  router.get("/review/voices", async (request, response) => {
    if (!allowed(request, response, "concerns:triage")) return;
    try {
      const result = await pool.query(
        `SELECT id, theme, title, description, county, sub_county, ward, status, urgency,
                is_public, source_forum, created_at, updated_at
         FROM concerns
         WHERE status <> 'referred_to_safeguarding' AND theme <> 'protection'
         ORDER BY CASE status WHEN 'submitted' THEN 0 WHEN 'under_review' THEN 1 WHEN 'escalated' THEN 2 ELSE 3 END,
                  created_at ASC
         LIMIT 100`
      );
      return response.json({ voices: result.rows });
    } catch {
      return response.status(503).json({ error: "voice_review_queue_unavailable" });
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
      return response.json({ referrals: result.rows });
    } catch {
      return response.status(503).json({ error: "safeguarding_queue_unavailable" });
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
        `UPDATE concerns SET status=$1, is_public=$2, urgency=CASE WHEN $1='escalated' THEN 'urgent' ELSE urgency END,
           moderation_note=NULLIF($3,''), assigned_coordinator=$4, updated_at=now()
         WHERE id=$5 AND status <> 'referred_to_safeguarding'
         RETURNING id, status, is_public, updated_at`,
        [body.data.status, body.data.publish && body.data.status !== "referred_to_safeguarding",
          body.data.note, request.auth.user_id, params.data.voiceId]
      );
      if (!updated.rowCount) {
        await client.query("ROLLBACK");
        return response.status(404).json({ error: "voice_not_found_or_restricted" });
      }
      await audit(client, request.auth.user_id, "child_voice_triaged", "concern", params.data.voiceId,
        { status: body.data.status, published: updated.rows[0].is_public, note: body.data.note || null });
      await client.query("COMMIT");
      return response.json({ voice: updated.rows[0] });
    } catch {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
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

  router.patch("/sittings/:sittingId/status", async (request, response) => {
    if (!allowed(request, response, "sittings:manage")) return;
    const params = z.object({ sittingId: uuid }).safeParse(request.params);
    const body = z.object({ status: z.enum(["published","in_progress","concluded","cancelled"]) }).safeParse(request.body);
    if (!params.success || !body.success) return response.status(400).json({ error: "invalid_sitting_status" });
    try {
      const result = await pool.query(
        `UPDATE sittings SET status=$1, published_at=CASE WHEN $1='published' AND published_at IS NULL THEN now() ELSE published_at END,
          concluded_at=CASE WHEN $1='concluded' THEN now() ELSE concluded_at END, updated_at=now()
         WHERE id=$2 RETURNING id,status`,
        [body.data.status, params.data.sittingId]
      );
      if (!result.rowCount) return response.status(404).json({ error: "sitting_not_found" });
      await pool.query(
        "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, metadata) VALUES ($1,'assembly_sitting_status_changed','sitting',$2,$3::jsonb)",
        [request.auth.user_id, params.data.sittingId, JSON.stringify({ status: body.data.status })]
      );
      return response.json({ sitting: result.rows[0] });
    } catch {
      return response.status(503).json({ error: "sitting_update_unavailable" });
    }
  });

  router.get("/motions", async (request, response) => {
    if (!allowed(request, response, "motions:read")) return;
    try {
      const result = await pool.query(
        `SELECT m.id,m.title,m.description,m.committee,m.status,m.created_at,s.title AS sitting_title,
          count(v.id)::int AS votes_cast,
          count(v.id) FILTER (WHERE v.choice='yes')::int AS yes_count,
          count(v.id) FILTER (WHERE v.choice='no')::int AS no_count,
          count(v.id) FILTER (WHERE v.choice='abstain')::int AS abstain_count
         FROM motions m JOIN sittings s ON s.id=m.sitting_id
         LEFT JOIN votes v ON v.motion_id=m.id
         WHERE s.status <> 'draft'
         GROUP BY m.id,s.title ORDER BY m.created_at DESC LIMIT 100`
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

  router.patch("/motions/:motionId/status", async (request, response) => {
    if (!allowed(request, response, "motions:manage")) return;
    const params = z.object({ motionId: uuid }).safeParse(request.params);
    const body = z.object({ status: z.enum(["under_debate","committee_review","withdrawn"]) }).safeParse(request.body);
    if (!params.success || !body.success) return response.status(400).json({ error: "invalid_motion_status" });
    try {
      const result = await pool.query("UPDATE motions SET status=$1,updated_at=now() WHERE id=$2 RETURNING id,status",
        [body.data.status, params.data.motionId]);
      if (!result.rowCount) return response.status(404).json({ error: "motion_not_found" });
      await pool.query(
        "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, metadata) VALUES ($1,'assembly_motion_status_changed','motion',$2,$3::jsonb)",
        [request.auth.user_id, params.data.motionId, JSON.stringify({ status: body.data.status })]
      );
      return response.json({ motion: result.rows[0] });
    } catch {
      return response.status(503).json({ error: "motion_update_unavailable" });
    }
  });

  router.post("/motions/:motionId/votes", async (request, response) => {
    if (!allowed(request, response, "votes:cast")) return;
    const params = z.object({ motionId: uuid }).safeParse(request.params);
    const body = z.object({ choice: z.enum(["yes","no","abstain"]) }).safeParse(request.body);
    if (!params.success || !body.success) return response.status(400).json({ error: "invalid_vote" });
    let client;
    try {
      client = await pool.connect();
      await client.query("BEGIN");
      const motion = await client.query(
        `SELECT m.id,m.status,s.status AS sitting_status
         FROM motions m JOIN sittings s ON s.id=m.sitting_id
         WHERE m.id=$1 FOR UPDATE OF m,s`, [params.data.motionId]
      );
      if (!motion.rowCount || motion.rows[0].status !== "under_debate" || motion.rows[0].sitting_status !== "in_progress") {
        await client.query("ROLLBACK");
        return response.status(409).json({ error: "motion_not_open_for_voting" });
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
    } catch {
      if (client) { try { await client.query("ROLLBACK"); } catch {} }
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
    }).safeParse(request.body);
    if (!params.success || !body.success) return response.status(400).json({ error: "invalid_resolution" });
    try {
      const result = await pool.query(
        `INSERT INTO resolutions (motion_id,resolution_number,result,status,minutes_summary,approved_by,approved_at)
         VALUES ($1,$2,$3,'approved',NULLIF($4,''),$5,now())
         RETURNING id,motion_id,resolution_number,result,status,created_at`,
        [params.data.motionId,body.data.resolutionNumber,body.data.result,body.data.minutesSummary,request.auth.user_id]
      );
      await pool.query("UPDATE motions SET status=$1,closed_at=now(),updated_at=now() WHERE id=$2",
        [body.data.result === "passed" ? "adopted" : "rejected", params.data.motionId]);
      await pool.query(
        "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, metadata) VALUES ($1,'assembly_resolution_approved','resolution',$2,$3::jsonb)",
        [request.auth.user_id,result.rows[0].id,JSON.stringify({ motion_id:params.data.motionId,result:body.data.result })]
      );
      return response.status(201).json({ resolution: result.rows[0] });
    } catch (error) {
      if (error?.code === "23505") return response.status(409).json({ error: "resolution_already_exists_or_number_used" });
      return response.status(503).json({ error: "resolution_creation_unavailable" });
    }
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
        `INSERT INTO stakeholder_assignments (resolution_id,stakeholder_id,organisation,granted_by)
         VALUES ($1,$2,$3,$4)
         RETURNING id,resolution_id,stakeholder_id,organisation,granted_at`,
        [params.data.resolutionId,body.data.stakeholderId,body.data.organisation,request.auth.user_id]
      );
      await pool.query(
        "INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, metadata) VALUES ($1,'stakeholder_assignment_created','stakeholder_assignment',$2,$3::jsonb)",
        [request.auth.user_id,result.rows[0].id,JSON.stringify({ organisation:body.data.organisation })]
      );
      return response.status(201).json({ assignment: result.rows[0] });
    } catch (error) {
      if (error?.code === "23505") return response.status(409).json({ error: "stakeholder_already_assigned" });
      return response.status(503).json({ error: "assignment_creation_unavailable" });
    }
  });

  router.get("/stakeholder/assignments", async (request, response) => {
    if (!allowed(request, response, "stakeholder:assignments:read")) return;
    try {
      const result = await pool.query(
        `SELECT sa.id AS assignment_id,sa.organisation,r.resolution_number,r.result,
          r.status AS resolution_status,m.title AS motion_title,
          latest.status AS latest_update_status,latest.comment AS latest_update_comment,
          latest.created_at AS latest_update_at
         FROM stakeholder_assignments sa
         JOIN resolutions r ON r.id=sa.resolution_id
         JOIN motions m ON m.id=r.motion_id
         LEFT JOIN LATERAL (
           SELECT status,comment,created_at FROM stakeholder_updates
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
        `INSERT INTO stakeholder_updates (assignment_id,stakeholder_id,status,comment)
         VALUES ($1,$2,$3,$4) RETURNING id,status,comment,created_at`,
        [params.data.assignmentId,request.auth.user_id,body.data.status,body.data.comment]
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

  return router;
}
