import type { CodeChange } from '../../stores/codeChanges.store';
import { countDisplayDiff } from '../../core/editor/displayDiff';

export function fileText(change: CodeChange): [string, string] | null {
  if (change.kind === 'create') return ['', change.newCode];
  if (!change.kind || change.kind === 'edit') return [change.originalCode, change.newCode];
  if (change.kind === 'delete' && change.originalCode !== '[Directory]') return [change.originalCode, ''];
  return null;
}

/** Net diff totals for a file across its surviving revisions (chained, never double-counted). */
export function summarizeFileRevisions(revisions: readonly CodeChange[]) {
  const ordered = [...revisions].sort((a, b) => a.createdAt - b.createdAt);
  const runs: [string, string][] = [];
  let previous: [string, string] | null = null;
  for (const change of ordered) {
    const text = fileText(change);
    if (text && previous && previous[1] === text[0]) previous[1] = text[1];
    else {
      previous = text;
      if (text) runs.push(text);
    }
  }
  let added = 0;
  let removed = 0;
  let approximate = false;
  for (const [before, after] of runs) {
    const count = countDisplayDiff(before, after);
    added += count.added;
    removed += count.removed;
    approximate ||= count.approximate;
  }
  return { added, removed, approximate };
}

export function checkpointFiles(changes: CodeChange[]) {
  const paths = new Map<string, CodeChange[]>();
  // The store prepends proposals. For matching timestamps, replay older entries first.
  for (const change of [...changes].reverse().sort((a, b) => a.createdAt - b.createdAt)) {
    const path = change.kind === 'copy' ? change.newCode.replace('Copy to: ', '')
      : change.kind === 'rename' ? change.newCode.replace('Rename to: ', '') : change.filePath;
    const revisions = paths.get(path);
    if (revisions) revisions.push(change);
    else paths.set(path, [change]);
  }

  return Array.from(paths, ([path, revisions]) => {
    const runs: [string, string][] = [];
    let previous: [string, string] | null = null;
    for (const change of revisions) {
      const text = fileText(change);
      if (text && previous && previous[1] === text[0]) previous[1] = text[1];
      else {
        previous = text;
        if (text) runs.push(text);
      }
    }
    let added = 0;
    let removed = 0;
    let approximate = false;
    for (const [before, after] of runs) {
      const count = countDisplayDiff(before, after);
      added += count.added;
      removed += count.removed;
      approximate ||= count.approximate;
    }
    const rename = revisions.find((change) => change.kind === 'rename');
    return { path, renamedFrom: rename?.filePath, hasCounts: runs.length > 0, added, removed, approximate };
  });
}
