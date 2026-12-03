import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DigitalCommCourseTab } from './components/DigitalCommCourseTab';
import { RadioLabScene2D } from './components/RadioLabScene2D';
import { RadioLabScene3D } from './components/RadioLabScene3D';
import { RealHardwareSerialTab } from './components/RealHardwareSerialTab';
import { SynchronizedTelemetryDock } from './components/SynchronizedTelemetryDock';
import {
  BoardComponentId,
  HardwareDataSource,
  LossPattern,
  PACKET_DURATION_MS,
  SAMPLE_RATE,
  SAMPLES_PER_PACKET,
} from './types/radio';
import {
  buildUnconstrainedClippedBuffer,
  generatePresetRadioCall,
  RadioAudioPlayer,
  runPacketSimulation,
} from './utils/audioEngine';

interface VivaTourStepInfo {
  step: number;
  title: string;
  subtitle: string;
}

const VIVA_TOUR_STEPS: VivaTourStepInfo[] = [
  {
    step: 1,
    title: 'الخطوة ١/٤: واجهة الجهاز الأمامية وإدخال الصوت الرقمي (I2S & OLED)',
    subtitle:
      'يلتقط مايك INMP441 الصوت بدقة 32-bit (16,000 Hz) على الأرجل (BCLK=18, WS=19, DATA=21)، وتعرض شاشة OLED (SDA=26, SCL=25) عنوان الـ MAC ورسم الـ 120 نقطة الحي.',
  },
  {
    step: 2,
    title: 'الخطوة ٢/٤: ظهر البوردة المفكك ودائرة تنعيم التغذية (LC Power Filter & MAX98357A)',
    subtitle:
      'تم قلب وتفكيك البوردة لإظهار معالج ESP32 (38-Pin)، ومكبر الصوت البنفسجي MAX98357A (GPIO5)، ومرشح التغذية (ملف توريد نحاسي 10mH + مكثف 1000µF 16V) لعزل شوشرة الـ Wi-Fi.',
  },
  {
    step: 3,
    title: 'الخطوة ٣/٤: تشريح حزمة ESP-NOW في الهواء ببصمة "HMD1" (212 Bytes)',
    subtitle:
      'توقيف حزمة لاسلكية على القناة CH1 لفحص الـ 212 بايت: الترويسة السحرية 0x484D4431 ("HMD1") + رقم التتابع + 100 عينة صوتية (int16_t pcm[100] = 6.25 ms).',
  },
  {
    step: 4,
    title: 'الخطوة ٤/٤: تجربة المسافة والعوائق ومقارنة «نفس الفقد، صوت مختلف»',
    subtitle:
      'مقارنة أثر ضياع نفس عدد الحزم متفرقةً مقابل ضياعها متتاليةً في منتصف الكلام، مع اختبار طابور الاستقبال FreeRTOS (16 حزمة) وكسب السماعة الآمن (0.10f / ±1200).',
  },
];

