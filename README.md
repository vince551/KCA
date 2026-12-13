# MCCeAS — Mombasa County Children E-Assembly

**Sauti Yetu** is the digital participation and Assembly-workspace platform for MCCeAS. The first operational scope is Mombasa County, with a wider participation pathway for children’s contributions from other forums and previous engagements.

## Platform pathways

1. **Children’s participation** — children can submit low-risk concerns, ideas and recommendations through a pseudonymous guest channel. Persistent child accounts are created only through the coordinator’s verified guardian-consent process, which remains disabled until the form and operating procedure are formally approved.
2. **Review and fast-track** — authorised coordinators triage submissions, record review decisions and publish only approved de-identified summaries.
3. **Assembly operations** — authorised clerks manage sittings, ordered agendas, attendance registers, committees, documented committee appointments, meeting reports, motions, amendments and recorded resolutions; verified delegates can check in, request debate and cast ballots only when the sitting and motion are in the required state.
4. **Stakeholder accountability** — clerks refer approved resolutions to stakeholder accounts, assigned stakeholders submit progress updates, and a separate de-identified summary is published only after Clerk review.
5. **Administration and oversight** — administrators provision official accounts, manage roles and account status, issue one-time credential recovery tokens and review protected audit records; authorised coordinators, clerks and administrators can inspect aggregate participation and operational indicators.
6. **Official documents** — authorised clerks upload private PDF records, verify files and control publication; approved documents can be downloaded through short-lived links.
7. **Safeguarding** — protection-related contributions are kept in a separate restricted referral queue and are excluded from routine publication.

Open participation does not confer delegate status or formal Assembly voting rights. Formal powers remain permission-gated.

## Technology and deployment

- React 18 and Vite frontend
- Node.js and Express API
- PostgreSQL on Neon
- Render API hosting
- Vercel frontend hosting
- Argon2id credentials, server-side sessions, HTTP-only cookies, CSRF protection and role-based authorisation

## Run locally

```bash
npm install
npm run dev
```

Build the frontend:

```bash
npm run build
```

See [backend/README.md](backend/README.md) for API configuration, migrations, endpoint contracts and tests. The one-session acceptance checklist is in [docs/END_TO_END_TEST_PLAN.md](docs/END_TO_END_TEST_PLAN.md).

## Operational readiness

The platform now includes account authentication and recovery, child registration, self-service profiles, official account provisioning, role-based administration, voice submission and de-identified public information, restricted safeguarding review and referral tracking, sitting agendas and attendance, committee appointments/meetings/reports, debate and amendment workflows, delegate voting controls, resolution recording, private official PDF storage and stakeholder assignment/update endpoints.

A deployed feature is not, by itself, proof that the institution has adopted a procedure or that a real-world service is ready. Before onboarding real children or conducting official proceedings, MCCeAS operators must approve the applicable standing orders, safeguarding referral protocol, privacy notice, retention and deletion schedule, incident response process, accessibility requirements and stakeholder service commitments. Independent security and privacy review is required. Do not enter real children's personal information or safeguarding disclosures during development or testing.

The platform does not invent quorum or majority rules, certify an Assembly appointment, provide emergency child-protection services, automatically transmit safeguarding referrals to external agencies, or compel stakeholder responses. It records referral details only after an authorised person has made the external referral under the approved local protocol. Authorised personnel must act under the applicable governance and safeguarding procedures.

## Project identity

**MCCeAS** means *Mombasa County Children E-Assembly*. **Sauti Yetu** is the platform experience name. The project preserves both identities and does not claim government endorsement or replace recognised Assembly structures.
