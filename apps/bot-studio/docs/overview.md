# bot-studio

Up Bot Studio (epic `up-bots`): the separate site where people make and run
bots. Sign in with your Up mobile number; make a bot (its `@…bot` name and
whether it answers with code or with AI); set its photo, profile and command
menu; set a webhook or use `getUpdates`; see the token once, make a new one,
or delete the bot.

It is a single-page app (Vite, React) served as Workers static assets at
`up-bot-studio-<env>.cookpool.workers.dev`, and it talks only to that
environment's api-edge with the same bearer session the messenger uses.
