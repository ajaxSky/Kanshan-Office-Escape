// 生存恐怖风格音效：CC0 真实采样（僵尸呻吟/枪声）+ WebAudio 实时合成氛围。
// 采样来自 OpenGameArt（CC0 1.0），合成层提供低频 drone、心跳、刺击与混响。

const SAMPLE_FILES = {
  groan1: 'zombienoise1.ogg', groan2: 'zombienoise2.ogg', groan3: 'zombienoise3.ogg',
  attack: 'fastzombie1.ogg', pistol: 'pistol.wav', shotgun: 'shotgun.wav',
  // 玩家自己的声音：OpenGameArt 的 CC0 真人男声（HaelDB「Male Grunt/Yelling sounds」、
  // mikeask「Breathing Tired」），已降采样为 22.05kHz 单声道，见 README「素材与版权」。
  vhurt1: 'voice_hurt1.wav', vhurt2: 'voice_hurt2.wav', vhurt3: 'voice_hurt3.wav',
  vpain: 'voice_pain.wav', vdeath: 'voice_death.wav',
  veffort1: 'voice_effort1.wav', veffort2: 'voice_effort2.wav',
  vbreath: 'voice_breath.ogg',
};

export function createAudioSystem(getPlayer) {
  const audio = {
    ctx: null, master: null, verb: null, verbGain: null,
    enabled: true, heartTimer: 0, ambientTimer: 4, droneGain: null, noiseGain: null,
    musicGain: null, threat: 0,
    samples: {},
    sampleReady: false,

    // —— 空间化：按玩家朝向来计算声像与距离衰减，形成 3D 定位听感 ——
    spatial(x, z) {
      const p = getPlayer ? getPlayer() : null;
      if (!p || x === undefined) return { gain: 1, pan: 0, lp: 20000, dist: 0 };
      const dx = x - p.pos.x, dz = z - p.pos.z;
      const d = Math.hypot(dx, dz);
      const f = p.facing || 0;
      const rx = Math.cos(f), rz = -Math.sin(f);          // 玩家右向量
      const pan = d > 0.001 ? Math.max(-1, Math.min(1, (dx * rx + dz * rz) / d)) : 0;
      return {
        gain: 1 / (1 + d * 0.17),
        pan: pan * 0.85,
        lp: Math.max(700, 22000 / (1 + d * 0.16)),        // 远处被墙体吸收高频
        dist: d,
      };
    },

    playSample3D(key, x, z, opt = {}) {
      if (!this.ctx || !this.enabled) return false;
      const buf = this.samples[key];
      if (!buf) return false;
      const ctx = this.ctx, t = ctx.currentTime;
      const sp = this.spatial(x, z);
      const vol = (opt.gain === undefined ? 0.6 : opt.gain) * sp.gain;
      if (vol < 0.006) return true;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = opt.rate || 1;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.value = sp.lp;
      const pan = ctx.createStereoPanner();
      pan.pan.value = sp.pan;
      const g = ctx.createGain(); g.gain.value = vol;
      src.connect(lp); lp.connect(g); g.connect(pan); pan.connect(this.master);
      if (this.verb) {
        const vg = ctx.createGain(); vg.gain.value = opt.verb === undefined ? 0.45 : opt.verb;
        g.connect(vg); vg.connect(this.verb);
      }
      src.start(t);
      return true;
    },

    async loadSamples() {
      if (!this.ctx || this.sampleReady) return;
      const ctx = this.ctx;
      await Promise.all(Object.entries(SAMPLE_FILES).map(async ([k, file]) => {
        try {
          const url = new URL('../assets/audio/' + file, import.meta.url).href;
          const res = await fetch(url);
          if (!res.ok) return;
          const buf = await ctx.decodeAudioData(await res.arrayBuffer());
          this.samples[k] = buf;
        } catch (e) { console.warn('[Kanshan] 音效采样加载失败：' + file, e); }
      }));
      this.sampleReady = true;
      window.__KANSHAN_AUDIO_SAMPLES__ = Object.keys(this.samples);
      if (window.KANSHAN_DEBUG) console.log('[Kanshan] audio samples loaded', Object.keys(this.samples).length);
    },

    playSample(key, opt = {}) {
      if (!this.ctx || !this.enabled) return false;
      const buf = this.samples[key];
      if (!buf) return false;
      const ctx = this.ctx, t = ctx.currentTime;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = opt.rate || 1;
      const g = ctx.createGain();
      g.gain.value = opt.gain === undefined ? 0.6 : opt.gain;
      src.connect(g);
      if (opt.noVerb !== true && this.verb) {
        const vg = ctx.createGain(); vg.gain.value = opt.verb || 0.45;
        g.connect(vg); vg.connect(this.verb);
      }
      g.connect(this.master);
      const off = opt.offset || 0;
      if (opt.dur) src.start(t, off, opt.dur); else src.start(t, off);
      return true;
    },

    // 自动播放策略兜底：某些浏览器会在标签页切换/后台后把 AudioContext 挂起。
    // 只要检测到 suspended，就挂一次性监听，在下一次真实用户手势里恢复。
    ensureRunning() {
      if (!this.ctx) { this.init(); return; }
      if (this.ctx.state === 'running') return;
      if (this._wakeBound) return;
      this._wakeBound = true;
      const wake = () => {
        if (!this.ctx) return;
        if (this.ctx.state === 'suspended') this.ctx.resume();
        if (this.ctx.state === 'running') {
          window.removeEventListener('pointerdown', wake, true);
          window.removeEventListener('keydown', wake, true);
          window.removeEventListener('touchend', wake, true);
          this._wakeBound = false;
        }
      };
      window.addEventListener('pointerdown', wake, true);
      window.addEventListener('keydown', wake, true);
      window.addEventListener('touchend', wake, true);
    },

    // 任意一次真实用户手势都可以调用：初始化 + 恢复 AudioContext。
    // 关键：创建失败时不再永久放弃（旧实现 catch 后 ctx=null 且再不重试，
    // 一旦浏览器在首次手势前拒绝创建，就会"整局无声"）。
    unlock() {
      if (!this.ctx) this.init();
      if (this.ctx && this.ctx.state === 'suspended') {
        const p = this.ctx.resume();
        if (p && p.catch) p.catch(() => {});
      }
      return !!this.ctx;
    },

    init() {
      if (this.ctx) { if (this.ctx.state === 'suspended') this.ensureRunning(); return; }
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) { console.warn('[Kanshan] 浏览器不支持 Web Audio API，本局无音效'); return; }
      try {
        const ctx = this.ctx = new AC();
        this.master = ctx.createGain();
        this.master.gain.value = 0.5;
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -16; comp.knee.value = 8; comp.ratio.value = 7;
        comp.attack.value = 0.003; comp.release.value = 0.28;
        this.verb = ctx.createConvolver();
        this.verb.buffer = this.makeIR(3.8, 2.3);
        this.verbGain = ctx.createGain();
        this.verbGain.gain.value = 0.75;
        this.verb.connect(this.verbGain);
        this.verbGain.connect(this.master);
        this.master.connect(comp);
        comp.connect(ctx.destination);
        this.startDrone();
        this.startAir();
        this.startMusic();
        if (ctx.state === 'suspended') ctx.resume();
      } catch (e) {
        // 记录失败但保留重试机会：下一次用户手势 / 每帧 update 都会再试
        this.ctx = null;
        this._initFails = (this._initFails || 0) + 1;
        console.warn('[Kanshan] AudioContext 初始化失败（第 ' + this._initFails + ' 次），将在下次用户手势重试', e);
      }
    },

    // 动态配乐层：不和谐弦乐簇 + 缓慢滤波扫动，强度随威胁等级抬升
    startMusic() {
      const ctx = this.ctx;
      const g = this.musicGain = ctx.createGain();
      g.gain.value = 0.0001;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.value = 380; lp.Q.value = 1.4;
      g.connect(lp); lp.connect(this.master); lp.connect(this.verb);
      [[58.3, 'sawtooth', 0.20], [110.0, 'sawtooth', 0.15], [116.5, 'sawtooth', 0.12],
       [155.6, 'triangle', 0.10], [233.1, 'sine', 0.05]].forEach(([f, type, v]) => {
        const o = ctx.createOscillator(); o.type = type; o.frequency.value = f;
        const og = ctx.createGain(); og.gain.value = v;
        o.connect(og); og.connect(g); o.start();
      });
      const lfo = ctx.createOscillator(); lfo.frequency.value = 0.052;
      const lg = ctx.createGain(); lg.gain.value = 240;
      lfo.connect(lg); lg.connect(lp.frequency); lfo.start();
      const trem = ctx.createOscillator(); trem.frequency.value = 0.19;
      const tg = ctx.createGain(); tg.gain.value = 0.045;
      trem.connect(tg); tg.connect(g.gain); trem.start();
    },

    // 威胁等级 0..1：驱动配乐与底噪强度
    setThreat(v) {
      const t = Math.max(0, Math.min(1, v));
      this.threat = t;
      if (!this.ctx || !this.musicGain) return;
      const now = this.ctx.currentTime;
      this.musicGain.gain.setTargetAtTime(0.018 + t * 0.115, now, 0.7);
      if (this.droneGain) this.droneGain.gain.setTargetAtTime(0.10 + t * 0.075, now, 0.9);
    },

    makeIR(dur, decay) {
      const ctx = this.ctx, rate = ctx.sampleRate, len = Math.max(1, Math.floor(rate * dur));
      const buf = ctx.createBuffer(2, len, rate);
      for (let ch = 0; ch < 2; ch++) {
        const d = buf.getChannelData(ch);
        for (let i = 0; i < len; i++) {
          const t = i / len;
          d[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, decay) * (1 - t * 0.2);
        }
      }
      return buf;
    },

    send(node, verbAmount) {
      node.connect(this.master);
      if (this.verb) {
        const g = this.ctx.createGain();
        g.gain.value = verbAmount === undefined ? 0.38 : verbAmount;
        node.connect(g); g.connect(this.verb);
      }
    },

    startDrone() {
      const ctx = this.ctx;
      const g = this.droneGain = ctx.createGain();
      g.gain.value = 0.11;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.value = 190; lp.Q.value = 5;
      g.connect(lp); lp.connect(this.master); lp.connect(this.verb);
      [[36.7, 0.5, 'sawtooth'], [37.3, 0.42, 'sawtooth'], [55.0, 0.3, 'triangle'],
       [73.4, 0.16, 'sine'], [110.0, 0.06, 'sine']].forEach(([f, v, type]) => {
        const o = ctx.createOscillator(); o.type = type; o.frequency.value = f;
        const og = ctx.createGain(); og.gain.value = v;
        o.connect(og); og.connect(g); o.start();
      });
      const lfo = ctx.createOscillator(); lfo.frequency.value = 0.045;
      const lg = ctx.createGain(); lg.gain.value = 95;
      lfo.connect(lg); lg.connect(lp.frequency); lfo.start();
      const lfo2 = ctx.createOscillator(); lfo2.frequency.value = 0.11;
      const lg2 = ctx.createGain(); lg2.gain.value = 0.035;
      lfo2.connect(lg2); lg2.connect(g.gain); lfo2.start();
    },

    startAir() {
      const ctx = this.ctx, len = ctx.sampleRate * 4;
      const buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 520; bp.Q.value = 0.7;
      const g = this.noiseGain = ctx.createGain(); g.gain.value = 0.012;
      src.connect(bp); bp.connect(g); g.connect(this.master); src.start();
      const lfo = ctx.createOscillator(); lfo.frequency.value = 0.07;
      const lg = ctx.createGain(); lg.gain.value = 0.007;
      lfo.connect(lg); lg.connect(g.gain); lfo.start();
      const src2 = ctx.createBufferSource(); src2.buffer = buf; src2.loop = true;
      const lp2 = ctx.createBiquadFilter(); lp2.type = 'lowpass'; lp2.frequency.value = 70;
      const g2 = ctx.createGain(); g2.gain.value = 0.075;
      src2.connect(lp2); lp2.connect(g2); g2.connect(this.master); src2.start();
    },

    env(o, g, t, peak, attack, dur) {
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(peak, t + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.start(t); o.stop(t + dur + 0.03);
    },

    tone(f0, f1, peak, dur, type, verb) {
      if (!this.ctx || !this.enabled) return;
      const ctx = this.ctx, t = ctx.currentTime;
      const o = ctx.createOscillator(); o.type = type || 'sine';
      o.frequency.setValueAtTime(f0, t);
      o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
      const g = ctx.createGain();
      this.env(o, g, t, peak, 0.008, dur);
      this.send(g, verb === undefined ? 0.25 : verb);
    },

    noise(dur, freq, peak, q, type) {
      if (!this.ctx || !this.enabled) return;
      const ctx = this.ctx, t = ctx.currentTime, len = Math.max(1, Math.floor(ctx.sampleRate * dur));
      const buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 1.4);
      const src = ctx.createBufferSource(); src.buffer = buf;
      const bp = ctx.createBiquadFilter();
      bp.type = type || 'bandpass'; bp.frequency.value = freq; bp.Q.value = q || 1;
      const g = ctx.createGain(); g.gain.value = peak;
      src.connect(bp); bp.connect(g); this.send(g, 0.5); src.start(t);
    },

    noiseBurst(dur, freq, peak, q) { this.noise(dur, freq, peak, q); },

    heartbeat() {
      if (!this.ctx || !this.enabled) return;
      const ctx = this.ctx, t = ctx.currentTime;
      const p = getPlayer ? getPlayer() : null;
      const sev = !p || p.hp > 60 ? 0.75 : p.hp > 30 ? 1.0 : 1.35;
      [[0, 0.42 * sev, 78, 32], [0.2, 0.28 * sev, 62, 26]].forEach(([off, peak, f0, f1]) => {
        const o = ctx.createOscillator(); o.type = 'sine';
        o.frequency.setValueAtTime(f0, t + off);
        o.frequency.exponentialRampToValueAtTime(f1, t + off + 0.17);
        const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 160;
        const g = ctx.createGain();
        this.env(o, g, t + off, peak, 0.012, 0.28);
        o.connect(lp); lp.connect(g); this.send(g, 0.12);
      });
    },

    stinger() {
      if (!this.ctx || !this.enabled) return;
      const ctx = this.ctx, t = ctx.currentTime;
      [98, 103.8, 146.8, 233.1, 311.1].forEach((f, i) => {
        const o = ctx.createOscillator(); o.type = 'sawtooth';
        o.frequency.setValueAtTime(f, t);
        o.frequency.exponentialRampToValueAtTime(f * 0.55, t + 0.9);
        const bp = ctx.createBiquadFilter(); bp.type = 'bandpass';
        bp.frequency.value = 500 + i * 290; bp.Q.value = 5;
        const g = ctx.createGain();
        this.env(o, g, t, 0.085 / (i + 1), 0.004, 0.95);
        o.connect(bp); bp.connect(g); this.send(g, 0.85);
      });
      const o0 = ctx.createOscillator(); o0.type = 'sine';
      o0.frequency.setValueAtTime(88, t);
      o0.frequency.exponentialRampToValueAtTime(24, t + 1.0);
      const g0 = ctx.createGain(); this.env(o0, g0, t, 0.34, 0.004, 1.05);
      o0.connect(g0); g0.connect(this.master);
      this.noise(0.7, 2400, 0.06, 0.6);
    },

    // 分层嘶吼：呼吸层 + 声带层 + 口腔湿音层，逐次随机化，避免重复感
    groan(x, z) {
      if (this.playSample3D('groan' + (1 + Math.floor(Math.random() * 3)), x, z,
        { gain: 0.62, rate: 0.88 + Math.random() * 0.28, verb: 0.65 })) {
        this.groanLayers(x, z, 0.45);
        return;
      }
      if (!this.ctx || !this.enabled) return;
      const ctx = this.ctx, t = ctx.currentTime;
      const o = ctx.createOscillator(); o.type = 'sawtooth';
      const f0 = 72 + Math.random() * 38;
      o.frequency.setValueAtTime(f0, t);
      o.frequency.linearRampToValueAtTime(f0 * (0.55 + Math.random() * 0.16), t + 1.7);
      const formants = [[320, 6, 0.6], [780, 9, 0.35], [1400, 12, 0.12]];
      formants.forEach(([f, q, v]) => {
        const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = f; bp.Q.value = q;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.14 * v, t + 0.45);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 1.85);
        o.connect(bp); bp.connect(g); this.send(g, 0.7);
      });
      o.start(t); o.stop(t + 1.9);
      this.noise(1.4, 420, 0.035, 0.8);
      this.groanLayers(x, z, 0.6);
    },

    // 呼吸 / 湿音：贴在嘶吼上的细节层
    groanLayers(x, z, amount) {
      if (!this.ctx || !this.enabled) return;
      const sp = this.spatial(x, z);
      const vol = amount * sp.gain;
      if (vol < 0.02) return;
      const ctx = this.ctx, t = ctx.currentTime;
      const dur = 0.9 + Math.random() * 0.9;
      const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
      const buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        const e = Math.sin(Math.PI * i / len);
        d[i] = (Math.random() * 2 - 1) * e * (0.4 + 0.6 * Math.abs(Math.sin(i * 0.004)));
      }
      const src = ctx.createBufferSource(); src.buffer = buf;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass';
      bp.frequency.value = 380 + Math.random() * 520; bp.Q.value = 1.1;
      const pan = ctx.createStereoPanner(); pan.pan.value = sp.pan;
      const g = ctx.createGain(); g.gain.value = vol * 0.09;
      src.connect(bp); bp.connect(g); g.connect(pan); pan.connect(this.master);
      if (this.verb) { const vg = ctx.createGain(); vg.gain.value = 0.7; g.connect(vg); vg.connect(this.verb); }
      src.start(t);
      // 口腔湿音：随机 1~2 下短促的黏腻点击
      const clicks = 1 + Math.floor(Math.random() * 2);
      for (let i = 0; i < clicks; i++) {
        const delay = 180 + Math.random() * 700;
        setTimeout(() => {
          if (!this.ctx || !this.enabled) return;
          const c0 = this.ctx.currentTime;
          const cl = Math.max(1, Math.floor(this.ctx.sampleRate * 0.055));
          const cb = this.ctx.createBuffer(1, cl, this.ctx.sampleRate);
          const cd = cb.getChannelData(0);
          for (let k = 0; k < cl; k++) cd[k] = (Math.random() * 2 - 1) * Math.pow(1 - k / cl, 4.5);
          const cs = this.ctx.createBufferSource(); cs.buffer = cb;
          const cbp = this.ctx.createBiquadFilter();
          cbp.type = 'bandpass'; cbp.frequency.value = 1100 + Math.random() * 1800; cbp.Q.value = 5;
          const cg = this.ctx.createGain(); cg.gain.value = vol * 0.07;
          cs.connect(cbp); cbp.connect(cg); cg.connect(pan);
          cs.start(c0);
        }, delay);
      }
    },

    growl(x, z) {
      if (this.playSample3D('attack', x, z, { gain: 0.55, rate: 0.85 + Math.random() * 0.2, verb: 0.4 })) {
        this.groanLayers(x, z, 0.3);
        return;
      }
      if (!this.ctx || !this.enabled) return;
      const ctx = this.ctx, t = ctx.currentTime;
      const o = ctx.createOscillator(); o.type = 'sawtooth';
      const f0 = 94 + Math.random() * 40;
      o.frequency.setValueAtTime(f0, t);
      o.frequency.linearRampToValueAtTime(f0 * 0.6, t + 0.8);
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 480; lp.Q.value = 4;
      const g = ctx.createGain(); this.env(o, g, t, 0.13, 0.03, 0.85);
      o.connect(lp); lp.connect(g); this.send(g, 0.55);
    },

    drip() {
      if (!this.ctx) return;
      const t = this.ctx.currentTime;
      this.tone(1500 + Math.random() * 700, 380, 0.055, 0.16, 'sine', 0.9);
      void t;
    },

    metal() {
      if (!this.ctx) return;
      const ctx = this.ctx, t = ctx.currentTime;
      const o = ctx.createOscillator(); o.type = 'sawtooth';
      const f0 = 260 + Math.random() * 220;
      o.frequency.setValueAtTime(f0, t);
      o.frequency.linearRampToValueAtTime(f0 * (0.6 + Math.random() * 0.9), t + 1.1);
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass';
      bp.frequency.value = 1500 + Math.random() * 800; bp.Q.value = 11;
      const g = ctx.createGain(); this.env(o, g, t, 0.035, 0.3, 1.15);
      o.connect(bp); bp.connect(g); this.send(g, 0.9);
    },

    whisper() {
      if (!this.ctx || !this.enabled) return;
      const ctx = this.ctx, t = ctx.currentTime, dur = 1.5 + Math.random();
      const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
      const buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        const env = Math.sin(Math.PI * i / len);
        d[i] = (Math.random() * 2 - 1) * env * (0.3 + 0.7 * Math.abs(Math.sin(i * 0.0011)));
      }
      const src = ctx.createBufferSource(); src.buffer = buf;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass';
      bp.frequency.value = 1100 + Math.random() * 900; bp.Q.value = 3.4;
      const g = ctx.createGain(); g.gain.value = 0.045;
      src.connect(bp); bp.connect(g); this.send(g, 0.8); src.start(t);
    },

    blip(f0, f1, peak, dur, type) { this.tone(f0, f1, peak, dur, type || 'sine', 0.2); },

    bite(x, z) {
      if (this.playSample3D('attack', x, z, { gain: 0.62, rate: 1.25, verb: 0.3 })) {
        this.flesh(x, z);
        return;
      }
      this.noise(0.17, 900, 0.2, 0.7);
      this.tone(260, 55, 0.24, 0.2, 'square', 0.3);
      this.flesh(x, z);
    },

    // 血肉冲击层：湿闷的低频 + 短促的高频撕裂
    flesh(x, z) {
      if (!this.ctx || !this.enabled) return;
      const ctx = this.ctx, t = ctx.currentTime;
      const sp = this.spatial(x, z);
      const vol = sp.gain;
      if (vol < 0.03) return;
      const pan = ctx.createStereoPanner(); pan.pan.value = sp.pan; pan.connect(this.master);
      const o = ctx.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(180, t);
      o.frequency.exponentialRampToValueAtTime(48, t + 0.16);
      const og = ctx.createGain(); this.env(o, og, t, 0.16 * vol, 0.005, 0.2);
      o.connect(og); og.connect(pan);
      this.noise(0.12, 620, 0.13 * vol, 0.9, 'lowpass');
      this.noise(0.05, 3400, 0.05 * vol, 1.6);
    },

    // 脚步：程序化合成，按玩家朝向做声像与距离衰减
    footstep(x, z, gain) {
      if (!this.ctx || !this.enabled) return;
      const ctx = this.ctx, t = ctx.currentTime;
      const sp = this.spatial(x, z);
      const vol = (gain === undefined ? 0.5 : gain) * sp.gain * 0.6;
      if (vol < 0.005) return;
      const pan = ctx.createStereoPanner(); pan.pan.value = sp.pan; pan.connect(this.master);
      const len = Math.max(1, Math.floor(ctx.sampleRate * 0.13));
      const buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.2);
      const src = ctx.createBufferSource(); src.buffer = buf;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass';
      bp.frequency.value = 760 + Math.random() * 900; bp.Q.value = 0.85;
      const g = ctx.createGain(); g.gain.value = vol;
      src.connect(bp); bp.connect(g); g.connect(pan);
      if (this.verb) { const vg = ctx.createGain(); vg.gain.value = 0.4; g.connect(vg); vg.connect(this.verb); }
      src.start(t);
      // 落地低频，只对近处播放
      if (sp.dist < 11) {
        const o = ctx.createOscillator(); o.type = 'sine';
        o.frequency.setValueAtTime(96, t);
        o.frequency.exponentialRampToValueAtTime(44, t + 0.11);
        const og = ctx.createGain(); this.env(o, og, t, vol * 0.75, 0.004, 0.14);
        o.connect(og); og.connect(pan);
      }
    },

    // 翻滚：衣物摩擦 + 风声
    roll() {
      if (!this.ctx || !this.enabled) return;
      this.noise(0.32, 320, 0.13, 0.7, 'lowpass');
      this.tone(190, 64, 0.09, 0.26, 'triangle', 0.25);
      setTimeout(() => this.noise(0.14, 1200, 0.06, 1.1), 150);
    },

    // 枪械机械音：换弹 / 拉栓 / 空仓
    mech(kind) {
      if (!this.ctx || !this.enabled) return;
      const click = (delay, freq, peak, q) => {
        setTimeout(() => {
          if (!this.ctx || !this.enabled) return;
          const ctx = this.ctx, t = ctx.currentTime;
          const len = Math.max(1, Math.floor(ctx.sampleRate * 0.05));
          const buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
          for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2);
          const src = ctx.createBufferSource(); src.buffer = buf;
          const bp = ctx.createBiquadFilter(); bp.type = 'bandpass';
          bp.frequency.value = freq; bp.Q.value = q || 3.2;
          const g = ctx.createGain(); g.gain.value = peak;
          src.connect(bp); bp.connect(g); this.send(g, 0.18); src.start(t);
          const o = ctx.createOscillator(); o.type = 'square';
          o.frequency.setValueAtTime(freq * 0.5, t);
          o.frequency.exponentialRampToValueAtTime(freq * 0.22, t + 0.05);
          const og = ctx.createGain(); this.env(o, og, t, peak * 0.45, 0.003, 0.055);
          this.send(og, 0.1);
        }, delay);
      };
      if (kind === 'magout') { click(0, 2600, 0.10); click(95, 1700, 0.07); }
      else if (kind === 'magin') { click(0, 1500, 0.09); click(130, 3100, 0.12); click(240, 2200, 0.08); }
      else if (kind === 'slide') { click(0, 3600, 0.11); click(75, 2400, 0.08); }
      else { click(0, 4200, 0.07); }
    },

    pickup() {
      this.tone(620, 1180, 0.1, 0.22, 'triangle', 0.25);
      setTimeout(() => this.tone(880, 1480, 0.07, 0.18, 'sine', 0.3), 70);
    },

    gunshot() {
      if (this.playSample('pistol', { gain: 0.72, rate: 0.95 + Math.random() * 0.1, verb: 0.35 })) return;
      this.noise(0.22, 420, 0.3, 0.6, 'lowpass');
      this.noise(0.08, 3200, 0.14, 0.8);
      this.tone(150, 34, 0.34, 0.38, 'sawtooth', 0.35);
    },
    melee() {
      if (!this.ctx || !this.enabled) return;
      const ctx = this.ctx, t = ctx.currentTime;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass';
      bp.frequency.value = 2600 + Math.random() * 900; bp.Q.value = 1.2;
      const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.3, t + 0.003);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.085);
      const len = Math.floor(ctx.sampleRate * 0.09);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
      const src = ctx.createBufferSource(); src.buffer = buf;
      src.connect(bp); bp.connect(g); this.send(g, 0.12); src.start(t);
      this.tone(520, 190, 0.1, 0.09, 'square', 0.1);
    },
    // 家具被砸碎：按材质给不同的碎裂声
    crash(kind) {
      if (!this.ctx || !this.enabled) return;
      if (kind === 'glass') {
        this.noise(0.42, 3800, 0.24, 1.5);
        this.noise(0.18, 6200, 0.12, 2.2);
        this.tone(2600, 760, 0.1, 0.34, 'triangle', 0.6);
        setTimeout(() => this.noise(0.16, 4600, 0.09, 2), 90);
        return;
      }
      if (kind === 'metal') {
        this.noise(0.4, 1100, 0.26, 0.7, 'lowpass');
        this.tone(320, 68, 0.22, 0.44, 'square', 0.45);
        [0, 1, 2].forEach(i => setTimeout(() => this.tone(900 + i * 420, 260, 0.07, 0.42, 'triangle', 0.8), i * 70));
        return;
      }
      // 木质 / 软包
      this.noise(0.38, 780, 0.3, 0.6, 'lowpass');
      this.noise(0.14, 2400, 0.12, 1.1);
      this.tone(190, 52, 0.24, 0.36, 'square', 0.3);
      setTimeout(() => this.noise(0.2, 520, 0.14, 0.8, 'lowpass'), 110);
    },

    claw() {
      if (this.playSample('attack', { gain: 0.5, rate: 0.7 + Math.random() * 0.15, verb: 0.5 })) return;
      this.noise(0.18, 1600, 0.22, 2.2);
      this.tone(190, 70, 0.16, 0.22, 'sawtooth', 0.3);
    },
    hit() {
      this.noise(0.18, 700, 0.22, 1.1);
      this.tone(160, 60, 0.2, 0.26, 'triangle', 0.25);
    },

    // —— 玩家自己的声音：全部使用 OpenGameArt 的 CC0 真人男声采样 ——
    // 受伤 / 死亡痛呼
    hurt(kind) {
      if (!this.ctx || !this.enabled) return;
      const death = kind === 'death';
      const keys = death ? ['vdeath', 'vpain']
        : kind === 'pain' ? ['vpain', 'vhurt1', 'vhurt2', 'vhurt3']
          : ['vhurt1', 'vhurt2', 'vhurt3'];
      const key = keys[Math.floor(Math.random() * keys.length)];
      if (this.playSample(key, { gain: death ? 0.9 : 0.62, rate: 0.93 + Math.random() * 0.14, verb: 0.35 })) return;
      // 采样未就绪时退回共振峰合成的痛呼
      const ctx = this.ctx, t = ctx.currentTime;
      const f0 = death ? 128 : 116 + Math.random() * 30;
      const dur = death ? 1.15 : 0.32;
      const o = ctx.createOscillator(); o.type = 'sawtooth';
      o.frequency.setValueAtTime(f0, t);
      o.frequency.linearRampToValueAtTime(f0 * 0.7, t + dur);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(death ? 0.26 : 0.16, t + 0.04);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      [[520, 7, 0.5], [1180, 10, 0.3], [2450, 12, 0.1]].forEach(([f, q, v]) => {
        const bp = ctx.createBiquadFilter(); bp.type = 'bandpass';
        bp.frequency.value = f; bp.Q.value = q;
        const fg = ctx.createGain(); fg.gain.value = v;
        o.connect(bp); bp.connect(fg); fg.connect(g);
      });
      this.send(g, 0.35);
      o.start(t); o.stop(t + dur + 0.05);
    },

    // 喘息：截取真人呼吸采样的一段，sev(0..1) 越大越急促、越响
    breath(sev) {
      if (!this.ctx || !this.enabled) return;
      const s = Math.max(0, Math.min(1, sev));
      const buf = this.samples.vbreath;
      if (buf) {
        const dur = 0.75 + s * 0.5;
        const maxOff = Math.max(0, buf.duration - dur - 0.05);
        if (this.playSample('vbreath', {
          gain: 0.3 + s * 0.55, rate: 0.94 + s * 0.2, verb: 0.12,
          offset: Math.random() * maxOff, dur,
        })) return;
      }
      // 无采样时的合成气音
      const ctx = this.ctx, t = ctx.currentTime;
      const vol = 0.045 + s * 0.105;
      const d0 = 0.3 + Math.random() * 0.24;
      const len = Math.max(1, Math.floor(ctx.sampleRate * d0));
      const b2 = ctx.createBuffer(1, len, ctx.sampleRate), d = b2.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.sin(Math.PI * i / len);
      const src = ctx.createBufferSource(); src.buffer = b2;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass';
      bp.frequency.value = 600 + s * 520; bp.Q.value = 0.85;
      const g = ctx.createGain(); g.gain.value = vol;
      src.connect(bp); bp.connect(g); this.send(g, 0.16); src.start(t);
    },

    // 台词发声：用真人男声的短促发声（不再使用会发出机械音的浏览器 TTS），
    // 台词内容仍由界面气泡呈现。
    speak(text, opt = {}) {
      if (!this.enabled) return;
      void text;
      const key = Math.random() < 0.5 ? 'veffort1' : 'veffort2';
      if (this.playSample(key, { gain: (opt.gain === undefined ? 0.4 : opt.gain), rate: 0.9 + Math.random() * 0.18, verb: 0.3 })) return;
      this.breath(0.45);
    },

    kill() {
      this.noise(0.3, 480, 0.2, 0.9, 'lowpass');
      this.tone(220, 60, 0.18, 0.3, 'triangle', 0.3);
      setTimeout(() => this.groan(), 120);
    },

    buff() {
      [0, 1, 2, 3].forEach(i => setTimeout(() => this.tone(280 * (1 + i * 0.24), 620 * (1 + i * 0.24), 0.075, 0.28, 'triangle', 0.4), i * 85));
    },

    skill() {
      this.tone(180, 1600, 0.1, 0.55, 'sine', 0.6);
      this.noise(0.6, 1900, 0.045, 1.2);
      setTimeout(() => this.stinger(), 160);
    },

    death() {
      this.tone(120, 22, 0.42, 2.0, 'sawtooth', 0.7);
      this.noise(1.8, 160, 0.16, 0.5, 'lowpass');
      setTimeout(() => this.stinger(), 160);
      setTimeout(() => this.groan(), 380);
      setTimeout(() => this.groan(), 1400);
    },

    update(dt) {
      if (!this.enabled) return;
      if (!this.ctx) {
        // 首次创建失败（多为浏览器自动播放策略）时，运行期定期重试，
        // 一旦拿到可用的 AudioContext 就自动恢复全部音效。
        this._retryT = (this._retryT || 0) - dt;
        if (this._retryT <= 0) { this._retryT = 1.5; this.init(); }
        return;
      }
      this.ensureRunning();
      this.heartTimer -= dt;
      if (this.heartTimer <= 0) {
        const p = getPlayer ? getPlayer() : null;
        const hp = p ? p.hp : 100;
        this.heartTimer = hp < 30 ? 0.52 : hp < 60 ? 0.8 : 1.25;
        this.heartbeat();
      }
      this.ambientTimer -= dt;
      if (this.ambientTimer <= 0) {
        this.ambientTimer = 3 + Math.random() * 7;
        const r = Math.random();
        if (r < 0.26) this.drip();
        else if (r < 0.5) this.metal();
        else if (r < 0.74) this.whisper();
        else this.groan();
      }
      if (Math.random() < dt * 0.018) this.stinger();
    },

    toggle() {
      this.enabled = !this.enabled;
      if (this.master && this.ctx) {
        this.master.gain.setTargetAtTime(this.enabled ? 0.5 : 0.0001, this.ctx.currentTime, 0.05);
      }
      return this.enabled;
    },
  };
  return audio;
}
