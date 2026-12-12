# Sauti Yetu API

## Current implementation status

The API is deployed on Render and uses PostgreSQL on Neon. The React client is connected to the authentication and Assembly Operations APIs. The platform identity is MCCeAS — Mombasa County Children E-Assembly — with Sauti Yetu as its digital experience.

Implemented API capabilities include:
- Child and authorised-official sign-in, session restoration, secure logout, CSRF protection, self-service profile updates and current-credential-verified password/passphrase changes.
- Child self-registration for open participation; this does not grant delegate or voting privileges.
- Role-based access control, administrator account management, audited official-account provisioning, one-time credential recovery and first-administrator provisioning.
- Private voice submissions, coordinator triage, escalation and de-identified publication.
- A separate restricted safeguarding referral queue for protection-related contributions.
- Clerk-managed sittings, ordered agendas/order papers, motions, verified-delegate ballots, resolution recording, private official PDF storage and controlled publication, and stakeholder assignments.
- Stakeholder progress updates scoped to each assigned resolution.

The frontend now routes authenticated users to the operational workspace appropriate to their account role. Public pages expose the platform identity and approved-information pathway; private operations require sign-in.

This is an operational software implementation, not a declaration that the Assembly has adopted a particular standing order or safeguarding protocol. Before real child onboarding or official proceedings, complete the institution’s privacy and retention policies, approved safeguarding referral arrangements, incident response, accessibility review, independent security/privacy review and operational training. Do not use real children's personal information or safeguarding disclosures in development/testing. See the root README for platform scope and operating boundaries.

## Architecture decision

Use a separately deployed Node.js API (Express or Fastify) with PostgreSQL. Keep the existing Vite frontend as the client. Use parameterised SQL through a small repository/data-access layer; avoid exposing database credentials to Vite/browser code.

- Database: PostgreSQL 15+
- API: Node.js LTS, Express or Fastify
- Validation: Zod at every API boundary
- Passwords/passphrases: Argon2id, unique salt per credential
- Sessions: opaque random tokens; store only a cryptographic hash server-side; secure, HttpOnly, SameSite cookies
- File uploads: private object storage, random object keys, MIME/size validation, malware scanning where available
- Video: Jitsi integration only after server-side session/room authorisation
- PDFs: generated server-side from persisted sitting/vote/resolution records
- Deployment: API and database separate from the static frontend; HTTPS everywhere

No credentials, encryption keys, guardian phone numbers, or child records belong in source control, Vite environment variables, public buckets, or client-side storage.

## Data model

Migrations in `database/migrations/` are applied in numeric order. `0001_initial_schema.sql` creates the core model and restricted projections; `0002_auth_sessions.sql` adds hashed sessions, login-attempt records and timestamp triggers; `0003_audit_integrity.sql` makes audit rows append-only and cast votes immutable. They create:

| Area | Tables |
|---|---|
| Identity and consent | `users`, `guardian_consents` |
| Assembly operations | `sittings`, `sitting_attendance`, `motions`, `debate_requests`, `motion_amendments`, `votes` |
| Public participation | `concerns`, `concern_comments` |
| Accountability | `resolutions`, `stakeholder_assignments`, `stakeholder_updates` |
| Oversight | `audit_logs` |
| Restricted projections | `stakeholder_resolution_summary`, `public_concern_summary` |

Use UUIDs for externally exposed record identifiers. Foreign keys use restrictive deletion for official records so a user cannot silently erase an adopted motion, vote, consent decision, or resolution.

## Authentication and account lifecycle

### Implemented API authentication foundation

- `POST /auth/login` accepts an email/password for adult roles or a generated child login ID/passphrase for child roles. It verifies Argon2id hashes and allows only `active` accounts.
- `GET /auth/me` returns the authenticated user's UUID, display name and server-held role, and rotates the CSRF token for a restored session.
- `POST /auth/logout` revokes the current server-side session and requires the session-bound `X-CSRF-Token`.
- `GET /auth/coordinator/guardian-consents` lists up to 100 pending consent applications for coordinator/admin accounts only.
- `POST /auth/coordinator/guardian-consents/:consentId/review` accepts `approved` or `rejected`; decisions are transactional and append an audit event. Approval activates only `public_child` accounts. Delegate accounts stay pending.
- Successful login sets an opaque, HttpOnly session cookie. Only its SHA-256 digest is stored in `auth_sessions`; the CSRF token is also stored only as a digest. Browser requests use credentialed CORS.
- Sessions have an eight-hour absolute lifetime and a 30-minute idle timeout. Login attempts are counted by keyed account/network fingerprints; configure `AUTH_FINGERPRINT_SECRET` to a random secret of at least 32 characters in the API environment.
- Login failures use a generic response. Pending, suspended, and archived accounts cannot sign in.

