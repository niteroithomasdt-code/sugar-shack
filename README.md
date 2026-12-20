# Sugar Shack

Sugar Shack: Spades - Tonk - Knock - Moon - Hold'em - Craps. Create a table, share the 5-letter join code
(or a link like `https://your-site/?table=ABC12`), friends sign up and take
seats. Partners sit across (seats 1+3 vs 2+4). Empty seats can be filled with
computer bots by the host.

Single-file Node.js app, zero npm dependencies. Accounts, tables, and game
state persist in one JSON file.

## Run locally

```bash
node server.js
# open http://localhost:3000
```

## Environment variables

| Var | Purpose | Default |
| --- | --- | --- |
| `PORT` | Port to listen on (Railway sets this) | `3000` |
| `DATA_DIR` | Folder for `data.json` (point at the Railway volume) | app folder |
| `DB_PATH` | Full path to the JSON data file (overrides `DATA_DIR`) | — |

## Deploy (GitHub -> Railway, same as Cream City)

1. Create a GitHub repo named `sugar-shack` and upload `server.js`, `package.json`,
   and this README to the repo root.
2. In Railway: New Project -> Deploy from GitHub repo -> pick the repo.
   Railway runs `npm start`, which runs `node server.js`.
3. Add a Volume to the service, mount path `/data`.
4. In the service Variables, set `DATA_DIR=/data` so accounts and tables
   survive redeploys.
5. Generate a public domain (Settings -> Networking) and share that link.
   Friends join a table with the code shown in the lobby, or via
   `https://your-domain/?table=CODE`.

## Rules implemented

- 52 cards, 13 each; bidding 0-13 (0 = nil, +100/-100)
- Spades are trump; must follow suit; spades can't lead until broken
  (unless your hand is all spades)
- Team bid combined: 10 points per book bid, 1 per overtrick (bag),
  set = -10 per book bid, every 10 bags = -100
- First team to 500 wins; host can deal the next hand / rematch
- Bots bid and play automatically when seated

## Tonk

Second game in the same app: pick "Create a Tonk table" on the home screen.
Same accounts, join codes, and bots. 2-4 players, every player for themselves.

Rules as implemented:

- 5 cards each, rest is the stock, one card flipped to start the discard pile
- Your turn: DROP/KNOCK at the start (before drawing), or draw from the stock
  or take the top discard, then lay down melds / hit melds, then discard one
- Melds: 3+ of a kind, or runs of 3+ in the same suit (ace low or ace high,
  no wrap). Hitting = adding cards to any meld on the table
- TONK: a dealt hand totaling 49 or 50 (face cards 10, ace 1) wins instantly
  on the deal and pays double
- Drop wins only with the strictly lowest hand count; ties or higher and the
  dropper is caught and pays double. Hand also ends when a player goes out
  (melds/discards their last card) or the stock runs out (lowest count wins)
- Scoring (points, play money): each loser pays their remaining hand count to
  the winner; tonk on the deal doubles every payment; a caught dropper pays
  double their own count. Running score per player; host deals the next hand
- Bots drop at count 5 or less, take useful discards, meld/hit when able, and
  discard their highest deadwood

## Knock (Texas prison dominoes)

Third game in the same app: pick "Create a Knock table (dominoes)".
Same accounts, join codes, and bots. 4 players, every man for himself
(no partners).

Rules as implemented (variants exist — this is the version in the app):

- Double-six set (28 tiles), 6 tiles each, 1 tile flipped to start the
  discard pile, 3 tiles in the stock
- Your turn: FALL/KNOCK at the start (before drawing) if you believe your
  pip count is lowest, or draw from the stock or take the top discard, then
  discard one tile
- When the stock empties, the discard pile (except the top tile) is shuffled
  back into the stock. After the 3rd stock runs out, the hand ends and the
  lowest count wins. (This keeps a hand going longer than one round, since
  6x4 tiles leaves almost no boneyard.)
- AUTOMATICS on the deal win the hand instantly: double blank (0-0), under
  15 spots, over 45 spots, or four of a kind (four tiles containing the same
  number). That player scores -6, everybody else +2
- Successful fall (strictly lowest count): faller -3, everybody else +1.
  Caught fall (anyone ties or beats the faller): faller +6, catcher -3,
  the other two unchanged. Stock-out win: lowest count -3, others +1
