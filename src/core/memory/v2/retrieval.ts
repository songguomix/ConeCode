// Memory 2.0 — active retrieval.
//
// The legacy "retrieval" was: take every memory, group by kind, paste into the
// system prompt. Here retrieval is a real ranked query with BM25 full-text,
// metadata filters, relation expansion, hybrid merge and mandatory provenance.
// Full-text is the reliable baseline; semantic search is an optional provider.

import type { MemoryQuery, MemoryRecord, SearchHit, StorageKind } from './types';
import { visibleToProject } from './model';
import { tokenize } from './text';
import { expandRelated } from './relations';

const K1 = 1.5;
const B = 0.75;

type SearchFields = Pick<MemoryRecord, 'title' | 'content' | 'tags' | 'why'>;

export interface FtIndex {
  fields: SearchFields[];
  records: MemoryRecord[];
  byId: Map<string, MemoryRecord>;
  postings: Map<string, Map<number, number>>;
  lengths: number[];
  avgLength: number;
}

function frequencies(record: SearchFields): Map<string, number> {
  const counts = new Map<string, number>();
  function add(text: string, weight: number) {
    for (const term of tokenize(text)) counts.set(term, (counts.get(term) ?? 0) + weight);
  }
  add(record.title, 2);
  add(record.tags.join(' '), 2);
  add(record.content, 1);
  add(record.why ?? '', 1);
  return counts;
}

export function buildIndex(records: MemoryRecord[]): FtIndex {
  const index: FtIndex = { fields: [], records: [], byId: new Map(), postings: new Map(), lengths: [], avgLength: 0 };
  refreshIndex(index, records);
  return index;
}

// Commits clone the entire snapshot. Compare searchable fields rather than
// object identity so a working-memory write only retokenizes changed rows.
export function refreshIndex(index: FtIndex, records: MemoryRecord[]): void {
  const { postings, lengths, byId, fields } = index;
  byId.clear();
  let total = 0;
  const count = Math.max(records.length, fields.length);
  for (let i = 0; i < count; i++) {
    const prev = fields[i];
    const next = records[i];
    if (next) byId.set(next.id, next);
    if (prev && next && prev.title === next.title && prev.content === next.content && prev.why === next.why
      && prev.tags.length === next.tags.length && prev.tags.every((tag, j) => tag === next.tags[j])) {
      total += lengths[i];
      continue;
    }
    if (prev) {
      for (const term of frequencies(prev).keys()) {
        const rows = postings.get(term)!;
        rows.delete(i);
        if (!rows.size) postings.delete(term);
      }
    }
    if (!next) continue;
    fields[i] = { title: next.title, content: next.content, why: next.why, tags: [...next.tags] };
    let length = 0;
    for (const [term, count] of frequencies(next)) {
      let rows = postings.get(term);
      if (!rows) postings.set(term, rows = new Map());
      rows.set(i, count);
      length += count;
    }
    lengths[i] = length;
    total += length;
  }
  fields.length = records.length;
  lengths.length = records.length;
  index.records = records;
  index.avgLength = total / (records.length || 1);
}

/** Recency in [0,1] with a ~90-day half-life. Older isn't worthless, just softer. */
export function recencyScore(updatedAt: number, now: number): number {
  const ageDays = Math.max(0, (now - updatedAt) / 86_400_000);
  return 1 / (1 + ageDays / 90);
}

export function rankScore(hit: { score: number; record: MemoryRecord }, now: number): number {
  const r = hit.record;
  return (
    Math.min(1, hit.score / 6) * 0.55 +
    r.importance * 0.2 +
    r.confidence * 0.12 +
    recencyScore(r.updatedAt, now) * 0.08 +
    (r.status === 'confirmed' ? 0.05 : 0)
  );
}

