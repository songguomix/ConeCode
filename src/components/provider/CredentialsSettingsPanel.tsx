import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  FiKey, FiPlus, FiSearch, FiServer, FiGlobe, FiDatabase, FiLock, FiEdit3, FiTrash2,
  FiEye, FiEyeOff, FiShield, FiX, FiCheck, FiRefreshCw, FiAlertTriangle, FiCopy,
} from 'react-icons/fi';
import { useLanguageStore } from '../../stores';
import type { CredentialCategory, CredentialSummary } from '../../../electron/credentialVault';

interface DraftForm {
  name: string;
  category: CredentialCategory;
  host: string;
  port: string;
  username: string;
  password: string;
  url: string;
  notes: string;
  allowAi: boolean;
}

const emptyDraft = (): DraftForm => ({
  name: '', category: 'server', host: '', port: '', username: '',
  password: '', url: '', notes: '', allowAi: true,
});

const inputCls =
  'w-full min-w-0 bg-[var(--bg-1)] border border-[var(--border)] rounded-xl px-3 py-2 text-xs sm:text-sm text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none focus:border-[var(--accent)] focus:ring-2 focus:ring-[color-mix(in_srgb,var(--accent)_20%,transparent)] transition-all';

const CATEGORIES: { value: CredentialCategory; labelKey: string; Icon: typeof FiServer }[] = [
  { value: 'server', labelKey: 'credCatServer', Icon: FiServer },
  { value: 'website', labelKey: 'credCatWebsite', Icon: FiGlobe },
  { value: 'database', labelKey: 'credCatDatabase', Icon: FiDatabase },
  { value: 'api', labelKey: 'credCatApi', Icon: FiKey },
  { value: 'other', labelKey: 'credCatOther', Icon: FiLock },
];

const categoryMeta = (value: CredentialCategory) => CATEGORIES.find((c) => c.value === value) || CATEGORIES[0];

const defaultPortForCategory = (category: CredentialCategory) => {
  if (category === 'server') return '22';
  if (category === 'database') return '3306';
  return '';
};

const generatePassword = () => {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*_-+=';
  const values = new Uint32Array(20);
  if (typeof crypto === 'undefined' || typeof crypto.getRandomValues !== 'function') {
    throw new Error('Secure random generation is unavailable.');
  }
  crypto.getRandomValues(values);
  return Array.from(values, (value) => alphabet[value % alphabet.length]).join('');
};

const copyText = async (value: string) => {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const helper = document.createElement('textarea');
  helper.value = value;
  helper.style.position = 'fixed';
  helper.style.opacity = '0';
  document.body.appendChild(helper);
  helper.select();
  try {
    if (!document.execCommand('copy')) throw new Error('Copy failed.');
  } finally {
    helper.remove();
  }
};

function FormField({
  id,
  label,
  required = false,
  children,
}: {
  id: string;
  label: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label htmlFor={id} className="min-w-0 space-y-1">
      <span className="flex items-center gap-1 text-[11px] font-medium text-[var(--text-secondary)]">
        {label}
        {required && <span aria-hidden="true" className="text-[var(--error)]">*</span>}
      </span>
      {children}
    </label>
  );
}

