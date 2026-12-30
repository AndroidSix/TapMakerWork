import { useEffect, useState } from "react";
import { Moon } from "lucide-react";

export function PreviewIdleSettings() {
  const api = window.tapMakerWork?.previewIdle;
  const [enabled, setEnabled] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void api?.get().then((value) => { if (active) setEnabled(value); })
      .catch(() => { if (active) setError("无法读取设置。"); });
    return () => { active = false; };
  }, [api]);

  if (!api || (window.tapMakerWork?.platform !== "darwin" && window.tapMakerWork?.platform !== "win32")) return null;
  return <section className="desktop-system-card" aria-labelledby="preview-idle-heading">
    <div className="desktop-card-heading"><div>
      <h3 id="preview-idle-heading">本地预览节能</h3>
      <p>仅在系统 30 分钟无键鼠操作、且 IDE 与游戏都不在前台时生效。停止前会提醒并等待至少 2 分钟，可通过操作键鼠保留。只处理本 IDE 启动的单机预览；停止后需手动重启，游戏内未保存状态会丢失。</p>
    </div></div>
    <label className="settings-switch-row"><span><Moon size={15} aria-hidden="true" /><strong>长时间闲置时自动停止本地预览</strong></span>
      <input type="checkbox" checked={enabled ?? true} disabled={enabled === undefined || busy} onChange={(event) => {
        setBusy(true);
        setError("");
        void api.set(event.target.checked).then(setEnabled).catch(() => setError("保存失败，请重试。"))
          .finally(() => setBusy(false));
      }} />
    </label>
    {error && <p role="alert">{error}</p>}
  </section>;
}
