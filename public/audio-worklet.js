// Captured source only. No oscillator, microphone or local monitoring.
class PrismPCM extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Int16Array(1920);
    this.offset = 0;
    this.pending = 0;
    this.port.onmessage = () => {
      this.pending = Math.max(0, this.pending - 1);
    };
  }
  process(inputs) {
    const channels = inputs[0];
    if (!channels?.[0]) return true;
    for (let i = 0; i < channels[0].length; i++) {
      for (let channel = 0; channel < 2; channel++) {
        const value = Math.max(
          -1,
          Math.min(1, (channels[channel] || channels[0])[i]),
        );
        this.samples[this.offset++] = Math.round(
          value * (value < 0 ? 32768 : 32767),
        );
      }
      if (this.offset === 1920) {
        if (this.pending < 2) {
          const buffer = this.samples.buffer;
          this.port.postMessage(buffer, [buffer]);
          this.samples = new Int16Array(1920);
          this.pending++;
        }
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor("prism-pcm", PrismPCM);
