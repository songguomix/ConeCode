import { defaultPlacement } from '../../core/blocks/storage';
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import {
  FiArrowDown,
  FiArrowUp,
  FiCheck,
  FiLock,
  FiMoreVertical,
  FiRotateCcw,
  FiUnlock,
  FiEye,
  FiEyeOff,
  FiGrid,
  FiBox,
  FiSearch,
  FiX,
} from 'react-icons/fi';
import {
  defaults,
  find,
  group,
  initial,
  install,
  move,
  validate,
  type LayoutDocument,
  type BlockInstance,
} from '../../core/blocks/layout';
import {
  extension,
  isPanel,
  parseManifest,
  range,
  type BlockManifest,
  type Zone,
} from '../../core/blocks/protocol';
import { approve, cancel, save, useBlocks } from '../../stores/blocks.store';
import { Widget, useLabels } from './Controls';
export function Dialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const { closeLabel } = useLabels();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      className="cc-dialog cc-ui"
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header className="cc-row">
        <h2 className="cc-grow">{title}</h2>
        <button aria-label={closeLabel} onClick={close}>
          <FiX size={17} />
        </button>
      </header>
      {children}
    </dialog>
  );
}
function iconButton(label: string, icon: ReactNode, click: () => void, disabled = false) {
  return (
    <button type="button" onClick={click} aria-label={label} title={label} disabled={disabled}>
      {icon}
    </button>
  );
}
export function BlockList({
  layout: s,
  change,
  editing = false,
}: {
  layout: LayoutDocument;
  change: (f: (s: LayoutDocument) => void) => void;
  editing?: boolean;
}) {
  const { text, label, zone } = useLabels();
  const [query, setQuery] = useState('');
  const [drag, setDrag] = useState('');
  const [target, setTarget] = useState('');
  const [manifest, setManifest] = useState<BlockManifest>();
  const [error, setError] = useState('');
  const matches = (b: BlockInstance) =>
    (b.id + ' ' + label(b.id, s) + ' ' + zone[b.zone]).toLowerCase().includes(query.trim().toLowerCase());
  const allowed = (z: Zone) => drag && z !== 'workspace' && (isPanel(drag) || z !== 'menu');
  function drop(e: DragEvent, z: Zone, index: number) {
    e.preventDefault();
    e.stopPropagation();
    if (!allowed(z)) return;
    const rest = group(s, z).filter((b) => b.id !== drag);
    change((d) => move(d, drag, z, Math.min(index, rest.length)));
    setTarget('');
    setDrag('');
  }
  const actions = (b: BlockInstance) => {
    const name = label(b.id, s);
    const bounds = range(b.id);
    const system = b.zone === 'workspace';
    const ext = extension(b.id);
    const m = s.manifests.find((x) => x.id === b.id);
    const list = group(s, b.zone);
    const i = list.indexOf(b);
    const canMove = !system && !b.pinned;
    const patch = (p: Partial<BlockInstance>) =>
      change((d) => Object.assign(find(d, b.id), { ...p, manual: true }));
    const reset = () =>
      change((d) => {
        const def = initial(b.id, m);
        if (!system) {
          const pos = group(defaults(d.manifests), def.zone).findIndex((o) => o.id === b.id);
          move(
            d,
            b.id,
            def.zone,
            Math.max(0, Math.min(pos, group(d, def.zone).filter((o) => o.id !== b.id).length)),
          );
        }
        Object.assign(find(d, b.id), def);
      });
    return (
      <div
        key={b.id}
        data-block={b.id}
        className="cc-block"
        data-target={target === b.id}
        onDragOver={(e) => {
          if (allowed(b.zone)) {
            e.preventDefault();
            e.stopPropagation();
            setTarget(b.id);
          }
        }}
        onDrop={(e) => drop(e, b.zone, i)}
      >
        <div className="cc-row">
          {editing && canMove ? (
            <span
              className="cc-grip"
              draggable
              title={text.reorder}
              onDragStart={(e) => {
                e.dataTransfer.setData('text/plain', b.id);
                setDrag(b.id);
              }}
              onDragEnd={() => {
                setDrag('');
                setTarget('');
              }}
            >
              <FiMoreVertical />
              <FiMoreVertical />
            </span>
          ) : ext ? (
            <FiBox />
          ) : (
            <FiGrid />
          )}
          <div className="cc-grow">
            <strong>{name}</strong>
            <small>
              {system
                ? text.system
                : ext
                  ? `${m ? (b.id.startsWith('ai.') ? 'AI' : text.extension) : text.reinstall} · ${b.id}`
                  : text.shortcut}
              {!b.visible && text.hiddenSuffix}
              {b.pinned && text.pinnedSuffix}
            </small>
          </div>
          {bounds && (
            <label className="cc-size">
              {bounds[0]}–{bounds[1]}
              {b.id === 'editor' ? '%' : 'px'}
              <input
                aria-label={name + text.size}
                type="range"
                disabled={b.pinned}
                min={bounds[0]}
                max={bounds[1]}
                value={b.size}
                onChange={(e) => patch({ size: Number(e.target.value) })}
              />
              <output>{Math.round(b.size)}</output>
            </label>
          )}
          {!system && (
            <>
              <select
                aria-label={name + text.zone}
                disabled={!canMove}
                value={b.zone}
                onChange={(e) => {
                  const z = e.target.value as Zone;
                  change((d) => move(d, b.id, z, group(d, z).length));
                }}
              >
                {(['top', 'menu', 'bottom'] as const)
                  .filter((z) => z !== 'menu' || !ext)
                  .map((z) => (
                    <option key={z} value={z}>
                      {zone[z]}
                    </option>
                  ))}
              </select>
              {iconButton(
                name + text.up,
                <FiArrowUp />,
                () => change((d) => move(d, b.id, b.zone, i - 1)),
                !canMove || i === 0,
              )}
              {iconButton(
                name + text.down,
                <FiArrowDown />,
                () => change((d) => move(d, b.id, b.zone, i + 1)),
                !canMove || i === list.length - 1,
              )}
              {iconButton(
                name + (b.visible ? text.hide : text.show),
                b.visible ? <FiEye /> : <FiEyeOff />,
                () => patch({ visible: !b.visible }),
                b.pinned,
              )}
            </>
          )}
          {(!system || bounds) && (
            <>
              {iconButton(
                name + (b.pinned ? text.unpin : text.pin),
                b.pinned ? <FiLock /> : <FiUnlock />,
                () => patch({ pinned: !b.pinned }),
              )}
              {iconButton(name + text.reset, <FiRotateCcw />, reset, b.pinned)}
            </>
          )}
        </div>
        {!editing && (
          <details>
            <summary>
              {text.details} · v{m?.version ?? '1.0.0'}
            </summary>
            <p>
              {m?.description ??
                (system
                  ? text.managed
                  : text.shortcutOnly)}{' '}
              · {text.permissions} {m?.permissions.join(', ') || text.noneAdded}
            </p>
            {m && <Widget s={s} b={b} />}
            {ext && (
              <button
                disabled={b.pinned}
                onClick={() =>
                  change((d) => {
                    if (m) d.manifests = d.manifests.filter((x) => x.id !== b.id);
                    else d.blocks = d.blocks.filter((o) => o.id !== b.id);
                  })
                }
              >
                {m ? text.uninstall : text.forget}
              </button>
            )}
          </details>
        )}
      </div>
    );
  };
  return (
    <div className="cc-list">
      <div className="cc-row">
        <FiSearch />
        <input
          type="search"
          className="cc-grow"
          placeholder={text.search}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {!editing && (
          <label className="cc-button">
            {text.importBlock}
            <input
              type="file"
              className="sr-only"
              accept=".json"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file) return;
                setManifest(undefined);
                setError('');
                try {
                  if (file.size > 16384) return setError('tooLarge');
                  const m = parseManifest(JSON.parse(await file.text()));
                  if (m.id.startsWith('ai.')) return setError('reserved');
                  setManifest(m);
                } catch (e) {
                  setError(e instanceof SyntaxError ? 'invalidJson' : e instanceof Error ? e.message : String(e));
                }
              }}
            />
          </label>
        )}
      </div>
      {error && <p role="alert">{text.error(error)}</p>}
      {manifest && (
        <section>
          <strong>
            {manifest.name} · {manifest.id} · {manifest.version}
          </strong>
          <p>{manifest.description}</p>
          <p>
            {text.grant} · {manifest.permissions.join(', ') || text.noExtra}
          </p>
          <Widget s={{ ...s, manifests: [manifest] }} b={initial(manifest.id, manifest)} preview />
          <button
            className="primary"
            onClick={() => {
              try {
                install(structuredClone(s), manifest);
                change((d) => install(d, manifest));
                setManifest(undefined);
                setError('');
              } catch (e) {
                setError(e instanceof Error ? e.message : String(e));
              }
            }}
          >
            {text.install}
          </button>{' '}
          <button onClick={() => setManifest(undefined)}>{text.cancel}</button>
        </section>
      )}
      {!s.blocks.some(matches) && <p>{text.noMatches}</p>}
      {(['top', 'menu', 'bottom', 'workspace'] as const).map((z) => {
        const blocks = group(s, z);
        if (query && !blocks.some(matches)) return null;
        return (
          <section
            key={z}
            data-region={z}
            className={allowed(z) ? 'cc-drop' : ''}
            data-target={target === z}
            onDragOver={(e) => {
              if (allowed(z)) {
                e.preventDefault();
                setTarget(z);
              }
            }}
            onDrop={(e) => drop(e, z, blocks.length)}
          >
            <h3>
              {zone[z]}{' '}
              <small>
                {blocks.filter((b) => b.visible).length} / {blocks.length}
              </small>
            </h3>
            {!blocks.length && <p>{text.empty}</p>}
            {blocks.filter(matches).map(actions)}
          </section>
        );
      })}
    </div>
  );
}
export function LayoutEditor() {
  const { text } = useLabels();
  const [before] = useState(() => useBlocks.getState().data.layout);
  const [stack, setStack] = useState([{ layout: before, restored: false }]);
  const error = useBlocks((s) => s.error);
  const { layout: next, restored } = stack[stack.length - 1];
  const change = (f: (s: LayoutDocument) => void) => {
    const d = structuredClone(next);
    f(d);
    setStack([...stack.slice(-39), { layout: validate(d), restored }]);
  };
  return (
    <Dialog title={text.editLayout} close={cancel}>
      <div className="cc-scroll">
        <p>
          {text.editHint}
        </p>
        <BlockList editing layout={next} change={change} />
      </div>
      {error && <p role="alert">{text.error(error)}</p>}
      <footer className="cc-row">
        <button
          onClick={() => setStack([...stack.slice(-39), { layout: defaultPlacement(next), restored: true }])}
        >
          {text.defaultLayout}
        </button>
        <button disabled={stack.length === 1} onClick={() => setStack(stack.slice(0, -1))}>
          {text.undo}
        </button>
        <span className="cc-grow" />
        <button onClick={cancel}>{text.cancel}</button>
        <button className="primary" onClick={() => void save(before, next, undefined, restored)}>
          {text.finish}
        </button>
      </footer>
    </Dialog>
  );
}
export function ProposalDialog() {
  const p = useBlocks((s) => s.proposal)!;
  const error = useBlocks((s) => s.error);
  const { label, text, zone } = useLabels();
  const describe = (b: BlockInstance, l: LayoutDocument) =>
    `${zone[b.zone]} ${b.zone === 'workspace' ? '' : '#' + (group(l, b.zone).indexOf(b) + 1)} ${b.size ? Math.round(b.size) + (b.id === 'editor' ? '%' : 'px') : ''}${b.visible ? '' : text.hiddenDetail}`;
  const close = () => p.finish('declined');
  return (
    <Dialog title={text.proposal} close={close}>
      <div className="cc-scroll">
        <p>
          {text.proposalHint}
        </p>
        {p.layout.blocks.map((b) => {
          const old = p.before.blocks.find((x) => x.id === b.id);
          const previous = p.before.manifests.find((m) => m.id === b.id);
          const updated = p.layout.manifests.find((m) => m.id === b.id);
          const replaced = previous && JSON.stringify(previous) !== JSON.stringify(updated);
          if (old && !replaced && describe(old, p.before) === describe(b, p.layout)) return null;
          return (
            <section key={b.id}>
              <strong>{label(b.id, p.layout)}</strong>
              <p>
                {old ? describe(old, p.before) : text.add} → {describe(b, p.layout)}
              </p>
              {replaced && old && (
                <>
                  <p>{text.replaceControls}</p>
                  <Widget s={p.before} b={{ ...old, collapsed: false }} preview />
                </>
              )}
              {extension(b.id) && <Widget s={p.layout} b={{ ...b, collapsed: false }} preview />}
            </section>
          );
        })}
      </div>
      {error && <p role="alert">{text.error(error)}</p>}
      <footer className="cc-row">
        <span className="cc-grow" />
        <button onClick={close}>{text.decline}</button>
        <button className="primary" onClick={() => void approve(p)}>
          <FiCheck />
          {text.applyChanges}
        </button>
      </footer>
    </Dialog>
  );
}
