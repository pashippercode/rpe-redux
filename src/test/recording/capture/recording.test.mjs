/**
 * Recording unit coverage: timeline sampling, audio scheduling, PCM framing, and
 * the snapshot captured when an export starts.
 *
 * The desktop encoder itself is covered by the packaged application smoke run;
 * these checks keep the pure calculations independent of WebView and FFmpeg.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  captureRecordingAudio,
  mixRecordingAudio,
  recordingSampleCount,
} from "../../../frontend/screens/editor/workspace/recording/recordingAudio.ts";
import { recordingPcmChunks } from "../../../frontend/screens/editor/workspace/recording/recordingPcm.ts";
import {
  captureRecording,
  shouldUseWebCodecsVideo,
} from "../../../frontend/screens/editor/workspace/recording/recordingJob.ts";
import {
  formatRecordingTime,
  parseRecordingTime,
} from "../../../frontend/screens/editor/workspace/recording/recordingTime.ts";
import { RecordingTimeline } from "../../../frontend/screens/editor/workspace/recording/recordingTimeline.ts";
import {
  candidateRecordingH264Codecs,
  createRecordingVideoEncoder,
  encodeAnnexBNalUnits,
  H264AccessUnitNormalizer,
  parseAnnexBNalUnits,
  parseAvcC,
  selectRecordingVideoConfig,
} from "../../../frontend/screens/editor/workspace/recording/recordingVideoEncoder.ts";
import { recordingError } from "../../../frontend/screens/editor/workspace/recording/recordingErrors.ts";
import { t } from "../../../i18n/index.ts";

test("samples the selected song interval against the chart offset", () => {
  const timeline = new RecordingTimeline({ start: 1, end: 2, fps: 30, chartOffsetMs: 250 });
  assert.equal(timeline.frameCount, 30);
  assert.deepEqual(timeline.frame(0), {
    index: 0,
    songSeconds: 1,
    chartSeconds: 0.75,
    timestampUs: 0,
  });
  assert.equal(timeline.frame(29).songSeconds, 1 + 29 / 30);
  assert.equal(timeline.frame(29).timestampUs, 966667);
  assert.throws(() => timeline.frame(30), RangeError);
});

const FHD60 = { width: 1920, height: 1080, fps: 60, bitrateMbps: 12 };
const H264_CFG = { codec: "avc1.64002a", width: 1920, height: 1080, avc: { format: "annexb" } };
const SAMPLE_SPS = Uint8Array.from([0x67, 0x64, 0x00, 0x2a, 0xac]);
const SAMPLE_PPS = Uint8Array.from([0x68, 0xee, 0x3c, 0x80]);
const SAMPLE_IDR = Uint8Array.from([0x65, 0x88, 0x84]);
const SAMPLE_DELTA = Uint8Array.from([0x41, 0x9a, 0x11]);
const SAMPLE_AUD = Uint8Array.from([0x09, 0x10]);
const nalTypes = (bytes) => parseAnnexBNalUnits(bytes)?.map((nal) => nal[0] & 0x1f);

test("scales song time per output frame while keeping the frame rate", () => {
  const fast = new RecordingTimeline({ start: 1, end: 3, fps: 30, chartOffsetMs: 250, speed: 2 });
  assert.equal(fast.frameCount, 30);
  assert.equal(fast.frameCount / fast.options.fps, 1);
  assert.equal(fast.frame(1).songSeconds, 1 + 2 / 30);
  assert.ok(Math.abs(fast.frame(1).chartSeconds - (1 + 2 / 30 - 0.25)) < 1e-12);
  assert.equal(fast.frame(1).timestampUs, 33333);

  const slow = new RecordingTimeline({ start: 0, end: 2, fps: 30, chartOffsetMs: 0, speed: 0.5 });
  assert.equal(slow.frameCount, 120);
  assert.equal(slow.frameCount / slow.options.fps, 4);
  assert.equal(slow.frame(1).songSeconds, 0.5 / 30);
  assert.equal(slow.frame(119).timestampUs, 3966667);
});

test("audio covers the source span shortened by the playback speed", () => {
  const normal = new RecordingTimeline({ start: 0, end: 12, fps: 30, chartOffsetMs: 0 });
  assert.equal(normal.frameCount, 360);
  assert.equal(recordingSampleCount(normal), 576000);

  const fast = new RecordingTimeline({ start: 0, end: 12, fps: 30, chartOffsetMs: 0, speed: 2 });
  assert.equal(fast.frameCount, 180);
  assert.equal(recordingSampleCount(fast), recordingSampleCount(normal));

  const slow = new RecordingTimeline({ start: 0, end: 12, fps: 30, chartOffsetMs: 0, speed: 0.5 });
  assert.equal(slow.frameCount, 720);
  assert.equal(recordingSampleCount(slow), recordingSampleCount(normal));
});

test("uses a half-open interval and avoids accumulated timestamp rounding", () => {
  const timeline = new RecordingTimeline({ start: 0, end: 60.01, fps: 60, chartOffsetMs: -100 });
  assert.equal(timeline.frameCount, 3601);
  assert.equal(timeline.frame(3600).timestampUs, 60_000_000);
  assert.equal(timeline.frame(0).chartSeconds, 0.1);
  const fractional = new RecordingTimeline({ start: 0, end: 0.001, fps: 60, chartOffsetMs: 0 });
  assert.equal(fractional.frameCount, 1);
});

test("rejects invalid recording intervals, frame rates, and speeds", () => {
  for (const options of [
    { start: -1, end: 1, fps: 60, chartOffsetMs: 0 },
    { start: 1, end: 1, fps: 60, chartOffsetMs: 0 },
    { start: 0, end: 1, fps: 29.97, chartOffsetMs: 0 },
    { start: 0, end: 1, fps: 60, chartOffsetMs: NaN },
    { start: 0, end: 1, fps: 60, chartOffsetMs: 0, speed: 0.49 },
    { start: 0, end: 1, fps: 60, chartOffsetMs: 0, speed: 4.01 },
    { start: 0, end: 1, fps: 60, chartOffsetMs: 0, speed: 0 },
    { start: 0, end: 1, fps: 60, chartOffsetMs: 0, speed: Number.NaN },
    { start: 0, end: 1, fps: 60, chartOffsetMs: 0, speed: Number.POSITIVE_INFINITY },
  ]) {
    assert.throws(() => new RecordingTimeline(options), RangeError);
  }
});

test("tolerates floating-point roundoff without losing a real trailing frame", () => {
  const exact = new RecordingTimeline({ start: 0, end: 0.14, fps: 100, chartOffsetMs: 0 });
  const after = new RecordingTimeline({ start: 0, end: 0.1400000001, fps: 100, chartOffsetMs: 0 });
  assert.equal(exact.frameCount, 14);
  assert.equal(after.frameCount, 15);
});

test("formats and parses recording range song times", () => {
  assert.equal(formatRecordingTime(0), "0:00.000");
  assert.equal(formatRecordingTime(83.456), "1:23.456");
  assert.equal(formatRecordingTime(3723.5), "1:02:03.500");
  assert.equal(parseRecordingTime("83.456"), 83.456);
  assert.equal(parseRecordingTime("1:23.456"), 83.456);
  assert.equal(parseRecordingTime("1:02:03.500"), 3723.5);
  assert.equal(parseRecordingTime("0:00"), 0);
  for (const value of ["", "abc", "-1", "1:-2", "1:2:3:4", "1.5:02"]) {
    assert.equal(parseRecordingTime(value), null, value);
  }
});

test("missing WebCodecs leaves the PNG fallback in charge", async () => {
  assert.equal(await selectRecordingVideoConfig(FHD60), null);
});

test("renderer requests variable bitrate control from WebCodecs", async () => {
  const previous = globalThis.VideoEncoder;
  const configs = [];
  globalThis.VideoEncoder = {
    isConfigSupported: async (config) => {
      configs.push(config);
      return { supported: true, config };
    },
  };
  try {
    const config = await selectRecordingVideoConfig(FHD60);
    assert.equal(config?.bitrateMode, "variable");
    assert.equal(config?.codec, "avc1.64002a");
    assert.equal(config?.avc?.format, "annexb");
    assert.equal(configs[0]?.codec, "avc1.64002a");
    assert.equal(configs[0]?.bitrate, 12_000_000);
    assert.equal(configs[0]?.bitrateMode, "variable");
  } finally {
    globalThis.VideoEncoder = previous;
  }
});

test("derives the lowest compliant H.264 level for geometry, fps, and bitrate", () => {
  const cases = [
    [{ width: 960, height: 540, fps: 30, bitrateMbps: 8 }, "avc1.64001f"],
    [{ width: 1280, height: 720, fps: 30, bitrateMbps: 3 }, "avc1.64001f"],
    [{ width: 1920, height: 1080, fps: 30, bitrateMbps: 6 }, "avc1.640028"],
    [{ width: 1920, height: 1080, fps: 60, bitrateMbps: 80 }, "avc1.640032"],
    [{ width: 2560, height: 1440, fps: 60, bitrateMbps: 22 }, "avc1.640033"],
    [{ width: 3840, height: 2160, fps: 60, bitrateMbps: 50 }, "avc1.640034"],
  ];
  for (const [opts, expected] of cases) {
    assert.equal(candidateRecordingH264Codecs(opts)[0], expected);
  }
  const fullHd60 = candidateRecordingH264Codecs({
    width: 1920,
    height: 1080,
    fps: 60,
    bitrateMbps: 12,
  });
  assert.equal(fullHd60[0], "avc1.64002a");
  assert.ok(fullHd60.indexOf("avc1.64002a") < fullHd60.indexOf("avc1.4d002a"));
  assert.deepEqual(
    candidateRecordingH264Codecs({ width: 3840, height: 2160, fps: 120, bitrateMbps: 100 }),
    [],
  );
});

test("rejects WebCodecs candidates that drop or override avc.format annexb", async () => {
  const previous = globalThis.VideoEncoder;
  try {
    // First candidate drops `avc`, second downgrades to `avc`, third confirms `annexb`.
    let calls = 0;
    globalThis.VideoEncoder = {
      isConfigSupported: async (config) => {
        calls += 1;
        if (calls === 1) {
          const { avc: _dropped, ...withoutAvc } = config;
          return { supported: true, config: withoutAvc };
        }
        if (calls === 2) {
          return { supported: true, config: { ...config, avc: { format: "avc" } } };
        }
        return { supported: true, config };
      },
    };
    const picked = await selectRecordingVideoConfig(FHD60);
    assert.equal(calls, 3);
    assert.equal(picked?.codec, "avc1.640033");
    assert.equal(picked?.avc?.format, "annexb");

    // When every candidate drops `avc`, fall back to PNG (`null`).
    globalThis.VideoEncoder = {
      isConfigSupported: async ({ avc: _dropped, ...withoutAvc }) => ({
        supported: true,
        config: withoutAvc,
      }),
    };
    assert.equal(await selectRecordingVideoConfig(FHD60), null);
  } finally {
    globalThis.VideoEncoder = previous;
  }
});

/** Build a valid minimal ISO 14496-15 `avcC` record for H.264 unit tests. */
function buildAvcC(sps, pps, lengthSize = 4) {
  const record = new Uint8Array(11 + sps.length + pps.length);
  record[0] = 1;
  record[1] = sps[1] ?? 0x64;
  record[2] = sps[2] ?? 0x00;
  record[3] = sps[3] ?? 0x2a;
  record[4] = 0xfc | (lengthSize - 1);
  record[5] = 0xe1;
  record[6] = (sps.length >> 8) & 0xff;
  record[7] = sps.length & 0xff;
  record.set(sps, 8);
  const ppsOffset = 8 + sps.length;
  record[ppsOffset] = 1;
  record[ppsOffset + 1] = (pps.length >> 8) & 0xff;
  record[ppsOffset + 2] = pps.length & 0xff;
  record.set(pps, ppsOffset + 3);
  return record;
}

