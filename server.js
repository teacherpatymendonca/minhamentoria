// SERVIDOR DO APP
// O "porao" invisivel. Guarda alunos, sessoes e respostas, e entrega as paginas.
// Local: usa arquivo app.db. No Vercel: detecta as variaveis de ambiente e usa o Turso.

const http = require('http');
const fs = require('fs');
const path = require('path');
const { createClient } = require('@libsql/client');
const acesso = require('./acesso');
const notion = require('./notion');

// TRAVA DA PREVIEW: nas previews da Vercel (branches de teste) o app só inicia se o banco tiver "teste" no nome.
// Assim, mesmo que uma variável da Vercel seja configurada errado, a preview nunca toca nos dados reais dos alunos.
if (process.env.VERCEL_ENV === 'preview' && process.env.TURSO_URL && !/teste/i.test(process.env.TURSO_URL)) {
  console.error(
    '\n[ERRO] Esta é uma PREVIEW da Vercel, mas o banco configurado (TURSO_URL) não tem "teste" no nome.\n' +
    'Por segurança o app se recusa a iniciar, para não usar os dados reais dos alunos.\n\n' +
    'Na Vercel: Settings → Environment Variables → confira se TURSO_URL e TURSO_TOKEN do ambiente Preview (branch app-2027)\n' +
    'apontam para o banco de teste (o nome do banco precisa conter "teste", por exemplo "fluent-self-teste").\n'
  );
  process.exit(1);
}

const db = process.env.TURSO_URL
  ? createClient({ url: process.env.TURSO_URL, authToken: process.env.TURSO_TOKEN })
  : createClient({ url: 'file:app.db' });

// Sem senha padrão de propósito: cada instalação define a própria, e o app
// se recusa a iniciar sem isso configurado (ver checagem logo abaixo).
const SENHA_PAINEL = process.env.SENHA_PAINEL;
if (!SENHA_PAINEL) {
  console.error(
    '\n[ERRO] A variável de ambiente SENHA_PAINEL não está definida.\n' +
    'O app não inicia sem uma senha configurada para o painel.\n\n' +
    'No Vercel: Settings → Environment Variables → adicione SENHA_PAINEL com a senha que você quiser → Redeploy.\n' +
    'Rodando local: defina antes de iniciar, por exemplo:\n' +
    '  SENHA_PAINEL=suasenha npm start\n'
  );
  process.exit(1);
}

async function prepararBanco() {
  await db.execute(`CREATE TABLE IF NOT EXISTS alunos (id INTEGER PRIMARY KEY AUTOINCREMENT, codigo TEXT UNIQUE NOT NULL, nome TEXT NOT NULL, criado_em TEXT NOT NULL)`);
  await db.execute(`CREATE TABLE IF NOT EXISTS sessoes (id INTEGER PRIMARY KEY AUTOINCREMENT, aluno_id INTEGER NOT NULL, titulo TEXT NOT NULL, conteudo_html TEXT NOT NULL, data_sessao TEXT, criada_em TEXT NOT NULL, FOREIGN KEY (aluno_id) REFERENCES alunos(id))`);
     try { await db.execute('ALTER TABLE alunos ADD COLUMN data_inicio TEXT'); } catch (e) {}
 
  try { await db.execute('ALTER TABLE sessoes ADD COLUMN data_sessao TEXT'); } catch (e) {}
  try { await db.execute('ALTER TABLE sessoes ADD COLUMN finalizada_em TEXT'); } catch (e) {}
  try { await db.execute('ALTER TABLE sessoes ADD COLUMN vista_em TEXT'); } catch (e) {}
  await db.execute(`CREATE TABLE IF NOT EXISTS respostas (id INTEGER PRIMARY KEY AUTOINCREMENT, sessao_id INTEGER NOT NULL, campo_id TEXT NOT NULL, valor TEXT NOT NULL, atualizada_em TEXT NOT NULL, UNIQUE(sessao_id, campo_id), FOREIGN KEY (sessao_id) REFERENCES sessoes(id))`);
  await acesso.prepararTabelasAcesso(db);
  await notion.prepararTabelasNotion(db);
}

// Resposta JSON com cabeçalhos extras (usada para entregar o cookie de sessão).
function responderJSONComCookie(res, status, obj, cookie) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': cookie, 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

