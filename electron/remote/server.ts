import http from 'http';
import https from 'https';
import { EventEmitter } from 'events';
import crypto from 'crypto';
import { StringDecoder } from 'string_decoder';
import { getMobileClientHtml } from './mobileClient';
import { loadRemoteTls, type RemoteTls } from './tls';

// A tiny HTTPS + Server-Sent-Events bridge that lets a phone mirror and control
// the desktop ConeCode session. The desktop renderer remains the single source
// of truth: it pushes state snapshots through `publish()` (fanned out to every
// connected phone over SSE) and receives phone actions via the `command` event.
//
// SSE (not WebSocket) keeps this dependency-free — server→phone push is the only
// streaming direction we need; phone→server actions go through plain POST /cmd.
//
// TLS identity is generated locally and persisted per installation. Clients must
// pair with this installation's certificate; no shared private key is bundled.
// Every route also requires the fresh random token minted by start().

export interface RemoteCommand {
  type: string;
  [key: string]: any;
}

interface RemoteDevice {
  res: http.ServerResponse;
  ip: string;
  since: number;
  requestKey?: string;
  replies: Map<string, { reqId: string; expires: number }>;
}

const CLIENT_HEADER = 'x-remote-client';
const REPLY_PREFIX = 'cone-reply:';
const REPLY_TTL = 16 * 60_000;
const LEGACY_REQUESTS = new Set([
  'answerQuestion', 'rsiControl', 'rsiDirection', 'changeDetail', 'listDir',
  'readFile', 'writeFile', 'uploadFile', 'exec', 'openFolder',
]);

export class RemoteServer extends EventEmitter {
  private server: https.Server | null = null;
  private starting: Promise<{ port: number; token: string }> | null = null;
  private generation = 0;
  // Connected phones, keyed by a per-connection id so the UI can list/kick them.
  private clients = new Map<string, RemoteDevice>();
  private clientSeq = 0;
  private commands = new Set<http.IncomingMessage>();
  // IPs kicked this session; rejected with 403 so they can't reconnect. Cleared on stop.
  private blocked = new Set<string>();
  // The most recent state frame, replayed to any phone that (re)connects.
  private latest: any = { type: 'state', snapshot: null };

  port: number | null = null;
  token: string | null = null;
  /** SHA-256 of this install's remote TLS cert — phones pin it via `fp=`. */
  fingerprint: string | null = null;
  // Optional extra login factor. The token rides in the QR (convenience); the
  // password is entered/stored separately, so seeing the QR alone isn't enough.
  // Persisted by the renderer and re-applied on start; kept across stop().
  private password: string | null = null;

  setPassword(pw: string | null): void {
    const next = pw || null;
    if (next === this.password) return;
    this.password = next;
    if (this.clients.size) {
      const clients = [...this.clients.values()];
      this.clients.clear();
      for (const client of clients) client.res.end();
      this.emit('clients', 0);
    }
  }

  hasPassword(): boolean {
    return !!this.password;
  }

  getPassword(): string | null {
    return this.password;
  }

  isRunning(): boolean {
    return !!this.server;
  }

  clientCount(): number {
    return this.clients.size;
  }

  // Connected phones, for the desktop "connected devices" list.
  clientList(): { id: string; ip: string; since: number }[] {
    return [...this.clients.entries()].map(([id, c]) => ({ id, ip: c.ip, since: c.since }));
  }

  // Forcibly disconnect a phone (the desktop "kick" button).
  kick(id: string): void {
    const c = this.clients.get(id);
    if (c) {
      if (c.ip && c.ip !== 'unknown') this.blocked.add(c.ip); // keep it out on reconnect
      try { c.res.end(); } catch {}
      if (this.clients.delete(id)) this.emit('clients', this.clients.size);
    }
  }

  // Re-allow a previously kicked IP.
  unblock(ip: string): void {
    this.blocked.delete(ip);
  }

  async start(dataDir: string, preferredPort = 8723): Promise<{ port: number; token: string }> {
    if (this.starting) return this.starting;
    if (this.server && this.port && this.token) return { port: this.port, token: this.token };
    const generation = this.generation;
    const starting = (async () => {
      const tls = await loadRemoteTls(dataDir);
      if (generation !== this.generation) throw new Error('Remote start cancelled');
      this.token = crypto.randomBytes(16).toString('hex');
      this.fingerprint = tls.fingerprint;
      const port = await this.listen(preferredPort, tls);
      if (generation !== this.generation) {
        this.stop();
        throw new Error('Remote start cancelled');
      }
      this.port = port;
      return { port, token: this.token! };
    })();
    this.starting = starting;
    try { return await starting; }
    finally { if (this.starting === starting) this.starting = null; }
  }

