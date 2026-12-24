import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gptDetector, type GptDetectionResult } from '../core/constraints/gptDetector';
import type { AIModel, ProviderConfig } from '../types';
import { getGptConstraintStatus, learnGptConstraintAlias } from './gptConstraintChoice';
import { useModelStore } from './model.store';
import { useProviderStore } from './provider.store';

const GPT = 'gpt-4o';
const OTHER = 'claude-sonnet';
const ALIAS = 'private-deployment';
const probe: GptDetectionResult = {
  isGpt: true, rawModel: ALIAS, normalizedModel: GPT, isReasoningSeries: false,
  source: 'response_fingerprint', fingerprint: 'fp_abc',
};

type Answer = 'enable' | 'decline' | 'cancel';
const confirm = vi.fn<(id: string) => Promise<Answer>>();
const select = useModelStore.getState().selectModel;

function provider(id: string): ProviderConfig {
  return {
    id, name: id, type: 'custom', baseUrl: 'https://' + id + '.example', apiKey: '',
    defaultModel: GPT, timeout: 60000, enabled: true, createdAt: 1, updatedAt: 1,
  };
}

function model(providerId: string, id: string): AIModel {
  return {
    id, providerId, name: id, enabled: true, supportsText: true, supportsVision: false,
    supportsImageGeneration: false, supportsAudioInput: false, supportsAudioOutput: false,
    supportsFunctionCalling: true, supportsReasoning: false, contextWindow: 8192, maxOutputTokens: 1024,
  };
}

beforeEach(() => {
  confirm.mockReset().mockResolvedValue('enable');
  vi.stubGlobal('window', { electronAPI: {
    app: { confirmGptConstraints: confirm },
    recent: { add: async (id: string) => [id] },
  } });
  const providers = [provider('first'), provider('second')];
  useProviderStore.setState({ providers });
  useModelStore.setState({
    models: new Map(providers.map(({ id }) => [id, [GPT, OTHER, ALIAS].map((name) => model(id, name))])),
    selectedModelId: null, selectedProviderId: null,
  });
  gptDetector.clearAliasCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  gptDetector.clearAliasCache();
});

describe('automatic GPT constraints', () => {
  it('enables constraints for a picked GPT model without prompting and clears them on switch', () => {
    select(GPT, 'first', false);
    expect(getGptConstraintStatus('first', GPT)).toBe('UNASKED');
    select(GPT, 'first');
    expect(getGptConstraintStatus('first', GPT)).toBe('ENABLED');
    select(OTHER, 'first');
    expect(getGptConstraintStatus('first', GPT)).toBe('UNASKED');
    select(GPT, 'second');
    expect(getGptConstraintStatus('second', GPT)).toBe('ENABLED');
    expect(getGptConstraintStatus('first', GPT)).toBe('UNASKED');
    expect(confirm).not.toHaveBeenCalled();
  });
  it('scopes late alias identification to the selected provider', () => {
    select(ALIAS, 'first');
    select(ALIAS, 'second');
    learnGptConstraintAlias('first', ALIAS, probe);
    expect(getGptConstraintStatus('second', ALIAS)).toBe('UNASKED');
    select(ALIAS, 'first', false);
    learnGptConstraintAlias('first', ALIAS, probe);
    expect(getGptConstraintStatus('first', ALIAS)).toBe('UNASKED');
    select(ALIAS, 'first');
    expect(getGptConstraintStatus('first', ALIAS)).toBe('ENABLED');
    expect(confirm).not.toHaveBeenCalled();
  });
});
