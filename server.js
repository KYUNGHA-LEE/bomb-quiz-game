const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '1mb' }));
app.use(express.static('public'));
app.get('/teacher/:roomCode', (req, res) => res.sendFile(__dirname + '/public/teacher.html'));
app.get('/join/:roomCode', (req, res) => res.sendFile(__dirname + '/public/join.html'));
app.get('/create', (req, res) => res.sendFile(__dirname + '/public/create.html'));
app.get('/', (req, res) => res.redirect('/create'));

const rooms = new Map();
const roomAlphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const idAlphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
const PRELIM_DEFAULT_SECONDS = 180;
const FINAL_RESULT_SECONDS = 4;
const FINAL_WIN_POINTS = 10;
const FINAL_WRONG_PENALTY = 10;
const PREDICTION_POINTS = 10;

function randomCode(length, alphabet) {
  let out = '';
  for (let i = 0; i < length; i++) out += alphabet[crypto.randomInt(0, alphabet.length)];
  return out;
}

function makePin(existingPins) {
  let pin;
  do pin = String(Math.floor(1000 + Math.random() * 9000)); while (existingPins.has(pin));
  existingPins.add(pin);
  return pin;
}

function createRoom() {
  let code;
  do code = randomCode(6, roomAlphabet); while (rooms.has(code));
  const room = {
    code,
    status: 'setup',
    teamCount: 0,
    teams: [],
    players: {},
    questions: [],
    prelimQuestions: [],
    finalQuestions: [],
    currentQuestion: null,
    finalQuestionIndex: -1,
    finalists: [],
    finalAnswers: {},
    finalPredictions: {},
    predictionLocked: false,
    lastFinalFirstWinnerId: null,
    lastPredictionDetails: [],
    finalResultMessage: '',
    logs: [],
    _teamTimers: new Map(),
    _finalTimer: null
  };
  rooms.set(code, room);
  return room;
}

function publicRoom(room) {
  return {
    code: room.code,
    status: room.status,
    teamCount: room.teamCount,
    teams: room.teams.map(t => ({
      id: t.id,
      name: t.name,
      pin: t.pin,
      score: t.score,
      players: t.players.map(pid => playerPublic(room.players[pid])).filter(Boolean),
      bombHolderId: t.bombHolderId,
      prelimDone: Boolean(t.prelimDone),
      representativeId: t.representativeId || null,
      representativeName: room.players[t.representativeId]?.name || null,
      currentCategory: sanitizeQuestion(t.currentCategory),
      prelimEndsAt: t.prelimEndsAt || null,
      prelimWords: t.prelimWords || []
    })),
    questionsCount: room.questions.length,
    prelimCount: room.prelimQuestions.length,
    finalCount: room.finalQuestions.length,
    currentQuestion: sanitizeQuestion(room.currentQuestion),
    finalQuestionIndex: room.finalQuestionIndex,
    finalists: room.finalists.map(pid => playerPublic(room.players[pid])).filter(Boolean),
    finalAnswers: room.finalAnswers,
    finalPredictions: room.finalPredictions,
    predictionDetails: getPredictionDetails(room),
    lastPredictionDetails: room.lastPredictionDetails || [],
    predictionLocked: room.predictionLocked,
    lastFinalFirstWinnerId: room.lastFinalFirstWinnerId || null,
    finalResultMessage: room.finalResultMessage || '',
    finalWinners: getFinalWinners(room),
    predictionWinners: getPredictionWinners(room),
    logs: room.logs.slice(-40)
  };
}


function getFinalWinners(room) {
  const finalists = (room.finalists || []).map(pid => room.players[pid]).filter(Boolean);
  if (!finalists.length) return [];
  const maxScore = Math.max(...finalists.map(p => Number(p.finalScore) || 0));
  return finalists.filter(p => Number(p.finalScore) === maxScore).map(playerPublic);
}

function getPredictionWinners(room) {
  const players = Object.values(room.players || {}).filter(p => !p.isFinalist);
  if (!players.length) return [];
  const maxScore = Math.max(...players.map(p => Number(p.predictionScore) || 0));
  return players.filter(p => Number(p.predictionScore) === maxScore).map(playerPublic);
}

