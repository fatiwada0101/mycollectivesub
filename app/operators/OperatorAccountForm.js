'use client';

import Link from 'next/link';
import { useState } from 'react';
import { LockIcon } from '../components/Icons';
import { useAuth } from '../context/AuthContext';

export default function OperatorAccountForm({ loading, onAccountCreated }) {
  const { signUp } = useAuth();
  const [busy, setBusy] = useState(false);
  const [confirmationPending, setConfirmationPending] = useState(false);
  const [error, setError] = useState('');

  async function createAccount(event) {
    event.preventDefault();
    if (busy || loading) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const name = String(data.get('name')).trim();
    const email = String(data.get('email')).trim();
    const password = String(data.get('password'));
    if (!name || password.length < 8 || password !== data.get('confirmation')) {
      setError(!name ? 'Enter your name.' : 'Use at least eight characters and make sure both passwords match.');
      return;
    }

    setBusy(true);
    setError('');
    try {
      const account = await signUp(email, password, name, `${window.location.origin}/operators/dashboard`);
      if (!account?.user || account.user.identities?.length === 0) {
        setError('This email already has an account. Sign in or use Forgot Password.');
        return;
      }
      form.reset();
      if (account.session) onAccountCreated();
      else setConfirmationPending(true);
    } catch (problem) {
      setError(problem.message || 'Could not create the operator account.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="an-card an-form-card" id="registration" aria-labelledby="operator-account-title" onSubmit={createAccount}>
      <div className="an-card-heading">
        <span className="an-icon-tile"><LockIcon size={20} /></span>
        <div><h2 id="operator-account-title">Create your operator account</h2><p>Use this email and password to sign in, manage your routers, and pay subscriptions.</p></div>
      </div>
      {confirmationPending ? <p role="status" className="an-note">Check your email to confirm your account. Then sign in with the password you just created.</p> : <>
        <fieldset className="an-fields" disabled={busy || loading}>
          <legend>Account details</legend>
          <label>Full name<input name="name" autoComplete="name" maxLength={100} required /></label>
          <label>Email address<input name="email" type="email" autoComplete="email" maxLength={160} required /></label>
          <label>Create password<input name="password" type="password" autoComplete="new-password" minLength={8} required aria-describedby="operator-password-hint" /></label>
          <label>Confirm password<input name="confirmation" type="password" autoComplete="new-password" minLength={8} required /></label>
        </fieldset>
        <p id="operator-password-hint">Use at least eight characters.</p>
        <button className="an-button an-button-primary" disabled={busy || loading}>{busy ? 'Creating account…' : 'Create account and continue'}</button>
      </>}
      {error && <p role="alert" className="an-form-error">{error}</p>}
      <p>Already registered? <Link className="an-text-link" href="/auth?return=operators">Sign in</Link> · <Link className="an-text-link" href="/auth?return=operators&mode=reset">Forgot password?</Link></p>
    </form>
  );
}
