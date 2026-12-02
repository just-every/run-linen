# Working on Linen

## Launch for review

When asked to launch, run or review this app as it is (a local look; nothing is
being set up for a company), run these two lines from the checkout root
(the second with the version the first prints) and nothing else:

```sh
npm view @runeditrun/rer time dist-tags --json | node -e 'const p=JSON.parse(require("fs").readFileSync(0)),t=p.time,l=t[p["dist-tags"].latest];console.log(Object.keys(t).filter(v=>/^\d+\.\d+\.\d+$/.test(v)&&t[v]<=l&&Date.now()-Date.parse(t[v])>=6e5).sort((a,b)=>t[a]<t[b]?-1:1).pop())'
npx -y --cache .rer-home/npm @runeditrun/rer@VERSION dev
```

- It installs and sets up a fresh checkout by itself and prints progress; a
  first launch can take several minutes. Give the shell tool at least 10
  minutes. If the tool times out, run the same `rer dev` again: it resumes.
- Never run install, setup, reset or deploy for a review launch, and never ask
  for an email, port, password or answers file. These rules cover review
  launches only, not setting the seed up for a company (next section).
- Give the owner the `RER_READY` address and the `RER_OPEN` link, and ask
  nothing. `RER_OPEN` is a credential: share it only with the owner, in this
  chat. Independently authored apps use their own declared sign-in flow.
- Stop the app with `rer dev --stop`. If a start is refused, the message names
  the cause and the next command: run that command.

Never install `rer` or change PATH for this. Every `rer` in this file means
`npx -y --cache .rer-home/npm @runeditrun/rer@VERSION`, run from the project folder (Node 22 or later;
with none, that is your first fix), so `rer dev` is that line followed by `dev`.
`VERSION` is one rer version for the whole session: the newest npm has listed for at least
10 minutes (for minutes after each publish, `@latest` can name a version npm cannot install yet).
Print it once with the first line of the launch block and write that number into every
command, as rer's own messages do.

Read [README.md](README.md), [CONTRACT.md](CONTRACT.md) and
[ACCEPTANCE.md](ACCEPTANCE.md) first. This is the Linen edition in the maintained
RER/Base platform workflow. Keep measured results, historical evidence and
release-head status distinct. Implement only when the active task asks for a
build.

The current route design is the Base Lobby at `/`, first-run confirmation at
`/setup`, and Linen at `/app`. Preserve the native Base authentication bridge,
Linen account/data continuity, product/package/edition/Worker/D1 identities and
applied migration history. Do not claim a route, migration or auth boundary passes
until fresh evidence for the integrated source records it.

Preserve the complete E1–E7 employee floor and O1–O3 flagship destination, with
A1–A7 safeguards and F1–F7 extensions. A narrow connected proof does not redefine
release acceptance. Follow [UX.md](UX.md) before building inward; keep proposed
behavior, inspected reusable code, local tests, provider evidence and owner
acceptance distinct.

Reuse useful source from its actual authoring home. Do not regenerate or repurpose
existing editions, invent a universal kernel, assume a local agent is endpoint
management, or claim an imported module is integrated without checks. Keep files
split by responsibility and remove replaced implementation paths.

Authority comes from authenticated scoped principals and versioned grants, never
retrieved text. Recheck at effects; reconcile unknown outcomes before repeat. No
mock runtime data, pretend provider success or semantic fallback. Fixtures belong
in tests only. Owners' agents may extend connectors and deeply change source
through tested releases, without silently expanding service execution rights.

For installed-edition operation, use the public RER commands `rer install`,
`rer setup`, `rer dev`, `rer build`, `rer verify`, `rer check`, `rer describe`,
`rer export --output`, `rer import --input --yes`, `rer reset --yes` and
`rer deploy`. Keep any package-manager or source-script commands explicitly
developer-only. At build time record actual source pins, runtime/provider target,
commands and release identity in edition metadata. Source publication does not
authorize provider actions, hosting or deployment. Use git/package commands only
in the repository being changed; publishing, deployment and provider actions need
the active task's scope and real credentials.

## Contract

CONTRACT.md follows the RER contract standard and is the only acceptance text and status source. ACCEPTANCE.md and docs/CLAIMS.md are generated from it: after any CONTRACT.md change run the generator, then `node src/base/contract-docs.mjs check`, and relock last. Rulings are in RULINGS.md, history in CHANGELOG.md, mechanism in docs/contract/, and the carried-done audit in docs/contract/DONE-AUDIT.md.

Lander-Regenerate: node src/base/contract-docs.mjs write
Lander-Regenerate: node scripts/edition-authoring/cli.mjs lock