/** Prefix each NAL unit with a 4-byte big-endian AVCC length header. */
function encodeAvcc(units) {
  let total = 0;
  for (const unit of units) {
    total += 4 + unit.length;
  }
  const output = new Uint8Array(total);
  let offset = 0;
  for (const unit of units) {
    output[offset] = (unit.length >>> 24) & 0xff;
    output[offset + 1] = (unit.length >>> 16) & 0xff;
    output[offset + 2] = (unit.length >>> 8) & 0xff;
    output[offset + 3] = unit.length & 0xff;
    output.set(unit, offset + 4);
    offset += 4 + unit.length;
  }
  return output;
}

test("normalizes AVCC + avcC description into Annex B and injects SPS/PPS on keyframes", () => {
  const avcC = buildAvcC(SAMPLE_SPS, SAMPLE_PPS, 4);
  const parsed = parseAvcC(avcC);
  assert.equal(parsed?.lengthSize, 4);
  assert.deepEqual(parsed?.sps[0], SAMPLE_SPS);
  assert.deepEqual(parsed?.pps[0], SAMPLE_PPS);

  // 260-byte IDR has AVCC length `00 00 01 04`, colliding with a 3-byte start code.
  const idr = new Uint8Array(260).fill(0xaa);
  idr[0] = 0x65;
  const normalizer = new H264AccessUnitNormalizer();
  const frame0 = normalizer.push(encodeAvcc([idr]), "key", 0, {
    decoderConfig: { codec: "avc1.64002a", description: avcC },
  });
  assert.deepEqual(nalTypes(frame0), [7, 8, 5]);
  assert.equal(parseAnnexBNalUnits(frame0)?.[2].length, 260);
  assert.deepEqual(nalTypes(normalizer.push(encodeAvcc([SAMPLE_DELTA]), "delta", 16_667)), [1]);
  assert.deepEqual(
    nalTypes(normalizer.push(encodeAvcc([SAMPLE_AUD, idr]), "key", 33_333)),
    [9, 7, 8, 5],
  );
  assert.equal(normalizer.frameCount, 3);
});

