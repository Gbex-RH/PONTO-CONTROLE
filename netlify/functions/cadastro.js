// Função da Netlify: entrega o cadastro de funcionários SÓ depois do login, filtrado pelo perfil e pela abrangência do usuário.
// PONTO-001 (08/12/2026). Este arquivo é público (repo PONTO-CONTROLE): NÃO contém dados nem segredos.
// Segredos ficam nas variáveis da Netlify: FIREBASE_API_KEY, FIREBASE_URL, CADASTRO_EMAIL, CADASTRO_SENHA, ALLOWED_ORIGINS (opcional).
// Fluxo: Authorization: Bearer <idToken do Firebase Auth do usuário> → valida o token (accounts:lookup) → descobre o CPF pelo e-mail técnico →
// entra com a conta dedicada somente-leitura → lê /usuarios/{cpf}, /base_funcionarios e /funcionarios → aplica a mesma regra do app (regraAcessoVe).
'use strict';

const CAMPOS_BASE = ['codigo', 'nome', 'empresa', 'filial', 'setor', 'cargo', 'admissao', 'pis', 'excluido'];   // lista permitida: nada além disso sai daqui
const CAMPOS_AJUSTE = ['ativo', 'nome', 'empresa', 'filial', 'setor', 'cargo', 'pis', 'admissao', 'atualizado_por', 'atualizado_em'];
const DOMINIO_LOGIN = '@gbex-ponto.firebaseapp.com';
const ORIGENS_PADRAO = ['https://ponto-rh.netlify.app', 'http://localhost:8099', 'http://localhost:8000', 'http://127.0.0.1:8099'];

// ── mesma regra do app (ponto_controle: regraAcessoVe / usuarioDoBanco). Mantida idêntica; testada em teste_cadastro.js ──
function usuarioDoBanco(r) {
  if (!r) return null;
  const u = { ...r };
  u.filiais = r.admin ? null : (r.filiais || []);
  u.setores = r.setores || [];
  if (!r.bloqueados) delete u.bloqueados;
  if (!r.permitidos || !r.permitidos.length) delete u.permitidos;
  if (r.perfil !== 'empregado') delete u.perfil;
  return u;
}
function regraAcessoVe(u, codigo, filialConhecida, setorConhecido) {
  if (!u.filiais) return true;   // admin vê tudo
  if ((u.bloqueados || []).includes(codigo)) return false;
  if ((u.extras || []).includes(codigo)) return true;
  if (u.permitidos && u.permitidos.length) return u.permitidos.includes(codigo);
  if (!filialConhecida) return false;
  const nf = s => (s || '').toUpperCase().replace('FILIAL - ', '').trim();
  if (!u.filiais.some(f => nf(f) === nf(filialConhecida))) return false;
  if (u.setores && u.setores.length > 0) return u.setores.includes(setorConhecido);
  return true;
}
// funcionário "efetivo" = base + ajustes do app (mesmos campos e a mesma regra de aplicarFuncionarioBanco: só vale campo preenchido)
function efetivo(cod, base, ajuste) {
  const e = { codigo: cod, empresa: String(cod).startsWith('GBLOG_') ? 'GBLOG' : 'GBEX', ...(base || {}) };
  if (ajuste) ['nome', 'empresa', 'filial', 'setor', 'cargo', 'pis', 'admissao'].forEach(c => { if (ajuste[c]) e[c] = ajuste[c]; });
  return e;
}
function filtrar(u, base, ajustes) {
  const codigos = new Set([...Object.keys(base || {}), ...Object.keys(ajustes || {})]);
  const outBase = {}, outAj = {};
  for (const cod of codigos) {
    const b = (base || {})[cod], a = (ajustes || {})[cod], e = efetivo(cod, b, a);
    if (!regraAcessoVe(u, cod, e.filial, e.setor)) continue;
    if (b && typeof b === 'object') { const o = {}; CAMPOS_BASE.forEach(c => { if (b[c] !== undefined && b[c] !== null) o[c] = b[c]; }); outBase[cod] = o; }
    if (a && typeof a === 'object') { const o = {}; CAMPOS_AJUSTE.forEach(c => { if (a[c] !== undefined && a[c] !== null) o[c] = a[c]; }); outAj[cod] = o; }
  }
  return { base: outBase, ajustes: outAj };
}

