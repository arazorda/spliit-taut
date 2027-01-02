# Spliit in Taut

A port of [Spliit](https://github.com/spliit-app/spliit), the open-source app for sharing expenses, to
[Taut](https://github.com/arazorda/taut). The goal is an app that looks and works like the original and is faster
and lighter.

**This is work in progress.** 30 of the original's 48 browser tests pass against it.

| Works | Missing |
| --- | --- |
| Create and edit a group | Statistics |
| Add, edit, repeat, search and delete expenses | Other currencies, for expenses and for repayments |
| All four ways to split | Install as an app, offline page |
| Balances and repayments, "mark as paid" | Share, language and theme menus |
| Recent, starred and archived groups | Deleting a group |
| Activity, information, JSON and CSV export | Default splitting options |

## Run it

You need Bun, Node 22 or later, PostgreSQL 18 and `tautc`. The Taut repository must be next to this one, in
`../../taut` (see `taut.toml`).

```sh
bun install
TAUTC=/path/to/tautc TAUT_STD=/path/to/taut/std ./build.sh
DATABASE_URL=postgresql://user:password@127.0.0.1:5432/spliit bun dist/start.mjs
```

`node dist/start.mjs` works too. The app creates its tables when it starts. Optional settings: `PORT` (3000) and
`ORIGIN` (`http://localhost:<PORT>`).

## Test it

```sh
tautc test                                         # the calculations
npx playwright test -c e2e/playwright.config.ts    # the browser, against E2E_BASE_URL and DATABASE_URL
```

The original's own tests also run against this app: start it, then run Playwright in a copy of the original with
`E2E_BASE_URL` set to this app.

## Files

- `src/Spliit/`: the app. `Server.tt` and `Store.tt` run on the server, `Machine.tt` is the state of the page, and
  `Split.tt`, `Money.tt`, `Day.tt`, `Draft.tt` and `Group.tt` hold the calculations.
- `tools/generate.ts` writes `Words.tt`, `Icon.tt`, `Category.tt` and `CurrencyList.tt` from a copy of the original.
- `tools/styles/`: the original's Tailwind styles.

## License

MIT. The design, styles, texts, icons and pictures come from Spliit, copyright Sebastien Castiel, also MIT.
