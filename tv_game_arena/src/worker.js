import { FC_ZONES, FC_ROLE_DEFS, FC_MIN_PLAYERS, FC_TOTAL_ROUNDS, buildFoodChainRoles, fcCoalitionAlive, fcRoleWins } from "./foodchain_rules.js";
import { yutFaceResult, yutCanShortcut, moveYutPieceForward, moveYutPieceBackward, freshYutPiece } from "./yutstrategy_rules.js";

const ROOM_CODE_RE = /^\/api\/room\/([A-Za-z0-9]{4,8})\/ws$/;
// 海龜湯題庫：跟房間(ROOMS)完全分開的獨立Durable Object，固定用同一個name("global")取得同一個
// 實例，不受任何房間生命週期影響——房間斷線2分鐘會被Cloudflare回收清空(見殭屍遊戲那輪的實測記錄)，
// 但題庫要「永久」保留，所以用它自己的durable storage(this.state.storage)而不是仰賴記憶體欄位。
const LIBRARY_RE = /^\/api\/turtlesoup\/library(\/.*)?$/;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const match = url.pathname.match(ROOM_CODE_RE);
    if (match) {
      const code = match[1].toUpperCase();
      const id = env.ROOMS.idFromName(code);
      const stub = env.ROOMS.get(id);
      return stub.fetch(request);
    }
    if (LIBRARY_RE.test(url.pathname)) {
      const id = env.LIBRARY.idFromName("global");
      const stub = env.LIBRARY.get(id);
      return stub.fetch(request);
    }

    // env.ASSETS.fetch() doesn't honor Range requests (always returns 200 with the full body, no
    // Accept-Ranges header) — Chrome's <video> element gets stuck at readyState 0 indefinitely without
    // proper Range support, so for /videos/ we slice the response ourselves and add the missing header
    if (url.pathname.startsWith("/videos/")) {
      return handleVideoAsset(request, env);
    }
    return env.ASSETS.fetch(request);
  },
};

async function handleVideoAsset(request, env) {
  const rangeHeader = request.headers.get("Range");
  // always fetch with GET (HEAD would come back with no body, but we still need the byte length below) —
  // the response is served from Cloudflare's own asset cache so this is cheap even for repeat range requests
  const fullResponse = await env.ASSETS.fetch(new Request(request.url, { method: "GET" }));
  if (!fullResponse.ok) return fullResponse;
  const contentType = fullResponse.headers.get("Content-Type") || "video/mp4";
  // keep the SAME ETag/Last-Modified on every response (200 or 206) for this asset — Chrome's media
  // pipeline uses If-Range against the ETag to validate that follow-up seek requests still target the same
  // unchanged resource, so an inconsistent or missing ETag on the 206 path can make seeking silently fail
  const etag = fullResponse.headers.get("ETag");
  const lastModified = fullResponse.headers.get("Last-Modified");
  const baseHeaders = { "Content-Type": contentType, "Accept-Ranges": "bytes" };
  if (etag) baseHeaders["ETag"] = etag;
  if (lastModified) baseHeaders["Last-Modified"] = lastModified;

  const buffer = await fullResponse.arrayBuffer();
  const total = buffer.byteLength;
  const isHead = request.method === "HEAD";

  const ifRange = request.headers.get("If-Range");
  const rangeStillValid = !ifRange || !etag || ifRange === etag;

  if (!rangeHeader || !rangeStillValid) {
    return new Response(isHead ? null : buffer, {
      status: 200,
      headers: { ...baseHeaders, "Content-Length": String(total) },
    });
  }

  const rangeMatch = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
  if (!rangeMatch) {
    return new Response(isHead ? null : buffer, {
      status: 200,
      headers: { ...baseHeaders, "Content-Length": String(total) },
    });
  }
  let start = rangeMatch[1] ? parseInt(rangeMatch[1], 10) : 0;
  let end = rangeMatch[2] ? parseInt(rangeMatch[2], 10) : total - 1;
  if (Number.isNaN(start) || start < 0) start = 0;
  if (Number.isNaN(end) || end >= total) end = total - 1;
  if (start > end) {
    return new Response(null, { status: 416, headers: { ...baseHeaders, "Content-Range": `bytes */${total}` } });
  }
  const chunk = buffer.slice(start, end + 1);
  return new Response(isHead ? null : chunk, {
    status: 206,
    headers: {
      ...baseHeaders,
      "Content-Range": `bytes ${start}-${end}/${total}`,
      "Content-Length": String(chunk.byteLength),
    },
  });
}

// ==================== 海龜湯題庫 (PuzzleLibrary Durable Object) ====================
// 跟GameRoom完全獨立的Durable Object，固定用name("global")取得同一個實例，全部裝置共用同一份題庫。
// GameRoom的房間狀態(this.players等等)刻意只存在記憶體裡、房間全員斷線~2分鐘就會被Cloudflare回收清空
// (見殭屍遊戲那輪的實測記錄)——題庫不能有這種風險，所以每次異動都立刻await this.state.storage.put()寫進
// durable storage，重開DO實例(甚至Cloudflare整個回收重建)都讀得回來。
// 資料形狀：{id, title, surface, answer, hints:[{id,text,verdict}], createdAt}[]，一次全部存成單一個
// storage key("puzzles")，不用SQL查詢——這個專案的規模(頂多幾百題)完全不需要分key/分頁存取。
const TS_LIB_MAX_PUZZLES = 300; // 防止無限成長的陽春上限，正常使用不會碰到
const TS_LIB_MAX_HINTS_PER_PUZZLE = 100;

function tsLibClamp(str, max) {
  return String(str || "").slice(0, max).trim();
}
function tsLibValidVerdict(v) {
  return v === "Y" || v === "N" || v === "D";
}

export class PuzzleLibrary {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.puzzles = null; // lazy-loaded，第一個request才真的去讀storage
  }

  async ensureLoaded() {
    if (this.puzzles) return;
    const stored = await this.state.storage.get("puzzles");
    this.puzzles = Array.isArray(stored) ? stored : [];
  }

  async persist() {
    await this.state.storage.put("puzzles", this.puzzles);
  }

  json(data, status = 200) {
    return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
  }

  async fetch(request) {
    await this.ensureLoaded();
    const url = new URL(request.url);
    // 前綴固定是/api/turtlesoup/library，這裡再往下拆剩餘路徑
    const rest = url.pathname.replace(/^\/api\/turtlesoup\/library\/?/, "");
    const segments = rest.split("/").filter(Boolean);

    if (segments.length === 0) {
      if (request.method === "GET") {
        return this.json(this.puzzles);
      }
      if (request.method === "POST") {
        if (this.puzzles.length >= TS_LIB_MAX_PUZZLES) return this.json({ error: "題庫已達上限" }, 400);
        let body;
        try {
          body = await request.json();
        } catch {
          return this.json({ error: "invalid body" }, 400);
        }
        const surface = tsLibClamp(body.surface, 1000);
        const answer = tsLibClamp(body.answer, 1000);
        if (!surface || !answer) return this.json({ error: "湯面跟湯底不能空白" }, 400);
        // 完全不檢查重複——使用者明確要求「一模一樣的問題輸入也沒關係，這個就算了」，不用擋
        const puzzle = {
          id: crypto.randomUUID(),
          title: tsLibClamp(body.title, 60) || "海龜湯",
          surface,
          answer,
          hints: [],
          createdAt: Date.now(),
        };
        this.puzzles.push(puzzle);
        await this.persist();
        return this.json(puzzle, 201);
      }
      return this.json({ error: "method not allowed" }, 405);
    }

    const puzzleId = segments[0];
    const puzzle = this.puzzles.find((p) => p.id === puzzleId);

    if (segments.length === 1) {
      if (request.method === "DELETE") {
        if (!puzzle) return this.json({ error: "not found" }, 404);
        this.puzzles = this.puzzles.filter((p) => p.id !== puzzleId);
        await this.persist();
        return this.json({ ok: true });
      }
      return this.json({ error: "method not allowed" }, 405);
    }

    if (segments[1] === "hints") {
      if (!puzzle) return this.json({ error: "not found" }, 404);

      if (segments.length === 2 && request.method === "POST") {
        if (puzzle.hints.length >= TS_LIB_MAX_HINTS_PER_PUZZLE) return this.json({ error: "建議清單已達上限" }, 400);
        let body;
        try {
          body = await request.json();
        } catch {
          return this.json({ error: "invalid body" }, 400);
        }
        const text = tsLibClamp(body.text, 200);
        if (!text || !tsLibValidVerdict(body.verdict)) return this.json({ error: "invalid hint" }, 400);
        const hint = { id: crypto.randomUUID(), text, verdict: body.verdict };
        puzzle.hints.push(hint);
        await this.persist();
        return this.json(hint, 201);
      }

      if (segments.length === 3 && request.method === "DELETE") {
        const hintId = segments[2];
        const before = puzzle.hints.length;
        puzzle.hints = puzzle.hints.filter((h) => h.id !== hintId);
        if (puzzle.hints.length === before) return this.json({ error: "not found" }, 404);
        await this.persist();
        return this.json({ ok: true });
      }
    }

    return this.json({ error: "not found" }, 404);
  }
}

const RANKS = [1, 2, 3];
const RPS_CHOICES = ["rock", "paper", "scissors"];
function rpsBeats(a, b) {
  return (a === "rock" && b === "scissors") || (a === "scissors" && b === "paper") || (a === "paper" && b === "rock");
}
const CARDS_PER_RANK = 3;

// sword & shield (劍與盾)
const SW_TEAMS = ["verita", "falso"];
const SW_ATTACK_WEAPONS = ["sword", "dualsword"];
function buildSwWeaponPool(teamSize) {
  const total = teamSize * 2;
  const dualsword = Math.round(teamSize * 0.2);
  const shield = Math.round(teamSize * 0.6);
  const barehand = Math.round(teamSize * 0.4);
  let sword = total - dualsword - shield - barehand; // absorb rounding remainder
  if (sword < 0) sword = 0;
  const pool = [];
  for (let i = 0; i < sword; i++) pool.push("sword");
  for (let i = 0; i < dualsword; i++) pool.push("dualsword");
  for (let i = 0; i < shield; i++) pool.push("shield");
  for (let i = 0; i < barehand; i++) pool.push("barehand");
  while (pool.length < total) pool.push("barehand");
  return pool;
}

// horse race (詐欺賽馬)
const HR_TOTAL_ROUNDS = 12;
const HR_TRACK_LENGTH = 20;
const HR_HORSES = 8;
const HR_STARTING_CHIPS = 20;
const HR_MAX_BET_PER_ROUND = 3;
const HR_EXTRA_CLUE_PRICE = 3; // 花寶石換1則額外線索，固定價、不像監禁詐欺賽馬的市場線索是遞增計價

function simulateHorseRace() {
  const positions = {};
  for (let h = 1; h <= HR_HORSES; h++) positions[h] = 0;
  const movements = [];
  for (let r = 0; r < HR_TOTAL_ROUNDS; r++) {
    const roundMove = {};
    for (let h = 1; h <= HR_HORSES; h++) {
      const move = Math.floor(Math.random() * 4); // 0-3
      roundMove[h] = move;
      positions[h] = Math.min(HR_TRACK_LENGTH, positions[h] + move);
    }
    movements.push(roundMove);
  }
  const horseNums = [...Array(HR_HORSES).keys()].map((i) => i + 1);
  const finalRanking = horseNums
    .sort(() => Math.random() - 0.5) // random tiebreak seed
    .sort((a, b) => positions[b] - positions[a]);
  return { movements, finalPositions: { ...positions }, finalRanking };
}

// 線索產生器：分成好幾種「家族」各自負責一種提示句型，每次要一則線索時先隨機選一個家族、
// 再從家族裡隨機選一句實際內容——這樣抽樣才會平均照顧到每一種句型，不會因為某種句型本來就能
// 排列組合出比較多句子，就被抽樣機率蓋過其他句型，確保每一局提示的「花樣」夠多元
function buildHorseClueFamilies(finalRanking) {
  const rankOf = (h) => finalRanking.indexOf(h) + 1;
  const families = [];

  // 家族A：兩匹馬的名次高低比較（正面「X比Y好」+反面「Y贏不過X」兩種講法，同一個事實）
  {
    const list = [];
    for (let x = 1; x <= HR_HORSES; x++) {
      for (let y = 1; y <= HR_HORSES; y++) {
        if (x === y) continue;
        if (rankOf(x) < rankOf(y)) {
          list.push(`${x}號馬的名次比${y}號馬好。`);
          list.push(`${y}號馬贏不過${x}號馬。`);
        }
      }
    }
    families.push(list);
  }

  // 家族B：精確名次（正著數「第N名」+倒著數「倒數第N名」兩種講法）
  // 排除第1、2名：遊戲目標就是猜前兩名，講出「X是第1名」等於直接公布答案(倒數第N名反著算也一樣會踩到)，
  // 不是一般強度的提示，必須擋掉，只保留第3~8名可以被精確點名
  {
    const list = [];
    for (let x = 1; x <= HR_HORSES; x++) {
      if (rankOf(x) <= 2) continue;
      list.push(`${x}號馬是第${rankOf(x)}名。`);
      list.push(`${x}號馬是倒數第${HR_HORSES - rankOf(x) + 1}名。`);
    }
    families.push(list);
  }

  // 家族C：有沒有擠進前K名（K=2,3,4,5都有，不是只有前3名）
  {
    const list = [];
    for (const k of [2, 3, 4, 5]) {
      for (let x = 1; x <= HR_HORSES; x++) {
        list.push(rankOf(x) <= k ? `${x}號馬進了前${k}名。` : `${x}號馬沒有進前${k}名。`);
      }
    }
    families.push(list);
  }

  // 家族D：名次相隔幾名（相隔1名＝緊接在後面，相隔2~3名用「差N個名次」講法）
  {
    const list = [];
    for (let gap = 1; gap <= 3; gap++) {
      for (let r = 1; r <= HR_HORSES - gap; r++) {
        const a = finalRanking[r - 1];
        const b = finalRanking[r - 1 + gap];
        list.push(gap === 1 ? `${b}號馬正好接在${a}號馬後面完賽。` : `${a}號馬跟${b}號馬之間，剛好差${gap}個名次。`);
      }
    }
    families.push(list);
  }

  // 家族E：名次位置上「那匹馬的號碼」大小比較——注意這跟家族A不一樣，家族A比的是「誰名次好」，
  // 這裡比的是「排在某個名次的馬，牠的號碼本身」，例如「第1名馬的序號比第3名馬的序號大」
  {
    const list = [];
    for (let a = 1; a <= HR_HORSES; a++) {
      for (let b = 1; b <= HR_HORSES; b++) {
        if (a === b) continue;
        if (finalRanking[a - 1] > finalRanking[b - 1]) list.push(`第${a}名馬的序號比第${b}名馬的序號大。`);
      }
    }
    families.push(list);
  }

  // 家族F：兩個名次位置的號碼「一起」比另一個名次位置的號碼（使用者範例1：第一、二名都比第三名大）
  {
    const list = [];
    for (let a = 1; a <= HR_HORSES; a++) {
      for (let b = a + 1; b <= HR_HORSES; b++) {
        for (let c = 1; c <= HR_HORSES; c++) {
          if (c === a || c === b) continue;
          const numA = finalRanking[a - 1];
          const numB = finalRanking[b - 1];
          const numC = finalRanking[c - 1];
          if (numA > numC && numB > numC) list.push(`第${a}、${b}名馬的序號都比第${c}名馬的序號大。`);
          if (numA < numC && numB < numC) list.push(`第${a}、${b}名馬的序號都比第${c}名馬的序號小。`);
        }
      }
    }
    families.push(list);
  }

  // 家族G：名次位置號碼加總（使用者範例2，不只前三名，任兩個或任三個名次位置都可以）
  {
    const list = [];
    for (let a = 1; a <= HR_HORSES; a++) {
      for (let b = a + 1; b <= HR_HORSES; b++) {
        list.push(`第${a}名跟第${b}名馬的號碼加起來是${finalRanking[a - 1] + finalRanking[b - 1]}。`);
      }
    }
    for (let a = 1; a <= HR_HORSES - 2; a++) {
      const b = a + 1;
      const c = a + 2;
      list.push(`第${a}、${b}、${c}名馬的號碼加起來是${finalRanking[a - 1] + finalRanking[b - 1] + finalRanking[c - 1]}。`);
    }
    families.push(list);
  }

  // 家族H：名次位置號碼相差多少
  {
    const list = [];
    for (let a = 1; a <= HR_HORSES; a++) {
      for (let b = a + 1; b <= HR_HORSES; b++) {
        list.push(`第${a}名跟第${b}名馬的號碼相差${Math.abs(finalRanking[a - 1] - finalRanking[b - 1])}。`);
      }
    }
    families.push(list);
  }

  // 家族I：名次位置上的號碼是單數還是雙數
  {
    const list = [];
    for (let r = 1; r <= HR_HORSES; r++) {
      list.push(`第${r}名馬的號碼是${finalRanking[r - 1] % 2 === 0 ? "雙數" : "單數"}。`);
    }
    families.push(list);
  }

  // 家族J：名次在前半場還是後半場（前4名／後4名，用最簡單的二分法）
  {
    const list = [];
    const half = HR_HORSES / 2;
    for (let x = 1; x <= HR_HORSES; x++) {
      list.push(rankOf(x) <= half ? `${x}號馬的名次在前半（前${half}名）。` : `${x}號馬的名次在後半（第${half + 1}~${HR_HORSES}名）。`);
    }
    families.push(list);
  }

  return families.filter((list) => list.length > 0);
}

// 從線索家族裡挑一句：先盡量避開exclude集合裡已經給過的句子(同一位玩家不要一直拿到重複線索)，
// 找不到全新的才允許重複——當可用線索池已經被榨乾時(通常要人數/購買次數多到誇張才會發生)
function pickHorseClue(families, exclude) {
  const totalUnique = families.reduce((sum, list) => sum + list.length, 0);
  for (let attempt = 0; attempt < 40; attempt++) {
    const family = families[Math.floor(Math.random() * families.length)];
    const candidate = family[Math.floor(Math.random() * family.length)];
    if (!exclude.has(candidate) || exclude.size >= totalUnique) return candidate;
  }
  const family = families[Math.floor(Math.random() * families.length)];
  return family[Math.floor(Math.random() * family.length)];
}

function generateHorseClues(finalRanking, count) {
  const families = buildHorseClueFamilies(finalRanking);
  const used = new Set();
  const result = [];
  for (let i = 0; i < count; i++) {
    const clue = pickHorseClue(families, used);
    used.add(clue);
    result.push(clue);
  }
  return result;
}

// confined scamming horse race (監禁詐欺賽馬, S1E10's variant of S1E5 詐欺賽馬)：同一套賽道/馬匹/籌碼
// 引擎(沿用HR_*常數跟simulateHorseRace/generateHorseClues)，多兩層機制——2人一隊共用1張基本線索，
// 下注仍然是每人各自獨立算(不合併成隊伍籌碼池，這點跟原版詐欺賽馬完全一樣，不用改)；另外新增可花
// 寶石(gems)購買的線索市場，全場購買次數共用一個遞增計價器(不是每張線索各自計價)
const CHR_MARKET_KEYS = ["A", "B", "C"];
const CHR_MARKET_BASE_PRICE = 3; // 第1次購買(不論買哪張、哪隊買)3顆寶石，第2次4顆，第3次5顆...依此遞增
const CHR_PUBLIC_CLUE_ROUNDS = [3, 6, 9]; // 每3輪自動公開1張線索給所有人，共3次

// catch the thief (抓住小偷)
const THIEF_TOTAL_ROUNDS = 10;
const THIEF_STARTING_GOLD = 10;
function splitThiefVillages(ids) {
  const shuffled = [...ids].sort(() => Math.random() - 0.5);
  let bigSize = Math.max(2, Math.round(shuffled.length * (5 / 8)));
  if (shuffled.length - bigSize < 2) bigSize = shuffled.length - 2;
  return { big: shuffled.slice(0, bigSize), small: shuffled.slice(bigSize) };
}

// open, pass (公開，跳過)
const OPP_STARTING_POINTS = 4;
const OPP_TIER_COST = { 1: 1, 2: 2, 3: 3 };
const OPP_PASS_BUDGET = 10;
const OPP_FORMULA_LENGTH = 9; // 5 numbers + 4 operators, alternating
const OPP_BASE_NUMBERS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const OPP_BASE_SYMBOLS = ["-", "-", "-", "÷", "÷", "÷", "×", "×", "+", "+"];
const OPP_TIER_NUMBERS = {
  1: [0, 0, 1, 1, 2, 2, 3, 3, 7, 8],
  2: [4, 4, 4, 5, 5, 5, 6, 6, 6, 9],
  3: [7, 7, 7, 8, 8, 8, 9, 9, 9, 10],
};
const OPP_TIER_SYMBOLS = {
  1: ["-", "-", "-", "÷", "÷", "÷", "×", "×", "+", "+"],
  2: ["-", "-", "+", "+", "×", "×", "×", "÷", "÷", "÷"],
  3: ["-", "-", "÷", "÷", "×", "×", "×", "+", "+", "+"],
};
function buildOppPool(ownedTiers) {
  const pool = [];
  OPP_BASE_NUMBERS.forEach((v) => pool.push({ type: "number", value: v }));
  OPP_BASE_SYMBOLS.forEach((v) => pool.push({ type: "operator", value: v }));
  for (const tier of ownedTiers) {
    OPP_TIER_NUMBERS[tier].forEach((v) => pool.push({ type: "number", value: v }));
    OPP_TIER_SYMBOLS[tier].forEach((v) => pool.push({ type: "operator", value: v }));
  }
  return pool;
}
function shuffleOppPool(pool) {
  return [...pool].sort(() => Math.random() - 0.5);
}
function oppNextNeededType(formula) {
  return formula.length % 2 === 0 ? "number" : "operator";
}
function evalOppFormula(formula) {
  const nums = [];
  const ops = [];
  formula.forEach((c, i) => (i % 2 === 0 ? nums.push(Number(c.value)) : ops.push(c.value)));
  const terms = [];
  let cur = nums[0];
  let sign = 1;
  for (let k = 0; k < ops.length; k++) {
    const op = ops[k];
    const n = nums[k + 1];
    if (op === "×") {
      cur = cur * n;
    } else if (op === "÷") {
      cur = n === 0 ? 0 : cur / n; // division by zero is defined as 0 in this digital adaptation, avoids Infinity
    } else if (op === "+") {
      terms.push(sign * cur);
      cur = n;
      sign = 1;
    } else if (op === "-") {
      terms.push(sign * cur);
      cur = n;
      sign = -1;
    }
  }
  terms.push(sign * cur);
  return terms.reduce((a, b) => a + b, 0);
}

// bean's dilemma (豆子的兩難)
const BD_STARTING_BEANS = 10;
const BD_TOTAL_ROUNDS = 5;
const BD_WIN_ROUNDS_NEEDED = 3;
function splitBeanTeams(ids) {
  const shuffled = [...ids].sort(() => Math.random() - 0.5);
  const half = Math.ceil(shuffled.length / 2);
  return { red: shuffled.slice(0, half), white: shuffled.slice(half) };
}

// formula auction (算式拍賣) — 玩家自己的競標骰子維持1~10不變；拍賣品的數字牌從1~10擴大成0~20
// (21種數值各1張)，符號牌對應縮減成9張(維持原本-/÷/×/+的組成比例精神)，湊滿30件拍賣品。每件限時
// 從10秒改成5秒，且「只要有人出價就重新倒數5秒」(不是固定倒數到底)，鼓勵大家搶到最後一刻。
// 湊算式從系統自動窮舉排列，改成玩家自己把手上贏到的牌自由排列、按「送出」才正式登記——沒送出的
// 排列只是草稿，不算數；送出的算式如果剛好等於10立刻獲勝提前結束，其餘情況比的是誰送出的算式離10
// 最近(有送出、就算是負數，也一定比完全沒送出算式的人排名高)。
const FA_STARTING_CUBES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const FA_LOT_NUMBERS = Array.from({ length: 21 }, (_, i) => i); // 0~20
const FA_LOT_SYMBOLS = ["-", "-", "÷", "÷", "÷", "×", "×", "+", "+"]; // 9張，維持原本-/÷/×/+的組成比例精神
const FA_LOT_SECONDS = 5;
const FA_GEM_CAP = 10; // 贏家獲得的寶石數：10-|10-算式結果|，最高10顆、最低0顆
function buildFormulaAuctionLots() {
  const lots = [];
  FA_LOT_NUMBERS.forEach((v) => lots.push({ type: "number", value: v }));
  FA_LOT_SYMBOLS.forEach((v) => lots.push({ type: "operator", value: v }));
  return lots.sort(() => Math.random() - 0.5);
}
function evalFormulaTiles(formula) {
  const nums = [];
  const ops = [];
  formula.forEach((c, i) => (i % 2 === 0 ? nums.push(Number(c.value)) : ops.push(c.value)));
  const terms = [];
  let cur = nums[0];
  let sign = 1;
  for (let k = 0; k < ops.length; k++) {
    const op = ops[k];
    const n = nums[k + 1];
    if (op === "×") cur = cur * n;
    else if (op === "÷") cur = n === 0 ? 0 : cur / n;
    else if (op === "+") {
      terms.push(sign * cur);
      cur = n;
      sign = 1;
    } else if (op === "-") {
      terms.push(sign * cur);
      cur = n;
      sign = -1;
    }
  }
  terms.push(sign * cur);
  return terms.reduce((a, b) => a + b, 0);
}
// 玩家自己排列算式(不是系統自動窮舉找最佳排列)：client送來一串「wonTiles的索引順序」，這裡只負責
// 驗證這串索引組出來的序列是不是一個合法算式(數字/符號交錯、頭尾都是數字、索引不重複且真的都是
// 這位玩家手上的牌)，合法就回傳算出來的值+還原的formula陣列，不合法回傳null(client應該擋掉不合法的
// 排列不讓送出，但server永遠不信任client，這裡照樣要重新驗證一次)
function buildFormulaFromIndices(wonTiles, indices) {
  if (!Array.isArray(indices) || indices.length === 0 || indices.length % 2 === 0) return null; // 算式一定是奇數個牌(數字/符號交錯、頭尾都是數字)
  const seen = new Set();
  const formula = [];
  for (let i = 0; i < indices.length; i++) {
    const idx = indices[i];
    if (!Number.isInteger(idx) || idx < 0 || idx >= wonTiles.length || seen.has(idx)) return null;
    seen.add(idx);
    const tile = wonTiles[idx];
    const expectedType = i % 2 === 0 ? "number" : "operator";
    if (tile.type !== expectedType) return null;
    formula.push(tile);
  }
  return { formula, value: evalFormulaTiles(formula) };
}

// food chain (먹이사슬 / 食物鏈) rule-engine pieces live in ./foodchain_rules.js (see import at top of file) —
// kept out of this entry module because Wrangler crashes on any extra named export here beyond
// `default`/Durable Object classes.

function freshHand() {
  return { 1: CARDS_PER_RANK, 2: CARDS_PER_RANK, 3: CARDS_PER_RANK };
}

function cardsLeft(hand) {
  return hand[1] + hand[2] + hand[3];
}

const RICH_BREAD = 6;
const POOR_BREAD = 3;
// 人數大於6人：豐饒/饑荒地麵包數維持原本固定的6/3。
// 人數6人(含)以下：豐饒地改成「總人數-2」(最少0，避免人數過少時算出負數)，饑荒地固定2——
// 人少的時候豐饒地含金量被壓低，逼玩家不能總是靠豐饒地穩穩過關。
function abundanceLandBread(playerCount) {
  if (playerCount > 6) return { richBread: RICH_BREAD, poorBread: POOR_BREAD };
  return { richBread: Math.max(0, playerCount - 2), poorBread: 2 };
}
const TOTAL_ROUNDS = 5;
const STARTING_TICKETS = 5;
const ROUND_REVEAL_MS = 4000;
const TOTAL_ROUNDS_Z = 3;

// ---------------- virus game (病毒遊戲) 共用常數/工具 ----------------
const TOTAL_ROUNDS_V = 5; // 比照節目原版「全場5輪」
const VIRUSGAME_MIN_PLAYERS = 4;
// 依總人數給一個依比例縮放的建議陣營配置——房主開局時可以自由調整，這只是預設值。大致依照節目
// 12人版「2恐怖分子:2研究員:1調查員」的比例縮放，至少留1位一般公民當抗體帶原者；client端
// (public/app.js的virusGameDefaultCounts())要維持完全相同的公式，只是純前端顯示建議值用，
// 真正的驗證/夾限一律以這裡(伺服器端)算出來的為準
function defaultVirusCounts(n) {
  let terrorists = Math.max(1, Math.round(n / 6));
  let researchers = terrorists;
  let investigators = n >= 5 ? 1 : 0;
  let citizens = n - terrorists - researchers - investigators;
  while (citizens < 1 && investigators > 0) {
    investigators--;
    citizens++;
  }
  while (citizens < 1 && researchers > 1) {
    researchers--;
    citizens++;
  }
  while (citizens < 1 && terrorists > 1) {
    terrorists--;
    citizens++;
  }
  citizens = Math.max(1, citizens);
  return { terrorists, researchers, investigators, citizens };
}

// ---------------- rules race (規則賽跑) 共用常數/工具 ----------------
// 魔鬼的計謀系列第二款，第一季Day 2主賽，詳見rules/rulesrace_game.md「數位聚會版：簡化與改編」——
// 拿掉節目原版「彩色積木自創因果句」的規則編輯器，改成9張預先設計好的個人規則卡讓玩家開局選1張；
// 這份清單跟public/app.js的RULESRACE_RULE_CARDS_C要維持文字/id/color完全一致(client端只是拿來
// 顯示卡面文字用，真正生效的效果判定一律在這裡、伺服器端)
const RULESRACE_MIN_PLAYERS = 4;
const RR_TRACK_LENGTH = 20; // 0=起點，20=終點，本專案自訂的簡化版面，節目來源沒有描述實際格數
const RR_OFFICE_SQUARES = [4, 8, 13, 17];
const RR_PRISON_SQUARES = [6, 11, 16];
const RR_NORMAL_DIE_FACES = [1, 1, 2, 3, "prison", "escape"]; // 節目原版一般骰六面
const RR_SPECIAL_DIE_FACES = [1, 2, 2, 3, 3, 3]; // 節目原版特殊骰六面，只有規則觸發時才會用
const RR_MAX_CHAIN_ROLLS = 5; // 同一回合內「再擲一次」的安全上限，避免無限連鎖

const RULESRACE_RULE_CARDS = [
  { id: "r1", color: "blue", text: "如果我擲出1，我這次多走2格。", effect: { type: "extraStepsOnRoll", roll: 1, bonus: 2 } },
  { id: "r2", color: "blue", text: "如果我擲出3，我這次多走1格。", effect: { type: "extraStepsOnRoll", roll: 3, bonus: 1 } },
  { id: "r3", color: "blue", text: "如果輪到我的時候我是目前排名最後一位，我這次改用特殊骰擲骰。", effect: { type: "specialDieIfLast" } },
  { id: "r4", color: "red", text: "如果我這次移動的路徑上經過（不含降落格）任何玩家，那位玩家退後2格。", effect: { type: "passOvertakePushBack", amount: 2 } },
  { id: "r5", color: "red", text: "如果我降落的格子上原本就有其他玩家，那位玩家退後3格。", effect: { type: "landOnPlayerPushBack", amount: 3 } },
  { id: "r6", color: "red", text: "如果我擲出2，目前排名第一的玩家（不含我自己）退後1格。", effect: { type: "pushBackLeaderOnRoll", roll: 2, amount: 1 } },
  { id: "r7", color: "yellow", text: "如果我擲出2，我獲得1張逃獄卡。", effect: { type: "gainEscapeOnRoll", roll: 2 } },
  { id: "r8", color: "yellow", text: "如果我擲出1，這次骰不算數，我可以直接重擲一次。", effect: { type: "rerollOnRoll", roll: 1 } },
  { id: "r9", color: "yellow", text: "如果我手上還有逃獄卡，我每次移動都額外多走1格（逃獄卡不會被消耗）。", effect: { type: "passiveBonusIfHasEscapeCards", bonus: 1 } },
];
const RULESRACE_GROUP_RULES = {
  blue: { key: "blue", label: "全員加速", desc: "之後所有人每次移動都額外多走1格。" },
  red: { key: "red", label: "監獄從寬", desc: "之後被關進監獄的人，下次輪到自己時任何骰面都能直接出獄。" },
  yellow: { key: "yellow", label: "資源共享", desc: "之後只要有人抵達終點，其餘還沒抵達的人各獲得1張逃獄卡。" },
};
function rrCardById(id) {
  return RULESRACE_RULE_CARDS.find((c) => c.id === id) || null;
}
function rrRoll(faces) {
  return faces[Math.floor(Math.random() * faces.length)];
}
function rrFaceLabel(face) {
  return face === "prison" ? "監獄" : face === "escape" ? "逃獄" : String(face);
}

// ---------------- secret number (秘密數字) 共用常數/工具 ----------------
// 魔鬼的計謀系列第三款，第一季Day3主賽，詳見rules/secretnumber_game.md「數位聚會版：簡化與改編」——
// 每人暗中分配1~100不重複號碼(連本人都不知道)，靠跟別人交易情報票取得加減乘除線索，時限到依
// 猜測答案卷計分。這份常數清單跟public/app.js的SECRETNUMBER_TICKET_TYPES_C要維持label/icon完全
// 一致(client端只是拿來顯示用，真正的運算結果一律在這裡、伺服器端算)
const SECRETNUMBER_MIN_PLAYERS = 3;
const SN_NUMBER_MIN = 1;
const SN_NUMBER_MAX = 100;
const SN_DEFAULT_ROUND_MINUTES = 15;
const SN_TICKET_PRICE = 3; // 花寶石買1張指定情報票的價格，來源沒有給確切價格，本專案自訂簡化數字
const SN_GUESS_OWN_CORRECT = 5;
const SN_GUESS_OWN_WRONG = -5;
const SN_GUESS_OTHER_CORRECT = 3; // 來源沒有給猜對別人的確切分數，本專案自訂簡化數字，見規則文件簡化說明5
const SN_GUESS_OTHER_WRONG = -1;
const SN_TICKET_TYPES = ["add", "mul", "div", "zero"];
function snFreshTickets() {
  return { add: 1, mul: 1, div: 1, zero: 1 };
}
// 情報票運算結果：加法票總和落在極端值時只顯示範圍(節目原版規則)，其餘三種都是精確值
function snTicketResult(ticketType, a, b) {
  const hi = Math.max(a, b);
  const lo = Math.min(a, b);
  if (ticketType === "add") {
    const sum = a + b;
    if (sum > 180) return "180～199 之間（總和大於180，只顯示範圍）";
    if (sum < 20) return "3～20 之間（總和小於20，只顯示範圍）";
    return `總和 = ${sum}`;
  }
  if (ticketType === "mul") {
    const product = a * b;
    return `相乘之積的個位數 = ${product % 10}`;
  }
  if (ticketType === "div") {
    const quotient = Math.floor(hi / lo);
    return `較大數字 ÷ 較小數字 的商（餘數捨去） = ${quotient}`;
  }
  if (ticketType === "zero") {
    const zeroCount = (String(a).match(/0/g) || []).length + (String(b).match(/0/g) || []).length;
    return `兩人數字合計共有 ${zeroCount} 個「0」`;
  }
  return "";
}
const SN_TICKET_LABELS = { add: "加法票", mul: "乘法票", div: "除法票", zero: "歸零票" };

// ---------------- zoo game (動物園) 共用常數/工具 ----------------
// 魔鬼的計謀系列第四款，第一季Day4主賽，詳見rules/zoogame_game.md「數位聚會版：簡化與改編」——
// 每人暗中分配3個動物(允許重複)排成目標序列(其中1個位置公開)＋1張保密的條件卡，5×5共用棋盤
// 25格，靠「反向密封拍賣」(總押注金額較低的箱子獲勝、箱內個人出價最高者取得放置權)把動物磚塊
// 逐輪拼上棋盤，結束後8方向連線比對計分。這份常數清單跟public/app.js的ZG_ANIMALS_C/
// ZG_ANIMAL_LABELS_C要維持一致(client端只是拿來顯示用，真正的運算結果一律在這裡、伺服器端算)
const ZOOGAME_MIN_PLAYERS = 3;
const ZG_ANIMALS = ["lion", "monkey", "elephant", "parrot", "snake"];
const ZG_ANIMAL_LABELS = { lion: "🦁 獅子", monkey: "🐒 猴子", elephant: "🐘 大象", parrot: "🦜 鸚鵡", snake: "🐍 蛇" };
const ZG_STARTING_COINS = 30; // 節目原版：每人30枚籌碼、不可退還
const ZG_GRID_SIZE = 5; // 5×5共用棋盤，共25格
const ZG_SEQUENCE_LENGTH = 3; // 每人私藏的目標序列長度(節目原版：3張動物卡)
const ZG_TILES_PER_ROUND = 3; // 每輪A/B箱各自的磚塊數上限，最後一輪剩餘空格不足時會自動縮小
const ZG_BID_SECONDS = 25; // 每輪密封下注的預設時限，房主可提前強制結算
const ZG_SCORE_THRESHOLD = 2; // 節目原版明確公布的門檻：≥2分贏1顆寶石，否則扣1顆
const ZG_DIRECTIONS = [
  [0, 1],
  [0, -1],
  [1, 0],
  [-1, 0],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];
function zgRandomAnimal() {
  return ZG_ANIMALS[Math.floor(Math.random() * ZG_ANIMALS.length)];
}
function zgRandomSequence() {
  const seq = [];
  for (let i = 0; i < ZG_SEQUENCE_LENGTH; i++) seq.push(zgRandomAnimal());
  return seq;
}
function zgRandomCondition() {
  const more = zgRandomAnimal();
  let less = zgRandomAnimal();
  while (less === more) less = zgRandomAnimal();
  return { more, less };
}
function zgRandomBox(size) {
  const box = [];
  for (let i = 0; i < size; i++) box.push(zgRandomAnimal());
  return box;
}
// 8方向連線搜尋：從每一格出發、往8個方向找長度ZG_SEQUENCE_LENGTH的連續動物是否完全等於seq
// (含順序)——「正著讀/反著讀都算」的效果是8個方向本身自然涵蓋，不會重複計算同一段實體連線
function zgCountMatches(board, seq) {
  let count = 0;
  for (let r = 0; r < ZG_GRID_SIZE; r++) {
    for (let c = 0; c < ZG_GRID_SIZE; c++) {
      for (const [dr, dc] of ZG_DIRECTIONS) {
        let ok = true;
        for (let k = 0; k < seq.length; k++) {
          const rr = r + dr * k;
          const cc = c + dc * k;
          if (rr < 0 || rr >= ZG_GRID_SIZE || cc < 0 || cc >= ZG_GRID_SIZE || board[rr * ZG_GRID_SIZE + cc] !== seq[k]) {
            ok = false;
            break;
          }
        }
        if (ok) count++;
      }
    }
  }
  return count;
}
function zgCountAnimalOnBoard(board, animal) {
  return board.filter((cell) => cell === animal).length;
}

// ---------------- land grab (搶地盤) 共用常數/工具 ----------------
// 魔鬼的計謀系列第五款，第一季Day5主賽，詳見rules/landgrab_game.md「數位聚會版：簡化與改編」——
// 16×16共用棋盤(節目原版30×30，數位版縮小)，每回合輪到的玩家用系統隨機抽出的俄羅斯方塊形狀圈地，
// 拼塊必須連接自己既有地盤、不能碰到別人地盤，結束時依「最大正方形邊長-5」的公式分寶石。這份常數
// 清單跟public/app.js的LG_SHAPES_C要維持一致(client端只是拿來顯示用，真正的運算結果一律在這裡、
// 伺服器端算)
const LANDGRAB_MIN_PLAYERS = 3;
const LG_BOARD_SIZE = 16; // 16×16共256格，節目原版30×30，數位版為了手機瀏覽器操作+測試時間縮小
const LG_BONUS_DIVISOR = 40; // 加成格數量＝棋盤格數÷此值(無條件捨去)，16×16棋盤約6格
const LG_MAX_TOTAL_TURNS = LG_BOARD_SIZE * LG_BOARD_SIZE * 2; // 防呆安全上限，避免任何邊界情況導致無限迴圈
// 標準7種俄羅斯方塊，格式是[[row,col],...]的偏移量(bounding box左上角為[0,0])
const LG_SHAPES = {
  I: [
    [0, 0],
    [0, 1],
    [0, 2],
    [0, 3],
  ],
  O: [
    [0, 0],
    [0, 1],
    [1, 0],
    [1, 1],
  ],
  T: [
    [0, 0],
    [0, 1],
    [0, 2],
    [1, 1],
  ],
  S: [
    [0, 1],
    [0, 2],
    [1, 0],
    [1, 1],
  ],
  Z: [
    [0, 0],
    [0, 1],
    [1, 1],
    [1, 2],
  ],
  J: [
    [0, 0],
    [1, 0],
    [1, 1],
    [1, 2],
  ],
  L: [
    [0, 2],
    [1, 0],
    [1, 1],
    [1, 2],
  ],
};
const LG_SHAPE_IDS = Object.keys(LG_SHAPES);
function lgRandomShapeId() {
  return LG_SHAPE_IDS[Math.floor(Math.random() * LG_SHAPE_IDS.length)];
}
function lgShuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}
function lgNormalize(cells) {
  const minR = Math.min(...cells.map((c) => c[0]));
  const minC = Math.min(...cells.map((c) => c[1]));
  return cells.map(([r, c]) => [r - minR, c - minC]);
}
// 旋轉90度(順時針)：[r,c] => [c,-r]，再normalize讓bounding box左上角回到[0,0]
function lgRotate90(cells) {
  return lgNormalize(cells.map(([r, c]) => [c, -r]));
}
// 水平鏡像翻轉：[r,c] => [r,-c]
function lgMirror(cells) {
  return lgNormalize(cells.map(([r, c]) => [r, -c]));
}
// 依rotation(0~3，逆時針次數)、flip(是否先鏡像)算出最終形狀的cell偏移量
function lgTransformShape(shapeId, rotation, flip) {
  let cells = LG_SHAPES[shapeId];
  if (!cells) return null;
  if (flip) cells = lgMirror(cells);
  const r = ((Math.round(Number(rotation)) % 4) + 4) % 4;
  for (let i = 0; i < r; i++) cells = lgRotate90(cells);
  return cells;
}
const LG_ADJACENT_OFFSETS = [
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
];
// 檢查以(anchorRow,anchorCol)為bounding box左上角、套用transformCells後的整塊拼塊是否可以合法放置：
// 全部落在棋盤內、全部是空格、至少1格跟自己既有地盤正交相鄰、沒有任何一格跟別人的地盤正交相鄰
function lgCheckPlacement(board, size, transformCells, anchorRow, anchorCol, playerId) {
  const targetCells = [];
  for (const [dr, dc] of transformCells) {
    const r = anchorRow + dr;
    const c = anchorCol + dc;
    if (r < 0 || r >= size || c < 0 || c >= size) return null;
    if (board[r * size + c] !== null) return null;
    targetCells.push([r, c]);
  }
  let touchesOwn = false;
  const targetSet = new Set(targetCells.map(([r, c]) => r * size + c));
  for (const [r, c] of targetCells) {
    for (const [dr, dc] of LG_ADJACENT_OFFSETS) {
      const rr = r + dr;
      const cc = c + dc;
      if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
      if (targetSet.has(rr * size + cc)) continue; // 自己這塊拼塊內部相鄰不算
      const owner = board[rr * size + cc];
      if (owner === null) continue;
      if (owner === playerId) touchesOwn = true;
      else return null; // 碰到別人的地盤，不合法
    }
  }
  if (!touchesOwn) return null;
  return targetCells;
}
// 在整個棋盤上暴力搜尋是否存在任何(rotation×flip×anchor)組合能合法放置這個形狀——用於bot AI判斷
// 「這個拼塊現在到底放不放得下」，16×16棋盤×8種變形×256個錨點＝最多2048次檢查，效能上完全沒問題
function lgFindAnyValidPlacement(board, size, shapeId, playerId) {
  for (let flip = 0; flip < 2; flip++) {
    for (let rotation = 0; rotation < 4; rotation++) {
      const cells = lgTransformShape(shapeId, rotation, !!flip);
      if (!cells) continue;
      for (let anchorRow = 0; anchorRow < size; anchorRow++) {
        for (let anchorCol = 0; anchorCol < size; anchorCol++) {
          const placed = lgCheckPlacement(board, size, cells, anchorRow, anchorCol, playerId);
          if (placed) return { rotation, flip: !!flip, anchorRow, anchorCol, cells: placed };
        }
      }
    }
  }
  return null;
}
// 標準「最大正方形」DP演算法：dp[r][c]代表以(r,c)為右下角、全部屬於playerId的最大正方形邊長
function lgLargestSquare(board, size, playerId) {
  let maxSide = 0;
  let prevRow = new Array(size).fill(0);
  for (let r = 0; r < size; r++) {
    const curRow = new Array(size).fill(0);
    for (let c = 0; c < size; c++) {
      if (board[r * size + c] === playerId) {
        if (r === 0 || c === 0) curRow[c] = 1;
        else curRow[c] = Math.min(prevRow[c], curRow[c - 1], prevRow[c - 1]) + 1;
        if (curRow[c] > maxSide) maxSide = curRow[c];
      } else {
        curRow[c] = 0;
      }
    }
    prevRow = curRow;
  }
  return maxSide;
}

// ---------------- blind gomoku (盲人五子棋) 共用常數/工具 ----------------
// 魔鬼的計謀系列第六款，第一季Day5隱藏關卡，詳見rules/blindgomoku_game.md「數位聚會版：簡化與改編」——
// 固定2人1對1，15×15標準五子棋棋盤，橫/直/任一對角連成5顆(含超過5顆)即獲勝。「盲眼」核心：伺服器完整
// 記錄每顆棋子真正的擁有者(this.bgBoard，用來判斷勝負)，但publicState()傳給前端的盤面在遊戲進行中
// 只會是「有沒有子」的布林/佔用陣列，完全不含owner欄位，只有phase變成"ended"才會把完整owner陣列一起
// 送出——這是這款遊戲最重要的安全性要求，見blindGomokuPublicState()。
const BLINDGOMOKU_MIN_PLAYERS = 2;
const BG_BOARD_SIZE = 15;
const BG_TOTAL_CELLS = BG_BOARD_SIZE * BG_BOARD_SIZE;
const BG_DIRECTIONS = [
  [0, 1], // 橫
  [1, 0], // 直
  [1, 1], // 對角 \
  [1, -1], // 對角 /
];
// 以(row,col)這顆剛下的子為中心，往BG_DIRECTIONS每個方向的正反兩側延伸，找出playerId最長的連續
// 同色線——回傳完整連線座標(至少含這一顆本身)，方便揭曉時標示致勝連線；純粹拿來判斷長度時
// 呼叫方只需要看回傳陣列的.length
function bgLineThrough(board, size, row, col, playerId) {
  let best = null;
  for (const [dr, dc] of BG_DIRECTIONS) {
    const line = [[row, col]];
    let r = row + dr;
    let c = col + dc;
    while (r >= 0 && r < size && c >= 0 && c < size && board[r * size + c] === playerId) {
      line.push([r, c]);
      r += dr;
      c += dc;
    }
    r = row - dr;
    c = col - dc;
    while (r >= 0 && r < size && c >= 0 && c < size && board[r * size + c] === playerId) {
      line.unshift([r, c]);
      r -= dr;
      c -= dc;
    }
    if (!best || line.length > best.length) best = line;
  }
  return best;
}
// 自由五子棋規則：連續5顆以上即算獲勝，不排除長連——剛下子的這一格如果任一方向湊到5顆(含)以上，
// 回傳那條連線座標陣列；否則回傳null
function bgCheckWin(board, size, row, col, playerId) {
  const line = bgLineThrough(board, size, row, col, playerId);
  return line && line.length >= 5 ? line : null;
}

// ---------------- equation hi-lo (算式高低) 共用常數/工具 — 魔鬼的計謀系列第七款，詳見rules/equationhilo_game.md ----------------
const EQUATIONHILO_MIN_PLAYERS = 3;
const EQHL_STARTING_CHIPS = 20; // 每人開局籌碼，獨立於gems(跨遊戲寶石)，遊戲結束才依最終籌碼換算寶石增減
const EQHL_ANTE = 2; // 每輪固定底注，自動從籌碼扣；籌碼不夠整份也一律all-in下注剩餘籌碼，不會卡住
const EQHL_HAND_NUMBERS = 4; // 每輪發4張數字牌(1~10)，來源明確提到的數字
const EQHL_BONUS_OP_CHANCE = 0.35; // ×、√各自獨立中獎的機率——來源對「隱藏牌」機制描述不足且彼此矛盾，數位版簡化成幸運加碼，詳見rules/equationhilo_game.md「數位聚會版」
const EQHL_TARGET_LOW = 1;
const EQHL_TARGET_HIGH = 20;
const EQHL_ROUND_SECONDS = 90; // 每輪算式+高低送出的軟性時限，逾時未送出的人自動用備援算式頂上，確保遊戲一定會往下走
const EQHL_ROUND_CAP = 40; // 安全上限，避免極端情況下(例如全部bot亂猜)遊戲跑不完
const EQHL_OPS = ["+", "-", "×", "÷"];

function eqhlDealHand() {
  const numbers = [];
  for (let i = 0; i < EQHL_HAND_NUMBERS; i++) numbers.push({ id: i, value: 1 + Math.floor(Math.random() * 10) });
  return {
    numbers,
    ops: { "+": true, "-": true, "÷": true, "×": Math.random() < EQHL_BONUS_OP_CHANCE, "√": Math.random() < EQHL_BONUS_OP_CHANCE },
  };
}

// 安全性核心：算式一律用「結構化token陣列」表示，完全不接受、也絕對不會對任何使用者輸入字串執行
// eval()或new Function()——每個token只能是{num: 0~3的手牌索引, sqrt: 布林(可省略)}或{op: 白名單
// 運算符號字串}這兩種形狀，數字的實際值一律從伺服器自己記錄的hand.numbers查表取得(完全不信任
// client端可能夾帶的任何數值/字串)，運算子必須落在EQHL_OPS白名單集合裡、而且這一輪手牌真的有拿到
// 這張符號卡(每種運算子最多1張，不能重複用)。任何不符合上述形狀/白名單/手牌歸屬的輸入，一律回傳
// ok:false、不會進一步處理——這是純結構驗證+白名單比對，沒有任何字串解析或動態程式碼執行的環節，
// 惡意輸入(例如試圖塞JS程式碼字串)在型別/白名單檢查這一關就會被擋下，不可能被執行。
// 這個函式是唯讀的：不會修改傳進來的hand或tokensRaw，可以安全地被bot AI拿同一份hand重複嘗試多種候選算式。
function eqhlValidateAndEvaluate(hand, tokensRaw) {
  if (!hand || !Array.isArray(tokensRaw) || !tokensRaw.length || tokensRaw.length > EQHL_HAND_NUMBERS * 2 - 1) {
    return { ok: false, error: "算式格式不正確" };
  }
  const usedNumIdx = new Set();
  let usedSqrt = false;
  const usedOps = new Set();
  let expectingNum = true;
  let pendingOp = null;
  let result = null;

  for (const raw of tokensRaw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "算式格式不正確" };
    if (expectingNum) {
      if (!Number.isInteger(raw.num) || "op" in raw) return { ok: false, error: "算式必須數字/符號交錯、以數字開頭" };
      const idx = raw.num;
      if (idx < 0 || idx >= hand.numbers.length || usedNumIdx.has(idx)) {
        return { ok: false, error: "使用了不存在或重複的數字卡" };
      }
      const sqrt = raw.sqrt === true;
      if (sqrt) {
        if (!hand.ops["√"] || usedSqrt) return { ok: false, error: "沒有可用的開根號卡" };
        usedSqrt = true;
      }
      usedNumIdx.add(idx);
      const value = sqrt ? Math.sqrt(hand.numbers[idx].value) : hand.numbers[idx].value;
      if (result === null) {
        result = value;
      } else {
        if (pendingOp === "+") result = result + value;
        else if (pendingOp === "-") result = result - value;
        else if (pendingOp === "×") result = result * value;
        else if (pendingOp === "÷") result = value === 0 ? null : result / value; // 牌值1~10、開根號後也一定>0，理論上不會是0，這裡仍防呆
        if (result === null || !Number.isFinite(result)) return { ok: false, error: "算式無效" };
        pendingOp = null;
      }
      expectingNum = false;
    } else {
      if (typeof raw.op !== "string" || !EQHL_OPS.includes(raw.op) || "num" in raw) return { ok: false, error: "算式必須數字/符號交錯" };
      const op = raw.op;
      if (!hand.ops[op] || usedOps.has(op)) return { ok: false, error: "沒有可用的這種運算符號卡，或已經用過了" };
      usedOps.add(op);
      pendingOp = op;
      expectingNum = true;
    }
  }
  if (expectingNum) return { ok: false, error: "算式必須以數字結尾" }; // 最後一個token是op，還在等數字沒收尾
  result = Math.round(result * 10000) / 10000; // 統一四捨五入到小數點後4位，避免浮點數誤差影響「最接近」比較
  return { ok: true, result, tokens: tokensRaw };
}

// 從一組「已經算好submission.result」的[id,player]清單裡，找出離target最近的那些人(可能平手多位)
function eqhlPickWinners(list, target) {
  if (!list.length) return [];
  let best = Infinity;
  for (const [, p] of list) {
    const d = Math.abs(p.eqhlSubmission.result - target);
    if (d < best) best = d;
  }
  return list.filter(([, p]) => Math.abs(p.eqhlSubmission.result - target) === best);
}

// 把某位玩家的手牌+算式token陣列轉成一段可讀文字(例如"√9 × 2")——只在攤牌結算那一刻呼叫，用來把
// 「只有自己看得懂的token索引」轉成任何人都看得懂的自足字串，塞進roundEntry廣播給全場，這樣client端
// 完全不需要拿到別人的手牌資料就能顯示別人的算式內容(手牌本身仍然完全保密，只公開最終算式文字)
function eqhlTokensToDisplayText(hand, tokens) {
  return (tokens || [])
    .map((t) => {
      if (t.num !== undefined) {
        const v = hand && hand.numbers[t.num] ? hand.numbers[t.num].value : "?";
        return t.sqrt ? `√${v}` : `${v}`;
      }
      return t.op;
    })
    .join(" ");
}

// bot決策：拿到手牌後，窮舉「單張數字牌(含開根號)」跟「兩張數字牌+1個運算子」這兩類最常見的候選
// 算式(不窮舉更複雜的3~4張組合，策略故意簡化)，逐一丟進eqhlValidateAndEvaluate試算，挑離1或20最近
// 的那個送出、side就選離自己算出來的結果比較近的那一邊——不追求真正的最佳解，只求能生出合法算式、
// 跑完整局不卡住。
function eqhlBotBestSubmission(hand) {
  const candidates = [];
  const n = hand.numbers.length;
  for (let i = 0; i < n; i++) {
    candidates.push([{ num: i }]);
    if (hand.ops["√"]) candidates.push([{ num: i, sqrt: true }]);
  }
  const usableOps = EQHL_OPS.filter((op) => hand.ops[op]);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      for (const op of usableOps) {
        candidates.push([{ num: i }, { op }, { num: j }]);
        if (hand.ops["√"]) candidates.push([{ num: i, sqrt: true }, { op }, { num: j }]);
      }
    }
  }
  let best = null;
  let bestDist = Infinity;
  let bestSide = "lo";
  for (const tokens of candidates) {
    const evalResult = eqhlValidateAndEvaluate(hand, tokens);
    if (!evalResult.ok) continue;
    const distLow = Math.abs(evalResult.result - EQHL_TARGET_LOW);
    const distHigh = Math.abs(evalResult.result - EQHL_TARGET_HIGH);
    const dist = Math.min(distLow, distHigh);
    if (dist < bestDist) {
      bestDist = dist;
      best = tokens;
      bestSide = distLow <= distHigh ? "lo" : "hi";
    }
  }
  if (!best) {
    best = [{ num: 0 }];
    bestSide = "lo";
  }
  return { tokens: best, side: bestSide };
}

// ---------------- four player three in a row (四人三連棋) 共用常數/工具 — 魔鬼的計謀系列第八款，詳見rules/threeinrow4p_game.md ----------------
// 第一季Day6獎勵賽，4×4棋盤(共16格)，每格最多疊放3層棋子、只有頂端棋子算數且能被移動，房主指定剛好
// 4位參賽者共用同一張棋盤輪流放置/移動，率先湊出己方頂端棋子連續3顆一線(橫/直/對角)者獲勝。棋盤全程
// 公開透明，沒有任何隱藏資訊(拿掉了節目原版猜測神秘對手身分的社交推理層，詳見規則文件「數位聚會版」)。
const THREEINROW4P_MIN_PLAYERS = 4; // 房間至少要有4位玩家(含機器人)才能選出剛好4位參賽者對戰
const TR_BOARD_SIZE = 4;
const TR_TOTAL_CELLS = TR_BOARD_SIZE * TR_BOARD_SIZE;
const TR_STACK_LIMIT = 3; // 同一格最多疊放3層，只有最上面那一層(頂端棋子)算數、也只有頂端棋子能被移動
const TR_TURN_CAP = 120; // 安全回合數上限，避免極端情況(例如全部機器人亂下)遊戲跑不完，達到上限判定平手
const TR_WIN_LEN = 3; // 連續3顆頂端棋子一線即獲勝
const TR_LINE_DIRECTIONS = [
  [0, 1], // 橫
  [1, 0], // 直
  [1, 1], // 對角 \
  [1, -1], // 對角 /
];
const TR_MOVE_DIRECTIONS = [
  [-1, -1], [-1, 0], [-1, 1],
  [0, -1], [0, 1],
  [1, -1], [1, 0], [1, 1],
]; // 移動一律限一格、但含對角，共8個方向

// 回傳(row,col)這一格目前疊放最上面那顆棋子的owner id，沒有棋子回傳null——整份board是
// 「每格一個陣列(由下到上)」的疊放結構，跟blindgomoku單純「每格一個owner」的棋盤不同
function trTopOwner(board, idx) {
  const stack = board[idx];
  return stack && stack.length ? stack[stack.length - 1] : null;
}
// 以(row,col)這顆剛下(或剛移動到)的子為中心，往TR_LINE_DIRECTIONS每個方向的正反兩側延伸，找出
// playerId最長的連續頂端同色線——回傳完整連線座標(至少含這一顆本身)，寫法比照bgLineThrough(盲人
// 五子棋)，差別只在這裡讀的是trTopOwner(疊放頂端)而不是單一owner
function trLineThrough(board, size, row, col, playerId) {
  let best = null;
  for (const [dr, dc] of TR_LINE_DIRECTIONS) {
    const line = [[row, col]];
    let r = row + dr;
    let c = col + dc;
    while (r >= 0 && r < size && c >= 0 && c < size && trTopOwner(board, r * size + c) === playerId) {
      line.push([r, c]);
      r += dr;
      c += dc;
    }
    r = row - dr;
    c = col - dc;
    while (r >= 0 && r < size && c >= 0 && c < size && trTopOwner(board, r * size + c) === playerId) {
      line.unshift([r, c]);
      r -= dr;
      c -= dc;
    }
    if (!best || line.length > best.length) best = line;
  }
  return best;
}
// 連續3顆(含以上)頂端棋子一線即獲勝，回傳連線座標陣列；否則回傳null
function trCheckWin(board, size, row, col, playerId) {
  const line = trLineThrough(board, size, row, col, playerId);
  return line && line.length >= TR_WIN_LEN ? line : null;
}
// 棋盤是否還有任何一格疊放高度不到TR_STACK_LIMIT——只要有一格還沒疊滿，任何人都一定能「放置」，
// 這是判斷要不要允許玩家送出trPass(跳過)的唯一依據，見rules/threeinrow4p_game.md「玩法」第1步
function trBoardHasRoom(board) {
  return board.some((stack) => stack.length < TR_STACK_LIMIT);
}
// 列出playerId目前所有合法的「移動」——自己某一格頂端棋子可以搬到某個相鄰(含對角)、疊放高度還沒
// 到頂的格子。純粹拿來給bot決策用，玩家實際送出trMove時伺服器仍會逐項重新驗證一次，不依賴這份清單
function trLegalMovesFor(board, size, playerId) {
  const moves = [];
  for (let idx = 0; idx < board.length; idx++) {
    if (trTopOwner(board, idx) !== playerId) continue;
    const row = Math.floor(idx / size);
    const col = idx % size;
    for (const [dr, dc] of TR_MOVE_DIRECTIONS) {
      const r = row + dr;
      const c = col + dc;
      if (r < 0 || r >= size || c < 0 || c >= size) continue;
      if (board[r * size + c].length < TR_STACK_LIMIT) moves.push({ fromRow: row, fromCol: col, toRow: r, toCol: c });
    }
  }
  return moves;
}

// ---------------- nine men's morris (九子棋) 共用常數/工具 — 魔鬼的計謀系列第九款，第一季最終決賽第1局
// (河錫辰 vs ORBIT)，詳見rules/ninemensmorris_game.md。這是全世界流傳千年的標準抽象策略棋類遊戲，查證
// 結果節目本身沒有使用任何自訂變化規則，這裡完整實作標準九子棋：24點棋盤、每人9顆棋子、放置/移動/
// 飛行三階段、磨坊(mill)吃子(含磨坊內棋子的保護規則)、勝利條件(對手不足3顆棋子或無合法移動)。
const NINEMENSMORRIS_MIN_PLAYERS = 2; // 固定2人1對1，房主在大廳勾選剛好2位參賽者，其餘旁觀，比照blindgomoku的做法
const NM_TOTAL_POINTS = 24;
const NM_PIECES_PER_PLAYER = 9;
const NM_FLY_THRESHOLD = 3; // 場上棋子數剩3顆(含以下)時可以「飛行」到棋盤任意空點，不限相鄰
const NM_TURN_CAP = 300; // 安全回合數上限(移動/飛行階段可能長期拉鋸)，避免極端情況跑不完，達到上限判定平手

// 24個交叉點的(col,row)座標(0~6)，拿來算相鄰關係，前端畫面也用同一份座標畫圖；索引順序：0~7外圈
// (順時針，0是左上角)、8~15中圈、16~23內圈，對應rules/ninemensmorris_game.md「棋盤」一節的三個同心正方形
const NM_POINT_COORDS = [
  [0, 0], [3, 0], [6, 0], [6, 3], [6, 6], [3, 6], [0, 6], [0, 3], // 外圈 0-7
  [1, 1], [3, 1], [5, 1], [5, 3], [5, 5], [3, 5], [1, 5], [1, 3], // 中圈 8-15
  [2, 2], [3, 2], [4, 2], [4, 3], [4, 4], [3, 4], [2, 4], [2, 3], // 內圈 16-23
];
// 16條「磨坊線」，每條3個點——同一直線上湊出連續3顆同色棋子即算一個磨坊(mill)；同時也是計算
// NM_ADJACENCY(相鄰關係)的唯一依據：每條線上緊鄰的兩個點才算真正相鄰，不能跳過中間那個點
const NM_MILL_LINES = [
  [0, 1, 2], [2, 3, 4], [4, 5, 6], [6, 7, 0], // 外圈四邊
  [8, 9, 10], [10, 11, 12], [12, 13, 14], [14, 15, 8], // 中圈四邊
  [16, 17, 18], [18, 19, 20], [20, 21, 22], [22, 23, 16], // 內圈四邊
  [1, 9, 17], [3, 11, 19], [5, 13, 21], [7, 15, 23], // 連接三圈的十字線(上/右/下/左)
];
// 由NM_MILL_LINES推算出的相鄰表：每個點對應一個「可直接移動過去」的鄰居點index陣列(飛行階段不用這份表)
const NM_ADJACENCY = (() => {
  const adj = Array.from({ length: NM_TOTAL_POINTS }, () => new Set());
  for (const line of NM_MILL_LINES) {
    adj[line[0]].add(line[1]);
    adj[line[1]].add(line[0]);
    adj[line[1]].add(line[2]);
    adj[line[2]].add(line[1]);
  }
  return adj.map((s) => [...s]);
})();
// point這一點是否屬於owner目前湊出的某一條磨坊
function nmPointInMill(board, point, owner) {
  return NM_MILL_LINES.some((line) => line.includes(point) && line.every((p) => board[p] === owner));
}
// owner在場上是否還有任何一顆「不在磨坊裡」的棋子——決定對手形成磨坊時，磨坊內的棋子能不能被吃
// (只有owner所有棋子都在磨坊裡時，磨坊內的棋子才能被選為吃子目標)
function nmHasRemovablePieceOutsideMill(board, owner) {
  for (let p = 0; p < board.length; p++) {
    if (board[p] === owner && !nmPointInMill(board, p, owner)) return true;
  }
  return false;
}
// point這顆棋子(屬於owner)能不能被吃掉
function nmCanRemovePiece(board, point, owner) {
  if (board[point] !== owner) return false;
  if (!nmPointInMill(board, point, owner)) return true;
  return !nmHasRemovablePieceOutsideMill(board, owner);
}
// playerId目前場上(不含手中還沒放置)的棋子數
function nmBoardCount(board, playerId) {
  return board.reduce((n, v) => n + (v === playerId ? 1 : 0), 0);
}
// playerId目前所有合法的移動——場上棋子數<=NM_FLY_THRESHOLD時是飛行階段(可以到任一空點)，
// 否則只能移動到NM_ADJACENCY相鄰的空點。純粹拿來給bot決策/合法性檢查共用，玩家實際送出
// nmMove時伺服器仍會逐項重新驗證一次，不直接依賴這份清單本身的順序
function nmLegalMovesFor(board, playerId) {
  const flying = nmBoardCount(board, playerId) <= NM_FLY_THRESHOLD;
  const moves = [];
  for (let from = 0; from < board.length; from++) {
    if (board[from] !== playerId) continue;
    if (flying) {
      for (let to = 0; to < board.length; to++) {
        if (board[to] === null) moves.push({ from, to });
      }
    } else {
      for (const to of NM_ADJACENCY[from]) {
        if (board[to] === null) moves.push({ from, to });
      }
    }
  }
  return moves;
}

// ---------------- hexagon (六角記憶棋) 共用常數/工具 — 魔鬼的計謀系列第十款、也是整個系列改編的
// 最後一款，第一季最終決賽第2局(河錫辰 vs ORBIT，也是實際封王的一局)，詳見rules/hexagon_game.md。
// 這款遊戲資料量明顯比前九款少，賽制細節(計分門檻/數字範圍/每輪時限)多為數位版自訂設計，規則文件
// 內已誠實標註查證過程跟可信度，這裡的常數對應規則文件「數位聚會版」章節列出的具體數字。
const HEXAGON_MIN_PLAYERS = 2; // 固定2人1對1，房主在大廳勾選剛好2位參賽者，其餘旁觀，比照blindgomoku/ninemensmorris的做法
const HG_CELL_COUNT = 19; // 正六邊形蜂巢棋盤，3-4-5-4-3五排格局，查證自Epicstream「3 numbers out of 19」
const HG_NUMBER_MIN = 1;
const HG_NUMBER_MAX = 40; // 每輪從1~40隨機抽19個不重複數字填入棋盤，範圍是數位版自訂(來源沒有交代節目使用的數字範圍)
const HG_MEMORIZE_MS = 15000; // 記憶階段預設15秒，房主可提前跳過
const HG_ANSWER_CAP_MS = 75000; // 搶答階段安全上限75秒，避免雙方都想不出剩餘組合時卡住跑不完
const HG_RECAP_MS = 5000; // 重播階段(公開這一輪完整數字對照表)預設5秒，房主可提前跳過
const HG_WIN_SCORE = 7; // 率先達到7分立刻獲勝——數位版自訂的門檻式計分，參考查證到的最終比分7:5，詳見規則文件查證章節
const HG_ROUND_CAP = 15; // 安全輪數上限，打滿15輪還沒人先到7分就比當下分數高低

// 六角棋盤每排格數(3-4-5-4-3)，換算成畫面座標用；純粹是後端也要知道格子總數對不對(HG_CELL_COUNT)
const HG_ROW_COUNTS = [3, 4, 5, 4, 3];

// 洗牌後取前n個——Fisher-Yates，拿來從1~HG_NUMBER_MAX裡不重複抽HG_CELL_COUNT個數字
function hgShuffledRange(min, max) {
  const arr = [];
  for (let i = min; i <= max; i++) arr.push(i);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
// 排序過的3格index組成的字串key，拿來判斷「這組合是不是已經被猜過/claim過」
function hgComboKey(cells) {
  return [...cells].sort((a, b) => a - b).join(",");
}
// 在numbers(長度19的數字陣列)裡，窮舉所有C(19,3)=969種3格組合，找出加總等於target、且key不在
// excludeKeys(Set)裡的組合，回傳index-triple陣列。969種組合對Worker來說完全不是效能問題，每次都
// 重新窮舉，不特別做增量快取。
function hgFindValidCombos(numbers, target, excludeKeys) {
  const found = [];
  for (let i = 0; i < numbers.length; i++) {
    for (let j = i + 1; j < numbers.length; j++) {
      for (let k = j + 1; k < numbers.length; k++) {
        if (numbers[i] + numbers[j] + numbers[k] !== target) continue;
        const key = hgComboKey([i, j, k]);
        if (excludeKeys && excludeKeys.has(key)) continue;
        found.push([i, j, k]);
      }
    }
  }
  return found;
}

// dice bluff (骰子吹牛) — 喝酒遊戲：骰子篇的第一款遊戲，跟《遊戲的法則》主賽/死亡競賽系列完全獨立，
// 是這個專案第一款不是改編自電視節目、而是直接做「最一般常見版」骰子吹牛(國際俗稱Liar's Dice)的遊戲。
// 刻意不用么點(1)百搭的進階規則(換算加碼公式複雜、邊喝酒邊玩容易搞混)，維持最好懂的版本：每人5顆骰子
// 蓋在碗底，輪流喊「猜全場一共有幾顆骰子是幾點」，下一位要嘛加碼(數量更多、或同數量換更大點數)、
// 要嘛開牌拆穿上一位——猜輸的人(唬爛被拆穿的喊價者，或亂拆穿猜錯的挑戰者)扣一顆骰子+記一杯酒，
// 骰子扣光淘汰，最後留在場上的人優勝；遊戲結束時另外秀出「喝最多杯排行」。
// 這6款喝酒遊戲各自玩家身上記「喝了幾杯」的欄位名稱——過七關因為另外還有sgQuitPenalty(放棄罰的
// 固定20杯shot，跟這個逐次遞增的計數器是分開的概念)才特別取了sgDrinks這個帶字首的名字，其餘5款
// 都單純叫drinks。adjustDrinks這個房主專用訊息(在onMessage()裡跟adjustGems放在一起處理)靠這份
// 對照表找到該調整哪個欄位，不在表裡的gameType(沒有喝酒杯數概念)直接忽略。
const DRINKS_FIELD_BY_GAME_TYPE = {
  dicebluff: "drinks",
  redblack: "drinks",
  dicecompare: "drinks",
  coopholdem: "drinks",
  sevengates: "sgDrinks",
  badluckthree: "drinks",
  brutalbowl: "drinks",
  brutalroulette: "drinks",
  brutal789: "drinks",
  brutal350: "drinks",
};

const DICEBLUFF_STARTING_DICE = 5;
const DICEBLUFF_MIN_PLAYERS = 2;
function rollDiceBluffDice(count) {
  return Array.from({ length: count }, () => 1 + Math.floor(Math.random() * 6));
}

// dwarf dice (內部代號沿用，畫面顯示已改名「Cee-lo骰子」) — 喝酒遊戲：骰子篇第二款。原本是使用者
// 自創的奇幻跑團賭博小遊戲(和加總×倍率)，後來使用者直接貼了 Wikipedia 的 Cee-lo 條目要求改成這個
// 真正的經典骰子賭博遊戲規則，取代原本自創的玩法——內部程式碼識別碼(gameType:"dwarfdice"、dd*
// 欄位、rollDwarfDice等訊息名稱)保留不變(純內部代號，不影響顯示，改名風險比效益大)，但擲骰判定、
// 排名邏輯、平手處理全部換成 Cee-lo 規則：
//   - 三顆骰子分類：三條(triple)＞4-5-6(當然贏，最大)＞對子+單顆(點數，單顆是2~5)＞1-2-3或對子+1
//     (穩輸，敬陪末座)＞其他不成局的組合(重骰，沒有任何取捨可言，直接自動重丟到出現前面四種為止)
//   - 這個專案採用 Wikipedia 描述的「Non-Banking(莊家制)」玩法：不用另外實作莊家/補注(fade)機制，
//     跟這個專案既有的「大家一起下注、湊底池、贏家全拿」架構完全吻合，幾乎不用改動注碼/底池/
//     旁觀邏輯，只需要換骰子的評分與比較方式
//   - 平手處理改成 Wikipedia 提到的「shootout」：打平的玩家從底池分潤改成只有平手的人重新對決，
//     直到分出唯一贏家為止(不再是原本自創版的「平手均分底池」)
const DWARFDICE_MIN_PLAYERS = 2;
const DWARFDICE_DEFAULT_ANTE = 3;
// tier由低到高：0＝穩輸(1-2-3或對子+1)、2＝點數(對子+2~5，數字越大越好)、3＝三條(數字越大越好)、
// 4＝4-5-6(唯一組合，永遠是最高分)。用tier分層再用value分層內比較，跟Wikipedia的排名完全對應：
// 4-5-6 > 三條(大到小) > 點數(大到小) > 1-2-3／對子+1。
function evalCeeLoDice(dice) {
  const [a, b, c] = [...dice].sort((x, y) => x - y);
  if (a === b && b === c) return { tier: 3, value: a };
  if (a === 4 && b === 5 && c === 6) return { tier: 4, value: 6 };
  if (a === 1 && b === 2 && c === 3) return { tier: 0, value: 0 };
  if (a === b || b === c) {
    const pairVal = a === b ? a : b;
    const single = a === b ? c : a;
    if (single === 1) return { tier: 0, value: 0 };
    return { tier: 2, value: single, pairVal };
  }
  return null; // 沒有成局(既不是三條/456/123/對子)，這種組合完全沒有取捨意義，一定要重骰
}
function compareCeeLoDice(a, b) {
  if (a.tier !== b.tier) return a.tier - b.tier;
  return a.value - b.value;
}
function rollDwarfDice3d6() {
  let dice, result;
  // 大約一半的組合都是「沒有成局」要重骰(不成局的骰子沒有任何策略意義，玩家不會想保留它)，
  // 期望重骰次數很低(幾何分布，平均約1次)；1000次保守上限只是防呆，正常情況下不可能觸發
  for (let i = 0; i < 1000; i++) {
    dice = [1, 2, 3].map(() => 1 + Math.floor(Math.random() * 6));
    result = evalCeeLoDice(dice);
    if (result) break;
  }
  if (!result) result = evalCeeLoDice([1, 2, 3]); // 理論上不會走到這裡，純防呆保底
  return { dice, tier: result.tier, value: result.value };
}

// red-black-odd-even-big-small (紅黑單雙大小，傳統俗稱「拔牙」骰子遊戲的多人連線版) — 喝酒遊戲：
// 骰子篇第三款。使用者把這款、上面的骰子吹牛(顯示名稱「三合一之一：吹牛」)、下面的比大小湊成一組
// 「三合一」系列(源自同一支YouTube喝酒遊戲影片)，但明確要求三款分開做成各自獨立的gameType，不是
// 綁在一起的單一遊戲——這款顯示名稱是「三合一之二：紅黑單雙大小」。
// 規則(使用者提供的原始版本)：每人5顆骰子蓋碗，跟骰子吹牛一樣整場輪流當「開局喊價者」的角色。
// 輪到的人看自己的骰子後，從六種類型擇一喊「XX的拿掉」，接著全場所有人(含喊者本人)都要把自己
// 骰子裡符合這個類型的骰子拿掉；此動作完成後，全部人剩餘的骰子放回碗裡重骰，換下一位重複同樣
// 動作，直到有玩家骰子被拿光——拿光的人是這一場(bout)的輸家，記一杯酒；如果是開局喊的第一次就
// 有人直接拿光，算「一擊必殺」，罰兩杯（這裡採「每一場開局的第一次喊價都算」的讀法，不是只有整場
// 遊戲最初的第一場才算，比較符合「每場都有機會被超級雷擊到」的刺激感）。若同時有兩人以上拿光，
// 依照喊價輪轉順序，離目前喊價者最遠(最後被輪到)的那一位算輸家。每場結束後骰子全部重置為5顆，
// 由輸家當下一場的開局喊價者——整場遊戲沒有淘汰、也沒有最終贏家，持續進行到房主按「結束遊戲」
// 收工看喝酒排行榜，精神上跟骰子吹牛的「骰子不會變少」模式一致。
// 傳統拔牙骰子的色點對照(查證得到)：紅＝1、4點；黑＝2、3、5、6點；單＝1、3、5點；雙＝2、4、6點；
// 大＝4、5、6點；小＝1、2、3點——這款遊戲全程數位化，不需要真的做出雙色骰子，直接用點數對照表判斷。
const REDBLACK_STARTING_DICE = 5;
const REDBLACK_MIN_PLAYERS = 2;
const REDBLACK_CATEGORIES = {
  red: { label: "紅的拿掉", faces: [1, 4] },
  black: { label: "黑的拿掉", faces: [2, 3, 5, 6] },
  odd: { label: "單數拿掉", faces: [1, 3, 5] },
  even: { label: "雙數拿掉", faces: [2, 4, 6] },
  big: { label: "大的拿掉", faces: [4, 5, 6] },
  small: { label: "小的拿掉", faces: [1, 2, 3] },
};
function rollRedBlackDice(count) {
  return Array.from({ length: count }, () => 1 + Math.floor(Math.random() * 6));
}

// 比大小(骰子撲克版) — 喝酒遊戲：骰子篇第四款，「三合一」系列第三款，顯示名稱「三合一之三：比大小」。
// 規則(使用者提供的原始版本)：開局所有人同時攤開5顆骰子(這款遊戲整場沒有秘密，初始骰子跟重骰結果
// 都是公開的，跟骰子吹牛/紅黑單雙大小刻意保密不同)，各自選定要重骰的骰子(0~5顆都可以)，全部人選好
// 之後一起重骰，比傳統骰子撲克牌型大小，最小的人是輸家、記一杯酒。牌型由小到大：散牌／一對／兩對／
// 三條／順子(1-2-3-4-5或2-3-4-5-6)／同花(全紅或全黑，預設關閉，房主開局前可選開)／葫蘆／四條／五條。
// 平手處理：比照Cee-lo骰子的「重新對決(shootout)」精神，打平的最小牌型玩家全部重骰全部5顆骰子(不用
// 再選要留哪些)重新比，直到分出唯一輸家為止——這是使用者原始規則沒有明講平手怎麼辦時，套用這個
// 專案既有先例做的數位簡化，已寫進rules文件。牌型內部同分的比大小規則(例如兩人都是一對，怎麼比
// 誰的一對比較大)使用者原始規則也沒有講，採用撲克牌通用的「先比組合數字、再比踢腳牌」慣例補完。
const DICECOMPARE_DICE_COUNT = 5;
const DICECOMPARE_MIN_PLAYERS = 2;
function rollDiceCompareDice(count) {
  return Array.from({ length: count }, () => 1 + Math.floor(Math.random() * 6));
}
// 牌型分類：tier由低到高對應使用者給的順序 1散牌 2一對 3兩對 4三條 5順子 6同花(可選) 7葫蘆 8四條 9五條。
// 由高到低依序檢查(跟evalCoopHoldem5同一套「先查大牌型」寫法)，同分再用tiebreak陣列逐位比大小。
const DC_RED_FACES = [1, 4];
function dcIsFlush(dice) {
  const allRed = dice.every((d) => DC_RED_FACES.includes(d));
  const allBlack = dice.every((d) => !DC_RED_FACES.includes(d));
  return allRed || allBlack;
}
function evalDiceCompareHand(dice, flushEnabled) {
  const sorted = [...dice].sort((a, b) => b - a);
  const counts = {};
  for (const d of dice) counts[d] = (counts[d] || 0) + 1;
  const groups = Object.entries(counts)
    .map(([face, count]) => ({ face: Number(face), count }))
    .sort((a, b) => b.count - a.count || b.face - a.face);
  const uniq = [...new Set(dice)].sort((a, b) => a - b);
  let straightHigh = null;
  if (uniq.length === 5) {
    if (uniq.join(",") === "1,2,3,4,5") straightHigh = 5;
    else if (uniq.join(",") === "2,3,4,5,6") straightHigh = 6;
  }
  const isFlush = flushEnabled && dcIsFlush(dice);
  if (groups[0].count === 5) return { tier: 9, tiebreak: [groups[0].face] };
  if (groups[0].count === 4) return { tier: 8, tiebreak: [groups[0].face, groups[1].face] };
  if (groups[0].count === 3 && groups[1].count === 2) return { tier: 7, tiebreak: [groups[0].face, groups[1].face] };
  if (isFlush) return { tier: 6, tiebreak: sorted };
  if (straightHigh) return { tier: 5, tiebreak: [straightHigh] };
  if (groups[0].count === 3) return { tier: 4, tiebreak: [groups[0].face, ...groups.slice(1).map((g) => g.face)] };
  if (groups[0].count === 2 && groups[1].count === 2) {
    const pairFaces = [groups[0].face, groups[1].face].sort((a, b) => b - a);
    return { tier: 3, tiebreak: [...pairFaces, groups[2].face] };
  }
  if (groups[0].count === 2) return { tier: 2, tiebreak: [groups[0].face, ...groups.slice(1).map((g) => g.face)] };
  return { tier: 1, tiebreak: sorted };
}
const DC_TIER_LABELS = { 1: "散牌", 2: "一對", 3: "兩對", 4: "三條", 5: "順子", 6: "同花", 7: "葫蘆", 8: "四條", 9: "五條" };
function compareDiceCompareHand(a, b) {
  if (a.tier !== b.tier) return a.tier - b.tier;
  const len = Math.max(a.tiebreak.length, b.tiebreak.length);
  for (let i = 0; i < len; i++) {
    const av = a.tiebreak[i] || 0;
    const bv = b.tiebreak[i] || 0;
    if (av !== bv) return av - bv;
  }
  return 0;
}

// indian poker (印第安撲克) — 《遊戲的法則》第一季第6集「抓住小偷」main match對應的death match，
// 規則逐條翻譯自namu.wiki該集頁面：1~10各2張共20張牌(無花色/無人頭)、每輪各發1張貼在額頭上(自己
// 看不到、只有對方看得到)、跟注/加注/棄牌三選一、比大小贏走底池、平手則底池留到下一輪、棄牌時如果
// 自己手上剛好是10還要額外賠對方10籌碼(棄牌當下才揭曉、懲罰對象是棄牌者)、輸光籌碼的人輸掉整場死亡競賽。
// 籌碼設計：跟這個專案其他遊戲共用的「寶石」分開算，是這場死亡競賽獨立的一組籌碼——對照原版節目
// 「1個石榴石=5籌碼」的換算比例，這裡是純粹的說明/情境備註，數位版不會真的從寶石扣款兌換。
// 兩位候補淘汰者開局前預設各20籌碼，開局前可以自己增減(調自己的、對方看得到)；死亡競賽結束後
// 房主按「再開一局」，雙方籌碼一律重置回預設的20，不用像以前那樣去幫輸家補寶石。
const INDIANPOKER_DEFAULT_CHIPS = 20;
const INDIANPOKER_ANTE = 1; // 每輪開局前雙方各自動投入的底注，直接算進這輪的底池
const INDIANPOKER_THINK_MS = 10 * 1000; // 輪到你行動的思考時間限制
const INDIANPOKER_EXTEND_MS = 30 * 1000; // 花籌碼延長的秒數
const INDIANPOKER_EXTEND_COST = 1; // 延長一次要花的籌碼
const INDIANPOKER_DECK_VALUES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
function buildIndianPokerDeck() {
  const deck = [...INDIANPOKER_DECK_VALUES];
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

// number attack (數字攻防 death match) — 使用者原創規則，不是《遊戲的法則》改編。固定2人1v1，每個攻防
// 階段雙方各自擁有一份完整的0~10數字牌(11張)；攻擊方每個小回合先單方面公開下注金額(0~自己目前金幣)，
// 接著雙方同時暗出一張牌、同時公開比大小——只有攻擊方的金幣會變動(贏了拿回本金+等額獎金、輸了扣掉
// 賭注、平手不影響)，防守方金幣全程不動。11張牌出完換防守方變攻擊方(用一份全新的0~10)，兩階段都打完
// 直接比雙方最終金幣多寡，金幣多的贏——不是像印第安撲克那樣打到有人金幣歸零才結束
const NUMBERATTACK_DEFAULT_GOLD = 20;
const NUMBERATTACK_CARD_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

// 皇帝奴隷牌(改編自《賭博破戒録カイジ》的「Eカード」) — 固定2人1v1死亡競賽，房主指定其中一位候補
// 淘汰者當「皇帝方」(拿皇帝牌1張+市民牌4張)、另一位自動當「奴隷方」(拿奴隷牌1張+市民牌4張)，雙方
// 各5張牌，每輪同時暗出一張、同時公開：皇帝勝市民、市民勝奴隷、奴隷勝皇帝(三角克制)、市民對市民平手
// ——因為皇帝方每輪只有出奴隷牌那個組合會輸(其餘情況不是贏就是平手)，皇帝方原作設計就是壓倒性有利，
// 這正是這款死亡競賽的核心心理戰跟不對等張力，不做任何額外平衡。5輪固定打完(雙方手牌剛好各5張，
// 每輪各出1張)，比較誰的獲勝輪數較多決定死亡競賽勝負；沒有下注/籌碼機制，使用者明確要求「不下注，
// 單純比贏的輪數」，也沒有原作那套「先手蓋牌、後手觀察表情再出牌」的心理戰(數位化雙方各自看手機畫面，
// 這個機制做不出效果)，改成雙方同時盲出、一起公開，跟這個專案其他遊戲的簡化慣例一致。
const EMPERORCARD_EMPEROR_HAND = ["emperor", "citizen", "citizen", "citizen", "citizen"];
const EMPERORCARD_SLAVE_HAND = ["slave", "citizen", "citizen", "citizen", "citizen"];
// 從手牌陣列裡移除「一張」指定type的牌(不是全部同type一起移除)，市民牌彼此無法區分，移除任一張即可
function removeOneCard(hand, type) {
  const idx = hand.indexOf(type);
  if (idx === -1) return null;
  const next = [...hand];
  next.splice(idx, 1);
  return next;
}

// 過七關(seven gates) — 喝酒遊戲：撲克牌篇，個人挑戰型玩法(不是玩家互相對戰)：每人各自用一副52張牌
// (不含鬼牌)翻牌猜大小，連續猜中7次算過關成功；猜錯(含打平)不算數、連勝歸零、罰一杯，可以一直挑戰
// 下去直到成功或自己放棄(放棄額外罰20杯shot)。房間裡每個人各玩各的、沒有輪流制，隨時可以翻牌——
// 這跟這個專案其他喝酒遊戲(骰子系/合作德州撲克)都需要輪流或全員同步不同，比較接近「公開，跳過」
// 那種各自獨立進度的結構。數字大小只看點數不看花色：A當1(最小)、J/Q/K是11/12/13(最大)，
// 使用者原始規則沒有特別指定A要當1還是當14(比K還大)，這裡採用最常見的「A最小」慣例。
const SEVENGATES_SUITS = ["S", "H", "D", "C"];
const SEVENGATES_RANKS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]; // A=1...K=13
const SEVENGATES_TARGET_STREAK = 7;
const SEVENGATES_GIVEUP_PENALTY = 20; // 放棄時額外罰的杯數(shot)，跟一般猜錯罰的「一杯」是不同單位
function buildSevenGatesDeck() {
  const deck = [];
  for (const suit of SEVENGATES_SUITS) for (const rank of SEVENGATES_RANKS) deck.push({ rank, suit });
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

// 倒楣三 — 喝酒遊戲：骰子篇第五款，使用者原創(改編自常見的派對骰子遊戲)。分兩個階段：
//   1. 決定「倒楣三」(又稱鬼)：全員輪流擲1顆骰子，誰先擲到3點就是這局的倒楣三，沒擲到3就換下一位繼續擲。
//   2. 正式擲骰：從倒楣三的下家開始，全員(含倒楣三本人)輪流擲2顆骰子，依和/對子規則觸發喝酒效果：
//      - 和為7：上家喝1杯／和為8：下家喝1杯／和為9：自己喝1杯——這三條互不衝突，各自獨立判定
//        (例如擲出3+4=7，只會觸發「和為7」，不會額外因為骰子裡有3而觸發別的效果，因為使用者提供的
//        規則清單裡「有3就罰」只在下面第4條的「雙3」這個特例存在，沒有單獨列「骰子裡出現任一顆3」
//        這種通用觸發條件)
//      - 兩顆骰子點數相同(對子)：擲骰的人可以指定除了自己以外的任一玩家喝1杯
//      - 兩顆骰子剛好都是3(雙3)：倒楣三喝2杯，而且擲骰的人「額外」再指定一人喝1杯(疊加在對子規則上，
//        不是取代)——這是雙3這個特例比一般對子多出來的懲罰
//      沒有固定局數，跟骰子吹牛/紅黑單雙大小/比大小同一套「房主隨時可以結束看喝酒排行」設計。
const BADLUCKTHREE_MIN_PLAYERS = 2;

// 殘暴系列——使用者一次丟來4款喝酒骰子遊戲的口述摘要(疑似YouTube影片字幕/逐字稿，細節有語音
// 轉文字誤差)，逐一用WebSearch/WebFetch查證+AskUserQuestion跟使用者確認過每款的實際規則細節
// 才動工，避免猜錯規則整批重做。4款都是自己專屬gameType(不是同一款遊戲的變體)，欄位字首依序
// 是bb(殘暴碗公)/br(殘暴輪盤)/b7(殘暴789)/b3(殘暴350)。

// 殘暴碗公 — 喝酒遊戲：骰子篇第六款。玩家喊一個1~6的號碼，自己擲手上的骰子(骰子數從1顆開始，
// 每完整輪過一輪全員就+1顆，最多7顆)，骰出幾顆等於喊的號碼，自己就喝幾杯——是喊號的人自己承擔
// 風險，不是「其他人喝」。純考驗運氣的自虐遊戲，沒有輸贏名次，全員在第7輪(7顆骰子)都輪完一次
// 之後遊戲自然結束(也可以讓房主隨時提前手動結束)。
const BRUTALBOWL_MIN_PLAYERS = 2;
const BRUTALBOWL_MAX_DICE = 7;

// 殘暴輪盤 — 喝酒遊戲：骰子篇第七款。1顆骰子+6個編號1~6的杯子，輪流擲骰，擲到幾點那個編號的
// 杯子累加次數+1，哪個杯子的累加次數先達到門檻次數，剛好擲出那一次的人就要把那杯喝掉，該杯歸零繼續玩。
// 這款規則的累加方式(次數而不是點數)、誰喝(觸發當下的擲骰者)都是使用者確認過的版本，不是網路上
// 查得到的標準化玩法。門檻原本固定9次，2026-08-18先改固定1次，同一次對話裡使用者再改成
// 「開局時房主自己決定門檻數字」，預設值2——跟殭屍遊戲的zombieCount同一種「房主開局可調」模式。
const BRUTALROULETTE_MIN_PLAYERS = 2;
const BRUTALROULETTE_CUP_COUNT = 6;
const BRUTALROULETTE_DEFAULT_THRESHOLD = 2;
const BRUTALROULETTE_MAX_THRESHOLD = 20; // 沒有規則上限，抓一個夠寬鬆但仍能防呆的數字

// 殘暴789 — 喝酒遊戲：骰子篇第八款，取自Drinkfy網站的完整版規則(比使用者原始口述更詳細，
// 已跟使用者確認過採用這個版本)。2顆骰子+1個公杯，輪到的人擲骰：和為7加酒到公杯(不用喝)、
// 和為8自己喝半杯、和為9自己喝整杯、擲出兩個1可以指定任一玩家把公杯喝完(公杯歸零)、擲出對子
// (不含1,1)則發骰順序反轉。只要這次自己有喝到酒(骰到8或9)，同一個人要繼續擲，直到沒喝到酒
// 才換下一家(對子反轉、雙1指定都不算「自己喝到酒」，這兩種情況解決完照樣換下一家)。
const BRUTAL789_MIN_PLAYERS = 2;

// 殘暴350 — 喝酒遊戲：骰子篇第九款，改編自經典「骰子300/350」門檻遊戲(跟使用者確認過採用這個
// 有明確規則的門檻版本，不是「骰出來的點數就是喝多少酒」)。一次擲5顆骰子，1顆算100分、5顆算
// 50分、其餘點數不計分，總分要滿350分才算過關；完全沒有1或5(必定0分)直接喝1杯；全部都是1跟5、
// 或總分500分以上，罰更多(2杯)；有計分但沒滿350分，沒過關也喝1杯。沒有輪流制，每個人各自
// 獨立擲自己的骰子(跟過七關同一套free-for-all設計)，隨時想擲就擲，不用等別人。
const BRUTAL350_MIN_PLAYERS = 2;
const BRUTAL350_DICE_COUNT = 5;
const BRUTAL350_THRESHOLD = 350;
const BRUTAL350_EXTRA_THRESHOLD = 500;

// coop hold'em (合作德州撲克) — 喝酒遊戲：撲克牌篇第一款，跟「骰子篇」是同一個「喝酒遊戲」大分類下
// 的姊妹系列，但玩法完全跟骰子無關。核心跟這個專案其他遊戲最大的不同：這是**全員合作**、只有「通關
// 成功／失敗」二元結果，沒有個人名次高低。每人發2張手牌(秘密)，公牌照標準德州撲克順序揭曉(翻牌3張／
// 轉牌1張／河牌1張)，全場5輪之間反覆重新排列「大家覺得自己牌力第幾強」的順位(1＝最強)，只有第5輪
// (河牌揭曉後)排出的最終順位才會拿來對答案——如果完全符合每個人實際牌力的大小順序，全員通關成功；
// 只要有任何一組順序排錯，全員各罰一杯酒。
// 「搶順位」機制(嚴格輪流制，使用者明確選定的方向)：固定發言順序(開局隨機排一次，全場5輪都沿用)，
// 每輪每人恰好輪到一次動作，可以「維持原順位」(要先已經有號碼)／「選一個目前空著的號碼」／「搶別人
// 手上的號碼」(對方被搶掉的那個瞬間變成沒有號碼，要等下一次輪到自己才能重選，不會在同一輪內插隊補救)。
// 每輪N個回合的single pass跑完後，如果還有人沒號碼，系統自動把剩下的號碼由小到大依序分給他們(chAutoFilledIds
// 記錄這輪被自動補位的人，畫面上要清楚標示，不能不明不白)——這個安全網保證每輪結束時一定是一份完整的
// 1~N排列，避免「搶」這個動作在single-pass結構下可能讓某人整輪都沒有號碼卡住的邊界情況。
const COOPHOLDEM_MIN_PLAYERS = 2;
const COOPHOLDEM_MAX_PLAYERS = 10; // 52張牌扣掉5張公牌、每人2張手牌，理論上限遠高於這裡，但比照其他多人遊戲給個實際聚會規模的上限
const CH_SUITS = ["S", "H", "D", "C"];
function buildCoopHoldemDeck() {
  const deck = [];
  for (const suit of CH_SUITS) for (let rank = 2; rank <= 14; rank++) deck.push({ rank, suit }); // 11~14＝J/Q/K/A
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

// 標準德州撲克「7選5取最佳牌型」：category 0~8由低到高＝高牌／一對／兩對／三條／順子／同花／葫蘆／
// 四條／同花順(含皇家同花順，本質上就是順子中最大的同花順，不用另外分類)；同category內用tiebreak
// 陣列逐位比大小(數字都是真實牌面值2~14，A可以當最大也可以在A-2-3-4-5「輪子」順子裡當最小的1使用)
const CH_CATEGORY_LABELS = ["高牌", "一對", "兩對", "三條", "順子", "同花", "葫蘆", "四條", "同花順"];
function evalCoopHoldem5(cards) {
  const ranks = cards.map((c) => c.rank).sort((a, b) => b - a);
  const suits = cards.map((c) => c.suit);
  const isFlush = suits.every((s) => s === suits[0]);
  const counts = {};
  for (const r of ranks) counts[r] = (counts[r] || 0) + 1;
  const groups = Object.entries(counts)
    .map(([r, c]) => ({ rank: Number(r), count: c }))
    .sort((a, b) => b.count - a.count || b.rank - a.rank);
  const uniqRanks = [...new Set(ranks)];
  let straightHigh = null;
  if (uniqRanks.length === 5) {
    if (uniqRanks[0] - uniqRanks[4] === 4) straightHigh = uniqRanks[0];
    else if (uniqRanks.join(",") === "14,5,4,3,2") straightHigh = 5; // A-2-3-4-5輪子順，5是最大牌
  }
  if (isFlush && straightHigh) return { category: 8, tiebreak: [straightHigh] };
  if (groups[0].count === 4) return { category: 7, tiebreak: [groups[0].rank, groups[1].rank] };
  if (groups[0].count === 3 && groups[1].count === 2) return { category: 6, tiebreak: [groups[0].rank, groups[1].rank] };
  if (isFlush) return { category: 5, tiebreak: ranks };
  if (straightHigh) return { category: 4, tiebreak: [straightHigh] };
  if (groups[0].count === 3) return { category: 3, tiebreak: [groups[0].rank, ...groups.slice(1).map((g) => g.rank)] };
  if (groups[0].count === 2 && groups[1].count === 2) {
    const pairRanks = [groups[0].rank, groups[1].rank].sort((a, b) => b - a);
    return { category: 2, tiebreak: [...pairRanks, groups[2].rank] };
  }
  if (groups[0].count === 2) return { category: 1, tiebreak: [groups[0].rank, ...groups.slice(1).map((g) => g.rank)] };
  return { category: 0, tiebreak: ranks };
}
function chCombinations5(cards) {
  const result = [];
  const n = cards.length;
  for (let a = 0; a < n; a++)
    for (let b = a + 1; b < n; b++)
      for (let c = b + 1; c < n; c++)
        for (let d = c + 1; d < n; d++)
          for (let e = d + 1; e < n; e++) result.push([cards[a], cards[b], cards[c], cards[d], cards[e]]);
  return result; // 7張選5張，固定21種組合
}
function compareCoopHoldemResult(a, b) {
  if (a.category !== b.category) return a.category - b.category;
  const len = Math.max(a.tiebreak.length, b.tiebreak.length);
  for (let i = 0; i < len; i++) {
    const av = a.tiebreak[i] || 0;
    const bv = b.tiebreak[i] || 0;
    if (av !== bv) return av - bv;
  }
  return 0; // 真的完全打平(連踢腳牌都一樣)，這種情況兩人之間的順位排哪邊都算對
}
function evalCoopHoldem7(cards) {
  let best = null;
  for (const combo of chCombinations5(cards)) {
    const r = evalCoopHoldem5(combo);
    if (!best || compareCoopHoldemResult(r, best) > 0) best = r;
  }
  return best;
}
function chCardLabel(card) {
  const rankLabel = { 11: "J", 12: "Q", 13: "K", 14: "A" }[card.rank] || String(card.rank);
  return `${rankLabel}${{ S: "♠", H: "♥", D: "♦", C: "♣" }[card.suit]}`;
}

// 房間先建立、遊戲類型後選：這個清單是唯一的合法gameType名單，join時可以不帶gameType(留到之後用
// selectGameType訊息才決定)；normalizeGameType()/freshPlayerForGameType()同時給join handler
// 和selectGameType handler共用，確保兩個進入點初始化玩家的邏輯完全一致，不會分岔維護兩份。
const VALID_GAME_TYPES = [
  "election",
  "abundance",
  "zombie",
  "streak",
  "swordshield",
  "horserace",
  "confinedhorserace",
  "thief",
  "openpass",
  "beandilemma",
  "formulaauction",
  "foodchain",
  "yutstrategy",
  "ones23",
  "dicebluff",
  "dwarfdice",
  "indianpoker",
  "numberattack", // 數字攻防——使用者原創死亡競賽，固定2人攻防對決，跟indianpoker同一種1v1死亡競賽結構
  "emperorcard", // 皇帝奴隷牌——改編自《賭博破戒録カイジ》的「Eカード」，固定2人1v1死亡競賽，房主指定皇帝/奴隷方
  "picturegame", // S1E8 main match，玩法類似《說書人》——目前只有架構(房間/影片)，規則之後再補
  "turtlesoup", // 海龜湯——不屬於《遊戲的法則》任何一集，純解謎派對遊戲，跟主賽/死亡競賽系列分開列一區
  "coopholdem", // 合作德州撲克——喝酒遊戲：撲克牌篇第一款，全員合作、二元通關/失敗結果，跟骰子篇是姊妹系列
  "redblack", // 紅黑單雙大小(顯示名稱「三合一之二」)——喝酒遊戲：骰子篇，跟dicebluff/dicecompare同屬「三合一」系列但各自獨立
  "dicecompare", // 比大小(顯示名稱「三合一之三」)——喝酒遊戲：骰子篇，骰子撲克牌型比大小
  "sevengates", // 過七關——喝酒遊戲：撲克牌篇，個人翻牌猜大小挑戰，連中7次過關，猜錯罰酒、放棄罰更多
  "badluckthree", // 倒楣三——喝酒遊戲：骰子篇，先輪流擲1顆骰子決定誰是「倒楣三/鬼」，之後輪流擲2顆骰子依和/對子規則罰酒
  "brutalbowl", // 殘暴碗公——喝酒遊戲：骰子篇，喊號+自己擲骰(1~7顆遞增)，骰出幾顆等於喊號自己就喝幾杯
  "brutalroulette", // 殘暴輪盤——喝酒遊戲：骰子篇，1顆骰子+6個編號杯子，累加到1次(擲到就喝)該杯子擲出者要喝
  "brutal789", // 殘暴789——喝酒遊戲：骰子篇，2顆骰子+公杯，7加酒/8半杯/9整杯/雙1指定/對子反轉
  "brutal350", // 殘暴350——喝酒遊戲：骰子篇，5顆骰子門檻遊戲，1=100分/5=50分，滿350過關，沒1或5直接喝
  // 魔鬼的計謀系列——改編自韓國生存綜藝《The Devil's Plan》，跟《遊戲的法則》系列分開列的全新分類，
  // 單局計分制、不套用跨集數的死亡競賽選拔(比照turtlesoup/coopholdem的做法)
  "virusgame", // 病毒遊戲——第一季Day1主賽，秘密身分(恐怖分子/研究員/調查員/一般公民)+號碼鄰居病毒擴散+研發解藥，詳見rules/virus_game.md
  "rulesrace", // 規則賽跑——第一季Day2主賽，開局各自選1張個人規則卡，依字數排出手順序，輪流擲骰在賽道上前進，詳見rules/rulesrace_game.md
  "secretnumber", // 秘密數字——第一季Day3主賽，每人暗中分配1~100不重複號碼(連本人都不知道)，靠交易情報票做加減乘除推理，時限到依猜測答案卷計分，詳見rules/secretnumber_game.md
  "zoogame", // 動物園——第一季Day4主賽，每人暗中分配3個動物目標序列+1張保密條件卡，5×5共用棋盤靠反向密封拍賣拼磚塊，結束依連線+條件計分，詳見rules/zoogame_game.md
  "landgrab", // 搶地盤——第一季Day5主賽，16×16共用棋盤，輪流用俄羅斯方塊形狀圈地(需連接自己地盤、不可碰別人地盤)，結束依最大正方形邊長計分，詳見rules/landgrab_game.md
  "blindgomoku", // 盲人五子棋——第一季Day5隱藏關卡，魔鬼的計謀系列第六款，固定2人1對1對戰，15×15標準五子棋棋盤，盤面進行中只公開「有沒有子」不公開歸屬(靠記憶對戰)，結束才完整揭曉，詳見rules/blindgomoku_game.md
  "equationhilo", // 算式高低——第一季Day6主賽，魔鬼的計謀系列第七款，每輪用手牌數字/符號卡自製算式追求結果接近1(低)或20(高)，秘密同時選高低對賭，同側最接近目標的人分走該側彩池，籌碼歸零淘汰觀戰，詳見rules/equationhilo_game.md
  "threeinrow4p", // 四人三連棋——第一季Day6獎勵賽，魔鬼的計謀系列第八款，房主指定4位參賽者共用4×4棋盤，輪流放置或移動棋子(同格最多疊3層、只有頂端棋子算數)，率先湊出己方頂端棋子連3線者獲勝，詳見rules/threeinrow4p_game.md
  "ninemensmorris", // 九子棋——第一季最終決賽第1局(河錫辰 vs ORBIT)，魔鬼的計謀系列第九款，固定2人1對1，標準24點三同心正方形棋盤，每人9顆棋子，放置/移動/飛行三階段，湊三連線(磨坊)可吃對手棋子，對手不足3顆或無合法移動即落敗，詳見rules/ninemensmorris_game.md
  "hexagon", // 六角記憶棋——第一季最終決賽第2局(河錫辰 vs ORBIT)，也是實際封王的一局(河錫辰在此局取勝、以2連勝提前奪冠，第三局骰子撲克沒有真的玩到)，魔鬼的計謀系列第十款、也是整個第一季系列改編的最後一款，固定2人1對1，19格正六邊形棋盤，記憶數字→換成字母代號→搶答湊3格數字等於目標數字，答對加分答錯扣分，率先7分獲勝，詳見rules/hexagon_game.md(資料量明顯比前九款少，賽制細節多為自訂推測，文件內已誠實標註)
];

function normalizeGameType(raw) {
  return VALID_GAME_TYPES.includes(raw) ? raw : null;
}

function freshPlayerForGameType(gameType, name) {
  const player =
    gameType === "election"
      ? { name, connected: true, isCandidate: false, chips: 0, received: {}, votedFor: null }
      : gameType === "abundance"
      ? { name, connected: true, tickets: STARTING_TICKETS, totalBread: 0, choice: null, locked: false }
      : gameType === "zombie"
      ? {
          name,
          connected: true,
          role: "human",
          initialZombie: false,
          winPoints: 0,
          touchedEver: {},
          acted: false,
          infectedRound: null,
          antidoteCount: 1, // 一開始1瓶，允許用寶石購買時可以累加(不是布林值，因為可能不只1瓶)
          touchRequestFrom: null, // 有人想跟我接觸、等我回應
          touchRequestTo: null, // 我發出接觸邀請、等對方回應
          antidoteEligibleUntil: null, // 解藥可用視窗的到期時間戳(視窗長度由房主開局設定)
        }
      : gameType === "streak"
      ? { name, connected: true, isCandidate: false, streak: 0, bestStreak: 0, queueIndex: 0, finished: false, busy: false }
      : gameType === "swordshield"
      ? {
          name,
          connected: true,
          team: null,
          isLeader: false,
          weapons: null,
          weaponsReady: false,
          alive: true,
          shieldCharges: 0,
        }
      : gameType === "horserace"
      ? {
          name,
          connected: true,
          availableChips: HR_STARTING_CHIPS,
          betsByHorse: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0 },
          betThisRound: {},
          locked: false,
          myClue: null,
          myExtraClues: [], // 花寶石額外買到的線索，累加、不會取代掉原本的myClue
        }
      : gameType === "confinedhorserace"
      ? {
          name,
          connected: true,
          chrTeamIndex: null, // 隊伍(配對)索引，開局隨機配對決定
          availableChips: HR_STARTING_CHIPS,
          betsByHorse: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0 },
          betThisRound: {},
          locked: false,
        }
      : gameType === "thief"
      ? { name, connected: true, village: null, isThief: false, gold: THIEF_STARTING_GOLD, votedFor: null }
      : gameType === "openpass"
      ? {
          name,
          connected: true,
          oppPoints: 0,
          oppOwnedTiers: [],
          oppReady: false,
          oppQueue: [],
          oppQueueIndex: 0,
          oppFormula: [],
          oppPendingCard: null,
          oppPassesLeft: OPP_PASS_BUDGET,
          oppDone: false,
          oppResultValue: null,
        }
      : gameType === "beandilemma"
      ? { name, connected: true, team: null, beansLeft: BD_STARTING_BEANS, contributedThisRound: null, locked: false }
      : gameType === "formulaauction"
      ? {
          name,
          connected: true,
          cubesLeft: [...FA_STARTING_CUBES],
          wonTiles: [],
          submittedFormula: null, // 玩家手動排列後按「送出」才登記進來，草稿(還沒送出的排列)只存在client端
          submittedValue: null,
        }
      : gameType === "foodchain"
      ? {
          name,
          connected: true,
          fcRole: null,
          fcAlive: true,
          fcZone: null,
          fcMustReturnHome: false,
          fcHungerStreak: 0,
          fcAte: false,
          fcDisguise: null,
          fcCrowGuess: null,
          fcPeekQuota: 1,
          fcPeeksUsed: 0,
          fcDeathRound: null,
          fcKills: 0,
        }
      : gameType === "yutstrategy"
      ? {
          name,
          connected: true,
          yutTeamId: null, // 開局前自由選隊，null代表還沒選(或旁觀下注)
          yutPieces: null,
          yutBetTeamId: null,
          yutBetAmount: 0,
        }
      : gameType === "ones23"
      ? { name, connected: true, hand: freshHand(), wins: 0, busy: false }
      : gameType === "dicebluff"
      ? { name, connected: true, dice: [], diceCount: DICEBLUFF_STARTING_DICE, drinks: 0, eliminated: false }
      : gameType === "dwarfdice"
      ? { name, connected: true } // 骰子丟出來當下就公開(輪流丟本來就是要立刻揭曉)，沒有秘密欄位要存，room層級的ddRollLog就夠了
      : gameType === "indianpoker"
      ? { name, connected: true, ipIsCandidate: false, ipChips: INDIANPOKER_DEFAULT_CHIPS } // 自己的牌本身就是唯一的秘密欄位，但那是「這一輪」的資料存在room層級(this.ipCards)，不是玩家的長期狀態；ipChips是這場死亡競賽獨立的籌碼，預設20
      : gameType === "numberattack"
      ? { name, connected: true, naIsCandidate: false, naGold: NUMBERATTACK_DEFAULT_GOLD } // 出的牌是room層級的暫存秘密(this.naSubmittedCards)，不是玩家長期欄位；naGold是這場死亡競賽獨立的金幣，預設20
      : gameType === "emperorcard"
      ? { name, connected: true, ecIsCandidate: false } // 皇帝/奴隷身分跟手牌都是room層級狀態(this.ecEmperorId/ecEmperorHandLeft等)，玩家本身沒有專屬欄位；沒有下注/籌碼機制不用存錢
      : gameType === "picturegame"
      ? { name, connected: true } // 架構先上線，還沒有實際玩法，沒有任何專屬欄位要存
      : gameType === "turtlesoup"
      ? { name, connected: true } // 誰是關主/題目/湯底/問答全部存在room層級(this.ts*)，玩家本身沒有專屬欄位
      : gameType === "coopholdem"
      ? { name, connected: true, drinks: 0 } // 手牌(this.chHole)/順位claim(this.chOrder)都是room層級的暫存狀態，不是玩家長期欄位；drinks是這款遊戲唯一要記在玩家身上的東西
      : gameType === "redblack"
      ? { name, connected: true, dice: [], drinks: 0 } // 跟骰子吹牛同款欄位形狀，沒有diceCount/eliminated——這款遊戲沒有永久淘汰，每場結束骰子就重置回5顆
      : gameType === "dicecompare"
      ? { name, connected: true, dice: [], drinks: 0, dcKeepIndices: null } // dcKeepIndices＝這一輪選好要保留(不重骰)的骰子索引，null代表還沒選、等所有人選好才會一起重骰
      : gameType === "sevengates"
      ? { name, connected: true, sgDeck: [], sgCurrentCard: null, sgStreak: 0, sgDrinks: 0, sgQuitPenalty: 0, sgFinished: false, sgWon: false } // 每人各自的挑戰進度，sgDeck是這位玩家專屬的一副牌(不是room共用)
      : gameType === "badluckthree"
      ? { name, connected: true, drinks: 0 } // 骰子丟出來當下就公開，沒有秘密欄位要存，跟dwarfdice同款「只留drinks」的極簡形狀
      : gameType === "brutalbowl"
      ? { name, connected: true, drinks: 0 } // 喊號後自己擲自己的骰子，沒有秘密欄位要存
      : gameType === "brutalroulette"
      ? { name, connected: true, drinks: 0 } // 6個杯子的累加次數是room層級狀態(this.brCupCounts)，玩家本身沒有專屬欄位
      : gameType === "brutal789"
      ? { name, connected: true, drinks: 0 } // 公杯累加量/發骰方向都是room層級狀態，玩家本身沒有專屬欄位
      : gameType === "brutal350"
      ? { name, connected: true, drinks: 0 } // 每個人各自獨立擲骰、沒有秘密要遮罩(跟過七關一樣現場骰出來大家都看得到)
      : gameType === "virusgame"
      ? {
          name,
          connected: true,
          vRole: null, // "terrorist" | "researcher" | "investigator" | "citizen"，開局startVirusGame才分配
          vHasAntibody: false, // 一般公民裡隨機1人，連本人都不會被告知
          vAlive: true,
          vInfectedRound: null, // 被感染的那一輪編號，null代表目前沒有感染中
          vInfectUsed: false, // 恐怖分子專屬，整場僅1次
          vBulletUsed: false, // 恐怖分子專屬，整場僅1次(調查員的子彈用vInvestigatorShotRound另外算，因為調查員是每輪都有1發)
          vInvestigatorShotRound: null, // 調查員上次開槍是第幾輪，跟this.round相等代表這輪已經用過
          vDeathCause: null, // "bullet" | "virus"，只有結算畫面才會顯示，公開state只看得到alive
          vDeathRound: null,
        }
      : gameType === "rulesrace"
      ? {
          name,
          connected: true,
          rrRuleId: null, // 開局picking階段選的個人規則卡id，開賽前立即公開(這款遊戲不設保密規則卡)
          rrPosition: 0, // 0=起點，RR_TRACK_LENGTH=終點
          rrInPrison: false,
          rrEscapeCards: 0,
          rrFinished: false,
          rrFinishRank: null, // 抵達終點的名次，null代表還沒到
        }
      : gameType === "secretnumber"
      ? {
          name,
          connected: true,
          snTickets: snFreshTickets(), // {add,mul,div,zero} 各1張起手
          snTradeTo: null, // { targetId, ticketType } 我發出還沒被回應的交易邀請
          snTradeFrom: null, // { fromId, fromName, ticketType } 別人發給我還沒回應的交易邀請
          snTradedWith: [], // 跟哪些玩家id成交過(不論哪一種票)，只是bot AI優先避免重複用、跟公開紀錄用
          snGuessOwn: null, // 我猜自己是幾號，null代表還沒填
          snGuessOthers: {}, // { targetId: number } 我猜其他人是幾號，沒填的人不在這個物件裡
        }
      : gameType === "zoogame"
      ? {
          name,
          connected: true,
          zgSequence: [], // 私藏目標序列(3個動物，開局才會真正產生)，開局前維持空陣列
          zgRevealIndex: null, // 公開的是zgSequence裡的第幾個位置(0-based)，開局才會決定
          zgCondition: null, // { more, less } 保密條件卡，開局才會產生，結算才公開
          zgCoins: ZG_STARTING_COINS,
          zgBid: null, // { box: "A"|"B", amount } 這一輪還沒揭曉的密封下注，揭曉後清空
        }
      : gameType === "landgrab"
      ? {
          name,
          connected: true,
          lgFaceCell: null, // 開局分配的起始格index，開局前維持null
          lgCouponUsed: false, // 拼塊交換券整場僅限使用1次
        }
      : gameType === "blindgomoku"
      ? { name, connected: true } // 棋盤真實歸屬/回合順序全部是room層級狀態(this.bgBoard/this.bgParticipantIds等)，玩家本身沒有專屬欄位——房主直接在大廳勾選2位參賽者開局，不像indianpoker/numberattack那樣需要toggleCandidate自願報名
      : gameType === "equationhilo"
      ? {
          name,
          connected: true,
          eqhlChips: 0, // 開局startEquationHiLo才真正設成EQHL_STARTING_CHIPS，這裡先放0；獨立於gems，遊戲結束才依最終籌碼換算寶石
          eqhlHand: null, // {numbers:[{id,value}...], ops:{"+":bool,"-":bool,"×":bool,"÷":bool,"√":bool}}，每輪開始才發，誰這輪還在場記在room層級this.eqhlActiveIds
          eqhlSubmission: null, // {tokens, side, result}，攤牌前是唯一的秘密，只透過sendPlayerSecrets/私訊管道給本人，publicState只看得到「送出了沒」的布林
          eqhlBusted: false, // 籌碼歸零就標記，之後的輪次自動排除、變成觀戰，不會被真的踢出房間
        }
      : gameType === "threeinrow4p"
      ? { name, connected: true } // 棋盤真實歸屬/出手順序全部是room層級狀態(this.trBoard/this.trParticipantIds等)，玩家本身沒有專屬欄位——房主直接在大廳勾選4位參賽者開局，不像indianpoker/numberattack那樣需要toggleCandidate自願報名，比照blindgomoku的做法
      : gameType === "ninemensmorris"
      ? { name, connected: true } // 棋盤真實歸屬/出手順序全部是room層級狀態(this.nmBoard/this.nmParticipantIds等)，玩家本身沒有專屬欄位——房主直接在大廳勾選2位參賽者開局，比照blindgomoku/threeinrow4p的做法
      : gameType === "hexagon"
      ? { name, connected: true, hgScore: 0 } // 棋盤數字/字母/目標數字/搶答紀錄全部是room層級狀態(this.hgNumbers等)，玩家身上只需要記自己的累積分數；房主直接在大廳勾選2位參賽者開局，比照blindgomoku/ninemensmorris的做法
      : { name, connected: true }; // gameType still null — generic pre-selection lobby, minimal shape
  player.gems = 0; // universal cross-game tally, self-adjustable from any lobby screen regardless of gameType
  return player;
}

export class GameRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sessions = new Map(); // ws -> {id, name}
    this.players = new Map(); // id -> player record (shape depends on gameType)
    this.gameType = null; // "ones23" | "election" | "abundance" | "zombie" | "streak", locked in on first join
    this.hostId = null;
    this.hostVote = null; // {targetId, targetName, proposerId, votes:{playerId:boolean}} — 通用「投票替換房主」，跟gameType無關
    this.phase = "lobby"; // shared initial value; meaning of subsequent values depends on gameType

    // ones23 fields
    this.duels = new Map(); // duelId -> {aId, bId, aCard, bCard}
    this.exchanges = new Map(); // exchangeId -> {fromId, toId, offerValue, wantValue}
    this.duelLog = []; // every resolved duel, in order — public, since card counting is meant to be transparent
    this.endsAt = null;

    // universal death-match selection (免死金牌 + 候補淘汰者) — the default cross-game convention every
    // gameType uses unless it already has its own bespoke selection rule (election: 當選者指定；
    // swordshield: 獲勝隊伍指定候補淘汰者→候補淘汰者指定死亡競賽對手；thief/foodchain: 結構本來就不是單一
    // 分數排名，各自的村莊/角色勝利條件已經完整決定輸贏；streak本身就是死亡競賽，不需要再選一次候補).
    // sole top scorer gets 2 immunity tokens to freely hand out (incl. to self), tied top scorers each get 1
    // automatically; the sole bottom scorer then picks their own death-match partner from non-immune players;
    // a tied bottom score is resolved by the champion(s) picking which tied player is the actual 候補淘汰者
    // (chooseTieLoser) — replaces the old "交給荷官裁定" placeholder, see dmTieCandidateIds below
    this.dmWinners = []; // top-score id(s), computed once the game ends
    this.dmTokensAllocated = false; // true once immunity is settled (auto for a tie, or the sole winner has chosen)
    this.dmImmuneIds = []; // player ids holding a 免死金牌 this round
    this.dmLoser = null; // sole bottom-scorer id, or the tie-winner's pick once resolved
    this.dmLastPlaceTie = false; // true whenever the bottom score/ranking was tied, even after chooseTieLoser resolves it (kept for history/UI)
    this.dmTieCandidateIds = []; // the tied bottom players a champion can pick from via chooseTieLoser; empty if no tie or no eligible candidate
    this.dmPartnerId = null; // who the loser picked to join them in the death match

    // election fields
    this.campaignMinutes = 5;
    this.registrationEndsAt = null;
    this.campaignEndsAt = null;
    this.electionPhaseToken = 0;

    // abundance fields (round/roundPhase also reused by zombie game below; a room only ever plays one gameType)
    this.round = 0;
    this.roundPhase = null; // abundance: "choosing" | "revealed"; zombie: "active" | "revealed"
    this.abundancePhaseToken = 0;

    // zombie fields
    this.roundEndsAt = null;
    this.zombieRoundMinutes = 3;
    this.zombieAntidoteMinutes = 1; // 每次接觸後解藥可用視窗的長度，開局時房主可以調整，預設1分鐘
    this.zombieAllowPurchase = false; // 開局時房主決定要不要開放「用寶石購買解毒劑」
    this.zombiePhaseToken = 0;
    // 公開的接觸紀錄：只記錄「誰跟誰接觸過、第幾輪」，完全不含感染結果，所有人都看得到
    this.zombieTouchLog = [];

    // streak (連勝遊戲 death match) fields
    this.streakCandidateIds = []; // exactly 2 once locked in
    this.streakQueue = []; // shared ordered list of "other player" ids both candidates challenge through
    this.streakDuels = new Map(); // duelId -> {candidateId, opponentId, candidateThrow, opponentThrow}

    // sword & shield (劍與盾) fields
    this.swSubPhase = null; // "weaponAssign" | "combat" | "reveal" (only meaningful once phase === "playing"/"ended")
    this.swTeams = { verita: [], falso: [] }; // team -> ordered array of player ids (also the attack order)
    this.swRound = 0;
    this.swAttackingTeam = null; // which team went first this round
    this.swNextTurnTeam = null; // whose turn is next (alternates, falls back to the other team if empty)
    this.swRoundQueue = { verita: [], falso: [] }; // ids who haven't attacked yet this round, per team
    this.swCurrentAttackerId = null; // whose turn it is to declare an attack right now
    this.swPendingAttack = null; // {attackerId, targetId, side, claimedWeapon, defenderClaim, revealedAttackerWeapon, revealedDefenderHasShield}
    this.swWinningTeam = null;
    this.swEliminationCandidateId = null;
    this.swDeathMatchOpponentId = null;

    // horse race (詐欺賽馬) fields
    this.hrRound = 0; // 1-12 once playing
    this.hrRoundPhase = null; // "betting" | "revealed"
    this.hrMovements = []; // hrMovements[roundIndex 0-11] = {1: move, ..., 8: move}
    this.hrPositions = {}; // horseNum -> current position (revealed progressively)
    this.hrFinalRanking = []; // horseNum ordered rank1..rank8, computed at start, only revealed at game end
    this.hrRoundLog = []; // [{round, movements: {...}, positionsAfter: {...}}] — public, revealed progressively

    // confined scamming horse race (監禁詐欺賽馬) fields — 沿用horserace同一套round/movement/betting流程，
    // 這裡只放這款額外多出來的隊伍配對+線索市場狀態
    this.chrRound = 0;
    this.chrRoundPhase = null; // "betting" | "revealed"
    this.chrMovements = [];
    this.chrPositions = {};
    this.chrFinalRanking = [];
    this.chrRoundLog = [];
    this.chrTeams = []; // [[id1,id2], ...] 開局隨機配對，索引固定不變
    this.chrBasicClues = {}; // teamIndex -> 該隊的基本線索文字(2人共用、對其他隊保密)
    this.chrMarketClues = {}; // key("A"/"B"/"C") -> 線索文字，內容保密，只有真的買過的隊伍才會私訊收到
    this.chrMarketPurchasedBy = { A: [], B: [], C: [] }; // key -> 已購買的teamIndex陣列(公開資訊，只公開「誰買了」不公開內容)
    this.chrMarketPurchaseCount = 0; // 全場購買次數，決定下一次購買的價格(3+這個數字)
    this.chrPublicCluePool = []; // 3張預先產生、依序公開的線索
    this.chrPublicClues = []; // 已經公開的部分(chrPublicCluePool的前綴)

    // catch the thief (抓住小偷) fields
    this.thiefRound = 0; // 1-10
    this.thiefSubPhase = null; // "voting" | "resolved"
    this.thiefBigVillage = []; // ids currently in the big village (population is constant all game)
    this.thiefSmallVillage = []; // ids currently in the small village
    this.thiefExiledBig = null; // {id, name, tally} once this round's big-village vote resolves
    this.thiefExiledSmall = null; // same shape for small village
    this.thiefWealthRevealLog = []; // [{round, amounts:[...]}] — anonymized, no names, public every even round
    this.thiefResult = null;

    // open, pass (公開，跳過) fields — most state lives on player records, this room only tracks the shared sub-phase
    this.oppSubPhase = null; // "buying" | "revealing"

    // bean's dilemma (豆子的兩難) fields
    this.bdRound = 0; // 1-5
    this.bdRoundPhase = null; // "contributing" | "revealed"
    this.bdRedIds = [];
    this.bdWhiteIds = [];
    this.bdRedWins = 0;
    this.bdWhiteWins = 0;
    this.bdRoundLog = []; // [{round, redTotal, whiteTotal, winner}]
    this.bdResult = null;

    // formula auction (算式拍賣) fields
    this.faLots = []; // shuffled lot queue, only unresolved lots remain
    this.faLotIndex = 0;
    this.faCurrentLot = null; // {type,value} currently up for auction
    this.faCurrentHighBid = null; // {playerId, cubeValue}
    this.faLotEndsAt = null;
    this.faLotTimer = null; // setTimeout handle, not serialized
    this.faVoided = false; // this lot was voided by a tie-bid
    this.faResult = null;

    // food chain (먹이사슬 / 食物鏈) fields
    this.fcRound = 0; // 0 = peeking/setup phase before round1, 1-4 once playing
    this.fcSubPhase = null; // "peeking" | "moving" | "attacking"
    this.fcRoleOwner = {}; // roleId -> playerId, built once at start
    this.fcResult = null;

    // 策略擲柶 (전략 윷놀이) fields — 2026-08-09改版：從「固定2隊、每隊候補淘汰者+1夥伴＝4人」
    // 開放成「N隊、每隊人數不限」，開局前自由選隊，隊伍各自協商決定成員
    this.yutSubPhase = null; // "teamPick" (自由選隊) | "choosing" (等這輪的投票者選正反面) | "deciding" (輪到的人選棋子/是否抄捷徑) | "reveal"
    this.yutTeams = []; // [{id, name, memberIds:[]}]，開局前房主可以增減隊伍數量，玩家自由選要加入哪隊
    this.yutTurnOrder = []; // 所有隊伍成員攤平接龍(隊伍順序→隊內加入順序)，固定一次，開局才產生
    this.yutTurnIndex = 0;
    this.yutFaces = {}; // playerId -> "front"|"back", cleared every round once all投票者都選好
    this.yutCurrentVoters = []; // 這一輪負責選正反面的4位玩家id：從輪到行動的人所在隊伍開始，不夠4人就往下一隊借
    this.yutDecisionEndsAt = null; // 目前這個決定(choosing的投票／deciding的選棋子)的限時倒數到期時間，client端自己偵測逾時自動送出
    this.yutTeamExtensionsLeft = {}; // teamId -> 剩餘延長次數，開局重置為3，同隊任何成員快來不及都能花掉自己隊的額度
    // 牛/馬(extraTurn)會先連續累積擲、不會馬上要求移動——這個佇列存著「還沒執行」的每一次擲柶結果
    // {name, steps, extraTurn, frontCount}，累積到擲出不是牛/馬那次才停止累積、進入deciding讓玩家
    // 自己選要先執行佇列裡的哪一項、用哪隻馬執行，直到整個佇列清空
    this.yutPendingQueue = [];
    // 吃子照舊會給一次額外擲的機會，但延後到整條佇列都執行完才觸發(不是吃子當下馬上多擲)，
    // 這個旗標記錄「這一整條佇列resolve的過程中，有沒有任何一步吃到子」
    this.yutQueueHadCapture = false;
    this.yutRoundLog = []; // [{moverId, moverName, frontCount, resultName, steps, moveDesc}] most recent first, capped
    this.yutWinnerTeamId = null; // 隊伍id，一旦決定就代表遊戲結束
    this.yutBetsLocked = false;

    // dice bluff (骰子吹牛) fields — 喝酒遊戲：骰子篇，跟主賽/死亡競賽系列完全獨立的分類
    this.dbTurnOrder = []; // 這局固定的發話順序(開局隨機洗牌一次，之後淘汰的人原地跳過，不重排)
    this.dbTurnIndex = 0; // 目前輪到this.dbTurnOrder[this.dbTurnIndex % length]喊價/拆牌
    this.dbRound = 0;
    this.dbCurrentBid = null; // {quantity, face} 目前檯面上最新的喊價，null代表這輪還沒人喊過
    this.dbCurrentBidderId = null;
    this.dbCurrentRoundBids = []; // 這一輪目前為止的喊價紀錄(公開，不含骰子內容)，拆牌時整包塞進dbRoundLog
    this.dbRoundLog = []; // 每輪拆牌後的完整紀錄(含開牌後的骰子內容，此時公開才安全)，最新的在最前面
    this.dbWinnerId = null; // 只剩一人還有骰子時設定
    this.dbOnesWild = true; // 數字1當任意數，每輪開始重置為true；這輪只要有人喊價指名1，立刻永久關閉到這輪結束
    this.dbLoseDice = true; // true=標準規則(猜輸扣骰子，扣光淘汰)；false=骰子不會變少(只記喝酒杯數，房主自己按結束遊戲)

    // dwarf dice (畫面顯示為「Cee-lo骰子」，內部代號保留) fields — 喝酒遊戲：骰子篇第二款
    this.ddAnte = DWARFDICE_DEFAULT_ANTE; // 每輪固定注碼，開局時房主設定一次，整場遊戲不變
    this.ddRound = 0;
    this.ddPot = 0; // 這一輪目前收到的底池總額
    this.ddParticipantIds = []; // 這一輪付得起注碼、真正下注參賽的玩家id(整輪固定，shootout重新對決時turnOrder會縮小但這份名單不變)
    this.ddTurnOrder = []; // 目前這一輪(或shootout子輪)還沒丟骰子的玩家id順序
    this.ddTurnIndex = 0;
    this.ddShootout = false; // 平手了，目前正在讓平手的玩家重新對決分勝負
    this.ddRollLog = []; // 這一輪(含shootout)目前為止已經公開的丟骰結果，最新在最後面；同一位玩家可能出現兩次(shootout重骰)，判定贏家只看每人最後一筆
    this.ddRoundLog = []; // 每輪結束後的完整紀錄(含贏家/底池/所有人的骰子)，最新在最前面
    this.ddWaiting = false; // 少於2人付得起注碼，暫停等房主處理(補寶石給大家，或直接結束遊戲)
    this.ddWinnerId = null; // 手動結束遊戲時可能沒有意義，只在ended畫面顯示用

    // redblack (紅黑單雙大小／傳統「拔牙」，顯示名稱「三合一之二」) fields — 喝酒遊戲：骰子篇第三款
    this.rbTurnOrder = []; // 這局固定的喊價者輪轉順序(開局隨機洗牌一次，整場沿用，不會有人被淘汰所以不用跳過機制)
    this.rbTurnIndex = 0; // 目前輪到this.rbTurnOrder[this.rbTurnIndex % length]當開局喊價者
    this.rbBout = 0; // 第幾場(每次有人被拿光骰子、開新一場就+1)
    this.rbFirstCallOfBout = true; // 這一場目前是不是還沒喊過任何一次——true時如果剛好拿光算「一擊必殺」罰兩杯
    this.rbRoundLog = []; // 每一場結束後的完整紀錄，最新在最前面
    this.rbBlind = false; // 使用者明確規則：全場所有人手上都只剩最後1顆骰子時，接下來就不能再看自己那顆骰子的點數，
    // 靠感覺盲喊——每次重骰後重新判定，直到這一場結束(有人被拿光、重新洗回5顆)才解除

    // dicecompare (比大小，骰子撲克版，顯示名稱「三合一之三」) fields — 喝酒遊戲：骰子篇第四款
    this.dcRound = 0;
    this.dcFlushEnabled = false; // 房主開局前選的房規，預設關閉(同花在這個色點分佈下太不平衡)
    this.dcPhase = null; // "selecting"＝等大家選好要重骰哪些骰子；平手shootout是全自動連續重骰比較，不需要額外的phase等玩家操作
    this.dcRoundLog = []; // 每輪結束後的完整紀錄(含shootout重新對決的每一輪過程)，最新在最前面

    // badluckthree (倒楣三) fields — 喝酒遊戲：骰子篇第五款，見上面buildSevenGatesDeck()後面那段
    // 完整規則說明。bt3GhostId是null代表還在「決定倒楣三」階段，有值代表已經進入正式擲骰階段——
    // 用同一個欄位反推目前是哪個階段，不用另外存stage
    this.bt3TurnOrder = []; // 決定階段+正式擲骰共用同一份座位順序(開局隨機洗牌一次，不會變)
    this.bt3TurnIndex = 0; // 目前輪到this.bt3TurnOrder[this.bt3TurnIndex % length]擲骰
    this.bt3GhostId = null; // 「倒楣三/鬼」的玩家id
    this.bt3DetermineLog = []; // 決定階段每個人擲出的點數紀錄，最新在最前面
    this.bt3RollLog = []; // 正式擲骰階段的完整紀錄，最新在最前面
    this.bt3PendingDesignateRollerId = null; // 不是null代表輪到這位玩家從「指定他人喝」的選項裡挑人，其他人的擲骰行動要暫停等他選完
    this.bt3PendingDesignateReason = null; // "pair" | "ghostPair"——給client顯示不同提示文字用

    // brutalbowl (殘暴碗公) fields — 喝酒遊戲：骰子篇第六款
    this.bbTurnOrder = []; // 座位順序(開局隨機洗牌一次，整場沿用)
    this.bbTurnIndex = 0;
    this.bbDiceCount = 1; // 目前這一輪要擲幾顆骰子，從1開始，全員都輪完一次就+1，最多到BRUTALBOWL_MAX_DICE
    this.bbRoundLog = []; // 每次喊號+擲骰的完整紀錄，最新在最前面

    // brutalroulette (殘暴輪盤) fields — 喝酒遊戲：骰子篇第七款
    this.brTurnOrder = [];
    this.brTurnIndex = 0;
    this.brCupCounts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 }; // 6個編號杯子目前各自累加的次數
    this.brRoundLog = [];
    this.brThreshold = BRUTALROULETTE_DEFAULT_THRESHOLD; // 房主開局可調整，預設2

    // brutal789 (殘暴789) fields — 喝酒遊戲：骰子篇第八款
    this.b7TurnOrder = [];
    this.b7TurnIndex = 0;
    this.b7Direction = 1; // 1＝依座位順序正向發骰，-1＝對子反轉後的逆向
    this.b7CupAdds = 0; // 公杯目前累加了幾次(每次骰到和為7就+1)，被指定的人要一口氣喝掉這個累加量
    this.b7RollLog = [];
    this.b7PendingDesignateRollerId = null; // 擲出兩個1時，輪到這位玩家指定誰喝完公杯

    // brutal350 (殘暴350) fields — 喝酒遊戲：骰子篇第九款，跟過七關一樣free-for-all沒有輪流制，
    // 這裡不需要turnOrder/turnIndex，每個人各自獨立擲自己的骰子
    this.b3RollLog = []; // 全場的擲骰紀錄，最新在最前面

    // virus game (病毒遊戲) fields — 魔鬼的計謀系列第一款，round/roundPhase/roundEndsAt跟zombie/
    // abundance共用同一組欄位(見上面的說明)，這裡只放這款遊戲專屬的部分
    this.vgRoundMinutes = 3;
    this.vgPhaseToken = 0;
    this.vgSeatOrder = []; // 開局隨機排一次的座位號碼順序(index0=1號)，病毒依這個順序往左右鄰居擴散
    this.vgResearchTarget = null; // 研究員團隊這一輪目前選定要猜的公民id，每輪重置
    this.vgResearchStreak = 0; // 研究員連續猜中的輪數，累計到2就研發成功、公民陣營立即獲勝
    this.vgLastTerroristKillerId = null; // 最後一位被消滅的恐怖分子是誰打死的(供調查員的皮斯加成判斷)
    this.vgLastTerroristKillRound = null;
    this.vgFinishReason = null; // "cure" | "eliminate" | "wipeout" | "timeout"，結算畫面顯示用

    // rules race (規則賽跑) fields — 魔鬼的計謀系列第二款，這款遊戲不重用round/roundPhase的「輪數倒數計時」
    // 語意，而是拿roundPhase存"picking"(選規則卡階段) | "racing"(輪流擲骰賽跑階段)，phase本身仍是
    // 通用的"lobby"|"playing"|"ended"
    this.rrTurnOrder = []; // 依規則卡字數排序算出的出手順序(玩家id陣列)，picking結束時算一次、racing期間不變
    this.rrTurnIndex = 0; // 目前輪到rrTurnOrder的第幾個index(找不到還沒抵達終點的人時會自動往後找)
    this.rrGroupRule = null; // "blue" | "red" | "yellow" | null，辦公室三選一「修改團體規則」目前生效的顏色
    this.rrFinishOrder = []; // 依抵達終點先後排的玩家id陣列，決定最終名次
    this.rrPendingOffice = null; // { playerId } 有人降落辦公室格、正在等待三選一，非null時暫停輪替下一位
    this.rrChainCount = 0; // 這個人這回合「再擲一次」已經連續幾次，安全上限RR_MAX_CHAIN_ROLLS

    // secret number (秘密數字) fields — 魔鬼的計謀系列第三款，round/roundEndsAt跟zombie/virusgame
    // 共用同一組「時限倒數」語意，但這款遊戲沒有分輪次(round固定顯示1)，時限到或房主提前結束直接
    // 一次性結算，不是像zombie/virusgame那樣一輪一輪循環
    this.snRoundMinutes = SN_DEFAULT_ROUND_MINUTES;
    this.snRoundEndsAt = null;
    this.snPhaseToken = 0; // 跟zombiePhaseToken/vgPhaseToken同一套模式，讓過期的setTimeout自動失效
    this.snNumbers = {}; // { playerId: number(1~100) } 開局隨機分配、彼此不重複，連玩家本人都看不到——唯一的秘密狀態，故意不放進player物件本身，避免任何publicState序列化疏忽外洩
    this.snTradeLog = []; // 公開：只有「誰跟誰用了哪種情報票交易」，不含交易結果內容
    this.snFinalResult = null; // 結算後的完整結果(含真實號碼)，phase==="ended"時公開；重開新局會被清空

    // zoo game (動物園) fields — 魔鬼的計謀系列第四款，roundPhase借用"bidding"(密封下注中)|"placing"
    // (贏家正在把磚塊放上棋盤)，phase本身仍是通用的"lobby"|"playing"|"ended"
    this.zgBoard = []; // 長度25的陣列，每格是動物key或null(空格)，開局才會初始化成全null
    this.zgRoundEndsAt = null; // 這一輪密封下注的截止時間戳
    this.zgPhaseToken = 0; // 跟snPhaseToken同一套模式，讓過期的setTimeout自動失效
    this.zgCurrentBoxes = null; // { A: [animal,...], B: [animal,...] } 這一輪公開的兩箱磚塊內容
    this.zgPendingPlacement = null; // { placerId, box, tiles: [animal,...], filled: [tileIndex,...] } 有人正在逐塊放置磚塊
    this.zgRoundLog = []; // 公開：每一輪拍賣結算後的完整紀錄(含雙方押注金額、贏的箱子、放置者)，最新在最前面
    this.zgFinalResult = null; // 結算後的完整結果(含每人目標序列/條件卡/分數)，phase==="ended"時公開；重開新局會被清空

    // indian poker (印第安撲克 death match) fields — 抓住小偷(S1E6)的死亡競賽，跟streak/yutstrategy
    // 一樣是獨立房間、房主直接建立，兩位候補淘汰者用toggleCandidate自願報名(欄位是ipIsCandidate，
    // 存在player物件上)；純1v1，不需要像streak那樣抽其他玩家當對手佇列
    this.ipCandidateIds = []; // 鎖定的2位候補淘汰者id
    this.ipDeck = []; // 這一批20張牌(1~10各2張)還沒發出去的
    this.ipRound = 0; // 累計輪數(純顯示用)
    this.ipRoundInBatch = 0; // 1~10，滿10輪換新的一批20張牌重洗
    this.ipCards = {}; // {playerId: 這一輪自己額頭上的牌面值}——只有room記得，任何一方都不會被告知「自己的」牌
    this.ipBets = {}; // {playerId: 這一輪目前為止投入的籌碼}
    this.ipTurnId = null; // 目前輪到誰行動(加注/跟注/棄牌)
    this.ipTurnEndsAt = null; // 這次輪到的人幾點之前要行動完，超過用戶端會自動棄牌；花籌碼延長會往後推
    this.ipCarryPot = 0; // 平手時這一輪的底池不重置，累加到下一輪的底池裡
    this.ipRoundLog = []; // 每輪結算後的完整紀錄(含雙方牌面、底池、贏家)，最新在最前面
    this.ipResult = null; // 整場死亡競賽結束時的最終結果(誰輸光籌碼)

    // number attack (數字攻防 death match) fields —— 使用者原創規則(不是《遊戲的法則》哪一集的改編)，
    // 跟indianpoker同一種「固定2位候補淘汰者1v1、其他人旁觀」死亡競賽結構：toggleCandidate報名(欄位
    // naIsCandidate)，房主開startNumberAttack；一場遊戲固定剛好2個攻防階段(phaseNum 1→2)，第一階段
    // 誰攻誰防隨機決定(規則沒指定，跟這個專案其他「誰先手」隨機的慣例一致)，兩階段都打完直接比雙方
    // 最終金幣多寡，不會像indianpoker那樣打到有人金幣歸零才結束
    this.naCandidateIds = []; // 鎖定的2位候補淘汰者id
    this.naAttackerId = null; // 目前這個階段誰是攻擊方
    this.naDefenderId = null; // 目前這個階段誰是防守方
    this.naPhaseNum = 0; // 1或2，目前(或最後)是第幾個攻防階段
    this.naAttackerHandLeft = []; // 目前攻擊方這個階段還剩下哪些0~10的數字牌可以出
    this.naDefenderHandLeft = []; // 目前防守方這個階段還剩下哪些0~10的數字牌可以出
    this.naCurrentBet = null; // 這個小回合攻擊方已公開的下注金額，null代表這回合還沒下注
    this.naSubmittedCards = {}; // {playerId: 出的牌面值}——雙方都出牌前彼此保密，只有room記得，跟streak的rpsThrow同一套模式
    this.naSubRoundNum = 0; // 這個階段累計第幾個小回合(純顯示用，換階段會歸零)
    this.naRoundLog = []; // 每個小回合(或快捷省略)的結算紀錄，最新在最前面
    this.naResult = null; // 整場死亡競賽結束時的最終結果(雙方金幣、贏家，打平時tie=true)

    // emperor card (皇帝奴隷牌 death match) fields —— 改編自《賭博破戒録カイジ》的「Eカード」，跟numberattack
    // 同一種「toggleCandidate報名2位+房主開局、其他人自動旁觀」死亡競賽結構，但這款額外多一步：房主要
    // 先指定2位候補淘汰者裡誰是皇帝方(另一位自動是奴隷方)，因為兩邊牌組不對等、不是自願報名就能決定的。
    // 使用者明確修正過的規則：只要這一輪不是「市民對市民」(也就是奴隷對皇帝、皇帝對市民、市民對奴隷
    // 任何一種決定出勝負的組合)，這一局立刻結束，不需要繼續打完剩下的牌——只有雙方剛好都出市民才算
    // 平手、牌照樣消耗、繼續下一輪。因為雙方各自的皇帝牌/奴隷牌都只有1張、市民各4張，最晚第5輪
    // 雙方手上就只剩下那張皇帝/奴隷牌，一定會分出勝負，所以理論上不會真的打成平手收場。
    this.ecCandidateIds = []; // 鎖定的2位候補淘汰者id
    this.ecEmperorId = null; // 房主指定的皇帝方玩家id
    this.ecSlaveId = null; // 自動是另一位候補淘汰者
    this.ecEmperorHandLeft = []; // 皇帝方還剩下哪些牌可以出("emperor"|"citizen")
    this.ecSlaveHandLeft = []; // 奴隷方還剩下哪些牌可以出("slave"|"citizen")
    this.ecSubmittedCards = {}; // {playerId: 出的牌type}——雙方都出牌前彼此保密，跟streak的rpsThrow/numberattack同一套模式
    this.ecRoundNum = 0; // 累計打了第幾輪(平手也算一輪)
    this.ecRoundLog = []; // 每輪結算後的完整紀錄，最新在最前面
    this.ecResult = null; // 整場死亡競賽結束時的最終結果(誰是分出勝負那一輪的贏家)

    // turtle soup (海龜湯) fields — 純解謎派對遊戲，不是《遊戲的法則》裡的環節，也刻意不接跨遊戲的
    // 免死金牌/候補淘汰者/寶石結算邏輯(海龜湯沒有輸贏排名，寶石排行box還是會顯示，但沒有自動結算)。
    // 關主(出題玩家)由房主指定，不是自願報名也不是自動輪替；phase流程：lobby(等房主指定關主)→
    // setup(關主填題目/湯面/湯底)→playing(其他人自由提問、關主逐題回答Y/N/D)→ended(關主公布完整湯底)。
    this.tsPuzzlerId = null; // 關主的玩家id，designateTurtleSoupPuzzler由房主指定
    this.tsTitle = ""; // 題目標題(公開)
    this.tsSurface = ""; // 湯面(題目敘述，公開，從setup階段開始就看得到)
    this.tsAnswer = ""; // 湯底(秘密答案，只有揭曉後才會出現在publicState裡，masking邏輯在turtleSoupPublicState())
    this.tsRevealed = false; // 關主按revealTurtleSoupAnswer後變true，答案才公開、phase轉ended
    this.tsQuestions = []; // [{id, playerId, playerName, text, verdict: null|"Y"|"N"|"D", ts}]，全程公開，前端可篩選
    this.tsNextQId = 1; // 問題id的簡單遞增計數器，answerTurtleSoupQuestion靠這個id定位要回答哪一題
    // 關主主動提示：跟上面的Y/N/D問答完全獨立的一份清單——關主不用等人問到才回答，隨時可以自己打一段
    // 明確的文字提示推大家一把，沒有次數/代價限制。跟題庫的「建議回答」(hints，只有關主自己看得到的
    // 判斷小抄)是兩回事，這裡刻意用不同的欄位名稱(tsHints vs 題庫的hints)避免混淆——這份是公開給全員看的。
    this.tsHints = []; // [{id, text, ts}]
    this.tsNextHintId = 1;
    // 這一局用的題目如果來自題庫(PuzzleLibrary，見上面獨立的Durable Object)、或關主出題時順手存進題庫，
    // 就會記住對應的題庫id——純粹讓關主端能在playing階段查詢/新增這道題的「建議回答」提示清單，
    // room本身完全不碰題庫資料，只是記一個id字串，實際CRUD都是client直接呼叫/api/turtlesoup/library
    this.tsLibraryPuzzleId = null;

    // coop hold'em (合作德州撲克) fields — 喝酒遊戲：撲克牌篇第一款，全員合作、跟其他遊戲的排名/免死
    // 金牌/候補淘汰者機制完全無關(不呼叫dmWinners那套通用流程，海龜湯之後第二款不接的遊戲)
    this.chDeck = []; // 52張牌洗好、還沒發出去的部分
    this.chHole = {}; // {playerId: [card, card]} 全場皆秘密，只有本人透過yourCoopHoldemHole看得到，開局發一次整場不變
    this.chCommunity = []; // 依round progressively揭曉，最多5張，公開
    this.chRound = 0; // 1~5
    this.chTurnOrder = []; // 固定發言順序，開局隨機排一次，全場5輪都沿用
    this.chTurnIndex = 0; // 這一輪(single pass)目前輪到this.chTurnOrder[this.chTurnIndex]動作，每輪重新從0開始
    this.chOrder = {}; // {playerId: 1~N} 目前這一輪的順位指認狀態(公開，這就是遊戲的討論核心，不是秘密)；round1開局是空的{}，之後每輪從上一輪的最終結果繼續
    this.chAutoFilledIds = []; // 這一輪single pass跑完後，系統自動補位的玩家id(還沒被搶到號碼的人)，每輪重置，畫面要清楚標示
    this.chResult = null; // 遊戲結束(第5輪跑完)後的完整結算：{success, violations, trueRanking, hole, community}

    // 修正一個實測確認過的嚴重資料遺失問題：這個class原本完全沒有把玩家/分數/遊戲進度寫進
    // durable storage，全部只活在記憶體裡——只要所有WebSocket連線同時斷開一段時間(每個人手機
    // 都鎖螢幕、wifi不穩、中場休息)，Cloudflare就可能把這個Durable Object從記憶體驅逐掉，之後
    // 玩家用同一個房號重新連回來，會發現房間變成一片空白(玩家名單、分數、進行到一半的遊戲全部
    // 消失)——這是正式環境實測(關掉唯一連線、等90秒、重新連回同一個房號)確認過的真實情況，不是
    // 理論風險。修法：建構子最後面用blockConcurrencyWhile讀回上次存的快照(如果有的話)蓋掉上面
    // 的預設初始值，讓DO重新啟動時能接著上次的進度繼續，不會歸零。用`this.state?.xxx`保留防護，
    // 是因為既有的白箱測試(FakeStorage)沒有實作get/put/blockConcurrencyWhile，這裡安全跳過即可、
    // 不影響那些測試原本要驗證的遊戲邏輯本身。
    if (this.state && typeof this.state.blockConcurrencyWhile === "function") {
      this.state.blockConcurrencyWhile(async () => {
        try {
          const snapshot = await this.state.storage?.get?.("snapshot");
          if (snapshot) {
            this.restoreState(snapshot);
            this.rebuildBotSockets();
          }
        } catch (err) {
          console.error("[GameRoom] 讀取存檔快照失敗，維持全新房間狀態：", err);
        }
      });
    }
  }

  // DO重新啟動後，this.players裡bot開頭id的機器人玩家紀錄本身會正確從快照還原(純資料、Map序列化
  // 沒問題)，但每個機器人專屬的假WebSocket(用來呼叫onMessage()代替機器人送出動作)沒辦法跨重啟
  // 存活——這裡重新幫每一位機器人補一份新的，並在遊戲還在進行中的話重新啟動bot排程(舊實例的
  // setTimeout鏈已經隨著舊實例一起消失，不會自動接續)
  rebuildBotSockets() {
    this.botSockets = new Map();
    for (const [id, p] of this.players.entries()) {
      if (!id.startsWith("bot")) continue;
      const fakeWs = { send: () => {}, __isBot: true };
      this.sessions.set(fakeWs, { id, name: p.name });
      this.botSockets.set(id, fakeWs);
    }
    const electionActivePhases = this.phase === "registration" || this.phase === "campaign" || this.phase === "voting";
    const lobbyOrPlayingGames = ["streak", "indianpoker", "numberattack", "emperorcard"];
    const lobbyOrPlayingActive = lobbyOrPlayingGames.includes(this.gameType) && (this.phase === "lobby" || this.phase === "playing");
    const shouldResume = this.phase === "playing" || (this.gameType === "election" && electionActivePhases) || lobbyOrPlayingActive;
    if (this.botSockets.size > 0 && shouldResume) {
      this.resumeBotScheduling();
    }
  }

  // 依目前的gameType(election、以及有「大廳自願參選」設計的死亡競賽小遊戲還要看目前處在哪個階段)
  // 決定要恢復哪一種機器人排程——目前已實作機器人AI的遊戲有ones23、election、streak、indianpoker、
  // numberattack、emperorcard，其他遊戲選了機器人數量>0時，client端還是走原本的純本機solo模擬
  // (不會建立真房間、不會落到這裡)
  resumeBotScheduling() {
    if (this.gameType === "ones23") {
      this.scheduleOnes23BotTick();
    } else if (this.gameType === "election") {
      if (this.phase === "registration") this.scheduleElectionRegistrationBots();
      else if (this.phase === "campaign") this.scheduleElectionCampaignBots();
      else if (this.phase === "voting") this.scheduleElectionVotingBots();
    } else if (this.gameType === "streak") {
      if (this.phase === "lobby") this.scheduleStreakLobbyBots();
      else if (this.phase === "playing") this.scheduleStreakBotTick();
    } else if (this.gameType === "indianpoker") {
      if (this.phase === "lobby") this.scheduleIndianPokerLobbyBots();
      else if (this.phase === "playing") this.scheduleIndianPokerBotMove();
    } else if (this.gameType === "numberattack") {
      if (this.phase === "lobby") this.scheduleNumberAttackLobbyBots();
      else if (this.phase === "playing") this.maybeScheduleNumberAttackBotMoves();
    } else if (this.gameType === "emperorcard") {
      if (this.phase === "lobby") this.scheduleEmperorCardLobbyBots();
      else if (this.phase === "playing") this.maybeScheduleEmperorCardBotMoves();
    } else if (this.gameType === "dicebluff") {
      if (this.phase === "playing") this.scheduleDiceBluffBotMove();
    } else if (this.gameType === "redblack") {
      if (this.phase === "playing") this.scheduleRedBlackBotMove();
    } else if (this.gameType === "dicecompare") {
      if (this.phase === "playing") this.maybeScheduleDiceCompareBotMoves();
    } else if (this.gameType === "dwarfdice") {
      if (this.phase === "playing") this.scheduleDwarfDiceBotMove();
    } else if (this.gameType === "coopholdem") {
      if (this.phase === "playing") this.scheduleCoopHoldemBotMove();
    } else if (this.gameType === "sevengates") {
      if (this.phase === "playing") this.scheduleSevenGatesBots();
    } else if (this.gameType === "badluckthree") {
      if (this.phase === "playing") {
        if (this.bt3PendingDesignateRollerId) this.scheduleBadLuckThreeBotDesignate();
        else this.scheduleBadLuckThreeBotMove();
      }
    } else if (this.gameType === "brutalbowl") {
      if (this.phase === "playing") this.scheduleBrutalBowlBotMove();
    } else if (this.gameType === "brutalroulette") {
      if (this.phase === "playing") this.scheduleBrutalRouletteBotMove();
    } else if (this.gameType === "brutal789") {
      if (this.phase === "playing") {
        if (this.b7PendingDesignateRollerId) this.scheduleBrutal789BotDesignate();
        else this.scheduleBrutal789BotMove();
      }
    } else if (this.gameType === "brutal350") {
      if (this.phase === "playing") this.scheduleBrutal350Bots();
    } else if (this.gameType === "virusgame") {
      if (this.phase === "playing") this.scheduleVirusGameBotTick();
    } else if (this.gameType === "rulesrace") {
      if (this.phase === "playing") this.scheduleRulesRaceBotTick();
    } else if (this.gameType === "secretnumber") {
      if (this.phase === "playing") this.scheduleSecretNumberBotTick();
    } else if (this.gameType === "zoogame") {
      if (this.phase === "playing") this.scheduleZooGameBotTick();
    } else if (this.gameType === "landgrab") {
      if (this.phase === "playing") this.scheduleLandGrabBotTick();
    } else if (this.gameType === "blindgomoku") {
      if (this.phase === "playing") this.scheduleBlindGomokuBotTick();
    } else if (this.gameType === "equationhilo") {
      if (this.phase === "playing") this.scheduleEquationHiLoBotTick();
    } else if (this.gameType === "threeinrow4p") {
      if (this.phase === "playing") this.scheduleThreeInRow4pBotTick();
    } else if (this.gameType === "ninemensmorris") {
      if (this.phase === "playing") this.scheduleNineMensMorrisBotTick();
    } else if (this.gameType === "hexagon") {
      if (this.phase === "playing" && this.hgPhase === "answering") this.scheduleHexagonBotTick();
    }
  }

  // 幫房間加入N位機器人玩家——機器人在this.players裡就是一筆跟真人玩家形狀完全一樣的紀錄(用
  // freshPlayerForGameType()建立，跟真人join時用的是同一個函式)，差別只在id是"bot1"/"bot2"這種
  // 固定格式(讓client端既有的`p.id.startsWith("bot")`判斷式直接可以認得出來、不用改任何client
  // 邏輯)，而且用一個「假的WebSocket」(send()直接no-op丟棄、不會真的送到任何地方)登記進
  // this.sessions——這樣機器人對房間來說「看起來」就是普通的一個session，之後只要呼叫
  // this.onMessage(fakeWs, {type:"challenge",...})這種合成訊息，就能完全重複使用現有、已經測試過
  // 的訊息處理邏輯(session/me的查找、驗證、廣播全部原封不動)，不用另外寫一份平行的機器人專用邏輯、
  // 也不會有邏輯兜不起來的風險。
  addBots(count) {
    if (!this.gameType || count <= 0) return;
    this.botSockets = this.botSockets || new Map();
    const letters = "ABCDEFGHIJKL";
    const startIdx = this.botSockets.size;
    const n = Math.min(12, Math.max(0, Math.floor(count)));
    for (let i = 0; i < n; i++) {
      const idx = startIdx + i;
      const botId = `bot${idx + 1}`;
      if (this.players.has(botId)) continue;
      const botName = `電腦${letters[idx] || idx + 1}`;
      const player = freshPlayerForGameType(this.gameType, botName);
      player.token = crypto.randomUUID();
      this.players.set(botId, player);
      const fakeWs = { send: () => {}, __isBot: true };
      this.sessions.set(fakeWs, { id: botId, name: botName });
      this.botSockets.set(botId, fakeWs);
    }
  }

  // ---------------- ones23機器人AI：鏡射client端soloScheduleOnes23BotDuels()/soloResolveBotVsBotDuel()
  // 的決策邏輯，但這裡是真的透過this.onMessage()送出真正的challenge/playCard訊息，會確實反映在
  // 伺服器權威狀態上、真人玩家也看得到 ----------------

  scheduleOnes23BotTick() {
    setTimeout(() => {
      if (this.gameType !== "ones23" || this.phase !== "playing" || !this.botSockets || !this.botSockets.size) return;
      try {
        this.runOnes23BotTick();
      } catch (err) {
        console.error("[GameRoom] ones23機器人行動時發生例外：", err);
      }
      this.scheduleOnes23BotTick(); // 排下一次，直到遊戲結束或機器人被清空才會自然停止
    }, 900 + Math.random() * 600);
  }

  runOnes23BotTick() {
    for (const [botId, fakeWs] of this.botSockets.entries()) {
      const bot = this.players.get(botId);
      if (!bot) continue;
      if (bot.busy) {
        // 正在對決中：檢查有沒有自己還沒出牌的對決，有的話出一張牌(鏡射soloResolveBotVsBotDuel隨機出牌)
        for (const [duelId, duel] of this.duels.entries()) {
          const isA = duel.aId === botId;
          const isB = duel.bId === botId;
          if (!isA && !isB) continue;
          const alreadyPlayed = isA ? duel.aCard !== null : duel.bCard !== null;
          if (alreadyPlayed) continue;
          const choices = RANKS.filter((r) => bot.hand[r] > 0);
          if (!choices.length) continue;
          const value = choices[Math.floor(Math.random() * choices.length)];
          this.onMessage(fakeWs, { type: "playCard", duelId, value });
          break;
        }
        continue;
      }
      if (cardsLeft(bot.hand) === 0) continue;
      // 不忙碌、還有牌：主動找一個(不限機器人或真人)還沒忙碌、也還有牌的對象送出挑戰
      const eligible = [...this.players.entries()].filter(([id, p]) => id !== botId && !p.busy && cardsLeft(p.hand) > 0);
      if (!eligible.length) continue;
      const [targetId] = eligible[Math.floor(Math.random() * eligible.length)];
      this.onMessage(fakeWs, { type: "challenge", targetId });
    }
  }

  // 把目前這個房間的完整狀態(除了state/env/sessions這三個本來就不該序列化、也不用還原的欄位)
  // 存進durable storage——Map物件(this.players/this.duels/...)轉成entries陣列再存，讀回來時
  // 反向轉回Map，比直接依賴storage底層有沒有支援structured clone更保險、更明確。
  persistState() {
    if (!this.state || !this.state.storage || typeof this.state.storage.put !== "function") return;
    const snapshot = {};
    for (const key of Object.keys(this)) {
      // botSockets存的是機器人專用的假WebSocket物件(裡面有一個send函式)，函式沒辦法序列化，
      // 也不需要跨重啟存活——DO重新啟動時會在下面的還原邏輯裡，依this.players裡bot開頭的id
      // 重新生成一份新的，不是從快照讀回來的
      if (key === "state" || key === "env" || key === "sessions" || key === "botSockets") continue;
      const val = this[key];
      snapshot[key] = val instanceof Map ? { __isMap: true, entries: [...val.entries()] } : val;
    }
    this.state.storage.put("snapshot", snapshot).catch((err) => {
      console.error("[GameRoom] 存檔快照失敗：", err);
    });
  }

  restoreState(snapshot) {
    for (const key of Object.keys(snapshot)) {
      const val = snapshot[key];
      this[key] = val && typeof val === "object" && val.__isMap ? new Map(val.entries) : val;
    }
  }

  async fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("expected websocket", { status: 400 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();
    this.handleSession(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  handleSession(ws) {
    ws.addEventListener("message", (evt) => {
      let msg;
      try {
        msg = JSON.parse(evt.data);
      } catch {
        return;
      }
      this.onMessage(ws, msg);
    });
    ws.addEventListener("close", () => this.onClose(ws));
    ws.addEventListener("error", () => this.onClose(ws));
  }

  send(ws, obj) {
    try {
      ws.send(JSON.stringify(obj));
    } catch {
      // socket already gone
    }
  }

  broadcast(obj) {
    const payload = JSON.stringify(obj);
    for (const ws of this.sessions.keys()) {
      try {
        ws.send(payload);
      } catch {
        // ignore dead sockets, cleaned up on close event
      }
    }
    // broadcast()本來就是「狀態有變化、通知大家」的統一入口，全部23款遊戲的訊息handler早就都在用
    // 這個方法了，順便在這裡存檔快照，不用逐一去改動每一個呼叫broadcast()的地方
    this.persistState();
  }

  sendToPlayer(playerId, obj) {
    for (const [pws, psession] of this.sessions.entries()) {
      if (psession.id === playerId) {
        this.send(pws, obj);
        return;
      }
    }
  }

  // 重新連線時，把這位玩家原本在遊戲裡看到的秘密資訊(手牌/線索/身分...)重新送一次，讓短暫斷線
  // 不會弄丟自己原本看到的秘密狀態——用的是跟一開始發牌/發身分完全相同的訊息格式，前端本來就有
  // 對應的case handler可以處理。只列出「目前這款遊戲類型」真的有秘密欄位需要補送的部分；
  // yutstrategy的棋子位置本來就是公開資訊，不用特別處理。
  sendPlayerSecrets(ws, playerId, p) {
    if (this.gameType === "election") {
      this.send(ws, { type: "yourWallet", received: p.received || {} });
    } else if (this.gameType === "ones23") {
      this.send(ws, { type: "yourHand", hand: p.hand });
    } else if (this.gameType === "zombie") {
      if (p.role) this.send(ws, { type: "yourRole", role: p.role, initialZombie: p.initialZombie });
    } else if (this.gameType === "swordshield") {
      if (p.dealtWeapons) this.send(ws, { type: "yourSwordShieldRole", isLeader: p.isLeader, team: p.team, dealtWeapons: p.dealtWeapons, weapons: p.weapons });
    } else if (this.gameType === "horserace") {
      if (p.myClue) {
        this.send(ws, { type: "yourHorseRaceClue", clue: p.myClue });
        for (const clue of p.myExtraClues || []) this.send(ws, { type: "yourHorseRaceExtraClue", clue, gemsLeft: p.gems || 0 });
      }
    } else if (this.gameType === "confinedhorserace") {
      const teamIndex = p.chrTeamIndex;
      if (teamIndex !== null && teamIndex !== undefined && this.chrTeams[teamIndex]) {
        const teammateId = this.chrTeams[teamIndex].find((tid) => tid !== playerId);
        this.send(ws, {
          type: "yourConfinedHorseRaceClue",
          clue: this.chrBasicClues[teamIndex],
          teammateId,
          teammateName: teammateId ? this.players.get(teammateId)?.name || "?" : "?",
        });
        for (const key of CHR_MARKET_KEYS) {
          if (this.chrMarketPurchasedBy[key]?.includes(teamIndex)) {
            this.send(ws, { type: "confinedHorseRaceClueBought", key, clue: this.chrMarketClues[key], price: null, buyerName: "" });
          }
        }
      }
    } else if (this.gameType === "thief") {
      if (p.village) {
        this.send(ws, { type: "yourThiefRole", isThief: p.isThief, village: p.village });
        this.send(ws, { type: "yourThiefGold", gold: p.gold });
      }
    } else if (this.gameType === "beandilemma") {
      if (p.team) this.send(ws, { type: "yourBeanTeam", team: p.team, beansLeft: p.beansLeft });
    } else if (this.gameType === "foodchain") {
      if (p.fcRole) {
        const def = FC_ROLE_DEFS[p.fcRole];
        this.send(ws, {
          type: "yourFoodChainRole",
          role: p.fcRole,
          zh: def.zh,
          emoji: def.emoji,
          home: def.home,
          homeZh: FC_ZONES[def.home].zh,
          special: def.special || null,
          rolesInGame: Object.keys(this.fcRoleOwner || {}),
        });
      }
    } else if (this.gameType === "dicebluff") {
      if (!p.eliminated && p.dice && p.dice.length) this.send(ws, { type: "yourDiceBluffDice", dice: p.dice });
    } else if (this.gameType === "redblack") {
      if (p.dice && p.dice.length) this.send(ws, { type: "yourRedBlackDice", dice: this.rbBlind ? null : p.dice, diceCount: p.dice.length, blind: !!this.rbBlind });
      // dicecompare不需要另外補送——那款遊戲全程沒有秘密，dice本來就在publicState()裡，重連時state本身就會帶回來
    } else if (this.gameType === "openpass") {
      // 只能補送「目前正卡在手上還沒決定開牌/跳過」的那張牌+目前的算式進度；已經決定過的牌
      // 沒有另外存原始牌面，屬於已知的小缺口(機率不高、影響有限，先不處理)
      if (p.oppPendingCard) {
        this.send(ws, { type: "yourOppNextCard", card: p.oppPendingCard, formulaLength: p.oppFormula.length, passesLeft: p.oppPassesLeft, formula: p.oppFormula });
      }
    } else if (this.gameType === "indianpoker") {
      // 重連要補送的是「對方的牌」，不是自己的(自己的牌本來就不該被自己看到，這是這款遊戲唯一的機密
      // 就是自己看不到自己的牌，跟其他遊戲「秘密只有自己看得到」剛好相反)
      if (this.ipCandidateIds.includes(playerId) && Object.keys(this.ipCards).length) {
        const opponentId = this.ipCandidateIds.find((id) => id !== playerId);
        const opponentCard = this.ipCards[opponentId];
        if (opponentCard !== undefined) this.send(ws, { type: "yourIndianPokerView", opponentCard });
      }
    } else if (this.gameType === "coopholdem") {
      if (this.phase === "playing" && this.chHole[playerId]) {
        this.send(ws, { type: "yourCoopHoldemHole", cards: this.chHole[playerId] });
      }
    } else if (this.gameType === "numberattack") {
      // 重連要補送的是「自己這個小回合已經出的牌」——對方的牌在雙方都出完前本來就是秘密，不用補；
      // 但自己已經選過的那張，重新整理後client端的本地記憶會消失，要讓畫面正確顯示「已出牌：X，等待對方」
      if (this.naSubmittedCards[playerId] !== undefined) {
        this.send(ws, { type: "yourNumberAttackCard", value: this.naSubmittedCards[playerId] });
      }
    } else if (this.gameType === "virusgame") {
      // 重連要補送角色身分＋隊友名單(恐怖分子/研究員互相認識彼此)＋座位號碼——這些都是開局當下才會
      // 私訊送出的一次性資料，重新整理後client端記憶會消失
      if (p.vRole) {
        const allyEntries =
          p.vRole === "terrorist" || p.vRole === "researcher"
            ? [...this.players.entries()].filter(([id, pp]) => pp.vRole === p.vRole && id !== playerId)
            : [];
        this.send(ws, {
          type: "yourVirusRole",
          role: p.vRole,
          allies: allyEntries.map(([, pp]) => pp.name),
          allyIds: allyEntries.map(([id]) => id),
          seatNumber: (this.vgSeatOrder || []).indexOf(playerId) + 1,
        });
      }
    } else if (this.gameType === "emperorcard") {
      // 重連補送：自己這一輪已經出的牌type，理由跟numberattack的yourNumberAttackCard完全一樣
      if (this.ecSubmittedCards[playerId] !== undefined) {
        this.send(ws, { type: "yourEmperorCardChoice", cardType: this.ecSubmittedCards[playerId] });
      }
    } else if (this.gameType === "secretnumber") {
      // 重連要補送的是自己的猜測草稿(答案卷)＋還在等待中的交易邀請——這些都是私訊資料，不在publicState裡，
      // 重新整理後client端本地記憶會消失；交易邀請的result本身(snTradeResult)是一次性通知、不用補送
      if (this.phase === "playing") {
        this.send(ws, { type: "yourSecretNumberGuesses", guessOwn: p.snGuessOwn, guessOthers: p.snGuessOthers || {} });
        if (p.snTradeTo) {
          const target = this.players.get(p.snTradeTo.targetId);
          this.send(ws, { type: "snTradeRequestSent", targetId: p.snTradeTo.targetId, targetName: target ? target.name : "?", ticketType: p.snTradeTo.ticketType });
        }
        if (p.snTradeFrom) {
          this.send(ws, { type: "snTradeRequestIncoming", fromId: p.snTradeFrom.fromId, fromName: p.snTradeFrom.fromName, ticketType: p.snTradeFrom.ticketType });
        }
      }
    } else if (this.gameType === "zoogame") {
      // 重連要補送的是自己私藏的目標序列＋條件卡——這些是私訊資料，不在publicState裡，重新整理後
      // client端本地記憶會消失(公開的那1個位置其實在publicState的players[].zgRevealed裡看得到，
      // 但完整序列跟條件卡本身一定要私訊補送)
      if (this.phase === "playing" && p.zgSequence && p.zgSequence.length) {
        this.send(ws, { type: "yourZooGameSetup", sequence: p.zgSequence, revealIndex: p.zgRevealIndex, condition: p.zgCondition });
      }
    } else if (this.gameType === "equationhilo") {
      // 重連要補送的是自己這一輪的手牌(數字卡+可用符號卡)——秘密資料，不在publicState裡；已經送出
      // 過算式的人不用補送(這一輪的動作已經結束，等攤牌就好)
      if (this.phase === "playing" && this.roundPhase === "building" && p.eqhlHand && !p.eqhlSubmission) {
        this.send(ws, { type: "yourEquationHiLoHand", hand: p.eqhlHand, round: this.eqhlRound });
      }
    }
    // landgrab (搶地盤) 沒有任何私訊/保密資料要補送——棋盤、拼塊、正方形結算全部公開可見，不像
    // zoogame/secretnumber那樣需要私訊補送重連前的秘密狀態，這裡刻意不加分支
    // blindgomoku (盲人五子棋) 也沒有私訊要補送——真正的秘密(每格棋子的owner)本來就完全不透過
    // sendPlayerSecrets這種「只講給某個人聽」的管道送出，而是直接不放進publicState()裡(遊戲進行中
    // 誰都看不到，包含當事的兩位參賽者自己)，重連時state本身帶回的occupied陣列就足夠還原畫面
    // threeinrow4p (四人三連棋) 同樣沒有任何私訊/保密資料要補送——棋盤上每一格的疊放歸屬全程公開
    //透明(詳見rules/threeinrow4p_game.md「數位聚會版」第2點，拿掉了節目原版猜測神秘對手身分的社交
    // 推理層)，重連時state本身帶回的trBoard就足夠還原畫面，這裡刻意不加分支
    // ninemensmorris (九子棋) 也沒有任何私訊/保密資料要補送——標準棋類遊戲棋盤全程公開透明，沒有
    // 盲眼或秘密身分機制，重連時state本身帶回的nmBoard就足夠還原畫面，這裡刻意不加分支
  }

  publicState() {
    let specific;
    if (!this.gameType) specific = this.lobbyPublicState();
    else if (this.gameType === "election") specific = this.electionPublicState();
    else if (this.gameType === "abundance") specific = this.abundancePublicState();
    else if (this.gameType === "zombie") specific = this.zombiePublicState();
    else if (this.gameType === "streak") specific = this.streakPublicState();
    else if (this.gameType === "swordshield") specific = this.swordShieldPublicState();
    else if (this.gameType === "horserace") specific = this.horseRacePublicState();
    else if (this.gameType === "confinedhorserace") specific = this.confinedHorseRacePublicState();
    else if (this.gameType === "thief") specific = this.thiefPublicState();
    else if (this.gameType === "openpass") specific = this.openPassPublicState();
    else if (this.gameType === "beandilemma") specific = this.beanDilemmaPublicState();
    else if (this.gameType === "formulaauction") specific = this.formulaAuctionPublicState();
    else if (this.gameType === "foodchain") specific = this.foodChainPublicState();
    else if (this.gameType === "yutstrategy") specific = this.yutStrategyPublicState();
    else if (this.gameType === "dicebluff") specific = this.diceBluffPublicState();
    else if (this.gameType === "dwarfdice") specific = this.dwarfDicePublicState();
    else if (this.gameType === "indianpoker") specific = this.indianPokerPublicState();
    else if (this.gameType === "numberattack") specific = this.numberAttackPublicState();
    else if (this.gameType === "emperorcard") specific = this.emperorCardPublicState();
    else if (this.gameType === "picturegame") specific = this.pictureGamePublicState();
    else if (this.gameType === "turtlesoup") specific = this.turtleSoupPublicState();
    else if (this.gameType === "coopholdem") specific = this.coopHoldemPublicState();
    else if (this.gameType === "redblack") specific = this.redBlackPublicState();
    else if (this.gameType === "dicecompare") specific = this.diceComparePublicState();
    else if (this.gameType === "sevengates") specific = this.sevenGatesPublicState();
    else if (this.gameType === "badluckthree") specific = this.badLuckThreePublicState();
    else if (this.gameType === "brutalbowl") specific = this.brutalBowlPublicState();
    else if (this.gameType === "brutalroulette") specific = this.brutalRoulettePublicState();
    else if (this.gameType === "brutal789") specific = this.brutal789PublicState();
    else if (this.gameType === "brutal350") specific = this.brutal350PublicState();
    else if (this.gameType === "virusgame") specific = this.virusGamePublicState();
    else if (this.gameType === "rulesrace") specific = this.rulesRacePublicState();
    else if (this.gameType === "secretnumber") specific = this.secretNumberPublicState();
    else if (this.gameType === "zoogame") specific = this.zooGamePublicState();
    else if (this.gameType === "landgrab") specific = this.landGrabPublicState();
    else if (this.gameType === "blindgomoku") specific = this.blindGomokuPublicState();
    else if (this.gameType === "equationhilo") specific = this.equationHiLoPublicState();
    else if (this.gameType === "threeinrow4p") specific = this.threeInRow4pPublicState();
    else if (this.gameType === "ninemensmorris") specific = this.nineMensMorrisPublicState();
    else if (this.gameType === "hexagon") specific = this.hexagonPublicState();
    else specific = this.ones23PublicState();
    // 免死金牌 + 候補淘汰者：跨遊戲通用欄位，injected here once instead of in every *PublicState() —
    // games with their own bespoke selection rule (election/swordshield/thief/streak/foodchain) simply
    // never populate these fields (stay at their empty/null defaults), so this is harmless to include always
    return {
      ...specific,
      dmWinners: this.dmWinners,
      dmTokensAllocated: this.dmTokensAllocated,
      dmImmuneIds: this.dmImmuneIds,
      dmLoser: this.dmLoser,
      dmLastPlaceTie: this.dmLastPlaceTie,
      dmTieCandidateIds: this.dmTieCandidateIds,
      dmPartnerId: this.dmPartnerId,
      hostVote: this.hostVote,
    };
  }

  // 先開房間、後選遊戲：房間剛建立、房主還沒選gameType之前的畫面狀態，只有房號/玩家名單/誰是房主，
  // 沒有任何遊戲專屬欄位——一旦選了遊戲，publicState()就會改走該gameType對應的*PublicState()分支
  lobbyPublicState() {
    return {
      type: "state",
      gameType: null,
      phase: "selectingGame",
      hostId: this.hostId,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        gems: p.gems || 0,
      })),
    };
  }

  ones23PublicState() {
    return {
      type: "state",
      gameType: "ones23",
      phase: this.phase,
      hostId: this.hostId,
      endsAt: this.endsAt,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        cardsLeft: cardsLeft(p.hand),
        wins: p.wins,
        busy: p.busy,
        connected: p.connected,
        gems: p.gems || 0,
      })),
      duelLog: this.duelLog,
    };
  }

  electionPublicState() {
    const support = {};
    for (const p of this.players.values()) {
      for (const [fromId, amt] of Object.entries(p.received || {})) {
        support[fromId] = (support[fromId] || 0) + amt;
      }
    }
    return {
      type: "state",
      gameType: "election",
      phase: this.phase,
      hostId: this.hostId,
      registrationEndsAt: this.registrationEndsAt,
      campaignEndsAt: this.campaignEndsAt,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        isCandidate: p.isCandidate,
        chipsLeft: p.isCandidate ? p.chips : undefined,
        support: p.isCandidate ? support[id] || 0 : undefined,
        hasVoted: p.votedFor !== null,
        gems: p.gems || 0,
      })),
    };
  }

  streakPublicState() {
    const queueNames = this.streakQueue.map((id) => this.players.get(id)?.name || "?");
    return {
      type: "state",
      gameType: "streak",
      phase: this.phase,
      hostId: this.hostId,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        isCandidate: p.isCandidate,
        gems: p.gems || 0,
      })),
      queueNames,
      candidates: this.streakCandidateIds.map((id) => {
        const p = this.players.get(id);
        const currentDuel = [...this.streakDuels.values()].find((d) => d.candidateId === id);
        return {
          id,
          name: p ? p.name : "?",
          streak: p ? p.streak : 0,
          bestStreak: p ? p.bestStreak : 0,
          queueIndex: p ? p.queueIndex : 0,
          queueLength: this.streakQueue.length,
          finished: p ? p.finished : false,
          busy: p ? p.busy : false,
          currentOpponentId: currentDuel ? currentDuel.opponentId : null,
          currentOpponentName: currentDuel ? this.players.get(currentDuel.opponentId)?.name || "?" : null,
        };
      }),
    };
  }

  swordShieldPublicState() {
    const revealed = this.phase === "ended";
    const pending = this.swPendingAttack;
    return {
      type: "state",
      gameType: "swordshield",
      phase: this.phase,
      hostId: this.hostId,
      subPhase: this.swSubPhase,
      round: this.swRound,
      teams: { verita: this.swTeams.verita, falso: this.swTeams.falso },
      nextTurnTeam: this.swNextTurnTeam,
      currentAttackerId: this.swCurrentAttackerId,
      currentAttackerName: this.swCurrentAttackerId ? this.players.get(this.swCurrentAttackerId)?.name || "?" : null,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        team: p.team,
        alive: p.alive,
        weaponsReady: p.weaponsReady,
        isLeader: revealed ? p.isLeader : undefined,
        weapons: revealed ? p.weapons : undefined,
        gems: p.gems || 0,
      })),
      pendingAttack: pending
        ? {
            attackerId: pending.attackerId,
            attackerName: this.players.get(pending.attackerId)?.name || "?",
            targetId: pending.targetId,
            targetName: this.players.get(pending.targetId)?.name || "?",
            side: pending.side,
            claimedWeapon: pending.claimedWeapon,
            defenderClaim: pending.defenderClaim,
            revealedAttackerWeapon: pending.revealedAttackerWeapon,
            revealedDefenderHasShield: pending.revealedDefenderHasShield,
          }
        : null,
      winningTeam: this.swWinningTeam,
      eliminationCandidateId: this.swEliminationCandidateId,
      deathMatchOpponentId: this.swDeathMatchOpponentId,
    };
  }

  horseRacePublicState() {
    const revealed = this.phase === "ended";
    return {
      type: "state",
      gameType: "horserace",
      phase: this.phase,
      hostId: this.hostId,
      round: this.hrRound,
      totalRounds: HR_TOTAL_ROUNDS,
      roundPhase: this.hrRoundPhase,
      positions: this.hrPositions,
      roundLog: this.hrRoundLog,
      finalRanking: revealed ? this.hrFinalRanking : undefined,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        availableChips: p.availableChips,
        betsByHorse: p.betsByHorse,
        locked: p.locked,
        gems: p.gems || 0,
      })),
    };
  }

  confinedHorseRacePublicState() {
    const revealed = this.phase === "ended";
    return {
      type: "state",
      gameType: "confinedhorserace",
      phase: this.phase,
      hostId: this.hostId,
      round: this.chrRound,
      totalRounds: HR_TOTAL_ROUNDS,
      roundPhase: this.chrRoundPhase,
      positions: this.chrPositions,
      roundLog: this.chrRoundLog,
      finalRanking: revealed ? this.chrFinalRanking : undefined,
      teams: this.chrTeams.map((pair, i) => ({
        index: i,
        memberIds: pair,
        memberNames: pair.map((id) => this.players.get(id)?.name || "?"),
      })),
      // 線索市場只公開「誰買了哪張」跟「下一次要花多少錢」，內容(clue文字)保密只給真的買過的隊伍
      marketPurchasedBy: this.chrMarketPurchasedBy,
      marketNextPrice: CHR_MARKET_BASE_PRICE + this.chrMarketPurchaseCount,
      publicClues: this.chrPublicClues,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        teamIndex: p.chrTeamIndex,
        availableChips: p.availableChips,
        betsByHorse: p.betsByHorse,
        locked: p.locked,
        gems: p.gems || 0,
      })),
    };
  }

  thiefPublicState() {
    const revealed = this.phase === "ended";
    return {
      type: "state",
      gameType: "thief",
      phase: this.phase,
      hostId: this.hostId,
      round: this.thiefRound,
      totalRounds: THIEF_TOTAL_ROUNDS,
      subPhase: this.thiefSubPhase,
      bigVillage: this.thiefBigVillage,
      smallVillage: this.thiefSmallVillage,
      exiledBig: this.thiefExiledBig,
      exiledSmall: this.thiefExiledSmall,
      wealthRevealLog: this.thiefWealthRevealLog,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        votedThisRound: p.votedFor !== null,
        isThief: revealed ? p.isThief : undefined,
        gold: revealed ? p.gold : undefined,
        gems: p.gems || 0,
      })),
    };
  }

  openPassPublicState() {
    const revealed = this.phase === "ended";
    return {
      type: "state",
      gameType: "openpass",
      phase: this.phase,
      hostId: this.hostId,
      subPhase: this.oppSubPhase,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        gems: p.gems || 0,
        oppPoints: p.oppPoints,
        oppOwnedTiers: p.oppOwnedTiers,
        oppReady: p.oppReady,
        oppDone: p.oppDone,
        oppFormula: revealed ? p.oppFormula : undefined,
        oppResultValue: revealed ? p.oppResultValue : undefined,
      })),
    };
  }

  beanDilemmaPublicState() {
    const revealed = this.phase === "ended";
    return {
      type: "state",
      gameType: "beandilemma",
      phase: this.phase,
      hostId: this.hostId,
      round: this.bdRound,
      totalRounds: BD_TOTAL_ROUNDS,
      roundPhase: this.bdRoundPhase,
      redIds: this.bdRedIds,
      whiteIds: this.bdWhiteIds,
      redWins: this.bdRedWins,
      whiteWins: this.bdWhiteWins,
      roundLog: this.bdRoundLog,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        team: p.team,
        locked: p.locked,
        beansLeft: revealed ? p.beansLeft : undefined,
        gems: p.gems || 0,
      })),
    };
  }

  formulaAuctionPublicState() {
    const revealed = this.phase === "ended";
    return {
      type: "state",
      gameType: "formulaauction",
      phase: this.phase,
      hostId: this.hostId,
      lotIndex: this.faLotIndex,
      totalLots: this.faLots.length,
      currentLot: this.faCurrentLot,
      currentHighBid: this.faCurrentHighBid,
      lotEndsAt: this.faLotEndsAt,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        cubesLeftCount: p.cubesLeft.length,
        wonTileCount: p.wonTiles.length,
        wonTiles: revealed ? p.wonTiles : undefined,
      })),
    };
  }

  foodChainPublicState() {
    const revealed = this.phase === "ended";
    return {
      type: "state",
      gameType: "foodchain",
      phase: this.phase,
      hostId: this.hostId,
      round: this.fcRound,
      totalRounds: FC_TOTAL_ROUNDS,
      subPhase: this.fcSubPhase,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        alive: p.fcAlive,
        zoneChosen: p.fcZone !== null && p.fcZone !== undefined,
        zone: p.fcRole && (this.fcRound > 0 || revealed) ? p.fcZone : undefined,
        mustReturnHome: p.fcMustReturnHome,
        role: revealed ? p.fcRole : undefined,
        disguise: revealed ? p.fcDisguise : undefined,
        crowGuess: revealed && FC_ROLE_DEFS[p.fcRole]?.special === "crow" ? p.fcCrowGuess : undefined,
        peeksUsed: p.fcPeeksUsed,
        peekQuota: p.fcPeekQuota,
        gems: p.gems || 0,
      })),
    };
  }

  yutStrategyPublicState() {
    const teamsView = this.yutTeams.map((t) => ({
      id: t.id,
      name: t.name,
      memberIds: t.memberIds,
      memberNames: t.memberIds.map((id) => this.players.get(id)?.name || "?"),
      extensionsLeft: this.yutTeamExtensionsLeft[t.id] ?? 3,
    }));
    const currentMoverId = this.yutTurnOrder.length ? this.yutTurnOrder[this.yutTurnIndex % this.yutTurnOrder.length] : null;
    return {
      type: "state",
      gameType: "yutstrategy",
      phase: this.phase,
      hostId: this.hostId,
      subPhase: this.yutSubPhase,
      teams: teamsView,
      currentMoverId,
      currentMoverName: currentMoverId ? this.players.get(currentMoverId)?.name || "?" : null,
      currentVoterIds: this.yutCurrentVoters,
      facesSubmittedIds: Object.keys(this.yutFaces),
      decisionEndsAt: this.yutDecisionEndsAt,
      pendingQueue: this.yutPendingQueue,
      roundLog: this.yutRoundLog,
      winnerTeamId: this.yutWinnerTeamId,
      betsLocked: this.yutBetsLocked,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        teamId: p.yutTeamId || null,
        pieces: p.yutPieces
          ? p.yutPieces.map((pc) => ({ pos: pc.pos, diag: pc.diag, finished: pc.finished, stacked: pc.stacked, canShortcut: yutCanShortcut(pc) }))
          : null,
        betTeamId: p.yutBetTeamId || null,
        betAmount: p.yutBetAmount || 0,
        gems: p.gems || 0,
      })),
    };
  }

  // dice bluff (骰子吹牛) — 喝酒遊戲：骰子篇
  diceBluffPublicState() {
    const currentTurnId = this.dbTurnOrder.length ? this.dbTurnOrder[this.dbTurnIndex % this.dbTurnOrder.length] : null;
    return {
      type: "state",
      gameType: "dicebluff",
      phase: this.phase,
      hostId: this.hostId,
      round: this.dbRound,
      turnOrder: this.dbTurnOrder,
      currentTurnId,
      currentTurnName: currentTurnId ? this.players.get(currentTurnId)?.name || "?" : null,
      currentBid: this.dbCurrentBid,
      currentBidderId: this.dbCurrentBidderId,
      currentRoundBids: this.dbCurrentRoundBids,
      roundLog: this.dbRoundLog,
      winnerId: this.dbWinnerId,
      onesWild: this.dbOnesWild,
      loseDiceMode: this.dbLoseDice,
      // dice(每人手上骰子的實際點數)刻意不放在這裡——只有本人透過yourDiceBluffDice私訊看得到，
      // 拆牌那一刻才會把當下所有人的骰子內容寫進dbRoundLog(此時公開才安全)
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        diceCount: p.diceCount,
        drinks: p.drinks || 0,
        eliminated: !!p.eliminated,
        gems: p.gems || 0,
      })),
    };
  }

  // dwarf dice (矮人骰子) — 喝酒遊戲：骰子篇第二款
  dwarfDicePublicState() {
    const currentTurnId = this.ddTurnOrder.length ? this.ddTurnOrder[this.ddTurnIndex % this.ddTurnOrder.length] : null;
    return {
      type: "state",
      gameType: "dwarfdice",
      phase: this.phase,
      hostId: this.hostId,
      ante: this.ddAnte,
      round: this.ddRound,
      pot: this.ddPot,
      turnOrder: this.ddTurnOrder,
      currentTurnId,
      currentTurnName: currentTurnId ? this.players.get(currentTurnId)?.name || "?" : null,
      shootout: this.ddShootout,
      rollLog: this.ddRollLog,
      roundLog: this.ddRoundLog,
      waiting: this.ddWaiting,
      winnerId: this.ddWinnerId,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        gems: p.gems || 0,
      })),
    };
  }

  // 紅黑單雙大小(顯示名稱「三合一之二」)：dice(每人手上骰子的實際點數)刻意不放在這裡——只有本人
  // 透過yourRedBlackDice私訊看得到，公開state只給diceCount(還剩幾顆)，被拿掉的內容改成透過
  // redBlackCallReveal廣播公開(現實中拿掉的骰子本來就會被放在桌上、大家看得到，不是秘密)
  redBlackPublicState() {
    const currentTurnId = this.rbTurnOrder.length ? this.rbTurnOrder[this.rbTurnIndex % this.rbTurnOrder.length] : null;
    return {
      type: "state",
      gameType: "redblack",
      phase: this.phase,
      hostId: this.hostId,
      bout: this.rbBout,
      turnOrder: this.rbTurnOrder,
      currentTurnId,
      currentTurnName: currentTurnId ? this.players.get(currentTurnId)?.name || "?" : null,
      firstCallOfBout: this.rbFirstCallOfBout,
      blind: !!this.rbBlind,
      roundLog: this.rbRoundLog,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        diceCount: (p.dice || []).length,
        drinks: p.drinks || 0,
        gems: p.gems || 0,
      })),
    };
  }

  // 比大小(骰子撲克版，顯示名稱「三合一之三」)：這款遊戲全程沒有秘密——開局就是所有人攤開骰子互看，
  // 所以直接把dice放進公開state即可，不用像其他骰子遊戲那樣私訊；「選要重骰哪些」階段只公開ready
  // 布林值(選好了沒)，不公開實際選了哪些索引，避免還沒決定的人看到別人的選擇提前抄作業
  diceComparePublicState() {
    return {
      type: "state",
      gameType: "dicecompare",
      phase: this.phase,
      hostId: this.hostId,
      round: this.dcRound,
      dcPhase: this.dcPhase,
      flushEnabled: this.dcFlushEnabled,
      roundLog: this.dcRoundLog,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        dice: p.dice || [],
        ready: p.dcKeepIndices !== null,
        drinks: p.drinks || 0,
        gems: p.gems || 0,
      })),
    };
  }

  // 過七關：每個人各玩各的獨立進度，沒有秘密要遮罩(現實中的翻牌桌上大家都看得到彼此的牌)，
  // 直接把每位玩家的sg*欄位整包攤開在players陣列裡，前端自己畫出一份即時戰況榜
  sevenGatesPublicState() {
    return {
      type: "state",
      gameType: "sevengates",
      phase: this.phase,
      hostId: this.hostId,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        currentCard: p.sgCurrentCard || null,
        streak: p.sgStreak || 0,
        drinks: p.sgDrinks || 0,
        quitPenalty: p.sgQuitPenalty || 0,
        finished: !!p.sgFinished,
        won: !!p.sgWon,
        gems: p.gems || 0,
      })),
    };
  }

  // 倒楣三：stage用bt3GhostId有沒有決定出來反推(null＝還在決定倒楣三的階段，有值＝已經進入正式
  // 擲骰階段)，不用另外存一個獨立的階段欄位——跟這個專案其他地方靠某個關鍵欄位是否為空反推階段的
  // 慣例一致(例如numberattack靠naCandidateIds是否為空判斷死亡競賽開打了沒)
  badLuckThreePublicState() {
    const stage = this.bt3GhostId ? "rolling" : "determining";
    const currentTurnId = this.bt3TurnOrder.length ? this.bt3TurnOrder[this.bt3TurnIndex % this.bt3TurnOrder.length] : null;
    return {
      type: "state",
      gameType: "badluckthree",
      phase: this.phase,
      hostId: this.hostId,
      stage,
      turnOrder: this.bt3TurnOrder,
      currentTurnId,
      currentTurnName: currentTurnId ? this.players.get(currentTurnId)?.name || "?" : null,
      ghostId: this.bt3GhostId,
      ghostName: this.bt3GhostId ? this.players.get(this.bt3GhostId)?.name || "?" : null,
      determineLog: this.bt3DetermineLog,
      rollLog: this.bt3RollLog,
      pendingDesignateRollerId: this.bt3PendingDesignateRollerId,
      pendingDesignateReason: this.bt3PendingDesignateReason,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        drinks: p.drinks || 0,
        gems: p.gems || 0,
      })),
    };
  }

  // 印第安撲克：故意不把任何一方的牌面值放進公開state——自己的牌只有對方看得到，這個限制連旁觀者
  // 也一視同仁(現實中的觀眾席看得到，但這個數位簡化版沒有做「旁觀者全知視角」，等每輪結算的
  // indianPokerRoundReveal廣播才會公開雙方的牌，旁觀者跟兩位候補淘汰者同一時間看到)
  indianPokerPublicState() {
    const [aId, bId] = this.ipCandidateIds;
    return {
      type: "state",
      gameType: "indianpoker",
      phase: this.phase,
      hostId: this.hostId,
      candidateIds: this.ipCandidateIds,
      round: this.ipRound,
      roundInBatch: this.ipRoundInBatch,
      bets: this.ipBets,
      pot: (this.ipBets[aId] || 0) + (this.ipBets[bId] || 0),
      carryPot: this.ipCarryPot,
      ante: INDIANPOKER_ANTE,
      defaultChips: INDIANPOKER_DEFAULT_CHIPS,
      extendCost: INDIANPOKER_EXTEND_COST,
      extendMs: INDIANPOKER_EXTEND_MS,
      turnId: this.ipTurnId,
      turnEndsAt: this.ipTurnEndsAt,
      turnName: this.ipTurnId ? this.players.get(this.ipTurnId)?.name || "?" : null,
      roundLog: this.ipRoundLog,
      result: this.ipResult,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        isCandidate: !!p.ipIsCandidate,
        ipChips: p.ipChips ?? INDIANPOKER_DEFAULT_CHIPS,
      })),
    };
  }

  // 數字攻防：submittedIds只透露「誰已經出牌」，不洩漏出的是哪張牌(雙方都出完才會透過naSubRoundReveal
  // 一起公開)——這是刻意的設計，跟streak的rpsThrow同一套「彼此保密直到雙方都選完」模式
  numberAttackPublicState() {
    return {
      type: "state",
      gameType: "numberattack",
      phase: this.phase,
      hostId: this.hostId,
      candidateIds: this.naCandidateIds,
      attackerId: this.naAttackerId,
      defenderId: this.naDefenderId,
      phaseNum: this.naPhaseNum,
      attackerHandLeft: this.naAttackerHandLeft,
      defenderHandLeft: this.naDefenderHandLeft,
      currentBet: this.naCurrentBet,
      submittedIds: Object.keys(this.naSubmittedCards),
      subRoundNum: this.naSubRoundNum,
      defaultGold: NUMBERATTACK_DEFAULT_GOLD,
      roundLog: this.naRoundLog,
      result: this.naResult,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        isCandidate: !!p.naIsCandidate,
        naGold: p.naGold ?? NUMBERATTACK_DEFAULT_GOLD,
        gems: p.gems || 0,
      })),
    };
  }

  // 皇帝奴隷牌：submittedIds只透露「誰已經出牌」，不洩漏出的是哪種牌type(雙方都出完才會一起公開)，
  // 跟numberattack同一套保密模式。雙方手牌組成全程公開透明(皇帝方一開始一定是1皇帝+4市民，奴隷方
  // 一定是1奴隷+4市民，這本來就是公開資訊，不算洩密)
  emperorCardPublicState() {
    return {
      type: "state",
      gameType: "emperorcard",
      phase: this.phase,
      hostId: this.hostId,
      candidateIds: this.ecCandidateIds,
      emperorId: this.ecEmperorId,
      slaveId: this.ecSlaveId,
      emperorHandLeft: this.ecEmperorHandLeft,
      slaveHandLeft: this.ecSlaveHandLeft,
      submittedIds: Object.keys(this.ecSubmittedCards),
      roundNum: this.ecRoundNum,
      roundLog: this.ecRoundLog,
      result: this.ecResult,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        isCandidate: !!p.ecIsCandidate,
        gems: p.gems || 0,
      })),
    };
  }

  // 圖像遊戲(S1E8 main match，玩法類似《說書人》) —— 目前只有架構(房間+影片)，玩法還沒開發，
  // 所以state只回傳最基本的房間資訊(跟lobbyPublicState同一個形狀)，之後補玩法時再擴充
  pictureGamePublicState() {
    return {
      type: "state",
      gameType: "picturegame",
      phase: this.phase,
      hostId: this.hostId,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
      })),
    };
  }

  // 海龜湯——關主由房主指定，phase：lobby(等房主指定關主)→setup(關主寫題目)→playing(自由問答)→
  // ended(關主公布完整湯底)。湯底(this.tsAnswer)只有揭曉(this.tsRevealed)後才會出現在這裡，之前
  // 一律遮成undefined——這是這款遊戲唯一的機密欄位，但它是「房間層級」的秘密(不是某位玩家專屬)，
  // 不需要像殭屍遊戲/劍與盾那樣額外用sendPlayerSecrets私訊某個人，直接在這裡mask掉就夠了。
  turtleSoupPublicState() {
    return {
      type: "state",
      gameType: "turtlesoup",
      phase: this.phase,
      hostId: this.hostId,
      puzzlerId: this.tsPuzzlerId,
      title: this.tsTitle,
      surface: this.tsSurface,
      answer: this.tsRevealed ? this.tsAnswer : undefined,
      revealed: this.tsRevealed,
      questions: this.tsQuestions,
      hints: this.tsHints,
      libraryPuzzleId: this.tsLibraryPuzzleId,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        gems: p.gems || 0,
      })),
    };
  }

  // 合作德州撲克：chHole(每個人的手牌)故意不放在這裡——整場遊戲期間都是秘密，只有本人透過
  // yourCoopHoldemHole私訊看得到；chResult裡的hole/community是遊戲結束後才會存在的欄位(那一刻
  // 起「所有人公開手牌」本來就是規則的一部分，此時公開才安全)。chOrder(順位claim)本身刻意是公開的
  // ——這款遊戲的核心就是大家一起看著同一份順位討論，不是秘密資訊。
  coopHoldemPublicState() {
    const N = this.chTurnOrder.length;
    const currentTurnId = N ? this.chTurnOrder[this.chTurnIndex % N] : null;
    return {
      type: "state",
      gameType: "coopholdem",
      phase: this.phase,
      hostId: this.hostId,
      round: this.chRound,
      community: this.chCommunity,
      turnOrder: this.chTurnOrder,
      currentTurnId,
      currentTurnName: currentTurnId ? this.players.get(currentTurnId)?.name || "?" : null,
      order: this.chOrder,
      autoFilledIds: this.chAutoFilledIds,
      result: this.chResult,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        drinks: p.drinks || 0,
      })),
    };
  }

  onMessage(ws, msg) {
    const session = this.sessions.get(ws);

    if (msg.type === "join") {
      if (this.phase === "closed") {
        this.send(ws, { type: "roomClosed", reason: "此房間已經關閉（房主長時間未連線），請建立新房間。" });
        return;
      }

      // 玩家重新認領(任何人都適用，不只房主)：只要帶對playerToken就能接回「原本那個玩家的
      // player紀錄」(保留手牌/分數/籌碼/秘密身分等既有狀態)，而不是被當成全新玩家——這是把原本
      // 只有房主才有的重新認領機制，推廣成每個人都有，搭配前端的自動重連(斷線後在時限內默默重試)，
      // 讓使用者短暫切出畫面(例如切App、螢幕鎖定)幾秒到十幾秒後回來，還能留在原本的房間跟身分裡，
      // 不會被當成離開房間、也不會弄丟正在進行中的秘密狀態
      if (msg.playerToken) {
        for (const [pid, existing] of this.players.entries()) {
          if (existing.token && existing.token === msg.playerToken) {
            const name = (msg.name || existing.name || "玩家").slice(0, 16);
            existing.connected = true;
            existing.name = name;
            this.sessions.set(ws, { id: pid, name });
            if (pid === this.hostId) this.state.storage?.deleteAlarm()?.catch(() => {});
            this.send(ws, {
              type: "joined",
              id: pid,
              isHost: this.hostId === pid,
              gameType: this.gameType,
              playerToken: existing.token,
            });
            this.sendPlayerSecrets(ws, pid, existing);
            this.broadcast(this.publicState());
            return;
          }
        }
      }

      const id = crypto.randomUUID();
      const name = (msg.name || "玩家").slice(0, 16);
      // 先開房間、後選遊戲：msg.gameType可以不帶，room就停在「選遊戲」大廳畫面，等房主之後
      // 送selectGameType才真正決定gameType並初始化所有玩家——只有還沒定案時才會採用join時帶的值，
      // 避免遊戲中途被後來加入的人的gameType參數意外覆寫
      if (!this.gameType && msg.gameType) {
        this.gameType = normalizeGameType(msg.gameType);
      }
      const isFirstJoin = !this.hostId;
      if (isFirstJoin) {
        this.hostId = id;
      }
      if (this.hostId === id) this.state.storage?.deleteAlarm()?.catch(() => {});

      const player = freshPlayerForGameType(this.gameType, name);
      player.token = crypto.randomUUID(); // 每位玩家專屬的重連憑證，斷線後帶回這個token就能接回原本的身分
      this.players.set(id, player);
      this.sessions.set(ws, { id, name });
      this.send(ws, {
        type: "joined",
        id,
        isHost: this.hostId === id,
        gameType: this.gameType,
        playerToken: player.token,
      });
      if (this.gameType === "election") {
        this.send(ws, { type: "yourWallet", received: {} });
      } else if (this.gameType === "ones23") {
        this.send(ws, { type: "yourHand", hand: player.hand });
      }
      // 統一遊戲目錄的「選機器人數量」流程：房主建立房間時可以順便帶botCount，只在真正建房的
      // 第一次join(isFirstJoin)、且gameType已經確定時才生效——避免房間開好後半路又莫名其妙冒出
      // 機器人。目前ones23、election、streak、indianpoker、numberattack、emperorcard真的支援
      // 機器人跟真人混房(見addBots()/runOnes23BotTick()、scheduleElectionRegistrationBots()、
      // scheduleStreakLobbyBots()等的說明)，其他遊戲client端根本不會把botCount帶過來(還是走原本
      // 的純本機solo模擬)，這裡收到也不會出錯，只是addBots()對還沒實作機器人AI的gameType一樣會
      // 把玩家紀錄加進去，只是沒有排程讓它們動作——之後陸續補上AI邏輯時再一併打開
      const BOT_ROOM_GAMES = [
        "ones23",
        "election",
        "streak",
        "indianpoker",
        "numberattack",
        "emperorcard",
        "dicebluff",
        "redblack",
        "dicecompare",
        "dwarfdice",
        "coopholdem",
        "sevengates",
        "badluckthree",
        "brutalbowl",
        "brutalroulette",
        "brutal789",
        "brutal350",
        "virusgame",
        "rulesrace",
        "secretnumber",
        "zoogame",
        "landgrab",
        "blindgomoku",
        "equationhilo",
        "threeinrow4p",
        "ninemensmorris",
        "hexagon",
      ];
      if (isFirstJoin && BOT_ROOM_GAMES.includes(this.gameType) && msg.botCount > 0) {
        this.addBots(msg.botCount);
        if (this.gameType === "streak") this.scheduleStreakLobbyBots();
        else if (this.gameType === "indianpoker") this.scheduleIndianPokerLobbyBots();
        else if (this.gameType === "numberattack") this.scheduleNumberAttackLobbyBots();
        else if (this.gameType === "emperorcard") this.scheduleEmperorCardLobbyBots();
        // dicebluff/redblack/dicecompare/dwarfdice/coopholdem/sevengates/badluckthree/
        // brutalbowl/brutalroulette/brutal789/brutal350都是free-for-all party遊戲(死亡競賽
        // class之外的喝酒遊戲類)，沒有大廳自願參選機制，機器人直接算進玩家名單、等房主開局就好，
        // 不用額外排程
      }
      this.broadcast(this.publicState());
      return;
    }

    if (!session) return; // must join first
    const me = this.players.get(session.id);
    if (!me) return;

    if (msg.type === "selectGameType") {
      // 先開房間、後選遊戲：只有房主能選，而且只能在還沒定案（this.gameType還是null）時選一次；
      // 定案當下順便把所有已經在大廳裡的玩家，重新套上該gameType對應的初始欄位形狀
      if (session.id !== this.hostId || this.gameType) return;
      const gt = normalizeGameType(msg.gameType);
      if (!gt) return;
      this.gameType = gt;
      for (const [pid, p] of this.players.entries()) {
        const fresh = freshPlayerForGameType(gt, p.name);
        fresh.connected = p.connected;
        fresh.token = p.token; // 重連憑證要跨越選遊戲這次「整批換新玩家紀錄」保留下來，不然選完遊戲後就再也連不回去了
        fresh.gems = p.gems || 0; // 跨遊戲寶石累積：新增resetRoom後，同一個房間可能不只選一次遊戲類型，選新遊戲不該把之前賺到的寶石洗掉
        this.players.set(pid, fresh);
      }
      for (const [sockWs, sess] of this.sessions.entries()) {
        const p = this.players.get(sess.id);
        if (gt === "election") this.send(sockWs, { type: "yourWallet", received: {} });
        else if (gt === "ones23") this.send(sockWs, { type: "yourHand", hand: p.hand });
      }
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "adjustGems") {
      // universal, works regardless of gameType/phase — 原本是「每個人只能調自己的」，改成集中由
      // 房主控管、可以調整任何人的(含自己)，比較符合實際派對場景：寶石照荷官宣布的名次加減，
      // 不讓玩家自己亂改分數
      if (session.id !== this.hostId) return;
      const target = this.players.get(msg.targetId);
      if (!target) return;
      const delta = msg.delta === -1 ? -1 : 1;
      target.gems = Math.max(0, (target.gems || 0) + delta);
      this.broadcast(this.publicState());
      return;
    }

    // 記酒杯數：跟adjustGems同一套「集中由房主控管」設計——使用者明確要求「喝了就可以扣掉，誤按
    // 也能加回來」。這5款喝酒遊戲的欄位名稱不完全一樣(過七關是sgDrinks，其餘4款統一叫drinks)，
    // 用DRINKS_FIELD_BY_GAME_TYPE對應到正確的玩家欄位；不在這份清單裡的gameType(沒有喝酒杯數
    // 概念)直接忽略，不會誤建一個沒人看得到的欄位
    if (msg.type === "adjustDrinks") {
      if (session.id !== this.hostId) return;
      const field = DRINKS_FIELD_BY_GAME_TYPE[this.gameType];
      if (!field) return;
      const target = this.players.get(msg.targetId);
      if (!target) return;
      const delta = msg.delta === -1 ? -1 : 1;
      target[field] = Math.max(0, (target[field] || 0) + delta);
      this.broadcast(this.publicState());
      return;
    }

    // 房主踢出玩家：只能踢別人、不能踢自己(房主要離開就直接斷線，onClose會自動轉移房主)。直接從
    // this.players刪除——同時讓對方的重連token失效(join handler找token是遍歷this.players，條目
    // 沒了自然配對不到)，如果對方還連線著就送一則專屬訊息告知後主動關閉連線。這是「移除當下這個人」，
    // 不是永久黑名單，被踢的人理論上可以用同一個房號、換個名字重新加入。
    // 已知限制：踢人如果發生在遊戲進行中，各款遊戲自己的turnOrder/隊伍分配等內部陣列可能還留著被踢者的id
    // 沒有特別清理——複雜到要幫全部十幾款遊戲各自寫善後邏輯，先不做，房主如果踢完發現遊戲卡住，
    // 可以搭配下面的「重置房間狀態」重新開始。
    if (msg.type === "kickPlayer") {
      if (session.id !== this.hostId) return;
      const targetId = msg.targetId;
      if (!targetId || targetId === this.hostId || !this.players.has(targetId)) return;
      for (const [pws, psession] of this.sessions.entries()) {
        if (psession.id === targetId) {
          this.send(pws, { type: "kicked" });
          try {
            pws.close();
          } catch {}
          this.sessions.delete(pws);
        }
      }
      this.players.delete(targetId);
      this.broadcast(this.publicState());
      return;
    }

    // 重置房間狀態：房主專屬，把整個房間打回「剛建立、還沒選遊戲」的狀態——保留房號、保留所有
    // 已連線玩家的身分(token/連線狀態)、保留跨遊戲的寶石累積(這是整場派對的分數，不該被重置洗掉)，
    // 但phase/gameType/免死金牌死亡競賽選拔這些欄位全部清空重來。各款遊戲自己專屬的room層級欄位
    // (例如this.dbTurnOrder、this.chOrder)刻意不逐一手動清空——反正gameType變成null之後publicState()
    // 會整個切去lobbyPublicState()，這些欄位不會再被讀到；等房主之後重選一款遊戲，該遊戲的start*
    // handler本來就會重新初始化自己需要的欄位，不會有殘留資料外洩的問題。
    if (msg.type === "resetRoom") {
      if (session.id !== this.hostId) return;
      this.phase = "lobby";
      this.gameType = null;
      this.hostVote = null;
      for (const [pid, p] of this.players.entries()) {
        const gems = p.gems || 0;
        const fresh = freshPlayerForGameType(null, p.name);
        fresh.connected = p.connected;
        fresh.token = p.token;
        fresh.gems = gems;
        this.players.set(pid, fresh);
      }
      this.dmWinners = [];
      this.dmTokensAllocated = false;
      this.dmImmuneIds = [];
      this.dmLoser = null;
      this.dmLastPlaceTie = false;
      this.dmTieCandidateIds = [];
      this.dmPartnerId = null;
      this.broadcast(this.publicState());
      return;
    }

    // 投票替換房主：任何已連線玩家都能發起，提名一位新房主人選；其他已連線玩家各自投贊成/反對，
    // 贊成票超過「目前已連線人數」的一半就換房主；反對票多到贊成票已經不可能過半，投票自動失敗。
    // 同一時間只能有一場投票，避免多個提名互相打架。
    if (msg.type === "proposeHostVote") {
      if (this.hostVote) return; // 已經有一場投票在進行中
      const targetId = msg.targetId;
      if (!targetId || targetId === this.hostId || !this.players.get(targetId)?.connected) return;
      this.hostVote = { targetId, targetName: this.players.get(targetId).name, proposerId: session.id, votes: { [session.id]: true } };
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "respondHostVote") {
      if (!this.hostVote) return;
      const approve = !!msg.approve;
      this.hostVote.votes[session.id] = approve;
      const connectedCount = [...this.players.values()].filter((p) => p.connected).length;
      const yesCount = Object.values(this.hostVote.votes).filter(Boolean).length;
      const noCount = Object.values(this.hostVote.votes).filter((v) => v === false).length;
      // 用「*2」整數比較避免奇數人數時的浮點數/無條件進位陷阱：贊成過半＝yesCount*2 > connectedCount；
      // 反對多到贊成再也不可能過半＝就算剩下所有還沒投的人全部投贊成，也湊不出過半，即
      // (connectedCount - noCount)*2 <= connectedCount，整理後就是 noCount*2 >= connectedCount
      if (yesCount * 2 > connectedCount) {
        this.hostId = this.hostVote.targetId;
        this.hostVote = null;
        this.broadcast(this.publicState());
      } else if (noCount * 2 >= connectedCount) {
        // 反對票已經多到贊成票再也不可能過半，投票失敗，讓提案人可以重新發起
        this.hostVote = null;
        this.broadcast(this.publicState());
      } else {
        this.broadcast(this.publicState());
      }
      return;
    }

    if (msg.type === "cancelHostVote") {
      if (!this.hostVote || (session.id !== this.hostVote.proposerId && session.id !== this.hostId)) return;
      this.hostVote = null;
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "allocateDeathMatchTokens") {
      // universal 免死金牌 flow — works regardless of gameType, guarded internally by dmWinners/session.id
      this.allocateDeathMatchTokens(session, msg);
      return;
    }

    if (msg.type === "pickDeathMatchPartner") {
      this.pickDeathMatchPartner(session, msg);
      return;
    }

    if (msg.type === "chooseTieLoser") {
      // universal「敬陪末座打平」流程——冠軍指定dmTieCandidateIds其中一位是真正的候補淘汰者
      this.chooseTieLoser(session, msg);
      return;
    }

    if (msg.type === "designateZombieCandidate") {
      // 殭屍遊戲專屬：贏家(全員殭屍時是最初殭屍、人類存活且平手時是全體人類)沒有唯一的敬陪末座可以
      // 自動算出來，改成由贏家直接指定候補淘汰者(對應真人版節目「贏家們商量後直接指名」的玩法)，
      // 指定完之後才走跟其他遊戲共用的pickDeathMatchPartner流程(候補淘汰者自己選死亡競賽夥伴)
      this.designateZombieCandidate(session, msg);
      return;
    }

    if (msg.type === "sendPrivateMessage") {
      // 一對一私訊：跨遊戲通用功能，不管房間目前在玩哪一款都能用。只送給「這兩位當事人」的所有session
      // (同一玩家可能開多個分頁)，不廣播給房間其他人，也不寫進persistent storage——訊息只存在這個
      // Durable Object實例存活期間，跟這個專案其他房間狀態(例如duelLog)一樣，DO被回收就會清空。
      const toId = msg.toId;
      const target = this.players.get(toId);
      if (!target || toId === session.id) return;
      const text = String(msg.text || "").slice(0, 500).trim();
      if (!text) return;
      const dm = { type: "privateMessage", id: crypto.randomUUID(), fromId: session.id, toId, text, ts: Date.now() };
      for (const [pws, psession] of this.sessions.entries()) {
        if (psession.id === session.id || psession.id === toId) this.send(pws, dm);
      }
      return;
    }

    if (this.gameType === "election") {
      this.handleElectionMessage(ws, session, msg);
      return;
    }
    if (this.gameType === "abundance") {
      this.handleAbundanceMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "zombie") {
      this.handleZombieMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "streak") {
      this.handleStreakMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "swordshield") {
      this.handleSwordShieldMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "horserace") {
      this.handleHorseRaceMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "confinedhorserace") {
      this.handleConfinedHorseRaceMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "thief") {
      this.handleThiefMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "openpass") {
      this.handleOpenPassMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "beandilemma") {
      this.handleBeanDilemmaMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "formulaauction") {
      this.handleFormulaAuctionMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "foodchain") {
      this.handleFoodChainMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "yutstrategy") {
      this.handleYutStrategyMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "dicebluff") {
      this.handleDiceBluffMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "dwarfdice") {
      this.handleDwarfDiceMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "indianpoker") {
      this.handleIndianPokerMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "numberattack") {
      this.handleNumberAttackMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "emperorcard") {
      this.handleEmperorCardMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "picturegame") {
      // 玩法還沒開發，目前沒有任何專屬訊息類型要處理——先no-op擋住，避免意外落到ones23的訊息處理邏輯
      return;
    }
    if (this.gameType === "turtlesoup") {
      this.handleTurtleSoupMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "coopholdem") {
      this.handleCoopHoldemMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "redblack") {
      this.handleRedBlackMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "dicecompare") {
      this.handleDiceCompareMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "sevengates") {
      this.handleSevenGatesMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "badluckthree") {
      this.handleBadLuckThreeMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "brutalbowl") {
      this.handleBrutalBowlMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "brutalroulette") {
      this.handleBrutalRouletteMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "brutal789") {
      this.handleBrutal789Message(ws, session, msg, me);
      return;
    }
    if (this.gameType === "brutal350") {
      this.handleBrutal350Message(ws, session, msg, me);
      return;
    }
    if (this.gameType === "virusgame") {
      this.handleVirusGameMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "rulesrace") {
      this.handleRulesRaceMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "secretnumber") {
      this.handleSecretNumberMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "zoogame") {
      this.handleZooGameMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "landgrab") {
      this.handleLandGrabMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "blindgomoku") {
      this.handleBlindGomokuMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "equationhilo") {
      this.handleEquationHiLoMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "threeinrow4p") {
      this.handleThreeInRow4pMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "ninemensmorris") {
      this.handleNineMensMorrisMessage(ws, session, msg, me);
      return;
    }
    if (this.gameType === "hexagon") {
      this.handleHexagonMessage(ws, session, msg, me);
      return;
    }
    this.handleOnes23Message(ws, session, msg, me);
  }

  // ---------------- 1,2,3 game ----------------

  handleOnes23Message(ws, session, msg, me) {
    if (msg.type === "start" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      const minutes = Math.min(Math.max(Number(msg.minutes) || 10, 1), 60);
      this.phase = "playing";
      this.endsAt = Date.now() + minutes * 60 * 1000;
      this.duelLog = [];
      this.resetDeathMatchSelection();
      for (const p of this.players.values()) {
        p.hand = freshHand();
        p.wins = 0;
        p.busy = false;
      }
      for (const [pws, psession] of this.sessions.entries()) {
        const p = this.players.get(psession.id);
        if (p) this.send(pws, { type: "yourHand", hand: p.hand });
      }
      this.broadcast(this.publicState());
      this.scheduleOnes23EndCheck(minutes * 60 * 1000 + 500);
      if (this.botSockets && this.botSockets.size > 0) this.scheduleOnes23BotTick();
      return;
    }

    if (msg.type === "challenge" && this.phase === "playing") {
      const targetId = msg.targetId;
      const target = this.players.get(targetId);
      if (!target || targetId === session.id) return;
      if (me.busy || target.busy) return;
      if (cardsLeft(me.hand) === 0 || cardsLeft(target.hand) === 0) return;

      const duelId = crypto.randomUUID();
      me.busy = true;
      target.busy = true;
      this.duels.set(duelId, {
        aId: session.id,
        bId: targetId,
        aCard: null,
        bCard: null,
      });

      for (const [otherWs, otherSession] of this.sessions.entries()) {
        if (otherSession.id === session.id) {
          this.send(otherWs, { type: "duelStart", duelId, opponentId: targetId, opponentName: target.name });
        } else if (otherSession.id === targetId) {
          this.send(otherWs, { type: "duelStart", duelId, opponentId: session.id, opponentName: me.name });
        }
      }
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "playCard" && this.phase === "playing") {
      const duel = this.duels.get(msg.duelId);
      if (!duel) return;
      const value = Number(msg.value);
      if (!RANKS.includes(value)) return;

      const isA = duel.aId === session.id;
      const isB = duel.bId === session.id;
      if (!isA && !isB) return;
      if (isA && duel.aCard !== null) return;
      if (isB && duel.bCard !== null) return;

      const hand = this.players.get(session.id).hand;
      if (hand[value] <= 0) return;

      if (isA) duel.aCard = value;
      if (isB) duel.bCard = value;

      if (duel.aCard !== null && duel.bCard !== null) {
        this.resolveDuel(msg.duelId);
      } else {
        for (const [otherWs, otherSession] of this.sessions.entries()) {
          if (otherSession.id === session.id) {
            this.send(otherWs, { type: "waitingForOpponent", duelId: msg.duelId });
          }
        }
      }
      return;
    }

    if (msg.type === "transferCard" && this.phase === "playing") {
      const targetId = msg.targetId;
      const target = this.players.get(targetId);
      const value = Number(msg.value);
      if (!target || targetId === session.id || !RANKS.includes(value)) return;
      if (me.busy || target.busy) return;
      if ((me.hand[value] || 0) <= 0) return;

      me.hand[value] -= 1;
      target.hand[value] = (target.hand[value] || 0) + 1;

      for (const [pws, psession] of this.sessions.entries()) {
        if (psession.id === session.id) {
          this.send(pws, { type: "yourHand", hand: me.hand });
        } else if (psession.id === targetId) {
          this.send(pws, { type: "yourHand", hand: target.hand });
          this.send(pws, { type: "transferReceived", fromId: session.id, fromName: me.name, value });
        }
      }
      this.broadcast(this.publicState());
      this.checkOnes23Stuck();
      return;
    }

    if (msg.type === "proposeExchange" && this.phase === "playing") {
      const targetId = msg.targetId;
      const target = this.players.get(targetId);
      const offerValue = Number(msg.offerValue);
      const wantValue = Number(msg.wantValue);
      if (!target || targetId === session.id || !RANKS.includes(offerValue) || !RANKS.includes(wantValue)) return;
      if (me.busy || target.busy) return;
      if ((me.hand[offerValue] || 0) <= 0) return;

      const exchangeId = crypto.randomUUID();
      me.busy = true;
      target.busy = true;
      this.exchanges.set(exchangeId, { fromId: session.id, toId: targetId, offerValue, wantValue });

      for (const [pws, psession] of this.sessions.entries()) {
        if (psession.id === targetId) {
          this.send(pws, {
            type: "exchangeOffer",
            exchangeId,
            fromId: session.id,
            fromName: me.name,
            offerValue,
            wantValue,
          });
        } else if (psession.id === session.id) {
          this.send(pws, {
            type: "exchangeSent",
            exchangeId,
            targetId,
            targetName: target.name,
            offerValue,
            wantValue,
          });
        }
      }
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "respondExchange" && this.phase === "playing") {
      const ex = this.exchanges.get(msg.exchangeId);
      if (!ex || ex.toId !== session.id) return;
      const from = this.players.get(ex.fromId);
      const to = this.players.get(ex.toId);
      this.exchanges.delete(msg.exchangeId);
      if (from) from.busy = false;
      if (to) to.busy = false;

      const canAccept =
        msg.accept && from && to && (from.hand[ex.offerValue] || 0) > 0 && (to.hand[ex.wantValue] || 0) > 0;

      if (canAccept) {
        from.hand[ex.offerValue] -= 1;
        to.hand[ex.wantValue] -= 1;
        from.hand[ex.wantValue] = (from.hand[ex.wantValue] || 0) + 1;
        to.hand[ex.offerValue] = (to.hand[ex.offerValue] || 0) + 1;
      }

      for (const [pws, psession] of this.sessions.entries()) {
        if (psession.id === ex.fromId) {
          this.send(pws, {
            type: "exchangeResult",
            accepted: canAccept,
            counterpartyName: to ? to.name : "",
            offerValue: ex.offerValue,
            wantValue: ex.wantValue,
            youWereSender: true,
            hand: from ? from.hand : undefined,
          });
        } else if (psession.id === ex.toId) {
          this.send(pws, {
            type: "exchangeResult",
            accepted: canAccept,
            counterpartyName: from ? from.name : "",
            offerValue: ex.offerValue,
            wantValue: ex.wantValue,
            youWereSender: false,
            hand: to ? to.hand : undefined,
          });
        }
      }
      this.broadcast(this.publicState());
      return;
    }
  }

  resolveDuel(duelId) {
    const duel = this.duels.get(duelId);
    if (!duel) return;
    const a = this.players.get(duel.aId);
    const b = this.players.get(duel.bId);
    a.hand[duel.aCard] -= 1;
    b.hand[duel.bCard] -= 1;

    let result = "tie";
    if (duel.aCard > duel.bCard) {
      a.wins += 1;
      result = "aWin";
    } else if (duel.bCard > duel.aCard) {
      b.wins += 1;
      result = "bWin";
    }
    a.busy = false;
    b.busy = false;
    this.duels.delete(duelId);

    this.duelLog.push({
      ts: Date.now(),
      aId: duel.aId,
      aName: a.name,
      aCard: duel.aCard,
      bId: duel.bId,
      bName: b.name,
      bCard: duel.bCard,
      result,
    });

    for (const [ws, session] of this.sessions.entries()) {
      if (session.id === duel.aId) {
        this.send(ws, {
          type: "duelResult",
          duelId,
          yourCard: duel.aCard,
          opponentCard: duel.bCard,
          youWon: result === "aWin",
          tie: result === "tie",
          hand: a.hand,
        });
      } else if (session.id === duel.bId) {
        this.send(ws, {
          type: "duelResult",
          duelId,
          yourCard: duel.bCard,
          opponentCard: duel.aCard,
          youWon: result === "bWin",
          tie: result === "tie",
          hand: b.hand,
        });
      }
    }
    this.broadcast(this.publicState());
    this.checkOnes23Stuck();
  }

  // a duel always needs two different players each holding >=1 card. Resolving a duel is the only
  // action that destroys cards (they're discarded, not passed on), so once the total cards left across
  // every player drops to 1 or 0, no future duel is possible no matter how transfers/exchanges reshuffle
  // who's holding what — that single leftover card can never be split across two different hands. End early.
  checkOnes23Stuck() {
    if (this.gameType !== "ones23" || this.phase !== "playing") return;
    const totalCardsLeft = [...this.players.values()].reduce((sum, p) => sum + cardsLeft(p.hand), 0);
    if (totalCardsLeft <= 1) this.endOnes23Game();
  }

  scheduleOnes23EndCheck(delayMs) {
    const target = this.endsAt;
    setTimeout(() => {
      if (this.phase === "playing" && this.endsAt === target) {
        this.endOnes23Game();
      }
    }, delayMs);
  }

  endOnes23Game() {
    this.phase = "ended";
    const results = [...this.players.entries()].map(([id, p]) => {
      const left = cardsLeft(p.hand);
      const finalScore = left === 0 ? p.wins : 0;
      return { id, name: p.name, wins: p.wins, cardsLeft: left, finalScore };
    });
    results.sort((x, y) => y.finalScore - x.finalScore);
    this.computeDeathMatchSelection(results.map((r) => ({ id: r.id, name: r.name, score: r.finalScore })));
    this.broadcast({ type: "gameEnd", results });
    this.broadcast(this.publicState());
  }

  // ---------------- universal death-match selection (免死金牌 + 候補淘汰者) ----------------
  // shared by every gameType's finish routine unless it already has its own bespoke selection rule
  // (see the constructor comment above dmWinners for the list of exceptions)

  resetDeathMatchSelection() {
    this.dmWinners = [];
    this.dmTokensAllocated = false;
    this.dmImmuneIds = [];
    this.dmLoser = null;
    this.dmLastPlaceTie = false;
    this.dmTieCandidateIds = [];
    this.dmPartnerId = null;
  }

  // results: [{id, name, score}], any order — higher score is better. 並列第一名的人各自動拿1面免死金牌
  // （僅本輪有效）；唯一第一名則拿2面自己分配（含自己）。敬陪末座的人如果不是平手，由他自己選一位「沒有
  // 免死金牌」的其他玩家一起進死亡競賽；如果末座也平手，改由冠軍(dmWinners)指定其中一位是真正的候補
  // 淘汰者(見chooseTieLoser)，取代舊版「交給荷官裁定」的做法。
  computeDeathMatchSelection(results) {
    const sorted = [...results].sort((a, b) => b.score - a.score);
    const topScore = sorted[0]?.score ?? 0;
    const bottomScore = sorted[sorted.length - 1]?.score ?? 0;
    this.dmWinners = sorted.filter((r) => r.score === topScore).map((r) => r.id);
    const bottomIds = sorted.filter((r) => r.score === bottomScore).map((r) => r.id);

    if (this.dmWinners.length > 1) {
      this.dmImmuneIds = [...this.dmWinners];
      this.dmTokensAllocated = true;
    } else {
      this.dmImmuneIds = [];
      this.dmTokensAllocated = false;
    }

    if (sorted.length >= 2 && bottomIds.length === 1) {
      this.dmLoser = bottomIds[0];
      this.dmLastPlaceTie = false;
      this.dmTieCandidateIds = [];
    } else {
      this.dmLoser = null;
      this.dmLastPlaceTie = bottomIds.length > 1;
      this.dmTieCandidateIds = bottomIds.length > 1 ? bottomIds : [];
    }
    this.dmPartnerId = null;
  }

  // 敬陪末座打平時，由冠軍(dmWinners任何一位，先到先算)指定dmTieCandidateIds裡的哪一位是真正的
  // 候補淘汰者——定案後直接沿用跟其他遊戲共用的pickDeathMatchPartner流程(候補淘汰者自己選死亡競賽
  // 夥伴)，不用再另外寫一套。dmLastPlaceTie保留true當作「這場有平手」的歷史紀錄，不會被清掉。
  chooseTieLoser(session, msg) {
    if (this.phase !== "ended" || !this.dmLastPlaceTie || this.dmLoser) return;
    if (!this.dmWinners.includes(session.id)) return;
    const targetId = msg.targetId;
    if (!targetId || !this.dmTieCandidateIds.includes(targetId)) return;
    this.dmLoser = targetId;
    this.broadcast(this.publicState());
  }

  allocateDeathMatchTokens(session, msg) {
    if (this.phase !== "ended" || this.dmTokensAllocated) return;
    if (this.dmWinners.length !== 1 || this.dmWinners[0] !== session.id) return;
    const targetIds = Array.isArray(msg.targetIds) ? [...new Set(msg.targetIds)].slice(0, 2) : [];
    if (targetIds.length < 1 || targetIds.length > 2) return;
    if (!targetIds.every((id) => this.players.has(id))) return;
    this.dmImmuneIds = targetIds;
    this.dmTokensAllocated = true;
    this.broadcast(this.publicState());
  }

  pickDeathMatchPartner(session, msg) {
    if (this.phase !== "ended" || !this.dmTokensAllocated || this.dmPartnerId) return;
    if (!this.dmLoser || session.id !== this.dmLoser) return;
    const targetId = msg.targetId;
    if (!targetId || targetId === this.dmLoser) return;
    if (!this.players.has(targetId) || this.dmImmuneIds.includes(targetId)) return;
    this.dmPartnerId = targetId;
    this.broadcast(this.publicState());
  }

  // 殭屍遊戲的贏家(全員殭屍時是最初殭屍、人類存活且全體平手時是全體人類)沒有唯一的敬陪末座可以
  // 自動算出來，直接由贏家(任何一位皆可送出，先到先算)指定候補淘汰者——目標不能是贏家自己(已經
  // 在dmImmuneIds裡)。指定完之後this.dmLoser就定案，接下來走跟其他遊戲共用的pickDeathMatchPartner
  // 流程，候補淘汰者自己選一位死亡競賽夥伴，不用再另外寫一套
  designateZombieCandidate(session, msg) {
    if (this.gameType !== "zombie" || this.phase !== "ended") return;
    if (!this.dmWinners.includes(session.id) || this.dmLoser) return;
    const targetId = msg.targetId;
    if (!targetId || !this.players.has(targetId) || this.dmImmuneIds.includes(targetId)) return;
    this.dmLoser = targetId;
    this.broadcast(this.publicState());
  }

  // ---------------- election game ----------------

  handleElectionMessage(ws, session, msg) {
    const me = this.players.get(session.id);
    if (!me) return;

    if (msg.type === "startElection" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      const registrationMinutes = Math.min(Math.max(Number(msg.registrationMinutes) || 1, 1), 10);
      this.campaignMinutes = Math.min(Math.max(Number(msg.campaignMinutes) || 5, 1), 30);
      for (const p of this.players.values()) {
        p.isCandidate = false;
        p.chips = 0;
        p.received = {};
        p.votedFor = null;
      }
      for (const pws of this.sessions.keys()) {
        this.send(pws, { type: "yourWallet", received: {} });
      }
      this.phase = "registration";
      this.electionPhaseToken++;
      const token = this.electionPhaseToken;
      this.registrationEndsAt = Date.now() + registrationMinutes * 60 * 1000;
      this.campaignEndsAt = null;
      this.broadcast(this.publicState());
      this.scheduleElectionToken(registrationMinutes * 60 * 1000 + 500, token, () => this.endRegistration());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleElectionRegistrationBots();
      return;
    }

    if (msg.type === "toggleCandidate" && (this.phase === "registration" || this.phase === "campaign")) {
      if (!me.isCandidate) {
        if (this.phase !== "registration") return;
        me.isCandidate = true;
        me.chips = 20;
      } else {
        me.isCandidate = false;
        me.chips = 0;
      }
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "sendChips" && this.phase === "campaign") {
      if (!me.isCandidate) return;
      const target = this.players.get(msg.toId);
      if (!target || msg.toId === session.id) return;
      const amount = Math.floor(Number(msg.amount));
      if (!Number.isFinite(amount) || amount <= 0 || amount > me.chips) return;
      me.chips -= amount;
      target.received[session.id] = (target.received[session.id] || 0) + amount;
      for (const [pws, psession] of this.sessions.entries()) {
        if (psession.id === msg.toId) {
          this.send(pws, { type: "yourWallet", received: target.received });
        }
      }
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "castVote" && this.phase === "voting") {
      const candidate = this.players.get(msg.candidateId);
      if (!candidate || !candidate.isCandidate) return;
      me.votedFor = msg.candidateId;
      this.send(ws, { type: "voteAck", candidateId: msg.candidateId });
      this.broadcast(this.publicState());
      const allVoted = [...this.players.values()].filter((p) => p.connected).every((p) => p.votedFor !== null);
      if (allVoted) this.endVoting();
      return;
    }

    if (msg.type === "endPhaseEarly" && session.id === this.hostId) {
      if (this.phase === "registration") this.endRegistration();
      else if (this.phase === "campaign") this.endCampaign();
      else if (this.phase === "voting") this.endVoting();
      return;
    }
  }

  scheduleElectionToken(delayMs, token, fn) {
    setTimeout(() => {
      if (this.electionPhaseToken === token) fn();
    }, delayMs);
  }

  // 以下三個機器人排程函式鏡射client端純本機模式的soloStartElection()/scheduleSoloCampaignBots()/
  // scheduleSoloVotingBots()同一套時機與機率設計，差別只在這裡是對this.botSockets裡「真的」在
  // this.players/this.sessions有紀錄的機器人，透過this.onMessage(fakeWs, {...})送出合成訊息，
  // 100%重複使用上面handleElectionMessage()裡已經測試過的toggleCandidate/sendChips/castVote邏輯
  // (資格檢查、廣播、票數統計全部原封不動)，不用另外寫一份平行的機器人專用規則判斷。
  // 每個排程都用electionPhaseToken當作「這一輪還有效嗎」的憑證：DO重啟、或提早結束階段(endPhaseEarly)
  // 都會讓token往前推進，讓還沒觸發的舊setTimeout自動失效，不會在錯的階段誤發訊息。

  // 登記階段：每隻機器人在「登記截止前80%時間內」的隨機時間點，有70%機率登記參選——跟
  // soloStartElection()裡的排程時機、機率完全一致。
  scheduleElectionRegistrationBots() {
    if (!this.botSockets || !this.botSockets.size) return;
    const token = this.electionPhaseToken;
    const windowMs = Math.max(0, (this.registrationEndsAt || Date.now()) - Date.now());
    for (const [botId, fakeWs] of this.botSockets.entries()) {
      const delay = Math.random() * windowMs * 0.8;
      setTimeout(() => {
        if (this.electionPhaseToken !== token || this.phase !== "registration") return;
        if (Math.random() < 0.7) {
          this.onMessage(fakeWs, { type: "toggleCandidate" });
        }
      }, delay);
    }
  }

  // 拉票階段：每隻「有參選」的機器人各自排2~4次隨機時間點(拉票截止前90%時間內)，把手上籌碼
  // 分送給隨機一位其他玩家(含真人)——跟scheduleSoloCampaignBots()一致。每次觸發前都重新檢查
  // 機器人手上還有沒有籌碼，避免籌碼發完了還硬送(sendChips本身雖然也會擋，但這裡先擋掉可以
  // 少送幾筆沒意義的合成訊息)。
  scheduleElectionCampaignBots() {
    if (!this.botSockets || !this.botSockets.size) return;
    const token = this.electionPhaseToken;
    const windowMs = Math.max(0, (this.campaignEndsAt || Date.now()) - Date.now());
    for (const [botId, fakeWs] of this.botSockets.entries()) {
      const bot = this.players.get(botId);
      if (!bot || !bot.isCandidate) continue;
      const actionCount = 2 + Math.floor(Math.random() * 3); // 2~4次
      for (let i = 0; i < actionCount; i++) {
        const delay = Math.random() * windowMs * 0.9;
        setTimeout(() => {
          if (this.electionPhaseToken !== token || this.phase !== "campaign") return;
          const b = this.players.get(botId);
          if (!b || !b.isCandidate || !(b.chips > 0)) return;
          const others = [...this.players.keys()].filter((id) => id !== botId);
          if (!others.length) return;
          const targetId = others[Math.floor(Math.random() * others.length)];
          const amount = Math.min(b.chips, 1 + Math.floor(Math.random() * 5));
          if (amount <= 0) return;
          this.onMessage(fakeWs, { type: "sendChips", toId: targetId, amount });
        }, delay);
      }
    }
  }

  // 投票階段：每隻機器人(不論有沒有參選)各自在0.5~2.5秒後隨機延遲投一票——80%機率投給「送籌碼
  // 給自己最多的候選人」(用p.received記錄，跟真人拉票的判斷依據相同)，20%機率隨機投給任一候選人，
  // 跟scheduleSoloVotingBots()一致。
  scheduleElectionVotingBots() {
    if (!this.botSockets || !this.botSockets.size) return;
    const token = this.electionPhaseToken;
    for (const [botId, fakeWs] of this.botSockets.entries()) {
      const delay = 500 + Math.random() * 2000;
      setTimeout(() => {
        if (this.electionPhaseToken !== token || this.phase !== "voting") return;
        const bot = this.players.get(botId);
        if (!bot) return;
        const candidates = [...this.players.entries()].filter(([, p]) => p.isCandidate);
        if (!candidates.length) return;
        let choice = null;
        if (Math.random() < 0.8) {
          const received = bot.received || {};
          const candidateIds = new Set(candidates.map(([id]) => id));
          const entries = Object.entries(received).filter(([donorId]) => candidateIds.has(donorId));
          if (entries.length) {
            entries.sort((a, b) => b[1] - a[1]);
            choice = entries[0][0];
          }
        }
        if (!choice) {
          choice = candidates[Math.floor(Math.random() * candidates.length)][0];
        }
        this.onMessage(fakeWs, { type: "castVote", candidateId: choice });
      }, delay);
    }
  }

  endRegistration() {
    if (this.phase !== "registration") return;
    this.phase = "campaign";
    this.electionPhaseToken++;
    const token = this.electionPhaseToken;
    this.campaignEndsAt = Date.now() + this.campaignMinutes * 60 * 1000;
    this.broadcast(this.publicState());
    this.scheduleElectionToken(this.campaignMinutes * 60 * 1000 + 500, token, () => this.endCampaign());
    if (this.botSockets && this.botSockets.size > 0) this.scheduleElectionCampaignBots();
  }

  endCampaign() {
    if (this.phase !== "campaign") return;
    this.electionPhaseToken++;
    const candidates = [...this.players.entries()].filter(([, p]) => p.isCandidate);
    if (candidates.length === 0) {
      this.phase = "ended";
      this.broadcast({ type: "electionResult", noCandidates: true });
      this.broadcast(this.publicState());
      return;
    }
    if (candidates.length === 1) {
      this.finishElection(candidates[0][0], true);
      return;
    }
    this.phase = "voting";
    this.broadcast(this.publicState());
    if (this.botSockets && this.botSockets.size > 0) this.scheduleElectionVotingBots();
  }

  endVoting() {
    if (this.phase !== "voting") return;
    const candidates = [...this.players.entries()].filter(([, p]) => p.isCandidate);
    const tally = candidates
      .map(([id]) => [id, [...this.players.values()].filter((v) => v.votedFor === id).length])
      .sort((a, b) => b[1] - a[1]);
    const winnerId = tally[0][0];
    this.finishElection(winnerId, false);
  }

  finishElection(winnerId, unopposed) {
    this.phase = "ended";
    this.electionPhaseToken++;
    const winner = this.players.get(winnerId);
    const tally = [...this.players.entries()]
      .filter(([, p]) => p.isCandidate)
      .map(([id, p]) => ({
        id,
        name: p.name,
        votes: [...this.players.values()].filter((v) => v.votedFor === id).length,
      }))
      .sort((a, b) => b.votes - a.votes);
    const payouts = [...this.players.entries()]
      .map(([id, p]) => {
        const fromWinner = (p.received && p.received[winnerId]) || 0;
        // 當選者手上沒發出去的籌碼算自己的，比照拿到籌碼的人一樣1:1換寶石
        const keptByWinner = id === winnerId ? winner.chips || 0 : 0;
        return { id, name: p.name, gems: fromWinner + keptByWinner };
      })
      .sort((a, b) => b.gems - a.gems);
    this.broadcast({ type: "electionResult", unopposed, winnerId, winnerName: winner.name, tally, payouts });
    this.broadcast(this.publicState());
  }

  // ---------------- abundance and famine game ----------------

  abundancePublicState() {
    // 麵包數依當下人數浮動(見abundanceLandBread)，前端選地畫面要用這個顯示按鈕上的數字，
    // 不能只在roundResult裡才知道，不然選之前根本不知道該地現在值多少個麵包
    const { richBread, poorBread } = abundanceLandBread(this.players.size);
    return {
      type: "state",
      gameType: "abundance",
      phase: this.phase,
      hostId: this.hostId,
      round: this.round,
      totalRounds: TOTAL_ROUNDS,
      roundPhase: this.roundPhase,
      richBread,
      poorBread,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        tickets: p.tickets,
        totalBread: p.totalBread,
        locked: p.locked,
        gems: p.gems || 0,
      })),
    };
  }

  handleAbundanceMessage(ws, session, msg, me) {
    if (msg.type === "startAbundance" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      for (const p of this.players.values()) {
        p.tickets = STARTING_TICKETS;
        p.totalBread = 0;
        p.choice = null;
        p.locked = false;
      }
      this.phase = "playing";
      this.round = 1;
      this.roundPhase = "choosing";
      this.resetDeathMatchSelection();
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "chooseLand" && this.phase === "playing" && this.roundPhase === "choosing" && !me.locked) {
      const land = msg.land;
      if (land === "rich" || land === "poor") {
        if (me.tickets <= 0) return;
        me.tickets -= 1;
        me.choice = land;
      } else if (land === "skip") {
        me.choice = "skip";
      } else {
        return;
      }
      me.locked = true;
      this.broadcast(this.publicState());
      const allLocked = [...this.players.values()].filter((p) => p.connected).every((p) => p.locked);
      if (allLocked) this.resolveAbundanceRound();
      return;
    }

    if (msg.type === "endPhaseEarly" && session.id === this.hostId) {
      if (this.roundPhase === "choosing") this.resolveAbundanceRound();
      else if (this.roundPhase === "revealed") this.advanceAbundanceRound();
      return;
    }
  }

  scheduleAbundanceToken(delayMs, token, fn) {
    setTimeout(() => {
      if (this.abundancePhaseToken === token) fn();
    }, delayMs);
  }

  resolveAbundanceRound() {
    if (this.phase !== "playing" || this.roundPhase !== "choosing") return;
    for (const p of this.players.values()) {
      if (!p.locked) p.choice = "skip"; // stragglers forced to sit out this round
    }
    const richChoosers = [...this.players.entries()].filter(([, p]) => p.choice === "rich");
    const poorChoosers = [...this.players.entries()].filter(([, p]) => p.choice === "poor");
    // 6人以上照原本固定的6/3；6人(含)以下豐饒地改成「總人數-2」(最少0)、饑荒地固定2——
    // 人少的時候豐饒地含金量被壓低，逼玩家不能總是靠豐饒地穩穩過關
    const { richBread, poorBread } = abundanceLandBread(this.players.size);
    // 不是「無法整除就全員槓龜」，是「超過該地上限人數才全員槓龜」：直接對總麵包數取floor除法，
    // 人數在上限以內時每人分到floor(總量/人數)個(可能不只1個)，人數一旦超過總量，floor自然變成0
    const richShare = richChoosers.length > 0 ? Math.floor(richBread / richChoosers.length) : 0;
    const poorShare = poorChoosers.length > 0 ? Math.floor(poorBread / poorChoosers.length) : 0;
    for (const [, p] of richChoosers) p.totalBread += richShare;
    for (const [, p] of poorChoosers) p.totalBread += poorShare;

    const choices = {};
    for (const [id, p] of this.players.entries()) choices[id] = p.choice;

    this.roundPhase = "revealed";
    this.abundancePhaseToken++;
    const token = this.abundancePhaseToken;
    this.broadcast({
      type: "roundResult",
      round: this.round,
      richCount: richChoosers.length,
      poorCount: poorChoosers.length,
      richShare,
      poorShare,
      choices,
    });
    this.broadcast(this.publicState());
    this.scheduleAbundanceToken(ROUND_REVEAL_MS, token, () => this.advanceAbundanceRound());
  }

  advanceAbundanceRound() {
    if (this.phase !== "playing" || this.roundPhase !== "revealed") return;
    this.abundancePhaseToken++;
    if (this.round >= TOTAL_ROUNDS) {
      this.finishAbundance();
      return;
    }
    this.round += 1;
    for (const p of this.players.values()) {
      p.choice = null;
      p.locked = false;
    }
    this.roundPhase = "choosing";
    this.broadcast(this.publicState());
  }

  finishAbundance() {
    this.phase = "ended";
    // 每3個麵包換1顆寶石，直接加進跨遊戲通用的gems欄位(不是取代，是累加)
    for (const p of this.players.values()) {
      p.gems = (p.gems || 0) + Math.floor(p.totalBread / 3);
    }
    const results = [...this.players.entries()]
      .map(([id, p]) => ({ id, name: p.name, totalBread: p.totalBread, ticketsLeft: p.tickets, gemsEarned: Math.floor(p.totalBread / 3) }))
      .sort((a, b) => b.totalBread - a.totalBread);
    this.computeDeathMatchSelection(results.map((r) => ({ id: r.id, name: r.name, score: r.totalBread })));
    this.broadcast({ type: "abundanceResult", results });
    this.broadcast(this.publicState());
  }

  // ---------------- zombie game ----------------

  zombiePublicState() {
    return {
      type: "state",
      gameType: "zombie",
      phase: this.phase,
      hostId: this.hostId,
      round: this.round,
      totalRounds: TOTAL_ROUNDS_Z,
      roundPhase: this.roundPhase,
      roundEndsAt: this.roundEndsAt,
      touchLog: this.zombieTouchLog, // 公開：只有「誰跟誰接觸過」，不含感染結果
      allowAntidotePurchase: this.zombieAllowPurchase,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        acted: p.acted,
        gems: p.gems || 0,
      })),
    };
  }

  handleZombieMessage(ws, session, msg, me) {
    if (msg.type === "startZombie" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      const roundMinutes = Math.min(Math.max(Number(msg.roundMinutes) || 3, 1), 15);
      const antidoteMinutes = Math.min(Math.max(Number(msg.antidoteMinutes) || 1, 1), 15);
      this.zombieRoundMinutes = roundMinutes;
      this.zombieAntidoteMinutes = antidoteMinutes;
      this.zombieAllowPurchase = !!msg.allowAntidotePurchase;
      const ids = [...this.players.keys()];
      const defaultZombieCount = ids.length <= 7 ? 1 : 2; // 7人含以下只有1位最初殭屍，超過7人才有2位(房主沒有另外指定時的預設建議值)
      const maxZombieCount = Math.max(1, ids.length - 1); // 至少要留1位人類，不然遊戲一開局就結束
      const zombieCount = Math.min(maxZombieCount, Math.max(1, Math.floor(Number(msg.zombieCount)) || defaultZombieCount));
      const shuffled = [...ids].sort(() => Math.random() - 0.5);
      const zombieIds = new Set(shuffled.slice(0, zombieCount));
      for (const [id, p] of this.players.entries()) {
        p.role = zombieIds.has(id) ? "zombie" : "human";
        p.initialZombie = zombieIds.has(id);
        p.winPoints = 0;
        p.touchedEver = {};
        p.acted = false;
        p.infectedRound = null;
        p.antidoteCount = 1;
        p.touchRequestFrom = null;
        p.touchRequestTo = null;
        p.antidoteEligibleUntil = null;
      }
      this.zombieTouchLog = [];
      for (const [pws, psession] of this.sessions.entries()) {
        const p = this.players.get(psession.id);
        if (p) this.send(pws, { type: "yourRole", role: p.role, initialZombie: p.initialZombie });
      }
      this.phase = "playing";
      this.round = 1;
      this.roundPhase = "active";
      this.zombiePhaseToken++;
      const token = this.zombiePhaseToken;
      this.roundEndsAt = Date.now() + roundMinutes * 60 * 1000;
      this.resetDeathMatchSelection();
      this.broadcast(this.publicState());
      this.scheduleZombieToken(roundMinutes * 60 * 1000 + 500, token, () => this.resolveZombieRound());
      return;
    }

    if (msg.type === "proposeTouch" && this.phase === "playing" && this.roundPhase === "active") {
      const targetId = msg.targetId;
      if (!targetId || targetId === session.id) return;
      const target = this.players.get(targetId);
      if (!target || !target.connected) return;
      if (me.touchedEver[targetId] || target.touchedEver[session.id]) return;
      // 一次只能發一個邀請、一次只能等一個人的邀請進來——跟這個專案其他遊戲的busy鎖同一種簡單設計，
      // 送出去之後前端按鈕沒禁用可以直接重試，靜默失敗即可(不用特別回錯誤)。
      // 雙方都要檢查兩個欄位(不只是各自的一半)，否則A提給B、B也同時提給A時會交叉卡住：
      // 兩人各自的respondTouch只會清掉「自己收到的那一半」，另一半(先前發出去的那一半)永遠不會被清掉，
      // 之後這兩人就會永久卡在「看起來還有邀請待處理」的狀態、再也發不出/收不到新邀請
      if (me.touchRequestTo || me.touchRequestFrom || target.touchRequestTo || target.touchRequestFrom) return;

      me.touchRequestTo = targetId;
      target.touchRequestFrom = session.id;
      this.send(ws, { type: "touchRequestSent", targetId, targetName: target.name });
      const targetWs = [...this.sessions.entries()].find(([, s]) => s.id === targetId)?.[0];
      if (targetWs) this.send(targetWs, { type: "touchRequestIncoming", fromId: session.id, fromName: me.name });
      return;
    }

    if (msg.type === "respondTouch" && this.phase === "playing") {
      const fromId = me.touchRequestFrom;
      if (!fromId) return;
      const from = this.players.get(fromId);
      me.touchRequestFrom = null;
      if (from) from.touchRequestTo = null;
      const fromWs = [...this.sessions.entries()].find(([, s]) => s.id === fromId)?.[0];

      if (!msg.accept || !from) {
        // 拒絕本身要讓提議的人看得到("被誰拒絕了")，跟接觸結果(感染與否)是完全不同層級的資訊——
        // 拒絕不是秘密，只是單純的社交回應，沒有洩漏任何身分線索
        if (fromWs) this.send(fromWs, { type: "touchRequestDeclined", byId: session.id, byName: me.name });
        return;
      }

      // 雙方同意，這裡才是真正的接觸判定——結果完全不揭露給任何一方，
      // 兩人接觸後暫時都不會知道自己現在的身份是不是變成殭屍
      from.touchedEver[session.id] = true;
      me.touchedEver[fromId] = true;
      from.acted = true;
      me.acted = true;

      const fromWasZombie = from.role === "zombie";
      const meWasZombie = me.role === "zombie";
      const fromInfectsMe = fromWasZombie && !meWasZombie;
      const meInfectsFrom = !fromWasZombie && meWasZombie;
      if (fromInfectsMe) {
        me.role = "zombie";
        me.infectedRound = this.round;
      } else if (meInfectsFrom) {
        from.role = "zombie";
        from.infectedRound = this.round;
      } else if (!fromWasZombie && !meWasZombie) {
        from.winPoints += 1;
        me.winPoints += 1;
      }

      this.zombieTouchLog.unshift({ aId: fromId, aName: from.name, bId: session.id, bName: me.name, round: this.round, ts: Date.now() });
      this.zombieTouchLog = this.zombieTouchLog.slice(0, 50);

      const windowMs = this.zombieAntidoteMinutes * 60 * 1000;
      const now = Date.now();
      // 每次接觸都重新啟動解藥可用視窗(滾動延長，長度由房主開局設定)——最初殭屍也要拿到同樣的視窗跟
      // 按鈕，不然「解毒劑按鈕消失」本身就會洩漏「你是最初殭屍」這個秘密身分；喝了沒有效果的邏輯留到
      // useAntidote真正處理，這裡只負責讓畫面看起來人人平等
      from.antidoteEligibleUntil = now + windowMs;
      me.antidoteEligibleUntil = now + windowMs;

      if (fromWs) {
        this.send(fromWs, {
          type: "touchOccurred",
          otherId: session.id,
          otherName: me.name,
          antidoteEligible: true,
          antidoteEligibleUntil: from.antidoteEligibleUntil,
          antidoteCount: from.antidoteCount,
        });
      }
      this.send(ws, {
        type: "touchOccurred",
        otherId: fromId,
        otherName: from.name,
        antidoteEligible: true,
        antidoteEligibleUntil: me.antidoteEligibleUntil,
        antidoteCount: me.antidoteCount,
      });
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "useAntidote" && this.phase === "playing") {
      if (!me.antidoteCount) return;
      if (!me.antidoteEligibleUntil || Date.now() > me.antidoteEligibleUntil) return;
      me.antidoteCount -= 1;
      // 不論這一瓶實際上有沒有真的治療到(玩家自己也不知道)，一律回同樣的成功訊息——
      // 反應不能因為「有沒有效果」而不一樣，不然玩家會反推出自己剛才是不是殭屍。最初殭屍也拿得到
      // 同一顆解毒劑、也能按下去，但喝了完全沒有作用(角色不會變回人類)——原文namu.wiki明確寫「최초
      // 좀비로 선정된 경우...치료제를 섭취해도 인간이 되지 않는다」(被選為最初殭屍的人，喝解毒劑
      // 也不會變成人類)，不是「最初殭屍沒有解毒劑」
      if (me.role === "zombie" && !me.initialZombie) {
        me.role = "human";
        me.infectedRound = null;
      }
      this.send(ws, { type: "antidoteResult", success: true, antidoteCount: me.antidoteCount });
      this.broadcast(this.publicState());
      return;
    }

    // 開局時房主決定要不要開放這個功能；不限次數，原始節目寫「추가로 구매할 수 있다」(可以額外購買)，
    // 沒有講購買上限——花5顆寶石多買1瓶，只要還買得起就能一直買。跟useAntidote一樣，成功與否的
    // 判定完全跟這一刻的角色/感染狀態無關，純粹是「有沒有寶石」的問題，不會洩漏任何身分線索
    if (msg.type === "buyAntidote" && this.phase === "playing") {
      if (!this.zombieAllowPurchase) return;
      if ((me.gems || 0) < 5) return;
      me.gems -= 5;
      me.antidoteCount = (me.antidoteCount || 0) + 1;
      this.send(ws, { type: "antidoteBought", antidoteCount: me.antidoteCount, gems: me.gems });
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "endPhaseEarly" && session.id === this.hostId) {
      if (this.roundPhase === "active") this.resolveZombieRound();
      else if (this.roundPhase === "revealed") this.advanceZombieRound();
      return;
    }
  }

  scheduleZombieToken(delayMs, token, fn) {
    setTimeout(() => {
      if (this.zombiePhaseToken === token) fn();
    }, delayMs);
  }

  resolveZombieRound() {
    if (this.phase !== "playing" || this.roundPhase !== "active") return;
    for (const p of this.players.values()) {
      if (!p.acted && p.role === "human") {
        p.role = "zombie";
        p.infectedRound = null; // forced conversion from inaction cannot be cured
      }
    }
    const zombieCount = [...this.players.values()].filter((p) => p.role === "zombie").length;
    const humanCount = this.players.size - zombieCount;
    this.roundPhase = "revealed";
    this.zombiePhaseToken++;
    const token = this.zombiePhaseToken;
    this.broadcast({ type: "roundResult", round: this.round, zombieCount, humanCount });
    this.broadcast(this.publicState());
    this.scheduleZombieToken(ROUND_REVEAL_MS, token, () => this.advanceZombieRound());
  }

  advanceZombieRound() {
    if (this.phase !== "playing" || this.roundPhase !== "revealed") return;
    this.zombiePhaseToken++;
    if (this.round >= TOTAL_ROUNDS_Z) {
      this.finishZombie();
      return;
    }
    this.round += 1;
    for (const p of this.players.values()) p.acted = false;
    this.roundPhase = "active";
    const token = this.zombiePhaseToken;
    this.roundEndsAt = Date.now() + this.zombieRoundMinutes * 60 * 1000;
    this.broadcast(this.publicState());
    this.scheduleZombieToken(this.zombieRoundMinutes * 60 * 1000 + 500, token, () => this.resolveZombieRound());
  }

  // 殭屍遊戲的贏家判定跟寶石換算不是單純比winPoints高低，是namu.wiki原文逐條翻譯的兩種分支：
  // (1) 全員殭屍：只有「最初殭屍」共同獲勝，各自固定拿3顆寶石，跟其他人的winPoints完全無關；
  // (2) 還有人類存活：存活人類裡winPoints最高的獲勝，獲得「等同winPoints數量」的寶石(不是固定值)。
  // 這款遊戲沒有唯一的「最低分」可以自動算出候補淘汰者(全員殭屍時大家都是殭屍、沒有分數可比；人類
  // 平手時也一樣)，改成贏家直接指定，跟其他遊戲共用的computeDeathMatchSelection(單純比分數高低、
  // 自動抓最低分)不適用，這裡整個不呼叫它、自己刻一套贏家/候補淘汰者判定邏輯。
  finishZombie() {
    this.phase = "ended";
    const humanEntries = [...this.players.entries()].filter(([, p]) => p.role === "human");
    const humanCount = humanEntries.length;
    const zombiesWin = humanCount === 0;

    this.dmPartnerId = null;
    this.dmTokensAllocated = true; // 這款遊戲不用「贏家手動分配免死金牌」那一步，下面直接算好dmImmuneIds
    this.dmLastPlaceTie = false;
    this.dmTieCandidateIds = [];
    const gemsEarned = {}; // {playerId: 這場遊戲結束時新獲得的寶石}——跟p.gems(跨遊戲累積總額)分開記錄，結算畫面只顯示這場新拿到的

    if (zombiesWin) {
      // 全員殭屍：最初殭屍(依人數1或2位)共同獲勝，各自獲得3顆寶石；由他們直接指定候補淘汰者
      const initialZombieIds = [...this.players.entries()].filter(([, p]) => p.initialZombie).map(([id]) => id);
      for (const id of initialZombieIds) {
        const p = this.players.get(id);
        p.gems = (p.gems || 0) + 3;
        gemsEarned[id] = 3;
      }
      this.dmWinners = initialZombieIds;
      this.dmImmuneIds = [...initialZombieIds];
      this.dmLoser = null; // 待最初殭屍指定(designateZombieCandidate)
    } else {
      const maxWin = Math.max(...humanEntries.map(([, p]) => p.winPoints));
      const topHumanIds = humanEntries.filter(([, p]) => p.winPoints === maxWin).map(([id]) => id);
      for (const id of topHumanIds) {
        const p = this.players.get(id);
        p.gems = (p.gems || 0) + maxWin; // 每位贏家依自己的勝分獲得等量寶石(平手也各自照自己的分數算，不是均分)
        gemsEarned[id] = maxWin;
      }
      this.dmWinners = topHumanIds;
      this.dmImmuneIds = [...topHumanIds];
      if (topHumanIds.length > 1) {
        // 全體存活人類平手：一起共同獲勝，由他們直接從殭屍陣營指定候補淘汰者
        this.dmLoser = null;
      } else {
        // 唯一最高分的人類：候補淘汰者自動是「其餘存活人類」裡分數最低的一位；如果打平或沒有其他
        // 存活人類可以當候補，交給荷官裁定(沿用這個專案其他遊戲遇到打平時的既有慣例)
        const otherHumans = humanEntries.filter(([id]) => id !== topHumanIds[0]);
        if (otherHumans.length === 0) {
          // 沒有其他存活人類可以當候補，冠軍也沒有人選可以指定，這個邊界情況維持交給荷官裁定
          this.dmLastPlaceTie = true;
        } else {
          const minWin = Math.min(...otherHumans.map(([, p]) => p.winPoints));
          const bottomHumanIds = otherHumans.filter(([, p]) => p.winPoints === minWin).map(([id]) => id);
          if (bottomHumanIds.length === 1) {
            this.dmLoser = bottomHumanIds[0];
          } else {
            this.dmLastPlaceTie = true;
            this.dmTieCandidateIds = bottomHumanIds; // 唯一最高分的人類(topHumanIds[0])就是這裡的冠軍，由他指定
          }
        }
      }
    }

    const results = [...this.players.entries()]
      .map(([id, p]) => ({ id, name: p.name, role: p.role, initialZombie: p.initialZombie, winPoints: p.winPoints, gemsEarned: gemsEarned[id] || 0 }))
      .sort((a, b) => {
        if (a.role !== b.role) return a.role === "human" ? -1 : 1;
        return b.winPoints - a.winPoints;
      });
    this.broadcast({ type: "zombieResult", zombiesWin, results });
    this.broadcast(this.publicState());
  }

  // ---------------- streak game (連勝遊戲 death match) ----------------

  handleStreakMessage(ws, session, msg, me) {
    if (msg.type === "toggleCandidate" && (this.phase === "lobby" || this.phase === "ended")) {
      if (me.isCandidate) {
        me.isCandidate = false;
      } else {
        const count = [...this.players.values()].filter((p) => p.isCandidate).length;
        if (count >= 2) return;
        me.isCandidate = true;
      }
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "startStreak" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      const candidateIds = [...this.players.entries()].filter(([, p]) => p.isCandidate).map(([id]) => id);
      if (candidateIds.length !== 2) return;
      const others = [...this.players.entries()].filter(([, p]) => !p.isCandidate).map(([id]) => id);
      if (others.length < 1) return;
      const drawnOrder = [...others].sort(() => Math.random() - 0.5); // 抽順序：除了兩位候補淘汰者，其餘玩家的挑戰順序隨機抽出

      this.streakCandidateIds = candidateIds;
      this.streakQueue = drawnOrder;
      this.streakDuels = new Map();
      for (const p of this.players.values()) {
        p.streak = 0;
        p.bestStreak = 0;
        p.queueIndex = 0;
        p.finished = false;
        p.busy = false;
      }
      this.phase = "playing";
      this.broadcast({ type: "streakOrderDrawn", queueNames: drawnOrder.map((id) => this.players.get(id)?.name || "?") });
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleStreakBotTick();
      return;
    }

    if (msg.type === "challengeNext" && this.phase === "playing") {
      if (!this.streakCandidateIds.includes(session.id)) return;
      if (me.busy || me.finished) return;
      if (me.queueIndex >= this.streakQueue.length) return;
      const opponentId = this.streakQueue[me.queueIndex];
      const opponent = this.players.get(opponentId);
      if (!opponent || opponent.busy) return; // opponent is mid-duel with the other candidate right now, retry shortly

      const duelId = crypto.randomUUID();
      me.busy = true;
      opponent.busy = true;
      this.streakDuels.set(duelId, {
        candidateId: session.id,
        opponentId,
        candidateThrow: null,
        opponentThrow: null,
      });

      for (const [pws, psession] of this.sessions.entries()) {
        if (psession.id === session.id) {
          this.send(pws, { type: "streakDuelStart", duelId, role: "candidate", opponentId, opponentName: opponent.name });
        } else if (psession.id === opponentId) {
          this.send(pws, { type: "streakDuelStart", duelId, role: "opponent", opponentId: session.id, opponentName: me.name });
        }
      }
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "rpsThrow" && this.phase === "playing") {
      const duel = this.streakDuels.get(msg.duelId);
      if (!duel) return;
      if (!RPS_CHOICES.includes(msg.choice)) return;

      if (session.id === duel.candidateId) {
        if (duel.candidateThrow !== null) return;
        duel.candidateThrow = msg.choice;
      } else if (session.id === duel.opponentId) {
        if (duel.opponentThrow !== null) return;
        duel.opponentThrow = msg.choice;
      } else {
        return;
      }

      if (duel.candidateThrow !== null && duel.opponentThrow !== null) {
        this.resolveStreakDuel(msg.duelId);
      } else {
        for (const [pws, psession] of this.sessions.entries()) {
          if (psession.id === session.id) {
            this.send(pws, { type: "waitingForRps", duelId: msg.duelId });
          }
        }
      }
      return;
    }
  }

  // 大廳階段：跟election的登記期一樣，機器人不會霸佔候補淘汰者名額——每隻機器人各自在3~9秒的
  // 隨機延遲後，如果候補人數還沒滿2人，有50%機率透過完全相同的toggleCandidate訊息路徑自願參選，
  // 讓真人玩家有優先機會自己選擇要不要當候補淘汰者，機器人只是補位、不搶快。
  scheduleStreakLobbyBots() {
    if (!this.botSockets || !this.botSockets.size) return;
    for (const [botId, fakeWs] of this.botSockets.entries()) {
      const delay = 3000 + Math.random() * 6000;
      setTimeout(() => {
        if (this.gameType !== "streak" || this.phase !== "lobby") return;
        const bot = this.players.get(botId);
        if (!bot || bot.isCandidate) return;
        const count = [...this.players.values()].filter((p) => p.isCandidate).length;
        if (count >= 2) return;
        if (Math.random() < 0.5) {
          this.onMessage(fakeWs, { type: "toggleCandidate" });
        }
      }, delay);
    }
  }

  // 遊戲進行階段：鏡射ones23的runOnes23BotTick()同一套「每一輪tick檢查所有機器人」模式——
  // 機器人不分「候補淘汰者」或「排隊被挑戰的其他玩家」身分，只要正被捲入一場對決(busy=true)且
  // 還沒出拳，就透過rpsThrow隨機出拳；如果機器人本身是候補淘汰者、目前沒被捲入對決、也還沒跑完
  // 佇列，就主動呼叫challengeNext()挑戰佇列裡的下一位——不論下一位是真人還是另一台機器人。
  scheduleStreakBotTick() {
    setTimeout(() => {
      if (this.gameType !== "streak" || this.phase !== "playing" || !this.botSockets || !this.botSockets.size) return;
      try {
        this.runStreakBotTick();
      } catch (err) {
        console.error("[GameRoom] streak機器人行動時發生例外：", err);
      }
      this.scheduleStreakBotTick();
    }, 900 + Math.random() * 600);
  }

  runStreakBotTick() {
    for (const [botId, fakeWs] of this.botSockets.entries()) {
      const bot = this.players.get(botId);
      if (!bot) continue;
      if (bot.busy) {
        for (const [duelId, duel] of this.streakDuels.entries()) {
          const isCandidateSide = duel.candidateId === botId;
          const isOpponentSide = duel.opponentId === botId;
          if (!isCandidateSide && !isOpponentSide) continue;
          const alreadyThrew = isCandidateSide ? duel.candidateThrow !== null : duel.opponentThrow !== null;
          if (alreadyThrew) continue;
          const choice = RPS_CHOICES[Math.floor(Math.random() * RPS_CHOICES.length)];
          this.onMessage(fakeWs, { type: "rpsThrow", duelId, choice });
          break;
        }
        continue;
      }
      if (this.streakCandidateIds && this.streakCandidateIds.includes(botId) && !bot.finished) {
        this.onMessage(fakeWs, { type: "challengeNext" });
      }
    }
  }

  resolveStreakDuel(duelId) {
    const duel = this.streakDuels.get(duelId);
    if (!duel) return;
    const candidate = this.players.get(duel.candidateId);
    const opponent = this.players.get(duel.opponentId);

    if (duel.candidateThrow === duel.opponentThrow) {
      // tie — doesn't count as win or loss, redo the same matchup
      duel.candidateThrow = null;
      duel.opponentThrow = null;
      for (const [pws, psession] of this.sessions.entries()) {
        if (psession.id === duel.candidateId || psession.id === duel.opponentId) {
          this.send(pws, { type: "rpsTie", duelId });
        }
      }
      return;
    }

    const candidateWon = rpsBeats(duel.candidateThrow, duel.opponentThrow);
    this.streakDuels.delete(duelId);
    candidate.busy = false;
    opponent.busy = false;

    // 輸了不再讓挑戰立刻結束——候補淘汰者會繼續往下一位挑戰，「連勝數」改成看「歷史最高的一段連勝」，
    // 不是最後一刻手上的數字：贏了正常累加；輸了先把剛才那段連勝(如果比目前紀錄的最高值還高)存進
    // bestStreak，current streak歸零，然後繼續前進到下一位對手。佇列跑完(不管是贏完最後一位、還是
    // 輸給最後一位)才算真正結束，這時如果手上還握著一段沒被輸家歸零「結算」過的連勝，也要在這裡
    // 補做最後一次bestStreak更新，避免漏算「剛好贏完最後一位」這種正面收尾的情況
    if (candidateWon) {
      candidate.streak += 1;
      candidate.queueIndex += 1;
      if (candidate.queueIndex >= this.streakQueue.length) {
        candidate.bestStreak = Math.max(candidate.bestStreak, candidate.streak);
        candidate.finished = true;
      }
    } else {
      candidate.bestStreak = Math.max(candidate.bestStreak, candidate.streak);
      candidate.streak = 0;
      candidate.queueIndex += 1;
      if (candidate.queueIndex >= this.streakQueue.length) candidate.finished = true;
    }

    for (const [pws, psession] of this.sessions.entries()) {
      if (psession.id === duel.candidateId) {
        this.send(pws, {
          type: "streakDuelResult",
          duelId,
          role: "candidate",
          yourThrow: duel.candidateThrow,
          opponentThrow: duel.opponentThrow,
          youWon: candidateWon,
          streak: candidate.streak,
          bestStreak: candidate.bestStreak,
          finished: candidate.finished,
        });
      } else if (psession.id === duel.opponentId) {
        this.send(pws, {
          type: "streakDuelResult",
          duelId,
          role: "opponent",
          yourThrow: duel.opponentThrow,
          opponentThrow: duel.candidateThrow,
          youWon: !candidateWon,
          candidateName: candidate.name,
        });
      }
    }
    this.broadcast(this.publicState());
    this.checkStreakEnd();
  }

  checkStreakEnd() {
    if (this.gameType !== "streak" || this.phase !== "playing") return;
    const allFinished = this.streakCandidateIds.every((id) => {
      const p = this.players.get(id);
      return p && p.finished;
    });
    if (!allFinished) return;

    this.phase = "ended";
    // 比的是bestStreak(全程曾經達到過的最高連勝)，不是最後手上的streak——輸了不會讓挑戰立刻結束，
    // 所以「當下的streak」在queue跑完的那一刻可能剛好是0(最後一場輸了)，沒有意義
    const results = this.streakCandidateIds.map((id) => {
      const p = this.players.get(id);
      return { id, name: p.name, bestStreak: p.bestStreak };
    });
    results.sort((a, b) => b.bestStreak - a.bestStreak);
    const minStreak = Math.min(...results.map((r) => r.bestStreak));
    const eliminatedIds = results.filter((r) => r.bestStreak === minStreak).map((r) => r.id);
    this.broadcast({ type: "streakResult", results, eliminatedIds, isDraw: eliminatedIds.length > 1 });
    this.broadcast(this.publicState());
  }

  // ---------------- sword & shield (劍與盾) ----------------

  handleSwordShieldMessage(ws, session, msg, me) {
    if (msg.type === "startSwordShield" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      const ids = [...this.players.keys()];
      if (ids.length < 4) return;
      const shuffled = [...ids].sort(() => Math.random() - 0.5);
      const half = Math.floor(shuffled.length / 2);
      this.swTeams = { verita: shuffled.slice(0, half), falso: shuffled.slice(half) };

      for (const team of SW_TEAMS) {
        const teamIds = this.swTeams[team];
        const leaderId = teamIds[Math.floor(Math.random() * teamIds.length)];
        const shuffledPool = buildSwWeaponPool(teamIds.length).sort(() => Math.random() - 0.5);
        for (const id of teamIds) {
          const p = this.players.get(id);
          p.team = team;
          p.isLeader = id === leaderId;
          const dealt = [shuffledPool.pop(), shuffledPool.pop()];
          p.dealtWeapons = dealt;
          p.weapons = null;
          p.weaponsReady = false;
          p.alive = true;
          p.shieldCharges = dealt.filter((w) => w === "shield").length * 3;
        }
      }

      this.swRound = 1;
      this.swSubPhase = "weaponAssign";
      this.phase = "playing";
      this.swPendingAttack = null;
      this.swWinningTeam = null;
      this.swEliminationCandidateId = null;
      this.swDeathMatchOpponentId = null;
      this.swCurrentAttackerId = null;
      this.swAttackingTeam = SW_TEAMS[Math.floor(Math.random() * 2)];
      this.swNextTurnTeam = this.swAttackingTeam;
      this.swRoundQueue = { verita: [...this.swTeams.verita], falso: [...this.swTeams.falso] };

      for (const [pws, psession] of this.sessions.entries()) {
        const p = this.players.get(psession.id);
        if (p) {
          this.send(pws, { type: "yourSwordShieldRole", isLeader: p.isLeader, team: p.team, dealtWeapons: p.dealtWeapons });
        }
      }
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "assignWeaponSide" && this.swSubPhase === "weaponAssign" && !me.weaponsReady) {
      const left = msg.left;
      const right = msg.right;
      if (!me.dealtWeapons) return;
      const dealt = [...me.dealtWeapons].sort();
      const chosen = [left, right].sort();
      if (JSON.stringify(dealt) !== JSON.stringify(chosen)) return;
      me.weapons = { left, right };
      me.weaponsReady = true;
      this.broadcast(this.publicState());

      const allReady = [...this.players.values()].every((p) => p.weaponsReady);
      if (allReady) {
        this.swSubPhase = "combat";
        this.swAdvanceTurn();
        this.broadcast(this.publicState());
      }
      return;
    }

    if (msg.type === "declareAttack" && this.swSubPhase === "combat" && !this.swPendingAttack) {
      if (session.id !== this.swCurrentAttackerId) return;
      const target = this.players.get(msg.targetId);
      if (!target || !target.alive || target.team === me.team) return;
      if (msg.side !== "left" && msg.side !== "right") return;
      if (!SW_ATTACK_WEAPONS.includes(msg.claimedWeapon)) return;

      this.swPendingAttack = {
        attackerId: session.id,
        targetId: msg.targetId,
        side: msg.side,
        claimedWeapon: msg.claimedWeapon,
        defenderClaim: null,
        revealedAttackerWeapon: null,
        revealedDefenderHasShield: null,
      };
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "declareDefense" && this.swPendingAttack && this.swPendingAttack.defenderClaim === null) {
      if (session.id !== this.swPendingAttack.targetId) return;
      this.swPendingAttack.defenderClaim = !!msg.defend;
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "callSuspicion" && this.swPendingAttack && this.swPendingAttack.defenderClaim !== null) {
      const pending = this.swPendingAttack;
      if (pending.revealedAttackerWeapon !== null || pending.revealedDefenderHasShield !== null) return; // already resolved
      // nobody can suspect their own declaration — you already know the truth about it, so it carries
      // none of the real risk that makes suspicion meaningful. Only the other side or a bystander can call it.
      if (msg.target === "attacker" && session.id === pending.attackerId) return;
      if (msg.target === "defender" && session.id === pending.targetId) return;
      const attacker = this.players.get(pending.attackerId);
      const defender = this.players.get(pending.targetId);

      if (msg.target === "attacker") {
        const trueWeapon = attacker.weapons[pending.side];
        pending.revealedAttackerWeapon = trueWeapon;
        if (trueWeapon !== pending.claimedWeapon) {
          this.swKillPlayer(pending.attackerId);
        } else {
          this.swKillPlayer(session.id);
          if (!pending.defenderClaim) this.swKillPlayer(pending.targetId);
        }
      } else if (msg.target === "defender") {
        const hasShield = (defender.weapons.left === "shield" || defender.weapons.right === "shield") && defender.shieldCharges > 0;
        pending.revealedDefenderHasShield = hasShield;
        if (hasShield) {
          defender.shieldCharges -= 1;
          this.swKillPlayer(session.id);
        } else {
          this.swKillPlayer(pending.targetId);
        }
      } else {
        return;
      }

      this.broadcast({ type: "swSuspicionResult", pendingAttack: { ...pending } });
      this.swFinishAttack();
      return;
    }

    if (msg.type === "resolveNoSuspicion" && this.swPendingAttack && this.swPendingAttack.defenderClaim !== null) {
      if (!this.swPendingAttack.defenderClaim) {
        this.swKillPlayer(this.swPendingAttack.targetId);
      }
      this.swFinishAttack();
      return;
    }

    if (msg.type === "pickEliminationCandidate" && this.phase === "ended" && this.swWinningTeam && !this.swEliminationCandidateId) {
      if (me.team !== this.swWinningTeam) return;
      const losingTeam = this.swWinningTeam === "verita" ? "falso" : "verita";
      const target = this.players.get(msg.targetId);
      if (!target || target.team !== losingTeam) return;
      this.swEliminationCandidateId = msg.targetId;
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "pickDeathMatchOpponent" && this.phase === "ended" && this.swEliminationCandidateId && !this.swDeathMatchOpponentId) {
      if (session.id !== this.swEliminationCandidateId) return;
      const losingTeam = this.swWinningTeam === "verita" ? "falso" : "verita";
      const target = this.players.get(msg.targetId);
      if (!target || target.team !== losingTeam || msg.targetId === session.id) return;
      this.swDeathMatchOpponentId = msg.targetId;
      this.broadcast(this.publicState());
      return;
    }
  }

  // a duel needs two ids each with cards left>0 to skip, mirrors ones23 — here a "turn" just needs any alive
  // player left in the round queue; falls back to the other team if the team whose turn it is has nobody left
  // to attack this round yet (matches how the show handles uneven team sizes after a death).
  swAdvanceTurn() {
    let guard = 0;
    while (guard < 50) {
      guard++;
      const other = this.swNextTurnTeam === "verita" ? "falso" : "verita";
      let team = this.swNextTurnTeam;
      if (this.swRoundQueue[team].length === 0) team = other;
      if (this.swRoundQueue[team].length === 0) {
        this.swRound += 1;
        this.swAttackingTeam = this.swAttackingTeam === "verita" ? "falso" : "verita";
        this.swNextTurnTeam = this.swAttackingTeam;
        this.swRoundQueue.verita = this.swTeams.verita.filter((id) => this.players.get(id)?.alive);
        this.swRoundQueue.falso = this.swTeams.falso.filter((id) => this.players.get(id)?.alive);
        if (this.swRoundQueue.verita.length === 0 && this.swRoundQueue.falso.length === 0) {
          this.swCurrentAttackerId = null;
          return;
        }
        continue;
      }
      const id = this.swRoundQueue[team].shift();
      this.swNextTurnTeam = team === "verita" ? "falso" : "verita";
      const p = this.players.get(id);
      if (p && p.alive) {
        this.swCurrentAttackerId = id;
        return;
      }
      // was queued earlier this round but died since — skip and try the next one
    }
    this.swCurrentAttackerId = null;
  }

  swKillPlayer(id) {
    const p = this.players.get(id);
    if (!p || !p.alive) return;
    p.alive = false;
    if (p.isLeader) {
      this.swWinningTeam = p.team === "verita" ? "falso" : "verita";
    }
  }

  swFinishAttack() {
    this.swPendingAttack = null;
    if (this.swWinningTeam) {
      this.swEndGame();
      return;
    }
    this.swAdvanceTurn();
    this.broadcast(this.publicState());
  }

  swEndGame() {
    this.phase = "ended";
    this.swSubPhase = "reveal";
    this.broadcast({
      type: "swordShieldResult",
      winningTeam: this.swWinningTeam,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        team: p.team,
        isLeader: p.isLeader,
        weapons: p.weapons,
        alive: p.alive,
      })),
    });
    this.broadcast(this.publicState());
  }

  // ---------------- horse race (詐欺賽馬) ----------------

  handleHorseRaceMessage(ws, session, msg, me) {
    if (msg.type === "startHorseRace" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      const ids = [...this.players.keys()];
      if (ids.length < 3) return;

      const sim = simulateHorseRace();
      this.hrMovements = sim.movements;
      this.hrFinalRanking = sim.finalRanking;
      this.hrPositions = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0 };
      this.hrRoundLog = [];
      this.hrRound = 1;
      this.hrRoundPhase = "betting";
      this.phase = "playing";
      this.resetDeathMatchSelection();

      const clues = generateHorseClues(sim.finalRanking, ids.length);
      let i = 0;
      for (const [pws, psession] of this.sessions.entries()) {
        const p = this.players.get(psession.id);
        if (p) {
          p.availableChips = HR_STARTING_CHIPS;
          p.betsByHorse = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0 };
          p.betThisRound = {};
          p.locked = false;
          p.myClue = clues[i % clues.length];
          p.myExtraClues = [];
          i++;
          this.send(pws, { type: "yourHorseRaceClue", clue: p.myClue });
        }
      }
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "placeBet" && this.phase === "playing" && this.hrRoundPhase === "betting" && !me.locked) {
      const bets = msg.bets || {};
      let total = 0;
      for (const [horseStr, count] of Object.entries(bets)) {
        const horse = Number(horseStr);
        const c = Number(count);
        if (!Number.isInteger(c) || c < 0) return;
        if (horse < 1 || horse > HR_HORSES) return;
        if (c > 0 && this.hrPositions[horse] >= HR_TRACK_LENGTH) return; // can't bet on a horse that's already finished
        total += c;
      }
      if (total > HR_MAX_BET_PER_ROUND) return;
      if (total > me.availableChips) return;

      me.betThisRound = bets;
      me.locked = true;
      this.broadcast(this.publicState());

      const allLocked = [...this.players.values()].every((p) => p.locked);
      if (allLocked) this.resolveHorseRaceRound();
      return;
    }

    if (msg.type === "endPhaseEarly" && session.id === this.hostId && this.phase === "playing" && this.hrRoundPhase === "betting") {
      this.resolveHorseRaceRound();
      return;
    }

    if (msg.type === "buyHorseExtraClue" && this.phase === "playing") {
      if ((me.gems || 0) < HR_EXTRA_CLUE_PRICE) return;
      me.gems -= HR_EXTRA_CLUE_PRICE;
      const families = buildHorseClueFamilies(this.hrFinalRanking);
      const exclude = new Set([me.myClue, ...(me.myExtraClues || [])]);
      const clue = pickHorseClue(families, exclude);
      me.myExtraClues = [...(me.myExtraClues || []), clue];
      this.send(ws, { type: "yourHorseRaceExtraClue", clue, gemsLeft: me.gems });
      this.broadcast(this.publicState());
      return;
    }
  }

  resolveHorseRaceRound() {
    for (const p of this.players.values()) {
      for (const [horseStr, count] of Object.entries(p.betThisRound || {})) {
        const horse = Number(horseStr);
        const c = Number(count);
        if (c > 0) {
          p.availableChips -= c;
          p.betsByHorse[horse] = (p.betsByHorse[horse] || 0) + c;
        }
      }
      p.betThisRound = {};
      p.locked = false;
    }

    const roundIndex = this.hrRound - 1;
    const movement = this.hrMovements[roundIndex] || {};
    for (let h = 1; h <= HR_HORSES; h++) {
      this.hrPositions[h] = Math.min(HR_TRACK_LENGTH, (this.hrPositions[h] || 0) + (movement[h] || 0));
    }
    this.hrRoundLog.push({ round: this.hrRound, movements: { ...movement }, positionsAfter: { ...this.hrPositions } });
    this.broadcast({ type: "horseRaceRoundReveal", round: this.hrRound, movements: { ...movement }, positions: { ...this.hrPositions } });

    if (this.hrRound >= HR_TOTAL_ROUNDS) {
      this.finishHorseRace();
    } else {
      this.hrRound += 1;
      this.hrRoundPhase = "betting";
      this.broadcast(this.publicState());
    }
  }

  finishHorseRace() {
    this.phase = "ended";
    this.hrRoundPhase = "revealed";

    const rank1Horse = this.hrFinalRanking[0];
    const rank2Horse = this.hrFinalRanking[1];
    let totalPool = 0;
    for (const p of this.players.values()) {
      for (let h = 1; h <= HR_HORSES; h++) totalPool += p.betsByHorse[h] || 0;
    }
    let totalOnRank1 = 0;
    let totalOnRank2 = 0;
    for (const p of this.players.values()) {
      totalOnRank1 += p.betsByHorse[rank1Horse] || 0;
      totalOnRank2 += p.betsByHorse[rank2Horse] || 0;
    }
    const odds1 = totalOnRank1 > 0 ? totalPool / 2 / totalOnRank1 : 0;
    const odds2 = totalOnRank2 > 0 ? totalPool / 2 / totalOnRank2 : 0;

    const results = [];
    for (const [id, p] of this.players.entries()) {
      const payout1 = Math.floor((p.betsByHorse[rank1Horse] || 0) * odds1);
      const payout2 = Math.floor((p.betsByHorse[rank2Horse] || 0) * odds2);
      const finalChips = payout1 + payout2; // unspent chips + bets on non-placing horses are forfeited
      results.push({ id, name: p.name, finalChips, betsByHorse: { ...p.betsByHorse } });
    }
    results.sort((a, b) => b.finalChips - a.finalChips);
    this.computeDeathMatchSelection(results.map((r) => ({ id: r.id, name: r.name, score: r.finalChips })));

    this.broadcast({
      type: "horseRaceResult",
      finalRanking: this.hrFinalRanking,
      finalPositions: this.hrPositions,
      totalPool,
      odds1,
      odds2,
      results,
    });
    this.broadcast(this.publicState());
  }

  // ---------------- confined scamming horse race (監禁詐欺賽馬) ----------------
  // 賽道/馬匹/籌碼/下注驗證/派彩公式跟詐欺賽馬完全共用(HR_*常數+simulateHorseRace)，這裡只處理
  // 這款額外多出來的：開局隨機配對成隊(2人1隊，共用1張基本線索)、可花寶石購買的線索市場(全場共用
  // 遞增計價器)、每3輪自動公開1張線索。下注本身仍然是每人各自獨立算，不合併成隊伍籌碼池。

  handleConfinedHorseRaceMessage(ws, session, msg, me) {
    if (msg.type === "startConfinedHorseRace" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      const ids = [...this.players.keys()];
      if (ids.length < 4 || ids.length % 2 !== 0) return; // 2人1隊，至少2隊

      const shuffled = [...ids].sort(() => Math.random() - 0.5);
      const teams = [];
      for (let i = 0; i < shuffled.length; i += 2) teams.push([shuffled[i], shuffled[i + 1]]);
      this.chrTeams = teams;

      const sim = simulateHorseRace();
      this.chrMovements = sim.movements;
      this.chrFinalRanking = sim.finalRanking;
      this.chrPositions = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0 };
      this.chrRoundLog = [];
      this.chrRound = 1;
      this.chrRoundPhase = "betting";
      this.phase = "playing";
      this.resetDeathMatchSelection();

      // 每隊1張基本線索 + 3張市場線索(A/B/C) + 3張依序公開的線索，全部從同一批候選線索裡各自不重複抽出
      const clues = generateHorseClues(sim.finalRanking, teams.length + CHR_MARKET_KEYS.length + 3);
      this.chrBasicClues = {};
      teams.forEach((_, i) => (this.chrBasicClues[i] = clues[i]));
      this.chrMarketClues = {};
      CHR_MARKET_KEYS.forEach((key, i) => (this.chrMarketClues[key] = clues[teams.length + i]));
      this.chrMarketPurchasedBy = { A: [], B: [], C: [] };
      this.chrMarketPurchaseCount = 0;
      this.chrPublicCluePool = clues.slice(teams.length + CHR_MARKET_KEYS.length, teams.length + CHR_MARKET_KEYS.length + 3);
      this.chrPublicClues = [];

      for (const [pws, psession] of this.sessions.entries()) {
        const p = this.players.get(psession.id);
        if (!p) continue;
        const teamIndex = teams.findIndex((pair) => pair.includes(psession.id));
        p.chrTeamIndex = teamIndex;
        p.availableChips = HR_STARTING_CHIPS;
        p.betsByHorse = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0 };
        p.betThisRound = {};
        p.locked = false;
        const teammateId = teams[teamIndex].find((id) => id !== psession.id);
        this.send(pws, {
          type: "yourConfinedHorseRaceClue",
          clue: this.chrBasicClues[teamIndex],
          teammateId,
          teammateName: this.players.get(teammateId)?.name || "?",
        });
      }
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "buyClue" && this.phase === "playing") {
      const key = msg.key;
      if (!CHR_MARKET_KEYS.includes(key)) return;
      const teamIndex = me.chrTeamIndex;
      if (teamIndex === null || teamIndex === undefined) return;
      if (this.chrMarketPurchasedBy[key].includes(teamIndex)) return; // 這隊已經買過這張了，不重複扣款
      const price = CHR_MARKET_BASE_PRICE + this.chrMarketPurchaseCount;
      if ((me.gems || 0) < price) return;

      me.gems -= price;
      this.chrMarketPurchaseCount += 1;
      this.chrMarketPurchasedBy[key].push(teamIndex);

      const clueText = this.chrMarketClues[key];
      for (const teammateId of this.chrTeams[teamIndex]) {
        const teammateWs = [...this.sessions.entries()].find(([, s]) => s.id === teammateId)?.[0];
        if (teammateWs) this.send(teammateWs, { type: "confinedHorseRaceClueBought", key, clue: clueText, price, buyerName: me.name });
      }
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "placeBet" && this.phase === "playing" && this.chrRoundPhase === "betting" && !me.locked) {
      const bets = msg.bets || {};
      let total = 0;
      for (const [horseStr, count] of Object.entries(bets)) {
        const horse = Number(horseStr);
        const c = Number(count);
        if (!Number.isInteger(c) || c < 0) return;
        if (horse < 1 || horse > HR_HORSES) return;
        if (c > 0 && this.chrPositions[horse] >= HR_TRACK_LENGTH) return;
        total += c;
      }
      if (total > HR_MAX_BET_PER_ROUND) return;
      if (total > me.availableChips) return;

      me.betThisRound = bets;
      me.locked = true;
      this.broadcast(this.publicState());

      const allLocked = [...this.players.values()].every((p) => p.locked);
      if (allLocked) this.resolveConfinedHorseRaceRound();
      return;
    }

    if (msg.type === "endPhaseEarly" && session.id === this.hostId && this.phase === "playing" && this.chrRoundPhase === "betting") {
      this.resolveConfinedHorseRaceRound();
      return;
    }
  }

  resolveConfinedHorseRaceRound() {
    for (const p of this.players.values()) {
      for (const [horseStr, count] of Object.entries(p.betThisRound || {})) {
        const horse = Number(horseStr);
        const c = Number(count);
        if (c > 0) {
          p.availableChips -= c;
          p.betsByHorse[horse] = (p.betsByHorse[horse] || 0) + c;
        }
      }
      p.betThisRound = {};
      p.locked = false;
    }

    const roundIndex = this.chrRound - 1;
    const movement = this.chrMovements[roundIndex] || {};
    for (let h = 1; h <= HR_HORSES; h++) {
      this.chrPositions[h] = Math.min(HR_TRACK_LENGTH, (this.chrPositions[h] || 0) + (movement[h] || 0));
    }
    this.chrRoundLog.push({ round: this.chrRound, movements: { ...movement }, positionsAfter: { ...this.chrPositions } });

    // 每3輪(3/6/9)自動公開一張預先準備好的線索給所有人，跟市場線索/基本線索用同一批候選池抽出、彼此不重複
    let revealedPublicClue = null;
    if (CHR_PUBLIC_CLUE_ROUNDS.includes(this.chrRound)) {
      const nextIndex = this.chrPublicClues.length;
      if (nextIndex < this.chrPublicCluePool.length) {
        revealedPublicClue = this.chrPublicCluePool[nextIndex];
        this.chrPublicClues.push(revealedPublicClue);
      }
    }

    this.broadcast({
      type: "confinedHorseRaceRoundReveal",
      round: this.chrRound,
      movements: { ...movement },
      positions: { ...this.chrPositions },
      publicClue: revealedPublicClue,
    });

    if (this.chrRound >= HR_TOTAL_ROUNDS) {
      this.finishConfinedHorseRace();
    } else {
      this.chrRound += 1;
      this.chrRoundPhase = "betting";
      this.broadcast(this.publicState());
    }
  }

  finishConfinedHorseRace() {
    this.phase = "ended";
    this.chrRoundPhase = "revealed";

    const rank1Horse = this.chrFinalRanking[0];
    const rank2Horse = this.chrFinalRanking[1];
    let totalPool = 0;
    for (const p of this.players.values()) {
      for (let h = 1; h <= HR_HORSES; h++) totalPool += p.betsByHorse[h] || 0;
    }
    let totalOnRank1 = 0;
    let totalOnRank2 = 0;
    for (const p of this.players.values()) {
      totalOnRank1 += p.betsByHorse[rank1Horse] || 0;
      totalOnRank2 += p.betsByHorse[rank2Horse] || 0;
    }
    const odds1 = totalOnRank1 > 0 ? totalPool / 2 / totalOnRank1 : 0;
    const odds2 = totalOnRank2 > 0 ? totalPool / 2 / totalOnRank2 : 0;

    const results = [];
    for (const [id, p] of this.players.entries()) {
      const payout1 = Math.floor((p.betsByHorse[rank1Horse] || 0) * odds1);
      const payout2 = Math.floor((p.betsByHorse[rank2Horse] || 0) * odds2);
      const finalChips = payout1 + payout2;
      results.push({ id, name: p.name, finalChips, teamIndex: p.chrTeamIndex, betsByHorse: { ...p.betsByHorse } });
    }
    results.sort((a, b) => b.finalChips - a.finalChips);
    // 免死金牌/候補淘汰者比照跨遊戲通用規則，用「每人最終籌碼」排名——候補淘汰者跟隊友(guest)在數位版
    // 一視同仁排名，沒有節目原版「隊友的證明會轉讓給候補淘汰者」那層額外機制(數位版簡化，見規則文件說明)
    this.computeDeathMatchSelection(results.map((r) => ({ id: r.id, name: r.name, score: r.finalChips })));

    this.broadcast({
      type: "confinedHorseRaceResult",
      finalRanking: this.chrFinalRanking,
      finalPositions: this.chrPositions,
      totalPool,
      odds1,
      odds2,
      results,
      teams: this.chrTeams.map((pair, i) => ({ index: i, memberIds: pair, memberNames: pair.map((id) => this.players.get(id)?.name || "?") })),
    });
    this.broadcast(this.publicState());
  }

  // ---------------- catch the thief (抓住小偷) ----------------

  handleThiefMessage(ws, session, msg, me) {
    if (msg.type === "startThief" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      const ids = [...this.players.keys()];
      if (ids.length < 4) return;

      const { big, small } = splitThiefVillages(ids);
      this.thiefBigVillage = big;
      this.thiefSmallVillage = small;
      const thiefId = ids[Math.floor(Math.random() * ids.length)];
      for (const id of ids) {
        const p = this.players.get(id);
        p.village = big.includes(id) ? "big" : "small";
        p.isThief = id === thiefId;
        p.gold = id === thiefId ? 0 : THIEF_STARTING_GOLD;
        p.votedFor = null;
      }
      this.thiefRound = 1;
      this.thiefSubPhase = "voting";
      this.thiefExiledBig = null;
      this.thiefExiledSmall = null;
      this.thiefWealthRevealLog = [];
      this.thiefResult = null;
      this.phase = "playing";

      for (const [pws, psession] of this.sessions.entries()) {
        const p = this.players.get(psession.id);
        if (p) {
          this.send(pws, { type: "yourThiefRole", isThief: p.isThief, village: p.village });
          this.send(pws, { type: "yourThiefGold", gold: p.gold });
        }
      }
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "castExileVote" && this.phase === "playing" && this.thiefSubPhase === "voting" && me.votedFor === null) {
      const myVillageIds = me.village === "big" ? this.thiefBigVillage : this.thiefSmallVillage;
      if (!myVillageIds.includes(msg.targetId)) return;
      me.votedFor = msg.targetId;

      const allBigVoted = this.thiefBigVillage.every((id) => this.players.get(id)?.votedFor !== null);
      const allSmallVoted = this.thiefSmallVillage.every((id) => this.players.get(id)?.votedFor !== null);
      if (allBigVoted && !this.thiefExiledBig) this.resolveThiefVillageExile("big");
      if (allSmallVoted && !this.thiefExiledSmall) this.resolveThiefVillageExile("small");

      this.broadcast(this.publicState());
      if (this.thiefExiledBig && this.thiefExiledSmall) this.resolveThiefNightAndMorning();
      return;
    }

    if (msg.type === "endPhaseEarly" && session.id === this.hostId && this.phase === "playing" && this.thiefSubPhase === "voting") {
      if (!this.thiefExiledBig) this.resolveThiefVillageExile("big");
      if (!this.thiefExiledSmall) this.resolveThiefVillageExile("small");
      this.broadcast(this.publicState());
      this.resolveThiefNightAndMorning();
      return;
    }

    if (msg.type === "chooseThiefTieLoser" && this.phase === "ended") {
      this.chooseThiefTieLoser(session, msg);
      return;
    }
  }

  resolveThiefVillageExile(villageKey) {
    const villageIds = villageKey === "big" ? this.thiefBigVillage : this.thiefSmallVillage;
    const tally = {};
    for (const id of villageIds) {
      const p = this.players.get(id);
      if (p && p.votedFor) tally[p.votedFor] = (tally[p.votedFor] || 0) + 1;
    }
    const counts = Object.entries(tally);
    let exiledId;
    if (counts.length === 0) {
      exiledId = villageIds[Math.floor(Math.random() * villageIds.length)];
    } else {
      const maxCount = Math.max(...counts.map(([, c]) => c));
      const topChoices = counts.filter(([, c]) => c === maxCount).map(([pid]) => pid);
      exiledId = topChoices[Math.floor(Math.random() * topChoices.length)];
    }
    const result = { id: exiledId, name: this.players.get(exiledId)?.name || "?", tally };
    if (villageKey === "big") this.thiefExiledBig = result;
    else this.thiefExiledSmall = result;
  }

  resolveThiefNightAndMorning() {
    // dedicated timed-reveal broadcast — without this, the exile result and the next round's state would
    // arrive back-to-back in the same tick with no real gap, so a human would never actually see the reveal
    this.broadcast({
      type: "thiefExileReveal",
      round: this.thiefRound,
      exiledBig: this.thiefExiledBig,
      exiledSmall: this.thiefExiledSmall,
    });

    const bigExileId = this.thiefExiledBig.id;
    const smallExileId = this.thiefExiledSmall.id;
    const thiefEntry = [...this.players.entries()].find(([, p]) => p.isThief);
    const thiefId = thiefEntry ? thiefEntry[0] : null;
    const thief = thiefId ? this.players.get(thiefId) : null;
    const thiefIsExiled = thiefId === bigExileId || thiefId === smallExileId;

    if (thief && !thiefIsExiled) {
      const thiefVillageIds = thief.village === "big" ? this.thiefBigVillage : this.thiefSmallVillage;
      const exiledFromThatVillage = thief.village === "big" ? bigExileId : smallExileId;
      for (const id of thiefVillageIds) {
        if (id === exiledFromThatVillage || id === thiefId) continue;
        const p = this.players.get(id);
        if (p) p.gold = Math.max(0, p.gold - 1);
      }
    }

    // morning: exiles swap villages (population size stays constant on both sides)
    this.thiefBigVillage = this.thiefBigVillage.filter((id) => id !== bigExileId);
    this.thiefSmallVillage = this.thiefSmallVillage.filter((id) => id !== smallExileId);
    this.thiefBigVillage.push(smallExileId);
    this.thiefSmallVillage.push(bigExileId);
    const bigExilePlayer = this.players.get(bigExileId);
    const smallExilePlayer = this.players.get(smallExileId);
    if (bigExilePlayer) bigExilePlayer.village = "small";
    if (smallExilePlayer) smallExilePlayer.village = "big";

    for (const [pws, psession] of this.sessions.entries()) {
      const p = this.players.get(psession.id);
      if (p) this.send(pws, { type: "yourThiefGold", gold: p.gold });
    }

    if (this.thiefRound % 2 === 0) {
      const amounts = [...this.players.values()].map((p) => p.gold).sort(() => Math.random() - 0.5);
      this.thiefWealthRevealLog.push({ round: this.thiefRound, amounts });
    }

    this.thiefExiledBig = null;
    this.thiefExiledSmall = null;
    for (const p of this.players.values()) p.votedFor = null;

    if (this.thiefRound >= THIEF_TOTAL_ROUNDS) {
      this.finishThief();
    } else {
      this.thiefRound += 1;
      this.thiefSubPhase = "voting";
      this.broadcast(this.publicState());
    }
  }

  finishThief() {
    this.phase = "ended";
    const thiefEntry = [...this.players.entries()].find(([, p]) => p.isThief);
    const thiefId = thiefEntry[0];
    const thief = thiefEntry[1];
    const losingVillageKey = thief.village;
    const winningVillageKey = losingVillageKey === "big" ? "small" : "big";
    const losingVillageIds = losingVillageKey === "big" ? this.thiefBigVillage : this.thiefSmallVillage;
    const winningVillageIds = winningVillageKey === "big" ? this.thiefBigVillage : this.thiefSmallVillage;
    const losingVillagers = losingVillageIds.filter((id) => id !== thiefId);

    // 敬陪末座(輸家村金幣最少者)如果打平，不再直接取陣列裡第一個遇到的人——改成留給冠軍指定，
    // 見chooseThiefTieLoser
    let villagerCandidate = null;
    let villagerCandidateTieIds = [];
    if (losingVillagers.length > 0) {
      const minGold = Math.min(...losingVillagers.map((id) => this.players.get(id).gold));
      const tied = losingVillagers.filter((id) => this.players.get(id).gold === minGold);
      if (tied.length > 1) villagerCandidateTieIds = tied;
      else villagerCandidate = tied[0];
    }
    let villagerWinner = null;
    for (const id of winningVillageIds) {
      const p = this.players.get(id);
      if (!villagerWinner || p.gold > this.players.get(villagerWinner).gold) villagerWinner = id;
    }

    const maxGoldOverall = Math.max(...[...this.players.values()].map((p) => p.gold));
    const thiefIsTopGold = thief.gold === maxGoldOverall;

    const winnerIds = (thiefIsTopGold ? [villagerWinner, thiefId] : [villagerWinner]).filter(Boolean);
    const eliminationIds = (thiefIsTopGold ? [villagerCandidate] : [villagerCandidate, thiefId]).filter(Boolean);

    const results = [...this.players.entries()]
      .map(([id, p]) => ({ id, name: p.name, village: p.village, isThief: p.isThief, gold: p.gold }))
      .sort((a, b) => b.gold - a.gold);

    this.thiefResult = {
      losingVillage: losingVillageKey,
      winningVillage: winningVillageKey,
      winnerIds,
      eliminationIds,
      tieCandidateIds: villagerCandidateTieIds,
      tieResolved: villagerCandidateTieIds.length === 0, // 沒有打平就視為已解決，不會卡在等待畫面
      thiefIsTopGold,
      results,
    };
    this.broadcast({ type: "thiefResult", ...this.thiefResult });
    this.broadcast(this.publicState());
  }

  // 輸家村金幣最少者打平時，由冠軍(thiefResult.winnerIds任何一位)指定tieCandidateIds裡的哪一位是
  // 真正的候補淘汰者，補進最終eliminationIds(小偷本人如果也在eliminationIds裡(thiefIsTopGold===
  // false)維持不動，只補上輸家村那一位)
  chooseThiefTieLoser(session, msg) {
    if (!this.thiefResult || this.thiefResult.tieResolved) return;
    if (!this.thiefResult.winnerIds.includes(session.id)) return;
    const targetId = msg.targetId;
    if (!targetId || !this.thiefResult.tieCandidateIds.includes(targetId)) return;
    this.thiefResult.eliminationIds = this.thiefResult.thiefIsTopGold
      ? [targetId]
      : [targetId, [...this.players.keys()].find((id) => this.players.get(id).isThief)];
    this.thiefResult.tieResolved = true;
    this.broadcast({ type: "thiefResult", ...this.thiefResult });
  }

  // ---------------- open, pass (公開，跳過) ----------------

  handleOpenPassMessage(ws, session, msg, me) {
    if (msg.type === "startOpenPass" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      const ids = [...this.players.keys()];
      if (ids.length < 2) return;

      this.oppSubPhase = "buying";
      this.phase = "playing";
      this.resetDeathMatchSelection();
      for (const p of this.players.values()) {
        p.oppPoints = OPP_STARTING_POINTS;
        p.oppOwnedTiers = [];
        p.oppReady = false;
        p.oppQueue = [];
        p.oppQueueIndex = 0;
        p.oppFormula = [];
        p.oppPendingCard = null;
        p.oppPassesLeft = OPP_PASS_BUDGET;
        p.oppDone = false;
        p.oppResultValue = null;
      }
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "buyPack" && this.phase === "playing" && this.oppSubPhase === "buying" && !me.oppReady) {
      const tier = Number(msg.tier);
      if (![1, 2, 3].includes(tier)) return;
      if (me.oppOwnedTiers.includes(tier)) return;
      const cost = OPP_TIER_COST[tier];
      if (me.oppPoints < cost) return;
      me.oppPoints -= cost;
      me.oppOwnedTiers.push(tier);
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "readyToReveal" && this.phase === "playing" && this.oppSubPhase === "buying" && !me.oppReady) {
      me.oppReady = true;
      this.broadcast(this.publicState());
      const allReady = [...this.players.values()].every((p) => p.oppReady);
      if (allReady) this.startOppRevealPhase();
      return;
    }

    if (msg.type === "endPhaseEarly" && session.id === this.hostId && this.phase === "playing" && this.oppSubPhase === "buying") {
      for (const p of this.players.values()) p.oppReady = true;
      this.startOppRevealPhase();
      return;
    }

    if (msg.type === "endPhaseEarly" && session.id === this.hostId && this.phase === "playing" && this.oppSubPhase === "revealing") {
      for (const id of this.players.keys()) {
        const p = this.players.get(id);
        if (p && !p.oppDone) this.forceFinishOppPlayer(id);
      }
      return;
    }

    if (msg.type === "oppDecision" && this.phase === "playing" && this.oppSubPhase === "revealing" && me.oppPendingCard) {
      const action = msg.action === "pass" ? "pass" : "open";
      this.advanceOppPlayer(session.id, action);
      return;
    }
  }

  startOppRevealPhase() {
    this.oppSubPhase = "revealing";
    for (const p of this.players.values()) {
      p.oppQueue = shuffleOppPool(buildOppPool(p.oppOwnedTiers));
      p.oppQueueIndex = 0;
      p.oppFormula = [];
      p.oppPendingCard = null;
      p.oppPassesLeft = OPP_PASS_BUDGET;
      p.oppDone = false;
      p.oppResultValue = null;
    }
    this.broadcast(this.publicState());
    for (const id of this.players.keys()) this.serveNextOppCard(id);
  }

  serveNextOppCard(playerId) {
    const player = this.players.get(playerId);
    if (!player) return;
    if (player.oppFormula.length >= OPP_FORMULA_LENGTH) {
      this.finalizeOppPlayer(playerId);
      return;
    }
    const neededType = oppNextNeededType(player.oppFormula);
    while (player.oppQueueIndex < player.oppQueue.length) {
      const card = player.oppQueue[player.oppQueueIndex];
      player.oppQueueIndex++;
      if (card.type === neededType) {
        player.oppPendingCard = card;
        this.sendToPlayer(playerId, {
          type: "yourOppNextCard",
          card,
          formulaLength: player.oppFormula.length,
          passesLeft: player.oppPassesLeft,
        });
        return;
      }
      // wrong-type card for the slot currently needed — silently discarded, doesn't consume pass budget
      // (this abstracts away the original show's "same-type cards collapse to the leftmost one" board rule)
    }
    // queue exhausted before the formula filled — shouldn't normally happen given pool sizing, but pad defensively
    while (player.oppFormula.length < OPP_FORMULA_LENGTH) {
      const t = oppNextNeededType(player.oppFormula);
      player.oppFormula.push(t === "number" ? { type: "number", value: 0 } : { type: "operator", value: "+" });
    }
    this.finalizeOppPlayer(playerId);
  }

  advanceOppPlayer(playerId, action) {
    const player = this.players.get(playerId);
    if (!player || !player.oppPendingCard) return;
    const card = player.oppPendingCard;
    player.oppPendingCard = null;
    if (action === "pass" && player.oppPassesLeft > 0) {
      player.oppPassesLeft -= 1;
    } else {
      player.oppFormula.push(card);
    }
    if (player.oppFormula.length >= OPP_FORMULA_LENGTH) {
      this.finalizeOppPlayer(playerId);
    } else {
      this.serveNextOppCard(playerId);
    }
  }

  forceFinishOppPlayer(playerId) {
    const player = this.players.get(playerId);
    if (!player) return;
    if (player.oppPendingCard) {
      player.oppFormula.push(player.oppPendingCard);
      player.oppPendingCard = null;
    }
    while (player.oppFormula.length < OPP_FORMULA_LENGTH) {
      const neededType = oppNextNeededType(player.oppFormula);
      let found = null;
      while (player.oppQueueIndex < player.oppQueue.length) {
        const card = player.oppQueue[player.oppQueueIndex];
        player.oppQueueIndex++;
        if (card.type === neededType) {
          found = card;
          break;
        }
      }
      player.oppFormula.push(found || (neededType === "number" ? { type: "number", value: 0 } : { type: "operator", value: "+" }));
    }
    this.finalizeOppPlayer(playerId);
  }

  finalizeOppPlayer(playerId) {
    const player = this.players.get(playerId);
    if (!player) return;
    player.oppDone = true;
    player.oppResultValue = evalOppFormula(player.oppFormula);
    this.broadcast(this.publicState());
    const allDone = [...this.players.values()].every((p) => p.oppDone);
    if (allDone) this.finishOpenPass();
  }

  finishOpenPass() {
    this.phase = "ended";
    const results = [...this.players.entries()]
      .map(([id, p]) => ({ id, name: p.name, formula: p.oppFormula, resultValue: p.oppResultValue, ownedTiers: p.oppOwnedTiers }))
      .sort((a, b) => b.resultValue - a.resultValue);
    this.computeDeathMatchSelection(results.map((r) => ({ id: r.id, name: r.name, score: r.resultValue })));
    this.broadcast({ type: "openPassResult", results });
    this.broadcast(this.publicState());
  }

  // ---------------- bean's dilemma (豆子的兩難) ----------------

  handleBeanDilemmaMessage(ws, session, msg, me) {
    if (msg.type === "startBeanDilemma" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      const ids = [...this.players.keys()];
      if (ids.length < 2) return;

      const { red, white } = splitBeanTeams(ids);
      this.bdRedIds = red;
      this.bdWhiteIds = white;
      this.bdRedWins = 0;
      this.bdWhiteWins = 0;
      this.bdRoundLog = [];
      this.bdResult = null;
      this.bdRound = 1;
      this.bdRoundPhase = "contributing";
      this.phase = "playing";

      for (const id of ids) {
        const p = this.players.get(id);
        p.team = red.includes(id) ? "red" : "white";
        p.beansLeft = BD_STARTING_BEANS;
        p.contributedThisRound = null;
        p.locked = false;
      }
      for (const [pws, psession] of this.sessions.entries()) {
        const p = this.players.get(psession.id);
        if (p) this.send(pws, { type: "yourBeanTeam", team: p.team, beansLeft: p.beansLeft });
      }
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "contributeBeans" && this.phase === "playing" && this.bdRoundPhase === "contributing" && !me.locked) {
      const amount = Number(msg.amount);
      if (!Number.isInteger(amount) || amount < 0 || amount > me.beansLeft) return;
      me.contributedThisRound = amount;
      me.locked = true;
      this.broadcast(this.publicState());
      const allLocked = [...this.players.values()].every((p) => p.locked);
      if (allLocked) this.resolveBeanRound();
      return;
    }

    if (msg.type === "endPhaseEarly" && session.id === this.hostId && this.phase === "playing" && this.bdRoundPhase === "contributing") {
      for (const p of this.players.values()) {
        if (!p.locked) {
          p.contributedThisRound = 0;
          p.locked = true;
        }
      }
      this.resolveBeanRound();
      return;
    }
  }

  resolveBeanRound() {
    let redTotal = 0;
    let whiteTotal = 0;
    for (const id of this.bdRedIds) redTotal += this.players.get(id)?.contributedThisRound || 0;
    for (const id of this.bdWhiteIds) whiteTotal += this.players.get(id)?.contributedThisRound || 0;

    for (const p of this.players.values()) {
      p.beansLeft -= p.contributedThisRound || 0;
      p.contributedThisRound = null;
      p.locked = false;
    }

    let winner = "tie";
    if (redTotal > whiteTotal) {
      winner = "red";
      this.bdRedWins += 1;
    } else if (whiteTotal > redTotal) {
      winner = "white";
      this.bdWhiteWins += 1;
    }
    this.bdRoundLog.push({ round: this.bdRound, redTotal, whiteTotal, winner });

    for (const [pws, psession] of this.sessions.entries()) {
      const p = this.players.get(psession.id);
      if (p) this.send(pws, { type: "yourBeanTeam", team: p.team, beansLeft: p.beansLeft });
    }
    this.broadcast({ type: "beanRoundReveal", round: this.bdRound, redTotal, whiteTotal, winner });

    if (this.bdRedWins >= BD_WIN_ROUNDS_NEEDED || this.bdWhiteWins >= BD_WIN_ROUNDS_NEEDED || this.bdRound >= BD_TOTAL_ROUNDS) {
      this.finishBeanDilemma();
    } else {
      this.bdRound += 1;
      this.bdRoundPhase = "contributing";
      this.broadcast(this.publicState());
    }
  }

  finishBeanDilemma() {
    this.phase = "ended";
    let matchWinner = "tie";
    if (this.bdRedWins > this.bdWhiteWins) matchWinner = "red";
    else if (this.bdWhiteWins > this.bdRedWins) matchWinner = "white";

    let winnerIds = [];
    let eliminationIds = [];
    if (matchWinner !== "tie") {
      const losingTeam = matchWinner === "red" ? "white" : "red";
      const winningIds = matchWinner === "red" ? this.bdRedIds : this.bdWhiteIds;
      const losingIds = losingTeam === "red" ? this.bdRedIds : this.bdWhiteIds;
      let maxBeans = -1;
      for (const id of winningIds) {
        const p = this.players.get(id);
        if (p.beansLeft > maxBeans) maxBeans = p.beansLeft;
      }
      winnerIds = winningIds.filter((id) => this.players.get(id).beansLeft === maxBeans);
      let minBeans = Infinity;
      for (const id of losingIds) {
        const p = this.players.get(id);
        if (p.beansLeft < minBeans) minBeans = p.beansLeft;
      }
      eliminationIds = losingIds.filter((id) => this.players.get(id).beansLeft === minBeans);
    }

    const results = [...this.players.entries()]
      .map(([id, p]) => ({ id, name: p.name, team: p.team, beansLeft: p.beansLeft }))
      .sort((a, b) => b.beansLeft - a.beansLeft);

    this.bdResult = { matchWinner, redWins: this.bdRedWins, whiteWins: this.bdWhiteWins, winnerIds, eliminationIds, results };
    this.broadcast({ type: "beanDilemmaResult", ...this.bdResult });
    this.broadcast(this.publicState());
  }

  // ---------------- formula auction (算式拍賣) ----------------

  handleFormulaAuctionMessage(ws, session, msg, me) {
    if (msg.type === "startFormulaAuction" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      const ids = [...this.players.keys()];
      if (ids.length < 2) return;

      this.faLots = buildFormulaAuctionLots();
      this.faLotIndex = 0;
      this.faResult = null;
      for (const p of this.players.values()) {
        p.cubesLeft = [...FA_STARTING_CUBES];
        p.wonTiles = [];
        p.submittedFormula = null;
        p.submittedValue = null;
      }
      this.phase = "playing";
      this.startNextFormulaLot();
      return;
    }

    if (msg.type === "placeBid" && this.phase === "playing" && this.faCurrentLot && !this.faVoided) {
      const cubeValue = Number(msg.cubeValue);
      if (!me.cubesLeft.includes(cubeValue)) return;
      const currentHigh = this.faCurrentHighBid ? this.faCurrentHighBid.cubeValue : 0;
      if (cubeValue < currentHigh) return;

      me.cubesLeft = me.cubesLeft.filter((c) => c !== cubeValue);

      if (this.faCurrentHighBid && cubeValue === currentHigh) {
        // tie-bid instantly voids the lot — both cubes are already spent, nobody wins the tile
        this.faVoided = true;
        this.faCurrentHighBid = null;
        this.broadcast({ type: "faLotVoided", lotIndex: this.faLotIndex });
        this.broadcast(this.publicState());
        if (this.faLotTimer) clearTimeout(this.faLotTimer);
        this.faLotTimer = setTimeout(() => this.resolveFormulaLot(), 1500);
        return;
      }

      this.faCurrentHighBid = { playerId: session.id, playerName: me.name, cubeValue };
      // 只要有人出價就重新倒數(不是固定倒數到底)，鼓勵大家搶到最後一刻才出手
      if (this.faLotTimer) clearTimeout(this.faLotTimer);
      this.faLotEndsAt = Date.now() + FA_LOT_SECONDS * 1000;
      this.faLotTimer = setTimeout(() => this.resolveFormulaLot(), FA_LOT_SECONDS * 1000 + 100);
      this.broadcast(this.publicState());
      this.broadcast({ type: "faNewBid", playerId: session.id, playerName: me.name, cubeValue });
      return;
    }

    if (msg.type === "endPhaseEarly" && session.id === this.hostId && this.phase === "playing" && this.faCurrentLot) {
      if (this.faLotTimer) clearTimeout(this.faLotTimer);
      this.resolveFormulaLot();
      return;
    }

    // 玩家自由排列手上贏到的牌、按送出才正式登記：msg.tileIndices是wonTiles裡的索引順序(頭尾都是
    // 數字、數字符號交錯)。可以隨時重新排列、重新送出(用最新一次送出的算式蓋掉前一次)，直到遊戲結束
    // 為止。送出的結果剛好等於10就立刻獲勝、提前結束整場拍賣；沒有等於10的話，這個送出的算式會留著
    // 拿去跟其他人比賽結束時誰離10最近。
    if (msg.type === "submitFormula" && this.phase === "playing") {
      const built = buildFormulaFromIndices(me.wonTiles, msg.tileIndices);
      if (!built) return;
      me.submittedFormula = built.formula;
      me.submittedValue = built.value;
      this.broadcast({ type: "faFormulaSubmitted", playerId: session.id, playerName: me.name, value: built.value });
      if (Math.abs(built.value - 10) < 1e-9) {
        if (this.faLotTimer) clearTimeout(this.faLotTimer);
        this.finishFormulaAuction(session.id, built.formula);
        return;
      }
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "chooseFormulaAuctionTieLoser" && this.phase === "ended") {
      this.chooseFormulaAuctionTieLoser(session, msg);
      return;
    }
  }

  startNextFormulaLot() {
    if (this.faLotIndex >= this.faLots.length) {
      this.finishFormulaAuction(null, null);
      return;
    }
    this.faCurrentLot = this.faLots[this.faLotIndex];
    this.faCurrentHighBid = null;
    this.faVoided = false;
    this.faLotEndsAt = Date.now() + FA_LOT_SECONDS * 1000;
    this.broadcast(this.publicState());
    this.broadcast({
      type: "faLotStart",
      lot: this.faCurrentLot,
      lotIndex: this.faLotIndex,
      totalLots: this.faLots.length,
      endsAt: this.faLotEndsAt,
    });
    this.faLotTimer = setTimeout(() => this.resolveFormulaLot(), FA_LOT_SECONDS * 1000 + 100);
  }

  resolveFormulaLot() {
    this.faLotTimer = null;
    const lot = this.faCurrentLot;
    const winBid = this.faVoided ? null : this.faCurrentHighBid;
    if (winBid) {
      const winner = this.players.get(winBid.playerId);
      if (winner) winner.wonTiles.push(lot);
    }
    this.broadcast({
      type: "faLotResolved",
      lotIndex: this.faLotIndex,
      lot,
      voided: this.faVoided,
      winnerId: winBid ? winBid.playerId : null,
      winnerName: winBid ? winBid.playerName : null,
    });

    // 「達到10自動獲勝」現在只發生在submitFormula那一刻(玩家手動送出剛好等於10的算式)，不再是
    // 每次標完一件拍賣品就自動幫全部人窮舉排列檢查——所以這裡結標後單純往下一件拍賣品前進即可
    this.faCurrentLot = null;
    this.faCurrentHighBid = null;
    this.faLotEndsAt = null;
    this.faVoided = false;

    this.faLotIndex += 1;
    this.broadcast(this.publicState());
    this.startNextFormulaLot();
  }

  finishFormulaAuction(instantWinnerId, instantWinnerFormula) {
    this.phase = "ended";
    const entries = [...this.players.entries()];
    let winnerId = instantWinnerId || null;
    let winnerValue = instantWinnerId ? 10 : null;
    let winnerFormula = instantWinnerFormula || null;

    // 贏家看的是「最後一次手動送出的算式」(p.submittedValue)，不是系統窮舉找出的最佳排列——沒送出過
    // 任何算式的人(submittedValue===null)不列入候選，即使技術上手上的牌湊得出更好的排列也不算數，
    // 因為使用者明確要求「有計算式(就算送出的是負數)也比完全沒送出的人強」
    if (!winnerId) {
      for (const [id, p] of entries) {
        if (p.submittedValue === null) continue;
        if (
          winnerValue === null ||
          Math.abs(p.submittedValue - 10) < Math.abs(winnerValue - 10) ||
          (Math.abs(p.submittedValue - 10) === Math.abs(winnerValue - 10) && Math.abs(p.submittedValue) > Math.abs(winnerValue))
        ) {
          winnerId = id;
          winnerValue = p.submittedValue;
          winnerFormula = p.submittedFormula;
        }
      }
    }

    // 頒發寶石：贏家獲得 10-|10-結果值| 顆寶石(最高10、最低0)，直接算進跨遊戲寶石總數
    let winnerGemsEarned = 0;
    if (winnerId) {
      winnerGemsEarned = Math.max(0, FA_GEM_CAP - Math.abs(winnerValue - 10));
      const winnerPlayer = this.players.get(winnerId);
      winnerPlayer.gems = (winnerPlayer.gems || 0) + winnerGemsEarned;
    }

    // 候補淘汰者：完全沒送出過算式的人，一定比「有送出、就算是負數」的人差——這種人存在的話全部
    // 一起當候補淘汰者；大家都至少送出過一次，才輪到看誰離10最遠
    const nonSubmitters = entries.filter(([, p]) => p.submittedValue === null).map(([id]) => id);
    let eliminationIds = [];
    let tieCandidateIds = []; // 只有「有送出算式、離10距離打平」才會用到——完全沒送出算式的人本來就是
    // 全部人一起候補，不是「兩個人選一個」的情境，不適用冠軍指定
    if (nonSubmitters.length > 0) {
      eliminationIds = nonSubmitters;
    } else if (winnerId) {
      let worstDist = -1;
      for (const [, p] of entries) {
        const dist = Math.abs(p.submittedValue - 10);
        if (dist > worstDist) worstDist = dist;
      }
      const tied = entries.filter(([, p]) => Math.abs(p.submittedValue - 10) === worstDist).map(([id]) => id);
      if (tied.length > 1) {
        // 敬陪末座打平：交給冠軍(winnerId)指定其中一位是真正的候補淘汰者，見chooseFormulaAuctionTieLoser
        tieCandidateIds = tied;
      } else {
        eliminationIds = tied;
      }
    }

    const results = entries
      .map(([id, p]) => ({
        id,
        name: p.name,
        wonTiles: p.wonTiles,
        value: p.submittedValue,
        formula: p.submittedFormula,
      }))
      .sort((a, b) => {
        if (a.value === null && b.value === null) return 0;
        if (a.value === null) return 1;
        if (b.value === null) return -1;
        return Math.abs(a.value - 10) - Math.abs(b.value - 10);
      });

    this.faResult = { winnerId, winnerValue, winnerFormula, winnerGemsEarned, eliminationIds, tieCandidateIds, results };
    this.broadcast({ type: "formulaAuctionResult", ...this.faResult });
    this.broadcast(this.publicState());
  }

  // 敬陪末座打平(僅限有完成算式、依離10距離排序時打平)：由冠軍(faResult.winnerId)指定tieCandidateIds
  // 裡的哪一位是真正的候補淘汰者。這款遊戲沒有免死金牌/死亡競賽夥伴選擇這些額外步驟，所以不走跨遊戲
  // 通用的chooseTieLoser/dm*機制，獨立寫一支簡化版，只解決「選出候補淘汰者」這一步就結束。
  chooseFormulaAuctionTieLoser(session, msg) {
    if (!this.faResult || this.faResult.eliminationIds.length > 0) return;
    if (!this.faResult.tieCandidateIds || !this.faResult.tieCandidateIds.length) return;
    if (session.id !== this.faResult.winnerId) return;
    const targetId = msg.targetId;
    if (!targetId || !this.faResult.tieCandidateIds.includes(targetId)) return;
    this.faResult.eliminationIds = [targetId];
    this.broadcast({ type: "formulaAuctionResult", ...this.faResult });
  }

  // ---------------- food chain (먹이사슬 / 食物鏈) ----------------

  handleFoodChainMessage(ws, session, msg, me) {
    if (msg.type === "startFoodChain" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      const ids = [...this.players.keys()];
      if (ids.length < FC_MIN_PLAYERS) return;

      const roles = buildFoodChainRoles(ids.length);
      const shuffledIds = [...ids].sort(() => Math.random() - 0.5);
      const roleOwner = {};
      shuffledIds.forEach((id, i) => {
        const role = roles[i];
        const p = this.players.get(id);
        p.fcRole = role;
        p.fcAlive = true;
        p.fcZone = null;
        p.fcMustReturnHome = false;
        p.fcHungerStreak = 0;
        p.fcAte = false;
        p.fcDisguise = null;
        p.fcCrowGuess = null;
        p.fcPeekQuota = role === "crow" ? 2 : 1;
        p.fcPeeksUsed = 0;
        p.fcDeathRound = null;
        p.fcKills = 0;
        roleOwner[role] = id;
      });
      this.fcRoleOwner = roleOwner;
      this.fcRound = 0;
      this.fcSubPhase = "peeking";
      this.fcResult = null;
      this.phase = "playing";

      for (const [pws, psession] of this.sessions.entries()) {
        const p = this.players.get(psession.id);
        if (p && p.fcRole) {
          const def = FC_ROLE_DEFS[p.fcRole];
          this.send(pws, { type: "yourFoodChainRole", role: p.fcRole, zh: def.zh, emoji: def.emoji, home: def.home, homeZh: FC_ZONES[def.home].zh, special: def.special || null, rolesInGame: roles });
        }
      }
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "peekPlayer" && this.phase === "playing" && this.fcSubPhase === "peeking") {
      if (!me.fcRole || me.fcPeeksUsed >= me.fcPeekQuota) return;
      const target = this.players.get(msg.targetId);
      if (!target || !target.fcRole || msg.targetId === session.id) return;
      me.fcPeeksUsed += 1;
      const targetDef = FC_ROLE_DEFS[target.fcRole];
      const identity = targetDef.special === "chameleon" && target.fcDisguise ? target.fcDisguise : targetDef.zh;
      this.send(ws, { type: "foodchainPeekResult", targetId: msg.targetId, targetName: target.name, identity });
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "submitCrowPrediction" && this.phase === "playing" && this.fcSubPhase === "peeking") {
      const myDef = me.fcRole ? FC_ROLE_DEFS[me.fcRole] : null;
      if (!myDef || myDef.special !== "crow") return;
      const guess = msg.roleId;
      if (!guess || guess === "crow" || !this.fcRoleOwner[guess]) return;
      me.fcCrowGuess = guess;
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "setChameleonDisguise" && this.phase === "playing" && this.fcSubPhase === "peeking") {
      const myDef = me.fcRole ? FC_ROLE_DEFS[me.fcRole] : null;
      if (!myDef || myDef.special !== "chameleon") return;
      const label = String(msg.label || "").trim().slice(0, 12);
      me.fcDisguise = label || null;
      this.send(ws, { type: "foodchainDisguiseSet", label: me.fcDisguise });
      return;
    }

    if (msg.type === "chooseZone" && this.phase === "playing" && this.fcSubPhase === "moving") {
      if (!me.fcAlive || !me.fcRole) return;
      const zone = msg.zone;
      const def = FC_ROLE_DEFS[me.fcRole];
      if (!FC_ZONES[zone]) return;
      if (def.blocked && def.blocked.includes(zone)) return;
      if (me.fcMustReturnHome && zone !== def.home) return;
      me.fcZone = zone;
      this.broadcast(this.publicState());
      const alivePlayers = [...this.players.values()].filter((p) => p.fcAlive);
      if (alivePlayers.length > 0 && alivePlayers.every((p) => p.fcZone !== null)) this.resolveFoodChainMovingEnd();
      return;
    }

    if (msg.type === "attackPlayer" && this.phase === "playing" && this.fcSubPhase === "attacking") {
      if (!me.fcAlive || !me.fcRole || msg.targetId === session.id) return;
      const myDef = FC_ROLE_DEFS[me.fcRole];
      if (myDef.special === "snake") return; // 뱀: 공격 불가
      const target = this.players.get(msg.targetId);
      if (!target || !target.fcAlive || !target.fcRole) return;
      if (target.fcZone === null || target.fcZone !== me.fcZone) return;
      const targetDef = FC_ROLE_DEFS[target.fcRole];

      const zone = me.fcZone;
      const zoneMemberIds = [...this.players.entries()].filter(([, p]) => p.fcAlive && p.fcZone === zone).map(([id]) => id);
      let outcome;

      if (targetDef.special === "snake") {
        outcome = "attackerDied";
        me.fcAlive = false;
        me.fcDeathRound = this.fcRound;
      } else if (targetDef.coalition && fcCoalitionAlive(this.players).every((p) => p.fcZone === zone)) {
        outcome = "nothing";
      } else if (targetDef.rank > myDef.rank) {
        outcome = "targetDied";
        target.fcAlive = false;
        target.fcDeathRound = this.fcRound;
        me.fcAte = true;
        me.fcKills = (me.fcKills || 0) + 1;
      } else if (targetDef.rank === myDef.rank) {
        outcome = "nothing";
      } else {
        outcome = "attackerDied";
        me.fcAlive = false;
        me.fcDeathRound = this.fcRound;
      }

      const zoneMsg = {
        type: "foodchainZoneEvent",
        zone,
        attackerName: me.name,
        targetName: target.name,
        outcome,
      };
      for (const id of zoneMemberIds) this.sendToPlayer(id, zoneMsg);

      if (outcome === "targetDied") this.broadcast({ type: "foodchainDeathAnnounce", name: target.name, round: this.fcRound, cause: "hunted" });
      if (outcome === "attackerDied") this.broadcast({ type: "foodchainDeathAnnounce", name: me.name, round: this.fcRound, cause: "hunted" });

      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "endPhaseEarly" && session.id === this.hostId && this.phase === "playing") {
      if (this.fcSubPhase === "peeking") this.resolveFoodChainPeekingEnd();
      else if (this.fcSubPhase === "moving") this.resolveFoodChainMovingEnd();
      else if (this.fcSubPhase === "attacking") this.resolveFoodChainRoundEnd();
      return;
    }
  }

  resolveFoodChainPeekingEnd() {
    for (const p of this.players.values()) {
      const def = p.fcRole ? FC_ROLE_DEFS[p.fcRole] : null;
      if (def && def.special === "crow" && !p.fcCrowGuess) {
        const others = Object.keys(this.fcRoleOwner).filter((r) => r !== "crow");
        if (others.length) p.fcCrowGuess = others[Math.floor(Math.random() * others.length)];
      }
    }
    this.fcRound = 1;
    this.fcSubPhase = "moving";
    for (const p of this.players.values()) {
      if (p.fcRole) {
        p.fcZone = null;
        p.fcAte = false;
      }
    }
    this.broadcast(this.publicState());
  }

  resolveFoodChainMovingEnd() {
    for (const p of this.players.values()) {
      if (p.fcAlive && p.fcZone === null) {
        p.fcZone = FC_ROLE_DEFS[p.fcRole].home; // no active choice = auto-return to home habitat
      }
    }
    this.fcSubPhase = "attacking";
    this.broadcast(this.publicState());
  }

  resolveFoodChainRoundEnd() {
    const round = this.fcRound;
    for (const p of this.players.values()) {
      if (!p.fcAlive || !p.fcRole) continue;
      const def = FC_ROLE_DEFS[p.fcRole];
      if (def.hungerLimit == null) continue;
      if (p.fcAte) {
        p.fcHungerStreak = 0;
        continue;
      }
      p.fcHungerStreak += 1;
      if (p.fcHungerStreak >= def.hungerLimit) {
        p.fcAlive = false;
        p.fcDeathRound = round;
        this.broadcast({ type: "foodchainDeathAnnounce", name: p.name, round, cause: "starve" });
      }
    }
    for (const p of this.players.values()) {
      if (!p.fcAlive || !p.fcRole) continue;
      p.fcMustReturnHome = p.fcZone !== FC_ROLE_DEFS[p.fcRole].home;
    }

    if (round >= FC_TOTAL_ROUNDS) {
      this.finishFoodChain();
      return;
    }
    this.fcRound = round + 1;
    this.fcSubPhase = "moving";
    for (const p of this.players.values()) {
      if (p.fcAlive) {
        p.fcZone = null;
        p.fcAte = false;
      }
    }
    this.broadcast(this.publicState());
  }

  finishFoodChain() {
    this.phase = "ended";
    const roleOwner = this.fcRoleOwner;
    const results = [...this.players.entries()]
      .filter(([, p]) => p.fcRole)
      .map(([id, p]) => ({
        id,
        name: p.name,
        role: p.fcRole,
        roleZh: FC_ROLE_DEFS[p.fcRole].zh,
        alive: p.fcAlive,
        deathRound: p.fcDeathRound,
        won: fcRoleWins(p.fcRole, this.players, roleOwner),
        survivedRounds: p.fcAlive ? FC_TOTAL_ROUNDS : Math.max(0, (p.fcDeathRound || 1) - 1),
        kills: p.fcKills || 0,
        crowGuess: p.fcCrowGuess || null,
      }))
      .sort((a, b) => (b.won === a.won ? b.survivedRounds - a.survivedRounds : b.won ? 1 : -1));
    const winnerIds = results.filter((r) => r.won).map((r) => r.id);
    const eliminationIds = results.slice(-2).map((r) => r.id);
    const totalDeaths = results.filter((r) => !r.alive).length;

    this.fcResult = { results, winnerIds, eliminationIds, totalDeaths };
    this.broadcast({ type: "foodchainResult", ...this.fcResult });
    this.broadcast(this.publicState());
  }

  // ---------------- 策略擲柶 (전략 윷놀이) ----------------

  handleYutStrategyMessage(ws, session, msg, me) {
    // 隊伍陣列lazy初始化：房間第一次進到這個gameType(或rematch重置後)，先給預設2隊空隊伍，
    // 房主可以再自己增減；每次遊戲結束後(下面各個入口)都會重置回這個狀態
    if (!this.yutTeams.length) {
      this.yutTeams = [
        { id: "T1", name: "隊伍1", memberIds: [] },
        { id: "T2", name: "隊伍2", memberIds: [] },
      ];
    }

    if (msg.type === "addYutTeam" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      if (this.phase === "ended") this.resetYutStrategyForRematch();
      const n = this.yutTeams.length + 1;
      this.yutTeams.push({ id: `T${Date.now()}${n}`, name: `隊伍${n}`, memberIds: [] });
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "removeYutTeam" && session.id === this.hostId && this.phase === "lobby") {
      if (this.yutTeams.length <= 2) return; // 至少要留2隊才能比賽
      const team = this.yutTeams.find((t) => t.id === msg.teamId);
      if (!team || team.memberIds.length > 0) return; // 只能移除空隊伍，裡面還有人要先請他們退出
      this.yutTeams = this.yutTeams.filter((t) => t.id !== msg.teamId);
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "joinYutTeam" && (this.phase === "lobby" || this.phase === "ended")) {
      if (this.phase === "ended") this.resetYutStrategyForRematch();
      const team = this.yutTeams.find((t) => t.id === msg.teamId);
      if (!team) return;
      for (const t of this.yutTeams) t.memberIds = t.memberIds.filter((id) => id !== session.id);
      team.memberIds.push(session.id);
      me.yutTeamId = team.id;
      if (me.yutBetAmount) {
        // 加入隊伍就不能再當旁觀者下注(要專心比賽了)，之前下的注全額退回
        me.gems = (me.gems || 0) + me.yutBetAmount;
        me.yutBetAmount = 0;
        me.yutBetTeamId = null;
      }
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "leaveYutTeam" && (this.phase === "lobby" || this.phase === "ended")) {
      for (const t of this.yutTeams) t.memberIds = t.memberIds.filter((id) => id !== session.id);
      me.yutTeamId = null;
      this.broadcast(this.publicState());
      return;
    }

    // 「再玩一局」修正：原本這個訊息只接受phase==="lobby"，但結算畫面的「再玩一局」按鈕是在
    // phase==="ended"時送出這則訊息，導致按下去被無聲地忽略、完全沒有反應(既有bug)。這款遊戲的隊伍
    // 是玩家自己自由組成的(不像其他遊戲是系統自動配對)，沒辦法一鍵重新隨機分隊，所以「再玩一局」從
    // ended觸發時，做法是完整重置(棋子/賭注/隊伍組成/回合紀錄全部清空)、退回大廳讓大家重新選隊伍，
    // 跟使用者要求的「按再玩一次就當作重新進來這個房間」精神一致——不是每個遊戲都能真的一鍵重開，
    // 但「回到剛進房的乾淨狀態」這件事本身要能做到
    if (msg.type === "startYutStrategy" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      if (this.phase === "ended") {
        this.resetYutStrategyForRematch();
        this.broadcast(this.publicState());
        return;
      }
      const activeTeams = this.yutTeams.filter((t) => t.memberIds.length > 0);
      if (activeTeams.length < 2) return; // 至少要有2隊真的有人才能比賽
      const totalPlayers = activeTeams.reduce((sum, t) => sum + t.memberIds.length, 0);
      if (totalPlayers < 2) return;
      this.yutTeams = activeTeams; // 開賽時把沒人加入的空隊伍直接濾掉，不留著佔位
      this.startYutBoardPhase();
      return;
    }

    if (msg.type === "placeYutBet" && this.phase === "lobby" && !this.yutBetsLocked) {
      if (me.yutTeamId) return; // 隊伍成員不能下注，只有還沒選隊伍的旁觀者可以賭
      const team = this.yutTeams.find((t) => t.id === msg.teamId);
      if (!team) return;
      const amount = Math.floor(Number(msg.amount));
      if (!Number.isFinite(amount) || amount < 0) return;
      const refund = me.yutBetAmount || 0;
      const available = (me.gems || 0) + refund;
      if (amount > available) return;
      me.gems = available - amount;
      me.yutBetTeamId = amount > 0 ? team.id : null;
      me.yutBetAmount = amount;
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "submitYutFace" && this.phase === "playing" && this.yutSubPhase === "choosing") {
      if (!this.yutCurrentVoters.includes(session.id)) return;
      if (msg.face !== "front" && msg.face !== "back") return;
      if (this.yutFaces[session.id]) return;
      this.yutFaces[session.id] = msg.face;
      this.broadcast(this.publicState());
      if (this.yutCurrentVoters.every((id) => this.yutFaces[id])) this.resolveYutRound();
      return;
    }

    if (msg.type === "chooseYutMove" && this.phase === "playing" && this.yutSubPhase === "deciding") {
      const currentMoverId = this.yutTurnOrder[this.yutTurnIndex % this.yutTurnOrder.length];
      if (session.id !== currentMoverId) return;
      if (msg.pieceIndex !== 0 && msg.pieceIndex !== 1) return;
      // 佇列裡可能同時有好幾筆還沒執行的擲柶結果(牛/馬連續加擲累積下來的)，玩家自己選要先執行哪一筆
      const queueIndex = msg.queueIndex;
      if (!Number.isInteger(queueIndex) || !this.yutPendingQueue[queueIndex]) return;
      this.finalizeYutMove(currentMoverId, queueIndex, msg.pieceIndex, !!msg.useShortcut);
      return;
    }

    // 延長思考時間：花掉「自己隊伍」的一次額度(每隊固定3次，開局重置)，把目前這個決定的期限往後推
    // 30秒——choosing階段這輪的投票者(可能橫跨2隊)都能用自己隊的額度延長，deciding階段就是輪到的
    // 那個人自己隊的額度。跟印第安撲克花籌碼延長同一套精神，只是這裡花的是「隊伍共用的次數」不是錢
    if (msg.type === "extendYutDecision" && this.phase === "playing" && this.yutDecisionEndsAt) {
      if (this.yutSubPhase === "choosing" && !this.yutCurrentVoters.includes(session.id)) return;
      if (this.yutSubPhase === "deciding" && session.id !== this.yutTurnOrder[this.yutTurnIndex % this.yutTurnOrder.length]) return;
      const teamId = me.yutTeamId;
      if (!teamId || (this.yutTeamExtensionsLeft[teamId] ?? 0) <= 0) return;
      this.yutTeamExtensionsLeft[teamId] -= 1;
      this.yutDecisionEndsAt = (this.yutDecisionEndsAt || Date.now()) + 30 * 1000;
      this.broadcast(this.publicState());
      return;
    }

    // 結束後由贏家隊伍指定敗方隊伍裡真正的候補淘汰者——隊伍是自由組成的，沒有預先指定的「候補
    // 淘汰者」人選可以自動算出來，改成贏家直接商量指定，跟殭屍遊戲designateZombieCandidate同一套精神
    if (msg.type === "designateYutCandidate" && this.phase === "ended") {
      if (!this.dmWinners.includes(session.id) || this.dmLoser) return;
      const targetId = msg.targetId;
      if (!targetId || !this.players.has(targetId) || this.dmImmuneIds.includes(targetId)) return;
      this.dmLoser = targetId;
      this.broadcast(this.publicState());
      return;
    }
  }

  resetYutStrategyForRematch() {
    for (const p of this.players.values()) {
      p.yutTeamId = null;
      p.yutPieces = null;
      p.yutBetTeamId = null;
      p.yutBetAmount = 0;
    }
    this.yutTeams = [
      { id: "T1", name: "隊伍1", memberIds: [] },
      { id: "T2", name: "隊伍2", memberIds: [] },
    ];
    this.yutTurnOrder = [];
    this.yutTurnIndex = 0;
    this.yutFaces = {};
    this.yutCurrentVoters = [];
    this.yutDecisionEndsAt = null;
    this.yutTeamExtensionsLeft = {};
    this.yutPendingQueue = [];
    this.yutQueueHadCapture = false;
    this.yutRoundLog = [];
    this.yutWinnerTeamId = null;
    this.yutBetsLocked = false;
    this.phase = "lobby";
    this.yutSubPhase = null;
  }

  // 從指定隊伍開始(通常是輪到行動的人所在的隊伍)，沿著隊伍順序收集成員當這一輪的正反面投票者，
  // 湊到4人就停止(行動的人優先排在自己隊的最前面，其餘依隊伍原本的加入順序遞補)；一隊湊不滿4人
  // 才會借用下一隊，不夠再借下下隊，以此類推——全場玩家不到4人時，繞完一圈就是全部人
  yutGatherVoters(startTeamIndex, priorityPlayerId) {
    const voters = [];
    const n = this.yutTeams.length;
    for (let step = 0; step < n && voters.length < 4; step++) {
      const team = this.yutTeams[(startTeamIndex + step) % n];
      const ordered =
        step === 0 && priorityPlayerId && team.memberIds.includes(priorityPlayerId)
          ? [priorityPlayerId, ...team.memberIds.filter((id) => id !== priorityPlayerId)]
          : team.memberIds;
      for (const id of ordered) {
        if (voters.length >= 4) break;
        if (!voters.includes(id)) voters.push(id);
      }
    }
    return voters;
  }

  startYutBoardPhase() {
    this.yutTurnOrder = this.yutTeams.flatMap((t) => t.memberIds);
    for (const team of this.yutTeams) {
      for (const id of team.memberIds) {
        const p = this.players.get(id);
        p.yutTeamId = team.id;
        p.yutPieces = [freshYutPiece(), freshYutPiece()];
      }
    }
    this.yutTeamExtensionsLeft = Object.fromEntries(this.yutTeams.map((t) => [t.id, 3]));
    this.yutBetsLocked = true;
    this.yutTurnIndex = 0;
    this.yutPendingQueue = [];
    this.yutQueueHadCapture = false;
    this.yutRoundLog = [];
    this.yutWinnerTeamId = null;
    this.phase = "playing";
    this.startYutChoosingRound();
  }

  // 進入(或重新進入)choosing子階段：算出這一輪的4位投票者、重置10秒思考期限、廣播——每次換人
  // 出手、或牛/馬讓同一人連續再擲一次，都會呼叫這裡
  startYutChoosingRound() {
    this.yutSubPhase = "choosing";
    const moverId = this.yutTurnOrder[this.yutTurnIndex % this.yutTurnOrder.length];
    const mover = this.players.get(moverId);
    const startTeamIndex = this.yutTeams.findIndex((t) => t.id === mover.yutTeamId);
    this.yutCurrentVoters = this.yutGatherVoters(startTeamIndex < 0 ? 0 : startTeamIndex, moverId);
    this.yutFaces = {};
    this.yutDecisionEndsAt = Date.now() + 10 * 1000;
    this.broadcast(this.publicState());
  }

  yutHasMovableTarget(piece, steps) {
    if (steps < 0) return piece.pos !== null && !piece.finished;
    return !piece.finished;
  }

  // 佇列裡如果有項目「不管用哪隻馬都動不了」，直接自動跳過並記錄一筆紀錄，不用玩家選——
  // 這是每次「擲到不是牛/馬、佇列停止累積」時的收尾檢查，也會在每次玩家執行完一筆佇列項目後再檢查一次
  // (因為前一筆的移動可能改變棋子位置/完賽狀態，讓原本能動的項目變成不能動)
  pruneUnplayableYutQueue(mover, moverId) {
    for (let i = this.yutPendingQueue.length - 1; i >= 0; i--) {
      const entry = this.yutPendingQueue[i];
      const hasTarget = mover.yutPieces.some((pc) => this.yutHasMovableTarget(pc, entry.steps));
      if (hasTarget) continue;
      this.yutRoundLog.unshift({
        moverId,
        moverName: mover.name,
        frontCount: entry.frontCount,
        resultName: entry.name,
        steps: entry.steps,
        moveDesc: `${mover.name} 擲出「${entry.name}」，但沒有可移動的馬，直接跳過`,
      });
      this.yutPendingQueue.splice(i, 1);
    }
    this.yutRoundLog = this.yutRoundLog.slice(0, 30);
  }

  resolveYutRound() {
    const frontCount = this.yutCurrentVoters.filter((id) => this.yutFaces[id] === "front").length;
    const result = yutFaceResult(frontCount);
    const moverId = this.yutTurnOrder[this.yutTurnIndex % this.yutTurnOrder.length];
    const mover = this.players.get(moverId);
    const hasTarget = mover.yutPieces.some((pc) => this.yutHasMovableTarget(pc, result.steps));

    // 牛/馬(extraTurn)一律先累積進佇列、不會馬上要求移動；擲到不是牛/馬才停止累積，這時佇列裡
    // 可能已經有好幾筆等著執行，交給玩家自己選要先執行哪一筆、用哪隻馬執行
    this.yutPendingQueue.push({ frontCount, name: result.name, steps: result.steps, extraTurn: result.extraTurn });

    // 每一輪都要跳出顯示「這輪大家各自選了什麼、結果是什麼」，不論這一擲有沒有馬能動——
    // 用獨立的一次性事件廣播(而不是只塞進publicState())，這樣「沒有馬能動、直接跳過」的
    // 情況也一定會被前端收到並顯示，不會因為phase瞬間又變回choosing而漏接
    this.broadcast({
      type: "yutRoundReveal",
      frontCount,
      name: result.name,
      steps: result.steps,
      extraTurn: result.extraTurn,
      faces: { ...this.yutFaces },
      voterIds: this.yutCurrentVoters,
      moverId,
      moverName: mover.name,
      hasTarget,
    });

    this.yutFaces = {}; // 這輪已經用過了，不論接下來走哪個分支都先清掉，避免deciding階段UI看到上一輪的殘留

    if (result.extraTurn) {
      // 牛/馬：立刻讓同一位玩家繼續盲選正反面、累積佇列裡的下一筆，還不進入deciding
      this.startYutChoosingRound();
      return;
    }

    // 不是牛/馬，這一串累積到此為止：先把佇列裡「確定沒有任何馬能動」的項目自動跳過
    this.pruneUnplayableYutQueue(mover, moverId);

    if (this.yutPendingQueue.length === 0) {
      // 整串佇列都沒有能動的馬，直接換下一位玩家
      this.yutTurnIndex = (this.yutTurnIndex + 1) % this.yutTurnOrder.length;
      this.startYutChoosingRound();
      return;
    }

    this.yutSubPhase = "deciding";
    this.yutDecisionEndsAt = Date.now() + 10 * 1000;
    this.broadcast(this.publicState());
  }

  finalizeYutMove(moverId, queueIndex, pieceIndex, useShortcut) {
    const mover = this.players.get(moverId);
    const result = this.yutPendingQueue[queueIndex];
    if (!result) return;
    const chosen = mover.yutPieces[pieceIndex];
    const otherIndex = 1 - pieceIndex;
    const other = mover.yutPieces[otherIndex];
    if (!this.yutHasMovableTarget(chosen, result.steps)) return;

    const movingTogether = chosen.stacked && other.stacked && !other.finished && other.pos === chosen.pos;
    const newState = result.steps > 0 ? moveYutPieceForward(chosen, result.steps, useShortcut) : moveYutPieceBackward(chosen);
    if (!newState) return;

    chosen.pos = newState.pos;
    chosen.diag = newState.diag;
    chosen.finished = newState.finished;
    if (movingTogether) {
      other.pos = newState.pos;
      other.diag = newState.diag;
      other.finished = newState.finished;
    }
    if (newState.finished) {
      chosen.stacked = false;
      if (movingTogether) other.stacked = false;
    }

    const captured = [];
    if (!newState.finished) {
      for (const otherId of this.yutTurnOrder) {
        if (otherId === moverId) continue;
        const opponent = this.players.get(otherId);
        for (const oppPiece of opponent.yutPieces) {
          if (!oppPiece.finished && oppPiece.pos !== null && oppPiece.pos === chosen.pos) {
            oppPiece.pos = null;
            oppPiece.diag = null;
            oppPiece.finished = false;
            oppPiece.stacked = false;
            captured.push(opponent.name);
          }
        }
      }
      if (!movingTogether && !other.finished && other.pos === chosen.pos) {
        other.diag = chosen.diag; // merged pieces must share one path from now on
        chosen.stacked = true;
        other.stacked = true;
      } else if (!movingTogether) {
        chosen.stacked = false;
      }
    }

    this.yutPendingQueue.splice(queueIndex, 1);

    // win check: ANY teammate finishing their own 2 pieces ends the match for that team——
    // 隊伍裡每個人各自獨立判定「自己的2隻馬都完賽」，不用全隊合計，任一人先達成就算贏，
    // 這個判定方式從原本固定2人(候補淘汰者+夥伴)直接推廣到N人隊伍，邏輯完全不用改
    const team = this.yutTeams.find((t) => t.id === mover.yutTeamId);
    const teamWon = team && team.memberIds.some((id) => this.players.get(id).yutPieces.every((pc) => pc.finished));
    if (teamWon) {
      this.settleYutMatch(team.id);
      return;
    }

    if (captured.length) this.yutQueueHadCapture = true;

    let moveDesc = `${mover.name} 擲出「${result.name}」，移動一隻馬`;
    if (result.steps > 0 && useShortcut) moveDesc += "（抄捷徑）";
    if (movingTogether) moveDesc += "，兩隻疊在一起的馬一起移動";
    if (newState.finished) moveDesc += "，這隻馬完賽了！";
    if (captured.length) moveDesc += `，吃掉了 ${[...new Set(captured)].join("、")} 的馬（共${captured.length}隻）`;
    else if (chosen.stacked) moveDesc += "，跟隊友的馬疊在一起了";
    if (this.yutPendingQueue.length) moveDesc += `，佇列裡還有 ${this.yutPendingQueue.length} 筆等著執行`;
    this.yutRoundLog.unshift({ moverId, moverName: mover.name, frontCount: result.frontCount, resultName: result.name, steps: result.steps, extraTurn: result.extraTurn, moveDesc });
    this.yutRoundLog = this.yutRoundLog.slice(0, 30);

    // 剛才這一步之後，佇列裡剩下的其他項目可能因為棋子位置/完賽狀態改變而變得不能動，要再檢查一次
    this.pruneUnplayableYutQueue(mover, moverId);

    if (this.yutPendingQueue.length > 0) {
      // 佇列還沒清空，同一位玩家繼續選下一筆要執行的
      this.yutSubPhase = "deciding";
      this.yutDecisionEndsAt = Date.now() + 10 * 1000;
      this.broadcast(this.publicState());
      return;
    }

    // 佇列清空了：如果剛才任何一步吃到子，比照原本規則再給一次額外擲的機會(回到choosing累積新佇列)，
    // 否則才真的輪到下一位玩家
    const hadCapture = this.yutQueueHadCapture;
    this.yutQueueHadCapture = false;
    if (hadCapture) {
      this.yutRoundLog.unshift({ moverId, moverName: mover.name, moveDesc: `${mover.name} 剛才吃到子，🎉可以再擲一次！` });
      this.yutRoundLog = this.yutRoundLog.slice(0, 30);
    } else {
      this.yutTurnIndex = (this.yutTurnIndex + 1) % this.yutTurnOrder.length;
    }
    this.startYutChoosingRound();
  }

  settleYutMatch(winnerTeamId) {
    this.phase = "ended";
    this.yutWinnerTeamId = winnerTeamId;
    const winnerTeam = this.yutTeams.find((t) => t.id === winnerTeamId);
    const loserTeamIds = this.yutTeams.filter((t) => t.id !== winnerTeamId).map((t) => t.id);

    // 免死金牌：贏家隊伍全員免死，由他們指定敗方隊伍裡真正的候補淘汰者(隊伍是自由組成的，沒有
    // 預先指定的候補淘汰者可以自動算出來)——跟殭屍遊戲「全員殭屍」情境同一套精神，見designateYutCandidate
    this.dmWinners = winnerTeam ? [...winnerTeam.memberIds] : [];
    this.dmImmuneIds = [...this.dmWinners];
    this.dmTokensAllocated = true;
    this.dmLoser = null;
    this.dmLastPlaceTie = false;
    this.dmTieCandidateIds = [];

    // 下注結算：贏家隊伍的旁觀下注者，依自己下注佔全部贏家下注的比例，分回所有敗方隊伍的下注池
    let winnerPool = 0;
    let loserPool = 0;
    for (const p of this.players.values()) {
      if (!p.yutBetAmount) continue;
      if (p.yutBetTeamId === winnerTeamId) winnerPool += p.yutBetAmount;
      else if (loserTeamIds.includes(p.yutBetTeamId)) loserPool += p.yutBetAmount;
    }
    for (const p of this.players.values()) {
      if (!p.yutBetAmount || p.yutBetTeamId !== winnerTeamId) continue;
      const share = winnerPool > 0 ? Math.floor((p.yutBetAmount / winnerPool) * loserPool) : 0;
      p.gems = (p.gems || 0) + p.yutBetAmount + share;
    }

    this.broadcast({
      type: "yutStrategyResult",
      winnerTeamId,
      winnerTeamName: winnerTeam ? winnerTeam.name : "?",
      winnerMemberIds: this.dmWinners,
    });
    this.broadcast(this.publicState());
  }

  // ---------------- dice bluff (骰子吹牛) — 喝酒遊戲：骰子篇 ----------------

  // 跳過已淘汰的人，把dbTurnIndex移到下一位還在場上的玩家；整圈都沒人在場代表遊戲該結束了(由呼叫端另外判斷)
  dbAdvanceTurn() {
    if (!this.dbTurnOrder.length) return;
    for (let i = 0; i < this.dbTurnOrder.length; i++) {
      this.dbTurnIndex = (this.dbTurnIndex + 1) % this.dbTurnOrder.length;
      const p = this.players.get(this.dbTurnOrder[this.dbTurnIndex]);
      if (p && !p.eliminated) return;
    }
  }

  // 骰子吹牛是全員自由參與的party遊戲，沒有streak/indianpoker那種2人候補淘汰者機制——機器人不用
  // 大廳自願參選，房主一開局大家就都上桌了，只需要輪到自己時決定喊價或拆牌。

  // 骰子吹牛喊價的「最小合法加碼」：完全鏡射client端dbNextMinimalBidClient()——優先同數量往上疊
  // 點數，點數疊到6之後才改成數量+1、點數重新從1開始
  dbNextMinimalBid(current, minFirstQuantity = 1) {
    if (!current) return { quantity: Math.max(1, minFirstQuantity), face: 1 + Math.floor(Math.random() * 6) };
    if (current.face < 6) return { quantity: current.quantity, face: current.face + 1 };
    return { quantity: current.quantity + 1, face: 1 };
  }

  // 遊戲進行階段：跟indianpoker一樣是事件觸發，不是持續tick——每次換手(開局、bidDiceBluff推進
  // dbAdvanceTurn、challengeDiceBluff開新一輪)之後呼叫一次，檢查現在輪到的人是不是機器人
  scheduleDiceBluffBotMove() {
    if (!this.botSockets || !this.botSockets.size || !this.dbTurnOrder.length) return;
    const turnId = this.dbTurnOrder[this.dbTurnIndex % this.dbTurnOrder.length];
    const fakeWs = this.botSockets.get(turnId);
    if (!fakeWs) return;
    setTimeout(() => {
      if (this.gameType !== "dicebluff" || this.phase !== "playing" || !this.dbTurnOrder.length) return;
      if (this.dbTurnOrder[this.dbTurnIndex % this.dbTurnOrder.length] !== turnId) return;
      this.runDiceBluffBotDecide(turnId, fakeWs);
    }, 700 + Math.random() * 900);
  }

  // bot決策：完全鏡射client端soloBotDiceBluffDecide()——沒有喊價時老實喊自己手上最多的點數；
  // 已經有喊價時，用「自己手上湊到幾顆」+「檯面上剩下沒開的骰子統計上該有多少顆符合」粗略估計
  // 喊價合不合理，看起來太誇張就拆穿，否則用最小加碼繼續跟
  runDiceBluffBotDecide(botId, fakeWs) {
    const bot = this.players.get(botId);
    if (!bot || bot.eliminated) return;
    const myDice = bot.dice || [];

    if (!this.dbCurrentBid) {
      const counts = [0, 0, 0, 0, 0, 0, 0];
      myDice.forEach((d) => counts[d]++);
      let bestFace = 1;
      for (let f = 2; f <= 6; f++) if (counts[f] > counts[bestFace]) bestFace = f;
      const activeCount = this.dbTurnOrder.filter((id) => !this.players.get(id)?.eliminated).length;
      const quantity = Math.max(activeCount, counts[bestFace] + (Math.random() < 0.5 ? 1 : 0));
      this.onMessage(fakeWs, { type: "bidDiceBluff", quantity, face: bestFace });
      return;
    }

    const bid = this.dbCurrentBid;
    const onesWildForThisBid = this.dbOnesWild && bid.face !== 1;
    const totalDiceInPlay = [...this.players.values()].filter((p) => !p.eliminated).reduce((sum, p) => sum + p.diceCount, 0);
    const ownMatches = myDice.filter((d) => d === bid.face || (onesWildForThisBid && d === 1)).length;
    const unknownDice = totalDiceInPlay - myDice.length;
    const perDieOdds = onesWildForThisBid ? 2 / 6 : 1 / 6;
    const expectedUnknownMatches = unknownDice * perDieOdds;
    const stillNeeded = bid.quantity - ownMatches;
    const plausible = stillNeeded <= expectedUnknownMatches * 1.4 + 0.5;
    const challengeChance = plausible ? 0.12 : 0.68;

    if (Math.random() < challengeChance) {
      this.onMessage(fakeWs, { type: "challengeDiceBluff" });
      return;
    }
    const next = this.dbNextMinimalBid(bid);
    this.onMessage(fakeWs, { type: "bidDiceBluff", quantity: next.quantity, face: next.face });
  }

  handleDiceBluffMessage(ws, session, msg, me) {
    if (msg.type === "startDiceBluff" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      if (this.players.size < DICEBLUFF_MIN_PLAYERS) return;
      this.phase = "playing";
      this.dbRound = 1;
      this.dbCurrentBid = null;
      this.dbCurrentBidderId = null;
      this.dbCurrentRoundBids = [];
      this.dbRoundLog = [];
      this.dbWinnerId = null;
      this.dbOnesWild = true;
      this.dbLoseDice = msg.loseDiceMode !== false; // 房主開局前選的模式，預設true(骰子會變少)
      this.dbTurnOrder = [...this.players.keys()].sort(() => Math.random() - 0.5);
      this.dbTurnIndex = 0;
      for (const p of this.players.values()) {
        p.diceCount = DICEBLUFF_STARTING_DICE;
        p.drinks = 0;
        p.eliminated = false;
        p.dice = rollDiceBluffDice(p.diceCount);
      }
      for (const [pws, psession] of this.sessions.entries()) {
        const p = this.players.get(psession.id);
        if (p) this.send(pws, { type: "yourDiceBluffDice", dice: p.dice });
      }
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleDiceBluffBotMove();
      return;
    }

    if (msg.type === "bidDiceBluff" && this.phase === "playing") {
      if (!this.dbTurnOrder.length || this.dbTurnOrder[this.dbTurnIndex % this.dbTurnOrder.length] !== session.id) return;
      if (me.eliminated) return;
      const quantity = Math.floor(Number(msg.quantity));
      const face = Math.floor(Number(msg.face));
      if (!Number.isFinite(quantity) || quantity < 1) return;
      if (!Number.isFinite(face) || face < 1 || face > 6) return;
      if (this.dbCurrentBid) {
        const higher = quantity > this.dbCurrentBid.quantity || (quantity === this.dbCurrentBid.quantity && face > this.dbCurrentBid.face);
        if (!higher) return;
      } else {
        // 維基百科版官方規則：一輪的第一個喊價，數量至少要等於場上還在玩的人數(不能隨便喊「1個X」
        // 這種幾乎穩對的低猜)——只套用在「這輪還沒人喊過」的開局喊價，加碼時沿用上面既有的比大小規則即可
        const activeCount = this.dbTurnOrder.filter((id) => !this.players.get(id)?.eliminated).length;
        if (quantity < activeCount) return;
      }
      this.dbCurrentBid = { quantity, face };
      this.dbCurrentBidderId = session.id;
      this.dbCurrentRoundBids = [...this.dbCurrentRoundBids, { id: session.id, name: me.name, quantity, face }];
      // 數字1當任意數的規則：誰喊了「N個1」，等於直接把這輪的百搭關掉(即使是自己喊的也一樣)，之後這輪
      // 拆牌只算真正的1，不會再幫其他點數加成——這條一旦關閉就回不去，要等下一輪重新擲骰才會恢復
      if (face === 1) this.dbOnesWild = false;
      this.dbAdvanceTurn();
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleDiceBluffBotMove();
      return;
    }

    if (msg.type === "challengeDiceBluff" && this.phase === "playing") {
      if (!this.dbTurnOrder.length || this.dbTurnOrder[this.dbTurnIndex % this.dbTurnOrder.length] !== session.id) return;
      if (!this.dbCurrentBid || !this.dbCurrentBidderId) return; // 這輪還沒人喊價，沒東西可以拆
      const bid = this.dbCurrentBid;
      const activeIds = this.dbTurnOrder.filter((id) => !this.players.get(id)?.eliminated);
      // 1當任意數：這輪還沒人喊過1(dbOnesWild)、且這次拆的喊價本身不是喊1，才把1也算進符合點數
      // (喊1本身不會對自己套百搭，百搭邏輯只用來加成「其他點數」的喊價)
      const onesWildForThisBid = this.dbOnesWild && bid.face !== 1;
      let actualCount = 0;
      const diceSnapshot = {};
      for (const id of activeIds) {
        const p = this.players.get(id);
        diceSnapshot[id] = p.dice;
        actualCount += p.dice.filter((d) => d === bid.face || (onesWildForThisBid && d === 1)).length;
      }
      const bidWasTrue = actualCount >= bid.quantity;
      const loserId = bidWasTrue ? session.id : this.dbCurrentBidderId;
      const winnerId = bidWasTrue ? this.dbCurrentBidderId : session.id;
      const loser = this.players.get(loserId);
      const winner = this.players.get(winnerId);
      if (this.dbLoseDice) {
        loser.diceCount = Math.max(0, loser.diceCount - 1);
        if (loser.diceCount === 0) loser.eliminated = true;
      }
      loser.drinks = (loser.drinks || 0) + 1;

      // 「抓」的當下先廣播一則獨立事件，讓所有人畫面立刻跳出「誰喊抓」+結果公告，跟平常每次state
      // 廣播都會更新的常駐畫面分開——這是刻意設計成「全場都看得到的關鍵時刻」，不是靜靜更新一個數字
      this.broadcast({
        type: "diceBluffReveal",
        round: this.dbRound,
        challengerId: session.id,
        challengerName: me.name,
        bidderId: this.dbCurrentBidderId,
        bidderName: this.players.get(this.dbCurrentBidderId)?.name || "",
        claimedQuantity: bid.quantity,
        claimedFace: bid.face,
        actualCount,
        bidWasTrue,
        onesWild: onesWildForThisBid,
        loserId,
        loserName: loser.name,
        winnerId,
        winnerName: winner ? winner.name : "",
        loseDiceMode: this.dbLoseDice,
      });

      this.dbRoundLog = [
        {
          round: this.dbRound,
          bids: this.dbCurrentRoundBids,
          challengerId: session.id,
          challengerName: me.name,
          bidderId: this.dbCurrentBidderId,
          bidderName: this.players.get(this.dbCurrentBidderId)?.name || "",
          claimedQuantity: bid.quantity,
          claimedFace: bid.face,
          actualCount,
          bidWasTrue,
          onesWild: onesWildForThisBid,
          loserId,
          loserName: loser.name,
          winnerId,
          winnerName: winner ? winner.name : "",
          dice: diceSnapshot, // 拆牌那一刻起，這一輪所有在場玩家的骰子內容才會公開，事前完全保密
        },
        ...this.dbRoundLog,
      ];

      if (this.dbLoseDice) {
        const stillActive = [...this.players.entries()].filter(([, p]) => !p.eliminated);
        if (stillActive.length <= 1) {
          this.phase = "ended";
          this.dbWinnerId = stillActive.length === 1 ? stillActive[0][0] : null;
          this.broadcast(this.publicState());
          return;
        }
      }

      // 開新一輪：全部還在場的人重新擲骰(骰子數維持剛才扣完的結果，除非是「骰子不會變少」模式)，
      // 喊價從剛才輸的人開始(這是骰子吹牛的常見規則之一：輸的人優先發話)，如果剛好輸的人這輪被
      // 淘汰了才輪到下一位還在場的人；數字1的百搭資格每輪都重新恢復
      this.dbRound += 1;
      this.dbCurrentBid = null;
      this.dbCurrentBidderId = null;
      this.dbCurrentRoundBids = [];
      this.dbOnesWild = true;
      for (const p of this.players.values()) {
        if (!p.eliminated) p.dice = rollDiceBluffDice(p.diceCount);
      }
      const startIdx = this.dbTurnOrder.indexOf(loserId);
      this.dbTurnIndex = startIdx >= 0 ? startIdx : 0;
      if (this.players.get(this.dbTurnOrder[this.dbTurnIndex])?.eliminated) this.dbAdvanceTurn();

      for (const [pws, psession] of this.sessions.entries()) {
        const p = this.players.get(psession.id);
        if (p && !p.eliminated) this.send(pws, { type: "yourDiceBluffDice", dice: p.dice });
      }
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleDiceBluffBotMove();
      return;
    }

    if (msg.type === "endDiceBluffGame" && session.id === this.hostId && this.phase === "playing") {
      // 「骰子不會變少」模式沒有天然的結束條件(沒人會被淘汰)，房主可以隨時手動結束看喝酒排行榜；
      // 標準模式理論上也用得到(房主臨時想提前收工)，這裡不特別限制模式
      this.phase = "ended";
      this.dbWinnerId = null;
      this.broadcast(this.publicState());
      return;
    }
  }

  // ---------------- dwarf dice (畫面顯示為「Cee-lo骰子」) — 喝酒遊戲：骰子篇 ----------------

  // 開新一輪：收注、決定這輪誰上場丟骰子；沒有存活到最終自動結束的條件(這是持續開賭桌的小遊戲，
  // 房主想收工時自己按結束遊戲)，唯一的自動暫停條件是「付得起注碼的人少於2位」
  startDwarfDiceRound() {
    this.ddRound += 1;
    this.ddPot = 0;
    this.ddRollLog = [];
    this.ddShootout = false;
    const participantIds = [...this.players.entries()].filter(([, p]) => (p.gems || 0) >= this.ddAnte).map(([id]) => id);
    if (participantIds.length < DWARFDICE_MIN_PLAYERS) {
      this.ddWaiting = true;
      this.ddParticipantIds = [];
      this.ddTurnOrder = [];
      this.ddTurnIndex = 0;
      this.broadcast(this.publicState());
      return;
    }
    this.ddWaiting = false;
    for (const id of participantIds) {
      const p = this.players.get(id);
      p.gems -= this.ddAnte;
      this.ddPot += this.ddAnte;
    }
    this.ddParticipantIds = participantIds;
    this.ddTurnOrder = participantIds.sort(() => Math.random() - 0.5); // 每輪重新洗發話順序，單純呈現用，沒有策略上的差別
    this.ddTurnIndex = 0;
    this.broadcast(this.publicState());
    if (this.botSockets && this.botSockets.size > 0) this.scheduleDwarfDiceBotMove();
  }

  // Cee-lo骰子純粹靠運氣，沒有任何策略選擇——輪到機器人時就是丟骰子而已，不用像其他遊戲那樣
  // 設計決策啟發式。注意：機器人一開始寶石是0(跟真人玩家一樣、沒有比照solo模式預先塞20顆)，房主
  // 需要先用既有的adjustGems把機器人的寶石加到至少等於下注額，機器人才湊得成局——這是通用寶石
  // 機制，不需要為這款遊戲另外設計「機器人自動加寶石」的特殊路徑
  scheduleDwarfDiceBotMove() {
    if (!this.botSockets || !this.botSockets.size || this.ddWaiting || !this.ddTurnOrder.length) return;
    const turnId = this.ddTurnOrder[this.ddTurnIndex % this.ddTurnOrder.length];
    const fakeWs = this.botSockets.get(turnId);
    if (!fakeWs) return;
    setTimeout(() => {
      if (this.gameType !== "dwarfdice" || this.phase !== "playing" || this.ddWaiting || !this.ddTurnOrder.length) return;
      if (this.ddTurnOrder[this.ddTurnIndex % this.ddTurnOrder.length] !== turnId) return;
      this.onMessage(fakeWs, { type: "rollDwarfDice" });
    }, 600 + Math.random() * 900);
  }

  // 目前這一輪(或shootout子輪)的人都丟完了：從ddRollLog取每人「最後一筆」丟骰結果(shootout重骰
  // 的人會覆蓋掉自己稍早的紀錄)，用Cee-lo規則排出最高分——如果唯一最高分，直接分底池；如果平手，
  // 依照Wikipedia描述的shootout規則，只讓平手的人重新對決，其他人這輪已經確定出局旁觀等結果
  checkDwarfDiceRoundComplete() {
    const latestByPlayer = new Map();
    for (const r of this.ddRollLog) latestByPlayer.set(r.playerId, r);
    const results = this.ddParticipantIds.map((id) => latestByPlayer.get(id)).filter(Boolean);
    let best = results[0];
    for (const r of results) if (compareCeeLoDice(r, best) > 0) best = r;
    const tied = results.filter((r) => compareCeeLoDice(r, best) === 0);
    if (tied.length > 1) {
      this.ddShootout = true;
      this.ddTurnOrder = tied.map((r) => r.playerId).sort(() => Math.random() - 0.5);
      this.ddTurnIndex = 0;
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleDwarfDiceBotMove();
      return;
    }
    this.resolveDwarfDiceRound(best);
  }

  // 贏家全拿整桌底池(shootout已經確保只會有唯一贏家，不會再有需要均分的情況)，廣播一則獨立的
  // 「這輪結果」公告(比照骰子吹牛的抓包公告，ddRollLog裡如果有shootout重骰也會照時間順序完整呈現)，
  // 再自動開下一輪
  resolveDwarfDiceRound(winner) {
    const p = this.players.get(winner.playerId);
    if (p) p.gems = (p.gems || 0) + this.ddPot;
    const roundSummary = {
      round: this.ddRound,
      ante: this.ddAnte,
      pot: this.ddPot,
      rolls: this.ddRollLog,
      winnerId: winner.playerId,
      winnerName: winner.playerName,
      share: this.ddPot,
    };
    this.ddRoundLog = [roundSummary, ...this.ddRoundLog];
    this.broadcast({ type: "dwarfDiceRoundReveal", ...roundSummary });
    this.startDwarfDiceRound();
  }

  handleDwarfDiceMessage(ws, session, msg, me) {
    if (msg.type === "startDwarfDice" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      if (this.players.size < DWARFDICE_MIN_PLAYERS) return;
      const ante = Math.min(999, Math.max(1, Math.floor(Number(msg.ante)) || DWARFDICE_DEFAULT_ANTE));
      this.phase = "playing";
      this.ddAnte = ante;
      this.ddRound = 0;
      this.ddPot = 0;
      this.ddRollLog = [];
      this.ddRoundLog = [];
      this.ddWaiting = false;
      this.ddWinnerId = null;
      this.startDwarfDiceRound();
      return;
    }

    if (msg.type === "rollDwarfDice" && this.phase === "playing" && !this.ddWaiting) {
      if (!this.ddTurnOrder.length || this.ddTurnOrder[this.ddTurnIndex % this.ddTurnOrder.length] !== session.id) return;
      const result = rollDwarfDice3d6();
      this.ddRollLog = [...this.ddRollLog, { playerId: session.id, playerName: me.name, ...result }];
      this.ddTurnIndex += 1;
      if (this.ddTurnIndex >= this.ddTurnOrder.length) {
        this.checkDwarfDiceRoundComplete();
        return;
      }
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleDwarfDiceBotMove();
      return;
    }

    // 因為付得起注碼的人不夠而暫停時，房主可以先用通用的adjustGems幫大家補寶石，再按這個訊息重新檢查
    if (msg.type === "retryDwarfDiceRound" && session.id === this.hostId && this.phase === "playing" && this.ddWaiting) {
      this.ddRound -= 1; // startDwarfDiceRound()一開始就會+1，這裡先退回去，避免重試把輪數平白跳號
      this.startDwarfDiceRound();
      return;
    }

    if (msg.type === "endDwarfDiceGame" && session.id === this.hostId && this.phase === "playing") {
      this.phase = "ended";
      this.broadcast(this.publicState());
      return;
    }
  }

  // ---------------- red-black-odd-even-big-small (紅黑單雙大小，顯示名稱「三合一之二」) — 喝酒遊戲：骰子篇 ----------------

  // 紅黑單雙大小也是free-for-all party遊戲(跟骰子吹牛一樣沒有候補淘汰者機制)，機器人開局就上桌，
  // 輪到自己時挑一個類型喊出去即可。

  // bot決策：完全鏡射client端soloBotRedBlackDecide()——挑「符合這個類型的骰子數量最少」的那一種
  // 類型喊出去，單純想保護自己少被拿掉。但如果現在整場處於盲喊狀態(this.rbBlind)，機器人也不該
  // 比真人多一份「其實看得到自己骰子」的不公平優勢——這時改成完全隨機喊一種類型，跟真人一樣憑感覺
  decideRedBlackBotCategory(botId) {
    if (this.rbBlind) {
      const keys = Object.keys(REDBLACK_CATEGORIES);
      return keys[Math.floor(Math.random() * keys.length)];
    }
    const dice = this.players.get(botId)?.dice || [];
    let bestCat = "small";
    let bestCount = Infinity;
    for (const [key, def] of Object.entries(REDBLACK_CATEGORIES)) {
      const count = dice.filter((d) => def.faces.includes(d)).length;
      if (count < bestCount) {
        bestCount = count;
        bestCat = key;
      }
    }
    return bestCat;
  }

  scheduleRedBlackBotMove() {
    if (!this.botSockets || !this.botSockets.size || !this.rbTurnOrder.length) return;
    const turnId = this.rbTurnOrder[this.rbTurnIndex % this.rbTurnOrder.length];
    const fakeWs = this.botSockets.get(turnId);
    if (!fakeWs) return;
    setTimeout(() => {
      if (this.gameType !== "redblack" || this.phase !== "playing" || !this.rbTurnOrder.length) return;
      if (this.rbTurnOrder[this.rbTurnIndex % this.rbTurnOrder.length] !== turnId) return;
      this.onMessage(fakeWs, { type: "callRedBlack", category: this.decideRedBlackBotCategory(turnId) });
    }, 700 + Math.random() * 900);
  }

  handleRedBlackMessage(ws, session, msg, me) {
    if (msg.type === "startRedBlack" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      if (this.players.size < REDBLACK_MIN_PLAYERS) return;
      this.phase = "playing";
      this.rbBout = 1;
      this.rbRoundLog = [];
      this.rbFirstCallOfBout = true;
      this.rbBlind = false;
      this.rbTurnOrder = [...this.players.keys()].sort(() => Math.random() - 0.5);
      this.rbTurnIndex = 0;
      for (const p of this.players.values()) {
        p.dice = rollRedBlackDice(REDBLACK_STARTING_DICE);
        p.drinks = 0;
      }
      for (const [pws, psession] of this.sessions.entries()) {
        const p = this.players.get(psession.id);
        if (p) this.send(pws, { type: "yourRedBlackDice", dice: p.dice, diceCount: p.dice.length, blind: false });
      }
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleRedBlackBotMove();
      return;
    }

    if (msg.type === "callRedBlack" && this.phase === "playing") {
      if (!this.rbTurnOrder.length || this.rbTurnOrder[this.rbTurnIndex % this.rbTurnOrder.length] !== session.id) return;
      const category = REDBLACK_CATEGORIES[msg.category];
      if (!category) return;

      // 全場所有人(含喊者本人)都要拿掉符合這個類型的骰子——被拿掉的骰子physically會被放在桌上，
      // 大家看得到，所以這裡直接記錄實際數值一起廣播，不算洩漏機密(跟骰子吹牛「拆牌後才公開」的
      // 保密邏輯不同，這款遊戲的「拿掉」動作本來就是公開的)
      const removedByPlayer = {};
      for (const [id, p] of this.players.entries()) {
        const keep = [];
        const removed = [];
        for (const d of p.dice || []) {
          if (category.faces.includes(d)) removed.push(d);
          else keep.push(d);
        }
        p.dice = keep;
        removedByPlayer[id] = removed;
      }
      const zeroedIds = [...this.players.entries()].filter(([, p]) => (p.dice || []).length === 0).map(([id]) => id);
      const isInstantKill = this.rbFirstCallOfBout && zeroedIds.length > 0;

      this.broadcast({
        type: "redBlackCallReveal",
        bout: this.rbBout,
        callerId: session.id,
        callerName: me.name,
        category: msg.category,
        categoryLabel: category.label,
        removedByPlayer,
        zeroedIds,
        instantKill: isInstantKill,
      });

      if (zeroedIds.length > 0) {
        // 決定輸家：只有一人拿光就是輸家；同時多人拿光，依照喊價輪轉順序，離目前喊價者最遠(最後
        // 被輪到)的那一位算輸家——從目前喊價者(rbTurnIndex)往後數，relative步數最大的人是「順序最後一家」
        let loserId = zeroedIds[0];
        if (zeroedIds.length > 1) {
          const n = this.rbTurnOrder.length;
          let best = -1;
          for (const id of zeroedIds) {
            const idx = this.rbTurnOrder.indexOf(id);
            const relative = (idx - this.rbTurnIndex + n) % n;
            if (relative > best) {
              best = relative;
              loserId = id;
            }
          }
        }
        const loser = this.players.get(loserId);
        const drinkPenalty = isInstantKill ? 2 : 1;
        loser.drinks = (loser.drinks || 0) + drinkPenalty;

        this.rbRoundLog = [
          {
            bout: this.rbBout,
            callerId: session.id,
            callerName: me.name,
            category: msg.category,
            categoryLabel: category.label,
            removedByPlayer,
            zeroedIds,
            loserId,
            loserName: loser.name,
            instantKill: isInstantKill,
            drinkPenalty,
          },
          ...this.rbRoundLog,
        ];

        // 開新一場：全部人骰子重置為5顆重新擲，由輸家(或多人同輸時「順序最後一家」)當下一場的開局喊價者
        this.rbBout += 1;
        this.rbFirstCallOfBout = true;
        this.rbBlind = false; // 重新洗回5顆，解除盲喊狀態
        for (const p of this.players.values()) p.dice = rollRedBlackDice(REDBLACK_STARTING_DICE);
        const startIdx = this.rbTurnOrder.indexOf(loserId);
        this.rbTurnIndex = startIdx >= 0 ? startIdx : 0;

        for (const [pws, psession] of this.sessions.entries()) {
          const p = this.players.get(psession.id);
          if (p) this.send(pws, { type: "yourRedBlackDice", dice: p.dice, diceCount: p.dice.length, blind: false });
        }
        this.broadcast(this.publicState());
        if (this.botSockets && this.botSockets.size > 0) this.scheduleRedBlackBotMove();
        return;
      }

      // 沒人拿光，這一場繼續：全部人剩餘的骰子重骰，換下一位當喊價者
      this.rbFirstCallOfBout = false;
      for (const p of this.players.values()) {
        if ((p.dice || []).length) p.dice = rollRedBlackDice(p.dice.length);
      }
      this.rbTurnIndex = (this.rbTurnIndex + 1) % this.rbTurnOrder.length;

      // 盲喊規則(使用者明確指定)：重骰完後，如果全場所有人剛好都只剩最後1顆骰子，接下來就不能再看
      // 自己那顆骰子的點數，靠感覺盲喊——不管誰有沒有連線，只要條件成立就整場一起進入盲喊狀態，
      // 一路維持到這一場結束(有人被拿光、重新洗回5顆)才解除
      this.rbBlind = [...this.players.values()].every((p) => (p.dice || []).length === 1);

      for (const [pws, psession] of this.sessions.entries()) {
        const p = this.players.get(psession.id);
        // 盲喊狀態下故意不把實際點數送到client(連在network面板都看不到)，只讓client知道「你還有1顆、
        // 但不能看」，避免有人開瀏覽器工具偷看封包作弊
        if (p) this.send(pws, { type: "yourRedBlackDice", dice: this.rbBlind ? null : p.dice, diceCount: (p.dice || []).length, blind: this.rbBlind });
      }
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleRedBlackBotMove();
      return;
    }

    if (msg.type === "endRedBlackGame" && session.id === this.hostId && this.phase === "playing") {
      // 這款遊戲沒有天然的結束條件(沒有人會被永久淘汰)，房主隨時可以手動結束看喝酒排行榜，
      // 跟骰子吹牛「骰子不會變少」模式的收工方式一致
      this.phase = "ended";
      this.broadcast(this.publicState());
      return;
    }
  }

  // ---------------- 比大小(骰子撲克版，顯示名稱「三合一之三」) — 喝酒遊戲：骰子篇 ----------------

  startDiceCompareRound() {
    this.dcRound += 1;
    this.dcPhase = "selecting";
    for (const p of this.players.values()) {
      p.dice = rollDiceCompareDice(DICECOMPARE_DICE_COUNT);
      p.dcKeepIndices = null;
    }
    this.broadcast(this.publicState());
    if (this.botSockets && this.botSockets.size > 0) this.maybeScheduleDiceCompareBotMoves();
  }

  // 比大小是「全員同時各自選擇」模式(不是輪流制)，跟numberattack出牌步驟同一套「事件觸發、每個人
  // 各自獨立排程」設計——每位還沒選好的機器人各自排一次延遲動作，選好之後這個函式不會重複觸發。

  // bot決策：完全鏡射client端soloBotDiceCompareDecide()——留下自己手上出現次數最多的那個點數
  // (湊對子/三條的雛形)，其餘的骰子重骰
  decideDiceCompareBotKeep(botId) {
    const p = this.players.get(botId);
    const counts = {};
    for (const d of p?.dice || []) counts[d] = (counts[d] || 0) + 1;
    let bestFace = null;
    let bestCount = 0;
    for (const [face, count] of Object.entries(counts)) {
      if (count > bestCount) {
        bestCount = count;
        bestFace = Number(face);
      }
    }
    return bestFace === null ? [] : (p.dice || []).map((d, i) => (d === bestFace ? i : -1)).filter((i) => i >= 0);
  }

  maybeScheduleDiceCompareBotMoves() {
    if (!this.botSockets || !this.botSockets.size) return;
    for (const botId of this.botSockets.keys()) {
      const bot = this.players.get(botId);
      if (!bot || bot.dcKeepIndices !== null) continue;
      this.scheduleDiceCompareBotMove(botId);
    }
  }

  scheduleDiceCompareBotMove(botId) {
    const fakeWs = this.botSockets.get(botId);
    if (!fakeWs) return;
    setTimeout(() => {
      if (this.gameType !== "dicecompare" || this.phase !== "playing" || this.dcPhase !== "selecting") return;
      const bot = this.players.get(botId);
      if (!bot || bot.dcKeepIndices !== null) return;
      this.onMessage(fakeWs, { type: "selectDiceCompareKeep", keepIndices: this.decideDiceCompareBotKeep(botId) });
    }, 500 + Math.random() * 900);
  }

  // 所有人都選好要重骰哪些骰子了：對每個人套用重骰(選中要保留的索引維持原值，其餘重骰)，交給
  // finishDiceCompareRound評牌型、找出最小(最差)的那個人
  resolveDiceCompareSelections() {
    for (const p of this.players.values()) {
      const keepIndices = new Set(p.dcKeepIndices || []);
      p.dice = (p.dice || []).map((d, i) => (keepIndices.has(i) ? d : 1 + Math.floor(Math.random() * 6)));
      p.dcKeepIndices = null;
    }
    this.finishDiceCompareRound();
  }

  // 評出全場最小(最差)的牌型，唯一最小直接判輸；打平的話比照Cee-lo骰子的shootout精神——只讓
  // 打平的人全部5顆骰子重骰(不用再選要留哪些，這裡是全自動連續重骰，不需要玩家再操作)重新比，
  // 一直重複到分出唯一輸家為止，每一輪shootout重骰的過程都記進shootoutRounds一起公開
  finishDiceCompareRound() {
    let contenders = [...this.players.entries()].map(([id, p]) => ({ id, name: p.name, dice: p.dice, hand: evalDiceCompareHand(p.dice, this.dcFlushEnabled) }));
    const shootoutRounds = [];
    for (let guard = 0; guard < 20; guard++) {
      let worst = contenders[0];
      for (const c of contenders) if (compareDiceCompareHand(c.hand, worst.hand) < 0) worst = c;
      const tied = contenders.filter((c) => compareDiceCompareHand(c.hand, worst.hand) === 0);
      if (tied.length <= 1) break;
      for (const c of tied) this.players.get(c.id).dice = rollDiceCompareDice(DICECOMPARE_DICE_COUNT);
      shootoutRounds.push({ ids: tied.map((c) => c.id), hands: tied.map((c) => ({ id: c.id, name: c.name, dice: [...this.players.get(c.id).dice] })) });
      contenders = tied.map((c) => {
        const p = this.players.get(c.id);
        return { id: c.id, name: c.name, dice: p.dice, hand: evalDiceCompareHand(p.dice, this.dcFlushEnabled) };
      });
    }
    // 20輪shootout還沒分出唯一輸家(機率極低但理論可能)，防呆：直接從最後一批平手的人裡挑一位，
    // 避免無限迴圈卡死整個房間
    let worst = contenders[0];
    for (const c of contenders) if (compareDiceCompareHand(c.hand, worst.hand) < 0) worst = c;

    const loser = this.players.get(worst.id);
    loser.drinks = (loser.drinks || 0) + 1;
    const roundSummary = {
      round: this.dcRound,
      hands: contenders.map((c) => ({ id: c.id, name: c.name, dice: c.dice, tier: c.hand.tier, tierLabel: DC_TIER_LABELS[c.hand.tier] })),
      shootoutRounds,
      loserId: worst.id,
      loserName: worst.name,
      loserTierLabel: DC_TIER_LABELS[worst.hand.tier],
    };
    this.dcRoundLog = [roundSummary, ...this.dcRoundLog];
    this.dcPhase = null;
    this.broadcast({ type: "diceCompareRoundReveal", ...roundSummary });
    this.startDiceCompareRound();
  }

  handleDiceCompareMessage(ws, session, msg, me) {
    if (msg.type === "startDiceCompare" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      if (this.players.size < DICECOMPARE_MIN_PLAYERS) return;
      this.phase = "playing";
      this.dcFlushEnabled = !!msg.flushEnabled;
      this.dcRound = 0;
      this.dcRoundLog = [];
      for (const p of this.players.values()) p.drinks = 0;
      this.startDiceCompareRound();
      return;
    }

    if (msg.type === "selectDiceCompareKeep" && this.phase === "playing" && this.dcPhase === "selecting") {
      const dice = me.dice || [];
      const indices = Array.isArray(msg.keepIndices)
        ? [...new Set(msg.keepIndices.map((n) => Math.floor(Number(n))))].filter((n) => n >= 0 && n < dice.length)
        : [];
      me.dcKeepIndices = indices;
      const allReady = [...this.players.values()].every((p) => p.dcKeepIndices !== null);
      if (allReady) {
        this.resolveDiceCompareSelections();
        return;
      }
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "endDiceCompareGame" && session.id === this.hostId && this.phase === "playing") {
      this.phase = "ended";
      this.broadcast(this.publicState());
      return;
    }
  }

  // ---------------- seven gates (過七關) — 喝酒遊戲：撲克牌篇，個人翻牌猜大小挑戰 ----------------
  // 沒有輪流制，房間裡每個人隨時都能自己翻牌——這款的核心不是玩家互相比拼，是每個人各自對抗一副
  // 52張牌的機率遊戲，房主只負責開場/收尾，不介入個別玩家的挑戰進度

  // 過七關沒有輪流制，每個人(含機器人)各玩各的——鏡射client端soloScheduleSgBotOne()：每隻機器人
  // 各自一條持續運作的排程鏈，還沒翻牌就先翻、有牌就猜一次，猜完排下一次動作，直到自己結束挑戰
  // (過關或放棄)才自然停止，不用像其他遊戲那樣等別人。這款client端也沒有幫bot自動重新挑戰的邏輯
  // (sgRestart只有真人自己按按鈕才會觸發)，這裡完全比照，機器人結束一次挑戰後就不會再動了。
  scheduleSevenGatesBotOne(botId) {
    const fakeWs = this.botSockets?.get(botId);
    if (!fakeWs) return;
    setTimeout(() => {
      if (this.gameType !== "sevengates" || this.phase !== "playing" || !this.botSockets || !this.botSockets.has(botId)) return;
      const p = this.players.get(botId);
      if (!p || p.sgFinished) return;
      if (!p.sgCurrentCard) {
        this.onMessage(fakeWs, { type: "sgFlipFirst" });
      } else {
        const card = p.sgCurrentCard;
        const direction = card.rank < 7 ? "high" : card.rank > 7 ? "low" : Math.random() < 0.5 ? "high" : "low";
        this.onMessage(fakeWs, { type: "sgGuess", direction });
      }
      const updated = this.players.get(botId);
      if (updated && !updated.sgFinished) this.scheduleSevenGatesBotOne(botId);
    }, 900 + Math.random() * 1200);
  }

  scheduleSevenGatesBots() {
    if (!this.botSockets || !this.botSockets.size) return;
    for (const botId of this.botSockets.keys()) this.scheduleSevenGatesBotOne(botId);
  }

  handleSevenGatesMessage(ws, session, msg, me) {
    if (msg.type === "startSevenGates" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      this.phase = "playing";
      // 開新的一場整局重置每個人的挑戰進度跟累計罰酒(不像sgRestart那樣保留罰酒——這是全新一晚的開始)
      for (const p of this.players.values()) {
        p.sgDeck = [];
        p.sgCurrentCard = null;
        p.sgStreak = 0;
        p.sgDrinks = 0;
        p.sgQuitPenalty = 0;
        p.sgFinished = false;
        p.sgWon = false;
      }
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleSevenGatesBots();
      return;
    }

    if (this.phase !== "playing") return;

    // 翻開第一張牌：只是設定比較基準，不算猜測、不會影響任何分數
    if (msg.type === "sgFlipFirst") {
      if (me.sgFinished || me.sgCurrentCard) return; // 已經有基準牌了，不能重翻
      if (!me.sgDeck || me.sgDeck.length === 0) me.sgDeck = buildSevenGatesDeck();
      me.sgCurrentCard = me.sgDeck.pop();
      this.broadcast(this.publicState());
      return;
    }

    // 猜下一張比現在這張大還是小：牌庫抽完了就當場重新洗一副全新的續抽，理由是這是「一直挑戰到成功
    // 或放棄為止」的無限次挑戰，不該被52張牌用完這種技術限制打斷
    if (msg.type === "sgGuess") {
      if (me.sgFinished || !me.sgCurrentCard) return;
      const direction = msg.direction === "high" ? "high" : msg.direction === "low" ? "low" : null;
      if (!direction) return;
      if (!me.sgDeck || me.sgDeck.length === 0) me.sgDeck = buildSevenGatesDeck();
      const previousCard = me.sgCurrentCard;
      const nextCard = me.sgDeck.pop();
      let hit;
      if (nextCard.rank === previousCard.rank) hit = false; // 平手也算失敗
      else hit = direction === "high" ? nextCard.rank > previousCard.rank : nextCard.rank < previousCard.rank;

      if (hit) {
        me.sgStreak = (me.sgStreak || 0) + 1;
        if (me.sgStreak >= SEVENGATES_TARGET_STREAK) {
          me.sgFinished = true;
          me.sgWon = true;
        }
      } else {
        me.sgStreak = 0;
        me.sgDrinks = (me.sgDrinks || 0) + 1;
      }
      me.sgCurrentCard = nextCard; // 不管猜對猜錯，剛翻出來的牌都變成下一次比較的基準

      // 只私訊回傳給猜測的本人，不廣播給全場——這款遊戲沒有輪流制、每個人各自獨立猜牌，如果跟其他
      // 訊息一樣廣播出去，房間裡人一多、大家出手頻率一快，會變成A的結果彈窗一直被B、C…的結果洗掉，
      // 每個人都被別人的節奏打斷、自己的彈窗點不到(使用者實際回報的bug)。其他人的進度本來就會持續
      // 顯示在publicState()的玩家卡片(連勝進度/已罰杯數)，不需要再額外用全螢幕彈窗互相干擾。
      this.send(ws, {
        type: "sgGuessReveal",
        playerId: session.id,
        playerName: me.name,
        previousCard,
        nextCard,
        direction,
        hit,
        streakAfter: me.sgStreak,
        drinksAfter: me.sgDrinks,
        finished: me.sgFinished,
        won: me.sgWon,
      });
      this.broadcast(this.publicState());
      return;
    }

    // 放棄挑戰：自己隨時可以按，額外罰SEVENGATES_GIVEUP_PENALTY杯(shot)，跟一般猜錯罰的一杯是不同單位
    if (msg.type === "sgGiveUp") {
      if (me.sgFinished) return;
      me.sgFinished = true;
      me.sgWon = false;
      me.sgQuitPenalty = SEVENGATES_GIVEUP_PENALTY;
      this.broadcast(this.publicState());
      return;
    }

    // 已經結束(成功過關或放棄)的人可以自己選擇再挑戰一次——沿用同一場遊戲累計的罰酒/放棄罰(不歸零，
    // 這是同一晚持續累計的總帳)，只重置這次挑戰本身的進度(牌庫/基準牌/連勝)
    if (msg.type === "sgRestart") {
      if (!me.sgFinished) return;
      // 刻意不動me.sgDeck——牌庫是連續的，重置(不管是過關成功還是放棄)不會把剛才用過的牌洗回去，
      // 要一路抽到52張真的用完了才會自動重洗一副全新的(見上面sgGuess的邏輯)，這樣才符合真實翻牌的直覺
      me.sgCurrentCard = null;
      me.sgStreak = 0;
      me.sgFinished = false;
      me.sgWon = false;
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "endSevenGates" && session.id === this.hostId) {
      this.phase = "ended";
      this.broadcast(this.publicState());
      return;
    }
  }

  // ---------------- bad luck three (倒楣三) — 喝酒遊戲：骰子篇第五款 ----------------
  // 完整規則說明見上面buildSevenGatesDeck()後面那段常數區的註解。倒楣三是free-for-all party遊戲，
  // 沒有大廳自願參選機制，機器人開局就上桌，輪到自己時擲骰即可；決定倒楣三/正式擲骰/指定他人喝
  // 三種行動都是事件觸發(不用持續tick)，跟indianpoker/numberattack同一套「每次換手後檢查一次
  // 現在該不該排程機器人動作」設計。

  // 輪到機器人擲骰(不管是「決定倒楣三」階段的1顆骰子，還是「正式擲骰」階段的2顆骰子)——這裡
  // 不處理「指定他人喝」，那個由scheduleBadLuckThreeBotDesignate()另外負責，避免同一支函式要
  // 判斷太多種情境
  scheduleBadLuckThreeBotMove() {
    if (!this.botSockets || !this.botSockets.size || this.bt3PendingDesignateRollerId) return;
    if (!this.bt3TurnOrder.length) return;
    const turnId = this.bt3TurnOrder[this.bt3TurnIndex % this.bt3TurnOrder.length];
    const fakeWs = this.botSockets.get(turnId);
    if (!fakeWs) return;
    setTimeout(() => {
      if (this.gameType !== "badluckthree" || this.phase !== "playing" || this.bt3PendingDesignateRollerId) return;
      if (!this.bt3TurnOrder.length || this.bt3TurnOrder[this.bt3TurnIndex % this.bt3TurnOrder.length] !== turnId) return;
      if (!this.bt3GhostId) this.onMessage(fakeWs, { type: "bt3RollForGhost" });
      else this.onMessage(fakeWs, { type: "bt3Roll" });
    }, 700 + Math.random() * 900);
  }

  // 對子/雙3之後，如果輪到指定他人喝的是機器人——隨機挑一位除了自己以外的玩家，不做任何策略判斷，
  // 跟這個專案其他「機器人被要求做選擇」的邏輯一致(單純練習用的隨機決策，不是真的AI)
  scheduleBadLuckThreeBotDesignate() {
    if (!this.botSockets || !this.botSockets.size) return;
    const rollerId = this.bt3PendingDesignateRollerId;
    if (!rollerId) return;
    const fakeWs = this.botSockets.get(rollerId);
    if (!fakeWs) return; // 指定的人是真人，等他自己在畫面上點選，機器人不用介入
    setTimeout(() => {
      if (this.gameType !== "badluckthree" || this.phase !== "playing" || this.bt3PendingDesignateRollerId !== rollerId) return;
      const others = [...this.players.keys()].filter((id) => id !== rollerId);
      if (!others.length) return;
      const targetId = others[Math.floor(Math.random() * others.length)];
      this.onMessage(fakeWs, { type: "bt3Designate", targetId });
    }, 700 + Math.random() * 900);
  }

  handleBadLuckThreeMessage(ws, session, msg, me) {
    if (msg.type === "startBadLuckThree" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      if (this.players.size < BADLUCKTHREE_MIN_PLAYERS) return;
      this.phase = "playing";
      this.bt3TurnOrder = [...this.players.keys()].sort(() => Math.random() - 0.5);
      this.bt3TurnIndex = 0;
      this.bt3GhostId = null;
      this.bt3DetermineLog = [];
      this.bt3RollLog = [];
      this.bt3PendingDesignateRollerId = null;
      this.bt3PendingDesignateReason = null;
      for (const p of this.players.values()) p.drinks = 0;
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleBadLuckThreeBotMove();
      return;
    }

    if (this.phase !== "playing") return;

    // 決定階段：輪到的人擲1顆骰子，擲到3點就變成倒楣三/鬼，正式擲骰從他的下家開始；沒擲到3就換
    // 下一位繼續擲，一直循環到有人擲到3為止(平均約6次，不會卡住)
    if (msg.type === "bt3RollForGhost") {
      if (this.bt3GhostId) return; // 已經決定過了，這個訊息之後不會再有作用
      if (!this.bt3TurnOrder.length || this.bt3TurnOrder[this.bt3TurnIndex % this.bt3TurnOrder.length] !== session.id) return;
      const value = 1 + Math.floor(Math.random() * 6);
      this.bt3DetermineLog = [{ playerId: session.id, playerName: me.name, value }, ...this.bt3DetermineLog];
      if (value === 3) {
        this.bt3GhostId = session.id;
        const ghostIdx = this.bt3TurnOrder.indexOf(session.id);
        this.bt3TurnIndex = (ghostIdx + 1) % this.bt3TurnOrder.length; // 正式擲骰從倒楣三的下家開始
        this.broadcast({ type: "bt3GhostDecided", ghostId: session.id, ghostName: me.name });
      } else {
        this.bt3TurnIndex = (this.bt3TurnIndex + 1) % this.bt3TurnOrder.length;
      }
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleBadLuckThreeBotMove();
      return;
    }

    if (!this.bt3GhostId) return; // 倒楣三還沒決定出來，以下訊息都還不能用

    // 正式擲骰：輪到的人擲2顆骰子，依和/對子規則套用效果——這三條和的規則(7/8/9)各自獨立判定、
    // 互不衝突，只要符合就各自生效(例如擲出3+4=7只會觸發「上家喝」，不會因為骰子裡有3而額外觸發
    // 什麼，因為使用者提供的規則裡沒有「任一顆骰子是3」這種通用觸發條件，只有雙3這個特例)
    if (msg.type === "bt3Roll") {
      if (this.bt3PendingDesignateRollerId) return; // 還有人沒指定完，暫停其他人的擲骰行動
      if (!this.bt3TurnOrder.length || this.bt3TurnOrder[this.bt3TurnIndex % this.bt3TurnOrder.length] !== session.id) return;
      const a = 1 + Math.floor(Math.random() * 6);
      const b = 1 + Math.floor(Math.random() * 6);
      const sum = a + b;
      const isPair = a === b;
      const isGhostPair = a === 3 && b === 3;
      const n = this.bt3TurnOrder.length;
      const myIdx = this.bt3TurnOrder.indexOf(session.id);
      const upstreamId = this.bt3TurnOrder[(myIdx - 1 + n) % n]; // 上家：座位順序中排在自己前一位
      const downstreamId = this.bt3TurnOrder[(myIdx + 1) % n]; // 下家：座位順序中排在自己後一位
      const effects = [];

      if (sum === 7) {
        const p = this.players.get(upstreamId);
        p.drinks = (p.drinks || 0) + 1;
        effects.push({ type: "upstream", targetId: upstreamId, targetName: p.name, amount: 1 });
      }
      if (sum === 8) {
        const p = this.players.get(downstreamId);
        p.drinks = (p.drinks || 0) + 1;
        effects.push({ type: "downstream", targetId: downstreamId, targetName: p.name, amount: 1 });
      }
      if (sum === 9) {
        me.drinks = (me.drinks || 0) + 1;
        effects.push({ type: "self", targetId: session.id, targetName: me.name, amount: 1 });
      }
      if (isGhostPair) {
        const ghost = this.players.get(this.bt3GhostId);
        ghost.drinks = (ghost.drinks || 0) + 2;
        effects.push({ type: "ghostPair", targetId: this.bt3GhostId, targetName: ghost.name, amount: 2 });
      }

      const needsDesignate = isPair; // 一般對子、雙3都要再指定一人——雙3是疊加在「鬼喝2杯」之上，不是取代
      this.bt3RollLog = [
        { playerId: session.id, playerName: me.name, dice: [a, b], sum, isPair, isGhostPair, effects, pendingDesignate: needsDesignate },
        ...this.bt3RollLog,
      ];

      if (needsDesignate) {
        this.bt3PendingDesignateRollerId = session.id;
        this.bt3PendingDesignateReason = isGhostPair ? "ghostPair" : "pair";
        this.broadcast(this.publicState());
        if (this.botSockets && this.botSockets.size > 0) this.scheduleBadLuckThreeBotDesignate();
        return; // 先不推進turnIndex，等指定完再推進到下一位
      }

      this.bt3TurnIndex = (this.bt3TurnIndex + 1) % this.bt3TurnOrder.length;
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleBadLuckThreeBotMove();
      return;
    }

    // 對子/雙3之後指定他人喝：只有剛才擲出對子的那個人能指定，且不能指定自己(使用者原文是「指定
    // 『他人』」，明確排除自己)——指定完才推進到下一位擲骰
    if (msg.type === "bt3Designate") {
      if (this.bt3PendingDesignateRollerId !== session.id) return;
      const target = this.players.get(msg.targetId);
      if (!target || msg.targetId === session.id) return;
      target.drinks = (target.drinks || 0) + 1;
      if (this.bt3RollLog[0] && this.bt3RollLog[0].playerId === session.id) {
        this.bt3RollLog[0].effects.push({ type: "designated", targetId: msg.targetId, targetName: target.name, amount: 1 });
        this.bt3RollLog[0].pendingDesignate = false;
      }
      this.bt3PendingDesignateRollerId = null;
      this.bt3PendingDesignateReason = null;
      this.bt3TurnIndex = (this.bt3TurnIndex + 1) % this.bt3TurnOrder.length;
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleBadLuckThreeBotMove();
      return;
    }

    // 這款遊戲沒有天然的結束條件(沒有固定局數、沒有淘汰)，房主隨時可以手動結束看喝酒排行榜，
    // 跟骰子吹牛/紅黑單雙大小/比大小同一套收工方式
    if (msg.type === "endBadLuckThree" && session.id === this.hostId) {
      this.phase = "ended";
      this.broadcast(this.publicState());
      return;
    }
  }

  // ---------------- brutal bowl (殘暴碗公) — 喝酒遊戲：骰子篇第六款 ----------------
  // 完整規則說明見上面BRUTALBOWL_MIN_PLAYERS那段常數區的註解。

  brutalBowlPublicState() {
    const currentTurnId = this.bbTurnOrder.length ? this.bbTurnOrder[this.bbTurnIndex % this.bbTurnOrder.length] : null;
    return {
      type: "state",
      gameType: "brutalbowl",
      phase: this.phase,
      hostId: this.hostId,
      diceCount: this.bbDiceCount,
      turnOrder: this.bbTurnOrder,
      currentTurnId,
      currentTurnName: currentTurnId ? this.players.get(currentTurnId)?.name || "?" : null,
      roundLog: this.bbRoundLog,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        drinks: p.drinks || 0,
        gems: p.gems || 0,
      })),
    };
  }

  // 機器人隨機喊號——骰子結果純運氣，喊哪個號碼期望值都一樣，不用做任何策略判斷
  scheduleBrutalBowlBotMove() {
    if (!this.botSockets || !this.botSockets.size || !this.bbTurnOrder.length) return;
    const turnId = this.bbTurnOrder[this.bbTurnIndex % this.bbTurnOrder.length];
    const fakeWs = this.botSockets.get(turnId);
    if (!fakeWs) return;
    setTimeout(() => {
      if (this.gameType !== "brutalbowl" || this.phase !== "playing" || !this.bbTurnOrder.length) return;
      if (this.bbTurnOrder[this.bbTurnIndex % this.bbTurnOrder.length] !== turnId) return;
      const number = 1 + Math.floor(Math.random() * 6);
      this.onMessage(fakeWs, { type: "bbCallAndRoll", number });
    }, 700 + Math.random() * 900);
  }

  handleBrutalBowlMessage(ws, session, msg, me) {
    if (msg.type === "startBrutalBowl" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      if (this.players.size < BRUTALBOWL_MIN_PLAYERS) return;
      this.phase = "playing";
      this.bbTurnOrder = [...this.players.keys()].sort(() => Math.random() - 0.5);
      this.bbTurnIndex = 0;
      this.bbDiceCount = 1;
      this.bbRoundLog = [];
      for (const p of this.players.values()) p.drinks = 0;
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleBrutalBowlBotMove();
      return;
    }

    if (this.phase !== "playing") return;

    // 喊號+自己擲骰是同一個動作：喊完立刻擲自己手上的骰子(顆數＝目前這一輪的bbDiceCount)，骰出
    // 幾顆等於喊的號碼，自己就喝幾杯——是喊號的人自己承擔風險，不是叫別人喝
    if (msg.type === "bbCallAndRoll") {
      if (!this.bbTurnOrder.length || this.bbTurnOrder[this.bbTurnIndex % this.bbTurnOrder.length] !== session.id) return;
      const number = Math.floor(Number(msg.number));
      if (!Number.isFinite(number) || number < 1 || number > 6) return;
      const dice = Array.from({ length: this.bbDiceCount }, () => 1 + Math.floor(Math.random() * 6));
      const matches = dice.filter((d) => d === number).length;
      me.drinks = (me.drinks || 0) + matches;
      this.bbRoundLog = [
        { playerId: session.id, playerName: me.name, calledNumber: number, diceCount: this.bbDiceCount, dice, matches },
        ...this.bbRoundLog,
      ];

      this.bbTurnIndex = (this.bbTurnIndex + 1) % this.bbTurnOrder.length;
      if (this.bbTurnIndex === 0) {
        // 全員都用目前這個骰子數輪完一次了，進入下一輪、骰子數+1；超過上限(7顆)代表7輪都跑完，
        // 遊戲自然結束(不用等房主手動收工，這是使用者確認過「1顆加到7顆」的明確終點)
        this.bbDiceCount += 1;
        if (this.bbDiceCount > BRUTALBOWL_MAX_DICE) {
          this.phase = "ended";
          this.broadcast(this.publicState());
          return;
        }
      }
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleBrutalBowlBotMove();
      return;
    }

    // 房主可以隨時提前手動結束，不用一定要跑滿7輪
    if (msg.type === "endBrutalBowl" && session.id === this.hostId) {
      this.phase = "ended";
      this.broadcast(this.publicState());
      return;
    }
  }

  // ---------------- brutal roulette (殘暴輪盤) — 喝酒遊戲：骰子篇第七款 ----------------

  brutalRoulettePublicState() {
    const currentTurnId = this.brTurnOrder.length ? this.brTurnOrder[this.brTurnIndex % this.brTurnOrder.length] : null;
    return {
      type: "state",
      gameType: "brutalroulette",
      phase: this.phase,
      hostId: this.hostId,
      turnOrder: this.brTurnOrder,
      currentTurnId,
      currentTurnName: currentTurnId ? this.players.get(currentTurnId)?.name || "?" : null,
      cupCounts: this.brCupCounts,
      threshold: this.brThreshold,
      roundLog: this.brRoundLog,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        drinks: p.drinks || 0,
        gems: p.gems || 0,
      })),
    };
  }

  scheduleBrutalRouletteBotMove() {
    if (!this.botSockets || !this.botSockets.size || !this.brTurnOrder.length) return;
    const turnId = this.brTurnOrder[this.brTurnIndex % this.brTurnOrder.length];
    const fakeWs = this.botSockets.get(turnId);
    if (!fakeWs) return;
    setTimeout(() => {
      if (this.gameType !== "brutalroulette" || this.phase !== "playing" || !this.brTurnOrder.length) return;
      if (this.brTurnOrder[this.brTurnIndex % this.brTurnOrder.length] !== turnId) return;
      this.onMessage(fakeWs, { type: "brRoll" });
    }, 700 + Math.random() * 900);
  }

  handleBrutalRouletteMessage(ws, session, msg, me) {
    if (msg.type === "startBrutalRoulette" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      if (this.players.size < BRUTALROULETTE_MIN_PLAYERS) return;
      const rawThreshold = Math.floor(Number(msg.threshold));
      this.brThreshold = Number.isFinite(rawThreshold)
        ? Math.min(BRUTALROULETTE_MAX_THRESHOLD, Math.max(1, rawThreshold))
        : BRUTALROULETTE_DEFAULT_THRESHOLD;
      this.phase = "playing";
      this.brTurnOrder = [...this.players.keys()].sort(() => Math.random() - 0.5);
      this.brTurnIndex = 0;
      this.brCupCounts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
      this.brRoundLog = [];
      for (const p of this.players.values()) p.drinks = 0;
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleBrutalRouletteBotMove();
      return;
    }

    if (this.phase !== "playing") return;

    if (msg.type === "brRoll") {
      if (!this.brTurnOrder.length || this.brTurnOrder[this.brTurnIndex % this.brTurnOrder.length] !== session.id) return;
      const value = 1 + Math.floor(Math.random() * 6);
      this.brCupCounts[value] = (this.brCupCounts[value] || 0) + 1;
      const reachedCount = this.brCupCounts[value];
      const busted = reachedCount >= this.brThreshold;
      if (busted) me.drinks = (me.drinks || 0) + 1;
      this.brRoundLog = [
        { playerId: session.id, playerName: me.name, value, cupCount: reachedCount, busted },
        ...this.brRoundLog,
      ];
      if (busted) this.brCupCounts[value] = 0; // 那個杯子喝掉了，歸零繼續玩
      this.brTurnIndex = (this.brTurnIndex + 1) % this.brTurnOrder.length;
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleBrutalRouletteBotMove();
      return;
    }

    if (msg.type === "endBrutalRoulette" && session.id === this.hostId) {
      this.phase = "ended";
      this.broadcast(this.publicState());
      return;
    }
  }

  // ---------------- brutal789 (殘暴789) — 喝酒遊戲：骰子篇第八款 ----------------

  brutal789PublicState() {
    const currentTurnId = this.b7TurnOrder.length ? this.b7TurnOrder[this.b7TurnIndex % this.b7TurnOrder.length] : null;
    return {
      type: "state",
      gameType: "brutal789",
      phase: this.phase,
      hostId: this.hostId,
      turnOrder: this.b7TurnOrder,
      currentTurnId,
      currentTurnName: currentTurnId ? this.players.get(currentTurnId)?.name || "?" : null,
      direction: this.b7Direction,
      cupAdds: this.b7CupAdds,
      rollLog: this.b7RollLog,
      pendingDesignateRollerId: this.b7PendingDesignateRollerId,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        drinks: p.drinks || 0,
        gems: p.gems || 0,
      })),
    };
  }

  scheduleBrutal789BotMove() {
    if (!this.botSockets || !this.botSockets.size || this.b7PendingDesignateRollerId) return;
    if (!this.b7TurnOrder.length) return;
    const turnId = this.b7TurnOrder[this.b7TurnIndex % this.b7TurnOrder.length];
    const fakeWs = this.botSockets.get(turnId);
    if (!fakeWs) return;
    setTimeout(() => {
      if (this.gameType !== "brutal789" || this.phase !== "playing" || this.b7PendingDesignateRollerId) return;
      if (!this.b7TurnOrder.length || this.b7TurnOrder[this.b7TurnIndex % this.b7TurnOrder.length] !== turnId) return;
      this.onMessage(fakeWs, { type: "b7Roll" });
    }, 700 + Math.random() * 900);
  }

  scheduleBrutal789BotDesignate() {
    if (!this.botSockets || !this.botSockets.size) return;
    const rollerId = this.b7PendingDesignateRollerId;
    if (!rollerId) return;
    const fakeWs = this.botSockets.get(rollerId);
    if (!fakeWs) return;
    setTimeout(() => {
      if (this.gameType !== "brutal789" || this.phase !== "playing" || this.b7PendingDesignateRollerId !== rollerId) return;
      const others = [...this.players.keys()].filter((id) => id !== rollerId);
      if (!others.length) return;
      const targetId = others[Math.floor(Math.random() * others.length)];
      this.onMessage(fakeWs, { type: "b7Designate", targetId });
    }, 700 + Math.random() * 900);
  }

  handleBrutal789Message(ws, session, msg, me) {
    if (msg.type === "startBrutal789" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      if (this.players.size < BRUTAL789_MIN_PLAYERS) return;
      this.phase = "playing";
      this.b7TurnOrder = [...this.players.keys()].sort(() => Math.random() - 0.5);
      this.b7TurnIndex = 0;
      this.b7Direction = 1;
      this.b7CupAdds = 0;
      this.b7RollLog = [];
      this.b7PendingDesignateRollerId = null;
      for (const p of this.players.values()) p.drinks = 0;
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleBrutal789BotMove();
      return;
    }

    if (this.phase !== "playing") return;

    // 和7/8/9三條規則各自獨立判定、可以疊加(例如4+4=8同時是對子，喝半杯+方向反轉都會發生)，
    // 跟倒楣三同一套「規則各自獨立、不互相取代」設計
    if (msg.type === "b7Roll") {
      if (this.b7PendingDesignateRollerId) return;
      if (!this.b7TurnOrder.length || this.b7TurnOrder[this.b7TurnIndex % this.b7TurnOrder.length] !== session.id) return;
      const a = 1 + Math.floor(Math.random() * 6);
      const b = 1 + Math.floor(Math.random() * 6);
      const sum = a + b;
      const isDoubleOne = a === 1 && b === 1;
      const isPair = a === b && !isDoubleOne; // 雙1是獨立特例，不算進「一般對子反轉」規則
      const effects = [];
      let selfDrank = false;

      if (sum === 7) {
        this.b7CupAdds += 1;
        effects.push({ type: "addCup" });
      }
      if (sum === 8) {
        me.drinks = (me.drinks || 0) + 0.5;
        effects.push({ type: "halfCup" });
        selfDrank = true;
      }
      if (sum === 9) {
        me.drinks = (me.drinks || 0) + 1;
        effects.push({ type: "fullCup" });
        selfDrank = true;
      }
      if (isPair) {
        this.b7Direction *= -1;
        effects.push({ type: "reverse" });
      }

      this.b7RollLog = [
        { playerId: session.id, playerName: me.name, dice: [a, b], sum, isPair, isDoubleOne, effects, pendingDesignate: isDoubleOne },
        ...this.b7RollLog,
      ];

      if (isDoubleOne) {
        this.b7PendingDesignateRollerId = session.id;
        this.broadcast(this.publicState());
        if (this.botSockets && this.botSockets.size > 0) this.scheduleBrutal789BotDesignate();
        return;
      }

      // 只要這次自己有喝到酒(骰到8或9)，同一個人要繼續擲(不推進turnIndex)；否則依目前方向換下一家
      if (!selfDrank) {
        const n = this.b7TurnOrder.length;
        const myIdx = this.b7TurnOrder.indexOf(session.id);
        this.b7TurnIndex = (((myIdx + this.b7Direction) % n) + n) % n;
      }
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleBrutal789BotMove();
      return;
    }

    // 擲出兩個1之後指定任一玩家喝完公杯：公杯累加多少次就要喝多少杯，喝完公杯歸零、換下一家
    // (不算「自己喝到酒」，所以照樣要換人，不會讓擲出雙1的人繼續擲)
    if (msg.type === "b7Designate") {
      if (this.b7PendingDesignateRollerId !== session.id) return;
      const target = this.players.get(msg.targetId);
      if (!target || msg.targetId === session.id) return;
      target.drinks = (target.drinks || 0) + this.b7CupAdds;
      if (this.b7RollLog[0] && this.b7RollLog[0].playerId === session.id) {
        this.b7RollLog[0].effects.push({ type: "designated", targetId: msg.targetId, targetName: target.name, amount: this.b7CupAdds });
        this.b7RollLog[0].pendingDesignate = false;
      }
      this.b7CupAdds = 0;
      this.b7PendingDesignateRollerId = null;
      const n = this.b7TurnOrder.length;
      const myIdx = this.b7TurnOrder.indexOf(session.id);
      this.b7TurnIndex = (((myIdx + this.b7Direction) % n) + n) % n;
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleBrutal789BotMove();
      return;
    }

    if (msg.type === "endBrutal789" && session.id === this.hostId) {
      this.phase = "ended";
      this.broadcast(this.publicState());
      return;
    }
  }

  // ---------------- brutal350 (殘暴350) — 喝酒遊戲：骰子篇第九款 ----------------

  brutal350PublicState() {
    return {
      type: "state",
      gameType: "brutal350",
      phase: this.phase,
      hostId: this.hostId,
      rollLog: this.b3RollLog,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        drinks: p.drinks || 0,
        gems: p.gems || 0,
      })),
    };
  }

  // 評分：1顆算100分、5顆算50分、其餘點數不計分——跟使用者確認過的門檻版本
  evalBrutal350Dice(dice) {
    let score = 0;
    let hasOneOrFive = false;
    let allOneOrFive = true;
    for (const d of dice) {
      if (d === 1) {
        score += 100;
        hasOneOrFive = true;
      } else if (d === 5) {
        score += 50;
        hasOneOrFive = true;
      } else {
        allOneOrFive = false;
      }
    }
    return { score, hasOneOrFive, allOneOrFive };
  }

  // 每隻機器人各自一條獨立的排程鏈，跟過七關的scheduleSevenGatesBotOne()同一套模式：沒有輪流制，
  // 機器人每隔一段時間自己主動擲一次，不用等別人
  scheduleBrutal350BotOne(botId) {
    const fakeWs = this.botSockets?.get(botId);
    if (!fakeWs) return;
    setTimeout(() => {
      if (this.gameType !== "brutal350" || this.phase !== "playing" || !this.botSockets || !this.botSockets.has(botId)) return;
      this.onMessage(fakeWs, { type: "b3Roll" });
      this.scheduleBrutal350BotOne(botId);
    }, 1500 + Math.random() * 2000);
  }

  scheduleBrutal350Bots() {
    if (!this.botSockets || !this.botSockets.size) return;
    for (const botId of this.botSockets.keys()) this.scheduleBrutal350BotOne(botId);
  }

  handleBrutal350Message(ws, session, msg, me) {
    if (msg.type === "startBrutal350" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      if (this.players.size < BRUTAL350_MIN_PLAYERS) return;
      this.phase = "playing";
      this.b3RollLog = [];
      for (const p of this.players.values()) p.drinks = 0;
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleBrutal350Bots();
      return;
    }

    if (this.phase !== "playing") return;

    // 沒有輪流制，任何人隨時可以擲——跟過七關一樣each人各玩各的。優先序：全部都是1/5或500分以上
    // (加酒，喝更多)＞完全沒有1沒有5(直接喝)＞有計分但沒滿350分(沒過關，喝)＞滿350分(過關不用喝)
    if (msg.type === "b3Roll") {
      const dice = Array.from({ length: BRUTAL350_DICE_COUNT }, () => 1 + Math.floor(Math.random() * 6));
      const { score, hasOneOrFive, allOneOrFive } = this.evalBrutal350Dice(dice);
      let tier;
      let drinkAmount;
      if (allOneOrFive || score >= BRUTAL350_EXTRA_THRESHOLD) {
        tier = "extra";
        drinkAmount = 2;
      } else if (!hasOneOrFive) {
        tier = "none";
        drinkAmount = 1;
      } else if (score < BRUTAL350_THRESHOLD) {
        tier = "fail";
        drinkAmount = 1;
      } else {
        tier = "pass";
        drinkAmount = 0;
      }
      me.drinks = (me.drinks || 0) + drinkAmount;
      this.b3RollLog = [{ playerId: session.id, playerName: me.name, dice, score, tier, drinkAmount }, ...this.b3RollLog];
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "endBrutal350" && session.id === this.hostId) {
      this.phase = "ended";
      this.broadcast(this.publicState());
      return;
    }
  }

  // ---------------- indian poker (印第安撲克) — 抓住小偷(S1E6) death match ----------------

  // 大廳階段：每隻機器人在3~9秒的隨機延遲後，如果候補淘汰者名額還沒滿2人，有50%機率自願參選——
  // 跟streak的scheduleStreakLobbyBots()同一套設計，讓真人玩家優先選擇要不要當候補淘汰者。
  scheduleIndianPokerLobbyBots() {
    if (!this.botSockets || !this.botSockets.size) return;
    for (const [botId, fakeWs] of this.botSockets.entries()) {
      const delay = 3000 + Math.random() * 6000;
      setTimeout(() => {
        if (this.gameType !== "indianpoker" || this.phase !== "lobby") return;
        const bot = this.players.get(botId);
        if (!bot || bot.ipIsCandidate) return;
        const count = [...this.players.values()].filter((p) => p.ipIsCandidate).length;
        if (count >= 2) return;
        if (Math.random() < 0.5) {
          this.onMessage(fakeWs, { type: "toggleCandidate" });
        }
      }, delay);
    }
  }

  // bot出招策略：完全鏡射client端soloDecideBotIndianPokerAction()——bot看得到的是「對方的牌」
  // (額頭牌的規則就是這樣，自己看不到自己的牌)，藉此間接推測自己的牌可能比較強或比較弱，這只是
  // 練習用的簡單啟發式邏輯，不是最佳策略。
  decideIndianPokerBotAction(botId) {
    const opponentId = this.ipCandidateIds.find((id) => id !== botId);
    const opponentCard = this.ipCards[opponentId];
    const toCall = Math.max(0, (this.ipBets[opponentId] || 0) - (this.ipBets[botId] || 0));
    if (opponentCard <= 3) {
      if (toCall === 0 || Math.random() < 0.7) return { action: "raise", amount: 1 + Math.floor(Math.random() * 4) };
      return { action: "call" };
    }
    if (opponentCard >= 8) {
      if (toCall > 0 && Math.random() < 0.5) return { action: "fold" };
      return { action: "call" };
    }
    if (toCall === 0 && Math.random() < 0.4) return { action: "raise", amount: 1 + Math.floor(Math.random() * 2) };
    return { action: "call" };
  }

  // 遊戲進行階段：跟indianpoker的輪流出招模型相符，只在「輪到機器人」的當下排一次延遲行動(不用
  // 像ones23那樣持續tick)，鏡射client端soloMaybeBotIndianPokerMove()的呼叫時機——在每次換手
  // (startIndianPokerRound開新一輪、或ipRaise把回合交給對方)之後呼叫這個函式檢查一次即可。
  scheduleIndianPokerBotMove() {
    if (!this.botSockets || !this.botSockets.size) return;
    const turnId = this.ipTurnId;
    if (!turnId || !this.botSockets.has(turnId)) return;
    const fakeWs = this.botSockets.get(turnId);
    setTimeout(() => {
      if (this.gameType !== "indianpoker" || this.phase !== "playing" || this.ipTurnId !== turnId) return;
      const decision = this.decideIndianPokerBotAction(turnId);
      if (decision.action === "fold") this.onMessage(fakeWs, { type: "ipFold" });
      else if (decision.action === "raise") this.onMessage(fakeWs, { type: "ipRaise", amount: decision.amount });
      else this.onMessage(fakeWs, { type: "ipCall" });
    }, 700 + Math.random() * 900);
  }

  handleIndianPokerMessage(ws, session, msg, me) {
    if (msg.type === "toggleCandidate" && (this.phase === "lobby" || this.phase === "ended")) {
      if (me.ipIsCandidate) {
        me.ipIsCandidate = false;
      } else {
        const count = [...this.players.values()].filter((p) => p.ipIsCandidate).length;
        if (count >= 2) return;
        me.ipIsCandidate = true;
      }
      this.broadcast(this.publicState());
      return;
    }

    // 開局前自行增減籌碼：只能調自己的、只有還沒開打(lobby/ended)才能調，下限1(至少要有籌碼才能上桌)，
    // 上限給個寬鬆的保底避免UI爆版；這是候補淘汰者自己的設定，不需要房主經手(跟adjustGems不同)
    if (msg.type === "adjustIpChips" && (this.phase === "lobby" || this.phase === "ended") && me.ipIsCandidate) {
      const delta = Math.floor(Number(msg.delta)) || 0;
      me.ipChips = Math.min(999, Math.max(1, (me.ipChips || INDIANPOKER_DEFAULT_CHIPS) + delta));
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "startIndianPoker" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      const candidateIds = [...this.players.entries()].filter(([, p]) => p.ipIsCandidate).map(([id]) => id);
      if (candidateIds.length !== 2) return;
      const isRematch = this.phase === "ended";
      if (isRematch) {
        // 「再開一局」：籌碼一律重置回預設的20，不沿用上一局打完剩下的數字，也不用房主先幫輸家補寶石
        for (const id of candidateIds) this.players.get(id).ipChips = INDIANPOKER_DEFAULT_CHIPS;
      }
      if (candidateIds.some((id) => (this.players.get(id).ipChips || 0) <= 0)) return; // 沒有籌碼就沒辦法上桌
      this.ipCandidateIds = candidateIds;
      this.ipRound = 0;
      this.ipRoundInBatch = 0;
      this.ipDeck = [];
      this.ipRoundLog = [];
      this.ipResult = null;
      this.ipCarryPot = 0;
      this.phase = "playing";
      this.startIndianPokerRound();
      return;
    }

    if (this.phase !== "playing" || !this.ipCandidateIds.includes(session.id)) return;
    if (session.id !== this.ipTurnId) return;
    const opponentId = this.ipCandidateIds.find((id) => id !== session.id);

    // 花籌碼延長思考時間：只有輪到自己才能按，每次花INDIANPOKER_EXTEND_COST個籌碼往後推
    // INDIANPOKER_EXTEND_MS，沒有次數上限(只要籌碼夠)
    if (msg.type === "ipExtendTime") {
      if ((me.ipChips || 0) < INDIANPOKER_EXTEND_COST) return;
      me.ipChips -= INDIANPOKER_EXTEND_COST;
      this.ipTurnEndsAt = (this.ipTurnEndsAt || Date.now()) + INDIANPOKER_EXTEND_MS;
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "ipFold") {
      this.resolveIndianPokerRound({ folded: session.id, auto: !!msg.auto });
      return;
    }

    if (msg.type === "ipCall") {
      const toCall = Math.max(0, (this.ipBets[opponentId] || 0) - (this.ipBets[session.id] || 0));
      const pay = Math.min(toCall, me.ipChips || 0);
      this.ipBets[session.id] = (this.ipBets[session.id] || 0) + pay;
      me.ipChips = (me.ipChips || 0) - pay;
      this.resolveIndianPokerRound({ showdown: true });
      return;
    }

    if (msg.type === "ipRaise") {
      const toCall = Math.max(0, (this.ipBets[opponentId] || 0) - (this.ipBets[session.id] || 0));
      const extra = Math.max(1, Math.floor(Number(msg.amount)) || 0);
      const wanted = toCall + extra;
      const pay = Math.min(wanted, me.ipChips || 0);
      if (pay <= toCall) return; // 手上的籌碼連跟注都不夠了，這種情況只能call(等同全下跟注)或fold，不能再加碼
      this.ipBets[session.id] = (this.ipBets[session.id] || 0) + pay;
      me.ipChips = (me.ipChips || 0) - pay;
      this.ipTurnId = opponentId;
      this.ipTurnEndsAt = Date.now() + INDIANPOKER_THINK_MS; // 換對方行動，重新給一輪完整的思考時間
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleIndianPokerBotMove();
      return;
    }
  }

  // 開新一輪：發牌(額頭牌，自己看不到，只有對方看得到)、收底注、重置這一輪的下注(以雙方底注起算)、
  // 決定誰先行動(輪流換人，不固定同一人先手)——滿10輪(20張牌剛好發完，2張/輪×10輪)就重新洗一副新牌，
  // 符合原始節目「牌算光了才會知道新牌局要重新算牌」的設計，也是原作策略段落提到「數牌」可行的原因
  startIndianPokerRound() {
    this.ipRound += 1;
    this.ipRoundInBatch += 1;
    if (this.ipRoundInBatch > 10 || this.ipDeck.length < 2) {
      this.ipDeck = buildIndianPokerDeck();
      this.ipRoundInBatch = 1;
    }
    const [aId, bId] = this.ipCandidateIds;
    const aCard = this.ipDeck.pop();
    const bCard = this.ipDeck.pop();
    this.ipCards = { [aId]: aCard, [bId]: bCard };
    // 底注：雙方各自動投入INDIANPOKER_ANTE，直接算進這輪一開始的底池(籌碼不夠底注的話就投入僅剩的全部，
    // 等同全下——理論上不會發生，因為上一輪結算後籌碼歸零就已經finishIndianPoker，不會再開新的一輪)
    const aP = this.players.get(aId);
    const bP = this.players.get(bId);
    const aAnte = Math.min(INDIANPOKER_ANTE, aP.ipChips || 0);
    const bAnte = Math.min(INDIANPOKER_ANTE, bP.ipChips || 0);
    aP.ipChips = (aP.ipChips || 0) - aAnte;
    bP.ipChips = (bP.ipChips || 0) - bAnte;
    this.ipBets = { [aId]: aAnte, [bId]: bAnte };
    this.ipTurnId = this.ipRound % 2 === 1 ? aId : bId;
    this.ipTurnEndsAt = Date.now() + INDIANPOKER_THINK_MS;

    for (const [pws, psession] of this.sessions.entries()) {
      if (psession.id === aId) this.send(pws, { type: "yourIndianPokerView", opponentCard: bCard });
      else if (psession.id === bId) this.send(pws, { type: "yourIndianPokerView", opponentCard: aCard });
    }
    this.broadcast(this.publicState());
    if (this.botSockets && this.botSockets.size > 0) this.scheduleIndianPokerBotMove();
  }

  // 結算這一輪：棄牌→對方直接贏走底池(棄牌者若剛好手上是10，另外賠10籌碼罰款，開牌那一刻才知道)；
  // 比大小→大的贏走底池(含之前平手累積的carryPot)；平手→底池不分配，留到下一輪繼續累加。
  // 廣播一則獨立的「這輪結果」公告(比照這個專案其他遊戲的xxxReveal模式)，雙方的牌在這一刻才公開，
  // 再檢查有沒有人籌碼歸零，歸零就整場死亡競賽結束，否則自動開下一輪
  resolveIndianPokerRound({ folded, showdown, auto }) {
    const [aId, bId] = this.ipCandidateIds;
    const pot = (this.ipBets[aId] || 0) + (this.ipBets[bId] || 0);
    let winnerId = null;
    let loserId = null;
    let tie = false;
    let tenPenalty = 0;
    let awarded = 0; // 贏家實際拿到的總數——跟pot不一樣，因為可能還含上一輪平手留下來的carryPot

    if (folded) {
      loserId = folded;
      winnerId = folded === aId ? bId : aId;
      const loserP = this.players.get(loserId);
      if (this.ipCards[loserId] === 10) {
        tenPenalty = Math.min(10, loserP.ipChips || 0);
        loserP.ipChips = (loserP.ipChips || 0) - tenPenalty;
        const winnerP = this.players.get(winnerId);
        winnerP.ipChips = (winnerP.ipChips || 0) + tenPenalty;
      }
      awarded = pot + tenPenalty;
      this.players.get(winnerId).ipChips = (this.players.get(winnerId).ipChips || 0) + pot;
    } else {
      const aCard = this.ipCards[aId];
      const bCard = this.ipCards[bId];
      if (aCard === bCard) {
        tie = true;
        this.ipCarryPot += pot;
      } else {
        winnerId = aCard > bCard ? aId : bId;
        loserId = winnerId === aId ? bId : aId;
        awarded = pot + this.ipCarryPot;
        this.players.get(winnerId).ipChips = (this.players.get(winnerId).ipChips || 0) + awarded;
        this.ipCarryPot = 0;
      }
    }

    const roundSummary = {
      round: this.ipRound,
      aId,
      bId,
      aName: this.players.get(aId)?.name || "?",
      bName: this.players.get(bId)?.name || "?",
      cardA: this.ipCards[aId],
      cardB: this.ipCards[bId],
      pot,
      awarded,
      folded: folded || null,
      autoFolded: !!(folded && auto),
      winnerId,
      loserId,
      tie,
      tenPenalty,
    };
    this.ipRoundLog = [roundSummary, ...this.ipRoundLog];
    this.broadcast({ type: "indianPokerRoundReveal", ...roundSummary });

    const aChips = this.players.get(aId).ipChips || 0;
    const bChips = this.players.get(bId).ipChips || 0;
    if (aChips <= 0 || bChips <= 0) {
      this.finishIndianPoker();
    } else {
      this.startIndianPokerRound();
    }
  }

  finishIndianPoker() {
    this.phase = "ended";
    const [aId, bId] = this.ipCandidateIds;
    const aChips = this.players.get(aId).ipChips || 0;
    const bChips = this.players.get(bId).ipChips || 0;
    const winnerId = aChips > bChips ? aId : bId;
    const loserId = winnerId === aId ? bId : aId;
    this.ipResult = {
      winnerId,
      loserId,
      winnerName: this.players.get(winnerId)?.name || "?",
      loserName: this.players.get(loserId)?.name || "?",
    };
    this.broadcast({ type: "indianPokerResult", ...this.ipResult });
    this.broadcast(this.publicState());
  }

  // ---------------- number attack (數字攻防 death match) ----------------

  // 大廳階段：跟indianpoker/streak同一套「機器人3~9秒隨機延遲、50%機率自願參選、優先讓真人選」設計
  scheduleNumberAttackLobbyBots() {
    if (!this.botSockets || !this.botSockets.size) return;
    for (const [botId, fakeWs] of this.botSockets.entries()) {
      const delay = 3000 + Math.random() * 6000;
      setTimeout(() => {
        if (this.gameType !== "numberattack" || this.phase !== "lobby") return;
        const bot = this.players.get(botId);
        if (!bot || bot.naIsCandidate) return;
        const count = [...this.players.values()].filter((p) => p.naIsCandidate).length;
        if (count >= 2) return;
        if (Math.random() < 0.5) {
          this.onMessage(fakeWs, { type: "toggleCandidate" });
        }
      }, delay);
    }
  }

  // bot下注策略：完全鏡射client端soloDecideBotNaBet()——小賭怡情居多，偶爾下重注
  decideNaBotBet(botId) {
    const gold = this.players.get(botId)?.naGold || 0;
    const maxSensible = Math.min(gold, 8);
    return Math.floor(Math.random() * (maxSensible + 1));
  }

  // bot出牌策略：完全鏡射client端soloBotChooseNaCard()——攻擊方下注比例越高，越傾向出手上較大的牌搏一把；
  // 防守方則隨機決定要不要拿大牌硬擋
  decideNaBotCard(botId, isAttacker) {
    const hand = isAttacker ? this.naAttackerHandLeft : this.naDefenderHandLeft;
    const sorted = [...hand].sort((a, b) => a - b);
    const bet = this.naCurrentBet || 0;
    if (bet === 0) return sorted[0];
    if (isAttacker) {
      const gold = this.players.get(botId)?.naGold || 1;
      const highRatio = Math.min(1, bet / Math.max(1, gold));
      const idx = Math.min(sorted.length - 1, Math.floor(highRatio * sorted.length));
      return sorted[sorted.length - 1 - idx];
    }
    const idx = Math.min(sorted.length - 1, Math.floor(Math.random() * Math.ceil(sorted.length / 2)));
    return sorted[sorted.length - 1 - idx];
  }

  // 遊戲進行階段：跟indianpoker一樣是事件觸發、不是持續tick——每次「需要有人下注」或「需要有人出牌」
  // 的狀態一改變(開局、下注後、每個小回合解算後、進新階段)就呼叫這個函式檢查一次，攻擊方/防守方
  // 可能同時都是機器人(這時兩邊各自獨立排程出牌，不用互相等待)。
  maybeScheduleNumberAttackBotMoves() {
    if (!this.botSockets || !this.botSockets.size) return;
    if (this.naCurrentBet === null) {
      if (this.naAttackerId && this.botSockets.has(this.naAttackerId)) {
        this.scheduleNaBotBet(this.naAttackerId);
      }
      return;
    }
    for (const side of [this.naAttackerId, this.naDefenderId]) {
      if (side && this.botSockets.has(side) && this.naSubmittedCards[side] === undefined) {
        this.scheduleNaBotCard(side);
      }
    }
  }

  scheduleNaBotBet(botId) {
    const fakeWs = this.botSockets.get(botId);
    if (!fakeWs) return;
    setTimeout(() => {
      if (this.gameType !== "numberattack" || this.phase !== "playing" || this.naCurrentBet !== null || this.naAttackerId !== botId) return;
      this.onMessage(fakeWs, { type: "naDeclareBet", amount: this.decideNaBotBet(botId) });
    }, 500 + Math.random() * 700);
  }

  scheduleNaBotCard(botId) {
    const fakeWs = this.botSockets.get(botId);
    if (!fakeWs) return;
    setTimeout(() => {
      if (this.gameType !== "numberattack" || this.phase !== "playing" || this.naCurrentBet === null || this.naSubmittedCards[botId] !== undefined) return;
      const isAttacker = botId === this.naAttackerId;
      this.onMessage(fakeWs, { type: "naPlayCard", value: this.decideNaBotCard(botId, isAttacker) });
    }, 500 + Math.random() * 700);
  }

  handleNumberAttackMessage(ws, session, msg, me) {
    if (msg.type === "toggleCandidate" && (this.phase === "lobby" || this.phase === "ended")) {
      if (me.naIsCandidate) {
        me.naIsCandidate = false;
      } else {
        const count = [...this.players.values()].filter((p) => p.naIsCandidate).length;
        if (count >= 2) return;
        me.naIsCandidate = true;
      }
      this.broadcast(this.publicState());
      return;
    }

    // 開局前自行增減金幣：只能調自己的、只有還沒開打(lobby/ended)才能調，下限1(至少要有金幣才能上桌)，
    // 上限給個寬鬆的保底避免UI爆版——完全比照indianpoker的adjustIpChips
    if (msg.type === "adjustNaGold" && (this.phase === "lobby" || this.phase === "ended") && me.naIsCandidate) {
      const delta = Math.floor(Number(msg.delta)) || 0;
      me.naGold = Math.min(999, Math.max(1, (me.naGold || NUMBERATTACK_DEFAULT_GOLD) + delta));
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "startNumberAttack" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      const candidateIds = [...this.players.entries()].filter(([, p]) => p.naIsCandidate).map(([id]) => id);
      if (candidateIds.length !== 2) return;
      const isRematch = this.phase === "ended";
      if (isRematch) {
        // 「再開一局」：金幣一律重置回預設的20，不沿用上一局打完的數字——跟indianpoker的「再開一局」邏輯一致
        for (const id of candidateIds) this.players.get(id).naGold = NUMBERATTACK_DEFAULT_GOLD;
      }
      if (candidateIds.some((id) => (this.players.get(id).naGold || 0) <= 0)) return; // 沒有金幣就沒辦法上桌
      this.naCandidateIds = candidateIds;
      // 誰先攻擊：使用者規則沒有指定，隨機決定，跟這個專案其他「誰先手」隨機的慣例一致(例如streak的
      // 挑戰順序、yutstrategy的隊伍順序)——兩階段結束後角色一定各當過一次攻擊方，起手隨機不影響公平性
      const shuffled = [...candidateIds].sort(() => Math.random() - 0.5);
      this.naAttackerId = shuffled[0];
      this.naDefenderId = shuffled[1];
      this.naPhaseNum = 1;
      this.naAttackerHandLeft = [...NUMBERATTACK_CARD_VALUES];
      this.naDefenderHandLeft = [...NUMBERATTACK_CARD_VALUES];
      this.naCurrentBet = null;
      this.naSubmittedCards = {};
      this.naSubRoundNum = 0;
      this.naRoundLog = [];
      this.naResult = null;
      this.phase = "playing";
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.maybeScheduleNumberAttackBotMoves();
      return;
    }

    if (this.phase !== "playing" || !this.naCandidateIds.includes(session.id)) return;

    // 攻擊方公開下注：下限0、上限是攻擊方自己「目前」的金幣總額，每個小回合都要重新下注一次
    // (this.naCurrentBet===null代表這個小回合還沒下注，下注一次就鎖定，不能中途反悔更改)
    if (msg.type === "naDeclareBet" && session.id === this.naAttackerId && this.naCurrentBet === null) {
      const amount = Math.floor(Number(msg.amount));
      const gold = this.players.get(this.naAttackerId).naGold || 0;
      if (!Number.isFinite(amount) || amount < 0 || amount > gold) return;
      this.naCurrentBet = amount;
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.maybeScheduleNumberAttackBotMoves();
      return;
    }

    // 快捷操作：攻擊方在還沒下注的空檔(小回合之間)可以直接省略接下來的所有進攻輪次，等同接下來全部
    // 下注0元、牌照樣正常消耗——不影響金幣(下注0元贏輸都是0)，純粹跳過UI上一輪一輪確認的麻煩
    if (msg.type === "naSkipRemaining" && session.id === this.naAttackerId && this.naCurrentBet === null) {
      this.performNaSkip(false);
      return;
    }

    // 雙方同時暗出一張牌：一定要先下注完(this.naCurrentBet!==null)才能出牌，出過的牌從自己的手牌移除
    // 不能重複用；彼此的牌值互相保密，直到雙方都出完才會一起解算/公開(跟streak的rpsThrow同一套模式)
    if (msg.type === "naPlayCard" && this.naCurrentBet !== null) {
      const isAttacker = session.id === this.naAttackerId;
      const isDefender = session.id === this.naDefenderId;
      if (!isAttacker && !isDefender) return;
      if (this.naSubmittedCards[session.id] !== undefined) return; // 這個小回合已經出過牌了
      const value = Math.floor(Number(msg.value));
      const hand = isAttacker ? this.naAttackerHandLeft : this.naDefenderHandLeft;
      if (!hand.includes(value)) return;
      this.naSubmittedCards[session.id] = value;
      if (this.naSubmittedCards[this.naAttackerId] !== undefined && this.naSubmittedCards[this.naDefenderId] !== undefined) {
        this.resolveNaSubRound();
      } else {
        this.broadcast(this.publicState()); // 只更新「誰已經出牌」這個公開資訊，不洩漏牌值
      }
      return;
    }
  }

  // 結算這個小回合：比大小只影響攻擊方的金幣(攻擊方數字較大贏得等額金幣、防守方較大輸掉下注金額、
  // 平手不影響)，防守方金幣全程不會變動——這是使用者明確要求的核心規則。結算完把用掉的牌從雙方手牌
  // 移除，攻擊方手牌出光了(11張都用完)代表這個攻防階段結束，進入advanceNumberAttackPhase()
  resolveNaSubRound() {
    const bet = this.naCurrentBet;
    const attackerId = this.naAttackerId;
    const defenderId = this.naDefenderId;
    const attackerCard = this.naSubmittedCards[attackerId];
    const defenderCard = this.naSubmittedCards[defenderId];
    let result;
    let goldDelta = 0;
    if (attackerCard > defenderCard) {
      result = "win";
      goldDelta = bet;
    } else if (attackerCard < defenderCard) {
      result = "lose";
      goldDelta = -bet;
    } else {
      result = "tie";
      goldDelta = 0;
    }
    const attacker = this.players.get(attackerId);
    attacker.naGold = (attacker.naGold || 0) + goldDelta;

    this.naSubRoundNum += 1;
    const entry = {
      phaseNum: this.naPhaseNum,
      subRoundNum: this.naSubRoundNum,
      attackerId,
      defenderId,
      attackerName: this.players.get(attackerId)?.name || "?",
      defenderName: this.players.get(defenderId)?.name || "?",
      bet,
      attackerCard,
      defenderCard,
      result,
      goldDelta,
      attackerGoldAfter: attacker.naGold,
    };
    this.naRoundLog = [entry, ...this.naRoundLog];
    this.broadcast({ type: "naSubRoundReveal", ...entry });

    this.naAttackerHandLeft = this.naAttackerHandLeft.filter((v) => v !== attackerCard);
    this.naDefenderHandLeft = this.naDefenderHandLeft.filter((v) => v !== defenderCard);
    this.naCurrentBet = null;
    this.naSubmittedCards = {};

    if (this.naAttackerHandLeft.length === 0) {
      this.advanceNumberAttackPhase();
    } else if (attacker.naGold === 0) {
      // 金幣已經歸零：之後每輪的下注上限都只能是0，贏輸都不會再變動金幣，強迫玩家一輪一輪手動點掉
      // 剩下的回合沒有意義——直接自動套用「省略剩下進攻」的效果，不用等攻擊方自己按
      this.performNaSkip(true);
    } else {
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.maybeScheduleNumberAttackBotMoves();
    }
  }

  // 省略/自動跳過攻擊方剩下的所有進攻輪次：等同接下來全部下注0元、牌照樣正常消耗掉(不影響金幣)，
  // 直接結束這個攻防階段。auto=true代表是「金幣歸零」觸發的自動跳過(見resolveNaSubRound)，
  // auto=false代表玩家自己按「省略剩下進攻」——兩者共用同一套邏輯，只有紀錄/公告文字不同
  performNaSkip(auto) {
    const count = this.naAttackerHandLeft.length;
    if (count === 0) return;
    const entry = {
      phaseNum: this.naPhaseNum,
      skipSummary: true,
      auto: !!auto,
      count,
      attackerId: this.naAttackerId,
      defenderId: this.naDefenderId,
      attackerName: this.players.get(this.naAttackerId)?.name || "?",
    };
    this.naRoundLog = [entry, ...this.naRoundLog];
    this.naSubRoundNum += count;
    this.naAttackerHandLeft = [];
    this.naDefenderHandLeft = [];
    this.naCurrentBet = null;
    this.naSubmittedCards = {};
    this.broadcast({ type: "naSkipReveal", ...entry });
    this.advanceNumberAttackPhase();
  }

  // 這個攻防階段的牌出完了(不論是正常打完還是用快捷省略)：第1階段結束就交換攻防身分、換一份全新的
  // 0~10手牌進入第2階段；第2階段結束代表整場死亡競賽結束，直接比雙方最終金幣多寡
  advanceNumberAttackPhase() {
    if (this.naPhaseNum === 1) {
      const oldAttackerId = this.naAttackerId;
      const oldDefenderId = this.naDefenderId;
      this.naAttackerId = oldDefenderId;
      this.naDefenderId = oldAttackerId;
      this.naPhaseNum = 2;
      this.naAttackerHandLeft = [...NUMBERATTACK_CARD_VALUES];
      this.naDefenderHandLeft = [...NUMBERATTACK_CARD_VALUES];
      this.naSubRoundNum = 0;
      this.naCurrentBet = null;
      this.naSubmittedCards = {};
      this.broadcast({
        type: "naPhaseChanged",
        phaseNum: 2,
        attackerId: this.naAttackerId,
        defenderId: this.naDefenderId,
        attackerName: this.players.get(this.naAttackerId)?.name || "?",
        defenderName: this.players.get(this.naDefenderId)?.name || "?",
      });
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.maybeScheduleNumberAttackBotMoves();
    } else {
      this.finishNumberAttack();
    }
  }

  // 兩階段都打完：直接比雙方最終金幣，金幣多的贏——沒有像印第安撲克那樣「打到有人歸零」的機制，也
  // 沒有預先設計的加時賽，真的打平就跟這個專案其他遊戲一樣交給荷官當場裁定(比照「不質疑遊戲規則」)
  finishNumberAttack() {
    this.phase = "ended";
    const [aId, bId] = this.naCandidateIds;
    const aGold = this.players.get(aId).naGold || 0;
    const bGold = this.players.get(bId).naGold || 0;
    let result;
    if (aGold === bGold) {
      result = { tie: true, finalGold: { [aId]: aGold, [bId]: bGold } };
    } else {
      const winnerId = aGold > bGold ? aId : bId;
      const loserId = winnerId === aId ? bId : aId;
      result = {
        tie: false,
        winnerId,
        loserId,
        winnerName: this.players.get(winnerId)?.name || "?",
        loserName: this.players.get(loserId)?.name || "?",
        finalGold: { [aId]: aGold, [bId]: bGold },
      };
    }
    this.naResult = result;
    this.broadcast({ type: "numberAttackResult", ...result });
    this.broadcast(this.publicState());
  }

  // ---------------- emperor card (皇帝奴隷牌 death match) ----------------

  // 大廳階段：跟其他死亡競賽小遊戲同一套設計。皇帝方/奴隷方的分配是房主開局時明確指定
  // (startEmperorCard帶emperorId)，機器人這裡只負責「要不要報名當候補淘汰者」，不用自己選邊。
  scheduleEmperorCardLobbyBots() {
    if (!this.botSockets || !this.botSockets.size) return;
    for (const [botId, fakeWs] of this.botSockets.entries()) {
      const delay = 3000 + Math.random() * 6000;
      setTimeout(() => {
        if (this.gameType !== "emperorcard" || this.phase !== "lobby") return;
        const bot = this.players.get(botId);
        if (!bot || bot.ecIsCandidate) return;
        const count = [...this.players.values()].filter((p) => p.ecIsCandidate).length;
        if (count >= 2) return;
        if (Math.random() < 0.5) {
          this.onMessage(fakeWs, { type: "toggleCandidate" });
        }
      }, delay);
    }
  }

  // bot出牌策略：完全鏡射client端soloBotChooseEcCard()——手上還有citizen可用時偏好先出citizen，
  // 把皇帝/奴隷這張特殊牌留到最後一輪才被迫打出
  decideEcBotCard(botId, isEmperor) {
    const hand = isEmperor ? this.ecEmperorHandLeft : this.ecSlaveHandLeft;
    const citizens = hand.filter((c) => c === "citizen");
    if (citizens.length > 0) return "citizen";
    return isEmperor ? "emperor" : "slave";
  }

  // 遊戲進行階段：雙方同時暗出牌，跟numberattack的出牌步驟同一套「事件觸發、雙邊各自獨立排程」模式——
  // 皇帝方、奴隷方可能同時都是機器人，這時兩邊各自排程出牌，不用互相等待。
  maybeScheduleEmperorCardBotMoves() {
    if (!this.botSockets || !this.botSockets.size) return;
    for (const side of [this.ecEmperorId, this.ecSlaveId]) {
      if (side && this.botSockets.has(side) && this.ecSubmittedCards[side] === undefined) {
        this.scheduleEcBotCard(side);
      }
    }
  }

  scheduleEcBotCard(botId) {
    const fakeWs = this.botSockets.get(botId);
    if (!fakeWs) return;
    setTimeout(() => {
      if (this.gameType !== "emperorcard" || this.phase !== "playing" || this.ecSubmittedCards[botId] !== undefined) return;
      const isEmperor = botId === this.ecEmperorId;
      this.onMessage(fakeWs, { type: "ecPlayCard", cardType: this.decideEcBotCard(botId, isEmperor) });
    }, 500 + Math.random() * 700);
  }

  handleEmperorCardMessage(ws, session, msg, me) {
    if (msg.type === "toggleCandidate" && (this.phase === "lobby" || this.phase === "ended")) {
      if (me.ecIsCandidate) {
        me.ecIsCandidate = false;
      } else {
        const count = [...this.players.values()].filter((p) => p.ecIsCandidate).length;
        if (count >= 2) return;
        me.ecIsCandidate = true;
      }
      this.broadcast(this.publicState());
      return;
    }

    // 房主指定誰是皇帝方：因為皇帝方單輪贏率遠高於奴隷方(三角克制下，奴隷方只有出奴隷牌打到皇帝牌
    // 那個瞬間才會贏)，這個身分不對等的分配使用者明確要求由房主決定，不是自願報名/隨機——跟開局
    // 是同一個訊息(startEmperorCard帶emperorId)，一步到位，不用另外設計designateEmperorSide
    if (msg.type === "startEmperorCard" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      const candidateIds = [...this.players.entries()].filter(([, p]) => p.ecIsCandidate).map(([id]) => id);
      if (candidateIds.length !== 2) return;
      const emperorId = msg.emperorId;
      if (!candidateIds.includes(emperorId)) return; // 指定的人一定要是2位候補淘汰者其中一位
      const slaveId = candidateIds.find((id) => id !== emperorId);
      this.ecCandidateIds = candidateIds;
      this.ecEmperorId = emperorId;
      this.ecSlaveId = slaveId;
      this.ecEmperorHandLeft = [...EMPERORCARD_EMPEROR_HAND];
      this.ecSlaveHandLeft = [...EMPERORCARD_SLAVE_HAND];
      this.ecSubmittedCards = {};
      this.ecRoundNum = 0;
      this.ecRoundLog = [];
      this.ecResult = null;
      this.phase = "playing";
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.maybeScheduleEmperorCardBotMoves();
      return;
    }

    if (this.phase !== "playing" || !this.ecCandidateIds.includes(session.id)) return;

    // 雙方同時暗出一張牌：使用者明確選定「不分先後手、同時盲出」，跟numberattack/streak同一套
    // 「room記著雙方選擇、彼此保密、兩者到齊才resolve」模式
    if (msg.type === "ecPlayCard") {
      const isEmperor = session.id === this.ecEmperorId;
      const isSlave = session.id === this.ecSlaveId;
      if (!isEmperor && !isSlave) return;
      if (this.ecSubmittedCards[session.id] !== undefined) return; // 這輪已經出過牌了
      const cardType = String(msg.cardType || "");
      const hand = isEmperor ? this.ecEmperorHandLeft : this.ecSlaveHandLeft;
      if (!hand.includes(cardType)) return;
      this.ecSubmittedCards[session.id] = cardType;
      if (this.ecSubmittedCards[this.ecEmperorId] !== undefined && this.ecSubmittedCards[this.ecSlaveId] !== undefined) {
        this.resolveEcRound();
      } else {
        this.broadcast(this.publicState()); // 只更新「誰已經出牌」，不洩漏牌type
      }
      return;
    }
  }

  // 結算這一輪：三角克制——皇帝勝市民、市民勝奴隷、奴隷勝皇帝，市民對市民平手。因為皇帝方手上只有
  // "emperor"|"citizen"、奴隷方手上只有"slave"|"citizen"，只有(emperor,slave)這個組合奴隷方會贏，
  // (citizen,citizen)平手，其餘組合(emperor,citizen)跟(citizen,slave)都是皇帝方贏——這就是原作「皇帝方
  // 壓倒性有利」的數學來源，不做額外平衡
  // 使用者修正過的規則：只要這一輪不是「市民對市民」，立刻分出勝負、整局結束，不用打完剩下的牌——
  // 只有雙方剛好都出市民才算平手，牌照樣消耗，繼續下一輪
  resolveEcRound() {
    const emperorCard = this.ecSubmittedCards[this.ecEmperorId];
    const slaveCard = this.ecSubmittedCards[this.ecSlaveId];
    let winnerSide; // "emperor" | "slave" | "draw"
    if (emperorCard === "emperor" && slaveCard === "slave") winnerSide = "slave";
    else if (emperorCard === "citizen" && slaveCard === "citizen") winnerSide = "draw";
    else winnerSide = "emperor";

    this.ecRoundNum += 1;
    const entry = {
      roundNum: this.ecRoundNum,
      emperorId: this.ecEmperorId,
      slaveId: this.ecSlaveId,
      emperorName: this.players.get(this.ecEmperorId)?.name || "?",
      slaveName: this.players.get(this.ecSlaveId)?.name || "?",
      emperorCard,
      slaveCard,
      winnerSide,
    };
    this.ecRoundLog = [entry, ...this.ecRoundLog];
    this.broadcast({ type: "ecRoundReveal", ...entry });

    this.ecEmperorHandLeft = removeOneCard(this.ecEmperorHandLeft, emperorCard) || this.ecEmperorHandLeft;
    this.ecSlaveHandLeft = removeOneCard(this.ecSlaveHandLeft, slaveCard) || this.ecSlaveHandLeft;
    this.ecSubmittedCards = {};

    if (winnerSide === "draw") {
      this.broadcast(this.publicState()); // 平手，繼續下一輪(雙方剩下的手牌再各自暗選一張)
      if (this.botSockets && this.botSockets.size > 0) this.maybeScheduleEmperorCardBotMoves();
    } else {
      this.finishEmperorCard(winnerSide);
    }
  }

  // 分出勝負的那一輪，winnerSide就是整場死亡競賽的贏家——因為雙方各自的皇帝/奴隷牌都只有1張、
  // 市民各4張，最晚第5輪雙方就只剩那張皇帝/奴隷牌可以出，一定會分出勝負，理論上不會真的打平，
  // 所以這裡不需要像numberattack那樣處理tie的情況
  finishEmperorCard(winnerSide) {
    this.phase = "ended";
    const winnerId = winnerSide === "emperor" ? this.ecEmperorId : this.ecSlaveId;
    const loserId = winnerId === this.ecEmperorId ? this.ecSlaveId : this.ecEmperorId;
    const result = {
      winnerId,
      loserId,
      winnerSide,
      winnerName: this.players.get(winnerId)?.name || "?",
      loserName: this.players.get(loserId)?.name || "?",
      decisiveRound: this.ecRoundNum,
    };
    this.ecResult = result;
    this.broadcast({ type: "emperorCardResult", ...result });
    this.broadcast(this.publicState());
  }

  // ---------------- turtle soup (海龜湯) ----------------

  handleTurtleSoupMessage(ws, session, msg, me) {
    // 指定關主：房主專屬，playing階段不能改(問答進行中臨陣換關主沒意義)；lobby/setup/ended都能指定或
    // 重新指定，每次指定都會把題目/湯底/問答清空重來，等於同時兼任「開新一局」的按鈕，不用另外設計
    // 一個startTurtleSoup訊息——選好關主本身就是這款遊戲唯一需要的「開始」動作。
    if (msg.type === "designateTurtleSoupPuzzler" && session.id === this.hostId && this.phase !== "playing") {
      if (this.players.size < 2) return; // 至少要有關主+1位提問者才有意義
      if (!this.players.has(msg.playerId)) return;
      this.tsPuzzlerId = msg.playerId;
      this.tsTitle = "";
      this.tsSurface = "";
      this.tsAnswer = "";
      this.tsQuestions = [];
      this.tsNextQId = 1;
      this.tsHints = [];
      this.tsNextHintId = 1;
      this.tsRevealed = false;
      this.tsLibraryPuzzleId = null;
      this.phase = "setup";
      this.broadcast(this.publicState());
      return;
    }

    // 關主出題：湯面(題目敘述)跟湯底(答案)都是必填，標題可留空(前端會補預設「海龜湯」)。
    // libraryPuzzleId是選填字串：前端如果是從題庫選的題目、或出題當下順手存進題庫，會把題庫那則
    // puzzle的id一起送過來，room只是單純記住這個字串，讓關主端playing階段能查/新增「建議回答」——
    // room完全不驗證這個id是否真的存在於題庫(那是PuzzleLibrary自己的事)，純粹透傳。
    if (msg.type === "submitTurtleSoupPuzzle" && session.id === this.tsPuzzlerId && this.phase === "setup") {
      const title = String(msg.title || "").slice(0, 60).trim();
      const surface = String(msg.surface || "").slice(0, 1000).trim();
      const answer = String(msg.answer || "").slice(0, 1000).trim();
      if (!surface || !answer) return;
      this.tsTitle = title || "海龜湯";
      this.tsSurface = surface;
      this.tsAnswer = answer;
      this.tsLibraryPuzzleId = typeof msg.libraryPuzzleId === "string" && msg.libraryPuzzleId ? msg.libraryPuzzleId : null;
      this.phase = "playing";
      this.broadcast(this.publicState());
      return;
    }

    // 提問：除了關主自己以外，任何人隨時都能問，不是輪流制——關主看得到的問答統整頁(見前端)本身就是
    // 這款遊戲唯一的核心畫面，所有人共用同一份清單，沒有私訊或秘密提問這回事
    if (msg.type === "askTurtleSoupQuestion" && this.phase === "playing" && session.id !== this.tsPuzzlerId) {
      const text = String(msg.text || "").slice(0, 200).trim();
      if (!text) return;
      this.tsQuestions.push({
        id: this.tsNextQId++,
        playerId: session.id,
        playerName: me.name,
        text,
        verdict: null, // null(尚未回答) | "Y" | "N" | "D"
        ts: Date.now(),
      });
      this.broadcast(this.publicState());
      return;
    }

    // 關主主動提示：不用等人問到，關主隨時可以自己打一段明確的文字提示推大家一把——不用代價、
    // 沒有次數限制，跟上面的Y/N/D問答是兩份獨立清單，全員都看得到(不是只有關主自己的小抄)
    if (msg.type === "sendTurtleSoupHint" && this.phase === "playing" && session.id === this.tsPuzzlerId) {
      const text = String(msg.text || "").slice(0, 200).trim();
      if (!text) return;
      this.tsHints.push({ id: this.tsNextHintId++, text, ts: Date.now() });
      this.broadcast(this.publicState());
      return;
    }

    // 關主回答：Y(是)/N(否)/D(是非以外的所有情況，例如「跟這個無關」)，單選按鈕，不用打字。
    // 允許對同一題重複呼叫來改判——關主答錯手滑很常見，沒有鎖死成一次性的理由
    if (msg.type === "answerTurtleSoupQuestion" && this.phase === "playing" && session.id === this.tsPuzzlerId) {
      if (!["Y", "N", "D"].includes(msg.verdict)) return;
      const q = this.tsQuestions.find((q) => q.id === msg.questionId);
      if (!q) return;
      q.verdict = msg.verdict;
      this.broadcast(this.publicState());
      return;
    }

    // 公布湯底：關主覺得差不多了(有人猜對，或想收尾)按下去，答案對所有人公開、進入結算畫面。
    // 沒有「猜對名單」或輸贏排名——海龜湯是團體合作解謎，不記分，跟這個專案其他遊戲的死亡競賽/
    // 免死金牌機制無關，這也是使用者明確要求「純解謎不計分」的設計
    if (msg.type === "revealTurtleSoupAnswer" && this.phase === "playing" && session.id === this.tsPuzzlerId) {
      this.tsRevealed = true;
      this.phase = "ended";
      this.broadcast(this.publicState());
      return;
    }
  }

  // 合作德州撲克是全員合作的party遊戲(沒有候補淘汰者機制、也沒有輸家淘汰)，機器人開局就上桌，
  // 輪到自己時決定要不要claim/steal/keep一個順位號碼。

  // evalCoopHoldem7一定要湊到至少5張牌才能組出5選5的組合，round1(0張公牌+2張手牌只有2張)硬呼叫
  // 會壞掉——完全鏡射client端chBotStrengthClient()，牌不夠時退回「純看手牌」的粗略估分
  chBotStrength(holeCards, community) {
    const all = [...holeCards, ...community];
    if (all.length >= 5) return evalCoopHoldem7(all);
    const ranks = [...holeCards].map((c) => c.rank).sort((a, b) => b - a);
    const isPair = ranks[0] === ranks[1];
    return { category: -1, tiebreak: [isPair ? 1 : 0, ranks[0], ranks[1]] };
  }

  // bot決策：完全鏡射client端soloBotCoopHoldemDecide()——算出「此刻看起來」的牌力排序，想辦法把
  // 自己卡到那個順位號碼(空號就claim、自己已經占著就keep、被別人占走就steal)
  decideCoopHoldemBotAction(botId) {
    const evals = {};
    for (const id of this.chTurnOrder) evals[id] = this.chBotStrength(this.chHole[id] || [], this.chCommunity);
    const ranked = [...this.chTurnOrder].sort((a, b) => compareCoopHoldemResult(evals[b], evals[a]));
    const desiredRank = ranked.indexOf(botId) + 1;
    const holderEntry = Object.entries(this.chOrder).find(([id, r]) => r === desiredRank);
    const holderId = holderEntry ? holderEntry[0] : null;
    if (!holderId) return { action: "claim", rank: desiredRank };
    if (holderId === botId) return { action: "keep", rank: desiredRank };
    const myCurrent = this.chOrder[botId];
    if (myCurrent == null || myCurrent > desiredRank) return { action: "steal", rank: desiredRank };
    return { action: "keep", rank: desiredRank };
  }

  scheduleCoopHoldemBotMove() {
    if (!this.botSockets || !this.botSockets.size || !this.chTurnOrder.length) return;
    const N = this.chTurnOrder.length;
    const turnId = this.chTurnOrder[this.chTurnIndex % N];
    const fakeWs = this.botSockets.get(turnId);
    if (!fakeWs) return;
    setTimeout(() => {
      if (this.gameType !== "coopholdem" || this.phase !== "playing" || !this.chTurnOrder.length) return;
      if (this.chTurnOrder[this.chTurnIndex % this.chTurnOrder.length] !== turnId) return;
      const decision = this.decideCoopHoldemBotAction(turnId);
      this.onMessage(fakeWs, { type: "chAct", action: decision.action, rank: decision.rank });
    }, 700 + Math.random() * 900);
  }

  handleCoopHoldemMessage(ws, session, msg, me) {
    if (msg.type === "startCoopHoldem" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      const ids = [...this.players.keys()];
      if (ids.length < COOPHOLDEM_MIN_PLAYERS || ids.length > COOPHOLDEM_MAX_PLAYERS) return;
      this.chDeck = buildCoopHoldemDeck();
      this.chHole = {};
      for (const id of ids) this.chHole[id] = [this.chDeck.pop(), this.chDeck.pop()];
      this.chCommunity = [];
      this.chTurnOrder = [...ids].sort(() => Math.random() - 0.5);
      this.chOrder = {};
      this.chAutoFilledIds = [];
      this.chRound = 0;
      this.chResult = null;
      for (const p of this.players.values()) p.drinks = 0;
      this.phase = "playing";
      for (const [pws, psession] of this.sessions.entries()) {
        const hole = this.chHole[psession.id];
        if (hole) this.send(pws, { type: "yourCoopHoldemHole", cards: hole });
      }
      this.startCoopHoldemRound();
      return;
    }

    if (this.phase !== "playing") return;
    const N = this.chTurnOrder.length;
    if (!N || this.chTurnOrder[this.chTurnIndex] !== session.id) return;

    if (msg.type === "chAct") {
      const rank = Math.floor(Number(msg.rank));
      if (msg.action === "keep") {
        if (this.chOrder[session.id] == null) return; // 還沒有號碼的人這輪一定要動作，不能維持
      } else if (msg.action === "claim") {
        if (!Number.isFinite(rank) || rank < 1 || rank > N) return;
        const taken = Object.values(this.chOrder).includes(rank);
        if (taken) return; // 已經有人占用，要用steal
        delete this.chOrder[session.id];
        this.chOrder[session.id] = rank;
      } else if (msg.action === "steal") {
        if (!Number.isFinite(rank) || rank < 1 || rank > N) return;
        const victimEntry = Object.entries(this.chOrder).find(([id, r]) => r === rank && id !== session.id);
        if (!victimEntry) return; // 沒人可以搶(不是空號碼就是自己已經佔著)
        delete this.chOrder[victimEntry[0]];
        delete this.chOrder[session.id];
        this.chOrder[session.id] = rank;
      } else {
        return;
      }

      this.chTurnIndex += 1;
      if (this.chTurnIndex >= N) {
        this.autoFillCoopHoldemOrder();
        this.broadcast({
          type: "coopHoldemRoundLocked",
          round: this.chRound,
          order: { ...this.chOrder },
          autoFilledIds: [...this.chAutoFilledIds],
        });
        if (this.chRound >= 5) this.finishCoopHoldem();
        else this.startCoopHoldemRound();
      } else {
        this.broadcast(this.publicState());
        if (this.botSockets && this.botSockets.size > 0) this.scheduleCoopHoldemBotMove();
      }
      return;
    }
  }

  // 開新一輪：round2開三張公牌(翻牌)、round3/round4各再開一張(轉牌/河牌)、round1跟round5不揭新牌——
  // round1是完全空白的起點，round5是河牌揭曉後的最後一次(真正拿來對答案的)順位確認。chOrder刻意不
  // 重置，從上一輪的最終結果(含自動補位過的)繼續，玩家只需要針對想異動的部分再動作
  startCoopHoldemRound() {
    this.chRound += 1;
    if (this.chRound === 2) this.chCommunity.push(this.chDeck.pop(), this.chDeck.pop(), this.chDeck.pop());
    else if (this.chRound === 3 || this.chRound === 4) this.chCommunity.push(this.chDeck.pop());
    this.chTurnIndex = 0;
    this.chAutoFilledIds = [];
    this.broadcast(this.publicState());
    if (this.botSockets && this.botSockets.size > 0) this.scheduleCoopHoldemBotMove();
  }

  // 這輪single pass跑完後，把還沒有號碼的人(被搶掉、來不及在這輪重選)依固定發言順序，由小到大
  // 自動分配剩下的空號碼——保證每輪結束時一定是一份完整的1~N排列
  autoFillCoopHoldemOrder() {
    this.chAutoFilledIds = [];
    const used = new Set(Object.values(this.chOrder));
    for (const id of this.chTurnOrder) {
      if (this.chOrder[id] != null) continue;
      let slot = 1;
      while (used.has(slot)) slot++;
      this.chOrder[id] = slot;
      used.add(slot);
      this.chAutoFilledIds.push(id);
    }
  }

  // 結算：用第5輪(河牌揭曉後)鎖定的chOrder，逐兩兩比對每個人的真實牌力(7選5最佳牌型)——只要有任何
  // 一組「真的比較強的人」在chOrder裡卻排在比較弱的人後面，就算排錯；真正打平(連tiebreak都一樣)的
  // 兩人之間怎麼排都算對。全員通關成功沒有懲罰；只要有任何一組排錯，全員各罰一杯酒(團隊共同承擔)
  finishCoopHoldem() {
    const ids = this.chTurnOrder;
    const evals = {};
    for (const id of ids) evals[id] = evalCoopHoldem7([...this.chHole[id], ...this.chCommunity]);
    const violations = [];
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = ids[i];
        const b = ids[j];
        const cmp = compareCoopHoldemResult(evals[a], evals[b]);
        if (cmp === 0) continue;
        const stronger = cmp > 0 ? a : b;
        const weaker = cmp > 0 ? b : a;
        if (!(this.chOrder[stronger] < this.chOrder[weaker])) {
          violations.push({
            strongerId: stronger,
            strongerName: this.players.get(stronger)?.name || "?",
            weakerId: weaker,
            weakerName: this.players.get(weaker)?.name || "?",
          });
        }
      }
    }
    const success = violations.length === 0;
    const trueRanking = [...ids].sort((a, b) => compareCoopHoldemResult(evals[b], evals[a]));
    if (!success) {
      for (const p of this.players.values()) p.drinks = (p.drinks || 0) + 1;
    }
    this.chResult = {
      success,
      violations,
      trueRanking: trueRanking.map((id) => ({
        id,
        name: this.players.get(id)?.name || "?",
        category: evals[id].category,
        label: CH_CATEGORY_LABELS[evals[id].category],
        claimedRank: this.chOrder[id],
      })),
      hole: { ...this.chHole },
      community: this.chCommunity,
    };
    this.phase = "ended";
    this.broadcast({ type: "coopHoldemReveal", ...this.chResult });
    this.broadcast(this.publicState());
  }

  // ---------------- virus game (病毒遊戲) — 魔鬼的計謀系列第一款，詳見rules/virus_game.md ----------------

  virusGamePublicState() {
    const seatOrder = this.vgSeatOrder || [];
    return {
      type: "state",
      gameType: "virusgame",
      phase: this.phase,
      hostId: this.hostId,
      round: this.round,
      totalRounds: TOTAL_ROUNDS_V,
      roundPhase: this.roundPhase,
      roundEndsAt: this.roundEndsAt,
      researchStreak: this.vgResearchStreak,
      // 公開資訊只有「存活與否」跟「座位號碼」——死因、角色身分、是否帶抗體、是否感染中全部保密，
      // 直到finishVirusGame()才會在virusGameResult裡完整公布
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        alive: p.vAlive !== false,
        seatNumber: seatOrder.indexOf(id) + 1,
        gems: p.gems || 0,
      })),
    };
  }

  handleVirusGameMessage(ws, session, msg, me) {
    if (msg.type === "startVirusGame" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      const n = this.players.size;
      if (n < VIRUSGAME_MIN_PLAYERS) return;
      const roundMinutes = Math.min(Math.max(Number(msg.roundMinutes) || 3, 1), 15);
      this.vgRoundMinutes = roundMinutes;

      const def = defaultVirusCounts(n);
      let terrorists = Math.max(1, Math.floor(Number(msg.terroristCount)) || def.terrorists);
      let researchers = Math.max(1, Math.floor(Number(msg.researcherCount)) || def.researchers);
      let investigators = msg.investigatorCount === 0 ? 0 : msg.investigatorCount === 1 ? 1 : def.investigators;
      // 驗證失敗(總和超過總人數-1，至少要留1位一般公民當抗體帶原者)就整組退回建議預設值，
      // 不接受部分有效部分無效的混合結果，避免算出負的一般公民人數
      if (terrorists + researchers + investigators > n - 1) {
        terrorists = def.terrorists;
        researchers = def.researchers;
        investigators = def.investigators;
      }

      const ids = [...this.players.keys()];
      const shuffled = [...ids].sort(() => Math.random() - 0.5);
      let cursor = 0;
      const terroristIds = shuffled.slice(cursor, (cursor += terrorists));
      const researcherIds = shuffled.slice(cursor, (cursor += researchers));
      const investigatorIds = shuffled.slice(cursor, (cursor += investigators));
      const citizenIds = shuffled.slice(cursor);

      for (const id of terroristIds) this.players.get(id).vRole = "terrorist";
      for (const id of researcherIds) this.players.get(id).vRole = "researcher";
      for (const id of investigatorIds) this.players.get(id).vRole = "investigator";
      for (const id of citizenIds) this.players.get(id).vRole = "citizen";

      const antibodyId = citizenIds.length ? citizenIds[Math.floor(Math.random() * citizenIds.length)] : null;

      for (const [id, p] of this.players.entries()) {
        p.vHasAntibody = id === antibodyId;
        p.vAlive = true;
        p.vInfectedRound = null;
        p.vInfectUsed = false;
        p.vBulletUsed = false;
        p.vInvestigatorShotRound = null;
        p.vDeathCause = null;
        p.vDeathRound = null;
      }

      // 座位號碼跟身分分配各自獨立洗牌一次——座位純粹決定病毒擴散的鄰居關係，跟陣營分配沒有關聯
      this.vgSeatOrder = [...ids].sort(() => Math.random() - 0.5);
      this.vgResearchTarget = null;
      this.vgResearchStreak = 0;
      this.vgLastTerroristKillerId = null;
      this.vgLastTerroristKillRound = null;
      this.vgFinishReason = null;

      for (const [pws, psession] of this.sessions.entries()) {
        const p = this.players.get(psession.id);
        if (!p) continue;
        const allyIds =
          p.vRole === "terrorist"
            ? terroristIds.filter((id) => id !== psession.id)
            : p.vRole === "researcher"
            ? researcherIds.filter((id) => id !== psession.id)
            : [];
        this.send(pws, {
          type: "yourVirusRole",
          role: p.vRole,
          allies: allyIds.map((id) => this.players.get(id).name),
          allyIds,
          seatNumber: this.vgSeatOrder.indexOf(psession.id) + 1,
        });
      }

      this.phase = "playing";
      this.round = 1;
      this.roundPhase = "active";
      this.vgPhaseToken++;
      const token = this.vgPhaseToken;
      this.roundEndsAt = Date.now() + roundMinutes * 60 * 1000;
      this.broadcast(this.publicState());
      this.scheduleVirusGameToken(roundMinutes * 60 * 1000 + 500, token, () => this.resolveVirusRound());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleVirusGameBotTick();
      return;
    }

    if (msg.type === "virusInfect" && this.phase === "playing" && this.roundPhase === "active") {
      // 恐怖分子專屬、整場僅1次，不需要對方同意——這是節目原版的秘密單方行動，跟殭屍遊戲「雙方都要
      // 同意才算接觸」是完全不同的機制，感染結果本身也不會公開，只有恐怖分子自己知道用掉了
      if (me.vRole !== "terrorist" || me.vInfectUsed) return;
      const targetId = msg.targetId;
      const target = this.players.get(targetId);
      if (!target || !target.vAlive || targetId === session.id || target.vRole === "terrorist" || target.vInfectedRound !== null) return;
      me.vInfectUsed = true;
      target.vInfectedRound = this.round;
      this.send(ws, { type: "virusInfectResult", targetName: target.name });
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "virusBullet" && this.phase === "playing" && this.roundPhase === "active") {
      // 恐怖分子(整場1發)跟調查員(每輪1發、不累積)共用同一個訊息類型，差別在冷卻條件——
      // 一般公民/研究員沒有子彈，這裡直接擋掉
      const isTerroristShooter = me.vRole === "terrorist";
      const isInvestigatorShooter = me.vRole === "investigator";
      if (!isTerroristShooter && !isInvestigatorShooter) return;
      const targetId = msg.targetId;
      const target = this.players.get(targetId);
      if (!target || !target.vAlive || targetId === session.id) return;
      if (isTerroristShooter) {
        if (me.vBulletUsed) return;
        me.vBulletUsed = true;
      } else {
        if (me.vInvestigatorShotRound === this.round) return;
        me.vInvestigatorShotRound = this.round;
      }
      target.vAlive = false;
      target.vDeathCause = "bullet";
      target.vDeathRound = this.round;
      // 私下回覆給開槍的人(不管恐怖分子或調查員都要收到，才能讓client端正確把自己的子彈鎖成已使用)——
      // 調查員額外知道這一槍有沒有打中恐怖分子(供自己判斷、也是結算加成的依據)，恐怖分子本來就知道
      // 自己射的是誰，不需要這個欄位；其他人一律只看得到「有人死了」，不會公開死因或身分
      this.send(ws, { type: "virusBulletResult", targetName: target.name, hitTerrorist: isInvestigatorShooter ? target.vRole === "terrorist" : undefined });
      if (target.vRole === "terrorist") {
        this.vgLastTerroristKillerId = session.id;
        this.vgLastTerroristKillRound = this.round;
      }
      this.broadcast({ type: "virusDeathAnnounce", deaths: [{ id: targetId, name: target.name }] });
      if (this.checkVirusCitizenWin() || this.checkVirusTerroristWin()) return;
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "virusResearchGuess" && this.phase === "playing" && this.roundPhase === "active") {
      // 研究員每輪可以指定1位玩家做研發猜測，可以隨時改變主意(以最後一次送出的為準，回合結算時才判定)。
      // 刻意不在這裡限制「目標一定要是一般公民」——研究員在遊戲裡本來就不知道誰是一般公民(那正是
      // 整場猜測的重點)，所以client端讓玩家自由選任何活著的其他玩家；猜中的判定條件本身
      // (resolveVirusRound()裡的p.vHasAntibody)已經隱含「只有真正的抗體帶原者才會命中」，
      // 猜到恐怖分子/調查員/其他研究員只是單純猜錯、不會另外被擋下來
      if (me.vRole !== "researcher") return;
      const targetId = msg.targetId;
      const target = this.players.get(targetId);
      if (!target || !target.vAlive || targetId === session.id) return;
      this.vgResearchTarget = targetId;
      // 研究員彼此知道對方身分，這個選擇不是要瞞著隊友的秘密，直接同步給所有研究員看
      for (const [pws, psession] of this.sessions.entries()) {
        const p = this.players.get(psession.id);
        if (p && p.vRole === "researcher") {
          this.send(pws, { type: "virusResearchTargetUpdate", targetId, targetName: target.name, byName: me.name });
        }
      }
      return;
    }

    if (msg.type === "endPhaseEarly" && session.id === this.hostId) {
      if (this.roundPhase === "active") this.resolveVirusRound();
      else if (this.roundPhase === "revealed") this.advanceVirusRound();
      return;
    }
  }

  scheduleVirusGameToken(delayMs, token, fn) {
    setTimeout(() => {
      if (this.vgPhaseToken === token) fn();
    }, delayMs);
  }

  // 恐怖分子陣營勝：兩位(或全部)恐怖分子都已被消滅之前公民陣營都還沒贏，這裡是相反方向——
  // 公民陣營勝的兩種路徑之一(另一個是研發解藥成功)：全部恐怖分子死亡
  checkVirusCitizenWin() {
    if (this.phase !== "playing") return false;
    const terrorists = [...this.players.values()].filter((p) => p.vRole === "terrorist");
    if (terrorists.length > 0 && terrorists.every((p) => !p.vAlive)) {
      this.finishVirusGame("eliminate");
      return true;
    }
    return false;
  }

  // 恐怖分子陣營勝：除了帶抗體者以外的公民陣營(一般公民/研究員/調查員)全部死亡——對應節目原文
  // 「恐怖分子要用1次感染+2發子彈消滅其餘9人、只留下帶抗體的那位」
  checkVirusTerroristWin() {
    if (this.phase !== "playing") return false;
    const nonTerrorists = [...this.players.values()].filter((p) => p.vRole !== "terrorist");
    const aliveNonAntibody = nonTerrorists.filter((p) => p.vAlive && !p.vHasAntibody);
    if (nonTerrorists.length > 0 && aliveNonAntibody.length === 0) {
      this.finishVirusGame("wipeout");
      return true;
    }
    return false;
  }

  resolveVirusRound() {
    if (this.phase !== "playing" || this.roundPhase !== "active") return;
    const R = this.round;

    // 1) 研究員這輪的猜測結算：猜中(活著、帶抗體的一般公民)才累計連續命中輪數，沒猜或猜錯都直接歸零
    if (this.vgResearchTarget) {
      const target = this.players.get(this.vgResearchTarget);
      this.vgResearchStreak = target && target.vAlive && target.vHasAntibody ? this.vgResearchStreak + 1 : 0;
    } else {
      this.vgResearchStreak = 0;
    }
    this.vgResearchTarget = null; // 每輪重新猜，不沿用上一輪的選擇

    if (this.vgResearchStreak >= 2) {
      this.finishVirusGame("cure");
      return;
    }

    // 2) 病毒進程：已經感染滿1輪的人(vInfectedRound < R)——帶抗體者自動痊癒，其餘死亡
    const newDeaths = [];
    for (const [id, p] of this.players.entries()) {
      if (!p.vAlive || p.vInfectedRound === null || p.vInfectedRound >= R) continue;
      if (p.vHasAntibody) {
        p.vInfectedRound = null;
      } else {
        p.vAlive = false;
        p.vDeathCause = "virus";
        p.vDeathRound = R;
        newDeaths.push({ id, name: p.name });
      }
    }

    // 3) 病毒擴散：所有目前還在感染中的存活玩家，往左右號碼鄰居各擴散一次(依this.vgSeatOrder算鄰居，
    // 不是玩家名單順序)——這一輪剛被感染的人要等下一輪resolve時才會判定死活，跟节目「經過2輪才死」一致
    const seatOrder = this.vgSeatOrder || [];
    const stillInfectedIds = [...this.players.entries()].filter(([, p]) => p.vAlive && p.vInfectedRound !== null).map(([id]) => id);
    for (const id of stillInfectedIds) {
      const idx = seatOrder.indexOf(id);
      if (idx === -1) continue;
      for (const ni of [idx - 1, idx + 1]) {
        if (ni < 0 || ni >= seatOrder.length) continue;
        const neighbor = this.players.get(seatOrder[ni]);
        if (neighbor && neighbor.vAlive && neighbor.vInfectedRound === null) neighbor.vInfectedRound = R;
      }
    }

    if (this.checkVirusCitizenWin() || this.checkVirusTerroristWin()) return;

    this.roundPhase = "revealed";
    this.vgPhaseToken++;
    const token = this.vgPhaseToken;
    this.broadcast({ type: "virusDeathAnnounce", deaths: newDeaths });
    this.broadcast(this.publicState());
    this.scheduleVirusGameToken(ROUND_REVEAL_MS, token, () => this.advanceVirusRound());
  }

  advanceVirusRound() {
    if (this.phase !== "playing" || this.roundPhase !== "revealed") return;
    this.vgPhaseToken++;
    if (this.round >= TOTAL_ROUNDS_V) {
      // 輪數跑完仍未分出勝負：視為恐怖分子撐過全場、陣營獲勝(對應節目原文的預設結果)
      this.finishVirusGame("timeout");
      return;
    }
    this.round += 1;
    this.roundPhase = "active";
    const token = this.vgPhaseToken;
    this.roundEndsAt = Date.now() + this.vgRoundMinutes * 60 * 1000;
    this.broadcast(this.publicState());
    this.scheduleVirusGameToken(this.vgRoundMinutes * 60 * 1000 + 500, token, () => this.resolveVirusRound());
  }

  // 單局計分制，比照turtlesoup/coopholdem的做法：不套用跨遊戲通用的computeDeathMatchSelection
  // (免死金牌/候補淘汰者那一套)，遊戲結束直接分寶石，見rules/virus_game.md「結算規則」
  finishVirusGame(reason) {
    this.phase = "ended";
    this.vgFinishReason = reason; // "cure" | "eliminate" | "wipeout" | "timeout"
    const citizensWin = reason === "cure" || reason === "eliminate";
    const gemsEarned = {};
    for (const [id, p] of this.players.entries()) {
      let earned = 0;
      if (!citizensWin) {
        if (p.vRole === "terrorist" && p.vAlive) earned = 4;
      } else if (p.vRole !== "terrorist" && p.vAlive) {
        earned = 2;
        if (reason === "cure" && p.vRole === "researcher") earned += 1;
        if (reason === "eliminate" && p.vRole === "investigator" && id === this.vgLastTerroristKillerId) {
          earned += Math.max(0, 5 - (this.vgLastTerroristKillRound || TOTAL_ROUNDS_V));
        }
      }
      if (earned > 0) {
        p.gems = (p.gems || 0) + earned;
        gemsEarned[id] = earned;
      }
    }

    const results = [...this.players.entries()]
      .map(([id, p]) => ({
        id,
        name: p.name,
        role: p.vRole,
        hasAntibody: p.vHasAntibody,
        alive: p.vAlive,
        deathCause: p.vDeathCause,
        deathRound: p.vDeathRound,
        gemsEarned: gemsEarned[id] || 0,
      }))
      .sort((a, b) => {
        if (a.alive !== b.alive) return a.alive ? -1 : 1;
        return (b.gemsEarned || 0) - (a.gemsEarned || 0);
      });
    this.broadcast({ type: "virusGameResult", citizensWin, reason, results });
    this.broadcast(this.publicState());
  }

  // bot決策：跟殭屍遊戲不同，病毒遊戲的機器人有明確的角色分工可以照節目邏輯模擬——恐怖分子找機會
  // 感染/開槍、研究員每輪嘗試猜一位存活的一般公民、調查員每輪視情況開槍——用跟ones23機器人一樣的
  // 「持續tick、每次隨機決定要不要行動」模式，而不是redblack那種嚴格輪流制，因為這款遊戲本來就是
  // 大家在同一個時間視窗內各自自由行動，沒有固定的行動順序
  scheduleVirusGameBotTick() {
    setTimeout(() => {
      if (this.gameType !== "virusgame" || this.phase !== "playing" || this.roundPhase !== "active" || !this.botSockets || !this.botSockets.size) return;
      try {
        this.runVirusGameBotTick();
      } catch (err) {
        console.error("[GameRoom] 病毒遊戲機器人行動時發生例外：", err);
      }
      this.scheduleVirusGameBotTick(); // 排下一次，直到遊戲結束或機器人被清空才會自然停止
    }, 1000 + Math.random() * 900);
  }

  runVirusGameBotTick() {
    for (const [botId, fakeWs] of this.botSockets.entries()) {
      const bot = this.players.get(botId);
      if (!bot || !bot.vAlive) continue;
      if (bot.vRole === "terrorist") {
        const livingNonTerrorists = [...this.players.entries()].filter(([id, p]) => id !== botId && p.vAlive && p.vRole !== "terrorist");
        if (!bot.vInfectUsed && Math.random() < 0.3) {
          const uninfected = livingNonTerrorists.filter(([, p]) => p.vInfectedRound === null);
          if (uninfected.length) {
            const [targetId] = uninfected[Math.floor(Math.random() * uninfected.length)];
            this.onMessage(fakeWs, { type: "virusInfect", targetId });
            continue;
          }
        }
        if (!bot.vBulletUsed && this.round >= 2 && livingNonTerrorists.length && Math.random() < 0.2) {
          const [targetId] = livingNonTerrorists[Math.floor(Math.random() * livingNonTerrorists.length)];
          this.onMessage(fakeWs, { type: "virusBullet", targetId });
        }
      } else if (bot.vRole === "researcher") {
        // 機器人研究員刻意不作弊：不能只從真正的一般公民裡面挑，而是跟真人玩家一樣，從「活著、
        // 不是自己隊友」的全部玩家裡隨機亂猜——不然機器人會因為偷看到伺服器端的角色資料，
        // 猜測命中率遠高於真人玩家，破壞遊戲平衡
        if (Math.random() < 0.7) {
          const candidates = [...this.players.entries()].filter(([id, p]) => p.vAlive && id !== botId && p.vRole !== "researcher");
          if (candidates.length) {
            const [targetId] = candidates[Math.floor(Math.random() * candidates.length)];
            this.onMessage(fakeWs, { type: "virusResearchGuess", targetId });
          }
        }
      } else if (bot.vRole === "investigator") {
        if (bot.vInvestigatorShotRound !== this.round && Math.random() < 0.35) {
          const livingOthers = [...this.players.entries()].filter(([id, p]) => id !== botId && p.vAlive);
          if (livingOthers.length) {
            const [targetId] = livingOthers[Math.floor(Math.random() * livingOthers.length)];
            this.onMessage(fakeWs, { type: "virusBullet", targetId });
          }
        }
      }
      // 一般公民沒有主動能力，機器人在這個角色什麼都不用做
    }
  }

  // ---------------- rules race (規則賽跑) — 魔鬼的計謀系列第二款，詳見rules/rulesrace_game.md ----------------

  rulesRacePublicState() {
    return {
      type: "state",
      gameType: "rulesrace",
      phase: this.phase,
      hostId: this.hostId,
      roundPhase: this.roundPhase, // "picking" | "racing"，只有phase==="playing"時才有意義
      trackLength: RR_TRACK_LENGTH,
      officeSquares: RR_OFFICE_SQUARES,
      prisonSquares: RR_PRISON_SQUARES,
      groupRule: this.rrGroupRule,
      currentTurnId: this.roundPhase === "racing" ? this.rrCurrentTurnPlayerId() : null,
      pendingOffice: this.rrPendingOffice,
      finishOrder: this.rrFinishOrder,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        gems: p.gems || 0,
        rrRuleId: p.rrRuleId, // 選好立刻公開，這款遊戲不設保密規則卡(詳見規則文件的簡化說明7)
        rrPosition: p.rrPosition,
        rrInPrison: p.rrInPrison,
        rrEscapeCards: p.rrEscapeCards,
        rrFinished: p.rrFinished,
        rrFinishRank: p.rrFinishRank,
      })),
    };
  }

  handleRulesRaceMessage(ws, session, msg, me) {
    if (msg.type === "startRulesRace" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      const n = this.players.size;
      if (n < RULESRACE_MIN_PLAYERS) return;
      for (const p of this.players.values()) {
        p.rrRuleId = null;
        p.rrPosition = 0;
        p.rrInPrison = false;
        p.rrEscapeCards = 0;
        p.rrFinished = false;
        p.rrFinishRank = null;
      }
      this.rrTurnOrder = [];
      this.rrTurnIndex = 0;
      this.rrGroupRule = null;
      this.rrFinishOrder = [];
      this.rrPendingOffice = null;
      this.rrChainCount = 0;
      this.phase = "playing";
      this.roundPhase = "picking";
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleRulesRaceBotTick();
      return;
    }

    if (msg.type === "rrPickRule" && this.phase === "playing" && this.roundPhase === "picking") {
      const card = rrCardById(msg.ruleId);
      if (!card) return;
      me.rrRuleId = card.id;
      this.broadcast(this.publicState());
      // 全部玩家(含機器人)都選好了才自動進入賽跑，機器人的選卡由runRulesRaceBotTick()自己補上
      if ([...this.players.values()].every((p) => p.rrRuleId)) this.rrStartRacing();
      return;
    }

    if (msg.type === "rrForceStartRacing" && session.id === this.hostId && this.phase === "playing" && this.roundPhase === "picking") {
      // 房主提前強制開始：幫還沒選的人(不管真人或機器人)隨機分配1張規則卡
      for (const p of this.players.values()) {
        if (!p.rrRuleId) p.rrRuleId = RULESRACE_RULE_CARDS[Math.floor(Math.random() * RULESRACE_RULE_CARDS.length)].id;
      }
      this.rrStartRacing();
      return;
    }

    if (msg.type === "rrTakeTurn" && this.phase === "playing" && this.roundPhase === "racing" && !this.rrPendingOffice) {
      const currentId = this.rrCurrentTurnPlayerId();
      if (!currentId || currentId !== session.id) return; // 只有輪到的那位玩家能行動
      this.rrProcessTurn(currentId, !!msg.useEscapeCard);
      return;
    }

    if (
      msg.type === "rrOfficeChoice" &&
      this.phase === "playing" &&
      this.roundPhase === "racing" &&
      this.rrPendingOffice &&
      this.rrPendingOffice.playerId === session.id
    ) {
      this.rrResolveOfficeChoice(session.id, msg);
      return;
    }

    if (msg.type === "endPhaseEarly" && session.id === this.hostId && this.phase === "playing" && this.roundPhase === "racing") {
      // 房主提前結束整場賽跑：還沒抵達終點的人依目前所在格數由遠到近排名次
      this.finishRulesRace("hostEnded");
      return;
    }
  }

  // 這回合的主要進場點：先判斷是不是被關在監獄裡(走逃獄判定)，否則走一般的擲骰移動鏈(可能因為
  // 規則卡「重擲」或辦公室選項「再擲一次」而連續觸發好幾次，全部算同一回合)
  rrProcessTurn(playerId, useEscapeCard) {
    const p = this.players.get(playerId);
    if (!p) return;
    const events = [];
    this.rrChainCount = 0;
    if (p.rrInPrison) {
      this.rrResolvePrisonAttempt(playerId, useEscapeCard, events);
    } else {
      this.rrResolveRollChain(playerId, events, false);
    }
    this.rrFinalizeTurnIfNotPending(playerId, events);
  }

  rrResolvePrisonAttempt(playerId, useEscapeCard, events) {
    const p = this.players.get(playerId);
    if (useEscapeCard && p.rrEscapeCards > 0) {
      p.rrEscapeCards -= 1;
      p.rrInPrison = false;
      events.push("花費1張逃獄卡直接出獄，照常擲骰移動");
      this.rrResolveRollChain(playerId, events, false); // 用卡出獄的這回合可以照常移動，不是bonus move
      return;
    }
    const leniency = this.rrGroupRule === "red"; // 團體規則「監獄從寬」：任何骰面都算成功出獄
    const face = rrRoll(RR_NORMAL_DIE_FACES);
    events.push(`逃獄判定擲出「${rrFaceLabel(face)}」`);
    if (face === "escape" || leniency) {
      p.rrInPrison = false;
      events.push("成功出獄！這回合不移動");
    } else {
      events.push("沒能出獄，繼續蹲監獄，這回合不移動");
    }
  }

  // 擲骰＋移動的核心邏輯，可能被「規則卡重擲」「辦公室再擲一次」遞迴呼叫好幾次(isBonusMove標記
  // 這次移動是不是那種「額外」移動——額外移動就算降落辦公室格也不會有任何好處)
  rrResolveRollChain(playerId, events, isBonusMove) {
    this.rrChainCount++;
    if (this.rrChainCount > RR_MAX_CHAIN_ROLLS) {
      events.push("重擲次數已達上限，這回合到此為止");
      return;
    }
    const p = this.players.get(playerId);
    const card = rrCardById(p.rrRuleId);
    const useSpecial = !!(card && card.effect.type === "specialDieIfLast" && this.rrIsLast(playerId));
    const face = rrRoll(useSpecial ? RR_SPECIAL_DIE_FACES : RR_NORMAL_DIE_FACES);
    events.push(`擲出「${rrFaceLabel(face)}」${useSpecial ? "（規則卡觸發：改用特殊骰）" : ""}`);

    if (face === "prison") {
      p.rrInPrison = true;
      events.push("直接被關進監獄，這回合不移動");
      return;
    }
    if (face === "escape") {
      p.rrEscapeCards += 1;
      events.push("獲得1張逃獄卡，這回合不移動");
      return;
    }

    let steps = face; // 數字面
    let rerollTriggered = false;
    if (card) {
      const eff = card.effect;
      if (eff.type === "extraStepsOnRoll" && eff.roll === face) {
        steps += eff.bonus;
        events.push(`規則卡觸發：多走${eff.bonus}格`);
      } else if (eff.type === "gainEscapeOnRoll" && eff.roll === face) {
        p.rrEscapeCards += 1;
        events.push("規則卡觸發：獲得1張逃獄卡");
      } else if (eff.type === "rerollOnRoll" && eff.roll === face) {
        rerollTriggered = true;
      } else if (eff.type === "pushBackLeaderOnRoll" && eff.roll === face) {
        const leaderId = this.rrLeaderId(playerId);
        if (leaderId) {
          const leader = this.players.get(leaderId);
          leader.rrPosition = Math.max(0, leader.rrPosition - eff.amount);
          events.push(`規則卡觸發：${leader.name} 退後${eff.amount}格`);
        }
      } else if (eff.type === "passiveBonusIfHasEscapeCards" && p.rrEscapeCards > 0) {
        steps += eff.bonus;
        events.push(`規則卡被動：手上有逃獄卡，多走${eff.bonus}格`);
      }
    }
    if (this.rrGroupRule === "blue") {
      steps += 1;
      events.push("團體規則「全員加速」：多走1格");
    }

    if (rerollTriggered) {
      events.push("規則卡觸發：這次骰不算數，直接重擲");
      this.rrResolveRollChain(playerId, events, true);
      return;
    }

    this.rrApplyMovement(playerId, steps, events, isBonusMove);
  }

  rrApplyMovement(playerId, steps, events, isBonusMove) {
    const p = this.players.get(playerId);
    const oldPos = p.rrPosition;
    const newPos = Math.min(RR_TRACK_LENGTH, oldPos + steps);
    const card = rrCardById(p.rrRuleId);
    if (card && card.effect.type === "passOvertakePushBack") {
      for (const [id, opp] of this.players.entries()) {
        if (id === playerId || opp.rrFinished) continue;
        if (opp.rrPosition > oldPos && opp.rrPosition < newPos) {
          opp.rrPosition = Math.max(0, opp.rrPosition - card.effect.amount);
          events.push(`規則卡觸發：經過 ${opp.name}，${opp.name} 退後${card.effect.amount}格`);
        }
      }
    }
    if (card && card.effect.type === "landOnPlayerPushBack" && newPos < RR_TRACK_LENGTH) {
      for (const [id, opp] of this.players.entries()) {
        if (id === playerId || opp.rrFinished) continue;
        if (opp.rrPosition === newPos) {
          opp.rrPosition = Math.max(0, opp.rrPosition - card.effect.amount);
          events.push(`規則卡觸發：降落在 ${opp.name} 的格子上，${opp.name} 退後${card.effect.amount}格`);
        }
      }
    }
    p.rrPosition = newPos;
    events.push(`移動到第${newPos}格`);
    this.rrLandingEffects(playerId, newPos, events, isBonusMove);
  }

  rrLandingEffects(playerId, newPos, events, isBonusMove) {
    const p = this.players.get(playerId);
    if (newPos >= RR_TRACK_LENGTH) {
      this.rrFinishPlayer(playerId, events);
      return;
    }
    if (RR_PRISON_SQUARES.includes(newPos)) {
      p.rrInPrison = true;
      events.push("降落在監獄格，被關進監獄");
      return;
    }
    if (RR_OFFICE_SQUARES.includes(newPos) && !isBonusMove) {
      this.rrPendingOffice = { playerId };
      events.push("降落在辦公室格，等待選擇（拿逃獄卡／再擲一次／修改團體規則）");
      return;
    }
    // 額外移動(isBonusMove)降落辦公室格沒有好處，或降落在普通空格：什麼都不用做，這回合正常結束
  }

  rrFinishPlayer(playerId, events) {
    const p = this.players.get(playerId);
    p.rrFinished = true;
    p.rrPosition = RR_TRACK_LENGTH;
    this.rrFinishOrder.push(playerId);
    p.rrFinishRank = this.rrFinishOrder.length;
    events.push(`抵達終點！第${p.rrFinishRank}名`);
    if (this.rrGroupRule === "yellow") {
      for (const [id, other] of this.players.entries()) {
        if (id !== playerId && !other.rrFinished) other.rrEscapeCards += 1;
      }
      events.push("團體規則「資源共享」：其餘還沒抵達的人各獲得1張逃獄卡");
    }
  }

  rrResolveOfficeChoice(playerId, msg) {
    this.rrPendingOffice = null;
    const events = [];
    const p = this.players.get(playerId);
    const choice = msg.choice;
    if (choice === "escape") {
      p.rrEscapeCards += 1;
      events.push("辦公室選擇：拿1張逃獄卡");
    } else if (choice === "reroll") {
      events.push("辦公室選擇：再擲一次");
      this.rrResolveRollChain(playerId, events, true);
    } else if (choice === "grouprule" && RULESRACE_GROUP_RULES[msg.groupRuleKey]) {
      this.rrGroupRule = msg.groupRuleKey;
      events.push(`辦公室選擇：修改團體規則為「${RULESRACE_GROUP_RULES[msg.groupRuleKey].label}」`);
    } else {
      p.rrEscapeCards += 1; // 防呆：選項不合法時視同拿逃獄卡，不讓回合卡死
      events.push("辦公室選擇：拿1張逃獄卡");
    }
    this.rrFinalizeTurnIfNotPending(playerId, events);
  }

  // 統一收尾：如果這回合的行動鏈結束時還卡在rrPendingOffice(有人正在等三選一)，只廣播進度、不換人；
  // 否則檢查是不是所有人都抵達終點(結束遊戲)，不然就換下一位還沒抵達終點的人
  rrFinalizeTurnIfNotPending(playerId, events) {
    const p = this.players.get(playerId);
    this.broadcast({ type: "rrTurnResult", playerId, playerName: p ? p.name : "?", events, pending: !!this.rrPendingOffice });
    if (this.rrPendingOffice) {
      this.broadcast(this.publicState());
      return;
    }
    if (this.rrFinishOrder.length >= this.players.size) {
      this.finishRulesRace("allFinished");
      return;
    }
    this.rrAdvanceTurn();
    this.broadcast(this.publicState());
  }

  rrAdvanceTurn() {
    if (!this.rrTurnOrder.length) return;
    for (let i = 1; i <= this.rrTurnOrder.length; i++) {
      const idx = (this.rrTurnIndex + i) % this.rrTurnOrder.length;
      const id = this.rrTurnOrder[idx];
      const p = this.players.get(id);
      if (p && !p.rrFinished) {
        this.rrTurnIndex = idx;
        return;
      }
    }
  }

  rrCurrentTurnPlayerId() {
    if (!this.rrTurnOrder.length) return null;
    return this.rrTurnOrder[this.rrTurnIndex] || null;
  }

  // 依規則卡文字字數(比照節目「字數少先手」)排出手順序，字數打平用隨機值當第二排序鍵——
  // 數位聚會版沒辦法真人猜拳決勝，改成隨機決定(詳見規則文件簡化說明6)
  rrStartRacing() {
    const withTiebreak = [...this.players.entries()].map(([id, p]) => {
      const card = rrCardById(p.rrRuleId);
      return { id, len: card ? card.text.length : 0, jitter: Math.random() };
    });
    withTiebreak.sort((a, b) => a.len - b.len || a.jitter - b.jitter);
    this.rrTurnOrder = withTiebreak.map((e) => e.id);
    this.rrTurnIndex = 0;
    this.roundPhase = "racing";
    this.broadcast(this.publicState());
  }

  rrIsLast(playerId) {
    const unfinished = [...this.players.entries()].filter(([, p]) => !p.rrFinished);
    if (!unfinished.length) return false;
    const minPos = Math.min(...unfinished.map(([, p]) => p.rrPosition));
    const p = this.players.get(playerId);
    return !!(p && !p.rrFinished && p.rrPosition === minPos);
  }

  rrLeaderId(excludeId) {
    const candidates = [...this.players.entries()].filter(([id, p]) => id !== excludeId && !p.rrFinished);
    if (!candidates.length) return null;
    candidates.sort((a, b) => b[1].rrPosition - a[1].rrPosition);
    return candidates[0][0];
  }

  // 單局計分制，比照virus_game.md/turtlesoup/coopholdem的做法：不套用跨遊戲通用的
  // computeDeathMatchSelection，遊戲結束直接分寶石，見rules/rulesrace_game.md「結算規則」
  finishRulesRace(reason) {
    this.phase = "ended";
    const unfinished = [...this.players.keys()].filter((id) => !this.rrFinishOrder.includes(id));
    unfinished.sort((a, b) => {
      const pa = this.players.get(a).rrPosition;
      const pb = this.players.get(b).rrPosition;
      if (pa !== pb) return pb - pa; // 格數多的排前面(離終點近)
      return this.rrTurnOrder.indexOf(a) - this.rrTurnOrder.indexOf(b);
    });
    const finalOrder = [...this.rrFinishOrder, ...unfinished];
    const n = finalOrder.length;
    const gemsEarned = {};
    finalOrder.forEach((id, idx) => {
      const rank = idx + 1;
      const fromBottom = n - rank + 1;
      let delta = 0;
      if (rank === 1) delta = 3;
      else if (rank === 2) delta = 2;
      else if (rank === 3) delta = 1;
      else if (fromBottom === 1) delta = -5;
      else if (fromBottom === 2) delta = -3;
      else if (fromBottom === 3) delta = -1;
      if (delta !== 0) {
        const p = this.players.get(id);
        p.gems = Math.max(0, (p.gems || 0) + delta);
        gemsEarned[id] = delta;
      }
    });
    const results = finalOrder.map((id, idx) => {
      const p = this.players.get(id);
      return {
        id,
        name: p.name,
        rank: idx + 1,
        finished: !!p.rrFinished,
        position: p.rrPosition,
        gemsEarned: gemsEarned[id] || 0,
      };
    });
    this.broadcast({ type: "rulesRaceResult", reason, results });
    this.broadcast(this.publicState());
  }

  // bot決策：picking階段幫還沒選卡的機器人隨機選1張(全員選完會自動進入racing，見rrPickRule)；
  // racing階段如果卡在rrPendingOffice就代替機器人做三選一，否則只在「輪到機器人」時才代它送出
  // rrTakeTurn(真人玩家的回合什麼都不做，等真人自己按)——跟其他款遊戲一樣透過假WebSocket重用
  // 既有的handleRulesRaceMessage，不用另外寫一份平行邏輯
  scheduleRulesRaceBotTick() {
    setTimeout(() => {
      if (this.gameType !== "rulesrace" || this.phase !== "playing" || !this.botSockets || !this.botSockets.size) return;
      try {
        this.runRulesRaceBotTick();
      } catch (err) {
        console.error("[GameRoom] 規則賽跑機器人行動時發生例外：", err);
      }
      this.scheduleRulesRaceBotTick();
    }, 700 + Math.random() * 600);
  }

  runRulesRaceBotTick() {
    if (this.roundPhase === "picking") {
      let changed = false;
      for (const botId of this.botSockets.keys()) {
        const bot = this.players.get(botId);
        if (bot && !bot.rrRuleId) {
          bot.rrRuleId = RULESRACE_RULE_CARDS[Math.floor(Math.random() * RULESRACE_RULE_CARDS.length)].id;
          changed = true;
        }
      }
      if (changed) {
        this.broadcast(this.publicState());
        if ([...this.players.values()].every((p) => p.rrRuleId)) this.rrStartRacing();
      }
      return;
    }
    if (this.roundPhase !== "racing") return;
    if (this.rrPendingOffice) {
      const pid = this.rrPendingOffice.playerId;
      const fakeWs = this.botSockets.get(pid);
      if (fakeWs) {
        const choices = ["escape", "reroll", "grouprule"];
        const choice = choices[Math.floor(Math.random() * choices.length)];
        const groupRuleKey = choice === "grouprule" ? ["blue", "red", "yellow"][Math.floor(Math.random() * 3)] : undefined;
        this.onMessage(fakeWs, { type: "rrOfficeChoice", choice, groupRuleKey });
      }
      return;
    }
    const currentId = this.rrCurrentTurnPlayerId();
    if (!currentId) return;
    const fakeWs = this.botSockets.get(currentId);
    if (!fakeWs) return; // 輪到真人，機器人這一步什麼都不用做
    const bot = this.players.get(currentId);
    const useEscapeCard = !!(bot && bot.rrInPrison && bot.rrEscapeCards > 0 && Math.random() < 0.7);
    this.onMessage(fakeWs, { type: "rrTakeTurn", useEscapeCard });
  }

  // ---------------- secret number (秘密數字) — 魔鬼的計謀系列第三款，詳見rules/secretnumber_game.md ----------------

  secretNumberPublicState() {
    return {
      type: "state",
      gameType: "secretnumber",
      phase: this.phase,
      hostId: this.hostId,
      roundMinutes: this.snRoundMinutes,
      roundEndsAt: this.snRoundEndsAt,
      ticketPrice: SN_TICKET_PRICE,
      tradeLog: this.snTradeLog, // 公開：只有「誰跟誰用了哪種情報票交易」，不含交易結果內容(結果只私訊給當事兩人)
      finalResult: this.phase === "ended" ? this.snFinalResult : null,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        gems: p.gems || 0,
        snTickets: p.snTickets || snFreshTickets(), // 手上剩幾張各類情報票是公開資訊(不洩漏任何數字線索，只是庫存)
      })),
    };
  }

  handleSecretNumberMessage(ws, session, msg, me) {
    if (msg.type === "startSecretNumber" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      const n = this.players.size;
      if (n < SECRETNUMBER_MIN_PLAYERS) return;
      const minutes = Math.min(Math.max(Number(msg.roundMinutes) || SN_DEFAULT_ROUND_MINUTES, 1), 60);
      this.snRoundMinutes = minutes;

      // 從1~100隨機抽出n個不重複號碼，隨機分配給每位玩家(含機器人)——連玩家本人都不會被告知，
      // 整場遊戲沒有任何一則訊息會把snNumbers[自己的id]送給那個人自己
      const pool = [];
      for (let i = SN_NUMBER_MIN; i <= SN_NUMBER_MAX; i++) pool.push(i);
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      const ids = [...this.players.keys()];
      this.snNumbers = {};
      ids.forEach((id, idx) => {
        this.snNumbers[id] = pool[idx];
      });

      for (const p of this.players.values()) {
        p.snTickets = snFreshTickets();
        p.snTradeTo = null;
        p.snTradeFrom = null;
        p.snTradedWith = [];
        p.snGuessOwn = null;
        p.snGuessOthers = {};
      }
      this.snTradeLog = [];
      this.snFinalResult = null;
      this.phase = "playing";
      this.snPhaseToken++;
      const token = this.snPhaseToken;
      this.snRoundEndsAt = Date.now() + minutes * 60 * 1000;
      this.broadcast(this.publicState());
      this.scheduleSnToken(minutes * 60 * 1000 + 500, token, () => this.finishSecretNumber("timeout"));
      if (this.botSockets && this.botSockets.size > 0) this.scheduleSecretNumberBotTick();
      return;
    }

    if (msg.type === "snProposeTrade" && this.phase === "playing") {
      const ticketType = msg.ticketType;
      const targetId = msg.targetId;
      if (!SN_TICKET_TYPES.includes(ticketType) || !targetId || targetId === session.id) return;
      const target = this.players.get(targetId);
      if (!target) return;
      // 一次只能有1筆交易邀請在等待，雙方都要檢查(理由跟殭屍遊戲proposeTouch完全一樣，避免交叉卡住)
      if (me.snTradeTo || me.snTradeFrom || target.snTradeTo || target.snTradeFrom) return;
      if ((me.snTickets[ticketType] || 0) <= 0) return;

      me.snTradeTo = { targetId, ticketType };
      target.snTradeFrom = { fromId: session.id, fromName: me.name, ticketType };
      this.send(ws, { type: "snTradeRequestSent", targetId, targetName: target.name, ticketType });
      const targetWs = [...this.sessions.entries()].find(([, s]) => s.id === targetId)?.[0];
      if (targetWs) this.send(targetWs, { type: "snTradeRequestIncoming", fromId: session.id, fromName: me.name, ticketType });
      return;
    }

    if (msg.type === "snCancelTrade" && this.phase === "playing") {
      if (!me.snTradeTo) return;
      const targetId = me.snTradeTo.targetId;
      const target = this.players.get(targetId);
      me.snTradeTo = null;
      if (target) target.snTradeFrom = null;
      this.send(ws, { type: "snTradeCancelled" });
      const targetWs = [...this.sessions.entries()].find(([, s]) => s.id === targetId)?.[0];
      if (targetWs) this.send(targetWs, { type: "snTradeRequestWithdrawn", fromId: session.id, fromName: me.name });
      return;
    }

    if (msg.type === "snRespondTrade" && this.phase === "playing") {
      const fromEntry = me.snTradeFrom;
      if (!fromEntry) return;
      const from = this.players.get(fromEntry.fromId);
      me.snTradeFrom = null;
      if (from) from.snTradeTo = null;
      const fromWs = [...this.sessions.entries()].find(([, s]) => s.id === fromEntry.fromId)?.[0];

      if (!msg.accept || !from) {
        if (fromWs) this.send(fromWs, { type: "snTradeRequestDeclined", byId: session.id, byName: me.name });
        return;
      }

      const ticketType = fromEntry.ticketType;
      // 防呆：理論上busy lock(snTradeTo/snTradeFrom)已經擋住雙方在等待期間做其他交易，這裡再保險檢查一次
      // 手上是不是真的還有這種票，避免任何邊界情況(例如中途重連)導致票數扣成負的
      if ((from.snTickets[ticketType] || 0) <= 0 || (me.snTickets[ticketType] || 0) <= 0) {
        if (fromWs) this.send(fromWs, { type: "snTradeFailed", reason: "情報票不夠，交易取消" });
        this.send(ws, { type: "snTradeFailed", reason: "情報票不夠，交易取消" });
        this.broadcast(this.publicState());
        return;
      }

      from.snTickets[ticketType] -= 1;
      me.snTickets[ticketType] -= 1;
      const numA = this.snNumbers[fromEntry.fromId];
      const numB = this.snNumbers[session.id];
      const resultText = snTicketResult(ticketType, numA, numB);
      if (!(from.snTradedWith || []).includes(session.id)) from.snTradedWith = [...(from.snTradedWith || []), session.id];
      if (!(me.snTradedWith || []).includes(fromEntry.fromId)) me.snTradedWith = [...(me.snTradedWith || []), fromEntry.fromId];

      if (fromWs) this.send(fromWs, { type: "snTradeResult", withId: session.id, withName: me.name, ticketType, result: resultText });
      this.send(ws, { type: "snTradeResult", withId: fromEntry.fromId, withName: from.name, ticketType, result: resultText });

      this.snTradeLog.unshift({ aId: fromEntry.fromId, aName: from.name, bId: session.id, bName: me.name, ticketType, ts: Date.now() });
      this.snTradeLog = this.snTradeLog.slice(0, 50);
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "snBuyTicket" && this.phase === "playing") {
      const ticketType = msg.ticketType;
      if (!SN_TICKET_TYPES.includes(ticketType)) return;
      if ((me.gems || 0) < SN_TICKET_PRICE) return;
      me.gems -= SN_TICKET_PRICE;
      me.snTickets[ticketType] = (me.snTickets[ticketType] || 0) + 1;
      this.send(ws, { type: "snBuyTicketResult", ticketType, gemsLeft: me.gems });
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "snSetGuess" && this.phase === "playing") {
      const targetId = msg.targetId === undefined ? null : msg.targetId;
      let value = msg.value;
      if (value !== null && value !== undefined) {
        value = Math.round(Number(value));
        if (!Number.isFinite(value) || value < SN_NUMBER_MIN || value > SN_NUMBER_MAX) return;
      } else {
        value = null;
      }
      if (targetId === null) {
        me.snGuessOwn = value;
      } else {
        if (targetId === session.id || !this.players.has(targetId)) return;
        const others = { ...(me.snGuessOthers || {}) };
        if (value === null) delete others[targetId];
        else others[targetId] = value;
        me.snGuessOthers = others;
      }
      this.send(ws, { type: "yourSecretNumberGuesses", guessOwn: me.snGuessOwn, guessOthers: me.snGuessOthers });
      return;
    }

    if (msg.type === "endPhaseEarly" && session.id === this.hostId && this.phase === "playing") {
      this.finishSecretNumber("hostEnded");
      return;
    }
  }

  scheduleSnToken(delayMs, token, fn) {
    setTimeout(() => {
      if (this.snPhaseToken === token) fn();
    }, delayMs);
  }

  // 單局計分制，比照virus_game.md/rulesrace_game.md的做法：不套用跨遊戲通用的computeDeathMatchSelection，
  // 遊戲結束直接分寶石，見rules/secretnumber_game.md「結算規則」
  finishSecretNumber(reason) {
    this.phase = "ended";
    this.snPhaseToken++; // 讓任何還沒觸發的逾時排程失效(房主提前結束的情況)

    const scores = {};
    for (const [id, p] of this.players.entries()) {
      let score = 0;
      const myNumber = this.snNumbers[id];
      if (p.snGuessOwn !== null && p.snGuessOwn !== undefined) {
        score += p.snGuessOwn === myNumber ? SN_GUESS_OWN_CORRECT : SN_GUESS_OWN_WRONG;
      }
      for (const [targetId, guessVal] of Object.entries(p.snGuessOthers || {})) {
        if (targetId === id || !this.players.has(targetId)) continue;
        const actual = this.snNumbers[targetId];
        score += guessVal === actual ? SN_GUESS_OTHER_CORRECT : SN_GUESS_OTHER_WRONG;
      }
      scores[id] = score;
    }

    const scoreValues = Object.values(scores);
    const minScore = scoreValues.length ? Math.min(...scoreValues) : 0;
    const minCount = scoreValues.filter((s) => s === minScore).length;
    const uniqueMin = minCount === 1;

    const results = [...this.players.entries()]
      .map(([id, p]) => {
        const score = scores[id];
        let delta = 0;
        if (uniqueMin && score === minScore) delta = -3;
        else if (score <= -1) delta = -2;
        else if (score <= 4) delta = -1;
        p.gems = Math.max(0, (p.gems || 0) + delta);
        return {
          id,
          name: p.name,
          secretNumber: this.snNumbers[id],
          guessOwn: p.snGuessOwn,
          guessOthers: p.snGuessOthers || {},
          score,
          gemsEarned: delta,
        };
      })
      .sort((a, b) => b.score - a.score);

    this.snFinalResult = { reason, results };
    this.broadcast({ type: "secretNumberResult", reason, results });
    this.broadcast(this.publicState());
  }

  // bot決策：每個tick每位機器人最多做1個動作，優先回應收到的交易邀請，其次可能主動發起新交易
  // (優先找還沒交易過的對象)，偶爾花寶石買情報票，其餘時間視情況更新自己的猜測欄位——跟其他款
  // 遊戲一樣透過假WebSocket重用既有的handleSecretNumberMessage，不用另外寫一份平行邏輯
  scheduleSecretNumberBotTick() {
    setTimeout(() => {
      if (this.gameType !== "secretnumber" || this.phase !== "playing" || !this.botSockets || !this.botSockets.size) return;
      try {
        this.runSecretNumberBotTick();
      } catch (err) {
        console.error("[GameRoom] 秘密數字機器人行動時發生例外：", err);
      }
      this.scheduleSecretNumberBotTick();
    }, 800 + Math.random() * 700);
  }

  runSecretNumberBotTick() {
    const remainingMs = (this.snRoundEndsAt || 0) - Date.now();
    for (const botId of this.botSockets.keys()) {
      const bot = this.players.get(botId);
      const fakeWs = this.botSockets.get(botId);
      if (!bot || !fakeWs) continue;

      if (bot.snTradeFrom) {
        // 收到交易邀請：機器人大多數時候會接受(貼近節目「多數人選擇互相交易換情報」的氛圍)
        this.onMessage(fakeWs, { type: "snRespondTrade", accept: Math.random() < 0.85 });
        continue;
      }

      if (!bot.snTradeTo && Math.random() < 0.5) {
        const availableTypes = SN_TICKET_TYPES.filter((t) => (bot.snTickets[t] || 0) > 0);
        const others = [...this.players.keys()].filter((id) => id !== botId);
        const untried = others.filter((id) => !(bot.snTradedWith || []).includes(id));
        const pool = untried.length ? untried : others;
        if (availableTypes.length && pool.length) {
          const targetId = pool[Math.floor(Math.random() * pool.length)];
          const target = this.players.get(targetId);
          if (target && !target.snTradeFrom && !target.snTradeTo) {
            const ticketType = availableTypes[Math.floor(Math.random() * availableTypes.length)];
            this.onMessage(fakeWs, { type: "snProposeTrade", targetId, ticketType });
            continue;
          }
        }
      }

      if ((bot.gems || 0) >= SN_TICKET_PRICE && Math.random() < 0.06) {
        const ticketType = SN_TICKET_TYPES[Math.floor(Math.random() * SN_TICKET_TYPES.length)];
        this.onMessage(fakeWs, { type: "snBuyTicket", ticketType });
        continue;
      }

      // 猜測策略故意簡化(不做真的最佳策略推理)：時限快到、或有一定機率時，先確保自己的猜測欄位有填，
      // 沒有真的利用交易拿到的情報做精準推理，純粹保證遊戲能跑完整局、不會卡在「機器人完全沒填答案」
      if (bot.snGuessOwn === null || bot.snGuessOwn === undefined) {
        if (remainingMs < 20000 || Math.random() < 0.3) {
          this.onMessage(fakeWs, { type: "snSetGuess", targetId: null, value: 1 + Math.floor(Math.random() * 100) });
        }
      } else if (Math.random() < 0.05) {
        const others = [...this.players.keys()].filter((id) => id !== botId);
        const untriedGuess = others.filter((id) => (bot.snGuessOthers || {})[id] === undefined);
        if (untriedGuess.length) {
          const targetId = untriedGuess[Math.floor(Math.random() * untriedGuess.length)];
          this.onMessage(fakeWs, { type: "snSetGuess", targetId, value: 1 + Math.floor(Math.random() * 100) });
        }
      }
    }
  }

  // ---------------- zoo game (動物園) — 魔鬼的計謀系列第四款，詳見rules/zoogame_game.md ----------------

  zooGamePublicState() {
    return {
      type: "state",
      gameType: "zoogame",
      phase: this.phase,
      hostId: this.hostId,
      roundPhase: this.roundPhase, // "bidding" | "placing"，只有phase==="playing"時才有意義
      board: this.zgBoard,
      currentBoxes: this.zgCurrentBoxes, // { A: [animal,...], B: [animal,...] } 這一輪公開的兩箱內容
      bidEndsAt: this.zgRoundEndsAt,
      pendingPlacement: this.zgPendingPlacement, // { placerId, box, tiles, filled } 有人正在逐塊放置
      roundLog: this.zgRoundLog, // 公開：每輪拍賣結算後的完整紀錄(含雙方押注金額)，最新在最前面
      finalResult: this.phase === "ended" ? this.zgFinalResult : null,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        gems: p.gems || 0,
        zgCoins: p.zgCoins || 0,
        // 只公開自己選定要公開的那1個位置的動物，其餘2個動物＋順序＋條件卡都是秘密(結算才公開)
        zgRevealed: p.zgSequence && p.zgSequence.length && p.zgRevealIndex !== null ? p.zgSequence[p.zgRevealIndex] : null,
        zgBidSubmitted: !!p.zgBid, // 這一輪是否已經送出密封下注(不洩漏內容，密封拍賣的精神)
      })),
    };
  }

  handleZooGameMessage(ws, session, msg, me) {
    if (msg.type === "startZooGame" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      const n = this.players.size;
      if (n < ZOOGAME_MIN_PLAYERS) return;

      for (const p of this.players.values()) {
        p.zgSequence = zgRandomSequence();
        p.zgRevealIndex = Math.floor(Math.random() * p.zgSequence.length);
        p.zgCondition = zgRandomCondition();
        p.zgCoins = ZG_STARTING_COINS;
        p.zgBid = null;
      }
      this.zgBoard = new Array(ZG_GRID_SIZE * ZG_GRID_SIZE).fill(null);
      this.zgRoundLog = [];
      this.zgFinalResult = null;
      this.zgPendingPlacement = null;
      this.phase = "playing";

      // 私訊每位真人玩家自己的目標序列＋公開哪個位置＋條件卡——這些是秘密狀態，不在publicState裡；
      // 機器人不需要送(它們的AI直接讀this.players.get(botId)本身)
      for (const [pws, psession] of this.sessions.entries()) {
        const p = this.players.get(psession.id);
        if (!p) continue;
        this.send(pws, { type: "yourZooGameSetup", sequence: p.zgSequence, revealIndex: p.zgRevealIndex, condition: p.zgCondition });
      }

      this.zgStartRound();
      if (this.botSockets && this.botSockets.size > 0) this.scheduleZooGameBotTick();
      return;
    }

    if (msg.type === "zgSubmitBid" && this.phase === "playing" && this.roundPhase === "bidding") {
      const box = msg.box === "A" || msg.box === "B" ? msg.box : null;
      const amount = Math.round(Number(msg.amount));
      if (!box || !Number.isInteger(amount) || amount < 0 || amount > (me.zgCoins || 0)) return;
      me.zgBid = { box, amount };
      this.broadcast(this.publicState()); // 只廣播「已送出」的布林狀態，金額本身要等揭曉才會公開(密封拍賣)
      // 全部玩家(含機器人)都送出密封下注才自動揭曉；房主也可以用zgForceResolveBidding提前結算
      if ([...this.players.values()].every((p) => p.zgBid)) this.zgResolveBidding();
      return;
    }

    if (msg.type === "zgForceResolveBidding" && session.id === this.hostId && this.phase === "playing" && this.roundPhase === "bidding") {
      this.zgResolveBidding();
      return;
    }

    if (
      msg.type === "zgPlaceTile" &&
      this.phase === "playing" &&
      this.roundPhase === "placing" &&
      this.zgPendingPlacement &&
      this.zgPendingPlacement.placerId === session.id
    ) {
      const pending = this.zgPendingPlacement;
      const tileIndex = Math.round(Number(msg.tileIndex));
      const cellIndex = Math.round(Number(msg.cellIndex));
      if (!Number.isInteger(tileIndex) || tileIndex < 0 || tileIndex >= pending.tiles.length) return;
      if (pending.filled.includes(tileIndex)) return;
      if (!Number.isInteger(cellIndex) || cellIndex < 0 || cellIndex >= this.zgBoard.length) return;
      if (this.zgBoard[cellIndex] !== null) return;

      this.zgBoard[cellIndex] = pending.tiles[tileIndex];
      pending.filled.push(tileIndex);

      if (pending.filled.length >= pending.tiles.length) {
        this.zgPendingPlacement = null;
        this.broadcast(this.publicState());
        this.zgStartRound(); // 這箱全部放完了，繼續下一輪拍賣(棋盤剛好填滿的話zgStartRound()自己會判斷結束)
      } else {
        this.broadcast(this.publicState());
      }
      return;
    }

    if (msg.type === "endPhaseEarly" && session.id === this.hostId && this.phase === "playing") {
      this.zgFinishGame("hostEnded");
      return;
    }
  }

  scheduleZgToken(delayMs, token, fn) {
    setTimeout(() => {
      if (this.zgPhaseToken === token) fn();
    }, delayMs);
  }

  // 開新一輪拍賣：先檢查棋盤是否已滿(滿了就直接結算整場遊戲)，否則抽出這一輪A/B箱的內容、清空
  // 所有人上一輪殘留的密封下注、進入"bidding"子階段並排一個逾時自動結算的排程
  zgStartRound() {
    const emptyCount = this.zgBoard.filter((c) => c === null).length;
    if (emptyCount <= 0) {
      this.zgFinishGame("boardFull");
      return;
    }
    const tileCount = Math.min(ZG_TILES_PER_ROUND, emptyCount);
    this.zgCurrentBoxes = { A: zgRandomBox(tileCount), B: zgRandomBox(tileCount) };
    for (const p of this.players.values()) p.zgBid = null;
    this.roundPhase = "bidding";
    this.zgPhaseToken++;
    const token = this.zgPhaseToken;
    this.zgRoundEndsAt = Date.now() + ZG_BID_SECONDS * 1000;
    this.broadcast(this.publicState());
    this.scheduleZgToken(ZG_BID_SECONDS * 1000 + 500, token, () => this.zgResolveBidding());
  }

  // 揭曉這一輪的密封下注、結算「反向拍賣」：兩箱總押注金額較低的獲勝，籌碼不論輸贏一律扣除、不
  // 退還；獲勝箱裡個人出價最高者取得放置權(進入"placing"子階段，等待逐塊指定要放哪個空格)；如果
  // 獲勝箱沒有任何人押正數籌碼，系統自動把磚塊依序填進棋盤目前最前面的空格，直接進入下一輪
  zgResolveBidding() {
    if (this.phase !== "playing" || this.roundPhase !== "bidding") return;
    this.zgPhaseToken++; // 讓這一輪的逾時排程(以及任何其他殘留排程)失效，避免之後重複結算同一輪
    const boxes = this.zgCurrentBoxes;
    if (!boxes) return;

    for (const p of this.players.values()) {
      if (!p.zgBid) p.zgBid = { box: "A", amount: 0 }; // 沒送出的人視同押A箱0元(防呆，理論上時限到才會發生)
    }

    let sumA = 0;
    let sumB = 0;
    const bidsSnapshot = [];
    for (const [id, p] of this.players.entries()) {
      const amount = Math.max(0, Math.min(p.zgBid.amount, p.zgCoins || 0));
      if (p.zgBid.box === "A") sumA += amount;
      else sumB += amount;
      bidsSnapshot.push({ id, name: p.name, box: p.zgBid.box, amount });
      p.zgCoins = Math.max(0, (p.zgCoins || 0) - amount); // 不論輸贏一律扣除、不可退還
    }

    const winningBox = sumA === sumB ? (Math.random() < 0.5 ? "A" : "B") : sumA < sumB ? "A" : "B";
    const tiles = boxes[winningBox];

    // 放置權：獲勝箱裡個人出價最高者(要押正數金額才有資格)，同分用亂數公平決定其中一位
    const candidates = bidsSnapshot.filter((b) => b.box === winningBox && b.amount > 0);
    let placer = null;
    if (candidates.length) {
      const maxAmount = Math.max(...candidates.map((c) => c.amount));
      const top = candidates.filter((c) => c.amount === maxAmount);
      placer = top[Math.floor(Math.random() * top.length)];
    }

    const logEntry = {
      round: this.zgRoundLog.length + 1,
      boxA: boxes.A,
      boxB: boxes.B,
      sumA,
      sumB,
      winningBox,
      bids: bidsSnapshot,
      placerId: placer ? placer.id : null,
      placerName: placer ? placer.name : null,
      autoPlaced: !placer,
    };
    this.zgRoundLog.unshift(logEntry);
    this.zgRoundLog = this.zgRoundLog.slice(0, 30);
    this.broadcast({ type: "zgRoundResolved", ...logEntry });

    if (placer) {
      this.zgPendingPlacement = { placerId: placer.id, box: winningBox, tiles: [...tiles], filled: [] };
      this.roundPhase = "placing";
      this.broadcast(this.publicState());
    } else {
      // 沒有人有資格拿放置權：系統自動把磚塊依序填進棋盤目前最前面的空格(由左到右、由上到下)，
      // 直接繼續下一輪，不讓遊戲卡住
      let placed = 0;
      for (let i = 0; i < this.zgBoard.length && placed < tiles.length; i++) {
        if (this.zgBoard[i] === null) {
          this.zgBoard[i] = tiles[placed];
          placed++;
        }
      }
      this.zgStartRound();
    }
  }

  // 單局計分制，比照virus_game.md/rulesrace_game.md/secretnumber_game.md的做法：不套用跨遊戲通用的
  // computeDeathMatchSelection，遊戲結束直接分寶石，見rules/zoogame_game.md「玩法（逐步）」第5步
  zooGameFinishReasonLabel(reason) {
    return reason === "boardFull" ? "棋盤填滿" : reason === "hostEnded" ? "房主提前結束" : reason;
  }

  zgFinishGame(reason) {
    this.phase = "ended";
    this.zgPhaseToken++; // 讓任何還沒觸發的逾時排程失效(房主提前結束的情況)
    this.zgPendingPlacement = null;

    const results = [...this.players.entries()]
      .map(([id, p]) => {
        const seq = p.zgSequence || [];
        const matches = seq.length ? zgCountMatches(this.zgBoard, seq) : 0;
        let conditionMet = false;
        if (p.zgCondition) {
          const moreCount = zgCountAnimalOnBoard(this.zgBoard, p.zgCondition.more);
          const lessCount = zgCountAnimalOnBoard(this.zgBoard, p.zgCondition.less);
          conditionMet = moreCount > lessCount;
        }
        const finalPoints = conditionMet ? matches * 2 : matches;
        const delta = finalPoints >= ZG_SCORE_THRESHOLD ? 1 : -1;
        p.gems = Math.max(0, (p.gems || 0) + delta);
        return {
          id,
          name: p.name,
          sequence: seq,
          revealIndex: p.zgRevealIndex,
          condition: p.zgCondition,
          matches,
          conditionMet,
          finalPoints,
          gemsEarned: delta,
        };
      })
      .sort((a, b) => b.finalPoints - a.finalPoints);

    this.zgFinalResult = { reason, reasonLabel: this.zooGameFinishReasonLabel(reason), board: this.zgBoard, results };
    this.broadcast({ type: "zooGameResult", reason, reasonLabel: this.zooGameFinishReasonLabel(reason), board: this.zgBoard, results });
    this.broadcast(this.publicState());
  }

  // bot決策：每個tick每位機器人最多做1個動作——如果自己是目前的放置權得主，一口氣把剩下的磚塊隨機
  // 放進空格(策略故意簡化，不做真的最佳擺放推理)；否則在"bidding"子階段還沒送出密封下注時，隨機選
  // 一箱、押注金額是剩餘籌碼的一小部分——跟其他款遊戲一樣透過假WebSocket重用既有的
  // handleZooGameMessage，不用另外寫一份平行邏輯
  scheduleZooGameBotTick() {
    setTimeout(() => {
      if (this.gameType !== "zoogame" || this.phase !== "playing" || !this.botSockets || !this.botSockets.size) return;
      try {
        this.runZooGameBotTick();
      } catch (err) {
        console.error("[GameRoom] 動物園機器人行動時發生例外：", err);
      }
      this.scheduleZooGameBotTick();
    }, 700 + Math.random() * 600);
  }

  runZooGameBotTick() {
    for (const botId of this.botSockets.keys()) {
      const bot = this.players.get(botId);
      const fakeWs = this.botSockets.get(botId);
      if (!bot || !fakeWs) continue;

      if (this.roundPhase === "placing" && this.zgPendingPlacement && this.zgPendingPlacement.placerId === botId) {
        const pending = this.zgPendingPlacement;
        const remainingTileIdx = pending.tiles.map((_, i) => i).filter((i) => !pending.filled.includes(i));
        for (const tileIndex of remainingTileIdx) {
          if (this.zgPendingPlacement !== pending) break; // 這箱已經放完、換下一輪了，不要再繼續操作舊的pending
          const emptyCells = this.zgBoard.map((c, i) => (c === null ? i : -1)).filter((i) => i >= 0);
          if (!emptyCells.length) break;
          const cellIndex = emptyCells[Math.floor(Math.random() * emptyCells.length)];
          this.onMessage(fakeWs, { type: "zgPlaceTile", tileIndex, cellIndex });
        }
        continue;
      }

      if (this.roundPhase === "bidding" && !bot.zgBid) {
        const box = Math.random() < 0.5 ? "A" : "B";
        const maxBid = Math.floor((bot.zgCoins || 0) * 0.35);
        const amount = maxBid > 0 && Math.random() < 0.85 ? Math.floor(Math.random() * (maxBid + 1)) : 0;
        this.onMessage(fakeWs, { type: "zgSubmitBid", box, amount });
      }
    }
  }

  // ---------------- land grab (搶地盤) — 魔鬼的計謀系列第五款，詳見rules/landgrab_game.md ----------------

  landGrabPublicState() {
    return {
      type: "state",
      gameType: "landgrab",
      phase: this.phase,
      hostId: this.hostId,
      boardSize: LG_BOARD_SIZE,
      board: this.lgBoard,
      bonusCells: this.lgBonusCells,
      turnOrder: this.lgTurnOrder,
      currentTurnId: this.lgTurnOrder && this.lgTurnOrder.length ? this.lgTurnOrder[this.lgTurnIndex] : null,
      currentShapeId: this.lgCurrentShapeId,
      pendingChoices: this.lgPendingChoices, // 用了拼塊交換券之後的3個新選項，null代表還沒用
      turnLog: this.lgTurnLog, // 公開：每回合放置/跳過/使用交換券的紀錄，最新在最前面
      finalResult: this.phase === "ended" ? this.lgFinalResult : null,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        gems: p.gems || 0,
        lgFaceCell: p.lgFaceCell,
        lgCouponUsed: !!p.lgCouponUsed,
      })),
    };
  }

  handleLandGrabMessage(ws, session, msg, me) {
    if (msg.type === "startLandGrab" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      const ids = [...this.players.keys()];
      if (ids.length < LANDGRAB_MIN_PLAYERS) return;
      const shuffled = lgShuffle(ids);

      const size = LG_BOARD_SIZE;
      this.lgBoard = new Array(size * size).fill(null);

      // 依人數把棋盤切成大略相等的網格區塊，讓每位玩家的臉磚落在自己區塊中心附近——詳見
      // rules/landgrab_game.md「數位聚會版：簡化與改編」第6點，來源沒有描述臉磚分布方式，這是數位版自訂設計
      const n = shuffled.length;
      const cols = Math.ceil(Math.sqrt(n));
      const rows = Math.ceil(n / cols);
      const cellW = size / cols;
      const cellH = size / rows;
      shuffled.forEach((id, i) => {
        const gridRow = Math.floor(i / cols);
        const gridCol = i % cols;
        const faceRow = Math.min(size - 1, Math.max(0, Math.floor(cellH * (gridRow + 0.5))));
        const faceCol = Math.min(size - 1, Math.max(0, Math.floor(cellW * (gridCol + 0.5))));
        const faceIdx = faceRow * size + faceCol;
        const p = this.players.get(id);
        p.lgFaceCell = faceIdx;
        p.lgCouponUsed = false;
        this.lgBoard[faceIdx] = id;
      });

      // 加成格：在剩餘空格中隨機挑「棋盤格數÷LG_BONUS_DIVISOR」個，一開局就公開顯示在棋盤上
      const emptyIdx = this.lgBoard.map((c, i) => (c === null ? i : -1)).filter((i) => i >= 0);
      const bonusCount = Math.floor((size * size) / LG_BONUS_DIVISOR);
      this.lgBonusCells = lgShuffle(emptyIdx).slice(0, bonusCount);

      this.lgTurnOrder = shuffled;
      this.lgTurnIndex = 0;
      this.lgPassStreak = 0;
      this.lgTotalTurns = 0;
      this.lgTurnLog = [];
      this.lgFinalResult = null;
      this.lgPendingChoices = null;
      this.phase = "playing";
      this.lgCurrentShapeId = lgRandomShapeId();
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleLandGrabBotTick();
      return;
    }

    const currentId = this.lgTurnOrder && this.lgTurnOrder.length ? this.lgTurnOrder[this.lgTurnIndex] : null;

    if (msg.type === "lgUseCoupon" && this.phase === "playing" && session.id === currentId) {
      if (me.lgCouponUsed || this.lgPendingChoices) return;
      me.lgCouponUsed = true;
      this.lgPendingChoices = [lgRandomShapeId(), lgRandomShapeId(), lgRandomShapeId()];
      this.broadcast(this.publicState());
      return;
    }

    if (msg.type === "lgPlacePiece" && this.phase === "playing" && session.id === currentId) {
      const shapeId = msg.shapeId;
      const allowed = this.lgPendingChoices ? this.lgPendingChoices.includes(shapeId) : shapeId === this.lgCurrentShapeId;
      if (!allowed || !LG_SHAPES[shapeId]) return;
      const rotation = Math.round(Number(msg.rotation)) || 0;
      const flip = !!msg.flip;
      const anchorRow = Math.round(Number(msg.anchorRow));
      const anchorCol = Math.round(Number(msg.anchorCol));
      if (!Number.isInteger(anchorRow) || !Number.isInteger(anchorCol)) return;
      const transformed = lgTransformShape(shapeId, rotation, flip);
      if (!transformed) return;
      const placedCells = lgCheckPlacement(this.lgBoard, LG_BOARD_SIZE, transformed, anchorRow, anchorCol, session.id);
      if (!placedCells) return;

      let bonusClaimed = 0;
      for (const [r, c] of placedCells) {
        const idx = r * LG_BOARD_SIZE + c;
        this.lgBoard[idx] = session.id;
        const bonusPos = this.lgBonusCells.indexOf(idx);
        if (bonusPos >= 0) {
          this.lgBonusCells.splice(bonusPos, 1);
          bonusClaimed++;
        }
      }
      if (bonusClaimed > 0) me.gems = (me.gems || 0) + bonusClaimed;

      this.lgPassStreak = 0;
      this.lgLogTurn({ playerId: session.id, playerName: me.name, action: "place", shapeId, cells: placedCells.length, bonusClaimed });
      this.lgAdvanceTurn();
      return;
    }

    if (msg.type === "lgPass" && this.phase === "playing" && session.id === currentId) {
      this.lgPassStreak++;
      this.lgLogTurn({ playerId: session.id, playerName: me.name, action: "pass" });
      if (this.lgPassStreak >= this.lgTurnOrder.length) {
        this.lgFinishGame("deadlock");
        return;
      }
      this.lgAdvanceTurn();
      return;
    }

    if (msg.type === "endPhaseEarly" && session.id === this.hostId && this.phase === "playing") {
      this.lgFinishGame("hostEnded");
      return;
    }
  }

  lgLogTurn(entry) {
    this.lgTurnLog.unshift(entry);
    this.lgTurnLog = this.lgTurnLog.slice(0, 30);
  }

  // 換下一位玩家的回合：先檢查棋盤是否已滿(滿了直接結算)、安全上限有沒有超過(防呆)，否則清掉交換券
  // 選項、抽新的一個隨機拼塊形狀給下一位玩家，廣播最新狀態
  lgAdvanceTurn() {
    this.lgTotalTurns++;
    if (this.lgTotalTurns > LG_MAX_TOTAL_TURNS) {
      this.lgFinishGame("safetyLimit");
      return;
    }
    if (!this.lgBoard.includes(null)) {
      this.lgFinishGame("boardFull");
      return;
    }
    this.lgTurnIndex = (this.lgTurnIndex + 1) % this.lgTurnOrder.length;
    this.lgPendingChoices = null;
    this.lgCurrentShapeId = lgRandomShapeId();
    this.broadcast(this.publicState());
  }

  lgFinishReasonLabel(reason) {
    return reason === "boardFull"
      ? "棋盤填滿"
      : reason === "deadlock"
      ? "連續一整輪沒有人能繼續放置"
      : reason === "hostEnded"
      ? "房主提前結束"
      : reason === "safetyLimit"
      ? "已達回合數安全上限"
      : reason;
  }

  // 單局計分制，比照virus_game.md/rulesrace_game.md/secretnumber_game.md/zoogame_game.md的做法：
  // 不套用跨遊戲通用的computeDeathMatchSelection，遊戲結束直接分寶石，見rules/landgrab_game.md「玩法（逐步）」第5步
  lgFinishGame(reason) {
    this.phase = "ended";
    const results = [...this.players.entries()]
      .map(([id, p]) => {
        const largestSquare = lgLargestSquare(this.lgBoard, LG_BOARD_SIZE, id);
        const delta = largestSquare - 5;
        p.gems = Math.max(0, (p.gems || 0) + delta);
        return { id, name: p.name, largestSquare, gemsEarned: delta };
      })
      .sort((a, b) => b.largestSquare - a.largestSquare);

    this.lgFinalResult = { reason, reasonLabel: this.lgFinishReasonLabel(reason), board: this.lgBoard, results };
    this.broadcast({ type: "landGrabResult", reason, reasonLabel: this.lgFinishReasonLabel(reason), board: this.lgBoard, results });
    this.broadcast(this.publicState());
  }

  // bot決策：每個tick只讓「目前輪到的那位機器人」做1個動作——先試目前系統給的形狀(或已經用交換券後的
  // 3個選項)是否有任何合法放置方式(lgFindAnyValidPlacement暴力搜尋全部旋轉/翻轉/錨點)，有的話就放；
  // 沒有的話，如果交換券還沒用，就先用交換券(等下一個tick再試新選項)；如果交換券已經用過還是沒有合法
  // 位置，就跳過這回合——跟其他款遊戲一樣透過假WebSocket重用既有的handleLandGrabMessage，
  // 不用另外寫一份平行邏輯
  scheduleLandGrabBotTick() {
    setTimeout(() => {
      if (this.gameType !== "landgrab" || this.phase !== "playing" || !this.botSockets || !this.botSockets.size) return;
      try {
        this.runLandGrabBotTick();
      } catch (err) {
        console.error("[GameRoom] 搶地盤機器人行動時發生例外：", err);
      }
      this.scheduleLandGrabBotTick();
    }, 700 + Math.random() * 600);
  }

  runLandGrabBotTick() {
    if (!this.lgTurnOrder || !this.lgTurnOrder.length) return;
    const currentId = this.lgTurnOrder[this.lgTurnIndex];
    const fakeWs = this.botSockets.get(currentId);
    const bot = this.players.get(currentId);
    if (!fakeWs || !bot) return; // 輪到真人，機器人這一步什麼都不用做

    const candidateShapeIds = this.lgPendingChoices || [this.lgCurrentShapeId];
    for (const shapeId of candidateShapeIds) {
      const found = lgFindAnyValidPlacement(this.lgBoard, LG_BOARD_SIZE, shapeId, currentId);
      if (found) {
        this.onMessage(fakeWs, {
          type: "lgPlacePiece",
          shapeId,
          rotation: found.rotation,
          flip: found.flip,
          anchorRow: found.anchorRow,
          anchorCol: found.anchorCol,
        });
        return;
      }
    }
    // 目前的選項都沒有合法位置：如果交換券還沒用，先用交換券換新選項，等下一個tick再試
    if (!this.lgPendingChoices && !bot.lgCouponUsed) {
      this.onMessage(fakeWs, { type: "lgUseCoupon" });
      return;
    }
    // 交換券已經用過(或已經是用券後的3選項)還是沒有合法位置，只能跳過
    this.onMessage(fakeWs, { type: "lgPass" });
  }

  // ---------------- blind gomoku (盲人五子棋) — 魔鬼的計謀系列第六款，詳見rules/blindgomoku_game.md ----------------
  // 固定2人1對1，其餘玩家(含機器人)自動旁觀。房主在大廳直接勾選剛好2位參賽者(可以包含自己/機器人)
  // 開局，不像indianpoker/numberattack/emperorcard那樣需要toggleCandidate自願報名——這是使用者
  // 明確指定的參賽者選擇方式，詳見rules/blindgomoku_game.md「數位聚會版：簡化與改編」第1點。

  // 安全性核心：遊戲進行中(phase==="playing")絕對不能把this.bgBoard(每格真正的owner id)送到client，
  // 只能送occupied(有沒有子的布林/0-1陣列)＋lastMove(最新一手座標，這是規則明確允許的「即時提示」，
  // 不算洩漏)。只有phase變成"ended"才會把board(完整owner陣列)一起送出——這裡刻意用「revealed」這個
  // 布林值集中控制，不要在多處各自判斷，降低漏改的風險。
  blindGomokuPublicState() {
    const revealed = this.phase === "ended";
    return {
      type: "state",
      gameType: "blindgomoku",
      phase: this.phase,
      hostId: this.hostId,
      boardSize: BG_BOARD_SIZE,
      participantIds: this.bgParticipantIds || [],
      currentTurnId:
        this.bgParticipantIds && this.bgParticipantIds.length === 2 ? this.bgParticipantIds[this.bgTurnIndex] : null,
      lastMove: this.bgLastMove || null, // {row,col}，遊戲進行中也會送，但完全不含是誰下的
      occupied: this.bgBoard ? this.bgBoard.map((c) => (c !== null ? 1 : 0)) : [], // 盲眼核心：只送「有沒有子」
      board: revealed ? this.bgBoard : null, // 只有結束才送出完整真實歸屬
      winLine: revealed ? this.bgWinLine : null,
      finalResult: revealed ? this.bgFinalResult : null,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        gems: p.gems || 0,
      })),
    };
  }

  handleBlindGomokuMessage(ws, session, msg, me) {
    if (msg.type === "startBlindGomoku" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      const ids = Array.isArray(msg.participantIds) ? [...new Set(msg.participantIds)] : [];
      if (ids.length !== 2 || !ids.every((id) => this.players.has(id))) return;

      this.bgBoard = new Array(BG_TOTAL_CELLS).fill(null);
      this.bgParticipantIds = ids;
      this.bgTurnIndex = Math.random() < 0.5 ? 0 : 1; // 先手隨機決定
      this.bgLastMove = null;
      this.bgMoveCount = 0;
      this.bgWinLine = null;
      this.bgFinalResult = null;
      this.phase = "playing";
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleBlindGomokuBotTick();
      return;
    }

    if (msg.type === "bgPlacePiece" && this.phase === "playing") {
      const currentId = this.bgParticipantIds ? this.bgParticipantIds[this.bgTurnIndex] : null;
      if (session.id !== currentId) return; // 不是輪到你、或你根本不是這局的參賽者
      const row = Math.round(Number(msg.row));
      const col = Math.round(Number(msg.col));
      if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row >= BG_BOARD_SIZE || col < 0 || col >= BG_BOARD_SIZE) return;
      const idx = row * BG_BOARD_SIZE + col;
      if (this.bgBoard[idx] !== null) return; // 這格已經有子了

      this.bgBoard[idx] = session.id;
      this.bgLastMove = { row, col };
      this.bgMoveCount++;

      const winLine = bgCheckWin(this.bgBoard, BG_BOARD_SIZE, row, col, session.id);
      if (winLine) {
        this.bgFinishGame("five", session.id, winLine);
        return;
      }
      if (this.bgMoveCount >= BG_TOTAL_CELLS) {
        this.bgFinishGame("draw", null, null);
        return;
      }
      this.bgTurnIndex = 1 - this.bgTurnIndex;
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleBlindGomokuBotTick();
      return;
    }
  }

  // 單局計分制，比照landgrab_game.md/zoogame_game.md的做法：不套用跨遊戲通用的
  // computeDeathMatchSelection，遊戲結束直接分寶石，見rules/blindgomoku_game.md「玩法（逐步）」第3~5步。
  // winnerId為null代表平手(棋盤下滿沒人連成5子)，雙方都不加不扣。
  bgFinishGame(reason, winnerId, winLine) {
    this.phase = "ended";
    this.bgWinLine = winLine || null;
    const loserId = winnerId ? this.bgParticipantIds.find((id) => id !== winnerId) : null;
    const results = this.bgParticipantIds.map((id) => {
      const p = this.players.get(id);
      let delta = 0;
      if (winnerId) delta = id === winnerId ? 10 : -10;
      if (p) p.gems = Math.max(0, (p.gems || 0) + delta);
      return { id, name: p ? p.name : "?", gemsEarned: delta, isWinner: id === winnerId };
    });
    this.bgFinalResult = {
      reason, // "five" | "draw"
      reasonLabel: reason === "five" ? "五子連線" : "棋盤下滿，平手",
      winnerId: winnerId || null,
      winnerName: winnerId ? this.players.get(winnerId)?.name || "?" : null,
      loserId: loserId || null,
      loserName: loserId ? this.players.get(loserId)?.name || "?" : null,
      board: this.bgBoard,
      winLine: this.bgWinLine,
      results,
    };
    this.broadcast(this.publicState());
  }

  // bot決策：完全比照rules/blindgomoku_game.md「數位聚會版：簡化與改編」第12點的優先順序——
  // ①自己下了就直接連成5子獲勝的位置 ②擋住對手連成5子的位置 ③(棋盤已有棋子時)挑一個能讓自己
  // 連線最長的位置 ④以上都找不到(棋盤還是空的)就隨機挑一個合法空格。逐格模擬(暫時落子→檢查→復原)，
  // 15×15棋盤最多225格，效能上完全沒問題。
  decideBlindGomokuBotMove(botId) {
    const board = this.bgBoard;
    const size = BG_BOARD_SIZE;
    const emptyIdx = [];
    for (let i = 0; i < board.length; i++) if (board[i] === null) emptyIdx.push(i);
    if (!emptyIdx.length) return null;

    const opponentId = this.bgParticipantIds.find((id) => id !== botId);

    // ①自己能連成5子
    for (const idx of emptyIdx) {
      const row = Math.floor(idx / size);
      const col = idx % size;
      board[idx] = botId;
      const win = bgCheckWin(board, size, row, col, botId);
      board[idx] = null;
      if (win) return { row, col };
    }
    // ②擋住對手連成5子
    for (const idx of emptyIdx) {
      const row = Math.floor(idx / size);
      const col = idx % size;
      board[idx] = opponentId;
      const win = bgCheckWin(board, size, row, col, opponentId);
      board[idx] = null;
      if (win) return { row, col };
    }
    // ③④：棋盤還是空的就直接隨機；否則挑一個能讓自己連線最長的位置(平手隨機選一個)
    if (this.bgMoveCount === 0) {
      const idx = emptyIdx[Math.floor(Math.random() * emptyIdx.length)];
      return { row: Math.floor(idx / size), col: idx % size };
    }
    let bestLen = -1;
    let bestIdxList = [];
    for (const idx of emptyIdx) {
      const row = Math.floor(idx / size);
      const col = idx % size;
      board[idx] = botId;
      const line = bgLineThrough(board, size, row, col, botId);
      board[idx] = null;
      const len = line ? line.length : 1;
      if (len > bestLen) {
        bestLen = len;
        bestIdxList = [idx];
      } else if (len === bestLen) {
        bestIdxList.push(idx);
      }
    }
    const chosenIdx = bestIdxList[Math.floor(Math.random() * bestIdxList.length)];
    return { row: Math.floor(chosenIdx / size), col: chosenIdx % size };
  }

  scheduleBlindGomokuBotTick() {
    setTimeout(() => {
      if (this.gameType !== "blindgomoku" || this.phase !== "playing" || !this.botSockets || !this.botSockets.size) return;
      try {
        this.runBlindGomokuBotTick();
      } catch (err) {
        console.error("[GameRoom] 盲人五子棋機器人行動時發生例外：", err);
      }
    }, 700 + Math.random() * 900);
  }

  runBlindGomokuBotTick() {
    if (!this.bgParticipantIds || this.bgParticipantIds.length !== 2) return;
    const currentId = this.bgParticipantIds[this.bgTurnIndex];
    const fakeWs = this.botSockets.get(currentId);
    if (!fakeWs) return; // 輪到真人，機器人這一步什麼都不用做
    const move = this.decideBlindGomokuBotMove(currentId);
    if (!move) return; // 理論上下滿前不會發生，防呆
    this.onMessage(fakeWs, { type: "bgPlacePiece", row: move.row, col: move.col });
  }

  // ---------------- equation hi-lo (算式高低) — 魔鬼的計謀系列第七款，第一季Day6主賽，詳見rules/equationhilo_game.md ----------------
  // 全員每輪自動下底注(不像德州撲克那樣有跟注/加注/棄牌的多輪下注——來源對確切下注輪次規則描述不足，
  // 數位版簡化成單一輪：全員自動下注→私下製作算式+暗中選高低→全員送出後(或逾時)同時攤牌)。
  // roundPhase固定只有一個值"building"(製作算式+選高低的階段)，攤牌後直接進下一輪或結束遊戲，
  // 不像zoogame那樣需要"bidding"/"placing"兩個子階段。

  equationHiLoPublicState() {
    return {
      type: "state",
      gameType: "equationhilo",
      phase: this.phase,
      hostId: this.hostId,
      round: this.eqhlRound || 0,
      pot: this.eqhlPot || 0,
      activeIds: this.eqhlActiveIds || [],
      roundEndsAt: this.eqhlRoundEndsAt || null,
      roundLog: this.eqhlRoundLog || [],
      finalResult: this.phase === "ended" ? this.eqhlFinalResult : null,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        gems: p.gems || 0,
        eqhlChips: p.eqhlChips || 0,
        eqhlBusted: !!p.eqhlBusted,
        eqhlSubmitted: !!p.eqhlSubmission, // 這一輪是否已經送出——不洩漏算式/高低/結果內容，攤牌才公開
      })),
    };
  }

  handleEquationHiLoMessage(ws, session, msg, me) {
    if (msg.type === "startEquationHiLo" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      if (this.players.size < EQUATIONHILO_MIN_PLAYERS) return;
      for (const p of this.players.values()) {
        p.eqhlChips = EQHL_STARTING_CHIPS;
        p.eqhlBusted = false;
        p.eqhlHand = null;
        p.eqhlSubmission = null;
      }
      this.eqhlRound = 0;
      this.eqhlRoundLog = [];
      this.eqhlFinalResult = null;
      this.phase = "playing";
      this.eqhlStartRound();
      if (this.botSockets && this.botSockets.size > 0) this.scheduleEquationHiLoBotTick();
      return;
    }

    if (msg.type === "eqhlSubmit" && this.phase === "playing" && this.roundPhase === "building") {
      if (!this.eqhlActiveIds || !this.eqhlActiveIds.includes(session.id)) return; // 這一輪已經破產、不在場的人不能動作
      if (me.eqhlSubmission) return; // 已經送出過了，不能反悔重送
      const side = msg.side === "hi" ? "hi" : msg.side === "lo" ? "lo" : null;
      if (!side) return;
      const evalResult = eqhlValidateAndEvaluate(me.eqhlHand, msg.tokens);
      if (!evalResult.ok) {
        this.send(ws, { type: "eqhlSubmitError", error: evalResult.error });
        return;
      }
      me.eqhlSubmission = { tokens: evalResult.tokens, side, result: evalResult.result };
      this.broadcast(this.publicState()); // 只廣播「已送出」的布林狀態，算式/高低/結果攤牌前保密
      const activePlayers = this.eqhlActiveIds.map((id) => this.players.get(id)).filter(Boolean);
      if (activePlayers.every((p) => p.eqhlSubmission)) this.eqhlResolveRound();
      return;
    }

    if (msg.type === "eqhlForceResolve" && session.id === this.hostId && this.phase === "playing" && this.roundPhase === "building") {
      this.eqhlResolveRound();
      return;
    }

    if (msg.type === "endPhaseEarly" && session.id === this.hostId && this.phase === "playing") {
      this.eqhlFinishGame("hostEnded");
      return;
    }
  }

  scheduleEqhlToken(delayMs, token, fn) {
    setTimeout(() => {
      if (this.eqhlPhaseToken === token) fn();
    }, delayMs);
  }

  // 開新一輪：先結清破產名單(籌碼≤0標記busted、之後自動排除)，只剩1人或撐不撐得住還有籌碼就結束遊戲；
  // 否則全員自動下底注(不夠底注就整包all-in剩餘籌碼)、各自發一份新手牌，進入"building"子階段，排一個
  // 逾時自動攤牌的排程(避免有人不動作卡住整場遊戲)。
  eqhlStartRound() {
    for (const p of this.players.values()) {
      if ((p.eqhlChips || 0) <= 0) p.eqhlBusted = true;
    }
    const activeEntries = [...this.players.entries()].filter(([, p]) => !p.eqhlBusted);
    if (activeEntries.length <= 1 || (this.eqhlRound || 0) >= EQHL_ROUND_CAP) {
      this.eqhlFinishGame(activeEntries.length <= 1 ? "lastStanding" : "roundCap");
      return;
    }
    this.eqhlRound = (this.eqhlRound || 0) + 1;
    this.eqhlActiveIds = activeEntries.map(([id]) => id);
    this.eqhlPot = 0;
    for (const [, p] of activeEntries) {
      const ante = Math.min(EQHL_ANTE, p.eqhlChips || 0);
      p.eqhlChips = (p.eqhlChips || 0) - ante;
      this.eqhlPot += ante;
      p.eqhlHand = eqhlDealHand();
      p.eqhlSubmission = null;
    }
    this.roundPhase = "building";
    this.eqhlPhaseToken = (this.eqhlPhaseToken || 0) + 1;
    const token = this.eqhlPhaseToken;
    this.eqhlRoundEndsAt = Date.now() + EQHL_ROUND_SECONDS * 1000;
    this.broadcast(this.publicState());
    // 私訊每位真人玩家自己這一輪的手牌——秘密資料，完全不放進publicState；機器人不用送(AI直接讀
    // this.players.get(botId)本身)
    for (const [pws, psession] of this.sessions.entries()) {
      const p = this.players.get(psession.id);
      if (p && this.eqhlActiveIds.includes(psession.id) && p.eqhlHand) {
        this.send(pws, { type: "yourEquationHiLoHand", hand: p.eqhlHand, round: this.eqhlRound });
      }
    }
    this.scheduleEqhlToken(EQHL_ROUND_SECONDS * 1000 + 500, token, () => this.eqhlResolveRound());
  }

  // 逾時或全員送出後結算這一輪：沒送出的人(逾時)自動用手牌第1張數字卡(不加任何符號)當備援算式頂上、
  // 自動選離備援結果比較近的那一側，確保遊戲一定會往下走、不會卡住。彩池對半分給高低兩側(節目原版
  // 「高低各自選出最接近的人分別獲勝」的split-pot精神)：某一側沒有人選就整包彩池滾給另一側；平手的人
  // 均分那一側的彩池(無條件捨去，捨去的零頭不退還、視為莊家抽水，跟結算規則同一節註明)。
  eqhlResolveRound() {
    if (this.phase !== "playing" || this.roundPhase !== "building") return;
    this.eqhlPhaseToken = (this.eqhlPhaseToken || 0) + 1; // 讓這一輪逾時排程(以及任何殘留)失效

    for (const id of this.eqhlActiveIds) {
      const p = this.players.get(id);
      if (!p || p.eqhlSubmission) continue;
      const value = p.eqhlHand.numbers[0].value;
      const side = Math.abs(value - EQHL_TARGET_HIGH) < Math.abs(value - EQHL_TARGET_LOW) ? "hi" : "lo";
      p.eqhlSubmission = { tokens: [{ num: 0 }], side, result: value, auto: true };
    }

    const entries = this.eqhlActiveIds.map((id) => [id, this.players.get(id)]).filter(([, p]) => p && p.eqhlSubmission);
    const hiList = entries.filter(([, p]) => p.eqhlSubmission.side === "hi");
    const loList = entries.filter(([, p]) => p.eqhlSubmission.side === "lo");

    let hiHalf = Math.floor(this.eqhlPot / 2);
    let loHalf = this.eqhlPot - hiHalf;
    if (!hiList.length) {
      loHalf += hiHalf;
      hiHalf = 0;
    } else if (!loList.length) {
      hiHalf += loHalf;
      loHalf = 0;
    }

    const hiWinners = eqhlPickWinners(hiList, EQHL_TARGET_HIGH);
    const loWinners = eqhlPickWinners(loList, EQHL_TARGET_LOW);
    const hiShare = hiWinners.length ? Math.floor(hiHalf / hiWinners.length) : 0;
    const loShare = loWinners.length ? Math.floor(loHalf / loWinners.length) : 0;

    const winnerIds = new Set([...hiWinners.map(([id]) => id), ...loWinners.map(([id]) => id)]);
    for (const [id] of hiWinners) this.players.get(id).eqhlChips = (this.players.get(id).eqhlChips || 0) + hiShare;
    for (const [id] of loWinners) this.players.get(id).eqhlChips = (this.players.get(id).eqhlChips || 0) + loShare;

    const roundEntry = {
      round: this.eqhlRound,
      pot: this.eqhlPot,
      hiHalf,
      loHalf,
      hiShare,
      loShare,
      results: entries.map(([id, p]) => ({
        id,
        name: p.name,
        text: eqhlTokensToDisplayText(p.eqhlHand, p.eqhlSubmission.tokens), // 自足字串，client不需要拿到別人的手牌就看得懂
        side: p.eqhlSubmission.side,
        result: p.eqhlSubmission.result,
        auto: !!p.eqhlSubmission.auto,
        isWinner: winnerIds.has(id),
        chipsAfter: p.eqhlChips,
      })),
    };
    this.eqhlRoundLog = this.eqhlRoundLog || [];
    this.eqhlRoundLog.unshift(roundEntry);
    this.eqhlRoundLog = this.eqhlRoundLog.slice(0, 30);
    this.broadcast({ type: "eqhlRoundResolved", ...roundEntry });

    for (const [, p] of entries) {
      if ((p.eqhlChips || 0) <= 0) p.eqhlBusted = true;
      p.eqhlHand = null;
      p.eqhlSubmission = null;
    }

    this.eqhlStartRound();
  }

  eqhlFinishGameReasonLabel(reason) {
    return reason === "lastStanding"
      ? "只剩最後一位還有籌碼"
      : reason === "roundCap"
      ? "已達安全輪數上限"
      : reason === "hostEnded"
      ? "房主提前結束"
      : reason;
  }

  // 單局計分制，比照zoogame_game.md/landgrab_game.md的做法：不套用跨遊戲通用的computeDeathMatchSelection，
  // 遊戲結束直接依最終籌碼換算寶石增減，見rules/equationhilo_game.md「數位聚會版：簡化與改編」。
  eqhlFinishGame(reason) {
    this.phase = "ended";
    this.eqhlPhaseToken = (this.eqhlPhaseToken || 0) + 1;
    const results = [...this.players.entries()]
      .map(([id, p]) => {
        const finalChips = p.eqhlChips || 0;
        const delta = finalChips - EQHL_STARTING_CHIPS;
        p.gems = Math.max(0, (p.gems || 0) + delta);
        p.eqhlHand = null;
        p.eqhlSubmission = null;
        return { id, name: p.name, finalChips, busted: !!p.eqhlBusted, gemsEarned: delta };
      })
      .sort((a, b) => b.finalChips - a.finalChips);
    const maxChips = results.length ? results[0].finalChips : 0;
    for (const r of results) r.isWinner = r.finalChips === maxChips && maxChips > 0;

    this.eqhlFinalResult = { reason, reasonLabel: this.eqhlFinishGameReasonLabel(reason), results };
    this.broadcast({ type: "equationHiLoResult", reason, reasonLabel: this.eqhlFinishGameReasonLabel(reason), results });
    this.broadcast(this.publicState());
  }

  // bot排程：跟其他款遊戲一樣透過假WebSocket重用既有的handleEquationHiLoMessage，不用另外寫一份平行邏輯
  scheduleEquationHiLoBotTick() {
    setTimeout(() => {
      if (this.gameType !== "equationhilo" || this.phase !== "playing" || !this.botSockets || !this.botSockets.size) return;
      try {
        this.runEquationHiLoBotTick();
      } catch (err) {
        console.error("[GameRoom] 算式高低機器人行動時發生例外：", err);
      }
      this.scheduleEquationHiLoBotTick();
    }, 900 + Math.random() * 700);
  }

  runEquationHiLoBotTick() {
    if (this.roundPhase !== "building" || !this.eqhlActiveIds) return;
    for (const id of this.eqhlActiveIds) {
      if (!id.startsWith("bot")) continue;
      const bot = this.players.get(id);
      const fakeWs = this.botSockets.get(id);
      if (!bot || !fakeWs || bot.eqhlSubmission || !bot.eqhlHand) continue;
      const { tokens, side } = eqhlBotBestSubmission(bot.eqhlHand);
      this.onMessage(fakeWs, { type: "eqhlSubmit", tokens, side });
    }
  }

  // ---------------- four player three in a row (四人三連棋) — 魔鬼的計謀系列第八款，第一季Day6獎勵賽，詳見rules/threeinrow4p_game.md ----------------
  // 棋盤全程公開透明(this.trBoard是「每格一個陣列，由下到上」的疊放結構)，沒有像blindgomoku那樣的
  // 盲眼過濾，也沒有像equationhilo那樣需要sendPlayerSecrets私訊補送的秘密資料，publicState()裡的
  // board欄位任何時候都是完整真實狀態，client直接照著畫即可。

  threeInRow4pPublicState() {
    return {
      type: "state",
      gameType: "threeinrow4p",
      phase: this.phase,
      hostId: this.hostId,
      boardSize: TR_BOARD_SIZE,
      participantIds: this.trParticipantIds || [],
      turnOrder: this.trTurnOrder || [],
      currentTurnId: this.trTurnOrder && this.trTurnOrder.length ? this.trTurnOrder[this.trTurnIndex] : null,
      lastMove: this.trLastMove || null,
      board: this.trBoard || [], // 每格一個陣列(由下到上)，全程公開，沒有盲眼機制
      winLine: this.trWinLine || null,
      finalResult: this.phase === "ended" ? this.trFinalResult : null,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        gems: p.gems || 0,
      })),
    };
  }

  handleThreeInRow4pMessage(ws, session, msg, me) {
    if (msg.type === "startThreeInRow4p" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      const ids = Array.isArray(msg.participantIds) ? [...new Set(msg.participantIds)] : [];
      if (ids.length !== 4 || !ids.every((id) => this.players.has(id))) return;

      this.trBoard = Array.from({ length: TR_TOTAL_CELLS }, () => []);
      this.trParticipantIds = ids;
      // 出手順序每局隨機打亂一次、這局內固定——比照rules/threeinrow4p_game.md「數位聚會版」第7點，
      // 呼應節目原版「每輪棋子顏色跟出手順序都重新分配」的精神
      this.trTurnOrder = [...ids];
      for (let i = this.trTurnOrder.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [this.trTurnOrder[i], this.trTurnOrder[j]] = [this.trTurnOrder[j], this.trTurnOrder[i]];
      }
      this.trTurnIndex = 0;
      this.trLastMove = null;
      this.trMoveCount = 0;
      this.trPassStreak = 0;
      this.trWinLine = null;
      this.trFinalResult = null;
      this.phase = "playing";
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleThreeInRow4pBotTick();
      return;
    }

    if (msg.type === "trPlace" && this.phase === "playing") {
      const currentId = this.trTurnOrder ? this.trTurnOrder[this.trTurnIndex] : null;
      if (session.id !== currentId) return; // 不是輪到你、或你根本不是這局的參賽者
      const row = Math.round(Number(msg.row));
      const col = Math.round(Number(msg.col));
      if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row >= TR_BOARD_SIZE || col < 0 || col >= TR_BOARD_SIZE) return;
      const idx = row * TR_BOARD_SIZE + col;
      if (this.trBoard[idx].length >= TR_STACK_LIMIT) return; // 這格已經疊到頂了

      this.trBoard[idx].push(session.id);
      this.trAfterAction(row, col, session.id);
      return;
    }

    if (msg.type === "trMove" && this.phase === "playing") {
      const currentId = this.trTurnOrder ? this.trTurnOrder[this.trTurnIndex] : null;
      if (session.id !== currentId) return;
      const fromRow = Math.round(Number(msg.fromRow));
      const fromCol = Math.round(Number(msg.fromCol));
      const toRow = Math.round(Number(msg.toRow));
      const toCol = Math.round(Number(msg.toCol));
      if (![fromRow, fromCol, toRow, toCol].every((n) => Number.isInteger(n) && n >= 0 && n < TR_BOARD_SIZE)) return;
      if (fromRow === toRow && fromCol === toCol) return;
      if (Math.abs(toRow - fromRow) > 1 || Math.abs(toCol - fromCol) > 1) return; // 只能挪動到相鄰(含對角)一格
      const fromIdx = fromRow * TR_BOARD_SIZE + fromCol;
      const toIdx = toRow * TR_BOARD_SIZE + toCol;
      if (trTopOwner(this.trBoard, fromIdx) !== session.id) return; // 只能移動自己目前的頂端棋子
      if (this.trBoard[toIdx].length >= TR_STACK_LIMIT) return;

      this.trBoard[fromIdx].pop();
      this.trBoard[toIdx].push(session.id);
      this.trAfterAction(toRow, toCol, session.id);
      return;
    }

    if (msg.type === "trPass" && this.phase === "playing") {
      const currentId = this.trTurnOrder ? this.trTurnOrder[this.trTurnIndex] : null;
      if (session.id !== currentId) return;
      if (trBoardHasRoom(this.trBoard)) return; // 棋盤還有空間，一定至少能放置，不准跳過(防呆，正常UI不會讓你送出)
      this.trPassStreak = (this.trPassStreak || 0) + 1;
      this.trLastMove = null;
      if (this.trPassStreak >= this.trTurnOrder.length) {
        this.trFinishGame("stalemate", null, null); // 連續一整輪(所有參賽者)都跳過，判定卡死平手
        return;
      }
      this.trTurnIndex = (this.trTurnIndex + 1) % this.trTurnOrder.length;
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleThreeInRow4pBotTick();
      return;
    }

    if (msg.type === "endPhaseEarly" && session.id === this.hostId && this.phase === "playing") {
      this.trFinishGame("hostEnded", null, null);
      return;
    }
  }

  // 每次放置/移動之後共用的收尾：檢查剛剛變動的那一格是否讓playerId湊出3連線，沒有就換下一位、
  // 順便檢查安全回合數上限；trPass不會走這條路(它自己處理跳過的邏輯，不算「一手」)
  trAfterAction(row, col, playerId) {
    this.trLastMove = { row, col };
    this.trMoveCount = (this.trMoveCount || 0) + 1;
    this.trPassStreak = 0;
    const winLine = trCheckWin(this.trBoard, TR_BOARD_SIZE, row, col, playerId);
    if (winLine) {
      this.trFinishGame("threeinrow", playerId, winLine);
      return;
    }
    if (this.trMoveCount >= TR_TURN_CAP) {
      this.trFinishGame("turnCap", null, null);
      return;
    }
    this.trTurnIndex = (this.trTurnIndex + 1) % this.trTurnOrder.length;
    this.broadcast(this.publicState());
    if (this.botSockets && this.botSockets.size > 0) this.scheduleThreeInRow4pBotTick();
  }

  trFinishGameReasonLabel(reason) {
    return reason === "threeinrow"
      ? "湊出頂端棋子連續3顆一線"
      : reason === "turnCap"
      ? "已達安全回合數上限，平手"
      : reason === "stalemate"
      ? "棋盤卡死(連續一整輪都跳過)，平手"
      : reason === "hostEnded"
      ? "房主提前結束"
      : reason;
  }

  // 單局計分制，比照blindgomoku_game.md/landgrab_game.md的做法：不套用跨遊戲通用的
  // computeDeathMatchSelection，也不真的把任何人踢出房間，見rules/threeinrow4p_game.md「結算規則」。
  // winnerId為null代表平手(達到回合上限、卡死、或房主提前結束)，所有參賽者都不加不扣。
  trFinishGame(reason, winnerId, winLine) {
    this.phase = "ended";
    this.trWinLine = winLine || null;
    const results = (this.trParticipantIds || []).map((id) => {
      const p = this.players.get(id);
      const delta = winnerId ? (id === winnerId ? 10 : 0) : 0;
      if (p) p.gems = Math.max(0, (p.gems || 0) + delta);
      return { id, name: p ? p.name : "?", gemsEarned: delta, isWinner: id === winnerId };
    });
    this.trFinalResult = {
      reason,
      reasonLabel: this.trFinishGameReasonLabel(reason),
      winnerId: winnerId || null,
      winnerName: winnerId ? this.players.get(winnerId)?.name || "?" : null,
      board: this.trBoard,
      winLine: this.trWinLine,
      results,
    };
    this.broadcast(this.publicState());
  }

  // bot決策：完全比照rules/threeinrow4p_game.md「數位聚會版：簡化與改編」第8點的優先順序——
  // ①自己這一手(放置或移動皆嘗試)能直接湊成3連線就選那個動作 ②算出所有對手下一手的獲勝威脅格，
  // 優先選一個能佔住(蓋住)威脅格頂端的動作擋下來 ③都沒有的話，挑一個能讓自己延伸出最長連線的動作
  // ④以上都找不到就隨機挑一個合法的放置或移動。逐一模擬(暫時執行→檢查→復原)，16格棋盤規模很小，
  // 效能上完全沒問題。
  decideThreeInRow4pBotAction(botId) {
    const board = this.trBoard;
    const size = TR_BOARD_SIZE;
    if (!trBoardHasRoom(board)) return { type: "pass" };

    const placeCandidates = [];
    for (let idx = 0; idx < board.length; idx++) {
      if (board[idx].length < TR_STACK_LIMIT) placeCandidates.push({ type: "place", row: Math.floor(idx / size), col: idx % size });
    }
    const moveCandidates = trLegalMovesFor(board, size, botId).map((m) => ({ type: "move", ...m }));
    const candidates = [...placeCandidates, ...moveCandidates];
    if (!candidates.length) return { type: "pass" };

    const applyCandidate = (cand, playerId) => {
      if (cand.type === "place") {
        const idx = cand.row * size + cand.col;
        board[idx].push(playerId);
        return { idx, row: cand.row, col: cand.col, undo: () => board[idx].pop() };
      }
      const fromIdx = cand.fromRow * size + cand.fromCol;
      const toIdx = cand.toRow * size + cand.toCol;
      board[fromIdx].pop();
      board[toIdx].push(playerId);
      return {
        idx: toIdx,
        row: cand.toRow,
        col: cand.toCol,
        undo: () => {
          board[toIdx].pop();
          board[fromIdx].push(playerId);
        },
      };
    };

    // ①自己這一手能直接獲勝
    for (const cand of candidates) {
      const applied = applyCandidate(cand, botId);
      const win = trCheckWin(board, size, applied.row, applied.col, botId);
      applied.undo();
      if (win) return cand;
    }

    // ②算出所有對手的獲勝威脅格，優先選能佔住威脅格頂端的動作擋下來
    const opponents = (this.trParticipantIds || []).filter((id) => id !== botId);
    const threatIdx = new Set();
    for (const oppId of opponents) {
      const oppPlace = [];
      for (let idx = 0; idx < board.length; idx++) {
        if (board[idx].length < TR_STACK_LIMIT) oppPlace.push({ type: "place", row: Math.floor(idx / size), col: idx % size });
      }
      const oppMove = trLegalMovesFor(board, size, oppId).map((m) => ({ type: "move", ...m }));
      for (const cand of [...oppPlace, ...oppMove]) {
        const applied = applyCandidate(cand, oppId);
        const win = trCheckWin(board, size, applied.row, applied.col, oppId);
        applied.undo();
        if (win) threatIdx.add(applied.idx);
      }
    }
    if (threatIdx.size) {
      const blocking = candidates.find((cand) => {
        const idx = cand.type === "place" ? cand.row * size + cand.col : cand.toRow * size + cand.toCol;
        return threatIdx.has(idx);
      });
      if (blocking) return blocking;
    }

    // ③挑一個能讓自己延伸出最長連線的動作(平手隨機選一個)
    let bestLen = -1;
    let bestList = [];
    for (const cand of candidates) {
      const applied = applyCandidate(cand, botId);
      const line = trLineThrough(board, size, applied.row, applied.col, botId);
      applied.undo();
      const len = line ? line.length : 1;
      if (len > bestLen) {
        bestLen = len;
        bestList = [cand];
      } else if (len === bestLen) {
        bestList.push(cand);
      }
    }
    if (bestList.length) return bestList[Math.floor(Math.random() * bestList.length)];

    // ④防呆隨機
    return candidates[Math.floor(Math.random() * candidates.length)];
  }

  scheduleThreeInRow4pBotTick() {
    setTimeout(() => {
      if (this.gameType !== "threeinrow4p" || this.phase !== "playing" || !this.botSockets || !this.botSockets.size) return;
      try {
        this.runThreeInRow4pBotTick();
      } catch (err) {
        console.error("[GameRoom] 四人三連棋機器人行動時發生例外：", err);
      }
    }, 700 + Math.random() * 900);
  }

  runThreeInRow4pBotTick() {
    if (!this.trTurnOrder || !this.trTurnOrder.length) return;
    const currentId = this.trTurnOrder[this.trTurnIndex];
    const fakeWs = this.botSockets.get(currentId);
    if (!fakeWs) return; // 輪到真人，機器人這一步什麼都不用做
    const action = this.decideThreeInRow4pBotAction(currentId);
    if (!action) return; // 理論上trBoardHasRoom還有空間時一定找得到動作，這裡防呆
    if (action.type === "pass") this.onMessage(fakeWs, { type: "trPass" });
    else if (action.type === "place") this.onMessage(fakeWs, { type: "trPlace", row: action.row, col: action.col });
    else this.onMessage(fakeWs, { type: "trMove", fromRow: action.fromRow, fromCol: action.fromCol, toRow: action.toRow, toCol: action.toCol });
  }

  // ---------------- nine men's morris (九子棋) — 魔鬼的計謀系列第九款，第一季最終決賽第1局，詳見rules/ninemensmorris_game.md ----------------
  // 棋盤全程公開透明(this.nmBoard是長度24的陣列，每格是null或playerId)，沒有像blindgomoku那樣的盲眼
  // 過濾，也沒有像equationhilo那樣需要sendPlayerSecrets私訊補送的秘密資料。查證結論是節目沒有使用任何
  // 自訂變化規則，這裡完整實作標準九子棋：放置→移動→(棋子剩3顆時)飛行，磨坊(mill)吃子含保護規則。

  nineMensMorrisPublicState() {
    return {
      type: "state",
      gameType: "ninemensmorris",
      phase: this.phase,
      hostId: this.hostId,
      participantIds: this.nmParticipantIds || [],
      turnOrder: this.nmTurnOrder || [],
      currentTurnId: this.nmTurnOrder && this.nmTurnOrder.length === 2 ? this.nmTurnOrder[this.nmTurnIndex] : null,
      stage: this.nmStage || "placing", // "placing" | "moving"（飛行只是移動階段裡「這位玩家棋子數<=3」的特例，不是獨立的stage值）
      handCounts: this.nmHandCount || {}, // {playerId: 手中還沒放置的棋子數}，雙方都是0代表放置階段結束
      board: this.nmBoard || [], // 長度24，每格null或playerId，全程公開，沒有盲眼機制
      pendingRemoval: this.nmPendingRemoval || null, // 剛形成磨坊、輪到這位玩家選一顆對手棋子移除
      lastMove: this.nmLastMove || null, // {type:"place",point} 或 {type:"move",from,to}，畫面用來標示最新一手
      lastRemovedPoint: this.nmLastRemoved !== undefined && this.nmLastRemoved !== null ? this.nmLastRemoved : null,
      finalResult: this.phase === "ended" ? this.nmFinalResult : null,
      players: [...this.players.entries()].map(([id, p]) => ({
        id,
        name: p.name,
        connected: p.connected,
        gems: p.gems || 0,
      })),
    };
  }

  handleNineMensMorrisMessage(ws, session, msg, me) {
    if (msg.type === "startNineMensMorris" && session.id === this.hostId && (this.phase === "lobby" || this.phase === "ended")) {
      const ids = Array.isArray(msg.participantIds) ? [...new Set(msg.participantIds)] : [];
      if (ids.length !== 2 || !ids.every((id) => this.players.has(id))) return;

      this.nmParticipantIds = ids;
      this.nmBoard = new Array(NM_TOTAL_POINTS).fill(null);
      this.nmHandCount = { [ids[0]]: NM_PIECES_PER_PLAYER, [ids[1]]: NM_PIECES_PER_PLAYER };
      this.nmTurnOrder = [...ids];
      if (Math.random() < 0.5) this.nmTurnOrder.reverse(); // 先手隨機決定，來源沒有交代節目怎麼決定，詳見rules/ninemensmorris_game.md「數位聚會版」第4點
      this.nmTurnIndex = 0;
      this.nmStage = "placing";
      this.nmPendingRemoval = null;
      this.nmLastMove = null;
      this.nmLastRemoved = null;
      this.nmMoveCount = 0;
      this.nmFinalResult = null;
      this.phase = "playing";
      this.broadcast(this.publicState());
      if (this.botSockets && this.botSockets.size > 0) this.scheduleNineMensMorrisBotTick();
      return;
    }

    if (msg.type === "nmPlace" && this.phase === "playing" && this.nmStage === "placing" && !this.nmPendingRemoval) {
      const currentId = this.nmTurnOrder ? this.nmTurnOrder[this.nmTurnIndex] : null;
      if (session.id !== currentId) return; // 不是輪到你、或你根本不是這局的參賽者
      const point = Math.round(Number(msg.point));
      if (!Number.isInteger(point) || point < 0 || point >= NM_TOTAL_POINTS) return;
      if (this.nmBoard[point] !== null) return; // 這點已經有棋子了
      if (!this.nmHandCount || !this.nmHandCount[session.id]) return; // 手上已經沒有棋子可以放置了

      this.nmBoard[point] = session.id;
      this.nmHandCount[session.id]--;
      this.nmLastMove = { type: "place", point };
      this.nmMoveCount = (this.nmMoveCount || 0) + 1;
      if (this.nmParticipantIds.every((id) => this.nmHandCount[id] === 0)) this.nmStage = "moving"; // 雙方都放完9顆，進入移動階段

      if (nmPointInMill(this.nmBoard, point, session.id)) {
        this.nmPendingRemoval = session.id; // 形成磨坊，先讓這位玩家選一顆對手棋子移除，還不換手
        this.broadcast(this.publicState());
        if (this.botSockets && this.botSockets.size > 0) this.scheduleNineMensMorrisBotTick();
        return;
      }
      this.nmAdvanceTurn();
      return;
    }

    if (msg.type === "nmMove" && this.phase === "playing" && this.nmStage === "moving" && !this.nmPendingRemoval) {
      const currentId = this.nmTurnOrder ? this.nmTurnOrder[this.nmTurnIndex] : null;
      if (session.id !== currentId) return;
      const from = Math.round(Number(msg.from));
      const to = Math.round(Number(msg.to));
      if (![from, to].every((n) => Number.isInteger(n) && n >= 0 && n < NM_TOTAL_POINTS)) return;
      if (this.nmBoard[from] !== session.id || this.nmBoard[to] !== null) return; // 起點要是自己的棋子，終點要是空的
      const flying = nmBoardCount(this.nmBoard, session.id) <= NM_FLY_THRESHOLD;
      if (!flying && !NM_ADJACENCY[from].includes(to)) return; // 還沒到飛行階段，只能移動到相鄰空點

      this.nmBoard[from] = null;
      this.nmBoard[to] = session.id;
      this.nmLastMove = { type: "move", from, to };
      this.nmMoveCount = (this.nmMoveCount || 0) + 1;

      if (nmPointInMill(this.nmBoard, to, session.id)) {
        this.nmPendingRemoval = session.id;
        this.broadcast(this.publicState());
        if (this.botSockets && this.botSockets.size > 0) this.scheduleNineMensMorrisBotTick();
        return;
      }
      this.nmAdvanceTurn();
      return;
    }

    if (msg.type === "nmRemove" && this.phase === "playing" && this.nmPendingRemoval === session.id) {
      const opponentId = this.nmParticipantIds.find((id) => id !== session.id);
      const point = Math.round(Number(msg.point));
      if (!Number.isInteger(point) || point < 0 || point >= NM_TOTAL_POINTS) return;
      if (!nmCanRemovePiece(this.nmBoard, point, opponentId)) return; // 對手不在該點、或該點在磨坊裡且對手還有其他非磨坊棋子可選

      this.nmBoard[point] = null;
      this.nmLastRemoved = point;
      this.nmPendingRemoval = null;

      const remaining = (this.nmHandCount[opponentId] || 0) + nmBoardCount(this.nmBoard, opponentId);
      if (remaining < 3) {
        this.nmFinishGame("reduced", session.id);
        return;
      }
      this.nmAdvanceTurn();
      return;
    }

    if (msg.type === "endPhaseEarly" && session.id === this.hostId && this.phase === "playing") {
      this.nmFinishGame("hostEnded", null);
      return;
    }
  }

  // 每次放置/移動(沒有形成磨坊)或移除棋子(形成磨坊之後)之後共用的換手收尾：換到下一位參賽者，
  // 如果已經在移動階段還要檢查下一位有沒有合法移動(沒有就直接判對手獲勝)，最後檢查安全回合數上限
  nmAdvanceTurn() {
    this.nmTurnIndex = 1 - this.nmTurnIndex;
    const nextId = this.nmTurnOrder[this.nmTurnIndex];
    if (this.nmStage === "moving" && !nmLegalMovesFor(this.nmBoard, nextId).length) {
      const winnerId = this.nmTurnOrder.find((id) => id !== nextId);
      this.nmFinishGame("noMoves", winnerId);
      return;
    }
    if ((this.nmMoveCount || 0) >= NM_TURN_CAP) {
      this.nmFinishGame("turnCap", null);
      return;
    }
    this.broadcast(this.publicState());
    if (this.botSockets && this.botSockets.size > 0) this.scheduleNineMensMorrisBotTick();
  }

  nmFinishGameReasonLabel(reason) {
    return reason === "reduced"
      ? "對手棋子數(含手中未放置的)不足3顆，落敗"
      : reason === "noMoves"
      ? "對手無合法移動，落敗"
      : reason === "turnCap"
      ? "已達安全回合數上限，平手"
      : reason === "hostEnded"
      ? "房主提前結束"
      : reason;
  }

  // 單局計分制，比照blindgomoku_game.md/threeinrow4p_game.md的做法：不套用跨遊戲通用的
  // computeDeathMatchSelection、也不套用節目原版「打3輪贏2輪」的小賽制，也不真的把任何人踢出房間，
  // 見rules/ninemensmorris_game.md「結算規則」。winnerId為null代表平手(達到回合上限或房主提前結束)。
  nmFinishGame(reason, winnerId) {
    this.phase = "ended";
    this.nmPendingRemoval = null;
    const results = (this.nmParticipantIds || []).map((id) => {
      const p = this.players.get(id);
      const delta = winnerId ? (id === winnerId ? 10 : 0) : 0;
      if (p) p.gems = Math.max(0, (p.gems || 0) + delta);
      return { id, name: p ? p.name : "?", gemsEarned: delta, isWinner: id === winnerId };
    });
    this.nmFinalResult = {
      reason,
      reasonLabel: this.nmFinishGameReasonLabel(reason),
      winnerId: winnerId || null,
      winnerName: winnerId ? this.players.get(winnerId)?.name || "?" : null,
      board: this.nmBoard,
      results,
    };
    this.broadcast(this.publicState());
  }

  // bot決策：完全比照rules/ninemensmorris_game.md「數位聚會版：簡化與改編」第8點的優先順序拆成三種
  // 情境(放置/移動/吃子選擇)，逐一模擬(暫時執行→檢查→復原)，24點棋盤規模很小，效能上完全沒問題。

  // 吃子選擇：優先移除對手「差一子就能形成磨坊」的威脅棋子(參與越多這種威脅線分數越高)，
  // 找不到明顯威脅就在所有合法可移除的棋子裡隨機選一顆
  decideNineMensMorrisRemoval(botId) {
    const board = this.nmBoard;
    const opponentId = this.nmParticipantIds.find((id) => id !== botId);
    const removable = [];
    for (let p = 0; p < board.length; p++) {
      if (nmCanRemovePiece(board, p, opponentId)) removable.push(p);
    }
    if (!removable.length) return null;
    let bestScore = -1;
    let bestList = [];
    for (const p of removable) {
      let score = 0;
      for (const line of NM_MILL_LINES) {
        if (!line.includes(p)) continue;
        const owners = line.map((idx) => board[idx]);
        const oppCount = owners.filter((o) => o === opponentId).length;
        const emptyCount = owners.filter((o) => o === null).length;
        if (oppCount === 2 && emptyCount === 1) score += 2; // 差一步就成磨坊，優先拆掉
        else if (oppCount === 1 && emptyCount === 2) score += 1;
      }
      if (score > bestScore) {
        bestScore = score;
        bestList = [p];
      } else if (score === bestScore) {
        bestList.push(p);
      }
    }
    return bestList[Math.floor(Math.random() * bestList.length)];
  }

  // 放置階段：①能直接形成磨坊的空點 ②擋住對手下一手能形成磨坊的空點 ③優先中圈十字交叉點(連接度
  // 最高、攻防價值最好)，依序遞補中圈其他點/內外圈中點/角落 ④以上都沒有就隨機選一個空點
  decideNineMensMorrisPlacement(botId) {
    const board = this.nmBoard;
    const opponentId = this.nmParticipantIds.find((id) => id !== botId);
    const emptyPoints = [];
    for (let p = 0; p < board.length; p++) if (board[p] === null) emptyPoints.push(p);
    if (!emptyPoints.length) return null;

    for (const p of emptyPoints) {
      board[p] = botId;
      const mill = nmPointInMill(board, p, botId);
      board[p] = null;
      if (mill) return p;
    }
    for (const p of emptyPoints) {
      board[p] = opponentId;
      const mill = nmPointInMill(board, p, opponentId);
      board[p] = null;
      if (mill) return p;
    }
    const priorityOrder = [9, 11, 13, 15, 1, 3, 5, 7, 17, 19, 21, 23, 8, 10, 12, 14, 16, 18, 20, 22, 0, 2, 4, 6];
    for (const p of priorityOrder) {
      if (emptyPoints.includes(p)) return p;
    }
    return emptyPoints[Math.floor(Math.random() * emptyPoints.length)];
  }

  // 移動/飛行階段：①能直接形成磨坊的移動 ②擋住對手下一手能形成磨坊的移動 ③以上都沒有就隨機選一個合法移動
  decideNineMensMorrisMove(botId) {
    const board = this.nmBoard;
    const opponentId = this.nmParticipantIds.find((id) => id !== botId);
    const moves = nmLegalMovesFor(board, botId);
    if (!moves.length) return null;

    for (const mv of moves) {
      board[mv.from] = null;
      board[mv.to] = botId;
      const mill = nmPointInMill(board, mv.to, botId);
      board[mv.to] = null;
      board[mv.from] = botId;
      if (mill) return mv;
    }

    const oppMoves = nmLegalMovesFor(board, opponentId);
    const threatPoints = new Set();
    for (const mv of oppMoves) {
      board[mv.from] = null;
      board[mv.to] = opponentId;
      const mill = nmPointInMill(board, mv.to, opponentId);
      board[mv.to] = null;
      board[mv.from] = opponentId;
      if (mill) threatPoints.add(mv.to);
    }
    if (threatPoints.size) {
      const blocking = moves.find((mv) => threatPoints.has(mv.to));
      if (blocking) return blocking;
    }

    return moves[Math.floor(Math.random() * moves.length)];
  }

  scheduleNineMensMorrisBotTick() {
    setTimeout(() => {
      if (this.gameType !== "ninemensmorris" || this.phase !== "playing" || !this.botSockets || !this.botSockets.size) return;
      try {
        this.runNineMensMorrisBotTick();
      } catch (err) {
        console.error("[GameRoom] 九子棋機器人行動時發生例外：", err);
      }
    }, 700 + Math.random() * 900);
  }

  runNineMensMorrisBotTick() {
    if (!this.nmParticipantIds || this.nmParticipantIds.length !== 2) return;
    // 優先處理pendingRemoval：不管現在輪到誰行動，只要「剛形成磨坊、該選一顆對手棋子移除」的
    // 那個人是bot，就要先處理這一步，處理完onMessage內部才會真正換手
    if (this.nmPendingRemoval) {
      const fakeWs = this.botSockets.get(this.nmPendingRemoval);
      if (!fakeWs) return; // 輪到真人選要吃哪顆，機器人這一步什麼都不用做
      const point = this.decideNineMensMorrisRemoval(this.nmPendingRemoval);
      if (point === null || point === undefined) return;
      this.onMessage(fakeWs, { type: "nmRemove", point });
      return;
    }
    const currentId = this.nmTurnOrder[this.nmTurnIndex];
    const fakeWs = this.botSockets.get(currentId);
    if (!fakeWs) return; // 輪到真人，機器人這一步什麼都不用做
    if (this.nmStage === "placing") {
      const point = this.decideNineMensMorrisPlacement(currentId);
      if (point === null || point === undefined) return;
      this.onMessage(fakeWs, { type: "nmPlace", point });
    } else {
      const mv = this.decideNineMensMorrisMove(currentId);
      if (!mv) return; // 理論上輪到這位玩家前nmAdvanceTurn已經檢查過一定有合法移動，這裡防呆
      this.onMessage(fakeWs, { type: "nmMove", from: mv.from, to: mv.to });
    }
  }

  onClose(ws) {
    const session = this.sessions.get(ws);
    this.sessions.delete(ws);
    if (session) {
      const p = this.players.get(session.id);
      if (p) p.connected = false;
      if (session.id === this.hostId) {
        // 房主離線：如果房間裡還有其他已連線的人，立刻自動轉移房主給其中一位(依加入順序找第一位還
        // 連線著的玩家)，房間繼續運作，不用等5分鐘——原本房主之後如果帶著正確playerToken回來，
        // 拿回的是自己原本的玩家身分(手牌/分數等都還在)，只是不再是房主而已，這是預期中的行為。
        // 只有「房主離線、而且已經沒有其他人在線上」這種真正沒人能接手的情況，才退回原本的5分鐘
        // 自動關房防呆——alarm本身存在durable storage，就算這段時間DO被回收重建也不會遺失。
        const nextHost = [...this.players.entries()].find(([id, pp]) => id !== session.id && pp.connected);
        if (nextHost) {
          this.hostId = nextHost[0];
          this.hostVote = null; // 換房主了，任何進行中的換房主投票都失去意義，直接清掉
        } else {
          this.state.storage?.setAlarm(Date.now() + 5 * 60 * 1000)?.catch(() => {});
        }
      }
      this.broadcast(this.publicState());
    }
  }

  async alarm() {
    const hostPlayer = this.hostId ? this.players.get(this.hostId) : null;
    if (hostPlayer && hostPlayer.connected) return; // 房主已經回來了（alarm沒被取消也沒關係，這裡再擋一次）
    this.phase = "closed";
    this.broadcast({ type: "roomClosed", reason: "房主超過5分鐘沒有回來，房間已自動關閉。" });
    for (const ws of this.sessions.keys()) {
      try {
        ws.close();
      } catch {}
    }
    this.sessions.clear();
  }
}
