import { Copy, Check, AlertTriangle, RefreshCw, Loader2, X as XIcon } from 'lucide-react';
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react';
import { useEffect, useRef, useState } from 'react';
import type { LucideIcon } from 'lucide-react';
import { ApiError } from '../lib/api';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
type Size = 'sm' | 'md';

export function Button({
  variant = 'secondary', size = 'md', icon: Icon, loading, children, className = '', ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant; size?: Size; icon?: LucideIcon; loading?: boolean;
}) {
  return (
    <button
      {...props}
      disabled={props.disabled || loading}
      className={`button button-${variant} button-${size} ${className}`.trim()}
    >
      {loading ? <Loader2 size={15} className="spin" aria-hidden /> : Icon ? <Icon size={15} aria-hidden /> : null}
      {children ? <span>{children}</span> : null}
    </button>
  );
}

export function IconButton({
  label, icon: Icon, ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; icon: LucideIcon }) {
  return (
    <button {...props} className={`icon-button ${props.className ?? ''}`.trim()} aria-label={label} title={label}>
      <Icon size={16} aria-hidden />
    </button>
  );
}

type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info';

export function Badge({ tone = 'neutral', children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return <span className={`badge badge-${tone}`} title={title}>{children}</span>;
}

export function Dot({ tone = 'neutral' }: { tone?: Tone }) {
  return <span className={`dot dot-${tone}`} aria-hidden />;
}

export function Panel({ children, className = '', title, actions }: {
  children: ReactNode; className?: string; title?: ReactNode; actions?: ReactNode;
}) {
  return (
    <section className={`panel ${className}`.trim()}>
      {(title || actions) && (
        <header className="panel-header">
          {typeof title === 'string' ? <h2>{title}</h2> : title}
          {actions ? <div className="panel-actions">{actions}</div> : null}
        </header>
      )}
      {children}
    </section>
  );
}

export function PageHeader({ title, description, eyebrow, actions }: {
  title: string; description?: ReactNode; eyebrow?: ReactNode; actions?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div className="page-heading">
        {eyebrow ? <div className="eyebrow">{eyebrow}</div> : null}
        <h1>{title}</h1>
        {description ? <p className="page-description">{description}</p> : null}
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </header>
  );
}

export function StatCard({ label, value, detail, icon: Icon, onClick }: {
  label: string; value: number | string; detail?: string; icon: LucideIcon; onClick?: () => void;
}) {
  const content = (
    <>
      <div className="stat-top">
        <span>{label}</span>
        <Icon size={16} aria-hidden />
      </div>
      <strong className="stat-value">{value}</strong>
      {detail ? <span className="stat-detail">{detail}</span> : null}
    </>
  );
  return onClick
    ? <button type="button" className="stat-card stat-card-button" onClick={onClick}>{content}</button>
    : <div className="stat-card">{content}</div>;
}

export function Field({ label, hint, error, children, htmlFor }: {
  label: string; hint?: string; error?: string; children: ReactNode; htmlFor?: string;
}) {
  return (
    <div className="field">
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {error ? <span className="field-error">{error}</span> : hint ? <span className="field-hint">{hint}</span> : null}
    </div>
  );
}

export function TextInput({ className = '', ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`input ${className}`.trim()} />;
}

export function TextArea({ className = '', ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={`input textarea ${className}`.trim()} />;
}

export function Select({ className = '', ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={`input select ${className}`.trim()} />;
}

export function Checkbox({ label, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: ReactNode }) {
  return (
    <label className="checkbox">
      <input type="checkbox" {...props} />
      <span>{label}</span>
    </label>
  );
}

export function SearchInput({ value, onChange, placeholder = 'Search', label = 'Search' }: {
  value: string; onChange: (value: string) => void; placeholder?: string; label?: string;
}) {
  return (
    <div className="search-input">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden>
        <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="2" />
        <path d="m20 20-3.5-3.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
      <input
        aria-label={label}
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

export function EmptyState({ icon: Icon, title, body, action }: {
  icon: LucideIcon; title: string; body?: ReactNode; action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <div className="empty-icon"><Icon size={22} aria-hidden /></div>
      <h3>{title}</h3>
      {body ? <p>{body}</p> : null}
      {action ? <div className="empty-action">{action}</div> : null}
    </div>
  );
}

export function ErrorState({ error, retry, compact = false }: {
  error: Error; retry?: () => void; compact?: boolean;
}) {
  const unauthorized = error instanceof ApiError && error.unauthorized;
  const unavailable = error instanceof ApiError && error.unavailable;
  return (
    <div className={`error-state ${compact ? 'error-compact' : ''}`.trim()} role="alert">
      <AlertTriangle size={18} aria-hidden />
      <div>
        <strong>{unauthorized ? 'Authentication failed' : unavailable ? 'Backend unavailable' : 'Something went wrong'}</strong>
        <p>{error.message}</p>
        {unauthorized ? (
          <p className="muted">
            The dashboard uses the local admin token. Check that
            <code> %LOCALAPPDATA%\AgentMemory\admin-token </code> belongs to this backend.
          </p>
        ) : null}
      </div>
      {retry ? <Button size="sm" icon={RefreshCw} onClick={retry}>Retry</Button> : null}
    </div>
  );
}

export function Skeleton({ lines = 3, className = '' }: { lines?: number; className?: string }) {
  return (
    <div className={`skeleton ${className}`.trim()} aria-hidden>
      {Array.from({ length: lines }, (_, index) => (
        <span key={index} style={{ width: `${index === lines - 1 ? 55 : 100 - (index % 3) * 12}%` }} />
      ))}
    </div>
  );
}

export function LoadingList({ rows = 4 }: { rows?: number }) {
  return (
    <div className="loading-list" aria-label="Loading">
      {Array.from({ length: rows }, (_, index) => (
        <div className="loading-row" key={index}><Skeleton lines={2} /><Skeleton lines={2} /></div>
      ))}
    </div>
  );
}

export function Modal({ open, title, description, onClose, children, footer, width = '560px' }: {
  open: boolean; title: string; description?: ReactNode; onClose: () => void;
  children: ReactNode; footer?: ReactNode; width?: string;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    // The close handler changes identity on every render. Keep it in a ref so
    // typing in a field never re-runs this effect and steals focus.
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') closeRef.current(); };
    document.addEventListener('keydown', onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusable = dialogRef.current?.querySelector<HTMLElement>('input:not([type=hidden]), textarea, select, button');
    focusable?.focus();
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previous;
    };
  }, [open]);

  if (!open) return null;
  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        style={{ maxWidth: width }}
        ref={dialogRef}
      >
        <header className="modal-header">
          <div>
            <h2>{title}</h2>
            {description ? <p className="muted">{description}</p> : null}
          </div>
          <IconButton label="Close" icon={XIcon} onClick={onClose} />
        </header>
        <div className="modal-body">{children}</div>
        {footer ? <footer className="modal-footer">{footer}</footer> : null}
      </div>
    </div>
  );
}


export function ConfirmDialog({
  open, title, body, confirmLabel = 'Confirm', danger = false, busy = false, onCancel, onConfirm,
}: {
  open: boolean; title: string; body: ReactNode; confirmLabel?: string;
  danger?: boolean; busy?: boolean; onCancel: () => void; onConfirm: () => void;
}) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={onCancel}
      width="440px"
      footer={(
        <>
          <Button onClick={onCancel} disabled={busy}>Cancel</Button>
          <Button variant={danger ? 'danger' : 'primary'} loading={busy} onClick={onConfirm}>{confirmLabel}</Button>
        </>
      )}
    >
      <div className="confirm-body">{body}</div>
    </Modal>
  );
}

export function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };
  return (
    <Button size="sm" variant="ghost" icon={copied ? Check : Copy} onClick={copy} aria-live="polite">
      {copied ? 'Copied' : label}
    </Button>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: {
  tabs: { id: T; label: string; count?: number }[]; value: T; onChange: (id: T) => void;
}) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          role="tab"
          aria-selected={value === tab.id}
          className={value === tab.id ? 'tab active' : 'tab'}
          onClick={() => onChange(tab.id)}
          type="button"
        >
          {tab.label}
          {tab.count !== undefined ? <span className="tab-count">{tab.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function Pagination({ page, pageSize, total, onPage }: {
  page: number; pageSize: number; total: number; onPage: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) return null;
  return (
    <div className="pagination">
      <Button size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</Button>
      <span>Page {page} of {pages}</span>
      <Button size="sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</Button>
    </div>
  );
}

export function Priority({ value }: { value: number }) {
  return (
    <span className="priority" title={`Priority ${value} of 5`} aria-label={`Priority ${value} of 5`}>
      {Array.from({ length: 5 }, (_, index) => (
        <i key={index} className={index < value ? 'on' : ''} />
      ))}
    </span>
  );
}
