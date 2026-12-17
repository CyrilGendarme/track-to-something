import { describe, expect, it } from "vitest";
import {
  AnalysisEngine,
  AudioRing,
  ComplexFFT,
  EVENT_INDEX,
  KeyDetector,
  MidiCcSender,
  ModelRunner,
  PRESETS,
  RealFFT,
  SIGNAL_COUNT,
  SIGNAL_INDEX,
  SignalBlock,
  analyzeBpm,
  buildFfmpegArgs,
  butterBandpassSOS,
  codeToKey,
  consensusBpm,
  decodeDdpPacket,
  defaultMapping,
  defaultPulse,
  encodeDdpFrame,
  keyHue,
  keyToCode,
  mapValue,
  parseModel,
  pickEncoder,
  sosFiltFilt,
  srtUrl,
  EVENT_COUNT,
  type AnimationModel,
} from "../src";
import { chord, drumLoop } from "./synth";

describe("FFT", () => {
  it("matches a naive DFT", () => {
    const n = 64;
    const x = Array.from({ length: n }, (_, i) => Math.sin(i * 0.3) + 0.5 * Math.cos(i * 1.7) + (i % 5) * 0.1);
    const re = new Float64Array(n / 2 + 1);
    const im = new Float64Array(n / 2 + 1);
    new RealFFT(n).forward(x, re, im);
    for (let k = 0; k <= n / 2; k++) {
      let r = 0;
      let j = 0;
      for (let t = 0; t < n; t++) {
        r += x[t] * Math.cos((-2 * Math.PI * k * t) / n);
        j += x[t] * Math.sin((-2 * Math.PI * k * t) / n);
      }
      expect(re[k]).toBeCloseTo(r, 8);
      expect(im[k]).toBeCloseTo(j, 8);
    }
  });

  it("inverse(forward(x)) = x", () => {
    const n = 32;
    const re = Float64Array.from({ length: n }, (_, i) => Math.sin(i));
    const im = new Float64Array(n);
    const orig = re.slice();
    const f = new ComplexFFT(n);
    f.transform(re, im);
    f.transform(re, im, true);
    for (let i = 0; i < n; i++) expect(re[i] / n).toBeCloseTo(orig[i], 10);
  });
});

describe("DSP", () => {
  it("band-pass keeps the band and kills the rest", () => {
    const sr = 22050;
    const tone = (f: number) => Float32Array.from({ length: sr }, (_, i) => Math.sin((2 * Math.PI * f * i) / sr));
    const sos = butterBandpassSOS(60, 120, sr);
    const level = (y: Float64Array) => Math.sqrt(y.slice(2000, -2000).reduce((a, v) => a + v * v, 0) / (y.length - 4000));
    expect(level(sosFiltFilt(sos, tone(85)))).toBeGreaterThan(0.6);
    expect(level(sosFiltFilt(sos, tone(1000)))).toBeLessThan(0.01);
  });
});

describe("BPM detectors", () => {
  for (const bpm of [92, 124, 128, 140, 174]) {
    it(`finds ${bpm} BPM`, () => {
      const sr = 22050;
      const y = drumLoop(bpm, 10, sr);
      const est = analyzeBpm(y, sr, 60, 200);
      const [consensus, conf] = consensusBpm(est);
      const near = (v: number | null) => v != null && [bpm, bpm * 2, bpm / 2].some((t) => Math.abs(v - t) < 2);
      for (const e of Object.values(est)) expect(e.error ?? "").toBe("");
      expect(Object.values(est).filter((e) => near(e.bpm)).length).toBeGreaterThanOrEqual(2);
      expect(consensus).not.toBeNull();
      expect(Math.abs((consensus as number) - bpm)).toBeLessThan(2.5);
      expect(conf).toBeGreaterThan(0.3);
    });
  }

  it("consensus prefers the highest confidence tier", () => {
    expect(consensusBpm([
      { method: "a", bpm: 128, confidence: 0.96 },
      { method: "b", bpm: 64, confidence: 0.5 },
    ])[0]).toBe(128);
    expect(consensusBpm([
      { method: "a", bpm: 128, confidence: 0.6 },
      { method: "b", bpm: 130, confidence: 0.62 },
    ])[0]).toBe(129);
    expect(consensusBpm([{ method: "a", bpm: null, confidence: 0 }])).toEqual([null, 0]);
  });

  it("refuses short audio", () => {
    const est = analyzeBpm(new Float32Array(1000), 22050);
    expect(Object.values(est).every((e) => e.bpm === null)).toBe(true);
  });
});

