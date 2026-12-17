// Cinder Bay room server. No dependencies: plain Node, with a small WebSocket layer at the bottom.
import http from "node:http";
import { createHash, randomInt } from "node:crypto";

const MAX = 10, ROOMS_MAX = 300, PER_IP = 24, rooms = new Map(), all = new Set(), ips = new Map();
let nextId = 1;
const BAD = /n[i1!]gg|f[a@4]gg?[o0]t|\bcunt|\br[a@]pe|\bk+y+s+\b|fuck|sh[i1!]t|b[i1!]tch|porn|hitler|nazi/i;
const text = (s, n) => String(s ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069<>]/g, "").replace(/\s+/g, " ").trim().slice(0, n);
const cleanName = s => { s = text(s, 16).replace(/[^\p{L}\p{N} _.\-]/gu, "").trim(); return s.length < 2 || BAD.test(s.replace(/[ _.\-]/g, "")) || BAD.test(s) ? "Player" + randomInt(100, 999) : s; };
const bool = v => v === true, whole = (v, a, b, d) => Number.isInteger(v) ? Math.min(b, Math.max(a, v)) : d;
const send = (p, m) => p.sock.send(typeof m === "string" ? m : JSON.stringify(m));
const toRoom = (r, m, but) => { const s = JSON.stringify(m); for (const p of r.people) if (p !== but) send(p, s); };
const err = (p, m) => send(p, { t: "err", m });

function info(r) { return { t: "room", code: r.code, name: r.name, open: r.open, ff: r.ff, max: r.max, on: r.on, host: r.people[0].id, ids: r.people.map(p => p.id), names: r.people.map(p => p.name) }; }
function tell(r) { const m = info(r); for (const p of r.people) send(p, { ...m, you: p.id }); }
function list() { const a = []; for (const r of rooms.values()) if (r.open) a.push(r); a.sort((x, y) => (x.people.length >= x.max) - (y.people.length >= y.max) || y.people.length - x.people.length); const b = a.slice(0, 40); return { t: "rooms", codes: b.map(r => r.code), names: b.map(r => r.name), hosts: b.map(r => r.people[0].name), counts: b.map(r => r.people.length), maxes: b.map(r => r.max), ffs: b.map(r => r.ff), ons: b.map(r => r.on) }; }
function code() { const L = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; for (;;) { let c = ""; for (let i = 0; i < 5; i++) c += L[randomInt(L.length)]; if (!rooms.has(c) && !BAD.test(c)) return c; } }
function leave(p, why) {
  const r = p.room; if (!r) return; p.room = null; const wasHost = r.people[0] === p; r.people.splice(r.people.indexOf(p), 1);
  if (!r.people.length) { rooms.delete(r.code); return; }
  toRoom(r, { t: "bye", i: p.id, n: p.name, m: why || "" }); tell(r); if (wasHost) toRoom(r, { t: "note", m: r.people[0].name + " runs the room now" });
}
function enter(p, r) { leave(p); p.room = r; r.people.push(p); toRoom(r, { t: "hey", i: p.id, n: p.name }, p); tell(r); if (r.on) send(p, { t: "go", hour: r.hour, seed: r.seed }); }

const does = {
  hi(p, m) { p.name = cleanName(m.n); p.ready = true; send(p, { t: "hi", you: p.id, n: p.name }); send(p, list()); },
  name(p, m) { if (p.room && p.room.on) return err(p, "Leave the room to change your name"); p.name = cleanName(m.n); send(p, { t: "hi", you: p.id, n: p.name }); if (p.room) tell(p.room); },
  list(p) { send(p, list()); },
  make(p, m) {
    if (rooms.size >= ROOMS_MAX) return err(p, "Every room slot is taken. Try again in a minute"); let n = text(m.n, 24); if (!n || BAD.test(n)) n = p.name + "'s room";
    const r = { code: code(), name: n, open: bool(m.open), ff: bool(m.ff), max: whole(m.max, 2, MAX, MAX), on: false, people: [], hour: 9, seed: randomInt(1e9) }; rooms.set(r.code, r); enter(p, r);
  },
  join(p, m) { const r = rooms.get(text(m.code, 8).toUpperCase()); if (!r) return err(p, "No room has that code"); if (r === p.room) return; if (r.people.length >= r.max) return err(p, "That room is full"); if (r.bans && r.bans.has(p.ip + p.name)) return err(p, "The host removed you from that room"); enter(p, r); },
  leave(p) { leave(p); send(p, { t: "out", m: "" }); send(p, list()); },
  set(p, m) { const r = p.room; if (!r || r.people[0] !== p) return; r.open = bool(m.open); r.ff = bool(m.ff); r.max = Math.max(r.people.length, whole(m.max, 2, MAX, r.max)); tell(r); },
  go(p) { const r = p.room; if (!r || r.people[0] !== p || r.on) return; r.on = true; toRoom(r, { t: "go", hour: r.hour, seed: r.seed }); tell(r); },
  kick(p, m) { const r = p.room; if (!r || r.people[0] !== p) return; const q = r.people.find(x => x.id === m.i); if (!q || q === p) return; (r.bans ??= new Set()).add(q.ip + q.name); leave(q, "kicked"); send(q, { t: "out", m: "The host removed you from the room" }); },
  // Where a player is and what they are doing, about ten times a second.
  s(p, m) { const r = p.room; if (!r || !r.on || typeof m.d !== "string" || m.d.length > 400) return; toRoom(r, { t: "s", i: p.id, d: m.d }, p); },
  // Things that happen once: a shot, a crash, a wave, a step of the bank job. "to" sends it to one player.
  e(p, m) {
    const r = p.room; if (!r || !r.on || typeof m.k !== "string" || m.k.length > 12) return; const d = typeof m.d === "string" ? m.d.slice(0, 400) : "", o = { t: "e", i: p.id, k: m.k, d };
    if (m.k === "hit" && !r.ff) return; if (m.k === "hour") { if (r.people[0] !== p) return; const h = parseFloat(d); if (h >= 0 && h <= 24) r.hour = h; }
    if (m.to) { const q = r.people.find(x => x.id === m.to); if (q && q !== p) send(q, o); } else toRoom(r, o, p);
  },
  chat(p, m) { const r = p.room, now = Date.now(); if (!r || now - (p.said || 0) < 700) return; let s = text(m.m, 100); if (!s) return; p.said = now; s = s.replace(new RegExp(BAD.source, "gi"), x => "*".repeat(x.length)); toRoom(r, { t: "chat", i: p.id, n: p.name, m: s }); },
};

