import * as Crypto from 'expo-crypto';
import { File } from 'expo-file-system';
import type {
  AttachmentInputDto,
  ClientLimitsDto,
  ModelModalitiesDto,
} from '@orch/api-client';
import {
  classifyAttachmentModality,
  getClientConstants,
  resolveFileMime,
  validateAttachments,
} from '@orch/api-client/pure';

export interface StagedAttachment {
  id: string;
  uri: string;
  name: string;
  mime: string;
  sizeBytes: number;
  modality: 'image' | 'file' | 'text';
  base64: string;
}

const DEFAULT_MODALITIES: ModelModalitiesDto = {
  image: true,
  file: true,
};

export async function stagePickedFile(params: {
  uri: string;
  name?: string | null;
  mime?: string | null;
  sizeBytes?: number | null;
  existing: StagedAttachment[];
  limits?: ClientLimitsDto | null;
  modalities?: ModelModalitiesDto | null;
}): Promise<StagedAttachment> {
  const file = new File(params.uri);
  const resolvedName =
    params.name?.trim() || file.name || `attachment_${Date.now()}`;
  const resolvedMime = resolveFileMime(
    resolvedName,
    params.mime ?? file.type ?? undefined,
  );
  const resolvedSize = params.sizeBytes ?? file.size ?? 0;
  const constants = getClientConstants();
  const limits = params.limits ?? constants.attachmentLimits;
  const modalities = params.modalities ?? DEFAULT_MODALITIES;

  const modality = classifyAttachmentModality(resolvedName, resolvedMime);
  if (!modality) {
    throw new Error(`Unsupported file type: ${resolvedName}`);
  }

  const candidateId = Crypto.randomUUID();
  const existingBytes = params.existing.reduce((acc, a) => acc + a.sizeBytes, 0);
  const validation = validateAttachments(
    params.existing.map((a) => a.uri),
    existingBytes,
    [
      {
        id: candidateId,
        path: params.uri,
        name: resolvedName,
        mime: resolvedMime,
        sizeBytes: resolvedSize,
      },
    ],
    limits,
    modalities,
  );

  if (validation.errorMessage || !validation.acceptedIds.includes(candidateId)) {
    throw new Error(validation.errorMessage || `Cannot attach ${resolvedName}`);
  }

  const base64 = await file.base64();
  return {
    id: candidateId,
    uri: params.uri,
    name: resolvedName,
    mime: resolvedMime,
    sizeBytes: resolvedSize,
    modality,
    base64,
  };
}

export function toAttachmentInputs(
  items: StagedAttachment[],
): AttachmentInputDto[] {
  return items.map((item) => ({
    name: item.name,
    mime: item.mime,
    dataUrl: `data:${item.mime};base64,${item.base64}`,
    sizeBytes: item.sizeBytes,
  }));
}