describe("Key detection", () => {
  const sr = 22050;
  it("C major triad -> C", () => {
    const k = new KeyDetector(sr);
    expect(k.detect(chord([48, 52, 55, 60, 64, 67], 1, sr)).key).toBe("C");
  });
  it("A minor triad -> Am", () => {
    const k = new KeyDetector(sr);
    expect(k.detect(chord([45, 48, 52, 57, 60, 64], 1, sr)).key).toBe("Am");
  });
  it("hue follows the circle of fifths", () => {
    expect(keyHue("C")).toBe(0);
    expect(keyHue("G")).toBeCloseTo(1 / 12);
    expect(keyHue("Am")).toBeCloseTo(3 / 12);
    expect(codeToKey(keyToCode("F#m"))).toBe("F#m");
  });
});

describe("AnalysisEngine", () => {
  it("detects kicks, locks the BPM and keeps the beat clock in time", () => {
    const sr = 44100;
    const bpm = 126;
    const y = drumLoop(bpm, 16, sr);
    const engine = new AnalysisEngine({ sampleRate: sr });
    const block = 128;
    const t0 = performance.now();
    for (let i = 0; i < y.length; i += block) engine.push(y.subarray(i, i + block));
    const ms = performance.now() - t0;
    const e = engine.eventCounts;
    const expectedBeats = (16 * bpm) / 60;
    expect(e[EVENT_INDEX.kick]).toBeGreaterThan(expectedBeats * 0.8);
    expect(e[EVENT_INDEX.kick]).toBeLessThan(expectedBeats * 1.2);
    expect(e[EVENT_INDEX.snare]).toBeGreaterThan(expectedBeats * 0.3);
    expect(Math.abs(engine.signals[SIGNAL_INDEX.bpm] - bpm)).toBeLessThan(2.5);
    expect(e[EVENT_INDEX.beat]).toBeGreaterThan(expectedBeats * 0.85);
    expect(e[EVENT_INDEX.beat]).toBeLessThan(expectedBeats * 1.15);
    expect(e[EVENT_INDEX.bar]).toBeGreaterThan(expectedBeats / 4 - 3);
    for (let i = 0; i < SIGNAL_COUNT; i++) expect(Number.isFinite(engine.signals[i])).toBe(true);
    // Real-time factor (logged for the report): 16 s of 44.1 kHz audio.
    process.stdout.write(`[perf] engine: ${ms.toFixed(0)} ms for 16 s of audio => ${((ms / 16000) * 100).toFixed(2)} % of one core\n`);
    expect(ms).toBeLessThan(16000 * 0.15);
  });

  it("stays quiet on silence", () => {
    const engine = new AnalysisEngine({ sampleRate: 44100 });
    engine.push(new Float32Array(44100 * 3));
    expect(engine.eventCounts[EVENT_INDEX.kick]).toBe(0);
    expect(engine.eventCounts[EVENT_INDEX.onset]).toBe(0);
    expect(engine.signals[SIGNAL_INDEX.bass_energy]).toBe(0);
  });
});

describe("Animation model", () => {
  it("maps ranges with curves and clamps", () => {
    const m = { ...defaultMapping("bass_energy", "video.wobble"), inMin: 0.2, inMax: 0.6, outMin: 0.1, outMax: 0.9 };
    expect(mapValue(m, 0)).toBeCloseTo(0.1);
    expect(mapValue(m, 0.4)).toBeCloseTo(0.5);
    expect(mapValue(m, 5)).toBeCloseTo(0.9);
    expect(mapValue({ ...m, curve: "invert" }, 0.2)).toBeCloseTo(0.9);
  });

  it("runs mappings with smoothing and pulses on events", () => {
    const model: AnimationModel = {
      version: 1,
      id: "t",
      name: "t",
      base: {},
      mappings: [{ ...defaultMapping("bass_energy", "video.wobble"), inMin: 0, inMax: 1, outMin: 0, outMax: 1, attackMs: 0, releaseMs: 100 }],
      pulses: [{ ...defaultPulse("beat", "video.zoom"), outMax: 0.5, durationMs: 100 }],
    };
    const run = new ModelRunner(model, () => 0.5);
    const sig = new Float32Array(SIGNAL_COUNT);
    const ev = new Uint32Array(EVENT_COUNT);
    sig[SIGNAL_INDEX.bass_energy] = 0.8;
    run.update(sig, ev, 0);
    expect(run.values["video.wobble"]).toBeCloseTo(0.8);
    sig[SIGNAL_INDEX.bass_energy] = 0;
    run.update(sig, ev, 100);
    expect(run.values["video.wobble"]).toBeCloseTo(0.8 * Math.exp(-1), 3);
    ev[EVENT_INDEX.beat] = 1;
    run.update(sig, ev, 116);
    run.update(sig, ev, 166);
    expect(run.values["video.zoom"]).toBeCloseTo(0.5, 1);
    run.update(sig, ev, 300);
    expect(run.values["video.zoom"]).toBe(0);
    expect(run.values["video.brightness"]).toBe(1);
  });

  it("ships valid presets that round-trip through JSON", () => {
    expect(PRESETS.length).toBeGreaterThanOrEqual(5);
    for (const p of PRESETS) {
      const back = parseModel(JSON.parse(JSON.stringify(p)));
      expect(back.mappings.length).toBe(p.mappings.length);
      expect(back.pulses.length).toBe(p.pulses.length);
      const run = new ModelRunner(back);
      run.update(new Float32Array(SIGNAL_COUNT), new Uint32Array(EVENT_COUNT), 0);
    }
    expect(() => parseModel({ nope: 1 })).toThrow();
  });
});

