import { contextBridge, ipcRenderer } from "electron";

export interface LoadedGLBFile {
  fileName: string;
  buffer: ArrayBuffer;
}

contextBridge.exposeInMainWorld("electronAPI", {
  openGLBFile: (): Promise<LoadedGLBFile | null> =>
    ipcRenderer.invoke("open-glb-dialog"),
});
