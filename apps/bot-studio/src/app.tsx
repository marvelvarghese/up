import * as React from "react";
import type { BotAiView, BotWebhookInfo, OwnedBot, BotCommand } from "@saas/contracts/bots";
import type { Up } from "@saas/sdk";
import { client, codeOf, problemOf, saveToken, savedToken, where } from "./api";

// ── Routing: #/ (my bots), #/new, #/bot/<id>/<tab> ────────────────────────

type Route = { page: "bots" } | { page: "new" } | { page: "bot"; id: string; tab: Tab };
const TABS = ["overview", "commands", "behaviour", "token"] as const;
type Tab = (typeof TABS)[number];
const TAB_LABELS: Record<Tab, string> = { overview: "Profile", commands: "Commands", behaviour: "Behaviour", token: "Token" };

function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  if (parts[0] === "new") return { page: "new" };
  if (parts[0] === "bot" && parts[1]) {
    const tab = (TABS as readonly string[]).includes(parts[2] ?? "") ? (parts[2] as Tab) : "overview";
    return { page: "bot", id: parts[1], tab };
  }
  return { page: "bots" };
}

function useRoute(): Route {
  const [route, setRoute] = React.useState(() => parseRoute(location.hash));
  React.useEffect(() => {
    const on = () => setRoute(parseRoute(location.hash));
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

const go = (hash: string) => {
  location.hash = hash;
};

// ── Small pieces ───────────────────────────────────────────────────────────

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="field">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

function Problem({ message }: { message: string | null }) {
  return message ? (
    <p className="problem" role="alert" data-testid="problem">
      {message}
    </p>
  ) : null;
}

function Copy({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = React.useState(false);
  return (
    <button
      type="button"
      className="secondary"
      onClick={() =>
        void navigator.clipboard.writeText(text).then(
          () => setDone(true),
          () => setDone(false),
        )
      }
    >
      {done ? "Copied" : label}
    </button>
  );
}

function BotPhoto({ up, bot, size = 48 }: { up: Up; bot: Pick<OwnedBot, "photo" | "displayName">; size?: 48 | 72 }) {
  const [url, setUrl] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!bot.photo) return setUrl(null);
    let made: string | null = null;
    void up.bots.photo(bot.photo.url).then((p) => {
      if (!p.bytes) return;
      made = URL.createObjectURL(new Blob([p.bytes], { type: p.contentType ?? "image/jpeg" }));
      setUrl(made);
    });
    return () => {
      if (made) URL.revokeObjectURL(made);
    };
  }, [up, bot.photo]);
  return (
    <span className={`avatar s${size}`} aria-hidden>
      {url ? <img src={url} alt="" /> : bot.displayName.slice(0, 1).toUpperCase()}
    </span>
  );
}

// ── Sign in: the same mobile-number sign-in as the messenger (up-phone) ──

function SignIn({ onToken }: { onToken: (token: string) => void }) {
  const up = React.useMemo(() => client(null), []);
  const [phone, setPhone] = React.useState("+");
  const [challenge, setChallenge] = React.useState<{ id: string; masked: string; debugCode?: string } | null>(null);
  const [code, setCode] = React.useState("");
  const [name, setName] = React.useState("");
  const [needsName, setNeedsName] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);

  const start = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const r = await up.auth.phoneStart({ phone: phone.replace(/[\s()-]/g, "") });
      setChallenge({ id: r.challengeId, masked: r.maskedPhone, ...(r.delivery.code && where.env !== "prod" ? { debugCode: r.delivery.code } : {}) });
    } catch (err) {
      setProblem(problemOf(err));
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    if (!challenge) return;
    setBusy(true);
    setProblem(null);
    try {
      const r = await up.auth.phoneVerify({ challengeId: challenge.id, code, ...(needsName ? { displayName: name } : {}) });
      onToken(r.token);
    } catch (err) {
      if (codeOf(err) === "display_name_required") setNeedsName(true);
      else setProblem(problemOf(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="narrow" data-testid="studio-sign-in">
      <h1>Up Bot Studio</h1>
      <p className="muted">Make and run bots for Up. Sign in with your Up account's mobile number.</p>
      {!challenge ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void start();
          }}
        >
          <Field label="Mobile number" hint="With its country code, like +44 7700 900123">
            <input type="tel" inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} data-testid="studio-phone" />
          </Field>
          <Problem message={problem} />
          <button type="submit" disabled={busy} data-testid="studio-phone-next">
            Text me a code
          </button>
        </form>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void verify();
          }}
        >
          <p className="muted">We texted a code to {challenge.masked}.</p>
          {challenge.debugCode && (
            <p className="note" data-testid="studio-debug-code">
              Test environment — code: <code>{challenge.debugCode}</code>
            </p>
          )}
          <Field label="Code">
            <input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} data-testid="studio-code" />
          </Field>
          {needsName && (
            <Field label="Your name" hint="This number has no Up account yet; this makes one.">
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={64} data-testid="studio-name" />
            </Field>
          )}
          <Problem message={problem} />
          <button type="submit" disabled={busy || code.length !== 6} data-testid="studio-code-next">
            Sign in
          </button>
          <button type="button" className="link" onClick={() => setChallenge(null)}>
            Wrong number?
          </button>
        </form>
      )}
    </main>
  );
}

