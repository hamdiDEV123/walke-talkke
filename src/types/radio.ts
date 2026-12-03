/**
 * Core types for «على الهوا | ESP32 Radio Lab»
 * Matching project specs:
 * - Mono Audio: 16,000 samples/sec
 * - Packet Size: 100 samples/packet = 6.25 ms/packet
 * - Protocol: ESP-NOW + Push-to-Talk (PTT)
 */

export const SAMPLE_RATE = 16000;
export const SAMPLES_PER_PACKET = 100; // FRAMES = 100
export const PACKET_DURATION_MS = (SAMPLES_PER_PACKET / SAMPLE_RATE) * 1000; // 6.25 ms
export const PACKET_MAGIC_HEX = '0x484D4431'; // "HMD1" (HAMDY 1)
export const PACKET_VERSION = 1;
export const PACKET_TOTAL_BYTES = 212; // 12-byte header + 100 * int16_t (200 bytes) <= 250 bytes ESP-NOW limit
export const RADIO_CHANNEL = 1;
export const PLAYBACK_GAIN = 0.1;
export const PLAYBACK_LIMIT = 1200;

export type LossPattern = 'distributed' | 'burst';

export type AudioSourceType = 'preset_call' | 'mic_recording' | 'uploaded_file';

export type BoardComponentId =
  | 'none'
  | 'mic'
  | 'esp32'
  | 'oled'
  | 'speaker'
  | 'ptt_btn'
  | 'aux_btns'
  | 'max98357a'
  | 'lc_filter'
  | 'tp4056'
  | 'vibrator'
  | 'rgb_led';

export interface AudioPacket {
  id: number;
  startTimeMs: number;
  endTimeMs: number;
  sampleCount: number;
  txSamples: Float32Array;
  rxSamples: Float32Array;
  status: 'delivered' | 'lost';
  rms: number;
  peak: number;
}

export interface SimulationMetrics {
  totalPackets: number;
  deliveredPackets: number;
  lostPackets: number;
  targetLossPercent: number;
  actualLossPercent: number;
  maxConsecutiveLostPackets: number;
  maxGapMs: number;
  totalDurationMs: number;
  totalSamples: number;
}

export interface SimulationResult {
  txBuffer: Float32Array;
  rxBuffer: Float32Array;
  packets: AudioPacket[];
  metrics: SimulationMetrics;
  lossPattern: LossPattern;
  sourceLabel: string;
}

export type HardwareDataSource = 'simulation' | 'usb_live' | 'saved_log';

export interface SerialTelemetryEntry {
  timestampMs: number;
  rawLine: string;
  mode: 'TX' | 'RX' | 'IDLE';
  micL: number;
  micR: number;
  rms: number;
  rawStatus: 'NONZERO' | 'ALL_ZERO';
  speakerActive: boolean;
  txSlot: 'L' | 'R';
  packetsSent: number;      // TX_CB_OK
  packetsFailed: number;    // FAIL
  packetsReceived: number;  // RX
  packetsLost: number;      // DROP
  busyDrops: number;        // BUSY_DROP
  sendErrors: number;       // SEND_ERR
  macAddress?: string;
  rssi?: number;
}
