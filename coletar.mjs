// Radar de Skills do Claude: coleta semanal no GitHub (roda no GitHub Actions, toda segunda 7h de Brasília).
// Saída: dados/skills.json (lido pelo painel) e dados/historico/AAAA-MM-DD.json (estrelas por repositório, para o ganho da semana).
// Node 20+ com fetch. Token em GITHUB_TOKEN (no Actions já vem pronto). Tradução das descrições: traduzir.mjs (Claude API, ANTHROPIC_API_KEY).
// Rodar local: GITHUB_TOKEN=$(gh auth token) NODE_USE_ENV_PROXY=1 node coletar.mjs
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { traduzir } from './traduzir.mjs';
import { sugerir } from './sugerir.mjs';

const AQUI = dirname(fileURLToPath(import.meta.url));
const DADOS = process.env.SAIDA || join(AQUI, 'dados');
const HIST = join(DADOS, 'historico');
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
const DIA = 86400000;
const SO_BUSCA = process.env.SO_BUSCA === '1'; // teste local: só a busca (sem ler estrelas por repositório)
const agora = new Date();
const hoje = agora.toISOString().slice(0, 10);
const semanaAtras = new Date(agora - 7 * DIA).toISOString().slice(0, 10);

// Buscas (cada uma traz até 1.000 repositórios, ordenados por estrelas). Corte: 50 estrelas ou mais, ou criado nos últimos 7 dias.
const BUSCAS = [
  'topic:claude-skills stars:>=50',
  'topic:agent-skills stars:>=50',
  'topic:claude-code-skills stars:>=30',
  'topic:claude-skill stars:>=30',
  'topic:claude-code-skill stars:>=30',
  'topic:anthropic-skills stars:>=20',
  'claude skills in:name,description stars:>=100',
  `topic:claude-skills created:>=${semanaAtras} stars:>=3`,
  `topic:agent-skills created:>=${semanaAtras} stars:>=3`,
  `claude skill in:name,description created:>=${semanaAtras} stars:>=5`,
];
const FIXOS = ['anthropics/skills'];

// Categorias por palavra-chave (nome, descrição e tópicos). Uma skill pode cair em várias. Sem nenhuma: "Outros".
const CATEGORIAS = [
  ['Documentos', /\b(pdf|docx?|word|excel|xlsx|pptx?|powerpoint|slides?|document|spreadsheet|markdown|resume|cv)\b/i],
  ['Design e imagem', /\b(design|ui|ux|figma|image|images|icon|icons|logo|css|tailwind|frontend|front-end|canva|illustration|svg|brand|blender|3d|photo|photos)\b/i],
  ['Vídeo e animação', /\b(video|videos|animation|animations|motion|remotion|manim|youtube|explainer|gif)\b/i],
  ['Marketing e conteúdo', /\b(marketing|seo|copywriting|copy|content|social|instagram|linkedin|tiktok|twitter|newsletter|blog|ads|growth|writing|writer|write|storytelling)\b/i],
  ['Dados e planilhas', /\b(data|dataset|analytics|sql|database|csv|chart|charts|visuali[sz]ation|pandas|bi|dashboard)\b/i],
  ['Programação', /\b(coding|programming|debug|debugging|refactor|refactoring|testing|tests|unit|tdd|code review|typescript|javascript|python|react|nextjs|backend|devops|php|rust|golang|java|swift|kotlin|sql|security|pentest)\b/i],
  ['Automação e integrações', /\b(mcp|automation|automate|workflow|workflows|integration|integrations|n8n|zapier|browser|scraping|scraper|playwright|orchestration|multi agent|swarm)\b/i],
  ['Produtividade', /\b(productivity|email|gmail|calendar|notes|notion|obsidian|todo|task|tasks|meeting|personal|assistant)\b/i],
  ['Coleções', /\b(awesome|collection|curated|list|marketplace|library|hub|registry|directory)\b/i],
];

