import React, { useEffect, useState } from "react";
import { Loader2, Save, Search } from "lucide-react";
import { api } from "../api.js";
import "./admin-image-search-settings.css";

export default function AdminImageSearchSettings({ language, settings, ready, onSaved }) {
  const vi = language === "vi";
  const [free, setFree] = useState(String(settings.imageSearchFreeDailyLimit));
  const [pro, setPro] = useState(String(settings.imageSearchProDailyLimit));
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    setFree(String(settings.imageSearchFreeDailyLimit));
    setPro(String(settings.imageSearchProDailyLimit));
  }, [settings.imageSearchFreeDailyLimit, settings.imageSearchProDailyLimit]);

  async function submit(event) {
    event.preventDefault();
    if (busy || !ready) return;
    setError(""); setSaved(false);
    if (![free, pro].every(value => /^\d+$/.test(value) && Number(value) <= 100000)) {
      setError(vi ? "Nhập số nguyên từ 0 đến 100.000." : "Enter whole numbers from 0 to 100,000.");
      return;
    }
    setBusy(true);
    try {
      const result = await api("/api/settings", { method: "POST", body: JSON.stringify({
        imageSearchFreeDailyLimit: Number(free), imageSearchProDailyLimit: Number(pro),
      }) });
      onSaved({ imageSearchFreeDailyLimit: result.settings.imageSearchFreeDailyLimit,
        imageSearchProDailyLimit: result.settings.imageSearchProDailyLimit });
      setSaved(true);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  return <section className="adminImageSearchSettings" aria-labelledby="image-search-limits-title">
    <h3 id="image-search-limits-title"><Search size={17} /> {vi ? "Giới hạn tìm ảnh mỗi ngày" : "Daily image search limits"}</h3>
    <form className="adminImageSearchQuotaForm" onSubmit={submit}>
      <label>Free · {vi ? "lượt/ngày" : "searches/day"}
        <input type="number" min="0" max="100000" step="1" required value={free} disabled={busy || !ready}
          onChange={event => { setFree(event.target.value); setSaved(false); }} />
      </label>
      <label>Subscription · {vi ? "lượt/ngày" : "searches/day"}
        <input type="number" min="0" max="100000" step="1" required value={pro} disabled={busy || !ready}
          onChange={event => { setPro(event.target.value); setSaved(false); }} />
      </label>
      <button type="submit" className="smallButton" disabled={busy || !ready}>
        {busy ? <Loader2 size={15} className="spin" /> : <Save size={15} />}{vi ? "Lưu giới hạn" : "Save limits"}
      </button>
    </form>
    <p className="muted">{vi ? "0: tạm dừng nhóm. Reset 00:00 giờ Việt Nam. Admin không giới hạn." : "0: pause this tier. Resets at 00:00 Vietnam time. Admins are unlimited."}</p>
    {saved && <p className="success" role="status">{vi ? "Đã lưu giới hạn tìm ảnh." : "Image search limits saved."}</p>}
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}
