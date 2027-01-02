# Spliit in Taut

A port of [Spliit](https://github.com/spliit-app/spliit), the open-source app for sharing expenses, to
[Taut](https://github.com/arazorda/taut). The goal is an app that looks and works like the original and is faster
and lighter.

**This is work in progress.** 46 of the original's 48 browser tests pass against it.

| Works | Missing |
| --- | --- |
| Create and edit a group | Deleting a group |
| Add, edit, repeat, search and delete expenses | Saving the default splitting options |
| Other currencies, for expenses and for repayments | Scanning a QR code to add a group |
| All four ways to split | |
| Balances and repayments, "mark as paid" | |
| Install as an app, read opened groups offline | |
| Statistics | |
| The original's 28 languages, light and dark theme | |
| Sharing a group by link or QR code | |
| Recent, starred and archived groups | |
| Activity, information, JSON and CSV export | |

The two tests that do not pass look for the addresses of Next.js files and of the original's own API. `e2e/offline.spec.ts`
and `e2e/list.spec.ts` test the same behaviour here. Exchange rates come from
[Frankfurter](https://frankfurter.dev), as in the original, and the browser asks for them.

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

The browser tests read the QR code with `zbarimg` (`apt install zbar-tools`).

The original's own tests also run against this app: start it, then run Playwright in a copy of the original with
`E2E_BASE_URL` set to this app.

## Files

- `src/Spliit/`: the app. `Server.tt` and `Store.tt` run on the server, `Machine.tt` is the state of the page, and
  `Split.tt`, `Money.tt`, `Rate.tt`, `Stats.tt`, `Day.tt`, `Draft.tt` and `Group.tt` hold the calculations.
- `tools/generate.ts` writes `Words.tt`, `Languages.tt`, `Tongue.tt`, `Icon.tt`, `Category.tt` and `CurrencyList.tt`
  from a copy of the original.
- `tools/styles/`: the original's Tailwind styles.

## License

MIT. The design, styles, texts, icons and pictures come from Spliit, copyright Sebastien Castiel, also MIT.
