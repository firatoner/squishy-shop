"use client";

import { useRef, useState, type FormEvent } from "react";

export default function AccountSecurity() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [confirmLogout, setConfirmLogout] = useState(false);
  const locked = useRef(false);

  async function request(action: "password-change" | "logout-all", body: Record<string, string>) {
    if (locked.current) return false;
    locked.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch(`/api/${action}`, {
        method: "POST", credentials: "same-origin", cache: "no-store",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      if (response.status === 401) { window.location.reload(); return false; }
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result.ok !== true) throw new Error(typeof result.error === "string" ? result.error : typeof result.message === "string" ? result.message : "İşlem tamamlanamadı. Tekrar deneyin.");
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "İşlem tamamlanamadı.");
      return false;
    } finally { locked.current = false; setBusy(false); }
  }

  async function change(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const currentPassword = String(data.get("currentPassword") ?? "");
    const newPassword = String(data.get("newPassword") ?? "");
    if (newPassword !== data.get("confirmPassword")) { setError("Yeni şifreler eşleşmiyor."); setMessage(""); return; }
    if (await request("password-change", { currentPassword, newPassword })) {
      form.reset();
      setMessage("Şifreniz yenilendi. Diğer cihazlardaki oturumlar kapatıldı.");
    }
  }

  return <section className="panel" aria-labelledby="security-title">
    <h2 id="security-title">Hesap güvenliği</h2>
    <p className="subtle">Bu ayarlar yalnız kendi hesabınızı etkiler. Şifrenizi değiştirince diğer cihazlardaki oturumlar kapanır.</p>
    <form className="form" onSubmit={change}>
      <label>Mevcut şifre<input type="password" name="currentPassword" autoComplete="current-password" required maxLength={128} disabled={busy} /></label>
      <div className="form-row">
        <label>Yeni şifre<input type="password" name="newPassword" autoComplete="new-password" required minLength={12} maxLength={128} disabled={busy} /></label>
        <label>Yeni şifre (tekrar)<input type="password" name="confirmPassword" autoComplete="new-password" required minLength={12} maxLength={128} disabled={busy} /></label>
      </div>
      <p className="subtle">En az 12 karakter kullanın. Benzersiz bir şifre seçin.</p>
      <div className="actions"><button type="submit" disabled={busy}>Şifreyi değiştir</button></div>
    </form>
    <hr />
    <h3>Tüm cihazlarda oturumu kapat</h3>
    <p className="subtle">Bu cihaz dahil, kendi hesabınızın açık oturumlarını sonlandırır. Diğer ortağın hesabı etkilenmez.</p>
    <div className="actions">
      {!confirmLogout ? <button type="button" className="quiet" onClick={() => setConfirmLogout(true)} disabled={busy}>Tüm cihazlardan çık</button> : <>
        <button type="button" disabled={busy} onClick={async () => { if (await request("logout-all", {})) window.location.reload(); }}>Onayla ve çık</button>
        <button type="button" className="quiet" disabled={busy} onClick={() => setConfirmLogout(false)}>Vazgeç</button>
      </>}
    </div>
    {message && <p className="notice" role="status">{message}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </section>;
}
