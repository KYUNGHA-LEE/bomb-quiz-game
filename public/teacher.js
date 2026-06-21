const socket = io();
const roomCode = location.pathname.split('/').pop();
let room = null;
let countdownInterval = null;
let previousStatus = null;

const $ = (id) => document.getElementById(id);
$('roomTitle').textContent = `방 코드: ${roomCode}`;
$('joinUrl').textContent = `${location.origin}/join/${roomCode}`;

document.addEventListener('click', (event) => {
  if (event.target.closest('button')) playClickSound();
});

socket.on('connect', () => socket.emit('teacher:join', { roomCode }));
socket.emit('teacher:join', { roomCode });

$('makeTeams').onclick = () => socket.emit('teacher:setupTeams', { roomCode, teamCount: $('teamCount').value });
$('copyJoinUrl').onclick = async () => {
  await navigator.clipboard.writeText(`${location.origin}/join/${roomCode}`);
  alert('참가자 URL을 복사했습니다.');
};
$('loadSample').onclick = async () => {
  const res = await fetch('/sample-questions.csv');
  $('csvText').value = await res.text();
};
$('loadQuestions').onclick = () => socket.emit('teacher:loadQuestionsCsv', { roomCode, csvText: $('csvText').value });
$('startPrelim').onclick = () => socket.emit('teacher:startPrelim', { roomCode });
$('startFinal').onclick = () => socket.emit('teacher:startFinal', { roomCode });
$('forceShowFinalQuestion').onclick = () => socket.emit('teacher:forceShowFinalQuestion', { roomCode });
$('skipFinalQuestion').onclick = () => socket.emit('teacher:skipFinalQuestion', { roomCode });
$('endFinal').onclick = () => socket.emit('teacher:endFinal', { roomCode });

socket.on('error:message', (msg) => alert(msg));
socket.on('teacher:questionLoadResult', (r) => {
  $('questionResult').innerHTML = r.ok
    ? `<div class="notice ok">문제 ${r.count}개를 불러왔습니다. 예선 주제 ${r.prelim}개, 결승 문제 ${r.final}개</div>`
    : `<div class="notice"><b>확인 필요</b><br>${r.errors.map(escapeHtml).join('<br>')}</div>`;
});
socket.on('room:update', (data) => {
  const oldStatus = room?.status || previousStatus;
  room = data;
  if (oldStatus !== 'finished' && data.status === 'finished') playFanfare();
  previousStatus = data.status;
  render();
});

function render() {
  if (!room) return;
  renderSummary();
  renderGuide();
  renderTeams();
  renderFinal();
  renderRanks();
  renderLogs();
  bindTeamButtons();
  ensureCountdown();
}

function renderSummary() {
  $('summary').innerHTML = `
    <h2>현재 상태</h2>
    <div class="row">
      <span class="badge">상태: ${statusLabel(room.status)}</span>
      <span class="badge">참가자: ${room.teams.flatMap(t => t.players).length}명</span>
      <span class="badge">대표: ${room.finalists.length}명</span>
      <span class="badge">결승 문제: ${room.finalQuestionIndex >= 0 ? room.finalQuestionIndex + 1 : '-'}</span>
    </div>
  `;
}

function renderGuide() {
  let text = '문제를 불러온 뒤 [예선 시작]을 누르세요.';
  if (room.status === 'waiting') text = '참가자 입장 후 [예선 시작]을 누르세요.';
  if (room.status === 'prelim') text = '예선 진행 중입니다. 각 모둠 타이머가 끝나면 대표가 자동 확정됩니다.';
  if (room.status === 'prelim_done') text = '모든 모둠 대표가 확정되었습니다. 다음은 [결승 시작]입니다.';
  if (room.status === 'final_predict') text = '탈락자가 예측 중입니다. 전원이 선택하면 문제가 자동 공개됩니다. 오류 시 [문제 강제 공개]를 누르세요.';
  if (room.status === 'final_question') text = '결승 대표가 선착순으로 답을 제출합니다. 정답자가 나오면 자동으로 다음 예측 단계로 넘어갑니다.';
  if (room.status === 'final_result') text = '결과 표시 중입니다. 잠시 후 다음 예측 단계로 자동 이동합니다.';
  if (room.status === 'finished') text = '게임이 종료되었습니다.';
  $('teacherGuide').innerHTML = `<strong>다음 할 일:</strong> ${escapeHtml(text)}`;
}

