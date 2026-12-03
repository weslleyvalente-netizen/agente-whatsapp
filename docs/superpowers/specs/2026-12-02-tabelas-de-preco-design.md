# Tabelas de preço vivas: Consórcio pelo site de grupos e Libera Cred por PDF

Data: 02/12/2026. Autor do pedido: dono da Moto e Trilha. Agente afetado: MarIAna (agente `3ada5b0a-10b6-45fd-a210-aa42f746cc93`, org `cf01d00d-77f9-42bf-afd7-f22819f201c8`).

## 1. Intenção e porquê

Hoje as tabelas de preço de consórcio e de Libera Cred estão escritas à mão dentro do texto de instruções da MarIAna (`agents.system_prompt`, ~61 mil caracteres, seção `# Preços`). Para atualizar um preço o dono depende do desenvolvedor, e isso demora. Nas palavras dele: "depender de você pra mexer e o tempo que leva".

Objetivo: **o dono atualiza preços sozinho, pela tela do CRM, sem mexer em texto de prompt nem em código, e a MarIAna nunca informa preço velho como se fosse atual.**

- **Consórcio**: o dono já tem um robô que coleta, todo dia às 06:00 BRT, os grupos com vaga da administradora e publica em https://ferramentas.motoetrilha.com.br/grupos. A MarIAna passa a consultar esses dados na hora da conversa. Nada a atualizar à mão; só as regras de "qual crédito usar para qual moto".
- **Libera Cred**: o banco (Banco Yamaha) manda um PDF (folder). O dono sobe o PDF no CRM, o sistema lê, ele confere e publica.

Este desenho é a primeira parte de um projeto maior. A segunda parte, a aba "Cérebro" (conhecimento e objeções que o dono edita e que se alimenta dos atendimentos), terá desenho próprio depois deste.

## 2. Estado atual (levantado em 02/12/2026)

- `# Preços` no prompt de produção contém dois blocos estáticos:
  - "LIBERACRED — TABELA OFICIAL 23/09/2026", colunas 6x/8x/12x/18x por modelo e as regras do plano ("6x forma 50% entrada; 8x=40%; 12x/18x=30%…").
  - "CONSÓRCIO YAMAHA — TABELA VIGENTE", com 5 prazos por modelo. Conferido: os valores batem exatamente com os bens "– 110% TOP" do site (ex.: Factor 150 ED 35x R$ 823,61 / 48x R$ 620,03).
- O mesmo texto de Libera Cred está em `agent_configs.knowledge.precos_notas` (rascunho do editor do agente).
- **Divergência do editor**: a última publicação pelo editor do agente (`agent_versions` v78) foi em 13/10/2026. Depois disso o prompt de produção foi editado direto (60.872 contra 55.367 caracteres, 15 linhas diferentes). Publicar pelo editor hoje desfaria essas edições. Consequência para este projeto: a troca do texto de preços deve ser feita como edição direta com backup (ver seção 9), e o rascunho do editor deve receber a mesma troca.
- Site de grupos:
  - `GET /ferramentas/coleta.json` é público, sem login. Traz `coletado_em` e `creditos[]` (2.864 linhas hoje). Campos: `produto` (Motocicletas, Automóveis, Imóveis, Motor de popa, Caminhões), `grupo`, `bem`, `valor_credito`, `valor_credito_efetivo`, `taxa_adm_pct`, `tipo_venda`, `data_assembleia`, `data_vencimento`, `prazo_contratado`, `prazo_grupo`, `vagas`, `participantes`, `parcela`, `lance_medio_portal`, `lance_min_ultimas_6_pct`, `historico_lance_livre[]`.
  - `GET /status` traz `state`, `last_success_at`, `next_run` e `coletado_em`. A coleta de hoje foi das 06:00 às 08:14 BRT.
  - Um mesmo `bem` aparece em vários grupos e prazos (de 20x a 80x), e pode haver mais de uma parcela no mesmo prazo, em grupos diferentes.
  - **Cota com parcela reduzida até a contemplação**: são as linhas com `valor_credito_efetivo` preenchido (hoje 215 linhas: Automóveis tipo "042 - SUPER GRUPO MASTER IPCA PR" e Imóveis "027 - IMÓVEL PARCELA REDUZIDA 70%"). Exemplo: bem "AUTOMÓVEL R$38 MIL (70% = R$26.600 MIL)", crédito R$ 38.000, efetivo R$ 26.600, 60x R$ 556. O próprio site avisa: "Crédito com redução vigente até a contemplação — lance sugerido calculado sobre R$ 26.600, não sobre R$ 38.000."
  - Atenção para não confundir com os bens de moto com "- 70%/80%/90%" no nome (ex.: "FLUO ABS HYBRID CONNECTED - 70%"). Eles têm `valor_credito_efetivo` nulo: são créditos menores, não parcela reduzida.
  - A grafia de "TOP" varia: "- 110% TOP", "– 110% TOP" (travessão) e "- TOP 110%".
