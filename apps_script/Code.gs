/**
 * EG@IG 연구 페이지 서버 (Google Apps Script 웹 앱)
 *
 * 스프레드시트에 시트 세 개가 필요하다.
 *  - key       : 정답표. A열 file, B열 answer(AI/REAL), C열 type(face/scene), D열 strength. 1행은 머리글.
 *                정답표는 이 시트에만 두고 GitHub에는 올리지 않는다.
 *  - versions  : 버전별 문항 목록. A열 version(1~10), B열 order, C열 file. 1행은 머리글.
 *                배정(assign) 때 그 버전의 파일 40개만 돌려준다. 공개 저장소에는 버전 목록을 두지 않는다.
 *  - responses : 응답 저장. 처음 제출 때 머리글이 자동으로 만들어진다.
 *  - 채점      : 문항별 채점표(응답 1건 = 40행). 제출 때마다 자동으로 붙는다. 정답이 들어 있으므로 시트 밖으로 공유하지 않는다.
 *                기존 응답까지 다시 만들려면 편집기에서 rebuildGraded를 한 번 실행한다.
 *
 * 배포: 확장 프로그램 → Apps Script에 이 파일을 붙여넣기 → 배포 → 새 배포 → 유형 '웹 앱'
 *       실행 사용자 '나', 액세스 권한 '모든 사용자' → 나온 URL을 config.js의 API_URL에 넣는다.
 *
 * 개인정보: Apps Script는 익명 방문자의 IP·계정 정보를 스크립트에 넘기지 않으며, 이 코드도 그런 정보를 기록하지 않는다.
 */

const N_VERSIONS = 10;
const HEADER = ['saved_date', 'pid', 'version', 'score', 'n_trials', 'att_pass', 'duration_sec', 'device', 'screen', 'viewport',
  'age', 'gender', 'genai_freq', 'confidence', 'law_aware', 'source', 'prior_game', 'test', 'trials_json', 'attention_json'];

function sheet_(name) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  return ss.getSheetByName(name) || ss.insertSheet(name);
}

/** 정답표 시트: 이름이 key인 시트, 없으면 A1이 'file'인 첫 시트(CSV를 그대로 불러온 경우). */
function keySheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const named = ss.getSheetByName('key');
  if (named) return named;
  const found = ss.getSheets().find(sh => String(sh.getRange(1, 1).getValue()) === 'file');
  if (found) return found;
  throw new Error('정답표 시트(key)가 없습니다');
}

/** 정답표 전체를 {file: {answer, type, strength}}로 읽는다. */
function readKey_() {
  const key = {};
  const ks = keySheet_();
  if (ks.getLastRow() > 1) {
    ks.getRange(2, 1, ks.getLastRow() - 1, 4).getValues().forEach(r => {
      key[String(r[0])] = { answer: String(r[1]), type: String(r[2]), strength: r[3] };
    });
  }
  return key;
}

// ---------- 채점 탭(실시간 문항별 채점표) ----------
const GRADED_SHEET = '채점';
const GRADED_HEADER = ['응답 번호', '저장 날짜', 'pid', '버전', '기기', '시험 여부', '문항 순서', '이미지 파일',
  '유형', '정답', '강도(AI만)', '응답', '확신도(1~4)', '정답 여부', '응답시간(초)'];
const KO_TYPE = { face: '인물', scene: '장면' };
const KO_ANS = { AI: 'AI', REAL: '실제' };

/** 응답 1건을 채점 탭 행 배열로 바꾼다. info = [응답 번호, 날짜, pid, 버전, 기기, 시험 여부] */
function gradedRows_(info, trials, key) {
  return trials.map(t => {
    const k = key[t.img];
    return info.concat([
      Number(t.n) || '', String(t.img || ''),
      k ? (KO_TYPE[k.type] || k.type) : '',
      k ? (KO_ANS[k.answer] || k.answer) : '정답표에 없음',
      k && k.answer === 'AI' ? k.strength : '',
      KO_ANS[t.choice] || String(t.choice || ''),
      Number(t.conf) || '',
      k ? (k.answer === t.choice ? 'O' : 'X') : '',
      t.rt == null ? '' : Math.round(Number(t.rt) / 10) / 100,
    ]);
  });
}

function writeGraded_(rows) {
  if (!rows.length) return;
  const sh = sheet_(GRADED_SHEET);
  if (sh.getLastRow() === 0) { sh.appendRow(GRADED_HEADER); sh.setFrozenRows(1); }
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, GRADED_HEADER.length).setValues(rows);
}

