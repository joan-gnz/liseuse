const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  edition: ipcRenderer.sendSync('app:edition'), // 'perso' (in-app Claude) or 'partagee' (the student's own Claude)
  getState: () => ipcRenderer.invoke('state:get'),
  setState: (patch) => ipcRenderer.invoke('state:set', patch),
  pickFolder: () => ipcRenderer.invoke('dialog:folder'),
  pickFile: () => ipcRenderer.invoke('dialog:file'),
  listPdfs: (dir) => ipcRenderer.invoke('fs:list', dir),
  readFile: (file) => ipcRenderer.invoke('fs:read', file),
  resolvePath: (from, rel) => ipcRenderer.invoke('fs:resolve', from, rel),
  reveal: (file) => ipcRenderer.invoke('fs:reveal', file),
  setTheme: (theme) => ipcRenderer.invoke('win:theme', theme),
  toggleFullScreen: () => ipcRenderer.invoke('win:fullscreen'),
  agent: {
    setWorkspace: (dir) => ipcRenderer.invoke('agent:workspace', dir),
    setCurrent: (cur) => ipcRenderer.invoke('agent:current', cur),
    reset: () => ipcRenderer.invoke('agent:reset'),
    stop: () => ipcRenderer.invoke('agent:stop'),
    ask: (msg, sel, conv) => ipcRenderer.invoke('agent:ask', msg, sel, conv),
    onEvent: (fn) => ipcRenderer.on('agent:event', (_e, ev) => fn(ev)),
  },
  onShowPage: (fn) => ipcRenderer.on('show-page', (_e, t) => fn(t)),
  loadConvs: (pdf) => ipcRenderer.invoke('conv:load', pdf),
  saveConvs: (pdf, data) => ipcRenderer.invoke('conv:save', pdf, data),
  cdp: {
    login: (login, password) => ipcRenderer.invoke('cdp:login', login, password),
    sync: () => ipcRenderer.invoke('cdp:sync'),
    onStatus: (fn) => ipcRenderer.on('cdp:status', (_e, s) => fn(s)),
  },
  onConvsChanged: (fn) => ipcRenderer.on('conv:changed', () => fn()),
  items: (pdf) => ipcRenderer.invoke('pdf:items', pdf),
  demos: (pdf) => ipcRenderer.invoke('demos:load', pdf),
  onDemosChanged: (fn) => ipcRenderer.on('demos:changed', (_e, name) => fn(name)),
  tocOutline: (pdf) => ipcRenderer.invoke('pdf:toc', pdf),
  onReaderAction: (fn) => ipcRenderer.on('reader:action', (_e, a) => fn(a)),
  claude: {
    status: () => ipcRenderer.invoke('claude:status'),
    connect: (target) => ipcRenderer.invoke('claude:connect', target),
    ask: (prompt) => ipcRenderer.invoke('claude:ask', prompt),
  },
});
