import React, { useState } from 'react';

const API_BASE = (import.meta.env.VITE_API_BASE_URL || 'https://sauti-yetu-dev-api.onrender.com').replace(/\/$/, '');

export default function ChildRegistration({ onClose, notify }) {
  const [form, setForm] = useState({
    childName: '', age: '', school: '', subCounty: '', ward: '', gender: '',
    guardianName: '', guardianPhone: '', passphrase: '', guardianAttestation: false
  });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');

  const update = (event) => {
    const { name, value, type, checked } = event.target;
    setForm(current => ({ ...current, [name]: type === 'checkbox' ? checked : value }));
  };

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`${API_BASE}/auth/register/child`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...form, age: Number(form.age) })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const messages = {
          invalid_registration: 'Check the application fields and guardian declaration.',
          invalid_guardian_phone: 'Enter a valid Kenyan guardian phone number.',
          application_already_exists: 'An application with these details already exists.',
          registration_rate_limited: 'Too many attempts. Please try again later.'
        };
        throw new Error(messages[data.error] || 'The application service is unavailable. Please try again later.');
      }
      setResult(data);
    } catch (err) {
      setError(err.message || 'Could not submit the application.');
    } finally {
      setBusy(false);
    }
  };

  if (result) return <div className="modal-backdrop" onMouseDown={onClose}>
    <div className="modal" onMouseDown={event => event.stopPropagation()}>
      <button className="modal-x" onClick={onClose}>×</button>
      <div className="modal-symbol">✓</div>
      <div className="eyebrow">APPLICATION RECEIVED</div>
      <h2>Thank you. Your application is pending review.</h2>
      <p className="muted">A coordinator must review the guardian consent before this child account can be activated.</p>
      <div className="form-note"><b>Child login ID</b><br/><strong>{result.loginId}</strong><br/>Keep this ID private. It will be needed with the passphrase to sign in after approval.</div>
      <p className="footnote">Application reference: {result.application.id}</p>
      <button className="button button-primary full" onClick={() => { notify('Application submitted and awaiting coordinator review.'); onClose(); }}>Close</button>
    </div>
  </div>;

  return <div className="modal-backdrop" onMouseDown={onClose}>
    <div className="modal" onMouseDown={event => event.stopPropagation()}>
      <button className="modal-x" onClick={onClose}>×</button>
      <div className="modal-symbol">♧</div>
      <div className="eyebrow">GUARDIAN-LED CHILD APPLICATION</div>
      <h2>Apply to join Sauti Yetu</h2>
      <p className="muted">A parent or legal guardian should complete this form with the child. The account remains inactive until a coordinator reviews the consent.</p>
      <form onSubmit={submit}>
        <label>Child's full name</label>
        <input name="childName" value={form.childName} onChange={update} minLength="2" maxLength="160" required />
        <div className="register-grid">
          <div><label>Age</label><input name="age" type="number" min="5" max="17" value={form.age} onChange={update} required /></div>
          <div><label>Gender (optional)</label><select name="gender" value={form.gender} onChange={update}><option value="">Prefer not to say</option><option>Female</option><option>Male</option><option>Other</option></select></div>
        </div>
        <label>School</label><input name="school" value={form.school} onChange={update} required />
        <div className="register-grid">
          <div><label>Sub-county</label><input name="subCounty" value={form.subCounty} onChange={update} required /></div>
          <div><label>Ward</label><input name="ward" value={form.ward} onChange={update} required /></div>
        </div>
        <label>Guardian's full name</label><input name="guardianName" value={form.guardianName} onChange={update} required />
        <label>Guardian's phone number</label><input name="guardianPhone" type="tel" inputMode="tel" placeholder="07xx xxx xxx or 2547xx xxx xxx" value={form.guardianPhone} onChange={update} required />
        <label>Create a private passphrase (at least 12 characters)</label><input name="passphrase" type="password" autoComplete="new-password" value={form.passphrase} onChange={update} minLength="12" maxLength="128" required />
        <label className="consent-check"><input name="guardianAttestation" type="checkbox" checked={form.guardianAttestation} onChange={update} required /> I am the child's parent or legal guardian. I have read the consent information and authorise this application for review.</label>
        {error && <p role="alert" className="form-note">{error}</p>}
        <div className="form-note">The guardian phone number is encrypted before storage. The application is not activated automatically. Do not submit safeguarding disclosures here.</div>
        <button className="button button-primary full" type="submit" disabled={busy}>{busy ? 'Submitting…' : 'Submit application'} <span>→</span></button>
      </form>
      <p className="footnote">This development workflow records a guardian declaration; it does not yet provide SMS/OTP identity verification or consent withdrawal.</p>
    </div>
  </div>;
}
