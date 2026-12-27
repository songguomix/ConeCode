import { decryptJson, encryptJson } from './e2e';

export const DIRECT_SIGNAL_PREFIX = 'conecode-direct:v1:';
export const DIRECT_PROTOCOL_VERSION = 1;
const MAX_SIGNAL_LENGTH = 2 * 1024 * 1024;
const MAX_CLOCK_SKEW_MS = 10 * 60 * 1000;

function frameAssociatedData(workspaceId: string, senderId: string, sequence: number, sentAt: number): string {
  return `direct:${workspaceId}:${senderId}:${sequence}:${sentAt}`;
}

export type DirectPeerRole = 'offerer' | 'answerer';

export interface DirectPeerSignal {
  version: 1;
  kind: 'offer' | 'answer';
  workspaceId: string;
  peerId: string;
  description: RTCSessionDescriptionInit;
}

export interface DirectPeerFrame {
  version: 1;
  workspaceId: string;
  senderId: string;
  sequence: number;
  sentAt: number;
  ciphertext: string;
}

export interface DirectPeerMessage<T = unknown> {
  payload: T;
  frame: DirectPeerFrame;
}

export interface DirectPeerOptions {
  workspaceId: string;
  passphrase: string;
  peerId?: string;
  rtcFactory?: (configuration: RTCConfiguration) => RTCPeerConnection;
  onMessage?: (message: DirectPeerMessage) => void | Promise<void>;
  onStateChange?: (state: RTCPeerConnectionState | 'new') => void;
}

