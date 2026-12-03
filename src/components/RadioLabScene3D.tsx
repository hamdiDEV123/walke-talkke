import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  AudioPacket,
  BoardComponentId,
  LossPattern,
  PACKET_DURATION_MS,
  SAMPLES_PER_PACKET,
} from '../types/radio';

interface RadioLabScene3DProps {
  packets: AudioPacket[];
  isTransmitting: boolean;
  playbackProgress: number; // 0 to 1
  isExploded: boolean;
  isSlowMotion: boolean;
  isPaused: boolean;
  selectedComponent: BoardComponentId;
  selectedPacketId: number | null;
  lossPattern: LossPattern;
  lossPercent: number;
  distanceMeters: number;
  hasConcreteWall: boolean;
  guidedTourStep: number | null;
  cameraResetTrigger: number;
  onSelectComponent: (comp: BoardComponentId) => void;
  onSelectPacket: (packetId: number) => void;
  onPttDown: () => void;
  onPttUp: () => void;
  onReplayReceivedAudio: () => void;
}

// Pre-allocated math helpers outside animation loop (zero GC pressure)
const _vec3A = new THREE.Vector3();
const _vec3B = new THREE.Vector3();

interface BoardRig {
  root: THREE.Group;
  flipContainer: THREE.Group;
  pcbGroup: THREE.Group;
  // Front Side Groups (+Y)
  oledGroup: THREE.Group;
  speakerGroup: THREE.Group;
  speakerCone: THREE.Mesh;
  vibratorGroup: THREE.Group;
  micGroup: THREE.Group;
  pttBtnGroup: THREE.Group;
  auxBtnsGroup: THREE.Group;
  rgbLedGroup: THREE.Group;
  rgbLedEmitter: THREE.MeshStandardMaterial;
  // Back Side Groups (-Y)
  esp32Group: THREE.Group;
  ampGroup: THREE.Group;
  lcFilterGroup: THREE.Group;
  tp4056Group: THREE.Group;
  // Signals & Display
  traceLineMat: THREE.MeshStandardMaterial;
  tracePulses: THREE.Mesh[];
  oledTexture: THREE.CanvasTexture;
  oledCanvas: HTMLCanvasElement;
  oledCtx: CanvasRenderingContext2D;
}

/**
 * Draws the authentic OLED display combining the user's photo ("HAMDY ELMAWAFY")
 * with the exact `updateChart()` telemetry from the `.ino` firmware:
 * - Row 1: MAC Address (e.g. `24:6F:28:4A:9C:10`) + `CH1` + blinking pixel at (126, 2)
 * - Row 2: `%c L:%.0f R:%.0f %c` (`T` or `R`, local mic `L`/`R` levels, `S` Speaker ON or `M` Muted)
 * - Row 3: Live 120-point scrolling local microphone graph (`L` solid line, `R` dotted line)
 */
function drawOledScreen(
  ctx: CanvasRenderingContext2D,
  texture: THREE.CanvasTexture,
  role: 'TX' | 'RX',
  isActive: boolean,
  lossPercent: number,
  lossPattern: LossPattern,
  packetCount: number,
  activePacketId: number
) {
  const w = 512;
  const h = 256;
  ctx.fillStyle = '#04070F';
  ctx.fillRect(0, 0, w, h);

  // Subtle pixel grid
  ctx.strokeStyle = 'rgba(34, 211, 238, 0.05)';
  ctx.lineWidth = 1;
  for (let x = 0; x < w; x += 16) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }

  // Top Yellow Zone (0..62px): MAC Address + CH1 + Blinking Pixel (from updateChart() + photo)
  ctx.fillStyle = 'rgba(250, 204, 21, 0.14)';
  ctx.fillRect(0, 0, w, 62);

  ctx.fillStyle = '#FACC15';
  ctx.font = 'bold 21px "JetBrains Mono", monospace';
  ctx.textAlign = 'left';
  const macStr = role === 'TX' ? '24:6F:28:4A:9C:10' : '24:6F:28:4A:9C:22';
  ctx.fillText(macStr, 14, 26);

  ctx.textAlign = 'right';
  ctx.fillText('CH1', w - 26, 26);

  // Blinking heartbeat pixel at top-right corner: if ((lastDisplay / 200) % 2 == 0) drawPixel(126, 2)
  if (Math.floor(performance.now() / 200) % 2 === 0) {
    ctx.fillStyle = '#FEF08A';
    ctx.fillRect(w - 16, 12, 8, 8);
  }

  ctx.fillStyle = '#FDE047';
  ctx.font = 'bold 17px "JetBrains Mono", monospace';
  ctx.textAlign = 'center';
  ctx.fillText('HAMDY ELMAWAFY — HMD1 (0x484D4431)', w / 2, 52);

  // Row 2 (Cyan Zone): Exact format `%c L:%.0f R:%.0f %c` from updateChart()
  const cyanColor = '#22D3EE';
  const modeChar = isActive && role === 'TX' ? 'T' : 'R';
  const spkChar = role === 'RX' ? 'S' : 'M';
  const simLevelL = isActive
    ? Math.round(95 + Math.abs(Math.sin(activePacketId * 0.28)) * 240)
    : Math.round(12 + Math.abs(Math.sin(performance.now() * 0.003)) * 5);
  const simLevelR = isActive
    ? Math.round(8 + Math.abs(Math.cos(activePacketId * 0.25)) * 22)
    : 1;

  ctx.fillStyle = cyanColor;
  ctx.font = 'bold 30px "JetBrains Mono", monospace';
  ctx.textAlign = 'left';
  ctx.fillText(`${modeChar} L:${simLevelL} R:${simLevelR} ${spkChar}`, 16, 100);

  ctx.font = '18px "JetBrains Mono", monospace';
  ctx.textAlign = 'right';
  ctx.fillStyle = '#38BDF8';
  ctx.fillText(`#${activePacketId}/${packetCount} (${lossPercent}% ${lossPattern === 'distributed' ? 'DST' : 'BST'})`, w - 14, 100);

  // Row 3: 120-point scrolling local microphone chart (L solid line, R dotted pixels)
  // display.drawLine(2, 16, 2, 31) and display.drawLine(2, 31, 127, 31)
  const axisX = 16;
  const axisTopY = 122;
  const axisBottomY = 238;
  const axisRightX = w - 14;

  ctx.strokeStyle = cyanColor;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(axisX, axisTopY);
  ctx.lineTo(axisX, axisBottomY);
  ctx.lineTo(axisRightX, axisBottomY);
  ctx.stroke();

  const graphPoints = 120;
  const plotW = axisRightX - axisX - 6;
  const plotH = axisBottomY - axisTopY - 8;

  // Draw L (Solid Line)
  ctx.strokeStyle = '#22D3EE';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  for (let i = 0; i < graphPoints; i++) {
    const px = axisX + 4 + (i / (graphPoints - 1)) * plotW;
    const wave = isActive
      ? Math.abs(Math.sin((activePacketId + i) * 0.22)) * 0.75 +
        Math.abs(Math.cos(i * 0.45)) * 0.2
      : 0.08 + Math.abs(Math.sin(i * 0.3 + performance.now() * 0.002)) * 0.05;
    const py = axisBottomY - 3 - Math.min(1, wave) * plotH;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();

  // Draw R (Dotted Pixels every 2nd index: `if (i % 2 == 0) display.drawPixel(...)`)
  ctx.fillStyle = '#FACC15';
  for (let i = 0; i < graphPoints; i += 2) {
    const px = axisX + 4 + (i / (graphPoints - 1)) * plotW;
    const waveR = isActive
      ? Math.abs(Math.cos((activePacketId + i) * 0.18)) * 0.25 + 0.05
      : 0.04;
    const py = axisBottomY - 3 - Math.min(1, waveR) * plotH;
    ctx.fillRect(px - 1.5, py - 1.5, 3.5, 3.5);
  }

  texture.needsUpdate = true;
}

/**
 * Generates a procedural etched-copper & raw yellowish-green FR4 fiberglass texture
 * matching the hand-etched double-sided PCB in the user's photos.
 */
