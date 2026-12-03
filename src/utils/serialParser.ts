import { SerialTelemetryEntry } from '../types/radio';

/**
 * Parses a single serial log line from the ESP32 Walkie-Talkie `.ino` firmware (115200 baud).
 *
 * Primarily matches the exact `printStatus()` output from the user's `.ino` file:
 * `MODE=TX | MIC L=142.35 R=0.00 | RAW=NONZERO | SPK=MUTED | TX_SLOT=L | RX=120 DROP=2 | TX_CB_OK=340 FAIL=0 BUSY_DROP=0 SEND_ERR=0`
 *
 * Also handles event lines printed by the `.ino` code:
 * - `MAC: 24:6F:28:AA:BB:CC | source: active Wi-Fi STA`
 * - `TRANSMIT START` / `TRANSMIT STOP`
 * - `RECEIVED AUDIO: ON (low level)` / `RECEIVED AUDIO: MUTED`
 * - `TX microphone slot: LEFT` / `TX microphone slot: RIGHT`
 * - Plus generic JSON or Key:Value fallback formats.
 */
export function parseSerialLogLine(
  rawLine: string,
  timestampMs: number,
  prevEntry?: SerialTelemetryEntry
): SerialTelemetryEntry | null {
  const line = rawLine.trim();
  if (!line || line.startsWith('//') || line.startsWith('#')) {
    return null;
  }

  let mode: 'TX' | 'RX' | 'IDLE' = prevEntry?.mode || 'RX';
  let micL = prevEntry?.micL ?? 0;
  let micR = prevEntry?.micR ?? 0;
  let rms = prevEntry?.rms ?? 0;
  let rawStatus: 'NONZERO' | 'ALL_ZERO' = prevEntry?.rawStatus || 'NONZERO';
  let speakerActive = prevEntry?.speakerActive ?? false;
  let txSlot: 'L' | 'R' = prevEntry?.txSlot || 'L';
  let packetsSent = prevEntry?.packetsSent ?? 0;
  let packetsFailed = prevEntry?.packetsFailed ?? 0;
  let packetsReceived = prevEntry?.packetsReceived ?? 0;
  let packetsLost = prevEntry?.packetsLost ?? 0;
  let busyDrops = prevEntry?.busyDrops ?? 0;
  let sendErrors = prevEntry?.sendErrors ?? 0;
  let macAddress = prevEntry?.macAddress || '24:6F:28:4A:9C:10';
  let rssi = prevEntry?.rssi;

  // 1. Check exact single-line event messages from the .ino file
  if (line.startsWith('MAC:')) {
    const macMatch = line.match(/MAC:\s*([0-9A-Fa-f:]{17})/);
    if (macMatch) {
      macAddress = macMatch[1].toUpperCase();
      return {
        timestampMs,
        rawLine: line,
        mode,
        micL,
        micR,
        rms,
        rawStatus,
        speakerActive,
        txSlot,
        packetsSent,
        packetsFailed,
        packetsReceived,
        packetsLost,
        busyDrops,
        sendErrors,
        macAddress,
        rssi,
      };
    }
  }

  if (line === 'TRANSMIT START') {
    return {
      timestampMs,
      rawLine: line,
      mode: 'TX',
      micL,
      micR,
      rms,
      rawStatus,
      speakerActive,
      txSlot,
      packetsSent,
      packetsFailed,
      packetsReceived,
      packetsLost,
      busyDrops,
      sendErrors,
      macAddress,
      rssi,
    };
  }

  if (line === 'TRANSMIT STOP') {
    return {
      timestampMs,
      rawLine: line,
      mode: 'RX',
      micL,
      micR,
      rms,
      rawStatus,
      speakerActive,
      txSlot,
      packetsSent,
      packetsFailed,
      packetsReceived,
      packetsLost,
      busyDrops,
      sendErrors,
      macAddress,
      rssi,
    };
  }

  if (line.startsWith('RECEIVED AUDIO:')) {
    speakerActive = line.includes('ON');
    return {
      timestampMs,
      rawLine: line,
      mode,
      micL,
      micR,
      rms,
      rawStatus,
      speakerActive,
      txSlot,
      packetsSent,
      packetsFailed,
      packetsReceived,
      packetsLost,
      busyDrops,
      sendErrors,
      macAddress,
      rssi,
    };
  }

  if (line.startsWith('TX microphone slot:')) {
    txSlot = line.includes('RIGHT') ? 'R' : 'L';
    return {
      timestampMs,
      rawLine: line,
      mode,
      micL,
      micR,
      rms,
      rawStatus,
      speakerActive,
      txSlot,
      packetsSent,
      packetsFailed,
      packetsReceived,
      packetsLost,
      busyDrops,
      sendErrors,
      macAddress,
      rssi,
    };
  }

  // 2. Try JSON format if applicable
  if (line.startsWith('{') && line.endsWith('}')) {
    try {
      const obj = JSON.parse(line);
      if (obj.mode) {
        const m = String(obj.mode).toUpperCase();
        if (m === 'TX' || m === 'RX' || m === 'IDLE') mode = m;
      }
      if (typeof obj.micL === 'number') micL = obj.micL;
      if (typeof obj.micR === 'number') micR = obj.micR;
      if (typeof obj.rms === 'number') rms = obj.rms;
      if (typeof obj.spk !== 'undefined') speakerActive = Boolean(obj.spk);
      if (typeof obj.sent === 'number') packetsSent = obj.sent;
      if (typeof obj.recv === 'number') packetsReceived = obj.recv;
      if (typeof obj.lost === 'number') packetsLost = obj.lost;

      return {
        timestampMs,
        rawLine: line,
        mode,
        micL,
        micR,
        rms,
        rawStatus,
        speakerActive,
        txSlot,
        packetsSent,
        packetsFailed,
        packetsReceived,
        packetsLost,
        busyDrops,
        sendErrors,
        macAddress,
        rssi,
      };
    } catch {
      // Fallback to key=value parser
    }
  }

  // 3. Parse tokens from `MODE=%s | MIC L=%.2f R=%.2f | RAW=%s | SPK=%s | TX_SLOT=%c | RX=%lu DROP=%lu | TX_CB_OK=%lu FAIL=%lu BUSY_DROP=%lu SEND_ERR=%lu`
  const tokens = line.split(/[|,;\s]+/);
  let matchedAny = false;

  for (const token of tokens) {
    if (!token || token === 'MIC') continue;

    const parts = token.split(/[:=]/);
    if (parts.length !== 2) continue;

    const key = parts[0].trim().toUpperCase();
    const valStr = parts[1].trim().toUpperCase();
    const numVal = parseFloat(valStr);

    switch (key) {
      case 'MODE':
      case 'STATE':
        if (valStr === 'TX' || valStr === '1') mode = 'TX';
        else if (valStr === 'RX' || valStr === '2') mode = 'RX';
        else mode = 'IDLE';
        matchedAny = true;
        break;
      case 'L':
      case 'MIC_L':
      case 'MICL':
        if (!isNaN(numVal)) {
          micL = numVal;
          matchedAny = true;
        }
        break;
      case 'R':
      case 'MIC_R':
      case 'MICR':
        if (!isNaN(numVal)) {
          micR = numVal;
          matchedAny = true;
        }
        break;
      case 'RAW':
        rawStatus = valStr === 'ALL_ZERO' ? 'ALL_ZERO' : 'NONZERO';
        matchedAny = true;
        break;
      case 'SPK':
      case 'SPEAKER':
        speakerActive =
          valStr === 'ON' || valStr === '1' || valStr === 'TRUE' || valStr === 'S';
        matchedAny = true;
        break;
      case 'TX_SLOT':
      case 'SLOT':
        txSlot = valStr === 'R' || valStr === 'RIGHT' || valStr === '1' ? 'R' : 'L';
        matchedAny = true;
        break;
      case 'RX':
      case 'RECV':
        if (!isNaN(numVal)) {
          packetsReceived = Math.round(numVal);
          matchedAny = true;
        }
        break;
      case 'DROP':
      case 'LOST':
        if (!isNaN(numVal)) {
          packetsLost = Math.round(numVal);
          matchedAny = true;
        }
        break;
      case 'TX_CB_OK':
      case 'SENT':
        if (!isNaN(numVal)) {
          packetsSent = Math.round(numVal);
          matchedAny = true;
        }
        break;
      case 'FAIL':
      case 'TX_FAIL':
        if (!isNaN(numVal)) {
          packetsFailed = Math.round(numVal);
          matchedAny = true;
        }
        break;
      case 'BUSY_DROP':
        if (!isNaN(numVal)) {
          busyDrops = Math.round(numVal);
          matchedAny = true;
        }
        break;
      case 'SEND_ERR':
        if (!isNaN(numVal)) {
          sendErrors = Math.round(numVal);
          matchedAny = true;
        }
        break;
      case 'RMS':
        if (!isNaN(numVal)) {
          rms = numVal > 1.5 ? Math.min(1, numVal / 1000) : numVal;
          matchedAny = true;
        }
        break;
    }
  }

  if (!matchedAny) return null;

  // In the user's .ino code, levelL and levelR ARE the AC-coupled standard deviation (RMS) of the 16-bit scaled mic samples
  const activeMicLevel = txSlot === 'L' ? micL : Math.max(micL, micR);
  // Normalize relative scale (typical speech 0..450 in 16-bit std dev) to [0..1] for chart envelope plotting
  if (rawStatus === 'ALL_ZERO') {
    rms = 0;
  } else {
    rms = Math.min(1, Math.max(0.01, Math.max(micL, micR, activeMicLevel) / 420));
  }

  return {
    timestampMs,
    rawLine: line,
    mode,
    micL,
    micR,
    rms,
    rawStatus,
    speakerActive,
    txSlot,
    packetsSent,
    packetsFailed,
    packetsReceived,
    packetsLost,
    busyDrops,
    sendErrors,
    macAddress,
    rssi,
  };
}

