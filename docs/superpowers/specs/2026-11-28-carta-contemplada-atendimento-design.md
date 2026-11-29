# Carta contemplada: atendimento e acompanhamento

Substituído após esclarecimento do usuário em 29/11 por [fila comum e ações por funil](2026-11-29-fila-atendimento-design.md). A fila de três grupos abrange todos os negócios; este texto preserva o recorte inicial da discussão.

Status: proposta para revisão do usuário; sem alterações no produto ou em produção.

## Objetivo e decisões recebidas

Começar por carta contemplada, campanha que está trazendo os leads novos. Manter o funil comercial separado da fila diária. Reduzir a fila a no máximo três colunas e deixar ações comerciais acessíveis junto à caixa de mensagem, inclusive ao rolar a tela. Reduzir trabalho manual e impedir que uma pergunta ou proposta fique sem acompanhamento.

## Evidências

Leitura em produção de 01/11/2026 até 28/11/2026 às 10h32, horário de São Paulo: 423 contatos, 437 conversas, 7.491 mensagens. Foram criadas 359 tarefas; 61 permaneciam abertas, 44 vencidas. Nos contatos ativos no mês, havia 264 negócios abertos; 214 sem data nos campos de próxima ação, espera, congelamento ou tarefa aberta vinculada ao negócio. São dados gerais da organização, não apenas da campanha de cartas.

A classificação atual de cartões deixa de marcar customerReplied após 24 horas (sales-workspace.ts). A fila principal tem nove grupos (sales-queue.ts). A fila de atenção da tela inicial tem regras distintas: seus candidatos exigem revisão de contexto, pois incluem atendimento pela IA, encerramentos e contatos não comerciais. Os totais dessa fila não equivalem a vendas perdidas.

O funil atual de cartas contém interest_received, qualification, compatible_letter_search, proposal_sent e analysis_transfer. O detalhe do negócio já possui ações de etapa com evidência e conversa lateral. O controle de etapas fica no conteúdo rolável, separado do compositor.

## Abordagens

1. Apenas reduzir e renomear colunas: alteração menor, mas preserva a perda de destaque após 24 horas e a dependência de tarefas para cobrar retorno.
2. Fila com três grupos automáticos e ações fixas por modalidade: escolhida como direção na conversa; começar por cartas. Reaproveita o funil, histórico e chat atuais e corrige a origem das pendências.
3. Substituir o funil comercial pela fila: descartada, pois o usuário quer manter a evolução comercial separada do atendimento.

## Experiência do vendedor

Três colunas: Novos para atender, Preciso responder e Retomar hoje. São grupos de trabalho, não etapas a atravessar. Um contato aparece uma vez na fila; ao abri-lo, é possível selecionar negócios relacionados sem atualizar o negócio errado. Para cartas, priorizar o contexto do negócio de carta selecionado, sem converter automaticamente negócios de outra modalidade por causa do anúncio.

Junto à caixa de mensagem, fora da região rolável do histórico, mostrar modalidade e etapa atual, com uma ação comercial principal e acesso a retorno e mais ações. Em telas pequenas, manter a digitação, áudio e anexos utilizáveis, com ações secundárias recolhidas. Não adicionar cinco botões de etapa lado a lado.

Exemplo: Carta contemplada · Buscando carta | [Enviei opções] [Retorno] [Mais].

Agrupar motivos do mesmo contato, identificando conversa e negócio de origem. A ação comercial atua somente no negócio selecionado; responder não conclui pendências dos outros negócios. Dentro de cada coluna, priorizar prazo vencido e tempo de espera, com distinção visual entre entradas recentes e passivo antigo sem criar colunas adicionais. Assumir é ato de atribuição, não prova de atendimento.

## Ações para carta contemplada

| Ação | Resultado no funil | Acompanhamento |
| --- | --- | --- |
| Defini o perfil | qualification | Salvar crédito desejado, entrada disponível e finalidade quando informados; não exigir novamente dados já existentes. |
| Buscar carta | compatible_letter_search | Registrar providência da equipe e prazo de revisão; nunca confundir falta de opção com silêncio do cliente. |
| Enviei opções | proposal_sent | Registrar evidência e criar ou atualizar retorno da proposta em uma operação consistente. |
| Iniciar análise/transferência | analysis_transfer | Registrar que o cliente escolheu uma opção e o processo começou; manter pendências de documento/equipe identificadas. |
| Registrar venda / Encerrar negociação | won / lost | Usar o fechamento existente, com evidência e motivo de perda; não considerar transferência iniciada como venda concluída. |

Estes são rótulos propostos pelo implementador. Preservar identificadores das etapas existentes nesta primeira entrega; renomear rótulos apenas onde necessário. Permitir registrar um avanço diretamente, com evidência, sem forçar passos intermediários nem regredir estágio mais avançado. Não marcar proposta enviada apenas porque o cliente pediu preço ou a IA prometeu consultar uma carta.

