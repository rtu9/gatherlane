import { defineAgent } from "eve";

// Deliberately fails closed until a chosen model, AV auth and a durable
// Workflow World are configured. Do not deploy this agent service yet.
const model = process.env.EVE_MODEL_ID;
if (!model) throw new Error("EVE_MODEL_ID must be set; no implicit model/provider");

export default defineAgent({
  model,
  defaultTools: false,
  limits: {
    sessionUsage: ({ window }) => (window.costUsd ?? 0) >= 0.25 || window.outputTokens >= 12000,
    sessionTimeoutMs: 24 * 60 * 60 * 1000,
  },
});
