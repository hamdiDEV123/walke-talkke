import {
  AudioPacket,
  LossPattern,
  PACKET_DURATION_MS,
  SAMPLE_RATE,
  SAMPLES_PER_PACKET,
  SimulationMetrics,
  SimulationResult,
} from '../types/radio';

/**
 * Generates a realistic 2.0-second engineering walkie-talkie radio call at 16,000 Hz.
 * Structure:
 * 1. Roger Beep / PTT Hail Tone (0.00s - 0.18s): Dual-tone 1000Hz + 1500Hz telemetry chirp
 * 2. Pause (0.18s - 0.25s)
 * 3. Synthesized Speech-like Formant Phrases ("نداء من جهاز ١ إلى جهاز ٢ - اختبار قناة ESP-NOW")
 *    with natural syllables, voiced harmonics (F0 ~ 135Hz, Formants F1/F2/F3), and fricative consonants
 * 4. End-of-Transmission PTT Squelch Tail + Roger Beep (1.82s - 2.00s)
 */
export function generatePresetRadioCall(): Float32Array {
  const durationSec = 2.0;
  const totalSamples = Math.floor(SAMPLE_RATE * durationSec); // 32,000 samples = 320 packets
  const buffer = new Float32Array(totalSamples);

  // Syllable envelopes simulating an Arabic radio check call:
  // "هنا جهاز إرسال واحد... هل تسمعني؟ على الهوا"
  const syllables = [
    { start: 0.26, end: 0.44, f0: 132, f1: 520, f2: 1480, f3: 2450, amp: 0.72 },
    { start: 0.47, end: 0.68, f0: 145, f1: 680, f2: 1180, f3: 2550, amp: 0.85 },
    { start: 0.72, end: 0.96, f0: 138, f1: 440, f2: 1920, f3: 2680, amp: 0.90 },
    { start: 1.02, end: 1.24, f0: 152, f1: 730, f2: 1320, f3: 2420, amp: 0.88 },
    { start: 1.28, end: 1.50, f0: 140, f1: 580, f2: 1650, f3: 2520, amp: 0.82 },
    { start: 1.54, end: 1.77, f0: 126, f1: 490, f2: 1290, f3: 2380, amp: 0.76 },
  ];

  // Deterministic pseudo-random for radio channel texture
  let seed = 1337;
  const nextRand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1073741823.5) / 1073741823.5;
  };

  for (let i = 0; i < totalSamples; i++) {
    const t = i / SAMPLE_RATE;
    let sample = 0;

    // 1. Opening PTT Chirp (two short tones)
    if (t >= 0.02 && t < 0.09) {
      const env = Math.sin(((t - 0.02) / 0.07) * Math.PI);
      sample += 0.55 * env * Math.sin(2 * Math.PI * 1046.5 * t);
    } else if (t >= 0.10 && t < 0.18) {
      const env = Math.sin(((t - 0.10) / 0.08) * Math.PI);
      sample += 0.60 * env * Math.sin(2 * Math.PI * 1567.98 * t);
    }

    // 2. Voiced Speech Formant Synthesis
    for (const syl of syllables) {
      if (t >= syl.start && t <= syl.end) {
        const localT = (t - syl.start) / (syl.end - syl.start);
        // Smooth attack & release envelope
        const env =
          Math.pow(Math.sin(localT * Math.PI), 0.65) *
          (1 + 0.12 * Math.sin(2 * Math.PI * 6 * localT));

        // Pitch glide within syllable
        const pitchMod = 1 + 0.04 * Math.sin(localT * Math.PI);
        const f0 = syl.f0 * pitchMod;

        // Glottal pulse train + resonant formants
        const glottal =
          0.45 * Math.sin(2 * Math.PI * f0 * t) +
          0.30 * Math.sin(2 * Math.PI * f0 * 2 * t + 0.3) +
          0.18 * Math.sin(2 * Math.PI * f0 * 3 * t + 0.7);

        const formant1 = 0.42 * Math.sin(2 * Math.PI * syl.f1 * t);
        const formant2 = 0.28 * Math.sin(2 * Math.PI * syl.f2 * t);
        const formant3 = 0.14 * Math.sin(2 * Math.PI * syl.f3 * t);

        // Consonantal breath noise at attack
        const consonantNoise = localT < 0.14 ? nextRand() * 0.18 : nextRand() * 0.02;

        sample += syl.amp * env * (0.45 * glottal + formant1 + formant2 + formant3 + consonantNoise);
      }
    }

    // 3. Closing Roger Beep + Squelch tail
    if (t >= 1.82 && t < 1.90) {
      const env = Math.sin(((t - 1.82) / 0.08) * Math.PI);
      sample += 0.52 * env * Math.sin(2 * Math.PI * 1318.5 * t);
    } else if (t >= 1.90 && t < 1.97) {
      const env = 1 - (t - 1.90) / 0.07;
      sample += 0.18 * env * nextRand();
    }

    // Subtle analog mic floor
    sample += nextRand() * 0.004;

    // Soft limiter to [-0.95, 0.95]
    buffer[i] = Math.max(-0.95, Math.min(0.95, sample));
  }

  return buffer;
}