function playerPublic(p) {
  if (!p) return null;
  return {
    id: p.id,
    name: p.name,
    teamId: p.teamId,
    finalScore: p.finalScore,
    predictionScore: p.predictionScore,
    isFinalist: p.isFinalist
  };
}

function sanitizeQuestion(q) {
  if (!q) return null;
  return {
    id: q.id,
    round: q.round,
    type: q.type,
    question: q.question,
    options: q.options,
    timeLimit: q.timeLimit,
    explanation: q.explanation
  };
}


function buildPlayerState(room, player) {
  const team = room.teams.find(t => t.id === player.teamId);
  const isFinalist = room.finalists.includes(player.id);
  const isBombHolder = room.status === 'prelim' && team?.bombHolderId === player.id && !team?.prelimDone;
  return {
    player: playerPublic(player),
    roomCode: room.code,
    status: room.status,
    team: team ? {
      id: team.id,
      name: team.name,
      score: team.score,
      players: team.players.map(pid => playerPublic(room.players[pid])).filter(Boolean),
      bombHolderId: team.bombHolderId,
      prelimDone: Boolean(team.prelimDone),
      representativeId: team.representativeId || null,
      representativeName: room.players[team.representativeId]?.name || null,
      currentCategory: sanitizeQuestion(team.currentCategory),
      prelimEndsAt: team.prelimEndsAt || null,
      prelimWords: team.prelimWords || []
    } : null,
    isBombHolder,
    isFinalist,
    isPredictionPlayer: room.status === 'final_predict' && !isFinalist,
    currentQuestion: room.status === 'prelim' ? sanitizeQuestion(team?.currentCategory) : sanitizeQuestion(room.currentQuestion),
    finalists: room.finalists.map(pid => playerPublic(room.players[pid])).filter(Boolean),
    finalAnswers: room.finalAnswers,
    finalPredictions: room.finalPredictions,
    predictionLocked: room.predictionLocked,
    lastFinalFirstWinnerId: room.lastFinalFirstWinnerId || null,
    finalResultMessage: room.finalResultMessage || '',
    finalWinners: getFinalWinners(room),
    predictionWinners: getPredictionWinners(room)
  };
}

function emitRoom(room) {
  io.to(`room:${room.code}`).emit('room:update', publicRoom(room));
  for (const playerId of Object.keys(room.players)) {
    const p = room.players[playerId];
    io.to(`player:${playerId}`).emit('player:update', buildPlayerState(room, p));
  }
}

function addLog(room, text) {
  room.logs.push({ at: new Date().toISOString(), text });
}

function clearTeamTimer(room, teamId) {
  const timer = room._teamTimers.get(teamId);
  if (timer) clearTimeout(timer);
  room._teamTimers.delete(teamId);
}

function clearAllTimers(room) {
  for (const timer of room._teamTimers.values()) clearTimeout(timer);
  room._teamTimers.clear();
  if (room._finalTimer) clearTimeout(room._finalTimer);
  room._finalTimer = null;
}

function scheduleTeamExplosion(room, team) {
  clearTeamTimer(room, team.id);
  if (!team.prelimEndsAt) return;
  const delay = Math.max(0, team.prelimEndsAt - Date.now());
  const timer = setTimeout(() => {
    const currentRoom = rooms.get(room.code);
    const currentTeam = currentRoom?.teams.find(t => t.id === team.id);
    if (!currentRoom || !currentTeam || currentRoom.status !== 'prelim' || currentTeam.prelimDone) return;
    explodeTeamBomb(currentRoom, currentTeam, 'timer');
    emitRoom(currentRoom);
  }, delay);
  room._teamTimers.set(team.id, timer);
}

function moveBombToNextPlayer(room, team, currentPlayerId) {
  if (!team?.players?.length) return null;
  const index = team.players.indexOf(currentPlayerId);
  const nextIndex = ((index >= 0 ? index : 0) + 1) % team.players.length;
  team.bombHolderId = team.players[nextIndex];
  return room.players[team.bombHolderId] || null;
}

function explodeTeamBomb(room, team, reason = 'timer') {
  if (!team || team.prelimDone) return;
  clearTeamTimer(room, team.id);
  const holder = room.players[team.bombHolderId] || team.players.map(pid => room.players[pid]).find(Boolean);
  if (!holder) return;
  team.representativeId = holder.id;
  team.prelimDone = true;
  team.currentCategory = null;
  team.prelimEndsAt = null;
  holder.isFinalist = true;
  if (!room.finalists.includes(holder.id)) room.finalists.push(holder.id);
  addLog(room, `${team.name} 폭탄 폭발! ${holder.name}님이 결승 대표로 확정되었습니다.${reason === 'manual' ? ' (수동)' : ''}`);
  finishPrelimIfAllTeamsDone(room);
}

