import { clipboard, contextBridge, ipcRenderer } from 'electron';
import type { CapturePayload } from './platform/types';
import type { ElectronAPI, OcrRequestPayload, OcrResult } from './types';

const api: ElectronAPI = {
  onDisplayCapture: (callback: (payload: CapturePayload) => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: CapturePayload,
    ) => {
      callback(payload);
    };
    ipcRenderer.on('display-capture', handler);
    return () => {
      ipcRenderer.removeListener('display-capture', handler);
    };
  },

  onClearCapture: (callback: () => void) => {
    const handler = () => {
      callback();
    };
    ipcRenderer.on('clear-capture', handler);
    return () => {
      ipcRenderer.removeListener('clear-capture', handler);
    };
  },

  getCurrentCapture: async () => {
    return ipcRenderer.invoke('get-current-capture');
  },

  closeOverlay: () => {
    ipcRenderer.send('close-overlay');
  },

  recognizeText: async (payload: OcrRequestPayload): Promise<OcrResult> => {
    return ipcRenderer.invoke('ocr-recognize', payload);
  },

  copyToClipboard: async (text: string): Promise<boolean> => {
    clipboard.writeText(text);
    return true;
  },
};

contextBridge.exposeInMainWorld('electronAPI', api);