This is an authentication and limited account-lifecycle foundation, not a complete production system. Password recovery, adult email verification and the wider Assembly API remain outstanding. Administrator account listing, status management, role management and audit-trail reading are implemented as development capabilities and still require full operational and security testing. Frontend login does not make the sample motions, votes, forums or records live. Do not enter real child records until the database migration, deployment configuration, privacy notice, safeguarding controls and operational procedures have been independently reviewed.

### Child and delegate accounts

1. Public child registration creates a `public_child` account in `active` status with the minimum fields currently required by the registration schema.
2. The API generates a random `SY-XXXXXXXX` login ID and stores only its SHA-256 digest in `child_login_id_hash`.
3. Store a passphrase hash generated with Argon2id. Never log, email, or retain the passphrase.
4. A public-child account grants open participation access only. It does not grant elected-delegate status, Assembly speaking privileges or voting rights.
5. A delegate upgrade must change the existing account's role only after an authorised process verifies the election/appointment and applicable safeguarding requirements. It must not create a duplicate account or reset credentials.
6. Guardian contact is not a required login identifier. Any consent or legal basis required for processing children's personal data must be handled through a separately reviewed safeguarding and privacy process; removing a guardian-phone field is not a determination that consent is never legally required.
7. Guardian-initiated recovery must use a separately verified process. Do not implement a weak “phone number only” reset.

Picture passphrases are an accessibility alternative to the same secret, not a second factor. Their mapping must be private and the server must verify the same secret hash; never reveal the selected sequence in logs or analytics.

### Adult accounts

Adults use a verified work email and Argon2id password hash. Stakeholder accounts remain pending until an administrator verifies organisation and authority documents. Role changes require explicit audit events.

### Sessions and abuse controls

- Generate high-entropy opaque session tokens; persist only token hashes.
- Rotate session IDs after login and privilege changes.
- Use Secure, HttpOnly, SameSite cookies, CSRF protection for cookie-authenticated mutations, short idle expiry, absolute expiry, and revocation on logout.
- Rate-limit login and recovery by account lookup digest and network fingerprint; use progressive delays and generic error messages to prevent account enumeration.
- Do not use localStorage for authentication tokens.
- Never trust a role supplied by the browser.

## Authorisation matrix

Enforce authorisation in API middleware and again in the service/data-access layer. Hiding a button in React is not access control.

| Role | Permitted scope |
|---|---|
| Public child | Public forums, own submissions, published public outcomes |
| Delegate | Public child scope plus assigned official sittings, attendance, debate requests and one vote per eligible motion |
| Speaker | Delegate scope plus presiding controls, speaker queue and debate approvals |
| Clerk | Sitting/order-paper/motion/official-record administration |
| Coordinator | Consent review, delegate verification, concern triage and authorised escalation |
| Stakeholder | Only resolutions explicitly assigned to that stakeholder; updates on those assignments |
| Admin | Account and configuration administration; sensitive child records remain need-to-know and audited |

A public child cannot enter the official hall or vote. A stakeholder cannot query users, guardian consent records, individual child profiles, or raw concerns. Stakeholder access is scoped by an active `stakeholder_assignments` row. The supplied SQL views are projections, not a replacement for per-request authorisation.

## Implemented role-authorisation foundation

`backend/src/authorization.js` is the server-side permission registry. It exposes `getPermissions(role)`, `hasPermission(role, permission)` and default-deny `requirePermission(permission)` middleware. Login and `GET /auth/me` return the server-calculated permission list; the browser uses it to filter navigation and protected workspace actions.

The current capability policy separates public participation from formal Assembly powers:

