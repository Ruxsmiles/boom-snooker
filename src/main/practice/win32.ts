/**
 * Win32 绑定（koffi FFI）
 *
 * 只声明练习模式用得到的那些 API。约定：
 *   - 句柄/指针一律声明成 `uintptr` / `intptr`（koffi 把它们映射成 JS number，null=0）
 *   - 结构体用 koffi.struct 声明，`_Out_` 参数直接传 `{}` 对象，`_Out_ 基本类型*` 传单元素数组
 *   - 字符串输出用 Buffer（UTF-16LE），调用完 decodeUtf16 截到第一个 \0
 */
import koffi from 'koffi'

const user32 = koffi.load('user32.dll')
const kernel32 = koffi.load('kernel32.dll')
const gdi32 = koffi.load('gdi32.dll')

/* ────────────────────────── 结构体 ────────────────────────── */

export interface Rect {
  left: number
  top: number
  right: number
  bottom: number
}
export const RECT = koffi.struct('RECT', {
  left: 'int32_t',
  top: 'int32_t',
  right: 'int32_t',
  bottom: 'int32_t'
})

export interface Point {
  x: number
  y: number
}
const POINT = koffi.struct('POINT', { x: 'int32_t', y: 'int32_t' })

interface MsllHookStruct {
  pt: Point
  mouseData: number
  flags: number
  time: number
  dwExtraInfo: number
}
const MSLLHOOKSTRUCT = koffi.struct('MSLLHOOKSTRUCT', {
  pt: POINT,
  mouseData: 'uint32_t',
  flags: 'uint32_t',
  time: 'uint32_t',
  dwExtraInfo: 'uintptr'
})

export interface KbdllHookStruct {
  vkCode: number
  scanCode: number
  flags: number
  time: number
  dwExtraInfo: number
}
const KBDLLHOOKSTRUCT = koffi.struct('KBDLLHOOKSTRUCT', {
  vkCode: 'uint32_t',
  scanCode: 'uint32_t',
  flags: 'uint32_t',
  time: 'uint32_t',
  dwExtraInfo: 'uintptr'
})

export interface ProcessEntry {
  dwSize: number
  cntUsage: number
  th32ProcessID: number
  th32DefaultHeapID: number
  th32ModuleID: number
  cntThreads: number
  th32ParentProcessID: number
  pcPriClassBase: number
  dwFlags: number
  szExeFile: string
}
const PROCESSENTRY32W = koffi.struct('PROCESSENTRY32W', {
  dwSize: 'uint32_t',
  cntUsage: 'uint32_t',
  th32ProcessID: 'uint32_t',
  th32DefaultHeapID: 'uintptr',
  th32ModuleID: 'uint32_t',
  cntThreads: 'uint32_t',
  th32ParentProcessID: 'uint32_t',
  pcPriClassBase: 'int32_t',
  dwFlags: 'uint32_t',
  szExeFile: koffi.array('char16_t', 260)
})

interface ModuleEntry {
  dwSize: number
  th32ModuleID: number
  th32ProcessID: number
  GlblcntUsage: number
  ProccntUsage: number
  modBaseAddr: number
  modBaseSize: number
  hModule: number
  szModule: string
  szExePath: string
}
const MODULEENTRY32W = koffi.struct('MODULEENTRY32W', {
  dwSize: 'uint32_t',
  th32ModuleID: 'uint32_t',
  th32ProcessID: 'uint32_t',
  GlblcntUsage: 'uint32_t',
  ProccntUsage: 'uint32_t',
  modBaseAddr: 'uintptr',
  modBaseSize: 'uint32_t',
  hModule: 'uintptr',
  szModule: koffi.array('char16_t', 256),
  szExePath: koffi.array('char16_t', 260)
})

/* ────────────────────────── 回调原型 ────────────────────────── */

const EnumWindowsProc = koffi.proto('bool __stdcall EnumWindowsProc(uintptr hwnd, intptr lParam)')
// lParam 声明成 void* → koffi 回调里给的是 BigInt 指针，直接 koffi.decode 成 MSLLHOOKSTRUCT
const HookProc = koffi.proto('intptr __stdcall HookProc(int nCode, uintptr wParam, void *lParam)')

