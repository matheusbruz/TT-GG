# TT GG Transmissão

Sala de transmissão de tela + voz no navegador (WebRTC + Socket.IO).

## Rodar localmente

```bash
npm install
npm start
```

Abra **http://localhost:3000**.

## Para usar com amigos

- **Mesmo PC:** `http://localhost:3000` funciona direto.
- **Rede local / internet:** use HTTPS (tunnel como cloudflared/ngrok) para liberar microfone e captura.

## O que o app faz

- **Transmissão de tela** (WebRTC): compartilha a tela/janela/aba selecionada. O áudio da transmissão vem só da fonte selecionada (sem misturar com o microfone).
- **Microfone separado**: canal de voz independente da transmissão (estilo Meet).
- **Sala por código/link**: criar sala, entrar por código ou link.
- **Controles**: ligar/desligar mic, silenciar áudio recebido (deafen), parar transmissão.
- **Volume individual** por participante (mic) e por transmissão.
- **Moderação (dono)**: expulsar, silenciar, ensurdecer, parar transmissão.
- **Chat** da sala.

## Estrutura

```
server.js          # Express + Socket.IO, API REST, sinalização WebRTC
public/
  room.js          # cliente WebRTC (mic separado + tela)
```
