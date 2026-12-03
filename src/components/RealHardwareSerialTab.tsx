import React, { useEffect, useRef, useState } from 'react';
import {
  HardwareDataSource,
  PACKET_MAGIC_HEX,
  PACKET_TOTAL_BYTES,
  PLAYBACK_GAIN,
  PLAYBACK_LIMIT,
  RADIO_CHANNEL,
  SerialTelemetryEntry,
} from '../types/radio';
import { getSampleArduinoSerialLog, parseSerialLogLine } from '../utils/serialParser';

interface RealHardwareSerialTabProps {
  dataSource: HardwareDataSource;
  onChangeDataSource: (src: HardwareDataSource) => void;
}

// Type definition for Web Serial API navigator extension with readable & writable streams
interface SerialPort {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readable?: ReadableStream<Uint8Array>;
  writable?: WritableStream<Uint8Array>;
}

export const RealHardwareSerialTab: React.FC<RealHardwareSerialTabProps> = ({
  dataSource,
  onChangeDataSource,
}) => {
  const [entries, setEntries] = useState<SerialTelemetryEntry[]>([]);
  const [isConnected, setIsConnected] = useState(false);
  const [serialError, setSerialError] = useState<string | null>(null);
  const [rawLogPreview, setRawLogPreview] = useState<string[]>([]);

  const portRef = useRef<SerialPort | null>(null);
  const readerRef = useRef<ReadableStreamDefaultReader<string> | null>(null);
  const keepReadingRef = useRef(false);
  const rmsCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const webSerialSupported =
    typeof navigator !== 'undefined' && 'serial' in navigator;

  const latestEntry: SerialTelemetryEntry = entries[entries.length - 1] || {
    timestampMs: 0,
    rawLine: '',
    mode: 'RX',
    micL: 0,
    micR: 0,
    rms: 0,
    rawStatus: 'NONZERO',
    speakerActive: false,
    txSlot: 'L',
    packetsSent: 0,
    packetsFailed: 0,
    packetsReceived: 0,
    packetsLost: 0,
    busyDrops: 0,
    sendErrors: 0,
    macAddress: '24:6F:28:4A:9C:10',
  };

  // Send single-character Serial command ('m', 'l', 'r', 'h') to the connected ESP32 board
  // as handled in `pollControls()` inside the user's `.ino` firmware
  const sendSerialCommand = async (cmdChar: 'm' | 'l' | 'r' | 'h') => {
    if (isConnected && portRef.current?.writable) {
      try {
        const writer = portRef.current.writable.getWriter();
        const encoder = new TextEncoder();
        await writer.write(encoder.encode(cmdChar));
        writer.releaseLock();
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'تعذر إرسال الأمر للبوردة';
        setSerialError(msg);
      }
      return;
    }

    // If testing with a saved log or before USB connection, simulate the exact `.ino` Serial response
    const nowTime = (latestEntry.timestampMs || 0) + 200;
    let simulatedLine = '';
    if (cmdChar === 'm') {
      simulatedLine = !latestEntry.speakerActive
        ? 'RECEIVED AUDIO: ON (low level)'
        : 'RECEIVED AUDIO: MUTED';
    } else if (cmdChar === 'l') {
      simulatedLine = 'TX microphone slot: LEFT';
    } else if (cmdChar === 'r') {
      simulatedLine = 'TX microphone slot: RIGHT';
    } else if (cmdChar === 'h') {
      const helpLines = [
        'PTT GPIO13: hold to transmit, release to receive.',
        'Middle GPIO23: toggle received audio; starts MUTED.',
        'Serial m: toggle mute | l: TX left slot | r: TX right slot',
        'Screen row 1: own MAC; row 2: T/R, local L/R levels, M/S.',
      ];
      setRawLogPreview((prev) => [...prev.slice(-35), ...helpLines]);
      return;
    }

    if (simulatedLine) {
      setRawLogPreview((prev) => [...prev.slice(-35), `> Sent '${cmdChar}': ${simulatedLine}`]);
      const parsed = parseSerialLogLine(simulatedLine, nowTime, latestEntry);
      if (parsed) {
        setEntries((prev) => [...prev.slice(-119), parsed]);
      }
    }
  };

  // Connect to physical ESP32 via Web Serial API at 115200 baud
  const handleConnectUsb = async () => {
    setSerialError(null);
    if (!webSerialSupported) {
      setSerialError(
        'متصفحك الحالي لا يدعم Web Serial API. يرجى فتح الموقع في Google Chrome أو Microsoft Edge على الكمبيوتر لتوصيل الـ ESP32 بالـ USB، أو استورد ملف سجل محفوظ.'
      );
      return;
    }

    try {
      const navSerial = (
        navigator as unknown as { serial: { requestPort: () => Promise<SerialPort> } }
      ).serial;
      const port = await navSerial.requestPort();
      await port.open({ baudRate: 115200 });

      portRef.current = port;
      keepReadingRef.current = true;
      setIsConnected(true);
      onChangeDataSource('usb_live');
      setEntries([]);
      setRawLogPreview([]);

      const textDecoder = new TextDecoderStream();
      if (port.readable) {
        port.readable
          .pipeTo(textDecoder.writable as unknown as WritableStream<Uint8Array>)
          .catch(() => {});
        const reader = textDecoder.readable.getReader();
        readerRef.current = reader;

        let lineBuffer = '';
        let lastParsed: SerialTelemetryEntry | undefined = undefined;
        const startTime = performance.now();

        while (keepReadingRef.current) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) {
            lineBuffer += value;
            const lines = lineBuffer.split(/\r?\n/);
            lineBuffer = lines.pop() || '';

            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed) continue;
              setRawLogPreview((prev) => [...prev.slice(-40), trimmed]);
              const parsed = parseSerialLogLine(
                trimmed,
                performance.now() - startTime,
                lastParsed
              );
              if (parsed) {
                lastParsed = parsed;
                setEntries((prev) => [...prev.slice(-120), parsed]);
              }
            }
          }
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذر فتح منفذ USB Serial';
      setSerialError(`لم يتم الاتصال بالمنفذ التسلسلي: ${msg}`);
      setIsConnected(false);
    }
  };

  const handleDisconnectUsb = async () => {
    keepReadingRef.current = false;
    try {
      if (readerRef.current) {
        await readerRef.current.cancel();
        readerRef.current = null;
      }
      if (portRef.current) {
        await portRef.current.close();
        portRef.current = null;
      }
    } catch {
      // Ignore close errors
    }
    setIsConnected(false);
    onChangeDataSource('simulation');
  };

  const processLogText = (content: string) => {
    const lines = content.split(/\r?\n/);
    const parsedList: SerialTelemetryEntry[] = [];
    const rawLines: string[] = [];
    let lastParsed: SerialTelemetryEntry | undefined = undefined;
    let timeCursor = 0;

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      rawLines.push(trimmed);
      timeCursor += 1000; // printStatus() runs every 1000ms (1 second) in the .ino code
      const parsed = parseSerialLogLine(trimmed, timeCursor, lastParsed);
      if (parsed) {
        lastParsed = parsed;
        parsedList.push(parsed);
      }
    }

    setRawLogPreview(rawLines.slice(-40));
    setEntries(parsedList);
    onChangeDataSource('saved_log');
    setSerialError(null);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        processLogText(reader.result);
      }
    };
    reader.readAsText(file);
  };

  const handleLoadBuiltInSampleLog = () => {
    const sample = getSampleArduinoSerialLog();
    processLogText(sample);
  };

  useEffect(() => {
    return () => {
      keepReadingRef.current = false;
    };
  }, []);

  // Draw the exact 120-point Local Microphone Chart from `updateChart()` in the `.ino` code:
  // "Chart: local mic; L solid, R dotted; relative scale, not dB."
  useEffect(() => {
    const canvas = rmsCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = canvas.clientWidth || 680;
    const height = canvas.clientHeight || 190;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.scale(dpr, dpr);

    ctx.fillStyle = '#070B14';
    ctx.fillRect(0, 0, width, height);

    // Reference grid lines
    ctx.strokeStyle = '#1E293B';
    ctx.lineWidth = 1;
    for (let r = 0.25; r <= 0.75; r += 0.25) {
      ctx.beginPath();
      ctx.moveTo(0, height * r);
      ctx.lineTo(width, height * r);
      ctx.stroke();
    }

    if (entries.length === 0) {
      ctx.fillStyle = '#64748B';
      ctx.font = '12px "Cairo", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(
        'لا توجد قراءات حالياً — وصّل الـ ESP32 عبر USB (115200) أو اضغط «تحميل سجل كود البوردة التجريبي»',
        width / 2,
        height / 2
      );
      return;
    }

    // Dynamic auto-scaling exactly like the .ino code:
    // `float scale = 20.0f; for (i) scale = fmaxf(scale, fmaxf(graphL[i], graphR[i]));`
    let scale = 20.0;
    for (const e of entries) {
      scale = Math.max(scale, e.micL, e.micR);
    }

    const padBottom = 24;
    const plotHeight = height - padBottom - 16;

    // 1. Draw L Channel (Solid Line - Cyan during TX, Amber during RX)
    ctx.lineWidth = 2.2;
    for (let i = 1; i < entries.length; i++) {
      const prev = entries[i - 1];
      const curr = entries[i];
      const x1 = ((i - 1) / Math.max(1, entries.length - 1)) * width;
      const x2 = (i / Math.max(1, entries.length - 1)) * width;
      const y1 = height - padBottom - Math.min(1, prev.micL / scale) * plotHeight;
      const y2 = height - padBottom - Math.min(1, curr.micL / scale) * plotHeight;

      ctx.strokeStyle = curr.mode === 'TX' ? '#06B6D4' : '#F59E0B';
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }

    // 2. Draw R Channel (Dotted Line / Pixels, matching `if (i % 2 == 0) display.drawPixel(5 + i, rightY)`)
    ctx.fillStyle = '#FACC15';
    for (let i = 0; i < entries.length; i++) {
      const curr = entries[i];
      const x = (i / Math.max(1, entries.length - 1)) * width;
      const y = height - padBottom - Math.min(1, curr.micR / scale) * plotHeight;
      ctx.beginPath();
      ctx.arc(x, y, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // X-axis & Auto-Scale labels
    ctx.fillStyle = '#94A3B8';
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText(`Auto-Scale Max: ${scale.toFixed(1)} (Relative Scale, not dB)`, 8, 14);
    ctx.fillText('0.0s (Start)', 8, height - 6);
    ctx.textAlign = 'right';
    const lastSec = (latestEntry.timestampMs / 1000).toFixed(1);
    ctx.fillText(`T+${lastSec}s (${entries.length} / 120 pts)`, width - 8, height - 6);
  }, [entries, latestEntry.timestampMs]);

  const dynamicMax = Math.max(20, latestEntry.micL, latestEntry.micR, 350);
  const micLPercent = Math.min(100, Math.round((latestEntry.micL / dynamicMax) * 100));
  const micRPercent = Math.min(100, Math.round((latestEntry.micR / dynamicMax) * 100));

  return (
    <div className="w-full max-w-[1400px] mx-auto p-4 space-y-4">
      {/* Top Bar: Explicit Data Source Indicator & USB / File Controls */}
      <div className="bg-[#0B1120] border border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-base font-bold text-slate-100">
              البوردة الحقيقية — WALKIE MAC CHART (MAC FIX REV 2 — 115200 baud)
            </h2>
            <span className="text-xs font-semibold px-2.5 py-1 rounded border bg-slate-900 border-slate-700 text-cyan-300">
              مصدر البيانات الحالي:{' '}
              {dataSource === 'usb_live'
                ? 'USB مباشر (115200)'
                : dataSource === 'saved_log'
                ? 'سجل محفوظ'
                : 'محاكاة'}
            </span>
            <span className="text-xs font-mono text-yellow-300 bg-yellow-950/40 border border-yellow-600/40 px-2 py-0.5 rounded" dir="ltr">
              MAC: {latestEntry.macAddress || '24:6F:28:4A:9C:10'} | CH{RADIO_CHANNEL}
            </span>
          </div>
          <p className="text-xs text-slate-400">
            مطابق تماماً لدالة <span className="font-mono text-cyan-300">printStatus()</span> في كود الـ <span className="font-mono">.ino</span> الخاص بك (<span className="font-mono">GPIO13=PTT</span>، <span className="font-mono">GPIO23=MUTE</span>، <span className="font-mono">SDA=26/SCL=25</span>، وحزمة <span className="font-mono">{PACKET_MAGIC_HEX}</span> بحجم <span className="font-mono">{PACKET_TOTAL_BYTES}B</span>).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isConnected ? (
            <button
              type="button"
              onClick={handleConnectUsb}
              className="px-4 py-2 rounded-lg text-xs font-bold bg-cyan-500 hover:bg-cyan-400 text-slate-950 transition-colors cursor-pointer"
            >
              توصيل ESP32 عبر USB (115200)
            </button>
          ) : (
            <button
              type="button"
              onClick={handleDisconnectUsb}
              className="px-4 py-2 rounded-lg text-xs font-bold bg-red-500/20 hover:bg-red-500/30 text-red-300 border border-red-500/50 transition-colors cursor-pointer"
            >
              فصل منفذ USB
            </button>
          )}

          <input
            ref={fileInputRef}
            type="file"
            accept=".txt,.log,.csv"
            onChange={handleFileUpload}
            className="hidden"
          />

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="px-3 py-2 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors cursor-pointer"
          >
            استيراد ملف سجل (.log / .txt)
          </button>

          <button
            type="button"
            onClick={handleLoadBuiltInSampleLog}
            className="px-3 py-2 rounded-lg text-xs font-semibold bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/40 transition-colors cursor-pointer"
          >
            تحميل سجل كود البوردة التجريبي
          </button>
        </div>
      </div>

      {serialError && (
        <div className="bg-red-950/60 border border-red-500/50 text-red-200 px-4 py-2.5 rounded-lg text-xs">
          {serialError}
        </div>
      )}

      {/* Interactive Serial Commands Bar (pollControls: 'm', 'l', 'r', 'h') */}
      <div className="bg-[#0B1120] border border-slate-800 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-2">
          <span className="font-bold text-slate-200">
            أوامر التحكم عبر الـ Serial (تُرسل إلى دالة <span className="font-mono text-cyan-300">pollControls()</span> في البوردة):
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => sendSerialCommand('m')}
            className="px-3 py-1.5 rounded bg-slate-900 hover:bg-slate-800 border border-amber-500/40 text-amber-300 font-semibold cursor-pointer"
          >
            إرسال <span className="font-mono">'m'</span> — تبديل كتم السماعة (GPIO23 Mute Toggle)
          </button>
          <button
            type="button"
            onClick={() => sendSerialCommand('l')}
            className={`px-3 py-1.5 rounded border font-semibold cursor-pointer ${
              latestEntry.txSlot === 'L'
                ? 'bg-cyan-950 border-cyan-400 text-cyan-200'
                : 'bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-300'
            }`}
          >
            إرسال <span className="font-mono">'l'</span> — قناة المايك LEFT
          </button>
          <button
            type="button"
            onClick={() => sendSerialCommand('r')}
            className={`px-3 py-1.5 rounded border font-semibold cursor-pointer ${
              latestEntry.txSlot === 'R'
                ? 'bg-cyan-950 border-cyan-400 text-cyan-200'
                : 'bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-300'
            }`}
          >
            إرسال <span className="font-mono">'r'</span> — قناة المايك RIGHT
          </button>
          <button
            type="button"
            onClick={() => sendSerialCommand('h')}
            className="px-3 py-1.5 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 font-semibold cursor-pointer"
          >
            إرسال <span className="font-mono">'h'</span> — طباعة التعليمات (printHelp)
          </button>
        </div>
      </div>

      {/* Telemetry Cards Grid matching printStatus() fields */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        {/* Card 1: MODE & PTT GPIO13 */}
        <div className="bg-[#0B1120] border border-slate-800 rounded-xl p-4">
          <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
            <span>وضع البوردة (MODE)</span>
            <span className="font-mono text-[11px] text-cyan-400">PTT = GPIO13</span>
          </div>
          <div
            className={`text-2xl font-mono font-bold ${
              latestEntry.mode === 'TX' ? 'text-cyan-400' : 'text-amber-400'
            }`}
          >
            {latestEntry.mode === 'TX' ? 'TX — إرسال نشط' : 'RX — وضع استقبال'}
          </div>
          <div className="text-[11px] text-slate-400 mt-1 flex items-center justify-between">
            <span>RAW: <strong className={latestEntry.rawStatus === 'NONZERO' ? 'text-emerald-400 font-mono' : 'text-red-400 font-mono'}>{latestEntry.rawStatus}</strong></span>
            <span>TX_SLOT: <strong className="font-mono text-cyan-300">{latestEntry.txSlot}</strong></span>
          </div>
        </div>

        {/* Card 2: Speaker Status (Starts MUTED, GPIO23 toggles) */}
        <div className="bg-[#0B1120] border border-slate-800 rounded-xl p-4">
          <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
            <span>حالة السماعة (SPK)</span>
            <span className="font-mono text-[11px] text-amber-400">MUTE = GPIO23</span>
          </div>
          <div
            className={`text-2xl font-mono font-bold ${
              latestEntry.speakerActive ? 'text-amber-400' : 'text-slate-500'
            }`}
          >
            {latestEntry.speakerActive ? 'ON (Low Level)' : 'MUTED (مكتومة)'}
          </div>
          <div className="text-[11px] text-slate-400 mt-1 font-mono" dir="ltr">
            GAIN: {PLAYBACK_GAIN.toFixed(2)}f | LIMIT: ±{PLAYBACK_LIMIT}
          </div>
        </div>

        {/* Card 3: Local Mic L / R Standard Deviation Levels */}
        <div className="bg-[#0B1120] border border-slate-800 rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-400">مستوى المايك المحلي (MIC L / R)</span>
            <span className="font-mono text-cyan-300" dir="ltr">
              L:{latestEntry.micL.toFixed(2)} | R:{latestEntry.micR.toFixed(2)}
            </span>
          </div>
          <div className="space-y-1.5" dir="ltr">
            <div className="w-full h-2.5 bg-slate-900 rounded overflow-hidden border border-slate-800">
              <div
                className="h-full bg-cyan-400 transition-all duration-100"
                style={{ width: `${micLPercent}%` }}
              />
            </div>
            <div className="w-full h-2.5 bg-slate-900 rounded overflow-hidden border border-slate-800">
              <div
                className="h-full bg-yellow-400 transition-all duration-100"
                style={{ width: `${micRPercent}%` }}
              />
            </div>
          </div>
          <div className="text-[10px] text-slate-400">
            خط متصل للقناة L، ونقاط للقناة R (مقياس نسبي وليس dB)
          </div>
        </div>

        {/* Card 4: Exact ESP-NOW & FreeRTOS Queue Counters from printStatus() */}
        <div className="bg-[#0B1120] border border-slate-800 rounded-xl p-3.5">
          <div className="text-xs text-slate-400 mb-1.5">
            عدادات الحزم والطابور (ESP-NOW & Queue)
          </div>
          <div className="grid grid-cols-3 gap-1.5 text-center font-mono">
            <div className="bg-slate-900 p-1 rounded border border-slate-800">
              <div className="text-[9px] text-slate-400">TX_CB_OK</div>
              <div className="text-xs font-bold text-cyan-400">{latestEntry.packetsSent}</div>
            </div>
            <div className="bg-slate-900 p-1 rounded border border-slate-800">
              <div className="text-[9px] text-slate-400">RX</div>
              <div className="text-xs font-bold text-amber-400">{latestEntry.packetsReceived}</div>
            </div>
            <div className="bg-slate-900 p-1 rounded border border-slate-800">
              <div className="text-[9px] text-slate-400">RX DROP</div>
              <div className="text-xs font-bold text-red-400">{latestEntry.packetsLost}</div>
            </div>
            <div className="bg-slate-900 p-1 rounded border border-slate-800">
              <div className="text-[9px] text-slate-400">TX FAIL</div>
              <div className="text-xs font-bold text-red-300">{latestEntry.packetsFailed}</div>
            </div>
            <div className="bg-slate-900 p-1 rounded border border-slate-800">
              <div className="text-[9px] text-slate-400">BUSY_DROP</div>
              <div className="text-xs font-bold text-slate-300">{latestEntry.busyDrops}</div>
            </div>
            <div className="bg-slate-900 p-1 rounded border border-slate-800">
              <div className="text-[9px] text-slate-400">SEND_ERR</div>
              <div className="text-xs font-bold text-slate-300">{latestEntry.sendErrors}</div>
            </div>
          </div>
        </div>
      </div>

      {/* Main Hardware Chart (120-Point Local Mic L Solid / R Dotted) & Serial Monitor Console */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-8 bg-[#0B1120] border border-slate-800 rounded-xl p-4 flex flex-col justify-between">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div>
              <h3 className="text-sm font-bold text-slate-200">
                رسم المايك المحلي عبر الزمن (120-Point Local Mic Chart — L Solid / R Dotted)
              </h3>
              <p className="text-xs text-slate-400">
                يطابق دالة <span className="font-mono text-cyan-300">updateChart()</span> في كودك: يقيس الانحراف المعياري للمايك المحلي (<span className="font-mono">L</span> خط متصل، <span className="font-mono">R</span> نقاط صفراء). رسم طيف FFT حي يتطلب إرسال عينات الـ PCM الخام عبر الـ Serial.
              </p>
            </div>
            <span className="font-mono text-xs text-cyan-400" dir="ltr">
              L={latestEntry.micL.toFixed(2)} | R={latestEntry.micR.toFixed(2)}
            </span>
          </div>

          <div className="w-full h-48" dir="ltr">
            <canvas
              ref={rmsCanvasRef}
              className="w-full h-full rounded border border-slate-800"
            />
          </div>
        </div>

        {/* Raw Serial Log Stream */}
        <div className="lg:col-span-4 bg-[#0B1120] border border-slate-800 rounded-xl p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between border-b border-slate-800 pb-2 mb-2">
            <span className="text-xs font-bold text-slate-200">
              سجل منفذ Serial المباشر (115200 baud)
            </span>
            <span className="text-[11px] font-mono text-slate-400" dir="ltr">
              {rawLogPreview.length} lines
            </span>
          </div>

          <div
            className="h-48 overflow-y-auto bg-[#070B14] border border-slate-800/90 rounded p-2.5 font-mono text-[11px] text-slate-300 space-y-1 text-left"
            dir="ltr"
          >
            {rawLogPreview.length === 0 ? (
              <div className="text-slate-500 text-center py-12">
                Waiting for serial lines at 115200 baud...
              </div>
            ) : (
              rawLogPreview.map((line, i) => (
                <div key={i} className="truncate hover:text-cyan-300">
                  {line}
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
