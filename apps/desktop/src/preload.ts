/** Exposes `window.ttsDesktop` (see apps/web/src/desktop.ts for the typed API). */
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("ttsDesktop", {
  platform: process.platform,
  version: process.versions.electron,
  openExternal: (url: string) => ipcRenderer.send("open-external", url),
  outputs: {
    status: () => ipcRenderer.invoke("outputs:status"),
    startSpout: (o: unknown) => ipcRenderer.invoke("outputs:startSpout", o),
    stopSpout: () => ipcRenderer.invoke("outputs:stopSpout"),
    startStream: (o: unknown) => ipcRenderer.invoke("outputs:startStream", o),
    stopStream: () => ipcRenderer.invoke("outputs:stopStream"),
    sendVideo: (data: Uint8Array) => ipcRenderer.send("outputs:video", data),
    sendAudio: (data: Int16Array) => ipcRenderer.send("outputs:audio", new Uint8Array(data.buffer, data.byteOffset, data.byteLength)),
    startDdp: (o: unknown) => ipcRenderer.invoke("outputs:startDdp", o),
    stopDdp: () => ipcRenderer.invoke("outputs:stopDdp"),
    sendDdp: (rgb: Uint8Array) => ipcRenderer.send("outputs:ddp", rgb),
  },
});
