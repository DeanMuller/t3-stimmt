import { createFileRoute } from "@tanstack/react-router";

import { AsanaPage } from "../components/asana/AsanaPage";

export const Route = createFileRoute("/_chat/asana")({
  component: AsanaPage,
});