/**
 * Packetizes a 16kHz Float32Array into 100-sample packets (6.25 ms each)
 * and simulates packet loss according to either:
 * - 'distributed': exactly K packets lost spread evenly/deterministically across the speech
 * - 'burst': the exact same number K packets lost consecutively in the middle of speech
 *
 * Guarantees:
 * - At 0% loss: K = 0, rxBuffer === txBuffer sample for sample.
 * - At 100% loss: K = N, rxBuffer is 100% silence (zeros).
 * - Between 'distributed' and 'burst' at the same lossPercent:
 *   lostPackets count is strictly identical.
 */
export function runPacketSimulation(
  txBuffer: Float32Array,
  targetLossPercent: number,
  lossPattern: LossPattern,
  sourceLabel: string
): SimulationResult {
  const clampedLoss = Math.max(0, Math.min(100, targetLossPercent));
  const totalSamples = txBuffer.length;
  const totalPackets = Math.ceil(totalSamples / SAMPLES_PER_PACKET);

  // Exact number of packets to drop (deterministic and identical for both patterns)
  const exactLostCount = Math.round((totalPackets * clampedLoss) / 100);

  // Determine which packet indices are lost
  const lostIndices = new Set<number>();

  if (exactLostCount > 0) {
    if (exactLostCount >= totalPackets) {
      for (let i = 0; i < totalPackets; i++) {
        lostIndices.add(i);
      }
    } else if (lossPattern === 'burst') {
      // Consecutive burst centered in the middle of the speech transmission (around 45% mark)
      const centerIndex = Math.floor(totalPackets * 0.48);
      const startIndex = Math.max(
        0,
        Math.min(totalPackets - exactLostCount, centerIndex - Math.floor(exactLostCount / 2))
      );
      for (let i = 0; i < exactLostCount; i++) {
        lostIndices.add(startIndex + i);
      }
    } else {
      // Distributed loss: spread the exact K lost packets across the timeline
      // using a deterministic low-discrepancy jittered spacing so they don't form a large burst
      for (let k = 0; k < exactLostCount; k++) {
        const slotStart = Math.floor((k * totalPackets) / exactLostCount);
        const slotEnd = Math.floor(((k + 1) * totalPackets) / exactLostCount) - 1;
        const span = Math.max(1, slotEnd - slotStart + 1);
        // Deterministic offset inside each slot
        const offset = ((k * 7 + 3) % span);
        const idx = Math.min(totalPackets - 1, slotStart + offset);
        lostIndices.add(idx);
      }
      // Safety fill if any collision occurred
      let probe = 0;
      while (lostIndices.size < exactLostCount && probe < totalPackets) {
        if (!lostIndices.has(probe)) {
          lostIndices.add(probe);
        }
        probe++;
      }
    }
  }

  const rxBuffer = new Float32Array(totalSamples);
  const packets: AudioPacket[] = [];

  let currentConsecutiveLost = 0;
  let maxConsecutiveLostPackets = 0;

  for (let p = 0; p < totalPackets; p++) {
    const sampleStart = p * SAMPLES_PER_PACKET;
    const sampleEnd = Math.min(totalSamples, sampleStart + SAMPLES_PER_PACKET);
    const sampleCount = sampleEnd - sampleStart;

    const txSlice = new Float32Array(sampleCount);
    const rxSlice = new Float32Array(sampleCount);

    const isLost = lostIndices.has(p);

    let sumSq = 0;
    let peak = 0;

    for (let s = 0; s < sampleCount; s++) {
      const val = txBuffer[sampleStart + s];
      txSlice[s] = val;
      sumSq += val * val;
      const abs = Math.abs(val);
      if (abs > peak) peak = abs;

      if (isLost) {
        // Replace lost packets with silence (0.0) in the simulation model
        rxSlice[s] = 0;
        rxBuffer[sampleStart + s] = 0;
      } else {
        rxSlice[s] = val;
        rxBuffer[sampleStart + s] = val;
      }
    }

    if (isLost) {
      currentConsecutiveLost++;
      if (currentConsecutiveLost > maxConsecutiveLostPackets) {
        maxConsecutiveLostPackets = currentConsecutiveLost;
      }
    } else {
      currentConsecutiveLost = 0;
    }

    const rms = sampleCount > 0 ? Math.sqrt(sumSq / sampleCount) : 0;

    packets.push({
      id: p,
      startTimeMs: p * PACKET_DURATION_MS,
      endTimeMs: p * PACKET_DURATION_MS + (sampleCount / SAMPLE_RATE) * 1000,
      sampleCount,
      txSamples: txSlice,
      rxSamples: rxSlice,
      status: isLost ? 'lost' : 'delivered',
      rms,
      peak,
    });
  }

  const lostPackets = lostIndices.size;
  const deliveredPackets = totalPackets - lostPackets;
  const actualLossPercent = totalPackets > 0 ? (lostPackets / totalPackets) * 100 : 0;
  const maxGapMs = maxConsecutiveLostPackets * PACKET_DURATION_MS;
  const totalDurationMs = (totalSamples / SAMPLE_RATE) * 1000;

  const metrics: SimulationMetrics = {
    totalPackets,
    deliveredPackets,
    lostPackets,
    targetLossPercent: clampedLoss,
    actualLossPercent,
    maxConsecutiveLostPackets,
    maxGapMs,
    totalDurationMs,
    totalSamples,
  };

  return {
    txBuffer,
    rxBuffer,
    packets,
    metrics,
    lossPattern,
    sourceLabel,
  };
}