function randomId(prefix: string): string {
  const uuid = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().replace(/-/g, '').slice(0, 20)
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}-${uuid}`;
}

function textToBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToText(value: string): string {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = `${normalized}${'='.repeat((4 - (normalized.length % 4)) % 4)}`;
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function encodeDirectSignal(signal: DirectPeerSignal): string {
  validateSignal(signal);
  return `${DIRECT_SIGNAL_PREFIX}${textToBase64Url(JSON.stringify(signal))}`;
}

export function decodeDirectSignal(value: string): DirectPeerSignal {
  if (typeof value !== 'string' || !value.startsWith(DIRECT_SIGNAL_PREFIX) || value.length > MAX_SIGNAL_LENGTH) {
    throw new Error('直连信令格式无效');
  }
  try {
    const signal = JSON.parse(base64UrlToText(value.slice(DIRECT_SIGNAL_PREFIX.length))) as DirectPeerSignal;
    validateSignal(signal);
    return signal;
  } catch (error) {
    if (error instanceof Error && error.message === '直连信令格式无效') throw error;
    throw new Error('直连信令格式无效');
  }
}

function validateSignal(signal: DirectPeerSignal): void {
  if (!signal || signal.version !== DIRECT_PROTOCOL_VERSION
    || (signal.kind !== 'offer' && signal.kind !== 'answer')
    || typeof signal.workspaceId !== 'string' || !signal.workspaceId || signal.workspaceId.length > 160
    || typeof signal.peerId !== 'string' || !signal.peerId || signal.peerId.length > 120
    || !signal.description || typeof signal.description.sdp !== 'string' || !signal.description.sdp.trim()) {
    throw new Error('直连信令格式无效');
  }
  if (signal.kind === 'offer' && signal.description.type !== 'offer') throw new Error('直连信令格式无效');
  if (signal.kind === 'answer' && signal.description.type !== 'answer') throw new Error('直连信令格式无效');
}

function validateWorkspaceId(workspaceId: string): void {
  if (typeof workspaceId !== 'string' || !workspaceId || workspaceId.length > 160) throw new Error('直连工作区无效');
}

function validatePeerId(peerId: string): void {
  if (typeof peerId !== 'string' || !peerId || peerId.length > 120) throw new Error('直连设备标识无效');
}

export async function buildDirectFrame<T>(
  payload: T,
  input: { workspaceId: string; senderId: string; sequence: number; sentAt?: number; passphrase: string },
): Promise<DirectPeerFrame> {
  validateWorkspaceId(input.workspaceId);
  validatePeerId(input.senderId);
  if (!Number.isSafeInteger(input.sequence) || input.sequence < 1) throw new Error('直连消息序号无效');
  const sentAt = input.sentAt ?? Date.now();
  if (!Number.isFinite(sentAt) || sentAt <= 0) throw new Error('直连消息时间无效');
  const ciphertext = await encryptJson(
    payload,
    input.passphrase,
    frameAssociatedData(input.workspaceId, input.senderId, input.sequence, sentAt),
  );
  return {
    version: DIRECT_PROTOCOL_VERSION,
    workspaceId: input.workspaceId,
    senderId: input.senderId,
    sequence: input.sequence,
    sentAt,
    ciphertext,
  };
}

export async function decryptDirectFrame<T>(
  frame: DirectPeerFrame,
  input: { workspaceId: string; passphrase: string; lastSequence?: number; now?: number },
): Promise<DirectPeerMessage<T>> {
  validateWorkspaceId(input.workspaceId);
  if (!frame || frame.version !== DIRECT_PROTOCOL_VERSION || frame.workspaceId !== input.workspaceId) {
    throw new Error('直连消息工作区不匹配');
  }
  validatePeerId(frame.senderId);
  if (!Number.isSafeInteger(frame.sequence) || frame.sequence < 1) throw new Error('直连消息序号无效');
  const lastSequence = input.lastSequence || 0;
  if (frame.sequence <= lastSequence) throw new Error('直连消息重复或乱序');
  if (!Number.isFinite(frame.sentAt) || Math.abs((input.now ?? Date.now()) - frame.sentAt) > MAX_CLOCK_SKEW_MS) {
    throw new Error('直连消息已过期');
  }
  if (typeof frame.ciphertext !== 'string' || !frame.ciphertext) throw new Error('直连消息密文无效');
  const payload = await decryptJson<T>(
    frame.ciphertext,
    input.passphrase,
    frameAssociatedData(input.workspaceId, frame.senderId, frame.sequence, frame.sentAt),
  );
  return { payload, frame };
}

function defaultRtcFactory(configuration: RTCConfiguration): RTCPeerConnection {
  if (typeof RTCPeerConnection === 'undefined') throw new Error('当前环境不支持跨设备直连');
  return new RTCPeerConnection(configuration);
}

function waitForIceGathering(connection: RTCPeerConnection, timeoutMs = 12_000): Promise<void> {
  if (connection.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      connection.removeEventListener('icegatheringstatechange', onIceGatheringStateChange);
      resolve();
    };
    const onIceGatheringStateChange = () => {
      if (connection.iceGatheringState === 'complete') finish();
    };
    connection.addEventListener('icegatheringstatechange', onIceGatheringStateChange);
    setTimeout(finish, timeoutMs);
  });
}

/**
 * A no-signaling-server WebRTC peer. Users exchange the returned offer and
 * answer strings manually. No STUN/TURN servers are configured, so only direct
 * host candidates are used.
 */
export class DirectPeerConnection {
  readonly workspaceId: string;
  readonly peerId: string;
  private readonly passphrase: string;
  private readonly rtcFactory: (configuration: RTCConfiguration) => RTCPeerConnection;
  private readonly onMessage?: DirectPeerOptions['onMessage'];
  private readonly onStateChange?: DirectPeerOptions['onStateChange'];
  private connection: RTCPeerConnection | null = null;
  private channel: RTCDataChannel | null = null;
  private sequence = 0;
  private readonly lastSequences = new Map<string, number>();

  constructor(options: DirectPeerOptions) {
    validateWorkspaceId(options.workspaceId);
    validatePeerId(options.peerId || 'peer');
    if (!options.passphrase || options.passphrase.length < 12) throw new Error('直连口令至少需要 12 个字符');
    this.workspaceId = options.workspaceId;
    this.peerId = options.peerId || randomId('peer');
    this.passphrase = options.passphrase;
    this.rtcFactory = options.rtcFactory || defaultRtcFactory;
    this.onMessage = options.onMessage;
    this.onStateChange = options.onStateChange;
  }

  get state(): RTCPeerConnectionState | 'new' {
    return this.connection?.connectionState || 'new';
  }

  get isOpen(): boolean {
    return this.channel?.readyState === 'open';
  }

  async createOffer(): Promise<string> {
    this.close();
    const connection = this.createConnection();
    const channel = connection.createDataChannel('conecode-direct', { ordered: true });
    this.bindChannel(channel);
    const offer = await connection.createOffer();
    await connection.setLocalDescription(offer);
    await waitForIceGathering(connection);
    return encodeDirectSignal({ version: 1, kind: 'offer', workspaceId: this.workspaceId, peerId: this.peerId, description: connection.localDescription || offer });
  }

  async acceptOffer(encodedOffer: string): Promise<string> {
    const offer = decodeDirectSignal(encodedOffer);
    if (offer.kind !== 'offer' || offer.workspaceId !== this.workspaceId) throw new Error('直连邀请不属于当前群组');
    this.close();
    const connection = this.createConnection();
    connection.ondatachannel = (event) => this.bindChannel(event.channel);
    await connection.setRemoteDescription(offer.description);
    const answer = await connection.createAnswer();
    await connection.setLocalDescription(answer);
    await waitForIceGathering(connection);
    return encodeDirectSignal({ version: 1, kind: 'answer', workspaceId: this.workspaceId, peerId: this.peerId, description: connection.localDescription || answer });
  }

  async acceptAnswer(encodedAnswer: string): Promise<void> {
    const answer = decodeDirectSignal(encodedAnswer);
    if (answer.kind !== 'answer' || answer.workspaceId !== this.workspaceId) throw new Error('直连应答不属于当前群组');
    if (!this.connection) throw new Error('请先在本设备创建直连邀请');
    await this.connection.setRemoteDescription(answer.description);
  }

  async send<T>(payload: T): Promise<void> {
    if (!this.channel || this.channel.readyState !== 'open') throw new Error('直连尚未建立');
    const sequence = ++this.sequence;
    const frame = await buildDirectFrame(payload, {
      workspaceId: this.workspaceId,
      senderId: this.peerId,
      sequence,
      passphrase: this.passphrase,
    });
    this.channel.send(JSON.stringify(frame));
  }

  close(): void {
    try { this.channel?.close(); } catch {}
    try { this.connection?.close(); } catch {}
    this.channel = null;
    this.connection = null;
    this.sequence = 0;
    this.lastSequences.clear();
    this.onStateChange?.('new');
  }

  private createConnection(): RTCPeerConnection {
    const connection = this.rtcFactory({ iceServers: [] });
    this.connection = connection;
    connection.onconnectionstatechange = () => this.onStateChange?.(connection.connectionState);
    connection.oniceconnectionstatechange = () => {
      if (connection.iceConnectionState === 'failed' || connection.iceConnectionState === 'disconnected') this.onStateChange?.(connection.connectionState);
    };
    return connection;
  }

  private bindChannel(channel: RTCDataChannel): void {
    this.channel = channel;
    channel.onmessage = (event) => {
      void this.receive(event.data);
    };
  }

  private async receive(raw: unknown): Promise<void> {
    if (typeof raw !== 'string') return;
    let frame: DirectPeerFrame;
    try { frame = JSON.parse(raw) as DirectPeerFrame; } catch { return; }
    const lastSequence = this.lastSequences.get(frame.senderId) || 0;
    try {
      const message = await decryptDirectFrame(frame, {
        workspaceId: this.workspaceId,
        passphrase: this.passphrase,
        lastSequence,
      });
      this.lastSequences.set(frame.senderId, frame.sequence);
      await this.onMessage?.(message);
    } catch {
      // Invalid, replayed and stale frames are discarded without affecting the channel.
    }
  }
}