test("coalesces standalone parameter-set chunks onto the next VCL frame", () => {
  const normalizer = new H264AccessUnitNormalizer();
  assert.equal(normalizer.push(encodeAnnexBNalUnits([SAMPLE_SPS, SAMPLE_PPS]), "key", 0), null);
  assert.equal(normalizer.hasPendingPrefix, true);
  const emitted = normalizer.push(encodeAnnexBNalUnits([SAMPLE_IDR]), "key", 0);
  assert.equal(normalizer.hasPendingPrefix, false);
  assert.equal(normalizer.frameCount, 1);
  assert.deepEqual(nalTypes(emitted), [7, 8, 5]);
});

/** Wrap an Annex B payload as a WebCodecs-shaped encoded chunk. */
const makeChunk = (payload, timestamp, type = "key") => ({
  type,
  timestamp,
  byteLength: payload.byteLength,
  copyTo: (target) => target.set(payload),
});

/** Build a minimal configurable `VideoEncoder` test double. */
function makeEncoderClass(hooks = {}) {
  return class {
    encodeQueueSize = hooks.queueSize ?? 0;
    state = "unconfigured";
    constructor(callbacks) {
      this._callbacks = callbacks;
      hooks.onConstruct?.(callbacks);
    }
    configure() {
      hooks.configure?.(this);
      this.state = "configured";
    }
    encode(frame, options) {
      hooks.encode?.(frame, options, this._callbacks);
    }
    flush() {
      return hooks.flush ? hooks.flush() : Promise.resolve();
    }
    close() {
      hooks.close?.();
      this.state = "closed";
    }
  };
}

