import React, { useState } from 'react';
import { CheckCircle2, ShieldCheck, UserPlus } from 'lucide-react';

const API_BASE = (import.meta.env.VITE_API_BASE_URL || 'https://sauti-yetu-dev-api.onrender.com').replace(/\/$/, '');
const CONSENT_TEXT_VERSION = 'sauti-yetu-guardian-consent-v1';

export default function CoordinatorConsentReview({ csrfToken, notify }) {
  const [form, setForm] = useState({ fullName: '', age: '', guardianName: '', paperConsentReference: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState(null);

  const update = (key, value) => setForm(current => ({ ...current, [key]: value }));

  const submit = async event => {
    event.preventDefault();
    setBusy(true);
    setError('');
    setCreated(null);
    try {
      const response = await fetch(`${API_BASE}/auth/coordinator/children`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({
          fullName: form.fullName.trim(),
          age: Number(form.age),
          guardianName: form.guardianName.trim(),
          paperConsentReference: form.paperConsentReference.trim().toUpperCase(),
          consentTextVersion: CONSENT_TEXT_VERSION
        })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const messages = {
          child_enrollment_not_enabled: 'Account creation is disabled until the consent form and safeguarding procedure are formally approved.',
          paper_consent_reference_already_used: 'That paper consent reference has already been used.',
          paper_consent_reference_or_account_conflict: 'The reference or generated account conflicted. Refresh and try again.',
          coordinator_access_required: 'Only an authorised coordinator can enrol a child.',
          csrf_validation_failed: 'Your session needs refreshing. Sign in again.'
        };
        throw new Error(messages[data.error] || 'The child account could not be created.');
      }
      setCreated(data);
      setForm({ fullName: '', age: '', guardianName: '', paperConsentReference: '' });
      notify?.('Child account created and paper consent verification recorded.');
    } catch (err) {
      setError(err.message || 'Child enrolment failed.');
    } finally {
      setBusy(false);
    }
  };

  return <section className="workspace-section">
    <div className="section-heading">
      <div><div className="eyebrow">RESTRICTED COORDINATOR WORKSPACE</div><h2>Guardian consent & child accounts</h2><p className="muted">Create a persistent child account only after checking the original signed paper consent in person.</p></div>
    </div>
    <div className="panel consent-review-card">
      <div className="form-note"><ShieldCheck size={16}/> Verify the guardian and signed form physically before submitting. Record the paper form reference exactly. Do not upload or enter guardian phone numbers, home addresses, or scans here.</div>
      <div className="form-note">Setup safeguard: account creation is disabled until this draft consent form and the safeguarding procedure have been formally approved.</div>
      <form onSubmit={submit}>
        <label htmlFor="consent-child-name">Child's full name</label>
        <input id="consent-child-name" value={form.fullName} onChange={event => update('fullName', event.target.value)} minLength={2} maxLength={160} autoComplete="off" required/>
        <label htmlFor="consent-child-age">Age</label>
        <input id="consent-child-age" type="number" min="5" max="17" value={form.age} onChange={event => update('age', event.target.value)} required/>
        <label htmlFor="consent-guardian-name">Guardian's name as written on the signed form</label>
        <input id="consent-guardian-name" value={form.guardianName} onChange={event => update('guardianName', event.target.value)} minLength={2} maxLength={160} autoComplete="off" required/>
        <label htmlFor="consent-paper-reference">Signed paper consent reference</label>
        <input id="consent-paper-reference" value={form.paperConsentReference} onChange={event => update('paperConsentReference', event.target.value.toUpperCase())} minLength={4} maxLength={80} pattern="[A-Za-z0-9][A-Za-z0-9/-]{3,79}" placeholder="e.g. KCA-MSA-2026-0001" autoComplete="off" required/>
        {error && <p role="alert" className="form-note">{error}</p>}
        <button className="button button-primary full" type="submit" disabled={busy || !csrfToken}><UserPlus size={16}/>{busy ? 'Recording consent & creating account…' : 'Verify paper consent & create account'}</button>
      </form>
      <p className="footnote">Consent record version: {CONSENT_TEXT_VERSION}. The server records the coordinator, verification timestamp, method and unique paper reference in the audit trail.</p>
    </div>
    {created && <div className="panel consent-review-card" role="status">
      <div className="eyebrow"><CheckCircle2 size={15}/> ACCOUNT CREATED</div>
      <h3>{created.account?.username}</h3>
      <p className="muted">The account is active. The initial passphrase is shown once here; share it privately with the child and guardian.</p>
      <div className="detail-stat"><span>Username</span><b>{created.account?.username}</b></div>
      <div className="detail-stat"><span>Initial passphrase</span><b className="credential-value">{created.initialPassphrase}</b></div>
      <p className="footnote">Consent record: {created.consent?.id} · Verified by the signed-paper process at {created.consent?.verifiedAt ? new Date(created.consent.verifiedAt).toLocaleString() : 'the time of enrolment'}.</p>
    </div>}
  </section>;
}
