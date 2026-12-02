import { expect } from "vitest";

import { UNTRUSTED_CONTEXT_CLOSE, UNTRUSTED_CONTEXT_OPEN } from "../../src/chat/system-prompt.js";

export interface ExtractedPrompt {
  readonly proseBefore: string;
  readonly rawJson: string;
  readonly proseAfter: string;
  readonly context: {
    readonly catalog: readonly {
      readonly id: string;
      readonly title: string;
      readonly geometryType: string;
      readonly protocol: string;
    }[];
    readonly catalogTruncated: boolean;
    readonly draft: {
      readonly draftId: string | null;
      readonly draftIdOmitted?: true;
      readonly generation: number | null;
    } | null;
    readonly layers: readonly {
      readonly id: string;
      readonly sourceId: string;
      readonly styleId?: string;
    }[];
    readonly layersTruncated: boolean;
    readonly referencedStyleIds: readonly string[];
    readonly styles: readonly {
      readonly styleId: string;
      readonly title: string;
      readonly description?: string;
      readonly styleVersion?: number;
      readonly sha256?: string;
    }[];
    readonly stylesTruncated: boolean;
  };
}

export function extractUntrustedContext(prompt: string): ExtractedPrompt {
  const lines = prompt.split(/\r\n|[\r\n\u0085\u2028\u2029]/u);
  const openIndices = lines
    .map((line, index) => (line === UNTRUSTED_CONTEXT_OPEN ? index : -1))
    .filter((index) => index !== -1);
  const closeIndices = lines
    .map((line, index) => (line === UNTRUSTED_CONTEXT_CLOSE ? index : -1))
    .filter((index) => index !== -1);

  expect(openIndices).toHaveLength(1);
  expect(closeIndices).toHaveLength(1);
  const openIndex = openIndices[0]!;
  const closeIndex = closeIndices[0]!;
  expect(closeIndex).toBe(openIndex + 2);

  const rawJson = lines[openIndex + 1]!;
  expect(rawJson).not.toMatch(/[<>&`]/u);
  expect(rawJson).not.toMatch(/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u);

  return {
    proseBefore: lines.slice(0, openIndex).join("\n"),
    rawJson,
    proseAfter: lines.slice(closeIndex + 1).join("\n"),
    context: JSON.parse(rawJson),
  };
}
