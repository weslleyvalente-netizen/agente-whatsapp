export { runAgent, buildSystemPrompt, formatHistoryForLLM, extractToolCallTrace } from "./agent-runner.js";
export { createModel } from "./agent-runner.js";
export { buildToolsForAgent } from "./tools/registry.js";
export { getColetaSnapshot, type ColetaSnapshot } from "./price-tables/coleta-client.js";
export { resolveConsorcioQuote, type ConsorcioResult } from "./tools/consult-consorcio.js";
export { createSearchKnowledgeTool } from "./tools/search-knowledge.js";
export { createSearchFaqTool } from "./tools/search-faq.js";
export { createSearchCatalogTool } from "./tools/search-catalog.js";
export { createSendVehiclePhotoTool } from "./tools/send-vehicle-photo.js";
export { createCreateTaskTool } from "./tools/create-task.js";
export { resolveApiKey, resolveElevenLabsApiKey } from "./vault.js";
export { extractTokenUsage, type TokenUsage } from "./token-usage.js";
export {
  generateTaskFollowupSuggestion,
  buildTaskFollowupSystemPrompt,
  type GenerateTaskFollowupSuggestionParams,
  type TaskFollowupSuggestionResult,
  type TaskFollowupOpportunityContext,
} from "./task-followup-suggestion.js";

export {
  generateSellerMessageSuggestion,
  buildSellerMessageSystemPrompt,
  buildSellerMessageUserPrompt,
  type GenerateSellerMessageSuggestionParams,
  type SellerMessageSuggestionResult,
  type SellerMessageContext,
} from "./seller-message-suggestion.js";

export { transcribeAudioMessage, pickAudioFileExtension, fetchAudioAsMp4, fetchMediaBase64, EvolutionMediaTooLargeError, type EvolutionMediaBase64, type EvolutionMediaResponse, type TranscriptionResult } from "./audio-transcription.js";
export { encryptInstanceToken, decryptInstanceToken } from "./whatsapp/instance-token.js";
export { resolveWhatsAppTarget, targetFromInstance, resetWhatsAppTargetCache, type WhatsAppTarget } from "./whatsapp/target.js";
export {
  UazapiHttpError, uazapiSendText, uazapiSendMedia, uazapiDownloadMedia, uazapiAvatarUrl, uazapiCreateInstance, uazapiSetWebhook, uazapiConnect, uazapiStatus, uazapiFindMessages,
  type UazapiConnectionInfo,
} from "./whatsapp/uazapi.js";