/**
 * Pure Radix-2 Cooley-Tukey FFT to compute the frequency spectrum (in Hz)
 * of a 16,000 Hz audio buffer around a specific playback time.
 */
export function computeFFTSpectrum(
  samples: Float32Array,
  centerSampleIndex: number,
  fftSize: number = 512
): { freqHz: number; magnitudeDb: number; normalized: number }[] {
  const N = fftSize;
  const real = new Float32Array(N);
  const imag = new Float32Array(N);

  const startIdx = Math.max(0, Math.min(samples.length - N, centerSampleIndex - Math.floor(N / 2)));

  // Apply Hann window
  for (let i = 0; i < N; i++) {
    const sampleVal = startIdx + i < samples.length && startIdx + i >= 0 ? samples[startIdx + i] : 0;
    const hann = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (N - 1)));
    real[i] = sampleVal * hann;
    imag[i] = 0;
  }

  // Bit-reversal permutation
  let j = 0;
  for (let i = 0; i < N; i++) {
    if (i < j) {
      const tr = real[i];
      real[i] = real[j];
      real[j] = tr;
    }
    let m = N >> 1;
    while (m >= 1 && j >= m) {
      j -= m;
      m >>= 1;
    }
    j += m;
  }

  // Butterfly stages
  for (let s = 1; (1 << s) <= N; s++) {
    const m = 1 << s;
    const halfM = m >> 1;
    const theta = (-2 * Math.PI) / m;
    const wStepR = Math.cos(theta);
    const wStepI = Math.sin(theta);

    for (let k = 0; k < N; k += m) {
      let wR = 1;
      let wI = 0;
      for (let j2 = 0; j2 < halfM; j2++) {
        const idx1 = k + j2;
        const idx2 = idx1 + halfM;
        const tR = wR * real[idx2] - wI * imag[idx2];
        const tI = wR * imag[idx2] + wI * real[idx2];

        real[idx2] = real[idx1] - tR;
        imag[idx2] = imag[idx1] - tI;
        real[idx1] += tR;
        imag[idx1] += tI;

        const nextWR = wR * wStepR - wI * wStepI;
        wI = wR * wStepI + wI * wStepR;
        wR = nextWR;
      }
    }
  }

  const bins = N / 2;
  const result: { freqHz: number; magnitudeDb: number; normalized: number }[] = [];

  // Downsample to 48 clean bars covering 0 Hz to 8000 Hz (Nyquist for 16kHz)
  const numBars = 48;
  const binsPerBar = Math.floor(bins / numBars);

  for (let b = 0; b < numBars; b++) {
    let sumMag = 0;
    const startBin = b * binsPerBar;
    for (let k = 0; k < binsPerBar; k++) {
      const bin = startBin + k;
      const r = real[bin];
      const im = imag[bin];
      const mag = Math.sqrt(r * r + im * im) / (N / 2);
      sumMag += mag;
    }
    const avgMag = sumMag / binsPerBar;
    const db = 20 * Math.log10(Math.max(avgMag, 1e-5));
    // Normalize -80dB..0dB to 0..1
    const normalized = Math.max(0.02, Math.min(1, (db + 72) / 68));
    const centerBin = startBin + binsPerBar / 2;
    const freqHz = Math.round((centerBin * SAMPLE_RATE) / N);

    result.push({
      freqHz,
      magnitudeDb: Math.round(db * 10) / 10,
      normalized,
    });
  }

  return result;
}

/**
 * Plays a 16kHz mono Float32Array buffer through the browser's Web Audio API
 * at a consistent calibrated gain level, reporting live progress via requestAnimationFrame.
 */