function joined(sock, ip) {
  const p = { id: nextId++, sock, ip, name: "Player", room: null, ready: false, budget: 60, at: Date.now() }; all.add(p);
  sock.onmessage = s => {
    const now = Date.now(); p.budget = Math.min(90, p.budget + (now - p.at) * 0.045); p.at = now; if (--p.budget < 0) { if (p.budget < -400) sock.close(); return; }
    let m; try { m = JSON.parse(s); } catch { return; } if (!m || typeof m !== "object" || !Object.hasOwn(does, m.t) || !p.ready && m.t !== "hi") return; does[m.t](p, m);
  };
  sock.onclose = () => { all.delete(p); leave(p); const n = (ips.get(ip) || 1) - 1; n ? ips.set(ip, n) : ips.delete(ip); };
}

// ---------------------------------------------------------------- WebSocket layer
class Sock {
  constructor(s) { this.s = s; this.buf = Buffer.alloc(0); this.parts = []; this.alive = true; this.dead = false; s.setNoDelay(true); s.on("data", d => { try { this.read(d); } catch { this.close(); } }); s.on("close", () => this.end()); s.on("error", () => this.end()); }
  end() { if (this.dead) return; this.dead = true; this.s.destroy(); this.onclose?.(); }
  close() { if (!this.dead) { try { this.s.write(Buffer.from([0x88, 0])); } catch {} this.end(); } }
  frame(op, b) { if (this.dead) return; if (this.s.writableLength > 400000) return this.close(); const n = b.length, h = n < 126 ? Buffer.from([0x80 | op, n]) : n < 65536 ? Buffer.from([0x80 | op, 126, n >> 8, n & 255]) : null; if (h) this.s.write(Buffer.concat([h, b])); }
  send(t) { this.frame(1, Buffer.from(t)); }
  read(d) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    while (this.buf.length >= 2 && !this.dead) {
      const b = this.buf, fin = b[0] & 128, op = b[0] & 15; let n = b[1] & 127, o = 2; if (!(b[1] & 128)) return this.close(); if (n === 126) { if (b.length < 4) return; n = b.readUInt16BE(2); o = 4; } else if (n === 127) return this.close(); if (n > 8192) return this.close();
      if (b.length < o + 4 + n) return; const k = b.subarray(o, o + 4), p = Buffer.from(b.subarray(o + 4, o + 4 + n)); for (let i = 0; i < n; i++) p[i] ^= k[i & 3]; this.buf = b.subarray(o + 4 + n); this.alive = true;
      if (op === 8) return this.close(); if (op === 9) { this.frame(10, p); continue; } if (op === 10) continue; this.parts.push(p); if (this.parts.length > 8) return this.close(); if (fin) { const t = Buffer.concat(this.parts).toString("utf8"); this.parts = []; this.onmessage?.(t); }
    }
  }
}
const server = http.createServer((q, a) => { a.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*", "cache-control": "no-store" }); a.end(JSON.stringify({ game: "Cinder Bay", players: all.size, rooms: rooms.size })); });
server.on("upgrade", (q, s) => {
  const key = q.headers["sec-websocket-key"], ip = String(q.headers["x-forwarded-for"] || s.remoteAddress).split(",")[0].trim(), n = ips.get(ip) || 0; if (!key || n >= PER_IP || all.size > 1500) { s.destroy(); return; } ips.set(ip, n + 1);
  s.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64") + "\r\n\r\n"); joined(new Sock(s), ip);
});
setInterval(() => { for (const p of all) { if (!p.sock.alive) { p.sock.close(); continue; } p.sock.alive = false; p.sock.frame(9, Buffer.alloc(0)); } }, 25000);
process.on("uncaughtException", e => console.error(e));
server.listen(process.env.PORT || 8787, "0.0.0.0", () => console.log("Cinder Bay rooms on " + (process.env.PORT || 8787)));