let LOGS = 0;
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
async function gh(caminho, aceitar = 'application/vnd.github+json') {
  for (let t = 0; t < 4; t++) {
    const r = await fetch('https://api.github.com' + caminho, {
      headers: { Accept: aceitar, 'User-Agent': 'radar-skills', ...(TOKEN ? { Authorization: 'Bearer ' + TOKEN } : {}) },
    });
    if (r.ok) return r.json();
    if (LOGS++ < 8) console.log(`aviso: ${r.status} em ${caminho.slice(0, 90)}: ${(await r.clone().text()).slice(0, 160)}`);
    const limite = r.headers.get('x-ratelimit-remaining') === '0' || r.headers.get('retry-after');
    if (r.status === 403 && !limite) return null; // proibido (não é limite): segue sem esse dado
    if (r.status === 403 || r.status === 429) {
      const reset = Number(r.headers.get('x-ratelimit-reset') || 0) * 1000;
      const ms = Math.min(Math.max(reset - Date.now(), 5000), 65000);
      console.log(`limite da API (${r.status}), esperando ${Math.round(ms / 1000)} s`);
      await espera(ms);
      continue;
    }
    if (r.status === 422 || r.status === 404) return null;
    await espera(2000 * (t + 1));
  }
  return null;
}

// tópicos que todo repositório de skill usa (não dizem o que a skill faz): ficam fora das categorias
const GENERICOS = /^(claude|claude-code|claude-ai|claude-skills?|claude-code-skills?|claude-code-plugins?|claude-plugin|agent-skills?|skills?|codex|codex-skills?|cursor|opencode|openclaw|openclaw-skills|gemini-cli|antigravity|anthropic|anthropic-skills|ai|llm|ai-agents?|agents?|agentic-ai|ai-tools|prompt-engineering)$/;
function categorias(repo) {
  const tops = (repo.topics || []).filter((t) => !GENERICOS.test(t));
  const txt = [repo.name.replace(/[-_]/g, ' '), repo.description || '', tops.join(' ').replace(/-/g, ' ')].join(' ');
  const c = CATEGORIAS.filter(([, re]) => re.test(txt)).map(([n]) => n);
  return c.length ? c : ['Outros'];
}

function ultimoHistorico() {
  // foto mais recente com 6 dias ou mais (base do ganho da semana)
  if (!existsSync(HIST)) return null;
  const limite = new Date(agora - 6 * DIA).toISOString().slice(0, 10);
  const f = readdirSync(HIST).filter((n) => /^\d{4}-\d{2}-\d{2}\.json$/.test(n) && n.slice(0, 10) <= limite).sort().pop();
  return f ? { data: f.slice(0, 10), estrelas: JSON.parse(readFileSync(join(HIST, f), 'utf8')) } : null;
}

// Estrelas dos últimos 7 dias pelos horários das estrelas (usado quando ainda não há foto da semana anterior).
async function ganhoPorEstrelas(nome, total) {
  const ult = Math.ceil(total / 100);
  if (ult > 400) return null; // a API só lista até 40 mil estrelas
  let n = 0;
  for (let p = ult, k = 0; p >= 1 && k < 3; p--, k++) {
    const l = await gh(`/repos/${nome}/stargazers?per_page=100&page=${p}`, 'application/vnd.github.star+json');
    if (!l) return null;
    const novos = l.filter((s) => new Date(s.starred_at) >= new Date(agora - 7 * DIA)).length;
    n += novos;
    if (novos < l.length) return n;
  }
  return n; // 300+ na semana (limite de páginas)
}