// ── acesso ao Firebase (injetável para teste) ──
let _tokenConta = null;   // { idToken, expira } da conta dedicada (cache na instância da função)
async function jsonOuErro(res) { let j = null; try { j = await res.json(); } catch (_) { /* resposta sem JSON */ } return j; }
function criarAcesso(env, f) {
  const api = env.FIREBASE_API_KEY, url = String(env.FIREBASE_URL || '').replace(/\/+$/, '');
  return {
    async validarToken(idToken) {   // devolve o e-mail do dono do token ou null
      const r = await f('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + encodeURIComponent(api), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }) });
      if (!r.ok) return null;
      const j = await jsonOuErro(r); const us = j && j.users && j.users[0];
      return us && us.email ? String(us.email).toLowerCase() : null;
    },
    async tokenConta() {
      if (_tokenConta && Date.now() < _tokenConta.expira - 120000) return _tokenConta.idToken;
      const r = await f('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' + encodeURIComponent(api), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: env.CADASTRO_EMAIL, password: env.CADASTRO_SENHA, returnSecureToken: true }) });
      const j = r.ok ? await jsonOuErro(r) : null;
      if (!j || !j.idToken) throw new Error('conta-da-funcao');
      _tokenConta = { idToken: j.idToken, expira: Date.now() + (Number(j.expiresIn) || 3600) * 1000 };
      return _tokenConta.idToken;
    },
    async ler(caminho) {
      const tok = await this.tokenConta();
      const r = await f(url + '/' + caminho + '.json?auth=' + encodeURIComponent(tok));
      if (!r.ok) throw new Error('firebase-' + r.status);
      return await r.json();
    }
  };
}

function cabecalhos(origem, env) {
  const permitidas = (env.ALLOWED_ORIGINS ? String(env.ALLOWED_ORIGINS).split(',').map(s => s.trim()) : ORIGENS_PADRAO);
  const h = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Vary': 'Origin' };
  if (origem && permitidas.includes(origem)) { h['Access-Control-Allow-Origin'] = origem; h['Access-Control-Allow-Headers'] = 'Authorization, Content-Type'; h['Access-Control-Allow-Methods'] = 'POST, OPTIONS'; }
  return h;
}
const resp = (status, corpo, h) => ({ statusCode: status, headers: h, body: JSON.stringify(corpo) });

// núcleo testável: recebe o evento e as dependências
async function tratar(event, env, f) {
  const origem = (event.headers && (event.headers.origin || event.headers.Origin)) || '';
  const h = cabecalhos(origem, env);
  if ((event.httpMethod || '').toUpperCase() === 'OPTIONS') return { statusCode: 204, headers: h, body: '' };
  if ((event.httpMethod || '').toUpperCase() !== 'POST') return resp(405, { ok: false, erro: 'metodo' }, h);
  if (!env.FIREBASE_API_KEY || !env.FIREBASE_URL || !env.CADASTRO_EMAIL || !env.CADASTRO_SENHA) return resp(500, { ok: false, erro: 'configuracao' }, h);
  const auth = (event.headers && (event.headers.authorization || event.headers.Authorization)) || '';
  const m = /^Bearer\s+(\S+)$/.exec(auth);
  if (!m) return resp(401, { ok: false, erro: 'sem-token' }, h);
  const acesso = criarAcesso(env, f);
  try {
    const email = await acesso.validarToken(m[1]);
    if (!email) return resp(401, { ok: false, erro: 'token-invalido' }, h);
    if (!email.endsWith(DOMINIO_LOGIN)) return resp(403, { ok: false, erro: 'conta-nao-autorizada' }, h);
    const cpf = email.slice(0, -DOMINIO_LOGIN.length);
    if (!/^\d{11}$/.test(cpf)) return resp(403, { ok: false, erro: 'conta-nao-autorizada' }, h);
    const reg = await acesso.ler('usuarios/' + cpf);
    if (!reg || typeof reg !== 'object') return resp(403, { ok: false, erro: 'sem-cadastro' }, h);
    if (reg.ativo === false) return resp(403, { ok: false, erro: 'usuario-inativo' }, h);
    if (reg.perfil === 'empregado') return resp(403, { ok: false, erro: 'perfil-sem-acesso' }, h);
    const u = usuarioDoBanco(reg);
    const [base, ajustes] = await Promise.all([acesso.ler('base_funcionarios'), acesso.ler('funcionarios')]);
    if (!base || typeof base !== 'object' || !Object.keys(base).length) return resp(502, { ok: false, erro: 'base-vazia' }, h);   // base vazia nunca vira "sucesso"
    const r = filtrar(u, base, ajustes && typeof ajustes === 'object' ? ajustes : {});
    return resp(200, { ok: true, versao: 1, admin: !u.filiais, total: Object.keys(r.base).length, totalAjustes: Object.keys(r.ajustes).length, base: r.base, ajustes: r.ajustes }, h);
  } catch (e) {
    _tokenConta = null;
    return resp(502, { ok: false, erro: 'falha-ao-consultar' }, h);   // sem detalhes na resposta e sem dados no log
  }
}

exports.handler = async (event) => tratar(event, process.env, fetch);
exports._interno = { tratar, filtrar, regraAcessoVe, usuarioDoBanco, efetivo, CAMPOS_BASE, _limparCache: () => { _tokenConta = null; } };
