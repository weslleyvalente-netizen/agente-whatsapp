# Fila única de atendimento e ações comerciais por funil

Desenho aprovado na conversa: “Bora seguir”, com escopo esclarecido pelo usuário em 29/11: **qualquer negócio na fila deve caber em três grupos; ao abrir o card, os botões de avanço variam por funil**. Este documento substitui o recorte inicial de `2026-11-28-carta-contemplada-atendimento-design.md`. Começar a validação comercial por carta contemplada, sem separar a fila diária por modalidade.

## Intenção e contexto

Reduzir o tempo gasto procurando cartões e atualizando etapas. O vendedor trabalha no atendimento e registra a ação onde responde ao cliente. O funil comercial continua separado e não é substituído por uma sequência de pendências.

Leitura de 01/11 até 28/11 às 10h32 BRT: 423 contatos, 437 conversas e 7491 mensagens; 359 tarefas criadas, 61 ainda abertas, 44 vencidas. Nos contatos ativos, 264 negócios abertos, 214 sem data nos campos de retorno, espera, congelamento ou tarefa aberta vinculada. As amostras mostraram perguntas legítimas, cortesia, adiamento, IA e bots; não tratar todo candidato como venda perdida.

## Abordagens

Só reduzir títulos preservaria falhas de classificação e controles escondidos. Substituir o funil comercial eliminaria informação útil para gestão. A direção escolhida é fila comum com três grupos automáticos, mais barra de ações por modalidade junto à resposta.

## Fila comum

1. **Novos para atender:** encaminhamento pendente sem resposta humana confirmada. Clicar em assumir não encerra espera.
2. **Preciso responder:** nova pergunta, documento ou informação que pede ação após atendimento. Sem expiração em 24h. Tem prioridade sobre retorno/congelamento na visualização, preservando proteções de envio e dados agendados.
3. **Retomar hoje:** retorno vencido/de hoje, proposta a acompanhar ou providência que chegou ao prazo. Sem nenhuma data, atendimento humano anterior reaparece no próximo dia útil como Definir próximo passo.

Uma linha por contato, negócios relacionados acessíveis e identificados. A ação comercial atua somente no negócio selecionado. Agendados, sem responsável e carteira continuam acessíveis fora das colunas, sem exclusão nem encerramento automático. Pesquisa global e etapas comerciais preservadas. Mensagens desconhecidas e aceites curtos ambíguos ficam para revisão; cortesia e recusa inequívoca não viram cobrança comercial automática.

Uma pergunta não desaparece porque houve vinte mensagens posteriores ou porque o texto veio cortado. Conteúdo truncado indica necessidade de revisão. Resposta humana confirmada exige id de envio e ausência de falha/pendência de envio. IA não conclui a execução de providência humana apenas por enviar texto genérico.

Conferência de 29/11 com a carteira real: pedido substantivo sem encaminhamento nem atendimento humano, sem data/tarefa e com dono volta para revisão do primeiro atendimento na próxima abertura de dia útil. Negócio aberto sem próximo passo também volta para revisão quando sua conversa já encerrou, preservando o conteúdo terminal para não converter recusa/adiamento em nova cobrança comercial. Ver `docs/validacao-fila-atendimento-2026-11-29.md`.

## Barra junto ao compositor

Etapa atual, ação principal contextual, Agendar retorno e Mais ações. Sempre fora da área rolável das mensagens. Áudio, anexos e digitação continuam acessíveis no celular. Não mostrar todas as etapas lado a lado.

| Funil | Exemplos de ações |
| --- | --- |
| Veículos e elétricos | Defini o perfil, Enviei proposta, Iniciar negociação, Iniciar formalização |
| Consórcio | Defini o perfil, Enviei simulação, Iniciar negociação, Iniciar adesão |
| Financiamento | Solicitei documentos, Solicitar simulação, Enviei para análise bancária, Registrar aprovação/reprovação, Iniciar formalização |
| Libera Cred | Apresentei plano e parcelas, Tratar dúvidas e objeções, Iniciar adesão |
| Carta contemplada | Buscar carta, Enviei opções, Iniciar análise/transferência |

Preservar os identificadores existentes. Permitir pular passos com declaração explícita; não regredir etapa por registro de ação anterior. Iniciar formalização/adesão/transferência não marca ganho. Fechamento usa o fluxo existente com evidência e motivo. Busca de carta e solicitação de simulação registram providência, sem prometer integração ou envio.

## Registro e acompanhamento

Ação explícita gera evidência de autoria, horário e origem manual, sem justificativa genérica obrigatória. Aceita registro de envio pelo celular, sem apresentá-lo como prova de entrega. Ação e retorno ficam em uma transação idempotente: falha parcial reverte tudo; retry não duplica.

Retorno sugerido: abertura do próximo dia útil no calendário da organização, ajustável a horário futuro dentro do expediente. Resposta do cliente antes do prazo volta a Preciso responder. Data/hora exata no log e data comercial no negócio; alteração posterior da data pelo formulário existente substitui o horário antigo. Reenviar proposta pode atualizar o retorno, sem tarefa paralela para o mesmo motivo.

Não gerar novo customer_nudge para o negócio coberto pela fila. Preservar tarefas legadas como motivos consultáveis. Desligar a flag restaura o comportamento anterior. Não introduzir envio automático de mensagens, novas escaladas de dono ou fechamento automático.

## Segurança, rollout e validação

Flag `sales_attendance_pilot_enabled` desligada por padrão. Nova migração aditiva com log RLS e RPCs restritas a service_role; validação de organização, membro, responsável/gestor e modalidade no servidor e no banco. Filtrar dono antes de ler conteúdo. Contatos ignorados excluídos por telefone normalizado. Leituras paginadas e por lotes pequenos.

Validar os cinco funis, pergunta >24h, aceite curto, histórico truncado, envio falho/pendente, retorno futuro, reagendamento pelo fluxo antigo, congelamento, múltiplos negócios, retry, rollback de evento e isolamento. Conferir barra ao rolar no desktop e celular. Atualização periódica/realtime funciona mesmo com apenas a flag nova ligada.

Trabalho em branch isolada; sem push na main, publicação, ativação, envio a clientes ou limpeza histórica sem autorização posterior. Medir espera útil, primeiros atendimentos, retornos vencidos e propostas com próximo passo. Não medir produtividade por cartões arrastados.