// Guarda a cópia do "Público" do Notion (só escreve se mudou). O app só LÊ o Notion; isto é o banco do próprio app.
async function guardarPublico(aluno, publico) {
  const novo = publico || null;
  if (publico === undefined || novo === (aluno.publico || null)) return;
  await db.execute({ sql: 'UPDATE alunos SET publico = ? WHERE id = ?', args: [novo, aluno.id] });
}

function escaparHtml(t) {
  return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Sugestões de prática de um aluno: as do Notion (Banco de Códigos x última aula), sem as já concluídas por ele
// e sem as barradas por segurança. As já começadas voltam com o número da sessão ("continuar").
async function praticasDoAluno(aluno) {
  const hoje = notion.hojeBR();
  const bruto = await notion.brutoComCache(db, aluno.notion_aluno_id, hoje);
  const banco = await notion.bancoComCache(db);
  const { base, sugestoes } = notion.sugerirPraticas(bruto, banco, hoje);
  const bloqueios = await notion.bloqueiosPratica(db);
  const feitas = await db.execute({ sql: `SELECT id, fonte_id, finalizada_em FROM sessoes WHERE aluno_id = ? AND origem = 'pratica'`, args: [aluno.id] });
  const porFonte = {};
  for (const r of feitas.rows) porFonte[r.fonte_id] = r;
  const lista = [];
  for (const s of sugestoes) {
    if (bloqueios[s.id]) continue;
    const j = porFonte[s.id];
    if (j && j.finalizada_em) continue;
    lista.push({ ...s, sessaoId: j ? Number(j.id) : null });
  }
  const bloqueados = sugestoes.filter((s) => bloqueios[s.id]).map((s) => ({ titulo: s.titulo, motivo: bloqueios[s.id].motivo, nome: bloqueios[s.id].nome || null }));
  return { base, lista, bloqueados };
}

// Traduz o resultado de resolverAluno() para a resposta HTTP de erro (404 = link desconhecido, 401 = precisa entrar).
function negarAcesso(res, r) {
  return responderJSON(res, r.erro === 'aluno' ? 404 : 401, { erro: r.erro });
}

function lerCorpo(req) {
  return new Promise((resolve) => {
    let dados = '';
    req.on('data', (c) => (dados += c));
    req.on('end', () => { try { resolve(JSON.parse(dados || '{}')); } catch { resolve({}); } });
  });
}

function responderJSON(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function gerarCodigo(nome) {
  const base = nome.toLowerCase().normalize('NFD').replace(/[^a-z]/g, '').slice(0, 8) || 'aluno';
  const sufixo = Math.random().toString(36).slice(2, 8);
  return `${base}-${sufixo}`;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const rota = url.pathname;
  try {
     if (rota === '/api/criar-aluno' && req.method === 'POST') {
      const { senha, nome, data_inicio } = await lerCorpo(req);
      if (senha !== SENHA_PAINEL) return responderJSON(res, 403, { erro: 'senha' });
      if (!nome || !nome.trim()) return responderJSON(res, 400, { erro: 'nome' });
      const codigo = gerarCodigo(nome);
      await db.execute({ sql: 'INSERT INTO alunos (codigo, nome, criado_em, data_inicio) VALUES (?, ?, ?, ?)', args: [codigo, nome.trim(), new Date().toISOString(), data_inicio || null] });
      return responderJSON(res, 200, { codigo, nome: nome.trim() });
    }
    
    if (rota === '/api/painel' && req.method === 'POST') {
      const { senha } = await lerCorpo(req);
      if (senha !== SENHA_PAINEL) return responderJSON(res, 403, { erro: 'senha' });
      const alunos = await db.execute('SELECT * FROM alunos ORDER BY criado_em DESC');
      const sessoes = await db.execute('SELECT id, aluno_id, titulo, criada_em, finalizada_em, vista_em, data_sessao, origem FROM sessoes ORDER BY criada_em DESC');
      return responderJSON(res, 200, { alunos: alunos.rows, sessoes: sessoes.rows, acessos: await acesso.contarAcessosAtivos(db), notion_configurado: notion.configurado(), email: acesso.estadoEmail() });
    }
    if (rota === '/api/criar-sessao' && req.method === 'POST') {
      const { senha, aluno_id, titulo, conteudo_html, data_sessao } = await lerCorpo(req);
      if (senha !== SENHA_PAINEL) return responderJSON(res, 403, { erro: 'senha' });
      if (!aluno_id || !titulo || !conteudo_html) return responderJSON(res, 400, { erro: 'faltando' });
      const r = await db.execute({ sql: 'INSERT INTO sessoes (aluno_id, titulo, conteudo_html, data_sessao, criada_em) VALUES (?, ?, ?, ?, ?)', args: [aluno_id, titulo, conteudo_html, data_sessao || null, new Date().toISOString()] });
      return responderJSON(res, 200, { sessao_id: Number(r.lastInsertRowid) });
    }
    if (rota === '/api/respostas' && req.method === 'POST') {
      const { senha, sessao_id } = await lerCorpo(req);
      if (senha !== SENHA_PAINEL) return responderJSON(res, 403, { erro: 'senha' });
      const r = await db.execute({ sql: 'SELECT campo_id, valor, atualizada_em FROM respostas WHERE sessao_id = ?', args: [sessao_id] });
      return responderJSON(res, 200, { respostas: r.rows });
    }
    if (rota === '/api/sessao' && req.method === 'GET') {
      const codigo = url.searchParams.get('codigo');
      const sessao_id = url.searchParams.get('sessao');
      const quem = await acesso.resolverAluno(db, req, codigo);
      if (quem.erro) return negarAcesso(res, quem);
      const aluno = { rows: [quem.aluno] };
      const alunoId = quem.aluno.id;
      let sessao;
      if (sessao_id) {
        sessao = await db.execute({ sql: 'SELECT * FROM sessoes WHERE id = ? AND aluno_id = ?', args: [sessao_id, alunoId] });
      } else {
        sessao = await db.execute({ sql: `SELECT * FROM sessoes WHERE aluno_id = ? AND (origem IS NULL OR origem <> 'pratica') ORDER BY criada_em DESC LIMIT 1`, args: [alunoId] });
      }
      if (sessao.rows.length === 0) return responderJSON(res, 404, { erro: 'sessao', nome: aluno.rows[0].nome });
      const s = sessao.rows[0];
      const respostas = await db.execute({ sql: 'SELECT campo_id, valor FROM respostas WHERE sessao_id = ?', args: [s.id] });
      const mapaRespostas = {};
      respostas.rows.forEach((row) => { mapaRespostas[row.campo_id] = row.valor; });
           return responderJSON(res, 200, { nome: aluno.rows[0].nome, publico: aluno.rows[0].publico || null, data_inicio: aluno.rows[0].data_inicio, sessao: { id: s.id, titulo: s.titulo, conteudo_html: s.conteudo_html, data_sessao: s.data_sessao, finalizada_em: s.finalizada_em }, respostas: mapaRespostas });
    }
      if (rota === '/api/salvar' && req.method === 'POST') {
      const { codigo, sessao_id, campo_id, valor } = await lerCorpo(req);
      if (!sessao_id || !campo_id) return responderJSON(res, 400, { erro: 'faltando' });
      const quem = await acesso.resolverAluno(db, req, codigo);
      if (quem.erro) return negarAcesso(res, quem);
      const check = await db.execute({ sql: 'SELECT id FROM sessoes WHERE id = ? AND aluno_id = ?', args: [sessao_id, quem.aluno.id] });
      if (check.rows.length === 0) return responderJSON(res, 403, { erro: 'nao autorizado' });
      await db.execute({ sql: `INSERT INTO respostas (sessao_id, campo_id, valor, atualizada_em) VALUES (?, ?, ?, ?) ON CONFLICT(sessao_id, campo_id) DO UPDATE SET valor = excluded.valor, atualizada_em = excluded.atualizada_em`, args: [sessao_id, campo_id, valor || '', new Date().toISOString()] });
      return responderJSON(res, 200, { ok: true });
    }
    if (rota === '/api/deletar-sessao' && req.method === 'POST') {
      const { senha, sessao_id } = await lerCorpo(req);
      if (senha !== SENHA_PAINEL) return responderJSON(res, 403, { erro: 'senha' });
      if (!sessao_id) return responderJSON(res, 400, { erro: 'faltando' });
      await db.execute({ sql: 'DELETE FROM respostas WHERE sessao_id = ?', args: [sessao_id] });
      await db.execute({ sql: 'DELETE FROM sessoes WHERE id = ?', args: [sessao_id] });
      return responderJSON(res, 200, { ok: true });
    }
    if (rota === '/api/sessoes-aluno' && req.method === 'GET') {
      const codigo = url.searchParams.get('codigo');
      const quem = await acesso.resolverAluno(db, req, codigo);
      if (quem.erro) return negarAcesso(res, quem);
      const sessoes = await db.execute({ sql: `SELECT id, titulo, criada_em, finalizada_em FROM sessoes WHERE aluno_id = ? AND (origem IS NULL OR origem <> 'pratica') ORDER BY criada_em DESC`, args: [quem.aluno.id] });
      return responderJSON(res, 200, { nome: quem.aluno.nome, publico: quem.aluno.publico || null, via: quem.via, sessoes: sessoes.rows });
    }
      if (rota === '/api/renomear-aluno' && req.method === 'POST') {
      const { senha, aluno_id, nome, data_inicio } = await lerCorpo(req);
      if (senha !== SENHA_PAINEL) return responderJSON(res, 403, { erro: 'senha' });
      if (!aluno_id || !nome || !nome.trim()) return responderJSON(res, 400, { erro: 'faltando' });
      await db.execute({ sql: 'UPDATE alunos SET nome = ?, data_inicio = ? WHERE id = ?', args: [nome.trim(), data_inicio || null, aluno_id] });
      return responderJSON(res, 200, { ok: true });
    }
    if (rota === '/api/renomear-sessao' && req.method === 'POST') {
      const { senha, sessao_id, titulo, data_sessao } = await lerCorpo(req);
      if (senha !== SENHA_PAINEL) return responderJSON(res, 403, { erro: 'senha' });
      if (!sessao_id || !titulo || !titulo.trim()) return responderJSON(res, 400, { erro: 'faltando' });
      await db.execute({ sql: 'UPDATE sessoes SET titulo = ?, data_sessao = ? WHERE id = ?', args: [titulo.trim(), data_sessao || null, sessao_id] });
      return responderJSON(res, 200, { ok: true });
    }
    // ---- API: editar o conteúdo (HTML) de uma sessão já criada, sem perder respostas (seu painel) ----
    if (rota === '/api/editar-conteudo-sessao' && req.method === 'POST') {
      const { senha, sessao_id, conteudo_html } = await lerCorpo(req);
      if (senha !== SENHA_PAINEL) return responderJSON(res, 403, { erro: 'senha' });
      if (!sessao_id || !conteudo_html || !conteudo_html.trim()) return responderJSON(res, 400, { erro: 'faltando' });
      await db.execute({ sql: 'UPDATE sessoes SET conteudo_html = ? WHERE id = ?', args: [conteudo_html, sessao_id] });
      return responderJSON(res, 200, { ok: true });
    }
    // ---- API: buscar o conteúdo bruto de uma sessão (para preencher o formulário de edição no painel) ----
    if (rota === '/api/conteudo-sessao' && req.method === 'POST') {
      const { senha, sessao_id } = await lerCorpo(req);
      if (senha !== SENHA_PAINEL) return responderJSON(res, 403, { erro: 'senha' });
      if (!sessao_id) return responderJSON(res, 400, { erro: 'faltando' });
      const r = await db.execute({ sql: 'SELECT conteudo_html FROM sessoes WHERE id = ?', args: [sessao_id] });
      if (r.rows.length === 0) return responderJSON(res, 404, { erro: 'nao encontrada' });
      return responderJSON(res, 200, { conteudo_html: r.rows[0].conteudo_html });
    }
    if (rota === '/api/deletar-aluno' && req.method === 'POST') {
      const { senha, aluno_id } = await lerCorpo(req);
      if (senha !== SENHA_PAINEL) return responderJSON(res, 403, { erro: 'senha' });
      if (!aluno_id) return responderJSON(res, 400, { erro: 'faltando' });
      const sessoes = await db.execute({ sql: 'SELECT id FROM sessoes WHERE aluno_id = ?', args: [aluno_id] });
      for (const s of sessoes.rows) { await db.execute({ sql: 'DELETE FROM respostas WHERE sessao_id = ?', args: [s.id] }); }
      await db.execute({ sql: 'DELETE FROM sessoes WHERE aluno_id = ?', args: [aluno_id] });
      await acesso.apagarDadosDeAcesso(db, aluno_id);
      await db.execute({ sql: 'DELETE FROM alunos WHERE id = ?', args: [aluno_id] });
      return responderJSON(res, 200, { ok: true });
    }
    if (rota === '/api/marcar-vista' && req.method === 'POST') {
      const { senha, sessao_id } = await lerCorpo(req);
      if (senha !== SENHA_PAINEL) return responderJSON(res, 403, { erro: 'senha' });
      if (!sessao_id) return responderJSON(res, 400, { erro: 'faltando' });
      await db.execute({ sql: 'UPDATE sessoes SET vista_em = ? WHERE id = ?', args: [new Date().toISOString(), sessao_id] });
      return responderJSON(res, 200, { ok: true });
    }
    if (rota === '/api/finalizar' && req.method === 'POST') {
      const { codigo, sessao_id } = await lerCorpo(req);
      if (!sessao_id) return responderJSON(res, 400, { erro: 'faltando' });
      const quem = await acesso.resolverAluno(db, req, codigo);
      if (quem.erro) return negarAcesso(res, quem);
      const check = await db.execute({ sql: 'SELECT id FROM sessoes WHERE id = ? AND aluno_id = ?', args: [sessao_id, quem.aluno.id] });
      if (check.rows.length === 0) return responderJSON(res, 403, { erro: 'nao autorizado' });
      await db.execute({ sql: 'UPDATE sessoes SET finalizada_em = ? WHERE id = ?', args: [new Date().toISOString(), sessao_id] });
      return responderJSON(res, 200, { ok: true });
    }

    // ---- Notion (Etapa 4): o app só LÊ. A jornada do aluno vem do Notion, com cache de poucos minutos. ----
    if (rota === '/api/jornada' && req.method === 'GET') {
      const quem = await acesso.resolverAluno(db, req, url.searchParams.get('codigo'));
      if (quem.erro) return negarAcesso(res, quem);
      if (!notion.configurado()) return responderJSON(res, 200, { vinculado: false, motivo: 'sem_notion' });
      if (!quem.aluno.notion_aluno_id) return responderJSON(res, 200, { vinculado: false });
      try {
        const hoje = notion.hojeBR();
        const bruto = await notion.brutoComCache(db, quem.aluno.notion_aluno_id, hoje);
        await guardarPublico(quem.aluno, bruto.publico);
        // As regras de prazo contam em dias, então o cálculo roda a cada pedido (sobre a cópia guardada do Notion).
        return responderJSON(res, 200, { vinculado: true, ...notion.montarJornada(bruto, hoje), desatualizado: bruto.desatualizado });
      } catch (e) {
        console.error('[NOTION] falha ao ler a jornada:', e.codigo || '', String(e.message || e));
        return responderJSON(res, 502, { erro: 'notion' });
      }
    }
    // Relatório do semestre em PDF (Etapa 8): só do próprio aluno, e só quando o relatório já está disponível.
    if (rota === '/api/relatorio.pdf' && req.method === 'GET') {
      const quem = await acesso.resolverAluno(db, req, url.searchParams.get('codigo'));
      if (quem.erro) return negarAcesso(res, quem);
      if (!notion.configurado() || !quem.aluno.notion_aluno_id) return responderJSON(res, 404, { erro: 'sem_relatorio' });
      // A biblioteca de PDF só é carregada aqui (não no início do servidor): se ela falhar em algum ambiente,
      // só o PDF deixa de funcionar e o resto do app continua de pé.
      let pdfLib;
      try { pdfLib = require('./relatorio-pdf'); } catch (e) {
        console.error('[RELATORIO] biblioteca de PDF indisponivel:', e.code || '', String(e.message || e).slice(0, 300));
        return responderJSON(res, 500, { erro: 'pdf' });
      }
      try {
        const hoje = notion.hojeBR();
        const bruto = await notion.brutoComCache(db, quem.aluno.notion_aluno_id, hoje);
        const relatorio = notion.montarRelatorio(bruto, hoje);
        if (!relatorio) return responderJSON(res, 404, { erro: 'sem_relatorio' });
        const { gerarPdf, nomeDoArquivo } = pdfLib;
        const pdf = await gerarPdf(relatorio, { nome: quem.aluno.nome });
        res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="${nomeDoArquivo(quem.aluno.nome, relatorio.titulo)}"`,
          'Content-Length': pdf.length,
          'Cache-Control': 'no-store',
        });
        return res.end(pdf);
      } catch (e) {
        console.error('[RELATORIO] falha:', e.codigo || '', String(e.message || e));
        return responderJSON(res, 502, { erro: 'notion' });
      }
    }
    // ---- Praticar o que vimos (Etapa 9): exercícios do Banco de Códigos sugeridos pela última aula ----
    if (rota === '/api/pratica' && req.method === 'GET') {
      const quem = await acesso.resolverAluno(db, req, url.searchParams.get('codigo'));
      if (quem.erro) return negarAcesso(res, quem);
      if (!notion.configurado() || !quem.aluno.notion_aluno_id || quem.aluno.pratica_desligada) return responderJSON(res, 200, { disponivel: false });
      try {
        const p = await praticasDoAluno(quem.aluno);
        // só o necessário vai ao aluno: título em inglês, tema e tipo do exercício (nada de nomes, notas ou ids de outros alunos)
        const lista = p.lista.slice(0, 3).map((s) => ({ id: s.id, titulo: s.tituloAluno, ling: s.ling, tipos: s.tipos, andamento: !!s.sessaoId, sessao_id: s.sessaoId || null }));
        return responderJSON(res, 200, { disponivel: lista.length > 0, sugestoes: lista, tema: p.base ? p.base.ling.concat(p.base.ling.length ? [] : p.base.temas).slice(0, 3) : [] });
      } catch (e) {
        console.error('[PRATICA] falha ao sugerir:', e.codigo || '', String(e.message || e));
        return responderJSON(res, 200, { disponivel: false }); // a prática é um extra: se falhar, o resto do app segue normal
      }
    }
    if (rota === '/api/pratica/abrir' && req.method === 'POST') {
      const { codigo, id } = await lerCorpo(req);
      const quem = await acesso.resolverAluno(db, req, codigo);
      if (quem.erro) return negarAcesso(res, quem);
      if (!notion.configurado() || !quem.aluno.notion_aluno_id || quem.aluno.pratica_desligada || !id) return responderJSON(res, 403, { erro: 'nao autorizado' });
      try {
        const p = await praticasDoAluno(quem.aluno);
        const s = p.lista.find((x) => x.id === id);
        if (!s) return responderJSON(res, 403, { erro: 'nao autorizado' }); // só abre o que está mesmo sugerido para ele
        if (s.sessaoId) return responderJSON(res, 200, { sessao_id: s.sessaoId });
        const r = await notion.prepararCodigo(db, s);
        if (r.erro === 'verificacao') return responderJSON(res, 503, { erro: 'tente_depois' });
        if (r.erro) {
          await notion.registrarBloqueioPratica(db, s.id, { motivo: r.erro, nome: r.nome || null, titulo: s.titulo });
          return responderJSON(res, 422, { erro: 'indisponivel' });
        }
        const ins = await db.execute({ sql: 'INSERT INTO sessoes (aluno_id, titulo, conteudo_html, data_sessao, criada_em, origem, fonte_id) VALUES (?, ?, ?, ?, ?, ?, ?)', args: [quem.aluno.id, escaparHtml(s.tituloAluno), r.html, null, new Date().toISOString(), 'pratica', s.id] });
        return responderJSON(res, 200, { sessao_id: Number(ins.lastInsertRowid) });
      } catch (e) {
        console.error('[PRATICA] falha ao abrir:', e.codigo || '', String(e.message || e));
        return responderJSON(res, 502, { erro: 'notion' });
      }
    }
    // Painel (senha): lista os alunos do Notion, vincula/desvincula e força uma leitura nova.
    if (rota.startsWith('/api/notion/') && req.method === 'POST') {
      const { senha, aluno_id, notion_aluno_id, ligada } = await lerCorpo(req);
      if (senha !== SENHA_PAINEL) return responderJSON(res, 403, { erro: 'senha' });
      if (!notion.configurado()) return responderJSON(res, 400, { erro: 'sem_notion' });
      const acao = rota.slice('/api/notion/'.length);
      const found = aluno_id ? await db.execute({ sql: 'SELECT * FROM alunos WHERE id = ?', args: [aluno_id] }) : { rows: [] };
      const aluno = found.rows[0];
      try {
        if (acao === 'alunos') {
          const lista = await notion.listarAlunosNotion();
          return responderJSON(res, 200, { alunos: lista, sugestao: aluno ? notion.sugerirVinculo(aluno.nome, lista) : null });
        }
        if (!aluno) return responderJSON(res, 404, { erro: 'aluno' });
        if (acao === 'vincular') {
          const id = String(notion_aluno_id || '').trim();
          if (id && !/^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(id)) return responderJSON(res, 400, { erro: 'id' });
          await db.execute({ sql: 'UPDATE alunos SET notion_aluno_id = ? WHERE id = ?', args: [id || null, aluno_id] });
          // já traz o "Público" (Adulto, Adolescente, Criança) para o visual certo desde a primeira abertura
          let publicoNotion = null; // desvincular: limpa; erro de leitura: não mexe no que já está guardado
          if (id) { try { publicoNotion = await notion.lerPublico(id); } catch (e) { publicoNotion = undefined; } }
          await guardarPublico(aluno, publicoNotion);
          return responderJSON(res, 200, { ok: true });
        }
        // Liga/desliga as sugestões de prática para este aluno (a professora decide).
        if (acao === 'pratica') {
          await db.execute({ sql: 'UPDATE alunos SET pratica_desligada = ? WHERE id = ?', args: [ligada === false ? 1 : 0, aluno_id] });
          return responderJSON(res, 200, { ok: true, ligada: ligada !== false });
        }
        if (acao === 'sincronizar') {
          if (!aluno.notion_aluno_id) return responderJSON(res, 400, { erro: 'sem_vinculo' });
          const hoje = notion.hojeBR();
          const bruto = await notion.brutoComCache(db, aluno.notion_aluno_id, hoje, { forcar: true });
          await guardarPublico(aluno, bruto.publico);
          const j = notion.montarJornada(bruto, hoje);
          return responderJSON(res, 200, { ok: true, aulas: j.aulas.length, pacote: !!j.pacote, reposicoes: j.reposicoes.length, desatualizado: bruto.desatualizado });
        }
        // Conferência da professora: como cada aula entrou na conta do pacote (inclui a exceção; nunca vai ao aluno).
        if (acao === 'conferir') {
          if (!aluno.notion_aluno_id) return responderJSON(res, 400, { erro: 'sem_vinculo' });
          const hoje = notion.hojeBR();
          const bruto = await notion.brutoComCache(db, aluno.notion_aluno_id, hoje);
          const conferencia = { ...notion.conferirJornada(bruto, hoje), desatualizado: bruto.desatualizado, praticaLigada: !aluno.pratica_desligada };
          // prática: o que seria sugerido (com a pontuação) e o que está barrado — só para a professora
          try {
            const p = await praticasDoAluno(aluno);
            conferencia.praticas = {
              base: p.base ? { aula: p.base.aulaNome, data: p.base.data, ling: p.base.ling, temas: p.base.temas } : null,
              sugestoes: p.lista.slice(0, 5).map((s) => ({ titulo: s.titulo, nivel: s.nivel, pontos: s.pontos, aberta: !!s.sessaoId })),
              bloqueados: p.bloqueados,
            };
          } catch (e) { conferencia.praticas = { erro: e.codigo || 'falha' }; }
          return responderJSON(res, 200, conferencia);
        }
        return responderJSON(res, 404, { erro: 'acao' });
      } catch (e) {
        console.error('[NOTION] falha (painel):', e.codigo || '', String(e.message || e));
        return responderJSON(res, 502, { erro: 'notion', codigo: e.codigo || null });
      }
    }

    // ---- Acesso por link mágico (Etapa 3) ----
    // Pedido público: a resposta é sempre a mesma, exista o e-mail ou não (não revela quem é aluno).
    if (rota === '/api/entrar/pedir' && req.method === 'POST') {
      const { email } = await lerCorpo(req);
      await acesso.pedirLinkPorEmail(db, req, email);
      return responderJSON(res, 200, { ok: true });
    }
    // O link do e-mail só abre uma página com um botão; quem consome o link é este POST. Assim, antivírus e
    // pré-visualizadores de e-mail que "abrem" o link sozinhos não gastam o link de uso único.
    if (rota === '/api/entrar/confirmar' && req.method === 'POST') {
      const { token } = await lerCorpo(req);
      const r = await acesso.consumirLink(db, token);
      if (!r) return responderJSON(res, 400, { erro: 'link' });
      return responderJSONComCookie(res, 200, { ok: true }, acesso.cookieDeSessao(r.token, req));
    }
    if (rota === '/api/sair' && req.method === 'POST') {
      await acesso.sairDaSessao(db, req);
      return responderJSONComCookie(res, 200, { ok: true }, acesso.cookieApagar(req));
    }
    // Painel da professora (senha): e-mail do aluno/responsável, envio do link, encerrar e reativar acesso.
    if (rota.startsWith('/api/acesso/') && req.method === 'POST') {
      const { senha, aluno_id, email, email_de, exige } = await lerCorpo(req);
      if (senha !== SENHA_PAINEL) return responderJSON(res, 403, { erro: 'senha' });
      if (!aluno_id) return responderJSON(res, 400, { erro: 'faltando' });
      const found = await db.execute({ sql: 'SELECT * FROM alunos WHERE id = ?', args: [aluno_id] });
      const aluno = found.rows[0];
      if (!aluno) return responderJSON(res, 404, { erro: 'aluno' });
      const acao = rota.slice('/api/acesso/'.length);
      if (acao === 'definir-email') {
        const novo = String(email || '').trim().toLowerCase();
        if (novo && (novo.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(novo))) return responderJSON(res, 400, { erro: 'email' });
        const de = email_de === 'responsavel' ? 'responsavel' : 'aluno';
        await db.execute({ sql: 'UPDATE alunos SET email = ?, email_de = ? WHERE id = ?', args: [novo || null, novo ? de : null, aluno_id] });
        if ((aluno.email || '') !== novo) await acesso.revogarTudo(db, aluno_id); // trocou o e-mail: quem tinha acesso pelo antigo sai
        return responderJSON(res, 200, { ok: true });
      }
      if (acao === 'enviar-link') {
        return responderJSON(res, 200, await acesso.enviarLinkDoPainel(db, req, aluno));
      }
      if (acao === 'encerrar') {
        await db.execute({ sql: 'UPDATE alunos SET acesso_encerrado_em = ? WHERE id = ?', args: [new Date().toISOString(), aluno_id] });
        await acesso.revogarTudo(db, aluno_id);
        return responderJSON(res, 200, { ok: true });
      }
      if (acao === 'reativar') {
        await db.execute({ sql: 'UPDATE alunos SET acesso_encerrado_em = NULL WHERE id = ?', args: [aluno_id] });
        return responderJSON(res, 200, { ok: true });
      }
      if (acao === 'exigir-login') {
        await db.execute({ sql: 'UPDATE alunos SET exige_login = ? WHERE id = ?', args: [exige ? 1 : 0, aluno_id] });
        return responderJSON(res, 200, { ok: true });
      }
      return responderJSON(res, 404, { erro: 'acao' });
    }
    if (rota === '/' || rota === '/painel') { return servirArquivo(res, 'painel.html'); }
    if (rota === '/aluno') { return servirArquivo(res, 'aluno.html'); }
    // A URL do link do e-mail leva o token: nada pode vazar por "Referer" (Referrer-Policy) nem ser indexado.
    if (rota === '/entrar') { return servirArquivo(res, 'entrar.html', null, { 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' }); }
    // Home, Journey e Goals: a mesma página decide o que mostrar pelo endereço.
    if (rota === '/home' || rota === '/journey' || rota === '/goals' || rota === '/report') { return servirArquivo(res, 'app.html'); }
    // Arquivos compartilhados do menu e do tema (lista fechada: nada fora dela é servido).
    if (rota === '/menu.js') { return servirArquivo(res, 'menu.js', 'application/javascript; charset=utf-8'); }
    if (rota === '/tema.css') { return servirArquivo(res, 'tema.css', 'text/css; charset=utf-8'); }
    // Imagem de preview (Open Graph) usada quando o link é compartilhado (WhatsApp etc.)
    if (rota === '/og-image.png') {
      const caminho = path.join(__dirname, 'public', 'og-image.png');
      return fs.readFile(caminho, (err, dados) => {
        if (err) { res.writeHead(404); res.end('Imagem nao encontrada'); return; }
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' });
        res.end(dados);
      });
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Pagina nao encontrada');
  } catch (e) {
    console.error('Erro:', e);
    responderJSON(res, 500, { erro: 'servidor', detalhe: String(e) });
  }
});

function servirArquivo(res, nome, tipo, extra) {
  const caminho = path.join(__dirname, 'public', nome);
  fs.readFile(caminho, (err, dados) => {
    if (err) { res.writeHead(404); res.end('Arquivo nao encontrado: ' + nome); return; }
    res.writeHead(200, { 'Content-Type': tipo || 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ...(extra || {}) });
    res.end(dados);
  });
}

let bancoPronto = null;
function garantirBanco() { if (!bancoPronto) bancoPronto = prepararBanco(); return bancoPronto; }

if (process.env.VERCEL) {
  module.exports = async (req, res) => { await garantirBanco(); server.emit('request', req, res); };
} else {
  const PORTA = process.env.PORT || 3000;
  garantirBanco().then(() => {
    server.listen(PORTA, () => {
      console.log(`Servidor rodando em http://localhost:${PORTA}`);
      console.log(`  Seu painel:      http://localhost:${PORTA}/painel`);
      console.log(`  Página do aluno: http://localhost:${PORTA}/aluno?codigo=CODIGO`);
    });
  });
}
