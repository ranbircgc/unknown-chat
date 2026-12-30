interface MatchAttachment {
  sessionId: string;
  nickname: string;
  mode: "random" | "interests";
  interests: string[];
  language: string;
  roomId: string | null;
  expiresAt?: number;
  lastPeerId?: string;
  exiting?: boolean;
  rateWindowStartedAt?: number;
  messageCount?: number;
  typingCount?: number;
  voiceCount?: number;
  controlCount?: number;
  reportedRoomId?: string | null;
  pendingVoice?: { roomId: string; mimeType: string; durationMs: number; createdAt: number; clientId?: string } | null;
}

interface EventPayload {
  type?: unknown;
  roomId?: unknown;
  clientId?: unknown;
  text?: unknown;
  reason?: unknown;
  url?: unknown;
  alt?: unknown;
  mimeType?: unknown;
  durationMs?: unknown;
}

interface Env { DB: D1Database; }

const REPORT_REASONS = new Set(["Harassment or bullying", "Threats or violence", "Hate speech", "Sexual harassment or exploitation", "Scam or spam", "Sharing private information", "Other"]);
const OPEN = 1;
const PROTOCOL = 2;

export function safeGifUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || !/^media[0-4]?\.giphy\.com$/.test(url.hostname) ||
        url.username || url.password || url.port || !/^\/media\/(?:[A-Za-z0-9._=-]+\/)*[A-Za-z0-9_-]+\.gif$/.test(url.pathname)) return null;
    url.search = "";
    url.hash = "";
    return url.href;
  } catch { return null; }
}