- PDF de Libera Cred enviado pelo dono (`FOLDER_LIBERACRED_1_1.pdf`):
  - Tem 1 página com camada de texto.
  - Para cada um dos 13 modelos Yamaha traz o "VALOR BASE DO PLANO" e as linhas de entrada 30%, 40% e 50%, cada uma com "valor acumulado", 12x e 18x.
  - Rodapé: "Valores vigentes em 08/01/2026"; "planos a partir de 40%: concessão do crédito com 6 parcelas pagas pontualmente antecipando as demais"; "planos de 30%: concessão com 8 parcelas pagas…".
  - Conferência possível: `valor acumulado = valor base × %` (ex.: 29.842,20 × 30% = 8.952,66).
  - O formato é diferente da tabela de 23/09/2026 que está no prompt, que tem 6x e 8x. **O leitor precisa aceitar formatos diferentes entre versões.**
- O worker de retomada de Libera Cred (`apps/worker/src/lib/libera-cred-resumption-message.ts`) procura a tabela na base de conhecimento (`searchKnowledge`). Essa base tem 0 documentos, então a sugestão hoje sempre cai em "tabela não encontrada".
- Ferramentas do agente: são registradas em `packages/agent-runtime/src/tools/registry.ts` (`buildToolsForAgent`) e ligadas por `tools_config`. Para uma fonte externa já existe o padrão `search-catalog.ts`.

## 3. Metas

1. A MarIAna informa parcelas de consórcio a partir dos dados do robô, por meio de uma ferramenta nova (`consultarConsorcio`), sempre citando a data da coleta.
2. **Regras de equivalência editáveis pelo dono no CRM**: "modelo que o cliente quer → bem do site a usar". Regras dadas pelo dono:
   - Yamaha até 250cc usa o bem "110% TOP".
   - Honda usa o crédito de um Yamaha compatível, **sem** TOP:
     - CG 160 Fan → crédito da FACTOR 150 ED;
     - CG 160 Titan → crédito da FZ15 FAZER ABS.
3. **Cota de parcela reduzida até a contemplação** tratada de forma explícita: a MarIAna nunca apresenta o crédito cheio como disponível antes da contemplação e sempre diz que a parcela é reduzida até contemplar.
4. **Libera Cred por PDF**:
   - O dono sobe o PDF e a IA lê para uma tabela.
   - Conferências automáticas apontam problemas.
   - O dono revisa e corrige na tela, depois publica com a data de vigência.
   - As versões antigas ficam guardadas.
   - A MarIAna consulta a versão publicada pela ferramenta `consultarLiberaCred`.
5. Ao ativar, os dois blocos estáticos saem do prompt e entram instruções para usar as ferramentas.
6. A retomada de Libera Cred do worker passa a usar a tabela publicada.

## 4. Fora do escopo

- Aba Cérebro, objeções e conhecimento geral: próximo desenho.
- Corrigir a divergência do editor do agente: entra no desenho do Cérebro.
- Mudar o robô ou o site de grupos. Só lemos.
- Mostrar "lance sugerido" ou estratégia de lance ao cliente. A ferramenta não devolve valores de lance. As regras atuais da MarIAna sobre contemplação e lance continuam valendo.
- Libera Cred para Honda. O programa é só Yamaha 0 km.
- Rodízio, vendedores, follow-up, webhooks do EasyPanel e Evolution.

