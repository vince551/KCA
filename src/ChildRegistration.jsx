import React, { useState } from 'react';

const API_BASE = (import.meta.env.VITE_API_BASE_URL || 'https://sauti-yetu-dev-api.onrender.com').replace(/\/$/, '');

export default function ChildRegistration({ onClose, notify }) {
  const [form, setForm] = useState({
    childName: '', age: '', school: '', subCounty: '', ward: '', gender: '', passphrase: ''
  });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');

  const update = event => {
    const { name, value } = event.target;
    setForm(current => ({ ...current, [name]: value }));
  };

  const submit = async event => {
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
          invalid_registration: 'Check the details and passphrase, then try again.',
          application_already_exists: 'An account with these details already exists. Try signing in.',
          registration_rate_limited: 'Too many attempts. Please try again later.'
        };
        throw new Error(messages[data.error] || 'Account registration is unavailable. Please try again later.');
      }
      setResult(data);
    } catch (err) {
      setError(err.message || 'Could not create your account.');
    } finally {
      setBusy(false);
    }
  };

  if (result) return <div className="modal-backdrop" onMouseDown={onClose}>
    <div className="modal" onMouseDown={event => event.stopPropagation()}>
      <button className="modal-x" onClick={onClose}>×</button>
      <div className="modal-symbol">✓</div>
      <div className="eyebrow">ACCOUNT CREATED</div>
      <h2>Your Sauti Yetu account is ready.</h2>
      <p className="muted">You can now sign in and take part in open child participation. This account does not make you an elected or verified Assembly delegate.</p>
      <div className="form-note"><b>Your child login ID</b><br/><strong>{result.loginId}</strong><br/>Save this ID privately. You will need it with your passphrase to sign in.</div>
      <p className="footnote">Do not share your passphrase or post personal information in public forums.</p>
      <button className="button button-primary full" onClick={() => { notify('Your participation account has been created.'); onClose(); }}>Close</button>
    </div>
  </div>;

  return <div className="modal-backdrop" onMouseDown={onClose}>
    <div className="modal" onMouseDown={event => event.stopPropagation()}>
      <button className="modal-x" onClick={onClose}>×</button>
      <div className="modal-symbol">♧</div>
      <div className="eyebrow">OPEN CHILD PARTICIPATION</div>
      <h2>Create your Sauti Yetu account</h2>
      <p className="muted">You do not need guardian approval to explore public Assembly information or share a voice. Only provide the details needed to create your participation account.</p>
      <form onSubmit={submit}>
        <label>Your name or chosen display name</label>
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
        <label>Create a private passphrase (at least 12 characters)</label><input name="passphrase" type="password" autoComplete="new-password" value={form.passphrase} onChange={update} minLength="12" maxLength="128" required />
        {error && <p role="alert" className="form-note">{error}</p>}
        <div className="form-note">Use a display name if you prefer not to share your full name. Do not enter phone numbers, home addresses or safeguarding disclosures. This development service is not approved for real child records yet.</div>
        <button className="button button-primary full" type="submit" disabled={busy}>{busy ? 'Creating account…' : 'Create participation account'} <span>→</span></button>
      </form>
      <p className="footnote">Participation accounts do not grant delegate, speaker or voting privileges. Formal delegate status requires a separate authorised verification process.</p>
    </div>
  </div>;
}
