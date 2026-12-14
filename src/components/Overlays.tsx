import { useEffect } from "react";
import { X } from "lucide-react";
import { closeMenu, useUI } from "../store/ui";

export function Overlays() {
  const menu = useUI((s) => s.menu);
  const confirmState = useUI((s) => s.confirmState);
  const toasts = useUI((s) => s.toasts);

  useEffect(() => {
    if (!menu) return;
    const onDown = () => closeMenu();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeMenu();
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  useEffect(() => {
    if (!confirmState) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        confirmState.resolve(false);
        useUI.setState({ confirmState: null });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirmState]);

  return (
    <>
      {menu && (
        <div
          className="menu"
          style={{ left: menu.x, top: menu.y }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {menu.items.map((it, idx) =>
            it.separator ? (
              <hr key={idx} />
            ) : (
              <button
                key={idx}
                className={it.danger ? "danger" : undefined}
                disabled={it.disabled}
                onClick={() => {
                  closeMenu();
                  it.onClick?.();
                }}
              >
                {it.icon}
                <span className="ellipsis grow">{it.label}</span>
              </button>
            ),
          )}
        </div>
      )}

      {confirmState && (
        <div
          className="modal-backdrop"
          onClick={() => {
            confirmState.resolve(false);
            useUI.setState({ confirmState: null });
          }}
        >
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>{confirmState.title}</h2>
              <button
                className="icon-btn sm"
                onClick={() => {
                  confirmState.resolve(false);
                  useUI.setState({ confirmState: null });
                }}
              >
                <X />
              </button>
            </div>
            <div className="modal-body">{confirmState.body}</div>
            <div className="modal-foot">
              <button
                className="btn"
                onClick={() => {
                  confirmState.resolve(false);
                  useUI.setState({ confirmState: null });
                }}
              >
                Cancel
              </button>
              <button
                className={`btn ${confirmState.danger ? "danger" : "primary"}`}
                onClick={() => {
                  confirmState.resolve(true);
                  useUI.setState({ confirmState: null });
                }}
              >
                {confirmState.confirm ?? "Confirm"}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="toast-stack" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.text}
          </div>
        ))}
      </div>
    </>
  );
}
