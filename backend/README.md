# Sauti Yetu API

MCCeAS (Mombasa County Children E-Assembly) uses Sauti Yetu as its digital participation and Assembly-workspace experience. The first operational scope is Mombasa County.

## Implementation status

The `main` branch contains the current development implementation. The latest account, Assembly, document-storage and accessibility changes have passed the repository's automated backend tests and frontend build. They have **not yet been deployed** to Render/Vercel; deployment and the coordinated end-to-end test session are intentionally being held until the remaining readiness work is reviewed.

Implemented capabilities:

- Child-chosen usernames and private passphrases for open participation, official email sign-in, secure sessions, CSRF protection and role-based access.
- Self-service profiles and current-credential-verified password/passphrase changes.
- Administrator provisioning of Clerk, Coordinator, Stakeholder and additional Administrator accounts.
- Single-use, 30-minute credential recovery tokens issued by administrators and delivered out-of-band.
- Administrator account search, status/role controls, overview metrics and audit trail.
- Coordinator delegate verification using an election/appointment reference and an audit record.
- Private child voice submissions, coordinator triage, de-identified publication and a separate restricted safeguarding queue.
- Clerk-managed sittings, ordered agendas/order papers, attendance registers, motions, resolutions and stakeholder referrals.
- Delegate self-check-in, debate requests, amendments and voting subject to role and sitting/motion state.
- Speaker-managed debate request decisions and speaking-time allocation.
- Stakeholder assignment-scoped progress updates, with optional de-identified public summaries held for Clerk review before publication.
- Private official PDF uploads, server-side object metadata/content-signature verification, short-lived signed downloads and Clerk-controlled publication.
- Role-filtered access to published official documents.

The platform does not invent quorum or majority rules, certify an Assembly appointment, provide emergency child-protection services, or compel stakeholder responses. Committee membership and meeting records must follow the Assembly’s approved standing orders; committee voting and quorum rules are intentionally not implemented without those rules.

## Important operational boundaries

This is software implementation, not institutional approval or legal certification. Before real child onboarding or official proceedings, MCCeAS operators must approve and put into practice:

- Assembly standing orders, delegate eligibility and election/appointment procedures.
- A named safeguarding lead, trained referral personnel, referral directory, escalation timelines and incident-response procedure.
- The formal privacy notice, lawful basis, data-retention/deletion schedule, access/correction process and complaint route.
- Accessibility requirements, staff training, backup/restore procedures and independent security/privacy review.
- Stakeholder response commitments and the authority under which referrals are made.

The platform does not currently provide an emergency response service or automated safeguarding referrals to external agencies. Stakeholder progress comments remain private by default; only a separate summary approved by a Clerk is included in the public accountability feed. Do not submit real children's personal information or safeguarding disclosures during development/testing. The current safeguarding queue is a restricted software workflow, not a substitute for trained personnel and an approved protocol.

Public persistent child registration is deliberately disabled (`POST /auth/register/child` returns `guardian_consent_required`). Low-risk pseudonymous guest contributions remain available. The coordinator's in-person paper-consent enrollment endpoint is separately feature-gated and defaults to disabled; do not enable it until the consent form, privacy notice, safeguarding procedure and retention process are formally approved. This is an operational safeguard, not a legal determination that one consent model is universally sufficient.

## Architecture

- Frontend: React 18 and Vite.
- API: Node.js and Express.
- Database: PostgreSQL on Neon.
- API hosting: Render.
- Frontend hosting: Vercel.
- Passwords/passphrases: Argon2id.
- Sessions: opaque random tokens; only token hashes are stored server-side. Cookies are HttpOnly and mutations require CSRF validation.
- Official documents: private Neon Object Storage bucket; signed URLs are short-lived. The browser never receives storage credentials.

## Database migrations

- `0014_child_usernames.sql` adds unique, format-validated usernames. New child registrations use the chosen username; existing accounts retain their legacy credential lookup until they complete a controlled username transition.

## API route map

All authenticated routes below are mounted under `/auth`. Assembly Operations routes are mounted under `/auth/operations`. The unauthenticated read-only public information endpoints are mounted directly on the API.

