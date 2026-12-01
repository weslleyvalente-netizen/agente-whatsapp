# Plano: conclusão de atendimento

1. Reproduzir corte e falta de resultado explícito. Testar resultados comerciais e esperas sem avanço.
2. Migração aditiva: resultado da conclusão no log; RPC que reaproveita ação e retorno existentes em uma transação, mantendo autorização e idempotência.
3. API: endpoint de conclusão exige resultado e data; valida modalidade, calendário e acesso antes de gravar.
4. Interface: botões fixos, seletor responsivo em portal e confirmação de retorno. Etapas do topo no piloto direcionam às ações com retorno; venda/perda mantêm evidência. Mensagens livres.
5. Conferir testes SQL, API, interface e tipos; reproduzir desktop e celular com dados fictícios. Revisar e publicar por PR, migração antes do código; conferir serviços e CRM.

Revisão: resultado não pode apagar pergunta pendente nem marcar envio confirmado; idempotência não aceita reaproveitamento com outro resultado. Aguardar banco só nas modalidades compatíveis. Fechar uma janela não conta como concluir atendimento.

## Validação local

- API: 1275 testes; web: 287 testes; SQL: 19 testes. Os casos novos falharam antes da implementação.
- Prévia com componentes reais e dados fictícios em 390×844 e 1365×900: sem overflow lateral; seletor fora do contêiner do chat; resultado + prazo enviados e confirmação visível com HTTP simulado. Screenshots em entregas/fila-atendimento. A rota temporária foi removida.
- Revisão independente corrigiu controle em negócio sem conversa e retry tardio (resposta perdida após prazo/fechamento). Recibo compara organização, negócio, autor, resultado e data; divergência retorna conflito. Revisor confirmou os ajustes sem outro bloqueador concreto.
- O seletor foi adicionado ao celular e ao computador. Resolver/fechar conversa pelo card pede resultado; fechar apenas a visualização continua sendo navegação.
