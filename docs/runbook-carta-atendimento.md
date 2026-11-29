# Fila de atendimento: todos os funis

Flag: `organizations.settings.sales_attendance_pilot_enabled`, somente JSON `true` ativa. Desligada por padrão. Tela: Configurações → Distribuição → Fila de atendimento em três colunas (gestor).

## Entrega

1. Aplicar `20261128152946_sales_attendance_pilot.sql` após revisar e aprovar a publicação. Migração aditiva: log com RLS, RPCs restritas a service_role. Não altera dados históricos nem liga a flag.
2. Publicar API, worker e web juntos, mantendo a flag desligada. Não fazer push direto na main: o deploy é automático.
3. Conferir saúde dos serviços e testes; ativar primeiro em organização de teste. Só depois, sob autorização, ativar na organização de produção.
4. Abrir Fila de atendimento · todos os funis: três colunas; carteira/retornos futuros fora delas. Todos os funis compartilham os três grupos; Etapas comerciais preserva a visão comercial por modalidade. Pesquisa global continua disponível.
5. Testar lead novo, pergunta após atendimento, pergunta >24h, envio falho/pendente, retorno futuro, pergunta em congelamento, mais de um negócio e negócio sem dono. Conferir isolamento entre vendedores e organizações.
6. No card, registrar Enviei opções (carta), Enviei proposta (veículo) ou Enviei simulação (consórcio): avanço e retorno devem aparecer juntos no histórico. Repetir a solicitação com a mesma chave não cria evento nem retorno duplicado. Prazo sugerido: abertura do próximo dia útil no calendário da organização; ajustável dentro do expediente. O botão não envia mensagem ao cliente.

## Comportamento

- Ações fixas ficam dentro do chat, fora da rolagem das mensagens. As ações específicas de cada modalidade atuam somente no negócio aberto selecionado. Não regridem etapa; transferência não marca ganho.
- Retorno usa `next_action_due_date` e horário exato em `sales_attendance_actions`. Não cria tarefa redundante. Sem nenhuma data, atendimento humano anterior volta no próximo dia útil como Definir próximo passo, para não depender do vendedor lembrar de agendar.
- Tarefas legadas abertas continuam como motivos da fila; nenhuma é excluída. O worker não cria novo customer_nudge nos negócios cobertos pela nova fila. A flag desligada mantém o comportamento anterior.
- Assumir não é atendimento. Mensagem humana só conta com `evolution_message_id` e sem `send_failed_at`/`after_hours_pending`. Uma declaração manual de envio, inclusive por celular, não equivale a prova de entrega.
- A leitura de mensagens é por contato em lotes de 100; carteira, tarefas e log são paginados. Filtrar dono antes de ler mensagens. Ignorados são excluídos por comparação normalizada de telefone.
- Perguntas novas prevalecem sobre congelamento na visualização; o congelamento e as proteções de envio permanecem intactos. Para antecipar uma retomada congelada, reagendar/descongelar explicitamente no negócio.
- A IA não fecha a pendência humana apenas por mandar texto. Sem resultado estruturado verificável, a fila pede revisão do vendedor. Recusa/adiamento inequívocos não geram retomada automática; casos ambíguos continuam consultáveis. Não existe reconhecimento completo de spam ou de intenção por esta entrega.
- O piloto não traz busca de estoque de cartas, envio automático de propostas, fechamento automático ou novos avisos por WhatsApp/push. O avanço automático por interpretação da conversa fica desabilitado; ações explícitas registram o progresso.

## Reversão

Desligar a flag devolve o painel e o worker ao comportamento anterior. Retornos e evidências já registrados permanecem. Não apagar tabelas para rollback operacional: o histórico é necessário para auditoria. Para remover código e migração definitivamente, exportar o log e preservar os retornos; remover as duas funções e o log somente após aprovação específica.

## Medição

Comparar espera útil por resposta, novos sem primeiro atendimento, retornos vencidos e proporção de propostas com próximo passo definido. Separar backlog anterior do que entrou durante o piloto. Não chamar candidatos da fila de vendas perdidas nem usar cartões movidos como produtividade.

## Compatibilidade de reagendamento e mensagens

O horário exato do log só prevalece enquanto sua data local coincide com next_action_due_date. Reagendar pelo formulário existente substitui a data antiga, sem ressuscitar cobrança histórica. A leitura marca histórico truncado para revisão, sem apagar uma pergunta antiga por limitação de payload. Aceites curtos como Sim e Isso continuam pedindo resposta; a fila não os trata como simples agradecimento.

Lembretes genéricos de acompanhamento criados antes da ação programada não reabrem o cartão antes do novo prazo. A tarefa antiga permanece no histórico; documento/CPF pendente e pendência adicionada depois da ação continuam cobrando normalmente. Financiamento trata aprovação, reprovação e nova análise como ramificações; após aprovação a ação principal é formalização, nunca reprovação. Agendamento para hoje respeita o horário exato, inclusive no espelho de waiting_on_until.

## Evidência de validação local (29/11)

Suíte completa com pacotes sequenciais e até dois workers por pacote passou sem falhas. Após correções finais, 39 testes específicos da política, 14 testes SQL e 3 testes de renderização passaram; typecheck em todos os pacotes. Revisão independente concluída. Prévia local com dados fictícios conferida em desktop/celular, sem rolagem horizontal e com ações preservadas ao rolar mensagens. A rota temporária de preview foi removida; screenshots são artefatos, não telas publicadas.

## Compatibilidade com o CRM atual

Integração local sobre origin/main dc2c9bd (#131), preservando anulação de negócio, responsáveis do rodízio e rotinas de retorno existentes. Promessas explícitas (commitment_kind=return_customer) não são suprimidas por um reagendamento genérico e respeitam due_time. A rotina de compromissos continua registrando propostas e métricas; só deixa de gerar outro lembrete genérico de proposta quando a nova fila cobre um negócio aberto. Propostas sem negócio mantêm o fallback antigo. Encaminhamentos sistema_sem_resposta entram na coluna de primeiro atendimento.

Validação após integrar #131: API 1271, web 285, shared 976 e worker 666 testes passaram; 43 testes focais de banco passaram (incluindo a migração nova e coordenação de lembretes). Typecheck global sem erros. O teste de integração de push com PGlite também passou após instalar dependências do lockfile atualizado.

## Revisão pré-ativação com dados reais

Ver `validacao-fila-atendimento-2026-11-29.md`. A leitura de conversas inclui contexto terminal para preservar recusas; só open/waiting entram como mensagem atual. Pedido real sem handoff não fica indefinidamente apenas com a IA, e conversa encerrada com negócio aberto exige revisão do próximo passo, sem envio ou encerramento automático. Sem data/tarefa, a regra aguarda a próxima abertura de dia útil. Revisar os 49 negócios sem dono antes de atribuição histórica; a nova tela os expõe ao gestor.
