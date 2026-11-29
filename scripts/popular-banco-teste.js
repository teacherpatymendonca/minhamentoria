// Popula um banco Turso de TESTE com alunos fictícios. Nunca toca no banco real.
//
// Lê TURSO_TEST_URL e TURSO_TEST_TOKEN (nomes diferentes dos de produção de propósito),
// do ambiente ou do arquivo .env.teste na raiz do projeto (que o git ignora).
// Rodar: node scripts/popular-banco-teste.js

const fs = require('fs');
const path = require('path');
const { createClient } = require('@libsql/client');

const arquivoEnv = path.join(__dirname, '..', '.env.teste');
if (fs.existsSync(arquivoEnv)) {
  fs.readFileSync(arquivoEnv, 'utf8').split(/\r?\n/).forEach((linha) => {
    const m = linha.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  });
}

const url = process.env.TURSO_TEST_URL;
const token = process.env.TURSO_TEST_TOKEN;

if (!url) {
  console.error('\n[ERRO] TURSO_TEST_URL não definida. Crie o arquivo .env.teste (veja as instruções) e rode de novo.\n');
  process.exit(1);
}
if (process.env.TURSO_URL && process.env.TURSO_URL === url) {
  console.error('\n[ERRO] TURSO_TEST_URL é igual à TURSO_URL de produção. Abortando para não tocar nos dados reais.\n');
  process.exit(1);
}
if (!url.startsWith('file:') && !/test|teste/i.test(url)) {
  console.error('\n[ERRO] O endereço do banco não tem "teste" ou "test" no nome. Por segurança, o banco de teste precisa se chamar algo como "fluent-self-teste". Abortando.\n');
  process.exit(1);
}

const db = createClient(url.startsWith('file:') ? { url } : { url, authToken: token });

const unjumble = (id, frase) => {
  const palavras = frase.split(' ');
  const embaralhadas = [...palavras.keys()].sort((a, b) => ((a * 7 + 3) % palavras.length) - ((b * 7 + 3) % palavras.length));
  return `<section class="block">
  <h3>Unjumble</h3>
  <div id="${id}" class="dnd-exercise formato-unjumble">
    <p class="qtext">Put the words in order.</p>
    <div class="dnd-bank">
${embaralhadas.map((i) => `      <span class="dnd-piece" data-piece-id="p${i + 1}">${palavras[i]}</span>`).join('\n')}
    </div>
    <div class="dnd-row">
${palavras.map((_, i) => `      <span class="dnd-target" data-target-id="t${i + 1}" data-correta="p${i + 1}"></span>`).join('\n')}
    </div>
  </div>
</section>`;
};

const explicacao = (titulo, texto) => `<section class="block">
  <h2>${titulo}</h2>
  <p>${texto}</p>
</section>`;

// E-mails fictícios (domínio .invalid nunca existe). Leo e Bia dividem o e-mail do mesmo responsável (irmãos).
const alunos = [
  {
    codigo: 'teste-adulto', nome: 'Ana Teste', data_inicio: '2026-03-02', email: 'ana.teste@example.invalid', email_de: 'aluno', publico: 'Adulto',
    sessoes: [
      { titulo: 'Present Simple (teste)', data: '2026-11-10', finalizada: true,
        html: explicacao('Present Simple', 'We use the present simple for routines. <strong>I work every day.</strong>') + '\n' + unjumble('dnd-ps-1', 'I work every day') },
      { titulo: 'Past Simple (teste)', data: '2026-11-17', finalizada: false,
        html: explicacao('Past Simple', 'We use the past simple for finished actions. <strong>She visited Paris last year.</strong>') + '\n' + unjumble('dnd-pt-1', 'She visited Paris last year') },
    ],
  },
  {
    codigo: 'teste-crianca', nome: 'Leo Teste', data_inicio: '2026-08-10', email: 'responsavel.teste@example.invalid', email_de: 'responsavel', publico: 'Criança',
    sessoes: [
      { titulo: 'Colors (teste)', data: '2026-11-12', finalizada: false,
        html: explicacao('Colors', 'The sky is <strong>blue</strong>. The sun is <strong>yellow</strong>.') + '\n' + unjumble('dnd-colors-1', 'The sky is blue') },
    ],
  },
  { codigo: 'teste-semaulas', nome: 'Bia Teste', data_inicio: '2026-11-20', email: 'responsavel.teste@example.invalid', email_de: 'responsavel', publico: 'Criança', sessoes: [] },
];

