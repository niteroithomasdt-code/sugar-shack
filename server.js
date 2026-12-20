// Spades online - single file, zero dependencies. Run: node server.js
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
let DATA_FILE;
if (process.env.DB_PATH) {
  DATA_FILE = process.env.DB_PATH.endsWith('.json') ? process.env.DB_PATH : path.join(process.env.DB_PATH, 'data.json');
} else if (process.env.DATA_DIR) {
  DATA_FILE = path.join(process.env.DATA_DIR, 'data.json');
} else {
  DATA_FILE = path.join(__dirname, 'data.json');
}

let db = { users: {}, sessions: {}, tables: {} };
try {
  if (fs.existsSync(DATA_FILE)) db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
} catch (e) { console.error('data load failed, starting fresh', e.message); }
db.users = db.users || {}; db.sessions = db.sessions || {}; db.tables = db.tables || {};

function save() {
  try {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(db));
  } catch (e) { console.error('save failed', e.message); }
}

// ---------- cards ----------
const SUITS = ['S', 'H', 'D', 'C'];
const RANKS = ['2','3','4','5','6','7','8','9','10','J','Q','K','A'];
function rankVal(r) {
  if (r === 'BJ') return 16; // Big Joker: highest trump
  if (r === 'LJ') return 15; // Little Joker: second-highest trump
  return RANKS.indexOf(r) + 2;
}
function cardSuit(c) { return c.slice(-1); }
function cardRank(c) { return c.slice(0, -1); }
function shuffleDeck(d) {
  for (let i = d.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    const t = d[i]; d[i] = d[j]; d[j] = t;
  }
  return d;
}
function newDeck() {
  const d = [];
  for (const s of SUITS) for (const r of RANKS) d.push(r + s);
  return shuffleDeck(d);
}
// Spades deck: Big + Little Joker in, 2 of clubs + 2 of diamonds out = 52.
// Jokers are encoded as spades (BJS/LJS) so they follow, lead, break, and
// trump exactly like spades, ranked above the Ace of spades.
function newSpadesDeck() {
  const d = [];
  for (const s of SUITS) for (const r of RANKS) {
    const c = r + s;
    if (c !== '2C' && c !== '2D') d.push(c);
  }
  d.push('BJS', 'LJS');
  return shuffleDeck(d);
}
function sortHand(hand) {
  const order = { S: 0, H: 1, D: 2, C: 3 };
  return hand.slice().sort((a, b) => {
    if (order[cardSuit(a)] !== order[cardSuit(b)]) return order[cardSuit(a)] - order[cardSuit(b)];
    return rankVal(cardRank(b)) - rankVal(cardRank(a));
  });
}
function legalCards(table, seat) {
  const hand = table.hands[seat] || [];
  if (table.trick.length === 0) {
    if (table.spadesBroken) return hand.slice();
    const nonSpade = hand.filter(c => cardSuit(c) !== 'S');
    return nonSpade.length ? nonSpade : hand.slice();
  }
  const led = cardSuit(table.trick[0].card);
  const follow = hand.filter(c => cardSuit(c) === led);
  return follow.length ? follow : hand.slice();
}
function trickWinnerSeat(trick) {
  let best = trick[0];
  for (const play of trick.slice(1)) {
    const bs = cardSuit(best.card), ps = cardSuit(play.card);
    if (ps === 'S' && bs !== 'S') best = play;
    else if (ps === bs && rankVal(cardRank(play.card)) > rankVal(cardRank(best.card))) best = play;
  }
  return best.seat;
}

// ---------- scoring ----------
function scoreHand(table) {
  const detail = [];
  for (let team = 0; team < 2; team++) {
    const seats = team === 0 ? [0, 2] : [1, 3];
    let bid = 0, books = 0, nilPoints = 0, nilBags = 0;
    for (const s of seats) {
      if (table.bids[s] === 0) {
        if (table.books[s] === 0) nilPoints += 100; else { nilPoints -= 100; nilBags += table.books[s]; }
      } else {
        bid += table.bids[s];
        books += table.books[s];
      }
    }
    let points = nilPoints;
    let newBags = nilBags;
    let made = null;
    if (bid > 0) {
      if (books >= bid) { made = true; points += bid * 10; newBags += books - bid; }
      else { made = false; points -= bid * 10; }
    }
    table.bags[team] += newBags;
    let bagPenalty = 0;
    while (table.bags[team] >= 10) { table.bags[team] -= 10; bagPenalty += 100; }
    points -= bagPenalty;
    table.scores[team] += points;
    detail.push({ team: team, bid: bid, books: books, made: made, nilPoints: nilPoints, bagsAdded: newBags, bagPenalty: bagPenalty, points: points, total: table.scores[team] });
  }
  table.lastHand = detail;
  const a = table.scores[0], b = table.scores[1];
  if ((a >= 500 || b >= 500) && a !== b) {
    table.phase = 'gameDone';
    table.winnerTeam = a > b ? 0 : 1;
    table.message = 'Game over. ' + (table.winnerTeam === 0 ? 'Team 1' : 'Team 2') + ' wins ' + a + ' to ' + b + '.';
  } else {
    table.phase = 'handDone';
    table.message = 'Hand done. Score ' + a + ' to ' + b + '.';
  }
}


// ---------- tonk ----------
function tonkValue(card) {
  const r = cardRank(card);
  if (r === 'A') return 1;
  if (r === 'J' || r === 'Q' || r === 'K') return 10;
  return Number(r);
}
function tonkCount(hand) { return (hand || []).reduce((sum, c) => sum + tonkValue(c), 0); }
function isValidMeld(cards) {
  if (!cards || cards.length < 3) return false;
  if (new Set(cards).size !== cards.length) return false;
  const ranks = cards.map(cardRank);
  const suits = cards.map(cardSuit);
  // set: same rank, different suits, max 4
  if (cards.length <= 4 && ranks.every(r => r === ranks[0]) && new Set(suits).size === suits.length) return true;
  // run: same suit, consecutive ranks; ace low (A-2-3) or ace high (Q-K-A), no wrap
  if (!suits.every(s => s === suits[0])) return false;
  const vals = cards.map(c => rankVal(cardRank(c))).sort((a, b) => a - b);
  const consecutive = arr => arr.every((v, i) => i === 0 || v === arr[i - 1] + 1);
  if (consecutive(vals)) return true;
  const aceLow = vals.map(v => v === 14 ? 1 : v).sort((a, b) => a - b);
  return consecutive(aceLow);
}
function tonkActiveSeats(table) {
  const seats = [];
  for (let i = 0; i < 4; i++) if (table.tActive && table.tActive[i]) seats.push(i);
  return seats;
}
function tonkNextSeat(table, seat) {
  let n = seat;
  do { n = (n + 1) % 4; } while (!table.tActive[n]);
  return n;
}
function tonkScoreHand(table, winner, kind, dropper) {
  // kind: 'out' | 'stock' | 'drop' | 'caught' | 'tonk'
  const counts = [0, 1, 2, 3].map(i => table.tActive[i] ? tonkCount(table.tHands[i]) : null);
  const delta = [0, 0, 0, 0];
  let winnerGain = 0;
  for (const i of tonkActiveSeats(table)) {
    if (i === winner) continue;
    let pay = counts[i];
    if (kind === 'tonk') pay = counts[i] * 2;
    if (kind === 'caught' && i === dropper) pay = counts[i] * 2;
    delta[i] = -pay;
    winnerGain += pay;
  }
  delta[winner] = winnerGain;
  for (let i = 0; i < 4; i++) table.tScores[i] += delta[i];
  table.tLastHand = {
    winner: winner, kind: kind, dropper: (dropper === undefined ? null : dropper),
    counts: counts, delta: delta, scores: table.tScores.slice()
  };
  table.phase = 'tonkHandDone';
  table.turn = null;
  const wname = table.seats[winner].name;
  if (kind === 'tonk') table.message = 'TONK! ' + wname + ' was dealt ' + counts[winner] + ' and wins double.';
  else if (kind === 'caught') table.message = table.seats[dropper].name + ' dropped and got caught. ' + wname + ' wins the hand.';
  else if (kind === 'drop') table.message = wname + ' dropped with the low count and wins the hand.';
  else if (kind === 'stock') table.message = 'Stock ran out. ' + wname + ' has the low count and wins.';
  else table.message = wname + ' went out and wins the hand.';
  save();
}
function dealTonkHand(table) {
  const deck = newDeck();
  table.tHands = [[], [], [], []];
  let idx = 0;
  for (const s of tonkActiveSeats(table)) {
    table.tHands[s] = sortHand(deck.slice(idx, idx + 5));
    idx += 5;
  }
  table.tDiscard = [deck[idx]]; idx += 1;
  table.tStock = deck.slice(idx);
  table.tMelds = [];
  table.tLastHand = null;
  table.tHandNum = (table.tHandNum || 0) + 1;
  // tonk on the deal: 49 or 50 wins instantly, double
  for (let k = 0; k < 4; k++) {
    const s = (table.dealer + 1 + k) % 4;
    if (!table.tActive[s]) continue;
    const c = tonkCount(table.tHands[s]);
    if (c === 49 || c === 50) { tonkScoreHand(table, s, 'tonk'); return; }
  }
  table.phase = 'tonk';
  table.tPhase = 'draw';
  table.turn = tonkNextSeat(table, table.dealer);
  table.message = 'Hand ' + table.tHandNum + '. ' + table.seats[table.turn].name + ' draws first, or drops.';
  save();
  scheduleBots(table);
}
function tonkDrop(table, seat) {
  const counts = tonkActiveSeats(table).map(i => ({ seat: i, count: tonkCount(table.tHands[i]) }));
  const myCount = tonkCount(table.tHands[seat]);
  const lowestOther = counts.filter(x => x.seat !== seat).sort((a, b) => a.count - b.count)[0];
  if (myCount < lowestOther.count) tonkScoreHand(table, seat, 'drop', seat);
  else tonkScoreHand(table, lowestOther.seat, 'caught', seat);
}
function tonkDraw(table, seat, from) {
  if (from === 'discard') {
    table.tHands[seat].push(table.tDiscard.pop());
  } else {
    if (!table.tStock.length) {
      const ranked = tonkActiveSeats(table).map(i => ({ seat: i, count: tonkCount(table.tHands[i]) })).sort((a, b) => a.count - b.count);
      tonkScoreHand(table, ranked[0].seat, 'stock');
      return;
    }
    table.tHands[seat].push(table.tStock.pop());
  }
  table.tHands[seat] = sortHand(table.tHands[seat]);
  table.tPhase = 'play';
  table.message = table.seats[seat].name + ' drew. Meld, hit, then discard.';
  save();
  scheduleBots(table);
}
function tonkAfterMeldOrHit(table, seat) {
  if (table.tHands[seat].length === 0) { tonkScoreHand(table, seat, 'out'); return true; }
  save();
  scheduleBots(table);
  return false;
}
function tonkDiscard(table, seat, card) {
  table.tHands[seat] = table.tHands[seat].filter(c => c !== card);
  table.tDiscard.push(card);
  if (table.tHands[seat].length === 0) { tonkScoreHand(table, seat, 'out'); return; }
  if (!table.tStock.length) {
    const ranked = tonkActiveSeats(table).map(i => ({ seat: i, count: tonkCount(table.tHands[i]) })).sort((a, b) => a.count - b.count);
    tonkScoreHand(table, ranked[0].seat, 'stock');
    return;
  }
  table.turn = tonkNextSeat(table, seat);
  table.tPhase = 'draw';
  table.message = table.seats[table.turn].name + ' to draw, or drop.';
  save();
  scheduleBots(table);
}
// tonk bots
function tonkFindMeld(hand) {
  // best meld by points removed
  let best = null;
  const n = hand.length;
  for (let mask = 0; mask < (1 << n); mask++) {
    const cards = hand.filter((c, i) => mask & (1 << i));
    if (cards.length < 3) continue;
    if (isValidMeld(cards)) {
      const pts = tonkCount(cards);
      if (!best || pts > tonkCount(best)) best = cards;
    }
  }
  return best;
}
function tonkBotStep(table, seat) {
  const hand = table.tHands[seat];
  if (table.tPhase === 'draw') {
    if (tonkCount(hand) <= 5) { tonkDrop(table, seat); return; }
    const top = table.tDiscard[table.tDiscard.length - 1];
    let takeDiscard = false;
    if (top) {
      if (tonkFindMeld(hand.concat([top]))) takeDiscard = true;
      else if (table.tMelds.some(m => isValidMeld(m.cards.concat([top])))) takeDiscard = true;
      else if (tonkValue(top) <= 3) takeDiscard = true;
    }
    tonkDraw(table, seat, takeDiscard ? 'discard' : 'stock');
    return;
  }
  // play phase: meld and hit greedily, then discard highest deadwood
  let guard = 0;
  while (guard++ < 10) {
    const meld = tonkFindMeld(table.tHands[seat]);
    if (meld) {
      table.tHands[seat] = table.tHands[seat].filter(c => !meld.includes(c));
      table.tMelds.push({ owner: seat, cards: meld.slice() });
      if (tonkAfterMeldOrHit(table, seat)) return;
      continue;
    }
    let hitDone = false;
    for (const m of table.tMelds) {
      const card = table.tHands[seat].find(c => isValidMeld(m.cards.concat([c])));
      if (card) {
        table.tHands[seat] = table.tHands[seat].filter(c => c !== card);
        m.cards.push(card);
        hitDone = true;
        if (tonkAfterMeldOrHit(table, seat)) return;
        break;
      }
    }
    if (!hitDone) break;
  }
  if (!table.tHands[seat].length) { tonkScoreHand(table, seat, 'out'); return; }
  // discard: highest value card that is not part of a pair or two-card run if possible
  const h = table.tHands[seat];
  const inPotential = c => h.some(o => o !== c && (cardRank(o) === cardRank(c) ||
    (cardSuit(o) === cardSuit(c) && Math.abs(rankVal(cardRank(o)) - rankVal(cardRank(c))) <= 2)));
  const sorted = h.slice().sort((a, b) => tonkValue(b) - tonkValue(a));
  const discard = sorted.find(c => !inPotential(c)) || sorted[0];
  tonkDiscard(table, seat, discard);
}
function tonkView(table, user, mySeat) {
  if ((table.game || 'spades') !== 'tonk') return null;
  return {
    scores: table.tScores || [0, 0, 0, 0],
    active: table.tActive || [false, false, false, false],
    hand: mySeat >= 0 && table.tHands ? sortHand(table.tHands[mySeat] || []) : [],
    handCounts: table.tHands ? table.tHands.map(h => h.length) : [0, 0, 0, 0],
    myCount: mySeat >= 0 && table.tHands ? tonkCount(table.tHands[mySeat]) : null,
    stockCount: table.tStock ? table.tStock.length : 0,
    discardTop: table.tDiscard && table.tDiscard.length ? table.tDiscard[table.tDiscard.length - 1] : null,
    melds: table.tMelds || [],
    tPhase: table.tPhase || null,
    handNum: table.tHandNum || 0,
    lastHand: table.tLastHand || null,
    // reveal all hands only after the hand ends
    revealHands: table.phase === 'tonkHandDone' && table.tHands ? table.tHands.map(h => sortHand(h)) : null
  };
}


// ---------- knock (Texas prison dominoes) ----------
function dominoPips(tile) {
  const parts = tile.split('-');
  return Number(parts[0]) + Number(parts[1]);
}
function knockCount(hand) { return (hand || []).reduce((sum, t) => sum + dominoPips(t), 0); }
function newDominoSet() {
  const tiles = [];
  for (let a = 0; a <= 6; a++) for (let b = a; b <= 6; b++) tiles.push(a + '-' + b);
  for (let i = tiles.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    const t = tiles[i]; tiles[i] = tiles[j]; tiles[j] = t;
  }
  return tiles;
}
function sortRack(hand) {
  return hand.slice().sort((a, b) => dominoPips(b) - dominoPips(a));
}
function knockAutomatic(hand) {
  const count = knockCount(hand);
  if (hand.includes('0-0')) return 'double blank';
  if (count < 15) return 'under 15 spots (' + count + ')';
  if (count > 45) return 'over 45 spots (' + count + ')';
  for (let n = 0; n <= 6; n++) {
    const containing = hand.filter(t => t.split('-').map(Number).includes(n)).length;
    if (containing >= 4) return 'four of a kind (' + n + 's)';
  }
  return null;
}
function knockScoreHand(table, delta, kind, actor, detail) {
  for (let i = 0; i < 4; i++) table.kScores[i] += delta[i];
  const counts = [0, 1, 2, 3].map(i => knockCount(table.kHands[i]));
  table.kLastHand = {
    kind: kind, actor: (actor === undefined ? null : actor), detail: detail || null,
    counts: counts, delta: delta.slice(), scores: table.kScores.slice()
  };
  table.turn = null;
  const low = Math.min.apply(null, table.kScores);
  const high = Math.max.apply(null, table.kScores);
  if (low <= -15 || high >= 15) {
    table.phase = 'knockGameDone';
    table.kWinner = table.kScores.indexOf(low);
    table.message = detail + ' Game over: ' + table.seats[table.kWinner].name + ' wins at ' + low + '.';
  } else {
    table.phase = 'knockHandDone';
    table.message = detail;
  }
  save();
}
function dealKnockHand(table) {
  const tiles = newDominoSet();
  table.kHands = [0, 1, 2, 3].map(i => sortRack(tiles.slice(i * 6, i * 6 + 6)));
  table.kDiscard = [tiles[24]];
  table.kStock = tiles.slice(25);
  table.kCycles = 1;
  table.kLastHand = null;
  table.kHandNum = (table.kHandNum || 0) + 1;
  for (let k = 0; k < 4; k++) {
    const s = (table.dealer + 1 + k) % 4;
    const auto = knockAutomatic(table.kHands[s]);
    if (auto) {
      const delta = [2, 2, 2, 2]; delta[s] = -6;
      knockScoreHand(table, delta, 'automatic', s,
        'AUTOMATIC! ' + table.seats[s].name + ' was dealt ' + auto + ': -6, everybody else +2.');
      return;
    }
  }
  table.phase = 'knock';
  table.kPhase = 'draw';
  table.turn = (table.dealer + 1) % 4;
  table.message = 'Hand ' + table.kHandNum + '. ' + table.seats[table.turn].name + ' draws first, or falls.';
  save();
  scheduleBots(table);
}
function knockFall(table, seat) {
  const counts = [0, 1, 2, 3].map(i => knockCount(table.kHands[i]));
  const others = [0, 1, 2, 3].filter(i => i !== seat).sort((a, b) => counts[a] - counts[b]);
  if (counts[seat] < counts[others[0]]) {
    const delta = [1, 1, 1, 1]; delta[seat] = -3;
    knockScoreHand(table, delta, 'fall', seat,
      table.seats[seat].name + ' fell with ' + counts[seat] + ', the low count: -3, everybody else +1.');
  } else {
    const catcher = others[0];
    const delta = [0, 0, 0, 0]; delta[seat] = 6; delta[catcher] = -3;
    knockScoreHand(table, delta, 'caught', seat,
      table.seats[seat].name + ' fell with ' + counts[seat] + ' and got CAUGHT by ' +
      table.seats[catcher].name + ' (' + counts[catcher] + '): faller +6, catcher -3.');
  }
}
function knockStockOut(table) {
  const counts = [0, 1, 2, 3].map(i => knockCount(table.kHands[i]));
  const winner = counts.indexOf(Math.min.apply(null, counts));
  const delta = [1, 1, 1, 1]; delta[winner] = -3;
  knockScoreHand(table, delta, 'stock', winner,
    'Stock ran out. ' + table.seats[winner].name + ' has the low count (' + counts[winner] + '): -3, everybody else +1.');
}
function knockDraw(table, seat, from) {
  if (from === 'discard') {
    table.kHands[seat].push(table.kDiscard.pop());
  } else {
    if (!table.kStock.length) {
      if (table.kCycles >= 3 || table.kDiscard.length <= 1) { knockStockOut(table); return; }
      const top = table.kDiscard.pop();
      table.kStock = table.kDiscard;
      for (let i = table.kStock.length - 1; i > 0; i--) {
        const j = crypto.randomInt(i + 1);
        const t = table.kStock[i]; table.kStock[i] = table.kStock[j]; table.kStock[j] = t;
      }
      table.kDiscard = [top];
      table.kCycles += 1;
    }
    table.kHands[seat].push(table.kStock.pop());
  }
  table.kHands[seat] = sortRack(table.kHands[seat]);
  table.kPhase = 'play';
  table.message = table.seats[seat].name + ' drew. Discard one tile.';
  save();
  scheduleBots(table);
}
function knockDiscard(table, seat, tile) {
  table.kHands[seat] = table.kHands[seat].filter(t => t !== tile);
  table.kDiscard.push(tile);
  table.turn = (seat + 1) % 4;
  table.kPhase = 'draw';
  table.message = table.seats[table.turn].name + ' to draw, or fall.';
  save();
  scheduleBots(table);
}
function knockBotStep(table, seat) {
  const hand = table.kHands[seat];
  if (table.kPhase === 'draw') {
    if (knockCount(hand) <= 12) { knockFall(table, seat); return; }
    const top = table.kDiscard[table.kDiscard.length - 1];
    const highest = Math.max.apply(null, hand.map(dominoPips));
    const takeDiscard = top && dominoPips(top) < highest;
    knockDraw(table, seat, takeDiscard ? 'discard' : 'stock');
    return;
  }
  const sorted = hand.slice().sort((a, b) => dominoPips(b) - dominoPips(a));
  knockDiscard(table, seat, sorted[0]);
}
function knockView(table, user, mySeat) {
  if ((table.game || 'spades') !== 'knock') return null;
  return {
    scores: table.kScores || [0, 0, 0, 0],
    rack: mySeat >= 0 && table.kHands ? sortRack(table.kHands[mySeat] || []) : [],
    rackCounts: table.kHands ? table.kHands.map(h => h.length) : [0, 0, 0, 0],
    myCount: mySeat >= 0 && table.kHands ? knockCount(table.kHands[mySeat]) : null,
    stockCount: table.kStock ? table.kStock.length : 0,
    cycles: table.kCycles || 1,
    discardTop: table.kDiscard && table.kDiscard.length ? table.kDiscard[table.kDiscard.length - 1] : null,
    kPhase: table.kPhase || null,
    handNum: table.kHandNum || 0,
    lastHand: table.kLastHand || null,
    winner: (table.kWinner === undefined ? null : table.kWinner),
    revealRacks: (table.phase === 'knockHandDone' || table.phase === 'knockGameDone') && table.kHands
      ? table.kHands.map(h => sortRack(h)) : null
  };
}


