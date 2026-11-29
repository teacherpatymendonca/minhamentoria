// LEITURA DO NOTION (Etapa 4) — SOMENTE LEITURA.
// O app só faz consultas (POST .../query e GET .../pages). Nunca cria, edita nem apaga nada no Notion.
// O que sai daqui para o aluno passa por uma lista fechada de campos: "Observações da aula",
// "Exceção concedida" e qualquer anotação interna nem chegam a ser copiados para a resposta.

const NOTION_VERSION = '2025-09-03';
const BASE = process.env.NOTION_API_BASE || 'https://api.notion.com/v1'; // a variável só existe nos testes automáticos
const TTL_MIN = 5;                 // quanto tempo uma leitura fica guardada antes de ir ao Notion de novo
const MAX_PAGINAS = 5;             // trava de segurança: no máximo 500 linhas por consulta

// IDs das fontes de dados (não são segredos). Podem ser trocados por variáveis de ambiente.
const FONTES = {
  alunos: process.env.NOTION_DS_ALUNOS || 'bcbdc95f-8395-457a-90e0-b7e138edad1d',
  pacotes: process.env.NOTION_DS_PACOTES || '4217fea6-5d0f-818b-b974-000b3e033aee',
  aulas: process.env.NOTION_DS_AULAS || '4217fea6-5d0f-8103-bd9a-000b385f611a',
};

// Quais situações aparecem na linha do tempo do aluno nesta etapa (faltas e cancelamentos entram na Etapa 5).
const SITUACOES_VISIVEIS = ['Realizada', 'Reposição'];
// Quais situações já consomem uma aula do pacote (regra completa de faltas e reposições: Etapa 5).
const SITUACOES_QUE_CONSOMEM = ['Realizada', 'Reposição', 'Falta sem aviso'];

const pausa = (ms) => new Promise((r) => setTimeout(r, ms));

// `buscar` pode ser trocado nos testes por um Notion de mentira.
let buscar = (...args) => fetch(...args);
function usarBuscaDeTeste(fn) { buscar = fn; }

function configurado() { return !!process.env.NOTION_TOKEN; }

async function chamar(metodo, caminho, corpo, tentativa = 0) {
  if (!configurado()) { const e = new Error('NOTION_TOKEN não configurado'); e.codigo = 'sem_notion'; throw e; }
  const ctrl = new AbortController();
  const limite = setTimeout(() => ctrl.abort(), 9000);
  let r;
  try {
    r = await buscar(BASE + caminho, {
      method: metodo,
      headers: { Authorization: 'Bearer ' + process.env.NOTION_TOKEN, 'Notion-Version': NOTION_VERSION, 'Content-Type': 'application/json' },
      body: corpo ? JSON.stringify(corpo) : undefined,
      signal: ctrl.signal,
    });
  } catch (e) {
    const err = new Error('Notion indisponível: ' + (e.name === 'AbortError' ? 'tempo esgotado' : String(e)));
    err.codigo = 'indisponivel';
    throw err;
  } finally { clearTimeout(limite); }
  if (r.status === 429 && tentativa < 2) {
    const espera = Math.min(Number(r.headers.get && r.headers.get('retry-after')) || 1, 5);
    await pausa(espera * 1000);
    return chamar(metodo, caminho, corpo, tentativa + 1);
  }
  if (!r.ok) {
    const err = new Error('Notion respondeu ' + r.status);
    err.codigo = r.status === 401 || r.status === 403 ? 'sem_acesso' : r.status === 404 ? 'nao_encontrado' : 'indisponivel';
    throw err;
  }
  return r.json();
}

async function consultar(fonteId, filtro, ordem) {
  const linhas = [];
  let cursor;
  for (let i = 0; i < MAX_PAGINAS; i++) {
    const corpo = { page_size: 100 };
    if (filtro) corpo.filter = filtro;
    if (ordem) corpo.sorts = ordem;
    if (cursor) corpo.start_cursor = cursor;
    const r = await chamar('POST', `/data_sources/${fonteId}/query`, corpo);
    linhas.push(...(r.results || []));
    if (!r.has_more) break;
    cursor = r.next_cursor;
  }
  return linhas;
}