/* ────────────────────────── kernel32 ────────────────────────── */

const OpenProcessFn = kernel32.func(
  'uintptr __stdcall OpenProcess(uint32_t access, bool inherit, uint32_t pid)'
)
const CloseHandleFn = kernel32.func('bool __stdcall CloseHandle(uintptr h)')
const ReadProcessMemoryFn = kernel32.func(
  'bool __stdcall ReadProcessMemory(uintptr h, uintptr addr, void *buf, uintptr size, _Out_ uintptr *nread)'
)
const WriteProcessMemoryFn = kernel32.func(
  'bool __stdcall WriteProcessMemory(uintptr h, uintptr addr, void *buf, uintptr size, _Out_ uintptr *nwritten)'
)
const CreateToolhelp32SnapshotFn = kernel32.func(
  'uintptr __stdcall CreateToolhelp32Snapshot(uint32_t flags, uint32_t pid)'
)
const Process32FirstWFn = kernel32.func(
  'bool __stdcall Process32FirstW(uintptr snap, _Inout_ PROCESSENTRY32W *pe)'
)
const Process32NextWFn = kernel32.func(
  'bool __stdcall Process32NextW(uintptr snap, _Inout_ PROCESSENTRY32W *pe)'
)
const Module32FirstWFn = kernel32.func(
  'bool __stdcall Module32FirstW(uintptr snap, _Inout_ MODULEENTRY32W *me)'
)
const Module32NextWFn = kernel32.func(
  'bool __stdcall Module32NextW(uintptr snap, _Inout_ MODULEENTRY32W *me)'
)
const WaitForSingleObjectFn = kernel32.func(
  'uint32_t __stdcall WaitForSingleObject(uintptr h, uint32_t ms)'
)
const GetModuleHandleWFn = kernel32.func('uintptr __stdcall GetModuleHandleW(str16 name)')
const GetCurrentThreadIdFn = kernel32.func('uint32_t __stdcall GetCurrentThreadId()')
const TerminateProcessFn = kernel32.func(
  'bool __stdcall TerminateProcess(uintptr h, uint32_t code)'
)

/* ────────────────────────── user32 ────────────────────────── */