/** Run `body` with temporary global `VideoEncoder` and `VideoFrame` test doubles. */
async function withMockWebCodecs(hooks, body, onFrame) {
  const [prevEnc, prevFrame] = [globalThis.VideoEncoder, globalThis.VideoFrame];
  globalThis.VideoFrame = class {
    constructor(_canvas, init) {
      this.timestamp = init.timestamp;
      this.duration = init.duration;
      onFrame?.(init);
    }
    close() {}
  };
  globalThis.VideoEncoder = makeEncoderClass(hooks);
  try {
    await body();
  } finally {
    globalThis.VideoEncoder = prevEnc;
    globalThis.VideoFrame = prevFrame;
  }
}

/** Build a minimal editor runtime fixture for `captureRecording` tests. */
function makeRecordingRuntime(chart, hitSounds, hitEffectScale = 1.25) {
  return {
    session: { chart },
    audio: { buffer: { duration: 5 } },
    preview: {
      noteSize: 1,
      hitEffectScale,
      lineScale: 1,
      backgroundAlpha: 1,
      backgroundBrightness: 1,
      backgroundBlur: 0,
      defaultLineColor: [255, 255, 255],
      defaultParticleColor: [255, 255, 255],
    },
    providers: {
      preview: {
        skin: { cloneForRecording: () => ({ dispose() {} }) },
        images: { generation: 1, records: new Map(), backgroundName: "" },
        hitSounds,
      },
    },
  };
}

