// Envia as notificações do HOAX BOARD. Roda sozinho no GitHub a cada 30 minutos (.github/workflows/notificacoes.yml).
// Lê membros/{email}.push (que o app escreve) e guarda o que já mandou em sistema/notif_{email}.
// Precisa do segredo FIREBASE_SERVICE_ACCOUNT no GitHub (a chave da conta de serviço do Firebase).
import admin from 'firebase-admin';

// Lê a chave mesmo se ela foi colada com o começo ou o fim cortados (só precisa destes 3 campos).
function chave(txt = '') {
  try { return JSON.parse(txt); } catch (e) {}
  const campo = n => (txt.match(new RegExp(`"?${n}"?\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`)) || [])[1];
  const k = { project_id: campo('project_id'), client_email: campo('client_email'), private_key: (campo('private_key') || '').replace(/\\n/g, '\n') };
  if (!k.project_id || !k.client_email || !k.private_key.includes('PRIVATE KEY')) {
    console.error('A chave FIREBASE_SERVICE_ACCOUNT está incompleta. Cole o arquivo .json inteiro, do { até o }.');
    process.exit(1);
  }
  return k;
}
admin.initializeApp({ credential: admin.credential.cert(chave(process.env.FIREBASE_SERVICE_ACCOUNT)) });
const db = admin.firestore();
const agora = Date.now();