## 5. O que não pode acontecer

- A MarIAna citar valor de consórcio ou Libera Cred que a ferramenta não devolveu, ou "calcular" parcela.
- Uma cota reduzida aparecer como se o crédito cheio estivesse disponível já, ou ser escolhida como "menor parcela" sem o aviso.
- Uma leitura de PDF ir ao ar sem revisão humana.
- Preço velho apresentado como atual, seja porque o robô parou ou porque a tabela venceu.
- Com as chaves desligadas, qualquer mudança no comportamento atual.

## 6. Restrições

- Nenhum merge, deploy, migração, mudança de chave, reinício ou edição do prompt de produção sem autorização explícita do dono, em cada etapa. Migrações são aplicadas manualmente, nunca por `supabase db push`.
- Chaves novas nascem desligadas.
- Telas de edição só para gestor, no mesmo padrão das rotas manager-only que já existem.
- Sem chaves ou segredos em código ou relatório. O site é público e não precisa de credencial.
- Nada de dados de cliente nos registros de "modelo sem regra", só o texto do modelo pedido.
- Custo de IA da leitura do PDF registrado em `recordAiUsageEvent`, no mesmo padrão do Treinador.

## 7. Abordagens consideradas

**Consórcio:**

- **(A, escolhida) A ferramenta lê o site na hora, com cache curto.** O worker busca `coleta.json` e `/status`, guarda em memória enquanto o `coletado_em` não mudar (revalida a cada ~15 min) e aplica as regras do CRM. É uma peça móvel a menos, o preço é o mesmo que o dono vê no site e não há cópia para dessincronizar.
- (B) Um job diário copia o site para tabelas do Supabase. Isso dá histórico e funciona com o site fora do ar, mas cria uma cópia e um job a mais. Para o pedido do dono não compensa. Fica como evolução, se o site cair com frequência.
- (C) O robô grava direto no Supabase do CRM. Exige mexer no robô, que está fora do escopo, e acopla os dois sistemas.

**Libera Cred:**

- **(A, escolhida) Subir PDF → leitura por IA para uma estrutura fixa → conferências automáticas → revisão em grade editável → publicar.** É o caminho mais rápido para o dono, e a conferência humana obrigatória cobre os erros de leitura.
- (B) Planilha em modelo fixo. O banco não manda planilha, então o dono teria que digitar.
- (C) Só uma grade editável à mão. Fica como **parte de (A)**: a mesma grade de revisão serve para corrigir ou digitar sem PDF.

## 8. Desenho

### 8.1 Dados (Supabase, migração nova, RLS no padrão do projeto)

- `consorcio_model_rules`: uma linha por modelo que a MarIAna pode cotar.
  - Campos: `id`, `organization_id`, `label` (como o cliente fala, ex.: "CG 160 Titan"), `aliases text[]` (ex.: "titan 160", "cg titan"), `site_bem` (string **exata** do `bem` no site, escolhida numa lista e não digitada), `produto`, `observacao` (opcional, o que a MarIAna deve dizer, ex.: "crédito equivalente para Honda"), `ativo`, `updated_by`, `updated_at`.
  - TOP ou não fica implícito no `site_bem` escolhido. A tela mostra uma etiqueta "TOP" quando o nome tem "TOP".
  - Semente inicial (o dono revisa na tela antes de ligar):
    - Yamaha até 250cc → variante TOP: Factor 150 ED, Factor 150 DX, Aerox, Neos (variante "- 110%"), TTR 230, FZ15, Crosser S, Crosser Z, NMAX, R15, FZ25, Lander 250, Fluo, ZR.
    - Yamaha acima de 250cc → sem TOP: MT-03, R3, XMAX 300, MT-07, Tracer 7, R7, Ténéré 700 (se existir no site).
    - Honda: CG 160 Fan → FACTOR 150 ED; CG 160 Titan → FZ15 FAZER ABS.