test("rejects empty chunks, missing parameter sets, out-of-order frames, and silent frame drops", async () => {
  assert.throws(
    () => new H264AccessUnitNormalizer().push(new Uint8Array(0), "key", 0),
    /recording_invalid_frame:empty_chunk/,
  );
  assert.throws(
    () => new H264AccessUnitNormalizer().push(encodeAnnexBNalUnits([SAMPLE_IDR]), "key", 0),
    /recording_invalid_frame:missing_parameter_sets/,
  );
  const orderNormalizer = new H264AccessUnitNormalizer();
  orderNormalizer.push(encodeAnnexBNalUnits([SAMPLE_SPS, SAMPLE_PPS, SAMPLE_IDR]), "key", 16_667);
  assert.throws(
    () => orderNormalizer.push(encodeAnnexBNalUnits([SAMPLE_DELTA]), "delta", 0),
    /recording_encoder_failed:out_of_order_frame/,
  );

  const recordedFrames = [];
  const written = [];
  await withMockWebCodecs(
    {
      encode(frame, options, { output }) {
        if (recordedFrames.length === 2) {
          return;
        }
        const payload = options?.keyFrame
          ? encodeAnnexBNalUnits([SAMPLE_SPS, SAMPLE_PPS, SAMPLE_IDR])
          : encodeAnnexBNalUnits([SAMPLE_DELTA]);
        output(makeChunk(payload, frame.timestamp, options?.keyFrame ? "key" : "delta"));
      },
    },
    async () => {
      const encoder = createRecordingVideoEncoder(H264_CFG, 60, async (c) => {
        written.push(c);
      });
      for (const index of [0, 1, 2]) {
        await encoder.encode({}, index);
      }
      assert.equal(
        recordedFrames[0].timestamp + recordedFrames[0].duration,
        recordedFrames[1].timestamp,
      );
      assert.equal(
        recordedFrames[1].timestamp + recordedFrames[1].duration,
        recordedFrames[2].timestamp,
      );
      await assert.rejects(() => encoder.finish(), /recording_incomplete_frames/);
      assert.equal(written.length, 2);
    },
    (init) => recordedFrames.push(init),
  );
});

test("aborts backpressure waits immediately when the recording signal is cancelled", async () => {
  await withMockWebCodecs({ queueSize: 12 }, async () => {
    const encoder = createRecordingVideoEncoder(H264_CFG, 60, async () => {});
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 5);
    await assert.rejects(
      () => encoder.encode({}, 0, abort.signal),
      (error) => error instanceof DOMException && error.name === "AbortError",
    );
    encoder.dispose();
  });
});

test("bypasses WebCodecs for transcoding, audio-only, and bounded VBR 2x outputs", () => {
  for (const format of ["mp4", "mkv", "mov"]) {
    assert.equal(shouldUseWebCodecsVideo({ format, videoRateControl: "standard" }), true, format);
    assert.equal(shouldUseWebCodecsVideo({ format, videoRateControl: "vbr2" }), false, format);
  }
  for (const format of ["webm", "gif", "apng", "webp", "mp3", "flac", "wav", "ogg"]) {
    assert.equal(shouldUseWebCodecsVideo({ format, videoRateControl: "standard" }), false, format);
  }
});

