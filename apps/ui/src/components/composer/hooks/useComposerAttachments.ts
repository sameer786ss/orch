import { useCallback, useEffect, useRef, useState } from "react";
import type { ModelModalitiesDto } from "@orch/api-client";
import { basenameOfPath, getClientConstants, validateAttachments } from "@orch/api-client/pure";
import {
  pickAttachmentFiles,
  revokeAttachmentPreviews,
  subscribeAttachmentDrop,
  type PlatformAttachmentInput,
} from "../../../lib/files";
import { useBootstrapQuery } from "../../../lib/workspaces";

export type AttachmentPickerKind = "image" | "file";

export function useComposerAttachments({
  modalities,
  setNotice,
}: {
  modalities: ModelModalitiesDto;
  setNotice: (notice: string | null) => void;
}) {
  const { data: bootstrap } = useBootstrapQuery();
  const limits = bootstrap?.limits ?? getClientConstants().attachmentLimits;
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

      const previous = attachmentsRef.current;
      const validation = validateAttachments(
        previous.map((a) => a.path),
        previous.reduce((acc, a) => acc + a.sizeBytes, 0),
        items.map((item, idx) => ({
          id: `${idx}:${item.path}`,
          name: item.name || basenameOfPath(item.path),
          sizeBytes: item.sizeBytes,
          mime: item.mime,
          path: item.path,
        })),
        limits,
        modalities,
      );

      const acceptedSet = new Set(validation.acceptedIds);
      const accepted: PlatformAttachmentInput[] = [];
      const rejected: PlatformAttachmentInput[] = [];

      items.forEach((item, idx) => {
        const id = `${idx}:${item.path}`;
        if (acceptedSet.has(id)) {
          accepted.push({
            ...item,
            name: item.name || basenameOfPath(item.path),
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
    },
    [limits, modalities, setNotice],
  );

  useEffect(() => subscribeAttachmentDrop(addAttachments), [addAttachments]);

  const pickFiles = async (kind: AttachmentPickerKind) => {
    const acceptExtensions =
      kind === "image"
        ? limits.imageExtensions
        : [...(modalities.file ? limits.fileExtensions : []), ...limits.textExtensions];
    const selected = await pickAttachmentFiles(acceptExtensions);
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