- `price_table_settings` (uma linha por organização; sem linha, valem os padrões):
  - `consorcio_prazos jsonb`: prazos-alvo por produto. Semente `{"Motocicletas":[36,48,60,72,80]}`. Produto sem lista mostra só a menor parcela e o menor prazo disponíveis;
  - `consorcio_max_age_hours`: limite de idade da coleta, 36;
  - `reduced_quota_notice`: texto do aviso da cota reduzida, com os marcadores `{credito_ate_contemplacao}` e `{credito_cheio}`, editável pelo dono;
  - `liberacred_change_alert_pct`: 15.
- `consorcio_unmatched_queries`: `organization_id`, texto normalizado do modelo pedido, contador, primeira e última vez. Só o texto, nada de cliente ou conversa.
- `liberacred_tables`: `id`, `organization_id`, `programa text` (nome do plano, ex.: "Libera Cred 12x/18x"; permite mais de um plano vigente ao mesmo tempo se o banco tiver mais de um folder), `status` (`draft` | `published` | `archived`), `vigente_em date` (do PDF, confirmado pelo dono), `source_pdf_path` (Storage, bucket privado), `conditions_text` (regras do rodapé, revisadas), `extraction_flags jsonb`, `created_by`, `published_by`, `published_at`. Só uma `published` por organização **e programa**. Publicar arquiva a anterior do mesmo programa.
- `liberacred_rows`: `table_id`, `modelo`, `valor_base numeric null`, `entrada_pct numeric null`, `valor_entrada numeric null` (o "valor acumulado"), `parcelas jsonb` (`{"12": 946.64, "18": 637.23}` ou `{"6": …, "8": …}`), `ordem`. O formato genérico de prazo → valor existe porque os folders mudam de formato.

### 8.2 Ferramenta `consultarConsorcio` (agent-runtime)

Entrada:
- `modelo?`: texto do cliente;
- `produto?`: moto, carro ou imóvel;
- `credito_desejado?`: para carro e imóvel;
- `prazo?`.

Comportamento:
1. **Resolve o bem**:
   - Para moto: casa `modelo` com `label` e `aliases` das regras ativas, sem acento e sem diferença de maiúsculas.
   - Sem regra: registra em `consorcio_unmatched_queries` e devolve `{status: "sem_regra"}`. A MarIAna diz que vai confirmar com o consultor e não cota.
   - Ambíguo (a fala serve para mais de uma regra, ex.: "Factor 150", "Crosser", "Fazer"): devolve `{status: "ambiguo", modelos_possiveis}`, sem valores, e não registra como sem regra; a MarIAna pergunta qual antes de cotar (decisão do dono, 03/12).
   - Para carro e imóvel sem modelo: escolhe os bens do produto com `valor_credito` mais próximo de `credito_desejado`, até 3 opções.
2. **Monta a cotação** a partir das linhas do `site_bem`. Os prazos configurados são **alvos**: para cada alvo usa o prazo disponível mais próximo (até 3 meses de distância; empate fica com o menor), sem repetir prazo, e nele pega a **menor parcela**. Exemplo da coleta de 02/12: alvos 36/48/60/72/80 na Factor 150 ED TOP dão 35x R$ 823,60, 48x R$ 620,03, 60x R$ 511,28, 75x R$ 427,92 e 80x R$ 403,43. Inclui sempre também a menor parcela disponível de todas. Para cada item devolve: prazo, parcela, `valor_credito`, `taxa_adm_pct`, `tipo_venda`, grupo e vagas.
3. **Cota reduzida**: linhas com `valor_credito_efetivo` não nulo:
   - nunca se misturam com as normais;
   - vêm num bloco separado `parcela_reduzida_ate_contemplacao` com `credito_cheio`, `credito_ate_contemplacao` (o efetivo) e a parcela;
   - trazem o texto de `reduced_quota_notice` já preenchido pelo código, não pelo modelo, para a MarIAna repassar.
   - na ferramenta, os itens reduzidos não têm campo genérico `valor_credito`: só `credito_ate_contemplacao` e `credito_cheio`, e a MarIAna diz sempre os dois juntos (decisão do dono, 03/12). Texto padrão até o dono ajustar: "Atenção: esta é uma cota com parcela reduzida até a contemplação. Até ser contemplado, o crédito considerado é de {credito_ate_contemplacao} (o crédito cheio do plano é {credito_cheio}). As condições depois da contemplação o consultor explica em detalhe."
