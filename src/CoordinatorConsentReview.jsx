import React, { useCallback, useEffect, useState } from 'react';
import { ArrowRight, Check, RefreshCw, ShieldCheck, X } from 'lucide-react';

const API_BASE = (import.meta.env.VITE_API_BASE_URL || 'https://sauti-yetu-dev-api.onrender.com').replace(/\/$/, '');

export default function CoordinatorConsentReview({ onClose, notify }) {
  const [identifier, setIdentifier] = useState('');
  const [secret, setSecret] = useState('');
  const [csrfToken, setCsrfToken] = useState('');
  const [applications, setApplications] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [authenticated, setAuthenticated] = useState(false);
  const [reason, setReason] = useState('');

  const loadQueue = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`${API_BASE}/auth/coordinator/guardian-consents`, { credentials: 'include' });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(response.status === 401 ? 'Sign in with an authorised coordinator account.' : 'Could not load the review queue.');
      setApplications(data.applications || []);
      setAuthenticated(true);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }, []);

  useEffect(() => { loadQueue(); }, [loadQueue]);

  const login = async event => {
    event.preventDefault(); setBusy(true); setError('');
    try {
      const response = await fetch(`${API_BASE}/auth/login`, {
        method: 'POST', credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ identifier, secret })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error('Invalid credentials, pending account, or authentication unavailable.');
      if (!['coordinator', 'admin'].includes(data.user?.role)) throw new Error('This account does not have coordinator permissions.');
      setCsrfToken(data.csrfToken || '');
      setAuthenticated(true);
      await loadQueue();
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };

  const review = async (application, decision) => {
    const note = decision === 'rejected' ? window.prompt('Reason for rejecting this consent (required):') : reason;
    if (decision === 'rejected' && !note?.trim()) return;
    setBusy(true); setError('');
    try {
      const response = await fetch(`${API_BASE}/auth/coordinator/guardian-consents/${application.id}/review`, {
        method: 'POST', credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ decision, reason: note || '' })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error('The decision could not be saved. Refresh the queue and try again.');
      setApplications(items => items.filter(item => item.id !== application.id));
      notify(decision === 'approved' ? 'Consent approved. Eligible public child account activated.' : 'Consent application rejected.');
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };

  return <div className="modal-backdrop" onMouseDown={onClose}>
    <div className="modal coordinator-review-modal" onMouseDown={event => event.stopPropagation()}>
      <button className="modal-x" onClick={onClose}><X size={18}/></button>
      <div className="modal-symbol"><ShieldCheck size={22}/></div>
      <div className="eyebrow">RESTRICTED COORDINATOR WORKSPACE</div>
      <h2>Guardian consent review</h2>
      {!authenticated ? <form onSubmit={login}>
        <p className="muted">Sign in using an active coordinator or administrator account.</p>
        <label>Work email</label><input type="email" value={identifier} onChange={event => setIdentifier(event.target.value)} required autoComplete="username"/>
        <label>Password</label><input type="password" value={secret} onChange={event => setSecret(event.target.value)} required autoComplete="current-password"/>
        {error && <p role="alert" className="form-note">{error}</p>}
        <button className="button button-primary full" disabled={busy}>{busy ? 'Signing in…' : 'Sign in securely'} <ArrowRight size={16}/></button>
      </form> : <>
        <div className="toolbar"><span className="muted">{applications.length} pending application(s)</span><button className="button button-light" onClick={loadQueue} disabled={busy}><RefreshCw size={15}/> Refresh</button></div>
        {error && <p role="alert" className="form-note">{error}</p>}
        {applications.length === 0 ? <p className="form-note">No pending guardian-consent applications.</p> : applications.map(item => <article className="panel consent-review-card" key={item.id}>
          <div className="eyebrow">PENDING · {item.county || 'Mombasa County'}</div>
          <h3>{item.child_name}</h3>
          <p className="muted">{item.age} years · {item.school} · {item.sub_county}, {item.ward}</p>
          <p><b>Guardian:</b> {item.guardian_name}</p>
          <p className="footnote">Consent text version: {item.consent_text_version}</p>
          <div className="form-note">Confirm the guardian's identity and consent through the approved offline verification procedure before deciding. Do not request or display safeguarding disclosures here.</div>
          <div className="heading-buttons">
            <button className="button button-primary" disabled={busy} onClick={() => review(item, 'approved')}><Check size={15}/> Approve</button>
            <button className="button button-outline" disabled={busy} onClick={() => review(item, 'rejected')}><X size={15}/> Reject</button>
          </div>
        </article>)}
        <p className="footnote">Approval activates public-child participation access only. It does not grant delegate, speaker or voting privileges. Rejection and approval are audit-logged.</p>
      </>}
    </div>
  </div>;
}
