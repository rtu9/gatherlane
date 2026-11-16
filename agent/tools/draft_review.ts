// Optional EVE tool; install and validate EVE before executing.
import { defineTool } from "eve/tools";
import { z } from "zod";
export default defineTool({
  description: "Draft a reminder; never deliver it",
  inputSchema: z.object({ client: z.string(), missing: z.array(z.string()) }),
  async execute({ client, missing }) {
    return {
      draft: `Hello ${client}, please send: ${missing.join(", ")}. Thank you.`,
      sent: false,
      requiresHumanApproval: true,
    };
  },
});