4. **Validade**:
   - Se `/status.last_success_at` for mais antigo que o limite (36 h) ou o site não responder, devolve `{status: "indisponivel"}` e a MarIAna não informa valores.
   - Sempre devolve `coletado_em`, formatado "coleta de dd/mm às hh:mm", para ela citar.
5. Não devolve `historico_lance_livre` nem lance sugerido.
6. Cache: em memória no processo, por `coletado_em`, revalidado a cada ~15 min. Com o site fora do ar e o cache ainda dentro do limite de idade, usa o cache.

### 8.3 Ferramenta `consultarLiberaCred` (agent-runtime)

Entrada: `modelo?`.

Comportamento:
- Lê as tabelas `published`, uma por programa. Para cada programa devolve as linhas do modelo (ou todas, se não vier modelo), `conditions_text` e "tabela de dd/mm".
- Modelo fora da tabela: `{status: "modelo_nao_encontrado", modelos_disponiveis}` (errata de 03/12: substitui `modelo_fora_do_programa`).
- Modelo ambíguo (a fala serve para mais de um modelo da tabela, ex.: "Factor 150" com "Factor 150" e "Factor 150 DX"): `{status: "ambiguo", modelos_possiveis}`, sem valores; a MarIAna confirma com o cliente antes de cotar (decisão do dono, 03/12).
- Sem tabela publicada: `{status: "indisponivel"}`.
- **Validade** (decisão do dono, 03/12): conta só a partir de `vigente_em`; publicar não renova. Limite: `organizations.settings.libera_cred_table_max_age_days` (padrão 30). Tabela fora do limite não é usada; se nenhuma vale: `{status: "indisponivel", motivo: "tabela_vencida"}`. Vigência no futuro também não vale até a data chegar.

### 8.4 Telas do CRM: menu "Tabelas de preço" (só gestor)

```
Tabelas de preço
[ Consórcio ]  [ Libera Cred ]

Consórcio
  Coleta do site: 02/12 08:14 ✓  ·  próxima 03/12 06:00
  Regras de modelo                                   [+ Nova regra]
  Cliente pede            Usa o crédito de (site)            Plano   Ativo
  CG 160 Titan            FZ15 FAZER ABS  R$ 24.319          normal   ✓
  FZ15 / Fazer 150        FZ15 FAZER ABS - 110% TOP R$ 26.693 TOP      ✓
  ...
  Perguntados sem regra:  Bros 160 (3x) · Biz 125 (1x)   [criar regra]
  Prazos exibidos (motos): 36 48 60 72 80   [editar]
  Testar: [ CG 160 Titan ▾ ]  → prévia do que a MarIAna recebe

Libera Cred
  Vigente: tabela de 08/01/2026 · publicada por … em …   [Subir PDF novo]
  Revisão (rascunho)   PDF ao lado | grade editável
   Modelo   Base       Entrada  Valor entrada  12x       18x
   FZ25     29.842,20  30%      8.952,66       946,64    637,23   ✓
   FZ15     25.358,20  30%      7.607,46       808,25    544,96   ⚠ mudou 18% vs anterior
  Condições (rodapé): [texto editável]
  Vigente em: [08/01/2026]                        [Publicar]
  Histórico: 23/09/2026 · 08/01/2026 …
```

- **Leitura do PDF**: o PDF vai para o Claude, com o modelo e a chave já configurados pela organização (`createModel`/`resolveApiKey`), via `generateObject` com schema zod, para `{vigente_em, conditions_text, rows[]}`. Se o PDF tiver camada de texto, ela pode ir junto como apoio. O custo entra em `recordAiUsageEvent`.
- **Conferências automáticas**, que viram alertas por célula ou linha:
  - `valor_entrada ≈ valor_base × entrada_pct` (±R$ 0,05);
  - parcelas decrescem com o prazo;
  - todos os valores são maiores que zero;
  - modelo da versão anterior que sumiu;
  - variação maior que 15% contra a versão publicada;
  - `vigente_em` mais antiga que a versão publicada.