const EnumWindowsFn = user32.func('bool __stdcall EnumWindows(EnumWindowsProc *cb, intptr lParam)')
const EnumChildWindowsFn = user32.func(
  'bool __stdcall EnumChildWindows(uintptr hwnd, EnumWindowsProc *cb, intptr lParam)'
)
const GetWindowThreadProcessIdFn = user32.func(
  'uint32_t __stdcall GetWindowThreadProcessId(uintptr hwnd, _Out_ uint32_t *pid)'
)
const IsWindowVisibleFn = user32.func('bool __stdcall IsWindowVisible(uintptr hwnd)')
const IsWindowFn = user32.func('bool __stdcall IsWindow(uintptr hwnd)')
const GetClassNameWFn = user32.func('int __stdcall GetClassNameW(uintptr hwnd, void *buf, int max)')
const GetWindowTextWFn = user32.func(
  'int __stdcall GetWindowTextW(uintptr hwnd, void *buf, int max)'
)
const GetClientRectFn = user32.func('bool __stdcall GetClientRect(uintptr hwnd, _Out_ RECT *r)')
const GetWindowRectFn = user32.func('bool __stdcall GetWindowRect(uintptr hwnd, _Out_ RECT *r)')
const GetParentFn = user32.func('uintptr __stdcall GetParent(uintptr hwnd)')
const GetAncestorFn = user32.func('uintptr __stdcall GetAncestor(uintptr hwnd, uint32_t flags)')
const GetWindowFn = user32.func('uintptr __stdcall GetWindow(uintptr hwnd, uint32_t cmd)')
const IsIconicFn = user32.func('bool __stdcall IsIconic(uintptr hwnd)')
const SetWindowRgnFn = user32.func(
  'int __stdcall SetWindowRgn(uintptr hwnd, uintptr hrgn, bool redraw)'
)
const CreateRectRgnFn = gdi32.func(
  'uintptr __stdcall CreateRectRgn(int x1, int y1, int x2, int y2)'
)
const DeleteObjectFn = gdi32.func('bool __stdcall DeleteObject(uintptr obj)')
const ClientToScreenFn = user32.func(
  'bool __stdcall ClientToScreen(uintptr hwnd, _Inout_ POINT *pt)'
)
const GetWindowLongPtrWFn = user32.func('intptr __stdcall GetWindowLongPtrW(uintptr hwnd, int idx)')
const SetWindowLongPtrWFn = user32.func(
  'intptr __stdcall SetWindowLongPtrW(uintptr hwnd, int idx, intptr value)'
)
const SetParentFn = user32.func('uintptr __stdcall SetParent(uintptr child, uintptr parent)')
const SetWindowPosFn = user32.func(
  'bool __stdcall SetWindowPos(uintptr hwnd, uintptr after, int x, int y, int cx, int cy, uint32_t flags)'
)
const ShowWindowFn = user32.func('bool __stdcall ShowWindow(uintptr hwnd, int cmd)')
const SetForegroundWindowFn = user32.func('bool __stdcall SetForegroundWindow(uintptr hwnd)')
const GetForegroundWindowFn = user32.func('uintptr __stdcall GetForegroundWindow()')
const AttachThreadInputFn = user32.func(
  'bool __stdcall AttachThreadInput(uint32_t a, uint32_t b, bool attach)'
)
const SetFocusFn = user32.func('uintptr __stdcall SetFocus(uintptr hwnd)')
const SendMessageWFn = user32.func(
  'intptr __stdcall SendMessageW(uintptr hwnd, uint32_t msg, uintptr wParam, intptr lParam)'
)
const PostMessageWFn = user32.func(
  'bool __stdcall PostMessageW(uintptr hwnd, uint32_t msg, uintptr wParam, intptr lParam)'
)
const GetDlgCtrlIDFn = user32.func('int __stdcall GetDlgCtrlID(uintptr hwnd)')
const GetCursorPosFn = user32.func('bool __stdcall GetCursorPos(_Out_ POINT *p)')
const SetWindowsHookExWFn = user32.func(
  'uintptr __stdcall SetWindowsHookExW(int idHook, HookProc *fn, uintptr hmod, uint32_t tid)'
)
const UnhookWindowsHookExFn = user32.func('bool __stdcall UnhookWindowsHookEx(uintptr hhk)')
const CallNextHookExFn = user32.func(
  'intptr __stdcall CallNextHookEx(uintptr hhk, int nCode, uintptr wParam, void *lParam)'
)

/* ────────────────────────── 常量 ────────────────────────── */

export const PROCESS_VM_READ = 0x0010
export const PROCESS_VM_WRITE = 0x0020
export const PROCESS_VM_OPERATION = 0x0008
export const PROCESS_QUERY_INFORMATION = 0x0400
export const SYNCHRONIZE = 0x00100000
export const TH32CS_SNAPPROCESS = 0x00000002
export const TH32CS_SNAPMODULE = 0x00000008
export const TH32CS_SNAPMODULE32 = 0x00000010
export const WAIT_TIMEOUT = 0x00000102

export const WM_COMMAND = 0x0111
export const WM_GETTEXT = 0x000d
export const WM_CLOSE = 0x0010
export const CBN_SELCHANGE = 1
export const CB_SETCURSEL = 0x014e
export const CB_GETCOUNT = 0x0146
export const BM_CLICK = 0x00f5

export const GWL_STYLE = -16
export const GWL_EXSTYLE = -20
/** SetWindowLongPtr 的 owner 句柄下标（给顶层窗口设置 owner 用，不改父子关系） */
export const GWLP_HWNDPARENT = -8
export const GW_OWNER = 4
export const GA_ROOT = 2

