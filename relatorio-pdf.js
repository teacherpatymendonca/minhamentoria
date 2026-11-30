// PDF do relatório do semestre (A4). Recebe o objeto montado por notion.montarRelatorio() e devolve um Buffer.
// Usa as fontes padrão de PDF (Times e Helvetica), que só cobrem o alfabeto latino (ç, é, ã...): qualquer outro
// símbolo (emoji, aspas curvas, travessão) é trocado por um equivalente simples em latin1().

const PDFDocument = require('pdfkit');

const COR = { escuro: '#2b2422', terracota: '#cb4c46', vinho: '#670010', suave: '#f5e3df', suave2: '#f0d6d1', cinza: '#6b7178', linha: '#d7c9c4', branco: '#ffffff' };
const M = { esq: 50, dir: 50, topo: 48, base: 60 };

function latin1(s) {
  return String(s == null ? '' : s)
    .normalize('NFC')
    .replace(/[‘’‚]/g, "'").replace(/[“”„]/g, '"')
    .replace(/[–—]/g, '-').replace(/…/g, '...').replace(/[•·]/g, '-')
    .replace(/[^\t\n\r\x20-\x7E -ÿ]/g, '')
    .replace(/[ \t]+/g, ' ').trim();
}

function data(iso, comAno = true) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  if (!m) return '';
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(comAno ? { year: 'numeric' } : {}), timeZone: 'UTC' });
}

