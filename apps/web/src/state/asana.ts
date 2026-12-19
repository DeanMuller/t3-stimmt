import { createAsanaEnvironmentAtoms } from "@t3tools/client-runtime/state/asana";

import { connectionAtomRuntime } from "../connection/runtime";

export const asanaEnvironment = createAsanaEnvironmentAtoms(connectionAtomRuntime);