// ── My bots ────────────────────────────────────────────────────────────────

function BotList({ up }: { up: Up }) {
  const [bots, setBots] = React.useState<OwnedBot[] | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);
  React.useEffect(() => {
    up.bots.listMine().then(
      (r) => setBots(r.bots),
      (err) => setProblem(problemOf(err)),
    );
  }, [up]);
  return (
    <main data-testid="studio-bots">
      <header className="row">
        <h1>My bots</h1>
        <button type="button" onClick={() => go("#/new")} data-testid="studio-new">
          New bot
        </button>
      </header>
      <Problem message={problem} />
      {bots && bots.length === 0 && <p className="muted">You have no bots yet. Make one: it takes a name and a minute.</p>}
      <ul className="cards">
        {(bots ?? []).map((bot) => (
          <li key={bot.id}>
            <a href={`#/bot/${bot.id}/overview`} className="card" data-testid="studio-bot-card">
              <BotPhoto up={up} bot={bot} />
              <span>
                <strong>{bot.displayName}</strong>
                <span className="muted"> @{bot.username}</span>
                <span className="muted small block">
                  {bot.kind === "ai" ? "AI bot" : "Bot with code"} · {bot.commands.length} commands
                  {bot.status === "suspended" ? " · suspended" : ""}
                </span>
              </span>
            </a>
          </li>
        ))}
      </ul>
    </main>
  );
}

// ── New bot ────────────────────────────────────────────────────────────────

function TokenReveal({ token, username }: { token: string; username: string }) {
  return (
    <div className="token" data-testid="studio-token">
      <p>
        <strong>This is @{username}'s token.</strong> Keep it secret: anyone with it controls the bot. It is shown now and
        never again; you can make a new one under Token.
      </p>
      <div className="row">
        <code className="grow">{token}</code>
        <Copy text={token} />
      </div>
      <p className="muted small">
        Use it with the Bot API, as with Telegram's: <code>{where.api}/bot&lt;token&gt;/getMe</code>
      </p>
    </div>
  );
}