| Role | Current capability examples |
|---|---|
| Public child | Read public forums/proposals, submit proposals, read own profile |
| Delegate | Public child capabilities plus assigned Assembly access, motions, attendance, debate requests, eligible voting and records |
| Speaker | Delegate capabilities plus debate management and presiding controls |
| Clerk | Sitting, motion, attendance and official-record administration |
| Coordinator | Child-account review, delegate verification, concern triage and safeguarding referrals |
| Stakeholder | Read assigned action items and submit updates on those assignments |
| Admin | Account/role/configuration management and audit access; no automatic access to restricted child records |

Current coordinator/admin routes:
- `GET /auth/coordinator/delegates/candidates` — list active public-child accounts eligible for formal verification.
- `POST /auth/coordinator/delegates/:userId/verify` — promote an active public-child account to delegate with an election/appointment reference and audit record.
- `GET /auth/admin/accounts` — filtered account listing for authorised administrators.
- `PATCH /auth/admin/accounts/:userId/status` — suspend/reactivate an account with an audit record; the final active administrator cannot be suspended.
- `PATCH /auth/admin/accounts/:userId/role` — change an eligible account role with a reason and audit record. It rejects cross-family credential changes and blocks direct public-child-to-delegate/speaker promotion; delegate verification uses the coordinator route.
- `GET /auth/admin/summary` — return aggregate account totals, role counts and the eight newest audit events for the administrator overview. It does not expose child profile details.
- `GET /auth/admin/audit?q=&limit=` — read the newest audit events, optionally filtered by action or actor name/email. The limit is restricted to 1–100 events and access requires `audit:read`.

The registry is the policy source for new API modules. Each protected route must apply the relevant server middleware and enforce record-level ownership or assignment scope in its database query. Hiding a menu item is only a usability measure, never the security boundary. Operational endpoints for votes, sittings, stakeholder updates, delegate verification and admin management are not yet implemented; permissions listed for those future modules do not mean those workflows are live.

## Child safeguarding and privacy requirements

- Collect only fields needed for participation and eligibility. Make gender optional.
- Keep safeguarding disclosures out of public forums, ordinary comments, stakeholder views and general moderation queues. A dedicated restricted workflow must be designed with trained safeguarding personnel before collecting such disclosures.
- Public concerns must be moderated and explicitly published. Never publish a child's name, guardian contact, school-level identifying detail, or unredacted narrative by default.
- Stakeholders receive only the minimum information needed to act, normally a de-identified issue summary and geographic area.
- Encrypt guardian contact details and consent documents at rest with managed keys; keep keys outside the database and repository.
- Define retention, correction, withdrawal, deletion and legal-hold procedures before production.
- Audit sensitive reads as well as writes. Do not put passwords, passphrases, access tokens, full phone numbers, consent document contents, or unredacted child narratives in audit metadata.
- Provide a clear child-friendly privacy notice and accessible consent process.
- Review compliance with Kenya's Data Protection Act, 2019 and applicable children's data requirements with qualified counsel/data-protection personnel before launch.

## Parliamentary integrity

- Enforce one vote per eligible delegate per motion with the database unique constraint.
- Validate delegate eligibility and sitting/motion voting windows on the server inside a transaction.
- Derive vote totals from persisted votes; never accept client-supplied totals or a client-side “passed” flag.
- Confirm the applicable standing orders before implementing quorum, majority, abstention and tie rules. The example “more than 50% Yes” is not yet a verified legal/procedural rule.
- Record attendance, speaking approvals, amendments, vote events and resolution approval in an append-only audit trail.
- A generated Hansard/PDF must be reproducible from persisted records and clearly marked draft until authorised approval.

## Suggested API slices

1. `POST /auth/login`, `GET /auth/me`, `POST /auth/logout` — implemented development authentication foundation.
2. `POST /auth/child/register` — pending child profile; guardian consent workflow; never activates without approved consent.
3. `POST /auth/recovery` — verified guardian/adult recovery process.
4. `POST /coordinator/children/:id/verify-delegate` — audited role upgrade on the existing account (not yet implemented).
5. `GET/POST /public/concerns` — moderated public participation with safeguarding routing separated.
6. `GET/POST /clerk/sittings`, `GET/POST /clerk/motions` — authorised sitting administration.
7. `POST /motions/:id/debate-requests`, `POST /debate-requests/:id/decision` — queue management.
8. `POST /motions/:id/votes` — transactionally validated, unique vote.
9. `GET /stakeholder/assignments`, `POST /stakeholder/assignments/:id/updates` — assignment-scoped accountability.

