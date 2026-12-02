// LEITURA DO NOTION (Etapas 4 e 5) — SOMENTE LEITURA.
// O app só faz consultas (POST .../query e GET .../pages). Nunca cria, edita nem apaga nada no Notion.
// O que sai daqui para o aluno passa por uma lista fechada de campos (montarJornada): "Observações da aula",
// "Exceção concedida" e qualquer anotação interna nunca chegam à resposta do aluno.

const regras = require('./regras');

const NOTION_VERSION = '2025-09-03';
const BASE = process.env.NOTION_API_BASE || 'https://api.notion.com/v1'; // a variável só existe nos testes automáticos
const TTL_MIN = 5;                 // quanto tempo uma leitura fica guardada antes de ir ao Notion de novo
const MAX_PAGINAS = 5;             // trava de segurança: no máximo 500 linhas por consulta

// IDs das fontes de dados (não são segredos). Podem ser trocados por variáveis de ambiente.
const FONTES = {
  alunos: process.env.NOTION_DS_ALUNOS || 'bcbdc95f-8395-457a-90e0-b7e138edad1d',
  pacotes: process.env.NOTION_DS_PACOTES || '4217fea6-5d0f-818b-b974-000b3e033aee',
  aulas: process.env.NOTION_DS_AULAS || '4217fea6-5d0f-8103-bd9a-000b385f611a',
  metas: process.env.NOTION_DS_METAS || '4217fea6-5d0f-81c0-9ebb-000bfc92b60c',
  codigos: process.env.NOTION_DS_CODIGOS || 'f3fe3f42-b30d-4c7d-a5c4-48b860ab87d0', // Banco de Códigos — The Fluent Self
};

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
function checkbox(pg, nome) { const x = p(pg, nome); return !!(x && x.checkbox); }
function multi(pg, nome) { const x = p(pg, nome); return x && x.multi_select ? x.multi_select.map((o) => o.name) : []; }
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
  try { await db.execute('ALTER TABLE alunos ADD COLUMN pratica_desligada INTEGER DEFAULT 0'); } catch (e) {} // 1 = sem sugestões de prática
  try { await db.execute('ALTER TABLE sessoes ADD COLUMN origem TEXT'); } catch (e) {}   // NULL = da professora; 'pratica' = aberta pelo aluno
  try { await db.execute('ALTER TABLE sessoes ADD COLUMN fonte_id TEXT'); } catch (e) {} // id do código no Banco de Códigos
  await db.execute('CREATE TABLE IF NOT EXISTS cache_notion (chave TEXT PRIMARY KEY, valor TEXT NOT NULL, atualizado_em TEXT NOT NULL)');
}