// ---------- moon (Texas Moon dominoes) ----------
function moonSet() {
  const tiles = [];
  for (let a = 0; a <= 6; a++) for (let b = a; b <= 6; b++) {
    if (a === 0 && b !== 0) continue; // blanks removed except 0-0
    tiles.push(a + '-' + b);
  }
  for (let i = tiles.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    const t = tiles[i]; tiles[i] = tiles[j]; tiles[j] = t;
  }
  return tiles; // 22 tiles
}
function tileEnds(tile) { return tile.split('-').map(Number); }
function moonIsTrump(table, tile) {
  const e = tileEnds(tile);
  if (table.mTrump === 'follow') return false;
  if (table.mTrump === 'doubles') return e[0] === e[1];
  return e.includes(Number(table.mTrump));
}
function moonSuit(table, tile) {
  if (moonIsTrump(table, tile)) return 'T';
  const e = tileEnds(tile);
  return String(Math.max(e[0], e[1]));
}
function moonRank(table, tile) {
  const e = tileEnds(tile);
  if (moonIsTrump(table, tile)) {
    if (table.mTrump === 'doubles') return e[0];
    if (e[0] === e[1]) return 100;
    return e[0] === Number(table.mTrump) ? e[1] : e[0];
  }
  if (e[0] === e[1]) return 100;
  return Math.min(e[0], e[1]);
}
function moonLegal(table, seat) {
  const hand = table.mHands[seat] || [];
  if (!table.mTrick.length) return hand.slice();
  const led = moonSuit(table, table.mTrick[0].tile);
  const follow = hand.filter(t => moonSuit(table, t) === led);
  return follow.length ? follow : hand.slice();
}
function moonTrickWinner(table) {
  let best = table.mTrick[0];
  const led = moonSuit(table, best.tile);
  for (const play of table.mTrick.slice(1)) {
    const bs = moonSuit(table, best.tile), ps = moonSuit(table, play.tile);
    if (ps === 'T' && bs !== 'T') best = play;
    else if (ps === bs && (ps === 'T' || ps === led) && moonRank(table, play.tile) > moonRank(table, best.tile)) best = play;
  }
  return best.seat;
}
function dealMoonHand(table) {
  const tiles = moonSet();
  table.mHands = [0, 1, 2].map(i => sortRack(tiles.slice(i * 7, i * 7 + 7)));
  table.mHands.push([]);
  table.mWidow = tiles[21];
  table.mBids = [null, null, null, null];
  table.mHighBid = 0;
  table.mBidder = null;
  table.mTrump = null;
  table.mTrick = [];
  table.mLastTrick = null;
  table.mTricks = [0, 0, 0, 0];
  table.mLastHand = null;
  table.mHandNum = (table.mHandNum || 0) + 1;
  table.mBidOrder = [0, 1, 2].map(i => (table.dealer + 1 + i) % 3);
  table.mBidIdx = 0;
  table.phase = 'moon';
  table.mPhase = 'bidding';
  table.turn = table.mBidOrder[0];
  table.message = 'Hand ' + table.mHandNum + '. ' + table.seats[table.turn].name + ' bids first. Pass, or bid 4-7, or 21 to Shoot the Moon.';
  save();
  scheduleBots(table);
}
function moonFinishBidding(table) {
  if (table.mBidder === null) {
    table.mBidder = table.dealer;
    table.mHighBid = 4;
    table.mBids[table.dealer] = 4;
    table.message = 'Everybody passed. Dealer ' + table.seats[table.dealer].name + ' is forced to bid 4.';
  } else {
    table.message = table.seats[table.mBidder].name + ' won the bid at ' + table.mHighBid + ' and takes the widow.';
  }
  table.mHands[table.mBidder] = sortRack(table.mHands[table.mBidder].concat([table.mWidow]));
  table.mWidow = null;
  table.mPhase = 'widow';
  table.turn = table.mBidder;
  save();
  scheduleBots(table);
}
function moonApplyBid(table, seat, bid) {
  table.mBids[seat] = bid;
  if (bid > table.mHighBid) { table.mHighBid = bid; table.mBidder = seat; }
  table.mBidIdx += 1;
  if (bid === 21 || table.mBidIdx >= 3) { moonFinishBidding(table); return; }
  table.turn = table.mBidOrder[table.mBidIdx];
  table.message = table.seats[table.turn].name + ' to bid. High bid is ' + (table.mHighBid || 'none') + '.';
  save();
  scheduleBots(table);
}
function moonScoreHand(table) {
  const bidder = table.mBidder, bid = table.mHighBid;
  const made = table.mTricks[bidder] >= bid || (bid === 21 && table.mTricks[bidder] === 7);
  const delta = [0, 0, 0, 0];
  for (let i = 0; i < 3; i++) {
    if (i === bidder) delta[i] = made ? bid : -bid;
    else delta[i] = table.mTricks[i];
    table.mScores[i] += delta[i];
  }
  table.mLastHand = {
    bidder: bidder, bid: bid, made: made, trump: table.mTrump,
    tricks: table.mTricks.slice(), delta: delta, scores: table.mScores.slice()
  };
  table.turn = null;
  const scores3 = table.mScores.slice(0, 3);
  const top = Math.max.apply(null, scores3);
  const leaders = scores3.filter(s => s === top).length;
  if (top >= 21 && leaders === 1) {
    table.phase = 'moonGameDone';
    table.mWinner = scores3.indexOf(top);
    table.message = (made ? 'Bid made. ' : 'Bidder set. ') + table.seats[table.mWinner].name + ' wins the game with ' + top + '.';
  } else {
    table.phase = 'moonHandDone';
    table.message = made
      ? table.seats[bidder].name + ' made ' + bid + '. Scores: ' + scores3.join(', ') + '.'
      : table.seats[bidder].name + ' got set on ' + bid + '. Scores: ' + scores3.join(', ') + '.';
  }
  save();
}
function moonApplyPlay(table, seat, tile) {
  table.mHands[seat] = table.mHands[seat].filter(t => t !== tile);
  table.mTrick.push({ seat: seat, tile: tile });
  if (table.mTrick.length === 3) {
    const winner = moonTrickWinner(table);
    table.mTricks[winner] += 1;
    table.mLastTrick = { plays: table.mTrick.slice(), winner: winner };
    table.mTrick = [];
    const played = table.mTricks[0] + table.mTricks[1] + table.mTricks[2];
    if (played === 7) { moonScoreHand(table); return; }
    table.turn = winner;
    table.message = table.seats[winner].name + ' took the trick and leads.';
  } else {
    table.turn = (seat + 1) % 3;
    table.message = table.seats[table.turn].name + ' to play.';
  }
  save();
  scheduleBots(table);
}
function moonBotStrength(hand) {
  const doubles = hand.filter(t => { const e = tileEnds(t); return e[0] === e[1]; }).length;
  let maxCount = 0;
  for (let n = 0; n <= 6; n++) {
    maxCount = Math.max(maxCount, hand.filter(t => tileEnds(t).includes(n)).length);
  }
  return { doubles: doubles, maxCount: maxCount, est: doubles * 0.9 + Math.max(0, maxCount - 2) * 0.6 };
}
function moonBotTrump(hand) {
  const st = moonBotStrength(hand);
  if (st.doubles >= 3) return 'doubles';
  let best = 'follow', bestCount = 2;
  for (let n = 0; n <= 6; n++) {
    const c = hand.filter(t => tileEnds(t).includes(n)).length;
    if (c > bestCount) { bestCount = c; best = String(n); }
  }
  return best;
}
function moonBotStep(table, seat) {
  const hand = table.mHands[seat];
  if (table.mPhase === 'bidding') {
    const st = moonBotStrength(hand);
    let want = 0;
    if (st.doubles >= 5) want = 21;
    else if (st.est >= 4.2) want = 7;
    else if (st.est >= 3.4) want = 6;
    else if (st.est >= 2.6) want = 5;
    else if (st.est >= 1.9) want = 4;
    const bid = (want > table.mHighBid) ? want : 0;
    moonApplyBid(table, seat, bid);
    return;
  }
  if (table.mPhase === 'widow') {
    const sorted = hand.slice().sort((a, b) => {
      const ea = tileEnds(a), eb = tileEnds(b);
      const da = ea[0] === ea[1] ? 1 : 0, db = eb[0] === eb[1] ? 1 : 0;
      if (da !== db) return da - db;
      return dominoPips(a) - dominoPips(b);
    });
    table.mHands[seat] = hand.filter(t => t !== sorted[0]);
    table.mPhase = 'trump';
    table.message = table.seats[seat].name + ' discarded and names trump.';
    save();
    scheduleBots(table);
    return;
  }
  if (table.mPhase === 'trump') {
    table.mTrump = moonBotTrump(hand);
    table.mPhase = 'playing';
    table.turn = table.mBidder;
    table.message = 'Trump is ' + moonTrumpName(table.mTrump) + '. ' + table.seats[table.turn].name + ' leads.';
    save();
    scheduleBots(table);
    return;
  }
  // playing
  const legal = moonLegal(table, seat);
  const byRank = legal.slice().sort((a, b) => moonRank(table, a) - moonRank(table, b));
  let pick;
  if (!table.mTrick.length) {
    const trumps = legal.filter(t => moonIsTrump(table, t));
    const doubles = legal.filter(t => { const e = tileEnds(t); return e[0] === e[1]; });
    pick = (seat === table.mBidder && trumps.length) ? trumps.sort((a, b) => moonRank(table, b) - moonRank(table, a))[0]
      : (doubles.length ? doubles[0] : byRank[byRank.length - 1]);
  } else {
    const winSeat = moonTrickWinner(table);
    const winTile = table.mTrick.find(p => p.seat === winSeat).tile;
    const led = moonSuit(table, table.mTrick[0].tile);
    const winning = legal.filter(t => {
      const ts = moonSuit(table, t), ws = moonSuit(table, winTile);
      if (ts === 'T' && ws !== 'T') return true;
      return ts === ws && (ts === 'T' || ts === led) && moonRank(table, t) > moonRank(table, winTile);
    }).sort((a, b) => moonRank(table, a) - moonRank(table, b));
    const bidderWinning = winSeat === table.mBidder;
    const iAmBidder = seat === table.mBidder;
    if (winning.length && (iAmBidder || bidderWinning || table.mTrick.length === 2)) pick = winning[0];
    else pick = byRank.find(t => !moonIsTrump(table, t)) || byRank[0];
  }
  moonApplyPlay(table, seat, pick);
}
function moonTrumpName(trump) {
  if (trump === 'doubles') return 'Doubles';
  if (trump === 'follow') return 'Follow Me (no trump)';
  return trump + 's';
}
function moonView(table, user, mySeat) {
  if ((table.game || 'spades') !== 'moon') return null;
  return {
    scores: table.mScores || [0, 0, 0, 0],
    rack: mySeat >= 0 && mySeat < 3 && table.mHands ? sortRack(table.mHands[mySeat] || []) : [],
    rackCounts: table.mHands ? table.mHands.map(h => h.length) : [0, 0, 0, 0],
    bids: table.mBids || [null, null, null, null],
    highBid: table.mHighBid || 0,
    bidder: (table.mBidder === undefined ? null : table.mBidder),
    trump: table.mTrump || null,
    trumpName: table.mTrump ? moonTrumpName(table.mTrump) : null,
    mPhase: table.mPhase || null,
    trick: table.mTrick || [],
    lastTrick: table.mLastTrick || null,
    tricks: table.mTricks || [0, 0, 0, 0],
    handNum: table.mHandNum || 0,
    lastHand: table.mLastHand || null,
    winner: (table.mWinner === undefined ? null : table.mWinner),
    legal: (mySeat >= 0 && mySeat < 3 && table.phase === 'moon' && table.mPhase === 'playing' && table.turn === mySeat)
      ? moonLegal(table, mySeat) : []
  };
}


// ---------- house view ----------
db.house = db.house || {};
db.houseSessions = db.houseSessions || {};
db.notifications = db.notifications || [];
db.purchases = db.purchases || [];
function notify(type, text) {
  db.notifications.unshift({
    id: crypto.randomBytes(6).toString('hex'), type: type, text: text,
    at: new Date().toISOString(), seen: false
  });
  db.notifications = db.notifications.slice(0, 200);
}
function houseRoleFromReq(req) {
  const cookie = req.headers.cookie || '';
  for (const p of cookie.split(';')) {
    const kv = p.trim().split('=');
    if (kv[0] === 'house_session' && kv[1]) {
      const role = db.houseSessions[crypto.createHash('sha256').update(kv[1]).digest('hex')];
      if (role) return role;
    }
  }
  return null;
}
function makeHouseSession(role) {
  const token = crypto.randomBytes(32).toString('hex');
  db.houseSessions[crypto.createHash('sha256').update(token).digest('hex')] = role;
  save();
  return token;
}
function tableScoreSummary(table) {
  const g = table.game || 'spades';
  if (g === 'tonk') return 'Tonk scores ' + (table.tScores || []).join(', ');
  if (g === 'knock') return 'Knock scores ' + (table.kScores || []).join(', ');
  if (g === 'moon') return 'Moon scores ' + (table.mScores || []).slice(0, 3).join(', ');
  if (g === 'holdem') return 'Holdem stacks ' + (table.hStacks || []).join(', ');
  if (g === 'craps') return 'Craps stacks ' + (table.cStacks || []).join(', ');
  return 'Spades ' + (table.scores || [0, 0]).join(' to ');
}
function houseData() {
  return {
    tables: Object.values(db.tables).map(t => ({
      code: t.code,
      game: t.game || 'spades',
      phase: t.phase,
      message: t.message || '',
      scores: tableScoreSummary(t),
      players: t.seats.map(s => {
        if (!s) return { name: null, email: null, bot: false, empty: true };
        const u = s.userId ? db.users[s.userId] : null;
        return { name: s.name, email: u ? u.email : null, bot: !!s.bot, empty: false };
      })
    })),
    customers: Object.values(db.users).map(u => ({
      id: u.id, name: u.name, email: u.email, createdAt: u.createdAt || null,
      hostPass: !!u.hostPass
    })),
    purchases: db.purchases,
    notifications: db.notifications,
    unseen: db.notifications.filter(n => !n.seen).length
  };
}