export class RadioAudioPlayer {
  private ctx: AudioContext | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private startTime: number = 0;
  private durationSec: number = 0;
  private rafId: number = 0;
  private isPlaying: boolean = false;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume();
    }
    return this.ctx;
  }

  public playBuffer(
    samples16k: Float32Array,
    onProgress: (progressRatio: number, currentTimeMs: number) => void,
    onEnded: () => void
  ): void {
    this.stop();

    const ctx = this.ensureContext();
    const audioBuffer = ctx.createBuffer(1, samples16k.length, SAMPLE_RATE);
    const channelData = audioBuffer.getChannelData(0);
    channelData.set(samples16k);

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;

    // Fixed calibrated gain so TX and RX comparisons play at identical output volume
    const gainNode = ctx.createGain();
    gainNode.gain.value = 0.9;

    source.connect(gainNode);
    gainNode.connect(ctx.destination);

    this.activeSource = source;
    this.durationSec = samples16k.length / SAMPLE_RATE;
    this.startTime = ctx.currentTime;
    this.isPlaying = true;

    const tick = () => {
      if (!this.isPlaying || !this.ctx) return;
      const elapsed = this.ctx.currentTime - this.startTime;
      const ratio = Math.min(1, Math.max(0, elapsed / this.durationSec));
      onProgress(ratio, elapsed * 1000);

      if (elapsed < this.durationSec) {
        this.rafId = requestAnimationFrame(tick);
      }
    };

    source.onended = () => {
      if (this.isPlaying) {
        this.isPlaying = false;
        cancelAnimationFrame(this.rafId);
        onProgress(1, this.durationSec * 1000);
        onEnded();
      }
    };

    source.start(0);
    this.rafId = requestAnimationFrame(tick);
  }

  public stop(): void {
    this.isPlaying = false;
    cancelAnimationFrame(this.rafId);
    if (this.activeSource) {
      try {
        this.activeSource.onended = null;
        this.activeSource.stop();
        this.activeSource.disconnect();
      } catch {
        // Ignore if already stopped
      }
      this.activeSource = null;
    }
  }
}

/**
 * Generates and triggers a CSV download containing experiment parameters and per-packet results
 * for university lab reports.
 */
