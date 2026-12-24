import { expect, it } from 'vitest';
import type { CodeChange } from '../../stores/codeChanges.store';
import { checkpointFiles, summarizeFileRevisions } from './fileChangePreview';

const edit: CodeChange = {
  id: 'first', kind: 'edit', filePath: '/one/layout.tsx', status: 'applied', createdAt: 1,
  description: '', originalCode: 'original', newCode: 'intermediate',
};

it('previews net line counts per path and the actual destination of a copy', () => {
  const rows = checkpointFiles([
    { ...edit, id: 'second', originalCode: 'intermediate', newCode: 'final', createdAt: 2 },
    edit,
    { ...edit, kind: 'create', filePath: '/two/layout.tsx', originalCode: '', newCode: 'a\nb\n' },
    { ...edit, kind: 'copy', newCode: 'Copy to: /three/layout.tsx' },
  ]);
  expect(rows).toHaveLength(3);
  expect(rows).toContainEqual(expect.objectContaining({ path: '/one/layout.tsx', added: 1, removed: 1 }));
  expect(rows).toContainEqual(expect.objectContaining({ path: '/two/layout.tsx', added: 2, removed: 0 }));
  expect(rows).toContainEqual(expect.objectContaining({ path: '/three/layout.tsx', hasCounts: false }));
});

it('summarizes chained file revisions without double-counting intermediate edits', () => {
  const revisions: CodeChange[] = [
    { ...edit, id: 'newer', originalCode: 'one\ntwo\nthree\n', newCode: 'one\nTWO\nthree\nfour\n', createdAt: 2 },
    { ...edit, originalCode: 'one\nold\nthree\n', newCode: 'one\ntwo\nthree\n', createdAt: 1 },
  ];
  expect(summarizeFileRevisions(revisions)).toEqual({ added: 2, removed: 1, approximate: false });
});