export default function App() {
  // Active Top-Level Tab: 'lab' (3D Interactive Simulation) | 'course' (Digital Comm Curriculum) | 'hardware' (Real ESP32 USB Serial)
  const [activeTab, setActiveTab] = useState<'lab' | 'course' | 'hardware'>('lab');
  const [dataSource, setDataSource] = useState<HardwareDataSource>('simulation');

  // 3D vs Lightweight 2D mode
  const [use2DFallback, setUse2DFallback] = useState<boolean>(false);

  // Audio Buffer State (16,000 Hz Mono Float32Array)
  const [txSamples, setTxSamples] = useState<Float32Array>(() => generatePresetRadioCall());
  const [sourceLabel, setSourceLabel] = useState<string>('نداء جاهز (عينة معملية 16kHz)');

  // Channel Loss & Physical 3D Environment Parameters (Distance 1..50m & Concrete Wall Obstacle)
  const [lossPercent, setLossPercent] = useState<number>(10);
  const [lossPattern, setLossPattern] = useState<LossPattern>('distributed');
  const [distanceMeters, setDistanceMeters] = useState<number>(8);
  const [hasConcreteWall, setHasConcreteWall] = useState<boolean>(false);

  // 3D Scene & Inspection Controls
  const [isExploded, setIsExploded] = useState<boolean>(false);
  const [isSlowMotion, setIsSlowMotion] = useState<boolean>(false);
  const [isPaused, setIsPaused] = useState<boolean>(false);
  const [selectedComponent, setSelectedComponent] = useState<BoardComponentId>('none');
  const [selectedPacketId, setSelectedPacketId] = useState<number | null>(145);
  const [cameraResetTrigger, setCameraResetTrigger] = useState<number>(0);

  // Guided 4-Step Viva Presentation Tour State
  const [guidedTourStep, setGuidedTourStep] = useState<number | null>(null);

  // Playback & Transmission Animation State
  const [isTransmitting, setIsTransmitting] = useState<boolean>(false);
  const [activeAudioChannel, setActiveAudioChannel] = useState<'tx' | 'rx' | 'rx_clipped' | null>(
    null
  );
  const [playbackProgress, setPlaybackProgress] = useState<number>(0);

  // Push-to-Talk (PTT) Live Microphone Recording State
  const [isRecordingMic, setIsRecordingMic] = useState<boolean>(false);
  const [hasShownMicNotice, setHasShownMicNotice] = useState<boolean>(false);
  const [showMicBanner, setShowMicBanner] = useState<boolean>(false);

  const audioPlayerRef = useRef<RadioAudioPlayer | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const recordedChunksRef = useRef<Float32Array[]>([]);

  useEffect(() => {
    audioPlayerRef.current = new RadioAudioPlayer();
    return () => {
      audioPlayerRef.current?.stop();
    };
  }, []);

  // Run scientific 16kHz / 100-sample packetization simulation for current pattern
  const simulation = useMemo(() => {
    return runPacketSimulation(txSamples, lossPercent, lossPattern, sourceLabel);
  }, [txSamples, lossPercent, lossPattern, sourceLabel]);

  // Companion comparison result ("نفس الفقد، صوت مختلف")
  const comparisonPair = useMemo(() => {
    const dist = runPacketSimulation(txSamples, lossPercent, 'distributed', sourceLabel);
    const burst = runPacketSimulation(txSamples, lossPercent, 'burst', sourceLabel);
    return { dist, burst };
  }, [txSamples, lossPercent, sourceLabel]);

  // Play TX (original), RX (safe 0.10f gain), or RX_CLIPPED (unconstrained distortion demo)
  const playChannelAudio = useCallback(
    (channel: 'tx' | 'rx' | 'rx_clipped', customSim = simulation) => {
      if (!audioPlayerRef.current) return;
      const bufferToPlay =
        channel === 'tx'
          ? customSim.txBuffer
          : channel === 'rx_clipped'
          ? buildUnconstrainedClippedBuffer(customSim.rxBuffer)
          : customSim.rxBuffer;

      setIsTransmitting(true);
      setActiveAudioChannel(channel);
      setIsPaused(false);

      audioPlayerRef.current.playBuffer(
        bufferToPlay,
        (ratio) => {
          setPlaybackProgress(ratio);
        },
        () => {
          setIsTransmitting(false);
          setActiveAudioChannel(null);
        }
      );
    },
    [simulation]
  );

  // Play any custom Float32Array buffer (used by the Digital Comm Course Tab Killer Feature)
  const playCustomCourseBuffer = useCallback((buffer: Float32Array) => {
    if (!audioPlayerRef.current) return;
    setIsTransmitting(true);
    setActiveAudioChannel('rx');
    audioPlayerRef.current.playBuffer(
      buffer,
      (ratio) => {
        setPlaybackProgress(ratio);
      },
      () => {
        setIsTransmitting(false);
        setActiveAudioChannel(null);
      }
    );
  }, []);

  const stopAudio = useCallback(() => {
    audioPlayerRef.current?.stop();
    setIsTransmitting(false);
    setActiveAudioChannel(null);
  }, []);

  // Update physical 3D distance (1m..50m) or concrete wall barrier and auto-calculate realistic RF packet loss
  const handlePhysicalChannelChange = (newDistMeters: number, newWallState: boolean) => {
    setDistanceMeters(newDistMeters);
    setHasConcreteWall(newWallState);
    // Path-loss model: 1..6m = 0% loss, up to ~28% at 50m, +18% attenuation if Concrete Wall is placed
    const distLoss = newDistMeters <= 5 ? 0 : Math.round(((newDistMeters - 5) / 45) * 26);
    const wallLoss = newWallState ? 18 : 0;
    const computedLoss = Math.min(100, distLoss + wallLoss);
    setLossPercent(computedLoss);
    if (newWallState) {
      setLossPattern('burst');
    }
  };

  // Apply Guided Viva Tour Step choreography
  const applyVivaTourStep = useCallback(
    (step: number | null) => {
      setGuidedTourStep(step);
      setActiveTab('lab');
      if (step === null) {
        setIsExploded(false);
        setIsSlowMotion(false);
        setIsPaused(false);
        setSelectedComponent('none');
        setCameraResetTrigger((c) => c + 1);
        return;
      }

      if (step === 1) {
        // Step 1: Close-up Front Board (OLED + INMP441 Mic)
        setIsExploded(false);
        setIsSlowMotion(false);
        setIsPaused(false);
        setSelectedComponent('mic');
      } else if (step === 2) {
        // Step 2: Flip to Backside + Exploded View (ESP32 + MAX98357A + 1000uF + 10mH LC Filter)
        setIsExploded(true);
        setIsSlowMotion(false);
        setIsPaused(false);
        setSelectedComponent('lc_filter');
      } else if (step === 3) {
        // Step 3: Mid-air HMD1 212-Byte Packet Inspection in Slow-Motion
        setIsExploded(false);
        setIsSlowMotion(true);
        setSelectedComponent('esp32');
        setSelectedPacketId(145);
        playChannelAudio('rx');
      } else if (step === 4) {
        // Step 4: Full Channel Comparison (Distributed vs Burst Loss with Wall/Distance)
        setIsExploded(false);
        setIsSlowMotion(false);
        setIsPaused(false);
        setSelectedComponent('none');
        setLossPercent(15);
        setLossPattern('burst');
        const burstSim = runPacketSimulation(txSamples, 15, 'burst', sourceLabel);
        playChannelAudio('rx', burstSim);
      }
    },
    [playChannelAudio, sourceLabel, txSamples]
  );

  // 1. Primary 5-Second Hero Action: «جرّب نداء»
  const handleTryPresetCall = useCallback(() => {
    const preset = generatePresetRadioCall();
    setTxSamples(preset);
    setSourceLabel('نداء جاهز (عينة معملية 16kHz)');
    setActiveTab('lab');
    const simResult = runPacketSimulation(
      preset,
      lossPercent,
      lossPattern,
      'نداء جاهز (عينة معملية 16kHz)'
    );
    playChannelAudio('rx', simResult);
  }, [lossPercent, lossPattern, playChannelAudio]);

  // 2. Compare Distributed vs Burst Loss with 1 click («نفس الفقد، صوت مختلف»)
  const handleSelectAndPlayPattern = useCallback(
    (pattern: LossPattern) => {
      setLossPattern(pattern);
      const targetSim = pattern === 'distributed' ? comparisonPair.dist : comparisonPair.burst;
      playChannelAudio('rx', targetSim);
    },
    [comparisonPair, playChannelAudio]
  );

  // 3. Push-to-Talk (PTT) Microphone Recording at 16,000 Hz inside the browser
  const startPttRecording = useCallback(async () => {
    if (isRecordingMic) return;
    stopAudio();

    if (!hasShownMicNotice) {
      setShowMicBanner(true);
      setHasShownMicNotice(true);
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate: SAMPLE_RATE,
          echoCancellation: true,
          noiseSuppression: true,
        },
      });

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx({ sampleRate: SAMPLE_RATE });
      const source = ctx.createMediaStreamSource(stream);
      const processor = ctx.createScriptProcessor(2048, 1, 1);

      recordedChunksRef.current = [];
      processor.onaudioprocess = (e) => {
        const input = e.inputBuffer.getChannelData(0);
        recordedChunksRef.current.push(new Float32Array(input));
      };

      source.connect(processor);
      processor.connect(ctx.destination);

      mediaStreamRef.current = stream;
      audioCtxRef.current = ctx;
      processorRef.current = processor;
      setIsRecordingMic(true);
      setIsTransmitting(true);
    } catch {
      const fallbackCall = generatePresetRadioCall();
      setTxSamples(fallbackCall);
      setSourceLabel('تسجيل محاكاة PTT (16kHz)');
      const sim = runPacketSimulation(
        fallbackCall,
        lossPercent,
        lossPattern,
        'تسجيل محاكاة PTT (16kHz)'
      );
      playChannelAudio('rx', sim);
    }
  }, [hasShownMicNotice, isRecordingMic, lossPattern, lossPercent, playChannelAudio, stopAudio]);

  const stopPttRecording = useCallback(() => {
    if (!isRecordingMic) return;
    setIsRecordingMic(false);
    setIsTransmitting(false);

    try {
      processorRef.current?.disconnect();
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      audioCtxRef.current?.close();
    } catch {
      // Ignore cleanup errors
    }

    const chunks = recordedChunksRef.current;
    const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);

    if (totalLen >= 4000) {
      const maxSamples = Math.min(totalLen, SAMPLE_RATE * 5);
      const merged = new Float32Array(maxSamples);
      let offset = 0;
      for (const chunk of chunks) {
        const copyLen = Math.min(chunk.length, maxSamples - offset);
        if (copyLen <= 0) break;
        merged.set(chunk.subarray(0, copyLen), offset);
        offset += copyLen;
      }

      let maxPeak = 0.01;
      for (let i = 0; i < merged.length; i++) {
        const a = Math.abs(merged[i]);
        if (a > maxPeak) maxPeak = a;
      }
      const normGain = Math.min(4.0, 0.88 / maxPeak);
      for (let i = 0; i < merged.length; i++) {
        merged[i] = Math.max(-0.95, Math.min(0.95, merged[i] * normGain));
      }

      setTxSamples(merged);
      setSourceLabel('تسجيل مايك المتصفح الحي (PTT 16kHz)');
      const newSim = runPacketSimulation(
        merged,
        lossPercent,
        lossPattern,
        'تسجيل مايك المتصفح الحي (PTT 16kHz)'
      );
      playChannelAudio('rx', newSim);
    } else {
      const preset = generatePresetRadioCall();
      setTxSamples(preset);
      setSourceLabel('نداء جاهز (عينة معملية 16kHz)');
      const sim = runPacketSimulation(
        preset,
        lossPercent,
        lossPattern,
        'نداء جاهز (عينة معملية 16kHz)'
      );
      playChannelAudio('rx', sim);
    }
  }, [isRecordingMic, lossPattern, lossPercent, playChannelAudio]);

  // Keyboard shortcut: Hold Spacebar for Push-to-Talk when on Lab tab
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.code === 'Space' &&
        !e.repeat &&
        activeTab === 'lab' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'BUTTON'
      ) {
        e.preventDefault();
        startPttRecording();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' && isRecordingMic) {
        e.preventDefault();
        stopPttRecording();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [activeTab, isRecordingMic, startPttRecording, stopPttRecording]);

  // Reset Experiment to Initial Zero State for Presentation Committee
  const handleResetExperimentForCommittee = () => {
    stopAudio();
    const freshCall = generatePresetRadioCall();
    setTxSamples(freshCall);
    setSourceLabel('نداء جاهز (عينة معملية 16kHz)');
    setLossPercent(10);
    setLossPattern('distributed');
    setDistanceMeters(8);
    setHasConcreteWall(false);
    setGuidedTourStep(null);
    setIsExploded(false);
    setIsSlowMotion(false);
    setIsPaused(false);
    setSelectedComponent('none');
    setSelectedPacketId(145);
    setPlaybackProgress(0);
    setActiveTab('lab');
    setDataSource('simulation');
    setCameraResetTrigger((c) => c + 1);
  };

  const activeTourInfo = useMemo(
    () => VIVA_TOUR_STEPS.find((s) => s.step === guidedTourStep) || null,
    [guidedTourStep]
  );

  return (
    <div className="min-h-screen bg-[#070B14] text-slate-100 flex flex-col justify-between">
      {/* Top Bar Contract: 3 Clean Zones */}
      <header className="flex items-center justify-between gap-8 px-5 py-3 bg-[#0B1120] border-b border-slate-800">
        {/* Zone 1: Single Text Wordmark */}
        <a
          href="#top"
          onClick={(e) => {
            e.preventDefault();
            handleResetExperimentForCommittee();
          }}
          className="text-lg font-bold tracking-tight text-slate-100 whitespace-nowrap shrink-0"
        >
          على الهوا | ESP32 Radio Lab
        </a>

        {/* Zone 2: 5 Single-Line Navigation Links */}
        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-300">
          <button
            type="button"
            onClick={() => {
              setActiveTab('lab');
              setDataSource('simulation');
            }}
            className={`hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'lab' && guidedTourStep === null
                ? 'text-cyan-400 font-bold underline underline-offset-8'
                : ''
            }`}
          >
            معمل المحاكاة (3D)
          </button>

          <button
            type="button"
            onClick={() => {
              setGuidedTourStep(null);
              setActiveTab('course');
            }}
            className={`hover:text-emerald-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'course'
                ? 'text-emerald-400 font-bold underline underline-offset-8'
                : ''
            }`}
          >
            مسار الإشارة الرقمية (DSP &amp; RF)
          </button>

          <button
            type="button"
            onClick={() =>
              applyVivaTourStep(guidedTourStep === null ? 1 : null)
            }
            className={`hover:text-amber-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              guidedTourStep !== null
                ? 'text-amber-400 font-bold underline underline-offset-8'
                : ''
            }`}
          >
            جولة المناقشة للجنة
          </button>

          <button
            type="button"
            onClick={() => {
              setGuidedTourStep(null);
              setActiveTab('hardware');
            }}
            className={`hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'hardware' ? 'text-amber-400 font-bold underline underline-offset-8' : ''
            }`}
          >
            البوردة الحقيقية (USB)
          </button>

          <button
            type="button"
            onClick={handleResetExperimentForCommittee}
            className="hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            إعادة التجربة
          </button>
        </nav>

        {/* Zone 3: 1 Primary Action («جرّب نداء») */}
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={handleTryPresetCall}
            className="px-4 py-2 text-xs font-bold text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-sm"
          >
            جرّب نداء
          </button>
        </div>
      </header>

      {/* Guided 4-Step Viva Presentation Tour Banner (when active) */}
      {activeTourInfo && (
        <div className="bg-gradient-to-l from-amber-950/90 via-[#0B1120] to-cyan-950/90 border-b border-amber-500/40 px-5 py-2.5 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="text-xs font-bold text-amber-300">
              🎓 وضع جولة عرض المشروع أمام لجنة التحكيم — {activeTourInfo.title}
            </div>
            <p className="text-xs text-slate-200">{activeTourInfo.subtitle}</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {[1, 2, 3, 4].map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => applyVivaTourStep(n)}
                className={`px-2.5 py-1 rounded text-xs font-bold border cursor-pointer ${
                  guidedTourStep === n
                    ? 'bg-amber-400 text-slate-950 border-amber-300'
                    : 'bg-slate-900 text-slate-300 border-slate-700 hover:border-amber-400/50'
                }`}
              >
                خطوة {n}
              </button>
            ))}
            <button
              type="button"
              onClick={() =>
                applyVivaTourStep(
                  guidedTourStep && guidedTourStep < 4 ? guidedTourStep + 1 : 1
                )
              }
              className="px-3 py-1 rounded text-xs font-bold bg-cyan-500 hover:bg-cyan-400 text-slate-950 cursor-pointer"
            >
              الخطوة التالية ◄
            </button>
            <button
              type="button"
              onClick={() => applyVivaTourStep(null)}
              className="px-2.5 py-1 rounded text-xs text-slate-300 hover:text-white bg-slate-800 cursor-pointer"
            >
              إنهاء الجولة
            </button>
          </div>
        </div>
      )}

      {/* One-time informational banner when Push-to-Talk microphone is used */}
      {showMicBanner && (
        <div className="bg-cyan-950/90 border-b border-cyan-500/40 px-5 py-2 flex items-center justify-between text-xs text-cyan-200">
          <span>
            ملاحظة لمرة واحدة: يستخدم المتصفح حالياً ميكروفون جهازك في وضع المحاكاة لتقطيع صوتك إلى حزم (16,000 عينة/ثانية — 100 عينة/حزمة) والاحتفاظ به داخل المتصفح فقط.
          </span>
          <button
            type="button"
            onClick={() => setShowMicBanner(false)}
            className="px-2 py-0.5 bg-cyan-900 hover:bg-cyan-800 rounded text-cyan-100 font-semibold"
          >
            حسناً
          </button>
        </div>
      )}

      {/* Main Content Area */}
      {activeTab === 'hardware' ? (
        <main className="flex-1 bg-[#070B14]">
          <RealHardwareSerialTab
            dataSource={dataSource}
            onChangeDataSource={setDataSource}
          />
        </main>
      ) : activeTab === 'course' ? (
        <main className="flex-1 bg-[#070B14]">
          <DigitalCommCourseTab
            txSamples={txSamples}
            onPlayBuffer={playCustomCourseBuffer}
            onStopAudio={stopAudio}
            isPlayingAudio={isTransmitting}
          />
        </main>
      ) : (
        <main className="flex-1 flex flex-col justify-between">
          {/* Upper Split: 3D Lab Table Viewport (8 cols) + Right Experiment Control Deck (4 cols) */}
          <div className="grid grid-cols-1 lg:grid-cols-12 border-b border-slate-800">
            {/* 3D / 2D Interactive Walkie-Talkie Viewport */}
            <div className="lg:col-span-8 relative min-h-[395px] lg:min-h-[445px] flex flex-col border-b lg:border-b-0 lg:border-l border-slate-800">
              {use2DFallback ? (
                <RadioLabScene2D
                  packets={simulation.packets}
                  isTransmitting={isTransmitting}
                  playbackProgress={playbackProgress}
                  isExploded={isExploded}
                  selectedComponent={selectedComponent}
                  selectedPacketId={selectedPacketId}
                  lossPattern={lossPattern}
                  lossPercent={lossPercent}
                  onSelectComponent={setSelectedComponent}
                  onSelectPacket={setSelectedPacketId}
                  onPttDown={startPttRecording}
                  onPttUp={stopPttRecording}
                  onReplayReceivedAudio={() => playChannelAudio('rx')}
                />
              ) : (
                <RadioLabScene3D
                  packets={simulation.packets}
                  isTransmitting={isTransmitting}
                  playbackProgress={playbackProgress}
                  isExploded={isExploded}
                  isSlowMotion={isSlowMotion}
                  isPaused={isPaused}
                  selectedComponent={selectedComponent}
                  selectedPacketId={selectedPacketId}
                  lossPattern={lossPattern}
                  lossPercent={lossPercent}
                  distanceMeters={distanceMeters}
                  hasConcreteWall={hasConcreteWall}
                  guidedTourStep={guidedTourStep}
                  cameraResetTrigger={cameraResetTrigger}
                  onSelectComponent={setSelectedComponent}
                  onSelectPacket={setSelectedPacketId}
                  onPttDown={startPttRecording}
                  onPttUp={stopPttRecording}
                  onReplayReceivedAudio={() => playChannelAudio('rx')}
                />
              )}

              {/* Bottom Dock Overlay inside 3D Viewport */}
              <div className="bg-[#0B1120]/95 border-t border-slate-800 px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIsExploded((v) => !v)}
                    className={`px-3 py-1.5 rounded font-semibold border transition-colors whitespace-nowrap cursor-pointer ${
                      isExploded
                        ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                        : 'bg-slate-900 hover:bg-slate-800 text-slate-200 border-slate-700'
                    }`}
                  >
                    {isExploded ? 'تجميع الجهاز' : 'فكّ الجهاز (Exploded View)'}
                  </button>

                  {!use2DFallback && (
                    <button
                      type="button"
                      onClick={() => {
                        setGuidedTourStep(null);
                        setCameraResetTrigger((c) => c + 1);
                      }}
                      className="px-3 py-1.5 rounded font-semibold bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700 transition-colors whitespace-nowrap cursor-pointer"
                    >
                      إرجاع الكاميرا لوضع العرض
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setIsSlowMotion((v) => !v)}
                    className={`px-3 py-1.5 rounded font-semibold border transition-colors whitespace-nowrap cursor-pointer ${
                      isSlowMotion
                        ? 'bg-amber-500 text-slate-950 border-amber-400'
                        : 'bg-slate-900 hover:bg-slate-800 text-slate-200 border-slate-700'
                    }`}
                  >
                    {isSlowMotion ? 'الحركة البطيئة: مفعّلة' : 'وضع الحركة البطيئة'}
                  </button>

                  <button
                    type="button"
                    onClick={() => setIsPaused((v) => !v)}
                    className={`px-3 py-1.5 rounded font-semibold border transition-colors whitespace-nowrap cursor-pointer ${
                      isPaused
                        ? 'bg-red-500/30 text-red-200 border-red-400'
                        : 'bg-slate-900 hover:bg-slate-800 text-slate-200 border-slate-700'
                    }`}
                  >
                    {isPaused ? 'استئناف المشهد' : 'إيقاف المشهد لفحص حزمة'}
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveTab('course')}
                    className="px-3 py-1.5 rounded font-bold bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/40 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    📚 شرح منهج الاتصالات للدكتور (شيت 4 و 5)
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setUse2DFallback((v) => !v)}
                    className="px-2.5 py-1 rounded text-[11px] font-medium bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-slate-200 border border-slate-800 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {use2DFallback ? 'تفعيل المشهد ثلاثي الأبعاد (3D)' : 'وضع ثنائي الأبعاد خفيف (2D)'}
                  </button>
                </div>
              </div>
            </div>

            {/* Right Column (4 cols): Experiment Controls Deck */}
            <div className="lg:col-span-4 bg-[#0B1120] p-3.5 flex flex-col justify-between space-y-2.5">
              {/* Section A: Quick Call & Push-to-Talk (PTT) Controls */}
              <div className="bg-[#070B14] border border-slate-800 rounded-lg p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-200">
                    ١. الإرسال الصوتي (16,000 Hz · CH1 ESP-NOW)
                  </span>
                  <span className="text-[11px] font-mono text-cyan-400" dir="ltr">
                    {SAMPLES_PER_PACKET} frames = {PACKET_DURATION_MS} ms
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={handleTryPresetCall}
                    className="py-2 px-3 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs transition-colors cursor-pointer text-center"
                  >
                    جرّب نداء جاهز الآن
                  </button>

                  <button
                    type="button"
                    onMouseDown={startPttRecording}
                    onMouseUp={stopPttRecording}
                    onTouchStart={(e) => {
                      e.preventDefault();
                      startPttRecording();
                    }}
                    onTouchEnd={(e) => {
                      e.preventDefault();
                      stopPttRecording();
                    }}
                    className={`py-2 px-3 rounded-lg font-bold text-xs border transition-colors cursor-pointer text-center select-none ${
                      isRecordingMic
                        ? 'bg-red-500 text-white border-red-400'
                        : 'bg-slate-900 hover:bg-slate-800 text-cyan-300 border-cyan-500/50'
                    }`}
                  >
                    {isRecordingMic ? 'جاري التسجيل... اترك للإرسال' : 'اضغط مطولاً واتكلم (GPIO13)'}
                  </button>
                </div>

                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <span>البديل: مسطرة الكيبورد (Space) أو زر PTT على المجسم</span>
                  <span className="text-slate-300 font-medium truncate max-w-[140px]">
                    {sourceLabel}
                  </span>
                </div>
              </div>

              {/* Section B: 3D Physical Distance & Concrete Wall Obstacle Simulator */}
              <div className="bg-[#070B14] border border-slate-800 rounded-lg p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-emerald-300">
                    ٢. محاكاة المسافة والعوائق في المعمل (3D RF Path)
                  </span>
                  <span className="font-mono text-xs text-slate-200" dir="ltr">
                    {distanceMeters}m | {hasConcreteWall ? 'Wall: ON (-18dB)' : 'Line-of-Sight'}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <div className="flex-1 space-y-1">
                    <div className="flex justify-between text-[11px] text-slate-400">
                      <span>المسافة بين البوردتين:</span>
                      <span className="font-mono text-cyan-300">{distanceMeters} متر</span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={50}
                      value={distanceMeters}
                      onChange={(e) =>
                        handlePhysicalChannelChange(Number(e.target.value), hasConcreteWall)
                      }
                      className="w-full accent-emerald-400 cursor-pointer h-1.5 bg-slate-800 rounded-lg"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      handlePhysicalChannelChange(distanceMeters, !hasConcreteWall)
                    }
                    className={`px-2.5 py-2 rounded-lg text-[11px] font-bold border transition-colors whitespace-nowrap cursor-pointer ${
                      hasConcreteWall
                        ? 'bg-red-500/25 border-red-400 text-red-200'
                        : 'bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-300'
                    }`}
                  >
                    {hasConcreteWall ? '🧱 إزالة الحائط الخرساني' : '🧱 ضع حائطاً خرسانياً بينهم'}
                  </button>
                </div>
              </div>

              {/* Section C: Featured Scientific Experiment: «نفس الفقد، صوت مختلف» */}
              <div className="bg-[#070B14] border border-slate-800 rounded-lg p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-amber-300">
                    ٣. تجربة: «نفس الفقد، صوت مختلف»
                  </span>
                  <span className="text-xs font-mono font-bold text-slate-200" dir="ltr">
                    Loss: {lossPercent}% ({comparisonPair.dist.metrics.lostPackets} pkts)
                  </span>
                </div>

                {/* Loss Percentage Slider + Quick Presets */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <label htmlFor="loss-slider">نسبة فقد الحزم:</label>
                    <div className="flex items-center gap-1" dir="ltr">
                      {[0, 10, 25, 50, 100].map((pct) => (
                        <button
                          key={pct}
                          type="button"
                          onClick={() => setLossPercent(pct)}
                          className={`px-1.5 py-0.5 rounded font-mono text-[10px] border cursor-pointer ${
                            lossPercent === pct
                              ? 'bg-cyan-500 text-slate-950 border-cyan-400 font-bold'
                              : 'bg-slate-900 text-slate-300 border-slate-700 hover:border-slate-500'
                          }`}
                        >
                          {pct}%
                        </button>
                      ))}
                    </div>
                  </div>
                  <input
                    id="loss-slider"
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={lossPercent}
                    onChange={(e) => setLossPercent(Number(e.target.value))}
                    className="w-full accent-cyan-400 cursor-pointer h-1.5 bg-slate-800 rounded-lg"
                  />
                </div>

                {/* Side-by-side comparison cards with identical lost packet count */}
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => handleSelectAndPlayPattern('distributed')}
                    className={`p-2 rounded-lg border text-right transition-all cursor-pointer ${
                      lossPattern === 'distributed'
                        ? 'bg-cyan-950/70 border-cyan-400 text-slate-100'
                        : 'bg-slate-900/70 border-slate-800 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <div className="text-xs font-bold text-cyan-300">
                      فقد متفرق (موزّع)
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      المفقود:{' '}
                      <span className="font-mono text-slate-200 font-bold">
                        {comparisonPair.dist.metrics.lostPackets} حزمة
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400">
                      أطول انقطاع:{' '}
                      <span className="font-mono text-emerald-400 font-bold" dir="ltr">
                        {comparisonPair.dist.metrics.maxGapMs.toFixed(2)} ms
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] font-semibold text-cyan-400">
                      ▶ اسمع الفقد المتفرق
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleSelectAndPlayPattern('burst')}
                    className={`p-2 rounded-lg border text-right transition-all cursor-pointer ${
                      lossPattern === 'burst'
                        ? 'bg-amber-950/70 border-amber-400 text-slate-100'
                        : 'bg-slate-900/70 border-slate-800 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <div className="text-xs font-bold text-amber-300">
                      فقد متتالي (منتصف الكلام)
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      المفقود:{' '}
                      <span className="font-mono text-slate-200 font-bold">
                        {comparisonPair.burst.metrics.lostPackets} حزمة
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400">
                      أطول انقطاع:{' '}
                      <span className="font-mono text-red-400 font-bold" dir="ltr">
                        {comparisonPair.burst.metrics.maxGapMs.toFixed(2)} ms
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] font-semibold text-amber-400">
                      ▶ اسمع الفقد المتتالي
                    </div>
                  </button>
                </div>
              </div>

              {/* Section D: Interactive Board Guide */}
              <div className="bg-[#070B14] border border-slate-800 rounded-lg p-2.5 space-y-1.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">فحص مكونات بوردة مشروعك:</span>
                  <span className="font-mono text-[10px] text-cyan-400">
                    Front & Back PCB
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setSelectedComponent('oled')}
                    className="px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-cyan-200 cursor-pointer"
                  >
                    OLED (26/25)
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedComponent('mic')}
                    className="px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-200 cursor-pointer"
                  >
                    INMP441 (21)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedComponent('speaker');
                      playChannelAudio('rx');
                    }}
                    className="px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-amber-200 cursor-pointer"
                  >
                    السماعة (GPIO23)
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedComponent('esp32')}
                    className="px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-200 cursor-pointer"
                  >
                    ESP32 (HMD1)
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedComponent('max98357a')}
                    className="px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-purple-200 cursor-pointer"
                  >
                    MAX98357A (5)
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedComponent('lc_filter')}
                    className="px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-emerald-200 cursor-pointer"
                  >
                    1000µF+10mH
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Lower Synchronized Telemetry & Deep Embedded DSP Inspector Dock */}
          <SynchronizedTelemetryDock
            simulation={simulation}
            playbackProgress={playbackProgress}
            activeAudioChannel={activeAudioChannel}
            selectedPacketId={selectedPacketId}
            onSelectPacket={(id) => {
              setSelectedPacketId(id);
            }}
            onPlayTx={() => playChannelAudio('tx')}
            onPlayRx={() => playChannelAudio('rx')}
            onPlayRxClipped={() => playChannelAudio('rx_clipped')}
            onStopAudio={stopAudio}
          />
        </main>
      )}
    </div>
  );
}

