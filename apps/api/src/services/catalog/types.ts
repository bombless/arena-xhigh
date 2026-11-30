import type { SourceType } from '@hma/shared';

export interface StoredModelSource {
  id: string;
  sourceType: SourceType;
  name: string;
  config: Record<string, unknown>;
  enabled: boolean;
}

export interface SourceModelObservation {
  externalModelId: string;
  displayName: string;
  provider?: string;
  apiModelId?: string;
  entrantConfigId?: string | null;
  inputModalities?: string[];
  outputModalities?: string[];
  contextLength?: number | null;
  pricing?: {
    prompt?: string;
    completion?: string;
    request?: string;
  } | null;
  isRouterAlias?: boolean;
  isCallable?: boolean;
  raw: Record<string, unknown>;
}

export interface SourceFetchResult {
  sourceUrl: string | null;
  rawTitle: string;
  snapshotHash: string;
  observations: SourceModelObservation[];
}

export interface ModelSourceAdapter {
  readonly sourceType: SourceType;
  fetchSnapshot(source: StoredModelSource): Promise<SourceFetchResult>;
}
