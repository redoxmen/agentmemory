import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { useApp } from '../state/AppContext';

export function Toasts() {
  const { toasts, dismissToast } = useApp();
  return (
    <div className="toast-stack" aria-live="polite">
      {toasts.map((toast) => {
        const Icon = toast.tone === 'success' ? CheckCircle2 : toast.tone === 'error' ? AlertTriangle : Info;
        return (
          <div key={toast.id} className={`toast toast-${toast.tone}`} role="status">
            <Icon size={17} aria-hidden />
            <div>
              <strong>{toast.title}</strong>
              {toast.detail ? <p>{toast.detail}</p> : null}
            </div>
            <button type="button" aria-label="Dismiss" onClick={() => dismissToast(toast.id)}>
              <X size={14} aria-hidden />
            </button>
          </div>
        );
      })}
    </div>
  );
}