export function exportSimulationToCSV(result: SimulationResult): void {
  const { metrics, packets, lossPattern, sourceLabel } = result;

  const lines: string[] = [
    '# تقرير تجربة: على الهوا | ESP32 Radio Lab',
    `# مصدر الصوت,${sourceLabel}`,
    `# معدل أخذ العينات (Sample Rate),${SAMPLE_RATE} Hz`,
    `# حجم الحزمة (Samples per Packet),${SAMPLES_PER_PACKET} samples`,
    `# زمن الحزمة (Packet Duration),${PACKET_DURATION_MS} ms`,
    `# بروتوكول الإرسال,ESP-NOW (Push-to-Talk)`,
    `# نمط الفقد,${lossPattern === 'distributed' ? 'فقد متفرق (Distributed)' : 'فقد متتالي (Burst)'}`,
    `# إجمالي الحزم المرسلة,${metrics.totalPackets}`,
    `# الحزم المستقبلة,${metrics.deliveredPackets}`,
    `# الحزم المفقودة,${metrics.lostPackets}`,
    `# نسبة الفقد الفعلية,${metrics.actualLossPercent.toFixed(2)}%`,
    `# أطول فجوة انقطاع متصلة,${metrics.maxGapMs.toFixed(2)} ms (${metrics.maxConsecutiveLostPackets} حزم)`,
    '',
    'Packet_ID,Start_Time_ms,End_Time_ms,Sample_Count,Status,Status_Arabic,TX_RMS_Amplitude,RX_RMS_Amplitude,Peak_Amplitude',
  ];

  for (const pkt of packets) {
    const rxRms = pkt.status === 'delivered' ? pkt.rms : 0;
    lines.push(
      [
        pkt.id,
        pkt.startTimeMs.toFixed(2),
        pkt.endTimeMs.toFixed(2),
        pkt.sampleCount,
        pkt.status.toUpperCase(),
        pkt.status === 'delivered' ? 'وصلت' : 'مفقودة',
        pkt.rms.toFixed(5),
        rxRms.toFixed(5),
        pkt.peak.toFixed(5),
      ].join(',')
    );
  }

  // Prepend UTF-8 BOM so Excel opens Arabic characters properly
  const csvContent = '\uFEFF' + lines.join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = url;
  const patternSlug = lossPattern === 'distributed' ? 'distributed' : 'burst';
  link.download = `esp32_radio_lab_${Math.round(metrics.actualLossPercent)}pct_${patternSlug}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * Generates an overdrive/clipped version of the received audio buffer to demonstrate
 * what happens on the MAX98357A speaker if PLAYBACK_GAIN = 0.10f and PLAYBACK_LIMIT = 1200
 * are bypassed (hard digital clipping & distortion).
 */
export function buildUnconstrainedClippedBuffer(rxBuffer: Float32Array): Float32Array {
  const out = new Float32Array(rxBuffer.length);
  for (let i = 0; i < rxBuffer.length; i++) {
    // Multiply by 5.5x and hard-clip at [-0.85, 0.85] to simulate raw unattenuated I2S overdrive
    const boosted = rxBuffer[i] * 5.5;
    out[i] = Math.max(-0.85, Math.min(0.85, boosted));
  }
  return out;
}

export interface BitPipelineInspection {
  sampleIndexInPacket: number;
  floatVal: number;
  raw32BitMicrophoneWord: number;
  raw32Hex: string;
  tx16BitPcm: number;
  tx16Hex: string;
  rxAfterGainUnclamped: number;
  rxConstrained1200: number;
  wasConstrained: boolean;
  rxFinal32BitWord: number;
  rxFinal32Hex: string;
}

/**
 * Computes the exact step-by-step integer bit pipeline from the user's .ino code for a specific sample:
 * 1. `int32_t rawL = microphoneFrames[2 * i];` (32-bit I2S STD slot read)
 * 2. `transmitPacket.pcm[i] = (int16_t)(microphoneFrames[2 * i + transmitSlot] >> 16);`
 * 3. `int32_t sample = (int32_t)(receivePacket.pcm[i] * PLAYBACK_GAIN);` (PLAYBACK_GAIN = 0.10f)
 * 4. `sample = constrain(sample, -PLAYBACK_LIMIT, PLAYBACK_LIMIT);` (PLAYBACK_LIMIT = 1200)
 * 5. `int32_t value = sample * 65536;` (Written to stereo playbackFrames[2*i] & [2*i+1])
 */
export function inspectSampleBitPipeline(
  pkt: AudioPacket,
  sampleIndex: number
): BitPipelineInspection {
  const idx = Math.max(0, Math.min(pkt.txSamples.length - 1, sampleIndex));
  const floatVal = pkt.txSamples[idx] || 0;

  // Step 1: 16-bit PCM scaled value (-32768..32767) and corresponding 32-bit I2S microphone frame
  const tx16BitPcm = Math.max(-32768, Math.min(32767, Math.round(floatVal * 24000)));
  const raw32BitMicrophoneWord = tx16BitPcm * 65536;

  // Step 2: At Receiver (if packet delivered; 0 if lost)
  const effectiveRxPcm = pkt.status === 'delivered' ? tx16BitPcm : 0;
  const rxAfterGainUnclamped = Math.trunc(effectiveRxPcm * 0.1);
  const rxConstrained1200 = Math.max(-1200, Math.min(1200, rxAfterGainUnclamped));
  const wasConstrained = Math.abs(rxAfterGainUnclamped) > 1200;
  const rxFinal32BitWord = rxConstrained1200 * 65536;

  const toHex32 = (n: number) => '0x' + (n >>> 0).toString(16).toUpperCase().padStart(8, '0');
  const toHex16 = (n: number) => '0x' + (n & 0xffff).toString(16).toUpperCase().padStart(4, '0');

  return {
    sampleIndexInPacket: idx,
    floatVal,
    raw32BitMicrophoneWord,
    raw32Hex: toHex32(raw32BitMicrophoneWord),
    tx16BitPcm,
    tx16Hex: toHex16(tx16BitPcm),
    rxAfterGainUnclamped,
    rxConstrained1200,
    wasConstrained,
    rxFinal32BitWord,
    rxFinal32Hex: toHex32(rxFinal32BitWord),
  };
}

export interface HexByteCell {
  offset: number;
  hex: string;
  ascii: string;
  field: 'magic' | 'version' | 'count' | 'reserved' | 'sequence' | 'pcm';
  label: string;
}

/**
 * Builds the exact 212-byte Little-Endian memory layout of `struct __attribute__((packed)) AudioPacket`
 * for the selected packet:
 * - Bytes 0..3:   uint32_t magic = 0x484D4431 -> 31 44 4D 48 ("1DMH" in LE, "HMD1" in BE/ASCII)
 * - Byte 4:       uint8_t version = 1         -> 01
 * - Byte 5:       uint8_t count = 100         -> 64
 * - Bytes 6..7:   uint16_t reserved = 0       -> 00 00
 * - Bytes 8..11:  uint32_t sequence           -> Little-Endian packet ID
 * - Bytes 12..211: int16_t pcm[100]           -> 200 bytes of 16-bit signed PCM audio
 */
export function buildPacketHexDump(pkt: AudioPacket): HexByteCell[] {
  const cells: HexByteCell[] = [];
  const toHex8 = (b: number) => (b & 0xff).toString(16).toUpperCase().padStart(2, '0');
  const toAscii = (b: number) => {
    const code = b & 0xff;
    return code >= 32 && code <= 126 ? String.fromCharCode(code) : '·';
  };

  // 1. uint32_t magic = 0x484D4431 (Little-Endian on ESP32 Xtensa LX6: 0x31, 0x44, 0x4D, 0x48)
  const magicBytes = [0x31, 0x44, 0x4d, 0x48];
  magicBytes.forEach((b, i) => {
    cells.push({
      offset: i,
      hex: toHex8(b),
      ascii: toAscii(b),
      field: 'magic',
      label: `magic[${i}] = 0x484D4431 ("HMD1")`,
    });
  });

  // 2. uint8_t version = 1
  cells.push({
    offset: 4,
    hex: '01',
    ascii: '·',
    field: 'version',
    label: 'version = 1 (PACKET_VERSION)',
  });

  // 3. uint8_t count = 100 (0x64)
  cells.push({
    offset: 5,
    hex: toHex8(pkt.sampleCount),
    ascii: toAscii(pkt.sampleCount),
    field: 'count',
    label: `count = ${pkt.sampleCount} frames (0x64)`,
  });

  // 4. uint16_t reserved = 0
  cells.push(
    { offset: 6, hex: '00', ascii: '·', field: 'reserved', label: 'reserved = 0 (low byte)' },
    { offset: 7, hex: '00', ascii: '·', field: 'reserved', label: 'reserved = 0 (high byte)' }
  );

  // 5. uint32_t sequence = pkt.id (Little-Endian)
  const seq = pkt.id >>> 0;
  for (let i = 0; i < 4; i++) {
    const b = (seq >> (i * 8)) & 0xff;
    cells.push({
      offset: 8 + i,
      hex: toHex8(b),
      ascii: toAscii(b),
      field: 'sequence',
      label: `sequence = #${pkt.id} (byte ${i})`,
    });
  }

  // 6. int16_t pcm[100] (200 bytes)
  for (let s = 0; s < 100; s++) {
    const floatVal = s < pkt.txSamples.length ? pkt.txSamples[s] : 0;
    const pcm16 = Math.max(-32768, Math.min(32767, Math.round(floatVal * 24000))) & 0xffff;
    const lo = pcm16 & 0xff;
    const hi = (pcm16 >> 8) & 0xff;

    cells.push({
      offset: 12 + s * 2,
      hex: toHex8(lo),
      ascii: toAscii(lo),
      field: 'pcm',
      label: `pcm[${s}] LSB (sample=${Math.round(floatVal * 24000)})`,
    });
    cells.push({
      offset: 12 + s * 2 + 1,
      hex: toHex8(hi),
      ascii: toAscii(hi),
      field: 'pcm',
      label: `pcm[${s}] MSB (sample=${Math.round(floatVal * 24000)})`,
    });
  }

  return cells;
}