## Verification checklist before production

- Run the migration runner against the Neon development database using its private `DATABASE_URL`; verify migration 0005 is applied and checksums match.
- Configure `VITE_API_BASE_URL` in the frontend deployment, and set `CORS_ORIGINS` on Render to the exact frontend origin(s). Keep `AUTH_FINGERPRINT_SECRET` private and at least 32 characters.
- Unit-test role and resource-level access for every endpoint, including negative tests.
- Test child registration, account recovery, delegate verification and role transitions with synthetic accounts only.
- Test account enumeration resistance, rate limits, session rotation, CSRF and revocation.
- Test concurrent duplicate votes, attendance check-ins, debate queue ordering and voting-window boundaries.
- Verify public/stakeholder SQL projections cannot expose child identities or restricted narratives.
- Run dependency, secret, static-analysis and vulnerability scans.
- Complete privacy impact assessment, safeguarding review, accessibility testing, backup/restore test and incident-response plan.

## Run the API locally

From the repository root:

```bash
cd backend
npm install
cp .env.example .env
npm test
npm start
```

The API listens on port 4000 by default. Check `GET /health/live` for process liveness and `GET /health/ready` for database readiness. Readiness returns HTTP 503 until `DATABASE_URL` is configured and reachable. Set `DATABASE_SSL=true` only when the database provider requires verified TLS. Never commit the real `.env` file.

## Database migrations

The migration runner applies numbered SQL files in `database/migrations/` in filename order.

After setting `DATABASE_URL` in `backend/.env` and confirming it points to a disposable development database, run:

```bash
cd backend
npm install
npm run migrate
```

The runner:
- Takes a PostgreSQL advisory lock to prevent concurrent migration processes.
- Creates `sauti_yetu_schema_migrations` to record applied migration names and SHA-256 checksums.
- Applies each migration and its ledger entry in the same database transaction.
- Verifies checksums and refuses to silently rerun an edited migration.
- Rolls back a failed migration and exits with a non-zero status.

Treat applied migration files as immutable. Make schema changes in a new, sequentially numbered SQL file. Back up any database containing data before applying schema changes. The runner does not seed sample accounts or child data.

## Not yet implemented

The platform currently provides child registration and login, session and CSRF controls, role-based permissions, administrator account controls, coordinator delegate verification, voice review and safeguarding separation, Assembly sittings, motions, voting, attendance, debate requests, amendments, resolutions, stakeholder referrals and response tracking. Remaining work includes independent malware scanning, account recovery when the current credential is unavailable, operational audit and accessibility hardening, formal privacy/retention and safeguarding procedures, independent security review, and confirmation of institutional standing orders. The Render API and Neon database referenced in this project are development resources. Do not connect real child data or use this platform for official proceedings until operational governance, safeguarding, privacy, security and institutional approvals are in place.


## One-time initial administrator provisioning

The API supports a one-time bootstrap endpoint at `POST /auth/bootstrap/first-admin`. It creates the first active administrator only when no administrator account exists. It is protected by a temporary high-entropy `ADMIN_BOOTSTRAP_TOKEN` held only in the Render API environment; the browser must never receive this token.

1. Generate a separate random secret of at least 32 characters and set it as `ADMIN_BOOTSTRAP_TOKEN` in the Render API environment.
2. After the service restarts, send one HTTPS POST to `/auth/bootstrap/first-admin` with header `x-admin-bootstrap-token` and JSON fields `fullName`, `email`, and `password`. Use the intended administrator's verified work email and a unique password of at least 12 characters.
3. The API hashes the password with Argon2id, serializes competing bootstrap attempts with a PostgreSQL advisory transaction lock, creates an active `admin` account, and writes an audit event.
4. Immediately remove `ADMIN_BOOTSTRAP_TOKEN` from Render and redeploy/restart the API. The endpoint also refuses to create another initial administrator once one exists.

