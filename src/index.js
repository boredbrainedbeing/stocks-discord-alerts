const DAY_MOVE = 5;  // % vs yesterday's close
const BUY_MOVE = 10; // % vs your buy price

const label = (symbol) => symbol.replace(/\.NS$/, "").replace(/\.BO$/, " (BSE)");
const GREEN = 0x2ecc71, RED = 0xe74c3c, BLUE = 0x3498db, GREY = 0x95a5a6;
const card = (description, color) => ({ embeds: [{ description: description.slice(0, 4000), color }] });
const money = (n) => `${n >= 0 ? "+" : "-"}₹${Math.abs(n).toFixed(2)}`;
const istDate = (d) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

async function getQuote(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1d`;
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!res.ok) throw new Error(`Yahoo returned ${res.status}`);
  const meta = (await res.json()).chart.result[0].meta;
  return {
    price: meta.regularMarketPrice,
    prevClose: meta.chartPreviousClose,
    date: istDate(new Date(meta.regularMarketTime * 1000)),
  };
}

async function send(env, content, color = GREY) {
  const res = await fetch(env.DISCORD_WEBHOOK_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(card(content, color)),
  });
  if (!res.ok) throw new Error(`Discord returned ${res.status}`);
}

// Sends a message only if this key has not been alerted before
async function alertOnce(env, key, message, color) {
  const seen = await env.DB.prepare("SELECT 1 FROM alerts WHERE id = ?").bind(key).first();
  if (seen) return;
  await send(env, message, color);
  await env.DB.prepare("INSERT OR IGNORE INTO alerts (id) VALUES (?)").bind(key).run();
}

async function check(env) {
  const today = istDate(new Date());
  const { results } = await env.DB.prepare("SELECT symbol, avg_price FROM holdings").all();
  const watched = (await env.DB.prepare("SELECT symbol, price FROM watchlist").all()).results;
  const owned = new Set(results.map((r) => r.symbol));
  const tracked = [
    ...results.map((r) => ({ symbol: r.symbol, base: r.avg_price, kind: "buy", since: "your buy price" })),
    ...watched.filter((w) => !owned.has(w.symbol))
      .map((w) => ({ symbol: w.symbol, base: w.price, kind: "watch", since: "where you started watching" })),
  ];
  for (const { symbol, base, kind, since } of tracked) {
    try {
      const q = await getQuote(symbol);
      if (q.date !== today) continue; // holiday or old price

      const name = label(symbol);
      const day = ((q.price - q.prevClose) / q.prevClose) * 100;
      const total = ((q.price - base) / base) * 100;

      if (Math.abs(day) >= DAY_MOVE) {
        await alertOnce(env, `${symbol}|day|${today}`,
          `🚨 **${name}** ${day > 0 ? "📈" : "📉"} ${day.toFixed(1)}% today (now ₹${q.price}). Check the news.`, day > 0 ? GREEN : RED);
      }
      if (Math.abs(total) >= BUY_MOVE) {
        const direction = total > 0 ? "up" : "down";
        await alertOnce(env, `${symbol}|${kind}|${direction}|${base.toFixed(2)}`,
          `**${name}** is ${direction} ${Math.abs(total).toFixed(1)}% from ${since} (now ₹${q.price}).`, total > 0 ? GREEN : RED);
      }
    } catch (err) {
      console.log(symbol, err.message);
    }
  }
}

const text = (name) => ({ type: 3, name, description: "Type a company name", required: true, autocomplete: true });
const num = (name, description) => ({ type: 10, name, description, required: true, min_value: 0.01 });
const TRADE = [text("stock"), num("qty", "Number of shares"), num("price", "Price per share")];
const COMMANDS = [
  { name: "buy", description: "Record a purchase", options: TRADE },
  { name: "sell", description: "Record a sale", options: TRADE },
  { name: "holdings", description: "Your shares with current profit/loss" },
  { name: "pnl", description: "Profit/loss from shares you have sold" },
  { name: "watch", description: "Add a share to your watchlist", options: [text("stock")] },
  { name: "unwatch", description: "Remove a share from your watchlist", options: [text("stock")] },
  { name: "watchlist", description: "Show your watched shares" },
];

async function isFromDiscord(request, body, publicKey) {
  const signature = request.headers.get("x-signature-ed25519");
  const timestamp = request.headers.get("x-signature-timestamp");
  if (!signature || !timestamp) return false;
  const bytes = (hex) => Uint8Array.from(hex.match(/../g), (h) => parseInt(h, 16));
  const key = await crypto.subtle.importKey("raw", bytes(publicKey), { name: "Ed25519" }, false, ["verify"]);
  return crypto.subtle.verify("Ed25519", key, bytes(signature), new TextEncoder().encode(timestamp + body));
}

// /holdings looks up every price, so it answers after a short "thinking..." message
async function showHoldings(env, token) {
  const { results } = await env.DB.prepare("SELECT * FROM holdings ORDER BY symbol").all();
  let invested = 0, now = 0;
  const lines = await Promise.all(results.map(async (r) => {
    try {
      const { price } = await getQuote(r.symbol);
      const cost = r.qty * r.avg_price, gain = r.qty * price - cost;
      invested += cost;
      now += cost + gain;
      return `${gain >= 0 ? "🟢" : "🔴"} **${label(r.symbol)}** ${r.qty} @ ₹${r.avg_price.toFixed(2)} → ₹${price} (${money(gain)}, ${(gain / cost * 100).toFixed(1)}%)`;
    } catch {
      return `⚪ **${label(r.symbol)}** ${r.qty} @ ₹${r.avg_price.toFixed(2)} (no price)`;
    }
  }));
  const total = now - invested;
  const text = results.length
    ? `${lines.join("\n")}\n\n**Invested ₹${invested.toFixed(2)} → now ₹${now.toFixed(2)} (${money(total)})**`
    : "You have no shares saved yet.";
  await fetch(`https://discord.com/api/v10/webhooks/${env.APP_ID}/${token}/messages/@original`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(card(text, total >= 0 ? GREEN : RED)),
  });
}