function NewBot({ up }: { up: Up }) {
  const [username, setUsername] = React.useState("");
  const [displayName, setDisplayName] = React.useState("");
  const [kind, setKind] = React.useState<"code" | "ai">("code");
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [made, setMade] = React.useState<{ bot: OwnedBot; token: string } | null>(null);

  const create = async () => {
    setBusy(true);
    setProblem(null);
    try {
      setMade(await up.bots.create({ username: username.trim(), displayName: displayName.trim(), kind }));
    } catch (err) {
      setProblem(problemOf(err));
    } finally {
      setBusy(false);
    }
  };

  if (made) {
    return (
      <main className="narrow" data-testid="studio-made">
        <h1>@{made.bot.username} is ready</h1>
        <TokenReveal token={made.token} username={made.bot.username} />
        <p>
          People open it at <a href={`${where.console}/b/${made.bot.username}`}>{`${where.console}/b/${made.bot.username}`}</a>.
        </p>
        <button type="button" onClick={() => go(`#/bot/${made.bot.id}/overview`)}>
          Set it up
        </button>
      </main>
    );
  }

  return (
    <main className="narrow" data-testid="studio-new-form">
      <a href="#/" className="link">
        ← My bots
      </a>
      <h1>New bot</h1>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <Field label="Name" hint="What people see: Weather, Support, Quiz Master">
          <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={64} data-testid="studio-display-name" />
        </Field>
        <Field label="Username" hint="Its @name, 5 to 32 letters, digits or _, ending in “bot”: WeatherBot, quiz_bot">
          <input value={username} onChange={(e) => setUsername(e.target.value.replace(/^@/, ""))} maxLength={32} autoCapitalize="none" spellCheck={false} data-testid="studio-username" />
        </Field>
        <fieldset className="choice">
          <legend className="label">How it answers</legend>
          <label>
            <input type="radio" checked={kind === "code"} onChange={() => setKind("code")} /> With my code, through the Bot API
          </label>
          <label>
            <input type="radio" checked={kind === "ai"} onChange={() => setKind("ai")} data-testid="studio-kind-ai" /> With AI (Claude), no code
          </label>
        </fieldset>
        <Problem message={problem} />
        <button type="submit" disabled={busy || !username || !displayName} data-testid="studio-create">
          Create bot
        </button>
      </form>
    </main>
  );
}

// ── A bot ──────────────────────────────────────────────────────────────────

function Overview({ up, bot, onChange }: { up: Up; bot: OwnedBot; onChange: (bot: OwnedBot) => void }) {
  const [displayName, setDisplayName] = React.useState(bot.displayName);
  const [about, setAbout] = React.useState(bot.about);
  const [description, setDescription] = React.useState(bot.description);
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [saved, setSaved] = React.useState(false);
  const link = `${where.console}/b/${bot.username}`;

  const save = async () => {
    setBusy(true);
    setProblem(null);
    setSaved(false);
    try {
      onChange((await up.bots.update(bot.id, { displayName, about, description })).bot);
      setSaved(true);
    } catch (err) {
      setProblem(problemOf(err));
    } finally {
      setBusy(false);
    }
  };

  const upload = async (file: File | undefined) => {
    if (!file) return;
    if (file.type !== "image/jpeg" && file.type !== "image/webp") return setProblem("Choose a JPEG or WebP image.");
    if (file.size > 65_536) return setProblem("Choose an image of at most 64 KB.");
    try {
      onChange((await up.bots.setPhoto(bot.id, file, file.type)).bot);
    } catch (err) {
      setProblem(problemOf(err));
    }
  };

  return (
    <section data-testid="studio-overview">
      <div className="row">
        <BotPhoto up={up} bot={bot} size={72} />
        <label className="secondary button">
          {bot.photo ? "Change photo" : "Add a photo"}
          <input type="file" accept="image/jpeg,image/webp" hidden onChange={(e) => void upload(e.target.files?.[0])} data-testid="studio-photo" />
        </label>
        {bot.photo && (
          <button type="button" className="link" onClick={() => void up.bots.deletePhoto(bot.id).then((r) => onChange(r.bot))}>
            Remove
          </button>
        )}
      </div>
      <Field label="Link" hint="Anyone signed in to Up opens the bot here. Add ?start=… to pass a payload to /start.">
        <div className="row">
          <code className="grow">{link}</code>
          <Copy text={link} />
        </div>
      </Field>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field label="Name">
          <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={64} data-testid="studio-edit-name" />
        </Field>
        <Field label="About" hint="One line on its profile, up to 120 characters">
          <input value={about} onChange={(e) => setAbout(e.target.value)} maxLength={120} data-testid="studio-about" />
        </Field>
        <Field label="Description" hint="Shown before someone presses Start, up to 512 characters">
          <textarea rows={4} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={512} data-testid="studio-description" />
        </Field>
        <Problem message={problem} />
        <button type="submit" disabled={busy} data-testid="studio-save">
          Save
        </button>
        {saved && <span className="muted"> Saved.</span>}
      </form>
    </section>
  );
}

