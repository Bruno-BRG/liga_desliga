# liga_desliga

Liga e desliga o PC de longe: um ESP32 com relé ligado nos pinos **PWR_SW** da placa-mãe,
e um painel web com login em `computador.brunorocha.dev.br`.

```
navegador ──login──> servidor (Coolify/VPS) <──HTTPS a cada 2 s── ESP32 ──relé──> PWR_SW
```

O ESP não abre porta nenhuma na sua rede: ele só consulta o servidor.

## Servidor (`server/`)

Node 22, sem dependências. Variáveis de ambiente:

| Variável | O que é |
|---|---|
| `ADMIN_USER` | usuário do login (padrão `admin`) |
| `ADMIN_PASSWORD` | senha do login |
| `SESSION_SECRET` | segredo aleatório (32+ caracteres) para assinar a sessão |
| `DEVICE_TOKEN` | token que o ESP manda; igual ao `DEVICE_TOKEN` do `segredos.h` |

Também podem vir de um arquivo `CHAVE=valor` em `/config/segredos.env` (ou `SECRETS_FILE`).

No Coolify: build pack **Dockerfile**, base directory `/server`, porta `3000`,
com o diretório do host `/data/liga_desliga` montado em `/config`.

Teste local:

```bash
cd server
ADMIN_PASSWORD=troque123 SESSION_SECRET=$(openssl rand -hex 32) DEVICE_TOKEN=$(openssl rand -hex 24) node server.js
```

## Firmware (`firmware/pc_power/`)

1. Copie `segredos.exemplo.h` para `segredos.h` e preencha Wi-Fi (2,4 GHz), URL e token.
2. Placa **ESP32 Dev Module**; grave com Arduino IDE ou `arduino-cli`.

Ligação: `VIN → VCC do relé`, `GND → GND`, `GPIO 26 → IN1`; relé 1 `COM`/`NO` → pinos `PWR_SW`.

- Pulso de 300 ms = apertar o botão (liga, ou pede desligamento normal).
- "Forçar" = segura 6 s (desligamento forçado).