async function showWatchlist(env, token) {
  const { results } = await env.DB.prepare("SELECT * FROM watchlist ORDER BY symbol").all();
  const lines = await Promise.all(results.map(async (r) => {
    try {
      const q = await getQuote(r.symbol);
      const day = (q.price / q.prevClose - 1) * 100, since = (q.price / r.price - 1) * 100;
      return `${day >= 0 ? "🟢" : "🔴"} **${label(r.symbol)}** ₹${q.price} (day ${day.toFixed(1)}%, since added ${since.toFixed(1)}%)`;
    } catch {
      return `⚪ **${label(r.symbol)}** (no price)`;
    }
  }));
  await fetch(`https://discord.com/api/v10/webhooks/${env.APP_ID}/${token}/messages/@original`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(card(lines.join("\n") || "Your watchlist is empty.", BLUE)),
  });
}

// Choices shown while typing: your shares for /sell, a company search for /buy
async function suggest(env, command, typed) {
  if (command === "sell" || command === "unwatch") {
    const table = command === "sell" ? "holdings" : "watchlist";
    const { results } = await env.DB.prepare(`SELECT symbol FROM ${table} ORDER BY symbol`).all();
    return results
      .map((r) => r.symbol)
      .filter((s) => s.includes(typed.toUpperCase()))
      .slice(0, 25)
      .map((s) => ({ name: label(s), value: s }));
  }
  if (!typed) return [];
  const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(typed)}&quotesCount=20&newsCount=0`;
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!res.ok) return [];
  const { quotes = [] } = await res.json();
  return quotes
    .filter((q) => /\.(NS|BO)$/.test(q.symbol ?? ""))
    .map((q) => {
      const exchange = q.symbol.endsWith(".BO") ? "BSE" : "NSE";
      const company = q.longname || q.shortname || q.symbol;
      return { name: `${company.slice(0, 80)} (${exchange})`, value: q.symbol };
    });
}

async function runCommand(env, name, args) {
  if (name === "pnl") {
    const { results } = await env.DB.prepare(
      "SELECT symbol, SUM(gain) AS gain FROM trades WHERE side = 'sell' GROUP BY symbol ORDER BY gain DESC"
    ).all();
    if (!results.length) return "No sales recorded yet.";
    const sum = results.reduce((t, r) => t + r.gain, 0);
    const lines = results.map((r) => `${r.gain >= 0 ? "🟢" : "🔴"} ${label(r.symbol)}: ${money(r.gain)}`);
    return card(`${lines.join("\n")}\n\n**Total from sales: ${money(sum)}** (before charges)`, sum >= 0 ? GREEN : RED);
  }

  const typed = args.stock.trim().toUpperCase();
  const symbol = /\.(NS|BO)$/.test(typed) ? typed : `${typed}.NS`; // NSE unless you say .BO
  const stock = label(symbol);
  if (name === "watch") {
    try {
      const q = await getQuote(symbol);
      await env.DB.prepare("INSERT OR IGNORE INTO watchlist (symbol, price) VALUES (?, ?)").bind(symbol, q.price).run();
      return `Watching ${stock} (now ₹${q.price}).`;
    } catch (err) {
      return `Couldn't add ${stock} (${err.message}).`;
    }
  }
  if (name === "unwatch") {
    await env.DB.prepare("DELETE FROM watchlist WHERE symbol = ?").bind(symbol).run();
    return `Stopped watching ${stock}.`;
  }

  const { qty, price } = args;
  if (!(qty > 0) || !(price > 0)) return "Qty and price must be above 0.";
  const held = await env.DB.prepare("SELECT * FROM holdings WHERE symbol = ?").bind(symbol).first();

  if (name === "buy") {
    if (!held) {
      try {
        await getQuote(symbol); // catches typos in the symbol
      } catch (err) {
        return `Couldn't get a price for ${stock} (${err.message}). Check the symbol.`;
      }
    }
    const total = (held?.qty ?? 0) + qty;
    const avg = ((held?.qty ?? 0) * (held?.avg_price ?? 0) + qty * price) / total;
    await env.DB.prepare("INSERT OR REPLACE INTO holdings (symbol, qty, avg_price) VALUES (?, ?, ?)")
      .bind(symbol, total, avg).run();
    await env.DB.prepare("INSERT INTO trades (side, symbol, qty, price, gain) VALUES (?, ?, ?, ?, ?)")
      .bind("buy", symbol, qty, price, 0).run();
    return `Bought ${qty} ${stock} @ ₹${price}. You now hold ${total} @ avg ₹${avg.toFixed(2)}.`;
  }

  if (name === "sell") {
    if (!held) return `You don't have ${stock} saved.`;
    if (qty > held.qty) return `You only have ${held.qty} ${stock}.`;
    const left = held.qty - qty;
    const gain = (price - held.avg_price) * qty;
    const query = left > 0
      ? env.DB.prepare("UPDATE holdings SET qty = ? WHERE symbol = ?").bind(left, symbol)
      : env.DB.prepare("DELETE FROM holdings WHERE symbol = ?").bind(symbol);
    await query.run();
    await env.DB.prepare("INSERT INTO trades (side, symbol, qty, price, gain) VALUES (?, ?, ?, ?, ?)")
      .bind("sell", symbol, qty, price, gain).run();
    return `Sold ${qty} ${stock} @ ₹${price} (${gain >= 0 ? "profit" : "loss"} ₹${Math.abs(gain).toFixed(2)} before charges). ${left} left.`;
  }
  return "Unknown command.";
}