  stop(): void {
    this.generation++;
    for (const request of this.commands) request.destroy();
    this.commands.clear();
    for (const c of this.clients.values()) {
      try { c.res.end(); } catch {}
    }
    this.clients.clear();
    this.blocked.clear();
    if (this.server) {
      try { this.server.close(); } catch {}
      this.server = null;
    }
    this.port = null;
    this.token = null;
    this.fingerprint = null;
    // Keep the last state frame: the renderer keeps running, so it stays current,
    // and it is replayed to the next phone that connects after a restart — without
    // it, a reconnect would receive a null snapshot and the phone would never leave
    // its connect screen until something on the desktop changed.
    this.emit('clients', 0);
  }

  // Fan a frame out to every connected phone and remember it as the replay value.
  publish(frame: any): void {
    if (frame?.type === 'reply') {
      if (typeof frame.reqId !== 'string') return;
      if (frame.reqId.startsWith(REPLY_PREFIX)) {
        for (const client of this.clients.values()) {
          const pending = client.replies.get(frame.reqId);
          if (!pending) continue;
          client.replies.delete(frame.reqId);
          if (pending.expires >= Date.now()) this.writeFrame(client, { ...frame, reqId: pending.reqId });
          return;
        }
        return;
      }
      // Older clients only receive legacy replies. Native requests use a private
      // route, including when a legacy browser is connected at the same time.
      for (const client of this.clients.values()) {
        if (!client.requestKey) this.writeFrame(client, frame);
      }
      return;
    }
    if (frame?.type === 'state' && frame.snapshot) {
      // Publish install metadata; Android selects bindings using its verified connection identity.
      frame = { ...frame, snapshot: { ...frame.snapshot, computerId: this.fingerprint, screenControlProvider: 'uuRemote' } };
    }
    if (frame && frame.type === 'state') this.latest = frame;
    if (!this.clients.size) return;
    const data = `data: ${JSON.stringify(frame)}\n\n`;
    for (const client of this.clients.values()) this.writeData(client, data);
  }

  private writeFrame(client: RemoteDevice, frame: unknown): void {
    this.writeData(client, `data: ${JSON.stringify(frame)}\n\n`);
  }

  private writeData(client: RemoteDevice, data: string): void {
    // A stalled SSE reader must not retain unbounded state/file replies.
    if (client.res.writableLength > 4_000_000) { client.res.destroy(); return; }
    try { client.res.write(data); } catch { client.res.destroy(); }
  }

  // Bind to `preferred`, scanning upward a few ports if it is already in use.
  private listen(preferred: number, tls: RemoteTls): Promise<number> {
    return new Promise((resolve, reject) => {
      let port = preferred;
      let attempts = 0;
      const srv = https.createServer(
        tls,
        (req, res) => this.handle(req, res),
      );
      srv.on('error', (err: any) => {
        if (err?.code === 'EADDRINUSE' && attempts < 20) {
          attempts++;
          port++;
          setTimeout(() => srv.listen(port, '0.0.0.0'), 0);
        } else {
          reject(err);
        }
      });
      srv.on('listening', () => {
        this.server = srv;
        resolve(port);
      });
      srv.listen(port, '0.0.0.0');
    });
  }

  private authed(req: http.IncomingMessage, url: URL): boolean {
    const t = url.searchParams.get('t') || (req.headers['x-remote-token'] as string) || '';
    if (!this.token || !secureTextEqual(t, this.token)) return false;
    const p = url.searchParams.get('p') || (req.headers['x-remote-pass'] as string) || '';
    if (this.password) {
      // A password is set → every route requires it (header for the native app,
      // `?p=` query for the EventSource-based web client).
      if (!secureTextEqual(p, this.password)) return false;
    } else {
      // No password set → LAN is allowed, but PUBLIC (tunnel) access is not: a
      // request that arrived via a tunnel carries forwarding headers (Cloudflare's
      // cf-connecting-ip / cf-ray, or ngrok's x-forwarded-*). Reject those so the
      // public link can never be used without a password.
      const viaTunnel = !!(
        req.headers['cf-connecting-ip'] ||
        req.headers['cf-ray'] ||
        req.headers['x-forwarded-for'] ||
        req.headers['x-forwarded-host']
      );
      if (viaTunnel) return false;
    }
    return true;
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    const url = new URL(req.url || '/', 'http://localhost');
    const path = url.pathname;

    if (path === '/favicon.ico') {
      res.writeHead(204).end();
      return;
    }

    // A kicked device is blocked by IP so it can't immediately reconnect (the
    // token alone would otherwise let it straight back in). 403 → the phone stops.
    if (this.blocked.has(clientIp(req))) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    if (!this.authed(req, url)) {
      res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Unauthorized');
      return;
    }

    if (path === '/' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(getMobileClientHtml());
      return;
    }

    if (path === '/api/state' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(this.latest));
      return;
    }

