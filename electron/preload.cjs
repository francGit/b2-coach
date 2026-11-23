// único puente de la página con Electron: elegir una carpeta para la copia en la nube
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("b2", { pickFolder: () => ipcRenderer.invoke("pick-folder") });
