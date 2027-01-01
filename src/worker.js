import { DurableObject } from "cloudflare:workers";
import qrcode from "./qrcode.mjs";
import TV from "./tv.html";
import PHONE from "./phone.html";
import { PROMPTS, OLD_PROMPTS, DIRTY_PROMPTS, AI_FALLBACK, AI_NAMES, COLORS, XMAS_NAMES } from "./content.js";

const TV_UA = /smart-?tv|tizen|web0s|webos|netcast|hbbtv|bravia|googletv|google tv|android tv|aft[a-z]|crkey|roku|viera|hisense|vidaa|playstation|xbox/i;
const PHONE_UA = /iphone|ipod|ipad|android|mobile/i;
const CODE = /^[BCDFGHJKLMNPQRSTVWXZ]{4}$/;
const page = (html) => new Response(html, { headers: { "content-type": "text/html;charset=utf-8", "cache-control": "no-cache" } });

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (path === "/ws") {
      const code = (url.searchParams.get("code") || "").toUpperCase();
      if (!CODE.test(code)) return new Response("Bad code", { status: 400 });
      if (req.headers.get("upgrade") !== "websocket") return new Response("Expected websocket", { status: 426 });
      return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(req);
    }
    if (path === "/tv") return page(TV);
    if (path === "/join") return page(PHONE);
    if (path === "/") {
      const ua = req.headers.get("user-agent") || "";
      return page(!TV_UA.test(ua) && PHONE_UA.test(ua) ? PHONE : TV);
    }
    if (CODE.test(path.slice(1).toUpperCase())) return page(PHONE);
    return new Response("Not found", { status: 404 });
  },
};

const clean = (s, n) => String(s == null ? "" : s).replace(/[\p{Cc}\p{Cf}]/gu, (c) => (c === "\u200d" ? c : "")).replace(/\s+/g, " ").trim().slice(0, n);
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const timeout = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error("timeout")), ms))]);
const isDecember = () => new Date(Date.now() - 5 * 3600e3).getUTCMonth() === 11;
const IDLE = 6 * 3600e3;
const MAX = 8;

