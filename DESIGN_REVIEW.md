# IRON WALL design review

Date: 2026-08-22  
Scope: Gift 8 / IRON WALL in the fixed 1080×1920 TikTok live view

## Executive summary

IRON WALL now reads as a distinct rolling fortress rather than an invisible
multiplier. The activation owns the centre of the live picture, the persistent
steel-blue hex shells remain readable behind the broadcast overlay, and real
damage produces shield flares, ripples, sparks, and ricochets. The existing
AIMBOT lifecycle is reused for donor credit, countdown, extension, and MAX.

No blocker or major visual issue remains against the supplied brief.

## Brief checklist

- [x] Donor + IRON WALL activation callout
- [x] Deep synthesized steel clang/thrum on activation
- [x] Army-wide staggered shields-up clamp wave
- [x] Steel-blue per-unit protection, distinct from red AIMBOT and orange RAGE
- [x] Directional shield flare, ripple, sparks, and ricochet on real hits
- [x] Larger reaction only when halving the hit kept the unit alive
- [x] Shared icon/countdown/donor badge
- [x] Shared `+EXTENDED` and `MAX` feedback through the 60-second cap
- [x] Unchanged x0.5 damage, 20-second grant, and 60-second cap
- [x] Bounded rendering and hit-effect budgets for large armies

## Visual hierarchy and identity

- The centred callout is the primary activation beat; the donor and promise
  (`HALF DAMAGE TAKEN`) read before the battlefield returns to priority.
- The shield glyph and cool steel-blue palette create redundant identity, so the
  buff is not communicated by colour alone.
- Faceted hex shells and a moving pale facet read as plating/energy shielding,
  not as AIMBOT's reticles or RAGE's hot ground aura.
- Vehicle shell radius follows hit radius, avoiding undersized tank plating.

## Responsive and broadcast review

- 1280×800 desktop: fixed 9:16 capture stays centred and the MAX state remains
  legible at the seam.
- 768×1024 tablet: callout, `+EXTENDED`, donor badge, and protected formations
  remain clear at the denser scale.
- 375×812 phone: the authored 9:16 picture remains intact; expected letterboxing
  appears because the test viewport is taller than the broadcast frame.
- The bottom safety area remains unobstructed for TikTok chrome.

## Interaction and lifecycle

Verified through the real simulated operator path (`Admin → Gifts → Panther
Paws`) into the authoritative world and replicated `/live` client. Fresh grant,
repeat extension, MAX, expiry, and a later fresh grant all reset correctly. A
fresh lifecycle is no longer mislabeled `+EXTENDED`.

Web Audio still follows browser autoplay rules: if the live page has not received
a gesture, the newest clang is queued and plays on the first interaction. The
visual activation never waits for audio.

## Performance

- Persistent protection is one Pixi `Graphics` batch with a global 140-shell cap.
- Both protected armies share that cap; unused capacity is reclaimed by the
  other side.
- Shells sample evenly across each formation and reuse point buffers, avoiding
  per-frame polygon-array churn.
- Shield hits use a global 18-event burst / 36-events-per-second bucket plus a
  four-event heavy reserve replenished at three per second.
- Replica damage coalesces to at most one shield flare per damaged unit per
  15 Hz snapshot and ignores cosmetic client-only shots.

## Evidence

- `screenshots/iron-wall-live-desktop-1280.png`
- `screenshots/iron-wall-live-tablet-768.png`
- `screenshots/iron-wall-live-mobile-375.png`
- `screenshots/iron-wall-activation.png`
- `screenshots/iron-wall-hit-reaction.png`

## Follow-up severity

- Blocker: none
- Major: none
- Minor: none required for this brief
- Optional: carry authoritative impact direction over the snapshot protocol if
  future presentation work needs replica ricochets to match an exact muzzle.

---

# GOLDEN TANK design review

Date: 2026-08-22  
Scope: Gift 9 / GOLDEN TANK in the fixed 1080×1920 TikTok live view

## Executive summary

GOLDEN TANK now reads as a paid-for battlefield hero rather than an ordinary
Heavy Tank behind a gift ticker. The exact existing chassis and weapons are
unchanged; the gift adds a baked bullion finish, crown/team marks, donor serial,
lifetime hero stats, arrival/death presentation, and reconnect-safe identity.

