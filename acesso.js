// ACESSO POR LINK MÁGICO (Etapa 3)
// O aluno (ou o responsável, no caso de menores) pede um link por e-mail, clica, e fica com a
// sessão aberta por 90 dias neste aparelho. Nenhum token é guardado em texto puro: o banco só
// tem o "hash" (impressão digital), então um vazamento do banco não entrega acessos.

const crypto = require('crypto');

const LINK_VALIDADE_MIN = 30;       // o link do e-mail vale por 30 minutos e só funciona uma vez
const SESSAO_DIAS = 90;             // quanto tempo o aluno fica "logado" no aparelho
const COOKIE = 'fs_sessao';
const MIN_ENTRE_ENVIOS_S = 60;      // intervalo mínimo entre dois e-mails para o mesmo aluno
const MAX_ENVIOS_POR_HORA = 5;

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const novoToken = () => crypto.randomBytes(32).toString('base64url');
const agora = () => new Date().toISOString();
const somarMin = (m) => new Date(Date.now() + m * 60000).toISOString();
const somarDias = (d) => new Date(Date.now() + d * 86400000).toISOString();
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function prepararTabelasAcesso(db) {
  for (const sql of [
    'ALTER TABLE alunos ADD COLUMN email TEXT',
    "ALTER TABLE alunos ADD COLUMN email_de TEXT",            // 'aluno' ou 'responsavel'
    'ALTER TABLE alunos ADD COLUMN exige_login INTEGER DEFAULT 0',
    'ALTER TABLE alunos ADD COLUMN acesso_encerrado_em TEXT',
  ]) { try { await db.execute(sql); } catch (e) {} }
  await db.execute(`CREATE TABLE IF NOT EXISTS links_acesso (id INTEGER PRIMARY KEY AUTOINCREMENT, aluno_id INTEGER NOT NULL, token_hash TEXT UNIQUE NOT NULL, criado_em TEXT NOT NULL, expira_em TEXT NOT NULL, usado_em TEXT, FOREIGN KEY (aluno_id) REFERENCES alunos(id))`);
  await db.execute(`CREATE TABLE IF NOT EXISTS acessos (id INTEGER PRIMARY KEY AUTOINCREMENT, aluno_id INTEGER NOT NULL, token_hash TEXT UNIQUE NOT NULL, criado_em TEXT NOT NULL, expira_em TEXT NOT NULL, ultimo_uso_em TEXT, encerrado_em TEXT, FOREIGN KEY (aluno_id) REFERENCES alunos(id))`);
}

