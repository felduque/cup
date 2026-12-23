"use client";

import {useState, type FormEvent, type ReactNode} from "react";
import {
  requestPasswordReset,
  resetPassword,
  signIn,
  signUp,
} from "../lib/api";
import {Brand, Icon, Notice} from "../lib/ui";
import {useApp} from "./context";
import {PreferencesControls} from "./preferences";

function AuthFrame({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const {t} = useApp();
  return (
    <div className="auth-shell">
      <aside className="auth-aside">
        <Brand name={t("app.name")} tagline={t("app.tagline")} />
        <div className="auth-aside-copy">
          <h1>{t("auth.asideTitle")}</h1>
          <p>{t("auth.asideBody")}</p>
          <ul className="auth-points">
            <li>
              <Icon name="runs" />
              {t("auth.aside1")}
            </li>
            <li>
              <Icon name="incidents" />
              {t("auth.aside2")}
            </li>
            <li>
              <Icon name="members" />
              {t("auth.aside3")}
            </li>
          </ul>
        </div>
        <p className="auth-secure">
          <Icon name="shield" />
          {t("auth.secureNote")}
        </p>
      </aside>
      <main className="auth-main">
        <div className="auth-top">
          <PreferencesControls />
        </div>
        <div className="auth-card">
          <p className="eyebrow">{t("app.short")}</p>
          <h2>{title}</h2>
          <p className="muted">{subtitle}</p>
          {children}
          {footer ? <div className="auth-footer">{footer}</div> : null}
        </div>
      </main>
    </div>
  );
}

function PasswordField({
  id,
  label,
  value,
  onChange,
  autoComplete,
  required = true,
  hint,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: string;
  required?: boolean;
  hint?: string;
}) {
  const {t} = useApp();
  const [show, setShow] = useState(false);
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="password-wrap">
        <input
          id={id}
          type={show ? "text" : "password"}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          autoComplete={autoComplete}
          required={required}
        />
        <button
          type="button"
          className="btn btn-ghost btn-small password-toggle"
          onClick={() => setShow((current) => !current)}
          aria-label={show ? t("auth.hidePassword") : t("auth.showPassword")}
        >
          {show ? t("auth.hidePassword") : t("auth.showPassword")}
        </button>
      </div>
      {hint ? <p className="hint">{hint}</p> : null}
    </div>
  );
}

export function LoginView() {
  const {t, refreshMe, navigate} = useApp();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await signIn({email: email.trim(), password});
      const next = await refreshMe();
      if (!next) {
        setError(t("error.authFailed"));
        return;
      }
      navigate(next.workspaces.length > 0 ? "dashboard" : "onboarding");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("error.authFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame
      title={t("auth.signInTitle")}
      subtitle={t("auth.signInSubtitle")}
      footer={
        <>
          <span>{t("auth.noAccount")}</span>
          <a className="link" href="#/register">
            {t("auth.createAccount")}
          </a>
        </>
      }
    >
      {error ? <Notice tone="bad">{error}</Notice> : null}
      <form onSubmit={submit} className="auth-form">
        <div className="field">
          <label htmlFor="login-email">{t("auth.email")}</label>
          <input
            id="login-email"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoComplete="username"
            required
          />
        </div>
        <PasswordField
          id="login-password"
          label={t("auth.password")}
          value={password}
          onChange={setPassword}
          autoComplete="current-password"
        />
        <button className="btn btn-primary btn-block" type="submit" disabled={busy}>
          {busy ? t("auth.signingIn") : t("auth.signIn")}
        </button>
      </form>
      <p className="auth-inline-link">
        <a className="link" href="#/reset">
          {t("auth.forgotPassword")}
        </a>
      </p>
    </AuthFrame>
  );
}