export class MatchmakerDO {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly ctx: DurableObjectState, private readonly env: Env) {}

  // D1 is an external service: an await can interleave other WebSocket/fetch events.
  // Serialize room mutations within the object, preserving attachment state on hibernation.
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.queue.then(fn);
    this.queue = result.catch(() => {});
    return result;
  }

  fetch(request: Request): Promise<Response> { return this.exclusive(() => this.upgrade(request)); }

  private data(socket: WebSocket): MatchAttachment | null {
    return socket.deserializeAttachment() as MatchAttachment | null;
  }

  private send(socket: WebSocket, event: Record<string, unknown>) {
    if (socket.readyState !== OPEN) return false;
    try { socket.send(JSON.stringify(event)); return true; } catch { return false; }
  }

  private error(socket: WebSocket, message: string, clientId?: string) {
    this.send(socket, { type: "error", message, clientId });
  }

  private async ensureExpiry(socket: WebSocket, data: MatchAttachment): Promise<boolean> {
    if (!data.expiresAt) {
      const row = await this.env.DB.prepare(
        "SELECT expires_at FROM guest_sessions WHERE id = ? AND status = 'active' LIMIT 1"
      ).bind(data.sessionId).first<{ expires_at: number }>();
      data.expiresAt = row?.expires_at || 0;
      socket.serializeAttachment(data);
    }
    if (data.exiting || data.expiresAt <= Math.floor(Date.now() / 1000)) {
      await this.detach(socket, "The guest session expired.", false);
      this.send(socket, { type: "session.expired", message: "Guest session expired. Start a new session to continue." });
      try { socket.close(4003, "Session expired"); } catch {}
      return false;
    }
    return true;
  }

  private async scheduleExpiry() {
    const expiries = this.ctx.getWebSockets().map(socket => this.data(socket))
      .filter(data => data && !data.exiting && data.expiresAt).map(data => data!.expiresAt! * 1000);
    if (!expiries.length) { await this.ctx.storage.deleteAlarm(); return; }
    await this.ctx.storage.setAlarm(Math.max(Date.now() + 1000, Math.min(...expiries)));
  }

  alarm(): Promise<void> {
    return this.exclusive(async () => {
      for (const socket of this.ctx.getWebSockets()) {
        const data = this.data(socket);
        if (data && !data.exiting) await this.ensureExpiry(socket, data);
      }
      await this.scheduleExpiry();
    });
  }

  private async upgrade(request: Request): Promise<Response> {
    const sessionId = request.headers.get("x-unknown-session-id");
    if (!sessionId) return new Response("Unauthorized", { status: 401 });

    if (request.method === "DELETE" && new URL(request.url).pathname === "/_revoke") {
      for (const socket of this.ctx.getWebSockets()) {
        if (this.data(socket)?.sessionId === sessionId) {
          await this.detach(socket, "The other person left.", false);
          this.send(socket, { type: "session.expired", message: "Guest session ended." });
          try { socket.close(4003, "Session ended"); } catch {}
        }
      }
      await this.scheduleExpiry();
      return new Response(null, { status: 204 });
    }
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("WebSocket upgrade required", { status: 426 });
    const nickname = request.headers.get("x-unknown-nickname");
    const expiresAt = Number(request.headers.get("x-unknown-expires-at"));
    if (!nickname || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() / 1000) return new Response("Unauthorized or expired", { status: 401 });

    let interests: unknown;
    try { interests = JSON.parse(request.headers.get("x-unknown-interests") ?? "[]"); }
    catch { return new Response("Invalid interests", { status: 400 }); }
    if (!Array.isArray(interests) || interests.length > 5 || interests.some(item => typeof item !== "string" || item.length > 40)) return new Response("Invalid interests", { status: 400 });

    let lastPeerId: string | undefined;
    // Detach the replaced socket before the new one can be matched, and preserve the last peer.
    for (const existing of this.ctx.getWebSockets()) {
      const data = this.data(existing);
      if (data?.sessionId === sessionId) {
        lastPeerId = data.lastPeerId || this.findPeer(existing, data)?.data.sessionId || lastPeerId;
        await this.detach(existing, "The other person disconnected.", false);
        this.send(existing, { type: "session.replaced", message: "This session connected elsewhere." });
        try { existing.close(4001, "Session reconnected"); } catch {}
      }
    }
    const pair = new WebSocketPair();
    const server = pair[1];
    const attachment: MatchAttachment = {
      sessionId, nickname, expiresAt, lastPeerId, roomId: null,
      mode: request.headers.get("x-unknown-mode") === "interests" ? "interests" : "random",
      language: (request.headers.get("x-unknown-language") ?? "Any language").slice(0, 24), interests,
    };
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(attachment);
    await this.tryMatch(server);
    await this.scheduleExpiry();
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  private compatibleLanguage(a: string, b: string) {
    return a.toLowerCase() === "any language" || b.toLowerCase() === "any language" || a.toLowerCase() === b.toLowerCase();
  }

  private async isBlocked(first: string, second: string) {
    const row = await this.env.DB.prepare(
      "SELECT 1 AS blocked FROM user_blocks WHERE expires_at > ? AND ((blocker_session_id = ? AND blocked_session_id = ?) OR (blocker_session_id = ? AND blocked_session_id = ?)) LIMIT 1"
    ).bind(Math.floor(Date.now() / 1000), first, second, second, first).first<{ blocked: number }>();
    return Boolean(row);
  }

  private valid(data: MatchAttachment | null) { return Boolean(data && !data.exiting && (data.expiresAt ?? 0) > Date.now()/1000); }

  private async tryMatch(socket: WebSocket) {
    const current = this.data(socket);
    if (!current || current.exiting || current.roomId || socket.readyState !== OPEN) return;
    for (const candidate of this.ctx.getWebSockets()) {
      if (candidate === socket || candidate.readyState !== OPEN) continue;
      const data = this.data(candidate);
      if (!data || !this.valid(data) || data.roomId !== null || data.sessionId === current.sessionId ||
          data.lastPeerId === current.sessionId || current.lastPeerId === data.sessionId) continue;
      if (!this.compatibleLanguage(current.language, data.language)) continue;
      if ((current.mode === "interests" || data.mode === "interests") && !current.interests.some(interest => data.interests.includes(interest))) continue;
      if (await this.isBlocked(current.sessionId, data.sessionId)) continue;
      // Connection closures may happen while D1 is queried. Verify both sides immediately before committing.
      if (socket.readyState !== OPEN || candidate.readyState !== OPEN || !this.valid(current) || !this.valid(data)) continue;
      const roomId = crypto.randomUUID();
      socket.serializeAttachment({ ...current, roomId, pendingVoice: null, reportedRoomId: null });
      candidate.serializeAttachment({ ...data, roomId, pendingVoice: null, reportedRoomId: null });
      const sent = this.send(socket, { type: "match.found", protocol: PROTOCOL, roomId, stranger: { nickname: data.nickname } });
      const peerSent = this.send(candidate, { type: "match.found", protocol: PROTOCOL, roomId, stranger: { nickname: current.nickname } });
      if (!sent || !peerSent) {
        await this.detach(socket, "Connection interrupted.", sent);
      }
      return;
    }
    this.send(socket, { type: "queue.waiting", protocol: PROTOCOL, message: "Looking for someone to talk to." });
  }

  private findPeer(socket: WebSocket, attachment: MatchAttachment) {
    if (!attachment.roomId) return null;
    for (const candidate of this.ctx.getWebSockets()) {
      if (candidate === socket || candidate.readyState !== OPEN) continue;
      const data = this.data(candidate);
      if (data?.roomId === attachment.roomId && !data.exiting) return { socket: candidate, data };
    }
    return null;
  }

  private consume(socket: WebSocket, kind: "message" | "typing" | "voice" | "control") {
    const now = Date.now();
    const data = this.data(socket);
    if (!data) return false;
    if (!data.rateWindowStartedAt || now - data.rateWindowStartedAt >= 10_000) {
      data.rateWindowStartedAt = now;
      data.messageCount = 0; data.typingCount = 0; data.voiceCount = 0; data.controlCount = 0;
    }
    const key = kind === "message" ? "messageCount" : kind === "typing" ? "typingCount" : kind === "voice" ? "voiceCount" : "controlCount";
    const limit = kind === "message" ? 8 : kind === "typing" ? 20 : kind === "voice" ? 2 : 5;
    const count = data[key] ?? 0;
    if (count >= limit) { socket.serializeAttachment(data); return false; }
    data[key] = count + 1;
    socket.serializeAttachment(data);
    return true;
  }

  private async detach(socket: WebSocket, reason: string, requeue: boolean, notifySelf = true) {
    const attachment = this.data(socket);
    if (!attachment) return;
    const peer = this.findPeer(socket, attachment);
    const roomId = attachment.roomId;
    // Clear both attachments first. Do not rematch either side until the old room is detached.
    socket.serializeAttachment({ ...attachment, lastPeerId: peer?.data.sessionId || attachment.lastPeerId,
      roomId: null, pendingVoice: null, reportedRoomId: null, exiting: !requeue });
    if (peer) peer.socket.serializeAttachment({ ...peer.data, roomId: null, pendingVoice: null,
      reportedRoomId: null, lastPeerId: attachment.sessionId });
    if (roomId && notifySelf) this.send(socket, { type: "room.closed", roomId, reason: "You left the conversation." });
    if (peer) {
      this.send(peer.socket, { type: "room.closed", roomId, reason });
      await this.tryMatch(peer.socket);
    }
    if (requeue) await this.tryMatch(socket);
  }

  webSocketMessage(socket: WebSocket, message: string | ArrayBuffer | Blob): Promise<void> {
    return this.exclusive(async () => {
      try { await this.handleMessage(socket, message); }
      catch { this.error(socket, "Could not complete the action. Please try again."); }
    });
  }

  private async handleMessage(socket: WebSocket, message: string | ArrayBuffer | Blob) {
    let attachment = this.data(socket);
    if (!attachment || attachment.exiting || !await this.ensureExpiry(socket, attachment)) return;
    attachment = this.data(socket)!;
    const found = this.findPeer(socket, attachment);
    let peer = found?.socket;
    if (found && !await this.ensureExpiry(found.socket, found.data)) {
      this.error(socket, "The conversation ended. Try another stranger."); return;
    }
    if (typeof message !== "string") {
      const pending = attachment.pendingVoice;
      const byteLength = message instanceof Blob ? message.size : message.byteLength;
      if (!pending || !peer || pending.roomId !== attachment.roomId || byteLength < 1 || byteLength > 1_500_000 || Date.now() - pending.createdAt > 10_000) {
        socket.serializeAttachment({ ...attachment, pendingVoice: null });
        this.error(socket, "Voice note was invalid or expired.", pending?.clientId); return;
      }
      socket.serializeAttachment({ ...attachment, pendingVoice: null });
      const sentAt=Date.now();
      if (this.send(peer, { type: "voice.new", roomId: pending.roomId, mimeType: pending.mimeType, durationMs: pending.durationMs, size: byteLength, sentAt })) {
        try { peer.send(message); this.send(socket,{type:"voice.sent", roomId:pending.roomId, clientId:pending.clientId, sentAt}); }
        catch { this.error(socket, "Voice note could not be delivered.", pending.clientId); }
      } else this.error(socket, "Voice note could not be delivered.", pending.clientId);
      return;
    }
    if (message.length > 5000) { this.error(socket,"Invalid message payload."); return; }
    let event: EventPayload;
    try { event = JSON.parse(message) as EventPayload; } catch { this.error(socket,"Invalid JSON."); return; }
    if (!event || typeof event !== "object" || typeof event.type !== "string") { this.error(socket,"Invalid event."); return; }
    const clientId = typeof event.clientId === "string" && /^[\w-]{1,64}$/.test(event.clientId) ? event.clientId : undefined;
    if (event.roomId !== undefined && event.roomId !== attachment.roomId) { this.error(socket,"This conversation has ended.",clientId); return; }
    const roomId = attachment.roomId;
    const active = Boolean(roomId && peer);

    if (event.type === "room.next" || event.type === "room.end") {
      if (!this.consume(socket,"control")) { this.error(socket,"Please wait before changing conversations.",clientId); return; }
      await this.detach(socket,"The other person left.",event.type==="room.next");
      return;
    }
    if (["message.send","gif.send","voice.begin","typing.start","typing.stop","report.submit","block.add"].includes(event.type) && !active) {
      this.error(socket,"You are not in an active conversation.",clientId); return;
    }
    if (event.type === "message.send" || event.type === "gif.send") {
      if (!this.consume(socket,"message")) { this.error(socket,"You're sending messages too quickly. Please slow down.",clientId); return; }
      const sentAt=Date.now();
      if (event.type==="message.send") {
        const text=typeof event.text==="string"?event.text.trim():"";
        if (!text || text.length>2000) { this.error(socket,"Messages must contain 1-2000 characters.",clientId); return; }
        if (!this.send(peer!,{type:"message.new",roomId,text,sender:attachment.nickname,sentAt})) { this.error(socket,"Message could not be delivered.",clientId); return; }
        this.send(socket,{type:"message.sent",roomId,clientId,sentAt});
      } else {
        const url=safeGifUrl(event.url);
        if (!url) { this.error(socket,"Only approved GIPHY media links can be sent.",clientId); return; }
        const alt=typeof event.alt==="string"?event.alt.trim().slice(0,120):"GIF";
        if (!this.send(peer!,{type:"gif.new",roomId,url,alt,sender:attachment.nickname,sentAt})) { this.error(socket,"GIF could not be delivered.",clientId); return; }
        this.send(socket,{type:"gif.sent",roomId,clientId,sentAt});
      }
      return;
    }
    if(event.type==="voice.begin") {
      if(!this.consume(socket,"voice")) { this.error(socket,"Please wait before sending another voice note.",clientId);return; }
      const mimeType=typeof event.mimeType==="string"?event.mimeType:"";
      const durationMs=typeof event.durationMs==="number"?event.durationMs:0;
      if(!["audio/webm;codecs=opus","audio/webm","audio/mp4"].includes(mimeType)||!Number.isFinite(durationMs)||durationMs<500||durationMs>30_000) { this.error(socket,"Voice notes must be 0.5 to 30 seconds in a supported format.",clientId);return; }
      // Keep the rate counters updated by consume().
      const current=this.data(socket)!;
      socket.serializeAttachment({...current,pendingVoice:{roomId:roomId!,mimeType,durationMs,createdAt:Date.now(),clientId}});
      this.send(socket,{type:"voice.ready",roomId,clientId});return;
    }
    if(event.type==="typing.start"||event.type==="typing.stop") {
      if(this.consume(socket,"typing")) this.send(peer!,{type:event.type,roomId});
      return;
    }
    if(event.type==="report.submit") {
      if(!this.consume(socket,"control")) {this.error(socket,"Please wait before another report.",clientId);return;}
      const reason=typeof event.reason==="string"?event.reason:"";
      if(!REPORT_REASONS.has(reason)){this.error(socket,"Choose a valid report reason.",clientId);return;}
      if(attachment.reportedRoomId===roomId){this.error(socket,"You have already reported this conversation.",clientId);return;}
      const now=Math.floor(Date.now()/1000);
      await this.env.DB.prepare("INSERT INTO conversation_reports (id, reporter_session_id, reported_session_id, reason, status, created_at, expires_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)")
        .bind(crypto.randomUUID(),attachment.sessionId,found!.data.sessionId,reason,now,now+90*24*60*60).run();
      socket.serializeAttachment({...this.data(socket)!,reportedRoomId:roomId});
      this.send(socket,{type:"report.received",roomId,clientId,message:"Report recorded. Review is not guaranteed. Leave if you feel unsafe."});return;
    }
    if(event.type==="block.add") {
      if(!this.consume(socket,"control")) {this.error(socket,"Please wait before another action.",clientId);return;}
      const now=Math.floor(Date.now()/1000);
      await this.env.DB.prepare("INSERT OR REPLACE INTO user_blocks (blocker_session_id, blocked_session_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
        .bind(attachment.sessionId,found!.data.sessionId,now,now+180*24*60*60).run();
      // Acknowledge block before any new match; clients won't wipe a newly matched conversation.
      this.send(socket,{type:"block.saved",roomId,clientId,message:"This person is blocked for this guest session."});
      await this.detach(socket,"The other person left.",true,false);return;
    }
    this.error(socket,"Unsupported event.",clientId);
  }

  webSocketClose(socket: WebSocket): Promise<void> { return this.exclusive(async()=>{await this.detach(socket,"The other person disconnected.",false,false);await this.scheduleExpiry();});}
  webSocketError(socket: WebSocket): Promise<void> {return this.webSocketClose(socket);}
}