- Scores go negative to win: a player reaching -15 wins the game; a player
  reaching +15 ends the game and the lowest score wins
- Bots fall at count 12 or less, take the discard when it lowers their
  count, and discard their highest tile

## Moon (Texas Moon dominoes)

Fourth game in the same app: "Create a Moon table". 3 players, every man
for himself, bots fill seats.

Rules as implemented:

- 22-tile set: double-six with all blank tiles removed except 0-0.
  7 tiles each, 1 widow face down
- Bidding once around starting left of the dealer: pass, or bid 4/5/6/7
  tricks, or 21 = Shoot the Moon (all 7 tricks, ends bidding). Each bid
  must beat the previous. If all pass, the dealer is forced to bid 4
- High bidder takes the widow, discards 1 face down, names trump: a number
  0-6 (tiles containing it are trump only, double highest, then by other
  end descending), Doubles (7 doubles, 6-6 down to 0-0), or Follow Me
  (no trump; doubles highest of their suit)
- A non-trump tile belongs to the suit of its higher end; the double is
  highest of its suit, then by other end. Bidder leads first, must follow
  the suit led if able, highest trump wins else highest of the suit led,
  trick winner leads next. 7 tricks
- Scoring: bidder makes the bid = +bid (Moon +21), set = -bid (Moon -21).
  Defenders each score +1 per trick taken. First to 21 wins (higher score
  if both pass 21; exactly tied at 21+ plays on)
- Bots bid on doubles/trump strength, pick their best trump, and defenders
  play to set the bidder

## House View

Modeled on Cream City. "House View" button on the login and home screens.

- First use: Jango sets the house passcode himself (setup screen, min 6
  characters, stored hashed). After that, House View opens with the house
  code or the associate code
- Associate house code: inside House View (house code only), set / change /
  remove an associate code (hashed, min 6). Either code opens House View;
  removing the associate code locks the associate out without touching the
  house code. The API only ever returns booleans
  (houseConfigured / associateConfigured), never code values
- House View shows: all tables (game, code, players with names/emails,
  status, scores) with delete, all signed-up customers (name/email, signup
  date), and a notifications feed (new signups, new tables) with an unseen
  badge count and mark-seen. No email alerts in this app
- Admin endpoints require a house session; wrong codes and unauthenticated
  calls are rejected. Associates can view, mark notifications seen, and
  delete tables, but cannot change either code

## Texas Hold'em (play chips only)

Fifth game: "Create a Hold'em table". **PLAY CHIPS ONLY — chips have no
cash value, no buy-ins, no payments anywhere in this app.**

- 2-9 seats, bots fill, everybody starts with 1,000 play chips, blinds
  10/20, dealer button rotates
- Full hand flow: private hole cards (the server never sends another
  player's hole cards until showdown), preflop/flop/turn/river betting,
  check/call/raise (slider + presets)/fold/all-in, side pots, 7-card hand
  evaluation (all rankings including the wheel straight), split pots with
  odd chips clockwise from the dealer, showdown reveals, host next-hand
  button and auto-deal toggle
- Busted players refill free to 1,000 play chips between hands; bots refill
  automatically
- Bots play basic strength-based poker and act with delays

## Street Craps (play chips only)

Sixth game: "Create a Street Craps table". **PLAY CHIPS ONLY — no cash
value, no buy-ins, no payments.**

- 2-8 seats, bots fill, 1,000 play chips to start, free refill when broke
- One shooter at a time; dice pass when the shooter sevens out. Everybody
  seated can bet for or against the shooter
- Bets: Pass Line (come-out 7/11 wins, 2/3/12 loses, else point; make the
  point before a 7 to win), Don't Pass (reverse, 12 pushes), Field (one
  roll: 2 pays double, 12 pays triple, 3/4/9/10/11 even), Any Seven
  (4:1), Any Craps 2/3/12 (7:1), Hardways 4/6/8/10 (7:1 for 4/10, 9:1 for
  6/8; lose on 7 or the easy way). Pass/Don't Pass go down on the come-out
  only and are locked once the point is on; other bets can be cleared
  before the roll
- Tap a bet spot, tap a chip amount (10/25/50/100), shooter taps ROLL.
  Dice are server-side crypto random; all payouts computed server-side.
  Point marker, roll history, and running chip counts shown
- Bots place pass/field bets and shoot on their turn