### Authentication and accounts

- `GET /public/information`, `GET /public/documents/:documentId/download` — anonymous read-only access to de-identified published voices, published sittings/order-paper items, Clerk-approved stakeholder summaries and approved public PDFs only. Private, draft and pending-upload documents are never returned.
- `POST /auth/register/child` — create an open-participation child account and return the child-selected username.
- `POST /auth/login`, `GET /auth/me`, `POST /auth/logout` — child username/passphrase or official email/password sign-in, session restoration and secure sign-out.
- `GET /auth/profile`, `PATCH /auth/profile` — read/update the signed-in user's permitted profile fields.
- `POST /auth/credentials/change` — change the current password/passphrase after verifying the existing credential.
- `POST /auth/credentials/recover` — redeem an administrator-issued, single-use recovery token. Successful recovery revokes all existing sessions.
- `POST /auth/bootstrap/first-admin` — one-time first administrator provisioning; requires a temporary server-side bootstrap secret, which must be removed after use.
- `POST /auth/admin/accounts` — provision a Clerk, Coordinator, Stakeholder or additional Administrator account. The account receives a random unknown initial password and a one-time first-login recovery token.
- `GET /auth/admin/accounts`, `PATCH /auth/admin/accounts/:userId/status`, `PATCH /auth/admin/accounts/:userId/role` — administrator account listing and audited status/role controls.
- `POST /auth/admin/accounts/:userId/recovery-token` — issue a new 30-minute, single-use recovery token for an active account.
- `GET /auth/admin/summary`, `GET /auth/admin/audit` — aggregate administrator overview and protected audit search.
- `GET /auth/coordinator/delegates/candidates`, `POST /auth/coordinator/delegates/:userId/verify` — verify an existing active child account as a delegate using an election/appointment reference and audit record.

Delegate and Speaker accounts are not created through the official-account provisioning endpoint. They must follow the coordinator's documented delegate-verification process.

### Assembly Operations

- `GET/POST /voices` — read the de-identified published voice feed/own submissions and submit a private contribution.
- `GET /review/voices`, `PATCH /review/voices/:voiceId` — coordinator review, triage, escalation and controlled publication.
- `GET /review/safeguarding`, `PATCH /review/safeguarding/:voiceId`, `GET /review/safeguarding/history`, `PATCH /safeguarding-referrals/:referralId/status` — restricted safeguarding review, recording of external referral details and follow-up tracking. These routes do not transmit referrals to external agencies; approved local procedures and trained personnel remain essential.
- `GET/POST /sittings`, `PATCH /sittings/:sittingId/status` — Clerk sitting management.
- `GET/POST /sittings/:sittingId/agenda`, `PATCH /agenda/:itemId` — ordered agenda items, private drafts and controlled publication.
- `GET/POST /sittings/:sittingId/attendance` — delegate/Speaker self-check-in and authorised Clerk attendance register.
- `GET /motions`, `POST /sittings/:sittingId/motions`, `PATCH /motions/:motionId/status` — formal motion workflow.
- `GET/POST /motions/:motionId/debate-requests`, `PATCH /debate-requests/:requestId/decision` — Speaker-managed requests, approval/rejection and speaking-time allocation.
- `GET/POST /motions/:motionId/amendments` — amendment submission and scoped listing.
- `PATCH /amendments/:amendmentId/admissibility` — Speaker-only reasoned ruling (`admit` or `out_of_order`) during active debate.
- `PATCH /amendments/:amendmentId/vote` — Speaker opens/closes a House division; closing records the tally and outcome using the same yes/no majority comparison used for motion resolutions.
- `POST /amendments/:amendmentId/votes` — checked-in, vote-authorised Assembly members cast one yes/no/abstain ballot; database uniqueness prevents duplicates.
- `POST /motions/:motionId/votes` — one persisted ballot per verified delegate, only while the sitting is in progress and the motion is under debate.
- `POST /motions/:motionId/resolution`, `GET /resolutions`, `GET /records` — Clerk-recorded outcomes and authorised access to approved Assembly records.
- `GET /stakeholders`, `POST /resolutions/:resolutionId/assignments` — Clerk referral to an active Stakeholder account.
- `GET /stakeholder/assignments`, `POST /stakeholder/assignments/:assignmentId/updates` — assignment-scoped Stakeholder progress reporting; an optional public summary is submitted as pending and is not public until approved.
- `GET /stakeholder-updates/review`, `PATCH /stakeholder-updates/:updateId/publication` — Clerk-only review and approval/rejection of de-identified public stakeholder summaries. Internal stakeholder comments are never exposed through the public feed.
- `GET /documents`, `POST /documents/upload-intent`, `POST /documents/:documentId/confirm`, `GET /documents/:documentId/download`, `PATCH /documents/:documentId/publish` — private PDF upload, verification, short-lived downloads and Clerk publication controls.
- `GET/POST /committees`, `PATCH /committees/:committeeId/status`, `GET /committees/:committeeId/members`, `POST /committees/:committeeId/members`, `PATCH /committee-memberships/:membershipId/status` — committee registry and Clerk-recorded appointments of active verified delegates/Speakers.
- `GET/POST /committees/:committeeId/meetings`, `PATCH /committee-meetings/:meetingId/status` — committee meeting scheduling, publication, proceedings and minutes summaries.
- `GET/POST /committees/:committeeId/reports`, `PATCH /committee-reports/:reportId/review` — member reports/recommendations and Clerk approval/publication.