No blocker or major visual issue remains against the supplied brief. The review
did catch the first card stack intersecting the activation strap; cards now live
in a dedicated rail below the upper gift carousel, and the duplicate generic
ticker copy has been removed.

## Brief checklist

- [x] One canonical Heavy Tank per Corgi or Boxing Gloves gift
- [x] Exact Heavy Tank HP, armour, speed, weapons, cadence, and population cost
- [x] Immediate donor-named inbound acknowledgement
- [x] Baked gold palette, crown crest, narrow team mark, glint, and three wear states
- [x] Persistent donor nameplate with match-local Roman serial
- [x] Up to three pooled hero cards with health, kills, honours, and overflow count
- [x] Actual-damage, kill, structure, survival, fallen, and survived accounting
- [x] Sparse authoritative replication, late join, reconnect, and replay identity
- [x] Gold muzzle/impact/cook-off accents without a parallel combat system
- [x] Explicit population-full Reserve result with the unchanged +120 treasury fallback
- [x] Reduced-motion-safe reveal and bounded 40-hero presentation

## Visual hierarchy and identity

- The donor-named armour strap is the sole primary arrival message; the generic
  feed no longer repeats the same sentence underneath it.
- Persistent cards sit below the upper gift rail, clear of both the activation
  lane and the centre-seam score/ticker system.
- Gold is communicated by value, crown silhouette, bronze wear, and team stripe,
  rather than by hue alone. Ordinary Heavy Tanks retain their original sprites.
- Three health-driven baked wear states keep the tank readable as the same hero
  while normal smoke and cook-off continue to communicate damage and death.

## Responsive and broadcast review

- 1280×800 desktop: the centred 9:16 program remains intact; callout, cards,
  serial plate, and reveal remain readable within the narrow program column.
- 768×1024 tablet: the broadcast fills the height, three cards stay clear of the
  activation strap, and the summoned tank remains framed in the lower army view.
- 375×812 phone: the authored 9:16 picture letterboxes vertically as expected;
  card pooling, overflow, hero plate, and callout remain inside the program.
- The bottom 30% safety contract remains free of broadcast UI for TikTok chrome.

## Interaction and lifecycle

Verified through the real operator path (`Admin → Gifts → Corgi`) into the
authoritative server and replicated `/live` page. Multiple gifts produced I, II,
III… serials, while the focused probe verifies donor/team isolation, successful-
body-only allocation, population reserve, death cleanup, reconnect, and reset in
a fresh World.

Audio is synthesized lazily and follows browser autoplay rules; visual arrival
never waits for sound. Rapid premium arrivals coalesce their salute audio while
each paid-for tank still receives its own identity and result.

## Performance

- Gold/wear art is baked once; a live hero uses the normal hull and turret sprite
  count with texture swaps at the 60% and 30% health thresholds.
- Battlefield nameplates and cards are pooled. Forty living heroes allocate no
  new rows during the measured run and cost 0.184 ms/frame headlessly.
- Identity travels as sparse hero rows rather than repeating donor strings in
  every unit row at 15 Hz.
- Muzzle, reveal, impact, and cook-off accents reuse the existing pooled effect
  system; reduced motion suppresses the travelling glint.

## Evidence

- `screenshots/golden-tank-1280x800.jpg`
- `screenshots/golden-tank-768x1024.jpg`
- `screenshots/golden-tank-375x812.jpg`

## Follow-up severity

- Blocker: none
- Major: none
- Minor: none required for this brief
- Optional: author a recorded brass/diesel sample later if the project adds an
  asset-backed audio pipeline; the current synthesis already supplies the cue.

---

# OVERCLOCK design review

Date: 2026-08-23  
Scope: Gift 10 / OVERCLOCK in the fixed 1080×1920 TikTok live view

## Executive summary

OVERCLOCK now reads as a base-wide industrial event rather than a timer that
quietly changes production math. A white-cored electric-gold bus leaves the
headquarters, operational producers expose their real queue state and progress,
and a completed unit receives a short exit flash, pressure wave, steam/sparks,
and one-second bolt stamp. The warm-but-electrical identity remains distinct
from RAGE fire, IRON WALL steel, and GOLDEN TANK bullion.