// ---- cookie ----
function lerCookie(req, nome) {
  const h = req.headers.cookie;
  if (!h) return null;
  for (const parte of h.split(';')) {
    const i = parte.indexOf('=');
    if (i > 0 && parte.slice(0, i).trim() === nome) return decodeURIComponent(parte.slice(i + 1).trim());
  }
  return null;
}
function ehHttps(req) { return req.headers['x-forwarded-proto'] === 'https'; }
function cookieDeSessao(token, req) {
  return `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSAO_DIAS * 86400}${ehHttps(req) ? '; Secure' : ''}`;
}
function cookieApagar(req) {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${ehHttps(req) ? '; Secure' : ''}`;
}

// ---- quem é o aluno desta requisição? ----
async function alunoDaSessao(db, req) {
  const token = lerCookie(req, COOKIE);
  if (!token) return null;
  const r = await db.execute({
    sql: `SELECT a.*, ac.id AS acesso_id, ac.ultimo_uso_em AS acesso_ultimo_uso FROM acessos ac JOIN alunos a ON a.id = ac.aluno_id
          WHERE ac.token_hash = ? AND ac.encerrado_em IS NULL AND ac.expira_em > ? AND a.acesso_encerrado_em IS NULL`,
    args: [sha256(token), agora()],
  });
  if (r.rows.length === 0) return null;
  const a = r.rows[0];
  // registra o último uso no máximo uma vez por hora (evita escrever no banco a cada clique)
  if (!a.acesso_ultimo_uso || a.acesso_ultimo_uso < new Date(Date.now() - 3600000).toISOString()) {
    await db.execute({ sql: 'UPDATE acessos SET ultimo_uso_em = ? WHERE id = ?', args: [agora(), a.acesso_id] });
  }
  return a;
}

// Regra de transição: o link antigo (?codigo=) continua valendo para quem ainda não foi migrado
// (exige_login = 0) e não teve o acesso encerrado. Quem foi migrado só entra pela sessão.
// Resultado: { aluno, via } ou { erro: 'aluno' } (código desconhecido) ou { erro: 'login' } (precisa entrar).
async function resolverAluno(db, req, codigo) {
  if (codigo) {
    const r = await db.execute({ sql: 'SELECT * FROM alunos WHERE codigo = ?', args: [codigo] });
    const a = r.rows[0];
    if (!a) return { erro: 'aluno' };
    if (!a.exige_login && !a.acesso_encerrado_em) return { aluno: a, via: 'codigo' };
  }
  const s = await alunoDaSessao(db, req);
  if (s) return { aluno: s, via: 'sessao' };
  return { erro: 'login' };
}

// ---- links e sessões ----
async function criarLink(db, alunoId) {
  const token = novoToken();
  await db.execute({ sql: 'INSERT INTO links_acesso (aluno_id, token_hash, criado_em, expira_em) VALUES (?, ?, ?, ?)', args: [alunoId, sha256(token), agora(), somarMin(LINK_VALIDADE_MIN)] });
  return token;
}

async function podeEnviar(db, alunoId) {
  const r = await db.execute({ sql: 'SELECT criado_em FROM links_acesso WHERE aluno_id = ? AND criado_em > ? ORDER BY criado_em DESC', args: [alunoId, new Date(Date.now() - 3600000).toISOString()] });
  if (r.rows.length >= MAX_ENVIOS_POR_HORA) return false;
  if (r.rows.length > 0 && r.rows[0].criado_em > new Date(Date.now() - MIN_ENTRE_ENVIOS_S * 1000).toISOString()) return false;
  return true;
}

// Usa o link (uma única vez, dentro da validade) e abre uma sessão de 90 dias. Devolve { token, aluno } ou null.
async function consumirLink(db, tokenLink) {
  if (!tokenLink || typeof tokenLink !== 'string' || tokenLink.length > 200) return null;
  const h = sha256(tokenLink);
  const upd = await db.execute({ sql: 'UPDATE links_acesso SET usado_em = ? WHERE token_hash = ? AND usado_em IS NULL AND expira_em > ?', args: [agora(), h, agora()] });
  if (upd.rowsAffected !== 1) return null;
  const r = await db.execute({ sql: 'SELECT a.* FROM links_acesso l JOIN alunos a ON a.id = l.aluno_id WHERE l.token_hash = ?', args: [h] });
  const aluno = r.rows[0];
  if (!aluno || aluno.acesso_encerrado_em) return null;
  const token = novoToken();
  await db.execute({ sql: 'INSERT INTO acessos (aluno_id, token_hash, criado_em, expira_em) VALUES (?, ?, ?, ?)', args: [aluno.id, sha256(token), agora(), somarDias(SESSAO_DIAS)] });
  return { token, aluno };
}

async function sairDaSessao(db, req) {
  const token = lerCookie(req, COOKIE);
  if (token) await db.execute({ sql: 'UPDATE acessos SET encerrado_em = ? WHERE token_hash = ? AND encerrado_em IS NULL', args: [agora(), sha256(token)] });
}

// Derruba todas as sessões abertas e invalida links pendentes (troca de e-mail, encerramento de acesso).
async function revogarTudo(db, alunoId) {
  await db.execute({ sql: 'UPDATE acessos SET encerrado_em = ? WHERE aluno_id = ? AND encerrado_em IS NULL', args: [agora(), alunoId] });
  await db.execute({ sql: 'UPDATE links_acesso SET usado_em = ? WHERE aluno_id = ? AND usado_em IS NULL', args: [agora(), alunoId] });
}

async function apagarDadosDeAcesso(db, alunoId) {
  await db.execute({ sql: 'DELETE FROM links_acesso WHERE aluno_id = ?', args: [alunoId] });
  await db.execute({ sql: 'DELETE FROM acessos WHERE aluno_id = ?', args: [alunoId] });
}

async function contarAcessosAtivos(db) {
  const r = await db.execute({ sql: 'SELECT aluno_id, COUNT(*) AS n FROM acessos WHERE encerrado_em IS NULL AND expira_em > ? GROUP BY aluno_id', args: [agora()] });
  const mapa = {};
  r.rows.forEach((x) => { mapa[x.aluno_id] = Number(x.n); });
  return mapa;
}

// ---- e-mail ----
// O endereço do site vem do ambiente (nunca do cabeçalho da requisição, que pode ser forjado).
function urlBase(req) {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/+$/, '');
  if (process.env.VERCEL_ENV === 'production' && process.env.VERCEL_PROJECT_PRODUCTION_URL) return 'https://' + process.env.VERCEL_PROJECT_PRODUCTION_URL;
  if (process.env.VERCEL_BRANCH_URL) return 'https://' + process.env.VERCEL_BRANCH_URL;
  return `http://${req.headers.host || 'localhost:3000'}`;
}
const urlDoLink = (req, token) => `${urlBase(req)}/entrar?t=${encodeURIComponent(token)}`;