function renderTeams() {
  const teams = room.teams || [];
  $('teams').className = `grid grid-${Math.min(4, Math.max(2, teams.length || 4))}`;
  if (!teams.length) {
    $('teams').innerHTML = '<div class="notice">아직 모둠이 없습니다. 팀/PIN 생성을 눌러 주세요.</div>';
    return;
  }
  $('teams').innerHTML = teams.map(team => {
    const holder = team.players.find(p => p.id === team.bombHolderId);
    const rep = team.players.find(p => p.id === team.representativeId);
    const words = team.prelimWords || [];
    return `
      <div class="card team-card teacher-team-card ${team.prelimDone ? 'done-team' : ''}">
        <div class="teacher-team-head">
          <div>
            <h3>${escapeHtml(team.name)}</h3>
            <div class="pin">${team.pin}</div>
          </div>
          <div class="teacher-team-status">
            <div><b>대표:</b> ${rep ? `🏆 ${escapeHtml(rep.name)}` : '-'}</div>
            <div><b>현재 폭탄:</b> ${holder && !team.prelimDone ? `💣 ${escapeHtml(holder.name)}` : '-'}</div>
            <div><b>남은 시간:</b> <span class="timer" data-ends-at="${team.prelimEndsAt || ''}">${formatRemaining(team.prelimEndsAt)}</span></div>
          </div>
        </div>
        ${room.status === 'prelim' ? renderTeacherPrelimBoard(team) : ''}
        <p><b>주제:</b> ${team.currentCategory ? escapeHtml(team.currentCategory.question) : '-'}</p>
        <div class="team-action-row">
          <button class="small-btn danger" data-action="explode" data-team-id="${team.id}" ${room.status !== 'prelim' || team.prelimDone ? 'disabled' : ''}>이 모둠 폭탄 터뜨리기</button>
          <button class="small-btn" data-action="restart" data-team-id="${team.id}" ${room.status !== 'prelim' || team.prelimDone ? 'disabled' : ''}>이 모둠 타이머 재시작</button>
        </div>
        <h4>참가자</h4>
        <ul class="player-list compact-player-list">
          ${team.players.map(p => `<li class="${p.id === team.bombHolderId && !team.prelimDone ? 'teacher-active-player' : ''}"><span>${p.id === team.bombHolderId && !team.prelimDone ? '💣 ' : ''}${escapeHtml(p.name)} ${p.isFinalist ? '🏆' : ''}</span><span>결승 ${p.finalScore} / 예측 ${p.predictionScore}</span></li>`).join('') || '<li>대기 중</li>'}
        </ul>
        <h4>나온 단어</h4>
        <div class="word-cloud">${words.slice(-12).map(w => `<span>${escapeHtml(w.word)}<small>${escapeHtml(w.playerName)}</small></span>`).join('') || '<span class="empty-word">아직 없음</span>'}</div>
      </div>
    `;
  }).join('');
}

function renderTeacherPrelimBoard(team) {
  const members = team.players || [];
  const words = team.prelimWords || [];
  return `
    <div class="teacher-live-board">
      <div class="teacher-live-topic">${escapeHtml(team.currentCategory?.question || '주제 대기')}</div>
      <div class="teacher-live-timer timer" data-ends-at="${team.prelimEndsAt || ''}">${formatRemaining(team.prelimEndsAt)}</div>
      <div class="teacher-live-stage">
        ${members.map((member, index) => renderTeacherSeat(member, team, index, members.length)).join('')}
        <div class="teacher-live-center">
          <div class="small">나온 단어</div>
          <strong>${words.length}개</strong>
        </div>
      </div>
    </div>
  `;
}

function renderTeacherSeat(member, team, index, total) {
  const isHolder = member.id === team.bombHolderId && !team.prelimDone;
  return `
    <div class="teacher-live-seat ${isHolder ? 'holder' : ''}" style="${seatPositionStyle(index, total)}">
      ${isHolder ? '<span class="teacher-mini-bomb">💣</span>' : ''}
      <span class="teacher-seat-avatar">${escapeHtml((member.name || '?').slice(0, 1))}</span>
      <span class="teacher-seat-name">${escapeHtml(member.name)}</span>
    </div>
  `;
}

function seatPositionStyle(index, total) {
  const count = Math.max(1, total || 1);
  const angle = (-Math.PI / 2) + (index * (Math.PI * 2 / count));
  const radiusX = count <= 3 ? 37 : 42;
  const radiusY = count <= 3 ? 33 : 36;
  const left = 50 + Math.cos(angle) * radiusX;
  const top = 52 + Math.sin(angle) * radiusY;
  return `left:${left}%; top:${top}%; transform: translate(-50%, -50%);`;
}

function bindTeamButtons() {
  document.querySelectorAll('[data-action="explode"]').forEach(btn => {
    btn.onclick = () => socket.emit('teacher:explodeTeamBomb', { roomCode, teamId: btn.dataset.teamId });
  });
  document.querySelectorAll('[data-action="restart"]').forEach(btn => {
    btn.onclick = () => socket.emit('teacher:restartTeamBomb', { roomCode, teamId: btn.dataset.teamId });
  });
}

