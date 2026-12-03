import { tool, type ToolSet } from "ai";
import { z } from "zod";
import type { ToolsConfig } from "@aula-agente/shared";
import { TASK_TYPES, TASK_PRIORITIES, HANDOFF_MOTIVOS, HANDOFF_URGENCIAS, DEFAULT_FOLLOWUP_AUTOMATICO } from "@aula-agente/shared";
import { createSearchKnowledgeTool } from "./search-knowledge.js";
import { createSearchFaqTool } from "./search-faq.js";
import { createSearchCatalogTool } from "./search-catalog.js";
import { createSendVehiclePhotoTool } from "./send-vehicle-photo.js";
import { createCreateTaskTool } from "./create-task.js";
import { createRequestHumanTool } from "./request-human.js";
import {
  createSendRegisteredImageTool,
  createMockSendRegisteredImageTool,
  loadDraftImages,
  loadPublishedImages,
} from "./send-registered-image.js";
import { createConsultConsorcioTool } from "./consult-consorcio.js";
import { createConsultLiberaCredTool } from "./consult-liberacred.js";
import { createUpdateConversationQualificationTool } from "./update-conversation-qualification.js";

interface RegistryParams {
  organizationId: string;
  agentId: string;
  toolsConfig: ToolsConfig;
  apiKey: string;
  conversationId: string;
  instanceId: string;
  phone: string;
  contactId: string;
  businessHoursStartHour?: number;
  businessHoursEndHour?: number;
  sandbox?: boolean;
  /** Modo noite: sem requestHuman/createTask (impede novo encaminhamento). */
  afterHoursPending?: boolean;
}

function createMockCreateTaskTool() {
  return tool({
    description:
      "Simula a criação de uma tarefa de follow-up comercial. Estamos no Playground de testes — nada é gravado de verdade.",
    inputSchema: z.object({
      type: z.enum(TASK_TYPES),
      description: z.string(),
      due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      priority: z.enum(TASK_PRIORITIES).default("normal"),
      reason: z.string(),
    }),
    execute: async ({ description, due_date }) => {
      return `[SIMULADO] Tarefa seria criada: "${description}" para ${due_date}.`;
    },
  });
}

function createMockRequestHumanTool() {
  return tool({
    description:
      "Simula acionar um consultor humano. Estamos no Playground de testes — nada é gravado de verdade, nenhuma conversa é assumida.",
    inputSchema: z.object({
      motivo: z.enum(HANDOFF_MOTIVOS),
      resumo: z.string(),
      urgencia: z.enum(HANDOFF_URGENCIAS).default("normal"),
    }),
    execute: async ({ motivo }) => {
      return `[SIMULADO] Um consultor seria acionado agora (motivo: ${motivo}).`;
    },
  });
}

function createMockUpdateConversationQualificationTool() {
  return tool({
    description:
      "Simula a atualização de dados de qualificação comercial. Estamos no Playground de testes — nada é gravado de verdade.",
    inputSchema: z.object({
      attendance_type: z.enum(["financing", "consortium", "cash", "workshop"]).optional(),
      summary: z.string().optional(),
    }).passthrough(),
    execute: async () => {
      return "[SIMULADO] Dados de qualificação seriam atualizados agora.";
    },
  });
}

function createMockSendVehiclePhotoTool() {
  return tool({
    description:
      "Simula o envio de uma foto de veículo pelo WhatsApp. Estamos no Playground de testes — nenhuma mensagem real é enviada.",
    // Same input as the real tool, so playground runs exercise the same
    // arguments (a divergent schema here hid whether sem_preco was used).
    inputSchema: z.object({ modelo: z.string(), cor: z.string().optional(), sem_preco: z.boolean().optional() }),
    execute: async ({ modelo, sem_preco }) => {
      const legenda = sem_preco ? "legenda sem preço" : "legenda com preço de catálogo";
      return `[SIMULADO] Foto de "${modelo}" seria enviada pelo WhatsApp agora (${legenda}).`;
    },
  });
}

export function buildToolsForAgent(params: RegistryParams): ToolSet {
  const {
    organizationId,
    agentId,
    toolsConfig,
    apiKey,
    conversationId,
    instanceId,
    phone,
    contactId,
    businessHoursStartHour,
    businessHoursEndHour,
    sandbox,
    afterHoursPending,
  } = params;
  const tools: ToolSet = {};

  if (toolsConfig.search_knowledge) {
    tools.searchKnowledge = createSearchKnowledgeTool(organizationId, agentId, apiKey);
  }

  if (toolsConfig.search_faq) {
    tools.searchFaq = createSearchFaqTool(agentId);
  }

  if (toolsConfig.send_catalog_photo) {
    tools.searchCatalog = createSearchCatalogTool();
    tools.sendVehiclePhoto = sandbox
      ? createMockSendVehiclePhotoTool()
      : createSendVehiclePhotoTool({ conversationId, organizationId, instanceId, phone });
  }

  if (toolsConfig.send_registered_image) {
    tools.sendRegisteredImage = sandbox
      ? createMockSendRegisteredImageTool(() => loadDraftImages(agentId))
      : createSendRegisteredImageTool({ conversationId, organizationId, instanceId, phone }, () => loadPublishedImages(agentId));
  }

  if (toolsConfig.create_task && !afterHoursPending) {
    tools.createTask = sandbox
      ? createMockCreateTaskTool()
      : createCreateTaskTool({ contactId, conversationId, organizationId });
  }

  if (toolsConfig.request_human && !afterHoursPending) {
    tools.requestHuman = sandbox
      ? createMockRequestHumanTool()
      : createRequestHumanTool({
          contactId,
          conversationId,
          organizationId,
          instanceId,
          phone,
          businessHoursStartHour: businessHoursStartHour ?? DEFAULT_FOLLOWUP_AUTOMATICO.janela_inicio_hora,
          businessHoursEndHour: businessHoursEndHour ?? DEFAULT_FOLLOWUP_AUTOMATICO.janela_fim_hora,
        });
  }

  if (toolsConfig.update_qualification) {
    tools.updateQualification = sandbox
      ? createMockUpdateConversationQualificationTool()
      : createUpdateConversationQualificationTool({ contactId, conversationId, organizationId });
  }

  // Só leitura: igual no sandbox (o sandbox só deixa de gravar consultas sem regra).
  if (toolsConfig.consult_consorcio) {
    tools.consultarConsorcio = createConsultConsorcioTool({ organizationId, sandbox });
  }

  if (toolsConfig.consult_liberacred) {
    tools.consultarLiberaCred = createConsultLiberaCredTool({ organizationId });
  }

  return markLastToolCacheable(tools);
}

// Anthropic's prompt cache_control is a prefix marker: caching it on the
// last tool definition caches every tool definition before it too, as one
// contiguous block — no need to mark each tool individually. Which tool
// ends up last depends on toolsConfig, so this is resolved after all the
// conditional registration above rather than hardcoded to one tool name.
// The tool set only changes when someone edits Configurações, so this
// block is static across every message of every conversation for an agent.
function markLastToolCacheable(tools: ToolSet): ToolSet {
  const names = Object.keys(tools);
  if (names.length === 0) return tools;
  const lastName = names[names.length - 1];
  const lastTool = tools[lastName];
  return {
    ...tools,
    [lastName]: {
      ...lastTool,
      providerOptions: {
        ...lastTool.providerOptions,
        anthropic: { cacheControl: { type: "ephemeral" } },
      },
    },
  };
}
