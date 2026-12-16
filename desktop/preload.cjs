// Exposes a small, fixed API to the dashboard UI. Only the dashboard page gets this preload;
// browser tabs and assistant sites run sandboxed without it.
const { contextBridge, ipcRenderer } = require("electron");

const on = (channel, fn) => {
  const handler = (_e, payload) => fn(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld("desktop", {
  setSlot: (name, rect) => ipcRenderer.send("slot", name, rect),
  setOverlay: (left) => ipcRenderer.send("overlay", left),
  tabs: {
    list: () => ipcRenderer.invoke("tabs:list"),
    create: (url) => ipcRenderer.invoke("tabs:new", url),
    select: (id) => ipcRenderer.invoke("tabs:select", id),
    close: (id) => ipcRenderer.invoke("tabs:close", id),
    move: (id, to) => ipcRenderer.invoke("tabs:move", id, to),
    reopen: () => ipcRenderer.invoke("tabs:reopen"),
  },
  handshake: { capture: (url) => ipcRenderer.invoke("handshake:capture", url), lookup: (ids, query) => ipcRenderer.invoke("handshake:lookup", ids, query) },
  nav: (action, url) => ipcRenderer.invoke("nav", action, url),
  open: (url) => ipcRenderer.invoke("open", url),
  assistant: {
    setProvider: (provider) => ipcRenderer.invoke("assistant:provider", provider),
    compose: (text, provider) => ipcRenderer.invoke("assistant:compose", text, provider),
    home: (provider) => ipcRenderer.invoke("assistant:home", provider),
  },
  capture: {
    shot: () => ipcRenderer.invoke("capture:shot"),
    copy: (dataUrl) => ipcRenderer.invoke("capture:copy", dataUrl),
    page: () => ipcRenderer.invoke("capture:page"),
    text: (template, provider) => ipcRenderer.invoke("capture:text", template, provider),
  },
  files: {
    drag: (path) => ipcRenderer.send("files:drag", path),
  },
  apply: {
    open: (id) => ipcRenderer.invoke("apply:open", id),
    autofill: () => ipcRenderer.invoke("apply:autofill"),
    close: (id) => ipcRenderer.invoke("apply:close", id),
  },
  on: (channel, fn) => {
    const allowed = ["tabs", "go-workspace", "focus-url", "assistant-open", "assistant-toggle", "capture-region", "capture-page", "capture-text", "apply-progress", "autofill", "sidebar-toggle"];
    if (!allowed.includes(channel)) throw new Error(`unknown channel ${channel}`);
    return on(channel, fn);
  },
});
