/**
 * Bridge to the Electron main process (apps/desktop/preload.cjs). `undefined` in browsers,
 * so every desktop-only feature checks `desktop` first.
 */
export interface DesktopOutputStatus {
  spout: { available: boolean; running: boolean; detail?: string };
  stream: { running: boolean; kind?: "srt" | "rtmp"; encoder?: string; detail?: string; fps?: number };
  ddp: { running: boolean; host?: string; pixels?: number };
  ffmpeg: { path: string | null; encoders: string[] };
}

export interface TtsDesktopApi {
  platform: string;
  version: string;
  openExternal(url: string): void;
  outputs: {
    status(): Promise<DesktopOutputStatus>;
    startSpout(opts: { name: string; width: number; height: number }): Promise<DesktopOutputStatus>;
    stopSpout(): Promise<DesktopOutputStatus>;
    startStream(opts: { kind: "srt" | "rtmp"; url: string; width: number; height: number; fps: number; video: "h264" | "rgba"; audio: boolean }): Promise<DesktopOutputStatus>;
    stopStream(): Promise<DesktopOutputStatus>;
    /** One video frame: Annex-B H.264 chunk or raw RGBA (bottom-up). Fire and forget. */
    sendVideo(data: Uint8Array, rgba?: { width: number; height: number }): void;
    /** Interleaved s16le PCM for RTMP. */
    sendAudio(data: Int16Array): void;
    startDdp(opts: { host: string; pixels: number; fps: number }): Promise<DesktopOutputStatus>;
    stopDdp(): Promise<DesktopOutputStatus>;
    sendDdp(rgb: Uint8Array): void;
  };
}

export const desktop: TtsDesktopApi | undefined = (globalThis as { ttsDesktop?: TtsDesktopApi }).ttsDesktop;