function Commands({ up, bot, onChange }: { up: Up; bot: OwnedBot; onChange: (bot: OwnedBot) => void }) {
  const [rows, setRows] = React.useState<BotCommand[]>(bot.commands.length ? bot.commands : [{ command: "start", description: "Start the bot" }]);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [saved, setSaved] = React.useState(false);
  const set = (i: number, patch: Partial<BotCommand>) => setRows(rows.map((r, j) => (i === j ? { ...r, ...patch } : r)));
  const save = async () => {
    setProblem(null);
    setSaved(false);
    try {
      const r = await up.bots.setCommands(bot.id, { commands: rows.filter((c) => c.command.trim()) });
      onChange({ ...bot, commands: r.commands });
      setSaved(true);
    } catch (err) {
      setProblem(problemOf(err));
    }
  };
  return (
    <section data-testid="studio-commands">
      <p className="muted">The menu people see when they type “/” in a chat with the bot. Your code (or the AI) gets the command as a message.</p>
      {rows.map((row, i) => (
        <div className="row" key={i}>
          <span className="slash">/</span>
          <input value={row.command} onChange={(e) => set(i, { command: e.target.value.toLowerCase() })} placeholder="command" maxLength={32} data-testid="studio-command" />
          <input className="grow" value={row.description} onChange={(e) => set(i, { description: e.target.value })} placeholder="What it does" maxLength={256} data-testid="studio-command-description" />
          <button type="button" className="link" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label={`Remove /${row.command}`}>
            Remove
          </button>
        </div>
      ))}
      <button type="button" className="secondary" onClick={() => setRows([...rows, { command: "", description: "" }])} disabled={rows.length >= 100} data-testid="studio-add-command">
        Add a command
      </button>
      <Problem message={problem} />
      <button type="button" onClick={() => void save()} data-testid="studio-save-commands">
        Save menu
      </button>
      {saved && <span className="muted"> Saved.</span>}
    </section>
  );
}

function Behaviour({ up, bot }: { up: Up; bot: OwnedBot }) {
  const [info, setInfo] = React.useState<BotWebhookInfo | null>(null);
  const [url, setUrl] = React.useState("");
  const [secret, setSecret] = React.useState("");
  const [problem, setProblem] = React.useState<string | null>(null);
  React.useEffect(() => {
    up.bots.getWebhook(bot.id).then(
      (r) => {
        setInfo(r);
        setUrl(r.url ?? "");
      },
      (err) => setProblem(problemOf(err)),
    );
  }, [up, bot.id]);
  const save = async (next: string | null) => {
    setProblem(null);
    try {
      const r = await up.bots.setWebhook(bot.id, { url: next, ...(secret ? { secretToken: secret } : {}) });
      setInfo(r);
      setUrl(r.url ?? "");
      setSecret("");
    } catch (err) {
      setProblem(problemOf(err));
    }
  };
  if (bot.kind === "ai") return <AiBehaviour up={up} bot={bot} />;
  return (
    <section data-testid="studio-behaviour">
      <p className="muted">
        Your code gets what people send either by asking (<code>getUpdates</code>) or by Up posting it to a webhook. Messages with bots
        aren't end-to-end encrypted: your code reads them.
      </p>
      <Field label="Webhook URL" hint="HTTPS, a public name, port 443, 80, 88 or 8443. Leave it empty to use getUpdates.">
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://bot.example.com/up" data-testid="studio-webhook-url" />
      </Field>
      <Field label="Secret token" hint={info?.hasSecret ? "One is set. Type a new one to replace it." : "Sent in X-Up-Bot-Api-Secret-Token on every delivery, so your server knows it's Up."}>
        <input value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" data-testid="studio-webhook-secret" />
      </Field>
      <Problem message={problem} />
      <div className="row">
        <button type="button" onClick={() => void save(url.trim() || null)} data-testid="studio-save-webhook">
          {url.trim() ? "Save webhook" : "Use getUpdates"}
        </button>
        {info?.url && (
          <button type="button" className="secondary" onClick={() => void save(null)}>
            Remove webhook
          </button>
        )}
      </div>
      {info && (
        <dl className="facts" data-testid="studio-webhook-info">
          <dt>Waiting to be delivered</dt>
          <dd>{info.pending}</dd>
          {info.lastError && (
            <>
              <dt>Last error</dt>
              <dd>
                {info.lastError} {info.lastErrorAt && <span className="muted">({new Date(info.lastErrorAt).toLocaleString()})</span>}
              </dd>
            </>
          )}
        </dl>
      )}
    </section>
  );
}

