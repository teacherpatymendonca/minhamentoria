// REGRAS DE PACOTE, FALTAS E REPOSIÇÕES (REGRAS-APP.md). Funções puras: sem Notion, sem banco, sem relógio
// (a data de "hoje" entra como parâmetro), para cada regra poder ser testada sozinha.
//
// Resumo do que está implementado:
//  - Consomem uma aula do pacote: Realizada, Reposição (já dada) e falta perdida.
//  - Falta justificada (aviso com 2h ou mais), aula individual: dá direito a reposição em até 30 dias, dentro do
//    limite mensal (2 por mês para 2+ aulas/semana, 1 por mês para 1 aula/semana; conta pelo mês da falta).
//    Enquanto a reposição está pendente, a aula não consome; quando é dada, a Reposição consome.
//  - Falta justificada além do limite e falta sem aviso: aula perdida (consome), sem reposição.
//  - Dupla/grupo: se só um aluno falta, a aula acontece e é descontada normalmente (linha Realizada, aluno em Ausentes).
//    Se a aula inteira é cancelada com o aviso do contrato (linha "Falta justificada"), vale os mesmos 30 dias para repor,
//    fora do limite mensal. Falta sem aviso em dupla/grupo: aula perdida.
//  - Cancelada pela professora: sempre reposta, sem prazo (em dupla/grupo: meta de 30 dias para reagendar), fora do
//    limite mensal; não consome até ser reposta e nunca vira aula perdida.
//  - Prazo vence sem reposição: a aula é perdida (consome).
//  - Nenhuma reposição passa de um semestre para o outro: 1º semestre não passa de julho; 2º semestre para na
//    semana anterior ao recesso de Natal (exceção: falta na última semana antes do recesso pode ser reposta em janeiro).
//  - "Exceção concedida" (interna): a falta vira justificada COM reposição, fora do limite mensal. O aluno nunca é
//    informado: nada que sai daqui para o aluno carrega essa marca.

const DIA = 86400000;
const LIMITE_POR_MES_2_OU_MAIS = 2;
const LIMITE_POR_MES_1_POR_SEMANA = 1;
const PRAZO_DIAS = 30;

const iso = (d) => d.toISOString().slice(0, 10);
const parse = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || ''); return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null; };
const dia = (s) => (s ? String(s).slice(0, 10) : '');
const somarDias = (s, n) => iso(new Date(parse(s).getTime() + n * DIA));

// Recesso: começa na segunda-feira da semana do Natal. Devolve o último dia antes dele e a semana anterior.
function recesso(ano) {
  const natal = new Date(Date.UTC(ano, 11, 25));
  const segunda = natal.getTime() - ((natal.getUTCDay() + 6) % 7) * DIA;
  return { inicio: iso(new Date(segunda)), ultimoDiaAntes: iso(new Date(segunda - DIA)), semanaAnteriorDe: iso(new Date(segunda - 7 * DIA)) };
}

// Data limite para repor uma falta justificada: 30 dias depois da falta, respeitando o fim do semestre / recesso.
function prazoReposicao(dataFalta) {
  const d = parse(dataFalta);
  if (!d) return null;
  const ano = d.getUTCFullYear();
  const mes = d.getUTCMonth() + 1;
  const f = dia(dataFalta);
  let prazo = somarDias(f, PRAZO_DIAS);
  let teto = null;
  if (mes <= 7) {
    teto = `${ano}-07-31`; // 1º semestre: não passa de julho
  } else {
    const r = recesso(ano);
    const naUltimaSemana = f >= r.semanaAnteriorDe && f <= r.ultimoDiaAntes;
    teto = naUltimaSemana ? null : r.ultimoDiaAntes; // última semana antes do recesso pode ser reposta em janeiro
  }
  if (teto && prazo > teto) prazo = teto;
  return prazo;
}

function limiteMensal(porSemana) {
  if (porSemana == null) return Infinity; // sem o dado no pacote: não nega reposição por engano
  return porSemana >= 2 ? LIMITE_POR_MES_2_OU_MAIS : LIMITE_POR_MES_1_POR_SEMANA;
}

