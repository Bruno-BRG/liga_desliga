// ESP32 que aperta o botão POWER do PC quando o painel web manda.
//
// Ligação: ESP VIN -> relé VCC, GND -> GND, GPIO 26 -> IN1.
//          Relé 1 COM/NO -> pinos PWR_SW do painel da placa-mãe (junto com o botão do gabinete).
//
// O ESP não abre porta nenhuma: ele consulta o servidor por HTTPS a cada 2 s
// (GET /device/poll) e confirma o que executou (POST /device/ack).
// Wi-Fi, endereço do servidor e token ficam em segredos.h (veja segredos.exemplo.h).

#include <WiFi.h>
#include <NetworkClientSecure.h>
#include <HTTPClient.h>
#include "segredos.h"
#include "certs.h"

#define RELE_POWER    26
#define PULSO_CURTO   300    // ms: igual a apertar o botão
#define PULSO_LONGO   6000   // ms: igual a segurar o botão (força desligar)
#define INTERVALO_MS  2000   // de quanto em quanto tempo consulta o servidor

NetworkClientSecure tls;
HTTPClient http;

bool pulsoAtivo = false;
unsigned long pulsoFim = 0;
String ultimoId;              // não executa o mesmo comando duas vezes
String ackPendente;           // id a confirmar (tenta de novo se falhar)
unsigned long proximaConsulta = 0;

// ---------- relé ----------

void releSoltar()  { digitalWrite(RELE_POWER, HIGH); }  // módulo ativo em LOW
void releApertar() { digitalWrite(RELE_POWER, LOW); }

void iniciarPulso(unsigned long ms) {
  Serial.printf("Relé apertado por %lu ms\n", ms);
  releApertar();
  if (ms <= 1000) {           // pulso curto: tempo exato, sem rede no meio
    delay(ms);
    releSoltar();
    Serial.println("Relé solto");
    return;
  }
  pulsoAtivo = true;          // pulso longo: solta no loop()
  pulsoFim = millis() + ms;
}

void atualizarPulso() {
  if (pulsoAtivo && (long)(millis() - pulsoFim) >= 0) {
    releSoltar();
    pulsoAtivo = false;
    Serial.println("Relé solto");
  }
}

// ---------- servidor ----------

// Extrai "chave":"valor" de um JSON pequeno e conhecido.
String campo(const String &json, const char *chave) {
  String marca = String("\"") + chave + "\":\"";
  int i = json.indexOf(marca);
  if (i < 0) return "";
  i += marca.length();
  int f = json.indexOf('"', i);
  return f < 0 ? "" : json.substring(i, f);
}

int requisicao(const char *metodo, const String &caminho, String *resposta) {
  if (!http.begin(tls, String(SERVIDOR_URL) + caminho)) return -1;
  http.setReuse(true);  // mantém a conexão TLS aberta entre consultas
  http.setTimeout(8000);
  http.addHeader("Authorization", String("Bearer ") + DEVICE_TOKEN);
  int codigo = strcmp(metodo, "POST") == 0 ? http.POST("") : http.GET();
  if (resposta && codigo > 0) *resposta = http.getString();
  else if (codigo > 0) http.getString();  // esvazia pra reaproveitar a conexão
  http.end();
  return codigo;
}

void enviarAck() {
  if (ackPendente.isEmpty()) return;
  int c = requisicao("POST", "/device/ack?id=" + ackPendente, nullptr);
  if (c == 200) ackPendente = "";
  else Serial.printf("Falha no ack (%d), tento de novo\n", c);
}

void consultar() {
  String corpo;
  String caminho = "/device/poll?rssi=" + String(WiFi.RSSI()) + "&uptime=" + String(millis() / 1000);
  int c = requisicao("GET", caminho, &corpo);
  if (c != 200) {
    Serial.printf("Servidor respondeu %d\n", c);
    return;
  }
  String id = campo(corpo, "id");
  if (id.isEmpty()) return;               // nada pra fazer
  if (id != ultimoId && !pulsoAtivo) {
    String tipo = campo(corpo, "tipo");
    Serial.printf("Comando %s (%s)\n", tipo.c_str(), id.c_str());
    iniciarPulso(tipo == "forcar" ? PULSO_LONGO : PULSO_CURTO);
    ultimoId = id;
  }
  if (id == ultimoId) ackPendente = id;   // confirma (ou reconfirma) o que já executou
}

// ---------- Wi-Fi ----------

void conectarWiFi() {
  WiFi.mode(WIFI_STA);
  WiFi.setHostname("pc-power");
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_SENHA);
  Serial.print("Conectando ao Wi-Fi");
  unsigned long inicio = millis();
  while (WiFi.status() != WL_CONNECTED) {
    delay(500);
    Serial.print(".");
    if (millis() - inicio > 30000) { Serial.println("\nSem Wi-Fi, reiniciando"); ESP.restart(); }
  }
  Serial.printf("\nConectado! IP: %s\n", WiFi.localIP().toString().c_str());
}

void setup() {
  // Relé solto ANTES de virar saída, pra não apertar o botão no boot.
  releSoltar();
  pinMode(RELE_POWER, OUTPUT);
  releSoltar();

  Serial.begin(115200);
  delay(200);
  Serial.println("\nPC Power iniciando");

  tls.setCACert(CERTS_RAIZ);
  conectarWiFi();
  configTime(0, 0, "pool.ntp.org", "time.google.com");  // TLS precisa da hora certa
}

void loop() {
  atualizarPulso();

  static unsigned long semWiFiDesde = 0;
  if (WiFi.status() != WL_CONNECTED) {
    if (!semWiFiDesde) semWiFiDesde = millis();
    if (!pulsoAtivo && millis() - semWiFiDesde > 60000) ESP.restart();
    delay(50);
    return;
  }
  semWiFiDesde = 0;

  if ((long)(millis() - proximaConsulta) >= 0) {
    proximaConsulta = millis() + INTERVALO_MS;
    consultar();
    enviarAck();
  }
  delay(20);
}