const MODELS = [
  { id: "claude-opus-5-5", label: "Claude Opus 5.5 — the most capable" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 — fast and capable" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5 — fastest, cheapest" },
];

/** An AI bot's persona, knowledge, model, effort and key, and a playground to try it (BT-6). */
function AiBehaviour({ up, bot }: { up: Up; bot: OwnedBot }) {
  const [ai, setAi] = React.useState<BotAiView | null>(null);
  const [form, setForm] = React.useState<Omit<BotAiView, "key" | "lastError" | "lastErrorAt"> | null>(null);
  const [apiKey, setApiKey] = React.useState("");
  const [problem, setProblem] = React.useState<string | null>(null);
  const [saved, setSaved] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [chat, setChat] = React.useState<{ from: "user" | "bot"; text: string }[]>([]);
  const [say, setSay] = React.useState("");

  const take = (view: BotAiView) => {
    setAi(view);
    setForm({
      model: view.model,
      systemPrompt: view.systemPrompt,
      greeting: view.greeting,
      knowledge: view.knowledge,
      memoryTurns: view.memoryTurns,
      effort: view.effort,
    });
  };
  React.useEffect(() => {
    up.bots.getAi(bot.id).then(
      (r) => take(r.ai),
      (err) => setProblem(problemOf(err)),
    );
  }, [up, bot.id]);

  if (!form || !ai) return <section className="muted">{problem ?? "Loading…"}</section>;
  const set = (patch: Partial<typeof form>) => {
    setSaved(false);
    setForm({ ...form, ...patch });
  };

  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      take((await up.bots.setAi(bot.id, form)).ai);
      setSaved(true);
    } catch (err) {
      setProblem(problemOf(err));
    } finally {
      setBusy(false);
    }
  };

  const saveKey = async () => {
    setBusy(true);
    setProblem(null);
    try {
      take((await up.bots.setAiKey(bot.id, apiKey.trim())).ai);
      setApiKey("");
    } catch (err) {
      setProblem(problemOf(err));
    } finally {
      setBusy(false);
    }
  };

  const tryIt = async () => {
    const next = [...chat, { from: "user" as const, text: say.trim() }];
    setChat(next);
    setSay("");
    setBusy(true);
    try {
      const r = await up.bots.playground(bot.id, next);
      setChat([...next, { from: "bot", text: r.reply }]);
    } catch (err) {
      setChat([...next, { from: "bot", text: `(${problemOf(err)})` }]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section data-testid="studio-ai">
      <p className="muted">
        This bot answers with Claude, on your own Anthropic API key: Up never pays for or sees your usage. Messages with bots aren't end-to-end
        encrypted; they go to Anthropic to be answered.
      </p>
      <h2>API key</h2>
      {ai.key ? (
        <p data-testid="studio-ai-key-set">
          A key ending in <code>{ai.key.last4}</code> is set.{" "}
          <button type="button" className="link" onClick={() => void up.bots.deleteAiKey(bot.id).then((r) => take(r.ai))}>
            Remove it
          </button>
        </p>
      ) : (
        <p className="muted">No key yet: the bot says it isn't set up.</p>
      )}
      <div className="row">
        <input
          className="grow"
          type="password"
          autoComplete="off"
          placeholder="sk-ant-…"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          data-testid="studio-ai-key"
        />
        <button type="button" disabled={busy || !apiKey.trim()} onClick={() => void saveKey()} data-testid="studio-ai-key-save">
          {ai.key ? "Replace key" : "Save key"}
        </button>
      </div>
      <p className="hint">Checked with Anthropic, then stored encrypted. It is never shown again, to you or anyone.</p>
      {ai.lastError && (
        <p className="problem" data-testid="studio-ai-error">
          Last problem: {ai.lastError}
        </p>
      )}

      <h2>Persona</h2>
      <Field label="Model">
        <select value={form.model} onChange={(e) => set({ model: e.target.value })} data-testid="studio-ai-model">
          {MODELS.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Instructions" hint="Who the bot is and how it answers. Up adds that it's a bot in a chat and should be brief.">
        <textarea rows={6} maxLength={20000} value={form.systemPrompt} onChange={(e) => set({ systemPrompt: e.target.value })} data-testid="studio-ai-prompt" />
      </Field>
      <Field label="Greeting" hint="Sent when someone presses Start, without calling Claude. Optional.">
        <textarea rows={2} maxLength={4096} value={form.greeting} onChange={(e) => set({ greeting: e.target.value })} data-testid="studio-ai-greeting" />
      </Field>
      <Field label="Knowledge" hint="Facts it answers from: opening hours, a menu, an FAQ. Up to 200,000 characters; cached, so it's cheap after the first message.">
        <textarea rows={8} maxLength={200000} value={form.knowledge} onChange={(e) => set({ knowledge: e.target.value })} data-testid="studio-ai-knowledge" />
      </Field>
      <div className="row">
        <Field label="Memory" hint="How many earlier messages it sees">
          <input type="number" min={0} max={100} value={form.memoryTurns} onChange={(e) => set({ memoryTurns: Number(e.target.value) })} />
        </Field>
        <Field label="Effort" hint="Low is quick; high thinks harder">
          <select value={form.effort} onChange={(e) => set({ effort: e.target.value as typeof form.effort })} data-testid="studio-ai-effort">
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
          </select>
        </Field>
      </div>
      <Problem message={problem} />
      <button type="button" disabled={busy} onClick={() => void save()} data-testid="studio-ai-save">
        Save
      </button>
      {saved && <span className="muted"> Saved.</span>}

      <h2>Playground</h2>
      <p className="muted">Try it as people will. Uses your key; nothing here is shown to anyone.</p>
      <div className="playground" data-testid="studio-playground">
        {chat.map((m, i) => (
          <p key={i} className={m.from === "user" ? "bubble mine" : "bubble"}>
            {m.text}
          </p>
        ))}
      </div>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (say.trim()) void tryIt();
        }}
      >
        <input className="grow" value={say} onChange={(e) => setSay(e.target.value)} placeholder="Ask it something" data-testid="studio-playground-input" />
        <button type="submit" disabled={busy || !say.trim() || !ai.key}>
          Send
        </button>
        {chat.length > 0 && (
          <button type="button" className="link" onClick={() => setChat([])}>
            Clear
          </button>
        )}
      </form>
    </section>
  );
}

