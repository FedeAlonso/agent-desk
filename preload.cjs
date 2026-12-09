const { contextBridge, ipcRenderer, webUtils } = require('electron');
const channels = ['paste-image', 'open-logs', 'create-room', 'room-state', 'room-activities', 'ask-room', 'stop-room', 'preview-room-sync', 'sync-room', 'delete-room', 'set-sidebar-order', 'set-keep-awake', 'open-message-link', 'copy-text', 'session-activities', 'mark-session-read', 'set-auto-approve', 'workspace', 'save-profile', 'delete-profile', 'delete-session', 'pick-repository', 'import-markdown', 'create-session',
  'pick-config-file', 'set-configuration', 'harness-options', 'set-harness-selection', 'harness-action', 'pick-context-folder', 'read-context-folder', 'read-context-instructions', 'session-state', 'integrations', 'send-message', 'share-message', 'resume-message', 'abort', 'reply-permission', 'reply-question', 'update-session'];
contextBridge.exposeInMainWorld('desk', {
  ...Object.fromEntries(channels.map(channel =>
    [channel.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()), (...args) => ipcRenderer.invoke(channel, ...args)])),
  localFilePaths: files => ipcRenderer.invoke('local-file-paths', Array.from(files, file => webUtils.getPathForFile(file))),
  readExtraContextFiles: files => ipcRenderer.invoke('read-extra-context-files', Array.from(files, file => webUtils.getPathForFile(file))),
  readAgentFile: file => ipcRenderer.invoke('read-agent-file', webUtils.getPathForFile(file)),
});