export class GameRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.S = null;
    ctx.blockConcurrencyWhile(async () => { this.S = (await ctx.storage.get("s")) || null; if (this.S && this.S.xmas === undefined) this.S.xmas = isDecember(); });
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  /* ---------- connections ---------- */
  async fetch(req) {
    const url = new URL(req.url);
    const key = (url.searchParams.get("k") || "").slice(0, 64);
    const [client, server] = Object.values(new WebSocketPair());
    const reject = (why) => { server.accept(); server.send(JSON.stringify({ err: why })); server.close(4000, why); return new Response(null, { status: 101, webSocket: client }); };
    if (key.length < 8) return reject("bad");
    const stale = !this.S || Date.now() - this.S.seen > IDLE;

    if (url.searchParams.get("role") === "tv") {
      if (!stale && this.S.tv !== key) return reject("taken");
      if (stale) this.S = { code: url.searchParams.get("code").toUpperCase(), host: url.origin, tv: key, gid: 1, phase: "lobby", round: 0, players: [], next: 1, spicy: false, xmas: isDecember(), deadline: 0, say: "", sayId: 0 };
      this.ctx.acceptWebSocket(server, ["tv"]);
    } else {
      if (stale) return reject("nogame");
      const name = clean(url.searchParams.get("n"), 14) || "Player";
      let p = this.S.players.find((x) => x.k === key);
      if (p) p.n = this.unique(name, p);
      else {
        // A phone that lost its saved key gets its seat back by name, if nobody is using it.
        p = this.S.players.find((x) => !x.ai && x.n.toLowerCase() === name.toLowerCase() && !this.online(x.id));
        if (p) p.k = key;
        else {
          if (this.S.players.length >= MAX) return reject("full");
          p = { id: "p" + this.S.next++, k: key, n: this.unique(name), c: this.color(), s: 0, wait: this.S.phase !== "lobby" };
          this.S.players.push(p);
        }
      }
      for (const old of this.ctx.getWebSockets(p.id)) { try { old.close(4001, "replaced"); } catch {} }
      this.ctx.acceptWebSocket(server, ["phone", p.id]);
      server.serializeAttachment({ id: p.id });
    }
    this.S.seen = Date.now();
    await this.sync();
    return new Response(null, { status: 101, webSocket: client });
  }
  sockets(tag) { return this.ctx.getWebSockets(tag).filter((w) => w.readyState === 1); }
  online(id) { return this.sockets(id).length > 0; }
  unique(n, self) { let out = n, i = 2; while (this.S.players.some((x) => x !== self && x.n.toLowerCase() === out.toLowerCase())) out = n.slice(0, 12) + " " + i++; return out; }
  color() { const used = this.S.players.map((p) => p.c); return COLORS.find((c) => !used.includes(c)) || pick(COLORS); }
  boss() { const h = this.S.players.filter((p) => !p.ai); return (h.find((p) => this.online(p.id)) || h[0] || {}).id; }
  async webSocketClose(ws) { await this.sync(ws); }
  async webSocketError(ws) { await this.sync(ws); }

  /* ---------- state out ---------- */
  async sync(leaving) {
    const S = this.S; if (!S) return;
    await this.ctx.storage.put("s", S);
    await this.ctx.storage.setAlarm(S.deadline || S.seen + IDLE + 60e3);
    const left = S.deadline ? Math.max(0, S.deadline - Date.now()) : 0;
    const boss = this.boss();
    const players = S.players.map((p) => ({ id: p.id, n: p.n, c: p.c, s: p.s, ai: !!p.ai, wait: !!p.wait, on: !!p.ai || this.online(p.id), done: this.done(p), boss: p.id === boss }));
    const shown = S.phase === "reveal" || S.phase === "final_reveal";
    const base = { phase: S.phase, round: S.round, gid: S.gid, code: S.code, spicy: S.spicy, dirty: !!S.dirty, xmas: S.xmas, music: S.music !== false, left, players };
    if (S.m && (S.phase === "vote" || S.phase === "reveal")) base.m = { i: S.cur, q: S.prompts[S.cur], a: this.pairText(S.cur), ...(shown ? { by: S.pairs[S.cur], v: S.m.v, win: S.m.win, sweep: S.m.sweep, pts: S.m.pts } : {}) };
    if (S.fin && S.phase.startsWith("final")) base.fin = { q: S.fin.q, o: S.fin.o.map((o, i) => ({ t: o.t, ...(shown ? { by: o.by, v: S.fin.v[i] } : {}) })) };
    const tv = JSON.stringify({ ...base, say: S.say, sayId: S.sayId, join: S.host.replace(/^https?:\/\//, ""), qr: this.qr() });
    for (const w of this.sockets("tv")) if (w !== leaving) this.send(w, tv);
    for (const p of S.players) {
      if (p.ai) continue;
      const you = { id: p.id, boss: p.id === boss };
      if (S.phase === "answer" && !p.wait) you.todo = S.pairs.flatMap((pr, qi) => (pr.includes(p.id) ? [{ qi, q: S.prompts[qi], ok: !!S.A[qi][pr.indexOf(p.id)] }] : []));
      if (base.m) { you.mine = S.pairs[S.cur].includes(p.id); you.vote = S.m.votes[p.id]; }
      if (S.phase === "final_answer") you.ok = !!S.fin.ans[p.id];
      if (S.phase === "final_vote") { you.mine = S.fin.o.findIndex((o) => o.by === p.id); you.vote = S.fin.votes[p.id]; }
      const msg = JSON.stringify({ ...base, you });
      for (const w of this.sockets(p.id)) if (w !== leaving) this.send(w, msg);
    }
  }
  send(w, m) { try { w.send(m); } catch {} }
  qr() {
    const url = this.S.host + "/" + this.S.code;
    if (this._qr?.url === url) return this._qr.rows;
    const q = qrcode(0, "M"); q.addData(url); q.make();
    const n = q.getModuleCount(), rows = [];
    for (let y = 0; y < n; y++) { let r = ""; for (let x = 0; x < n; x++) r += q.isDark(y, x) ? "1" : "0"; rows.push(r); }
    this._qr = { url, rows };
    return rows;
  }
  done(p) {
    const S = this.S;
    if (S.phase === "answer") return S.pairs.every((pr, qi) => pr.every((id, s) => id !== p.id || S.A[qi][s]));
    if (S.phase === "vote") return S.m.votes[p.id] != null;
    if (S.phase === "final_answer") return !!S.fin.ans[p.id];
    if (S.phase === "final_vote") return S.fin.votes[p.id] != null;
    return false;
  }
  pairText(i) { return this.S.A[i].map((x) => x || "(no answer)"); }
  name(id) { return (this.S.players.find((p) => p.id === id) || { n: "Someone" }).n.replace(" 🤖", " the robot"); }
  say(t) { this.S.say = t; this.S.sayId++; }
  go(phase, secs) { this.S.phase = phase; this.S.deadline = secs ? Date.now() + secs * 1000 : 0; }
  soon() { this.S.deadline = Math.min(this.S.deadline, Date.now() + 1200); }
  active() { return this.S.players.filter((p) => !p.wait); }

  /* ---------- phone messages ---------- */
  async webSocketMessage(ws, raw) {
    const S = this.S; if (!S || typeof raw !== "string" || raw.length > 1000) return;
    let d; try { d = JSON.parse(raw); } catch { return; }
    if (!d || typeof d !== "object") return;
    const at = ws.deserializeAttachment(), me = at && S.players.find((p) => p.id === at.id);
    // Anyone in the room, or the TV itself, can start a game or a rematch.
    if (me || this.ctx.getTags(ws).includes("tv")) {
      if (d.t === "start" && S.phase === "lobby" && S.players.length >= 3) { S.seen = Date.now(); this.startGame(); await this.sync(); return; }
      if (d.t === "again" && S.phase === "end") { S.seen = Date.now(); this.reset(); await this.sync(); return; }
    }
    if (!me) return;
    S.seen = Date.now();
    if (d.t === "answer") {
      const text = clean(d.text, 60); if (!text) return;
      if (S.phase === "answer" && S.pairs[d.qi]) {
        const side = S.pairs[d.qi].indexOf(me.id); if (side < 0) return;
        S.A[d.qi][side] = text;
      } else if (S.phase === "final_answer" && !me.wait) S.fin.ans[me.id] = text;
      else return;
      this.checkAnswers();
    } else if (d.t === "vote") {
      if (S.phase === "vote" && d.i === S.cur && (d.pick === 0 || d.pick === 1) && !S.pairs[S.cur].includes(me.id)) {
        S.m.votes[me.id] = d.pick;
        if (this.voters(S.pairs[S.cur]).every((p) => S.m.votes[p.id] != null)) this.soon();
      } else if (S.phase === "final_vote" && S.fin.o[d.pick] && S.fin.o[d.pick].by !== me.id) {
        S.fin.votes[me.id] = d.pick;
        if (this.voters([]).every((p) => S.fin.votes[p.id] != null || S.fin.o.every((o) => o.by === p.id))) this.soon();
      } else return;
    } else if (d.t === "leave") {
      if (S.phase !== "lobby") return;
      S.players = S.players.filter((p) => p !== me);
      try { ws.close(4002, "left"); } catch {}
    } else if (me.id === this.boss()) {
      if (d.t === "ai" && S.phase === "lobby" && S.players.length < MAX) {
        const n = (S.xmas ? XMAS_NAMES : AI_NAMES).find((x) => !S.players.some((p) => p.n === x + " 🤖")) || "Bot";
        S.players.push({ id: "b" + S.next++, n: this.unique(n + " 🤖"), c: this.color(), s: 0, ai: true });
      } else if (d.t === "kick" && S.phase === "lobby" && d.id !== me.id) {
        S.players = S.players.filter((p) => p.id !== d.id);
        for (const w of this.sockets(d.id)) { this.send(w, JSON.stringify({ err: "kicked" })); w.close(4003, "kicked"); }
      } else if (d.t === "mode" && S.phase === "lobby") { // Family -> Cheeky -> Dirty -> Family
        if (S.dirty) S.spicy = S.dirty = false; else if (S.spicy) S.dirty = true; else S.spicy = true;
      }
      else if (d.t === "theme" && S.phase === "lobby") S.xmas = !S.xmas;
      else if (d.t === "music") S.music = S.music === false;
      else if (d.t === "skip" && S.deadline && S.phase !== "loading") this.advance();
      else return;
    } else return;
    await this.sync();
  }
  // Built-in prompts in random order, ones this room has already seen last.
  bank() {
    const main = this.S.dirty ? DIRTY_PROMPTS : PROMPTS, old = this.S.dirty ? [] : OLD_PROMPTS;
    const seen = this.S.seenPrompts || [], all = [...main, ...old], fresh = (list) => shuffle(list.filter((q) => !seen.includes(q)));
    return [...fresh(main), ...fresh(old), ...seen.filter((q) => all.includes(q))];
  }
  sawPrompts(list) { this.S.seenPrompts = (this.S.seenPrompts || []).filter((q) => !list.includes(q)).concat(list).slice(-250); }
  voters(not) { return this.S.players.filter((p) => !p.ai && !not.includes(p.id) && this.online(p.id)); }
  checkAnswers() {
    if ((this.S.phase === "answer" || this.S.phase === "final_answer") && this.active().every((p) => this.done(p))) this.soon();
  }

  /* ---------- game flow ---------- */
  async alarm() {
    const S = this.S; if (!S) return;
    if (S.deadline) {
      if (Date.now() < S.deadline - 50) { await this.ctx.storage.setAlarm(S.deadline); return; }
      this.advance(); await this.sync(); return;
    }
    if (Date.now() - S.seen > IDLE) {
      if (this.ctx.getWebSockets().length) { S.seen = Date.now(); await this.sync(); }
      else { this.S = null; await this.ctx.storage.deleteAll(); }
    }
  }
  advance() {
    const S = this.S;
    switch (S.phase) {
      case "loading": S.pool = this.bank(); S.round = 1; return this.startRound();
      case "answer": this.fillBots(); return this.nextMatch();
      case "vote": return this.endVote();
      case "reveal": return this.nextMatch();
      case "scores": if (S.round < 2) { S.round++; return this.startRound(); } return this.startFinal();
      case "final_answer": return this.endFinalAnswer();
      case "final_vote": return this.endFinalVote();
      case "final_reveal": return this.endGame();
    }
  }
  startGame() {
    const S = this.S;
    S.players.forEach((p) => { p.s = 0; p.wait = false; });
    this.go("loading", 14);
    this.say(S.xmas ? "Ho ho ho! Here we go. The elves are picking your prompts." : "Here we go! Writing some fresh prompts.");
    const gid = S.gid, need = S.players.length * 2 + 1;
    this.ctx.waitUntil((async () => {
      const got = await this.prompts(need);
      if (this.S !== S || S.gid !== gid || S.phase !== "loading") return;
      S.pool = got; S.round = 1; this.startRound(); await this.sync();
    })());
  }
  startRound() {
    const S = this.S, P = shuffle(this.active()), N = P.length;
    if (S.pool.length < N) S.pool = S.pool.concat(this.bank());
    S.prompts = S.pool.splice(0, N);
    this.sawPrompts(S.prompts);
    S.pairs = S.prompts.map((_, i) => [P[i].id, P[(i + 1) % N].id]);
    S.A = S.prompts.map(() => ["", ""]);
    S.cur = -1; S.m = null;
    this.go("answer", 90);
    this.say(`Round ${S.round}${S.round === 2 ? ", points are doubled" : ""}! Check your phones and write your funniest answers.`);
    const bots = this.active().filter((p) => p.ai).map((p) => p.id), jobs = [];
    S.pairs.forEach((pr, qi) => pr.forEach((id, side) => { if (bots.includes(id)) jobs.push({ qi, side }); }));
    if (!jobs.length) return;
    const gid = S.gid, round = S.round;
    this.ctx.waitUntil((async () => {
      const r = await this.botAnswers(jobs.map((j) => S.prompts[j.qi]));
      if (this.S !== S || S.gid !== gid || S.round !== round || S.phase !== "answer") return;
      jobs.forEach((j, i) => { S.A[j.qi][j.side] = r[i]; });
      this.checkAnswers(); await this.sync();
    })());
  }
  fillBots() {
    const S = this.S;
    S.pairs.forEach((pr, qi) => pr.forEach((id, s) => { if (id[0] === "b" && !S.A[qi][s]) S.A[qi][s] = pick(AI_FALLBACK); }));
  }
  nextMatch() {
    const S = this.S;
    do S.cur++; while (S.cur < S.pairs.length && !S.A[S.cur][0] && !S.A[S.cur][1]);
    if (S.cur >= S.pairs.length) {
      S.m = null; this.go("scores", 9);
      this.say(`After round ${S.round}, ${this.name(this.ranked()[0].id)} is in the lead!`);
      return;
    }
    S.m = { votes: {}, v: [0, 0], win: -1, sweep: false, pts: [0, 0] };
    this.go("vote", 25);
    const a = this.pairText(S.cur);
    this.say(`${S.prompts[S.cur]}. ... ${a[0]}. ... Or. ... ${a[1]}.`);
  }
  endVote() {
    const S = this.S, by = S.pairs[S.cur], v = [0, 0];
    for (const id in S.m.votes) v[S.m.votes[id]]++;
    const win = v[0] === v[1] ? 2 : v[0] > v[1] ? 0 : 1;
    const sweep = win < 2 && v[1 - win] === 0 && v[win] >= 2;
    const pts = v.map((n, i) => (n * 100 + (sweep && i === win ? 250 : 0)) * S.round);
    by.forEach((id, i) => { const p = S.players.find((x) => x.id === id); if (p) p.s += pts[i]; });
    Object.assign(S.m, { v, win, sweep, pts });
    this.go("reveal", 7);
    this.say(win === 2 ? (v[0] ? `It's a tie! ${this.name(by[0])} and ${this.name(by[1])} split the room.` : "No votes? Tough crowd.") : `${sweep ? "Clean sweep! " : ""}That one was written by ${this.name(by[win])}!`);
  }
  startFinal() {
    const S = this.S;
    S.round = 3; S.m = null;
    S.fin = { q: S.pool.shift() || this.bank()[0], ans: {}, o: [], v: [], votes: {} };
    this.sawPrompts([S.fin.q]);
    this.go("final_answer", 75);
    this.say(`Final round! Everyone answers the same prompt, and every vote is worth three hundred points. ${S.fin.q}.`);
    const bots = this.active().filter((p) => p.ai), gid = S.gid;
    if (bots.length) this.ctx.waitUntil((async () => {
      const r = await this.botAnswers(bots.map(() => S.fin.q));
      if (this.S !== S || S.gid !== gid || S.phase !== "final_answer") return;
      bots.forEach((p, i) => { S.fin.ans[p.id] = r[i]; });
      this.checkAnswers(); await this.sync();
    })());
  }
  endFinalAnswer() {
    const S = this.S;
    for (const p of this.active()) if (p.ai && !S.fin.ans[p.id]) S.fin.ans[p.id] = pick(AI_FALLBACK);
    S.fin.o = shuffle(Object.keys(S.fin.ans)).map((by) => ({ by, t: S.fin.ans[by] }));
    if (!S.fin.o.length) return this.endGame();
    this.go("final_vote", 35);
    this.say(`${S.fin.q}. ... ` + S.fin.o.map((o, i) => "ABCDEFGH"[i] + ". " + o.t).join(". ... "));
  }
  endFinalVote() {
    const S = this.S;
    S.fin.v = S.fin.o.map((_, i) => Object.values(S.fin.votes).filter((x) => x === i).length);
    S.fin.o.forEach((o, i) => { const p = S.players.find((x) => x.id === o.by); if (p) p.s += S.fin.v[i] * 300; });
    this.go("final_reveal", 10);
    const best = Math.max(...S.fin.v), w = S.fin.o.filter((_, i) => best > 0 && S.fin.v[i] === best);
    this.say(w.length ? `The crowd's favourite: ${w.map((o) => this.name(o.by)).join(" and ")}!` : "No votes in the final. Brutal.");
  }
  ranked() { return this.active().sort((a, b) => b.s - a.s); }
  endGame() {
    this.go("end", 0);
    const r = this.ranked(), top = r.filter((p) => p.s === r[0].s);
    this.say(top.length > 1 ? `It's a tie between ${top.map((p) => this.name(p.id)).join(" and ")}, with ${r[0].s} points!` : `${this.S.xmas ? "Merry Christmas! " : ""}And the winner of Punchline Panic is ... ${this.name(r[0].id)}, with ${r[0].s} points!`);
  }
  reset() {
    const S = this.S;
    S.gid++; S.round = 0; S.m = S.fin = null; S.pairs = []; S.prompts = []; S.A = []; S.pool = [];
    S.players = S.players.filter((p) => p.ai || this.online(p.id));
    S.players.forEach((p) => { p.s = 0; p.wait = false; });
    this.go("lobby", 0);
  }

  /* ---------- AI, with a built-in fallback ---------- */
  async ask(prompt) {
    if (!this.env.AI) return null;
    for (const model of ["@cf/meta/llama-3.3-70b-instruct-fp8-fast", "@cf/meta/llama-4-scout-17b-16e-instruct"]) {
      try {
        const r = await timeout(this.env.AI.run(model, { messages: [{ role: "user", content: prompt }], max_tokens: 1200, temperature: 0.9 }), 6000);
        let v = r && (r.response ?? r.choices?.[0]?.message?.content);
        if (typeof v === "string") { const m = v.match(/\[[\s\S]*\]/); v = m ? JSON.parse(m[0]) : null; }
        if (Array.isArray(v) && v.length && v.every((x) => typeof x === "string")) return v;
      } catch (e) { console.log("AI unavailable", model, String(e)); }
    }
    return null;
  }
  async prompts(n) {
    if (this.S.dirty) return this.bank().slice(0, n);
    const v = await this.ask(`Write ${n} fresh, original prompts for a party game where players type a short funny answer. Example of the style: "${pick(PROMPTS)}". Make every prompt a completely different, random topic: everyday life, animals, food, sports, travel, school, work, Canada, space, history, absurd situations. Children may be playing, so never hint that Santa is not real. Keep it ${this.S.spicy ? "cheeky and a little edgy (PG-13, no slurs, nothing hateful or sexual)" : "family-friendly (fine for kids and grandparents)"}. Each under 90 characters, no numbering. Return only a JSON array of ${n} strings.`);
    return (v || []).map((x) => clean(x, 100)).filter(Boolean).concat(this.bank()).slice(0, n);
  }
  async botAnswers(list) {
    const v = await this.ask(`You are a quick-witted player in a party game. For each prompt below write one short, punchy, funny answer (2 to 8 words). Be surprising, not mean. ${this.S.dirty ? "Adults only: dirty innuendo is welcome, but nothing graphic." : this.S.spicy ? "Cheeky is fine, keep it PG-13." : "Keep it family-friendly."} ${this.S.xmas ? "Children may be playing: never hint that Santa is not real. " : ""}Every answer must be different. Return only a JSON array of ${list.length} strings in the same order.\n\n` + list.map((q, i) => i + 1 + ". " + q).join("\n"));
    const spare = shuffle(AI_FALLBACK);
    return list.map((_, i) => clean(v && v[i], 60) || spare[i % spare.length]);
  }
}
