# Lead de campanha e ligação de resgate

## Intenção
Evitar que leads com intenção explícita em mensagens pré-preenchidas de campanhas fiquem fora do funil e garantir uma última ação humana quando a cadência de IA termina sem resposta.

## Objetivos e limites
- Criar/atualizar negócio quando a mensagem recebida de campanha identificar uma modalidade/produto no título do anúncio ou no texto pré-preenchido; metadado genérico sem produto reconhecível não inventa modalidade.
- Após o terceiro follow-up da IA, criar uma tarefa urgente e idempotente de ligação, atribuída ao dono do negócio, para o mesmo dia.
- Manter o negócio aberto até o vendedor registrar o desfecho. A despedida da IA não marca esse negócio como perdido enquanto a ligação estiver pendente.
- Continuar respeitando resposta posterior do cliente, handoff humano, falha de envio, retomada agendada e os funis existentes.
- Não fazer backfill nem converter em massa os atendimentos antigos nesta mudança.

## Abordagens consideradas
1. Interpretar o título/texto pré-preenchido do anúncio junto com a mensagem recebida — escolhida; campanhas que identificam modalidade viram negócio mesmo quando a saudação do cliente é genérica.
2. Criar negócio por qualquer clique/anúncio — rejeitada; inventaria intenção e aumenta negócios falsos.
3. Marcar perdido após a última mensagem da IA — rejeitada; não dá ao vendedor a ligação final pedida e pode ocultar oportunidades reais.

## Desenho
A sincronização comercial acontece logo após persistir a mensagem recebida, antes de takeover, IA desligada ou enfileiramento. O parser lê o cabeçalho completo do anúncio, inclusive quebras de linha, e separa o cabeçalho da mensagem real do cliente. Um clique que ainda não chegou como mensagem não cria negócio. Antes de enfileirar a terceira e última tentativa da IA, o worker cria com deduplicação uma tarefa `final_call` urgente, com vencimento no dia local, para o dono do negócio aberto; sem negócio ou responsável válidos, a despedida não é enfileirada. A fila de três etapas classifica a ligação em “Retomar hoje”. Se o cliente responder depois, sobe para “Preciso responder”, sem cancelar a ligação pendente. A função SQL só protege mensagens com `final_call_required=true`, preservando o comportamento antigo de outras despedidas. Ao registrar a ligação, uma chave de requisição estável permite repetir a operação sem duplicar o histórico caso a atualização falhe; falhas são mostradas ao vendedor. “Sem resposta”, “sem interesse” ou “telefone incorreto” podem encerrar o negócio como perdido, enquanto “atendeu”/“retorno” mantém uma próxima ação visível para hoje.

## Restrições e decisões do implementador
- Usar o caminho de sincronização existente e a API existente de deduplicação de tarefas.
- Não enviar mensagem extra nem iniciar ligação automaticamente.
- Mensagem de campanha sem corpo pré-preenchido e sem modalidade/produto reconhecível permanece fora do funil automático.
- A tarefa de ligação fica fora da elegibilidade de follow-up automático por WhatsApp e não pode ser criada pela ferramenta de tarefas da IA.