// aulas: [{ id, nome, data, situacao, excecao, reposicaoDe: [ids], repostaEm: [ids] }] (só as do período do pacote)
// opções: { hoje: 'AAAA-MM-DD', porSemana, tipo: 'Individual' | 'Dupla' | 'Grupo' }
function classificar(aulas, { hoje, porSemana, tipo } = {}) {
  const limite = limiteMensal(porSemana);
  const individual = !tipo || tipo === 'Individual';
  const ordenadas = [...aulas].sort((a, b) => dia(a.data).localeCompare(dia(b.data)));
  const porId = new Map(aulas.map((a) => [a.id, a]));
  const jaPassou = (a) => !a.data || dia(a.data) <= hoje;

  // Qual aula de Reposição cobre cada falta (vale o vínculo dos dois lados: "Reposição de" e "Reposta em").
  const cobertura = new Map();
  for (const r of ordenadas) {
    if (r.situacao !== 'Reposição') continue;
    for (const idFalta of r.reposicaoDe || []) if (!cobertura.has(idFalta)) cobertura.set(idFalta, r);
  }
  for (const a of ordenadas) {
    for (const idR of a.repostaEm || []) {
      const r = porId.get(idR);
      if (r && r.situacao === 'Reposição' && !cobertura.has(a.id)) cobertura.set(a.id, r);
    }
  }

  // Prazo para repor: falta = 30 dias (com as regras de semestre/recesso). Cancelada individual = sem prazo.
  // Cancelada em dupla/grupo = os mesmos 30 dias ("reagendada em até 30 dias"), como meta e não como perda.
  const prazoDe = (a, cancelada) => (cancelada && individual ? null : prazoReposicao(a.data));

  const usadasNoMes = {};
  const detalhes = [];
  const reposicoes = [];
  let consumidas = 0;

  for (const a of ordenadas) {
    const d = { id: a.id, nome: a.nome, data: a.data, situacao: a.situacao, excecao: !!a.excecao, efeito: null, motivo: null, prazo: null };
    detalhes.push(d);

    if (a.situacao === 'Realizada' || a.situacao === 'Reposição') {
      if (jaPassou(a)) { consumidas++; d.efeito = 'consome'; } else d.efeito = 'futura';
      continue;
    }

    const cancelada = a.situacao === 'Cancelada pela professora';
    const falta = a.situacao === 'Falta justificada' || a.situacao === 'Falta sem aviso';
    if (!cancelada && !falta) { d.efeito = 'ignorada'; continue; }

    // Direito a reposição?
    let direito;
    if (cancelada) { direito = true; d.motivo = 'cancelada_professora'; }
    else if (a.excecao) { direito = true; d.motivo = 'excecao'; }
    else if (!individual) {
      // Dupla/grupo: se só um aluno falta, a aula acontece (linha "Realizada" com o aluno em Ausentes) e é descontada
      // normalmente. Uma linha "Falta justificada" aqui é a AULA INTEIRA cancelada com o aviso do contrato: 30 dias
      // para repor, como na individual, e fora do limite mensal (que é só da aula individual).
      if (a.situacao === 'Falta justificada') { direito = true; d.motivo = 'cancelada_com_aviso'; }
      else { direito = false; d.motivo = 'dupla_grupo'; }
    }
    else if (a.situacao === 'Falta sem aviso') { direito = false; d.motivo = 'sem_aviso'; }
    else {
      const mes = dia(a.data).slice(0, 7);
      const n = usadasNoMes[mes] || 0;
      usadasNoMes[mes] = n + 1; // conta pelo mês da falta, tenha sido reposta ou não
      direito = n < limite;
      d.motivo = direito ? 'justificada' : 'alem_do_limite';
    }

    const reposta = cobertura.get(a.id);
    if (reposta) {
      // Houve reposição: a falta não consome; a aula de Reposição é quem consome (quando já foi dada).
      const dada = jaPassou(reposta);
      d.efeito = dada ? 'reposta' : 'reposicao_agendada';
      d.reposicaoEm = reposta.data;
      if (!dada) reposicoes.push({ tipo: cancelada ? 'cancelada' : 'falta', dataAula: dia(a.data), prazo: prazoDe(a, cancelada), agendadaEm: dia(reposta.data) });
      continue;
    }

    if (!direito) {
      d.efeito = 'perdida';
      if (jaPassou(a)) consumidas++;
      continue;
    }

    d.prazo = prazoDe(a, cancelada);
    // Cancelada pela professora nunca é perdida: o prazo da dupla/grupo (30 dias) é só uma meta de reagendamento.
    if (!cancelada && d.prazo && hoje > d.prazo) {
      d.efeito = 'perdida_prazo';
      consumidas++;
    } else {
      d.efeito = 'reposicao_pendente';
      reposicoes.push({ tipo: cancelada ? 'cancelada' : 'falta', dataAula: dia(a.data), prazo: d.prazo, agendadaEm: null });
    }
  }

  // Para o aluno: a mais urgente primeiro; sem prazo (cancelada pela professora) por último.
  reposicoes.sort((x, y) => (x.prazo || '9999').localeCompare(y.prazo || '9999') || x.dataAula.localeCompare(y.dataAula));
  return { consumidas, detalhes, reposicoes, limiteMensal: limite === Infinity ? null : limite };
}

module.exports = { classificar, prazoReposicao, recesso, limiteMensal, somarDias, PRAZO_DIAS };
