/**
 * Pure Web Audio API 16kHz Mono PCM16 WAV capture for Folion Beta.
 * Zero external dependencies — works natively inside Tauri WKWebView on any Mac.
 */

function downsampleTo16k(input: Float32Array, inputSampleRate: number): Float32Array {
  const targetRate = 16000;
  if (inputSampleRate === targetRate) return input;
  const ratio = inputSampleRate / targetRate;
  const outLen = Math.max(1, Math.floor(input.length / ratio));
  const out = new Float32Array(outLen);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < outLen) {
    const nextOffsetBuffer = Math.min(
      input.length,
      Math.round((offsetResult + 1) * ratio)
    );
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer; i++) {
      accum += input[i];
      count++;
    }
    out[offsetResult] = count > 0 ? accum / count : 0;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return out;
}

export function encodeWav16kBase64(
  chunks: Float32Array[],
  inputSampleRate: number
): string {
  let totalLen = 0;
  for (const c of chunks) totalLen += c.length;
  const merged = new Float32Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  const pcm16k = downsampleTo16k(merged, inputSampleRate);
  const sampleRate = 16000;
  const dataBytes = pcm16k.length * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) {
      view.setUint8(off + i, s.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);

  let pos = 44;
  for (let i = 0; i < pcm16k.length; i++) {
    const s = Math.max(-1, Math.min(1, pcm16k[i]));
    view.setInt16(pos, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    pos += 2;
  }

  // Convert ArrayBuffer to Base64 in safe chunks
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function calcRms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / Math.max(1, buf.length));
}

/**
 * Record a fixed duration (e.g. 6 seconds) of microphone audio for voluntary
 * our-side lawyer voiceprint enrollment.
 */
export async function recordFixedDurationWav(
  seconds: number,
  onProgress?: (elapsedSec: number, level: number) => void
): Promise<string> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('当前环境不支持麦克风录音，请使用 macOS 桌面端应用');
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });

  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    if (ctx.state === 'suspended') await ctx.resume();
  } catch (error) {
    stream.getTracks().forEach(track => track.stop());
    await ctx.close().catch(() => {});
    throw error;
  }
  const source = ctx.createMediaStreamSource(stream);
  const processor = ctx.createScriptProcessor(4096, 1, 1);
  const chunks: Float32Array[] = [];
  const startMs = Date.now();

  return new Promise<string>((resolve, reject) => {
    let finished = false;
    const cleanup = () => {
      try {
        processor.disconnect();
        source.disconnect();
        stream.getTracks().forEach((t) => t.stop());
        ctx.close().catch(() => {});
      } catch {
        // ignore
      }
    };

    processor.onaudioprocess = (ev) => {
      if (finished) return;
      const data = ev.inputBuffer.getChannelData(0);
      chunks.push(new Float32Array(data));
      const elapsed = (Date.now() - startMs) / 1000;
      const rms = Math.min(1, calcRms(data) * 4.5);
      onProgress?.(Math.min(seconds, elapsed), rms);
      if (elapsed >= seconds) {
        finished = true;
        const sr = ctx.sampleRate;
        cleanup();
        try {
          resolve(encodeWav16kBase64(chunks, sr));
        } catch (e) {
          reject(e);
        }
      }
    };

    source.connect(processor);
    processor.connect(ctx.destination);
  });
}

export interface LiveMicController {
  stop: () => void;
}

/**
 * Continuous microphone recorder that emits a 16kHz mono WAV Base64 chunk
 * every `chunkMs` (default 4500ms) for real-time local Whisper + speaker ID.
 */
export async function startChunkedMicRecorder(
  chunkMs: number,
  onChunk: (wavBase64: string) => void,
  onLevel?: (level: number) => void
): Promise<LiveMicController> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('当前环境不支持麦克风录音，请使用 macOS 桌面端应用');
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: false,
      autoGainControl: true,
    },
  });

  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    if (ctx.state === 'suspended') await ctx.resume();
  } catch (error) {
    stream.getTracks().forEach(track => track.stop());
    await ctx.close().catch(() => {});
    throw error;
  }
  const source = ctx.createMediaStreamSource(stream);
  const processor = ctx.createScriptProcessor(4096, 1, 1);

  let bufferChunks: Float32Array[] = [];
  let stopped = false;

  processor.onaudioprocess = (ev) => {
    if (stopped) return;
    const data = ev.inputBuffer.getChannelData(0);
    bufferChunks.push(new Float32Array(data));
    onLevel?.(Math.min(1, calcRms(data) * 4.5));
  };

  source.connect(processor);
  processor.connect(ctx.destination);

  const flush = () => {
    if (bufferChunks.length === 0) return;
    const toSend = bufferChunks;
    bufferChunks = [];
    try {
      const b64 = encodeWav16kBase64(toSend, ctx.sampleRate);
      onChunk(b64);
    } catch {
      // ignore encode error on partial buffer
    }
  };

  const timer = window.setInterval(() => {
    if (!stopped) flush();
  }, chunkMs);

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      window.clearInterval(timer);
      flush(); // flush remaining spoken phrase on stop
      try {
        processor.disconnect();
        source.disconnect();
        stream.getTracks().forEach((t) => t.stop());
        ctx.close().catch(() => {});
      } catch {
        // ignore
      }
    },
  };
}