async function comCache(db, chave, gerar, { forcar = false, ttlMin = TTL_MIN } = {}) {
  const r = await db.execute({ sql: 'SELECT valor, atualizado_em FROM cache_notion WHERE chave = ?', args: [chave] });
  const guardado = r.rows[0];
  const fresco = guardado && guardado.atualizado_em > new Date(Date.now() - ttlMin * 60000).toISOString();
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

// "Hoje" no fuso de São Paulo (as regras de prazo contam em dias). TESTE_HOJE só existe nos testes automáticos.
function hojeBR() {
  const t = process.env.TESTE_HOJE;
  if (t && /^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
}

async function lerPagina(id) { return chamar('GET', `/pages/${id}`); }

// Do cadastro do aluno no Notion só dois campos são lidos: Público (Adulto, Adolescente, Criança) e Tipo
// (Individual, Dupla, Grupo). Observações e Objetivo do aluno NÃO são lidos.
// estrito=false: se não der para ler agora, devolve undefined (quem chama não apaga nada do que já tem).
// estrito=true: falha de leitura vira erro (a leitura inteira é refeita ou cai na última cópia boa).
async function lerCadastro(notionAlunoId, estrito = false) {
  try {
    const pg = await lerPagina(notionAlunoId);
    return { publico: selecao(pg, 'Público'), tipo: selecao(pg, 'Tipo'), nivel: selecao(pg, 'Nível') };
  } catch (e) {
    if (estrito || e.codigo === 'sem_notion' || e.codigo === 'sem_acesso') throw e;
    return { publico: undefined, tipo: undefined };
  }
}
// Devolve o nome do público, null (campo vazio no Notion) ou undefined (não deu para ler agora).
async function lerPublico(notionAlunoId) { return (await lerCadastro(notionAlunoId, false)).publico; }

const mesmoId = (a, b) => String(a || '').replace(/-/g, '').toLowerCase() === String(b || '').replace(/-/g, '').toLowerCase();

// Material da aula (título + link): cada um fica guardado por 24h, porque raramente muda e cada leitura é uma
// chamada ao Notion. Só aceita links http/https.
const TTL_MATERIAL_H = 24;
async function lerMaterial(db, id) {
  const chave = 'mat2:' + id; // mat2: guarda também as etiquetas (conteúdo linguístico, tema, nível) usadas nas sugestões de prática
  const r = await db.execute({ sql: 'SELECT valor, atualizado_em FROM cache_notion WHERE chave = ?', args: [chave] });
  const guardado = r.rows[0];
  if (guardado && guardado.atualizado_em > new Date(Date.now() - TTL_MATERIAL_H * 3600000).toISOString()) return JSON.parse(guardado.valor);
  try {
    const pg = await lerPagina(id);
    const url = link(pg, 'Link do arquivo');
    const mat = { titulo: titulo(pg, 'Título do material'), url, ling: multi(pg, 'Conteúdo linguístico'), temas: multi(pg, 'Tema/Assunto'), nivel: selecao(pg, 'Nível') };
    await db.execute({ sql: 'INSERT INTO cache_notion (chave, valor, atualizado_em) VALUES (?, ?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor, atualizado_em = excluded.atualizado_em', args: [chave, JSON.stringify(mat), new Date().toISOString()] });
    return mat;
  } catch (e) {
    if (e.codigo === 'sem_notion' || e.codigo === 'sem_acesso') throw e;
    return guardado ? JSON.parse(guardado.valor) : null; // Notion fora do ar: usa a última cópia, se houver
  }
}
// Lê vários materiais, no máximo 3 ao mesmo tempo (o Notion limita a cerca de 3 pedidos por segundo).
async function lerMateriais(db, ids) {
  const saida = {};
  const fila = [...ids];
  const trabalhador = async () => { while (fila.length) { const id = fila.shift(); const m = await lerMaterial(db, id); if (m) saida[id] = m; } };
  await Promise.all([trabalhador(), trabalhador(), trabalhador()]);
  return saida;
}

const AULAS_COM_MATERIAL = 12;   // as 12 aulas mais recentes mostram o material
const MAX_AULAS_MATERIAL = 24;   // trava de segurança (aulas em que o aluno faltou entram mesmo que sejam antigas)
const MAX_MATERIAIS = 40;

// Aula de dupla/grupo (mais de um aluno na linha) em que ESTE aluno consta em "Ausentes".
const faltouNaAula = (a, notionAlunoId) => a.alunosN > 1 && (a.ausentesIds || []).some((id) => mesmoId(id, notionAlunoId));

// Leitura "bruta" (fica só no servidor e no cache do banco do app; NUNCA vai direto para o aluno).
// Nunca são lidos: "Observações da aula" e "Resultado / observações" do arco.
// "Exceção concedida" (cálculo do saldo), "Ausentes" e "Link da gravação" são lidos, mas só saem para o aluno pelas
// regras de privacidade de montarJornada (ele só vê SE ELE mesmo faltou; a gravação só em aula de dupla/grupo).
async function lerBruto(db, notionAlunoId, hoje) {
  const filtroAluno = { property: 'Aluno', relation: { contains: notionAlunoId } };
  const [linhasPacotes, linhasAulas, linhasMetas, cadastro] = await Promise.all([
    consultar(FONTES.pacotes, filtroAluno),
    consultar(FONTES.aulas, filtroAluno, [{ property: 'Data', direction: 'descending' }]),
    consultar(FONTES.metas, filtroAluno),
    lerCadastro(notionAlunoId, true),
  ]);

  // Metas: uma linha por marco. O recado de um marco ainda pendente fica só aqui no servidor (ver montarMetas).
  const metas = linhasMetas.map((l) => {
    const d = data(l, 'Data da conquista');
    return {
      id: l.id,
      marco: titulo(l, 'Marco'),
      meta: texto(l, 'Meta do semestre'),
      semestre: selecao(l, 'Semestre'),
      ordem: numero(l, 'Ordem'),
      status: selecao(l, 'Status'),
      data: d && d.inicio,
      recado: texto(l, 'Recado para o aluno'),
    };
  });

  const pacotes = linhasPacotes.map((l) => {
    const per = data(l, 'Período');
    // "Recado do semestre" é opcional: se a propriedade não existir no banco, vem vazio (ver o relatório do semestre).
    return { nome: titulo(l, 'Pacote'), contratadas: numero(l, 'Aulas contratadas'), porSemana: numero(l, 'Aulas por semana'), semestre: selecao(l, 'Semestre'), status: selecao(l, 'Status'), inicio: per && per.inicio, fim: per && per.fim, recado: texto(l, 'Recado do semestre') };
  });
  const pacote = escolherPacote(pacotes);

  const aulas = linhasAulas.map((l) => {
    const d = data(l, 'Data');
    return {
      id: l.id,
      nome: titulo(l, 'Aula'),
      data: d && d.inicio,
      situacao: selecao(l, 'Situação') || selecao(l, 'Realizada'), // no Notion real a coluna se chama "Realizada"; aceita os dois nomes
      topicos: texto(l, 'Tópicos trabalhados'),
      resumo: texto(l, 'Resumo para o aluno'),
      licao: texto(l, 'Lição de casa / homework'),
      arcoId: relacao(l, 'Arco')[0] || null,
      materiaisIds: relacao(l, 'Materiais usados'),
      reposicaoDe: relacao(l, 'Reposição de'),
      repostaEm: relacao(l, 'Reposta em'),
      excecao: checkbox(l, 'Exceção concedida'),
      alunosN: relacao(l, 'Aluno').length,           // só a quantidade: os outros alunos nunca são identificados
      ausentesIds: relacao(l, 'Ausentes'),
      gravacao: link(l, 'Link da gravação'),
    };
  }).filter((a) => dentroDoPeriodo(a.data, pacote));

  // Arcos (título e objetivo) e material (título e link) das aulas que o aluno vê.
  const visiveis = aulasVisiveis(aulas, hoje);
  const arcos = {};
  for (const id of [...new Set(visiveis.map((a) => a.arcoId).filter(Boolean))]) {
    try {
      const pg = await lerPagina(id);
      arcos[id] = { nome: titulo(pg, 'Arco'), objetivo: texto(pg, 'Objetivo do arco'), status: selecao(pg, 'Status') }; // status: "unidades concluídas" do relatório
    } catch (e) { if (e.codigo === 'sem_notion' || e.codigo === 'sem_acesso') throw e; }
  }
  const aulasComMaterial = [
    ...visiveis.slice(0, AULAS_COM_MATERIAL),
    ...visiveis.slice(AULAS_COM_MATERIAL).filter((a) => faltouNaAula(a, notionAlunoId)), // "o material do dia" de quem faltou
  ].slice(0, MAX_AULAS_MATERIAL);
  const idsMateriais = [...new Set(aulasComMaterial.flatMap((a) => a.materiaisIds))].slice(0, MAX_MATERIAIS);
  const materiais = await lerMateriais(db, idsMateriais);

  return { publico: cadastro.publico, tipo: cadastro.tipo, nivel: cadastro.nivel, alunoNotionId: notionAlunoId, pacote, aulas, arcos, materiais, metas };
}

// ---- metas do semestre ----
// O Semestre das metas se chama "1º semestre 2027" e o do pacote "1º semestre": compara só o número.
const numeroSemestre = (s) => { const m = /(\d)\s*º/.exec(String(s || '')); return m ? Number(m[1]) : null; };

// Escolhe as linhas do semestre atual (o do pacote ativo; sem pacote, pelo mês de hoje; linhas sem semestre valem).
function metasDoSemestre(bruto, hoje) {
  const alvo = numeroSemestre(bruto.pacote && bruto.pacote.semestre) || (Number(String(hoje).slice(5, 7)) <= 7 ? 1 : 2);
  const linhas = (bruto.metas || []).filter((l) => numeroSemestre(l.semestre) === alvo || numeroSemestre(l.semestre) === null);
  return { alvo, linhas: linhas.sort((a, b) => (a.ordem == null ? 99 : a.ordem) - (b.ordem == null ? 99 : b.ordem) || String(a.marco).localeCompare(String(b.marco))) };
}
const MAX_MARCOS = 8; // o combinado são 3 a 5; a trava só evita uma lista enorme por engano

// Visão do ALUNO: o recado só aparece depois que o marco foi conquistado.
function montarMetas(bruto, hoje) {
  const { linhas } = metasDoSemestre(bruto, hoje);
  if (!linhas.length) return null;
  const marcos = linhas.slice(0, MAX_MARCOS).map((l) => {
    const conquistado = l.status === 'Conquistado';
    return { id: l.id, nome: l.marco, conquistado, dataConquista: conquistado ? (l.data || null) : null, recado: conquistado ? l.recado : '' };
  });
  return { meta: (linhas.find((l) => l.meta) || {}).meta || '', marcos, conquistados: marcos.filter((m) => m.conquistado).length, total: marcos.length };
}

// ---- relatório do semestre (aparece só perto do fim do pacote) ----
const DIAS_ANTES_DO_FIM = 14; // o relatório abre 14 dias antes do fim do período do pacote e continua disponível depois

const ordinalEn = (n) => (n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : n + 'th');

// "Temas trabalhados": os tópicos das aulas, sem repetição, na ordem em que apareceram. Só separa por "·", "•", "|",
// ";" ou quebra de linha (vírgula não separa, porque costuma fazer parte do próprio tópico).
function extrairTemas(aulas) {
  const vistos = new Set();
  const saida = [];
  [...aulas].sort((a, b) => String(a.data || '').localeCompare(String(b.data || ''))).forEach((a) => {
    String(a.topicos || '').split(/\s*[·•|;\n]\s*/).map((t) => t.trim()).filter((t) => t.length >= 2 && t.length <= 80).forEach((t) => {
      const k = t.toLowerCase();
      if (!vistos.has(k)) { vistos.add(k); saida.push(t); }
    });
  });
  return saida.slice(0, 40);
}

// Visão do ALUNO. null = ainda não é hora (ou o pacote não tem data de fim).
function montarRelatorio(bruto, hoje) {
  const p = bruto.pacote;
  if (!p || !p.fim) return null;
  const abreEm = regras.somarDias(String(p.fim).slice(0, 10), -DIAS_ANTES_DO_FIM);
  if (String(hoje) < abreEm) return null;

  const dadas = bruto.aulas.filter((a) => (a.situacao === 'Realizada' || a.situacao === 'Reposição') && (!a.data || a.data.slice(0, 10) <= hoje));
  const presentes = dadas.filter((a) => !faltouNaAula(a, bruto.alunoNotionId)); // só as aulas de que ELE participou
  const unidades = [...new Set(dadas.map((a) => a.arcoId).filter(Boolean))].map((id) => bruto.arcos[id]).filter(Boolean);
  const concluidas = unidades.filter((u) => u.status === 'Concluído').map((u) => ({ nome: u.nome, objetivo: u.objetivo }));
  const m = montarMetas(bruto, hoje);
  const n = numeroSemestre(p.semestre);
  const ano = String(p.fim).slice(0, 4);
  return {
    titulo: n ? `${ordinalEn(n)} semester ${ano}` : `Semester ${ano}`,
    inicio: p.inicio || null,
    fim: p.fim,
    aulas: presentes.filter((a) => a.situacao === 'Realizada').length,
    reposicoes: presentes.filter((a) => a.situacao === 'Reposição').length,
    unidades: { concluidas, total: unidades.length },
    metas: m ? { meta: m.meta, conquistados: m.conquistados, total: m.total, marcos: m.marcos.map((x) => ({ nome: x.nome, conquistado: x.conquistado, dataConquista: x.dataConquista })) } : null,
    temas: extrairTemas(dadas),
    recado: p.recado || '',
  };
}

// Avisos para a professora (o que provavelmente ficou esquecido no Notion).
function avisosMetas(linhas) {
  const av = [];
  if (linhas.length < 3 || linhas.length > 5) av.push(`${linhas.length} marco(s) cadastrado(s): o combinado é de 3 a 5.`);
  const textos = new Set(linhas.map((l) => l.meta).filter(Boolean));
  if (textos.size > 1) av.push('O texto de "Meta do semestre" é diferente entre os marcos (deveria ser igual); o app usa o primeiro.');
  if (!linhas.some((l) => l.meta)) av.push('Nenhum marco tem o texto de "Meta do semestre" preenchido.');
  linhas.forEach((l) => {
    if (l.status === 'Conquistado' && !l.data) av.push(`"${l.marco}" está Conquistado sem "Data da conquista": o aluno vê o ✓ sem data.`);
    if (l.status !== 'Conquistado' && l.recado) av.push(`"${l.marco}" já tem recado, mas só aparece quando for marcado como Conquistado.`);
    if (l.ordem == null) av.push(`"${l.marco}" está sem "Ordem".`);
  });
  const ordens = linhas.map((l) => l.ordem).filter((o) => o != null);
  if (new Set(ordens).size !== ordens.length) av.push('Há marcos com a mesma "Ordem".');
  return av;
}

// O que o aluno vê na linha do tempo: aulas dadas (Realizada e Reposição) até hoje, a mais recente primeiro.
function aulasVisiveis(aulas, hoje) {
  return aulas
    .filter((a) => (a.situacao === 'Realizada' || a.situacao === 'Reposição') && (!a.data || a.data.slice(0, 10) <= hoje))
    .sort((a, b) => String(b.data || '').localeCompare(String(a.data || '')));
}

function classificarBruto(bruto, hoje) {
  return regras.classificar(
    bruto.aulas.map((a) => ({ id: a.id, nome: a.nome, data: a.data, situacao: a.situacao, excecao: a.excecao, reposicaoDe: a.reposicaoDe, repostaEm: a.repostaEm })),
    { hoje, porSemana: bruto.pacote ? bruto.pacote.porSemana : null, tipo: bruto.tipo }
  );
}

// Visão do ALUNO: lista fechada de campos. Nada de Exceção, Observações nem regras internas.
// Privacidade (REGRAS-APP.md): "faltou" só diz se ELE mesmo faltou (nunca quem mais faltou), e a gravação (que
// mostra os outros alunos, inclusive crianças) só sai para aulas de dupla/grupo de que ele fazia parte.
function montarJornada(bruto, hoje) {
  const cls = classificarBruto(bruto, hoje);
  const p = bruto.pacote;
  const pacote = p && p.contratadas != null
    ? { nome: p.nome, contratadas: p.contratadas, consumidas: cls.consumidas, restam: Math.max(p.contratadas - cls.consumidas, 0), inicio: p.inicio, fim: p.fim }
    : null;
  return {
    publico: bruto.publico,
    pacote,
    metas: montarMetas(bruto, hoje),
    relatorio: montarRelatorio(bruto, hoje),
    reposicoes: cls.reposicoes,
    aulas: aulasVisiveis(bruto.aulas, hoje).map((a) => ({
      id: a.id,
      nome: a.nome,
      data: a.data,
      reposicao: a.situacao === 'Reposição',
      topicos: a.topicos,
      resumo: a.resumo,
      licao: a.licao,
      arco: a.arcoId && bruto.arcos[a.arcoId] ? { id: a.arcoId, ...bruto.arcos[a.arcoId] } : null,
      materiais: a.materiaisIds.map((id) => bruto.materiais[id]).filter((m) => m && m.url).map((m) => ({ titulo: m.titulo, url: m.url })),
      gravacao: a.alunosN > 1 && a.gravacao ? a.gravacao : null,
      faltou: faltouNaAula(a, bruto.alunoNotionId),
    })),
  };
}

// Avisos de "pacote incompleto" (só para a professora): o que falta no pacote e o que o app fez no lugar.
function avisosDoPacote(p) {
  if (!p) return [];
  const a = [];
  if (p.contratadas == null) a.push('Falta "Aulas contratadas": não dá para contar quantas restam, e o aluno não vê o cartão do pacote.');
  if (p.porSemana == null) a.push('Falta "Aulas por semana": assumi SEM limite de reposições por mês.');
  if (!p.inicio) a.push('Falta o início do "Período": contei TODAS as aulas do aluno, de qualquer data, como se fossem deste pacote.');
  if (!p.fim) a.push('Falta o fim do "Período": o relatório do semestre não aparece para o aluno.');
  if (p.status !== 'Ativo') a.push(`O pacote usado está com Status "${p.status || 'vazio'}" (não é "Ativo"): usei o mais recente porque nenhum está Ativo.`);
  return a;
}

// Visão da PROFESSORA (painel): como cada aula entrou na conta, incluindo a exceção. Nunca vai para o aluno.
function conferirJornada(bruto, hoje) {
  const cls = classificarBruto(bruto, hoje);
  const p = bruto.pacote;
  const sem = metasDoSemestre(bruto, hoje);
  const rel = montarRelatorio(bruto, hoje);
  return {
    hoje,
    relatorio: {
      temFim: !!(p && p.fim),
      abreEm: p && p.fim ? regras.somarDias(String(p.fim).slice(0, 10), -DIAS_ANTES_DO_FIM) : null,
      fim: p && p.fim ? p.fim : null,
      disponivel: !!rel,
      temRecado: !!(p && p.recado),
      unidadesConcluidas: rel ? rel.unidades.concluidas.length : null,
      temas: rel ? rel.temas.length : null,
    },
    metas: {
      semestre: sem.alvo,
      meta: (sem.linhas.find((l) => l.meta) || {}).meta || '',
      marcos: sem.linhas.map((l) => ({ nome: l.marco, ordem: l.ordem, status: l.status || 'Pendente', data: l.data || null, temRecado: !!l.recado })),
      avisos: avisosMetas(sem.linhas),
      outrosSemestres: (bruto.metas || []).length - sem.linhas.length,
    },
    tipo: bruto.tipo || 'Individual',
    pacote: p ? { nome: p.nome, contratadas: p.contratadas, porSemana: p.porSemana, inicio: p.inicio, fim: p.fim } : null,
    avisosPacote: avisosDoPacote(p),
    consumidas: cls.consumidas,
    restam: p && p.contratadas != null ? Math.max(p.contratadas - cls.consumidas, 0) : null,
    limiteMensal: cls.limiteMensal,
    detalhes: cls.detalhes.map((d) => {
      const a = bruto.aulas.find((x) => x.id === d.id) || {};
      return { nome: d.nome, data: d.data, situacao: d.situacao, excecao: d.excecao, efeito: d.efeito, motivo: d.motivo, prazo: d.prazo, reposicaoEm: d.reposicaoEm || null,
        emGrupo: (a.alunosN || 0) > 1, ausente: faltouNaAula(a, bruto.alunoNotionId), temGravacao: !!a.gravacao, nMateriais: (a.materiaisIds || []).length };
    }),
  };
}

// ---- Praticar o que vimos (Etapa 9) ----
// Sugere exercícios do Banco de Códigos a partir das etiquetas da última aula (Conteúdo linguístico e Tema dos
// materiais usados nela). Só entram códigos marcados "Reaproveitável?" (o seu sinal de que servem a outros alunos).
const NIVEIS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];
const TIPOS_FORA = ['Slides', 'Poster', 'Study Guide', 'Outro']; // não são exercícios para praticar
const TTL_BANCO_MIN = 60;
const MAX_CODIGO = 1500000;  // trava de tamanho do HTML importado (1,5 MB)

async function lerBancoCodigos() {
  const linhas = await consultar(FONTES.codigos, { property: 'Reaproveitável?', checkbox: { equals: true } });
  return {
    codigos: linhas.map((l) => ({
      id: l.id,
      titulo: titulo(l, 'Título do código'),
      nivel: selecao(l, 'Nível'),
      ling: multi(l, 'Conteúdo linguístico'),
      temas: multi(l, 'Tema/Assunto'),
      tipo: selecao(l, 'Tipo'),
      tiposEx: multi(l, 'Tipo de exercício'),
      alunosIds: relacao(l, 'Aluno(s)'), // para quem o código foi feito (nunca vai para o aluno)
      criado: ((data(l, 'Data de criação') || {}).inicio) || String(l.created_time || '').slice(0, 10),
    })).filter((c) => c.titulo),
  };
}
const bancoComCache = (db, opcoes) => comCache(db, 'banco:codigos', lerBancoCodigos, { ttlMin: TTL_BANCO_MIN, ...opcoes });

// Pontos pelo nível: criança só pega "Children"; adulto/adolescente pega o próprio nível ou um abaixo (e "Todos os níveis").
function bonusNivel(nivelAluno, nivelCodigo, publico) {
  if (publico === 'Criança') return nivelCodigo === 'Children' ? 2 : nivelCodigo === 'Todos os níveis' ? 1 : null;
  if (nivelCodigo === 'Children' || nivelCodigo === 'TOEFL') return null;
  if (nivelCodigo === 'Todos os níveis') return 1;
  const a = NIVEIS.indexOf(nivelAluno);
  const c = NIVEIS.indexOf(nivelCodigo);
  if (a < 0 || c < 0) return null;
  return c === a ? 2 : c === a - 1 ? 1 : null;
}

// Etiquetas da última aula: a mais recente (entre as 3 últimas) cujos materiais têm Conteúdo linguístico ou Tema.
function baseDaUltimaAula(bruto, hoje) {
  for (const a of aulasVisiveis(bruto.aulas, hoje).slice(0, 3)) {
    const mats = (a.materiaisIds || []).map((id) => bruto.materiais[id]).filter(Boolean);
    const ling = [...new Set(mats.flatMap((m) => m.ling || []))];
    const temas = [...new Set(mats.flatMap((m) => m.temas || []))];
    if (ling.length || temas.length) return { aulaNome: a.nome, data: a.data, ling, temas };
  }
  return null;
}

// Título em inglês para o aluno: só a parte antes do primeiro travessão ("Simple Past Practice — leitura..." vira
// "Simple Past Practice"), sem parênteses no fim. Se não sobrar nada útil, usa o conteúdo linguístico.
function tituloParaAluno(c) {
  const t = String(c.titulo || '').split(/\s+[—–]\s+/)[0].replace(/\s*\([^)]*\)\s*$/, '').trim();
  if (t.length >= 4 && t.length <= 80) return t;
  return (c.ling && c.ling.length ? c.ling.join(' · ') : 'Practice');
}

