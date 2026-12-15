import "dotenv/config";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import pg from "pg";
import { z } from "zod";
import { timingSafeEqual } from "node:crypto";
import { issueStakeholderDeadlineReminders } from "./reminders.js";
import { createAuthRouter } from "./auth.js";
import { configureBucketCors, presignObject } from "./storage.js";

const { Pool } = pg;
function publicVideoEmbed(value) {
  if (!value) return null;
  try {
    const url=new URL(value); if(url.protocol!=="https:")return null;
    const host=url.hostname.toLowerCase();
    if(["youtube.com","www.youtube.com","m.youtube.com","youtu.be","youtube-nocookie.com","www.youtube-nocookie.com"].includes(host)){
      const id=host==="youtu.be"?url.pathname.split("/").filter(Boolean)[0]||"":url.pathname==="/watch"?url.searchParams.get("v")||"":url.pathname.match(/^\/(?:live|embed|shorts)\/([^/?]+)/)?.[1]||"";
      return /^[A-Za-z0-9_-]{6,20}$/.test(id)?"https://www.youtube-nocookie.com/embed/"+id:null;
    }
    if(["vimeo.com","www.vimeo.com","player.vimeo.com"].includes(host)){
      const id=url.pathname.split("/").filter(Boolean).filter(part=>/^\d+$/.test(part)).pop();
      return id?"https://player.vimeo.com/video/"+id:null;
    }
  }catch{} return null;
}


const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: z.string().trim().optional().default(""),
  DATABASE_SSL: z.enum(["true", "false"]).default("false"),
  CORS_ORIGINS: z.string().default("http://localhost:5173"),
  AUTH_FINGERPRINT_SECRET: z.string().optional().default(""),
  ADMIN_BOOTSTRAP_TOKEN: z.string().optional().default(""),
  CRON_SECRET: z.string().optional().default("")
});

export function loadConfig(source = process.env) {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error("Invalid API environment configuration.");
  }

  const config = parsed.data;
  return {
    ...config,
    corsOrigins: config.CORS_ORIGINS.split(",").map((origin) => origin.trim()).filter(Boolean)
  };
}

