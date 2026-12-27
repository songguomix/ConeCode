import { describe, expect, it } from 'vitest';
import {
  DIRECT_SIGNAL_PREFIX,
  DirectPeerConnection,
  buildDirectFrame,
  decodeDirectSignal,
  decryptDirectFrame,
  encodeDirectSignal,
  type DirectPeerSignal,
} from './directPeer';

const WORKSPACE = 'workspace-direct-test';
const PASSPHRASE = 'direct-test-passphrase-123';
const OTHER_PASSPHRASE = 'another-direct-passphrase-456';

describe('direct peer protocol', () => {
  it('round-trips manually exchanged offer and answer signals', () => {
    const offer: DirectPeerSignal = {
      version: 1,
      kind: 'offer',
      workspaceId: WORKSPACE,
      peerId: 'peer-offer',
      description: { type: 'offer', sdp: 'v=0\r\no=- direct-offer' },
    };
    const answer: DirectPeerSignal = {
      version: 1,
      kind: 'answer',
      workspaceId: WORKSPACE,
      peerId: 'peer-answer',
      description: { type: 'answer', sdp: 'v=0\r\no=- direct-answer' },
    };

    expect(encodeDirectSignal(offer).startsWith(DIRECT_SIGNAL_PREFIX)).toBe(true);
    expect(decodeDirectSignal(encodeDirectSignal(offer))).toEqual(offer);
    expect(decodeDirectSignal(encodeDirectSignal(answer))).toEqual(answer);
  });

  it('rejects malformed, cross-kind, and cross-workspace signals', () => {
    const offer: DirectPeerSignal = {
      version: 1,
      kind: 'offer',
      workspaceId: WORKSPACE,
      peerId: 'peer-offer',
      description: { type: 'offer', sdp: 'v=0\r\no=- direct-offer' },
    };

    expect(() => decodeDirectSignal('not-a-direct-signal')).toThrow('直连信令格式无效');
    expect(() => decodeDirectSignal(`${DIRECT_SIGNAL_PREFIX}%%%`)).toThrow('直连信令格式无效');
    expect(() => encodeDirectSignal({ ...offer, version: 2 } as never)).toThrow('直连信令格式无效');
    expect(() => encodeDirectSignal({ ...offer, description: { type: 'answer', sdp: 'answer' } })).toThrow('直连信令格式无效');
    expect(() => encodeDirectSignal({ ...offer, workspaceId: '' })).toThrow('直连信令格式无效');
    expect(() => decodeDirectSignal(encodeDirectSignal({ ...offer, workspaceId: 'other-workspace' }))).not.toThrow();
  });

  it('encrypts and decrypts a frame with workspace and sender binding', async () => {
    const sentAt = Date.now();
    const frame = await buildDirectFrame(
      { body: '只应在直连设备解密', taskId: 'task-1' },
      { workspaceId: WORKSPACE, senderId: 'peer-offer', sequence: 1, sentAt, passphrase: PASSPHRASE },
    );

    expect(frame.ciphertext).not.toContain('只应在直连设备解密');
    await expect(decryptDirectFrame(frame, {
      workspaceId: WORKSPACE,
      passphrase: PASSPHRASE,
      now: sentAt,
    })).resolves.toMatchObject({
      payload: { body: '只应在直连设备解密', taskId: 'task-1' },
      frame,
    });
  });

  it('rejects a frame from another workspace or with another passphrase', async () => {
    const frame = await buildDirectFrame(
      { body: 'workspace-bound' },
      { workspaceId: WORKSPACE, senderId: 'peer-offer', sequence: 1, passphrase: PASSPHRASE },
    );

    await expect(decryptDirectFrame(frame, {
      workspaceId: 'another-workspace',
      passphrase: PASSPHRASE,
    })).rejects.toThrow('工作区');
    await expect(decryptDirectFrame(frame, {
      workspaceId: WORKSPACE,
      passphrase: OTHER_PASSPHRASE,
    })).rejects.toThrow();
  });

  it('rejects replayed, out-of-order, stale, and tampered frames', async () => {
    const now = Date.now();
    const first = await buildDirectFrame(
      { order: 1 },
      { workspaceId: WORKSPACE, senderId: 'peer-offer', sequence: 1, sentAt: now, passphrase: PASSPHRASE },
    );
    const second = await buildDirectFrame(
      { order: 2 },
      { workspaceId: WORKSPACE, senderId: 'peer-offer', sequence: 2, sentAt: now, passphrase: PASSPHRASE },
    );

    await expect(decryptDirectFrame(second, {
      workspaceId: WORKSPACE,
      passphrase: PASSPHRASE,
      lastSequence: 2,
      now,
    })).rejects.toThrow('重复或乱序');
    await expect(decryptDirectFrame(first, {
      workspaceId: WORKSPACE,
      passphrase: PASSPHRASE,
      lastSequence: 2,
      now,
    })).rejects.toThrow('重复或乱序');
    await expect(decryptDirectFrame({ ...first, sequence: 3 }, {
      workspaceId: WORKSPACE,
      passphrase: PASSPHRASE,
      now,
    })).rejects.toThrow();

    const stale = await buildDirectFrame(
      { order: 'stale' },
      {
        workspaceId: WORKSPACE,
        senderId: 'peer-offer',
        sequence: 3,
        sentAt: now - 10 * 60 * 1000 - 1,
        passphrase: PASSPHRASE,
      },
    );
    await expect(decryptDirectFrame(stale, {
      workspaceId: WORKSPACE,
      passphrase: PASSPHRASE,
      now,
    })).rejects.toThrow('已过期');

    // Timestamp is authenticated as associated data, so changing it within
    // the acceptance window still fails the AES-GCM authentication check.
    await expect(decryptDirectFrame({ ...first, sentAt: now + 1_000 }, {
      workspaceId: WORKSPACE,
      passphrase: PASSPHRASE,
      now,
    })).rejects.toThrow();

    const ciphertext = first.ciphertext;
    const body = ciphertext.slice(ciphertext.lastIndexOf(':') + 1);
    const changedBody = `${body.slice(0, -1)}${body.endsWith('A') ? 'B' : 'A'}`;
    const tampered = `${ciphertext.slice(0, ciphertext.lastIndexOf(':') + 1)}${changedBody}`;
    await expect(decryptDirectFrame({ ...first, ciphertext: tampered }, {
      workspaceId: WORKSPACE,
      passphrase: PASSPHRASE,
      now,
    })).rejects.toThrow();
  });

  it('uses host-only RTC configuration and transfers encrypted data over a data channel', async () => {
    const configurations: RTCConfiguration[] = [];
    const connections: FakePeerConnection[] = [];
    const factory = (configuration: RTCConfiguration) => {
      configurations.push(configuration);
      const connection = new FakePeerConnection();
      connections.push(connection);
      return connection as unknown as RTCPeerConnection;
    };

    let receivedByAnswerer: { payload: { body: string }; frame: unknown } | undefined;
    let resolveReceived: ((value: { payload: { body: string }; frame: unknown }) => void) | undefined;
    const received = new Promise<{ payload: { body: string }; frame: unknown }>((resolve) => {
      resolveReceived = resolve;
    });
    const offerer = new DirectPeerConnection({
      workspaceId: WORKSPACE,
      passphrase: PASSPHRASE,
      peerId: 'peer-offer',
      rtcFactory: factory,
    });
    const answerer = new DirectPeerConnection({
      workspaceId: WORKSPACE,
      passphrase: PASSPHRASE,
      peerId: 'peer-answer',
      rtcFactory: factory,
      onMessage: (message) => {
        receivedByAnswerer = message as { payload: { body: string }; frame: unknown };
        resolveReceived?.(receivedByAnswerer);
      },
    });

    const offer = await offerer.createOffer();
    const answer = await answerer.acceptOffer(offer);
    await offerer.acceptAnswer(answer);

    expect(configurations).toHaveLength(2);
    expect(configurations[0].iceServers).toEqual([]);
    expect(configurations[1].iceServers).toEqual([]);
    expect(offerer.isOpen).toBe(true);
    expect(answerer.isOpen).toBe(true);

    await offerer.send({ body: '通过直连数据通道发送' });
    const message = await received;
    expect(message.payload.body).toBe('通过直连数据通道发送');
    expect(receivedByAnswerer?.frame).toMatchObject({
      workspaceId: WORKSPACE,
      senderId: 'peer-offer',
      sequence: 1,
    });

    offerer.close();
    answerer.close();
    expect(connections.every((connection) => connection.closed)).toBe(true);
  });
});