/**
 * Generates an authentic serial session log matching the exact `Serial.printf` format
 * of the user's `WALKIE MAC CHART - MAC FIX REV 2` (.ino) firmware.
 */
export function getSampleArduinoSerialLog(): string {
  const lines: string[] = [
    'WALKIE MAC CHART - MAC FIX REV 2',
    'MAC: 24:6F:28:4A:9C:10 | source: active Wi-Fi STA',
    'STARTING',
    'SPEAKER MUTED',
    'Radio channel: 1',
    'PTT GPIO13: hold to transmit, release to receive.',
    'Middle GPIO23: toggle received audio; starts MUTED.',
    'Serial m: toggle mute | l: TX left slot | r: TX right slot',
  ];

  let txOk = 0;
  let txFail = 0;
  let rxCount = 0;
  let rxDrop = 0;

  // 1. Initial RX Standby (Speaker Muted)
  for (let i = 0; i < 4; i++) {
    const l = (14.2 + Math.sin(i) * 3.1).toFixed(2);
    const r = (0.45 + Math.cos(i) * 0.15).toFixed(2);
    lines.push(
      `MODE=RX | MIC L=${l} R=${r} | RAW=NONZERO | SPK=MUTED | TX_SLOT=L | RX=${rxCount} DROP=${rxDrop} | TX_CB_OK=${txOk} FAIL=${txFail} BUSY_DROP=0 SEND_ERR=0`
    );
  }

  // 2. User presses Middle Button GPIO23 or sends 'm' to unmute speaker
  lines.push('RECEIVED AUDIO: ON (low level)');

  // 3. Receiving packets from peer walkie-talkie
  for (let i = 0; i < 12; i++) {
    const drop = i === 5 ? 3 : 0;
    rxCount += 160 - drop;
    rxDrop += drop;
    const l = (18.5 + Math.sin(i * 0.6) * 6.0).toFixed(2);
    const r = (1.10 + Math.cos(i * 0.4) * 0.3).toFixed(2);
    lines.push(
      `MODE=RX | MIC L=${l} R=${r} | RAW=NONZERO | SPK=ON | TX_SLOT=L | RX=${rxCount} DROP=${rxDrop} | TX_CB_OK=${txOk} FAIL=${txFail} BUSY_DROP=0 SEND_ERR=0`
    );
  }

  // 4. User holds PTT Button (GPIO13) to transmit speech
  lines.push('TRANSMIT START');
  for (let i = 0; i < 16; i++) {
    txOk += 160;
    if (i === 9) txFail += 2;
    const wave = Math.abs(Math.sin(i * 0.42));
    const l = (85.0 + wave * 295.4).toFixed(2);
    const r = (4.2 + wave * 12.8).toFixed(2);
    lines.push(
      `MODE=TX | MIC L=${l} R=${r} | RAW=NONZERO | SPK=ON | TX_SLOT=L | RX=${rxCount} DROP=${rxDrop} | TX_CB_OK=${txOk} FAIL=${txFail} BUSY_DROP=0 SEND_ERR=0`
    );
  }

  // 5. User releases PTT Button (GPIO13)
  lines.push('TRANSMIT STOP');
  for (let i = 0; i < 4; i++) {
    rxCount += 160;
    const l = (15.1 + i * 1.2).toFixed(2);
    lines.push(
      `MODE=RX | MIC L=${l} R=0.50 | RAW=NONZERO | SPK=ON | TX_SLOT=L | RX=${rxCount} DROP=${rxDrop} | TX_CB_OK=${txOk} FAIL=${txFail} BUSY_DROP=0 SEND_ERR=0`
    );
  }

  return lines.join('\n');
}
