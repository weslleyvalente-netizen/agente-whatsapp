# Validação da fila com a carteira real — 29/11/2026

Somente leitura. Base capturada pela manhã de 29/11, com conferência do contexto das conversas em seguida. Sem alteração de clientes, tarefas, responsáveis, etapas, resultados ou configuração; sem envio de mensagens. A flag nova continua desligada.

## Projeção

804 negócios abertos, de 799 contatos. A política da branch foi executada localmente sobre os insumos reais de mensagens, tarefas, calendário e datas. A contagem das colunas deduplica contato; não deve ser somada diretamente ao total de negócios.

| Grupo | Contatos candidatos | Pendência/prazo até 7 dias | Mais de 7 dias |
| --- | ---: | ---: | ---: |
| Novos para atender | 42 | 1 | 41 |
| Preciso responder | 91 | 15 | 76 |
| Retomar hoje | 592 | 50 | 542 |
| Total nas três colunas | 725 | 66 | 659 |

São candidatos a ação/revisão, não vendas perdidas comprovadas. Retomar hoje inclui compromissos, tarefas e revisão de negócios sem próximo passo. O passivo antigo permanece acessível dentro dos mesmos grupos, separado das pendências recentes. Não iniciar campanha de contato em massa a partir dessas contagens.

49 negócios têm owner_id vazio e exigem triagem de responsabilidade pelo gestor. Isso não prova ausência de atendente em todas as conversas relacionadas; não atribuir automaticamente uma carteira histórica a alguém sem revisão. Entre os negócios com dono que não entrariam em ação imediata, há retornos futuros, cortesias/anúncios sem interesse confirmado e situações de encerramento/adiamento.

## Lacunas encontradas e corrigidas

O primeiro modelo deixou 29 candidatos com responsável e sem data/tarefa fora da fila: 22 com pedido real, sem atendimento humano confirmado e sem encaminhamento registrado; 7 com conversa encerrada, mas negócio comercial ainda aberto. A regra corrigida:

- Dá o dia corrente à qualificação da IA; no próximo dia útil, pedido real sem atendimento humano/encaminhamento e sem próximo passo volta a Novos para atender como Revisar primeiro atendimento.
- Negócio aberto sem tarefa/data volta a Retomar hoje para Definir próximo passo do negócio, usando última interação/criação. Encerrar conversa não equivale a fechar negócio.
- Preserva recusa/adiamento terminal: o contexto de conversa encerrada é lido, mas não se transforma em nova pergunta ou retomada comercial indevida.
- Preserva retorno futuro, congelamento, documentos, promessa explícita e seus horários. Clique de anúncio ou agradecimento isolado não comprova necessidade de primeiro atendimento humano.

O caso da Nayara indicado pelo usuário aparece em Preciso responder, contando a espera desde a pergunta de 21/11. Nenhuma resposta foi enviada em nome da equipe.

## Verificação e limites

Testes de regressão reproduziram as lacunas antes da correção. A política nova foi reexecutada sobre o mesmo conjunto de negócios com contexto terminal preservado. Dados completos ficam apenas em arquivos temporários locais de auditoria; este documento contém agregados. A migração nova não foi aplicada em produção para realizar a simulação.

A classificação não mede conversão real, não confirma venda perdida e não interpreta com certeza mídia desconhecida, spam ou toda recusa em linguagem livre. Casos ambíguos ficam para revisão. A etapa seguinte é revisar/publicar a mudança e ativar de forma controlada; a recuperação histórica e a distribuição dos negócios sem dono exigem decisão do gestor.
