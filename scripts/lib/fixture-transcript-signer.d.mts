import type {
  StudioAiChatEvent,
  StudioAiChatRequest,
  StudioAiSignedTranscript,
  StudioAiTranscriptSigningManifest,
} from "@honua/studio-agent-sdk/agent-tools";

export function createFixtureTranscriptSigner(): {
  manifest: StudioAiTranscriptSigningManifest;
  signFields(fields: Record<string, unknown>): StudioAiSignedTranscript;
  sign(
    request: StudioAiChatRequest,
    events: StudioAiChatEvent[],
  ): StudioAiChatEvent & { provenance: StudioAiSignedTranscript };
};