// Data e hora de cada pessoa (o app manda o fuso; Brasil = 180 minutos atrás do UTC).
function local(tz) {
  const d = new Date(agora - (tz ?? 180) * 60e3);
  return { dia: d.toISOString().slice(0, 10), hora: d.getUTCHours() };
}
const mais1 = dia => new Date(Date.parse(dia) + 864e5).toISOString().slice(0, 10);
const primeiro = n => String(n || '').trim().split(/[\s@]/)[0] || 'Alguém';
const brl = v => (Number(v) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const lista = (itens, max = 3) => itens.slice(0, max).map(d => d.titulo || d.descricao).join(', ') + (itens.length > max ? ` e mais ${itens.length - max}` : '');
const docs = async ref => (await ref.get()).docs.map(d => ({ ...d.data(), id: d.id }));

const membros = await docs(db.collection('membros'));
const comPush = membros.filter(m => (m.push?.tokens || []).length);
if (!comPush.length) { console.log('Ninguém com notificações ativadas.'); process.exit(0); }

const demandas = await docs(db.collection('demandas'));
const comentarios = await docs(db.collection('comentarios'));
const lancamentos = await docs(db.collection('lancamentos'));
const clientes = await docs(db.collection('clientes'));

// Dia do mês em que cai uma parte do valor fixo (dia 31 vira o último dia em meses curtos).
const diaNoMes = (mes, dia) => { const [y, m] = mes.split('-').map(Number); const ult = new Date(Date.UTC(y, m, 0)).getUTCDate(); return `${mes}-${String(Math.min(Math.max(1, dia), ult)).padStart(2, '0')}`; };
// O que vence hoje para receber: lançamentos "a receber" de hoje, mais as partes do valor fixo
// que o app ainda não criou (ninguém abriu o app desde a virada do mês).
function receberHoje(lancs, clis, dia) {
  const nomeCli = id => clis.find(c => c.id === id)?.nome || '';
  const itens = lancs.filter(l => l.tipo === 'entrada' && l.status === 'pendente' && l.vencimento === dia)
    .map(l => ({ nome: nomeCli(l.cliente) || l.descricao || 'um cliente', valor: Number(l.valor) || 0, parte: l.fixoCli && l.fixoParte != null && clis.find(c => c.id === l.fixoCli)?.fixoParcelas?.length > 1 ? l.fixoParte + 1 : 0 }));
  const mes = dia.slice(0, 7);
  for (const c of clis) {
    const p = c.fixoParcelas || [];
    if (!(Number(c.fixoValor) > 0) || (c.status || 'ativo') !== 'ativo' || (c.fixoAte || '') >= mes) continue;
    p.forEach((x, i) => { if (diaNoMes(mes, x.dia) === dia && !lancs.some(l => l.id === `fx-${c.id}-${mes}-${i}`)) itens.push({ nome: c.nome, valor: Number(x.valor) || 0, parte: p.length > 1 ? i + 1 : 0 }); });
  }
  return itens;
}
const textoReceber = itens => {
  const um = x => `${x.nome}${x.parte ? ` (${x.parte}ª parte)` : ''}`;
  if (itens.length === 1) return `Hoje é dia de receber de ${um(itens[0])}: ${brl(itens[0].valor)}.`;
  const nomes = itens.slice(0, 3).map(x => `${um(x)} ${brl(x.valor)}`);
  return `Hoje é dia de receber de ${nomes.join(', ')}${itens.length > 3 ? ` e mais ${itens.length - 3}` : ''}.`;
};
const nomeDe = email => primeiro(membros.find(m => m.id === email)?.nome || email);

// Dias sem mexer. Em revisão conta desde que entrou na etapa (é o cliente que está demorando);
// em andamento, qualquer edição ou tempo de cronômetro zera a conta.
const DIAS_PARADA = 3;
function diasParada(d) {
  const etapa = (d.etapas || []).at(-1)?.em || 0;
  if (d.status === 'revisao') return Math.floor((agora - (etapa || d.atualizado || agora)) / 864e5);
  const tempos = Object.values(d.tempos || {});
  if (tempos.some(t => !t.fim)) return 0;
  const ult = Math.max(etapa, d.atualizado || 0, ...tempos.map(t => t.fim));
  return ult ? Math.floor((agora - ult) / 864e5) : 0;
}
const FRASES = [
  'Uma demanda de cada vez e o board vai esvaziando.',
  'Feito e entregue vale mais que perfeito e parado.',
  'Comece pela mais chata. O resto do dia fica leve.',
  'Um passo de cada vez também chega lá. Qual é o próximo?',
  'Você já resolveu coisas mais difíceis do que a de hoje.',
  'Comece pelos primeiros cinco minutos. O resto vem mais fácil.',
  'Descansar também faz parte do processo criativo.',
  'Olhe o que você já entregou neste mês. Tem muita coisa boa aí.',
  'Seu trabalho faz a marca de alguém crescer. Capriche e siga.',
  'Pouco todo dia vale mais do que tudo em uma madrugada.',
  'Travou? Levante, beba água e volte com outro olhar.',
  'O dia ainda tem tempo para uma boa entrega.',
  'Encerrar na hora certa hoje é começar bem amanhã.',
  'Ideia boa aparece trabalhando. Abra o arquivo e comece.',
  'Escolha a tarefa que mais alivia o resto e vá nela.',
];

let enviadas = 0;
for (const m of comPush) {
  const email = m.id, L = local(m.push.tz);
  if (L.hora < 7 || L.hora >= 22) continue; // não incomoda de madrugada
  const prefs = { prazos: true, financeiro: true, equipe: true, paradas: true, frase: true, ...(m.push.prefs || {}) };
  const ref = db.collection('sistema').doc('notif_' + email);
  const s = (await ref.get()).data() || {};
  if (!s.visto) s.visto = agora; // primeira vez: não manda o histórico antigo
  const msgs = [];

  // 1. Resumo da manhã (a partir das 8h, uma vez por dia): demandas da Hoax com a pessoa (ou sem ninguém) e os freelas dela.
  if (prefs.prazos && s.dia !== L.dia && L.hora >= 8) {
    s.dia = L.dia;
    const meus = (await docs(db.collection('pessoal').doc(email).collection('demandas'))).map(d => ({ ...d, pes: true }));
    const abertas = [...demandas.filter(d => !(d.resp || []).length || (d.resp || []).includes(email)), ...meus]
      .filter(d => d.status !== 'entregue' && d.prazo);
    const atrasadas = abertas.filter(d => d.prazo < L.dia), hoje = abertas.filter(d => d.prazo === L.dia), amanha = abertas.filter(d => d.prazo === mais1(L.dia));
    const partes = [];
    if (hoje.length) partes.push(`Hoje: ${lista(hoje)}.`);
    if (amanha.length) partes.push(`Amanhã: ${lista(amanha)}.`);
    if (atrasadas.length) partes.push(`${atrasadas.length === 1 ? '1 atrasada' : atrasadas.length + ' atrasadas'}: ${lista(atrasadas, 2)}.`);
    if (partes.length) msgs.push({ body: `Bom dia, ${primeiro(m.nome)}! ${partes.join(' ')}`, tag: 'prazos' });
  }

  // 2. Financeiro (a partir das 9h, uma vez por dia, só admins): pagamentos vencendo hoje ou vencidos.
  if (prefs.financeiro && m.papel === 'admin' && s.diaFin !== L.dia && L.hora >= 9) {
    s.diaFin = L.dia;
    const pes = db.collection('pessoal').doc(email);
    const meus = await docs(pes.collection('lancamentos'));
    const meusCli = await docs(pes.collection('clientes'));
    // 2a. "Hoje é dia de receber de tal cliente" (Hoax e Pessoal, cada um com seus clientes).
    const rec = [...receberHoje(lancamentos, clientes, L.dia), ...receberHoje(meus, meusCli, L.dia)];
    if (rec.length) msgs.push({ body: textoReceber(rec), tag: 'receber' });
    // 2b. Pagamento atrasado: quem está devendo, quanto e há quantos dias.
    const devendo = [...lancamentos.map(l => ({ l, clis: clientes })), ...meus.map(l => ({ l, clis: meusCli }))]
      .filter(({ l }) => l.tipo === 'entrada' && l.status === 'pendente' && l.vencimento && l.vencimento < L.dia)
      .sort((a, b) => a.l.vencimento.localeCompare(b.l.vencimento));
    if (devendo.length) {
      const um = ({ l, clis }) => { const n = Math.round((Date.parse(L.dia) - Date.parse(l.vencimento)) / 864e5);
        return `${clis.find(c => c.id === l.cliente)?.nome || l.descricao || 'um cliente'}, ${brl(l.valor)}, há ${n} ${n === 1 ? 'dia' : 'dias'}`; };
      msgs.push({ body: `Pagamento atrasado: ${devendo.slice(0, 3).map(um).join('; ')}${devendo.length > 3 ? ` e mais ${devendo.length - 3}` : ''}.`, tag: 'atrasado' });
    }
    // 2c. Contas a pagar: as de hoje e as vencidas.
    const pend = [...lancamentos, ...meus].filter(l => l.status === 'pendente' && l.vencimento && l.vencimento <= L.dia && l.tipo !== 'entrada');
    const vencidos = pend.filter(l => l.vencimento < L.dia), hoje = pend.filter(l => l.vencimento === L.dia);
    const pagar = pend.reduce((a, l) => a + Number(l.valor || 0), 0);
    if (pend.length) {
      const t = [];
      if (hoje.length) t.push(`${hoje.length === 1 ? '1 conta vence' : hoje.length + ' contas vencem'} hoje`);
      if (vencidos.length) t.push(`${vencidos.length === 1 ? '1 vencido' : vencidos.length + ' vencidos'}`);
      msgs.push({ body: `${t.join(' e ')}: ${brl(pagar)} a pagar.`, tag: 'financeiro' });
    }
  }

  // 3. Equipe (a cada execução): comentários do outro sócio e demandas novas que ele colocou para a pessoa.
  if (prefs.equipe) {
    const desde = s.visto;
    const minhas = new Set(demandas.filter(d => (d.resp || []).includes(email) || d.por === email).map(d => d.id));
    const novosCom = comentarios.filter(c => (c.criado || 0) > desde && c.por !== email && minhas.has(c.demanda));
    for (const c of novosCom.slice(0, 2)) {
      const d = demandas.find(x => x.id === c.demanda);
      msgs.push({ body: `${nomeDe(c.por)} comentou em "${d?.titulo || 'uma demanda'}": ${String(c.texto).slice(0, 120)}`, tag: 'com-' + c.demanda });
    }
    const novas = demandas.filter(d => (d.criado || 0) > desde && d.por && d.por !== email && (d.resp || []).includes(email));
    if (novas.length) msgs.push({ body: `${nomeDe(novas[0].por)} colocou ${novas.length === 1 ? `"${novas[0].titulo}"` : novas.length + ' demandas novas'} com você.`, tag: 'novas' });
  }
  s.visto = agora;

  // 4. Demanda parada (a partir das 10h, uma vez por dia). Avisa com 3 dias parada e repete a cada 3, para não cansar.
  if (prefs.paradas && s.diaPar !== L.dia && L.hora >= 10) {
    s.diaPar = L.dia;
    const meus = await docs(db.collection('pessoal').doc(email).collection('demandas'));
    const par = [...demandas.filter(d => !(d.resp || []).length || (d.resp || []).includes(email)), ...meus]
      .filter(d => d.status === 'andamento' || d.status === 'revisao').map(d => ({ d, n: diasParada(d) }))
      .filter(x => x.n >= DIAS_PARADA && x.n % DIAS_PARADA === 0).sort((a, b) => b.n - a.n);
    if (par.length === 1) {
      const { d, n } = par[0];
      msgs.push({ body: `"${d.titulo}" está ${d.status === 'revisao' ? 'em revisão' : 'parada'} há ${n} dias. ${d.status === 'revisao' ? 'Vale lembrar o cliente.' : 'O que falta para andar?'}`, tag: 'paradas' });
    } else if (par.length) msgs.push({ body: `${par.length} demandas paradas: ${lista(par.map(x => ({ titulo: `${x.d.titulo} (${x.n} dias)` })))}.`, tag: 'paradas' });
  }

  // 5. Frase de motivação (a partir das 8h, uma vez por dia).
  if (prefs.frase && s.diaFrase !== L.dia && L.hora >= 8) {
    s.diaFrase = L.dia;
    const oi = L.hora < 12 && !msgs.some(x => x.tag === 'prazos') ? 'Bom dia! ' : '';
    msgs.push({ body: oi + FRASES[Math.floor(Date.parse(L.dia) / 864e5) % FRASES.length], tag: 'frase' });
  }

  let tokens = m.push.tokens;
  for (const msg of msgs.slice(0, 7)) {
    const r = await admin.messaging().sendEachForMulticast({
      tokens,
      data: { title: 'HOAX BOARD', body: msg.body, tag: msg.tag, url: './' },
      webpush: { headers: { Urgency: 'high', TTL: String(6 * 3600) } },
    });
    const mortos = tokens.filter((t, i) => ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token', 'messaging/invalid-argument'].includes(r.responses[i].error?.code));
    if (mortos.length) {
      await db.collection('membros').doc(email).update({ 'push.tokens': admin.firestore.FieldValue.arrayRemove(...mortos) });
      tokens = tokens.filter(t => !mortos.includes(t));
    }
    enviadas += r.successCount;
    if (!tokens.length) break;
  }
  await ref.set(s);
}
console.log(`${comPush.length} pessoas com notificações, ${enviadas} enviadas.`);
