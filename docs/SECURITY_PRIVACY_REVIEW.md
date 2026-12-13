# Sauti Yetu — Security, privacy and operational readiness review

**Review basis:** source inspection of the current `main` branch and deployment/migration checks performed on 13 December 2026. This is an engineering review, not an independent penetration test, legal opinion, safeguarding approval or certification.

## Controls verified in source

- Express disables the `X-Powered-By` header, uses Helmet, applies an explicit browser-origin allowlist with credentialed CORS, and caps JSON request bodies at 100 KB.
- Authentication uses Argon2id password/passphrase verification, opaque random session tokens stored as SHA-256 digests, HTTP-only cookies, CSRF tokens, idle and absolute session expiry, and server-side permission checks.
- Login attempts are counted by keyed account and network fingerprints; the current thresholds are eight account attempts or 30 network attempts per 15 minutes. Both keys are acquired in a stable order using transaction-scoped PostgreSQL advisory locks, and the failed-attempt record is committed in the same transaction as the check. Regression tests cover both threshold paths; a live concurrent-load test against PostgreSQL is still outstanding.
- Guest participation accepts only a strict allowlist of low-risk fields, creates private-by-default records, applies a three-per-hour per-network limit, and now commits the concern, rate-limit record and audit event in one transaction under a per-network advisory lock.
- Persistent public child registration returns `guardian_consent_required`. The separate in-person paper-consent enrollment feature is disabled by default and must remain disabled until the institution approves the form, privacy notice, verification procedure and retention process.
- Safeguarding-related concerns are separated from routine public voice publication; public information is built from approved projections rather than unrestricted private narratives.
- Role changes, credential recovery, formal Assembly actions and guest contributions create audit events in the relevant workflows.
- Database migrations through `0021_formal_amendment_divisions.sql` are present in the live migration ledger; the amendment ballot table is present.

## Live database posture checked on 13 December 2026

- Neon project `sauti-yetu-dev` is on its `main` default branch, currently ready, with branch protection reported as unavailable on the current plan. No branch or production data was changed during this check.
- Neon reports a six-hour point-in-time history window (`21600` seconds). This is recovery history, not an independent backup or a completed restore test.
- Read-only inspection found 29 authentication-attempt rows, 16 session rows and 36 audit rows at the time of inspection. The oldest rows were created within the preceding two days. These are operational counts only; no child narratives or credential material were queried.
- `auth_attempts` and `auth_sessions` still have no scheduled retention cleanup. No rows were deleted. Set and approve retention periods before implementing automated deletion; preserve audit logs according to an approved records policy.

## Outstanding engineering verification

These are not recorded as passed merely because the source contains a control.

1. **Concurrent login throttling:** transactional account/network advisory locking is implemented and unit-tested for both threshold paths. Still run a controlled concurrent-load test against the live PostgreSQL service, and confirm alerting and response procedures for repeated failures.
2. **Authentication abuse controls:** rate-limit checks are implemented, but source inspection found no scheduled cleanup for `auth_attempts` or expired `auth_sessions`. The live database currently contains a small number of rows in these tables; no rows were deleted. Define and approve retention periods before implementing cleanup, then verify alerting and operational response. The current per-network controls are not a substitute for edge-level abuse protection.
3. **Guest privacy:** an IP-derived keyed fingerprint is pseudonymous, not anonymous. Publish a clear notice covering purpose, retention, abuse prevention and contact route; implement and verify a retention/deletion schedule for fingerprints and raw guest narratives.
4. **Free-text minimisation:** users may still disclose names or sensitive details in free text despite warnings. Confirm reviewer redaction, restricted access, deletion/escalation rules and staff training before public release.
5. **File security:** upload intents restrict files to PDF and 15 MiB, use per-upload random object keys and short-lived signed URLs, and confirmation checks the stored content type, exact size and `%PDF-` file signature. This is basic format validation, not full PDF structural validation or malware scanning. Verify private bucket policy, signed URL expiry, upload/download authorisation, add malware scanning/quarantine, and test that a failed audit write cannot leave a document marked available. Do not treat extension or magic-byte checks alone as malware protection.
6. **Database resilience:** the connected Neon project currently reports a six-hour point-in-time history window on the Free plan. This is not a verified independent backup, and no restore exercise has been performed. Branch protection was attempted for the default `main` database branch but Neon reports that protected branches are unavailable on the current plan; do not upgrade solely for this without approval. Keep the existing production branch and records intact, and arrange an approved independent export/backup plus a restore exercise before real child records are onboarded.
7. **Operational monitoring:** verify alerting for repeated login failures, unusual guest submissions, safeguarding referrals, failed migrations, storage errors and service downtime. Define incident ownership and escalation.
8. **Cross-origin cookie deployment:** verify production CORS origins, secure cookie attributes, CSRF behavior and session restoration in supported browsers. The API source sets `SameSite=None; Secure` in production; the deployed frontend/API combination must be exercised end to end.
9. **Independent security testing:** perform dependency vulnerability review, secret scanning, authenticated/unauthenticated API authorization testing, IDOR testing, and a scoped penetration test before handling real children's records.
10. **Accessibility and device testing:** complete keyboard-only, screen-reader, reduced-motion, contrast and narrow-screen testing across public participation, coordinator review and Assembly operations.

## Institutional approvals required before real child onboarding

- Approved guardian-consent form and verification procedure, including the institution's determination of the appropriate lawful basis and assent requirements.
- Published child-friendly privacy notice and retention/deletion schedule.
- Approved safeguarding protocol, named safeguarding lead, escalation process and verified referral directory.
- Approved Assembly standing orders defining quorum, voting eligibility, Speaker participation in divisions, tie handling, committee powers and records publication.
- Documented staff responsibilities, training, incident response and data access review.

## Release status

- Backend and database have been verified live on Render; the migration ledger includes the formal amendment division migration.
- The latest frontend source and build checks are on `main`, but Vercel production auto-deployment is blocked by the account's build-rate limit. The current production frontend is therefore not confirmed to match the latest backend/source revision.
- Do not run the final full-system acceptance test until the frontend deployment is aligned with the approved backend revision.
- Do not enable persistent child enrollment or use real child records until the institutional approvals above are complete.

## Acceptance evidence still to collect

Maintain a dated pass/fail record for each section of `END_TO_END_TEST_PLAN.md`, including test account role, synthetic record reference, expected result, observed result, defect link and retest outcome. Never include passwords, recovery tokens, raw child narratives or safeguarding case details in the test evidence.
