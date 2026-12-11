# Consulta manual pelo portal Moto e Trilha

Rota: `https://crm.motoetrilha.com.br/financiamento`, protegida pelo login existente. Card em ferramentas aponta para essa rota. Membros vendedores veem apenas fichas próprias; owner/admin veem a equipe. A ficha é independente de negócio, conversa ou qualificação. Veículo pode ser do catálogo público vinculado à organização ou avulso; avulsos não alteram o estoque.

## Operação

Gestor abre **Configurar CredPro**, escolhe sandbox ou produção, informa chave completa e acessos bancários autorizados. Segredos são write-only, AES-256-GCM no servidor e nunca persistidos no navegador. Ao editar no mesmo ambiente, a tela mostra os bancos selecionados. O gestor pode preencher apenas a nova senha de um banco. Campos vazios preservam os dados salvos, e desmarcar um banco remove seu acesso ao salvar. **Testar conexão salva** usa apenas o GET gratuito `/v1/bancos`, sem criar consulta.

Sandbox aceita exclusivamente cenário sintético, sem campos de cliente real. Na ficha manual, o vendedor confirma uma vez que o cliente autorizou a consulta nos bancos selecionados. O servidor registra vendedor, horário e bancos na ficha cifrada. A confirmação vale para um envio e a ficha deve ser usada em até 24 horas. A API continua aceitando o formato anterior com evidência e validade explícitas. O aceite atestado pelo vendedor não habilita reconsulta nem disparo pela IA. Preparar ficha grava apenas no banco interno; **Enviar aos bancos** é uma ação posterior e explícita. Atualizar resultados busca o ID existente. As condições exibidas são somente as retornadas, sem inventar alternativas 36/48x. Erros de acesso/manutenção não são recusas de crédito. Não há envio de mensagem ao cliente.

## Veículos novos e usados (correção de 27/10/2026)

Selecionar **Novo / 0 km** ou **Usado** é obrigatório, tanto no estoque quanto no avulso. A origem do veículo não determina sua condição. Se o veículo já tem placa, o vendedor deve conferi-la e informá-la na ficha interna, inclusive para veículo do estoque: ela não é obtida da API pública do catálogo. São aceitos os formatos brasileiro antigo e Mercosul, com normalização de letras/hífen. A placa fica somente no JSON cifrado da ficha e no envio HTTPS ao provedor; revisão e histórico retornam apenas condição e presença da placa. Não persistir ficha em armazenamento do navegador nem registrar payloads em logs.

O envio usa o campo oficial `placa`, quando informado. Modelo e versão preenchida separadamente compõem `veiculo_modelo`, evitando repetição de termos. Essa composição não substitui a correspondência exata com o modelo do banco e não garante resolver todo erro de autocomplete. Na consulta 0 km, a API recebe marca, modelo e ano especial 3200, sem placa. O CRM preserva o ano real no cadastro e na revisão. Para CPF, entre os bancos integrados ao CRM, a documentação lista Santander, Sicoob, Safra e Bradesco Turbo, além de Omni para carro. Verificar mudanças de cobertura em https://cred-pro.com/desenvolvedores/docs/simulacoes .

**PAN + moto sem placa está temporariamente bloqueado no preparo e no envio**, devido ao retorno real observado em 26/10/2026: fluxo manual de moto ainda não mapeado pelo provedor. O vendedor deve desmarcar PAN para seguir com os demais bancos ou informar uma placa real se disponível. A seleção de bancos nunca é alterada silenciosamente. Para usados, a restrição se aplica a motos sem placa. Para 0 km a matriz do provedor também exclui PAN para carros; não é uma regra de concessão do PAN. O banco oferece financiamento de motos, mas isso não comprova cobertura desse fluxo na CredPro. Não habilitar com base no sandbox ou num exemplo de carro sem placa: o sandbox é fictício e a documentação não confirma PAN/moto sem placa. Remover o bloqueio somente após confirmação/homologação do provedor. Não inventar placa ou trocar a categoria do veículo.

Fichas reais preparadas antes desta atualização, sem condição explícita, não podem iniciar consulta: cancelar e preparar outra ficha. Fichas já enviadas continuam com o mesmo ID para atualização e histórico, sem reenvio. Nenhuma migração ou nova variável de ambiente é necessária nesta correção, pois os dados ficam no campo cifrado existente. Credenciais e configuração atuais são preservadas. A comprovação de cobertura real por banco continua pendente; testes locais não chamam bancos nem consomem saldo.

## Provedor e limites

Contrato textual oficial reverificado em 27/10/2026: https://www.ecredpro.com/desenvolvedores/docs/simulacoes e https://www.ecredpro.com/desenvolvedores/docs/comecando . Apenas `POST https://cred-pro.com/v1/simulacoes`, `GET /v1/simulacoes/{id}` e `GET /v1/bancos`. Não há endpoint inferido de cancelamento ou reconciliação. Cobertura de bancos/categorias e cobrança dependem do contrato e acessos da loja; não há promessa de aprovação. Sem placa, o provedor usa marca/modelo/ano; disponibilidade e precisão variam por banco. Preço de negociação e código FIPE nunca são enviados como valor FIPE.

Intenção durável antes do único POST por ficha. Timeout, interrupção ou resposta inconclusiva mantém criação desconhecida e impede repetição automática. Verificar histórico com o provedor antes de qualquer nova ficha substituta. Não há recuperação automática de ID perdido entre resposta HTTP e persistência. Tentativas desconhecidas conservam vagas e exigem suporte/reconciliação antes de liberar capacidade. Respostas oficiais documentadas 401/402/422/429 com código exato de rejeição pré-criação finalizam a tentativa sem reenvio.

