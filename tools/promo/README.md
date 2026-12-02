# Promo clips

Renders vertical TikTok shorts from a real match: every gift lands through the
real feed, and each take waits for that gift's moment (a ghost tank's smoke, a
golden tank's first payout, a titan's launch) before it is cut.

| File | Does |
| --- | --- |
| `studio.js` | Takes the page's clock: renders frame by frame, encodes H.264, keeps a rolling window so a take already holds the build-up when its moment fires |
| `shots.js` | The shot list, one take per gift tier |
| `edit.js` | Cuts the takes, draws the captions and end card, writes the MP4 |
| `mp4.js` | A minimal MP4 writer for WebCodecs output |
| `receive.mjs` | Writes what the page produces to disk |

## Make a clip

1. `npm run dev`, and in a second terminal: `node tools/promo/receive.mjs`
2. Open `http://localhost:5173/live?world=off&seed=4242&advisor=local&gifts=off`
   in Chrome or Edge, and in the console:

   ```js
   const { Studio } = await import('/tools/promo/studio.js');
   const shots = await import('/tools/promo/shots.js');
   await shots.shootAll(new Studio(), { warmup: 300 });   // a few minutes
   ```

   Takes land in `tools/promo/out/takes/`, each with a contact sheet (`.png`).
   Do not edit any file under `tools/promo` or `src` while it runs: the dev
   server reloads the page and the shoot is lost.

3. Cut it:

   ```js
   const { renderEdit } = await import('/tools/promo/edit.js');
   await renderEdit({ followers: 960, goal: 1000, bitrate: 7_500_000 });
   ```

   The video is `tools/promo/out/out/retroid-gifts.mp4`, with a contact sheet
   next to it. Re-running only this step is enough to change a caption, a cut,
   the running order (`EDIT` in `edit.js`) or the follower count.

`shootAll(studio, { only: ['ufo'] })` reshoots one take.
