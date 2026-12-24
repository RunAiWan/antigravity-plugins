import { reactive } from 'vue';

export type ToastType = 'ok' | 'err' | 'warn' | 'info';

export interface ToastItem {
  id: number;
  message: string;
  type: ToastType;
}

export interface LogEntry {
  id: number;
  time: string;
  level: ToastType;
  text: string;
}

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  checkboxLabel?: string;
  checkboxChecked?: boolean;
}

export interface ConfirmResult {
  confirmed: boolean;
  checked: boolean;
}

let toastSeq = 1;
let logSeq = 1;
const toastTimers = new Map<number, number>();

export const toastState = reactive({
  items: [] as ToastItem[],
  logs: [] as LogEntry[],
  confirm: {
    open: false,
    title: '',
    message: '',
    confirmText: '确认',
    cancelText: '取消',
    danger: false,
    checkboxLabel: '',
    checked: false,
    resolver: null as ((res: ConfirmResult) => void) | null,
  },
});

export function addLog(text: string, level: ToastType = 'info'): void {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  toastState.logs.unshift({ id: logSeq++, time, level, text });
  if (toastState.logs.length > 200) {
    toastState.logs.length = 200;
  }
}

export function dismissToast(id: number): void {
  const timer = toastTimers.get(id);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    toastTimers.delete(id);
  }
  const idx = toastState.items.findIndex((t) => t.id === id);
  if (idx >= 0) toastState.items.splice(idx, 1);
}

export function showToast(message: string, type: ToastType = 'ok', durationMs = 2800): void {
  const text = String(message || '').trim();
  if (!text) return;
  const id = toastSeq++;
  toastState.items.push({ id, message: text, type });
  addLog(text, type);
  if (toastState.items.length > 4) {
    const oldest = toastState.items.shift();
    if (oldest) dismissToast(oldest.id);
  }
  const timer = window.setTimeout(() => {
    toastTimers.delete(id);
    const idx = toastState.items.findIndex((t) => t.id === id);
    if (idx >= 0) toastState.items.splice(idx, 1);
  }, durationMs);
  toastTimers.set(id, timer);
}

export function openConfirm(opts: ConfirmOptions): Promise<ConfirmResult> {
  return new Promise((resolve) => {
    toastState.confirm.title = opts.title;
    toastState.confirm.message = opts.message;
    toastState.confirm.confirmText = opts.confirmText || '确认';
    toastState.confirm.cancelText = opts.cancelText || '取消';
    toastState.confirm.danger = Boolean(opts.danger);
    toastState.confirm.checkboxLabel = opts.checkboxLabel || '';
    toastState.confirm.checked = Boolean(opts.checkboxChecked);
    toastState.confirm.resolver = resolve;
    toastState.confirm.open = true;
  });
}

export function resolveConfirm(confirmed: boolean): void {
  const resolver = toastState.confirm.resolver;
  const checked = toastState.confirm.checked;
  toastState.confirm.open = false;
  toastState.confirm.resolver = null;
  if (resolver) resolver({ confirmed, checked });
}
