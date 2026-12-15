// Web Bluetooth client for the Pokeball firmware. Protocol: docs/PROTOCOL.md

import { getLang } from './i18n.js?v=458be0e7';

const uuid = (n) => `c0deba11-${n}-4f6b-9b5e-706f6b656261`;
export const SVC_UUID = uuid('0001');
const STATUS_UUID = uuid('0002');
const COMMAND_UUID = uuid('0003');
const XFER_CTRL_UUID = uuid('0004');
const XFER_DATA_UUID = uuid('0005');

const CHUNK = 480; // fits in one ATT write when the MTU is 517 (Chrome default)

// Bluefy (iPad/iPhone) can't parse a typed-array view into a bigger buffer
// ("Unable to parse characteristic data"): always write an exact ArrayBuffer.
const exact = (u8) => (u8.byteOffset === 0 && u8.byteLength === u8.buffer.byteLength ? u8 : u8.slice()).buffer;

export class PokeballBLE extends EventTarget {
  constructor() {
    super();
    this.device = null;
    this.chars = {};
    this.queue = Promise.resolve(); // GATT operations must not overlap
  }

  static supported() {
    return !!(navigator.bluetooth && navigator.bluetooth.requestDevice);
  }

  // iPhone/iPad (iPadOS reports itself as "Macintosh", but has touch)
  static ios() {
    return /iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  }

  // Apple's Bluetooth stack (iPadOS reports itself as "Macintosh" with touch)
  static apple() {
    return /iPhone|iPad|iPod|Macintosh|Mac OS X/.test(navigator.userAgent);
  }

  get connected() {
    return !!(this.device && this.device.gatt.connected);
  }