async function main() {
  mkdirSync(HIST, { recursive: true });
  const repos = new Map();
  for (const q of BUSCAS) {
    let lidos = 0;
    for (let p = 1; p <= 10; p++) {
      const r = await gh(`/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=100&page=${p}`);
      await espera(2200); // busca: 30 por minuto
      if (!r || !r.items) break;
      r.items.forEach((x) => repos.set(x.full_name.toLowerCase(), x));
      lidos += r.items.length;
      if (r.items.length < 100 || lidos >= r.total_count) break;
    }
    console.log(`${q}: ${lidos}`);
  }
  for (const f of SO_BUSCA ? [] : FIXOS) {
    const x = await gh('/repos/' + f);
    if (x) repos.set(x.full_name.toLowerCase(), x);
  }

  const lista = [...repos.values()].filter((x) => !x.archived && !x.fork && !x.disabled);
  const base = ultimoHistorico();
  console.log(`${lista.length} repositórios; foto anterior: ${base ? base.data : 'nenhuma'}`);

  // ganho da semana: 1) criado nos últimos 7 dias = todas as estrelas; 2) diferença para a foto anterior; 3) horários das estrelas (top 300)
  const itens = lista.map((x) => {
    const criado = new Date(x.created_at);
    let ganho = null;
    if (agora - criado <= 7 * DIA) ganho = x.stargazers_count;
    else if (base && base.estrelas[x.full_name.toLowerCase()] != null) ganho = Math.max(0, x.stargazers_count - base.estrelas[x.full_name.toLowerCase()]);
    return { x, ganho };
  });
  const semGanho = itens.filter((i) => i.ganho == null).sort((a, b) => b.x.stargazers_count - a.x.stargazers_count).slice(0, SO_BUSCA ? 0 : 200);
  for (const i of semGanho) {
    const g = await ganhoPorEstrelas(i.x.full_name, i.x.stargazers_count);
    if (g != null) i.ganho = g;
  }

  const lg = (v) => Math.log10(1 + Math.max(0, v || 0));
  const maxG = Math.max(1, ...itens.map((i) => lg(i.ganho)));
  const maxS = Math.max(1, ...itens.map((i) => lg(i.x.stargazers_count)));
  const maxF = Math.max(1, ...itens.map((i) => lg(i.x.forks_count)));
  const ativ = (d) => { const a = (agora - new Date(d)) / DIA; return a <= 7 ? 1 : a <= 30 ? 0.7 : a <= 90 ? 0.4 : 0.1; };

  const saida = itens.map(({ x, ganho }) => {
    const s = lg(x.stargazers_count) / maxS, f = lg(x.forks_count) / maxF, a = ativ(x.pushed_at);
    const nota = ganho == null ? 0.6 * s + 0.2 * f + 0.2 * a : 0.5 * (lg(ganho) / maxG) + 0.3 * s + 0.1 * f + 0.1 * a;
    return {
      nome: x.full_name, repo: x.name, dono: x.owner.login, descricao: (x.description || '').trim().slice(0, 280),
      estrelas: x.stargazers_count, forks: x.forks_count, linguagem: x.language || '',
      topicos: (x.topics || []).filter((t) => !GENERICOS.test(t)).slice(0, 8), categorias: categorias(x),
      criado: x.created_at.slice(0, 10), atualizado: x.pushed_at.slice(0, 10), ganho_semana: ganho, nota: Math.round(nota * 100) / 10,
    };
  }).sort((a, b) => (b.ganho_semana ?? -1) - (a.ganho_semana ?? -1) || b.estrelas - a.estrelas);

  await traduzir(saida, join(DADOS, 'traducoes.json'));
  await sugerir(saida, join(DADOS, 'sugestoes.json')); // sem SUGESTOES_MAX só aplica as que já existem, sem custo

  const foto = {};
  saida.forEach((s) => (foto[s.nome.toLowerCase()] = s.estrelas));
  writeFileSync(join(HIST, hoje + '.json'), JSON.stringify(foto));
  writeFileSync(join(DADOS, 'skills.json'), JSON.stringify({
    gerado_em: agora.toISOString(), base_ganho: base ? base.data : null, total: saida.length,
    categorias: [...CATEGORIAS.map(([n]) => n), 'Outros'], buscas: BUSCAS, itens: saida,
  }));
  console.log(`gravado: ${saida.length} skills em ${join(DADOS, 'skills.json')}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
