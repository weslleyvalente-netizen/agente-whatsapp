import type { TaskPriorityScoreWeights } from "../task-priority-score.js";

export type OrganizationPlan = "free" | "pro" | "enterprise";

export type MemberRole = "owner" | "admin" | "agent";

export type InvitationStatus = "pending" | "accepted" | "expired";

export interface Organization {
  id: string;
  name: string;
  slug: string;
  plan: OrganizationPlan;
  settings: OrganizationSettings;
  created_at: string;
  updated_at: string;
}

export interface OrganizationSettings {
  // Só === true liga o envio de áudio do vendedor no chat do CRM.
  seller_audio_enabled?: boolean;
  // Só === true liga o novo layout de conversas estilo WhatsApp na caixa de entrada.
  inbox_whatsapp_layout_enabled?: boolean;
  // Só === true permite ao vendedor enviar anexos (imagem/documento) no chat do CRM.
  seller_attachments_enabled?: boolean;
  sales_workspace_enabled?: boolean;
  sales_action_queue_enabled?: boolean;
  /** Piloto de atendimento de carta contemplada; desligado por padrão. */
  sales_attendance_pilot_enabled?: boolean;
  sales_qualified_handoff_task_enabled?: boolean;
  sales_auto_pipeline_enabled?: boolean;
  sales_opportunity_freeze_enabled?: boolean;
  sales_low_intent_cadence_enabled?: boolean;
  sales_low_intent_cadence_started_at?: string;
  sales_low_intent_final_delay_hours?: number;
  sales_low_intent_closing_message?: string;
  // Cliente que volta depois de negócio fechado: card novo só com intenção comercial. Desligada por padrão;
  // modo 'shadow' (padrão) só grava a decisão em returning_customer_decisions; 'write' cria o card.
  returning_customer_card_enabled?: boolean;
  returning_customer_card_mode?: "shadow" | "write";
  // Gatilhos anteriores a este instante nunca são avaliados (sem varredura retroativa ao ligar).
  returning_customer_card_started_at?: string;
  // Encerramento automático depois de 3 follow-ups sem resposta. Desligado por padrão.
  no_reply_closure_enabled?: boolean;
  no_reply_closure_started_at?: string;
  no_reply_closure_wait_hours?: number;
  scheduled_ad_closure_enabled?: boolean;
  // Cancela, uma vez por dia, tarefas automáticas de silêncio que não precisam de atendimento humano. Desligada por padrão.
  silence_task_auto_retire_enabled?: boolean;
  silence_task_auto_retire_days?: number;
  // Tamanho da lista "Hoje"; o restante fica na reserva. Padrão 15.
  today_list_limit?: number;
  scheduled_ad_closure_batch?: import('../ad-closure.js').ScheduledAdClosureBatch;
  // Distribuição de leads (rodízio). Desligada por padrão.
  lead_distribution_enabled?: boolean;
  lead_distribution_activated_at?: string;
  lead_sla_minutes?: number;
  // Escalada de lead da carteira (dono existente / atribuição manual) sem resposta: aviso ao dono ao estourar o SLA (1x) e passa ao próximo vendedor aos 2x o SLA. Desligada por padrão.
  // Cria um negócio no funil quando a IA encaminha para humano e o contato não tem negócio. Ligado a menos que seja false explícito.
  handoff_card_enabled?: boolean;
  sla_alert_escalation_enabled?: boolean;
  /** Push aos gestores (owner/admin) quando uma conversa ENTRA em exceção de distribuição (uma vez por entrada). Opt-in: só com `true` (e com push ligado). */
  exception_manager_push_enabled?: boolean;
  // P0a (exceção de SLA): TUDO desligado por padrão. `exception_alerts_mode` off|shadow|on (só "on" envia; "shadow" só registra o que enviaria).
  // `exception_alerts_activated_at` (ISO) é obrigatório para qualquer aviso: exceções criadas ANTES dele nunca geram aviso (sem retroativo).
  // Os DESTINATÁRIOS não ficam aqui (qualquer membro lê settings): ver tabela exception_alert_recipients (só service role).
  exception_alerts_mode?: "off" | "shadow" | "on";
  exception_alerts_activated_at?: string;
  // Painel de triagem (urgentes / respondidas / obsoletas). Ausente/false = painel antigo, sem mudança visual.
  exception_triage_panel_enabled?: boolean;
  /** Fase C: resposta do vendedor (record_human_message) fecha a exceção aberta da conversa como "answered_by_seller". Ausente/false = como hoje. */
  exception_auto_resolve_enabled?: boolean;
  /** Fase C: encaminhamento repetido com atendimento humano ativo (aceito + mensagem do vendedor nas últimas 24 h) não reinicia o rodízio. Ausente/false = como hoje. */
  repeat_handoff_keeps_assignment_enabled?: boolean;
  // ISO: quando a chave acima foi ligada. A escalada só considera estouros posteriores a isto (e de no máximo 24 h).
  sla_alert_escalation_activated_at?: string;
  owner_lookback_days?: number;
  /** Ativação explícita (somente `true` liga; ausente/false = desligada): cliente que volta e abre conversa nova mantém o vendedor anterior. */
  returning_customer_owner_enabled?: boolean;
  /** Ativação explícita (somente `true` liga): financiamento de TESTES (propostas fictícias, tabelas financing_*). Independe do financiamento manual. */
  financing_mock_enabled?: boolean;
  business_calendar?: import("../business-calendar.js").BusinessCalendar;
  // Modo noite: depois de um requestHuman fora do horário comercial a IA continua respondendo (sem requestHuman) até um humano responder. Desligado por padrão.
  ai_after_hours_pending_enabled?: boolean;
  // Modo sombra da distribuição (registra o que faria, sem atribuir de fato).
  lead_distribution_shadow_enabled?: boolean;
  // Isolamento por vendedor no banco (RLS). Desligado por padrão: com ele ligado, um vendedor não lê nem altera o que é de outro vendedor.
  seller_isolation_enabled?: boolean;
  // Notificações push (PWA) para vendedores. Desligado por padrão (ausente = desligado).
  push_notifications_enabled?: boolean;
  /** Alerta push (vendedor + gestores) quando uma mensagem comercial esgota as tentativas de envio. Opt-in: só com `true` (e com push ligado). */
  send_failure_alerts_enabled?: boolean;
  /** Cria também uma tarefa persistente no CRM ("Mensagem não enviada") para o responsável/gestores, sem depender de push. Opt-in. */
  send_failure_tasks_enabled?: boolean;
  /** Varredura periódica: falhas definitivas das últimas 72 h que ainda não geraram aviso/tarefa (queda no meio do caminho, tarefa que falhou, flags ligadas depois). Exige send_failure_tasks_enabled. Opt-in. */
  send_failure_reconcile_enabled?: boolean;
  // Varredura de cliente sem resposta: reenvia à IA a última mensagem que ficou sem resposta e avisa o responsável. Desligado por padrão.
  unanswered_lead_sweep_enabled?: boolean;
  /** Tela inicial "Precisam de resposta" (cliente aguardando resposta + lead sem primeiro atendimento). Opt-in: só `true` liga; ausente/false preserva o bloco "Tarefas urgentes". */
  needs_reply_queue_enabled?: boolean;
  /** "Sem retorno do cliente" na fila do gestor (negócio aberto sem dono em que a última mensagem foi nossa). Só leitura. Ausente/false = desligado. Exige o gestor em needs_reply_queue_user_ids. */
  unowned_stalled_queue_enabled?: boolean;
  /** Minutos sem retorno do cliente para entrar na lista (30–1440; padrão 120). */
  unowned_stalled_queue_minutes?: number;
  /** Piloto da fila "Precisam de resposta": ids de usuário (auth) que recebem a fila. Exige needs_reply_queue_enabled === true. Ausente/vazio = ninguém. */
  needs_reply_queue_user_ids?: string[];
  // Lembrete "Cutucar cliente": tarefa ao vendedor dono quando ele falou por último e o cliente sumiu (1, 3 e 7 dias úteis). Desligado por padrão.
  customer_nudge_enabled?: boolean;
  /** Rotina "commitments" (5 min): lembrete interno de proposta em 30 min e promessas do vendedor com prazo. Desenho 2026-11-22. */
  commitments_enabled?: boolean;
  /** Prazo padrão (min úteis) da promessa "vou verificar / te retorno". 15–600; padrão 120. */
  promise_default_minutes?: number;
  /** Cliente que escreveu e ninguém respondeu (nem a IA), sem dono: entra no rodízio. */
  escape_distribution_enabled?: boolean;
  /** Contato @lid antigo assume o número real quando o próprio WhatsApp manda o par. */
  lid_auto_merge_enabled?: boolean;
  /** Cards "Urgente" (cliente esperando a loja) no topo de "Cliente respondeu". */
  urgent_cards_enabled?: boolean;
  // "Cutucar cliente" com a consolidação de tarefas por negócio ligada: o lembrete vira UMA pendência na tarefa consolidada do negócio.
  // Só === true liga; sem ele, org com consolidação ligada continua sem cutucar (comportamento anterior, sem disparo na implantação).
  customer_nudge_consolidated_enabled?: boolean;
  // Linha de corte (ISO) da ativação gradual: só conta mensagem do vendedor enviada a partir dela. Ausente = sem corte.
  customer_nudge_baseline_at?: string;
  // Teto de pendências novas por execução (a cada 30 min). Ausente = 25.
  customer_nudge_max_new_per_run?: number;
  // Sincroniza "Aguardando"/próxima ação só quando a mudança de responsabilidade é comprovada. Só === true liga.
  waiting_on_sync_enabled?: boolean;
  // Botão "Sugerir mensagem" no card do funil (primeiro atendimento e follow-up, texto gerado por IA e editado pelo vendedor). Desligado por padrão: só === true liga.
  seller_message_suggestion_enabled?: boolean;
  max_documents: number;
  max_agents: number;
  max_instances: number;
  // Minutes of human-takeover inactivity before the AI agent auto-resumes.
  // `null` disables auto-resume entirely — takeover then only ends when a
  // human explicitly hands the conversation back via "Devolver ao Agente".
  // `undefined` (orgs that haven't configured this yet) falls back to
  // DEFAULT_HUMAN_TAKEOVER_TIMEOUT_MINUTES.
  human_takeover_timeout_minutes?: number | null;
  // Minutes to wait for a human reply after a requestHuman-originated
  // handoff before raising a "handoff sem resposta" alert in the panel.
  // `undefined` falls back to DEFAULT_HANDOFF_UNANSWERED_ALERT_MINUTES.
  handoff_unanswered_alert_minutes?: number;
  // user_id assigned to a conversation when requestHuman activates takeover
  // and no one is assigned yet. No hardcoded person — each org configures
  // its own default in Configurações. `null`/`undefined` means the handoff
  // still activates takeover but leaves assigned_to unset.
  default_handoff_assignee_id?: string | null;
  // Digits-only WhatsApp number (Evolution format) notified on every
  // requestHuman handoff. Optional — omitted/null disables the notification.
  handoff_notification_phone?: string | null;
  // Digits-only WhatsApp number (com DDI) que recebe SOMENTE os alertas do sistema (silêncio de clientes,
  // Redis fora, WhatsApp desconectado). Separado de handoff_notification_phone, que avisa a cada handoff.
  // Vazio/null: só a faixa no painel, sem WhatsApp.
  health_alert_phone?: string | null;
  // Recuperação automática: a cada 5 min a API compara o que a Evolution guardou nas últimas 2 h com o CRM e reenvia o que faltou
  // (WhatsApp "conectado mas surdo"). Só roda com true; desligada por padrão.
  auto_recover_messages_enabled?: boolean;
  // Monitor da conexão do Evolution: a cada 5 min grava estado e horários em evolution_connection_observations. Desligado por padrão.
  evolution_monitor_enabled?: boolean;
  /** Alerta de conexão muda (Evolution 'open' sem receber mensagens de clientes): "off" (padrão/ausente), "shadow" (só registra o que enviaria, sem notificar) ou "on" (registra e avisa gestores por push, canal independente do WhatsApp). Qualquer outro valor = off. */
  silent_connection_alert_mode?: "off" | "shadow" | "on";
  /** Monitor de saúde do provedor (UAZAPI): conexão, mensagens na UAZAPI que não chegaram ao CRM, webhook parado e fila represada. "off" (padrão/ausente), "shadow" (só registra em silent_connection_alerts, sem notificar) ou "on" (registra e avisa gestores por push). Qualquer outro valor = off. */
  provider_health_monitor_mode?: "off" | "shadow" | "on";
  /** Proteção contra mensagem atrasada de cliente (lote entregue depois de queda da conexão): "off" (padrão/ausente), "shadow" (só registra; a IA responde como hoje) ou "on" (a IA NÃO responde a mensagem mais velha que o limite; chama humano). Qualquer outro valor = off. */
  stale_message_guard_mode?: "off" | "shadow" | "on";
  /** Idade máxima (min, 5–1440, padrão 20) pelo timestamp original do WhatsApp para a mensagem ainda ser tratada como atual. */
  stale_message_guard_minutes?: number;
  // See greeting-filter.ts (isGreetingOrShortConfirmation). Optional: orgs
  // that haven't configured this yet fall back to
  // DEFAULT_GREETING_FILTER_ENABLED / DEFAULT_GREETING_WORDS /
  // DEFAULT_GREETING_MAX_LENGTH.
  takeover_greeting_filter_enabled?: boolean;
  takeover_greeting_words?: string[];
  takeover_greeting_max_length?: number;
  // Fase 2 (triagem de tarefas) — todas `undefined`/`false` por padrão, sem
  // efeito até a organização ligar explicitamente em Configurações.
  // item 1(a): liga o vínculo automático de opportunity_id em tarefas novas.
  task_auto_link_opportunity_enabled?: boolean;
  // item 2: liga a consolidação por oportunidade (lista de pendências) em
  // vez da dedup por tipo de hoje.
  task_consolidation_by_opportunity_enabled?: boolean;
  // item 3: liga o encerramento automático de awaiting_customer_cpf/data.
  task_auto_close_awaiting_customer_enabled?: boolean;
  // item 4: override opcional dos pesos do score — ausente usa
  // DEFAULT_TASK_PRIORITY_SCORE_WEIGHTS.
  task_priority_score_weights?: Partial<TaskPriorityScoreWeights>;
  // item 5: liga a checagem/criação de tarefas de retomada do LiberaCred.
  libera_cred_resumption_enabled?: boolean;
  // item 5(a): só considera oportunidades cujo contato interagiu nos
  // últimos N dias. Ausente usa DEFAULT_LIBERA_CRED_RESUMPTION_CONFIG.
  libera_cred_resumption_window_days?: number;
  // item 5(a): idade máxima (dias) da tabela de planos antes de ser
  // considerada desatualizada.
  libera_cred_table_max_age_days?: number;
  // item 5(c): máximo de tarefas de retomada NOVAS criadas por dia (não
  // conta escalonamentos de tarefas já existentes).
  libera_cred_resumption_daily_limit?: number;

