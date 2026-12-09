"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { apiFetch } from "@/lib/api";
import { useOrganization } from "@/providers/organization-provider";
import { OPERATION_LABELS, FUNNEL_STAGES, FUNNEL_STAGE_LABELS } from "@aula-agente/shared";
import type { Operation } from "@aula-agente/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useMyRole } from "@/components/lead-distribution/use-my-role";
import { describeInspection, describeStartResult, formatBrPhone, looksLikePhone, type NumberInspection } from "@/lib/new-opportunity";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

interface ContactOption {
  id: string;
  name: string | null;
  phone: string;
}

interface MemberOption {
  user_id: string;
  email: string;
  role: string;
}

export function OpportunityForm({ operation, onSaved }: { operation: Operation; onSaved: () => void }) {
  const { currentOrg } = useOrganization();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [contactQuery, setContactQuery] = useState("");
  const [contactResults, setContactResults] = useState<ContactOption[]>([]);
  const [selectedContact, setSelectedContact] = useState<ContactOption | null>(null);

  // Cliente novo pelo número: o CRM confirma no WhatsApp, cria contato + conversa no nome do responsável e envia a 1ª mensagem (opcional).
  const [newPhone, setNewPhone] = useState<string | null>(null);
  const [inspection, setInspection] = useState<NumberInspection | null>(null);
  const [checking, setChecking] = useState(false);
  const [contactName, setContactName] = useState("");
  const [firstMessage, setFirstMessage] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  const { userId, role } = useMyRole({ always: true });
  const isManager = role === "owner" || role === "admin";
  const [repNames, setRepNames] = useState<Record<string, string>>({});
  const [members, setMembers] = useState<MemberOption[]>([]);
  const [ownerId, setOwnerId] = useState("");
  const [stage, setStage] = useState(FUNNEL_STAGES[operation][0]);
  const [productModel, setProductModel] = useState("");
  const [nextAction, setNextAction] = useState("");
  const [nextActionDueDate, setNextActionDueDate] = useState("");

  useEffect(() => {
    if (!open || !currentOrg) return;
    apiFetch(`/organizations/${currentOrg.id}/members/display`)
      .then(setMembers)
      .catch(() => setMembers([]));
  }, [open, currentOrg]);

  useEffect(() => {
    if (!open || !currentOrg) return;
    createClient().from("sales_reps").select("user_id, display_name").eq("organization_id", currentOrg.id)
      .then(({ data }) => setRepNames(Object.fromEntries((data ?? []).map((r: { user_id: string; display_name: string }) => [r.user_id, r.display_name]))));
  }, [open, currentOrg]);

  // O responsável já vem preenchido com quem está criando (o gestor pode trocar).
  useEffect(() => {
    if (open && userId && !ownerId) setOwnerId(userId);
  }, [open, userId, ownerId]);

  useEffect(() => {
    if (!newPhone || !currentOrg) { setInspection(null); return; }
    let cancelled = false;
    setChecking(true);
    setInspection(null);
    setError(null);
    apiFetch(`/organizations/${currentOrg.id}/opportunities/check-number`, { method: "POST", body: JSON.stringify({ phone: newPhone }) })
      .then((r: NumberInspection) => { if (!cancelled) setInspection(r); })
      .catch((err: Error) => { if (!cancelled) setError(err.message); })
      .finally(() => { if (!cancelled) setChecking(false); });
    return () => { cancelled = true; };
  }, [newPhone, currentOrg]);

  useEffect(() => {
    if (!contactQuery.trim() || contactQuery.trim().length < 2 || !currentOrg) {
      setContactResults([]);
      return;
    }
    let cancelled = false;
    const supabase = createClient();
    const timeout = setTimeout(async () => {
      const { data } = await supabase
        .from("wa_contacts")
        .select("id, name, phone")
        .eq("organization_id", currentOrg.id)
        .or(`name.ilike.%${contactQuery}%,phone.ilike.%${contactQuery}%`)
        .limit(8);
      if (!cancelled) setContactResults(data || []);
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [contactQuery, currentOrg]);

  function resetForm() {
    setSelectedContact(null);
    setContactQuery("");
    setNewPhone(null);
    setInspection(null);
    setContactName("");
    setFirstMessage("");
    setProductModel("");
    setNextAction("");
    setNextActionDueDate("");
    setOwnerId("");
    setNotice(null);
    setError(null);
  }

  const view = inspection ? describeInspection(inspection) : null;

  async function handleSubmit() {
    if (!selectedContact && !newPhone) {
      setError("Selecione um contato ou digite o número do cliente");
      return;
    }
    if (newPhone && (!view || !view.canSubmit)) {
      setError(checking ? "Aguarde a confirmação do número" : view?.text ?? "Confira o número do cliente");
      return;
    }
    if (!ownerId) {
      setError("Selecione um responsável");
      return;
    }
    if (!nextAction.trim() || !nextActionDueDate) {
      setError("Próxima ação e prazo são obrigatórios");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const fields = { operation, stage, product_model: productModel || null, owner_id: ownerId, next_action: nextAction, next_action_due_date: nextActionDueDate };
      if (newPhone) {
        const r = await apiFetch(`/organizations/${currentOrg!.id}/opportunities/start`, {
          method: "POST",
          body: JSON.stringify({ ...fields, phone: newPhone, contact_name: contactName.trim() || null, first_message: firstMessage.trim() || null }),
        });
        onSaved();
        const result = describeStartResult(r.message);
        if (!result.ok) {
          setNotice(result.text);
          return;
        }
      } else {
        await apiFetch(`/organizations/${currentOrg!.id}/opportunities`, {
          method: "POST",
          body: JSON.stringify({ ...fields, contact_id: selectedContact!.id }),
        });
        onSaved();
      }
      setOpen(false);
      resetForm();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const ownerLabel = (id: string) => {
    const base = repNames[id] ?? members.find((m) => m.user_id === id)?.email ?? "Responsável";
    return id === userId ? `${base} (você)` : base;
  };
  // Vendedor só fica com o próprio negócio; o gestor escolhe qualquer um.
  const ownerOptions = isManager ? members : members.filter((m) => m.user_id === userId);

  return (
    <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) resetForm(); }}>
      <DialogTrigger render={<Button />}>Nova oportunidade</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Nova oportunidade — {OPERATION_LABELS[operation]}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label>Contato</Label>
            {selectedContact ? (
              <div className="flex items-center justify-between rounded border p-2 text-sm">
                <span>{selectedContact.name || selectedContact.phone}</span>
                <Button variant="ghost" size="sm" onClick={() => setSelectedContact(null)}>
                  Trocar
                </Button>
              </div>
            ) : newPhone ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between rounded border p-2 text-sm">
                  <span>Novo contato — {formatBrPhone(newPhone)}</span>
                  <Button variant="ghost" size="sm" onClick={() => setNewPhone(null)}>
                    Trocar
                  </Button>
                </div>
                {checking && <p className="text-xs text-muted-foreground">Confirmando o número no WhatsApp…</p>}
                {view && (
                  <p role={view.tone === "block" ? "alert" : "status"} className={`text-xs ${view.tone === "block" ? "text-red-600" : view.tone === "warn" ? "text-amber-600" : "text-green-700"}`}>
                    {view.text}
                  </p>
                )}
                {inspection?.status === "ok" && !inspection.contact && (
                  <Input value={contactName} onChange={(e) => setContactName(e.target.value)} placeholder="Nome do cliente (opcional)" />
                )}
              </div>
            ) : (
              <>
                <Input
                  value={contactQuery}
                  onChange={(e) => setContactQuery(e.target.value)}
                  placeholder="Buscar por nome ou digitar o telefone com DDD"
                />
                {looksLikePhone(contactQuery) && (
                  <button
                    type="button"
                    className="block w-full rounded p-2 text-left text-sm font-medium hover:bg-muted"
                    onClick={() => {
                      setNewPhone(contactQuery.trim());
                      setContactQuery("");
                      setContactResults([]);
                    }}
                  >
                    Iniciar conversa com {contactQuery.trim()}
                  </button>
                )}
                {contactResults.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className="block w-full rounded p-2 text-left text-sm hover:bg-muted"
                    onClick={() => {
                      setSelectedContact(c);
                      setContactResults([]);
                      setContactQuery("");
                    }}
                  >
                    {c.name || c.phone}
                  </button>
                ))}
              </>
            )}
          </div>
          <div>
            <Label>Estágio inicial</Label>
            <Select value={stage} onValueChange={(v) => v && setStage(v)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {FUNNEL_STAGES[operation].map((s) => (
                  <SelectItem key={s} value={s}>
                    {FUNNEL_STAGE_LABELS[s] ?? s}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label htmlFor="product_model">Modelo</Label>
            <Input id="product_model" value={productModel} onChange={(e) => setProductModel(e.target.value)} />
          </div>
          <div>
            <Label>Responsável</Label>
            <Select value={ownerId} onValueChange={(v) => v && setOwnerId(v)} disabled={!isManager}>
              <SelectTrigger>
                <SelectValue placeholder="Selecione um responsável">
                  {(value: string) => (value ? ownerLabel(value) : "Selecione um responsável")}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {ownerOptions.map((m) => (
                  <SelectItem key={m.user_id} value={m.user_id}>
                    {ownerLabel(m.user_id)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label htmlFor="next_action">Próxima ação</Label>
            <Input id="next_action" value={nextAction} onChange={(e) => setNextAction(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="next_action_due_date">Prazo</Label>
            <Input
              id="next_action_due_date"
              type="date"
              value={nextActionDueDate}
              onChange={(e) => setNextActionDueDate(e.target.value)}
            />
          </div>
          {newPhone && (
            <div>
              <Label htmlFor="first_message">Primeira mensagem (opcional)</Label>
              <Textarea id="first_message" value={firstMessage} onChange={(e) => setFirstMessage(e.target.value)} placeholder="Escreva a mensagem que será enviada ao cliente agora" />
            </div>
          )}
          {error && <p className="text-sm text-red-600">{error}</p>}
          {notice ? (
            <>
              <p role="alert" className="text-sm text-amber-700">{notice}</p>
              <Button onClick={() => { setOpen(false); resetForm(); }} className="w-full">Fechar</Button>
            </>
          ) : (
            <Button onClick={handleSubmit} disabled={saving || checking} className="w-full">
              {newPhone && firstMessage.trim() ? "Salvar e enviar mensagem" : "Salvar"}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