export function createApp({ pool = null, corsOrigins = ["http://localhost:5173"], production = false, fingerprintSecret = "", bootstrapToken = "", guardianConsentEnrollmentEnabled = false, cronSecret = "" } = {}) {
  const app = express();

  app.disable("x-powered-by");
  app.use(helmet());
  app.use(cors({
    credentials: true,
    origin(origin, callback) {
      // Non-browser clients do not send Origin. Browser origins must be allowlisted.
      if (!origin || corsOrigins.includes(origin)) return callback(null, true);
      return callback(new Error("Origin not allowed"));
    }
  }));
  app.use(express.json({ limit: "100kb" }));

  app.set("trust proxy", 1);

  if (pool) {
    app.use("/auth", createAuthRouter({ pool, production, fingerprintSecret, bootstrapToken, guardianConsentEnrollmentEnabled }));
  }

  app.post("/internal/cron/stakeholder-reminders", async (request,response) => {
    const authorization=request.get("authorization")||"";
    const supplied=authorization.startsWith("Bearer ")?authorization.slice(7):"";
    if(!cronSecret||supplied.length!==cronSecret.length||!timingSafeEqual(Buffer.from(supplied),Buffer.from(cronSecret)))return response.status(404).json({error:"not_found"});
    if(!pool)return response.status(503).json({error:"database_unavailable"});
    try{return response.json({status:"ok",...await issueStakeholderDeadlineReminders(pool)});}catch{return response.status(503).json({error:"reminder_sweep_unavailable"});}
  });

  app.get("/health/live", (_request, response) => {
    response.status(200).json({ status: "ok", service: "sauti-yetu-api" });
  });


  app.get("/public/information", async (_request,response) => {
    if (!pool) return response.status(503).json({error:"public_information_unavailable"});
    try {
      const [sittings,agenda,voices,documents,stakeholderUpdates,resolutions]=await Promise.all([
        pool.query(
          `SELECT id,title,session_number,scheduled_at,venue,status
           FROM sittings
           WHERE status IN ('published','in_progress','concluded')
             AND scheduled_at >= now()-interval '90 days'
           ORDER BY scheduled_at ASC LIMIT 10`
        ),
        pool.query(
          `SELECT ai.id,ai.sitting_id,ai.item_number,ai.title,ai.estimated_minutes,
                  s.title AS sitting_title,s.scheduled_at
           FROM agenda_items ai JOIN sittings s ON s.id=ai.sitting_id
           WHERE ai.status='published' AND s.status IN ('published','in_progress','concluded')
             AND s.scheduled_at >= now()-interval '90 days'
           ORDER BY s.scheduled_at ASC,ai.item_number ASC LIMIT 100`
        ),
        pool.query(
          `SELECT id,theme,title,county,sub_county,ward,status,urgency,created_at
           FROM public_concern_summary ORDER BY created_at DESC LIMIT 10`
        ),
        pool.query(
          `SELECT d.id,d.title,d.document_type,d.byte_size,d.published_at,
                  s.title AS sitting_title
           FROM official_documents d LEFT JOIN sittings s ON s.id=d.sitting_id
           WHERE d.status='available' AND d.visibility='published'
           ORDER BY d.published_at DESC NULLS LAST LIMIT 10`
        ),
        pool.query(
          `SELECT su.id,su.status,su.public_summary,su.created_at,
                  sa.organisation,r.resolution_number,m.title AS motion_title
           FROM stakeholder_updates su
           JOIN stakeholder_assignments sa ON sa.id=su.assignment_id
           JOIN resolutions r ON r.id=sa.resolution_id
           JOIN motions m ON m.id=r.motion_id
           WHERE su.publication_status='published'
           ORDER BY su.reviewed_at DESC NULLS LAST,su.created_at DESC LIMIT 200`
        ),
        pool.query(
          `SELECT r.resolution_number,r.result,r.approved_at,
                  m.title AS motion_title,s.title AS sitting_title,
                  count(DISTINCT sa.id)::int AS assigned_actions,
                  count(DISTINCT sa.id) FILTER (WHERE latest.status='done')::int AS completed_actions,
                  count(DISTINCT sa.id) FILTER (
                    WHERE sa.due_at IS NOT NULL AND sa.due_at < now()
                      AND COALESCE(latest.status,'received') <> 'done'
                  )::int AS overdue_actions,
                  count(DISTINCT sa.id) FILTER (WHERE published.public_summary IS NOT NULL)::int AS published_updates
           FROM resolutions r
           JOIN motions m ON m.id=r.motion_id
           JOIN sittings s ON s.id=m.sitting_id
           LEFT JOIN stakeholder_assignments sa ON sa.resolution_id=r.id AND sa.revoked_at IS NULL
           LEFT JOIN LATERAL (
             SELECT status FROM stakeholder_updates
             WHERE assignment_id=sa.id ORDER BY created_at DESC LIMIT 1
           ) latest ON true
           LEFT JOIN LATERAL (
             SELECT public_summary FROM stakeholder_updates
             WHERE assignment_id=sa.id AND publication_status='published'
               AND public_summary IS NOT NULL
             ORDER BY reviewed_at DESC NULLS LAST,created_at DESC LIMIT 1
           ) published ON true
           WHERE r.status='sent' AND s.status IN ('published','in_progress','concluded')
           GROUP BY r.id,m.id,s.id
           ORDER BY r.approved_at DESC NULLS LAST,r.created_at DESC LIMIT 200`
        )
      ]);
      return response.json({sittings:sittings.rows,agenda:agenda.rows,voices:voices.rows,documents:documents.rows,stakeholderUpdates:stakeholderUpdates.rows,resolutions:resolutions.rows});
    } catch {
      return response.status(503).json({error:"public_information_unavailable"});
    }
  });


  // Read-only public Assembly feed. It exposes aggregate activity only; delegate identities and individual ballots stay private.
  app.get("/public/live-assembly", async (_request,response) => {
    if (!pool) return response.status(503).json({error:"live_assembly_unavailable"});
    try {
      const sittingResult=await pool.query(
        `SELECT id,title,session_number,scheduled_at,venue,status
         FROM sittings
         WHERE status IN ('published','in_progress','concluded')
           AND (status<>'concluded' OR scheduled_at>=now()-interval '30 days')
         ORDER BY CASE status WHEN 'in_progress' THEN 0 WHEN 'published' THEN 1 ELSE 2 END,
                  CASE WHEN status='published' THEN scheduled_at END ASC,
                  CASE WHEN status<>'published' THEN scheduled_at END DESC
         LIMIT 1`
      );
      const sitting=sittingResult.rows[0]||null;
      if(!sitting)return response.json({sitting:null,agenda:[],floor:null,divisions:[],proceedings:[],minutes:null,attendanceCount:0,broadcast:null});
      const broadcastResult=await pool.query("SELECT live_url,backup_live_url,active_live_source,recording_url,live_published,recording_published FROM assembly_broadcast_sources WHERE sitting_id=$1",[sitting.id]);
      const broadcastRow=broadcastResult.rows[0]||null;
      const activeLiveUrl=broadcastRow?.active_live_source==="backup"?broadcastRow.backup_live_url:broadcastRow?.live_url;
      const broadcast=sitting.status==="in_progress"&&broadcastRow?.live_published?{type:"live",embedUrl:publicVideoEmbed(activeLiveUrl),source: broadcastRow?.active_live_source==="backup"?"backup":"primary"}:sitting.status==="concluded"&&broadcastRow?.recording_published?{type:"recording",embedUrl:publicVideoEmbed(broadcastRow.recording_url)}:null;
      const [agendaResult,floorResult,divisionResult,proceedingsResult,minutesResult,attendanceResult]=await Promise.all([
        pool.query(
          `SELECT id,item_number,title,estimated_minutes,linked_motion_id
           FROM agenda_items WHERE sitting_id=$1 AND status='published'
           ORDER BY item_number`,[sitting.id]
        ),
        pool.query(
          `SELECT m.title AS motion_title,
             GREATEST(0,CEIL(dr.allocated_seconds-EXTRACT(EPOCH FROM (now()-dr.speaking_started_at))))::int AS seconds_remaining
           FROM debate_requests dr JOIN motions m ON m.id=dr.motion_id
           WHERE m.sitting_id=$1 AND dr.speaking_started_at IS NOT NULL
             AND dr.speaking_ended_at IS NULL
             AND now()<dr.speaking_started_at+(dr.allocated_seconds*interval '1 second')
           ORDER BY dr.speaking_started_at DESC LIMIT 1`,[sitting.id]
        ),
        pool.query(
          `SELECT m.id,m.title,m.vote_closed_at,
             count(v.id)::int AS votes_cast,
             count(v.id) FILTER (WHERE v.choice='yes')::int AS yes_count,
             count(v.id) FILTER (WHERE v.choice='no')::int AS no_count,
             count(v.id) FILTER (WHERE v.choice='abstain')::int AS abstain_count
           FROM motions m JOIN votes v ON v.motion_id=m.id
           WHERE m.sitting_id=$1 AND m.vote_closed_at IS NOT NULL
           GROUP BY m.id ORDER BY m.vote_closed_at DESC LIMIT 5`,[sitting.id]
        ),
        pool.query(
          `SELECT p.id,p.entry_type,p.content,p.created_at,m.title AS motion_title
           FROM assembly_proceedings p
           LEFT JOIN motions m ON m.id=p.motion_id
           WHERE p.sitting_id=$1 AND p.status='published'
           ORDER BY p.created_at DESC LIMIT 20`,[sitting.id]
        ),
        pool.query(
          `SELECT minutes_text,signer_name,signed_at,published_at
           FROM sitting_minutes WHERE sitting_id=$1 AND status='published' LIMIT 1`,[sitting.id]
        ),
        pool.query(
          `SELECT count(DISTINCT sa.user_id)::int AS count
           FROM sitting_attendance sa JOIN users u ON u.id=sa.user_id
           WHERE sa.sitting_id=$1 AND sa.left_at IS NULL AND u.role IN ('delegate','speaker')`,[sitting.id]
        )
      ]);
      const floor=floorResult.rows[0]||null;
      return response.json({
        sitting,
        agenda:agendaResult.rows,
        floor:floor?{motionTitle:floor.motion_title,secondsRemaining:Number(floor.seconds_remaining)}:null,
        divisions:divisionResult.rows.map(item=>({
          motionTitle:item.title,votesCast:Number(item.votes_cast),yesCount:Number(item.yes_count),
          noCount:Number(item.no_count),abstainCount:Number(item.abstain_count),closedAt:item.vote_closed_at
        })),
        proceedings:proceedingsResult.rows,
        minutes:minutesResult.rows[0]||null,
        attendanceCount:Number(attendanceResult.rows[0]?.count||0),
        broadcast:broadcast?.embedUrl?broadcast:null
      });
    } catch {
      return response.status(503).json({error:"live_assembly_unavailable"});
    }
  });


  app.get("/public/assembly-archive", async (_request,response) => {
    if(!pool)return response.status(503).json({error:"assembly_archive_unavailable"});
    try{
      const result=await pool.query(
        `SELECT s.id,s.title,s.session_number,s.scheduled_at,s.venue,
          minutes.minutes_text,minutes.signer_name,minutes.signed_at,minutes.published_at,
          (SELECT count(*)::int FROM assembly_proceedings p
           WHERE p.sitting_id=s.id AND p.status='published') AS published_proceedings_count,
          (SELECT count(DISTINCT m.id)::int FROM motions m
           WHERE m.sitting_id=s.id AND m.vote_closed_at IS NOT NULL) AS closed_divisions_count,
          CASE WHEN b.recording_published THEN b.recording_url ELSE NULL END AS published_recording_url
         FROM sittings s
         LEFT JOIN LATERAL (
           SELECT minutes_text,signer_name,signed_at,published_at
           FROM sitting_minutes WHERE sitting_id=s.id AND status='published'
           ORDER BY published_at DESC NULLS LAST LIMIT 1
         ) minutes ON true
         LEFT JOIN assembly_broadcast_sources b ON b.sitting_id=s.id
         WHERE s.status='concluded' AND s.scheduled_at>=now()-interval '5 years'
         ORDER BY s.scheduled_at DESC LIMIT 30`
      );
      return response.json({sittings:result.rows.map(row=>({...row,published_recording_url:publicVideoEmbed(row.published_recording_url)}))});
    }catch{return response.status(503).json({error:"assembly_archive_unavailable"});}
  });

  app.get("/public/consultations", async (_request,response) => {
    if(!pool)return response.status(503).json({error:"consultations_unavailable"});
    try{
      const result=await pool.query(
        `SELECT id,title,theme,description,opens_at,closes_at,questions,
          (opens_at<=now() AND closes_at>now()) AS is_open
         FROM consultations WHERE status='published' AND opens_at<=now() AND closes_at>now()
         ORDER BY closes_at ASC LIMIT 50`
      );
      return response.json({consultations:result.rows});
    }catch{return response.status(503).json({error:"consultations_unavailable"});}
  });

  app.get("/public/accountability-reports",async(_request,response)=>{
    if(!pool)return response.status(503).json({error:"public_reports_unavailable"});
    try{
      const result=await pool.query(`SELECT id,title,period_from,period_to,foreword,published_at,report_snapshot
        FROM accountability_report_archive
        WHERE publication_status='published'
        ORDER BY published_at DESC NULLS LAST,created_at DESC LIMIT 50`);
      return response.json({reports:result.rows});
    }catch{return response.status(503).json({error:"public_reports_unavailable"});}
  });

  app.get("/public/documents/:documentId/download", async (request,response) => {
    const parsed=z.string().uuid().safeParse(request.params.documentId);
    if (!parsed.success) return response.status(400).json({error:"invalid_document_id"});
    if (!pool) return response.status(503).json({error:"public_document_unavailable"});
    try {
      const result=await pool.query(
        "SELECT id,object_key,title,original_filename FROM official_documents WHERE id=$1 AND status='available' AND visibility='published'",
        [parsed.data]
      );
      if (!result.rowCount) return response.status(404).json({error:"public_document_not_found"});
      const signed=presignObject({method:"GET",objectKey:result.rows[0].object_key,expiresIn:300});
      return response.json({download:{url:signed.url,expiresAt:signed.expiresAt},document:{id:result.rows[0].id,title:result.rows[0].title,fileName:result.rows[0].title+".pdf"}});
    } catch {
      return response.status(503).json({error:"public_document_unavailable"});
    }
  });

  app.get("/health/ready", async (_request, response) => {
    if (!pool) {
      return response.status(503).json({ status: "not_ready", reason: "database_not_configured" });
    }

    try {
      await pool.query("SELECT 1");
      return response.status(200).json({ status: "ready", database: "connected" });
    } catch {
      return response.status(503).json({ status: "not_ready", reason: "database_unavailable" });
    }
  });

  app.use((_request, response) => {
    response.status(404).json({ error: "not_found" });
  });

  app.use((error, _request, response, _next) => {
    if (error?.message === "Origin not allowed") {
      return response.status(403).json({ error: "origin_not_allowed" });
    }
    if (error instanceof SyntaxError && "body" in error) {
      return response.status(400).json({ error: "invalid_json" });
    }
    return response.status(500).json({ error: "internal_server_error" });
  });

  return app;
}