As ações explícitas geram evidência de auditoria com ação declarada, usuário, horário e mensagem relacionada quando disponível, sem obrigar o vendedor a escrever novamente uma justificativa genérica. Uma declaração manual não deve ser apresentada como prova de entrega da mensagem; envio pendente ou falho continua visível. Texto adicional é opcional nas ações operacionais; o fechamento mantém os requisitos próprios de evidência e motivo. Consulta ou busca de carta é registro de providência: não promete integração com estoque ou envio automático de opções.

Enviei opções aceita declaração manual, inclusive de envio pelo celular, sem exigir vínculo com mensagem do CRM. Registrar a origem manual. Avanço automático requer envio confirmado vinculado à proposta, e nunca é consequência apenas de declarar o envio.

## Regras da fila

- Novo: encaminhamento comercial ainda sem atendimento humano confirmado. Assumir pelo botão não comprova resposta.
- Preciso responder: pedido, pergunta ou documento do cliente requer ação, após a última resposta efetiva. Não expirar em 24 horas. Pergunta nova tem precedência sobre retorno futuro; sinalizar a nova mensagem mesmo em negócio congelado, sem cancelar o agendamento nem disparar envio automático.
- Retomar hoje: retorno vencido/de hoje, proposta sem retorno ou providência da equipe que chegou ao prazo. Prioridade para responder, depois novo atendimento e retomada; mostrar prazo e motivo, evitando que um backlog antigo esconda entradas novas.
- Após resposta humana confirmada, resolver apenas a espera correspondente; preservar documentos e outras pendências que a mensagem não resolveu.
- A resposta da IA pode resolver uma pergunta simples ou qualificar o cliente, mas não comprova que a equipe executou uma consulta, enviou opções ou iniciou transferência. Usar a responsabilidade e o contexto da pendência, além do papel da última mensagem.
- No piloto, só retirar pendência pela IA com resultado explícito e verificável de resolução; texto genérico ou interpretação incerta mantém o motivo visível para revisão. A implementação deve mapear resultados verificáveis existentes antes de habilitar essa resolução.
- Cortesia, recusa, adiamento e contato não comercial não viram cobrança comercial automática. Áudio sem transcrição e conteúdo ambíguo permanecem sinalizados para revisão, sem concluir intenção por adivinhação.
- Aguardando cliente, banco/administradora e retorno futuro ficam consultáveis na carteira/agenda e voltam ao vencer. Não criar espera comercial indefinida sem prazo de revisão.
- Sem responsável é exceção do gestor; não atribuir silenciosamente à pessoa errada. Respeitar permissões e organização.

## Retorno após envio de opções

Proposta do implementador: sugerir a abertura do próximo dia útil como primeiro acompanhamento, respeitando calendário e fuso da organização, com ajuste rápido pelo vendedor. Esse prazo ainda não foi escolhido pelo usuário. Ao reenviar opções, atualizar a pendência correspondente sem acumular tarefas duplicadas. Se o cliente responder antes, destacar Preciso responder; não mandar mensagem automática ao cliente.

Registro comercial e retorno precisam ser consistentes: repetição de clique, retry ou falha parcial não deve criar dois retornos nem deixar proposta avançada com acompanhamento perdido. Reutilizar mecanismos existentes após investigação; se precisar de mudança no banco, desenhar migração aditiva e reversível com evidência, deduplicação e isolamento por organização.

## Automação e limites

Primeiro entregar ações explícitas integradas ao atendimento. Avanço automático depende de envio confirmado e contexto suficiente, sem inferir proposta só por um preço isolado. Sugestões por IA não avançam nem fecham sozinhas. Não enviar mensagens a clientes, redistribuir carteira, limpar dados históricos ou ativar notificações como efeito da aprovação deste desenho. A implantação e a ativação em produção serão tratadas separadamente.

Começar com piloto na modalidade carta contemplada. Outros funis mantêm o comportamento atual até receberem mapeamento próprio. Não duplicar a cobrança antiga de cutucar e a nova retomada para o mesmo motivo; coordenar mecanismos no piloto e manter rollback por configuração.

Na navegação, identificar o piloto Carta contemplada. A fila antiga não deve exibir simultaneamente os motivos já cobertos pelo piloto. Para contato com modalidades diferentes, manter acesso aos outros negócios e apresentar a origem de cada pendência, sem converter modalidade nem ocultar obrigações alheias ao piloto.

## Aceite e validação

Cobrir: nova pergunta após proposta; pergunta com mais de 24h; aceite sem resposta; envio pendente/falho; retorno futuro e congelamento com pergunta nova; silêncio após proposta; repetição de clique; falha parcial; escolha de carta e transferência sem venda concluída; múltiplos negócios; cortesia e áudio desconhecido; contato ignorado; acesso entre organizações. Verificar visualmente barra e compositor ao rolar, no desktop e no celular.

Usar o caso da Nayara como cenário de reprodução anonimizado, sem alterar o contato em produção. Medir antes/depois: espera por resposta em horário útil, leads sem primeiro atendimento, retornos vencidos, propostas com acompanhamento definido e cliques necessários. Não usar número de cartões movidos como medida de produtividade.

## Próxima decisão

Aprovar ou ajustar este desenho, incluindo a sugestão de primeiro retorno no próximo dia útil. Depois mapear implementação e testes em branch isolada. Nenhum push na main: o repositório faz deploy automático.
