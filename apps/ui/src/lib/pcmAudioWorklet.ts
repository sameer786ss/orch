const WORKLET_CODE = `
class Pcm16DownsamplerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.pos = 0;
    this.buf = new Int16Array(1600);
    this.offset = 0;
  }
  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input || input.length === 0) return true;
    while (this.pos < input.length) {
      const idx = Math.floor(this.pos);
      const frac = this.pos - idx;
      const s0 = input[idx] || 0;
      const s1 = input[Math.min(idx + 1, input.length - 1)] || s0;
      const sample = Math.max(-1, Math.min(1, s0 + (s1 - s0) * frac));
      this.buf[this.offset++] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
      if (this.offset >= this.buf.length) {
        const out = this.buf.buffer;
        this.port.postMessage(out, [out]);
        this.buf = new Int16Array(1600);
        this.offset = 0;
      }
      this.pos += this.ratio;
    }
    this.pos -= input.length;
    return true;
  }
}
registerProcessor("orch-pcm16-downsampler", Pcm16DownsamplerProcessor);
`;

export interface PcmCaptureHandle {
  stop(): Promise<void>;
}

export async function startPcm16Capture(
  onChunk: (pcm16: ArrayBuffer) => void,
): Promise<PcmCaptureHandle> {
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === "undefined") {
    throw new Error("Live voice dictation is not supported in this browser.");
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });
  const ctx = new AudioContext();
  const blobUrl = URL.createObjectURL(
    new Blob([WORKLET_CODE], { type: "application/javascript" }),
  );
  try {
    await ctx.audioWorklet.addModule(blobUrl);
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
  const source = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, "orch-pcm16-downsampler");
  const silentGain = ctx.createGain();
  silentGain.gain.value = 0;
  node.port.onmessage = (ev: MessageEvent<ArrayBuffer>) => {
    if (ev.data instanceof ArrayBuffer && ev.data.byteLength > 0) {
      onChunk(ev.data);
    }
  };
  source.connect(node);
  node.connect(silentGain);
  silentGain.connect(ctx.destination);
  if (ctx.state === "suspended") {
    await ctx.resume();
  }
  let stopped = false;
  return {
    async stop() {
      if (stopped) return;
      stopped = true;
      node.port.onmessage = null;
      try {
        source.disconnect();
        node.disconnect();
        silentGain.disconnect();
      } catch {
      }
      for (const track of stream.getTracks()) track.stop();
      await ctx.close().catch(() => {});
    },
  };
}
