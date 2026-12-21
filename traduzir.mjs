// Tradução das descrições (inglês -> português do Brasil) pela Claude API, usada pelo coletar.mjs.
// Cache em dados/traducoes.json (texto original -> tradução): cada descrição é traduzida uma vez só;
// nas coletas seguintes só vão para a API as descrições novas ou alteradas.
// Chave em ANTHROPIC_API_KEY (secret do repositório). Sem a chave, a tradução é pulada e o painel mostra o original.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const MODELO = process.env.MODELO_TRADUCAO || 'claude-opus-5-5';
const LOTE = 60; // descrições por chamada

const ESQUEMA = {
  type: 'object',
  properties: {
    t: {
      type: 'array',
      items: {
        type: 'object',
        properties: { i: { type: 'integer' }, pt: { type: 'string' } },
        required: ['i', 'pt'],
        additionalProperties: false,
      },
    },
  },
  required: ['t'],
  additionalProperties: false,
};

const SISTEMA =
  'Você traduz descrições curtas de repositórios do GitHub (skills e ferramentas para o Claude e outros agentes de IA) para o português do Brasil. ' +
  'Escreva como um brasileiro escreveria: natural, direto, sem traduzir ao pé da letra. ' +
  'Mantenha em inglês nomes de produtos, empresas, bibliotecas, comandos e termos técnicos de uso comum no Brasil (Claude, Claude Code, skill, MCP, API, prompt, agent, framework etc.). ' +
  'Preserve emojis, números e links. Se a descrição já estiver em português, devolva como está; se estiver em outra língua, traduza para o português. ' +
  'Não acrescente nada que não esteja no original. Devolva uma tradução para cada item, com o mesmo número i.';

async function traduzirLote(client, textos) {
  const entrada = textos.map((t, i) => ({ i, texto: t }));
  const r = await client.beta.messages.create({
    model: MODELO,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: { type: 'json_schema', schema: ESQUEMA } },
    system: SISTEMA,
    messages: [{ role: 'user', content: JSON.stringify(entrada) }],
  });
  if (r.stop_reason === 'refusal') throw new Error('recusado: ' + (r.stop_details?.category || ''));
  if (r.stop_reason === 'max_tokens') throw new Error('resposta cortada (max_tokens)');
  const texto = r.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  const out = {};
  for (const { i, pt } of JSON.parse(texto).t) if (textos[i] != null && pt && pt.trim()) out[textos[i]] = pt.trim();
  return out;
}

// itens: lista do skills.json; grava item.descricao_pt. Devolve quantas foram traduzidas nesta rodada.
export async function traduzir(itens, arquivoCache) {
  const cache = existsSync(arquivoCache) ? JSON.parse(readFileSync(arquivoCache, 'utf8')) : {};
  const faltam = [...new Set(itens.map((x) => x.descricao).filter((d) => d && !cache[d]))];
  let novas = 0;
  if (faltam.length && !process.env.ANTHROPIC_API_KEY) {
    console.log(`tradução pulada (sem ANTHROPIC_API_KEY): ${faltam.length} descrições sem tradução`);
  } else if (faltam.length) {
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    const client = new Anthropic();
    for (let k = 0; k < faltam.length; k += LOTE) {
      const lote = faltam.slice(k, k + LOTE);
      try {
        const r = await traduzirLote(client, lote);
        Object.assign(cache, r);
        novas += Object.keys(r).length;
      } catch (e) {
        console.log(`tradução: lote ${k / LOTE + 1} falhou (${e.message}); fica para a próxima coleta`);
      }
    }
    console.log(`tradução: ${novas} de ${faltam.length} descrições novas traduzidas (${MODELO})`);
  }
  // só guarda o que ainda está no radar
  const usado = {};
  for (const x of itens) {
    if (x.descricao && cache[x.descricao]) {
      x.descricao_pt = cache[x.descricao];
      usado[x.descricao] = cache[x.descricao];
    }
  }
  writeFileSync(arquivoCache, JSON.stringify(usado));
  return novas;
}