function passesFilters(r: MemoryRecord, q: MemoryQuery): boolean {
  if (!q.includeDeleted && r.deletedAt !== null) return false;
  if (!q.statuses?.length && (r.status === 'archived' || r.status === 'superseded')) return false;
  if (q.layers?.length && !q.layers.includes(r.layer)) return false;
  if (q.types?.length && !q.types.includes(r.type)) return false;
  if (q.statuses?.length && !q.statuses.includes(r.status)) return false;
  if (q.tags?.length && !q.tags.some((t) => r.tags.includes(t))) return false;
  if (q.importanceMin !== undefined && r.importance < q.importanceMin) return false;
  if (q.confidenceMin !== undefined && r.confidence < q.confidenceMin) return false;
  if (q.from !== undefined && r.updatedAt < q.from) return false;
  if (q.to !== undefined && r.updatedAt > q.to) return false;
  if (q.sourceSessionId && r.sourceSessionId !== q.sourceSessionId) return false;
  return true;
}

/** Apply scope + hard project isolation. This is the only gate on project data. */
function inScope(r: MemoryRecord, q: MemoryQuery): boolean {
  const scope = q.scope ?? 'all';
  if (scope === 'global') return r.layer === 'global';
  if (scope === 'project') return !!q.projectId && r.projectId === q.projectId;
  // 'all' / 'local' / 'cloud' still never expose another project's records.
  return visibleToProject(r, q.projectId ?? null);
}

/** Deterministic local search. `source` is stamped by the caller's provider. */
export function searchRecords(
  records: MemoryRecord[],
  query: MemoryQuery,
  opts: { now?: number; source?: StorageKind; index?: FtIndex } = {},
): SearchHit[] {
  const now = opts.now ?? Date.now();
  const source = opts.source ?? 'local';
  const limit = query.limit ?? 30;
  if (limit <= 0) return [];
  const browsing = !query.text.trim();
  const terms = [...new Set(tokenize(query.text))];
  if (!browsing && !terms.length) return [];
  const allowed = (r: MemoryRecord) => inScope(r, query) && passesFilters(r, query);
  // A supplied index is valid only for its own snapshot. In particular, a
  // subset of records must never expose hits from the larger snapshot.
  const shared = opts.index?.records === records ? opts.index : undefined;
  const index = browsing ? undefined : shared ?? buildIndex(records.filter(allowed));
  const pool = index?.records ?? records;
  const scores = new Map<number, number>();
  if (index) {
    for (const term of terms) {
      const rows = index.postings.get(term);
      if (!rows) continue;
      const idf = Math.log(1 + (pool.length - rows.size + 0.5) / (rows.size + 0.5));
      for (const [i, freq] of rows) {
        const norm = K1 * (1 - B + B * index.lengths[i] / index.avgLength);
        scores.set(i, (scores.get(i) ?? 0) + idf * (freq * (K1 + 1)) / (freq + norm));
      }
    }
  }

  // Keep only the requested prefix, breaking ties by original snapshot order.
  const best: { i: number; score: number; rank: number }[] = [];
  for (const i of browsing ? pool.keys() : scores.keys()) {
    const record = pool[i];
    if (!allowed(record)) continue;
    const score = scores.get(i) ?? 0;
    const rank = rankScore({ record, score }, now);
    const last = best[best.length - 1];
    if (best.length === limit && (last.rank > rank || (last.rank === rank && last.i < i))) continue;
    let lo = 0, hi = best.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const entry = best[mid];
      if (entry.rank > rank || (entry.rank === rank && entry.i < i)) lo = mid + 1;
      else hi = mid;
    }
    best.splice(lo, 0, { i, score, rank });
    if (best.length > limit) best.pop();
  }
  const hits: SearchHit[] = best.map(({ i, score }) => {
    const record = pool[i];
    const matchedTerms = terms.filter(term => index?.postings.get(term)?.has(i));
    const reasons = browsing ? ['browse'] : [`full-text: ${matchedTerms.slice(0, 4).join(', ')}`];
    if (!browsing && record.status === 'confirmed') reasons.push('user-confirmed');
    if (!browsing && record.importance >= 0.8) reasons.push('high importance');
    return { record, score, source, matchedTerms, reasons };
  });

  if (query.includeRelated && hits.length && hits.length < limit) {
    const seeds = hits.slice(0, 5).map((h) => h.record);
    const related = expandRelated(records, seeds, {
      depth: query.relatedDepth ?? 1,
      max: 12,
      byId: shared?.byId,
      projectId: query.projectId ?? null,
    });
    const present = new Set(hits.map((h) => h.record.id));
    for (const rel of related) {
      if (present.has(rel.record.id) || !inScope(rel.record, query) || !passesFilters(rel.record, query)) continue;
      hits.push({
        record: rel.record,
        score: hits[0].score * rel.weight * 0.35,
        source,
        matchedTerms: [],
        reasons: [`related via ${rel.via[0] ?? 'graph'} (depth ${rel.depth})`],
      });
      present.add(rel.record.id);
    }
  }
  return hits.slice(0, query.limit ?? 30);
}

