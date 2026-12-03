import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  BookOpen,
  ShieldCheck,
  ShieldAlert,
  Volume2,
  Square,
  Radio,
  Activity,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  Sliders,
  ArrowLeft,
  Cpu,
  Zap,
  Layers,
  Waves,
  Gauge,
} from 'lucide-react';
import {
  HAMMING_G_MATRIX,
  HAMMING_HT_MATRIX,
  LBC63_G_MATRIX,
  LBC63_HT_MATRIX,
  computeLinearBlockCodeStep,
  runCourseChannelCodingAudioSim,
} from '../utils/audioEngine';

interface DigitalCommCourseTabProps {
  txSamples: Float32Array;
  isPlayingAudio: boolean;
  onPlayBuffer: (buffer: Float32Array, label?: string) => void;
  onStopAudio: () => void;
}

type CourseStageId =
  | 'stage0_adc'
  | 'stage1_fec_enc'
  | 'stage2_line_code'
  | 'stage3_qpsk_mod'
  | 'stage4_awgn'
  | 'stage5_matched_filter'
  | 'stage6_qpsk_demod'
  | 'stage7_fec_dec'
  | 'stage8_dac';

// Approximate erf(x) for theoretical QPSK probability of error P(e)
function erfApprox(x: number): number {
  const sign = x >= 0 ? 1 : -1;
  const ax = Math.abs(x);
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;
  const t = 1.0 / (1.0 + p * ax);
  const y = 1.0 - (((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t) * Math.exp(-ax * ax);
  return sign * y;
}

export const DigitalCommCourseTab: React.FC<DigitalCommCourseTabProps> = ({
  txSamples,
  isPlayingAudio,
  onPlayBuffer,
  onStopAudio,
}) => {
  const [activeStage, setActiveStage] = useState<CourseStageId>('stage1_fec_enc');

  // Stage 0: Speech Digitization (ADC & PCM) state
  const [pcmBitsNu, setPcmBitsNu] = useState<number>(8); // v bits per sample (3, 4, 8, 16)

  // Stage 1 & 7: Channel Coding state
  const [codingScheme, setCodingScheme] = useState<'7,4' | '6,3'>('7,4');
  const [msgBits, setMsgBits] = useState<number[]>([1, 0, 1, 1]);
  const [flippedBitIdx, setFlippedBitIdx] = useState<number | null>(2);

  // Stage 2 & 5: Line Coding scheme
  const [lineCodingScheme, setLineCodingScheme] = useState<'polar_nrz' | 'manchester'>('polar_nrz');

  // Stage 3 & 6: QPSK selected symbol (00, 01, 10, 11)
  const [selectedDibitIdx, setSelectedDibitIdx] = useState<number>(0);

  // Stage 4, 5, 6, 8 & Top Bar: Channel SNR (dB) and Channel Coding Mode
  const [snrDb, setSnrDb] = useState<number>(4.5);
  const [channelCodingEnabled, setChannelCodingEnabled] = useState<boolean>(true);

  // Linear Block Code calculation for current message & flipped bit
  const lbcDemo = useMemo(
    () => computeLinearBlockCodeStep(codingScheme, msgBits, flippedBitIdx),
    [codingScheme, msgBits, flippedBitIdx]
  );

  // Full audio buffer simulation for the A/B FEC Comparison
  const audioCodingSim = useMemo(
    () => runCourseChannelCodingAudioSim(txSamples, snrDb),
    [txSamples, snrDb]
  );

  // Group encoded codeword bits into QPSK dibits (Q, I)
  const qpskSymbols = useMemo(() => {
    const c = lbcDemo.codeword7Bits;
    const padded = c.length % 2 === 0 ? [...c] : [...c, 0];
    const symbols: {
      index: number;
      qBit: number;
      iBit: number;
      qVolts: number; // +1 or -1
      iVolts: number; // +1 or -1
      phaseDeg: number;
      expression: string;
      phasorLabel: string;
    }[] = [];

    for (let idx = 0; idx < padded.length; idx += 2) {
      const qBit = padded[idx];
      const iBit = padded[idx + 1];
      const iVolts = iBit === 1 ? 1 : -1;
      const qVolts = qBit === 1 ? 1 : -1;
      let phaseDeg = 45;
      let expression = '+sin ωct + cos ωct';
      let phasorLabel = '√2 sin(ωct + 45°)';
      if (qBit === 0 && iBit === 0) {
        phaseDeg = -135;
        expression = '-sin ωct - cos ωct';
        phasorLabel = '√2 sin(ωct - 135°)';
      } else if (qBit === 0 && iBit === 1) {
        phaseDeg = -45;
        expression = '+sin ωct - cos ωct';
        phasorLabel = '√2 sin(ωct - 45°)';
      } else if (qBit === 1 && iBit === 0) {
        phaseDeg = 135;
        expression = '-sin ωct + cos ωct';
        phasorLabel = '√2 sin(ωct + 135°)';
      }
      symbols.push({
        index: idx / 2,
        qBit,
        iBit,
        qVolts,
        iVolts,
        phaseDeg,
        expression,
        phasorLabel,
      });
    }
    return symbols;
  }, [lbcDemo.codeword7Bits]);

  // Theoretical QPSK Metrics
  const qpskTheoryMetrics = useMemo(() => {
    // For QPSK: B = f_b / 2 -> B / f_b = 0.5 -> E_b/N_0 = (C/N) * (B / f_b)
    const cnLinear = Math.pow(10, snrDb / 10);
    const ebNoLinear = cnLinear * 0.5;
    const ebNoDb = 10 * Math.log10(Math.max(1e-6, ebNoLinear));
    const z = Math.sin(Math.PI / 4) * Math.sqrt(2) * Math.sqrt(ebNoLinear);
    const erfcVal = Math.max(0, 1 - erfApprox(z));
    const theoreticalPe = 0.5 * erfcVal;
    return {
      cnLinear,
      ebNoLinear,
      ebNoDb,
      z,
      theoreticalPe,
    };
  }, [snrDb]);

  // Canvas refs for each stage
  const adcCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lineCodingCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const qpskModCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const constellationCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const matchedFilterCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const qpskDemodCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const dacCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Switch between (7,4) and (6,3) presets cleanly
  const handleSelectScheme = (scheme: '7,4' | '6,3') => {
    setCodingScheme(scheme);
    if (scheme === '7,4') {
      setMsgBits([1, 0, 1, 1]);
      setFlippedBitIdx(2);
    } else {
      setMsgBits([1, 0, 1]);
      setFlippedBitIdx(2);
    }
    setSelectedDibitIdx(0);
  };

  // ==========================================================================
  // STAGE 0 CANVAS: Speech Digitization (ADC: Sampling & Uniform Quantization)
  // ==========================================================================
  useEffect(() => {
    if (activeStage !== 'stage0_adc') return;
    const canvas = adcCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#070b14';
    ctx.fillRect(0, 0, w, h);

    const padL = 56;
    const padR = 24;
    const padT = 26;
    const padB = 34;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const midY = padT + plotH / 2;

    const qLevels = Math.pow(2, pcmBitsNu);
    const visualGridLevels = Math.min(16, qLevels);

    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 1;
    for (let i = 0; i <= visualGridLevels; i++) {
      const y = padT + (i / visualGridLevels) * plotH;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
    }

    ctx.strokeStyle = '#334155';
    ctx.beginPath();
    ctx.moveTo(padL, midY);
    ctx.lineTo(w - padR, midY);
    ctx.stroke();

    const analogFn = (normT: number) =>
      0.62 * Math.sin(2 * Math.PI * 1.5 * normT) +
      0.28 * Math.cos(2 * Math.PI * 3.0 * normT - 0.4);

    // 1. Continuous analog waveform m(t)
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    for (let px = 0; px <= plotW; px++) {
      const normT = px / plotW;
      const val = analogFn(normT);
      const y = midY - val * (plotH * 0.45);
      if (px === 0) ctx.moveTo(padL + px, y);
      else ctx.lineTo(padL + px, y);
    }
    ctx.stroke();

    // 2. Sample at N_s = 16 Nyquist instants and quantize to q = 2^v levels
    const numSamples = 16;
    const quantizeVal = (v: number) => {
      const clamped = Math.max(-1, Math.min(1, v));
      const step = 2 / qLevels;
      return Math.round(clamped / step) * step;
    };

    ctx.strokeStyle = '#10b981';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    for (let s = 0; s < numSamples; s++) {
      const t0 = s / numSamples;
      const t1 = (s + 1) / numSamples;
      const qv = quantizeVal(analogFn(t0));
      const x0 = padL + t0 * plotW;
      const x1 = padL + t1 * plotW;
      const y = midY - qv * (plotH * 0.45);
      if (s === 0) ctx.moveTo(x0, y);
      else ctx.lineTo(x0, y);
      ctx.lineTo(x1, y);
    }
    ctx.stroke();

    for (let s = 0; s < numSamples; s++) {
      const t0 = s / numSamples;
      const rawV = analogFn(t0);
      const qv = quantizeVal(rawV);
      const x = padL + t0 * plotW;
      const yRaw = midY - rawV * (plotH * 0.45);
      const yQuant = midY - qv * (plotH * 0.45);

      ctx.strokeStyle = '#f43f5e';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x, yRaw);
      ctx.lineTo(x, yQuant);
      ctx.stroke();

      ctx.fillStyle = '#f59e0b';
      ctx.beginPath();
      ctx.arc(x, yQuant, 4, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.font = 'bold 11px monospace';
    ctx.fillStyle = '#38bdf8';
    ctx.fillText('── Analog Speech m(t)', padL + 8, 17);
    ctx.fillStyle = '#10b981';
    ctx.fillText(`── Quantized PCM Staircase x_q(t) [q = ${qLevels} levels]`, padL + 175, 17);
    ctx.fillStyle = '#f43f5e';
    ctx.fillText('│ Quantization Error ε', padL + 500, 17);

    ctx.fillStyle = '#94a3b8';
    ctx.fillText('+xmax', 8, padT + 10);
    ctx.fillText('0 V', 18, midY + 4);
    ctx.fillText('-xmax', 8, padT + plotH);
    ctx.fillText('Nyquist Sampling Instants n·Ts (fs = 16 kHz >= 2·fmax)', padL + 160, h - 10);
  }, [activeStage, pcmBitsNu]);

  // ==========================================================================
  // STAGE 2 CANVAS: Line Coding / Baseband Pulse Shaping (Polar NRZ vs Manchester)
  // ==========================================================================
  useEffect(() => {
    if (activeStage !== 'stage2_line_code') return;
    const canvas = lineCodingCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#070b14';
    ctx.fillRect(0, 0, w, h);

    const bits = lbcDemo.codeword7Bits;
    const nBits = bits.length;
    const padL = 62;
    const padR = 24;
    const padT = 36;
    const padB = 34;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const midY = padT + plotH / 2;
    const highY = padT + plotH * 0.16;
    const lowY = padT + plotH * 0.84;
    const bitW = plotW / nBits;

    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, midY);
    ctx.lineTo(w - padR, midY);
    ctx.stroke();

    ctx.font = 'bold 12px monospace';
    for (let i = 0; i <= nBits; i++) {
      const x = padL + i * bitW;
      ctx.strokeStyle = '#1e293b';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, h - padB);
      ctx.stroke();
      ctx.setLineDash([]);

      if (i < nBits) {
        const b = bits[i];
        ctx.fillStyle = i < lbcDemo.k ? '#38bdf8' : '#c084fc';
        ctx.fillText(`c[${i}]=${b}`, x + bitW * 0.25, 22);
      }
    }

    ctx.strokeStyle = lineCodingScheme === 'polar_nrz' ? '#10b981' : '#f59e0b';
    ctx.lineWidth = 3;
    ctx.beginPath();

    for (let i = 0; i < nBits; i++) {
      const b = bits[i];
      const x0 = padL + i * bitW;
      const xMid = x0 + bitW * 0.5;
      const x1 = x0 + bitW;

      if (lineCodingScheme === 'polar_nrz') {
        const y = b === 1 ? highY : lowY;
        if (i === 0) ctx.moveTo(x0, y);
        else ctx.lineTo(x0, y);
        ctx.lineTo(x1, y);
      } else {
        const yFirst = b === 1 ? highY : lowY;
        const ySecond = b === 1 ? lowY : highY;
        if (i === 0) ctx.moveTo(x0, yFirst);
        else ctx.lineTo(x0, yFirst);
        ctx.lineTo(xMid, yFirst);
        ctx.lineTo(xMid, ySecond);
        ctx.lineTo(x1, ySecond);
      }
    }
    ctx.stroke();

    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 11px monospace';
    ctx.fillText('+V (+A)', 8, highY + 4);
    ctx.fillText('0 V (DC)', 8, midY + 4);
    ctx.fillText('-V (-A)', 8, lowY + 4);
    ctx.fillText(
      lineCodingScheme === 'polar_nrz'
        ? 'Polar NRZ: Bit 1 -> +V, Bit 0 -> -V (Full-period rectangular pulse T_b)'
        : 'Manchester Split-Phase: Mid-bit transition in every bit cell -> Zero DC & Self-Clocking',
      padL + 40,
      h - 10
    );
  }, [activeStage, lbcDemo, lineCodingScheme]);

  // ==========================================================================
  // STAGE 3 CANVAS: QPSK Modulator Waveforms (I, Q, and Passband s(t))
  // ==========================================================================
  useEffect(() => {
    if (activeStage !== 'stage3_qpsk_mod') return;
    const canvas = qpskModCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#070b14';
    ctx.fillRect(0, 0, w, h);

    const numSyms = qpskSymbols.length;
    const padL = 70;
    const padR = 20;
    const plotW = w - padL - padR;
    const symW = plotW / numSyms;

    const rows = [
      { label: 'I-Channel', sub: '±sin(ωct)', yMid: 52, amp: 28, color: '#38bdf8' },
      { label: 'Q-Channel', sub: '±cos(ωct)', yMid: 132, amp: 28, color: '#c084fc' },
      { label: 'QPSK RF s(t)', sub: 'I + Q', yMid: 215, amp: 34, color: '#10b981' },
    ];

    for (let s = 0; s <= numSyms; s++) {
      const x = padL + s * symW;
      ctx.strokeStyle =
        s === selectedDibitIdx || s === selectedDibitIdx + 1 ? '#f59e0b' : '#1e293b';
      ctx.lineWidth = s === selectedDibitIdx || s === selectedDibitIdx + 1 ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(x, 12);
      ctx.lineTo(x, h - 16);
      ctx.stroke();

      if (s < numSyms) {
        const sym = qpskSymbols[s];
        ctx.fillStyle = s === selectedDibitIdx ? '#f59e0b' : '#94a3b8';
        ctx.font = 'bold 11px monospace';
        ctx.fillText(
          `S${s + 1}: Q=${sym.qBit},I=${sym.iBit} (${sym.phaseDeg > 0 ? '+' : ''}${sym.phaseDeg}°)`,
          x + 8,
          16
        );
      }
    }

    rows.forEach((r, rIdx) => {
      ctx.strokeStyle = '#1e293b';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, r.yMid);
      ctx.lineTo(w - padR, r.yMid);
      ctx.stroke();

      ctx.fillStyle = r.color;
      ctx.font = 'bold 11px monospace';
      ctx.fillText(r.label, 6, r.yMid - 4);
      ctx.fillStyle = '#64748b';
      ctx.font = '10px monospace';
      ctx.fillText(r.sub, 6, r.yMid + 10);

      ctx.strokeStyle = r.color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let px = 0; px <= plotW; px++) {
        const sIdx = Math.min(numSyms - 1, Math.floor((px / plotW) * numSyms));
        const localNorm = (px / plotW) * numSyms - sIdx;
        const sym = qpskSymbols[sIdx];
        const wt = 2 * Math.PI * 2 * localNorm;

        let val = 0;
        if (rIdx === 0) {
          val = sym.iVolts * Math.sin(wt);
        } else if (rIdx === 1) {
          val = sym.qVolts * Math.cos(wt);
        } else {
          val = (sym.iVolts * Math.sin(wt) + sym.qVolts * Math.cos(wt)) / Math.SQRT2;
        }

        const y = r.yMid - val * r.amp;
        if (px === 0) ctx.moveTo(padL + px, y);
        else ctx.lineTo(padL + px, y);
      }
      ctx.stroke();
    });
  }, [activeStage, qpskSymbols, selectedDibitIdx]);

  // ==========================================================================
  // STAGE 4 CANVAS: AWGN Channel & QPSK Constellation Diagram
  // ==========================================================================
  useEffect(() => {
    if (activeStage !== 'stage4_awgn') return;
    const canvas = constellationCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#070b14';
    ctx.fillRect(0, 0, w, h);

    const cx = w / 2;
    const cy = h / 2;
    const radius = Math.min(w, h) * 0.34;

    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = '#475569';
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.moveTo(16, cy);
    ctx.lineTo(w - 16, cy);
    ctx.moveTo(cx, 16);
    ctx.lineTo(cx, h - 16);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 11px monospace';
    ctx.fillText('I-Axis (+sin ωct)', w - 125, cy - 8);
    ctx.fillText('Q-Axis (+cos ωct)', cx + 8, 22);

    const snrLin = Math.pow(10, snrDb / 10);
    const sigma = 0.72 / Math.sqrt(snrLin);
    let seed = 13579;
    const randNorm = () => {
      seed = (seed * 16807) % 2147483647;
      const u1 = Math.max(1e-6, seed / 2147483647);
      seed = (seed * 16807) % 2147483647;
      const u2 = seed / 2147483647;
      return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    };

    const centroids = [
      { q: 1, i: 1, ix: 1, qy: 1, label: '11 (+45°)', color: '#10b981' },
      { q: 1, i: 0, ix: -1, qy: 1, label: '10 (+135°)', color: '#38bdf8' },
      { q: 0, i: 0, ix: -1, qy: -1, label: '00 (-135°)', color: '#f59e0b' },
      { q: 0, i: 1, ix: 1, qy: -1, label: '01 (-45°)', color: '#c084fc' },
    ];

    centroids.forEach((c) => {
      const baseI = c.ix / Math.SQRT2;
      const baseQ = c.qy / Math.SQRT2;
      for (let p = 0; p < 32; p++) {
        const ni = baseI + randNorm() * sigma;
        const nq = baseQ + randNorm() * sigma;
        const px = cx + ni * radius;
        const py = cy - nq * radius;
        const crossedBoundary = ni * c.ix < 0 || nq * c.qy < 0;

        ctx.fillStyle = crossedBoundary ? '#f43f5e' : c.color + '88';
        ctx.beginPath();
        ctx.arc(px, py, crossedBoundary ? 3.5 : 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
    });

    centroids.forEach((c) => {
      const px = cx + (c.ix / Math.SQRT2) * radius;
      const py = cy - (c.qy / Math.SQRT2) * radius;

      ctx.strokeStyle = c.color + '44';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(px, py, radius * Math.sin(Math.PI / 4), 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = '#0f172a';
      ctx.strokeStyle = c.color;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(px, py, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = c.color;
      ctx.font = 'bold 11px monospace';
      ctx.fillText(c.label, px + (c.ix > 0 ? 10 : -68), py + (c.qy > 0 ? -10 : 18));
    });
  }, [activeStage, snrDb]);

  // ==========================================================================
  // STAGE 5 CANVAS: Matched Filter h(t) = k*g(T-t) & Peak Sampling at t = T
  // ==========================================================================
  useEffect(() => {
    if (activeStage !== 'stage5_matched_filter') return;
    const canvas = matchedFilterCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#070b14';
    ctx.fillRect(0, 0, w, h);

    const padL = 58;
    const padR = 26;
    const padT = 28;
    const padB = 34;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const baseLineY = padT + plotH * 0.72;

    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, baseLineY);
    ctx.lineTo(w - padR, baseLineY);
    ctx.moveTo(padL, padT);
    ctx.lineTo(padL, h - padB);
    ctx.stroke();

    const xT2 = padL + plotW * 0.25;
    const xT = padL + plotW * 0.5;
    const x3T2 = padL + plotW * 0.75;
    const x2T = padL + plotW;

    ctx.strokeStyle = '#10b981';
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(xT, padT);
    ctx.lineTo(xT, h - padB);
    ctx.stroke();
    ctx.setLineDash([]);

    const snrLin = Math.pow(10, snrDb / 10);
    const noiseScale = 0.28 / Math.sqrt(snrLin);

    // 1. Noisy input r(t) = g(t) + w(t) on [0, T]
    ctx.strokeStyle = '#f43f5e99';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let px = 0; px <= plotW; px++) {
      const tNorm = (px / plotW) * 2;
      let gVal = 0;
      if (tNorm <= 1.0) {
        if (lineCodingScheme === 'polar_nrz') {
          gVal = 0.45;
        } else {
          gVal = tNorm <= 0.5 ? 0.35 : -0.35;
        }
      }
      const pseudoNoise =
        (Math.sin(px * 0.65) * 0.5 + Math.cos(px * 1.37) * 0.5) * noiseScale;
      const y = baseLineY - (gVal + pseudoNoise) * (plotH * 0.62);
      if (px === 0) ctx.moveTo(padL + px, y);
      else ctx.lineTo(padL + px, y);
    }
    ctx.stroke();

    // 2. Ideal transmitted pulse g(t) on [0, T]
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    if (lineCodingScheme === 'polar_nrz') {
      const yTop = baseLineY - 0.45 * (plotH * 0.62);
      ctx.moveTo(padL, baseLineY);
      ctx.lineTo(padL, yTop);
      ctx.lineTo(xT, yTop);
      ctx.lineTo(xT, baseLineY);
    } else {
      const yPos = baseLineY - 0.35 * (plotH * 0.62);
      const yNeg = baseLineY + 0.35 * (plotH * 0.62);
      ctx.moveTo(padL, baseLineY);
      ctx.lineTo(padL, yPos);
      ctx.lineTo(xT2, yPos);
      ctx.lineTo(xT2, yNeg);
      ctx.lineTo(xT, yNeg);
      ctx.lineTo(xT, baseLineY);
    }
    ctx.stroke();

    // 3. Matched Filter Convolution Output y(t) = r(t) * h(t) over [0, 2T]
    ctx.strokeStyle = '#10b981';
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (let px = 0; px <= plotW; px++) {
      const tNorm = (px / plotW) * 2;
      let idealConv = 0;
      if (lineCodingScheme === 'polar_nrz') {
        idealConv = tNorm <= 1 ? tNorm * 0.92 : (2 - tNorm) * 0.92;
      } else {
        if (tNorm <= 0.5) {
          idealConv = -(tNorm / 0.5) * 0.38;
        } else if (tNorm <= 1.0) {
          idealConv = -0.38 + ((tNorm - 0.5) / 0.5) * (0.85 + 0.38);
        } else if (tNorm <= 1.5) {
          idealConv = 0.85 - ((tNorm - 1.0) / 0.5) * (0.85 + 0.38);
        } else {
          idealConv = -0.38 + ((tNorm - 1.5) / 0.5) * 0.38;
        }
      }
      const residualRipple = Math.sin(px * 0.19) * (noiseScale * 0.14);
      const y = baseLineY - (idealConv + residualRipple) * (plotH * 0.62);
      if (px === 0) ctx.moveTo(padL + px, y);
      else ctx.lineTo(padL + px, y);
    }
    ctx.stroke();

    const peakNorm = lineCodingScheme === 'polar_nrz' ? 0.92 : 0.85;
    const peakY = baseLineY - peakNorm * (plotH * 0.62);
    ctx.fillStyle = '#10b981';
    ctx.beginPath();
    ctx.arc(xT, peakY, 6, 0, Math.PI * 2);
    ctx.fill();

    ctx.font = 'bold 11px monospace';
    ctx.fillStyle = '#10b981';
    ctx.fillText(
      lineCodingScheme === 'polar_nrz'
        ? 'Optimal Sampling (t = T) ➔ Peak = k·A²·T (Rectangular Pulse)'
        : 'Optimal Sampling (t = T) ➔ Peak = A²·T / 4 (Manchester Split-Phase)',
      xT - 150,
      peakY - 12
    );

    ctx.fillStyle = '#94a3b8';
    ctx.fillText('t = 0', padL - 10, h - 10);
    ctx.fillText('t = T/2', xT2 - 18, h - 10);
    ctx.fillStyle = '#10b981';
    ctx.fillText('t = T (Sampling Instant)', xT - 65, h - 10);
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('t = 3T/2', x3T2 - 22, h - 10);
    ctx.fillText('t = 2T', x2T - 30, h - 10);
  }, [activeStage, snrDb, lineCodingScheme]);

  // ==========================================================================
  // STAGE 6 CANVAS: Coherent QPSK Demodulator & LPF Decision Slicer
  // ==========================================================================
  useEffect(() => {
    if (activeStage !== 'stage6_qpsk_demod') return;
    const canvas = qpskDemodCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#070b14';
    ctx.fillRect(0, 0, w, h);

    const sym = qpskSymbols[selectedDibitIdx] || qpskSymbols[0];
    const padL = 75;
    const padR = 24;
    const plotW = w - padL - padR;

    const snrLin = Math.pow(10, snrDb / 10);
    const noiseAmp = 0.25 / Math.sqrt(snrLin);

    const branches = [
      {
        title: `I-Branch: r(t)×sin(ωct) ➔ LPF = ${sym.iBit === 1 ? '+1/2 V (Logic 1)' : '-1/2 V (Logic 0)'}`,
        sign: sym.iVolts,
        yMid: 65,
        amp: 36,
        color: '#38bdf8',
      },
      {
        title: `Q-Branch: r(t)×cos(ωct) ➔ LPF = ${sym.qBit === 1 ? '+1/2 V (Logic 1)' : '-1/2 V (Logic 0)'}`,
        sign: sym.qVolts,
        yMid: 175,
        amp: 36,
        color: '#c084fc',
      },
    ];

    branches.forEach((b) => {
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, b.yMid);
      ctx.lineTo(w - padR, b.yMid);
      ctx.stroke();

      ctx.fillStyle = b.color;
      ctx.font = 'bold 11px monospace';
      ctx.fillText(b.title, padL, b.yMid - 42);
      ctx.fillStyle = '#94a3b8';
      ctx.fillText('+0.5V', 14, b.yMid - b.amp * 0.5 + 4);
      ctx.fillText(' 0.0V (Threshold)', 6, b.yMid + 4);
      ctx.fillText('-0.5V', 14, b.yMid + b.amp * 0.5 + 4);

      // 1. Pre-LPF product detector signal containing 2*w_c double-frequency ripple
      ctx.strokeStyle = b.color + '55';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let px = 0; px <= plotW; px++) {
        const normT = px / plotW;
        const wt = 2 * Math.PI * 2 * normT;
        const doubleFreqVal =
          0.5 * b.sign * (1 - Math.cos(2 * wt)) +
          0.25 * Math.sin(2 * wt) +
          Math.sin(px * 0.9) * noiseAmp;
        const y = b.yMid - doubleFreqVal * b.amp;
        if (px === 0) ctx.moveTo(padL + px, y);
        else ctx.lineTo(padL + px, y);
      }
      ctx.stroke();

      // 2. Post-LPF clean DC level (±1/2 V)
      ctx.strokeStyle = '#10b981';
      ctx.lineWidth = 2.8;
      ctx.beginPath();
      for (let px = 0; px <= plotW; px++) {
        const lpfVal = 0.5 * b.sign + Math.sin(px * 0.08) * (noiseAmp * 0.15);
        const y = b.yMid - lpfVal * b.amp;
        if (px === 0) ctx.moveTo(padL + px, y);
        else ctx.lineTo(padL + px, y);
      }
      ctx.stroke();
    });
  }, [activeStage, qpskSymbols, selectedDibitIdx, snrDb]);

  // ==========================================================================
  // STAGE 8 CANVAS: Audio Reconstruction (DAC Staircase & LPF Smooth Audio)
  // ==========================================================================
  useEffect(() => {
    if (activeStage !== 'stage8_dac') return;
    const canvas = dacCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#070b14';
    ctx.fillRect(0, 0, w, h);

    const padL = 55;
    const padR = 24;
    const padT = 28;
    const padB = 30;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const midY = padT + plotH / 2;

    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, midY);
    ctx.lineTo(w - padR, midY);
    ctx.stroke();

    const startIdx = Math.min(2400, Math.max(0, Math.floor(txSamples.length * 0.15)));
    const count = 90;

    const activeBuf = channelCodingEnabled
      ? audioCodingSim.hammingCodedBuffer
      : audioCodingSim.uncodedNoisyBuffer;

    ctx.strokeStyle = channelCodingEnabled ? '#38bdf888' : '#f43f5e99';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const sample = activeBuf[startIdx + i] || 0;
      const x0 = padL + (i / count) * plotW;
      const x1 = padL + ((i + 1) / count) * plotW;
      const y = midY - sample * (plotH * 0.44);
      if (i === 0) ctx.moveTo(x0, y);
      else ctx.lineTo(x0, y);
      ctx.lineTo(x1, y);
    }
    ctx.stroke();

    ctx.strokeStyle = channelCodingEnabled ? '#10b981' : '#f59e0b';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const sPrev = activeBuf[startIdx + Math.max(0, i - 1)] || 0;
      const sCurr = activeBuf[startIdx + i] || 0;
      const sNext = activeBuf[startIdx + Math.min(count - 1, i + 1)] || 0;
      const smoothed = 0.25 * sPrev + 0.5 * sCurr + 0.25 * sNext;
      const x = padL + ((i + 0.5) / count) * plotW;
      const y = midY - smoothed * (plotH * 0.44);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    ctx.font = 'bold 11px monospace';
    ctx.fillStyle = channelCodingEnabled ? '#38bdf8' : '#f43f5e';
    ctx.fillText(
      channelCodingEnabled
        ? '── DAC Sample & Hold Staircase x_q(t) (FEC Corrected)'
        : '── DAC Sample & Hold Staircase x_q(t) (Uncoded with Bit-Flip Spikes)',
      padL + 10,
      18
    );
    ctx.fillStyle = channelCodingEnabled ? '#10b981' : '#f59e0b';
    ctx.fillText('── Reconstruction LPF Output y_D(t) [fc = W <= fs/2]', padL + 430, 18);
  }, [activeStage, txSamples, audioCodingSim, channelCodingEnabled]);

  const stagesList: {
    id: CourseStageId;
    num: string;
    blockGroup: 'TX CODEC' | 'TX MODEM' | 'CHANNEL' | 'RX MODEM' | 'RX CODEC';
    title: string;
    subRef: string;
    formula: string;
  }[] = [
    {
      id: 'stage0_adc',
      num: 'Stage 0',
      blockGroup: 'TX CODEC',
      title: 'تحويل الصوت لرقمي (ADC & PCM)',
      subRef: 'Sampling & Quantization',
      formula: 'fs ≥ 2·fmax | (S/N)dB = 1.8 + 6ν',
    },
    {
      id: 'stage1_fec_enc',
      num: 'Stage 1',
      blockGroup: 'TX CODEC',
      title: 'تشفير القناة (Linear Block Code)',
      subRef: 'Forward Error Correction',
      formula: 'c = m · G (mod 2) | G = [Ik | P]',
    },
    {
      id: 'stage2_line_code',
      num: 'Stage 2',
      blockGroup: 'TX MODEM',
      title: 'تشكيل النبضات (Line Coding)',
      subRef: 'Baseband Pulse Shaping',
      formula: 'Polar NRZ (±V) / Manchester',
    },
    {
      id: 'stage3_qpsk_mod',
      num: 'Stage 3',
      blockGroup: 'TX MODEM',
      title: 'التضمين الرقمي (QPSK Modulator)',
      subRef: 'Quadrature Carrier TX',
      formula: 's(t) = I(t)sin ωct + Q(t)cos ωct',
    },
    {
      id: 'stage4_awgn',
      num: 'Stage 4',
      blockGroup: 'CHANNEL',
      title: 'قناة الاتصال والضوضاء (AWGN)',
      subRef: 'RF Propagation & Noise',
      formula: 'r(t) = s(t) + w(t) | PSD = N0/2',
    },
    {
      id: 'stage5_matched_filter',
      num: 'Stage 5',
      blockGroup: 'RX MODEM',
      title: 'فلتر التطابق (Matched Filter)',
      subRef: 'Optimal SNR Correlator',
      formula: 'h(t) = k·g(T - t) | Peak at t = T',
    },
    {
      id: 'stage6_qpsk_demod',
      num: 'Stage 6',
      blockGroup: 'RX MODEM',
      title: 'فك التضمين (QPSK Demodulator)',
      subRef: 'Coherent I/Q Slicing',
      formula: '×sin ωct, ×cos ωct ➔ LPF (±1/2 V)',
    },
    {
      id: 'stage7_fec_dec',
      num: 'Stage 7',
      blockGroup: 'RX CODEC',
      title: 'تصحيح الأخطاء (Syndrome Decoder)',
      subRef: 'Parity Check & Recovery',
      formula: 'S = r · H^T (mod 2) ➔ x = r ⊕ e',
    },
    {
      id: 'stage8_dac',
      num: 'Stage 8',
      blockGroup: 'RX CODEC',
      title: 'إعادة بناء الصوت (DAC & LPF)',
      subRef: 'Analog Reconstruction',
      formula: 'Sample & Hold ➔ LPF (fc ≤ fs/2)',
    },
  ];

  // Stage 0 computed metrics
  const stage0Metrics = useMemo(() => {
    const fs = 16000;
    const fmax = 3400;
    const q = Math.pow(2, pcmBitsNu);
    const xmax = 1.0;
    const delta = (2 * xmax) / q;
    const maxError = delta / 2;
    const noisePower = (delta * delta) / 12;
    const sqnrDb = 1.8 + 6 * pcmBitsNu;
    const bitRateR = pcmBitsNu * fs;
    const minPcmBw = 0.5 * bitRateR;
    return {
      fs,
      fmax,
      q,
      delta,
      maxError,
      noisePower,
      sqnrDb,
      bitRateR,
      minPcmBw,
    };
  }, [pcmBitsNu]);

  // All 2^3 = 8 codewords for (6,3) code
  const lbc63AllCodewords = useMemo(() => {
    const rows: { m: number[]; c: number[]; weight: number }[] = [];
    for (let i = 0; i < 8; i++) {
      const m = [(i >> 2) & 1, (i >> 1) & 1, i & 1];
      const step = computeLinearBlockCodeStep('6,3', m, null);
      const weight = step.codeword7Bits.reduce((acc, b) => acc + b, 0);
      rows.push({ m, c: step.codeword7Bits, weight });
    }
    return rows;
  }, []);

  return (
    <div className="space-y-4 text-right p-4" dir="rtl">
      {/* =====================================================================
          1. TOP END-TO-END TRANSCEIVER BANNER (FEC ON/OFF + Live SNR & Metrics)
         ===================================================================== */}
      <div className="bg-gradient-to-l from-indigo-950/90 via-slate-900/95 to-emerald-950/80 border border-indigo-500/40 rounded-2xl p-4 shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-bold bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                <BookOpen className="w-3.5 h-3.5" />
                End-to-End Digital Audio Transceiver Architecture
              </span>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                <Sparkles className="w-3.5 h-3.5" />
                مسار الإشارة المتكامل (Stage 0 ➔ Stage 8)
              </span>
            </div>
            <h2 className="text-base sm:text-lg font-bold text-white">
              معمارية معالجة الإشارة الرقمية والتضمين اللاسلكي للواكي توكي (CODEC &amp; MODEM Pipeline)
            </h2>
            <p className="text-xs text-slate-300 max-w-3xl leading-relaxed">
              محاكاة رياضية وفيزيائية لدورة حياة الإشارة الصوتية من الميكروفون إلى السماعة: رقمنة الصوت{' '}
              <span className="font-mono text-cyan-300">ADC/PCM</span> ➔ تشفير القناة{' '}
              <span className="font-mono text-emerald-300">Linear Block Code</span> ➔ تشكيل النبضات{' '}
              <span className="font-mono text-amber-300">Line Coding</span> ➔ تضمين{' '}
              <span className="font-mono text-purple-300">QPSK</span> ➔ قناة{' '}
              <span className="font-mono text-rose-300">AWGN</span> ➔ فلتر التطابق{' '}
              <span className="font-mono text-emerald-300">Matched Filter</span> ➔ كشف المتلازمة{' '}
              <span className="font-mono text-cyan-300">Syndrome</span> ➔ استعادة الصوت{' '}
              <span className="font-mono text-indigo-300">DAC</span>.
            </p>
          </div>

          {/* Live Corrected Bit Errors & Theoretical P(e) Counter */}
          <div className="flex items-center gap-3 flex-wrap">
            <div className="bg-slate-950/90 border border-emerald-500/40 rounded-xl px-3.5 py-2 text-center shadow-inner">
              <div className="text-[11px] text-slate-400">Bit Errors Corrected (Syndrome FEC)</div>
              <div className="text-lg font-black font-mono text-emerald-400" dir="ltr">
                {channelCodingEnabled
                  ? `${audioCodingSim.correctedBitErrorsCount.toLocaleString()} bits`
                  : '0 (Coding OFF)'}
              </div>
              <div className="text-[10px] text-slate-400 font-mono" dir="ltr">
                BER: {(audioCodingSim.bitErrorRateUncoded * 100).toFixed(2)}% ➔{' '}
                <span className="text-emerald-300 font-bold">
                  {(audioCodingSim.bitErrorRateCoded * 100).toFixed(3)}%
                </span>
              </div>
            </div>

            <div className="bg-slate-950/90 border border-cyan-500/30 rounded-xl px-3.5 py-2 text-center shadow-inner">
              <div className="text-[11px] text-slate-400">QPSK Link Performance</div>
              <div className="text-xs font-bold font-mono text-cyan-300" dir="ltr">
                Eb/N0 = {qpskTheoryMetrics.ebNoDb.toFixed(2)} dB
              </div>
              <div className="text-[10px] text-slate-400 font-mono" dir="ltr">
                Theoretical P(e) = {(qpskTheoryMetrics.theoreticalPe * 100).toFixed(3)}%
              </div>
            </div>
          </div>
        </div>

        {/* Interactive Controls Row: Channel Coding Toggle + SNR Slider + Audio A/B Comparison */}
        <div className="mt-3.5 pt-3 border-t border-slate-800/80 grid grid-cols-1 lg:grid-cols-12 gap-3 items-center">
          {/* 1. Channel Coding ON/OFF Switch */}
          <div className="lg:col-span-4 flex items-center gap-2 bg-slate-950/70 p-2 rounded-xl border border-slate-800">
            <button
              onClick={() => setChannelCodingEnabled(false)}
              className={`flex-1 py-2 px-2.5 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 ${
                !channelCodingEnabled
                  ? 'bg-rose-600 text-white shadow-lg shadow-rose-600/30'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
              }`}
            >
              <ShieldAlert className="w-4 h-4" />
              <span>Coding: OFF (بدون حماية)</span>
            </button>
            <button
              onClick={() => setChannelCodingEnabled(true)}
              className={`flex-1 py-2 px-2.5 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 ${
                channelCodingEnabled
                  ? 'bg-emerald-600 text-white shadow-lg shadow-emerald-600/30'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
              }`}
            >
              <ShieldCheck className="w-4 h-4" />
              <span>Coding: ON (Linear Block)</span>
            </button>
          </div>

          {/* 2. Channel SNR (dB) Slider */}
          <div className="lg:col-span-4 bg-slate-950/70 px-3.5 py-2 rounded-xl border border-slate-800">
            <div className="flex items-center justify-between text-xs mb-1">
              <span className="text-slate-300 font-bold flex items-center gap-1.5">
                <Sliders className="w-3.5 h-3.5 text-amber-400" />
                نسبة الإشارة للضوضاء (Channel C/N - SNR):
              </span>
              <span
                className={`font-mono font-bold px-2 py-0.5 rounded ${
                  snrDb <= 3.5
                    ? 'bg-rose-500/20 text-rose-300'
                    : snrDb <= 7.5
                    ? 'bg-amber-500/20 text-amber-300'
                    : 'bg-emerald-500/20 text-emerald-300'
                }`}
                dir="ltr"
              >
                {snrDb.toFixed(1)} dB
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={14}
              step={0.5}
              value={snrDb}
              onChange={(e) => setSnrDb(parseFloat(e.target.value))}
              className="w-full accent-indigo-500 cursor-pointer h-1.5 bg-slate-800 rounded-lg"
            />
          </div>

          {/* 3. Live Audio Playback Buttons */}
          <div className="lg:col-span-4 flex items-center gap-2">
            <button
              onClick={() =>
                onPlayBuffer(
                  audioCodingSim.uncodedNoisyBuffer,
                  `صوت بدون تشفير قناة (SNR = ${snrDb} dB)`
                )
              }
              className="flex-1 py-2 px-3 rounded-xl text-xs font-bold bg-rose-950/80 hover:bg-rose-900/80 text-rose-200 border border-rose-500/40 transition flex items-center justify-center gap-1.5"
            >
              <Volume2 className="w-4 h-4 text-rose-400" />
              <span>سماع بدون Coding</span>
            </button>
            <button
              onClick={() =>
                onPlayBuffer(
                  audioCodingSim.hammingCodedBuffer,
                  `صوت محمي بتشفير Hamming (7,4) (SNR = ${snrDb} dB)`
                )
              }
              className="flex-1 py-2 px-3 rounded-xl text-xs font-bold bg-emerald-950/80 hover:bg-emerald-900/80 text-emerald-200 border border-emerald-500/40 transition flex items-center justify-center gap-1.5"
            >
              <Volume2 className="w-4 h-4 text-emerald-400" />
              <span>سماع مع Coding</span>
            </button>
            {isPlayingAudio && (
              <button
                onClick={onStopAudio}
                className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700"
                title="إيقاف الصوت"
              >
                <Square className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* =====================================================================
          2. 9-STAGE MASTER PIPELINE SELECTOR (STAGE 0 TO STAGE 8)
         ===================================================================== */}
      <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3">
        <div className="flex items-center justify-between mb-2 px-1 flex-wrap gap-2">
          <div className="text-xs font-bold text-slate-300 flex items-center gap-2">
            <Layers className="w-4 h-4 text-indigo-400" />
            <span>
              المخطط الصندوقي العام لنظام الإرسال والاستقبال الرقمي (Master Transceiver Block Diagram): اضغط على أي مرحلة (0 ➔ 8)
            </span>
          </div>
          <div className="flex items-center gap-2 text-[11px]">
            <span className="px-2 py-0.5 rounded bg-cyan-500/10 text-cyan-300 border border-cyan-500/20">
              CODEC (Source &amp; Error Coding)
            </span>
            <span className="px-2 py-0.5 rounded bg-purple-500/10 text-purple-300 border border-purple-500/20">
              MODEM (Line Coding, QPSK &amp; Matched Filter)
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-9 gap-1.5">
          {stagesList.map((st) => {
            const active = activeStage === st.id;
            const groupColor =
              st.blockGroup === 'TX CODEC' || st.blockGroup === 'RX CODEC'
                ? 'text-cyan-400'
                : st.blockGroup === 'CHANNEL'
                ? 'text-rose-400'
                : 'text-purple-400';
            return (
              <button
                key={st.id}
                onClick={() => setActiveStage(st.id)}
                className={`text-right p-2 rounded-xl border transition flex flex-col justify-between ${
                  active
                    ? 'bg-indigo-600/25 border-indigo-400 text-white shadow-lg shadow-indigo-500/10'
                    : 'bg-slate-950/70 border-slate-800/80 text-slate-400 hover:bg-slate-800/50 hover:text-slate-200'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-1 mb-0.5">
                    <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-slate-900 text-indigo-300">
                      {st.num}
                    </span>
                    <span className={`text-[9px] font-mono font-bold ${groupColor}`}>
                      {st.blockGroup}
                    </span>
                  </div>
                  <div className="text-[11px] font-bold text-white leading-snug">{st.title}</div>
                  <div className="text-[9px] text-slate-400 mt-0.5">{st.subRef}</div>
                </div>
                <div
                  className="mt-1.5 pt-1 border-t border-slate-800/80 text-[9px] font-mono text-emerald-300 truncate"
                  dir="ltr"
                >
                  {st.formula}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* =====================================================================
          STAGE 0: SPEECH DIGITIZATION (ADC, NYQUIST SAMPLING & UNIFORM PCM)
         ===================================================================== */}
      {activeStage === 'stage0_adc' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5 bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-cyan-400 bg-cyan-500/10 px-2.5 py-1 rounded-lg border border-cyan-500/20">
                Stage 0 • Speech Digitization (ADC, Sampling &amp; PCM)
              </span>
              <span className="text-xs font-mono text-slate-400" dir="ltr">
                INMP441 I2S Mic ➔ PCM
              </span>
            </div>

            <h3 className="text-base font-bold text-white">
              رقمنة الصوت: أخذ العينات (Nyquist Sampling) والتكميم المنتظم (Uniform Quantization)
            </h3>

            {/* Engineering Insight Box */}
            <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 text-xs text-amber-200 leading-relaxed">
              <div className="font-bold text-amber-300 mb-1">
                💡 التفسير الهندسي والفيزيائي للمرحلة (Engineering Insight):
              </div>
              يقوم الميكروفون الرقمي بتحويل موجة الصوت التماثلية المستمرة{' '}
              <span className="font-mono">m(t)</span> إلى إشارة رقمية عبر 3 عمليات أساسية: أولاً
              تحديد النطاق الترددي بفلتر تمرير منخفض <span className="font-mono">Anti-aliasing LPF</span>{' '}
              لمنع تداخل الترددات، ثم أخذ العينات بتردد <span className="font-mono">fs = 16 kHz</span>{' '}
              بما يحقق شرط نايكويست <span className="font-mono">fs ≥ 2·W</span>، وأخيراً التكميم
              المنتظم <span className="font-mono">Midtread Uniform Quantizer</span> بعدد بتات{' '}
              <span className="font-mono">ν = {pcmBitsNu} bits</span> أي{' '}
              <span className="font-mono">q = 2^ν = {stage0Metrics.q}</span> مستوى، مما يحقق نسبة
              إشارة لضوضاء التكميم{' '}
              <span className="font-mono">(S/N)dB = 1.8 + 6ν = {stage0Metrics.sqnrDb.toFixed(1)} dB</span>.
            </div>

            {/* Selector for Quantization Bits v */}
            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-300 block">
                اختر عدد بتات التكميم لكل عينة (<span className="font-mono">ν bits/sample</span>):
              </label>
              <div className="grid grid-cols-4 gap-2" dir="ltr">
                {[3, 4, 8, 16].map((nu) => (
                  <button
                    key={nu}
                    onClick={() => setPcmBitsNu(nu)}
                    className={`py-2 rounded-xl font-mono text-xs font-bold border transition ${
                      pcmBitsNu === nu
                        ? 'bg-cyan-600/30 border-cyan-400 text-cyan-200 shadow-lg'
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    ν = {nu} bits
                  </button>
                ))}
              </div>
            </div>

            {/* Mathematical Metrics Box */}
            <div className="bg-slate-950/90 border border-slate-800 rounded-xl p-3 space-y-2 text-xs font-mono" dir="ltr">
              <div className="text-cyan-400 font-bold mb-1">
                Sampling &amp; Uniform PCM Mathematical Parameters:
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="bg-slate-900 p-2 rounded-lg border border-slate-800">
                  <div className="text-[10px] text-slate-400">Nyquist Rate (fs ≥ 2W)</div>
                  <div className="text-emerald-300 font-bold">
                    fs = {stage0Metrics.fs} Hz ≥ {2 * stage0Metrics.fmax} Hz
                  </div>
                </div>
                <div className="bg-slate-900 p-2 rounded-lg border border-slate-800">
                  <div className="text-[10px] text-slate-400">Quantization Levels (q = 2^ν)</div>
                  <div className="text-cyan-300 font-bold">
                    q = 2^{pcmBitsNu} = {stage0Metrics.q.toLocaleString()} levels
                  </div>
                </div>
                <div className="bg-slate-900 p-2 rounded-lg border border-slate-800">
                  <div className="text-[10px] text-slate-400">Step Size (δ = 2·xmax / q)</div>
                  <div className="text-amber-300 font-bold">
                    δ = {stage0Metrics.delta.toFixed(5)} V
                  </div>
                </div>
                <div className="bg-slate-900 p-2 rounded-lg border border-slate-800">
                  <div className="text-[10px] text-slate-400">Noise Power (Nq = δ² / 12)</div>
                  <div className="text-rose-300 font-bold">
                    Nq = {stage0Metrics.noisePower.toExponential(3)} W
                  </div>
                </div>
                <div className="bg-slate-900 p-2 rounded-lg border border-slate-800">
                  <div className="text-[10px] text-slate-400">Quantization (S/N)dB = 1.8 + 6ν</div>
                  <div className="text-emerald-400 font-bold">
                    {stage0Metrics.sqnrDb.toFixed(1)} dB
                  </div>
                </div>
                <div className="bg-slate-900 p-2 rounded-lg border border-slate-800">
                  <div className="text-[10px] text-slate-400">Signaling Rate (r = ν·fs) &amp; B_T</div>
                  <div className="text-purple-300 font-bold">
                    r = {(stage0Metrics.bitRateR / 1000).toFixed(0)} kbps | BT ≥{' '}
                    {(stage0Metrics.minPcmBw / 1000).toFixed(0)} kHz
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="lg:col-span-7 bg-slate-900/90 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between space-y-3">
            <div className="flex items-center justify-between">
              <div className="text-sm font-bold text-white flex items-center gap-2">
                <Waves className="w-4 h-4 text-cyan-400" />
                <span>المخطط الزمني لأخذ العينات والتكميم المنتظم (Sampling &amp; Uniform Midtread Quantizer)</span>
              </div>
              <span className="text-xs font-mono text-emerald-300" dir="ltr">
                ε_max = |δ/2| = ±{stage0Metrics.maxError.toFixed(5)} V
              </span>
            </div>

            <canvas
              ref={adcCanvasRef}
              width={680}
              height={265}
              className="w-full h-64 rounded-xl border border-slate-800 bg-slate-950"
            />

            <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-3 text-xs text-slate-300 flex items-center justify-between flex-wrap gap-2">
              <div>
                <span className="font-bold text-cyan-300">التطبيق العملي على بوردة ESP32:</span>{' '}
                الميكروفون <span className="font-mono text-amber-300">INMP441</span> يلتقط الصوت عبر
                بروتوكول I2S بتردد <span className="font-mono">SAMPLE_RATE = 16000 Hz</span> ويُخزن في
                الحزمة كمصفوفة <span className="font-mono text-emerald-300">int16_t pcm[100]</span>.
              </div>
              <button
                onClick={() => setActiveStage('stage1_fec_enc')}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs flex items-center gap-1"
              >
                <span>المرحلة التالية: Stage 1 (Channel Coding)</span>
                <ArrowLeft className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          STAGE 1: CHANNEL CODING (LINEAR BLOCK CODES)
         ===================================================================== */}
      {activeStage === 'stage1_fec_enc' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5 bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-3.5">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <span className="text-xs font-bold text-emerald-400 bg-emerald-500/10 px-2.5 py-1 rounded-lg border border-emerald-500/20">
                Stage 1 • Forward Error Correction (Linear Block Codes)
              </span>
              <div className="flex items-center gap-1 bg-slate-950 p-1 rounded-lg border border-slate-800" dir="ltr">
                <button
                  onClick={() => handleSelectScheme('7,4')}
                  className={`px-2.5 py-1 rounded text-xs font-mono font-bold transition ${
                    codingScheme === '7,4'
                      ? 'bg-emerald-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Hamming (7,4)
                </button>
                <button
                  onClick={() => handleSelectScheme('6,3')}
                  className={`px-2.5 py-1 rounded text-xs font-mono font-bold transition ${
                    codingScheme === '6,3'
                      ? 'bg-emerald-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Linear Block (6,3)
                </button>
              </div>
            </div>

            <h3 className="text-base font-bold text-white">
              تشفير القناة الخطي لحماية البتات: Systematic Linear Block Code ({lbcDemo.n},{' '}
              {lbcDemo.k})
            </h3>

            {/* Engineering Insight Box */}
            <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 text-xs text-amber-200 leading-relaxed">
              <div className="font-bold text-amber-300 mb-1">
                💡 التفسير الهندسي والفيزيائي للمرحلة (Engineering Insight):
              </div>
              لحماية بتات الصوت من التلف أثناء الإرسال اللاسلكي، يتم تقسيم البتات إلى مجموعات طول كل
              منها <span className="font-mono">k = {lbcDemo.k} bits</span> وضربها في مصفوفة التوليد{' '}
              <span className="font-mono">G = [I_{lbcDemo.k} | P]</span> بنظام الجمع الثنائي{' '}
              <span className="font-mono">Modulo-2 (XOR)</span> لإنتاج الكود المحمي{' '}
              <span className="font-mono">c = m · G ({lbcDemo.n} bits)</span>. نظراً لأن أقل مسافة
              هامنج بين أي كودين هي <span className="font-mono">d_min = 3</span>، يستطيع هذا الكود
              اكتشاف حتى <span className="font-mono">d_min - 1 = 2 bits</span> من الأخطاء وتصحيح{' '}
              <span className="font-mono">t = 1 bit</span> تلقائياً في المستقبِل.
            </div>

            {/* Interactive Message Bits m selector */}
            <div className="bg-slate-950/90 border border-slate-800 rounded-xl p-3 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-slate-300">
                  اضغط لتغيير بتات الرسالة الأصلية <span className="font-mono text-cyan-300">m</span>{' '}
                  ({lbcDemo.k} bits):
                </span>
                <button
                  onClick={() => setMsgBits(codingScheme === '7,4' ? [1, 0, 1, 1] : [1, 0, 1])}
                  className="text-[11px] text-indigo-300 hover:underline"
                >
                  استعادة القيمة القياسية ({codingScheme === '7,4' ? '1011' : '101'})
                </button>
              </div>
              <div className="flex items-center justify-center gap-2.5 pt-1" dir="ltr">
                {lbcDemo.message4Bits.map((b, i) => (
                  <button
                    key={i}
                    onClick={() => {
                      const next = [...lbcDemo.message4Bits];
                      next[i] = next[i] ^ 1;
                      setMsgBits(next);
                    }}
                    className={`w-12 h-12 rounded-xl font-mono text-base font-black border transition flex flex-col items-center justify-center ${
                      b === 1
                        ? 'bg-cyan-600/30 border-cyan-400 text-cyan-200 shadow-md'
                        : 'bg-slate-900 border-slate-700 text-slate-300'
                    }`}
                  >
                    <span>{b}</span>
                    <span className="text-[9px] text-slate-400">m{i}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Key Code Metrics */}
            <div className="grid grid-cols-2 gap-2 text-xs font-mono" dir="ltr">
              <div className="bg-slate-950 p-2.5 rounded-xl border border-slate-800">
                <div className="text-[10px] text-slate-400">Code Rate (R = k / n)</div>
                <div className="text-sm font-bold text-cyan-300">
                  R = {lbcDemo.k}/{lbcDemo.n} ({(lbcDemo.codeRate * 100).toFixed(1)}%)
                </div>
              </div>
              <div className="bg-slate-950 p-2.5 rounded-xl border border-slate-800">
                <div className="text-[10px] text-slate-400">Min Hamming Distance (d_min)</div>
                <div className="text-sm font-bold text-emerald-300">d_min = {lbcDemo.dMin}</div>
              </div>
              <div className="bg-slate-950 p-2.5 rounded-xl border border-slate-800">
                <div className="text-[10px] text-slate-400">Error Detection (d_min - 1)</div>
                <div className="text-sm font-bold text-amber-300">
                  {lbcDemo.maxDetectableErrors} bits per block
                </div>
              </div>
              <div className="bg-slate-950 p-2.5 rounded-xl border border-slate-800">
                <div className="text-[10px] text-slate-400">Error Correction ⌊(d_min-1)/2⌋</div>
                <div className="text-sm font-bold text-purple-300">
                  t = {lbcDemo.maxCorrectableErrors} bit per block
                </div>
              </div>
            </div>
          </div>

          {/* Right Panel: Generator Matrix G = [I_k | P] and Encoded Codeword c */}
          <div className="lg:col-span-7 bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-4">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="text-sm font-bold text-white">
                حساب الكود المرسل بالمصفوفات:{' '}
                <span className="font-mono text-emerald-300" dir="ltr">
                  c = m · G (mod 2)
                </span>
              </div>
              <span className="text-xs font-mono text-slate-400" dir="ltr">
                G = [ I_{lbcDemo.k} ({lbcDemo.k}×{lbcDemo.k}) | P ({lbcDemo.k}×
                {lbcDemo.n - lbcDemo.k}) ]
              </span>
            </div>

            {/* Matrix G visual table */}
            <div className="bg-slate-950/90 border border-slate-800 rounded-xl p-3 overflow-x-auto" dir="ltr">
              <div className="text-xs font-mono text-slate-400 mb-2">
                Systematic Generator Matrix G ({lbcDemo.k}×{lbcDemo.n}):
              </div>
              <table className="w-full text-center font-mono text-xs border-collapse">
                <thead>
                  <tr className="text-slate-400 border-b border-slate-800">
                    <th className="py-1 px-2 text-left">Row (m_i)</th>
                    {Array.from({ length: lbcDemo.n }, (_, col) => (
                      <th
                        key={col}
                        className={`py-1 px-2 ${
                          col < lbcDemo.k ? 'text-cyan-400' : 'text-purple-400'
                        }`}
                      >
                        {col < lbcDemo.k ? `I_${col + 1}` : `P_${col - lbcDemo.k + 1}`}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {(codingScheme === '7,4' ? HAMMING_G_MATRIX : LBC63_G_MATRIX).map((row, rIdx) => {
                    const mActive = lbcDemo.message4Bits[rIdx] === 1;
                    return (
                      <tr
                        key={rIdx}
                        className={`border-b border-slate-900 ${
                          mActive ? 'bg-cyan-500/10 text-white font-bold' : 'text-slate-500'
                        }`}
                      >
                        <td className="py-1.5 px-2 text-left">
                          m[{rIdx}] ={' '}
                          <span className={mActive ? 'text-cyan-300' : 'text-slate-500'}>
                            {lbcDemo.message4Bits[rIdx]}
                          </span>
                        </td>
                        {row.map((val, cIdx) => (
                          <td
                            key={cIdx}
                            className={`py-1.5 px-2 ${
                              cIdx === lbcDemo.k ? 'border-l border-slate-700' : ''
                            } ${
                              mActive
                                ? cIdx < lbcDemo.k
                                  ? 'text-cyan-300'
                                  : 'text-purple-300'
                                : ''
                            }`}
                          >
                            {val}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Resulting Codeword c = [ m | p ] */}
            <div className="bg-slate-950/90 border border-emerald-500/30 rounded-xl p-3.5 space-y-2" dir="ltr">
              <div className="flex items-center justify-between text-xs font-mono">
                <span className="text-emerald-300 font-bold">
                  Output Codeword: c = m · G (mod 2) = [ {lbcDemo.codeword7Bits.join('  ')} ]
                </span>
                <span className="text-slate-400">
                  Systematic Format: [ Message ({lbcDemo.k} bits) | Parity (
                  {lbcDemo.n - lbcDemo.k} bits) ]
                </span>
              </div>
              <div className="flex items-center justify-center gap-2 pt-1">
                {lbcDemo.codeword7Bits.map((bit, idx) => {
                  const isData = idx < lbcDemo.k;
                  return (
                    <div
                      key={idx}
                      className={`px-3 py-2 rounded-xl border font-mono text-center ${
                        isData
                          ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-200'
                          : 'bg-purple-500/15 border-purple-500/40 text-purple-200'
                      }`}
                    >
                      <div className="text-base font-black">{bit}</div>
                      <div className="text-[10px] opacity-80">
                        {isData ? `m${idx}` : `p${idx - lbcDemo.k}`}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* If (6,3) is active, show table of all 2^3 = 8 codewords and Hamming weights */}
            {codingScheme === '6,3' && (
              <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-3 text-xs font-mono" dir="ltr">
                <div className="text-amber-300 font-bold mb-1.5">
                  All 2³ = 8 Valid Codewords &amp; Hamming Weights (d_min = min non-zero weight = 3):
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                  {lbc63AllCodewords.map((row, idx) => (
                    <div
                      key={idx}
                      className="bg-slate-900 px-2 py-1 rounded border border-slate-800 flex items-center justify-between"
                    >
                      <span className="text-cyan-300">{row.m.join('')}</span>
                      <span className="text-slate-500">➔</span>
                      <span className="text-emerald-300">{row.c.join('')}</span>
                      <span className="text-amber-300 text-[10px]">w={row.weight}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* =====================================================================
          STAGE 2: LINE CODING / BASEBAND PULSE SHAPING
         ===================================================================== */}
      {activeStage === 'stage2_line_code' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5 bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-purple-400 bg-purple-500/10 px-2.5 py-1 rounded-lg border border-purple-500/20">
                Stage 2 • Baseband Pulse Shaping (Line Coding)
              </span>
              <span className="text-xs font-mono text-slate-400" dir="ltr">
                Logical Bits ➔ g(t)
              </span>
            </div>

            <h3 className="text-base font-bold text-white">
              تشكيل النبضات في النطاق الأساسي (Baseband Line Coding: Polar NRZ vs. Manchester)
            </h3>

            {/* Engineering Insight Box */}
            <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 text-xs text-amber-200 leading-relaxed">
              <div className="font-bold text-amber-300 mb-1">
                💡 التفسير الهندسي والفيزيائي للمرحلة (Engineering Insight):
              </div>
              تحول هذه المرحلة البتات المنطقية المجردة <span className="font-mono">{'{0, 1}'}</span>{' '}
              إلى نبضات جهد فيزيائية مستمرة <span className="font-mono">g(t)</span>: في نظام{' '}
              <span className="font-mono">Polar NRZ</span> يُمثل البت 1 بجهد موجب{' '}
              <span className="font-mono">+V</span> والبت 0 بجهد سالب{' '}
              <span className="font-mono">-V</span> طوال زمن البت، بينما في نظام{' '}
              <span className="font-mono">Manchester Split-Phase</span> يحدث انتقال جهد في منتصف كل
              بت، مما يلغي مركبة التيار المستمر <span className="font-mono">Zero DC Component</span>{' '}
              ويوفر تزامناً ذاتياً للساعة <span className="font-mono">Self-Clocking</span>.
            </div>

            {/* Scheme Toggle */}
            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-300 block">
                اختر نظام تشكيل النبضات (يؤثر أيضاً على شكل خرج فلتر التطابق في Stage 5):
              </label>
              <div className="grid grid-cols-2 gap-2" dir="ltr">
                <button
                  onClick={() => setLineCodingScheme('polar_nrz')}
                  className={`p-2.5 rounded-xl border text-left font-mono text-xs transition ${
                    lineCodingScheme === 'polar_nrz'
                      ? 'bg-emerald-600/25 border-emerald-400 text-emerald-200 shadow-lg'
                      : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                  }`}
                >
                  <div className="font-bold">1. Polar NRZ</div>
                  <div className="text-[10px] opacity-80">1 ➔ +V | 0 ➔ -V (Rectangular)</div>
                </button>
                <button
                  onClick={() => setLineCodingScheme('manchester')}
                  className={`p-2.5 rounded-xl border text-left font-mono text-xs transition ${
                    lineCodingScheme === 'manchester'
                      ? 'bg-amber-600/25 border-amber-400 text-amber-200 shadow-lg'
                      : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                  }`}
                >
                  <div className="font-bold">2. Manchester Encoding</div>
                  <div className="text-[10px] opacity-80">Zero DC &amp; Built-in Clock Sync</div>
                </button>
              </div>
            </div>

            {/* Technical Comparison Table */}
            <div className="bg-slate-950/90 border border-slate-800 rounded-xl p-3 text-xs font-mono space-y-1.5" dir="ltr">
              <div className="text-purple-300 font-bold mb-1">Line Coding Engineering Properties:</div>
              <div className="flex justify-between border-b border-slate-900 pb-1">
                <span className="text-slate-400">Active Codeword c:</span>
                <span className="text-cyan-300 font-bold">[{lbcDemo.codeword7Bits.join(' ')}]</span>
              </div>
              <div className="flex justify-between border-b border-slate-900 pb-1">
                <span className="text-slate-400">DC Component:</span>
                <span className="text-emerald-300">
                  {lineCodingScheme === 'manchester'
                    ? '0 V (Guaranteed Zero DC for any bit sequence)'
                    : 'Non-zero if 1s ≠ 0s'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Matched Filter Peak (Stage 5):</span>
                <span className="text-amber-300">
                  {lineCodingScheme === 'polar_nrz' ? 'Peak = A²·T' : 'Peak = A²·T / 4'}
                </span>
              </div>
            </div>
          </div>

          <div className="lg:col-span-7 bg-slate-900/90 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between space-y-3">
            <div className="flex items-center justify-between">
              <div className="text-sm font-bold text-white flex items-center gap-2">
                <Activity className="w-4 h-4 text-emerald-400" />
                <span>شكل النبضات الكهربائية في النطاق الأساسي Baseband Pulse Waveform g(t)</span>
              </div>
              <span className="text-xs font-mono text-amber-300" dir="ltr">
                {lineCodingScheme === 'polar_nrz' ? 'Polar NRZ (±V)' : 'Manchester Split-Phase'}
              </span>
            </div>

            <canvas
              ref={lineCodingCanvasRef}
              width={680}
              height={250}
              className="w-full h-60 rounded-xl border border-slate-800 bg-slate-950"
            />

            <div className="flex items-center justify-between text-xs text-slate-400 bg-slate-950/80 p-3 rounded-xl border border-slate-800">
              <span>
                لاحظ كيف يتحول كل بت في الكود{' '}
                <span className="font-mono text-cyan-300">c = [{lbcDemo.codeword7Bits.join('')}]</span>{' '}
                إلى نبضة جهد مستمرة تدخل على المرحلة التالية (QPSK Modulator).
              </span>
              <button
                onClick={() => setActiveStage('stage3_qpsk_mod')}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs flex items-center gap-1 shrink-0"
              >
                <span>Stage 3: QPSK Modulation</span>
                <ArrowLeft className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          STAGE 3: DIGITAL MODULATION (QPSK RF TRANSMITTER)
         ===================================================================== */}
      {activeStage === 'stage3_qpsk_mod' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5 bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-3.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-purple-400 bg-purple-500/10 px-2.5 py-1 rounded-lg border border-purple-500/20">
                Stage 3 • Quadrature Phase Shift Keying (QPSK TX)
              </span>
              <span className="text-xs font-mono text-emerald-300" dir="ltr">
                M = 4 | N = log2(4) = 2 bits/sym
              </span>
            </div>

            <h3 className="text-base font-bold text-white">
              التضمين التربيعي الطوري (QPSK Transmitter: Bit Splitter, Balanced Modulators &amp; Linear Summer)
            </h3>

            {/* Engineering Insight Box */}
            <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 text-xs text-amber-200 leading-relaxed">
              <div className="font-bold text-amber-300 mb-1">
                💡 التفسير الهندسي والفيزيائي للمرحلة (Engineering Insight):
              </div>
              يقوم مقسم البتات <span className="font-mono">Bit Splitter</span> بتوزيع تدفق البتات إلى
              قناتين متعامدتين بنصف السرعة <span className="font-mono">fb/2</span>: قناة الطور{' '}
              <span className="font-mono">I-channel</span> وتُضرب في الحامل{' '}
              <span className="font-mono">sin(ωct)</span>، وقناة التربيع{' '}
              <span className="font-mono">Q-channel</span> وتُضرب في{' '}
              <span className="font-mono">cos(ωct)</span>، ثم يُجمعان خطياً في{' '}
              <span className="font-mono">Linear Summer</span>. يحمل كل رمز هوائي{' '}
              <span className="font-mono">2 bits (Dibit)</span>، مما يخفض معدل الرموز وأقل عرض نطاق
              مطلوب إلى النصف <span className="font-mono">B = fb/2</span> ويرفع كفاءة استخدام الطيف
              إلى <span className="font-mono">Bη = 2 bits/sec/Hz</span>.
            </div>

            {/* QPSK Truth Table */}
            <div className="bg-slate-950/90 border border-slate-800 rounded-xl p-3 text-xs font-mono" dir="ltr">
              <div className="text-purple-300 font-bold mb-1.5">
                QPSK Constellation Truth Table &amp; Output Phasors:
              </div>
              <table className="w-full text-center border-collapse">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400 text-[11px]">
                    <th className="py-1">Q</th>
                    <th className="py-1">I</th>
                    <th className="py-1">Linear Summer Output</th>
                    <th className="py-1">Phasor / Phase</th>
                  </tr>
                </thead>
                <tbody className="text-[11px]">
                  {[
                    { q: 0, i: 0, sum: '-sin ωct - cos ωct', ph: '√2 sin(ωct - 135°)' },
                    { q: 0, i: 1, sum: '+sin ωct - cos ωct', ph: '√2 sin(ωct - 45°)' },
                    { q: 1, i: 0, sum: '-sin ωct + cos ωct', ph: '√2 sin(ωct + 135°)' },
                    { q: 1, i: 1, sum: '+sin ωct + cos ωct', ph: '√2 sin(ωct + 45°)' },
                  ].map((row, idx) => {
                    const currSym = qpskSymbols[selectedDibitIdx] || qpskSymbols[0];
                    const isMatch = currSym.qBit === row.q && currSym.iBit === row.i;
                    return (
                      <tr
                        key={idx}
                        className={`border-b border-slate-900 ${
                          isMatch ? 'bg-indigo-500/20 text-white font-bold' : 'text-slate-400'
                        }`}
                      >
                        <td className="py-1 text-purple-300">{row.q}</td>
                        <td className="py-1 text-cyan-300">{row.i}</td>
                        <td className="py-1">{row.sum}</td>
                        <td className="py-1 text-emerald-300">{row.ph}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Bandwidth Efficiency Card */}
            <div className="grid grid-cols-3 gap-2 text-xs font-mono" dir="ltr">
              <div className="bg-slate-950 p-2 rounded-xl border border-slate-800 text-center">
                <div className="text-[10px] text-slate-400">Symbol Rate (Baud)</div>
                <div className="text-cyan-300 font-bold">Rs = fb / 2</div>
              </div>
              <div className="bg-slate-950 p-2 rounded-xl border border-slate-800 text-center">
                <div className="text-[10px] text-slate-400">Min Bandwidth B</div>
                <div className="text-emerald-300 font-bold">B = 2·fa = fb / 2</div>
              </div>
              <div className="bg-slate-950 p-2 rounded-xl border border-slate-800 text-center">
                <div className="text-[10px] text-slate-400">BW Efficiency Bη</div>
                <div className="text-amber-300 font-bold">2 bits/s/Hz</div>
              </div>
            </div>
          </div>

          <div className="lg:col-span-7 bg-slate-900/90 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="text-sm font-bold text-white flex items-center gap-2">
                <Radio className="w-4 h-4 text-purple-400" />
                <span>إشارات التضمين المتعامدة: I(t)sin(ωct) + Q(t)cos(ωct) = s(t)</span>
              </div>
              <div className="flex items-center gap-1" dir="ltr">
                {qpskSymbols.map((sym, idx) => (
                  <button
                    key={idx}
                    onClick={() => setSelectedDibitIdx(idx)}
                    className={`px-2 py-1 rounded text-xs font-mono font-bold border transition ${
                      selectedDibitIdx === idx
                        ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                        : 'bg-slate-950 border-slate-800 text-slate-400'
                    }`}
                  >
                    S{idx + 1}({sym.qBit}
                    {sym.iBit})
                  </button>
                ))}
              </div>
            </div>

            <canvas
              ref={qpskModCanvasRef}
              width={680}
              height={255}
              className="w-full h-64 rounded-xl border border-slate-800 bg-slate-950"
            />

            <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-3 text-xs font-mono flex items-center justify-between flex-wrap gap-2" dir="ltr">
              <div>
                Selected Symbol S{selectedDibitIdx + 1}:{' '}
                <span className="text-purple-300">Q={qpskSymbols[selectedDibitIdx]?.qBit}</span>,{' '}
                <span className="text-cyan-300">I={qpskSymbols[selectedDibitIdx]?.iBit}</span> ➔{' '}
                <span className="text-emerald-300 font-bold">
                  s(t) = {qpskSymbols[selectedDibitIdx]?.expression} ={' '}
                  {qpskSymbols[selectedDibitIdx]?.phasorLabel}
                </span>
              </div>
              <button
                onClick={() => setActiveStage('stage4_awgn')}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs font-sans"
              >
                Stage 4: AWGN Channel →
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          STAGE 4: COMMUNICATION MEDIUM (AWGN CHANNEL & CONSTELLATION)
         ===================================================================== */}
      {activeStage === 'stage4_awgn' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5 bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-3.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-rose-400 bg-rose-500/10 px-2.5 py-1 rounded-lg border border-rose-500/20">
                Stage 4 • AWGN Channel &amp; Error Probability P(e)
              </span>
              <span className="text-xs font-mono text-slate-400" dir="ltr">
                r(t) = s(t) + w(t)
              </span>
            </div>

            <h3 className="text-base font-bold text-white">
              قناة الاتصال اللاسلكية والضوضاء البيضاء (AWGN Channel &amp; QPSK Constellation)
            </h3>

            {/* Engineering Insight Box */}
            <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 text-xs text-amber-200 leading-relaxed">
              <div className="font-bold text-amber-300 mb-1">
                💡 التفسير الهندسي والفيزيائي للمرحلة (Engineering Insight):
              </div>
              أثناء انتشار الموجة اللاسلكية في الهواء، تُضاف إليها ضوضاء حرارية غاوسية بيضاء{' '}
              <span className="font-mono">r(t) = s(t) + w(t)</span> ذات كثافة طيفية ثابتة{' '}
              <span className="font-mono">Sw(f) = N0/2</span>. في مخطط الكوكبة لنظام QPSK، تفصل بين
              المراكز الأربعة زوايا قرار <span className="font-mono">TP = ±π/4 = ±45°</span> ومسافة
              إقليدية <span className="font-mono">d = √2·D</span>. عندما تنخفض نسبة{' '}
              <span className="font-mono">SNR</span>، تتجاوز بعض الرموز المستقبلة حدود الـ{' '}
              <span className="font-mono">±45°</span> (النقاط الحمراء) مما يسبب أخطاء في البتات{' '}
              <span className="font-mono">Bit Errors</span>.
            </div>

            {/* Formulas Card */}
            <div className="bg-slate-950/90 border border-slate-800 rounded-xl p-3 space-y-2 text-xs font-mono" dir="ltr">
              <div className="text-rose-400 font-bold">
                QPSK Decision Thresholds &amp; BER Equations:
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="bg-slate-900 p-2 rounded-lg border border-slate-800">
                  <div className="text-[10px] text-slate-400">Threshold Phase (TP = ±π/M)</div>
                  <div className="text-amber-300 font-bold">TP = ±π/4 = ±45°</div>
                </div>
                <div className="bg-slate-950 p-2 rounded-lg border border-slate-800">
                  <div className="text-[10px] text-slate-400">Signal Point Separation d</div>
                  <div className="text-cyan-300 font-bold">d = 2·sin(45°)·D = √2·D</div>
                </div>
                <div className="bg-slate-900 p-2 rounded-lg border border-slate-800">
                  <div className="text-[10px] text-slate-400">Eb/N0 = (C/N) × (B / fb)</div>
                  <div className="text-emerald-300 font-bold">
                    {qpskTheoryMetrics.ebNoDb.toFixed(2)} dB (Linear:{' '}
                    {qpskTheoryMetrics.ebNoLinear.toFixed(2)})
                  </div>
                </div>
                <div className="bg-slate-900 p-2 rounded-lg border border-slate-800">
                  <div className="text-[10px] text-slate-400">Theoretical P(e) vs Empirical</div>
                  <div className="text-rose-300 font-bold">
                    P(e)={(qpskTheoryMetrics.theoreticalPe * 100).toFixed(2)}% | BER=
                    {(audioCodingSim.bitErrorRateUncoded * 100).toFixed(2)}%
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="lg:col-span-7 bg-slate-900/90 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between space-y-3">
            <div className="flex items-center justify-between">
              <div className="text-sm font-bold text-white flex items-center gap-2">
                <Gauge className="w-4 h-4 text-rose-400" />
                <span>مخطط الكوكبة التفاعلي (QPSK Constellation Diagram &amp; AWGN Cloud)</span>
              </div>
              <span className="text-xs font-mono text-rose-300" dir="ltr">
                SNR = {snrDb.toFixed(1)} dB | Red Dots = Symbol Errors (&gt; ±45°)
              </span>
            </div>

            <canvas
              ref={constellationCanvasRef}
              width={680}
              height={260}
              className="w-full h-64 rounded-xl border border-slate-800 bg-slate-950"
            />

            <div className="flex items-center justify-between text-xs text-slate-300 bg-slate-950/80 p-3 rounded-xl border border-slate-800">
              <span>
                حرك شريط <span className="font-mono text-amber-300">Channel SNR (dB)</span> في الأعلى
                لترى كيف تتشتت سحابة الرموز حول المراكز الأربعة (±45°, ±135°).
              </span>
              <button
                onClick={() => setActiveStage('stage5_matched_filter')}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs flex items-center gap-1 shrink-0"
              >
                <span>Stage 5: Matched Filter</span>
                <ArrowLeft className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          STAGE 5: RECEIVER FRONT-END (MATCHED FILTER DETECTION)
         ===================================================================== */}
      {activeStage === 'stage5_matched_filter' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5 bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-3.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-emerald-400 bg-emerald-500/10 px-2.5 py-1 rounded-lg border border-emerald-500/20">
                Stage 5 • Optimal Matched Filter Receiver
              </span>
              <span className="text-xs font-mono text-emerald-300" dir="ltr">
                h_opt(t) = k · g(T - t)
              </span>
            </div>

            <h3 className="text-base font-bold text-white">
              فلتر التطابق لتعظيم الـ SNR عند لحظة أخذ العينة (Matched Filter Receiver Front-End)
            </h3>

            {/* Engineering Insight Box */}
            <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 text-xs text-amber-200 leading-relaxed">
              <div className="font-bold text-amber-300 mb-1">
                💡 التفسير الهندسي والفيزيائي للمرحلة (Engineering Insight):
              </div>
              لاستخلاص النبضة المرسلة من وسط ضوضاء الـ AWGN بأعلى نسبة إشارة لضوضاء ممكنة، نمرر
              الإشارة المستقبلة على <span className="font-mono">Matched Filter</span> استجابته
              النبضية هي معكوس النبضة المرسلة زمنياً ومزاحة بمقدار <span className="font-mono">T</span>:{' '}
              <span className="font-mono">h(t) = k·g(T - t)</span> (مشتقة رياضياً بمتباينة شوارتز{' '}
              <span className="font-mono">Schwarz&apos;s Inequality</span>). عملية الالتفاف{' '}
              <span className="font-mono">y(t) = r(t) * h(t)</span> تراكم طاقة النبضة لتصل إلى أقصى
              قمة لها <span className="font-mono">Peak = A²·T</span> عند لحظة أخذ العينة المثالية{' '}
              <span className="font-mono">t = T</span>.
            </div>

            {/* Switch between Rectangular NRZ and Manchester pulse */}
            <div className="space-y-1.5">
              <div className="text-xs font-bold text-slate-300">
                اختر شكل النبضة الداخلة على فلتر التطابق (Rectangular vs. Manchester Split-Phase):
              </div>
              <div className="grid grid-cols-2 gap-2" dir="ltr">
                <button
                  onClick={() => setLineCodingScheme('polar_nrz')}
                  className={`p-2 rounded-xl border text-xs font-mono font-bold transition ${
                    lineCodingScheme === 'polar_nrz'
                      ? 'bg-emerald-600/25 border-emerald-400 text-emerald-200'
                      : 'bg-slate-950 border-slate-800 text-slate-400'
                  }`}
                >
                  Rectangular NRZ Pulse
                  <div className="text-[10px] font-normal">Triangle Peak = A²·T</div>
                </button>
                <button
                  onClick={() => setLineCodingScheme('manchester')}
                  className={`p-2 rounded-xl border text-xs font-mono font-bold transition ${
                    lineCodingScheme === 'manchester'
                      ? 'bg-amber-600/25 border-amber-400 text-amber-200'
                      : 'bg-slate-950 border-slate-800 text-slate-400'
                  }`}
                >
                  Manchester Split-Phase
                  <div className="text-[10px] font-normal">Peak = A²·T / 4 at t = T</div>
                </button>
              </div>
            </div>

            {/* Mathematical Derivation Box */}
            <div className="bg-slate-950/90 border border-slate-800 rounded-xl p-3 text-xs font-mono space-y-1.5" dir="ltr">
              <div className="text-emerald-400 font-bold">
                Matched Filter Mathematical Characteristics:
              </div>
              <div>• Impulse Response: h_opt(t) = k · g(T - t) (Causal for 0 ≤ t ≤ T)</div>
              <div>• Max Peak Pulse-to-Noise Ratio: η_max = (2 / N0) ∫ |G(f)|² df = 2·E / N0</div>
              <div>
                • Convolution Output y(t) = r(t) * h(t) spans [0, 2T] with Peak at t = T:{' '}
                <span className="text-amber-300 font-bold">
                  {lineCodingScheme === 'polar_nrz' ? 'go(T) = k·A²·T' : 'so(T) = A²·T / 4'}
                </span>
              </div>
            </div>
          </div>

          <div className="lg:col-span-7 bg-slate-900/90 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between space-y-3">
            <div className="flex items-center justify-between">
              <div className="text-sm font-bold text-white flex items-center gap-2">
                <Zap className="w-4 h-4 text-emerald-400" />
                <span>خرج فلتر التطابق y(t) = r(t) * h(t) ولحظة أخذ العينة المثالية (t = T)</span>
              </div>
              <span className="text-xs font-mono text-emerald-300" dir="ltr">
                {lineCodingScheme === 'polar_nrz'
                  ? 'Rectangular Pulse ➔ Triangular Correlation'
                  : 'Manchester Pulse ➔ Split-Phase Correlation'}
              </span>
            </div>

            <canvas
              ref={matchedFilterCanvasRef}
              width={680}
              height={260}
              className="w-full h-64 rounded-xl border border-slate-800 bg-slate-950"
            />

            <div className="flex items-center justify-between text-xs text-slate-300 bg-slate-950/80 p-3 rounded-xl border border-slate-800">
              <span>
                الخط الأزرق هو النبضة الأصلية <span className="font-mono text-cyan-300">g(t)</span>،
                والأحمر الإشارة المشوشة <span className="font-mono text-rose-300">r(t)</span>،
                والأخضر خرج الفلتر <span className="font-mono text-emerald-300">y(t)</span> عند
                القمة <span className="font-mono">t = T</span>.
              </span>
              <button
                onClick={() => setActiveStage('stage6_qpsk_demod')}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs flex items-center gap-1 shrink-0"
              >
                <span>Stage 6: QPSK Demodulation</span>
                <ArrowLeft className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          STAGE 6: QUADRATURE DEMODULATION & DECISION SLICING
         ===================================================================== */}
      {activeStage === 'stage6_qpsk_demod' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5 bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-3.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-purple-400 bg-purple-500/10 px-2.5 py-1 rounded-lg border border-purple-500/20">
                Stage 6 • Coherent QPSK Demodulator &amp; Decision Slicer
              </span>
              <span className="text-xs font-mono text-cyan-300" dir="ltr">
                Coherent I/Q Product Detectors
              </span>
            </div>

            <h3 className="text-base font-bold text-white">
              فك التضمين المتعامد ودائرة القرار (Coherent Quadrature Demodulation &amp; Slicing)
            </h3>

            {/* Engineering Insight Box */}
            <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 text-xs text-amber-200 leading-relaxed">
              <div className="font-bold text-amber-300 mb-1">
                💡 التفسير الهندسي والفيزيائي للمرحلة (Engineering Insight):
              </div>
              لفصل قناتي <span className="font-mono">I</span> و <span className="font-mono">Q</span>{' '}
              في المستقبِل، تُضرب الإشارة المستقبلة في حاملين متزامنين متعامدين:{' '}
              <span className="font-mono">sin(ωct)</span> لفرع <span className="font-mono">I</span>{' '}
              و <span className="font-mono">cos(ωct)</span> لفرع <span className="font-mono">Q</span>.
              نتيجة المتطابقة المثلثية يتولد حد ثابت <span className="font-mono">±1/2 V</span> وحد
              مضاعف التردد <span className="font-mono">2ωc</span>. يقوم فلتر التمرير المنخفض{' '}
              <span className="font-mono">LPF</span> بإزالة مركبة <span className="font-mono">2ωc</span>{' '}
              ليتبقى جهد مستمر <span className="font-mono">+1/2 V (Logic 1)</span> أو{' '}
              <span className="font-mono">-1/2 V (Logic 0)</span>، ثم تحولها دائرة القرار{' '}
              <span className="font-mono">Threshold Slicer</span> إلى المتجه الثنائي المستلم{' '}
              <span className="font-mono">r</span>.
            </div>

            {/* Trigonometric Proof Box */}
            <div className="bg-slate-950/90 border border-slate-800 rounded-xl p-3 text-xs font-mono space-y-1.5" dir="ltr">
              <div className="text-cyan-400 font-bold">
                Coherent Product Detector Math (Symbol S{selectedDibitIdx + 1}: Q=
                {qpskSymbols[selectedDibitIdx]?.qBit}, I={qpskSymbols[selectedDibitIdx]?.iBit}):
              </div>
              <div className="text-[11px] text-slate-300">
                Input: r(t) = {qpskSymbols[selectedDibitIdx]?.expression}
              </div>
              <div className="text-[11px] text-cyan-300">
                I = r(t)·sin(ωct) = {qpskSymbols[selectedDibitIdx]?.iVolts === 1 ? '+' : '-'}
                sin²(ωct) {qpskSymbols[selectedDibitIdx]?.qVolts === 1 ? '+' : '-'} cos(ωct)sin(ωct)
              </div>
              <div className="text-[11px] text-emerald-300 font-bold">
                ➔ After LPF (removes 2ωc): I ={' '}
                {qpskSymbols[selectedDibitIdx]?.iVolts === 1
                  ? '+1/2 V (Logic 1)'
                  : '-1/2 V (Logic 0)'}
              </div>
              <div className="text-[11px] text-purple-300 font-bold">
                ➔ After LPF (removes 2ωc): Q ={' '}
                {qpskSymbols[selectedDibitIdx]?.qVolts === 1
                  ? '+1/2 V (Logic 1)'
                  : '-1/2 V (Logic 0)'}
              </div>
            </div>
          </div>

          <div className="lg:col-span-7 bg-slate-900/90 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="text-sm font-bold text-white">
                خرج كاشف الضرب قبل وبعد فلتر التمرير المنخفض (Pre-LPF 2ωc Ripple vs. Post-LPF ±0.5V)
              </div>
              <div className="flex items-center gap-1" dir="ltr">
                {qpskSymbols.map((sym, idx) => (
                  <button
                    key={idx}
                    onClick={() => setSelectedDibitIdx(idx)}
                    className={`px-2 py-1 rounded text-xs font-mono font-bold border transition ${
                      selectedDibitIdx === idx
                        ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                        : 'bg-slate-950 border-slate-800 text-slate-400'
                    }`}
                  >
                    S{idx + 1}({sym.qBit}
                    {sym.iBit})
                  </button>
                ))}
              </div>
            </div>

            <canvas
              ref={qpskDemodCanvasRef}
              width={680}
              height={245}
              className="w-full h-60 rounded-xl border border-slate-800 bg-slate-950"
            />

            <div className="flex items-center justify-between text-xs text-slate-300 bg-slate-950/80 p-3 rounded-xl border border-slate-800">
              <span>
                الخط الأخضر يمثل الجهد المستمر{' '}
                <span className="font-mono text-emerald-300">±0.5 V</span> بعد حذف مركبة التردد
                المضاعف <span className="font-mono">cos(2ωct)</span> و{' '}
                <span className="font-mono">sin(2ωct)</span>.
              </span>
              <button
                onClick={() => setActiveStage('stage7_fec_dec')}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs flex items-center gap-1 shrink-0"
              >
                <span>Stage 7: Syndrome Decoding</span>
                <ArrowLeft className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          STAGE 7: CHANNEL DECODING & ERROR RECOVERY (SYNDROME DECODING)
         ===================================================================== */}
      {activeStage === 'stage7_fec_dec' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5 bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-3.5">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <span className="text-xs font-bold text-cyan-400 bg-cyan-500/10 px-2.5 py-1 rounded-lg border border-cyan-500/20">
                Stage 7 • Syndrome Decoding &amp; Bit Recovery
              </span>
              <div className="flex items-center gap-1 bg-slate-950 p-1 rounded-lg border border-slate-800" dir="ltr">
                <button
                  onClick={() => handleSelectScheme('7,4')}
                  className={`px-2 py-0.5 rounded text-xs font-mono font-bold ${
                    codingScheme === '7,4' ? 'bg-cyan-600 text-white' : 'text-slate-400'
                  }`}
                >
                  Hamming (7,4)
                </button>
                <button
                  onClick={() => handleSelectScheme('6,3')}
                  className={`px-2 py-0.5 rounded text-xs font-mono font-bold ${
                    codingScheme === '6,3' ? 'bg-cyan-600 text-white' : 'text-slate-400'
                  }`}
                >
                  Linear Block (6,3)
                </button>
              </div>
            </div>

            <h3 className="text-base font-bold text-white">
              اكتشاف وتصحيح الأخطاء بالمتلازمة (Syndrome Decoding: S = r · H^T mod 2)
            </h3>

            {/* Engineering Insight Box */}
            <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 text-xs text-amber-200 leading-relaxed">
              <div className="font-bold text-amber-300 mb-1">
                💡 التفسير الهندسي والفيزيائي للمرحلة (Engineering Insight):
              </div>
              يضرب المستقبِل الكود المستلم <span className="font-mono">r</span> في منقول مصفوفة فحص
              التكافؤ <span className="font-mono">H^T = [P ; I_{lbcDemo.n - lbcDemo.k}]</span> لحساب
              متجه المتلازمة <span className="font-mono">S = r · H^T (mod 2)</span>. إذا كان{' '}
              <span className="font-mono">S = [0 0 0]</span> فهذا يعني عدم وجود أخطاء، أما إذا كان{' '}
              <span className="font-mono">S ≠ 0</span> فإن قيمة <span className="font-mono">S</span>{' '}
              تطابق تماماً الصف المقابل لموقع البت التالف داخل مصفوفة{' '}
              <span className="font-mono">H^T</span>! يتم توليد متجه الخطأ{' '}
              <span className="font-mono">e</span> وتصحيح الكود فوراً عبر عملية{' '}
              <span className="font-mono">x = r ⊕ e</span>.
            </div>

            {/* Interactive Error Injector on Received Vector r */}
            <div className="bg-slate-950/90 border border-slate-800 rounded-xl p-3 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-slate-300">
                  اضغط على أي بت في الكود المستلم <span className="font-mono text-rose-400">r</span>{' '}
                  لعكسه (محاكاة خطأ قناة):
                </span>
                <button
                  onClick={() => setFlippedBitIdx(null)}
                  className="text-[11px] text-emerald-400 hover:underline"
                >
                  إزالة الخطأ (S = 000)
                </button>
              </div>
              <div className="flex items-center justify-center gap-1.5 pt-1" dir="ltr">
                {lbcDemo.received7Bits.map((bit, idx) => {
                  const isFlipped = flippedBitIdx === idx;
                  return (
                    <button
                      key={idx}
                      onClick={() => setFlippedBitIdx(isFlipped ? null : idx)}
                      className={`w-10 h-12 rounded-xl font-mono text-sm font-black border transition flex flex-col items-center justify-center ${
                        isFlipped
                          ? 'bg-rose-600/30 border-rose-400 text-rose-200 shadow-lg shadow-rose-600/20'
                          : 'bg-slate-900 border-slate-700 text-slate-200 hover:border-slate-500'
                      }`}
                    >
                      <span>{bit}</span>
                      <span className="text-[9px] opacity-75">r{idx}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Step-by-Step Vector Correction Box */}
            <div className="bg-slate-950/90 border border-slate-800 rounded-xl p-3 text-xs font-mono space-y-1.5" dir="ltr">
              <div className="flex justify-between">
                <span className="text-slate-400">1. Transmitted c:</span>
                <span className="text-cyan-300">[ {lbcDemo.codeword7Bits.join(' ')} ]</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">2. Received r:</span>
                <span
                  className={
                    flippedBitIdx !== null ? 'text-rose-400 font-bold' : 'text-emerald-300'
                  }
                >
                  [ {lbcDemo.received7Bits.join(' ')} ]
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">3. Syndrome S = r·H^T:</span>
                <span className="text-amber-300 font-bold">
                  [ {lbcDemo.syndrome3Bits.join(' ')} ]{' '}
                  {lbcDemo.detectedErrorIndex !== null
                    ? `(Matches Row ${lbcDemo.detectedErrorIndex + 1} of H^T)`
                    : '(No Error)'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">4. Error Vector e:</span>
                <span className="text-rose-300">[ {lbcDemo.errorVector7Bits.join(' ')} ]</span>
              </div>
              <div className="flex justify-between border-t border-slate-800 pt-1">
                <span className="text-emerald-400 font-bold">5. Corrected x = r ⊕ e:</span>
                <span className="text-emerald-300 font-bold">
                  [ {lbcDemo.corrected7Bits.join(' ')} ] ➔ m = [{lbcDemo.recovered4Bits.join(' ')}]
                </span>
              </div>
            </div>
          </div>

          {/* Right Panel: H^T Matrix with Highlighted Matching Row */}
          <div className="lg:col-span-7 bg-slate-900/90 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="text-sm font-bold text-white">
                مصفوفة الفحص المنقولة{' '}
                <span className="font-mono text-amber-300" dir="ltr">
                  H^T = [ P ; I_{lbcDemo.n - lbcDemo.k} ] ({lbcDemo.n}×3)
                </span>{' '}
                ومطابقة صف الخطأ
              </div>
              {lbcDemo.detectedErrorIndex !== null ? (
                <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  تم تحديد وتصحيح الخطأ في البت رقم {lbcDemo.detectedErrorIndex + 1} (r
                  {lbcDemo.detectedErrorIndex})
                </span>
              ) : (
                <span className="px-2.5 py-1 rounded-full text-xs font-bold bg-cyan-500/20 text-cyan-300 border border-cyan-500/30">
                  المتلازمة S = [0 0 0] — الكود سليم بدون أخطاء
                </span>
              )}
            </div>

            <div className="bg-slate-950/90 border border-slate-800 rounded-xl p-3 overflow-x-auto" dir="ltr">
              <table className="w-full text-center font-mono text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400">
                    <th className="py-1.5 px-2 text-left">H^T Row / Bit Position</th>
                    <th className="py-1.5 px-2">Received r_i</th>
                    <th className="py-1.5 px-2 text-amber-300">Col 1</th>
                    <th className="py-1.5 px-2 text-amber-300">Col 2</th>
                    <th className="py-1.5 px-2 text-amber-300">Col 3</th>
                    <th className="py-1.5 px-2">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {(codingScheme === '7,4' ? HAMMING_HT_MATRIX : LBC63_HT_MATRIX).map(
                    (row, rIdx) => {
                      const isMatchedRow = lbcDemo.detectedErrorIndex === rIdx;
                      return (
                        <tr
                          key={rIdx}
                          className={`border-b border-slate-900 transition ${
                            isMatchedRow
                              ? 'bg-emerald-500/20 text-white font-bold'
                              : 'text-slate-400'
                          }`}
                        >
                          <td className="py-1.5 px-2 text-left">
                            Row {rIdx + 1} (
                            {rIdx < lbcDemo.k ? `Data m${rIdx}` : `Parity p${rIdx - lbcDemo.k}`})
                          </td>
                          <td
                            className={`py-1.5 px-2 ${
                              flippedBitIdx === rIdx ? 'text-rose-400 font-black' : 'text-cyan-300'
                            }`}
                          >
                            r[{rIdx}] = {lbcDemo.received7Bits[rIdx]}
                          </td>
                          <td className="py-1.5 px-2">{row[0]}</td>
                          <td className="py-1.5 px-2">{row[1]}</td>
                          <td className="py-1.5 px-2">{row[2]}</td>
                          <td className="py-1.5 px-2">
                            {isMatchedRow ? (
                              <span className="text-emerald-300 font-bold">
                                == S [{lbcDemo.syndrome3Bits.join(' ')}] (ERROR HERE!)
                              </span>
                            ) : (
                              <span className="text-slate-600">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    }
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex items-center justify-between text-xs text-slate-300 bg-slate-950/80 p-3 rounded-xl border border-slate-800">
              <span>
                بعد تصحيح الكود <span className="font-mono text-emerald-300">x = r ⊕ e</span>، نحذف
                بتات الفحص (Parity) ونستخرج الرسالة السليمة{' '}
                <span className="font-mono text-cyan-300">
                  m = [{lbcDemo.recovered4Bits.join(' ')}]
                </span>{' '}
                لإرسالها إلى الـ DAC.
              </span>
              <button
                onClick={() => setActiveStage('stage8_dac')}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs flex items-center gap-1 shrink-0"
              >
                <span>Stage 8: Audio DAC</span>
                <ArrowLeft className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          STAGE 8: AUDIO RECONSTRUCTION (DAC & LOW-PASS FILTER)
         ===================================================================== */}
      {activeStage === 'stage8_dac' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5 bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-3.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-indigo-400 bg-indigo-500/10 px-2.5 py-1 rounded-lg border border-indigo-500/20">
                Stage 8 • Analog Reconstruction (DAC &amp; Audio Sink)
              </span>
              <span className="text-xs font-mono text-emerald-300" dir="ltr">
                MAX98357A I2S DAC ➔ Speaker
              </span>
            </div>

            <h3 className="text-base font-bold text-white">
              إعادة بناء الصوت التماثلي (PCM Decoder, Sample-and-Hold &amp; Reconstruction LPF)
            </h3>

            {/* Engineering Insight Box */}
            <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 text-xs text-amber-200 leading-relaxed">
              <div className="font-bold text-amber-300 mb-1">
                💡 التفسير الهندسي والفيزيائي للمرحلة (Engineering Insight):
              </div>
              في المرحلة النهائية للمستقبِل، تدخل كلمات الـ PCM المصححة إلى محول الرقمي-التماثلي{' '}
              <span className="font-mono">DAC</span> ودائرة{' '}
              <span className="font-mono">Sample-and-Hold</span> لتكوين إشارة السلم المتقطعة{' '}
              <span className="font-mono">Staircase x_q(t)</span>، ثم تمر عبر فلتر إعادة البناء{' '}
              <span className="font-mono">Reconstruction Low-Pass Filter (fc = W ≤ fs/2)</span>{' '}
              لإزالة التوافقيات العالية الناتجة عن التقطيع وإخراج موجة الصوت التماثلية الناعمة{' '}
              <span className="font-mono">y_D(t)</span> إلى مضخم السماعة{' '}
              <span className="font-mono">MAX98357A</span>.
            </div>

            {/* Hardware & Pipeline Summary Card */}
            <div className="bg-slate-950/90 border border-slate-800 rounded-xl p-3 space-y-2 text-xs font-mono" dir="ltr">
              <div className="text-indigo-400 font-bold">
                Stage 8 End-to-End Reconstruction Summary:
              </div>
              <div className="flex justify-between border-b border-slate-900 pb-1">
                <span className="text-slate-400">Total Bits Transmitted:</span>
                <span className="text-cyan-300">
                  {audioCodingSim.totalBitsTransmitted.toLocaleString()} bits
                </span>
              </div>
              <div className="flex justify-between border-b border-slate-900 pb-1">
                <span className="text-slate-400">Uncoded Bit Errors:</span>
                <span className="text-rose-400 font-bold">
                  {audioCodingSim.rawBitErrorsCount.toLocaleString()} errors
                </span>
              </div>
              <div className="flex justify-between border-b border-slate-900 pb-1">
                <span className="text-slate-400">Corrected by Syndrome (Stage 7):</span>
                <span className="text-emerald-400 font-bold">
                  {audioCodingSim.correctedBitErrorsCount.toLocaleString()} errors fixed!
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Reconstruction Filter Cutoff:</span>
                <span className="text-amber-300">fc = W ≤ fs/2 (8 kHz)</span>
              </div>
            </div>

            {/* Direct Playback Comparison */}
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => {
                  setChannelCodingEnabled(false);
                  onPlayBuffer(audioCodingSim.uncodedNoisyBuffer);
                }}
                className="py-2.5 px-3 rounded-xl text-xs font-bold bg-rose-950 hover:bg-rose-900 text-rose-200 border border-rose-500/40 flex items-center justify-center gap-1.5"
              >
                <AlertTriangle className="w-4 h-4 text-rose-400" />
                <span>تشغيل السماعة (بدون Coding)</span>
              </button>
              <button
                onClick={() => {
                  setChannelCodingEnabled(true);
                  onPlayBuffer(audioCodingSim.hammingCodedBuffer);
                }}
                className="py-2.5 px-3 rounded-xl text-xs font-bold bg-emerald-950 hover:bg-emerald-900 text-emerald-200 border border-emerald-500/40 flex items-center justify-center gap-1.5"
              >
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                <span>تشغيل السماعة (مع Coding)</span>
              </button>
            </div>
          </div>

          <div className="lg:col-span-7 bg-slate-900/90 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between space-y-3">
            <div className="flex items-center justify-between">
              <div className="text-sm font-bold text-white flex items-center gap-2">
                <Cpu className="w-4 h-4 text-indigo-400" />
                <span>خرج الـ DAC (Sample-and-Hold Staircase) وفلتر التنعيم النهائي y_D(t)</span>
              </div>
              <span
                className={`text-xs font-mono font-bold px-2 py-0.5 rounded ${
                  channelCodingEnabled
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : 'bg-rose-500/20 text-rose-300'
                }`}
                dir="ltr"
              >
                {channelCodingEnabled ? 'Hamming (7,4) Protected Audio' : 'Uncoded Noisy Audio'}
              </span>
            </div>

            <canvas
              ref={dacCanvasRef}
              width={680}
              height={255}
              className="w-full h-64 rounded-xl border border-slate-800 bg-slate-950"
            />

            <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-3 text-xs text-slate-300">
              <span className="font-bold text-emerald-300">الخلاصة الهندسية للمشروع:</span> عند
              تفعيل <span className="font-mono text-emerald-300">Channel Coding: ON</span> تختفي
              القفزات الحادة الناتجة عن انقلاب البتات في قناة الـ AWGN ويعود منحنى الصوت الأخضر{' '}
              <span className="font-mono">y_D(t)</span> مطابقاً للصوت الأصلي الذي التقطه ميكروفون الـ
              Walkie-Talkie في <span className="font-mono text-cyan-300">Stage 0</span>.
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
