import { useCallback, useEffect, useMemo, useState } from "react";
import { platform, type PlatformAttachmentInput } from "../../../lib/platform";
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
  const [attachments, setAttachments] = useState<PlatformAttachmentInput[]>([]);

  const addAttachments = useCallback(
    (items: PlatformAttachmentInput[]) => {
      if (items.length === 0) return;
      if (!limits) {
        setNotice("Attachment limits are not loaded yet.");
        return;
      }
      const isImg = (item: PlatformAttachmentInput) => item.isImage || imageExts.has(utils.getExt(item.name));
      const isSupported = (item: PlatformAttachmentInput) => supportedExts.has(utils.getExt(item.name));
      const unsupportedFormat = items.filter((item) => !isSupported(item));
      const unsupportedImage = items.filter((item) => isImg(item) && !modelSupportsImages);
      const accepted = items.filter((item) => isSupported(item) && !(isImg(item) && !modelSupportsImages));

      setAttachments((previous) => {
        const known = new Set(previous.map((a) => a.path));
        const next = [...previous];
        for (const item of accepted) {
          if (known.has(item.path)) continue;
          known.add(item.path);
          next.push({
            ...item,
            name: item.name || utils.getBasename(item.path),
            isImage: isImg(item),
          });
        }
        return next;
      });
      if (unsupportedFormat.length > 0) {
        const list = [...supportedExts].map((e) => e.toUpperCase()).join(", ");
        setNotice(`Unsupported format: ${unsupportedFormat.map((a) => a.name).join(", ")}. Supported formats: ${list}.`);
      } else if (unsupportedImage.length > 0) {
        setNotice(`${modelName ?? "This model"} cannot read images: ${unsupportedImage.map((a) => a.name).join(", ")}`);
      } else {
        setNotice(null);
      }
    },
    [limits, imageExts, supportedExts, modelSupportsImages, modelName, setNotice]
  );

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void platform.onAttachmentDrop(addAttachments).then((fn) => {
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
      const selected = await platform.pickAttachmentFiles({
        imagesOnly,
        imageExts: [...imageExts],
        docExts: [...docExts],
        supportedExts: [...supportedExts],
      });
      if (selected.length === 0) return;
      addAttachments(selected);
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
