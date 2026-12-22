import { create } from "zustand";

interface NoticeItem {
  id: number;
  message: string;
}

interface NoticeState {
  current: NoticeItem | null;
  show: (message: string) => void;
  dismiss: (id?: number) => void;
}

let nextNoticeId = 1;

export const useNoticeStore = create<NoticeState>((set) => ({
  current: null,
  show: (message) => {
    const trimmed = message.trim();
    if (!trimmed) return;
    set({ current: { id: nextNoticeId++, message: trimmed } });
  },
  dismiss: (id) =>
    set((s) => {
      if (!s.current) return s;
      if (id !== undefined && s.current.id !== id) return s;
      return { current: null };
    }),
}));
