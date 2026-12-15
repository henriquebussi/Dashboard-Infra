# Dashboard SB100 — GCP FinOps Observatory

Painel de infraestrutura e FinOps com frontend React/Vite e API FastAPI. O modo **Demo** permite explorar o painel sem configurar serviços externos.

## Contas de acesso

Depois de instalar as dependências, crie o primeiro administrador no terminal, usando o mesmo `DASHBOARD_STATE_DB` que a API. A senha é solicitada sem eco.

```bash
.venv/bin/python -m scripts.create_admin admin@example.org
```

O administrador cadastra leitores e outros administradores no menu **Usuários**. O botão **Abrir demonstração** na tela de login abre uma versão com dados simulados sem conta. Ao abrir um banco antigo, a API desativa contas que ainda usam a antiga senha de demonstração. Um administrador pode reativá-las definindo uma nova senha.

O navegador usa uma sessão de até oito horas em cookie `Secure`, `HttpOnly` e `SameSite=Strict`. Sair ou mudar a senha, e-mail ou função revoga a sessão no servidor. Publique em HTTPS com frontend e API no mesmo site, de preferência servindo `/api` pela mesma origem. Para origens distintas no mesmo site, inclua a origem exata do frontend em `CORS_ORIGINS`. Clientes de API existentes podem continuar usando seus tokens Bearer ou HTTP Basic com contas ativas.

## Instalação

Na raiz do projeto, com Python 3.14 e Node.js 22:

```bash
python3.14 -m venv .venv
.venv/bin/python -m pip install -r requirements.lock
npm ci
```

## Como rodar

Abra dois terminais na raiz do projeto.

**Terminal 1 — Backend**

```bash
.venv/bin/python main.py
```

**Terminal 2 — Frontend**

```bash
npm run dev
```

