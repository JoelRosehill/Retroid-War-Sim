# MEDICS — UPGRADE GUIDE

**Tier:** 5 coins · `Finger Heart` / `Heart Me` · three Field Medics
**Status before this guide:** the only gift tier in the game with no dedicated
code of any kind — no entity, no system, no probe, no arrival, no readout, no
announcement. It spawned three infantry with a `healRate` and nothing else.

---

## 0. WHAT IS WRONG WITH IT NOW

A field medic today does exactly one thing, twice a second, and only by accident:

```ts
// Infantry.updateSupport — the entire feature
world.unitHash.query(this.gx, this.gy, 4.5, (other) => { ...pick worst... });
if (best) { best.heal(rate); world.effects.spawnRepairSpark(best); }
```

Everything wrong with the tier is in those three lines:

* **It does not go anywhere.** It walks with the army like a rifleman and heals
  whoever happens to be within four and a half tiles. A medic that does not
  *move toward the wounded* is not a medic, it is a passive aura with legs.
* **Nothing is visible.** One repair spark, the same one an engineer makes
  patching a wall. At broadcast zoom the gift is invisible: the donor pays and
  the screen does not change.
* **It changes no outcome you can see.** Healing a man from 60% to 70% is real
  and completely unreadable. Nothing ever *happens*.
* **It has no events.** No announcement, no tally, no moment. Compare every
  other tier, all of which have at least one thing the commentary can say.
* **It is strictly worse than buying riflemen.** Three medics at 5 coins heal
  slowly and shoot badly. There is no reason to send this gift twice.

---

## 1. THE ONE IDEA

**A downed man is not a dead man if a medic can reach him in time.**

Nothing else in this game reverses a loss. UFO removes enemy units temporarily
and dares the other side to get them back; this is the mirror on the friendly
side, and it is the only thing in the game that can *undo a casualty*.

That is the 5-coin identity, and everything below serves it.

---

## 2. THE DOWNED STATE — the mechanic

When an **infantry unit** is reduced to zero health and a **friendly field medic
is within `CASUALTY_REACH` tiles**, it does not die. It goes **DOWN**:

* 1 hp, prone, cannot move, cannot shoot, cannot be targeted by the enemy.
* A `BLEED_OUT` timer starts at **12 seconds**, shown as a shrinking ring.
* Reaching zero on that timer is an ordinary death, attributed exactly as it
  would have been — the kill feed, the score and the replay all see the same
  killer they would have seen twelve seconds earlier.
* A medic that reaches it **revives** at `REVIVE_HP` (35%), with a two-second
  stagger so it is not a free full-strength unit.

Constraints that keep this honest:

* **Field medics only.** The tier-0 `medic` the AI builds does not do this. The
  gift owns the mechanic, which is what makes it a gift.
* **Infantry only.** A tank does not bleed out.
* **Once per unit per life.** A revived man who goes down again dies.
* **Never on an execution.** Crush, orbital, nuke and the capital ship's lance
  kill outright — a downed state under a falling hull is a joke.

---

## 3. TRIAGE — the movement

The medic gets a state machine, because it now has a job.

```
FOLLOW    walks with the nearest friendly line, holding station behind it
  → RESPONDING when anybody within TRIAGE_RANGE is downed or badly hurt
RESPONDING runs to the casualty at a sprint (speed × RESPONSE_SPRINT)
  → TREATING on arrival, → FOLLOW if the casualty dies or recovers first
TREATING   kneels, mend beam on, heals until the patient is full or dead
  → FOLLOW when done
```

* **Downed men outrank wounded men, always.** A bleed-out timer is a clock; a
  wounded rifleman is not.
* **Nearest-worst wins**, so three medics do not all run at the same man: a
  casualty already being treated is skipped.
* It **sprints** to a casualty and walks otherwise, so the response reads as
  urgency from across the map.

---

## 4. THE MEND BEAM — the "attack"

A medic's output is a beam, through the rebuilt `Beam` system — the same object
that owns the UFO's tractor and attack laser, with the same invariants: origin
recomputed from the medic every frame, endpoint from the patient, released the
instant either stops being valid.

* **`mend` kind**: a thin warm-gold line with a white core and a slow travelling
  pulse *from medic to patient* — the opposite direction to the tractor's
  upward scroll, and for the same reason: direction is what the beam means.
* A small cross flickers at the patient end on each heal tick.
* Zero damage. It is not a weapon and must never be one.

---

## 5. ASSETS

* **The medic**: keep the gold helmet and cross (they read, and they match the
  gift gold used everywhere else). Add a **shoulder-slung kit** so the
  silhouette differs from a rifleman at a glance, which it currently does not.
* **Downed body**: a prone silhouette in team colour with a **bleed-out ring**
  that closes as the timer runs down — readable at any zoom, no numbers.
* **Revive burst**: a gold ring and a rising cross, the one moment worth
  looking at.
* **Treating pose**: the medic drops to a kneel while the beam is on.

---

## 6. EVENTS

Everything here is a thing the commentary can say and the camera can cut to.

| event | announced |
| --- | --- |
| a man goes down | `RIFLEMAN DOWN — 00:12` |
| a medic reaches him | `[DONOR]'S MEDIC — STABILISING` |
| revived | `SAVED — RIFLEMAN · 4 SAVED` |
| bled out | `LOST — RIFLEMAN` |

The **saved count is per donor** and persists for the match, because that is the
number the person who paid five coins is watching.

---

## 7. THE READOUT

One line, only while that side has gift medics up:

```
MEDICS — [DONOR] ×3      SAVED 4      DOWN 1      TREATING
```

---

## 8. COUNTERPLAY

* Killing the medics removes the downed state entirely — men die normally again.
* A medic sprinting to a casualty is out of the line and in the open.
* The 12-second clock is a hard limit: suppression that keeps a medic pinned
  wins the exchange without needing to kill anybody.

---

## 9. ACCEPTANCE CHECKLIST

- [ ] An infantryman killed near a gift medic goes down instead of dying.
- [ ] The same man killed with no medic nearby dies normally, with the same
      attribution as before.
- [ ] A medic *moves* to the casualty rather than healing from where it stands.
- [ ] Reviving restores it at 35% with a stagger, and it rejoins its team.
- [ ] Bleeding out is an ordinary death, credited to the original killer.
- [ ] The mend beam tracks both ends and never outlives either.
- [ ] Two medics never treat the same casualty.
- [ ] A downed man cannot be shot, and cannot be downed twice.
- [ ] Executions (crush, orbital, nuke, capital lance) still kill outright.
- [ ] The saved count is per donor and survives to the end of the match.