export default function CredentialsSettingsPanel() {
  const { t } = useLanguageStore();
  const api = (typeof window !== 'undefined' ? window.electronAPI?.credentials : undefined);

  const [items, setItems] = useState<CredentialSummary[]>([]);
  const [encrypted, setEncrypted] = useState(true);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [draft, setDraft] = useState<DraftForm>(emptyDraft);
  const [showFormPw, setShowFormPw] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  const [passwordCopied, setPasswordCopied] = useState(false);

  const reload = useCallback(async () => {
    if (!api) { setLoading(false); return; }
    try {
      const res = await api.list();
      setItems(Array.isArray(res?.items) ? res.items : []);
      setEncrypted(res?.encrypted !== false);
      setError('');
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => { void reload(); }, [reload]);

  const openAdd = () => {
    setEditingId(null);
    setDraft(emptyDraft());
    setShowFormPw(false);
    setPasswordCopied(false);
    setFormOpen(true);
    setStatus('');
    setError('');
  };

  const openEdit = async (item: CredentialSummary) => {
    if (!api || busyId) return;
    setBusyId(item.id);
    setError('');
    try {
      const full = await api.get(item.id);
      if (!full) { setError(t('credEmpty')); return; }
      setEditingId(full.id);
      setDraft({
        name: full.name, category: full.category, host: full.host, port: full.port,
        username: full.username, password: full.password, url: full.url,
        notes: full.notes, allowAi: full.allowAi,
      });
      setShowFormPw(false);
      setPasswordCopied(false);
      setFormOpen(true);
      setStatus('');
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleCategoryChange = (category: CredentialCategory) => {
    setDraft((current) => ({
      ...current,
      category,
      port: !current.port || current.port === defaultPortForCategory(current.category)
        ? defaultPortForCategory(category)
        : current.port,
    }));
  };

  const handleGeneratePassword = () => {
    try {
      const password = generatePassword();
      setDraft((current) => ({ ...current, password }));
      setShowFormPw(true);
      setPasswordCopied(false);
      setError('');
    } catch {
      setError(t('credGenerateUnavailable'));
    }
  };

  const handleCopyPassword = async () => {
    if (!draft.password) return;
    try {
      await copyText(draft.password);
      setPasswordCopied(true);
      setError('');
    } catch (e: any) {
      setError(e?.message || String(e));
    }
  };

  const handleSave = async () => {
    if (!api || saving || !draft.name.trim()) return;
    setSaving(true);
    setError('');
    try {
      const res = await api.save({
        ...(editingId ? { id: editingId } : {}),
        ...draft,
        name: draft.name.trim(),
        host: draft.host.trim(),
        port: draft.port.trim(),
      });
      if (!res.ok) { setError(res.error); return; }
      await reload();
      setFormOpen(false);
      setEditingId(null);
      setDraft(emptyDraft());
      setStatus(t('save') + ' ✓');
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!api || busyId) return;
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      return;
    }
    setBusyId(id);
    try {
      await api.remove(id);
      setConfirmDeleteId(null);
      setRevealed((prev) => { const next = { ...prev }; delete next[id]; return next; });
      if (editingId === id) { setFormOpen(false); setEditingId(null); }
      await reload();
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setBusyId(null);
    }
  };

  const toggleAllowAi = async (item: CredentialSummary) => {
    if (!api || busyId) return;
    setBusyId(item.id);
    try {
      // Omitting password preserves the stored ciphertext.
      await api.save({ id: item.id, name: item.name, allowAi: !item.allowAi });
      await reload();
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setBusyId(null);
    }
  };

  const toggleReveal = async (id: string) => {
    if (!api || busyId) return;
    if (id in revealed) {
      setRevealed((prev) => { const next = { ...prev }; delete next[id]; return next; });
      return;
    }
    setBusyId(id);
    try {
      const full = await api.get(id);
      setRevealed((prev) => ({ ...prev, [id]: full?.password || '' }));
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setBusyId(null);
    }
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((it) =>
      [it.name, it.host, it.username, it.url, it.notes].some((v) => (v || '').toLowerCase().includes(q)),
    );
  }, [items, query]);

  const needsNetworkFields = draft.category === 'server' || draft.category === 'database';

  if (!api) {
    return (
      <div className="bg-[var(--bg-2)] border border-[var(--border)] rounded-2xl p-4 text-xs text-[var(--text-muted)]">
        {t('credUnavailable')}
      </div>
    );
  }

  return (
    <div className="space-y-3.5">
      {/* Top summary + actions */}
      <div className="bg-[var(--bg-2)] border border-[var(--border)] rounded-2xl p-4 shadow-2xs space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0 border border-[color-mix(in_srgb,var(--accent)_20%,transparent)]">
              <FiShield size={15} />
            </div>
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">{t('credSubtitle')}</p>
          </div>
          <button
            type="button"
            onClick={openAdd}
            className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[var(--accent)] text-on-solid text-xs font-medium hover:opacity-95 shadow-2xs cursor-pointer"
          >
            <FiPlus size={13} /> {t('credAdd')}
          </button>
        </div>
        <div className="flex items-center gap-2 flex-wrap text-[11px]">
          {encrypted ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--bg-1)] border border-[var(--border)] text-[var(--text-secondary)]">
              <FiLock size={10} className="text-[var(--success)]" /> {t('credEncrypted')}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-[var(--warning)]">
              <FiAlertTriangle size={12} /> {t('credPlainWarning')}
            </span>
          )}
          {status && <span role="status" className="text-[var(--success)]">{status}</span>}
        </div>
      </div>

      {error && (
        <p role="alert" className="text-xs text-[var(--error)] break-words bg-[var(--bg-2)] border border-[color-mix(in_srgb,var(--error)_35%,transparent)] rounded-xl px-3 py-2">
          {error}
        </p>
      )}

      {/* Add / edit form */}
      {formOpen && (
        <form
          onSubmit={(e) => { e.preventDefault(); void handleSave(); }}
          className="bg-[var(--bg-2)] border border-[color-mix(in_srgb,var(--accent)_35%,var(--border))] rounded-2xl p-4 shadow-2xs space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-sm text-[var(--text-primary)]">
              {editingId ? t('credEdit') : t('credAdd')}
            </span>
            <button
              type="button"
              onClick={() => { setFormOpen(false); setEditingId(null); }}
              aria-label={t('close')}
              className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--bg-1)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <FiX size={14} />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <FormField id="credential-name" label={t('credName')} required>
              <input
                id="credential-name"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                required maxLength={200}
                aria-label={t('credName')}
                placeholder={t('credNamePlaceholder')}
                autoFocus={!editingId}
                autoComplete="off"
                className={inputCls}
              />
            </FormField>
            <FormField id="credential-category" label={t('credCategory')}>
              <select
                id="credential-category"
                value={draft.category}
                onChange={(e) => handleCategoryChange(e.target.value as CredentialCategory)}
                aria-label={t('credCategory')}
                className={inputCls}
              >
                {CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value} className="bg-[var(--bg-2)] text-[var(--text-primary)]">
                    {t(c.labelKey)}
                  </option>
                ))}
              </select>
            </FormField>
            {needsNetworkFields && (
              <>
                <FormField id="credential-host" label={t('credHost')}>
                  <input
                    id="credential-host"
                    value={draft.host}
                    onChange={(e) => setDraft({ ...draft, host: e.target.value })}
                    aria-label={t('credHost')}
                    placeholder={`${t('credHost')} (192.168.1.10)`}
                    autoComplete="off"
                    spellCheck={false}
                    className={`${inputCls} font-mono`}
                  />
                </FormField>
                <FormField id="credential-port" label={t('credPort')}>
                  <input
                    id="credential-port"
                    value={draft.port}
                    onChange={(e) => setDraft({ ...draft, port: e.target.value.replace(/[^\d]/g, '').slice(0, 5) })}
                    aria-label={t('credPort')}
                    placeholder={`${t('credPort')} (22)`}
                    inputMode="numeric"
                    enterKeyHint="next"
                    className={`${inputCls} font-mono`}
                  />
                </FormField>
              </>
            )}
            <FormField id="credential-username" label={t('credUsername')}>
              <input
                id="credential-username"
                value={draft.username}
                onChange={(e) => setDraft({ ...draft, username: e.target.value })}
                aria-label={t('credUsername')}
                placeholder={t('credUsername')}
                autoComplete="username"
                spellCheck={false}
                className={inputCls}
              />
            </FormField>
            <FormField id="credential-password" label={t('credPassword')}>
              <div className="relative min-w-0">
                <input
                  id="credential-password"
                  value={draft.password}
                  onChange={(e) => { setDraft({ ...draft, password: e.target.value }); setPasswordCopied(false); }}
                  type={showFormPw ? 'text' : 'password'}
                  autoComplete={editingId ? 'current-password' : 'new-password'}
                  aria-label={t('credPassword')}
                  placeholder={t('credPasswordPlaceholder')}
                  className={`${inputCls} pr-24`}
                />
                <span className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
                  <button
                    type="button"
                    onClick={handleGeneratePassword}
                    aria-label={t('credGeneratePassword')}
                    title={t('credGeneratePassword')}
                    className="w-6 h-6 rounded-md flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--bg-2)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <FiRefreshCw size={12} />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCopyPassword()}
                    disabled={!draft.password}
                    aria-label={passwordCopied ? t('credPasswordCopied') : t('credCopyPassword')}
                    title={passwordCopied ? t('credPasswordCopied') : t('credCopyPassword')}
                    className="w-6 h-6 rounded-md flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--bg-2)] hover:text-[var(--text-primary)] disabled:opacity-40 cursor-pointer"
                  >
                    {passwordCopied ? <FiCheck size={12} className="text-[var(--success)]" /> : <FiCopy size={12} />}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowFormPw((v) => !v)}
                    aria-label={showFormPw ? t('credHidePassword') : t('credShowPassword')}
                    title={showFormPw ? t('credHidePassword') : t('credShowPassword')}
                    className="w-6 h-6 rounded-md flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--bg-2)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    {showFormPw ? <FiEyeOff size={13} /> : <FiEye size={13} />}
                  </button>
                </span>
              </div>
            </FormField>
          </div>
          <FormField id="credential-url" label={t('credUrl')}>
            <input
              id="credential-url"
              value={draft.url}
              onChange={(e) => setDraft({ ...draft, url: e.target.value })}
              aria-label={t('credUrl')}
              placeholder={t('credUrl')}
              inputMode="url"
              autoComplete="url"
              spellCheck={false}
              className={`${inputCls} font-mono`}
            />
          </FormField>
          <FormField id="credential-notes" label={t('credNotes')}>
            <textarea
              id="credential-notes"
              value={draft.notes}
              onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
              rows={2}
              aria-label={t('credNotes')}
              placeholder={t('credNotesPlaceholder')}
              className={`${inputCls} resize-y leading-relaxed`}
            />
          </FormField>
          <label className="flex items-start gap-2.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={draft.allowAi}
              onChange={(e) => setDraft({ ...draft, allowAi: e.target.checked })}
              className="mt-0.5 accent-[var(--accent)] rounded"
            />
            <span>
              <span className="block text-xs font-semibold text-[var(--text-primary)]">{t('credAllowAi')}</span>
              <span className="block text-[11px] text-[var(--text-muted)]">{t('credAllowAiHint')}</span>
            </span>
          </label>
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => { setFormOpen(false); setEditingId(null); }}
              className="px-3.5 py-1.5 rounded-xl bg-[var(--bg-1)] border border-[var(--border)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              {t('cancel')}
            </button>
            <button
              type="submit"
              disabled={saving || !draft.name.trim()}
              className="px-4 py-1.5 rounded-xl bg-[var(--accent)] text-on-solid text-xs font-medium hover:opacity-95 inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer shadow-2xs"
            >
              {saving ? <FiRefreshCw size={12} className="animate-spin" /> : <FiCheck size={12} />} {t('save')}
            </button>
          </div>
        </form>
      )}

      {/* Search */}
      {(items.length > 0 || query) && (
        <div className="relative">
          <FiSearch size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)] pointer-events-none" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label={t('credSearch')}
            placeholder={t('credSearch')}
            className={`${inputCls} pl-8`}
          />
        </div>
      )}

      {/* List */}
      {loading ? (
        <div className="bg-[var(--bg-2)] border border-[var(--border)] rounded-2xl p-6 flex items-center justify-center text-[var(--text-muted)]">
          <FiRefreshCw size={15} className="animate-spin" />
        </div>
      ) : items.length === 0 && !formOpen ? (
        <div className="bg-[var(--bg-2)] border border-dashed border-[var(--border)] rounded-2xl p-6 text-center space-y-2">
          <FiKey size={22} className="mx-auto text-[var(--text-muted)] opacity-70" />
          <div className="text-sm font-semibold text-[var(--text-primary)]">{t('credEmpty')}</div>
          <p className="text-xs text-[var(--text-muted)] max-w-md mx-auto leading-relaxed">{t('credEmptyHint')}</p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="bg-[var(--bg-2)] border border-[var(--border)] rounded-2xl p-4 text-xs text-[var(--text-muted)] text-center">
          {t('credNoMatch')}
        </div>
      ) : (
        <div className="space-y-2.5">
          {filtered.map((item) => {
            const { Icon, labelKey } = categoryMeta(item.category);
            const isRevealed = item.id in revealed;
            return (
              <div key={item.id} data-testid="credential-card" className="bg-[var(--bg-2)] border border-[var(--border)] rounded-2xl p-3.5 shadow-2xs space-y-2.5">
                <div className="flex items-start justify-between gap-2.5">
                  <div className="flex items-start gap-2.5 min-w-0 flex-1">
                    <div className="w-8 h-8 rounded-xl bg-[var(--bg-1)] border border-[var(--border)] flex items-center justify-center text-[var(--accent)] shrink-0">
                      <Icon size={15} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-semibold text-[var(--text-primary)] break-all">{item.name}</span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-[var(--bg-1)] text-[var(--text-muted)] border border-[var(--border)]">
                          {t(labelKey)}
                        </span>
                        <button
                          type="button"
                          onClick={() => void toggleAllowAi(item)}
                          disabled={busyId === item.id}
                          title={t('credAllowAiHint')}
                          className={`text-[10px] px-1.5 py-0.5 rounded-md border transition-colors cursor-pointer disabled:opacity-50 ${
                            item.allowAi
                              ? 'bg-[var(--accent-soft)] text-[var(--accent)] border-[color-mix(in_srgb,var(--accent)_30%,transparent)]'
                              : 'bg-[var(--bg-1)] text-[var(--text-muted)] border-[var(--border)]'
                          }`}
                        >
                          {item.allowAi ? t('credAiAllowed') : t('credAiBlocked')}
                        </button>
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--text-secondary)] font-mono">
                        {(item.host || item.port) && (
                          <span className="break-all">
                            {item.host || '—'}{item.port ? `:${item.port}` : ''}
                          </span>
                        )}
                        {item.username && <span className="break-all">{item.username}</span>}
                        <span className="inline-flex items-center gap-1.5 font-sans">
                          <span className="font-mono text-[var(--text-muted)] tracking-wider">
                            {item.hasPassword ? (isRevealed ? (revealed[item.id] || '—') : '••••••••') : '—'}
                          </span>
                          {item.hasPassword && (
                            <button
                              type="button"
                              onClick={() => void toggleReveal(item.id)}
                              aria-label={isRevealed ? t('credHidePassword') : t('credShowPassword')}
                              title={isRevealed ? t('credHidePassword') : t('credShowPassword')}
                              className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer p-0.5"
                            >
                              {isRevealed ? <FiEyeOff size={12} /> : <FiEye size={12} />}
                            </button>
                          )}
                        </span>
                      </div>

                      {item.url && (
                        <div className="mt-1 text-[11px] font-mono text-[var(--text-muted)] break-all">{item.url}</div>
                      )}
                      {item.notes && (
                        <div className="mt-1 text-[11px] text-[var(--text-secondary)] break-words [overflow-wrap:anywhere]">{item.notes}</div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => void openEdit(item)}
                      disabled={busyId === item.id}
                      title={t('edit')}
                      aria-label={t('edit')}
                      className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--bg-1)] hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
                    >
                      <FiEdit3 size={13} />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(item.id)}
                      disabled={busyId === item.id}
                      className={`h-7 rounded-lg px-2 flex items-center justify-center gap-1 text-xs transition-colors disabled:opacity-50 cursor-pointer ${
                        confirmDeleteId === item.id
                          ? 'bg-[var(--error)] text-on-solid font-medium'
                          : 'text-[var(--text-muted)] hover:bg-[var(--bg-1)] hover:text-[var(--error)]'
                      }`}
                    >
                      <FiTrash2 size={13} />
                      {confirmDeleteId === item.id && <span className="whitespace-nowrap">{t('credConfirmDelete')}</span>}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
