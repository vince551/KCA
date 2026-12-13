# MCCeAS / Sauti Yetu — Full-System Test Plan

This plan is for one coordinated end-to-end test after the current main branch has been deployed to the agreed development services. Run with synthetic accounts and synthetic records only. Never use real children's personal information or safeguarding disclosures.

## Test environment and accounts

Reuse the existing synthetic official test account to switch between Clerk, Speaker, Coordinator and Stakeholder roles. Keep the existing Administrator account separate. Use one existing synthetic child account for child/delegate checks; do not create extra accounts merely to test role navigation. Use fictional records only. Confirm API health and database readiness before starting.

## 1. Public information and participation

- Open the public landing page without signing in.
- Confirm only published sittings, published agenda items, approved de-identified voices, Clerk-approved stakeholder summaries and published documents appear.
- Confirm internal stakeholder comments, private voices, pending documents and protection-related concerns do not appear.
- Confirm public persistent child registration returns `guardian_consent_required` while the guardian-consent enrollment gate is disabled.
- Submit a low-risk pseudonymous guest contribution. Verify that contribution, rate-limit counter and audit record commit together; verify the three-per-hour per-network limit and restricted review visibility.
- Confirm no account, Assembly membership or voting rights are created by guest participation.

## 2. Coordinator review and safeguarding

- Confirm the Coordinator can see the routine voice queue but not the restricted safeguarding queue contents mixed into routine triage.
- Review a synthetic routine contribution, record an internal triage note and provide a separate 10–600 character de-identified public summary before publication. Confirm the public feed exposes the approved summary and the expected county, sub-county and ward projection—not the original narrative.
- Confirm the public feed shows only the approved public projection.
- Submit a synthetic protection-themed concern and confirm it is absent from routine review and public information.
- Record a restricted review action and a simulated external referral using a clearly fictional organisation/reference.
- Confirm the referral appears only in the restricted follow-up history and cannot be published or viewed by Stakeholders or Administrators.

## 3. Delegate verification and account controls

- Verify the existing synthetic child account as a delegate using a test election/appointment reference.
- Confirm the role change is audited and the account gains formal Assembly permissions.
- Confirm a public child cannot self-assign delegate or Speaker status.
- Confirm an Administrator can provision official accounts and issue a one-time recovery token.
- Verify profile edits, current-credential-verified password/passphrase changes, recovery-token expiry/single use and session revocation after recovery.
- Confirm suspension, reactivation and role changes require authorised permissions and are audited.
- Confirm the last active Administrator cannot be suspended or demoted.

## 4. Assembly sitting, attendance and motions

- Clerk creates a sitting and draft agenda/order paper.
- Clerk publishes the sitting and agenda items.
- Delegate and Speaker can view published Assembly information and check in only while the sitting is in progress.
- Clerk opens the attendance register and sees the full roster; ordinary delegates see only their own attendance.
- Clerk creates a motion and advances it through the configured workflow.
- Delegate submits a debate request; Speaker approves/rejects requests and allocates speaking time within the allowed range.
- Delegate/Speaker submits an amendment; Speaker records a reasoned admissibility ruling; admitted amendments are put to a House division; checked-in eligible members cast one ballot; Speaker closes the vote and the tally/outcome is recorded in proceedings.
- Verified delegate casts one ballot while the sitting and motion are in the required state; duplicate voting is rejected.
- Clerk records the outcome/resolution and minutes summary.
- Confirm authorised users can access approved Assembly records and public users see only records explicitly published for public release.

## 5. Committee workspace

- Clerk creates a committee with an approved test mandate.
- Clerk appoints only an active verified delegate or Speaker, with a test appointment reference.
- Confirm one active chair per committee and no duplicate active membership.
- Committee member can view their committee and submit a report/recommendation only for that committee.
- Clerk schedules a meeting, publishes it, opens it, records a minutes summary and concludes it.
- Clerk reviews and publishes a report.
- Close the committee and confirm new appointments, meetings and reports are blocked; historical records remain readable to authorised members.
- Reactivate the committee and confirm permitted workflows resume.

## 6. Stakeholder response and public accountability

- Clerk assigns an approved/sent resolution to an active Stakeholder account.
- Confirm a draft resolution cannot be assigned.
- Stakeholder sees only their own active assignments and submits an internal progress comment.
- Stakeholder optionally submits a separate de-identified public summary.
- Confirm the proposed summary is pending and is not public.
- Clerk reviews the pending item, edits the public summary if needed and approves or rejects it.
- Confirm only an approved summary appears on the public landing page; the internal comment remains restricted.
- Confirm Stakeholder cannot read another organisation's assignments or updates.

## 7. Official documents

- Clerk creates a private upload intent and uploads a synthetic PDF.
- Confirm file size/type/signature checks and server-side confirmation.
- Confirm pending/private files are unavailable to public users and other unauthorised roles.
- Clerk publishes an approved document.
- Confirm authorised and public download flows issue short-lived signed URLs only for published documents.
- Confirm an expired/invalid or unpublished document cannot be downloaded.

## 8. Administrator Control Centre

- Confirm overview totals and role counts are returned from live database aggregates.
- Search/filter accounts and inspect account status/role.
- Suspend/reactivate a synthetic account and perform a reasoned role change.
- Confirm the Administrator can inspect audit events and search by action/entity.
- Confirm Administrator access does not expose private child narratives or safeguarding disclosures.
- Confirm a non-Administrator cannot access account administration or audit endpoints.

## 9. Monitoring and impact indicators

- Coordinator, Clerk and Administrator can access aggregate monitoring; other roles are denied.
- Confirm participation totals, review backlog, published summaries, Assembly activity, committee activity and stakeholder follow-up totals are derived from database records.
- Confirm monthly participation trends and theme distributions exclude protection-related submissions.
- Confirm the dashboard contains no child names, account identifiers, raw narratives or safeguarding case details.
- Treat counts as operational indicators, not proof of impact; compare them with qualitative feedback and documented institutional responses.

## 10. In-app notifications

- Each authenticated role can read only its own notification inbox.
- Verify unread count, single-item read, mark-all-read and the 50-item limit.
- Confirm new child contributions alert Coordinators without exposing child identity or submission narrative.
- Confirm published/in-progress sittings alert Delegates and Speakers.
- Confirm stakeholder assignments and publication decisions alert only the relevant Stakeholder.
- Confirm speaking-request decisions alert only the requesting Speaker.
- Confirm users cannot mark another account's notification as read.

## 11. Cross-cutting security, usability and recovery

- Verify server-side role permissions; hiding a menu item alone is not accepted as access control.
- Verify CSRF protection on every mutating authenticated request.
- Verify session expiry, logout and session invalidation.
- Verify validation errors, empty states, loading states and retry/refresh behavior.
- Test mobile layouts at narrow phone widths and desktop layouts.
- Test keyboard navigation, visible focus, labels, form errors and skip-to-content behavior.
- Confirm all significant administrative and Assembly actions create audit records.
- Confirm public pages and APIs do not expose private comments, account credentials, contact details or safeguarding content.

## Exit criteria

The coordinated test is complete only when:

1. Every section above has a recorded pass/fail result.
2. All critical and high-severity defects are fixed and retested.
3. Database migrations are in sync with the repository.
4. Render API and Vercel frontend are deployed from the same approved main revision.
5. The institution has separately approved its standing orders, safeguarding protocol, privacy/retention notice, referral directory and operational responsibilities before real child onboarding or formal proceedings.

Passing software tests does not itself confer institutional approval or legal certification.
