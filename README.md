# MCCeAS — Mombasa County Children E-Assembly

**Sauti Yetu** is a digital participation and Assembly-workspace concept for children in Mombasa County.

## Three pillars
1. **Official Assembly Hall** — delegate workspace, sittings, order papers, motions, debate, voting interface and records.
2. **Open Child Participation** — public forums, community concerns, proposals and consultations. Open participation does not confer delegate status or parliamentary voting rights.
3. **Shared Advocacy & Accountability** — a workflow for reviewing contributions, referring priorities to relevant stakeholders, and tracking responses and follow-up.

## Technology
- React 18
- Vite
- Lucide React
- Responsive CSS

## Run locally
```bash
npm install
npm run dev
```

Build for production:
```bash
npm run build
```

## Important implementation status
This repository currently contains a **frontend demonstration plus a development API foundation**, not a live Assembly service. The React sign-in and registration screens remain simulated and are not connected to the API. Sample delegates, agenda items, motions and status counts are illustrative; form submissions are held only in the current browser session. A separate development API and Neon database exist, with tested login/session endpoints and a coordinator-only legacy guardian-consent review API. The child participation registration interface creates a public-child account without a guardian-consent queue. Open participation is separate from verified delegate status and does not grant delegate, speaker or voting privileges. Legacy coordinator consent-review endpoints remain available only for any pre-existing pending records. The frontend API origin must be allowlisted in the Render CORS_ORIGINS setting before a hosted frontend can use these endpoints. There is no SMS/OTP guardian identity verification, automated consent withdrawal, verified delegate register, real attendance, binding voting, or stakeholder messaging.

Do not enter real children's personal information or safeguarding disclosures. The backend is development-only and is not ready for real child records. Before production use, complete frontend integration, registration and recovery, delegate verification, comprehensive resource-level authorisation, data minimisation, consent withdrawal and retention controls, moderation, safeguarding workflows, accessibility testing, and independent security/privacy review. Safeguarding disclosures must never be routed to public forums or ordinary moderation.

Formal parliamentary procedures and standing orders must be checked against the applicable approved governance documents. This independent project does not claim government endorsement, does not replace recognised county or national children's assembly structures, and cannot compel stakeholder action.

## Project identity
MCCeAS means **Mombasa County Children E-Assembly**. “Sauti Yetu” is the platform experience name.

## Child application workflow (development)
- Public application endpoint: `POST /auth/register/child`.
- Required fields are a display name, age, school, Mombasa County sub-county/ward, and a private passphrase. Guardian name, phone number and approval are not collected by this registration flow.
- The API generates a child login ID, hashes the passphrase with Argon2id, and stores a hash of the login ID. The public-child account is activated for open participation immediately.
- Public-child access does not confer delegate, speaker or parliamentary voting privileges. Delegate verification remains a separate process.
- Frontend API setting: `VITE_API_BASE_URL=https://sauti-yetu-dev-api.onrender.com`. The frontend's deployed origin must also be added to Render's `CORS_ORIGINS` allowlist. Do not use a wildcard origin with credentialed cookies.
- The current form records a guardian declaration but does not independently verify guardian identity by SMS/OTP. A trained coordinator must verify consent through an approved procedure before approval. Do not use real child information until the safeguarding and privacy controls have been independently reviewed.


## Initial administrator setup
The backend includes a one-time, server-secret-gated endpoint for provisioning the first administrator. It is not an automatic email-based role assignment. Follow the instructions in [backend/README.md](backend/README.md#one-time-initial-administrator-provisioning), use a temporary high-entropy secret stored only in the Render API environment, and remove that secret immediately after successful setup. Do not put real child data or administrator credentials in source control or chat.
