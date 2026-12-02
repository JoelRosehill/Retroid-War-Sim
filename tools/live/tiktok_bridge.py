"""
TikTok LIVE -> Retroid War Sim bridge, with phone notifications over ntfy.

Connects to a TikTok LIVE room with TikTokLive (isaackogan/TikTokLive) and does
two things with what it hears:

  * prints one JSON line per event on stdout, which the world server reads and
    turns into gifts on the battlefield (see tools/live/world-server.mjs);
  * sends a push notification to your phone through ntfy for gifts and follows.

Run it on its own to try it without the game:

    python tools/live/tiktok_bridge.py --user someone_live --ntfy-topic my-secret-topic

or let the world server start it for you:

    npm run world -- --user someone_live --ntfy my-secret-topic

Why TikTokLive, of the three candidates:

  * isaackogan/TikTokLive is a maintained library (v7, 2026) with typed gift and
    follow events, proper combo ("streak") handling, and free signing through
    Euler Stream's community tier.
  * benioriginal/TikTokLive-Gift is a keypress bot rather than a library, and
    handles gifts only.
  * tiktool/tiktok-live-python needs a tik.tools API key, and its free tier
    closes the socket after two hours, which would drop a broadcast mid-stream.

Notifications are rationed on purpose. ntfy.sh throttles publishers, and a busy
stream can produce hundreds of gifts and follows a minute; a phone that buzzes
for every rose is a phone that gets muted. Big gifts go out immediately; the
rest are collected and sent as one digest every --ntfy-interval seconds.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field

# ---------------------------------------------------------------------------
# Output to the world server
# ---------------------------------------------------------------------------


def emit(kind: str, **payload) -> None:
    """One JSON line on stdout. The world server reads nothing else from us."""
    payload["type"] = kind
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def log(message: str) -> None:
    """Human-readable status goes to stderr, so it never corrupts the stream."""
    sys.stderr.write(f"[tiktok] {message}\n")
    sys.stderr.flush()


# ---------------------------------------------------------------------------
# ntfy
# ---------------------------------------------------------------------------


@dataclass
class Notice:
    kind: str  # 'gift' or 'follow'
    sender: str
    gift: str = ""
    count: int = 1
    coins: int = 0


@dataclass
class Notifier:
    """
    Sends notifications to an ntfy topic, rationed.

    Publishing is done with ntfy's JSON form (POST to the server root with the
    topic in the body) rather than with headers, because titles and names from
    TikTok are routinely emoji and non-Latin text, which HTTP headers cannot
    carry cleanly.
    """

    topic: str
    server: str = "https://ntfy.sh"
    token: str | None = None
    interval: float = 20.0
    instant_coins: int = 500
    follows: bool = True
    gifts: bool = True
    pending: list[Notice] = field(default_factory=list)
    sent: int = 0
    failed: int = 0

    def queue(self, notice: Notice) -> None:
        if notice.kind == "follow" and not self.follows:
            return
        if notice.kind == "gift" and not self.gifts:
            return
        if notice.kind == "gift" and notice.coins * notice.count >= self.instant_coins:
            # Worth a buzz on its own, straight away.
            self.publish(
                title=f"{notice.sender} sent {notice.count}x {notice.gift}",
                message=f"{notice.coins * notice.count:,} coins",
                tags=["gift", "tada"],
                priority=5 if notice.coins * notice.count >= 5000 else 4,
            )
            return
        self.pending.append(notice)

    def flush(self) -> None:
        """Send whatever has collected since the last flush as one message."""
        if not self.pending:
            return
        batch, self.pending = self.pending, []
        gifts = [n for n in batch if n.kind == "gift"]
        follows = [n for n in batch if n.kind == "follow"]

        if len(batch) == 1:
            only = batch[0]
            if only.kind == "gift":
                self.publish(
                    title=f"{only.sender} sent {only.count}x {only.gift}",
                    message=f"{only.coins * only.count:,} coins",
                    tags=["gift"], priority=3,
                )
            else:
                self.publish(
                    title=f"New follower: {only.sender}",
                    message="followed during the live",
                    tags=["heart"], priority=2,
                )
            return

        def plural(n: int, word: str) -> str:
            return f"{n} {word}{'' if n == 1 else 's'}"

        parts = []
        if gifts:
            coins = sum(n.coins * n.count for n in gifts)
            by_sender: dict[str, int] = {}
            for n in gifts:
                by_sender[n.sender] = by_sender.get(n.sender, 0) + n.coins * n.count
            top = sorted(by_sender.items(), key=lambda kv: -kv[1])[:3]
            parts.append(
                f"{plural(len(gifts), 'gift')}, {coins:,} coins. Top: "
                + ", ".join(f"{name} ({value:,})" for name, value in top)
            )
        if follows:
            names = [n.sender for n in follows]
            shown = ", ".join(names[:5]) + (f" +{len(names) - 5}" if len(names) > 5 else "")
            parts.append(f"{plural(len(follows), 'new follower')}: {shown}")

        title_bits = []
        if gifts:
            title_bits.append(plural(len(gifts), "gift"))
        if follows:
            title_bits.append(plural(len(follows), "follow"))
        self.publish(
            title=" and ".join(title_bits) + " on your live",
            message="\n".join(parts),
            tags=["gift"] if gifts else ["heart"],
            priority=3 if gifts else 2,
        )

    def publish(self, *, title: str, message: str, tags: list[str], priority: int) -> None:
        body = json.dumps({
            "topic": self.topic,
            "title": title[:250],
            "message": message[:4000],
            "tags": tags,
            "priority": priority,
        }).encode("utf-8")
        request = urllib.request.Request(
            self.server.rstrip("/") + "/", data=body, method="POST",
            headers={"Content-Type": "application/json"},
        )
        if self.token:
            request.add_header("Authorization", f"Bearer {self.token}")
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                response.read()
            self.sent += 1
        except (urllib.error.URLError, TimeoutError, OSError) as error:
            # A notification that did not go out must never take the gifts down
            # with it: the battlefield matters more than the phone.
            self.failed += 1
            log(f"ntfy publish failed ({error}); continuing")


async def notifier_loop(notifier: Notifier) -> None:
    while True:
        await asyncio.sleep(notifier.interval)
        # Publishing is blocking HTTP; keep it off the event loop so a slow ntfy
        # server cannot delay gifts reaching the game.
        await asyncio.to_thread(notifier.flush)


# ---------------------------------------------------------------------------
# TikTok
# ---------------------------------------------------------------------------

#: Seconds between checks while the account is not live.
OFFLINE_POLL = 30.0


def sender_of(user) -> str:
    """The @handle if there is one, else the display name."""
    if user is None:
        return "someone"
    return (getattr(user, "unique_id", None) or getattr(user, "nickname", None) or "someone").strip()


async def run_live(args, notifier: Notifier | None) -> None:
    try:
        from TikTokLive import TikTokLiveClient
        from TikTokLive.client.errors import UserNotFoundError, UserOfflineError
        from TikTokLive.events import ConnectEvent, DisconnectEvent, FollowEvent, GiftEvent, LiveEndEvent
    except ImportError:
        log("TikTokLive is not installed. Run: python -m pip install -r tools/live/requirements.txt")
        emit("status", state="missing-library")
        sys.exit(2)

    if args.sign_key:
        from TikTokLive.client.web.web_settings import WebDefaults
        WebDefaults.tiktok_sign_api_key = args.sign_key

    handle = args.user.lstrip("@")
    backoff = 10.0

    while True:
        client = TikTokLiveClient(unique_id=f"@{handle}")
        ended = asyncio.Event()

        @client.on(ConnectEvent)
        async def on_connect(event: ConnectEvent) -> None:
            nonlocal backoff
            backoff = 10.0
            log(f"connected to @{handle} (room {client.room_id})")
            emit("status", state="connected", user=handle, room=str(client.room_id))

        @client.on(GiftEvent)
        async def on_gift(event: GiftEvent) -> None:
            gift = event.gift
            if gift is None:
                return
            # A combo arrives as a run of events while the viewer is still
            # tapping; only the last one carries the final count. Forwarding the
            # intermediate ones would pay for the same gift several times over.
            if event.streaking:
                return
            name = getattr(gift, "name", None) or "Gift"
            coins = int(getattr(gift, "diamond_count", 0) or 0)
            count = max(1, int(event.repeat_count or 1))
            sender = sender_of(event.user)
            emit("gift", giftName=name, coins=max(1, coins), count=count, sender=sender)
            if notifier:
                notifier.queue(Notice("gift", sender, gift=name, count=count, coins=coins))

        @client.on(FollowEvent)
        async def on_follow(event: FollowEvent) -> None:
            sender = sender_of(event.user)
            emit("follow", sender=sender)
            if notifier:
                notifier.queue(Notice("follow", sender))

        @client.on(LiveEndEvent)
        async def on_end(event: LiveEndEvent) -> None:
            log("the live has ended")
            emit("status", state="ended", user=handle)
            ended.set()

        @client.on(DisconnectEvent)
        async def on_disconnect(event: DisconnectEvent) -> None:
            emit("status", state="disconnected", user=handle)
            ended.set()

        try:
            await client.start(fetch_live_check=True)
            await ended.wait()
        except UserOfflineError:
            # Not an error, just early: poll steadily rather than backing off, so
            # the game picks the stream up within half a minute of going live.
            log(f"@{handle} is not live; checking again in {int(OFFLINE_POLL)}s")
            emit("status", state="offline", user=handle)
            await asyncio.sleep(OFFLINE_POLL)
            backoff = 10.0
            continue
        except UserNotFoundError:
            log(f"@{handle} does not exist; check the username")
            emit("status", state="not-found", user=handle)
            backoff = max(backoff, 300.0)
        except Exception as error:  # the signing service, the network, TikTok itself
            log(f"connection failed: {type(error).__name__}: {error}; retrying in {int(backoff)}s")
            emit("status", state="error", user=handle, error=f"{type(error).__name__}: {error}")
        finally:
            try:
                await client.disconnect()
            except Exception:
                pass

        await asyncio.sleep(backoff)
        backoff = min(backoff * 1.5, 120.0)


async def run_selftest(notifier: Notifier | None) -> None:
    """
    Emit a small fixed script of events through the same path as the real thing.

    For checking the plumbing — the game receiving gifts, the phone buzzing —
    without needing somebody to be live.
    """
    emit("status", state="connected", user="selftest", room="0")
    script = [
        ("gift", "SELFTEST_VIEWER", "Rose", 1, 5),
        ("follow", "SELFTEST_FAN", "", 0, 0),
        ("gift", "SELFTEST_VIEWER", "Perfume", 20, 1),
        ("gift", "SELFTEST_BIG", "Galaxy", 1000, 1),
    ]
    for kind, sender, gift, coins, count in script:
        if kind == "gift":
            emit("gift", giftName=gift, coins=coins, count=count, sender=sender)
            if notifier:
                notifier.queue(Notice("gift", sender, gift=gift, count=count, coins=coins))
        else:
            emit("follow", sender=sender)
            if notifier:
                notifier.queue(Notice("follow", sender))
        await asyncio.sleep(0.2)
    if notifier:
        await asyncio.to_thread(notifier.flush)
    emit("status", state="selftest-done")


def main() -> None:
    parser = argparse.ArgumentParser(description="TikTok LIVE gifts and follows -> game + phone")
    parser.add_argument("--user", help="TikTok username of the live to join (with or without @)")
    parser.add_argument("--ntfy-topic", default=os.environ.get("NTFY_TOPIC"),
                        help="ntfy topic to notify; also read from NTFY_TOPIC")
    parser.add_argument("--ntfy-server", default=os.environ.get("NTFY_SERVER", "https://ntfy.sh"))
    parser.add_argument("--ntfy-token", default=os.environ.get("NTFY_TOKEN"),
                        help="access token for a protected topic; also read from NTFY_TOKEN")
    # Every tuning option has an environment twin, so it also works when the
    # world server starts this bridge and only passes the topic along.
    parser.add_argument("--ntfy-interval", type=float,
                        default=float(os.environ.get("NTFY_INTERVAL", "20")),
                        help="seconds between digests of small gifts and follows")
    parser.add_argument("--ntfy-instant", type=int,
                        default=int(os.environ.get("NTFY_INSTANT", "500")),
                        help="gifts worth at least this many coins notify immediately")
    parser.add_argument("--no-follow-notify", action="store_true",
                        default=os.environ.get("NTFY_NO_FOLLOWS") == "1")
    parser.add_argument("--no-gift-notify", action="store_true",
                        default=os.environ.get("NTFY_NO_GIFTS") == "1")
    parser.add_argument("--sign-key", default=os.environ.get("EULER_API_KEY"),
                        help="optional Euler Stream key for higher signing limits")
    parser.add_argument("--selftest", action="store_true",
                        help="emit a few fake events instead of connecting to TikTok")
    args = parser.parse_args()

    if not args.selftest and not args.user:
        parser.error("--user is required (or use --selftest)")

    notifier = None
    if args.ntfy_topic:
        notifier = Notifier(
            topic=args.ntfy_topic, server=args.ntfy_server, token=args.ntfy_token,
            interval=args.ntfy_interval, instant_coins=args.ntfy_instant,
            follows=not args.no_follow_notify, gifts=not args.no_gift_notify,
        )
        log(f"notifying ntfy topic '{args.ntfy_topic}' on {args.ntfy_server}")

    async def run() -> None:
        tasks = []
        if notifier and not args.selftest:
            tasks.append(asyncio.create_task(notifier_loop(notifier)))
        try:
            if args.selftest:
                await run_selftest(notifier)
            else:
                await run_live(args, notifier)
        finally:
            for task in tasks:
                task.cancel()
            if notifier:
                await asyncio.to_thread(notifier.flush)

    try:
        asyncio.run(run())
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    # Line-buffered, UTF-8 output whatever the console's code page is: gift
    # names and usernames are routinely emoji and non-Latin scripts.
    try:
        sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)
        sys.stderr.reconfigure(encoding="utf-8", line_buffering=True)
    except AttributeError:
        pass
    main()
