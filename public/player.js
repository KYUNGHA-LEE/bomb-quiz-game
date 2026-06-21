const socket = io();
const roomCode = location.pathname.split('/').pop();
// 같은 노트북·같은 브라우저에서 창을 여러 개 열어도 각 창이 별도 플레이어가 되도록
// 탭/창 단위로 분리되는 sessionStorage 를 사용합니다. (localStorage 는 모든 탭이 공유되어
// 새 창이 앞 사람과 같은 플레이어로 합쳐지는 문제가 있었습니다.) 같은 창에서 새로고침하면 유지됩니다.
let playerId = sessionStorage.getItem(`bombQuiz:${roomCode}:playerId`);
let state = null;
let countdownInterval = null;
let previousStatus = null;

const $ = (id) => document.getElementById(id);
$('roomTitle').textContent = `방 코드: ${roomCode}`;

document.addEventListener('click', (event) => {
  if (event.target.closest('button')) playClickSound();
});

if (playerId) socket.emit('player:resume', { roomCode, playerId });

$('joinBtn').onclick = () => {
  socket.emit('player:join', { roomCode, name: $('name').value, pin: $('pin').value });
};
$('name').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('joinBtn').click(); });
$('pin').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('joinBtn').click(); });

socket.on('error:message', (msg) => {
  // 입력 오류가 났을 때 버튼이 계속 비활성화되지 않도록 복구합니다.
  const relayBtn = $('submitRelay');
  const shortBtn = $('submitShort');
  if (relayBtn) relayBtn.disabled = false;
  if (shortBtn) shortBtn.disabled = false;
  document.querySelectorAll('.answerBtn').forEach(btn => { btn.disabled = false; });
  alert(msg);
});
socket.on('player:joined', ({ playerId: id, state: s }) => {
  playerId = id;
  sessionStorage.setItem(`bombQuiz:${roomCode}:playerId`, playerId);
  state = s;
  if (s.status === 'finished') playFanfare();
  previousStatus = s.status;
  render();
});
socket.on('player:update', (s) => {
  const oldStatus = state?.status || previousStatus;
  state = s;
  if (oldStatus !== 'finished' && s.status === 'finished') playFanfare();
  previousStatus = s.status;
  render();
});

function render() {
  if (!state?.player) return;
  $('joinBox').style.display = 'none';
  $('gameBox').style.display = '';
  renderInfo();
  renderStatus();
  renderMain();
  ensureCountdown();
}

function renderInfo() {
  const p = state.player;
  const holder = state.team?.players?.find(tp => tp.id === state.team?.bombHolderId);
  $('playerInfo').innerHTML = `
    <div class="player-header-grid">
      <div>
        <h2>${escapeHtml(p.name)}님</h2>
        <div class="row">
          <span class="badge">${escapeHtml(state.team?.name || '')}</span>
          <span class="badge">결승 ${p.finalScore}점</span>
          <span class="badge">예측 ${p.predictionScore}점</span>
          ${state.isFinalist ? '<span class="badge">결승 대표</span>' : ''}
        </div>
      </div>
      <div class="team-mini-panel">
        <div><strong>현재 폭탄</strong> ${holder && !state.team?.prelimDone ? escapeHtml(holder.name) : '-'}</div>
        <div><strong>우리 모둠 대표</strong> ${escapeHtml(state.team?.representativeName || '-')}</div>
      </div>
    </div>
  `;
}

function renderStatus() {
  const statusText = {
    setup: '선생님이 게임을 설정 중입니다.',
    waiting: '입장 대기 중입니다. 팀원이 들어오면 선생님이 예선을 시작합니다.',
    prelim: state.isBombHolder ? '내 차례입니다. 주제에 맞는 단어를 입력하세요. 입력하면 폭탄이 다음 사람에게 넘어갑니다.' : '폭탄을 가진 팀원이 단어를 입력하는 중입니다. 폭탄이 터진 사람이 결승 대표가 됩니다.',
    prelim_done: state.isFinalist ? '우리 모둠 대표로 결승에 진출했습니다.' : '예선이 끝났습니다. 결승에서는 매 문제마다 누가 맞힐지 예측합니다.',
    final_predict: state.isFinalist ? '결승 대표입니다. 탈락자들이 이번 문제 정답자를 예측하고 있습니다.' : '이번 문제는 누가 맞힐까요? 결승 대표 중 한 명을 선택하세요.',
    final_question: state.isFinalist ? '결승 문제를 최대한 빨리 풀어 제출하세요.' : '결승 대표들이 선착순으로 문제를 푸는 중입니다.',
    final_result: '이번 문제 결과를 확인 중입니다. 곧 다음 예측으로 넘어갑니다.',
    finished: '게임이 종료되었습니다.'
  }[state.status] || state.status;
  $('statusBox').innerHTML = `<div class="notice ${state.isBombHolder || state.status === 'final_predict' ? 'ok' : ''}">${statusText}</div>`;
}

