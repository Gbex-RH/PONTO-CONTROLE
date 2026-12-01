/* Fluxo completo do fechamento — a MESMA sequência para a tela (index.html) e para os testes no Node.
 * Antes a sequência vivia só dentro do index.html e os testes tinham uma cópia: qualquer mudança podia deixar as duas diferentes.
 */
(function (root) {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports;
  const M = node ? require('./motor.js') : root.Motor;
  const A = node ? require('./auditoria.js') : root.Auditoria;
  const T = node ? require('./motoristas.js') : root.Motoristas;
  const S = node ? require('./simulacao.js') : root.Simulacao;
  const B = node ? require('./backup.js') : root.Backup;
  const dd = n => String(n).padStart(2, '0');

  // dados = { espelho, validacao, afdt, inexistente, viagens, backup, apoio } · opts = { filial, ignorar, mesRef:{mes,ano} }
  function processar(dados, { filial = 'REC', ignorar = [], mesRef } = {}) {
    const espelho = dados.espelho, validacao = dados.validacao || [], afdt = dados.afdt || [], avisos = [];
    let lista = M.analisar({ espelho, inexistente: dados.inexistente || [], validacao, afdt, ignorar });
    const reconstruidos = lista.reconstruidos || 0;
    lista = lista.concat(A.auditar(espelho, { filial, ignorar }));
    let motor3 = null;
    if (dados.viagens) {
      motor3 = T.analisarMotoristas(dados.viagens, espelho, { ...(mesRef || {}), ignorar, afdt });
      const ja = new Set(lista.map(i => i.cod + '|' + i.dia + '|' + i.tipo));
      const novos = motor3.itens.filter(i => !ja.has(i.cod + '|' + i.dia + '|' + i.tipo));
      // "dia sem batida, mas com viagem" substitui a pergunta genérica "folga, falta ou atestado?"
      const comViagem = new Set(novos.filter(i => /com viagem/.test(i.tipo)).map(i => i.cod + '|' + i.dia));
      lista = lista.filter(i => !(comViagem.has(i.cod + '|' + i.dia) && /Dia inteiro sem batida/.test(i.tipo))).concat(novos);
    }
    lista = B.enriquecer(lista, dados.backup);
    // espelho simulado (1ª passada) → intervalos de sábado/domingo e janta pelas regras da TI → simulação final
    lista.forEach(i => i.ok = !/^4/.test(i.cat) || !!i.naoInserir);
    const comTrafego = new Set(lista.filter(i => i.trafego).map(i => i.cod + '|' + i.dia));
    const sim1 = S.simular({ espelho, itens: lista, afdt, ignorar });
    // (a janta 19:00/19:30 vale também para motorista em dia de viagem: em set/2026 o Breno manteve — caso 25/09, caso 30/09)
    lista = lista.concat(S.intervalosTI(sim1, { comTrafego }));
    lista = S.filtrarResolvidos(lista, S.simular({ espelho, itens: lista, afdt, ignorar }));
    // dia que continua com batida faltando DEPOIS de tudo aplicado e não tem nenhum item na lista (ex.: home office que bateu
    // 3 vezes no app e o gestor lançou de novo a entrada): precisa aparecer para cobrar o gestor
    {
      const simF = S.simular({ espelho, itens: lista.filter(i => i.ok !== false), afdt, ignorar });
      const comItem = new Set(lista.filter(i => /^[123]/.test(i.cat)).map(i => i.cod + '|' + i.dia));
      const troca = new Set(lista.filter(i => i.trocaJornada).map(i => i.cod));       // quem vai trocar de jornada é reprocessado depois
      for (const e of Object.values(simF)) for (const d of Object.values(e.dias)) {
        if (d.situacao !== 'batida faltando' || comItem.has(e.codigo + '|' + d.num) || !d.mudou || troca.has(e.codigo)) continue;
        const novas = d.bats.filter(b => b.origem !== 'espelho' && b.origem !== 'automática').map(b => M.fmt(b.t));
        lista.push({ cat: M.CAT.GESTOR, cod: e.codigo, nome: e.nome, dia: d.num, sem: d.sem, espelho: d.antes, det: d.det, gestor: '',
          tipo: 'Batida faltando (depois das batidas do app)', acao: `Com as batidas do app (${novas.join(', ')}) o dia fica com ${d.bats.length}: ${d.depois}. Falta uma batida — qual? (Resposta do gestor repetindo uma batida que já existia é descartada.)` });
      }
    }
    lista = B.aplicarApoio(lista, dados.apoio, mesRef);
    const ordem = Object.values(M.CAT);
    lista.sort((a, b) => ordem.indexOf(a.cat) - ordem.indexOf(b.cat) || a.cod.localeCompare(b.cod) || a.dia - b.dia);
    lista.forEach((it, i) => { it.id = i; it.ok = !/^4/.test(it.cat) || !!it.naoInserir; });

    // ── avisos sobre os arquivos de entrada
    const foraVal = validacao.length - M.filtrarMes(validacao, espelho).length, foraAfdt = afdt.length - M.filtrarMes(afdt, espelho).length;
    if (foraVal || foraAfdt) avisos.push(`Ignorados por serem de outro mês: ${foraVal} resposta(s) e ${foraAfdt} batida(s) do AFDT.`);
    if (reconstruidos) avisos.push(`${reconstruidos} lançamento(s) dos gestores não vieram no Excel e foram lidos do AFDT do app (exporte o Excel com "Exportado = Todos").`);
    // home office sem AFDT: empregado com o mês praticamente todo "FALTA [FOLHA]" e nenhuma batida no AFDT carregado
    const ign = new Set(ignorar), qtdAfdt = {}, semBatida = [];
    for (const a of afdt) qtdAfdt[M.pis11(a.pis)] = (qtdAfdt[M.pis11(a.pis)] || 0) + 1;
    for (const e of Object.values(espelho)) {
      if (ign.has(e.codigo)) continue;
      const dias = Object.values(e.dias), faltas = dias.filter(d => !d.bat.length && /FALTA \[FOLHA\]/.test(d.det)).length, trab = dias.filter(d => d.bat.length).length;
      if (faltas >= 10 && trab <= 2 && ((e.pis && qtdAfdt[M.pis11(e.pis)]) || 0) < faltas) semBatida.push(e.nome.split(' ').slice(0, 2).join(' '));
    }
    if (semBatida.length) avisos.push(`Quase o mês inteiro sem batida no espelho e sem batidas suficientes no AFDT carregado: ${semBatida.join(', ')}. Se são de home office, faltou carregar o AFDT Home Office (selecione os dois arquivos juntos).`);
    return { itens: lista, motor3, avisos };
  }

  // AFDT ÚNICO do mês: tudo o que está no espelho simulado e ainda não está no espelho do Fortes.
  // A data é a de calendário da batida: a do próprio AFDT do app (b.cal) ou, nas batidas geradas pela ferramenta, a ordem no turno.
  //
  // VARIAÇÃO DE 1 A 5 MIN (12/2026, decisão do Breno): o gestor costuma informar a batida esquecida num horário redondo
  // (07:00). Para o AFDT não sair com horários todos redondos, as batidas que o GESTOR informou e que são NOVAS no dia
  // (e só as terminadas em :00/:15/:30/:45) variam de 1 a 5 min. Regras:
  //  - nunca em batida do relógio, do app de home office, pré-assinalada, de viagem, de intervalo (regra TI) ou da ferramenta;
  //  - só em dia que já está dentro da tolerância (sem HE e sem atraso): depois da variação |trabalhado − previsto| continua ≤ 10 min
  //    (a tolerância do Fortes é POR DIA), ou seja, a variação nunca muda pagamento;
  //  - a sequência continua crescente e o intervalo nunca fica menor que o original;
  //  - determinística: o mesmo dia gera sempre o mesmo horário (não muda entre duas gerações do arquivo).
  const TOL_DIA = 10;
  const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
  function variacoesDia(cod, d) {
    const out = new Map(), bats = d.bats || [];
    if (d.situacao !== 'ok' || d.trab == null || !d.prev || d.he || d.at || bats.length % 2) return out;
    const cand = []; bats.forEach((b, i) => { if (b.origem === 'gestor' && b.novo && b.t % 15 === 0) cand.push(i); });
    if (!cand.length) return out;
    const chave = i => `${cod}|${d.num}|${M.fmt(bats[i].t)}`;
    const mag = cand.map(i => 1 + hash(chave(i)) % 5), sinal = cand.map(i => (hash('s' + chave(i)) & 1) ? 1 : -1);
    const itv0 = bats.length >= 4 ? bats[2].r - bats[1].r : null;
    for (let k = 5; k >= 1; k--) {
      const sh = new Map(); let net = 0;
      cand.forEach((i, j) => { const s = sinal[j] * Math.min(mag[j], k); sh.set(i, s); net += (i % 2 === 0 ? -s : s); });   // entrada mais tarde = menos trabalho; saída mais tarde = mais
      if (Math.abs(d.trab + net - d.prev) > TOL_DIA) continue;
      const r = bats.map((b, i) => b.r + (sh.get(i) || 0));
      if (r.some((x, i) => i && x <= r[i - 1])) continue;
      if (cand.some(i => bats[i].t + sh.get(i) < 0 || bats[i].t + sh.get(i) > 1439)) continue;
      if (itv0 !== null && r[2] - r[1] < itv0) continue;
      sh.forEach((s, i) => out.set(bats[i], s));
      return out;
    }
    return out;
  }

  // opts.variar (padrão: sim) · opts.registro: array que recebe {cod, nome, dia, informado, enviado} de cada batida variada
  function linhasAFDT(sim, espelho, mesRef, opts) {
    opts = opts || {};
    const variar = opts.variar !== false;
    const linhas = new Set(), ult = new Date(mesRef.ano, mesRef.mes, 0).getDate();
    for (const e of Object.values(sim)) {
      const pis = (espelho[e.codigo] || {}).pis; if (!pis) continue;
      for (const d of Object.values(e.dias)) {
        const vari = variar ? variacoesDia(e.codigo, d) : new Map();
        for (const b of d.bats) {
          if (b.origem === 'espelho' || b.origem === 'automática') continue;
          let dia = d.num + (b.cal !== undefined ? b.cal : (b.r >= 1440 ? 1 : 0)), mes = mesRef.mes, ano = mesRef.ano;
          if (dia > ult) { dia -= ult; mes++; if (mes > 12) { mes = 1; ano++; } }
          const t = b.t + (vari.get(b) || 0);
          if (vari.has(b) && opts.registro) opts.registro.push({ cod: e.codigo, nome: e.nome || (espelho[e.codigo] || {}).nome || '', dia: d.num, informado: M.fmt(b.t), enviado: M.fmt(t) });
          linhas.add(M.pis11(pis) + dd(dia) + dd(mes) + ano + M.fmt(t).replace(':', ''));
        }
      }
    }
    return [...linhas];
  }

  const api = { processar, linhasAFDT };
  if (node) module.exports = api; else root.Fluxo = api;
})(typeof window !== 'undefined' ? window : globalThis);
