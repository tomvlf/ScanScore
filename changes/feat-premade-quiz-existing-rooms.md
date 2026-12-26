# Premade quiz voor bestaande ruimtes

- Rooms created before the premade quiz shipped now receive **Trivia Time** at
  their next host login or session resume, before the first state snapshot.
  New rooms still get it at creation; both paths share `lib/core/premade.js`.
- `rooms.premade_seeded` records the delivery, so a host who deletes the quiz
  does not get it back. The upgrade
  `202612261211-premade-quiz-delivery.sql` marks rooms that were already seeded
  at creation, based on their `premade_quiz_seeded` audit event.
- A failed seed leaves the room unmarked and is retried at the next login.
  Before, a room whose seed failed at creation never got the quiz. An app
  without a loadable `premade/` now logs `premade_quiz_unavailable`.
- Shipped images (`quiz_images.premade`) no longer count toward
  `ROOM_IMAGE_QUOTA_MB`: they took about 8 MB of every room's quota and blocked
  all uploads when the quota was set lower than that. Rooms seeded before this
  change keep counting their copy.