function Token({ up, bot, onDeleted }: { up: Up; bot: OwnedBot; onDeleted: () => void }) {
  const [token, setToken] = React.useState<string | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);
  return (
    <section data-testid="studio-token-tab">
      <p className="muted">
        The token's public half is <code>{bot.number}</code>. The rest was shown when the bot was made. If it leaked or was lost, make a new
        one: the old one stops working at once.
      </p>
      {token ? (
        <TokenReveal token={token} username={bot.username} />
      ) : (
        <button
          type="button"
          onClick={() => {
            if (!confirm(`Make a new token for @${bot.username}? The old one stops working at once.`)) return;
            up.bots.rotateToken(bot.id).then(
              (r) => setToken(r.token),
              (err) => setProblem(problemOf(err)),
            );
          }}
          data-testid="studio-rotate"
        >
          Make a new token
        </button>
      )}
      <Problem message={problem} />
      <h2>Delete the bot</h2>
      <p className="muted">Its name is freed, its token stops working and its chats end. This can't be undone.</p>
      <button
        type="button"
        className="danger"
        onClick={() => {
          if (prompt(`Type ${bot.username} to delete it`) !== bot.username) return;
          up.bots.delete(bot.id).then(onDeleted, (err) => setProblem(problemOf(err)));
        }}
        data-testid="studio-delete"
      >
        Delete @{bot.username}
      </button>
    </section>
  );
}