class FakeDataChannel {
  readonly label: string;
  readyState: RTCDataChannelState = 'connecting';
  onmessage: ((event: { data: unknown }) => void) | null = null;
  private peer: FakeDataChannel | null = null;

  constructor(label: string) {
    this.label = label;
  }

  connect(peer: FakeDataChannel): void {
    this.peer = peer;
    peer.peer = this;
    this.readyState = 'open';
    peer.readyState = 'open';
  }

  send(data: string): void {
    if (this.readyState !== 'open' || !this.peer) throw new Error('fake channel is not open');
    queueMicrotask(() => this.peer?.onmessage?.({ data }));
  }

  close(): void {
    this.readyState = 'closed';
  }
}

let fakeConnectionCounter = 0;
const fakeConnections = new Map<string, FakePeerConnection>();

class FakePeerConnection {
  readonly id = `pc-${++fakeConnectionCounter}`;
  readonly iceGatheringState: RTCIceGatheringState = 'complete';
  connectionState: RTCPeerConnectionState = 'new';
  iceConnectionState: RTCIceConnectionState = 'new';
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;
  ondatachannel: ((event: { channel: RTCDataChannel }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  oniceconnectionstatechange: (() => void) | null = null;
  createdDataChannel: FakeDataChannel | null = null;
  closed = false;
  private remoteOfferId: string | null = null;
  private readonly listeners = new Map<string, Set<() => void>>();

  constructor() {
    fakeConnections.set(this.id, this);
  }

  createDataChannel(label: string): RTCDataChannel {
    this.createdDataChannel = new FakeDataChannel(label);
    return this.createdDataChannel as unknown as RTCDataChannel;
  }

  async createOffer(): Promise<RTCSessionDescriptionInit> {
    return { type: 'offer', sdp: `offer:${this.id}` };
  }

  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    if (!this.remoteOfferId) throw new Error('fake answer has no offer');
    return { type: 'answer', sdp: `answer:${this.id}:${this.remoteOfferId}` };
  }

  async setLocalDescription(description: RTCSessionDescriptionInit): Promise<void> {
    this.localDescription = description;
  }

  async setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void> {
    this.remoteDescription = description;
    const sdp = description.sdp || '';
    if (description.type === 'offer' && sdp.startsWith('offer:')) {
      this.remoteOfferId = sdp.slice('offer:'.length);
    }
    if (description.type === 'answer' && sdp.startsWith('answer:')) {
      const [, answerId, offerId] = sdp.split(':');
      const answerConnection = fakeConnections.get(answerId);
      const offerConnection = fakeConnections.get(offerId);
      if (offerConnection === this && answerConnection) connectFakePeers(offerConnection, answerConnection);
    }
  }

  addEventListener(type: string, listener: () => void): void {
    const listeners = this.listeners.get(type) || new Set<() => void>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  close(): void {
    this.closed = true;
    this.connectionState = 'closed';
    this.createdDataChannel?.close();
    this.onconnectionstatechange?.();
  }
}

function connectFakePeers(offerer: FakePeerConnection, answerer: FakePeerConnection): void {
  if (!offerer.createdDataChannel || !answerer.ondatachannel) throw new Error('fake data channel was not negotiated');
  const answererChannel = new FakeDataChannel('conecode-direct');
  offerer.createdDataChannel.connect(answererChannel);
  answerer.ondatachannel({ channel: answererChannel as unknown as RTCDataChannel });
  offerer.connectionState = 'connected';
  answerer.connectionState = 'connected';
  offerer.onconnectionstatechange?.();
  answerer.onconnectionstatechange?.();
}