function renderMain() {
  $('questionBox').innerHTML = `
    <div class="campfire-layout">
      ${renderSharedStageSummary()}
      <div class="campfire-stage-wrap">
        <div class="campfire-stage">
          ${renderTeamSeats()}
          <div class="campfire-center">
            ${renderCenter()}
          </div>
        </div>
      </div>
      ${renderTeamList()}
    </div>
  `;
  bindActions();
}

function renderSharedStageSummary() {
  const team = state.team || {};
  const members = team.players || [];
  const holder = members.find(tp => tp.id === team.bombHolderId);
  const currentTitle = state.status === 'prelim'
    ? `현재 폭탄 위치: ${holder ? escapeHtml(holder.name) : '-'}`
    : `우리 모둠 대표: ${escapeHtml(team.representativeName || '-')}`;
  const topic = state.status === 'prelim' ? (team.currentCategory?.question || '주제 대기') : (state.currentQuestion?.question || '문제 대기');
  return `
    <div class="campfire-summary">
      <div class="team-meta-row row wrap">
        <span class="badge">${escapeHtml(team.name || '')}</span>
        <span class="badge">참가자 ${members.length}명</span>
        <span class="badge">${currentTitle}</span>
      </div>
      <div class="small" style="margin-top:8px;">우리 모둠원은 모두 같은 화면에서 현재 차례와 폭탄 위치를 확인할 수 있습니다.</div>
      ${state.status === 'prelim' ? `<div class="small" style="margin-top:6px;"><strong>현재 주제:</strong> ${escapeHtml(topic)}</div>` : ''}
    </div>
  `;
}

function renderTeamSeats() {
  const members = state.team?.players || [];
  return members.map((member, index) => renderSeat(member, index, members.length)).join('');
}

function renderSeat(member, index, total) {
  const isHolder = state.status === 'prelim' && !state.team?.prelimDone && member.id === state.team?.bombHolderId;
  const isMe = member.id === state.player.id;
  const tags = [];
  if (isMe) tags.push('<span class="mini-tag">나</span>');
  if (member.isFinalist) tags.push('<span class="mini-tag">대표</span>');
  if (isHolder) tags.push('<span class="mini-tag hot">현재 차례</span>');
  return `
    <div class="campfire-member ${isMe ? 'me' : ''} ${isHolder ? 'holder active-solver' : ''}" style="${seatPositionStyle(index, total)}">
      ${isHolder ? '<div class="active-solver-label">지금 말하는 사람</div><div class="bomb-on-seat">💣</div>' : ''}
      <div class="member-avatar">${escapeHtml((member.name || '?').slice(0, 1))}</div>
      <div class="member-name">${escapeHtml(member.name)}</div>
      <div class="member-tags">${tags.join('')}</div>
      <div class="member-score">결승 ${member.finalScore} / 예측 ${member.predictionScore}</div>
    </div>
  `;
}

function seatPositionStyle(index, total) {
  const count = Math.max(1, total || 1);
  const angle = (-Math.PI / 2) + (index * (Math.PI * 2 / count));
  const radiusX = count <= 3 ? 36 : 40;
  const radiusY = count <= 3 ? 34 : 38;
  const left = 50 + Math.cos(angle) * radiusX;
  const top = 50 + Math.sin(angle) * radiusY;
  return `left:${left}%; top:${top}%; transform: translate(-50%, -50%);`;
}

function renderCenter() {
  if (state.status === 'prelim') return renderPrelim();
  if (state.status === 'prelim_done') return renderPrelimDone();
  if (state.status === 'final_predict') return renderFinalPredict();
  if (state.status === 'final_question') return renderFinalQuestion();
  if (state.status === 'final_result') return renderFinalResult();
  if (state.status === 'finished') return renderFinished();
  return `<div class="card-lite"><h3>대기 중</h3><p class="small">선생님이 다음 단계를 시작하면 화면이 바뀝니다.</p></div>`;
}

