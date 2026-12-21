# TT GG Transmissão

Sala de transmissão de tela no navegador (WebRTC + Socket.IO).

## Rodar localmente

```bash
npm install
npm start
```

Abra **http://localhost:3000**.

## Para usar com amigos

- **Mesmo PC:** `http://localhost:3000` funciona direto.
- **Rede local / internet:** use HTTPS (tunnel como cloudflared/ngrok).

## O que o app faz

- **Transmissão de tela (vídeo)** via WebRTC (getDisplayMedia).
- **Sala por código/link**: criar sala, entrar por código ou link.
- **Controles**: compartilhar/parar tela, silenciar áudio recebido, sair.
- **Moderação (dono)**: expulsar, silenciar, ensurdecer, parar transmissão.
- **Chat de texto** da sala.

## Estrutura

```
server.js          # Express + Socket.IO, API REST, sinalização WebRTC
public/
  room.js          # cliente WebRTC (transmissão de tela)
```
