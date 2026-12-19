import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderState,
} from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { resolveFavoriteAsanaModels } from "./useAsanaQuickRun";

function makeProvider(input: {
  readonly instanceId: string;
  readonly driver: string;
  readonly displayName?: string;
  readonly enabled?: boolean;
  readonly status?: ServerProviderState;
  readonly models: ReadonlyArray<{ readonly slug: string; readonly name: string }>;
}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(input.instanceId),
    driver: ProviderDriverKind.make(input.driver),
    ...(input.displayName ? { displayName: input.displayName } : {}),
    enabled: input.enabled ?? true,
    installed: true,
    version: null,
    status: input.status ?? "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: input.models.map((model) => ({
      slug: model.slug,
      name: model.name,
      isCustom: false,
      capabilities: {},
    })),
    slashCommands: [],
    skills: [],
  };
}

describe("resolveFavoriteAsanaModels", () => {
  const providers: ReadonlyArray<ServerProvider> = [
    makeProvider({
      instanceId: "claudeAgent",
      driver: "claudeAgent",
      displayName: "Claude",
      models: [
        { slug: "claude-opus-4-6", name: "Claude Opus 4.6" },
        { slug: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
      ],
    }),
    makeProvider({
      instanceId: "codex",
      driver: "codex",
      displayName: "Codex",
      models: [
        { slug: "gpt-5.4", name: "GPT-5.4" },
        { slug: "gpt-5.4-mini", name: "GPT-5.4 Mini" },
      ],
    }),
    makeProvider({
      instanceId: "cursor",
      driver: "cursor",
      displayName: "Cursor",
      enabled: false,
      status: "disabled",
      models: [{ slug: "cursor-fast", name: "Cursor Fast" }],
    }),
  ];

  it("returns an empty list when the user has not favorited any models", () => {
    const result = resolveFavoriteAsanaModels({
      providers,
      settings: DEFAULT_UNIFIED_SETTINGS,
    });
    expect(result).toEqual([]);
  });

  it("includes only favorited models from enabled ready providers, including custom models", () => {
    const settings: UnifiedSettings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [ProviderInstanceId.make("claudeAgent")]: {
          driver: ProviderDriverKind.make("claudeAgent"),
          config: { customModels: ["my-custom-claude"] },
        },
      },
      favorites: [
        { provider: ProviderInstanceId.make("claudeAgent"), model: "claude-sonnet-4-6" },
        { provider: ProviderInstanceId.make("claudeAgent"), model: "my-custom-claude" },
        { provider: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        // Disabled provider favorite should be filtered out.
        { provider: ProviderInstanceId.make("cursor"), model: "cursor-fast" },
      ],
    };

    const result = resolveFavoriteAsanaModels({ providers, settings });
    expect(result.map((option) => option.key)).toEqual([
      "claudeAgent::claude-sonnet-4-6",
      "claudeAgent::my-custom-claude",
      "codex::gpt-5.4",
    ]);
    expect(result.map((option) => option.label)).toEqual([
      "Claude / Claude Sonnet 4.6",
      "Claude / my-custom-claude",
      "Codex / GPT-5.4",
    ]);
  });

  it("excludes hidden built-in models even if previously favorited", () => {
    const settings: UnifiedSettings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      favorites: [
        { provider: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-4-6" },
        { provider: ProviderInstanceId.make("claudeAgent"), model: "claude-sonnet-4-6" },
      ],
      providerModelPreferences: {
        [ProviderInstanceId.make("claudeAgent")]: {
          hiddenModels: ["claude-opus-4-6"],
          modelOrder: [],
        },
      },
    };

    const result = resolveFavoriteAsanaModels({ providers, settings });
    expect(result.map((option) => option.key)).toEqual(["claudeAgent::claude-sonnet-4-6"]);
  });
});
