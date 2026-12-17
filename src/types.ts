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

export type AppTab = 'editor' | 'sandbox' | 'embed';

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
