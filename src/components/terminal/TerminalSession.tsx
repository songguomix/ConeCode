import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { useWorkspaceStore } from '../../stores';
import { parseAnsi } from './ansi';
import { appendScrollback } from './scrollback';

// One interactive shell, keyed by a unique `id`. Stays mounted while its tab is
// backgrounded (hidden via `active`) so the underlying process keeps running.
// Background sessions buffer output without re-rendering or re-parsing ANSI;
// active output is flushed in batches over a bounded scrollback buffer.
export default function TerminalSession({ id, active }: { id: string; active: boolean }) {
  const rootPath = useWorkspaceStore((s) => s.rootPath);
  const [output, setOutput] = useState('');
  const [input, setInput] = useState('');
  const [alive, setAlive] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const cleanupRef = useRef<(() => void)[]>([]);
  const rawRef = useRef('');
  const activeRef = useRef(active);
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelFlush = useCallback(() => {
    if (flushTimerRef.current !== null) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
  }, []);

  const flush = useCallback(() => {
    cancelFlush();
    setOutput(rawRef.current);
  }, [cancelFlush]);

  const scheduleFlush = useCallback(() => {
    if (flushTimerRef.current !== null) return;
    flushTimerRef.current = setTimeout(() => {
      flushTimerRef.current = null;
      setOutput(rawRef.current);
    }, 32);
  }, []);

  const scrollToBottom = useCallback(() => {
    requestAnimationFrame(() => {
      scrollRef.current?.scrollTo(0, scrollRef.current.scrollHeight);
    });
  }, []);

  useEffect(() => {
    activeRef.current = active;
    if (active) {
      // Catch up everything the hidden shell produced in one paint.
      flush();
      inputRef.current?.focus();
      scrollToBottom();
    }
  }, [active, flush, scrollToBottom]);

  const spawnShell = useCallback(() => {
    cleanupRef.current.forEach((fn) => fn());
    cleanupRef.current = [];
    cancelFlush();

    const cwd = rootPath || undefined;
    window.electronAPI.terminal.spawn(id, cwd);
    setAlive(true);
    rawRef.current = '';
    setOutput('');

    const unsub1 = window.electronAPI.terminal.onData((p: { id: string; data: string }) => {
      if (p.id !== id) return;
      rawRef.current = appendScrollback(rawRef.current, p.data);
      // Hidden terminals must not re-render or re-parse on every chunk.
      if (activeRef.current) scheduleFlush();
    });
    const unsub2 = window.electronAPI.terminal.onExit((p: { id: string; code: number }) => {
      if (p.id !== id) return;
      rawRef.current = appendScrollback(rawRef.current, `\n[Process exited with code ${p.code}]\n`);
      if (activeRef.current) flush();
      setAlive(false);
    });
    cleanupRef.current = [unsub1, unsub2];
  }, [id, rootPath, cancelFlush, flush, scheduleFlush]);

  useEffect(() => {
    spawnShell();
    return () => {
      cancelFlush();
      cleanupRef.current.forEach((fn) => fn());
      window.electronAPI.terminal.kill(id);
    };
  }, []);

  useEffect(() => {
    scrollToBottom();
  }, [output, scrollToBottom]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!alive) {
      spawnShell();
      return;
    }
    // Echo the command into the scrollback so the session reads like a real
    // terminal (the piped, non-TTY shell does not echo input itself).
    rawRef.current = appendScrollback(rawRef.current, `$ ${input}\n`);
    setOutput(rawRef.current);
    window.electronAPI.terminal.write(id, input + '\n');
    setInput('');
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'c' && e.ctrlKey) {
      e.preventDefault();
      window.electronAPI.terminal.write(id, '\x03');
    }
  };

  // Join the bounded scrollback and parse ANSI color/style codes into styled spans.
  const segments = useMemo(() => parseAnsi(output), [output]);

  return (
    <div
      ref={scrollRef}
      className={`h-full overflow-y-auto px-4 py-2 font-mono text-[13px] leading-[1.6] text-[var(--text-primary)] whitespace-pre-wrap break-all ${active ? '' : 'hidden'}`}
      onClick={() => inputRef.current?.focus()}
    >
      {segments.map((seg, i) => (
        <span key={i} style={seg.style}>{seg.text}</span>
      ))}
      {alive ? (
        <form onSubmit={handleSubmit} className="terminal-prompt flex items-center gap-1.5 rounded px-1 -mx-1">
          <span className="text-[var(--accent)] shrink-0">$</span>
          <input
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            className="flex-1 bg-transparent font-mono text-[13px] outline-none caret-[var(--accent)]"
            spellCheck={false}
            autoComplete="off"
          />
        </form>
      ) : (
        <button
          onClick={spawnShell}
          className="mt-1 text-[13px] text-[var(--text-muted)] hover:text-[var(--accent)] transition-colors cursor-pointer"
        >
          Press to restart shell...
        </button>
      )}
    </div>
  );
}