export function createPool(config) {
  if (!config.DATABASE_URL) return null;
  return new Pool({
    connectionString: config.DATABASE_URL,
    ssl: config.DATABASE_SSL === "true" ? { rejectUnauthorized: true } : undefined,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000
  });
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const config = loadConfig();
  const pool = createPool(config);
  const app = createApp({ pool, corsOrigins: config.corsOrigins, production: config.NODE_ENV === "production", fingerprintSecret: config.AUTH_FINGERPRINT_SECRET, bootstrapToken: config.ADMIN_BOOTSTRAP_TOKEN, guardianConsentEnrollmentEnabled: process.env.GUARDIAN_CONSENT_ENROLLMENT_ENABLED === "true", cronSecret: config.CRON_SECRET });
  const storageOrigins=(process.env.STORAGE_CORS_ORIGINS||"").split(",").map(origin=>origin.trim()).filter(Boolean);
  if(storageOrigins.length){
    configureBucketCors(storageOrigins).then(()=>{
      process.stdout.write("Private document storage CORS configured.\
");
    }).catch(()=>{
      process.stderr.write("Private document storage CORS configuration failed; PDF browser uploads will remain unavailable until corrected.\
");
    });
  }
  const server = app.listen(config.PORT, () => {
    process.stdout.write(`Sauti Yetu API listening on port ${config.PORT}
`);
  });

  const shutdown = async () => {
    server.close();
    if (pool) await pool.end();
  };

  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