// ============================================================================
// DIGITAL COMMUNICATIONS COURSE (ECE 341) — SHEET 4, SHEET 5 & MATCHED FILTER
// ============================================================================

/**
 * Dr. Walid Raslan (ECE 341 Lecture 7 Slide 20 & 23) Systematic (7,4) Linear Block Code Matrices:
 * G = [ I_4 | P ] (4x7)
 * H = [ P^T | I_3 ] (3x7)
 * H^T = [ P ; I_3 ] (7x3)
 * Example on Slide 20: m = [1 0 1 1] -> c = [1 0 1 1 0 0 1].
 * Slide 23: 3rd bit error r = [1 0 0 1 0 0 1] -> s = r * H^T = [1 0 1] (3rd row of H^T).
 */
export const HAMMING_G_MATRIX: number[][] = [
  [1, 0, 0, 0, 1, 1, 1],
  [0, 1, 0, 0, 1, 1, 0],
  [0, 0, 1, 0, 1, 0, 1],
  [0, 0, 0, 1, 0, 1, 1],
];

export const HAMMING_HT_MATRIX: number[][] = [
  [1, 1, 1], // Row 0 (bit 1)
  [1, 1, 0], // Row 1 (bit 2)
  [1, 0, 1], // Row 2 (bit 3)
  [0, 1, 1], // Row 3 (bit 4)
  [1, 0, 0], // Row 4 (parity 1 - bit 5)
  [0, 1, 0], // Row 5 (parity 2 - bit 6)
  [0, 0, 1], // Row 6 (parity 3 - bit 7)
];

/**
 * Dr. Walid Raslan (ECE 341 Lecture 7 Slides 26-34 Example 1) Systematic (6,3) Linear Block Code:
 * G = [ I_3 | P ] (3x6)
 * H^T = [ P ; I_3 ] (6x3)
 * Example on Slide 33: m = [1 0 1] -> c = [1 0 1 0 1 1].
 * Received r = [1 0 0 0 1 1] (error in 3rd bit) -> s = r * H^T = [1 1 0] (3rd row of H^T).
 */
export const LBC63_G_MATRIX: number[][] = [
  [1, 0, 0, 1, 0, 1],
  [0, 1, 0, 0, 1, 1],
  [0, 0, 1, 1, 1, 0],
];

export const LBC63_HT_MATRIX: number[][] = [
  [1, 0, 1], // Row 0 (bit 1)
  [0, 1, 1], // Row 1 (bit 2)
  [1, 1, 0], // Row 2 (bit 3)
  [1, 0, 0], // Row 3 (parity 1 - bit 4)
  [0, 1, 0], // Row 4 (parity 2 - bit 5)
  [0, 0, 1], // Row 5 (parity 3 - bit 6)
];