The real operator-to-replica path was reviewed at activation and during repeats.
No blocker or major visual issue remains against the supplied brief.

## Brief checklist

- [x] Exact 3× peak, 30-second gift, 90-second cap, and 0.3/1-second ramps
- [x] Repeat gifts extend duration only; paid combos retain every 30-second grant
- [x] Unit-production queues only; no movement, combat, research, repair, income,
      or structure-construction acceleration
- [x] Exact donor callout and `THE BASE FLOODS OUT · 3× PRODUCTION` promise
- [x] One affected-base camera cut on fresh activation, never on extensions
- [x] Synthesized breaker, turbine, crackle, extension/MAX, and wind-down cues
- [x] HQ-to-producer circuit, active/idle states, queue pips, and progress strips
- [x] All nine current producer definitions discovered from data, not a duplicate list
- [x] Completion feedback sourced only from a unit that actually spawned
- [x] Truthful deployed-unit and baseline build-seconds-saved accounting
- [x] Active-lines, armed-empty, and exact no-operational-factory waiting states
- [x] Shared donor/countdown badge with `+EXTENDED`, `MAX`, and `MAX HELD`
- [x] Contributor history and a compact immutable completion result
- [x] Sparse replica progress/events with late-join and duplicate suppression
- [x] Final-second deceleration/retraction and normal-speed queue continuation
- [x] Batched, pooled, globally budgeted, LOD-aware, reduced-motion presentation

## Visual hierarchy and identity

- The donor strap is the activation focal point; the 3× production promise is
  directly beneath it and the affected base occupies only one broadcast half.
- Angular copper/gold traces, a white-hot packet, soot outlines, queue pips, and
  mechanical motifs communicate electricity and throughput without relying on
  colour or borrowing GOLDEN TANK's solid armour treatment.
- Busy lines receive the white chase and progress strip; idle operational lines
  remain visibly armed without fake smoke, completions, or units.
- The completion bolt lasts one second and does not follow the finished unit,
  preventing the production buff from reading as a combat-unit power-up.

## Responsive and broadcast review

- 1280×800 desktop: the fixed 9:16 program remains centred; activation, badge,
  circuit elbows, and base cut stay legible in the narrow broadcast column.
- 768×1024 tablet: the program fills the height, with the callout clear of the
  gift rails and the base circuit visible below the centre seam.
- 375×812 phone: the authored program retains its full width with expected top
  and bottom letterboxing; no overlay is clipped.
- The lower TikTok safety region remains free of persistent broadcast UI.

## Interaction and lifecycle

Verified through the real `Admin → Gifts → Money Gun` route into the
authoritative world and replicated `/live` client. Fresh activation cuts one
half to ALPHA's base. Repeats update donor credit and pulse the existing grid
without replaying that camera cut. Focused probes cover 30→60→90→90, atomic
combos, literal `MAX HELD`, expiry, fresh reactivation, and replica idempotence.

Audio remains subject to browser autoplay policy. Its newest coalesced cue waits
for the first gesture if necessary; visual state and simulation never wait for
audio.

## Performance and accessibility

- The powered base is one persistent Pixi `Graphics` batch with active queues
  admitted before idle producers, a 64-producer draw cap, 96-route cache cap,
  and sixteen fixed completion slots.
- Forty powered producers measured below 1 ms/frame in the headless renderer;
  route points and completion slots remain stable across frames.
- Completion particles reuse the common pool and a four-burst / six-per-second
  global token budget. Dense snapshot clusters collapse into bounded stamps.
- At map-scale LOD, particles and detailed machinery disappear before the base
  circuit and stable producer nodes. Reduced motion replaces chases/retraction
  with static powered segments and removes badge blink/grow and callout slide.

## Evidence

- `screenshots/overclock-1280x800.jpg`
- `screenshots/overclock-768x1024.jpg`
- `screenshots/overclock-375x812.jpg`
- `screenshots/overclock-activation-source-1280x720.jpg`
- `screenshots/overclock-extended-1280x720.jpg`

## Follow-up severity

- Blocker: none
- Major: none
- Minor: none required for this brief
- Optional: if the project later adopts recorded audio assets, replace the
  synthesized breaker/turbine with a mastered sample while preserving the same
  sequenced, coalesced lifecycle contract.