function finishPrelimIfAllTeamsDone(room) {
  const activeTeams = room.teams.filter(t => t.players.length > 0);
  if (activeTeams.length > 0 && activeTeams.every(t => t.prelimDone)) {
    room.status = 'prelim_done';
    room.currentQuestion = null;
    addLog(room, '모든 모둠 대표가 확정되었습니다. 이제 결승을 시작할 수 있습니다.');
  }
}

function normalizeAnswer(value) {
  return String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}


function parseAnswerList(value) {
  return String(value || '')
    .split('|')
    .join(',')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
}

function uniqueList(values) {
  const seen = new Set();
  const out = [];
  for (const value of values || []) {
    const key = normalizeAnswer(value);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(String(value).trim());
  }
  return out;
}

function isRelayWordAccepted(room, question, word) {
  const normalized = normalizeAnswer(word);
  const valid = question.validAnswers || [];
  if (valid.some(item => normalizeAnswer(item) === normalized)) return { ok: true, type: 'valid' };
  return { ok: false, type: 'unknown', message: '미리 저장된 인정 목록에 없는 단어입니다. 선생님에게 확인해 주세요.' };
}

function isCorrect(q, submitted) {
  if (!q) return false;
  const sub = normalizeAnswer(submitted);
  if (q.type === 'multiple') return sub === normalizeAnswer(q.answer);
  const answers = [q.answer, ...(q.acceptableAnswers || [])].map(normalizeAnswer).filter(Boolean);
  return answers.includes(sub);
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '"' && inQuotes && next === '"') { cell += '"'; i++; }
    else if (ch === '"') inQuotes = !inQuotes;
    else if (ch === ',' && !inQuotes) { row.push(cell); cell = ''; }
    else if ((ch === '\n' || ch === '\r') && !inQuotes) {
      if (ch === '\r' && next === '\n') i++;
      row.push(cell);
      if (row.some(v => String(v).trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  row.push(cell);
  if (row.some(v => String(v).trim() !== '')) rows.push(row);
  return rows;
}

function csvToQuestions(csv) {
  const rows = parseCsv(csv);
  if (rows.length < 2) throw new Error('CSV에 헤더와 문제 행이 필요합니다.');
  const headers = rows[0].map(h => h.trim());
  const idx = Object.fromEntries(headers.map((h, i) => [h, i]));
  const required = ['id', 'round', 'type', 'question', 'answer'];
  for (const h of required) if (!(h in idx)) throw new Error(`필수 열이 없습니다: ${h}`);
  const questions = [];
  const errors = [];
  rows.slice(1).forEach((r, n) => {
    const get = (name) => String(r[idx[name]] ?? '').trim();
    const q = {
      id: get('id') || `Q${String(n + 1).padStart(3, '0')}`,
      round: get('round') || '공통',
      type: get('type') || 'short',
      question: get('question'),
      options: { A: get('optionA'), B: get('optionB'), C: get('optionC'), D: get('optionD') },
      answer: get('answer') || '자유입력',
      acceptableAnswers: parseAnswerList(get('acceptableAnswers')),
      validAnswers: uniqueList([...(parseAnswerList(get('validAnswers'))), ...(get('round') === '예선' ? parseAnswerList(get('acceptableAnswers')) : [])]),
      ambiguousAnswers: uniqueList(parseAnswerList(get('ambiguousAnswers'))),
      explanation: get('explanation'),
      timeLimit: Number(get('timeLimit')) || PRELIM_DEFAULT_SECONDS
    };
    if (!['multiple', 'short'].includes(q.type)) errors.push(`${q.id}: type은 multiple 또는 short여야 합니다.`);
    if (!q.question) errors.push(`${q.id}: question이 비어 있습니다.`);
    if (q.type === 'multiple') {
      q.answer = q.answer.toUpperCase();
      if (!['A', 'B', 'C', 'D'].includes(q.answer)) errors.push(`${q.id}: 객관식 answer는 A/B/C/D 중 하나여야 합니다.`);
      if (!q.options.A || !q.options.B) errors.push(`${q.id}: 객관식은 최소 optionA, optionB가 필요합니다.`);
    }
    questions.push(q);
  });
  return { questions, errors };
}

function getPredictionDetails(room) {
  return Object.entries(room.finalPredictions || {}).map(([predictorId, predictedId]) => {
    const predictor = room.players[predictorId];
    const predicted = room.players[predictedId];
    return {
      predictorId,
      predictorName: predictor?.name || '알 수 없음',
      predictorTeamName: room.teams.find(t => t.id === predictor?.teamId)?.name || '-',
      predictedId,
      predictedName: predicted?.name || '알 수 없음',
      awarded: false
    };
  });
}

function revealFinalQuestion(room, forced = false) {
  if (!room || room.status !== 'final_predict') return;
  room.predictionLocked = true;
  room.status = 'final_question';
  room.finalAnswers = {};
  room.lastFinalFirstWinnerId = null;
  room.finalResultMessage = '';
  addLog(room, forced ? '선생님이 결승 문제를 강제로 공개했습니다.' : '예측이 모두 끝나 결승 문제가 자동 공개되었습니다.');
}

function predictionPlayers(room) {
  return Object.values(room.players).filter(p => !room.finalists.includes(p.id));
}

function maybeAutoRevealFinalQuestion(room) {
  if (room.status !== 'final_predict') return;
  const voters = predictionPlayers(room);
  if (voters.length === 0 || voters.every(p => room.finalPredictions[p.id])) {
    revealFinalQuestion(room, false);
  }
}

function awardPredictionPoints(room, firstWinnerId) {
  const details = getPredictionDetails(room).map(item => ({ ...item }));
  if (!firstWinnerId) {
    room.lastPredictionDetails = details;
    return;
  }
  for (const item of details) {
    const predictor = room.players[item.predictorId];
    if (!predictor) continue;
    if (item.predictedId === firstWinnerId) {
      predictor.predictionScore += PREDICTION_POINTS;
      item.awarded = true;
      item.awardedPoints = PREDICTION_POINTS;
    } else {
      item.awarded = false;
      item.awardedPoints = 0;
    }
  }
  room.lastPredictionDetails = details;
}

function scheduleNextFinal(room) {
  if (room._finalTimer) clearTimeout(room._finalTimer);
  room._finalTimer = setTimeout(() => {
    const currentRoom = rooms.get(room.code);
    if (!currentRoom || currentRoom.status !== 'final_result') return;
    moveToNextFinalPredictOrFinish(currentRoom);
    emitRoom(currentRoom);
  }, FINAL_RESULT_SECONDS * 1000);
}

function finishFinalQuestion(room, winnerId = null, message = '') {
  if (room.status !== 'final_question') return;
  room.status = 'final_result';
  room.lastFinalFirstWinnerId = winnerId;
  room.finalResultMessage = message;
  awardPredictionPoints(room, winnerId);
  addLog(room, message || '결승 문제 결과가 확정되었습니다.');
  scheduleNextFinal(room);
}

function allFinalistsAnswered(room) {
  return room.finalists.length > 0 && room.finalists.every(pid => room.finalAnswers[pid]);
}

function moveToNextFinalPredictOrFinish(room) {
  if (room._finalTimer) clearTimeout(room._finalTimer);
  room._finalTimer = null;
  room.finalQuestionIndex += 1;
  if (room.finalQuestionIndex >= room.finalQuestions.length) {
    room.status = 'finished';
    room.currentQuestion = null;
    room.finalAnswers = {};
    room.finalPredictions = {};
    room.predictionLocked = true;
    const winners = getFinalWinners(room);
    const winnerText = winners.length ? winners.map(w => w.name).join(', ') : '없음';
    const winnerLabel = winners.length > 1 ? '공동 우승자' : '최종 우승자';
    room.finalResultMessage = `${winnerLabel}: ${winnerText}`;
    addLog(room, `게임이 종료되었습니다. ${winnerLabel}: ${winnerText}`);
    return;
  }
  room.status = 'final_predict';
  room.currentQuestion = room.finalQuestions[room.finalQuestionIndex];
  room.finalAnswers = {};
  room.finalPredictions = {};
  room.predictionLocked = false;
  room.lastFinalFirstWinnerId = null;
  room.lastPredictionDetails = [];
  room.finalResultMessage = '';
  addLog(room, `결승 ${room.finalQuestionIndex + 1}번 예측을 시작했습니다.`);
  maybeAutoRevealFinalQuestion(room);
}

app.post('/api/rooms', (req, res) => {
  const room = createRoom();
  res.json({ code: room.code, teacherUrl: `/teacher/${room.code}`, joinUrl: `/join/${room.code}` });
});

io.on('connection', (socket) => {
  socket.on('teacher:join', ({ roomCode }) => {
    const room = rooms.get(roomCode);
    if (!room) return socket.emit('error:message', '방을 찾을 수 없습니다.');
    socket.join(`room:${room.code}`);
    socket.emit('room:update', publicRoom(room));
  });

  socket.on('teacher:setupTeams', ({ roomCode, teamCount }) => {
    const room = rooms.get(roomCode);
    if (!room) return;
    clearAllTimers(room);
    const count = Math.max(2, Math.min(8, Number(teamCount) || 4));
    const pins = new Set();
    room.teamCount = count;
    room.teams = Array.from({ length: count }, (_, i) => ({
      id: `team${i + 1}`,
      name: `${i + 1}모둠`,
      pin: makePin(pins),
      score: 0,
      players: [],
      bombHolderId: null,
      prelimDone: false,
      representativeId: null,
      currentCategory: null,
      prelimEndsAt: null,
      prelimWords: []
    }));
    room.players = {};
    room.finalists = [];
    room.finalAnswers = {};
    room.finalPredictions = {};
    room.status = 'waiting';
    addLog(room, `${count}개 모둠을 생성했습니다.`);
    emitRoom(room);
  });

  socket.on('teacher:loadQuestionsCsv', ({ roomCode, csvText }) => {
    const room = rooms.get(roomCode);
    if (!room) return;
    try {
      const { questions, errors } = csvToQuestions(csvText);
      room.questions = questions;
      room.prelimQuestions = questions.filter(q => q.round === '예선' || q.round === '공통');
      room.finalQuestions = questions.filter(q => q.round === '결승' || q.round === '공통');
      if (room.prelimQuestions.length === 0) room.prelimQuestions = questions;
      if (room.finalQuestions.length === 0) room.finalQuestions = questions;
      addLog(room, `문제 ${questions.length}개를 불러왔습니다. 오류 ${errors.length}개.`);
      socket.emit('teacher:questionLoadResult', { ok: errors.length === 0, errors, count: questions.length, prelim: room.prelimQuestions.length, final: room.finalQuestions.length });
      emitRoom(room);
    } catch (e) {
      socket.emit('teacher:questionLoadResult', { ok: false, errors: [e.message], count: 0, prelim: 0, final: 0 });
    }
  });


  socket.on('player:join', ({ roomCode, name, pin }) => {
    const room = rooms.get(roomCode);
    if (!room) return socket.emit('error:message', '방을 찾을 수 없습니다.');
    const team = room.teams.find(t => t.pin === String(pin).trim());
    if (!team) return socket.emit('error:message', 'PIN code가 올바르지 않습니다.');
    const player = {
      id: randomCode(10, idAlphabet),
      name: String(name || '').trim() || '이름없음',
      teamId: team.id,
      finalScore: 0,
      predictionScore: 0,
      isFinalist: false
    };
    room.players[player.id] = player;
    team.players.push(player.id);
    if (!team.bombHolderId) team.bombHolderId = player.id;
    socket.join(`room:${room.code}`);
    socket.join(`player:${player.id}`);
    socket.data.playerId = player.id;
    socket.emit('player:joined', { playerId: player.id, state: buildPlayerState(room, player) });
    addLog(room, `${player.name}님이 ${team.name}에 입장했습니다.`);
    emitRoom(room);
  });

  socket.on('player:resume', ({ roomCode, playerId }) => {
    const room = rooms.get(roomCode);
    const player = room?.players[playerId];
    if (!room || !player) return;
    socket.join(`room:${room.code}`);
    socket.join(`player:${player.id}`);
    socket.data.playerId = player.id;
    socket.emit('player:update', buildPlayerState(room, player));
  });

  socket.on('teacher:startPrelim', ({ roomCode }) => {
    const room = rooms.get(roomCode);
    if (!room || room.prelimQuestions.length === 0) return;
    const emptyLists = room.prelimQuestions.filter(q => !(q.validAnswers || []).length);
    if (emptyLists.length) return socket.emit('error:message', `인정 목록이 비어 있는 예선 주제가 있습니다: ${emptyLists.map(q => q.question).join(', ')}`);
    clearAllTimers(room);
    room.status = 'prelim';
    room.finalists = [];
    room.finalAnswers = {};
    room.finalPredictions = {};
    room.lastPredictionDetails = [];
    room.lastFinalFirstWinnerId = null;
    room.finalResultMessage = '';
    Object.values(room.players).forEach(p => {
      p.isFinalist = false;
      p.finalScore = 0;
      p.predictionScore = 0;
    });
    const sharedPrelimCategory = room.prelimQuestions[0];
    room.teams.forEach((team) => {
      team.score = 0;
      team.representativeId = null;
      team.prelimDone = team.players.length === 0;
      team.bombHolderId = team.bombHolderId || team.players[0] || null;
      // 예선은 모든 모둠이 같은 주제를 동시에 풉니다.
      // 나온 단어와 중복 검사는 모둠별로 따로 관리합니다.
      team.currentCategory = sharedPrelimCategory;
      team.prelimWords = [];
      const seconds = Number(team.currentCategory?.timeLimit) || PRELIM_DEFAULT_SECONDS;
      team.prelimEndsAt = team.prelimDone ? null : Date.now() + seconds * 1000;
      if (!team.prelimDone) scheduleTeamExplosion(room, team);
    });
    addLog(room, `예선을 시작했습니다. 모든 모둠의 주제는 “${sharedPrelimCategory?.question || '주제'}”입니다. 나온 단어는 모둠별로 따로 관리됩니다.`);
    emitRoom(room);
  });

  socket.on('player:answer', ({ roomCode, playerId, answer }) => {
    const room = rooms.get(roomCode);
    const player = room?.players[playerId];
    if (!room || !player) return;

    if (room.status === 'prelim') {
      const team = room.teams.find(t => t.id === player.teamId);
      if (!team || team.prelimDone) return;
      if (team.bombHolderId !== player.id) return socket.emit('error:message', '현재 폭탄 보유자만 입력할 수 있습니다.');
      const word = String(answer || '').trim();
      if (!word) return socket.emit('error:message', '단어를 입력해 주세요.');
      const normalized = normalizeAnswer(word);
      if ((team.prelimWords || []).some(item => normalizeAnswer(item.word) === normalized)) {
        return socket.emit('error:message', '우리 모둠에서 이미 나온 단어입니다. 다른 단어를 입력하세요.');
      }
      const check = isRelayWordAccepted(room, team.currentCategory, word);
      if (!check.ok) return socket.emit('error:message', check.message);
      team.prelimWords.push({ playerId: player.id, playerName: player.name, word, at: Date.now() });
      const nextHolder = moveBombToNextPlayer(room, team, player.id);
      addLog(room, `${team.name} ${player.name}: ${word} → 폭탄이 ${nextHolder?.name || '다음 사람'}님에게 이동`);
      emitRoom(room);
      return;
    }

    if (room.status === 'final_question') {
      if (!room.currentQuestion) return;
      if (!room.finalists.includes(player.id)) return socket.emit('error:message', '결승 대표만 답할 수 있습니다.');
      if (room.finalAnswers[player.id]) return socket.emit('error:message', '이미 답을 제출했습니다.');
      const correct = isCorrect(room.currentQuestion, answer);
      room.finalAnswers[player.id] = { playerId: player.id, answer, correct, at: Date.now() };
      if (correct) {
        player.finalScore += FINAL_WIN_POINTS;
        const team = room.teams.find(t => t.id === player.teamId);
        if (team) team.score += FINAL_WIN_POINTS;
        finishFinalQuestion(room, player.id, `${player.name}님이 가장 먼저 정답을 제출했습니다. +${FINAL_WIN_POINTS}점`);
      } else {
        player.finalScore -= FINAL_WRONG_PENALTY;
        const team = room.teams.find(t => t.id === player.teamId);
        if (team) team.score -= FINAL_WRONG_PENALTY;
        addLog(room, `${player.name} 결승 오답. -${FINAL_WRONG_PENALTY}점`);
        if (allFinalistsAnswered(room)) {
          finishFinalQuestion(room, null, '이번 결승 문제는 정답자가 없습니다.');
        }
      }
      emitRoom(room);
    }
  });

  socket.on('teacher:explodeTeamBomb', ({ roomCode, teamId }) => {
    const room = rooms.get(roomCode);
    const team = room?.teams.find(t => t.id === teamId);
    if (!room || room.status !== 'prelim' || !team) return;
    explodeTeamBomb(room, team, 'manual');
    emitRoom(room);
  });

  socket.on('teacher:restartTeamBomb', ({ roomCode, teamId }) => {
    const room = rooms.get(roomCode);
    const team = room?.teams.find(t => t.id === teamId);
    if (!room || room.status !== 'prelim' || !team || team.prelimDone) return;
    const seconds = Number(team.currentCategory?.timeLimit) || PRELIM_DEFAULT_SECONDS;
    team.prelimEndsAt = Date.now() + seconds * 1000;
    scheduleTeamExplosion(room, team);
    addLog(room, `${team.name} 폭탄 타이머를 다시 시작했습니다.`);
    emitRoom(room);
  });

  socket.on('teacher:startFinal', ({ roomCode }) => {
    const room = rooms.get(roomCode);
    if (!room || room.finalQuestions.length === 0 || room.finalists.length === 0) return;
    if (room._finalTimer) clearTimeout(room._finalTimer);
    room.finalQuestionIndex = 0;
    room.currentQuestion = room.finalQuestions[0];
    room.status = 'final_predict';
    room.finalAnswers = {};
    room.finalPredictions = {};
    room.predictionLocked = false;
    room.lastPredictionDetails = [];
    room.lastFinalFirstWinnerId = null;
    room.finalResultMessage = '';
    addLog(room, '결승을 시작했습니다. 탈락자는 이번 문제의 정답자를 예측합니다.');
    maybeAutoRevealFinalQuestion(room);
    emitRoom(room);
  });

  socket.on('player:predict', ({ roomCode, playerId, finalistId }) => {
    const room = rooms.get(roomCode);
    const player = room?.players[playerId];
    if (!room || !player || room.status !== 'final_predict' || room.predictionLocked) return;
    if (room.finalists.includes(playerId)) return socket.emit('error:message', '결승 대표는 예측하지 않습니다.');
    if (!room.finalists.includes(finalistId)) return;
    room.finalPredictions[playerId] = finalistId;
    addLog(room, `${player.name}님이 ${room.players[finalistId]?.name || '대표'}님을 예측했습니다.`);
    maybeAutoRevealFinalQuestion(room);
    emitRoom(room);
  });

  socket.on('teacher:forceShowFinalQuestion', ({ roomCode }) => {
    const room = rooms.get(roomCode);
    if (!room || room.status !== 'final_predict') return;
    revealFinalQuestion(room, true);
    emitRoom(room);
  });

  socket.on('teacher:skipFinalQuestion', ({ roomCode }) => {
    const room = rooms.get(roomCode);
    if (!room) return;
    if (room.status === 'final_predict' || room.status === 'final_question' || room.status === 'final_result') {
      addLog(room, '선생님이 현재 결승 문제를 건너뛰었습니다.');
      moveToNextFinalPredictOrFinish(room);
      emitRoom(room);
    }
  });

  socket.on('teacher:endFinal', ({ roomCode }) => {
    const room = rooms.get(roomCode);
    if (!room) return;
    if (room._finalTimer) clearTimeout(room._finalTimer);
    room.status = 'finished';
    room.currentQuestion = null;
    const winners = getFinalWinners(room);
    const winnerText = winners.length ? winners.map(w => w.name).join(', ') : '없음';
    const winnerLabel = winners.length > 1 ? '공동 우승자' : '최종 우승자';
    room.finalResultMessage = `선생님이 결승을 종료했습니다. ${winnerLabel}: ${winnerText}`;
    addLog(room, `선생님이 결승을 종료했습니다. ${winnerLabel}: ${winnerText}`);
    emitRoom(room);
  });
});

server.listen(PORT, () => {
  console.log(`Bomb quiz server running at http://localhost:${PORT}`);
});