export const WS_POPUP = 0x80000000
export const WS_CAPTION = 0x00c00000
export const WS_THICKFRAME = 0x00040000
export const WS_SYSMENU = 0x00080000
export const WS_MINIMIZEBOX = 0x00020000
export const WS_MAXIMIZEBOX = 0x00010000
export const WS_BORDER = 0x00800000
export const WS_DLGFRAME = 0x00400000
export const WS_CHILD = 0x40000000
export const WS_VISIBLE = 0x10000000
export const WS_CLIPCHILDREN = 0x02000000
export const WS_CLIPSIBLINGS = 0x04000000
export const WS_EX_APPWINDOW = 0x00040000
export const WS_EX_WINDOWEDGE = 0x00000100
export const WS_EX_CLIENTEDGE = 0x00000200
export const WS_EX_DLGMODALFRAME = 0x00000001
export const WS_EX_TOPMOST = 0x00000008
/** 工具窗口：不出现在任务栏、不进 Alt+Tab */
export const WS_EX_TOOLWINDOW = 0x00000080

export const SWP_NOSIZE = 0x0001
export const SWP_NOMOVE = 0x0002
export const SWP_NOZORDER = 0x0004
export const SWP_NOACTIVATE = 0x0010
export const SWP_FRAMECHANGED = 0x0020
export const SWP_SHOWWINDOW = 0x0040

export const SW_SHOW = 5
export const SW_HIDE = 0
export const SW_SHOWNOACTIVATE = 4

export const WH_MOUSE_LL = 14
export const WH_KEYBOARD_LL = 13
export const WM_KEYDOWN = 0x0100
export const WM_KEYUP = 0x0101
export const WM_SYSKEYDOWN = 0x0104
export const WM_SYSKEYUP = 0x0105
export const VK_ESCAPE = 0x1b
export const WM_MOUSEMOVE = 0x0200
export const WM_LBUTTONDOWN = 0x0201
export const WM_LBUTTONUP = 0x0202
export const WM_RBUTTONDOWN = 0x0204
export const WM_RBUTTONUP = 0x0205
export const WM_MOUSEWHEEL = 0x020a

/* ────────────────────────── 封装函数 ────────────────────────── */

function decodeUtf16(buffer: Buffer): string {
  let end = 0
  while (end + 1 < buffer.length) {
    if (buffer.readUInt16LE(end) === 0) break
    end += 2
  }
  return buffer.toString('utf16le', 0, end)
}

export function openProcess(access: number, pid: number): number {
  return OpenProcessFn(access, false, pid)
}

export function closeHandle(handle: number): void {
  if (handle) CloseHandleFn(handle)
}

export function readProcessMemory(
  handle: number,
  address: number,
  buffer: Buffer,
  size: number
): boolean {
  const nread = [0]
  const ok = ReadProcessMemoryFn(handle, address, buffer, size, nread)
  return Boolean(ok) && nread[0] === size
}

export function writeProcessMemory(
  handle: number,
  address: number,
  buffer: Buffer,
  size: number
): boolean {
  const nwritten = [0]
  const ok = WriteProcessMemoryFn(handle, address, buffer, size, nwritten)
  return Boolean(ok) && nwritten[0] === size
}

export function listProcesses(): ProcessEntry[] {
  const snap = CreateToolhelp32SnapshotFn(TH32CS_SNAPPROCESS, 0)
  if (!snap || snap === 0xffffffff) return []
  const result: ProcessEntry[] = []
  try {
    const entry: ProcessEntry = { dwSize: koffi.sizeof(PROCESSENTRY32W) } as ProcessEntry
    let ok = Process32FirstWFn(snap, entry)
    while (ok) {
      result.push({ ...entry })
      entry.dwSize = koffi.sizeof(PROCESSENTRY32W)
      ok = Process32NextWFn(snap, entry)
    }
  } finally {
    CloseHandleFn(snap)
  }
  return result
}

export function findPids(exeName: string): number[] {
  const target = exeName.toLowerCase()
  return listProcesses()
    .filter((p) => p.szExeFile.toLowerCase() === target)
    .map((p) => p.th32ProcessID)
}

export function findModuleBase(pid: number, moduleName: string): number {
  const snap = CreateToolhelp32SnapshotFn(TH32CS_SNAPMODULE | TH32CS_SNAPMODULE32, pid)
  if (!snap || snap === 0xffffffff) return 0
  const target = moduleName.toLowerCase()
  try {
    const entry: ModuleEntry = { dwSize: koffi.sizeof(MODULEENTRY32W) } as ModuleEntry
    let ok = Module32FirstWFn(snap, entry)
    while (ok) {
      if (entry.szModule.toLowerCase() === target) return entry.modBaseAddr
      entry.dwSize = koffi.sizeof(MODULEENTRY32W)
      ok = Module32NextWFn(snap, entry)
    }
  } finally {
    CloseHandleFn(snap)
  }
  return 0
}

