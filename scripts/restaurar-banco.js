// RESTAURAR um backup (feito por scripts/backup-banco.js) num banco do Turso.
// POR PADRÃO SÓ MOSTRA O QUE FARIA (não altera nada). Para valer de verdade, use --executar.
//
// Uso:
//   node scripts/restaurar-banco.js --arquivo backups/backup-....json --destino <endereco-do-banco>
//        (mostra o plano e confere o banco de destino)
//   node scripts/restaurar-banco.js --arquivo backups/backup-....json --destino <endereco> --executar
//
// O destino e a chave dele vêm do .env.producao (linhas TURSO_DESTINO_URL e TURSO_DESTINO_TOKEN) ou de --destino.
// O jeito MAIS SEGURO: restaurar num banco NOVO e VAZIO do Turso (o script recusa destino que já tenha dados).
// Só use --sobrescrever se tiver certeza: ele APAGA as tabelas do destino que existem no backup e refaz.
// Depois de restaurar num banco novo, é só apontar TURSO_URL e TURSO_TOKEN (Production) na Vercel para ele e fazer um Redeploy.

const fs = require('fs');
const path = require('path');
const { createClient } = require('@libsql/client');

const args = process.argv.slice(2);
const pega = (nome) => { const i = args.indexOf(nome); return i >= 0 ? args[i + 1] : null; };
const tem = (nome) => args.includes(nome);

const arquivoEnv = path.join(__dirname, '..', process.env.ARQUIVO_ENV || '.env.producao');
if (fs.existsSync(arquivoEnv)) {
  fs.readFileSync(arquivoEnv, 'utf8').split(/\r?\n/).forEach((linha) => {
    const m = linha.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  });
}

const arquivo = pega('--arquivo');
const destino = pega('--destino') || process.env.TURSO_DESTINO_URL;
const token = process.env.TURSO_DESTINO_TOKEN;
const executar = tem('--executar');
const sobrescrever = tem('--sobrescrever');

if (!arquivo || !fs.existsSync(arquivo)) { console.error('\n[ERRO] Informe o backup: --arquivo backups/backup-....json\n'); process.exit(1); }
if (!destino) { console.error('\n[ERRO] Informe o banco de destino: --destino <endereco> (ou TURSO_DESTINO_URL no .env.producao).\n'); process.exit(1); }
if (process.env.TURSO_URL && destino === process.env.TURSO_URL && !sobrescrever) {
  console.error('\n[ERRO] O destino é o MESMO banco que o app usa (TURSO_URL). Por segurança o script recusa, a menos que você use --sobrescrever de propósito.\n');
  process.exit(1);
}

(async () => {
  const backup = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
  const db = createClient(destino.startsWith('file:') ? { url: destino } : { url: destino, authToken: token });
  const nomes = Object.keys(backup.tabelas);
  console.log(`\nBackup de ${backup.feito_em} (banco ${backup.banco}):`);
  nomes.forEach((n) => console.log(`  ${n}: ${backup.tabelas[n].linhas.length} linha(s)`));

  // confere o destino
  const existentes = (await db.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'libsql_%'")).rows.map((r) => r.name);
  const comDados = [];
  for (const n of existentes) { const c = Number((await db.execute(`SELECT COUNT(*) AS n FROM "${n}"`)).rows[0].n); if (c > 0) comDados.push(`${n} (${c})`); }
  if (comDados.length && !sobrescrever) {
    console.error(`\n[RECUSADO] O banco de destino já tem dados: ${comDados.join(', ')}.\nRestaure num banco NOVO e VAZIO. (Só use --sobrescrever se quiser APAGAR e refazer as tabelas do destino.)\n`);
    process.exit(3);
  }
  console.log(`\nDestino: ${existentes.length ? existentes.length + ' tabela(s) existente(s)' : 'vazio'}${sobrescrever && comDados.length ? ' — VAI SER SOBRESCRITO' : ''}.`);
  if (!executar) { console.log('\n(Simulação: nada foi alterado. Para restaurar de verdade, rode de novo com --executar.)\n'); return; }

  // O Turso confere as ligações entre tabelas (aluno -> sessões -> respostas): por isso apaga os "filhos" primeiro e
  // cria/insere os "pais" primeiro. A ordem sai dos REFERENCES que estão no próprio backup.
  const dependeDe = {};
  for (const n of nomes) {
    const refs = [...String(backup.tabelas[n].sql).matchAll(/REFERENCES\s+["`]?(\w+)/gi)].map((m) => m[1]).filter((x) => x !== n && nomes.includes(x));
    dependeDe[n] = [...new Set(refs)];
  }
  const paisPrimeiro = [];
  const visitado = new Set();
  const visita = (n, pilha) => { if (visitado.has(n) || pilha.includes(n)) return; dependeDe[n].forEach((d) => visita(d, [...pilha, n])); visitado.add(n); paisPrimeiro.push(n); };
  nomes.forEach((n) => visita(n, []));
  for (const n of [...paisPrimeiro].reverse()) if (existentes.includes(n)) await db.execute(`DROP TABLE "${n}"`);
  for (const n of paisPrimeiro) {
    const t = backup.tabelas[n];
    await db.execute(t.sql);
    const linhas = t.linhas;
    // envia em lotes pequenos em TAMANHO (as sessões têm HTML grande): no máximo ~400 KB ou 50 linhas por vez
    let lote = []; let bytes = 0;
    const enviar = async () => {
      if (!lote.length) return;
      await db.batch(lote.map((l) => {
        const cols = Object.keys(l);
        return { sql: `INSERT INTO "${n}" (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, args: cols.map((c) => l[c]) };
      }), 'write');
      lote = []; bytes = 0;
    };
    for (const l of linhas) {
      const tam = JSON.stringify(l).length;
      if (lote.length && (bytes + tam > 400000 || lote.length >= 50)) await enviar();
      lote.push(l); bytes += tam;
    }
    await enviar();
  }
  for (const sql of backup.indices || []) { try { await db.execute(sql); } catch (e) { /* índice já existe */ } }

  let tudoCerto = true;
  for (const n of nomes) {
    const c = Number((await db.execute(`SELECT COUNT(*) AS n FROM "${n}"`)).rows[0].n);
    const esperado = backup.tabelas[n].linhas.length;
    if (c !== esperado) { tudoCerto = false; console.error(`  [ERRO] ${n}: esperado ${esperado}, restaurado ${c}`); }
  }
  console.log(tudoCerto ? '\nRestauração conferida: todas as tabelas têm a mesma quantidade de linhas do backup.\n' : '\n[ATENÇÃO] Há diferenças. Não use este banco.\n');
  process.exit(tudoCerto ? 0 : 2);
})().catch((e) => { console.error('\n[ERRO]', String(e.message || e).slice(0, 300), '\n'); process.exit(1); });
