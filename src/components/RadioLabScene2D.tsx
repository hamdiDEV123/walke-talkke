import React, { useState } from 'react';
import {
  AudioPacket,
  BoardComponentId,
  LossPattern,
  PACKET_DURATION_MS,
  SAMPLES_PER_PACKET,
} from '../types/radio';

interface RadioLabScene2DProps {
  packets: AudioPacket[];
  isTransmitting: boolean;
  playbackProgress: number;
  isExploded: boolean;
  selectedComponent: BoardComponentId;
  selectedPacketId: number | null;
  lossPattern: LossPattern;
  lossPercent: number;
  onSelectComponent: (comp: BoardComponentId) => void;
  onSelectPacket: (packetId: number) => void;
  onPttDown: () => void;
  onPttUp: () => void;
  onReplayReceivedAudio: () => void;
}

export const RadioLabScene2D: React.FC<RadioLabScene2DProps> = ({
  packets,
  isTransmitting,
  playbackProgress,
  isExploded,
  selectedComponent,
  selectedPacketId,
  lossPattern,
  lossPercent,
  onSelectComponent,
  onSelectPacket,
  onPttDown,
  onPttUp,
  onReplayReceivedAudio,
}) => {
  const [boardSide, setBoardSide] = useState<'front' | 'back'>('front');
  const totalPackets = packets.length || 320;
  const activePacketIdx = Math.min(
    totalPackets - 1,
    Math.floor(playbackProgress * totalPackets)
  );

  const windowSize = Math.min(14, totalPackets);
  const windowStart = Math.max(
    0,
    Math.min(Math.max(0, totalPackets - windowSize), activePacketIdx - Math.floor(windowSize / 2))
  );

  const visiblePackets = Array.from({ length: windowSize }, (_, i) => {
    const idx = windowStart + i;
    return (
      packets[idx] || {
        id: idx,
        status: 'delivered' as const,
        startTimeMs: idx * PACKET_DURATION_MS,
        endTimeMs: (idx + 1) * PACKET_DURATION_MS,
        sampleCount: SAMPLES_PER_PACKET,
      }
    );
  });

  return (
    <div className="relative w-full h-full min-h-[380px] bg-[#070B14] p-4 flex flex-col justify-between select-none overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400 border-b border-slate-800/80 pb-2">
        <span>
          تخطيط البوردة النحاسية الحقيقية (2D PCB Layout — HAMDY ELMAWAFY)
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() =>
              setBoardSide((s) => (s === 'front' ? 'back' : 'front'))
            }
            className="px-2.5 py-1 rounded bg-cyan-950 text-cyan-200 border border-cyan-500/40 font-semibold cursor-pointer"
          >
            {boardSide === 'front'
              ? '🔄 عرض ظهر البوردة (ESP32 + MAX98357A + 1000µF)'
              : '🔄 عرض وجه البوردة (OLED + السماعة + INMP441)'}
          </button>
        </div>
      </div>

      {/* Main 2D Stage */}
      <div className="grid grid-cols-1 lg:grid-cols-11 gap-4 items-center my-auto py-3">
        {/* TX Walkie-Talkie PCB */}
        <div className="lg:col-span-4 bg-[#3D4728] border-2 border-[#7E8F50] rounded-xl p-3.5 shadow-lg relative">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-bold text-slate-100">
              بوردة المرسِل (TX-01) — {boardSide === 'front' ? 'الوجه الأمامي' : 'الوجه الخلفي'}
            </span>
            <span className="text-xs font-mono text-cyan-300" dir="ltr">
              {isTransmitting ? 'TX: ON-AIR' : 'STANDBY'}
            </span>
          </div>

          {boardSide === 'front' ? (
            <div
              className={`grid grid-cols-3 gap-2 transition-all ${
                isExploded ? 'gap-3 p-1' : ''
              }`}
            >
              {/* Top-Left WS2812B LED + Red Tape */}
              <button
                type="button"
                onClick={() => onSelectComponent('rgb_led')}
                className="col-span-1 bg-slate-900/90 border border-red-500/60 rounded p-2 text-center"
              >
                <div className="text-[10px] font-bold text-red-300">WS2812B</div>
                <div className="text-[9px] text-slate-400">D12 + شريط أحمر</div>
              </button>

              {/* Top-Center 0.96" Blue OLED */}
              <button
                type="button"
                onClick={() => onSelectComponent('oled')}
                className="col-span-2 bg-[#04070F] border-2 border-sky-600 rounded p-2 text-center font-mono"
                dir="ltr"
              >
                <div className="text-[10px] text-yellow-400 font-bold border-b border-slate-800 pb-0.5">
                  HAMDY ELMAWAFY
                </div>
                <div className="text-xs text-cyan-300 font-bold mt-0.5">
                  {isTransmitting ? `TX PKT #${activePacketIdx}` : 'HAMDY'}
                </div>
              </button>

              {/* Mid-Left Coin Vibrator */}
              <button
                type="button"
                onClick={() => onSelectComponent('vibrator')}
                className="col-span-1 bg-slate-900/95 border border-slate-600 rounded-full p-2 text-center my-auto"
              >
                <div className="text-[10px] font-bold text-slate-200">Vibrator</div>
                <div className="text-[9px] text-slate-400">Q1 D14</div>
              </button>

              {/* Center Circular Mylar Speaker */}
              <button
                type="button"
                onClick={() => onSelectComponent('speaker')}
                className="col-span-2 bg-slate-950 border-2 border-slate-400 rounded-full py-4 px-2 text-center"
              >
                <div className="text-xs font-bold text-amber-300">
                  سماعة Mylar الدائرية
                </div>
                <div className="text-[10px] text-slate-400">منتصف البوردة</div>
              </button>

              {/* Row of 3 Tactile Buttons: KEY1 (D4), KEY2 (D2), KEY3 (D15) */}
              <button
                type="button"
                onPointerDown={onPttDown}
                onPointerUp={onPttUp}
                className="bg-cyan-950 border border-cyan-400 rounded p-1.5 text-center"
              >
                <div className="text-[10px] font-bold text-cyan-200">KEY1 (PTT)</div>
                <div className="text-[9px] font-mono text-cyan-400">BUT_4</div>
              </button>
              <button
                type="button"
                onClick={() => onSelectComponent('aux_btns')}
                className="bg-slate-900 border border-slate-600 rounded p-1.5 text-center"
              >
                <div className="text-[10px] font-bold text-slate-200">KEY2</div>
                <div className="text-[9px] font-mono text-slate-400">BUT_2</div>
              </button>
              <button
                type="button"
                onClick={() => onSelectComponent('aux_btns')}
                className="bg-slate-900 border border-slate-600 rounded p-1.5 text-center"
              >
                <div className="text-[10px] font-bold text-slate-200">KEY3</div>
                <div className="text-[9px] font-mono text-slate-400">BUT_15</div>
              </button>

              {/* Bottom-Left Circular INMP441 I2S Mic */}
              <button
                type="button"
                onClick={() => onSelectComponent('mic')}
                className="col-span-2 bg-slate-950 border-2 border-white/80 rounded-full p-2 text-center"
              >
                <div className="text-xs font-bold text-cyan-300">
                  مايك INMP441 I2S
                </div>
                <div className="text-[10px] font-mono text-slate-400" dir="ltr">
                  SCK:D18 | WS:D19 | SD:D21
                </div>
              </button>
            </div>
          ) : (
            /* Back Side of PCB: ESP32 38-Pin, MAX98357A Purple, 1000uF + Toroid, Blue TP4056 */
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => onSelectComponent('esp32')}
                className="col-span-1 row-span-3 bg-slate-950 border-2 border-slate-400 rounded p-2 flex flex-col justify-between text-center"
              >
                <div className="text-[10px] font-mono text-slate-300">ESP-32 CE</div>
                <div className="text-xs font-bold text-cyan-300">38-Pin DevKit</div>
                <div className="text-[9px] text-red-400">● PWR LED + USB</div>
              </button>

              <button
                type="button"
                onClick={() => onSelectComponent('lc_filter')}
                className="col-span-2 bg-emerald-950 border border-emerald-400 rounded p-2 text-right"
              >
                <div className="text-xs font-bold text-emerald-300">
                  مكثف 1000µF 16V + ملف توريد نحاسي 10mH
                </div>
                <div className="text-[10px] text-slate-300">
                  دائرة تنعيم التغذية (Power LC Filter)
                </div>
              </button>

              <button
                type="button"
                onClick={() => onSelectComponent('max98357a')}
                className="col-span-1 bg-purple-950 border border-purple-400 rounded p-2 text-center"
              >
                <div className="text-[11px] font-bold text-purple-200">
                  MAX98357A
                </div>
                <div className="text-[9px] text-purple-300">I2S Amp (D5)</div>
              </button>

              <button
                type="button"
                onClick={() => onSelectComponent('tp4056')}
                className="col-span-1 bg-sky-950 border border-sky-400 rounded p-2 text-center"
              >
                <div className="text-[11px] font-bold text-sky-200">
                  TP4056
                </div>
                <div className="text-[9px] text-sky-300">HW-107 Charger</div>
              </button>
            </div>
          )}
        </div>

        {/* Center Wireless ESP-NOW Packet Channel */}
        <div className="lg:col-span-3 flex flex-col items-center justify-center px-2">
          <div className="text-xs font-semibold text-slate-300 mb-2">
            مسار حزم ESP-NOW في الهواء (اضغط على أي حزمة)
          </div>
          <div
            className="w-full bg-[#0B1120] border border-slate-800 rounded-lg p-3 flex items-center justify-between gap-1 overflow-x-auto"
            dir="ltr"
          >
            {visiblePackets.map((pkt, slotIdx) => {
              const isLost = pkt.status === 'lost';
              const isSelected = selectedPacketId === pkt.id;
              return (
                <button
                  key={`${pkt.id}-${slotIdx}`}
                  type="button"
                  onClick={() => onSelectPacket(pkt.id)}
                  title={`حزمة #${pkt.id} (${pkt.startTimeMs.toFixed(1)} ms)`}
                  className={`h-8 flex-1 min-w-[14px] rounded-sm font-mono text-[10px] flex items-center justify-center transition-transform ${
                    isSelected ? 'ring-2 ring-white scale-110 z-10' : 'hover:scale-105'
                  } ${
                    isLost
                      ? 'bg-red-500/80 text-white border border-red-400'
                      : 'bg-cyan-500/80 text-slate-950 border border-cyan-300'
                  }`}
                >
                  {isLost ? '×' : '•'}
                </button>
              );
            })}
          </div>
          <div className="flex items-center justify-between w-full text-[11px] text-slate-400 mt-1.5 px-1">
            <span>تركواز: حزمة سليمة (100 عينة)</span>
            <span>أحمر (×): حزمة مفقودة (صمت 6.25ms)</span>
          </div>
        </div>

        {/* RX Walkie-Talkie PCB */}
        <div className="lg:col-span-4 bg-[#3D4728] border-2 border-amber-500/70 rounded-xl p-3.5 shadow-lg relative">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-bold text-amber-200">
              بوردة المستقبِل (RX-02)
            </span>
            <span className="text-xs font-mono text-amber-300" dir="ltr">
              {isTransmitting ? 'RX: RECEIVING' : 'LISTENING'}
            </span>
          </div>

          <div className="space-y-2">
            <div
              className="bg-[#04070F] border-2 border-sky-600 rounded p-2 text-center font-mono"
              dir="ltr"
            >
              <div className="text-[10px] text-yellow-400 font-bold border-b border-slate-800 pb-0.5">
                HAMDY ELMAWAFY [RX-02]
              </div>
              <div className="text-xs text-amber-300 font-bold mt-0.5">
                {isTransmitting ? `<< AUDIO OUT #${activePacketIdx}` : 'HAMDY - READY'}
              </div>
              <div className="text-[10px] text-slate-400">
                LOSS: {lossPercent}% ({lossPattern.toUpperCase()})
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                onSelectComponent('speaker');
                onReplayReceivedAudio();
              }}
              className="w-full py-3 px-3 bg-slate-950 hover:bg-slate-900 border-2 border-amber-400/80 rounded-full text-center transition-colors cursor-pointer"
            >
              <div className="text-xs font-bold text-amber-300">
                🔊 سماعة Mylar + مكبر MAX98357A (اضغط لسماع الصوت المستقبَل)
              </div>
            </button>
          </div>
        </div>
      </div>

      <div className="text-xs text-slate-400 text-center">
        اضغط على أي مكون على الوجه الأمامي أو الخلفي للبوردة لفحص توصيله في الـ Schematic.
      </div>
    </div>
  );
};