// Função pura (testável): devolve a base usada e TODAS as sugestões em ordem de pontos.
function sugerirPraticas(bruto, banco, hoje) {
  const base = baseDaUltimaAula(bruto, hoje);
  if (!base) return { base: null, sugestoes: [] };
  const sugestoes = [];
  for (const c of (banco && banco.codigos) || []) {
    if (TIPOS_FORA.includes(c.tipo)) continue;
    if ((c.alunosIds || []).some((id) => mesmoId(id, bruto.alunoNotionId))) continue; // feito para este aluno
    const bn = bonusNivel(bruto.nivel, c.nivel, bruto.publico);
    if (bn === null) continue;
    const l = (c.ling || []).filter((x) => base.ling.includes(x)).length;
    const t = (c.temas || []).filter((x) => base.temas.includes(x)).length;
    if (base.ling.length ? l < 1 : t < 1) continue;
    sugestoes.push({ id: c.id, titulo: c.titulo, tituloAluno: tituloParaAluno(c), ling: c.ling || [], tipos: c.tiposEx || [], nivel: c.nivel, pontos: 3 * l + t + bn, criado: c.criado || '', alunosIds: c.alunosIds || [] }); // alunosIds: só para a trava de nome; nunca vai ao aluno
  }
  sugestoes.sort((a, b) => b.pontos - a.pontos || String(b.criado).localeCompare(String(a.criado)) || a.titulo.localeCompare(b.titulo));
  // sem repetir o mesmo título na tela do aluno (fica o de mais pontos)
  const vistos = new Set();
  const unicas = sugestoes.filter((s) => { const k = s.tituloAluno.toLowerCase(); if (vistos.has(k)) return false; vistos.add(k); return true; });
  return { base, sugestoes: unicas };
}