function renderFinal() {
  const finalists = room.finalists || [];
  const q = room.currentQuestion;
  const details = (room.lastPredictionDetails && room.lastPredictionDetails.length) ? room.lastPredictionDetails : (room.predictionDetails || []);
  const votersTotal = room.teams.flatMap(t => t.players).filter(p => !p.isFinalist).length;
  const voted = room.predictionDetails?.length || 0;
  $('finalMain').innerHTML = `
    <div class="row">
      <span class="badge">단계: ${statusLabel(room.status)}</span>
      <span class="badge">예측: ${voted}/${votersTotal}</span>
      ${room.lastFinalFirstWinnerId ? `<span class="badge winner-badge">정답자: ${escapeHtml(playerName(room.lastFinalFirstWinnerId))}</span>` : ''}
    </div>
    ${room.status === 'finished' ? renderFinalWinners() : ''}
    ${room.status === 'final_predict' ? '<div class="notice">탈락자 화면에 “이번 문제는 누가 맞힐까요?”가 표시됩니다. 전원이 선택하면 문제가 자동 공개됩니다.</div>' : ''}
    ${q && room.status !== 'final_predict' ? `<div class="question">${escapeHtml(q.question)}</div>` : ''}
    ${room.finalResultMessage ? `<div class="notice ok">${escapeHtml(room.finalResultMessage)}</div>` : ''}
    <table class="table">
      <thead><tr><th>대표</th><th>모둠</th><th>결승점수</th><th>예측표</th><th>답안</th></tr></thead>
      <tbody>
        ${finalists.map(f => {
          const team = room.teams.find(t => t.id === f.teamId);
          const voters = details.filter(d => d.predictedId === f.id);
          const ans = room.finalAnswers?.[f.id];
          return `<tr class="${room.lastFinalFirstWinnerId === f.id ? 'winner-row' : ''}">
            <td>${escapeHtml(f.name)}</td>
            <td>${team ? escapeHtml(team.name) : '-'}</td>
            <td>${f.finalScore}</td>
            <td>${voters.map(v => `<span class="voter-chip ${v.awarded ? 'awarded-chip' : ''}">${escapeHtml(v.predictorName)}</span>`).join(' ') || '<span class="small">없음</span>'}</td>
            <td>${ans ? `${escapeHtml(ans.answer)} / ${ans.correct ? '정답' : '오답'}` : '-'}</td>
          </tr>`;
        }).join('') || '<tr><td colspan="5">결승 대표가 아직 없습니다.</td></tr>'}
      </tbody>
    </table>
  `;
}


function renderFinalWinners() {
  const winners = room.finalWinners || [];
  const predictionWinners = room.predictionWinners || [];
  const winnerLabel = winners.length > 1 ? '공동 우승자' : '최종 우승자';
  return `
    <div class="teacher-winner-panel">
      <div class="fanfare-icon">🎊</div>
      <h2>${winnerLabel}</h2>
      <div class="final-winner-names">${winners.length ? winners.map(w => escapeHtml(w.name)).join(', ') : '아직 없음'}</div>
      <p class="small">결승 점수 ${winners.length ? Math.max(...winners.map(w => Number(w.finalScore) || 0)) : 0}점</p>
      ${predictionWinners.length ? `<p><b>예측왕:</b> ${predictionWinners.map(w => escapeHtml(w.name)).join(', ')} (${Math.max(...predictionWinners.map(w => Number(w.predictionScore) || 0))}점)</p>` : ''}
    </div>
  `;
}

function renderRanks() {
  const players = room.teams.flatMap(t => t.players).filter(p => !p.isFinalist).sort((a, b) => b.predictionScore - a.predictionScore);
  $('predictionRank').innerHTML = `<ol>${players.map(p => `<li>${escapeHtml(p.name)} - ${p.predictionScore}점</li>`).join('') || '<li>아직 예측 점수가 없습니다.</li>'}</ol>`;
}

function renderLogs() {
  $('logs').innerHTML = (room.logs || []).map(l => `<div>[${new Date(l.at).toLocaleTimeString()}] ${escapeHtml(l.text)}</div>`).join('');
  $('logs').scrollTop = $('logs').scrollHeight;
}

function ensureCountdown() {
  if (countdownInterval) return;
  countdownInterval = setInterval(() => {
    document.querySelectorAll('.timer').forEach(el => {
      el.textContent = formatRemaining(Number(el.dataset.endsAt));
    });
  }, 300);
}

function formatRemaining(endsAt) {
  if (!endsAt) return '-';
  const ms = Number(endsAt) - Date.now();
  if (ms <= 0) return '폭발 대기';
  const totalSeconds = Math.ceil(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function playerName(playerId) {
  for (const team of room.teams || []) {
    const p = team.players.find(x => x.id === playerId);
    if (p) return p.name;
  }
  return '알 수 없음';
}

function statusLabel(s) {
  return {
    setup: '설정', waiting: '입장 대기', prelim: '예선 진행', prelim_done: '예선 종료',
    final_predict: '결승 예측', final_question: '결승 문제 공개', final_result: '결승 결과', finished: '종료'
  }[s] || s;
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
