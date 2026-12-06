import { useCallback, useEffect, useMemo, useState } from "react";
import { native, type PlatformAttachmentInput } from "../../../lib/native";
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
  const [attachments, setAttachments] = useState<PlatformAttachmentInput[]>([]);

  const addAttachments = useCallback(
    (items: PlatformAttachmentInput[]) => {
      if (items.length === 0) return;
      if (!limits) {
        setNotice("Attachment limits are not loaded yet.");
        return;
      }
      const isImg = (item: PlatformAttachmentInput) => item.isImage || imageExts.has(utils.getExt(item.name));
      const unsupportedImage = items.filter((item) => isImg(item) && !modelSupportsImages);
      const accepted = items.filter((item) => !(isImg(item) && !modelSupportsImages));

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
      if (unsupportedImage.length > 0) {
        setNotice(`${modelName ?? "This model"} cannot read images: ${unsupportedImage.map((a) => a.name).join(", ")}`);
      } else {
        setNotice(null);
      }
    },
    [limits, imageExts, modelSupportsImages, modelName, setNotice]
  );

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void native.onAttachmentDrop(addAttachments).then((fn) => {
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
      const selected = await native.pickAttachmentFiles({
        imagesOnly,
        imageExts: [...imageExts],
      });
      if (selected.length === 0) return;
      addAttachments(selected);
    },
    [limits, addAttachments, imageExts, setNotice]
  );

  const removeAttachment = useCallback((path: string) => {
    setAttachments((prev) => prev.filter((a) => a.path !== path));
  }, []);

  const clearAttachments = useCallback(() => {
    setAttachments([]);
  }, []);

  return { attachments, setAttachments, addAttachments, removeAttachment, clearAttachments, pickFiles };
}
