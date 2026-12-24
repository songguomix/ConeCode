import { gptDetector, type GptDetectionResult } from '../core/constraints/gptDetector';
import type { ConstraintSessionStatus } from '../core/constraints/gptSessionState';
import { useProviderStore } from './provider.store';

interface Selection {
  providerId: string;
  modelId: string;
  explicit: boolean;
  status: ConstraintSessionStatus;
}

let selection: Selection | undefined;

function baseUrl(providerId: string) {
  return useProviderStore.getState().providers.find(provider => provider.id === providerId)?.baseUrl;
}

export function resetGptConstraintChoice(providerId: string | null, modelId: string | null) {
  selection = providerId && modelId
    ? { providerId, modelId, explicit: false, status: 'UNASKED' }
    : undefined;
}

export function getGptConstraintStatus(providerId: string, modelId: string): ConstraintSessionStatus {
  return selection?.providerId === providerId && selection.modelId === modelId ? selection.status : 'UNASKED';
}

function enableForSelection(current: Selection) {
  if (current.explicit && gptDetector.detect(current.modelId, baseUrl(current.providerId)).isGpt) {
    current.status = 'ENABLED';
  }
}

export function confirmPickedGptModel(providerId: string, modelId: string) {
  if (selection?.providerId !== providerId || selection.modelId !== modelId) return;
  selection.explicit = true;
  enableForSelection(selection);
}

export function learnGptConstraintAlias(providerId: string, modelId: string, probe: GptDetectionResult) {
  if (!probe.isGpt || probe.rawModel !== modelId) return;
  const url = baseUrl(providerId);
  gptDetector.recordAlias(url, modelId, probe.fingerprint, probe.normalizedModel);
  if (selection?.providerId === providerId && selection.modelId === modelId) {
    enableForSelection(selection);
  }
}