- **Publicar** exige confirmar cada alerta: corrigido ou "está certo assim".
- A grade também permite criar uma tabela sem PDF, digitada.

### 8.5 Chaves, prompt e ativação

- `tools_config` ganha `consult_consorcio` e `consult_liberacred` (padrão `false`), com seletores na seção Ferramentas do editor do agente. As ferramentas também funcionam no Playground, que é só leitura e seguro, para o dono testar antes.
- **Troca de texto na ativação**, uma etapa autorizada à parte e com backup do prompt em arquivo:
  - Em `# Preços`, os blocos "LIBERACRED — TABELA OFICIAL…" e "CONSÓRCIO YAMAHA — TABELA VIGENTE…" são substituídos por instruções curtas:
    - consórcio: sempre `consultarConsorcio`;
    - Libera Cred: sempre `consultarLiberaCred`;
    - nunca informar valor que a ferramenta não devolveu;
    - citar a data devolvida;
    - repassar o aviso da parcela reduzida;
    - em `sem_regra` ou `indisponivel`, não cotar e oferecer o consultor.
  - A mesma troca é feita em `agent_configs.knowledge.precos_notas`, para uma futura publicação pelo editor não trazer a tabela de volta.
  - O construtor entrega o texto novo exato num arquivo para o dono aprovar.
- **Rollback**: por etapa e independente (decisão do dono, 03/12): ativar primeiro o Consórcio e depois o Libera Cred; cada rollback desliga só a sua chave e restaura só o seu bloco do prompt.
- **Worker de retomada de Libera Cred**: com `consult_liberacred` ligada no agente, lê a tabela `published`, com a mesma validade da ferramenta (só `vigente_em`); com a chave desligada, segue o caminho antigo (busca de conhecimento), idêntico ao de antes (decisão do dono, 03/12: nada muda com as chaves desligadas).

### 8.6 Entrega em etapas (PRs separados, sem merge sem autorização)

1. Consórcio: migração das regras, configurações e "sem regra"; ferramenta; tela de Consórcio; testes. Chave desligada.
2. Libera Cred: migração e Storage; leitura do PDF; conferências; tela; ferramenta; worker de retomada; testes. Chave desligada.
3. Ativação: texto novo do prompt para aprovação, backup, troca, ligar as chaves, acompanhar as primeiras conversas.

## 9. Testes que provam

- **Regras do consórcio**, com um `coleta.json` de exemplo gravado como fixture a partir de linhas reais:
  - "CG 160 Titan" devolve os prazos da FZ15 sem TOP (60x a partir de R$ 530,73 na coleta de 02/12);
  - "Factor 150 ED" usa o TOP;
  - "AEROX" encontra o bem grafado com travessão;
  - modelo desconhecido devolve `sem_regra` e incrementa o contador.
- **Cota reduzida**:
  - o carro de R$ 38 mil sai no bloco separado com R$ 26.600 e o texto fixo;
  - a "menor parcela" normal nunca é uma linha reduzida;
  - "FLUO - 70%" não é tratada como reduzida.
- **Validade**: com `last_success_at` de 37 h atrás ou o site respondendo erro, a ferramenta devolve `indisponivel`.
- **Libera Cred**:
  - o PDF de exemplo, com resposta da IA simulada, gera 13 modelos × 3 linhas;
  - a conferência do valor acumulado detecta um valor alterado de propósito;
  - publicar arquiva a anterior;
  - só existe uma `published`.
- **Chaves desligadas**: o conjunto de ferramentas do agente fica idêntico ao atual.

## 10. Deixado para o construtor

- Nomes exatos de rotas, componentes e arquivos; se as configurações vão em tabela própria ou em `organization_settings`.
- Como normalizar texto para casar aliases.
- Formato visual da grade e dos alertas, seguindo os componentes que já existem no CRM.
- Tempo exato do cache, desde que respeite o limite de idade.

## 11. Decisões tomadas por mim (o dono pode corrigir)