function primeiroNome(nome) { return String(nome || '').trim().split(/\s+/)[0] || ''; }

// itens: [{ aluno, url }]. Textos em inglês (o aluno lê), e a professora fala em primeira pessoa.
function montarEmail(itens) {
  const doResponsavel = itens.some((i) => i.aluno.email_de === 'responsavel');
  const nomes = itens.map((i) => primeiroNome(i.aluno.nome));
  const assunto = doResponsavel ? `Link to ${nomes.join(' and ')}'s learning space` : 'Your link to The Fluent Self';
  const abertura = doResponsavel
    ? (itens.length === 1 ? `Hello! Here is the link to open ${esc(nomes[0])}'s learning space on The Fluent Self.` : 'Hello! Here are the links to open each learning space on The Fluent Self.')
    : `Hi ${esc(nomes[0])}! Here is your link to The Fluent Self.`;
  const aberturaTxt = abertura.replace(/&#39;/g, "'");
  const botoesHtml = itens.map((i) => `<p style="margin:18px 0;"><a href="${esc(i.url)}" style="display:inline-block;background:#cb4c46;color:#ffffff;text-decoration:none;font-weight:bold;padding:14px 26px;border-radius:24px;">${itens.length > 1 ? 'Open ' + esc(primeiroNome(i.aluno.nome)) + "'s space" : 'Open my learning space'}</a></p>`).join('');
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.6;color:#2b2422;max-width:520px;">
<p>${abertura}</p>${botoesHtml}
<p style="font-size:14px;color:#6b7178;">The link works once and expires in ${LINK_VALIDADE_MIN} minutes. After you open it, you stay signed in on that device for a long time. If you didn't ask for this e-mail, you can simply ignore it.</p>
<p>Teacher Paty Mendonça</p></div>`;
  const texto = `${aberturaTxt}\n\n` + itens.map((i) => `${itens.length > 1 ? primeiroNome(i.aluno.nome) + ': ' : ''}${i.url}`).join('\n') +
    `\n\nThe link works once and expires in ${LINK_VALIDADE_MIN} minutes. If you didn't ask for this e-mail, you can simply ignore it.\n\nTeacher Paty Mendonça`;
  return { assunto, html, texto };
}

// Remetente: o endereço do domínio da professora. Só a CHAVE do Resend (RESEND_API_KEY) precisa ser configurada;
// EMAIL_REMETENTE é opcional (para trocar o endereço sem mexer no código).
const REMETENTE_PADRAO = 'The Fluent Self <acesso@teacherpatymendonca.com.br>';
const remetente = () => process.env.EMAIL_REMETENTE || REMETENTE_PADRAO;

// Para o painel mostrar se o envio está ligado (nunca devolve a chave).
function estadoEmail() { return { ligado: !!process.env.RESEND_API_KEY, remetente: remetente() }; }

// Traduz a recusa do Resend para um motivo que o painel sabe explicar.
function motivoDaFalha(status, corpo) {
  if (/not verified|verify your domain/i.test(corpo)) return 'dominio_nao_verificado';
  if (status === 401 || /api key is invalid|invalid_api_key|restricted/i.test(corpo)) return 'chave_invalida';
  if (status === 429) return 'limite';
  return 'falha';
}

async function enviarEmail({ para, assunto, html, texto }) {
  const chave = process.env.RESEND_API_KEY;
  if (!chave) return { enviado: false, motivo: 'sem_provedor' };
  try {
    const base = process.env.RESEND_API_BASE || 'https://api.resend.com'; // RESEND_API_BASE só existe para os testes automáticos
    const r = await fetch(base + '/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + chave, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: remetente(), to: [para], subject: assunto, html, text: texto }),
    });
    if (!r.ok) {
      const corpo = (await r.text().catch(() => '')).slice(0, 300);
      console.error('[EMAIL] falha ao enviar:', r.status, corpo);
      return { enviado: false, motivo: motivoDaFalha(r.status, corpo) };
    }
    return { enviado: true };
  } catch (e) {
    console.error('[EMAIL] erro de rede:', String(e));
    return { enviado: false, motivo: 'falha' };
  }
}

