import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { native, revokeAttachmentPreviews, type PlatformAttachmentInput } from "../../../lib/native";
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
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;

  useEffect(() => {
    return () => {
      revokeAttachmentPreviews(attachmentsRef.current);
    };
  }, []);

  const addAttachments = useCallback(
    (items: PlatformAttachmentInput[]) => {
      if (items.length === 0) return;
      if (!limits) {
        revokeAttachmentPreviews(items);
        setNotice("Attachment limits are not loaded yet.");
        return;
      }
      const isImg = (item: PlatformAttachmentInput) => item.isImage || imageExts.has(utils.getExt(item.name));
      const unsupportedImage = items.filter((item) => isImg(item) && !modelSupportsImages);
      const validSized = items.filter(
        (item) =>
          !(isImg(item) && !modelSupportsImages) &&
          item.sizeBytes <= limits.maxAttachmentFileBytes,
      );
      const oversized = items.filter(
        (item) =>
          !(isImg(item) && !modelSupportsImages) &&
          item.sizeBytes > limits.maxAttachmentFileBytes,
      );
      if (unsupportedImage.length > 0) revokeAttachmentPreviews(unsupportedImage);
      if (oversized.length > 0) revokeAttachmentPreviews(oversized);

      let totalExceeded = false;
      setAttachments((previous) => {
        const known = new Set(previous.map((a) => a.path));
        const next = [...previous];
        let totalBytes = previous.reduce((acc, a) => acc + a.sizeBytes, 0);
        for (const item of validSized) {
          if (known.has(item.path)) {
            revokeAttachmentPreviews([item]);
            continue;
          }
          if (totalBytes + item.sizeBytes > limits.maxAttachmentTotalBytes) {
            totalExceeded = true;
            revokeAttachmentPreviews([item]);
            continue;
          }
          known.add(item.path);
          totalBytes += item.sizeBytes;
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
      } else if (oversized.length > 0) {
        setNotice(`File too large: ${oversized.map((a) => a.name).join(", ")}`);
      } else if (totalExceeded) {
        setNotice("Total attachment size limit reached.");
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
    setAttachments((prev) => {
      const removed = prev.filter((a) => a.path === path);
      if (removed.length > 0) revokeAttachmentPreviews(removed);
      return prev.filter((a) => a.path !== path);
    });
  }, []);

  const clearAttachments = useCallback((revoke = true) => {
    setAttachments((prev) => {
      if (revoke && prev.length > 0) revokeAttachmentPreviews(prev);
      return [];
    });
  }, []);

  return { attachments, setAttachments, addAttachments, removeAttachment, clearAttachments, pickFiles };
}
