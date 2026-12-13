import React, { useState } from 'react';

const API_BASE = (import.meta.env.VITE_API_BASE_URL || 'https://sauti-yetu-dev-api.onrender.com').replace(/\/$/, '');

export default function ChildRegistration({ onClose, notify }) {
  const [form, setForm] = useState({ theme: 'education', title: '', description: '' });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');

  const update = event => setForm(current => ({ ...current, [event.target.name]: event.target.value }));

  const submit = async event => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`${API_BASE}/auth/guest/voices`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(form)
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const messages = {
          invalid_guest_contribution: 'Check your topic, title and contribution. Do not include personal details.',
          guest_submission_rate_limited: 'There have been several submissions from this connection. Please try again later.',
          guest_participation_unavailable: 'Guest participation is temporarily unavailable. Please try again later.'
        };
        throw new Error(messages[data.error] || 'Your contribution could not be submitted. Please try again later.');
      }
      setResult(data);
    } catch (err) {
      setError(err.message || 'Could not submit your contribution.');
    } finally {
      setBusy(false);
    }
  };

  if (result) return <div className="modal-backdrop" onMouseDown={onClose}>
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="guest-success-title" aria-describedby="guest-success-description" onMouseDown={event => event.stopPropagation()}>
      <button className="modal-x" aria-label="Close contribution confirmation" onClick={onClose}>×</button>
      <div className="modal-symbol" aria-hidden="true">✓</div>
      <div className="eyebrow">CONTRIBUTION RECEIVED</div>
      <h2 id="guest-success-title">Your voice has been received.</h2>
      <p id="guest-success-description" className="muted">Your contribution is in a restricted review queue. It will not appear publicly unless authorised reviewers approve a safe, de-identified summary.</p>
      <div className="form-note"><b>Reference</b><br/>{result.contribution?.id || 'Received'}</div>
      <p className="footnote">This guest route does not create an account or provide a way to track a response. Do not share the reference publicly.</p>
      <button className="button button-primary full" onClick={() => { notify('Your contribution has been received for review.'); onClose(); }}>Close</button>
    </div>
  </div>;

  return <div className="modal-backdrop" onMouseDown={onClose}>
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="guest-form-title" aria-describedby="guest-form-description" onMouseDown={event => event.stopPropagation()}>
      <button className="modal-x" aria-label="Close contribution form" onClick={onClose}>×</button>
      <div className="modal-symbol" aria-hidden="true">♧</div>
      <div className="eyebrow">PSEUDONYMOUS GUEST PARTICIPATION</div>
      <h2 id="guest-form-title">Share an idea without creating an account</h2>
      <p id="guest-form-description" className="muted">You do not need to give your name, age, school, ward, phone number or login details to submit a low-risk contribution.</p>
      <form onSubmit={submit}>
        <label htmlFor="guest-theme">What is your idea about?</label>
        <select id="guest-theme" name="theme" value={form.theme} onChange={update} required>
          <option value="education">Education</option>
          <option value="health">Health</option>
          <option value="safety">Community safety</option>
          <option value="environment">Environment</option>
          <option value="inclusion">Inclusion and accessibility</option>
          <option value="other">Another community issue</option>
        </select>
        <label htmlFor="guest-title">Give your idea a title</label>
        <input id="guest-title" name="title" value={form.title} onChange={update} minLength="5" maxLength="200" placeholder="What should the Assembly hear?" required/>
        <label htmlFor="guest-description">Your contribution</label>
        <textarea id="guest-description" aria-describedby="guest-privacy-note" name="description" value={form.description} onChange={update} minLength="10" maxLength="3000" rows="5" placeholder="Describe the issue or idea without identifying anyone..." required/>
        <div id="guest-privacy-note" className="form-note">Do not include names, phone numbers, email addresses, home addresses, school identifiers, passwords or details that could identify you or another child. This form is not for emergencies or safeguarding disclosures.</div>
        {error && <p role="alert" className="form-note">{error}</p>}
        <button className="button button-primary full" type="submit" disabled={busy}>{busy ? 'Submitting securely…' : 'Submit for review'} <span>→</span></button>
      </form>
      <p className="footnote">Contributions are private by default, reviewed before publication, and do not create an account, Assembly membership or voting rights.</p>
    </div>
  </div>;
}
