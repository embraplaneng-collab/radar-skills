// Tradução das descrições (inglês -> português do Brasil) pela Claude API, usada pelo coletar.mjs.
// Cache em dados/traducoes.json (texto original -> tradução): cada descrição é traduzida uma vez só;
// nas coletas seguintes só vão para a API as descrições novas ou alteradas.
// Chave em ANTHROPIC_API_KEY (secret do repositório). Sem a chave, a tradução é pulada e o painel mostra o original.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const MODELO = process.env.MODELO_TRADUCAO || 'claude-haiku-5-5';
const LOTE = 60; // descrições por chamada
const LOTES_MAX = Number(process.env.LOTES_MAX || 0); // teste barato: traduz só os primeiros N lotes (0 = todos)
const PARALELO = 6; // chamadas ao mesmo tempo
const MINUTOS_MAX = Number(process.env.MINUTOS_TRADUCAO || 30); // depois disso não começa lote novo; o resto fica para a próxima coleta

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
  'Mantenha em inglês nomes de produtos, empresas, bibliotecas, comandos e termos técnicos de uso comum no Brasil (Claude, Claude Code, skill, MCP, API, prompt, framework etc.). ' +
  'Traduza "agent" como "agente" ("AI agents" = "agentes de IA"), menos quando fizer parte de um nome próprio. ' +
  'Preserve emojis, números e links. Se a descrição já estiver em português, devolva como está; se estiver em outra língua (inclusive chinês, japonês ou coreano), traduza tudo para o português. ' +
  'Não acrescente nada que não esteja no original. Devolva uma tradução para cada item, com o mesmo número i.';

// resposta recusada vai para outro modelo; o Haiku não aceita essa opção (o lote recusado fica para a próxima coleta)
const RESERVA = MODELO.includes('haiku') ? {} : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' };

// resposta que voltou ainda em chinês/japonês/coreano (mais de 20% do texto): não guarda, vai de novo na próxima coleta
const semTraduzir = (t) => (t.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g) || []).length > t.length * 0.2;

const tokens = { entrada: 0, saida: 0 };

async function traduzirLote(client, textos) {
  const entrada = textos.map((t, i) => ({ i, texto: t }));
  const r = await client.beta.messages.create({
    model: MODELO,
    max_tokens: 16000,
    ...RESERVA,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: ESQUEMA } },
    system: SISTEMA,
    messages: [{ role: 'user', content: JSON.stringify(entrada) }],
  });
  if (r.stop_reason === 'refusal') throw new Error('recusado: ' + (r.stop_details?.category || ''));
  if (r.stop_reason === 'max_tokens') throw new Error('resposta cortada (max_tokens)');
  const texto = r.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  tokens.entrada += r.usage?.input_tokens || 0;
  tokens.saida += r.usage?.output_tokens || 0;
  const out = {};
  for (const { i, pt } of JSON.parse(texto).t) if (textos[i] != null && pt && pt.trim() && !semTraduzir(pt)) out[textos[i]] = pt.trim();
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
    const client = new Anthropic({ timeout: 180000, maxRetries: 1 }); // 3 min por chamada: lote travado aparece no log em vez de segurar a execução
    const limite = Date.now() + MINUTOS_MAX * 60000;
    const lotes = [];
    for (let k = 0; k < faltam.length; k += LOTE) lotes.push(faltam.slice(k, k + LOTE));
    if (LOTES_MAX) lotes.length = Math.min(lotes.length, LOTES_MAX);
    let prox = 0;
    const trabalhar = async () => {
      while (prox < lotes.length && Date.now() < limite) {
        const n = prox++;
        try {
          const r = await traduzirLote(client, lotes[n]);
          Object.assign(cache, r);
          novas += Object.keys(r).length;
          writeFileSync(arquivoCache, JSON.stringify(cache)); // salva a cada lote: se a execução cair, o que já foi pago não se perde
          console.log(`tradução: lote ${n + 1} de ${lotes.length} ok`);
        } catch (e) {
          console.log(`tradução: lote ${n + 1} falhou (${e.message}); fica para a próxima coleta`);
        }
      }
    };
    await Promise.all(Array.from({ length: PARALELO }, trabalhar));
    console.log(`tradução: ${novas} de ${faltam.length} descrições novas traduzidas (${MODELO}); tokens: ${tokens.entrada} de entrada, ${tokens.saida} de saída`);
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
