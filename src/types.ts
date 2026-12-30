export type AnnotationTool =
  | 'select'
  | 'crop'
  | 'arrow'
  | 'blur'
  | 'rect'
  | 'highlighter'
  | 'pen'
  | 'textbox'
  | 'pin'
  | 'eraser';

export type BlurStyleMode = 'gaussian' | 'pixelate';

export type RectShapeKind = 'rect' | 'ellipse' | 'line' | 'triangle' | 'star';

export const DEFAULT_PIN_RADIUS = 23;

export interface AnnotationPoint {
  x: number;
  y: number;
}

export interface TextBoxTextBlock {
  id: string;
  kind: 'text';
  text: string;
}

export interface TextBoxImageBlock {
  id: string;
  kind: 'image';
  dataUrl: string;
  naturalWidth: number;
  naturalHeight: number;
  displayWidth: number;
  displayHeight: number;
  crop?: CropRect;
}

export type TextBoxBlock = TextBoxTextBlock | TextBoxImageBlock;

export interface AnnotationShape {
  id: string;
  type: 'pen' | 'highlighter' | 'rect' | 'textbox' | 'arrow' | 'blur' | 'pin';
  color: string;
  strokeWidth: number;
  scale?: number;
  // Volná kresba (pen / highlighter)
  points?: AnnotationPoint[];
  // Tvar (rect: obdélník / elipsa / čára / trojúhelník / hvězda), textové pole (textbox) a rozmazání (blur)
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  shapeKind?: RectShapeKind;
  fillColor?: string | null;
  fillOpacity?: number;
  lineArrowStart?: boolean;
  lineArrowEnd?: boolean;
  blurRadius?: number;
  blurMode?: BlurStyleMode;
  text?: string;
  blocks?: TextBoxBlock[];
  fontSize?: number;
  // Šipka (arrow) a čára (line) využívá x, y jako začátek a arrowEndX, arrowEndY jako konec
  // Číslovač (pin — kolečko s číslem a volitelným směrovým ukazatelem)
  pinNumber?: number;
  radius?: number;
  arrowEndX?: number;
  arrowEndY?: number;
  noteText?: string;
}

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SavedSnip {
  id: string;
  title: string;
  createdAt: string;
  sourceDataUrl: string;
  previewDataUrl: string;
  width: number;
  height: number;
  shapes: AnnotationShape[];
}

export type AppTab = 'editor' | 'video' | 'sandbox' | 'embed';

export type VideoFpsPreset = 6 | 15 | 30 | 60;

export const VIDEO_FPS_PRESETS: Array<{
  fps: VideoFpsPreset;
  label: string;
  description: string;
  bitrateBps: number;
}> = [
  {
    fps: 6,
    label: 'Ultra-kompaktní',
    description: '6 fps · nejmenší soubor pro e-mail a dlouhé postupy',
    bitrateBps: 900_000,
  },
  {
    fps: 15,
    label: 'Kompaktní',
    description: '15 fps · ideální pro Jira, Teams a hlášení chyb',
    bitrateBps: 1_800_000,
  },
  {
    fps: 30,
    label: 'Standard',
    description: '30 fps · vyvážená kvalita pro návody a ukázky',
    bitrateBps: 3_500_000,
  },
  {
    fps: 60,
    label: 'Plynulé',
    description: '60 fps · maximální plynulost animací a videa',
    bitrateBps: 6_000_000,
  },
];

export type VideoExportFps = 6 | 15 | 30;

export const VIDEO_EXPORT_FPS_PRESETS: Array<{
  fps: VideoExportFps;
  label: string;
  description: string;
  bitrateBps: number;
}> = [
  {
    fps: 6,
    label: 'E-mail',
    description: 'Nejmenší soubor pro e-mail a dlouhé postupy (6 fps + silnější komprese)',
    bitrateBps: 900_000,
  },
  {
    fps: 15,
    label: 'Úsporné',
    description: 'Úspora místa pro Jira, Teams a hlášení chyb (15 fps)',
    bitrateBps: 1_800_000,
  },
  {
    fps: 30,
    label: 'Standard',
    description: 'Plná plynulost a standardní kvalita pro návody a ukázky (30 fps)',
    bitrateBps: 3_500_000,
  },
];