// ---------- texas hold'em (play chips only, no cash value) ----------
const HAND_NAMES = ['High card', 'Pair', 'Two pair', 'Three of a kind', 'Straight', 'Flush', 'Full house', 'Four of a kind', 'Straight flush'];
function eval5(cards) {
  const vals = cards.map(c => rankVal(cardRank(c))).sort((a, b) => b - a);
  const suits = cards.map(cardSuit);
  const flush = suits.every(s => s === suits[0]);
  const uniq = Array.from(new Set(vals)).sort((a, b) => b - a);
  let straightHigh = 0;
  if (uniq.length === 5 && uniq[0] - uniq[4] === 4) straightHigh = uniq[0];
  if (uniq.join(',') === '14,5,4,3,2') straightHigh = 5; // wheel
  const counts = {};
  vals.forEach(v => { counts[v] = (counts[v] || 0) + 1; });
  const groups = Object.keys(counts).map(Number)
    .sort((a, b) => counts[b] - counts[a] || b - a);
  const pattern = groups.map(v => counts[v]).join(',');
  let cat, tie;
  if (straightHigh && flush) { cat = 8; tie = [straightHigh]; }
  else if (pattern === '4,1') { cat = 7; tie = groups; }
  else if (pattern === '3,2') { cat = 6; tie = groups; }
  else if (flush) { cat = 5; tie = vals; }
  else if (straightHigh) { cat = 4; tie = [straightHigh]; }
  else if (pattern === '3,1,1') { cat = 3; tie = groups; }
  else if (pattern === '2,2,1') { cat = 2; tie = groups; }
  else if (pattern === '2,1,1,1') { cat = 1; tie = groups; }
  else { cat = 0; tie = vals; }
  return { cat: cat, tie: tie, name: HAND_NAMES[cat] };
}
function compareEval(a, b) {
  if (a.cat !== b.cat) return a.cat - b.cat;
  for (let i = 0; i < Math.max(a.tie.length, b.tie.length); i++) {
    const d = (a.tie[i] || 0) - (b.tie[i] || 0);
    if (d) return d;
  }
  return 0;
}
function eval7(cards) {
  let best = null;
  for (let a = 0; a < 7; a++) for (let b = a + 1; b < 7; b++) {
    const five = cards.filter((c, i) => i !== a && i !== b);
    const ev = eval5(five);
    if (!best || compareEval(ev, best) > 0) best = ev;
  }
  return best;
}
function holdemActive(table) {
  const seats = [];
  for (let i = 0; i < table.seats.length; i++) if (table.hInHand && table.hInHand[i]) seats.push(i);
  return seats;
}
function holdemNextActive(table, seat, predicate) {
  for (let k = 1; k <= table.seats.length; k++) {
    const s = (seat + k) % table.seats.length;
    if (table.hInHand[s] && (!predicate || predicate(s))) return s;
  }
  return null;
}
function holdemFeed(table, text) {
  table.hFeed = table.hFeed || [];
  table.hFeed.unshift(text);
  table.hFeed = table.hFeed.slice(0, 12);
}
function holdemPost(table, seat, amount) {
  const pay = Math.min(amount, table.hStacks[seat]);
  table.hStacks[seat] -= pay;
  table.hStreetBets[seat] += pay;
  table.hContrib[seat] += pay;
  return pay;
}
function dealHoldemHand(table) {
  // bots refill free when broke (play chips)
  for (let i = 0; i < table.seats.length; i++) {
    if (table.seats[i] && table.seats[i].bot && table.hStacks[i] <= 0) table.hStacks[i] = 1000;
  }
  table.hInHand = table.seats.map((s, i) => !!s && table.hStacks[i] > 0);
  const active = holdemActive(table);
  if (active.length < 2) {
    table.phase = 'holdemHandDone';
    table.turn = null;
    table.message = 'Need at least 2 players with chips. Refill (free play chips) or add bots.';
    save();
    return;
  }
  if (!table.hInHand[table.dealer]) table.dealer = active[0];
  const deck = newDeck();
  table.hDeck = deck;
  table.hHole = table.seats.map(() => []);
  let idx = 0;
  for (const s of active) { table.hHole[s] = [deck[idx++], deck[idx++]]; }
  table.hDeck = deck.slice(idx);
  table.hCommunity = [];
  table.hStreetBets = table.seats.map(() => 0);
  table.hContrib = table.seats.map(() => 0);
  table.hFolded = table.seats.map((s, i) => !table.hInHand[i]);
  table.hActed = table.seats.map(() => false);
  table.hWinners = null;
  table.hShowdown = false;
  table.hHandNum = (table.hHandNum || 0) + 1;
  table.hFeed = [];
  table.phase = 'holdem';
  table.hStreet = 'preflop';
  let sb, bb;
  if (active.length === 2) {
    sb = table.dealer;
    bb = holdemNextActive(table, sb);
  } else {
    sb = holdemNextActive(table, table.dealer);
    bb = holdemNextActive(table, sb);
  }
  holdemPost(table, sb, 10);
  holdemPost(table, bb, 20);
  table.hCurrentBet = Math.max(table.hStreetBets[sb], table.hStreetBets[bb]);
  table.hMinRaise = 20;
  holdemFeed(table, 'Hand ' + table.hHandNum + ': ' + table.seats[sb].name + ' posts small blind 10, ' + table.seats[bb].name + ' posts big blind 20.');
  table.turn = active.length === 2 ? sb : holdemNextActive(table, bb, s => !table.hFolded[s] && table.hStacks[s] > 0);
  table.message = table.seats[table.turn].name + ' to act. Play chips only — no cash value.';
  // blinds may put someone all-in and leave nobody to act
  holdemAdvance(table, true);
  save();
  scheduleBots(table);
}
function holdemPot(table) { return table.hContrib.reduce((a, b) => a + b, 0); }
function holdemNeedsAction(table, seat) {
  return table.hInHand[seat] && !table.hFolded[seat] && table.hStacks[seat] > 0 &&
    (!table.hActed[seat] || table.hStreetBets[seat] < table.hCurrentBet);
}
function holdemAdvance(table, fromDeal) {
  const alive = holdemActive(table).filter(s => !table.hFolded[s]);
  if (alive.length === 1) { holdemAward(table, alive, false); return; }
  const need = alive.filter(s => holdemNeedsAction(table, s));
  if (need.length) {
    if (!fromDeal || table.turn === null || !holdemNeedsAction(table, table.turn)) {
      // turn already set by caller when advancing after an action
    }
    save();
    scheduleBots(table);
    return;
  }
  // betting round complete: next street or showdown
  table.hStreetBets = table.seats.map(() => 0);
  table.hActed = table.seats.map(() => false);
  table.hCurrentBet = 0;
  table.hMinRaise = 20;
  if (table.hStreet === 'preflop') {
    table.hStreet = 'flop';
    table.hCommunity = table.hDeck.splice(0, 3);
  } else if (table.hStreet === 'flop') {
    table.hStreet = 'turn';
    table.hCommunity.push(table.hDeck.splice(0, 1)[0]);
  } else if (table.hStreet === 'turn') {
    table.hStreet = 'river';
    table.hCommunity.push(table.hDeck.splice(0, 1)[0]);
  } else {
    holdemShowdown(table);
    return;
  }
  holdemFeed(table, table.hStreet.toUpperCase() + ': ' + table.hCommunity.join(' '));
  const canAct = alive.filter(s => table.hStacks[s] > 0);
  if (canAct.length <= 1) {
    // everyone all-in (or one left with chips): run it out
    holdemAdvance(table);
    return;
  }
  table.turn = holdemNextActive(table, table.dealer, s => !table.hFolded[s] && table.hStacks[s] > 0);
  table.message = table.seats[table.turn].name + ' to act on the ' + table.hStreet + '.';
  save();
  scheduleBots(table);
}
function holdemAward(table, winners, showdown) {
  // side pots by contribution layers
  const contrib = table.hContrib.slice();
  const levels = Array.from(new Set(contrib.filter(c => c > 0))).sort((a, b) => a - b);
  let prev = 0;
  const payouts = table.seats.map(() => 0);
  const pots = [];
  for (const level of levels) {
    let pot = 0;
    for (let i = 0; i < contrib.length; i++) pot += Math.max(0, Math.min(contrib[i], level) - prev);
    const eligible = winners.filter(s => contrib[s] >= level);
    const share = Math.floor(pot / eligible.length);
    let remainder = pot - share * eligible.length;
    // odd chips to first winners clockwise from dealer
    const ordered = eligible.slice().sort((a, b) =>
      ((a - table.dealer + table.seats.length) % table.seats.length) -
      ((b - table.dealer + table.seats.length) % table.seats.length));
    for (const s of ordered) {
      payouts[s] += share + (remainder > 0 ? 1 : 0);
      if (remainder > 0) remainder -= 1;
    }
    pots.push({ amount: pot, winners: eligible.slice() });
    prev = level;
  }
  for (let i = 0; i < payouts.length; i++) table.hStacks[i] += payouts[i];
  table.hWinners = payouts.map((amount, seat) => ({ seat: seat, amount: amount })).filter(x => x.amount > 0);
  table.hPots = pots;
  table.hShowdown = showdown;
  table.phase = 'holdemHandDone';
  table.turn = null;
  const names = table.hWinners.map(w => table.seats[w.seat].name + ' wins ' + w.amount).join('; ');
  table.message = names + ' play chips.' + (showdown ? '' : ' (everybody else folded)');
  holdemFeed(table, table.message);
  save();
  if (table.hAutoDeal) {
    setTimeout(() => {
      const t = db.tables[table.code];
      if (t && t.phase === 'holdemHandDone' && t.hAutoDeal) {
        t.dealer = holdemNextActive(t, t.dealer) !== null ? holdemNextActive(t, t.dealer) : t.dealer;
        dealHoldemHand(t);
      }
    }, 4000);
  }
}
function holdemShowdown(table) {
  while (table.hCommunity.length < 5) table.hCommunity.push(table.hDeck.splice(0, 1)[0]);
  table.hStreet = 'showdown';
  const alive = holdemActive(table).filter(s => !table.hFolded[s]);
  const evals = {};
  for (const s of alive) evals[s] = eval7(table.hHole[s].concat(table.hCommunity));
  table.hEvals = evals;
  // winners per side-pot layer are decided inside holdemAward by eligibility;
  // pass all alive sorted best-first and let layers pick eligible best
  const ranked = alive.slice().sort((a, b) => compareEval(evals[b], evals[a]));
  // holdemAward splits among all passed winners per layer, so instead compute
  // layer winners here by reusing award with best-only per layer:
  holdemAwardShowdown(table, ranked, evals);
}
function holdemAwardShowdown(table, ranked, evals) {
  const contrib = table.hContrib.slice();
  const levels = Array.from(new Set(contrib.filter(c => c > 0))).sort((a, b) => a - b);
  let prev = 0;
  const payouts = table.seats.map(() => 0);
  const pots = [];
  for (const level of levels) {
    let pot = 0;
    for (let i = 0; i < contrib.length; i++) pot += Math.max(0, Math.min(contrib[i], level) - prev);
    const eligible = ranked.filter(s => contrib[s] >= level);
    const best = evals[eligible[0]];
    const winners = eligible.filter(s => compareEval(evals[s], best) === 0);
    const share = Math.floor(pot / winners.length);
    let remainder = pot - share * winners.length;
    const ordered = winners.slice().sort((a, b) =>
      ((a - table.dealer + table.seats.length) % table.seats.length) -
      ((b - table.dealer + table.seats.length) % table.seats.length));
    for (const s of ordered) {
      payouts[s] += share + (remainder > 0 ? 1 : 0);
      if (remainder > 0) remainder -= 1;
    }
    pots.push({ amount: pot, winners: winners.slice(), hand: best.name });
    prev = level;
  }
  for (let i = 0; i < payouts.length; i++) table.hStacks[i] += payouts[i];
  table.hWinners = payouts.map((amount, seat) => ({ seat: seat, amount: amount })).filter(x => x.amount > 0);
  table.hPots = pots;
  table.hShowdown = true;
  table.phase = 'holdemHandDone';
  table.turn = null;
  table.message = table.hWinners.map(w =>
    table.seats[w.seat].name + ' wins ' + w.amount + ' with ' + evals[w.seat].name).join('; ') + ' play chips.';
  holdemFeed(table, table.message);
  save();
  if (table.hAutoDeal) {
    setTimeout(() => {
      const t = db.tables[table.code];
      if (t && t.phase === 'holdemHandDone' && t.hAutoDeal) {
        const nd = holdemNextActive(t, t.dealer);
        if (nd !== null) t.dealer = nd;
        dealHoldemHand(t);
      }
    }, 4000);
  }
}
function holdemApplyAction(table, seat, action, amount) {
  const name = table.seats[seat].name;
  const toCall = table.hCurrentBet - table.hStreetBets[seat];
  if (action === 'fold') {
    table.hFolded[seat] = true;
    holdemFeed(table, name + ' folds.');
  } else if (action === 'check') {
    holdemFeed(table, name + ' checks.');
  } else if (action === 'call') {
    const paid = holdemPost(table, seat, toCall);
    holdemFeed(table, name + ' calls ' + paid + (table.hStacks[seat] === 0 ? ' (all-in)' : '') + '.');
  } else if (action === 'raise' || action === 'allin') {
    const target = action === 'allin'
      ? table.hStreetBets[seat] + table.hStacks[seat]
      : amount;
    const paid = holdemPost(table, seat, target - table.hStreetBets[seat]);
    const newBet = table.hStreetBets[seat];
    if (newBet > table.hCurrentBet) {
      const raiseSize = newBet - table.hCurrentBet;
      if (raiseSize >= table.hMinRaise) table.hMinRaise = raiseSize;
      table.hCurrentBet = newBet;
      for (let i = 0; i < table.seats.length; i++) if (i !== seat) table.hActed[i] = false;
    }
    holdemFeed(table, name + (table.hStacks[seat] === 0 ? ' goes all-in for ' : ' raises to ') + newBet + '.');
  }
  table.hActed[seat] = true;
  const alive = holdemActive(table).filter(s => !table.hFolded[s]);
  if (alive.length === 1) { holdemAdvance(table); return; }
  const need = alive.filter(s => holdemNeedsAction(table, s));
  if (!need.length) { holdemAdvance(table); return; }
  table.turn = holdemNextActive(table, seat, s => holdemNeedsAction(table, s));
  table.message = table.seats[table.turn].name + ' to act. Pot ' + holdemPot(table) + '.';
  save();
  scheduleBots(table);
}
function holdemBotStrength(table, seat) {
  const hole = table.hHole[seat];
  if (table.hCommunity.length >= 3) {
    const ev = eval7(hole.concat(table.hCommunity).concat(
      table.hCommunity.length < 5 ? ['2C','3D','4H','5S','6C','7D'].filter(c => !hole.includes(c) && !table.hCommunity.includes(c)).slice(0, 5 - table.hCommunity.length): []));
    let s = 0.25 + ev.cat * 0.11;
    const all = hole.concat(table.hCommunity);
    const suitCount = {};
    all.forEach(c => { suitCount[cardSuit(c)] = (suitCount[cardSuit(c)] || 0) + 1; });
    if (Object.values(suitCount).some(n => n === 4)) s += 0.12; // flush draw
    return Math.min(0.97, s);
  }
  const vals = hole.map(c => rankVal(cardRank(c))).sort((a, b) => b - a);
  let s = (vals[0] + vals[1]) / 40;
  if (vals[0] === vals[1]) s = 0.55 + vals[0] / 40;
  if (cardSuit(hole[0]) === cardSuit(hole[1])) s += 0.05;
  if (Math.abs(vals[0] - vals[1]) === 1) s += 0.04;
  if (vals[0] === 14) s += 0.08;
  return Math.min(0.95, s);
}
function holdemBotStep(table, seat) {
  const strength = holdemBotStrength(table, seat);
  const toCall = table.hCurrentBet - table.hStreetBets[seat];
  const pot = holdemPot(table);
  const stack = table.hStacks[seat];
  if (toCall <= 0) {
    if (strength > 0.72 && stack > 0) {
      const target = Math.min(table.hStreetBets[seat] + stack,
        Math.max(table.hCurrentBet + table.hMinRaise, Math.round(pot * 0.6 / 10) * 10));
      holdemApplyAction(table, seat, 'raise', target);
    } else holdemApplyAction(table, seat, 'check');
    return;
  }
  const potOdds = toCall / (pot + toCall);
  if (strength > 0.85 && stack > toCall) {
    const target = Math.min(table.hStreetBets[seat] + stack,
      table.hCurrentBet + Math.max(table.hMinRaise, Math.round(pot * 0.75 / 10) * 10));
    holdemApplyAction(table, seat, 'raise', target);
  } else if (strength >= potOdds + 0.08 || toCall <= 20 && strength > 0.35) {
    holdemApplyAction(table, seat, 'call');
  } else {
    holdemApplyAction(table, seat, 'fold');
  }
}
function holdemHandLabel(table, seat) {
  const hole = table.hHole && table.hHole[seat];
  if (!hole || hole.length < 2) return null;
  if (table.hCommunity.length >= 3) {
    const cards = hole.concat(table.hCommunity);
    if (cards.length >= 5) {
      // pad to 7 with dead cards not in play for a made-hand read on flop/turn
      const dead = ['2C','3D','4H','5S','6C'].filter(c => !cards.includes(c));
      return eval7(cards.concat(dead.slice(0, 7 - cards.length))).name;
    }
  }
  const vals = hole.map(c => rankVal(cardRank(c)));
  if (vals[0] === vals[1]) return 'Pocket pair';
  if (cardSuit(hole[0]) === cardSuit(hole[1])) return 'Suited';
  return 'High card';
}
function holdemView(table, user, mySeat) {
  if ((table.game || 'spades') !== 'holdem') return null;
  const showdown = table.phase === 'holdemHandDone' && table.hShowdown;
  return {
    stacks: table.hStacks || [],
    inHand: table.hInHand || [],
    folded: table.hFolded || [],
    streetBets: table.hStreetBets || [],
    contrib: table.hContrib || [],
    pot: table.hContrib ? holdemPot(table) : 0,
    community: table.hCommunity || [],
    street: table.hStreet || null,
    currentBet: table.hCurrentBet || 0,
    minRaise: table.hMinRaise || 20,
    dealer: table.dealer,
    handNum: table.hHandNum || 0,
    autoDeal: !!table.hAutoDeal,
    feed: table.hFeed || [],
    winners: table.hWinners || null,
    pots: table.hPots || null,
    myHole: mySeat >= 0 && table.hHole ? (table.hHole[mySeat] || []) : [],
    myLabel: mySeat >= 0 ? holdemHandLabel(table, mySeat) : null,
    toCall: mySeat >= 0 && table.hStreetBets ? Math.max(0, (table.hCurrentBet || 0) - (table.hStreetBets[mySeat] || 0)) : 0,
    // hole cards revealed only at showdown, only for players who did not fold
    reveal: showdown ? table.hHole.map((h, i) => table.hFolded[i] ? null : h) : null,
    evalNames: showdown && table.hEvals
      ? Object.keys(table.hEvals).reduce((o, k) => { o[k] = table.hEvals[k].name; return o; }, {})
      : null
  };
}


// ---------- street craps (play chips only, no cash value) ----------
function crapsFeed(table, text) {
  table.cFeed = table.cFeed || [];
  table.cFeed.unshift(text);
  table.cFeed = table.cFeed.slice(0, 12);
}
function crapsBetsTotal(table) {
  return (table.cBets || []).reduce((sum, list) => sum + list.reduce((a, b) => a + b.amount, 0), 0);
}
function crapsSettleBet(table, seat, bet, outcome, profitMultiple) {
  // outcome: 'win' | 'lose' | 'push' | 'stay'
  if (outcome === 'win') {
    const profit = bet.amount * profitMultiple;
    table.cStacks[seat] += bet.amount + profit;
    crapsFeed(table, table.seats[seat].name + ' wins ' + profit + ' on ' + bet.type + (bet.number ? ' ' + bet.number : '') + '.');
    return false;
  }
  if (outcome === 'push') {
    table.cStacks[seat] += bet.amount;
    crapsFeed(table, table.seats[seat].name + ' pushes on ' + bet.type + ', stake back.');
    return false;
  }
  if (outcome === 'lose') {
    crapsFeed(table, table.seats[seat].name + ' loses ' + bet.amount + ' on ' + bet.type + (bet.number ? ' ' + bet.number : '') + '.');
    return false;
  }
  return true; // stay on table
}
function crapsRoll(table, forced) {
  const d1 = forced ? forced[0] : crypto.randomInt(6) + 1;
  const d2 = forced ? forced[1] : crypto.randomInt(6) + 1;
  const total = d1 + d2;
  const hard = d1 === d2;
  table.cDice = [d1, d2];
  table.cRollNum = (table.cRollNum || 0) + 1;
  table.cHistory = table.cHistory || [];
  table.cHistory.unshift({ dice: [d1, d2], total: total, point: table.cPoint });
  table.cHistory = table.cHistory.slice(0, 15);
  crapsFeed(table, table.seats[table.cShooter].name + ' rolls ' + d1 + ' + ' + d2 + ' = ' + total +
    (table.cPoint ? ' (point is ' + table.cPoint + ')' : ' (come-out)') + '.');
  const pointBefore = table.cPoint;
  let sevenOut = false;
  for (let seat = 0; seat < table.seats.length; seat++) {
    if (!table.seats[seat]) continue;
    const kept = [];
    for (const bet of table.cBets[seat]) {
      let keep = true;
      if (bet.type === 'field') {
        if (total === 2) keep = crapsSettleBet(table, seat, bet, 'win', 2);
        else if (total === 12) keep = crapsSettleBet(table, seat, bet, 'win', 3);
        else if ([3, 4, 9, 10, 11].includes(total)) keep = crapsSettleBet(table, seat, bet, 'win', 1);
        else keep = crapsSettleBet(table, seat, bet, 'lose', 0);
      } else if (bet.type === 'any7') {
        keep = crapsSettleBet(table, seat, bet, total === 7 ? 'win' : 'lose', 4);
      } else if (bet.type === 'anycraps') {
        keep = crapsSettleBet(table, seat, bet, [2, 3, 12].includes(total) ? 'win' : 'lose', 7);
      } else if (bet.type === 'hardway') {
        const mult = (bet.number === 4 || bet.number === 10) ? 7 : 9;
        if (total === bet.number && hard) keep = crapsSettleBet(table, seat, bet, 'win', mult);
        else if (total === bet.number || total === 7) keep = crapsSettleBet(table, seat, bet, 'lose', 0);
      } else if (bet.type === 'pass' || bet.type === 'dontpass') {
        const isPass = bet.type === 'pass';
        if (!pointBefore) {
          if (total === 7 || total === 11) keep = crapsSettleBet(table, seat, bet, isPass ? 'win' : 'lose', 1);
          else if (total === 2 || total === 3) keep = crapsSettleBet(table, seat, bet, isPass ? 'lose' : 'win', 1);
          else if (total === 12) keep = crapsSettleBet(table, seat, bet, isPass ? 'lose' : 'push', 1);
        } else {
          if (total === pointBefore) keep = crapsSettleBet(table, seat, bet, isPass ? 'win' : 'lose', 1);
          else if (total === 7) keep = crapsSettleBet(table, seat, bet, isPass ? 'lose' : 'win', 1);
        }
      }
      if (keep) kept.push(bet);
    }
    table.cBets[seat] = kept;
  }
  if (!pointBefore) {
    if ([4, 5, 6, 8, 9, 10].includes(total)) {
      table.cPoint = total;
      crapsFeed(table, 'Point is ' + total + '.');
    }
  } else if (total === pointBefore) {
    table.cPoint = null;
    crapsFeed(table, table.seats[table.cShooter].name + ' made the point and keeps the dice.');
  } else if (total === 7) {
    table.cPoint = null;
    sevenOut = true;
    crapsFeed(table, 'Seven out. Dice pass.');
  }
  if (sevenOut) {
    let next = table.cShooter;
    for (let k = 1; k <= table.seats.length; k++) {
      const s = (table.cShooter + k) % table.seats.length;
      if (table.seats[s]) { next = s; break; }
    }
    table.cShooter = next;
    crapsFeed(table, table.seats[next].name + ' is the new shooter.');
  }
  table.message = 'Rolled ' + total + '. ' +
    (table.cPoint ? 'Point is ' + table.cPoint + '. ' : 'Come-out roll next. ') +
    table.seats[table.cShooter].name + ' shoots. Place your bets.';
  save();
  scheduleBots(table);
}
function crapsBotBets(table) {
  for (let seat = 0; seat < table.seats.length; seat++) {
    const s = table.seats[seat];
    if (!s || !s.bot) continue;
    if (table.cStacks[seat] <= 0 && !table.cBets[seat].length) table.cStacks[seat] = 1000;
    const has = type => table.cBets[seat].some(b => b.type === type);
    if (!table.cPoint && !has('pass') && table.cStacks[seat] >= 25) {
      table.cStacks[seat] -= 25;
      table.cBets[seat].push({ type: 'pass', amount: 25 });
    }
    if (!has('field') && table.cStacks[seat] >= 10 && (seat + table.cRollNum) % 2 === 0) {
      table.cStacks[seat] -= 10;
      table.cBets[seat].push({ type: 'field', amount: 10 });
    }
  }
}
function crapsView(table, user, mySeat) {
  if ((table.game || 'spades') !== 'craps') return null;
  return {
    stacks: table.cStacks || [],
    bets: table.cBets || [],
    myBets: mySeat >= 0 && table.cBets ? table.cBets[mySeat] : [],
    shooter: table.cShooter,
    point: table.cPoint || null,
    dice: table.cDice || null,
    history: table.cHistory || [],
    feed: table.cFeed || [],
    rollNum: table.cRollNum || 0
  };
}

// ---------- bots ----------
function botBid(hand) {
  let est = 0;
  const bySuit = { S: [], H: [], D: [], C: [] };
  for (const c of hand) bySuit[cardSuit(c)].push(rankVal(cardRank(c)));
  for (const s of SUITS) {
    const cards = bySuit[s].sort((x, y) => y - x);
    for (const v of cards) {
      if (v >= 15) est += 1; // jokers: near-sure books
      else if (v === 14) est += 1;
      else if (v === 13) est += cards.length > 1 ? 0.8 : 0.4;
      else if (v === 12) est += cards.length > 2 ? 0.5 : 0.2;
    }
    if (s !== 'S' && cards.length === 0) est += Math.min(2, bySuit.S.length);
    if (s !== 'S' && cards.length === 1) est += 0.5;
  }
  const spades = bySuit.S.length;
  if (spades > 3) est += (spades - 3) * 0.7;
  if (est < 1 && spades <= 2 && !bySuit.S.some(v => v >= 12)) return 0;
  return Math.max(1, Math.min(10, Math.round(est)));
}
function botPlay(table, seat) {
  const legal = legalCards(table, seat);
  const byVal = legal.slice().sort((a, b) => rankVal(cardRank(a)) - rankVal(cardRank(b)));
  const partner = (seat + 2) % 4;
  const myBid = table.bids[seat];
  if (myBid === 0) {
    // nil: duck - play highest card that still loses if following, else lowest
    if (table.trick.length) {
      const winSeat = trickWinnerSeat(table.trick);
      const winCard = table.trick.find(p => p.seat === winSeat).card;
      const led = cardSuit(table.trick[0].card);
      const ducking = byVal.filter(c => cardSuit(c) === led && rankVal(cardRank(c)) < rankVal(cardRank(winCard)));
      if (ducking.length) return ducking[ducking.length - 1];
      // void: shed highest card that cannot win (non-spades lose to any led
      // suit; a joker would trump in and bust the nil, so never shed it here)
      const losers = byVal.filter(c => cardSuit(c) !== 'S');
      if (losers.length) return losers[losers.length - 1];
      const lowSpades = byVal.filter(c => rankVal(cardRank(c)) < 15);
      return lowSpades.length ? lowSpades[lowSpades.length - 1] : byVal[0];
    }
    return byVal[0];
  }
  if (table.trick.length === 0) {
    const aces = legal.filter(c => cardRank(c) === 'A' && cardSuit(c) !== 'S');
    if (aces.length) return aces[0];
    const nonSpade = byVal.filter(c => cardSuit(c) !== 'S');
    return nonSpade.length ? nonSpade[0] : byVal[0];
  }
  const winSeat = trickWinnerSeat(table.trick);
  if (winSeat === partner) {
    const nonSpade = byVal.filter(c => cardSuit(c) !== 'S');
    return nonSpade.length ? nonSpade[0] : byVal[0];
  }
  // try to win as cheaply as possible
  const led = cardSuit(table.trick[0].card);
  const winCard = table.trick.find(p => p.seat === winSeat).card;
  const followWin = byVal.filter(c => cardSuit(c) === led && cardSuit(winCard) === led && rankVal(cardRank(c)) > rankVal(cardRank(winCard)));
  if (followWin.length) return followWin[0];
  const canFollow = legal.some(c => cardSuit(c) === led);
  if (!canFollow && cardSuit(winCard) !== 'S') {
    const spades = byVal.filter(c => cardSuit(c) === 'S');
    if (spades.length) return spades[0];
  }
  if (!canFollow && cardSuit(winCard) === 'S') {
    const over = byVal.filter(c => cardSuit(c) === 'S' && rankVal(cardRank(c)) > rankVal(cardRank(winCard)));
    const booksNeeded = (table.bids[seat] + table.bids[partner]) - (table.books[seat] + table.books[partner]);
    if (over.length && booksNeeded > 0 && table.trick.length === 3) return over[0];
  }
  const nonSpade = byVal.filter(c => cardSuit(c) !== 'S');
  return nonSpade.length ? nonSpade[0] : byVal[0];
}

// ---------- game flow ----------
function startHand(table) {
  const deck = newSpadesDeck();
  table.hands = [0,1,2,3].map(i => sortHand(deck.slice(i * 13, i * 13 + 13)));
  table.bids = [null, null, null, null];
  table.books = [0, 0, 0, 0];
  table.trick = [];
  table.lastTrick = null;
  table.spadesBroken = false;
  table.tricksPlayed = 0;
  table.phase = 'bidding';
  table.turn = (table.dealer + 1) % 4;
  table.message = 'Bidding. ' + table.seats[table.turn].name + ' bids first.';
  save();
  scheduleBots(table);
}
function applyBid(table, seat, bid) {
  table.bids[seat] = bid;
  if (table.bids.every(b => b !== null)) {
    table.phase = 'playing';
    table.turn = (table.dealer + 1) % 4;
    table.message = table.seats[table.turn].name + ' leads.';
  } else {
    table.turn = (seat + 1) % 4;
    table.message = table.seats[table.turn].name + ' to bid.';
  }
  save();
  scheduleBots(table);
}
function applyPlay(table, seat, card) {
  table.hands[seat] = table.hands[seat].filter(c => c !== card);
  if (cardSuit(card) === 'S') table.spadesBroken = true;
  table.trick.push({ seat: seat, card: card });
  if (table.trick.length === 4) {
    const winner = trickWinnerSeat(table.trick);
    table.books[winner] += 1;
    table.lastTrick = { plays: table.trick.slice(), winner: winner };
    table.trick = [];
    table.tricksPlayed += 1;
    if (table.tricksPlayed === 13) {
      table.turn = null;
      scoreHand(table);
      save();
      return;
    }
    table.turn = winner;
    table.message = table.seats[winner].name + ' took the book and leads.';
  } else {
    table.turn = (seat + 1) % 4;
    table.message = table.seats[table.turn].name + ' to play.';
  }
  save();
  scheduleBots(table);
}
const botTimers = {};
function scheduleBots(table) {
  if (botTimers[table.code]) return;
  const step = () => {
    delete botTimers[table.code];
    const t = db.tables[table.code];
    if (!t) return;
    if ((t.game || 'spades') !== 'craps' && (t.turn === null || t.turn === undefined)) return;
    if ((t.game || 'spades') === 'tonk') {
      if (t.phase !== 'tonk') return;
      const ts = t.seats[t.turn];
      if (!ts || !ts.bot) return;
      tonkBotStep(t, t.turn);
      return;
    }
    if ((t.game || 'spades') === 'knock') {
      if (t.phase !== 'knock') return;
      const ks2 = t.seats[t.turn];
      if (!ks2 || !ks2.bot) return;
      knockBotStep(t, t.turn);
      return;
    }
    if ((t.game || 'spades') === 'moon') {
      if (t.phase !== 'moon') return;
      const ms = t.seats[t.turn];
      if (!ms || !ms.bot) return;
      moonBotStep(t, t.turn);
      return;
    }
    if ((t.game || 'spades') === 'holdem') {
      if (t.phase !== 'holdem') return;
      const hs = t.seats[t.turn];
      if (!hs || !hs.bot) return;
      holdemBotStep(t, t.turn);
      return;
    }
    if ((t.game || 'spades') === 'craps') {
      if (t.phase !== 'craps') return;
      crapsBotBets(t);
      save();
      const shooter = t.seats[t.cShooter];
      if (shooter && shooter.bot) {
        // bots have bet; shooter rolls after a beat
        botTimers[t.code] = setTimeout(() => {
          delete botTimers[t.code];
          const tt = db.tables[t.code];
          if (tt && tt.phase === 'craps' && tt.seats[tt.cShooter] && tt.seats[tt.cShooter].bot) crapsRoll(tt);
        }, 1600);
      }
      return;
    }
    if (t.phase !== 'bidding' && t.phase !== 'playing') return;
    const seatObj = t.seats[t.turn];
    if (!seatObj || !seatObj.bot) return;
    const seat = t.turn;
    if (t.phase === 'bidding') applyBid(t, seat, botBid(t.hands[seat]));
    else applyPlay(t, seat, botPlay(t, seat));
  };
  botTimers[table.code] = setTimeout(step, 800);
}

