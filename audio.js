const musicLevel = 0.34;
const duckedMusicLevel = 0.13;
const voiceLevel = 0.87;

export class WorkoutAudio {
  #context;
  #master;
  #musicGain;
  #voiceGain;
  #buffers;
  #music;
  #voice;
  #musicStart = 0;
  #offset = 0;
  #muted = false;

  async load() {
    if (this.#buffers) return;
    if (!this.#context) {
      this.#context = new (window.AudioContext || window.webkitAudioContext)();
      this.#master = this.#context.createGain();
      this.#musicGain = this.#context.createGain();
      this.#voiceGain = this.#context.createGain();
      this.#master.connect(this.#context.destination);
      this.#musicGain.connect(this.#master);
      this.#voiceGain.connect(this.#master);
      this.#master.gain.value = this.#muted ? 0 : 1;
      this.#musicGain.gain.value = musicLevel;
      this.#voiceGain.gain.value = voiceLevel;
    }
    const names = ["music", "go", "stop", "five", "four", "three", "two", "one"];
    const decoded = await Promise.all(names.map(async (name) => {
      const response = await fetch(new URL(`./audio/${name}.wav`, import.meta.url));
      if (!response.ok) throw new Error(`Unable to load audio: ${name}`);
      return [name, await this.#context.decodeAudioData(await response.arrayBuffer())];
    }));
    this.#buffers = Object.fromEntries(decoded);
  }

  get muted() {
    return this.#muted;
  }

  set muted(muted) {
    this.#muted = muted;
    if (this.#master) this.#master.gain.setTargetAtTime(muted ? 0 : 1, this.#context.currentTime, 0.015);
  }

  start() {
    if (!this.#buffers) return;
    if (this.#context.state !== "running") this.#context.resume().catch(() => {});
    if (this.#music) return;
    const source = this.#context.createBufferSource();
    source.buffer = this.#buffers.music;
    source.loop = true;
    source.connect(this.#musicGain);
    this.#musicStart = this.#context.currentTime;
    source.start(this.#musicStart, this.#offset);
    this.#music = source;
  }

  stop({ reset = false } = {}) {
    this.cancelCue();
    if (this.#music) {
      const elapsed = this.#context.currentTime - this.#musicStart;
      this.#offset = (this.#offset + elapsed) % this.#buffers.music.duration;
      this.#music.stop();
      this.#music.disconnect();
      this.#music = undefined;
    }
    if (reset) this.#offset = 0;
  }

  playCue(name) {
    if (this.#muted || !this.#buffers?.[name]) return true;
    if (this.#context.state !== "running") return false;
    this.cancelCue();
    const source = this.#context.createBufferSource();
    source.buffer = this.#buffers[name];
    source.connect(this.#voiceGain);
    this.#voice = source;
    this.#musicGain.gain.setTargetAtTime(duckedMusicLevel, this.#context.currentTime, 0.018);
    source.onended = () => {
      if (this.#voice !== source) return;
      this.#voice = undefined;
      source.disconnect();
      this.#musicGain.gain.setTargetAtTime(musicLevel, this.#context.currentTime, 0.10);
    };
    source.start();
    return true;
  }

  cancelCue() {
    if (!this.#voice) return;
    this.#voice.onended = null;
    this.#voice.stop();
    this.#voice.disconnect();
    this.#voice = undefined;
    this.#musicGain.gain.setTargetAtTime(musicLevel, this.#context.currentTime, 0.10);
  }
}