export type VideoAudioMode = 'none' | 'mic' | 'system' | 'both';

export type VideoWebcamCorner = 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';

export type VideoExportFormat = 'mp4' | 'webm' | 'gif';

export interface VideoRecordingSettings {
  fps: VideoFpsPreset;
  audioMode: VideoAudioMode;
  countdownSeconds: 0 | 3 | 5;
  highlightClicks: boolean;
  showKeystrokes: boolean;
  enableWebcamPip: boolean;
  webcamCorner: VideoWebcamCorner;
  enableLiveAnnotations: boolean;
}

export const DEFAULT_VIDEO_RECORDING_SETTINGS: VideoRecordingSettings = {
  fps: 30,
  audioMode: 'both',
  countdownSeconds: 3,
  highlightClicks: false,
  showKeystrokes: false,
  enableWebcamPip: false,
  webcamCorner: 'bottom-right',
  enableLiveAnnotations: true,
};

export interface VideoBlurRegion {
  id: string;
  /** Normalizované souřadnice 0..1 vůči rozměrům videa */
  x: number;
  y: number;
  width: number;
  height: number;
  blurRadius: number;
  mode: BlurStyleMode;
  /** Časové rozpětí v sekundách (výchozí 0 až celá délka videa) */
  startTime: number;
  endTime: number;
  label?: string;
}

export interface RecordedVideoSession {
  id: string;
  title: string;
  createdAt: string;
  source: 'web' | 'desktop';
  videoUrl: string;
  blob?: Blob;
  desktopFilePath?: string;
  mimeType: string;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  sizeBytes: number;
  hasAudio: boolean;
}

export interface DesktopVideoStatus {
  phase: 'idle' | 'countdown' | 'recording' | 'paused' | 'finalizing' | 'error';
  countdownRemaining: number;
  elapsedMs: number;
  fps: number;
  width: number;
  height: number;
  fileSizeBytes: number;
  micEnabled: boolean;
  systemAudioEnabled: boolean;
  highlightClicks: boolean;
  showKeystrokes: boolean;
  enableWebcamPip: boolean;
  webcamCorner: VideoWebcamCorner;
  liveDrawMode: boolean;
  sourceTitle: string;
  captureX: number;
  captureY: number;
  monitorX: number;
  monitorY: number;
  monitorWidth: number;
  monitorHeight: number;
  message?: string | null;
}

export interface DesktopVideoReadyPayload {
  filePath: string;
  streamUrl: string;
  title: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  sizeBytes: number;
  hasAudio: boolean;
}

export interface DesktopVideoInputFxEvent {
  kind: 'click' | 'key';
  x?: number;
  y?: number;
  button?: 'left' | 'right' | 'middle';
  label?: string;
}

export type ExportFormat = 'image/png' | 'image/jpeg';

export type EmbedButtonSize = 'compact' | 'medium' | 'large';

export type CaptureDelaySeconds = 0 | 3 | 5 | 10;

export const CAPTURE_DELAY_OPTIONS: CaptureDelaySeconds[] = [0, 3, 5, 10];

export type EmbedLaunchMode = 'live' | 'editor' | 'both';

export interface EmbedConfig {
  position: 'bottom-right' | 'bottom-left' | 'top-right' | 'custom';
  launchMode: EmbedLaunchMode;
  buttonLabel: string;
  buttonSize: EmbedButtonSize;
  shortcut: string;
  accentColor: string;
  captureDelay: CaptureDelaySeconds;
  showLiveButton: boolean;
  saveEnabled: boolean;
  saveLabel: string;
}

export interface HostSavePayload {
  requestId: string;
  imageDataUrl: string;
  mimeType: 'image/png';
  width: number;
  height: number;
  pageUrl: string;
  pageTitle: string;
  note: string;
  capturedAt: string;
}

export interface HostSaveResult {
  requestId: string;
  ok: boolean;
  error?: string;
}