// Códigos que não puderam ir para o aluno (sem código na página, grande demais ou citando nome): ficam fora das sugestões por 24h
// e aparecem na conferência do painel, para a professora corrigir no Notion.
const PREFIXO_BLOQ = 'pratica:bloq:';
async function bloqueiosPratica(db) {
  const r = await db.execute({ sql: 'SELECT chave, valor, atualizado_em FROM cache_notion WHERE chave LIKE ?', args: [PREFIXO_BLOQ + '%'] });
  const limite = new Date(Date.now() - 24 * 3600000).toISOString();
  const mapa = {};
  for (const g of r.rows) if (g.atualizado_em > limite) mapa[String(g.chave).slice(PREFIXO_BLOQ.length)] = JSON.parse(g.valor);
  return mapa;
}
async function registrarBloqueioPratica(db, id, info) {
  await db.execute({ sql: 'INSERT INTO cache_notion (chave, valor, atualizado_em) VALUES (?, ?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor, atualizado_em = excluded.atualizado_em', args: [PREFIXO_BLOQ + id, JSON.stringify(info), new Date().toISOString()] });
}

// ---- ler o código dentro da página do Banco de Códigos ----
async function listarFilhos(id) {
  const saida = [];
  let cursor;
  for (let i = 0; i < 10; i++) {
    const r = await chamar('GET', `/blocks/${id}/children?page_size=100${cursor ? '&start_cursor=' + encodeURIComponent(cursor) : ''}`);
    saida.push(...(r.results || []));
    if (!r.has_more) break;
    cursor = r.next_cursor;
  }
  return saida;
}

