import type { FastifyInstance } from "fastify";
import { createInstanceSchema, updateInstanceSchema } from "@aula-agente/shared";
import { getAdminClient } from "@aula-agente/database";
import {
  getInstancesByOrganization,
  getInstanceById,
  createInstance as createInstanceRecord,
  updateInstance,
  deleteInstance as deleteInstanceRecord,
} from "@aula-agente/database";
import {
  createInstance as createEvolutionInstance,
  getInstanceStatus,
  getInstanceQrCode,
  deleteInstance as deleteEvolutionInstance,
  logoutInstance,
} from "../../services/evolution.service.js";
import { decryptInstanceToken, uazapiStatus } from "@aula-agente/agent-runtime";
import { authMiddleware } from "../../middleware/auth.js";

// O token da UAZAPI (cifrado) nunca sai pela API.
function withoutProviderToken<T extends Record<string, unknown>>(row: T): Omit<T, "provider_token_encrypted"> {
  const { provider_token_encrypted: _omit, ...rest } = row;
  return rest;
}

export default async function instanceRoutes(app: FastifyInstance) {
  // All routes require auth
  app.addHook("preHandler", authMiddleware);

  // List instances for an organization
  app.get<{ Params: { organizationId: string } }>(
    "/organizations/:organizationId/instances",
    async (request, reply) => {
      const { organizationId } = request.params;
      const membership = request.user.memberships.find(
        (m) => m.organization_id === organizationId
      );
      if (!membership) return reply.status(403).send({ error: "Access denied" });

      const db = getAdminClient();
      const instances = await getInstancesByOrganization(db, organizationId);
      return (instances ?? []).map((i: Record<string, unknown>) => withoutProviderToken(i));
    }
  );

  // Create instance
  app.post<{ Params: { organizationId: string } }>(
    "/organizations/:organizationId/instances",
    async (request, reply) => {
      const { organizationId } = request.params;
      const membership = request.user.memberships.find(
        (m) => m.organization_id === organizationId && m.role !== "agent"
      );
      if (!membership) return reply.status(403).send({ error: "Admin access required" });

      const parseResult = createInstanceSchema.safeParse(request.body);
      if (!parseResult.success) {
        return reply.status(400).send({ error: parseResult.error.issues });
      }

      const { instance_name } = parseResult.data;
      const apiInternalUrl = process.env.API_INTERNAL_URL || `http://localhost:${process.env.API_PORT || 3001}`;
      const webhookUrl = `${apiInternalUrl}/webhooks/evolution`;

      // Create in Evolution API
      const evolutionResult = await createEvolutionInstance(instance_name, webhookUrl);

      // Save to database
      const db = getAdminClient();
      const instance = await createInstanceRecord(db, {
        organization_id: organizationId,
        instance_name,
        instance_id: evolutionResult.instance?.instanceName || instance_name,
        webhook_url: webhookUrl,
      });

      return reply.status(201).send(withoutProviderToken(instance as unknown as Record<string, unknown>));
    }
  );

  // Get instance status
  app.get<{ Params: { instanceId: string } }>(
    "/instances/:instanceId/status",
    async (request, reply) => {
      const db = getAdminClient();
      const instance = await getInstanceById(db, request.params.instanceId);

      const membership = request.user.memberships.find(
        (m) => m.organization_id === instance.organization_id
      );
      if (!membership) return reply.status(403).send({ error: "Access denied" });

      // UAZAPI: o estado vem do provedor da própria instância (consultar a Evolution devolveria "desconectada" e gravaria isso no banco).
      // Se a UAZAPI não responder, devolve o que está gravado e NÃO altera o banco (falha de consulta não é desconexão).
      const inst = instance as unknown as { provider?: string | null; provider_token_encrypted?: string | null };
      if (inst.provider === "uazapi") {
        let state: string | null = null;
        try {
          if (inst.provider_token_encrypted) {
            const live = await uazapiStatus(decryptInstanceToken(inst.provider_token_encrypted));
            state = live.status === "connected" ? "open" : live.status === "connecting" ? "connecting" : "close";
          }
        } catch { state = null; }
        if (state === null) return { ...withoutProviderToken(instance as unknown as Record<string, unknown>), live: null };
        const uStatus = state === "open" ? "connected" : "disconnected";
        if (uStatus !== instance.status) await updateInstance(db, instance.id, { status: uStatus });
        return { ...withoutProviderToken(instance as unknown as Record<string, unknown>), status: uStatus, live: { instance: { state } } };
      }
      const status = await getInstanceStatus(instance.instance_name);

      // Sync status to DB. phone_number is checked independently of the
      // status transition — otherwise a phone number that arrives after the
      // status already reads "connected" (or wasn't captured on the first
      // open) never gets persisted on subsequent checks.
      const newStatus = status?.instance?.state === "open" ? "connected" : "disconnected";
      const newPhoneNumber = status?.instance?.phoneNumber || instance.phone_number;
      if (newStatus !== instance.status || newPhoneNumber !== instance.phone_number) {
        await updateInstance(db, instance.id, {
          status: newStatus,
          phone_number: newPhoneNumber,
        });
      }

      return { ...withoutProviderToken(instance as unknown as Record<string, unknown>), status: newStatus, phone_number: newPhoneNumber, live: status };
    }
  );

  // Get QR code
  app.get<{ Params: { instanceId: string } }>(
    "/instances/:instanceId/qrcode",
    async (request, reply) => {
      const db = getAdminClient();
      const instance = await getInstanceById(db, request.params.instanceId);

      const membership = request.user.memberships.find(
        (m) => m.organization_id === instance.organization_id && m.role !== "agent"
      );
      if (!membership) return reply.status(403).send({ error: "Admin access required" });

      const qrData = await getInstanceQrCode(instance.instance_name);
      return qrData;
    }
  );

  // Update instance (assign agent)
  app.patch<{ Params: { instanceId: string } }>(
    "/instances/:instanceId",
    async (request, reply) => {
      const db = getAdminClient();
      const instance = await getInstanceById(db, request.params.instanceId);

      const membership = request.user.memberships.find(
        (m) => m.organization_id === instance.organization_id && m.role !== "agent"
      );
      if (!membership) return reply.status(403).send({ error: "Admin access required" });

      const parseResult = updateInstanceSchema.safeParse(request.body);
      if (!parseResult.success) {
        return reply.status(400).send({ error: parseResult.error.issues });
      }

      const updated = await updateInstance(db, instance.id, parseResult.data);
      return withoutProviderToken(updated as unknown as Record<string, unknown>);
    }
  );

  // Delete instance
  app.delete<{ Params: { instanceId: string } }>(
    "/instances/:instanceId",
    async (request, reply) => {
      const db = getAdminClient();
      const instance = await getInstanceById(db, request.params.instanceId);

      const membership = request.user.memberships.find(
        (m) => m.organization_id === instance.organization_id && m.role === "owner"
      );
      if (!membership) return reply.status(403).send({ error: "Owner access required" });

      // Delete from Evolution API
      try {
        await deleteEvolutionInstance(instance.instance_name);
      } catch (err) {
        request.log.warn({ err }, "Failed to delete instance from Evolution API");
      }

      await deleteInstanceRecord(db, instance.id);
      return reply.status(204).send();
    }
  );

  // Logout instance
  app.post<{ Params: { instanceId: string } }>(
    "/instances/:instanceId/logout",
    async (request, reply) => {
      const db = getAdminClient();
      const instance = await getInstanceById(db, request.params.instanceId);

      const membership = request.user.memberships.find(
        (m) => m.organization_id === instance.organization_id && m.role !== "agent"
      );
      if (!membership) return reply.status(403).send({ error: "Admin access required" });

      await logoutInstance(instance.instance_name);
      await updateInstance(db, instance.id, { status: "disconnected" });

      return { ok: true };
    }
  );
}
