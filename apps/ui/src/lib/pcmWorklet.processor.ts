declare const sampleRate: number;
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
  abstract process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>,
  ): boolean;
}
declare function registerProcessor(
  name: string,
  processorCtor: new () => AudioWorkletProcessor,
): void;

class Pcm16DownsamplerProcessor extends AudioWorkletProcessor {
  private readonly ratio = sampleRate / 16000;
  private pos = 0;
  private buf = new Int16Array(1600);
  private offset = 0;

  process(inputs: Float32Array[][]): boolean {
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
