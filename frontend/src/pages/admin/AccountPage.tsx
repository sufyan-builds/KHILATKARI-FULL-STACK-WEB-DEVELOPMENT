import { useState, type FormEvent } from "react";
import PageHead from "../../components/admin/PageHead";
import { notify } from "../../components/admin/feedback";
import { apiErrorMessage } from "../../services/api";
import { authService } from "../../services/auth";

const MIN = 12;

export default function AccountPage() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next.length < MIN) return setError(`Use at least ${MIN} characters for the new password.`);
    if (next !== again) return setError("The two new passwords do not match.");
    setError("");
    setSaving(true);
    try {
      await authService.changePassword(current, next);
      setCurrent("");
      setNext("");
      setAgain("");
      notify.ok("Password changed. Other devices have been signed out.");
    } catch (err) {
      setError(apiErrorMessage(err, "The password could not be changed. Please try again."));
    } finally {
      setSaving(false);
    }
  };

  const field = (id: string, label: string, value: string, set: (v: string) => void, autoComplete: string, hint?: string) => (
    <div>
      <label htmlFor={id} className="form-label">{label}</label>
      <input id={id} type="password" required autoComplete={autoComplete} value={value} onChange={(e) => set(e.target.value)} className="form-input" aria-describedby={hint ? `${id}-hint` : undefined} />
      {hint && <p id={`${id}-hint`} className="text-xs text-text-secondary mt-1.5">{hint}</p>}
    </div>
  );

  return (
    <div className="max-w-7xl mx-auto">
      <PageHead title="My account" note={<>Signed in as <strong>{authService.getUsername()}</strong></>} />
      <form onSubmit={submit} className="panel p-6 md:p-8 max-w-lg space-y-5">
        <h2 className="font-display text-xl">Change password</h2>
        {error && <p role="alert" className="notice-error">{error}</p>}
        <input type="text" name="username" autoComplete="username" value={authService.getUsername()} readOnly hidden />
        {field("current-password", "Current password", current, setCurrent, "current-password")}
        {field("new-password", "New password", next, setNext, "new-password", `At least ${MIN} characters. Three or four unrelated words work well.`)}
        {field("repeat-password", "New password again", again, setAgain, "new-password")}
        <button type="submit" className="btn-primary" disabled={saving}>{saving ? "Saving..." : "Change password"}</button>
      </form>
    </div>
  );
}