test("keeps hit sound tails continuous across a ten-second chunk boundary", async () => {
  const contexts = [];
  const previous = globalThis.OfflineAudioContext;
  globalThis.OfflineAudioContext = class {
    constructor(channels, length, sampleRate) {
      this.length = length;
      this.starts = [];
      this.destination = {};
      assert.equal(channels, 2);
      assert.equal(sampleRate, 48000);
      contexts.push(this);
    }
    createBufferSource() {
      const owner = this;
      return {
        buffer: null,
        connect(gain) {
          return gain;
        },
        start(when, offset) {
          owner.starts.push({ buffer: this.buffer, when, offset });
        },
      };
    }
    createGain() {
      return { gain: { value: 0 }, connect() {} };
    }
    async startRendering() {
      return { length: this.length };
    }
  };
  try {
    const music = { duration: 20 };
    const sound = { duration: 1 };
    const hits = {
      offsets: {},
      generation: 1,
      soundPolicy: { enabled: true, limit: 5 },
      soundVolumes: { tap: 0.5, drag: 0.5, flick: 0.5, custom: 0.5 },
      transport: { volume: 1 },
      loadSound: async () => sound,
    };
    const chart = {
      META: { offset: 0 },
      judgeLineList: [{ notes: [{ type: 1, startTime: [9, 8, 10] }] }],
    };
    const tempo = { seconds: ([whole, numerator, denominator]) => whole + numerator / denominator };
    const timeline = new RecordingTimeline({ start: 0, end: 12, fps: 30, chartOffsetMs: 0 });
    const chunks = [];
    const signal = new AbortController().signal;
    const snapshot = await captureRecordingAudio(
      timeline,
      chart,
      tempo,
      music,
      hits,
      signal,
      0.2,
      0.25,
    );
    assert.equal(snapshot.musicVolume, 0.2);
    assert.equal(snapshot.triggers[0].volume, 0.125);
    hits.soundVolumes.tap = 0;
    for await (const chunk of mixRecordingAudio(timeline, snapshot, signal)) {
      chunks.push(chunk);
    }
    assert.deepEqual(
      chunks.map((chunk) => chunk.length),
      [480000, 96000],
    );
    assert.equal(recordingSampleCount(timeline), 576000);
    assert.deepEqual(contexts[0].starts[0], { buffer: music, when: 0, offset: 0 });
    assert.deepEqual(contexts[1].starts[0], { buffer: music, when: 0, offset: 10 });
    assert.equal(contexts[0].starts[1].when, 9.8);
    assert.equal(contexts[1].starts[1].when, 0);
    assert.ok(Math.abs(contexts[1].starts[1].offset - 0.2) < 1e-9);
  } finally {
    globalThis.OfflineAudioContext = previous;
  }
});

test("interleaves stereo PCM samples across bounded chunks", () => {
  const channels = [Float32Array.from([0.25, -0.5, 1]), Float32Array.from([-1, 0.5, 0])];
  const chunks = [
    ...recordingPcmChunks(
      { length: 3, numberOfChannels: 2, getChannelData: (i) => channels[i] },
      2,
    ),
  ];
  assert.deepEqual(
    chunks.map((chunk) => chunk.length),
    [16, 8],
  );
  const values = chunks.flatMap((chunk) => {
    const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    return Array.from({ length: chunk.length / 4 }, (_, i) => view.getFloat32(i * 4, true));
  });
  assert.deepEqual(values, [0.25, -1, -0.5, 0.5, 1, 0]);
});

test("duplicates mono PCM and rejects invalid channel data", () => {
  const mono = Float32Array.from([0.5]);
  const [chunk] = recordingPcmChunks({
    length: 1,
    numberOfChannels: 1,
    getChannelData: () => mono,
  });
  assert.equal(new DataView(chunk.buffer).getFloat32(4, true), 0.5);
  assert.throws(
    () => [...recordingPcmChunks({ length: 2, numberOfChannels: 1, getChannelData: () => mono })],
    RangeError,
  );
});

