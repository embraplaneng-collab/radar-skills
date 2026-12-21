# Radar de Skills

Coleta semanal das skills do Claude no GitHub (toda segunda, 7h07 de Brasília), para o painel Radar de Skills da Central Embraplan.

- `coletar.mjs`: busca os repositórios, calcula ganho de estrelas na semana, nota e categorias.
- `traduzir.mjs`: traduz as descrições para o português pela Claude API (secret `ANTHROPIC_API_KEY`; sem ele, a tradução é pulada).
- `dados/skills.json`: resultado lido pelo painel.
- `dados/traducoes.json`: traduções já feitas (cada descrição é traduzida uma vez só).
- `dados/historico/`: estrelas de cada repositório por data (base do ganho da semana).

Para rodar na hora: aba **Actions** > **Coletar skills** > **Run workflow**.