  async connect() {
    const dev = await navigator.bluetooth.requestDevice({
      filters: [{ services: [SVC_UUID] }, { namePrefix: 'Pokeball' }],
      optionalServices: [SVC_UUID],
    });
    if (!this._onDisconnect) {
      this._onDisconnect = () => this.dispatchEvent(new Event('disconnected'));
    }
    this.device?.removeEventListener('gattserverdisconnected', this._onDisconnect);
    this.device = dev;
    this.device.removeEventListener('gattserverdisconnected', this._onDisconnect);
    this.device.addEventListener('gattserverdisconnected', this._onDisconnect);
    this.safeTransfers = false;
    const server = await this.device.gatt.connect();
    const svc = await server.getPrimaryService(SVC_UUID);
    for (const [key, id] of Object.entries({
      status: STATUS_UUID, command: COMMAND_UUID, xferCtrl: XFER_CTRL_UUID, xferData: XFER_DATA_UUID,
    })) {
      this.chars[key] = await svc.getCharacteristic(id);
    }
    // Pokédex microphone stream (firmware >= 0.5.0): binary notifications
    try {
      this.chars.mic = await svc.getCharacteristic(uuid('000a'));
      this.chars.mic.addEventListener('characteristicvaluechanged', (e) => {
        const v = e.target.value;
        this.dispatchEvent(new CustomEvent('mic', { detail: new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength)) }));
      });
      await this.chars.mic.startNotifications();
    } catch { this.chars.mic = null; }
    // Parallel data lanes (firmware >= 0.4.0); missing on older firmware
    this.chars.lanes = [];
    for (const n of ['0006', '0007', '0008', '0009']) {
      try { this.chars.lanes.push(await svc.getCharacteristic(uuid(n))); } catch { break; }
    }
    for (const key of ['status', 'xferCtrl']) {
      this.chars[key].addEventListener('characteristicvaluechanged', (e) => this._onNotify(e.target.value));
      await this.chars[key].startNotifications();
    }
    this.dispatchEvent(new Event('connected'));
    // apple: iPad/iPhone/Mac only accept a slower connection interval (15 ms+);
    // everything else gets the fast one (firmware >= 0.7.19)
    // lang: for what the ball says by itself, like "battery almost empty" (0.7.49)
    await this.command({ cmd: 'get_info', time: Math.floor(Date.now() / 1000), apple: PokeballBLE.apple(), lang: getLang() });
  }

  disconnect() {
    if (this.connected) this.device.gatt.disconnect();
  }

  _onNotify(dataView) {
    const text = new TextDecoder().decode(dataView);
    let msg;
    try { msg = JSON.parse(text); } catch { console.warn('bad notify', text); return; }
    this.dispatchEvent(new CustomEvent('message', { detail: msg }));
  }

  _enqueue(fn) {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => {});
    return p;
  }

  command(obj) {
    const data = new TextEncoder().encode(JSON.stringify(obj));
    return this._enqueue(() => this.chars.command.writeValueWithResponse(exact(data)));
  }

  _waitFor(pred, timeoutMs) {
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        this.removeEventListener('message', on);
        this.removeEventListener('disconnected', onDisc);
      };
      const timer = setTimeout(() => { cleanup(); reject(new Error('timeout')); }, timeoutMs);
      const onDisc = () => { cleanup(); reject(new Error('Disconnected')); };
      const on = (e) => {
        const r = pred(e.detail);
        if (r === undefined) return;
        cleanup();
        r instanceof Error ? reject(r) : resolve(e.detail);
      };
      this.addEventListener('message', on);
      this.addEventListener('disconnected', onDisc);
    });
  }

  // Sends a command and waits for the first message pred(msg) accepts
  async request(obj, pred, timeoutMs = 5000) {
    const reply = this._waitFor((m) => (pred(m) ? true : undefined), timeoutMs);
    try { await this.command(obj); } catch (e) { reply.catch(() => {}); throw e; }
    return reply;
  }

  _xferCtrl(obj) {
    const data = new TextEncoder().encode(JSON.stringify(obj));
    return this._enqueue(() => this.chars.xferCtrl.writeValueWithResponse(exact(data)));
  }

  /**
   * Sends bytes to the ball. target: 'ota' (firmware), 'file' (path under /data),
   * 'music' (path = MP3 file name, stored on the SD card) or 'dex' (a saved
   * Pokédex answer on the SD card, path "<folder>/<pokemon>.adp").
   * onProgress(bytesStoredOnBall, totalBytes); signal: AbortSignal to cancel.
   *
   * Lanes (firmware >= 0.4.0, "lanes" in the ready message): packets of
   * 4-byte offset + data spread over several characteristics with one write in
   * flight on each. Chrome allows only one unfinished write per characteristic
   * and (on Windows) a write finishes at the next connection event, so this
   * is what gets several packets into each event. The ball reorders by offset.
   * If the browser refuses parallel writes, fall back to one lane and resend.
   *
   * Fast mode (firmware 0.3.x, "win" in the ready message): writes without
   * response on XFER_DATA, up to `win` bytes ahead of the ball's last "ack".
   * Older firmware: one write-with-response per chunk (slow but safe).
   *
   * Compatible mode is also used on iPhone/iPad (Bluefy can drop writes
   * without response when they come quickly, and the ball then waits for the
   * missing piece), and as a second try when a fast transfer stalls.
   */
  async transfer(target, bytes, opts = {}) {
    // ?compat in the address forces compatible mode (to test it on a PC)
    const safe = this.safeTransfers || PokeballBLE.ios() || /[?&]compat(?:=|&|$)/.test(location.search);
    try {
      return await this._transfer(target, bytes, opts, safe);
    } catch (e) {
      if (safe || e.fromBall || opts.signal?.aborted || !this.connected) throw e;
      console.warn('Fast transfer failed, trying again in compatible mode:', e.message);
      this.safeTransfers = true;   // for the rest of this connection
      return this._transfer(target, bytes, opts, true);
    }
  }

  async _transfer(target, bytes, { path, onProgress, signal } = {}, safe = false) {
    const ballError = (msg) => Object.assign(new Error(msg || 'transfer error'), { fromBall: true });
    const xferMsg = (state) => (m) => {
      if (m.t !== 'xfer') return undefined;
      if (m.state === 'error') return ballError(m.msg);
      return m.state === state ? true : undefined;
    };
    const total = bytes.length;
    const readyP = this._waitFor(xferMsg('ready'), 20000);
    try { await this._xferCtrl({ op: 'begin', target, path, size: total }); } catch (e) { readyP.catch(() => {}); throw e; }
    const ready = await readyP;

    const dataChar = this.chars.xferData;
    const fast = !safe && ready.win > 0 && ready.mtu > 23 &&
      dataChar.properties.writeWithoutResponse && typeof dataChar.writeValueWithoutResponse === 'function';
    const lanes = fast && ready.lanes > 0
      ? (this.chars.lanes || []).slice(0, ready.lanes).filter((c) => c.properties.writeWithoutResponse)
      : [];
    const useLanes = lanes.length > 0;
    // A write travels as L2CAP (4-byte header) + ATT (3 bytes) split into radio
    // packets of `dle` bytes. Some links (Windows) send about one radio packet
    // per connection event, so a write that leaves a small last packet wastes
    // an event. With "dle" from the ball (0.4.1+), fill whole radio packets.
    let laneValue = Math.min(512, ready.mtu - 3);
    if (ready.dle > 27) {
      const n = Math.max(1, Math.floor((ready.mtu + 4) / ready.dle));
      laneValue = Math.min(laneValue, n * ready.dle - 7);
    }
    // Compatible: one ATT write per chunk when the MTU is known (no long writes)
    const chunkSize = useLanes ? laneValue - 4 : fast || ready.mtu > 23 ? Math.min(512, ready.mtu - 3) : CHUNK;
    // itvl (0.7.20+): the connection interval the phone/PC chose, in ms
    const itvl = ready.itvl ? `, interval ${ready.itvl} ms` : '';
    const describe = (n) => (useLanes ? `${n} lane${n > 1 ? 's' : ''}, ${chunkSize} B packets`
      : fast ? `fast, MTU ${ready.mtu}` : 'compatible') + itvl;
    this.lastTransferMode = describe(lanes.length);

    let failed = null;
    let acked = 0;
    let wake = null;            // resolves a pending waitAck() check
    const onMsg = (e) => {
      const m = e.detail;
      if (m.t !== 'xfer') return;
      if (m.state === 'error') failed = ballError(m.msg);
      if (m.state === 'ack') st.ball = m;
      if (m.state === 'ack' && m.rx > acked) {
        acked = m.rx;
        if (fast) onProgress?.(acked, total);
      }
      wake?.();
    };
    // Waits until cond() is true; fails if the ball reports an error, disconnects, or goes quiet.
    const waitAck = (cond, quietMs) => new Promise((resolve, reject) => {
      let timer;
      const cleanup = () => {
        clearTimeout(timer);
        wake = null;
        this.removeEventListener('disconnected', onDisc);
      };
      const onDisc = () => { cleanup(); reject(new Error('Disconnected')); };
      const check = () => {
        if (failed) { cleanup(); reject(failed); return true; }
        if (!this.connected) { cleanup(); reject(new Error('Disconnected')); return true; }
        if (cond()) { cleanup(); resolve(); return true; }
        return false;
      };
      const arm = () => { clearTimeout(timer); timer = setTimeout(() => { cleanup(); reject(new Error('The ball stopped responding')); }, quietMs); };
      if (check()) return;
      this.addEventListener('disconnected', onDisc);
      arm();
      wake = () => { if (!check()) arm(); };   // any ack restarts the quiet timer
    });

    // --- lane sending state
    // Diagnostics shown in the upload status: how long a write takes, how many
    // are really in flight, and how much time goes to waiting for the ball.
    const st = { writes: 0, latSum: 0, inflightSum: 0, waitMs: 0, t0: performance.now() };
    this.transferStats = () => {
      if (!st.writes) return '';
      const elapsed = performance.now() - st.t0;
      let txt = `write ${(st.latSum / st.writes).toFixed(0)} ms, ${(st.inflightSum / st.writes).toFixed(1)} in flight, ` +
        `waiting for ball ${Math.round((100 * st.waitMs) / elapsed)}%`;
      const b = st.ball;   // firmware >= 0.4.1 reports its side in every ack
      if (b && b.in !== undefined) {
        const inRate = b.ms ? b.in / 1024 / (b.ms / 1000) : 0;
        txt += `\nball: receiving ${inRate.toFixed(1)} KB/s, storage busy ${b.busy}%, ` +
          `queued ${((b.in - b.rx) / 1024).toFixed(1)} KB (max ${b.q} chunks), out-of-order max ${b.park}`;
      }
      return txt;
    };
    const timedWait = async (cond) => {
      const t = performance.now();
      try { await waitAck(cond, 10000); } finally { st.waitMs += performance.now() - t; }
    };

    let activeLanes = lanes.length;
    const busy = new Array(lanes.length).fill(null);   // in-flight write per lane
    const retry = [];                                   // packets whose write was refused
    let laneError = null;
    const sendOnLane = (l, pkt) => {
      // A refusal while other writes were in flight means "no parallel writes"
      // (Android): fall back to one lane and resend. Otherwise it's a real error.
      const parallel = busy.some(Boolean);
      const t = performance.now();
      st.inflightSum += busy.filter(Boolean).length + 1;
      busy[l] = lanes[l].writeValueWithoutResponse(exact(pkt)).then(
        () => { busy[l] = null; st.writes++; st.latSum += performance.now() - t; },
        (e) => {
          busy[l] = null;
          retry.push(pkt);
          if (parallel || activeLanes > 1) {
            if (activeLanes > 1) console.warn('Parallel writes refused, using one lane:', e.message);
            activeLanes = 1;
            this.lastTransferMode = describe(1);
          } else {
            laneError = e;
          }
        });
    };
    const flushRetries = async () => {
      while (busy.some(Boolean)) await Promise.race(busy.filter(Boolean));
      if (laneError) throw laneError;
      while (retry.length) await lanes[0].writeValueWithoutResponse(exact(retry.shift()));
    };
    const freeLane = async () => {
      while (true) {
        if (laneError) throw laneError;
        if (retry.length) await flushRetries();
        for (let l = 0; l < activeLanes; l++) if (!busy[l]) return l;
        await Promise.race(busy.filter(Boolean));
      }
    };

    this.addEventListener('message', onMsg);
    try {
      for (let off = 0; off < total; off += chunkSize) {
        if (failed) throw failed;
        if (signal?.aborted) throw new Error('Upload cancelled');
        const end = Math.min(off + chunkSize, total);
        const chunk = bytes.subarray(off, end);
        if (useLanes) {
          if (end - acked > ready.win) await timedWait(() => end - acked <= ready.win);
          const pkt = new Uint8Array(4 + chunk.length);
          new DataView(pkt.buffer).setUint32(0, off, true);
          pkt.set(chunk, 4);
          sendOnLane(await freeLane(), pkt);
        } else if (fast) {
          if (end - acked > ready.win) await timedWait(() => end - acked <= ready.win);
          const t = performance.now();
          st.inflightSum += 1;
          await this._enqueue(() => dataChar.writeValueWithoutResponse(exact(chunk)));
          st.writes++;
          st.latSum += performance.now() - t;
        } else {
          await this._enqueue(() => dataChar.writeValueWithResponse(exact(chunk)));
          onProgress?.(end, total);
        }
      }
      if (useLanes) await flushRetries();
      // Everything is stored once the ball acks the last byte
      if (fast) await waitAck(() => acked >= total, 20000);
      if (failed) throw failed;
    } catch (e) {
      try { await Promise.allSettled(busy.filter(Boolean)); } catch { /* ignore */ }
      try { await this._xferCtrl({ op: 'abort' }); } catch { /* ignore */ }
      throw failed || e;
    } finally {
      this.removeEventListener('message', onMsg);
    }

    const done = this._waitFor(xferMsg('done'), 30000);
    try { await this._xferCtrl({ op: 'end' }); } catch (e) { done.catch(() => {}); throw e; }
    return done;
  }
}