Portão Postgres compartilhado por hash HMAC da chave: intervalo mínimo 3,1 s por chamada e até três consultas ainda não finalizadas, inclusive canceladas em andamento. Revogar impede novo envio, remove resultados exibidos e conserva a trilha interna; uma consulta já enviada pode continuar na CredPro. GET de resultado existente após revogação apenas verifica conclusão e libera a vaga, descartando resultados.

## Configuração de implantação

Aplicar `supabase/migrations/20261022124000_manual_financing.sql` no CRM. API usa as chaves existentes `QUALIFICATION_CPF_ENCRYPTION_KEY` e `QUALIFICATION_CPF_HASH_PEPPER`; preservar ambas e o procedimento de backup/rotação. Nenhuma chave CredPro em variável NEXT_PUBLIC.

Estoque na API: `CATALOG_ORGANIZATION_ID`, `CATALOG_SUPABASE_URL`, `CATALOG_SUPABASE_ANON_KEY` (preferido, público/read-only); fallback legado `CATALOG_SUPABASE_SERVICE_ROLE_KEY`. Projeção limitada a id/marca/modelo/ano/preco/tipo, sem placa ou campos privados. Sem configuração, avulsos continuam disponíveis.

Manter `FINANCING_MODE` ausente: a consulta manual não depende dessa variável; o worker mock e a integração futura da IA permanecem desativados. Reconsulta mensal automática ainda não ligada nesta fase. A tela legada mock está em `/financiamento/crm` e requer suas migrações próprias; não é o destino do card.

A etapa FIPE de cadastro/catálogo permanece em PR separado, aguardando validação de licença/limites; não é dependência da consulta manual. Não é obrigatório informar valor ou data FIPE.

## Verificação

Testes de schema, transporte documentado, projeção segura, acesso por vendedor/org, não repetição e portões/revogação SQL. Builds API, worker e web verificados; nenhuma consulta real executada pelo agente. Teste conectado requer chave sandbox informada pelo gestor na própria tela.


## Consulta automática durante o atendimento

Aplicar a migração `20261209120000_conversation_financing.sql` antes de ativar `FINANCING_AI_ENABLED=true` no worker e na API. Sem essa opção, a Mariana conserva o atendimento anterior. O worker precisa da chave de cifragem já usada para CPF e da configuração pública do catálogo para veículos de estoque. O modo de testes do agente não disponibiliza a ferramenta de envio.

Com o veículo e a entrada definidos, a Mariana pergunta se pode enviar a ficha aos bancos parceiros para análise de crédito e pede somente o CPF ou nascimento que faltam. Os dados solicitados, enviados em texto em resposta direta à pergunta sobre aquela compra, permitem encaminhar uma única ficha. Usa todos os bancos configurados, compatíveis e disponíveis no diretório CredPro. Sem um banco elegível, orienta atendimento humano. A lista de bancos fica interna. A pergunta identifica a finalidade, o veículo e os valores. Uma resposta direta como “sim” ou “pode enviar” confirma o envio único. Dados espontâneos, anexos, respostas condicionais ou negativas não liberam a consulta. Quando os dados já constam na ficha ou a resposta não é inequívoca, a Mariana pede confirmação da compra específica. Fichas já apresentadas com a instrução anterior continuam aceitando AUTORIZO. A janela operacional é de 24 horas. O worker usa o limite compartilhado da conta e registra uma intenção antes de transmitir. Resultado incerto exige conferência no histórico CredPro. Atualizações de resultado consultam o mesmo identificador.

O vendedor atribuído vê o resumo acima das mensagens ao abrir a conversa. Pode encerrar a ficha ali. Um retorno pré-aprovado move o negócio aberto para Financiamento aprovado; todos os bancos recusados movem para Financiamento reprovado. Falhas e simulações sem decisão pedem conferência. A sugestão de negociar outra entrada não gera nova consulta. O resumo e as condições retornadas ficam no CRM. Esta rotina não inicia reconsulta de fim de mês.

### Reconsulta única no fechamento

O botão **Consultar recusas para o fechamento** no financiamento lista fichas reais manuais e do WhatsApp com recusa de crédito de todos os bancos. O vendedor vê as próprias fichas ou as conversas atribuídas. O gestor vê as da loja. Fichas antigas começam sem autorização para a segunda consulta. O responsável registra o aceite do cliente, para a ficha, os mesmos bancos e a data mostrada. Para fichas avulsas é necessário qualificar o CPF em uma única oportunidade aberta de financiamento no CRM para acompanhar venda, perda e desistência. Encerrar a ficha ou a oportunidade cancela o agendamento.

Aplicar a migração `20261210150000_month_end_financing.sql`. API e worker usam a mesma variável de servidor `CREDPRO_MONTH_END_POLICIES`, objeto indexado pelo UUID de cada organização. Cada valor contém `banks` (lista de objetos com `bank` e `minDays`, intervalo mínimo em dias corridos confirmado com o provedor), `calendar` (anos cobertos em `years` e datas de feriados em `holidays`) e, opcionalmente, `businessDaysBeforeClose` (0 a 5, padrão 0). Configurar apenas após validar regras dos bancos e calendário para a conta. Sem política validada a lista funciona para revisão e nenhum envio é habilitado. Primeira consulta no dia programado ou depois passa para o próximo fechamento. Uma janela perdida expira. O worker confere identidade, situação da oportunidade, configuração e disponibilidade de todos os bancos. O aceite cobre a data programada em São Paulo. Resultado desconhecido exige reconciliação manual pelo histórico. O sistema não repete POST ambíguo. Propostas e resultados são internos. Nenhuma mensagem é disparada ao cliente.
