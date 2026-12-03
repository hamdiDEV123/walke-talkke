import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioPacket,
  PACKET_DURATION_MS,
  PACKET_MAGIC_HEX,
  PACKET_TOTAL_BYTES,
  PLAYBACK_GAIN,
  PLAYBACK_LIMIT,
  SAMPLE_RATE,
  SAMPLES_PER_PACKET,
  SimulationResult,
} from '../types/radio';
import {
  buildPacketHexDump,
  computeFFTSpectrum,
  exportSimulationToCSV,
  inspectSampleBitPipeline,
} from '../utils/audioEngine';

interface SynchronizedTelemetryDockProps {
  simulation: SimulationResult;
  playbackProgress: number; // 0 to 1
  activeAudioChannel: 'tx' | 'rx' | 'rx_clipped' | null;
  selectedPacketId: number | null;
  onSelectPacket: (packetId: number) => void;
  onPlayTx: () => void;
  onPlayRx: () => void;
  onPlayRxClipped: () => void;
  onStopAudio: () => void;
}

export const SynchronizedTelemetryDock: React.FC<SynchronizedTelemetryDockProps> = ({
  simulation,
  playbackProgress,
  activeAudioChannel,
  selectedPacketId,
  onSelectPacket,
  onPlayTx,
  onPlayRx,
  onPlayRxClipped,
  onStopAudio,
}) => {
  const waveformCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const { txBuffer, rxBuffer, packets, metrics } = simulation;

  // Deep Engineering Sub-Inspector Tab:
  // 'packet' (Basic Packet + Bit Microscope) | 'hex' (212-byte HMD1 Hex Dump) | 'rtos' (FreeRTOS 16-Slot Queue & Latency Drop)
  const [deepTab, setDeepTab] = useState<'bit_microscope' | 'hex_dump' | 'freertos_queue'>('bit_microscope');
  const [inspectedSampleIndex, setInspectedSampleIndex] = useState<number>(48);
  const [hoveredHexDesc, setHoveredHexDesc] = useState<string | null>(null);

  // FreeRTOS Queue Simulator State (`RX_QUEUE_LENGTH = 16`, discard excess latency when `> 8`)
  const [queueDepth, setQueueDepth] = useState<number>(3);
  const [queueTrimmedCount, setQueueTrimmedCount] = useState<number>(0);
  const [queueOverflowDrops, setQueueOverflowDrops] = useState<number>(0);
  const [queueAutoDiscardLog, setQueueAutoDiscardLog] = useState<string>(
    'الحالة مستقرة: uxQueueMessagesWaiting(receiveQueue) <= 8 (تأخير منخفض 18.75 ms)'
  );

  // Default to packet #145 (middle of active speech) if user hasn't clicked a packet yet
  const activePacket: AudioPacket | null = useMemo(() => {
    if (selectedPacketId !== null && packets[selectedPacketId]) {
      return packets[selectedPacketId];
    }
    const midIdx = Math.min(packets.length - 1, Math.floor(packets.length * 0.45));
    return packets[midIdx] || null;
  }, [packets, selectedPacketId]);

  // Compute Bit-Level I2S Pipeline (32-bit Mic -> >>16 -> 16-bit ESP-NOW -> *0.10f -> constrain(±1200) -> *65536)
  const bitPipeline = useMemo(() => {
    if (!activePacket) return null;
    return inspectSampleBitPipeline(activePacket, inspectedSampleIndex);
  }, [activePacket, inspectedSampleIndex]);

  // Compute 212-Byte HMD1 Hex Dump for the active packet
  const hexCells = useMemo(() => {
    if (!activePacket) return [];
    return buildPacketHexDump(activePacket);
  }, [activePacket]);

  // Animate FreeRTOS Queue subtle fluctuation during normal transmission
  useEffect(() => {
    if (!activeAudioChannel) return;
    const id = window.setInterval(() => {
      setQueueDepth((prev) => {
        if (prev > 8) {
          // Execute exact `.ino` writePlayback() rule:
          // `while (uxQueueMessagesWaiting(receiveQueue) > 8) xQueueReceive(...)`
          const discarded = prev - 8;
          setQueueTrimmedCount((c) => c + discarded);
          setQueueAutoDiscardLog(
            `⚡ تم تفعيل حماية التأخير (writePlayback): تفريغ ${discarded} حزمة قديمة تلقائياً لإبقاء الطابور عند 8 حزم (50 ms)!`
          );
          return 8;
        }
        const delta = Math.random() > 0.48 ? 1 : -1;
        return Math.max(1, Math.min(6, prev + delta));
      });
    }, 350);
    return () => clearInterval(id);
  }, [activeAudioChannel]);

  // Trigger simulated CPU Jitter burst into FreeRTOS Queue (`receiveQueue`)
  const handleSimulateCpuJitterSpike = () => {
    const spikeLevel = 14; // Spikes to 14/16 packets in queue
    setQueueDepth(spikeLevel);
    setQueueAutoDiscardLog(
      '⚠️ تأخر مؤقت في المعالج (Jitter Spike): امتلأ طابور الاستقبال إلى 14/16 حزمة (87.5 ms)... جاري استدعاء writePlayback()!'
    );
    window.setTimeout(() => {
      const trimmed = spikeLevel - 8;
      setQueueDepth(8);
      setQueueTrimmedCount((c) => c + trimmed);
      setQueueAutoDiscardLog(
        `✓ while (uxQueueMessagesWaiting(receiveQueue) > 8): تم التخلص من ${trimmed} حزم متأخرة فوراً لمنع تراكم تأخير الصوت!`
      );
    }, 950);
  };

  const handleSimulateQueueFullDrop = () => {
    setQueueDepth(16);
    setQueueOverflowDrops((c) => c + 2);
    setQueueAutoDiscardLog(
      '🚨 الطابور ممتلئ بالكامل (16/16): xQueueSend == pdFALSE ➔ زيادة عداد receiveDrops++ في دالة onReceive()!'
    );
    window.setTimeout(() => {
      setQueueDepth(8);
      setQueueTrimmedCount((c) => c + 8);
    }, 1100);
  };

  // Compute live FFT spectrum at the current playback cursor (or selected packet center)
  const fftBars = useMemo(() => {
    const activeBuffer = activeAudioChannel === 'tx' ? txBuffer : rxBuffer;
    let centerSample = Math.floor(playbackProgress * activeBuffer.length);
    if (selectedPacketId !== null && activeAudioChannel === null) {
      centerSample = selectedPacketId * SAMPLES_PER_PACKET + 50;
    }
    if (centerSample <= 0 || centerSample >= activeBuffer.length) {
      centerSample = Math.floor(activeBuffer.length * 0.45);
    }
    return computeFFTSpectrum(activeBuffer, centerSample, 512);
  }, [txBuffer, rxBuffer, playbackProgress, activeAudioChannel, selectedPacketId]);

  // Draw synchronized TX & RX waveforms on the same time axis (LTR) and amplitude scale [-1, +1]
  useEffect(() => {
    const canvas = waveformCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = canvas.clientWidth || 720;
    const height = canvas.clientHeight || 190;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.scale(dpr, dpr);

    ctx.fillStyle = '#070B14';
    ctx.fillRect(0, 0, width, height);

    const midTxY = height * 0.25;
    const midRxY = height * 0.75;
    const maxAmpHeight = height * 0.2;

    // Horizontal split & zero-amplitude center lines
    ctx.strokeStyle = '#1E293B';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, height * 0.5);
    ctx.lineTo(width, height * 0.5);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.beginPath();
    ctx.moveTo(0, midTxY);
    ctx.lineTo(width, midTxY);
    ctx.moveTo(0, midRxY);
    ctx.lineTo(width, midRxY);
    ctx.stroke();

    // Vertical time grid markers every 250 ms (LTR)
    const totalMs = metrics.totalDurationMs || 2000;
    ctx.fillStyle = '#64748B';
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';

    for (let tMs = 0; tMs <= totalMs; tMs += 250) {
      const x = (tMs / totalMs) * width;
      ctx.strokeStyle = 'rgba(30, 41, 59, 0.7)';
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
      if (tMs < totalMs) {
        ctx.fillText(`${tMs}ms`, x + 3, height - 4);
      }
    }

    const totalPackets = packets.length;
    if (totalPackets === 0) return;

    // 1. Highlight lost packet regions on RX track in translucent Red (#EF4444)
    for (let p = 0; p < totalPackets; p++) {
      const pkt = packets[p];
      if (pkt.status === 'lost') {
        const xStart = (p / totalPackets) * width;
        const xWidth = Math.max(1.5, width / totalPackets);
        ctx.fillStyle = 'rgba(239, 68, 68, 0.24)';
        ctx.fillRect(xStart, height * 0.5 + 1, xWidth, height * 0.5 - 2);
      }
    }

    // 2. Highlight currently selected packet across both TX and RX tracks
    const highlightPktId = selectedPacketId ?? activePacket?.id ?? null;
    if (highlightPktId !== null && highlightPktId >= 0 && highlightPktId < totalPackets) {
      const xStart = (highlightPktId / totalPackets) * width;
      const xWidth = Math.max(4, width / totalPackets);
      ctx.fillStyle = 'rgba(56, 189, 248, 0.22)';
      ctx.fillRect(xStart, 0, xWidth, height);
      ctx.strokeStyle = '#38BDF8';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(xStart, 1, xWidth, height - 2);
    }

    // 3. Draw TX Waveform (Top Track - Turquoise #06B6D4)
    const samplesPerPixel = Math.max(1, Math.floor(txBuffer.length / width));
    ctx.strokeStyle = '#06B6D4';
    ctx.lineWidth = 1.35;
    ctx.beginPath();
    for (let x = 0; x < width; x++) {
      const sStart = Math.floor((x / width) * txBuffer.length);
      let minVal = 0;
      let maxVal = 0;
      for (let j = 0; j < samplesPerPixel && sStart + j < txBuffer.length; j++) {
        const v = txBuffer[sStart + j];
        if (v < minVal) minVal = v;
        if (v > maxVal) maxVal = v;
      }
      ctx.moveTo(x, midTxY - maxVal * maxAmpHeight);
      ctx.lineTo(x, midTxY - minVal * maxAmpHeight);
    }
    ctx.stroke();

    // 4. Draw RX Waveform (Bottom Track - Amber #F59E0B, or Red zero-line where packets are lost)
    for (let x = 0; x < width; x++) {
      const sStart = Math.floor((x / width) * rxBuffer.length);
      const pktIdx = Math.min(totalPackets - 1, Math.floor(sStart / SAMPLES_PER_PACKET));
      const isLost = packets[pktIdx]?.status === 'lost';

      let minVal = 0;
      let maxVal = 0;
      for (let j = 0; j < samplesPerPixel && sStart + j < rxBuffer.length; j++) {
        const v = rxBuffer[sStart + j];
        if (v < minVal) minVal = v;
        if (v > maxVal) maxVal = v;
      }

      ctx.strokeStyle = isLost ? '#EF4444' : '#F59E0B';
      ctx.lineWidth = isLost ? 1.8 : 1.35;
      ctx.beginPath();
      if (isLost) {
        ctx.moveTo(x, midRxY);
        ctx.lineTo(x + 1, midRxY);
      } else {
        ctx.moveTo(x, midRxY - maxVal * maxAmpHeight);
        ctx.lineTo(x, midRxY - minVal * maxAmpHeight);
      }
      ctx.stroke();
    }

    // 5. Live Playback Playhead Cursor (LTR)
    if (playbackProgress > 0 && playbackProgress < 1) {
      const cursorX = playbackProgress * width;
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cursorX, 0);
      ctx.lineTo(cursorX, height);
      ctx.stroke();
    }
  }, [
    txBuffer,
    rxBuffer,
    packets,
    metrics.totalDurationMs,
    playbackProgress,
    selectedPacketId,
    activePacket?.id,
  ]);

  const handleWaveformClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const clickRatio = Math.max(0, Math.min(0.9999, (e.clientX - rect.left) / rect.width));
    const pktId = Math.floor(clickRatio * packets.length);
    onSelectPacket(pktId);
  };

  return (
    <section className="w-full bg-[#0B1120] border-t border-slate-800 px-4 py-3 space-y-3">
      {/* Row 1: Engineering Telemetry Counters & CSV Report Export */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 pb-2.5">
        <div className="flex flex-wrap items-center gap-3.5 text-xs">
          <div>
            <span className="text-slate-400">الحزم المرسلة (TX): </span>
            <span className="font-mono font-bold text-cyan-400 text-sm">{metrics.totalPackets}</span>
          </div>
          <span className="text-slate-700">·</span>
          <div>
            <span className="text-slate-400">الحزم المستقبلة (RX): </span>
            <span className="font-mono font-bold text-amber-400 text-sm">{metrics.deliveredPackets}</span>
          </div>
          <span className="text-slate-700">·</span>
          <div>
            <span className="text-slate-400">الحزم المفقودة (DROP): </span>
            <span className="font-mono font-bold text-red-400 text-sm">{metrics.lostPackets}</span>
          </div>
          <span className="text-slate-700">·</span>
          <div>
            <span className="text-slate-400">نسبة الفقد الفعلية: </span>
            <span className="font-mono font-bold text-slate-100 text-sm">
              {metrics.actualLossPercent.toFixed(1)}%
            </span>
          </div>
          <span className="text-slate-700">·</span>
          <div className="bg-slate-900 border border-slate-800 px-2.5 py-1 rounded">
            <span className="text-slate-400">أطول فجوة انقطاع متصلة: </span>
            <span className="font-mono font-bold text-red-400 text-sm">
              {metrics.maxGapMs.toFixed(2)} ms
            </span>
            <span className="text-slate-500 text-[11px] mr-1">
              ({metrics.maxConsecutiveLostPackets} حزمة × {PACKET_DURATION_MS}ms)
            </span>
          </div>
        </div>

        {/* Direct Audio Comparison & CSV Download Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={activeAudioChannel === 'tx' ? onStopAudio : onPlayTx}
            className={`px-3 py-1.5 rounded text-xs font-semibold border transition-colors whitespace-nowrap cursor-pointer ${
              activeAudioChannel === 'tx'
                ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                : 'bg-cyan-950/60 hover:bg-cyan-900/70 text-cyan-300 border-cyan-500/40'
            }`}
          >
            {activeAudioChannel === 'tx' ? 'إيقاف الصوت الأصلي' : 'سماع التسجيل الأصلي (TX)'}
          </button>

          <button
            type="button"
            onClick={activeAudioChannel === 'rx' ? onStopAudio : onPlayRx}
            className={`px-3 py-1.5 rounded text-xs font-semibold border transition-colors whitespace-nowrap cursor-pointer ${
              activeAudioChannel === 'rx'
                ? 'bg-amber-500 text-slate-950 border-amber-400'
                : 'bg-amber-950/60 hover:bg-amber-900/70 text-amber-300 border-amber-500/40'
            }`}
          >
            {activeAudioChannel === 'rx' ? 'إيقاف الصوت المستقبَل' : 'سماع الصوت المستقبَل (RX)'}
          </button>

          <button
            type="button"
            onClick={() => exportSimulationToCSV(simulation)}
            className="px-3 py-1.5 rounded text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 transition-colors whitespace-nowrap cursor-pointer"
          >
            احفظ نتيجة التجربة (CSV)
          </button>
        </div>
      </div>

      {/* Row 2: Synchronized Waveforms + Packet Map Strip (7 cols) & Live FFT + Deep Engineering Analyzer (5 cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Left/Center (7 cols): Dual Synchronized TX / RX Waveforms & Interactive Packet Map */}
        <div className="lg:col-span-7 flex flex-col justify-between bg-[#070B14] border border-slate-800 rounded-lg p-3">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5 text-xs">
            <div className="flex items-center gap-4">
              <span className="text-cyan-400 font-semibold">
                ▲ موجة المرسِل (TX — 16,000 Hz)
              </span>
              <span className="text-amber-400 font-semibold">
                ▼ موجة المستقبِل (RX — تعويض الفقد بصمت)
              </span>
            </div>
            <span className="text-[11px] text-slate-400 font-mono" dir="ltr">
              0 ms → {metrics.totalDurationMs.toFixed(0)} ms | Packet #{activePacket?.id ?? 0}
            </span>
          </div>

          {/* Synchronized Canvas */}
          <div className="relative w-full h-44" dir="ltr">
            <canvas
              ref={waveformCanvasRef}
              onClick={handleWaveformClick}
              className="w-full h-full cursor-crosshair rounded border border-slate-800/90"
            />
          </div>

          {/* Interactive Packet Strip Map (LTR timeline) */}
          <div className="mt-2.5">
            <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1">
              <span>
                خريطة الحزم التفاعلية ({packets.length} حزمة — اضغط على أي حزمة لتشريح الـ {PACKET_TOTAL_BYTES} بايت وعيناتها):
              </span>
              <span className="font-mono text-cyan-400" dir="ltr">
                magic={PACKET_MAGIC_HEX} ("HMD1") · {SAMPLES_PER_PACKET} frames = {PACKET_DURATION_MS}ms
              </span>
            </div>

            <div
              className="w-full h-6 bg-[#0B1120] border border-slate-800 rounded overflow-hidden flex items-stretch cursor-pointer"
              dir="ltr"
            >
              {packets.map((pkt, pktIdx) => {
                const isLost = pkt.status === 'lost';
                const isSelected = activePacket?.id === pkt.id;
                return (
                  <div
                    key={`${pkt.id}-${pktIdx}`}
                    onClick={() => onSelectPacket(pkt.id)}
                    title={`حزمة #${pkt.id} | ${pkt.startTimeMs.toFixed(2)}ms - ${pkt.endTimeMs.toFixed(2)}ms | ${
                      isLost ? 'مفقودة (Lost)' : 'وصلت (Delivered)'
                    }`}
                    className={`flex-1 transition-opacity ${
                      isSelected
                        ? 'bg-white z-10'
                        : isLost
                        ? 'bg-red-500 hover:bg-red-400'
                        : 'bg-cyan-500/75 hover:bg-cyan-400'
                    }`}
                  />
                );
              })}
            </div>
          </div>

          {/* Compact Live FFT Spectrum Strip below Packet Map */}
          <div className="mt-3 pt-2.5 border-t border-slate-800/80">
            <div className="flex items-center justify-between text-xs mb-1">
              <span className="font-semibold text-slate-300">
                الطيف الترددي الحي للصوت (FFT Spectrum Analyzer)
              </span>
              <span className="font-mono text-[11px] text-cyan-400" dir="ltr">
                0 Hz — 4,000 Hz — 8,000 Hz (Nyquist)
              </span>
            </div>
            <div
              className="h-14 w-full flex items-end justify-between gap-[2px] border-b border-slate-800"
              dir="ltr"
            >
              {fftBars.map((bar, idx) => (
                <div
                  key={idx}
                  title={`${bar.freqHz} Hz: ${bar.magnitudeDb} dB`}
                  className="flex-1 bg-gradient-to-t from-cyan-600 to-amber-400 rounded-t-xs transition-all duration-75"
                  style={{ height: `${Math.round(bar.normalized * 100)}%` }}
                />
              ))}
            </div>
          </div>
        </div>

        {/* Right Column (5 cols): Deep Embedded DSP & Firmware Inspector (3 Tabs) */}
        <div className="lg:col-span-5 bg-[#070B14] border border-slate-800 rounded-lg p-3 flex flex-col justify-between space-y-2.5">
          {/* Segmented Tab Switcher for the 3 Deep Engineering Visualizers */}
          <div className="flex items-center justify-between gap-1 bg-[#0B1120] p-1 rounded-lg border border-slate-800">
            <button
              type="button"
              onClick={() => setDeepTab('bit_microscope')}
              className={`flex-1 py-1.5 px-2 rounded-md text-xs font-bold transition-colors whitespace-nowrap cursor-pointer ${
                deepTab === 'bit_microscope'
                  ? 'bg-cyan-500 text-slate-950'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              ١. مجهر العينات (32→16-bit)
            </button>
            <button
              type="button"
              onClick={() => setDeepTab('hex_dump')}
              className={`flex-1 py-1.5 px-2 rounded-md text-xs font-bold transition-colors whitespace-nowrap cursor-pointer ${
                deepTab === 'hex_dump'
                  ? 'bg-amber-500 text-slate-950'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              ٢. فاحص HMD1 Hex (212B)
            </button>
            <button
              type="button"
              onClick={() => setDeepTab('freertos_queue')}
              className={`flex-1 py-1.5 px-2 rounded-md text-xs font-bold transition-colors whitespace-nowrap cursor-pointer ${
                deepTab === 'freertos_queue'
                  ? 'bg-emerald-500 text-slate-950'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              ٣. طابور FreeRTOS (16)
            </button>
          </div>

          {/* TAB 1: BIT-LEVEL I2S MICROSCOPE (32-bit -> >>16 -> 0.10f Gain -> constrain ±1200) */}
          {deepTab === 'bit_microscope' && activePacket && bitPipeline && (
            <div className="flex-1 flex flex-col justify-between space-y-2 text-xs">
              <div className="flex items-center justify-between border-b border-slate-800 pb-1.5">
                <span className="font-bold text-cyan-300">
                  تشريح عينة الصوت في الحزمة #{activePacket.id} ({activePacket.startTimeMs.toFixed(2)} ms)
                </span>
                <span
                  className={`font-mono text-[11px] px-2 py-0.5 rounded ${
                    activePacket.status === 'delivered'
                      ? 'bg-cyan-950 text-cyan-300 border border-cyan-500/40'
                      : 'bg-red-950 text-red-300 border border-red-500/40'
                  }`}
                >
                  {activePacket.status === 'delivered' ? '✓ وصلت' : '✕ مفقودة (0)'}
                </span>
              </div>

              {/* Sample scrubber inside the 100 samples of the selected packet */}
              <div className="flex items-center justify-between gap-2 bg-slate-900/90 px-2.5 py-1.5 rounded border border-slate-800">
                <span className="text-[11px] text-slate-300">
                  اختر رقم العينة داخل الحزمة (<span className="font-mono text-cyan-300">pcm[{inspectedSampleIndex}]</span> من 0 إلى 99):
                </span>
                <input
                  type="range"
                  min={0}
                  max={99}
                  value={inspectedSampleIndex}
                  onChange={(e) => setInspectedSampleIndex(Number(e.target.value))}
                  className="w-28 accent-cyan-400 cursor-pointer"
                />
              </div>

              {/* 3-Stage Bit Pipeline Cards matching the exact .ino code lines */}
              <div className="space-y-1.5 font-mono text-[11px]" dir="ltr">
                {/* Stage 1: INMP441 32-bit I2S Read */}
                <div className="bg-slate-900/95 border border-slate-800 rounded p-2 flex items-center justify-between">
                  <div>
                    <div className="text-[10px] text-slate-400">
                      1. INMP441 I2S 32-bit Read (microphoneFrames[2*{inspectedSampleIndex}])
                    </div>
                    <div className="text-cyan-300 font-bold">
                      int32_t rawL = {bitPipeline.raw32BitMicrophoneWord} ({bitPipeline.raw32Hex})
                    </div>
                  </div>
                  <span className="text-[10px] bg-cyan-950 text-cyan-300 px-1.5 py-0.5 rounded">32-bit</span>
                </div>

                {/* Stage 2: >> 16 Bit-Shift into AudioPacket.pcm[i] */}
                <div className="bg-slate-900/95 border border-slate-800 rounded p-2 flex items-center justify-between">
                  <div>
                    <div className="text-[10px] text-slate-400">
                      2. ESP-NOW Packet Payload (rawL &gt;&gt; 16 — No Mic Boost)
                    </div>
                    <div className="text-yellow-300 font-bold">
                      int16_t pcm[{inspectedSampleIndex}] = {bitPipeline.tx16BitPcm} ({bitPipeline.tx16Hex})
                    </div>
                  </div>
                  <span className="text-[10px] bg-yellow-950 text-yellow-300 px-1.5 py-0.5 rounded">16-bit</span>
                </div>

                {/* Stage 3: MAX98357A PLAYBACK_GAIN (0.10f) + constrain(±1200) + * 65536 */}
                <div className="bg-slate-900/95 border border-slate-800 rounded p-2 flex items-center justify-between">
                  <div>
                    <div className="text-[10px] text-slate-400">
                      3. MAX98357A Output (* {PLAYBACK_GAIN.toFixed(2)}f ➔ constrain(±{PLAYBACK_LIMIT}) ➔ * 65536)
                    </div>
                    <div className="text-amber-300 font-bold">
                      sample = {bitPipeline.rxConstrained1200} ➔ out32 = {bitPipeline.rxFinal32Hex}
                    </div>
                  </div>
                  <span
                    className={`text-[10px] px-1.5 py-0.5 rounded ${
                      bitPipeline.wasConstrained
                        ? 'bg-red-950 text-red-300 border border-red-500/40'
                        : 'bg-emerald-950 text-emerald-300'
                    }`}
                  >
                    {bitPipeline.wasConstrained ? 'Clamped ±1200' : 'Linear Safe'}
                  </span>
                </div>
              </div>

              {/* Audible Comparison Button: Safe 0.10f Gain vs Unconstrained Clipping Distortion */}
              <div className="pt-1 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={activeAudioChannel === 'rx' ? onStopAudio : onPlayRx}
                  className="flex-1 py-1.5 px-2 rounded bg-emerald-950/70 hover:bg-emerald-900/80 border border-emerald-500/40 text-emerald-200 font-semibold text-[11px] cursor-pointer text-center"
                >
                  ▶ اسمع بالكسب الآمن (GAIN=0.10f, ±1200)
                </button>
                <button
                  type="button"
                  onClick={
                    activeAudioChannel === 'rx_clipped' ? onStopAudio : onPlayRxClipped
                  }
                  className={`flex-1 py-1.5 px-2 rounded border font-semibold text-[11px] cursor-pointer text-center ${
                    activeAudioChannel === 'rx_clipped'
                      ? 'bg-red-500 text-white border-red-400'
                      : 'bg-red-950/60 hover:bg-red-900/70 border-red-500/40 text-red-200'
                  }`}
                >
                  {activeAudioChannel === 'rx_clipped'
                    ? 'إيقاف صوت التشوّه'
                    : '⚡ ماذا لو ألغينا سقف ±1200؟ (اسمع الـ Clipping)'}
                </button>
              </div>
            </div>
          )}

          {/* TAB 2: LIVE 212-BYTE "HMD1" (0x484D4431) HEX DUMP ANALYZER */}
          {deepTab === 'hex_dump' && activePacket && (
            <div className="flex-1 flex flex-col justify-between space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-1 border-b border-slate-800 pb-1.5">
                <span className="font-bold text-amber-300">
                  بنية الـ {PACKET_TOTAL_BYTES} بايت في الذاكرة للحزمة #{activePacket.id}
                </span>
                <div className="flex items-center gap-1.5 text-[10px] font-mono" dir="ltr">
                  <span className="px-1.5 py-0.5 rounded bg-yellow-500/20 text-yellow-300 border border-yellow-500/40">
                    0..3: magic "HMD1"
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-300 border border-cyan-500/40">
                    4..11: hdr/seq
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                    12..211: pcm[100]
                  </span>
                </div>
              </div>

              {/* Hovered Byte Explanation Bar */}
              <div
                className="bg-slate-900 border border-slate-800 px-2.5 py-1 rounded font-mono text-[11px] text-cyan-300 truncate"
                dir="ltr"
              >
                {hoveredHexDesc ||
                  `Byte [00..03] = 31 44 4D 48 (Little-Endian uint32_t magic = 0x484D4431 = "HMD1")`}
              </div>

              {/* Scrollable Wireshark-style Hex Matrix (212 bytes) */}
              <div
                className="h-44 overflow-y-auto bg-[#04070F] border border-slate-800 rounded p-2 font-mono text-[10px] leading-relaxed select-text"
                dir="ltr"
              >
                {Array.from({ length: Math.ceil(hexCells.length / 16) }, (_, rowIdx) => {
                  const rowSlice = hexCells.slice(rowIdx * 16, rowIdx * 16 + 16);
                  const offsetHex = (rowIdx * 16).toString(16).toUpperCase().padStart(4, '0');
                  return (
                    <div key={rowIdx} className="flex items-center justify-between gap-2 py-0.5 hover:bg-slate-900/60 px-1 rounded">
                      <span className="text-slate-500 shrink-0">{offsetHex}:</span>
                      <div className="flex items-center gap-1 flex-1 flex-wrap">
                        {rowSlice.map((cell) => {
                          const colorClass =
                            cell.field === 'magic'
                              ? 'bg-yellow-500/25 text-yellow-300 font-bold border border-yellow-500/40'
                              : cell.field === 'version' || cell.field === 'count'
                              ? 'bg-emerald-500/25 text-emerald-300 font-bold'
                              : cell.field === 'sequence'
                              ? 'bg-cyan-500/25 text-cyan-300 font-bold'
                              : cell.field === 'reserved'
                              ? 'bg-purple-500/20 text-purple-300'
                              : 'text-slate-300 hover:bg-slate-800';
                          return (
                            <span
                              key={cell.offset}
                              onMouseEnter={() =>
                                setHoveredHexDesc(
                                  `Byte [${cell.offset} / 0x${cell.offset
                                    .toString(16)
                                    .toUpperCase()}] = 0x${cell.hex} | ${cell.label}`
                                )
                              }
                              className={`px-1 rounded cursor-pointer ${colorClass}`}
                            >
                              {cell.hex}
                            </span>
                          );
                        })}
                      </div>
                      <span className="text-slate-500 tracking-widest shrink-0">
                        {rowSlice.map((c) => c.ascii).join('')}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* TAB 3: FREERTOS 16-PACKET RECEIVE QUEUE & LATENCY DROP VISUALIZER */}
          {deepTab === 'freertos_queue' && (
            <div className="flex-1 flex flex-col justify-between space-y-2.5 text-xs">
              <div className="flex items-center justify-between border-b border-slate-800 pb-1.5">
                <span className="font-bold text-emerald-300">
                  محاكي طابور الاستقبال FreeRTOS (RX_QUEUE_LENGTH = 16)
                </span>
                <span className="font-mono text-[11px] text-cyan-300" dir="ltr">
                  Queue: {queueDepth}/16 ({(queueDepth * PACKET_DURATION_MS).toFixed(1)} ms)
                </span>
              </div>

              {/* 16 Visual Queue Slots with the > 8 Latency Drop Threshold Marker */}
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <span>سعة الطابور (16 حزمة = 100ms):</span>
                  <span className="text-amber-300 font-mono">
                    حد التخلص من التأخير الزائد: &gt; 8 حزم (50ms)
                  </span>
                </div>

                <div
                  className="grid grid-cols-16 gap-1 bg-[#04070F] p-2 rounded border border-slate-800"
                  dir="ltr"
                >
                  {Array.from({ length: 16 }, (_, slotIdx) => {
                    const slotNum = slotIdx + 1;
                    const isFilled = slotNum <= queueDepth;
                    const isAboveLatencyThreshold = slotNum > 8;
                    return (
                      <div
                        key={slotIdx}
                        title={`Slot #${slotNum} (${(slotNum * 6.25).toFixed(2)} ms)`}
                        className={`h-9 rounded flex flex-col items-center justify-center font-mono text-[10px] border transition-all ${
                          isFilled
                            ? isAboveLatencyThreshold
                              ? 'bg-red-500 text-white border-red-300 font-bold'
                              : 'bg-emerald-500/85 text-slate-950 border-emerald-300 font-bold'
                            : isAboveLatencyThreshold
                            ? 'bg-red-950/25 text-slate-600 border-red-900/40'
                            : 'bg-slate-900 text-slate-600 border-slate-800'
                        }`}
                      >
                        <span>{slotNum}</span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Exact C++ Code Rule from writePlayback() */}
              <div className="bg-slate-900/95 border border-slate-800 rounded p-2 space-y-1">
                <div className="font-mono text-[10px] text-cyan-300" dir="ltr">
                  while (uxQueueMessagesWaiting(receiveQueue) &gt; 8) &#123; xQueueReceive(...); &#125;
                </div>
                <p className="text-[11px] text-slate-200 leading-snug">
                  {queueAutoDiscardLog}
                </p>
              </div>

              {/* Interactive Stress-Test Buttons for the Viva Committee */}
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={handleSimulateCpuJitterSpike}
                  className="flex-1 py-1.5 px-2.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/50 text-amber-300 font-bold text-[11px] cursor-pointer text-center"
                >
                  ⚡ محاكاة تأخر المعالج (Jitter &gt; 8 حزم)
                </button>
                <button
                  type="button"
                  onClick={handleSimulateQueueFullDrop}
                  className="flex-1 py-1.5 px-2.5 rounded bg-red-500/20 hover:bg-red-500/30 border border-red-500/50 text-red-300 font-bold text-[11px] cursor-pointer text-center"
                >
                  🚨 محاكاة امتلاء الطابور (16/16 DROP++)
                </button>
                <div className="bg-slate-900 border border-slate-800 px-2.5 py-1 rounded text-center font-mono text-[10px]" dir="ltr">
                  <div className="text-slate-400">Trimmed / Drops</div>
                  <div className="text-amber-300 font-bold">
                    {queueTrimmedCount} / {queueOverflowDrops}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