// ---------- auth ----------
function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}
function makeSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.sessions[crypto.createHash('sha256').update(token).digest('hex')] = userId;
  save();
  return token;
}
function userFromReq(req) {
  const cookie = req.headers.cookie || '';
  const parts = cookie.split(';');
  for (const p of parts) {
    const kv = p.trim().split('=');
    if (kv[0] === 'spades_session' && kv[1]) {
      const uid = db.sessions[crypto.createHash('sha256').update(kv[1]).digest('hex')];
      if (uid && db.users[uid]) return db.users[uid];
    }
  }
  return null;
}

// ---------- http helpers ----------
function sendJson(res, code, obj, extraHeaders) {
  const body = JSON.stringify(obj);
  res.writeHead(code, Object.assign({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, extraHeaders || {}));
  res.end(body);
}
function readBody(req) {
  return new Promise(resolve => {
    let data = '';
    req.on('data', chunk => { data += chunk; if (data.length > 100000) req.destroy(); });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch (e) { resolve({}); }
    });
  });
}
function readRawBody(req) {
  return new Promise(resolve => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > 1000000) { req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', () => resolve(Buffer.alloc(0)));
  });
}
function publicUser(user) {
  return { id: user.id, name: user.name, email: user.email, hostPass: !!user.hostPass };
}
function tableView(table, user) {
  const mySeat = table.seats.findIndex(s => s && s.userId === user.id);
  return {
    game: table.game || 'spades',
    tonk: tonkView(table, user, mySeat),
    knock: knockView(table, user, mySeat),
    moon: moonView(table, user, mySeat),
    holdem: holdemView(table, user, mySeat),
    craps: crapsView(table, user, mySeat),
    code: table.code,
    hostId: table.hostId,
    isHost: table.hostId === user.id,
    mySeat: mySeat,
    phase: table.phase,
    seats: table.seats.map(s => s ? { name: s.name, bot: !!s.bot, empty: false } : { name: null, bot: false, empty: true }),
    hand: mySeat >= 0 && table.hands ? sortHand(table.hands[mySeat] || []) : [],
    handCounts: table.hands ? table.hands.map(h => h.length) : [0,0,0,0],
    bids: table.bids,
    books: table.books,
    scores: table.scores,
    bags: table.bags,
    trick: table.trick,
    lastTrick: table.lastTrick,
    turn: table.turn,
    dealer: table.dealer,
    spadesBroken: table.spadesBroken,
    tricksPlayed: table.tricksPlayed || 0,
    message: table.message,
    lastHand: table.lastHand || null,
    winnerTeam: table.winnerTeam === undefined ? null : table.winnerTeam,
    legal: (mySeat >= 0 && table.phase === 'playing' && table.turn === mySeat) ? legalCards(table, mySeat) : []
  };
}
function newCode() {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let code = '';
  do {
    code = '';
    for (let i = 0; i < 5; i++) code += chars[crypto.randomInt(chars.length)];
  } while (db.tables[code]);
  return code;
}
const BOT_NAMES = ['Bot Dee', 'Bot Ray', 'Bot Mae', 'Bot Lou'];

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const parts = url.pathname.split('/').filter(Boolean);

  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(PAGE);
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/health') return sendJson(res, 200, { ok: true });
  if (req.method === 'POST' && url.pathname === '/api/webhooks/lemonsqueezy') {
    const secret = process.env.LEMON_WEBHOOK_SECRET || '';
    const raw = await readRawBody(req);
    if (!secret) return sendJson(res, 401, { error: 'Webhook secret is not configured.' });
    const given = String(req.headers['x-signature'] || '').trim().toLowerCase();
    const expected = crypto.createHmac('sha256', secret).update(raw).digest('hex');
    const givenBuf = Buffer.from(given, 'utf8');
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (givenBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(givenBuf, expectedBuf)) {
      return sendJson(res, 401, { error: 'Bad webhook signature.' });
    }
    let payload = {};
    try { payload = JSON.parse(raw.toString('utf8') || '{}'); } catch (e) { return sendJson(res, 400, { error: 'Bad webhook JSON.' }); }
    const eventName = String((payload.meta && payload.meta.event_name) || payload.event_name || payload.event || '');
    const data = payload.data || {};
    const attrs = data.attributes || {};
    const email = String(attrs.user_email || attrs.email || '').trim().toLowerCase();
    const orderId = String(data.id || attrs.order_id || attrs.identifier || '');
    if (eventName !== 'order_created' && eventName !== 'order_refunded') {
      return sendJson(res, 200, { ok: true, ignored: eventName || 'unknown' });
    }
    if (!email || !orderId) return sendJson(res, 400, { error: 'Webhook missing buyer email or order id.' });
    db.purchases = db.purchases || [];
    const user = Object.values(db.users).find(u => u.email === email) || null;
    let purchase = db.purchases.find(x => String(x.orderId) === orderId);
    if (eventName === 'order_created') {
      if (purchase && purchase.status === 'paid') {
        if (user && !user.hostPass) { user.hostPass = true; save(); }
        return sendJson(res, 200, { ok: true, duplicate: true });
      }
      if (!purchase) {
        purchase = {
          orderId: orderId, email: email,
          total: (attrs.total === undefined ? null : attrs.total),
          currency: attrs.currency || null,
          status: 'paid', matched: !!user,
          at: attrs.created_at || new Date().toISOString(),
          recordedAt: new Date().toISOString()
        };
        db.purchases.unshift(purchase);
      } else {
        purchase.status = 'paid'; purchase.matched = !!user;
      }
      if (user) user.hostPass = true;
      notify('hostpass', 'Host Pass purchased: ' + email + ' (order ' + orderId + ')' + (user ? '' : ' — no Sugar Shack account with that email yet'));
      save();
      return sendJson(res, 200, { ok: true, granted: !!user });
    }
    // order_refunded
    if (purchase && purchase.status === 'refunded') {
      return sendJson(res, 200, { ok: true, duplicate: true });
    }
    if (!purchase) {
      purchase = {
        orderId: orderId, email: email,
        total: (attrs.total === undefined ? null : attrs.total),
        currency: attrs.currency || null,
        status: 'refunded', matched: !!user,
        at: attrs.created_at || new Date().toISOString(),
        recordedAt: new Date().toISOString()
      };
      db.purchases.unshift(purchase);
    } else {
      purchase.status = 'refunded';
      purchase.refundedAt = new Date().toISOString();
    }
    const otherPaid = db.purchases.some(x => String(x.orderId) !== orderId && x.email === email && x.status === 'paid');
    if (user && !otherPaid) user.hostPass = false;
    notify('hostpass', 'Host Pass refunded: ' + email + ' (order ' + orderId + ')' + (otherPaid ? ' — another paid pass remains' : ' — pass revoked'));
    save();
    return sendJson(res, 200, { ok: true, revoked: !!(user && !otherPaid) });
  }
  if (process.env.TEST_HOOKS === '1' && req.method === 'POST' && url.pathname === '/api/test/eval') {
    const body = await readBody(req);
    const cards = (body.cards || []).map(String);
    const ev = cards.length === 7 ? eval7(cards) : eval5(cards);
    return sendJson(res, 200, { cat: ev.cat, name: ev.name, tie: ev.tie });
  }
  if (process.env.TEST_HOOKS === '1' && req.method === 'POST' && url.pathname === '/api/test/forced-roll') {
    const body = await readBody(req);
    const table = db.tables[String(body.code || '').toUpperCase()];
    if (!table || (table.game || '') !== 'craps') return sendJson(res, 404, { error: 'No craps table.' });
    crapsRoll(table, [Number(body.dice[0]), Number(body.dice[1])]);
    return sendJson(res, 200, { ok: true, point: table.cPoint, shooter: table.cShooter, stacks: table.cStacks });
  }

  if (req.method === 'POST' && url.pathname === '/api/signup') {
    const body = await readBody(req);
    const name = String(body.name || '').trim().slice(0, 24);
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    if (!name || !email.includes('@') || password.length < 6) return sendJson(res, 400, { error: 'Name, valid email, and a password of 6+ characters required.' });
    if (Object.values(db.users).some(u => u.email === email)) return sendJson(res, 400, { error: 'That email already has an account. Log in instead.' });
    const salt = crypto.randomBytes(16).toString('hex');
    const user = { id: crypto.randomBytes(8).toString('hex'), name: name, email: email, salt: salt, hash: hashPassword(password, salt), hostPass: false, createdAt: new Date().toISOString() };
    db.users[user.id] = user;
    notify('signup', 'New signup: ' + user.name + ' (' + user.email + ')');
    const token = makeSession(user.id);
    return sendJson(res, 200, { user: publicUser(user) },
      { 'Set-Cookie': 'spades_session=' + token + '; HttpOnly; Path=/; SameSite=Lax; Max-Age=2592000' });
  }
  if (req.method === 'POST' && url.pathname === '/api/login') {
    const body = await readBody(req);
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const user = Object.values(db.users).find(u => u.email === email);
    if (!user || hashPassword(password, user.salt) !== user.hash) return sendJson(res, 401, { error: 'Wrong email or password.' });
    const token = makeSession(user.id);
    return sendJson(res, 200, { user: publicUser(user) },
      { 'Set-Cookie': 'spades_session=' + token + '; HttpOnly; Path=/; SameSite=Lax; Max-Age=2592000' });
  }
  if (req.method === 'POST' && url.pathname === '/api/logout') {
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': 'spades_session=; HttpOnly; Path=/; Max-Age=0' });
  }

  // ---- house view routes (own passcode session, separate from player login) ----
  if (req.method === 'GET' && url.pathname === '/api/house/me') {
    return sendJson(res, 200, {
      houseConfigured: !!db.house.hash,
      associateConfigured: !!db.house.associateHash,
      role: houseRoleFromReq(req)
    });
  }
  if (req.method === 'POST' && url.pathname === '/api/house/setup') {
    const body = await readBody(req);
    if (db.house.hash) return sendJson(res, 400, { error: 'House code is already set. Log in with it.' });
    const passcode = String(body.passcode || '');
    if (passcode.length < 6) return sendJson(res, 400, { error: 'House code must be at least 6 characters.' });
    db.house.salt = crypto.randomBytes(16).toString('hex');
    db.house.hash = hashPassword(passcode, db.house.salt);
    const token = makeHouseSession('house');
    return sendJson(res, 200, { ok: true, role: 'house' },
      { 'Set-Cookie': 'house_session=' + token + '; HttpOnly; Path=/; SameSite=Lax; Max-Age=2592000' });
  }
  if (req.method === 'POST' && url.pathname === '/api/house/login') {
    const body = await readBody(req);
    const passcode = String(body.passcode || '');
    let role = null;
    if (db.house.hash && hashPassword(passcode, db.house.salt) === db.house.hash) role = 'house';
    else if (db.house.associateHash && hashPassword(passcode, db.house.associateSalt) === db.house.associateHash) role = 'associate';
    if (!role) return sendJson(res, 401, { error: 'Wrong house code.' });
    const token = makeHouseSession(role);
    return sendJson(res, 200, { ok: true, role: role },
      { 'Set-Cookie': 'house_session=' + token + '; HttpOnly; Path=/; SameSite=Lax; Max-Age=2592000' });
  }
  if (req.method === 'POST' && url.pathname === '/api/house/logout') {
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': 'house_session=; HttpOnly; Path=/; Max-Age=0' });
  }
  if (url.pathname.startsWith('/api/house/')) {
    const role = houseRoleFromReq(req);
    if (!role) return sendJson(res, 401, { error: 'House login required.' });
    if (req.method === 'GET' && url.pathname === '/api/house/data') {
      return sendJson(res, 200, Object.assign({ role: role, associateConfigured: !!db.house.associateHash }, houseData()));
    }
    const body = await readBody(req);
    if (req.method === 'POST' && url.pathname === '/api/house/associate') {
      if (role !== 'house') return sendJson(res, 403, { error: 'Only the house code can change the associate code.' });
      const passcode = String(body.passcode || '');
      if (!passcode) {
        delete db.house.associateHash; delete db.house.associateSalt;
        save();
        return sendJson(res, 200, { ok: true, associateConfigured: false });
      }
      if (passcode.length < 6) return sendJson(res, 400, { error: 'Associate code must be at least 6 characters.' });
      db.house.associateSalt = crypto.randomBytes(16).toString('hex');
      db.house.associateHash = hashPassword(passcode, db.house.associateSalt);
      save();
      return sendJson(res, 200, { ok: true, associateConfigured: true });
    }
    if (req.method === 'POST' && url.pathname === '/api/house/change') {
      if (role !== 'house') return sendJson(res, 403, { error: 'Only the house code can change the house code.' });
      const passcode = String(body.passcode || '');
      if (passcode.length < 6) return sendJson(res, 400, { error: 'House code must be at least 6 characters.' });
      db.house.salt = crypto.randomBytes(16).toString('hex');
      db.house.hash = hashPassword(passcode, db.house.salt);
      save();
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/api/house/hostpass') {
      if (role !== 'house') return sendJson(res, 403, { error: 'Only the house code can grant or revoke a Host Pass.' });
      const targetEmail = String(body.email || '').trim().toLowerCase();
      const target = (body.userId && db.users[String(body.userId)]) ||
        Object.values(db.users).find(u => u.email === targetEmail);
      if (!target) return sendJson(res, 404, { error: 'Customer not found.' });
      target.hostPass = !!body.hostPass;
      notify('hostpass', 'Host Pass ' + (target.hostPass ? 'granted to ' : 'revoked from ') + target.name + ' (' + target.email + ') by the house');
      save();
      return sendJson(res, 200, { ok: true, email: target.email, hostPass: !!target.hostPass });
    }
    if (req.method === 'POST' && url.pathname === '/api/house/notifications/seen') {
      db.notifications.forEach(n => { n.seen = true; });
      save();
      return sendJson(res, 200, { ok: true, unseen: 0 });
    }
    const delMatch = url.pathname.match(/^\/api\/house\/tables\/([A-Za-z0-9]+)\/delete$/);
    if (req.method === 'POST' && delMatch) {
      const code = delMatch[1].toUpperCase();
      if (!db.tables[code]) return sendJson(res, 404, { error: 'Table not found.' });
      delete db.tables[code];
      save();
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 404, { error: 'Not found.' });
  }

  const user = userFromReq(req);
  if (req.method === 'GET' && url.pathname === '/api/me') {
    if (!user) return sendJson(res, 401, { error: 'Not signed in.' });
    const myTables = Object.values(db.tables)
      .filter(t => t.seats.some(s => s && s.userId === user.id))
      .map(t => ({ code: t.code, phase: t.phase, game: t.game || 'spades' }));
    return sendJson(res, 200, { user: publicUser(user), checkoutUrl: process.env.CHECKOUT_URL || null, tables: myTables });
  }
  if (!user) return sendJson(res, 401, { error: 'Sign in first.' });

  if (req.method === 'POST' && url.pathname === '/api/tables') {
    if (!user.hostPass) return sendJson(res, 403, { error: 'Host Pass required to create a table. The Host Pass is $9.99 one time, lifetime — friends join free.', code: 'HOST_PASS_REQUIRED' });
    const body = await readBody(req);
    const game = ['tonk','knock','moon','holdem','craps'].includes(body.game) ? body.game : 'spades';
    const seatCount = game === 'holdem' ? 9 : (game === 'craps' ? 8 : 4);
    const code = newCode();
    const table = {
      code: code, hostId: user.id, game: game,
      tScores: [0,0,0,0], tActive: [false,false,false,false], tHands: null,
      tStock: [], tDiscard: [], tMelds: [], tPhase: null, tHandNum: 0, tLastHand: null,
      kScores: [0,0,0,0], kHands: null, kStock: [], kDiscard: [], kPhase: null,
      kHandNum: 0, kLastHand: null, kWinner: null, kCycles: 1,
      mScores: [0,0,0,0], mHands: null, mWidow: null, mBids: [null,null,null,null],
      mHighBid: 0, mBidder: null, mTrump: null, mPhase: null, mTrick: [],
      mLastTrick: null, mTricks: [0,0,0,0], mHandNum: 0, mLastHand: null, mWinner: null,
      hStacks: Array(seatCount).fill(1000), hHole: null, hCommunity: [], hStreet: null,
      hStreetBets: [], hContrib: [], hFolded: [], hActed: [], hInHand: [], hCurrentBet: 0,
      hMinRaise: 20, hHandNum: 0, hFeed: [], hWinners: null, hPots: null, hShowdown: false,
      hAutoDeal: false, hEvals: null, hDeck: [],
      cStacks: Array(seatCount).fill(1000), cBets: Array.from({ length: seatCount }, () => []),
      cShooter: 0, cPoint: null, cDice: null, cHistory: [], cFeed: [], cRollNum: 0,
      seats: Array.from({ length: seatCount }, (v, i) => i === 0 ? { userId: user.id, name: user.name, bot: false } : null),
      phase: 'lobby', hands: null, bids: [null,null,null,null], books: [0,0,0,0],
      scores: [0,0], bags: [0,0], trick: [], lastTrick: null, turn: null,
      dealer: 0, spadesBroken: false, tricksPlayed: 0, lastHand: null, winnerTeam: null,
      message: 'Share the code with your friends, or fill empty seats with bots.'
    };
    db.tables[code] = table;
    notify('table', 'New ' + game + ' table ' + code + ' created by ' + user.name);
    save();
    return sendJson(res, 200, { table: tableView(table, user) });
  }
  if (req.method === 'POST' && url.pathname === '/api/tables/join') {
    const body = await readBody(req);
    const code = String(body.code || '').trim().toUpperCase();
    const table = db.tables[code];
    if (!table) return sendJson(res, 404, { error: 'No table with that code.' });
    let seat = table.seats.findIndex(s => s && s.userId === user.id);
    if (seat === -1) {
      if (table.phase !== 'lobby') return sendJson(res, 400, { error: 'That game already started.' });
      seat = table.seats.findIndex((s, i) => (!s || s.bot) && ((table.game || 'spades') !== 'moon' || i < 3));
      if (seat === -1) return sendJson(res, 400, { error: 'That table is full.' });
      table.seats[seat] = { userId: user.id, name: user.name, bot: false };
      save();
    }
    return sendJson(res, 200, { table: tableView(table, user) });
  }

  if (parts[0] === 'api' && parts[1] === 'tables' && parts[2]) {
    const table = db.tables[parts[2].toUpperCase()];
    if (!table) return sendJson(res, 404, { error: 'Table not found.' });
    const mySeat = table.seats.findIndex(s => s && s.userId === user.id);
    if (req.method === 'GET' && parts.length === 3) {
      if (mySeat === -1) return sendJson(res, 403, { error: 'Join the table first.' });
      scheduleBots(table);
      return sendJson(res, 200, { table: tableView(table, user) });
    }
    const action = parts[3];
    const body = await readBody(req);
    if (action === 'seat') {
      if (table.phase !== 'lobby') return sendJson(res, 400, { error: 'Game already started.' });
      const target = Number(body.seat);
      if (!(target >= 0 && target < table.seats.length)) return sendJson(res, 400, { error: 'Bad seat.' });
      if ((table.game || 'spades') === 'moon' && target > 2) return sendJson(res, 400, { error: 'Moon is 3 players. Seat 4 is not used.' });
      const occupant = table.seats[target];
      if (occupant && !occupant.bot && occupant.userId !== user.id) return sendJson(res, 400, { error: 'Seat taken.' });
      if (mySeat >= 0) table.seats[mySeat] = null;
      table.seats[target] = { userId: user.id, name: user.name, bot: false };
      save();
      return sendJson(res, 200, { table: tableView(table, user) });
    }
    if (action === 'bots') {
      if (table.hostId !== user.id) return sendJson(res, 403, { error: 'Only the host can do that.' });
      if (table.phase !== 'lobby') return sendJson(res, 400, { error: 'Game already started.' });
      if (body.fill) {
        let n = 0;
        const gname = table.game || 'spades';
        const seatLimit = gname === 'moon' ? 3 : table.seats.length;
        for (let i = 0; i < seatLimit; i++) if (!table.seats[i]) {
          const bn = BOT_NAMES[n % 4] + (n >= 4 ? ' ' + (Math.floor(n / 4) + 1) : '');
          n++;
          table.seats[i] = { userId: null, name: bn, bot: true };
        }
      } else {
        for (let i = 0; i < table.seats.length; i++) if (table.seats[i] && table.seats[i].bot) table.seats[i] = null;
      }
      save();
      return sendJson(res, 200, { table: tableView(table, user) });
    }
    if (action === 'start') {
      if (table.hostId !== user.id) return sendJson(res, 403, { error: 'Only the host can start.' });
      if (table.phase !== 'lobby') return sendJson(res, 400, { error: 'Already started.' });
      if ((table.game || 'spades') === 'tonk') {
        const seated = table.seats.map((s, i) => s ? i : -1).filter(i => i >= 0);
        if (seated.length < 2) return sendJson(res, 400, { error: 'Tonk needs at least 2 players. Add a friend or fill seats with bots.' });
        table.tActive = [0,1,2,3].map(i => !!table.seats[i]);
        table.tScores = [0,0,0,0]; table.tHandNum = 0;
        table.dealer = seated[crypto.randomInt(seated.length)];
        dealTonkHand(table);
        return sendJson(res, 200, { table: tableView(table, user) });
      }
      if ((table.game || 'spades') === 'knock') {
        if (table.seats.some(s => !s)) return sendJson(res, 400, { error: 'Knock needs 4 players. Fill empty seats with bots.' });
        table.kScores = [0,0,0,0]; table.kHandNum = 0; table.kWinner = null;
        table.dealer = crypto.randomInt(4);
        dealKnockHand(table);
        return sendJson(res, 200, { table: tableView(table, user) });
      }
      if ((table.game || 'spades') === 'moon') {
        if (table.seats.slice(0, 3).some(s => !s)) return sendJson(res, 400, { error: 'Moon needs 3 players. Fill empty seats with bots.' });
        table.mScores = [0,0,0,0]; table.mHandNum = 0; table.mWinner = null;
        table.dealer = crypto.randomInt(3);
        dealMoonHand(table);
        return sendJson(res, 200, { table: tableView(table, user) });
      }
      if ((table.game || 'spades') === 'holdem') {
        const seated = table.seats.filter(s => s).length;
        if (seated < 2) return sendJson(res, 400, { error: 'Holdem needs at least 2 players. Add friends or bots.' });
        table.hStacks = table.seats.map(() => 1000);
        table.hHandNum = 0;
        table.dealer = table.seats.findIndex(s => s);
        dealHoldemHand(table);
        return sendJson(res, 200, { table: tableView(table, user) });
      }
      if ((table.game || 'spades') === 'craps') {
        const seated = table.seats.filter(s => s).length;
        if (seated < 2) return sendJson(res, 400, { error: 'Craps needs at least 2 players. Add friends or bots.' });
        table.cStacks = table.seats.map(() => 1000);
        table.cBets = table.seats.map(() => []);
        table.cPoint = null; table.cDice = null; table.cHistory = []; table.cFeed = []; table.cRollNum = 0;
        table.cShooter = table.seats.findIndex(s => s);
        table.phase = 'craps';
        table.message = table.seats[table.cShooter].name + ' shoots first. Place your bets — play chips only, no cash value.';
        crapsFeed(table, 'New shooter: ' + table.seats[table.cShooter].name + '.');
        save();
        scheduleBots(table);
        return sendJson(res, 200, { table: tableView(table, user) });
      }
      if (table.seats.some(s => !s)) return sendJson(res, 400, { error: 'Fill all 4 seats first (friends or bots).' });
      table.scores = [0, 0]; table.bags = [0, 0]; table.dealer = crypto.randomInt(4); table.winnerTeam = null;
      startHand(table);
      return sendJson(res, 200, { table: tableView(table, user) });
    }
    if (action === 'bid') {
      if (table.phase !== 'bidding' || table.turn !== mySeat) return sendJson(res, 400, { error: 'Not your turn to bid.' });
      const bid = Number(body.bid);
      if (!(bid >= 0 && bid <= 13) || Math.floor(bid) !== bid) return sendJson(res, 400, { error: 'Bid 0 to 13.' });
      applyBid(table, mySeat, bid);
      return sendJson(res, 200, { table: tableView(table, user) });
    }
    if (action === 'play') {
      if (table.phase !== 'playing' || table.turn !== mySeat) return sendJson(res, 400, { error: 'Not your turn.' });
      const card = String(body.card || '');
      if (!legalCards(table, mySeat).includes(card)) return sendJson(res, 400, { error: 'That card is not legal right now. Follow suit if you can; spades cannot lead until broken.' });
      applyPlay(table, mySeat, card);
      return sendJson(res, 200, { table: tableView(table, user) });
    }
    if (action === 'next') {
      if (table.hostId !== user.id) return sendJson(res, 403, { error: 'Only the host can deal the next hand.' });
      if ((table.game || 'spades') === 'tonk') {
        if (table.phase !== 'tonkHandDone') return sendJson(res, 400, { error: 'Hand is not finished.' });
        table.dealer = tonkNextSeat(table, table.dealer);
        dealTonkHand(table);
        return sendJson(res, 200, { table: tableView(table, user) });
      }
      if ((table.game || 'spades') === 'knock') {
        if (table.phase === 'knockGameDone') { table.kScores = [0,0,0,0]; table.kHandNum = 0; table.kWinner = null; }
        else if (table.phase !== 'knockHandDone') return sendJson(res, 400, { error: 'Hand is not finished.' });
        table.dealer = (table.dealer + 1) % 4;
        dealKnockHand(table);
        return sendJson(res, 200, { table: tableView(table, user) });
      }
      if ((table.game || 'spades') === 'moon') {
        if (table.phase === 'moonGameDone') { table.mScores = [0,0,0,0]; table.mHandNum = 0; table.mWinner = null; }
        else if (table.phase !== 'moonHandDone') return sendJson(res, 400, { error: 'Hand is not finished.' });
        table.dealer = (table.dealer + 1) % 3;
        dealMoonHand(table);
        return sendJson(res, 200, { table: tableView(table, user) });
      }
      if ((table.game || 'spades') === 'holdem') {
        if (table.phase !== 'holdemHandDone') return sendJson(res, 400, { error: 'Hand is not finished.' });
        const nd = holdemNextActive(table, table.dealer);
        if (nd !== null) table.dealer = nd;
        dealHoldemHand(table);
        return sendJson(res, 200, { table: tableView(table, user) });
      }
      if (table.phase === 'handDone') {
        table.dealer = (table.dealer + 1) % 4;
        startHand(table);
      } else if (table.phase === 'gameDone') {
        table.scores = [0, 0]; table.bags = [0, 0]; table.winnerTeam = null;
        table.dealer = (table.dealer + 1) % 4;
        startHand(table);
      } else return sendJson(res, 400, { error: 'Hand is not finished.' });
      return sendJson(res, 200, { table: tableView(table, user) });
    }
    if (action === 'tdrop' || action === 'tdraw' || action === 'tmeld' || action === 'thit' || action === 'tdiscard') {
      if ((table.game || 'spades') !== 'tonk') return sendJson(res, 400, { error: 'Not a tonk table.' });
      if (table.phase !== 'tonk' || table.turn !== mySeat) return sendJson(res, 400, { error: 'Not your turn.' });
      if (action === 'tdrop') {
        if (table.tPhase !== 'draw') return sendJson(res, 400, { error: 'You can only drop at the start of your turn, before drawing.' });
        tonkDrop(table, mySeat);
        return sendJson(res, 200, { table: tableView(table, user) });
      }
      if (action === 'tdraw') {
        if (table.tPhase !== 'draw') return sendJson(res, 400, { error: 'You already drew.' });
        const from = body.from === 'discard' ? 'discard' : 'stock';
        if (from === 'discard' && !table.tDiscard.length) return sendJson(res, 400, { error: 'Discard pile is empty.' });
        tonkDraw(table, mySeat, from);
        return sendJson(res, 200, { table: tableView(table, user) });
      }
      if (table.tPhase !== 'play') return sendJson(res, 400, { error: 'Draw first.' });
      const cards = Array.isArray(body.cards) ? body.cards.map(String) : [];
      const hand = table.tHands[mySeat];
      if (action === 'tmeld') {
        if (!cards.every(c => hand.includes(c)) || !isValidMeld(cards)) {
          return sendJson(res, 400, { error: 'Not a valid meld. Meld 3+ of a kind, or a run of 3+ in the same suit.' });
        }
        table.tHands[mySeat] = hand.filter(c => !cards.includes(c));
        table.tMelds.push({ owner: mySeat, cards: cards.slice() });
        table.message = table.seats[mySeat].name + ' laid down a meld.';
        tonkAfterMeldOrHit(table, mySeat);
        return sendJson(res, 200, { table: tableView(table, user) });
      }
      if (action === 'thit') {
        const meld = table.tMelds[Number(body.meldIndex)];
        if (!meld) return sendJson(res, 400, { error: 'No such meld.' });
        if (!cards.length || !cards.every(c => hand.includes(c)) || !isValidMeld(meld.cards.concat(cards))) {
          return sendJson(res, 400, { error: 'Those cards do not hit that meld.' });
        }
        table.tHands[mySeat] = hand.filter(c => !cards.includes(c));
        meld.cards = meld.cards.concat(cards);
        table.message = table.seats[mySeat].name + ' hit a meld.';
        tonkAfterMeldOrHit(table, mySeat);
        return sendJson(res, 200, { table: tableView(table, user) });
      }
      // tdiscard
      const card = String(body.card || '');
      if (!hand.includes(card)) return sendJson(res, 400, { error: 'That card is not in your hand.' });
      tonkDiscard(table, mySeat, card);
      return sendJson(res, 200, { table: tableView(table, user) });
    }
    if (action === 'kfall' || action === 'kdraw' || action === 'kdiscard') {
      if ((table.game || 'spades') !== 'knock') return sendJson(res, 400, { error: 'Not a knock table.' });
      if (table.phase !== 'knock' || table.turn !== mySeat) return sendJson(res, 400, { error: 'Not your turn.' });
      if (action === 'kfall') {
        if (table.kPhase !== 'draw') return sendJson(res, 400, { error: 'You can only fall at the start of your turn, before drawing.' });
        knockFall(table, mySeat);
        return sendJson(res, 200, { table: tableView(table, user) });
      }
      if (action === 'kdraw') {
        if (table.kPhase !== 'draw') return sendJson(res, 400, { error: 'You already drew.' });
        const from = body.from === 'discard' ? 'discard' : 'stock';
        if (from === 'discard' && !table.kDiscard.length) return sendJson(res, 400, { error: 'Discard pile is empty.' });
        knockDraw(table, mySeat, from);
        return sendJson(res, 200, { table: tableView(table, user) });
      }
      if (table.kPhase !== 'play') return sendJson(res, 400, { error: 'Draw first.' });
      const tile = String(body.tile || '');
      if (!table.kHands[mySeat].includes(tile)) return sendJson(res, 400, { error: 'That tile is not in your rack.' });
      knockDiscard(table, mySeat, tile);
      return sendJson(res, 200, { table: tableView(table, user) });
    }
    if (action === 'mbid' || action === 'mdiscard' || action === 'mtrump' || action === 'mplay') {
      if ((table.game || 'spades') !== 'moon') return sendJson(res, 400, { error: 'Not a moon table.' });
      if (table.phase !== 'moon' || table.turn !== mySeat) return sendJson(res, 400, { error: 'Not your turn.' });
      if (action === 'mbid') {
        if (table.mPhase !== 'bidding') return sendJson(res, 400, { error: 'Bidding is over.' });
        const bid = Number(body.bid);
        if (![0, 4, 5, 6, 7, 21].includes(bid)) return sendJson(res, 400, { error: 'Bid pass, 4, 5, 6, 7, or 21 to Shoot the Moon.' });
        if (bid !== 0 && bid <= table.mHighBid) return sendJson(res, 400, { error: 'Your bid must beat ' + table.mHighBid + ', or pass.' });
        moonApplyBid(table, mySeat, bid);
        return sendJson(res, 200, { table: tableView(table, user) });
      }
      if (action === 'mdiscard') {
        if (table.mPhase !== 'widow') return sendJson(res, 400, { error: 'No widow to discard from.' });
        const tile = String(body.tile || '');
        if (!table.mHands[mySeat].includes(tile)) return sendJson(res, 400, { error: 'That tile is not in your rack.' });
        table.mHands[mySeat] = table.mHands[mySeat].filter(t => t !== tile);
        table.mPhase = 'trump';
        table.message = table.seats[mySeat].name + ' discarded. Name trump.';
        save();
        return sendJson(res, 200, { table: tableView(table, user) });
      }
      if (action === 'mtrump') {
        if (table.mPhase !== 'trump') return sendJson(res, 400, { error: 'Trump is already named.' });
        const trump = String(body.trump || '');
        if (!['0','1','2','3','4','5','6','doubles','follow'].includes(trump)) return sendJson(res, 400, { error: 'Pick trump: a number 0-6, Doubles, or Follow Me.' });
        table.mTrump = trump;
        table.mPhase = 'playing';
        table.turn = table.mBidder;
        table.message = 'Trump is ' + moonTrumpName(trump) + '. ' + table.seats[table.turn].name + ' leads.';
        save();
        scheduleBots(table);
        return sendJson(res, 200, { table: tableView(table, user) });
      }
      if (table.mPhase !== 'playing') return sendJson(res, 400, { error: 'Not time to play yet.' });
      const tile = String(body.tile || '');
      if (!moonLegal(table, mySeat).includes(tile)) return sendJson(res, 400, { error: 'Follow the suit led if you can.' });
      moonApplyPlay(table, mySeat, tile);
      return sendJson(res, 200, { table: tableView(table, user) });
    }
    if (action === 'haction' || action === 'hrefill' || action === 'hauto') {
      if ((table.game || 'spades') !== 'holdem') return sendJson(res, 400, { error: 'Not a holdem table.' });
      if (action === 'hauto') {
        if (table.hostId !== user.id) return sendJson(res, 403, { error: 'Only the host can set auto-deal.' });
        table.hAutoDeal = !!body.auto;
        save();
        return sendJson(res, 200, { table: tableView(table, user) });
      }
      if (action === 'hrefill') {
        if (table.phase === 'holdem') return sendJson(res, 400, { error: 'Refill between hands.' });
        if (mySeat < 0) return sendJson(res, 400, { error: 'Join the table first.' });
        if (table.hStacks[mySeat] > 0) return sendJson(res, 400, { error: 'Refill is for broke players. You still have chips.' });
        table.hStacks[mySeat] = 1000;
        holdemFeed(table, user.name + ' refilled to 1,000 play chips (free, no cash value).');
        save();
        return sendJson(res, 200, { table: tableView(table, user) });
      }
      if (table.phase !== 'holdem' || table.turn !== mySeat) return sendJson(res, 400, { error: 'Not your turn.' });
      const act = String(body.action || '');
      const toCall = table.hCurrentBet - table.hStreetBets[mySeat];
      if (act === 'check' && toCall > 0) return sendJson(res, 400, { error: 'You cannot check facing a bet of ' + toCall + '. Call, raise, or fold.' });
      if (act === 'raise') {
        const target = Number(body.amount);
        const maxTarget = table.hStreetBets[mySeat] + table.hStacks[mySeat];
        if (!(target > table.hCurrentBet) || target > maxTarget) return sendJson(res, 400, { error: 'Raise must be above ' + table.hCurrentBet + ' and no more than your stack.' });
        if (target < table.hCurrentBet + table.hMinRaise && target !== maxTarget) {
          return sendJson(res, 400, { error: 'Minimum raise is to ' + (table.hCurrentBet + table.hMinRaise) + ' (or go all-in).' });
        }
        holdemApplyAction(table, mySeat, 'raise', Math.floor(target));
        return sendJson(res, 200, { table: tableView(table, user) });
      }
      if (!['fold','check','call','allin'].includes(act)) return sendJson(res, 400, { error: 'Unknown action.' });
      holdemApplyAction(table, mySeat, act);
      return sendJson(res, 200, { table: tableView(table, user) });
    }
    if (action === 'cbet' || action === 'cclear' || action === 'croll' || action === 'crefill') {
      if ((table.game || 'spades') !== 'craps') return sendJson(res, 400, { error: 'Not a craps table.' });
      if (table.phase !== 'craps') return sendJson(res, 400, { error: 'Game has not started.' });
      if (mySeat < 0) return sendJson(res, 400, { error: 'Join the table first.' });
      if (action === 'crefill') {
        if (table.cStacks[mySeat] > 0 || table.cBets[mySeat].length) return sendJson(res, 400, { error: 'Refill is for broke players with no bets down.' });
        table.cStacks[mySeat] = 1000;
        crapsFeed(table, user.name + ' refilled to 1,000 play chips (free, no cash value).');
        save();
        return sendJson(res, 200, { table: tableView(table, user) });
      }
      if (action === 'croll') {
        if (table.cShooter !== mySeat) return sendJson(res, 400, { error: 'Only the shooter rolls.' });
        crapsBotBets(table);
        crapsRoll(table);
        return sendJson(res, 200, { table: tableView(table, user) });
      }
      if (action === 'cclear') {
        const kept = [];
        let refund = 0;
        for (const bet of table.cBets[mySeat]) {
          const clearable = ['field','any7','anycraps','hardway'].includes(bet.type) ||
            ((bet.type === 'pass' || bet.type === 'dontpass') && !table.cPoint);
          if (clearable) refund += bet.amount; else kept.push(bet);
        }
        table.cBets[mySeat] = kept;
        table.cStacks[mySeat] += refund;
        save();
        return sendJson(res, 200, { table: tableView(table, user) });
      }
      // cbet
      const type = String(body.type || '');
      const amount = Number(body.amount);
      const number = Number(body.number || 0);
      if (!['pass','dontpass','field','any7','anycraps','hardway'].includes(type)) return sendJson(res, 400, { error: 'Unknown bet.' });
      if (![10, 25, 50, 100].includes(amount)) return sendJson(res, 400, { error: 'Bet 10, 25, 50, or 100 play chips.' });
      if ((type === 'pass' || type === 'dontpass') && table.cPoint) return sendJson(res, 400, { error: 'Pass / Dont Pass bets go down on the come-out roll only.' });
      if (type === 'hardway' && ![4, 6, 8, 10].includes(number)) return sendJson(res, 400, { error: 'Hardway number must be 4, 6, 8, or 10.' });
      if (table.cStacks[mySeat] < amount) return sendJson(res, 400, { error: 'Not enough play chips.' });
      table.cStacks[mySeat] -= amount;
      const existing = table.cBets[mySeat].find(b => b.type === type && (type !== 'hardway' || b.number === number));
      if (existing) existing.amount += amount;
      else table.cBets[mySeat].push(type === 'hardway' ? { type: type, amount: amount, number: number } : { type: type, amount: amount });
      save();
      scheduleBots(table);
      return sendJson(res, 200, { table: tableView(table, user) });
    }
    if (action === 'leave') {
      if (table.phase === 'lobby' && mySeat >= 0) { table.seats[mySeat] = null; save(); }
      return sendJson(res, 200, { ok: true });
    }
  }
  return sendJson(res, 404, { error: 'Not found.' });
});