function BotPage({ up, id, tab }: { up: Up; id: string; tab: Tab }) {
  const [bot, setBot] = React.useState<OwnedBot | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);
  React.useEffect(() => {
    up.bots.get(id).then(
      (r) => setBot(r.bot),
      (err) => setProblem(problemOf(err)),
    );
  }, [up, id]);
  if (problem) return <main><Problem message={problem} /></main>;
  if (!bot) return <main className="muted">Loading…</main>;
  return (
    <main data-testid="studio-bot">
      <a href="#/" className="link">
        ← My bots
      </a>
      <header className="row">
        <BotPhoto up={up} bot={bot} />
        <span>
          <h1>{bot.displayName}</h1>
          <span className="muted">@{bot.username}</span>
        </span>
      </header>
      <nav className="tabs" role="tablist">
        {TABS.map((t) => (
          <a key={t} href={`#/bot/${bot.id}/${t}`} role="tab" aria-selected={tab === t} className={tab === t ? "tab active" : "tab"} data-testid={`studio-tab-${t}`}>
            {TAB_LABELS[t]}
          </a>
        ))}
      </nav>
      {tab === "overview" && <Overview up={up} bot={bot} onChange={setBot} />}
      {tab === "commands" && <Commands up={up} bot={bot} onChange={setBot} />}
      {tab === "behaviour" && <Behaviour up={up} bot={bot} />}
      {tab === "token" && <Token up={up} bot={bot} onDeleted={() => go("#/")} />}
    </main>
  );
}

// ── The app ────────────────────────────────────────────────────────────────

export function App() {
  const [token, setToken] = React.useState<string | null>(() => savedToken());
  const up = React.useMemo(() => client(token), [token]);
  const route = useRoute();
  const signOut = React.useCallback(() => {
    saveToken(null);
    setToken(null);
  }, []);

  // A session the server no longer accepts: sign in again.
  React.useEffect(() => {
    if (!token) return;
    up.auth.getSession().catch((err) => {
      if (codeOf(err) === "unauthenticated") signOut();
    });
  }, [up, token, signOut]);

  if (!token) {
    return (
      <SignIn
        onToken={(t) => {
          saveToken(t);
          setToken(t);
        }}
      />
    );
  }

  return (
    <>
      <div className="bar">
        <a href="#/" className="brand">
          Up Bot Studio
        </a>
        <span className="env">{where.env}</span>
        <button type="button" className="link" onClick={signOut} data-testid="studio-sign-out">
          Sign out
        </button>
      </div>
      {route.page === "bots" && <BotList up={up} />}
      {route.page === "new" && <NewBot up={up} />}
      {route.page === "bot" && <BotPage key={route.id} up={up} id={route.id} tab={route.tab} />}
    </>
  );
}
