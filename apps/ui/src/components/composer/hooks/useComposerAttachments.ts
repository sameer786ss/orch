import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { basenameOfPath, fileExt } from "@orch/api-client";
import {
  pickAttachmentFiles,
  revokeAttachmentPreviews,
  subscribeAttachmentDrop,
  type PlatformAttachmentInput,
} from "../../../lib/files";
import { useBootstrapQuery } from "../../../lib/workspaces";

export function useComposerAttachments({
  modelSupportsImages,
  modelName,
  setNotice,
}: {
  modelSupportsImages: boolean;
  modelName: string | undefined;
  setNotice: (notice: string | null) => void;
}) {
  const { data: bootstrap } = useBootstrapQuery();
  const limits = bootstrap?.limits ?? null;
  const imageExts = useMemo(() => new Set(limits?.imageExtensions ?? []), [limits]);
  const [attachments, setAttachments] = useState<PlatformAttachmentInput[]>([]);
  const attachmentsRef = useRef<PlatformAttachmentInput[]>([]);

  useEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);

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

      const isImg = (item: PlatformAttachmentInput) =>
        item.isImage || imageExts.has(fileExt(item.name));
      const unsupportedImage: PlatformAttachmentInput[] = [];
      const oversized: PlatformAttachmentInput[] = [];
      const validSized: PlatformAttachmentInput[] = [];

      for (const item of items) {
        if (isImg(item) && !modelSupportsImages) {
          unsupportedImage.push(item);
        } else if (item.sizeBytes > limits.maxAttachmentFileBytes) {
          oversized.push(item);
        } else {
          validSized.push(item);
        }
      }

      revokeAttachmentPreviews(unsupportedImage);
      revokeAttachmentPreviews(oversized);

      const previous = attachmentsRef.current;
      const known = new Set(previous.map((a) => a.path));
      const accepted: PlatformAttachmentInput[] = [];
      const rejected: PlatformAttachmentInput[] = [];
      let totalBytes = previous.reduce((acc, a) => acc + a.sizeBytes, 0);
      let totalExceeded = false;

      for (const item of validSized) {
        if (known.has(item.path)) {
          rejected.push(item);
          continue;
        }
        if (totalBytes + item.sizeBytes > limits.maxAttachmentTotalBytes) {
          totalExceeded = true;
          rejected.push(item);
          continue;
        }
        known.add(item.path);
        totalBytes += item.sizeBytes;
        accepted.push({
          ...item,
          name: item.name || basenameOfPath(item.path),
          isImage: isImg(item),
        });
      }

      revokeAttachmentPreviews(rejected);
      if (accepted.length > 0) {
        const next = [...previous, ...accepted];
        attachmentsRef.current = next;
        setAttachments(next);
      }

      if (unsupportedImage.length > 0) {
        setNotice(
          `${modelName ?? "This model"} cannot read images: ${unsupportedImage.map((a) => a.name).join(", ")}`,
        );
      } else if (oversized.length > 0) {
        setNotice(`File too large: ${oversized.map((a) => a.name).join(", ")}`);
      } else if (totalExceeded) {
        setNotice("Total attachment size limit reached.");
      } else {
        setNotice(null);
      }
    },
    [limits, imageExts, modelSupportsImages, modelName, setNotice],
  );

  useEffect(() => subscribeAttachmentDrop(addAttachments, imageExts), [addAttachments, imageExts]);

  const pickFiles = useCallback(
    async (imagesOnly: boolean) => {
      if (!limits) {
        setNotice("Attachment limits are not loaded yet.");
        return;
      }
      const selected = await pickAttachmentFiles({
        imagesOnly,
        imageExts: [...imageExts],
      });
      if (selected.length === 0) return;
      addAttachments(selected);
    },
    [limits, addAttachments, imageExts, setNotice],
  );

  const removeAttachment = useCallback((path: string) => {
    const prev = attachmentsRef.current;
    const removed = prev.filter((a) => a.path === path);
    if (removed.length > 0) revokeAttachmentPreviews(removed);
    const next = prev.filter((a) => a.path !== path);
    attachmentsRef.current = next;
    setAttachments(next);
  }, []);

  const clearAttachments = useCallback((revoke = true) => {
    if (revoke && attachmentsRef.current.length > 0) {
      revokeAttachmentPreviews(attachmentsRef.current);
    }
    attachmentsRef.current = [];
    setAttachments([]);
  }, []);

  return { attachments, setAttachments, addAttachments, removeAttachment, clearAttachments, pickFiles };
}
