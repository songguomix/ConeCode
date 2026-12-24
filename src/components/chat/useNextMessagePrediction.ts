import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Message } from '../../types/chat.types';
import {
  completedPredictionAnchor,
  generateNextMessagePrediction,
  nextPredictionRequestId,
  predictionRunKey,
  type PredictionAnchor,
} from '../../core/chat/nextMessagePrediction';

export type NextMessagePredictionState =
  | { status: 'idle' }
  | ({ status: 'loading' | 'error'; requestId: string } & PredictionAnchor)
  | ({ status: 'ready'; requestId: string; text: string } & PredictionAnchor);

interface ActivePrediction {
  requestId: string;
  runKey: string;
  started: boolean;
}

export function useNextMessagePrediction(options: {
  enabled: boolean;
  conversationId: string | null;
  messages: Message[];
  isStreaming: boolean;
  draft: string;
  model: { providerId: string; id: string } | null;
}) {
  const { enabled, conversationId, messages, isStreaming, draft, model } = options;
  const [state, setState] = useState<NextMessagePredictionState>({ status: 'idle' });
  const requestVersion = useRef(0);
  const activeRequest = useRef<ActivePrediction>();
  const requestedAnchors = useRef(new Set<string>());
  const anchor = useMemo(() => completedPredictionAnchor(messages, conversationId), [messages, conversationId]);

  const stopActive = useCallback(() => {
    const active = activeRequest.current;
    activeRequest.current = undefined;
    if (active?.started) {
      void window.electronAPI.chat.stop?.(active.runKey).catch(() => {});
    }
  }, []);

  const clear = useCallback(() => {
    requestVersion.current += 1;
    stopActive();
    setState({ status: 'idle' });
  }, [stopActive]);

  useEffect(() => {
    const version = ++requestVersion.current;
    stopActive();
    setState({ status: 'idle' });
    if (!enabled || !anchor || isStreaming || draft.length > 0) return;
    if (!model) {
      setState({ status: 'error', ...anchor, requestId: '' });
      return;
    }
    const key = `${anchor.conversationId}:${anchor.sourceMessageId}:${model.providerId}:${model.id}`;
    if (requestedAnchors.current.has(key)) return;
    const requestId = nextPredictionRequestId();
    const active: ActivePrediction = {
      requestId,
      runKey: predictionRunKey(anchor.conversationId, requestId),
      started: false,
    };
    let disposed = false;
    activeRequest.current = active;

    // StrictMode's first effect cleanup runs synchronously. Deferring I/O by one
    // microtask cancels that setup before it can produce a duplicate request.
    void queueMicrotask(async () => {
      if (disposed || requestVersion.current !== version) return;
      active.started = true;
      if (requestedAnchors.current.size >= 100) {
        const oldest = requestedAnchors.current.values().next().value;
        if (oldest) requestedAnchors.current.delete(oldest);
      }
      requestedAnchors.current.add(key);
      setState({ status: 'loading', ...anchor, requestId });
      try {
        const result = await generateNextMessagePrediction(
          {
            ...anchor,
            providerId: model.providerId,
            modelId: model.id,
            requestId,
            messages,
          },
          (params) => window.electronAPI.chat.stream(params),
        );
        if (activeRequest.current === active) activeRequest.current = undefined;
        if (disposed || requestVersion.current !== version) return;
        if (!result || result.conversationId !== anchor.conversationId || result.sourceMessageId !== anchor.sourceMessageId) {
          // Do not permanently burn the anchor on an empty/sanitized result;
          // clearing or editing the draft can trigger a fresh attempt.
          requestedAnchors.current.delete(key);
          setState({ status: 'idle' });
          return;
        }
        setState({ status: 'ready', ...anchor, text: result.text, requestId });
      } catch {
        if (activeRequest.current === active) activeRequest.current = undefined;
        requestedAnchors.current.delete(key);
        if (disposed || requestVersion.current !== version) return;
        setState({ status: 'error', ...anchor, requestId });
      }
    });

    return () => {
      disposed = true;
      if (activeRequest.current === active) stopActive();
    };
  }, [enabled, anchor, isStreaming, draft, model?.providerId, model?.id, stopActive, messages]);

  return { state, clear };
}