test("captures chart, appearance, and sound settings at the request", async () => {
  const chart = JSON.parse(
    readFileSync(new URL("../../fixtures/smoke.json", import.meta.url), "utf8"),
  );
  const oldName = chart.META.name;
  const sounds = {
    offsets: {},
    generation: 1,
    soundPolicy: { enabled: false, limit: 1 },
    soundVolumes: { tap: 1, drag: 1, flick: 1, custom: 1 },
    transport: { volume: 1 },
    loadSound: async () => null,
  };
  const runtime = makeRecordingRuntime(chart, sounds, 1.25);
  const snapshot = captureRecording(
    runtime,
    {
      width: 1280,
      height: 720,
      fps: 30,
      speed: 1,
      videoBitrate: 12,
      musicVolume: 0.4,
      effectsVolume: 0.5,
      start: 0,
      end: 1,
    },
    new AbortController().signal,
  );
  chart.META.name = "Changed";
  runtime.preview.defaultLineColor[0] = 0;
  runtime.preview.hitEffectScale = 2;
  sounds.transport.volume = 0;
  const [images, audio] = await snapshot.pending;
  assert.equal((await snapshot.chart).META.name, oldName);
  assert.equal(snapshot.reference.defaultLineColor[0], 255);
  assert.equal(snapshot.reference.hitEffectScale, 1.25);
  assert.equal(audio.musicVolume, 0.4);
  images.dispose();
});

test("normalizes [AUD, SPS, PPS, VCL] order, deduplicates non-VCL prefixes, and handles 3-byte Annex B after avcC", () => {
  const aud2 = Uint8Array.from([0x09, 0x30]);
  const spsOld = Uint8Array.from([0x67, 0x64, 0x00, 0x28, 0xaa]);
  const ppsOld = Uint8Array.from([0x68, 0xee, 0x38, 0x80]);
  const sei = Uint8Array.from([0x06, 0x05, 0x01, 0x80]);

  const missingPps = new H264AccessUnitNormalizer();
  assert.equal(missingPps.push(encodeAnnexBNalUnits([SAMPLE_SPS, SAMPLE_PPS]), "key", 0), null);
  assert.deepEqual(
    nalTypes(missingPps.push(encodeAnnexBNalUnits([SAMPLE_AUD, SAMPLE_SPS, SAMPLE_IDR]), "key", 0)),
    [9, 7, 8, 5],
  );

  const missingSps = new H264AccessUnitNormalizer();
  missingSps.push(encodeAnnexBNalUnits([SAMPLE_SPS, SAMPLE_PPS, SAMPLE_IDR]), "key", 0);
  assert.deepEqual(
    nalTypes(
      missingSps.push(encodeAnnexBNalUnits([SAMPLE_AUD, SAMPLE_PPS, SAMPLE_IDR]), "key", 16_667),
    ),
    [9, 7, 8, 5],
  );

  const dedupe = new H264AccessUnitNormalizer();
  assert.equal(
    dedupe.push(encodeAnnexBNalUnits([SAMPLE_AUD, spsOld, ppsOld, sei]), "key", 0),
    null,
  );
  const merged = parseAnnexBNalUnits(
    dedupe.push(encodeAnnexBNalUnits([aud2, SAMPLE_SPS, SAMPLE_PPS, SAMPLE_IDR]), "key", 0),
  );
  assert.deepEqual(
    merged?.map((nal) => nal[0] & 0x1f),
    [9, 7, 8, 6, 5],
  );
  assert.deepEqual([merged?.[0], merged?.[1], merged?.[2]], [aud2, SAMPLE_SPS, SAMPLE_PPS]);

  const annexB3 = new Uint8Array(361).fill(0x21);
  annexB3.set([0x00, 0x00, 0x01, 0x65], 0);
  const parsed3 = parseAnnexBNalUnits(
    new H264AccessUnitNormalizer().push(annexB3, "key", 0, {
      decoderConfig: { codec: "avc1.64002a", description: buildAvcC(SAMPLE_SPS, SAMPLE_PPS) },
    }),
  );
  assert.deepEqual(
    parsed3?.map((nal) => nal[0] & 0x1f),
    [7, 8, 5],
  );
  assert.equal(parsed3?.[2].length, 358);
});