  // Follow-up direto da tarefa — todas `undefined`/`false` por padrão,
  // mesmo padrão de rollout das fases anteriores.
  // Chave mestra: sem ela ligada, as rotas de sugestão/envio recusam.
  task_followup_enabled?: boolean;
  // Por padrão, enviar um follow-up NÃO ativa is_human_takeover (a Helena
  // continua respondendo normalmente). A organização pode ligar para exigir
  // handoff humano depois de qualquer follow-up manual.
  task_followup_takeover_on_send?: boolean;
  // Anti-ban: contados por evolution_instance_id, não por organização — ver
  // task-followup-throttle.ts. Ausente usa DEFAULT_TASK_FOLLOWUP_CONFIG.
  task_followup_min_interval_seconds?: number;
  task_followup_daily_limit?: number;
  // Limite de vezes que "Gerar outra" pode ser usado numa mesma tarefa.
  task_followup_max_regenerations?: number;
  // Coordenação com a cadência automática de 1h/23h (Helena) — ver
  // packages/shared/src/task-followup-coordination.ts. Ausente usa
  // DEFAULT_TASK_FOLLOWUP_CONFIG.
  task_followup_min_hours_since_last_touch?: number;
  task_followup_max_touches_without_reply?: number;
}

export interface OrganizationMember {
  id: string;
  organization_id: string;
  user_id: string;
  role: MemberRole;
  created_at: string;
  updated_at: string;
}

export interface OrganizationInvitation {
  id: string;
  organization_id: string;
  email: string;
  role: Exclude<MemberRole, "owner">;
  invited_by: string;
  status: InvitationStatus;
  expires_at: string;
  created_at: string;
}

export type IgnoredContactRetentionMode = "no_store" | "minimal_record";

export interface OrganizationIgnoredContact {
  id: string;
  organization_id: string;
  phone: string;
  label: string | null;
  retention_mode: IgnoredContactRetentionMode;
  created_by: string | null;
  created_at: string;
}

export interface OrganizationSecret {
  id: string;
  organization_id: string;
  provider: LLMProvider;
  encrypted_key: string;
  created_at: string;
  updated_at: string;
}

export type LLMProvider = "openai" | "anthropic" | "google";
