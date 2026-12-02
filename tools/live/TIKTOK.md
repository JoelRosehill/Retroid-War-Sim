# TikTok LIVE gifts and phone notifications

Real TikTok gifts reach the battlefield through `tiktok_bridge.py`, built on
[isaackogan/TikTokLive](https://github.com/isaackogan/TikTokLive). The same bridge
sends a push notification to your phone through [ntfy](https://ntfy.sh) for gifts
and follows.

## One-time setup

1. **Python 3.10 or newer.** Then install the library:

   ```bash
   npm run tiktok:install
   ```

2. **The ntfy app** on your phone (Android / iOS), and subscribe to a topic.
   Topics on ntfy.sh are public — anyone who knows the name can read it — so pick
   something long and unguessable, e.g. `retroid-7f3k9q2m`.

## Run it

```bash
npm run world -- --user your_tiktok_name --ntfy retroid-7f3k9q2m
```

The world server starts the bridge and restarts it if it crashes. The bridge
waits while you are offline (it checks every 30 seconds) and connects as soon as
you go live.

Check the whole chain without going live — this sends a few fake gifts and a follow
into the game, and two test notifications to your phone:

```bash
npm run world -- --tiktok-selftest --ntfy retroid-7f3k9q2m
```

Or run the bridge on its own, without the game:

```bash
npm run tiktok -- --user your_tiktok_name --ntfy-topic retroid-7f3k9q2m
```

## What you get on your phone

- **Big gifts** (500 coins and up) arrive immediately, at high priority.
- **Everything else** — small gifts and follows — is collected and sent as one
  digest every 20 seconds, e.g. *"12 gifts and 3 follows on your live"* with the
  top gifters. A busy stream would otherwise hit ntfy.sh's rate limits and bury
  your phone.

Tuning, all optional. Use the flag with `npm run tiktok --`, or the environment
variable when the world server starts the bridge for you:

| Flag | Environment | Default | What it does |
| --- | --- | --- | --- |
| `--ntfy-instant` | `NTFY_INSTANT` | 500 | coins at which a gift notifies on its own |
| `--ntfy-interval` | `NTFY_INTERVAL` | 20 | seconds between digests |
| `--no-follow-notify` | `NTFY_NO_FOLLOWS=1` | off | gifts only |
| `--no-gift-notify` | `NTFY_NO_GIFTS=1` | off | follows only |
| `--ntfy-server` | `NTFY_SERVER` | `https://ntfy.sh` | a self-hosted ntfy |
| `--ntfy-token` | `NTFY_TOKEN` | — | access token for a protected topic |
| `--sign-key` | `EULER_API_KEY` | — | Euler Stream key for higher signing limits |

`--ntfy` on the world server also accepts a full URL for a self-hosted server:
`--ntfy https://ntfy.example.com/my-topic`.

## How gifts are counted

Combo gifts (a Rose tapped ten times) are forwarded once, when the combo ends,
with the final count — forwarding each tap would pay for the same gift ten
times. The gift's name picks the side and the tier (see `src/live/Gifts.ts`);
a gift the table does not know goes to a side chosen from the sender's name.
