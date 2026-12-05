/* The ambisonic scene engine (spatial/core/ambi.cpp) in an AudioWorklet. The page fetches ambi.wasm and
   passes its bytes in processorOptions: { wasm, order }. Messages on the port:
   { type: "buffer", id, samples }                       mono Float32Array at 48 kHz
   { type: "object", id, x, y, z, gain, flags }          AmbiX metres; flags 1 = loop, 2 = play
   { type: "seek", id, frame } | { type: "listener", x, y, z } | { type: "head", w, x, y, z } | { type: "master", gain } */
class AmbiScene extends AudioWorkletProcessor {
  constructor(opts) {
    super();
    const o = opts.processorOptions;
    const inst = new WebAssembly.Instance(new WebAssembly.Module(o.wasm), {
      env: new Proxy({}, { get: () => () => 0 }),
      wasi_snapshot_preview1: new Proxy({}, { get: () => () => 0 }),
    });
    const x = this.x = inst.exports;
    if (x._initialize) x._initialize();
    this.a = x.amb_create(sampleRate, o.order);
    if (!this.a) { this.port.postMessage({ type: "error", message: `engine needs 48 kHz (got ${sampleRate})` }); return; }
    this.port.onmessage = ({ data: m }) => {
      if (m.type === "head") x.amb_head(this.a, m.w, m.x, m.y, m.z);
      else if (m.type === "object") x.amb_object(this.a, m.id, m.x, m.y, m.z, m.gain, m.flags);
      else if (m.type === "listener") x.amb_listener(this.a, m.x, m.y, m.z);
      else if (m.type === "seek") x.amb_object_seek(this.a, m.id, m.frame);
      else if (m.type === "master") x.amb_master(this.a, m.gain);
      else if (m.type === "buffer") {
        const p = x.amb_object_buffer(this.a, m.id, m.samples.length);
        if (m.samples.length && !p) { this.port.postMessage({ type: "error", message: "out of memory" }); return; }
        if (p) new Float32Array(x.memory.buffer, p, m.samples.length).set(m.samples);
        this.port.postMessage({ type: "loaded", id: m.id });
      }
    };
    this.port.postMessage({ type: "ready" });
  }
  process(inputs, outputs) {
    if (!this.a) return false;
    const out = outputs[0], n = out[0].length, x = this.x;
    x.amb_process(this.a, n);
    out[0].set(new Float32Array(x.memory.buffer, x.amb_out(this.a, 0), n));
    if (out[1]) out[1].set(new Float32Array(x.memory.buffer, x.amb_out(this.a, 1), n));
    return true;
  }
}
registerProcessor("ambi-scene", AmbiScene);
