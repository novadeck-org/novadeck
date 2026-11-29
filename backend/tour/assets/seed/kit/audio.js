// audio.js — sound effects and generative music, all synthesized with WebAudio. No files.
// A trimmed port of NIGHTHAUL's engine: the same Voice, sounds and music scenes.
//   const audio = createAudio()   // starts on the first click or key; silent where there is no WebAudio
//   audio.play("smg", { volume: 0.5, pitch: 1.1 }); audio.music("game", { seed: 3 }); audio.intensity = 0.8
//
// Signal flow:
//   sfx voices -> sfxBus ----------┐
//   music layers -> duck -> musicBus ┴-> mix -> compressor -> soft clip -> master -> out
//   one convolution reverb per bus, so their levels stay independent.

const warn = (...a) => console.warn("[kit/audio]", ...a)
const SILENT = 0.0001
const VOICE_SOFT_CAP = 28 // ordinary sounds are dropped beyond this
const VOICE_HARD_CAP = 44 // nothing is created beyond this

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x)
const num = (x, fallback) => (Number.isFinite(+x) && x !== null && x !== "" ? +x : fallback)
const midi = (n) => 440 * Math.pow(2, (n - 69) / 12)
const rand = (lo, hi) => lo + Math.random() * (hi - lo)
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}
const mulberry32 = (a) => () => {
  a = (a + 0x6d2b79f5) | 0
  let t = Math.imul(a ^ (a >>> 15), 1 | a)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

// ---------------------------------------------------------------------------
// Voice: a short-lived bundle of nodes that disconnects itself when finished.
// `e` is the engine: { ctx, noise(kind), curve(amount) }.
// ---------------------------------------------------------------------------
class Voice {
  constructor(e, t, pitch) {
    this.e = e
    this.ctx = e.ctx
    this.t = t
    this.p = pitch
    this.end = t
    this.nodes = []
    this.last = null
    this.out = this.node(this.ctx.createGain())
  }

  node(n) {
    this.nodes.push(n)
    return n
  }

  gain(value, dest) {
    const g = this.node(this.ctx.createGain())
    g.gain.value = value
    if (dest) g.connect(dest)
    return g
  }

  filter(type, freq, q, dest) {
    const f = this.node(this.ctx.createBiquadFilter())
    f.type = type
    f.frequency.value = clamp(freq, 10, 20000)
    f.Q.value = q
    if (dest) f.connect(dest)
    return f
  }

  shaper(amount, dest) {
    const s = this.node(this.ctx.createWaveShaper())
    s.curve = this.e.curve(amount)
    if (dest) s.connect(dest)
    return s
  }

  sweep(param, from, to, t, dur) {
    param.setValueAtTime(from, t)
    if (to !== from) param.exponentialRampToValueAtTime(Math.max(to, 0.001), t + dur)
  }

  // attack / hold / exponential decay envelope on a fresh gain node
  env(dest, t, peak, a, d, hold = 0) {
    const g = this.gain(0, dest)
    const p = g.gain
    p.setValueAtTime(0, t)
    p.linearRampToValueAtTime(peak, t + a)
    if (hold > 0) p.setValueAtTime(peak, t + a + hold)
    p.exponentialRampToValueAtTime(SILENT, t + a + hold + d)
    p.setValueAtTime(0, t + a + hold + d + 0.001)
    return g
  }

  source(src, t, stop, offset) {
    this.node(src)
    if (offset === undefined) src.start(t)
    else src.start(t, offset)
    src.stop(stop)
    if (stop >= this.end) {
      this.end = stop
      this.last = src
    }
    return src
  }

  // oscillator -> envelope -> dest
  tone({ type = "sine", f, to = f, at = 0, a = 0.003, d = 0.1, hold = 0, g = 0.3, sweep, detune = 0, dest }) {
    const t = this.t + at
    const o = this.ctx.createOscillator()
    o.type = type
    this.sweep(o.frequency, clamp(f * this.p, 1, 20000), clamp(to * this.p, 1, 20000), t, sweep ?? a + hold + d)
    if (detune) o.detune.value = detune
    o.connect(this.env(dest || this.out, t, g, a, d, hold))
    return this.source(o, t, t + a + hold + d + 0.02)
  }

  // filtered noise -> envelope -> dest
  noise({ kind = "white", type = "bandpass", f = 1000, to = f, q = 0.8, at = 0, a = 0.002, d = 0.1, hold = 0, g = 0.3, sweep, dest }) {
    const t = this.t + at
    const buf = this.e.noise(kind)
    const src = this.ctx.createBufferSource()
    src.buffer = buf
    src.loop = true
    const env = this.env(dest || this.out, t, g, a, d, hold)
    const flt = this.filter(type, f, q, env)
    this.sweep(flt.frequency, clamp(f * this.p, 20, 20000), clamp(to * this.p, 20, 20000), t, sweep ?? a + hold + d)
    src.connect(flt)
    return this.source(src, t, t + a + hold + d + 0.02, Math.random() * (buf.duration - 0.05))
  }

  // two-operator FM: metallic / electric timbres
  fm({ f, to = f, ratio = 1.41, index = 2, indexTo = 0.1, type = "sine", at = 0, a = 0.002, d = 0.15, hold = 0, g = 0.25, dest }) {
    const t = this.t + at
    const dur = a + hold + d
    const fc = clamp(f * this.p, 1, 12000)
    const fe = clamp(to * this.p, 1, 12000)
    const car = this.ctx.createOscillator()
    car.type = type
    this.sweep(car.frequency, fc, fe, t, dur)
    const mod = this.ctx.createOscillator()
    this.sweep(mod.frequency, fc * ratio, fe * ratio, t, dur)
    const depth = this.gain(0)
    depth.gain.setValueAtTime(fc * index, t)
    depth.gain.exponentialRampToValueAtTime(Math.max(fe * indexTo, 0.001), t + dur)
    mod.connect(depth).connect(car.frequency)
    car.connect(this.env(dest || this.out, t, g, a, d, hold))
    this.source(mod, t, t + dur + 0.02)
    return this.source(car, t, t + dur + 0.02)
  }

  // amplitude gating (stutter / tremolo): returns an input node
  gate(rate, depth, at, dur, rateTo = rate, dest) {
    const t = this.t + at
    const g = this.gain(1 - depth / 2, dest || this.out)
    const lfo = this.ctx.createOscillator()
    lfo.type = "square"
    this.sweep(lfo.frequency, rate, rateTo, t, dur)
    const amt = this.gain(depth / 2, g.gain)
    const soft = this.filter("lowpass", 120, 0, amt) // de-click the square edges
    lfo.connect(soft)
    this.source(lfo, t, t + dur + 0.02)
    return g
  }

  finish() {
    const cleanup = () => {
      for (const n of this.nodes) n.disconnect()
      this.nodes.length = 0
    }
    if (this.last) this.last.onended = cleanup
    else cleanup()
  }
}

// ---------------------------------------------------------------------------
// Sound recipes. gap = min seconds between triggers, max = concurrent copies,
// pri: 0 droppable, 1 normal, 2 important. verb = reverb send, vol = level trim,
// duck = how far the music dips under it, jitter = random pitch spread.
// ---------------------------------------------------------------------------
const RECIPES = {
  shoot_smg: {
    gap: 0.045, max: 7, pri: 0, verb: 0.05, jitter: 0.07, vol: 1.8,
    make(v) {
      v.noise({ type: "bandpass", f: 2600, to: 700, q: 0.9, d: 0.065, g: 0.34 })
      v.tone({ type: "triangle", f: 260, to: 55, d: 0.07, g: 0.34 })
      v.tone({ type: "square", f: 880, to: 180, d: 0.028, g: 0.07 })
    },
  },
  shoot_scatter: {
    gap: 0.08, max: 5, pri: 0, verb: 0.14, jitter: 0.06, vol: 1.3,
    make(v) {
      const drive = v.shaper(2.5, v.gain(0.5, v.out))
      v.noise({ type: "lowpass", f: 6000, to: 260, q: 0.6, d: 0.24, g: 0.7, dest: drive })
      v.tone({ f: 170, to: 38, d: 0.22, g: 0.55 })
      v.noise({ type: "highpass", f: 3500, d: 0.035, g: 0.18 })
      v.noise({ type: "bandpass", f: 1500, q: 3, at: 0.16, d: 0.04, g: 0.08 }) // the pump
    },
  },
  shoot_rail: {
    gap: 0.09, max: 4, pri: 1, verb: 0.3, jitter: 0.03, vol: 1.3,
    make(v) {
      const lp = v.filter("lowpass", 9000, 6, v.out)
      v.sweep(lp.frequency, 9000, 500, v.t, 0.4)
      v.tone({ type: "sawtooth", f: 2400, to: 110, d: 0.38, g: 0.2, dest: lp })
      v.tone({ type: "sawtooth", f: 2430, to: 104, d: 0.34, g: 0.16, dest: lp })
      v.tone({ f: 120, to: 32, d: 0.42, g: 0.5 })
      v.noise({ type: "highpass", f: 5000, to: 1500, d: 0.16, g: 0.25 })
      v.fm({ f: 620, to: 310, ratio: 3.51, index: 3, d: 0.5, g: 0.08 })
    },
  },
  drone_shoot: {
    gap: 0.07, max: 4, pri: 0, verb: 0.12, jitter: 0.05, vol: 1.8,
    make(v) {
      v.fm({ f: 980, to: 240, ratio: 0.5, index: 2.4, type: "triangle", d: 0.13, g: 0.24 })
      v.noise({ f: 1800, to: 600, q: 4, d: 0.08, g: 0.14 })
    },
  },
  hit: {
    gap: 0.04, max: 4, pri: 2, verb: 0, jitter: 0.03, vol: 2.2,
    make(v) {
      v.tone({ type: "triangle", f: 1760, to: 1320, d: 0.05, g: 0.24 })
      v.tone({ f: 2640, d: 0.03, g: 0.1 })
      v.noise({ type: "highpass", f: 4500, d: 0.018, g: 0.14 })
    },
  },
  hurt: {
    gap: 0.09, max: 3, pri: 2, verb: 0.06, jitter: 0.08, vol: 1.4,
    make(v) {
      const drive = v.shaper(3, v.filter("lowpass", 1400, 0.7, v.gain(0.45, v.out)))
      v.tone({ type: "sawtooth", f: 190, to: 62, d: 0.18, g: 0.5, dest: drive })
      v.tone({ f: 110, to: 42, d: 0.2, g: 0.45 })
      v.noise({ f: 900, to: 250, q: 1.2, d: 0.1, g: 0.3 })
    },
  },
  impact: {
    gap: 0.05, max: 5, pri: 0, verb: 0.1, jitter: 0.25, vol: 1.5,
    make(v) {
      v.noise({ f: 3400, to: 1200, q: 1.6, d: 0.045, g: 0.22 })
      v.tone({ f: 190, to: 80, d: 0.04, g: 0.14 })
      if (Math.random() < 0.3) v.fm({ f: 2300, to: 2100, ratio: 2.76, index: 1, d: 0.12, g: 0.05 })
    },
  },
  kill: {
    gap: 0.12, max: 3, pri: 2, verb: 0.28, duck: 0.25, vol: 1.3,
    make(v) {
      const lp = v.filter("lowpass", 4200, 2, v.out)
      for (const [n, at] of [[76, 0], [81, 0.085]]) {
        v.tone({ type: "sawtooth", f: midi(n), at, d: 0.24, g: 0.13, dest: lp })
        v.tone({ type: "square", f: midi(n - 12), at, d: 0.2, g: 0.08, dest: lp })
      }
      v.tone({ f: 130, to: 40, d: 0.28, g: 0.42 })
      v.noise({ type: "highpass", f: 6000, at: 0.085, d: 0.25, g: 0.08 })
    },
  },
  death: {
    gap: 0.5, max: 1, pri: 2, verb: 0.35, duck: 0.6,
    make(v) {
      const lp = v.filter("lowpass", 3500, 4, v.out)
      v.sweep(lp.frequency, 3500, 120, v.t, 1.3)
      for (const n of [57, 60, 63]) {
        v.tone({ type: "sawtooth", f: midi(n), to: midi(n - 24), d: 1.3, g: 0.13, detune: rand(-12, 12), dest: lp })
      }
      v.tone({ f: 100, to: 26, d: 1.1, g: 0.5 })
      v.noise({ type: "lowpass", f: 5000, to: 100, d: 0.7, g: 0.3 })
      v.noise({ f: 2400, q: 5, d: 0.6, g: 0.14, dest: v.gate(34, 1, 0, 0.65, 7) })
    },
  },
  explosion: {
    gap: 0.08, max: 4, pri: 1, verb: 0.3, duck: 0.35, jitter: 0.1,
    make(v) {
      const drive = v.shaper(2, v.gain(0.55, v.out))
      v.noise({ kind: "brown", type: "lowpass", f: 2600, to: 90, q: 0.5, a: 0.004, d: 1.1, g: 0.85, dest: drive })
      v.noise({ type: "lowpass", f: 7000, to: 300, d: 0.3, g: 0.45 })
      v.tone({ f: 95, to: 27, d: 0.8, g: 0.6 })
      v.noise({ f: 1800, q: 1, at: 0.08, d: 0.5, g: 0.12, dest: v.gate(23, 1, 0.08, 0.55, 11) })
    },
  },
  respawn: {
    gap: 0.25, max: 2, pri: 2, verb: 0.35,
    make(v) {
      ;[57, 64, 69, 72, 76, 81].forEach((n, i) => {
        v.tone({ type: "triangle", f: midi(n), at: i * 0.055, d: 0.3, g: 0.15 })
        v.tone({ f: midi(n + 12), at: i * 0.055, d: 0.18, g: 0.05 })
      })
      v.noise({ f: 300, to: 5000, q: 2.5, a: 0.35, d: 0.2, g: 0.16 })
      v.tone({ f: 55, to: 110, a: 0.3, d: 0.3, g: 0.25 })
    },
  },
  dash: {
    gap: 0.07, max: 4, pri: 1, verb: 0.08, jitter: 0.08, vol: 2.2,
    make(v) {
      v.noise({ f: 500, to: 3800, q: 1.4, a: 0.045, d: 0.17, g: 0.36 })
      v.tone({ f: 140, to: 420, a: 0.02, d: 0.14, g: 0.16 })
    },
  },
  cloak: {
    gap: 0.2, max: 3, pri: 1, verb: 0.45, vol: 1.4,
    make(v) {
      const trem = v.gate(22, 0.8, 0, 0.7, 6)
      for (const [f, to] of [[1400, 350], [2100, 520], [2800, 710]]) {
        v.tone({ f, to, a: 0.08, d: 0.55, g: 0.075, dest: trem })
      }
      v.noise({ f: 6000, to: 700, q: 3, a: 0.15, d: 0.45, g: 0.14 })
    },
  },
  shield: {
    gap: 0.2, max: 3, pri: 1, verb: 0.25,
    make(v) {
      const lp = v.filter("lowpass", 300, 9, v.out)
      v.sweep(lp.frequency, 300, 3200, v.t, 0.25)
      v.tone({ type: "sawtooth", f: midi(45), a: 0.05, hold: 0.12, d: 0.35, g: 0.17, dest: lp })
      v.tone({ type: "sawtooth", f: midi(52), a: 0.05, hold: 0.12, d: 0.35, g: 0.13, detune: 8, dest: lp })
      v.fm({ f: 660, to: 880, ratio: 1.5, index: 1.2, a: 0.08, d: 0.4, g: 0.09 })
    },
  },
  emp: {
    gap: 0.2, max: 3, pri: 2, verb: 0.35, duck: 0.35,
    make(v) {
      v.tone({ f: 180, to: 24, d: 0.9, g: 0.55 })
      const g = v.gate(55, 1, 0, 0.8, 9)
      v.noise({ f: 5200, to: 200, q: 2, d: 0.7, g: 0.4, dest: g })
      v.fm({ f: 1500, to: 60, ratio: 1.73, index: 5, indexTo: 1, type: "sawtooth", d: 0.65, g: 0.13, dest: g })
      v.noise({ type: "highpass", f: 4000, d: 0.05, g: 0.35 })
    },
  },
  deflect: {
    gap: 0.05, max: 4, pri: 1, verb: 0.22, jitter: 0.08, vol: 2,
    make(v) {
      v.tone({ f: 1240, d: 0.28, g: 0.15 })
      v.tone({ f: 1240 * 2.76, d: 0.16, g: 0.08 })
      v.tone({ f: 1240 * 5.4, d: 0.07, g: 0.05 })
      v.noise({ type: "highpass", f: 3000, d: 0.025, g: 0.22 })
    },
  },
  pickup_health: {
    gap: 0.1, max: 3, pri: 1, verb: 0.25,
    make(v) {
      ;[69, 73, 76].forEach((n, i) => v.tone({ type: "triangle", f: midi(n), at: i * 0.07, a: 0.012, d: 0.28, g: 0.18 }))
      v.tone({ f: midi(57), a: 0.05, d: 0.35, g: 0.14 })
    },
  },
  pickup_data: {
    gap: 0.05, max: 4, pri: 1, verb: 0.2, jitter: 0.02, vol: 2,
    make(v) {
      const lp = v.filter("lowpass", 5200, 1, v.out)
      ;[81, 88, 93].forEach((n, i) => v.tone({ type: "square", f: midi(n), at: i * 0.036, d: 0.07, g: 0.085, dest: lp }))
      v.tone({ f: midi(100), at: 0.108, d: 0.16, g: 0.06 })
    },
  },
  bank_complete: {
    gap: 0.35, max: 2, pri: 2, verb: 0.4, duck: 0.4,
    make(v) {
      const lp = v.filter("lowpass", 5500, 1, v.out)
      ;[69, 73, 76, 81, 85].forEach((n, i) => {
        v.tone({ type: "sawtooth", f: midi(n), at: i * 0.065, d: 0.2, g: 0.09, dest: lp })
        v.tone({ f: midi(n + 12), at: i * 0.065, d: 0.35, g: 0.06 })
      })
      for (const n of [57, 64, 69, 73]) {
        v.tone({ type: "sawtooth", f: midi(n), at: 0.33, a: 0.02, hold: 0.15, d: 0.7, g: 0.065, detune: rand(-9, 9), dest: lp })
      }
      v.tone({ f: midi(33), at: 0.33, d: 0.8, g: 0.35 })
      v.noise({ type: "highpass", f: 7000, at: 0.33, d: 0.6, g: 0.07 })
    },
  },
  countdown: {
    gap: 0.15, max: 2, pri: 2, verb: 0.25, vol: 1.6,
    make(v) {
      v.tone({ type: "triangle", f: midi(81), a: 0.004, hold: 0.04, d: 0.13, g: 0.22 })
      v.tone({ f: midi(69), d: 0.18, g: 0.14 })
    },
  },
  shift_start: {
    gap: 1, max: 1, pri: 2, verb: 0.4, duck: 0.45,
    make(v) {
      v.noise({ f: 200, to: 5000, q: 2, a: 0.5, d: 0.08, g: 0.22 })
      const lp = v.filter("lowpass", 4500, 2, v.out)
      v.sweep(lp.frequency, 4500, 600, v.t + 0.52, 1.1)
      for (const n of [45, 52, 57, 60, 64]) {
        v.tone({ type: "sawtooth", f: midi(n), at: 0.52, a: 0.008, hold: 0.2, d: 0.9, g: 0.09, detune: rand(-10, 10), dest: lp })
      }
      v.tone({ f: 120, to: 35, at: 0.52, d: 0.7, g: 0.45 })
    },
  },
  shift_end: {
    gap: 1, max: 1, pri: 2, verb: 0.45, duck: 0.5,
    make(v) {
      const lp = v.filter("lowpass", 2600, 1.5, v.out)
      for (const [chord, at, len] of [[[53, 60, 65, 69], 0, 0.3], [[52, 59, 64, 67], 0.38, 0.3], [[45, 57, 60, 64], 0.76, 1.1]]) {
        for (const n of chord) {
          v.tone({ type: "sawtooth", f: midi(n), at, a: 0.03, hold: len * 0.5, d: len, g: 0.08, detune: rand(-9, 9), dest: lp })
        }
      }
      v.tone({ f: midi(33), at: 0.76, a: 0.02, d: 1.5, g: 0.35 })
    },
  },
  ui_hover: {
    gap: 0.04, max: 2, pri: 0, verb: 0, vol: 2,
    make(v) {
      v.tone({ f: 2100, to: 2500, d: 0.028, g: 0.055 })
    },
  },
  ui_click: {
    gap: 0.05, max: 3, pri: 1, verb: 0.08, vol: 1.6,
    make(v) {
      v.tone({ type: "triangle", f: 1050, to: 520, d: 0.055, g: 0.2 })
      v.noise({ type: "highpass", f: 3800, d: 0.015, g: 0.1 })
      v.tone({ f: 1760, at: 0.035, d: 0.06, g: 0.07 })
    },
  },
  // small new sounds for the old kit names that NIGHTHAUL has no match for, in its style
  jump: {
    gap: 0.08, max: 3, pri: 1, verb: 0.1, jitter: 0.05, vol: 1.8,
    make(v) {
      v.tone({ type: "triangle", f: 260, to: 640, a: 0.006, d: 0.16, g: 0.26 })
      v.noise({ type: "bandpass", f: 700, to: 2600, q: 1.2, a: 0.03, d: 0.1, g: 0.1 })
    },
  },
  land: {
    gap: 0.08, max: 3, pri: 0, verb: 0.08, jitter: 0.1, vol: 1.8,
    make(v) {
      v.tone({ f: 150, to: 52, d: 0.1, g: 0.4 })
      v.noise({ type: "lowpass", f: 1800, to: 300, q: 0.7, d: 0.07, g: 0.22 })
    },
  },
  step: {
    gap: 0.1, max: 2, pri: 0, verb: 0, jitter: 0.15, vol: 1.8,
    make(v) {
      v.noise({ type: "lowpass", f: 1400, to: 400, q: 0.8, d: 0.04, g: 0.16 })
      v.tone({ f: 110, to: 60, d: 0.04, g: 0.14 })
    },
  },
  coin: {
    gap: 0.05, max: 4, pri: 1, verb: 0.2, jitter: 0.02, vol: 2,
    make(v) {
      v.tone({ type: "square", f: midi(83), d: 0.05, g: 0.09 })
      v.tone({ type: "square", f: midi(88), at: 0.055, d: 0.2, g: 0.09 })
      v.tone({ f: midi(100), at: 0.055, d: 0.2, g: 0.04 })
    },
  },
  error: {
    gap: 0.3, max: 2, pri: 1, verb: 0.3,
    make(v) {
      const lp = v.filter("lowpass", 1600, 3, v.out)
      v.tone({ type: "square", f: midi(57), d: 0.18, g: 0.13, dest: lp })
      v.tone({ type: "square", f: midi(50), at: 0.15, d: 0.4, g: 0.13, dest: lp })
      v.tone({ f: 90, to: 45, at: 0.15, d: 0.3, g: 0.35 })
      v.noise({ f: 600, q: 2, at: 0.15, d: 0.12, g: 0.2 })
    },
  },
  alarm: {
    gap: 0.35, max: 2, pri: 1, verb: 0.3,
    make(v) {
      ;[1180, 880, 1180].forEach((f, i) => v.fm({ f, ratio: 2, index: 0.9, indexTo: 0.6, at: i * 0.11, hold: 0.045, d: 0.05, g: 0.16 }))
    },
  },
}

// Old kit names and the short names the arena uses, each pointing at the closest recipe.
const ALIASES = {
  smg: ["shoot_smg"], scatter: ["shoot_scatter"], rail: ["shoot_rail"], camo: ["cloak"], bank: ["bank_complete"],
  shoot: ["shoot_smg"], laser: ["drone_shoot", 1.25], explode: ["explosion"], pickup: ["pickup_data"],
  powerup: ["respawn"], heal: ["pickup_health"], magic: ["cloak", 1.3], click: ["ui_click"], select: ["ui_click", 1.3],
  win: ["bank_complete"], lose: ["shift_end"], levelup: ["bank_complete", 1.25],
}

const CANON = ["shoot_smg", "shoot_scatter", "shoot_rail", "drone_shoot", "hit", "hurt", "impact", "kill", "death", "explosion", "respawn", "dash", "shield", "emp", "deflect", "pickup_health", "pickup_data", "bank_complete", "countdown", "shift_start", "shift_end", "ui_hover", "ui_click"]
export const SOUNDS = [
  ...CANON, "smg", "scatter", "rail", "camo", "cloak", "bank",
  "shoot", "laser", "explode", "jump", "land", "pickup", "coin", "powerup", "heal", "magic", "step", "click", "select", "error", "alarm", "win", "lose", "levelup",
]
export const MOODS = ["action", "calm", "spooky", "heroic", "chiptune", "synthwave", "ambient"]

// ---------------------------------------------------------------------------
// Music. Chords are MIDI notes; each chord lasts `bars` bars of 16 steps.
// ---------------------------------------------------------------------------
const chord = (root, pad) => ({ root, pad })
const AM = chord(33, [57, 60, 64, 71]) // Am(add9)
const F = chord(29, [53, 57, 60, 64]) // Fmaj7
const C = chord(36, [55, 60, 64, 71]) // Cmaj7
const G = chord(31, [55, 59, 62, 69]) // G(add9)
const DM = chord(38, [53, 57, 60, 64]) // Dm9
const E = chord(28, [52, 56, 59, 62]) // E7

// level(x) is each layer's gain from intensity x: the game scene builds up as x rises
const SCENES = {
  menu: { bpm: 88, bars: 2, prog: [AM, F, DM, E], pad: 1, cutoff: 1500, level: () => ({ bass: 0, kick: 0, snare: 0, hat: 0.18, arp: 0.5, lead: 0.55 }) },
  game: {
    bpm: 106, bars: 2, prog: [AM, F, C, G, AM, F, DM, E], pad: 0.8, cutoff: 1200,
    level: (x) => ({
      bass: smoothstep(0.12, 0.38, x),
      kick: smoothstep(0.28, 0.46, x),
      hat: smoothstep(0.4, 0.62, x),
      snare: smoothstep(0.5, 0.68, x),
      arp: 0.2 * smoothstep(0.02, 0.2, x) + 0.8 * smoothstep(0.55, 0.82, x),
      lead: smoothstep(0.82, 0.97, x),
    }),
  },
  results: { bpm: 92, bars: 2, prog: [F, G, AM, C], pad: 1, cutoff: 2000, level: () => ({ bass: 0.6, kick: 0.5, snare: 0.4, hat: 0.3, arp: 0.5, lead: 0.7 }) },
}
const LAYERS = { pad: 0.72, bass: 0.5, kick: 0.75, snare: 0.42, hat: 0.24, arp: 0.3, lead: 0.28 }
const ARP_PATTERN = [0, 1, 2, 3, 2, 1, 3, 2, 0, 2, 1, 3, 4, 3, 2, 1]

// mood -> [scene, tempo factor, key shift in semitones]
const MOOD_SCENE = {
  menu: ["menu", 1, 0], game: ["game", 1, 0], results: ["results", 1, 0],
  synthwave: ["game", 1, 0], action: ["game", 1.04, 0], chiptune: ["game", 1.14, 3],
  calm: ["menu", 1, 0], ambient: ["menu", 0.88, -2], spooky: ["menu", 0.82, -5], heroic: ["results", 1.1, 2],
}

// ---------------------------------------------------------------------------
export function createAudio(options = {}) {
  const E = { ctx: null, noise: null, curve: null }
  let master, sfxBus, musicBus, musicGate, duck, sfxVerb, padFilter, pump, delay
  const layer = {}, levels = {}
  const buffers = new Map(), curves = new Map(), voices = [], lastPlay = new Map(), warned = new Set()
  let muted = false, volume = 0.85, target = 0.4, intensity = 0.4, levelTime
  let want = null, active = null, step = 0, bar = 0, nextTime = 0, padNeeded = false, timer = null
  const offline = !!options.context

  const curveVol = (v) => Math.pow(v, 1.6)

  function noiseBuf(kind) {
    let buf = buffers.get(kind)
    if (buf) return buf
    const c = E.ctx, sr = c.sampleRate, len = Math.floor(sr * 2.7)
    buf = c.createBuffer(1, len, sr)
    const d = buf.getChannelData(0)
    if (kind === "pink") {
      let b0 = 0, b1 = 0, b2 = 0
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1
        b0 = 0.99765 * b0 + w * 0.099046; b1 = 0.963 * b1 + w * 0.2965164; b2 = 0.57 * b2 + w * 1.0526913
        d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.2
      }
    } else if (kind === "brown") {
      let last = 0
      for (let i = 0; i < len; i++) { last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; d[i] = clamp(last * 3.5, -1, 1) }
    } else for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1
    buffers.set(kind, buf)
    return buf
  }

  function driveCurve(amount) {
    let c = curves.get(amount)
    if (!c) {
      c = new Float32Array(1024)
      const norm = Math.tanh(amount)
      for (let i = 0; i < c.length; i++) c[i] = Math.tanh(((i / (c.length - 1)) * 2 - 1) * amount) / norm
      curves.set(amount, c)
    }
    return c
  }

  // transparent below 0.75, then bends smoothly toward 0.98
  function clipCurve() {
    const c = new Float32Array(2049), knee = 0.75, room = 0.98 - knee
    for (let i = 0; i < c.length; i++) {
      const x = i / 1024 - 1, a = Math.abs(x)
      c[i] = Math.sign(x) * (a <= knee ? a : knee + room * Math.tanh((a - knee) / room))
    }
    return c
  }

  function setup(c) {
    E.ctx = c; E.noise = noiseBuf; E.curve = driveCurve
    const gain = (v, dest) => { const g = c.createGain(); g.gain.value = v; if (dest) g.connect(dest); return g }
    master = gain(muted ? 0 : curveVol(volume), c.destination)
    const clip = c.createWaveShaper()
    clip.curve = clipCurve(); clip.connect(master)
    const comp = c.createDynamicsCompressor()
    comp.threshold.value = -14; comp.knee.value = 8; comp.ratio.value = 6; comp.attack.value = 0.004; comp.release.value = 0.18
    comp.connect(clip)
    const mix = gain(0.7, comp)
    sfxBus = gain(0.8, gain(1.7, mix)) // effects sit above the score
    musicBus = gain(0.6, mix)
    musicGate = gain(1, musicBus) // music(null) fades this to nothing
    duck = gain(1, musicGate)

    // a generated impulse response with a dark tail, shared by both reverbs
    const sr = c.sampleRate, len = Math.floor(sr * 1.9), ir = c.createBuffer(2, len, sr)
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch)
      let s = 0
      for (let i = 0; i < len; i++) {
        const t = i / len
        s += (Math.random() * 2 - 1 - s) * (0.85 - 0.65 * t)
        d[i] = s * Math.pow(1 - t, 3.2) * Math.min(1, i / (sr * 0.008))
      }
    }
    const reverb = (dest, level) => {
      const input = gain(1), conv = c.createConvolver(), hp = c.createBiquadFilter()
      conv.buffer = ir; hp.type = "highpass"; hp.frequency.value = 250
      input.connect(hp).connect(conv).connect(gain(level, dest))
      return input
    }
    sfxVerb = reverb(sfxBus, 0.8)
    const musicVerb = reverb(duck, 0.7)

    // music layers; the pad shares a slowly breathing filter and a sidechain pump
    const lp = (freq, q, dest) => { const f = c.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = freq; f.Q.value = q; f.connect(dest); return f }
    for (const name of Object.keys(LAYERS)) { layer[name] = gain(0, duck); levels[name] = 0 }
    pump = gain(1, layer.pad)
    padFilter = lp(1500, 0.7, pump)
    const lfo = c.createOscillator()
    lfo.frequency.value = 0.07
    lfo.connect(gain(320)).connect(padFilter.frequency)
    lfo.start()
    layer.pad.connect(gain(0.55, musicVerb)); layer.snare.connect(gain(0.35, musicVerb)); layer.lead.connect(gain(0.5, musicVerb))
    // tempo delay for the arp and the lead; the sends follow layer gain so echoes fade with it
    delay = c.createDelay(1.5)
    const feedback = gain(0.38)
    delay.connect(lp(2600, 0, feedback)); feedback.connect(delay); delay.connect(gain(0.45, duck))
    layer.arp.connect(gain(0.8, delay)); layer.lead.connect(gain(0.6, delay))

    for (const k of ["white", "pink", "brown"]) noiseBuf(k) // so the first shot does not hitch
    active = null; nextTime = c.currentTime + 0.08
    if (offline) tick(options.prerender ?? 8)
    else timer = setInterval(() => tick(), 25)
  }

  function start() {
    if (E.ctx) { if (E.ctx.state === "suspended") E.ctx.resume?.().catch(() => {}); return }
    try {
      const AC = globalThis.AudioContext || globalThis.webkitAudioContext
      if (!AC) return
      const c = new AC({ latencyHint: "interactive" })
      setup(c)
      c.resume?.().catch(() => {})
    } catch (e) { warn("audio unavailable:", e?.message); E.ctx = null }
  }
  if (offline) { try { setup(options.context) } catch (e) { warn("audio unavailable:", e?.message); E.ctx = null } }
  else if (typeof window !== "undefined" && window.addEventListener) {
    for (const ev of ["pointerdown", "keydown", "touchend", "click"]) window.addEventListener(ev, start, { capture: true, passive: true })
  }

  // ---- one-shots ----------------------------------------------------------
  function play(name = "ui_click", o = {}) {
    if (typeof name !== "string" || (!RECIPES[name] && !ALIASES[name])) {
      if (!warned.has(name)) { warned.add(name); warn(`unknown sound "${name}" (use ${SOUNDS.join(", ")}); playing "ui_click".`) }
      name = "ui_click"
    }
    const c = E.ctx
    if (!c || !o || typeof o !== "object" || (!offline && c.state !== "running")) return
    let pitch = clamp(num(o.pitch, 1), 0.25, 4), alias = ALIASES[name]
    if (alias) { pitch *= alias[1] ?? 1; name = alias[0] }
    const spec = RECIPES[name], level = clamp(num(o.volume, 1), 0, 2)
    if (level < 0.008) return
    const now = c.currentTime, key = name
    if (now - (lastPlay.get(key) ?? -1e9) < spec.gap) return

    let alive = 0, same = 0
    for (let i = voices.length - 1; i >= 0; i--) {
      if (voices[i].end <= now) { voices.splice(i, 1); continue }
      alive++
      if (voices[i].key === key) same++
    }
    if (same >= spec.max || alive >= (spec.pri >= 2 ? VOICE_HARD_CAP : VOICE_SOFT_CAP)) return
    // quiet minor sounds give way early when the mix is busy
    if (spec.pri === 0 && alive > VOICE_SOFT_CAP * 0.6 && level < 0.2) return
    lastPlay.set(key, now)

    const jitter = spec.jitter ? 1 + rand(-spec.jitter, spec.jitter) : 1
    const v = new Voice(E, now + 0.005 + Math.max(0, num(o.at, 0)), pitch * jitter)
    try { spec.make(v) } catch (e) { warn("sound failed:", e?.message); v.finish(); return }
    // stacked copies of the same sound get progressively quieter
    v.out.gain.value = (level * (spec.vol || 1)) / (1 + same * 0.22)
    v.out.connect(sfxBus)
    if (spec.verb > 0) v.out.connect(v.gain(spec.verb, sfxVerb))
    v.finish()
    voices.push({ key, end: v.end })
    if (spec.duck) duckMusic(spec.duck * Math.min(1, level), v.end - now)
  }

  function duckMusic(amount, length) {
    const t = E.ctx.currentTime, p = duck.gain
    p.cancelScheduledValues(t)
    p.setTargetAtTime(1 - clamp(amount, 0, 0.8), t, 0.02)
    p.setTargetAtTime(1, t + clamp(length * 0.5, 0.15, 1), 0.35)
  }

  // ---- music --------------------------------------------------------------
  // The mood picks a scene, then the seed nudges its tempo and key so each round sounds a little different.
  function music(mood = "game", o = {}) {
    if (mood == null || mood === false) {
      want = null
      if (E.ctx) { const t = E.ctx.currentTime; musicGate.gain.cancelScheduledValues(t); musicGate.gain.setTargetAtTime(0, t, 0.3) }
      return
    }
    if (typeof mood !== "string" || !MOOD_SCENE[mood]) { warn(`unknown mood "${mood}" (use ${MOODS.join(", ")}, menu, game, results); using "game".`); mood = "game" }
    o = o && typeof o === "object" ? o : {}
    let [scene, k, shift] = MOOD_SCENE[mood]
    if (Number.isFinite(+o.seed) && o.seed !== null) {
      const r = mulberry32(Math.floor(+o.seed))
      shift += [-2, -1, 0, 0, 1, 2, 3][Math.floor(r() * 7)]
      k *= 0.95 + r() * 0.1
    }
    if (Number.isFinite(+o.tempo) && o.tempo !== null) k = clamp(+o.tempo, 40, 220) / SCENES[scene].bpm
    want = { scene, shift, bpm: SCENES[scene].bpm * k, id: `${scene}/${shift}/${Math.round(SCENES[scene].bpm * k)}` }
    if (E.ctx) { const t = E.ctx.currentTime; musicGate.gain.cancelScheduledValues(t); musicGate.gain.setTargetAtTime(1, t, 0.4) }
    if (offline && E.ctx) tick(options.prerender ?? 8) // an offline render has no timer: schedule it now
  }

  // Lookahead scheduler driven by the audio clock.
  function tick(horizon) {
    const c = E.ctx
    if (!c || (!offline && c.state !== "running")) return
    const now = c.currentTime
    if (!want) { active = null; nextTime = Math.max(nextTime, now + 0.08); return } // stopped: nothing is scheduled
    // hidden tabs throttle timers to ~1 Hz, so look further ahead there
    const ahead = horizon ?? (typeof document !== "undefined" && document.hidden ? 1.4 : 0.14)
    if (!active) { active = want; step = 0; bar = 0; nextTime = Math.max(nextTime, now + 0.08); padNeeded = true; applyScene() }
    let spb = 60 / active.bpm / 4

    if (nextTime < now) {
      // we stalled: skip the missed steps (keeping bar phase) instead of bursting
      const missed = Math.ceil((now + 0.03 - nextTime) / spb), total = step + missed
      bar += Math.floor(total / 16); step = total % 16; nextTime += missed * spb; padNeeded = true
    }
    updateLevels(now)
    while (nextTime < now + ahead) {
      if (active.id !== want.id && step % 4 === 0) { // the scheduler switches over on the next beat
        active = want; step = 0; bar = 0; padNeeded = true; applyScene(nextTime); spb = 60 / active.bpm / 4
      }
      schedule(nextTime, spb)
      nextTime += spb
      if (++step === 16) { step = 0; bar++ }
    }
  }

  function applyScene(at = E.ctx.currentTime) {
    delay.delayTime.setTargetAtTime((60 / active.bpm) * 0.75, at, 0.05)
    padFilter.frequency.setTargetAtTime(SCENES[active.scene].cutoff, at, 0.4)
  }

  function updateLevels(now) {
    const dt = clamp(now - (levelTime ?? now), 0, 0.5), diff = target - intensity
    levelTime = now
    // layers arrive quickly and leave slowly
    intensity += diff * (1 - Math.exp(-dt / (diff > 0 ? 0.7 : 2.5)))
    if (offline) intensity = target
    const s = SCENES[active.scene], lv = s.level(intensity)
    lv.pad = s.pad
    for (const name of Object.keys(LAYERS)) {
      const v = lv[name]
      if (Math.abs(v - levels[name]) < 0.005 && !(v === 0 && levels[name] !== 0)) continue
      levels[name] = v
      layer[name].gain.setTargetAtTime(v * LAYERS[name], now, 0.25)
    }
  }

  function schedule(t, spb) {
    const scene = SCENES[active.scene], sh = active.shift, x = intensity
    const ch = scene.prog[Math.floor(bar / scene.bars) % scene.prog.length]
    const root = ch.root + sh, pad = ch.pad.map((n) => n + sh)
    const on = (l) => levels[l] > 0.02

    // pad: one swell per chord (or a shorter one after a resync or scene change)
    if ((step === 0 && bar % scene.bars === 0) || padNeeded) {
      padNeeded = false
      playPad(t, pad, root, ((scene.bars - (bar % scene.bars)) * 16 - step) * spb)
    }
    if (on("bass")) {
      if (active.scene === "results") {
        if (step === 0 || step === 10) playBass(t, root, spb * (step === 0 ? 8 : 5), 0.35)
      } else if (x > 0.72) {
        if (step % 4 !== 0) playBass(t, root + (step % 4 === 2 ? 12 : 0), spb * 0.9, 0.45 + 0.4 * x) // driving 16ths with octave pops
      } else if (step % 2 === 0) playBass(t, root + (step === 14 ? 12 : 0), spb * 1.7, 0.2 + 0.5 * x)
    }
    if (on("kick")) {
      const hit = active.scene === "results" ? step === 0 || step === 10 : step % 4 === 0 || (x > 0.85 && step === 15 && bar % 2 === 1)
      if (hit) {
        playKick(t, 1)
        pump.gain.setValueAtTime(1 - 0.45 * levels.kick, t)
        pump.gain.setTargetAtTime(1, t + 0.03, 0.11)
      }
    }
    if (on("snare")) {
      if (step === 4 || step === 12) playSnare(t, 1)
      else if (x > 0.8 && bar % 4 === 3 && step >= 13) playSnare(t, 0.25 + (step - 13) * 0.18) // fill
    }
    if (on("hat")) {
      if (step % 4 === 2) playHat(t, x > 0.75 ? 0.16 : 0.07, 0.9)
      else if (step % 2 === 0 || x > 0.7) playHat(t, 0.028, step % 2 === 0 ? 0.6 : 0.3)
    }
    if (on("arp")) {
      const sparse = active.scene === "menu" || x < 0.55
      if (!sparse || step % (active.scene === "menu" ? 2 : 3) === 0) {
        const idx = ARP_PATTERN[(step + (bar % 2) * 3) % 16]
        playArp(t, idx < pad.length ? pad[idx] + 12 : pad[idx - pad.length] + 24, spb, step % 4 === 0 ? 1 : 0.7)
      }
    }
    if (on("lead") && bar % 8 >= (active.scene === "game" ? 0 : 4)) {
      // sparse long melody built from chord tones
      const phrase = bar % 2 === 0 ? { 0: [2, 6], 6: [3, 6], 12: [1, 4] } : { 0: [2, 10], 10: [0, 6] }
      const n = phrase[step]
      if (n) playLead(t, pad[n[0]] + 12, spb * n[1])
    }
  }

  const mvoice = (t) => new Voice(E, t, 1)

  function playPad(t, notes, root, dur) {
    const v = mvoice(t), c = E.ctx, attack = Math.min(0.7, dur * 0.3), hold = Math.max(0, dur - attack)
    const sides = [-0.7, 0.7].map((x) => {
      if (!c.createStereoPanner) return padFilter
      const p = v.node(c.createStereoPanner())
      p.pan.value = x; p.connect(padFilter)
      return p
    })
    for (const n of notes) {
      sides.forEach((dest, i) => v.tone({ type: "sawtooth", f: midi(n), a: attack, hold, d: 1.1, g: 0.05, detune: i ? 9 : -9, sweep: 0.01, dest }))
    }
    v.tone({ f: midi(root + 12), a: attack, hold, d: 1.1, g: 0.09, sweep: 0.01, dest: layer.pad })
    v.finish()
  }

  function playBass(t, note, dur, bright) {
    const v = mvoice(t), lp = v.filter("lowpass", 200, 5, layer.bass), f = midi(note)
    v.sweep(lp.frequency, 250 + 1700 * bright, 160, t, dur)
    v.tone({ type: "sawtooth", f, a: 0.004, hold: dur * 0.5, d: dur * 0.5, g: 0.3, dest: lp })
    v.tone({ type: "square", f: f * 2, a: 0.004, hold: dur * 0.3, d: dur * 0.5, g: 0.09, detune: 7, dest: lp })
    v.tone({ f, a: 0.006, hold: dur * 0.6, d: dur * 0.4, g: 0.28, dest: layer.bass })
    v.finish()
  }

  function playKick(t, vel) {
    const v = mvoice(t)
    v.tone({ f: 155, to: 44, sweep: 0.11, a: 0.002, d: 0.3, g: 0.9 * vel, dest: layer.kick })
    v.noise({ type: "lowpass", f: 3200, d: 0.012, g: 0.25 * vel, dest: layer.kick })
    v.finish()
  }

  function playSnare(t, vel) {
    const v = mvoice(t), dest = layer.snare
    v.noise({ f: 2100, q: 0.7, d: 0.19, g: 0.75 * vel, dest })
    v.noise({ type: "highpass", f: 5500, d: 0.09, g: 0.25 * vel, dest })
    v.tone({ type: "triangle", f: 230, to: 160, d: 0.11, g: 0.45 * vel, dest })
    v.finish()
  }

  function playHat(t, decay, vel) {
    const v = mvoice(t)
    v.noise({ type: "highpass", f: 7800, q: 0.7, a: 0.001, d: decay, g: 0.5 * vel, dest: layer.hat })
    v.finish()
  }

  function playArp(t, note, spb, vel) {
    const v = mvoice(t), lp = v.filter("lowpass", 3000, 4, layer.arp)
    v.sweep(lp.frequency, 1200 + 3000 * Math.max(0.3, intensity), 600, t, spb * 1.4)
    v.tone({ type: "sawtooth", f: midi(note), a: 0.004, d: spb * 1.4, g: 0.2 * vel, dest: lp })
    v.tone({ type: "square", f: midi(note), a: 0.004, d: spb * 0.9, g: 0.07 * vel, detune: 11, dest: lp })
    v.finish()
  }

  function playLead(t, note, dur) {
    const v = mvoice(t), lp = v.filter("lowpass", 2300, 1.5, layer.lead)
    const a = v.tone({ type: "sawtooth", f: midi(note), a: 0.05, hold: dur * 0.6, d: dur * 0.5, g: 0.13, detune: -6, dest: lp })
    const b = v.tone({ type: "triangle", f: midi(note), a: 0.05, hold: dur * 0.6, d: dur * 0.5, g: 0.2, detune: 6, dest: lp })
    const vib = E.ctx.createOscillator(), depth = v.gain(0)
    vib.frequency.value = 5.2
    depth.gain.setValueAtTime(0, t)
    depth.gain.linearRampToValueAtTime(midi(note) * 0.007, t + Math.min(0.5, dur))
    vib.connect(depth); depth.connect(a.frequency); depth.connect(b.frequency)
    v.source(vib, t, v.end)
    v.finish()
  }

  const setMaster = () => { if (E.ctx) master.gain.setTargetAtTime(muted ? 0 : curveVol(volume), E.ctx.currentTime, 0.03) }
  return {
    play, music,
    mute(on = true) { muted = !!on; setMaster() },
    get muted() { return muted },
    get intensity() { return target },
    set intensity(v) { target = clamp(num(v, 0), 0, 1) },
    get volume() { return volume },
    set volume(v) { volume = clamp(num(v, 0), 0, 1); setMaster() },
    get context() { return E.ctx },
    get running() { return !!E.ctx && E.ctx.state === "running" },
  }
}
