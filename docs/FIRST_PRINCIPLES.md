# Computer use from first principles

## What is computer use?

A person wants a change in some system: a contact in the CRM, a refund issued, a flight booked, a number read off a dashboard. The computer is in the way. Today's agents copy the person: look at the screen, move the mouse, type, look again. They automate the *human's* side of the interface.

That is the wrong layer to automate. The screen exists because people need pixels. An agent doesn't.

## What is a browser?

Peel a web app apart and there are five layers:

| Layer | What it is | Who it is for |
|---|---|---|
| Pixels | The rendered frame | Human eyes |
| Input | Mouse, keyboard, focus, scroll | Human hands |
| DOM / JS | Structure, labels, app state, event handlers | The page's own code |
| **Network** | **HTTP requests: the actual operations** (`POST /contacts`, `POST /contacts/42/notes`) | **The server** |
| Session | Cookies, CSRF tokens, storage | Authority: who is allowed to do what |

Only the network layer changes anything. Every click, field and spinner above it exists to help a human produce a few HTTP requests. Creating a contact with a note in our fixture CRM is **8 UI actions** but **2 requests**.

So:

> **The UI is documentation for the API. Read it once.**

A screenshot agent rereads that documentation, pixel by pixel, every time it does the task, then reverse-engineers what to click from it. For a one-off task, that's fine. For the 100th onboarding of the week it's absurd. The 100th run should cost what the work costs: two HTTP requests.

## The tiers

```
            first time                  next times                 forever after
 task ──► interpreter (model) ──► compiled UI habit ──► induced API program
          reads the UI,           replays the clicks,     calls the site's own
          drives it, while        guarded, no model       operations directly, in
          the network is          (~2 s per item)         the user's own session,
          recorded                                        N at a time (~20 ms/item)
              ▲                          │                         │
              └──── guard fails ◄────────┴──── guard fails ◄───────┘
                 (re-learn from the UI, re-induce the API)
```

1. **Interpreter.** A model reads a compact semantic snapshot (not pixels), acts by element id, batches actions, and waits on real page events instead of fixed sleeps. Meanwhile every fetch/XHR exchange and every session token on the page is recorded.
2. **API induction** (`src/network/induce.ts`). Each value in each recorded request is explained, in order:
   - a **task parameter** (`"Ada Lovelace"` was typed into the form) → `{{p:name}}`;
   - a value from an **earlier response** (the new contact's id in the next URL) → `{{s0:id}}`;
   - a **session token** (the CSRF meta tag, a hidden input, a readable cookie) → `{{t:csrf-token}}`;
   - otherwise, a constant.

   Only the requests that matter are kept: the writes, the request whose response holds the answer, and whatever they depend on. The answer is located in a response, including inside arrays ("the record whose `name` equals the `name` parameter") and inside sentences ("Its contact ID is `{{value}}`"). This is programming by demonstration, with the UI as the demonstration and HTTP as the target language.
3. **Execution** (`src/network/execute.ts`). The program runs **inside the page** with `fetch(…, {credentials: "same-origin"})`. It has exactly the authority the UI has, from the same cookies and origin, and tokens are re-read fresh from the DOM. A batch of N items is one `page.evaluate` running a worker pool.
4. **Guards and deoptimisation.** Every response is checked for its status class, its expected keys or array shape, and that every needed value is present. A failure stops that item and sends it back through the UI. The successful UI run re-induces the program, and the rest of the batch continues on the new API.

## Why this is a different curve, not a better constant

A model-driven agent's cost grows with **UI steps × tasks × tokens per look**, and the look grows with context on long runs. Here, cost grows with **distinct UI-learning events**. Those are paid once per task family, and again only when the site actually changes.

Measured on 100 onboardings (`npm run bench:workflow -- --policy claude --n 100`, Claude Opus 5.5 for the teach step; the CRM fixture adds 40 ms of server latency per request):

| | Wall time | Model calls | Model $ | UI actions | Records correct |
|---|---|---|---|---|---|
| **scu (this repo)** | **22.9 s** | **8** | **$0.043** | 40 | **100/100** |
| Claude computer use *(estimated)* | ~61 min | ~500 | ~$8.80 | ~800 | — |
| Browser Use *(estimated)* | ~130 min | ~1,100 | ~$11.22 | ~800 | — |

The estimates multiply turns per item by per-turn cost and time **measured on our own WebVoyager held-out run** (same model, same machine). They are lower bounds: long sessions grow the context every turn, and the one-action-per-look loop compounds errors over 800 steps.

Inside the run:

- **Teach** (1 item): the model drives the UI. 11.4 s, $0.037, 8 actions.
- **Compiled UI replay** (3 items): our previous fast path. 2.4 s per item, no policy turns.
- **API tier** (76 items, 8 concurrent): **17 ms per item**, 0 model calls, 2 requests each. That is 137x faster than UI replay.
- **UI redesigned** (10 items): the API tier doesn't notice, because a renamed button is not an API change.
- **API moved to `/api/v2`** (10 items): the first item's guard trips on HTTP 410. That one item goes back through the UI and the API is re-learned; the other 9 run on `/api/v2`.

## What this does not claim (yet)

- **The fixture is ours.** Real apps add GraphQL, request signing computed in JavaScript, per-request nonces, idempotency keys and rate limits. The inducer handles JSON, form and text bodies, path and query dataflow, and DOM/cookie tokens. Signed requests would need the page's own signing function, called in-page (next step).
- **Not yet measured on third-party apps.** The right benchmark is one built from repeated task templates on real web apps. WebArena's GitLab, shopping-admin and forum sites fit, because their tasks are instances of templates.
- **Writes at N× concurrency are still writes.** The batch is bounded (default 8 concurrent). Destructive operations should get explicit commit points. That is on the roadmap as the reversible substrate.
- **It never goes around anything.** The API tier runs in the user's own logged-in page, sends only requests that page itself sent, and stops at the first guard failure. It doesn't touch bot walls, auth, or anything the UI couldn't do.

## Where it goes next

- **Library programs, not just traces.** Induce from several runs and generalise loops ("for each row, …") and branches.
- **Call the page's own code.** For apps whose requests are signed or built in JS, find the function the UI calls and call it with new arguments. That is one layer above the network, still below the UI.
- **Read tier for analytics.** For tasks like "what's the total of …", the induced read program returns structured JSON. The model then reasons over data, not screenshots.
- **Shared programs.** One person's demonstration becomes everyone's API, guarded so it stays correct when the site changes.