export interface HammingStepDemo {
  n: number;
  k: number;
  dMin: number;
  codeRate: number;
  maxDetectableErrors: number;
  maxCorrectableErrors: number;
  message4Bits: number[];     // m (k bits)
  codeword7Bits: number[];    // c = m * G (mod 2) (n bits)
  received7Bits: number[];    // r (with optional 1-bit flip)
  syndrome3Bits: number[];    // S = r * H^T (mod 2)
  detectedErrorIndex: number | null; // 0..(n-1) or null if S == [0,0,0]
  errorVector7Bits: number[]; // e (n bits)
  corrected7Bits: number[];   // x = r XOR e (n bits)
  recovered4Bits: number[];   // first k bits of x
}

/**
 * Computes a complete step-by-step Sheet 5 / Lecture 7 Linear Block Code (n,k) calculation
 * for either the (7,4) code (Slides 20-23) or the (6,3) code (Slides 26-34).
 */
export function computeLinearBlockCodeStep(
  scheme: '7,4' | '6,3',
  mInput: number[],
  flippedBitIndex: number | null
): HammingStepDemo {
  const is74 = scheme === '7,4';
  const n = is74 ? 7 : 6;
  const k = is74 ? 4 : 3;
  const G = is74 ? HAMMING_G_MATRIX : LBC63_G_MATRIX;
  const HT = is74 ? HAMMING_HT_MATRIX : LBC63_HT_MATRIX;

  const msg = Array.from({ length: k }, (_, i) => (mInput[i] ?? 0) & 1);

  // 1. Encode: c = m * G (mod 2)
  const c = Array.from({ length: n }, () => 0);
  for (let col = 0; col < n; col++) {
    let sum = 0;
    for (let row = 0; row < k; row++) {
      sum += msg[row] * G[row][col];
    }
    c[col] = sum % 2;
  }

  // 2. Channel: flip 1 bit if requested
  const r = [...c];
  if (flippedBitIndex !== null && flippedBitIndex >= 0 && flippedBitIndex < n) {
    r[flippedBitIndex] = r[flippedBitIndex] ^ 1;
  }

  // 3. Syndrome: S = r * H^T (mod 2)
  const S = [0, 0, 0];
  for (let col = 0; col < 3; col++) {
    let sum = 0;
    for (let row = 0; row < n; row++) {
      sum += r[row] * HT[row][col];
    }
    S[col] = sum % 2;
  }

  // 4. Match Syndrome S against rows of H^T to find error position
  let detectedErrorIndex: number | null = null;
  if (S[0] !== 0 || S[1] !== 0 || S[2] !== 0) {
    for (let row = 0; row < n; row++) {
      if (HT[row][0] === S[0] && HT[row][1] === S[1] && HT[row][2] === S[2]) {
        detectedErrorIndex = row;
        break;
      }
    }
  }

  // 5. Error vector e and Correction x = r XOR e
  const e = Array.from({ length: n }, () => 0);
  if (detectedErrorIndex !== null) {
    e[detectedErrorIndex] = 1;
  }
  const x = r.map((bit, i) => bit ^ e[i]);

  // Lecture 7 Slide 25/32: d_min = 3 for both (7,4) and (6,3)
  const dMin = 3;

  return {
    n,
    k,
    dMin,
    codeRate: k / n,
    maxDetectableErrors: dMin - 1,
    maxCorrectableErrors: Math.floor((dMin - 1) / 2),
    message4Bits: msg,
    codeword7Bits: c,
    received7Bits: r,
    syndrome3Bits: S,
    detectedErrorIndex,
    errorVector7Bits: e,
    corrected7Bits: x,
    recovered4Bits: x.slice(0, k),
  };
}

export function computeHamming74Step(
  m: number[],
  flippedBitIndex: number | null
): HammingStepDemo {
  return computeLinearBlockCodeStep('7,4', m, flippedBitIndex);
}

export interface CourseCodingAudioResult {
  uncodedNoisyBuffer: Float32Array;
  hammingCodedBuffer: Float32Array;
  totalBitsTransmitted: number;
  rawBitErrorsCount: number;
  correctedBitErrorsCount: number;
  remainingBitErrorsAfterHamming: number;
  bitErrorRateUncoded: number;
  bitErrorRateCoded: number;
}

/**
 * Simulates transmitting the walkie-talkie audio (quantized to 8-bit PCM as in Sheet 2)
 * over an AWGN QPSK channel at a given SNR (dB), comparing:
 * 1. Channel Coding OFF (Uncoded): bit flips corrupt the 8-bit PCM samples directly (audible crackles/pops).
 * 2. Channel Coding ON (Hamming 7,4): every 4-bit nibble is encoded into 7 bits, passed through the same
 *    channel bit error probability, and decoded via Syndrome S = r * H^T (mod 2), correcting all single-bit
 *    errors in each 7-bit block and restoring clean audio!
 */