// ---- leitura de propriedades (cada uma devolve um valor simples) ----
const p = (pagina, nome) => (pagina && pagina.properties && pagina.properties[nome]) || null;
function titulo(pg, nome) { const x = p(pg, nome); return x && x.title ? x.title.map((t) => t.plain_text).join('').trim() : ''; }
function texto(pg, nome) { const x = p(pg, nome); return x && x.rich_text ? x.rich_text.map((t) => t.plain_text).join('').trim() : ''; }
function numero(pg, nome) { const x = p(pg, nome); return x && typeof x.number === 'number' ? x.number : null; }
function selecao(pg, nome) { const x = p(pg, nome); return x && x.select ? x.select.name : null; }
function data(pg, nome) { const x = p(pg, nome); return x && x.date ? { inicio: x.date.start || null, fim: x.date.end || null } : null; }
function relacao(pg, nome) { const x = p(pg, nome); return x && x.relation ? x.relation.map((r) => r.id) : []; }
// Só aceita http/https (nunca "javascript:" ou "data:"), para o botão do material ser seguro.
function link(pg, nome) {
  const x = p(pg, nome);
  if (!x || !x.url) return null;
  try { const u = new URL(x.url); return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null; } catch (e) { return null; }
}

const semAcento = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

// ---- cache no banco (evita ir ao Notion a cada abertura de tela e protege contra limite de requisições) ----
async function prepararTabelasNotion(db) {
  try { await db.execute('ALTER TABLE alunos ADD COLUMN notion_aluno_id TEXT'); } catch (e) {}
  try { await db.execute('ALTER TABLE alunos ADD COLUMN publico TEXT'); } catch (e) {} // cópia do "Público" do Notion, para o visual
  await db.execute('CREATE TABLE IF NOT EXISTS cache_notion (chave TEXT PRIMARY KEY, valor TEXT NOT NULL, atualizado_em TEXT NOT NULL)');
}

async function comCache(db, chave, gerar, { forcar = false } = {}) {
  const r = await db.execute({ sql: 'SELECT valor, atualizado_em FROM cache_notion WHERE chave = ?', args: [chave] });
  const guardado = r.rows[0];
  const fresco = guardado && guardado.atualizado_em > new Date(Date.now() - TTL_MIN * 60000).toISOString();
  if (guardado && fresco && !forcar) return { ...JSON.parse(guardado.valor), desatualizado: false };
  try {
    const novo = await gerar();
    await db.execute({ sql: 'INSERT INTO cache_notion (chave, valor, atualizado_em) VALUES (?, ?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor, atualizado_em = excluded.atualizado_em', args: [chave, JSON.stringify(novo), new Date().toISOString()] });
    return { ...novo, desatualizado: false };
  } catch (e) {
    if (guardado) return { ...JSON.parse(guardado.valor), desatualizado: true }; // Notion fora do ar: mostra a última leitura boa
    throw e;
  }
}

// ---- lista de alunos do Notion (só para a professora vincular, no painel) ----
async function listarAlunosNotion() {
  const linhas = await consultar(FONTES.alunos);
  return linhas.map((l) => ({
    id: l.id,
    nome: titulo(l, 'Nome'),
    publico: selecao(l, 'Público'),
    tipo: selecao(l, 'Tipo'),
    status: selecao(l, 'Status'),
  })).filter((a) => a.nome).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
}

function sugerirVinculo(nomeApp, alunosNotion) {
  const alvo = semAcento(nomeApp);
  const exato = alunosNotion.find((a) => semAcento(a.nome) === alvo);
  if (exato) return exato.id;
  const primeiro = alvo.split(/\s+/)[0];
  const parecidos = alunosNotion.filter((a) => semAcento(a.nome).split(/\s+/)[0] === primeiro);
  return parecidos.length === 1 ? parecidos[0].id : null;
}

// ---- a jornada de um aluno ----
function escolherPacote(pacotes) {
  const ativos = pacotes.filter((x) => x.status === 'Ativo');
  const lista = ativos.length ? ativos : pacotes;
  return [...lista].sort((a, b) => String(b.inicio || '').localeCompare(String(a.inicio || '')))[0] || null;
}

function dentroDoPeriodo(dataAula, pacote) {
  if (!pacote || !pacote.inicio || !dataAula) return true;
  const d = dataAula.slice(0, 10);
  return d >= pacote.inicio.slice(0, 10) && (!pacote.fim || d <= pacote.fim.slice(0, 10));
}

// Quantas aulas do pacote já foram consumidas (regra simples desta etapa; faltas e reposições completas na Etapa 5).
function contarPacote(pacote, aulas) {
  if (!pacote || pacote.contratadas == null) return null;
  const consumidas = aulas.filter((a) => SITUACOES_QUE_CONSOMEM.includes(a.situacao) && dentroDoPeriodo(a.data, pacote)).length;
  return { ...pacote, consumidas, restam: Math.max(pacote.contratadas - consumidas, 0) };
}