// Resume bot turns after a restart
for (const t of Object.values(db.tables)) scheduleBots(t);

server.listen(PORT, () => console.log('Spades listening on ' + PORT + ', data at ' + DATA_FILE));

// ---------- client page (no backslashes, no backticks, no dollar-brace in here) ----------
const PAGE = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<title>Sugar Shack</title>
<style>
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: Georgia, serif; background: #0b3d24; color: #f5efdd; min-height: 100vh; }
.wrap { max-width: 560px; margin: 0 auto; padding: 14px 12px 30px; }
h1 { text-align: center; font-size: 40px; letter-spacing: 3px; color: #fff0f6; font-family: Georgia, 'Times New Roman', serif; text-shadow: 0 0 5px #ff5da2, 0 0 12px #ff2e88, 0 0 24px #ff2e88, 0 0 42px #d6006d, 0 0 70px #d6006d; animation: neonFlicker 4s infinite; }
@keyframes neonFlicker { 0%,100% { opacity: 1; } 92% { opacity: 1; } 93% { opacity: .55; } 94% { opacity: 1; } 96% { opacity: .75; } 97% { opacity: 1; } }
.neon-sub { text-align: center; color: #e6fbff; letter-spacing: 2px; text-shadow: 0 0 5px #35e0ff, 0 0 14px #00b7eb, 0 0 28px #0086c9; }
.sub { text-align: center; color: #cfe3d2; margin: 4px 0 16px; font-size: 14px; }
.card-box { background: #10522f; border: 2px solid #e8c766; border-radius: 14px; padding: 16px; margin-bottom: 14px; }
input { width: 100%; padding: 13px; margin: 6px 0; border-radius: 9px; border: 1px solid #9db8a4; font-size: 17px; }
button { background: #e8c766; color: #14301f; border: none; border-radius: 10px; padding: 13px 18px; font-size: 17px; font-weight: bold; cursor: pointer; width: 100%; margin: 6px 0; font-family: Georgia, serif; }
button.secondary { background: #1a6b40; color: #f5efdd; border: 1px solid #e8c766; }
button:disabled { opacity: 0.45; }
.err { color: #ffb3a7; text-align: center; min-height: 20px; margin: 6px 0; }
.code { font-size: 38px; letter-spacing: 6px; text-align: center; color: #e8c766; font-weight: bold; }
.scorebar { display: flex; gap: 8px; margin-bottom: 10px; }
.scorebar div { flex: 1; background: #10522f; border: 1px solid #e8c766; border-radius: 10px; padding: 8px; text-align: center; font-size: 14px; }
.scorebar b { font-size: 22px; display: block; color: #e8c766; }
.msg { text-align: center; font-size: 17px; margin: 10px 0; min-height: 24px; }
.table-area { position: relative; background: radial-gradient(ellipse at center, #177245 0%, #0e4d2c 70%); border: 3px solid #6b4423; border-radius: 46%; height: 330px; margin: 8px 0 14px; }
.seat { position: absolute; text-align: center; font-size: 13px; width: 110px; margin-left: -55px; }
.seat .nm { background: rgba(0,0,0,0.45); border-radius: 8px; padding: 3px 6px; display: inline-block; }
.seat.turn .nm { background: #e8c766; color: #14301f; font-weight: bold; }
.seat .info { color: #ffe9a8; font-size: 12px; margin-top: 2px; text-shadow: 0 1px 2px #000; }
.seat-top { top: 8px; left: 50%; }
.seat-bottom { bottom: 8px; left: 50%; }
.seat-left { top: 44%; left: 62px; }
.seat-right { top: 44%; left: calc(100% - 62px); }
.trick-card { position: absolute; width: 52px; height: 74px; margin-left: -26px; margin-top: -37px; }
.playing-card { background: #fffdf5; color: #111; border-radius: 7px; border: 1px solid #999; box-shadow: 0 2px 5px rgba(0,0,0,0.5); display: flex; flex-direction: column; align-items: center; justify-content: center; font-weight: bold; }
.playing-card.red { color: #c0392b; }
.playing-card .r { font-size: 20px; line-height: 1; }
.playing-card .s { font-size: 22px; line-height: 1; }
.playing-card .joker-lbl { font-size: 11px; line-height: 1.15; letter-spacing: 0.5px; text-align: center; color: #7a1f1f; }
.playing-card.joker-card { background: #fff3d6; border: 2px solid #c0392b; }
.hand { display: flex; justify-content: center; padding: 6px 2px 2px; }
.hand button.playing-card { width: 12vw; max-width: 52px; height: 78px; margin: 0 -2.5vw; padding: 0; flex: none; position: relative; }
@media (min-width: 560px) { .hand button.playing-card { margin: 0 -9px; } }
.hand button.playing-card.legal { transform: translateY(-10px); border: 2px solid #e8c766; }
.hand button.playing-card.illegal { filter: grayscale(0.7) brightness(0.75); }
.bidrow { display: flex; flex-wrap: wrap; gap: 7px; justify-content: center; }
.bidrow button { width: 52px; height: 52px; padding: 0; font-size: 19px; }
.hidden { display: none; }
.small { font-size: 13px; color: #cfe3d2; text-align: center; }
.lobby-seat { display: flex; justify-content: space-between; align-items: center; background: rgba(0,0,0,0.25); border-radius: 9px; padding: 10px 12px; margin: 6px 0; }
.lobby-seat button { width: auto; padding: 8px 14px; margin: 0; font-size: 15px; }
.piles { display: flex; gap: 14px; justify-content: center; align-items: flex-start; margin: 10px 0; }
.pile { width: 130px; height: 110px; background: #7a1f1f; color: #f5efdd; border: 2px solid #e8c766; font-size: 16px; }
.pile-wrap { text-align: center; }
.pile-card { width: 72px; height: 104px; padding: 0; }
.mini-card { display: inline-flex; width: 38px; height: 54px; margin: 2px; vertical-align: middle; }
.mini-card .r { font-size: 15px; }
.mini-card .s { font-size: 16px; }
.meld-row { margin: 8px 0; }
.hit-btn { width: auto; padding: 8px 12px; font-size: 14px; }
.drop-btn { background: #c0392b; color: #fff; font-size: 19px; }
.hand button.playing-card.selected { transform: translateY(-14px); border: 3px solid #c0392b; }
.rack { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; margin: 8px 0; }
.domino { width: 56px; height: 104px; background: #fffdf5; border: 2px solid #999; border-radius: 9px; padding: 4px 0; display: flex; flex-direction: column; align-items: center; justify-content: space-between; margin: 0; }
.domino.selected { border: 3px solid #c0392b; transform: translateY(-8px); }
.dom-half { display: grid; grid-template-columns: repeat(3, 12px); grid-template-rows: repeat(3, 12px); gap: 1px; }
.pip { width: 11px; height: 11px; border-radius: 50%; }
.pip.on { background: #111; }
.dom-line { width: 80%; height: 2px; background: #999; }
.pile-domino { height: 104px; }
.domino.illegal-tile { filter: grayscale(0.7) brightness(0.75); }
.trick-tile { display: inline-flex; flex-direction: column; align-items: center; gap: 4px; }
.poker-table { position: relative; background: radial-gradient(ellipse at center, #177245 0%, #0e4d2c 70%); border: 3px solid #6b4423; border-radius: 46%; height: 380px; margin: 8px 0 14px; }
.poker-seat { position: absolute; text-align: center; font-size: 12px; width: 104px; margin-left: -52px; margin-top: -20px; }
.poker-seat .nm { background: rgba(0,0,0,0.5); border-radius: 8px; padding: 3px 6px; display: inline-block; }
.poker-seat.turn .nm { background: #e8c766; color: #14301f; font-weight: bold; }
.poker-seat .info { color: #ffe9a8; font-size: 11px; text-shadow: 0 1px 2px #000; }
.community { position: absolute; left: 50%; top: 50%; transform: translate(-50%,-50%); text-align: center; width: 90%; }
.pot { color: #e8c766; font-weight: bold; font-size: 18px; margin-top: 6px; text-shadow: 0 1px 2px #000; }
.big-card { width: 56px; height: 80px; }
.action-row { display: flex; gap: 8px; }
.action-row button { flex: 1; }
input[type=range] { padding: 0; }
.dice-row { display: flex; gap: 16px; justify-content: center; align-items: center; margin: 12px 0; }
.big-die { display: grid; grid-template-columns: repeat(3, 22px); grid-template-rows: repeat(3, 22px); gap: 3px; background: #fffdf5; border: 2px solid #999; border-radius: 14px; padding: 10px; }
.big-pip { width: 20px; height: 20px; }
.point-marker { text-align: center; font-size: 20px; font-weight: bold; color: #e8c766; margin: 8px 0; }
.bet-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.bet-spot { height: auto; min-height: 64px; }
.bet-spot.selected-bet { background: #e8c766; color: #14301f; }
.chip-btn { border-radius: 50%; height: 64px; }
</style></head><body>
<div class="wrap">
<h1>&#9824; SUGAR SHACK &#9824;</h1>
<div class="sub neon-sub">Spades - Tonk - Knock - Moon - Hold'em - Craps</div>
<div class="err" id="err"></div>

<div id="authView" class="hidden">
  <div class="card-box">
    <input id="nameIn" placeholder="Your name (for new accounts)">
    <input id="emailIn" type="email" placeholder="Email" autocomplete="email">
    <input id="passIn" type="password" placeholder="Password" autocomplete="current-password">
    <button id="loginBtn">Log in</button>
    <button id="signupBtn" class="secondary">Create account</button>
    <button id="houseBtnAuth" class="secondary">House View</button>
  </div>
</div>

<div id="homeView" class="hidden">
  <div class="card-box">
    <div class="msg" id="helloMsg"></div>
    <div id="hostPassCard" class="card-box hidden">
      <div class="msg">Host Pass - $9.99 one time, lifetime. Host unlimited tables, all six games. Friends join free.</div>
      <div class="small">Joining a table is always free. Creating your own tables takes the Host Pass. Use the same email at checkout as your Sugar Shack account so your pass turns on by itself. Play chips only - no real gambling, no cash prizes, no payouts. The pass buys hosting access, nothing else.</div>
      <button id="buyHostPassBtn" disabled>Host Pass checkout opening soon - ask the house</button>
    </div>
    <div id="createBox" class="hidden">
    <button id="createBtn">Create a Spades table</button>
    <button id="createTonkBtn" class="secondary">Create a Tonk table</button>
    <button id="createKnockBtn" class="secondary">Create a Knock table (dominoes)</button>
    <button id="createMoonBtn" class="secondary">Create a Moon table (3-player dominoes)</button>
    <button id="createHoldemBtn" class="secondary">Create a Hold'em table (play chips)</button>
    <button id="createCrapsBtn" class="secondary">Create a Street Craps table (play chips)</button>
    </div>
    <input id="joinCodeIn" placeholder="Join code (example: K7QX2)" style="text-transform:uppercase">
    <button id="joinBtn" class="secondary">Join table</button>
    <div id="myTables"></div>
    <button id="houseBtn" class="secondary">House View</button>
    <button id="logoutBtn" class="secondary">Log out</button>
  </div>
  <div class="small">Spades: Big Joker highest trump, Little Joker second (both above Ace of spades; 2 of clubs and 2 of diamonds are out). Jokers count as spades. Follow suit, spades cannot lead until broken, nil is +100/-100, 10 bags = -100, first team to 500.<br>Tonk: 5 cards each. Draw, meld 3+ of a kind or runs, hit melds, discard. Dealt 49/50 is TONK and pays double. Drop at the start of your turn with the strictly lowest count to win; caught droppers pay double. Losers pay their hand count.<br>Knock: dominoes, 6 tiles each, draw then discard, FALL with the lowest count (-3), caught is +6. Automatics on the deal pay double. Negative wins: first to -15.<br>Moon: 3 players, bid 4-7 or Shoot the Moon, name trump, first to 21.<br>Hold'em and Craps are PLAY CHIPS ONLY — no cash value, no buy-ins, no payments.</div>
</div>

<div id="houseView" class="hidden">
  <div id="houseLoginBox" class="card-box hidden">
    <div class="msg">Sugar Shack — House View</div>
    <div class="small" id="houseSetupNote"></div>
    <input id="houseCodeIn" type="password" placeholder="House code">
    <button id="houseLoginBtn">Open House View</button>
    <button id="houseBackBtn" class="secondary">Back</button>
  </div>
  <div id="houseDataBox" class="hidden"></div>
</div>

<div id="tableView" class="hidden">
  <div class="scorebar">
    <div><span id="scoreLbl0">Team 1</span><b id="score0">0</b><span id="bags0"></span></div>
    <div>Table <span id="tableCode"></span><b id="phaseLbl"></b><span id="trickLbl"></span></div>
    <div><span id="scoreLbl1">Team 2</span><b id="score1">0</b><span id="bags1"></span></div>
  </div>
  <div id="lobbyBox" class="card-box hidden">
    <div class="small">Friends join with this code, or open this page and enter it:</div>
    <div class="code" id="bigCode"></div>
    <div id="lobbySeats"></div>
    <div class="small">Spades: partners sit across (1+3 vs 2+4). Tonk: 2-4 players, every player for themselves. Tap Sit here to move.</div>
    <button id="botsBtn" class="secondary">Fill empty seats with bots</button>
    <button id="startBtn">Start game</button>
    <button id="leaveBtn" class="secondary">Leave table</button>
  </div>
  <div id="tonkBox" class="hidden"></div>
  <div id="knockBox" class="hidden"></div>
  <div id="moonBox" class="hidden"></div>
  <div id="holdemBox" class="hidden"></div>
  <div id="crapsBox" class="hidden"></div>
  <div id="gameBox" class="hidden">
    <div class="table-area" id="tableArea"></div>
    <div class="msg" id="gameMsg"></div>
    <div id="bidBox" class="hidden">
      <div class="msg">Your bid (0 = nil)</div>
      <div class="bidrow" id="bidRow"></div>
    </div>
    <div class="hand" id="handRow"></div>
    <div id="handResult"></div>
    <button id="nextBtn" class="hidden">Deal next hand</button>
    <button id="backBtn" class="secondary">Back to home</button>
  </div>
</div>
</div>
<script>
var me = null;
var checkoutUrl = null;
var currentCode = null;
var pollTimer = null;
var SUIT_SYMBOL = { S: '♠', H: '♥', D: '♦', C: '♣' };
function el(id) { return document.getElementById(id); }
function showErr(t) { el('err').textContent = t || ''; }
function api(method, path, body) {
  return fetch(path, { method: method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    .then(function(r) { return r.json().then(function(j) { if (!r.ok) throw new Error(j.error || 'Something went wrong.'); return j; }); });
}
function show(view) {
  ['authView','homeView','tableView','houseView'].forEach(function(v) { el(v).classList.toggle('hidden', v !== view); });
}
function cardHtml(card, extraClass) {
  if (card === 'BJS') return '<span class="joker-lbl">BIG<br>JOKER</span><span class="s">♠</span>';
  if (card === 'LJS') return '<span class="joker-lbl">LITTLE<br>JOKER</span><span class="s">♠</span>';
  var suit = card.slice(-1);
  var rank = card.slice(0, -1);
  return '<span class="r">' + rank + '</span><span class="s">' + SUIT_SYMBOL[suit] + '</span>';
}
function jokerCls(card) { return (card === 'BJS' || card === 'LJS') ? ' joker-card' : ''; }
function refreshMe() {
  return api('GET', '/api/me').then(function(j) {
    me = j.user;
    checkoutUrl = j.checkoutUrl || null;
    el('helloMsg').textContent = 'Hey, ' + me.name + '.';
    el('hostPassCard').classList.toggle('hidden', !!me.hostPass);
    el('createBox').classList.toggle('hidden', !me.hostPass);
    var buyBtn = el('buyHostPassBtn');
    if (checkoutUrl) {
      buyBtn.disabled = false;
      buyBtn.textContent = 'Buy Host Pass - $9.99 one time';
    } else {
      buyBtn.disabled = true;
      buyBtn.textContent = 'Host Pass checkout opening soon - ask the house';
    }
    var html = '';
    j.tables.forEach(function(t) {
      html += '<button class="secondary" data-table="' + t.code + '">Back to ' + (t.game === 'tonk' ? 'Tonk' : (t.game === 'knock' ? 'Knock' : (t.game === 'moon' ? 'Moon' : (t.game === 'holdem' ? 'Holdem' : (t.game === 'craps' ? 'Craps' : 'Spades'))))) + ' table ' + t.code + ' (' + t.phase + ')</button>';
    });
    el('myTables').innerHTML = html;
    Array.prototype.forEach.call(el('myTables').querySelectorAll('button'), function(b) {
      b.onclick = function() { openTable(b.getAttribute('data-table')); };
    });
    show('homeView');
  }).catch(function() { show('authView'); });
}
function openTable(code) {
  currentCode = code;
  show('tableView');
  poll();
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(poll, 1000);
}
function closeTable() {
  currentCode = null;
  if (pollTimer) clearInterval(pollTimer);
  refreshMe();
}
function poll() {
  if (!currentCode) return;
  api('GET', '/api/tables/' + currentCode).then(function(j) { render(j.table); })
    .catch(function(e) { showErr(e.message); });
}
function seatLabel(t, i) {
  var s = t.seats[i];
  if (s.empty) return 'Empty seat';
  return s.name + (i === t.mySeat ? ' (you)' : '');
}
function render(t) {
  showErr('');
  el('tableCode').textContent = t.code;
  el('score0').textContent = t.scores[0];
  el('score1').textContent = t.scores[1];
  el('bags0').textContent = t.bags[0] + ' bags';
  el('bags1').textContent = t.bags[1] + ' bags';
  var phaseNames = { lobby: 'Lobby', bidding: 'Bidding', playing: 'Playing', handDone: 'Hand done', gameDone: 'Game over' };
  el('phaseLbl').textContent = phaseNames[t.phase] || t.phase;
  el('trickLbl').textContent = t.phase === 'playing' ? ('Book ' + (t.tricksPlayed + 1) + ' of 13') : '';
  el('lobbyBox').classList.toggle('hidden', t.phase !== 'lobby');
  el('gameBox').classList.toggle('hidden', t.phase === 'lobby' || t.game !== 'spades');
  el('tonkBox').classList.toggle('hidden', t.phase === 'lobby' || t.game !== 'tonk');
  el('knockBox').classList.toggle('hidden', t.phase === 'lobby' || t.game !== 'knock');
  el('moonBox').classList.toggle('hidden', t.phase === 'lobby' || t.game !== 'moon');
  el('holdemBox').classList.toggle('hidden', t.phase === 'lobby' || t.game !== 'holdem');
  el('crapsBox').classList.toggle('hidden', t.phase === 'lobby' || t.game !== 'craps');
  if (t.phase === 'lobby') {
    el('bigCode').textContent = t.code;
    var html = '';
    for (var i = 0; i < t.seats.length; i++) {
      var seatName = (t.game === 'moon' && i === 3) ? 'Not used in Moon' : seatLabel(t, i);
      html += '<div class="lobby-seat"><span>Seat ' + (i + 1) + ' — ' + seatName + '</span>';
      if (i !== t.mySeat && (t.seats[i].empty || t.seats[i].bot) && !(t.game === 'moon' && i === 3)) html += '<button data-seat="' + i + '">Sit here</button>';
      html += '</div>';
    }
    el('lobbySeats').innerHTML = html;
    Array.prototype.forEach.call(el('lobbySeats').querySelectorAll('button'), function(b) {
      b.onclick = function() {
        api('POST', '/api/tables/' + t.code + '/seat', { seat: Number(b.getAttribute('data-seat')) })
          .then(function(j) { render(j.table); }).catch(function(e) { showErr(e.message); });
      };
    });
    el('botsBtn').style.display = t.isHost ? '' : 'none';
    el('startBtn').style.display = t.isHost ? '' : 'none';
    var seatedCount = t.seats.filter(function(s) { return !s.empty; }).length;
    if (t.game === 'holdem' || t.game === 'craps') {
      el('startBtn').disabled = seatedCount < 2;
      el('startBtn').textContent = seatedCount < 2
        ? 'Needs 2+ players (add bots)'
        : 'Start ' + (t.game === 'holdem' ? 'Holdem' : 'Craps') + ' (' + seatedCount + ' players, play chips)';
    } else if (t.game === 'moon') {
      var moonSeated = t.seats.slice(0, 3).filter(function(x) { return !x.empty; }).length;
      el('startBtn').disabled = moonSeated < 3;
      el('startBtn').textContent = moonSeated < 3 ? 'Moon needs 3 players (add bots)' : 'Start Moon';
    } else if (t.game === 'knock') {
      el('startBtn').disabled = seatedCount < 4;
      el('startBtn').textContent = seatedCount < 4 ? 'Knock needs 4 players (add bots)' : 'Start Knock';
    } else if (t.game === 'tonk') {
      el('startBtn').disabled = seatedCount < 2;
      el('startBtn').textContent = seatedCount < 2 ? 'Tonk needs 2+ players (add bots)' : 'Start Tonk (' + seatedCount + ' players)';
    } else {
      var full = seatedCount === 4;
      el('startBtn').disabled = !full;
      el('startBtn').textContent = full ? 'Start game' : 'Waiting for 4 players (or add bots)';
    }
    return;
  }
  if (t.game === 'tonk') { renderTonk(t); return; }
  if (t.game === 'knock') { renderKnock(t); return; }
  if (t.game === 'moon') { renderMoon(t); return; }
  if (t.game === 'holdem') { renderHoldem(t); return; }
  if (t.game === 'craps') { renderCraps(t); return; }
  // seats around the table, me at bottom
  var pos = ['seat-bottom', 'seat-left', 'seat-top', 'seat-right'];
  var area = '';
  for (var k = 0; k < 4; k++) {
    var seatIdx = (t.mySeat + k) % 4;
    var info = '';
    if (t.bids[seatIdx] !== null && t.bids[seatIdx] !== undefined) info = 'Bid ' + (t.bids[seatIdx] === 0 ? 'NIL' : t.bids[seatIdx]) + ' · Books ' + t.books[seatIdx];
    else info = t.handCounts[seatIdx] + ' cards';
    area += '<div class="seat ' + pos[k] + (t.turn === seatIdx ? ' turn' : '') + '"><span class="nm">' + seatLabel(t, seatIdx) + '</span><div class="info">' + info + '</div></div>';
  }
  var trickPos = ['left:50%;top:68%', 'left:34%;top:50%', 'left:50%;top:32%', 'left:66%;top:50%'];
  var trickToShow = t.trick.length ? t.trick : (t.lastTrick && t.phase === 'playing' ? [] : []);
  trickToShow.forEach(function(p) {
    var rel = (p.seat - t.mySeat + 4) % 4;
    var suit = p.card.slice(-1);
    var red = (suit === 'H' || suit === 'D') ? ' red' : '';
    area += '<div class="trick-card playing-card' + red + jokerCls(p.card) + '" style="' + trickPos[rel] + '">' + cardHtml(p.card) + '</div>';
  });
  el('tableArea').innerHTML = area;
  var msg = t.message || '';
  if (t.turn === t.mySeat && t.phase === 'playing') msg = 'Your turn — tap a card.';
  if (t.turn === t.mySeat && t.phase === 'bidding') msg = 'Your bid.';
  el('gameMsg').textContent = msg;
  // bidding
  var myBidTurn = t.phase === 'bidding' && t.turn === t.mySeat;
  el('bidBox').classList.toggle('hidden', !myBidTurn);
  if (myBidTurn && !el('bidRow').children.length) {
    var bh = '';
    for (var b = 0; b <= 13; b++) bh += '<button data-bid="' + b + '">' + (b === 0 ? 'NIL' : b) + '</button>';
    el('bidRow').innerHTML = bh;
    Array.prototype.forEach.call(el('bidRow').querySelectorAll('button'), function(btn) {
      btn.onclick = function() {
        api('POST', '/api/tables/' + t.code + '/bid', { bid: Number(btn.getAttribute('data-bid')) })
          .then(function(j) { el('bidRow').innerHTML = ''; render(j.table); }).catch(function(e) { showErr(e.message); });
      };
    });
  }
  if (!myBidTurn) el('bidRow').innerHTML = '';
  // hand
  var hh = '';
  t.hand.forEach(function(card) {
    var suit = card.slice(-1);
    var red = (suit === 'H' || suit === 'D') ? ' red' : '';
    var legal = t.legal.indexOf(card) !== -1;
    var cls = 'playing-card' + red + jokerCls(card) + (t.phase === 'playing' && t.turn === t.mySeat ? (legal ? ' legal' : ' illegal') : '');
    hh += '<button class="' + cls + '" data-card="' + card + '">' + cardHtml(card) + '</button>';
  });
  el('handRow').innerHTML = hh;
  Array.prototype.forEach.call(el('handRow').querySelectorAll('button'), function(btn) {
    btn.onclick = function() {
      api('POST', '/api/tables/' + t.code + '/play', { card: btn.getAttribute('data-card') })
        .then(function(j) { render(j.table); }).catch(function(e) { showErr(e.message); });
    };
  });
  // result + next
  var rh = '';
  if ((t.phase === 'handDone' || t.phase === 'gameDone') && t.lastHand) {
    rh = '<div class="card-box">';
    t.lastHand.forEach(function(d) {
      rh += '<div>Team ' + (d.team + 1) + ': bid ' + d.bid + ', took ' + d.books + ' — ' +
        (d.made === null ? '' : (d.made ? 'made it' : 'SET')) +
        (d.nilPoints ? ', nil ' + (d.nilPoints > 0 ? '+' : '') + d.nilPoints : '') +
        (d.bagPenalty ? ', bags -' + d.bagPenalty : '') +
        ' = ' + (d.points >= 0 ? '+' : '') + d.points + ' (total ' + d.total + ')</div>';
    });
    rh += '</div>';
  }
  el('handResult').innerHTML = rh;
  var showNext = (t.phase === 'handDone' || t.phase === 'gameDone') && t.isHost;
  el('nextBtn').classList.toggle('hidden', !showNext);
  el('nextBtn').textContent = t.phase === 'gameDone' ? 'Rematch — new game' : 'Deal next hand';
}
var selectedCards = [];
function tonkAction(action, body) {
  api('POST', '/api/tables/' + currentCode + '/' + action, body || {})
    .then(function(j) { selectedCards = []; render(j.table); })
    .catch(function(e) { showErr(e.message); });
}
function miniCard(card) {
  var suit = card.slice(-1);
  var red = (suit === 'H' || suit === 'D') ? ' red' : '';
  return '<span class="mini-card playing-card' + red + '">' + cardHtml(card) + '</span>';
}
function renderTonk(t) {
  var tk = t.tonk;
  el('scoreLbl0').textContent = 'Tonk scores'; el('scoreLbl1').textContent = 'Tonk scores'; el('score0').textContent = tk.scores[0] + ' / ' + tk.scores[2];
  el('score1').textContent = tk.scores[1] + ' / ' + tk.scores[3];
  el('bags0').textContent = 'seats 1 / 3';
  el('bags1').textContent = 'seats 2 / 4';
  el('phaseLbl').textContent = t.phase === 'tonkHandDone' ? 'Hand done' : 'Tonk hand ' + tk.handNum;
  el('trickLbl').textContent = 'Stock: ' + tk.stockCount;
  // prune selection to cards still in hand
  selectedCards = selectedCards.filter(function(c) { return tk.hand.indexOf(c) !== -1; });
  var myTurn = t.phase === 'tonk' && t.turn === t.mySeat;
  var html = '';
  // players + scores
  html += '<div class="card-box">';
  for (var i = 0; i < 4; i++) {
    if (!tk.active[i]) continue;
    var line = seatLabel(t, i) + ' — score ' + tk.scores[i] + ' · ' + tk.handCounts[i] + ' cards';
    if (t.turn === i && t.phase === 'tonk') line += ' · TURN';
    html += '<div class="lobby-seat"><span>' + line + '</span></div>';
  }
  html += '</div>';
  html += '<div class="msg">' + (t.message || '') + '</div>';
  if (t.phase === 'tonk') {
    // piles
    html += '<div class="piles">';
    html += '<button id="stockBtn" class="pile"' + (myTurn && tk.tPhase === 'draw' ? '' : ' disabled') + '>STOCK<br>' + tk.stockCount + ' cards<br><span class="small">tap to draw</span></button>';
    html += '<div class="pile-wrap"><div class="small">Discard pile</div>';
    if (tk.discardTop) html += '<button id="discardBtn" class="pile-card playing-card' + ((tk.discardTop.slice(-1) === 'H' || tk.discardTop.slice(-1) === 'D') ? ' red' : '') + '"' + (myTurn && tk.tPhase === 'draw' ? '' : ' disabled') + '>' + cardHtml(tk.discardTop) + '</button>';
    else html += '<div class="small">empty</div>';
    html += '<div class="small">tap to take it</div></div></div>';
    if (myTurn && tk.tPhase === 'draw') {
      html += '<button id="dropBtn" class="drop-btn">DROP / KNOCK — my count is ' + tk.myCount + '</button>';
      html += '<div class="small">Drop only wins if your count is strictly the lowest. Ties or higher and you are caught: you pay double.</div>';
    }
  }
  // melds on table
  if (tk.melds.length) {
    html += '<div class="card-box"><div class="msg">Melds on the table</div>';
    tk.melds.forEach(function(m, idx) {
      html += '<div class="meld-row"><span>' + seatLabel(t, m.owner) + ':</span> ';
      m.cards.forEach(function(c) { html += miniCard(c); });
      if (myTurn && tk.tPhase === 'play') html += ' <button class="hit-btn" data-meld="' + idx + '">Hit with selected</button>';
      html += '</div>';
    });
    html += '</div>';
  }
  // my hand
  if (t.phase === 'tonk') {
    html += '<div class="msg">Your hand — count ' + tk.myCount + (myTurn ? (tk.tPhase === 'draw' ? ' · draw or drop' : ' · tap cards to select, meld/hit, then discard one') : '') + '</div>';
    html += '<div class="hand" id="tonkHand">';
    tk.hand.forEach(function(card) {
      var suit = card.slice(-1);
      var red = (suit === 'H' || suit === 'D') ? ' red' : '';
      var sel = selectedCards.indexOf(card) !== -1 ? ' selected' : '';
      html += '<button class="playing-card' + red + sel + '" data-card="' + card + '">' + cardHtml(card) + '</button>';
    });
    html += '</div>';
    if (myTurn && tk.tPhase === 'play') {
      html += '<button id="meldBtn">Lay down meld (selected 3+)</button>';
      html += '<button id="discardSelBtn" class="secondary">Discard selected card</button>';
    }
  }
  // hand result
  if (t.phase === 'tonkHandDone' && tk.lastHand) {
    var lh = tk.lastHand;
    html += '<div class="card-box"><div class="msg">Hand result</div>';
    for (var s2 = 0; s2 < 4; s2++) {
      if (!tk.active[s2]) continue;
      var cardsTxt = tk.revealHands ? tk.revealHands[s2].join(' ') : '';
      html += '<div>' + seatLabel(t, s2) + ': count ' + lh.counts[s2] + ' (' + cardsTxt + ') — ' +
        (lh.delta[s2] >= 0 ? '+' : '') + lh.delta[s2] + ' · total ' + lh.scores[s2] + '</div>';
    }
    html += '<div class="small">Losers pay their hand count to the winner. Tonk on the deal (49/50) pays double. Caught dropper pays double.</div></div>';
    if (t.isHost) html += '<button id="tonkNextBtn">Deal next hand</button>';
    else html += '<div class="small">Waiting for the host to deal the next hand.</div>';
  }
  html += '<button id="tonkBackBtn" class="secondary">Back to home</button>';
  el('tonkBox').innerHTML = html;
  // wire up
  var stockBtn = el('stockBtn');
  if (stockBtn) stockBtn.onclick = function() { tonkAction('tdraw', { from: 'stock' }); };
  var discardBtn = el('discardBtn');
  if (discardBtn) discardBtn.onclick = function() { tonkAction('tdraw', { from: 'discard' }); };
  var dropBtn = el('dropBtn');
  if (dropBtn) dropBtn.onclick = function() { tonkAction('tdrop'); };
  var meldBtn = el('meldBtn');
  if (meldBtn) meldBtn.onclick = function() {
    if (selectedCards.length < 3) { showErr('Select 3 or more cards for a meld.'); return; }
    tonkAction('tmeld', { cards: selectedCards.slice() });
  };
  var discardSelBtn = el('discardSelBtn');
  if (discardSelBtn) discardSelBtn.onclick = function() {
    if (selectedCards.length !== 1) { showErr('Select exactly one card to discard.'); return; }
    tonkAction('tdiscard', { card: selectedCards[0] });
  };
  var tonkNextBtn = el('tonkNextBtn');
  if (tonkNextBtn) tonkNextBtn.onclick = function() { tonkAction('next'); };
  el('tonkBackBtn').onclick = closeTable;
  Array.prototype.forEach.call(el('tonkBox').querySelectorAll('.hit-btn'), function(b) {
    b.onclick = function() {
      if (!selectedCards.length) { showErr('Select the card(s) to hit with first.'); return; }
      tonkAction('thit', { meldIndex: Number(b.getAttribute('data-meld')), cards: selectedCards.slice() });
    };
  });
  var handEl = el('tonkHand');
  if (handEl) {
    Array.prototype.forEach.call(handEl.querySelectorAll('button'), function(btn) {
      btn.onclick = function() {
        var card = btn.getAttribute('data-card');
        var idx = selectedCards.indexOf(card);
        if (idx === -1) selectedCards.push(card); else selectedCards.splice(idx, 1);
        btn.classList.toggle('selected');
      };
    });
  }
}
var selectedTile = null;
function knockAction(action, body) {
  api('POST', '/api/tables/' + currentCode + '/' + action, body || {})
    .then(function(j) { selectedTile = null; render(j.table); })
    .catch(function(e) { showErr(e.message); });
}
var PIP_POS = {
  0: [], 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8]
};
function dominoHalf(n) {
  var html = '<span class="dom-half">';
  for (var i = 0; i < 9; i++) {
    html += '<span class="pip' + (PIP_POS[n].indexOf(i) !== -1 ? ' on' : '') + '"></span>';
  }
  return html + '</span>';
}
function dominoHtml(tile) {
  var parts = tile.split('-');
  return dominoHalf(Number(parts[0])) + '<span class="dom-line"></span>' + dominoHalf(Number(parts[1]));
}
function renderKnock(t) {
  var kk = t.knock;
  el('scoreLbl0').textContent = 'Knock scores';
  el('scoreLbl1').textContent = 'Knock scores';
  el('score0').textContent = kk.scores[0] + ' / ' + kk.scores[2];
  el('score1').textContent = kk.scores[1] + ' / ' + kk.scores[3];
  el('bags0').textContent = 'seats 1 / 3';
  el('bags1').textContent = 'seats 2 / 4';
  el('phaseLbl').textContent = t.phase === 'knockGameDone' ? 'Game over' :
    (t.phase === 'knockHandDone' ? 'Hand done' : 'Knock hand ' + kk.handNum);
  el('trickLbl').textContent = 'Stock: ' + kk.stockCount + ' (round ' + kk.cycles + ' of 3)';
  if (selectedTile && kk.rack.indexOf(selectedTile) === -1) selectedTile = null;
  var myTurn = t.phase === 'knock' && t.turn === t.mySeat;
  var html = '';
  html += '<div class="card-box">';
  for (var i = 0; i < 4; i++) {
    var line = seatLabel(t, i) + ' — score ' + kk.scores[i] + ' · ' + kk.rackCounts[i] + ' tiles';
    if (t.turn === i && t.phase === 'knock') line += ' · TURN';
    html += '<div class="lobby-seat"><span>' + line + '</span></div>';
  }
  html += '<div class="small">Negative is winning. Reach -15 and you win the game; reach +15 and the game ends, lowest score wins.</div></div>';
  html += '<div class="msg">' + (t.message || '') + '</div>';
  if (t.phase === 'knock') {
    html += '<div class="piles">';
    html += '<button id="kStockBtn" class="pile"' + (myTurn && kk.kPhase === 'draw' ? '' : ' disabled') + '>STOCK<br>' + kk.stockCount + ' tiles<br><span class="small">tap to draw</span></button>';
    html += '<div class="pile-wrap"><div class="small">Discard pile</div>';
    if (kk.discardTop) html += '<button id="kDiscardBtn" class="domino pile-domino"' + (myTurn && kk.kPhase === 'draw' ? '' : ' disabled') + '>' + dominoHtml(kk.discardTop) + '</button>';
    else html += '<div class="small">empty</div>';
    html += '<div class="small">tap to take it</div></div></div>';
    if (myTurn && kk.kPhase === 'draw') {
      html += '<button id="fallBtn" class="drop-btn">FALL / KNOCK — my count is ' + kk.myCount + '</button>';
      html += '<div class="small">Fall wins only with the strictly lowest count: you -3, others +1. Tied or beaten and you are caught: you +6, catcher -3.</div>';
    }
    html += '<div class="msg">Your rack — count ' + kk.myCount + (myTurn ? (kk.kPhase === 'draw' ? ' · draw or fall' : ' · tap a tile, then discard it') : '') + '</div>';
    html += '<div class="rack" id="rackRow">';
    kk.rack.forEach(function(tile) {
      html += '<button class="domino' + (selectedTile === tile ? ' selected' : '') + '" data-tile="' + tile + '">' + dominoHtml(tile) + '</button>';
    });
    html += '</div>';
    if (myTurn && kk.kPhase === 'play') {
      html += '<button id="kDiscardSelBtn">Discard selected tile</button>';
    }
  }
  if ((t.phase === 'knockHandDone' || t.phase === 'knockGameDone') && kk.lastHand) {
    var lh = kk.lastHand;
    html += '<div class="card-box"><div class="msg">Hand result</div>';
    for (var s2 = 0; s2 < 4; s2++) {
      var tilesTxt = kk.revealRacks ? kk.revealRacks[s2].join(' ') : '';
      html += '<div>' + seatLabel(t, s2) + ': count ' + lh.counts[s2] + ' (' + tilesTxt + ') — ' +
        (lh.delta[s2] >= 0 ? '+' : '') + lh.delta[s2] + ' · total ' + lh.scores[s2] + '</div>';
    }
    html += '</div>';
    if (t.isHost) html += '<button id="knockNextBtn">' + (t.phase === 'knockGameDone' ? 'Rematch — new game' : 'Deal next hand') + '</button>';
    else html += '<div class="small">Waiting for the host.</div>';
  }
  html += '<div class="card-box"><div class="msg">Knock rules (this version)</div>' +
    '<div class="small">Double-six set, 6 tiles each, 1 flipped to start the discard pile, 3 in the stock. ' +
    'Every man for himself, no partners. Your turn: FALL at the start if you think your pip count is lowest, ' +
    'or draw from the stock or take the top discard, then discard one tile. When the stock empties the discard pile ' +
    'is shuffled back in; after the 3rd stock runs out the lowest count wins the hand (-3, others +1). ' +
    'AUTOMATICS on the deal win instantly: double blank, under 15 spots, over 45 spots, or four of a kind — that player -6, others +2. ' +
    'Successful fall: faller -3, others +1. Caught fall: faller +6, catcher -3. ' +
    'Scores go negative to win: first to -15 wins the game; anyone reaching +15 ends the game and the lowest score wins.</div></div>';
  html += '<button id="knockBackBtn" class="secondary">Back to home</button>';
  el('knockBox').innerHTML = html;
  var kStockBtn = el('kStockBtn');
  if (kStockBtn) kStockBtn.onclick = function() { knockAction('kdraw', { from: 'stock' }); };
  var kDiscardBtn = el('kDiscardBtn');
  if (kDiscardBtn) kDiscardBtn.onclick = function() { knockAction('kdraw', { from: 'discard' }); };
  var fallBtn = el('fallBtn');
  if (fallBtn) fallBtn.onclick = function() { knockAction('kfall'); };
  var kDiscardSelBtn = el('kDiscardSelBtn');
  if (kDiscardSelBtn) kDiscardSelBtn.onclick = function() {
    if (!selectedTile) { showErr('Tap a tile to select it first.'); return; }
    knockAction('kdiscard', { tile: selectedTile });
  };
  var knockNextBtn = el('knockNextBtn');
  if (knockNextBtn) knockNextBtn.onclick = function() { knockAction('next'); };
  el('knockBackBtn').onclick = closeTable;
  var rackEl = el('rackRow');
  if (rackEl) {
    Array.prototype.forEach.call(rackEl.querySelectorAll('button'), function(btn) {
      btn.onclick = function() {
        selectedTile = btn.getAttribute('data-tile');
        Array.prototype.forEach.call(rackEl.querySelectorAll('button'), function(b) { b.classList.remove('selected'); });
        btn.classList.add('selected');
      };
    });
  }
}
function moonAction(action, body) {
  api('POST', '/api/tables/' + currentCode + '/' + action, body || {})
    .then(function(j) { selectedTile = null; render(j.table); })
    .catch(function(e) { showErr(e.message); });
}
function renderMoon(t) {
  var mm = t.moon;
  el('scoreLbl0').textContent = 'Moon scores';
  el('scoreLbl1').textContent = 'First to 21';
  el('score0').textContent = mm.scores[0] + ' / ' + mm.scores[1] + ' / ' + mm.scores[2];
  el('score1').textContent = '21';
  el('bags0').textContent = 'seats 1 / 2 / 3';
  el('bags1').textContent = mm.trumpName ? 'Trump: ' + mm.trumpName : 'Trump not named';
  el('phaseLbl').textContent = t.phase === 'moonGameDone' ? 'Game over' :
    (t.phase === 'moonHandDone' ? 'Hand done' : 'Moon hand ' + mm.handNum);
  el('trickLbl').textContent = mm.bidder !== null ? 'Bid ' + mm.highBid + ' by ' + seatLabel(t, mm.bidder) : 'Bidding';
  if (selectedTile && mm.rack.indexOf(selectedTile) === -1) selectedTile = null;
  var myTurn = t.phase === 'moon' && t.turn === t.mySeat;
  var html = '<div class="card-box">';
  for (var i = 0; i < 3; i++) {
    var line = seatLabel(t, i) + ' — score ' + mm.scores[i] + ' · tricks ' + mm.tricks[i];
    if (mm.bids[i] !== null && mm.bids[i] !== undefined) line += ' · bid ' + (mm.bids[i] === 0 ? 'pass' : mm.bids[i]);
    if (mm.bidder === i) line += ' · BIDDER';
    if (t.turn === i && t.phase === 'moon') line += ' · TURN';
    html += '<div class="lobby-seat"><span>' + line + '</span></div>';
  }
  html += '</div>';
  html += '<div class="msg">' + (t.message || '') + '</div>';
  if (t.phase === 'moon' && mm.trick.length) {
    html += '<div class="card-box"><div class="msg">Trick</div><div class="rack">';
    mm.trick.forEach(function(p) {
      html += '<span class="trick-tile"><span class="small">' + seatLabel(t, p.seat) + '</span><span class="domino">' + dominoHtml(p.tile) + '</span></span>';
    });
    html += '</div></div>';
  }
  if (myTurn && mm.mPhase === 'bidding') {
    html += '<div class="msg">Your bid (high bid: ' + (mm.highBid || 'none') + ')</div><div class="bidrow">';
    [0, 4, 5, 6, 7, 21].forEach(function(b) {
      var disabled = (b !== 0 && b <= mm.highBid) ? ' disabled' : '';
      html += '<button class="moon-bid" data-bid="' + b + '"' + disabled + '>' + (b === 0 ? 'Pass' : (b === 21 ? 'MOON' : b)) + '</button>';
    });
    html += '</div><div class="small">21 = Shoot the Moon: take all 7 tricks.</div>';
  }
  if (t.phase === 'moon') {
    var hint = '';
    if (myTurn && mm.mPhase === 'widow') hint = ' · you took the widow: tap a tile, then discard it face down';
    else if (myTurn && mm.mPhase === 'trump') hint = ' · name trump below';
    else if (myTurn && mm.mPhase === 'playing') hint = ' · tap a tile, then play it';
    html += '<div class="msg">Your rack' + hint + '</div>';
    html += '<div class="rack" id="moonRack">';
    mm.rack.forEach(function(tile) {
      var legalCls = (mm.mPhase === 'playing' && myTurn && mm.legal.indexOf(tile) === -1) ? ' illegal-tile' : '';
      html += '<button class="domino' + legalCls + (selectedTile === tile ? ' selected' : '') + '" data-tile="' + tile + '">' + dominoHtml(tile) + '</button>';
    });
    html += '</div>';
    if (myTurn && mm.mPhase === 'widow') html += '<button id="moonDiscardBtn">Discard selected tile face down</button>';
    if (myTurn && mm.mPhase === 'playing') html += '<button id="moonPlayBtn">Play selected tile</button>';
    if (myTurn && mm.mPhase === 'trump') {
      html += '<div class="msg">Name trump</div><div class="bidrow">';
      ['0','1','2','3','4','5','6'].forEach(function(n) {
        html += '<button class="moon-trump" data-trump="' + n + '">' + n + 's</button>';
      });
      html += '<button class="moon-trump" data-trump="doubles" style="width:auto;padding:0 14px">Doubles</button>';
      html += '<button class="moon-trump" data-trump="follow" style="width:auto;padding:0 14px">Follow Me</button>';
      html += '</div>';
    }
  }
  if ((t.phase === 'moonHandDone' || t.phase === 'moonGameDone') && mm.lastHand) {
    var lh = mm.lastHand;
    html += '<div class="card-box"><div class="msg">Hand result — trump was ' + (mm.trumpName || '') + '</div>';
    for (var s2 = 0; s2 < 3; s2++) {
      html += '<div>' + seatLabel(t, s2) + ': ' + lh.tricks[s2] + ' tricks — ' +
        (lh.delta[s2] >= 0 ? '+' : '') + lh.delta[s2] + ' · total ' + lh.scores[s2] + '</div>';
    }
    html += '<div class="small">' + (lh.made ? 'Bidder made ' + lh.bid + '.' : 'Bidder set on ' + lh.bid + '.') +
      ' Defenders score 1 per trick. First to 21 wins.</div></div>';
    if (t.isHost) html += '<button id="moonNextBtn">' + (t.phase === 'moonGameDone' ? 'Rematch — new game' : 'Deal next hand') + '</button>';
    else html += '<div class="small">Waiting for the host.</div>';
  }
  html += '<div class="card-box"><div class="msg">Moon rules</div>' +
    '<div class="small">3 players, every man for himself. 22 tiles (double-six, blanks out except 0-0), ' +
    '7 each and 1 widow. Bid once around: pass, 4-7 tricks, or 21 to Shoot the Moon. All pass and the dealer bids 4. ' +
    'High bidder takes the widow, discards 1 face down, names trump: a number (tiles with it are trump, double highest), ' +
    'Doubles, or Follow Me (no trump). A tile belongs to the suit of its higher end, double highest of its suit. ' +
    'Follow the suit led if you can. Bidder makes it: +bid (Moon +21); set: -bid. Defenders +1 per trick. First to 21 wins.</div></div>';
  html += '<button id="moonBackBtn" class="secondary">Back to home</button>';
  el('moonBox').innerHTML = html;
  Array.prototype.forEach.call(el('moonBox').querySelectorAll('.moon-bid'), function(b) {
    b.onclick = function() { moonAction('mbid', { bid: Number(b.getAttribute('data-bid')) }); };
  });
  Array.prototype.forEach.call(el('moonBox').querySelectorAll('.moon-trump'), function(b) {
    b.onclick = function() { moonAction('mtrump', { trump: b.getAttribute('data-trump') }); };
  });
  var moonDiscardBtn = el('moonDiscardBtn');
  if (moonDiscardBtn) moonDiscardBtn.onclick = function() {
    if (!selectedTile) { showErr('Tap a tile to select it first.'); return; }
    moonAction('mdiscard', { tile: selectedTile });
  };
  var moonPlayBtn = el('moonPlayBtn');
  if (moonPlayBtn) moonPlayBtn.onclick = function() {
    if (!selectedTile) { showErr('Tap a tile to select it first.'); return; }
    moonAction('mplay', { tile: selectedTile });
  };
  var moonNextBtn = el('moonNextBtn');
  if (moonNextBtn) moonNextBtn.onclick = function() { moonAction('next'); };
  el('moonBackBtn').onclick = closeTable;
  var rackEl = el('moonRack');
  if (rackEl) {
    Array.prototype.forEach.call(rackEl.querySelectorAll('button'), function(btn) {
      btn.onclick = function() {
        selectedTile = btn.getAttribute('data-tile');
        Array.prototype.forEach.call(rackEl.querySelectorAll('button'), function(b) { b.classList.remove('selected'); });
        btn.classList.add('selected');
      };
    });
  }
}
var houseRole = null;
function openHouse() {
  if (pollTimer) clearInterval(pollTimer);
  show('houseView');
  api('GET', '/api/house/me').then(function(j) {
    houseRole = j.role;
    if (j.role) { loadHouseData(); return; }
    el('houseLoginBox').classList.remove('hidden');
    el('houseDataBox').classList.add('hidden');
    el('houseSetupNote').textContent = j.houseConfigured
      ? 'Enter the house code or associate code.'
      : 'First time: set your house code (at least 6 characters). You will use it to open House View.';
    el('houseLoginBtn').textContent = j.houseConfigured ? 'Open House View' : 'Set house code and open';
    el('houseLoginBtn').onclick = function() {
      var path = j.houseConfigured ? '/api/house/login' : '/api/house/setup';
      api('POST', path, { passcode: el('houseCodeIn').value })
        .then(function(r) { houseRole = r.role; el('houseCodeIn').value = ''; loadHouseData(); })
        .catch(function(e) { showErr(e.message); });
    };
  }).catch(function(e) { showErr(e.message); });
}
function loadHouseData() {
  api('GET', '/api/house/data').then(function(j) {
    houseRole = j.role;
    el('houseLoginBox').classList.add('hidden');
    el('houseDataBox').classList.remove('hidden');
    var html = '';
    html += '<div class="msg">Sugar Shack — House View (' + j.role + ')' +
      (j.unseen ? ' — ' + j.unseen + ' new notification' + (j.unseen === 1 ? '' : 's') : '') + '</div>';
    html += '<div class="card-box"><div class="msg">Notifications</div>';
    if (!j.notifications.length) html += '<div class="small">Nothing yet.</div>';
    j.notifications.slice(0, 30).forEach(function(n) {
      html += '<div class="lobby-seat"><span>' + (n.seen ? '' : 'NEW · ') + n.text +
        '<br><span class="small">' + new Date(n.at).toLocaleString() + '</span></span></div>';
    });
    html += '<button id="houseSeenBtn" class="secondary">Mark all seen</button></div>';
    html += '<div class="card-box"><div class="msg">Tables (' + j.tables.length + ')</div>';
    if (!j.tables.length) html += '<div class="small">No tables.</div>';
    j.tables.forEach(function(t) {
      html += '<div class="lobby-seat"><span><b>' + t.game.toUpperCase() + ' ' + t.code + '</b> · ' + t.phase +
        '<br>' + t.scores + '<br><span class="small">' +
        t.players.map(function(p) {
          return p.empty ? 'empty' : (p.name + (p.bot ? ' (bot)' : ' (' + (p.email || '') + ')'));
        }).join(' · ') + '</span></span>' +
        '<button class="house-del" data-code="' + t.code + '">Delete</button></div>';
    });
    html += '</div>';
    html += '<div class="card-box"><div class="msg">Customers (' + j.customers.length + ')</div>';
    j.customers.forEach(function(c) {
      html += '<div class="lobby-seat"><span>' + c.name + '<br><span class="small">' + c.email +
        (c.createdAt ? ' · joined ' + new Date(c.createdAt).toLocaleDateString() : '') +
        '<br>Host Pass: ' + (c.hostPass ? 'YES' : 'no') + '</span></span>' +
        (j.role === 'house'
          ? '<button class="host-pass-btn secondary" data-email="' + c.email + '" data-pass="' + (c.hostPass ? '0' : '1') + '">' + (c.hostPass ? 'Revoke pass' : 'Grant pass') + '</button>'
          : '') +
        '</div>';
    });
    html += '</div>';
    var purchases = j.purchases || [];
    html += '<div class="card-box"><div class="msg">Host Pass purchases (' + purchases.length + ')</div>';
    if (!purchases.length) html += '<div class="small">No purchases yet.</div>';
    purchases.slice(0, 50).forEach(function(pu) {
      var amt = (pu.total === null || pu.total === undefined) ? '' : ' · $' + (Number(pu.total) / 100).toFixed(2);
      html += '<div class="lobby-seat"><span>' + pu.email + '<br><span class="small">order ' + pu.orderId + amt +
        ' · ' + pu.status + (pu.matched ? '' : ' · no matching account') +
        (pu.at ? ' · ' + new Date(pu.at).toLocaleString() : '') + '</span></span></div>';
    });
    html += '</div>';
    if (j.role === 'house') {
      html += '<div class="card-box"><div class="msg">Associate house code</div>' +
        '<div class="small">' + (j.associateConfigured
          ? 'An associate code is set. Either code opens House View.'
          : 'No associate code set. Set one so your associate can open House View with their own code.') + '</div>' +
        '<input id="assocCodeIn" type="password" placeholder="New associate code (6+ characters)">' +
        '<button id="assocSetBtn">Set / change associate code</button>' +
        (j.associateConfigured ? '<button id="assocRemoveBtn" class="secondary">Remove associate code</button>' : '') +
        '<div class="msg">Change house code</div>' +
        '<input id="houseNewCodeIn" type="password" placeholder="New house code (6+ characters)">' +
        '<button id="houseChangeBtn" class="secondary">Change house code</button></div>';
    }
    html += '<button id="houseRefreshBtn" class="secondary">Refresh</button>';
    html += '<button id="houseLogoutBtn" class="secondary">Close House View</button>';
    el('houseDataBox').innerHTML = html;
    el('houseSeenBtn').onclick = function() {
      api('POST', '/api/house/notifications/seen').then(loadHouseData).catch(function(e) { showErr(e.message); });
    };
    Array.prototype.forEach.call(el('houseDataBox').querySelectorAll('.house-del'), function(b) {
      b.onclick = function() {
        api('POST', '/api/house/tables/' + b.getAttribute('data-code') + '/delete')
          .then(loadHouseData).catch(function(e) { showErr(e.message); });
      };
    });
    Array.prototype.forEach.call(el('houseDataBox').querySelectorAll('.host-pass-btn'), function(b) {
      b.onclick = function() {
        api('POST', '/api/house/hostpass', { email: b.getAttribute('data-email'), hostPass: b.getAttribute('data-pass') === '1' })
          .then(loadHouseData).catch(function(e) { showErr(e.message); });
      };
    });
    var assocSetBtn = el('assocSetBtn');
    if (assocSetBtn) assocSetBtn.onclick = function() {
      api('POST', '/api/house/associate', { passcode: el('assocCodeIn').value })
        .then(function() { showErr('Associate code saved.'); loadHouseData(); })
        .catch(function(e) { showErr(e.message); });
    };
    var assocRemoveBtn = el('assocRemoveBtn');
    if (assocRemoveBtn) assocRemoveBtn.onclick = function() {
      api('POST', '/api/house/associate', { passcode: '' })
        .then(function() { showErr('Associate code removed.'); loadHouseData(); })
        .catch(function(e) { showErr(e.message); });
    };
    var houseChangeBtn = el('houseChangeBtn');
    if (houseChangeBtn) houseChangeBtn.onclick = function() {
      api('POST', '/api/house/change', { passcode: el('houseNewCodeIn').value })
        .then(function() { showErr('House code changed.'); loadHouseData(); })
        .catch(function(e) { showErr(e.message); });
    };
    el('houseRefreshBtn').onclick = loadHouseData;
    el('houseLogoutBtn').onclick = function() {
      api('POST', '/api/house/logout').then(function() { houseRole = null; refreshMe(); });
    };
  }).catch(function(e) { showErr(e.message); openHouse(); });
}
function holdemAction(action, amount) {
  api('POST', '/api/tables/' + currentCode + '/haction', { action: action, amount: amount })
    .then(function(j) { render(j.table); })
    .catch(function(e) { showErr(e.message); });
}
function renderHoldem(t) {
  var hh = t.holdem;
  el('scoreLbl0').textContent = 'Play chips';
  el('scoreLbl1').textContent = 'Pot';
  el('score0').textContent = 'no cash value';
  el('score1').textContent = hh.pot;
  el('bags0').textContent = 'blinds 10/20';
  el('bags1').textContent = hh.street || '';
  el('phaseLbl').textContent = t.phase === 'holdemHandDone' ? 'Hand done' : 'Holdem hand ' + hh.handNum;
  el('trickLbl').textContent = 'Bet: ' + hh.currentBet;
  var myTurn = t.phase === 'holdem' && t.turn === t.mySeat;
  var html = '<div class="msg">' + (t.message || '') + '</div>';
  html += '<div class="poker-table">';
  html += '<div class="community">';
  if (hh.community.length) {
    hh.community.forEach(function(card) {
      var red = (card.slice(-1) === 'H' || card.slice(-1) === 'D') ? ' red' : '';
      html += '<span class="mini-card playing-card' + red + '">' + cardHtml(card) + '</span>';
    });
  } else html += '<span class="small">No community cards yet</span>';
  html += '<div class="pot">POT ' + hh.pot + ' play chips</div></div>';
  var n = t.seats.length;
  for (var i = 0; i < n; i++) {
    if (t.seats[i].empty) continue;
    var angle = (i / n) * 2 * Math.PI - Math.PI / 2;
    var x = 50 + 42 * Math.cos(angle);
    var y = 50 + 40 * Math.sin(angle);
    var info = hh.stacks[i] + ' chips';
    if (hh.streetBets[i]) info += ' · bet ' + hh.streetBets[i];
    if (hh.folded[i] && t.phase === 'holdem') info += ' · folded';
    if (i === hh.dealer) info += ' · DEALER';
    var reveal = hh.reveal && hh.reveal[i] ? ' ' + hh.reveal[i].join(' ') : '';
    var evalName = hh.evalNames && hh.evalNames[i] ? ' (' + hh.evalNames[i] + ')' : '';
    html += '<div class="poker-seat' + (t.turn === i && t.phase === 'holdem' ? ' turn' : '') +
      '" style="left:' + x + '%;top:' + y + '%"><span class="nm">' + seatLabel(t, i) + reveal + evalName +
      '</span><div class="info">' + info + '</div></div>';
  }
  html += '</div>';
  if (hh.myHole.length) {
    html += '<div class="msg">Your cards' + (hh.myLabel ? ' — ' + hh.myLabel : '') + '</div><div class="hand">';
    hh.myHole.forEach(function(card) {
      var red = (card.slice(-1) === 'H' || card.slice(-1) === 'D') ? ' red' : '';
      html += '<span class="mini-card playing-card big-card' + red + '">' + cardHtml(card) + '</span>';
    });
    html += '</div>';
  }
  if (myTurn) {
    var toCall = hh.toCall;
    var myStack = hh.stacks[t.mySeat];
    var minRaiseTo = hh.currentBet + hh.minRaise;
    html += '<div class="action-row">';
    html += '<button id="hFoldBtn" class="drop-btn">Fold</button>';
    if (toCall === 0) html += '<button id="hCheckBtn">Check</button>';
    else html += '<button id="hCallBtn">Call ' + Math.min(toCall, myStack) + '</button>';
    html += '<button id="hAllinBtn" class="secondary">All-in ' + myStack + '</button>';
    html += '</div>';
    if (myStack > toCall) {
      var maxTo = hh.streetBets[t.mySeat] + myStack;
      var startVal = Math.min(maxTo, Math.max(minRaiseTo, hh.currentBet + 40));
      html += '<div class="msg">Raise to <span id="raiseVal">' + startVal + '</span></div>';
      html += '<input id="raiseRange" type="range" min="' + Math.min(minRaiseTo, maxTo) + '" max="' + maxTo + '" step="10" value="' + startVal + '">';
      html += '<div class="action-row">' +
        '<button class="raise-preset secondary" data-mult="2">2x</button>' +
        '<button class="raise-preset secondary" data-mult="3">3x</button>' +
        '<button id="hRaiseBtn">Raise</button></div>';
    }
  }
  if (t.phase === 'holdemHandDone') {
    if (hh.stacks[t.mySeat] <= 0) html += '<button id="hRefillBtn">Refill to 1,000 play chips (free)</button>';
    if (t.isHost) {
      html += '<button id="holdemNextBtn">Deal next hand</button>';
      html += '<button id="holdemAutoBtn" class="secondary">Auto-deal: ' + (hh.autoDeal ? 'ON' : 'OFF') + '</button>';
    } else html += '<div class="small">Waiting for the host to deal.</div>';
  }
  if (hh.feed.length) {
    html += '<div class="card-box"><div class="msg">Action</div>';
    hh.feed.forEach(function(f) { html += '<div class="small" style="text-align:left">' + f + '</div>'; });
    html += '</div>';
  }
  html += '<div class="card-box"><div class="small">Texas Holdem — PLAY CHIPS ONLY. Chips have no cash value. ' +
    'No buy-ins, no payments. 1,000 free chips to start, blinds 10/20, free refill when broke. ' +
    'Best 5 of 7 cards wins; side pots and split pots handled.</div></div>';
  html += '<button id="holdemBackBtn" class="secondary">Back to home</button>';
  el('holdemBox').innerHTML = html;
  var bind = function(id, fn) { var b = el(id); if (b) b.onclick = fn; };
  bind('hFoldBtn', function() { holdemAction('fold'); });
  bind('hCheckBtn', function() { holdemAction('check'); });
  bind('hCallBtn', function() { holdemAction('call'); });
  bind('hAllinBtn', function() { holdemAction('allin'); });
  bind('hRaiseBtn', function() { holdemAction('raise', Number(el('raiseRange').value)); });
  bind('hRefillBtn', function() {
    api('POST', '/api/tables/' + currentCode + '/hrefill')
      .then(function(j) { render(j.table); }).catch(function(e) { showErr(e.message); });
  });
  bind('holdemNextBtn', function() {
    api('POST', '/api/tables/' + currentCode + '/next')
      .then(function(j) { render(j.table); }).catch(function(e) { showErr(e.message); });
  });
  bind('holdemAutoBtn', function() {
    api('POST', '/api/tables/' + currentCode + '/hauto', { auto: !hh.autoDeal })
      .then(function(j) { render(j.table); }).catch(function(e) { showErr(e.message); });
  });
  bind('holdemBackBtn', closeTable);
  var range = el('raiseRange');
  if (range) {
    range.oninput = function() { el('raiseVal').textContent = range.value; };
    Array.prototype.forEach.call(el('holdemBox').querySelectorAll('.raise-preset'), function(b) {
      b.onclick = function() {
        var target = Math.max(Number(range.min), hh.currentBet * Number(b.getAttribute('data-mult')));
        range.value = Math.min(Number(range.max), target);
        el('raiseVal').textContent = range.value;
      };
    });
  }
}
var selectedBet = 'pass';
var selectedHardway = 6;
function crapsAction(action, body) {
  api('POST', '/api/tables/' + currentCode + '/' + action, body || {})
    .then(function(j) { render(j.table); })
    .catch(function(e) { showErr(e.message); });
}
function bigDie(n) {
  var html = '<span class="big-die">';
  for (var i = 0; i < 9; i++) {
    html += '<span class="pip big-pip' + (PIP_POS[n].indexOf(i) !== -1 ? ' on' : '') + '"></span>';
  }
  return html + '</span>';
}
function renderCraps(t) {
  var cc = t.craps;
  el('scoreLbl0').textContent = 'Play chips';
  el('scoreLbl1').textContent = 'Point';
  el('score0').textContent = 'no cash value';
  el('score1').textContent = cc.point ? cc.point + ' ON' : 'OFF';
  el('bags0').textContent = 'free refill when broke';
  el('bags1').textContent = 'shooter: ' + seatLabel(t, cc.shooter);
  el('phaseLbl').textContent = 'Street Craps';
  el('trickLbl').textContent = 'Roll ' + cc.rollNum;
  var iAmShooter = cc.shooter === t.mySeat;
  var html = '<div class="msg">' + (t.message || '') + '</div>';
  html += '<div class="dice-row">';
  if (cc.dice) html += bigDie(cc.dice[0]) + bigDie(cc.dice[1]) +
    '<div class="msg">= ' + (cc.dice[0] + cc.dice[1]) + '</div>';
  else html += '<div class="msg">Dice are cold. Place bets, shooter rolls.</div>';
  html += '</div>';
  html += '<div class="point-marker">' + (cc.point ? 'POINT ' + cc.point + ' — ON' : 'POINT OFF — come-out roll') + '</div>';
  html += '<div class="card-box">';
  for (var i = 0; i < t.seats.length; i++) {
    if (t.seats[i].empty) continue;
    var betsTxt = cc.bets[i].length
      ? cc.bets[i].map(function(b) { return b.type + (b.number ? ' ' + b.number : '') + ' ' + b.amount; }).join(', ')
      : 'no bets';
    html += '<div class="lobby-seat"><span>' + seatLabel(t, i) + (i === cc.shooter ? ' · SHOOTER' : '') +
      ' — ' + cc.stacks[i] + ' chips<br><span class="small">' + betsTxt + '</span></span></div>';
  }
  html += '</div>';
  var betSpots = [
    ['pass', 'PASS LINE', 'come-out 7/11 wins, point before 7 wins'],
    ['dontpass', 'DONT PASS', 'reverse of pass, 12 pushes'],
    ['field', 'FIELD', '2 pays double, 12 triple, 3/4/9/10/11 even'],
    ['any7', 'ANY SEVEN', 'pays 4 to 1'],
    ['anycraps', 'ANY CRAPS', '2/3/12 pays 7 to 1'],
    ['hardway', 'HARDWAYS', '4/10 pays 7 to 1, 6/8 pays 9 to 1']
  ];
  html += '<div class="msg">Tap a bet spot, then a chip amount. Your chips: ' + cc.stacks[t.mySeat] + '</div>';
  html += '<div class="bet-grid">';
  betSpots.forEach(function(spot) {
    html += '<button class="bet-spot secondary' + (selectedBet === spot[0] ? ' selected-bet' : '') +
      '" data-bet="' + spot[0] + '">' + spot[1] + '<br><span class="small">' + spot[2] + '</span></button>';
  });
  html += '</div>';
  if (selectedBet === 'hardway') {
    html += '<div class="action-row">';
    [4, 6, 8, 10].forEach(function(n) {
      html += '<button class="hardway-num' + (selectedHardway === n ? '' : ' secondary') + '" data-num="' + n + '">Hard ' + n + '</button>';
    });
    html += '</div>';
  }
  html += '<div class="action-row">';
  [10, 25, 50, 100].forEach(function(amount) {
    html += '<button class="chip-btn" data-amount="' + amount + '">' + amount + '</button>';
  });
  html += '</div>';
  html += '<button id="cClearBtn" class="secondary">Clear my bets (pass/dont locked once point is on)</button>';
  if (cc.stacks[t.mySeat] <= 0 && !cc.myBets.length) {
    html += '<button id="cRefillBtn">Refill to 1,000 play chips (free)</button>';
  }
  if (iAmShooter) html += '<button id="cRollBtn" class="drop-btn" style="background:#1a6b40">ROLL THE DICE</button>';
  else html += '<div class="small">' + seatLabel(t, cc.shooter) + ' has the dice.</div>';
  if (cc.history.length) {
    html += '<div class="card-box"><div class="msg">Last rolls</div><div class="small">' +
      cc.history.map(function(h) { return h.dice[0] + '+' + h.dice[1] + '=' + h.total; }).join(' · ') + '</div></div>';
  }
  if (cc.feed.length) {
    html += '<div class="card-box"><div class="msg">Action</div>';
    cc.feed.forEach(function(f) { html += '<div class="small" style="text-align:left">' + f + '</div>'; });
    html += '</div>';
  }
  html += '<div class="card-box"><div class="msg">Street Craps rules</div>' +
    '<div class="small">PLAY CHIPS ONLY — no cash value, no buy-ins, no payments. 1,000 free chips, free refill when broke. ' +
    'One shooter at a time; dice pass when the shooter sevens out. Bet for or against the shooter. ' +
    'Pass Line: come-out 7/11 wins, 2/3/12 loses, any other number sets the point — make the point before a 7 to win. ' +
    'Dont Pass is the reverse and 12 pushes. Field is one roll: 2 pays double, 12 pays triple, 3/4/9/10/11 pays even. ' +
    'Any Seven pays 4 to 1. Any Craps (2/3/12) pays 7 to 1. Hardways win only the hard way (pair) before a 7 or the easy way: ' +
    'hard 4/10 pays 7 to 1, hard 6/8 pays 9 to 1.</div></div>';
  html += '<button id="crapsBackBtn" class="secondary">Back to home</button>';
  el('crapsBox').innerHTML = html;
  Array.prototype.forEach.call(el('crapsBox').querySelectorAll('.bet-spot'), function(b) {
    b.onclick = function() { selectedBet = b.getAttribute('data-bet'); render(t); };
  });
  Array.prototype.forEach.call(el('crapsBox').querySelectorAll('.hardway-num'), function(b) {
    b.onclick = function() { selectedHardway = Number(b.getAttribute('data-num')); render(t); };
  });
  Array.prototype.forEach.call(el('crapsBox').querySelectorAll('.chip-btn'), function(b) {
    b.onclick = function() {
      crapsAction('cbet', { type: selectedBet, amount: Number(b.getAttribute('data-amount')), number: selectedHardway });
    };
  });
  var bind = function(id, fn) { var b = el(id); if (b) b.onclick = fn; };
  bind('cClearBtn', function() { crapsAction('cclear'); });
  bind('cRollBtn', function() { crapsAction('croll'); });
  bind('cRefillBtn', function() { crapsAction('crefill'); });
  bind('crapsBackBtn', closeTable);
}
el('loginBtn').onclick = function() {
  api('POST', '/api/login', { email: el('emailIn').value, password: el('passIn').value })
    .then(function() { showErr(''); afterAuth(); }).catch(function(e) { showErr(e.message); });
};
el('signupBtn').onclick = function() {
  api('POST', '/api/signup', { name: el('nameIn').value, email: el('emailIn').value, password: el('passIn').value })
    .then(function() { showErr(''); afterAuth(); }).catch(function(e) { showErr(e.message); });
};
el('logoutBtn').onclick = function() { api('POST', '/api/logout').then(function() { show('authView'); }); };
el('buyHostPassBtn').onclick = function() {
  if (!checkoutUrl || !me) return;
  var sep = checkoutUrl.indexOf('?') === -1 ? '?' : '&';
  window.location.href = checkoutUrl + sep + 'checkout[email]=' + encodeURIComponent(me.email);
};
el('createBtn').onclick = function() {
  api('POST', '/api/tables', { game: 'spades' }).then(function(j) { openTable(j.table.code); }).catch(function(e) { showErr(e.message); });
};
el('createTonkBtn').onclick = function() {
  api('POST', '/api/tables', { game: 'tonk' }).then(function(j) { openTable(j.table.code); }).catch(function(e) { showErr(e.message); });
};
el('createKnockBtn').onclick = function() {
  api('POST', '/api/tables', { game: 'knock' }).then(function(j) { openTable(j.table.code); }).catch(function(e) { showErr(e.message); });
};
el('createMoonBtn').onclick = function() {
  api('POST', '/api/tables', { game: 'moon' }).then(function(j) { openTable(j.table.code); }).catch(function(e) { showErr(e.message); });
};
el('createHoldemBtn').onclick = function() {
  api('POST', '/api/tables', { game: 'holdem' }).then(function(j) { openTable(j.table.code); }).catch(function(e) { showErr(e.message); });
};
el('createCrapsBtn').onclick = function() {
  api('POST', '/api/tables', { game: 'craps' }).then(function(j) { openTable(j.table.code); }).catch(function(e) { showErr(e.message); });
};
el('houseBtn').onclick = openHouse;
el('houseBtnAuth').onclick = openHouse;
el('houseBackBtn').onclick = function() { refreshMe(); };
el('joinBtn').onclick = function() {
  var code = el('joinCodeIn').value.trim().toUpperCase();
  if (!code) { showErr('Enter the join code.'); return; }
  api('POST', '/api/tables/join', { code: code }).then(function(j) { openTable(j.table.code); }).catch(function(e) { showErr(e.message); });
};
el('botsBtn').onclick = function() {
  api('POST', '/api/tables/' + currentCode + '/bots', { fill: true }).then(function(j) { render(j.table); }).catch(function(e) { showErr(e.message); });
};
el('startBtn').onclick = function() {
  api('POST', '/api/tables/' + currentCode + '/start').then(function(j) { render(j.table); }).catch(function(e) { showErr(e.message); });
};
el('leaveBtn').onclick = function() {
  api('POST', '/api/tables/' + currentCode + '/leave').then(closeTable).catch(closeTable);
};
el('backBtn').onclick = closeTable;
el('nextBtn').onclick = function() {
  api('POST', '/api/tables/' + currentCode + '/next').then(function(j) { render(j.table); }).catch(function(e) { showErr(e.message); });
};
function afterAuth() {
  var params = new URLSearchParams(location.search);
  var code = params.get('table');
  refreshMe().then(function() {
    if (code) {
      api('POST', '/api/tables/join', { code: code.toUpperCase() })
        .then(function(j) { openTable(j.table.code); })
        .catch(function(e) { showErr(e.message); });
    }
  });
}
afterAuth();
</script>
</body></html>`;