## Role and data boundaries

- **Public child:** open participation, own profile and published public information/documents. No formal Assembly voting rights.
- **Delegate:** public-child scope plus authorised Assembly information, attendance, debate requests, amendments, eligible voting and approved records.
- **Speaker:** delegate scope plus debate queue management and presiding controls.
- **Clerk:** sitting, agenda, attendance, motion, resolution, document and official-record administration.
- **Coordinator:** delegate verification, voice triage and restricted safeguarding referral access.
- **Stakeholder:** only assigned resolutions and updates on those assignments, plus published information/documents.
- **Administrator:** account, role, configuration and audit administration. Admin status does not grant automatic access to restricted child narratives or safeguarding disclosures.

All protected routes enforce server-side permissions. Sensitive list queries also enforce ownership, assignment or publication scope. Hiding a navigation item in React is not the security boundary.

## Database migrations

Numbered migrations in `database/migrations/` are immutable after application. New schema changes must use the next migration number.

Current migrations:

1. `0001_initial_schema.sql` — core accounts, Assembly, participation, stakeholder and audit schema.
2. `0002_auth_sessions.sql` — hashed sessions and login-attempt tracking.
3. `0003_audit_integrity.sql` — audit and vote immutability protections.
4. `0004_child_login_identifiers.sql` — generated child login identifiers.
5. `0005_child_accounts_without_guardian_phone.sql` — child account design without guardian phone as a registration/login gate.
6. `0006_speaker_child_credentials.sql` — child credential support for Speaker accounts.
7. `0007_voice_triage_metadata.sql` — voice triage metadata and de-identified public projection.
8. `0008_sitting_agenda.sql` — ordered sitting agenda items.
9. `0009_official_documents.sql` — private official document metadata and object keys.
10. `0010_credential_recovery.sql` — hashed, expiring one-time recovery tokens.
11. `0011_safeguarding_referrals.sql` — restricted referral records and a public projection that excludes protection-themed concerns.
12. `0012_committee_workspace.sql` — committee registry, membership appointments, meetings and reports.
13. `0013_stakeholder_update_publication.sql` — Clerk-reviewed publication status and de-identified public summaries for stakeholder updates.
14. `0014_child_usernames.sql` — child-selected usernames.
15. `0015_sitting_attendance_votes.sql` — sitting attendance and vote workflow.
16. `0016_guardian_paper_consent_verification.sql` — in-person paper-consent verification metadata; persistent guardian-consented enrollment remains feature-gated off pending institutional approval.
17. `0017_motion_voice_links.sql` — traceability from motions to approved de-identified public contributions.
18. `0018_resolution_assignment_deadlines.sql` — resolution implementation deadlines.
19. `0019_parliamentary_proceedings.sql` — structured sitting proceedings log.
20. `0020_speaker_official_credentials.sql` — Speaker uses official email/password credentials, like other official roles.
21. `0021_formal_amendment_divisions.sql` — separate Speaker admissibility rulings and House amendment ballots.

