import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { createFileRoute } from "@tanstack/react-router";

import { AsanaPage } from "../components/asana/AsanaPage";

export const Route = createFileRoute("/_chat/asana")({
  validateSearch: (
    raw: Record<string, unknown>,
  ): {
    autoRun?: boolean;
    environmentId?: EnvironmentId;
  } => ({
    ...(raw.autoRun === true ? { autoRun: true } : {}),
    ...(typeof raw.environmentId === "string" && raw.environmentId
      ? { environmentId: raw.environmentId as EnvironmentId }
      : {}),
  }),
  component: AsanaPage,
});
