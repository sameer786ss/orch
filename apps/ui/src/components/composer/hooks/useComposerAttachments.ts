import { useEffect, useRef, useState } from "react";
import { basenameOfPath, fileExt, validateAttachments } from "@orch/api-client/core";
import {
  pickAttachmentFiles,
  revokeAttachmentPreviews,
  subscribeAttachmentDrop,
  type PlatformAttachmentInput,
} from "../../../lib/files";
import { useBootstrapQuery } from "../../../lib/workspaces";

export function useComposerAttachments({
  modelSupportsImages,
  setNotice,
}: {
  modelSupportsImages: boolean;
  modelName?: string;
  setNotice: (notice: string | null) => void;
}) {
  const { data: bootstrap } = useBootstrapQuery();
  const limits = bootstrap?.limits ?? null;
  const imageExts = new Set(limits?.imageExtensions ?? []);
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

  const addAttachments = (items: PlatformAttachmentInput[]) => {
    if (items.length === 0) return;
    if (!limits) {
      revokeAttachmentPreviews(items);
      setNotice("Attachment limits are not loaded yet.");
      return;
    }

    const previous = attachmentsRef.current;
    const validation = validateAttachments(
      previous.map((a) => a.path),
      previous.reduce((acc, a) => acc + a.sizeBytes, 0),
      items.map((item, idx) => ({
        id: `${idx}:${item.path}`,
        name: item.name || basenameOfPath(item.path),
        sizeBytes: item.sizeBytes,
        mime: item.isImage ? "image/png" : "",
        path: item.path,
      })),
      limits,
      modelSupportsImages,
    );

    const acceptedSet = new Set(validation.acceptedIds);
    const accepted: PlatformAttachmentInput[] = [];
    const rejected: PlatformAttachmentInput[] = [];

    items.forEach((item, idx) => {
      const id = `${idx}:${item.path}`;
      if (acceptedSet.has(id)) {
        const ext = fileExt(item.name);
        accepted.push({
          ...item,
          name: item.name || basenameOfPath(item.path),
          isImage: item.isImage || imageExts.has(ext),
        });
      } else {
        rejected.push(item);
      }
    });

    revokeAttachmentPreviews(rejected);
    if (accepted.length > 0) {
      const next = [...previous, ...accepted];
      attachmentsRef.current = next;
      setAttachments(next);
    }
    setNotice(validation.errorMessage ?? null);
  };

  useEffect(() => subscribeAttachmentDrop(addAttachments, imageExts), [addAttachments, imageExts]);

  const pickFiles = async (imagesOnly: boolean) => {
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
  };

  const removeAttachment = (path: string) => {
    const prev = attachmentsRef.current;
    const removed = prev.filter((a) => a.path === path);
    if (removed.length > 0) revokeAttachmentPreviews(removed);
    const next = prev.filter((a) => a.path !== path);
    attachmentsRef.current = next;
    setAttachments(next);
  };

  const clearAttachments = (revoke = true) => {
    if (revoke && attachmentsRef.current.length > 0) {
      revokeAttachmentPreviews(attachmentsRef.current);
    }
    attachmentsRef.current = [];
    setAttachments([]);
  };

  return { attachments, setAttachments, addAttachments, removeAttachment, clearAttachments, pickFiles };
}
