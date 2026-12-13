// food chain (먹이사슬 / 食物鏈) — Season 2 (룰 브레이커) Episode 1 Main Match
// Pure rule-engine pieces, kept in their own module (rather than exported from worker.js) so local test
// scripts can import them directly — the Workers entry module must only export `default` and Durable
// Object classes, extra named exports there crash the runtime ("not of type function or ExportedHandler").
export const FC_ZONES = {
  field: { zh: "原野", emoji: "🌾" },
  river: { zh: "河流", emoji: "🌊" },
  sky: { zh: "天空", emoji: "☁️" },
  forest: { zh: "森林", emoji: "🌲" },
};
// rank: 1=highest (獅子) ... 5=all prey share the same bottom rank, incl. the 4-animal coalition and the
// "follower" roles (mouse/crocodile bird/crow) whose win condition just mirrors another role's outcome
export const FC_ROLE_DEFS = {
  lion: { zh: "獅子", emoji: "🦁", home: "field", rank: 1, hungerLimit: 1, blocked: ["sky"], category: "predator" },
  hyena: { zh: "鬣狗", emoji: "🐺", home: "field", rank: 4, hungerLimit: 3, blocked: ["sky"], category: "predator" },
  snake: { zh: "蛇", emoji: "🐍", home: "forest", rank: 5, category: "prey", special: "snake" },
  chameleon: { zh: "變色龍", emoji: "🦎", home: "forest", rank: 5, category: "prey", special: "chameleon" },
  eagle: { zh: "老鷹", emoji: "🦅", home: "sky", rank: 3, hungerLimit: null, category: "predator" },
  crocodile: { zh: "鱷魚", emoji: "🐊", home: "river", rank: 2, hungerLimit: 2, category: "predator" },
  mouse: { zh: "老鼠", emoji: "🐭", home: "forest", rank: 5, blocked: ["sky"], category: "prey", followRole: "lion" },
  crocodilebird: { zh: "鱷魚鳥", emoji: "🐦", home: "river", rank: 5, category: "prey", followRole: "crocodile" },
  crow: { zh: "烏鴉", emoji: "🐦‍⬛", home: "sky", rank: 5, category: "prey", special: "crow" },
  rabbit: { zh: "兔子", emoji: "🐰", home: "forest", rank: 5, category: "prey", coalition: true },
  otter: { zh: "水獺", emoji: "🦦", home: "river", rank: 5, category: "prey", coalition: true },
  mallard: { zh: "綠頭鴨", emoji: "🦆", home: "sky", rank: 5, category: "prey", coalition: true },
  deer: { zh: "鹿", emoji: "🦌", home: "field", rank: 5, category: "prey", coalition: true },
};
// add-order used to pick a role subset for fewer than the full 13 players — earliest entries are the
// "unique mechanic" roles kept down to the 6-player floor, coalition members (interchangeable "survive"
// win condition) are added last one at a time so every player count from 6-13 is playable
export const FC_ROLE_ORDER = [
  "lion",
  "hyena",
  "snake",
  "chameleon",
  "eagle",
  "crocodile",
  "mouse",
  "crocodilebird",
  "crow",
  "rabbit",
  "otter",
  "mallard",
  "deer",
];
export const FC_MIN_PLAYERS = 6;
export const FC_TOTAL_ROUNDS = 4;

export function buildFoodChainRoles(playerCount) {
  const n = Math.max(FC_MIN_PLAYERS, Math.min(FC_ROLE_ORDER.length, playerCount));
  const roles = FC_ROLE_ORDER.slice(0, n);
  return roles.sort(() => Math.random() - 0.5);
}

export function fcCoalitionAlive(players) {
  return [...players.values()].filter((p) => p.fcAlive && FC_ROLE_DEFS[p.fcRole]?.coalition);
}

// pure win-condition check, used both live (for UI hints, if ever needed) and at game end — takes the full
// players map plus a roleId->playerId lookup so "follower" roles (mouse/crocodile bird/crow) can resolve
// the role they depend on without re-walking the whole game
export function fcRoleWins(roleId, players, roleOwner) {
  const ownerId = roleOwner[roleId];
  if (!ownerId) return false;
  const p = players.get(ownerId);
  const def = FC_ROLE_DEFS[roleId];
  if (def.special === "crow") {
    const guess = p.fcCrowGuess;
    if (!guess || guess === "crow" || !roleOwner[guess]) return false;
    return fcRoleWins(guess, players, roleOwner);
  }
  if (roleId === "hyena") {
    const lionId = roleOwner["lion"];
    const lion = lionId ? players.get(lionId) : null;
    return lion ? !lion.fcAlive : false;
  }
  if (roleId === "snake") {
    // scaled proportionally to player count so smaller games keep the same ~69% (9-of-13) bar
    const total = players.size;
    const deaths = [...players.values()].filter((pl) => !pl.fcAlive).length;
    return deaths >= Math.ceil((total * 9) / 13);
  }
  if (def.followRole) {
    return fcRoleWins(def.followRole, players, roleOwner);
  }
  // everyone else (lion/crocodile/eagle/chameleon/coalition four): plain survive-to-the-end
  return !!p.fcAlive;
}
