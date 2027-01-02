import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import type { AppInfoApi } from '@shared/types/app'
import type { AuthVaultApi } from '@shared/types/auth'
import type { LogApi, LogLevel } from '@shared/types/log'
import type { CacheFileInfo, LocalStoreApi } from '@shared/types/storage'
import type { AppPreferences, AutoStartState, SystemApi } from '@shared/types/system'
import type { MediaApi, MediaCacheStats, PrefetchProgress } from '@shared/types/media'
import type {
  PracticeActionResult,
  PracticeAdvancedPatch,
  PracticeApi,
  PracticeOverlayState,
  PracticeOverlayUpdate,
  PracticeState
} from '@shared/types/practice'
import type { ThemeApi, ThemeMode, ThemeState } from '@shared/types/theme'
import type { UpdateState, UpdaterApi } from '@shared/types/update'
import type { WindowControls } from '@shared/types/window'

// 自定义 API：渲染进程只能通过这里访问主进程能力，不直接碰 Node
const api: {
  theme: ThemeApi
  windowControls: WindowControls
  auth: AuthVaultApi
  store: LocalStoreApi
  app: AppInfoApi
  log: LogApi
  system: SystemApi
  media: MediaApi
  updater: UpdaterApi
  practice: PracticeApi
} = {
  app: {
    info: () => ipcRenderer.invoke('app:info')
  },
  practice: {
    state: (): Promise<PracticeState> => ipcRenderer.invoke('practice:get-state'),
    start: (): Promise<PracticeState> => ipcRenderer.invoke('practice:start'),
    stop: (): Promise<PracticeState> => ipcRenderer.invoke('practice:stop'),
    undo: (): Promise<void> => ipcRenderer.invoke('practice:undo'),
    redo: (): Promise<void> => ipcRenderer.invoke('practice:redo'),
    reset: (): Promise<void> => ipcRenderer.invoke('practice:reset'),
    setRule: (enabled: boolean): Promise<PracticeState> =>
      ipcRenderer.invoke('practice:set-rule', enabled),
    embedRect: (x: number, y: number, width: number, height: number): void =>
      ipcRenderer.send('practice:embed-rect', x, y, width, height),
    openGameSettings: (): Promise<void> => ipcRenderer.invoke('practice:game-settings'),
    toggleGameSize: (): Promise<void> => ipcRenderer.invoke('practice:toggle-size'),
    requestStop: (): Promise<void> => ipcRenderer.invoke('practice:request-stop'),
    setAdvanced: (patch: PracticeAdvancedPatch): Promise<PracticeState> =>
      ipcRenderer.invoke('practice:advanced-set', patch),
    clearTrajectories: (): Promise<PracticeState> =>
      ipcRenderer.invoke('practice:clear-trajectories'),
    clearDots: (): Promise<PracticeState> => ipcRenderer.invoke('practice:clear-dots'),
    clearLines: (): Promise<PracticeState> => ipcRenderer.invoke('practice:clear-lines'),
    loadLayout: (id: string): Promise<PracticeActionResult> =>
      ipcRenderer.invoke('practice:layout-load', id),
    saveLayout: (name: string): Promise<PracticeActionResult> =>
      ipcRenderer.invoke('practice:layout-save', name),
    renameLayout: (id: string, name: string): Promise<PracticeActionResult> =>
      ipcRenderer.invoke('practice:layout-rename', id, name),
    deleteLayout: (id: string): Promise<PracticeActionResult> =>
      ipcRenderer.invoke('practice:layout-delete', id),
    setAngleHotkey: (accelerator: string): Promise<PracticeActionResult> =>
      ipcRenderer.invoke('practice:angle-hotkey', accelerator),
    overlayState: (): Promise<PracticeOverlayState> => ipcRenderer.invoke('practice:overlay-state'),
    onOverlay: (callback: (update: PracticeOverlayUpdate) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, update: PracticeOverlayUpdate): void =>
        callback(update)
      ipcRenderer.on('practice:overlay', handler)
      return () => ipcRenderer.removeListener('practice:overlay', handler)
    },
    onState: (callback: (state: PracticeState) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, state: PracticeState): void =>
        callback(state)
      ipcRenderer.on('practice:state', handler)
      return () => ipcRenderer.removeListener('practice:state', handler)
    }
  },
  system: {
    prefs: (): Promise<AppPreferences> => ipcRenderer.invoke('prefs:get'),
    setPrefs: (patch: Partial<AppPreferences>): Promise<AppPreferences> =>
      ipcRenderer.invoke('prefs:set', patch),
    /** 托盘菜单「打开设置」：主进程推路由，渲染层跟着跳 */
    onNavigate: (callback: (path: string) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, path: string): void => callback(path)
      ipcRenderer.on('app:navigate', handler)
      return () => ipcRenderer.removeListener('app:navigate', handler)
    },
    autostart: {
      get: (): Promise<AutoStartState> => ipcRenderer.invoke('autostart:get'),
      set: (enabled: boolean): Promise<AutoStartState> =>
        ipcRenderer.invoke('autostart:set', enabled)
    },
    /** 真退出（强制更新弹窗用）：绕过"关闭窗口 = 缩到托盘"的拦截 */
    quit: (): Promise<void> => ipcRenderer.invoke('app:quit')
  },
  media: {
    stats: (): Promise<MediaCacheStats> => ipcRenderer.invoke('media:stats'),
    prefetch: (paths: string[]) => ipcRenderer.invoke('media:prefetch', paths),
    cancelPrefetch: (): Promise<void> => ipcRenderer.invoke('media:prefetch-cancel'),
    clear: (): Promise<MediaCacheStats> => ipcRenderer.invoke('media:clear'),
    onProgress: (callback: (progress: PrefetchProgress) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, progress: PrefetchProgress): void =>
        callback(progress)
      ipcRenderer.on('media:prefetch-progress', handler)
      return () => ipcRenderer.removeListener('media:prefetch-progress', handler)
    }
  },
  log: {
    // 用 send 不用 invoke：日志是"记一笔就走"，不该让业务等回执
    write: (level: LogLevel, scope: string, message: string, detail?: string): void =>
      ipcRenderer.send('log:write', level, scope, message, detail),
    path: (): Promise<string> => ipcRenderer.invoke('log:path'),
    open: (): Promise<void> => ipcRenderer.invoke('log:open')
  },
  updater: {
    state: (): Promise<UpdateState> => ipcRenderer.invoke('updater:state'),
    check: (): Promise<UpdateState> => ipcRenderer.invoke('updater:check'),
    download: (): Promise<UpdateState> => ipcRenderer.invoke('updater:download'),
    cancel: (): Promise<UpdateState> => ipcRenderer.invoke('updater:cancel'),
    install: (): Promise<void> => ipcRenderer.invoke('updater:install'),
    /** 主进程推状态快照，渲染层只负责画 */
    onState: (callback: (state: UpdateState) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, state: UpdateState): void =>
        callback(state)
      ipcRenderer.on('updater:state', handler)
      return () => ipcRenderer.removeListener('updater:state', handler)
    }
  },
  theme: {
    get: (): Promise<ThemeState> => ipcRenderer.invoke('theme:get'),
    set: (mode: ThemeMode): Promise<ThemeState> => ipcRenderer.invoke('theme:set', mode),
    onChanged: (callback: (state: ThemeState) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, state: ThemeState): void =>
        callback(state)
      ipcRenderer.on('theme:changed', handler)
      return () => ipcRenderer.removeListener('theme:changed', handler)
    }
  },
  auth: {
    get: (key: string): Promise<string | null> => ipcRenderer.invoke('auth:get', key),
    set: (key: string, value: string): Promise<void> => ipcRenderer.invoke('auth:set', key, value),
    remove: (key: string): Promise<void> => ipcRenderer.invoke('auth:remove', key),
    clear: (): Promise<void> => ipcRenderer.invoke('auth:clear'),
    isEncryptionAvailable: (): Promise<boolean> => ipcRenderer.invoke('auth:encryption-available')
  },
  store: {
    read: (name: string): Promise<string | null> => ipcRenderer.invoke('store:read', name),
    write: (name: string, content: string): Promise<void> =>
      ipcRenderer.invoke('store:write', name, content),
    remove: (name: string): Promise<void> => ipcRenderer.invoke('store:remove', name),
    stat: (name: string): Promise<CacheFileInfo | null> => ipcRenderer.invoke('store:stat', name)
  },
  windowControls: {
    minimize: (): void => ipcRenderer.send('window:minimize'),
    toggleMaximize: (): void => ipcRenderer.send('window:toggle-maximize'),
    close: (): void => ipcRenderer.send('window:close'),
    isMaximized: (): Promise<boolean> => ipcRenderer.invoke('window:is-maximized'),
    onMaximizeChanged: (callback: (maximized: boolean) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, maximized: boolean): void =>
        callback(maximized)
      ipcRenderer.on('window:maximize-changed', handler)
      return () => ipcRenderer.removeListener('window:maximize-changed', handler)
    }
  }
}

// Use `contextBridge` APIs to expose Electron APIs to
// renderer only if context isolation is enabled, otherwise
// just add to the DOM global.
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = electronAPI
  // @ts-ignore (define in dts)
  window.api = api
}