function renderPrelim() {
  const q = state.team?.currentCategory;
  const words = state.team?.prelimWords || [];
  return `
    <div class="prelim-play-card">
      <div class="center-status-icon">💣</div>
      <h2>${escapeHtml(q?.question || '주제 대기')}</h2>
      <div class="big-timer" data-ends-at="${state.team?.prelimEndsAt || ''}">${formatRemaining(state.team?.prelimEndsAt)}</div>
      <p class="small">모든 모둠이 같은 주제를 진행합니다. 나온 단어는 우리 모둠 안에서만 중복 검사합니다.</p>
      ${state.isBombHolder ? `
        <div class="row answer-row">
          <input id="relayWord" placeholder="예: 사과" autocomplete="off">
          <button id="submitRelay">입력하고 폭탄 넘기기</button>
        </div>
      ` : `<p>현재 차례: <strong class="solver-name">${escapeHtml(getBombHolderName())}</strong></p>`}
      <h3>나온 단어</h3>
      <div class="word-cloud large">${words.slice(-20).map(w => `<span>${escapeHtml(w.word)}<small>${escapeHtml(w.playerName)}</small></span>`).join('') || '<span class="empty-word">아직 없음</span>'}</div>
    </div>
  `;
}

function renderPrelimDone() {
  const isMe = state.team?.representativeId === state.player.id;
  return `
    <div class="finalist-fanfare">
      <div class="fanfare-icon">🎉</div>
      <h2>${isMe ? '결승 대표 확정!' : '우리 모둠 대표 확정'}</h2>
      <div class="finalist-name">${escapeHtml(state.team?.representativeName || '-')}</div>
      <p class="small">폭탄이 터진 사람이 모둠 대표가 되었습니다.</p>
    </div>
  `;
}

function renderFinalPredict() {
  if (state.isFinalist) {
    return `
      <div class="prelim-play-card">
        <div class="center-status-icon">🏁</div>
        <h2>결승 대기</h2>
        <p class="small">탈락자들이 “이번 문제는 누가 맞힐까요?”를 선택하고 있습니다.</p>
      </div>
    `;
  }
  const myPick = state.finalPredictions?.[state.player.id];
  return `
    <div class="prelim-play-card">
      <div class="center-status-icon">🔮</div>
      <h2>이번 문제는 누가 맞힐까요?</h2>
      <p class="small">모든 탈락자가 선택하면 문제가 자동으로 공개됩니다.</p>
      <div class="options single-column">
        ${state.finalists.map(f => `<button class="predictBtn ${myPick === f.id ? 'selected' : ''}" data-id="${f.id}">${escapeHtml(f.name)}</button>`).join('')}
      </div>
    </div>
  `;
}

function renderFinalQuestion() {
  const q = state.currentQuestion;
  if (state.isFinalist) return answerUi(q, '결승 선착순 문제');
  return `
    <div class="prelim-play-card">
      <h2>결승 문제 공개</h2>
      <div class="question">${escapeHtml(q?.question || '')}</div>
      <p class="small">대표들이 답을 제출하고 있습니다.</p>
    </div>
  `;
}

function renderFinalResult() {
  return `
    <div class="prelim-play-card">
      <div class="center-status-icon">🏆</div>
      <h2>결과</h2>
      <p>${escapeHtml(state.finalResultMessage || '결과 확인 중')}</p>
      <p class="small">곧 다음 문제 예측 화면으로 넘어갑니다.</p>
    </div>
  `;
}

function renderFinished() {
  const winners = state.finalWinners || [];
  const predictionWinners = state.predictionWinners || [];
  const winnerLabel = winners.length > 1 ? '공동 우승자' : '최종 우승자';
  return `
    <div class="prelim-play-card winner-finale">
      <div class="center-status-icon">🎊</div>
      <h2>게임 종료</h2>
      <div class="final-winner-title">${winnerLabel}</div>
      <div class="final-winner-names">${winners.length ? winners.map(w => escapeHtml(w.name)).join(', ') : '아직 없음'}</div>
      <p class="small">결승 점수 ${winners.length ? Math.max(...winners.map(w => Number(w.finalScore) || 0)) : 0}점</p>
      ${predictionWinners.length ? `<div class="prediction-winner-box"><strong>예측왕</strong> ${predictionWinners.map(w => escapeHtml(w.name)).join(', ')} · ${Math.max(...predictionWinners.map(w => Number(w.predictionScore) || 0))}점</div>` : ''}
      <p>수고하셨습니다.</p>
    </div>
  `;
}

