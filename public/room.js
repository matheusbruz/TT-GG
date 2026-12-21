/* TT GG — sala: sinalização Socket.IO + WebRTC (mic separado + compartilhamento de tela). */

(() => {
  const $ = (id) => document.getElementById(id);

  /* ------------------------------- elementos ------------------------------ */
  const stateLoading = $('stateLoading');
  const stateError = $('stateError');
  const stateRoom = $('stateRoom');
  const errorMessage = $('errorMessage');
  const backHome = $('backHome');

  const roomCodeEl = $('roomCode');
  const statusDot = $('statusDot');
  const statusText = $('statusText');
  const copyLinkBtn = $('copyLinkBtn');
  const copyLinkLabel = $('copyLinkLabel');
  const regenBtn = $('regenBtn');
  const closeRoomBtn = $('closeRoomBtn');
  const leaveBtn = $('leaveBtn');
  const participantCount = $('participantCount');
  const participantList = $('participantList');

  const shareGrid = $('shareGrid');
  const emptyState = $('emptyState');
  const toast = $('toast');

  const micBtn = $('micBtn');
  const micLabel = $('micLabel');
  const deafenBtn = $('deafenBtn');
  const deafenLabel = $('deafenLabel');
  const shareBtn = $('shareBtn');
  const shareLabel = $('shareLabel');
  const leaveCtrlBtn = $('leaveCtrlBtn');

  const nameModal = $('nameModal');
  const nameForm = $('nameForm');
  const nameModalInput = $('nameModalInput');
  const nameModalError = $('nameModalError');
  const nameCancel = $('nameCancel');

  const closeModal = $('closeModal');
  const closeModalCode = $('closeModalCode');
  const closeCancel = $('closeCancel');
  const closeConfirm = $('closeConfirm');

  const regenModal = $('regenModal');
  const regenModalCode = $('regenModalCode');
  const regenCancel = $('regenCancel');
  const regenConfirm = $('regenConfirm');

  const chatBtn = $('chatBtn');
  const chatBadge = $('chatBadge');
  const chatPanel = $('chatPanel');
  const chatClose = $('chatClose');
  const chatMessages = $('chatMessages');
  const chatForm = $('chatForm');
  const chatInput = $('chatInput');

  /* -------------------------------- estado -------------------------------- */
  const code = TTGG.normalizeCode(window.location.pathname.split('/').pop());
  const remoteAudio = new Map(); // `${peerId}:${mic|share}` -> HTMLAudioElement
  const peers = new Map(); // peerId -> peer
  const tiles = new Map(); // participantId -> { el, video }
  const peerVolumes = new Map();
  const shareVolumes = new Map();
  const sharePrevVolumes = new Map();

  let socket = null;
  let self = null;
  let participants = new Map();
  let iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
  let phase = 'loading';

  let localMicStream = null;
  let localShareStream = null;
  let micOn = false;
  let serverMuted = false;
  let deafened = false;
  let isSharing = false;
  let shareBusy = false;
  let micBusy = false;

  let chatUnread = 0;
  const chatLog = [];

  /* -------------------------------- helpers ------------------------------- */

  function setPhase(next) {
    phase = next;
    stateLoading.classList.toggle('hidden', next !== 'loading');
    stateError.classList.toggle('hidden', next !== 'error');
    stateRoom.classList.toggle('hidden', next !== 'ready');
    if (next !== 'need-name') nameModal.classList.add('hidden');
  }

  function showError(message) {
    errorMessage.textContent = message;
    setPhase('error');
  }

  let toastTimer = null;
  function showToast(message, kind = 'error') {
    toast.textContent = message;
    toast.classList.toggle('info', kind === 'info');
    toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.add('hidden'), 4000);
  }

  function isOwner() { return self && self.role === 'OWNER'; }

  function activeShareCount() {
    let n = 0;
    for (const p of participants.values()) if (p.sharing) n++;
    return n;
  }

  function volumeOf(map, id) {
    const v = map.get(id);
    return typeof v === 'number' ? Math.min(1, Math.max(0, v)) : 1;
  }

  function stopTrack(track) {
    if (!track) return;
    try { track.stop(); } catch { /* já parado */ }
  }

  function stopStreamTracks(stream) {
    if (!stream) return;
    for (const track of stream.getTracks()) stopTrack(track);
  }

  /* ----------------------------- WebRTC: peers ---------------------------- */

  function createPeer(peerId) {
    if (peers.has(peerId)) return peers.get(peerId);

    const pc = new RTCPeerConnection({ iceServers });
    const peer = {
      pc,
      polite: self.id < peerId,
      makingOffer: false,
      ignoreOffer: false,
      isSettingRemoteAnswerPending: false,
      pendingCandidates: [],
      shareStream: null,
      micSender: null,
      shareSenders: { video: null, audio: null },
    };
    peers.set(peerId, peer);

    pc.onicecandidate = (event) => {
      if (event.candidate) sendSignal(peerId, { candidate: event.candidate });
    };

    pc.onnegotiationneeded = async () => {
      try {
        peer.makingOffer = true;
        await pc.setLocalDescription();
        sendSignal(peerId, { description: pc.localDescription });
      } catch (err) {
        console.warn('negotiationneeded falhou', err);
      } finally {
        peer.makingOffer = false;
      }
    };

    pc.ontrack = (event) => {
      if (event.track.kind === 'video') {
        peer.shareStream = event.streams[0] || new MediaStream([event.track]);
        event.track.addEventListener('ended', () => {
          peer.shareStream = null;
          renderShares();
        });
        renderShares();
      } else {
        // Áudio de transmissão = vem junto com o vídeo (stream tem vídeo).
        // Áudio de microfone = stream só de áudio.
        const stream = event.streams[0] || new MediaStream([event.track]);
        const kind = stream.getVideoTracks().length > 0 ? 'share' : 'mic';
        ensureAudioElement(peerId, stream, kind);
        event.track.addEventListener('ended', () => dropAudioElement(peerId, kind));
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') {
        try { pc.restartIce(); } catch { /* ignore */ }
      }
    };

    // Publica tracks locais já existentes para o novo par.
    if (localMicStream) {
      for (const track of localMicStream.getTracks()) {
        try { peer.micSender = pc.addTrack(track, localMicStream); } catch { /* já adicionado */ }
      }
    }
    if (localShareStream) {
      for (const track of localShareStream.getTracks()) {
        try {
          const sender = pc.addTrack(track, localShareStream);
          if (track.kind === 'video') peer.shareSenders.video = sender;
          else peer.shareSenders.audio = sender;
        } catch { /* já adicionado */ }
      }
    }

    return peer;
  }

  function shareSenderOf(peer, kind) {
    const remembered = peer.shareSenders[kind];
    if (remembered && peer.pc.getSenders().includes(remembered)) return remembered;
    const found = peer.pc.getSenders().find((s) => s !== peer.micSender && (s.track ? s.track.kind === kind : false));
    peer.shareSenders[kind] = found || null;
    return found;
  }

  function sendSignal(to, data) {
    if (socket && socket.connected) socket.emit('rtc:signal', { to, data });
  }

  async function receiveSignal(from, data) {
    const peer = createPeer(from);
    const { pc } = peer;
    try {
      if (data.description) {
        const readyForOffer =
          !peer.makingOffer &&
          (pc.signalingState === 'stable' || peer.isSettingRemoteAnswerPending);
        const offerCollision = data.description.type === 'offer' && !readyForOffer;
        peer.ignoreOffer = !peer.polite && offerCollision;
        if (peer.ignoreOffer) return;

        peer.isSettingRemoteAnswerPending = data.description.type === 'answer';
        await pc.setRemoteDescription(data.description);
        peer.isSettingRemoteAnswerPending = false;

        if (data.description.type === 'offer') {
          await pc.setLocalDescription();
          sendSignal(from, { description: pc.localDescription });
        }
        const queued = peer.pendingCandidates.splice(0);
        for (const cand of queued) await pc.addIceCandidate(cand);
      } else if (data.candidate) {
        if (!pc.remoteDescription) {
          peer.pendingCandidates.push(data.candidate);
          return;
        }
        try {
          await pc.addIceCandidate(data.candidate);
        } catch (err) {
          if (!peer.ignoreOffer) throw err;
        }
      }
    } catch (err) {
      console.warn('falha ao processar sinalização', err);
    }
  }

  function ensureAudioElement(peerId, stream, kind) {
    const key = `${peerId}:${kind || 'mic'}`;
    let el = remoteAudio.get(key);
    if (!el) {
      el = document.createElement('audio');
      el.autoplay = true;
      el.className = 'remote-audio';
      document.body.appendChild(el);
      remoteAudio.set(key, el);
    }
    if (el.srcObject !== stream) el.srcObject = stream;
    el.muted = deafened;
    el.volume = volumeOf(kind === 'share' ? shareVolumes : peerVolumes, peerId);
    el.play().catch(() => {});
  }

  function dropAudioElement(peerId, kind) {
    const key = `${peerId}:${kind || 'mic'}`;
    const el = remoteAudio.get(key);
    if (!el) return;
    el.pause();
    el.srcObject = null;
    el.remove();
    remoteAudio.delete(key);
  }

  function closePeer(peerId) {
    const peer = peers.get(peerId);
    if (peer) {
      try { peer.pc.close(); } catch { /* já fechado */ }
      peers.delete(peerId);
    }
    for (const [key, el] of [...remoteAudio]) {
      if (!key.startsWith(`${peerId}:`)) continue;
      el.pause();
      el.srcObject = null;
      el.remove();
      remoteAudio.delete(key);
    }
  }

  function syncPeers() {
    const known = new Set(participants.keys());
    for (const id of known) {
      if (id !== self.id && !peers.has(id)) createPeer(id);
    }
    for (const id of [...peers.keys()]) {
      if (!known.has(id)) closePeer(id);
    }
  }

  /* ------------------------------- volumes -------------------------------- */

  function applyAudioVolumes() {
    for (const [key, el] of remoteAudio) {
      const sep = key.lastIndexOf(':');
      const peerId = key.slice(0, sep);
      const kind = key.slice(sep + 1);
      el.muted = deafened;
      el.volume = volumeOf(kind === 'share' ? shareVolumes : peerVolumes, peerId);
    }
  }

  function toggleDeafen() {
    deafened = !deafened;
    applyAudioVolumes();
    renderControls();
  }

  /* --------------------------------- microfone ---------------------------- */

  async function startMic() {
    if (micBusy || micOn) return;
    micBusy = true;
    renderControls();
    try {
      localMicStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
      const track = localMicStream.getAudioTracks()[0];
      track.addEventListener('ended', () => stopMic());
      for (const peer of peers.values()) {
        try { peer.micSender = peer.pc.addTrack(track, localMicStream); } catch { /* */ }
      }
      micOn = true;
      if (socket && socket.connected) socket.emit('room:mic', { on: true });
    } catch (err) {
      stopTrack(localMicStream && localMicStream.getAudioTracks()[0]);
      localMicStream = null;
      showToast(err && err.name === 'NotAllowedError' ? 'Permissão do microfone negada.' : 'Não foi possível acessar o microfone.');
    } finally {
      micBusy = false;
      renderControls();
    }
  }

  function stopMic() {
    if (!micOn && !localMicStream) return;
    micOn = false;
    for (const peer of peers.values()) {
      if (peer.micSender) {
        try { peer.pc.removeTrack(peer.micSender); } catch { /* */ }
        peer.micSender = null;
      }
    }
    stopStreamTracks(localMicStream);
    localMicStream = null;
    if (socket && socket.connected) socket.emit('room:mic', { on: false });
    renderControls();
  }

  function toggleMic() {
    if (serverMuted) {
      showToast('Seu microfone foi silenciado pelo dono da sala.');
      return;
    }
    if (micOn) stopMic(); else startMic();
  }

  /* --------------------------- compartilhamento de tela ------------------- */

  async function startSharing() {
    if (shareBusy || isSharing) return;
    const me = self ? participants.get(self.id) : null;
    if (activeShareCount() >= 3 && !(me && me.sharing)) {
      showToast('Já existe uma transmissão ativa.');
      return;
    }

    shareBusy = true;
    renderControls();
    try {
      // Registra no servidor primeiro (valida limite).
      await TTGG.api(`/rooms/${code}/share/start`, { method: 'POST', body: '{}' });

      // Áudio vem apenas da fonte selecionada no picker (aba/janela/tela) — sem mic misturado.
      const display = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: true,
      });
      localShareStream = display;

      const videoTrack = display.getVideoTracks()[0];
      if (!videoTrack) throw new Error('A fonte selecionada não enviou vídeo.');
      videoTrack.addEventListener('ended', () => stopSharing());

      // Se o usuário não marcou "compartilhar áudio" no picker, segue sem áudio (silencioso).
      const systemTrack = display.getAudioTracks()[0] || null;
      if (systemTrack) {
        systemTrack.addEventListener('ended', () => {
          // Áudio da fonte parou, mas o vídeo continua.
          if (localShareStream) {
            try { localShareStream.removeTrack(systemTrack); } catch { /* */ }
          }
          for (const peer of peers.values()) {
            const sender = shareSenderOf(peer, 'audio');
            if (sender) {
              try { peer.pc.removeTrack(sender); } catch { /* */ }
              peer.shareSenders.audio = null;
            }
          }
          renderShares();
        });
      }

      for (const peer of peers.values()) {
        for (const track of localShareStream.getTracks()) {
          try {
            const sender = peer.pc.addTrack(track, localShareStream);
            if (track.kind === 'video') peer.shareSenders.video = sender;
            else peer.shareSenders.audio = sender;
          } catch { /* já adicionado */ }
        }
      }

      isSharing = true;
      if (socket && socket.connected) socket.emit('room:share', { on: true });
      renderShares();
      renderControls();
      if (!systemTrack) {
        showToast('Transmitindo sem áudio da tela (marque "Compartilhar áudio" no seletor para incluir).', 'info');
      }
    } catch (err) {
      if (!isSharing) {
        stopStreamTracks(localShareStream);
        localShareStream = null;
      }
      if (err && err.name === 'NotAllowedError') {
        showToast('Compartilhamento cancelado.');
      } else if (err instanceof TTGG.ApiError) {
        showToast(err.message);
        TTGG.api(`/rooms/${code}/share/stop`, { method: 'POST', body: '{}' }).catch(() => {});
      } else if (!isSharing) {
        showToast('Não foi possível iniciar o compartilhamento.');
      }
    } finally {
      shareBusy = false;
      renderControls();
    }
  }

  async function stopSharing() {
    if (!isSharing && !localShareStream) return;
    isSharing = false;

    for (const peer of peers.values()) {
      for (const kind of ['video', 'audio']) {
        const sender = shareSenderOf(peer, kind);
        if (sender) {
          try { peer.pc.removeTrack(sender); } catch { /* */ }
          peer.shareSenders[kind] = null;
        }
      }
    }

    stopStreamTracks(localShareStream);
    localShareStream = null;

    if (socket && socket.connected) socket.emit('room:share', { on: false });
    TTGG.api(`/rooms/${code}/share/stop`, { method: 'POST', body: '{}' }).catch(() => {});
    renderShares();
    renderControls();
  }

  /* --------------------------------- UI ---------------------------------- */

  function statusLabel() {
    if (!socket) return 'Conectando…';
    if (socket.connected) return 'Conectado';
    if (socket.active) return 'Reconectando...';
    return 'Desconectado';
  }

  function renderStatus() {
    const label = statusLabel();
    statusText.textContent = label;
    statusDot.classList.toggle('connected', label === 'Conectado');
    statusDot.classList.toggle('reconnecting', label === 'Reconectando...');
  }

  function renderControls() {
    micBtn.classList.toggle('off', !micOn || serverMuted);
    micLabel.textContent = serverMuted ? 'Mic. silenciado' : (micOn ? 'Microfone ligado' : 'Microfone');
    micBtn.title = serverMuted ? 'Microfone silenciado pelo dono' : (micOn ? 'Desativar microfone' : 'Ativar microfone');
    micBtn.disabled = micBusy || serverMuted;

    deafenBtn.classList.toggle('off', deafened);
    deafenLabel.textContent = deafened ? 'Áudio silenciado' : 'Áudio';
    deafenBtn.title = deafened ? 'Reativar áudio' : 'Silenciar áudio recebido';

    const me = self ? participants.get(self.id) : null;
    const selfSharing = isSharing || Boolean(me && me.sharing);
    const blocked = !selfSharing && activeShareCount() >= 3;

    shareBtn.classList.toggle('sharing', selfSharing);
    shareLabel.textContent = selfSharing ? 'Parar de compartilhar' : 'Compartilhar tela';
    shareBtn.disabled = shareBusy || (!selfSharing && blocked);
    shareBtn.title = blocked ? 'Já existe uma transmissão ativa' : shareLabel.textContent;
  }

  function participantTemplate(p) {
    const isSelf = self && p.id === self.id;
    const host = p.role === 'OWNER';
    const wrap = document.createElement('div');
    wrap.className = 'participant';
    wrap.dataset.id = p.id;

    const avatarHtml = p.avatar
      ? `<img src="${p.avatar}" alt="" />`
      : TTGG.escapeHtml(TTGG.initials(p.displayName));

    const actions = isOwner() && !host
      ? `<div class="participant-actions">
           ${p.sharing ? `<button class="icon-btn" data-act="stop-share" title="Encerrar compartilhamento">
             <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/></svg></button>` : ''}
           <button class="icon-btn ${p.muted ? 'active' : ''}" data-act="mute" title="${p.muted ? 'Reativar áudio' : 'Desativar áudio no servidor'}">
             <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m2 2 20 20"/><path d="M9 9v1a3 3 0 0 0 5.12 2.12"/><path d="M15 9.34V5a3 3 0 0 0-5.94-.6"/><path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23"/><line x1="12" x2="12" y1="19" y2="22"/></svg></button>
           <button class="icon-btn ${p.deafened ? 'active' : ''}" data-act="deafen" title="${p.deafened ? 'Reativar áudio' : 'Silenciar áudio'}">
             <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" x2="16" y1="9" y2="15"/><line x1="16" x2="22" y1="9" y2="15"/></svg></button>
           <button class="icon-btn danger" data-act="kick" title="Remover participante">
             <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="22" x2="16" y1="11" y2="11"/></svg></button>
         </div>`
      : '';

    const micVolume = volumeOf(peerVolumes, p.id);
    const volumeCtl = isSelf
      ? ''
      : `<button class="icon-btn" data-act="volume" title="Volume do microfone de ${TTGG.escapeHtml(p.displayName)}">
           <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>
         </button>
         <div class="participant-volume hidden" data-volume-row>
           <input type="range" min="0" max="1" step="0.05" data-mic-volume value="${micVolume}" aria-label="Volume do microfone de ${TTGG.escapeHtml(p.displayName)}" />
           <span class="vol-value" data-vol-value>${Math.round(micVolume * 100)}%</span>
         </div>`;

    wrap.innerHTML = `
      <div class="avatar" data-avatar>${avatarHtml}</div>
      <div class="participant-main">
        <div class="participant-name">
          <span class="text">${TTGG.escapeHtml(p.displayName)}${isSelf ? ' (você)' : ''}</span>
          ${host ? '<span class="host-tag">host</span>' : ''}
        </div>
        <div class="participant-meta">
          <span class="dot ${p.status === 'ONLINE' ? '' : 'off'}"></span>
          <span>${p.status === 'ONLINE' ? 'online' : 'offline'}</span>
          ${p.micOn ? '<span>· mic</span>' : ''}
          ${p.deafened ? '<span title="Áudio silenciado no servidor">· surdo</span>' : ''}
          ${p.sharing ? '<span class="sharing">· compartilhando</span>' : ''}
        </div>
      </div>
      ${actions}
      ${volumeCtl}
    `;

    wrap.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-act]');
      if (!btn) return;
      if (btn.dataset.act === 'volume') {
        const row = wrap.querySelector('[data-volume-row]');
        if (row) row.classList.toggle('hidden');
        return;
      }
      moderate(btn.dataset.act, p.id);
    });

    const range = wrap.querySelector('[data-mic-volume]');
    if (range) {
      range.addEventListener('input', () => {
        const value = Number(range.value);
        peerVolumes.set(p.id, value);
        const label = wrap.querySelector('[data-vol-value]');
        if (label) label.textContent = `${Math.round(value * 100)}%`;
        applyAudioVolumes();
      });
    }

    return wrap;
  }

  function renderParticipants() {
    const list = [...participants.values()].sort((a, b) => {
      if (a.role === b.role) return a.displayName.localeCompare(b.displayName);
      return a.role === 'OWNER' ? -1 : 1;
    });

    participantCount.textContent = String(list.length);

    const existing = new Map([...participantList.children].map((el) => [el.dataset.id, el]));
    const seen = new Set();

    for (const p of list) {
      seen.add(p.id);
      const old = existing.get(p.id);
      if (old) {
        const meta = old.querySelector('.participant-meta');
        meta.innerHTML = `
          <span class="dot ${p.status === 'ONLINE' ? '' : 'off'}"></span>
          <span>${p.status === 'ONLINE' ? 'online' : 'offline'}</span>
          ${p.micOn ? '<span>· mic</span>' : ''}
          ${p.deafened ? '<span title="Áudio silenciado no servidor">· surdo</span>' : ''}
          ${p.sharing ? '<span class="sharing">· compartilhando</span>' : ''}
        `;
        const oldAvatar = old.querySelector('[data-avatar]');
        const wantAvatar = p.avatar || '';
        if ((oldAvatar.dataset.src || '') !== wantAvatar) {
          oldAvatar.dataset.src = wantAvatar;
          oldAvatar.innerHTML = p.avatar
            ? `<img src="${p.avatar}" alt="" />`
            : TTGG.escapeHtml(TTGG.initials(p.displayName));
        }
        const hadActions = Boolean(old.querySelector('.participant-actions'));
        const needsActions = isOwner() && p.role !== 'OWNER';
        if (hadActions !== needsActions) old.replaceWith(participantTemplate(p));
      } else {
        participantList.appendChild(participantTemplate(p));
      }
    }

    for (const [id, el] of existing) {
      if (!seen.has(id)) el.remove();
    }
  }

  function renderShares() {
    const sharers = [...participants.values()].filter((p) => p.sharing);

    shareGrid.classList.toggle('hidden', sharers.length === 0);
    emptyState.classList.toggle('hidden', sharers.length > 0);
    shareGrid.classList.toggle('cols-2', sharers.length > 1);

    const seen = new Set();

    for (const p of sharers) {
      seen.add(p.id);
      let tile = tiles.get(p.id);

      if (!tile) {
        const el = document.createElement('div');
        el.className = 'share-tile';
        el.innerHTML = `
          <video autoplay playsinline muted></video>
          <div class="tile-label"><span class="live-dot"></span><span data-name></span></div>
          <div class="tile-volume">
            <button class="icon-btn" data-share-mute title="Silenciar áudio desta transmissão">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>
            </button>
            <input type="range" min="0" max="1" step="0.05" data-share-volume aria-label="Volume da transmissão" />
          </div>
          <div class="tile-actions">
            <button class="icon-btn" data-fullscreen title="Tela cheia">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>
            </button>
          </div>`;
        const video = el.querySelector('video');
        el.querySelector('[data-fullscreen]').addEventListener('click', () => {
          if (document.fullscreenElement) document.exitFullscreen();
          else el.requestFullscreen().catch(() => {});
        });

        const range = el.querySelector('[data-share-volume]');
        const muteBtn = el.querySelector('[data-share-mute]');
        const syncVolumeUi = () => {
          const value = volumeOf(shareVolumes, p.id);
          if (document.activeElement !== range) range.value = String(value);
          muteBtn.classList.toggle('off', value === 0);
        };
        range.value = String(volumeOf(shareVolumes, p.id));
        range.addEventListener('input', () => {
          const value = Number(range.value);
          shareVolumes.set(p.id, value);
          if (value > 0) sharePrevVolumes.set(p.id, value);
          syncVolumeUi();
          applyAudioVolumes();
        });
        muteBtn.addEventListener('click', () => {
          const current = volumeOf(shareVolumes, p.id);
          if (current > 0) { sharePrevVolumes.set(p.id, current); shareVolumes.set(p.id, 0); }
          else { shareVolumes.set(p.id, sharePrevVolumes.get(p.id) || 1); }
          syncVolumeUi();
          applyAudioVolumes();
        });
        el._syncVolumeUi = syncVolumeUi;
        tile = { el, video };
        tiles.set(p.id, tile);
        shareGrid.appendChild(el);
      }

      tile.el.querySelector('[data-name]').textContent = p.displayName + (self && p.id === self.id ? ' (você)' : '');
      if (tile.el._syncVolumeUi) tile.el._syncVolumeUi();

      const stream = p.id === self.id ? localShareStream : (peers.get(p.id) || {}).shareStream;
      if (stream && tile.video.srcObject !== stream) {
        tile.video.srcObject = stream;
        tile.video.play().catch(() => {});
      }
      if (!stream && tile.video.srcObject) tile.video.srcObject = null;
    }

    for (const [id, tile] of tiles) {
      if (!seen.has(id)) {
        tile.video.srcObject = null;
        tile.el.remove();
        tiles.delete(id);
        dropAudioElement(id, 'share');
      }
    }
  }

  /* -------------------------------- chat --------------------------------- */

  function renderChatBadge() {
    chatBadge.classList.toggle('hidden', chatUnread === 0);
    chatBadge.textContent = chatUnread > 99 ? '99+' : String(chatUnread);
  }
  function scrollChatToBottom() { chatMessages.scrollTop = chatMessages.scrollHeight; }
  function openChat() { chatPanel.classList.remove('hidden'); chatUnread = 0; renderChatBadge(); scrollChatToBottom(); chatInput.focus(); }
  function closeChat() { chatPanel.classList.add('hidden'); }
  function toggleChat() { if (chatPanel.classList.contains('hidden')) openChat(); else closeChat(); }

  function appendChatMessage(message, { silent = false } = {}) {
    chatLog.push(message);
    const empty = chatMessages.querySelector('.chat-empty');
    if (empty) empty.remove();
    const row = document.createElement('div');
    row.className = 'chat-msg';
    const avatarHtml = message.avatar ? `<img src="${message.avatar}" alt="" />` : TTGG.escapeHtml(TTGG.initials(message.name));
    const time = new Date(message.ts || Date.now()).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    row.innerHTML = `
      <div class="avatar">${avatarHtml}</div>
      <div class="body">
        <div class="meta">
          <span class="who ${message.role === 'OWNER' ? 'host' : ''}">${TTGG.escapeHtml(message.name)}</span>
          <span>${time}</span>
        </div>
        <div class="text">${TTGG.escapeHtml(message.text)}</div>
      </div>`;
    chatMessages.appendChild(row);
    while (chatMessages.children.length > 200) chatMessages.firstElementChild.remove();
    scrollChatToBottom();
    if (silent) return;
    if (chatPanel.classList.contains('hidden') && (!self || message.from !== self.id)) { chatUnread++; renderChatBadge(); }
  }

  function renderChatHistory(list) {
    chatMessages.innerHTML = '';
    chatLog.length = 0;
    if (!list || !list.length) {
      chatMessages.innerHTML = '<p class="chat-empty">Nenhuma mensagem ainda. Diga oi!</p>';
      return;
    }
    for (const message of list) appendChatMessage(message, { silent: true });
  }

  /* ---------------------------- moderação / socket ------------------------ */

  function moderate(action, targetId) {
    const path = { kick: 'kick', mute: 'server-mute', deafen: 'server-deafen', 'stop-share': 'stop-share' }[action];
    if (!path) return;
    TTGG.api(`/rooms/${code}/participants/${targetId}/${path}`, { method: 'POST', body: '{}' })
      .catch((err) => showToast(err instanceof TTGG.ApiError ? err.message : 'Não foi possível concluir a ação.'));
  }

  async function join(displayName) {
    setPhase('loading');
    try {
      const result = await TTGG.api(`/rooms/${code}/join`, { method: 'POST', body: JSON.stringify({ displayName }) });
      self = result.self;
      roomCodeEl.textContent = result.room.code;
      closeRoomBtn.classList.toggle('hidden', self.role !== 'OWNER');
      regenBtn.classList.toggle('hidden', self.role !== 'OWNER');
      connectSocket();
    } catch (err) {
      showError(err instanceof TTGG.ApiError ? err.message : 'Não foi possível conectar à sala.');
    }
  }

  function connectSocket() {
    socket = io('/room', { autoConnect: false, withCredentials: true });

    socket.on('connect', renderStatus);
    socket.on('disconnect', renderStatus);
    socket.on('reconnect_attempt', renderStatus);

    socket.on('rtc:config', (payload) => {
      if (payload && Array.isArray(payload.iceServers) && payload.iceServers.length) iceServers = payload.iceServers;
    });

    socket.on('room:joined', (payload) => {
      if (payload && payload.self) self = payload.self;
      renderStatus();
    });

    socket.on('participants:update', (list) => {
      participants = new Map((list || []).map((p) => [p.id, p]));
      const me = participants.get(self.id);
      if (me) {
        if (me.muted !== serverMuted) {
          serverMuted = me.muted;
          if (serverMuted) { if (micOn) stopMic(); showToast('Seu microfone foi silenciado pelo dono da sala.'); }
          else showToast('Seu microfone foi reativado pelo dono da sala.', 'info');
        }
        if (me.deafened !== deafened) { deafened = me.deafened; applyAudioVolumes(); }
        if (me.sharing !== isSharing && !me.sharing && isSharing) stopSharing();
      }
      syncPeers();
      renderParticipants();
      renderShares();
      renderControls();
    });

    socket.on('rtc:signal', (payload) => { if (payload && payload.from) receiveSignal(payload.from, payload.data); });
    socket.on('chat:history', (list) => renderChatHistory(list));
    socket.on('chat:message', (message) => {
      if (!message || !message.text) return;
      if (chatLog.some((m) => m.id === message.id)) return;
      appendChatMessage(message);
    });

    socket.on('room:error', (payload) => { showError((payload && payload.message) || 'Não foi possível conectar à sala.'); teardown(); });
    socket.on('room:closed', () => { showError('Esta sala foi encerrada pelo dono.'); teardown(); });
    socket.on('room:code-changed', (payload) => {
      if (!payload || !payload.code) return;
      window.history.replaceState(null, '', `/room/${TTGG.normalizeCode(payload.code)}`);
      roomCodeEl.textContent = TTGG.normalizeCode(payload.code);
      showToast('O link da sala foi atualizado.', 'info');
    });
    socket.on('kicked', () => { showError('Você foi removido da sala pelo dono.'); teardown(); });
    socket.on('muted', (payload) => { if (payload && payload.muted) { serverMuted = true; if (micOn) stopMic(); } renderControls(); });
    socket.on('deafened', (payload) => { if (payload) { deafened = Boolean(payload.deafened); applyAudioVolumes(); } renderControls(); });
    socket.on('share:force-stop', () => { showToast('O dono da sala encerrou seu compartilhamento.'); stopSharing(); });

    socket.connect();
    socket.emit('room:join', { code });
    setPhase('ready');
    renderStatus();
    renderControls();
  }

  function teardown() {
    stopSharing();
    stopMic();
    for (const id of [...peers.keys()]) closePeer(id);
    if (socket) { socket.removeAllListeners(); socket.disconnect(); socket = null; }
  }

  function leave() { teardown(); window.location.href = '/'; }

  /* -------------------------------- eventos ------------------------------- */

  backHome.addEventListener('click', () => { window.location.href = '/'; });
  copyLinkBtn.addEventListener('click', async () => {
    const link = TTGG.buildInviteLink(roomCodeEl.textContent.trim());
    const ok = await TTGG.copyText(link);
    copyLinkLabel.textContent = ok ? 'Copiado!' : 'Copiar manualmente';
    setTimeout(() => { copyLinkLabel.textContent = 'Copiar link'; }, 1500);
  });

  micBtn.addEventListener('click', toggleMic);
  deafenBtn.addEventListener('click', toggleDeafen);
  shareBtn.addEventListener('click', () => {
    if (isSharing) { stopSharing(); return; }
    const me = self ? participants.get(self.id) : null;
    if (me && me.sharing) {
      if (socket && socket.connected) socket.emit('room:share', { on: false });
      TTGG.api(`/rooms/${code}/share/stop`, { method: 'POST', body: '{}' }).catch(() => {});
      showToast('Transmissão anterior encerrada.', 'info');
      return;
    }
    startSharing();
  });
  leaveCtrlBtn.addEventListener('click', leave);
  leaveBtn.addEventListener('click', leave);

  chatBtn.addEventListener('click', toggleChat);
  chatClose.addEventListener('click', closeChat);
  chatForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = chatInput.value.trim();
    if (!text) return;
    if (socket && socket.connected) socket.emit('chat:send', { text });
    chatInput.value = '';
    chatInput.focus();
  });

  closeRoomBtn.addEventListener('click', () => { closeModalCode.textContent = roomCodeEl.textContent.trim(); closeModal.classList.remove('hidden'); });
  closeCancel.addEventListener('click', () => closeModal.classList.add('hidden'));
  closeConfirm.addEventListener('click', async () => {
    closeConfirm.disabled = true;
    try { await TTGG.api(`/rooms/${code}`, { method: 'DELETE' }); leave(); }
    catch (err) { showToast(err instanceof TTGG.ApiError ? err.message : 'Não foi possível encerrar a sala.'); closeModal.classList.add('hidden'); }
    finally { closeConfirm.disabled = false; }
  });

  regenBtn.addEventListener('click', () => { regenModalCode.textContent = roomCodeEl.textContent.trim(); regenModal.classList.remove('hidden'); });
  regenCancel.addEventListener('click', () => regenModal.classList.add('hidden'));
  regenConfirm.addEventListener('click', async () => {
    regenConfirm.disabled = true;
    try {
      const result = await TTGG.api(`/rooms/${code}/regenerate-code`, { method: 'POST' });
      const next = TTGG.normalizeCode(result.code);
      window.history.replaceState(null, '', `/room/${next}`);
      roomCodeEl.textContent = next;
      regenModal.classList.add('hidden');
      showToast('O link da sala foi atualizado.', 'info');
    } catch (err) {
      showToast(err instanceof TTGG.ApiError ? err.message : 'Não foi possível trocar o link da sala.');
    } finally { regenConfirm.disabled = false; }
  });

  for (const modal of [closeModal, regenModal]) {
    modal.addEventListener('mousedown', (e) => { if (e.target === modal) modal.classList.add('hidden'); });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    closeModal.classList.add('hidden');
    regenModal.classList.add('hidden');
    if (!chatPanel.classList.contains('hidden') && document.activeElement !== chatInput) closeChat();
  });

  nameForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const check = TTGG.validateDisplayName(nameModalInput.value);
    if (check.error) { nameModalError.textContent = check.error; nameModalError.classList.remove('hidden'); return; }
    nameModalError.classList.add('hidden');
    TTGG.store.setDisplayName(check.name);
    nameModal.classList.add('hidden');
    join(check.name);
  });
  nameCancel.addEventListener('click', () => { window.location.href = '/'; });

  window.addEventListener('beforeunload', () => {
    if (localShareStream) stopStreamTracks(localShareStream);
    if (localMicStream) stopStreamTracks(localMicStream);
  });

  window.__ttgg = {
    get peers() { return [...peers.keys()]; },
    get participants() { return [...participants.values()]; },
    get state() { return { phase, deafened, isSharing, micOn, serverMuted, code }; },
  };

  if (!TTGG.isValidCode(code)) {
    showError('Código de sala inválido.');
  } else {
    const savedName = TTGG.store.getDisplayName();
    if (savedName) join(savedName);
    else { setPhase('ready'); stateRoom.classList.add('hidden'); nameModal.classList.remove('hidden'); phase = 'need-name'; nameModalInput.focus(); }
  }
})();