// Junta o texto de todos os blocos de código da página (e de blocos dentro de toggles/colunas, até 2 níveis).
async function lerCodigo(pageId) {
  const partes = [];
  let chamadas = 0;
  async function varrer(id, nivel) {
    for (const b of await listarFilhos(id)) {
      if (b.type === 'code') partes.push(((b.code && b.code.rich_text) || []).map((t) => t.plain_text).join(''));
      else if (b.has_children && nivel < 2 && chamadas++ < 15) await varrer(b.id, nivel + 1);
    }
  }
  await varrer(pageId, 0);
  return partes.join('\n').trim() || null;
}

// Trava de privacidade: um código reaproveitável não pode citar (no texto que o aluno lê) o nome de quem ele foi feito.
const PALAVRAS_IGNORADAS = new Set(['dos', 'das', 'del', 'dal', 'van', 'von', 'the', 'and']);
function citaNome(html, nomes) {
  const texto = semAcento(String(html).replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' '));
  for (const nome of nomes || []) {
    for (const parte of semAcento(nome).split(/\s+/).filter((x) => x.length >= 3 && !PALAVRAS_IGNORADAS.has(x))) {
      if (new RegExp('\\b' + parte.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b').test(texto)) return nome;
    }
  }
  return null;
}

async function lerNomeAluno(db, id) {
  const chave = 'nome:' + id;
  const r = await db.execute({ sql: 'SELECT valor, atualizado_em FROM cache_notion WHERE chave = ?', args: [chave] });
  const g = r.rows[0];
  if (g && g.atualizado_em > new Date(Date.now() - 24 * 3600000).toISOString()) return JSON.parse(g.valor);
  const nome = titulo(await lerPagina(id), 'Nome');
  await db.execute({ sql: 'INSERT INTO cache_notion (chave, valor, atualizado_em) VALUES (?, ?, ?) ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor, atualizado_em = excluded.atualizado_em', args: [chave, JSON.stringify(nome), new Date().toISOString()] });
  return nome;
}

// Lê o código de uma sugestão e confere se pode ir para o aluno. { html } ou { erro: 'sem_codigo' | 'grande' | 'verificacao' | 'cita_nome', nome? }
async function prepararCodigo(db, codigo) {
  const html = await lerCodigo(codigo.id);
  if (!html) return { erro: 'sem_codigo' };
  if (html.length > MAX_CODIGO) return { erro: 'grande' };
  let nomes;
  try { nomes = await Promise.all((codigo.alunosIds || []).slice(0, 6).map((id) => lerNomeAluno(db, id))); }
  catch (e) { if (e.codigo === 'sem_notion' || e.codigo === 'sem_acesso') throw e; return { erro: 'verificacao' }; } // sem conseguir conferir, não libera
  const citado = citaNome(html, nomes.filter(Boolean));
  return citado ? { erro: 'cita_nome', nome: citado } : { html };
}

const chaveBruto = (notionAlunoId) => 'bruto5:' + notionAlunoId; // bruto5: formato da Etapa 9 (inclui nível do aluno e etiquetas dos materiais)
const brutoComCache = (db, notionAlunoId, hoje, opcoes) => comCache(db, chaveBruto(notionAlunoId), () => lerBruto(db, notionAlunoId, hoje), opcoes);

module.exports = {
  configurado, prepararTabelasNotion, listarAlunosNotion, sugerirVinculo, brutoComCache, montarJornada, montarRelatorio, conferirJornada, lerPublico, hojeBR,
  bancoComCache, sugerirPraticas, prepararCodigo, tituloParaAluno, citaNome, bonusNivel, bloqueiosPratica, registrarBloqueioPratica,
  // para testes:
  usarBuscaDeTeste, lerBruto, FONTES,
};
