import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../../stores/theme.store', () => ({ useThemeStore: vi.fn() }));
vi.mock('../model/ModelSelector', () => ({ default: () => null }));
vi.mock('../../stores', async (importOriginal) => {
  const stores = await importOriginal<typeof import('../../stores')>();
  // SSR uses Zustand's initial snapshot. Read the arranged state directly so
  // these render regressions exercise each real selector without a browser.
  const snapshot = (store: any) => Object.assign((selector?: any) => selector ? selector(store.getState()) : store.getState(), store);
  return { ...stores, useChatStore: snapshot(stores.useChatStore), useWorkspaceStore: snapshot(stores.useWorkspaceStore), useLanguageStore: snapshot(stores.useLanguageStore) };
});
vi.mock('../../stores/installGate.store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../stores/installGate.store')>();
  return { ...actual, useInstallGateStore: Object.assign((selector: any) => selector(actual.useInstallGateStore.getState()), actual.useInstallGateStore) };
});

import ChatInput, { findMentionFiles, mentionTokenAt } from './ChatInput';
import MessageBubble from './MessageBubble';
import StreamingReply from './StreamingReply';
import { useChatStore, useLanguageStore, useWorkspaceStore } from '../../stores';
import { useInstallGateStore } from '../../stores/installGate.store';
import type { Message } from '../../types';

beforeEach(() => {
  useLanguageStore.getState().setLocale('en');
  useWorkspaceStore.setState({ contextFiles: [], selectedFile: null });
  useChatStore.setState({ activeConversationId: 'test', streamingRuns: {}, messageEdits: {}, messages: [], queuedMessages: {} });
  useInstallGateStore.getState().reset();
});

it('renders legacy questions as inert transcript text with no answer controls', () => {
  const question: Message = { id: 'question', conversationId: 'test', role: 'assistant', content: 'Continue?', createdAt: 0, isQuestion: true, questionOptions: ['Proceed'] };
  for (const held of [false, true]) {
    if (held) useInstallGateStore.getState().begin('install', 'Dependencies');
    const bubble = renderToStaticMarkup(<MessageBubble message={question} />);
    expect(bubble).toContain('Continue?');
    expect(bubble).not.toContain('Proceed');
    expect(bubble).not.toContain('Answered');
  }
});

it('renders the editor and send control without the project bar', () => {
  const html = renderToStaticMarkup(<ChatInput />);
  expect(html).not.toContain('composer-project');
  expect(html).toMatch(/chat-composer[\s\S]+<textarea[\s\S]+composer-actions[\s\S]+composer-send/);
  expect(html).not.toMatch(/Approval|Security Policy|Microphone|Voice/);
  // Mode switching lives in the `/` slash palette, not a composer-choice pill.
  expect(html).not.toContain('composer-choice');
  expect(html).not.toContain('aria-label="Modes &amp; extras"');
  // Attachment cards mount inside the composer above the textarea when present.
  expect(html).not.toContain('composer-attachments');
  useWorkspaceStore.setState({ contextFiles: [{ path: '/tmp/readme.md', content: 'hello' }] });
  const withDoc = renderToStaticMarkup(<ChatInput />);
  expect(withDoc.indexOf('composer-attachments')).toBeGreaterThan(withDoc.indexOf('chat-composer'));
  expect(withDoc.indexOf('composer-attachments')).toBeLessThan(withDoc.indexOf('<textarea'));
  useWorkspaceStore.setState({ contextFiles: [] });
});

it('shows only the selected streaming reply and hides interrupted reasoning during retry', () => {
  useChatStore.setState({ streamingRuns: {
    test: { content: 'Stitched answer', reasoningContent: 'Interrupted reasoning', status: 'writing', toolName: null, retry: { attempt: 1, max: 3 } },
    other: { content: 'Background answer', reasoningContent: '', status: 'writing', toolName: null, retry: null },
  } });

  const markup = renderToStaticMarkup(<StreamingReply conversationId="test" continues={false} onUpdate={() => {}} />);
  expect(markup).toContain('Stitched answer');
  expect(markup).toContain('1/3');
  expect(markup).not.toContain('Interrupted reasoning');
  expect(markup).not.toContain('Background answer');
});

function sendButton() {
  const markup = renderToStaticMarkup(<ChatInput />);
  const button = markup.match(/<button\b[^>]*aria-label="Send"[^>]*>/)?.[0];
  expect(button).toBeDefined();
  return button!;
}

