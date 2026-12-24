import { useState, useEffect } from 'react';
import { useWorkspaceStore } from '../../stores';
import { save, useBlocks, write } from '../../stores/blocks.store';
import { applyProfile, portable, preflight, workspaceKey } from '../../core/blocks/profiles';
import type { LayoutDocument } from '../../core/blocks/layout';
import { useLabels } from './Controls';

export default function Profiles() {
  const { text, label, zone } = useLabels();
  const data = useBlocks((s) => s.data);
  const root = useWorkspaceStore((s) => s.rootPath);
  const [name, setName] = useState('');
  const [local, setLocal] = useState(false);
  const [key, setKey] = useState('');
  const [preview, setPreview] = useState<LayoutDocument>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    setKey('');
    setLocal(false);
    if (root)
      void workspaceKey(root)
        .then((value) => {
          if (active) setKey(value);
        })
        .catch(() => setError(true));
    return () => {
      active = false;
    };
  }, [root]);
  const profiles = data.profiles ?? [];
  const visible = profiles.filter((p) => !p.workspace || p.workspace === key);
  const apply = (next: LayoutDocument) => {
    try {
      void save(data.layout, applyProfile(data.layout, next)).then((ok) => {
        if (ok) setPreview(undefined);
      });
    } catch {
      setError(true);
    }
  };
  function download() {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(portable(data.layout), null, 2)], { type: 'application/json' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = 'conecode-layout.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <>
      <section>
        <strong>
          {text.saveLayout} · {profiles.length}/8
        </strong>
        <p>
          {text.saveHint}
        </p>
        <div className="cc-row">
          <input
            type="search"
            className="cc-grow"
            placeholder={text.layoutName}
            value={name}
            maxLength={32}
            onChange={(e) => setName(e.target.value)}
          />
          {key && (
            <label>
              <input type="checkbox" checked={local} onChange={(e) => setLocal(e.target.checked)} />
              {text.workspaceOnly}
            </label>
          )}
          <button
            className="primary"
            disabled={
              !name.trim() ||
              profiles.length >= 8 ||
              profiles.some((p) => p.name === name.trim() && p.workspace === (local ? key : ''))
            }
            onClick={() =>
              void write((s) => {
                (s.profiles ??= []).push({
                  name: name.trim(),
                  workspace: local ? key : '',
                  layout: portable(s.layout),
                });
              }).then((ok) => {
                if (ok) setName('');
              })
            }
          >
            {text.saveProfile}
          </button>
        </div>
        {visible.map((p) => (
          <div key={p.workspace + p.name} className="cc-row mt-2">
            <span className="cc-grow">
              {p.name} · {p.workspace ? text.project : text.device}
            </span>
            <button onClick={() => apply(p.layout)}>{text.switchProfile}</button>
            <button
              onClick={() =>
                void write((s) => {
                  s.profiles = s.profiles?.filter((q) => q.workspace !== p.workspace || q.name !== p.name);
                })
              }
            >
              {text.remove}
            </button>
          </div>
        ))}
      </section>
      <div className="cc-row">
        <button onClick={download}>{text.exportLayout}</button>
        <label className="cc-button">
          {text.importLayout}
          <input
            className="sr-only"
            type="file"
            accept=".json"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              setError(false);
              setPreview(undefined);
              try {
                if (file.size > 32768) throw Error();
                const candidate = preflight(JSON.parse(await file.text()));
                applyProfile(data.layout, candidate);
                setPreview(candidate);
              } catch {
                setError(true);
              }
            }}
          />
        </label>
      </div>
      {error && (
        <p role="alert">
          {text.invalidLayout}
        </p>
      )}
      {preview && (
        <section>
          <h3>{text.compatible} · v1</h3>
          {preview.blocks.map((b) => (
            <p key={b.id}>
              {label(b.id, data.layout)} · {zone[b.zone]} {b.size || ''} {!b.visible && text.hidden}{' '}
              {b.pinned && text.pinned}{' '}
              {!data.layout.blocks.some((x) => x.id === b.id) && text.missing}
            </p>
          ))}
          <button onClick={() => apply(preview)}>{text.applyLayout}</button>{' '}
          <button onClick={() => setPreview(undefined)}>{text.cancel}</button>
        </section>
      )}
    </>
  );
}
