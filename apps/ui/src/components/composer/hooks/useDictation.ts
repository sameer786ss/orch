import { useCallback, useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { startDictation, stopDictation as stopMediaDictation } from "../../../lib/media";
import { errorMessage } from "../../../lib/transport";

export function useDictation({
  editorRef,
  setNotice,
}: {
  editorRef: React.RefObject<Editor | null>;
  setNotice: (notice: string | null) => void;
}) {
  const [recording, setRecording] = useState(false);
  const recordingRef = useRef(false);
  const sessionSeqRef = useRef(0);
  const interimRef = useRef<{ from: number; to: number; text: string } | null>(null);
  const timerRef = useRef<number | null>(null);

  const applyTranscript = useCallback(
    (text: string, isFinal: boolean) => {
      const editor = editorRef.current;
      const clean = text.trim();
      if (!editor) return;

      const interim = interimRef.current;
      if (interim) {
        const docSize = editor.state.doc.content.size;
        const from = Math.max(0, Math.min(interim.from, docSize));
        const to = Math.max(from, Math.min(interim.to, docSize));
        const currentSlice = editor.state.doc.textBetween(from, to, "\n", "\ufffc");
        if (currentSlice === interim.text) {
          if (!clean) {
            editor.chain().focus().deleteRange({ from, to }).run();
            interimRef.current = null;
            return;
          }
          const prefix = from > 1 ? editor.state.doc.textBetween(from - 1, from, "\n", "\ufffc") : "";
          const insert = prefix && !/\s$/.test(prefix) ? ` ${clean}` : clean;
          editor.chain().focus().insertContentAt({ from, to }, insert).run();
          interimRef.current = isFinal ? null : { from, to: from + insert.length, text: insert };
          return;
        }
        interimRef.current = null;
      }

      if (!clean) return;
      const { from, to } = editor.state.selection;
      const prefix = from > 1 ? editor.state.doc.textBetween(from - 1, from, "\n", "\ufffc") : "";
      const needsSpace = prefix.length > 0 && !/\s$/.test(prefix);
      const insert = needsSpace ? ` ${clean}` : clean;
      editor.chain().focus().insertContentAt({ from, to }, insert).run();
      interimRef.current = isFinal ? null : { from, to: from + insert.length, text: insert };
    },
    [editorRef],
  );

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const stopDictation = useCallback(async () => {
    clearTimer();
    sessionSeqRef.current += 1;
    if (!recordingRef.current) return;
    recordingRef.current = false;
    setRecording(false);
    interimRef.current = null;
    try {
      await stopMediaDictation();
    } catch (e) {
      setNotice(errorMessage(e));
    }
  }, [clearTimer, setNotice]);

  useEffect(() => {
    return () => {
      clearTimer();
      sessionSeqRef.current += 1;
      if (recordingRef.current) {
        recordingRef.current = false;
        void stopMediaDictation(false).catch(() => {});
      }
    };
  }, [clearTimer]);

  const toggleDictation = useCallback(async () => {
    if (recordingRef.current) {
      await stopDictation();
      return;
    }
    const seq = ++sessionSeqRef.current;
    recordingRef.current = true;
    setRecording(true);
    setNotice(null);
    interimRef.current = null;
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      void stopDictation();
    }, 60_000);
    try {
      await startDictation((event) => {
        if (sessionSeqRef.current !== seq) return;
        if (event.type === "partial") {
          applyTranscript(event.text, false);
        } else if (event.type === "final") {
          applyTranscript(event.text, true);
        } else if (event.type === "stopped") {
          clearTimer();
          recordingRef.current = false;
          setRecording(false);
          interimRef.current = null;
        } else {
          clearTimer();
          recordingRef.current = false;
          setRecording(false);
          interimRef.current = null;
          setNotice(event.message);
        }
      });
      if (sessionSeqRef.current !== seq) {
        await stopMediaDictation(false).catch(() => {});
      }
    } catch (e) {
      if (sessionSeqRef.current !== seq) return;
      clearTimer();
      recordingRef.current = false;
      setRecording(false);
      interimRef.current = null;
      setNotice(errorMessage(e));
    }
  }, [applyTranscript, clearTimer, setNotice, stopDictation]);

  return { recording, toggleDictation, stopDictation };
}