export default {
  async scheduled(event, env) {
    const time = new Date().toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata" });
    if (time >= "09:15" && time <= "15:40") await check(env);
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // Discord sends your slash commands here
    if (url.pathname === "/interactions" && request.method === "POST") {
      const body = await request.text();
      if (!(await isFromDiscord(request, body, env.DISCORD_PUBLIC_KEY))) {
        return new Response("Bad signature", { status: 401 });
      }
      const i = JSON.parse(body);
      if (i.type === 1) return Response.json({ type: 1 });
      const userId = i.member?.user?.id ?? i.user?.id;
      if (i.type === 4) {
        const typed = i.data.options.find((o) => o.focused)?.value ?? "";
        const choices = userId === env.MY_USER_ID ? await suggest(env, i.data.name, typed.trim()) : [];
        return Response.json({ type: 8, data: { choices } });
      }
      const args = Object.fromEntries((i.data.options ?? []).map((o) => [o.name, o.value]));
      if (userId !== env.MY_USER_ID) {
        return Response.json({ type: 4, data: { content: "This tracker is private." } });
      }
      if (i.data.name === "holdings") {
        ctx.waitUntil(showHoldings(env, i.token));
        return Response.json({ type: 5 });
      }
      if (i.data.name === "watchlist") {
        ctx.waitUntil(showWatchlist(env, i.token));
        return Response.json({ type: 5 });
      }
      const result = await runCommand(env, i.data.name, args);
      const color = typeof result !== "string" ? null
        : result.includes("(profit") ? GREEN : result.includes("(loss") ? RED
        : result.startsWith("Bought") ? BLUE : GREY;
      return Response.json({ type: 4, data: typeof result === "string" ? card(result, color) : result });
    }

    if (!env.TEST_KEY || url.searchParams.get("key") !== env.TEST_KEY) {
      return new Response("Not found", { status: 404 });
    }

    // Open /register once to create the slash commands
    if (url.pathname === "/register") {
      const res = await fetch(`https://discord.com/api/v10/applications/${env.APP_ID}/commands`, {
        method: "PUT",
        headers: { Authorization: `Bot ${env.BOT_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify(COMMANDS),
      });
      return new Response(res.ok ? "Commands registered" : `Discord returned ${res.status}: ${await res.text()}`);
    }

    // Open /test to check the webhook
    if (url.pathname === "/test") {
      await send(env, "Test OK");
      return new Response("Test message sent");
    }
    return new Response("Not found", { status: 404 });
  },
};