/**
 * Merge local + cloud results. Same UUID -> keep the newer version / better
 * score, but never lose the provenance label. Cloud results carry their own
 * projectId/version and are re-checked against scope here.
 */
export function mergeHybrid(
  local: SearchHit[],
  cloud: SearchHit[],
  query: MemoryQuery,
  opts: { now?: number } = {},
): SearchHit[] {
  const now = opts.now ?? Date.now();
  const byId = new Map<string, SearchHit>();
  for (const hit of [...local, ...cloud]) {
    if (!inScope(hit.record, query) || !passesFilters(hit.record, query)) continue;
    const existing = byId.get(hit.record.id);
    if (!existing) { byId.set(hit.record.id, hit); continue; }
    const newer = hit.record.version > existing.record.version;
    const better = hit.score > existing.score;
    const keep = newer || (!newer && hit.record.version === existing.record.version && better);
    if (keep) {
      byId.set(hit.record.id, {
        ...hit,
        reasons: Array.from(new Set([...existing.reasons, ...hit.reasons, `merged local+cloud (v${hit.record.version})`])),
        source: hit.source,
      });
    } else {
      existing.reasons.push('duplicate result from another source');
    }
  }
  return Array.from(byId.values())
    .sort((a, b) => rankScore(b, now) - rankScore(a, now))
    .slice(0, query.limit ?? 30);
}

/**
 * Compact prompt injection. Never dump the whole store: top hits only, capped
 * by characters, each labelled with source/version/status so the model can
 * weigh an inference against a confirmed fact.
 */
export function formatRetrievalBlock(hits: SearchHit[], maxChars = 6000): string {
  const usable = hits.filter((h) => h.record.deletedAt === null && h.record.status !== 'archived' && h.record.status !== 'superseded');
  if (!usable.length) return '';
  const lines: string[] = [
    'RELEVANT LONG-TERM MEMORY (retrieved for this task, not a chat summary).',
    'Use it silently. A memory marked "inferred" is an agent conclusion — verify before relying on it. If the user contradicts a memory, the user wins.',
  ];
  let used = lines.join('\n').length;
  for (const hit of usable) {
    const r = hit.record;
    const meta = `[${r.layer}/${r.type} | ${r.status} | v${r.version} | ${hit.source} | importance ${r.importance.toFixed(2)}]`;
    const source = r.sourceSessionId ? ` | session ${r.sourceSessionId.slice(0, 8)}` : '';
    const why = r.why ? `\n  reason: ${r.why.slice(0, 300)}` : '';
    const title = r.content.startsWith(r.title) ? '' : `${r.title}: `;
    const line = `- ${meta}${source}\n  ${title}${r.content.slice(0, 900)}${why}`;
    if (used + 1 + line.length > maxChars) continue;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.length > 2 ? lines.join('\n') : '';
}

/** Task-start decision: does this task need history at all? */
export function needsHistory(taskText: string): boolean {
  if (!taskText.trim()) return false;
  // Pure acknowledgements and greetings do not warrant a retrieval round.
  return !/^(ok|okay|thanks|thank you|好的|谢谢|收到|嗯|继续|hi|hello|你好|您好|嗨|在吗|早上好|晚上好)[\s\p{P}\p{S}]*$/iu.test(taskText.trim());
}
