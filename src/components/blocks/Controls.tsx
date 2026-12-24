import { bindControls } from '../../core/blocks/context';
import { Component, useLayoutEffect, useRef, type ReactNode } from 'react';
import { FiChevronRight, FiMinus, FiPlus, FiBox } from 'react-icons/fi';
import { useLanguageStore, useThemeStore } from '../../stores';
import { record, reload, useBlocks, write } from '../../stores/blocks.store';
import { find, group, type BlockInstance, type LayoutDocument } from '../../core/blocks/layout';
import { check, limit, panels, type BlockContext, type BlockManifest } from '../../core/blocks/protocol';
import { blockMessages } from './messages';
import './blocks.css';
export function useLabels() {
  const { locale, t } = useLanguageStore();
  const text = blockMessages[locale];
  // Keep the existing two-argument API for callers outside blocks.
  const tr = (zh: string, en: string, zhHant = zh, ja = en) => ({ en, zh, zhHant, ja })[locale];
  const system: Record<string, string> = {
    sidebar: text.sidebar,
    editor: text.editor,
    chat: text.chat,
    settings: t('settings'),
  };
  const label = (id: string, s?: LayoutDocument) =>
    system[id] ??
    (id in panels ? t(panels[id as keyof typeof panels]) : (s?.manifests.find((m) => m.id === id)?.name ?? id));
  const zone = {
    menu: t('panels'),
    workspace: text.workspace,
    top: text.top,
    bottom: text.bottom,
  };
  return { tr, label, zone, text, closeLabel: t('close'), locale };
}
function BlockError({ retry, disable }: { retry: () => void; disable: () => void }) {
  const { text } = useLabels();
  return (
    <div className="cc-controls" role="alert">
      {text.failed} <button onClick={retry}>{text.retry}</button>
      <button onClick={disable}>{text.disable}</button>
    </div>
  );
}
export class BlockBoundary extends Component<{ children: ReactNode; disable: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <BlockError retry={() => this.setState({ failed: false })} disable={this.props.disable} />
    ) : (
      this.props.children
    );
  }
}
function Controls({ m, b, preview }: { m: BlockManifest; b: BlockInstance; preview: boolean }) {
  const { text } = useLabels();
  const theme = useThemeStore((s) => (m.permissions.includes('theme.read') ? s.resolved : undefined));
  const ref = useRef<ReturnType<typeof bindControls>>();
  useLayoutEffect(() => {
    const session = bindControls(m, b.values, theme, (e) => {
      void write((s) => {
        const live = s.layout.manifests.find((x) => x.id === m.id);
        check(live && JSON.stringify(live) === JSON.stringify(m));
        find(s.layout, m.id).values[e.index] = e.value;
      });
    });
    ref.current = session;
    if (!preview) session.resume();
    return () => {
      session.dispose();
      ref.current = undefined;
    };
  }, [m, b.values, theme, preview]);
  const ctx: BlockContext = { theme, values: b.values, emit: (e) => ref.current?.context.emit(e) };
  return (
    <fieldset disabled={preview} className="cc-controls">
      {m.controls.map((c, i) => {
        const v = ctx.values[i];
        const send = (value: number) => ctx.emit({ type: 'control.change', index: i, value });
        if (c.type === 'check')
          return (
            <label key={i}>
              <input type="checkbox" checked={!!v} onChange={(e) => send(Number(e.target.checked))} />
              {c.label}
            </label>
          );
        if (c.type === 'select')
          return (
            <label key={i}>
              {c.label}
              <select value={v} onChange={(e) => send(Number(e.target.value))}>
                {c.options.map((o, j) => (
                  <option key={j} value={j}>
                    {o}
                  </option>
                ))}
              </select>
            </label>
          );
        if (c.type === 'counter')
          return (
            <div key={i} className="cc-row">
              <span className="cc-grow">{c.label}</span>
              <button aria-label={c.label + ' −'} disabled={!v} onClick={() => send(v - 1)}>
                <FiMinus />
              </button>
              <output>{v}</output>
              <button aria-label={c.label + ' +'} disabled={v >= limit(c)} onClick={() => send(v + 1)}>
                <FiPlus />
              </button>
            </div>
          );
        return (
          <p key={i}>
            {c.label}{' '}
            {c.type === 'status' && <b>{ctx.theme === 'dark' ? text.dark : text.light}</b>}
          </p>
        );
      })}
    </fieldset>
  );
}
export function Widget({ s, b, preview = false }: { s: LayoutDocument; b: BlockInstance; preview?: boolean }) {
  const m = s.manifests.find((m) => m.id === b.id);
  const { text } = useLabels();
  const disable = () => {
    if (!preview)
      void write((d) => {
        find(d.layout, b.id).visible = false;
      });
  };
  if (!m)
    return (
      <div className="cc-controls" role="alert">
        {b.id} · {text.missingExtension}
        <button onClick={reload}>{text.retry}</button>
        <button onClick={disable}>{text.disable}</button>
      </div>
    );
  return (
    <div className="cc-widget" data-widget={b.id}>
      <button
        className="cc-row"
        disabled={preview}
        aria-expanded={!b.collapsed}
        onClick={() =>
          void write((d) => {
            find(d.layout, b.id).collapsed = !b.collapsed;
          })
        }
      >
        <FiBox />
        <strong className="cc-grow">{m.name}</strong>
        <small>{b.id.startsWith('ai.') ? 'AI' : text.extension}</small>
        <FiChevronRight className="cc-chevron" />
      </button>
      {!b.collapsed && (
        <BlockBoundary disable={disable}>
          <Controls m={m} b={b} preview={preview} />
        </BlockBoundary>
      )}
    </div>
  );
}
export function usePanelLayout() {
  const s = useBlocks((s) => s.data.layout);
  const classic = useBlocks((s) => s.classic);
  return {
    s,
    classic,
    ordered: <T extends { key: string }>(items: T[]) =>
      classic
        ? items
        : group(s, 'menu')
            .filter((b) => b.visible)
            .flatMap((b) => items.filter((p) => p.key === b.id)),
  };
}
export function Dock({
  zone,
  items,
}: {
  zone: 'top' | 'bottom';
  items: { key: string; label: string; open: boolean; toggle: () => void; icon: ReactNode }[];
}) {
  const { s, classic } = usePanelLayout();
  const blocks = group(s, zone).filter((b) => b.visible);
  if (classic || !blocks.length) return null;
  return (
    <div className="cc-dock" data-zone={zone}>
      {blocks.map((b) => {
        const p = items.find((p) => p.key === b.id);
        return p ? (
          <button
            className="cc-row"
            key={b.id}
            aria-pressed={p.open}
            onClick={(e) => {
              if (e.isTrusted && !p.open) record(p.key, 'opens');
              p.toggle();
            }}
          >
            {p.icon}
            <span className="truncate">{p.label}</span>
          </button>
        ) : (
          <Widget s={s} b={b} key={b.id} />
        );
      })}
    </div>
  );
}