/** 편집기에서 실행: 채점 탭을 비우고 responses 전체로 다시 만든다. */
function rebuildGraded() {
  const key = readKey_();
  const rs = sheet_('responses');
  const sh = sheet_(GRADED_SHEET);
  sh.clear();
  sh.appendRow(GRADED_HEADER); sh.setFrozenRows(1);
  if (rs.getLastRow() < 2) return;
  const vals = rs.getRange(2, 1, rs.getLastRow() - 1, HEADER.length).getValues();
  let rows = [];
  vals.forEach((r, i) => {
    let trials = [];
    try { trials = JSON.parse(r[18] || '[]'); } catch (e) { trials = []; }
    const date = r[0] instanceof Date ? Utilities.formatDate(r[0], 'Asia/Seoul', 'yyyy-MM-dd') : String(r[0]);
    rows = rows.concat(gradedRows_([i + 1, date, String(r[1]), r[2], String(r[7]), String(r[17])], trials, key));
  });
  writeGraded_(rows);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** versions 시트에서 한 버전의 파일 목록을 order 순으로 읽는다. */
function versionFiles_(version) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('versions');
  if (!sh || sh.getLastRow() < 2) throw new Error('versions 시트가 없습니다');
  return sh.getRange(2, 1, sh.getLastRow() - 1, 3).getValues()
    .filter(r => Number(r[0]) === version)
    .sort((a, b) => Number(a[1]) - Number(b[1]))
    .map(r => String(r[2]));
}

/** GET ?action=assign : 완료자가 가장 적은 버전을 배정하고(동률이면 무작위) 그 버전의 파일 40개를 돌려준다. */
function doGet(e) {
  const action = (e && e.parameter && e.parameter.action) || '';
  if (action !== 'assign') return json_({ ok: false, error: 'unknown action' });
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const counts = new Array(N_VERSIONS).fill(0);
    const sh = sheet_('responses');
    const last = sh.getLastRow();
    if (last > 1) {
      const vals = sh.getRange(2, 3, last - 1, 1).getValues(); // version 열
      vals.forEach(r => { const v = Number(r[0]); if (v >= 1 && v <= N_VERSIONS) counts[v - 1]++; });
    }
    const min = Math.min.apply(null, counts);
    const cand = [];
    counts.forEach((c, i) => { if (c === min) cand.push(i + 1); });
    const version = cand[Math.floor(Math.random() * cand.length)];
    const files = versionFiles_(version);
    if (files.length !== 40) throw new Error('버전 ' + version + ' 문항 수가 40이 아닙니다: ' + files.length);
    return json_({ ok: true, version: version, files: files });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

/** POST(JSON 본문) : 응답 한 줄 저장, 서버에서 채점해 점수만 돌려준다. */
function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const d = JSON.parse(e.postData.contents);
    const key = readKey_();
    const trials = Array.isArray(d.trials) ? d.trials : [];
    let score = 0;
    trials.forEach(t => { if (key[t.img] && key[t.img].answer === t.choice) score++; });
    const att = Array.isArray(d.attention) ? d.attention : [];
    const attPass = att.filter(a => a.pass).length;
    const s = d.survey || {};

    const sh = sheet_('responses');
    if (sh.getLastRow() === 0) sh.appendRow(HEADER);
    sh.appendRow([
      Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd'), // 날짜만 기록
      String(d.pid || ''), Number(d.version) || '', score, trials.length, attPass,
      Number(d.durationSec) || '', String(d.device || ''), String(d.screen || ''), String(d.viewport || ''),
      s.age || '', s.gender || '', s.genai_freq || '', s.confidence || '', s.law_aware || '', s.source || '', s.prior_game || '',
      d.test ? 'TRUE' : 'FALSE', JSON.stringify(trials), JSON.stringify(att),
    ]);
    try { // 채점 탭은 보조 기록: 여기서 오류가 나도 응답 저장과 점수 반환은 그대로 한다
      const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
      writeGraded_(gradedRows_([sh.getLastRow() - 1, today, String(d.pid || ''), Number(d.version) || '',
        String(d.device || ''), d.test ? 'TRUE' : 'FALSE'], trials, key));
    } catch (gErr) { console.error('채점 탭 기록 실패: ' + gErr); }
    return json_({ ok: true, score: score });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}
