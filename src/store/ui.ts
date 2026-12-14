import type { ReactNode } from "react";
import { create } from "zustand";
import { uid } from "../lib/util";

export type NavTab = "studio" | "models" | "history" | "settings";

export interface ToastItem {
  id: string;
  text: string;
  kind: "info" | "success" | "error";
}

export interface MenuItem {
  label?: string;
  icon?: ReactNode;
  disabled?: boolean;
  danger?: boolean;
  separator?: boolean;
  onClick?: () => void;
}

export interface ConfirmOpts {
  title: string;
  body: ReactNode;
  confirm?: string;
  danger?: boolean;
}

interface UIState {
  tab: NavTab;
  toasts: ToastItem[];
  menu: { x: number; y: number; items: MenuItem[] } | null;
  confirmState: (ConfirmOpts & { resolve: (ok: boolean) => void }) | null;
}

export const useUI = create<UIState>(() => ({
  tab: "studio",
  toasts: [],
  menu: null,
  confirmState: null,
}));

export function goTab(tab: NavTab) {
  useUI.setState({ tab });
}

export function toast(text: string, kind: "info" | "success" | "error" = "info", durationMs = 3200) {
  const id = uid();
  useUI.setState((s) => ({ toasts: [...s.toasts.slice(-1), { id, text, kind }] }));
  if (durationMs > 0) {
    setTimeout(() => {
      useUI.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, durationMs);
  }
}

export function toastError(err: unknown) {
  const msg = typeof err === "string" ? err : (err as any)?.message ?? String(err);
  toast(msg || "Something went wrong.", "error", 4800);
}

export function contextMenu(e: React.MouseEvent, items: MenuItem[]) {
  e.preventDefault();
  e.stopPropagation();
  const x = Math.min(e.clientX, window.innerWidth - 230);
  const y = Math.min(e.clientY, window.innerHeight - 280);
  useUI.setState({ menu: { x: Math.max(8, x), y: Math.max(8, y), items } });
}

export function closeMenu() {
  useUI.setState({ menu: null });
}

export function askConfirm(opts: ConfirmOpts): Promise<boolean> {
  return new Promise((resolve) => {
    useUI.setState({ confirmState: { ...opts, resolve } });
  });
}