function createEtchedFr4Texture(isBackSide: boolean): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 768;
  const ctx = canvas.getContext('2d')!;

  // Base translucent yellowish-green FR4 fiberglass epoxy tone
  const grad = ctx.createLinearGradient(0, 0, 512, 768);
  grad.addColorStop(0, '#8A9A5B');
  grad.addColorStop(0.5, '#7E8F50');
  grad.addColorStop(1, '#718246');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 768);

  // Darker copper pour regions visible inside the FR4 board
  ctx.fillStyle = 'rgba(72, 84, 46, 0.45)';
  ctx.fillRect(28, 28, 456, 712);

  // Etched silver/tinned copper trace pathways matching the actual photo routing
  ctx.strokeStyle = '#B8C2B0';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (!isBackSide) {
    // Front face etched wide traces running down left flank, around speaker, to buttons & INMP441
    ctx.lineWidth = 10;
    const frontPaths = [
      // Left bus trace from OLED/LED down to buttons
      [[64, 110], [64, 340], [45, 390], [45, 560]],
      [[98, 120], [98, 300], [115, 340], [115, 490]],
      // Traces around center speaker
      [[120, 270], [220, 270], [270, 320]],
      [[380, 140], [380, 310], [415, 355], [415, 560]],
      // Traces connecting the 3 horizontal tactile buttons (KEY1, KEY2, KEY3)
      [[85, 535], [245, 535], [275, 565]],
      [[105, 505], [295, 505], [320, 540], [415, 540]],
      // Diagonal fan-out traces between bottom-left INMP441 mic and middle button
      [[145, 650], [195, 575]],
      [[170, 675], [225, 585]],
      [[200, 685], [255, 595]],
      [[230, 695], [315, 605]],
    ];
    for (const path of frontPaths) {
      ctx.beginPath();
      path.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.stroke();
    }
  } else {
    // Back face heavy solder/tinned power and I2S traces between ESP32, LC filter, MAX98357A, TP4056
    ctx.lineWidth = 13;
    const backPaths = [
      [[160, 120], [280, 120], [340, 180]],
      [[180, 280], [275, 220], [360, 220]],
      [[180, 360], [260, 320], [340, 380]],
      [[180, 440], [270, 440], [310, 490]],
      [[260, 540], [350, 540], [350, 640]],
      [[390, 280], [390, 470], [450, 470]],
    ];
    for (const path of backPaths) {
      ctx.beginPath();
      path.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.stroke();
    }
  }

  // Tinned solder blobs along via pads
  ctx.fillStyle = '#D1D5DB';
  for (let i = 0; i < 38; i++) {
    const px = 60 + ((i * 97) % 390);
    const py = 90 + ((i * 131) % 600);
    ctx.beginPath();
    ctx.arc(px, py, 6, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export const RadioLabScene3D: React.FC<RadioLabScene3DProps> = ({
  packets,
  isTransmitting,
  playbackProgress,
  isExploded,
  isSlowMotion,
  isPaused,
  selectedComponent,
  selectedPacketId,
  lossPattern,
  lossPercent,
  distanceMeters,
  hasConcreteWall,
  guidedTourStep,
  cameraResetTrigger,
  onSelectComponent,
  onSelectPacket,
  onPttDown,
  onPttUp,
  onReplayReceivedAudio,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [hoveredLabel, setHoveredLabel] = useState<string | null>(null);
  // View Side toggle: 'front' (OLED, Speaker, Vibrator, 3 Buttons, INMP441 Mic) vs 'back' (ESP32, MAX98357A, 1000uF + Toroid, TP4056)
  const [boardViewSide, setBoardViewSide] = useState<'front' | 'back'>('front');
  const [showRealPhotoModal, setShowRealPhotoModal] = useState<boolean>(false);

  const stateRef = useRef({
    packets,
    isTransmitting,
    playbackProgress,
    isExploded,
    isSlowMotion,
    isPaused,
    selectedComponent,
    selectedPacketId,
    lossPattern,
    lossPercent,
    distanceMeters,
    hasConcreteWall,
    guidedTourStep,
    boardViewSide,
    onSelectComponent,
    onSelectPacket,
    onPttDown,
    onPttUp,
    onReplayReceivedAudio,
  });

  useEffect(() => {
    stateRef.current = {
      packets,
      isTransmitting,
      playbackProgress,
      isExploded,
      isSlowMotion,
      isPaused,
      selectedComponent,
      selectedPacketId,
      lossPattern,
      lossPercent,
      distanceMeters,
      hasConcreteWall,
      guidedTourStep,
      boardViewSide,
      onSelectComponent,
      onSelectPacket,
      onPttDown,
      onPttUp,
      onReplayReceivedAudio,
    };
  }, [
    packets,
    isTransmitting,
    playbackProgress,
    isExploded,
    isSlowMotion,
    isPaused,
    selectedComponent,
    selectedPacketId,
    lossPattern,
    lossPercent,
    distanceMeters,
    hasConcreteWall,
    guidedTourStep,
    boardViewSide,
    onSelectComponent,
    onSelectPacket,
    onPttDown,
    onPttUp,
    onReplayReceivedAudio,
  ]);

  const cameraResetFlagRef = useRef(false);
  useEffect(() => {
    if (cameraResetTrigger > 0) {
      cameraResetFlagRef.current = true;
    }
  }, [cameraResetTrigger]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    // 1. Software WebGL Guard
    const isSoftwareGl = (() => {
      const probeCanvas = document.createElement('canvas');
      const gl = probeCanvas.getContext('webgl2');
      if (!gl) return true;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
      const gpu = String(gl.getParameter(param));
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    })();

    const width = container.clientWidth || 960;
    const height = container.clientHeight || 520;

    // 2. Scene, Camera, Renderer setup
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x070b14);
    scene.fog = new THREE.FogExp2(0x070b14, 0.028);

    const camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 120);
    const defaultCamPos = new THREE.Vector3(-3.8, 5.8, 7.6);
    const defaultCamTarget = new THREE.Vector3(0.2, 0.65, -0.3);
    camera.position.copy(defaultCamPos);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.setSize(width, height);
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    // 3. Studio Environment Reflection (RoomEnvironment)
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    scene.environment = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
    pmremGenerator.dispose();

    // 4. OrbitControls
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.copy(defaultCamTarget);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.maxPolarAngle = Math.PI / 2 + 0.15;
    controls.minDistance = 2.4;
    controls.maxDistance = 22;
    controls.update();

    controls.addEventListener('start', () => {
      cameraResetFlagRef.current = false;
    });

    // 5. Three-Point Studio Lighting (Top + Underside fill so flipped/exploded backside components shine)
    const hemiLight = new THREE.HemisphereLight(0x7dd3fc, 0x1e293b, 0.85);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff7ed, 2.3);
    keyLight.position.set(5, 11, 7);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.width = 1024;
    keyLight.shadow.mapSize.height = 1024;
    keyLight.shadow.camera.near = 1;
    keyLight.shadow.camera.far = 30;
    const d = 9;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x06b6d4, 1.4);
    rimLight.position.set(-8, 6, -7);
    scene.add(rimLight);

    const underFillLight = new THREE.DirectionalLight(0xfef3c7, 0.9);
    underFillLight.position.set(0, -6, 4);
    scene.add(underFillLight);

    // 6. Laboratory Bench Surface
    const tableGroup = new THREE.Group();
    scene.add(tableGroup);

    const benchGeo = new THREE.BoxGeometry(26, 0.3, 20);
    const benchMat = new THREE.MeshStandardMaterial({
      color: 0x0b111e,
      roughness: 0.85,
      metalness: 0.15,
    });
    const benchMesh = new THREE.Mesh(benchGeo, benchMat);
    benchMesh.position.y = -0.16;
    benchMesh.receiveShadow = true;
    tableGroup.add(benchMesh);

    const gridHelper = new THREE.GridHelper(24, 48, 0x1e3a5f, 0x132038);
    gridHelper.position.y = 0.005;
    tableGroup.add(gridHelper);

    const clickableMeshes: THREE.Object3D[] = [];

    // Shared realistic materials
    const frontFr4Tex = createEtchedFr4Texture(false);
    const backFr4Tex = createEtchedFr4Texture(true);
    frontFr4Tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    backFr4Tex.anisotropy = renderer.capabilities.getMaxAnisotropy();

    const solderSilverMat = new THREE.MeshStandardMaterial({
      color: 0xd1d5db,
      metalness: 0.9,
      roughness: 0.22,
    });
    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xd97706,
      metalness: 0.92,
      roughness: 0.2,
    });
    const copperWindMat = new THREE.MeshStandardMaterial({
      color: 0xb45309,
      metalness: 0.88,
      roughness: 0.22,
    });

    /**
     * Helper to build 3D jumper wires (like the blue, brown, white, and purple wires in the photo)
     */
    const createWireTube = (pts: [number, number, number][], hexColor: number, radius = 0.026) => {
      const vectors = pts.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
      const curve = new THREE.CatmullRomCurve3(vectors);
      const geo = new THREE.TubeGeometry(curve, 20, radius, 8, false);
      const mat = new THREE.MeshStandardMaterial({
        color: hexColor,
        roughness: 0.4,
        metalness: 0.1,
      });
      return new THREE.Mesh(geo, mat);
    };

    /**
     * Exact 3D Replica of the user's Double-Sided Etched FR4 Walkie-Talkie PCB
     * Dimensions: Portrait 2.60 (X width) x 4.00 (Z length)
     * Elevated on y = 0.82 so both Top (Front) and Bottom (Back) components have full 3D depth and clearance!
     */
    const createExactWalkieTalkieBoard = (role: 'TX' | 'RX'): BoardRig => {
      const root = new THREE.Group();
      const flipContainer = new THREE.Group();
      flipContainer.position.y = 0.82; // Elevated above bench to allow 180-deg flip & bottom components
      root.add(flipContainer);

      const pcbGroup = new THREE.Group();
      // Front side (+Y) groups
      const oledGroup = new THREE.Group();
      const speakerGroup = new THREE.Group();
      const vibratorGroup = new THREE.Group();
      const micGroup = new THREE.Group();
      const pttBtnGroup = new THREE.Group();
      const auxBtnsGroup = new THREE.Group();
      const rgbLedGroup = new THREE.Group();
      // Back side (-Y) groups
      const esp32Group = new THREE.Group();
      const ampGroup = new THREE.Group();
      const lcFilterGroup = new THREE.Group();
      const tp4056Group = new THREE.Group();

      flipContainer.add(
        pcbGroup,
        oledGroup,
        speakerGroup,
        vibratorGroup,
        micGroup,
        pttBtnGroup,
        auxBtnsGroup,
        rgbLedGroup,
        esp32Group,
        ampGroup,
        lcFilterGroup,
        tp4056Group
      );

      // =========================================================================
      // 1. ETCHED FR4 PCB SUBSTRATE (2.60 x 0.08 x 4.00)
      // =========================================================================
      const pcbSideMat = new THREE.MeshStandardMaterial({
        color: 0x7c8d4c,
        roughness: 0.55,
      });
      const pcbTopMat = new THREE.MeshStandardMaterial({
        map: frontFr4Tex,
        roughness: 0.42,
        metalness: 0.15,
      });
      const pcbBottomMat = new THREE.MeshStandardMaterial({
        map: backFr4Tex,
        roughness: 0.42,
        metalness: 0.15,
      });

      const pcbGeo = new THREE.BoxGeometry(2.6, 0.08, 4.0);
      const pcbMesh = new THREE.Mesh(pcbGeo, [
        pcbSideMat,
        pcbSideMat,
        pcbTopMat,
        pcbBottomMat,
        pcbSideMat,
        pcbSideMat,
      ]);
      pcbMesh.castShadow = true;
      pcbMesh.receiveShadow = true;
      pcbGroup.add(pcbMesh);

      // 4 Corner Drill Holes matching the PCB Gerber
      const cornerCoords = [
        [-1.12, -1.82],
        [1.12, -1.82],
        [-1.12, 1.82],
        [1.12, 1.82],
      ];
      const holeRingGeo = new THREE.CylinderGeometry(0.09, 0.09, 0.09, 16);
      cornerCoords.forEach(([cx, cz]) => {
        const hole = new THREE.Mesh(holeRingGeo, solderSilverMat);
        hole.position.set(cx, 0, cz);
        pcbGroup.add(hole);
      });

      // Raised metallic etched copper/solder traces on the Front side (+Y = 0.045)
      const traceLineMat = new THREE.MeshStandardMaterial({
        color: 0xcbd5e1,
        emissive: role === 'TX' ? 0x06b6d4 : 0xf59e0b,
        emissiveIntensity: 0.25,
        metalness: 0.85,
        roughness: 0.22,
      });

      // Iconic diagonal fan-out solder traces between bottom-left INMP441 mic and center button (visible in photo 1)
      const fanTraces = [
        { x: -0.35, z: 1.38, rot: -0.55, len: 0.72 },
        { x: -0.22, z: 1.44, rot: -0.45, len: 0.78 },
        { x: -0.05, z: 1.48, rot: -0.35, len: 0.82 },
        { x: 0.18, z: 1.42, rot: -0.68, len: 0.92 },
      ];
      fanTraces.forEach((ft) => {
        const tr = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.018, ft.len), traceLineMat);
        tr.position.set(ft.x, 0.046, ft.z);
        tr.rotation.y = ft.rot;
        pcbGroup.add(tr);
      });

      // Glowing signal pulses traveling from INMP441 Mic through PCB traces to ESP32
      const tracePulses: THREE.Mesh[] = [];
      const pulseGeo = new THREE.SphereGeometry(0.048, 10, 10);
      const pulseMat = new THREE.MeshBasicMaterial({
        color: role === 'TX' ? 0x22d3ee : 0xfbbf24,
      });
      for (let i = 0; i < 5; i++) {
        const pulse = new THREE.Mesh(pulseGeo, pulseMat);
        pulse.position.set(-0.75 + i * 0.2, 0.06, 1.4 - i * 0.35);
        pcbGroup.add(pulse);
        tracePulses.push(pulse);
      }

      // Jumper wires seen in Photo 1 (Blue & Brown wires from OLED/Header to Speaker area, Purple loop on right)
      pcbGroup.add(
        createWireTube(
          [
            [0.62, 0.08, -1.25],
            [0.72, 0.12, -0.75],
            [0.42, 0.1, -0.32],
          ],
          0x2563eb
        ),
        createWireTube(
          [
            [0.54, 0.08, -1.35],
            [0.58, 0.11, -0.85],
            [0.2, 0.1, -0.35],
          ],
          0x78350f
        ),
        createWireTube(
          [
            [-0.82, 0.07, -0.35],
            [-0.45, 0.09, -0.18],
            [-0.15, 0.08, -0.1],
          ],
          0x2563eb
        ),
        // Purple battery/measure wire loop on right edge
        createWireTube(
          [
            [1.15, 0.06, 0.45],
            [1.55, 0.15, 0.05],
            [1.65, 0.1, -0.45],
            [0.95, 0.08, 0.25],
          ],
          0x7e22ce,
          0.032
        )
      );

      // =========================================================================
      // 2. FRONT SIDE (+Y): 0.96" BLUE OLED I2C DISPLAY (Top Center, Z = -1.25)
      // =========================================================================
      const oledPcb = new THREE.Mesh(
        new THREE.BoxGeometry(1.18, 0.05, 1.12),
        new THREE.MeshStandardMaterial({ color: 0x0369a1, roughness: 0.4, metalness: 0.25 })
      );
      oledPcb.position.set(0.02, 0.12, -1.25);
      oledPcb.castShadow = true;
      oledGroup.add(oledPcb);

      // 4 White Corner Mounting Holes on the Blue OLED Module
      const oledHoleCoords = [
        [-0.5, -1.72],
        [0.54, -1.72],
        [-0.5, -0.78],
        [0.54, -0.78],
      ];
      oledHoleCoords.forEach(([ox, oz]) => {
        const ring = new THREE.Mesh(
          new THREE.CylinderGeometry(0.06, 0.06, 0.06, 14),
          solderSilverMat
        );
        ring.position.set(ox, 0.12, oz);
        oledGroup.add(ring);
      });

      // 4-Pin I2C Header at top of OLED (GND, VCC, SCL=D22, SDA=D21)
      for (let p = 0; p < 4; p++) {
        const pin = new THREE.Mesh(
          new THREE.CylinderGeometry(0.022, 0.022, 0.16, 8),
          solderSilverMat
        );
        pin.position.set(-0.15 + p * 0.1, 0.13, -1.74);
        oledGroup.add(pin);
      }

      // Dynamic CanvasTexture for OLED glass ("HAMDY ELMAWAFY / HAMDY")
      const oledCanvas = document.createElement('canvas');
      oledCanvas.width = 512;
      oledCanvas.height = 256;
      const oledCtx = oledCanvas.getContext('2d')!;
      const oledTexture = new THREE.CanvasTexture(oledCanvas);
      oledTexture.colorSpace = THREE.SRGBColorSpace;
      oledTexture.anisotropy = renderer.capabilities.getMaxAnisotropy();

      drawOledScreen(oledCtx, oledTexture, role, false, 10, 'distributed', 320, 0);

      const oledScreenGlass = new THREE.Mesh(
        new THREE.PlaneGeometry(1.08, 0.72),
        new THREE.MeshBasicMaterial({ map: oledTexture })
      );
      oledScreenGlass.rotation.x = -Math.PI / 2;
      oledScreenGlass.position.set(0.02, 0.152, -1.25);
      oledGroup.add(oledScreenGlass);

      // Bottom flat ribbon cable tab on OLED glass
      const oledRibbon = new THREE.Mesh(
        new THREE.BoxGeometry(0.46, 0.02, 0.16),
        new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.4 })
      );
      oledRibbon.position.set(0.02, 0.148, -0.82);
      oledGroup.add(oledRibbon);

      oledGroup.traverse((obj) => {
        obj.userData = {
          componentId: 'oled',
          label: 'شاشة OLED I2C (SCL: D22 / SDA: D21) — HAMDY ELMAWAFY',
        };
      });
      clickableMeshes.push(oledGroup);

      // =========================================================================
      // 3. FRONT SIDE (+Y): WS2812B RGB LED + Red Tape Marker (Top-Left, X=-0.95, Z=-1.45)
      // =========================================================================
      const ledPkg = new THREE.Mesh(
        new THREE.BoxGeometry(0.22, 0.06, 0.22),
        new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.3 })
      );
      ledPkg.position.set(-0.98, 0.07, -1.45);
      rgbLedGroup.add(ledPkg);

      const rgbLedEmitter = new THREE.MeshStandardMaterial({
        color: 0x22d3ee,
        emissive: 0x06b6d4,
        emissiveIntensity: 0.8,
        roughness: 0.2,
      });
      const ledDome = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.07, 16), rgbLedEmitter);
      ledDome.position.set(-0.98, 0.08, -1.45);
      rgbLedGroup.add(ledDome);

      // Red insulating tape piece right next to the top-left RGB LED (exact match to photo 1!)
      const redTape = new THREE.Mesh(
        new THREE.BoxGeometry(0.32, 0.03, 0.24),
        new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.6 })
      );
      redTape.position.set(-0.68, 0.065, -1.45);
      rgbLedGroup.add(redTape);

      rgbLedGroup.traverse((obj) => {
        obj.userData = {
          componentId: 'rgb_led',
          label: 'إضاءة الحالة الذكية WS2812B RGB LED (متصلة بالرجل LED_12 / D12)',
        };
      });
      clickableMeshes.push(rgbLedGroup);

      // =========================================================================
      // 4. FRONT SIDE (+Y): CIRCULAR MYLAR SPEAKER (Center, X=0.18, Z=-0.05)
      // =========================================================================
      const spkFrame = new THREE.Mesh(
        new THREE.CylinderGeometry(0.46, 0.48, 0.16, 36),
        new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.75, roughness: 0.25 })
      );
      spkFrame.position.set(0.18, 0.12, -0.05);
      spkFrame.castShadow = true;
      speakerGroup.add(spkFrame);

      // Glossy black pleated Mylar diaphragm cone
      const speakerCone = new THREE.Mesh(
        new THREE.CylinderGeometry(0.42, 0.18, 0.08, 32),
        new THREE.MeshStandardMaterial({
          color: 0x090d16,
          roughness: 0.18,
          metalness: 0.3,
        })
      );
      speakerCone.position.set(0.18, 0.17, -0.05);
      speakerGroup.add(speakerCone);

      // Center glossy dust dome on speaker
      const dustCap = new THREE.Mesh(
        new THREE.SphereGeometry(0.16, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2),
        new THREE.MeshStandardMaterial({
          color: 0x0f172a,
          roughness: 0.12,
          metalness: 0.4,
        })
      );
      dustCap.position.set(0.18, 0.16, -0.05);
      speakerGroup.add(dustCap);

      speakerGroup.traverse((obj) => {
        obj.userData = {
          componentId: 'speaker',
          label: 'سماعة الخرج الصوتي Mylar Speaker (متصلة بمكبر MAX98357A — اضغط لسماع الصوت)',
        };
      });
      clickableMeshes.push(speakerGroup);

      // =========================================================================
      // 5. FRONT SIDE (+Y): COIN VIBRATION MOTOR (Mid-Left, X=-0.68, Z=0.18)
      // =========================================================================
      const vibDisc = new THREE.Mesh(
        new THREE.CylinderGeometry(0.22, 0.22, 0.08, 24),
        new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.4, metalness: 0.5 })
      );
      vibDisc.position.set(-0.68, 0.08, 0.18);
      vibratorGroup.add(vibDisc);

      // Red & Blue thin motor leads
      vibratorGroup.add(
        createWireTube(
          [
            [-0.68, 0.08, -0.02],
            [-0.52, 0.09, -0.14],
            [-0.4, 0.06, -0.02],
          ],
          0xef4444,
          0.012
        )
      );

      vibratorGroup.traverse((obj) => {
        obj.userData = {
          componentId: 'vibrator',
          label: 'محرك الاهتزاز Coin Vibrator (ترانزستور Q1 2N2222 على الرجل VIBR_14 / D14)',
        };
      });
      clickableMeshes.push(vibratorGroup);

      // =========================================================================
      // 6. FRONT SIDE (+Y): THREE TACTILE PUSH BUTTONS (KEY1=D4, KEY2=D2, KEY3=D15)
      // =========================================================================
      const build6mmTactileSwitch = (x: number, z: number) => {
        const g = new THREE.Group();
        const housing = new THREE.Mesh(
          new THREE.BoxGeometry(0.26, 0.08, 0.26),
          new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.5 })
        );
        housing.position.set(x, 0.08, z);
        g.add(housing);

        const metalPlate = new THREE.Mesh(
          new THREE.BoxGeometry(0.24, 0.085, 0.24),
          solderSilverMat
        );
        metalPlate.position.set(x, 0.082, z);
        g.add(metalPlate);

        const plunger = new THREE.Mesh(
          new THREE.CylinderGeometry(0.08, 0.08, 0.13, 18),
          new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.3 })
        );
        plunger.position.set(x, 0.12, z);
        g.add(plunger);
        return g;
      };

      // Left Button (KEY1 / BUT_4 -> Push-to-Talk)
      const pttSw = build6mmTactileSwitch(-0.92, 0.88);
      pttBtnGroup.add(pttSw);
      pttBtnGroup.traverse((obj) => {
        obj.userData = {
          componentId: 'ptt_btn',
          label: 'زر الإرسال KEY1 (Push-to-Talk — متصل بالرجل BUT_4 / GPIO4 مع مقاومة R1 1kΩ)',
        };
      });
      clickableMeshes.push(pttBtnGroup);

      // Center Button (KEY2 / BUT_2) & Right Button (KEY3 / BUT_15)
      const btn2Sw = build6mmTactileSwitch(-0.12, 0.92);
      const btn3Sw = build6mmTactileSwitch(0.68, 0.96);
      auxBtnsGroup.add(btn2Sw, btn3Sw);
      auxBtnsGroup.traverse((obj) => {
        obj.userData = {
          componentId: 'aux_btns',
          label: 'زرّا التحكم KEY2 (GPIO2) و KEY3 (GPIO15) مع مقاومات Pull-up 1kΩ',
        };
      });
      clickableMeshes.push(auxBtnsGroup);

      // =========================================================================
      // 7. FRONT SIDE (+Y): INMP441 I2S MEMS MICROPHONE (Bottom-Left, X=-0.85, Z=1.36)
      // =========================================================================
      const micBreakout = new THREE.Mesh(
        new THREE.CylinderGeometry(0.28, 0.28, 0.06, 28),
        new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.4, metalness: 0.2 })
      );
      micBreakout.position.set(-0.85, 0.07, 1.36);
      micGroup.add(micBreakout);

      // White silkscreen ring & pin pads (SD=D21, VDD, GND, L/R, WS=D19, SCK=D18)
      const micRing = new THREE.Mesh(
        new THREE.RingGeometry(0.23, 0.26, 24),
        new THREE.MeshBasicMaterial({ color: 0xe2e8f0, side: THREE.DoubleSide })
      );
      micRing.rotation.x = -Math.PI / 2;
      micRing.position.set(-0.85, 0.102, 1.36);
      micGroup.add(micRing);

      // Silver MEMS acoustic package in center of INMP441
      const memsCan = new THREE.Mesh(
        new THREE.BoxGeometry(0.16, 0.05, 0.12),
        solderSilverMat
      );
      memsCan.position.set(-0.85, 0.11, 1.36);
      micGroup.add(memsCan);

      micGroup.traverse((obj) => {
        obj.userData = {
          componentId: 'mic',
          label: 'ميكروفون رقمي INMP441 I2S (SCK: D18, WS: D19, SD: D21 — 16,000 عينة/ثانية)',
        };
      });
      clickableMeshes.push(micGroup);

      // =========================================================================
      // 8. BACK SIDE (-Y): 38-PIN ESP-32 DEVKIT MODULE + WHITE USB CABLE
      // (When looking at the back side, ESP32 is on the left; in local coords X = +0.58)
      // =========================================================================
      const espSocketHeaderL = new THREE.Mesh(
        new THREE.BoxGeometry(0.12, 0.16, 2.35),
        new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.6 })
      );
      espSocketHeaderL.position.set(0.12, -0.12, -0.05);
      esp32Group.add(espSocketHeaderL);

      const espSocketHeaderR = espSocketHeaderL.clone();
      espSocketHeaderR.position.set(1.04, -0.12, -0.05);
      esp32Group.add(espSocketHeaderR);

      const espPcb = new THREE.Mesh(
        new THREE.BoxGeometry(1.06, 0.07, 2.55),
        new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.35, metalness: 0.25 })
      );
      espPcb.position.set(0.58, -0.22, -0.05);
      espPcb.castShadow = true;
      esp32Group.add(espPcb);

      // Silver "ESP-32 CE" RF Shield Can on the underside (-Y) of the DevKit
      const espCan = new THREE.Mesh(
        new THREE.BoxGeometry(0.76, 0.12, 0.92),
        new THREE.MeshStandardMaterial({
          color: 0xd1d5db,
          metalness: 0.92,
          roughness: 0.18,
        })
      );
      espCan.position.set(0.58, -0.29, -0.35);
      esp32Group.add(espCan);

      // Red power indicator LED glowing on the ESP32 DevKit (exact match to photo 2!)
      const espRedLed = new THREE.Mesh(
        new THREE.SphereGeometry(0.038, 10, 10),
        new THREE.MeshBasicMaterial({ color: 0xff2222 })
      );
      espRedLed.position.set(0.84, -0.27, 0.48);
      esp32Group.add(espRedLed);

      // 38 Gold/Silver Pins along the two sides of the ESP32
      const pinGeo = new THREE.BoxGeometry(0.035, 0.22, 0.035);
      const pinIns = new THREE.InstancedMesh(pinGeo, solderSilverMat, 38);
      const dummy = new THREE.Object3D();
      let pIdx = 0;
      for (let side = -1; side <= 1; side += 2) {
        for (let i = 0; i < 19; i++) {
          dummy.position.set(0.58 + side * 0.46, -0.14, -1.12 + i * 0.12);
          dummy.updateMatrix();
          pinIns.setMatrixAt(pIdx++, dummy.matrix);
        }
      }
      pinIns.instanceMatrix.needsUpdate = true;
      pinIns.computeBoundingSphere();
      esp32Group.add(pinIns);

      // Micro-USB Port & White USB Cable Plug sticking out the side/end (as seen in Photo 2)
      const espUsbMetal = new THREE.Mesh(
        new THREE.BoxGeometry(0.34, 0.12, 0.32),
        solderSilverMat
      );
      espUsbMetal.position.set(0.58, -0.28, 1.18);
      esp32Group.add(espUsbMetal);

      const whiteUsbPlug = new THREE.Mesh(
        new THREE.BoxGeometry(0.46, 0.22, 0.55),
        new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.25 })
      );
      whiteUsbPlug.position.set(0.58, -0.28, 1.58);
      esp32Group.add(whiteUsbPlug);

      esp32Group.traverse((obj) => {
        obj.userData = {
          componentId: 'esp32',
          label: 'شريحة ESP-32 WROOM (38-Pin DevKit — بروتوكول ESP-NOW وتجميع 100 عينة/حزمة)',
        };
      });
      clickableMeshes.push(esp32Group);

      // =========================================================================
      // 9. BACK SIDE (-Y): PURPLE MAX98357A I2S AMPLIFIER (HW-792) (Center-Left, X=-0.28, Z=0.05)
      // =========================================================================
      const maxPcb = new THREE.Mesh(
        new THREE.BoxGeometry(0.68, 0.06, 0.85),
        new THREE.MeshStandardMaterial({ color: 0x4c1d95, roughness: 0.4, metalness: 0.25 })
      );
      maxPcb.position.set(-0.28, -0.14, 0.05);
      ampGroup.add(maxPcb);

      const maxChip = new THREE.Mesh(
        new THREE.BoxGeometry(0.22, 0.05, 0.22),
        new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.3 })
      );
      maxChip.position.set(-0.28, -0.18, 0.05);
      ampGroup.add(maxChip);

      ampGroup.traverse((obj) => {
        obj.userData = {
          componentId: 'max98357a',
          label: 'مكبر الصوت الرقمي البنفسجي MAX98357A I2S Amp (LRC: D19, BCLK: D18, DIN: D5)',
        };
      });
      clickableMeshes.push(ampGroup);

      // =========================================================================
      // 10. BACK SIDE (-Y): POWER FILTERING (Green 1000µF 16V Capacitor + 10mH Copper Toroid Inductor)
      // =========================================================================
      // Green electrolytic capacitor lying horizontally (U5: 1000µF 16V)
      const capBody = new THREE.Mesh(
        new THREE.CylinderGeometry(0.2, 0.2, 0.65, 24),
        new THREE.MeshStandardMaterial({ color: 0x047857, roughness: 0.28, metalness: 0.35 })
      );
      capBody.rotation.z = Math.PI / 2;
      capBody.position.set(-0.35, -0.22, -0.82);
      lcFilterGroup.add(capBody);

      // Gold/Yellow stripe band on capacitor
      const capStripe = new THREE.Mesh(
        new THREE.CylinderGeometry(0.203, 0.203, 0.1, 24),
        goldMat
      );
      capStripe.rotation.z = Math.PI / 2;
      capStripe.position.set(-0.58, -0.22, -0.82);
      lcFilterGroup.add(capStripe);

      // Copper Toroidal Inductor (U4: 10mH Coil wound on yellow core)
      const toroidCore = new THREE.Mesh(
        new THREE.TorusGeometry(0.22, 0.095, 16, 32),
        copperWindMat
      );
      toroidCore.rotation.x = Math.PI / 2;
      toroidCore.position.set(-0.38, -0.2, -1.42);
      lcFilterGroup.add(toroidCore);

      // Axial 1kΩ beige resistors (R1-R6) and Q1 2N2222 TO-92 transistor nearby
      const resistorMat = new THREE.MeshStandardMaterial({ color: 0xfde68a, roughness: 0.4 });
      const resPositions = [
        [-0.85, -0.08, -0.75],
        [-0.85, -0.08, -0.45],
        [-0.35, -0.08, -0.42],
      ];
      resPositions.forEach(([rx, ry, rz]) => {
        const res = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.22, 12), resistorMat);
        res.rotation.z = Math.PI / 2;
        res.position.set(rx, ry, rz);
        lcFilterGroup.add(res);
      });

      const q1To92 = new THREE.Mesh(
        new THREE.CylinderGeometry(0.08, 0.08, 0.14, 16, 1, false, 0, Math.PI),
        new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.3 })
      );
      q1To92.position.set(-0.92, -0.1, -0.15);
      lcFilterGroup.add(q1To92);

      lcFilterGroup.traverse((obj) => {
        obj.userData = {
          componentId: 'lc_filter',
          label: 'دائرة تنعيم وتصفية التغذية Power LC Filter (ملف توريد نحاسي 10mH + مكثف أخضر 1000µF 16V)',
        };
      });
      clickableMeshes.push(lcFilterGroup);

      // =========================================================================
      // 11. BACK SIDE (-Y): BLUE TP4056 (HW-107) LI-ION CHARGER MODULE (X=-0.65, Z=1.18)
      // =========================================================================
      const tpPcb = new THREE.Mesh(
        new THREE.BoxGeometry(0.95, 0.06, 0.62),
        new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.4, metalness: 0.25 })
      );
      tpPcb.position.set(-0.65, -0.13, 1.18);
      tp4056Group.add(tpPcb);

      const tpIc = new THREE.Mesh(
        new THREE.BoxGeometry(0.22, 0.04, 0.16),
        new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.3 })
      );
      tpIc.position.set(-0.55, -0.17, 1.18);
      tp4056Group.add(tpIc);

      const tpUsb = new THREE.Mesh(
        new THREE.BoxGeometry(0.24, 0.09, 0.26),
        solderSilverMat
      );
      tpUsb.position.set(-1.05, -0.17, 1.18);
      tp4056Group.add(tpUsb);

      tp4056Group.traverse((obj) => {
        obj.userData = {
          componentId: 'tp4056',
          label: 'وحدة شحن وحماية البطارية الزرقاء TP4056 (HW-107) مع مقسم جهد قراءة البطارية ADC_34',
        };
      });
      clickableMeshes.push(tp4056Group);

      return {
        root,
        flipContainer,
        pcbGroup,
        oledGroup,
        speakerGroup,
        speakerCone,
        vibratorGroup,
        micGroup,
        pttBtnGroup,
        auxBtnsGroup,
        rgbLedGroup,
        rgbLedEmitter,
        esp32Group,
        ampGroup,
        lcFilterGroup,
        tp4056Group,
        traceLineMat,
        tracePulses,
        oledTexture,
        oledCanvas,
        oledCtx,
      };
    };

    // Build TX Board (Near foreground left) & RX Board (Opposite across the bench)
    const txBoard = createExactWalkieTalkieBoard('TX');
    txBoard.root.position.set(-2.35, 0, 1.35);
    txBoard.root.rotation.y = 0.28;
    scene.add(txBoard.root);

    const rxBoard = createExactWalkieTalkieBoard('RX');
    rxBoard.root.position.set(2.75, 0, -1.55);
    rxBoard.root.rotation.y = -0.35;
    scene.add(rxBoard.root);

    // 7A. Interactive 3D Concrete Wall / RF Interference Barrier between TX and RX
    const wallObstacleGroup = new THREE.Group();
    const concreteWallMesh = new THREE.Mesh(
      new THREE.BoxGeometry(0.32, 2.25, 3.8),
      new THREE.MeshStandardMaterial({
        color: 0x334155,
        roughness: 0.85,
        metalness: 0.15,
        transparent: true,
        opacity: 0.82,
      })
    );
    concreteWallMesh.position.set(0.25, 1.12, -0.1);
    concreteWallMesh.castShadow = true;
    concreteWallMesh.receiveShadow = true;
    wallObstacleGroup.add(concreteWallMesh);

    // Rebar/RF warning grid frame on the concrete barrier
    const wallWireframe = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(0.33, 2.26, 3.81)),
      new THREE.LineBasicMaterial({ color: 0xef4444 })
    );
    wallWireframe.position.copy(concreteWallMesh.position);
    wallObstacleGroup.add(wallWireframe);
    wallObstacleGroup.visible = false;
    scene.add(wallObstacleGroup);

    // 7B. Wireless ESP-NOW Arc & In-Flight Packet Visualizations between TX and RX
    const txAntennaWorld = new THREE.Vector3(-2.1, 1.15, 0.3);
    const rxAntennaWorld = new THREE.Vector3(2.5, 1.15, -0.7);

    const arcControl1 = new THREE.Vector3(-0.7, 2.75, 0.1);
    const arcControl2 = new THREE.Vector3(1.1, 2.75, -0.4);
    const wirelessCurve = new THREE.CubicBezierCurve3(
      txAntennaWorld,
      arcControl1,
      arcControl2,
      rxAntennaWorld
    );

    const arcPoints = wirelessCurve.getPoints(64);
    const arcGeo = new THREE.BufferGeometry().setFromPoints(arcPoints);
    const arcMat = new THREE.LineDashedMaterial({
      color: 0x1e3a5f,
      dashSize: 0.22,
      gapSize: 0.14,
    });
    const arcLine = new THREE.Line(arcGeo, arcMat);
    arcLine.computeLineDistances();
    scene.add(arcLine);

    const NUM_FLIGHT_NODES = 18;
    const packetNodes: THREE.Mesh[] = [];
    const pktGeo = new THREE.BoxGeometry(0.24, 0.14, 0.18);

    for (let i = 0; i < NUM_FLIGHT_NODES; i++) {
      const mat = new THREE.MeshStandardMaterial({
        color: 0x06b6d4,
        emissive: 0x06b6d4,
        emissiveIntensity: 0.6,
        roughness: 0.2,
        metalness: 0.4,
      });
      const mesh = new THREE.Mesh(pktGeo, mat);
      mesh.visible = false;
      mesh.userData = { isPacketNode: true, packetIndex: 0 };
      scene.add(mesh);
      packetNodes.push(mesh);
      clickableMeshes.push(mesh);
    }

    // 8. Raycasting for 3D Component & In-Flight Packet Inspection
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let isPttHolding3D = false;

    const getIntersectedObject = (clientX: number, clientY: number) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(clickableMeshes, true);
      return hits.length > 0 ? hits[0].object : null;
    };

    const handlePointerDown = (e: PointerEvent) => {
      const hit = getIntersectedObject(e.clientX, e.clientY);
      if (!hit) return;

      if (hit.userData?.isPacketNode && typeof hit.userData.packetIndex === 'number') {
        stateRef.current.onSelectPacket(hit.userData.packetIndex);
        return;
      }

      const compId = hit.userData?.componentId as BoardComponentId | undefined;
      if (compId) {
        stateRef.current.onSelectComponent(compId);
        if (compId === 'ptt_btn') {
          isPttHolding3D = true;
          controls.enabled = false;
          stateRef.current.onPttDown();
        } else if (compId === 'speaker') {
          stateRef.current.onReplayReceivedAudio();
        }
      }
    };

    const handlePointerUp = () => {
      if (isPttHolding3D) {
        isPttHolding3D = false;
        controls.enabled = true;
        stateRef.current.onPttUp();
      }
    };

    let lastHoverCheck = 0;
    const handlePointerMove = (e: PointerEvent) => {
      const now = performance.now();
      if (now - lastHoverCheck < 50) return;
      lastHoverCheck = now;

      const hit = getIntersectedObject(e.clientX, e.clientY);
      if (hit) {
        renderer.domElement.style.cursor = 'pointer';
        if (hit.userData?.isPacketNode) {
          const pIdx = hit.userData.packetIndex ?? 0;
          setHoveredLabel(`حزمة لاسلكية #${pIdx} (اضغط لفحص الـ 212 بايت)`);
        } else if (hit.userData?.label) {
          setHoveredLabel(hit.userData.label);
        }
      } else {
        renderer.domElement.style.cursor = 'grab';
        setHoveredLabel(null);
      }
    };

    const domElem = renderer.domElement;
    domElem.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('pointerup', handlePointerUp);
    domElem.addEventListener('pointermove', handlePointerMove);

    // 9. Animation Loop with Smooth Board Flip, Distance Scaling, Wall Obstacle & Guided Tour Choreography
    const clock = new THREE.Clock();
    let frameId = 0;
    let explodeFactor = 0;
    let flipAngle = 0;
    let wallLift = -2.5;
    let visualClockSec = 0;
    let lastOledRefresh = 0;

    // Camera choreography targets for the 4-step Guided Viva Tour
    const tourCamPos1 = new THREE.Vector3(-2.1, 3.3, 4.3); // Step 1: Close-up Front TX Board (OLED + INMP441 + Speaker)
    const tourTarget1 = new THREE.Vector3(-2.35, 0.85, 1.35);

    const tourCamPos2 = new THREE.Vector3(-1.9, 3.5, 4.6); // Step 2: Backside Exploded (ESP32 + MAX98357A + 1000uF + 10mH)
    const tourTarget2 = new THREE.Vector3(-2.35, 0.75, 1.35);

    const tourCamPos3 = new THREE.Vector3(-0.4, 3.8, 5.8); // Step 3: Mid-air HMD1 212-byte Packet Inspection
    const tourTarget3 = new THREE.Vector3(0.2, 1.9, -0.2);

    const tourCamPos4 = new THREE.Vector3(-4.2, 5.6, 8.2); // Step 4: Full Lab Channel Comparison (Distributed vs Burst)
    const tourTarget4 = new THREE.Vector3(0.4, 0.7, -0.5);

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      if (!gl || !gl.fenceSync) {
        frameId = window.setTimeout(cb, 80);
        return;
      }
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function tick() {
      const rawDelta = Math.min(0.1, clock.getDelta());
      const st = stateRef.current;

      const timeScale = st.isPaused ? 0 : st.isSlowMotion ? 0.22 : 1.0;
      visualClockSec += rawDelta * timeScale;

      // Guided Viva Tour Camera Choreography OR Camera Reset
      if (st.guidedTourStep !== null) {
        const step = st.guidedTourStep;
        const desiredPos =
          step === 1
            ? tourCamPos1
            : step === 2
            ? tourCamPos2
            : step === 3
            ? tourCamPos3
            : tourCamPos4;
        const desiredTarget =
          step === 1
            ? tourTarget1
            : step === 2
            ? tourTarget2
            : step === 3
            ? tourTarget3
            : tourTarget4;
        camera.position.lerp(desiredPos, 1 - Math.exp(-4.5 * rawDelta));
        controls.target.lerp(desiredTarget, 1 - Math.exp(-4.5 * rawDelta));
      } else if (cameraResetFlagRef.current) {
        camera.position.lerp(defaultCamPos, 1 - Math.exp(-6 * rawDelta));
        controls.target.lerp(defaultCamTarget, 1 - Math.exp(-6 * rawDelta));
        if (camera.position.distanceTo(defaultCamPos) < 0.05) {
          cameraResetFlagRef.current = false;
        }
      }

      controls.update();

      // Dynamic RX Board Distance Scaling (1m .. 50m mapped smoothly across the 3D lab bench)
      const distNorm = Math.max(0, Math.min(1, (st.distanceMeters - 1) / 49));
      const targetRxX = 2.4 + distNorm * 4.2;
      const targetRxZ = -1.3 - distNorm * 3.1;
      rxBoard.root.position.x = THREE.MathUtils.damp(
        rxBoard.root.position.x,
        targetRxX,
        6.5,
        rawDelta
      );
      rxBoard.root.position.z = THREE.MathUtils.damp(
        rxBoard.root.position.z,
        targetRxZ,
        6.5,
        rawDelta
      );

      // Update Wireless Curve endpoints to follow RX board position dynamically
      rxAntennaWorld.set(rxBoard.root.position.x - 0.25, 1.15, rxBoard.root.position.z + 0.85);
      arcControl2.set(rxBoard.root.position.x * 0.42, 2.75 + distNorm * 0.6, rxBoard.root.position.z * 0.35);

      // Smoothly raise/lower the 3D Concrete Wall Obstacle between the two boards
      const targetWallY = st.hasConcreteWall ? 0 : -2.6;
      wallLift = THREE.MathUtils.damp(wallLift, targetWallY, 8.0, rawDelta);
      wallObstacleGroup.position.y = wallLift;
      wallObstacleGroup.visible = wallLift > -2.4;

      // Smooth 180-degree Z-flip when toggling between Front Side and Back Side
      const isBackComponentSelected =
        st.selectedComponent === 'esp32' ||
        st.selectedComponent === 'max98357a' ||
        st.selectedComponent === 'lc_filter' ||
        st.selectedComponent === 'tp4056';
      const targetFlip =
        st.boardViewSide === 'back' || isBackComponentSelected || st.guidedTourStep === 2
          ? Math.PI
          : 0;
      flipAngle = THREE.MathUtils.damp(flipAngle, targetFlip, 7.0, rawDelta);
      txBoard.flipContainer.rotation.z = flipAngle;

      // Smooth Exploded View separation across both Front (+Y) and Back (-Y) layers
      const targetExplode = st.isExploded ? 1 : 0;
      explodeFactor = THREE.MathUtils.damp(explodeFactor, targetExplode, 7.5, rawDelta);

      const applyExplode = (b: BoardRig) => {
        // Front side components separate upward (+Y)
        b.oledGroup.position.y = explodeFactor * 0.95;
        b.oledGroup.position.z = -explodeFactor * 0.2;

        b.speakerGroup.position.y = explodeFactor * 0.75;
        b.vibratorGroup.position.y = explodeFactor * 0.55;
        b.rgbLedGroup.position.y = explodeFactor * 0.65;

        b.micGroup.position.y = explodeFactor * 0.85;
        b.micGroup.position.z = explodeFactor * 0.25;

        b.pttBtnGroup.position.y = explodeFactor * 0.55;
        b.auxBtnsGroup.position.y = explodeFactor * 0.5;

        // Back side components separate downward (-Y)
        b.esp32Group.position.y = -explodeFactor * 0.72;
        b.esp32Group.position.x = explodeFactor * 0.25;

        b.ampGroup.position.y = -explodeFactor * 0.55;
        b.lcFilterGroup.position.y = -explodeFactor * 0.65;
        b.tp4056Group.position.y = -explodeFactor * 0.52;
      };

      applyExplode(txBoard);
      applyExplode(rxBoard);

      // Highlight PCB traces & pulses when Mic is inspected or transmitting
      const highlightMic = st.selectedComponent === 'mic' || st.isTransmitting;
      txBoard.traceLineMat.emissiveIntensity = highlightMic ? 1.3 : 0.25;
      txBoard.rgbLedEmitter.emissiveIntensity = st.isTransmitting ? 1.8 : 0.5;

      txBoard.tracePulses.forEach((pulse, idx) => {
        pulse.visible = highlightMic;
        if (highlightMic) {
          const phase = (visualClockSec * 2.4 + idx * 0.2) % 1;
          pulse.position.x = -0.82 + phase * 1.1;
          pulse.position.z = 1.35 - phase * 1.35;
        }
      });

      // Animate Speaker Cone & Coin Vibrator when receiving call
      if (st.isTransmitting) {
        const vib = Math.sin(visualClockSec * 48) * 0.016;
        rxBoard.speakerCone.position.y = 0.17 + vib;
        rxBoard.vibratorGroup.position.x = Math.sin(visualClockSec * 65) * 0.012;
      } else {
        rxBoard.speakerCone.position.y = 0.17;
        rxBoard.vibratorGroup.position.x = 0;
      }

      // Animate in-flight ESP-NOW packets
      const totalPackets = st.packets.length || 320;
      const currentPacketCursor = Math.min(
        totalPackets - 1,
        Math.floor(st.playbackProgress * totalPackets)
      );

      for (let i = 0; i < NUM_FLIGHT_NODES; i++) {
        const node = packetNodes[i];
        const showPackets =
          st.isTransmitting || st.isPaused || st.selectedPacketId !== null;
        if (!showPackets || st.packets.length === 0) {
          node.visible = false;
          continue;
        }

        node.visible = true;
        const flowOffset = (visualClockSec * 0.85 + i / NUM_FLIGHT_NODES) % 1;
        const pktIdx = Math.max(
          0,
          Math.min(
            st.packets.length - 1,
            currentPacketCursor - Math.floor((1 - flowOffset) * 18)
          )
        );
        const pktData = st.packets[pktIdx];
        const isLost = pktData?.status === 'lost';
        const isSelected = st.selectedPacketId === pktIdx;

        node.userData.packetIndex = pktIdx;
        wirelessCurve.getPoint(flowOffset, _vec3A);

        if (isLost && flowOffset > 0.52) {
          const dropProgress = (flowOffset - 0.52) / 0.48;
          _vec3A.y -= dropProgress * dropProgress * 1.65;
        }

        node.position.copy(_vec3A);
        wirelessCurve.getTangent(flowOffset, _vec3B);
        node.lookAt(_vec3A.add(_vec3B));

        const mat = node.material as THREE.MeshStandardMaterial;
        if (isSelected) {
          mat.color.setHex(0xffffff);
          mat.emissive.setHex(0x38bdf8);
          mat.emissiveIntensity = 1.6;
          node.scale.setScalar(1.45);
        } else if (isLost) {
          mat.color.setHex(0xef4444);
          mat.emissive.setHex(0xdc2626);
          mat.emissiveIntensity = 1.1;
          node.scale.setScalar(0.95);
        } else {
          mat.color.setHex(flowOffset < 0.5 ? 0x06b6d4 : 0xf59e0b);
          mat.emissive.setHex(flowOffset < 0.5 ? 0x0891b2 : 0xd97706);
          mat.emissiveIntensity = 0.75;
          node.scale.setScalar(1.0);
        }
      }

      // Periodically refresh the 3D OLED Canvas textures
      const nowMs = performance.now();
      if (nowMs - lastOledRefresh > 120) {
        lastOledRefresh = nowMs;
        drawOledScreen(
          txBoard.oledCtx,
          txBoard.oledTexture,
          'TX',
          st.isTransmitting,
          st.lossPercent,
          st.lossPattern,
          totalPackets,
          currentPacketCursor
        );
        drawOledScreen(
          rxBoard.oledCtx,
          rxBoard.oledTexture,
          'RX',
          st.isTransmitting,
          st.lossPercent,
          st.lossPattern,
          totalPackets,
          currentPacketCursor
        );
      }

      renderer.render(scene, camera);

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    }

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }
    tick();

    const handleResize = () => {
      if (!container) return;
      const w = container.clientWidth || 960;
      const h = container.clientHeight || 520;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', handleResize);

    return () => {
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('pointerup', handlePointerUp);
      domElem.removeEventListener('pointerdown', handlePointerDown);
      domElem.removeEventListener('pointermove', handlePointerMove);
      controls.dispose();
      renderer.dispose();
    };
  }, []);

  return (
    <div className="relative w-full h-full min-h-[380px] bg-[#070B14] select-none overflow-hidden">
      {/* Isolated WebGL Canvas Mount */}
      <div ref={mountRef} className="w-full h-full" />

      {/* Top-Right Status & Quick Flip / Real Photo Controls */}
      <div className="absolute top-3 right-3 flex flex-wrap items-center gap-2 text-xs z-10">
        <div className="bg-[#0B1120]/90 border border-slate-800 px-3 py-1.5 rounded-md text-slate-200 flex items-center gap-2 pointer-events-none">
          <span className="text-cyan-400 font-semibold">بوردة المرسِل (TX-01)</span>
          <span className="text-slate-500">·</span>
          <span className="text-amber-400 font-semibold">بوردة المستقبِل (RX-02)</span>
        </div>

        <button
          type="button"
          onClick={() =>
            setBoardViewSide((s) => (s === 'front' ? 'back' : 'front'))
          }
          className="px-3 py-1.5 rounded-md bg-cyan-950/90 hover:bg-cyan-900 border border-cyan-500/50 text-cyan-200 font-semibold transition-colors cursor-pointer"
        >
          {boardViewSide === 'front'
            ? '🔄 اقلب البوردة لظهرها (ESP32 + MAX98357A + 1000µF)'
            : '🔄 اقلب البوردة لوجهها (OLED + السماعة + المايك)'}
        </button>

        <button
          type="button"
          onClick={() => setShowRealPhotoModal((v) => !v)}
          className="px-3 py-1.5 rounded-md bg-slate-900/90 hover:bg-slate-800 border border-slate-700 text-amber-300 font-semibold transition-colors cursor-pointer"
        >
          {showRealPhotoModal ? 'إخفاء صور البوردة الحقيقية' : 'مطابقة صور البوردة والـ Schematic'}
        </button>

        {hoveredLabel && (
          <div className="bg-slate-900/95 border border-cyan-500/40 px-3 py-1.5 rounded-md text-cyan-200 font-medium pointer-events-none">
            {hoveredLabel}
          </div>
        )}
      </div>

      {/* Real Hardware Photos & Schematic Side-by-Side Drawer */}
      {showRealPhotoModal && (
        <div className="absolute inset-x-3 bottom-3 max-h-[82%] overflow-y-auto bg-[#0B1120]/95 border border-slate-700 rounded-xl p-4 shadow-2xl z-20 space-y-3">
          <div className="flex items-center justify-between border-b border-slate-800 pb-2">
            <div>
              <h3 className="text-sm font-bold text-cyan-300">
                صور البوردة الحقيقية ومخطط التوصيل (ESP32 Walkie-Talkie — HAMDY ELMAWAFY)
              </h3>
              <p className="text-xs text-slate-400">
                تم بناء المجسم ثلاثي الأبعاد أعلاه ليطابق وجهي البوردة النحاسية والـ Schematic الفعليين لمشروعك
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowRealPhotoModal(false)}
              className="px-3 py-1 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
            >
              إغلاق
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
            <div className="bg-[#070B14] border border-slate-800 rounded-lg p-2 space-y-1.5">
              <div className="font-bold text-cyan-300">١. وجه البوردة (Front Side)</div>
              <img
                src="/assets/aistudio/WhatsApp_Image_2026-11-21_at_3.43.12_PM_16aa002c.jpeg"
                alt="وجه البوردة الحقيقية: شاشة OLED والسماعة والمايك والأزرار"
                referrerPolicy="no-referrer"
                className="w-full h-40 object-cover rounded border border-slate-800"
              />
              <p className="text-[11px] text-slate-400">
                شاشة OLED (HAMDY ELMAWAFY)، سماعة Mylar، محرك الاهتزاز، 3 أزرار، ومايك INMP441.
              </p>
            </div>

            <div className="bg-[#070B14] border border-slate-800 rounded-lg p-2 space-y-1.5">
              <div className="font-bold text-amber-300">٢. ظهر البوردة (Back Side)</div>
              <img
                src="/assets/aistudio/WhatsApp_Image_2026-11-21_at_3.43.12_PM__1__1de625cd.jpeg"
                alt="ظهر البوردة الحقيقية: ESP32 ومكبر MAX98357A وفلتر LC"
                referrerPolicy="no-referrer"
                className="w-full h-40 object-cover rounded border border-slate-800"
              />
              <p className="text-[11px] text-slate-400">
                ESP-32 38-Pin، مكبر الصوت البنفسجي MAX98357A، مكثف 1000µF 16V، ملف 10mH، وشاحن TP4056.
              </p>
            </div>

            <div className="bg-[#070B14] border border-slate-800 rounded-lg p-2 space-y-1.5">
              <div className="font-bold text-emerald-300">٣. طبقات الـ PCB (Gerber Layout)</div>
              <img
                src="/assets/aistudio/image_e7b79f8d.png"
                alt="مخطط مسارات الـ PCB Gerber"
                referrerPolicy="no-referrer"
                className="w-full h-40 object-cover rounded border border-slate-800"
              />
              <p className="text-[11px] text-slate-400">
                توزيع المسارات النحاسية وأماكن تثبيت المكونات على الوجهين.
              </p>
            </div>

            <div className="bg-[#070B14] border border-slate-800 rounded-lg p-2 space-y-1.5">
              <div className="font-bold text-purple-300">٤. المخطط الهندسي (Schematic)</div>
              <img
                src="/assets/aistudio/image_9c4bc8ab.png"
                alt="Schematic and Power Filtering Analysis"
                referrerPolicy="no-referrer"
                className="w-full h-40 object-cover rounded border border-slate-800"
              />
              <p className="text-[11px] text-slate-400">
                توصيلات I2S المشتركة (D18/D19)، الأزرار (D4/D2/D15)، ودائرة تصفية التغذية LC Filter.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Component Inspection Interactive Overlay Card */}
      {selectedComponent !== 'none' && !showRealPhotoModal && (
        <div className="absolute top-14 right-3 w-88 bg-[#0B1120]/95 border border-slate-700 rounded-lg p-3.5 shadow-xl z-10">
          <div className="flex items-center justify-between border-b border-slate-800 pb-2 mb-2">
            <span className="text-xs font-bold text-cyan-400">
              {selectedComponent === 'mic' && 'ميكروفون INMP441 I2S (أسفل يسار الوجه)'}
              {selectedComponent === 'esp32' && 'معالج ESP-32 WROOM 38-Pin (ظهر البوردة)'}
              {selectedComponent === 'speaker' && 'سماعة الخرج الدائرية Mylar Speaker'}
              {selectedComponent === 'oled' && 'شاشة OLED I2C (HAMDY ELMAWAFY)'}
              {selectedComponent === 'ptt_btn' && 'زر الإرسال KEY1 (Push-to-Talk — BUT_4)'}
              {selectedComponent === 'aux_btns' && 'أزرار التحكم KEY2 (D2) و KEY3 (D15)'}
              {selectedComponent === 'max98357a' && 'مكبر الصوت البنفسجي MAX98357A (HW-792)'}
              {selectedComponent === 'lc_filter' && 'فلتر تنعيم التغذية (10mH + 1000µF 16V)'}
              {selectedComponent === 'tp4056' && 'وحدة شحن البطارية الزرقاء TP4056 (HW-107)'}
              {selectedComponent === 'vibrator' && 'محرك الاهتزاز Coin Vibrator (Q1 2N2222)'}
              {selectedComponent === 'rgb_led' && 'ليد الحالة الذكي WS2812B RGB (D12)'}
            </span>
            <button
              type="button"
              onClick={() => onSelectComponent('none')}
              className="text-xs text-slate-400 hover:text-white px-1.5 py-0.5 rounded bg-slate-800 cursor-pointer"
            >
              إغلاق
            </button>
          </div>

          {selectedComponent === 'mic' && (
            <div className="text-xs text-slate-300 space-y-1.5 leading-relaxed">
              <p>
                ميكروفون <span className="font-mono text-cyan-300">INMP441</span> يعمل بوضع <span className="font-mono text-amber-300">I2S_MODE_STD (32-bit Stereo, 16,000 Hz)</span> على الأرجل:
                <span className="font-mono text-cyan-300" dir="ltr"> BCLK=GPIO18, WS=GPIO19, MIC_DATA=GPIO21</span>.
              </p>
              <p className="text-slate-400">
                يقيس الكود الانحراف المعياري (<span className="font-mono">levelL / levelR</span>) كل 200ms ويرسمه على الشاشة، مع اقتطاع أعلى 16-bit (<span className="font-mono">&gt;&gt; 16</span>) للإرسال بدون تكبير.
              </p>
            </div>
          )}

          {selectedComponent === 'esp32' && (
            <div className="text-xs text-slate-300 space-y-2">
              <p>
                يرسل المعالج حزمة <span className="font-mono text-cyan-300">struct __attribute__((packed)) AudioPacket</span> بحجم <span className="font-mono text-amber-300">212 Bytes</span> (أقل من حد الـ 250 بايت لـ ESP-NOW على القناة <span className="font-mono">CH1</span>):
              </p>
              <div className="grid grid-cols-3 text-[10px] font-mono border border-slate-700 rounded overflow-hidden text-center" dir="ltr">
                <div className="bg-slate-800 p-1.5 border-r border-slate-700">
                  <div className="text-slate-400">magic (4B)</div>
                  <div className="text-yellow-300 font-bold">0x484D4431 ("HMD1")</div>
                </div>
                <div className="bg-slate-800 p-1.5 border-r border-slate-700">
                  <div className="text-slate-400">ver/cnt/seq (8B)</div>
                  <div className="text-cyan-300 font-bold">v1 | 100 | seq++</div>
                </div>
                <div className="bg-cyan-950/60 p-1.5">
                  <div className="text-cyan-300">int16_t pcm[100]</div>
                  <div className="text-white font-bold">200 Bytes (6.25ms)</div>
                </div>
              </div>
              <p className="text-[11px] text-slate-400">
                يستخدم طابور استقبال <span className="font-mono text-cyan-300">FreeRTOS Queue (16 packets)</span> مع التخلص من التأخير الزائد إذا تجاوز 8 حزم.
              </p>
            </div>
          )}

          {selectedComponent === 'max98357a' && (
            <div className="text-xs text-slate-300 space-y-1.5 leading-relaxed">
              <p>
                مكبر الصوت <span className="font-mono text-purple-300">MAX98357A (HW-792)</span> متصل على:
                <span className="font-mono text-cyan-300" dir="ltr"> BCLK=GPIO18, WS=GPIO19, AMP_DATA=GPIO5</span>.
              </p>
              <p className="text-slate-400">
                يطبق الكود معامل كسب رقمي آمن <span className="font-mono text-amber-300">PLAYBACK_GAIN = 0.10f</span> مع سقف <span className="font-mono">±1200</span>، ويضخ أصفاراً مستمرة أثناء الكتم (<span className="font-mono">MUTED</span>) أو الإرسال.
              </p>
            </div>
          )}

          {selectedComponent === 'lc_filter' && (
            <div className="text-xs text-slate-300 space-y-1.5 leading-relaxed">
              <p>
                مرشح تغذية <span className="font-mono text-emerald-300">LC Low-Pass Power Filter</span> يتكون من ملف توريد نحاسي <span className="font-mono text-amber-300">U4 (10mH)</span> ومكثف كيميائي أخضر <span className="font-mono text-emerald-300">U5 (1000µF 16V)</span>.
              </p>
              <p className="text-slate-400">
                يمنع هبوط الجهد ويعزل شوشرة سحب تيار الـ Wi-Fi/ESP-NOW عن مكبر الصوت والمايك.
              </p>
            </div>
          )}

          {selectedComponent === 'tp4056' && (
            <div className="text-xs text-slate-300 space-y-1.5 leading-relaxed">
              <p>
                دائرة شحن وحماية البطارية <span className="font-mono text-cyan-300">TP4056 (U6 / HW-107)</span> على ظهر البوردة، مع مقسم جهد على المخطط (<span className="font-mono">R5/R6 1kΩ</span>).
              </p>
            </div>
          )}

          {selectedComponent === 'speaker' && (
            <div className="text-xs text-slate-300 space-y-2">
              <p>
                سماعة <span className="font-mono text-amber-300">Mylar Speaker</span> في منتصف وجه البوردة. تبدأ في الكود مكتومة (<span className="font-mono">SPEAKER MUTED</span>) ويتم تفعيلها بزر المنتصف <span className="font-mono text-cyan-300">GPIO23</span> أو أمر الـ Serial <span className="font-mono">'m'</span>.
              </p>
              <button
                type="button"
                onClick={onReplayReceivedAudio}
                className="w-full py-1.5 px-3 bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/50 text-amber-300 rounded text-xs font-semibold transition-colors cursor-pointer"
              >
                تشغيل آخر صوت مستقبَل (RX)
              </button>
            </div>
          )}

          {(selectedComponent === 'oled' ||
            selectedComponent === 'ptt_btn' ||
            selectedComponent === 'aux_btns' ||
            selectedComponent === 'vibrator' ||
            selectedComponent === 'rgb_led') && (
            <div className="text-xs text-slate-300 leading-relaxed space-y-1">
              <p>
                • الشاشة <span className="font-mono text-cyan-300">SSD1306 (0x3C)</span> متصلة في الكود على <span className="font-mono" dir="ltr">SDA=GPIO26, SCL=GPIO25</span> وتعرض الـ MAC، القناة <span className="font-mono">CH1</span>، ورسم الـ 120 نقطة للمايك.
              </p>
              <p>
                • زر الإرسال <span className="font-mono text-cyan-300">PTT_PIN = GPIO13</span> (اضغط مطولاً للإرسال)، وزر الكتم الأوسط <span className="font-mono text-amber-300">MUTE_PIN = GPIO23</span> (مع Debounce 30ms).
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
