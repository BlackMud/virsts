import { app, BrowserWindow, ipcMain, dialog } from "electron";
import path from "node:path";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Force discrete GPU (NVIDIA/AMD) on laptops and enable WebGPU features
app.commandLine.appendSwitch("force_high_performance_gpu");

// 注册原生“打开 .glb 模型”对话框与二进制读取通道
ipcMain.handle("open-glb-dialog", async () => {
  const result = await dialog.showOpenDialog({
    title: "选择 3D 模型文件 (.glb)",
    properties: ["openFile"],
    filters: [{ name: "glTF Binary Model", extensions: ["glb"] }],
  });

  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }

  const filePath = result.filePaths.at(0);
  if (!filePath) return null;

  const nodeBuffer = await fs.readFile(filePath);
  // 提取干净独立的 ArrayBuffer 传回渲染进程
  const arrayBuffer = nodeBuffer.buffer.slice(
    nodeBuffer.byteOffset,
    nodeBuffer.byteOffset + nodeBuffer.byteLength,
  );
  return {
    fileName: path.basename(filePath),
    buffer: arrayBuffer,
  };

  //   const nodeBuffer = await fs.readFile(filePath);
  //   return {
  //     fileName: path.basename(filePath),
  //     data: new Uint8Array(nodeBuffer),
  //   };
});

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    backgroundColor: "#141923",
    webPreferences: {
      preload: path.join(__dirname, "preload.mjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    win.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    win.loadFile(path.join(__dirname, "../dist/index.html"));
  }
}

app.whenReady().then(createWindow);

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