export function waitForSingleObject(handle: number, timeoutMs: number): number {
  return WaitForSingleObjectFn(handle, timeoutMs)
}

export function getModuleHandle(): number {
  return GetModuleHandleWFn(null as unknown as string)
}

export function getCurrentThreadId(): number {
  return GetCurrentThreadIdFn()
}

export function terminateProcess(pid: number): boolean {
  const h = OpenProcessFn(PROCESS_QUERY_INFORMATION | PROCESS_VM_OPERATION, false, pid)
  if (!h) return false
  try {
    return Boolean(TerminateProcessFn(h, 1))
  } finally {
    CloseHandleFn(h)
  }
}

/* ────────────────────────── 窗口相关 ────────────────────────── */

export function enumWindows(callback: (hwnd: number) => boolean): void {
  EnumWindowsFn((hwnd: number) => callback(hwnd), 0)
}

export function enumChildWindows(parent: number, callback: (hwnd: number) => boolean): void {
  EnumChildWindowsFn(parent, (hwnd: number) => callback(hwnd), 0)
}

export function getWindowPid(hwnd: number): number {
  const out = [0]
  GetWindowThreadProcessIdFn(hwnd, out)
  return out[0]
}

export function getWindowThreadId(hwnd: number): number {
  const out = [0]
  return GetWindowThreadProcessIdFn(hwnd, out)
}

export function isWindowVisible(hwnd: number): boolean {
  return Boolean(IsWindowVisibleFn(hwnd))
}

export function isWindow(hwnd: number): boolean {
  return Boolean(IsWindowFn(hwnd))
}

export function getClassName(hwnd: number): string {
  const buf = Buffer.alloc(512)
  GetClassNameWFn(hwnd, buf, 256)
  return decodeUtf16(buf)
}

export function getWindowText(hwnd: number): string {
  const buf = Buffer.alloc(1024)
  GetWindowTextWFn(hwnd, buf, 512)
  return decodeUtf16(buf)
}

/** 跨进程读取子控件文字（WM_GETTEXT 会被系统封送；GetWindowText 对其他进程的子窗口无效） */
export function getWindowTextViaMessage(hwnd: number): string {
  const buf = Buffer.alloc(1024)
  SendMessageWFn(hwnd, WM_GETTEXT, 512, koffi.address(buf))
  return decodeUtf16(buf)
}

export function getClientSize(hwnd: number): { width: number; height: number } {
  const r: Rect = { left: 0, top: 0, right: 0, bottom: 0 }
  GetClientRectFn(hwnd, r)
  return { width: r.right - r.left, height: r.bottom - r.top }
}

export function getWindowRect(hwnd: number): Rect {
  const r: Rect = { left: 0, top: 0, right: 0, bottom: 0 }
  GetWindowRectFn(hwnd, r)
  return r
}

export function getParent(hwnd: number): number {
  return GetParentFn(hwnd)
}

export function getAncestor(hwnd: number, flags: number): number {
  return GetAncestorFn(hwnd, flags)
}

export function getWindow(hwnd: number, cmd: number): number {
  return GetWindowFn(hwnd, cmd)
}

export function isIconic(hwnd: number): boolean {
  return Boolean(IsIconicFn(hwnd))
}

export function createRectRgn(x1: number, y1: number, x2: number, y2: number): number {
  return CreateRectRgnFn(x1, y1, x2, y2)
}

export function setWindowRgn(hwnd: number, hrgn: number, redraw: boolean): boolean {
  return Boolean(SetWindowRgnFn(hwnd, hrgn, redraw))
}

export function deleteObject(obj: number): boolean {
  return Boolean(DeleteObjectFn(obj))
}

/** 把窗口客户区坐标 (x,y) 换算成屏幕坐标 */
export function clientToScreen(hwnd: number, x: number, y: number): Point {
  const pt: Point = { x, y }
  ClientToScreenFn(hwnd, pt)
  return pt
}

