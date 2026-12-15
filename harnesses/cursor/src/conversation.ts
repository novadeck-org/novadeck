import type { Conversation, ConversationScan } from "@novadeck/harness-core/conversation"
import type { Harness } from "@novadeck/harness-core/harness"

/** Session listing is not implemented until transcript/session paths are probed. */
export const conversation: Harness["conversation"] = async () => "unknown"

export const conversations: Harness["conversations"] = (): ConversationScan => ({
  conversation: async (): Promise<Conversation> => "unknown",
})