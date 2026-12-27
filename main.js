// Port of bburky/playnite-playlist (ISC) to Heronite.
const PAGE_SIZE = 40;

const load = async (ctx) => (await ctx.call("storage.get", { key: "playlist" })) ?? [];

const mark = (ctx, gameKey, value) =>
  ctx.call("data.setGame", { gameKey, key: "queued", value });

const publishShelf = (ctx, keys) =>
  ctx.call("data.publishList", { list: "playlist", gameKeys: keys });

async function save(ctx, keys) {
  await ctx.call("storage.set", { key: "playlist", value: keys });
  await publishShelf(ctx, keys);
}

async function add(ctx, key) {
  const keys = await load(ctx);
  if (!keys.includes(key)) await save(ctx, [...keys, key]);
  await mark(ctx, key, true);
}

async function remove(ctx, key) {
  await save(ctx, (await load(ctx)).filter((k) => k !== key));
  await mark(ctx, key, false);
}

export async function onCommand({ command, args }, ctx) {
  const key = args?.gameKey;
  if (!key) return;
  if (command === "add") await add(ctx, key);
  if (command === "remove") await remove(ctx, key);
  await ctx.call("ui.notify", {
    message: command === "add" ? "Added to Playlist" : "Removed from Playlist",
  });
}

export async function onEvent({ name }, ctx) {
  const keys = await load(ctx);
  if (name !== "games.changed") {
    for (const key of keys) await mark(ctx, key, true);
  }
  await publishShelf(ctx, keys);
}

// Up and down step over the neighbor on screen, so a saved game the library
// is not showing never turns a click into a no-op.
function move(keys, key, how, neighbor) {
  const from = keys.indexOf(key);
  if (from < 0) return keys;
  const next = keys.filter((k) => k !== key);
  const near = next.indexOf(neighbor);
  const to = {
    top: 0,
    bottom: next.length,
    up: near < 0 ? from - 1 : near,
    down: near < 0 ? from + 1 : near + 1,
  }[how];
  next.splice(Math.max(0, to), 0, key);
  return next;
}

const clean = (text) =>
  String(text).replace(/[\p{Cc}\p{Cf}]/gu, "").slice(0, 110) || "Untitled";

const playtime = (mins) =>
  !mins ? "Not played" : mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h ${mins % 60} min`;

export async function onSurface({ state, msg }, ctx) {
  let page = state?.page ?? 0;
  // Row actions are "<verb>-<index>" into the keys as last drawn.
  const shown = state?.shown ?? [];
  // A select sends its row in "name", a button in "action".
  const [verb, index] = String(msg?.name ?? msg?.action ?? "").split("-");
  const key = shown[Number(index)];

  if (verb === "prev") page -= 1;
  if (verb === "next") page += 1;
  if (key) {
    if (verb === "play") await ctx.call("launch.start", { key });
    if (verb === "remove") await remove(ctx, key);
    if (["top", "up", "down", "bottom"].includes(verb)) {
      await save(ctx, move(await load(ctx), key, verb, shown[Number(index) + (verb === "up" ? -1 : 1)]));
    }
    if (verb === "status") {
      await ctx.call("games.applyBatch", {
        label: "Set status from Playlist",
        changes: [{ gameKey: key, status: msg.value }],
      });
    }
  }

  // Games the library can't answer for (uninstalled from a store, hidden)
  // stay saved, so they come back in place if they return.
  const games = [];
  for (const k of await load(ctx)) {
    const game = await ctx.call("games.get", { key: k });
    if (game) games.push(game);
  }

  const statuses = await ctx.call("games.statuses", {});
  const options = statuses.map((s) => ({ value: s.id, label: clean(s.name) }));

  const pages = Math.max(1, Math.ceil(games.length / PAGE_SIZE));
  page = Math.min(Math.max(page, 0), pages - 1);
  const visible = games.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  const button = (action, label, extra) => ({ type: "button", action, label, variant: "ghost", ...extra });

  const body = visible.map((game, i) => {
    const position = page * PAGE_SIZE + i;
    return {
      type: "card",
      children: [
        {
          type: "row",
          children: [
            { type: "text", text: `#${position + 1}`},
            { type: "gameGrid", gameKeys: [game.key] },
          ],
        },
        {
          type: "row",
          children: [
            { type: "text", text: `Playtime: ${playtime(game.playtimeMins)}${game.installed ? "" : " (not installed)"}`}
          ],
        },
        {
          type: "row",
          wrap: true,
          children: [
            button(`play-${position}`, game.installed ? "Play" : "Install", { variant: "primary" }),
            button(`top-${position}`, "Move to top", { disabled: position === 0 }),
            button(`up-${position}`, "Up", { disabled: position === 0 }),
            button(`down-${position}`, "Down", { disabled: position === games.length - 1 }),
            button(`bottom-${position}`, "Move to bottom", { disabled: position === games.length - 1 }),
            button(`remove-${position}`, "Remove", { confirm: "Remove this game from the playlist?" }),
          ],
        },
      ],
    };
  });

  if (!games.length) {
    body.push({
      type: "empty",
      title: "Your playlist is empty",
      detail: "Right-click a game in the library and choose Add to Playlist.",
    });
  }
  if (pages > 1) {
    body.push({
      type: "row",
      children: [
        button("prev", "Previous", { disabled: page === 0 }),
        { type: "text", text: `Page ${page + 1} of ${pages}` },
        button("next", "Next", { disabled: page === pages - 1 }),
      ],
    });
  }

  // Heronite keeps a page alive once opened, so it has to poll for games added
  // from the library. Only the opening turn and each tick start a timer, which
  // keeps it to a single chain however often you click.
  const effects = !msg || msg.action === "tick"
    ? [{ effect: "schedule", delay_ms: 1500, action: "tick" }]
    : [];

  return {
    effects,
    surface: { kind: "page", title: "Playlist", body },
    state: { page, shown: games.map((g) => g.key) },
  };
}