// Em ambiente de teste (nunca em produção), sem provedor configurado, mostra o link no terminal do servidor.
function logTeste(para, itens) {
  if (process.env.VERCEL_ENV === 'production') return;
  console.log(`[ACESSO-TESTE] e-mail para ${para} não enviado (sem provedor). Links:`);
  itens.forEach((i) => console.log(`  ${i.aluno.nome}: ${i.url}`));
}

// Pedido público (tela de entrada): sempre responde a mesma coisa, exista o e-mail ou não.
async function pedirLinkPorEmail(db, req, emailBruto) {
  const email = String(emailBruto || '').trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return;
  const r = await db.execute({ sql: 'SELECT * FROM alunos WHERE lower(email) = ? AND acesso_encerrado_em IS NULL', args: [email] });
  const itens = [];
  for (const aluno of r.rows) {
    if (!(await podeEnviar(db, aluno.id))) continue;
    itens.push({ aluno, url: urlDoLink(req, await criarLink(db, aluno.id)) });
  }
  if (itens.length === 0) return;
  const envio = await enviarEmail({ para: email, ...montarEmail(itens) });
  if (!envio.enviado && envio.motivo === 'sem_provedor') logTeste(email, itens);
}

// Pedido da professora, pelo painel: devolve o link se o e-mail não puder ser enviado (ela copia e manda por outro meio).
async function enviarLinkDoPainel(db, req, aluno) {
  if (!aluno.email) return { enviado: false, motivo: 'sem_email' };
  if (aluno.acesso_encerrado_em) return { enviado: false, motivo: 'encerrado' };
  const url = urlDoLink(req, await criarLink(db, aluno.id));
  const envio = await enviarEmail({ para: aluno.email, ...montarEmail([{ aluno, url }]) });
  if (envio.enviado) return { enviado: true };
  return { enviado: false, motivo: envio.motivo, link: url };
}

module.exports = {
  COOKIE, SESSAO_DIAS, LINK_VALIDADE_MIN,
  prepararTabelasAcesso, lerCookie, cookieDeSessao, cookieApagar,
  resolverAluno, consumirLink, sairDaSessao, revogarTudo, apagarDadosDeAcesso, contarAcessosAtivos,
  pedirLinkPorEmail, enviarLinkDoPainel, estadoEmail,
};