// Nome de arquivo seguro (só letras, números e hífen).
function nomeDoArquivo(nomeAluno, titulo) {
  const slug = (s) => latin1(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `The-Fluent-Self-Semester-Report-${slug(nomeAluno) || 'student'}-${slug(titulo) || 'semester'}.pdf`;
}

function gerarPdf(r, { nome } = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4', bufferPages: true,
      margins: { top: M.topo, bottom: M.base, left: M.esq, right: M.dir },
      info: { Title: latin1(`Semester report - ${r.titulo}`), Author: 'Teacher Paty Mendonca', Subject: 'The Fluent Self' },
    });
    const pedacos = [];
    doc.on('data', (c) => pedacos.push(c));
    doc.on('end', () => resolve(Buffer.concat(pedacos)));
    doc.on('error', reject);

    const largura = doc.page.width - M.esq - M.dir;
    const fundo = () => doc.page.height - doc.page.margins.bottom;
    const garantir = (altura) => { if (doc.y + altura > fundo()) { doc.addPage(); doc.y = M.topo; } };

    // ---- cabeçalho: pílula com o logo e o nome do app ----
    const py = M.topo;
    doc.roundedRect(M.esq, py, 214, 40, 20).fill(COR.terracota);
    doc.roundedRect(M.esq + 10, py + 7, 26, 26, 6).fill(COR.vinho);
    const k = 26 / 64; const ox = M.esq + 10; const oy = py + 7; // o "F" do logo (viewBox 64x64)
    doc.fillColor(COR.branco)
      .rect(ox + 20 * k, oy + 14 * k, 9 * k, 36 * k).fill()
      .rect(ox + 20 * k, oy + 14 * k, 28 * k, 9 * k).fill()
      .rect(ox + 20 * k, oy + 30 * k, 22 * k, 9 * k).fill();
    doc.fillColor(COR.branco).font('Times-BoldItalic').fontSize(18).text('The Fluent Self', M.esq + 46, py + 10, { lineBreak: false });
    doc.fillColor(COR.cinza).font('Helvetica-Bold').fontSize(7.5).text('TEACHER PATY MENDONCA'.replace('CA', 'CA'), M.esq + 8, py + 48, { characterSpacing: 1.2, lineBreak: false });

    // ---- título ----
    doc.fillColor(COR.escuro).font('Times-Bold').fontSize(32).text('Semester report', M.esq, py + 82, { width: largura });
    doc.fillColor(COR.vinho).font('Helvetica-Bold').fontSize(13).text(latin1(`${nome || ''}${nome ? '  |  ' : ''}${r.titulo}`), M.esq, doc.y + 2, { width: largura });
    const periodo = r.inicio && r.fim ? `${data(r.inicio)} - ${data(r.fim)}` : '';
    if (periodo) doc.fillColor(COR.cinza).font('Helvetica').fontSize(10).text(periodo, M.esq, doc.y + 1, { width: largura });
    doc.moveDown(1.2);

    // ---- números ----
    const caixas = [
      { n: r.aulas, t: 'Lessons attended' },
      { n: r.reposicoes, t: 'Make-up lessons' },
    ];
    if (r.unidades && r.unidades.total > 0) caixas.push({ n: r.unidades.concluidas.length, t: 'Units completed' });
    if (r.metas) caixas.push({ n: `${r.metas.conquistados}/${r.metas.total}`, t: 'Milestones reached' });
    const gap = 12; const w = (largura - gap * (caixas.length - 1)) / caixas.length; const y0 = doc.y;
    caixas.forEach((c, i) => {
      const x = M.esq + i * (w + gap);
      doc.roundedRect(x, y0, w, 74, 10).fill(COR.suave);
      doc.fillColor(COR.vinho).font('Times-Bold').fontSize(30).text(String(c.n), x, y0 + 10, { width: w, align: 'center', lineBreak: false });
      doc.fillColor(COR.escuro).font('Helvetica-Bold').fontSize(7.5).text(c.t.toUpperCase(), x, y0 + 52, { width: w, align: 'center', characterSpacing: 0.8, lineBreak: false });
    });
    doc.y = y0 + 74 + 22;

    const secao = (titulo) => {
      garantir(70);
      doc.fillColor(COR.vinho).font('Times-Bold').fontSize(17).text(titulo, M.esq, doc.y, { width: largura });
      const ly = doc.y + 2;
      doc.moveTo(M.esq, ly).lineTo(M.esq + largura, ly).lineWidth(1.2).strokeColor(COR.terracota).stroke();
      doc.y = ly + 10;
    };

    // ---- meta e marcos ----
    if (r.metas) {
      secao('My goal');
      if (r.metas.meta) doc.fillColor(COR.escuro).font('Times-Italic').fontSize(14).text(latin1(r.metas.meta), M.esq, doc.y, { width: largura });
      doc.moveDown(0.6);
      r.metas.marcos.forEach((m) => {
        garantir(26);
        const y = doc.y; const cx = M.esq + 8; const cy = y + 8;
        if (m.conquistado) {
          doc.circle(cx, cy, 7).fill(COR.terracota);
          doc.moveTo(cx - 3.6, cy + 0.4).lineTo(cx - 1, cy + 3).lineTo(cx + 3.8, cy - 2.8).lineWidth(1.8).strokeColor(COR.branco).stroke();
        } else {
          doc.circle(cx, cy, 6.5).lineWidth(1.4).strokeColor(COR.linha).stroke();
        }
        doc.fillColor(m.conquistado ? COR.escuro : COR.cinza).font(m.conquistado ? 'Helvetica-Bold' : 'Helvetica').fontSize(11).text(latin1(m.nome), M.esq + 26, y + 2, { width: largura - 26 - 120 });
        const fim = doc.y;
        doc.fillColor(COR.cinza).font('Helvetica').fontSize(9).text(m.conquistado ? (m.dataConquista ? `Reached ${data(m.dataConquista)}` : 'Reached') : 'Still to come', M.esq + largura - 118, y + 4, { width: 118, align: 'right', lineBreak: false });
        doc.y = Math.max(fim, y + 18) + 6;
      });
      doc.moveDown(0.6);
    }

    // ---- unidades concluídas ----
    if (r.unidades && r.unidades.concluidas.length) {
      secao('Units completed');
      r.unidades.concluidas.forEach((u) => {
        garantir(34);
        doc.fillColor(COR.escuro).font('Helvetica-Bold').fontSize(11).text(latin1(u.nome), M.esq, doc.y, { width: largura });
        if (u.objetivo) doc.fillColor(COR.cinza).font('Helvetica').fontSize(9.5).text(latin1(u.objetivo), M.esq, doc.y + 1, { width: largura });
        doc.moveDown(0.5);
      });
      doc.moveDown(0.4);
    }

    // ---- temas ----
    if (r.temas && r.temas.length) {
      secao('Topics covered');
      doc.fillColor(COR.escuro).font('Helvetica').fontSize(10.5).text(r.temas.map(latin1).filter(Boolean).join('   |   '), M.esq, doc.y, { width: largura, lineGap: 4 });
      doc.moveDown(0.8);
    }

    // ---- recado ----
    if (r.recado) {
      const texto = latin1(r.recado);
      doc.font('Times-Italic').fontSize(12.5);
      const altura = doc.heightOfString(texto, { width: largura - 28, lineGap: 3 }) + 46;
      garantir(altura);
      const y = doc.y;
      doc.roundedRect(M.esq, y, largura, altura, 10).fill(COR.suave);
      doc.rect(M.esq, y, 5, altura).fill(COR.terracota);
      doc.fillColor(COR.vinho).font('Helvetica-Bold').fontSize(8).text('A NOTE FROM TEACHER PATY', M.esq + 18, y + 14, { characterSpacing: 1, lineBreak: false });
      doc.fillColor(COR.escuro).font('Times-Italic').fontSize(12.5).text(texto, M.esq + 18, y + 30, { width: largura - 32, lineGap: 3 });
      doc.y = y + altura + 10;
    }

    // ---- rodapé em todas as páginas ----
    const n = doc.bufferedPageRange().count;
    for (let i = 0; i < n; i++) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0; // senão escrever perto da borda cria uma página nova
      const y = doc.page.height - 38;
      doc.moveTo(M.esq, y - 8).lineTo(M.esq + largura, y - 8).lineWidth(0.6).strokeColor(COR.linha).stroke();
      doc.fillColor(COR.cinza).font('Helvetica').fontSize(8)
        .text('The Fluent Self  |  Teacher Paty Mendonca', M.esq, y, { width: largura / 2, lineBreak: false })
        .text(`${i + 1} / ${n}`, M.esq + largura / 2, y, { width: largura / 2, align: 'right', lineBreak: false });
    }
    doc.end();
  });
}

module.exports = { gerarPdf, nomeDoArquivo, latin1 };
