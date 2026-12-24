import { expect, it } from 'vitest';
import { createRecord } from './model';
import { LocalStorageProvider } from './storage/local';
import { emptyState } from './storage/interface';

// MEMORY_BENCH=1 npm test -- retrieval.performance
it.skipIf(!process.env.MEMORY_BENCH)('measures local retrieval across 10k bilingual records', async () => {
  const local = new LocalStorageProvider(null);
  const state = emptyState();
  state.records = Array.from({ length: 10000 }, (_, i) => createRecord({
    layer: 'project', projectId: 'bench', type: 'project_fact', title: `网络模块 module${i}`,
    content: `网络连接超时重试策略 proxy timeout retry module${i} group${i % 100}`,
    tags: ['network', 'proxy'],
  }, { id: String(i), deviceId: 'bench', now: 1800000000000 }));
  await local.save(state);
  async function measure(label: string, prefix: string, count: number, write = false) {
    const times: number[] = [];
    for (let i = 0; i < count; i++) {
      const text = prefix === '网络' ? prefix : prefix + i;
      const next = write ? structuredClone(state) : null;
      if (next) next.records[0].content += ` updated${i}`;
      const start = performance.now();
      if (next) await local.save(next);
      const hits = await local.search({ text, projectId: 'bench', includeRelated: true, limit: 12 });
      times.push(performance.now() - start);
      expect(hits.length).toBe(prefix === 'module' ? 1 : 12);
      if (prefix === 'module') expect(hits[0].record.id).toBe(String(i));
    }
    times.sort((a, b) => a - b);
    console.log(label, 'ms median/p95', times[Math.floor(count / 2)], times[Math.ceil(count * .95) - 1]);
  }
  await measure('cold', 'module', 1);
  await measure('unique', 'module', 100);
  await measure('1%', 'group', 50);
  await measure('common', '网络', 30);
  await measure('save+search', 'module', 10, true);
}, 60000);