describe("Outputs", () => {
  it("DDP packets round-trip with PUSH on the last", () => {
    const rgb = Uint8Array.from({ length: 300 * 3 * 2 }, (_, i) => i % 256);
    const packets = encodeDdpFrame(rgb, 3);
    expect(packets.length).toBe(2);
    const a = decodeDdpPacket(packets[0]);
    const b = decodeDdpPacket(packets[1]);
    expect(a.push).toBe(false);
    expect(b.push).toBe(true);
    expect(b.offset).toBe(1440);
    expect([...a.data, ...b.data]).toEqual([...rgb]);
  });

  it("MIDI CC only sends changes", () => {
    const s = new MidiCcSender(1000);
    expect(s.collect({ "midi.0.5": 0.5, "video.zoom": 1 }, 0)).toEqual([[0xb0, 5, 64]]);
    expect(s.collect({ "midi.0.5": 0.5 }, 10)).toEqual([]);
    expect(s.collect({ "midi.1.5": 1 }, 20)).toEqual([[0xb1, 5, 127]]);
  });

  it("builds the SRT / RTMP ffmpeg command lines", () => {
    const srt = buildFfmpegArgs({ kind: "srt", url: srtUrl("127.0.0.1", 9000, 80) }, { video: "rgba", width: 1920, height: 1080, fps: 60 }, "h264_nvenc");
    const s = srt.join(" ");
    expect(s).toContain("-c:v h264_nvenc");
    expect(s).toContain("-b:v 8000k");
    expect(s).toContain("-g 60");
    expect(s).toContain("-bf 0");
    expect(s).toContain("-f mpegts");
    expect(s).toContain("latency=80000");
    const rtmp = buildFfmpegArgs({ kind: "rtmp", url: "rtmps://live.example/app/key" }, { video: "h264", width: 1920, height: 1080, fps: 60, audio: { sampleRate: 48000, channels: 2 } }).join(" ");
    expect(rtmp).toContain("-c:v copy");
    expect(rtmp).toContain("-c:a aac");
    expect(rtmp).toContain("-f flv");
    expect(pickEncoder(" V....D h264_amf  AMD AMF H.264 Encoder\n V....D libx264")).toBe("h264_amf");
    expect(pickEncoder("nothing")).toBe("libx264");
  });
});

describe("Shared memory", () => {
  it("AudioRing wraps and reports overruns", () => {
    const ring = AudioRing.create(16, false);
    ring.write(Float32Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
    const out = new Float32Array(6);
    expect(ring.read(out)).toBe(6);
    ring.write(Float32Array.from([11, 12, 13, 14, 15, 16, 17, 18]));
    const all = new Float32Array(16);
    const n = ring.read(all);
    expect([...all.subarray(0, n)]).toEqual([7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
    ring.write(new Float32Array(20).subarray(0, 15));
    ring.write(new Float32Array(5));
    expect(ring.overruns).toBe(1);
  });

  it("SignalBlock publishes consistent frames", () => {
    const b = SignalBlock.create(false);
    const sig = new Float32Array(SIGNAL_COUNT).fill(0.25);
    const ev = new Uint32Array(EVENT_COUNT).fill(3);
    b.publish(sig, ev, keyToCode("Dm"));
    const so = new Float32Array(SIGNAL_COUNT);
    const eo = new Uint32Array(EVENT_COUNT);
    const r = b.read(so, eo);
    expect(r.seq).toBe(1);
    expect(codeToKey(r.keyCode)).toBe("Dm");
    expect(so[3]).toBe(0.25);
    expect(eo[2]).toBe(3);
  });
});
