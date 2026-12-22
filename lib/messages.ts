import type { GhostParams, SpecData } from "./dsp";

export interface EncodeRequest {
  id: number;
  job: "encode";
  channels: Float32Array[];
  sampleRate: number;
  kbps: number;
}

export interface GhostRequest {
  id: number;
  job: "ghost";
  original: Float32Array[];
  decoded: Float32Array[];
  sampleRate: number;
  /** Sample rate the encoder actually wrote, so codec delay can be scaled. */
  mp3Rate: number;
  params: GhostParams;
}

export type WorkerRequest = EncodeRequest | GhostRequest;
/** Same union without the id, which the caller fills in. */
export type WorkerRequestInit = Omit<EncodeRequest, "id"> | Omit<GhostRequest, "id">;

export interface EncodeResponse {
  id: number;
  job: "encode";
  mp3: Uint8Array;
}

export interface GhostStats {
  delaySamples: number;
  delayConfidence: number;
  delayFellBack: boolean;
  gain: number;
  keptPercent: number;
  rmsOriginal: number;
  rmsMp3: number;
  rmsGhost: number;
  ghostBelowDb: number;
  normalisationDb: number;
}

export interface GhostResponse {
  id: number;
  job: "ghost";
  ghost: Float32Array[];
  ghostRaw: Float32Array[];
  specOriginal: SpecData;
  specMp3: SpecData;
  specGhost: SpecData;
  stats: GhostStats;
}

export interface WorkerError {
  id: number;
  job: "error";
  message: string;
}

export type WorkerResponse = EncodeResponse | GhostResponse | WorkerError;
