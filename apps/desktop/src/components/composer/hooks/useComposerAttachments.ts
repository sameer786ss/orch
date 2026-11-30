import { useCallback, useEffect, useMemo, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import type { DesktopAttachmentInput } from "../../../lib/generated";
import { useChatStore } from "../../../lib/store";
import * as utils from "../../../lib/utils";

export function useComposerAttachments({
  modelSupportsImages,
  modelName,
  setNotice,
}: {
  modelSupportsImages: boolean;
  modelName: string | undefined;
  setNotice: (notice: string | null) => void;
}) {
  const limits = useChatStore((s) => s.limits);
  const imageExts = useMemo(() => new Set(limits?.imageExtensions ?? []), [limits]);
  const docExts = useMemo(() => new Set(limits?.documentExtensions ?? []), [limits]);
  const supportedExts = useMemo(() => new Set([...imageExts, ...docExts]), [imageExts, docExts]);
  const [attachments, setAttachments] = useState<DesktopAttachmentInput[]>([]);

  const addAttachments = useCallback(
    (paths: string[]) => {
      if (paths.length === 0) return;
      if (!limits) {
        setNotice("Attachment limits are not loaded yet.");
        return;
      }
      const isImg = (p: string) => imageExts.has(utils.getExt(p));
      const isSupported = (p: string) => supportedExts.has(utils.getExt(p));
      const unsupportedFormat = paths.filter((path) => !isSupported(path));
      const unsupportedImage = paths.filter((path) => isImg(path) && !modelSupportsImages);
      const accepted = paths.filter((path) => isSupported(path) && !(isImg(path) && !modelSupportsImages));
      setAttachments((previous) => {
        const known = new Set(previous.map((a) => a.path));
        const next = [...previous];
        for (const path of accepted) {
          if (known.has(path)) continue;
          known.add(path);
          next.push({ path, name: utils.getBasename(path), isImage: isImg(path) });
        }
        return next;
      });
      if (unsupportedFormat.length > 0) {
        const list = [...supportedExts].map((e) => e.toUpperCase()).join(", ");
        setNotice(`Unsupported format: ${unsupportedFormat.map(utils.getBasename).join(", ")}. Supported formats: ${list}.`);
      } else if (unsupportedImage.length > 0) {
        setNotice(`${modelName ?? "This model"} cannot read images: ${unsupportedImage.map(utils.getBasename).join(", ")}`);
      } else {
        setNotice(null);
      }
    },
    [limits, imageExts, supportedExts, modelSupportsImages, modelName, setNotice]
  );

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type !== "drop") return;
        addAttachments(event.payload.paths ?? []);
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [addAttachments]);

  const pickFiles = useCallback(
    async (imagesOnly: boolean) => {
      if (!limits) {
        setNotice("Attachment limits are not loaded yet.");
        return;
      }
      const selected = await openDialog({
        multiple: true,
        filters: imagesOnly
          ? [{ name: "Images", extensions: [...imageExts] }]
          : [
              { name: "Documents", extensions: [...docExts] },
              { name: "Images", extensions: [...imageExts] },
              { name: "All Supported Files", extensions: [...supportedExts] },
            ],
      });
      if (!selected) return;
      addAttachments(Array.isArray(selected) ? selected : [selected]);
    },
    [limits, addAttachments, imageExts, docExts, supportedExts, setNotice]
  );

  const removeAttachment = useCallback((path: string) => {
    setAttachments((prev) => prev.filter((a) => a.path !== path));
  }, []);

  const clearAttachments = useCallback(() => {
    setAttachments([]);
  }, []);

  return { attachments, setAttachments, addAttachments, removeAttachment, clearAttachments, pickFiles };
}
