'use strict';

const ESTILO = `
  :root{--fundo:#0f1115;--cartao:#181b22;--borda:#262a33;--texto:#e8eaf0;--suave:#8a90a0;
        --verde:#22c55e;--verde-esc:#15803d;--vermelho:#f87171;--amarelo:#facc15}
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
       background:var(--fundo);color:var(--texto);font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:24px}
  .cartao{width:100%;max-width:380px;background:var(--cartao);border:1px solid var(--borda);border-radius:16px;padding:28px}
  h1{margin:0 0 4px;font-size:1.3rem}
  .sub{margin:0 0 24px;color:var(--suave);font-size:.9rem}
  label{display:block;font-size:.85rem;color:var(--suave);margin:0 0 6px}
  input{width:100%;padding:12px;border-radius:10px;border:1px solid var(--borda);background:var(--fundo);
        color:var(--texto);font-size:1rem;margin-bottom:16px}
  input:focus{outline:2px solid var(--verde);border-color:transparent}
  button{width:100%;padding:14px;border:0;border-radius:10px;font-size:1rem;font-weight:600;cursor:pointer}
  button:disabled{opacity:.5;cursor:default}
  .primario{background:var(--verde);color:#04130a}
  .primario:hover:not(:disabled){background:var(--verde-esc);color:#fff}
  .erro{background:#3b1414;color:var(--vermelho);padding:10px 12px;border-radius:10px;font-size:.9rem;margin-bottom:16px}
`;

const MENSAGENS_ERRO = {
  '1': 'Usuário ou senha incorretos.',
  bloqueado: 'Muitas tentativas. Tente de novo em 15 minutos.',
};

function PAGINA_LOGIN(erro) {
  const msg = MENSAGENS_ERRO[erro];
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>Entrar · Computador</title><style>${ESTILO}</style></head><body>
<form class="cartao" method="post" action="/login">
  <h1>Computador</h1>
  <p class="sub">Entre para ligar ou desligar o PC.</p>
  ${msg ? `<div class="erro" role="alert">${msg}</div>` : ''}
  <label for="usuario">Usuário</label>
  <input id="usuario" name="usuario" autocomplete="username" required autofocus>
  <label for="senha">Senha</label>
  <input id="senha" name="senha" type="password" autocomplete="current-password" required>
  <button class="primario" type="submit">Entrar</button>
</form></body></html>`;
}

const PAGINA_PAINEL = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>Computador</title><style>${ESTILO}
  .topo{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:24px}
  .sair{width:auto;padding:6px 12px;background:transparent;color:var(--suave);border:1px solid var(--borda);font-weight:400;font-size:.85rem}
  .sair:hover{color:var(--texto)}
  .status{display:flex;align-items:center;gap:8px;font-size:.9rem;color:var(--suave)}
  .ponto{width:10px;height:10px;border-radius:50%;background:var(--suave)}
  .ponto.on{background:var(--verde);box-shadow:0 0 8px var(--verde)}
  .ponto.off{background:var(--vermelho)}
  .power{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;
         width:160px;height:160px;margin:8px auto 20px;border-radius:50%;font-size:1rem}
  .power svg{width:48px;height:48px}
  .forcar{background:transparent;color:var(--vermelho);border:1px solid #4a1f1f;font-weight:500;font-size:.9rem;padding:10px}
  .forcar:hover:not(:disabled){background:#2a1212}
  #msg{min-height:1.5em;text-align:center;font-size:.9rem;color:var(--suave);margin:12px 0 0}
  h2{font-size:.8rem;text-transform:uppercase;letter-spacing:.06em;color:var(--suave);margin:24px 0 8px}
  ul{list-style:none;margin:0;padding:0;font-size:.85rem;max-height:180px;overflow:auto}
  li{display:flex;gap:10px;padding:4px 0;border-bottom:1px solid var(--borda)}
  li time{color:var(--suave);flex:none}
</style></head><body>
<main class="cartao">
  <div class="topo">
    <div>
      <h1>Computador</h1>
      <div class="status"><span id="ponto" class="ponto"></span><span id="status">Verificando ESP...</span></div>
    </div>
    <form method="post" action="/logout"><button class="sair" type="submit">Sair</button></form>
  </div>

  <button id="power" class="primario power" aria-label="Apertar o botão power">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true">
      <path d="M12 3v9"/><path d="M6.3 6.3a8 8 0 1 0 11.4 0"/></svg>
    Ligar / Desligar
  </button>
  <button id="forcar" class="forcar">Forçar desligamento (segura 6 s)</button>
  <p id="msg" role="status"></p>

  <h2>Histórico</h2>
  <ul id="historico"><li>—</li></ul>
</main>
<script>
const $ = (id) => document.getElementById(id);
let pendente = false;

function hora(ms){ return new Date(ms).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit',second:'2-digit'}); }

async function atualizar(){
  try{
    const r = await fetch('/api/estado');
    if (r.status === 401) { location.href = '/login'; return; }
    const e = await r.json();
    $('ponto').className = 'ponto ' + (e.espOnline ? 'on' : 'off');
    $('status').textContent = e.espOnline
      ? 'ESP online' + (e.espInfo && e.espInfo.rssi ? ' · sinal ' + e.espInfo.rssi + ' dBm' : '')
      : (e.espVistoEm ? 'ESP offline desde ' + hora(e.espVistoEm) : 'ESP nunca conectou');
    const antes = pendente;
    pendente = !!e.pendente;
    $('power').disabled = $('forcar').disabled = pendente;
    if (pendente) $('msg').textContent = 'Esperando o ESP executar...';
    else if (antes) $('msg').textContent = 'Feito!';
    const ul = $('historico');
    ul.replaceChildren(...(e.historico.length ? e.historico : [{quando:null,texto:'Nada ainda'}]).map(h => {
      const li = document.createElement('li');
      if (h.quando) { const t = document.createElement('time'); t.textContent = hora(h.quando); li.append(t); }
      li.append(document.createTextNode(h.texto));
      return li;
    }));
  }catch{ $('status').textContent = 'Sem conexão com o servidor'; }
}

async function enviar(forcar){
  if (forcar && !confirm('Forçar desligamento? O que não estiver salvo no PC será perdido.')) return;
  $('msg').textContent = 'Enviando...';
  try{
    const r = await fetch('/api/power', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({forcar})});
    const d = await r.json();
    if (r.status === 401) { location.href = '/login'; return; }
    $('msg').textContent = r.ok
      ? (d.espOnline ? 'Comando enviado.' : 'Comando na fila, mas o ESP está offline.')
      : (d.erro || 'Erro');
  }catch{ $('msg').textContent = 'Falha ao enviar.'; }
  atualizar();
}

$('power').onclick = () => enviar(false);
$('forcar').onclick = () => enviar(true);
atualizar();
setInterval(atualizar, 2000);
</script></body></html>`;

module.exports = { PAGINA_LOGIN, PAGINA_PAINEL };