async function main() {
  await db.execute(`CREATE TABLE IF NOT EXISTS alunos (id INTEGER PRIMARY KEY AUTOINCREMENT, codigo TEXT UNIQUE NOT NULL, nome TEXT NOT NULL, criado_em TEXT NOT NULL)`);
  await db.execute(`CREATE TABLE IF NOT EXISTS sessoes (id INTEGER PRIMARY KEY AUTOINCREMENT, aluno_id INTEGER NOT NULL, titulo TEXT NOT NULL, conteudo_html TEXT NOT NULL, data_sessao TEXT, criada_em TEXT NOT NULL, FOREIGN KEY (aluno_id) REFERENCES alunos(id))`);
  for (const sql of [
    'ALTER TABLE alunos ADD COLUMN data_inicio TEXT',
    'ALTER TABLE sessoes ADD COLUMN data_sessao TEXT',
    'ALTER TABLE sessoes ADD COLUMN finalizada_em TEXT',
    'ALTER TABLE sessoes ADD COLUMN vista_em TEXT',
  ]) { try { await db.execute(sql); } catch (e) {} }
  await db.execute(`CREATE TABLE IF NOT EXISTS respostas (id INTEGER PRIMARY KEY AUTOINCREMENT, sessao_id INTEGER NOT NULL, campo_id TEXT NOT NULL, valor TEXT NOT NULL, atualizada_em TEXT NOT NULL, UNIQUE(sessao_id, campo_id), FOREIGN KEY (sessao_id) REFERENCES sessoes(id))`);
  await require('../acesso').prepararTabelasAcesso(db); // colunas de e-mail/acesso e tabelas de links e sessões
  await require('../notion').prepararTabelasNotion(db); // vínculo com o Notion e cache

  // Limpa só os alunos fictícios de rodadas anteriores (código começa com "teste-").
  const antigos = await db.execute("SELECT id FROM alunos WHERE codigo LIKE 'teste-%'");
  for (const a of antigos.rows) {
    const ss = await db.execute({ sql: 'SELECT id FROM sessoes WHERE aluno_id = ?', args: [a.id] });
    for (const s of ss.rows) await db.execute({ sql: 'DELETE FROM respostas WHERE sessao_id = ?', args: [s.id] });
    await db.execute({ sql: 'DELETE FROM sessoes WHERE aluno_id = ?', args: [a.id] });
    await db.execute({ sql: 'DELETE FROM links_acesso WHERE aluno_id = ?', args: [a.id] });
    await db.execute({ sql: 'DELETE FROM acessos WHERE aluno_id = ?', args: [a.id] });
    await db.execute({ sql: 'DELETE FROM alunos WHERE id = ?', args: [a.id] });
  }

  const agora = new Date().toISOString();
  let segundos = 0;
  for (const a of alunos) {
    const r = await db.execute({ sql: 'INSERT INTO alunos (codigo, nome, criado_em, data_inicio, email, email_de, publico) VALUES (?, ?, ?, ?, ?, ?, ?)', args: [a.codigo, a.nome, agora, a.data_inicio, a.email || null, a.email_de || null, a.publico || null] });
    const alunoId = Number(r.lastInsertRowid);
    for (const s of a.sessoes) {
      // um segundo de diferença por sessão, para "a mais recente" ser sempre a última da lista
      const criada = new Date(Date.now() + 1000 * ++segundos).toISOString();
      await db.execute({
        sql: 'INSERT INTO sessoes (aluno_id, titulo, conteudo_html, data_sessao, criada_em, finalizada_em) VALUES (?, ?, ?, ?, ?, ?)',
        args: [alunoId, s.titulo, s.html, s.data, criada, s.finalizada ? criada : null],
      });
    }
  }

  const total = await db.execute('SELECT (SELECT COUNT(*) FROM alunos) AS alunos, (SELECT COUNT(*) FROM sessoes) AS sessoes');
  console.log('Banco de teste pronto:', total.rows[0].alunos, 'alunos,', total.rows[0].sessoes, 'sessões.');
  console.log('Links de teste (troque o endereço pelo da preview):');
  alunos.forEach((a) => console.log(`  /aluno?codigo=${a.codigo}   (${a.nome})`));
}

main().catch((e) => { console.error('Falhou:', e); process.exit(1); });