Migrations 0001–0013 are applied and recorded in the Neon development database migration ledger. The current Neon database and Render API are development resources, not an approved production environment.

Run migrations only against a confirmed development database:

```bash
cd backend
npm install
npm run migrate
```

The migration runner uses a PostgreSQL advisory lock, records SHA-256 checksums and refuses to rerun an edited migration.

## Environment variables

See `.env.example`. Required API configuration includes:

- `DATABASE_URL`, `DATABASE_SSL`, `PORT`, `NODE_ENV`.
- `CORS_ORIGINS` — exact browser origins allowed to call the API.
- `AUTH_FINGERPRINT_SECRET` — random secret of at least 32 characters.
- `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_ENDPOINT_URL_S3`, `AWS_REGION`, `AWS_S3_BUCKET` — private Neon Object Storage access. Never expose these to Vite or commit them.
- `STORAGE_CORS_ORIGINS` — exact approved frontend origins. The API applies this CORS configuration to the private bucket at startup.
- `ADMIN_BOOTSTRAP_TOKEN` — temporary first-admin setup only; remove after the first administrator is created.

The `mcceas-official-records` bucket is private. The API accepts PDF documents up to 15 MB, checks object metadata and the PDF file signature, and issues short-lived signed URLs. Malware scanning is not yet integrated; uploaded official documents require an approved scanning/review process before institutional use.

Credential recovery tokens are not emailed by the platform. An administrator must verify the account holder through an approved separate channel and deliver the token out-of-band. Tokens expire after 30 minutes and are single-use.

## Local development and tests

From the repository root:

```bash
npm install
npm run dev
npm run build
```

For API tests:

```bash
cd backend
npm install
npm test
```

Health checks:
- `GET /health/live` — process liveness.
- `GET /health/ready` — database readiness.

Never use real children's personal information or safeguarding disclosures in development or tests. Use synthetic accounts and records only.


## Sitting attendance event history

The Clerk's attendance register now keeps an append-only event history for sitting check-ins, departures and administrative corrections.

- `GET /sittings/:sittingId/attendance/events` — requires `attendance:manage`; returns the event timeline with the member and recording officer.
- `POST /sittings/:sittingId/attendance/:userId/check-out` — requires `attendance:manage`; records a departure against an active attendance entry.
- `POST /sittings/:sittingId/attendance/:userId/corrections` — requires `attendance:manage`; corrects the current arrival/departure state and requires a reason. The previous and corrected values are retained in the event log.

Migration `0043_sitting_attendance_event_history.sql` creates the event table and imports existing check-ins as historical arrival events. The event table is append-only at the application layer; corrections never overwrite earlier event history. Delegate self-check-in and the existing attendance-based voting eligibility rules remain unchanged.


### Clerk-entered proceedings notes
- The Clerk can append a procedural note through `POST /sittings/:sittingId/proceedings/notes`.
- Notes are limited to 2,000 characters and accepted only after a sitting leaves draft status and has not been cancelled.
- Each note is attributed to the Clerk, timestamped, included in the proceedings timeline and audit trail, and cannot be edited through the application.
- Use this for procedural events and corrections only. Safeguarding disclosures and private child information must not be entered into the general proceedings record.

### Minutes revision history
- Every saved Clerk minutes draft is copied into `sitting_minutes_revisions` with its revision number, exact text, status, preparer and timestamp.
- Authorised minutes readers can retrieve saved versions using `GET /sittings/:sittingId/minutes/revisions`. The Operations Centre displays the revision history for comparison.
- Revisions are retained when a draft is returned for changes and resaved. The signed and published current revision remains locked against draft edits by the minutes workflow.
