import { useCallback, useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { native } from "../../../lib/native";
import { errorMessage } from "../../../lib/transport";
import { extractPromptFromDoc } from "../MentionNode";

export function useDictation({
  editorRef,
  setNotice,
}: {
  editorRef: React.RefObject<Editor | null>;
  setNotice: (notice: string | null) => void;
}) {
  const [recording, setRecording] = useState(false);
  const recordingRef = useRef(recording);
  recordingRef.current = recording;
  const interimRangeRef = useRef<{ from: number; to: number } | null>(null);

  const applyTranscript = useCallback((text: string, isFinal: boolean) => {
    const editor = editorRef.current;
    const clean = text.trim();
    if (!editor) return;

    const range = interimRangeRef.current;
    if (range) {
      const docSize = editor.state.doc.content.size;
      const from = Math.max(0, Math.min(range.from, docSize));
      const to = Math.max(from, Math.min(range.to, docSize));
      if (!clean) {
        editor.chain().focus().deleteRange({ from, to }).run();
        interimRangeRef.current = null;
        return;
      }
      const prefix = from > 1 ? editor.state.doc.textBetween(from - 1, from) : "";
      const insert = prefix && !/\s$/.test(prefix) ? ` ${clean}` : clean;
      editor.chain().focus().insertContentAt({ from, to }, insert).run();
      interimRangeRef.current = isFinal ? null : { from, to: from + insert.length };
      return;
    }

    if (!clean) return;
    const currentText = extractPromptFromDoc(editor.state.doc);
    const needsSpace = currentText.length > 0 && !/\s$/.test(currentText);
    const insert = needsSpace ? ` ${clean}` : clean;
    const startPos = editor.state.selection.from;
    editor.chain().focus().insertContent(insert).run();
    interimRangeRef.current = isFinal ? null : { from: startPos, to: startPos + insert.length };
  }, [editorRef]);

  const timerRef = useRef<number | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const stopDictation = useCallback(async () => {
    clearTimer();
    if (!recordingRef.current) return;
    setRecording(false);
    try {
      await native.stopDictation();
    } catch (e) {
      interimRangeRef.current = null;
      setNotice(errorMessage(e));
    }
  }, [clearTimer, setNotice]);

  useEffect(() => {
    return () => {
      clearTimer();
      if (recordingRef.current) {
        void native.stopDictation().catch(() => {});
      }
    };
  }, [clearTimer]);

  const toggleDictation = useCallback(async () => {
    if (recordingRef.current) {
      await stopDictation();
      return;
    }
    setRecording(true);
    setNotice(null);
    interimRangeRef.current = null;
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      void stopDictation();
    }, 60_000);
    try {
      await native.startDictation((event) => {
        if (event.type === "partial") {
          applyTranscript(event.text, false);
        } else if (event.type === "final") {
          applyTranscript(event.text, true);
        } else if (event.type === "stopped") {
          clearTimer();
          setRecording(false);
          interimRangeRef.current = null;
        } else {
          clearTimer();
          setRecording(false);
          interimRangeRef.current = null;
          setNotice(event.message);
        }
      });
    } catch (e) {
      clearTimer();
      setRecording(false);
      interimRangeRef.current = null;
      setNotice(errorMessage(e));
    }
  }, [applyTranscript, clearTimer, setNotice, stopDictation]);

  return { recording, toggleDictation, stopDictation };
}
