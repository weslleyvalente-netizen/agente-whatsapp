import { createTaskWithDedup, getConversationById } from "@aula-agente/database";
import { toISODateInTimeZone } from "@aula-agente/shared";
import type { SupabaseClient } from "@aula-agente/database";

/** Creates the seller's last-call task before a final AI message is queued. */
export async function ensureFinalCallTask(
  db: SupabaseClient,
  input: { organizationId: string; conversationId: string; opportunityId: string | null; now?: Date },
): Promise<void> {
  if (!input.opportunityId) throw new Error("Final call requires a linked open opportunity");
  const conversation = await getConversationById(db, input.conversationId);
  if (conversation.organization_id && conversation.organization_id !== input.organizationId) {
    throw new Error("Final call conversation belongs to another organization");
  }
  const { data: opportunity, error: opportunityError } = await db.from("opportunities").select("id,contact_id,owner_id,status")
    .eq("id", input.opportunityId).eq("organization_id", input.organizationId).single();
  if (opportunityError) throw opportunityError;
  if (opportunity.status !== "open" || opportunity.contact_id !== conversation.contact_id) {
    throw new Error("Final call opportunity is not open for this contact");
  }

  let ownerId: string | null = opportunity.owner_id;
  if (!ownerId && conversation.assigned_to) {
    const { data: rep, error } = await db.from("sales_reps").select("user_id")
      .eq("organization_id", input.organizationId).eq("user_id", conversation.assigned_to).maybeSingle();
    if (error) throw error;
    ownerId = rep?.user_id ?? null;
    if (ownerId) {
      const { error: updateError } = await db.from("opportunities").update({ owner_id: ownerId, owner_assigned_at: new Date().toISOString() })
        .eq("id", opportunity.id).eq("organization_id", input.organizationId).is("owner_id", null);
      if (updateError) throw updateError;
    }
  }
  if (!ownerId) throw new Error("No active seller is assigned to the final call opportunity");

  await createTaskWithDedup(db, {
    organization_id: input.organizationId,
    contact_id: conversation.contact_id,
    conversation_id: conversation.id,
    opportunity_id: opportunity.id,
    type: "final_call",
    description: "Ligar para o cliente hoje. A IA concluiu as tentativas sem resposta. Registrar o resultado e decidir se o negócio continua.",
    reason: "Última tentativa humana após a cadência automática da IA sem resposta.",
    priority: "urgent",
    due_date: toISODateInTimeZone(input.now ?? new Date(), "America/Sao_Paulo"),
    created_by_type: "ai",
    created_by_id: null,
    assignee_type: "human",
    assignee_id: ownerId,
    assign_on_merge: true,
  });
}
