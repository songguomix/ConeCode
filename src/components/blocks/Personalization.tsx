import Profiles from './Profiles';
import { useEffect, useState } from 'react';
import { FiLayout, FiRotateCcw, FiX } from 'react-icons/fi';
import { useChatStore, useUIStore } from '../../stores';
import {
  answer,
  classicMode,
  clear,
  configure,
  dismiss,
  edit,
  listen,
  reload,
  reset,
  resetAll,
  save,
  undo,
  useBlocks,
} from '../../stores/blocks.store';
import { decide, policy, type Decision, type Settings } from '../../core/blocks/adaptation';
import { panels } from '../../core/blocks/protocol';
import { useLabels } from './Controls';
import { BlockList, LayoutEditor, ProposalDialog } from './Editor';
function Reason({ d }: { d: Decision }) {
  const { label, text } = useLabels();
  return (
    <p>
      <strong>{label(d.id)}</strong> ·{' '}
      {text.usage(policy.days, d.days, d.uses)}{' '}
      · {text.order} #{d.index + 1} → #{d.index} ({label(d.before)})
    </p>
  );
}
function Suggestion({ d }: { d: Decision }) {
  const { text } = useLabels();
  return (
    <div>
      <Reason d={d} />
      <div className="cc-row">
        <button className="primary" onClick={() => void answer(d, 'accept')}>
          {text.apply}
        </button>
        <button onClick={() => void answer(d, 'reject')}>{text.ignore}</button>
        <button onClick={() => void answer(d, 'later')}>{text.later}</button>
        <button onClick={() => void configure({ sort: false })}>
          {text.stopSuggestions}
        </button>
      </div>
    </div>
  );
}
export function Personalization() {
  const { text, label, locale } = useLabels();
  const { data, classic, error } = useBlocks();
  const { layout, learning, restore } = data;
  const cfg = learning.settings;
  const [tab, setTab] = useState(0);
  const [confirm, setConfirm] = useState('');
  const suggestion = decide(layout, learning, Date.now());
  const pin = () => {
    const next = structuredClone(layout);
    next.blocks.forEach((b) => {
      if (b.zone !== 'workspace' || b.size) b.pinned = true;
    });
    void save(layout, next);
  };
  return (
    <div className="cc-ui">
      <div className="cc-row">
        <button
          className="primary"
          disabled={classic}
          onClick={() => {
            useUIStore.getState().toggleSettings();
            edit();
          }}
        >
          <FiLayout />
          {text.editLayout}
        </button>
        <button disabled={classic} onClick={() => void reset()}>
          <FiRotateCcw />
          {text.restore}
        </button>
        {restore && <button onClick={() => void undo(true)}>{text.undoRestore}</button>}
        {data.undo && data.undo.reason !== 'restore' && (
          <button onClick={() => void undo()}>{text.undoLayout}</button>
        )}
      </div>
      <p>
        {text.restoreHint}
      </p>
      {error && (
        <p role="alert">
          {text.error(error)} <button onClick={reload}>{text.reload}</button>
        </p>
      )}
      <label>
        <input type="checkbox" checked={classic} onChange={(e) => classicMode(e.target.checked)} />
        {text.classic}
      </label>
      {!classic && (
        <>
          <div className="cc-row cc-tabs">
            {[
              text.adaptation,
              text.blocks,
              text.history,
              text.layouts,
            ].map((n, i) => (
              <button key={i} aria-pressed={tab === i} onClick={() => setTab(i)}>
                {n}
              </button>
            ))}
          </div>
          {tab === 0 && (
            <>
              <section>
                <div className="cc-row">
                  <strong className="cc-grow">{text.mode}</strong>
                  <select
                    aria-label={text.mode}
                    value={cfg.mode}
                    onChange={(e) => void configure({ mode: e.target.value as Settings['mode'] })}
                  >
                    <option value="off">{text.off}</option>
                    <option value="suggest">{text.suggest}</option>
                    <option value="auto">{text.automatic}</option>
                  </select>
                </div>
                <p>
                  {text.privacy}
                </p>
                <div className="cc-row">
                  <button disabled={cfg.mode === 'off'} onClick={() => void configure({ paused: !cfg.paused })}>
                    {cfg.paused ? text.resume : text.pause}
                  </button>
                  <button onClick={pin}>{text.pinLayout}</button>
                </div>
                <label>
                  <input
                    type="checkbox"
                    checked={cfg.sort}
                    onChange={(e) => void configure({ sort: e.target.checked })}
                  />
                  {text.allowSort}
                </label>
                <details>
                  <summary>
                    {text.scope} · {9 - cfg.excluded.length}/9
                  </summary>
                  <div className="cc-row">
                    {Object.keys(panels).map((id) => (
                      <label key={id}>
                        <input
                          type="checkbox"
                          checked={!cfg.excluded.includes(id)}
                          onChange={(e) =>
                            void configure({
                              excluded: e.target.checked
                                ? cfg.excluded.filter((x) => x !== id)
                                : [...cfg.excluded, id],
                            })
                          }
                        />
                        {label(id)}
                      </label>
                    ))}
                  </div>
                </details>
              </section>
              <section>
                <strong>{text.currentSuggestion}</strong>
                {suggestion ? (
                  cfg.mode === 'auto' ? (
                    <Reason d={suggestion} />
                  ) : (
                    <Suggestion d={suggestion} />
                  )
                ) : (
                  <p>
                    {cfg.paused || cfg.mode === 'off'
                      ? text.stopped
                      : text.noSuggestion(policy.active, policy.uses)}
                  </p>
                )}
              </section>
              <div className="cc-row">
                <button onClick={() => setConfirm('clear')}>{text.clearLearning}</button>
                <button onClick={() => setConfirm('all')}>
                  {text.resetAll}
                </button>
              </div>
              {confirm && (
                <section role="alert">
                  <p>
                    {confirm === 'all'
                      ? text.resetWarning
                      : text.clearWarning}
                  </p>
                  <button onClick={() => setConfirm('')}>{text.cancel}</button>{' '}
                  <button
                    className="primary"
                    onClick={() => {
                      void (confirm === 'all' ? resetAll() : clear());
                      setConfirm('');
                    }}
                  >
                    {text.confirmErase}
                  </button>
                </section>
              )}
            </>
          )}
          {tab === 1 && (
            <BlockList
              layout={layout}
              change={(fn) => {
                const next = structuredClone(layout);
                fn(next);
                void save(layout, next);
              }}
            />
          )}
          {tab === 3 && <Profiles />}
          {tab === 2 &&
            (!learning.history.length ? (
              <p>{text.noHistory}</p>
            ) : (
              learning.history.slice(0, policy.maxHistory).map((d, i) => (
                <section key={i}>
                  <strong>
                    {
                      {
                        auto: text.auto,
                        accept: text.accepted,
                        undo: text.undone,
                        later: text.deferred,
                        reject: text.ignored,
                      }[d.status]
                    }
                  </strong>{' '}
                  · {new Date(d.at).toLocaleString(locale === 'zhHant' ? 'zh-Hant' : locale)} · {d.score}/100
                  <Reason d={d} />
                </section>
              ))
            ))}
        </>
      )}
    </div>
  );
}
export function BlockHost() {
  const { data, classic, editing, proposal, notice, error } = useBlocks();
  const { text, closeLabel } = useLabels();
  const settings = useUIStore((s) => s.settingsOpen);
  const active = useChatStore((s) => s.activeConversationId);
  useEffect(() => {
    if (proposal && !proposal.active()) proposal.finish('cancelled');
  }, [proposal, active]);
  useEffect(listen, []);
  const suggestion = decide(data.layout, data.learning, Date.now());
  const last = data.learning.history[0];
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(dismiss, 12000);
    return () => clearTimeout(t);
  }, [notice, data.undo]);
  if (proposal) return <ProposalDialog />;
  if (editing) return <LayoutEditor />;
  if (settings || classic || (!notice && !error && suggestion?.status !== 'accept')) return null;
  return (
    <aside className="cc-ui cc-notice" role="status">
      {error ? (
        <div>
          {text.error(error)} <button onClick={reload}>{text.reload}</button>
          <button onClick={() => void reset()}>{text.restore}</button>
        </div>
      ) : notice && data.undo ? (
        <div className="cc-row">
          <div className="cc-grow">
            {data.undo.reason === 'restore'
              ? text.restored
              : text.updated}
            {last && ['auto', 'accept'].includes(data.undo.reason) && <Reason d={last} />}
          </div>
          <button onClick={() => void undo()}>{text.undo}</button>
          <button aria-label={closeLabel} onClick={dismiss}>
            <FiX />
          </button>
        </div>
      ) : (
        suggestion && <Suggestion d={suggestion} />
      )}
    </aside>
  );
}