    if (path === '/events' && req.method === 'GET') {
      this.openStream(req, res);
      return;
    }

    if (path === '/cmd' && req.method === 'POST') {
      this.readCommand(req, res, url);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }

  private openStream(req: http.IncomingMessage, res: http.ServerResponse): void {
    const requestKey = req.headers[CLIENT_HEADER];
    if (requestKey !== undefined && (typeof requestKey !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(requestKey))) {
      res.writeHead(400).end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    // Replay current state immediately so a fresh phone renders without waiting.
    try { res.write(`data: ${JSON.stringify(this.latest)}\n\n`); } catch {}

    const id = String(++this.clientSeq);
    this.clients.set(id, { res, ip: clientIp(req), since: Date.now(), requestKey, replies: new Map() });
    this.emit('clients', this.clients.size);

    const ping = setInterval(() => {
      try { res.write(': ping\n\n'); } catch {}
    }, 25000);

    const close = () => {
      clearInterval(ping);
      if (this.clients.delete(id)) this.emit('clients', this.clients.size);
    };
    req.on('close', close);
    res.on('close', close);
  }

  private readCommand(req: http.IncomingMessage, res: http.ServerResponse, url: URL): void {
    const generation = this.generation;
    this.commands.add(req);
    res.on('close', () => this.commands.delete(req));
    req.setTimeout(15_000, () => req.destroy());
    const authorized = () => generation === this.generation && !this.blocked.has(clientIp(req)) && this.authed(req, url);
    let body = '';
    let bytes = 0;
    let tooBig = false;
    // TCP may split a Chinese character or emoji across chunks. Decode incrementally
    // instead of implicitly converting each Buffer to a UTF-8 string on its own.
    const decoder = new StringDecoder('utf8');
    req.on('data', (chunk) => {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += data.length;
      // Generous cap so phone "upload file" (base64) fits; still bounds abuse.
      if (bytes > 30_000_000) {
        tooBig = true;
        req.destroy();
        return;
      }
      body += decoder.write(data);
    });
    req.on('end', () => {
      body += decoder.end();
      if (tooBig) {
        res.writeHead(413).end();
        return;
      }
      if (!authorized()) { res.writeHead(403).end(); return; }
      let cmd: RemoteCommand;
      try { cmd = JSON.parse(body) as RemoteCommand; }
      catch { res.writeHead(400).end(); return; }
      if (!cmd || typeof cmd.type !== 'string') { res.writeHead(400).end(); return; }
      if (cmd.reqId !== undefined) {
        if (typeof cmd.reqId !== 'string' || !cmd.reqId || cmd.reqId.length > 100 || cmd.reqId.startsWith(REPLY_PREFIX)) {
          res.writeHead(400).end();
          return;
        }
        const requestKey = req.headers[CLIENT_HEADER];
        if (requestKey !== undefined) {
          const client = [...this.clients.values()].reverse().find((device) => device.requestKey === requestKey);
          if (!client) { res.writeHead(409).end(); return; }
          const now = Date.now();
          for (const [id, pending] of client.replies) {
            if (pending.expires < now) client.replies.delete(id);
          }
          if (client.replies.size >= 128) { res.writeHead(429).end(); return; }
          const id = REPLY_PREFIX + crypto.randomUUID();
          client.replies.set(id, { reqId: cmd.reqId, expires: now + REPLY_TTL });
          cmd.reqId = id;
        } else if (!LEGACY_REQUESTS.has(cmd.type)) {
          res.writeHead(409).end();
          return;
        }
      }
      this.emit('command', cmd);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
  }
}

// Best-effort client IP: the tunnel forwards the real visitor IP in
// cf-connecting-ip / x-forwarded-for; LAN connects expose it on the socket.
function clientIp(req: http.IncomingMessage): string {
  const socketIp = normalizeIp(req.socket.remoteAddress || '');
  // Forwarded client-IP headers are only trustworthy when they come from the
  // local tunnel proxy. A LAN peer can otherwise spoof them and evade the
  // per-IP kick block. cloudflared/ngrok connect to this server via loopback.
  const trustedProxy = socketIp === '127.0.0.1' || socketIp === '::1';
  const fwd = trustedProxy
    ? ((req.headers['cf-connecting-ip'] as string) || ((req.headers['x-forwarded-for'] as string) || '').split(',')[0].trim())
    : '';
  let ip = normalizeIp(fwd || socketIp);
  if (ip.startsWith('::ffff:')) ip = ip.slice(7); // IPv4-mapped IPv6
  return ip || 'unknown';
}

function normalizeIp(value: string): string {
  const trimmed = String(value || '').trim();
  return trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
}

function secureTextEqual(left: string, right: string): boolean {
  const a = Buffer.from(String(left || ''));
  const b = Buffer.from(String(right || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export const remoteServer = new RemoteServer();