export function RegisterView() {
  const {t, refreshMe, navigate} = useApp();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (password.length < 12) {
      setError(t("auth.passwordShort"));
      return;
    }
    if (password !== confirm) {
      setError(t("auth.passwordMismatch"));
      return;
    }
    setBusy(true);
    try {
      await signUp({name: name.trim(), email: email.trim(), password});
      const next = await refreshMe();
      if (next) {
        navigate(next.workspaces.length > 0 ? "dashboard" : "onboarding");
      } else {
        setCreated(true);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("error.authFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame
      title={t("auth.registerTitle")}
      subtitle={t("auth.registerSubtitle")}
      footer={
        <>
          <span>{t("auth.haveAccount")}</span>
          <a className="link" href="#/login">
            {t("auth.signIn")}
          </a>
        </>
      }
    >
      {created ? (
        <Notice tone="ok" title={t("auth.accountCreated")}>
          <a className="link" href="#/login">
            {t("auth.signInAgain")}
          </a>
        </Notice>
      ) : (
        <>
          {error ? <Notice tone="bad">{error}</Notice> : null}
          <form onSubmit={submit} className="auth-form">
            <div className="field">
              <label htmlFor="register-name">{t("auth.name")}</label>
              <input
                id="register-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                autoComplete="name"
                required
                maxLength={200}
              />
            </div>
            <div className="field">
              <label htmlFor="register-email">{t("auth.email")}</label>
              <input
                id="register-email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                autoComplete="username"
                required
              />
            </div>
            <PasswordField
              id="register-password"
              label={t("auth.password")}
              value={password}
              onChange={setPassword}
              autoComplete="new-password"
              hint={t("auth.passwordShort")}
            />
            <PasswordField
              id="register-confirm"
              label={t("auth.confirmPassword")}
              value={confirm}
              onChange={setConfirm}
              autoComplete="new-password"
            />
            <button className="btn btn-primary btn-block" type="submit" disabled={busy}>
              {busy ? t("auth.registering") : t("auth.register")}
            </button>
          </form>
        </>
      )}
    </AuthFrame>
  );
}

export function ResetRequestView() {
  const {t} = useApp();
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await requestPasswordReset(email.trim());
      setSent(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("error.authFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame
      title={t("auth.resetTitle")}
      subtitle={t("auth.resetSubtitle")}
      footer={
        <a className="link" href="#/login">
          {t("auth.backToSignIn")}
        </a>
      }
    >
      {sent ? (
        <Notice tone="ok" title={t("auth.resetSent")}>
          <a className="link" href="#/login">
            {t("auth.backToSignIn")}
          </a>
        </Notice>
      ) : (
        <>
          {error ? <Notice tone="bad">{error}</Notice> : null}
          <form onSubmit={submit} className="auth-form">
            <div className="field">
              <label htmlFor="reset-email">{t("auth.email")}</label>
              <input
                id="reset-email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                autoComplete="username"
                required
              />
            </div>
            <button className="btn btn-primary btn-block" type="submit" disabled={busy}>
              {busy ? t("auth.sending") : t("auth.sendReset")}
            </button>
          </form>
        </>
      )}
    </AuthFrame>
  );
}

export function ResetPasswordView({token}: {token?: string}) {
  const {t} = useApp();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (!token) {
      setError(t("auth.resetInvalid"));
      return;
    }
    if (password.length < 12) {
      setError(t("auth.passwordShort"));
      return;
    }
    if (password !== confirm) {
      setError(t("auth.passwordMismatch"));
      return;
    }
    setBusy(true);
    try {
      await resetPassword(token, password);
      setDone(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("error.token"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame
      title={t("auth.resetPasswordTitle")}
      subtitle={t("auth.resetPasswordSubtitle")}
      footer={
        <a className="link" href="#/login">
          {t("auth.backToSignIn")}
        </a>
      }
    >
      {!token ? (
        <Notice tone="bad" title={t("auth.resetInvalid")}>
          <a className="link" href="#/reset">
            {t("auth.sendReset")}
          </a>
        </Notice>
      ) : done ? (
        <Notice tone="ok" title={t("auth.resetDone")}>
          <a className="link" href="#/login">
            {t("auth.backToSignIn")}
          </a>
        </Notice>
      ) : (
        <>
          {error ? <Notice tone="bad">{error}</Notice> : null}
          <form onSubmit={submit} className="auth-form">
            <PasswordField
              id="new-password"
              label={t("auth.newPassword")}
              value={password}
              onChange={setPassword}
              autoComplete="new-password"
              hint={t("auth.passwordShort")}
            />
            <PasswordField
              id="new-password-confirm"
              label={t("auth.confirmPassword")}
              value={confirm}
              onChange={setConfirm}
              autoComplete="new-password"
            />
            <button className="btn btn-primary btn-block" type="submit" disabled={busy}>
              {busy ? t("auth.resetting") : t("auth.resetPassword")}
            </button>
          </form>
        </>
      )}
    </AuthFrame>
  );
}

export function LogoutView() {
  const {t, me, signOut} = useApp();
  const [busy, setBusy] = useState(false);

  return (
    <AuthFrame title={t("auth.logoutTitle")} subtitle={t("auth.logoutSubtitle")}>
      {me ? (
        <div className="logout-identity">
          <span className="avatar" aria-hidden="true">
            {me.user.name.slice(0, 1).toUpperCase()}
          </span>
          <div>
            <p>{me.user.name}</p>
            <p className="row-sub">{me.user.email}</p>
          </div>
        </div>
      ) : null}
      <button
        type="button"
        className="btn btn-primary btn-block"
        onClick={() => {
          setBusy(true);
          void signOut().finally(() => setBusy(false));
        }}
        disabled={busy}
      >
        {busy ? t("auth.loggingOut") : t("auth.logout")}
      </button>
      <p className="auth-inline-link">
        <a className="link" href="#/dashboard">
          {t("common.cancel")}
        </a>
      </p>
    </AuthFrame>
  );
}
