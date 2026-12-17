// Liga/desliga o PC: painel web com login + fila de comandos para o ESP32.
// Sem dependências: só Node >= 20.
//
// Variáveis de ambiente:
//   ADMIN_USER        usuário do login            (padrão: admin)
//   ADMIN_PASSWORD    senha do login              (obrigatória)
//   SESSION_SECRET    segredo para assinar cookie (obrigatória, 32+ caracteres)
//   DEVICE_TOKEN      token que o ESP32 usa       (obrigatória)
//   PORT              porta HTTP                  (padrão: 3000)

'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { PAGINA_LOGIN, PAGINA_PAINEL } = require('./paginas');

// Segredos também podem vir de um arquivo CHAVE=valor (ex.: montado do host da VPS).
// Variáveis de ambiente já definidas têm prioridade.
const ARQUIVO_SEGREDOS = process.env.SECRETS_FILE || '/config/segredos.env';
if (fs.existsSync(ARQUIVO_SEGREDOS)) {
  for (const linha of fs.readFileSync(ARQUIVO_SEGREDOS, 'utf8').split(/\r?\n/)) {
    const m = linha.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
  console.log(`Segredos lidos de ${ARQUIVO_SEGREDOS}`);
}

const PORT = Number(process.env.PORT || 3000);
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SESSION_SECRET = process.env.SESSION_SECRET || '';
const DEVICE_TOKEN = process.env.DEVICE_TOKEN || '';

for (const [nome, valor, min] of [
  ['ADMIN_PASSWORD', ADMIN_PASSWORD, 8],
  ['SESSION_SECRET', SESSION_SECRET, 32],
  ['DEVICE_TOKEN', DEVICE_TOKEN, 24],
]) {
  if (valor.length < min) {
    console.error(`Defina ${nome} com pelo menos ${min} caracteres.`);
    process.exit(1);
  }
}

const SESSAO_DURACAO_MS = 30 * 24 * 3600 * 1000; // 30 dias
const ESP_ONLINE_MS = 15000;     // sem consulta por 15 s = offline
const COMANDO_EXPIRA_MS = 60000; // comando não pego em 60 s é descartado
const PULSO_INTERVALO_MS = 3000; // evita clique duplo ligar e já desligar

// ---------- estado (em memória: reiniciar o container só limpa o histórico) ----------

const estado = {
  espVistoEm: 0,
  espInfo: null,      // { rssi, uptime_s, ip }
  pendente: null,     // { id, tipo: 'pulso' | 'forcar', criadoEm }
  ultimoComandoEm: 0,
  historico: [],      // { quando, texto }
};

function registrar(texto) {
  estado.historico.unshift({ quando: Date.now(), texto });
  estado.historico.length = Math.min(estado.historico.length, 20);
  console.log(new Date().toISOString(), texto);
}

// ---------- utilidades ----------

function igualSeguro(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function assinar(valor) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(valor).digest('base64url');
}

function criarSessao() {
  const expira = Date.now() + SESSAO_DURACAO_MS;
  const corpo = `${ADMIN_USER}.${expira}`;
  return `${Buffer.from(corpo).toString('base64url')}.${assinar(corpo)}`;
}

function sessaoValida(req) {
  const cookie = lerCookies(req).sessao;
  if (!cookie) return false;
  const [b64, assinatura] = cookie.split('.');
  if (!b64 || !assinatura) return false;
  const corpo = Buffer.from(b64, 'base64url').toString();
  if (!igualSeguro(assinatura, assinar(corpo))) return false;
  const expira = Number(corpo.split('.').pop());
  return Number.isFinite(expira) && expira > Date.now();
}

function lerCookies(req) {
  const out = {};
  for (const parte of (req.headers.cookie || '').split(';')) {
    const i = parte.indexOf('=');
    if (i > 0) out[parte.slice(0, i).trim()] = decodeURIComponent(parte.slice(i + 1).trim());
  }
  return out;
}

function ipCliente(req) {
  return (
    req.headers['cf-connecting-ip'] ||
    (req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    req.socket.remoteAddress
  );
}

function lerCorpo(req, limite = 4096) {
  return new Promise((resolve, reject) => {
    let dados = '';
    req.on('data', (c) => {
      dados += c;
      if (dados.length > limite) { reject(new Error('corpo grande demais')); req.destroy(); }
    });
    req.on('end', () => resolve(dados));
    req.on('error', reject);
  });
}

const CABECALHOS_SEGURANCA = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; form-action 'self'",
};

function enviar(res, status, corpo, tipo = 'text/plain; charset=utf-8', extra = {}) {
  res.writeHead(status, { 'Content-Type': tipo, 'Cache-Control': 'no-store', ...CABECALHOS_SEGURANCA, ...extra });
  res.end(corpo);
}
const json = (res, status, obj) => enviar(res, status, JSON.stringify(obj), 'application/json');
const redirecionar = (res, para, extra = {}) => enviar(res, 303, '', 'text/plain', { Location: para, ...extra });

// Pedidos que mudam estado precisam vir do próprio site (proteção contra CSRF).
function mesmaOrigem(req) {
  const origem = req.headers.origin;
  if (!origem) return false;
  try { return new URL(origem).host === req.headers.host; } catch { return false; }
}

// ---------- limite de tentativas de login ----------

const tentativas = new Map(); // ip -> { falhas, desde }
const MAX_FALHAS = 5;
const JANELA_MS = 15 * 60 * 1000;

function bloqueado(ip) {
  const t = tentativas.get(ip);
  if (!t) return false;
  if (Date.now() - t.desde > JANELA_MS) { tentativas.delete(ip); return false; }
  return t.falhas >= MAX_FALHAS;
}
function falhou(ip) {
  const t = tentativas.get(ip);
  if (!t || Date.now() - t.desde > JANELA_MS) tentativas.set(ip, { falhas: 1, desde: Date.now() });
  else t.falhas++;
}

// ---------- rotas ----------

function espOnline() {
  return Date.now() - estado.espVistoEm < ESP_ONLINE_MS;
}

function limparExpirado() {
  if (estado.pendente && Date.now() - estado.pendente.criadoEm > COMANDO_EXPIRA_MS) {
    registrar('Comando expirou: o ESP não respondeu');
    estado.pendente = null;
  }
}

async function rotear(req, res) {
  const url = new URL(req.url, 'http://x');
  const caminho = url.pathname;
  const metodo = req.method;
  limparExpirado();

  if (caminho === '/healthz') return enviar(res, 200, 'ok');

  // --- ESP32 ---
  if (caminho.startsWith('/device/')) {
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer ') || !igualSeguro(auth.slice(7), DEVICE_TOKEN)) {
      return json(res, 401, { erro: 'token invalido' });
    }
    if (caminho === '/device/poll' && metodo === 'GET') {
      const voltou = !espOnline();
      estado.espVistoEm = Date.now();
      estado.espInfo = {
        rssi: Number(url.searchParams.get('rssi')) || null,
        uptime_s: Number(url.searchParams.get('uptime')) || null,
      };
      if (voltou) registrar('ESP conectado');
      const p = estado.pendente;
      return json(res, 200, p ? { id: p.id, tipo: p.tipo } : {});
    }
    if (caminho === '/device/ack' && metodo === 'POST') {
      const id = url.searchParams.get('id');
      if (estado.pendente && estado.pendente.id === id) {
        registrar(estado.pendente.tipo === 'forcar' ? 'ESP segurou o power por 6 s' : 'ESP apertou o power');
        estado.pendente = null;
      }
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { erro: 'nao encontrado' });
  }

  // --- login ---
  if (caminho === '/login' && metodo === 'GET') {
    if (sessaoValida(req)) return redirecionar(res, '/');
    const erro = url.searchParams.get('erro');
    return enviar(res, 200, PAGINA_LOGIN(erro), 'text/html; charset=utf-8');
  }

  if (caminho === '/login' && metodo === 'POST') {
    const ip = ipCliente(req);
    if (bloqueado(ip)) return redirecionar(res, '/login?erro=bloqueado');
    const form = new URLSearchParams(await lerCorpo(req));
    const ok = igualSeguro(form.get('usuario') || '', ADMIN_USER) &
               igualSeguro(form.get('senha') || '', ADMIN_PASSWORD);
    if (!ok) {
      falhou(ip);
      registrar(`Login falhou (${ip})`);
      return redirecionar(res, '/login?erro=1');
    }
    tentativas.delete(ip);
    registrar(`Login (${ip})`);
    const cookie = `sessao=${criarSessao()}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${SESSAO_DURACAO_MS / 1000}`;
    return redirecionar(res, '/', { 'Set-Cookie': cookie });
  }

  if (caminho === '/logout' && metodo === 'POST') {
    return redirecionar(res, '/login', { 'Set-Cookie': 'sessao=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0' });
  }

  // --- daqui pra baixo, só logado ---
  if (!sessaoValida(req)) {
    if (caminho.startsWith('/api/')) return json(res, 401, { erro: 'faça login' });
    return redirecionar(res, '/login');
  }

  if (caminho === '/' && metodo === 'GET') {
    return enviar(res, 200, PAGINA_PAINEL, 'text/html; charset=utf-8');
  }

  if (caminho === '/api/estado' && metodo === 'GET') {
    return json(res, 200, {
      espOnline: espOnline(),
      espVistoEm: estado.espVistoEm || null,
      espInfo: estado.espInfo,
      pendente: estado.pendente ? estado.pendente.tipo : null,
      historico: estado.historico,
    });
  }

  if (caminho === '/api/power' && metodo === 'POST') {
    if (!mesmaOrigem(req)) return json(res, 403, { erro: 'origem invalida' });
    const corpo = await lerCorpo(req).catch(() => '');
    let forcar = false;
    try { forcar = JSON.parse(corpo || '{}').forcar === true; } catch {}
    if (estado.pendente) return json(res, 409, { erro: 'já tem um comando esperando o ESP' });
    if (Date.now() - estado.ultimoComandoEm < PULSO_INTERVALO_MS) {
      return json(res, 429, { erro: 'aguarde alguns segundos' });
    }
    estado.pendente = { id: crypto.randomUUID(), tipo: forcar ? 'forcar' : 'pulso', criadoEm: Date.now() };
    estado.ultimoComandoEm = Date.now();
    registrar(forcar ? 'Pedido: forçar desligamento' : 'Pedido: apertar power');
    return json(res, 200, { ok: true, espOnline: espOnline() });
  }

  return enviar(res, 404, 'não encontrado');
}

http
  .createServer((req, res) => {
    rotear(req, res).catch((e) => {
      console.error(e);
      if (!res.headersSent) enviar(res, 500, 'erro interno');
    });
  })
  .listen(PORT, () => console.log(`Ouvindo na porta ${PORT}`));