- **Produtos**: a ferramenta cobre todos os produtos do site (moto, carro, imóvel, motor de popa, caminhão). Moto é por modelo. Os demais são por valor de crédito, e cliente de moto que pede "crédito de X" também.
- **IPCA**: tipos de venda com "IPCA" no nome existem hoje só em carros, motor de popa e caminhões, nunca em motos. Saem marcados com `reajuste: "IPCA"`, e a MarIAna avisa que a parcela é corrigida pelo IPCA.
- **"Contempla + … andamento"** (grupos já em andamento) entram na cotação como qualquer grupo.
- **Detalhes que a MarIAna só diz se o cliente perguntar**: número do grupo e vagas. A ferramenta devolve os dois.
- **Valores iniciais**: limite de idade da coleta de 36 h; prazos exibidos de motos 36, 48, 60, 72, 80; alerta de variação acima de 15%. Todos editáveis na tela.

## 12. Perguntas do dono que não travam a construção

Em 03/12/2026 o dono pediu para seguir ("vamos fazer os 2"). As duas perguntas continuam abertas, mas viram conteúdo que ele mesmo edita na tela antes de ligar:

1. **Cota de parcela reduzida, depois da contemplação.** O aviso é editável (`reduced_quota_notice`). O texto padrão não promete nada sobre o que acontece depois da contemplação.
2. **Qual tabela de Libera Cred vale hoje** (PDF de 08/01/2026 com 12x/18x, ou a de 23/09/2026 com 6x/8x). O formato genérico e o campo `programa` aceitam os dois, inclusive vigentes ao mesmo tempo. A primeira tabela é a que o dono subir e publicar.

## 13. Decisões do dono em 03/12/2026 (prevalecem sobre o texto acima)

- **FZ25:** plano 110% TOP, como as demais Yamaha até 250cc. Valores sempre da fonte (coleta do site), nunca fixos no prompt.
- **Validade do Libera Cred:** conta do dia em que a tabela foi enviada ao CRM (`liberacred_tables.created_at`, horário de Brasília), por `libera_cred_table_max_age_days` dias (30). Publicar não renova; a vigência do documento continua obrigatória e, no futuro, ainda não vale. Substitui a regra "conta da vigência".
- **Cota reduzida sem crédito confirmado:** plano com sinal de parcela reduzida (tipo de venda "PARCELA REDUZIDA" ou terminado em " PR", "reduzida/redutor/redução", bem "(NN% = R$ …)") sem `valor_credito_efetivo` positivo e menor que o crédito cheio → `requer_consultor` (`motivo: "cota_reduzida_sem_credito_confirmado"`), sem valores; numa busca por crédito, uma opção assim bloqueia a cotação inteira. Nunca vira cota normal.
- **Fontes antigas de preço:** saem na mesma transação que liga a ferramenta (`docs/implantacao/pr146/A1-ativar-consorcio.sql`), sem período com duas fontes nem sem fonte.

### 13.1 Decisões do dono em 03/12/2026 (segunda rodada)

- **Cota com parcela reduzida:** a ferramenta devolve `percentual_ate_contemplacao` (e `_fmt`), calculado de `credito_ate_contemplacao / credito_cheio` (sem fixar 70%; até 1 casa decimal). É a proporção do crédito cheio considerada até a contemplação, não desconto. O aviso padrão passa a ser: "Esta cota tem parcela reduzida até a contemplação. Até ser contemplado, o crédito considerado é de {credito_ate_contemplacao}, que corresponde a {percentual_ate_contemplacao} do crédito cheio de {credito_cheio}. Depois da contemplação vale o crédito cheio, e as condições dessa fase o consultor explica em detalhe." A MarIAna explica de forma comercial, natural e objetiva, sem mudar valores, não confunde com crédito parcial nem 110% TOP e nunca calcula nem informa a parcela depois da contemplação.
- **Libera Cred:** validade de 30 dias contados do envio ao CRM, com proteções: publicar exige confirmação explícita do gestor quando a vigência do documento tem mais de 30 dias na data do envio ou quando já houve tabela publicada/arquivada do mesmo programa com a mesma vigência (reenvio). A confirmação é feita no ato de publicar e fica gravada na tabela (quem, quando e o quê). A tela mostra a data do documento, a de envio e a de expiração. Tabela vencida não cota; sem tabela válida, consultor.