describe('composer send availability', () => {
  it('allows an image-only message', () => {
    useWorkspaceStore.setState({ contextFiles: [{ path: 'pasted.png', content: '', isImage: true, dataUrl: 'data:image/png;base64,AAAA' }] });
    expect(sendButton()).not.toContain('disabled=""');
  });

  it('offers a queue button alongside stop for a live run with an image', () => {
    useChatStore.setState({ streamingRuns: { test: { content: '', reasoningContent: '', status: 'thinking', toolName: null, retry: null } } });
    expect(renderToStaticMarkup(<ChatInput />)).not.toContain('aria-label="Add to queue"');
    useWorkspaceStore.getState().addPastedImage('data:image/png;base64,AAAA', 'icon.png');
    const markup = renderToStaticMarkup(<ChatInput />);
    expect(markup).toContain('aria-label="Add to queue"');
    expect(markup).toContain('aria-label="Cancel"');
  });

  it('allows a dropped text file, folder, or binary reference without typed text', () => {
    useWorkspaceStore.setState({ contextFiles: [{ path: '/tmp/readme.md', content: 'hello' }] });
    expect(sendButton()).not.toContain('disabled=""');
    useWorkspaceStore.setState({ contextFiles: [{ path: '/tmp/folder', content: '2 entries', isDirectory: true }] });
    expect(sendButton()).not.toContain('disabled=""');
    useWorkspaceStore.setState({ contextFiles: [{ path: '/tmp/a.zip', content: 'Binary', isBinary: true }] });
    expect(sendButton()).not.toContain('disabled=""');
  });

  it('offers a queue button for a file-only draft during a live run', () => {
    useChatStore.setState({ streamingRuns: { test: { content: '', reasoningContent: '', status: 'thinking', toolName: null, retry: null } } });
    useWorkspaceStore.setState({ contextFiles: [{ path: '/tmp/readme.md', content: 'hello' }] });
    const markup = renderToStaticMarkup(<ChatInput />);
    expect(markup).toContain('aria-label="Add to queue"');
  });

  it('keeps an empty message or unloaded image disabled', () => {
    expect(sendButton()).toContain('disabled=""');
    useWorkspaceStore.setState({ contextFiles: [{ path: 'pending.png', content: '', isImage: true }] });
    expect(sendButton()).toContain('disabled=""');
  });

  it('holds image sends while installation is in progress', () => {
    useWorkspaceStore.setState({ contextFiles: [{ path: 'pasted.png', content: '', isImage: true, dataUrl: 'data:image/png;base64,AAAA' }] });
    useInstallGateStore.getState().begin('install', 'Dependencies');
    expect(sendButton()).toContain('disabled=""');
  });
});

describe('file mentions', () => {
  it('recognizes the token at the caret after a long draft and rejects embedded or oversized mentions', () => {
    const token = 'a'.repeat(80);
    const before = `${'Earlier text '.repeat(500)}@${token}`;
    expect(mentionTokenAt(`${before} after the caret`, before.length)).toBe(token);
    expect(mentionTokenAt(`x@${token}`, token.length + 2)).toBeNull();
    expect(mentionTokenAt(` @${token}a`, token.length + 3)).toBeNull();
    expect(mentionTokenAt('@', 1)).toBe('');
  });

  it('returns the first eight case-insensitive matches without scanning later paths', () => {
    const matches = Array.from({ length: 8 }, (_, i) => `src/File${i}.ts`);
    const files = ['src/README.md', ...matches, 'src/later.ts'];
    const visitLaterPath = vi.fn(() => 'src/File9.ts');
    Object.defineProperty(files, 9, { get: visitLaterPath });
    expect(findMentionFiles(files, 'fIlE')).toEqual(matches);
    expect(findMentionFiles(files, '')).toEqual(files.slice(0, 8));
    expect(visitLaterPath).not.toHaveBeenCalled();
  });
});

it('renders the active conversation queue as an attached composer panel', () => {
  useChatStore.setState({
    streamingRuns: { test: { content: '', reasoningContent: '', status: 'thinking', toolName: null, retry: null } },
    queuedMessages: {
      test: [{ id: 'queued', content: 'Queued request', providerId: 'p1', modelId: 'm1', createdAt: 0, steer: false, steerError: null, images: ['data:image/png;base64,AQID'] }],
      other: [{ id: 'other', content: 'Another conversation', providerId: 'p1', modelId: 'm1', createdAt: 0, steer: false, steerError: null }],
    },
  });
  const markup = renderToStaticMarkup(<ChatInput />);
  expect(markup).toMatch(/<img [^>]*src="data:image\/png;base64,AQID"[^>]*alt="Queued image"/);
  expect(markup).toMatch(/<section aria-label="Queued".*Queued request.*Steer.*aria-label="Remove queued message".*aria-label="Queued message details".*<div class="chat-composer/);
  expect(markup).not.toContain('Another conversation');
});