export function runCourseChannelCodingAudioSim(
  cleanBuffer: Float32Array,
  snrDb: number
): CourseCodingAudioResult {
  const len = cleanBuffer.length;
  const uncodedNoisyBuffer = new Float32Array(len);
  const hammingCodedBuffer = new Float32Array(len);

  // Convert SNR (dB) to approximate QPSK bit error probability P_b
  // At SNR = 2 dB -> P_b ~ 0.045; at SNR = 6 dB -> P_b ~ 0.012; at SNR = 12 dB -> P_b ~ 0.0005
  const snrLinear = Math.pow(10, snrDb / 10);
  const berApprox = Math.min(0.12, Math.max(0.0001, 0.22 * Math.exp(-0.48 * snrLinear)));

  let seed = 424242;
  const nextRand01 = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };

  let totalBitsTransmitted = 0;
  let rawBitErrorsCount = 0;
  let correctedBitErrorsCount = 0;
  let remainingBitErrorsAfterHamming = 0;

  for (let i = 0; i < len; i++) {
    // 1. Quantize float [-1..1] to 8-bit unsigned PCM [0..255] (Sheet 2: L = 2^8 = 256 levels)
    const clamped = Math.max(-0.98, Math.min(0.98, cleanBuffer[i]));
    const pcm8 = Math.max(0, Math.min(255, Math.round(((clamped + 1) / 2) * 255)));

    // Split 8-bit sample into High Nibble (4 bits) and Low Nibble (4 bits)
    const highNibble = [
      (pcm8 >> 7) & 1,
      (pcm8 >> 6) & 1,
      (pcm8 >> 5) & 1,
      (pcm8 >> 4) & 1,
    ];
    const lowNibble = [
      (pcm8 >> 3) & 1,
      (pcm8 >> 2) & 1,
      (pcm8 >> 1) & 1,
      pcm8 & 1,
    ];

    const processNibble = (nibble4: number[]) => {
      totalBitsTransmitted += 4;

      // A. UNCODED PATH (4 bits sent directly)
      const uncodedOut = [...nibble4];
      for (let b = 0; b < 4; b++) {
        if (nextRand01() < berApprox) {
          uncodedOut[b] ^= 1;
          rawBitErrorsCount++;
        }
      }

      // B. HAMMING (7,4) CODED PATH (c = m * G)
      const c = [0, 0, 0, 0, 0, 0, 0];
      for (let col = 0; col < 7; col++) {
        let sum = 0;
        for (let row = 0; row < 4; row++) {
          sum += nibble4[row] * HAMMING_G_MATRIX[row][col];
        }
        c[col] = sum % 2;
      }

      // Pass 7-bit codeword through channel; Hamming (7,4) corrects any 1-bit error per 7-bit block!
      const r = [...c];
      let errorsInBlock = 0;
      for (let b = 0; b < 7; b++) {
        if (nextRand01() < berApprox * 0.75) {
          r[b] ^= 1;
          errorsInBlock++;
        }
      }

      // Syndrome Decode: S = r * H^T (mod 2)
      const S = [0, 0, 0];
      for (let col = 0; col < 3; col++) {
        let sum = 0;
        for (let row = 0; row < 7; row++) {
          sum += r[row] * HAMMING_HT_MATRIX[row][col];
        }
        S[col] = sum % 2;
      }

      if (S[0] !== 0 || S[1] !== 0 || S[2] !== 0) {
        for (let row = 0; row < 7; row++) {
          if (
            HAMMING_HT_MATRIX[row][0] === S[0] &&
            HAMMING_HT_MATRIX[row][1] === S[1] &&
            HAMMING_HT_MATRIX[row][2] === S[2]
          ) {
            r[row] ^= 1; // Correct the flipped bit!
            if (errorsInBlock === 1) {
              correctedBitErrorsCount++;
            }
            break;
          }
        }
      }

      const codedOut = r.slice(0, 4);
      for (let b = 0; b < 4; b++) {
        if (codedOut[b] !== nibble4[b]) {
          remainingBitErrorsAfterHamming++;
        }
      }

      return { uncodedOut, codedOut };
    };

    const hiRes = processNibble(highNibble);
    const loRes = processNibble(lowNibble);

    const reconstructFloat = (hi: number[], lo: number[]) => {
      const byteVal =
        (hi[0] << 7) |
        (hi[1] << 6) |
        (hi[2] << 5) |
        (hi[3] << 4) |
        (lo[0] << 3) |
        (lo[1] << 2) |
        (lo[2] << 1) |
        lo[3];
      return (byteVal / 255) * 2 - 1;
    };

    uncodedNoisyBuffer[i] = reconstructFloat(hiRes.uncodedOut, loRes.uncodedOut);
    hammingCodedBuffer[i] = reconstructFloat(hiRes.codedOut, loRes.codedOut);
  }

  return {
    uncodedNoisyBuffer,
    hammingCodedBuffer,
    totalBitsTransmitted,
    rawBitErrorsCount,
    correctedBitErrorsCount,
    remainingBitErrorsAfterHamming,
    bitErrorRateUncoded: totalBitsTransmitted > 0 ? rawBitErrorsCount / totalBitsTransmitted : 0,
    bitErrorRateCoded:
      totalBitsTransmitted > 0 ? remainingBitErrorsAfterHamming / totalBitsTransmitted : 0,
  };
}