Acesse o [dashboard](http://localhost:5173) ou a [documentação da API](http://localhost:8000/docs). Para parar, pressione **Ctrl+C** em cada terminal.

## Banco de dados local

O backend cria automaticamente o arquivo `dashboard-state.sqlite3` ao iniciar. O SQLite guarda as contas, as regras personalizadas e a trilha de auditoria. Configure `DASHBOARD_STATE_DB` no `.env` para usar outro caminho.

O Git ignora o arquivo padrão. Cada clone começa com seu próprio banco local sem contas pré-cadastradas.

## Integrações opcionais

Se ainda não tiver um arquivo `.env`, copie o [modelo](.env.example).

```bash
cp -n .env.example .env
```

- **GCP** — configure `GCP_PROJECT_ID` ou `GCP_PROJECT_MAP` para projetos separados por ambiente. O backend usa Application Default Credentials (ADC) para Monitoring e Logging. Para diagnosticar a conexão, execute `.venv/bin/python scripts/check_gcp.py --diagnose`.
- **Qdrant** — configure `QDRANT_URL` com a URL base da API REST e, quando exigida, `QDRANT_API_KEY` com uma chave de leitura. Para homologação e desenvolvimento, use os sufixos `_STAGING` e `_DEV`. Na aba **Qdrant**, no modo **Real**, o cartão mostra o total de coleções visíveis e permite consultar estado, otimizador, segmentos e contagens aproximadas de pontos e vetores indexados de uma coleção. O escopo permite selecionar ambiente e coleção. O indicador de disponibilidade reflete a última tentativa de listar as coleções. As leituras são pontuais, com coleta a cada 60 s e horário em UTC. A seção de performance usa o histograma de buscas e consultas REST de `/metrics`. As contagens e a latência média são acumuladas no endpoint configurado desde o início do processo.
- **Redis** — o cache é opcional. Para ativar, inicie o Redis com `docker compose up -d redis` e defina `REDIS_ENABLED=true` no `.env`.

Reinicie o backend após editar o `.env`. Consulte o [inventário de métricas](METRIC_SOURCES.md) para detalhes sobre dados disponíveis.

O endereço do Dashboard acompanha ambiente, aba e período. Copie-o para reabrir o mesmo recorte após o login. Um intervalo personalizado guarda as datas e seus limites em UTC para manter a mesma consulta em outros fusos. Ao selecionar uma janela válida sem leituras, o painel indica que o intervalo está sem amostras.

Os gráficos exibem um painel por unidade. Em **Ver amostras em tabela**, consulte os valores e horários do mesmo painel, com paginação quando necessário. Uma célula **Sem amostra** identifica uma lacuna na série. As minisséries dos cartões podem ser consultadas em tabela no detalhe do indicador.

## Contratos de métricas e custos

O inventário em **SLA → Fontes e diagnóstico** prioriza o servidor da Fatec Pompeia (`internal-server`). O health da aplicação e do cache não mede CPU, memória ou disco do host. AWS (`aws`) e Tokens Locais (`local-tokens`) também estão sem coleta. Vertex AI permanece em `gcp`. Cada fonte conserva seu escopo, sem preenchimento automático com dados de outro provedor.

- `technical_source` identifica a fonte técnica. O resumo mantém `gcp` como padrão legado. As respostas de Qdrant usam `qdrant` e preservam `observed_at`, os campos próprios e as contagens nulas quando ausentes.
- No resumo, `source` descreve a proveniência da leitura (`gcp`, `cache`, `demo`, `estimated` ou `unavailable`). O modo `data_source=demo` prevalece sobre os padrões individuais. Uma leitura direta de outra infraestrutura exigirá evolução explícita da proveniência.
- Leituras em USD ou BRL incluem `cost.currency` e `cost.amount` na unidade original, sem câmbio. Para outras unidades, `cost` é nulo. O ambiente e o período vêm de `filter_params`. O valor legado `current_value` permanece por compatibilidade. Use `cost.amount` para distinguir zero observado de ausência de valor (`null`), inclusive quando `available=false`, `source=unavailable` ou falta a regra de uma estimativa em `reason`. Sem billing, os dois custos GCP ficam indisponíveis.

O painel carrega após a autenticação ou a entrada em demonstração offline. A métrica em destaque e o explorador compartilham a primeira página de descritores ativos enquanto o diagnóstico estiver montado no mesmo ambiente. Use **Atualizar catálogo** para renovar a lista. O filtro de atividade e as páginas seguintes têm consultas próprias. As séries preservam seu período e a paginação.

## Observabilidade do Cloud Run

No modo **Real**, abra **SLA → Fontes e diagnóstico → Tráfego e disponibilidade do Cloud Run**. O frontend consulta `GET /api/v1/gcp/observability` com o ambiente e o período selecionados. O backend usa o cliente Cloud Monitoring e as credenciais ADC existentes, deduplica consultas e reaproveita o cache quando habilitado.

- **Tráfego.** `run.googleapis.com/request_count` é um contador delta por revisão. O painel soma todas as revisões por serviço e região, usa `response_code_class` para contar 4xx e 5xx e divide cada contagem pelo total observado. As contagens e taxas por classe exigem que todas as requisições observadas tenham classificação HTTP. O denominador zero deixa as taxas em branco. A média usa os minutos com amostras. O pico consolidado usa o maior total simultâneo por minuto observado. Requisições que não chegam à revisão ficam fora dessa métrica. Períodos predefinidos terminam dois minutos antes do minuto atual para acomodar o atraso de ingestão. Intervalos personalizados de até 90 dias preservam os limites escolhidos. [Descritor do Cloud Run](https://docs.cloud.google.com/monitoring/api/metrics_gcp_p_z#run)
- **Crescimento.** Para 7, 30 e 90 dias, o painel compara dois blocos consecutivos de dias UTC completos anteriores ao fim selecionado. A comparação exige amostras em todos os dias dos dois blocos. No consolidado, a cobertura exige amostras de todos os serviços com série histórica retornada no escopo. Uma base de zero exibe os totais sem percentual. A leitura remota agrega o histórico por dia e consulta até 180 dias.
- **Disponibilidade.** O backend lista primeiro os Uptime Checks existentes e usa `monitoring.googleapis.com/uptime_check/check_passed` para dividir sondagens que passaram pelo total observado, incluindo resultados falsos. O consolidado é ponderado pelo número de sondagens. Checks com alvo Cloud Run identificável são associados por região e serviço. Para checks por URL em escopo por projeto, configure `GCP_UPTIME_CHECK_SERVICES` no formato da [.env.example](.env.example). Checks sem vínculo ficam fora do SLI. [Métrica de Uptime Checks](https://docs.cloud.google.com/monitoring/charts/uptime-charts)
- **Escopo e permissões.** A coleta usa o mesmo mapeamento de projetos ou filtro por label do painel. A identidade já configurada precisa de leitura das séries e de listagem de Uptime Checks (`monitoring.timeSeries.list`, `monitoring.uptimeCheckConfigs.list`). Sem checks vinculados, a UI mostra **Sem monitoramento vinculado**. Sem pontos, mostra **Sem amostras**. Falha da API ou de autorização aparece como **Coleta indisponível**. A aplicação só faz leituras. [API de Uptime Checks](https://docs.cloud.google.com/monitoring/api/ref_v3/rest/v3/projects.uptimeCheckConfigs)

Na aba **Processamento**, a duração do BigQuery usa os segundos registrados para consultas concluídas com sucesso, ponderados pela quantidade de execuções. As falhas somam as conclusões com status de erro nos intervalos observados. Se a consulta filtrada não retorna amostras de erro, o painel mantém a leitura indisponível. O **Pico observado de CPU** em **Geral / SLA** representa a maior utilização registrada entre as VMs do Compute Engine na janela selecionada. [Métricas do BigQuery](https://docs.cloud.google.com/monitoring/api/metrics_gcp_a_b#bigquery), [métricas do Compute Engine](https://docs.cloud.google.com/monitoring/api/metrics_gcp_c#compute)

## Relatórios de desempenho

Em **Exportar área → Relatórios de desempenho**, administradores podem gerar um relatório imediatamente ou agendar o envio diário, semanal ou mensal em CSV, XLSX ou PDF. O relatório usa as métricas reais do ambiente selecionado. Os agendamentos e o histórico das alterações ficam no SQLite.

Os relatórios e as exportações de área incluem a origem e, quando a coleta fornece esses dados, a janela em UTC, a cobertura e o horário da coleta de cada indicador. A janela identifica o intervalo consultado. A cobertura informa os intervalos com amostras dentro dele.

Para enviar por e-mail, configure `REPORT_SMTP_HOST`, `REPORT_SMTP_PORT` e `REPORT_SMTP_FROM` no `.env`. Configure também `REPORT_SMTP_USER` e `REPORT_SMTP_PASSWORD` quando o servidor SMTP exigir autenticação. `REPORT_SMTP_STARTTLS=true` habilita TLS. Reinicie o backend após configurar. O processo do backend executa os agendamentos enquanto está ativo. Enquanto o SMTP estiver sem configuração, os agendamentos ficam na fila. Com o SMTP configurado, falhas de geração ou envio aparecem no painel e têm nova tentativa em 15 minutos.

## Build e testes

- `npm run build` gera o frontend em `dist/`.
- `.venv/bin/python -m pytest -q` executa os testes do backend.
- `node --test tests/*.test.cjs` executa os testes do frontend.

Para executar os testes de interface com Chromium, Playwright e axe-core, instale as ferramentas em um diretório temporário separado das dependências da aplicação. O teste usa respostas controladas e grava capturas e resultados em diretórios ignorados pelo Git. Defina `CHROMIUM_PATH` caso o Chromium esteja em outro caminho.

```sh
audit_tools=$(mktemp -d)
npm install --prefix "$audit_tools" --ignore-scripts --no-audit --no-fund playwright@1.63.0 axe-core@4.10.3
npm run build
NODE_PATH="$audit_tools/node_modules" node tests/audit-ui.cjs dist test-results/auditoria
NODE_PATH="$audit_tools/node_modules" node tests/audit-ui.cjs dist test-results/regressoes --operational
NODE_PATH="$audit_tools/node_modules" node tests/audit-ui.cjs dist test-results/usabilidade --usability
```

## Tecnologias utilizadas

- **Frontend** — React 19, TypeScript, Vite, Tailwind CSS, Radix UI, shadcn/ui, ApexCharts e Wouter.
- **Backend** — Python, FastAPI, Pydantic e Uvicorn.
- **Persistência e cache** — SQLite para contas, limites e auditoria. Redis opcional via Docker Compose.
- **Integrações** — Google Cloud Monitoring, Google Cloud Logging e Qdrant.
- **Exportação** — CSV, OpenPyXL para XLSX e ReportLab para PDF.
- **Ferramentas de desenvolvimento** — Antigravity, OpenCode e Codex.