test("handles configure failure, dispose queue drop, sync flush throw, and finish(signal) abort", async () => {
  const payload = encodeAnnexBNalUnits([SAMPLE_SPS, SAMPLE_PPS, SAMPLE_IDR]);

  let closed = 0;
  await withMockWebCodecs(
    {
      configure: () => {
        throw new Error("unsupported_hardware_config");
      },
      close: () => (closed += 1),
    },
    () => {
      assert.throws(
        () => createRecordingVideoEncoder(H264_CFG, 60, async () => {}),
        /unsupported_hardware_config/,
      );
      assert.equal(closed, 1);
    },
  );

  let callbacks, releaseFirst;
  const written = [];
  await withMockWebCodecs(
    {
      onConstruct: (cbs) => (callbacks = cbs),
      encode: (frame, _opts, { output }) => output(makeChunk(payload, frame.timestamp)),
    },
    async () => {
      const enc = createRecordingVideoEncoder(H264_CFG, 60, async (c) => {
        written.push(c);
        if (written.length === 1) {
          await new Promise((r) => (releaseFirst = r));
        }
      });
      await enc.encode({}, 0);
      await enc.encode({}, 1);
      enc.dispose();
      callbacks.output(makeChunk(payload, 50_000));
      callbacks.error(new Error("late_codec_error"));
      releaseFirst?.();
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(written.length, 1);
    },
  );

  let closedOnFlush = 0;
  await withMockWebCodecs(
    {
      flush: () => {
        throw new Error("sync_flush_failed");
      },
      close: () => (closedOnFlush += 1),
    },
    async () => {
      await assert.rejects(
        () => createRecordingVideoEncoder(H264_CFG, 60, async () => {}).finish(),
        /sync_flush_failed/,
      );
      assert.equal(closedOnFlush, 1);
    },
  );

  let closedOnAbort = 0;
  await withMockWebCodecs(
    { flush: () => new Promise(() => {}), close: () => (closedOnAbort += 1) },
    async () => {
      const abort = new AbortController();
      setTimeout(() => abort.abort(), 5);
      await assert.rejects(
        () => createRecordingVideoEncoder(H264_CFG, 60, async () => {}).finish(abort.signal),
        (err) => err instanceof DOMException && err.name === "AbortError",
      );
      assert.equal(closedOnAbort, 1);
    },
  );
});

test("skips audio capture for silent animations and preserves recording error diagnostics", async () => {
  const chart = JSON.parse(
    readFileSync(new URL("../../fixtures/smoke.json", import.meta.url), "utf8"),
  );
  let loadSoundCalls = 0;
  const runtime = makeRecordingRuntime(
    chart,
    {
      offsets: {},
      generation: 1,
      soundPolicy: { enabled: true, limit: 5 },
      soundVolumes: { tap: 1, drag: 1, flick: 1, custom: 1 },
      transport: { volume: 1 },
      loadSound: async () => {
        loadSoundCalls += 1;
        return null;
      },
    },
    1,
  );
  const baseOpts = {
    width: 640,
    height: 360,
    fps: 30,
    speed: 1,
    videoBitrate: 8,
    videoRateControl: "standard",
    musicVolume: 1,
    effectsVolume: 1,
    start: 0,
    end: 1,
  };
  for (const format of ["gif", "apng", "webp"]) {
    const [images, audio] = await captureRecording(
      runtime,
      { ...baseOpts, format },
      new AbortController().signal,
    ).pending;
    assert.equal(audio, null, format);
    images?.dispose();
  }
  assert.equal(loadSoundCalls, 0);

  const failed = t("editor.recording.encoderFailed");
  const invalid = t("editor.recording.invalid");
  const noEnc = t("editor.recording.noEncoder");
  for (const [msg, expected] of [
    ["recording_invalid_frame:missing_parameter_sets", `${failed} (missing_parameter_sets)`],
    ["recording_incomplete_frames:expected_60_got_59", `${failed} (expected_60_got_59)`],
    ["recording_too_many_frames", failed],
    [
      "recording_encoder_failed:stream 0:0: Invalid argument",
      `${failed} (stream 0:0: Invalid argument)`,
    ],
    ["recording_encoder_start:Access is denied", `${noEnc} (Access is denied)`],
    ["recording_invalid_options", invalid],
  ]) {
    assert.equal(recordingError(new Error(msg)), expected);
  }
  const longErr = recordingError(new Error(`recording_encoder_failed:${"x".repeat(300)}END`));
  assert.ok(longErr.includes("…") && longErr.endsWith("END)"));
});
