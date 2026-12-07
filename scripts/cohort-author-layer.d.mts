export interface CohortAuthorLayerOptions {
  readonly baseUrl: string;
  readonly apiKey: string;
}

export interface CohortAuthorLayerResult {
  readonly service: string;
  readonly layerId: number;
  readonly count: number;
}

export function ensureCohortAuthorLayer(options: CohortAuthorLayerOptions): Promise<CohortAuthorLayerResult>;
