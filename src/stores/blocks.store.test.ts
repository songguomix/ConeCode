import { beforeEach, expect, it } from 'vitest';
import { approve, answer, clear, configure, edit, requestUI, reset, undo, useBlocks, write } from './blocks.store';
import { catalog } from '../core/blocks/protocol';
import { collect, decide } from '../core/blocks/adaptation';
import { empty, KEY } from '../core/blocks/storage';
import { find, group } from '../core/blocks/layout';
const current = useBlocks.getState;
beforeEach(() => {
  localStorage.clear();
  useBlocks.setState({
    data: empty(),
    raw: null,
    error: '',
    editing: false,
    proposal: null,
    notice: false,
    classic: false,
  });
});
it('cancels on stop, conversation change and stale layout without writing a proposal', async () => {
  const ac = new AbortController();
  const request = (active = () => true) => requestUI(JSON.stringify(catalog.example), ac.signal, active);
  let active = true;
  const first = request(() => active);
  active = false;
  await approve(current().proposal!);
  expect(await first).toBe('cancelled');
  expect(localStorage.getItem(KEY)).toBeNull();
  const second = request();
  await write((s) => {
    find(s.layout, 'sidebar').size = 330;
  });
  await approve(current().proposal!);
  expect(current().error).toBeTruthy();
  expect(current().data.layout.manifests).toHaveLength(0);
  ac.abort();
  expect(await second).toBe('cancelled');
});
it('prevents editing races and respects the disabled setting before a decision commits', async () => {
  const now = Date.now();
  await write((s) => {
    s.learning.settings.mode = 'auto';
    for (let i = 0; i < 10; i++) collect(s.learning, 'background', 'user', 'opens', now - (i % 3) * 86400000);
  });
  const { layout, learning } = current().data;
  const d = decide(layout, learning, now)!;
  expect(d).toBeTruthy();
  edit();
  expect(await answer(d, 'auto')).toBe(false);
  useBlocks.setState({ editing: false });
  await configure({ mode: 'off' });
  expect(await answer(d, 'auto')).toBe(false);
  expect(group(current().data.layout, 'menu')[0].id).toBe('terminal');
  await clear();
  expect(JSON.parse(localStorage.getItem(KEY)!).learning).toMatchObject({ usage: [], history: [] });
});
it('restores placement reversibly without erasing installed controls or changed values', async () => {
  const request = requestUI(JSON.stringify(catalog.example), new AbortController().signal, () => true);
  await approve(current().proposal!);
  expect(await request).toBe('applied');
  await write((s) => {
    find(s.layout, 'ai.focus').values[1] = 5;
  });
  await reset();
  expect(find(current().data.layout, 'ai.focus')).toMatchObject({ visible: false, values: [0, 5, 0] });
  await undo(true);
  expect(find(current().data.layout, 'ai.focus')).toMatchObject({ visible: true, values: [0, 5, 0] });
});