export function getWindowLongPtr(hwnd: number, index: number): number {
  return GetWindowLongPtrWFn(hwnd, index)
}

/** 把窗口标成工具窗口（WS_EX_TOOLWINDOW）：任务栏不显示它的图标、Alt+Tab 里也不出现 */
export function makeToolWindow(hwnd: number): void {
  const ex = getWindowLongPtr(hwnd, GWL_EXSTYLE)
  if ((ex & WS_EX_TOOLWINDOW) !== 0) return
  setWindowLongPtr(hwnd, GWL_EXSTYLE, ex | WS_EX_TOOLWINDOW | 0)
  // 通知窗口框架刷新，任务栏按钮才会立即更新
  setWindowPos(
    hwnd,
    0,
    0,
    0,
    0,
    0,
    SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED
  )
}

export function setWindowLongPtr(hwnd: number, index: number, value: number): number {
  return SetWindowLongPtrWFn(hwnd, index, value)
}

export function setParent(hwnd: number, parent: number): number {
  return SetParentFn(hwnd, parent)
}

export function setWindowPos(
  hwnd: number,
  after: number,
  x: number,
  y: number,
  cx: number,
  cy: number,
  flags: number
): boolean {
  return Boolean(SetWindowPosFn(hwnd, after, x, y, cx, cy, flags))
}

export function showWindow(hwnd: number, cmd: number): boolean {
  return Boolean(ShowWindowFn(hwnd, cmd))
}

export function setForegroundWindow(hwnd: number): boolean {
  return Boolean(SetForegroundWindowFn(hwnd))
}

export function getForegroundWindow(): number {
  return GetForegroundWindowFn()
}

export function attachThreadInput(from: number, to: number, attach: boolean): boolean {
  return Boolean(AttachThreadInputFn(from, to, attach))
}

export function setFocus(hwnd: number): number {
  return SetFocusFn(hwnd)
}

export function sendMessage(hwnd: number, msg: number, wParam: number, lParam: number): number {
  return SendMessageWFn(hwnd, msg, wParam, lParam)
}

export function postMessage(hwnd: number, msg: number, wParam: number, lParam: number): boolean {
  return Boolean(PostMessageWFn(hwnd, msg, wParam, lParam))
}

export function getDlgCtrlId(hwnd: number): number {
  return GetDlgCtrlIDFn(hwnd)
}

export function getCursorPos(): Point {
  const p: Point = { x: 0, y: 0 }
  GetCursorPosFn(p)
  return p
}

export function setWindowsHookEx(hookId: number, callback: unknown, moduleHandle: number): number {
  return SetWindowsHookExWFn(hookId, callback as never, moduleHandle, 0)
}

export function unhookWindowsHookEx(hook: number): boolean {
  return Boolean(UnhookWindowsHookExFn(hook))
}

export function callNextHookEx(hook: number, code: number, wParam: number, lParam: bigint): number {
  return CallNextHookExFn(hook, code, wParam, lParam)
}

/** 注册一个可持续调用的回调（低级鼠标钩子用），返回给 C 的指针 */
export function registerHookCallback(
  fn: (nCode: number, wParam: number, lParam: bigint) => number
): bigint {
  return koffi.register(fn as never, koffi.pointer(HookProc))
}

export function unregisterHookCallback(ptr: bigint): void {
  koffi.unregister(ptr)
}

/** 从低级鼠标钩子的 lParam 指针解出 MSLLHOOKSTRUCT（wheel 的 delta 在高 16 位，有符号） */
export function decodeMouseHookStruct(lParam: bigint): MsllHookStruct {
  return koffi.decode(lParam, MSLLHOOKSTRUCT) as MsllHookStruct
}

/** 从低级键盘钩子的 lParam 指针解出 KBDLLHOOKSTRUCT */
export function decodeKeyboardHookStruct(lParam: bigint): KbdllHookStruct {
  return koffi.decode(lParam, KBDLLHOOKSTRUCT) as KbdllHookStruct
}

export const hookProto = HookProc
export const enumWindowsProto = EnumWindowsProc
export { koffi }