function renderTeamList() {
  const members = state.team?.players || [];
  return `
    <div class="campfire-team-list card-lite">
      <h3>우리 팀</h3>
      <ul class="player-list team-presence-list">
        ${members.map(member => `
          <li>
            <span>${member.id === state.team?.bombHolderId && state.status === 'prelim' && !state.team?.prelimDone ? '💣 ' : ''}${escapeHtml(member.name)} ${member.id === state.player.id ? '<strong>(나)</strong>' : ''} ${member.isFinalist ? '🏆' : ''}</span>
            <span class="small">결승 ${member.finalScore} / 예측 ${member.predictionScore}</span>
          </li>
        `).join('')}
      </ul>
    </div>
  `;
}

function answerUi(q, title) {
  if (!q) return `<div class="prelim-play-card"><h2>문제 대기</h2></div>`;
  if (q.type === 'multiple') {
    const entries = Object.entries(q.options || {}).filter(([, v]) => v);
    return `
      <div class="prelim-play-card">
        <h2>${title}</h2>
        <div class="question">${escapeHtml(q.question)}</div>
        <div class="options">
          ${entries.map(([key, value]) => `<button class="answerBtn" data-answer="${key}">${key}. ${escapeHtml(value)}</button>`).join('')}
        </div>
      </div>
    `;
  }
  return `
    <div class="prelim-play-card">
      <h2>${title}</h2>
      <div class="question">${escapeHtml(q.question)}</div>
      <div class="row answer-row">
        <input id="shortAnswer" placeholder="정답 입력" autocomplete="off">
        <button id="submitShort">제출</button>
      </div>
    </div>
  `;
}

function bindActions() {
  const relayBtn = $('submitRelay');
  const relayInput = $('relayWord');
  if (relayBtn && relayInput) {
    const submit = () => {
      if (relayBtn.disabled) return;
      const value = relayInput.value.trim();
      if (!value) return;
      relayBtn.disabled = true;
      socket.emit('player:answer', { roomCode, playerId, answer: value });
    };
    relayBtn.onclick = submit;
    relayInput.focus();
    relayInput.onkeydown = (event) => {
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      submit();
    };
  }

  document.querySelectorAll('.predictBtn').forEach(btn => {
    btn.onclick = () => socket.emit('player:predict', { roomCode, playerId, finalistId: btn.dataset.id });
  });

  document.querySelectorAll('.answerBtn').forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll('.answerBtn').forEach(b => b.disabled = true);
      socket.emit('player:answer', { roomCode, playerId, answer: btn.dataset.answer });
    };
  });

  const shortBtn = $('submitShort');
  const shortInput = $('shortAnswer');
  if (shortBtn && shortInput) {
    const submit = () => {
      if (shortBtn.disabled) return;
      shortBtn.disabled = true;
      socket.emit('player:answer', { roomCode, playerId, answer: shortInput.value || '' });
    };
    shortBtn.onclick = submit;
    shortInput.focus();
    shortInput.onkeydown = (event) => {
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      submit();
    };
  }
}

function ensureCountdown() {
  if (countdownInterval) return;
  countdownInterval = setInterval(() => {
    document.querySelectorAll('[data-ends-at]').forEach(el => {
      el.textContent = formatRemaining(Number(el.dataset.endsAt));
    });
  }, 300);
}

function formatRemaining(endsAt) {
  if (!endsAt) return '-';
  const ms = Number(endsAt) - Date.now();
  if (ms <= 0) return '폭발!';
  const totalSeconds = Math.ceil(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function getBombHolderName() {
  return state.team?.players?.find(tp => tp.id === state.team?.bombHolderId)?.name || '-';
}


let audioContext = null;

function getAudioContext() {
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  if (!AudioContext) return null;
  if (!audioContext) audioContext = new AudioContext();
  if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});
  return audioContext;
}

function playClickSound() {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(740, now);
    osc.frequency.exponentialRampToValueAtTime(980, now + 0.05);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.08, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.09);
  } catch (e) {
    console.warn('Click sound could not play:', e);
  }
}

function playFanfare() {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5, 783.99, 1046.5];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + i * 0.15);
      gain.gain.setValueAtTime(0.001, now + i * 0.15);
      gain.gain.exponentialRampToValueAtTime(0.16, now + i * 0.15 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.15 + 0.14);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + i * 0.15);
      osc.stop(now + i * 0.15 + 0.16);
    });
  } catch (e) {
    console.warn('Fanfare audio could not play:', e);
  }
}

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>'"]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#039;', '"': '&quot;' }[m]));
}