The endpoint does not grant admin access based on an email address, does not expose the bootstrap secret in frontend code, and does not accept a phone number as an authentication credential. Do not send the bootstrap token or password in chat, source control, query strings, or logs. The administrator should sign in through the official-account login using the verified email and password. This provisioning path is for the first administrator only; subsequent staff accounts must be created through an authenticated, audited administrator workflow.


## Assembly Operations Centre (development)

The authenticated API now includes these protected routes under `/auth/operations`:

- `GET/POST /voices` — read de-identified public contributions and the signed-in child's own private submissions; submit a new voice.
- `GET /review/voices`, `PATCH /review/voices/:voiceId` — coordinator triage, escalation, moderation and controlled publication. Protection-themed submissions are excluded from routine review.
- `GET /review/safeguarding` — separate restricted protection queue for authorised safeguarding referral personnel. These submissions cannot be published.
- `GET/POST /sittings`, `PATCH /sittings/:sittingId/status` — clerk-managed draft, published, in-progress and concluded sittings.
- `GET /motions`, `POST /sittings/:sittingId/motions`, `PATCH /motions/:motionId/status` — formal motion workflow.
- `POST /motions/:motionId/votes` — one persisted ballot per verified delegate per motion, only while the sitting is in progress and the motion is under debate.
- `POST /motions/:motionId/resolution`, `GET /resolutions` — clerk-recorded authorised resolution outcomes and minutes summaries.
- `GET /stakeholders`, `POST /resolutions/:resolutionId/assignments` — clerk referral to an active stakeholder account.
- `GET /stakeholder/assignments`, `POST /stakeholder/assignments/:assignmentId/updates` — assignment-scoped stakeholder progress reporting.
- `GET/POST /sittings/:sittingId/agenda`, `PATCH /agenda/:itemId` — Clerk-managed ordered agenda items, private drafts and controlled publication.
- `GET/POST /sittings/:sittingId/attendance` — delegate/speaker self-check-in and Clerk attendance register.
- `GET/POST /motions/:motionId/debate-requests`, `PATCH /debate-requests/:requestId/decision` — Speaker-managed requests and allocated speaking time.
- `GET/POST /motions/:motionId/amendments`, `PATCH /amendments/:amendmentId/status` — amendment workflow.
- `GET /records` — approved Assembly record access for authorised signed-in roles.
- `GET /documents`, `POST /documents/upload-intent`, `POST /documents/:documentId/confirm`, `GET /documents/:documentId/download`, `PATCH /documents/:documentId/publish` — private PDF upload, server-side verification, short-lived signed downloads and Clerk publication controls.
- `POST /admin/accounts` — administrator-provisioned Clerk, Coordinator, Stakeholder or additional Administrator account; the first credential is set through a one-time recovery token delivered out-of-band.
- `POST /admin/accounts/:userId/recovery-token`, `POST /credentials/recover` — administrator-issued, 30-minute, single-use recovery tokens delivered out-of-band; recovery revokes existing sessions and is audit-logged.

Delegate and Speaker accounts are not provisioned through this route; they require the coordinator's documented delegate-verification workflow.

Migration `0010_credential_recovery.sql` stores hashed, expiring recovery tokens. Administrators must verify the account holder through an approved offline process before issuing a token; the platform does not email or message recovery tokens.

Migration `0009_official_documents.sql` stores document metadata and private object keys. Render requires `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_ENDPOINT_URL_S3`, `AWS_REGION`, `AWS_S3_BUCKET`, and `STORAGE_CORS_ORIGINS`; never commit credential values. The API configures bucket CORS for the exact approved origins at startup. The private `mcceas-official-records` bucket accepts PDFs up to 15 MB. Uploads are verified against object metadata and a PDF file signature before becoming available.

Migration `0008_sitting_agenda.sql` adds ordered agenda items linked to formal sittings and optional motions.

Migration `0007_voice_triage_metadata.sql` adds urgency, source-forum and referral-due metadata to concerns. Run the numbered migration runner against the configured Neon development database before deploying the new API runtime. No sample child records are seeded. The Assembly interface does not invent quorum or majority rules; clerks record outcomes only after the applicable standing orders and authorised proceedings have been followed.
