import type {
  StudioAiChatEvent,
  StudioAiChatRequest,
  StudioAiSignedTranscript,
  StudioAiTranscriptSigningManifest,
} from "@honua/sdk-js/studio-agent";

export function createFixtureTranscriptSigner(): {
  manifest: StudioAiTranscriptSigningManifest;
  signFields(fields: Record<string, unknown>): StudioAiSignedTranscript;
  sign(request: StudioAiChatRequest, events: StudioAiChatEvent[]): StudioAiChatEvent;
};