async function lerPagina(id) { return chamar('GET', `/pages/${id}`); }

// "Público" do aluno no Notion (Adulto, Adolescente ou Criança). É a única informação do cadastro usada aqui.
// Devolve o nome do público, null (campo vazio no Notion) ou undefined (não deu para ler agora: quem chama não apaga nada).
async function lerPublico(notionAlunoId) {
  try { return selecao(await lerPagina(notionAlunoId), 'Público'); }
  catch (e) { if (e.codigo === 'sem_notion' || e.codigo === 'sem_acesso') throw e; return undefined; }
}

async function lerJornada(notionAlunoId) {
  const filtroAluno = { property: 'Aluno', relation: { contains: notionAlunoId } };
  const [linhasPacotes, linhasAulas, publico] = await Promise.all([
    consultar(FONTES.pacotes, filtroAluno),
    consultar(FONTES.aulas, filtroAluno, [{ property: 'Data', direction: 'descending' }]),
    lerPublico(notionAlunoId),
  ]);

  const pacotes = linhasPacotes.map((l) => {
    const per = data(l, 'Período');
    return { nome: titulo(l, 'Pacote'), contratadas: numero(l, 'Aulas contratadas'), porSemana: numero(l, 'Aulas por semana'), semestre: selecao(l, 'Semestre'), status: selecao(l, 'Status'), inicio: per && per.inicio, fim: per && per.fim };
  });
  const pacote = escolherPacote(pacotes);

  // Só os campos que o aluno pode ver. "Observações da aula", "Exceção concedida", "Ausentes" e
  // "Link da gravação" NÃO são lidos aqui de propósito.
  const aulas = linhasAulas.map((l) => {
    const d = data(l, 'Data');
    return {
      id: l.id,
      nome: titulo(l, 'Aula'),
      data: d && d.inicio,
      situacao: selecao(l, 'Situação'),
      topicos: texto(l, 'Tópicos trabalhados'),
      resumo: texto(l, 'Resumo para o aluno'),
      licao: texto(l, 'Lição de casa / homework'),
      arcoId: relacao(l, 'Arco')[0] || null,
      materiaisIds: relacao(l, 'Materiais usados'),
    };
  });

  const visiveis = aulas.filter((a) => SITUACOES_VISIVEIS.includes(a.situacao) && dentroDoPeriodo(a.data, pacote));

  // Arcos (título e objetivo) e materiais (título e link) das aulas que aparecem.
  const arcosIds = [...new Set(visiveis.map((a) => a.arcoId).filter(Boolean))];
  const arcos = {};
  for (const id of arcosIds) {
    try {
      const pg = await lerPagina(id);
      arcos[id] = { nome: titulo(pg, 'Arco'), objetivo: texto(pg, 'Objetivo do arco') };
    } catch (e) { if (e.codigo === 'sem_notion' || e.codigo === 'sem_acesso') throw e; }
  }
  const materiais = {};
  const idsMateriais = [...new Set(visiveis.slice(0, 1).flatMap((a) => a.materiaisIds))]; // só a aula mais recente mostra o material
  for (const id of idsMateriais) {
    try {
      const pg = await lerPagina(id);
      const url = link(pg, 'Link do arquivo');
      if (url) materiais[id] = { titulo: titulo(pg, 'Título do material'), url };
    } catch (e) { if (e.codigo === 'sem_notion' || e.codigo === 'sem_acesso') throw e; }
  }

  return {
    publico,
    pacote: contarPacote(pacote, aulas),
    aulas: visiveis.map((a) => ({
      id: a.id,
      nome: a.nome,
      data: a.data,
      reposicao: a.situacao === 'Reposição',
      topicos: a.topicos,
      resumo: a.resumo,
      licao: a.licao,
      arco: a.arcoId && arcos[a.arcoId] ? { id: a.arcoId, ...arcos[a.arcoId] } : null,
      materiais: a.materiaisIds.map((id) => materiais[id]).filter(Boolean),
    })),
  };
}

const chaveJornada = (notionAlunoId) => 'jornada:' + notionAlunoId;
const jornadaComCache = (db, notionAlunoId, opcoes) => comCache(db, chaveJornada(notionAlunoId), () => lerJornada(notionAlunoId), opcoes);

module.exports = {
  configurado, prepararTabelasNotion, listarAlunosNotion, sugerirVinculo, jornadaComCache, lerPublico,
  // para testes:
  usarBuscaDeTeste, lerJornada, contarPacote, FONTES,
};
